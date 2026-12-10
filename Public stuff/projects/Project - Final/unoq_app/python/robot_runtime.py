"""Runs a composed robot (a plan v2 with runtime.bridge) through jim's own sketch, plan G3.3.

    rt = RobotRuntime(bridge_call)
    rt.load(plan)                      # pure: builds module drivers, no Bridge call yet
    rt.behaviors()                     # ["follow_line"] ...
    rt.run("follow_line", cancel, seconds=20)  -> a sentence; blocks (the worker thread runs it)
    rt.stop_all()                      # any thread (the MQTT thread's /stop): never raises

One behavior at a time. Every behavior is a loop of short ticks (40-60 ms) that:
  - sends heartbeat() at least every HEARTBEAT_S (0.25 s), so the sketch's 1 s dead-man never fires
    while Python is alive, and does fire if this loop hangs or the app dies;
  - refreshes motor commands with a short TTL (module_drivers.MOTOR_TTL_MS), so a missed tick
    stops the wheels by itself;
  - checks `cancel` (set by /stop) every tick, so a stop lands within one tick.
Whatever happens, the last Bridge call of a run is stop_all() (motors and pumps off; servos hold).

The heartbeat is sent from the behavior loop itself rather than a separate thread on purpose: a
thread would keep the dead-man fed while the loop was stuck in a slow call.

Behaviors (wave 1): follow_line, avoid, sweep, track, look, pose, pick_place, water_check, soil.
Standard library only, Python 3.9 syntax.
"""

import json
import os
import threading
import time

import bridge_contract as bc
import module_drivers as md

HEARTBEAT_S = 0.25
DEFAULT_S = {"follow_line": 20, "avoid": 20, "sweep": 10}
MAX_S = 120
# follow_line: speeds in % of full PWM, gain per unit of line position [Verify] on the tape
LINE_BASE, LINE_KP, LINE_SEARCH, LINE_GIVE_UP_S = 40, 35, 35, 4.0
# avoid: turn away from anything closer than STOP_MM (the archetype's "about 20 cm") [Verify]
AVOID_BASE, AVOID_TURN, AVOID_STOP_MM, AVOID_BACK_S, AVOID_TURN_S = 45, 45, 200, 0.4, 0.6
SWEEP_STEP_DEG, ARM_STEP_DEG = 3, 3
BEHAVIOR_ALIASES = {"pose": "pick_place"}     # plan.runtime.behaviors -> what "start the robot" runs
POSE_WORDS = ("home", "reach", "grab", "drop", "lift", "open", "close")
LOOK_WORDS = ("left", "right", "up", "down", "center")


class RuntimeRefused(Exception):
    """The robot can't do that; the message is a sentence jim can say."""


class _Stopped(Exception):
    pass


def _bridge_problem(e):
    text = str(e).lower()
    if "method" in text or "not found" in text or "not provided" in text:
        return ("My microcontroller doesn't know the robot commands yet: upload jim's new sketch "
                "with App Lab, then try again.")
    if isinstance(e, TimeoutError) or "timeout" in text or "timed out" in text:
        return "My microcontroller didn't answer, so I stopped the robot."
    return "A command to my microcontroller failed (%s), so I stopped the robot." % (str(e) or type(e).__name__)


class _Run(object):
    """One behavior run: the clock, the cancel check and the heartbeat."""

    def __init__(self, rt, cancel, seconds):
        self.rt = rt
        self.cancel = cancel
        self.t0 = rt.clock()
        self.end = self.t0 + seconds if seconds else None
        self.last_beat = None

    def now(self):
        return self.rt.clock()

    def elapsed(self):
        return self.rt.clock() - self.t0

    def time_up(self):
        return self.end is not None and self.rt.clock() >= self.end

    def beat(self):
        t = self.rt.clock()
        if self.last_beat is None or t - self.last_beat >= HEARTBEAT_S:
            self.rt.bus("heartbeat")
            self.last_beat = t

    def check(self):
        if self.cancel.is_set() or self.rt._stop.is_set():
            raise _Stopped()

    def tick(self, dt):
        self.check()
        self.beat()
        if self.rt.wait(self.cancel, dt):
            raise _Stopped()
        self.check()
        self.beat()


def _servo_outs(d):
    for name in ("servo", "pan", "tilt"):
        if isinstance(getattr(d, name, None), md.ServoOut):
            yield getattr(d, name)
    for j in getattr(d, "joints", []) or []:
        yield j


class RobotRuntime(object):
    def __init__(self, bridge_call, clock=time.monotonic, wait=None, state_path=None, wall=time.time):
        self._raw = bridge_call
        self.clock = clock
        self.wall = wall                 # wall-clock time, for the pump's rest across restarts
        self.state_path = state_path     # data/robot_state.json: {"pump_off_wall": t}
        self._release = set()            # software-servo pins to release before the robot uses them
        self._pca_ready = False          # pca_init once per load, not per run (no servo glitch)
        self.wait = wait or (lambda ev, dt: ev.wait(dt))
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self.plan = None
        self.drivers = {}
        self.skipped = []
        self.bus = bc.SafeBridge(bridge_call, ())
        self.running = None
        self.state = "idle"          # the running behavior's state machine (follow, search, backup, ...)
        self.trace = []              # state changes of the last run, for tests and /robot
        self.touched = False         # a run reached the sketch since boot: /stop sends stop_all too

    # --- loading ------------------------------------------------------------------------
    @property
    def loaded(self):
        return self.plan is not None

    def name(self):
        if not self.plan:
            return None
        d = self.plan.get("design") or {}
        try:
            label = md.components.archetypes()[d.get("archetype")]["label"]
        except Exception:
            label = None
        return str(label or d.get("archetype") or self.plan.get("goal") or "custom robot").replace("_", " ")

    def load(self, plan):
        """Make plan the active robot. No Bridge calls here (it may run on the MQTT thread or at boot);
        the next run first releases every software-servo pin the plan doesn't use as a servo.
        Raises RuntimeRefused; never touches a running behavior."""
        with self._lock:
            if self.running:
                raise RuntimeRefused("I'm running %s; say stop first." % self.running)
        if isinstance(plan, dict) and plan.get("refusal"):
            raise RuntimeRefused("My last design was a refusal, so there's no robot to run.")
        if not isinstance(plan, dict) or not plan.get("modules"):
            raise RuntimeRefused("I don't have a robot design to use. Ask me to design one first, "
                                 "like: how do I build a robot that follows a line.")
        runtime = plan.get("runtime") or {}
        if not runtime.get("bridge"):
            raise RuntimeRefused("That design runs on the LEGO motor and servo commands I already have, "
                                 "not on the robot runtime. Say things like: run the left motor.")
        allowed = md.plan_pin_codes(plan)
        if any(m.get("type") == "servo_board" for m in plan.get("modules") or []):
            allowed -= {bc.ANALOG_FIRST_CODE + 4, bc.ANALOG_FIRST_CODE + 5}   # A4/A5 near the I2C bus [Verify]
        bus = bc.SafeBridge(self._raw, allowed)
        try:
            drivers, skipped = md.build(plan, bus, self.clock)
        except md.DriverError as e:
            raise RuntimeRefused("I can't run that design: %s." % e)
        if not any(not isinstance(d, md.PcaBoard) for d in drivers.values()):
            raise RuntimeRefused("That design has nothing I know how to drive yet.")
        servo_pins = set()
        for d in drivers.values():
            for out in _servo_outs(d):
                if out.pin is not None:
                    servo_pins.add(out.pin)
        with self._lock:
            if self.running:
                raise RuntimeRefused("I'm running %s; say stop first." % self.running)
            self.plan, self.drivers, self.skipped, self.bus = plan, drivers, skipped, bus
            self._release = set(bc.SERVO_PIN_CODES) - servo_pins
            self._pca_ready = False
        self._restore_pump()
        return self.describe()

    def unload(self):
        """Forget the robot: motors and pump off, and its software servos released (no plan holds them)."""
        with self._lock:
            if self.running:
                raise RuntimeRefused("I'm running %s; say stop first." % self.running)
            self.plan, self.drivers, self.skipped = None, {}, []
            self.bus = bc.SafeBridge(self._raw, ())
            self._release = set(bc.SERVO_PIN_CODES)
        self.stop_all()

    def _release_servos(self):
        """servo(pin, -1) on every pending pin; stops at the first Bridge failure (bounded on a dead link)."""
        for pin in sorted(self._release):
            self._raw("servo", pin, -1)
            self._release.discard(pin)

    def _restore_pump(self):
        pump = self._find(md.Pump)
        if pump is None or not self.state_path:
            return
        try:
            with open(self.state_path, encoding="utf-8") as f:
                off_wall = float(json.load(f).get("pump_off_wall"))
        except (OSError, ValueError, TypeError, AttributeError):
            return
        ago = self.wall() - off_wall
        if 0 <= ago < pump.min_gap_s:
            pump.last_off = self.clock() - ago

    def _save_pump(self):
        if not self.state_path:
            return
        try:
            tmp = self.state_path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump({"pump_off_wall": self.wall()}, f)
            os.replace(tmp, self.state_path)
        except OSError:
            pass

    def _find(self, cls):
        for d in self.drivers.values():
            if isinstance(d, cls):
                return d
        return None

    def behaviors(self):
        has = lambda cls: self._find(cls) is not None   # noqa: E731
        out = []
        if has(md.DiffDrive) and has(md.LineArray):
            out.append("follow_line")
        if has(md.DiffDrive) and has(md.Ultrasonic):
            out.append("avoid")
        if has(md.PanTilt):
            out += ["sweep", "look"] + (["track"] if has(md.Ultrasonic) else [])
        if has(md.Arm) or has(md.Gripper):
            out.append("pose")
        if has(md.Arm) and has(md.Gripper):
            out.append("pick_place")
        if has(md.SoilSensor):
            out += (["water_check"] if has(md.Pump) else []) + ["soil"]
        return out

    def default_behavior(self):
        avail = self.behaviors()
        for b in (self.plan or {}).get("runtime", {}).get("behaviors") or []:
            b = BEHAVIOR_ALIASES.get(b, b)
            if b in avail:
                return b
        return avail[0] if avail else None

    def say_list(self):
        return list(((self.plan or {}).get("runtime") or {}).get("say") or [])

    def describe(self):
        if not self.plan:
            return "no robot active"
        text = "robot: %s (%s)" % (self.name(), ", ".join(self.behaviors()) or "nothing to run")
        if self.running:
            text += ", running %s (%s)" % (self.running, self.state)
        if self.skipped:
            text += "; not driven yet: " + ", ".join("%s (%s)" % s for s in self.skipped)
        return text

    def pins_text(self):
        pins = (self.plan or {}).get("pins") or {}
        return ", ".join("%s %s" % (p, owner) for p, owner in sorted(pins.items()))

    # --- running ------------------------------------------------------------------------
    def run(self, name=None, cancel=None, seconds=None, arg=None):
        """Run one behavior to its end, its time limit or a stop. Returns a sentence; raises
        RuntimeRefused (nothing ran, or a fault stopped it)."""
        cancel = cancel or threading.Event()
        with self._lock:
            if not self.plan:
                raise RuntimeRefused("No robot is active. Build one from my design, then send /robot use "
                                     "(or tap \"This is my robot\" on the phone).")
            if self.running:
                raise RuntimeRefused("I'm already running %s; say stop first." % self.running)
            name = name or self.default_behavior()
            if name in POSE_WORDS:
                name, arg = "pose", name
            if name in LOOK_WORDS:
                name, arg = "look", name
            avail = self.behaviors()
            if name not in avail:
                what = name.replace("_", " ") if name else "anything"
                raise RuntimeRefused("This robot (%s) can't %s. It can: %s." % (
                    self.name(), what, ", ".join(b.replace("_", " ") for b in avail)))
            self.running = name
            self._stop = threading.Event()
            self.state = "start"
            self.trace = []
        try:
            secs = float(seconds) if seconds else float(DEFAULT_S.get(name, MAX_S))
        except (TypeError, ValueError):
            secs = float(DEFAULT_S.get(name, MAX_S))
        secs = max(0.5, min(MAX_S, secs))
        ctx = _Run(self, cancel, secs)
        self.touched = True
        problem = None
        try:
            self._setup()
            ctx.check()                 # a /stop that landed during setup: no motor, no pump
            ctx.beat()
            result = getattr(self, "_b_" + name)(ctx, arg)
        except _Stopped:
            result = "Stopped."
        except (md.DriverError, bc.ContractError) as e:
            self._pca_ready = False     # e.g. the sketch restarted: set the servo board up again next run
            problem = "I stopped the robot: %s." % str(e).rstrip(".")
        except RuntimeRefused as e:
            problem = str(e)
        except Exception as e:          # the Bridge: timeout, an old sketch, ...
            problem = _bridge_problem(e)
        finally:
            self._set_state("stopped")
            self._safe_stop()           # always the last call of a run
            with self._lock:
                self.running = None
        if problem:
            raise RuntimeRefused(problem)
        return result

    def _setup(self):
        """Idempotent per run, so a restarted sketch is set up again: api check, servo board, motor
        driver, pump pin."""
        try:
            v = int(self._raw("api_version"))
        except Exception as e:
            raise RuntimeRefused(_bridge_problem(e))
        if v < bc.API_VERSION:
            raise RuntimeRefused("My microcontroller runs an older sketch; upload jim's new sketch with App Lab.")
        self._release_servos()
        for d in self.drivers.values():
            if isinstance(d, md.PcaBoard) and not self._pca_ready:
                d.setup()
                self._pca_ready = True
        for cls in (md.DiffDrive, md.Pump):
            for d in self.drivers.values():
                if isinstance(d, cls):
                    d.setup()

    def _safe_stop(self):
        try:
            self.bus("stop_all")
        except Exception:
            pass

    def stop_all(self):
        """Stop the running behavior and every motor and pump. Any thread; never raises."""
        try:
            self._stop.set()
            if self.plan is not None or self.touched:
                self._raw("stop_all")
            if self._release:            # pins a new plan repurposes: their servo pulses stop too
                self._release_servos()
        except BaseException:   # noqa: BLE001 - the /stop path must never raise
            pass

    def _set_state(self, s):
        if s != self.state:
            self.state = s
            self.trace.append(s)

    def read_raw(self, pin):
        """ain on A0..A5 for calibration ("/robot raw A2"); works with or without an active robot."""
        code = bc.pin_code(pin)
        if code is None or code < bc.ANALOG_FIRST_CODE:
            raise RuntimeRefused("I can read A0 to A5, not %s." % pin)
        r = bc.SafeBridge(self._raw, {code})("ain", code)
        if r < 0:
            raise RuntimeRefused("My microcontroller won't read %s right now (%s)." % (
                bc.pin_name(code), bc.ERRORS.get(r, "error %d" % r)))
        return r

    def debug_call(self, name, args, cancel=None):
        """One raw Bridge call that skips the Python-side checks, so the board session can see the
        sketch's own refusals and limits. Only reachable while /robot debug is on.
        "beat N" sends heartbeat() every 0.25 s for N seconds (at most 15), to show the 10 s pump cap
        holds even while Python keeps the dead-man fed."""
        cancel = cancel or threading.Event()
        self.touched = True
        if name == "beat":
            secs = max(0.0, min(15.0, float(args[0]) if args else 12.0))
            end = self.clock() + secs
            n = 0
            while self.clock() < end:
                self._raw("heartbeat")
                n += 1
                if self.wait(cancel, HEARTBEAT_S):
                    break
            return n
        if name not in bc.FUNCTIONS:
            raise RuntimeRefused("%s is not a robot function." % name)
        result = self._raw(name, *[int(a) for a in args])
        warn = self._base_warning(name, [int(a) for a in args])
        return "%s (WARNING: %s)" % (result, warn) if warn else result

    def _base_warning(self, name, args):
        """Debug calls may move the arm's base outside the front half; say so when they do."""
        arm = self._find(md.Arm)
        if arm is None or not arm.joints or len(args) < 2:
            return None
        base = arm.joints[0]
        if name == "servo" and base.pin == args[0] and args[1] >= 0:
            angle = args[1]
        elif name == "pca_us" and base.pca == args[0] and args[1] > 0:
            angle = (args[1] - bc.SERVO_MIN_US) * 180.0 / (bc.SERVO_MAX_US - bc.SERVO_MIN_US)
        else:
            return None
        if arm.base_lo - 0.5 <= angle <= arm.base_hi + 0.5:
            return None
        return ("the arm base is outside its front half (%d-%d deg); the layout assumes it never swings "
                "toward jim" % (arm.base_lo, arm.base_hi))

    def rtt_ms(self, n=20):
        """Bridge round trip (api_version calls): (median, p95) in ms. For the board session (G-D12)."""
        times = []
        for _ in range(max(1, n)):
            t = time.perf_counter()
            self._raw("api_version")
            times.append((time.perf_counter() - t) * 1000.0)
        times.sort()
        return times[len(times) // 2], times[min(len(times) - 1, int(0.95 * len(times)))]

    # --- behaviors ----------------------------------------------------------------------
    def _b_follow_line(self, ctx, arg):
        drive, line = self._find(md.DiffDrive), self._find(md.LineArray)
        last = 0.0
        lost_at = None
        while not ctx.time_up():
            pos = line.position()
            if pos is not None:
                lost_at = None
                self._set_state("follow")
                if abs(pos) > 0.05:
                    last = pos
                drive.drive(LINE_BASE + LINE_KP * pos, LINE_BASE - LINE_KP * pos)
            else:
                lost_at = ctx.now() if lost_at is None else lost_at
                if ctx.now() - lost_at >= LINE_GIVE_UP_S:
                    self._set_state("lost")
                    drive.stop()
                    return "I lost the line for %g seconds, so I stopped." % LINE_GIVE_UP_S
                self._set_state("search")
                s = LINE_SEARCH if last >= 0 else -LINE_SEARCH      # spin toward where the line was
                drive.drive(s, -s)
            ctx.tick(0.04)
        return "Followed the line for %d seconds." % round(ctx.elapsed())

    def _b_avoid(self, ctx, arg):
        drive, eye = self._find(md.DiffDrive), self._find(md.Ultrasonic)
        state, since, turn_dir, turns = "forward", ctx.now(), 1, 0
        while not ctx.time_up():
            now = ctx.now()
            if state == "forward":
                d = eye.distance_mm()
                if d is not None and d < AVOID_STOP_MM:
                    state, since, turns = "backup", now, turns + 1
                else:
                    drive.drive(AVOID_BASE, AVOID_BASE)
            if state == "backup":
                if now - since >= AVOID_BACK_S:
                    state, since = "turn", now
                else:
                    drive.drive(-AVOID_BASE, -AVOID_BASE)
            if state == "turn":
                if now - since >= AVOID_TURN_S:
                    state, since, turn_dir = "forward", now, -turn_dir
                    drive.drive(AVOID_BASE, AVOID_BASE)
                else:
                    drive.drive(turn_dir * AVOID_TURN, -turn_dir * AVOID_TURN)
            self._set_state(state)
            ctx.tick(0.06)
        return "Drove for %d seconds and turned away from %d obstacle%s." % (
            round(ctx.elapsed()), turns, "" if turns == 1 else "s")

    def _b_sweep(self, ctx, arg, track=False):
        pt, eye = self._find(md.PanTilt), self._find(md.Ultrasonic)
        pt.tilt.set(90)
        pt.pan.set(pt.pan.lo)
        target, passes = pt.pan.hi, 0
        nearest = (None, None)
        self._set_state("sweep")
        while not ctx.time_up():
            if track and eye is not None and pt.pan.angle % 6 < SWEEP_STEP_DEG:
                d = eye.distance_mm()
                if d is not None and (nearest[0] is None or d < nearest[0]):
                    nearest = (d, pt.pan.angle)
            if pt.pan.step_toward(target, SWEEP_STEP_DEG):
                passes += 1
                if track:
                    break
                target = pt.pan.lo if target == pt.pan.hi else pt.pan.hi
            ctx.tick(0.05)
        if track:
            if nearest[0] is None:
                pt.pan.set(90)
                return "I didn't find anything within reach of my distance sensor."
            self._set_state("point")
            pt.pan.set(nearest[1])
            return "The nearest thing is about %d cm away; I'm pointing at it." % round(nearest[0] / 10.0)
        pt.pan.set(90)
        return "Swept for %d seconds." % round(ctx.elapsed())

    def _b_track(self, ctx, arg):
        return self._b_sweep(ctx, arg, track=True)

    def _b_look(self, ctx, arg):
        arg = arg if arg in LOOK_WORDS else "center"
        self._find(md.PanTilt).look(arg)
        self._set_state(arg)
        return "Looking %s." % ("straight ahead" if arg == "center" else arg)

    def _move_arm(self, ctx, pose):
        arm = self._find(md.Arm)
        if arm is None:
            return
        angles = arm.pose_angles(pose)
        self._set_state(pose)
        while not arm.step_toward(angles, ARM_STEP_DEG):
            if ctx.time_up():
                raise RuntimeRefused("The arm didn't reach its %s pose in time." % pose)
            ctx.tick(0.03)

    def _b_pose(self, ctx, arg):
        arg = arg or "home"
        grip = self._find(md.Gripper)
        if arg in ("open", "close") or (arg in ("grab", "drop") and self._find(md.Arm) is None):
            if grip is None:
                raise RuntimeRefused("This robot has no gripper.")
            (grip.close if arg in ("close", "grab") else grip.open)()
            self._set_state(arg)
            ctx.tick(0.3)
            return "Gripper %s." % ("closed" if arg in ("close", "grab") else "open")
        if arg == "reach":
            if grip:
                grip.open()
            self._move_arm(ctx, "reach")
        elif arg == "grab":
            if grip:
                grip.close()
                ctx.tick(0.4)
            self._move_arm(ctx, "lift")
        elif arg == "drop":
            self._move_arm(ctx, "drop")
            if grip:
                grip.open()
                ctx.tick(0.4)
        else:
            self._move_arm(ctx, arg if arg in ("home", "lift") else "home")
        return "Arm: %s." % arg

    def _b_pick_place(self, ctx, arg):
        for step in ("home", "reach", "grab", "drop", "home"):
            self._b_pose(ctx, step)
            ctx.tick(0.2)
        return "Picked it up and put it down."

    def _b_soil(self, ctx, arg):
        w = self._find(md.SoilSensor).wetness()
        self._set_state("read")
        return "The soil reads %d%% wet (%s)." % (round(w * 100), "dry" if w < self._find(md.SoilSensor).dry_below
                                                  else "wet enough")

    def _b_water_check(self, ctx, arg):
        soil, pump = self._find(md.SoilSensor), self._find(md.Pump)
        w = soil.wetness()
        self._set_state("read")
        if w >= soil.dry_below:
            return "The soil is wet enough (%d%%), so I didn't water it." % round(w * 100)
        if pump.wait_left() > 0:
            return ("The soil is dry (%d%%), but I watered %d seconds ago; I wait at least %d seconds between runs."
                    % (round(w * 100), round(ctx.now() - pump.last_off), pump.min_gap_s))
        on_s = pump.max_on_s
        self._set_state("pump")
        pump.start()
        try:
            t0 = ctx.now()
            while ctx.now() - t0 < on_s:
                ctx.tick(0.05)
        finally:
            pump.stop()
            self._save_pump()
        self._set_state("done")
        return "The soil was dry (%d%%), so I ran the pump for %g seconds." % (round(w * 100), on_s)

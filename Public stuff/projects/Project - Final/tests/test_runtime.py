"""Laptop checks for the composed-robot runtime (plan G3): bridge_contract, module_drivers, robot_runtime,
the run_robot skill and intents, /stop reaching the runtime, refusal plans reaching the phone, and the
standalone .ino export. No board: FakeMcu below is a Python model of sketch.ino's robot functions
(whitelist, pin roles, motor TTL, pump cap, 1 s dead-man) on a fake clock; tests/test_sketch_contract.py
checks the sketch's constants against bridge_contract so the model and the sketch can't drift apart.

    my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_runtime.py"
"""

import copy
import json
import os
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "unoq_app" / "python"))

import bridge_contract as bc  # noqa: E402
import build_plans  # noqa: E402
import module_drivers as md  # noqa: E402
import plan_v2  # noqa: E402
import planner  # noqa: E402
import robot_runtime as rr  # noqa: E402
from hardware import HardwareError, HardwareHub  # noqa: E402

FAILS = 0


def check(name, got, want):
    global FAILS
    ok = got == want
    FAILS += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name}")
    if not ok:
        print(f"     got:  {got}\n     want: {want}")


def raises(fn, exc=Exception):
    try:
        fn()
    except exc as e:
        return str(e) or type(e).__name__
    return None


# --- a Python model of the sketch's robot functions --------------------------------------
FREE, IN, OUT, KILL, SERVO, MOTOR, PING = range(7)


class FakeTime(object):
    """A clock that only moves when the runtime waits; every step services the MCU model."""

    def __init__(self):
        self.t = 0.0
        self.mcu = None

    def clock(self):
        return self.t

    def advance(self, dt):
        end = self.t + dt
        while self.t < end - 1e-9:
            self.t = min(end, self.t + 0.01)
            if self.mcu:
                self.mcu.service()

    def wait(self, ev, dt):
        if ev.is_set():
            return True
        self.advance(dt)
        return ev.is_set()


class FakeMcu(object):
    def __init__(self, time_=None, api=bc.API_VERSION):
        self.time = time_ or FakeTime()
        self.time.mcu = self
        self.api = api
        self.calls = []                 # (t, name, args...)
        self.role = [FREE] * 20
        self.level = {}                 # pin code -> 0/1 (outputs)
        self.kill_on = {}               # pin code -> t when it went high
        self.motors = {}                # ch -> dict
        self.servos = {}                # pin -> angle (at most 2)
        self.pca = None
        self.pca_us = {}
        self.armed, self.beat = False, 0.0
        self.analog = {}                # code -> value or callable(t)
        self.distance = lambda t: -1    # ping result in mm (or -1)
        self.history = []               # (t, ch, speed) whenever a motor's speed changes

    def ms(self):
        return self.time.t * 1000.0

    def pin_ok(self, c):
        return bc.PIN_MIN_CODE <= c <= bc.PIN_MAX_CODE

    def feed(self):
        self.armed, self.beat = True, self.ms()

    def set_speed(self, ch, v):
        m = self.motors[ch]
        if m["speed"] != v:
            self.history.append((self.time.t, ch, v))
        m["speed"] = v

    def stop_all(self):
        for ch in self.motors:
            self.set_speed(ch, 0)
        for c in range(20):
            if self.role[c] == KILL:
                self.level[c] = 0
                self.kill_on.pop(c, None)
        self.armed = False

    def service(self):
        now = self.ms()
        for ch, m in self.motors.items():
            if m["speed"] and now >= m["stop_at"]:
                self.set_speed(ch, 0)
        for c, t0 in list(self.kill_on.items()):
            if now - t0 >= bc.KILL_MAX_MS:
                self.level[c] = 0
                del self.kill_on[c]
        if self.armed and now - self.beat >= bc.DEADMAN_MS:
            self.stop_all()

    def __call__(self, name, *a):
        self.calls.append((self.time.t, name) + tuple(a))
        f = getattr(self, "f_" + name, None)
        if f is None:
            raise RuntimeError("method not found: %s" % name)
        return f(*a)

    def f_api_version(self):
        return self.api

    def f_heartbeat(self):
        self.feed()
        return bc.DEADMAN_MS

    def f_stop_all(self):
        self.stop_all()
        return 0

    def f_io_mode(self, c, mode):
        if not self.pin_ok(c):
            return bc.ERR_PIN
        if self.role[c] in (SERVO, MOTOR):
            return bc.ERR_BUSY
        if mode not in (0, 1, 2, 3):
            return bc.ERR_ARG
        self.role[c] = {0: IN, 2: IN, 1: OUT, 3: KILL}[mode]
        self.level[c] = 0
        self.kill_on.pop(c, None)
        return mode

    def f_dout(self, c, v):
        if not self.pin_ok(c):
            return bc.ERR_PIN
        if self.role[c] not in (OUT, KILL):
            return bc.ERR_SETUP
        v = 1 if v else 0
        if self.role[c] == KILL:
            if v and not self.level.get(c):
                self.kill_on[c] = self.ms()
            if not v:
                self.kill_on.pop(c, None)
            if v:
                self.feed()
        self.level[c] = v
        return v

    def f_ain(self, c):
        if not self.pin_ok(c) or c < bc.ANALOG_FIRST_CODE:
            return bc.ERR_PIN
        if self.role[c] not in (FREE, IN):
            return bc.ERR_BUSY
        v = self.analog.get(c, 0)
        return int(v(self.time.t) if callable(v) else v)

    def f_motor_cfg(self, ch, style, a, b, en, duty):
        if not 0 <= ch < bc.MOTOR_CHANNELS or not 1 <= duty <= 100 or style not in (0, 1):
            return bc.ERR_ARG
        pins = [a, b] + ([en] if style == 1 else [])
        if any(not self.pin_ok(p) for p in pins) or a == b:
            return bc.ERR_PIN
        if style == 0 and (a not in bc.PWM_CODES or b not in bc.PWM_CODES or en != -1):
            return bc.ERR_PIN
        if style == 1 and en not in bc.PWM_CODES:
            return bc.ERR_PIN
        old = self.motors.get(ch, {}).get("pins", [])
        for p in pins:
            if self.role[p] in (SERVO, KILL) or (self.role[p] == MOTOR and p not in old):
                return bc.ERR_BUSY
        for p in old:
            self.role[p] = FREE
        for p in pins:
            self.role[p] = MOTOR
        self.motors[ch] = {"pins": pins, "style": style, "max": duty, "speed": 0, "stop_at": 0}
        return ch

    def f_motor(self, ch, speed, ttl):
        if ch not in self.motors:
            return bc.ERR_SETUP if 0 <= ch < bc.MOTOR_CHANNELS else bc.ERR_ARG
        m = self.motors[ch]
        speed = max(-m["max"], min(m["max"], speed))
        if speed == 0 or ttl <= 0:
            self.set_speed(ch, 0)
            return 0
        ttl = min(ttl, bc.MOTOR_TTL_MAX_MS)
        self.set_speed(ch, speed)
        m["stop_at"] = self.ms() + ttl
        self.feed()
        return speed

    def f_ping(self, t, e):
        if not self.pin_ok(t) or not self.pin_ok(e) or t == e:
            return bc.ERR_PIN
        if any(self.role[p] in (SERVO, MOTOR, KILL) for p in (t, e)):
            return bc.ERR_BUSY
        self.role[t] = self.role[e] = PING
        return int(self.distance(self.time.t))

    def f_servo(self, pin, angle):
        if not 2 <= pin <= 13 or (angle >= 0 and self.role[pin] not in (FREE, SERVO)):
            return -2
        if angle < 0:
            if pin in self.servos:
                del self.servos[pin]
                self.role[pin] = FREE
            return -1
        if pin not in self.servos and len(self.servos) >= bc.SERVO_CHANNELS:
            return -3
        self.servos[pin] = min(180, angle)
        self.role[pin] = SERVO
        return self.servos[pin]

    def f_pca_init(self, addr):
        if not 0x40 <= addr <= 0x7F or addr in bc.PCA_BAD_ADDRS:
            return bc.ERR_ARG
        self.pca = addr
        return addr

    def f_pca_us(self, ch, us):
        if self.pca is None:
            return bc.ERR_SETUP
        if not 0 <= ch <= 15:
            return bc.ERR_ARG
        us = 0 if us <= 0 else max(bc.PCA_MIN_US, min(bc.PCA_MAX_US, us))
        self.pca_us[ch] = us
        return us

    def names(self):
        return [c[1] for c in self.calls]


PLANS = {k: build_plans.make_plan(g, [], {}) for k, g in [
    ("line", "a robot that follows a black line"), ("avoid", "a car that avoids walls"),
    ("turret", "a pan tilt turret"), ("water", "a plant waterer"), ("arm", "a robot arm with a gripper")]}


def runtime(key_or_plan, mcu=None):
    mcu = mcu or FakeMcu()
    rt = rr.RobotRuntime(mcu, clock=mcu.time.clock, wait=mcu.time.wait)
    plan = PLANS[key_or_plan] if isinstance(key_or_plan, str) else key_or_plan
    rt.load(plan)
    return rt, mcu


def plan_codes(plan):
    return md.plan_pin_codes(plan)


PIN_KINDS = {"io_mode": [0], "dout": [0], "din": [0], "ain": [0], "motor_cfg": [2, 3, 4], "ping": [0, 1], "servo": [0]}


def pins_used(mcu):
    out = set()
    for c in mcu.calls:
        if c[1] == "servo" and c[3] == -1:
            continue                       # releasing a leftover servo is allowed on any servo pin
        for i in PIN_KINDS.get(c[1], []):
            v = c[2 + i]
            if v != -1:
                out.add(v)
    return out


def heartbeat_gaps(mcu, t_from=0.0):
    ts = [c[0] for c in mcu.calls if c[1] == "heartbeat" and c[0] >= t_from]
    return max((b - a for a, b in zip(ts, ts[1:])), default=0.0), len(ts)


# --- 1. the contract and the Python-side whitelist ---------------------------------------
print("# contract")
check("pin codes", [bc.pin_code(x) for x in ("D2", "D13", "A0", "A5", "D0", "D1", "D20", "SDA", "A6", "pca9685:1", 9)],
      [2, 13, 14, 19, None, None, None, None, None, None, 9])
sb = bc.SafeBridge(lambda *a: 0, allowed={5, 6, 9, 14})
for label, call in [("D0", ("io_mode", 0, 1)), ("D1", ("dout", 1, 1)), ("pin 20 (SDA)", ("din", 20)),
                    ("a pin the plan doesn't wire", ("io_mode", 7, 1)), ("ain on a digital pin", ("ain", 9)),
                    ("motor on a non-PWM pin", ("motor_cfg", 0, 0, 5, 7, -1, 50)),
                    ("two-input driver with en", ("motor_cfg", 0, 0, 5, 6, 9, 50)),
                    ("same pin twice", ("motor_cfg", 0, 0, 5, 5, -1, 50)), ("speed 150", ("motor", 0, 150, 100)),
                    ("ttl 5000", ("motor", 0, 50, 5000)), ("pca at the IMU's 0x68", ("pca_init", 0x68)),
                    ("pca All Call 0x70", ("pca_init", 0x70)), ("a bool", ("dout", 9, True)),
                    ("unknown function", ("reboot",)), ("wrong arg count", ("motor", 0, 50))]:
    check(f"SafeBridge refuses {label}", raises(lambda: sb(*call), bc.ContractError) is not None, True)
check("SafeBridge passes a good call", sb("motor_cfg", 0, 0, 5, 6, -1, 80), 0)

print("# PCA9685 encoding")
check("1500 us -> 307 ticks", bc.pca_ticks(1500), 307)
check("pca_bytes(3, 1500): LED3 registers, OFF = 0x133", bc.pca_bytes(3, 1500), (0x12, [0, 0, 0x33, 0x01]))
check("pca_bytes(0, 0): full off", bc.pca_bytes(0, 0), (0x06, [0, 0, 0, 0x10]))
check("clamped to 500..2500 us", (bc.pca_ticks(100), bc.pca_ticks(9999)), (bc.pca_ticks(500), bc.pca_ticks(2500)))
check("servo_us matches the sketch's software servo mapping", (bc.servo_us(0), bc.servo_us(90), bc.servo_us(180)),
      (544, 1472, 2400))

# --- 2. drivers from plan v2 pins, per wave-1 archetype ----------------------------------
print("# driver mapping")
rt, mcu = runtime("line")
rt.run("follow_line", seconds=0.2)
cfg = [c[2:] for c in mcu.calls if c[1] == "motor_cfg"]
check("line follower: Maker Drive two-input on D5/D6 and D10/D11, 80% cap", cfg,
      [(0, 0, 5, 6, -1, 80), (1, 0, 10, 11, -1, 80)])
check("line follower: sensors read on A0, A1, A2", sorted({c[2] for c in mcu.calls if c[1] == "ain"}), [14, 15, 16])
rt, mcu = runtime("avoid")
rt.run("avoid", seconds=0.2)
check("avoider: ping(TRIG D7, ECHO D12)", {c[2:] for c in mcu.calls if c[1] == "ping"}, {(7, 12)})
rt, mcu = runtime("turret")
rt.run("look", arg="left")
check("turret: pan on D9, tilt on D12, software servos", sorted(mcu.servos), [9, 12])
check("turret: look left pans to 150", mcu.servos[9], 150)
rt, mcu = runtime("water")
mcu.analog[14] = 500
rt.run("soil")
check("waterer: pump pin D7 set up as a kill output", ("io_mode", 7, 3) in [c[1:] for c in mcu.calls], True)
check("waterer: soil read on A0", any(c[1] == "ain" and c[2] == 14 for c in mcu.calls), True)
rt, mcu = runtime("arm")
rt.run("pose", arg="home")
check("arm: PCA9685 at 0x40", mcu.pca, 0x40)
check("arm: three joints on channels 0-2 at home (90 deg = 1472 us)", [mcu.pca_us.get(i) for i in range(3)], [1472] * 3)
l298 = copy.deepcopy(PLANS["line"])
for m in l298["modules"]:
    if m["type"] == "drive_diff2":
        for c in m["components"]:
            if c["slot"] == "driver":
                c["component"] = "l298n"
        m["pins"] = {"ENA": "D5", "IN1": "D7", "IN2": "D8", "ENB": "D6", "IN3": "D12", "IN4": "D13"}
l298["pins"] = {p: k for p, k in l298["pins"].items() if p.startswith("A")}
l298["pins"].update({"D5": "m4.ENA", "D7": "m4.IN1", "D8": "m4.IN2", "D6": "m4.ENB", "D12": "m4.IN3", "D13": "m4.IN4"})
rt, mcu = runtime(l298)
rt.run("follow_line", seconds=0.1)
check("L298N (EN/IN): style 1, a/b = IN pins, en = ENA/ENB",
      [c[2:] for c in mcu.calls if c[1] == "motor_cfg"], [(0, 1, 7, 8, 5, 80), (1, 1, 12, 13, 6, 80)])

# --- 3. behaviors with simulated sensors -------------------------------------------------
print("# follow_line")
rt, mcu = runtime("line")
# center sensor dark for 1 s, then the line drifts under the left sensor, then it's gone
mcu.analog[14] = lambda t: 900 if 1.0 <= t < 2.0 else 100
mcu.analog[15] = lambda t: 900 if t < 1.0 else 100
mcu.analog[16] = 100
msg = rt.run("follow_line", seconds=20)
check("lost line -> stops after 4 s and says so", msg, "I lost the line for 4 seconds, so I stopped.")
check("state machine: follow -> search -> lost", [s for s in rt.trace if s != "stopped"], ["follow", "search", "lost"])
left_fast = [c for c in mcu.calls if c[1] == "motor" and 1.1 < c[0] < 1.9]
check("line under the left sensor: left wheel slower than right",
      left_fast[0][3] < left_fast[1][3] if len(left_fast) >= 2 else None, True)
check("search spins toward where the line was (left: left wheel backwards)",
      [c[3] for c in mcu.calls if c[1] == "motor" and 2.2 < c[0] < 2.3][:1], [-rr.LINE_SEARCH])
gap, n = heartbeat_gaps(mcu)
check(f"heartbeat at least every 300 ms ({n} beats, max gap {gap:.2f} s)", gap <= 0.3, True)
check("motor commands never above the 80% cap", max(abs(c[3]) for c in mcu.calls if c[1] == "motor") <= 80, True)
check("every motor command has a TTL <= 1000 ms", all(0 <= c[4] <= 1000 for c in mcu.calls if c[1] == "motor"), True)
check("last call of the run is stop_all", mcu.names()[-1], "stop_all")
check("no pin outside the plan's pins", pins_used(mcu) <= plan_codes(PLANS["line"]), True)
mcu.calls.clear()
mcu.analog[15] = 900
msg = rt.run("follow_line", seconds=1.5)
check("time limit: follows, then stops", (msg, mcu.names()[-1]), ("Followed the line for 2 seconds.", "stop_all"))

print("# avoid")
rt, mcu = runtime("avoid")
mcu.distance = lambda t: 150 if 1.0 <= t < 1.2 else 900
msg = rt.run("avoid", seconds=3)
check("avoid: forward -> backup -> turn -> forward", [s for s in rt.trace if s != "stopped"][:4],
      ["forward", "backup", "turn", "forward"])
check("avoid: counted one obstacle", msg, "Drove for 3 seconds and turned away from 1 obstacle.")
check("avoid: backs up (both wheels negative) right after the wall",
      [c[3] for c in mcu.calls if c[1] == "motor" and 1.0 <= c[0] < 1.2][:2], [-rr.AVOID_BASE, -rr.AVOID_BASE])
check("avoid: no echo counts as clear (keeps driving)", mcu.history[0][2], rr.AVOID_BASE)
check("avoid: pins within the plan", pins_used(mcu) <= plan_codes(PLANS["avoid"]), True)

print("# pan-tilt")
rt, mcu = runtime("turret")
msg = rt.run("sweep", seconds=4)
pans = [c[3] for c in mcu.calls if c[1] == "servo" and c[2] == 9]
check("sweep: pan goes 20..160 and back", (min(pans), max(pans), pans[-1]), (20, 160, 90))
check("sweep: ends with stop_all and servos still holding", (mcu.names()[-1], sorted(mcu.servos)), ("stop_all", [9, 12]))
check("track needs a distance sensor", "track" in rt.behaviors(), False)
track = copy.deepcopy(PLANS["turret"])
track["modules"].append({"id": "m9", "type": "sense_ultrasonic", "component": "hc_sr04", "qty": 1, "driver": "ultrasonic",
                         "pins": {"TRIG": "D7", "ECHO": "D13"}, "params": {}})
track["pins"].update({"D7": "m9.TRIG", "D13": "m9.ECHO"})
rt, mcu = runtime(track)
mcu.distance = lambda t: 300 if 69 <= (mcu.servos.get(9) or 0) <= 75 else 1500
msg = rt.run("track", seconds=10)
check("track: points at the nearest thing", (msg, 69 <= mcu.servos[9] <= 75),
      ("The nearest thing is about 30 cm away; I'm pointing at it.", True))

print("# arm")
rt, mcu = runtime("arm")
msg = rt.run("pick_place", seconds=30)
check("pick and place finishes", msg, "Picked it up and put it down.")
check("pick and place: home, reach, lift, drop, home", [s for s in rt.trace if s in md.Arm.POSES],
      ["home", "reach", "lift", "drop", "home"])
check("gripper (ch 3) ends open", mcu.pca_us[3], bc.servo_us(30))
steps = [c[3] for c in mcu.calls if c[1] == "pca_us" and c[2] == 1]
check("joints move in small steps (<= 3 deg each)",
      all(abs(b - a) <= bc.servo_us(3) - bc.servo_us(0) + 1 for a, b in zip(steps, steps[1:])), True)
check("arm: stop_all last, servos hold (no pca_us 0 sent)", (mcu.names()[-1], 0 in mcu.pca_us.values()), ("stop_all", False))
check("arm: 'grab' closes the gripper", (rt.run("grab"), mcu.pca_us[3]), ("Arm: grab.", bc.servo_us(100)))

print("# plant waterer")
rt, mcu = runtime("water")
mcu.analog[14] = 0.9 * bc.ADC_MAX                      # dry
msg = rt.run("water_check")
on = [c for c in mcu.calls if c[1] == "dout" and c[2] == 7]
check("dry soil -> pump runs 3 s", (msg.startswith("The soil was dry"), on[0][3], on[-1][3],
                                    round(on[-1][0] - on[0][0], 1)), (True, 1, 0, 3.0))
gap, _ = heartbeat_gaps(mcu)
check("pump run keeps the heartbeat", gap <= 0.3, True)
msg = rt.run("water_check")
check("again at once -> waits for the 60 s gap", "I wait at least 60 seconds" in msg, True)
mcu.time.advance(61)
mcu.analog[14] = 0.3 * bc.ADC_MAX                      # wet
mcu.calls.clear()
msg = rt.run("water_check")
check("wet soil -> no water", (msg.startswith("The soil is wet enough"), [c for c in mcu.calls if c[1] == "dout"]),
      (True, []))
long_pump = copy.deepcopy(PLANS["water"])
for m in long_pump["modules"]:
    if m["type"] == "pump":
        m["params"]["max_on_s"] = 30
rt, mcu = runtime(long_pump)
mcu.analog[14] = bc.ADC_MAX
rt.run("water_check", seconds=120)
on = [c[0] for c in mcu.calls if c[1] == "dout" and c[2] == 7]
check("pump never on past 10 s even if a plan asks for 30", round(on[-1] - on[0], 1) <= 10.0, True)

# --- 4. dead-man, TTL and the pump cap in the MCU model ----------------------------------
print("# dead-man and timeouts (sketch model)")
mcu = FakeMcu()
mcu.f_motor_cfg(0, 0, 5, 6, -1, 100)
mcu.f_motor(0, 60, 300)
mcu.time.advance(0.29)
check("motor TTL: still on at 290 ms", mcu.motors[0]["speed"], 60)
mcu.time.advance(0.02)
check("motor TTL: off by itself at 300 ms", mcu.motors[0]["speed"], 0)
mcu.f_io_mode(7, 3)
mcu.f_dout(7, 1)
mcu.f_motor(0, 60, 1000)
for _ in range(3):
    mcu.time.advance(0.25)
    mcu.f_heartbeat()
    mcu.f_motor(0, 60, 1000)
check("dead-man fed: pump and motor still on", (mcu.level[7], mcu.motors[0]["speed"]), (1, 60))
mcu.time.advance(0.99)
check("Python silent 990 ms: still on", mcu.level[7], 1)
mcu.time.advance(0.02)
check("Python silent 1000 ms: dead-man stops pump and motor", (mcu.level[7], mcu.motors[0]["speed"]), (0, 0))
mcu = FakeMcu()
mcu.f_io_mode(7, 3)
mcu.f_dout(7, 1)
for _ in range(39):
    mcu.time.advance(0.25)
    mcu.f_heartbeat()
check("pump pin: still on at 9.75 s while fed", mcu.level[7], 1)
mcu.time.advance(0.27)
mcu.f_heartbeat()
check("pump pin goes low at 10 s even with heartbeats", mcu.level[7], 0)
mcu = FakeMcu()
mcu.f_servo(9, 45)
mcu.f_motor_cfg(0, 0, 5, 6, -1, 50)
mcu.f_motor(0, 90, 500)
check("motor capped at max_duty", mcu.motors[0]["speed"], 50)
mcu.f_stop_all()
check("stop_all: motor off, servo holds its angle", (mcu.motors[0]["speed"], mcu.servos), (0, {9: 45}))
check("servo: a third pin gets -3", (mcu.f_servo(10, 10), mcu.f_servo(11, 10)), (10, -3))
check("servo refused on a motor pin", mcu.f_servo(5, 10), -2)

# --- 5. cancel, /stop and faults ---------------------------------------------------------
print("# cancel and /stop (real time)")


class Recorder(object):
    def __init__(self):
        self.calls = []
        self.lock = threading.Lock()

    def __call__(self, name, *a):
        with self.lock:
            self.calls.append((time.monotonic(), name) + a)
        return {"api_version": 1, "ain": 900, "heartbeat": 1000}.get(name, 0)


rec = Recorder()
rt = rr.RobotRuntime(rec)
rt.load(PLANS["line"])
cancel = threading.Event()
box = {}
th = threading.Thread(target=lambda: box.setdefault("msg", rt.run("follow_line", cancel=cancel, seconds=30)))
th.start()
time.sleep(0.4)
t_cancel = time.monotonic()
cancel.set()
th.join(2)
t_done = rec.calls[-1][0]
check("cancel: run returns 'Stopped.'", box.get("msg"), "Stopped.")
check(f"cancel: stopped within 100 ms ({(t_done - t_cancel) * 1000:.0f} ms)", t_done - t_cancel < 0.1, True)
check("cancel: last call stop_all", rec.calls[-1][1], "stop_all")
ts = [c[0] for c in rec.calls if c[1] == "heartbeat"]
check("real time: heartbeats <= 300 ms apart", max(b - a for a, b in zip(ts, ts[1:])) <= 0.3, True)

with tempfile.TemporaryDirectory() as d:
    rec = Recorder()
    hub = HardwareHub(bridge_call=rec, lego_url="http://127.0.0.1:9", config_path=os.path.join(d, "hardware.json"))
    say = hub.use_robot(PLANS["line"])
    check("use_robot: says the pins and what to say",
          ("A0 m6.OUT1" in say and "follow the line" in say), True)
    check("use_robot: saved for a restart", os.path.exists(os.path.join(d, "robot_plan.json")), True)
    hub2 = HardwareHub(bridge_call=rec, lego_url="http://127.0.0.1:9", config_path=os.path.join(d, "hardware.json"))
    check("restart: the robot is still active", hub2.runtime.loaded, True)
    check("describe lists the active robot", "robot: line-following car" in hub2.describe(), True)
    cancel = threading.Event()
    box = {}
    th = threading.Thread(target=lambda: box.setdefault("msg", hub.run_robot("follow_line", 30, None, cancel)))
    th.start()
    time.sleep(0.3)
    n0 = len(rec.calls)
    t0 = time.monotonic()
    hub.stop_all()                    # what /stop does on the MQTT thread (main.stop_everything)
    th.join(2)
    check("/stop during follow_line: stop_all reaches the sketch at once", rec.calls[n0][1], "stop_all")
    check("/stop: the behavior ends ('Stopped.') within 100 ms",
          (box.get("msg"), rec.calls[-1][0] - t0 < 0.1), ("Stopped.", True))
    check("/stop: the last call is stop_all", rec.calls[-1][1], "stop_all")
    check("robot_off", hub.robot_off().startswith("Okay, I'm not the line-following car"), True)
    check("run after off -> says how to activate", raises(lambda: hub.run_robot("follow_line"), HardwareError)
          .startswith("No robot is active"), True)

old = FakeMcu()


def old_sketch(name, *a):
    raise RuntimeError("method not found")


rt = rr.RobotRuntime(old_sketch)
rt.load(PLANS["line"])
check("old sketch: says to upload the new one", raises(lambda: rt.run("follow_line", seconds=1), rr.RuntimeRefused)
      .startswith("My microcontroller doesn't know the robot commands yet"), True)
rt, mcu = runtime("line")
mcu.role[5] = SERVO                                     # a servo still pulsing on D5
check("a busy pin stops the run with a reason", "already in use" in (raises(lambda: rt.run("follow_line", seconds=1),
                                                                            rr.RuntimeRefused) or ""), True)
check("a fault still ends with stop_all", mcu.names()[-1], "stop_all")
check("wrong behavior for this robot", raises(lambda: runtime("line")[0].run("sweep"), rr.RuntimeRefused),
      "This robot (line-following car) can't sweep. It can: follow line.")
check("refusal plan can't be used", raises(lambda: runtime(build_plans.make_plan("a drone", [], {})), rr.RuntimeRefused),
      "My last design was a refusal, so there's no robot to run.")
check("template plan (LEGO car) isn't a runtime robot",
      "LEGO motor and servo commands" in raises(lambda: runtime(build_plans.make_plan("how do I build a robot car", [], {})),
                                                rr.RuntimeRefused), True)
rt, mcu = runtime("arm")
check("'start the robot' runs the archetype's behavior", rt.default_behavior(), "pick_place")

# --- 6. planner intents and the run_robot step (never the LLM) ---------------------------
print("# intents")
check("prompt hash unchanged", planner.prompt_tag("v5"), "v5-3d137cd717")
check("run_robot is not in any grammar", "run_robot" in json.dumps(planner.PLAN_SCHEMAS), False)
for said, want in [("follow the line", ("follow_line", None, None)),
                   ("hey jim can you follow the line for 10 seconds please", ("follow_line", 10.0, None)),
                   ("avoid obstacles", ("avoid", None, None)), ("sweep", ("sweep", None, None)),
                   ("look left", ("look", None, "left")), ("look straight ahead", ("look", None, "center")),
                   ("track the nearest object", ("track", None, None)), ("go home", ("pose", None, "home")),
                   ("grab", ("pose", None, "grab")), ("open the gripper", ("pose", None, "open")),
                   ("pick and place", ("pick_place", None, None)), ("water my plant", ("water_check", None, None)),
                   ("check the soil", ("soil", None, None)), ("start the robot", ("default", None, None)),
                   ("robot follow_line for 2 minutes", ("follow_line", 120.0, None))]:
    plan = planner.intent_plan(said, robot=True)
    step = planner.validate(plan)[0] if plan else {}
    check(f"intent with a robot active {said!r}", (step.get("behavior"), step.get("seconds"), step.get("arg")), want)
for said in ["how do I build a robot that follows a line", "a robot that waves", "robot that follows a line",
             "water my plant when the soil is dry", "run the right motor", "look it up"]:
    plan = planner.intent_plan(said, robot=True)
    check(f"not a robot run: {said!r}", bool(plan) and plan["steps"][0]["skill"] == "run_robot", False)
# with no robot active, every phrase is planned exactly as before G3 (robot_intent switched off = 3a310b8)
GRID = ['Type "Hi" on the LED matrix', 'type hi', 'Hi', 'hi jim', 'send fred a message saying hi',
        'what is your yaw? reply on topic fred', 'how do I build a robot that follows a line',
        'build a robot that follows a line', 'how do I build a car that avoids walls', 'follow the line',
        'follow the line for 30 seconds', 'follow the line for 10 minutes', 'line following',
        'avoid obstacles for 10 seconds', 'drive around', 'drive around for 5 seconds', 'drive forward for 2 seconds',
        'run the left motor for 2 seconds', 'stop the motors', 'set the servo to 90 degrees',
        'I plugged a servo into pin 9', 'look left', 'look up', 'look at the closest thing', 'look around', 'scan',
        'scan the room', 'sweep', 'go home', 'home', 'reach', 'grab', 'drop', 'drop it', 'open the gripper',
        'close your hand', 'water my plants', 'water the plant if it is dry', 'check the soil', 'is the soil dry',
        'start the robot', 'run the robot', 'turn on the robot', 'go robot', 'robot follow line for 10 seconds',
        'robot left', 'robot start', 'robot home', 'robot dance', 'pick and place', 'pick it up and put it down',
        'what do you see', 'look at this', 'what is this?', 'turn the head left', 'look straight ahead',
        'look right and sweep', 'follow the line and look left', 'show a heart', 'clear the screen',
        'what time is it', 'reach for the cup', 'grab the block', 'close the claw', 'scan the area for 5 seconds',
        'follow the line for 0 seconds', 'what can I build', 'run the right motor and look left']
_real = planner.robot_intent
now_plans = [planner.intent_plan(p) for p in GRID]
planner.robot_intent = lambda t, active=False: None
base_plans = [planner.intent_plan(p) for p in GRID]
planner.robot_intent = _real
check("no robot active: %d phrases plan exactly as before G3" % len(GRID),
      [p for p, a, b in zip(GRID, now_plans, base_plans) if a != b], [])
check("the /robot tools always reach the worker", [planner.intent_plan(t)["steps"][0]["behavior"]
                                                  for t in ("robot rtt", "robot raw A2", "robot call dout 7 1")],
      ["rtt", "raw", "call"])
check("validate: 0 seconds wording", raises(lambda: planner.validate(
    {"steps": [{"skill": "run_robot", "behavior": "avoid", "seconds": 0}]}), planner.PlanError),
      "tell me how long to run the robot, more than 0 seconds")
check("validate: raw only reads A0-A5", raises(lambda: planner.validate(
    {"steps": [{"skill": "run_robot", "behavior": "raw", "arg": "d7"}]}), planner.PlanError), "I can read pins A0 to A5")
check("validate: 5 minutes is refused", raises(lambda: planner.validate(
    {"steps": [{"skill": "run_robot", "behavior": "avoid", "seconds": 300}]}), planner.PlanError) is not None, True)
check("validate: unknown behavior refused", raises(lambda: planner.validate(
    {"steps": [{"skill": "run_robot", "behavior": "fly"}]}), planner.PlanError) is not None, True)

# --- 6b. safety review fixes ------------------------------------------------------------
print("# review fixes")
# a servo left on D10 (checklist section 2), then the line follower drives D10 as M2A
mcu = FakeMcu()
mcu("servo", 10, 90)
rt, _ = runtime("line", mcu)
check("load sends nothing to the board (it may run on the MQTT thread)", [c[1] for c in mcu.calls], ["servo"])
rt.run("follow_line", seconds=0.3)
first_cfg = next(i for i, c in enumerate(mcu.calls) if c[1] == "motor_cfg")
check("leftover servo on D10 released before the motor driver is set up",
      any(c[1:] == ("servo", 10, -1) for c in mcu.calls[:first_cfg]), True)
check("no servo pulses left after the run", mcu.servos, {})
mcu = FakeMcu()
mcu("servo", 10, 90)
rt, _ = runtime("line", mcu)
rt.stop_all()                                            # /stop before the first run
check("/stop right after /robot use also stops a servo on a pin the robot repurposes", mcu.servos, {})
# turret (D9/D12 servos) -> avoider (ECHO on D12)
rt, mcu = runtime("turret")
rt.run("look", arg="left")
rt.unload()
check("unload releases the old plan's software servos", mcu.servos, {})
rt2 = rr.RobotRuntime(mcu, clock=mcu.time.clock, wait=mcu.time.wait)
rt2.load(PLANS["avoid"])
mcu.distance = lambda t: 900
check("turret then avoider: ping on D12 works", rt2.run("avoid", seconds=0.3).startswith("Drove"), True)
rt, mcu = runtime("turret")
rt.run("look", arg="up")
check("the active plan's servos hold through stop_all", (rt.stop_all(), sorted(mcu.servos)), (None, [9, 12]))
check("sketch model: no servo on a ping pin", (mcu.f_ping(7, 13), mcu.f_servo(13, 90)), (-1, -2))
# /stop that lands before the first tick
rt, mcu = runtime("water")
mcu.analog[14] = bc.ADC_MAX
ev = threading.Event()
ev.set()
check("cancel already set: pump never turns on", (rt.run("water_check", cancel=ev),
                                                   [c for c in mcu.calls if c[1] == "dout"]), ("Stopped.", []))
rt, mcu = runtime("line")
check("cancel already set: no motor command", (rt.run("follow_line", cancel=ev),
                                                [c for c in mcu.calls if c[1] == "motor"]), ("Stopped.", []))
# /robot use while a run is active: refused, nothing stopped
rt, mcu = runtime("line")
rt.running = "follow_line"
n0 = len(mcu.calls)
check("load while running: refused", raises(lambda: rt.load(PLANS["line"]), rr.RuntimeRefused), "I'm running follow_line; say stop first.")
check("load while running: no call, the run isn't stopped", (mcu.calls[n0:], rt._stop.is_set()), ([], False))
rt.running = None
# PCA9685 plans keep A4/A5 off limits on the Python side too
pca = copy.deepcopy(PLANS["arm"])
pca["pins"]["A4"] = "m9.X"
rt, mcu = runtime(pca)
check("PCA plan: A4 refused by SafeBridge", raises(lambda: rt.bus("ain", 18), bc.ContractError) is not None, True)
# pca_init once per load
rt, mcu = runtime("arm")
rt.run("pose", arg="home")
rt.run("pose", arg="reach")
check("pca_init once per load, not per run", mcu.names().count("pca_init"), 1)
rt.load(PLANS["arm"])
rt.run("pose", arg="home")
check("... and again after a new /robot use", mcu.names().count("pca_init"), 2)
# unparseable replies are errors, never 0
for bad in (None, "12", 1.5, True, float("nan")):
    check(f"SafeBridge: reply {bad!r} is an error", raises(lambda: bc.SafeBridge(lambda *a: bad, {14})("ain", 14),
                                                           bc.BridgeReplyError) is not None, True)
rt = rr.RobotRuntime(lambda n, *a: None if n == "ain" else (1 if n == "api_version" else 0))
rt.load(PLANS["line"])
check("a garbage ain reply stops the run with a reason", "answered ain with None" in
      (raises(lambda: rt.run("follow_line", seconds=1), rr.RuntimeRefused) or ""), True)
# the pump's 60 s rest survives /robot use and a restart
with tempfile.TemporaryDirectory() as d:
    state = os.path.join(d, "robot_state.json")
    wall = [1000.0]
    mcu = FakeMcu()
    mk = lambda: rr.RobotRuntime(mcu, clock=mcu.time.clock, wait=mcu.time.wait, state_path=state,   # noqa: E731
                                 wall=lambda: wall[0] + mcu.time.t)
    rt = mk()
    rt.load(PLANS["water"])
    mcu.analog[14] = bc.ADC_MAX
    rt.run("water_check")
    rt.load(PLANS["water"])                                # /robot use again
    check("pump rest kept across /robot use", "I wait at least 60 seconds" in rt.run("water_check"), True)
    rt = mk()                                              # a restart: new runtime, same state file
    rt.load(PLANS["water"])
    check("pump rest kept across a restart", "I wait at least 60 seconds" in rt.run("water_check"), True)
    mcu.time.advance(61)
    check("after 60 s it may water again", rt.run("water_check").startswith("The soil was dry"), True)
# debug tools: raw reads and the heartbeat hold
rt, mcu = runtime("line")
mcu.analog[16] = 512
check("raw read A2", rt.read_raw("A2"), 512)
check("raw read refuses D7", raises(lambda: rt.read_raw("D7"), rr.RuntimeRefused), "I can read A0 to A5, not D7.")
mcu = FakeMcu()
rt = rr.RobotRuntime(mcu, clock=mcu.time.clock, wait=mcu.time.wait)
rt.debug_call("io_mode", [7, 3])
rt.debug_call("dout", [7, 1])
check("debug beat 12: heartbeats for 12 s", rt.debug_call("beat", [12]) >= 45, True)
check("... and the sketch's 10 s pump cap still turned the pump off", mcu.level[7], 0)
check("debug call skips the Python checks (the sketch's refusal shows)", rt.debug_call("io_mode", [0, 1]), bc.ERR_PIN)
with tempfile.TemporaryDirectory() as d:
    hub = HardwareHub(bridge_call=FakeMcu(), lego_url="http://127.0.0.1:9", config_path=os.path.join(d, "hardware.json"))
    check("debug calls are off by default", raises(lambda: hub.robot_debug_call("dout", [7, 1]), HardwareError),
          "Debug calls are off. Send /robot debug on first (board testing only).")
    hub.robot_debug(True)
    check("debug on: a raw call goes through", hub.robot_debug_call("api_version", []), "api_version() -> 1")


# --- 6c. the arm's base stays in the front half (the layout's swing-clearance assumption) --------
print("# arm base limits")
rt, mcu = runtime("arm")
arm = rt._find(md.Arm)
check("default base limits: +-90 deg around +x = servo 0..180", (arm.base_lo, arm.base_hi), (0, 180))
narrow = copy.deepcopy(PLANS["arm"])
for m in narrow["modules"]:
    if m["type"] == "arm_ndof":
        m["params"].update(base_front_deg=60, poses={"drop": [170, 60, 110], "reach": [-20, 45, 120]})
rt, mcu = runtime(narrow)
arm = rt._find(md.Arm)
check("base pointing +x at 60 deg: allowed 0..150", (arm.base_lo, arm.base_hi), (0, 150))
check("poses are clamped into the front half", (arm.pose_angles("drop")[0], arm.pose_angles("reach")[0]), (150, 0))
rt.run("pick_place", seconds=30)
base_us = [c[3] for c in mcu.calls if c[1] == "pca_us" and c[2] == 0]
check("pick and place never sends the base past the front half",
      (min(base_us) >= bc.servo_us(0), max(base_us) <= bc.servo_us(150)), (True, True))
check("a direct base command is clamped too", arm.joints[0].set(179), 150)
check("debug call past the limit goes through, with a warning",
      "WARNING: the arm base is outside its front half (0-150 deg)" in str(rt.debug_call("pca_us", [0, bc.servo_us(170)])), True)
check("debug call inside the limit: no warning", rt.debug_call("pca_us", [0, bc.servo_us(90)]), bc.servo_us(90))
check("debug calls only while /robot debug is on (hub guard tested below)", True, True)


# --- 6d. "design ..." and "yes, build that" (phone-stage findings) ---------------------------
print("# design and build-that")
for said, goal in [("design a robot that waters plants", "a robot that waters plants"),
                   ("design me a robot arm", "a robot arm"), ("can you design a line follower", "a line follower"),
                   ("hey jim, could you design me a car that avoids walls please", "a car that avoids walls")]:
    check(f"{said!r} -> build_plan", planner.intent_plan(said), {"steps": [{"skill": "build_plan", "goal": goal}]})
FOLLOW = ["yes build that", "build that", "do it", "yes, do it", "yes please", "make that one", "build the closest one",
          "okay build it", "let's do it"]
check("follow-ups with an offer pending -> build_suggested",
      [p for p in FOLLOW if planner.intent_plan(p, suggested=True) != {"steps": [{"skill": "build_suggested"}]}], [])
check("follow-ups with nothing offered: planned as before", [planner.intent_plan(p) == planner.intent_plan(p, suggested=False)
                                                             for p in FOLLOW], [True] * len(FOLLOW))
check("'yes' after jim asked 'What is it?' stays an answer, not a build",
      planner.intent_plan("yes", asked=True, suggested=True) == planner.intent_plan("yes", asked=True), True)
changed = [p for p in GRID if planner.intent_plan(p, suggested=True) != planner.intent_plan(p)]
check("offer pending: none of the grid phrases change", changed, [])
check("validate accepts build_suggested", planner.validate({"steps": [{"skill": "build_suggested"}]}),
      [{"skill": "build_suggested"}])


# --- 7. the executor: run_robot, last plan saved, refusal plans published ----------------
print("# executor")
import skills  # noqa: E402


class Disp(object):
    def show(self, s):
        pass

    def clear(self):
        pass


class NoImu(object):
    def snapshot(self):
        return None


with tempfile.TemporaryDirectory() as d:
    out = []
    rec = Recorder()
    hub = HardwareHub(bridge_call=rec, lego_url="http://127.0.0.1:9", config_path=os.path.join(d, "hardware.json"))
    ex = skills.Executor(Disp(), NoImu(), lambda t, m: out.append((t, m)), lambda: "", "r", hardware=hub,
                         builder=build_plans, plan_topic="plan")
    ex.last_plan_path = os.path.join(d, "last_plan.json")
    ex.run([{"skill": "build_plan", "goal": "a robot that follows a black line"}])
    saved = json.load(open(ex.last_plan_path, encoding="utf-8"))
    check("build_plan saves the design for /robot use", (saved["design"]["archetype"], [t for t, _ in out]),
          ("line_follower", ["plan", "r"]))
    out.clear()
    ex.run([{"skill": "build_plan", "goal": "a drone"}])
    sent = [json.loads(m) for t, m in out if t == "plan"]
    check("refusal plan reaches the phone's plan topic (reason and closest build)",
          (len(sent), sent[0]["refusal"]["code"] if sent else None, bool(sent and sent[0]["refusal"]["closest"])),
          (1, "flight", True))
    check("a refusal doesn't replace the saved design",
          json.load(open(ex.last_plan_path, encoding="utf-8"))["design"]["archetype"], "line_follower")
    check("the refusal's closest build is offered", ex.has_suggestion(), True)
    out.clear()
    ex.run([{"skill": "build_suggested"}])
    sent = [json.loads(m) for t, m in out if t == "plan"]
    check("'yes, build that' builds the closest offer", (sent[0]["goal"] if sent else None, sent[0].get("refusal") if sent else 1),
          ("a pan-tilt turret that looks up at the sky", None))
    check("the offer is used once", ex.has_suggestion(), False)
    try:
        ex.run([{"skill": "build_suggested"}])
        check("build_suggested with no offer -> SkillError", "ran", "SkillError")
    except skills.SkillError as e:
        check("build_suggested with no offer says so", str(e).startswith("I haven't offered a build"), True)
    ex.run([{"skill": "build_plan", "goal": "a time machine"}])
    check("an unclear goal offers its first example", ex.suggestion[0], "a robot that follows a black line")
    ex.suggestion = (ex.suggestion[0], time.monotonic() - 301)
    check("the offer expires after 5 minutes", (ex.has_suggestion(), ex.take_suggestion()), (False, None))
    ex.run([{"skill": "build_plan", "goal": "a drone"}])
    ex.run([{"skill": "build_plan", "goal": "a robot that follows a black line"}])
    check("a normal design clears the offer", ex.has_suggestion(), False)
    ex.last_plan_path = None
    out.clear()
    try:
        ex.run([{"skill": "run_robot", "behavior": "follow_line", "seconds": 1, "arg": None}])
        check("run_robot without /robot use -> SkillError", "ran", "SkillError")
    except skills.SkillError as e:
        check("run_robot without /robot use -> says how", str(e).startswith("no robot is active"), True)
    hub.use_robot(saved)
    ex.run([{"skill": "run_robot", "behavior": "default", "seconds": 0.5, "arg": None}])
    check("run_robot after /robot use: runs and says the result", out[-1], ("r", "Followed the line for 1 seconds."))

# --- 8. standalone export (structure only: no compiler here) -----------------------------
print("# standalone .ino")
for key, plan in PLANS.items():
    ino = plan_v2.standalone_ino(plan)
    lines = ino.splitlines()
    consts = [l for l in lines if l.startswith("const int ") and "//" in l]
    tags = [l.split("//")[1].strip() for l in consts]
    flat = [t for tag in tags for t in tag.split(", ")]
    check(f"{key}: warning first", lines[0].startswith("// WARNING: Uploading this replaces jim's own sketch"), True)
    check(f"{key}: braces and parentheses balance", (ino.count("{") == ino.count("}"), ino.count("(") == ino.count(")")),
          (True, True))
    check(f"{key}: every plan pin appears", sorted(p for p in plan["pins"] if p not in ("SDA", "SCL")),
          sorted(t for t in flat if t != "pca9685" and (t.startswith(("D", "A", "pca9685:")))))
    check(f"{key}: no pin defined twice", len(flat) == len(set(flat)), True)
check("refusal and template plans export nothing",
      (plan_v2.standalone_ino(build_plans.make_plan("a drone", [], {})),
       plan_v2.standalone_ino(build_plans.make_plan("how do I build a robot car", [], {}))), ("", ""))

print("\nall passed" if not FAILS else f"\n{FAILS} FAILED")
sys.exit(1 if FAILS else 0)

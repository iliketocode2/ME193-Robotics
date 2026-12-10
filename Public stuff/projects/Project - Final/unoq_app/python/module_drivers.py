"""One small class per module type, built from a plan v2 module (its pins and params), plan G3.3.

Every driver talks to the sketch only through a bridge_contract.SafeBridge (`bus`), so every call is
checked against the contract and the plan's own pins first. Drivers don't loop or sleep; the
behaviors in robot_runtime.py do, so /stop and the heartbeat stay in one place.

Wave 1: DiffDrive (drive_diff2), LineArray (line_array), Ultrasonic (sense_ultrasonic), PanTilt
(pan_tilt), Arm + Gripper (arm_ndof, gripper; through a PcaBoard or on direct pins), SoilSensor
(sense_soil), Pump (pump), ServoJoint (servo_joint). build(plan, bus) makes them all.

Numbers that are calibration rather than physics (pose angles, sensor thresholds, the default speed
cap) have defaults here marked [Verify] and can be overridden by the module's params in the plan.
Physical limits (pump on-time and gap, motor TTL) come from components.json defaults.physics.

Standard library only, Python 3.9 syntax.
"""

import bridge_contract as bc

try:
    import components
except Exception:          # a stripped-down copy without the parts library still imports
    components = None

DEFAULT_MAX_DUTY = 80      # % PWM cap for a first run [Verify]; a module param max_duty overrides it
MOTOR_TTL_MS = 300         # every drive command lapses after this unless refreshed (behaviors tick ~20 Hz)
PCA_DEFAULT_ADDR = 0x40


class DriverError(Exception):
    """A driver can't do what was asked; the message is a sentence jim can say."""


def _physics():
    try:
        return dict(components.load().get("defaults", {}).get("physics", {}))
    except Exception:
        return {}


def limits():
    """The runtime's physical limits from components.json (with the plan's G3 values as fallback)."""
    p = _physics()
    return {"pump_max_on_s": float(p.get("pump_max_on_s", 10)),
            "pump_min_gap_s": float(p.get("pump_min_gap_s", 60)),
            "motor_ttl_ms": int(p.get("motor_ttl_ms", bc.MOTOR_TTL_MAX_MS))}


def _comp(cid):
    try:
        return components.component(cid) or {}
    except Exception:
        return {}


def slot_component(module, slot, default=None):
    """The component id in a module's slot ("driver" -> "maker_drive")."""
    for c in module.get("components") or []:
        if c.get("slot") == slot:
            return c.get("component")
    if module.get("component") and not module.get("components"):
        return module["component"]
    return default


def _pin(module, sig):
    """The pin code a module signal is wired to, or raise."""
    where = (module.get("pins") or {}).get(sig)
    code = bc.pin_code(where)
    if code is None:
        raise DriverError("%s's %s isn't on a pin I can use (%s)" % (module.get("label") or module.get("id"), sig, where))
    return code


def _check(result, what):
    if result in bc.ERRORS:
        raise DriverError("%s failed on my microcontroller: %s" % (what, bc.ERRORS[result]))
    return result


# ── outputs ─────────────────────────────────────────────────────────────────────────────


class ServoOut(object):
    """One servo on a direct pin ("D9", the sketch's software pulses) or a PCA9685 channel ("pca9685:2")."""

    def __init__(self, bus, where, lo=0, hi=180, label="servo"):
        self.bus = bus
        self.label = label
        self.lo, self.hi = int(lo), int(hi)
        self.pca = bc.pca_channel(where)
        self.pin = None if self.pca is not None else bc.pin_code(where)
        if self.pca is None and self.pin is None:
            raise DriverError("the %s isn't on a pin or servo-board channel (%s)" % (label, where))
        self.angle = None

    def set(self, angle):
        a = max(self.lo, min(self.hi, int(round(angle))))
        if self.pca is not None:
            _check(self.bus("pca_us", self.pca, bc.servo_us(a)), "moving the %s" % self.label)
        else:
            r = self.bus("servo", self.pin, a)
            if r == bc.ERR_BUSY:
                raise DriverError("my microcontroller has only 2 servo channels and both are busy; "
                                  "release the other servo or use a PCA9685 board")
            if r == -2:
                raise DriverError("my microcontroller won't make servo pulses on %s" % bc.pin_name(self.pin))
        self.angle = a
        return a

    def step_toward(self, target, max_step):
        """Move at most max_step degrees toward target. Returns True when there."""
        target = max(self.lo, min(self.hi, int(round(target))))
        if self.angle is None:
            self.set(target)
            return True
        d = target - self.angle
        if abs(d) <= max_step:
            self.set(target)
            return True
        self.set(self.angle + (max_step if d > 0 else -max_step))
        return False


class PcaBoard(object):
    """PCA9685 servo board on the SDA/SCL header (Wire)."""
    type = "servo_board"

    def __init__(self, bus, module):
        self.bus = bus
        self.module = module
        addrs = (_comp(slot_component(module, "board", "pca9685")).get("needs") or {}).get("i2c_addr") or []
        self.addr = int((module.get("params") or {}).get("addr", addrs[0] if addrs else PCA_DEFAULT_ADDR))

    def setup(self):
        r = self.bus("pca_init", self.addr)
        if r == bc.ERR_SETUP:
            raise DriverError("nothing answered at the servo board's address 0x%02X; check SDA, SCL and its power"
                              % self.addr)
        _check(r, "setting up the servo board")


class DiffDrive(object):
    """Two DC motors through a driver board (drive_diff2). Channel A = left, B = right
    (swap with params.swap; flip a side with params.invert_left / invert_right) [Verify] per build."""
    type = "drive_diff2"

    def __init__(self, bus, module):
        self.bus = bus
        self.module = module
        params = module.get("params") or {}
        self.driver_id = slot_component(module, "driver", "maker_drive")
        needs = _comp(self.driver_id).get("needs") or {}
        style = needs.get("style", "two_input")
        self.style = 0 if style == "two_input" else 1
        self.max_duty = max(1, min(100, int(params.get("max_duty", DEFAULT_MAX_DUTY))))
        self.invert = (bool(params.get("invert_left")), bool(params.get("invert_right")))
        self.channels = []                    # [(a, b, en)] for channel A, B
        sigs = needs.get("signals") or []
        for ch in ("A", "B"):
            mine = [s for s in sigs if s.get("ch") == ch]
            if self.style == 0:
                if len(mine) < 2:
                    raise DriverError("I don't know the %s's channel %s inputs" % (self.driver_id, ch))
                a, b, en = _pin(module, mine[0]["name"]), _pin(module, mine[1]["name"]), -1
            else:
                pwm = [s for s in mine if s.get("cap") == "pwm"]
                gpio = [s for s in mine if s.get("cap") != "pwm"]
                if len(pwm) != 1 or len(gpio) != 2:
                    raise DriverError("I don't know the %s's channel %s pins" % (self.driver_id, ch))
                en, a, b = _pin(module, pwm[0]["name"]), _pin(module, gpio[0]["name"]), _pin(module, gpio[1]["name"])
            self.channels.append((a, b, en))
        if params.get("swap"):
            self.channels.reverse()
        self.speeds = (0, 0)

    def pins(self):
        return [p for ch in self.channels for p in ch if p != -1]

    def setup(self):
        for i, (a, b, en) in enumerate(self.channels):
            _check(self.bus("motor_cfg", i, self.style, a, b, en, self.max_duty), "setting up the motor driver")

    def drive(self, left, right, ttl_ms=MOTOR_TTL_MS):
        """left/right -100..100; capped at max_duty; each lapses after ttl_ms unless refreshed."""
        out = []
        for i, v in enumerate((left, right)):
            v = max(-self.max_duty, min(self.max_duty, int(round(v))))
            if self.invert[i]:
                v = -v
            out.append(_check(self.bus("motor", i, v, int(ttl_ms)), "running the motors"))
        self.speeds = (int(round(left)), int(round(right)))
        return out

    def stop(self):
        for i in range(len(self.channels)):
            self.bus("motor", i, 0, 0)
        self.speeds = (0, 0)


class Pump(object):
    """A pump through a logic-level MOSFET module (pump). Never on longer than max_on_s (at most
    components.json pump_max_on_s), never again within min_gap_s. The sketch also drives the pin low
    after 10 s and on stop_all / the dead-man."""
    type = "pump"

    def __init__(self, bus, module, clock):
        self.bus = bus
        self.module = module
        self.clock = clock
        lim = limits()
        params = module.get("params") or {}
        self.pin = _pin(module, "SIG")
        self.max_on_s = min(float(params.get("max_on_s", 3)), lim["pump_max_on_s"])
        self.min_gap_s = max(float(params.get("min_gap_s", lim["pump_min_gap_s"])), lim["pump_min_gap_s"])
        self.last_off = None
        self.on = False

    def setup(self):
        _check(self.bus("io_mode", self.pin, bc.IO_MODES["kill"]), "setting up the pump pin")

    def wait_left(self):
        """Seconds until the pump may run again (0 = now)."""
        if self.last_off is None:
            return 0.0
        return max(0.0, self.min_gap_s - (self.clock() - self.last_off))

    def start(self):
        if self.wait_left() > 0:
            raise DriverError("I ran the pump %d seconds ago; I wait at least %d seconds between runs"
                              % (self.clock() - self.last_off, self.min_gap_s))
        _check(self.bus("dout", self.pin, 1), "starting the pump")
        self.on = True

    def stop(self):
        try:
            self.bus("dout", self.pin, 0)
        finally:
            if self.on:
                self.last_off = self.clock()
            self.on = False


# ── sensors ─────────────────────────────────────────────────────────────────────────────


class LineArray(object):
    """n reflective sensors (line_array): read() -> [0..1], 1 = dark (on the line) with params.dark_high
    (TCRT5000 modules read high over black tape [Verify]); position() -> -1 (left) .. 1 (right), None = no line."""
    type = "line_array"

    def __init__(self, bus, module):
        self.bus = bus
        self.module = module
        params = module.get("params") or {}
        names = sorted((module.get("pins") or {}), key=lambda s: (len(s), s))
        self.pins = [_pin(module, s) for s in names]
        if len(self.pins) < 2:
            raise DriverError("a line follower needs at least 2 line sensors")
        self.dark_high = bool(params.get("dark_high", True))
        self.threshold = float(params.get("threshold", 0.5))   # [Verify]: measure tape and floor once

    def read(self):
        out = []
        for p in self.pins:
            raw = _check(self.bus("ain", p), "reading a line sensor")
            v = max(0.0, min(1.0, raw / float(bc.ADC_MAX)))
            out.append(v if self.dark_high else 1.0 - v)
        return out

    def position(self, values=None):
        values = self.read() if values is None else values
        on = [v if v >= self.threshold else 0.0 for v in values]
        total = sum(on)
        if total <= 0:
            return None
        n = len(values)
        weights = [-1.0 + 2.0 * i / (n - 1) for i in range(n)]
        return sum(w * v for w, v in zip(weights, on)) / total


class Ultrasonic(object):
    """HC-SR04 (sense_ultrasonic): distance_mm() -> mm, or None when nothing echoes (far or no sensor)."""
    type = "sense_ultrasonic"

    def __init__(self, bus, module):
        self.bus = bus
        self.module = module
        self.trig = _pin(module, "TRIG")
        self.echo = _pin(module, "ECHO")

    def distance_mm(self):
        r = self.bus("ping", self.trig, self.echo)
        if r == bc.NO_ECHO:
            return None
        return _check(r, "reading the distance sensor")


class SoilSensor(object):
    """Capacitive soil sensor (sense_soil): wetness() -> 0 (dry air) .. 1 (in water). It reads lower
    when wet; dry_raw / wet_raw (ADC counts) calibrate it [Verify]: air and a glass of water."""
    type = "sense_soil"

    def __init__(self, bus, module):
        self.bus = bus
        self.module = module
        params = module.get("params") or {}
        self.pin = _pin(module, "AOUT")
        self.dry_raw = float(params.get("dry_raw", 0.85 * bc.ADC_MAX))   # [Verify]
        self.wet_raw = float(params.get("wet_raw", 0.40 * bc.ADC_MAX))   # [Verify]
        self.dry_below = float(params.get("dry_below", 0.35))           # wetter than this: no water [Verify]

    def raw(self):
        return _check(self.bus("ain", self.pin), "reading the soil sensor")

    def wetness(self, samples=5):
        vals = [self.raw() for _ in range(max(1, samples))]
        r = sum(vals) / float(len(vals))
        span = self.dry_raw - self.wet_raw
        w = (self.dry_raw - r) / span if span else 0.0
        return max(0.0, min(1.0, w))


# ── servo mechanisms ──────────────────────────────────────────────────────────────────


class ServoJoint(object):
    """One servo joint (servo_joint)."""
    type = "servo_joint"

    def __init__(self, bus, module):
        params = module.get("params") or {}
        where = (module.get("pins") or {}).get("SIG")
        self.servo = ServoOut(bus, where, params.get("min_deg", 0), params.get("max_deg", 180), "servo")
        self.module = module


class PanTilt(object):
    """Two servos (pan_tilt): SIG1 pans, SIG2 tilts. Named looks: left, right, up, down, center [Verify]."""
    type = "pan_tilt"
    LOOKS = {"left": (150, None), "right": (30, None), "up": (None, 60), "down": (None, 120),
             "center": (90, 90)}

    def __init__(self, bus, module):
        params = module.get("params") or {}
        pins = module.get("pins") or {}
        self.module = module
        self.pan = ServoOut(bus, pins.get("SIG1"), params.get("pan_min", 20), params.get("pan_max", 160), "pan servo")
        self.tilt = ServoOut(bus, pins.get("SIG2"), params.get("tilt_min", 45), params.get("tilt_max", 135), "tilt servo")

    def look(self, name):
        pan, tilt = self.LOOKS[name]
        # an axis that hasn't moved yet goes to the middle, so both servos hold a known angle
        if pan is not None or self.pan.angle is None:
            self.pan.set(90 if pan is None else pan)
        if tilt is not None or self.tilt.angle is None:
            self.tilt.set(90 if tilt is None else tilt)
        return self.pan.angle, self.tilt.angle


class Arm(object):
    """A servo arm (arm_ndof): SIG1 base, SIG2 shoulder, SIG3 elbow (, SIG4 wrist). Named poses in
    degrees per joint, overridable with params.poses [Verify] on the real arm before carrying anything."""
    type = "arm_ndof"
    POSES = {"home": [90, 90, 90, 90], "reach": [90, 45, 120, 90], "lift": [90, 100, 70, 90],
             "drop": [150, 60, 110, 90]}

    def __init__(self, bus, module):
        params = module.get("params") or {}
        pins = module.get("pins") or {}
        self.module = module
        self.n = int(params.get("n", len(pins)))
        self.link_mm = float(params.get("link_mm", 80))
        names = ["base", "shoulder", "elbow", "wrist"]
        self.joints = [ServoOut(bus, pins.get("SIG%d" % (i + 1)), 0, 180, names[min(i, 3)] + " servo")
                       for i in range(self.n)]
        # The layout keeps the arm's swing clear of jim only for a base that turns at most +-90 deg
        # toward the robot's front (+x). front_deg: the base servo angle that points along +x [Verify].
        self.base_front = int(params.get("base_front_deg", 90))
        self.base_yaw_max = min(90, int(params.get("base_yaw_max_deg", 90)))
        self.base_lo, self.base_hi = self.base_limits()
        if self.joints:
            self.joints[0].lo, self.joints[0].hi = self.base_lo, self.base_hi
        self.poses = dict(self.POSES)
        self.poses.update(params.get("poses") or {})

    def base_limits(self):
        """Base servo angles allowed: the front half (+-90 deg around +x), inside the servo's 0..180."""
        return max(0, self.base_front - self.base_yaw_max), min(180, self.base_front + self.base_yaw_max)

    def pose_angles(self, name):
        a = self.poses[name]
        out = [a[i] if i < len(a) else 90 for i in range(self.n)]
        if out:
            out[0] = max(self.base_lo, min(self.base_hi, out[0]))
        return out

    def ik(self, x_mm, z_mm):
        """Shoulder and elbow angles (degrees, 90 = straight up / straight on) that put the tip of two
        equal links at reach x and height z above the shoulder; None if out of reach."""
        import math
        L = self.link_mm
        d2 = x_mm * x_mm + z_mm * z_mm
        c = (d2 - 2 * L * L) / (2 * L * L)
        if not -1.0 <= c <= 1.0:
            return None
        elbow = math.acos(c)
        shoulder = math.atan2(z_mm, x_mm) + math.atan2(L * math.sin(elbow), L + L * math.cos(elbow))
        return [round(math.degrees(shoulder)), round(90 + math.degrees(elbow))]

    def step_toward(self, angles, max_step):
        done = True
        for j, a in zip(self.joints, angles):
            done = j.step_toward(a, max_step) and done
        return done


class Gripper(object):
    """A one-servo gripper (gripper): open / close angles [Verify] per printed gripper."""
    type = "gripper"

    def __init__(self, bus, module):
        params = module.get("params") or {}
        self.module = module
        self.servo = ServoOut(bus, (module.get("pins") or {}).get("SIG"), 0, 180, "gripper servo")
        self.open_deg = int(params.get("open_deg", 30))
        self.closed_deg = int(params.get("closed_deg", 100))

    def open(self):
        return self.servo.set(self.open_deg)

    def close(self):
        return self.servo.set(self.closed_deg)


# plan module "driver" -> class (components.json drivers)
REGISTRY = {"diff_drive": DiffDrive, "line_array": LineArray, "ultrasonic": Ultrasonic, "soil": SoilSensor,
            "pump": Pump, "servo_joint": ServoJoint, "pan_tilt": PanTilt, "arm": Arm, "gripper": Gripper}


def build(plan, bus, clock):
    """{module id: driver} for every module the runtime knows, plus a PcaBoard when the plan has one.
    Returns (drivers, skipped): skipped lists (module id, driver name) with no class yet."""
    drivers, skipped = {}, []
    for m in plan.get("modules") or []:
        if m.get("type") == "servo_board":
            drivers[m["id"]] = PcaBoard(bus, m)
            continue
        name = m.get("driver")
        if not name:
            continue
        cls = REGISTRY.get(name)
        if cls is None:
            skipped.append((m.get("id"), name))
            continue
        drivers[m["id"]] = cls(bus, m, clock) if cls is Pump else cls(bus, m)
    return drivers, skipped


def plan_pin_codes(plan):
    """Every pin code the plan wires (the Python-side whitelist for SafeBridge)."""
    out = set()
    for pin in (plan.get("pins") or {}):
        code = bc.pin_code(pin)
        if code is not None:
            out.add(code)
    return out

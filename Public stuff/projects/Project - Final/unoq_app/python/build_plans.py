"""Build plans: "how do I make the right motor run?" answered from the parts jim has seen.

When someone asks jim to run a motor, drive, turn, move a servo or read the
yaw and that hardware isn't connected, jim answers with a plan built from the
parts the user has shown it: what to use, what's missing, a wiring table,
ready-to-run code, which 3D-printable parts to print, and numbered steps.

No language model writes these (the board's model makes about 2 tokens/s), so
everything here is templates picked by keyword rules. Standard library only;
one JSON read at import (components.json, via components.py). make_plan itself
is pure: no I/O, deterministic, well under 50 ms.

    make_plan(goal, inventory, hardware) -> PLAN dict (see SPEC / main.py)
    summary(plan) -> 1-3 spoken sentences, <= 300 characters

Every plan has jim (the Arduino UNO Q running this code) in "have", a printed tray for it,
and a row that powers it untethered (decision D1: a USB-C power bank into jim's USB-C; the
AA pack runs only the motors, because 4 x AA is below VIN's 7.0 V minimum; a 2S LiPo goes to
VIN when there is no AA pack). Plan keys besides SPEC's: "board" ("unoq"), "measure"
([{id, label, what}] for parts the student hasn't measured), "unused" (the user's parts the
plan doesn't use, such as an HC-SR04) and "unknown" (names that match no part kind).

Design preference, cheapest working build first:
  1. LEGO Education motors: they pair with jim over Bluetooth, no wiring, and
     the code is Python against this repo's lelib.py (never SPIKE Prime's hub).
  2. A hobby servo on a UNO Q PWM pin (signal D9, 5V, GND).
  3. DC motors through a motor driver (Cytron Maker Drive by default; L298N, TB6612,
     DRV8833, L293D, MX1508) with a battery for motor power and a common ground; code
     is an Arduino sketch.
A design that needs fewer missing parts beats a preferred one that needs more.
"""

import math
import re

import components
import composer
import feasibility
import layout_hint
import pins as pin_alloc
import plan_v2
import repair

STL_BASE = "cad/"

# ── inventory: free-text part names -> part kinds ────────────────────────────

# (kind, readable name, regex). Order matters: the first match wins, so the
# specific kinds ("motor driver", "servo motor", "LEGO motor") come before the
# catch-all "motor". The rows live in components.json "kinds" (shared with the
# phone page); this is the same list of tuples as before.
KINDS = components.kinds()

NUMBER_WORDS = {"a": 1, "an": 1, "one": 1, "two": 2, "pair": 2, "three": 3, "four": 4, "five": 5, "six": 6}


def part_kind(name):
    """Map a free-text part name to a kind ("my 12V dc motor" -> "dc_motor"), or None."""
    text = name.lower()
    for kind, _, pattern in KINDS:
        if re.search(pattern, text):
            return kind
    return None


def _count(name):
    """How many the name says: "2 TT motors", "two servos", "a pair of wheels", "servo x3" -> n (default 1)."""
    text = name.lower().strip()
    # a leading number is a count ("2 TT motors", "3x servo"), not a rating ("12V motor", "6 V motor")
    m = re.match(r"(\d+)\s*[x×]?\s+(?!(?:v|volts?|mm|mah|rpm|kg)\b)", text) or re.search(r"\b[x×]\s*(\d+)\b", text)
    if m:
        return max(1, min(int(m.group(1)), 20))
    first = re.match(r"(?:my\s+|some\s+)?(\w+)", text)
    if first and first.group(1) in NUMBER_WORDS:
        return NUMBER_WORDS[first.group(1)]
    if re.search(r"\b(wheels|motors|servos|tires|tyres)\b", text):
        return 2
    return 1


class Inventory:
    """Counts per kind plus the user's own name for each kind (so the plan says "your TT motor")."""

    def __init__(self, inventory, hardware):
        self.count, self.names = {}, {}
        self.all_names = {}          # kind -> every name the user has for it (driver_model looks at all of them)
        self.connected = set()
        self.listed = []             # (name, kind) for every recognised name, in order
        self.unknown = []            # names that match no kind ("flux capacitor")
        for raw in inventory or []:
            if not isinstance(raw, str) or not raw.strip():
                continue
            kind = part_kind(raw)
            if kind is None:
                if raw.strip() not in self.unknown:
                    self.unknown.append(raw.strip())
                continue
            self.listed.append((raw.strip(), kind))
            self.count[kind] = self.count.get(kind, 0) + _count(raw)
            self.names.setdefault(kind, raw.strip())
            self.all_names.setdefault(kind, []).append(raw.strip())
        hw = hardware if isinstance(hardware, dict) else {}
        ready = {n for n, v in hw.items() if isinstance(v, dict) and v.get("ready")}
        kinds = {n: (v.get("kind") if isinstance(v, dict) else None) for n, v in hw.items()}
        if {"left", "right"} <= ready and kinds.get("left") == kinds.get("right") == "lego":
            self._add_connected("lego_double", "your LEGO Double Motor")
        elif "motor" in ready and kinds.get("motor") == "lego":
            self._add_connected("lego_motor", "your LEGO motor")
        if "servo" in ready:
            self._add_connected("servo", "your servo")
        self.ready = ready

    def _add_connected(self, kind, name):
        self.connected.add(kind)
        self.count[kind] = max(self.count.get(kind, 0), 1)
        self.names.setdefault(kind, name)

    def n(self, kind):
        return self.count.get(kind, 0)

    def name(self, kind):
        if kind in self.names:
            return self.names[kind]
        return next(label for k, label, _ in KINDS if k == kind)

    def driver_model(self):
        """The first driver model jim knows the wiring for, over EVERY driver the user has: live
        session (Dec 8) had "H bridge dc motor" and "PMSTK maker Drive motor driver" and got
        L298N wiring. The Maker Drive (decision D4) when none is a known model."""
        # newest first: merge_inventory puts what the user SAID after the camera's parts, and
        # the most recently said last, so "I have a TB6612" beats a taught Maker Drive
        for text in reversed([n.lower() for n in self.all_names.get("motor_driver", [])]):
            for pattern, model in DRIVER_MODELS:
                if re.search(pattern, text):
                    return model
        return DEFAULT_DRIVER

    def driver_name(self):
        """The user's name for the driver whose wiring the plan uses."""
        model = self.driver_model()
        pattern = next((p for p, m in DRIVER_MODELS if m == model), None)
        for n in reversed(self.all_names.get("motor_driver", [])):
            if pattern and re.search(pattern, n.lower()):
                return n
        return self.name("motor_driver")


# ── goals ────────────────────────────────────────────────────────────────────

def parse_goal(goal):
    """Keyword rules: goal text -> dict(type, side, sign, seconds, degrees, angle)."""
    g = " " + (goal or "").lower() + " "
    side = "right" if re.search(r"\bright\b", g) else "left" if re.search(r"\bleft\b", g) else None
    sign = -1 if re.search(r"\b(back|backs|backward|backwards|reverse|counter[\s-]?clockwise)\b", g) else 1
    secs = re.search(r"(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds)\b", g)
    degs = re.search(r"(\d+)\s*(°|deg|degree|degrees)\b", g)
    out = {"side": side, "sign": sign,
           "seconds": min(float(secs.group(1)), 30.0) if secs else 2.0,
           "degrees": min(int(degs.group(1)), 360) if degs else 90}
    out["angle"] = min(int(degs.group(1)), 180) if degs else 90
    out["angle_given"] = bool(degs)        # no angle said: "move a servo", not "point to 90"
    if re.search(r"\b(yaw|tilt|heading|imu|gyro|pitch|roll|compass|orientation|accelerometer|level)\b", g):
        out["type"] = "imu"
    elif re.search(r"\b(servo|servos|point|points|pointer|wave|waves|waving|sweep|sweeps|aim|arm|arms)\b", g):
        out["type"] = "wave" if re.search(r"\b(wave|waves|waving|sweep|sweeps)\b", g) else "servo"
    elif re.search(r"\bmotors?\b", g) and not re.search(r"\b(robot|car|rover|vehicle|drive|driving)\b", g):
        out["type"] = "motor"
    elif re.search(r"\b(turn|turns|turning|rotate|rotates|pivot|spin around)\b", g):
        out["type"] = "turn"
    elif re.search(r"\b(drive|drives|driving|forward|forwards|back|backward|backwards|reverse|go|move|moves)\b", g):
        out["type"] = "drive"
    elif re.search(r"\b(car|robot|rover|vehicle|chassis|wheels)\b", g):
        out["type"] = "car"
    elif re.search(r"\b(run|spin|start|power)\b", g) and side:
        out["type"] = "motor"         # "run the left one"
    else:
        out["type"] = "unknown"
    return out


def _phrase(p):
    t = p["type"]
    if t == "motor":
        return f"run the {p['side']} motor" if p["side"] else "run a motor"
    if t == "drive":
        return "drive backward" if p["sign"] < 0 else "drive forward"
    if t == "turn":
        return f"turn {p['side'] or 'left'}"
    if t == "car":
        return "build a robot car"
    if t == "servo":
        return f"point to {p['angle']} degrees" if p.get("angle_given") else "move a servo"
    if t == "wave":
        return "wave an arm"
    if t == "imu":
        return "read the yaw and tilt"
    return "build that"


# ── code templates ───────────────────────────────────────────────────────────

LEGO_HEAD = '''"""{title}: {device} over Bluetooth, no wires.

Run it on a computer with legoeducation installed, next to lelib.py:
    python {filename}
"""
import time

import legoeducation as le
from {lib} import {cls}

{consts}
SPEED = {speed}        # -100..100
'''


def _lego_code(p, inv, filename):
    """Python for a LEGO Education Double Motor or Single Motor(s), lelib style."""
    t, ms = p["type"], int(p["seconds"] * 1000)
    speed = 50 * p["sign"]
    double = inv.n("lego_double") > 0
    if t in ("servo", "wave"):
        double = False
    if double:
        consts = "CARD_SERIAL = None   # number on your Connection Card; None = first Double Motor found"
        head = LEGO_HEAD.format(title=_phrase(p).capitalize(), device="a LEGO Double Motor", filename=filename,
                                lib="lelib", cls="doubleMotor", consts=consts, speed=speed)
        if t == "motor":
            motor = {"right": "le.MOTOR_RIGHT", "left": "le.MOTOR_LEFT"}.get(p["side"], "le.MOTOR_BOTH")
            action = f"dm.motor_run_for_time({ms}, motor={motor}, speed=SPEED)"
        elif t == "drive":
            direction = "BACKWARD" if p["sign"] < 0 else "FORWARD"
            action = (f"dm.set_speed(abs(SPEED))\n    dm.movement_move_for_time({ms}, "
                      f"direction=le.MOVEMENT_DIRECTION_{direction})")
        elif t == "turn":
            action = f"dm.set_speed(abs(SPEED))\n    dm.turn_{p['side'] or 'left'}({p['degrees']})"
        elif t == "imu":
            action = ("dm.reset_heading()\n    for _ in range(50):          # 10 s\n"
                      "        print(f\"yaw {dm.yaw():6.1f} deg\")\n        time.sleep(0.2)")
        else:   # car: drive a square
            action = ("dm.set_speed(abs(SPEED))\n    for _ in range(4):\n        dm.run_time(1500)\n"
                      "        dm.turn_right(90)")
        body = f'''
dm = doubleMotor()
dm.connect(CARD_SERIAL)
if not dm.connected:
    raise SystemExit("No Double Motor found: switch it on and hold it near the computer.")
try:
    {action}
finally:
    dm.movement_stop()
    dm.motor_stop(motor=le.MOTOR_BOTH)   # lelib's dm.stop() only stops the left side
    dm.disconnect()
'''
        return head + body
    two = t in ("drive", "turn", "car")
    if two:
        consts = ("LEFT_CARD = None    # Connection Card number of the left motor (set both:\n"
                  "RIGHT_CARD = None   # with None they'd both grab the first motor found)")
        head = LEGO_HEAD.format(title=_phrase(p).capitalize(), device="two LEGO Single Motors", filename=filename,
                                lib="lelib", cls="singleMotor", consts=consts, speed=speed)
        if t == "turn":
            l_, r_ = ("SPEED", "SPEED") if p["side"] == "right" else ("-SPEED", "-SPEED")
            note, secs = "  # both the same way = spin in place; tune for 90 deg", 1.0
        else:
            l_, r_, note, secs = "SPEED", "-SPEED", "  # mirrored: the right motor faces the other way", p["seconds"]
        return head + f'''
left, right = singleMotor(), singleMotor()
left.connect(LEFT_CARD)
right.connect(RIGHT_CARD)
if not (left.connected and right.connected):
    raise SystemExit("Need both motors: switch them on and check the card numbers.")
try:
    left.run({l_})
    right.run({r_}){note}
    time.sleep({secs})
finally:
    left.stop()
    right.stop()
    left.disconnect()
    right.disconnect()
'''
    consts = "CARD_SERIAL = None   # number on your Connection Card; None = first Single Motor found"
    head = LEGO_HEAD.format(title=_phrase(p).capitalize(), device="a LEGO Single Motor", filename=filename,
                            lib="lelib", cls="singleMotor", consts=consts, speed=speed)
    if t == "servo":
        action = f"sm.motor_run_to_absolute_position({p['angle']}, direction=le.MOTOR_MOVE_DIRECTION_SHORTEST, speed=30)"
    elif t == "wave":
        action = ("for _ in range(3):\n        sm.motor_run_to_absolute_position(45, speed=40)\n"
                  "        sm.motor_run_to_absolute_position(315, speed=40)   # = -45 deg\n"
                  "    sm.motor_run_to_absolute_position(0, speed=40)")
    else:
        action = f"sm.motor_run_for_time({ms}, speed=SPEED)"
    return head + f'''
sm = singleMotor()
sm.connect(CARD_SERIAL)
if not sm.connected:
    raise SystemExit("No motor found: switch it on and hold it near the computer.")
try:
    {action}
finally:
    sm.stop()
    sm.disconnect()
'''


SERVO_SKETCH = '''// {title}: hobby servo on D9 of the Arduino UNO Q.
// Software 50 Hz pulses, so it needs no Servo library.
// Note: uploading this replaces jim's own sketch; re-upload jim's afterwards.
const int SERVO_PIN = 9;

// Hold the servo at an angle (0..180) for ms milliseconds.
void hold(int angle, unsigned long ms) {{
  int us = map(constrain(angle, 0, 180), 0, 180, 500, 2400);
  for (unsigned long t = 0; t < ms; t += 20) {{
    digitalWrite(SERVO_PIN, HIGH);
    delayMicroseconds(us);
    digitalWrite(SERVO_PIN, LOW);
    delay(20 - us / 1000);
  }}
}}

void setup() {{
  pinMode(SERVO_PIN, OUTPUT);
{action}
}}

void loop() {{}}
'''


def _servo_code(p):
    t = p["type"]
    if t == "servo":
        action = f"  hold({p['angle']}, 1500);    // point and hold"
    elif t == "wave":
        action = "  for (int i = 0; i < 3; i++) {\n    hold(45, 400);\n    hold(135, 400);\n  }\n  hold(90, 400);"
    else:   # a positional servo can't spin: sweep it instead
        action = ("  // a standard servo turns 0-180 degrees, it can't spin all the way round\n"
                  "  for (int a = 0; a <= 180; a += 10) hold(a, 60);\n  for (int a = 180; a >= 0; a -= 10) hold(a, 60);")
    return SERVO_SKETCH.format(title=_phrase(p).capitalize(), action=action)


DRIVER_MODELS = [(r"maker[\s-]*drive", "Maker Drive"), (r"mx\s*-?1508", "MX1508"), (r"tb6612", "TB6612"), (r"drv8833", "DRV8833"),
                 (r"l293", "L293D"), (r"l298", "L298N")]
# Decision D4: the driver a plan uses when the user has none, or one jim can't name.
DEFAULT_DRIVER = "Maker Drive"
# the components.json id for each driver model the wiring knows (layout lookups, measure lists)
DRIVER_COMPONENT = {"Maker Drive": "maker_drive", "L298N": "l298n", "TB6612": "tb6612_sparkfun",
                    "DRV8833": "drv8833_pololu", "L293D": "l293d", "MX1508": "mx1508"}
# Drivers with two inputs per motor and no enable pin: PWM on one input, the other LOW.
TWO_INPUT = ("DRV8833", "Maker Drive", "MX1508")

DRIVER_PINS = {
    # EN/IN style drivers: enable (PWM) + two direction pins per motor
    "L298N": {"A": ("ENA", 5, "IN1", 7, "IN2", 8), "B": ("ENB", 6, "IN3", 2, "IN4", 4)},
    "L293D": {"A": ("EN1,2", 5, "1A", 7, "2A", 8), "B": ("EN3,4", 6, "3A", 2, "4A", 4)},
    "TB6612": {"A": ("PWMA", 5, "AIN1", 7, "AIN2", 8), "B": ("PWMB", 6, "BIN1", 2, "BIN2", 4)},
    # DRV8833: two PWM inputs per motor, no enable pin
    "DRV8833": {"A": ("AIN1", 5, "AIN2", 6), "B": ("BIN1", 10, "BIN2", 11)},
    # Cytron Maker Drive (MAKER-DRIVE Datasheet Rev 1.0, Feb 2019, Cytron Technologies;
    # copy at https://www.electrokit.com/upload/quick/48/3d/70a9_MAKER-DRIVE-Datasheet.pdf):
    # inputs M1A/M1B, M2A/M2B, no enable pin. A=H,B=L forward; A=L,B=H backward; both L brake;
    # both H coast. PWM up to 20 kHz on the active input. Logic high 1.7-6 V (3.3 V is fine).
    # Motor supply VB+/VB- 2.5-9.5 V, 1 A per channel (1.5 A peak < 5 s). 5VO = 5 V 200 mA OUTPUT.
    # A "PMSTK maker Drive" label could not be matched to a Cytron part number: the wiring
    # tells the user to check the board's own labels.
    "Maker Drive": {"A": ("M1A", 5, "M1B", 6), "B": ("M2A", 10, "M2B", 11)},
    # MX1508 modules: two inputs per motor too, but board labels vary between sellers, so the
    # wiring uses generic IN1-IN4 names with a "check your board's labels" row, not a guess.
    "MX1508": {"A": ("IN1", 5, "IN2", 6), "B": ("IN3", 10, "IN4", 11)},
}

DC_SKETCH = '''// {title}: {n} DC motor(s) through a {driver} on the Arduino UNO Q.
// UNO Q pins are 3.3 V logic. Motor power comes from the battery, not the board.
// Note: uploading this replaces jim's own sketch; re-upload jim's afterwards.
{pins}
const int SPEED = {speed};              // -100..100
const int MAX_DUTY = {max_duty};           // {duty_note}
const unsigned long RUN_MS = {ms};

{motor_fn}
void left(int s)  {{ {left_call}; }}
void right(int s) {{ {right_call}; }}

void setup() {{
  int pins[] = {{{pin_list}}};
  for (int p : pins) pinMode(p, OUTPUT);
{action}
  left(0);
  right(0);
}}

void loop() {{}}
'''

EN_IN_FN = '''// speed -100..100: direction pins pick the way, PWM on the enable pin sets the speed
void motor(int en, int a, int b, int speed) {
  speed = constrain(speed, -MAX_DUTY, MAX_DUTY);
  digitalWrite(a, speed > 0 ? HIGH : LOW);
  digitalWrite(b, speed < 0 ? HIGH : LOW);
  analogWrite(en, abs(speed) * 255 / 100);
}'''

TWO_PWM_FN = '''// speed -100..100: PWM on one input, the other held low
void motor(int in1, int in2, int speed) {
  speed = constrain(speed, -MAX_DUTY, MAX_DUTY);
  analogWrite(in1, speed > 0 ? speed * 255 / 100 : 0);
  analogWrite(in2, speed < 0 ? -speed * 255 / 100 : 0);
}'''


def _dc_code(p, driver, n_motors, max_duty=100):
    pins = DRIVER_PINS[driver]
    t = p["type"]
    lines, pin_names = [], []
    for ch, label in (("A", "left motor (A)"), ("B", "right motor (B)")):
        spec = pins[ch]
        names = [re.sub(r"\W", "", spec[k]).upper() for k in range(0, len(spec), 2)]
        names = ["P" + nm if nm[0].isdigit() else nm for nm in names]     # L293D "1A" -> P1A
        decl = ", ".join(f"{nm} = {spec[k * 2 + 1]}" for k, nm in enumerate(names))
        lines.append(f"const int {decl};   // {label}")
        pin_names.append(names)
    if driver in TWO_INPUT:
        fn = TWO_PWM_FN
        lc, rc = (f"motor({pin_names[0][0]}, {pin_names[0][1]}, s)", f"motor({pin_names[1][0]}, {pin_names[1][1]}, s)")
    else:
        fn = EN_IN_FN
        lc = f"motor({', '.join(pin_names[0])}, s)"
        rc = f"motor({', '.join(pin_names[1])}, s)"
    if t == "motor":
        who = "right" if p["side"] == "right" else "left"
        action = f"  {who}(SPEED);\n  delay(RUN_MS);"
    elif t == "drive":
        action = "  left(SPEED);\n  right(SPEED);\n  delay(RUN_MS);"
    elif t == "turn":
        a, b = ("SPEED", "-SPEED") if p["side"] == "right" else ("-SPEED", "SPEED")
        action = f"  left({a});\n  right({b});\n  delay(600);              // tune until it turns about 90 degrees"
    else:   # car: a square
        action = ("  for (int i = 0; i < 4; i++) {\n    left(SPEED);\n    right(SPEED);\n    delay(1500);\n"
                  "    left(SPEED);\n    right(-SPEED);\n    delay(600);            // tune for 90 degrees\n  }")
    return DC_SKETCH.format(title=_phrase(p).capitalize(), n=n_motors, driver=driver, pins="\n".join(lines),
                            speed=60 * p["sign"], ms=int(p["seconds"] * 1000), motor_fn=fn,
                            left_call=lc, right_call=rc, max_duty=max_duty,
                            duty_note="100 = full battery voltage" if max_duty >= 100 else
                            f"caps the motors near 6 V: TT motors are 3-6 V, the pack gives more",
                            pin_list=", ".join(pin_names[0] + pin_names[1]), action=action)


TT_MAX_V = 6.0      # TT gear motors are rated about 3-6 V [Verify] (components.json tt_motor has no power entry)


def _max_duty(cells, top):
    """PWM cap (percent) that keeps a TT motor near 6 V: a LiPo at full charge (2S 8.4 V -> 71,
    3S 12.6 V -> 47), an alkaline pack at its nominal volts (4 x AA 6 V -> 100, 12 V -> 50)."""
    volts = top if cells else top * 1.5 / 1.6
    return max(10, min(100, int(TT_MAX_V / volts * 100 + 1e-6))) if volts else 100


IMU_SKETCH = '''// Read yaw and tilt from an MPU-6050 (I2C address 0x68), print them over Serial.
// For a separate Arduino: jim's own sketch already reads an MPU-6050 on its
// Qwiic port or SDA/SCL pins, so on jim you only plug it in.
#include <Wire.h>
const int MPU = 0x68;
float yaw = 0, bias = 0;
unsigned long last = 0, shown = 0;
int16_t ax, ay, az, gz;

void readMpu() {
  Wire.beginTransmission(MPU);
  Wire.write(0x3B);                        // ACCEL_XOUT_H: accel, temp, gyro follow
  Wire.endTransmission(false);
  Wire.requestFrom(MPU, 14);
  int16_t v[7];
  for (int i = 0; i < 7; i++) v[i] = (Wire.read() << 8) | Wire.read();
  ax = v[0]; ay = v[1]; az = v[2]; gz = v[6];
}

void setup() {
  Serial.begin(115200);
  Wire.begin();
  Wire.beginTransmission(MPU);
  Wire.write(0x6B); Wire.write(0);         // wake up
  Wire.endTransmission();
  delay(100);
  for (int i = 0; i < 200; i++) { readMpu(); bias += gz; delay(5); }   // keep still
  bias /= 200;
  last = micros();
}

void loop() {
  readMpu();
  unsigned long now = micros();
  yaw += (gz - bias) / 131.0 * (now - last) / 1e6;   // 131 counts per deg/s at +-250 deg/s
  last = now;
  if (millis() - shown > 200) {
    shown = millis();
    float pitch = atan2(-ax, sqrt((float)ay * ay + (float)az * az)) * 57.3;
    Serial.print("yaw "); Serial.print(yaw, 1);
    Serial.print("  pitch "); Serial.println(pitch, 1);
  }
}
'''


# ── designs ──────────────────────────────────────────────────────────────────

# Printable parts are sized per plan: each stl entry carries "params" and the phone
# page (remote/site/stl.js) makes the STL from them; "file" is the standard size.
# These bounds come from components.json "printed" (stl.js reads the same file);
# tests/test_stl.mjs proves every value in them makes a closed part.
PART_LIMITS = components.part_limits()
DEFAULTS = components.load().get("defaults", {})
# smallest car plate: two motors, driver, battery, power bank and jim's tray on its deck posts
# (defaults.min_car_plate, 14 x 10 since the Dec 9 re-decision)
MIN_PLATE = tuple(DEFAULTS["min_car_plate"])
# smallest servo / IMU base: jim's tray footprint in 8 mm pitches (72 x 56 mm -> 9 x 7)
_TRAY_MM = (components.load()["printed"].get("unoq_tray", {}).get("fit") or {}).get("size") or [72, 56]
TRAY_PLATE = (int(math.ceil(_TRAY_MM[0] / 8.0)), int(math.ceil(_TRAY_MM[1] / 8.0)))
# Params a plan names before stl.js has a limit for them (Stage 2 adds the geometry): kept
# as given when valid, dropped otherwise. Once "printed" lists the key, the limit wins.
PASSTHROUGH = {"lego_servo_horn_adapter": {"horn": ("sg90", "mg90s", "mg996r")}}


def _clamp(name, params):
    """Every key present, in range and on its step (same rules as stl.js clampParams)."""
    out = {}
    if name not in PART_LIMITS:          # a part components.json doesn't list yet: as given
        return dict(params or {})
    for k, values in PASSTHROUGH.get(name, {}).items():
        if k not in PART_LIMITS[name] and (params or {}).get(k) in values:
            out[k] = params[k]
    for k, lim in PART_LIMITS[name].items():
        v = (params or {}).get(k)
        if lim["type"] == "enum":
            out[k] = v if v in lim["values"] else lim["def"]
            continue
        # numbers only (strings, bools, NaN, inf -> the default); halves round up, like JS Math.round
        x = v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else lim["def"]
        x = min(lim["max"], max(lim["min"], x))
        out[k] = math.floor(x + 0.5) if lim["type"] == "int" else \
            round(lim["min"] + math.floor((x - lim["min"]) / lim["step"] + 0.5) * lim["step"], 6)
    return out


def _defaults(name):
    return {k: lim["def"] for k, lim in PART_LIMITS.get(name, {}).items()}


def _stl(name, why, **params):
    return {"name": name, "file": f"{STL_BASE}{name}.stl", "why": why, "params": _clamp(name, params)}


def _fit(goal, inv):
    """Pin hole size from what the user said: tight pins -> bigger holes, loose -> smaller."""
    # only about pins/holes in the same clause: "a tight turn" or "doesn't wobble" isn't about fit
    text = (goal or "").lower().replace("’", "'")
    about = r"\b(?:pins?|holes?|pegs?|axles?)\b[^.,;]{0,25}?"
    if re.search(about + r"\b(?:too\s+tight|tight|too\s+small|(?:won't|don't|doesn't)\s+(?:fit|go\s+in)|hard\s+to\s+push)\b", text):
        return {"hole_d": 5.0}
    if re.search(about + r"\b(?:loose|too\s+big|fall\w*\s+out|wobbl\w*)\b", text):
        return {"hole_d": 4.7}
    return {}


def _plate_size(goal):
    """ "a 10 by 6 plate", "10x6 holes", "a plate of 10 x 6" -> (10, 6), longer side first; None if
    not said. Needs a plate word, so "a 4x4 robot car" (four-wheel drive) or "1.5 x 2 meters" isn't a size."""
    g = goal or ""
    m = re.search(r"(?<![\d.])(\d{1,3})\s*(?:x|×|by)\s*(\d{1,3})\s*(?:holes?\s+)?(?:plate|holes|base|grid|chassis)\b", g, re.I) \
        or re.search(r"\b(?:plate|base|grid|chassis)\s+(?:of\s+|that'?s\s+|that\s+is\s+)?(\d{1,3})\s*(?:x|×|by)\s*(\d{1,3})\b(?!\.?\d)", g, re.I)
    if not m:
        return None
    a, b = int(m.group(1)), int(m.group(2))
    return max(a, b), min(a, b)


def _fit_p(goal, p):
    tw = (p or {}).get("tweak") or {}
    return _fit(goal, None) or ({"hole_d": tw["hole_d"]} if "hole_d" in tw else {})


def _plate_p(goal, p):
    tw = (p or {}).get("tweak") or {}
    return _plate_size(goal) or ((tw["nx"], tw["ny"]) if "nx" in tw and "ny" in tw else None)


def _apart_p(goal, p):
    tw = (p or {}).get("tweak") or {}
    return _bolt_spacing(goal) or tw.get("apart")


def _bolt_spacing(goal):
    """ "my motor's holes are 18 mm apart" -> 18.0; only about holes/bolts/screws ("the wheels are
    120 mm apart" is not a bolt spacing)."""
    m = re.search(r"\b(?:holes?|bolts?|screws?|mounting)\b[^.;]{0,30}?(\d+(?:\.\d+)?)\s*mm\s+apart", goal or "", re.I)
    return float(m.group(1)) if m else None


def _servo_model(inv):
    name = inv.names.get("servo", "").lower()
    if re.search(r"mg[\s-]?996", name):
        return "mg996r"
    if re.search(r"mg[\s-]?90", name):
        return "mg90s"
    return "sg90"


def _sized(plan, sized_plate=False):
    """True if any part in the plan isn't the standard size. The plate's standard size is the
    plan's own layout (components.json "layouts"), so only a plate size the user asked for counts;
    deck post heights come from the layout too."""
    for s in plan.get("stl", []):
        std = _defaults(s["name"]) if s["name"] in PART_LIMITS else s.get("params")
        got = s.get("params") or {}
        if s["name"] in ("chassis_plate", "deck_post"):
            if (sized_plate and s["name"] == "chassis_plate") or got.get("hole_d") != std.get("hole_d"):
                return True
        elif got != std:
            return True
    return False


# ── jim (the UNO Q) and its power ────────────────────────────────────────────

BOARD = "Arduino UNO Q (jim)"
_BANK = components.component("power_bank_5v3a")
# the biggest bank that rides on the default car (tools/layout_table.mjs); jim asks for 5 V at up
# to out[1] A, and many small banks give 1.5 A [Verify] with the bank you own
POWER_BANK_NEED = ("a small USB-C power bank for jim, no bigger than {x:g} x {y:g} x {z:g} mm "
                   "(5 V / {a:g} A recommended, the UNO Q datasheet's rating; a smaller bank may brown out)"
                   .format(a=_BANK["power"]["out"][1], x=_BANK["max_envelope"][0], y=_BANK["max_envelope"][1],
                           z=_BANK["max_envelope"][2]))
# A LiPo name that says 2 cells or more ("2S LiPo", "7.4 V pack"): only those are over VIN's
# 7.0 V minimum. A bare "18650" or "LiPo battery" may be one 3.7 V cell, so it never goes to VIN.
_MULTI_CELL = re.compile(r"\b[2-6]\s*s\b|\b(?:7\.4|11\.1|14\.8|22\.2)\s*v|\b[2-6]\s*cells?\b")
_VIN_MIN = components.component("unoq")["power"]["vin"][0]          # 7.0 V (datasheet p.10)
# drivers whose on-board 5 V output someone might try to feed to jim: (pin label, what it gives)
DRIVER_5V_OUT = {"L298N": ("5V output", "its regulator gives about 0.5 A"),
                 "Maker Drive": ("5VO", "a 5 V, 200 mA output")}


def _board(inv):
    """jim's have-entry: always there, because jim is the board running this planner."""
    return BOARD


_VIN_MAX = components.component("unoq")["power"]["vin"][1]          # 24 V
CELL_FULL, CELL_NOMINAL = 4.2, 3.7


def _lipo_cells(name):
    """Cells in series a LiPo / Li-ion name says ("2S", "7.4 V", "3 cell"), 1 for a bare 18650
    or "1S", None when it doesn't say."""
    volts = components.stated_volts(name)
    return max(1, int(round(volts / CELL_NOMINAL))) if volts is not None else None


def _lipo_for_vin(inv):
    """The user's multi-cell LiPo name when there is no AA pack (decision D1 option B), else None.
    Only packs whose full charge stays inside VIN's 7-24 V range: 2S to 5S."""
    if inv.n("battery") or not inv.n("lipo"):
        return None
    return next((n for n in inv.all_names.get("lipo", []) if _MULTI_CELL.search(n.lower())
                 and 2 <= (_lipo_cells(n) or 0) and (_lipo_cells(n) or 0) * CELL_FULL <= _VIN_MAX), None)


def _motor_pack(inv):
    """The pack that runs the motors -> (name or None, cells or None, highest volts, component id or None).
    An AA pack wins over a LiPo; with neither the plan asks for a 4 x AA holder."""
    if inv.n("battery"):
        name = inv.name("battery")
        aa = re.search(r"\b(\d+)\s*x?\s*aa\b", name.lower())
        volts = components.stated_volts(name)
        # alkaline cells start near 1.6 V: a "9V" battery is about 9.6 V fresh [Verify]
        top = 1.6 * int(aa.group(1)) if aa else (round(volts * 1.6 / 1.5, 1) if volts else 6.4)
        return name, None, top, components.component_for(name)
    if inv.n("lipo"):
        name = inv.name("lipo")
        cells = _lipo_cells(name) or 2          # "LiPo battery": taken as the common 2S pack
        return name, cells, round(cells * CELL_FULL, 1), components.component_for(name)
    return None, None, 6.4, components.kind_component("battery")


def _driver_volts(driver):
    """(min, max) motor supply volts for a driver model, or None if components.json doesn't say."""
    cid = DRIVER_COMPONENT.get(driver)
    v = ((components.load()["components"].get(cid) or {}).get("power") or {}).get("motor_v")
    return tuple(v) if v else None


def _pick_driver(top):
    """The default driver for a motor pack that can reach `top` volts: the Maker Drive (D4) when the
    pack fits its range, else the TB6612, else the L298N."""
    for model in (DEFAULT_DRIVER, "TB6612", "L298N"):
        rng = _driver_volts(model)
        if rng and top <= rng[1]:
            return model
    return "L298N"


def _power(inv, driver=None, mobile=True):
    """How jim gets its own power, per decision D1 -> (have, need, wiring rows, steps).
    mobile: the build drives around, so a cable to a computer won't do."""
    have, need, rows, steps = [], [], [], []
    usb = {"from": "power bank USB-C (5 V, 3 A)", "to": "UNO Q USB-C",
           "note": "jim's own power: 5 V / 3 A per the UNO Q datasheet"}
    lipo = _lipo_for_vin(inv)
    if inv.n("power_bank"):
        have.append(inv.name("power_bank"))
        rows.append(usb)
        steps.append("Plug the power bank into jim's USB-C.")
    elif lipo:
        have.append(lipo)
        cells = _lipo_cells(lipo)
        if cells == 2:
            note = (f"{_VIN_MIN:.1f}-{_VIN_MAX:g} V input; a 2S LiPo below {_VIN_MIN:.1f} V resets jim, "
                    "so recharge at 3.5 V a cell")
        else:
            note = (f"{_VIN_MIN:.1f}-{_VIN_MAX:g} V input; a {cells}S LiPo ({cells * 3:g}-{cells * CELL_FULL:g} V) "
                    "stays inside it, so jim runs until the pack is empty")
        rows.append({"from": "battery +", "to": "UNO Q VIN", "note": note})
        if driver is None:      # a DC plan already joins the battery minus to jim's GND
            rows.append({"from": "battery -", "to": "UNO Q GND", "note": "the LiPo's minus"})
        steps.append("Wire the LiPo's plus to jim's VIN and its minus to GND (never to jim's 5V pin).")
    elif mobile:
        need.append(POWER_BANK_NEED)
        rows.append(usb)
        steps.append("Plug the power bank into jim's USB-C (the battery pack runs only the motors).")
    else:
        rows.append({"from": "power bank USB-C (5 V, 3 A) or your computer", "to": "UNO Q USB-C",
                     "note": "jim's own power: 5 V / 3 A per the UNO Q datasheet; on the desk a computer's USB works too"})
    if driver in DRIVER_5V_OUT:
        pin, what = DRIVER_5V_OUT[driver]
        rows.append({"from": f"{driver} {pin}", "to": "nothing",
                     "note": f"{what}, too weak for jim (it needs up to 3 A): never wire it to jim's 5V"})
    return have, need, rows, steps


def _layout(keys):
    """The first layouts entry among keys (components.json, written by tools/layout_table.mjs), or {}."""
    for key in keys:
        lay = components.layout(key)
        if lay and lay.get("plate"):
            return lay
    return {}


def _base_plate(goal, p, keys, why, full=None, **fit):
    """The chassis plate for a plan: the user's size if said, else the layout's. A car's plate is
    never below the smallest one that carries everything (defaults.min_car_plate); a servo or IMU
    base never below jim's tray (TRAY_PLATE), so the tray always has a plate to pin onto.
    full: what the plate carries, for the "too small" note (default by layout)."""
    asked = _plate_p(goal, p)
    kind = "car" if keys[-1].startswith("car") else "base"
    lo = _plate_floor(kind)
    nx, ny = asked or tuple(_layout(keys).get("plate") or lo)
    plate = _stl("chassis_plate", "", nx=max(nx, lo[0]), ny=max(ny, lo[1]), **fit)
    got = (plate["params"]["nx"], plate["params"]["ny"])
    plate["why"] = why.format(nx=got[0], ny=got[1])
    if asked and (asked[0] < lo[0] or asked[1] < lo[1]):
        plate["why"] += f" ({asked[0]} x {asked[1]} is too small for {full or _PLATE_FULL.get(keys[-1], 'jim and its tray')})"
    return plate


_PLATE_FULL = {"car_tt": "two motors, the driver, the battery, the power bank and jim",
               "car_lego": "the motors, the power bank and jim's tray on its posts"}


def _tray_parts(fit, posts, pitches=None):
    """jim's printed tray, and 4 deck posts (pitches tall, from the layout) that hold it above a car's plate."""
    out = [_stl("unoq_tray", "jim's tray: the UNO Q screws onto its 4 posts, USB-C edge open",
                fastener=DEFAULTS.get("fastener", "tap"), **fit)]
    if posts:
        out.append(_stl("deck_post", "print 4: they hold jim's tray above the plate (the top deck)",
                        pitches=pitches or DEFAULTS.get("deck_posts_pitches", 4), **fit))
    return out


def _misfit(lay, need):
    """A layout the packer marked fit: false -> say so in need, with its reason and fix."""
    if lay.get("fit") is False:
        need.append(f"{lay.get('suggest') or 'different parts'} (they don't fit as listed: {lay.get('why', '')})")


def _plan(goal, p, have, need, wiring, code, stl, steps, core=(0, 0)):
    """core = (main parts the user has, main parts missing): motors, servo, driver, battery, IMU.
    make_plan uses it to pick a design and removes it before returning. jim goes last in
    "have" (so spoken lists start with the user's own parts)."""
    have = [h for i, h in enumerate(have) if h not in have[:i] and h != BOARD] + [BOARD]
    return {"goal": goal, "summary": "", "have": have, "need": need, "wiring": wiring,
            "code": code, "stl": stl, "steps": steps[:8], "_core": core}


def _jumpers_need(inv, n):
    return [] if inv.n("jumpers") else [f"{n} jumper wires"]


def design_lego(goal, p, inv):
    t = p["type"]
    have, need, stl = [], [], []
    drive = t in ("drive", "turn", "car")
    if inv.n("lego_double") and t not in ("servo", "wave"):
        have.append(inv.name("lego_double"))
        device = "Double Motor"
    elif inv.n("lego_motor") >= (2 if drive else 1):
        have.append(inv.name("lego_motor") + (" (x2)" if drive and _count(inv.name("lego_motor")) == 1 else ""))
        device = "two Single Motors" if drive else "Single Motor"
    elif drive and inv.n("lego_motor") == 1:
        have.append(inv.name("lego_motor"))
        need.append("a second LEGO motor (or one LEGO Double Motor)")
        device = "two Single Motors"
    elif t == "imu":
        need.append("a LEGO Double Motor (it has a built-in IMU)")
        device = "Double Motor"
    else:
        need.append("a LEGO Double Motor" if drive else "a LEGO Education motor")
        device = "Double Motor" if drive else "Single Motor"
    if t == "imu" and device != "Double Motor":
        return None
    core = (len(have), len(need))
    fit = _fit_p(goal, p)
    if drive:
        if inv.n("lego_wheel"):
            have.append(inv.name("lego_wheel"))
        elif inv.n("wheel"):
            have.append(inv.name("wheel"))
        else:
            need.append("2 LEGO wheels")
        if inv.n("lego_piece"):
            have.append(inv.name("lego_piece"))
        stl.append(_base_plate(goal, p, ["car_lego"],
                               "base with LEGO Technic holes ({nx} x {ny}): pin the motor and a skid on, jim's tray on top", **fit))
    stl += _tray_parts(fit, posts=drive, pitches=_layout(["car_lego"]).get("deck_pitches"))
    if t in ("servo", "wave") and inv.n("lego_piece"):
        have.append(inv.name("lego_piece"))
    p_have, p_need, p_rows, p_steps = _power(inv, mobile=drive)
    have += p_have
    need += p_need
    filename = re.sub(r"\W+", "_", _phrase(p)).strip("_") + ".py"
    wiring = [{"from": f"LEGO {device}", "to": "jim / your computer (Bluetooth)",
               "note": "no wires: switch it on and it pairs over Bluetooth"}] + p_rows
    card = "the number on its Connection Card" if device != "two Single Motors" else "each motor's Connection Card number"
    steps = [f"Switch on the LEGO {device} (press its button until the light blinks)."]
    if drive:
        steps.append("Pin the motor(s) and wheels to the printed chassis plate or LEGO beams.")
        steps.append("Pin the 4 deck posts into the plate, screw jim onto its tray (USB-C toward the back) "
                     "and pin the tray onto the posts.")
    else:
        steps.append("Screw jim onto its printed tray.")
    if t in ("servo", "wave"):
        steps.append("Fix a LEGO beam to the motor's output as the pointer arm.")
    steps += p_steps
    steps += [f"Put {card} into the script (or leave None to use the first one found).",
              f"Copy lelib.py next to {filename} and run: python {filename}"]
    if t == "imu":
        steps.append("Keep it still while it starts, then turn it and watch the yaw change.")
    steps.append("Or keep it switched on near jim and ask me again: I'll find it over Bluetooth.")
    code = {"filename": filename, "language": "python", "text": _lego_code(p, inv, filename)}
    return _plan(goal, p, have, need, wiring, code, stl, steps, core)


def design_servo(goal, p, inv):
    have, need = [], []
    if inv.n("servo"):
        have.append(inv.name("servo"))
    else:
        need.append("a hobby servo (SG90)")
    core = (len(have), len(need))
    if inv.n("jumpers"):
        have.append(inv.name("jumpers"))
    else:
        need.append("3 jumper wires (male-to-female)")
    if inv.n("lego_piece"):
        have.append(inv.name("lego_piece"))
    wiring = [
        {"from": "servo signal (orange/yellow)", "to": "UNO Q D9", "note": "PWM pin; 3.3 V signal is fine for an SG90"},
        {"from": "servo power (red)", "to": "UNO Q 5V", "note": "one small servo only; 2+ servos need their own 5-6 V supply"},
        {"from": "servo ground (brown/black)", "to": "UNO Q GND", "note": "with a separate supply, join its ground here too"},
    ]
    fit, model = _fit_p(goal, p), _servo_model(inv)
    label = {"sg90": "SG90", "mg90s": "MG90S", "mg996r": "MG996R"}[model]
    arm = 5 if p["type"] == "wave" else 3 if p.get("angle_given") else 2
    length = 16 * arm + 8                               # 40 (2 pitches), 56 (3, pointer), 88 (5, waving arm) mm
    if model == "mg996r":
        # stalls near 2.5 A: far more than jim's 5V pin can give (review, Dec 7)
        wiring[1] = {"from": "servo power (red)", "to": "a separate 5-6 V supply (4 x AA or a 2 A adapter)",
                     "note": "an MG996R draws up to 2.5 A: never power it from jim's 5V pin"}
        wiring[0]["note"] = "PWM pin; 3.3 V signal works for most MG996Rs"
        # its own supply: a 4 x AA holder the user has (4.8-6.4 V, inside the MG996R's range), else a need
        holder = next((n for n in inv.all_names.get("battery", []) if components.component_for(n) == "aa4_keystone_2477"), None)
        if holder:
            have.append(holder)
        else:
            need.append("a separate 5-6 V supply for the MG996R (a 4 x AA holder or a 2 A adapter)")
    horn = {"horn": "mg996r"} if model == "mg996r" else {}      # Stage 2 sizes the horn socket from it
    keys = [f"servo_{model}", "servo"]
    lay = _layout(keys)
    # small servos: the mount stands on 2-pitch deck posts so the servo body clears the plate;
    # an MG996R's mount is too long for the plate (layouts.servo_mg996r fit: false), so it stands on the table
    posts = model != "mg996r" and lay.get("fit") is not False
    # the packer found no spot for this mount on the plate: say so (summary and the mount's text)
    p["_servo_misfit"] = None if posts else (lay.get("suggest") or f"stand the {label} on the table in front of the plate")
    stl = [_base_plate(goal, p, keys, "the base, {nx} x {ny} holes: jim's tray pins onto it"
                       + (", the servo mount stands on 4 deck posts in front" if posts else ", the servo stands in front of it"), **fit),
           _stl("sg90_mount", (f"holds your {label} servo upright on the table in front of the plate (its mount has no spot on the plate)"
                                if not posts else f"holds your {label} servo and pins onto LEGO Technic or the chassis plate")
                + ("; MG996R sizes vary, so measure yours first; its tabs bolt on with four M3 bolts and nuts (3.4 mm holes)" if model == "mg996r" else ""),
                servo=model, **fit),
           _stl("lego_servo_horn_adapter",
                f"{'an' if str(length).startswith('8') else 'a'} {length} mm arm for the servo horn, "
                "LEGO axle and pin holes" if arm > 2
                else "turns the servo horn into a LEGO axle / beam connection", arm_pitches=arm, **dict(fit, **horn))]
    stl += _tray_parts(fit, posts=False)
    if posts:
        stl.append(_stl("deck_post", "print 4: they lift the servo mount so the servo body clears the plate",
                        pitches=lay.get("deck_pitches") or 2, **fit))
    p_have, p_need, p_rows, p_steps = _power(inv, mobile=False)
    have += p_have
    need += p_need
    wiring += p_rows
    steps = ["Print the base plate, the servo mount, the horn adapter, jim's tray and 4 deck posts." if posts
             else "Print the base plate, the servo mount, the horn adapter and jim's tray.",
             "Screw the servo into the mount and the horn onto the adapter.",
             "Screw jim onto its tray and pin the tray onto the plate.",
             "Pin the 4 deck posts into the plate and pin the servo mount on top." if posts
             else "Stand the MG996R on the table in front of the plate.",
             "Wire signal to D9, red to a separate 5-6 V supply, brown to GND (join the supply's minus to GND too)."
             if model == "mg996r" else "Wire signal to D9, red to 5V, brown to GND."]
    steps += p_steps
    steps.append("Upload the sketch with Arduino App Lab or the Arduino IDE.")
    if p["type"] == "motor":
        steps.append("A servo only turns 0-180 degrees; for a motor that keeps spinning use a DC or LEGO motor.")
    name = "servo_sweep" if p["type"] == "motor" else re.sub(r"\W+", "_", _phrase(p)).strip("_")
    code = {"filename": name + ".ino", "language": "arduino", "text": _servo_code(p)}
    return _plan(goal, p, have, need, wiring, code, stl, steps, core)


def design_dc(goal, p, inv):
    t = p["type"]
    n_motors = 2 if t in ("drive", "turn", "car") else 1
    have, need = [], []
    if inv.n("dc_motor") >= n_motors:
        have.append(inv.name("dc_motor") + (f" (x{n_motors})" if n_motors > 1 and _count(inv.name("dc_motor")) == 1 else ""))
    elif inv.n("dc_motor"):
        have.append(inv.name("dc_motor"))
        need.append(f"{n_motors - inv.n('dc_motor')} more DC gear motor (TT motor)")
    else:
        need.append("2 DC gear motors (TT motors)" if n_motors == 2 else "a DC gear motor (TT motor)")
    pack, cells, top, battery = _motor_pack(inv)
    named = any(re.search(pat, n.lower()) for n in inv.all_names.get("motor_driver", []) for pat, _ in DRIVER_MODELS)
    if inv.n("motor_driver"):
        # a driver jim can't name ("H bridge board") gets the default that suits the pack
        driver = inv.driver_model() if named else _pick_driver(top)
        have.append(inv.driver_name())
    else:
        driver = _pick_driver(top)
        need.append("a motor driver (Cytron Maker Drive or TB6612)" if driver == DEFAULT_DRIVER
                    else f"a {driver} motor driver (rated to {_driver_volts(driver)[1]:g} V: your {pack} "
                         f"reaches {top:g} V, too much for the default driver)")
    if pack:
        have.append(pack)
    else:
        need.append("a battery pack for the motors (4 x AA holder or a 2S LiPo)")
    core = (len(have), len(need))
    p["_driver"] = driver                           # the summary names the driver the wiring uses
    rng = _driver_volts(driver)
    over =bool(pack and rng and top > rng[1])      # only a driver the user named can end up here
    if over:
        need.append(f"a 2S pack or a buck converter for the {driver} (your {pack} reaches {top:g} V full, "
                    f"over the {driver}'s {rng[1]:g} V)")
    if inv.n("jumpers"):
        have.append(inv.name("jumpers"))
    else:
        need.append("8 jumper wires")
    if inv.n("breadboard"):
        have.append(inv.name("breadboard"))
    if n_motors == 2:
        if inv.n("wheel") or inv.n("lego_wheel"):
            have.append(inv.name("wheel" if inv.n("wheel") else "lego_wheel"))
        else:
            need.append("2 wheels for the motor shafts")
        if inv.n("caster"):
            have.append(inv.name("caster"))
        else:
            need.append("a caster or skid for the front")
    pins = DRIVER_PINS[driver]
    channels = ["A", "B"] if n_motors == 2 else (["B"] if p["side"] == "right" else ["A"])
    out_names = {"L298N": ("OUT1/OUT2", "OUT3/OUT4"), "L293D": ("1Y/2Y", "3Y/4Y"),
                 "TB6612": ("A01/A02", "B01/B02"), "DRV8833": ("AO1/AO2", "BO1/BO2"),
                 "Maker Drive": ("M1A/M1B motor terminals", "M2A/M2B motor terminals"),
                 "MX1508": ("motor A outputs", "motor B outputs")}[driver]
    wiring = []
    for ch in channels:
        spec = pins[ch]
        for k in range(0, len(spec), 2):
            pwm = spec[k + 1] in (3, 5, 6, 9, 10, 11) and (k == 0 or driver in TWO_INPUT)
            wiring.append({"from": f"{driver} {spec[k]}", "to": f"UNO Q D{spec[k + 1]}",
                           "note": ("PWM: speed and direction" if driver in TWO_INPUT else "PWM: speed")
                           if pwm else "direction"})
        side = "left" if ch == "A" else "right"
        wiring.append({"from": f"{driver} {out_names[0 if ch == 'A' else 1]}", "to": f"{side} motor's two wires",
                       "note": "swap them if it spins the wrong way"})
    power = {"L298N": ("12V", "remove the ENA/ENB jumpers; leave the 5V jumper on for <= 12 V, don't wire its 5V pin to jim"),
             "L293D": ("VCC2 (pin 8)", "VCC1 (pin 16) goes to 5V"),
             "TB6612": ("VM", "VCC to 3.3V and STBY to 3.3V"),
             "DRV8833": ("VM", "2.7-10.8 V; tie nSLEEP/EEP to 3.3V if your board has it"),
             "Maker Drive": ("VB+", "2.5-9.5 V only (4 x AA is fine, a 12 V supply is too much); 1 A per motor"),
             "MX1508": ("motor power +", "check your module's voltage range before connecting")}[driver]
    note = power[1]
    if over:
        note = (f"NOT with your {pack}: {top:g} V full is over the {driver}'s {rng[1]:g} V; "
                "use a 2S pack or a buck converter set to 9 V or less")
    elif driver == "L298N" and top <= CELL_FULL:
        note = (f"{note}; a 1-cell pack (about 3.7 V) minus the L298N's ~2 V drop barely runs the motors: "
                "use a Maker Drive or TB6612, or a 2S pack")
    wiring.append({"from": "battery +", "to": f"{driver} {power[0]}", "note": note})
    ground = "VB-" if driver == "Maker Drive" else "GND"
    wiring.append({"from": "battery -", "to": f"{driver} {ground} and UNO Q GND", "note": "common ground, or nothing moves"})
    if driver == "Maker Drive":
        wiring.append({"from": "Maker Drive pin labels", "to": "check your board",
                       "note": "pins are from Cytron's Maker Drive datasheet; if your board's labels differ, follow the board"})
    if driver == "MX1508":
        wiring.append({"from": "MX1508 pin labels", "to": "check your board",
                       "note": "MX1508 modules label their pins differently: two inputs per motor, PWM one and hold the other low"})
    if driver == "TB6612":
        wiring.append({"from": "TB6612 VCC, STBY", "to": "UNO Q 3.3V", "note": "logic supply and enable"})
    p_have, p_need, p_rows, p_steps = _power(inv, driver, mobile=n_motors == 2)
    have += p_have
    need += p_need
    wiring += p_rows
    pwm_pins = _join(sorted({w["to"].replace("UNO Q ", "") for w in wiring if w["note"].startswith("PWM")},
                            key=lambda d: int(d[1:])))
    fit = _fit_p(goal, p)
    apart = _apart_p(goal, p)                           # "my motor's holes are 18 mm apart"
    mount = _stl("tt_motor_mount", "", slot_dy=apart / 2 if apart else 8.75, **fit)
    mount["why"] = f"bolts a TT motor to the chassis plate or LEGO beams (print {n_motors})" + \
        (f", bolt holes {2 * mount['params']['slot_dy']:g} mm apart" if apart else "")   # the clamped spacing
    stl = [mount]
    if n_motors == 2:
        # room for two motors, the driver and the battery on the bottom deck, jim on the top deck
        dcid = DRIVER_COMPONENT.get(driver, DEFAULTS["driver"])
        keys = [f"car_tt_{dcid}_{battery}", f"car_tt_{dcid}", "car_tt"]
        lay = _layout(keys)
        _misfit(lay, need)                      # the packer found no room (L298N + 4 x AA): say so
        p["_misfit"] = lay.get("suggest") if lay.get("fit") is False else None
        # with a LiPo on VIN there is no power bank to carry (decision D1 option B)
        bank = bool(inv.n("power_bank")) or not _lipo_for_vin(inv)
        carried = f"the {driver}, the battery and the power bank" if bank else f"the {driver} and the battery"
        stl.insert(0, _base_plate(goal, p, keys, "the robot's base, {nx} x {ny} holes: motor mounts, " + carried
                                  + " sit on it, jim's tray on 4 deck posts above",
                                  full="two motors, the driver, the battery" + (", the power bank" if bank else "") + " and jim",
                                  **fit))
    else:
        lay = {}
    stl += _tray_parts(fit, posts=n_motors == 2, pitches=lay.get("deck_pitches"))
    if n_motors == 2:
        steps = ["Print the chassis plate, 2 TT motor mounts, jim's tray and 4 deck posts.",
                 "Bolt the motors to their mounts with 4 M3 x 30 bolts and nuts (2 per motor).",
                 "Pin the 4 deck posts into the plate, screw jim onto its tray (USB-C toward the back) "
                 "and pin the tray onto the posts."]
    else:
        steps = ["Print the TT motor mount and jim's tray.",
                 "Bolt the motor to its mount with 2 M3 x 30 bolts and nuts.",
                 "Screw jim onto its tray."]
    steps += [f"Wire the {driver} to jim as in the table ({pwm_pins} must be PWM pins).",
              "Connect the battery to the driver, then join the battery minus to jim's GND."]
    steps += p_steps
    steps += ["Upload the sketch with Arduino App Lab or the Arduino IDE.",
              "Lift the wheels off the table for the first run; swap a motor's wires if it turns backwards."
              if n_motors == 2 else "Hold the motor still for the first run; swap its wires if it turns backwards."]
    code = {"filename": re.sub(r"\W+", "_", _phrase(p)).strip("_") + ".ino", "language": "arduino",
            "text": _dc_code(p, driver, n_motors, _max_duty(cells, top))}
    return _plan(goal, p, have, need, wiring, code, stl, steps, core)


def design_imu(goal, p, inv):
    have, need = [], []
    if inv.n("imu"):
        have.append(inv.name("imu"))
    else:
        need.append("an MPU-6050 IMU board")
    core = (len(have), len(need))
    if not inv.n("jumpers"):
        need.append("a Qwiic cable or 4 jumper wires")
    else:
        have.append(inv.name("jumpers"))
    wiring = [{"from": "MPU-6050 VCC", "to": "UNO Q 3.3V", "note": "or plug a Qwiic cable into jim's Qwiic port"},
              {"from": "MPU-6050 GND", "to": "UNO Q GND", "note": ""},
              {"from": "MPU-6050 SDA", "to": "UNO Q SDA", "note": "I2C data"},
              {"from": "MPU-6050 SCL", "to": "UNO Q SCL", "note": "I2C clock"}]
    fit = _fit_p(goal, p)
    # imu_mount arrives in Stage 2; Stage 1 prints the base and jim's tray
    stl = [_base_plate(goal, p, ["imu"], "the base, {nx} x {ny} holes: jim's tray pins onto it, the MPU-6050 beside it", **fit)]
    stl += _tray_parts(fit, posts=False)
    p_have, p_need, p_rows, p_steps = _power(inv, mobile=False)
    have += p_have
    need += p_need
    wiring += p_rows
    steps = ["Print the base plate and jim's tray; screw jim onto the tray and pin it onto the plate.",
             "Wire the MPU-6050 to jim as in the table (or use the Qwiic port)."]
    steps += p_steps
    steps += ["Lay jim flat and keep it still for 2 seconds while it measures the gyro offset.",
              "Ask me 'reset the yaw', turn the board, then ask 'what's the yaw?'.",
              "On a separate Arduino, upload the sketch and open the Serial Monitor at 115200."]
    code = {"filename": "read_imu.ino", "language": "arduino", "text": IMU_SKETCH}
    return _plan(goal, p, have, need, wiring, code, stl, steps, core)


def design_unknown(goal, inv):
    have = [inv.name(k) for k, _, _ in KINDS if inv.n(k) and k != "unoq"]
    _, _, rows, _ = _power(inv, mobile=False)
    steps = ["Ask me to run a motor: 'run the right motor'.",
             "Ask me to drive: 'drive forward for 3 seconds' or 'turn left'.",
             "Ask about a robot car: 'how do I build a robot car?'.",
             "Ask me to move a servo: 'point the servo to 45 degrees' or 'wave'.",
             "Ask me to read the IMU: 'read the yaw'.",
             "Show me your parts with the phone camera first, so the plan uses what you have."]
    plan = _plan(goal, {"type": "unknown"}, have, [], rows, {"filename": "", "language": "python", "text": ""}, [], steps)
    del plan["_core"]
    plan["summary"] = ("I can make build plans for running a motor, driving, turning, moving a servo or reading "
                       "the yaw. Try 'how do I build a robot that drives forward?'")
    return _finish(plan, inv)


def _finish(plan, inv):
    """The Stage 1 keys every plan carries: board, measure, unused, unknown."""
    plan["board"] = "unoq"
    plan["measure"] = [{"id": cid, "label": label, "what": what}
                       for cid, label, what in components.unverified(components.plan_components(plan))]
    have = [h.lower() for h in plan.get("have", [])]
    unused = []
    for name, kind in inv.listed:
        low = name.lower()
        if kind == "unoq" or any(h == low or h.startswith(low + " (") for h in have):
            continue
        if name not in unused:
            unused.append(name)
    plan["unused"] = unused
    plan["unknown"] = list(inv.unknown)
    return plan


# Which designs can do each goal, in preference order.
CANDIDATES = {
    "motor": ("lego", "dc", "servo"),
    "drive": ("lego", "dc"),
    "turn": ("lego", "dc"),
    "car": ("lego", "dc"),
    "servo": ("servo", "lego"),
    "wave": ("servo", "lego"),
    "imu": ("imu", "lego"),
}
DESIGNS = {"lego": design_lego, "servo": design_servo, "dc": design_dc, "imu": design_imu}


def _is_ready(p, inv):
    """The hardware this goal needs is connected right now."""
    t, ready = p["type"], inv.ready
    if t == "motor":
        if p["side"]:
            return p["side"] in ready
        return bool(ready & {"left", "right", "motor"})
    if t in ("drive", "turn", "car"):
        return {"left", "right"} <= ready
    if t in ("servo", "wave"):
        return "servo" in ready
    return False


def _best(goal, p, inv):
    """The best design for a parsed goal: (score, plan, key). Lower score is better."""
    best = None
    for rank, key in enumerate(CANDIDATES[p["type"]]):
        plan = DESIGNS[key](goal, p, inv)
        if plan is None:
            continue
        core_have, core_need = plan["_core"]
        # use the user's own main parts if possible, then fewest main parts to buy,
        # then the preferred design, then fewest small extras (wires, wheels)
        score = (core_have == 0, core_need, rank, len(plan["need"]) - core_need)
        if best is None or score < best[0]:
            best = (score, plan, key)
    return best


def _tweak_dict(tweak):
    if isinstance(tweak, str):
        return size_tweaks(tweak)
    return dict(tweak) if isinstance(tweak, dict) else {}


def make_plan(goal, inventory, hardware, tweak=None):
    """Goal text + part names + HardwareHub.motors() -> PLAN dict. Pure and deterministic.

    tweak: the user's remarks about the printed parts as size_tweaks() values ({"hole_d": 5.0,
    "nx": 10, "ny": 6, "apart": 18.0}; a string is parsed the same way). Sizes said in the goal
    itself come first. It sizes the parts but never changes what is built."""
    goal = (goal or "").strip()
    inv = Inventory(inventory, hardware)
    inv.raw = list(inventory or [])                    # every line, repeats included (composer counts them)
    p = parse_goal(goal)
    p["tweak"] = _tweak_dict(tweak)
    composed = _composed(goal, p, inv)                 # plan v2 pipeline (G1.2): a refusal or a new design
    if composed is not None:
        return composed
    if p["type"] == "unknown":
        return plan_v2.unclear(design_unknown(goal, inv))
    best = _best(goal, p, inv)
    plan, key = best[1], best[2]
    del plan["_core"]
    plan["goal"] = goal_title(goal, p)
    asked = _plate_p(goal, p)
    plate = next((s["params"] for s in plan["stl"] if s["name"] == "chassis_plate"), None)
    enlarged = bool(asked and plate and (plate["nx"] > asked[0] or plate["ny"] > asked[1]))
    p["plate_asked"] = bool(asked) and not enlarged
    p["plate_enlarged"] = (asked, (plate["nx"], plate["ny"])) if enlarged else None
    plan["summary"] = _summary_text(p, plan, key, inv, _is_ready(p, inv))
    return plan_v2.upgrade(_finish(plan, inv), inv, key, p)


# A plain "robot arm" (one servo that points or waves) stays on the servo template, as before G1: the
# planner sends "a robot arm that waves" here, and a plate size said for it resizes the template's
# base. An arm with a gripper, a payload or a reach, or an arm on a car, is composed.
_SERVO_TEMPLATE_CAPS = ("actuate.servo", "arm")


# components.json archetypes with "template": the parse_goal type that template plans
_TEMPLATE_TYPE = {"design_imu": "imu", "design_servo": "servo", "design_dc": "car", "design_lego": "car"}


def _template_archetype(graph):
    """The parse_goal type of the template that builds this graph's archetype, when the graph is that
    archetype unchanged (not custom); else None."""
    a = components.archetypes().get(getattr(graph, "archetype", None) or "") or {}
    return _TEMPLATE_TYPE.get(a.get("template")) if a and not getattr(graph, "custom", False) else None


def _servo_template(p, caps):
    nums = set(getattr(caps, "numbers", {}) or {}) - {"plate"}
    return (p["type"] in ("servo", "wave") and set(caps.ids) <= set(_SERVO_TEMPLATE_CAPS)
            and not nums and not getattr(caps, "negated", None))


def _composed(goal, p, inv):
    """The G1.2 pipeline: refusals first, then a composed design checked and repaired by deterministic
    code (composer, feasibility, repair, pins). The composer's "unclear" gives today's help text (with
    examples) even when parse_goal saw a car word ("a robot dog"). None keeps the template path."""
    comp = composer.compose(goal, inv, p["tweak"], parsed=p, parts=inv.raw)
    title = goal_title(goal, p)
    if comp.route == "refuse":
        return plan_v2.refusal(goal, comp.refusal, inv, title=title)
    if comp.route == "unclear":            # not a build jim knows ("a robot dog"): help, not the car template
        return plan_v2.unclear(design_unknown(goal, inv))
    if comp.route != "compose" or _servo_template(p, comp.caps):
        return None
    if p["type"] == "unknown" and _template_archetype(comp.graph):
        # the keyword rules missed it, but it is exactly a template's build ("tells me which way is
        # up" -> the IMU reader): the template plans it, as for "read the yaw"
        p["type"] = _template_archetype(comp.graph)
        return None
    res = repair.run(comp.graph, goal=goal)
    if res.refusal:
        ref = dict(res.refusal, suggest=[s["suggest"] for s in res.suggest if s.get("suggest")])
        return plan_v2.refusal(goal, ref, inv, report=res.report, repairs=res.repairs, title=title)
    hint, res, why = _layout_fit(goal, res)            # G1.2 / G2.5: the board's layout hint
    if why is not None:
        return plan_v2.refusal(goal, why, inv, report=res.report, repairs=res.repairs, title=title)
    alloc = res.report.alloc or pin_alloc.allocate_full(res.graph)
    return plan_v2.emit(goal, res.graph, alloc, res.report.power, hint, inv, report=res.report,
                        fit=_fit_p(goal, p), title=title)


def _geometry(hint):
    """the stability geometry layout_hint.estimate puts in the hint ({support, com, mass_g, arms} at its top
    level, or under "geometry"), for feasibility's tipping checks; None without a support hull"""
    geo = hint.get("geometry") if isinstance(hint.get("geometry"), dict) else hint
    if geo.get("support") and geo.get("com"):
        return {k: geo.get(k) for k in ("support", "com", "mass_g", "arms")}
    return None


def _layout_fit(goal, res):
    """layout_hint.estimate on the repaired graph; when it doesn't fit, the size repairs (G1.6: grow
    the plate to the policy max, then add an upper deck) and the whole check again, at most 3 rounds.
    -> (hint, res, refusal dict or None). The plan's checks then include "size" with its numbers."""
    hint = layout_hint.estimate(res.graph)
    for _ in range(3):
        if hint["fits"]:
            break
        g2, fixed, _sug = repair.apply_full(res.graph, feasibility.check(res.graph, goal=goal, hint=hint,
                                                                         geometry=_geometry(hint)))
        if not any(f.get("rule") == "size" for f in fixed):
            break
        res = repair.run(g2, goal=goal, geometry=_geometry(hint))
        if res.refusal:
            ref = dict(res.refusal, suggest=[s["suggest"] for s in res.suggest if s.get("suggest")])
            return hint, res, ref
        hint = layout_hint.estimate(res.graph)
    if _geometry(hint):
        # the layout's own geometry (support hull, centre of mass, arm bases): the stability checks
        # run on it, with repairs (clamp the base) if it tips; feasibility falls back to the plate otherwise
        res = repair.run(res.graph, goal=goal, geometry=lambda gr: _geometry(layout_hint.estimate(gr)))
        hint = layout_hint.estimate(res.graph)
        if res.refusal:
            ref = dict(res.refusal, suggest=[s["suggest"] for s in res.suggest if s.get("suggest")])
            return hint, res, ref
    report = feasibility.check(res.graph, goal=goal, hint=hint, geometry=_geometry(hint))
    res = res._replace(report=report)
    if hint["fits"]:
        return hint, res, None
    return hint, res, {"code": "too_big", "rule": "size", "reason": hint["why"],
                       "closest": composer.closest_build(goal, "too_big", graph=res.graph),
                       "numbers": {"need_mm2": hint["need"], "have_mm2": hint["usable_mm2"], "nx": hint["plate"][0],
                                   "ny": hint["plate"][1]},
                       "suggest": ["fewer or smaller parts"]}


_GOAL_VERB = re.compile(r"^(?:(?:i\s+want\s+to|help\s+me|let'?s|how\s+(?:do|can)\s+i|can\s+i)\s+)?"
                        r"(?:build|make|design|create|assemble)\s+(?:me\s+)?", re.I)
_GENERIC = re.compile(r"^(?:(?:a|an|the|my|me)\s+)?(?:robot|car|rover|vehicle|robot\s+car|thing|something)(?:\s+now)?$", re.I)


def goal_title(goal, p=None):
    """A readable title for the phone ("a robot car"), not the command echoed ("build a robot")."""
    p = p or parse_goal(goal)
    g = (goal or "").strip().rstrip(".?!")
    rest = _GOAL_VERB.sub("", g).strip()
    if p["type"] == "car" and (_GENERIC.match(rest) or not rest):
        return "a robot car"
    return rest if rest and rest != g else g


def size_tweaks(text):
    """What a remark about the printed parts asks for, as said (not clamped): {"hole_d": 5.0},
    {"nx": 10, "ny": 6}, {"apart": 18.0} (TT motor bolt spacing, mm); {} if nothing jim can size."""
    out = dict(_fit(text, None))
    size = _plate_size(text)
    if size:
        out["nx"], out["ny"] = size
    apart = _bolt_spacing(text)
    if apart:
        out["apart"] = apart
    return out


def has_plate(goal):
    """Driving builds always get a chassis plate; a servo or IMU build gets one as its base
    (unless the plan turns out to be a LEGO motor, which needs only jim's tray)."""
    return parse_goal(goal)["type"] in ("car", "drive", "turn", "servo", "wave", "imu")


def plate_kind(goal):
    """"car" for driving builds, "servo" or "imu" for a base plate (plate_limits picks by it)."""
    t = parse_goal(goal)["type"]
    return "servo" if t in ("servo", "wave") else "imu" if t == "imu" else "car"


def _plate_floor(kind):
    """Smallest plate for a kind: a car carries everything (defaults.min_car_plate); a servo or
    IMU base at least jim's tray (9 x 7 pitches)."""
    return MIN_PLATE if kind == "car" else TRAY_PLATE


def plate_limits(kind="car"):
    """(smallest, largest) plate a plan of this kind uses ("car", "servo" or "imu")."""
    lim = PART_LIMITS["chassis_plate"]
    floor = _plate_floor(kind)
    lo = (max(lim["nx"]["min"], floor[0]), max(lim["ny"]["min"], floor[1]))
    return lo, (lim["nx"]["max"], lim["ny"]["max"])


def bolt_limits():
    lim = PART_LIMITS["tt_motor_mount"]["slot_dy"]
    return 2 * lim["min"], 2 * lim["max"]


# What the printed parts really are (remote/site/stl.js), said when someone asks about the CAD.
CAD_FACTS = ("I do make the CAD: every printed part is sized for your plan on the LEGO Technic 8 mm grid with "
             "4.8 mm pin holes. TT motors bolt on with M3 x 30 bolts and nuts, and the MG996R servo mount "
             "has 3.4 mm holes for M3 bolts. I can't add new parts or detail, but I can change the fit: say "
             "\"the pins are too tight\", \"make the plate 14 by 10\" or \"my motor's holes are 18 mm apart\". "
             "Open the Build tab to preview and download them.")


def merge_inventory(camera, spoken):
    """Camera-taught / identified parts plus what the user SAID they have (inventory.json).

    spoken: [{"name", "known"}], oldest first; only known (canonical) names count, so "small
    electronics" is listed by jim but never satisfies a need. Every other spoken name is added
    after the camera's, newest last (Inventory.driver_model picks the newest driver, so a driver
    the user just said beats one taught earlier). Counted parts (motors, servos, wheels) are the
    exception, so one motor isn't counted twice: a spoken count that isn't more than the camera's
    for that kind adds nothing ("12V dc motor" shown + "DC motor" said is one motor), and a bigger
    one ("2 TT motors") stands in for the camera's entries of that kind."""
    out = [c for c in (camera or []) if isinstance(c, str) and c.strip()]
    for item in spoken or []:
        name = item.get("name") if isinstance(item, dict) else None
        if not name or not item.get("known") or name.lower() in (c.lower() for c in out):
            continue
        kind = part_kind(name)
        same = [c for c in out if kind in COUNTED and part_kind(c) == kind]
        if not same:
            out.append(name)
        elif _count(name) > sum(_count(c) for c in same):
            out = [c for c in out if c not in same] + [name]
    return out


COUNTED = ("dc_motor", "servo", "wheel", "lego_wheel", "lego_motor", "stepper")
NOT_BUILDS = ("unoq", "power_bank", "ultrasonic")


# ── summary ──────────────────────────────────────────────────────────────────

def _join(items):
    items = list(items)
    if len(items) <= 1:
        return "".join(items)
    return ", ".join(items[:-1]) + " and " + items[-1]


def _summary_text(p, plan, key, inv, ready):
    phrase = _phrase(p)
    if ready:
        return f"That's already connected, so I can {phrase} right now. The code is on your phone if you want to run it yourself."
    lego = "LEGO Double Motor" if inv.n("lego_double") or p["type"] in ("drive", "turn", "car", "imu") else "LEGO motor"
    how = {"lego": f"switch on the {lego} and it pairs over Bluetooth, no wires",
           "servo": "wire the servo to D9 and GND, with its own 5-6 V supply, not jim's 5V"
                    if any("separate" in w.get("to", "") for w in plan.get("wiring", []))
                    else "wire the servo to D9, 5V and GND",
           "dc": f"wire the DC motor{'s' if p['type'] != 'motor' else ''} through the "
                 f"{p.get('_driver') if inv.n('motor_driver') else 'motor driver'} with a battery",
           "imu": "wire the MPU-6050 to 3.3V, GND, SDA and SCL"}[key]
    first = f"To {phrase} with your parts: {how}."
    parts = ["parts sized for you to print" if _sized(plan, p.get("plate_asked")) else "parts to print"] if plan["stl"] else []
    sent = " I sent " + _join(["the wiring", "the code"] + parts) + " to your phone."
    if not plan["need"]:
        text = first + sent
    else:
        text = first + f" You still need {_join(plan['need'])}." + sent
        if len(text) > 300:
            text = first + f" You still need {len(plan['need'])} more parts, listed on your phone." + sent
    if key == "servo" and p.get("_servo_misfit"):
        miss = " The servo's mount has no spot on the plate, so stand the servo on the table in front of it."
        if len(text) + len(miss) <= 300:
            text += miss
    if key == "dc" and p.get("_misfit"):     # the packer found no room: said first
        miss = f" These parts don't all fit on the plate: {p['_misfit']}."
        if len(text) + len(miss) <= 300:
            text += miss
    if p.get("plate_enlarged"):     # said, not hidden behind "sized for you"
        (ax, ay), (gx, gy) = p["plate_enlarged"]
        grew = f" I enlarged the plate to {gx} x {gy}: {ax} x {ay} is too small to carry jim's tray."
        if len(text) + len(grew) <= 300:
            text += grew
    if inv.unknown:     # one clause, only when it fits
        odd = f" I don't know what your {inv.unknown[0]} is, so I left it out."
        if len(text) + len(odd) <= 300:
            text += odd
    return _cap(text)


def _cap(text, n=300):
    if len(text) <= n:
        return text
    cut = text[: n - 1].rsplit(" ", 1)[0]
    return cut.rstrip(",;:") + "."


# ── suggestions: "what can I build with my parts?" ─────────────────────────────

SUGGEST_GOALS = ["a motor that spins", "a robot car", "a robot arm that waves",
                 "a pointer that turns to an angle", "a tilt reader"]


def suggest(inventory, hardware, tweak=None):
    """The build that fits the user's parts best, as a PLAN dict whose summary is the
    spoken answer, plus "ideas": the other goals and what each still needs.
    No recognised parts -> a plan with no code (nothing to send) asking to be shown parts."""
    inv = Inventory(inventory, hardware)
    # parts that can make something move (jim itself, a power bank or a sensor alone can't)
    known = [n for n, k in inv.listed if k not in NOT_BUILDS]
    if not known and not inv.connected:
        plan = design_unknown("what can I build", inv)
        plan["code"] = {"filename": "", "language": "python", "text": ""}
        if inventory:
            plan["summary"] = _cap(f"I can't build anything that moves with your {_join(list(inventory)[:3])} yet. "
                                   "Show me a motor, a servo or a LEGO motor and say \"this is a ...\".")
        else:
            plan["summary"] = ("I don't know your parts yet. Show me each one and say \"this is a ...\", "
                               "then ask me again.")
        plan["ideas"] = []
        return plan
    ranked = []
    for order, goal in enumerate(SUGGEST_GOALS):
        p = parse_goal(goal)
        if p["type"] == "unknown":
            continue
        p["tweak"] = _tweak_dict(tweak)
        best = _best(goal, p, inv)
        if best is None:
            continue
        score, plan, key = best
        core_have, core_need = plan["_core"]
        # fewest main parts to buy; then the build that uses MORE of your parts; then the
        # goal's natural design (a servo waves an arm before it "spins"); then extras
        ranked.append(((core_need, -core_have, score[2], len(plan["need"]), order), goal, plan, key, p))
    ranked.sort(key=lambda r: r[0])
    _, goal, plan, key, p = ranked[0]
    del plan["_core"]
    plan["ideas"] = [{"goal": g, "need": pl["need"]} for _, g, pl, _, _ in ranked[1:]]
    have = [n for n in plan.get("have", []) if n != BOARD][:3]
    main_need = [n for n in plan["need"] if "jumper" not in n.lower()]   # wires: on the phone, not said
    if not main_need:
        text = f"With your {_join(have) or 'parts'} you can build {goal}. I sent the wiring and code to your phone."
        if len(ranked) > 1:
            text += f" You could also build {ranked[1][1]}."
    else:
        text = (f"The closest build with your parts is {goal}: you still need {_join(main_need[:2])}. "
                f"I sent the plan to your phone.")
    plan["summary"] = _cap(text)
    return _finish(plan, inv)


def summary(plan):
    """1-3 short spoken sentences, <= 300 characters."""
    if not isinstance(plan, dict):
        return ""
    return _cap(str(plan.get("summary") or "I made a build plan and sent it to your phone."))

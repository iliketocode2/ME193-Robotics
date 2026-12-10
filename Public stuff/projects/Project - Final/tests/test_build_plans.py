"""Laptop-side checks for build_plans.py (no board, no model, no hardware).

    my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_build_plans.py"

Covers part-name matching, goal parsing, design choice across inventories
(LEGO only, servo only, DC + driver, DC without a driver, empty, free text),
the PLAN JSON shape, that every referenced STL exists in remote/site/cad/,
summary length, speed and determinism.
"""

import ast
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "unoq_app" / "python"))

import build_plans as bp  # noqa: E402

FAILS = 0


def check(name, got, want):
    global FAILS
    ok = got == want
    FAILS += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name}")
    if not ok:
        print(f"     got:  {got}\n     want: {want}")


def shape_problems(plan):
    """Everything wrong with a plan against the PLAN JSON in SPEC.md (empty list = fine)."""
    bad = []
    keys = {"goal", "summary", "have", "need", "wiring", "code", "stl", "steps", "board", "measure", "unused", "unknown"}
    v2 = {"schema", "route", "design", "modules", "pins", "power", "checks", "repairs", "layout", "runtime",
          "wires", "refusal", "examples"}       # plan v2 adds keys (PLAN_general.md G1.4), never removes one
    if not keys <= set(plan) or not set(plan) <= keys | v2:
        bad.append(f"keys {sorted(plan)}")
    if plan.get("board") != "unoq":
        bad.append(f"board {plan.get('board')}")
    for k in ("unused", "unknown"):
        if not (isinstance(plan.get(k), list) and all(isinstance(x, str) and x for x in plan[k])):
            bad.append(f"{k} not a list of non-empty str")
    for m in plan.get("measure", []):
        if not (isinstance(m, dict) and set(m) == {"id", "label", "what"} and isinstance(m["what"], list)):
            bad.append(f"measure {m}")
    if not isinstance(plan.get("goal"), str) or not isinstance(plan.get("summary"), str):
        bad.append("goal/summary not str")
    for k in ("have", "need", "steps"):
        if not (isinstance(plan.get(k), list) and all(isinstance(x, str) and x for x in plan[k])):
            bad.append(f"{k} not a list of non-empty str")
    for w in plan.get("wiring", []):
        if not (isinstance(w, dict) and set(w) == {"from", "to", "note"} and all(isinstance(v, str) for v in w.values())):
            bad.append(f"wiring row {w}")
    code = plan.get("code")
    if not (isinstance(code, dict) and set(code) == {"filename", "language", "text"}
            and code["language"] in ("arduino", "python") and isinstance(code["text"], str)):
        bad.append(f"code {code}")
    for s in plan.get("stl", []):
        if not (isinstance(s, dict) and set(s) == {"name", "file", "why", "params"} and s["file"] == f"cad/{s['name']}.stl"
                and s["name"] in bp.PART_LIMITS and isinstance(s["params"], dict)
                and s["params"] == bp._clamp(s["name"], s["params"])):      # every key present and in range
            bad.append(f"stl {s}")
        elif not (ROOT / "remote" / "site" / s["file"]).is_file():
            bad.append(f"missing {s['file']}")
    if len(plan.get("steps", [])) > 8:
        bad.append("more than 8 steps")
    try:
        json.dumps(plan)
    except TypeError as e:
        bad.append(f"not JSON: {e}")
    return bad


def code_ok(plan):
    """Python parses; Arduino has setup/loop and balanced braces; both under 60 lines."""
    code = plan["code"]
    text = code["text"]
    if not text:
        return True
    if len(text.splitlines()) >= 60:
        return False
    if code["language"] == "python":
        try:
            ast.parse(text)
        except SyntaxError:
            return False
        return ("from lelib import" in text and "import hub" not in text and "motor_pair" not in text
                and "disconnect()" in text and "finally:" in text)
    return "void setup()" in text and "void loop()" in text and text.count("{") == text.count("}")


# ── part names ────────────────────────────────────────────────────────────────
print("-- part matching")
for name, kind in [
    ("servo motor", "servo"), ("sg90", "servo"), ("MG996R servo", "servo"),
    ("DC motor", "dc_motor"), ("my 12V dc motor", "dc_motor"), ("TT motor", "dc_motor"), ("yellow gear motor", "dc_motor"),
    ("LEGO motor", "lego_motor"), ("lego motor", "lego_motor"), ("LEGO Education Single Motor", "lego_motor"),
    ("LEGO Double Motor", "lego_double"), ("LEGO hub", "lego_hub"), ("LEGO wheel", "lego_wheel"),
    ("LEGO Technic piece", "lego_piece"), ("LEGO brick", "lego_piece"),
    ("motor driver", "motor_driver"), ("L298N", "motor_driver"), ("TB6612FNG breakout", "motor_driver"),
    ("stepper motor", "stepper"), ("A4988 stepper driver", "stepper_driver"),
    ("battery holder", "battery"), ("4xAA battery pack", "battery"), ("LiPo battery", "lipo"),
    ("breadboard", "breadboard"), ("jumper wires", "jumpers"), ("IMU board", "imu"), ("MPU6050", "imu"),
    ("USB-C cable", None), ("Arduino board", None), ("webcam", None), ("", None),
]:
    check(f"kind({name!r})", bp.part_kind(name), kind)
for name, n in [("2 TT motors", 2), ("two servos", 2), ("my 12V dc motor", 1), ("servo x3", 3),
                ("LEGO wheels", 2), ("6 V motor", 1), ("a servo", 1)]:
    check(f"count({name!r})", bp._count(name), n)

# ── goals ─────────────────────────────────────────────────────────────────────
print("-- goal parsing")
for goal, typ, side in [
    ("run the right motor", "motor", "right"), ("spin the left motor backwards", "motor", "left"),
    ("turn on the motor", "motor", None), ("drive forward", "drive", None), ("go back", "drive", None),
    ("how do I build a robot that turns", "turn", None), ("turn right 45 degrees", "turn", "right"),
    ("move the servo to 30 degrees", "servo", None), ("point at the door", "servo", None), ("wave", "wave", None),
    ("read the yaw", "imu", None), ("what's my tilt", "imu", None), ("build a robot car", "car", None),
    ("sing a song", "unknown", None), ("", "unknown", None),
]:
    p = bp.parse_goal(goal)
    check(f"goal {goal!r}", (p["type"], p["side"]), (typ, side))
check("go back -> reverse", bp.parse_goal("go back")["sign"], -1)
check("3 seconds", bp.parse_goal("drive forward for 3 seconds")["seconds"], 3.0)
check("servo angle", bp.parse_goal("move the servo to 30 degrees")["angle"], 30)

# ── designs ───────────────────────────────────────────────────────────────────
print("-- designs")
GOALS = ["run the right motor", "run the left motor", "drive forward", "drive backward for 3 seconds",
         "how do I build a robot that turns", "turn right", "build a robot car", "point the servo to 45 degrees",
         "wave", "read the yaw", "what can you build", ""]
INVENTORIES = {
    "lego only": ["LEGO motor", "LEGO wheel", "LEGO Technic piece"],
    "lego double": ["LEGO Double Motor"],
    "servo only": ["servo motor"],
    "dc + driver": ["DC motor", "DC motor", "motor driver", "battery holder", "jumper wires"],
    "dc no driver": ["my 12V dc motor"],
    "empty": [],
    "free text": ["sg90", "2 TT motors", "TB6612 board", "4xAA battery pack", "dupont wires", "MPU6050 thing"],
    "junk": ["USB-C cable", "webcam", 42, None, "   "],
}
HARDWARE = [{}, {"left": {"kind": "lego", "ready": False, "detail": ""}, "right": {"kind": "lego", "ready": False, "detail": ""}}]

slowest = 0.0
for inv_name, inv in INVENTORIES.items():
    for goal in GOALS:
        for hw in HARDWARE:
            t0 = time.perf_counter()
            plan = bp.make_plan(goal, inv, hw)
            slowest = max(slowest, time.perf_counter() - t0)
            problems = shape_problems(plan)
            if problems:
                check(f"shape [{inv_name}] {goal!r}", problems, [])
            s = bp.summary(plan)
            if not (0 < len(s) <= 300):
                check(f"summary length [{inv_name}] {goal!r}", len(s), "1..300")
            if not code_ok(plan):
                check(f"code [{inv_name}] {goal!r}", plan["code"]["text"], "valid code")
            if plan != bp.make_plan(goal, list(inv), json.loads(json.dumps(hw))):
                check(f"deterministic [{inv_name}] {goal!r}", "differs", "same")
check("every plan has the right shape, short summary, valid code, deterministic", FAILS, 0)
check(f"slowest plan {slowest * 1000:.1f} ms < 50 ms", slowest < 0.05, True)


def plan(goal, inv, hw=None):
    return bp.make_plan(goal, inv, hw or {})


# LEGO only: Python with lelib, no wiring, nothing missing for one motor
p = plan("run the right motor", INVENTORIES["lego only"])
check("lego: python", p["code"]["language"], "python")
check("lego: uses lelib singleMotor", "from lelib import singleMotor" in p["code"]["text"], True)
check("lego: nothing missing", p["need"], [])
check("lego: Bluetooth, no wires", "Bluetooth" in p["wiring"][0]["note"] or "Bluetooth" in p["wiring"][0]["to"], True)
p = plan("drive forward", INVENTORIES["lego only"])
check("lego drive with one motor: needs a second", any("second LEGO motor" in n for n in p["need"]), True)
p = plan("run the right motor", INVENTORIES["lego double"])
check("lego double: right side", "le.MOTOR_RIGHT" in p["code"]["text"], True)
check("lego double: stops both sides", "motor=le.MOTOR_BOTH" in p["code"]["text"], True)
p = plan("turn right", INVENTORIES["lego double"])
check("lego double turn", "dm.turn_right(90)" in p["code"]["text"], True)
check("lego double turn: chassis, jim's tray and deck posts", [s["name"] for s in p["stl"]], ["chassis_plate", "unoq_tray", "deck_post"])
p = plan("read the yaw", INVENTORIES["lego double"])
check("lego double yaw", "dm.yaw()" in p["code"]["text"], True)

# servo only
p = plan("point the servo to 45 degrees", INVENTORIES["servo only"])
check("servo: arduino", p["code"]["language"], "arduino")
check("servo: D9", any(w["to"] == "UNO Q D9" for w in p["wiring"]), True)
check("servo: angle in code", "hold(45" in p["code"]["text"], True)
check("servo: base plate, mount on 2-pitch deck posts, adapter, jim's tray", sorted(s["name"] for s in p["stl"]),
      ["chassis_plate", "deck_post", "lego_servo_horn_adapter", "sg90_mount", "unoq_tray"])
check("servo: only jumpers missing", p["need"], ["3 jumper wires (male-to-female)"])
p = plan("run the right motor", INVENTORIES["servo only"])
check("servo only, run motor: still uses the servo", p["code"]["filename"], "servo_sweep.ino")

# DC + driver
p = plan("drive forward", INVENTORIES["dc + driver"])
check("dc: arduino", p["code"]["language"], "arduino")
check("dc: a driver of unknown model -> Maker Drive wiring (D4)", ("Maker Drive" in p["code"]["text"], "L298N" in p["code"]["text"]), (True, False))
check("dc: no driver missing", any("driver" in n for n in p["need"]), False)
check("dc: common ground row", any("UNO Q GND" in w["to"] for w in p["wiring"]), True)
check("dc: stls", [s["name"] for s in p["stl"]], ["chassis_plate", "tt_motor_mount", "unoq_tray", "deck_post"])
# M3 x 25 left 0.8 mm past the nut through the 18.8 mm gearbox + 3 mm wall; x 30 leaves room for a washer or nylock
check("dc: M3 x 30 motor bolts", any("M3 x 30" in s for s in p["steps"]) and not any("M3 x 25" in s for s in p["steps"]), True)
check("dc: analogWrite", "analogWrite" in p["code"]["text"], True)

# DC without a driver -> needs one
p = plan("run the right motor", INVENTORIES["dc no driver"])
check("dc no driver: uses the DC motor", p["have"], ["my 12V dc motor", "Arduino UNO Q (jim)"])
check("dc no driver: needs driver", "a motor driver (Cytron Maker Drive or TB6612)" in p["need"], True)
check("dc no driver: needs battery", any("battery" in n for n in p["need"]), True)
check("dc no driver: right motor on channel B", any(w["from"] == "Maker Drive M2A" for w in p["wiring"]), True)
check("dc no driver: summary mentions driver", "driver" in bp.summary(p), True)

# empty
p = plan("drive forward", [])
check("empty drive: recommends LEGO Double Motor", "a LEGO Double Motor" in p["need"], True)
p = plan("read the yaw", [])
check("empty yaw: recommends an IMU board", "an MPU-6050 IMU board" in p["need"], True)
p = plan("point the servo", [])
check("empty servo: recommends a servo", "a hobby servo (SG90)" in p["need"], True)

# free text
p = plan("build a robot car", INVENTORIES["free text"])
check("free text car: TB6612 recognised", "TB6612" in p["code"]["text"], True)
check("free text car: two motors from '2 TT motors'", any("TT motors" in n for n in p["need"]), False)
check("free text car: TB6612 STBY wired", any("STBY" in w["from"] for w in p["wiring"]), True)
p = plan("read the yaw", INVENTORIES["free text"])
check("free text yaw: uses MPU6050", p["have"][0], "MPU6050 thing")
p = plan("drive forward", ["drv8833", "2 tt motors", "battery"])
check("drv8833: two-PWM code", "analogWrite(in2" in p["code"]["text"], True)

# unknown goal
p = plan("sing a song", ["servo"])
check("unknown: no code", p["code"]["text"], "")
check("unknown: lists what jim can build", any("servo" in s for s in p["steps"]), True)

# connected hardware
ready = {"left": {"kind": "lego", "ready": True, "detail": ""}, "right": {"kind": "lego", "ready": True, "detail": ""}}
p = plan("run the right motor", [], ready)
check("ready: says it's connected", bp.summary(p).startswith("That's already connected"), True)
check("ready: counts as a Double Motor", "le.MOTOR_RIGHT" in p["code"]["text"], True)

# parts sized for the plan (the phone makes the STL from params: remote/site/stl.js)
def params(p, name):
    return next(s["params"] for s in p["stl"] if s["name"] == name)


std = plan("how do I wave an arm", ["servo"])
check("sized: plain servo -> SG90 mount", params(std, "sg90_mount"), {"servo": "sg90", "hole_d": 4.8})
check("sized: waving -> 88 mm arm (5 pitches)", params(std, "lego_servo_horn_adapter")["arm_pitches"], 5)
check("sized: summary says the parts were sized", "parts sized for you to print" in bp.summary(std), True)
check("sized: plain servo goal keeps standard parts and wording",
      ([params(plan("move the servo", ["servo"]), n) for n in ("sg90_mount", "lego_servo_horn_adapter")],
       "parts to print" in bp.summary(plan("move the servo", ["servo"]))),
      ([{"servo": "sg90", "hole_d": 4.8}, bp._defaults("lego_servo_horn_adapter")], True))
check("sized: an angle -> 56 mm pointer (3 pitches)",
      params(plan("point the servo to 45 degrees", ["servo"]), "lego_servo_horn_adapter")["arm_pitches"], 3)
check("sized: MG996R servo -> its mount", params(plan("wave an arm", ["MG996R servo"]), "sg90_mount")["servo"], "mg996r")
check("sized: MG90S", params(plan("wave an arm", ["mg 90s servo"]), "sg90_mount")["servo"], "mg90s")
car = plan("build a robot car", ["2 TT motors", "L298N motor driver", "4 AA battery pack"])
check("sized: DC car with L298N + AA -> 14 x 10 plate (layouts.car_tt_l298n)", params(car, "chassis_plate"), {"nx": 14, "ny": 10, "hole_d": 4.8})
check("sized: DC car with TB6612 + LiPo -> 14 x 10, 2-pitch deck posts (layouts)",
      ([params(plan("build a robot car", ["2 TT motors", "TB6612", "2S lipo"]), "chassis_plate")[k] for k in ("nx", "ny")],
       params(plan("build a robot car", ["2 TT motors", "TB6612", "2S lipo"]), "deck_post")["pitches"]), ([14, 10], 2))
check("sized: '10 by 6' plate clamps up to 14 x 10", params(plan("build a robot car on a 10 by 6 plate", ["2 TT motors"]), "chassis_plate")[("nx")], 14)
check("sized: a servo base keeps the size asked (no car minimum)",
      [params(plan("wave an arm on a 9x12 plate", ["servo"]), "chassis_plate")[k] for k in ("nx", "ny")], [12, 9])
check("sized: '40 by 40' clamps", [params(plan("drive forward on a 40 by 40 plate", ["2 TT motors"]), "chassis_plate")[k]
                                   for k in ("nx", "ny")], [14, 10])
check("sized: pins too tight -> 5.0 mm holes",
      {s["params"]["hole_d"] for s in plan("build a robot car, the pins are too tight", ["2 TT motors"])["stl"]}, {5.0})
check("sized: loose pins -> 4.7 mm holes", params(plan("wave an arm, pins are loose", ["servo"]), "sg90_mount")["hole_d"], 4.7)
check("sized: motor holes 18 mm apart -> slot_dy 9",
      params(plan("run a motor, my motor's holes are 18 mm apart", ["TT motor", "L298N", "battery"]), "tt_motor_mount")["slot_dy"], 9.0)
check("sized: 40 mm apart clamps to 9.5 (a wider slot runs into the base)",
      params(plan("run a motor, holes 40 mm apart", ["TT motor", "L298N", "battery"]), "tt_motor_mount")["slot_dy"], 9.5)
check("sized: LEGO car -> 14 x 10 plate (layouts.car_lego)", params(plan("build a robot car", INVENTORIES["lego only"]), "chassis_plate"),
      {"nx": 14, "ny": 10, "hole_d": 4.8})
# review (Dec 7): words that aren't about sizes leave the parts standard
for g, inv in [("make a tight turn", INVENTORIES["lego only"]), ("drive in a tight circle", INVENTORIES["lego only"]),
               ("drive the car so it doesn't wobble", ["2 TT motors"]), ("build a 4x4 robot car", ["2 TT motors"]),
               ("drive 1.5 x 2 meters", ["2 TT motors"]), ("build a robot car, the wheels are 120 mm apart", ["2 TT motors"])]:
    got = {s["name"]: s["params"] for s in plan(g, inv)["stl"]}
    check(f"review: {g!r} -> standard sizes",
          {n: v for n, v in got.items() if v != bp._defaults(n) and not (n == "chassis_plate" and (v["nx"], v["ny"]) in ((14, 10), (14, 8)))}, {})
check("review: 'loose technic pins' in the inventory isn't a fit complaint",
      params(plan("wave an arm", ["servo", "loose technic pins"]), "sg90_mount")["hole_d"], 4.8)
check("review: iOS curly apostrophe 'pins won’t fit' -> 5.0",
      params(plan("wave an arm, the pins won’t fit", ["servo"]), "sg90_mount")["hole_d"], 5.0)
check("review: 'the holes are too tight' -> 5.0", params(plan("wave an arm, the holes are too tight", ["servo"]), "sg90_mount")["hole_d"], 5.0)
check("review: 'a plate of 10 x 6' (read; a servo base is at least jim's 9 x 7 tray)",
      [params(plan("wave an arm on a plate of 10 x 6", ["servo"]), "chassis_plate")[k] for k in ("nx", "ny")], [10, 7])
_big = plan("drive forward on a 40 by 40 plate", ["2 TT motors"])
check("review: the plate's text says the clamped size", [s["why"] for s in _big["stl"] if s["name"] == "chassis_plate"][0]
      .startswith("the robot's base, 14 x 10 holes"), True)
_mg = plan("wave an arm", ["MG996R servo"])
check("review: MG996R is never wired to jim's 5V",
      (any(w["to"] == "UNO Q 5V" for w in _mg["wiring"]), "own 5-6 V supply" in bp.summary(_mg),
       any("separate 5-6 V supply" in s for s in _mg["steps"])), (False, True, True))
check("review: SG90 still uses jim's 5V", any(w["to"] == "UNO Q 5V" for w in plan("wave an arm", ["servo"])["wiring"]), True)
# _clamp agrees with stl.js clampParams on raw values (same rules, so the page builds the planned part)
for _n, _in, _want in [("tt_motor_mount", {"slot_dy": 7.125}, 7.25), ("tt_motor_mount", {"slot_dy": 7.625}, 7.75),
                       ("chassis_plate", {"nx": 4.5}, 5), ("chassis_plate", {"nx": "10"}, 12), ("chassis_plate", {"nx": True}, 12),
                       ("chassis_plate", {"hole_d": float("nan")}, 4.8), ("chassis_plate", {"hole_d": float("inf")}, 4.8)]:
    _k = next(iter(_in))
    check(f"clamp like JS: {_n} {_in}", bp._clamp(_n, _in)[_k], _want)
# PART_LIMITS comes from components.json "printed", which stl.js LIMITS reads too
# (tests/test_components.mjs checks the JS side): they must agree
_printed = json.loads((ROOT / "remote" / "site" / "data" / "components.json").read_text(encoding="utf8"))["printed"]
check("limits match components.json: same parts", sorted(bp.PART_LIMITS), sorted(_printed))
for _name, _lims in bp.PART_LIMITS.items():
    for _k, _l in _lims.items():
        if _l["type"] == "enum":
            continue
        check(f"limits match components.json: {_name}.{_k}", _l, _printed[_name]["limits"][_k])
check("limits match components.json: servo presets", bp.PART_LIMITS["sg90_mount"]["servo"], _printed["sg90_mount"]["limits"]["servo"])
check("sized: summaries stay <= 300 chars",
      max(len(bp.summary(plan(g, inv))) for g in ("build a robot car, pins are too tight", "wave an arm", "drive forward")
          for inv in INVENTORIES.values()) <= 300, True)

# --- live session, Dec 8: driver-aware wiring, readable goals, tweaks, merged inventory ----
TAUGHT = ["12V dc motor", "H bridge dc motor", "PMSTK maker Drive motor driver", "voltage divider"]
froms = lambda p: [w["from"] for w in p["wiring"]]
p = bp.make_plan("build a robot car", ["2 TT motors", "L298N", "battery"], {})
check("driver: L298N -> L298N wiring and sketch", ("L298N ENA" in froms(p), "analogWrite(en" in p["code"]["text"]), (True, True))
check("driver: L298N 5V output is never wired to jim", any(w["from"] == "L298N 5V output" and w["to"] == "nothing"
                                                         and "never" in w["note"] for w in p["wiring"]), True)
# decision D4 (Dec 8): no driver, or one jim can't name, -> the Cytron Maker Drive
for name, inv in [("no driver", ["2 TT motors", "battery"]), ("unknown 'H bridge'", ["2 TT motors", "H bridge board", "battery"])]:
    p = bp.make_plan("build a robot car", inv, {})
    check(f"driver: {name} -> Maker Drive wiring and sketch",
          ("Maker Drive M1A" in froms(p), "analogWrite(in1" in p["code"]["text"], "L298N" in json.dumps(p)), (True, True, False))
md = bp.make_plan("build a robot", TAUGHT + ["battery pack", "jumper wires"], {})
check("driver: session parts -> Maker Drive wiring (M1A/M1B on D5/D6, M2A/M2B on D10/D11)",
      [(w["from"], w["to"]) for w in md["wiring"][:5] if w["to"].startswith("UNO Q D")],
      [("Maker Drive M1A", "UNO Q D5"), ("Maker Drive M1B", "UNO Q D6"),
       ("Maker Drive M2A", "UNO Q D10"), ("Maker Drive M2B", "UNO Q D11")])
check("driver: Maker Drive has no L298N pins", any(x in json.dumps(md) for x in ("ENA", "IN1", "OUT1", "L298N")), False)
check("driver: Maker Drive sketch PWMs one input, the other low",
      all(x in md["code"]["text"] for x in ("motor(M1A, M1B, s)", "motor(M2A, M2B, s)", "analogWrite(in1", "analogWrite(in2")), True)
check("driver: Maker Drive power is VB+ with its 2.5-9.5 V range",
      next(w for w in md["wiring"] if w["from"] == "battery +"), {"from": "battery +", "to": "Maker Drive VB+",
      "note": "2.5-9.5 V only (4 x AA is fine, a 12 V supply is too much); 1 A per motor"})
check("driver: Maker Drive 5VO is never wired to jim", any(w["from"] == "Maker Drive 5VO" and w["to"] == "nothing"
                                                        and "never" in w["note"] for w in md["wiring"]), True)
check("driver: common ground kept", any("UNO Q GND" in w["to"] and "common ground" in w["note"] for w in md["wiring"]), True)
check("driver: 'check your board' note for an unverified label",
      any("check your board" in w["to"] for w in md["wiring"]), True)
check("driver: the plan's 'have' names the Maker Drive", "PMSTK maker Drive motor driver" in md["have"], True)
check("driver: the summary says Maker Drive", "Maker Drive" in md["summary"], True)
check("driver: shape still matches SPEC", shape_problems(md), [])
check("driver: TB6612 unchanged", "TB6612 PWMA" in froms(bp.make_plan("drive forward", ["2 TT motors", "TB6612", "battery"], {})), True)
check("driver: DRV8833 unchanged", "DRV8833 AIN1" in froms(bp.make_plan("drive forward", ["2 TT motors", "DRV8833", "battery"], {})), True)

for goal, want in [("build a robot", "a robot car"), ("build a robot car", "a robot car"), ("a robot", "a robot car"),
                   ("a robot that waves", "a robot that waves"), ("make a motor that spins", "a motor that spins"),
                   ("hook up the motor driver I showed you", "hook up the motor driver I showed you")]:
    check(f"goal title: {goal!r}", bp.make_plan(goal, ["2 TT motors", "L298N", "battery"], {})["goal"], want)

check("size_tweaks: tight pins", bp.size_tweaks("the pins are too tight"), {"hole_d": 5.0})
check("size_tweaks: loose pins", bp.size_tweaks("the holes are loose"), {"hole_d": 4.7})
check("size_tweaks: plate", bp.size_tweaks("make the plate 10 by 6"), {"nx": 10, "ny": 6})
check("size_tweaks: bolt spacing", bp.size_tweaks("my motor's holes are 18 mm apart"), {"apart": 18.0})
check("size_tweaks: 'redesign with M3 screws' is nothing jim can size", bp.size_tweaks("use M3 screws"), {})
tw = bp.make_plan("a motor that spins", ["TT motor", "L298N", "battery"], {}, tweak="the pins are too tight")
check("tweak: sizes the parts but never changes what's built",
      (tw["goal"], [(s["name"], s["params"]["hole_d"]) for s in tw["stl"]]),
      ("a motor that spins", [("tt_motor_mount", 5.0), ("unoq_tray", 5.0)]))

check("merge: spoken battery and wires added to the taught parts",
      bp.merge_inventory(TAUGHT, [{"name": "battery pack", "known": True}, {"name": "jumper wires", "known": True}]),
      TAUGHT + ["battery pack", "jumper wires"])
check("merge: unknown free text never reaches the planner",
      bp.merge_inventory(TAUGHT, [{"name": "small electronics", "known": False}]), TAUGHT)
check("merge: a said DC motor doesn't double the shown one",
      bp.merge_inventory(TAUGHT, [{"name": "DC motor", "known": True}]), TAUGHT)
check("merge: '2 TT motors' replaces the single shown motor",
      bp.merge_inventory(["12V dc motor"], [{"name": "2 TT motors", "known": True}]), ["2 TT motors"])
sess = bp.suggest(TAUGHT + ["battery pack", "jumper wires", "resistors", "capacitors"], {})
check("suggest: with the battery said, no idea still needs a battery or wires",
      [n for n in sess["need"] + [x for i in sess["ideas"] for x in i["need"]] if "battery" in n or "jumper" in n], [])
check("CAD facts: truthful numbers", all(x in bp.CAD_FACTS for x in ("8 mm", "4.8 mm", "M3 x 30", "3.4 mm", "Build tab")), True)

# --- review of the Dec 8 fixes ------------------------------------------------------------
check("review: 'maker drive' without 'driver' is a motor driver", bp.part_kind("maker drive"), "motor_driver")
check("review: MX1508 is a motor driver", bp.part_kind("MX1508 module"), "motor_driver")
mx = bp.make_plan("build a robot car", ["2 TT motors", "MX1508 motor driver", "battery"], {})
check("review: MX1508 gets generic two-input wiring (IN1-IN4) and a check-your-labels row",
      (froms(mx)[:2], any(w["to"] == "check your board" for w in mx["wiring"]), "M1A" in json.dumps(mx)),
      (["MX1508 IN1", "MX1508 IN2"], True, False))
check("review: newest driver wins (said TB6612 after a taught Maker Drive)",
      bp.Inventory(bp.merge_inventory(TAUGHT, [{"name": "TB6612 motor driver", "known": True}]), {}).driver_model(), "TB6612")
check("review: merge keeps every driver name (not deduped by kind)",
      bp.merge_inventory(TAUGHT, [{"name": "TB6612 motor driver", "known": True}]), TAUGHT + ["TB6612 motor driver"])
check("review: tweak dict sizes the plate and holes together",
      params(bp.make_plan("a robot car", ["2 TT motors", "L298N", "battery"], {}, tweak={"nx": 10, "ny": 6, "hole_d": 5.0}),
             "chassis_plate"), {"nx": 14, "ny": 10, "hole_d": 5.0})
check("review: size said in the goal beats an earlier remark",
      params(bp.make_plan("a robot arm with a 10 by 8 plate", ["servo"], {},
                          tweak={"nx": 12, "ny": 8}), "chassis_plate")["nx"], 10)
check("review: string tweak still works", params(bp.make_plan("a robot car", ["2 TT motors", "L298N", "battery"], {},
                                                              tweak="the pins are too tight"), "chassis_plate")["hole_d"], 5.0)
sg = bp.suggest(["2 TT motors", "L298N", "battery", "wheels", "caster", "jumper wires"], {}, tweak={"hole_d": 5.0})
check("review: suggest applies the CAD remarks", {s["params"]["hole_d"] for s in sg["stl"]}, {5.0})
check("review: plate and bolt limits for the clamping replies", (bp.plate_limits(), bp.bolt_limits()),
      (((14, 10), (14, 10)), (14.0, 19.0)))
check("plate limits per kind: a servo / IMU base goes down to jim's tray (9 x 7)",
      [bp.plate_limits(k) for k in ("car", "servo", "imu")], [((14, 10), (14, 10)), ((9, 7), (14, 10)), ((9, 7), (14, 10))])
check("plate kind from the goal", [bp.plate_kind(g) for g in ("a robot car", "a robot arm", "read the yaw", "sing")],
      ["car", "servo", "imu", "car"])
check("plate builds: cars, plus servo and IMU bases", [bp.has_plate(g) for g in ("a robot car", "a robot arm", "drive forward", "sing")],
      [True, True, True, False])

# --- Stage 1: jim (the UNO Q) is in every plan, powered untethered (PLAN_fidelity.md 1.2, 1.9) ---------
POWER_TO = ("UNO Q USB-C", "UNO Q VIN", "UNO Q 5V")
JIM = "Arduino UNO Q (jim)"
VIN_MIN = json.loads((ROOT / "remote" / "site" / "data" / "components.json").read_text(encoding="utf8"))[
    "components"]["unoq"]["power"]["vin"][0]
missing = []
for inv_name, inv in list(INVENTORIES.items()) + [("lipo only", ["2 TT motors", "2S LiPo", "TB6612"]),
                                                  ("power bank", ["servo", "Anker power bank"])]:
    for goal in GOALS:
        for hw in HARDWARE:
            pl = bp.make_plan(goal, inv, hw)
            rows = pl["wiring"]
            why = [w for w, ok in [
                ("jim in have", JIM in pl["have"]), ("board key", pl["board"] == "unoq"),
                ("a UNO Q row", any("UNO Q" in w["to"] or "UNO Q" in w["from"] for w in rows)),
                ("a row powers jim", any(w["to"] in POWER_TO for w in rows)),
                ("VIN only from a LiPo, with the 7 V note", all(f"{VIN_MIN:.1f} V" in w["note"] and w["from"] == "battery +"
                                                               for w in rows if w["to"] == "UNO Q VIN")),
                ("jim's tray when anything is printed", not pl["stl"] or any(s["name"] == "unoq_tray" for s in pl["stl"])),
                ("2-motor plates >= 12 x 8", all(s["params"]["nx"] >= 12 and s["params"]["ny"] >= 8
                                                 for s in pl["stl"] if s["name"] == "chassis_plate")),
                ("DC steps say M3 x 30 bolts and nuts", pl["code"]["language"] != "arduino" or not any(s["name"] == "tt_motor_mount" for s in pl["stl"])
                 or any("M3 x 30 bolts and nuts" in s for s in pl["steps"]))] if not ok]
            if why:
                missing.append((inv_name, goal, why))
check("every plan: jim in have, board key, a UNO Q row, jim powered, safe VIN, tray, plate, bolts", missing, [])
check("suggest plans carry the Stage 1 keys too", [all(k in bp.suggest(inv, {}) for k in ("board", "measure", "unused", "unknown"))
                                                  for inv in (INVENTORIES["free text"], [], ["flux capacitor"])], [True] * 3)

car = plan("build a robot car", ["2 TT motors", "battery", "Maker Drive"])
check("power: AA pack only -> a power bank need, USB-C row", (bp.POWER_BANK_NEED in car["need"],
      any(w["to"] == "UNO Q USB-C" for w in car["wiring"]), any(w["to"] == "UNO Q VIN" for w in car["wiring"])), (True, True, False))
lipo = plan("build a robot car", ["2 TT motors", "2S LiPo", "Maker Drive"])
check("power: 2S LiPo and no AA pack -> VIN row, no power bank need",
      (any(w["from"] == "battery +" and w["to"] == "UNO Q VIN" for w in lipo["wiring"]), bp.POWER_BANK_NEED in lipo["need"]), (True, False))
check("power: the LiPo also feeds the driver", any(w["from"] == "battery +" and w["to"] == "Maker Drive VB+" for w in lipo["wiring"]), True)
check("power: a bare '18650 cell' (maybe one 3.7 V cell) never goes to VIN",
      any(w["to"] == "UNO Q VIN" for w in plan("build a robot car", ["2 TT motors", "18650 cell"])["wiring"]), False)
check("power: AA pack and LiPo -> the AA pack runs the motors, jim on a power bank",
      any(w["to"] == "UNO Q VIN" for w in plan("build a robot car", ["2 TT motors", "2S LiPo", "battery"])["wiring"]), False)
bank = plan("build a robot car", ["2 TT motors", "battery", "Anker power bank"])
check("power: a power bank you have is used", ("Anker power bank" in bank["have"], bp.POWER_BANK_NEED in bank["need"]), (True, False))
check("power: a desk build (servo) needs no power bank", bp.POWER_BANK_NEED in plan("wave", ["servo", "jumper wires"])["need"], False)
check("power: jim in have, last (spoken lists start with your parts)", car["have"][-1], JIM)
check("power: 'Arduino UNO Q' in the inventory isn't listed twice", plan("wave", ["servo", "Arduino UNO Q"])["have"].count(JIM), 1)

p = plan("build a robot car on a 10 by 6 plate", ["2 TT motors", "battery"])
plate = next(s for s in p["stl"] if s["name"] == "chassis_plate")
check("plate: '10 by 6' -> 14 x 10 and the why says why", ((plate["params"]["nx"], plate["params"]["ny"]),
      "(10 x 6 is too small for two motors, the driver, the battery, the power bank and jim)" in plate["why"]), ((14, 10), True))
check("plate: a 2-motor DC car defaults to layouts.car_tt", params(plan("build a robot car", ["2 TT motors"]), "chassis_plate")["nx"],
      bp.components.layout("car_tt")["plate"][0])
check("plate: servo base from layouts.servo", [params(plan("wave", ["servo"]), "chassis_plate")[k] for k in ("nx", "ny")],
      bp.components.layout("servo")["plate"])
check("plate: IMU base + tray", [s["name"] for s in plan("read the yaw", ["MPU6050"])["stl"]], ["chassis_plate", "unoq_tray"])
check("lego: single motor -> tray only", [s["name"] for s in plan("run the right motor", INVENTORIES["lego only"])["stl"]], ["unoq_tray"])
check("lego: car -> plate, tray, 4 deck posts", [s["name"] for s in plan("build a robot car", INVENTORIES["lego double"])["stl"]],
      ["chassis_plate", "unoq_tray", "deck_post"])
check("lego: Bluetooth row stays", plan("drive forward", INVENTORIES["lego double"])["wiring"][0]["to"], "jim / your computer (Bluetooth)")
check("deck posts: pitches from defaults", params(car, "deck_post")["pitches"], bp.DEFAULTS["deck_posts_pitches"])
check("tray: fastener from defaults", params(car, "unoq_tray")["fastener"], bp.DEFAULTS["fastener"])

one = plan("run the right motor", ["TT motor", "L298N", "battery"])
check("bolts: 1-motor plan says '2 M3 x 30 bolts and nuts' first (build.js boltsFrom reads the first count)",
      __import__("re").search(r"(\d+)\s+M3 x 30 bolts and nuts", " ".join(one["steps"])).group(1), "2")
check("bolts: 2-motor plan says 4 first", __import__("re").search(r"(\d+)\s+M3 x 30 bolts and nuts", " ".join(car["steps"])).group(1), "4")
check("bolts: 1-motor plan prints no deck posts", [s["name"] for s in one["stl"]], ["tt_motor_mount", "unoq_tray"])

odd = plan("build a robot car", ["2 TT motors", "battery", "HC-SR04", "flux capacitor"])
check("unused: HC-SR04 (ultrasonic kind) is listed as unused", (bp.part_kind("HC-SR04"), odd["unused"]), ("ultrasonic", ["HC-SR04"]))
check("unknown: 'flux capacitor' matches no kind", odd["unknown"], ["flux capacitor"])
check("unknown: the summary mentions it in one clause", "flux capacitor" in odd["summary"] and len(odd["summary"]) <= 300, True)
check("unused: a second driver the plan doesn't wire", md["unused"], ["H bridge dc motor"])
check("kinds: power bank, UNO Q, ultrasonic; bare 'Arduino' is not jim",
      [bp.part_kind(n) for n in ("Anker power bank", "Arduino UNO Q", "jim", "ultrasonic sensor", "Arduino Nano", "jim's servo")],
      ["power_bank", "unoq", "unoq", "ultrasonic", None, "servo"])
check("measure: lists unverified parts the plan uses (jim first)", (car["measure"][0]["id"], car["measure"][0]["label"],
      all(m["what"] for m in car["measure"])), ("unoq", JIM, True))
check("suggest: HC-SR04 and a power bank alone can't build anything that moves",
      bp.suggest(["HC-SR04", "power bank"], {})["summary"].startswith("I can't build anything that moves"), True)
check("unknown goal: jim in have, a power row", (JIM in plan("sing a song", ["servo"])["have"],
      any(w["to"] == "UNO Q USB-C" for w in plan("sing a song", [])["wiring"])), (True, True))

mg = plan("wave an arm", ["MG996R servo"])
check("MG996R: horn adapter gets horn=mg996r", params(mg, "lego_servo_horn_adapter").get("horn"), "mg996r")
check("SG90: no horn param unless printed limits name one",
      "horn" in params(plan("wave an arm", ["servo"]), "lego_servo_horn_adapter"),
      "horn" in bp.PART_LIMITS["lego_servo_horn_adapter"])

# --- review of Stage 1A: pack voltage vs the driver, MG996R supply, 1-cell packs, enlarged plates ---
def _bplus(pl):
    return [w for w in pl["wiring"] if w["from"] == "battery +" and not w["to"].startswith("UNO Q")]


for inv in (["2 TT motors", "3S LiPo 11.1V"], ["2 TT motors", "12V battery pack"], ["2 TT motors", "9V battery"]):
    pl = plan("build a robot car", inv)
    check(f"over 9.5 V, no driver named -> TB6612, never the Maker Drive: {inv[1]!r}",
          ([w["to"] for w in _bplus(pl)], "Maker Drive" in json.dumps(pl["wiring"])), (["TB6612 VM"], False))
over = plan("build a robot car", ["2 TT motors", "3S lipo", "Maker Drive"])
check("named Maker Drive + 3S: kept, the battery row says NOT, a 2S pack / buck converter is needed",
      (_bplus(over)[0]["to"], _bplus(over)[0]["note"].startswith("NOT with your 3S lipo: 12.6 V"),
       any("2S pack or a buck converter" in n and "9.5 V" in n for n in over["need"])), ("Maker Drive VB+", True, True))
check("4 x AA keeps the Maker Drive (6.4 V)", _bplus(plan("build a robot car", ["2 TT motors", "4xAA battery pack"]))[0]["to"], "Maker Drive VB+")
check("an unnamed 'H bridge' with a 3S pack -> TB6612 wiring",
      _bplus(plan("build a robot car", ["2 TT motors", "H bridge board", "3S LiPo"]))[0]["to"], "TB6612 VM")
vin3 = next(w for w in plan("build a robot car", ["2 TT motors", "3S LiPo", "TB6612"])["wiring"] if w["to"] == "UNO Q VIN")
check("VIN note for a 3S pack says 3S, inside 7-24 V", ("3S LiPo (9-12.6 V)" in vin3["note"], "2S" in vin3["note"]), (True, False))
check("no VIN from a 6S pack (25.2 V full is over 24 V)",
      any(w["to"] == "UNO Q VIN" for w in plan("build a robot car", ["2 TT motors", "6S LiPo", "L298N"])["wiring"]), False)
one_cell = plan("build a robot car", ["2 TT motors", "18650 cell", "L298N"])
check("1-cell pack + L298N: the ~2 V drop note", "barely runs the motors" in _bplus(one_cell)[0]["note"], True)
check("1-cell pack: not measured or laid out as a 2S LiPo", ("lipo_2s" in [m["id"] for m in one_cell["measure"]],
      bp.components.component_for("1S lipo")), (False, None))
check("9 V battery is no 4 x AA holder", "aa4_keystone_2477" in [m["id"] for m in plan("build a robot car", ["2 TT motors", "9V battery"])["measure"]], False)
mg = plan("wave an arm", ["MG996R servo"])
check("MG996R: the separate supply is a need", any("separate 5-6 V supply for the MG996R" in n for n in mg["need"]), True)
mg = plan("wave an arm", ["MG996R servo", "4xAA battery pack"])
check("MG996R + 4 x AA: the holder is in have, not unused, nothing else needed for power",
      ("4xAA battery pack" in mg["have"], mg["unused"], any("supply" in n for n in mg["need"])), (True, [], False))
small = plan("build a robot car on a 10 by 6 plate", ["2 TT motors", "battery"])
check("enlarged plate: said, not 'sized for you'", ("I enlarged the plate to 14 x 10: 10 x 6 is too small" in small["summary"],
      "sized for you" in small["summary"]), (True, False))

# --- re-decision (Dec 9): small power bank on the car, 14 x 10 minimum car plate, layout table rows ---
_bank = bp.components.component("power_bank_5v3a")
check("power bank need names the size limit from components.json",
      ("no bigger than %g x %g x %g mm" % tuple(_bank["max_envelope"])) in bp.POWER_BANK_NEED, True)
check("every 2-motor car plate is at least defaults.min_car_plate",
      all((params(plan(g, inv), "chassis_plate")["nx"], params(plan(g, inv), "chassis_plate")["ny"]) >= tuple(bp.DEFAULTS["min_car_plate"])
          for g in ("build a robot car", "drive forward on a 4 by 3 plate") for inv in (["2 TT motors"], INVENTORIES["lego double"])), True)
misfit = plan("build a robot car", ["2 TT motors", "L298N", "4xAA battery pack"])
_lay = bp.components.layout("car_tt_l298n_aa4_keystone_2477")
check("layout fit: false (L298N + 4 x AA) -> its suggest and why in need, and said in the summary",
      (_lay["fit"], any(_lay["suggest"] in n and _lay["why"] in n for n in misfit["need"]),
       f"These parts don't all fit on the plate: {_lay['suggest']}." in misfit["summary"]), (False, True, True))
check("deck posts: height from the layout (TB6612 + 2S -> 2 pitches; Maker Drive + 4 x AA -> 4)",
      [params(plan("build a robot car", inv), "deck_post")["pitches"] for inv in (["2 TT motors", "TB6612", "2S LiPo"], ["2 TT motors", "4xAA battery pack"])],
      [bp.components.layout("car_tt_tb6612_sparkfun_lipo_2s")["deck_pitches"], bp.components.layout("car_tt_maker_drive_aa4_keystone_2477")["deck_pitches"]])
sg = plan("wave an arm", ["SG90 servo"])
check("SG90 arm: 4 deck posts, 2 pitches, lift the servo mount; the step says so",
      (params(sg, "deck_post")["pitches"], "Pin the 4 deck posts into the plate and pin the servo mount on top." in sg["steps"]), (2, True))
mgp = plan("wave an arm", ["MG996R servo"])
check("MG996R arm: no deck posts (layouts.servo_mg996r fit: false), stands on the table",
      ("deck_post" in [s["name"] for s in mgp["stl"]], "Stand the MG996R on the table in front of the plate." in mgp["steps"]), (False, True))
check("servo base from layouts.servo_<model>", [params(sg, "chassis_plate")[k] for k in ("nx", "ny")], bp.components.layout("servo_sg90")["plate"])
check("IMU base from layouts.imu, not the car minimum", [params(plan("read the yaw", ["MPU6050"]), "chassis_plate")[k] for k in ("nx", "ny")],
      bp.components.layout("imu")["plate"])

# --- integrated Stage 0+1 review ---------------------------------------------------------
check("an arm's '8 by 5' plate is enlarged to jim's tray (9 x 7), never smaller",
      [params(plan("a robot arm with an 8 by 5 plate", ["servo"]), "chassis_plate")[k] for k in ("nx", "ny")], [9, 7])
check("IMU '4 by 3' plate -> 9 x 7", [params(plan("read the yaw on a 4 by 3 plate", ["MPU6050"]), "chassis_plate")[k] for k in ("nx", "ny")], [9, 7])
_duty = lambda inv: int(__import__("re").search(r"MAX_DUTY = (\d+)", plan("build a robot car", inv)["code"]["text"]).group(1))
check("PWM cap keeps TT motors near 6 V: 3S 47 %, 2S 71 %, 4 x AA 100 %",
      [_duty(["2 TT motors", "3S LiPo", "TB6612"]), _duty(["2 TT motors", "2S LiPo"]), _duty(["2 TT motors", "4xAA battery pack"])], [47, 71, 100])
check("the cap is used by motor() and explained", all(x in plan("build a robot car", ["2 TT motors", "3S LiPo", "TB6612"])["code"]["text"]
      for x in ("constrain(speed, -MAX_DUTY, MAX_DUTY)", "TT motors are 3-6 V")), True)
lp = plan("build a robot car", ["2 TT motors", "2S LiPo"])
check("LiPo on VIN: the plate text has no power bank", "power bank" in lp["stl"][0]["why"], False)
check("AA pack: the plate text carries the power bank", "the power bank" in plan("build a robot car", ["2 TT motors", "battery"])["stl"][0]["why"], True)
mgf = plan("wave an arm", ["MG996R servo", "4xAA battery pack", "jumper wires"])
check("MG996R: no spot on the plate is said (summary and mount text)",
      ("stand the servo on the table" in mgf["summary"], "has no spot on the plate" in next(s["why"] for s in mgf["stl"] if s["name"] == "sg90_mount")),
      (True, True))
check("power bank need: 5 V / 3 A recommended, brown-out warning, size limit",
      all(x in bp.POWER_BANK_NEED for x in ("5 V / 3 A recommended", "brown out", "41 x 30 x 40 mm")), True)

# summary()
check("summary of junk", bp.summary(None), "")
check("summary caps at 300", len(bp.summary({"summary": "word " * 100})) <= 300, True)

print(f"\n{FAILS} failure(s)")
sys.exit(1 if FAILS else 0)

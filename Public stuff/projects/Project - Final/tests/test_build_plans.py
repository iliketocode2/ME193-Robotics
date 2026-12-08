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
    keys = {"goal", "summary", "have", "need", "wiring", "code", "stl", "steps"}
    if set(plan) != keys:
        bad.append(f"keys {sorted(plan)}")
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
check("lego double turn: chassis stl", [s["name"] for s in p["stl"]], ["chassis_plate"])
p = plan("read the yaw", INVENTORIES["lego double"])
check("lego double yaw", "dm.yaw()" in p["code"]["text"], True)

# servo only
p = plan("point the servo to 45 degrees", INVENTORIES["servo only"])
check("servo: arduino", p["code"]["language"], "arduino")
check("servo: D9", any(w["to"] == "UNO Q D9" for w in p["wiring"]), True)
check("servo: angle in code", "hold(45" in p["code"]["text"], True)
check("servo: mount + adapter", sorted(s["name"] for s in p["stl"]), ["lego_servo_horn_adapter", "sg90_mount"])
check("servo: only jumpers missing", p["need"], ["3 jumper wires (male-to-female)"])
p = plan("run the right motor", INVENTORIES["servo only"])
check("servo only, run motor: still uses the servo", p["code"]["filename"], "servo_sweep.ino")

# DC + driver
p = plan("drive forward", INVENTORIES["dc + driver"])
check("dc: arduino", p["code"]["language"], "arduino")
check("dc: L298N by default", "L298N" in p["code"]["text"], True)
check("dc: no driver missing", any("driver" in n for n in p["need"]), False)
check("dc: common ground row", any("UNO Q GND" in w["to"] for w in p["wiring"]), True)
check("dc: stls", [s["name"] for s in p["stl"]], ["chassis_plate", "tt_motor_mount"])
# M3 x 25 left 0.8 mm past the nut through the 18.8 mm gearbox + 3 mm wall; x 30 leaves room for a washer or nylock
check("dc: M3 x 30 motor bolts", any("M3 x 30" in s for s in p["steps"]) and not any("M3 x 25" in s for s in p["steps"]), True)
check("dc: analogWrite", "analogWrite" in p["code"]["text"], True)

# DC without a driver -> needs one
p = plan("run the right motor", INVENTORIES["dc no driver"])
check("dc no driver: uses the DC motor", p["have"], ["my 12V dc motor"])
check("dc no driver: needs driver", "a motor driver (L298N or TB6612)" in p["need"], True)
check("dc no driver: needs battery", any("battery" in n for n in p["need"]), True)
check("dc no driver: right motor on channel B", any(w["from"] == "L298N ENB" for w in p["wiring"]), True)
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
      ([s["params"] for s in plan("move the servo", ["servo"])["stl"]], "parts to print" in bp.summary(plan("move the servo", ["servo"]))),
      ([{"servo": "sg90", "hole_d": 4.8}, {"arm_pitches": 2, "hole_d": 4.8}], True))
check("sized: an angle -> 56 mm pointer (3 pitches)",
      params(plan("point the servo to 45 degrees", ["servo"]), "lego_servo_horn_adapter")["arm_pitches"], 3)
check("sized: MG996R servo -> its mount", params(plan("wave an arm", ["MG996R servo"]), "sg90_mount")["servo"], "mg996r")
check("sized: MG90S", params(plan("wave an arm", ["mg 90s servo"]), "sg90_mount")["servo"], "mg90s")
car = plan("build a robot car", ["2 TT motors", "L298N motor driver", "4 AA battery pack"])
check("sized: DC car with L298N + AA -> 14 x 10 plate", params(car, "chassis_plate"), {"nx": 14, "ny": 10, "hole_d": 4.8})
check("sized: DC car with TB6612 + LiPo -> 14 x 8",
      params(plan("build a robot car", ["2 TT motors", "TB6612", "2S lipo"]), "chassis_plate")[("nx")], 14)
check("sized: TB6612 + LiPo ny", params(plan("build a robot car", ["2 TT motors", "TB6612", "2S lipo"]), "chassis_plate")["ny"], 8)
check("sized: '10 by 6' plate", params(plan("build a robot car on a 10 by 6 plate", ["2 TT motors"]), "chassis_plate")[("nx")], 10)
check("sized: '6x10' -> longer side first",
      [params(plan("build a robot car on a 6x10 plate", ["2 TT motors"]), "chassis_plate")[k] for k in ("nx", "ny")], [10, 6])
check("sized: '40 by 40' clamps", [params(plan("drive forward on a 40 by 40 plate", ["2 TT motors"]), "chassis_plate")[k]
                                   for k in ("nx", "ny")], [14, 10])
check("sized: pins too tight -> 5.0 mm holes",
      {s["params"]["hole_d"] for s in plan("build a robot car, the pins are too tight", ["2 TT motors"])["stl"]}, {5.0})
check("sized: loose pins -> 4.7 mm holes", params(plan("wave an arm, pins are loose", ["servo"]), "sg90_mount")["hole_d"], 4.7)
check("sized: motor holes 18 mm apart -> slot_dy 9",
      params(plan("run a motor, my motor's holes are 18 mm apart", ["TT motor", "L298N", "battery"]), "tt_motor_mount")["slot_dy"], 9.0)
check("sized: 40 mm apart clamps to 9.5 (a wider slot runs into the base)",
      params(plan("run a motor, holes 40 mm apart", ["TT motor", "L298N", "battery"]), "tt_motor_mount")["slot_dy"], 9.5)
check("sized: LEGO car keeps the 12 x 8 plate", params(plan("build a robot car", INVENTORIES["lego only"]), "chassis_plate"),
      {"nx": 12, "ny": 8, "hole_d": 4.8})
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
check("review: 'a plate of 10 x 6'", [params(plan("build a robot car on a plate of 10 x 6", ["2 TT motors"]), "chassis_plate")[k]
                                      for k in ("nx", "ny")], [10, 6])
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
# PART_LIMITS is a copy of stl.js LIMITS: they must agree
import re as _re  # noqa: E402
_js = (ROOT / "remote" / "site" / "stl.js").read_text(encoding="utf8")
for _name, _lims in bp.PART_LIMITS.items():
    for _k, _l in _lims.items():
        if _l["type"] == "enum":
            continue
        _want = f'{_l["min"]:g}, max: {_l["max"]:g}'
        _found = _re.search(r"min: ([\d.]+), max: ([\d.]+)", _js[_js.index(f"{_k}: {{") if _k != "hole_d" else _js.index("const HOLE_D"):])
        check(f"limits match stl.js: {_name}.{_k}", f"{float(_found.group(1)):g}, max: {float(_found.group(2)):g}", _want)
check("limits match stl.js: servo presets", all(f"{s}: {{ label" in _js for s in bp.PART_LIMITS["sg90_mount"]["servo"]["values"]), True)
check("sized: summaries stay <= 300 chars",
      max(len(bp.summary(plan(g, inv))) for g in ("build a robot car, pins are too tight", "wave an arm", "drive forward")
          for inv in INVENTORIES.values()) <= 300, True)

# --- live session, Dec 8: driver-aware wiring, readable goals, tweaks, merged inventory ----
TAUGHT = ["12V dc motor", "H bridge dc motor", "PMSTK maker Drive motor driver", "voltage divider"]
froms = lambda p: [w["from"] for w in p["wiring"]]
for name, inv in [("no driver", ["2 TT motors", "battery"]), ("L298N", ["2 TT motors", "L298N", "battery"]),
                  ("unknown 'H bridge'", ["2 TT motors", "H bridge board", "battery"])]:
    p = bp.make_plan("build a robot car", inv, {})
    check(f"driver: {name} -> L298N wiring and sketch",
          ("L298N ENA" in froms(p), "analogWrite(en" in p["code"]["text"]), (True, True))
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
      (tw["goal"], [s["params"]["hole_d"] for s in tw["stl"]]), ("a motor that spins", [5.0]))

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
             "chassis_plate"), {"nx": 10, "ny": 6, "hole_d": 5.0})
check("review: size said in the goal beats an earlier remark",
      params(bp.make_plan("a robot car with an 8 by 5 plate", ["2 TT motors", "L298N", "battery"], {},
                          tweak={"nx": 10, "ny": 6}), "chassis_plate")["nx"], 8)
check("review: string tweak still works", params(bp.make_plan("a robot car", ["2 TT motors", "L298N", "battery"], {},
                                                              tweak="the pins are too tight"), "chassis_plate")["hole_d"], 5.0)
sg = bp.suggest(["2 TT motors", "L298N", "battery", "wheels", "caster", "jumper wires"], {}, tweak={"hole_d": 5.0})
check("review: suggest applies the CAD remarks", {s["params"]["hole_d"] for s in sg["stl"]}, {5.0})
check("review: plate and bolt limits for the clamping replies", (bp.plate_limits(), bp.bolt_limits()),
      (((4, 3), (14, 10)), (14.0, 19.0)))
check("review: only driving builds have a plate", [bp.has_plate(g) for g in ("a robot car", "a robot arm", "drive forward")],
      [True, False, True])

# summary()
check("summary of junk", bp.summary(None), "")
check("summary caps at 300", len(bp.summary({"summary": "word " * 100})) <= 300, True)

print(f"\n{FAILS} failure(s)")
sys.exit(1 if FAILS else 0)

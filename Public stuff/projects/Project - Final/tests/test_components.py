"""Checks for components.json and its Python loader (no board, no hardware).

    my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_components.py"

1. the file parses and every component has the required fields, with positive envelopes
2. tools/sync_components.py --check passes (both generated copies are current)
3. every kinds regex compiles and gives the expected first match over 85 part names
   (tests/components_kind_cases.json; tests/test_components.mjs checks the same in JS)
4. every kind the planner can put in have/need maps to a component, and every printed
   part lists at least one component in "for"
5. every component has a printed mount or a written reason it is loose
6. holes lie inside the envelope; connector boxes overlap or touch it
7. build_plans.PART_LIMITS equals components.part_limits() and the JSON's "printed"
8. schema 2 (PLAN_general.md G0): the UNO Q pin table against the datasheet, pin_prefs
   reproducing build_plans.DRIVER_PINS, the validator's module/rule/regex checks (and that it
   catches broken data), the 150 goal strings in tests/goal_cases.json (Python hits equal the
   stored ones that tests/test_components.mjs compares with JS), the loaders, the size budget
"""

import ast
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PYDIR = ROOT / "unoq_app" / "python"
sys.path.insert(0, str(PYDIR))
sys.path.insert(0, str(ROOT / "tools"))

import build_plans as bp  # noqa: E402
import components  # noqa: E402
import sync_components  # noqa: E402

FAILS = 0


def check(name, got, want):
    global FAILS
    ok = got == want
    FAILS += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name}")
    if not ok:
        print(f"     got:  {got}\n     want: {want}")


SOURCE = ROOT / "remote" / "site" / "data" / "components.json"
DATA = json.loads(SOURCE.read_text(encoding="utf8"))
COMPS = DATA["components"]

# ── 1. shape ─────────────────────────────────────────────────────────────────
print("-- shape")
check("schema 2, mm", (DATA["schema"], DATA["units"]), (2, "mm"))
missing = [(cid, k) for cid, c in COMPS.items() for k in sync_components.REQUIRED if k not in c]
check("every component has label, kind, envelope, mount, confidence, verified, source", missing, [])
bad_env = [cid for cid, c in COMPS.items()
           if not (len(c["envelope"]) == 3 and all(sync_components._num(v) and v > 0 for v in c["envelope"]))]
check("every envelope is 3 positive finite numbers", bad_env, [])
check("confidence is high/med/low", sorted({c["confidence"] for c in COMPS.values()} - {"high", "med", "low"}), [])
check("every source is a URL, or null with an honest note (and low confidence)",
      [cid for cid, c in COMPS.items() if not ((c["source"] or "").startswith("http")
                                               or (c["source"] is None and c.get("source_note") and c["confidence"] == "low"))], [])
check("unverified parts say what to measure",
      [cid for cid, c in COMPS.items() if not c["verified"] and not c.get("measure")], [])
check("the validator finds no problems", sync_components.problems(DATA), [])
for cid in ("unoq", "tt_motor", "tt_wheel", "ball_caster_half_inch", "sg90", "mg90s", "mg996r", "l298n", "maker_drive",
            "tb6612_sparkfun", "tb6612_adafruit", "drv8833_pololu", "mx1508", "l293d", "gy521", "hc_sr04",
            "aa4_keystone_2477", "aa2_keystone_2462", "lipo_2s", "power_bank_5v3a", "lego_double_motor", "lego_motor",
            "lego_technic", "jumpers", "breadboard", "m3_bolt_30", "m3_nut"):
    check(f"component {cid} exists", cid in COMPS, True)
check("defaults: power bank, Maker Drive, 14 x 10, tap",
      (DATA["defaults"]["power"], DATA["defaults"]["driver"], DATA["defaults"]["min_car_plate"], DATA["defaults"]["fastener"]),
      ("power_bank_5v3a", "maker_drive", [14, 10], "tap"))
check("UNO Q: power inputs from the datasheet", COMPS["unoq"]["power"],
      {"usb_c": [4.5, 5.5, 3.0], "vin": [7.0, 24.0, None], "v5_pin": [5.0, 5.0, 3.0]})
check("UNO Q is always in a plan", COMPS["unoq"].get("always"), True)
check("TT motor: legacy numbers kept for Stage 0 geometry",
      {k: COMPS["tt_motor"]["legacy"][k] for k in ("shaft_x", "slot_x")}, {"shaft_x": 11.2, "slot_x": 29})
check("TT motor: corrected shaft 14.0 (unverified)", (COMPS["tt_motor"]["shaft"]["x"], COMPS["tt_motor"]["verified"]), (14.0, False))
check("caster is 13.5 mm tall", COMPS["ball_caster_half_inch"]["height"], 13.5)

# ── 2. generated copies are current ──────────────────────────────────────────
print("-- sync")
r = subprocess.run([sys.executable, str(ROOT / "tools" / "sync_components.py"), "--check"], capture_output=True, text=True)
check("sync_components.py --check exits 0", (r.returncode, r.stderr.strip()), (0, ""))
lf = lambda p: p.read_bytes().replace(b"\r\n", b"\n")  # noqa: E731
check("board copy is byte-identical", lf(PYDIR / "components.json"), lf(SOURCE))
check("deploy ships it: tools/deploy.py excludes only data/, .cache/ and __pycache__",
      all(s in (ROOT / "tools" / "deploy.py").read_text(encoding="utf8")
          for s in ('APP_DIR = HERE.parent / "unoq_app"', 'rel.parts[:1] in (("data",), (".cache",))')), True)
check("components.json is not under unoq_app/data/ (which deploy skips)",
      (PYDIR / "components.json").relative_to(ROOT / "unoq_app").parts[0], "python")

# ── 3. kinds ─────────────────────────────────────────────────────────────────
print("-- kinds")
CASES = json.loads((ROOT / "tests" / "components_kind_cases.json").read_text(encoding="utf8"))["cases"]
check("85 v1 part names (80 from Stage 0, 5 for the TT-wheel fix)", len(CASES), 85)
PART_CASES = json.loads((ROOT / "tests" / "components_kind_cases.json").read_text(encoding="utf8"))["part_cases"]
check("G0 part names reach their kinds through kinds_extra (components.match_part)",
      [(s, components.match_part(s), k) for s, k in PART_CASES + CASES if components.match_part(s) != k], [])
for _t, _c in (("5-6 V 3 A bench or wall supply", "bench_psu_5v"), ("5V 5A power supply", "bench_psu_5v_5a"), ("USB wall adapter", "usb_wall_5v3a"),
               ("5V 5A UBEC", "bec_5v_5a"), ("12V DC adapter", None), ("PCA9685 board", "pca9685"), ("relay module", "relay_1ch_3v3"), ("TT motor", "tt_motor")):
    check(f"part_component({_t!r})", components.part_component(_t), _c)
check("kinds_extra never changes a v1 kind: no part_cases name has a v1 kind", [s for s, _ in PART_CASES if components.match_kind(s)
      not in (None, "motor_driver", "servo", "dc_motor", "ultrasonic")], [])
wrong = [(s, components.match_kind(s), k) for s, k in CASES if components.match_kind(s) != k]
check("components.match_kind gives the expected kind", wrong, [])
wrong = [(s, bp.part_kind(s), k) for s, k in CASES if bp.part_kind(s) != k]
check("build_plans.part_kind agrees", wrong, [])
check("KINDS keeps its (kind, label, regex) shape and order", bp.KINDS, [tuple(r[:3]) for r in DATA["kinds"]])
check("KINDS order: drivers before servo before the catch-all motor",
      [k for k, _, _ in bp.KINDS].index("motor_driver") < [k for k, _, _ in bp.KINDS].index("servo")
      < [k for k, _, _ in bp.KINDS].index("dc_motor"), True)

# ── 4. every planner part maps to a component ────────────────────────────────
print("-- coverage")
check("every kind names a component", [r[0] for r in DATA["kinds"] if r[3] not in COMPS], [])
# the goal x inventory x hardware grid from test_build_plans.py (read, not imported: importing runs it)
spec = {}
for node in ast.parse((ROOT / "tests" / "test_build_plans.py").read_text(encoding="utf8")).body:
    if isinstance(node, ast.Assign) and len(node.targets) == 1 and getattr(node.targets[0], "id", None) in ("GOALS", "INVENTORIES", "HARDWARE"):
        spec[node.targets[0].id] = ast.literal_eval(node.value)
check("found the planner test grid", sorted(spec), ["GOALS", "HARDWARE", "INVENTORIES"])
used, unmapped = set(), set()
for inv in spec["INVENTORIES"].values():
    for goal in spec["GOALS"]:
        for hw in spec["HARDWARE"]:
            plan = bp.make_plan(goal, inv, hw)
            for line in plan["have"] + plan["need"]:
                k = bp.part_kind(line)
                if k:
                    used.add(k)
                    if components.kind_component(k) not in COMPS:
                        unmapped.add(k)
check("the grid's plans name parts of several kinds", len(used) >= 8, True)
check("every kind in a plan's have/need has a component", sorted(unmapped), [])
check("every printed part lists components in 'for'",
      [n for n, p in DATA["printed"].items() if not (p["for"] and all(f in COMPS for f in p["for"]))], [])
check("every printed part a plan can name is in 'printed'", sorted(set(bp.PART_LIMITS) - set(DATA["printed"])), [])

# ── 5. mounts ────────────────────────────────────────────────────────────────
print("-- mounts")
check("every component has a printed mount or a loose reason",
      [cid for cid, c in COMPS.items()
       if not (c["mount"].get("part") in DATA["printed"] or str(c["mount"].get("loose", "")).strip())], [])

# ── 6. holes and connectors ──────────────────────────────────────────────────
print("-- holes and connectors")
check("holes inside the envelope, connectors touch it",
      [p for p in sync_components.problems(DATA) if "hole" in p or "connector" in p], [])
check("UNO Q: 4 holes of 3.2 mm", [h[2] for h in COMPS["unoq"]["holes"]], [3.2] * 4)
check("UNO Q: D5 is a JDIGITAL pin, VIN a JANALOG pin",
      ("D5" in COMPS["unoq"]["connectors"]["jdigital"]["pins"], "VIN" in COMPS["unoq"]["connectors"]["janalog"]["pins"]),
      (True, True))
check("validator catches a hole outside the envelope",
      any("outside" in p for p in sync_components.problems(
          dict(DATA, components=dict(COMPS, gy521=dict(COMPS["gy521"], holes=[[99.0, 1.0, 3.0]]))))), True)

# ── 7. limits ────────────────────────────────────────────────────────────────
print("-- limits")
check("PART_LIMITS == components.part_limits()", bp.PART_LIMITS, components.part_limits())
check("PART_LIMITS == components.json printed limits", bp.PART_LIMITS, {n: p["limits"] for n, p in DATA["printed"].items()})
check("int limits stay ints (plans print 12, not 12.0)",
      [type(bp.PART_LIMITS["chassis_plate"]["nx"][k]).__name__ for k in ("min", "max", "def")], ["int"] * 3)

# ── loader API ───────────────────────────────────────────────────────────────
print("-- loader")
check("load() is cached", components.load() is components.load(), True)
check("component('unoq') label", components.component("unoq")["label"], "Arduino UNO Q (jim)")
try:
    components.component("flux_capacitor")
    check("unknown component raises KeyError", False, True)
except KeyError:
    check("unknown component raises KeyError", True, True)
uv = components.unverified(["tt_motor", "unoq", "tt_motor", "nope"])
check("unverified: in order, once, unknown ids skipped", [u[0] for u in uv], ["tt_motor", "unoq"])
check("unverified: label and measure list", (uv[0][1], "bolt hole spacing" in uv[0][2]), ("TT gear motor", True))
check("kind_component: default driver is the Maker Drive", components.kind_component("motor_driver"), "maker_drive")
check("part_limits() is a copy", components.part_limits() is not components.part_limits(), True)
for f in ("components.py", "build_plans.py"):
    try:
        ast.parse((PYDIR / f).read_text(encoding="utf8"), feature_version=(3, 9))
        check(f"{f} is Python 3.9 syntax", True, True)
    except SyntaxError as e:
        check(f"{f} is Python 3.9 syntax", str(e), True)

check("component() returns a copy", components.component("unoq") is not components.component("unoq"), True)

# ── review fixes ─────────────────────────────────────────────────────────────
print("-- models (a named model beats the kind's default)")
for name, cid in [("L298N motor driver", "l298n"), ("MG996R servo", "mg996r"), ("MG90S", "mg90s"), ("sg90", "sg90"),
                  ("Adafruit TB6612", "tb6612_adafruit"), ("TB6612 board", "tb6612_sparkfun"), ("DRV8833", "drv8833_pololu"),
                  ("Cytron Maker Drive", "maker_drive"), ("MX1508 module", "mx1508"), ("motor driver", "maker_drive"),
                  ("servo motor", "sg90"), ("2xAA holder", "aa2_keystone_2462"), ("4xAA battery pack", "aa4_keystone_2477"),
                  ("battery holder", "aa4_keystone_2477"), ("flux capacitor", None)]:
    check(f"component_for({name!r})", components.component_for(name), cid)
_pc = components.plan_components({"have": ["L298N motor driver", "MG996R servo"], "need": [], "stl": []})
check("plan_components: L298N and MG996R, not the defaults", (_pc, "maker_drive" in _pc, "sg90" in _pc),
      (["unoq", "l298n", "mg996r"], False, False))
check("plan_components: printed parts add their hardware, but motors only from have/need",
      [c in components.plan_components({"stl": [{"name": "tt_motor_mount"}]}) for c in ("m3_bolt_30", "tt_motor")], [True, False])
# the servo comes from the part's params, not from every servo the mount fits (review, Dec 8)
_arm = {"have": ["SG90 servo"], "stl": [{"name": "sg90_mount", "params": {"servo": "sg90"}},
                                        {"name": "lego_servo_horn_adapter", "params": {"horn": "mg996r"}},
                                        {"name": "chassis_plate", "params": {}}]}
check("plan_components: servo from params.servo / params.horn, no motors from the plate",
      components.plan_components(_arm), ["unoq", "sg90", "lego_technic", "mg996r"])
check("plan_components: 'wave the arm' with an SG90 measures only what it uses",
      [m["id"] for m in __import__("build_plans").make_plan("wave the arm", ["SG90 servo"], {})["measure"]],
      ["unoq", "sg90", "jumpers", "lego_technic"])
for name, v, cid in [("9V battery", 9.0, None), ("12V battery pack", 12.0, None), ("3S LiPo", 11.1, "lipo_3s"),
                     ("18650 cell", 3.7, None), ("2S LiPo 7.4V", 7.4, "lipo_2s"), ("6 V battery pack", 6.0, "aa4_keystone_2477"),
                     ("LiPo battery", None, "lipo_2s")]:
    check(f"stated voltage picks the default only inside its range: {name!r}",
          (components.stated_volts(name), components.component_for(name)), (v, cid))
check("plan_components: junk plan -> just jim", components.plan_components(None), ["unoq"])

print("-- UNO Q header pins (UNO R3 shield grid)")
_jd, _ja = COMPS["unoq"]["connectors"]["jdigital"], COMPS["unoq"]["connectors"]["janalog"]
_at = lambda con, pin: con["pin_xy"][con["pins"].index(pin)]  # noqa: E731
check("D0 at the far right (x 63.5)", _at(_jd, "D0"), [63.5, 50.8])
check("SCL nearest the USB end (x 18.796)", _at(_jd, "SCL"), [18.796, 50.8])
check("D7-D8 gap is 4.064 (0.16 in)", round(_at(_jd, "D7")[0] - _at(_jd, "D8")[0], 3), 4.064)
check("VIN-A0 gap is 5.08 (0.2 in)", round(_at(_ja, "A0")[0] - _at(_ja, "VIN")[0], 3), 5.08)
check("A5 at x 63.5, y 2.54", _at(_ja, "A5"), [63.5, 2.54])
check("pin_xy has a primary-source citation", COMPS["unoq"]["sources"]["pin_xy"].startswith("https://docs.arduino.cc/"), True)

print("-- Maker Drive (Cytron datasheet p.3)")
check("envelope 35.56 x 43.18", COMPS["maker_drive"]["envelope"][:2], [35.56, 43.18])
check("4 holes", COMPS["maker_drive"]["holes"], [[2.54, 2.54, 3.0], [33.02, 2.54, 3.0], [2.54, 40.64, 3.0], [33.02, 40.64, 3.0]])
check("confidence high, still unverified", (COMPS["maker_drive"]["confidence"], COMPS["maker_drive"]["verified"]), ("high", False))

print("-- battery regex")
for name, kind in [("aardvark", None), ("kaa", None), ("0xaa55", None), ("4xAA", "battery"), ("AAA batteries", "battery"),
                   ("Keystone 2477 4xAA holder", "battery"), ("9V", "battery")]:
    check(f"kind({name!r})", components.match_kind(name), kind)

print("-- cache stamp")
_stamp = sync_components.stamp((ROOT / "remote" / "site" / "data" / "components.json").read_text(encoding="utf8").replace("\r\n", "\n"))
_imp = sync_components.importers()
check("stl.js, assembly.js and parts.js import components.js", set(p.name for p in _imp) >= {"assembly.js", "parts.js", "stl.js"}, True)
check("every importer carries the data's hash as ?v=",
      [p.name for p in _imp if f"./components.js?v={_stamp}\"" not in p.read_text(encoding="utf8")], [])

print("-- validator")


def _with(**changes):
    d = json.loads(json.dumps(DATA))
    for path, value in changes.items():
        obj, keys = d, path.split("__")
        for k in keys[:-1]:
            obj = obj[k]
        obj[keys[-1]] = value
    return sync_components.problems(d)


check("layouts: a good row passes", _with(layouts={"car:tt:maker_drive": {
    "plate": [12, 8], "kind": "car", "motors": "tt", "driver": "maker_drive", "battery": "aa4_keystone_2477",
    "power": "power_bank_5v3a", "why": "fits"}}), [])
check("layouts: bad plate, kind, driver and an unknown key are caught", len(_with(layouts={"x": {
    "plate": [20, 8], "kind": "boat", "driver": "nope", "colour": 1}})), 4)
check("layouts must be an object", any("layouts" in p for p in _with(layouts=[])), True)
check("layouts: deck_pitches, fit and suggest (layout_table.mjs) pass when well-formed", _with(layouts={"car_tt": {
    "plate": [14, 10], "kind": "car", "motors": "tt", "driver": "l298n", "battery": "aa4_keystone_2477", "power": None,
    "deck_pitches": None, "fit": False, "why": "no room", "suggest": "use a Maker Drive"}}), [])
check("layouts: bad deck_pitches, fit and suggest are caught", len(_with(layouts={"x": {
    "plate": [14, 10], "deck_pitches": 9, "fit": "no", "suggest": 3}})), 3)
check("defaults.fastener is checked", any("fastener" in p for p in _with(defaults__fastener="glue")), True)
check("defaults.deck_posts_pitches is checked", any("deck_posts" in p for p in _with(defaults__deck_posts_pitches=9)), True)
check("defaults.min_car_plate is checked", any("min_car_plate" in p for p in _with(defaults__min_car_plate=[12, 99])), True)
check("__proto__ keys are rejected", any("__proto__" in p for p in _with(layouts={"__proto__": {"plate": [12, 8]}})), True)
check("a pin outside its header box is caught",
      any("pin D0" in p for p in _with(components__unoq__connectors__jdigital__pin_xy=[[99, 50.8]] + _jd["pin_xy"][1:])), True)
check("a null source needs a note", any("null source" in p for p in _with(components__tt_motor__source=None)), True)
check("hole_d default must equal the Technic hole", any("hole_d.def" in p for p in _with(
    printed__chassis_plate__limits__hole_d__def=5.0)), True)
check("models must name kinds and components", len(_with(models={"boat": {"nope": "x"}})), 2)
check("no unoq.match (kinds is the one source)", "match" in COMPS["unoq"], False)
check("no home-page-only citations", [cid for cid, c in COMPS.items() if c["source"] and c["source"].rstrip("/").count("/") < 3], [])

print("-- deploy refuses a stale board copy")
sys.path.insert(0, str(ROOT / "tools"))
import tempfile  # noqa: E402
import deploy  # noqa: E402
try:
    deploy.check_components()
    check("current copies: deploy goes ahead", True, True)
except SystemExit as e:
    check("current copies: deploy goes ahead", str(e), True)
_real = sync_components.PY_OUT
with tempfile.TemporaryDirectory() as _td:
    sync_components.PY_OUT = Path(_td) / "components.json"
    sync_components.PY_OUT.write_text("{}", encoding="utf8")
    try:
        deploy.check_components()
        check("stale copy: deploy stops", "went ahead", "stopped")
    except SystemExit as e:
        check("stale copy: deploy stops with a clear message", "sync_components.py" in str(e), True)
    finally:
        sync_components.PY_OUT = _real
check("deploy checks before it stops the app or builds the tarball",
      (lambda t: t.index("check_components()\n") < t.index("app stop {REMOTE_APP} >/dev/null"))(
          (ROOT / "tools" / "deploy.py").read_text(encoding="utf8").replace("\r\n", "\n")), True)

# ── 8. schema 2: the module library (PLAN_general.md G0) ─────────────────────
print("-- G0: UNO Q pin table (datasheet ABX00162/ABX00173 p.12, 27-29)")
PINS = COMPS["unoq"]["pins"]
check("PWM pins are D3, D5, D6, D9, D10, D11 (the ~ pins, p.28)",
      sorted((p for p, v in PINS.items() if "pwm" in v["caps"]), key=lambda p: int(p[1:])), ["D3", "D5", "D6", "D9", "D10", "D11"])
check("not 5 V tolerant: exactly A0, A1, D3 (p.12 warning, p.28-29)",
      sorted(p for p, v in PINS.items() if v["v5_tolerant"] is False), ["A0", "A1", "D3"])
check("ADC on A0-A5", sorted(p for p, v in PINS.items() if "adc" in v["caps"]), ["A0", "A1", "A2", "A3", "A4", "A5"])
check("D0/D1 are reserved for serial", [bool(PINS[p].get("reserved")) for p in ("D0", "D1")], [True, True])
check("soft servo pins are D2-D13", sorted((p for p, v in PINS.items() if "soft_servo" in v["caps"]), key=lambda p: int(p[1:])),
      ["D%d" % i for i in range(2, 14)])
check("SDA/SCL are D20/D21 on I2C2; A4/A5 are a separate I2C3; Qwiic is I2C4 (Wire1)",
      [(PINS[p].get("alias"), PINS[p]["bus"]) for p in ("SDA", "SCL", "A4", "A5")] + [(PINS["QWIIC"]["bus"], PINS["QWIIC"]["wire"])],
      [("D20", "i2c2"), ("D21", "i2c2"), ("D18", "i2c3"), ("D19", "i2c3"), ("i2c4", "Wire1")])
check("pin table cites the datasheet pin-map pages",
      [COMPS["unoq"]["sources"][k].rsplit("=", 1)[1] for k in ("pin_table", "pin_table_analog", "qwiic", "pinout")], ["28", "29", "27", "12"])
check("rails: USB-C 5 V 3 A cited (p.10); unsourced numbers say so", (
    components.rails()["usb_c"]["i_max"], components.rails()["usb_c"]["source"].endswith("page=10"),
    components.rails()["v5_sys_spare"]["source"], bool(components.rails()["v5_sys_spare"]["note"])), (3.0, True, None, True))

print("-- G0: pin_prefs reproduce build_plans.DRIVER_PINS and the D9 servo")
_DRV = {"L298N": "l298n", "L293D": "l293d", "TB6612": "tb6612_sparkfun", "DRV8833": "drv8833_pololu",
        "Maker Drive": "maker_drive", "MX1508": "mx1508"}
check("every DRIVER_PINS driver has a component", sorted(_DRV), sorted(bp.DRIVER_PINS))
_prefs = components.pin_prefs()
for name, cid in _DRV.items():
    sigs = COMPS[cid]["needs"]["signals"]
    pools = {"pwm": list(_prefs["pwm"]), "gpio": list(_prefs["gpio"])}
    got = {}
    for cap in ("pwm", "gpio"):          # most constrained first (G1.7), module then signal order
        for sg in sigs:
            if sg["cap"] == cap:
                got[sg["name"]] = int(pools[cap].pop(0)[1:])
    want = {}
    for ch in ("A", "B"):
        spec = bp.DRIVER_PINS[name][ch]
        want.update({spec[k]: spec[k + 1] for k in range(0, len(spec), 2)})
    check(f"{name}: the allocation order gives today's pins", got, want)
    check(f"{name}: two-input style matches TWO_INPUT", COMPS[cid]["needs"]["style"] == "two_input", name in bp.TWO_INPUT)
check("first software servo goes to D9", _prefs["soft_servo"][0], "D9")
check("5 V inputs (HC-SR04 echo) never go to A0, A1 or D3", set(_prefs["v5_in"]) & {"A0", "A1", "D3"}, set())
check("5 V inputs start at D12/D13, so an echo doesn't take a driver pin", _prefs["v5_in"][:2], ["D12", "D13"])
check("v5_tolerant is for digital input only: analog mode stays under VDD + 0.3 V (p.21 cited)",
      ("digital input mode only" in COMPS["unoq"]["pins_format"], COMPS["unoq"]["sources"]["analog_mode"].endswith("page=21")), (True, True))

print("-- G0: validator")
check("schema-2 checks pass", sync_components.schema2_problems(DATA), [])


def _mut(fn):
    d = json.loads(json.dumps(DATA))
    fn(d)
    return sync_components.problems(d)


def _has(probs, text):
    return any(text in p for p in probs)


check("catches a slot default of the wrong kind", _has(_mut(lambda d: d["modules"]["drive_diff2"]["slots"]["driver"].update(default="tt_motor")), "drive_diff2.slots.driver"), True)
check("catches an unknown driver id", _has(_mut(lambda d: d["modules"]["pump"].update(driver="sprinkler")), "isn't in drivers"), True)
check("catches a mount part that is neither printed nor planned", _has(_mut(lambda d: d["modules"]["pump"]["mount_parts"].append(["teapot", 1])), "mount part"), True)
check("catches a capability without modules", _has(_mut(lambda d: d["capabilities"]["sort"].update(modules=[])), "capabilities.sort"), True)
check("catches lookbehind in a refusal regex", _has(_mut(lambda d: d["refusals"][0].update(re="(?<=a)b")), "refusals.harm"), True)
check("catches an inline flag in a capability regex", _has(_mut(lambda d: d["capabilities"]["arm"].update(re="(?i)arm")), "capabilities.arm"), True)
check("catches a repeated refusal code", _has(_mut(lambda d: d["refusals"].append(dict(d["refusals"][0]))), "repeated"), True)
check("catches an empty closest", _has(_mut(lambda d: d["refusals"][1].update(closest=" ")), "closest"), True)
check("catches a pin_prefs pin without that capability", _has(_mut(lambda d: d["components"]["unoq"]["pin_prefs"]["pwm"].append("D7")), "pin_prefs.pwm"), True)
check("catches a pin that isn't on a header", _has(_mut(lambda d: d["components"]["unoq"]["pins"].update(D99={"caps": ["gpio"], "v5_tolerant": True})), "D99"), True)
check("catches a module-usable component without needs", _has(_mut(lambda d: d["components"]["hc_sr04"].pop("needs")), "hc_sr04: a module can use it"), True)
check("catches an uncited number", _has(_mut(lambda d: d["components"]["gy521"].update(estimates=[])), "gy521: needs needs"), True)
check("catches an archetype with an unknown capability", _has(_mut(lambda d: d["archetypes"]["line_follower"]["caps"].append("teleport")), "archetypes.line_follower"), True)
check("catches an archetype without jim", _has(_mut(lambda d: d["archetypes"]["car_tt"]["modules"].remove("core_unoq")), "archetypes.car_tt"), True)
check("catches a base plate bigger than the bed", _has(_mut(lambda d: d["defaults"].update(bed_mm=[120, 120])), "bed"), True)
check("catches a car plate other than 14 x 10", _has(_mut(lambda d: d["plate_policy"]["car"].update(max=[12, 10])), "car_plate"), True)
check("catches a step key without text", _has(_mut(lambda d: d["modules"]["caster"]["steps"].append("polish")), "polish"), True)
check("catches an unknown step placeholder", _has(_mut(lambda d: d["step_text"].update(caster="Bolt {thing}.")), "placeholders"), True)
check("catches a servo-board rule out of step with defaults.soft_servos", _has(_mut(lambda d: d["defaults"].update(soft_servos=3)), "soft_servos"), True)
check("catches an archetype param outside the module's range (line_array.n = 99)",
      _has(_mut(lambda d: d["archetypes"]["line_follower"]["params"].update({"line_array.n": 99})), "outside"), True)
check("catches an archetype param the module doesn't have (servo_joint.qty)",
      _has(_mut(lambda d: d["archetypes"]["color_sorter"].update(params={"servo_joint.qty": 2})), "isn't a param"), True)
check("catches instances over max_per_robot", _has(_mut(lambda d: d["archetypes"]["color_sorter"]["instances"].update(servo_joint=9)), "instances"), True)
check("catches \\Z (Python-only anchor)", _has(_mut(lambda d: d["capabilities"]["arm"].update(re="arm\\Z")), "capabilities.arm"), True)
check("doesn't crash on caps: null", _has(_mut(lambda d: d["archetypes"]["car_tt"].update(caps=None)), "archetypes.car_tt"), True)
check("catches a scale unit the regex can't capture", _has(_mut(lambda d: d["numbers"]["payload_g"]["scale"].update(tonne=1e6)), "tonne"), True)
check("catches an unknown capabilities.numbers id", _has(_mut(lambda d: d["capabilities"]["arm"].update(numbers=["weight_kg"])), "weight_kg"), True)
check("catches a modules list on a capability (provides is the one source)",
      _has(_mut(lambda d: d["capabilities"]["sort"].update(modules=["servo_joint"])), "one source"), True)
check("catches a capability no module provides", _has(_mut(lambda d: d["modules"]["servo_joint"]["provides"].remove("sort")), "capabilities.sort"), True)
check("catches generic: true on a part with a primary source", _has(_mut(lambda d: d["components"]["sg90"].update(generic=True)), "generic"), True)
check("catches a template exception without its warning", _has(_mut(lambda d: [r.update(**{"except": dict(r["except"], warn="")})
      for r in d["rules"] if r["id"] == "no_servo_on_5vsys"]), "template-only"), True)
check("catches a bad object table item", _has(_mut(lambda d: d["numbers"]["objects"]["items"].append(["(?<=x)y", 5])), "objects"), True)
check("catches a planned part that is already printed", _has(_mut(lambda d: d["printed_planned"].update(deck_post={"label": "x", "for": ["lego_technic"]})), "already in printed"), True)

print("-- G0: decisions (William, Dec 9) and plate policy")
_d = DATA["defaults"]
check("bed >= 220 x 220, cars 14 x 10, non-car bases up to 16 x 12", (_d["bed_mm"], _d["car_plate"], _d["max_base_plate"],
      DATA["plate_policy"]["car"]["max"], DATA["plate_policy"]["base"]["max"]), ([220, 220], [14, 10], [16, 12], [14, 10], [16, 12]))
check("16 x 12 holes = 128 x 96 mm fits the bed", [n * 8 for n in DATA["plate_policy"]["base"]["max"]], [128, 96])
check("2 software servos, PCA9685 above that, Bridge runtime, prefer owned parts, servos hold on /stop",
      (_d["soft_servos"], _d["servo_board"], _d["runtime"], _d["parts_policy"], _d["stop_servos"], _d["llm_fallback"]),
      (2, "pca9685", "bridge", "prefer_owned", "hold", False))
check("chassis_plate limits unchanged (cars only; base_plate is planned)", (DATA["printed"]["chassis_plate"]["limits"]["nx"]["max"],
      DATA["printed"]["chassis_plate"]["limits"]["ny"]["max"], "base_plate" in DATA["printed_planned"]), (14, 10, True))
import re as _re  # noqa: E402
for _g in ("make it with only my parts", "using only the parts i have", "with just my parts"):
    check(f"owned-only trigger: {_g!r}", bool(_re.search(_d["owned_only_re"], _g)), True)
check("'a car with my parts' is not owned-only", bool(_re.search(_d["owned_only_re"], "a car with my parts")), False)

print("-- G0: vocabulary shared with the G7 benchmark")
check("wave 1 and 2 archetypes", sorted(a for a in DATA["archetypes"] if DATA["archetypes"][a].get("wave") in (1, 2)),
      sorted(["line_follower", "obstacle_avoider", "pan_tilt_turret", "plant_waterer", "arm_gripper", "color_sorter", "pen_plotter", "walker_4leg"]))
check("capability ids", sorted(DATA["capabilities"]), sorted(["move.wheels", "move.legs", "sense.line", "sense.distance", "sense.color",
      "sense.soil", "sense.tilt", "sense.camera", "aim.pan_tilt", "arm", "grab", "water.pump", "draw.pen", "sort", "actuate.servo", "actuate.motor"]))
_codes = [r["code"] for r in DATA["refusals"]] + list(DATA["numeric_refusals"])
check("refusal codes", sorted(set(_codes)), sorted(["flight", "ride_on", "humanoid", "harm", "mains", "underwater", "physics", "payload",
      "too_big", "speed", "balancer", "missing_parts", "too_many_signals", "power", "i2c_clash"]))

print("-- G0: goal cases (tests/goal_cases.json)")
GC = json.loads((ROOT / "tests" / "goal_cases.json").read_text(encoding="utf8"))["cases"]
_base = [c for c in GC if not c.get("trap")]
check("150 base goals (100 realistic, 50 unrealistic) plus 40+ review traps, each under 80 characters",
      (len(_base), sum(c["realistic"] for c in _base), len(GC) - len(_base) >= 40, max(len(c["goal"]) for c in GC) <= 80), (150, 100, True, True))
_py = sync_components.goal_matches([c["goal"] for c in GC], DATA)
check("stored Python hits are current (else: python tools/sync_components.py --goal-cases)",
      [c["goal"] for c, m in zip(GC, _py) if c["py"] != m], [])
check("every goal's first refusal hit is the expected code (no realistic goal refused)",
      [(c["goal"], next(iter(m["refusals"]), None)) for c, m in zip(GC, _py) if next(iter(m["refusals"]), None) != c["refusal"]], [])
_want = {"a roomba that avoids furniture": "sense.distance", "a robot that doesn't hit furniture": "sense.distance",
         "a head that turns to look left and right": "aim.pan_tilt", "a pan tilt mount for my phone": "sense.camera",
         "a robot that holds my phone": "sense.camera", "a car with an arm on top": "arm", "an arm on a car": "arm",
         "a robot on TT wheels": "move.wheels"}
check("composer gaps (G1-a, Dec 9): each phrase hits its capability",
      [g for g in _want if _want[g] not in sync_components.goal_matches([g], DATA)[0]["caps"]], [])
check("components.refuse agrees", [c["goal"] for c in GC if (components.refuse(c["goal"]) or {}).get("code") != c["refusal"]], [])
check("every realistic goal except the template ones (turn, run a motor) hits a capability",
      [c["goal"] for c, m in zip(GC[:100], _py) if not m["caps"]], ["turn right", "how do I build a robot that turns"])
check("the three-way IMU/servo/turret words don't collide: 'a pan tilt turret' isn't sense.tilt",
      sorted(sync_components.goal_matches(["a pan tilt turret"], DATA)[0]["caps"]), ["aim.pan_tilt"])

print("-- G0: loaders")
check("capabilities(): modules come from modules.*.provides", (components.capabilities()["sort"]["modules"],
      components.capabilities()["actuate.motor"]["modules"]), (["servo_joint"], ["drive_diff2", "drive_lego"]))
check("every archetype's caps are provided by one of its modules",
      [(a, c) for a, ad in components.archetypes().items() for c in ad["caps"]
       if not set(components.capabilities()[c]["modules"]) & set(ad["modules"])], [])
for _g, _w in (("an arm that lifts a can of soda", 370), ("an arm that lifts a chair", 5000), ("pick up a LEGO brick", 2.3),
               ("lift a brick", 2300), ("grab a ping pong ball", 2.7), ("a robot car", None)):
    check(f"object_grams({_g!r})", components.object_grams(_g), _w)
check("named-object masses are honest estimates", (DATA["numbers"]["objects"]["source"], bool(DATA["numbers"]["objects"]["estimate_note"])), (None, True))
check("arm and grab read payloads from numbers and named objects", [sorted(components.capabilities()[c]["numbers"]) for c in ("arm", "grab")],
      [["objects", "payload_g", "reach_mm"], ["objects", "payload_g"]])
check("defaults.plate_pitch_mm is the Technic pitch (8)", (DATA["defaults"]["plate_pitch_mm"], COMPS["lego_technic"]["pitch"]), (8, 8.0))
check("validator catches a plate pitch that isn't the Technic pitch", any("plate_pitch_mm" in p for p in _mut(lambda d: d["defaults"].update(plate_pitch_mm=7.9))), True)
check("kinds: TT wheels are wheels, TT motors are motors", [components.match_kind(t) for t in ("TT wheels", "2 TT motors", "TT tire")], ["wheel", "dc_motor", "wheel"])
check("kinds: every G0 part has a kind row that reaches it", sorted(c for c in ("pca9685", "tcrt5000_module", "tcrt5000_bar5", "tcs34725", "soil_capacitive_v12",
      "pump_5v_mini", "mosfet_logic_module", "relay_1ch_3v3", "bec_5v_3a", "bec_5v_5a", "bench_psu_5v", "bench_psu_5v_5a", "usb_wall_5v3a", "pen_holder", "rcwl1601")
      if c not in [r[3] for r in DATA["kinds"] + DATA["kinds_extra"]] and not any(c in t for t in DATA["models"].values())), [])
print("-- G0: feasibility inputs for G1-b (Dec 9)")
check("packs say how much current they give (estimates)", {c: (COMPS[c]["i_max"], "i_max" in COMPS[c]["estimates"]) for c in
      ("aa4_keystone_2477", "aa2_keystone_2462", "lipo_2s", "lipo_3s", "power_bank_5v3a")},
      {"aa4_keystone_2477": (2.0, True), "aa2_keystone_2462": (2.0, True), "lipo_2s": (20.0, True), "lipo_3s": (30.0, True), "power_bank_5v3a": (3.0, True)})
check("packs give a continuous i_max and a stall-burst i_peak (4 x AA: 2 A / 4 A, so two 1.5 A TT stalls fit the burst)",
      (COMPS["aa4_keystone_2477"]["i_max"], COMPS["aa4_keystone_2477"]["i_peak"], COMPS["power_bank_5v3a"]["i_peak"]), (2.0, 4.0, 3.0))
check("arm links have a mass (default 15 g)", DATA["modules"]["arm_ndof"]["params"]["link_g"]["def"], 15)
check("every printed and planned part has a mass", [k for k, p in list(DATA["printed"].items()) + list(DATA["printed_planned"].items())
      if not (p.get("mass_g") or 0) > 0], [])
check("chassis_plate mass: 14.03 cm3 x 1.24 g/cm3", (DATA["printed"]["chassis_plate"]["mass_g"], round(14.029 * 1.24, 1)), (17.4, 17.4))
check("IMU takes 0x68; 0x69 is only an alternate", (COMPS["gy521"]["needs"]["i2c_addr"], COMPS["gy521"]["needs"]["i2c_alt"]), ([104], [105]))
check("walker: 3S pack into the 5 A BEC (2S sags under its 7 V minimum)",
      (DATA["archetypes"]["walker_4leg"]["slots"]["servo_power.pack"], COMPS["lipo_3s"]["power"]["v"][0] >= COMPS["bec_5v_5a"]["needs"]["supply"]["v"][0],
       COMPS["lipo_2s"]["power"]["v"][0] >= COMPS["bec_5v_5a"]["needs"]["supply"]["v"][0]), ("lipo_3s", True, False))
check("validator catches a BEC on a pack that sags under its input minimum", any("BEC needs a pack" in p for p in _mut(
      lambda d: d["archetypes"]["walker_4leg"]["slots"].update({"servo_power.pack": "lipo_2s"}))), True)
check("validator catches an address that is both taken and alternate", any("i2c_alt" in p for p in _mut(
      lambda d: d["components"]["gy521"]["needs"].update(i2c_alt=[104]))), True)
check("arm: two 50 mm links past the shoulder, and the assumption says 10 cm",
      (DATA["archetypes"]["arm_gripper"]["params"]["arm_ndof.link_mm"], any("10 cm" in t for t in DATA["archetypes"]["arm_gripper"]["assumptions"])), (50, True))
print("-- G0: composer review data (Dec 9)")
_pp = DATA["plate_policy"]
check("robot sizes: a car is about 15 cm built; requests up to 40 cm build at that size", (_pp["car"]["robot_mm"][0], _pp["car"]["max_request_mm"]), (150, 400))
check("animals aren't payloads; a DSLR is", (components.object_grams("lift my cat"), components.object_grams("lift my dog"), components.object_grams("a DSLR")), (None, None, 800))
check("legs, pan-tilt and LEGO drive carry torque data", (sorted(DATA["modules"]["leg_2dof"]["params"]), DATA["modules"]["leg_2dof"]["stance_legs"],
      sorted(DATA["modules"]["pan_tilt"]["params"]), DATA["modules"]["drive_lego"]["params"]["wheel_mm"]["def"], "mech" in COMPS["lego_motor"]["estimates"]),
      (["femur_mm", "payload_g", "tibia_mm"], 3, ["offset_mm", "payload_g"], 56, True))
check("A4/A5 share the I2C3 bus", [PINS[p]["shares"] for p in ("A4", "A5")], ["i2c3", "i2c3"])
_pb = COMPS["power_bank_5v3a"]
check("power bank: 5000 mAh at 3.7 V, 85 % efficient -> about 3145 mAh at 5 V", round(_pb["capacity_mah"] * _pb["capacity_v"] / 5 * _pb["efficiency"]), 3145)
import re as _re3  # noqa: E402
_N = DATA["numbers"]
for _g, _k, _want in (("a robot arm with 5 joints", "joints", ("5", None)), ("a two joint arm", "joints", ("two", None)),
                      ("a car that goes 5 meters per second", "speed_mps", ("5", "meters per second")),
                      ("a car with two ultrasonic sensors", "quantity", ("two", "ultrasonic")), ("an arm with 3 servos", "quantity", ("3", "servo")),
                      ("a car that doesn't avoid walls", "negation", ("avoid walls",)), ("a turret with no camera", "negation", ("camera",))):
    _m = _re3.search(_N[_k]["re"], _g.lower())
    check(f"numbers.{_k} on {_g!r}", _m.groups() if _m else None, _want)
check("generic parts without a primary source", sorted(c for c in ("pump_5v_mini", "bec_5v_3a", "bec_5v_5a", "bench_psu_5v", "bench_psu_5v_5a")
      if COMPS[c].get("generic") and COMPS[c]["source"] is None and COMPS[c]["source_note"]), ["bec_5v_3a", "bec_5v_5a", "bench_psu_5v", "bench_psu_5v_5a", "pump_5v_mini"])
print("-- G0: follow-up phrases (Dec 9)")
check("climbing gets its own honest reason under the physics code", (components.refuse("a robot that climbs stairs")["code"],
      "TT motors" in components.refuse("a robot that climbs stairs")["reason"], "laws of physics" in components.refuse("a perpetual motion machine")["reason"]), ("physics", True, True))
_GC = {c["goal"]: c["py"]["caps"] for c in GC}
check("robot dogs walk; a ball for my dog doesn't", ("move.legs" in _GC["a robot dog"], "move.legs" in _GC["build me a robotic puppy"],
      "move.legs" in _GC["a robot that rolls a ball to my dog"]), (True, True, False))
check("tilt phrasings reach sense.tilt; pan-tilt heads and tilting lamps don't", ["sense.tilt" in _GC[g] for g in (
      "a robot that knows which way is up", "show me how much the robot tilts", "a digital level", "a webcam mount that can pan and tilt",
      "a robot lamp that tilts toward me")], [True, True, True, False, False])
_jm = _re3.search(DATA["numbers"]["joints"]["re"], "an arm with 4 servos")
check("'an arm with 4 servos' is an arm with a 4 joint/servo count", ("arm" in _GC["an arm with 4 servos"], _jm.group(1) or _jm.group(2)), (True, "4"))
check("PCA9685 at 0x40, All Call 0x70", COMPS["pca9685"]["needs"]["i2c_addr"], [64, 112])
check("MG996R travels about 120 degrees, SG90 180", (COMPS["mg996r"]["mech"]["travel_deg"], COMPS["sg90"]["mech"]["travel_deg"]), (120, 180))
check("generic (no primary source) parts are flagged",
      sorted(c for c, v in COMPS.items() if v.get("generic")) == sorted(c for c, v in COMPS.items() if v.get("generic") is not None) and COMPS["pump_5v_mini"]["generic"], True)
check("DRV8833 numbers cite Pololu 2130", (COMPS["drv8833_pololu"]["source"], sorted(COMPS["drv8833_pololu"]["from_source"])),
      ("https://www.pololu.com/product/2130", ["i_channel", "needs"]))
check("module('line_array') default sensor", components.module("line_array")["slots"]["sensor"]["default"], "tcrt5000_module")
try:
    components.module("jetpack")
    check("unknown module raises KeyError", False, True)
except KeyError:
    check("unknown module raises KeyError", True, True)
check("module() and modules() are copies", (components.module("pump") is not components.module("pump"),
      components.modules() is not components.modules()), (True, True))
_caps = components.capabilities()
check("capabilities(): compiled regex, modules, implies, numbers",
      (bool(_caps["sense.line"]["re"].search("follow the line")), _caps["sense.line"]["implies"], sorted(_caps["arm"]["numbers"])),
      (True, ["move.wheels"], ["objects", "payload_g", "reach_mm"]))
check("refusals(): (code, re, reason, closest) in order", [r[0] for r in components.refusals()][:2], ["harm", "flight"])
check("refuse('A DRONE') is case-blind", components.refuse("A DRONE")["code"], "flight")
check("refuse('a robot car') is None", components.refuse("a robot car"), None)
check("numeric_refusal('payload') has reason and closest", sorted(components.numeric_refusal("payload")), ["closest", "reason"])
check("step_text fills known placeholders and keeps unknown ones",
      (components.step_text("line_bar", n=3).startswith("Print the sensor bar, clip in 3"), "{pin}" in components.step_text("wire_sensor", label="x")),
      (True, True))
check("pin_table()/pin_prefs()/rails() are copies", (components.pin_table() is not components.pin_table(),
      components.pin_prefs() is not components.pin_prefs()), (True, True))
check("rules() has the plan's rules", {r["id"] for r in components.rules()} >= {"one_locomotion", "gripper_on_arm", "heavy_low",
      "no_servo_on_5vsys", "servo_board"}, True)
check("printed_planned holds the G4 parts", {"ir_sensor_bar", "sensor_mast", "pan_base", "tilt_yoke", "arm_link", "gripper"} <= set(components.printed_planned()), True)

print("-- G0: size budget")
# components.js before G0 (git 3a310b8) was 39877 bytes; the phone loads it synchronously
_sz = lambda f: len((ROOT / "remote" / "site" / f).read_bytes().replace(b"\r\n", b"\n"))  # noqa: E731
check("startup components.js at most 45 KB over the pre-G0 39877 bytes; both halves at most 75 KB over",
      (_sz("components.js") - 39877 <= 45 * 1024, _sz("components.js") + _sz("components_more.js") - 39877 <= 75 * 1024), (True, True))
_st, _mo = sync_components.split(DATA)
check("split / merge round-trips the data", sync_components.merge(_st, _mo), DATA)
check("the module library, regexes and citations wait for the lazy half",
      (sorted(set(_mo["sections"]) & {"modules", "capabilities", "refusals", "step_text"}), "sources" in _st["components"]["unoq"], "layouts" in _st),
      (["capabilities", "modules", "refusals", "step_text"], False, True))

print("all passed" if not FAILS else f"{FAILS} FAILED")
sys.exit(1 if FAILS else 0)

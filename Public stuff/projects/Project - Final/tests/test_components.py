"""Checks for components.json and its Python loader (no board, no hardware).

    my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_components.py"

1. the file parses and every component has the required fields, with positive envelopes
2. tools/sync_components.py --check passes (both generated copies are current)
3. every kinds regex compiles and gives the expected first match over 80 part names
   (tests/components_kind_cases.json; tests/test_components.mjs checks the same in JS)
4. every kind the planner can put in have/need maps to a component, and every printed
   part lists at least one component in "for"
5. every component has a printed mount or a written reason it is loose
6. holes lie inside the envelope; connector boxes overlap or touch it
7. build_plans.PART_LIMITS equals components.part_limits() and the JSON's "printed"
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
check("schema 1, mm", (DATA["schema"], DATA["units"]), (1, "mm"))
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
check("80 part names", len(CASES), 80)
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

print("all passed" if not FAILS else f"{FAILS} FAILED")
sys.exit(1 if FAILS else 0)

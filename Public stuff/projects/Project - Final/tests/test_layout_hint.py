"""The board's layout hint (writeup/PLAN_general.md G2.2, G2.5): unoq_app/python/layout_hint.py
and its hook in build_plans._composed (grow the plate, then an upper deck, then refuse too_big).

    my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_layout_hint.py"

The phone side (remote/site/layout.js) is checked by tests/test_layout_general.mjs, which also
holds the Python/JS parity rule: where estimate() says "fits", the packer places every module in
at least 97 % of the composed fixture plans.
"""

import ast
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "unoq_app" / "python"))

import build_plans as bp  # noqa: E402
import components  # noqa: E402
import layout_hint  # noqa: E402
import plan_v2  # noqa: E402

FAILS = 0


def check(name, got, want):
    global FAILS
    ok = got == want
    FAILS += not ok
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else "\n     got  %r\n     want %r" % (got, want)))


def plan(goal, parts=()):
    return bp.make_plan(goal, list(parts), {})


# ── table rows: the same rule as layout.js tableRow ──────────────────────────────────
check("table_row: an arch key uses the template car's row",
      layout_hint.table_row("arch:line_follower:maker_drive:aa4_keystone_2477")[0], "car_tt_maker_drive_aa4_keystone_2477")
check("table_row: a template key is itself", layout_hint.table_row("car_tt_l298n")[0], "car_tt_l298n")
key, row = layout_hint.table_row("arch:obstacle_avoider:tb6612_adafruit:aa4_keystone_2477")
check("table_row: a driver with no row borrows the first fitting row whose driver covers it",
      bool(row) and row["fit"] and layout_hint.covers(row["driver"], "tb6612_adafruit") and row["battery"] == "aa4_keystone_2477", True)
check("table_row: no key, an unknown key, a non-car arch key -> none",
      [layout_hint.table_row(k)[0] for k in (None, "", "nope", "arch:arm_gripper")], [None, None, None, None])
check("covers: a Maker Drive covers a TB6612 breakout, not the reverse",
      (layout_hint.covers("maker_drive", "tb6612_sparkfun"), layout_hint.covers("tb6612_sparkfun", "maker_drive")), (True, False))

# ── wave 1 archetypes fit at their plates; the plan carries the hint ─────────────────
WAVE1 = {"a robot that follows a line": "line_follower", "a robot car that avoids walls": "obstacle_avoider",
         "a pan tilt turret": "pan_tilt_turret", "a robot arm with a gripper": "arm_gripper",
         "a robot that waters my plants": "plant_waterer"}
for goal, arch in WAVE1.items():
    p = plan(goal)
    lay = p.get("layout") or {}
    check("%s: composed as %s" % (goal, arch), (p["route"], (p.get("design") or {}).get("archetype")), ("compose", arch))
    check("%s: fits, with its numbers and reason" % goal,
          (lay.get("fits"), isinstance(lay.get("need"), int), bool(lay.get("why")), isinstance(lay.get("ports"), dict)), (True, True, True, True))
    check("%s: a size check in plan.checks, ok" % goal,
          [c.get("ok") for c in p["checks"] if c.get("id") == "size"], [True])
    check("%s: every module's port in layout.ports" % goal,
          all(lay["ports"].get(m["id"]) == m["port"] for m in p["modules"] if m.get("port")), True)

lf = plan("a robot that follows a line")
check("line follower: plate 14 x 10 and the template car's layouts row", (lf["layout"]["plate"], lf["layout"]["table"]),
      ([14, 10], "car_tt_maker_drive_aa4_keystone_2477"))
check("line follower: the drive's boards are covered by the row, nothing else needs plate area", lf["layout"]["need"], 0)

# ── the plate and key are layout_fallback's (estimate never changes the plate) ───────
for goal in ("a robot that draws", "a pan tilt turret", "a robot that walks on legs"):
    p = plan(goal)
    if p["route"] == "compose":
        check("%s: estimate keeps plate/decks/key of the plan" % goal,
              all(k in p["layout"] for k in ("plate", "decks", "key", "placements", "fits")), True)

# ── too much for the plate: grow it (bases to 16 x 12), then refuse too_big ──────────
drawer = plan("a robot that draws")
check("a pen plotter's two steppers and drivers don't fit 14 x 8: the plate grows to 16 x 12",
      (drawer["layout"]["plate"], any(r.get("rule") == "size" and "16 x 12" in r.get("did", "") for r in drawer["repairs"])),
      ([16, 12], True))
check("... and then fits", drawer["layout"]["fits"], True)
big = plan("a robot that runs a motor and draws")
if big["route"] == "refuse":
    ref = big["refusal"]
    check("a car that also carries an XY plotter: refused too_big by the size rule, with the numbers",
          (ref["code"], ref.get("rule"), sorted(ref["numbers"])), ("too_big", "size", ["have_mm2", "need_mm2", "nx", "ny"]))
    check("... and its reason says the plate is full", "plate" in ref["reason"] and bool(ref["closest"]), True)
    check("... and the refusal plan passes plan_v2.verify", plan_v2.verify(big), [])
else:
    check("a car that also carries an XY plotter: fits after the size repairs", big["layout"]["fits"], True)

# ── an upper deck over jim (decision 6) counts where its posts find holes around the tray ──
check("upper deck region: a 16 x 12 base and a 14 x 10 car plate have room for posts around jim",
      (layout_hint._upper_region(16, 12) > 0, layout_hint._upper_region(14, 10) > 0), (True, True))
check("upper deck region: the window's cells are taken off", layout_hint._upper_region(16, 12) < 14 * 10 * 64, True)
check("upper deck region: a car whose layouts deck sits against the plate edge has none",
      layout_hint._upper_region(14, 10, [4, 3, 2, 8, 6, 5, 3, 16]), 0.0)
check("upper deck region: none on a plate no bigger than jim's tray", layout_hint._upper_region(9, 7), 0.0)

# ── template plans are unchanged: no hint, no size check ─────────────────────────────
car = plan("build a robot car", ["2 TT motors", "L298N motor driver", "4xAA battery pack"])
check("template car: route template, layout from upgrade (no fit verdict added)", (car["route"], "fits" in (car["layout"] or {})),
      ("template", False))

# ── determinism, speed, syntax ───────────────────────────────────────────────────────
import time  # noqa: E402
t = time.time()
for _ in range(20):
    plan("a robot that follows a line")
check("make_plan with the estimate stays fast (20 line followers < 3 s)", time.time() - t < 3.0, True)
check("deterministic", plan("a robot arm with a gripper")["layout"], plan("a robot arm with a gripper")["layout"])
try:
    for f in ("unoq_app/python/layout_hint.py", "tests/test_layout_hint.py"):
        ast.parse((ROOT / f).read_text(encoding="utf8"), feature_version=(3, 9))
    check("layout_hint.py and this test are Python 3.9 syntax", True, True)
except SyntaxError as e:
    check("Python 3.9 syntax", str(e), True)

print("all passed" if not FAILS else "%d failure(s)" % FAILS)
sys.exit(1 if FAILS else 0)

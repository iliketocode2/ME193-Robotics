"""Property tests for make_plan's plan v2 output (PLAN_general.md G1.9).

    my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_composer_props.py"

A seeded random.Random(193) draws 600 (goal x inventory x hardware x tweak) cases from the 150 goal
cases, the archetype demo goals, random capability combinations and random part lists, and every
plan (refusals and help plans included) must pass plan_v2.verify(), the G1.8 invariants:
jim present with exactly one power input, VIN never from a pack under 7.0 V, rail currents within
limits, no heavy load on jim's 5 V, no driver 5 V output to jim, no pin booked twice and every
signal on a capable pin, every module on a port (or off_robot with a reason), refusals with a code,
reason and closest. Also: every unrealistic goal case is refused with a reason, and every archetype
builds (no refusal) from an owned-only inventory that holds all its parts. The same generator feeds
tools/export_composed.py, so the JS parity tests see these plans.
"""

import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "unoq_app" / "python"))
sys.path.insert(0, str(ROOT / "tools"))

import build_plans as bp  # noqa: E402
import components  # noqa: E402
import export_composed as ex  # noqa: E402
import plan_v2  # noqa: E402

FAILS = 0


def check(name, got, want):
    global FAILS
    ok = got == want
    FAILS += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name}")
    if not ok:
        print(f"     got:  {got}\n     want: {want}")


t0 = time.perf_counter()
cases = ex.seeded_cases(600)
bad, routes, crashed = [], {}, []
for c in cases:
    try:
        plan = bp.make_plan(c["goal"], list(c["inventory"]), dict(c["hardware"]), c["tweak"])
    except Exception as exc:                     # a crash is a failed property too
        crashed.append((c["goal"], c["inventory"], repr(exc)))
        continue
    routes[plan.get("route")] = routes.get(plan.get("route"), 0) + 1
    probs = plan_v2.verify(plan)
    if probs:
        bad.append((c["goal"], c["inventory"], probs[:3]))
    json.dumps(plan)
elapsed = time.perf_counter() - t0
print(f"     {len(cases)} cases in {elapsed:.1f} s; routes {dict(sorted(routes.items(), key=str))}")
check("600 seeded cases", len(cases), 600)
check("no crash", crashed[:3], [])
check("every plan passes the G1.8 invariants", bad[:5], [])
check("every route appears (template, compose, refuse, unclear)", sorted(k for k in routes if k), sorted(plan_v2.ROUTES))
check(f"under 60 s ({elapsed:.1f} s)", elapsed < 60, True)

print("-- unrealistic goal cases are refused with a reason")
GC = json.loads((ROOT / "tests" / "goal_cases.json").read_text(encoding="utf-8"))["cases"]
missed = []
for c in GC:
    if c.get("realistic") is False and not c.get("trap"):
        p = bp.make_plan(c["goal"], [], {})
        r = p.get("refusal") or {}
        if not (r.get("code") and r.get("reason") and r.get("closest")):
            missed.append((c["goal"], p.get("route")))
check("every unrealistic goal case refused with code, reason and closest", missed, [])

print("-- every archetype builds from an owned-only inventory with all its parts")
for aid, a in components.archetypes().items():
    if not a.get("wave"):
        continue
    full = bp.make_plan(a["demo_goal"], [], {})
    names = ex.part_names(full)
    p = bp.make_plan(a["demo_goal"] + " with only my parts", names, {})
    check(f"owned-only {aid}: designs, nothing to buy",
          (p.get("route"), (p.get("refusal") or {}).get("code"), [m["type"] for m in p["modules"] if not m["owned"]]),
          ("compose", None, []))


if __name__ == "__main__":
    print(f"\n{'all passed' if FAILS == 0 else f'{FAILS} FAILED'}")
    sys.exit(1 if FAILS else 0)

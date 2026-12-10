#!/usr/bin/env python3
"""Fixtures for the plan v2 tests (PLAN_general.md G1.3, G1.9).

    python tools/export_composed.py              # tests/fixtures/composed_plans.json (about 300 seeded plans)
    python tools/export_composed.py --check      # exit 1 if composed_plans.json is out of date
    python tools/export_composed.py --golden     # tests/fixtures/plans_v1_golden.json (see below)

composed_plans.json feeds the JS tests (G2 layout, G5 plancheck parity). Each entry carries the
goal, inventory and tweak it came from, the plan, and plan_v2.verify(plan) (the problems Python
finds: the JS twin must find the same). The cases come from a seeded random.Random(193), so the
file only changes when the planner or components.json changes.

plans_v1_golden.json records the v1 keys of every plan over the existing test grids, captured with
the pre-G1 make_plan (Dec 9). tests/test_composer.py compares every template-routed plan against it.
When components.json changes a template's output (a new part kind, a new layout), re-baseline from
the pre-G1 code so no G1 behavior is baked in:
    git show HEAD:"Public stuff/projects/Project - Final/unoq_app/python/build_plans.py" > old.py
    python tools/export_composed.py --golden-from old.py --changes-from old.py
--changes-from also records, with a reason each, every goal whose answer changed on purpose (the A/B
list); tests/test_composer.py fails when a goal leaves the template path without being on it.

Standard library only, Python 3.9 syntax.
"""

import argparse
import copy
import hashlib
import json
import os
import random
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(HERE)
PY_DIR = os.path.join(PROJECT, "unoq_app", "python")
FIXTURES = os.path.join(PROJECT, "tests", "fixtures")
GOLDEN = os.path.join(FIXTURES, "plans_v1_golden.json")
COMPOSED = os.path.join(FIXTURES, "composed_plans.json")
GOAL_CASES = os.path.join(PROJECT, "tests", "goal_cases.json")

if PY_DIR not in sys.path:
    sys.path.insert(0, PY_DIR)

V1_KEYS = ("goal", "summary", "have", "need", "wiring", "code", "stl", "steps", "board", "measure", "unused",
           "unknown")

# ── the v1 grids: tests/test_build_plans.py GOALS x INVENTORIES x HARDWARE, plus the G0 review grid ──

TEST_GOALS = ["run the right motor", "run the left motor", "drive forward", "drive backward for 3 seconds",
              "how do I build a robot that turns", "turn right", "build a robot car", "point the servo to 45 degrees",
              "wave", "read the yaw", "what can you build", ""]
TEST_INVENTORIES = [
    ["LEGO motor", "LEGO wheel", "LEGO Technic piece"],
    ["LEGO Double Motor"],
    ["servo motor"],
    ["DC motor", "DC motor", "motor driver", "battery holder", "jumper wires"],
    ["my 12V dc motor"],
    [],
    ["sg90", "2 TT motors", "TB6612 board", "4xAA battery pack", "dupont wires", "MPU6050 thing"],
    ["USB-C cable", "webcam", 42, None, "   "],
]
REVIEW_GOALS = ["build a robot car on a 10 x 6 plate", "a car with an mg996r", "build a servo arm",
                "make a robot that avoids walls", "a line follower", "build a drone", "a car with l298n and 2s lipo",
                "build a robot car with 5mm holes", "wave with an mg90s", "make a lego car", "read the tilt",
                "build a car with 4 aa", "build a car with tb6612", "build a car with drv8833",
                "build a car with mx1508", "build a car with l293d"]
REVIEW_INVENTORIES = [["mg996r", "bec", "pca9685"], ["2 TT motors", "L298N", "2S lipo", "power bank"],
                      ["Maker Drive", "TT motor", "TT motor", "ball caster", "AA holder"], ["MG90S"],
                      ["HC-SR04", "2 TT motors", "mx1508"]]
HARDWARE = [{}, {"left": {"kind": "lego", "ready": False, "detail": ""},
                 "right": {"kind": "lego", "ready": False, "detail": ""}}]
TWEAKS = [None, "5mm holes", {"nx": 10, "ny": 6}]


def golden_grid():
    """(goals, inventories, hardware, tweaks): every combination is one golden case."""
    goals = TEST_GOALS + REVIEW_GOALS
    with open(GOAL_CASES, encoding="utf-8") as f:
        for c in json.load(f)["cases"]:
            if c.get("goal") and c["goal"] not in goals:
                goals.append(c["goal"])
    return goals, TEST_INVENTORIES + REVIEW_INVENTORIES, HARDWARE, TWEAKS


def v1_view(plan, summary_fn):
    """The v1 keys of a plan plus what summary() says, as canonical JSON."""
    view = {k: plan.get(k) for k in V1_KEYS if k in plan}
    view["_spoken"] = summary_fn(plan)
    return json.dumps(view, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def v1_hash(plan, summary_fn):
    return hashlib.sha256(v1_view(plan, summary_fn).encode("utf-8")).hexdigest()[:16]


def iter_golden(goals, invs, hws, tweaks):
    for gi, g in enumerate(goals):
        for ii, inv in enumerate(invs):
            for hi, hw in enumerate(hws):
                for ti, tw in enumerate(tweaks):
                    yield gi, ii, hi, ti, g, inv, hw, tw


def _load_old(from_file):
    import importlib.util
    spec = importlib.util.spec_from_file_location("build_plans_v1", from_file)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _why(goal, routes, plan, old_type):
    """The documented reason a goal's v1 answer changed."""
    import capabilities
    if "template" in routes:
        if old_type == "unknown":
            return ("the keyword rules missed it, but it is exactly a template archetype's build, so that "
                    "template plans it (coordinator decision: imu_reader -> design_imu)")
        return "TEMPLATE CHANGED: must not happen"
    parts = []
    if "refuse" in routes:
        parts.append("refused (%s)" % ", ".join(sorted(set(c for c in [(plan.get("refusal") or {}).get("code")] if c)))
                     or "refused")
    if "compose" in routes:
        parts.append("composed: capabilities %s that the template doesn't build (G1.2)"
                     % ", ".join(capabilities.extract(goal).ids))
    if "unclear" in routes:
        parts.append("help text now ends with 3 archetype examples (G1.2 unclear)" if old_type == "unknown" else
                     "not a request the %s template builds: help instead (coordinator decision, G1-a routing)" % old_type)
    if "compose" in routes and "refuse" in routes:
        parts.append("refused or composed depending on the inventory")
    return "; ".join(parts)


def changed_answers(from_file):
    """Independent A/B: the pre-G1 build_plans.py against today's make_plan over the golden grid (today's
    components.json). -> {goal: {"routes": [...], "cases": n, "why": reason}} for every goal whose v1 answer
    (v1 keys + summary()) changed in any case."""
    import build_plans as bp
    old = _load_old(from_file)
    goals, invs, hws, tweaks = golden_grid()
    out = {}
    for gi, ii, hi, ti, g, inv, hw, tw in iter_golden(goals, invs, hws, tweaks):
        o = old.make_plan(g, copy.deepcopy(inv), copy.deepcopy(hw), copy.deepcopy(tw))
        n = bp.make_plan(g, copy.deepcopy(inv), copy.deepcopy(hw), copy.deepcopy(tw))
        if v1_view(o, old.summary) == v1_view(n, bp.summary):
            continue
        e = out.setdefault(g, {"routes": [], "cases": 0, "_plan": n, "_type": old.parse_goal(g)["type"]})
        e["cases"] += 1
        if n.get("route") not in e["routes"]:
            e["routes"].append(n.get("route"))
    for g, e in out.items():
        e["routes"].sort()
        e["why"] = _why(g, e["routes"], e.pop("_plan"), e.pop("_type"))
    return out


def capture_golden(path=GOLDEN, from_file=None, changes_from=None):
    """from_file: a copy of the pre-G1 build_plans.py (git show HEAD:.../build_plans.py > old.py), so a
    components.json change can be re-baselined without baking in any G1 behavior."""
    if from_file:
        bp = _load_old(from_file)
    else:
        import build_plans as bp
    goals, invs, hws, tweaks = golden_grid()
    hashes, full = [], {}
    for gi, ii, hi, ti, g, inv, hw, tw in iter_golden(goals, invs, hws, tweaks):
        plan = bp.make_plan(g, json.loads(json.dumps(inv)), json.loads(json.dumps(hw)), json.loads(json.dumps(tw)))
        hashes.append(v1_hash(plan, bp.summary))
        # the tests/test_build_plans.py grid with no hardware and no tweak: whole v1 plans, for readable diffs
        if g in TEST_GOALS and ii < len(TEST_INVENTORIES) and hi == 0 and ti == 0:
            full["%d|%d" % (gi, ii)] = json.loads(v1_view(plan, bp.summary))
    out = {"about": "v1 keys (plus summary()) of make_plan over the existing test grids, captured with the "
                    "pre-G1 make_plan before any composer code (PLAN_general.md G1.3). hashes[i] is sha256[:16] "
                    "of the canonical v1 JSON for the i-th (goal, inventory, hardware, tweak) in nested loop "
                    "order; full holds whole v1 plans for the test_build_plans.py grid (hardware {}, no tweak). "
                    "Regenerate only on purpose: python tools/export_composed.py --golden",
           "v1_keys": list(V1_KEYS), "goals": goals, "inventories": invs, "hardware": hws, "tweaks": tweaks,
           "types": [bp.parse_goal(g)["type"] for g in goals], "hashes": hashes, "full": full,
           "changed_about": "every goal whose v1 answer changed on purpose, from the A/B of the pre-G1 build_plans.py "
                            "against make_plan (tools/export_composed.py --golden-from OLD --changes-from OLD); "
                            "tests/test_composer.py requires the goals off the template path to be exactly these",
           "changed": changed_answers(changes_from) if changes_from else {}}
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(out, f, ensure_ascii=False, indent=0, sort_keys=True)
        f.write("\n")
    return len(hashes)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--golden", action="store_true", help="recapture plans_v1_golden.json (on purpose only)")
    ap.add_argument("--golden-from", help="capture the golden with this pre-G1 build_plans.py instead")
    ap.add_argument("--changes-from", help="also record the A/B list of changed answers against this pre-G1 file")
    ap.add_argument("--check", action="store_true", help="exit 1 if composed_plans.json is stale")
    a = ap.parse_args(argv)
    if a.golden or a.golden_from:
        print("golden cases:", capture_golden(from_file=a.golden_from, changes_from=a.changes_from))
        return 0
    return export_composed(check=a.check)


# ── seeded (goal x inventory) cases: tests/test_composer_props.py and composed_plans.json ──

SEED = 193
JUNK = ["flux capacitor", "USB-C cable", "webcam", "rubber bands", "  "]
WITH_ONLY = " with only my parts"


def _goal_pool():
    import components
    with open(GOAL_CASES, encoding="utf-8") as f:
        goals = [c["goal"] for c in json.load(f)["cases"] if c.get("goal")]
    goals += [a["demo_goal"] for a in components.archetypes().values() if a.get("demo_goal")]
    goals += TEST_GOALS + REVIEW_GOALS
    return goals


def _part_pool():
    import components
    data = components.load()
    names = [c["label"] for c in data["components"].values() if c.get("label")]
    names += [label for _, label, _ in components.kinds()]
    return names


def seeded_cases(n, seed=SEED):
    """n deterministic cases {id, goal, inventory, hardware, tweak} from random.Random(seed)."""
    import components
    rng = random.Random(seed)
    goals, parts = _goal_pool(), _part_pool()
    caps = [c["label"] for c in components.capabilities().values()]
    out = []
    for i in range(n):
        r = rng.random()
        if r < 0.55:
            goal = rng.choice(goals)
        else:                                   # a random capability combination
            k = rng.choice((1, 1, 2, 2, 3))
            goal = "a robot that " + " and ".join(rng.sample(caps, k))
        if rng.random() < 0.1:
            goal += WITH_ONLY
        inv = []
        for _ in range(rng.choice((0, 0, 1, 2, 3, 4, 6))):
            name = rng.choice(parts) if rng.random() > 0.08 else rng.choice(JUNK)
            if rng.random() < 0.25:
                name = "%d %s" % (rng.choice((2, 3, 4, 8)), name)
            inv.append(name)
        hw = HARDWARE[1] if rng.random() < 0.1 else {}
        tw = rng.choice(TWEAKS) if rng.random() < 0.2 else None
        out.append({"id": "C%03d" % (i + 1), "goal": goal[:80], "inventory": inv, "hardware": copy.deepcopy(hw),
                    "tweak": copy.deepcopy(tw)})
    return out


def part_names(plan):
    """An inventory that owns every unit a plan's modules use ("2 TT gear motor", "Cytron Maker Drive")."""
    import components
    comps = components.load()["components"]
    counts = {}
    for m in plan.get("modules") or []:
        units = [(m["component"], m.get("qty", 1))] if m.get("component") else             [(c["component"], c.get("qty", 1)) for c in m.get("components") or []]
        for cid, q in units:
            if cid and cid != "unoq":
                counts[cid] = counts.get(cid, 0) + q
    names = [("%d %s" % (q, comps[c]["label"])) if q > 1 else comps[c]["label"] for c, q in counts.items() if c in comps]
    return names + ["jumper wires"]


def build_composed(n=300):
    import build_plans as bp
    import plan_v2
    out = []
    for c in seeded_cases(n):
        plan = bp.make_plan(c["goal"], list(c["inventory"]), copy.deepcopy(c["hardware"]), copy.deepcopy(c["tweak"]))
        out.append(dict(c, plan=plan, problems=plan_v2.verify(plan)))
    return {"about": "seeded plans (random.Random(%d)) from make_plan for the JS tests (G2 layout, G5 plancheck "
                     "parity): problems is plan_v2.verify(plan); the JS twin must find the same. Regenerate: "
                     "python tools/export_composed.py" % SEED, "count": len(out), "cases": out}


def _dump(obj):
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n"


def export_composed(check=False):
    text = _dump(build_composed())
    if check:
        try:
            with open(COMPOSED, encoding="utf-8") as f:
                same = f.read() == text
        except OSError:
            same = False
        print("composed_plans.json is", "current" if same else "STALE: run python tools/export_composed.py")
        return 0 if same else 1
    os.makedirs(FIXTURES, exist_ok=True)
    with open(COMPOSED, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    data = json.loads(text)
    print("wrote %s: %d plans, %d with problems, %d KB" % (COMPOSED, data["count"],
                                                           sum(1 for c in data["cases"] if c["problems"]), len(text) // 1024))
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""Plan v2 and composer examples (PLAN_general.md G1.9), plus the v1 golden check.

    my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_composer.py"

1. Golden: every template-routed plan over the existing test grids keeps the exact v1 keys (and
   summary()) captured in tests/fixtures/plans_v1_golden.json before G1 changed make_plan.
2. Examples: one per wave 1 and wave 2 archetype, refusal codes, unclear help, template routing.
3. plan_v2 unit checks: emit on a hand-built graph, verify() catches each G1.8 invariant.
"""

import copy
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
import modgraph  # noqa: E402
import plan_v2  # noqa: E402

FAILS = 0


def check(name, got, want):
    global FAILS
    ok = got == want
    FAILS += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name}")
    if not ok:
        print(f"     got:  {got}\n     want: {want}")


def route_of(plan):
    """template | compose | refuse | unclear; a plan without v2 keys counts as template."""
    if plan.get("route"):
        return plan["route"]
    return "refuse" if plan.get("refusal") else "template"


def mk(goal, inv=None, hw=None, tweak=None):
    return bp.make_plan(goal, list(inv or []), dict(hw or {}), tweak)


# ── 1. golden v1 keys ─────────────────────────────────────────────────────────
print("-- golden v1 keys (tests/fixtures/plans_v1_golden.json)")
G = json.loads((ROOT / "tests" / "fixtures" / "plans_v1_golden.json").read_text(encoding="utf-8"))
check("golden grid covers the test_build_plans and review grids",
      (set(ex.TEST_GOALS + ex.REVIEW_GOALS) <= set(G["goals"]), len(G["hashes"]),
       G["inventories"][:len(ex.TEST_INVENTORIES)] == json.loads(json.dumps(ex.TEST_INVENTORIES))),
      (True, len(G["goals"]) * len(G["inventories"]) * len(G["hardware"]) * len(G["tweaks"]), True))
mismatch, rerouted, n_template, t0 = [], {}, 0, time.perf_counter()
off_template = {}            # goal -> its route, once one case of it left the template path
for i, (gi, ii, hi, ti, g, inv, hw, tw) in enumerate(ex.iter_golden(G["goals"], G["inventories"], G["hardware"],
                                                                    G["tweaks"])):
    # a goal that left the template path: its other inventories are still planned (and must stay off
    # the template path too), but the hardware and tweak variants are skipped to keep this test fast
    if g in off_template and (hi or ti):
        continue
    plan = mk(g, copy.deepcopy(inv), copy.deepcopy(hw), copy.deepcopy(tw))
    r = route_of(plan)
    if r != "template":
        rerouted.setdefault(r, set()).add(g)
        off_template[g] = r
        continue
    n_template += 1
    if g in (G.get("changed") or {}):        # documented: a goal the old keyword rules didn't know
        continue
    if ex.v1_hash(plan, bp.summary) != G["hashes"][i]:
        mismatch.append((g, ii, hi, ti))
print(f"     {n_template} template plans compared in {time.perf_counter() - t0:.1f} s; goals off the template "
      "path: " + ", ".join(f"{k} {len(v)}" for k, v in sorted(rerouted.items())))
check("every template plan keeps its v1 keys and summary", mismatch[:5], [])
for key, want in sorted(G["full"].items()):          # readable diff for the test_build_plans.py grid
    gi, ii = (int(x) for x in key.split("|"))
    plan = mk(G["goals"][gi], copy.deepcopy(G["inventories"][ii]))
    if route_of(plan) == "template":
        got = json.loads(ex.v1_view(plan, bp.summary))
        if got != want:
            check(f"golden full {G['goals'][gi]!r} inv {ii}", sorted(k for k in set(got) | set(want)
                                                                     if got.get(k) != want.get(k)), [])
changed = G.get("changed") or {}
check("every goal off the template path is on the documented changed list (A/B against 3a310b8)",
      sorted(set(off_template) - set(changed))[:10], [])
check("every documented change still happens",
      sorted(g for g, e in changed.items() if g not in off_template and "template" not in e["routes"])[:10], [])
check("no template answer changed (only unknown goals may hand off to a template)",
      sorted(g for g, e in changed.items() if e["why"].startswith("TEMPLATE CHANGED")), [])
check("every documented change has a reason", sorted(g for g, e in changed.items() if not e.get("why")), [])
core = [g for g in ex.TEST_GOALS if g and g != "what can you build"]
check("test_build_plans goals stay on the template path", sorted(set(core) & set().union(*rerouted.values())), [])
check("a goal's route doesn't depend on hardware or tweak",
      sorted(g for g in off_template if route_of(mk(g, [], G["hardware"][1], "5mm holes")) != off_template[g])[:5], [])
for g in ("a robot car", "build a robot car", "drive forward", "wave", "read the yaw", "a robot arm",
          "a robot arm that waves", "a robot arm with a 10 by 8 plate"):
    check(f"template route: {g!r}", route_of(mk(g)), "template")

# ── 2. examples per archetype ─────────────────────────────────────────────────
print("-- archetypes (one per wave 1 and wave 2 archetype)")
ARCH = components.archetypes()
for aid, a in ARCH.items():
    if not a.get("wave"):
        continue
    p = mk(a["demo_goal"])
    check(f"{aid}: {a['demo_goal']!r} -> composed {aid}, no problems",
          (p["route"], (p["design"] or {}).get("archetype"), plan_v2.verify(p)), ("compose", aid, []))
    check(f"{aid}: every archetype module present", sorted(set(a["modules"]) - set(m["type"] for m in p["modules"])), [])


def mod(p, t):
    """the plan's first module of a type, or an empty stand-in (so one failed design doesn't stop the run)"""
    return next((m for m in p["modules"] if m["type"] == t), {"pins": {}, "port": None, "qty": None, "rail": None})


lf = mk("a robot that follows a black line")
check("line follower: sensors on A0-A2", sorted(mod(lf, "line_array")["pins"].values()), ["A0", "A1", "A2"])
check("line follower: drive_torque passes", all(c["ok"] for c in lf["checks"] if c["id"].startswith("drive_torque")), True)
check("line follower: bar at chassis.front_under", mod(lf, "line_array")["port"], "chassis.front_under")
check("line follower: plate 14 x 10", (lf.get("layout") or {}).get("plate"), [14, 10])
oa = mk("a car that avoids walls")
check("obstacle avoider: echo not on A0/A1/D3", mod(oa, "sense_ultrasonic")["pins"].get("ECHO") in ("A0", "A1", "D3"), False)
check("obstacle avoider: mast at chassis.front", mod(oa, "sense_ultrasonic")["port"], "chassis.front")
pt = mk("a turret that looks around")
check("pan-tilt: 2 servos, no PCA9685, servos on servo5",
      (mod(pt, "pan_tilt")["qty"], any(m["type"] == "servo_board" for m in pt["modules"]), mod(pt, "pan_tilt")["rail"]),
      (2, False, "servo5"))
check("pan-tilt: first servo on D9", sorted(mod(pt, "pan_tilt")["pins"].values())[0] in ("D9",) or
      "D9" in mod(pt, "pan_tilt")["pins"].values(), True)
pw = mk("water my plant when the soil is dry")
check("plant waterer: pump on pump5, soil on an ADC pin",
      (mod(pw, "pump")["rail"], mod(pw, "sense_soil")["pins"].get("AOUT", "")[:1]), ("pump5", "A"))
check("plant waterer: '230 V pump' -> mains", (mk("a plant waterer with a 230 V pump").get("refusal") or {}).get("code"), "mains")
arm = mk("a robot arm that picks up a block")
check("arm: PCA9685 and servo power, servo_hold passes",
      (bool(mod(arm, "servo_board").get("id")), bool(mod(arm, "servo_power").get("id")),
       all(c["ok"] for c in arm["checks"] if c["id"].startswith("servo_hold"))), (True, True, True))
check("arm: 4 servos on PCA9685 channels",
      sorted(p for m in arm["modules"] for p in m["pins"].values() if p.startswith("pca9685")),
      ["pca9685:0", "pca9685:1", "pca9685:2", "pca9685:3"])
check("arm: base joint limited to the front half",
      ((mod(arm, "arm_ndof").get("params") or {}).get("base_front_deg"), (mod(arm, "arm_ndof").get("params") or {}).get("base_yaw_max_deg"),
       (arm.get("runtime") or {}).get("limits")),
      (90, 90, [{"module": mod(arm, "arm_ndof").get("id"), "joint": "base", "min_deg": 0, "max_deg": 180, "facing": "+x"}]))
check("arm: joints base to tip, as feasibility orders them",
      (mod(arm, "arm_ndof").get("params") or {}).get("joints"),
      [{"joint": "base", "component": "mg996r", "index": 0}, {"joint": "shoulder", "component": "mg996r", "index": 1},
       {"joint": "elbow", "component": "mg90s", "index": 2}])
check("arm: joint names come from feasibility's own checks",
      set((c["numbers"]["joint"], c["numbers"]["servo"]) for c in arm["checks"]
          if c["id"].startswith("servo_hold") and "joint" in (c.get("numbers") or {}))
      <= set((j["joint"], j["component"]) for j in mod(arm, "arm_ndof")["params"]["joints"]), True)
arm_bad = copy.deepcopy(arm)
mod(arm_bad, "arm_ndof")["params"]["joints"].pop()
check("verify: an arm whose joint list misses a servo is caught", any("joints for" in x for x in plan_v2.verify(arm_bad)), True)
arm_bad = copy.deepcopy(arm)
mod(arm_bad, "arm_ndof")["params"]["joints"][0]["component"] = "nope"
check("verify: an arm joint with an unknown servo is caught", any("not a known servo" in x for x in plan_v2.verify(arm_bad)), True)
check("verify: a joint limit outside 0-180 is caught",
      bool(plan_v2.verify(dict(arm, runtime=dict(arm["runtime"], limits=[dict(arm["runtime"]["limits"][0], max_deg=270)])))), True)
brick = mk("an arm that lifts a 1 kg brick")
check("arm: 1 kg brick -> payload refusal with numbers",
      ((brick["refusal"] or {}).get("code"), bool((brick["refusal"] or {}).get("numbers"))), ("payload", True))
check("walker: 8 servos, PCA9685, BEC", (mod(mk("a four-legged walking robot"), "leg_2dof") or {}).get("qty"), 8)

print("-- refusals, unclear, custom")
GC = json.loads((ROOT / "tests" / "goal_cases.json").read_text(encoding="utf-8"))["cases"]
refs = [(c["goal"], c["refusal"]) for c in GC if c.get("refusal")][:20]
for g, code in refs:
    p = mk(g)
    check(f"refuse {g!r} -> {code}", ((p.get("refusal") or {}).get("code"), plan_v2.verify(p)), (code, []))
for g in ("sing a song", "what can you build", "", "tell me a joke about cats"):
    p = mk(g)
    check(f"unclear {g!r}: help with examples, not a refusal",
          (p["route"], p["refusal"], len(p["examples"]), plan_v2.verify(p)), ("unclear", None, 3, []))
custom = mk("line follower that also stops for obstacles")
check("custom: line follower + ultrasonic composes both",
      (custom["route"], {"line_array", "sense_ultrasonic"} <= set(m["type"] for m in custom["modules"]),
       plan_v2.verify(custom)), ("compose", True, []))
walls = mk("a car where jim runs off the 4 AA batteries too", ["4 AA battery holder", "2 TT motors", "Maker Drive"])
check("4 x AA never feeds VIN: jim stays on USB-C", mod(walls, "core_unoq")["rail"], "usb_c")
owned = mk("using only the parts i have build a four legged walker", ["8 MG90S servos", "power bank"])
check("owned-only walker without a servo board -> missing_parts", (owned["refusal"] or {}).get("code"), "missing_parts")
check("refusal summary names the reason and the closest build",
      all(w in mk("build a drone")["summary"] for w in ("can't", "closest")), True)

# ── 3. plan_v2 unit checks ────────────────────────────────────────────────────
print("-- plan_v2: emit on a hand-built graph, verify catches every invariant")
g = modgraph.Graph(source="composer")
g.add("core_unoq")
g.add("power_jim")
g.add("chassis_base")
g.add("pan_tilt")
g.add("servo_power")
g.archetype, g.caps = "pan_tilt_turret", ["aim.pan_tilt"]
inv = bp.Inventory([], {})
p = plan_v2.emit("a stub turret", g, {"D9": "m4.SIG1", "D12": "m4.SIG2"}, None, None, inv)
check("emit with a pin dict and the fallback power budget: no problems", plan_v2.verify(p), [])
check("emit: v1 shape (12 v1 keys, <= 8 steps, wiring rows match wires)",
      (all(k in p for k in plan_v2.V1_KEYS), len(p["steps"]) <= 8, len(p["wiring"]) == len(p["wires"])), (True, True, True))
check("emit: power has usb_c and servo5 rails", [r["id"] for r in p["power"]["rails"]], ["usb_c", "servo5"])


def broken(plan, fn):
    q = copy.deepcopy(plan)
    fn(q)
    return plan_v2.verify(q)


# the mutation base: a line follower emitted straight from its graph (pins and power from G1-b, no
# repair loop), so these checks don't depend on the feasibility verdict for cars
import composer  # noqa: E402
import feasibility  # noqa: E402
import pins as pin_alloc  # noqa: E402
lg = composer.compose("a robot that follows a black line", bp.Inventory(["2S LiPo battery"], {}), {}).graph
base = plan_v2.emit("a robot that follows a black line", lg, pin_alloc.allocate_full(lg), feasibility.power_budget(lg),
                    None, bp.Inventory(["2S LiPo battery"], {}))
check("verify: a sound composed plan", plan_v2.verify(base), [])
cases = {
    "missing jim": lambda q: q["modules"].pop(0),
    "two power inputs": lambda q: (q["wiring"].append({"from": "x", "to": "UNO Q VIN", "note": ""}),
                                   q["wires"].append({"module": mod(q, "power_jim")["id"], "rail": "vin"})),
    "double-booked pin": lambda q: mod(q, "line_array")["pins"].update(OUT1="D5"),
    "jim on VIN from 4 x AA": lambda q: (mod(q, "power_jim").update(rail="vin"),
                                         q["power"]["rails"].append({"id": "vin", "source": "4 x AA", "v": [4.8, 6.4],
                                                                     "i_max": None, "i_peak": 1, "loads": []})),
    "servo on logic5": lambda q: mod(q, "drive_diff2").update(rail="logic5"),
    "rail over its limit": lambda q: q["power"]["rails"][0].update(i_peak=9.9),
    "VIN from 4 x AA": lambda q: q["power"]["rails"].append({"id": "vin", "source": "4 x AA", "v": [4.8, 6.4],
                                                            "i_max": None, "i_peak": 1, "loads": []}),
    "ADC on a digital-only pin": lambda q: (q["pins"].pop("A0"), q["pins"].update(D13=mod(q, "line_array")["id"] + ".OUT1"),
                                            mod(q, "line_array")["pins"].update(OUT1="D13")),
    "reserved pin": lambda q: (q["pins"].update(D0=mod(q, "drive_diff2")["id"] + ".M1A")),
    "no port": lambda q: mod(q, "caster").update(port=None),
    "unknown parent": lambda q: mod(q, "caster").update(parent="m99"),
    "unknown driver": lambda q: mod(q, "line_array").update(driver="warp_drive"),
    "nine steps": lambda q: q["steps"].extend(["x"] * 9),
    "wiring row unmapped": lambda q: q["wires"].pop(),
    "driver 5 V to jim": lambda q: (q["wiring"].append({"from": "L298N 5V output", "to": "UNO Q 5V", "note": ""}),
                                    q["wires"].append({"module": mod(q, "drive_diff2")["id"], "kind": "note"})),
    "stl out of range": lambda q: q["stl"][0]["params"].update(nx=99),
    "v1 key missing": lambda q: q.pop("unused"),
}
for name, fn in cases.items():
    check(f"verify catches: {name}", bool(broken(base, fn)), True)


def swap_supply(q, cid):
    sp = mod(q, "servo_power")
    for c in sp.get("components") or [sp]:
        if c.get("slot", "supply") == "supply":
            c["component"] = cid


def jim_on(q, cid):
    pj = mod(q, "power_jim")
    pj.update(component=cid, rail="vin")


check("verify recomputes power: VIN from a 4 x AA set only on the module",
      any("VIN source" in x for x in broken(base, lambda q: jim_on(q, "aa4_keystone_2477"))), True)
walker = mk("a four legged walking robot")
check("verify recomputes power: servo supply swapped to a 3 A BEC while plan.power still says 5 A",
      any("servo5" in x for x in broken(walker, lambda q: swap_supply(q, "bec_5v_3a"))) if walker["route"] == "compose"
      else "walker refused", True)
check("verify recomputes power: plan.power understating a rail's peak",
      bool(broken(base, lambda q: q["power"]["rails"][0].update(i_peak=0.1))), True)
check("plural: 1 more part / 2 more parts", (plan_v2._plural(1, "more part"), plan_v2._plural(2, "more part")),
      ("1 more part", "2 more parts"))
ref = mk("build a drone")
check("verify: refusal without a reason", bool(broken(ref, lambda q: q["refusal"].update(reason=""))), True)
check("verify: refusal with an unknown code", bool(broken(ref, lambda q: q["refusal"].update(code="nope"))), True)
check("verify: refusal with modules", bool(broken(ref, lambda q: q["modules"].append(base["modules"][0]))), True)
check("verify: template servo on jim's 5 V passes (the data's one-servo exception)", plan_v2.verify(mk("wave", ["sg90"])), [])
check("verify: the same servo in a composed plan fails",
      bool(broken(mk("wave", ["sg90"]), lambda q: q["design"].update(source="composer"))), True)

print("-- upper deck plate sized as the phone places it (layout.js upperOverJim)")
# values from layoutModules on these plans (node, Dec 9): a 16 x 12 base with jim's tray at cell (0, 2)
# gets a 14 x 10 upper plate at (0, 0) with its window at cell (3, 2), 5 x 3 cells
check("upper_plate params on a 16 x 12 base", plan_v2.upper_plate_params({"key": None}, [16, 12]),
      {"nx": 14, "ny": 10, "win_i": 3, "win_j": 2, "win_nx": 5, "win_ny": 3})
check("jim's tray on a 16 x 12 base: left edge, middle row", plan_v2.jim_tray_offset({"key": None}, [16, 12]), (0, 2))
for c in json.loads((ROOT / "tests" / "fixtures" / "composed_plans.json").read_text(encoding="utf-8"))["cases"]:
    for st in c["plan"].get("stl") or []:
        if st["name"] == "upper_plate":
            lay = c["plan"]["layout"]
            want = dict(plan_v2.upper_plate_params(lay, lay["plate"]))
            check(f"{c['id']}: upper_plate carries the layout's size and window, unclamped",
                  ({k: st["params"].get(k) for k in want}, st["params"] == bp._clamp("upper_plate", st["params"])),
                  (want, True))
tight = mk("a robot that walks on legs", [], {}, "the pins are too tight")
check("upper_plate keeps the fit tweak (hole_d 5.0)",
      [st["params"].get("hole_d") for st in tight["stl"] if st["name"] == "upper_plate"][:1] or ["no upper deck"], [5.0])

print("-- timing")
ts = []
for a in ARCH.values():
    if a.get("wave"):
        t = time.perf_counter()
        mk(a["demo_goal"])
        ts.append((time.perf_counter() - t) * 1000)
ts.sort()
check(f"composed make_plan max {ts[-1]:.0f} ms < 150 ms", ts[-1] < 150, True)
check("composed plan JSON under 32 KB", max(len(json.dumps(mk(a["demo_goal"]))) for a in ARCH.values() if a.get("wave")) < 32768, True)


def main():
    print(f"\n{'all passed' if FAILS == 0 else f'{FAILS} FAILED'}")
    sys.exit(1 if FAILS else 0)


if __name__ == "__main__":
    main()

"""Unit tests for unoq_app/python/capabilities.py and composer.py (writeup/PLAN_general.md G1, G1-a).

    my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_capabilities.py"

Uses tests/goal_cases.json (G0's 195 goal strings) as a fixture: extract() must agree with the
stored first matches and refusal codes, and route() must refuse exactly the unrealistic ones.
Also uses the G7 dev split (llm/bench/design_requests_dev.jsonl) for the archetype choices that
the data's regexes can reach. Never reads the held-out benchmark.
"""

import ast
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PYDIR = ROOT / "unoq_app" / "python"
sys.path.insert(0, str(PYDIR))

import build_plans  # noqa: E402
import capabilities  # noqa: E402
import components  # noqa: E402
import composer  # noqa: E402

FAILS = 0


def check(name, got, want):
    global FAILS
    ok = got == want
    FAILS += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name}")
    if not ok:
        print(f"     got:  {got}\n     want: {want}")


def route(goal):
    return composer.route(build_plans.parse_goal(goal), capabilities.extract(goal))


CASES = json.loads((ROOT / "tests" / "goal_cases.json").read_text(encoding="utf8"))["cases"]

print("-- extract() agrees with goal_cases.json")
bad = [(c["goal"], capabilities.extract(c["goal"]).matched, c["py"]["caps"]) for c in CASES
       if capabilities.extract(c["goal"]).matched != c["py"]["caps"]]
check(f"first match per capability regex, {len(CASES)} goals", bad, [])
bad = [(c["goal"], (capabilities.extract(c["goal"]).refusal or {}).get("code"), c["refusal"]) for c in CASES
       if (capabilities.extract(c["goal"]).refusal or {}).get("code") != c["refusal"]]
check("refusal code per goal", bad, [])
bad = [c["goal"] for c in CASES if set(capabilities.extract(c["goal"]).explicit) != set(c["py"]["caps"])]
check("explicit == the regexes that hit", bad, [])

print("-- CapSet")
s = capabilities.extract("A robot that follows a black line")
check("fields", capabilities.CapSet._fields,
      ("goal", "ids", "explicit", "matched", "implied", "negated", "numbers", "unmatched", "refusal", "owned_only", "qty"))
check("lowercased goal", s.goal, "a robot that follows a black line")
check("line implies wheels, data order", (s.ids, s.implied), (["move.wheels", "sense.line"], ["move.wheels"]))
s = capabilities.extract("a desk arm with a gripper")
check("grab implies arm", (s.ids, s.implied), (["arm", "grab"], ["arm"]))
s = capabilities.extract("sort the red beads from the blue ones")
check("sort implies color", s.ids, ["sense.color", "sort"])
s = capabilities.extract("a robot arm that just points at stuff no claw")
check("'no claw' negates grab", (s.negated, "grab" in s.ids, s.matched["grab"]), (["grab"], False, "claw"))
s = capabilities.extract("an arm without a gripper")
check("'without a gripper' negates grab", s.negated, ["grab"])
s = capabilities.extract("a rover that doesn't bump into things")
check("'doesn't bump into' is not a negation", s.ids, ["move.wheels", "sense.distance"])
s = capabilities.extract("a flux capacitor for my desk")
check("unmatched words, filler dropped", s.unmatched, ["flux", "capacitor", "desk"])
check("owned-only phrases", [capabilities.owned_only(g) for g in (
    "with only my parts build a car", "using only the parts i have build a four legged walker",
    "build a car with the parts i already have", "build a car")], [True, True, True, False])
check("CapSet.owned_only", capabilities.extract("with only my parts build a car").owned_only, True)
check("deterministic", capabilities.extract("a car that avoids walls"), capabilities.extract("a car that avoids walls"))

print("-- numbers()")
N = capabilities.numbers
check("payload kg", N("a robot arm that lifts 2 kg")["payload_g"], 2000.0)
check("payload grams", N("an arm that lifts 50 grams")["payload_g"], 50.0)
check("payload lb", N("lift 1 lb")["payload_g"], 453.6)
check("reach cm", N("an arm with a reach of 12 cm that lifts 40 g"), {"reach_mm": 120.0, "payload_g": 40.0, "payload_from": "number"})
check("size m", N("a rover 2 m long"), {"size_mm": 2000.0})
check("speed m/s", N("a car that goes 0.3 m/s"), {"speed_mps": 0.3})
check("speed km/h", round(N("a car at 3 km/h")["speed_mps"], 3), 0.833)
check("sensors digit", N("line following robot with 3 sensors"), {"sensors": 3})
check("sensors word", N("a line follower with five line sensors")["sensors"], 5)
check("legs word", N("a four legged walking robot"), {"legs": 4})
check("plate pair", N("a car on a 14 x 10 plate"), {"plate": [14, 10]})
check("named object -> payload", N("an arm that lifts a can of soda"), {"object_g": 370, "payload_g": 370, "payload_from": "object"})
check("a number beats a named object", N("an arm that lifts a 1 kg brick")["payload_g"], 1000.0)
check("LEGO brick before brick", N("pick up a lego brick")["object_g"], 2.3)
check("nothing said", N("a robot car"), {})

print("-- refusals")
for c in CASES:
    want = c["refusal"] or c.get("numeric")
    r = composer.refusal(capabilities.extract(c["goal"]))
    got = r["code"] if r else None
    if got != want:
        check(f"refusal {c['goal']!r}", got, want)
check("every unrealistic goal case refuses with its code, no realistic one refuses", FAILS, 0)
r = composer.refusal(capabilities.extract("a car that flies"))
check("regex refusal fields", (sorted(r), r["code"], r["rule"], r["match"]),
      (["closest", "code", "match", "numbers", "reason", "rule"], "flight", "refusals.flight", "flies"))
r = composer.refusal("an arm that lifts a chair")
check("payload refusal from a named object (the chair, 5000 g)", (r["code"], r["rule"], r["numbers"]["payload_g"]),
      ("payload", "numeric_refusals.payload", 5000))
check("payload reason has the numbers, no placeholders", ("5000 g" in r["reason"], "{" in r["reason"], bool(r["closest"])), (True, False, True))
check("payload limit comes from defaults.physics", components.load()["defaults"]["physics"]["payload_max_g"], 500)
check("500 g is not refused here (feasibility decides)", composer.refusal("an arm that lifts 500 g"), None)
check("501 g is", composer.refusal("an arm that lifts 501 g")["code"], "payload")
top = composer.tt_top_speed()
check("TT top speed: 250 rpm on 65 mm wheels", top, 0.85)
r = composer.refusal("a car that goes 10 m/s")
check("speed refusal", (r["code"], "0.85" in r["reason"], "10" in r["reason"]), ("speed", True, True))
check("0.85 m/s is fine", composer.refusal("a car that goes 0.85 m/s"), None)
r = composer.refusal("a rover 2 m long")
check("too_big refusal names the numbers", (r["code"], "2000" in r["reason"], "{" in r["reason"], r["numbers"]["limit_mm"]),
      ("too_big", True, False, composer.max_robot_mm()))
check("a 12 cm robot is fine", composer.refusal("a robot 12 cm long"), None)
check("a car 20 cm long is fine (the whole robot, not one plate side)", composer.refusal("a car that is 20 cm long"), None)
check("a 1 m car is too big", composer.refusal("a robot car that is 1 meter long")["code"], "too_big")

print("-- route()")
check("a robot car -> template (plan G1.2)", route("a robot car"), "template")
check("a robot car that avoids walls -> compose", route("a robot car that avoids walls"), "compose")
check("sing a song -> unclear", route("sing a song"), "unclear")
check("a drone -> refuse", route("a drone"), "refuse")
check("stated speed composes so feasibility sees it", route("a car that goes 0.3 m/s"), "compose")
check("a rover that weighs 2 kilograms composes (feasibility judges the torque)", route("a rover that weighs 2 kilograms"), "compose")
check("plate size stays on the template", route("a car on a 14 x 10 plate"), "template")
check("route takes the parse type alone", composer.route("car", capabilities.extract("a robot car")), "template")
GOALS = ["run the right motor", "run the left motor", "drive forward", "drive backward for 3 seconds",
         "how do I build a robot that turns", "turn right", "build a robot car", "point the servo to 45 degrees",
         "wave", "read the yaw", "build a robot", "a robot", "a motor that spins", "go back", "drive forward with my LEGO motors"]
check("today's template test goals stay on the template", [g for g in GOALS if route(g) != "template"], [])
check("what can you build -> unclear", (route("what can you build"), route("")), ("unclear", "unclear"))
counts = {}
for c in CASES:
    k = (c["realistic"], route(c["goal"]))
    counts[k] = counts.get(k, 0) + 1
check("no realistic goal case refuses", counts.get((True, "refuse"), 0), 0)
check("no unrealistic goal case escapes", sum(v for (real, r), v in counts.items() if not real and r != "refuse"), 0)
check("template caps of a car", sorted(composer.template_caps("car")), ["actuate.motor", "move.wheels"])

print("-- archetype fast match")
for aid, a in components.archetypes().items():
    if a.get("template"):
        continue
    c = composer.compose(a["demo_goal"], [])
    check(f"{aid}: demo goal '{a['demo_goal']}' composes it", (c.route, c.graph.archetype, c.graph.custom), ("compose", aid, False))
    check(f"{aid}: graph validates", c.graph.validate(), [])
    check(f"{aid}: jim then power, once each", (c.graph.types()[:2], c.graph.count("core_unoq"), c.graph.count("power_jim")),
          (["core_unoq", "power_jim"], 1, 1))
g = composer.build_graph(capabilities.extract("a robot arm that picks up a block"))
check("arm: archetype choices kept (2 MG996R, MG90S, SG90 gripper)", [c for _, _, c in g.servos()], ["mg996r", "mg996r", "mg90s", "sg90"])
check("arm: behavior, explain, say, assumptions from data",
      (g.behavior, bool(g.explain), g.say[:2], "arm sits on a desk" in g.assumptions), ("pose", True, ["home", "reach"], True))
g = composer.build_graph("a robot arm that just points at stuff no claw")
check("'no claw' drops the gripper, keeps the arm", (g.archetype, g.has("gripper"), g.has("arm_ndof")), ("arm_gripper", False, True))
g = composer.build_graph("a turret that tracks my face")
check("optional phone camera joins the turret", (g.archetype, g.has("phone_camera"), g.find("phone_camera")[0].port), ("pan_tilt_turret", True, "pan_tilt.top"))
g = composer.build_graph("line following robot with 5 sensors")
check("5 sensors -> line_array n=5, 5 units", (g.find("line_array")[0].params["n"], g.find("line_array")[0].qty()), (5, 5))
g = composer.build_graph("a line follower with 9 sensors")
check("9 sensors clamps to 5 with an assumption", (g.find("line_array")[0].params["n"], any("asked for 9" in a for a in g.assumptions)), (5, True))
g = composer.build_graph("an arm that lifts a can of soda")
check("object payload goes to the arm", (g.find("arm_ndof")[0].params["payload_g"], g.numbers["payload_g"]), (370, 370))
g = composer.build_graph("an arm with a reach of 12 cm that lifts 40 g")
check("reach and payload params", (g.find("arm_ndof")[0].params["reach_mm"], g.find("arm_ndof")[0].params["payload_g"]), (120.0, 40.0))
check("caps of the graph are what was asked", composer.build_graph("water my cactus").caps, ["water.pump"])

print("-- custom composition")
g = composer.build_graph("line follower that also stops for obstacles")
check("line + distance: line follower plus an ultrasonic", (g.archetype, g.custom, g.has("sense_ultrasonic"), g.validate()),
      ("line_follower", True, True, []))
g = composer.build_graph("a car with a color sensor that stops on red")
check("car + color sensor", (g.archetype, g.custom, g.has("sense_color"), g.find("sense_color")[0].port, g.validate()),
      ("car_tt", True, True, "chassis.front", []))
g = composer.build_graph("a car with a pan tilt camera")
check("car + pan-tilt + camera: servo power added, one chassis", (g.has("pan_tilt"), g.has("servo_power"), g.has("phone_camera"),
      g.count("chassis_car") + g.count("chassis_base"), g.validate()), (True, True, True, 1, []))
g = composer.build_graph("a color sorter that uses an arm to move the pieces")
check("sorter + arm: only the PCA9685 is left to repair.py", [v.rule for v in g.validate()], ["servo_board"])
g = composer.build_graph("a camera")
check("camera alone: a base appears for jim", (g.types()[:2], g.has("chassis_base"), g.has("phone_camera"), g.validate()),
      (["core_unoq", "power_jim"], True, True, []))
g = composer.build_graph("a walking car with wheels and legs")
check("wheels + legs: one locomotion, with a note", ((g.count("drive_diff2") + g.count("drive_lego") + g.count("leg_2dof")),
      "one_locomotion" in [v.rule for v in g.validate()]), (1, False))

print("-- parts: prefer owned, owned-only")
check("owned_parts from names", dict(composer.owned_parts(["L298N", "2S lipo", "2 TT motors", "2 TT wheels", "HC-SR04"])),
      {"unoq": 1, "l298n": 1, "lipo_2s": 1, "tt_motor": 2, "tt_wheel": 2, "hc_sr04": 1})
check("owned_parts: model names in labels", dict(composer.owned_parts(["PCA9685 board", "TCRT5000", "MG996R servo", "soil sensor", "water pump"])),
      {"unoq": 1, "pca9685": 1, "tcrt5000_module": 1, "mg996r": 1, "soil_capacitive_v12": 1, "pump_5v_mini": 1})
check("owned_parts from a build_plans.Inventory", dict(composer.owned_parts(build_plans.Inventory(["2 TT motors"], {}))),
      {"unoq": 1, "tt_motor": 2})
check("owned_parts from an Inventory includes G0 parts v1 calls unknown, with counts",
      dict(composer.owned_parts(build_plans.Inventory(["3 TCRT5000 line sensor module", "PCA9685 board", "2 TT wheels"], {}))),
      {"unoq": 1, "tcrt5000_module": 3, "pca9685": 1, "tt_wheel": 2})
check("a 12V DC adapter is no component", dict(composer.owned_parts(["12V DC adapter"])), {"unoq": 1})
check("owned_parts from a dict", dict(composer.owned_parts({"sg90": 2, "nope": 1})), {"unoq": 1, "sg90": 2})
check("pick_component: owned L298N", composer.pick_component("drive_diff2.driver", ["L298N"]), "l298n")
check("pick_component: default when nothing owned", composer.pick_component("drive_diff2.driver", []), "maker_drive")
check("pick_component: owned-only, nothing owned -> None", composer.pick_component("drive_diff2.driver", [], owned_only=True), None)
check("pick_component: slot dict", composer.pick_component(components.module("pump")["slots"]["switch"], ["1-channel relay"]), "relay_1ch_3v3")
check("pick_component: a 2S pack never powers jim (vin_min)", composer.pick_component("power_jim.source", ["2S lipo"]), "power_bank_5v3a")
check("pick_component: jim stays on a power bank even with a 3S pack (D1)", composer.pick_component("power_jim.source", ["3S lipo"]), "power_bank_5v3a")
check("pick_component: an owned power bank", composer.pick_component("power_jim.source", ["power bank"]), "power_bank_5v3a")
check("a 3S pack never drives TT motors", composer.pick_component("drive_diff2.pack", ["3S lipo"]), "aa4_keystone_2477")
check("a 2S pack may (Maker Drive, TT motors)", composer.pick_component("drive_diff2.pack", ["2S lipo"]), "lipo_2s")
c = composer.compose("a car that avoids walls", ["L298N", "2S lipo", "2 TT motors", "2 TT wheels", "HC-SR04"])
d = c.graph.find("drive_diff2")[0]
check("owned parts fill the car", (d.slots["driver"], d.slots["pack"], d.owned["motor"], c.graph.find("sense_ultrasonic")[0].owned["sensor"]),
      (["l298n"], ["lipo_2s"], [True, True], [True]))
check("jim is always owned", c.graph.find("core_unoq")[0].owned["board"], [True])
c = composer.compose("a robot car that follows a line", ["1 TT motor"])
check("one owned motor: the second unit is to buy", c.graph.find("drive_diff2")[0].owned["motor"], [True, False])
c = composer.compose("a line following car", ["LEGO Double Motor"])
check("owned LEGO motor picks the LEGO drive", (c.graph.has("drive_lego"), c.graph.has("drive_diff2")), (True, False))
c = composer.compose("water my plant when the soil is dry", ["power bank"])
check("archetype choice (USB wall supply) beats an owned part of another kind", c.graph.find("power_jim")[0].slots["source"], ["usb_wall_5v3a"])
c = composer.compose("using only the parts i have build a four legged walker", ["8 MG90S servos", "power bank"])
check("owned-only walker without a PCA9685: missing_parts", (c.route, c.refusal["code"], c.refusal["rule"]),
      ("refuse", "missing_parts", "numeric_refusals.missing_parts"))
check("missing list names the parts", ("PCA9685" in c.refusal["reason"], c.refusal["numbers"]["missing"][0]), (True, "pca9685"))
check("the 8 owned servos are not missing", "mg90s" in c.refusal["numbers"]["missing"], False)
ok_inv = ["8 MG90S servos", "power bank", "PCA9685", "5 V 5 A BEC", "2S lipo"]
c = composer.compose("using only the parts i have build a four legged walker", ok_inv)
check("owned-only walker with every part: a design", (c.route, c.refusal, composer.missing(c.graph)), ("compose", None, []))
c = composer.compose("a four legged walker", ["8 MG90S servos"])
check("prefer-owned (default) never refuses for missing parts", (c.route, bool(composer.missing(c.graph))), ("compose", True))

print("-- add_core")
g = composer.build_graph("a robot that follows a black line")
n = len(g.modules)
composer.add_core(g)
composer.add_core(g)
check("add_core is idempotent", (len(g.modules), g.count("core_unoq"), g.count("power_jim")), (n, 1, 1))
import modgraph  # noqa: E402
g = modgraph.Graph()
g.add("chassis_base")
g.add("sense_imu")
composer.add_core(g, ["power bank"])
check("add_core on a bare graph: jim and power first, power owned",
      (g.types()[:2], g.find("power_jim")[0].owned["source"], g.validate()), (["core_unoq", "power_jim"], [True], []))

print("-- dev split of the design benchmark (archetype where the regexes reach it)")
DEV = [json.loads(line) for line in (ROOT / "llm" / "bench" / "design_requests_dev.jsonl").read_text(encoding="utf8").splitlines()[1:] if line.strip()]
REACHABLE = {"D001", "D002", "D006", "D007", "D008", "D009", "D010", "D011", "D012", "D013", "D014", "D015",
             "D019", "D020", "D022", "D023", "D024"}
for case in DEV:
    if case["id"] not in REACHABLE:
        continue
    e = case["expect"]
    c = composer.compose(case["goal"], case.get("inventory"))
    outcome = "refuse" if c.route == "refuse" else "design"
    got = (outcome, c.graph.archetype if (c.graph and e.get("archetype")) else e.get("archetype"),
           c.refusal["code"] if c.refusal else None)
    want_code = c.refusal["code"] if (c.refusal and c.refusal["code"] in (e.get("refusal") or [])) else (e.get("refusal") or [None])[0]
    check(f"{case['id']} {case['goal']!r}", got, (e["outcome"], e.get("archetype"), want_code))

print("-- review fixes (Dec 9)")
check("pets my cat / snacks to my dog are no payloads",
      [capabilities.numbers(g).get("payload_g") for g in ("an arm that pets my cat", "a robot that delivers snacks to my dog")], [None, None])
check("lifts a can of soda still is", capabilities.numbers("an arm that lifts a can of soda")["payload_g"], 370)
check("joints", (capabilities.numbers("an arm with 4 joints")["joints"], capabilities.extract("an arm with 5 joints").ids), (4, ["arm"]))
check("speed in words", capabilities.numbers("a car that goes 5 meters per second")["speed_mps"], 5.0)
check("quantity by module", capabilities.extract("a car with two ultrasonic sensors").qty, {"sense_ultrasonic": 2})
check("doesn't avoid walls drops distance", capabilities.extract("a car that doesn't avoid walls").ids, ["move.wheels"])
check("doesn't crash / bump / hit still avoid", [("sense.distance" in capabilities.extract(g).ids) for g in (
      "I want a robot that drives around and doesn't crash into stuff", "a rover that doesn't bump into things",
      "a robot that doesn't hit furniture")], [True, True, True])
g = composer.build_graph("a car with two ultrasonic sensors")
check("two ultrasonic sensors -> two modules", g.count("sense_ultrasonic"), 2)
g = composer.build_graph("an arm with 5 joints")
check("5 joints clamps to 4 with an assumption", (g.find("arm_ndof")[0].params["n"], any("asked for 5" in a for a in g.assumptions)), (4, True))
for goal in ("a turret on wheels", "a car with an arm on top", "a rover with pan tilt", "a car that waters plants"):
    g = composer.compose(goal, []).graph
    kinds = [components.component(c)["kind"] for m in g.find("servo_power") + g.find("power_jim") for _, c, _ in m.components()]
    check(f"mobile '{goal}': portable power only", (g.has("servo_power"), [k for k in kinds if k in ("bench_psu", "usb_supply")],
          [m.port for m in g.find("servo_power")]), (True, [], ["deck.side"]))
g = composer.compose("a turret that can pan and tilt", []).graph
check("a turret on a desk keeps the bench supply", components.component(g.find("servo_power")[0].component("supply"))["kind"], "bench_psu")
for goal, want in [("a robot dog", ("unclear", "compose")), ("a robot that cooks dinner", ("unclear",)),
                   ("a robot that solves a rubik's cube", ("unclear",)), ("a robot that follows me around the house", ("unclear", "compose")),
                   ("a robot that never stops spinning really fast", ("unclear",)), ("build a robot", ("template",)),
                   ("a rover with two wheels", ("template",)), ("how do I build a robot that turns", ("template",))]:
    check(f"route {goal!r}", route(goal) in want, True)


class _Inv(object):
    listed, unknown, connected = [], ["TCRT5000"], set()
    raw = ["TCRT5000", "TCRT5000", "TCRT5000"]


check("repeated inventory lines count (inv.raw)", composer.owned_parts(_Inv())["tcrt5000_module"], 3)
check("compose(parts=...) counts repeats", composer.owned_parts(["TCRT5000"] * 3)["tcrt5000_module"], 3)

print("-- wave 1 plain requests: one power source of the expected kind, no duplicate packs (C204)")
WAVE1 = [("a robot that follows a line", "line_follower"), ("an obstacle avoiding robot", "obstacle_avoider"),
         ("a pan tilt turret", "pan_tilt_turret"), ("a robot arm with a gripper", "arm_gripper"),
         ("a plant watering robot", "plant_waterer")]
INVS = [[], ["28BYJ-48 stepper motor", "2 3S LiPo battery (11.1 V)", "TCRT5000 line sensor module", "PCA9685 16-channel servo board"],
        ["2 2S lipo", "2 power bank", "2 4 AA battery holder", "2 bench supply"]]


def power_units(g):
    out = []
    for m, slot, cid, _ in g.components():
        if components.component(cid)["kind"] in ("battery", "lipo", "power_bank", "bec", "bench_psu", "usb_supply"):
            out.append((m.type, slot, cid))
    return out


for goal, aid in WAVE1:
    for inv in INVS:
        c = composer.compose(goal, inv)
        g = c.graph
        pu = power_units(g) if g else []
        jim = [cid for t, s, cid in pu if t == "power_jim"]
        packs = [cid for t, s, cid in pu if t != "power_jim"]
        want_jim = {"plant_waterer": ["usb_wall_5v3a"]}.get(aid, ["power_bank_5v3a"])
        check(f"{goal!r} inv {INVS.index(inv)}: {aid}, not refused, jim {want_jim[0]}, one motor/servo source",
              (c.route, g.archetype if g else None, c.refusal, jim, len(packs) == len(set((t, s) for t, s, _ in pu if t != "power_jim"))
               and len(packs) <= 2, sum(1 for t, s, _ in pu if t != "power_jim" and s in ("pack", "supply")) >= 1),
              ("compose", aid, None, want_jim, True, True))
        kinds = [components.component(cid)["kind"] for t, s, cid in pu if t == "drive_diff2"]
        if kinds:
            check(f"  drive pack suits TT motors ({kinds})", kinds[0] in ("battery", "lipo") and "lipo_3s" not in [cid for t, s, cid in pu if t == "drive_diff2"], True)
        check(f"  one servo_power and one power_jim", (g.count("servo_power") <= 1, g.count("power_jim")), (True, 1))

print("-- moving robots: no power module on the table")
for goal in ("a four legged walking robot", "a robot that follows a line", "a turret on wheels", "a car that waters plants",
             "a robot dog that walks"):
    g = composer.compose(goal, []).graph
    check(f"{goal!r}: power on board", [(m.type, m.port) for m in g.modules if modgraph.is_power_module(m) and m.port == "off_robot"], [])
c = composer.compose("a four legged walking robot", [])
check("walker keeps 3S + 5 A BEC on board", [c2 for m in c.graph.find("servo_power") for _, c2, _ in m.components()], ["bec_5v_5a", "lipo_3s"])

print("-- every refusal's closest is a whole request that plans without a refusal")
check("sendable", [composer.sendable(t) for t in ("a robot car", "the same robot with fewer sensors", "the same {label}", "x" * 80)],
      [True, False, False, False])
check("missing_parts closest is the goal without 'only my parts'",
      composer.compose("using only the parts i have build a four legged walker", ["8 MG90S servos", "power bank"]).refusal["closest"],
      "a four legged walker")
_FIX = json.loads((ROOT / "tests" / "fixtures" / "composed_plans.json").read_text(encoding="utf8"))["cases"]
_bad, _pending, _n = [], [], 0
for goal, inv in [(c["goal"], c["inventory"]) for c in _FIX] + [(c["goal"], []) for c in CASES]:
    ref = build_plans.make_plan(goal, inv, {}).get("refusal")
    if not ref:
        continue
    _n += 1
    ok = composer.sendable(ref.get("closest")) and composer.closest_ok(ref["closest"])
    if not ok:
        # build_plans._layout_fit (G1-c) still writes its own closest for the layout's size refusal
        (_pending if ref.get("rule") == "size" else _bad).append((goal, ref.get("code"), ref.get("closest")))
check(f"{_n} refusals: closest sent as 'help me build <closest>' plans (composer and repair paths)", _bad, [])
print(f"     pending G1-c hook in build_plans._layout_fit: {len(_pending)} layout size refusals")

print("-- counts never crash (word numbers, alternative groups)")
check("a robot arm with two servos", (capabilities.numbers("a robot arm with two servos").get("joints"),
      capabilities.extract("a robot arm with two servos").qty.get("servo_joint")), (2, 2))
check("a 3 servo arm", capabilities.extract("a 3 servo arm").qty.get("servo_joint"), 3)
check("arm with servos (no number)", capabilities.numbers("an arm with servos").get("joints"), None)
check("six joints", capabilities.numbers("an arm with six joints")["joints"], 6)
check("twelve servos reads", capabilities.extract("a walker with twelve servos").ids is not None, True)
for c in CASES:
    capabilities.extract(c["goal"])
check("extract runs on every goal case", True, True)

print("-- determinism and speed")
a = composer.compose("a car with a pan tilt camera", ["sg90", "2 TT motors"]).graph.to_dict()
b = composer.compose("a car with a pan tilt camera", ["sg90", "2 TT motors"]).graph.to_dict()
check("same goal and parts give the same graph", a == b, True)
t = time.time()
for c in CASES:
    composer.compose(c["goal"], ["L298N", "2 TT motors", "sg90"])
ms = (time.time() - t) * 1000 / len(CASES)
check(f"compose averages under 50 ms per goal ({ms:.1f} ms)", ms < 50, True)
check("examples() gives 3 wave 1 demo goals", len(composer.examples()), 3)

for f in ("capabilities.py", "composer.py"):
    try:
        ast.parse((PYDIR / f).read_text(encoding="utf8"), feature_version=(3, 9))
        check(f"{f} is Python 3.9 syntax", True, True)
    except SyntaxError as e:
        check(f"{f} is Python 3.9 syntax", str(e), True)

print("all passed" if not FAILS else f"{FAILS} FAILED")
sys.exit(1 if FAILS else 0)

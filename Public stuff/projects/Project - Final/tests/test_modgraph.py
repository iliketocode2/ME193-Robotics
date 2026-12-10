"""Unit tests for unoq_app/python/modgraph.py (writeup/PLAN_general.md G1.3, G1-a).

    my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_modgraph.py"
"""

import ast
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PYDIR = ROOT / "unoq_app" / "python"
sys.path.insert(0, str(PYDIR))

import components  # noqa: E402
import modgraph  # noqa: E402
from modgraph import Graph, Module, Violation  # noqa: E402

FAILS = 0


def check(name, got, want):
    global FAILS
    ok = got == want
    FAILS += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name}")
    if not ok:
        print(f"     got:  {got}\n     want: {want}")


def rules_of(g):
    return sorted({v.rule for v in g.validate()})


def graph(*mids, source="composer"):
    g = Graph(source)
    for m in mids:
        g.add(m)
    return g


print("-- building")
g = graph("core_unoq", "power_jim", "chassis_car", "drive_diff2", "caster", "line_array")
check("ids in add order", [m.id for m in g.modules], ["m1", "m2", "m3", "m4", "m5", "m6"])
check("types()", g.types(), ["core_unoq", "power_jim", "chassis_car", "drive_diff2", "caster", "line_array"])
check("Module fields", isinstance(g.modules[0], Module) and g.modules[0].label == "jim (Arduino UNO Q)", True)
check("default params", g.find("line_array")[0].params, {"n": 3})
check("qty from a param: 3 line sensors", g.find("line_array")[0].slots["sensor"], ["tcrt5000_module"] * 3)
check("qty 2 motors, 1 driver", (g.find("drive_diff2")[0].qty("motor"), g.find("drive_diff2")[0].qty("driver")), (2, 1))
check("component(slot)", g.find("drive_diff2")[0].component("driver"), "maker_drive")
check("nothing owned without an owns callback", any(o for _, _, _, o in g.components()), False)
check("supply_rail copied to rail", g.find("line_array")[0].rail, "logic3")
check("jim on deck.top under the car plate", (g.modules[0].port, g.modules[0].parent), ("deck.top", "m3"))
check("line array on chassis.front_under", (g.find("line_array")[0].port, g.find("line_array")[0].parent), ("chassis.front_under", "m3"))
check("chassis has no port", (g.find("chassis_car")[0].port, g.find("chassis_car")[0].parent), (None, None))
check("a full line follower validates", g.validate(), [])

print("-- ports resolve as modules arrive")
g = Graph()
core = g.add("core_unoq")
check("deck.top not offered yet: kept as first ports_in, no parent", (core.port, core.parent), ("deck.top", None))
check("validate reports the port", "port" in rules_of(g), True)
g.add("chassis_base")
check("parent found once the base arrives", core.parent, g.find("chassis_base")[0].id)
sp = g.add("servo_power")
check("off_robot first in ports_in wins, no parent", (sp.port, sp.parent), ("off_robot", None))
arm = g.add("arm_ndof")
grip = g.add("gripper")
check("gripper on the arm tip", (grip.port, grip.parent), ("arm.tip", arm.id))
pin = g.add("sense_imu", port="off_robot")
check("explicit port kept", (pin.port, pin.port_auto), ("off_robot", False))
check("offered() maps ports to first offerer", g.offered()["arm.tip"], arm.id)

print("-- reserved keywords and params")
g = Graph()
m = g.add("arm_ndof", n=2, slots={"servo": ["mg90s", "sg90"]}, why="test", rail="servo5")
check("params from kwargs", (m.params["n"], m.params["link_mm"]), (2, 80))
check("slot override (list)", m.slots["servo"], ["mg90s", "sg90"])
check("why and rail", (m.why, m.rail), ("test", "servo5"))
m2 = g.add("pan_tilt", slots={"servo": "mg90s"})
check("slot override (one id, qty times)", m2.slots["servo"], ["mg90s", "mg90s"])
g.set_param(m.id, "n", 4)
check("set_param n=4 grows the servo slot, keeps choices", g.get(m.id).slots["servo"], ["mg90s", "sg90", "mg90s", "mg90s"])
g.set_param(m.id, "n", 2)
check("set_param n=2 shrinks it", g.get(m.id).slots["servo"], ["mg90s", "sg90"])
g.set_component(m.id, "servo", "mg996r", index=0)
check("set_component one unit", g.get(m.id).slots["servo"], ["mg996r", "sg90"])
g.set_component(m.id, "servo", "sg90")
check("set_component all units", g.get(m.id).slots["servo"], ["sg90", "sg90"])
check("per_joint defaults", Graph().add("arm_ndof").slots["servo"], ["mg996r", "mg996r", "mg90s"])

print("-- picker and owns")
owned = {"mg90s"}
g = Graph(picker=lambda mt, slot, sdef, qty, params: ["mg90s"] * qty if "servo" in sdef["kinds"] else [sdef["default"]] * qty,
          owns=lambda c: c in owned)
m = g.add("pan_tilt")
check("picker chooses, owns flags", (m.slots["servo"], m.owned["servo"]), (["mg90s", "mg90s"], [True, True]))
check("Module.components()", m.components(), [("servo", "mg90s", True), ("servo", "mg90s", True)])

print("-- optional slot (servo_power pack only with a BEC)")
check("bench supply: no pack", list(Graph().add("servo_power").slots), ["supply"])
check("BEC: pack added", Graph().add("servo_power", slots={"supply": "bec_5v_5a"}).slots,
      {"supply": ["bec_5v_5a"], "pack": ["lipo_2s"]})

print("-- validate: grammar")
g = graph("core_unoq", "power_jim", "chassis_car", "drive_diff2")
check("drive without caster: requires", [(v.rule, v.detail) for v in g.validate()], [("requires", "caster")])
g = graph("core_unoq", "power_jim", "chassis_car", "chassis_base")
check("car and base plates: excludes + one_chassis", rules_of(g), ["excludes", "one_chassis"])
g = graph("core_unoq", "power_jim", "chassis_base", "pan_tilt", "servo_power")
g.add("pan_tilt")
check("two pan-tilt heads: max_per_robot and count_repair", rules_of(g), ["max_per_robot", "servo_board"])
g = graph("core_unoq", "power_jim", "chassis_car", "line_array")
check("line array without a drive: requires_any", rules_of(g), ["requires_any"])
g = graph("core_unoq", "power_jim", "chassis_base", "arm_ndof", "servo_board", "servo_power")
g.find("arm_ndof")[0].params["n"] = 9
check("param out of range", rules_of(g), ["param_range"])
g = graph("core_unoq", "power_jim", "chassis_base", "pan_tilt", "servo_power")
g.find("pan_tilt")[0].slots["servo"][0] = "tt_motor"
check("wrong kind in a slot", rules_of(g), ["slot_kind"])

print("-- validate: rules table")
check("no jim: one_jim", "one_jim" in rules_of(graph("power_jim", "chassis_base")), True)
check("two jims: one_jim", "one_jim" in rules_of(graph("core_unoq", "core_unoq", "power_jim", "chassis_base")), True)
check("no power: one_jim_power", "one_jim_power" in rules_of(graph("core_unoq", "chassis_base")), True)
g = graph("core_unoq", "power_jim", "chassis_car", "drive_diff2", "caster", "drive_lego")
check("two drives: one_locomotion", "one_locomotion" in rules_of(g), True)
g = graph("core_unoq", "power_jim", "chassis_base", "arm_ndof", "gripper", "servo_board", "servo_power")
g.find("gripper")[0].port = "base.center"
g.find("gripper")[0].port_auto = False
check("gripper off the tip: gripper_on_arm", rules_of(g), ["gripper_on_arm"])
g = graph("core_unoq", "power_jim", "chassis_car", "drive_diff2", "caster")
g.find("power_jim")[0].port, g.find("power_jim")[0].port_auto = "deck.top", False
check("power bank up on the deck: heavy_low", rules_of(g), ["heavy_low"])
g = graph("core_unoq", "power_jim", "chassis_base", "servo_joint", "servo_power")
g.find("servo_joint")[0].rail = "logic5"
check("composed servo on jim's 5V: no_servo_on_5vsys", rules_of(g), ["no_servo_on_5vsys"])
g = graph("core_unoq", "power_jim", "chassis_base", "servo_joint", source="template")
g.find("servo_joint")[0].rail = "logic5"
check("template's one SG90 on jim's 5V is allowed", g.validate(), [])
g.add("servo_joint", rail="logic5")
check("template's two servos on jim's 5V are not", "no_servo_on_5vsys" in rules_of(g), True)
g = graph("core_unoq", "power_jim", "chassis_base", "pan_tilt")
check("servos without servo power: servo_supply", rules_of(g), ["servo_supply"])
g = graph("core_unoq", "power_jim", "chassis_base", "arm_ndof", "gripper", "servo_power")
check("4 servos without a PCA9685: servo_board", rules_of(g), ["servo_board"])
g = Graph()
g.add("core_unoq")
g.add("power_jim", slots={"source": "lipo_2s"})
g.add("chassis_base")
check("2S LiPo on VIN: jim_vin_7v", rules_of(g), ["jim_vin_7v"] if components.component("lipo_2s")["power"]["v"][0] < 7.0 else [])
g = Graph()
g.add("core_unoq")
g.add("power_jim", slots={"source": "lipo_3s"})
g.add("chassis_base")
check("3S LiPo on VIN is fine", g.validate(), [])
check("unknown rule kinds are skipped", graph("core_unoq", "power_jim", "chassis_base").validate(
    [{"id": "x", "kind": "supply_current", "why": ""}, {"id": "y", "kind": "nope"}]), [])
check("Violation fields", Violation._fields, ("rule", "module", "why", "detail"))

print("-- loads, servos, copy, remove")
g = graph("core_unoq", "power_jim", "chassis_base", "arm_ndof", "gripper", "servo_board", "servo_power")
check("servos()", [c for _, _, c in g.servos()], ["mg996r", "mg996r", "mg90s", "sg90"])
check("loads(): servos on servo5", sorted({r for _, c, r in g.loads() if components.component(c)["kind"] == "servo"}), ["servo5"])
c = g.copy()
c.find("arm_ndof")[0].params["n"] = 2
c.add("sense_imu")
check("copy is independent", (g.find("arm_ndof")[0].params["n"], g.has("sense_imu"), c.has("sense_imu")), (3, False, True))
check("copy keeps ids going", c.find("sense_imu")[0].id, "m8")
tip = g.find("gripper")[0]
g.remove(g.find("arm_ndof")[0].id)
check("remove clears children's parent", tip.parent, None)
check("to_dict is JSON-able", __import__("json").loads(__import__("json").dumps(g.to_dict()))["modules"][0]["type"], "core_unoq")

print("-- moving robots carry their power (power_on_robot)")
g = graph("core_unoq", "power_jim", "chassis_base", "leg_2dof", "servo_board")
sp = g.add("servo_power", slots={"supply": "bec_5v_5a", "pack": "lipo_3s"})
check("walker: servo power rides on the robot", (g.is_mobile(), sp.port != "off_robot", g.validate()), (True, True, []))
sp.port, sp.port_auto = "off_robot", False
check("walker with a tethered pack: power_on_robot", rules_of(g), ["power_on_robot"])
g = graph("core_unoq", "power_jim", "chassis_base", "pan_tilt", "servo_power")
check("a desk turret may keep its supply off the robot", (g.is_mobile(), g.find("servo_power")[0].port), (False, "off_robot"))
check("power modules", sorted(m.type for m in g.modules if modgraph.is_power_module(m)), ["power_jim", "servo_power"])

print("-- every archetype as a plain graph validates (same as tests/test_modules.py)")
for aid, a in components.archetypes().items():
    gg = Graph("template" if a.get("template") else "composer")
    params, slots = a.get("params") or {}, a.get("slots") or {}
    for mid in a["modules"]:
        mp = {k.split(".", 1)[1]: v for k, v in params.items() if k.startswith(mid + ".")}
        so = {k.split(".", 1)[1]: v for k, v in slots.items() if k.startswith(mid + ".")}
        for _ in range((a.get("instances") or {}).get(mid, 1)):
            gg.add(mid, slots=so, **mp)
    for mid, rail in (a.get("rail_overrides") or {}).items():
        for mm in gg.find(mid):
            mm.rail = rail
    check(f"{aid}: validate() == []", gg.validate(), [])

try:
    ast.parse((PYDIR / "modgraph.py").read_text(encoding="utf8"), feature_version=(3, 9))
    check("modgraph.py is Python 3.9 syntax", True, True)
except SyntaxError as e:
    check("modgraph.py is Python 3.9 syntax", str(e), True)

print("all passed" if not FAILS else f"{FAILS} FAILED")
sys.exit(1 if FAILS else 0)

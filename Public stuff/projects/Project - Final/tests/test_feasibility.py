"""Feasibility checks and repairs (writeup/PLAN_general.md G1.5, G1.6, G1.9).

    my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_feasibility.py"

Both worked examples from the plan (drive_torque on a 0.8 kg car; servo_hold for "an arm that lifts
a can of soda"); each check's pass and fail edge (+-1 % around the limit); runtime and tipping
formulas against hand calculations; the repair table and the bounded repair loop; refusals.
"""

import ast
import contextlib
import copy
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "unoq_app" / "python"))

import components  # noqa: E402
import feasibility as F  # noqa: E402
import modgraph  # noqa: E402
import repair as R  # noqa: E402

FAILS = 0


def check(name, got, want):
    global FAILS
    ok = got == want
    FAILS += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name}")
    if not ok:
        print(f"     got:  {got}\n     want: {want}")


def near(x, y, tol=1e-3):
    return x is not None and abs(x - y) <= tol


@contextlib.contextmanager
def patched(fn):
    """change the cached components.json in memory for one test, then restore it"""
    data = components.load()
    saved = copy.deepcopy(data)
    try:
        fn(data)
        yield
    finally:
        data.clear()
        data.update(saved)


def graph(*mods, **kw):
    g = modgraph.Graph(kw.pop("source", "composer"))
    for m in ("core_unoq", "power_jim") + tuple(kw.pop("base", ("chassis_car",))):
        g.add(m)
    for m in mods:
        if isinstance(m, tuple):
            g.add(m[0], **m[1])
        else:
            g.add(m)
    for k, v in kw.items():
        setattr(g, k, v)
    return g


def lv(report, cid):
    c = report.get(cid)
    return c.level if c else None


PH = F.physics()
COMPS = components.load()["components"]


def car(mass_g=None, driver="maker_drive", pack=None, **kw):
    slots = {"driver": driver}
    if pack:
        slots["pack"] = pack
    g = graph(("drive_diff2", {"slots": slots}), "caster")
    if mass_g is not None:
        g.numbers = {"mass_g": mass_g}
    for k, v in kw.items():
        setattr(g, k, v)
    return g


print("-- worked example 1: drive_torque, 0.8 kg car on 65 mm TT wheels")
f = F.drive_force_n(0.8)
check("F = 0.8 * 9.81 * (0.03 + sin 5 deg) + 0.8 * 0.5 = 1.32 N", round(f, 2), 1.32)
tau_nm = f / 2 * 0.0325
check("per motor 0.66 N * 0.0325 m = 0.0215 N*m", round(tau_nm, 4), 0.0214)
check("= 0.22 kg*cm", round(F.drive_torque_kgcm(0.8, 65, 2), 2), 0.22)
check("limit 0.3 x TT stall 0.8 kg*cm at 6 V = 0.24", round(PH["drive_stall_frac"] * F.motor_stall_kgcm("tt_motor", 6.0), 3), 0.24)
r = F.check(car(800))
c = r.get("drive_torque_m4")
check("pack sagged under load (4 x AA: 4.8 V): stall 0.64, WARN above 0.3 x = 0.192, FAIL above 0.5 x = 0.32; 0.8 kg warns",
      (c.level, round(c.value, 3), c.limit, c.numbers["warn_at"]), ("warn", 0.219, 0.32, 0.192))
check("drive fractions are the named constants (0.3 warn, 0.5 fail)", (F.DRIVE_WARN_FRAC, F.DRIVE_FAIL_FRAC), (0.3, 0.5))
check("its numbers name the inputs", (c.numbers["mass_g"], c.numbers["wheel_d_mm"], c.numbers["n_motors"], c.numbers["motor_v"]),
      (800.0, 65.0, 2, 4.8))
check("its reason says so in plain words", ("with the pack sagged to 4.8 V" in c.why, "slows on carpet or ramps" in c.why), (True, True))
r = F.check(car(1300))
check("at 1.3 kg it fails (0.355 > 0.32)", (lv(r, "drive_torque_m4"), round(r.get("drive_torque_m4").value, 3)), ("fail", 0.355))
res = R.run(car(1300))
check("repair can't lighten the car: it suggests lighter parts and refuses with the numbers",
      (res.repairs, [s["suggest"] for s in res.suggest], res.refusal["code"], res.refusal["rule"]),
      ([], ["lighter parts (a smaller pack or power bank)"], "physics", "drive_torque_m4"))
check("the refusal reason carries the computed torque and limit", ("needs 0.36 kg·cm" in res.refusal["reason"],
      "give 0.32" in res.refusal["reason"]), (True, True))
per_kg = F.drive_torque_kgcm(1.0, 65, 2)
c1 = F.check(car(1000)).get("drive_torque_m4")
m_fail, m_warn = c1.limit / per_kg, c1.numbers["warn_at"] / per_kg
check("drive_torque fail edge: 0.99 x the limit mass warns", lv(F.check(car(m_fail * 990)), "drive_torque_m4"), "warn")
check("drive_torque fail edge: 1.01 x fails", lv(F.check(car(m_fail * 1010)), "drive_torque_m4"), "fail")
check("drive_torque warn edge: 0.99 x the warn mass is ok", lv(F.check(car(m_warn * 990)), "drive_torque_m4"), "ok")
check("drive_torque warn edge: 1.01 x warns", lv(F.check(car(m_warn * 1010)), "drive_torque_m4"), "warn")
r = F.check(car())
_parts = sum(COMPS[c].get("mass_g") or 0 for v in F._pins.view(car()) for ids in v.slots.values() for c in ids)
_printed = sum(F.printed_g(v) for v in F._pins.view(car()))
check("without a stated mass: bought parts (366.2 g) + printed parts", (round(_parts, 1), r.get("drive_torque_m4").numbers["mass_g"]),
      (366.2, round(366.2 + _printed, 1)))
check("printed parts weigh something (plate, motor mounts, tray, posts)", _printed > 0, True)
g = car()
g.numbers = {"payload_g": 2000}
c = F.check(g).get("drive_torque_m4")
check("'a rover that weighs 2 kilograms' (numbers.payload_g) adds to the drive mass and fails",
      (c.numbers["mass_g"], c.numbers["mass_from"], c.level), (round(2366.2 + _printed, 1), "parts + load 2000 g", "fail"))
check("an L298N lowers the motor voltage: V = min(4.8 - 2, 6) = 2.8 V", F.check(car(800, "l298n")).get("drive_torque_m4").numbers["motor_v"], 2.8)


print("-- worked example 2: servo_hold, 'an arm that lifts a can of soda'")


def arm(servos=("mg996r", "mg996r", "mg996r"), payload=350, link=75, link_g=20, reach=None, gripper=False, **kw):
    """core, power, a 16 x 12 base, then the arm as m4 (+ gripper), PCA9685 and a 5 A supply"""
    g = modgraph.Graph()
    g.add("core_unoq")
    g.add("power_jim")
    g.add("chassis_base", plate=[16, 12])
    g.add("arm_ndof", n=len(servos), link_mm=link, payload_g=payload, link_g=link_g, slots={"servo": list(servos)})
    if gripper:
        g.add("gripper")
    g.add("servo_board")
    g.add("servo_power", slots={"supply": "bench_psu_5v_5a"})
    if reach is not None:
        g.numbers = {"reach_mm": reach}
        g.set_param("m4", "reach_mm", reach)
    for k, v in kw.items():
        setattr(g, k, v)
    return g


items = F.arm_items(1, 3, 75, 350, [55, 55, 55], link_g=20)
check("tau = 0.35*15 + 0.04*7.5 + 0.055*7.5 = 5.96 kg*cm (two 20 g links = one 40 g link at L/2)",
      round(F.hold_torque_kgcm(items), 2), 5.96)
r = F.check(arm())
c = r.get("servo_hold_m4_1")
check("the shoulder needs >= 12 kg*cm, the MG996R gives 9.4: fail",
      (c.level, round(c.value, 1), c.limit, c.numbers["joint"], c.code), ("fail", 11.9, 9.4, "shoulder", "payload"))
check("the elbow holds (2 x 2.7 = 5.4 <= 9.4)", (lv(r, "servo_hold_m4_2"), round(r.get("servo_hold_m4_2").value, 2)), ("ok", 5.4))
res = R.run(arm())
c = res.report.get("servo_hold_m4_1")
check("repair shortens the reach to 10 cm (tau 4.0, needs 8.0 <= 9.4)",
      (res.repairs[0]["did"], round(c.numbers["tau"], 1), round(c.value, 1), c.level), ("shortened the reach to 10 cm", 4.0, 8.0, "ok"))
check("and says so in assumptions", res.graph.assumptions[0], "reach about 10 cm (shortened so the shoulder holds the load)")
check("the repairs are recorded on the graph (then the base is clamped: 350 g held 10 cm out tips it)",
      [x["rule"] for x in res.graph.repairs], ["servo_hold", "tipping"])
check("the clamp is said in plain words and ends feasible", (res.repairs[1]["did"], "would tip" in res.repairs[1]["why"], res.report.ok,
      lv(res.report, "tipping_arm_m4")), ("clamp the base to the desk", True, True, "warn"))
check("the input graph isn't changed", arm().get("m4").params["link_mm"], 75)
res = R.run(arm(reach=150))
check("when the user fixed the reach it refuses with code payload and the numbers",
      (res.repairs, res.refusal["code"], res.refusal["rule"]), ([], "payload", "servo_hold_m4_1"))
check("refusal reason", res.refusal["reason"],
      "the shoulder servo would need 11.93 kg·cm to hold 350 g at 150 mm; the strongest servo I know gives 9.4 kg·cm (%s)"
      % COMPS["mg996r"]["label"])
check("refusal closest", res.refusal["closest"], components.numeric_refusal("payload")["closest"])
check("a stated reach sets the link length (reach / (n - 1))", F.arm_link_mm([v for v in F._pins.view(arm(reach=150)) if v.id == "m4"][0]), 75.0)

print("-- servo_hold edges and the SG90 -> MG90S -> MG996R chain")


def payload_for(need_kgcm, link=75):
    """payload g that makes the shoulder need exactly need_kgcm (tau is linear in the payload)"""
    t0 = F.hold_torque_kgcm(F.arm_items(1, 3, link, 0, [55, 55, 55], link_g=20))
    return (need_kgcm / PH["servo_sf"] - t0) / (2 * link / 10.0) * 1000.0


p_edge = payload_for(9.4)
check("servo_hold edge: 0.99 x the limit passes", lv(F.check(arm(payload=payload_for(9.4 * 0.99))), "servo_hold_m4_1"), "ok")
check("servo_hold edge: 1.01 x the limit fails", lv(F.check(arm(payload=payload_for(9.4 * 1.01))), "servo_hold_m4_1"), "fail")
g = arm(servos=("sg90", "sg90", "sg90"), payload=50, link=60, link_g=0)
res = R.run(g)
check("SG90 shoulder that needs 1.31 kg*cm -> MG90S (1.8), not MG996R",
      ([x["did"] for x in res.repairs if x["rule"] == "servo_hold"], res.graph.get("m4").slots["servo"]),
      (["%s -> %s at the shoulder" % (COMPS["sg90"]["label"], COMPS["mg90s"]["label"])], ["sg90", "mg90s", "sg90"]))
g = arm(servos=("sg90", "sg90", "sg90"), payload=55, link=80, link_g=0)
res = R.run(g)
check("SG90 shoulder that needs 1.9 kg*cm -> MG996R (MG90S's 1.8 isn't enough)", res.graph.get("m4").slots["servo"][1], "mg996r")
g = arm(servos=("sg90", "sg90", "sg90"), payload=55, link=80, link_g=0, owned_only=True, owns=lambda c: c == "sg90")
res = R.run(g)
check("owned-only: no swap to a servo the user lacks; shorten instead",
      (res.graph.get("m4").slots["servo"], [x["did"] for x in res.repairs]), (["sg90", "sg90", "sg90"], ["shortened the reach to 10 cm"]))
g = arm(servos=("sg90", "sg90", "sg90"), payload=55, link=80, link_g=0, fixed={"m4.servo"})
res = R.run(g)
check("a servo the user asked for isn't swapped (fixed)", res.graph.get("m4").slots["servo"], ["sg90", "sg90", "sg90"])

g = arm(servos=("mg996r", "mg996r", "mg90s"), payload=50, link=80, link_g=0)
g.get("m3").params["plate"] = [10, 8]
g.numbers = {"plate": [10, 8]}
res = R.run(g)
check("a plate the user stated isn't widened for tipping (50 g at 16 cm is stable on 10 x 8)",
      (res.graph.get("m3").params["plate"], [x["did"] for x in res.repairs], res.report.ok), ([10, 8], [], True))
g = arm(servos=("mg996r", "mg996r", "mg996r"), payload=200, link=80, link_g=0)
g.get("m3").params["plate"] = [10, 8]
g.numbers = {"plate": [10, 8]}
res = R.run(g)
check("200 g at 16 cm on the stated 10 x 8 plate: clamp to the desk, the plate stays",
      (res.graph.get("m3").params["plate"], [x["did"] for x in res.repairs], res.report.ok), ([10, 8], ["clamp the base to the desk"], True))
print("-- payload_limit edges")
check("payload 500 g passes payload_limit", lv(F.check(arm(payload=500)), "payload_limit"), "ok")
check("payload 505 g (+1 %) fails payload_limit", lv(F.check(arm(payload=505)), "payload_limit"), "fail")

print("-- rail currents (servo supply: running + the largest stall step)")
arch = components.archetypes()


def from_arch(aid, **slots):
    a = arch[aid]
    g = modgraph.Graph("template" if a.get("template") else "composer")
    inst = a.get("instances", {})
    for mid in [m for m in a["modules"] for _ in range(inst.get(m, 1))]:
        params = {k.split(".", 1)[1]: v for k, v in a.get("params", {}).items() if k.startswith(mid + ".")}
        sl = {k.split(".", 1)[1]: v for k, v in dict(a.get("slots", {}), **slots).items() if k.startswith(mid + ".")}
        kw = dict(params)
        if sl:
            kw["slots"] = sl
        rail = a.get("rail_overrides", {}).get(mid)
        if rail:
            kw["rail"] = rail
        g.add(mid, **kw)
    return g


for aid in arch:
    r = F.check(from_arch(aid))
    check(f"archetype {aid}: no check fails", [c.id for c in r.fails()], [])
check("warnings: the servo template (its servo on jim's 5V) and the TT cars (both wheels jammed)",
      {aid: sorted(c.id for c in F.check(from_arch(aid)).warns()) for aid in arch if F.check(from_arch(aid)).warns()},
      {"servo_wave": ["no_power_on_5vsys"], "car_tt": ["motor_stall_together"], "line_follower": ["motor_stall_together"],
       "obstacle_avoider": ["motor_stall_together"], "walker_4leg": ["servo_stall_together"]})
r = F.check(from_arch("arm_gripper", **{"servo_power.supply": "bench_psu_5v"}))
c = r.get("rail_current_servo5")
check("arm on a 3 A supply fails: 2.15 A running + one 1.6 A stall step = 3.75 A (as test_modules)",
      (c.level, c.value, c.limit, c.numbers["running"], c.numbers["largest_step"]), ("fail", 3.75, 3.0, 2.15, 1.6))
res = R.run(from_arch("arm_gripper", **{"servo_power.supply": "bench_psu_5v"}))
check("repair: a bench supply grows to the 5 A one", [x["did"] for x in res.repairs],
      ["%s -> %s" % (COMPS["bench_psu_5v"]["label"], COMPS["bench_psu_5v_5a"]["label"])])
with patched(lambda d: d["components"]["bench_psu_5v_5a"]["out"].__setitem__("i_max", 3.75 * 1.01)):
    check("servo supply edge: limit 1.01 x 3.75 A passes", lv(F.check(from_arch("arm_gripper")), "rail_current_servo5"), "ok")
with patched(lambda d: d["components"]["bench_psu_5v_5a"]["out"].__setitem__("i_max", 3.75 * 0.99)):
    check("servo supply edge: limit 0.99 x 3.75 A fails", lv(F.check(from_arch("arm_gripper")), "rail_current_servo5"), "fail")
with patched(lambda d: d["components"]["bench_psu_5v_5a"]["out"].__setitem__("i_max", 3.85 * 0.99)):
    r = F.check(from_arch("arm_gripper"))
    check("load joints + gripper stalling together (3.85 A) beyond the supply only WARNs",
          (lv(r, "servo_stall_together"), lv(r, "rail_current_servo5"), r.ok), ("warn", "ok", True))
pt = from_arch("pan_tilt_turret")
pt.remove(pt.find("servo_power")[0].id)
r = F.check(pt)
check("servos without a servo_power module fail servo_supply", (lv(r, "servo_supply"), r.get("servo_supply").code), ("fail", "power"))
res = R.run(pt)
check("repair adds a bench supply to a desk build", [x["did"] for x in res.repairs], ["added a %s" % COMPS["bench_psu_5v"]["label"]])
mv = graph("caster", "drive_diff2", "pan_tilt")
res = R.run(mv)
check("on a moving robot it adds a BEC with its pack", (res.graph.find("servo_power")[0].slots, res.report.ok),
      ({"supply": ["bec_5v_3a"], "pack": ["lipo_2s"]}, True))
r = F.check(from_arch("car_tt"))
c = r.get("rail_current_usb_c")
check("USB-C: jim's 1.0 A budget + its loads, against 3 A", (c.value, c.limit, c.level), (1.0, 3.0, "ok"))
with patched(lambda d: d["components"]["unoq"]["rails"].__setitem__("board_load_a", 3.0 * 1.01)):
    check("USB-C edge: 1.01 x 3 A fails", lv(F.check(from_arch("car_tt")), "rail_current_usb_c"), "fail")
with patched(lambda d: d["components"]["unoq"]["rails"].__setitem__("board_load_a", 3.0 * 0.99)):
    check("USB-C edge: 0.99 x 3 A passes", lv(F.check(from_arch("car_tt")), "rail_current_usb_c"), "ok")
g = graph("sense_ultrasonic", "sense_ultrasonic")
lim5 = components.rails()["v5_sys_spare"]["i_max"]
with patched(lambda d: d["components"]["hc_sr04"]["needs"]["supply"].__setitem__("i_peak", lim5 / 2 * 1.01)):
    check("logic5 edge: two sensors at 1.01 x half the spare fail", lv(F.check(g), "rail_current_logic5"), "fail")
with patched(lambda d: d["components"]["hc_sr04"]["needs"]["supply"].__setitem__("i_peak", lim5 / 2 * 0.99)):
    check("logic5 edge: 0.99 x passes", lv(F.check(g), "rail_current_logic5"), "ok")

print("-- jim's power and jim's 5V pin")
r = F.check(from_arch("servo_wave"))
c = r.get("no_power_on_5vsys")
check("servo template: its one SG90 on jim's 5V is a WARN with the 470 uF advice, counted on USB-C",
      (c.level, "470" in c.why, r.get("rail_current_usb_c").value), ("warn", True, 1.65))
g = graph("servo_joint", base=("chassis_base",))
g.get("m4").rail = "logic5"
r = F.check(g)
check("the same servo in a composed plan fails", lv(r, "no_power_on_5vsys"), "fail")
res = R.run(g)
check("repair moves it to servo5 and adds a supply", ([x["rule"] for x in res.repairs], res.graph.get("m4").rail, res.report.ok),
      (["servo_power", "servo_power"], "servo5", True))
g = graph()
g.set_component("m2", "source", "lipo_2s")
c = F.check(g).get("jim_power")
check("a 2S LiPo on VIN fails (6.0 V < 7.0 V)", (c.level, c.value, c.limit), ("fail", 6.0, 7.0))
res = R.run(g)
check("repair puts jim back on the power bank", (res.graph.get("m2").component("source"), res.report.ok),
      (components.load()["defaults"]["power"], True))
g = graph()
g.set_component("m2", "source", "lipo_3s")
check("a 3S LiPo (9.0 V) on VIN passes", lv(F.check(g), "jim_power"), "ok")
check("jim_present: exactly one jim", lv(F.check(modgraph.Graph()), "jim_present"), "fail")

print("-- motor drivers")
r = F.check(car())
check("Maker Drive with TT motors: 1.5 A stall <= 1.5 A peak per channel", (lv(r, "driver_current_m4"), r.get("driver_current_m4").value), ("ok", 1.5))
with patched(lambda d: d["components"]["tt_motor"]["mech"].__setitem__("stall_a", [1.1, 1.5 * 1.01])):
    r = F.check(car())
    check("driver_current edge: 1.01 x the peak fails", lv(r, "driver_current_m4"), "fail")
    res = R.run(car())
    check("repair: Maker Drive -> TB6612", [x["did"] for x in res.repairs],
          ["%s -> %s" % (COMPS["maker_drive"]["label"], COMPS["tb6612_sparkfun"]["label"])])
with patched(lambda d: d["components"]["tt_motor"]["mech"].__setitem__("stall_a", [1.1, 1.5 * 0.99])):
    check("driver_current edge: 0.99 x passes", lv(F.check(car()), "driver_current_m4"), "ok")
r = F.check(car(driver="l298n"))
c = r.get("driver_drop_m4")
check("L298N on 4 x AA: 4.8 - 2 = 2.8 V < the TT's 3 V", (c.level, c.value, c.limit), ("fail", 2.8, 3.0))
res = R.run(car(driver="l298n"))
check("repair prefers a driver without the drop", (res.graph.get("m4").component("driver"), res.report.ok), ("maker_drive", True))
res = R.run(car(driver="l298n", fixed={"m4.driver"}))
check("a driver the user named stays; the refusal names the drop and suggests a 2S pack first",
      (res.refusal["rule"], [s["suggest"] for s in res.suggest][0]), ("driver_drop_m4", "a 2S LiPo pack for the motors"))
with patched(lambda d: d["components"]["aa4_keystone_2477"]["power"].__setitem__("v", [5.0 * 1.01, 6.4])):
    check("driver_drop edge: pack min 1.01 x 5.0 V passes", lv(F.check(car(driver="l298n")), "driver_drop_m4"), "ok")
with patched(lambda d: d["components"]["aa4_keystone_2477"]["power"].__setitem__("v", [5.0 * 0.99, 6.4])):
    check("driver_drop edge: pack min 0.99 x 5.0 V fails", lv(F.check(car(driver="l298n")), "driver_drop_m4"), "fail")

print("-- pins, servos and I2C through the checks")
g = graph("servo_joint", "servo_joint", "servo_joint", base=("chassis_base",))
r = F.check(g)
check("three software servos fail servo_count and pins_enough", (lv(r, "servo_count"), lv(r, "pins_enough")), ("fail", "fail"))
res = R.run(g)
check("repair adds the PCA9685 and a servo supply", (sorted({x["rule"] for x in res.repairs}), res.report.ok), (["servo_board", "servo_power"], True))
g = graph("sense_imu", "sense_imu", "sense_imu", base=("chassis_base",))
res = R.run(g)
check("three MPU-6050s: i2c_addresses fails and it refuses i2c_clash",
      (lv(res.report, "i2c_addresses"), res.refusal["code"], "0x68" in res.refusal["reason"]), ("fail", "i2c_clash", True))
g = graph("caster", "drive_diff2", ("line_array", {"n": 5}), "sense_soil", "sense_soil")
res = R.run(g)
check("7 ADC signals refuse too_many_signals with the count",
      (res.refusal["code"], res.refusal["reason"]), ("too_many_signals", "it needs 7 analog (ADC) pins and jim has 6 free"))
with patched(lambda d: d["components"]["unoq"]["pin_prefs"].__setitem__("adc", ["A0"])
             or [d["components"]["unoq"]["pins"][p]["caps"].remove("adc") for p in ("A1", "A2", "A3", "A4", "A5")]):
    res = R.run(graph("sense_soil", "sense_soil", base=("chassis_base",)))
    check("one pin short reads in the singular", res.refusal["reason"], "it needs 2 analog (ADC) pins and jim has 1 free")
fixed = F._pins.allocate_full(graph("sense_ultrasonic"))
bad = F._pins.Allocation({"A0": "m4.ECHO", "D7": "m4.TRIG"}, {"m4": {"ECHO": "A0", "TRIG": "D7"}}, {}, {}, [])
r = F.check(graph("sense_ultrasonic"), alloc=bad)
check("logic_levels: an echo wired to A0 fails", (lv(r, "logic_levels"), r.get("logic_levels").numbers["bad"]),
      ("fail", ["m4.ECHO (5.0 V) on A0, not 5 V tolerant"]))
check("the allocator's own pins pass logic_levels", lv(F.check(graph("sense_ultrasonic"), alloc=fixed), "logic_levels"), "ok")
bad_d = F._pins.Allocation({"A0": "m4.ECHO", "D7": "m4.TRIG"}, {"m4": {"ECHO": "A0", "TRIG": "D7"}}, {}, {}, ["m4.ECHO"])
check("with a divider row the same wiring passes", lv(F.check(graph("sense_ultrasonic"), alloc=bad_d), "logic_levels"), "ok")
g = graph("sense_ultrasonic")
with patched(lambda d: d["components"]["unoq"]["pin_prefs"].__setitem__("v5_in", [])
             or [d["components"]["unoq"]["pins"][p].__setitem__("v5_tolerant", False) for p in d["components"]["unoq"]["pins"]]):
    res = R.run(g)
    check("no 5 V tolerant pin: repair adds divider rows, then it fits", ([x["rule"] for x in res.repairs], res.report.ok,
          res.report.alloc.dividers), (["logic_levels"], True, ["m4.ECHO"]))

print("-- tipping (layout.js stability model, arm parts at full reach) and runtime formulas")
check("a_tip = g d / h: 9.81 * 40 / 50 = 7.848 m/s^2", round(F.tip_accel(40, 50), 3), 7.848)
check("hull margin: centre of a 10 x 10 square is 5 mm in, a point outside is negative",
      (round(F._hull_margin([[0, 0], [10, 0], [10, 10], [0, 10]], 5, 5), 3), F._hull_margin([[0, 0], [10, 0], [10, 10], [0, 10]], 12, 5) < 0),
      (5.0, True))
ga = arm(servos=("mg996r", "mg996r", "mg996r"), payload=50, link=50, link_g=15)
v = [x for x in F._pins.view(ga) if x.id == "m4"][0]
mv, reach = F.arm_moving_masses(v, F._pins.view(ga))
check("moving masses: payload at reach, links at their middles, the elbow servo at its joint",
      (reach, mv), (100.0, [(50.0, 100.0, "payload"), (15.0, 25.0, "link 1"), (15.0, 75.0, "link 2"), (55.0, 50.0, "mg996r")]))
GEO = {"support": [[0, 0], [128, 0], [128, 96], [0, 96]], "com": [64, 48, 40], "mass_g": 300}
m = F.arm_margin_mm(GEO, [64, 48], [(100, 100, "payload"), (20, 50, "link 1")], 300)
check("hand calc: (100 x 100 + 20 x 50) / 400 = 27.5 mm toward the short side, 48 - 27.5 = 20.5 mm", round(m, 3), 20.5)


def tip_case(payload, clamp=False, port=None):
    g = arm(servos=("mg996r", "mg996r", "mg996r"), payload=payload, link=50, link_g=0)
    if clamp:
        g.repairs.append({"rule": "tipping", "did": "clamp the base to the desk", "why": "", "clamped": True})
    return g


M_ARM = F.mass_g(F._pins.view(tip_case(1)), tip_case(1))[0]     # the arm robot's full mass: no top-up


def geo_for(g):
    return dict(GEO, mass_g=M_ARM, arms={"m4": [64, 48]})


_v = [x for x in F._pins.view(tip_case(1)) if x.id == "m4"][0]
_S = sum(g * r for g, r, name in F.arm_moving_masses(_v, F._pins.view(tip_case(1)))[0] if name != "payload")
p0 = (48 * M_ARM - _S) / (100 - 48)        # margin 0: payload*100 + sum(m r) = 48*(M + payload)
c = F.check(tip_case(p0 * 0.99), geometry=geo_for(None)).get("tipping_arm_m4")
check("layout geometry: strict margin > 0 like layout.js; 0.99 x the tipping payload stands",
      (c.level, c.limit, c.numbers["geometry"]), ("ok", 0.0, "layout"))
check("... 1.01 x tips", F.check(tip_case(p0 * 1.01), geometry=geo_for(None)).get("tipping_arm_m4").level, "fail")
c = F.check(tip_case(p0 * 1.01), geometry=dict(geo_for(None), mass_g=M_ARM - 100)).get("tipping_arm_m4")
check("a layout mass under the parts' mass is topped up at the plate centre (layout_hint leaves printed parts out)",
      (c.numbers["topped_up_g"], c.numbers["m_robot_g"]), (100.0, round(M_ARM, 1)))
c = F.check(tip_case(p0 * 1.01, clamp=True), geometry=geo_for(None)).get("tipping_arm_m4")
check("a clamped base only warns, in plain words", (c.level, "clamped to the desk" in c.why), ("warn", True))
res = R.run(tip_case(p0 * 1.01), geometry=geo_for(None))
check("clamping is a repair on a desk build", ([x["did"] for x in res.repairs], res.report.ok), (["clamp the base to the desk"], True))
c = F.check(tip_case(50)).get("tipping_arm_m4")
check("without layout geometry: the plate centre stand-in keeps (1 - 0.8) x the edge distance in reserve",
      (c.numbers["geometry"].startswith("fallback"), c.limit), (True, round(0.2 * 48, 4)))
check("the reason is plain words, not the formula", c.why.startswith("50 g held 10 cm out stays upright"), True)
car_geo = {"support": [[10, 0], [10, 80], [110, 40]], "com": [40, 40, 50], "mass_g": 500}
marg = F._hull_margin(car_geo["support"], 40, 40)
r = F.check(car(), geometry=car_geo)
c = r.get("tipping")
check("a moving robot with layout geometry runs a_tip = g x margin / com height", (c.level, round(c.value, 3)),
      ("ok", round(9.81 * marg / 50, 3)))
low = dict(car_geo, com=[40, 40, 50 * (9.81 * marg / 50) / (PH["tip_sf"] * PH["accel"]) * 1.01])
check("a tall robot under tip_sf x accel warns", F.check(car(), geometry=low).get("tipping").level, "warn")
check("without geometry a car has no a_tip check (layout_hint gives none yet)", F.check(car()).get("tipping"), None)
d_e = PH["tip_sf"] * PH["accel"] * 100.0 / PH["g"]
check("legacy {d_mm, h_mm} geometry still works", F.check(car(), geometry={"d_mm": d_e * 1.01, "h_mm": 100.0}).get("tipping").level, "ok")
check("runtime: 0.8 * 3000 mAh / 1.0 A = 144 min", round(F.runtime_min(3000, 1.0), 1), 144.0)
c = F.check(from_arch("car_tt")).get("runtime")
bank = COMPS["power_bank_5v3a"]
conv = F.bank_mah_5v("power_bank_5v3a") / bank["capacity_mah"]
check("the bank's capacity at 5 V: mAh x 3.7 V / 5 V x efficiency", round(conv, 4),
      round(bank.get("capacity_v", 5.0) / 5.0 * bank.get("efficiency", 1.0), 4))
i_usb = components.rails()["board_load_a"]
check("the car's shortest battery is jim's bank", (c.level, round(c.value, 1), c.numbers["rail"]),
      ("ok", round(F.runtime_min(F.bank_mah_5v("power_bank_5v3a"), i_usb), 1), "usb_c"))
for frac, want in ((1.01, "ok"), (0.99, "warn")):
    cap = PH["runtime_warn_min"] * frac / 60.0 / 0.8 * 1000.0 * i_usb / conv
    with patched(lambda d: d["components"]["power_bank_5v3a"].__setitem__("capacity_mah", cap)):
        check(f"runtime edge: {frac} x 10 min -> {want}", lv(F.check(from_arch("car_tt")), "runtime"), want)
for frac, want in ((1.01, "warn"), (0.99, "fail")):
    cap = PH["runtime_fail_min"] * frac / 60.0 / 0.8 * 1000.0 * i_usb / conv
    with patched(lambda d: d["components"]["power_bank_5v3a"].__setitem__("capacity_mah", cap)):
        check(f"runtime edge: {frac} x 3 min -> {want}", lv(F.check(from_arch("car_tt")), "runtime"), want)
check("plant waterer on a wall supply has no runtime limit", F.check(from_arch("plant_waterer")).get("runtime").value, None)

print("-- size hint, forbidden goals, report shape, power budget")
r = F.check(car(), hint={"fits": False, "plate": [14, 10], "need": 180})
check("size fails from a layout hint", (lv(r, "size"), r.get("size").code), ("fail", "too_big"))
res = R.run(graph("caster", "drive_diff2", base=("chassis_base",)), hint={"fits": False})
check("size: grow the plate, then an upper deck, then refuse too_big",
      ([x["did"] for x in res.repairs], res.refusal["code"]), (["grew the plate to 16 x 12", "added an upper deck"], "too_big"))
r = F.check(car(), goal="build me a drone")
check("a refused goal fails 'forbidden' with its code", (lv(r, "forbidden"), r.get("forbidden").code), ("fail", "flight"))
d = F.to_dict(F.check(car()).checks[0])
check("checks serialize with id, ok, level, value, limit, unit, why, numbers",
      sorted(d), ["code", "id", "level", "limit", "module", "numbers", "ok", "unit", "value", "why"])
pb = F.power_budget(from_arch("line_follower"))
check("power_budget: rails with id/source/v/i_max/i_peak/loads, shortest runtime",
      ([r["id"] for r in pb["rails"]], sorted(pb["rails"][0]), pb["runtime_min"]),
      (["usb_c", "logic3", "motor"], ["i_max", "i_peak", "id", "loads", "runtime_min", "source", "v"],
       round(F.runtime_min(F.bank_mah_5v("power_bank_5v3a"), i_usb + 3 * COMPS["tcrt5000_module"]["needs"]["supply"]["i_typ"]))))
with patched(lambda d: d["components"]["aa4_keystone_2477"].pop("i_max", None)):
    check("a pack without a stated current limit is noted",
          any("states no current limit" in n for n in F.power_budget(from_arch("line_follower"))["notes"]), True)
print("-- motor rail: running + the largest stall step fails, all motors stalling only warns")
r = F.check(from_arch("car_tt"))
c = r.get("rail_current_motor")
check("default car on 4 x AA: 0.32 A running + one 1.34 A stall step (+ driver) <= 2 A",
      (c.level, c.value, c.limit, c.numbers["running"], c.numbers["largest_step"]), ("ok", 1.67, 2.0, 0.33, 1.34))
w = r.get("motor_stall_together")
check("both TT motors stalling (3.01 A) only warns, and says jim won't reset",
      (w.level, w.value, "jim is on its own supply" in w.why, r.ok), ("warn", 3.01, True, True))
with patched(lambda d: d["components"]["aa4_keystone_2477"].__setitem__("i_max", 1.67 * 0.99)):
    check("motor rail edge: pack 0.99 x 1.67 A fails", lv(F.check(from_arch("car_tt")), "rail_current_motor"), "fail")
with patched(lambda d: d["components"]["aa4_keystone_2477"].__setitem__("i_max", 1.67 * 1.01)):
    check("motor rail edge: pack 1.01 x 1.67 A passes", lv(F.check(from_arch("car_tt")), "rail_current_motor"), "ok")
with patched(lambda d: d["components"]["aa4_keystone_2477"].__setitem__("i_max", 3.01 * 1.01)):
    check("no stall warning when the pack covers every stall", F.check(from_arch("car_tt")).get("motor_stall_together"), None)
check("the servo template's power notes carry the 470 uF advice", "470" in " ".join(F.power_budget(from_arch("servo_wave"))["notes"]), True)
for aid in arch:
    for rr in F.power_budget(from_arch(aid))["rails"]:
        if rr["i_max"] is not None and rr["i_peak"] > rr["i_max"]:
            check(f"{aid}: rail {rr['id']} i_peak <= i_max", rr["i_peak"], rr["i_max"])

print("-- review G1: legs, pan-tilt, LEGO drive, mobile power, arm tipping")
r = F.check(from_arch("walker_4leg"))
c = next(x for x in r.starting("servo_hold_"))
check("walker, no load: each leg servo holds (body over 3 feet at the femur)", (c.level, c.numbers["support_legs"]), ("ok", 3))
w = from_arch("walker_4leg")
w.numbers = {"payload_g": 1000}
res = R.run(w)
check("a walker carrying 1 kg is refused (payload) and the MG90S can't be swapped (the leg parts fit only it)",
      (res.refusal["code"], [x["rule"] for x in res.repairs]), ("payload", []))
check("... with a plain reason", res.refusal["reason"].startswith("each leg carries") and "MG90S" in res.refusal["reason"], True)
c = r.get("servo_stall_together")
check("walker: 8 leg servos stalling together beyond the 5 A BEC only WARNs", (c.level, c.value, c.limit), ("warn", 5.6, 5.0))
pt = from_arch("pan_tilt_turret")
pt.numbers = {"payload_g": 800}
res = R.run(pt)
check("a DSLR (800 g) on the pan-tilt is refused: the tilt servo would need 4.8 kg·cm",
      (res.refusal["code"], round(res.report.starting("servo_hold_")[0].value, 1), "tilt servo" in res.refusal["reason"]), ("payload", 4.8, True))
pt = from_arch("pan_tilt_turret")
pt.add("phone_camera")
r = F.check(pt)
c = r.starting("servo_hold_")[0]
check("a phone (200 g) on top: 0.6 kg·cm x 2 = 1.2 <= the SG90's 1.2", (c.numbers["payload_from"], c.numbers["payload_g"], c.level),
      ("phone", 200.0, "ok"))
lg = from_arch("car_lego")
c = F.check(lg).get("drive_torque_m4")
check("LEGO car: limit = min(0.3 x 1.8 stall, 0.35 running) per motor, 2 motors in the double motor",
      (c.level, c.limit, c.numbers["n_motors"], c.numbers["wheel_d_mm"]), ("ok", 0.35, 2, 56))
lg.numbers = {"payload_g": 2000}
res = R.run(lg)
check("a 2 kg rover on LEGO motors is refused with the numbers", (res.refusal["code"], res.refusal["rule"],
      "each LEGO motor needs" in res.refusal["reason"]), ("physics", "drive_torque_m4", True))
mv = graph(("drive_diff2", {}), "caster", "pan_tilt", ("servo_power", {"slots": {"supply": "bench_psu_5v"}}))
r = F.check(mv)
check("a bench supply on a moving robot fails servo_power_mobile", lv(r, "servo_power_mobile"), "fail")
res = R.run(mv)
check("repair: a BEC and a pack it accepts", (res.graph.find("servo_power")[0].slots, res.report.ok),
      ({"supply": ["bec_5v_3a"], "pack": ["lipo_2s"]}, True))
mv = graph(("drive_diff2", {}), "caster")
mv.set_component("m2", "source", "usb_wall_5v3a")
res = R.run(mv)
check("jim on a wall supply on a moving robot: back on the power bank", (lv(F.check(mv), "jim_power"), res.graph.get("m2").component("source"),
      res.report.ok), ("fail", components.load()["defaults"]["power"], True))
wk = from_arch("walker_4leg")
wk.set_component(wk.find("servo_power")[0].id, "pack", "lipo_2s")
r = F.check(wk)
check("a 2S pack under the 5 A BEC's 7 V minimum fails bec_input", (lv(r, "bec_input"), r.get("bec_input").value), ("fail", 6.0))
res = R.run(wk)
check("repair picks a pack the BEC accepts (3S)", (res.graph.find("servo_power")[0].component("pack"), res.report.ok), ("lipo_3s", True))
for pay, name in ((200, "200 g"), (COMPS and components.object_grams("a phone"), "a phone")):
    ga = from_arch("arm_gripper")
    ga.set_param(ga.find("arm_ndof")[0].id, "payload_g", pay)
    ga.set_param(ga.find("arm_ndof")[0].id, "reach_mm", 100)
    res = R.run(ga)
    c = res.report.get("tipping_arm_%s" % ga.find("arm_ndof")[0].id)
    check(f"arm with {name} at 10 cm builds; clamped exactly when it would tip ({c.numbers['margin_mm']} mm)",
          (res.report.ok, c.level == "warn", any(x.get("clamped") for x in res.repairs)),
          (True, c.numbers["margin_mm"] <= c.limit, c.numbers["margin_mm"] <= c.limit))
ga = graph(("drive_diff2", {}), "caster", ("arm_ndof", {"payload_g": 400, "slots": {"servo": ["mg996r"] * 3}}), "servo_board",
           ("servo_power", {"slots": {"supply": "bec_5v_5a"}}))
res = R.run(ga)
check("an arm on a car is never clamped to a desk", any(x.get("clamped") for x in res.repairs), False)

print("-- parity with layout.js stability (tests/fixtures/layout_stability.json)")
import json  # noqa: E402
_FIX = ROOT / "tests" / "fixtures"
_CASES = {c["id"]: c for c in json.loads((_FIX / "composed_plans.json").read_text(encoding="utf8"))["cases"]}
_JS = json.loads((_FIX / "layout_stability.json").read_text(encoding="utf8"))["plans"]


def _plan_graph(plan, js_order=True):
    """a plain-dict graph from a plan's modules; servos strongest first as layout.js orders them (a plan
    groups its units by component, so the joint order is lost; see the note in the parity report)"""
    mods = []
    for m in plan["modules"]:
        slots = {}
        for c in m.get("components") or []:
            slots.setdefault(c["slot"], []).extend([c["component"]] * int(c.get("qty", 1)))
        if not slots and m.get("component"):
            slots[next(iter(components.module(m["type"]).get("slots") or {"unit": 0}))] = [m["component"]] * int(m.get("qty", 1))
        joints = (m.get("params") or {}).get("joints")
        if m["type"] == "arm_ndof" and isinstance(joints, list) and joints:
            slots["servo"] = F._pins.joint_order(joints)     # plan v2 carries the joint order, base to tip
        elif js_order and m["type"] == "arm_ndof" and slots.get("servo"):
            sv = slots["servo"]
            slots["servo"] = [x for _, x in sorted(enumerate(sv), key=lambda t: (-((COMPS[t[1]].get("mech") or {}).get("torque_kgcm") or [0])[0], t[0]))]
        mods.append({"id": m["id"], "type": m["type"], "params": m.get("params") or {}, "slots": slots, "port": m.get("port"),
                     "parent": m.get("parent"), "rail": m.get("rail")})
    return {"modules": mods, "repairs": plan.get("repairs") or []}


diffs, unsafe, conservative, signs, n = [], [], [], [], 0
for cid, j in sorted(_JS.items()):
    if j.get("arm_margin_mm") is None:
        continue
    plan = _CASES[cid]["plan"]
    views = F._pins.view(_plan_graph(plan))
    for v in views:
        if v.type != "arm_ndof" or v.id not in (j.get("arms") or {}):
            continue
        n += 1
        mv, _ = F.arm_moving_masses(v, views)
        py = F.arm_margin_mm({"support": j["support"], "com": j["com"]}, j["arms"][v.id], mv, j["mass_g"])
        diffs.append((round(abs(py - j["arm_margin_mm"]), 3), cid))
        if (py > 0) != (j["arm_margin_mm"] > 0):
            signs.append(cid)
        c = next((x for x in plan["checks"] if x["id"] == "tipping_arm_" + v.id), None)
        if c is not None and c["numbers"].get("geometry") == "layout":
            if c["value"] > 0 and j["arm_margin_mm"] <= 0:
                unsafe.append(cid)
            elif c["value"] <= 0 < j["arm_margin_mm"]:
                conservative.append(cid)
check("the fixtures hold arm plans to compare", n >= 10, True)
# JS rounds com, support and the arm base to 0.1 mm before writing them: at most 0.05 mm on each of x and y
# moves the margin by under 0.15 mm, so the same model on the same geometry agrees within 0.15 mm
check("same geometry, same model: Python's arm margin equals layout.js's within 0.15 mm on every arm plan",
      [d for d in diffs if d[0] > 0.15], [])
check("same sign (stands / tips) on every arm plan with the JS geometry", signs, [])
check("plans checked on the board's layout_hint geometry never stand where layout.js tips them", unsafe, [])
check("... nor clamp where layout.js stands (same sign on every plan's own check)", conservative, [])

print("-- the bounded loop is deterministic")
g = graph(("arm_ndof", {"slots": {"servo": ["sg90"] * 4}, "n": 4}), "gripper", base=("chassis_base",))
outs = {repr((R.run(g).repairs, R.run(g).report.to_list())) for _ in range(5)}
res = R.run(g)
check("5 runs, one result; at most 6 rounds", (len(outs), res.rounds <= R.MAX_ROUNDS), (1, True))
check("an all-SG90 4-joint arm ends feasible or with a named refusal", res.report.ok or bool(res.refusal and res.refusal["code"]), True)
check("dict graphs work for checks", F.check({"modules": [{"type": "core_unoq"}, {"type": "power_jim"}]}).ok, True)

try:
    ast.parse((ROOT / "tests" / "test_feasibility.py").read_text(encoding="utf8"), feature_version=(3, 9))
    check("test_feasibility.py is Python 3.9 syntax", True, True)
except SyntaxError as e:
    check("test_feasibility.py is Python 3.9 syntax", str(e), True)

print("all passed" if not FAILS else f"{FAILS} FAILED")
sys.exit(1 if FAILS else 0)

"""Module library rules over data only (writeup/PLAN_general.md stage G0.6).

    my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_modules.py"

Every archetype in components.json composes a graph that satisfies the "rules" table with its
default components. This is a pure walk over the data (module list, slots, ports, rails, pin
table), not the G1 composer: it proves the library is consistent before any composer exists.

Per archetype it checks: each rule kind (exactly, max_group, attach, port_level, rail_forbid,
rail_source, count_repair, vin_min, signal_volts, v5_pins); module requires / requires_any /
excludes / max_per_robot; every module's first port is offered by a module in the graph (or is
off_robot); every capability the archetype claims is provided; the pins it needs fit the pin
table; the logic rails carry their loads (the servo template's one servo counts on USB-C); the servo
supply passes the supply_current rule (running + largest stall step); only the walker warns.
G1 applies the same policy to composed plans.
"""

import ast
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PYDIR = ROOT / "unoq_app" / "python"
sys.path.insert(0, str(PYDIR))

import components  # noqa: E402

FAILS = 0
WARNS = []


def check(name, got, want):
    global FAILS
    ok = got == want
    FAILS += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name}")
    if not ok:
        print(f"     got:  {got}\n     want: {want}")


DATA = components.load()
COMPS = DATA["components"]
MODS = components.modules()
PORTS = components.ports()
RAILS = components.rails()
PINS = components.pin_table()
PREFS = components.pin_prefs()
SOFT = DATA["defaults"]["soft_servos"]


def build(aid, a):
    """[(module id, {slot: [component ids]}, port, rail)] with the archetype's choices, else defaults"""
    params, slots = a.get("params", {}), a.get("slots", {})
    graph = []
    for mid in [m for m in a["modules"] for _ in range(a.get("instances", {}).get(m, 1))]:
        m = MODS[mid]
        mparams = {k: v["def"] for k, v in (m.get("params") or {}).items()}
        mparams.update({k.split(".", 1)[1]: v for k, v in params.items() if k.startswith(mid + ".")})
        chosen = {}
        for sk, s in (m.get("slots") or {}).items():
            if s.get("optional"):
                kind_needed = s.get("when_kind")
                sup = chosen.get("supply") or []
                if not (sup and COMPS[sup[0]]["kind"] == kind_needed):
                    continue
            qty = s.get("qty", 1)
            qty = mparams[qty] if isinstance(qty, str) else qty
            pick = slots.get(f"{mid}.{sk}", s["default"])
            if isinstance(pick, list):
                ids = list(pick)[:qty]
            elif s.get("per_joint"):
                ids = list(s["per_joint"])[:qty]
            else:
                ids = [pick] * qty
            chosen[sk] = ids
        port = (m.get("ports_in") or [None])[0]
        rail = (a.get("rail_overrides") or {}).get(mid, m.get("supply_rail"))
        graph.append((mid, chosen, port, rail))
    return graph


def loads(graph):
    """[(module id, component id, rail)] for every powered component"""
    out = []
    for mid, chosen, _, mrail in graph:
        for ids in chosen.values():
            for cid in ids:
                sup = COMPS[cid].get("needs", {}).get("supply")
                if sup:
                    rail = mrail if mrail in ("logic5",) and COMPS[cid]["kind"] == "servo" else sup["rail"]
                    out.append((mid, cid, rail))
    return out


def problems(aid, a):
    bad = []
    graph = build(aid, a)
    ids = [g[0] for g in graph]
    template = bool(a.get("template"))
    comp_list = [(mid, cid) for mid, chosen, _, _ in graph for v in chosen.values() for cid in v]
    servos = [cid for _, cid in comp_list if COMPS[cid]["kind"] == "servo"]
    lds = loads(graph)

    # module-level grammar
    offered = {p for mid in ids for p in MODS[mid].get("ports_out", [])} | {"off_robot"}
    for mid, _, port, _ in graph:
        m = MODS[mid]
        for r in m.get("requires", []):
            if r not in ids:
                bad.append(f"{mid} requires {r}")
        if m.get("requires_any") and not set(m["requires_any"]) & set(ids):
            bad.append(f"{mid} requires one of {m['requires_any']}")
        for x in m.get("excludes", []):
            if x in ids:
                bad.append(f"{mid} excludes {x}")
        if ids.count(mid) > m.get("max_per_robot", 1):
            bad.append(f"{mid} more than max_per_robot")
        if m.get("ports_in") and port not in offered:
            bad.append(f"{mid}: port {port} isn't offered by any module in the graph")
    for cap in a["caps"]:
        providers = set(CAPS[cap]["modules"])
        if not providers & set(ids):
            bad.append(f"capability {cap} has no module")

    # the rules table
    for r in components.rules():
        k = r["kind"]
        if k == "exactly" and ids.count(r["module"]) != r["count"]:
            bad.append(f"rule {r['id']}")
        elif k == "max_group" and sum(ids.count(x) for x in r["group"]) > r["max"]:
            bad.append(f"rule {r['id']}")
        elif k == "attach":
            for mid, _, port, _ in graph:
                if mid == r["module"] and port != r["port"]:
                    bad.append(f"rule {r['id']}: {mid} at {port}")
        elif k == "port_level":
            for ref in r["modules"]:
                mid = ref.split(".")[0]
                for gm, _, port, _ in graph:
                    lvl = PORTS[port]["level"] if port else None
                    if gm == mid and lvl is not None and lvl > r["max_level"]:
                        bad.append(f"rule {r['id']}: {ref} at level {lvl}")
        elif k == "rail_forbid":
            on = [(mid, cid) for mid, cid, rail in lds if rail == r["rail"] and COMPS[cid]["kind"] in r["loads"]]
            ex = r.get("except") or {}
            allowed = (template and ex.get("source") == "template" and all(COMPS[c]["kind"] == ex["kind"] for _, c in on)
                       and len(on) <= ex["max"]
                       and all(COMPS[c]["mech"]["stall_a"][1] <= ex["max_stall_a"] for _, c in on))
            if on and not allowed:
                bad.append(f"rule {r['id']}: {on} on {r['rail']}")
        elif k == "rail_source":
            if any(rail in r["rails"] for _, _, rail in lds) and r["module"] not in ids:
                bad.append(f"rule {r['id']}: needs {r['module']}")
        elif k == "count_repair":
            if len(servos) > r["above"] and r["add"] not in ids:
                bad.append(f"rule {r['id']}: {len(servos)} servos without {r['add']}")
        elif k == "vin_min":
            for mid, cid in comp_list:
                if mid == "power_jim" and COMPS[cid]["kind"] == "lipo" and COMPS[cid]["power"]["v"][0] < r["min_v"]:
                    bad.append(f"rule {r['id']}: {cid} on VIN")
        elif k == "supply_current":
            supply = [cid for mid, cid in comp_list if mid == "servo_power" and COMPS[cid].get("out")]
            on = [(mid, cid) for mid, cid, rail in lds if rail in r["rails"]]
            if on and supply:
                limit = COMPS[supply[0]]["out"]["i_max"]
                sup = [COMPS[c]["needs"]["supply"] for _, c in on]
                worst = sum(x["i_typ"] for x in sup) + max(x["i_peak"] - x["i_typ"] for x in sup)
                if worst > limit:          # FAIL: running plus the largest single stall step
                    bad.append(f"rule {r['id']}: {worst:.2f} A > {limit} A")
                held = []                  # WARN: the joints that hold the payload together, plus a gripper
                for mid, chosen, _, _ in graph:
                    m = MODS[mid]
                    servos_here = [c for v in chosen.values() for c in v if COMPS[c]["kind"] == "servo"]
                    held += [servos_here[i] for i in m.get("load_joints", []) if i < len(servos_here)]
                    held += servos_here if m.get("holds_load") else []
                stall = sum(COMPS[c]["needs"]["supply"]["i_peak"] for c in held)
                if stall > limit:
                    WARNS.append(f"{aid}: {stall:.2f} A if the load joints stall together > {limit} A")
        elif k == "signal_volts":
            for mid, cid in comp_list:
                for sg in COMPS[cid].get("needs", {}).get("signals", []):
                    if sg["cap"] == r["cap"] and sg.get("volts", 0) > r["max_v"]:
                        bad.append(f"rule {r['id']}: {cid}.{sg['name']}")

    # pins: every signal fits the table (servos go to the PCA9685 when there is one)
    need = {"pwm": 0, "adc": 0, "gpio": 0, "soft_servo": 0, "v5_in": 0}
    for mid, cid in comp_list:
        for sg in COMPS[cid].get("needs", {}).get("signals", []):
            if sg["cap"] == "soft_servo" and "servo_board" in ids:
                continue
            need[sg["cap"]] += 1
            if sg.get("volts", 0) > 3.6:
                need["v5_in"] += 1
    if need["soft_servo"] > SOFT:
        bad.append(f"{need['soft_servo']} software servos (max {SOFT})")
    free = [p for p, v in PINS.items() if not v.get("reserved") and p != "QWIIC" and "gpio" in v["caps"]]
    if need["pwm"] > len(PREFS["pwm"]) or need["adc"] > len(PREFS["adc"]) or need["v5_in"] > len(PREFS["v5_in"]):
        bad.append(f"pins short: {need}")
    if need["pwm"] + need["adc"] + need["gpio"] + need["soft_servo"] > len(free):
        bad.append(f"more signals than pins: {need}")
    i2c = [a for _, cid in comp_list for a in COMPS[cid].get("needs", {}).get("i2c_addr", [])]
    if len(i2c) != len(set(i2c)) and len(i2c) > 2:
        bad.append(f"I2C address clash beyond what the 3 buses fix: {i2c}")

    # rails: jim's logic rails carry their loads; the servo supply carries the running current
    # the template's one servo on jim's 5V counts against USB-C (rule no_servo_on_5vsys except.count_on), not the 0.3 A spare
    ex = next(r for r in components.rules() if r["id"] == "no_servo_on_5vsys")["except"]
    tmpl = [cid for _, cid, r in lds if r == "logic5" and COMPS[cid]["kind"] == ex["kind"]] if template else []
    for rail, cap in (("logic3", RAILS["v3_3"]["i_max"]), ("logic5", RAILS["v5_sys_spare"]["i_max"])):
        total = sum(COMPS[cid]["needs"]["supply"]["i_peak"] for _, cid, r in lds if r == rail and cid not in tmpl)
        if total > cap:
            bad.append(f"{rail}: {total:.3f} A > {cap} A")
    usb = RAILS["board_load_a"] + sum(COMPS[cid]["needs"]["supply"]["i_peak"] for _, cid, r in lds if r in ("logic3", "logic5"))
    if usb > RAILS["usb_c"]["i_max"]:
        bad.append(f"usb_c: {usb:.2f} A > {RAILS['usb_c']['i_max']} A")
    return bad


def ex_warn():
    return next(r for r in components.rules() if r["id"] == "no_servo_on_5vsys")["except"]["warn"]


ARCH = components.archetypes()
CAPS = components.capabilities()
print("-- every archetype composes a graph that satisfies the rules")
for aid, a in ARCH.items():
    check(f"{aid}: rules hold with default components", problems(aid, a), [])

check("only the walker warns: its 8 standing servos could stall together (8 x 0.7 A = 5.6 A > 5 A BEC)", WARNS,
      ["walker_4leg: 5.60 A if the load joints stall together > 5.0 A"])

print("-- wave 1 (William, Dec 9) and the four templates")
check("wave 1 archetypes", sorted(k for k, a in ARCH.items() if a.get("wave") == 1),
      sorted(["line_follower", "obstacle_avoider", "pan_tilt_turret", "plant_waterer", "arm_gripper"]))
check("the four templates re-expressed as modules", sorted(a["template"] for a in ARCH.values() if a.get("template")),
      ["design_dc", "design_imu", "design_lego", "design_servo"])
_arm = build("arm_gripper", ARCH["arm_gripper"])
_servos = [c for _, ch, _, _ in _arm for v in ch.values() for c in v if COMPS[c]["kind"] == "servo"]
check("arm: MG996R base and shoulder, MG90S elbow, SG90 gripper (PLAN G6.1)", _servos, ["mg996r", "mg996r", "mg90s", "sg90"])
check("arm: 4 servos, so the PCA9685 is in the graph", "servo_board" in ARCH["arm_gripper"]["modules"], True)
check("arm: on a 16 x 12 base", ARCH["arm_gripper"]["params"]["chassis_base.plate"], [16, 12])
check("pan-tilt: 2 servos, no PCA9685, servos on servo5", (len([c for _, ch, _, _ in build("pan_tilt_turret", ARCH["pan_tilt_turret"])
      for v in ch.values() for c in v if COMPS[c]["kind"] == "servo"]), "servo_board" in ARCH["pan_tilt_turret"]["modules"],
      MODS["pan_tilt"]["supply_rail"]), (2, False, "servo5"))
check("line follower: 3 TCRT5000 on 3.3 V analog pins", (ARCH["line_follower"]["params"]["line_array.n"],
      MODS["line_array"]["supply_rail"], COMPS["tcrt5000_module"]["needs"]["signals"][0]["cap"]), (3, "logic3", "adc"))
check("obstacle avoider: HC-SR04 echo is a 5 V signal (so a 5 V tolerant pin)",
      [s.get("volts") for s in COMPS["hc_sr04"]["needs"]["signals"] if s["name"] == "ECHO"], [5.0])
check("plant waterer: jim on a USB wall supply, pump through a MOSFET on pump5",
      (ARCH["plant_waterer"]["slots"]["power_jim.source"], MODS["pump"]["slots"]["switch"]["default"], MODS["pump"]["supply_rail"]),
      ("usb_wall_5v3a", "mosfet_logic_module", "pump5"))
check("cars sit on the car plate, other wave 1 builds on a base plate",
      {k: ("chassis_car" in a["modules"], "chassis_base" in a["modules"]) for k, a in ARCH.items() if a.get("wave") == 1},
      {"line_follower": (True, False), "obstacle_avoider": (True, False), "pan_tilt_turret": (False, True),
       "plant_waterer": (False, True), "arm_gripper": (False, True)})

print("-- the walk catches broken graphs")
_bad = dict(ARCH["arm_gripper"], modules=[m for m in ARCH["arm_gripper"]["modules"] if m != "servo_board"])
check("arm without the PCA9685 breaks servo_board", any("servo_board" in p for p in problems("x", _bad)), True)
_bad = dict(ARCH["pan_tilt_turret"], modules=[m for m in ARCH["pan_tilt_turret"]["modules"] if m != "servo_power"])
check("pan-tilt without servo power breaks servo_supply", any("servo_supply" in p for p in problems("x", _bad)), True)
_bad = dict(ARCH["line_follower"], modules=ARCH["line_follower"]["modules"] + ["drive_lego"])
check("two drives break one_locomotion", any("one_locomotion" in p for p in problems("x", _bad)), True)
_bad = dict(ARCH["car_tt"], modules=[m for m in ARCH["car_tt"]["modules"] if m != "caster"])
check("a TT drive without a caster breaks requires", any("requires caster" in p for p in problems("x", _bad)), True)
_bad = dict(ARCH["servo_wave"], template=None)
check("one servo on jim's 5V is allowed only for the template", any("no_servo_on_5vsys" in p for p in problems("x", _bad)), True)
_bad = dict(ARCH["pan_tilt_turret"], rail_overrides={"pan_tilt": "logic5"}, template="design_servo")
check("two servos on jim's 5V are never allowed", any("no_servo_on_5vsys" in p for p in problems("x", _bad)), True)

_bad = dict(ARCH["arm_gripper"], slots=dict(ARCH["arm_gripper"]["slots"], **{"servo_power.supply": "bench_psu_5v"}))
check("arm on a 3 A supply fails: 2.15 A running + one 1.6 A stall step = 3.75 A",
      [p for p in problems("x", _bad) if "servo_supply_current" in p], ["rule servo_supply_current: 3.75 A > 3.0 A"])
check("arm default supply is 5 A", COMPS[ARCH["arm_gripper"]["slots"]["servo_power.supply"]]["out"]["i_max"], 5.0)
check("color sorter: two servo_joint instances, 2 software servos, no PCA9685",
      ([g[0] for g in build("color_sorter", ARCH["color_sorter"])].count("servo_joint"), "servo_board" in ARCH["color_sorter"]["modules"]), (2, False))
check("servo template: its servo counts on USB-C (1.0 + 0.65 A <= 3 A), and the rule carries a warning",
      (problems("servo_wave", ARCH["servo_wave"]), "470" in ex_warn()), ([], True))

print("-- library coverage")
check("every module is used by an archetype or a capability",
      sorted(m for m in MODS if not any(m in a["modules"] + a.get("optional", []) for a in ARCH.values())
             and not any(m in c["modules"] for c in CAPS.values()) and m not in ("upper_deck", "chassis_car", "chassis_base")),
      [])
check("every driver id a module names is in drivers", sorted({m["driver"] for m in MODS.values() if m.get("driver")} - set(components.drivers())), [])
check("plan module ids all exist", sorted({"core_unoq", "power_jim", "chassis_car", "chassis_base", "upper_deck", "drive_diff2", "drive_lego",
      "caster", "servo_joint", "arm_ndof", "gripper", "pan_tilt", "leg_2dof", "pen_lift", "xy_stepper2", "pump", "servo_board", "servo_power",
      "sense_ultrasonic", "line_array", "sense_imu", "sense_color", "sense_soil", "phone_camera"} - set(MODS)), [])
check("plan port ids all exist", sorted({"chassis.bottom", "chassis.front_under", "chassis.front", "chassis.corner", "deck.top", "deck.side",
      "arm.tip", "pan_tilt.top", "base.center", "off_robot"} - set(PORTS)), [])
check("new components from the plan exist", sorted({"pca9685", "tcrt5000_module", "tcrt5000_bar5", "tcs34725", "soil_capacitive_v12",
      "pump_5v_mini", "mosfet_logic_module", "relay_1ch_3v3", "bec_5v_3a", "bec_5v_5a", "bench_psu_5v", "mg90s", "pen_holder",
      "rcwl1601"} - set(COMPS)), [])
check("new components are unverified and say what to measure",
      [c for c in ("pca9685", "tcrt5000_module", "pump_5v_mini", "rcwl1601") if COMPS[c]["verified"] or not COMPS[c]["measure"]], [])
check("no component is 'always' except jim (plans list only what they use)", [c for c, v in COMPS.items() if v.get("always")], ["unoq"])
try:
    ast.parse((ROOT / "tests" / "test_modules.py").read_text(encoding="utf8"), feature_version=(3, 9))
    check("test_modules.py is Python 3.9 syntax", True, True)
except SyntaxError as e:
    check("test_modules.py is Python 3.9 syntax", str(e), True)

print("all passed" if not FAILS else f"{FAILS} FAILED")
sys.exit(1 if FAILS else 0)

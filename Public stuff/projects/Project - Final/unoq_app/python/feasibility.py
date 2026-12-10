"""Feasibility checks for a module graph (writeup/PLAN_general.md G1.5). Stdlib only, Python 3.9.

    check(graph, goal=None, hint=None, geometry=None, alloc=None) -> Report
    power_budget(graph) -> {"rails": [...], "runtime_min": float or None, "notes": [...]}   (plan v2 "power")

Every check returns a Check(id, ok, level, value, limit, unit, why, numbers, module, code):
level is "ok", "warn" or "fail" (ok is level != "fail"); numbers holds every input the formula
used; code is the numeric_refusals / refusals code a refusal would use when repair can't fix it.
All constants come from components.json (defaults.physics, unoq rails, rules, component needs/mech).

Checks and formulas:
  jim_present            exactly one core_unoq
  jim_power              exactly one power_jim; a pack on VIN needs V_min >= rule jim_vin_7v (7.0 V);
                         no driver 5 V output (rule no_driver_5v_to_jim) feeds jim
  rail_current_<rail>    usb_c/vin: I_peak = board_load_a + sum i_peak(logic3 + logic5 loads) <= i_max
                         logic5 / logic3: sum i_peak <= v5_sys_spare / v3_3 i_max
                         servo5 (+ pump5, one supply): sum i_typ + largest (i_peak - i_typ) <= supply out.i_max
                         motor: sum i_typ + largest (i_peak - i_typ) <= pack i_max (when the pack states one);
                         driver_current covers each channel
  motor_stall_together   WARN: every motor stalling at once (sum i_peak) > pack i_max
  servo_supply           servo5/pump5 loads need a servo_power module (rule servo_supply)
  servo_stall_together   WARN: sum i_peak(every module's load_joints (arm, legs) + a gripper) > supply out.i_max
  no_power_on_5vsys      no servo/motor/pump/stepper on logic5; the template-only exception (one
                         servo, stall <= 0.7 A, counted on USB-C) passes as a WARN with the 470 uF advice
  servo_hold_<m>_<j>     tau = sum m_i * r_i (kg*cm) outward from pitch joint j (payload + tip at the
                         reach, links spread evenly, the next servos at their joints); servo_sf * tau
                         <= the servo's lower torque bound
  payload_limit          arm payload_g <= payload_max_g
  drive_torque_<m>       F = m g (c_rr + sin slope) + m a; tau = F r / n_motors: FAIL above DRIVE_FAIL_FRAC (0.5) x stall,
                         WARN above DRIVE_WARN_FRAC (0.3),
                         stall = torque_kgcm[1] x V / torque_at_v[1], V = min(pack V_max - driver drop, rating)
  driver_current_<m>     motor stall_a[1] <= driver i_channel[1] (peak) and i_typ <= i_channel[0]
  driver_drop_<m>        V_pack_min - drop_v >= motor rating V_min
  servo_count            software servos <= defaults.soft_servos unless a servo_board is in the graph
  pins_enough            pins.allocate succeeds (PinShortage -> too_many_signals)
  i2c_addresses          every device finds a bus without an address clash (I2cClash -> i2c_clash)
  logic_levels           no 5 V input on a pin that isn't v5_tolerant, no ADC input above adc_max_v,
                         unless a divider row was added
  tipping_arm_<m>        layout.js stability: the robot's centre of mass plus the payload at full reach and the
                         arm's links/servos swung out (+-x, +-y) must stay inside the support hull (margin > 0);
                         without layout geometry: plate rectangle, centre of mass at the plate centre, and a
                         reserve of (1 - arm_tip_frac) x the edge distance; a clamped base only warns
  tipping                a moving robot with layout geometry: a_tip = g margin / com height >= tip_sf * accel (WARN)
  runtime                t = battery_usable * C / I_avg per battery; >= runtime_warn_min, fail below runtime_fail_min
  size                   hint["fits"] from layout_hint (only when a hint is given)
  forbidden              components.refuse(goal) (only when a goal is given)
"""

import math
from collections import namedtuple

import components
import pins as _pins

Check = namedtuple("Check", "id ok level value limit unit why numbers module code")

JOINT_NAMES = ("base", "shoulder", "elbow", "wrist", "wrist 2")

# Drive-torque policy (coordinator decision, Dec 9): a motor needing more than DRIVE_FAIL_FRAC of its stall
# torque at the pack's under-load voltage fails; between DRIVE_WARN_FRAC and DRIVE_FAIL_FRAC it works but
# slows on carpet or ramps and heats the motors (WARN). To move into components.json defaults.physics as
# drive_warn_frac / drive_fail_frac; a value there wins.
DRIVE_WARN_FRAC = 0.3
DRIVE_FAIL_FRAC = 0.5
DRIVE_WARN_WHY = "it works, but slows on carpet or ramps and heats the motors; a lighter load or a 2S pack helps"


def drive_fracs(phys=None):
    p = phys or physics()
    return p.get("drive_warn_frac", DRIVE_WARN_FRAC), p.get("drive_fail_frac", DRIVE_FAIL_FRAC)


def physics():
    return dict(components.load().get("defaults", {}).get("physics", {}))


def _comp(cid):
    return components.load()["components"].get(cid, {})


def _rule(rid):
    return next((r for r in components.rules() if r["id"] == rid), {})


def _r(x, nd=3):
    return None if x is None else round(float(x), nd)


def make(cid, level, value=None, limit=None, unit=None, why="", numbers=None, module=None, code=None):
    return Check(cid, level != "fail", level, _r(value, 4) if isinstance(value, (int, float)) else value,
                 _r(limit, 4) if isinstance(limit, (int, float)) else limit, unit, why, dict(numbers or {}), module, code)


def to_dict(c):
    return {"id": c.id, "ok": c.ok, "level": c.level, "value": c.value, "limit": c.limit, "unit": c.unit,
            "why": c.why, "numbers": dict(c.numbers), "module": c.module, "code": c.code}


class Report(object):
    """all checks of one graph; ok when no check failed (warnings don't block)"""

    def __init__(self, checks, alloc=None, power=None, alloc_error=None):
        self.checks = list(checks)
        self.alloc = alloc
        self.power = power
        self.alloc_error = alloc_error

    @property
    def ok(self):
        return not self.fails()

    def fails(self):
        return [c for c in self.checks if c.level == "fail"]

    def warns(self):
        return [c for c in self.checks if c.level == "warn"]

    def get(self, cid):
        return next((c for c in self.checks if c.id == cid), None)

    def starting(self, prefix):
        return [c for c in self.checks if c.id.startswith(prefix)]

    def to_list(self):
        return [to_dict(c) for c in self.checks]

    def __repr__(self):
        return "Report(ok=%s, fails=%s, warns=%s)" % (self.ok, [c.id for c in self.fails()], [c.id for c in self.warns()])


# ── pure formulas (unit-tested against hand calculations) ─────────────────────

def kgcm_per_nm(phys=None):
    """1 kg*cm in N*m with the data's g (0.0981 at g = 9.81)"""
    return (phys or physics())["g"] * 0.01


def drive_force_n(mass_kg, phys=None):
    p = phys or physics()
    return mass_kg * p["g"] * (p["c_rr"] + math.sin(math.radians(p["slope_deg"]))) + mass_kg * p["accel"]


def drive_torque_kgcm(mass_kg, wheel_d_mm, n_motors, phys=None):
    """per-motor torque to roll mass_kg up the slope at the planned acceleration"""
    p = phys or physics()
    return drive_force_n(mass_kg, p) * (wheel_d_mm / 2000.0) / n_motors / kgcm_per_nm(p)


def motor_stall_kgcm(cid, volts):
    """the motor's upper stall torque scaled linearly by volts / the voltage it is quoted at"""
    mech = _comp(cid).get("mech") or {}
    tq = mech.get("torque_kgcm") or [0, 0]
    at = (mech.get("torque_at_v") or [None, None])[1]
    return tq[1] * volts / at if at else tq[1]


def hold_torque_kgcm(items):
    """items: [(grams, cm from the joint)] -> kg*cm"""
    return sum(g / 1000.0 * cm for g, cm in items)


def arm_items(joint, n, link_mm, payload_g, servo_g, link_g=0.0, tip_g=0.0):
    """[(grams, cm)] outward from pitch joint `joint` (1..n-1) of an n-servo arm: servo 0 is the base
    (yaw), pitch joint k sits (k-1) links from the shoulder, the last link ends at the tip"""
    L = link_mm / 10.0
    reach = (n - 1) * L
    x = (joint - 1) * L
    items = [(payload_g + tip_g, reach - x)]
    for k in range(joint, n):
        if link_g:
            items.append((link_g, (k - 1) * L + L / 2.0 - x))
    for k in range(joint + 1, n):
        items.append((servo_g[k], (k - 1) * L - x))
    return items


def tip_accel(d_mm, h_mm, phys=None):
    """a_tip = g d / h (m/s^2) with d the center of mass to the nearest support edge, h its height"""
    return (phys or physics())["g"] * d_mm / float(h_mm)


def runtime_min(capacity_mah, i_avg_a, phys=None):
    """t = usable * C / I_avg, in minutes"""
    return (phys or physics())["battery_usable"] * capacity_mah / 1000.0 / i_avg_a * 60.0


def supply_worst_a(loads):
    """running currents plus the largest single stall step (rule servo_supply_current FAIL)"""
    if not loads:
        return 0.0, 0.0, 0.0
    run = sum(s["i_typ"] for s in loads)
    step = max(s["i_peak"] - s["i_typ"] for s in loads)
    return run + step, run, step


# ── graph helpers ─────────────────────────────────────────────────────────────

def source(graph):
    return _pins.get(graph, "source", "composer") if not isinstance(graph, (list, tuple)) else "composer"


def _off_robot(v):
    port = v.port or ((v.mdef.get("ports_in") or [None])[0])
    return port == "off_robot"


def mass_g(views, graph=None, load=False):
    """(grams, how): graph.mass_g or numbers["mass_g"] when given (the whole robot), else every
    on-robot component plus graph.extra_mass_g. load=True adds what the robot carries: each arm's
    payload_g, or with no arm the goal's numbers["payload_g"] ("a rover that weighs 2 kilograms")"""
    g = graph if graph is not None and not isinstance(graph, (list, tuple)) else None
    nums = (_pins.get(g, "numbers") or {}) if g is not None else {}
    given = (_pins.get(g, "mass_g") or nums.get("mass_g")) if g is not None else None
    if given:
        return float(given), "given"
    total = sum(_comp(cid).get("mass_g") or 0 for v in views if not _off_robot(v) for ids in v.slots.values() for cid in ids)
    total += sum(printed_g(v) for v in views if not _off_robot(v))
    extra = (_pins.get(g, "extra_mass_g") or 0) if g is not None else 0
    how = "parts" if not extra else "parts + extra"
    if load:
        arms = [v for v in views if v.type == "arm_ndof"]
        carried = sum(float(v.params.get("payload_g") or 0) for v in arms) if arms else float(nums.get("payload_g") or 0)
        if carried:
            return float(total + extra + carried), how + " + load %g g" % carried
    return float(total + extra), how


def printed_g(v):
    """mass of a module's printed parts (mount_parts x printed / printed_planned mass_g; a count may be a param name)"""
    data = components.load()
    parts = dict(data.get("printed_planned", {}), **data.get("printed", {}))
    total = 0.0
    for name, n in v.mdef.get("mount_parts") or []:
        n = v.params.get(n, 1) if isinstance(n, str) else n
        total += float((parts.get(name) or {}).get("mass_g") or 0) * float(n or 0)
    return total


def _template_exception(views, graph):
    """the logic5 loads the template-only exception allows (one small servo), else []"""
    r = _rule("no_servo_on_5vsys")
    ex = r.get("except") or {}
    on = [(mid, cid) for mid, cid, rail, kind, _ in loads(views) if rail == r.get("rail") and kind in r.get("loads", [])]
    if (on and ex.get("source") == source(graph) and len(on) <= ex.get("max", 0)
            and all(_comp(c).get("kind") == ex.get("kind") for _, c in on)
            and all(((_comp(c).get("mech") or {}).get("stall_a") or [0, 99])[1] <= ex.get("max_stall_a", 0) for _, c in on)):
        return on
    return []


def loads(views):
    """[(module id, component id, rail, kind, supply)] for every powered component (supplies excluded)"""
    out = []
    for v in views:
        if v.type == "servo_power":
            continue
        for ids in v.slots.values():
            for cid in ids:
                sup = (_comp(cid).get("needs") or {}).get("supply")
                if not sup or cid == "unoq":
                    continue
                rail = v.rail if v.rail and sup["rail"] == v.mdef.get("supply_rail") else sup["rail"]
                out.append((v.id, cid, rail, _comp(cid).get("kind"), sup))
    return out


def _uniq(xs):
    out = []
    for x in xs:
        if x not in out:
            out.append(x)
    return out


def _supply_of(views):
    """(module view, supply component id, pack component id or None) of the servo_power module"""
    for v in views:
        if v.type == "servo_power":
            sup = (v.slots.get("supply") or [None])[0]
            pack = (v.slots.get("pack") or [None])[0]
            return v, sup, pack
    return None, None, None


def _jim_source(views):
    for v in views:
        if v.type == "power_jim":
            return v, (v.slots.get("source") or [None])[0]
    return None, None


def bank_mah_5v(cid):
    """a bank's capacity at its 5 V output: capacity_mah x capacity_v / 5 V x efficiency when the data
    quotes the cell capacity (capacity_v, e.g. 3.7 V), else capacity_mah as given"""
    c = _comp(cid)
    cap = c.get("capacity_mah")
    if not cap or not c.get("capacity_v"):
        return cap
    out_v = ((c.get("power") or {}).get("out") or [5.0])[0]
    return cap * float(c["capacity_v"]) / out_v * float(c.get("efficiency") or physics().get("boost_eff", 1.0))


def _rails(views, graph):
    """[rail dict] with the loads behind each; the shared core of power_budget and the current checks"""
    rails_data = components.rails()
    ld = loads(views)
    tmpl = _template_exception(views, graph)
    tmpl_keys = set(tmpl)
    out = []

    # jim's input: USB-C (bank or wall supply) or VIN (a pack)
    pv, src = _jim_source(views)
    jim_ld = [x for x in ld if x[2] in ("logic3", "logic5")]
    sc = _comp(src) if src else {}
    if src and sc.get("kind") in ("lipo", "battery"):
        rid, volts, imax = "vin", list((sc.get("power") or {}).get("v") or []), (sc.get("out") or {}).get("i_max")
    else:
        out_a = ((sc.get("power") or {}).get("out") or [None, None])[1] or (sc.get("out") or {}).get("i_max")
        rid, volts = "usb_c", rails_data["usb_c"]["v"]
        imax = min(rails_data["usb_c"]["i_max"], out_a) if out_a else rails_data["usb_c"]["i_max"]
    board = rails_data.get("board_load_a", 0.0)
    out.append({"id": rid, "source": sc.get("label") or src, "v": volts, "i_max": imax,
                "i_peak": board + sum(x[4]["i_peak"] for x in jim_ld),
                "i_typ": board + sum(x[4]["i_typ"] for x in jim_ld),
                "loads": _uniq([v.id for v in views if v.type == "core_unoq"] + [x[0] for x in jim_ld]),
                "capacity_mah": bank_mah_5v(src) if src else None, "detail": jim_ld})
    for rid, key in (("logic5", "v5_sys_spare"), ("logic3", "v3_3")):
        rl = [x for x in ld if x[2] == rid and (x[0], x[1]) not in tmpl_keys]
        if rl:
            out.append({"id": rid, "source": "jim's %s pin" % ("5V" if rid == "logic5" else "3.3V"),
                        "v": rails_data[key]["v"], "i_max": rails_data[key]["i_max"],
                        "i_peak": sum(x[4]["i_peak"] for x in rl), "i_typ": sum(x[4]["i_typ"] for x in rl),
                        "loads": _uniq(x[0] for x in rl), "capacity_mah": None, "detail": rl})
    srv = [x for x in ld if x[2] in ("servo5", "pump5")]
    if srv:
        sv, sup, pack = _supply_of(views)
        so = _comp(sup).get("out") or {} if sup else {}
        worst, run, step = supply_worst_a([x[4] for x in srv])
        rid = "servo5" if any(x[2] == "servo5" for x in srv) else "pump5"
        out.append({"id": rid, "source": _comp(sup).get("label") if sup else None, "v": so.get("v"),
                    "i_max": so.get("i_max"), "i_peak": worst, "i_typ": run, "step": step,
                    "loads": _uniq(x[0] for x in srv), "capacity_mah": _comp(pack).get("capacity_mah") if pack else None,
                    "detail": srv, "supply": sup, "pack": pack})
    for v in views:
        if v.type != "drive_diff2":
            continue
        ml = [x for x in ld if x[2] == "motor" and x[0] == v.id]
        pack = (v.slots.get("pack") or [None])[0]
        pc = _comp(pack) if pack else {}
        out.append({"id": "motor" if v.id == next(w.id for w in views if w.type == "drive_diff2") else "motor_" + v.id,
                    "source": pc.get("label") or pack, "v": list((pc.get("power") or {}).get("v") or []),
                    "i_max": pc.get("i_max"), "i_peak": supply_worst_a([x[4] for x in ml])[0], "i_typ": sum(x[4]["i_typ"] for x in ml),
                    "step": supply_worst_a([x[4] for x in ml])[2], "all_stall": sum(x[4]["i_peak"] for x in ml),
                    "loads": [v.id], "capacity_mah": pc.get("capacity_mah"), "detail": ml})
    return out


def power_budget(graph):
    """plan v2 "power": rails with i_max / i_peak / loads, the shortest battery runtime, notes"""
    views = _pins.views_of(graph)
    rails = _rails(views, graph)
    phys = physics()
    notes = []
    times = []
    for r in rails:
        if r.get("capacity_mah") and r["i_typ"] > 0:
            t = runtime_min(r["capacity_mah"], r["i_typ"], phys)
            r["runtime_min"] = round(t, 1)
            times.append(t)
        if r["i_max"] is None and r["id"] in ("motor", "vin"):
            notes.append("the %s pack states no current limit; driver_current covers the motor channels" % r["id"])
    tmpl = _template_exception(views, graph)
    if tmpl:
        notes.append((_rule("no_servo_on_5vsys").get("except") or {}).get("warn", ""))
    clean = [{k: (_r(v) if k in ("i_max", "i_peak") and isinstance(v, (int, float)) else v)
              for k, v in r.items() if k in ("id", "source", "v", "i_max", "i_peak", "loads", "runtime_min")} for r in rails]
    return {"rails": clean, "runtime_min": round(min(times)) if times else None, "notes": notes}


# ── the checks ────────────────────────────────────────────────────────────────

def _jim_checks(views, graph):
    out = []
    n = sum(1 for v in views if v.type == "core_unoq")
    out.append(make("jim_present", "ok" if n == 1 else "fail", n, 1, "modules",
                    "jim (the UNO Q) is the one main computer", {"core_unoq": n}, code="physics"))
    pj = [v for v in views if v.type == "power_jim"]
    rv = _rule("jim_vin_7v")
    vmin_rule = rv.get("min_v", (_comp("unoq").get("power") or {}).get("vin", [7.0])[0])
    if len(pj) != 1:
        out.append(make("jim_power", "fail", len(pj), 1, "inputs", "jim takes exactly one power input", {"power_jim": len(pj)}))
        return out
    src = (pj[0].slots.get("source") or [None])[0]
    sc = _comp(src)
    feed = _rule("no_driver_5v_to_jim")
    if src in feed.get("from", []):
        out.append(make("jim_power", "fail", None, None, None, feed["why"], {"source": src}, pj[0].id, "power"))
    elif sc.get("kind") in ("lipo", "battery"):
        vmin = ((sc.get("power") or {}).get("v") or [0])[0]
        out.append(make("jim_power", "ok" if vmin >= vmin_rule else "fail", vmin, vmin_rule, "V",
                        rv.get("why", "VIN needs 7.0 V or more"), {"source": src, "v_min": vmin}, pj[0].id, "power"))
    elif mobile(views) and sc.get("kind") in TETHERED:
        out.append(make("jim_power", "fail", None, None, None, "a robot that moves itself can't stay plugged into the wall: "
                        "jim needs a power bank (or a 2S+ pack on VIN)", {"source": src}, pj[0].id, "power"))
    else:
        out.append(make("jim_power", "ok", None, None, None, "jim runs from its USB-C input", {"source": src}, pj[0].id))
    sv, sup, pack = _supply_of(views)
    if sv is not None and sup:
        if mobile(views) and _comp(sup).get("kind") in TETHERED:
            out.append(make("servo_power_mobile", "fail", None, None, None, "a robot that moves itself can't drag a %s along: "
                            "its servos need a BEC and a pack it carries" % _comp(sup).get("label", sup), {"supply": sup}, sv.id, "power"))
        need_v = ((_comp(sup).get("needs") or {}).get("supply") or {}).get("v")
        if _comp(sup).get("kind") == "bec" and need_v:
            pv = ((_comp(pack).get("power") or {}).get("v") or [0])[0] if pack else 0
            out.append(make("bec_input", "ok" if pv >= need_v[0] - 1e-9 else "fail", pv, need_v[0], "V",
                            "the %s needs at least %g V in; the %s gives %g V when nearly empty" % (
                                _comp(sup).get("label", sup), need_v[0], _comp(pack).get("label", pack) if pack else "missing pack", pv),
                            {"supply": sup, "pack": pack}, sv.id, "power"))
    return out


TETHERED = ("usb_supply", "bench_psu")


def _rail_checks(views, graph, rails):
    out = []
    phys = physics()
    r5 = _rule("no_servo_on_5vsys")
    on5 = [(mid, cid) for mid, cid, rail, kind, _ in loads(views) if rail == r5.get("rail") and kind in r5.get("loads", [])]
    tmpl = _template_exception(views, graph)
    if on5 and tmpl:
        out.append(make("no_power_on_5vsys", "warn", len(on5), (r5.get("except") or {}).get("max"), "loads",
                        (r5.get("except") or {}).get("warn", ""), {"loads": ["%s.%s" % x for x in on5], "counted_on": "usb_c"},
                        on5[0][0], "power"))
    elif on5:
        out.append(make("no_power_on_5vsys", "fail", len(on5), 0, "loads", r5.get("why", ""),
                        {"loads": ["%s.%s" % x for x in on5]}, on5[0][0], "power"))
    else:
        out.append(make("no_power_on_5vsys", "ok", 0, 0, "loads", r5.get("why", "")))
    rs = _rule("servo_supply")
    need_supply = [x for x in loads(views) if x[2] in rs.get("rails", [])]
    if need_supply and not any(v.type == rs.get("module") for v in views):
        out.append(make("servo_supply", "fail", None, None, None, rs.get("why", ""),
                        {"loads": _uniq(x[0] for x in need_supply)}, need_supply[0][0], "power"))
    sc = _rule("servo_supply_current")
    for r in rails:
        cid = "rail_current_" + r["id"]
        nums = {"i_peak": _r(r["i_peak"]), "i_max": r["i_max"], "loads": r["loads"]}
        if r["id"] in ("servo5", "pump5"):
            nums.update(running=_r(r["i_typ"]), largest_step=_r(r.get("step")), supply=r.get("supply"))
            why = "running %.2f A + the largest stall step %.2f A on %s" % (r["i_typ"], r.get("step", 0), r.get("source") or "no supply")
        elif r["id"].startswith("motor"):
            nums.update(running=_r(r["i_typ"]), largest_step=_r(r.get("step")), all_stall=_r(r.get("all_stall")))
            why = "running %.2f A + the largest stall step %.2f A from the %s" % (r["i_typ"], r.get("step", 0), r.get("source") or "pack")
        elif r["id"] in ("usb_c", "vin"):
            nums.update(board=components.rails().get("board_load_a"))
            why = "jim's own %.1f A plus its 5V and 3.3V loads" % components.rails().get("board_load_a", 0)
        else:
            why = "sum of the peak currents on %s" % r["id"]
        if r["i_max"] is None:
            if r["id"] in ("servo5", "pump5"):
                continue          # servo_supply already failed: no supply to measure against
            out.append(make(cid, "ok", r["i_peak"], None, "A", why + "; the source states no limit", nums, r["loads"][0] if r["loads"] else None))
            continue
        lvl = "ok" if r["i_peak"] <= r["i_max"] + 1e-9 else "fail"
        out.append(make(cid, lvl, r["i_peak"], r["i_max"], "A", why, nums, r["loads"][0] if r["loads"] else None, "power"))
        if r["id"].startswith("motor") and r.get("all_stall", 0) > r["i_max"] + 1e-9:
            out.append(make("motor_stall_together", "warn", r["all_stall"], r["i_max"], "A",
                            "if every wheel jams at once the motors draw %.2f A and the %s (%.1f A) sags; jim is on its own "
                            "supply, so it won't reset" % (r["all_stall"], r.get("source") or "pack", r["i_max"]),
                            {"all_stall": _r(r["all_stall"]), "i_max": r["i_max"], "loads": r["loads"]}, r["loads"][0], "power"))
        if r["id"] in ("servo5", "pump5"):
            held = []
            for v in views:
                srv = [c for ids in v.slots.values() for c in ids if _comp(c).get("kind") == "servo"]
                held += [srv[i] for i in v.mdef.get("load_joints", []) if i < len(srv)]
                held += srv if v.mdef.get("holds_load") and not v.mdef.get("load_joints") else []
            if held:
                stall = sum((_comp(c).get("needs") or {}).get("supply", {}).get("i_peak", 0) for c in held)
                out.append(make("servo_stall_together", "ok" if stall <= r["i_max"] + 1e-9 else "warn", stall, r["i_max"], "A",
                                sc.get("why", "the load joints could stall together"), {"servos": held}, r["loads"][0], "power"))
    return out


def _arm_checks(views, graph):
    out = []
    phys = physics()
    sf = phys["servo_sf"]
    for v in views:
        if v.type != "arm_ndof":
            continue
        srv = list(v.slots.get("servo") or [])
        n = len(srv)
        link_mm = arm_link_mm(v)
        payload = float(v.params.get("payload_g") or 0)
        link_g = float(v.params.get("link_g") or 0)
        tip = [w for w in views if w.type == "gripper" and (w.parent in (None, v.id))]
        tip_g = sum(_comp(c).get("mass_g") or 0 for w in tip[:1] for ids in w.slots.values() for c in ids)
        servo_g = [_comp(c).get("mass_g") or 0 for c in srv]
        for j in range(1, n):
            items = arm_items(j, n, link_mm, payload, servo_g, link_g, tip_g)
            tau = hold_torque_kgcm(items)
            have = ((_comp(srv[j]).get("mech") or {}).get("torque_kgcm") or [0])[0]
            name = JOINT_NAMES[j] if j < len(JOINT_NAMES) else "joint %d" % j
            out.append(make("servo_hold_%s_%d" % (v.id, j), "ok" if sf * tau <= have + 1e-9 else "fail", sf * tau, have, "kg·cm",
                            "the %s %s must give %.1f x the %.2f kg·cm it holds" % (name, srv[j], sf, tau),
                            {"joint": name, "servo": srv[j], "tau": _r(tau), "sf": sf, "payload_g": payload, "reach_mm": (n - 1) * link_mm,
                             "link_mm": link_mm, "link_g": link_g, "tip_g": tip_g, "items": [[g, _r(cm)] for g, cm in items]},
                            v.id, "payload"))
        pmax = phys["payload_max_g"]
        out.append(make("payload_limit", "ok" if payload <= pmax else "fail", payload, pmax, "g",
                        "an arm on jim's parts lifts at most %d g" % pmax, {"payload_g": payload}, v.id, "payload"))
    out += _head_and_leg_checks(views, graph)
    return out


def _hold(v, idx, tau, name, nums, code="payload"):
    """one servo_hold check over the weakest servo of `idx` (all of them must hold tau)"""
    phys = physics()
    sf = phys["servo_sf"]
    srv = v.slots.get("servo") or []
    weakest = min(idx, key=lambda i: (((_comp(srv[i]).get("mech") or {}).get("torque_kgcm") or [0])[0], i))
    have = ((_comp(srv[weakest]).get("mech") or {}).get("torque_kgcm") or [0])[0]
    nums = dict(nums, joint=name, servo=srv[weakest], tau=_r(tau), sf=sf, indexes=list(idx))
    return make("servo_hold_%s_%d" % (v.id, weakest), "ok" if sf * tau <= have + 1e-9 else "fail", sf * tau, have, "kg·cm",
                nums.pop("why") % {"need": sf * tau, "have": have, "servo": _comp(srv[weakest]).get("label", srv[weakest])},
                nums, v.id, code)


def _head_and_leg_checks(views, graph):
    """pan-tilt: the tilt servo holds payload_g at offset_mm (the phone when phone_camera rides on top, or the goal's
    payload); legs: each hip servo holds (body + payload) / stance_legs at femur_mm"""
    out = []
    phys = physics()
    nums = (_pins.get(graph, "numbers") or {}) if graph is not None and not isinstance(graph, (list, tuple)) else {}
    carriers = any(v.type in ("arm_ndof", "drive_diff2", "drive_lego", "leg_2dof") for v in views)
    for v in views:
        srv = v.slots.get("servo") or []
        if v.type == "pan_tilt" and len(srv) >= 2:
            pay = float(v.params.get("payload_g") or 0)
            src = "param"
            asked = float(nums.get("payload_g") or nums.get("object_g") or 0)
            if not carriers and asked > pay:
                pay, src = asked, "goal"
            if not pay and any(w.type == "phone_camera" for w in views):
                pay, src = float(components.object_grams("phone") or 0), "phone"
            off = v.params.get("offset_mm")
            if off is None:
                continue                      # no lever arm in the data yet
            tau = pay / 1000.0 * float(off) / 10.0
            out.append(_hold(v, [1], tau, "tilt", {"payload_g": pay, "payload_from": src, "offset_mm": off,
                       "why": "the tilt servo holds %g g %g cm off its axis: it needs %%(need).1f kg·cm and the %%(servo)s gives "
                              "%%(have).1f" % (pay, float(off) / 10.0)}))
        elif v.type == "leg_2dof" and srv:
            leg = v.params.get("femur_mm") or v.params.get("leg_mm")
            legs = len(srv) // 2                  # two joints per leg
            sup = v.mdef.get("stance_legs") or (legs - 1)   # feet down in the creep gait (data), else all but one
            if not leg or sup < 1:
                continue
            body, how = mass_g(views, graph)
            pay = max(float(v.params.get("payload_g") or 0), float(nums.get("payload_g") or 0))
            per = (body + pay) / float(sup)
            tau = per / 1000.0 * float(leg) / 10.0
            out.append(_hold(v, list(range(len(srv))), tau, "leg", {"payload_g": pay, "body_g": _r(body, 1), "leg_mm": leg,
                       "support_legs": sup, "why": "each leg carries %g g (%g g robot + %g g load over %d feet) %g cm out: it "
                       "needs %%(need).1f kg·cm and the %%(servo)s gives %%(have).1f" % (round(per), round(body), pay, sup, float(leg) / 10.0)},
                       code="payload"))
    return out


def arm_link_mm(v):
    """one link's length: reach_mm (a stated reach, set by the composer) / (n - 1), else link_mm"""
    n = len(v.slots.get("servo") or [])
    reach = v.params.get("reach_mm")
    if reach and n > 1:
        return float(reach) / (n - 1)
    return float(v.params.get("link_mm") or 0)


def clamped_base(graph):
    """True once repair clamped the base to the desk (a repair record with "clamped": true)"""
    if graph is None or isinstance(graph, (list, tuple)):
        return False
    return any(isinstance(r, dict) and r.get("clamped") for r in (_pins.get(graph, "repairs") or []))


def mobile(views):
    """a robot that moves itself (wheels or legs) can't stay plugged in or clamped down"""
    return any(v.type in ("drive_diff2", "drive_lego", "leg_2dof") for v in views)


def plate_mm(views):
    """(nx, ny, short side mm, how) of the chassis plate: its plate param, else the policy max"""
    pitch = _comp("lego_technic").get("pitch", 8.0)
    pol = components.plate_policy()
    for v in views:
        if v.type in ("chassis_car", "chassis_base"):
            plate = v.params.get("plate")
            how = "param"
            if not plate:
                plate, how = pol.get(v.mdef.get("plate", ""), {}).get("max", [0, 0]), "policy max"
            return plate[0], plate[1], min(plate) * pitch, how
    return None


def arm_moving_masses(v, views):
    """[(grams, mm from the arm's base axis)] of what swings out when the arm reaches flat: the payload and
    the gripper at the tip, each link at its middle, each servo past the shoulder at its joint (G2 parity)"""
    srv = list(v.slots.get("servo") or [])
    n = len(srv)
    L = arm_link_mm(v)
    reach = (n - 1) * L
    link_g = float(v.params.get("link_g") or _printed_mass("arm_link"))
    tip = [w for w in views if w.type == "gripper" and (w.parent in (None, v.id))]
    # the gripper's first unit (its servo) rides at the tip, as layout.js places it
    tip_g = sum(float(_comp(ids[0]).get("mass_g") or 0) for w in tip[:1] for ids in list(w.slots.values())[:1] if ids)
    out = [(float(v.params.get("payload_g") or 0), reach, "payload")]
    if tip_g:
        out.append((tip_g, reach, "gripper"))
    for k in range(1, n):
        if link_g:
            out.append((link_g, (k - 0.5) * L, "link %d" % k))
    for k in range(2, n):
        out.append((float(_comp(srv[k]).get("mass_g") or 0), (k - 1) * L, srv[k]))
    return out, reach


def _printed_mass(name):
    data = components.load()
    return float((data.get("printed", {}).get(name) or data.get("printed_planned", {}).get(name) or {}).get("mass_g") or 0)


def _hull_margin(poly, x, y):
    """signed distance from (x, y) to the nearest edge of the convex hull of poly (> 0 inside), as layout.js edgeMargin"""
    pts = sorted(set((float(a), float(b)) for a, b in poly))
    if len(pts) < 3:
        return float("-inf")

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lower, upper = [], []
    for q in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], q) <= 0:
            lower.pop()
        lower.append(q)
    for q in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], q) <= 0:
            upper.pop()
        upper.append(q)
    hull = lower[:-1] + upper[:-1]                 # counter-clockwise
    best = float("inf")
    for k in range(len(hull)):
        (ax, ay), (bx, by) = hull[k], hull[(k + 1) % len(hull)]
        ln = math.hypot(bx - ax, by - ay) or 1.0
        best = min(best, ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / ln)
    return best


DIRS = ((1, 0), (-1, 0), (0, 1), (0, -1))


def arm_margin_mm(geo, base, moving, m_robot):
    """layout.js stability's arm test with the arm's own parts: the robot's centre of mass (geo com, its mass
    m_robot, payload excluded) plus each moving mass swung out from base along +-x/+-y; the worst signed
    distance of the combined centre of mass to the support hull's edge, in mm (> 0: it stands)"""
    sx, sy = geo["com"][0] * m_robot, geo["com"][1] * m_robot
    M = m_robot + sum(g for g, _, name in moving if name == "payload")
    worst = None
    for ux, uy in DIRS:
        x, y = sx, sy
        for g, r, name in moving:
            if name == "payload":                 # added at the tip (not part of the robot)
                x += g * (base[0] + ux * r)
                y += g * (base[1] + uy * r)
            else:                                 # already in the robot at the base column: shifted out
                x += g * ux * r
                y += g * uy * r
        mg = _hull_margin(geo["support"], x / M, y / M)
        worst = mg if worst is None else min(worst, mg)
    return worst


def fallback_geometry(views, graph, plate):
    """no layout: a conservative stand-in, the plate rectangle as support, the robot's centre of mass at the
    plate centre, the arm on base.center (or the middle of the front edge on chassis.front)"""
    px, py = plate[0] * plate_pitch(), plate[1] * plate_pitch()
    m_robot, how = mass_g(views, graph)
    geo = {"support": [[0, 0], [px, 0], [px, py], [0, py]], "com": [px / 2.0, py / 2.0, None], "mass_g": m_robot,
           "arms": {}, "from": "fallback (plate centre, %s)" % how}
    for v in views:
        if v.type == "arm_ndof":
            geo["arms"][v.id] = [px, py / 2.0] if v.port == "chassis.front" else [px / 2.0, py / 2.0]
    return geo


def plate_pitch():
    return float(_comp("lego_technic").get("pitch", 8.0))


def _top_up(geo, m_geo, views, graph, plate):
    """a layout geometry whose mass_g is under the robot's parts + printed parts (layout_hint's estimate
    leaves the printed plate, tray and posts out): the missing grams go at the plate centre, where the
    plate and jim's deck sit. Adds nothing once the geometry carries the full mass (layout.js does)."""
    m_all = mass_g(views, graph)[0]
    gap = m_all - m_geo
    if gap <= 1.0 or not plate or not geo.get("com"):
        return geo, m_geo
    cx, cy = plate[0] * plate_pitch() / 2.0, plate[1] * plate_pitch() / 2.0
    com = list(geo["com"])
    com[0] = (com[0] * m_geo + cx * gap) / m_all
    com[1] = (com[1] * m_geo + cy * gap) / m_all
    return dict(geo, com=com, mass_g=m_all, topped_up_g=round(gap, 1)), m_all


def _tip_checks(views, graph, geometry):
    """arm tipping (layout.js stability, arm parts included) and, for a moving robot with layout geometry,
    a_tip = g * margin / com height >= tip_sf * accel. geometry (from the layout, plate frame, mm):
    {"support": [[x, y], ...], "com": [x, y, z], "mass_g": g, "arms": {module id: [x, y]}}; without it the
    arm test runs on fallback_geometry and keeps arm_tip_frac of the edge distance in reserve"""
    out = []
    phys = physics()
    plate = plate_mm(views)
    clamped = clamped_base(graph)
    geo = geometry if geometry and geometry.get("support") and geometry.get("com") else None
    fb = fallback_geometry(views, graph, plate) if plate else None
    for v in views:
        if v.type != "arm_ndof" or not (geo or fb):
            continue
        use = geo if geo and v.id in (geo.get("arms") or {}) else fb
        if use is None:
            continue
        m_robot = float(use.get("mass_g") or mass_g(views, graph)[0])
        if use is geo:
            use, m_robot = _top_up(use, m_robot, views, graph, plate)
        base = use["arms"][v.id]
        moving, reach = arm_moving_masses(v, views)
        worst = arm_margin_mm(use, base, moving, m_robot)
        still = _hull_margin(use["support"], use["com"][0], use["com"][1])
        need = 0.0 if use is not fb else (1.0 - phys["arm_tip_frac"]) * still     # the fallback keeps a reserve
        payload = moving[0][0]
        nums = {"payload_g": payload, "reach_mm": reach, "m_robot_g": round(m_robot, 1), "margin_mm": _r(worst, 1),
                "reserve_mm": _r(need, 1), "base": [_r(base[0], 1), _r(base[1], 1)],
                "geometry": "layout" if use is not fb else use["from"], "topped_up_g": use.get("topped_up_g"),
                "moving": [[_r(g, 1), _r(r, 1), name] for g, r, name in moving], "clamped": clamped}
        if worst > need + 1e-9:
            lvl, why = "ok", "%g g held %g cm out stays upright: its weight lands %.0f mm inside the base's edge" % (
                payload, reach / 10.0, worst)
        elif clamped:
            lvl, why = "warn", ("%g g held %g cm out (with the arm's own links and servos) would tip the %g g robot over "
                                "its edge, so the base is clamped to the desk" % (payload, reach / 10.0, round(m_robot)))
        else:
            lvl, why = "fail", ("%g g held %g cm out, with the arm's own links and servos, would tip the %g g robot over "
                                "its edge" % (payload, reach / 10.0, round(m_robot)))
        out.append(make("tipping_arm_%s" % v.id, lvl, worst, need, "mm", why, nums, v.id, "physics"))
    if geo is not None and mobile(views) and geo["com"][2]:
        marg = _hull_margin(geo["support"], geo["com"][0], geo["com"][1])
        a = tip_accel(max(marg, 0.0), geo["com"][2], phys)
        need = phys["tip_sf"] * phys["accel"]
        out.append(make("tipping", "ok" if a >= need - 1e-9 else "warn", a, need, "m/s²",
                        "it would tip when braking harder than %.2f m/s²; it plans %.2f (x%.1f to spare)" % (a, phys["accel"], phys["tip_sf"]),
                        {"margin_mm": _r(marg, 1), "com_z_mm": geo["com"][2]}, None, "physics"))
    elif geometry and geometry.get("d_mm") and geometry.get("h_mm"):
        a = tip_accel(geometry["d_mm"], geometry["h_mm"], phys)
        need = phys["tip_sf"] * phys["accel"]
        arm = any(v.type == "arm_ndof" for v in views)
        out.append(make("tipping", "ok" if a >= need - 1e-9 else ("fail" if arm else "warn"), a, need, "m/s²",
                        "it would tip when braking harder than %.2f m/s²; it plans %.2f (x%.1f to spare)" % (a, phys["accel"], phys["tip_sf"]),
                        {"d_mm": geometry["d_mm"], "h_mm": geometry["h_mm"]}, None, "physics"))
    return out


def _drive_checks(views, graph):
    out = []
    phys = physics()
    m_g, how = mass_g(views, graph, load=True)
    for v in views:
        if v.type != "drive_diff2":
            continue
        motors = v.slots.get("motor") or []
        drv = (v.slots.get("driver") or [None])[0]
        wheel = (v.slots.get("wheel") or [None])[0]
        pack = (v.slots.get("pack") or [None])[0]
        if not motors:
            continue
        mot = motors[0]
        mc, dc = _comp(mot), _comp(drv)
        dn = dc.get("needs") or {}
        drop = dn.get("drop_v", 0.0)
        pv = (_comp(pack).get("power") or {}).get("v") or [0, 0]
        rating = (mc.get("mech") or {}).get("torque_at_v") or mc.get("rating_v") or [0, 0]
        volts = min(pv[0] - drop, rating[1])          # the pack sagged under load (its minimum), less the driver's drop
        stall = motor_stall_kgcm(mot, volts)
        wf, ff = drive_fracs(phys)
        limit, warn_at = ff * stall, wf * stall
        d_mm = _comp(wheel).get("d") or 0
        tau = drive_torque_kgcm(m_g / 1000.0, d_mm, len(motors), phys)
        lvl = "fail" if tau > limit + 1e-9 else "warn" if tau > warn_at + 1e-9 else "ok"
        why = ("each motor needs %.2f kg·cm to move %g g up a %g° slope; with the pack sagged to %.1f V a %s stalls at %.2f, "
               "so it can give %.2f (%.0f %%)") % (tau, round(m_g), phys["slope_deg"], volts, mc.get("label", mot), stall, limit, ff * 100)
        if lvl == "warn":
            why += "; above %.0f %% (%.2f) %s" % (wf * 100, warn_at, DRIVE_WARN_WHY)
        out.append(make("drive_torque_%s" % v.id, lvl, tau, limit, "kg·cm", why,
                        {"mass_g": _r(m_g, 1), "mass_from": how, "wheel_d_mm": d_mm, "n_motors": len(motors), "motor_v": _r(volts, 2),
                         "stall_kgcm": _r(stall), "warn_frac": wf, "fail_frac": ff, "warn_at": _r(warn_at),
                         "force_n": _r(drive_force_n(m_g / 1000.0, phys))},
                        v.id, "physics"))
        ich = dc.get("i_channel")  # noqa (per-channel driver limit below)
        if ich:
            st = ((mc.get("mech") or {}).get("stall_a") or [0, 0])[1]
            it = (mc.get("needs") or {}).get("supply", {}).get("i_typ", 0)
            ok = st <= ich[1] + 1e-9 and it <= ich[0] + 1e-9
            out.append(make("driver_current_%s" % v.id, "ok" if ok else "fail", st, ich[1], "A",
                            "%s stalls at %.2f A; the %s gives %.1f A per channel (%.1f A peak)" % (mot, st, drv, ich[0], ich[1]),
                            {"driver": drv, "motor": mot, "stall_a": st, "i_typ": it, "i_channel": list(ich)}, v.id, "power"))
        if drop:
            vm = pv[0] - drop
            vmin = rating[0]
            out.append(make("driver_drop_%s" % v.id, "ok" if vm >= vmin - 1e-9 else "fail", vm, vmin, "V",
                            "the %s drops %.1f V, so the motors get %.1f V from a %.1f V pack" % (drv, drop, vm, pv[0]),
                            {"driver": drv, "pack": pack, "pack_v_min": pv[0], "drop_v": drop}, v.id, "power"))
    return out


def _lego_drive_checks(views, graph):
    """drive_torque for LEGO motors: the same formula, the motor's mech.torque_kgcm[1] as stall, mech.motors
    motors per unit, the module's wheel_d_mm; without torque data a WARN says it can't be checked"""
    out = []
    phys = physics()
    m_g, how = mass_g(views, graph, load=True)
    for v in views:
        if v.type != "drive_lego":
            continue
        units = v.slots.get("motor") or []
        mech = [(_comp(c).get("mech") or {}) for c in units]
        n = sum(int(m.get("motors") or (2 if _comp(c).get("kind") == "lego_double" else 1)) for c, m in zip(units, mech))
        d_mm = v.params.get("wheel_mm") or v.params.get("wheel_d_mm")
        if not units or not all(m.get("torque_kgcm") for m in mech) or not d_mm:
            out.append(make("drive_torque_%s" % v.id, "warn", None, None, "kg·cm",
                            "no torque data for the LEGO motors yet, so I can't say how much they can push", {"mass_g": _r(m_g, 1)},
                            v.id, "physics"))
            continue
        # LEGO motors list torque_kgcm as [running, stall]: the limit is the running torque or the stall
        # fraction, whichever is lower (a regulated motor pushing for the whole move)
        stall = min(m["torque_kgcm"][1] for m in mech)
        running = min(m["torque_kgcm"][0] for m in mech)
        wf, ff = drive_fracs(phys)
        limit = min(ff * stall, running)
        warn_at = min(wf * stall, limit)
        tau = drive_torque_kgcm(m_g / 1000.0, d_mm, n, phys)
        lvl = "fail" if tau > limit + 1e-9 else "warn" if tau > warn_at + 1e-9 else "ok"
        why = ("each LEGO motor needs %.2f kg·cm to move %g g up a %g° slope and keeps up %.2f while running"
               % (tau, round(m_g), phys["slope_deg"], limit))
        if lvl == "warn":
            why += "; " + DRIVE_WARN_WHY
        out.append(make("drive_torque_%s" % v.id, lvl, tau, limit, "kg·cm", why,
                        {"mass_g": _r(m_g, 1), "mass_from": how, "wheel_d_mm": d_mm, "n_motors": n, "stall_kgcm": stall, "running_kgcm": running,
                         "warn_frac": wf, "fail_frac": ff, "force_n": _r(drive_force_n(m_g / 1000.0, phys))}, v.id, "physics"))
    return out


def _pin_checks(views, graph, alloc):
    out = []
    data = components.load()
    soft_max = data.get("defaults", {}).get("soft_servos", 2)
    sigs = _pins.signals(views)
    n_soft = sum(1 for s in sigs if s.cls == "soft_servo")
    rb = _rule("servo_board")
    out.append(make("servo_count", "ok" if n_soft <= soft_max else "fail", n_soft, soft_max, "servos",
                    rb.get("why", ""), {"soft_servos": n_soft}, next((s.mid for s in sigs if s.cls == "soft_servo"), None),
                    "too_many_signals"))
    err = None
    if alloc is None:
        try:
            alloc = _pins.allocate_full(graph)
        except _pins.PinShortage as e:
            err = e
            cap, n = next(iter(e.need.items()))
            out.append(make("pins_enough", "fail", sum(e.need.values()), 0, "pins short", str(e),
                            {"need": e.need, "have": e.have, "want": e.want, "cap": cap}, None, "too_many_signals"))
        except _pins.I2cClash as e:
            err = e
            out.append(make("i2c_addresses", "fail", None, None, None, str(e),
                            {"addr": ["0x%02X" % a for a in e.addrs], "module": e.mid, "component": e.cid, "against": e.against},
                            e.mid, "i2c_clash"))
    if alloc is not None:
        out.append(make("pins_enough", "ok", len(alloc.pins), None, "pins", "every signal has a pin",
                        {"pins": len(alloc.pins), "pca_channels": len(alloc.channels)}))
        out.append(make("i2c_addresses", "ok", None, None, None, "no two I2C devices share an address on a bus", {"buses": alloc.buses}))
        out.append(_levels(sigs, alloc))
    return out, alloc, err


def _levels(sigs, alloc):
    """5 V inputs only on v5_tolerant pins, ADC inputs <= adc_max_v, every signal on a pin with its cap"""
    table = components.pin_table()
    phys = physics()
    bad = []
    for s in sigs:
        pin = alloc.by_module.get(s.mid, {}).get(s.name)
        if pin is None or pin.startswith("pca9685"):
            continue
        t = table.get(pin, {})
        caps = t.get("caps", [])
        if s.cls in ("pwm", "adc") and s.cls not in caps:
            bad.append("%s on %s (no %s)" % (s.key, pin, s.cls))
        if s.cls == "adc" and (s.volts or 0) > phys["adc_max_v"] and s.key not in alloc.dividers:
            bad.append("%s gives %.1f V to the ADC on %s" % (s.key, s.volts, pin))
        if s.cls == "v5_in" and t.get("v5_tolerant") is not True and s.key not in alloc.dividers:
            bad.append("%s (%.1f V) on %s, not 5 V tolerant" % (s.key, s.volts or 0, pin))
    r = _rule("five_volt_pins")
    return make("logic_levels", "fail" if bad else "ok", len(bad), 0, "signals", r.get("why", "") if bad else "every signal is on a pin that takes its voltage",
                {"bad": bad, "dividers": list(alloc.dividers)}, None, "too_many_signals")


def _runtime_check(rails):
    phys = physics()
    times = [(r["id"], runtime_min(r["capacity_mah"], r["i_typ"], phys), r["capacity_mah"], r["i_typ"])
             for r in rails if r.get("capacity_mah") and r["i_typ"] > 0]
    if not times:
        return make("runtime", "ok", None, phys["runtime_warn_min"], "min", "everything runs from a wall supply", {})
    rid, t, cap, i = min(times, key=lambda x: x[1])
    lvl = "fail" if t < phys["runtime_fail_min"] else "warn" if t < phys["runtime_warn_min"] else "ok"
    return make("runtime", lvl, t, phys["runtime_warn_min"], "min",
                "%.0f %% of %d mAh at %.2f A on %s" % (phys["battery_usable"] * 100, cap, i, rid),
                {"rail": rid, "capacity_mah": cap, "i_avg": _r(i), "fail_min": phys["runtime_fail_min"],
                 "all": {x[0]: round(x[1], 1) for x in times}}, None, "power")


def check(graph, goal=None, hint=None, geometry=None, alloc=None):
    """every check with its numbers; alloc: a fixed pin Allocation to validate instead of allocating"""
    views = _pins.views_of(graph)
    rails = _rails(views, graph)
    cs = []
    if goal:
        hit = components.refuse(goal)
        cs.append(make("forbidden", "fail" if hit else "ok", hit["match"] if hit else None, None, None,
                       hit["reason"] if hit else "no refusal rule matches", dict(hit or {}), None, hit["code"] if hit else None))
    cs += _jim_checks(views, graph)
    cs += _rail_checks(views, graph, rails)
    cs += _arm_checks(views, graph)
    cs += _drive_checks(views, graph)
    cs += _lego_drive_checks(views, graph)
    pc, alloc, err = _pin_checks(views, graph, alloc)
    cs += pc
    cs += _tip_checks(views, graph, geometry)
    cs.append(_runtime_check(rails))
    if hint is not None and "fits" in hint:
        cs.append(make("size", "ok" if hint["fits"] else "fail", hint.get("need"), hint.get("plate"), None,
                       hint.get("why", "the estimated footprint fits the plate and decks"), dict(hint), None, "too_big"))
    return Report(cs, alloc, power_budget(graph), err)

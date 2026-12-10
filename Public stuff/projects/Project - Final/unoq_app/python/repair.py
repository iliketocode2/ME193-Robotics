"""Deterministic repairs for a module graph (writeup/PLAN_general.md G1.6). Stdlib only, Python 3.9.

    apply(graph, report) -> (graph, fixed)       one round: a repaired copy and the repairs it made
    apply_full(graph, report) -> (graph, fixed, suggest)
    run(graph, goal=None, hint=None, geometry=None, rounds=MAX_ROUNDS) -> Result
              the bounded loop: check, repair, check again; refusal when nothing more can be fixed
    refusal(report, graph=None) -> {code, reason, numbers, closest, rule} or None

graph is a modgraph.Graph (set_component, set_param, add, find, copy, repairs, numbers, owns,
owned_only). Each repair is a dict {"rule", "did", "why", "check"} appended to graph.repairs.
A repair never touches what the user fixed; it suggests instead ({"rule", "suggest", "why"}):
  - graph.fixed (optional set): "m4.servo", "arm_ndof.servo", "m4.link_mm", "drive_diff2.driver", ...
  - a reach or plate the goal states (graph.numbers["reach_mm"] / ["plate"]) is fixed
  - with graph.owned_only, a swap only picks components graph.owns() says the user has

Table, in order (every rule fires at most once per module per round):
  servo_hold fails        the joint's servo -> the first stronger servo that holds (servos sorted by
                          their lower torque bound: SG90 -> MG90S -> MG996R); at the strongest,
                          shorten the links to the library minimum; else refuse "payload"
  servo_count / soft_servo pins short   add servo_board (PCA9685); every servo moves to it
  servo_supply / rail_current_servo5|pump5 / a composed servo on logic5
                          servo back on servo5; add or grow servo_power: the smallest supply that
                          covers the worst current, a BEC (with its pack) on a moving robot, else a
                          bench supply; else refuse "power"
  driver_current fails    the next driver by continuous channel current (Maker Drive -> TB6612 ->
                          L298N) whose peak covers the stall and whose drop the pack can afford
  driver_drop fails       a driver without the drop that still covers the current; else suggest a 2S pack
  logic_levels / v5_in pins short       add 10 kOhm / 20 kOhm divider rows (pins.py may then use any pin)
  jim_power fails         jim's source -> defaults.power (the power bank)
  size fails              grow the plate to the policy max; then add an upper_deck; then refuse "too_big"
  tipping_arm fails       grow the base plate; then shorten the links; then refuse "physics"
  everything else         (drive_torque, payload_limit, runtime, i2c_addresses, pins_enough, tipping):
                          a suggestion, then the refusal names the check and its numbers
"""

import copy
import re
from collections import namedtuple

import components
import feasibility
import pins as _pins

MAX_ROUNDS = 6
_CARRY = ("fixed", "options", "mass_g", "extra_mass_g")

Result = namedtuple("Result", "graph report repairs suggest refusal rounds")


def _comps():
    return components.load()["components"]


def _label(cid):
    return _comps().get(cid, {}).get("label", cid)


def _fixed(g, m, key):
    fx = set(getattr(g, "fixed", None) or ())
    if "%s.%s" % (m.id, key) in fx or "%s.%s" % (m.type, key) in fx:
        return True
    if key == "plate" and (getattr(g, "numbers", None) or {}).get("plate"):
        return True                           # "with a 10 by 8 plate": the user's size stays
    if key in ("link_mm", "reach_mm") and m.type == "arm_ndof":
        return (getattr(g, "numbers", None) or {}).get("reach_mm") is not None or m.params.get("reach_mm") is not None
    return False


def _allowed(g, cid):
    if not getattr(g, "owned_only", False):
        return True
    owns = getattr(g, "owns", None)
    return bool(owns and owns(cid))


def _rec(rule, did, why, check=None, **extra):
    r = {"rule": rule, "did": did, "why": why}
    if check:
        r["check"] = check
    r.update(extra)
    return r


def _servo_chain():
    """servo ids by their lower torque bound, then data order"""
    ids = [c for c, v in _comps().items() if v.get("kind") == "servo" and (v.get("mech") or {}).get("torque_kgcm")]
    return sorted(ids, key=lambda c: (_comps()[c]["mech"]["torque_kgcm"][0], ids.index(c)))


def _driver_chain():
    """motor drivers that state a per-channel current, by continuous current, then data order"""
    ids = [c for c, v in _comps().items() if v.get("kind") == "motor_driver" and v.get("i_channel")]
    return sorted(ids, key=lambda c: (_comps()[c]["i_channel"][0], ids.index(c)))


def _views(g):
    return _pins.views_of(g)


# ── the table ─────────────────────────────────────────────────────────────────

def _fits(m):
    """servos the module's printed parts are made for (the intersection of their "for" lists that name servos);
    every servo when no printed part says"""
    data = components.load()
    parts = dict(data.get("printed_planned", {}), **data.get("printed", {}))
    servos = set(_servo_chain())
    ok = None
    for name, _ in m.spec.get("mount_parts") or []:
        fl = set((parts.get(name) or {}).get("for", [])) & servos
        if fl:
            ok = fl if ok is None else ok & fl
    return servos if ok is None else ok


def _servo_hold(g, report, out, suggest, done):
    for c in report.starting("servo_hold_"):
        if c.level != "fail" or ("shorten", c.module) in done or ("upgrade", c.module) in done:
            continue
        m = g.get(c.module)
        idx = c.numbers.get("indexes") or [int(c.id.rsplit("_", 1)[1])]
        cur = c.numbers.get("servo") or m.slots["servo"][idx[0]]
        need = c.value
        tq = lambda s: _comps()[s]["mech"]["torque_kgcm"][0]   # noqa: E731
        fit = _fits(m)
        better = [s for s in _servo_chain() if tq(s) > tq(cur) and s in fit]
        pick = next((s for s in better if tq(s) >= need and _allowed(g, s)), None)
        joint = c.numbers.get("joint")
        if pick and not _fixed(g, m, "servo"):
            for i in idx:
                if tq(m.slots["servo"][i]) < tq(pick):
                    g.set_component(m.id, "servo", pick, index=i)
            out.append(_rec("servo_hold", "%s -> %s at the %s" % (_label(cur), _label(pick), joint),
                            "the %s needs %.1f kg·cm; the %s gives %.1f" % (joint, need, _label(cur), c.limit), c.id))
            done.add(("upgrade", c.module))
            continue
        lim = (m.spec.get("params") or {}).get("link_mm", {})
        if m.type == "arm_ndof" and not _fixed(g, m, "link_mm") and lim.get("min") is not None                 and feasibility.arm_link_mm(_mod_view(g, m.id)) > lim["min"]:
            g.set_param(m.id, "link_mm", lim["min"])
            reach = (len(m.slots["servo"]) - 1) * lim["min"]
            out.append(_rec("servo_hold", "shortened the reach to %g cm" % (reach / 10.0),
                            "the %s can't hold %g g at %g cm" % (joint, c.numbers.get("payload_g"),
                                                               c.numbers.get("reach_mm") / 10.0), c.id))
            g.assumptions = [a for a in g.assumptions if not a.startswith("reach about")]
            g.assumptions.append("reach about %g cm (shortened so the %s holds the load)" % (reach / 10.0, joint))
            done.add(("shorten", c.module))
            continue
        strongest = max((s for s in fit), key=tq) if fit else cur
        suggest.append({"rule": "servo_hold", "suggest": "a lighter load" + (" or a shorter reach" if m.type == "arm_ndof" else ""),
                        "why": "the %s needs %.1f kg·cm and the strongest servo its parts fit (%s) gives %.1f"
                               % (joint, need, _label(strongest), tq(strongest)), "check": c.id})


def _servo_board(g, report, out, suggest, done):
    sc = report.get("servo_count")
    pe = report.get("pins_enough")
    short = pe is not None and pe.level == "fail" and "soft_servo" in (pe.numbers.get("need") or {})
    if ((sc is not None and sc.level == "fail") or short) and not g.has("servo_board"):
        n = len([s for s in _pins.signals(_views(g)) if s.cls == "soft_servo"])
        soft = components.load()["defaults"]["soft_servos"]
        g.add("servo_board", why="drives the servos over I2C")
        out.append(_rec("servo_board", "added a %s" % _label(components.module("servo_board")["slots"]["board"]["default"]),
                        "%d servos, %d software channels" % (n, soft), "servo_count"))


def _mobile(g):
    return feasibility.mobile(_views(g))


def _supply_pick(g, need, family):
    ids = [c for c, v in _comps().items() if v.get("kind") == family and (v.get("out") or {}).get("i_max")]
    cands = sorted(ids, key=lambda c: (_comps()[c]["out"]["i_max"], ids.index(c)))
    return next((c for c in cands if _comps()[c]["out"]["i_max"] >= need - 1e-9 and _allowed(g, c)), None), cands


def _pack_for(g, m, bec):
    """a pack whose minimum voltage the BEC accepts: the slot default first, then the slot kinds in data order"""
    need = ((_comps()[bec].get("needs") or {}).get("supply") or {}).get("v") or [0, 99]
    sdef = (m.spec.get("slots") or {}).get("pack") or {}
    ids = [sdef.get("default")] + [c for c, v in _comps().items() if v.get("kind") in sdef.get("kinds", [])]
    for c in ids:
        v = (_comps().get(c, {}).get("power") or {}).get("v")
        if c and v and v[0] >= need[0] - 1e-9 and v[1] <= need[1] + 1e-9 and _allowed(g, c):
            return c
    return None


def _set_pack(g, m, bec):
    pack = _pack_for(g, m, bec)
    if pack is None:
        return None
    if "pack" in m.slots:
        if m.slots["pack"] != [pack]:
            g.set_component(m.id, "pack", pack)
    else:
        m.slots["pack"], m.owned["pack"] = [pack], [bool(g.owns and g.owns(pack))]
    return pack


def _servo_power(g, report, out, suggest, done):
    ids = ("servo_supply", "rail_current_servo5", "rail_current_pump5", "no_power_on_5vsys", "servo_power_mobile", "bec_input")
    trig = [c for c in report.checks if c.level == "fail" and c.id in ids]
    if not trig:
        return
    moved = []
    if any(c.id == "no_power_on_5vsys" for c in trig):
        rf = next((r for r in components.rules() if r["id"] == "no_servo_on_5vsys"), {})
        for m in g.modules:
            if m.rail == rf.get("rail") and m.rail != m.spec.get("supply_rail") and not _fixed(g, m, "rail"):
                m.rail = m.spec.get("supply_rail")
                moved.append(m.id)
        if moved:
            out.append(_rec("servo_power", "moved %s off jim's 5V pin" % ", ".join(moved), rf.get("why", ""), "no_power_on_5vsys"))
    rails = feasibility._rails(_views(g), g)
    srv = next((r for r in rails if r["id"] in ("servo5", "pump5")), None)
    if srv is None:
        return
    need = srv["i_peak"]
    sp = g.find("servo_power")
    mob = _mobile(g)
    if sp:
        m = sp[0]
        cur = m.component("supply")
        fam = "bec" if mob else (_comps().get(cur, {}).get("kind") or "bench_psu")
        small = srv["i_max"] is not None and need <= srv["i_max"] + 1e-9
        if small and _comps().get(cur, {}).get("kind") == fam:
            if fam == "bec" and any(c.id == "bec_input" for c in trig):
                old = m.component("pack")
                pack = _set_pack(g, m, cur) if not _fixed(g, m, "pack") else None
                if pack and pack != old:
                    out.append(_rec("servo_power", "%s -> %s for the BEC" % (_label(old), _label(pack)),
                                    next(c.why for c in trig if c.id == "bec_input"), "bec_input"))
                else:
                    suggest.append({"rule": "servo_power", "suggest": "a pack the BEC accepts", "why": "", "check": "bec_input"})
            return
        pick, _ = _supply_pick(g, need, fam)
        if pick and pick != cur and not _fixed(g, m, "supply"):
            g.set_component(m.id, "supply", pick)
            extra = ""
            if _comps()[pick]["kind"] == "bec":
                pack = _set_pack(g, m, pick)
                extra = " on a %s" % _label(pack) if pack else ""
            out.append(_rec("servo_power", "%s -> %s%s" % (_label(cur), _label(pick), extra),
                            ("a moving robot carries its servo power" if mob and _comps().get(cur, {}).get("kind") != fam else
                             "the servos can draw %.2f A and the %s gives %.1f A" % (need, _label(cur), srv["i_max"] or 0)),
                            trig[0].id))
        else:
            suggest.append({"rule": "servo_power", "suggest": "a bigger 5-6 V supply",
                            "why": "the servos can draw %.2f A, more than any %s I know" % (need, fam), "check": trig[0].id})
        return
    family = "bec" if mob else "bench_psu"
    pick, _ = _supply_pick(g, need, family)
    if pick is None:
        suggest.append({"rule": "servo_power", "suggest": "a bigger 5-6 V supply",
                        "why": "the servos can draw %.2f A, more than any %s I know" % (need, family), "check": "servo_supply"})
        return
    m = g.add("servo_power", slots={"supply": pick}, why="its own 5-6 V supply for servos and pumps")
    extra = ""
    if _comps()[pick]["kind"] == "bec":
        pack = _set_pack(g, m, pick)
        extra = " on a %s" % _label(pack) if pack else ""
    out.append(_rec("servo_power", "added a %s%s" % (_label(pick), extra),
                    "servos and pumps get their own supply (%.2f A worst case)" % need, "servo_supply"))


def _drive_ok(dcid, motor, pack):
    d = _comps()[dcid]
    mc, pc = _comps()[motor], _comps().get(pack, {})
    ich = d.get("i_channel") or [0, 0]
    st = ((mc.get("mech") or {}).get("stall_a") or [0, 0])[1]
    it = (mc.get("needs") or {}).get("supply", {}).get("i_typ", 0)
    drop = (d.get("needs") or {}).get("drop_v", 0.0)
    rating = (mc.get("mech") or {}).get("torque_at_v") or mc.get("rating_v") or [0, 0]
    pv = (pc.get("power") or {}).get("v") or [0, 0]
    return st <= ich[1] + 1e-9 and it <= ich[0] + 1e-9 and (pv[0] - drop >= rating[0] - 1e-9)


def _driver(g, report, out, suggest, done):
    for c in report.checks:
        if c.level != "fail" or not (c.id.startswith("driver_current_") or c.id.startswith("driver_drop_")):
            continue
        if ("driver", c.module) in done:
            continue
        done.add(("driver", c.module))
        m = g.get(c.module)
        cur, motor, pack = m.component("driver"), m.component("motor"), m.component("pack")
        chain = _driver_chain()
        if c.id.startswith("driver_current_"):
            cands = [d for d in chain if _comps()[d]["i_channel"][0] > _comps()[cur]["i_channel"][0]]
        else:
            cands = [d for d in chain if d != cur]
        pick = next((d for d in cands if _drive_ok(d, motor, pack) and _allowed(g, d)), None)
        if pick and not _fixed(g, m, "driver"):
            g.set_component(m.id, "driver", pick)
            out.append(_rec("driver", "%s -> %s" % (_label(cur), _label(pick)), c.why, c.id))
        elif c.id.startswith("driver_drop_"):
            suggest.append({"rule": "driver", "suggest": "a 2S LiPo pack for the motors", "why": c.why, "check": c.id})
        else:
            suggest.append({"rule": "driver", "suggest": "a motor driver rated for %.1f A per channel" % c.value, "why": c.why, "check": c.id})


def _levels(g, report, out, suggest, done):
    ll = report.get("logic_levels")
    pe = report.get("pins_enough")
    short = pe is not None and pe.level == "fail" and "v5_in" in (pe.numbers.get("need") or {})
    if ((ll is not None and ll.level == "fail") or short) and not _pins.options(g).get("dividers"):
        out.append(_rec("logic_levels", "added a 10 kΩ / 20 kΩ divider row for each 5 V signal",
                        "a 5 V output must not reach a pin that isn't 5 V tolerant", "logic_levels", dividers=True))


def _jim_power(g, report, out, suggest, done):
    c = report.get("jim_power")
    if c is None or c.level != "fail":
        return
    pj = g.find("power_jim")
    if len(pj) != 1:
        return
    m = pj[0]
    want = components.load()["defaults"]["power"]
    if m.component("source") != want and not _fixed(g, m, "source") and _allowed(g, want):
        cur = m.component("source")
        g.set_component(m.id, "source", want)
        out.append(_rec("jim_power", "%s -> %s for jim" % (_label(cur), _label(want)), c.why, c.id))
    else:
        suggest.append({"rule": "jim_power", "suggest": "a 5 V 3 A USB-C power bank for jim", "why": c.why, "check": c.id})


def _grow_plate(g, m):
    pol = components.plate_policy().get(m.spec.get("plate", ""), {})
    mx = pol.get("max")
    cur = m.params.get("plate")
    if mx and cur != mx and not _fixed(g, m, "plate"):
        m.params["plate"] = list(mx)
        return mx
    return None


def _size(g, report, out, suggest, done):
    c = report.get("size")
    if c is None or c.level != "fail":
        return
    for m in g.modules:
        if m.spec.get("plate") in ("car", "base"):
            grown = _grow_plate(g, m)
            if grown:
                out.append(_rec("size", "grew the plate to %d x %d" % tuple(grown), c.why, c.id))
                return
    if not g.has("upper_deck"):
        g.add("upper_deck", why="room for the parts that don't fit the plate")
        out.append(_rec("size", "added an upper deck", c.why, c.id))
        return
    suggest.append({"rule": "size", "suggest": "fewer or smaller parts", "why": c.why, "check": c.id})


def _tipping(g, report, out, suggest, done):
    for c in report.starting("tipping_arm_"):
        if c.level != "fail":
            continue
        if any(h.level == "fail" and h.module == c.module for h in report.starting("servo_hold_")):
            continue                              # fix the torque first: a shorter reach may settle the tipping too
        for m in g.modules:
            if m.spec.get("plate") == "base":
                grown = _grow_plate(g, m)
                if grown:
                    out.append(_rec("tipping", "widened the base to %d x %d" % tuple(grown), c.why, c.id))
                    return
        if not _mobile(g) and not feasibility.clamped_base(g) and "clamp" not in (getattr(g, "fixed", None) or ()):
            out.append(_rec("tipping", "clamp the base to the desk", c.why, c.id, clamped=True))
            g.assumptions.append("the base is clamped to the desk (it would tip over with the load held out)")
            return
        m = g.get(c.module)
        lim = (m.spec.get("params") or {}).get("link_mm", {})
        if ("shorten", m.id) not in done and not _fixed(g, m, "link_mm") and lim.get("min") is not None                 and feasibility.arm_link_mm(_mod_view(g, m.id)) > lim["min"]:
            g.set_param(m.id, "link_mm", lim["min"])
            done.add(("shorten", m.id))
            out.append(_rec("tipping", "shortened the reach to %g cm" % ((len(m.slots["servo"]) - 1) * lim["min"] / 10.0), c.why, c.id))
            return
        suggest.append({"rule": "tipping", "suggest": "a heavier base or a lighter load", "why": c.why, "check": c.id})
    c = report.get("tipping")
    if c is not None and c.level != "ok":
        suggest.append({"rule": "tipping", "suggest": "move the pack to the plate and toward the middle", "why": c.why, "check": c.id})


def _advice(g, report, out, suggest, done):
    tips = {"drive_torque_": "lighter parts (a smaller pack or power bank)", "payload_limit": "a load under the arm's limit",
            "runtime": "a bigger battery", "i2c_addresses": "one I2C device fewer", "pins_enough": "fewer sensors",
            "forbidden": None, "jim_present": None}
    for c in report.fails():
        for k, tip in tips.items():
            if c.id.startswith(k) and tip:
                suggest.append({"rule": c.id, "suggest": tip, "why": c.why, "check": c.id})


TABLE = (_servo_hold, _servo_board, _servo_power, _driver, _levels, _jim_power, _size, _tipping, _advice)


def _mod_view(g, mid):
    return next(v for v in _views(g) if v.id == mid)


# ── the loop ──────────────────────────────────────────────────────────────────

def apply_full(graph, report):
    g = graph.copy()
    for k in _CARRY:                          # fields Graph.copy doesn't know about
        if hasattr(graph, k) and not hasattr(g, k):
            setattr(g, k, copy.deepcopy(getattr(graph, k)))
    fixed, suggest, done = [], [], set()
    for fn in TABLE:
        fn(g, report, fixed, suggest, done)
    g.repairs.extend(fixed)
    return g, fixed, suggest


def apply(graph, report):
    """one repair round over a copy: (graph, [repair dict]); an empty list means nothing could be fixed"""
    g, fixed, _ = apply_full(graph, report)
    return g, fixed


_ORDER = ("forbidden", "jim_present", "servo_hold_", "payload_limit", "tipping_arm_", "driver_", "drive_torque_", "rail_current_",
          "servo_supply", "no_power_on_5vsys", "jim_power", "i2c_addresses", "pins_enough", "servo_count",
          "logic_levels", "size", "tipping", "runtime")

_VAR = re.compile(r"\{(\w+)\}")
_ONE_PIN = re.compile(r"\b(1 [\w ()]+?) pins ")
_CAP_WORDS = {"adc": "analog (ADC)", "pwm": "PWM", "gpio": "digital", "v5_in": "5 V tolerant", "soft_servo": "software servo",
              "pca_channel": "servo board channel"}


def _fill(text, vals):
    return _VAR.sub(lambda m: _fmt(vals[m.group(1)]) if m.group(1) in vals else m.group(0), text or "")


def _fmt(x):
    if isinstance(x, float):
        return ("%.2f" % x).rstrip("0").rstrip(".")
    return str(x)


def refusal(report, graph=None):
    """the refusal for the first failing check (in _ORDER), with numbers; None when nothing failed"""
    fails = report.fails()
    if not fails:
        return None

    def rank(c):
        return next((i for i, k in enumerate(_ORDER) if c.id.startswith(k)), len(_ORDER))
    c = sorted(fails, key=rank)[0]
    code = c.code or "physics"
    vals = dict(c.numbers)
    if code == "payload":
        best = _servo_chain()[-1]
        need = c.value
        if c.id == "payload_limit":
            need = None
        vals.update(need=need if need is not None else "more than %s" % _fmt(c.limit), have="%s kg·cm (%s)" % (_fmt(_comps()[best]["mech"]["torque_kgcm"][0]), _label(best)))
        vals.setdefault("joint", "shoulder")
    elif code == "power":
        vals.update(rail=c.id.replace("rail_current_", "") if c.id.startswith("rail_current_") else c.id, need=c.value, have=c.limit)
    elif code == "too_many_signals":
        need = vals.get("need") or {}
        cap = vals.get("cap") or next(iter(need), "signal")
        want = (vals.get("want") or {}).get(cap) if isinstance(vals.get("want"), dict) else None
        have = (vals.get("have") or {}).get(cap, 0) if isinstance(vals.get("have"), dict) else vals.get("have", 0)
        if c.id == "servo_count":                       # software servos: the cap is defaults.soft_servos
            want, have, cap = c.value, c.limit, "soft_servo"
        vals.update(need=want if want is not None else (need.get(cap, c.value) if isinstance(need, dict) else need),
                    cap=_CAP_WORDS.get(cap, cap), have=have)
    elif code == "i2c_clash":
        vals.update(addr=", ".join(vals.get("addr") or []), label=_label(vals.get("component")))
    elif code == "too_big":
        mx = components.plate_policy().get("base", {}).get("max", [0, 0])
        vals.setdefault("nx", mx[0])
        vals.setdefault("ny", mx[1])
    tmpl = components.numeric_refusal(code)
    if code == "payload" and c.id.startswith("servo_hold_") and "reach_mm" not in vals:
        tmpl = None                                     # a pan-tilt or leg servo: its own plain reason
    if tmpl is None:
        # a computed check with no numeric template ("physics"): its own why and numbers; an arm's
        # closest build is the small arm, anything else takes the regex refusal's closest
        # (every check's why already says its numbers in plain words)
        reg = next((r for r in components.refusals() if r[0] == code), None)
        shown = ""
        closest = reg[3] if reg else ""
        if c.id.startswith("tipping_arm_") or c.id == "payload_limit":
            closest = (components.numeric_refusal("payload") or {}).get("closest", closest)
        elif c.module and graph is not None and graph.get(c.module) is not None:
            closest = "the same %s with a lighter load" % graph.get(c.module).label
        tmpl = {"reason": (c.why or (reg[2] if reg else code)) + shown, "closest": closest}
    reason = _ONE_PIN.sub(r"\1 pin ", _fill(tmpl["reason"], vals))
    return {"code": code, "reason": reason, "numbers": vals, "closest": _fill(tmpl.get("closest", ""), vals),
            "rule": c.id}


def run(graph, goal=None, hint=None, geometry=None, rounds=MAX_ROUNDS):
    """check -> repair -> check, at most `rounds` repair rounds; Result.refusal is None when it passes.
    geometry: a dict, or a function graph -> dict called every round (a widened plate moves the edges)"""
    def geo(gr):
        return geometry(gr) if callable(geometry) else geometry
    g = graph
    repairs, suggest = [], []
    report = feasibility.check(g, goal=goal, hint=hint, geometry=geo(g))
    n = 0
    while not report.ok and n < rounds:
        g, fixed, sug = apply_full(g, report)
        n += 1
        suggest.extend(s for s in sug if s not in suggest)
        if not fixed:
            break
        repairs.extend(fixed)
        report = feasibility.check(g, goal=goal, hint=hint, geometry=geo(g))
    still = {c.id for c in report.fails()}
    ref = refusal(report, g)
    if ref and goal is not None:
        import composer                     # lazy: the closest build is checked through make_plan
        ref = composer.with_closest(goal, ref, graph=g)
    return Result(g, report, repairs, [s for s in suggest if s.get("check") in still], ref, n)

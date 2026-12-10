"""Plan v2: the keys a composed design (or an upgraded template plan) adds to a v1 plan.

writeup/PLAN_general.md G1.4 (schema) and G1.8 (invariants). make_plan in build_plans.py calls:

    emit(goal, graph, pins, power, hint, inv, report=None)  -> full plan (v1 + v2 keys) for a composed graph
    refusal(goal, why, inv=None, ...)                         -> refusal plan (v1 keys empty, refusal set)
    upgrade(v1_plan, inv, key=None, p=None)                   -> a template plan plus its v2 keys (v1 untouched)
    unclear(v1_plan)                                          -> today's help plan plus route "unclear" and examples
    verify(plan) -> [problem]                                 -> every G1.8 invariant; [] when the plan is sound

graph is a modgraph.Graph. pins is {pin: "m4.M1A"} (pins.allocate). power is feasibility.power_budget's
dict, or None for the fallback budget here. hint is layout_hint.estimate's dict, or None for the plate
policy fallback. report is feasibility's report (anything with .checks, or a list of checks).

Plan v2 keys (all added; v1 keys keep their meaning and types):
    schema 2; route "template" | "compose" | "refuse" | "unclear";
    design {source, archetype, custom, caps, explain, assumptions, realism} or None;
    modules [{id, type, label, component | components, qty, owned, params, port, parent, pins, rail,
              i_typ, i_peak, mass_g, parts, driver, measure, why, steps, step_text}];
    pins {pin: "m4.SIG"}; power {rails [{id, source, v, i_max, i_peak, loads}], runtime_min, notes};
    checks [{id, ok, value, limit, unit, why}]; repairs [{rule, did, why}];
    layout {plate, decks, key, placements}; runtime {bridge, behaviors, say};
    wires [one entry per v1 wiring row: {module, pin} | {module, rail} | {module, kind}];
    refusal null | {code, reason, closest, numbers, suggest}; examples (unclear plans only).

A module holds "component" + "qty" when all its units are one part (2 x SG90), else "components"
[{slot, component, qty, owned}] and qty 1, so the design benchmark never counts a unit twice.

Standard library only, Python 3.9 syntax, no I/O beyond components.json (through components.py).
"""

import copy
import json
import math
import re

import components
import modgraph

SCHEMA = 2
V1_KEYS = ("goal", "summary", "have", "need", "wiring", "code", "stl", "steps", "board", "measure", "unused",
           "unknown")
V2_KEYS = ("schema", "route", "design", "modules", "pins", "power", "checks", "repairs", "layout", "runtime",
           "wires", "refusal")
ROUTES = ("template", "compose", "refuse", "unclear")
MAX_STEPS = 8
WIRE_KINDS = ("gnd", "link", "note", "motor_out")
HEAVY_KINDS = ("servo", "dc_motor", "pump", "stepper")
JIM_RAILS = ("usb_c", "vin")
# assembly order for steps (G5.3): chassis, drive, actuators, sensors, boards, jim, power
_PHASE = {"chassis_car": 0, "chassis_base": 0, "drive_diff2": 1, "drive_lego": 1, "caster": 1, "leg_2dof": 1,
          "xy_stepper2": 2, "arm_ndof": 2, "gripper": 2, "pan_tilt": 2, "servo_joint": 2, "pen_lift": 2, "pump": 2,
          "line_array": 3, "sense_ultrasonic": 3, "sense_color": 3, "sense_soil": 3, "sense_imu": 3,
          "phone_camera": 3, "servo_board": 4, "core_unoq": 5, "upper_deck": 5, "servo_power": 6, "power_jim": 7}
# step key -> the slot whose component names the step's {label}
_STEP_SLOT = {"pack": "pack", "driver_board": "driver", "wire_signals": "driver", "servo_power": "supply",
              "jim_power": "source", "steppers": "stepper"}
_PIN_ROW = re.compile(r"^UNO Q (D\d+|A\d|SDA|SCL)$")


# ── small helpers ────────────────────────────────────────────────────────────

def _bp():
    import build_plans          # lazy: build_plans imports this module
    return build_plans


def _comp(cid):
    return components.load()["components"].get(cid) or {}


def _label(cid):
    return _comp(cid).get("label") or str(cid)


def _kind(cid):
    return _comp(cid).get("kind")


def _supply(cid):
    return (_comp(cid).get("needs") or {}).get("supply")


def _signals(cid):
    return (_comp(cid).get("needs") or {}).get("signals") or []


def _num(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def _vmin(v):
    if _num(v):
        return float(v)
    if isinstance(v, (list, tuple)) and v and _num(v[0]):
        return float(v[0])
    return None


def _rail_def(rid):
    r = components.rails()
    src = {"usb_c": "usb_c", "logic5": "v5_sys_spare", "logic3": "v3_3"}.get(rid)
    return r.get(src) if src and isinstance(r.get(src), dict) else {}


def _supply_amps(cid):
    """Output current of a supply component: power.out [V, A] when the data has it, else None."""
    out = (_comp(cid).get("power") or {}).get("out")
    return float(out[1]) if isinstance(out, list) and len(out) > 1 and _num(out[1]) else None


def _as_dict(x):
    if isinstance(x, dict):
        return dict(x)
    if hasattr(x, "_asdict"):
        return dict(x._asdict())
    if hasattr(x, "__dict__"):
        return {k: v for k, v in vars(x).items() if not k.startswith("_")}
    return {"value": x}


def _jsonable(x):
    return json.loads(json.dumps(x, default=lambda o: _as_dict(o)))


# ── modules ──────────────────────────────────────────────────────────────────

def _units(m):
    """[(slot, cid, owned)] of a modgraph Module."""
    return m.components()


def _comp_fields(m):
    """component/qty or components list (see the module docstring)."""
    units = _units(m)
    ids = [c for _, c, _ in units]
    if not ids:
        return {"component": None, "qty": 1}
    if len(set(ids)) == 1:
        return {"component": ids[0], "qty": len(ids)}
    out, seen = [], {}
    for slot, cid, owned in units:
        key = (slot, cid, owned)
        if key in seen:
            out[seen[key]]["qty"] += 1
        else:
            seen[key] = len(out)
            out.append({"slot": slot, "component": cid, "qty": 1, "owned": owned})
    return {"components": out, "qty": 1}


def _module_rail(m):
    """The rail the module's powered units draw from: its override (template servo on usb_c, a VIN
    pack), else the first unit's supply rail, else the library supply_rail."""
    lib = m.spec.get("supply_rail")
    if m.rail is not None and m.rail != lib:
        return m.rail
    for _, cid, _ in _units(m):
        sup = _supply(cid)
        if sup:
            return sup.get("rail")
    return m.rail if m.rail is not None else lib


def _unit_rail(m, cid):
    sup = _supply(cid)
    if not sup:
        return None
    lib = m.spec.get("supply_rail")
    if m.rail is not None and m.rail != lib and _kind(cid) in ("servo",) + ("pump", "stepper"):
        return m.rail
    return sup.get("rail")


def _parts(m):
    out = []
    for name, n in m.spec.get("mount_parts") or []:
        if isinstance(n, str):
            n = m.params.get(n, 1)
        out += [name] * int(n or 0)
    return out


def _owners(owner):
    """[(module id, signal)] for a plan.pins value: "m4.M1A", or an I2C bus pin shared by several
    devices ("m5.SDA,m7.SDA")."""
    out = []
    for part in re.split(r",(?=m\d+\.)", str(owner)):      # L293D's "EN1,2" keeps its comma
        mid, _, sig = part.strip().partition(".")
        out.append((mid, sig))
    return out


def _by_module(pins):
    by_mod = {}
    for pin, owner in (pins or {}).items():
        for mid, sig in _owners(owner):
            by_mod.setdefault(mid, {})[sig or pin] = pin
    return by_mod


def jim_rail(graph):
    """jim's one power input: "vin" when its source is a LiPo (or the module says vin), else "usb_c"."""
    pj = next((m for m in graph.modules if m.type == "power_jim"), None)
    if pj is None:
        return "usb_c"
    if pj.rail == "vin" or _kind(pj.component("source")) == "lipo":
        return "vin"
    return "usb_c"


def arm_joints(m):
    """[{joint, component, index}] base to tip, as feasibility.py orders them for the torque and
    tipping checks: the module's servo slot in order, named by feasibility.JOINT_NAMES."""
    import feasibility
    names = feasibility.JOINT_NAMES
    return [{"joint": names[k] if k < len(names) else "joint %d" % k, "component": cid, "index": k}
            for k, cid in enumerate(m.slots.get("servo") or [])]


def module_entries(graph, pins, by_mod=None):
    """plan.modules from a Graph and the allocated pins (by_mod: pins.Allocation.by_module, which also
    holds PCA9685 channels; else read from the pin map)."""
    by_mod = by_mod if by_mod is not None else _by_module(pins)
    out = []
    for m in graph.modules:
        e = {"id": m.id, "type": m.type, "label": m.label}
        e.update(_comp_fields(m))
        units = _units(m)
        e["owned"] = True if m.type == "core_unoq" else all(o for _, _, o in units) if units else True
        e["params"] = copy.deepcopy(m.params)
        if m.type == "arm_ndof":
            e["params"]["joints"] = arm_joints(m)
        e["port"] = m.port
        e["parent"] = m.parent
        e["pins"] = dict(sorted(by_mod.get(m.id, {}).items()))
        e["rail"] = jim_rail(graph) if m.type in ("core_unoq", "power_jim") else             "servo5" if m.type == "servo_power" else _module_rail(m)      # the rail a servo supply feeds
        it = ip = 0.0
        for _, cid, _ in units:
            sup = _supply(cid)
            if sup:
                it += float(sup.get("i_typ") or 0)
                ip += float(sup.get("i_peak") or 0)
        e["i_typ"], e["i_peak"] = round(it, 4), round(ip, 4)
        e["mass_g"] = round(sum(float(_comp(c).get("mass_g") or 0) for _, c, _ in units), 1)
        e["parts"] = _parts(m)
        e["driver"] = m.driver
        e["measure"] = [cid for cid, _, _ in components.unverified([c for _, c, _ in units])]
        e["why"] = m.why or ""
        if m.port == "off_robot" and not e["why"]:
            e["why"] = "it sits beside the robot: " + ((components.ports().get("off_robot") or {}).get("label") or "")
        e["steps"] = list(m.spec.get("steps") or [])
        out.append(e)
    return out


# ── steps ────────────────────────────────────────────────────────────────────

def _slot_label(m, slot):
    ids = m.slots.get(slot) if slot else None
    cid = ids[0] if ids else m.component()
    return _label(cid) if cid else m.label


def _pin_text(entry):
    pins = entry["pins"]
    if len(pins) == 1:
        return _pin_name(next(iter(pins.values())))
    return ", ".join("%s to %s" % (s, _pin_name(p)) for s, p in pins.items()) or "no signal pins"


def _pin_name(pin):
    return "PCA9685 channel %s" % pin.split(":")[-1] if _is_channel(pin) else pin


def step_texts(graph, entries, plate):
    """[(module id, sentence)] in assembly order, from each module's step keys and step_text."""
    by_id = {e["id"]: e for e in entries}
    order = sorted(graph.modules, key=lambda m: (_PHASE.get(m.type, 3), graph.modules.index(m)))
    out = []
    for m in order:
        e = by_id[m.id]
        servos = [c for _, c, _ in _units(m) if _kind(c) == "servo"]
        for key in e["steps"]:
            if m.type == "core_unoq" and key == "deck_posts" and not plate:
                continue
            kw = {"n": m.params.get("n") or len(servos) or e["qty"] or 1,
                  "label": _slot_label(m, _STEP_SLOT.get(key)), "pin": _pin_text(e),
                  "nx": (plate or [0, 0])[0], "ny": (plate or [0, 0])[1]}
            if key == "deck_posts":
                kw["n"] = _parts(m).count("deck_post") or 4
            if key == "plate":
                kw["label"] = (components.plate_policy().get(m.spec.get("plate")) or {}).get("label") or m.label
            if key == "upper_deck":
                kw["n"] = _parts(m).count("deck_post") or 4
            if key == "wire_servos":
                kw["n"] = len(servos) or kw["n"]
            try:
                text = components.step_text(key, **kw)
            except KeyError:
                text = "Fit the %s." % m.label
            out.append((m.id, text))
    return out


def condense(texts, n=MAX_STEPS):
    """At most n steps: join the adjacent pair with the shortest combined text until it fits."""
    texts = [t for t in texts if t]
    while len(texts) > n:
        i = min(range(len(texts) - 1), key=lambda k: (len(texts[k]) + len(texts[k + 1]), k))
        texts[i:i + 2] = [texts[i] + " " + texts[i + 1]]
    return texts


# ── wiring ───────────────────────────────────────────────────────────────────

def _cap_note(need):
    if not need:
        return ""
    cap = need.get("cap")
    note = {"pwm": "PWM pin", "adc": "analog input", "gpio": "digital pin", "soft_servo": "servo signal",
            "i2c": "I2C"}.get(cap, cap or "")
    if (need.get("volts") or 0) > 3.6:
        note += "; a 5 V output: a 5 V tolerant pin"
    return note


def _is_channel(pin):
    return str(pin).lower().startswith(("pca", "pca9685:"))


def wiring_for(graph, entries, pins, dividers=()):
    """(v1 wiring rows, wires): signal rows from the pin map, then supply and ground rows per module."""
    rows, wires = [], []
    dividers = set(dividers or ())
    by_id = {e["id"]: e for e in entries}

    def add(frm, to, note, **w):
        rows.append({"from": frm, "to": to, "note": note})
        wires.append(w)

    board = next((m for m in graph.modules if m.type == "servo_board"), None)
    supply = next((m for m in graph.modules if m.type == "servo_power"), None)
    sup_label = _slot_label(supply, "supply") if supply else "the servo supply"
    for m in graph.modules:
        e = by_id[m.id]
        main = m.component()
        name = _slot_label(m, "driver" if "driver" in m.slots else "switch" if "switch" in m.slots else None)
        for sig, pin in e["pins"].items():
            to = "UNO Q Qwiic port" if pin == "QWIIC" else ("UNO Q " + pin) if not _is_channel(pin) \
                else "PCA9685 channel " + pin.split(":")[-1]
            need = _signal_need(e, sig)
            note = _cap_note(need)
            if "%s.%s" % (m.id, sig) in dividers:
                note += "; through a 10 kOhm / 20 kOhm divider (5 V echo down to 3.3 V)"
            add("%s %s" % (name, sig), to, note, module=m.id, pin=pin)
        rail = e["rail"]
        if m.type == "core_unoq":
            continue
        if m.type == "power_jim":
            src = _slot_label(m, "source")
            if rail == "vin":
                add("%s +" % src, "UNO Q VIN", "jim's own power: VIN takes 7.0-24 V", module=m.id, rail="vin")
                add("%s -" % src, "UNO Q GND", "the pack's minus", module=m.id, kind="gnd")
            else:
                add(src, "UNO Q USB-C", "jim's own power: 5 V / 3 A per the UNO Q datasheet", module=m.id,
                    rail="usb_c")
        elif m.type == "drive_diff2":
            drv, pack = _slot_label(m, "driver"), _slot_label(m, "pack")
            add("%s motor outputs" % drv, "the two motors' wires", "swap a motor's two wires if it spins backwards",
                module=m.id, kind="motor_out")
            add("%s +" % pack, "%s motor power input" % drv, "the pack runs only the motors", module=m.id,
                rail="motor")
            add("%s -" % pack, "%s GND and UNO Q GND" % drv, "common ground, or nothing moves", module=m.id,
                kind="gnd")
            if (m.slots.get("driver") or [None])[0] in _FEED_5V:
                add("%s 5V output" % drv, "nothing", "too weak for jim (it needs up to 3 A): never wire it to "
                                                     "jim's 5V", module=m.id, kind="note")
        elif rail in ("logic3", "logic5") and e["pins"] is not None and m.type not in ("core_unoq",):
            if any(_supply(c) for _, c, _ in _units(m)):
                add("%s VCC" % m.label, "UNO Q 3.3V" if rail == "logic3" else "UNO Q 5V",
                    "jim's %s pin" % ("3.3V" if rail == "logic3" else "5V"), module=m.id, rail=rail)
                add("%s GND" % m.label, "UNO Q GND", "", module=m.id, kind="gnd")
        elif rail in ("servo5", "pump5"):
            if board is not None and m.type not in ("pump", "xy_stepper2"):
                continue                      # servos on the PCA9685 take V+ from its terminal (one row below)
            add("%s +" % sup_label, "%s power (red)" % m.label, "never jim's 5V pin", module=m.id, rail=rail)
        elif rail == "usb_c" and m.type not in ("core_unoq",):
            add("%s power (red)" % m.label, "UNO Q 5V", "one small servo only, counted on jim's USB-C budget",
                module=m.id, rail="usb_c")
    if board is not None and supply is not None:
        add("%s +" % sup_label, "PCA9685 V+", "servo power; never jim's 5V", module=board.id, rail="servo5")
    if supply is not None:
        add("%s -" % sup_label, "UNO Q GND", "join the grounds", module=supply.id, kind="gnd")
    return rows, wires


_FEED_5V = tuple(next((r.get("from") for r in components.rules() if r.get("kind") == "forbid_feed"), []) or [])


# ── power (fallback when feasibility.power_budget isn't given) ───────────────

def power_budget(graph):
    """Rails with peak current against the limit, from components.json needs (a plain sum of i_peak;
    feasibility.py's budget, when the pipeline passes it, models servo stalls more closely)."""
    jim = next((m for m in graph.modules if m.type == "power_jim"), None)
    jim_rail_ = jim_rail(graph)
    rails = {}

    def rail(rid, source, v, i_max):
        if rid not in rails:
            rails[rid] = {"id": rid, "source": source, "v": v, "i_max": i_max, "i_peak": 0.0, "loads": []}
        return rails[rid]

    src_cid = jim.component("source") if jim else "power_bank_5v3a"
    pv = (_comp(src_cid).get("power") or {}).get("v")
    j = rail(jim_rail_, _label(src_cid), pv if jim_rail_ == "vin" else 5.0,
             _rail_def("usb_c").get("i_max") if jim_rail_ == "usb_c" else None)
    board_a = components.rails().get("board_load_a", 1.0)
    supply = next((m for m in graph.modules if m.type == "servo_power"), None)
    for m in graph.modules:
        if m.type == "core_unoq":
            j["i_peak"] += board_a
            j["loads"].append(m.id)
            continue
        for _, cid, _ in _units(m):
            r = _unit_rail(m, cid)
            if not r:
                continue
            ip = float((_supply(cid) or {}).get("i_peak") or 0)
            if r in ("logic3", "logic5"):
                d = _rail_def(r)
                x = rail(r, "jim's %s pin" % ("3.3V" if r == "logic3" else "5V"), d.get("v"), d.get("i_max"))
                j["i_peak"] += ip                    # jim's pins come out of its own input
            elif r == "usb_c":
                x = j                                  # jim's 5 V pin: counted on jim's own input
            elif r == "motor":
                pack = m.component("pack")
                x = rail("motor", _label(pack) if pack else "the motor pack",
                         (_comp(pack).get("power") or {}).get("v") if pack else None, None)
            else:
                s = supply.component("supply") if supply else None
                x = rail(r, _label(s) if s else "a separate 5-6 V supply", 5.0, _supply_amps(s) if s else None)
            x["i_peak"] += ip
            if m.id not in x["loads"]:
                x["loads"].append(m.id)
            if r in ("logic3", "logic5") and m.id not in j["loads"]:
                j["loads"].append(m.id)
    for r in rails.values():
        r["i_peak"] = round(r["i_peak"], 3)
    order = [jim_rail_, "usb_c", "vin", "logic3", "logic5", "motor", "servo5", "pump5"]
    out = sorted(rails.values(), key=lambda r: order.index(r["id"]) if r["id"] in order else 99)
    return {"rails": out, "runtime_min": None, "notes": []}


def _norm_power(power, graph):
    if power is None:
        return power_budget(graph)
    p = _jsonable(power)
    if isinstance(p, list):
        p = {"rails": p}
    p.setdefault("rails", [])
    p.setdefault("runtime_min", None)
    p.setdefault("notes", [])
    return p


def _checks(report):
    if report is None:
        return []
    items = getattr(report, "checks", report)
    if isinstance(items, dict):
        items = items.get("checks", [])
    out = []
    for c in items or []:
        d = _as_dict(c)
        if "id" in d:
            d = dict({k: d.get(k) for k in ("id", "ok", "value", "limit", "unit", "why")},
                     **{k: d[k] for k in ("level", "module", "code", "numbers") if d.get(k) not in (None, {}, [])})
        out.append(d)
    return _jsonable(out)


# ── layout (fallback until G2's layout_hint) ─────────────────────────────────

def layout_fallback(graph):
    pol = components.plate_policy()
    plate, decks, key = None, 1, None
    car = next((m for m in graph.modules if m.type == "chassis_car"), None)
    base = next((m for m in graph.modules if m.type == "chassis_base"), None)
    if car is not None:
        plate = list(pol["car"]["min"])
    elif base is not None:
        asked = base.params.get("plate")
        servo = (components.layout("servo") or {}).get("plate") or pol["base"]["min"]
        plate = list(asked) if isinstance(asked, (list, tuple)) else list(servo)
    if any(m.type == "upper_deck" for m in graph.modules):
        decks = 2
    if graph.archetype:
        drive = next((m for m in graph.modules if m.type == "drive_diff2"), None)
        key = "arch:%s" % graph.archetype
        if drive is not None:
            key += ":%s:%s" % (drive.component("driver"), drive.component("pack"))
    return {"plate": plate, "decks": decks, "key": key, "placements": None}


# ── stl ──────────────────────────────────────────────────────────────────────

PITCH_MM = 8.0
# layout.js MAX_OVERHANG (6 mm): the tray never starts left of the plate, as ceil(-6 / 8) = 0 there
TRAY_MIN_CELL = 0


def _tray_cells():
    size = ((components.load()["printed"].get("unoq_tray") or {}).get("fit") or {}).get("size") or [72, 56]
    return int(math.ceil(size[0] / PITCH_MM - 1e-9)), int(math.ceil(size[1] / PITCH_MM - 1e-9)), size


def jim_tray_offset(layout, plate):
    """(oi, oj): the plate cell jim's tray starts at, as layout.js places it. A car with a layouts row
    uses the row's deck [pitches, c1, r1, c2, r2, oi, oj, ox]; any other plate takes deckChoices' first
    choice for a non-car: the left edge, then the row nearest the middle (ties to the lower row)."""
    import layout_hint
    _, row = layout_hint.table_row((layout or {}).get("key"))
    deck = (row or {}).get("deck")
    if isinstance(deck, list) and len(deck) == 8 and list(row.get("plate") or []) == list(plate or []):
        return int(deck[5]), int(deck[6])
    _, _, size = _tray_cells()
    ny = plate[1]
    mid = (ny * PITCH_MM - size[1]) / 2.0 / PITCH_MM
    ys = [o for o in range(TRAY_MIN_CELL, ny + 1) if PITCH_MM * o + size[1] <= ny * PITCH_MM + 6.0]
    oj = sorted(ys, key=lambda o: (abs(o - mid), o))[0] if ys else 0
    return TRAY_MIN_CELL, oj


def upper_plate_params(layout, plate):
    """The upper deck plate as layout.js upperOverJim chooses it: the biggest rectangle of post cells
    (inside printed.upper_plate limits) whose 4 corners stand outside jim's tray, lowest corner first,
    with a window of whole cells over jim's LED matrix (+ fit.window_margin). -> {nx, ny, win_i, win_j,
    win_nx, win_ny}, or {} when no rectangle fits (the phone then puts a plate beside jim, no window).
    The phone may still skip this rectangle when a part already stands where a post goes."""
    if not plate:
        return {}
    data = components.load()
    up = data["printed"].get("upper_plate") or {}
    lim, fit = up.get("limits") or {}, up.get("fit") or {}
    oi, oj = jim_tray_offset(layout, plate)
    tc, tr, _ = _tray_cells()
    bx, by = ((data["printed"].get("unoq_tray") or {}).get("fit") or {}).get("board_at", [0, 0])[:2]
    led = data["components"]["unoq"]["features"]["led_matrix"]
    m = float(fit.get("window_margin", 2.0))
    lx0, ly0 = PITCH_MM * oi + bx + led["x0"], PITCH_MM * oj + by + led["y0"]
    lx1, ly1 = lx0 + led["cols"] * led["dx"], ly0 + led["rows"] * led["dy"]
    wi, wj = int(math.floor((lx0 - m) / PITCH_MM + 1e-9)), int(math.floor((ly0 - m) / PITCH_MM + 1e-9))
    wnx = int(math.ceil((lx1 + m) / PITCH_MM - 1e-9)) - wi
    wny = int(math.ceil((ly1 + m) / PITCH_MM - 1e-9)) - wj
    nx, ny = plate
    nlim, mlim = lim.get("nx", {}), lim.get("ny", {})
    out = lambda i, j: i < oi or i >= oi + tc or j < oj or j >= oj + tr
    rects = []
    for i0 in range(0, min(wi, nx - 1) + 1):
        for i1 in range(max(wi + wnx - 1, i0 + 1), nx):
            for j0 in range(0, min(wj, ny - 1) + 1):
                for j1 in range(max(wj + wny - 1, j0 + 1), ny):
                    unx, uny = i1 - i0 + 1, j1 - j0 + 1
                    if not (nlim.get("min", 0) <= unx <= nlim.get("max", 99) and mlim.get("min", 0) <= uny <= mlim.get("max", 99)):
                        continue
                    if all(out(i, j) for i, j in ((i0, j0), (i1, j0), (i0, j1), (i1, j1))):
                        rects.append((i0, j0, i1, j1))
    if not rects:
        return {}
    i0, j0, i1, j1 = sorted(rects, key=lambda r: (-(r[2] - r[0] + 1) * (r[3] - r[1] + 1), r[0], r[1]))[0]
    return {"nx": i1 - i0 + 1, "ny": j1 - j0 + 1, "win_i": wi - i0, "win_j": wj - j0, "win_nx": wnx, "win_ny": wny}


def stl_for(graph, plate, fit=None, layout=None):
    """Printed parts: every module's mount_parts. Parts stl.js can make are sized (build_plans._stl);
    parts G4 hasn't built yet are listed with "planned": true (G4.3)."""
    bp = _bp()
    fit = dict(fit or {})
    counts, why = {}, {}
    for m in graph.modules:
        for name in _parts(m):
            counts[name] = counts.get(name, 0) + 1
            why.setdefault(name, m.label)
    out = []
    planned = components.printed_planned()
    for name, n in counts.items():
        if name == "base_plate" and plate and plate[0] <= bp.PART_LIMITS["chassis_plate"]["nx"]["max"] \
                and plate[1] <= bp.PART_LIMITS["chassis_plate"]["ny"]["max"]:
            name = "chassis_plate"             # plate_policy.base.fallback_part until G4 ships base_plate
        text = "for the %s" % why.get(name, why.get("base_plate", name)) + (" (print %d)" % n if n > 1 else "")
        if name in bp.PART_LIMITS:
            params = dict(fit)
            if name == "chassis_plate" and plate:
                params.update(nx=plate[0], ny=plate[1])
            if name == "upper_plate":            # the deck the phone's packer places over jim
                params.update(upper_plate_params(layout, plate))
            if name == "sg90_mount":
                sv = next((c for _, _, c, _ in graph.components() if _kind(c) == "servo"), "sg90")
                params["servo"] = sv
            out.append(bp._stl(name, text, **params))
        else:
            out.append({"name": name, "file": "%s%s.stl" % (bp.STL_BASE, name),
                        "why": text + ": " + ((planned.get(name) or {}).get("label") or name)
                        + ", coming with the 3D engine", "params": {}, "planned": True})
    return out


# ── have / need ──────────────────────────────────────────────────────────────

def _inv_name(inv, cid):
    """The user's own name for a component they have (so the plan says "your TT motor")."""
    kind = _kind(cid)
    names = (getattr(inv, "all_names", {}) or {}).get(kind) or []
    for n in names:
        if components.component_for(n) == cid:
            return n
    return names[0] if names else _label(cid)


def have_need(graph, inv):
    bp = _bp()
    have, need, counts = [], [], {}
    for m, slot, cid, owned in graph.components():
        if m.type == "core_unoq":
            continue
        key = (cid, owned)
        counts[key] = counts.get(key, 0) + 1
    for (cid, owned), n in counts.items():
        if owned:
            name = _inv_name(inv, cid)
            if name not in have:
                have.append(name)
        elif cid == "power_bank_5v3a":
            need.append(bp.POWER_BANK_NEED)
        else:
            need.append(_label(cid) if n == 1 else "%d x %s" % (n, _label(cid)))
    if any(_signals(c) for _, _, c, _ in graph.components()) or any(
            (_supply(c) or {}).get("rail") in ("logic3", "logic5") for _, _, c, _ in graph.components()):
        if inv is not None and getattr(inv, "n", None) and inv.n("jumpers"):
            have.append(inv.name("jumpers"))
        else:
            need.append("jumper wires")
    return have + [bp.BOARD], need


# ── emit ─────────────────────────────────────────────────────────────────────

def design_of(graph):
    return {"source": graph.source, "archetype": graph.archetype, "custom": bool(graph.custom),
            "caps": list(graph.caps), "explain": graph.explain, "assumptions": list(graph.assumptions),
            "realism": graph.realism}


def _plural(n, word):
    """ "1 more part", "3 more parts" """
    return "%d %s%s" % (n, word, "" if n == 1 else "s")


def _summary(design, need, repairs, notes=()):
    bp = _bp()
    arch = (components.archetypes().get(design.get("archetype") or "") or {}).get("label")
    what = arch or "a custom robot (%s)" % bp._join([((components.capabilities().get(c) or {}).get("label") or c)
                                                    for c in design.get("caps", [])[:3]])
    article = "an " if what[:1].lower() in "aeiou" else "a "
    first = "I designed %s%s." % ((article + what) if arch else what,
                                  (": " + design["explain"]) if design.get("explain") else "")
    if need:
        text = first + " You still need %s." % bp._join(need)
        if len(text) > 220:
            text = first + " You still need %s, listed on your phone." % _plural(len(need), "more part")
    else:
        text = first
    text += " I sent the parts, the pin table and the steps to your phone."
    for r in repairs:
        extra = " I changed: %s." % r.get("did") if r.get("did") else ""
        if extra and len(text) + len(extra) <= 300:
            text += extra
    for n in notes:
        if len(text) + len(n) + 1 <= 300:
            text += " " + n
    return bp._cap(text)


def _merge_supply_rails(entries, rows, wires, power):
    """servo5 and pump5 come from the one servo_power supply: when the budget lists only one of them,
    modules and wiring rows on the other point at it (feasibility sums both on one rail)."""
    ids = set(r.get("id") for r in power.get("rails") or [])
    for a, b in (("pump5", "servo5"), ("servo5", "pump5")):
        if a not in ids and b in ids:
            for e in entries:
                if e.get("rail") == a:
                    e["rail"] = b
            for w in wires:
                if w.get("rail") == a:
                    w["rail"] = b


# the arm's base joint stays in the front half (robot runtime): servo base_front_deg faces +x and the
# runtime turns it at most base_yaw_max_deg either way. A library param of the same name wins.
ARM_BASE_DEFAULTS = (("base_front_deg", 90), ("base_yaw_max_deg", 90))


def joint_limits(entries):
    """runtime.limits: one {module, joint, min_deg, max_deg, facing} per arm base, from its params
    (base_front_deg, base_yaw_max_deg, added with their defaults), clamped to the servo's 0-180."""
    out = []
    for e in entries:
        if e.get("type") != "arm_ndof":
            continue
        for k, v in ARM_BASE_DEFAULTS:
            e["params"].setdefault(k, v)
        front, yaw = e["params"]["base_front_deg"], e["params"]["base_yaw_max_deg"]
        out.append({"module": e["id"], "joint": "base", "min_deg": max(0, front - yaw),
                    "max_deg": min(180, front + yaw), "facing": "+x"})
    return out


def emit(goal, graph, pins, power, hint, inv, report=None, fit=None, title=None):
    """A complete plan (v1 + v2 keys) for a composed graph that passed the feasibility loop.
    pins: pins.Allocation (pins, by_module with PCA9685 channels, dividers) or a {pin: owner} dict."""
    bp = _bp()
    by_mod, dividers = None, ()
    if hasattr(pins, "pins") and hasattr(pins, "by_module"):
        by_mod, dividers = pins.by_module, list(getattr(pins, "dividers", ()) or ())
        chans = dict(getattr(pins, "channels", {}) or {})
        pins = dict(pins.pins)
        pins.update({ch: key for key, ch in chans.items()})
    pins = dict(pins or {})
    entries = module_entries(graph, pins, by_mod)
    layout = dict(hint) if isinstance(hint, dict) else _as_dict(hint) if hint is not None else layout_fallback(graph)
    for k, v in layout_fallback(graph).items():
        layout.setdefault(k, v)
    plate = layout.get("plate")
    steps_by_mod = step_texts(graph, entries, plate)
    for e in entries:
        e["step_text"] = [t for mid, t in steps_by_mod if mid == e["id"]]
    rows, wires = wiring_for(graph, entries, pins, dividers)
    limits = joint_limits(entries)
    have, need = have_need(graph, inv)
    stl = stl_for(graph, plate, fit, layout)
    design = design_of(graph)
    power = _norm_power(power, graph)
    _merge_supply_rails(entries, rows, wires, power)
    repairs = _jsonable(list(graph.repairs))
    plan = {"goal": title or goal, "summary": "", "have": have, "need": need, "wiring": rows,
            "code": {"filename": "", "language": "python", "text": ""}, "stl": stl,
            "steps": condense([t for _, t in steps_by_mod])}
    plan["summary"] = _summary(design, need, repairs)
    plan = bp._finish(plan, inv)
    plan["measure"] = [{"id": cid, "label": label, "what": what} for cid, label, what in
                       components.unverified([c for _, _, c, _ in graph.components()])]
    plan.update({"schema": SCHEMA, "route": "compose" if graph.source != "template" else "template",
                 "design": design, "modules": entries, "pins": dict(sorted(pins.items())), "power": power,
                 "checks": _checks(report), "repairs": repairs, "layout": layout,
                 "runtime": {"bridge": graph.source != "template", "behaviors": [graph.behavior] if graph.behavior else [],
                             "say": list(graph.say), "limits": limits},
                 "wires": wires, "refusal": None})
    return plan


# ── refusal and unclear ──────────────────────────────────────────────────────

def refusal_codes():
    codes = [code for code, _, _, _ in components.refusals()]
    codes += list(components.load().get("numeric_refusals", {}))
    return codes


def _fill(text, numbers):
    return re.sub(r"\{(\w+)\}", lambda m: str(numbers[m.group(1)]) if m.group(1) in numbers else m.group(0),
                  text or "")


def refusal(goal, why, inv=None, report=None, repairs=None, title=None):
    """A refusal plan. why: {"code", "reason", "closest", "numbers", "suggest"} (reason/closest may be
    left out for a numeric_refusals code: they come from components.json filled with numbers), or a
    bare code string."""
    bp = _bp()
    why = {"code": why} if isinstance(why, str) else dict(_as_dict(why))
    code = why.get("code")
    numbers = _jsonable(why.get("numbers") or {})
    base = components.numeric_refusal(code) or {}
    if not base:
        base = next(({"reason": r, "closest": c} for k, _, r, c in components.refusals() if k == code), {})
    reason = why.get("reason") or _fill(base.get("reason"), numbers)
    closest = why.get("closest") or _fill(base.get("closest"), numbers)
    ref = {"code": code, "reason": reason, "closest": closest, "numbers": numbers,
           "suggest": list(why.get("suggest") or [])}
    if why.get("rule"):
        ref["rule"] = why["rule"]
    text = "I can't build that: %s. The closest I can build is %s; want that?" % (reason.rstrip(". "), closest)
    plan = {"goal": title or goal, "summary": bp._cap(text), "have": [], "need": [], "wiring": [],
            "code": {"filename": "", "language": "python", "text": ""}, "stl": [], "steps": [],
            "board": "unoq", "measure": [], "unused": [], "unknown": list(getattr(inv, "unknown", []) or [])}
    plan.update({"schema": SCHEMA, "route": "refuse", "design": None, "modules": [], "pins": {}, "power": None,
                 "checks": _checks(report), "repairs": _jsonable(list(repairs or [])), "layout": None,
                 "runtime": None, "wires": [], "refusal": ref})
    return plan


def unclear(plan):
    """Today's help plan (design_unknown), plus route "unclear" and three archetype examples."""
    bp = _bp()
    import composer
    ex = composer.examples(3)
    more = " I can also design new robots: try %s." % bp._join(["'%s'" % g for g in ex])
    if ex and len(plan.get("summary", "")) + len(more) <= 300:
        plan["summary"] = plan["summary"] + more
    plan.update({"schema": SCHEMA, "route": "unclear", "design": None, "modules": [], "pins": {}, "power": None,
                 "checks": [], "repairs": [], "layout": None, "runtime": None,
                 "wires": [_template_wire(r, None, {}) for r in plan.get("wiring", [])], "refusal": None,
                 "examples": ex})
    return plan


# ── upgrade: template plans as modules ───────────────────────────────────────

_TEMPLATE_CAPS = {"motor": ["actuate.motor"], "drive": ["move.wheels"], "turn": ["move.wheels"],
                  "car": ["move.wheels"], "servo": ["actuate.servo"], "wave": ["actuate.servo"],
                  "imu": ["sense.tilt"]}


def _infer_key(plan):
    code = plan.get("code") or {}
    text = code.get("text") or ""
    if code.get("language") == "python":
        return "lego"
    if code.get("filename") == "read_imu.ino":
        return "imu"
    if "SERVO_PIN" in text:
        return "servo"
    return "dc"


def _own(inv, kind, i):
    """True when the user has at least i+1 parts of an inventory kind."""
    return bool(inv is not None and inv.n(kind) > i)


def _set_owned(m, slot, kinds, inv):
    if slot not in m.slots:
        return
    m.owned[slot] = [any(_own(inv, k, i) for k in kinds) for i in range(len(m.slots[slot]))]


def template_graph(plan, inv, key, p):
    """The modgraph.Graph a template plan builds (same parts, owned flags from the inventory)."""
    bp = _bp()
    t = (p or {}).get("type") or "car"
    g = modgraph.Graph(source="template")
    drive = t in ("drive", "turn", "car")
    arch = None
    mobile = drive and key in ("lego", "dc")
    lipo = bp._lipo_for_vin(inv) if inv is not None else None
    core = g.add("core_unoq", why="jim runs the robot and the language model")
    if key == "dc":
        n = 2 if drive else 1
        arch = "car_tt" if n == 2 else None
        driver = bp.DRIVER_COMPONENT.get((p or {}).get("_driver") or bp.DEFAULT_DRIVER, "maker_drive")
        _, _, _, pack = bp._motor_pack(inv)
        pack = pack or "aa4_keystone_2477"
        if n == 2:
            g.add("chassis_car")
            d = g.add("drive_diff2", slots={"driver": driver, "pack": pack})
            g.add("caster")
            _set_owned(g.get("m%d" % (len(g.modules))), "caster", ["caster"], inv)
        else:
            d = g.add("drive_diff2", port="off_robot", slots={"driver": driver, "pack": pack},
                      why="one motor on its printed mount, held on the table for a first run")
            d.slots["motor"], d.owned["motor"] = ["tt_motor"], [False]
            d.slots.pop("wheel", None)
            d.owned.pop("wheel", None)
        _set_owned(d, "motor", ["dc_motor"], inv)
        _set_owned(d, "driver", ["motor_driver"], inv)
        _set_owned(d, "pack", ["battery", "lipo"], inv)
        _set_owned(d, "wheel", ["wheel", "lego_wheel"], inv)
    elif key == "lego":
        double = bool(inv is not None and inv.n("lego_double")) and t not in ("servo", "wave")
        two = drive and not double
        motor = "lego_double_motor" if (double or t == "imu" or (drive and not inv.n("lego_motor"))) else "lego_motor"
        if drive:
            arch = "car_lego"
            g.add("chassis_car")
            d = g.add("drive_lego", slots={"motor": [motor] * (2 if two and motor == "lego_motor" else 1)})
        else:
            d = g.add("drive_lego", port="off_robot", slots={"motor": motor},
                      why="a LEGO motor on its own pairs with jim over Bluetooth, no plate needed")
        d.slots["motor"] = [motor] * (2 if two and motor == "lego_motor" else 1)
        d.owned["motor"] = [_own(inv, "lego_double" if motor == "lego_double_motor" else "lego_motor", i)
                            for i in range(len(d.slots["motor"]))]
        d.rail = None
    elif key == "servo":
        arch = "servo_wave"
        model = bp._servo_model(inv) if inv is not None else "sg90"
        g.add("chassis_base")
        big = model == "mg996r"
        lay = bp._layout(["servo_%s" % model, "servo"])
        posts = not big and lay.get("fit") is not False
        port = "chassis.front" if posts else "off_robot"
        s = g.add("servo_joint", port=port, slots={"servo": model}, rail=None if big else "usb_c",
                  why="" if posts else "the %s stands on the table in front of the plate" % _label(model))
        _set_owned(s, "servo", ["servo"], inv)
        if big:
            holder = next((x for x in (inv.all_names.get("battery", []) if inv is not None else [])
                           if components.component_for(x) == "aa4_keystone_2477"), None)
            sp = g.add("servo_power", port="off_robot", slots={"supply": "bench_psu_5v"},
                       why="a separate 5-6 V supply (a 4 x AA holder or a 2 A adapter) beside the robot")
            if holder:
                sp.slots["supply"], sp.owned["supply"] = ["aa4_keystone_2477"], [True]
    elif key == "imu":
        arch = "imu_reader"
        g.add("chassis_base")
        s = g.add("sense_imu", port="chassis.bottom", why="")
        _set_owned(s, "imu", ["imu"], inv)
    # jim's power, as _power() wires it
    if inv is not None and inv.n("power_bank"):
        pj = g.add("power_jim", slots={"source": "power_bank_5v3a"})
        pj.owned["source"] = [True]
    elif lipo:
        pj = g.add("power_jim", slots={"source": components.component_for(lipo) or "lipo_2s"}, rail="vin")
        pj.owned["source"] = [True]
    else:
        pj = g.add("power_jim", slots={"source": "power_bank_5v3a"})
        pj.owned["source"] = [not mobile]          # on the desk a computer's USB works too
    if not any(m.type in ("chassis_car", "chassis_base") for m in g.modules):
        for m in g.modules:
            if m.port not in ("off_robot",) and m.type in ("core_unoq", "power_jim"):
                m.port, m.port_auto = "off_robot", False
                m.why = m.why or "no plate in this build: jim sits on its tray on the table"
    a = components.archetypes().get(arch) if arch else None
    g.archetype = arch
    g.caps = list(a["caps"]) if a else list(_TEMPLATE_CAPS.get(t, []))
    if key == "lego" and t == "imu":
        g.caps = ["sense.tilt"]
    g.explain = a.get("explain") if a else None
    g.behavior = a.get("behavior") if a else None
    g.say = list(a.get("say", [])) if a else []
    g.realism = a.get("realism", "high") if a else "high"
    g.resolve_ports()
    core.why = "jim runs the robot and the language model"
    return g


def _template_pins(plan, graph):
    """{pin: "m.SIG"} read from the template's own wiring rows ("UNO Q D5")."""
    owner = next((m for m in graph.modules if m.type in ("drive_diff2", "servo_joint", "sense_imu")), None)
    out = {}
    if owner is None:
        return out
    for r in plan.get("wiring", []):
        m = _PIN_ROW.match(r.get("to", ""))
        if not m:
            continue
        frm = r.get("from", "")
        sig = frm.split()[-1] if owner.type != "servo_joint" else "SIG"
        if owner.type == "drive_diff2":
            sig = frm[len(frm.split()[0]) + 1:] if not frm.startswith("Maker Drive") else frm[len("Maker Drive "):]
        out[m.group(1)] = "%s.%s" % (owner.id, sig)
    return out


def _template_wire(row, graph, pins):
    """Which module and pin or rail a template wiring row is (best effort over the fixed row texts)."""
    frm, to = row.get("from", ""), row.get("to", "")
    mods = graph.modules if graph is not None else []
    first = lambda *types: next((m.id for m in mods if m.type in types), None)
    act = first("drive_diff2", "drive_lego", "servo_joint", "sense_imu")
    pj = first("power_jim")
    m = _PIN_ROW.match(to)
    if m and m.group(1) in pins:
        return {"module": pins[m.group(1)].split(".")[0], "pin": m.group(1)}
    if "Bluetooth" in to:
        return {"module": act, "kind": "link"}
    if "USB-C" in to:
        return {"module": pj, "rail": "usb_c"}
    if to.endswith("VIN"):
        return {"module": pj, "rail": "vin"}
    if "3.3V" in to:
        return {"module": act, "rail": "logic3"}
    if to == "UNO Q 5V":                  # jim's 5 V pin comes out of jim's own input
        return {"module": act, "rail": jim_rail(graph) if graph is not None else "usb_c"}
    if "separate" in to:
        return {"module": first("servo_power") or act, "rail": "servo5"}
    if frm.startswith("battery +"):
        return {"module": act if first("drive_diff2") else pj, "rail": "motor" if first("drive_diff2") else "vin"}
    if "GND" in to:
        return {"module": act or pj, "kind": "gnd"}
    if frm.startswith(("L298N OUT", "L293D", "TB6612 A0", "DRV8833 AO")) or "motor" in to:
        return {"module": act, "kind": "motor_out"}
    return {"module": act or pj, "kind": "note"}


def upgrade(v1_plan, inv, key=None, p=None):
    """The v2 keys for a template plan; every v1 key stays exactly as the template made it."""
    key = key or _infer_key(v1_plan)
    g = template_graph(v1_plan, inv, key, p)
    pins = _template_pins(v1_plan, g)
    entries = module_entries(g, pins)
    power = power_budget(g)
    jim = next(m for m in g.modules if m.type == "power_jim")
    if jim_rail(g) == "vin":
        cells = _bp()._lipo_cells(_bp()._lipo_for_vin(inv) or "") or 2
        for r in power["rails"]:
            if r["id"] == "vin":
                r["v_min_use"] = round(cells * 3.5, 1)
                power["notes"].append("jim on VIN from the LiPo: recharge at 3.5 V a cell, so it stays at "
                                      "%.1f V or more (VIN needs 7.0 V)" % r["v_min_use"])
    rule = next((r for r in components.rules() if r.get("id") == "no_servo_on_5vsys"), {})
    if any(e["type"] == "servo_joint" and e["rail"] == "usb_c" for e in entries):
        power["notes"].append((rule.get("except") or {}).get("warn") or "")
    lay = layout_fallback(g)
    plate = next((s["params"] for s in v1_plan.get("stl", []) if s.get("name") == "chassis_plate"), None)
    lay["plate"] = [plate["nx"], plate["ny"]] if plate else None
    lay["key"] = _template_layout_key(g, key, p)
    out = dict(v1_plan)
    for e in entries:
        e["step_text"] = []
    out.update({"schema": SCHEMA, "route": "template", "design": design_of(g), "modules": entries,
                "pins": dict(sorted(pins.items())), "power": power, "checks": [], "repairs": [], "layout": lay,
                "runtime": {"bridge": False, "behaviors": [g.behavior] if g.behavior else [], "say": list(g.say)},
                "wires": [_template_wire(r, g, pins) for r in v1_plan.get("wiring", [])], "refusal": None})
    return out


def _template_layout_key(g, key, p):
    if key == "dc" and g.archetype == "car_tt":
        d = g.find("drive_diff2")[0]
        for k in ("car_tt_%s_%s" % (d.component("driver"), d.component("pack")), "car_tt_%s" % d.component("driver"),
                  "car_tt"):
            if components.layout(k):
                return k
    if key == "lego" and g.archetype == "car_lego":
        return "car_lego"
    if key == "servo":
        s = g.find("servo_joint")[0].component()
        return "servo_%s" % s if components.layout("servo_%s" % s) else "servo"
    if key == "imu":
        return "imu"
    return None


# ── verify (G1.8) ────────────────────────────────────────────────────────────

_V1_TYPES = {"goal": str, "summary": str, "have": list, "need": list, "wiring": list, "code": dict, "stl": list,
             "steps": list, "board": str, "measure": list, "unused": list, "unknown": list}


def verify(plan):
    """Every G1.8 invariant -> [problem]; [] when the plan is sound. plancheck.js (G5) mirrors this list."""
    probs = []
    if not isinstance(plan, dict):
        return ["plan is not a dict"]
    # 8. v1 keys with v1 types, at most 8 steps
    for k, t in _V1_TYPES.items():
        if not isinstance(plan.get(k), t):
            probs.append("v1 key %s missing or not %s" % (k, t.__name__))
    if isinstance(plan.get("steps"), list) and len(plan["steps"]) > MAX_STEPS:
        probs.append("%d steps (max %d)" % (len(plan["steps"]), MAX_STEPS))
    if plan.get("schema") != SCHEMA:
        probs.append("schema is %r, not 2" % (plan.get("schema"),))
        return probs
    route = plan.get("route")
    if route not in ROUTES:
        probs.append("route %r unknown" % (route,))
    mods = plan.get("modules") if isinstance(plan.get("modules"), list) else []
    ref = plan.get("refusal")
    # 7. refusals
    if route == "refuse" or ref:
        if not isinstance(ref, dict):
            return probs + ["refusal plan has no refusal object"]
        if ref.get("code") not in refusal_codes():
            probs.append("refusal code %r unknown" % (ref.get("code"),))
        for k in ("reason", "closest"):
            if not (isinstance(ref.get(k), str) and ref[k].strip()):
                probs.append("refusal has no %s" % k)
            elif "{" in ref[k]:
                probs.append("refusal %s has an unfilled placeholder" % k)
        if mods or plan.get("steps") or plan.get("wiring") or plan.get("stl"):
            probs.append("refusal plan lists modules, steps, wiring or parts")
        return probs
    if route == "unclear":
        if mods:
            probs.append("unclear plan lists modules")
        return probs + _wire_problems(plan, mods)
    # 1. exactly one jim and one power input to jim
    by_id = {m.get("id"): m for m in mods if isinstance(m, dict)}
    if len(by_id) != len(mods):
        probs.append("module ids missing or repeated")
    n_core = sum(1 for m in mods if m.get("type") == "core_unoq")
    if n_core != 1:
        probs.append("%d core_unoq modules (want 1)" % n_core)
    pj = [m for m in mods if m.get("type") == "power_jim"]
    if len(pj) != 1:
        probs.append("%d power_jim modules (want 1)" % len(pj))
    feeds = set(w.get("rail") for w in plan.get("wires") or [] if isinstance(w, dict)
                and w.get("module") in [m.get("id") for m in pj] and w.get("rail") in JIM_RAILS)
    if len(feeds) != 1:
        probs.append("jim has %d power inputs (%s), want exactly 1" % (len(feeds), ", ".join(sorted(feeds)) or "none"))
    lib = components.modules()
    drivers = components.drivers()
    power = plan.get("power") if isinstance(plan.get("power"), dict) else {}
    rails = [r for r in power.get("rails") or [] if isinstance(r, dict)]
    rail_ids = set(r.get("id") for r in rails)
    template = (plan.get("design") or {}).get("source") == "template"
    # 2-3. jim's source, rail loads and limits recomputed from the modules and components.json
    probs += _power_problems(mods, plan.get("wires") or [], rails, template)
    # 2. VIN only from a pack at 7.0 V or more (as plan.power states it, too)
    vin_min = next((r.get("min_v") for r in components.rules() if r.get("kind") == "vin_min"), 7.0)
    for r in rails:
        if r.get("id") == "vin":
            lo = r.get("v_min_use") if template and _num(r.get("v_min_use")) else _vmin(r.get("v"))
            if lo is None or lo < vin_min:
                probs.append("VIN fed from %s at %s V min (needs %s V)" % (r.get("source"), lo, vin_min))
    # 3. currents, heavy loads off logic5, no driver 5 V to jim
    for r in rails:
        if _num(r.get("i_peak")) and _num(r.get("i_max")) and r["i_peak"] > r["i_max"] + 1e-9:
            probs.append("rail %s peaks at %.2f A over its %.2f A" % (r.get("id"), r["i_peak"], r["i_max"]))
    exc = (next((r for r in components.rules() if r.get("id") == "no_servo_on_5vsys"), {}) or {}).get("except") or {}
    usb_servos = []
    for m in mods:
        cids = _mod_cids(m)
        heavy = [c for c in cids if _kind(c) in HEAVY_KINDS]
        loads5 = any(m.get("id") in (r.get("loads") or []) for r in rails if r.get("id") == "logic5")
        if heavy and (m.get("rail") == "logic5" or loads5):
            probs.append("%s (%s) is a %s load on logic5" % (m.get("id"), m.get("type"), _kind(heavy[0])))
        if m.get("rail") == "usb_c" and heavy and m.get("type") not in ("core_unoq", "power_jim"):
            usb_servos += [(m, c) for c in heavy]
    if usb_servos:
        stall_ok = all(((_comp(c).get("mech") or {}).get("stall_a") or [0, 99])[1] <= exc.get("max_stall_a", 0)
                       for _, c in usb_servos)
        if not (template and len(usb_servos) <= exc.get("max", 0) and stall_ok
                and all(_kind(c) == exc.get("kind") for _, c in usb_servos)):
            probs.append("%d heavy load(s) on jim's own 5 V (only one small template servo may be)" % len(usb_servos))
    for w in plan.get("wiring") or []:
        if isinstance(w, dict) and re.search(r"\b(5V output|5VO)\b", w.get("from", "")) and "UNO Q" in w.get("to", ""):
            probs.append("a driver's 5 V output is wired to jim (%s)" % w.get("to"))
    # 4. pins
    table = components.pin_table()
    pins = plan.get("pins") if isinstance(plan.get("pins"), dict) else {}
    seen = {}
    for m in mods:
        for sig, pin in (m.get("pins") or {}).items():
            if pin in seen:
                probs.append("pin %s used by %s and %s" % (pin, seen[pin], m.get("id")))
            if pin not in _shared_bus_pins():
                seen[pin] = m.get("id")
            if m.get("id") not in [o for o, _ in _owners(pins.get(pin, ""))]:
                probs.append("pin %s of %s missing from plan.pins" % (pin, m.get("id")))
    divided = set(re.sub(r"^UNO Q ", "", w.get("to", "")) for w in plan.get("wiring") or []
                  if isinstance(w, dict) and "divider" in (w.get("to", "") + w.get("note", "")).lower())
    for pin, owner in pins.items():
        for mid, sig in _owners(owner):
            probs += _pin_problems(pin, mid, sig, by_id, table, divided)
    # 5. ports and parents (a root module, whose library ports_in is empty, is the base on the table)
    for m in mods:
        root = m.get("type") in lib and not lib[m["type"]].get("ports_in")
        if not m.get("port") and not root:
            probs.append("%s (%s) has no port" % (m.get("id"), m.get("type")))
        elif m["port"] == "off_robot" and not (m.get("why") or "").strip():
            probs.append("%s is off_robot without a reason" % m.get("id"))
        if m.get("parent") and m["parent"] not in by_id:
            probs.append("%s has unknown parent %s" % (m.get("id"), m.get("parent")))
        if m.get("type") not in lib:
            probs.append("%s has unknown module type %r" % (m.get("id"), m.get("type")))
        # 9. driver ids
        if m.get("driver") is not None and m["driver"] not in drivers:
            probs.append("%s driver %r not in the registry" % (m.get("id"), m.get("driver")))
    # 6. stl params pass clampParams unchanged
    bp = _bp()
    for s in plan.get("stl") or []:
        if isinstance(s, dict) and not s.get("planned") and s.get("name") in bp.PART_LIMITS:
            if s.get("params") != bp._clamp(s["name"], s.get("params")):
                probs.append("stl %s params change under clampParams" % s.get("name"))
    # 8. every wiring row maps to a module pin or a power rail
    probs += _wire_problems(plan, mods, rail_ids)
    for m in mods:
        if m.get("type") == "arm_ndof":
            joints = (m.get("params") or {}).get("joints")
            servos = sum(q for c, q in _units_of(m) if _kind(c) == "servo")
            if not isinstance(joints, list) or len(joints) != servos:
                probs.append("%s lists %s joints for %d servos" % (m.get("id"), len(joints) if isinstance(joints, list) else "no", servos))
            else:
                for k, jt in enumerate(joints):
                    if not isinstance(jt, dict) or jt.get("index") != k or _kind(jt.get("component")) != "servo":
                        probs.append("%s joint %d is not a known servo in base-to-tip order" % (m.get("id"), k))
    for lim in ((plan.get("runtime") or {}).get("limits") or []):
        m = by_id.get(lim.get("module")) if isinstance(lim, dict) else None
        if m is None or m.get("type") != "arm_ndof":
            probs.append("runtime limit for %r is not on an arm" % (lim.get("module") if isinstance(lim, dict) else lim,))
        elif not (_num(lim.get("min_deg")) and _num(lim.get("max_deg")) and 0 <= lim["min_deg"] <= lim["max_deg"] <= 180):
            probs.append("runtime limit on %s is outside 0-180 degrees" % m.get("id"))
    if not isinstance(plan.get("design"), dict):
        probs.append("design plan has no design")
    return probs


def _units_of(m):
    """[(component id, qty)] of a plan module."""
    if m.get("component"):
        return [(m["component"], m.get("qty", 1) if _num(m.get("qty")) else 1)]
    return [(c.get("component"), c.get("qty", 1) if _num(c.get("qty")) else 1)
            for c in m.get("components") or [] if isinstance(c, dict) and c.get("component")]


def _limit_a(cid):
    """A supply's current limit from components.json: power.out [V, A], out.i_max or i_max; None if unstated."""
    c = _comp(cid)
    out = (c.get("power") or {}).get("out")
    if isinstance(out, list) and len(out) > 1 and _num(out[1]):
        return float(out[1])
    for v in ((c.get("out") or {}).get("i_max") if isinstance(c.get("out"), dict) else None, c.get("i_max")):
        if _num(v):
            return float(v)
    return None


def _power_problems(mods, wires, rails, template):
    """Invariants 2 and 3 without trusting plan.power: jim's source and every rail's load and limit
    are recomputed from the modules' components and components.json, then compared with the plan."""
    probs = []
    data_rails = components.rails()
    vin_min = next((r.get("min_v") for r in components.rules() if r.get("kind") == "vin_min"), 7.0)
    pj = next((m for m in mods if m.get("type") == "power_jim"), None)
    src = (_units_of(pj) or [(None, 1)])[0][0] if pj else None
    kind = _kind(src)
    on_vin = bool(pj) and (pj.get("rail") == "vin" or kind in ("lipo", "battery")
                           or any(w.get("module") == pj.get("id") and w.get("rail") == "vin" for w in wires))
    jim = "vin" if on_vin else "usb_c"
    if on_vin:
        lo = _vmin((_comp(src).get("power") or {}).get("v"))
        if template and kind == "lipo":          # the template's D1-B: recharge at 3.5 V a cell
            cells = _bp()._lipo_cells(_label(src) or "") or 0
            lo = max(lo or 0, cells * 3.5) if cells else lo
        if lo is None or lo < vin_min:
            probs.append("jim's VIN source %s has a %s V minimum (needs %s V)" % (src, lo, vin_min))
    for m in mods:
        if m.get("type") == "core_unoq" and m.get("rail") not in (None, jim):
            probs.append("jim is on rail %s but its source feeds %s" % (m.get("rail"), jim))
    # loads: (i_typ, i_peak) per unit, by rail
    loads, ids = {}, {}
    board = float(data_rails.get("board_load_a") or 1.0)
    loads[jim] = [(board, board)]
    for m in mods:
        if m.get("type") in ("core_unoq", "power_jim", "servo_power"):
            continue                                   # a BEC draws from its own pack, not from a rail here
        for cid, q in _units_of(m):
            sup = _supply(cid)
            if not sup:
                continue
            r = m.get("rail") if (m.get("rail") in ("usb_c", "logic5") and _kind(cid) in HEAVY_KINDS) else sup.get("rail")
            r = "servo5" if r == "pump5" else jim if r == "usb_c" else r   # one servo_power feeds both
            for _ in range(int(q)):
                unit = (float(sup.get("i_typ") or 0), float(sup.get("i_peak") or 0))
                loads.setdefault(r, []).append(unit)
                if r in ("logic3", "logic5", "usb_c") and r != jim:
                    loads[jim].append(unit)            # jim's pins come out of its own input
            ids.setdefault(r, set()).add(m.get("id"))
    # limits from data
    sp = next((m for m in mods if m.get("type") == "servo_power"), None)
    drive = next((m for m in mods if m.get("type") == "drive_diff2"), None)
    pack = next((c for c, _ in _units_of(drive) if _kind(c) in ("battery", "lipo")), None) if drive else None
    usb_lim = _rail_def("usb_c").get("i_max")
    if jim == "usb_c" and src and _limit_a(src) is not None and _kind(src) != "usb_supply":
        usb_lim = min(usb_lim, _limit_a(src)) if usb_lim else _limit_a(src)
    limits = {"usb_c": usb_lim, "vin": _limit_a(src) if on_vin else None,
              "logic3": _rail_def("logic3").get("i_max"), "logic5": _rail_def("logic5").get("i_max"),
              "servo5": max([_limit_a(c) or 0 for c, _ in _units_of(sp) if _kind(c) != "lipo"] or [0]) or None
              if sp else None,
              "motor": _limit_a(pack) if pack else None}
    stated = {}
    for r in rails:
        rid = "servo5" if r.get("id") == "pump5" else r.get("id")
        stated[rid] = r
    for rid, units in loads.items():
        if rid in ("servo5", "motor"):           # one supply: everything running plus its largest single step
            need = sum(t for t, _ in units) + max([p - t for t, p in units] or [0])
        else:
            need = sum(p for _, p in units)
        lim = limits.get(rid)
        if rid == "servo5" and not sp:
            probs.append("servo or pump loads (%s) but no servo_power module" % ", ".join(sorted(ids.get(rid, []))))
        if _num(lim) and need > lim + 1e-6:
            probs.append("rail %s needs %.2f A from its parts; the data gives %.2f A" % (rid, need, lim))
        r = stated.get(rid)
        if r is None:
            if units and rid != jim or (rid == jim and len(units) > 0 and not stated):
                probs.append("rail %s carries loads but plan.power doesn't list it" % rid)
            continue
        if _num(lim) and _num(r.get("i_max")) and r["i_max"] > lim + 1e-6:
            probs.append("plan.power gives rail %s %.2f A; the data gives %.2f A" % (rid, r["i_max"], lim))
        if _num(r.get("i_peak")) and r["i_peak"] < need - 0.005 and rid not in ("servo5", "motor"):
            probs.append("plan.power says rail %s peaks at %.2f A; its parts draw %.2f A" % (rid, r["i_peak"], need))
    return probs


def _pin_problems(pin, mid, sig, by_id, table, divided):
    """Invariant 4 for one (pin, module, signal): a known, unreserved pin with the signal's
    capability; a 5 V signal only on a 5 V tolerant pin or through a divider row."""
    if mid not in by_id:
        return ["pin %s belongs to unknown module %s" % (pin, mid)]
    if _is_channel(pin):
        return []                                 # a PCA9685 channel, not one of jim's pins
    spec = table.get(pin)
    if spec is None:
        return ["pin %s is not one of jim's pins" % pin]
    out = []
    if spec.get("reserved"):
        out.append("pin %s is reserved (%s)" % (pin, spec["reserved"]))
    need = _signal_need(by_id[mid], sig)
    if need:
        cap = need.get("cap")
        if cap in ("pwm", "adc", "i2c", "soft_servo") and cap not in spec.get("caps", []):
            out.append("%s %s needs %s but %s has %s" % (mid, sig, cap, pin, "/".join(spec.get("caps", []))))
        if (need.get("volts") or 0) > 3.6 and spec.get("v5_tolerant") is False and pin not in divided:
            out.append("5 V signal %s.%s on %s, which isn't 5 V tolerant" % (mid, sig, pin))
    return out


def _shared_bus_pins():
    """I2C bus pins (SDA, SCL, QWIIC, ...): several devices may share one."""
    return set(p for p, t in components.pin_table().items() if "i2c" in (t.get("caps") or []) and t.get("bus"))


def _mod_cids(m):
    out = [m["component"]] if m.get("component") else []
    for c in m.get("components") or []:
        if isinstance(c, dict) and c.get("component"):
            out.append(c["component"])
    return out


def _signal_need(m, sig):
    """The needs.signals entry behind a pin's signal name: exact ("M1A"), else without a unit index
    ("OUT2" or "sensor1.OUT" -> "OUT"), else a module with a single signal kind."""
    sig = str(sig)
    names = [sig, re.sub(r"[._-]?\d+$", "", sig), sig.split(".")[-1], re.sub(r"^\w+?\d+[._-]", "", sig)]
    sigs = [s for cid in _mod_cids(m) for s in _signals(cid)]
    for n in names:
        for s in sigs:
            if s.get("name") == n:
                return s
    caps = set(s.get("cap") for s in sigs)
    return sigs[0] if len(caps) == 1 and sigs else None


def _wire_problems(plan, mods, rail_ids=None):
    probs = []
    rows, wires = plan.get("wiring") or [], plan.get("wires")
    if not isinstance(wires, list) or len(wires) != len(rows):
        return ["wires has %s entries for %d wiring rows" % (len(wires) if isinstance(wires, list) else "no", len(rows))]
    ids = set(m.get("id") for m in mods)
    pins = plan.get("pins") or {}
    for i, w in enumerate(wires):
        if not isinstance(w, dict):
            probs.append("wires[%d] is not an object" % i)
            continue
        if mods and w.get("module") not in ids:
            probs.append("wiring row %d maps to unknown module %r" % (i, w.get("module")))
        if "pin" in w:
            if w.get("module") not in [o for o, _ in _owners(pins.get(w["pin"], ""))]:
                probs.append("wiring row %d: pin %s isn't in plan.pins for %s" % (i, w["pin"], w.get("module")))
        elif "rail" in w:
            if rail_ids is not None and w["rail"] not in rail_ids:
                probs.append("wiring row %d: rail %s not in power.rails" % (i, w["rail"]))
        elif w.get("kind") not in WIRE_KINDS:
            probs.append("wiring row %d maps to no pin, rail or known kind" % i)
    return probs

# ── G3.5: optional standalone sketch (owned by G3; additive, touches nothing above) ───────────────

def standalone_ino(plan):
    """A plain Arduino sketch that runs this composed plan without jim's software, or "" when there is
    nothing to export (a refusal, a template plan). Its first line warns that uploading it replaces
    jim's own sketch. The generator lives in sketch_export.py."""
    import sketch_export
    return sketch_export.standalone_ino(plan)

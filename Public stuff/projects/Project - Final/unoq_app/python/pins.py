"""Pin allocator for composed robots (writeup/PLAN_general.md G1.7). Stdlib only, Python 3.9.

    allocate(graph, table=None, prefs=None) -> {"D5": "m4.M1A", ...}; raises PinShortage / I2cClash
    allocate_full(graph, table=None, prefs=None) -> Allocation (pins, by_module, channels, buses, dividers)
    view(graph) -> [ModView]   the graph as plain module records (shared with feasibility and repair)
    signals(graph) -> [Signal] every wired signal with its pin class, in module then signal order

Every number (pin capabilities, preference order, the 2 software servos, the 3.6 V limit) comes
from components.json through components.py. The order is most constrained first, ties broken by
module order then signal order, so the result is deterministic:

  1. D0/D1 (reserved) are never used.
  2. I2C devices go on a bus, not a pin: an IMU to Qwiic first (the sketch scans Wire1 first),
     others to SDA/SCL first. A device moves to the next bus when an address it uses (all listed
     addresses count, so the PCA9685's All Call 0x70 too) is taken there; with no bus left -> I2cClash.
  3. hardware PWM (motor-driver speed inputs) from pin_prefs.pwm: channel A takes the first pair,
     channel B the next, which reproduces build_plans.DRIVER_PINS.
  4. ADC from pin_prefs.adc (A0/A1, not 5 V tolerant, go to the first 3.3 V sources).
  5. 5 V inputs (HC-SR04 echo) on v5_tolerant pins only, pin_prefs.v5_in first (D12/D13).
  6. software servos from pin_prefs.soft_servo (D9 first), at most defaults.soft_servos; with a
     servo_board module in the graph every servo goes to a PCA9685 channel instead.
  7. plain GPIO from pin_prefs.gpio, then any free GPIO pin.

The graph may be a modgraph.Graph, a dict {"modules": [...]} or a list of modules; a module may be
an object or a dict with id, type, port, parent, params, slots ({slot: component id or [ids]}),
rail (an override of the module's supply_rail) and fixed. Missing slots take the library defaults.
"""

from collections import namedtuple

import components

ModView = namedtuple("ModView", "id type mdef params slots port parent rail fixed raw")
Signal = namedtuple("Signal", "mid key name cid cap cls volts dir kind")
Allocation = namedtuple("Allocation", "pins by_module channels buses dividers")

ORDER = ("pwm", "adc", "v5_in", "soft_servo", "gpio")


class PinShortage(Exception):
    """need: {pin class: how many more pins it needs}; have: {pin class: how many were free for it};
    want: {pin class: how many signals of that class the graph has}"""

    def __init__(self, need, have, want=None):
        self.need = dict(need)
        self.have = dict(have)
        self.want = dict(want or {c: self.need[c] + self.have.get(c, 0) for c in self.need})   # signals per class in all
        Exception.__init__(self, "; ".join("needs %d more %s pin%s (%d free)" % (n, c, "" if n == 1 else "s", self.have.get(c, 0))
                                           for c, n in self.need.items()))


class I2cClash(Exception):
    """no free bus for a device: every bus already has a device at one of its addresses"""

    def __init__(self, mid, cid, addrs, against):
        self.mid, self.cid, self.addrs, self.against = mid, cid, list(addrs), dict(against)
        Exception.__init__(self, "%s (%s) at %s clashes on every bus: %s" % (
            mid, cid, ", ".join("0x%02X" % a for a in addrs), ", ".join("%s with %s" % kv for kv in self.against.items())))


# ── the graph as plain records ────────────────────────────────────────────────

def get(o, name, default=None):
    if isinstance(o, dict):
        return o.get(name, default)
    return getattr(o, name, default)


def modules_of(graph):
    mods = graph if isinstance(graph, (list, tuple)) else get(graph, "modules", [])
    if isinstance(mods, dict):
        mods = list(mods.values())
    return list(mods or [])


def _qty(q, params):
    return int(params.get(q, 1)) if isinstance(q, str) else int(q or 1)


def resolve_slots(mdef, params, given):
    """{slot: [component ids]}: the module's own picks, else the library defaults (per_joint, qty param)"""
    comps = components.load()["components"]
    out = {}
    given = given or {}
    for sk, s in (mdef.get("slots") or {}).items():
        qty = _qty(s.get("qty", 1), params)
        pick = given.get(sk)
        if pick is None:
            if s.get("optional"):
                sup = out.get("supply") or []
                if not (sup and comps.get(sup[0], {}).get("kind") == s.get("when_kind")):
                    continue
            pick = list(s["per_joint"])[:qty] if s.get("per_joint") else s["default"]
        ids = list(pick) if isinstance(pick, (list, tuple)) else [pick] * qty
        out[sk] = [c for c in ids if c]
    for sk, pick in given.items():        # slots the library doesn't list (kept as given)
        if sk not in out and pick:
            out[sk] = list(pick) if isinstance(pick, (list, tuple)) else [pick]
    return out


def view(graph):
    """[ModView] in graph order; module ids default to m1, m2, ..."""
    lib = components.load().get("modules", {})
    out = []
    for i, m in enumerate(modules_of(graph)):
        mtype = get(m, "type") or get(m, "mid") or get(m, "module")
        mdef = lib.get(mtype, {})
        params = {k: v.get("def") for k, v in (mdef.get("params") or {}).items()}
        params.update(get(m, "params") or {})
        given = get(m, "slots")
        if given is None and isinstance(get(m, "components"), dict):
            given = get(m, "components")
        slots = resolve_slots(mdef, params, given if isinstance(given, dict) else None)
        joints = params.get("joints")
        if mtype == "arm_ndof" and isinstance(joints, list) and joints:
            slots["servo"] = joint_order(joints)       # a plan's arm: its joint order, base to tip
        rail = get(m, "rail")
        rail = rail if rail and rail != mdef.get("supply_rail") else None
        out.append(ModView(get(m, "id") or "m%d" % (i + 1), mtype, mdef, params, slots, get(m, "port"),
                           get(m, "parent"), rail, set(get(m, "fixed") or ()), m))
    return out


def joint_order(joints):
    """plan v2 params.joints ([{"component", "index", "joint"}] or [component id]) -> component ids base to tip"""
    rows = [j if isinstance(j, dict) else {"component": j, "index": k} for k, j in enumerate(joints)]
    return [j["component"] for j in sorted(rows, key=lambda j: j.get("index", 0))]


def views_of(graph):
    """graph -> [ModView]; a list that already holds ModViews passes through"""
    if isinstance(graph, list) and graph and isinstance(graph[0], ModView):
        return graph
    return view(graph)


def has_module(views, mtype):
    return any(v.type == mtype for v in views)


# ── signals ───────────────────────────────────────────────────────────────────

def _rule(rid):
    return next((r for r in components.rules() if r["id"] == rid), {})


def above_v():
    return _rule("five_volt_pins").get("above_v", 3.6)


def signals(graph):
    views = views_of(graph)
    comps = components.load()["components"]
    board = has_module(views, "servo_board")
    limit = above_v()
    out = []
    for v in views:
        for sk in v.mdef.get("wiring") or []:
            ids = v.slots.get(sk) or []
            for i, cid in enumerate(ids):
                sigs = (comps.get(cid, {}).get("needs") or {}).get("signals") or []
                for sg in sigs:
                    name = sg["name"]
                    if len(ids) > 1:
                        name = "%s%d" % (name, i + 1) if len(sigs) == 1 else "%s_%d" % (name, i + 1)
                    cap = sg["cap"]
                    volts = sg.get("volts")
                    d = sg.get("dir", "out")
                    if cap == "soft_servo":
                        cls = "pca" if board else "soft_servo"
                    elif cap == "gpio" and d == "in" and (volts or 0) > limit:
                        cls = "v5_in"
                    else:
                        cls = cap
                    out.append(Signal(v.id, "%s.%s" % (v.id, name), name, cid, cap, cls, volts, d, comps.get(cid, {}).get("kind")))
    return out


def i2c_devices(graph):
    """[(module id, component id, [addresses], kind)] in module order"""
    views = views_of(graph)
    comps = components.load()["components"]
    out = []
    for v in views:
        for ids in v.slots.values():
            for cid in ids:
                addrs = (comps.get(cid, {}).get("needs") or {}).get("i2c_addr") or []
                if addrs:
                    out.append((v.id, cid, list(addrs), comps[cid].get("kind")))
    return out


# ── allocation ────────────────────────────────────────────────────────────────

def _buses(table):
    """{bus: {"pins": [pin names], "qwiic": bool}} for buses jim's sketch can open (wire not null)"""
    buses = {}
    for p, t in table.items():
        if "i2c" in t.get("caps", []) and t.get("bus") and t.get("wire"):
            b = buses.setdefault(t["bus"], {"pins": [], "qwiic": False})
            b["pins"].append(p)
            b["qwiic"] = b["qwiic"] or bool(t.get("connector") == "qwiic")
    return buses


def _bus_order(buses, kind):
    """an IMU tries Qwiic first (the sketch scans Wire1 first), every other device SDA/SCL first"""
    q = [b for b in buses if buses[b]["qwiic"]]
    w = [b for b in buses if not buses[b]["qwiic"]]
    return q + w if kind == "imu" else w + q


def _candidates(cls, table, prefs):
    def caps(p):
        return table[p].get("caps", [])
    if cls == "v5_in":
        pref = list(prefs.get("v5_in", []))
        rest = [p for p in table if "gpio" in caps(p) and table[p].get("v5_tolerant") is True]
    elif cls == "gpio":
        pref = list(prefs.get("gpio", []))
        rest = [p for p in table if "gpio" in caps(p)]
    else:
        pref = list(prefs.get(cls, []))
        rest = [p for p in table if cls in caps(p)]
    seen, out = set(), []
    for p in pref + rest:
        if p in table and p not in seen and not table[p].get("reserved"):
            seen.add(p)
            out.append(p)
    return out


def _ok_for(sig, pin, table):
    t = table[pin]
    want = "gpio" if sig.cls in ("v5_in", "gpio") else sig.cls
    if want not in t.get("caps", []):
        return False
    if sig.cls == "v5_in" and t.get("v5_tolerant") is not True:
        return False
    return True


def options(graph):
    """flags on the graph: graph.options, plus {"dividers": True} once a repair added divider rows"""
    if isinstance(graph, (list, tuple)):
        return {}
    out = dict(get(graph, "options") or {})
    if any(isinstance(r, dict) and r.get("dividers") for r in (get(graph, "repairs") or [])):
        out["dividers"] = True               # repair.py's logic_levels repair (survives Graph.copy)
    return out


def allocate_full(graph, table=None, prefs=None):
    data = components.load()
    table = table if table is not None else components.pin_table()
    prefs = prefs if prefs is not None else components.pin_prefs()
    soft_max = data.get("defaults", {}).get("soft_servos", 2)
    allow_div = bool(options(graph).get("dividers"))
    views = views_of(graph)
    used = set()
    pins, by_module, channels, dividers = {}, {}, {}, []
    need, have = {}, {}

    def put(pin, sig):
        used.add(pin)
        pins[pin] = sig.key
        by_module.setdefault(sig.mid, {})[sig.name] = pin

    # 2. I2C buses
    buses = _buses(table)
    on_bus = {b: {} for b in buses}             # bus -> {address: module id}
    bus_mods = {}
    for mid, cid, addrs, kind in i2c_devices(views):
        against = {}
        for b in _bus_order(buses, kind):
            taken = [a for a in addrs if a in on_bus[b]]
            if taken:
                against[b] = ", ".join("0x%02X (%s)" % (a, on_bus[b][a]) for a in taken)
                continue
            for a in addrs:
                on_bus[b][a] = mid
            bus_mods.setdefault(b, []).append(mid)
            for p in buses[b]["pins"]:
                by_module.setdefault(mid, {})["I2C" if len(buses[b]["pins"]) == 1 else p] = p
            break
        else:
            raise I2cClash(mid, cid, addrs, against)
    for b, mids in bus_mods.items():
        for p in buses[b]["pins"]:
            used.add(p)
            pins[p] = ",".join("%s.%s" % (m, "I2C" if len(buses[b]["pins"]) == 1 else p) for m in mids)
            shared = table[p].get("shares")
            if shared:
                used.add(shared)
    for p, t in table.items():               # a pin that shares a used bus pin (A4/A5 if they were SDA/SCL)
        if t.get("shares") in used:
            used.add(p)

    sigs = signals(views)
    # PCA9685 channels: servos in module then signal order
    pca = [s for s in sigs if s.cls == "pca"]
    n_ch = next((data["components"][c].get("channels", 16) for v in views if v.type == "servo_board"
                 for ids in v.slots.values() for c in ids if c in data["components"]), 16)
    for i, s in enumerate(pca):
        if i < n_ch:
            channels[s.key] = "pca9685:%d" % i
            by_module.setdefault(s.mid, {})[s.name] = "pca9685:%d" % i
        else:
            need["pca_channel"] = need.get("pca_channel", 0) + 1
    if pca:
        have["pca_channel"] = n_ch

    # 3-7. header pins, most constrained class first
    for cls in ORDER:
        group = [s for s in sigs if s.cls == cls]
        if not group:
            continue
        cands = _candidates(cls, table, prefs)
        have[cls] = len([p for p in cands if p not in used])
        if cls == "soft_servo":
            have[cls] = min(have[cls], soft_max)
        n_soft = 0
        for s in group:
            if cls == "soft_servo" and n_soft >= soft_max:
                need[cls] = need.get(cls, 0) + 1
                continue
            pin = next((p for p in cands if p not in used and _ok_for(s, p, table)), None)
            if pin is None and cls == "v5_in" and allow_div:
                pin = next((p for p in _candidates("gpio", table, prefs) if p not in used), None)
                if pin is not None:
                    dividers.append(s.key)
            if pin is None:
                need[cls] = need.get(cls, 0) + 1
                continue
            put(pin, s)
            n_soft += cls == "soft_servo"
    for s in sigs:                           # caps this allocator doesn't place (uart, spi, ...)
        if s.cls not in ORDER and s.cls != "pca":
            need[s.cls] = need.get(s.cls, 0) + 1
            have.setdefault(s.cls, 0)
    if need:
        want = {}
        for s in sigs:
            want[s.cls] = want.get(s.cls, 0) + 1
        raise PinShortage(need, {c: have.get(c, 0) for c in need}, {c: want.get(c, need[c]) for c in need})
    return Allocation(pins, by_module, channels, {b: list(m) for b, m in bus_mods.items()}, dividers)


def allocate(graph, table=None, prefs=None):
    """{pin: "module.SIGNAL"}; I2C pins list every device on the bus, comma-separated"""
    return allocate_full(graph, table, prefs).pins

"""The typed module graph (writeup/PLAN_general.md G1.3): Module, Graph, Violation.

A Graph is the composer's working design: an ordered list of Module instances drawn from
components.json "modules", each with its chosen components per slot, its params, the port it
attaches to and the module (parent) that offers that port. composer.py builds it, feasibility.py
and repair.py (G1-b) check and change it, pins.py allocates pins over it, plan_v2.py (G1-c)
turns it into the plan's v2 keys.

Python 3.9 syntax, stdlib only. No LLM, no randomness: the same calls give the same graph.

PUBLIC INTERFACE (stable; G1-b and G1-c code against it; changes stay backward compatible and are
listed under "Interface history" below)

    Violation(rule, module, why, detail)          namedtuple; module is a Module.id or None

    Module                                        one instance of a library module
        .id        "m1", "m2", ... in add order, never reused
        .type      library module id ("drive_diff2")
        .params    {name: value}: library defaults, then add(**params), then set_param
        .slots     {slot name: [component id, ...]} one id per unit (qty 2 -> 2 ids)
        .owned     {slot name: [bool, ...]} parallel to slots (True: the user has that unit)
        .port      a port id from components.json "ports" ("chassis.bottom", "off_robot") or None
        .parent    Module.id of the module whose ports_out offers .port, or None
        .rail      the module's supply rail (library supply_rail, or an override), or None
        .port_auto True when the graph picks the port (resolve_ports re-picks it)
        .why       short reason the module is in the graph ("" by default)
        .label, .driver, .spec        library label, driver id and a copy of the library entry
        .components() -> [(slot, component id, owned)]
        .component(slot=None) -> first component id of a slot (or of the first slot), or None
        .qty(slot=None)       -> number of units in a slot (or in the first slot)
        .to_dict()            -> plain JSON-able dict

    Graph(source="composer", picker=None)
        .modules      [Module] in order
        .source       "composer" | "template"
        .archetype    archetype id or None
        .custom       True when not a plain archetype
        .caps         [capability id] the design claims
        .numbers      {} from capabilities.numbers(goal)
        .assumptions  [str]
        .notes        [str] composer remarks (not repairs)
        .repairs      [dict] repair.py appends {"rule", "did", "why"}
        .owned_only   bool
        .behavior, .explain, .realism, .say          from the archetype, else None / []
        .tweak        {} printed-part size remarks passed to composer.build_graph (G1-c uses them)
        .picker       callable(module_type, slot_name, slot_def, qty, params) -> [component id]
                      or None (library defaults); composer installs one that prefers owned parts
        .owns         callable(component id) -> bool or int, or None (nothing owned). True: every
                      unit of it is owned; an int n: the first n units in the graph are owned
        add(mid, port=None, **params) -> Module
              Reserved keywords (never module params): parent, slots, rail, why.
              slots={"servo": ["mg996r", "mg90s"]} or {"servo": "sg90"} overrides the picker.
              port=None picks the first of the module's ports_in offered by the graph
              (re-picked by resolve_ports as modules arrive); off_robot needs no parent.
        remove(module_id)            drop one Module (by Module.id)
        get(module_id) -> Module or None
        find(mtype) -> [Module];  has(mtype) -> bool;  count(mtype) -> int
        types() -> [module type per Module]
        components() -> [(Module, slot, component id, owned)]
        loads() -> [(Module, component id, rail)] every powered unit and the rail it draws from
        servos() -> [(Module, slot, component id)]
        set_component(module_id, slot, cid, index=None)  swap one unit (index) or all units
        set_param(module_id, name, value)                (re-sizes slots whose qty is that param)
        resolve_ports()            re-pick auto ports and parents (called by add and validate)
        offered() -> {port id: Module.id of the first module offering it}
        validate(rules=None) -> [Violation]   grammar + rules table (see its docstring)
        copy() -> Graph            deep copy (pickers shared)
        to_dict() -> dict

Interface history
    v1 (Dec 9, G1-a): first version.
    v1.1: Graph.is_mobile(); is_power_module(m); resolve_ports puts power modules of a moving
          robot on an offered on-robot port; validate adds the grammar rule "power_on_robot".
"""

import collections
import copy

import components

Violation = collections.namedtuple("Violation", "rule module why detail")
Violation.__doc__ = """One broken rule: rule id (a components.json rules id, or a grammar id such as
"requires", "requires_any", "excludes", "max_per_robot", "port", "param_range", "slot_kind"),
the Module.id it concerns (or None for graph-wide rules), the rule's why text, and a short detail."""

_RESERVED = ("parent", "slots", "rail", "why")
# capabilities that make a robot move; its power modules then ride on it (rule "power_on_robot")
MOVE_CAPS = ("move.wheels", "move.legs")
# component kinds that make a module a power source
POWER_KINDS = ("battery", "lipo", "power_bank", "bec", "bench_psu", "usb_supply")


def is_power_module(m):
    """A module with a slot for a power source (power_jim, servo_power)."""
    return any(set(s.get("kinds") or []) & set(POWER_KINDS) for s in (m.spec.get("slots") or {}).values())


def _comps():
    return components.load()["components"]


class Module(object):
    """One instance of a library module in a Graph. See the module docstring for the fields."""

    __slots__ = ("id", "type", "params", "slots", "owned", "port", "parent", "rail", "port_auto", "why", "spec")

    def __init__(self, id, type, spec, params=None, slots=None, owned=None, port=None, parent=None,
                 rail=None, port_auto=True, why=""):
        self.id = id
        self.type = type
        self.spec = spec
        self.params = dict(params or {})
        self.slots = {k: list(v) for k, v in (slots or {}).items()}
        self.owned = {k: list(v) for k, v in (owned or {}).items()}
        self.port = port
        self.parent = parent
        self.rail = rail
        self.port_auto = port_auto
        self.why = why

    @property
    def label(self):
        return self.spec.get("label", self.type)

    @property
    def driver(self):
        return self.spec.get("driver")

    def components(self):
        out = []
        for slot, ids in self.slots.items():
            flags = self.owned.get(slot, [])
            for i, cid in enumerate(ids):
                out.append((slot, cid, bool(flags[i]) if i < len(flags) else False))
        return out

    def component(self, slot=None):
        ids = self.slots.get(slot) if slot else next(iter(self.slots.values()), [])
        return ids[0] if ids else None

    def qty(self, slot=None):
        ids = self.slots.get(slot) if slot else next(iter(self.slots.values()), [])
        return len(ids or [])

    def to_dict(self):
        return {"id": self.id, "type": self.type, "params": copy.deepcopy(self.params),
                "slots": {k: list(v) for k, v in self.slots.items()},
                "owned": {k: list(v) for k, v in self.owned.items()},
                "port": self.port, "parent": self.parent, "rail": self.rail, "why": self.why}

    def __repr__(self):
        return "Module(%s %s port=%s parent=%s slots=%s params=%s)" % (
            self.id, self.type, self.port, self.parent, self.slots, self.params)


def _slot_qty(sdef, params):
    q = sdef.get("qty", 1)
    if isinstance(q, str):
        q = params.get(q, 1)
    try:
        return max(0, int(q))
    except (TypeError, ValueError):
        return 1


def default_picker(mtype, slot, sdef, qty, params):
    """Library defaults: per_joint list when the slot has one, else the slot default qty times."""
    if sdef.get("per_joint"):
        pj = list(sdef["per_joint"])
        return [pj[i] if i < len(pj) else pj[-1] for i in range(qty)]
    return [sdef["default"]] * qty


class Graph(object):
    """An ordered module graph. See the module docstring for the public interface."""

    def __init__(self, source="composer", picker=None, owns=None):
        self.modules = []
        self.source = source
        self.archetype = None
        self.custom = False
        self.caps = []
        self.numbers = {}
        self.assumptions = []
        self.notes = []
        self.repairs = []
        self.owned_only = False
        self.behavior = None
        self.explain = None
        self.realism = None
        self.say = []
        self.tweak = {}
        self.picker = picker
        self.owns = owns
        self._next = 1

    # ── building ─────────────────────────────────────────────────────────────
    def add(self, mid, port=None, **params):
        """Add one instance of library module `mid`; returns the Module.

        Reserved keywords: parent (Module.id; else found from the port), slots ({slot: id or [ids]},
        beats the picker), rail (overrides the library supply_rail), why (a reason string).
        Every other keyword is a module param (unknown names are kept; validate flags out-of-range
        values of declared params)."""
        spec = components.module(mid)            # KeyError for an unknown module id
        parent = params.pop("parent", None)
        slot_over = params.pop("slots", None) or {}
        rail = params.pop("rail", None)
        why = params.pop("why", "") or ""
        mparams = {k: v.get("def") for k, v in (spec.get("params") or {}).items()}
        mparams.update(params)
        m = Module("m%d" % self._next, mid, spec, params=mparams, port=port, parent=parent,
                   rail=rail if rail is not None else spec.get("supply_rail"),
                   port_auto=port is None, why=why)
        self._next += 1
        self._fill_slots(m, slot_over)
        self.modules.append(m)
        self.resolve_ports()
        return m

    def _fill_slots(self, m, over=None):
        over = over or {}
        comps = _comps()
        m.slots, m.owned = {}, {}
        for slot, sdef in (m.spec.get("slots") or {}).items():
            if sdef.get("optional"):
                need = sdef.get("when_kind")
                sup = next(iter(m.slots.values()), [])
                if not (sup and need and comps.get(sup[0], {}).get("kind") == need):
                    continue
            qty = _slot_qty(sdef, m.params)
            if slot in over:
                v = over[slot]
                ids = list(v) if isinstance(v, (list, tuple)) else [v] * qty
                if isinstance(v, (list, tuple)) and len(ids) < qty and ids:
                    ids += [ids[-1]] * (qty - len(ids))
                ids = ids[:qty] if isinstance(v, (list, tuple)) else ids
            elif self.picker is not None:
                ids = list(self.picker(m.type, slot, sdef, qty, m.params))
            else:
                ids = default_picker(m.type, slot, sdef, qty, m.params)
            m.slots[slot] = ids
            m.owned[slot] = self._flags(ids)

    def _flags(self, ids):
        """Owned flags for new units: owns(cid) True means every unit is owned; an int n means at
        most n units of that component are owned across the whole graph (units already flagged
        owned elsewhere count first)."""
        if not self.owns:
            return [False] * len(ids)
        used = {}
        for m in self.modules:
            for _, cid, owned in m.components():
                if owned:
                    used[cid] = used.get(cid, 0) + 1
        out = []
        for cid in ids:
            have = self.owns(cid)
            if have is True:
                out.append(True)
            elif have:
                ok = used.get(cid, 0) < int(have)
                if ok:
                    used[cid] = used.get(cid, 0) + 1
                out.append(ok)
            else:
                out.append(False)
        return out

    def remove(self, module_id):
        self.modules = [m for m in self.modules if m.id != module_id]
        for m in self.modules:
            if m.parent == module_id:
                m.parent = None
        self.resolve_ports()

    def get(self, module_id):
        return next((m for m in self.modules if m.id == module_id), None)

    def find(self, mtype):
        return [m for m in self.modules if m.type == mtype]

    def has(self, mtype):
        return any(m.type == mtype for m in self.modules)

    def count(self, mtype):
        return sum(1 for m in self.modules if m.type == mtype)

    def types(self):
        return [m.type for m in self.modules]

    def set_component(self, module_id, slot, cid, index=None):
        m = self.get(module_id)
        if m is None or slot not in m.slots:
            raise KeyError("no slot %r on %r" % (slot, module_id))
        idx = range(len(m.slots[slot])) if index is None else [index]
        for i in idx:
            m.slots[slot][i] = cid
            m.owned[slot][i] = False
        for i in idx:
            m.owned[slot][i] = self._flags([cid])[0]

    def set_param(self, module_id, name, value):
        m = self.get(module_id)
        if m is None:
            raise KeyError(module_id)
        m.params[name] = value
        # re-size slots whose qty is this param, keeping the chosen ids
        for slot, sdef in (m.spec.get("slots") or {}).items():
            if sdef.get("qty") == name and slot in m.slots:
                qty = _slot_qty(sdef, m.params)
                have = m.slots[slot]
                if len(have) > qty:
                    m.slots[slot], m.owned[slot] = have[:qty], m.owned[slot][:qty]
                elif len(have) < qty:
                    if self.picker is not None:
                        fresh = list(self.picker(m.type, slot, sdef, qty, m.params))
                    else:
                        fresh = default_picker(m.type, slot, sdef, qty, m.params)
                    add = fresh[len(have):qty]
                    m.slots[slot] = have + add
                    m.owned[slot] = m.owned[slot] + self._flags(add)

    # ── ports ────────────────────────────────────────────────────────────────
    def offered(self):
        out = {}
        for m in self.modules:
            for p in m.spec.get("ports_out") or []:
                out.setdefault(p, m.id)
        return out

    def is_mobile(self):
        """True when a module that provides move.wheels or move.legs is in the graph."""
        return any(set(m.spec.get("provides") or []) & set(MOVE_CAPS) for m in self.modules)

    def resolve_ports(self):
        offered = self.offered()
        mobile = self.is_mobile()
        for m in self.modules:
            ports_in = m.spec.get("ports_in") or []
            if m.port_auto:
                # ports_in is in preference order; off_robot always counts as offered, except that
                # a robot that moves carries its power modules (never tethered to the table)
                onboard = mobile and is_power_module(m)
                pick = next((p for p in ports_in if p in offered and offered[p] != m.id), None) if onboard else None
                pick = pick or next((p for p in ports_in if p == "off_robot" or (p in offered and offered[p] != m.id)), None)
                if pick is None and ports_in:
                    pick = ports_in[0]           # not offered yet: validate reports it
                m.port = pick
            par = self.get(m.parent) if m.parent else None
            if par is not None and par is not m and m.port in (par.spec.get("ports_out") or []):
                continue                         # an explicit parent that offers the port stays
            owner = offered.get(m.port) if m.port and m.port != "off_robot" else None
            m.parent = owner if owner != m.id else None

    # ── reading ──────────────────────────────────────────────────────────────
    def components(self):
        return [(m, slot, cid, owned) for m in self.modules for slot, cid, owned in m.components()]

    def loads(self):
        """[(Module, component id, rail)] for every unit with a supply. A servo takes its module's
        rail when that is logic5 (the servo template's override), as tests/test_modules.py does;
        everything else draws from its component's needs.supply.rail."""
        comps = _comps()
        out = []
        for m, _, cid, _ in self.components():
            c = comps.get(cid, {})
            sup = (c.get("needs") or {}).get("supply")
            if sup:
                rail = m.rail if (m.rail == "logic5" and c.get("kind") == "servo") else sup["rail"]
                out.append((m, cid, rail))
        return out

    def servos(self):
        comps = _comps()
        return [(m, slot, cid) for m, slot, cid, _ in self.components() if comps.get(cid, {}).get("kind") == "servo"]

    # ── checking ─────────────────────────────────────────────────────────────
    def validate(self, rules=None):
        """[Violation] for the module grammar and the graph-level rules (data, no electrics math).

        Grammar: requires, requires_any, excludes, max_per_robot, port (every non-off_robot port is
        offered by some module in the graph), param_range (declared params inside min..max),
        slot_kind (every chosen component's kind is in the slot's kinds), power_on_robot (a graph
        with a move.wheels/move.legs module has no power module on off_robot).
        rules (default components.rules()), by kind: exactly, max_group, attach, port_level,
        rail_forbid (with the template except), rail_source, count_repair, vin_min, signal_volts.
        Kinds that need currents or pins (supply_current, v5_pins, forbid_feed and any unknown
        kind) are feasibility.py's (G1-b) and are skipped here."""
        self.resolve_ports()
        rules = components.rules() if rules is None else rules
        comps = _comps()
        ports = components.ports()
        out = []
        types = self.types()
        offered = self.offered()
        for m in self.modules:
            s = m.spec
            for r in s.get("requires") or []:
                if r not in types:
                    out.append(Violation("requires", m.id, "%s needs %s" % (m.type, r), r))
            if s.get("requires_any") and not set(s["requires_any"]) & set(types):
                out.append(Violation("requires_any", m.id, "%s needs one of %s" % (m.type, ", ".join(s["requires_any"])),
                                     list(s["requires_any"])))
            for x in s.get("excludes") or []:
                if x in types:
                    out.append(Violation("excludes", m.id, "%s can't be with %s" % (m.type, x), x))
            if types.count(m.type) > s.get("max_per_robot", 1) and m is self.find(m.type)[-1]:
                out.append(Violation("max_per_robot", m.id, "at most %d %s" % (s.get("max_per_robot", 1), m.type),
                                     types.count(m.type)))
            if s.get("ports_in") and m.port != "off_robot" and m.port not in offered:
                out.append(Violation("port", m.id, "no module offers %s" % (m.port,), m.port))
            for name, pdef in (s.get("params") or {}).items():
                v = m.params.get(name)
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    if ("min" in pdef and v < pdef["min"]) or ("max" in pdef and v > pdef["max"]):
                        out.append(Violation("param_range", m.id, "%s.%s outside %s..%s" % (
                            m.type, name, pdef.get("min"), pdef.get("max")), v))
            for slot, cid, _ in m.components():
                kinds = ((s.get("slots") or {}).get(slot) or {}).get("kinds") or []
                if cid not in comps or comps[cid].get("kind") not in kinds:
                    out.append(Violation("slot_kind", m.id, "%s.%s takes %s" % (m.type, slot, "/".join(kinds)), cid))

        if self.is_mobile():
            for m in self.modules:
                if is_power_module(m) and m.port == "off_robot":
                    out.append(Violation("power_on_robot", m.id, "a robot that moves carries its own power; "
                                         "nothing on it is tethered to the table", m.port))
        loads = self.loads()
        servos = self.servos()
        for r in rules:
            k, rid, why = r.get("kind"), r.get("id"), r.get("why", "")
            if k == "exactly":
                n = types.count(r["module"])
                if n != r["count"]:
                    out.append(Violation(rid, None, why, "%s x%d" % (r["module"], n)))
            elif k == "max_group":
                n = sum(types.count(x) for x in r["group"])
                if n > r["max"]:
                    out.append(Violation(rid, None, why, [t for t in types if t in r["group"]]))
            elif k == "attach":
                for m in self.find(r["module"]):
                    if m.port != r["port"]:
                        out.append(Violation(rid, m.id, why, m.port))
            elif k == "port_level":
                for ref in r["modules"]:
                    mtype, _, slot = ref.partition(".")
                    for m in self.find(mtype):
                        if slot and slot not in m.slots:
                            continue
                        lvl = (ports.get(m.port) or {}).get("level") if m.port else None
                        if lvl is not None and lvl > r["max_level"]:
                            out.append(Violation(rid, m.id, why, "%s at level %s" % (ref, lvl)))
            elif k == "rail_forbid":
                on = [(m, cid) for m, cid, rail in loads
                      if rail == r["rail"] and comps.get(cid, {}).get("kind") in r["loads"]]
                ex = r.get("except") or {}
                allowed = bool(on) and (self.source == ex.get("source")
                                        and all(comps[c]["kind"] == ex.get("kind") for _, c in on)
                                        and len(on) <= ex.get("max", 0)
                                        and all((comps[c].get("mech") or {}).get("stall_a", [0, 0])[1] <= ex.get("max_stall_a", 0)
                                                for _, c in on))
                if on and not allowed:
                    for m, cid in on:
                        out.append(Violation(rid, m.id, why, "%s on %s" % (cid, r["rail"])))
            elif k == "rail_source":
                if any(rail in r["rails"] for _, _, rail in loads) and r["module"] not in types:
                    out.append(Violation(rid, None, why, "needs %s" % r["module"]))
            elif k == "count_repair":
                if r.get("count") == "servo" and len(servos) > r["above"] and r["add"] not in types:
                    out.append(Violation(rid, None, why, "%d servos" % len(servos)))
            elif k == "vin_min":
                for m in self.find("power_jim"):
                    for _, cid, _ in m.components():
                        c = comps.get(cid, {})
                        v = (c.get("power") or {}).get("v")
                        if c.get("kind") == "lipo" and isinstance(v, list) and v and v[0] < r["min_v"]:
                            out.append(Violation(rid, m.id, why, "%s min %s V" % (cid, v[0])))
            elif k == "signal_volts":
                for m, _, cid, _ in self.components():
                    for sg in (comps.get(cid, {}).get("needs") or {}).get("signals", []):
                        if sg.get("cap") == r["cap"] and (sg.get("volts") or 0) > r["max_v"]:
                            out.append(Violation(rid, m.id, why, "%s.%s" % (cid, sg.get("name"))))
        return out

    # ── copying ──────────────────────────────────────────────────────────────
    def copy(self):
        g = Graph(self.source, self.picker, self.owns)
        for k in ("archetype", "custom", "owned_only", "behavior", "explain", "realism", "_next"):
            setattr(g, k, getattr(self, k))
        for k in ("caps", "assumptions", "notes", "repairs", "say", "numbers", "tweak"):
            setattr(g, k, copy.deepcopy(getattr(self, k)))
        if hasattr(self.picker, "rebind"):
            self.picker.rebind(g)                # a picker that counts the graph's own parts
        g.modules = [Module(m.id, m.type, m.spec, m.params, m.slots, m.owned, m.port, m.parent, m.rail,
                            m.port_auto, m.why) for m in self.modules]
        for gm in g.modules:
            gm.params = copy.deepcopy(gm.params)
        return g

    def to_dict(self):
        return {"source": self.source, "archetype": self.archetype, "custom": self.custom,
                "caps": list(self.caps), "numbers": copy.deepcopy(self.numbers),
                "assumptions": list(self.assumptions), "notes": list(self.notes),
                "repairs": copy.deepcopy(self.repairs), "owned_only": self.owned_only,
                "behavior": self.behavior, "explain": self.explain, "realism": self.realism,
                "say": list(self.say), "tweak": copy.deepcopy(self.tweak), "modules": [m.to_dict() for m in self.modules]}

    def __repr__(self):
        return "Graph(%s %s %s)" % (self.source, self.archetype, [m.type for m in self.modules])

"""Capabilities -> module graph (writeup/PLAN_general.md G1.2, G1.3). Deterministic, no LLM.

    route(parsed, caps) -> "refuse" | "template" | "compose" | "unclear"
    refusal(caps) -> dict or None                 regex refusal first, then numeric refusals
    numeric_refusal(caps) -> dict or None         payload / speed / too_big decided from numbers alone
    build_graph(caps, inv=None, tweak=None) -> modgraph.Graph      archetype match or custom assembly
    add_core(graph, inv=None) -> graph            core_unoq + power_jim, always, at the front
    pick_component(slot, inv, owned_only=False) -> component id or None
    owned_parts(inv) -> {component id: count}
    missing(graph) -> [(component id, count)]     units nobody owns (owned-only mode)
    owned_only_refusal(graph) -> dict or None     missing_parts refusal for "with only my parts"
    examples(n=3) -> [demo goal]                  wave 1 archetype demo goals, for "unclear" help
    compose(goal, inv=None, tweak=None, parsed=None) -> Composition(route, caps, graph, refusal)

Refusal dicts: {"code", "reason", "closest", "rule", "numbers", "match"}. compose() replaces closest
with closest_build(): a whole request that itself plans without a refusal. rule names what failed:
"refusals.<code>" for a regex refusal, "numeric_refusals.<code>" for a number.

route() adds "refuse" to the plan's three routes so one call answers everything; G1-c may
check refusal() itself first and treat "refuse" as unreachable. Template routing: parse_goal
gives a known type AND every requested capability is one the type's template archetypes provide
(components.json archetypes with "template", the capabilities of their modules and components)
AND the goal states none of COMPOSE_NUMBERS (payload, reach, size, speed: the templates ignore them).

inv may be a list of part names, a build_plans.Inventory (its .listed names and .connected kinds),
a {component id: count} dict, or None.

Python 3.9 syntax, stdlib only.
"""

import collections
import math
import re

import capabilities
import components
import modgraph

Composition = collections.namedtuple("Composition", "route caps graph refusal")

# parse_goal type -> the template designs build_plans.CANDIDATES would try for it (preferred ones;
# the imu type's LEGO fallback is left out so "a car that reads its heading" composes)
TYPE_TEMPLATES = {
    "motor": ("design_lego", "design_dc"),
    "drive": ("design_lego", "design_dc"),
    "turn": ("design_lego", "design_dc"),
    "car": ("design_lego", "design_dc"),
    "servo": ("design_servo",),
    "wave": ("design_servo",),
    "imu": ("design_imu",),
}

# numbers the template designs ignore: a goal that states one composes, so feasibility checks it
# ("a rover that weighs 2 kilograms", "a car that goes 0.3 m/s"); plate sizes the templates handle
COMPOSE_NUMBERS = ("payload_g", "reach_mm", "size_mm", "speed_mps")

# Words build_plans.parse_goal itself understands (its keyword regexes, Dec 9). A capability-less
# goal routes to a template only when every word it has left is one of these or filler; anything
# else ("a robot dog", "a robot that cooks dinner") is not a car request.
TEMPLATE_WORDS = frozenset("""
right left back backs backward backwards reverse counter clockwise counterclockwise counter-clockwise
s sec secs second seconds deg degree degrees yaw tilt heading imu gyro pitch roll compass orientation
accelerometer level servo servos point points pointer wave waves waving sweep sweeps aim arm arms
motor motors car rover vehicle drive drives driving turn turns turning rotate rotates pivot spin spins
spinning forward forwards go goes move moves chassis wheels run runs start power robot robots
""".split())

_VAR = re.compile(r"\{(\w+)\}")


def _data():
    return components.load()


def _comps():
    return _data()["components"]


def _fill(text, **kw):
    return _VAR.sub(lambda m: str(kw[m.group(1)]) if m.group(1) in kw else m.group(0), text)


def _fmt(x):
    if isinstance(x, float):
        return ("%.2f" % x).rstrip("0").rstrip(".")
    return str(x)


# ── inventory ───────────────────────────────────────────────────────────────

def _component_of_name(name):
    """A free-text part name -> component id, or None, through components.part_component (the
    G0 kinds_extra parts first, then the v1 kinds; "12V DC adapter" -> None)."""
    return components.part_component(name or "")


def _count(name):
    try:
        import build_plans                      # lazy: build_plans imports this module (G1-c)
        return build_plans._count(name)
    except Exception:                           # pragma: no cover - build_plans always present
        m = re.match(r"\s*(\d+)\s", name or "")
        return int(m.group(1)) if m else 1


def owned_parts(inv):
    """{component id: count} the user has. jim (unoq) is always owned."""
    out = collections.OrderedDict()
    out["unoq"] = 1
    if inv is None:
        return out
    if isinstance(inv, dict):
        for cid, n in inv.items():
            if cid in _comps():
                out[cid] = out.get(cid, 0) + int(n or 0)
        return out
    connected = []
    if hasattr(inv, "listed"):
        # a build_plans.Inventory. Its raw list (inv.raw, if G1-c sets it) counts every line, so
        # "TCRT5000" three times is 3. Without it: .listed (v1 kinds) plus .unknown, which holds
        # the G0 parts v1 doesn't know but drops repeats
        raw = getattr(inv, "raw", None)
        if raw is not None:
            names = [n for n in raw if isinstance(n, str) and n.strip()]
        else:
            names = [n for n, _ in inv.listed] + [n for n in (getattr(inv, "unknown", None) or []) if isinstance(n, str)]
        connected = sorted(getattr(inv, "connected", ()) or ())
    else:
        names = [n for n in inv if isinstance(n, str) and n.strip()]
    for n in names:
        cid = _component_of_name(n)
        if cid:
            out[cid] = out.get(cid, 0) + _count(n)
    for kind in connected:
        cid = components.kind_component(kind)
        if cid:
            out[cid] = max(out.get(cid, 0), 1)
    out["unoq"] = 1
    return out


def _slot_def(slot):
    if isinstance(slot, dict):
        return slot
    mid, _, sname = str(slot).partition(".")
    return (components.module(mid).get("slots") or {})[sname]


def _vin_ok(cid, slot_key):
    """jim's power slot never takes a pack under the vin_min rule (rules kind vin_min)."""
    if slot_key != "power_jim.source":
        return True
    c = _comps().get(cid, {})
    if c.get("kind") != "lipo":
        return True
    v = (c.get("power") or {}).get("v") or [0]
    for r in components.rules():
        if r.get("kind") == "vin_min" and v[0] < r["min_v"]:
            return False
    return True


def _candidates(sdef, owned, slot_key=None, prefer=None, same_kind=False):
    """Owned component ids that fit a slot, best first: the preferred id, then the preferred
    id's kind, then the slot's other kinds in order (same_kind: only the preferred kind)."""
    comps = _comps()
    kinds = list(sdef.get("kinds") or [])
    prefer = prefer or sdef.get("default")
    pkind = comps.get(prefer, {}).get("kind")
    order = [pkind] + [k for k in kinds if k != pkind] if pkind in kinds else kinds
    if slot_key == "power_jim.source":
        same_kind = True          # D1: jim stays on its power bank (an archetype may choose a USB supply)
    if same_kind and pkind:
        order = [pkind]
    owned = dict(owned)
    owned.setdefault(prefer, 0)
    out = []

    def fits(cid):
        return _vin_ok(cid, slot_key) and _pack_ok(cid, slot_key, owned)
    if owned.get(prefer, 0) > 0 and fits(prefer):
        out.append(prefer)
    for k in order:
        for cid, n in owned.items():
            if n > 0 and cid not in out and comps.get(cid, {}).get("kind") == k and fits(cid):
                out.append(cid)
    return out


def _pack_ok(cid, slot_key, owned):
    """A drive's motor pack must suit its motors: the pack's minimum voltage, less the driver's
    drop, stays within the motor's rating, and its maximum within the driver's motor_v. Only for
    the pack slot of a module that has a dc_motor slot ("drive_diff2.pack")."""
    if not slot_key or not slot_key.endswith(".pack"):
        return True
    mid = slot_key.split(".")[0]
    try:
        slots = components.module(mid).get("slots") or {}
    except KeyError:
        return True
    comps = _comps()
    msdef = next((s for s in slots.values() if "dc_motor" in (s.get("kinds") or [])), None)
    if msdef is None:
        return True
    pv = (comps.get(cid, {}).get("power") or {}).get("v")
    if not pv:
        return True
    motor = (_candidates(msdef, owned) or [msdef["default"]])[0]
    dsdef = next((s for s in slots.values() if "motor_driver" in (s.get("kinds") or [])), None)
    driver = ((_candidates(dsdef, owned) or [dsdef["default"]])[0]) if dsdef else None
    dc = comps.get(driver, {}) if driver else {}
    drop = (dc.get("needs") or {}).get("drop_v", 0.0) or 0.0
    rating = ((comps.get(motor, {}).get("needs") or {}).get("supply") or {}).get("v") or comps.get(motor, {}).get("rating_v")
    if rating and pv[0] - drop > rating[1] + 1e-9:
        return False
    dv = (dc.get("power") or {}).get("motor_v")
    if dv and pv[1] > dv[1] + 1e-9:
        return False
    return True


def pick_component(slot, inv, owned_only=False):
    """The component for one unit of a slot: an owned part that fits (the slot default first, then
    its kind, then the slot's other kinds), else the slot default. slot: a slot dict from a module,
    or "module.slot". inv: as owned_parts(). owned_only with nothing owned -> None."""
    sdef = _slot_def(slot)
    key = slot if isinstance(slot, str) else None
    cands = _candidates(sdef, owned_parts(inv), key)
    if cands:
        return cands[0]
    return None if owned_only else sdef.get("default")


class Picker(object):
    """Graph picker that prefers owned parts and counts units already used in the graph.

    choices: {"module.slot": component id or [ids]} archetype choices; they replace the slot
    default as the preferred part, and only an owned part of the same kind beats them."""

    def __init__(self, owned, owned_only=False, choices=None):
        self.owned = owned
        self.owned_only = owned_only
        self.choices = dict(choices or {})
        self.graph = None

    def bind(self, graph):
        self.graph = graph
        graph.picker = self
        graph.owns = self.owns
        return self

    def rebind(self, graph):
        return Picker(self.owned, self.owned_only, self.choices).bind(graph)

    def owns(self, cid):
        """units of cid the user has (modgraph flags at most that many units owned)"""
        return int(self.owned.get(cid, 0))

    def _left(self):
        left = dict(self.owned)
        if self.graph is not None:
            for _, _, cid, owned in self.graph.components():
                if owned and cid in left:
                    left[cid] -= 1
        return left

    def __call__(self, mtype, slot, sdef, qty, params):
        key = "%s.%s" % (mtype, slot)
        choice = self.choices.get(key)
        base = modgraph.default_picker(mtype, slot, sdef, qty, params)
        if isinstance(choice, (list, tuple)):
            base = [choice[i] if i < len(choice) else choice[-1] for i in range(qty)]
        elif choice:
            base = [choice] * qty
        left = self._left()
        out = []
        for i in range(qty):
            prefer = base[i]
            cands = [c for c in _candidates(sdef, left, key, prefer, same_kind=bool(choice)) if left.get(c, 0) > 0]
            pick = cands[0] if cands else prefer
            if pick in left and left[pick] > 0:
                left[pick] -= 1
            out.append(pick)
        return out


# ── refusals ────────────────────────────────────────────────────────────────

def _physics():
    return _data().get("defaults", {}).get("physics", {})


def _plate_pitch():
    # the chassis plates sit on the LEGO Technic 8 mm grid ("16 x 12 holes (128 x 96 mm)")
    return float(_comps().get("lego_technic", {}).get("pitch", 8.0))


def _numeric(code, numbers, **kw):
    r = components.numeric_refusal(code) or {}
    vals = dict(numbers)
    vals.update(kw)
    shown = {k: _fmt(v) for k, v in vals.items()}
    return {"code": code, "reason": _fill(r.get("reason", code), **shown), "closest": _fill(r.get("closest", ""), **shown),
            "rule": "numeric_refusals." + code, "numbers": vals, "match": None}


def max_robot_mm():
    """The longest robot side a request may name: the largest plate_policy.*.max_request_mm; until
    that key exists, the largest plate side plus a TT wheel diameter of overhang at each end."""
    pol = components.plate_policy()
    lims = [p["max_request_mm"] for p in pol.values() if p.get("max_request_mm")]
    if lims:
        return float(max(lims))
    biggest = max(max(p["max"]) for p in pol.values())
    wheel = _comps()[components.module("drive_diff2")["slots"]["wheel"]["default"]]["d"]
    return biggest * _plate_pitch() + 2 * wheel


def tt_top_speed():
    """m/s of the default drive on its default wheels at the top of the motor's no-load rpm."""
    slots = components.module("drive_diff2")["slots"]
    motor = _comps()[slots["motor"]["default"]]
    wheel = _comps()[slots["wheel"]["default"]]
    rpm = max((motor.get("mech") or {}).get("rpm_noload") or [0])
    return round(rpm / 60.0 * math.pi * wheel["d"] / 1000.0, 2)


def numeric_refusal(caps):
    """A refusal decided from the goal's numbers alone, or None. Finer checks (servo torque at the
    real reach, drive torque, currents) belong to feasibility.py (G1-b).

    payload: arm/grab with payload_g above defaults.physics.payload_max_g (the shoulder torque is
             reported as payload x reach x servo_sf against the strongest servo's lower bound)
    speed:   move.wheels with speed_mps above the TT drive's top speed
    too_big: size_mm above the whole robot's limit (max_robot_mm())"""
    nums = caps.numbers or {}
    ids = set(caps.ids)
    phys = _physics()
    if ({"arm", "grab"} & ids) and nums.get("payload_g") is not None:
        limit = phys.get("payload_max_g")
        if limit is not None and nums["payload_g"] > limit:
            arm = components.module("arm_ndof")
            pr = arm.get("params", {})
            reach = nums.get("reach_mm") or (pr["n"]["def"] - 1) * pr["link_mm"]["def"]
            need = nums["payload_g"] / 1000.0 * reach / 10.0 * phys.get("servo_sf", 2.0)
            servos = [c for c in _comps().values() if c.get("kind") == "servo" and (c.get("mech") or {}).get("torque_kgcm")]
            best = max(servos, key=lambda c: c["mech"]["torque_kgcm"][0])
            return _numeric("payload", {"payload_g": nums["payload_g"], "reach_mm": reach, "limit_g": limit},
                            joint="shoulder", need=round(need, 1),
                            have="%s kg·cm (%s)" % (_fmt(best["mech"]["torque_kgcm"][0]), best["label"]))
    if "move.wheels" in ids and nums.get("speed_mps") is not None:
        top = tt_top_speed()
        if nums["speed_mps"] > top:
            return _numeric("speed", {"speed_mps": nums["speed_mps"]}, have=top, need=nums["speed_mps"])
    if nums.get("size_mm") is not None:
        pol = components.plate_policy()
        biggest = max((p["max"] for p in pol.values()), key=lambda p: p[0] * p[1])
        limit = max_robot_mm()
        if nums["size_mm"] > limit:
            return _numeric("too_big", {"size_mm": nums["size_mm"], "limit_mm": limit}, nx=biggest[0], ny=biggest[1],
                            need=int(round(nums["size_mm"])), have=int(round(limit)))
    return None


def refusal(caps):
    """Regex refusal (components.json refusals, first match wins), else numeric_refusal(caps)."""
    if isinstance(caps, str):
        caps = capabilities.extract(caps)
    if caps.refusal:
        r = caps.refusal
        return {"code": r["code"], "reason": r["reason"], "closest": r["closest"], "rule": "refusals." + r["code"],
                "numbers": dict(caps.numbers or {}), "match": r.get("match")}
    return numeric_refusal(caps)


# ── routing ─────────────────────────────────────────────────────────────────

def _module_caps(mids, choices=None):
    """Capabilities a list of library modules gives: their provides plus their default
    (or chosen) components' provides."""
    comps = _comps()
    out = set()
    for mid in mids:
        m = components.module(mid)
        out.update(m.get("provides") or [])
        for sname, s in (m.get("slots") or {}).items():
            pick = (choices or {}).get("%s.%s" % (mid, sname), s.get("default"))
            for cid in (pick if isinstance(pick, list) else [pick]) + list(s.get("per_joint") or []):
                out.update((comps.get(cid) or {}).get("provides") or [])
    return out


def template_caps(ptype):
    """Capabilities the template designs for a parse_goal type can deliver."""
    out = set()
    designs = TYPE_TEMPLATES.get(ptype, ())
    for a in components.archetypes().values():
        if a.get("template") in designs:
            out.update(a.get("caps") or [])
            out.update(_module_caps(a["modules"], a.get("slots")))
    return out


def counted_qty(caps):
    """CapSet.qty entries that change a build: modules allowed more than once (max_per_robot) or
    with a count param (line_array n), asked for 2 or more. "two wheels" changes nothing."""
    out = {}
    for mid, n in (caps.qty or {}).items():
        spec = components.module(mid)
        countable = spec.get("max_per_robot", 1) > 1 or any(isinstance(s.get("qty"), str) for s in (spec.get("slots") or {}).values())
        if countable and n >= 2:
            out[mid] = n
    return out


def route(parsed, caps):
    """"refuse" | "template" | "compose" | "unclear". parsed: build_plans.parse_goal dict (or its type)."""
    if refusal(caps):
        return "refuse"
    ptype = parsed.get("type") if isinstance(parsed, dict) else parsed
    ptype = ptype or "unknown"
    checked = [k for k in COMPOSE_NUMBERS if (caps.numbers or {}).get(k) is not None]
    known = ptype != "unknown" and ptype in TYPE_TEMPLATES
    # parse_goal maps any "robot" to a car; a request whose words aren't template words ("a robot
    # dog", "cooks dinner") isn't a car request, so it composes (when it has capabilities) or is unclear
    plain = all(w in TEMPLATE_WORDS for w in caps.unmatched)
    if known and not (set(caps.ids) - template_caps(ptype)) and not checked and not counted_qty(caps) and (caps.ids or plain):
        return "template"
    if caps.ids:
        return "compose"
    return "unclear"


# ── graph building ──────────────────────────────────────────────────────────

def _cap_order():
    return list(components.capabilities().keys())


def _graph_caps(g):
    comps = _comps()
    out = set()
    for m in g.modules:
        out.update(m.spec.get("provides") or [])
        for _, cid, _ in m.components():
            out.update((comps.get(cid) or {}).get("provides") or [])
    return out


def _new_graph(owned, owned_only, choices=None):
    g = modgraph.Graph("composer")
    Picker(owned, owned_only, choices).bind(g)
    g.owned_only = owned_only
    return g


def _from_archetype(aid, owned, owned_only, extra_modules=()):
    a = components.archetypes()[aid]
    g = _new_graph(owned, owned_only, a.get("slots"))
    params = a.get("params") or {}
    inst = a.get("instances") or {}
    for mid in list(a["modules"]) + [m for m in extra_modules if m not in a["modules"]]:
        mp = {k.split(".", 1)[1]: v for k, v in params.items() if k.startswith(mid + ".")}
        for _ in range(inst.get(mid, 1)):
            g.add(mid, why=_why(mid), **mp)
    # rail_overrides are the templates' exception (one SG90 on jim's 5 V, rule no_servo_on_5vsys
    # except.source == "template"); a composed graph never takes them, so _complete adds servo power
    if g.source == "template":
        for mid, rail in (a.get("rail_overrides") or {}).items():
            for m in g.find(mid):
                m.rail = rail
    g.archetype = aid
    g.behavior = a.get("behavior")
    g.explain = a.get("explain")
    g.realism = a.get("realism", "high")
    g.say = list(a.get("say") or [])
    g.assumptions = list(a.get("assumptions") or [])
    return g


def _why(mid):
    m = components.module(mid)
    if m.get("always"):
        return {"core_unoq": "jim runs the robot and the language model"}.get(mid, "jim needs it")
    prov = m.get("provides") or []
    caps = components.capabilities()
    if prov:
        return ", ".join(caps[p]["label"] for p in prov if p in caps)
    return ""


def _owned_score(g):
    return sum(1 for _, _, _, owned in g.components() if owned)


def _rank_archetypes(caps, owned, owned_only):
    """[(covered, extra, -owned, order, aid, graph)] best first, for archetypes covering >= 1 cap."""
    want = set(caps.ids)
    out = []
    for order, (aid, a) in enumerate(components.archetypes().items()):
        opt = [m for m in a.get("optional") or [] if _module_caps([m]) & want]
        g = _from_archetype(aid, owned, owned_only, opt)
        gives = _graph_caps(g) | set(a.get("caps") or [])
        covered = want & gives
        if not covered:
            continue
        extra = set(a.get("caps") or []) - want
        out.append((-len(covered), len(extra), -_owned_score(g), order, aid, g))
    out.sort(key=lambda x: x[:4])
    return out


def _locomotion_group():
    for r in components.rules():
        if r.get("kind") == "max_group" and "drive_diff2" in r.get("group", []):
            return set(r["group"])
    return set()


def _group_conflict(g, mid):
    """True when adding mid would break a max_group rule."""
    types = g.types()
    for r in components.rules():
        if r.get("kind") == "max_group" and mid in r["group"]:
            if sum(types.count(x) for x in r["group"]) + 1 > r["max"]:
                return True
    return False


def _excluded(g, mid):
    spec = components.module(mid)
    types = set(g.types())
    if set(spec.get("excludes") or []) & types:
        return True
    return any(mid in (m.spec.get("excludes") or []) for m in g.modules)


def _provider(g, cap):
    """The library module to add for a capability: owned parts first, then data order; never one
    that breaks a max_group rule or an excludes."""
    cands = components.capabilities()[cap]["modules"]
    best = None
    for order, mid in enumerate(cands):
        if _group_conflict(g, mid) or _excluded(g, mid):
            continue
        trial = g.copy()
        trial.add(mid)
        score = (-(_owned_score(trial) - _owned_score(g)), order)
        if best is None or score < best[0]:
            best = (score, mid)
    return best[1] if best else None


def _chassis_for(g, options):
    """Pick among chassis-like options: the car plate only for a wheeled robot."""
    wheeled = "move.wheels" in _graph_caps(g)
    for mid in options:
        spec = components.module(mid)
        if _excluded(g, mid):
            continue
        if spec.get("plate") == "car" and not wheeled:
            continue
        return mid
    return next((mid for mid in options if not _excluded(g, mid)), None)


def _swap_plate(g, new):
    """A module needs the car plate but the graph has the base plate (or the reverse): remove the
    other plate so `new` can go in (its ports re-resolve). Only plates swap; True when done."""
    if not components.module(new).get("plate"):
        return False
    blockers = [m for m in g.modules if new in (m.spec.get("excludes") or [])
                or m.type in (components.module(new).get("excludes") or [])]
    if not blockers or not all(m.spec.get("plate") for m in blockers):
        return False
    for m in blockers:
        g.remove(m.id)
        g.notes.append("swapped the %s for the %s" % (m.label, components.module(new)["label"]))
    return True


def _prefer_owned_alternatives(g):
    """Swap a module for one that gives the same capabilities with more owned parts (owned LEGO
    motors -> drive_lego instead of drive_diff2). Modules only the old one required leave with it
    (the TT drive's caster)."""
    mods = components.modules()
    for m in list(g.modules):
        prov = set(m.spec.get("provides") or [])
        if not prov or g.get(m.id) is None:
            continue
        for alt, spec in mods.items():
            if alt == m.type or set(spec.get("provides") or []) != prov:
                continue
            trial = g.copy()
            trial.remove(m.id)
            if _excluded(trial, alt) or _group_conflict(trial, alt):
                continue
            trial.add(alt, why=m.why)
            for r in m.spec.get("requires") or []:
                still = any(r in (x.spec.get("requires") or []) or r in (x.spec.get("requires_any") or [])
                            for x in trial.modules)
                if not still and not components.module(r).get("plate"):
                    for x in trial.find(r):
                        trial.remove(x.id)
            _complete(trial)
            if _owned_score(trial) > _owned_score(g) and len(trial.validate()) <= len(g.validate()):
                g.modules, g._next = trial.modules, trial._next
                g.notes.append("used the %s (you have the parts) instead of the %s" % (spec["label"], m.label))
                break
    g.resolve_ports()
    return g


def _complete(g):
    """Add what the grammar demands: requires, requires_any, a module offering every port that
    isn't offered, and the servo/pump supply (rules kind rail_source). Up to 20 rounds."""
    for _ in range(20):
        changed = False
        types = g.types()
        for m in list(g.modules):
            for r in m.spec.get("requires") or []:
                if r in types:
                    continue
                if (_excluded(g, r) or _group_conflict(g, r)) and not _swap_plate(g, r):
                    continue
                g.add(r, why="%s needs it" % m.label)
                changed = True
                break
            if changed:
                break
            ra = m.spec.get("requires_any") or []
            if ra and not set(ra) & set(types):
                pick = _chassis_for(g, ra)
                if pick:
                    g.add(pick, why="%s needs it" % m.label)
                    changed = True
                    break
        if changed:
            continue
        offered = g.offered()
        for m in list(g.modules):
            ports_in = m.spec.get("ports_in") or []
            if not ports_in or "off_robot" in ports_in or any(p in offered for p in ports_in):
                continue
            hosts = [mid for mid, s in components.modules().items()
                     if set(s.get("ports_out") or []) & set(ports_in) and not s.get("ports_in")]
            pick = _chassis_for(g, hosts)
            if pick:
                g.add(pick, why="%s sits on it" % m.label)
                changed = True
                break
        if changed:
            continue
        rails = {rail for _, _, rail in g.loads()}
        for r in components.rules():
            if r.get("kind") == "rail_source" and rails & set(r["rails"]) and r["module"] not in g.types():
                g.add(r["module"], why="servos, steppers and pumps get their own supply")
                changed = True
                break
        if not changed:
            return g
    return g


def _drop_negated(g, negated):
    """Remove modules whose every capability was asked away ("no claw" drops the gripper)."""
    if not negated:
        return g
    neg = set(negated)
    for m in list(g.modules):
        prov = set(m.spec.get("provides") or [])
        if prov and prov <= neg:
            g.remove(m.id)
            g.notes.append("left out the %s (asked for no %s)" % (m.label, ", ".join(sorted(prov))))
    # anything that only existed for a removed module stays; repair/feasibility judge it
    return g


def _apply_numbers(g, caps):
    nums = caps.numbers or {}
    g.numbers = dict(nums)
    for m in g.find("line_array"):
        if nums.get("sensors"):
            lim = m.spec["params"]["n"]
            n = max(lim["min"], min(lim["max"], int(nums["sensors"])))
            if n != nums["sensors"]:
                g.assumptions.append("%d line sensors (asked for %d)" % (n, nums["sensors"]))
            g.set_param(m.id, "n", n)
    for m in g.find("arm_ndof"):
        if nums.get("joints"):
            lim = m.spec["params"]["n"]
            n = max(lim["min"], min(lim["max"], int(nums["joints"])))
            g.set_param(m.id, "n", n)
            if n != nums["joints"]:
                g.assumptions.append("%d arm joints (asked for %d; %d to %d fit)" % (n, nums["joints"], lim["min"], lim["max"]))
        if nums.get("payload_g") is not None:
            lim = m.spec["params"]["payload_g"]
            g.set_param(m.id, "payload_g", max(lim["min"], min(lim["max"], nums["payload_g"])))
            g.assumptions = [a for a in g.assumptions if not a.startswith("payload up to")]
            src = "" if nums.get("payload_from") == "number" else " (a typical weight, not measured)"
            g.assumptions.append("payload about %s g%s" % (_fmt(nums["payload_g"]), src))
        if nums.get("reach_mm") is not None:
            g.set_param(m.id, "reach_mm", nums["reach_mm"])
            g.assumptions = [a for a in g.assumptions if not a.startswith("reach about")]
            g.assumptions.append("reach about %s cm" % _fmt(nums["reach_mm"] / 10.0))
    if nums.get("legs") and "move.legs" in caps.ids and g.has("leg_2dof") and nums["legs"] != 4:
        g.assumptions.append("four legs (asked for %d)" % nums["legs"])
    if nums.get("plate"):
        for m in g.modules:
            if m.spec.get("plate") in ("car", "base"):
                pol = components.plate_policy()[m.spec["plate"]]
                nx, ny = nums["plate"]
                fit = [max(pol["min"][0], min(pol["max"][0], nx)), max(pol["min"][1], min(pol["max"][1], ny))]
                m.params["plate"] = fit
                if fit != [nx, ny]:
                    g.assumptions.append("a %d x %d plate (%s)" % (fit[0], fit[1], pol.get("why", "")))
    return g


def _apply_quantities(g, caps):
    """CapSet.qty {module id: n}: more instances of a module that allows them (max_per_robot), or
    the count param of one that has it (line_array n); others are noted, not changed."""
    for mid, n in sorted((caps.qty or {}).items()):
        spec = components.module(mid)
        have = g.find(mid)
        if not have:
            continue
        if spec.get("max_per_robot", 1) > 1:
            want = min(n, spec["max_per_robot"])
            for _ in range(want - len(have)):
                g.add(mid, why=have[0].why)
            if n > want:
                g.assumptions.append("%d %s (asked for %d; at most %d)" % (want, spec["label"], n, spec["max_per_robot"]))
        else:
            qslot = next((s for s in (spec.get("slots") or {}).values() if isinstance(s.get("qty"), str)), None)
            if qslot:
                pname = qslot["qty"]
                lim = (spec.get("params") or {}).get(pname, {})
                v = max(lim.get("min", n), min(lim.get("max", n), n))
                g.set_param(have[0].id, pname, v)
                if v != n:
                    g.assumptions.append("%d x %s (asked for %d)" % (v, spec["label"], n))
    return g


def _mobile(g):
    caps = components.capabilities()
    movers = set(caps.get("move.wheels", {}).get("modules", [])) | set(caps.get("move.legs", {}).get("modules", []))
    return any(m.type in movers for m in g.modules)


def _portable_power(g):
    """A robot that moves carries its power: jim on a power bank (or a pack the vin_min rule allows),
    servos and pumps on a BEC plus a pack, riding on the robot. Never a bench or wall supply."""
    if not _mobile(g):
        return g
    comps = _comps()
    owned = g.picker.owned if hasattr(g.picker, "owned") else {}
    for m in g.find("power_jim"):
        cid = m.component("source")
        if comps.get(cid, {}).get("kind") == "usb_supply":
            cands = _candidates(m.spec["slots"]["source"], owned, "power_jim.source", "power_bank_5v3a")
            g.set_component(m.id, "source", cands[0] if cands else components.load()["defaults"].get("power", "power_bank_5v3a"))
            g.assumptions = [a for a in g.assumptions if "wall supply" not in a]
            g.notes.append("jim rides on a power bank: the robot moves")
    for m in list(g.find("servo_power")):
        cid = m.component("supply")
        if comps.get(cid, {}).get("kind") == "bec":
            continue
        need_a = (comps.get(cid, {}).get("out") or {}).get("i_max", 0)
        becs = sorted((c for c, v in comps.items() if v.get("kind") == "bec"), key=lambda c: comps[c]["out"]["i_max"])
        mine = [c for c in becs if owned.get(c, 0) > 0 and comps[c]["out"]["i_max"] >= need_a]
        fit = [c for c in becs if comps[c]["out"]["i_max"] >= need_a] or becs[-1:]
        bec = (mine or fit)[0]
        dflt = components.load()["defaults"].get("servo_power", {})
        psdef = m.spec["slots"].get("pack") or {}
        packs = _candidates(psdef, owned, "servo_power.pack", dflt.get("walker_pack") or psdef.get("default"))
        pack = packs[0] if packs else (dflt.get("walker_pack") or psdef.get("default"))
        offered = g.offered()
        port = next((p for p in m.spec.get("ports_in") or [] if p != "off_robot" and p in offered), None)
        g.remove(m.id)
        g.add("servo_power", port=port, slots={"supply": bec, "pack": pack},
              why="a BEC and its own pack ride on the robot: servos and pumps get their own supply")
        g.notes.append("servo power is a %s on a %s because the robot moves" % (comps[bec]["label"], comps[pack]["label"]))
    return g


def build_graph(caps, inv=None, tweak=None):
    """A module graph for the requested capabilities.

    1. Archetype fast match: the archetype covering every requested capability with the fewest
       extra capabilities, then the most owned parts, then data order.
    2. Otherwise custom: start from the archetype covering the most capabilities (same tie-breaks),
       add a provider module per missing capability (locomotion first), then complete the grammar.
    Then drop negated modules, apply numbers (sensors, payload, reach, plate), and add_core.
    caps: a CapSet or a goal string. The graph carries caps.ids, numbers, assumptions and notes;
    graph.custom is True for a custom assembly; graph.tweak holds tweak (printed-part sizes, unused here)."""
    if isinstance(caps, str):
        caps = capabilities.extract(caps)
    owned = owned_parts(inv)
    oo = bool(caps.owned_only)
    ranked = _rank_archetypes(caps, owned, oo)
    want = set(caps.ids)
    full = [r for r in ranked if -r[0] == len(want)]
    if full:
        g = full[0][5]
        g.custom = False
    else:
        g = ranked[0][5] if ranked else _new_graph(owned, oo)
        g.custom = True
        if not ranked:
            g.archetype = None
        loco = _locomotion_group()
        order = _cap_order()
        todo = [c for c in order if c in want]
        todo.sort(key=lambda c: (0 if set(components.capabilities()[c]["modules"]) & loco else 1, order.index(c)))
        before = _graph_caps(g)
        for cap in todo:
            if cap in _graph_caps(g):
                continue
            mid = _provider(g, cap)
            if mid is None:
                g.notes.append("can't add %s here: %s" % (components.capabilities()[cap]["label"], "a robot moves one way"))
                continue
            g.add(mid, why=_why(mid))
            _complete(g)
        if g.archetype:
            g.notes.append("started from the %s and added %s" % (
                components.archetypes()[g.archetype]["label"],
                ", ".join(components.capabilities()[c]["label"] for c in todo if c not in before)))
        g.realism = g.realism or "high"
        if any(m.spec.get("realism") == "med" for m in g.modules):
            g.realism = "med"
    _drop_negated(g, caps.negated)
    _complete(g)
    _prefer_owned_alternatives(g)
    add_core(g, inv)
    _apply_numbers(g, caps)
    _apply_quantities(g, caps)
    _complete(g)
    _portable_power(g)
    g.caps = [c for c in _cap_order() if c in want]
    g.owned_only = oo
    g.tweak = dict(tweak) if isinstance(tweak, dict) else (tweak or {})
    g.resolve_ports()
    return g


def add_core(graph, inv=None):
    """jim (core_unoq) and its power (power_jim), exactly once each, first in the module list."""
    if graph.picker is None:
        Picker(owned_parts(inv), graph.owned_only).bind(graph)
    for mid in ("power_jim", "core_unoq"):
        if not graph.has(mid):
            m = graph.add(mid, why=_why(mid) or "jim's own power, separate from motors and servos")
            graph.modules.remove(m)
            graph.modules.insert(0, m)
    # order: core, power, then the rest as they were
    core = graph.find("core_unoq")[:1]
    power = graph.find("power_jim")[:1]
    graph.modules = core + power + [m for m in graph.modules if m not in core + power]
    for m in power:
        if not m.why:
            m.why = "jim's own power, separate from motors and servos"
    graph.resolve_ports()
    return graph


# ── owned-only ──────────────────────────────────────────────────────────────

def missing(graph):
    """[(component id, count)] units in the graph the user doesn't own, in graph order."""
    out = collections.OrderedDict()
    for _, _, cid, owned in graph.components():
        if not owned and cid != "unoq":
            out[cid] = out.get(cid, 0) + 1
    return list(out.items())


def owned_only_refusal(graph):
    """missing_parts refusal when the graph is owned-only and needs a part the user lacks."""
    if not graph.owned_only:
        return None
    gone = missing(graph)
    if not gone:
        return None
    comps = _comps()
    text = ", ".join(("%d x %s" % (n, comps[c]["label"])) if n > 1 else comps[c]["label"] for c, n in gone)
    r = _numeric("missing_parts", {}, missing=text)
    r["numbers"] = {"missing": [c for c, _ in gone]}
    r["suggest"] = [comps[c]["label"] for c, _ in gone]
    return r


# ── closest builds ──────────────────────────────────────────────────────────
# A refusal's "closest" is what the phone sends back as "help me build <closest>": it must be a
# whole build request (not "the same robot with ...") and that request must plan without a refusal.

CLOSEST_PREFIX = "help me build "
_GOAL_CAP = 80                                   # the grammar's goal cap (planner.py)
_VERIFIED = {}
_VERIFYING = []


def sendable(text):
    """True when a closest text can be sent as a request: a whole build, no placeholder, short enough."""
    t = (text or "").strip()
    return bool(t) and not t.lower().startswith("the same") and "{" not in t \
        and len(CLOSEST_PREFIX + t) <= _GOAL_CAP


def closest_ok(text):
    """True when "help me build <text>" plans as a design (no refusal, not unclear). Memoised; runs
    the whole make_plan (composer, feasibility, repair, layout) once per text, empty inventory."""
    if text in _VERIFIED:
        return _VERIFIED[text]
    if _VERIFYING:                              # a closest checked inside another check: trust it
        return sendable(text)
    import build_plans                          # lazy: build_plans imports this module (G1-c)
    _VERIFYING.append(text)
    try:
        plan = build_plans.make_plan(CLOSEST_PREFIX + text, [], {})
        ok = not plan.get("refusal") and plan.get("route") != "unclear"
    except Exception:                           # a crash is not a closest build
        ok = False
    finally:
        _VERIFYING.pop()
    _VERIFIED[text] = ok
    return ok


def closest_candidates(goal, code=None, caps=None, graph=None, given=None):
    """Sendable closest requests, best first: the data's own closest, the goal without "only my
    parts" (missing_parts), the demo goals of archetypes sharing the most capabilities with the
    request, then every wave 1 demo goal and the robot car."""
    out = []

    def add(t):
        t = (t or "").strip()
        if sendable(t) and t not in out:
            out.append(t)
    add(given)
    low = (goal or "").lower()
    if code == "missing_parts":
        pat = components.load().get("defaults", {}).get("owned_only_re")
        if pat:
            rest = re.sub(r"\s+", " ", components._re(pat).sub(" ", low)).strip(" ,.")
            rest = re.sub(r"^(i\s+(already\s+)?(have|own)\s+)?(build|make|help me build)\s+(me\s+)?", "", rest)
            add(rest)
    want = set(getattr(caps, "ids", None) or []) | set(getattr(graph, "caps", None) or [])
    arch = components.archetypes()
    ranked = sorted(arch.items(), key=lambda kv: (-len(want & set(kv[1].get("caps") or [])),
                                                    len(set(kv[1].get("caps") or []) - want),
                                                    0 if kv[1].get("wave") == 1 else 1))
    for aid, a in ranked:
        if want & set(a.get("caps") or []):
            add(a.get("demo_goal"))
    for a in arch.values():
        if a.get("wave") == 1:
            add(a.get("demo_goal"))
    add("a robot car")
    return out


def closest_build(goal, code=None, caps=None, graph=None, given=None):
    """The first closest_candidates() entry that plans without a refusal; "a robot car" at worst."""
    cands = closest_candidates(goal, code, caps, graph, given)
    for t in cands:
        if closest_ok(t):
            return t
    return cands[-1] if cands else "a robot car"


def with_closest(goal, ref, caps=None, graph=None):
    """ref (a refusal dict) with its closest replaced by closest_build(); None stays None."""
    if not ref:
        return ref
    out = dict(ref)
    out["closest"] = closest_build(goal, ref.get("code"), caps, graph, ref.get("closest"))
    return out


def examples(n=3):
    """Demo goals of wave 1 archetypes, in data order (for the "unclear" help text)."""
    return [a["demo_goal"] for a in components.archetypes().values() if a.get("wave") == 1 and a.get("demo_goal")][:n]


def compose(goal, inv=None, tweak=None, parsed=None, parts=None):
    """Composition(route, caps, graph, refusal) for a goal. graph is None unless route is
    "compose"; refusal is set when route is "refuse" (regex, numeric or missing_parts).
    parts: the raw inventory list; when given it is what counts owned units (repeats count)."""
    caps = capabilities.extract(goal)
    if parts is not None:
        inv = [n for n in parts if isinstance(n, str)]
    if parsed is None:
        import build_plans                      # lazy: build_plans imports this module (G1-c)
        parsed = build_plans.parse_goal(goal)
    r = route(parsed, caps)
    if r == "refuse":
        return Composition("refuse", caps, None, with_closest(goal, refusal(caps), caps))
    if r != "compose":
        return Composition(r, caps, None, None)
    g = build_graph(caps, inv, tweak)
    ref = owned_only_refusal(g)
    if ref:
        return Composition("refuse", caps, g, with_closest(goal, ref, caps, g))
    return Composition("compose", caps, g, None)

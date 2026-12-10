"""jim's component data: part sizes, printed-part limits and part-name kinds.

The numbers live in components.json next to this file, a generated copy of
remote/site/data/components.json (tools/sync_components.py writes it; only
unoq_app/ reaches the board). Standard library only, Python 3.9 syntax.
remote/site/parts.js is the JS twin (kindOf, componentFor, planComponents, unverifiedFor).

    load()               the whole file as a dict (read once, then cached; don't edit it)
    component(cid)       a copy of one component's dict; KeyError for an unknown id
    kinds()              [(kind, label, regex)], first match wins (build_plans.KINDS)
    kind_component(k)    the default component id for a kind, or None
    component_for(text)  a part name's component: its kind, then the first matching
                         model in "models" ("L298N driver" -> "l298n"), else the default
                         unless the name states a voltage outside its power.v ("9V battery")
    stated_volts(text)   volts a part name states ("12V", "3S" -> 11.1, "18650" -> 3.7), or None
    part_limits()        {part: {param: limit}} (build_plans.PART_LIMITS)
    layout(key)          a copy of layouts[key] ({"plate": [nx, ny], ...}), or None
    match_kind(text)     the kind for a free-text part name, or None (the v1 kinds build_plans uses)
    match_part(text)     the composer's kind: kinds_extra (G0 parts) first, then kinds
    part_component(text) a part name's component through match_part
    plan_components(plan) the component ids a plan uses (jim, its have/need lines, its printed parts)
    unverified(ids)      [(id, label, measure list)] for parts the student hasn't measured

Schema 2, the module library (writeup/PLAN_general.md stage G0). Every getter returns a copy;
regexes are compiled once and run on the lowercased goal:
    module(mid)          one module's dict; KeyError for an unknown id
    modules()            {module id: module}
    archetypes()         {archetype id: archetype}
    capabilities()       {id: {label, re (compiled), modules, implies, numbers}}: modules are the
                         modules whose provides lists it; numbers the extractors that apply
    refusals()           [(code, compiled re, reason, closest)], checked in order, first match wins
    refuse(goal)         the first refusal hit as {code, reason, closest, match}, or None
    object_grams(goal)   the mass of the first named object ("a can of soda" -> 370), or None
    numeric_refusal(code) {reason, closest} templates for G1's computed refusals, or None
    pin_table()          components.unoq.pins
    pin_prefs()          allocation order per pin capability
    rails()              jim's rails (usb_c, v5_sys_spare, v3_3, board_load_a)
    rules()              the grammar rules list
    step_text(key, **kw) a step sentence with {n}/{label}/{pin}/... filled in (unknown ones stay)
    ports(), drivers(), rail_types(), plate_policy(), printed_planned(), numbers()
"""

import copy
import json
import os
import re

_HERE = os.path.dirname(os.path.abspath(__file__))
_CACHE = {}


def load(path=None):
    path = path or os.path.join(_HERE, "components.json")
    if path not in _CACHE:
        with open(path, encoding="utf8") as f:
            _CACHE[path] = json.load(f)
    return _CACHE[path]


def component(cid):
    comps = load()["components"]
    if cid not in comps:
        raise KeyError("unknown component %r" % (cid,))
    return copy.deepcopy(comps[cid])


def kinds():
    return [(k, label, pattern) for k, label, pattern, _ in load()["kinds"]]


def kind_component(kind):
    return next((cid for k, _, _, cid in load()["kinds"] if k == kind), None)


def part_limits():
    # a deep copy, so a caller can't change the cached data
    return {name: copy.deepcopy(p["limits"]) for name, p in load()["printed"].items()}


def layout(key):
    lay = load().get("layouts", {}).get(key)
    return copy.deepcopy(lay) if lay is not None else None


def match_kind(text):
    low = (text or "").lower()
    for kind, _, pattern in kinds():
        if re.search(pattern, low):
            return kind
    return None


def match_part(text):
    """the composer's kind for a part name: kinds_extra (the G0 parts) first, then kinds; None if neither.
    build_plans keeps match_kind, so v1 plans never see the G0 kinds."""
    low = (text or "").lower()
    for kind, _, pattern, _ in load().get("kinds_extra", []):
        if _re(pattern).search(low):
            return kind
    return match_kind(text)


def part_component(text):
    """component_for, but through match_part: "PCA9685 board" -> "pca9685", "relay module" -> "relay_1ch_3v3" """
    kind = match_part(text)
    if kind is None:
        return None
    low = text.lower()
    for cid, pattern in load().get("models", {}).get(kind, {}).items():
        if re.search(pattern, low):
            return cid
    row = next((r for r in load().get("kinds_extra", []) if r[0] == kind), None)
    if row is None:
        return component_for(text)
    # a supply that states another voltage ("12V DC adapter") isn't the 5 V default
    out = (load()["components"].get(row[3]) or {}).get("out")
    volts = stated_volts(text)
    if out and volts is not None and not (out["v"] - 0.5 <= volts <= out["v"] + 1.0):
        return None
    return row[3]


_VOLTS = re.compile(r"(\d+(?:\.\d+)?)\s*v(?:olts?)?\b")
_CELLS = re.compile(r"\b([1-6])\s*s\b")
_CELL18650 = re.compile(r"(?:\b([1-6])\s*x\s*)?18650")


def stated_volts(text):
    """The voltage a part name states: "12V battery" -> 12, "3S LiPo" -> 11.1, "18650 cell" -> 3.7; else None."""
    low = (text or "").lower()
    m = _VOLTS.search(low)
    if m:
        return float(m.group(1))
    m = _CELLS.search(low)
    if m:
        return round(3.7 * int(m.group(1)), 1)
    m = _CELL18650.search(low)
    if m:
        return round(3.7 * int(m.group(1) or 1), 1)
    return None


def component_for(text):
    kind = match_kind(text)
    if kind is None:
        return None
    low = text.lower()
    for cid, pattern in load().get("models", {}).get(kind, {}).items():
        if re.search(pattern, low):
            return cid
    cid = kind_component(kind)
    # the kind's default only when the name doesn't state a voltage outside its range
    # ("9V battery" is no 4 x AA holder, "18650 cell" is no 2S LiPo)
    rng = ((load()["components"].get(cid) or {}).get("power") or {}).get("v")
    volts = stated_volts(text)
    if rng and volts is not None and not (rng[0] <= volts <= rng[1]):
        return None
    return cid


def plan_components(plan):
    """Component ids in the order parts.js planComponents gives them."""
    data = load()
    ids = []

    def add(cid):
        if cid and cid in data["components"] and cid not in ids:
            ids.append(cid)

    for cid, c in data["components"].items():
        if c.get("always"):
            add(cid)
    plan = plan if isinstance(plan, dict) else {}
    for line in list(plan.get("have") or []) + list(plan.get("need") or []):
        if isinstance(line, str):
            add(component_for(line))
    for s in plan.get("stl") or []:
        p = data["printed"].get(s.get("name")) if isinstance(s, dict) else None
        for cid in (p or {}).get("for", []):
            # servos come from the part's params, motors from have/need: a plate or mount
            # that fits several doesn't mean the plan uses them all
            if (data["components"].get(cid) or {}).get("kind") not in _FROM_PLAN_KINDS:
                add(cid)
        params = s.get("params") if isinstance(s, dict) and isinstance(s.get("params"), dict) else {}
        for key in ("servo", "horn"):
            add(params.get(key))
    return ids


# component kinds plan_components takes only from the plan itself, never from a printed part's "for"
_FROM_PLAN_KINDS = ("servo", "dc_motor", "lego_motor", "lego_double")


def unverified(ids):
    """[(id, label, measure)] for each id (in order, once) whose numbers aren't measured yet."""
    out, seen = [], set()
    comps = load()["components"]
    for cid in ids:
        if cid in seen or cid not in comps:
            continue
        seen.add(cid)
        c = comps[cid]
        if not c.get("verified"):
            out.append((cid, c["label"], list(c.get("measure", []))))
    return out


# ── schema 2: the module library ─────────────────────────────────────────────

def _section(name):
    return copy.deepcopy(load().get(name, {}))


def module(mid):
    mods = load().get("modules", {})
    if mid not in mods:
        raise KeyError("unknown module %r" % (mid,))
    return copy.deepcopy(mods[mid])


_MODS = {}


def modules():
    """{module id: module}; a fresh copy of a cached parse (cheap to call per plan)"""
    data = load()
    if _MODS.get("src") is not data:
        _MODS.clear()
        _MODS.update(src=data, mods=data.get("modules", {}))
    return copy.deepcopy(_MODS["mods"])


def archetypes():
    return _section("archetypes")


def ports():
    return _section("ports")


def drivers():
    return _section("drivers")


def rail_types():
    return _section("rail_types")


def plate_policy():
    return _section("plate_policy")


def printed_planned():
    return _section("printed_planned")


def numbers():
    return _section("numbers")


def rules():
    return copy.deepcopy(load().get("rules", []))


_COMPILED = {}


def _re(pattern):
    if pattern not in _COMPILED:
        _COMPILED[pattern] = re.compile(pattern)
    return _COMPILED[pattern]


_CAPS = {}


def capabilities():
    """modules: the modules whose "provides" lists the capability, in modules order (the one source)"""
    data = load()
    if _CAPS.get("src") is not data:
        nums = data.get("numbers", {})
        mods = data.get("modules", {})
        built = {}
        for cid, c in data.get("capabilities", {}).items():
            built[cid] = {"label": c["label"], "re": _re(c["re"]),
                          "modules": [m for m, md in mods.items() if cid in md.get("provides", [])],
                          "implies": list(c.get("implies", [])),
                          "numbers": {k: nums[k] for k in c.get("numbers", [])}}     # KeyError: unknown numbers id
        _CAPS.clear()
        _CAPS.update(src=data, caps=built)
    return {cid: dict(c, modules=list(c["modules"]), implies=list(c["implies"]), numbers=copy.deepcopy(c["numbers"]))
            for cid, c in _CAPS["caps"].items()}


def object_grams(goal):
    """the mass of the first named object in a goal ("lift a can of soda" -> 370), or None; estimates"""
    low = (goal or "").lower()
    for pattern, grams in load().get("numbers", {}).get("objects", {}).get("items", []):
        if _re(pattern).search(low):
            return grams
    return None


def refusals():
    return [(r["code"], _re(r["re"]), r["reason"], r["closest"]) for r in load().get("refusals", [])]


def refuse(goal):
    """the first refusal hit; a refusal's optional "reasons" ([regex, reason]) give a more exact reason"""
    low = (goal or "").lower()
    for r in load().get("refusals", []):
        m = _re(r["re"]).search(low)
        if m:
            reason = next((why for pattern, why in r.get("reasons", []) if _re(pattern).search(low)), r["reason"])
            return {"code": r["code"], "reason": reason, "closest": r["closest"], "match": m.group(0)}
    return None


def numeric_refusal(code):
    r = load().get("numeric_refusals", {}).get(code)
    return copy.deepcopy(r) if r is not None else None


def pin_table():
    return copy.deepcopy(load()["components"]["unoq"].get("pins", {}))


def pin_prefs():
    return copy.deepcopy(load()["components"]["unoq"].get("pin_prefs", {}))


def rails():
    return copy.deepcopy(load()["components"]["unoq"].get("rails", {}))


_VAR = re.compile(r"\{(\w+)\}")


def step_text(key, **kw):
    """step_text[key] with {name} filled from kw; a placeholder without a value stays as written"""
    text = load().get("step_text", {})[key]
    return _VAR.sub(lambda m: str(kw[m.group(1)]) if m.group(1) in kw else m.group(0), text)

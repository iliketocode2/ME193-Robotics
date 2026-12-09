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
    match_kind(text)     the kind for a free-text part name, or None
    plan_components(plan) the component ids a plan uses (jim, its have/need lines, its printed parts)
    unverified(ids)      [(id, label, measure list)] for parts the student hasn't measured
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

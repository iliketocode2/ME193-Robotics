"""Goal text -> capabilities and numbers (writeup/PLAN_general.md G1.2, G1.3). Keyword rules only.

    extract(goal) -> CapSet
    numbers(goal) -> dict

Every regex and number unit comes from components.json ("capabilities", "numbers", "refusals",
"defaults.owned_only_re") through components.py; this file holds only the matching logic.
Regexes run on the lowercased goal, as in tests/goal_cases.json.

CapSet fields
    goal        the lowercased, stripped goal
    ids         [capability id] the goal asks for, in components.json order: explicit matches plus
                everything they imply (transitively), minus negated ones
    explicit    [capability id] whose regex matched (data order), negated ones included
    matched     {capability id: first matched text}, same as goal_cases.json py.caps
    implied     [capability id] added only through "implies" (also numbers.<key>.implies:
                "an arm with 5 joints" -> arm)
    negated     [capability id] every match of which follows a negation ("no claw", "doesn't avoid
                walls"), unless numbers.negation.keep says the negated words still mean it
                ("doesn't crash into stuff" still sees obstacles)
    numbers     numbers(goal)
    unmatched   [word] words no capability regex covered, minus filler words
    refusal     components.refuse(goal): {code, reason, closest, match} or None
    owned_only  True when the goal says "with only my parts" (defaults.owned_only_re)
    qty         {module id: n} from numbers.quantity ("two ultrasonic sensors" -> sense_ultrasonic: 2)

Data keys read: numbers.negation {re (group 1 = scope), keep (optional {cap: regex})},
numbers.quantity {re, words, nouns -> module id}, numbers.joints, numbers.objects.verbs (optional
carry-verb regex). Interim fallbacks in this file cover keep, verbs and joints.implies.

Python 3.9 syntax, stdlib only.
"""

import collections
import re

import components

CapSet = collections.namedtuple("CapSet", "goal ids explicit matched implied negated numbers unmatched refusal owned_only qty")
# Interim fallbacks, used only while components.json lacks the data owner's patterns. Each is
# read from data first (see _negation, _carry_re and numbers()); delete a
# fallback once its data key exists.
_FALLBACK_NEG = r"\b(?:no|without|not|never|doesn'?t|does\s+not|don'?t|do\s+not|won'?t|will\s+not|can'?t|cannot)\s+(?:a\s+|an\s+|the\s+|any\s+)?$"
# a negated match that still means the capability ("doesn't crash into stuff" = avoid obstacles)
_FALLBACK_NEG_KEEP = {"sense.distance": r"\b(bump|crash|collid\w*|hits?|run\s+into|runs\s+into|fall\s+off)\b"}
_FALLBACK_CARRY = (r"\b(carr(?:y|ies|ying)|lift(?:s|ing)?|pick(?:s|ing)?(?:\s+(?:it|them))?\s*up|pick(?:s|ing)?|"
                   r"hold(?:s|ing)?|grab(?:s|bing)?|grip(?:s|ping)?|move(?:s)?|fetch(?:es|ing)?|bring(?:s)?|"
                   r"deliver(?:s|ing)?|raise(?:s)?|load(?:s|ed)?\s+with)\b")
_FALLBACK_JOINTS = {"re": r"\b(\d+|two|three|four|five|six)[\s-]*(?:joints?|dof|axis|axes|degrees?\s+of\s+freedom)\b",
                    "words": {"two": 2, "three": 3, "four": 4, "five": 5, "six": 6}, "implies": ["arm"]}
_WORD = re.compile(r"[a-z][a-z'\-]*")
# filler words left out of CapSet.unmatched (grammar, not robot vocabulary)
_FILLER = frozenset("""a an the and or but of to for in on at by with from into onto my me i you it its it's
that which who what when where how can could would should will do does did is are be was were been
build make makes made design create assemble want need please let's lets jim robot robots thing
something some this these those there here just like also too very so then than up down
around all any every one two three four five six seven eight nine ten has have had get gets
no not without only x""".split())


def _norm(goal):
    return (goal or "").lower().strip()


def owned_only(goal):
    """True when the goal says to use only the user's own parts ("with only my parts")."""
    pat = components.load().get("defaults", {}).get("owned_only_re")
    return bool(pat and components._re(pat).search(_norm(goal)))


def _num(text):
    return float(text)


# number words for counts, under the data's own "words" (which win)
_NUMBER_WORDS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8,
                 "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "a": 1, "an": 1, "single": 1, "pair": 2}


def _count_of(m, spec):
    """The count in a match: the first group that is set (a pattern may have alternatives, as
    numbers.joints does: group 1 or group 2), as digits or a number word; None if none reads."""
    words = dict(_NUMBER_WORDS)
    words.update(spec.get("words") or {})
    for tok in m.groups():
        if tok is None:
            continue
        tok = tok.strip()
        if tok.isdigit():
            return int(tok)
        if tok in words:
            return words[tok]
    return None


def _nums_data():
    return components.load().get("numbers", {})


def _negation():
    """(regex, scoped, {cap: keep regex}). Data: numbers.negation {re, scope_words}, whose group 1 is
    the negated scope; a capability whose every match sits inside a scope is negated. Fallback: the
    capability's match must follow the negation word directly. keep: numbers.negation.keep, else
    the interim fallback ("doesn't crash into stuff" still means avoiding obstacles)."""
    neg = _nums_data().get("negation") or {}
    keep = {k: components._re(v) for k, v in (neg.get("keep") or _FALLBACK_NEG_KEEP).items()}
    if neg.get("re"):
        return components._re(neg["re"]), True, keep
    return components._re(_FALLBACK_NEG), False, keep


def _negated_by(low, cid, hits):
    rx, scoped, keep = _negation()
    k = keep.get(cid)
    if scoped:
        scopes = [m.span(1) for m in rx.finditer(low)]
        for h in hits:
            inside = [(a, b) for a, b in scopes if a <= h.start() and h.end() <= b]
            if not inside or (k and any(k.search(low[a:b]) for a, b in inside)):
                return False          # a free match, or a negated collision ("doesn't hit walls")
        return True
    for h in hits:
        m = rx.search(low[:h.start()])
        if not m or (k and k.search(low[m.start():h.end()])):
            return False
    return True


def _carry_re():
    """numbers.objects.verbs (a regex of carry/lift verbs) in data, else the fallback."""
    return components._re((_nums_data().get("objects") or {}).get("verbs") or _FALLBACK_CARRY)


def carried_object_grams(low):
    """Grams of the first named object that a carry/lift verb acts on, or None. The object must
    follow the verb within the same clause (no "to", "at", "for" between): "lifts a can of soda" ->
    370, "pets my cat" and "delivers snacks to my dog" -> None."""
    verbs = list(_carry_re().finditer(low))
    if not verbs:
        return None
    for pattern, grams in (_nums_data().get("objects") or {}).get("items", []):
        for m in components._re(pattern).finditer(low):
            for v in verbs:
                if v.end() <= m.start():
                    between = low[v.end():m.start()]
                    if not re.search(r"\b(to|at|for|from|with|and|then|while|when|that)\b", between) and len(between.split()) <= 6:
                        return grams
    return None


def numbers(goal):
    """{key: value} for every "numbers" extractor in components.json that hits the goal.

    payload_g, reach_mm, size_mm, speed_mps: value x the unit's scale (float).
    legs, sensors: int (digits or the number words in data).
    plate: [nx, ny] (ints).
    joints: int ("an arm with 5 joints", "a 3 dof arm"); servos: int ("six servos").
    object_g: grams of the first named object a carry/lift verb acts on ("lifts a can of soda" ->
    370; "pets my cat" -> nothing), an estimate.
    payload_g falls back to object_g when no mass number is said ("a number in the goal beats a
    named object"); payload_from then says "number" or "object"."""
    low = _norm(goal)
    out = {}
    specs = components.numbers()
    specs.setdefault("joints", _FALLBACK_JOINTS)
    for key, spec in specs.items():
        if key in ("objects", "negation", "quantity") or not isinstance(spec, dict) or "re" not in spec:
            continue
        m = components._re(spec["re"]).search(low)
        if not m:
            continue
        if spec.get("pair"):
            out[key] = [int(m.group(1)), int(m.group(2))]
        elif "words" in spec:
            val = _count_of(m, spec)
            if val is not None:
                out[key] = val
        elif "scale" in spec:
            unit = re.sub(r"\s+", " ", m.group(2))
            scale = spec["scale"].get(unit)
            if scale is not None:
                out[key] = round(_num(m.group(1)) * scale, 4)
    grams = carried_object_grams(low)
    if grams is not None:
        out["object_g"] = grams
    if "payload_g" in out:
        out["payload_from"] = "number"
    elif grams is not None:
        out["payload_g"] = grams
        out["payload_from"] = "object"
    return out


def extract(goal):
    """CapSet for a goal. Deterministic; no model call."""
    low = _norm(goal)
    caps = components.capabilities()
    explicit, matched, negated, spans = [], {}, [], []
    for cid, c in caps.items():
        hits = list(c["re"].finditer(low))
        if not hits:
            continue
        explicit.append(cid)
        matched[cid] = hits[0].group(0)
        spans += [h.span() for h in hits]
        if _negated_by(low, cid, hits):
            negated.append(cid)
    nums = numbers(low)
    # numbers that imply a capability ("an arm with 5 joints" -> arm): numbers.<key>.implies
    by_number = []
    for key, spec in list(components.numbers().items()) + [("joints", _FALLBACK_JOINTS)]:
        if key in nums and isinstance(spec, dict):
            for imp in spec.get("implies") or []:
                if imp in caps and imp not in explicit and imp not in negated and imp not in by_number:
                    by_number.append(imp)
    # implies, transitively, in data order (explicit and matched stay the regex hits only)
    asked = [c for c in explicit if c not in negated] + by_number
    have = set(asked)
    todo = list(asked)
    while todo:
        cid = todo.pop(0)
        for imp in caps.get(cid, {}).get("implies", []):
            if imp not in have and imp not in negated:
                have.add(imp)
                todo.append(imp)
    ids = [c for c in caps if c in have]
    implied = [c for c in ids if c not in explicit]
    unmatched = []
    for w in _WORD.finditer(low):
        if any(a <= w.start() < b for a, b in spans):
            continue
        word = w.group(0).strip("'-")
        if word and word not in _FILLER and word not in unmatched:
            unmatched.append(word)
    return CapSet(goal=low, ids=ids, explicit=explicit, matched=matched, implied=implied, negated=negated,
                  numbers=nums, unmatched=unmatched, refusal=components.refuse(low),
                  owned_only=owned_only(low), qty=_quantities(low))


def _quantities(low):
    """{module id: n} from numbers.quantity: a count before a part noun ("two ultrasonic sensors"
    -> {"sense_ultrasonic": 2}, "six servos" -> {"servo_joint": 6}). Every match counts; the
    first count per module wins."""
    spec = _nums_data().get("quantity") or {}
    if not spec.get("re"):
        return {}
    out = {}
    nouns = spec.get("nouns") or {}
    for m in components._re(spec["re"]).finditer(low):
        groups = [g for g in m.groups() if g is not None]
        noun = next((g for g in groups if g in nouns), None)
        n = _count_of(m, spec)
        mid = nouns.get(noun)
        if n and mid and mid not in out:
            out[mid] = n
    return out

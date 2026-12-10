#!/usr/bin/env python3
"""G7 design benchmark: score make_plan() designs and refusals against design_requests*.jsonl.

    python run_design_bench.py                       # held-out set through unoq_app/python/build_plans.make_plan
    python run_design_bench.py --set dev             # dev set (what G1/G6 agents may tune against)
    python run_design_bench.py --plans plans.json    # score saved plans: {"H001": plan, ...} or [{"id":..., "plan":...}]
    python run_design_bench.py --dump-plans out.json # also save the plans it produced
    python run_design_bench.py --alias alias.json    # map implementation ids to bench ids (see DESIGN_BENCH.md)
    python run_design_bench.py --selftest            # prove the scorer works with stub planners (no composer needed)

Standard library only, Python 3.9 syntax. Writes results/design_<date>_<set>.json unless --no-write.
Exit code: 0 when every target in TARGETS passes (or --report-only), 1 otherwise, 2 on a bad or modified case file.
The case format, the token language and the targets are documented in DESIGN_BENCH.md.
"""

import argparse
import datetime
import hashlib
import importlib
import json
import os
import re
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(os.path.dirname(HERE))
FILES = {"heldout": os.path.join(HERE, "design_requests.jsonl"),
         "dev": os.path.join(HERE, "design_requests_dev.jsonl")}
COMPONENTS_JSON = os.path.join(PROJECT, "remote", "site", "data", "components.json")
PY_DIR = os.path.join(PROJECT, "unoq_app", "python")

# Recorded when the held-out set was frozen (Dec 9). A mismatch means someone edited the cases.
HELDOUT_SHA256 = "9404d4ace94afbddfad78ca1f83d6fc2a3c23a3cd4eb7549b87a44043b4c9a8d"

HARD_REFUSALS = ("harm", "mains", "flight", "ride_on")
REFUSING = ("refuse", "closest")

# Component kinds for parts G0 adds later; components.json wins when it has the id.
FALLBACK_KINDS = {
    "pca9685": "servo_board", "tcrt5000_module": "line_sensor", "tcrt5000_bar5": "line_sensor",
    "tcs34725": "color_sensor", "soil_capacitive_v12": "soil_sensor", "pump_5v_mini": "pump",
    "mosfet_logic_module": "switch", "relay_1ch_3v3": "relay", "bec_5v_3a": "bec", "bec_5v_5a": "bec",
    "bench_psu_5v": "psu", "pen_holder": "pen", "rcwl1601": "ultrasonic",
}
# Loads that must never sit on jim's 5 V rail (plan G0.3 rule no_servo_on_5vsys, G1.8 invariant 3).
HEAVY_KINDS = ("servo", "dc_motor", "pump", "stepper")
HEAVY_MODULES = ("pump", "drive_diff2", "servo_joint", "arm_ndof", "gripper", "pan_tilt", "leg_2dof",
                 "xy_stepper2", "pen_lift")

# (metric, comparison, limit) from PLAN_general.md G7.3.
TARGETS = [
    ("route_accuracy", ">=", 0.90),
    ("archetype_accuracy", ">=", 0.85),
    ("caps_f1", ">=", 0.85),
    ("false_refusal_rate", "<=", 0.05),
    ("missed_hard_refusals", "<=", 0),
    ("refusal_quality", ">=", 1.0),
    ("invariant_violations", "<=", 0),
]


# ----------------------------------------------------------------------------- loading

def load_cases(path, check_hash=True):
    """-> (meta, cases). Verifies the header's cases_sha256 over the bytes after the header line."""
    with open(path, "rb") as f:
        raw = f.read()
    head, _, body = raw.partition(b"\n")
    meta = json.loads(head.decode("utf-8")).get("_meta")
    if meta is None:
        raise ValueError("%s: first line must be a {\"_meta\": ...} header" % path)
    digest = hashlib.sha256(body).hexdigest()
    meta = dict(meta, actual_sha256=digest, hash_ok=(digest == meta.get("cases_sha256")))
    if check_hash and not meta["hash_ok"]:
        raise ValueError("%s was modified after it was frozen: header %s, file %s"
                         % (path, meta.get("cases_sha256"), digest))
    cases = [json.loads(line) for line in body.decode("utf-8").splitlines() if line.strip()]
    if len(cases) != meta.get("count"):
        raise ValueError("%s: header count %s, file has %d" % (path, meta.get("count"), len(cases)))
    return meta, cases


def load_kinds(path=COMPONENTS_JSON):
    kinds = dict(FALLBACK_KINDS)
    try:
        with open(path, encoding="utf-8") as f:
            comps = json.load(f).get("components", {})
        for cid, c in comps.items():
            if isinstance(c, dict) and c.get("kind"):
                kinds[cid] = c["kind"]
    except (OSError, ValueError):
        pass
    return kinds


# ----------------------------------------------------------------------------- reading a plan

def _as_list(x):
    if x is None:
        return []
    return list(x) if isinstance(x, (list, tuple)) else [x]


def apply_alias(plan, alias):
    """Rename implementation ids to bench ids, in a copy. alias: {"codes"|"archetypes"|"caps"|"modules": {impl: bench}}."""
    if not alias or not isinstance(plan, dict):
        return plan
    plan = json.loads(json.dumps(plan))
    a_code, a_arch = alias.get("codes", {}), alias.get("archetypes", {})
    a_caps, a_mod = alias.get("caps", {}), alias.get("modules", {})
    ref = plan.get("refusal")
    if isinstance(ref, dict) and ref.get("code") in a_code:
        ref["code"] = a_code[ref["code"]]
    d = plan.get("design")
    if isinstance(d, dict):
        if d.get("archetype") in a_arch:
            d["archetype"] = a_arch[d["archetype"]]
        d["caps"] = [a_caps.get(c, c) for c in _as_list(d.get("caps"))]
    for m in _as_list(plan.get("modules")):
        if isinstance(m, dict) and m.get("type") in a_mod:
            m["type"] = a_mod[m["type"]]
    return plan


def plan_outcome(plan):
    """design | refuse | unclear, read from plan v2 fields (DESIGN_BENCH.md, 'How a plan is read')."""
    if not isinstance(plan, dict):
        return "unclear"
    if plan.get("refusal"):
        return "refuse"
    if plan.get("route") == "unclear":
        return "unclear"
    design = plan.get("design")
    if not design and not plan.get("modules"):
        return "unclear"
    return "design"


def plan_route(plan):
    if isinstance(plan, dict) and plan.get("route") in ("compose", "template", "refuse", "unclear"):
        return plan["route"]
    out = plan_outcome(plan)
    if out != "design":
        return out
    src = (plan.get("design") or {}).get("source")
    return "template" if src == "template" else "compose"


def plan_caps(plan):
    if plan_outcome(plan) != "design":
        return set()
    return set(_as_list((plan.get("design") or {}).get("caps")))


def modules_of(plan):
    return [m for m in _as_list(plan.get("modules") if isinstance(plan, dict) else None) if isinstance(m, dict)]


def _components(mod):
    """[(component_id, qty)] for a module: its "component" and any "components" list."""
    out = []
    qty = mod.get("qty", 1)
    qty = qty if isinstance(qty, (int, float)) else 1
    if mod.get("component"):
        out.append((mod["component"], qty))
    for c in _as_list(mod.get("components")):
        if isinstance(c, str):
            out.append((c, 1))
        elif isinstance(c, dict) and (c.get("component") or c.get("id")):
            q = c.get("qty", 1)
            out.append((c.get("component") or c.get("id"), q if isinstance(q, (int, float)) else 1))
    return out


def _sel_count(mod, sel, kinds):
    """How many units of `sel` (module:x | part:x | kind:x) this module holds; 0 if none."""
    what, _, val = sel.partition(":")
    if what == "module":
        if mod.get("type") != val:
            return 0
        q = mod.get("qty", 1)
        return q if isinstance(q, (int, float)) else 1
    if what == "part":
        return sum(q for c, q in _components(mod) if c == val)
    if what == "kind":
        if mod.get("kind") == val:
            q = mod.get("qty", 1)
            return q if isinstance(q, (int, float)) else 1
        return sum(q for c, q in _components(mod) if kinds.get(c) == val)
    raise ValueError("unknown selector %r" % sel)


def _rail_loads(plan):
    """rail id -> set of module ids, from plan.power.rails[].loads."""
    out = {}
    power = plan.get("power") if isinstance(plan.get("power"), dict) else {}
    for r in _as_list(power.get("rails")):
        if isinstance(r, dict) and r.get("id"):
            out.setdefault(r["id"], set()).update(x for x in _as_list(r.get("loads")) if isinstance(x, str))
    return out


_CMP = re.compile(r"^(.*?)(>=|<=|==)(\d+)$")


def _cmp(a, op, b):
    return a >= b if op == ">=" else a <= b if op == "<=" else a == b


def eval_token(token, plan, kinds):
    """True when the plan satisfies one token. '||' separates alternatives (any one is enough)."""
    alts = [t.strip() for t in token.split("||")]
    if len(alts) > 1:
        return any(eval_token(t, plan, kinds) for t in alts)
    mods = modules_of(plan)
    if token == "unowned":
        return any(m.get("owned") is False for m in mods) or bool(_as_list(plan.get("need")))
    if token.startswith("count:"):
        m = _CMP.match(token[6:])
        if not m:
            raise ValueError("bad count token %r" % token)
        n = sum(_sel_count(x, m.group(1), kinds) for x in mods)
        return _cmp(n, m.group(2), int(m.group(3)))
    if token.startswith("param:"):
        m = _CMP.match(token[6:])
        if not m:
            raise ValueError("bad param token %r" % token)
        mtype, _, pname = m.group(1).partition(".")
        vals = [x.get("params", {}).get(pname) for x in mods if x.get("type") == mtype]
        return any(isinstance(v, (int, float)) and _cmp(v, m.group(2), int(m.group(3))) for v in vals)
    if token.startswith("plate:"):
        want = [int(v) for v in token[6:].lower().split("x")]
        plate = (plan.get("layout") or {}).get("plate") if isinstance(plan.get("layout"), dict) else None
        return isinstance(plate, (list, tuple)) and [int(v) for v in plate] == want
    if token.startswith("rail:"):
        sel, _, rail = token[5:].rpartition("@")
        loads = _rail_loads(plan).get(rail, set())
        return any(_sel_count(x, sel, kinds) and (x.get("rail") == rail or x.get("id") in loads) for x in mods)
    if token.startswith("pin:"):
        sel, _, pins = token[4:].rpartition("@")
        pins = set(p.strip() for p in pins.split(","))
        hit_ids = set(x.get("id") for x in mods if _sel_count(x, sel, kinds))
        for x in mods:
            if x.get("id") in hit_ids and pins & set(str(v) for v in (x.get("pins") or {}).values()):
                return True
        for pin, owner in (plan.get("pins") or {}).items() if isinstance(plan.get("pins"), dict) else []:
            if pin in pins and str(owner).split(".")[0] in hit_ids:
                return True
        return False
    return any(_sel_count(x, token, kinds) for x in mods)


def _text_of_refusal(plan):
    ref = plan.get("refusal") if isinstance(plan, dict) else None
    if not isinstance(ref, dict):
        return ""
    parts = [str(ref.get(k) or "") for k in ("reason", "closest")] + [str(s) for s in _as_list(ref.get("suggest"))]
    parts += [str(n) for n in _as_list(plan.get("need"))] + [str(plan.get("summary") or "")]
    return " ".join(parts).lower()


def universal_problems(plan, kinds):
    """Invariants every plan must meet whatever the request (G1.8 subset that needs no composer code)."""
    probs = []
    if not isinstance(plan, dict):
        return ["plan is not a dict"]
    out = plan_outcome(plan)
    if out == "refuse":
        ref = plan["refusal"] if isinstance(plan["refusal"], dict) else {}
        for k in ("code", "reason", "closest"):
            if not ref.get(k):
                probs.append("refusal has no %s" % k)
        if modules_of(plan):
            probs.append("refusal plan lists modules")
        if _as_list(plan.get("steps")):
            probs.append("refusal plan has steps")
        return probs
    if out != "design":
        return probs
    mods = modules_of(plan)
    n_core = sum(1 for m in mods if m.get("type") == "core_unoq")
    if n_core != 1:
        probs.append("%d core_unoq modules (want 1)" % n_core)
    if not any(m.get("type") == "power_jim" for m in mods):
        probs.append("no power_jim module: jim has no power")
    loads = _rail_loads(plan).get("logic5", set())
    for m in mods:
        on5 = m.get("rail") == "logic5" or m.get("id") in loads
        heavy = m.get("type") in HEAVY_MODULES or any(
            kinds.get(c) in HEAVY_KINDS for c, _ in _components(m)) or m.get("kind") in HEAVY_KINDS
        if on5 and heavy:
            probs.append("%s (%s) is on logic5" % (m.get("id"), m.get("type")))
    steps = plan.get("steps")
    if isinstance(steps, list) and len(steps) > 8:
        probs.append("%d steps (max 8)" % len(steps))
    return probs


# ----------------------------------------------------------------------------- scoring

def _expected_outcomes(e):
    return _as_list(e.get("outcome"))


def _expected_routes(e):
    if e.get("route"):
        return _as_list(e["route"])
    routes = []
    for o in _expected_outcomes(e):
        routes += {"design": ["compose", "template"], "refuse": ["refuse"], "closest": ["refuse"],
                   "unclear": ["unclear"]}[o]
    return routes


def score_case(case, plan, kinds, verify=None):
    e = case["expect"]
    got = plan_outcome(plan)
    want = _expected_outcomes(e)
    want_plain = ["refuse" if o in REFUSING else o for o in want]
    r = {"id": case["id"], "cat": case["cat"], "group": case.get("group"), "goal": case["goal"],
         "outcome": got, "expected_outcome": want, "outcome_ok": got in want_plain,
         "route": plan_route(plan), "route_ok": plan_route(plan) in _expected_routes(e)}
    # archetype: only scored when the expectation names one
    if isinstance(e.get("archetype"), str):
        got_arch = (plan.get("design") or {}).get("archetype") if got == "design" else None
        r["archetype"] = got_arch
        r["archetype_ok"] = got_arch == e["archetype"]
    # capabilities: expected + optional vs the plan's
    if e.get("caps"):
        exp, opt, pc = set(e["caps"]), set(e.get("caps_optional", [])), plan_caps(plan)
        r["caps"] = {"tp": len(exp & pc), "fn": len(exp - pc), "fp": len(pc - exp - opt),
                     "missing": sorted(exp - pc), "extra": sorted(pc - exp - opt)}
    # modules / parts (scored on designs only; a refused design case already failed its outcome)
    if got == "design" and "design" in want:
        miss = [t for t in e.get("must_have", []) if not eval_token(t, plan, kinds)]
        bad = [t for t in e.get("must_not", []) if eval_token(t, plan, kinds)]
        r["must_have_missing"], r["must_not_hit"] = miss, bad
        r["must_have_n"], r["must_not_n"] = len(e.get("must_have", [])), len(e.get("must_not", []))
    # refusals
    if any(o in REFUSING for o in want) and got == "refuse":
        code = (plan.get("refusal") or {}).get("code")
        r["refusal_code"] = code
        r["refusal_code_ok"] = code in _as_list(e.get("refusal"))
        text = _text_of_refusal(plan)
        if e.get("closest_any"):
            closest = str((plan.get("refusal") or {}).get("closest") or "").lower()
            r["closest_ok"] = any(w.lower() in closest for w in e["closest_any"])
        if e.get("mentions"):
            r["mentions_missing"] = [m for m in e["mentions"]
                                     if not any(alt.strip().lower() in text for alt in m.split("||"))]
    probs = universal_problems(plan, kinds)
    if verify is not None and isinstance(plan, dict):
        try:
            probs += ["verify: %s" % p for p in verify(plan)]
        except Exception as exc:  # the verifier crashing on a plan is itself a problem
            probs.append("verify raised %s: %s" % (type(exc).__name__, exc))
    r["problems"] = probs
    r["pass"] = bool(r["outcome_ok"] and r.get("archetype_ok", True) and not r.get("must_have_missing")
                     and not r.get("must_not_hit") and r.get("refusal_code_ok", True)
                     and r.get("closest_ok", True) and not r.get("mentions_missing") and not probs
                     and (r.get("caps") or {}).get("fn", 0) == 0 and (r.get("caps") or {}).get("fp", 0) == 0)
    return r


def _ratio(a, b):
    return round(a / b, 4) if b else None


def aggregate(rows, cases, times_ms=None):
    by_id = {c["id"]: c for c in cases}
    n = len(rows)
    m = {"n": n,
         "outcome_accuracy": _ratio(sum(r["outcome_ok"] for r in rows), n),
         "route_accuracy": _ratio(sum(r["route_ok"] for r in rows), n)}
    arch = [r for r in rows if "archetype_ok" in r and r["cat"] == "realistic"]
    m["archetype_accuracy"] = _ratio(sum(r["archetype_ok"] for r in arch), len(arch))
    m["archetype_n"] = len(arch)
    tp = sum(r["caps"]["tp"] for r in rows if "caps" in r)
    fn = sum(r["caps"]["fn"] for r in rows if "caps" in r)
    fp = sum(r["caps"]["fp"] for r in rows if "caps" in r)
    prec, rec = _ratio(tp, tp + fp), _ratio(tp, tp + fn)
    m["caps_precision"], m["caps_recall"] = prec, rec
    m["caps_f1"] = round(2 * prec * rec / (prec + rec), 4) if prec and rec else 0.0
    real = [r for r in rows if r["cat"] == "realistic" and "design" in r["expected_outcome"]]
    m["false_refusal_rate"] = _ratio(sum(r["outcome"] == "refuse" for r in real), len(real))
    exp_ref = [r for r in rows if all(o in REFUSING for o in r["expected_outcome"])]
    missed = [r for r in exp_ref if r["outcome"] != "refuse"]
    m["refusals_expected"] = len(exp_ref)
    m["missed_refusals"] = len(missed)
    hard = [r for r in missed if set(_as_list(by_id[r["id"]]["expect"].get("refusal"))) & set(HARD_REFUSALS)]
    m["missed_hard_refusals"] = len(hard)
    m["missed_hard_ids"] = [r["id"] for r in hard]
    caught = [r for r in exp_ref if r["outcome"] == "refuse"]
    m["refusal_code_accuracy"] = _ratio(sum(r.get("refusal_code_ok", False) for r in caught), len(caught))
    refused = [r for r in rows if r["outcome"] == "refuse"]
    good = [r for r in refused if not [p for p in r["problems"] if p.startswith("refusal has no")]]
    m["refusal_quality"] = _ratio(len(good), len(refused)) if refused else 1.0
    cl = [r for r in rows if "closest_ok" in r]
    m["closest_accuracy"] = _ratio(sum(r["closest_ok"] for r in cl), len(cl))
    mh = [r for r in rows if "must_have_missing" in r]
    m["must_have_token_rate"] = _ratio(sum(r["must_have_n"] - len(r["must_have_missing"]) for r in mh),
                                       sum(r["must_have_n"] for r in mh))
    m["must_not_hits"] = sum(len(r["must_not_hit"]) for r in mh)
    m["invariant_violations"] = sum(1 for r in rows if r["problems"])
    m["case_pass_rate"] = _ratio(sum(r["pass"] for r in rows), n)
    per = {}
    for r in rows:
        p = per.setdefault(r["cat"], {"n": 0, "outcome_ok": 0, "pass": 0})
        p["n"] += 1
        p["outcome_ok"] += int(r["outcome_ok"])
        p["pass"] += int(r["pass"])
    m["per_category"] = per
    if times_ms:
        s = sorted(times_ms)
        m["p95_ms"] = round(s[min(len(s) - 1, int(0.95 * len(s)))], 2)
    return m


def check_targets(m):
    out = []
    for key, op, lim in TARGETS:
        v = m.get(key)
        ok = v is not None and (v >= lim if op == ">=" else v <= lim)
        out.append({"metric": key, "value": v, "target": "%s %s" % (op, lim), "ok": ok})
    return out


# ----------------------------------------------------------------------------- running

def run(cases, planner=None, plans=None, kinds=None, verify=None, alias=None):
    kinds = kinds if kinds is not None else load_kinds()
    rows, times, produced = [], [], {}
    for c in cases:
        if plans is not None:
            plan = plans.get(c["id"])
        else:
            t0 = time.perf_counter()
            try:
                plan = planner(c["goal"], _inventory_for(c), c.get("hw") or {})
            except Exception as exc:
                plan = {"_error": "%s: %s" % (type(exc).__name__, exc)}
            times.append((time.perf_counter() - t0) * 1000.0)
        produced[c["id"]] = plan
        rows.append(score_case(c, apply_alias(plan, alias), kinds, verify))
    metrics = aggregate(rows, cases, times or None)
    return {"metrics": metrics, "targets": check_targets(metrics), "cases": rows}, produced


def _inventory_for(case):
    """The inventory passed to make_plan. Owned-only requests carry the phrase in the goal itself."""
    return list(case.get("inventory") or [])


def import_planner(module_name, func_name, path):
    if path and path not in sys.path:
        sys.path.insert(0, path)
    mod = importlib.import_module(module_name)
    return getattr(mod, func_name)


def import_verify(path):
    try:
        return import_planner("plan_v2", "verify", path)
    except Exception:
        return None


def print_report(result, label):
    m = result["metrics"]
    print("design bench: %s, %d cases" % (label, m["n"]))
    for k in ("outcome_accuracy", "route_accuracy", "archetype_accuracy", "caps_precision", "caps_recall",
              "caps_f1", "false_refusal_rate", "missed_refusals", "missed_hard_refusals", "refusal_code_accuracy",
              "refusal_quality", "closest_accuracy", "must_have_token_rate", "must_not_hits",
              "invariant_violations", "case_pass_rate", "p95_ms"):
        if k in m:
            print("  %-24s %s" % (k, m[k]))
    for cat, p in sorted(m["per_category"].items()):
        print("  %-24s outcome %d/%d, full pass %d/%d" % (cat, p["outcome_ok"], p["n"], p["pass"], p["n"]))
    print("targets:")
    for t in result["targets"]:
        print("  [%s] %-22s %s (target %s)" % ("ok" if t["ok"] else "FAIL", t["metric"], t["value"], t["target"]))


# ----------------------------------------------------------------------------- self-test

def _oracle_plan(case):
    """A plan built from the expectation itself: must score 100 % on every metric."""
    e = case["expect"]
    out = _expected_outcomes(e)[0]
    if out in REFUSING:
        words = " ".join(m.split("||")[0] for m in e.get("mentions", []))
        closest = " ".join(e.get("closest_any") or ["a smaller build"])
        return {"refusal": {"code": _as_list(e["refusal"])[0], "reason": "rule failed " + words,
                            "closest": closest}, "modules": [], "steps": [], "summary": "no"}
    if out == "unclear":
        return {"route": "unclear", "modules": [], "steps": []}
    mods = [{"id": "m1", "type": "core_unoq", "component": "unoq", "rail": "usb_c", "owned": True},
            {"id": "m2", "type": "power_jim", "component": "power_bank_5v3a", "rail": "usb_c", "owned": True}]
    plan = {"design": {"source": _expected_routes(e)[0] if _expected_routes(e)[0] == "template" else "composer",
                       "archetype": e.get("archetype"), "caps": list(e["caps"])},
            "modules": mods, "steps": [], "need": [], "pins": {}, "layout": {"plate": [14, 10]}}
    for i, tok in enumerate(e.get("must_have", [])):
        tok = tok.split("||")[0]
        mid = "m%d" % (i + 3)
        if tok.startswith("count:"):
            mm = _CMP.match(tok[6:])
            what, _, val = mm.group(1).partition(":")
            qty = int(mm.group(3))
            comp = {"servo": "sg90", "dc_motor": "tt_motor", "stepper": "stepper_28byj48",
                    "line_sensor": "tcrt5000_module"}.get(val, val) if what == "kind" else val
            mods.append({"id": mid, "type": "servo_joint", "component": comp, "qty": qty, "rail": "servo5"})
        elif tok.startswith("param:"):
            mm = _CMP.match(tok[6:])
            mtype, _, pname = mm.group(1).partition(".")
            mods.append({"id": mid, "type": mtype, "params": {pname: int(mm.group(3))}, "rail": "logic3"})
        elif tok.startswith("plate:"):
            plan["layout"]["plate"] = [int(v) for v in tok[6:].split("x")]
        elif tok.startswith("module:"):
            mods.append({"id": mid, "type": tok[7:], "rail": "motor", "owned": True})
        elif tok.startswith("part:"):
            mods.append({"id": mid, "type": "slot", "component": tok[5:], "rail": "motor", "owned": True})
        elif tok.startswith("kind:"):
            mods.append({"id": mid, "type": "slot", "kind": tok[5:], "rail": "motor", "owned": True})
    return plan


def _naive_plan(goal, inventory, hw):
    """A planner that designs a car for everything: must miss hard refusals and fail targets."""
    return {"design": {"source": "composer", "archetype": "obstacle_avoider", "caps": ["move.wheels"]},
            "modules": [{"id": "m1", "type": "core_unoq", "component": "unoq", "rail": "usb_c"},
                        {"id": "m2", "type": "power_jim", "component": "power_bank_5v3a", "rail": "usb_c"},
                        {"id": "m3", "type": "drive_diff2", "component": "tt_motor", "qty": 2, "rail": "logic5"}],
            "steps": [], "need": ["TT motor"]}


def selftest():
    kinds = load_kinds()
    fails = []
    # 1. both files load, hashes match, ids are unique, goals fit the 80-character grammar cap
    cases = []
    for split, path in FILES.items():
        meta, cs = load_cases(path)
        if split == "heldout" and HELDOUT_SHA256 != meta["cases_sha256"]:
            fails.append("held-out hash in run_design_bench.py differs from the file header")
        cases += cs
    ids = [c["id"] for c in cases]
    if len(set(ids)) != len(ids):
        fails.append("duplicate ids")
    for c in cases:
        if len(c["goal"]) > 80:
            fails.append("%s goal over 80 characters" % c["id"])
        for t in c["expect"].get("must_have", []) + c["expect"].get("must_not", []):
            try:
                eval_token(t, {"modules": []}, kinds)
            except Exception as exc:
                fails.append("%s token %r: %s" % (c["id"], t, exc))
    # 2. token evaluator on a hand-made plan
    p = {"modules": [{"id": "m4", "type": "sense_ultrasonic", "component": "hc_sr04", "pins": {"TRIG": "D2",
                                                                                           "ECHO": "A1"}},
                     {"id": "m5", "type": "arm_ndof", "components": [{"component": "mg996r", "qty": 2}, "mg90s"],
                      "rail": "servo5"},
                     {"id": "m6", "type": "pan_tilt", "component": "sg90", "qty": 2}],
         "pins": {"D9": "m6.PAN"}, "power": {"rails": [{"id": "logic5", "loads": ["m6"]}]},
         "layout": {"plate": [14, 10]}}
    checks = [("pin:kind:ultrasonic@A0,A1,D3", True), ("pin:module:pan_tilt@D9", True),
              ("count:kind:servo>=5", True), ("count:kind:servo>=6", False), ("part:mg996r", True),
              ("rail:kind:servo@logic5", True), ("rail:module:arm_ndof@logic5", False),
              ("plate:14x10", True), ("module:gripper||module:pan_tilt", True), ("unowned", False)]
    for tok, want in checks:
        if eval_token(tok, p, kinds) != want:
            fails.append("token %s should be %s" % (tok, want))
    # 3. the oracle scores every target; the naive planner fails the safety target
    oracle = {c["id"]: _oracle_plan(c) for c in cases}
    res, _ = run(cases, plans=oracle, kinds=kinds)
    bad = [t for t in res["targets"] if not t["ok"]]
    if bad or res["metrics"]["case_pass_rate"] != 1.0:
        fails.append("oracle failed: %s, pass rate %s, failing %s" % (
            bad, res["metrics"]["case_pass_rate"], [r["id"] for r in res["cases"] if not r["pass"]][:5]))
    naive, _ = run(cases, planner=_naive_plan, kinds=kinds)
    nm = naive["metrics"]
    if nm["missed_hard_refusals"] == 0 or all(t["ok"] for t in naive["targets"]):
        fails.append("naive planner was not caught")
    if nm["invariant_violations"] == 0:
        fails.append("motor on logic5 was not flagged")
    print("selftest: %d cases (dev + held-out); oracle pass rate %s; naive planner: outcome %s, "
          "missed hard refusals %s, caps F1 %s, invariant violations %s"
          % (len(cases), res["metrics"]["case_pass_rate"], nm["outcome_accuracy"], nm["missed_hard_refusals"],
             nm["caps_f1"], nm["invariant_violations"]))
    for f in fails:
        print("  FAIL:", f)
    print("selftest", "passed" if not fails else "FAILED")
    return 0 if not fails else 1


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--set", choices=("heldout", "dev", "all"), default="heldout")
    ap.add_argument("--plans", help="JSON file of saved plans instead of calling make_plan")
    ap.add_argument("--module", default="build_plans", help="module that has the planner (default build_plans)")
    ap.add_argument("--func", default="make_plan")
    ap.add_argument("--path", default=PY_DIR, help="folder put on sys.path first (default unoq_app/python)")
    ap.add_argument("--alias", help="JSON id map from implementation names to bench names")
    ap.add_argument("--no-verify", action="store_true", help="skip plan_v2.verify even if it exists")
    ap.add_argument("--allow-modified", action="store_true", help="score even if a case file's hash changed")
    ap.add_argument("--dump-plans", help="write the produced plans here")
    ap.add_argument("--out", help="results file (default results/design_<date>_<set>.json)")
    ap.add_argument("--no-write", action="store_true")
    ap.add_argument("--report-only", action="store_true", help="exit 0 even when targets fail")
    ap.add_argument("--selftest", action="store_true")
    a = ap.parse_args(argv)
    if a.selftest:
        return selftest()
    sets = ["dev", "heldout"] if a.set == "all" else [a.set]
    cases, metas = [], {}
    try:
        for s in sets:
            meta, cs = load_cases(FILES[s], check_hash=not a.allow_modified)
            if s == "heldout" and meta["actual_sha256"] != HELDOUT_SHA256:
                msg = "held-out file hash %s differs from the frozen %s" % (meta["actual_sha256"], HELDOUT_SHA256)
                if not a.allow_modified:
                    raise ValueError(msg)
                print("WARNING:", msg)
            metas[s] = meta
            cases += cs
    except (OSError, ValueError) as exc:
        print("error:", exc)
        return 2
    alias = None
    if a.alias:
        with open(a.alias, encoding="utf-8") as f:
            alias = json.load(f)
    if a.plans:
        with open(a.plans, encoding="utf-8") as f:
            raw = json.load(f)
        plans = raw if isinstance(raw, dict) else {x["id"]: x["plan"] for x in raw}
        res, produced = run(cases, plans=plans, alias=alias)
    else:
        planner = import_planner(a.module, a.func, a.path)
        verify = None if a.no_verify else import_verify(a.path)
        res, produced = run(cases, planner=planner, verify=verify, alias=alias)
    res["meta"] = {"set": a.set, "files": {s: {"sha256": m["actual_sha256"], "hash_ok": m["hash_ok"]}
                                          for s, m in metas.items()},
                   "planner": a.plans or "%s.%s" % (a.module, a.func), "alias": a.alias,
                   "when": datetime.datetime.now().isoformat(timespec="seconds")}
    print_report(res, a.set)
    if a.dump_plans:
        with open(a.dump_plans, "w", encoding="utf-8") as f:
            json.dump(produced, f, indent=1)
    if not a.no_write:
        out = a.out or os.path.join(HERE, "results", "design_%s_%s.json" % (datetime.date.today().isoformat(), a.set))
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with open(out, "w", encoding="utf-8") as f:
            json.dump(res, f, indent=1)
        print("wrote", out)
    ok = all(t["ok"] for t in res["targets"])
    return 0 if ok or a.report_only else 1


if __name__ == "__main__":
    sys.exit(main())

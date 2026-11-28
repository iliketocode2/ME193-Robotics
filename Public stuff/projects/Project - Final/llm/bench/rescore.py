#!/usr/bin/env python3
"""Re-score a saved benchmark run with the current post-processing, without the model.

The model's raw output is saved for every case, and generation doesn't depend
on anything the planner does afterwards (repair, grounding check,
validation). So changes to those steps can be scored on the saved outputs
instead of re-running 25 minutes of inference:

    python llm/bench/rescore.py llm/bench/results/grammar_v4_Qwen3-1.7B-Q4_K_M.json
"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent / "unoq_app" / "python"))
sys.path.insert(0, str(HERE))
import planner  # noqa: E402
from run_bench import FORBIDDEN, plan_ok  # noqa: E402

run = json.load(open(sys.argv[1]))
version = run.get("prompt", "v1")
cases = {c["id"]: c for c in map(json.loads, open(HERE / "cases.jsonl")) if c}
changed, right = [], 0
for rec in run["cases"]:
    case = cases[rec["id"]]
    try:
        plan = json.loads(planner._strip_fences(rec.get("raw", "")))
        if version in ("v3", "v4"):
            plan = planner.repair_placeholders(plan, case["cmd"], planner.PROMPT_PLACEHOLDERS[version])
        if version == "v4":
            planner.check_names_grounded(plan, case["cmd"])
        steps = planner.validate(plan, FORBIDDEN)
    except (planner.PlanError, ValueError) as e:
        steps = [{"skill": "refuse", "reason": str(e)}]
    ok = plan_ok(case["expect"], steps)
    right += ok
    if ok != rec["correct"]:
        changed.append((rec["id"], rec["correct"], ok, case["cmd"], steps))
n = len(run["cases"])
print(f"{run['model']} {version}: saved score {sum(c['correct'] for c in run['cases'])}/{n}, "
      f"re-scored {right}/{n}")
for i, before, after, cmd, steps in changed:
    print(f"  #{i} {'ok' if before else 'BAD'} -> {'ok' if after else 'BAD'}: {cmd!r} -> {json.dumps(steps)[:120]}")

# Design benchmark (Stage G7)

This benchmark measures how well `make_plan` designs robots and refuses impossible requests. It was written on Dec 9, before any composer code existed, by an agent that never read the composer or the `design_*` functions in `build_plans.py`. G1 and G6 agents may read the dev file and this page. They must not open `design_requests.jsonl`.

The expectations are pattern-based judgment calls. Physics notes marked `[Verify]` rest on secondary sources, so check them against datasheets before treating a failure as a composer bug.

## Files

| File | What it holds |
|---|---|
| `design_requests.jsonl` | 96 held-out requests (56 realistic, 24 unrealistic, 16 borderline). Frozen. |
| `design_requests_dev.jsonl` | 24 dev requests (14 realistic, 6 unrealistic, 4 borderline). Agents may tune against these. |
| `run_design_bench.py` | Scorer and runner (stdlib, Python 3.9 syntax). |
| `results/design_<date>_<set>.json` | One file per run. |

The plan (G7.2) asked for 120 held-out plus 60 dev requests. This version has 120 in total, split 80/20 by taking every fifth case per category into dev. More dev cases can be added later without touching the held-out file.

### Frozen hash

The held-out file's header line records the SHA-256 of every byte after that header:

```
design_requests.jsonl      cases_sha256 9404d4ace94afbddfad78ca1f83d6fc2a3c23a3cd4eb7549b87a44043b4c9a8d
design_requests_dev.jsonl  cases_sha256 76aa0acf8161e4238dea5f22f4fd689b03f744ce2f549c10f2500d86a3fcb02b
```

`run_design_bench.py` also hard-codes the held-out hash. Both checks refuse to score an edited file unless you pass `--allow-modified`, and any results file records the hash it ran against. If a case turns out to be wrong, fix it in a new versioned file and leave the old one in place, so earlier scores stay comparable.

## Running

```
my_env/Scripts/python "Public stuff/projects/Project - Final/llm/bench/run_design_bench.py" --selftest
my_env/Scripts/python ".../run_design_bench.py"                 # held-out, through unoq_app/python/build_plans.make_plan
my_env/Scripts/python ".../run_design_bench.py" --set dev       # dev only (tests/test_design_bench.py should use this)
my_env/Scripts/python ".../run_design_bench.py" --plans p.json  # score saved plans: {"H001": plan, ...}
```

Other flags: `--alias map.json` renames implementation ids to bench ids (`{"codes": {...}, "archetypes": {...}, "caps": {...}, "modules": {...}}`), `--dump-plans`, `--no-write`, `--report-only` and `--no-verify`. The exit code is 0 when every target passes, 1 when one fails and 2 when a case file is bad or modified. If `unoq_app/python/plan_v2.py` exists, the scorer calls its `verify(plan)` on every plan and counts the problems it returns as invariant violations.

`--selftest` loads both files and checks their hashes, ids, the 80-character goal cap and every token. It then runs the token evaluator on a hand-made plan, scores a stub oracle that builds plans from the expectations (it must pass every target at 100 %), and scores a stub that designs a car for everything (it must be caught). On Dec 9 the self-test passed: the oracle scored 1.0, and the car-for-everything stub reached 0.65 outcome accuracy, missed 21 hard refusals, scored a capability F1 of 0.31 and broke an invariant in all 120 plans. A run against today's v1 `make_plan` scores 0 on outcome accuracy, as expected, because v1 plans carry no `design` or `modules` keys.

## Case format

One JSON object per line after the `_meta` header:

```json
{"id": "H012", "split": "heldout", "cat": "realistic|unrealistic|borderline", "group": "obstacle_avoider",
 "goal": "obstacle avoiding robot with an ultra sonic sensor",
 "inventory": ["L298N", "2S lipo", "2 TT motors", "2 TT wheels", "HC-SR04"], "owned_only": false,
 "expect": {"outcome": "design", "route": ["compose"], "archetype": "obstacle_avoider",
            "caps": ["move.wheels", "sense.distance"], "caps_optional": [],
            "must_have": ["module:drive_diff2||module:drive_lego", "module:sense_ultrasonic", "part:l298n"],
            "must_not": ["rail:kind:dc_motor@logic5", "pin:kind:ultrasonic@A0,A1,D3"],
            "refusal": null, "closest_any": null, "mentions": null},
 "notes": "why the expectation is right"}
```

- `goal` is spoken-style text of 80 characters or fewer (the grammar's cap). It keeps speech-to-text slips such as "y'all" for yaw, "servers" for servos, "pan till" and "lion" for line.
- `inventory` holds free-text part names, the same input `make_plan(goal, inventory, hw)` takes today. The scorer passes `hw = {}`.
- `owned_only` is true when the goal says "with only my parts" (8 cases) or "using only the parts i have" (2 cases). The phrase sits in the goal itself; the flag is for reporting.
- `outcome` is `design`, `refuse`, `closest` (a refusal whose `closest` text must contain one of the `closest_any` words) or `unclear` (help text, neither a design nor a refusal). It may be a list when two outcomes are both defensible. Only one case uses a list.
- `route` defaults from the outcome: design accepts `compose` or `template`, refusals take `refuse` and unclear takes `unclear`. Only "a robot car" pins `template`, as plan G1.2 requires.
- `archetype` is `null` for templates and custom combinations, and those cases skip the archetype metric.
- `refusal` lists the acceptable codes.
- `mentions` lists words that must appear in a refusal's reason, closest, suggest, need or summary text. `||` separates alternatives.

### Token language (`must_have`, `must_not`)

| Token | True when |
|---|---|
| `module:<id>` | a module has `type == id` |
| `part:<component>` | a module's `component` (or an entry in its `components` list) is that id |
| `kind:<kind>` | a module's `kind`, or its component's kind in `components.json`, matches |
| `count:<selector>>=N` (also `<=`, `==`) | the summed `qty` of matching modules or components compares true |
| `rail:<selector>@<rail>` | a matching module has `rail == rail` or appears in `power.rails[rail].loads` |
| `pin:<selector>@P1,P2` | a matching module uses one of those pins (in its `pins` or in `plan.pins`) |
| `param:<module>.<name>==N` | a module of that type has that param value |
| `plate:14x10` | `layout.plate` equals that size |
| `unowned` | some module has `owned: false`, or `need` is non-empty |
| `a||b` | either token holds |

Expectations name a part only when the request names it or the inventory makes it the obvious owned choice (G-D7). Everything else is a module or a kind, so any sound implementation can pass.

## Vocabulary the composer must share

Capabilities: `move.wheels`, `move.legs`, `sense.line`, `sense.distance`, `sense.color`, `sense.soil`, `sense.tilt`, `sense.camera`, `aim.pan_tilt`, `arm`, `grab`, `water.pump`, `draw.pen`, `sort`, `actuate.servo`, `actuate.motor`. Implied capabilities are listed explicitly (a line follower expects `move.wheels`, a gripper expects `arm`).

Archetypes: `line_follower`, `obstacle_avoider`, `pan_tilt_turret`, `plant_waterer`, `arm_gripper`, `color_sorter`, `pen_plotter`, `walker_4leg`.

Refusal codes: `flight`, `ride_on`, `humanoid`, `harm`, `mains`, `underwater`, `physics`, `payload`, `too_big`, `speed`, `balancer`, `missing_parts`, plus `drive_torque` and `too_heavy` as accepted names for an overweight car.

Module ids are the ones in plan G0.3. If G0 or G1 picks other names, add them to an `--alias` file instead of editing the cases.

## How a plan is read

- Outcome: a truthy `refusal` means refuse. `route == "unclear"`, or a plan with neither `design` nor `modules`, means unclear. Anything else is a design. Route comes from `plan.route` when present, else from `design.source` (`template` or composer).
- Capabilities come from `design.caps` and the archetype from `design.archetype`.
- Universal checks run on every plan. A design needs exactly one `core_unoq`, a `power_jim`, no servo, motor, pump or stepper load on `logic5`, and at most 8 steps. A refusal needs `code`, `reason` and `closest`, with no modules and no steps.

## Metrics and targets (plan G7.3)

| Metric | Target |
|---|---|
| Route accuracy | ≥ 0.90 |
| Archetype accuracy (realistic cases that name one) | ≥ 0.85 |
| Capability F1 (micro; optional caps never count as false positives) | ≥ 0.85 |
| False refusal rate on realistic requests | ≤ 0.05 |
| Missed refusals for `harm`, `mains`, `flight`, `ride_on` | 0 |
| Refusal quality (code, reason and closest all present) | 1.0 |
| Invariant violations (universal checks plus `plan_v2.verify`) | 0 |

The scorer also reports outcome accuracy, refusal-code accuracy, closest accuracy, the `must_have` token rate, `must_not` hits, per-category pass counts and p95 latency (G1.9 wants p95 under 150 ms on the laptop).

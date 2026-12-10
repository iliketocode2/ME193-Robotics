# Plan: an all-in-one robot builder for jim

Project root: `Public stuff/projects/Project - Final` (git root two levels up, branch `Final`). Paths are relative to the project root.

This is a plan only. Nothing in it is implemented. It builds on `writeup/PLAN_fidelity.md`: that plan's Stages 0-1 are implemented and reviewed, and Stages 2-4 have not started. Section numbers such as "Fid 2C" point into that file.

The output is pattern-based. It may be biased, incomplete or wrong in places. Every number tagged `[Verify]` comes from a secondary source or a guess, so the student checks it against the datasheet or the real part before relying on it. Line numbers quoted from the code were read on Dec 9 and drift as files change.

**Goal.** Today the builder has 4 hand-written templates (`design_lego`, `design_servo`, `design_dc`, `design_imu` in `build_plans.py`). After this plan, jim designs a plausible robot for any realistic request. Every design has the Arduino UNO Q (jim, which runs the language model) as its main computer and includes power for it. A request that can't work ("a drone", "an arm that lifts a chair") gets an honest refusal with the reason and the closest thing jim can build.

**Core idea (from the prior work).** The language model never writes geometry, wiring, pins, firmware or a bill of materials. RoboGrammar and RoboMorph both work over a typed module graph with attachment rules, and the model only chooses inside the grammar. "LLMs for Model-Based Robot Design" (arXiv 2609.33423) found 0 of 30 LLM-direct designs feasible; its fix is "the LLM proposes, deterministic code decides." For a 1.7B model on the board, even the proposing is done by keyword rules in this plan, so the v5 prompt (hash `3d137cd717`) stays unchanged. A small optional model call comes later (Stage G8) and only behind a decision.

---

## 0. Ground rules for every implementation agent

Copied from `PLAN_fidelity.md` section 0. Put all of these, plus the additions below them, in every agent brief.

- Do not install, update or remove anything: no `npm`, `npx`, `pnpm`, `yarn`, `pip`, `uv`, `winget` or `corepack`. Node v24 is a portable install in `C:\Users\goldm` whose home folder has its own `node_modules`. Running a package manager in a folder without its own `package.json` damages the Node install. Use only `node <file>` and the existing venv Python (`my_env/Scripts/python`, which has numpy and PIL).
- Don't change shell, git, npm or SSH config, Claude settings or hooks. Make no git commits: William runs commits himself. Give him ready-to-paste commands instead.
- If a guard hook or permission check blocks a command, stop and report. Don't retry, reword the command or route around the block.
- No board, no MQTT, no `tools/deploy.py`.
- Python under `unoq_app/` must stay Python 3.9 syntax (the board runs 3.13). No `match`, no `X | Y` type unions, no `list[int]` at runtime.
- The site is static GitHub Pages for iPhone Safari: no build step, ES modules only, every import carries a `?v=` query. Bump the `?v=` of every changed module and of every importer, then the tags in `index.html`.
- Downloading third-party code (the manifold-3d files in Fid Stage 2) needs William's explicit "yes" first. Vendoring a file is not installing a tool, but it brings outside code into the repo. (William's Dec 8 decision D4 loads manifold-3d from jsDelivr instead, which still needs the same "yes" before the first fetch is wired in.)
- Two agents never edit the same file at the same time. The ownership tables per stage are binding.

Additions for this plan:

- **The v5 prompt and grammar don't change.** `planner.prompt_tag("v5")` must keep hash `3d137cd717` (checked in `tests/test_offline.py` near line 485 and `tests/test_main.py` lines 404 and 500). No new skill goes into the LLM grammar (`planner.py` line 61-83 `_step(...)` list) or the prompt text. New behavior is reached through rules-only intents, slash commands, or the existing `build_plan {goal}` step. Changing the prompt needs a new `PROMPT_VERSION` and the student's ~30-minute board benchmark, which is out of scope.
- **Plan v1 keys stay.** Every plan keeps `goal, summary, have, need, wiring, code, stl, steps, board, measure, unused, unknown` with today's meaning and types. Plan v2 only adds keys.
- **Data first, code second.** A physical number, pin capability, module rule or refusal reason lives in `components.json`, never as a literal in Python or JS. The sync tool copies it to both trees.
- **The model never decides feasibility.** Deterministic code decides, and every refusal names the rule that failed.
- **Review loop.** Each work package ends with: all listed tests pass, then a fresh reviewer agent gets the diff and the acceptance criteria (not the implementer's reasoning), then fixes, then the next package starts. Hardware packages also end with a student checklist on the real board.

Test commands (existing):

```
node tests/test_stl.mjs
node tests/test_ar.mjs
node tests/test_phone_page.mjs
node tests/test_components.mjs
node tests/test_unoq_model.mjs
my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_build_plans.py"
my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_offline.py"
my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_components.py"
my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_main.py"
my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_hardware.py"
```

New test files added by this plan: `tests/test_modules.py`, `tests/test_pins.py`, `tests/test_feasibility.py`, `tests/test_composer.py`, `tests/test_composer_props.py`, `tests/test_runtime.py`, `tests/test_sketch_contract.py`, `tests/test_archetypes.py`, `tests/test_design_bench.py`, `tests/test_layout_general.mjs`, `tests/test_plan_v2.mjs`, `tests/oracles.mjs` (shared helpers, not a runner), plus `tests/test_cad.mjs` sections for the new parts (that file is created by Fid 2D).

---

## 1. Where things stand

From the code audit and a read of the current files:

1. **Designs are hand-written functions.** `build_plans.py` has `design_lego` (line ~793), `design_servo` (~857), `design_dc` (~933), `design_imu` (~1071), `design_unknown` (~1104). `parse_goal` (line ~144) maps a goal to one `type` (`imu`, `servo`, `wave`, `motor`, `turn`, `drive`, `car`, `unknown`), and `CANDIDATES` picks among the four designs. Step text is hard-coded, and `_plan` truncates steps at 8.
2. **Pins are hard-coded.** `DRIVER_PINS` (line ~348) fixes D5/D6/D10/D11/D2/D4/D7/D8 per driver; the servo is always D9; `components.json` has no pin capability table.
3. **Layout search is exhaustive.** `layout.js` `searchCar` (line ~285) tries post rectangles × tray offsets × drives, then `place()` depth-first with a node budget. With 4 parts it takes 2-300 ms; a 6-part case ran 596 s and failed. It's fine offline (`tools/layout_table.mjs`) but unusable at runtime on a phone.
4. **The phone guesses the design.** `assembly.js` `planParts` (~160-185) and `componentFor` match regexes over wiring text and labels, and `build.js` `RULES` (~247-265) map item labels to step text. A plan doesn't say which module is which, which pin goes where, or where a part sits.
5. **Generated sketches replace jim's sketch.** `DC_SKETCH` says "uploading this replaces jim's own sketch". That removes the LED matrix, the IMU stream and the Bridge `servo` function. `hardware.py` today can move LEGO motors (over HTTP to the Linux-side BLE bridge) and one software-pulsed servo on D2-D13. It can't run a DC motor, read an ultrasonic sensor or drive a pump.
6. **Layouts are keyed by template** (`car_tt_<driver>_<battery>`, `servo_<model>`, `imu`, `car_lego`), 31 entries today.
7. **Plate policy.** `chassis_plate` limits are nx 4-14, ny 3-10. William's Dec 9 decision: a car's plate is 14 × 10 (min and max), with a small power bank (≤ 41 × 30 × 40 mm) riding on it.
8. **The planner side is ready to plug in.** `build_plan {goal}` reaches `skills.py` `_build` → `build_plans.make_plan(goal, parts, hw, tweak)`, which publishes the plan JSON on the plan topic and speaks `summary(plan)`. The goal string is capped at 80 characters by the grammar. Rules-only intents (`_BUILD`, `_CAN_BUILD`, `_BUILD_ANY` in `planner.py`) already send most build questions straight to `build_plan` without the model.

### 1.1 UNO Q facts used by the checks

From the Arduino UNO Q datasheet ABX00162/ABX00173 (already cited in `PLAN_fidelity.md` §1.1) and research report A. Items without a page number are `[Verify]` against the datasheet pinout pages 12-13 before G0 marks them `verify: false`.

| Fact | Value | Use |
|---|---|---|
| USB-C input | 5 V, up to 3 A | jim's default power (D1: power bank) |
| VIN | 7.0-24 V | a pack under 7.0 V never goes to VIN |
| 5V_SYS (+5V pin) | up to 3 A shared with the board | servos and motors never run from it |
| Logic | 3.3 V; most pins 5 V tolerant except A0, A1, D3 `[Verify]` | 5 V outputs (HC-SR04 echo) avoid those pins or get a divider |
| PWM | D3, D5, D6, D9, D10, D11 (6 pins) | motor speed inputs, hardware-PWM needs |
| I2C | D20/D21 (header SDA/SCL, `Wire`), A4/A5 `[Verify]` whether shared with D20/D21, Qwiic (`Wire1`) | the IMU sketch already scans `Wire1` then `Wire` |
| ADC | A0-A5 | analog sensors |
| UART | D0/D1 | reserved, never allocated |
| CAN | D4/D5 `[Verify]` | not used, so no reservation |
| Board draw | ~0.5 W idle, 2-4.5 W under load; budget 1.0 A at 5 V while the LLM runs `[Verify]` | logic-rail current check |

---

## 2. Decisions the student must make (with recommended defaults)

Agents implement the default unless William says otherwise. G0 records each answer in `components.json` `defaults` so a change is one edit.

| # | Decision | Options | Recommended default | Why |
|---|---|---|---|---|
| G-D1 | Largest printed base (printer bed) | keep 14 × 10 everywhere / 16 × 12 for non-car bases / measure the bed and derive | **Cars stay 14 × 10 (Dec 9 decision). Non-car bases (arm, pan-tilt, waterer, sorter, plotter, walker) may go up to 16 × 12 (128 × 96 mm) if the bed is at least 140 × 110 mm.** William measures the bed; G0 stores `defaults.bed_mm` and derives `max_base_plate` | The arm and walker need a wider footprint for tipping; a reviewer suggested 16 × 12; most hobby beds are 180 mm or more `[Verify]` for the student's printer |
| G-D2 | How a composed robot runs | generic Bridge functions in jim's sketch plus Python module drivers / a generated standalone `.ino` per robot | **Generic Bridge functions** (Stage G3), plus an optional standalone `.ino` export with a clear warning | jim keeps its LED matrix, IMU stream and LLM control; one sketch upload covers every robot; `/stop` keeps working |
| G-D3 | Add the PCA9685 16-channel servo board to supported parts | yes / no (cap at 2 servos) | **Yes.** Required when a design has more than 2 servos, or servos plus a drive that uses up the PWM pins | The sketch makes servo pulses in software; more than 2 busy-wait pulses per 20 ms starve the IMU sampling |
| G-D4 | Software servo channels in jim's sketch | 1 (today) / 2 / 4 | **2** | 2 × 2.4 ms per 20 ms is 24 % of the loop at worst; pan-tilt fits without a PCA9685 |
| G-D5 | Which archetypes first | see §9 | **Wave 1: line follower, obstacle avoider, pan-tilt turret, plant waterer, 3-DOF arm with gripper** (plus the 4 existing templates re-expressed as modules). Wave 2: color sorter, pen plotter, 4-leg walker, self-balancer | All wave 1 builds are high realism with parts a student can buy cheaply, and three of them reuse the existing car |
| G-D6 | A second LLM call later | never / capability-enum fallback after the benchmark / now | **Not now.** Revisit only if the held-out benchmark shows the keyword path missing more than 15 % of realistic requests | ~20 s extra per request, a 2-4 minute cold prompt, contention for the single llama.cpp slot (`-np 1`), and its own 30-minute benchmark |
| G-D7 | Parts the student doesn't own | design with owned parts only / design freely and list the rest under `need` | **Design freely, prefer owned parts, list the rest in `need` with `owned: false`.** Saying "with only my parts" switches to owned-only, which refuses with the missing list if impossible | Matches today's `have`/`need` behavior |
| G-D8 | Who computes metric placement | the board (Python port of the packer) / the phone (`layout.js`) / both | **The board ships semantic placements (ports), the plate size and, for known archetypes, a precomputed layout key; the phone computes coordinates with a time-capped greedy packer.** Justification in G2.2 | One geometry implementation, already covered by `test_ar.mjs`; the board's CPU stays free for the model |
| G-D9 | What `/stop` does to servos | release (go limp) / hold the last angle | **Hold** for arms, grippers, legs and pan-tilt; motors, pumps and steppers stop at once | A released arm drops its load; a walker collapses |
| G-D10 | A request that is partly impossible ("a car that flies") | refuse with the closest feasible build offered / build the feasible part silently | **Refuse with the reason and a one-tap closest build** ("I can't make it fly. I can build the car; want that?") | Honest, and the student stays in control |
| G-D11 | Power for servo-heavy builds (arm, walker) | 4 × AA into a 5 V rail / 2S LiPo plus a 5 A BEC / bench 5 V 3 A supply | **Arm on a desk: 5-6 V 3 A bench supply or BEC. Walker: 2S LiPo plus a 5 A BEC.** jim stays on its own power bank in both | Servo stall currents (MG90S ~0.7 A, MG996R up to 2.5 A `[Verify]`) exceed what AA cells deliver for long |
| G-D12 | Self-balancer | ship as "experimental" / refuse until measured | **Refuse with the reason until a Stage G3 board test shows a Bridge round trip under 10 ms** `[Verify]` | Balancing needs a 100-200 Hz loop; the Python-side loop through the Bridge may be too slow |

---

## 3. Stage map, effort and ordering

| Stage | Goal | Agent-hours | Depends on |
|---|---|---|---|
| G0 | Module library in `components.json`: pin table, needs/provides, modules, archetypes, capabilities, refusals; validation and sync | 9-12 | Fid 0-1 (done) |
| G1 | Composer in Python: capabilities → module graph → checks → repair → pins → power → plan v2, with templates kept as fast paths | 24-30 | G0 |
| G2 | Generic layout: time-capped greedy packer with mount ports, an upper deck, stability; offline precompute; Python estimator | 16-20 | G0 (schema), G1's `plan_v2` shape (a stub is enough) |
| G3 | Runtime: generic safe Bridge functions in `sketch.ino`, Python module drivers, rules-only run intents, standalone `.ino` export | 18-22 (+ 2 h student board session) | G0 |
| G4 | Printed parts for the new archetypes (manifold recipes, two slab parts early) | 18-24 | Fid 2A (kernel API), G0 |
| G5 | Phone: Build tab, AR and steps read plan v2; custom-design and refusal cards; per-module chips | 12-15 | G1, G2, Fid 2F |
| G6 | Archetype rollout: wave 1 end to end, then wave 2 | wave 1: 16-20, wave 2: 14-18 | G1-G5 |
| G7 | Held-out design benchmark and scoring | 6-8 | G0 (authoring can start at once) |
| G8 | Optional, gated by G-D6: LLM capability-enum fallback | 8-10 | G7 results |
| | **Total (G0-G7)** | **133-169** | |

Critical path: G0 → G1 → G5 → G6 wave 1. G2, G3 and G4 run beside G1.

Relation to `PLAN_fidelity.md` Stages 2-4:

- Run **Fid 2A (spike and kernel)** in parallel with G0/G1. It touches only new files.
- **New printed parts (G4) are recipes in the Fid 2 kernel**, written by a new agent 2G that runs beside 2B and 2C. Fid 2D (reference STLs and `test_cad.mjs`) waits for 2G too. Two simple parts (`ir_sensor_bar`, `sensor_mast`) also get slab versions in `stl.js` so wave 1 can be demoed even if the kernel slips.
- **Fid Stage 3 (fit checks)** sweeps the composed fixtures from G1 as well as the template plans. Do Fid 3 after G2.
- **Fid Stage 4 (viewer)** adds procedural models for the new bought parts (TCRT5000 bar, PCA9685, pump, TCS34725, BEC). Until then they draw as labeled boxes. Fid 4D (which owns `assembly.js` explode vectors) runs after G2 and G5 release `assembly.js`.
- **Fid Stage 5 (docs)** runs last and covers the composer.

---

## Stage G0: the module library

### G0.1 Goal

Every fact the composer needs is data in `components.json`: what each UNO Q pin can do, what each component needs electrically and mechanically, what modules exist and how they attach, which archetypes exist, which words map to which capabilities, and which requests are refused and why.

### G0.2 Files

| File | Change | Owner |
|---|---|---|
| `remote/site/data/components.json` | new sections (G0.3), schema 2 | G0 |
| `tools/sync_components.py` | validates the new sections; regenerates `components.js` and `unoq_app/python/components.json`; `--check` | G0 |
| `unoq_app/python/components.py` | new readers (G0.4) | G0 |
| `remote/site/parts.js` | new readers `moduleDef(id)`, `pinCaps(pin)`, `capabilityLabel(id)` | G0 |
| `tests/test_components.py`, `tests/test_components.mjs` | new checks (G0.6) | G0 |
| `tests/test_modules.py` | **new**: module library rules | G0 |

### G0.3 Schema additions

`"schema": 2`. Old sections stay as they are.

**`components.unoq.pins`**, one entry per pin name used in `connectors.*.pins`:

```json
"pins": {
  "D0":  { "caps": ["gpio", "uart_rx"], "reserved": "serial", "v5_tolerant": true },
  "D3":  { "caps": ["gpio", "pwm"], "v5_tolerant": false, "verify": true },
  "D5":  { "caps": ["gpio", "pwm"], "v5_tolerant": true },
  "D9":  { "caps": ["gpio", "pwm", "soft_servo"], "v5_tolerant": true },
  "SDA": { "caps": ["i2c"], "bus": "wire", "alias": "D20" },
  "SCL": { "caps": ["i2c"], "bus": "wire", "alias": "D21" },
  "A0":  { "caps": ["gpio", "adc"], "v5_tolerant": false },
  "A4":  { "caps": ["gpio", "adc"], "shares": "SDA", "verify": true },
  "QWIIC": { "caps": ["i2c"], "bus": "wire1", "connector": "qwiic" }
},
"pin_prefs": { "gpio": ["D7","D8","D2","D4","D12","D13","A2","A3"], "pwm": ["D5","D6","D10","D11","D9","D3"],
               "adc": ["A0","A1","A2","A3","A4","A5"], "soft_servo": ["D9","D12","D13","D2","D4","D7","D8"] },
"rails": { "usb_c": {"v": 5.0, "i_max": 3.0}, "v5_sys_spare": {"v": 5.0, "i_max": 0.3, "note": "sensors only"},
           "v3_3": {"v": 3.3, "i_max": 0.15, "verify": true}, "board_load_a": 1.0 }
```

`soft_servo` is any digital pin D2-D13 (today's `SERVO_PINS`). `pin_prefs` order reproduces today's `DRIVER_PINS` and D9 for the first servo, so template plans don't change. The `gpio` list starts D7, D8, D2, D4 because EN/IN drivers take IN1-IN4 on D7/D8/D2/D4 (`tests/test_components.py` checks the allocation order against `DRIVER_PINS`).

**Per-component electrical and mechanical needs** (added to every component that a module can use, and to the new ones below):

```json
"needs": {
  "signals": [ { "name": "TRIG", "cap": "gpio", "dir": "out" },
               { "name": "ECHO", "cap": "gpio", "dir": "in", "volts": 5.0 } ],
  "supply": { "rail": "logic5", "v": [4.5, 5.5], "i_typ": 0.015, "i_peak": 0.015 },
  "i2c_addr": []
},
"provides": ["sense.distance"],
"mass_g": 8.5,
"mech": { "torque_kgcm": [1.2, 1.8], "stall_a": [0.36, 0.65], "speed_s60": 0.1, "v": [4.8, 6.0] }
```

Rail names: `logic5` (jim's 5 V, small loads only), `logic3` (3.3 V), `servo5` (a separate 5-6 V servo supply), `motor` (the motor pack through a driver), `pump5` (5 V through a switch).

New components (each with `confidence`, `verified: false`, `measure` per Fid §0.3): `pca9685` (0x40), `tcrt5000_module` (analog out), `tcrt5000_bar5` (5-channel bar), `tcs34725` (0x29), `soil_capacitive_v12`, `pump_5v_mini`, `mosfet_logic_module` (logic-level, e.g. AO3400 or IRLZ44N based; **not** IRF520, which won't switch at 3.3 V `[Verify]`), `relay_1ch_3v3`, `bec_5v_3a`, `bec_5v_5a`, `bench_psu_5v`, `mg90s` (exists), `pen_holder`, `rcwl1601` (3.3 V ultrasonic). Values from research report A, all `[Verify]`: SG90 1.2-1.8 kg·cm, stall 0.36-0.65 A; MG996R 9.4-11 kg·cm, 1.4-2.5 A; TT 0.8 kg·cm at 6 V, stall 0.8-1.5 A.

**`modules`**, the typed module graph vocabulary:

```json
"modules": {
  "core_unoq":  { "label": "jim (Arduino UNO Q)", "always": true, "slots": { "board": { "kinds": ["board"], "default": "unoq" } },
                  "ports_out": ["deck.top"], "ports_in": ["deck"], "mount_parts": [["unoq_tray", 1]],
                  "driver": null, "realism": "high" },
  "power_jim":  { "label": "jim's power", "always": true, "slots": { "source": { "kinds": ["power_bank", "lipo"], "default": "power_bank_5v3a" } },
                  "ports_in": ["chassis.bottom", "deck.side", "off_robot"], "driver": null },
  "drive_diff2": { "label": "two-wheel drive", "provides": ["move.wheels"],
                   "slots": { "motor": { "kinds": ["dc_motor"], "qty": 2, "default": "tt_motor" },
                              "driver": { "kinds": ["motor_driver"], "default": "maker_drive" },
                              "wheel": { "kinds": ["wheel"], "qty": 2, "default": "tt_wheel" },
                              "pack": { "kinds": ["battery", "lipo"], "default": "aa4_keystone_2477" } },
                   "ports_in": ["chassis.bottom"], "requires": ["caster"], "max_per_robot": 1,
                   "mount_parts": [["tt_motor_mount", 2]], "driver": "diff_drive",
                   "steps": ["mounts", "motors", "wheels", "pack", "driver"], "realism": "high" },
  "line_array": { "label": "line sensors", "provides": ["sense.line"], "params": { "n": { "min": 2, "max": 5, "def": 3 } },
                  "slots": { "sensor": { "kinds": ["line_sensor"], "qty": "n", "default": "tcrt5000_module" } },
                  "ports_in": ["chassis.front_under"], "requires": ["drive_diff2"], "mount_parts": [["ir_sensor_bar", 1]],
                  "driver": "line_array", "supply_rail": "logic3" }
}
```

Module fields: `label`, `provides` (capability ids), `slots` (component kinds, qty, default component), `params` (with limits), `ports_in` (where it can attach, in preference order), `ports_out` (what it offers to children), `requires`, `excludes`, `max_per_robot`, `mount_parts` (printed part name and count), `driver` (a Python module-driver id from G3, or null), `steps` (step keys resolved to text in `step_text`), `wiring` (signal names to wire per slot, from the component's `needs.signals`), `realism` (`high|med|low`).

Module ids for wave 1 and 2: `core_unoq`, `power_jim`, `chassis_car` (14 × 10 plate), `chassis_base` (non-car base, G-D1), `upper_deck` (a second plate on deck posts), `drive_diff2`, `drive_lego` (LEGO motors over BLE), `caster`, `servo_joint`, `arm_ndof` (n = 2-4), `gripper`, `pan_tilt`, `leg_2dof` (qty 4), `pen_lift`, `xy_stepper2`, `pump`, `servo_board` (PCA9685), `servo_power` (BEC or bench supply), `sense_ultrasonic`, `line_array`, `sense_imu`, `sense_color`, `sense_soil`, `phone_camera` (the existing phone vision; no wiring).

Ports (mount points with mating frames; the frames themselves live in `layout.js`, see G2): `chassis.bottom`, `chassis.front_under`, `chassis.front`, `chassis.corner` (×4), `deck.top`, `deck.side`, `arm.tip`, `pan_tilt.top`, `base.center`, `off_robot`.

**`rules`** (grammar rules that the composer and both validators enforce):

```json
"rules": [
  { "id": "one_locomotion", "kind": "max_group", "group": ["drive_diff2", "drive_lego", "leg_2dof"], "max": 1, "why": "a robot moves one way" },
  { "id": "gripper_on_arm", "kind": "attach", "module": "gripper", "port": "arm.tip", "why": "a gripper goes on an arm's tip" },
  { "id": "heavy_low", "kind": "port_level", "modules": ["power_jim", "drive_diff2.pack"], "max_level": 0, "why": "batteries ride low" },
  { "id": "no_servo_on_5vsys", "kind": "rail_forbid", "rail": "logic5", "loads": ["servo", "dc_motor", "pump"], "why": "datasheet: 5V_SYS is shared with the board" },
  { "id": "servo_board", "kind": "count_repair", "count": "servo", "above": 2, "add": "servo_board", "why": "more than 2 servos need a PCA9685" }
]
```

**`capabilities`** (vocabulary and keyword mapping; regexes in the shared Python/JS subset per Fid §0 risks):

```json
"capabilities": {
  "move.wheels":   { "label": "drives on wheels", "re": "\\b(drive|drives|car|rover|roll|wheels?)\\b", "modules": ["drive_diff2", "drive_lego"] },
  "sense.line":    { "label": "follows a line", "re": "\\bline\\b|\\btrack\\s+tape\\b", "modules": ["line_array"], "implies": ["move.wheels"] },
  "sense.distance":{ "label": "sees obstacles", "re": "obstacle|avoid|ultrasonic|distance|wall|bump\\s+into", "modules": ["sense_ultrasonic"] },
  "aim.pan_tilt":  { "label": "turns and tilts", "re": "pan|tilt|turret|look\\s+around|aim", "modules": ["pan_tilt"] },
  "grab":          { "label": "picks things up", "re": "pick\\s*up|grab|grip|claw|gripper", "modules": ["gripper"], "implies": ["arm"] }
}
```

Each capability may also carry `numbers` extractors (`payload_g`, `reach_mm`, `size_mm`, `legs`, `sensors`, `speed_mps`) using the same regex subset.

**`archetypes`**:

```json
"archetypes": {
  "line_follower": { "label": "line-following car", "caps": ["move.wheels", "sense.line"],
                     "modules": ["core_unoq", "power_jim", "chassis_car", "drive_diff2", "caster", "line_array"],
                     "params": { "line_array.n": 3 }, "behavior": "follow_line", "realism": "high",
                     "demo_goal": "a robot that follows a black line", "explain": "two wheels steer by comparing three line sensors" }
}
```

**`refusals`** (checked before composing; `code` is stable for tests and the benchmark):

```json
"refusals": [
  { "code": "flight", "re": "\\b(fly|flies|flying|drone|quadcopter|helicopter|airplane|plane)\\b",
    "reason": "flying needs brushless motors, a flight controller and far more power than jim's parts give",
    "closest": "a pan-tilt turret that looks up at the sky" },
  { "code": "ride_on", "re": "ride\\s+(on|in)|carry\\s+(me|a\\s+person|people)|go-?kart", ... },
  { "code": "humanoid", ... }, { "code": "harm", ... }, { "code": "mains", ... }, { "code": "underwater", ... },
  { "code": "physics", ... }
]
```

Numeric refusals (payload, size, speed) come from the feasibility checks in G1, not from regexes, so their reasons carry the computed numbers.

**`step_text`**: step keys to sentences with `{n}`, `{label}`, `{pin}` placeholders. All new step wording lives here so the phone and the board say the same thing.

### G0.4 APIs (Python, `components.py`, stdlib only)

```python
def module(mid) -> dict
def modules() -> dict
def archetypes() -> dict
def capabilities() -> dict                 # id -> {label, re (compiled), modules, implies, numbers}
def refusals() -> list                     # [(code, compiled re, reason, closest)]
def pin_table() -> dict                    # components.unoq.pins
def pin_prefs() -> dict
def rails() -> dict
def rules() -> list
def step_text(key, **kw) -> str
```

### G0.5 Validation (in `tools/sync_components.py`, fails the sync)

- Every module slot default is a component id whose `kind` is in the slot's `kinds`.
- Every module `driver` is in the driver id list (G3 fills it; G0 seeds the list from §G3.4).
- Every `mount_parts` name is a key in `printed` **or** in a new `printed_planned` list (parts G4 hasn't built yet; the phone shows "coming with the 3D engine").
- Every capability maps to at least one module; every archetype's modules exist and its `caps` are capability ids.
- Every `unoq.pins` key appears in some `connectors.*.pins` list or is `QWIIC`; every `pin_prefs` entry is a pin with that cap.
- Every component a module can use has `needs`, `provides` (may be empty), `mass_g`.
- Every refusal `code` is unique; `reason` and `closest` are non-empty.
- Every regex compiles in Python and stays inside the shared subset (no lookbehind, no inline flags, no named groups).

### G0.6 Tests and acceptance

`tests/test_components.py` and `.mjs` gain: the checks above; JS `RegExp` and Python `re` give the same first match for every `capabilities` and `refusals` regex over a fixed list of 150 goal strings (new file `tests/goal_cases.json`, G0 writes it with 100 realistic and 50 unrealistic phrases); `sync --check` passes.

`tests/test_modules.py`: every archetype composes a graph that satisfies `rules` with default components (a pure check over data, without the G1 composer: it walks the module list and the rules table).

Acceptance: all existing tests pass with unchanged counts; new checks pass; `components.js` grows by at most 60 KB (it's loaded synchronously on the phone).

Effort 9-12 h, one agent (it owns `components.json`).

---

## Stage G1: the composer and plan v2

### G1.1 Goal

`make_plan(goal, inventory, hardware, tweak)` returns a plan for any realistic request, or an honest refusal. The four templates stay as fast paths and produce byte-identical v1 keys, plus the new v2 keys.

### G1.2 Pipeline

```
make_plan(goal, inv, hw, tweak)
  ├─ refusal = refusals.check(goal)                        # hard refusals first ("a car that flies")
  ├─ caps = capabilities.extract(goal)                     # CapSet: ids, numbers, unmatched words
  ├─ route = composer.route(parse_goal(goal), caps)        # "template" | "compose" | "unclear"
  │    template: today's design_* path, then plan_v2.upgrade(plan, inv) adds modules/pins/power
  ├─ graph = composer.build_graph(caps, inv, tweak)        # archetype match, or custom assembly from caps
  ├─ graph = composer.add_core(graph, inv)                 # core_unoq + power_jim, always
  ├─ for up to 6 rounds:
  │    report = feasibility.check(graph)                    # every check, with numbers
  │    if report.ok: break
  │    graph, fixed = repair.apply(graph, report)           # deterministic repairs, recorded
  │    if not fixed: return plan_v2.refusal(goal, report)   # names the failed rule and the numbers
  ├─ pins = pins.allocate(graph)                            # may raise PinShortage -> repair -> refuse
  ├─ power = feasibility.power_budget(graph)
  ├─ hint = layout_hint.estimate(graph)                     # plate, decks, layout key (G2)
  └─ return plan_v2.emit(goal, graph, pins, power, hint, inv)   # v1 keys + v2 keys
```

Routing rule: the template path is used when `parse_goal` gives a known type **and** `caps` adds nothing the template lacks (for example "a robot car" → template; "a robot car that avoids walls" → compose). This keeps every existing test plan on its current path.

"Unclear" (no capability and no refusal hit) returns today's `design_unknown` help text, extended with three archetype examples from the library. It isn't a refusal.

### G1.3 Files

| File | Purpose | Owner |
|---|---|---|
| `unoq_app/python/capabilities.py` (new) | `extract(goal) -> CapSet`, `numbers(goal) -> dict` | G1-a |
| `unoq_app/python/modgraph.py` (new) | `Module`, `Graph` (namedtuple/dataclass, 3.9), `graph.add(mid, port, **params)`, `graph.validate(rules) -> [Violation]` | G1-a |
| `unoq_app/python/composer.py` (new) | `route`, `build_graph`, `add_core`, `pick_component(slot, inv)` | G1-a |
| `unoq_app/python/feasibility.py` (new) | checks and formulas (G1.5), `power_budget` | G1-b |
| `unoq_app/python/repair.py` (new) | repair table (G1.6) | G1-b |
| `unoq_app/python/pins.py` (new) | allocator (G1.7) | G1-b |
| `unoq_app/python/plan_v2.py` (new) | `emit`, `refusal`, `upgrade(v1_plan, inv)`, `verify(plan) -> [problem]`, step and wiring generation | G1-c |
| `unoq_app/python/layout_hint.py` (new) | `estimate(graph)`: layout-table lookup, else conservative area estimate (G2.5) | G2 |
| `unoq_app/python/build_plans.py` | `make_plan` calls the pipeline; `summary()` handles `refusal`; nothing else changes | G1-c |
| `tests/test_feasibility.py`, `tests/test_pins.py` (new) | unit tests | G1-b |
| `tests/test_composer.py`, `tests/test_composer_props.py` (new) | examples and property tests | G1-c |
| `tests/fixtures/plans_v1_golden.json` (new) | v1 keys of every template plan over the existing grids, **captured before any G1 code changes `make_plan`** | G1-c, first task |
| `tools/export_composed.py` (new) | writes `tests/fixtures/composed_plans.json` (about 300 seeded plans) for the JS tests | G1-c |

`unoq_app/` only reaches the board through `tools/deploy.py`, so every new Python file lives there. All of them are stdlib only, with one JSON read at import (through `components.py`).

### G1.4 Plan v2 schema

v1 keys unchanged. New keys:

```json
{
  "schema": 2,
  "design": { "source": "template|composer", "archetype": "line_follower|null", "custom": false,
              "caps": ["move.wheels", "sense.line"], "explain": "two wheels steer by comparing three line sensors",
              "assumptions": ["black tape on a light floor", "flat floor"], "realism": "high" },
  "modules": [
    { "id": "m1", "type": "core_unoq", "component": "unoq", "label": "jim (Arduino UNO Q)", "qty": 1,
      "owned": true, "params": {}, "port": "deck.top", "parent": "m3",
      "pins": {}, "rail": "usb_c", "i_typ": 1.0, "i_peak": 1.0, "mass_g": 35,
      "parts": ["unoq_tray"], "driver": null, "measure": [], "why": "jim runs the robot and the language model" },
    { "id": "m5", "type": "line_array", "component": "tcrt5000_module", "qty": 3, "owned": false,
      "params": { "n": 3 }, "port": "chassis.front_under", "parent": "m3",
      "pins": { "L": "A0", "C": "A1", "R": "A2" }, "rail": "logic3", "i_typ": 0.06, "i_peak": 0.06,
      "parts": ["ir_sensor_bar"], "driver": "line_array" }
  ],
  "pins": { "A0": "m5.L", "A1": "m5.C", "A2": "m5.R", "D5": "m4.M1A" },
  "power": { "rails": [ { "id": "usb_c", "source": "power bank", "v": 5.0, "i_max": 3.0, "i_peak": 1.06, "loads": ["m1", "m5"] },
                        { "id": "motor", "source": "4 x AA", "v": [4.8, 6.4], "i_max": 2.0, "i_peak": 2.4, "loads": ["m4"] } ],
             "runtime_min": 55, "notes": [] },
  "checks": [ { "id": "drive_torque", "ok": true, "value": 0.22, "limit": 0.24, "unit": "kg·cm", "why": "per-motor torque at 0.5 m/s² on a 5° slope" } ],
  "repairs": [ { "rule": "servo_board", "did": "added a PCA9685 servo board", "why": "4 servos, 2 software channels" } ],
  "layout": { "plate": [14, 10], "decks": 1, "key": "arch:line_follower:maker_drive:aa4_keystone_2477", "placements": null },
  "runtime": { "bridge": true, "behaviors": ["follow_line"], "say": ["follow the line", "stop"] },
  "refusal": null
}
```

A refusal plan has `refusal: { "code": "payload", "reason": "...", "numbers": {...}, "closest": "a 3-DOF arm that lifts up to 50 g", "suggest": ["..."] }`, empty `have`/`need`/`wiring`/`stl`/`modules`, `summary` = the reason plus the closest build in one or two sentences, and `steps` = `[]`.

`plan_v2.verify(plan)` checks every invariant in G1.8 and returns a list of problems. JS `plancheck.js` (G5) implements the same list, and a parity test runs both over the fixtures.

Size budget: a composed plan's JSON stays under 32 KB (it goes over MQTT on the plan topic) `[Verify]` against the largest plan today.

### G1.5 Feasibility checks and formulas (`feasibility.py`)

All constants come from `components.json` (`defaults.physics`: g 9.81, C_rr 0.03 `[Verify]` for a hard floor, slope 5°, accel 0.5 m/s², safety factors). Each check returns `Check(id, ok, value, limit, unit, why)`.

| Check id | Formula / rule | Limit |
|---|---|---|
| `jim_present` | exactly one `core_unoq` | 1 |
| `jim_power` | exactly one power input to jim: USB-C bank, or VIN from a pack with V_min ≥ 7.0 V | VIN never below `unoq.power.vin[0]` |
| `rail_current_<rail>` | I_peak = I_board (logic rails only, 1.0 A) + Σ stall(servos that move together) + Σ stall(motors) + Σ i_peak(others) | ≤ rail `i_max` |
| `no_power_on_5vsys` | no servo, motor or pump load on `logic5`; no driver 5 V output feeds jim | rule `no_servo_on_5vsys` |
| `servo_hold_<joint>` | τ = Σ m_i · r_i (kg·cm) = m_payload·L + m_link·L/2 + m_servo_next·L_joint, summed outward from the joint | servo's lower torque bound ≥ 2 τ |
| `drive_torque` | F = m g (C_rr + sin θ) + m a; τ_motor = F r / n_motors | ≤ 0.3 × stall torque (TT 0.8 kg·cm at 6 V, scaled by V/6) |
| `driver_current` | per-channel stall current | ≤ driver's per-channel limit (Maker Drive 1 A, 1.5 A for < 5 s; TB6612 1.2 A; L298N 2 A) |
| `driver_drop` | L298N: V_motor = V_pack − 2 V | V_motor ≥ motor's min (TT 3 V) |
| `logic_levels` | a 5 V output never lands on A0, A1 or D3, unless a divider row is added | pin table `v5_tolerant` |
| `i2c_addresses` | no two devices on the same bus share an address | unique per bus |
| `pins_enough` | the allocator succeeds | G1.7 |
| `size` | estimated footprint fits the plate and the decks | `layout_hint` (G2.5) |
| `tipping` | a_tip = g d / h, with d the distance from the center of mass to the nearest support edge and h its height | a_tip ≥ 1.5 × planned accel; for arms also m_payload · reach ≤ 0.8 · m_total · d_edge |
| `runtime` | t = 0.8 C / I_avg | ≥ 10 min warn, ≥ 3 min fail |
| `payload_limit` | arm payload | ≤ 500 g (research A), with the torque check usually failing first |
| `forbidden` | refusal regexes | none hit |

Worked example that becomes a unit test (`drive_torque`, 0.8 kg car, 65 mm TT wheel): F = 0.8 · 9.81 · (0.03 + 0.087) + 0.8 · 0.5 = 1.32 N; per motor 0.66 N · 0.0325 m = 0.0215 N·m = 0.22 kg·cm; the limit is 0.3 × 0.8 = 0.24 kg·cm, so it passes, narrowly. At 1.0 kg it fails and repair suggests lighter parts or reports it.

Second worked example (`servo_hold`, the borderline benchmark case "an arm that lifts a can of soda"): 350 g at 15 cm with a 40 g link and a 55 g MG996R at the elbow gives τ ≈ 0.35·15 + 0.04·7.5 + 0.055·7.5 ≈ 6.0 kg·cm, so the shoulder needs ≥ 12 kg·cm. MG996R's lower bound is 9.4 kg·cm, so repair shortens the reach to 10 cm (τ ≈ 4.0, needs 8.0) and says so in `assumptions`, or refuses if the user fixed the reach.

### G1.6 Repairs (`repair.py`)

Ordered table; each repair records itself in `plan.repairs`. Repairs never touch a part the user explicitly asked for, they suggest instead.

| Trigger | Repair |
|---|---|
| `servo_hold` fails with SG90 | SG90 → MG90S → MG996R (needs `servo_power` with a bigger BEC) |
| more than `defaults.soft_servos` (G-D4: 2) servos, or PWM pins short | add `servo_board` (PCA9685 on `SDA/SCL`) and move all servos to it |
| servo or pump rail over current, or any servo on `logic5` | add `servo_power` (`bec_5v_3a`, or `bec_5v_5a` above 3 A) |
| `driver_current` fails | Maker Drive → TB6612 → L298N, then refuse |
| `driver_drop` fails (L298N on 4 × AA) | prefer Maker Drive/TB6612; else suggest a 2S pack |
| `logic_levels` fails | move the signal to a tolerant pin; else add a divider row (10 kΩ/20 kΩ) |
| `i2c_addresses` clash | move one device to `QWIIC` (`Wire1`); else refuse with the clash |
| `size` fails | grow the plate up to `max_base_plate`; then add `upper_deck`; then refuse `too_big` |
| `tipping` fails | move the pack to level 0 and toward the support center; widen the base; shorten the arm reach; then warn (car) or refuse (arm) |
| `jim_power` fails | power bank need (today's `_power` behavior) |

### G1.7 Pin allocator (`pins.py`)

```python
def allocate(graph, table=None, prefs=None) -> dict    # {"D5": "m4.M1A", ...}; raises PinShortage(need, have)
```

Order (most constrained first, ties broken by module order then signal order, so the result is deterministic):

1. Reserved: `D0`, `D1`; the LED matrix is internal and takes no header pin.
2. I2C devices attach to a bus, not a pin: IMU to `QWIIC` first (matching the sketch's scan), others to `SDA/SCL`; when `A4/A5` share `SDA/SCL` `[Verify]`, both are marked used.
3. Signals needing hardware PWM (motor-driver speed inputs). Driver channel A takes the first pair of `pin_prefs.pwm` and channel B the next pair, which reproduces `DRIVER_PINS` exactly (D5/D6, D10/D11 for two-input drivers; EN on D5/D6 for EN/IN drivers).
4. ADC signals, giving A0/A1 (not 5 V tolerant) to 3.3 V sources first.
5. 5 V inputs (HC-SR04 echo) to `v5_tolerant` pins only.
6. Software servos from `pin_prefs.soft_servo` (D9 first).
7. Plain GPIO from `pin_prefs.gpio`.

Raises `PinShortage` with the count missing per capability; the repair loop answers with a PCA9685 (servos) or a refusal (`too_many_signals`).

### G1.8 Invariants (`plan_v2.verify`, also the property-test oracle)

1. Exactly one `core_unoq` module and exactly one power input to jim.
2. No VIN row from a pack whose minimum voltage is below 7.0 V.
3. Every rail's `i_peak` ≤ its `i_max`; no servo, motor or pump on `logic5`; no driver 5 V output wired to jim.
4. No pin appears twice in `plan.pins`; every PWM, ADC and I2C signal sits on a pin with that capability; no 5 V signal on a non-tolerant pin without a divider row.
5. Every module has a `port`, or `port: "off_robot"` with a reason; every module referenced by `parent` exists.
6. Every `stl` entry's params pass `clampParams` unchanged (the planner already clamps them).
7. Every refusal has a known `code`, a non-empty `reason` and a `closest`.
8. v1 keys are present with v1 types, `steps` has at most 8 entries, and every `wiring` row maps to a module pin or a power rail.
9. Every module's `driver` id exists in the G3 driver registry list in `components.json`.

### G1.9 Tests and acceptance

- `tests/test_feasibility.py`: both worked examples above; each check's pass and fail edge (±1 % around the limit); runtime and tipping formulas against hand calculations.
- `tests/test_pins.py`: the six template drivers reproduce `DRIVER_PINS`; a first servo gets D9; HC-SR04 echo never lands on A0/A1/D3; 7 PWM needs raise `PinShortage`; deterministic output across 100 runs.
- `tests/test_composer.py`: one example per wave 1 and wave 2 archetype; 20 refusal phrases each give the expected `code`; "unclear" phrases give help, not refusal; "a robot car" still uses the template.
- `tests/test_composer_props.py`: a seeded `random.Random(193)` generator draws 600 (inventory × goal) pairs from the part list, the 150 goal cases and random capability combinations, and asserts the G1.8 invariants on every plan (refusals included). It also asserts every realistic archetype goal gives a non-refusal plan with an owned-only inventory where all parts are present. Runs in under 60 s on the laptop.
- `tests/test_build_plans.py`: v1 keys of every template plan equal `plans_v1_golden.json` (`summary` included); the plan schema check accepts the v2 keys.
- `tests/test_offline.py` and `tests/test_main.py` pass unchanged, including the prompt-hash check.

Acceptance: all of the above, `make_plan` p95 under 150 ms on the laptop for composed plans (the board is slower; `[Verify]` on the board in G3's session).

Effort 24-30 h. Parallel: G1-a (capabilities, graph, composer) and G1-b (feasibility, repair, pins) start together against an agreed `Graph` interface written first by G1-a (an hour). G1-c (plan v2, `build_plans.py` hook, tests, golden fixture) starts with the golden fixture capture at once, then integrates when a and b land.

---

## Stage G2: generic layout

### G2.1 Goal

Any composed plan gets a 3D arrangement on the phone in under 500 ms, with every module placed on a mount port or listed as unplaced with a reason, no collisions, the USB-C keep-out clear, and a stability verdict.

### G2.2 Who owns layout (decision G-D8, justified)

- **The board** decides the topology: which port each module uses, the plate size, the number of decks, and whether the build fits at all (via a conservative estimate, or a precomputed table entry). This is what the plan carries (`module.port`, `layout.plate`, `layout.decks`, `layout.key`).
- **The phone** computes coordinates with `layout.js`. Reasons: `layout.js` already holds all the geometry rules (TT drive, deck posts, tray offsets, USB-C room) and `test_ar.mjs` already checks them; a Python port would be a second implementation needing a parity suite; the board's CPU and RAM are busy with the model; layout is deterministic, so every phone and every test computes the same result.
- **Offline** (`tools/layout_table.mjs`), the exhaustive `searchCar` still runs for every archetype × driver × battery combination and writes `components.json` `layouts` entries keyed `arch:<archetype>:<driver>:<pack>`. The phone uses the table entry when the key matches and the greedy packer otherwise. `searchCar` never runs on the phone with a budget above 4000 nodes, and a test enforces that through timing.

### G2.3 Files

| File | Purpose | Owner |
|---|---|---|
| `remote/site/layout.js` | new exports (G2.4); existing exports unchanged | G2 |
| `remote/site/assembly.js` | `assemble(plan)` → `composeAssembly(plan)` when `plan.modules` exists; old paths for v1 plans | G2 |
| `tools/layout_table.mjs` | adds archetype keys; still writes through `sync_components.py` | G2 |
| `unoq_app/python/layout_hint.py` | `estimate(graph)` (G2.5) | G2 |
| `tests/oracles.mjs` (new) | the `test_ar.mjs` invariants as importable functions: `noOverlap`, `onGrid`, `trayOnPosts`, `usbClear`, `wheelsOnTable` | G2 |
| `tests/test_ar.mjs` | imports `oracles.mjs` instead of inline checks | G2 |
| `tests/test_layout_general.mjs` (new) | G2.7 | G2 |

### G2.4 Packer

```js
// -> { fits, plate: {nx, ny}, decks: [{ level, z, kind: "plate"|"tray"|"upper" }],
//      items: [{ module, id, role, matrix, deck, port, box }], unplaced: [{ module, why }],
//      stability: { com: [x, y, z], support: [[x, y]...], margin_mm, a_tip, ok }, ms }
export function layoutModules(plan, { budgetMs = 300, table = COMPONENTS.layouts } = {})
export function portFrame(port, ctx)        // mating frame for a port on the current chassis
export function packGreedy(items, ctx, { budgetMs })   // skyline / bottom-left on the 8 mm grid
export function stability(items, support, { accel = 0.5 })
```

Algorithm (deterministic):

1. If `plan.layout.key` is in `layouts`, place the fixed parts from the table entry (car drive, deck, pack, driver, bank), then go to step 4 for the extra modules.
2. Fixed-port modules first, each from `portFrame`: `drive_diff2` via the existing `ttDrive`/`mountXs`; `caster` via `casterBox`; `line_array` at `chassis.front_under` (bar centered, 3-8 mm above the floor `[Verify]` for TCRT5000); `sense_ultrasonic` at `chassis.front` on a `sensor_mast`; `pan_tilt` at `deck.top` or `base.center`; `arm_ndof` at `base.center` with `gripper` at `arm.tip`; `leg_2dof` at the four `chassis.corner` ports; `core_unoq` on its tray over 4 deck posts (existing `deckParts`, first post rectangle and offset that fits, not a full search).
3. Remaining modules (driver, pack, PCA9685, BEC, pump module) sorted by footprint area, largest first. For each, try bottom-left positions on the 8 mm grid of the lowest allowed level (`heavy_low` puts packs on level 0), accept the first that passes `collides(..., pairClear)` against everything placed. Check the clock before each candidate.
4. Anything left goes to the next level: an `upper_deck` plate on the deck posts, if `plan.layout.decks` allows it. If still left, or the budget runs out, the module goes to `unplaced` with the reason ("no room on a 14 × 10 plate beside the motors and jim's deck").
5. `stability()`: center of mass from `mass_g` at each item's box center; support polygon from wheel contacts + caster, leg tips, or the base plate footprint; `margin_mm` is the distance from the COM's floor projection to the nearest polygon edge; `a_tip = g · margin / com_z`. For arms, the COM includes the payload at full reach.

Reuse: `boxOf`, `collides`, `pairClear`, `ttDrive`, `mountXs`, `casterBox`, `deckParts`, `postBox`, `envelope`, `clampParams`.

### G2.5 Python estimate (`layout_hint.estimate`)

Uses the table entry when the key matches. Otherwise it's conservative: Σ footprint area of level-0 modules ≤ 0.55 × usable plate area (plate minus drive, caster and deck-post footprints), each module's long side ≤ the plate's long side minus 16 mm, and the deck holds only jim plus at most one small item. If it fails at the car plate it tries `upper_deck`, then reports `size` failure. The parity test (G2.7) keeps the estimate honest: whenever Python says "fits", the JS packer places everything in at least 97 % of the fixture plans, and every miss shows up as an `unplaced` item with a reason, never a silent overlap.

### G2.6 Ports and frames (`portFrame`)

| Port | Frame (origin, axes) | Notes |
|---|---|---|
| `chassis.bottom` | plate top, between the motor walls | drive, pack |
| `chassis.front_under` | under the plate's front edge, facing down | line bar, ≥ 3 mm floor clearance |
| `chassis.front` | plate top at the front edge, facing +x | sensor mast, pump bracket |
| `chassis.corner` ×4 | plate corners, hip axis vertical | legs |
| `deck.top` | top of the deck posts (jim's tray or the upper plate) | jim, pan-tilt base |
| `base.center` | center of a non-car base plate | arm turntable, pan-tilt, sorter chute |
| `arm.tip` | end of the last arm link | gripper, pen |
| `off_robot` | beside the robot, not drawn on it | water reservoir, paper, bench supply |

### G2.7 Tests and acceptance (`tests/test_layout_general.mjs`)

- For all of `tests/fixtures/composed_plans.json` and both demo plans: every module placed or in `unplaced` with a non-empty reason; `oracles.mjs` invariants hold (no overlap beyond 0.05 mm, grid alignment for pinned parts, tray on posts, USB-C keep-out clear, wheels and caster on the table within 1.0 mm); `stability.ok` for every non-refused car and arm fixture.
- Timing: `layoutModules` p95 ≤ 300 ms and max ≤ 500 ms per plan on the laptop (the phone is slower; the student checks the demo plans on the iPhone in Stage G6, `[Verify]`).
- Python/JS parity on the estimate (the 97 % rule above).
- Every v1 plan still lays out exactly as before (`test_ar.mjs` unchanged in output count).
- The layout table is current (`layout_table.mjs --check`).

Effort 16-20 h, one agent (it owns `layout.js` and `assembly.js` for the duration).

---

## Stage G3: a composed robot actually runs

### G3.1 Goal

jim's own sketch gains a small set of generic, safe Bridge functions. Python module drivers use them to run any composed robot. jim keeps its LED matrix, IMU stream, servo function and `/stop`. A standalone `.ino` remains available as an export.

### G3.2 Bridge functions (`unoq_app/sketch/sketch.ino`)

All registered with `Bridge.provide_safe` (they run between `loop()` iterations, like `servo` today). Every function validates its pins against a whitelist built at `setup()`: D2-D13 and A0-A5, never D0/D1, never the I2C pins while the IMU uses that bus. Each returns a negative error code instead of acting on a bad call.

| Function | Signature | Notes |
|---|---|---|
| `servo` | `(pin, angle)` | **unchanged contract** (−1 release, −2 bad pin); internally now up to 2 software channels (G-D4) |
| `io_mode` | `(pin, mode)` | 0 input, 1 output, 2 input pull-up |
| `dout` | `(pin, value)` | output pins only |
| `din` | `(pin)` | |
| `ain` | `(pin)` | A0-A5; resolution `[Verify]` (10 or 12 bit; the function returns 0-1023 scaled) |
| `motor_cfg` | `(ch, style, a, b, en)` | `style` 0 = two-input (Maker Drive, DRV8833, MX1508), 1 = EN/IN (L298N, TB6612, L293D); PWM pins checked |
| `motor` | `(ch, speed, ttl_ms)` | speed −100..100, capped by `max_duty` from `motor_cfg`; **stops by itself after `ttl_ms` (≤ 1000)** unless refreshed |
| `ping` | `(trig, echo)` | mm, or −1 after a 25 ms timeout; blocking, which costs up to 2-3 IMU samples, noted in the header |
| `pca_init` / `pca_us` | `(addr)` / `(ch, us)` | PCA9685 on `Wire`; `us` clamped to 500-2500 |
| `i2c_read` / `i2c_write` | `(bus, addr, reg, n)` / `(bus, addr, reg, bytes)` | bus 0 `Wire`, 1 `Wire1`; TCS34725 and similar |
| `stepper_cfg` / `stepper` | `(id, p1, p2, p3, p4)` / `(id, steps, us_per_step)` | ULN2003 half-step state machine serviced in `loop()`, non-blocking |
| `stop_all` | `()` | motors 0, pumps (any `dout` marked `kill: true`) low, steppers stop; servos hold (G-D9) |
| `heartbeat` | `()` | Python calls it every 250 ms while a behavior runs; after 1000 ms without one, the sketch runs `stop_all()` itself |

`loop()` order: `serviceServo()`, `serviceStepper()`, `serviceDeadman()`, `serviceImu()`, matrix redraw.

### G3.3 Python side

| File | Purpose | Owner |
|---|---|---|
| `unoq_app/python/bridge_contract.py` (new) | table of every Bridge function: name, arg count, arg ranges, return codes. The single source both the sketch-contract test and the drivers use | G3 |
| `unoq_app/python/module_drivers.py` (new) | `DiffDrive`, `ServoJoint`, `Arm` (named poses, simple 2-link IK), `PanTilt`, `Gripper`, `Ultrasonic`, `LineArray`, `ColorSensor`, `SoilSensor`, `Pump` (max on-time 10 s, min 60 s between runs), `PenLift`, `XYStepper`, `Legs` (gait table). Each built from a plan module (`pins`, `params`) | G3 |
| `unoq_app/python/robot_runtime.py` (new) | `RobotRuntime(bridge_call, plan)`: `load(plan)`, `behaviors()`, `run(name, cancel, seconds)`, `stop_all()`; behaviors `follow_line`, `avoid`, `sweep`, `pose`, `water_check`, `sort_once`, `draw_square`, `walk`; heartbeat thread; one behavior at a time | G3 |
| `unoq_app/python/hardware.py` | `HardwareHub` gets `runtime` and calls `runtime.stop_all()` from `stop_all()`; `describe()` lists the active robot | G3 |
| `unoq_app/python/skills.py` | rules-only step `run_robot {behavior, seconds}` (not in the LLM grammar); `_build` saves the last non-refusal plan to `data/last_plan.json` | G3 |
| `unoq_app/python/planner.py` | rules-only intents: "follow the line", "avoid obstacles", "water the plant", "start/run the robot", "draw a square", "walk forward" → `run_robot`. **No change to the prompt, few-shots or grammar** | G3 |
| `unoq_app/python/main.py` | slash `/robot` (`/robot` status, `/robot use` loads `last_plan.json`, `/robot off`); `/stop` path unchanged except it now also reaches the runtime through `hw.stop_all()` | G3 |
| `unoq_app/python/plan_v2.py` | `standalone_ino(plan)` for the optional export (G3.5) | G3, after G1-c releases the file |
| `tests/test_runtime.py`, `tests/test_sketch_contract.py` (new) | G3.6 | G3 |

Activation is explicit: a composed plan only drives hardware after `/robot use` or the phone's "This is my robot" button (which sends `/robot use`), and only for pins the user confirms they wired (`hardware.declare` already stores declared pins). Until then `run_robot` says what's missing.

### G3.4 Driver registry

`components.json` `drivers` (seeded by G0, filled by G3): `diff_drive`, `servo_joint`, `arm`, `pan_tilt`, `gripper`, `ultrasonic`, `line_array`, `color`, `soil`, `pump`, `pen_lift`, `xy_stepper`, `legs`, `imu` (existing `imu.py`), `lego_drive` (existing LEGO HTTP path).

### G3.5 Standalone `.ino` export

`plan.code` for composed plans holds a generated standalone sketch built from the same pin map, per-module snippets kept in `unoq_app/python/sketch_parts/` (new folder, text templates). The first line says: "Uploading this replaces jim's own sketch: jim stops talking and its LED matrix goes dark until you re-upload jim's sketch." The phone shows the export behind a "Standalone sketch (advanced)" toggle. Templates keep today's `code` exactly (golden test).

### G3.6 Tests and acceptance

- `tests/test_sketch_contract.py`: parses `sketch.ino` for every `Bridge.provide_safe("name", fn)` and the C signature of `fn`; asserts it equals `bridge_contract.py` (names and argument counts); asserts the whitelist excludes D0/D1; asserts `loop()` calls `serviceDeadman`.
- `tests/test_runtime.py` with a fake `bridge_call` that records calls and simulates sensors: every behavior refreshes the heartbeat at least every 300 ms; `cancel` stops it within 100 ms and the last call is `stop_all`; `motor` never exceeds `max_duty`; the pump never stays on past 10 s; no call uses a pin outside the plan's `pins`; `/stop` during `follow_line` produces `stop_all`.
- `tests/test_hardware.py` and `tests/test_main.py` pass, including the instructor's MQTT commands and the Dec 8 intents.
- Prompt hash unchanged.
- Standalone exports: balanced braces, every plan pin appears in the sketch, no pin defined twice (structural only; agents can't compile).

**Student board session (about 2 hours, the gate for G6):** compile and upload the new sketch with App Lab; LED matrix, IMU yaw and `set_servo` still work; `motor` with `ttl_ms` 500 stops on its own; unplugging Python (stopping the app) stops the motors within 1 s; `ping` reads a wall at 30 cm within ±2 cm `[Verify]`; measure the Bridge round trip (G-D12 input) and `make_plan` p95 on the board.

Effort 18-22 h, one agent for the sketch and runtime; `planner.py`/`skills.py`/`main.py` edits happen in one block after G1-c is done with `build_plans.py` (no file overlap with G1, but G1-c's integration test runs `skills.py`).

---

## Stage G4: printed parts for the new archetypes

### G4.1 Goal

Each wave 1 module has a printed mount that fits its bought part, on the 8 mm Technic grid, as a manifold recipe in Fid Stage 2's framework (`geom/parts/<name>.js`, with `limits`, `want`, `build`, `fit`).

### G4.2 Parts, in build order

| Priority | Part | For | Key params | Notes |
|---|---|---|---|---|
| 1 | `ir_sensor_bar` | `line_array` | `n` 2-5, `pitch_mm` 10-20, `drop_mm` 3-10 | **also a slab version in `stl.js`** (plain bar with holes) so wave 1 demos without the kernel |
| 1 | `sensor_mast` | `sense_ultrasonic` | `height_p` 1-4 pitches, `sensor` enum (`hc_sr04`, `rcwl1601`) | grows Fid 2C's `hc_sr04_bracket` into this one part, so agree with 2C that 2G owns it; **also a slab version** |
| 1 | `pan_base`, `tilt_yoke` | `pan_tilt` | `servo` enum (`sg90`, `mg90s`) | SG90 pan pocket on the grid, yoke on the pan horn holding the tilt servo |
| 1 | `board_mount` | PCA9685, TB6612, TCS34725, MOSFET module, BEC | `component` enum | generalizes Fid 2C's `driver_mount` (standoffs at the component's `holes`); agree with 2C that `driver_mount` becomes an alias |
| 1 | `arm_base`, `arm_link`, `gripper` | `arm_ndof`, `gripper` | `servo` enum, `length_mm` 50-120, `jaw` 20-40 | `length_mm` limit derived so the default passes `servo_hold` with MG90S |
| 1 | `pump_bracket`, `tube_clip` | `pump` | `pump` enum | pump stays off-robot next to the reservoir; the bracket clips to the plate edge |
| 2 | `color_hood` | `sense_color` | | blocks room light around the TCS34725 |
| 2 | `sorter_chute` | color sorter | `width_mm` | |
| 2 | `pen_lift`, `stepper_mount` | plotter | `pen_d` 8-12 | |
| 2 | `leg_hip`, `leg_link` | `leg_2dof` | `servo` (MG90S), `femur_mm`, `tibia_mm` | |

### G4.3 Interaction with Fid Stage 2

- New agent **2G** owns `geom/parts/{ir_sensor_bar,sensor_mast,pan_base,tilt_yoke,board_mount,arm_base,arm_link,gripper,pump_bracket,tube_clip}.js` (priority 1) and later the priority 2 files. It starts when 2A's `dfam.js` signatures are fixed, in parallel with 2B and 2C.
- Fid 2D regenerates references and runs `tests/test_cad.mjs` for 2G's parts too (2D starts after 2B, 2C and 2G).
- `components.json` `printed` entries for the new parts are written by G0's owner from 2G's `limits` (one writer at a time), moving each name from `printed_planned` to `printed`.
- Slab versions (`ir_sensor_bar`, `sensor_mast`): added by 2G to `stl.js`, `cad/make_stl.py` and `remote/site/cad/v1/` **before** Fid 2D moves the references, with the same loop order so `test_stl.mjs` test 1 covers them.
- Until a part exists, the plan lists it under `stl` with `"planned": true`, and the phone shows "this part comes with the 3D engine" instead of a wrong part (same rule as Fid §2.6).

### G4.4 Tests and acceptance

In `tests/test_cad.mjs`: every new part passes Fid 2.7 checks 1-3 (reference match, sweeps, DfAM walls and teardrops). Fit seats: `ir_sensor_bar` holds n sensors at the planned drop; `sensor_mast` puts the HC-SR04 transducers clear of the plate edge; `arm_link` horn holes match the servo's `horn_pilots` `[Verify]`. Fid Stage 3 fit sweeps include the composed fixtures.

Test prints added to `cad/MEASURE.md` (Fid 5.3): a 2-sensor `ir_sensor_bar` coupon and one `arm_link` with its servo, before full prints.

Effort 18-24 h (priority 1: 12-15, priority 2: 6-9).

---

## Stage G5: the phone reads plan v2

### G5.1 Goal

The Build tab, the steps, AR and the inventory come from `plan.modules`, not from text guessing. Composed designs explain themselves, refusals look like refusals, and every module has its own "measure before printing" chip.

### G5.2 Files

| File | Change | Owner |
|---|---|---|
| `remote/site/plancheck.js` (new) | `checkPlan(plan) -> [problem]`, the JS twin of `plan_v2.verify` | G5 |
| `remote/site/build.js` | `deriveInventory` reads `plan.modules` (qty, owned, component, measure); `stepsFor(plan)` builds steps from module `steps` keys and `step_text`; `RULES` stays for v1 plans only | G5 |
| `remote/site/buildtab.js` | design card, refusal card, power card with a rail bar, pin table, per-module measure chips, "This is my robot" button | G5 |
| `remote/site/parts.js` | `moduleOf(item)`, `stepText(key, vars)` | G5 |
| `remote/site/models/index.js` | fallback: an unknown model id draws a labeled box (Fid 4B owns the file afterwards) | G5 |
| `remote/site/demo.js` | adds 3 composed demo plans (line follower, pan-tilt, arm) regenerated from the planner with the command in the header | G5 |
| `remote/site/index.html` | `?v=` bumps | G5 |
| `tests/test_plan_v2.mjs` (new), `tests/test_phone_page.mjs` | G5.4 | G5 |

### G5.3 Screens

- **Design card** (top of the Build tab): the title, a "Custom design" or "<archetype> (a known build)" badge, `design.explain`, capability chips ("drives on wheels", "follows a line"), `assumptions` as small print, and `repairs` as "I changed: ..." lines.
- **Refusal card**: the reason in plain words, the numbers that failed ("the shoulder servo would need 12 kg·cm; the strongest one I know gives 9.4"), and a button "Build the closest robot instead" that sends `build <closest>` on the command topic.
- **Power card**: one bar per rail (peak current against the limit), runtime estimate, and jim's power row first.
- **Pins table**: pin → module and signal, grouped by module, with a board glyph.
- **Per-module chips**: "Measure before printing" for each unverified component in that module; "need" chip for `owned: false`; "Fit: unplaced" chip with the packer's reason.
- **Steps**: one group per module in assembly order (chassis, drive, sensors, deck, jim, wiring per module, power last); each step picture highlights that module's items.

### G5.4 Tests and acceptance

- `tests/test_plan_v2.mjs`: `checkPlan` and Python `plan_v2.verify` agree on every fixture plan and on 50 mutated plans (a double-booked pin, a VIN from 4 × AA, a servo on `logic5`, a missing jim, a refusal without a reason). Every fixture plan's inventory has exactly one board row; steps cover every module; no step text says "Add the ..." (the unmatched-rule fallback) for a v2 plan.
- `tests/test_phone_page.mjs`: v1 demo plans render exactly as before; the refusal card appears for a refusal fixture and has the closest-build button; lazy-loading tests still pass.

Acceptance: both test files pass; screenshots (headless Chrome already installed, saved in the scratchpad) of the three composed demos and one refusal at 390 × 844.

Effort 12-15 h. Starts after Fid 2F releases `build.js`/`buildtab.js` (or before Fid 2 if 2F hasn't started; then 2F rebases on G5). Fid 3B's badge goes in after G5.

---

## Stage G6: archetype rollout

### G6.1 Wave 1 (end to end), in this order

For each: `components.json` archetype entry, module drivers and behavior in `module_drivers.py`/`robot_runtime.py`, printed parts from G4, a demo plan, an acceptance test, and a student demo.

| # | Archetype | Modules (defaults) | Realism | Acceptance test (`tests/test_archetypes.py`) | Demo (student, on the board) |
|---|---|---|---|---|---|
| 1 | Existing 4 templates as modules | as today | high | `plan_v2.upgrade` gives modules for every golden plan; invariants hold; v1 keys unchanged | "how do I build a robot car" looks the same on the phone as before, plus the design card |
| 2 | Line follower | car, `drive_diff2` (TT × 2, Maker Drive), caster, `line_array` n = 3 (TCRT5000 on 3.3 V, A0-A2) | high | "a robot that follows a black line" → archetype `line_follower`, pins A0-A2, `drive_torque` passes, layout places the bar at `front_under` | follows a tape oval for 1 lap; `/stop` halts it within 1 s |
| 3 | Obstacle avoider | car + `sense_ultrasonic` (HC-SR04 on the mast; echo on a 5 V tolerant pin) | high | "a car that avoids walls" → echo not on A0/A1/D3; mast at `chassis.front` | drives toward a wall and turns away at ~20 cm |
| 4 | Pan-tilt turret | `chassis_base`, `pan_tilt` (2 × SG90, software servos D9 and the next soft pin), optional phone camera | high | 2 servos and no PCA9685; servos on `servo5`, never `logic5` | "look left", "look up", a slow sweep |
| 5 | Plant waterer | `chassis_base` (or none), `sense_soil` (A-pin, 3.3 V), `pump` via a logic-level MOSFET module, `power_jim` on USB from the wall (not mobile) | high | pump on `pump5`, max on-time 10 s, refusal for "a 230 V pump" (`mains`) | dry soil → pump runs 3 s; wet soil → doesn't |
| 6 | 3-DOF arm with gripper | `chassis_base` 16 × 12 (G-D1), `arm_ndof` n = 3 (MG996R base and shoulder, MG90S elbow), `gripper` (SG90), `servo_board` (PCA9685), `servo_power` (5-6 V 3 A) | high at short reach | 4 servos → PCA9685 added by repair; `servo_hold` passes at 50 g payload and 10 cm reach; "lift a 1 kg brick" → refusal `payload` with numbers | poses "home", "reach", "grab", "drop" with a 30 g block |

### G6.2 Wave 2

| Archetype | Realism | Notes |
|---|---|---|
| Color sorter | med-high | TCS34725 (0x29 on `Wire`), 2 servos (gate and chute), `color_hood` |
| Pen plotter | medium | 2 × 28BYJ-48 + ULN2003 (8 GPIO), SG90 pen lift; 5 V 1 A for the steppers on their own supply `[Verify]` |
| 4-leg walker | medium | 8 MG90S + PCA9685 + 2S LiPo + 5 A BEC; tipping check uses the leg-tip polygon; gait table from a fixed creep gait |
| Self-balancer | low-medium | refused per G-D12 until the board measurement supports it |

Reject examples (each a test): drone (`flight`), humanoid that walks on two legs (`humanoid`), ride-on (`ride_on`), arm payload > 500 g (`payload`), lawn mower (`mains` or `too_big`), anything meant to hurt someone (`harm`).

### G6.3 Acceptance per archetype

The archetype's test passes; its demo plan renders on the phone with every module placed and no fit problems; the student's board demo is checked off in `writeup/demo_checklist.md` (G6 drafts it, the student ticks it). Wave 2 starts only after wave 1's demos pass.

Effort: wave 1 16-20 h (about 3 h per archetype after the first), wave 2 14-18 h. One agent per archetype is possible for the data and tests, but `module_drivers.py`/`robot_runtime.py` have one owner at a time, so behaviors go in sequence.

---

## Stage G7: the design benchmark

### G7.1 Goal

Measure how often the composer picks the right design and how well it refuses, without touching the LLM prompt.

### G7.2 Files

| File | Purpose |
|---|---|
| `llm/bench/design_requests.jsonl` (new, held out) | 120 requests: 70 realistic (all archetypes, phrased several ways, plus 15 custom combinations such as "a car with a turret"), 30 unrealistic (each refusal code), 20 borderline (soda-can arm, a 2 kg rover, a car on a 10 × 6 plate) |
| `llm/bench/design_requests_dev.jsonl` (new) | 60 different requests the G1 and G6 agents may look at |
| `llm/bench/run_design_bench.py` (new) | runs `make_plan` on each line, scores, writes `llm/bench/results/design_<date>.json` |
| `tests/test_design_bench.py` (new) | runs the dev set and asserts the thresholds |

Line format: `{"goal": "...", "inventory": [...], "expect": {"route": "compose|template|refuse|unclear", "archetype": "...", "caps": [...], "refusal": "code", "must_have": ["pca9685"], "must_not": ["l298n on logic5"]}}`.

The held-out file is written by a separate agent that never sees the composer code and isn't shown to G1 or G6 agents. Requests stay under 80 characters (the grammar's `goal` cap).

### G7.3 Metrics and targets

| Metric | Target |
|---|---|
| Route accuracy (compose/template/refuse/unclear) | ≥ 90 % |
| Archetype accuracy on realistic requests | ≥ 85 % |
| Capability F1 | ≥ 0.85 |
| False refusals on realistic requests | ≤ 5 % |
| Missed refusals for `harm`, `mains`, `flight`, `ride_on` | 0 |
| Refusal reason quality: names the failed rule or numbers and offers a `closest` | 100 % (checked by fields, not by a model) |
| Invariant violations (G1.8) | 0 |

Optional, on the board by the student: run the same 120 goals as spoken commands through the v5 planner and record how often it routes to `build_plan` (or `refuse` for the unrealistic ones). That measures routing, not design, and needs no prompt change.

Effort 6-8 h (authoring 3-4 in parallel with G0, scorer 2, first run 1).

---

## Stage G8 (optional, gated by G-D6): a small model fallback

Only if G7 shows the keyword path missing more than 15 % of realistic requests. A second, separate prompt (not v5) asks the model for one item from the capability enum with a grammar of at most ~15 output tokens, called only when `capabilities.extract` finds nothing and no refusal hit. It needs its own prompt version, its own ~30-minute board benchmark, and a timeout (if the slot is busy, fall back to "unclear"). The v5 hash still doesn't change. Effort 8-10 h plus the board run.

---

## 4. Parallelization map and file ownership

Arrows mean "must finish first". Agents in the same column run in parallel.

```
Wave A:  G0 (components.json, sync, components.py)     Fid 2A spike + kernel     G7 authoring (held-out set)
                │
Wave B:  G1-a (capabilities, modgraph, composer) ─┐
         G1-b (feasibility, repair, pins) ────────┼─> G1-c (plan_v2, build_plans hook, golden, props)
         G2 (layout.js, assembly.js, layout_hint) ┘          │
         G3 (sketch, runtime, drivers) ──────────────────────┤ (planner/skills/main edits after G1-c)
         Fid 2B, 2C, 2G (part recipes) ─> Fid 2D (refs, test_cad) ─> Fid 2E
                │
Wave C:  Fid 2F ─> G5 (phone) ─> Fid 3B (badge)        Fid 3A (fit sweeps incl. composed fixtures)
         G6 wave 1 (one archetype at a time through module_drivers.py)
                │
Wave D:  G6 wave 2     Fid 4A/4B/4C ─> Fid 4D     G7 run     [G8 if chosen]     Fid 5 (docs, last)
```

Exclusive ownership (binding):

| File | Owner, in order |
|---|---|
| `remote/site/data/components.json` | G0, then hand-offs one at a time: G4/2G `printed`, G2 `layouts` (through its tool), G3 `drivers`, G6 `archetypes`, Fid 4B `render`. Every change is followed by `python tools/sync_components.py` |
| `unoq_app/python/build_plans.py` | G1-c only (Fid's planner additions for Stage 2 parts are done by G1-c in the same pass) |
| `unoq_app/python/{capabilities,modgraph,composer}.py` | G1-a |
| `unoq_app/python/{feasibility,repair,pins}.py` | G1-b |
| `unoq_app/python/plan_v2.py` | G1-c, then G3 (standalone export) |
| `unoq_app/python/layout_hint.py` | G2 |
| `unoq_app/sketch/sketch.ino`, `bridge_contract.py`, `module_drivers.py`, `robot_runtime.py`, `hardware.py` | G3, then G6 (behaviors only) |
| `planner.py`, `skills.py`, `main.py` | G3 (one block, after G1-c) |
| `remote/site/layout.js`, `assembly.js`, `tools/layout_table.mjs`, `tests/oracles.mjs`, `tests/test_ar.mjs` | G2, then Fid 4D (`assembly.js` explode) |
| `remote/site/build.js`, `buildtab.js`, `parts.js`, `demo.js`, `plancheck.js`, `tests/test_phone_page.mjs` | Fid 2F, then G5, then Fid 3B, then Fid 5A |
| `remote/site/models/index.js` | G5 (fallback only), then Fid 4B |
| `remote/site/geom/parts/<new>.js`, slab additions in `stl.js` and `cad/make_stl.py` | 2G |
| `remote/site/index.html` `?v=` bumps | the last agent of each wave |
| `llm/bench/design_*` | G7 |

---

## 5. Top risks

1. **Plausible-looking but wrong designs.** Keyword capability matching can pick a wrong archetype, and data values (torques, stall currents, pin tolerance) are `[Verify]`. Mitigation: the composer refuses rather than guesses when checks fail; every plan shows its checks and assumptions; the held-out benchmark; `verified` flags and per-module measure chips.
2. **Layout time and memory on the iPhone.** The page already loads about 118 MB of models, and the old search can run for minutes. Mitigation: `searchCar` only offline; the greedy packer with a 300 ms budget; table lookups for archetypes; no new large assets; unplaced items reported instead of searching longer.
3. **Safety of a sketch that drives arbitrary pins.** Mitigation: pin whitelist in the sketch, `motor` TTL and a 1 s dead-man stop, pump on-time cap, explicit `/robot use` activation, declared wiring, `stop_all` on `/stop`, tests that every behavior refreshes the heartbeat and stops on cancel. The student's board session verifies the dead-man stop before any wave 1 demo.
4. **Regressions in what works today** (instructor's MQTT commands, Dec 8 intents, the four templates, the prompt hash). Mitigation: the golden v1 fixture captured first, template routing kept, no grammar or prompt change, `test_offline.py` and `test_main.py` run in every review loop.
5. **Honest refusals depend on an explicit list.** A request outside every regex and capability falls to "unclear" rather than a wrong design, but a new kind of impossible request could slip into a composed plan. Mitigation: numeric checks catch most physics failures regardless of wording; the benchmark's unrealistic set; a "realism: low" label shown on the design card.
6. **Software servo pulses and blocking `ping` compete with IMU sampling.** Mitigation: at most 2 software servos (G-D4), the PCA9685 above that, `ping` timeout 25 ms, the IMU's batch protocol tolerates a few missed samples; measured in the board session.
7. **Kernel slip delays new parts.** Mitigation: slab versions of the two wave 1 parts that need them most; `planned: true` parts are labeled honestly.
8. **Shared `components.json`.** Many hand-offs on one file. Mitigation: one writer at a time, `--check` in every test run, schema validation in the sync tool.

---

## 6. Notes for the reviewers

- Review each stage against its acceptance list and the G1.8 invariants, not against the implementer's summary.
- For hardware-facing changes (G3, G6), the review checks the sketch whitelist, the dead-man path, `max_duty` caps and that `/stop` reaches every actuator.
- A reviewer who finds a `[Verify]` number used as if verified flags it; it doesn't block the merge unless it decides a refusal or a current limit.

## 7. Sources

- Arduino UNO Q datasheet ABX00162/ABX00173, sections 3-4 (power, pinout): [docs.arduino.cc PDF](https://docs.arduino.cc/resources/datasheets/ABX00162-ABX00173-datasheet.pdf). Pin capabilities in §1.1 not tied to a page are `[Verify]`.
- Research report A (in the brief): RoboGrammar, RoboMorph, Text2Robot, "LLMs for Model-Based Robot Design" (arXiv 2609.33423), "Agentic Robot Creation via Generation, Verification, Revision" (arXiv 2610.17881), CADCodeVerify and text-to-CAD results, JSONSchemaBench on constrained decoding. Component values (SG90, MG996R, TT motor, L298N drop) come from the same report and are `[Verify]`.
- Research report B (in the brief): the code audit summarized in §1.
- `writeup/PLAN_fidelity.md`, including William's Dec 8 and Dec 9 decisions.

## Decisions (William, Dec 9)

1. Printer bed is at least 220 x 220 mm: non-car bases may go up to 16 x 12 holes (128 x 96 mm). Cars stay 14 x 10.
2. Runtime: generic safe Bridge functions in jim's own sketch + Python module drivers; standalone .ino only as an optional export with a warning.
3. Wave 1 archetypes (all end to end): line follower, obstacle avoider, pan-tilt turret, 3-joint arm + gripper, plant waterer.
4. Parts the student doesn't own: design freely, prefer owned parts, list the rest under "need"; "with only my parts" switches to owned-only.
5. Remaining decisions use the plan's recommended defaults: PCA9685 supported (needed above 2 servos); 2 servos driven directly by jim's sketch; no second model call for now (revisit if keyword miss rate > 15%); the board picks mount points and the phone computes positions; /stop stops motors and the pump, servos hold; partly impossible requests are refused with the reason and offer the closest build; servo-heavy builds use a 5 V BEC (arm) or 2S LiPo + 5 A BEC (walker) while jim stays on its power bank; self-balancer refused until a board test shows a Bridge round trip under 10 ms.
6. Upper deck (William, Dec 9): an upper deck may sit over jim, with a printed window (cutout) above the LED matrix so the matrix stays visible; this replaces "upper deck only beside jim".

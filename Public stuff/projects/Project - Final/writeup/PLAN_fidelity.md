# Plan: the UNO Q as jim's main computer, and printed parts that fit

Project root: `Public stuff/projects/Project - Final` (git root two levels up, branch `Final`).
All paths below are relative to the project root unless they start with `tests/` or `tools/`, which are also under the project root.

This is a plan only. Nothing here has been implemented. Every number tagged `[Verify]` comes from a secondary source or a low-confidence drawing, so the student measures it with calipers before printing (see Stage 0.4 and Stage 5.3).

The output is pattern-based. It may be biased, incomplete or wrong in places, so check the important numbers against the datasheets and the real parts before acting on them.

---

## 0. Ground rules for every implementation agent

Put these rules in every agent brief:

- Do not install, update or remove anything: no `npm`, `npx`, `pnpm`, `yarn`, `pip`, `uv`, `winget` or `corepack`. Node v24 is a portable install in `C:\Users\goldm` whose home folder has its own `node_modules`. Running a package manager in a folder without its own `package.json` damages the Node install. Use only `node <file>` and the existing venv Python (`my_env/Scripts/python`, which has numpy and PIL).
- Don't change shell, git, npm or SSH config, Claude settings or hooks. Make no git commits: William runs commits himself. Give him ready-to-paste commands instead.
- If a guard hook or permission check blocks a command, stop and report. Don't retry, reword the command or route around the block.
- No board, no MQTT, no `tools/deploy.py`.
- Python under `unoq_app/` must stay Python 3.9 syntax (the board runs 3.13). No `match`, no `X | Y` type unions, no `list[int]` at runtime.
- The site is static GitHub Pages for iPhone Safari: no build step, ES modules only, every import carries a `?v=` query. Bump the `?v=` of every changed module and of every importer, then the tags in `index.html`.
- Downloading third-party code (the manifold-3d files in Stage 2) needs William's explicit "yes" first. Vendoring a file is not installing a tool, but it brings outside code into the repo.
- Two agents never edit the same file at the same time. The ownership tables per stage are binding.

Test commands (all existing, no new runners):

```
node tests/test_stl.mjs
node tests/test_ar.mjs
node tests/test_phone_page.mjs
my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_build_plans.py"
my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_offline.py"
```

New test files added by this plan: `tests/test_components.mjs`, `tests/test_components.py`, `tests/test_unoq_model.mjs`, `tests/test_cad.mjs`, `tests/test_fit.mjs`, `tests/test_viewer.mjs`.

---

## 1. Where things stand (short)

From the audit and the code read for this plan:

- `build_plans.py` `KINDS` (lines 34-53) has no UNO Q, power bank, ultrasonic or "unknown part" kind. The UNO Q appears only in wiring text (`"UNO Q D5"`).
- `assembly.js` `car()` draws `jim (Arduino UNO Q)` as a 68.6 x 53.4 x 14 box at the plate front (lines 145-148). It floats on undrawn standoffs, and on the demo 10 x 6 plate (80 x 48 mm) it overhangs by about 2.7 mm a side and runs into both motor walls. `servoArm()` and `row()` draw no board at all.
- `build.js` `deriveInventory` adds "Arduino UNO Q (jim)" only when a piece labelled `jim` was drawn (line 131), so servo, IMU, LEGO and 1-motor plans have no board in the inventory.
- `stl.js` is a 2.5D slab mesher (`slab`, `rotX90`, overlapping separate shells). `test_stl.mjs` test 1 compares `buildPart(name, {})` byte-for-byte (1e-4) against `remote/site/cad/<name>.stl`, which `cad/make_stl.py` writes.
- `LIMITS` in `stl.js` and `PART_LIMITS` in `build_plans.py` are hand-synced copies that `test_build_plans.py` (lines 295-311) checks with a regex.
- Wiring powers the motors from the battery and joins grounds, but nothing powers the UNO Q itself. An untethered robot is impossible.
- Only `unoq_app/` is deployed to the board (`tools/deploy.py`, `APP_DIR`). GitHub Pages serves `remote/site/`. A file shared by planner and page has to exist in both trees.

### 1.1 UNO Q power facts (primary source)

From the Arduino UNO Q datasheet ABX00162/ABX00173, section 3 "Ratings", pages 10-11 ([datasheet PDF](https://docs.arduino.cc/resources/datasheets/ABX00162-ABX00173-datasheet.pdf)):

| Input | Range | Max current | Where |
|---|---|---|---|
| USB-C VBUS | 5 V (4.5-5.5 V) | up to 3 A; it requests only the 5 V / 3 A USB PD profile | USB-C connector |
| VIN (DC IN) | 7.0-24.0 V | not stated | JANALOG `VIN` pin, also JMEDIA |
| 5 V pin (5V_SYS) | 5 V regulated | up to 3 A | JANALOG `+5V`, JMISC, JSPI |

- VIN feeds an on-board buck converter. Its 5 V output and USB-C VBUS are diode-ORed through Schottky diodes onto 5V_SYS (0.35-0.39 V drop at 1-2 A).
- DC IN is reverse-polarity protected (tested at -24 V), but operation is specified only with correct polarity.
- Operating temperature is -10 to 60 °C.

What this means for the plans:

1. A 4 x AA pack (4.8-6.4 V) cannot power the UNO Q through VIN, because the 7.0 V minimum is above the pack's range. The current plans' battery runs only the motors.
2. Untethered options, in recommended order:
   - **A (default): a USB-C power bank** that can supply 5 V / 3 A into the UNO Q's USB-C port, with the existing AA pack for the motors, and grounds joined at the UNO Q GND. This works with every driver and needs no regulator. Risk: some power banks switch off at low load `[Verify]` with the actual bank.
   - **B: one 2S LiPo (6.0-8.4 V)** into VIN and the driver's motor input. Below about 3.5 V per cell the pack falls under the 7.0 V VIN minimum and jim browns out before the pack is empty. TT motors are rated about 3-6 V `[Verify]`, so the sketch caps PWM at about 70 % on 2S.
   - **C: a 5 V / 3 A buck converter** from any 7-24 V pack into the `+5V` pin (5V_SYS). Use it only if the student already owns one. Never connect it while USB-C is also powering the board.
3. Never feed the L298N's onboard 5 V output, or the Maker Drive's 5VO (200 mA), to the UNO Q. Both are far below the board's 3 A peak. The Maker Drive row already says this; extend it to every driver.

---

## 2. Decisions the student must make (with recommended defaults)

Agents implement the default unless the student says otherwise. Record the answers in `components.json` under `"defaults"` (Stage 0) so a change is one edit.

| # | Decision | Options | Recommended default | Why |
|---|---|---|---|---|
| D1 | How jim (UNO Q) gets power untethered | A power bank via USB-C / B 2S LiPo to VIN / C 5 V buck to 5V pin | **A, power bank**; switch to B automatically when the inventory has a LiPo and no AA pack | Works with every driver, no wiring to the board's power pins, uses the datasheet-preferred 5 V / 3 A input |
| D2 | Where the UNO Q sits on a car | Top deck on 4 printed posts / bigger single plate | **Top deck** for every car | The LED matrix stays visible, USB-C stays reachable, nothing collides on the bottom deck, and one layout rule covers every plate size |
| D3 | Smallest plate for a 2-motor DC car | Keep 10 x 6 legal / raise the minimum | **Raise to 12 x 8**. "on a 10 by 6 plate" is clamped up and the plan says so in one sentence | At 10 x 6 the battery (58 mm) and driver (43 mm) need 101 mm of the 80 mm length between the mounts. The demo car changes to 12 x 8 |
| D4 | Standard motor driver when the user has none | L298N (current) / Maker Drive / TB6612 | **Cytron Maker Drive** | 3.3 V logic friendly, 2.5-9.5 V, small (35.6 x 43.2), high-confidence hole pattern, and the student already has one (live session Dec 8). L298N stays fully supported |
| D5 | Fastening PCBs to printed posts | Self-tapping M3 into a Ø2.6 pilot / heat-set inserts (Ø4.0-4.2 hole) / M3 nut trap from below | **Self-tapping into a Ø2.6 pilot**, exposed as `fastener` param (`"tap"`, `"insert"`, `"nut"`) | No soldering iron needed. Inserts are the better upgrade if the student re-assembles often |
| D6 | Geometry kernel | manifold-3d 3.5.5 vendored under `remote/site/vendor/` / loaded from jsDelivr | **Vendored** (about 610 KB, same origin) | Node tests run offline against the exact same build, and there is no CORS or CDN risk for the wasm. Needs William's "yes" to download |
| D7 | Caster height mismatch (Pololu 1/2" ball caster 13.5 mm vs a 12.8 mm gap) | Accept about 0.6° nose-up tilt / print a caster riser and re-derive ride height | **Accept up to 1.0 mm** (fit test tolerance) and print `caster_mount` as a flat adapter plate with 2 x Ø2.3 holes 14.7 apart | Rubber tires compress about that much `[Verify]`. Changing the TT axis height would break the lower-nut clearance rule |
| D8 | Motor battery holder model | 4 x AA Keystone 2477 (about 58 x 63 x 16 `[Verify]`), 4 x AA 1x4 flat, 2 x AA, 2S LiPo | **Measure the holder the student owns** and add it to `components.json` with `verified: true` | The current 58 x 34 x 15 box matches none of the researched holders |
| D9 | Keep the old slab generator | Keep `stl.js` as fallback / remove | **Keep** as the fallback when wasm fails to load or the worker errors | Old iPhones and low memory |
| D10 | Material | PLA / PETG | **PLA for trial fits, PETG for the motor mounts and deck posts** | PETG is less brittle at the self-tapping bosses |

---

## 3. Stage map, effort and ordering

| Stage | Goal | Agent-hours | Depends on |
|---|---|---|---|
| 0 | `components.json` single source of truth, loaders, coverage tests, "measure before printing" flags | 7-9 | none |
| 1 | UNO Q first-class: KIND, always in every plan, procedural model, printed tray and deck posts (slab version), power wiring, layout packer | 18-24 | 0 |
| 2 | manifold-3d CAD kernel in a Worker, DfAM-quality parts, new parts, reference regeneration, `stl.js` fallback | 28-36 | 0 (and 1 for the tray/post recipes' placement numbers) |
| 3 | Fit verification: envelope models, collision, clearance and hole-alignment sweeps, runtime "fit check passed" badge | 10-14 | 1, 2 |
| 4 | Viewer fidelity: lighting, materials, shadows, ghost envelopes, exploded view, wires, detailed bought parts, lit LED matrix | 16-20 | 1 (models), 2 (meshes) |
| 5 | Copy, docs, demo plans, measurement sheet and test-print checklist | 5-7 | 1-4 |
| | **Total** | **84-110** | |

Critical path: 0 → 1 (planner and layout) → 2 (kernel and recipes) → 3 → 5. Stage 4 runs beside 2 and 3 once Stage 1 has the models.

---

## Stage 0: one source of truth for component data

### 0.1 Goal

Every physical number used by the planner, the generators, the assembly, the AR view and the tests comes from one file. Every part the planner can name maps to a component, and every component has a printed mount or a written reason it doesn't need one. Unverified numbers are visible in the app.

### 0.2 Files

| File | Change | Owner |
|---|---|---|
| `remote/site/data/components.json` | **new, canonical** | agent 0A |
| `remote/site/components.js` | **new, generated**: `export default {...}` (no fetch, no top-level await, so `assembly.js` stays synchronous and Node-testable) | agent 0A, via the tool |
| `unoq_app/python/components.json` | **new, generated** byte-identical copy (only `unoq_app/` reaches the board) | agent 0A, via the tool |
| `tools/sync_components.py` | **new**: validates the schema, writes the two generated files, `--check` mode exits 1 if anything is out of date | agent 0A |
| `unoq_app/python/components.py` | **new**: `load()`, `component(id)`, `kinds()`, `part_limits()`, `match_kind(text)` | agent 0B |
| `unoq_app/python/build_plans.py` | `KINDS` and `PART_LIMITS` built from `components.py`. The `KINDS` list shape `(kind, label, regex)` and its order stay the same so nothing else changes in this stage | agent 0B |
| `remote/site/stl.js` | `LIMITS` and `SERVOS` read from `components.js`; `LEGO_PITCH` and `LEGO_HOLE` too | agent 0C |
| `remote/site/assembly.js` | `TT`, `WHEEL`, `UNOQ` constants read from `components.js` (values unchanged in Stage 0) | agent 0C |
| `tests/test_components.py` | **new** | agent 0B |
| `tests/test_components.mjs` | **new** | agent 0C |
| `tests/test_build_plans.py` | delete the regex copy-check of limits (lines 301-311), replace with "`PART_LIMITS` equals `components.json` `printed`" | agent 0B |
| `remote/site/build.js`, `remote/site/buildtab.js` | "Measure before printing" chip (0.5) | agent 0C |

### 0.3 Schema

`components.json` top level:

```json
{
  "schema": 1,
  "units": "mm",
  "defaults": { "power": "power_bank", "driver": "maker_drive", "fastener": "tap",
                "min_car_plate": [12, 8], "deck_posts_pitches": 4 },
  "components": { "<id>": { ... } },
  "printed":    { "<part name>": { "label": "...", "limits": { ... }, "for": ["<component id>"] } },
  "kinds":      [ ["<kind>", "<label>", "<regex>", "<component id or null>"] ],
  "layouts":    { }
}
```

`components.<id>`:

```json
"unoq": {
  "label": "Arduino UNO Q (jim)",
  "kind": "board",
  "match": "uno\\s*q|\\bjim\\b",
  "always": true,
  "envelope": [68.58, 53.34, 1.0],
  "below": 5.0,
  "above": 10.0,
  "origin": "PCB bottom-left corner, USB-C on the x = 0 edge, z = 0 at the PCB top",
  "outline": { "type": "uno_r3", "chamfers": [[68.58, 0, 3.6], [68.58, 53.34, 3.6]], "step": 1.02 },
  "holes": [[13.97, 2.54, 3.2], [15.24, 50.80, 3.2], [66.04, 7.62, 3.2], [66.04, 35.56, 3.2]],
  "keepout": [
    { "id": "usb_c_plug", "box": [-30.0, 33.39, 0.5, 7.37, 42.33, 3.0], "why": "USB-C plug and cable" },
    { "id": "bottom_bar_1", "box": [10.18, 7.43, -5.0, 13.19, 45.93, 0], "why": "underside part, 5 mm tall", "verify": true },
    { "id": "bottom_bar_2", "box": [57.05, 7.43, -5.0, 60.05, 45.93, 0], "why": "underside part, 5 mm tall", "verify": true }
  ],
  "connectors": {
    "usb_c":   { "box": [-0.52, 33.39, 0.5, 7.37, 42.33, 3.0], "faces": "-x" },
    "jdigital": { "box": [17.29, 49.56, 0, 65.03, 52.06, 8.5], "pitch": 2.54, "pins": ["D0","D1","D2","D3","D4","D5","D6","D7","D8","D9","D10","D11","D12","D13","GND","AREF","SDA","SCL"] },
    "janalog":  { "box": [26.43, 1.30, 0, 65.12, 3.80, 8.5], "pitch": 2.54, "pins": ["BOOT","IOREF","RESET","3.3V","5V","GND","GND","VIN","A0","A1","A2","A3","A4","A5"] },
    "jctl":     { "box": [12.15, 41.92, 0, 24.84, 47.00, 10.0] },
    "jspi":     { "box": [63.4, 25.1, 0, 66.5, 30.8, 8.0] },
    "qwiic":    { "box": [63.81, 11.35, 0, 68.06, 17.36, 3.0], "faces": "+x" }
  },
  "features": {
    "power_button": [2.74, 46.21, 8.94, 52.61, 2.1],
    "wifi_module":  [5.45, 5.86, 17.46, 21.86, 2.0],
    "led_matrix":   { "x0": 31.0, "y0": 4.6, "cols": 13, "rows": 8, "dx": 2.1, "dy": 2.0, "h": 0.75, "verify": true }
  },
  "power": { "usb_c": [4.5, 5.5, 3.0], "vin": [7.0, 24.0, null], "v5_pin": [5.0, 5.0, 3.0] },
  "mount": { "part": "unoq_tray", "params": {} },
  "render": { "recipe": "unoq", "color": "#1f7a8c" },
  "datasheet": "https://docs.arduino.cc/resources/datasheets/ABX00162-ABX00173-datasheet.pdf#page=35",
  "confidence": "high",
  "verified": false,
  "measure": ["bottom bar height and x position", "LED matrix first LED position"]
}
```

Field rules (checked by `tools/sync_components.py` and both component tests):

- `envelope` [x, y, z] is the body box in the component's own frame. `below` and `above` extend it in z for parts under or on top of the PCB.
- `holes` is a list of `[x, y, d]` in the component frame. `keepout` boxes are `[x0, y0, z0, x1, y1, z1]`.
- `connectors.*.pins` names must match the strings the planner writes in wiring rows (for example `"UNO Q D5"` resolves to `unoq.connectors.jdigital.pins` `"D5"`). Pin order along JDIGITAL and JANALOG is `[Verify]` against the datasheet pinout on page 12.
- `mount` is either `{ "part": "<printed part name>", "params": {...} }` or `{ "loose": "<reason>" }` (for example jumper wires: `"loose": "wires, nothing to mount"`).
- `confidence` is `"high" | "med" | "low"`. `verified` is true only after the student measured the part. `measure` lists what to measure.
- `kinds` keeps today's `KINDS` order (first match wins) and adds four rows (Stage 1): `unoq`, `power_bank`, `ultrasonic`, `wire_clip` is not a kind. The fourth column links a kind to its default component id.

Initial `components` entries (ids): `unoq`, `tt_motor`, `tt_wheel`, `ball_caster_half_inch`, `sg90`, `mg90s`, `mg996r`, `l298n`, `maker_drive`, `tb6612_sparkfun`, `tb6612_adafruit`, `drv8833_pololu`, `mx1508`, `l293d`, `gy521`, `hc_sr04`, `aa4_keystone_2477`, `aa2_keystone_2462`, `lipo_2s`, `power_bank_5v3a`, `lego_double_motor`, `lego_motor`, `jumpers`, `breadboard`, `m3_bolt_30`, `m3_nut`. Dimensions come from finding C in the brief, each with its confidence. Every `low` or `med` entry carries `verified: false` and a `measure` list.

Correct these two values while transcribing (they change geometry only from Stage 2 on; Stage 0 keeps the old numbers in `stl.js` so test 1 still passes):

- TT shaft offset from the gearbox end: 14.0 per the Adafruit 3777 drawing `[Verify]` (the code has 11.2).
- TT bolt holes: 2 x Ø3, 17.6 apart, centered 11.25 behind the shaft, so 25.25 from the gearbox end `[Verify]` (the code guesses 29).

Put the old values in `"legacy": {"shaft_x": 11.2, "slot_x": 29}` so Stage 0 code reads them explicitly and Stage 2 switches to the new values in one place.

### 0.4 APIs

Python (`unoq_app/python/components.py`, standard library only, 3.9 syntax):

```python
def load(path=None) -> dict          # cached; default: the components.json next to this file
def component(cid) -> dict
def kinds() -> list                  # [(kind, label, regex)], same shape as today's KINDS
def part_limits() -> dict            # same shape as today's PART_LIMITS
def unverified(ids) -> list          # [(id, label, measure list)] for the plan's components
```

`build_plans.py`'s docstring says "standard library only, no I/O". Change it to "one JSON read at import". `make_plan` itself stays pure.

JavaScript (`remote/site/components.js` is generated data. Helpers live in a new `remote/site/parts.js`):

```js
export const C = data.components;
export function component(id)                 // throws on unknown id
export function kindOf(text)                  // the same first-match rule as Python
export function envelopeBox(id, matrix)       // world-space OBB corners for fit tests and ghosts
export function unverifiedFor(plan)           // [{id, label, measure}] for the plan's components
export function pinPosition(id, pinName)      // [x, y, z] in the component frame, or null
```

### 0.5 "Measure before printing"

- The plan gets a new key `measure`: a list of `{id, label, what}` for every unverified component the plan uses. `make_plan` fills it from `components.unverified(...)`.
- `build.js` `deriveInventory` sets `item.verify = [...]` on matching rows. `buildtab.js` draws a small "Measure before printing" chip on those rows that opens the list ("TT motor: bolt hole spacing, hole distance from the shaft").
- Printed parts whose geometry depends on an unverified component (a TT mount depends on `tt_motor`) get the same chip.

### 0.6 Tests and acceptance

`tests/test_components.py` and `tests/test_components.mjs` both assert:

1. `components.json` parses and every component has `label, kind, envelope, mount, confidence, verified`. Every `envelope` value is positive and finite.
2. `tools/sync_components.py --check` exits 0, meaning the two generated files are current. (The JS test only compares file bytes; it doesn't run Python.)
3. For every row in `kinds`, the regex compiles in both Python `re` and JS `RegExp` and gives the same first match over a fixed list of 80 inventory strings (copy the strings already used in `test_build_plans.py` plus 20 new ones such as "HC-SR04", "Anker power bank", "Arduino UNO Q").
4. Every planner part maps to a component: every `kind` that `make_plan` can put in `have`/`need` (scan the outputs of `make_plan` over the goal x inventory grid already in `test_build_plans.py`) has a component, and every printed part in `printed` lists at least one component in `for`.
5. Every component has `mount.part` naming a key in `printed`, or `mount.loose` with a non-empty reason.
6. Every `holes` entry lies inside the envelope's xy footprint. Every connector box overlaps the envelope or touches its edge.
7. `PART_LIMITS == components.part_limits()` and stl.js `LIMITS` deep-equals `components.printed[*].limits`.

Acceptance: all five existing test files pass unchanged in output count (except the replaced limits check), and the two new tests pass. `node tests/test_stl.mjs` test 1 still matches byte-for-byte, because no geometry changed.

Effort: 7-9 agent-hours (0A 3, 0B 2-3, 0C 2-3).

Parallel: 0A writes the JSON and the sync tool first (about 2 hours). Then 0B (Python side) and 0C (JS side) run in parallel; they share no files.

Risks:
- Regex dialect drift between Python and JS (`\b`, lookbehind, `(?i)`). Mitigation: test 3, and keep regexes to the shared subset (no lookbehind, no inline flags).
- Forgetting to regenerate the copies. Mitigation: `--check` runs in both tests.

---

## Stage 1: the UNO Q is first-class everywhere

### 1.1 Goal

Every plan, of every kind, lists jim (the Arduino UNO Q) in the inventory, draws it in AR and the step pictures, gives it a printed tray with a defined place on the robot, powers it untethered, and shows it in the wiring. The tray and posts ship in the slab generator now, so nothing waits for Stage 2.

### 1.2 Planner (`unoq_app/python/build_plans.py`, agent 1A)

Changes:

- New kinds in `components.json` `kinds` (before `motor_driver` so "Arduino" doesn't fall through to anything else): `unoq` (`uno\s*q|\bjim\b`), `power_bank` (`power\s*bank|usb[\s-]*(battery|power)`), `ultrasonic` (`hc[\s-]?sr0?4|ultrasonic|sonar|distance\s*sensor`). Don't match bare "arduino": an Arduino Nano is not jim.
- New helper `_board(inv)` returns the have-entry `"Arduino UNO Q (jim)"`. It is always in `have`, because jim is the board running the planner. Every `design_*` function calls it, `design_unknown` included.
- New helper `_power(inv, driver)` returns `(have, need, wiring_rows, steps)` per decision D1:
  - The inventory has `power_bank` → have it. Wiring: `{"from": "power bank USB-C (5 V, 3 A)", "to": "UNO Q USB-C", "note": "jim's own power: 5 V / 3 A per the UNO Q datasheet"}`.
  - The inventory has `lipo` and no `battery` → wiring `{"from": "battery +", "to": "UNO Q VIN", "note": "7-24 V input; a 2S LiPo below 7.0 V resets jim, so recharge at 3.5 V a cell"}` plus the driver row from the same battery.
  - Otherwise `need` gets `"a USB-C power bank (5 V, 3 A) for jim"`, with the same wiring row as the first case.
  - Always add `{"from": "<driver> 5V output", "to": "nothing", "note": "too weak for jim (it needs up to 3 A); never wire it to jim's 5V"}` for L298N and Maker Drive. This replaces the Maker-only row.
- `design_dc`:
  - `need` fallback driver becomes `"a motor driver (Cytron Maker Drive or TB6612)"` and the fallback model `"Maker Drive"` (D4). `Inventory.driver_model` returns `"Maker Drive"` when no model is known. **This changes many existing expected strings in `test_build_plans.py` and `demo.js`; update them in the same change.**
  - Plate size: `_plate_p` results are clamped to `defaults.min_car_plate` for 2-motor DC cars, and `plate["why"]` says "(10 x 6 is too small for two motors, the driver, the battery and jim)". The plate size comes from `components.json` `layouts` (1.4), not from the hard-coded `(14, 8 or 10)` tuple.
  - Steps: "bolt the motors on with M3 x 30 bolts and nuts" (both 1- and 2-motor plans), `stl` gets `unoq_tray`, `deck_post` (print 4) and, when the driver is known, `driver_mount` (Stage 2). In Stage 1 the driver and battery have no printed part yet; they are drawn and placed.
  - Fix the 1-motor bolt count: `build.js` `boltsFrom` counts 2 per TT motor. Make the step text say "2 M3 x 30 bolts and nuts" explicitly so the parse is unambiguous.
- `design_servo`: add `chassis_plate` as a base (`nx 14, ny 8`, from `layouts.servo`), `unoq_tray`, and keep `sg90_mount` and `lego_servo_horn_adapter`. Add `_power` rows. For MG996R the horn adapter gets `horn: "mg996r"` (Stage 2 param; Stage 1 only passes it through `PART_LIMITS`).
- `design_imu`: add the base plate, `unoq_tray`, `imu_mount` (Stage 2; Stage 1 lists only the tray). The Qwiic note stays.
- `design_lego`: car plans add `unoq_tray` plus 4 `deck_post`. Single-motor and IMU LEGO plans add `unoq_tray` alone. The wiring row `"LEGO <device>" → "jim (Bluetooth)"` stays.
- `design_unknown`: lists jim in `have` and says what it can build.
- New plan keys (also add them to the schema check in `test_build_plans.py` line 37 and `test_phone_page.mjs` demo checks): `"board": "unoq"`, `"measure": [...]` (Stage 0.5), `"unused": [names]` (inventory names the plan doesn't use, for example an HC-SR04), `"unknown": [names]` (names that match no kind). `summary()` mentions an unknown part in one clause when the summary has room.

### 1.3 Printed parts in the slab generator (agent 1B)

Files: `remote/site/stl.js`, `cad/make_stl.py`, `cad/unoq_tray.scad` (new), `cad/deck_post.scad` (new), `cad/jim_common.scad`, `remote/site/cad/unoq_tray.stl` and `remote/site/cad/deck_post.stl` (regenerated by `make_stl.py`), `components.json` `printed` section (coordinate with 0A's file: agent 1B owns `printed.unoq_tray` and `printed.deck_post` only after Stage 0 is merged).

`unoq_tray` (params `hole_d`, `fastener` enum `["tap", "nut"]` in the slab version; `"insert"` arrives in Stage 2):

- Base slab 72 x 56 x 3.2 (9 x 7 Technic pitches) with Ø`hole_d` pin holes on the 8 mm grid, except cells that clash with the four posts or the two keep-out strips.
- The UNO Q's origin sits at tray (1.71, 1.33) so the board is centered: (72 - 68.58) / 2 = 1.71, (56 - 53.34) / 2 = 1.33.
- Four square standoffs, 6.5 x 6.5 x 10 tall, centered on the UNO hole pattern translated by that offset, each a `slab(6.5, 6.5, 10, [[3.25, 3.25, d, 6.5]])` moved into place, with d = 2.6 (`tap`) or 3.4 (`nut`). Square posts are the slab mesher's limit; Stage 2 makes them round with a chamfer and a gusset.
- Keep the two strips x 9..14.5 and 56..61.5 (board frame) free of posts and ribs, since the board's 5 mm bottom bars sit there `[Verify]`. 10 mm posts clear them by 5 mm.
- The USB-C edge (board x = 0) faces the tray's open -x edge, with no wall, so a cable or right-angle plug fits.
- The Qwiic edge (+x) stays open.

`deck_post` (params `pitches` int 2-6 default 4, `hole_d`): a 7.2 x 7.2 square column, `8 * pitches` tall, made of two slabs: the column body with a vertical Ø`hole_d` bore through it for a Technic pin top and bottom. A LEGO pin goes into the plate, one into the tray. With 4 pitches the tray underside sits 32 mm above the plate top, above the L298N (27 mm) and the TT mount walls (30 mm).

`LIMITS`, `BUILDERS`, `partFilename`, `describe` and `PRINTED_NAMES` in `build.js` gain both parts. `make_stl.py` gets `unoq_tray()` and `deck_post()` with the same loop order, so `test_stl.mjs` test 1 covers them.

### 1.4 Layout packer (agent 1C)

New pure module `remote/site/layout.js` (no DOM). It owns placement; `assembly.js` calls it.

```js
// -> { fits: true, items: [{ id, role, matrix, deck }] } or { fits: false, why }
export function layoutCar({ plate: {nx, ny}, motors: "tt"|"lego", driver, battery, caster })
export function layoutServo({ plate, servo })
export function layoutImu({ plate })
export function layoutSolo()          // just the tray on the table (LEGO single motor)
export function minPlate(kind, driver, battery)   // smallest {nx, ny} for which layout* fits
```

Car layout rule (all sizes):

- Bottom deck (plate top, z = PT): the two TT mounts as today. The battery sits at the back between the walls, above the mount bases (z = PT + 3). The driver sits at the front between the walls, on a printed mount (Stage 2) or flat for now. The caster mounts under the front.
- Top deck: `unoq_tray` on 4 `deck_post`s pinned into plate holes. The tray's xy is centered on the plate, with the USB-C edge toward the back (`-x`) so the cable or power bank plugs in from behind. Post positions are the 4 tray holes at Technic grid (0, 0), (8, 0), (0, 6), (8, 6), shifted to land on plate holes that are free of mount bases. If the plate is narrower than 7 rows, the posts move inward to rows 1 and 5 (span 32); the packer searches the tray grid for 4 corners that each land on a free plate hole and keep the tray within 6 mm of overhang per side.
- Power bank: a box on the top deck beside the tray when the plate is 14 long, or under the tray between the posts otherwise. Its size comes from `power_bank_5v3a.envelope` (about 90 x 60 x 22 `[Verify]`; the student measures it).

Collision rule used by the packer: axis-aligned envelope boxes from `components.json` (plus `below`/`above` and keep-outs) must not overlap by more than 0.05 mm, with a 1.0 mm clearance target. Stage 3 replaces boxes with real meshes.

`tools/layout_table.mjs` (new, run with `node`) calls `minPlate` for every (kind, driver, battery) combination and writes `components.json` `layouts` (through `tools/sync_components.py`, so the copies stay in sync). Python reads `layouts` for the plate size, so the planner never re-implements packing. `tests/test_components.mjs` re-runs `minPlate` and asserts the table is current.

### 1.5 Assembly (agent 1C, owns `assembly.js`)

- `car()`, `servoArm()`, a new `imuBoard()` and a new `solo()` take placements from `layout.js`. The `row()` fallback places the tray first.
- Item shape for the board: `{ kind: "model", model: "unoq", label: "jim (Arduino UNO Q)", size, matrix, color, printed: false, componentId: "unoq" }`. A new `kind: "model"` means "draw the procedural model for `componentId`". `corners()` and `extent()` treat it like a box of `size`.
- Every item gets `componentId` (bought parts) or `name` + `params` (printed parts), so Stage 3 can look up envelopes.
- Drivers and the power bank are drawn as `kind: "model"` with `model: "driver"` and `"power_bank"` (simple boxes until Stage 4).
- The jim label must start with `jim` so `build.js`'s step rule matches. `build.js` no longer relies on that for the inventory (1.6).

### 1.6 Inventory, steps, demo (agent 1D: `build.js`, `buildtab.js`, `demo.js`, `tests/test_phone_page.mjs`)

- `deriveInventory`: drop the "only when drawn" rule (line 131). The board row comes from `plan.board` or, for old plans without the key, is added anyway: `addBought("Arduino UNO Q (jim)", true)` always, `glyph: "board"`.
- New step rules in `RULES`, in this order after the motors: "Pin the 4 printed deck posts into the plate.", "Screw jim (the UNO Q) onto its printed tray, USB-C toward the back.", "Pin the tray onto the deck posts.", "Plug the power bank into jim's USB-C." The `^jim\b` rule text becomes "Screw jim onto its tray." for non-car plans.
- `PRINTED_NAMES`: `unoq_tray: "jim's tray (UNO Q mount)"`, `deck_post: "Deck post"`.
- `demo.js`: regenerate both demo plans from the Stage 1 planner (run `make_plan` in the venv and paste the JSON; record the exact command in the file header). The car becomes 12 x 8 with a Maker Drive, the steps say "M3 x 30 bolts and nuts", and the plans include the power rows.
- Wiring panel (`buildtab.js` line 188 block): rows that involve `UNO Q` get a small board glyph, and a "Power" group lists the power rows first.

### 1.7 Procedural UNO Q model (agent 1E: new files only)

New `remote/site/models/unoq.js`, pure apart from the `THREE` object passed in:

```js
export function unoqParts(C)                    // pure: [{ name, shape: "outline"|"box"|"cyl", dims, at, color, emissive? }]
export function buildUnoq(THREE, C, { ledFrame = null } = {})   // -> THREE.Group, z = 0 at the PCB bottom
export function ledMask(text)                    // 13 x 8 booleans for a word or face
```

- PCB: `THREE.Shape` with the UNO R3 outline (two 3.6 mm 45° chamfers on the right edge and the 1.02 mm step), 4 Ø3.2 holes as `Shape.holes`, extruded 1.0 mm, soldermask green-blue `#1f7a8c`, with a thin white silkscreen edge line.
- On top: the USB-C shell (metallic, `x -0.52..7.37`), JDIGITAL and JANALOG female headers (black boxes 8.5 tall with pin sockets drawn as a dark instanced grid), JCTL and JSPI male headers (instanced pins), the Qwiic socket (white box), the power button, the Wi-Fi module (metal can).
- The LED matrix: 104 instances of a 1.6 x 1.0 x 0.75 box in one `InstancedMesh`, per-instance color from `ledMask` (lit cells emissive red-orange, unlit dark).
- Underneath: the two 3 x 38.5 x 5 bars `[Verify]`.
- Budget: at most 3,000 triangles and at most 12 draw calls. Merge static parts with `BufferGeometryUtils.mergeGeometries` when Stage 4 loads it; until then one mesh per part is fine.

`tests/test_unoq_model.mjs` (new): `unoqParts(C)` returns the parts above; every part lies inside the envelope plus `below`/`above`; the hole centres equal `C.unoq.holes`; the LED grid has 104 cells inside `x 31..58.3, y 4.6..21 [Verify]`; `ledMask("hi")` lights at least 10 cells. With a fake `THREE` (the pattern in `test_phone_page.mjs` line 128) `buildUnoq` creates one `InstancedMesh` with count 104.

### 1.8 Viewers pick up the model (agent 1F: `ar.js`, `preview.js`, `thumbs.js`)

`meshFor(it)` in all three: `kind === "model"` calls the model builder from a small registry (`remote/site/models/index.js`, new, owned by 1E: `{ unoq: buildUnoq, driver: buildBox, power_bank: buildBox }`). Bought parts become opaque (drop the 0.88 opacity); Stage 4 adds ghosting as a mode instead.

### 1.9 Tests and acceptance (Stage 1)

- `test_build_plans.py`:
  - For every goal x inventory in the existing grids: `"Arduino UNO Q (jim)"` is in `have`, `plan["board"] == "unoq"`, and at least one wiring row's `to` or `from` contains `"UNO Q"` and one row powers jim (`"UNO Q USB-C"`, `"UNO Q VIN"` or `"UNO Q 5V"`).
  - LiPo-only inventory gives the VIN row; AA-only gives a power-bank need; no plan wires a battery under 7 V to VIN (check the row note against `power.vin[0]`).
  - Every 2-motor DC car plate is at least 12 x 8; "on a 10 by 6 plate" yields 12 x 8 and the `why` says why.
  - "HC-SR04" lands in `unused`; "flux capacitor" lands in `unknown`.
  - Every DC step list says "M3 x 30 bolts and nuts"; the 1-motor plan's bolt count parses as 2 in `build.js`.
- `test_ar.mjs`: replace the 8-10 wide sweep (lines 111-123) with every plate size the planner can emit for each plan kind, plus both demo plans. For each: exactly one item with `componentId === "unoq"`, it rests on the tray's posts (bottom z equals post top within 0.05), and no two envelope boxes overlap by more than 0.05 mm (box-level; meshes in Stage 3).
- `test_phone_page.mjs`: every demo plan's inventory has the board row; the step list includes the tray step; `PRINTED_NAMES` covers every printed part in `components.json`.
- `test_stl.mjs`: test 1 covers `unoq_tray` and `deck_post`; test 2 sweeps their limits.

Acceptance: for every plan the planner can produce (sweep the existing goal x inventory grids), the board is in inventory, steps, AR and wiring, and it has a printed tray and a power row. All tests pass.

Effort: 18-24 agent-hours (1A 6-8, 1B 3-4, 1C 4-5, 1D 3-4, 1E 2-3, 1F 1).

Parallel map (Stage 1):

| Agent | Owns | Starts after |
|---|---|---|
| 1A | `build_plans.py`, `test_build_plans.py`, `components.json` `kinds`/`defaults` | Stage 0 |
| 1B | `stl.js`, `make_stl.py`, `cad/*.scad`, `remote/site/cad/*.stl`, `test_stl.mjs`, `components.json` `printed` | Stage 0 |
| 1C | `layout.js` (new), `assembly.js`, `test_ar.mjs`, `tools/layout_table.mjs` (new) | 1B's `LIMITS` entries exist |
| 1D | `build.js`, `buildtab.js`, `demo.js`, `test_phone_page.mjs` | 1A (for the regenerated demo JSON) |
| 1E | `models/unoq.js`, `models/index.js`, `test_unoq_model.mjs` | Stage 0 |
| 1F | `ar.js`, `preview.js`, `thumbs.js`, `index.html` `?v=` bumps | 1C and 1E |

`components.json` is shared: 1A edits only `kinds` and `defaults`, 1B only `printed`, and 1C only `layouts` (through its tool). Run them one after another on that file, or have 0A's owner merge three small JSON patches. Never edit it in parallel.

Risks:
- Default driver change (L298N to Maker Drive) ripples into many expected strings. Mitigation: 1A updates `test_build_plans.py` and hands the new demo JSON to 1D in the same step.
- Top deck raises the centre of mass by about 35 mm. A 12 x 8 car with a 22 mm power bank on top may tip on sharp turns `[Verify]` on the real robot. Mitigation: the packer puts the power bank on the bottom deck when it fits.
- Pin order on JDIGITAL/JANALOG is from the datasheet image, not a table. Mitigation: `verify: true` on those connector entries until the student checks against the board silkscreen.

---

## Stage 2: a real CAD kernel and parts that print well

### 2.1 Goal

Replace the 2.5D slab mesher with manifold-3d booleans running in a Web Worker. Every printed part becomes one watertight solid with 3D-printing features (chamfers, fillets, counterbores, nut traps, round standoffs, gussets, teardrop slots). The corrected TT dimensions go in, the new mounts are added, and the slab generator stays as a fallback.

### 2.2 Spike first (agent 2A, 2 hours, gate for the rest of the stage)

Only after William says yes to downloading (D6):

1. Download `manifold.js` and `manifold.wasm` for manifold-3d 3.5.5 from jsDelivr into `remote/site/vendor/manifold-3d@3.5.5/`, plus its `LICENSE` (Apache-2.0 `[Verify]` in the package). Record the SHA-256 of both files in `remote/site/vendor/manifold-3d@3.5.5/SOURCE.txt` with the URLs and date.
2. Prove with a scratch script (in the session scratchpad, not the repo) that `node` loads it without npm: `import Module from ".../manifold.js"; const wasm = await Module(); wasm.setup();`, then builds `cube - cylinder`, gets `.volume()`, `.status()`, `.getMesh()`.
3. Prove the same in Chrome (installed) from a module Worker under a local static server (`python -m http.server` from the venv). Record peak `performance.memory` if available. iPhone Safari is checked by the student on the phone in Stage 5.
4. Prove determinism: the same recipe twice gives an identical `getMesh()` (same vertex and index arrays).

Stop the stage and report if any step fails. The fallback is to keep the slab generator and do only Stages 3-5 with it.

### 2.3 Files

| File | Purpose | Owner |
|---|---|---|
| `remote/site/vendor/manifold-3d@3.5.5/*` | vendored kernel (about 610 KB) | 2A |
| `remote/site/geom/kernel.js` | `loadKernel()` (memoized `Module()` + `setup()`), `toTris(manifold)` (Float32Array, 9 per triangle), `withScope(fn)` that deletes every manifold made inside `fn` | 2A |
| `remote/site/geom/dfam.js` | shared helpers built on the kernel (2.4) | 2A |
| `remote/site/geom/parts/index.js` | registry `{ name: { build(K, params), want(params), limits } }`; `want()` is pure JS, no wasm, so `assembly.js` stays synchronous | 2A |
| `remote/site/geom/parts/<name>.js` | one recipe per part, one file each | 2B, 2C |
| `remote/site/cad_worker.js` | module Worker: `onmessage {id, name, params}` → `{id, ok, tris (transferable), want, volume, genus, triangles}` | 2A |
| `remote/site/cadclient.js` | main thread: `buildMesh(name, params)` → Promise, LRU cache of 24 meshes, terminates the worker after 30 s idle, falls back to `stl.js` `buildPart` on error or when `Worker`/`WebAssembly` is missing; `prepareAsync(entry)` gives the same result shape as `stl.js` `prepare()` | 2A |
| `remote/site/stl.js` | unchanged geometry; header comment says "fallback (v1)" | none |
| `remote/site/cad/v1/*.stl` | the current reference STLs moved here (for the fallback test) | 2D |
| `remote/site/cad/*.stl` | new v2 references | 2D |
| `tools/make_stl.mjs` | Node CLI: loads the vendored kernel and the same recipes, writes `remote/site/cad/<name>.stl` at default params; `--check` mode | 2D |
| `cad/make_stl.py` | writes to `remote/site/cad/v1/`; docstring says it is the reference for the fallback only | 2D |
| `cad/*.scad` | updated to the v2 numbers as human-readable documentation; header says the JS recipes are the source of truth | 2E |
| `tests/test_cad.mjs` | new kernel and recipe tests | 2D |
| `tests/test_stl.mjs` | test 1 points at `cad/v1/` | 2D |
| `index.html`, `build.js`, `buildtab.js`, `preview.js`, `thumbs.js`, `ar.js` | call `cadclient` instead of `stl.js` for meshes and downloads | 2F |

### 2.4 DfAM helpers (`geom/dfam.js`)

All lengths in mm, all functions return a `Manifold` and never leak temporaries.

```js
roundedPlate(K, w, h, t, { r = 2.5, bedChamfer = 0.45, topChamfer = 0.4 })
  // CrossSection.square().offset(round) for corners, extruded; 45° bed chamfer
holeThrough(K, x, y, d, t, { segs = segsFor(d), chamfer = 0.4 })
counterbore(K, x, y, { d = 3.4, cbD = 6.3, cbDepth = 3.2, t })
nutTrap(K, x, y, z, { af = 5.7, depth = 2.7, rot = 0 })          // 2.4 + 0.3
insertBore(K, x, y, z, { d = 4.1, depth })                       // heat-set, depth = insert + 1
pilot(K, x, y, z, { d = 2.6, depth })                            // M3 self-tap
standoff(K, x, y, { od = 6.5, h, bore, baseFillet = 1.5, topChamfer = 0.4 })
gusset(K, { leg = 12, t = 2, at, rot })
teardropSlot(K, x0, z0, x1, z1, d)                               // horizontal holes print without supports
technicPinHole(K, x, y, t, d = 4.8)                              // + 0.3 entry chamfer
axleCross(K, x, y, t, arm = 5.0, wid = 2.0)
lip(K, outline, { w = 2, h = 3 })                                // plate stiffening rim
segsFor(d)  // 32 for d < 5, 48 for d < 10, 64 above; caps the triangle count
```

### 2.5 Part recipes

Every recipe exports `limits` (moved into `components.json` `printed` by 2A, read back through `components.js`), `want(params)`, `build(K, params)` and `fit(params)`, the list of attach points that Stage 3 checks: `{ holes: [[x, y, z, d, axis]], seats: [{componentId, matrix}] }`.

Agent 2B (`geom/parts/`):

| Part | Changes from v1 |
|---|---|
| `chassis_plate.js` | rounded 2.5 mm corners, 2 x 3 mm stiffening lip on the long edges outside the hole grid, 0.45 mm bed chamfer, 0.3 mm entry chamfer on every pin hole. Size and hole grid unchanged so every layout still lands on the grid |
| `tt_motor_mount.js` | shaft hole at 14.0 from the gearbox end `[Verify]`; bolt holes as teardrop slots centered 25.25 from the gearbox end `[Verify]` (slot length 6 keeps ±1.3 mm of play for a wrong guess); 5.7 AF hex pockets on the inner face for the nuts; two 2 mm gussets with 12 mm legs; 3 mm inside fillet at the wall foot; locating-peg hole Ø4.2 `[Verify]`. New param `slot_x` (float 22-30, step 0.25, default 25.25) so a measured motor fixes it in one tweak ("my motor's holes are 25 mm from the end") |
| `caster_mount.js` (new) | flat adapter 3 mm thick, 2 x Ø2.3 holes 14.7 apart for the Pololu 1/2" caster, 2 Technic pin holes on the 8 mm grid; param `riser` 0-6 mm (default 0, per D7) |
| `battery_cradle.js` (new) | tray sized from the chosen battery component's envelope + 0.6 mm, 1.6 mm walls 10 mm tall, two strap slots 3 x 12, Technic pin holes on the grid. Param `battery` enum of battery component ids |
| `deck_post.js` | round Ø7.2 column, pin bores both ends with entry chamfers, base fillet |
| `unoq_tray.js` | round Ø6.5 standoffs 10 tall with 1.5 mm base fillets, `fastener` `tap` (Ø2.6 pilot), `insert` (Ø4.1 x 5.0 bore, wall ≥ 1.6, so the standoff grows to Ø7.8 for that option), `nut` (Ø3.4 through + 5.7 AF trap under the base); rounded tray corners; two keep-out strips stay free; a 3 mm rib frame instead of a solid floor under the board (saves plastic and print time) |

Agent 2C (`geom/parts/`):

| Part | Changes from v1 |
|---|---|
| `sg90_mount.js` | 2 mm lip around the pocket, 2.5 mm bosses under the tab holes, counterbores for MG996R (M3), and a new param `riser` (int 0-3 Technic pitches, default chosen per servo so the body clears the base: SG90 body hangs about 14 mm under the tabs `[Verify]`, so 2 pitches = 16 mm). The riser is two side walls with pin holes at the bottom, so the mount stands on the plate |
| `lego_servo_horn_adapter.js` | new param `horn` enum `["sg90", "mg996r"]`; pilot positions per horn from `components.json` (`sg90.horn_pilots`, `mg996r.horn_pilots` `[Verify]`, the student measures the horn); 100 % infill note stays |
| `driver_mount.js` (new) | param `driver` enum of driver component ids; standoffs at the component's `holes`, 5 mm tall; for `drv8833_pololu` (no holes) a clip pocket with two flexing tabs; terminal side (from `connectors`) faces the nearest motor |
| `imu_mount.js` (new) | GY-521: 2 standoffs at the hole pair (15.5 apart `[Verify]`), base pins to the grid, IMU axes marked by an engraved arrow (x forward) |
| `hc_sr04_bracket.js` (new) | L bracket: 2 Ø16.5 transducer holes in the upright, 2 M3 pilots at the corner holes (42 x 17 `[Verify]`), base pins to the plate front |
| `wire_clip.js` (new) | snap clip for 2-6 jumper wires that pins into a Technic hole |

### 2.6 Planner and fallback parity

- `PART_LIMITS` already comes from `components.json` (Stage 0), so new parts and params need no Python copy.
- `stl.js` (fallback) builds only the v1 parts it knows (`chassis_plate`, `sg90_mount`, `tt_motor_mount`, `lego_servo_horn_adapter`, `unoq_tray`, `deck_post`). For a new part or a new param it can't honour (`slot_x`, `riser`, `horn`, `fastener: "insert"`), `cadclient` returns `{ ok: false, error: "needs the 3D engine; try again on Wi-Fi" }` instead of a wrong part. `stl.js clampParams` must ignore unknown keys and keep its own subset of limits (read from `components.json` `printed.<name>.v1_limits`).
- `cad/make_stl.py` keeps producing the v1 references only. Python can't run manifold on the dev machine without installing it, so the v2 references come from `node tools/make_stl.mjs`.

### 2.7 Tests (`tests/test_cad.mjs`, agent 2D) and acceptance

1. Reference match: for each part, the recipe at default params equals `remote/site/cad/<name>.stl` on triangle count, bbox (1e-4), volume (1e-6 relative) and a canonical hash (vertices rounded to 1e-4, triangles rotated to start at their smallest vertex, sorted). This replaces the byte-for-byte test, since triangle order is not a stable contract across kernel versions. `tools/make_stl.mjs --check` exits 0.
2. Sweep every value of every limit (the `values()` helper from `test_stl.mjs`), and for enums every value: `status() === "NoError"`, `genus` as expected per part (a plate with n holes has genus n), volume > 0, bbox equals `want()` within 0.01, triangle count ≤ the part's cap (plate 14 x 10 ≤ 40,000; others ≤ 15,000), binary STL ≤ 2 MB.
3. DfAM rules on every swept part: minimum wall ≥ 1.2 mm (test by `minGap` between the part and a 1.2 mm-offset copy of each hole, or by sampling cross-sections at five z heights and checking `CrossSection.offset(-0.6)` keeps the same island count); every horizontal hole wider than 6 mm is a teardrop; bed chamfer present (the z = 0 slice area is smaller than the z = 0.5 slice area).
4. Worker protocol: `cad_worker.js` loaded in Node with a minimal `self`/`postMessage` shim returns transferable `tris` and the same hash as test 1.
5. `cadclient` fallback: with `WebAssembly` deleted from the global, `buildMesh("chassis_plate", {})` returns the `stl.js` result, and `buildMesh("driver_mount", {...})` returns the clear "needs the 3D engine" error.
6. `test_stl.mjs` keeps passing against `cad/v1/`.

Acceptance: every part a plan can name builds in the worker in under 1.5 s on desktop Chrome for the largest plate (measure in the spike page) `[Verify]` on the phone; every test above passes; the old slab path still works.

Effort: 28-36 agent-hours (2A 8-10 incl. spike, 2B 7-9, 2C 7-9, 2D 4-5, 2E 1, 2F 2-3).

Parallel map (Stage 2):

| Agent | Owns | Starts after |
|---|---|---|
| 2A | `vendor/`, `geom/kernel.js`, `geom/dfam.js`, `geom/parts/index.js`, `cad_worker.js`, `cadclient.js` | the spike passes |
| 2B | `geom/parts/{chassis_plate,tt_motor_mount,caster_mount,battery_cradle,deck_post,unoq_tray}.js` | 2A's `dfam.js` API is fixed (stub signatures are enough) |
| 2C | `geom/parts/{sg90_mount,lego_servo_horn_adapter,driver_mount,imu_mount,hc_sr04_bracket,wire_clip}.js` | same as 2B |
| 2D | `tools/make_stl.mjs`, `remote/site/cad/**`, `cad/make_stl.py`, `tests/test_cad.mjs`, `tests/test_stl.mjs` | 2B and 2C done |
| 2E | `cad/*.scad`, `cad/README.md` | 2B and 2C done |
| 2F | `index.html`, `build.js`, `buildtab.js`, `preview.js`, `thumbs.js`, `ar.js` | 2A done, and Stage 1's 1D and 1F finished with those files |

Also in Stage 2, agent 1A's planner (or a later 1A' pass, owning `build_plans.py`) adds `caster_mount`, `battery_cradle`, `driver_mount`, `imu_mount` to the plans' `stl` lists, and `hc_sr04_bracket` only when the goal mentions distance. Only one agent touches `build_plans.py` at a time.

Risks:
- Memory on the iPhone. The page already loads about 118 MB of models. The wasm heap starts small but grows with large booleans. Mitigation: the worker is created on demand (Build tab only, never at page load), one at a time, terminated after 30 s idle; meshes cached as Float32Array (14 x 10 plate at 40,000 triangles is about 1.4 MB); `segsFor` caps circle segments; tests enforce triangle caps.
- Safari module Workers: supported in Safari 15+ `[Verify]`. Mitigation: feature-detect and fall back to `stl.js`.
- Leaked manifold objects (each `Manifold` owns wasm memory until `.delete()`). Mitigation: `withScope()` in every recipe, and a test that builds every part 50 times and asserts the wasm heap (`K.HEAPU8.length` or equivalent) stops growing `[Verify]` the exact property in 3.5.5.
- License: confirm Apache-2.0 in the downloaded package before committing; keep `LICENSE` beside the files.
- A wrong `[Verify]` dimension makes a nicely printed part that doesn't fit. Mitigation: Stage 5 coupons and the measure sheet before any full print.

---

## Stage 3: prove the parts fit

### 3.1 Goal

For every plan size and every param, prove with real meshes that printed parts don't collide with bought parts or each other, that clearances are met, and that holes line up with the component hole patterns. Show the result in the app.

### 3.2 Files

| File | Purpose | Owner |
|---|---|---|
| `remote/site/geom/envelopes.js` (new) | `envelopeSolid(K, componentId)`: a manifold from `envelope`, `below`/`above`, keep-outs and connector boxes, with a 0.3 mm "real-part" margin | 3A |
| `remote/site/geom/fit.js` (new) | `checkAssembly(K, items)` → `{ ok, problems: [{a, b, kind: "overlap"|"gap"|"holes", value, limit}] }` | 3A |
| `tests/test_fit.mjs` (new) | the sweeps below | 3A |
| `remote/site/cad_worker.js` | new message `{op: "fit", plan}` that runs `checkAssembly` | 3A (after 2A releases it) |
| `remote/site/buildtab.js`, `remote/site/build.js` | the "Fit check passed" badge | 3B |

### 3.3 Checks

For each assembly from `assemble(plan)` (Stage 1's `layout.js` placement, Stage 2's meshes):

1. **No collision**: for every pair of items that aren't declared as touching (`touches` list in `layout.js`, for example a tray resting on its posts), `intersect(a, b).volume() < 1e-3 mm³`.
2. **Clearance**: `a.minGap(b, 2.0) ≥ 0.3 mm` for printed-to-bought pairs and ≥ 0.2 mm for printed-to-printed, except declared contacts.
3. **Hole alignment**: for every recipe `fit().seats` entry, every component hole maps to a recipe hole whose axis is within 0.3 mm and whose diameter is right for the fastener (M3 clearance 3.3-3.4, pilot 2.5-2.7, insert 4.0-4.2).
4. **Grid alignment**: every Technic pin hole of a part placed on the plate is within 0.05 mm of a plate hole (the existing rule in `test_ar.mjs` lines 80-88, generalized to every part).
5. **Wheels and caster on the table**: both wheel bottoms and the caster bottom at z = 0 within 1.0 mm (D7), and no other item below z = 0.
6. **Keep-outs respected**: the USB-C keep-out box and the LED matrix's view cone (a 60° cone up from the matrix centre, cropped at 150 mm) hit nothing.
7. **Status**: every manifold `status() === "NoError"`.

### 3.4 Sweeps (`tests/test_fit.mjs`)

- Every plan from the goal x inventory grids in `test_build_plans.py`: export them once from Python into `tests/fixtures/plans.json` with a small venv script `tools/export_plans.py` (owned by 3A; it only reads `build_plans.py`), and add a test in `test_build_plans.py` that the fixture is current.
- Both demo plans.
- Every plate size `minPlate(...)` ≤ nx ≤ 14, `minPlate` ≤ ny ≤ 10 for each car layout, every `slot_dy`, `slot_x` value, every servo and horn, every driver, every battery, every `fastener`.
- Runtime budget: keep `node tests/test_fit.mjs` under 3 minutes on the laptop. If it runs over, sample `slot_*` at 3 values (min, default, max) and plates at the corners and the defaults.

### 3.5 Runtime badge

- After the meshes for a plan are built, `buildtab.js` asks the worker for a fit check in the background (only on the Build tab, only when the phone is not running the camera model, so memory stays bounded).
- Badge states: "Fit check passed" (green), "Fit check: 2 problems" (amber; tap lists them in plain words: "The battery touches the left motor mount by 1.2 mm"), "Fit check unavailable" (fallback generator, grey). A "Measure before printing" chip (Stage 0) shows beside it whenever an unverified component is in the plan, since a passed check only proves the model fits the numbers on file.

Tests: `test_phone_page.mjs` covers the badge states with a fake worker. `test_fit.mjs` asserts that a deliberately broken layout (battery moved 5 mm into a mount) reports exactly that pair.

Acceptance: zero problems across the full sweep, with the D7 exception the only tolerance used; the badge appears for both demo plans in Chrome.

Effort: 10-14 agent-hours (3A 8-11, 3B 2-3).

Parallel: 3A and 3B in parallel (3B codes against the `{ok, problems}` shape with a fake).

Risks:
- Envelopes are boxes, so a real part may fit where the box says no (false alarms) or the reverse. Mitigation: per-component `keepout` boxes for the parts that matter (UNO Q bottom bars, USB-C plug, driver terminals), and Stage 4's detailed models never feed the fit check; the check stays on the conservative envelopes.
- Test time grows with the sweep. Mitigation: the sampling rule above.

---

## Stage 4: the viewer looks like the real robot

### 4.1 Goal

Better light and materials, soft shadows, ghosted envelopes on request, an exploded view, drawn wires, and recognizable bought parts, including the UNO Q with its LED matrix lit. Stay within the phone's memory and frame budget.

### 4.2 Files

| File | Purpose | Owner |
|---|---|---|
| `remote/site/look.js` (new) | `setupScene(THREE, renderer, scene, {quality})`: `RoomEnvironment` + `PMREMGenerator` (64 px env map), `ACESFilmicToneMapping`, exposure 1.0, one key `DirectionalLight` with a 1024 shadow map in preview and 512 in AR, `ShadowMaterial` ground (opacity 0.25) or a baked contact-shadow plane in AR. `materialFor(THREE, item, look)`: printed `MeshPhysicalMaterial` (roughness 0.55, clearcoat 0.1, slight sheen), metal (roughness 0.35, metalness 0.9), PCB (roughness 0.6), rubber (roughness 0.9). `smoothGeometry(geo)` applies `toCreasedNormals(geo, 30°)` | 4A |
| `remote/site/models/tt_motor.js`, `wheel.js`, `driver.js`, `servo.js`, `battery.js`, `caster.js`, `power_bank.js` (new) | procedural models from `components.json`: TT gearbox with the motor can (Ø22.4 with flats), double-ended shaft with flats, locating peg; wheel with tire tread rings and a hub matching the D shaft; drivers with PCB, screw terminals (from `connectors`), chips; servo with tabs and horn; AA holder with cells | 4B |
| `remote/site/models/index.js` | registry grows (1E created it; 4B owns it from here on) | 4B |
| `remote/site/wires.js` (new) | `routeWires(plan, items, C)` → `[{from, to, points: [[x,y,z]...], color, label}]`; pure; resolves `"UNO Q D5"` via `pinPosition`, routes up from each pin, over a 12 mm "harness height" above the higher part, and down; colors by role (power red, ground black, signal yellow/blue/green, I2C blue/white) | 4C |
| `remote/site/ar.js`, `preview.js`, `thumbs.js` | use `look.js`, models, wires; exploded view slider; ghost toggle | 4D |
| `remote/site/assembly.js` | each item gets `explode: [dx, dy, dz]` (direction to move out when exploded) | 4D, after Stage 3 |
| `tests/test_viewer.mjs` (new) | 4.4 | 4A-4D, one section each |

### 4.3 Features

- **Lighting**: the three viewers share `look.js`, so a step picture, the preview and AR look the same. Thumbnails render once with shadows off.
- **Ghost envelopes**: a toggle in preview and AR draws each bought part's `components.json` envelope as a 15 % transparent box with an edge outline, so the student sees the space the part reserves.
- **Exploded view**: a slider 0-1 in the preview moves each item by `explode * t` (deck up 40 mm, tray up 20 mm, wheels out 30 mm, motors out 20 mm, posts up 10 mm). Step pictures use t = 0.3 for the newly added items.
- **Wires**: `TubeGeometry` (radius 0.6 mm, 8 radial segments) along a `CatmullRomCurve3` per row. They appear on the wiring step and on a "Wires" toggle. Unresolved rows (for example "check your board") are listed under the picture rather than drawn.
- **LED matrix**: `models/unoq.js` takes `ledFrame` from `ledMask("hi")` in the preview and step pictures. In AR it animates a slow 2-frame blink at 2 Hz using `instanceColor` updates (no new geometry).
- **Bought parts**: opaque by default; the ghost toggle shows the envelopes instead.

### 4.4 Tests and budgets (`tests/test_viewer.mjs`)

- With a fake `THREE` that counts triangles and draw calls: the whole 14 x 10 car (meshes, models, wires) ≤ 150,000 triangles and ≤ 60 draw calls; the UNO Q model ≤ 3,000 triangles; each wire ≤ 1,000 triangles.
- `routeWires` on every fixture plan: every row whose endpoints resolve gets a wire; endpoints sit within 0.5 mm of `pinPosition`; no wire point lies inside any envelope (sampled every 2 mm).
- `explode` is defined for every item, and at t = 1 no two envelope boxes overlap.
- Every model in the registry stays inside its component envelope plus `below`/`above` (so the fit check's envelopes stay honest).
- Existing lazy-loading tests in `test_phone_page.mjs` (three.js loads only on tap; one WebGL context) keep passing. `RoomEnvironment` and `BufferGeometryUtils` load from the same pinned jsDelivr three@0.170.0 path, which `sw.js` already caches.

Acceptance: on desktop Chrome at 390 x 844 (iPhone viewport) the preview keeps ≥ 50 fps while rotating the 14 x 10 car `[Verify]` on a real iPhone; screenshots of the demo car and arm (taken with installed Chrome headless, saved in the scratchpad) show the LED matrix, wires and shadows.

Effort: 16-20 agent-hours (4A 3-4, 4B 6-7, 4C 3-4, 4D 4-5).

Parallel: 4A, 4B and 4C in parallel (new files only). 4D after all three. 4D waits for Stage 2's 2F and Stage 3's 3B to release `ar.js`, `preview.js`, `thumbs.js`, `buildtab.js`.

Risks:
- GPU memory and frame rate on the phone in AR (camera, ArUco tracking and three.js together). Mitigation: AR uses `quality: "ar"` (no shadow map, contact shadow texture, env map 32 px); a frame-time watchdog drops to that level if the frame time exceeds 33 ms for 2 s.
- GTAO is too costly on the phone; leave it out.

---

## Stage 5: words, docs, demo plans, and the print checklist

### 5.1 Goal

Everything a person reads says the UNO Q is jim's main computer and how it is powered, and nobody prints a full part before a cheap test print confirms the measured numbers.

### 5.2 Files (agent 5A unless noted)

- `remote/site/buildtab.js` (copy only): a "jim's power" card above the wiring list; the badge and chip text from Stages 0 and 3.
- `README.md` (project): a "Hardware" section: UNO Q as the main computer, power options A-C with the datasheet citation, the two-deck layout picture, how to run `tools/make_stl.mjs` and the fit test.
- `cad/README.md`: rewrite the size table for v2 parts, the fallback note, the `[Verify]` list, print settings per part (D10).
- `remote/README.md`: one paragraph on the 3D engine (lazy, worker, fallback).
- `demo.js`: final regeneration after Stages 2-3 (the plan JSON now includes the new parts and `measure`).
- Notion page (the course project page) sections, drafted as Markdown in `writeup/hardware_sections.md` for the student to paste: "jim's brain: the Arduino UNO Q", "Power", "Printed parts and how we checked they fit", "Test prints". The agent drafts; the student publishes.

### 5.3 Measurement sheet and test-print checklist

New file `cad/MEASURE.md` plus a generated in-app view (Build tab → "Before you print"):

**Measure (calipers, write the number into `components.json` and set `verified: true`):**

| Part | Measure | Why |
|---|---|---|
| TT motor | bolt hole spacing; hole centre distance from the gearbox end; shaft distance from the gearbox end; gearbox width and thickness; peg diameter and position | mount slots and shaft hole (currently 17.6, 25.25, 14.0 `[Verify]`) |
| Wheel | outside diameter; width; hub bore shape | ride height and the caster gap |
| Ball caster | total height with the spacers you'll use; hole spacing | D7 |
| Motor battery holder | length, width, height; where the wires leave | cradle size (D8) |
| Power bank | length, width, height; USB-C port position | deck layout |
| Motor driver | board size; hole spacing and diameter; terminal side | driver mount |
| Servo (MG996R especially) | body; tab hole spacing; how far the body hangs below the tabs; horn screw holes | servo mount riser, horn adapter |
| GY-521 / HC-SR04 | hole spacing | their mounts |
| UNO Q | height of the two underside bars and their x positions; LED matrix first LED | tray keep-outs `[Verify]` |

**Test prints, in order (each under 20 minutes, PLA, 0.2 mm):**

1. Pin-hole coupon: a 6 x 1 strip with holes 4.6 to 5.2 mm. Pick `hole_d` where a Technic pin pushes in with a thumb and holds.
2. Fastener coupon: three Ø6.5 standoffs with a Ø2.6 pilot, a Ø4.1 insert bore and a nut trap. Drive an M3 screw into each.
3. TT wall coupon: just the motor wall of `tt_motor_mount` (no base). Bolt the motor on; the shaft must turn freely in the hole.
4. UNO Q post coupon: the tray's 4 standoffs on a thin 1.2 mm frame. Set jim on it; all 4 holes must line up without forcing.
5. Then the full parts, in this order: plate, mounts, posts, tray, cradle, driver mount.

Add these coupons as `fit_coupon` (param `kind` enum `["pins", "fasteners", "tt_wall", "unoq_posts"]`) in Stage 2C's file list if time allows; otherwise they're a Stage 5 follow-up for 2C's owner.

### 5.4 Tests

- `test_phone_page.mjs`: no user-facing string says "M3 screws" for the TT motor; every printed part in `components.json` has a `PRINTED_NAMES` entry and a `cad/README.md` row (simple text checks).
- `test_build_plans.py`: every plan's `summary` mentions jim's power when the plan adds a power-bank need.

Effort: 5-7 agent-hours.

Parallel: 5A alone (it touches many docs). The Notion draft can go to a second agent since it's a new file.

---

## 4. Parallelization map (whole project)

No two agents share a file at the same time. Arrows mean "must finish first".

```
Stage 0:  0A ─┬─> 0B (Python)
              └─> 0C (JS)
Stage 1:  0* ─┬─> 1A (planner) ──────> 1D (build/demo/phone tests)
              ├─> 1B (slab parts) ─> 1C (layout/assembly) ─┐
              └─> 1E (UNO Q model) ────────────────────────┴─> 1F (viewers)
Stage 2:  spike 2A ─> 2A ─┬─> 2B (parts group A) ─┬─> 2D (refs/tests) ─> 2E (scad/docs)
                          └─> 2C (parts group B) ─┘
                          └─> 2F (wire cadclient into the page; after 1D, 1F)
Stage 3:  2D ─> 3A (fit + test_fit)     3B (badge, fake worker) in parallel
Stage 4:  1E ─> 4A, 4B, 4C in parallel ─> 4D (after 2F and 3B)
Stage 5:  everything ─> 5A
```

Shared-file rules:

- `components.json`: one writer at a time. In practice 0A writes it, then sections are handed out (1A `kinds`/`defaults`, 1B and 2A `printed`, 1C `layouts` through its tool, 4B the `render` fields). Each change is followed by `python tools/sync_components.py`.
- `index.html` `?v=` bumps: the last agent of each stage to touch a module bumps the tags once.
- `build_plans.py`: 1A in Stage 1, then the same agent (or a successor with the same brief) for the Stage 2 planner additions.

## 5. Top risks

1. **Unverified dimensions produce good-looking parts that don't fit** (TT holes, wheel, caster, battery holder, servo hang, UNO Q underside bars). Mitigation: `verified` flags, the in-app "Measure before printing" chip, the measurement sheet, and the coupons before full prints.
2. **iPhone memory** with about 118 MB of models already loaded, plus the wasm kernel, meshes and richer scenes. Mitigation: worker on demand and terminated when idle, triangle and draw-call budgets enforced by tests, an AR quality level, the slab fallback.
3. **manifold-3d integration**: Node loading without npm, Safari module workers, object leaks, version determinism. Mitigation: the Stage 2 spike gate, `withScope`, canonical-hash reference tests instead of byte matches, vendored pinned files with recorded hashes.
4. **Powering jim untethered**: a 4 x AA pack can't feed VIN (7 V minimum, datasheet p.11); power banks may auto-off at low draw; a 2S LiPo browns jim out near empty. Mitigation: D1 default (power bank), explicit wiring rows, a planner test that never sends under 7 V to VIN.
5. **Ripple from changing defaults** (Maker Drive, 12 x 8 minimum, new plan keys) across the planner tests, demo JSON and phone tests. Mitigation: one owner per file and regenerating the demo JSON from the planner rather than hand-editing it.
6. **Top-deck stability** (centre of mass about 35 mm higher). Mitigation: the power bank on the bottom deck when it fits; the student does a tip test on the first build.

## 6. Sources

- Arduino UNO Q datasheet ABX00162/ABX00173, sections 3.1-3.3 (pages 10-11) and 4.1-4.3 (pages 12-13): [docs.arduino.cc PDF](https://docs.arduino.cc/resources/datasheets/ABX00162-ABX00173-datasheet.pdf)
- Component dimensions and DfAM numbers: research findings A, B and C passed in the brief (their own sources: Adafruit 3777 drawing, Pololu caster page, Cytron Maker Drive datasheet Rev 1.0, Keystone 2477/2462, manifold-3d docs). Re-check each against the original before setting `verified: true`.

## Decisions (William, Dec 8)

- D1 Power: USB-C power bank (5 V / 3 A) for the UNO Q; the AA pack runs only the motors.
- D2 Layout: UNO Q on a printed top deck on 4 posts; smallest DC car plate is 12 x 8.
- D3 Default motor driver: Cytron Maker Drive (L298N stays supported).
- D4 manifold-3d: load from the jsDelivr CDN (no vendored copy).
- Other decisions (D5 self-tapping M3 into 2.6 mm pilots, D7 accept the 0.7 mm caster mismatch, D8 measure the owned battery holder, D9 keep the old generator as fallback, D10 PLA test prints / PETG mounts) use the plan's recommended defaults unless changed.

## Decision update (William, Dec 9)

- Layout search showed no car fits 12 x 8 with an on-board power bank. New decision: a small USB-C power bank rides on the car (no bigger than 41 x 30 x 40 mm, from the layout search), and the minimum (and current maximum) DC car plate is 14 x 10. This supersedes D2/D3's 12 x 8.

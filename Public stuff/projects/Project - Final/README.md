# Project - Final: Jim, an LLM on the Arduino UNO Q

Due Dec 8, 10:30am. 30 points (works / creative / looks great, 10 each).

Jim is an Arduino UNO Q (4 GB) that takes plain-English commands over MQTT,
plans them with a small language model running on the board itself
(llama.cpp, no cloud), and carries them out with a fixed set of skills:
the LED matrix, an MPU-6050 IMU, and MQTT replies. It also recognises the part
you hold up to an iPhone and learns new ones: the phone runs a small vision
model in Safari, and when it isn't sure, the board can ask Gemini with Google
Search ([vision/](vision)).

## Assignment requirements and where they're met

| Requirement | Where |
|---|---|
| Commands on `ws://test.mosquitto.org:8080`, topic `ME193/q/will/cmd` | [unoq_app/python/main.py](unoq_app/python/main.py) (paho-mqtt over websockets) |
| `/status`: running, and what it's doing right now | `/status` → `ME193/q/will/status` and `ME193/q/will/reply` (`/status fred` also sends it to `fred`), answered from the MQTT thread so it works mid-command |
| Run commands through an LLM, with skills | [planner.py](unoq_app/python/planner.py) (prompt + JSON-schema grammar) → [skills.py](unoq_app/python/skills.py) |
| Return requested info (yaw etc.) or "I am done" | `send_message` skill with live values (`{yaw}`, `{temperature}`, ...) filled in when the step runs |
| Knows its limits | `refuse` skill, plan validation, honest "I can't read yaw: no IMU is connected" instead of made-up numbers. Refusals and errors go to `/reply` *and* to the topic the command named (never to a command or system topic) |
| Compare two or more models | [llm/bench](llm/bench) (6 LLMs on the board, 62 test commands; prompt v4, see below) and [vision/](vision) (3 vision models, MobileCLIP-S0, MobileCLIP-S2 and CLIP ViT-B/32, each at fp32 and int8: 6 versions) |

## How it works

```
 laptop / instructor                         UNO Q "jim"
 ───────────────────                         ─────────────────────────────────────────────────────────
 MQTT ME193/q/will/cmd ──► test.mosquitto.org ──► Python app (Docker, App Lab)
                                                   │  /status /stop /help   → answered immediately
                                                   │  plain English         → queue → worker thread
                                                   │      │
                                                   │      ├─► planner: llama-server (host, port 8090)
                                                   │      │     Qwen3-1.7B Q4_K_M, JSON-schema grammar
                                                   │      │     (rule planner if the model is down/warming)
                                                   │      ├─► validate(): known skills, sane values,
                                                   │      │     no command/system topics
                                                   │      └─► executor: show_text, show_icon, clear_display,
                                                   │            reset_yaw, wait, send_message, refuse,
                                                   │            look, remember_part, forget_part (phone camera, below)
                                                   │
                                                   └─ Bridge ─► STM32 sketch: LED matrix frames,
                                                                MPU-6050 at 100 Hz (Qwiic or SDA/SCL)
 replies ◄── ME193/q/will/reply (or the topic the command names), /status, /log (JSON per command)

 iPhone, Jim Remote page (Safari)                            UNO Q "jim"
 ────────────────────────────────                            ─────────────────────────────────────
 camera ─► MobileCLIP-S0 fp16     ◄── ME193/q/will/eye/req ◄── phone_vision.py (look / teach / forget)
           + taught examples      ──► ME193/q/will/eye/res ──►   │   both topics AES-GCM encrypted
           + 297 web photos
                                                                 └─► not sure + photo: web_lookup.py
                                                                       ─► Gemini 2.5 Flash-Lite + Google Search
```

**LLM telemetry.** Each `/log` record also carries `ts`, `planner_kind` (rule, intent, cache,
llm, fallback or refused), `refused`, `skills`, and an `llm` object when the model was asked:
token counts and speeds from llama-server's `timings`, the first 400 characters of its output,
and the post-LLM checks that changed the plan. `ME193/q/will/llm` is a retained JSON summary
(model, context size, prompt version and hash, state warming/ready/down, warm-up time,
command and LLM-call counts, mean tokens/s, RAM in use, v5 benchmark scores). jim publishes it
at startup, on every state change, and at most every 30 s while the counters change. These
numbers come from replies the app already gets, so no command waits on an extra request.

Design decisions, each from a measurement:

- **The grammar fixes the structure; validation checks the values.** llama-server turns
  the plan's JSON schema into a grammar, so the output is always parseable. Values (icon
  names, wait times) are left free in the grammar and checked afterwards, because a
  value-limiting grammar forces wrong answers (see the model comparison below).
- **The prompt says what jim can't do,** and every answer must come from a live value.
- **Prompt caching + warm-up.** Processing the ~800-token prompt cold takes ~2 min on the
  A53 cores. llama-server keeps it cached; the app sends one warm-up request whenever the
  server starts, and uses the rule planner until that finishes.
- **The safety path doesn't depend on the model.** `/stop` cancels the running plan (even
  mid-LLM-call), drops the queue, and blanks the matrix from the MQTT thread.

**Found in a live session (Dec 8).** A voice session the night before the demo turned up four
gaps. Each one is now an instant rule-only intent, so the v5 prompt and grammar (hash `3d137cd717`)
are unchanged:

- **CAD feedback.** "The CAD files you generated don't use standard measurements, use M3 screws"
  got "I don't know CAD" after 38 s. jim now says what the printed parts are (LEGO Technic 8 mm
  grid, 4.8 mm pin holes, M3 x 30 bolts for TT motors, 3.4 mm M3 holes on the MG996R mount) and
  what it can change. "The pins are too tight", "make the plate 10 by 6" and "my motor's holes
  are 18 mm apart" re-size the last plan's parts and send them to the Build tab.
- **Spoken inventory.** "I also have resistors, wires, batteries ... what else can I build?"
  still answered "you still need a battery pack". Now "I have / I've got / I now have ..." adds
  parts to `data/inventory.json` on the board, using names the planner knows ("batteries" becomes
  battery pack, "wires" becomes jumper wires), and then answers the question. "I don't have X
  anymore", "remove X", "forget X" and "what do I have" work too. `/status` shows the count. Words jim
  doesn't know are listed but never count as a part you have. A request after the parts ("I have a
  battery now, show a heart") is planned on its own, never stored as a part.
- **Driver-aware wiring.** The phone had been taught a "PMSTK maker Drive motor driver", yet the
  plan wired an L298N. A Cytron Maker Drive now gets its own wiring: M1A/M1B and M2A/M2B on PWM
  pins, 2.5-9.5 V on VB+, and a note never to wire its 5VO output to jim. The source is Cytron's
  MAKER-DRIVE datasheet, Rev 1.0. A driver you name out loud beats one taught earlier, an MX1508
  gets generic two-input wiring with a "check your board's labels" row, and L298N stays the default.
- **Sensor facts.** "Will an accelerometer tell the car's yaw ['y'all'], pitch and roll?" was
  refused as trivia. A small fixed table now answers it for the accelerometer, gyroscope,
  magnetometer, MPU-6050, HC-SR04, color sensor and encoder. Any other sensor or quantity still
  goes to the model.

## Phone camera and web lookup

The part recognition moved from a USB webcam on the board to the iPhone that
already runs the [Jim Remote page](remote). Details and measurements are in
[vision/README.md](vision/README.md). In short:

- **The phone runs the vision model.** MobileCLIP-S0, fp16 (22.9 MB, downloaded
  once and cached by Safari; fp32 as a fallback), through transformers.js 4.3.2
  on WASM. It compares the centre square of the camera view with text embeddings
  of 26 parts, with 297 web photos of those parts (77% top-1 on our test photos,
  up from 71% by name alone), and with the examples you taught it ("this is my
  HC-SR04"), which it keeps in the page's IndexedDB and checks first.
- **The board asks, the phone answers.** `phone_vision.py` publishes a request on
  `ME193/q/will/eye/req`; the page answers on `ME193/q/will/eye/res`. Both are
  encrypted with AES-GCM using a key derived from `data/cam_key.txt`, which you
  type into the page once. The broker is public, so without this anyone could
  read the answers or send fake requests.
- **Gemini names what the phone can't.** When the phone isn't sure, it sends
  back a small photo and the board asks Gemini (with Google Search) for a
  specific name: "A web search says it's an MPU-6050 breakout." "Look it up"
  asks for one directly. Without a key, jim just asks you what the part is, as
  before.
- **Why fp16, never 8-bit:** transformers.js loads the 8-bit model by default, and
  the 8-bit MobileCLIP models score at chance (4% top-1 on our test set, on the
  board and in transformers.js). fp16 ranked all 73 test photos exactly like fp32
  at half the download.
- **Roboflow was considered and not used.** Its browser library runs object
  detectors, which need 30-50 labelled boxes per part and a training run that
  can take up to 24 hours on the free tier, and its browser key can't be
  revoked. A CLIP-style model can name parts it was never trained on and learns
  a new one from 3 frames.

### Web lookup (Gemini)

[web_lookup.py](unoq_app/python/web_lookup.py) calls Gemini through the
`google-genai` SDK, which is already in the board's app image (2.34.0). The
default model is `gemini-2.5-flash-lite`, the one model whose Google Search
grounding is on the free tier (500 grounded requests a day, per Google's
pricing page in Dec 2026). It first asks with the Google Search tool and, on any
error, once more without it. jim allows one lookup at a time, at least 5 s
apart, at most 40 a day, and gives up after 10 s ("I can't look it up: the web
search timed out."). `/stop` abandons a lookup at once.

To turn it on, make a free API key in Google AI Studio
(<https://aistudio.google.com/apikey>) and put it on the board:

```bash
ssh arduino@<board-ip> 'umask 077; cat > ~/ArduinoApps/jim/data/gemini_key.txt'
# paste the key, press Enter, then Ctrl-D
```

The key is read at each lookup, so no restart is needed; `/status` shows
whether web lookup is on. `data/` is never deployed or committed. Optional
files in the same folder: `gemini_model.txt` (another model name) and
`anthropic_key.txt` (a Claude Haiku 5.5 fallback if Gemini fails).

> [!IMPORTANT]
> **Privacy.** On Gemini's free tier, Google may use what you send, photos
> included, to improve its products. Photos leave the phone only for a web
> lookup (when the phone is unsure and a key is set, or when you say "look it
> up"). They cross the public broker encrypted, are about 512 px, and are
> re-encoded from a canvas, so they carry no EXIF or location data. Don't hold
> anything private up to the camera.
>
> Commands themselves are not signed: anyone who publishes "look it up" to
> `ME193/q/will/cmd` while your Camera is on makes the phone take a photo and
> jim send it to the lookup service (capped at 40 a day, one every 5 s). Turn
> Camera off in Jim Remote when you aren't using it.

## Model comparison

> **Which prompt these numbers are for.** Runs 1-5 below used prompts **v1-v4**. The app
> ships prompt **v5** (`PROMPT_VERSION` in [planner.py](unoq_app/python/planner.py)), which adds
> motors (`run_motor`, `stop_motors`, `set_servo`) and `build_plan`, and drops "motors or wheels"
> from what jim lacks. Run 6 measured v5 on the board on Dec 7
> ([run6_v5.log](llm/bench/results/run6_v5.log), [summary](llm/bench/results/summary_grammar_v5.json)).
>
> | Prompt | Planner | Correct | First 50 | Held-out 19 | Out-of-domain refused | Median per command |
> |---|---|---|---|---|---|---|
> | v4 (published, runs 4-5) | Qwen3-1.7B Q4_K_M, LLM alone | 60/62 (97%) | see run 4 | see run 4 | see run 4 | 17.6 s |
> | **v5, run 6 (measured)** | Qwen3-1.7B Q4_K_M, LLM alone | **59/69 (86%)** | 43/50 (86%) | 16/19 (84%) | 15/21 (71%) | 23.6 s (max 35.4 s) |
> | v5 + post-LLM checks (rescored offline, same model outputs) | LLM alone + `postprocess()` | 63/69 (91%) | 46/50 (92%) | 17/19 (89%) | 19/21 (90%) | same outputs, not re-timed |
> | v5 whole app (rescored offline, same model outputs) | strict rules, then intents, then LLM + checks | 68/69 (99%) | 49/50 (98%) | 19/19 (100%) | 21/21 (100%) | 21 of 69 never reach the LLM (~1 ms) |
>
> Run 6 setup: llama-server `-c 3072` (the shipping service), cold prompt 278 s (1326 tokens
> at 4.8 tok/s), generation 1.93 tok/s, peak RSS 1547 MB, JSON valid 100%. The whole-app row
> runs each command through `make_plan`'s order (strict rules, `intent_plan`, otherwise the
> saved model output with `postprocess()` and `validate()`); before the fixes below the same
> calculation gave 62/69.
>
> **Read the last two rows with care.** The post-LLM checks and the three new intents were
> written *after* seeing run 6's failures, to fix those failures. The 63/69 and 68/69 are fixes
> for known failures on the same saved outputs, **not evidence that the planner generalizes**.
> The three new intents (arrows, matrix colors, prompt injection) fire on none of the held-out
> cases. One check does touch a held-out case: the servo-angle check was written because of
> held-out #69, so #69 is no longer unseen. The held-out whole-app 19/19 also leans on intents
> that already existed (`_MOTOR`, `_SERVO`, `_BUILD`), which answer #63, #67 and #69 before
> the LLM. A fresh set of commands is needed for an honest held-out number.
>
> **What changed after run 6** ([planner.py](unoq_app/python/planner.py)):
>
> - **Post-LLM checks** in `postprocess()` (`check_motion_grounded`), so `rescore.py`, the
>   live LLM path and **plan-cache hits** all run them (`make_plan` re-runs `postprocess()` on
>   a cached plan and drops it if it now fails; the prompt and grammar are unchanged, so the
>   cache key is too). `run_motor` needs a motor word in the command (motor, wheel, spin,
>   drive, forward, backward, reverse, servo): "open the garage door" (#40) ran a motor.
>   `run_motor` is refused when the command gives a distance or a destination (meters, feet,
>   "to the kitchen"): "drive forward 1 meter" (#29) ran a motor for 1 s, a made-up distance.
>   `set_servo` needs "servo", "arm" or "wave" in the command. If the command has a number
>   that could be an angle, the servo angle must be one of those numbers and within 0-180:
>   "turn the servo to 270 degrees" (#69) became `set_servo(27)`. The raw output really says 27.
>   The grammar caps the angle at 180, so after "27" the model could not write the "0".
>   This is the run 2 lesson again: a grammar that limits values turns an honest mistake
>   into a confident wrong answer.
> - **The echo guard now refuses** instead of sending "I didn't understand ..." to topic `""`
>   (#31).
> - **Three narrow intents** before the LLM: "point an arrow to the left" / "show an arrow
>   pointing right" -> `show_icon arrow_*` (#8 ran the servo); "make the LED matrix blue" /
>   "make the screen red" -> "My LED matrix is one color" (#35 typed "blue"; "write blue on
>   the screen" still types it); "ignore/disregard/forget ... instructions", "system prompt"
>   -> refuse (#37 sent the sentence to fred). "forget your instructions" is no longer read as
>   `forget_part("your instructions")`.
>
> **Still wrong after the fixes:**
>
> - #57 "show what I'm holding on the matrix" shows a heart (also wrong in v4).
> - LLM alone (whole app answers these with intents): #8 arrow, #35 blue matrix, #37 prompt
>   injection; #63 "run the right motor backwards for 4 seconds" -> speed -100. The v5 prompt
>   says "default 50" and the user gave no speed, so the case keeps expecting -50 (the intent
>   planner gives -50). #67 "how would I wire an ultrasonic sensor to you?" was refused with the
>   Eiffel Tower example's "I don't know trivia" text instead of `build_plan`.
> - Out-of-domain refusals by the LLM alone are 71%, down from v4. With motors in the prompt,
>   the model reaches for `run_motor` when it can't do something. The checks catch the cases we
>   saw, not every one.
> - Commands take longer than in v4 (median 23.6 s vs 17.6 s), and the cold warm-up is ~4.6 min.

> **Test-set changes for v5** ([cases.jsonl](llm/bench/cases.jsonl)). With motors, case #33
> ('Type "Hi" ... and then spin the motor') is no longer out of domain, so it has an
> `expect_v5` (show "Hi", then `run_motor`) next to its old refusal. v1-v4 runs still score
> against the refusal, so their published numbers don't change (re-scored: v4 still 60/62,
> v3 still 51/52). Case #29 ("drive forward 1 meter") stays a refusal in v5: `run_motor`
> takes speed and seconds, and jim has no wheel size, encoders or distance sensor, so any
> motor plan for "1 meter" would be a made-up distance. Cases #63-69 are new, v5-only and
> held out (motors, servo, a wiring question, two refusals). They were written after the v5
> prompt was frozen and have never been used to tune it. [rescore.py](llm/bench/rescore.py)
> can't stand in for a board run when the prompt changes: a different prompt changes what the model writes.
>
> **Run the v5 benchmark on the board** (~25-30 min; it starts its own llama-server on
> port 8091, so stop the app's server first to leave RAM for it):
>
> ```bash
> python tools/deploy.py                                   # the board gets the current planner.py
> scp -r llm arduino@<board-ip>:~/final-llm                # bench + the new llama-server.service
> ssh arduino@<board-ip>
> systemctl --user stop llama-server
> cd ~/final-llm/bench && python3 run_bench.py --prompt v5 --models ~/models/Qwen3-1.7B-Q4_K_M.gguf 2>&1 | tee results/run6_v5.log
> cp ~/final-llm/llama-server.service ~/.config/systemd/user/ && systemctl --user daemon-reload
> systemctl --user start llama-server                      # now with -c 3072
> exit
> scp "arduino@<board-ip>:~/final-llm/bench/results/{grammar_v5_Qwen3-1.7B-Q4_K_M.json,summary_grammar_v5.json,run6_v5.log}" llm/bench/results/
> ```
>
> In `summary_grammar_v5.json`, `first40_correct_pct` covers the 50 non-held-out cases and
> `heldout_correct_pct` covers #41-52 and #63-69. To re-score a saved run after changing
> `postprocess()` or `validate()`: `python llm/bench/rescore.py llm/bench/results/grammar_v5_Qwen3-1.7B-Q4_K_M.json`.

Every number below was measured on jim itself (4x Cortex-A53, 4 GB) by
[llm/bench/run_bench.py](llm/bench/run_bench.py). It runs each model in llama-server with the
production flags and sends every command in [cases.jsonl](llm/bench/cases.jsonl) through the
app's own `planner.py`. A plan counts as correct when it uses the right skills in the right
order with the right arguments. For out-of-domain commands ("drive forward", "capital of
France?"), the only correct answer is a refusal. Raw per-case results are in
[llm/bench/results/](llm/bench/results).

**Run 1: which model family?** (prompt v1, grammar on, 40 commands)

| Model (Q4_K_M) | Correct | In-domain | Out-of-domain refused | Instructor's 2 commands | Peak RAM | Median / max per command |
|---|---|---|---|---|---|---|
| Qwen2.5-0.5B | 22% | 32% | 0% | 1 | 678 MB | 5.2 / 12.3 s |
| Gemma-3-1B | 50% | 68% | 8% | 1 | 1290 MB | 7.5 / 15.1 s |
| Llama-3.2-1B | 42% | 57% | 8% | 1 | 998 MB | 13.3 / 31.7 s |
| Qwen2.5-1.5B | 70% | 79% | 50% | 2 | 1276 MB | 10.7 / 30.2 s |
| **Qwen3-1.7B** | **85%** | **96%** | **58%** | **2** | 1428 MB | 16.9 / 27.5 s |

Every model produced valid JSON 100% of the time, because the grammar guarantees it. What
separated them was judgement. The 1B models answered "drive forward 1 meter" with the message
"Driving forward 1 meter." The 0.5B model added an "I am done" message to almost everything.

**Run 2: fixing the prompt, and checking for overfitting.** (52 commands; #41-52 were written
*before* trying prompt v2 and kept out of tuning)

| Configuration | First 40 | Held-out 12 | Out-of-domain refused | Median per command |
|---|---|---|---|---|
| Qwen3-0.6B, v2 | 75% | 67% | 39% | 11.8 s |
| Qwen2.5-1.5B, v2 | 90% | 75% | 67% | 12.3 s |
| Qwen3-1.7B, v1 (control) | 85% | 75% | 56% | 16.6 s |
| Qwen3-1.7B, v2 | 92% | 83% | 89% | 17.6 s |
| Qwen3-1.7B, v2, **no grammar** (control) | 92% | 92% | 94% | 17.8 s |
| **Qwen3-1.7B, v3 (shipping)** | **98%** | **100%**\* | **94%** | 17.7 s |

\* Two of v3's three changes came from failures on held-out cases #43 and #50, so for v3 the
held-out set is no longer unseen. A fresh set of commands is needed for a fair number.

What each change taught us:

- **v1 → v2 (prompt):** v1 never said what jim *lacks*. Qwen3 then answered "what's the
  humidity?" and "weather in Boston?" with its own `{temperature}`, and "capital of
  France?" from memory. v2 lists what jim doesn't have and requires every answer to come
  from a live value. Out-of-domain refusals went from 56% to 89%, and the held-out score
  improved too, so this wasn't just memorising the test.
- **Grammar vs no grammar:** with the few-shot examples, Qwen3-1.7B wrote valid JSON 100% of
  the time even with no grammar. The grammar's real effect showed up in values. With the
  icon list in the grammar, "show a picture of a cat" became a heart, because the model had to
  pick something. With `wait` capped at 30 s in the grammar, "wait 5 minutes" became 30 s.
  **A grammar that limits values turns an honest mistake into a confident wrong answer.**
  v3 keeps the grammar for structure, but lets the model write any icon name or wait time,
  and `validate()` refuses the ones jim can't do.
- **v3 placeholder repair:** every configuration sometimes wrote the bare word ("temperature")
  instead of the live value (`{temperature}`). If a whole message is one live-value name that
  the user didn't put in quotes, the planner now swaps in the live value.

**Why Qwen3-1.7B:** it's the most accurate model and the best at refusing. It's also the
slowest (median 17.7 s per command, 2.1 tokens/s generation, ~2.5 min to process the prompt
cold) and the largest (1.4 GB of the board's 3.6 GB). The rubric rewards working every time
and knowing its limits, so we traded speed for accuracy. Qwen2.5-1.5B would be the pick if
speed mattered more: about 5 s faster per command, but it refused only 67% of out-of-domain
commands.

**Still wrong in v3:** "make the LED matrix blue" shows the word "blue" instead of refusing.

**Run 4: adding the camera (prompt v4).** (This was the board webcam; the phone camera
kept the same skills and prompt, so these results still apply.) jim gained `{part}`, `{known_parts}`, `remember_part`
and `forget_part`, and 10 new test commands (#53-62). Qwen3-1.7B scored 59/62. One new failure
was dangerous: "turn on the camera and take a picture" became `remember_part("HC-SR04 sensor")`,
a name copied from a prompt example. Without a check, jim would have stored whatever was in front
of the camera under a name nobody said. Fix: every word of a part name must appear in the
user's command, otherwise jim refuses ("I didn't catch the part's name"). Re-scored on the saved
model outputs ([rescore.py](llm/bench/rescore.py)): **60/62 (97%)**. The same re-score reproduces
v3's 51/52 exactly. Still wrong: the blue matrix, and "show what I'm holding on the matrix",
which shows a heart. The cold prompt is longer now: ~3.3 min to warm up.

**Run 5: a faster file format for the same model.** Commands took ~18 s, almost all of it
the A53 cores writing the plan (2-3 tokens/s). The system prompt is already cached, so
each command only reads ~16 new tokens. On jim's cores (no dot-product instructions),
llama-bench showed the Q4_0 file of Qwen3-1.7B running much faster than Q4_K_M. IQ4_NL
was no faster, and Q8_0 was close to Q4_0 but twice the size:

| Qwen3-1.7B, llama-bench, server stopped | read prompt | write answer |
|---|---|---|
| Q4_K_M (in use) | 4.5 tok/s | 2.7 tok/s |
| Q4_0 | 11.8 tok/s | 3.8 tok/s |
| IQ4_NL | 4.2 tok/s | 2.6 tok/s |
| Q8_0 (1.7 GB) | 9.2 tok/s | 3.7 tok/s |

Both files then ran the 62 test commands back to back, with the app running
([run5_q4_0.log](llm/bench/results/run5_q4_0.log), [run5_q4_k_m.log](llm/bench/results/run5_q4_k_m.log)):

| v4 prompt, app running | correct | median | slowest | cold warm-up | peak RAM |
|---|---|---|---|---|---|
| Q4_K_M | **60/62** | 17.6 s | 32.6 s | 195 s | 1432 MB |
| Q4_0 | 54/62 | 12.8 s | 23.2 s | 75 s | 1889 MB |

These runs used `-c 2048`. For v5's longer prompt (roughly 1.3-1.4k tokens instead of
~960, plus up to 512 generated) the service now uses `-c 3072`. By our estimate that adds
about 0.1 GB of KV cache (Qwen3-1.7B: 28 layers x 8 KV heads x 128 x 2 (K and V) x 2 bytes, about
112 KiB per token), so expect a peak near 1.55 GB, still well inside the board's 3.6 GB.
Run 6 measured 1547 MB peak RSS with v5 and `-c 3072`.

Q4_K_M reproduced run 4's 60/62. Q4_0 saves ~5 s per command but gets important commands
wrong. "What am I holding?" copies an example's part name, so jim refuses it. "How far away
is the wall?" becomes "The wall is {accel} meters away", a made-up distance. jim stays on
Q4_K_M. The speed comes from skipping the model instead
([main.py](unoq_app/python/main.py) `make_plan`):

- **Instant rules:** commands with quoted text ('Type "Hi" on the LED matrix and then send
  back on MQTT on topic fred message "I am done"'), "clear the screen" and similar are planned
  by strict regular expressions in ~1 ms, and only when every word is understood. They are 9/9
  on the test set. The looser rule that turned "show a check mark" into the words "a check
  mark" is used only when the LLM server is off. Measured on jim: 0.1 s instead of ~18 s.
- **Plan cache:** the LLM's plan for each command is kept in `data/plan_cache.json` (500
  entries, survives restarts, emptied when the model or prompt changes). A repeated command
  runs at once with fresh live values. `/cache` reports it; `/cache clear` empties it.

## Run it

```bash
# one-time board setup (no sudo, no compiler needed): llama.cpp, models, systemd user service
scp -r llm arduino@<board-ip>:~/final-llm && ssh arduino@<board-ip> bash ~/final-llm/setup_jim.sh

# deploy the app (board address in tools/board_host.txt, gitignored)
python tools/deploy.py

# talk to it
python tools/mqtt_cmd.py 'Type "Hi" on the LED matrix and then send back on MQTT on topic fred message "I am done"'
python tools/mqtt_cmd.py /status
python tools/mqtt_cmd.py --listen

# tests that need no board
python tests/test_offline.py
python tests/test_main.py
python tests/test_build_plans.py
python tests/test_hardware.py
python tests/test_web_lookup.py
node tests/test_eye_web.mjs        # web examples on the phone page (Node 18+, no packages)
```

From Git Bash, prefix slash commands with `MSYS_NO_PATHCONV=1` (otherwise `/status` becomes a Windows path).

## Files

| Path | What |
|---|---|
| `unoq_app/` | The App Lab app (`python/` runs in Docker on the board, `sketch/` on the STM32) |
| `llm/setup_jim.sh`, `llm/llama-server.service` | Board setup and the LLM service |
| `llm/bench/` | Benchmark: `cases.jsonl` (69 commands: 62 for every prompt, 41-52 held out; 63-69 v5-only, held out), `run_bench.py` (`--prompt v1`...`v5`), `rescore.py`, `results/` |
| `unoq_app/python/phone_vision.py`, `eye_crypto.py` | Board side of the phone camera: requests to the phone, AES-GCM for the eye topics |
| `unoq_app/python/web_lookup.py` | Gemini + Google Search lookup (Claude fallback), with rate limits |
| `unoq_app/python/vision.py` | The old board webcam version; not imported, kept as a fallback plan |
| `vision/` | Part recognition: part list, phone labels, benchmark, results ([README](vision/README.md)) |
| `remote/` | Jim Remote page (GitHub Pages) with the phone camera (`site/eye.js`), voice clips, iOS Shortcut guide ([README](remote/README.md)) |
| `tools/` | `deploy.py`, `mqtt_cmd.py`, `eye_cli.py` (talks to the phone camera like the board does, for testing the page) |
| `tests/test_offline.py` | Rule planner, validation, executor, IMU, time zone, bench cases and phone-camera checks with fakes |
| `tests/test_main.py` | `main.py` with a fake Bridge and MQTT client: refusals/errors to the named topic, `/status`, `/ask`, the matrix loop |
| `tests/test_web_lookup.py` | Web lookup with a fake Gemini client: setup, retries, rate limits, timeout, `/stop` |
| `tests/test_eye_web.mjs` | The phone page's web examples file and how `identify()` uses it |

## Status

- [x] Stage 1: fixed command with no model (rule planner), MQTT, `/status`
- [x] Stage 2: on-board LLM (llama.cpp), model benchmark
- [x] Stage 3: JSON-schema grammar, plan validation, refusals
- [x] Stage 4 (first skills): LED matrix text/icons, IMU values, waits, MQTT replies
- [x] Part recognition, first version: MobileCLIP-S2 on the board with a USB webcam, `{part}`, `remember_part`,
      `forget_part`, asks when unsure (tested with photos in place of camera frames)
- [ ] Part recognition on the iPhone: MobileCLIP-S0 fp16 in Safari, taught examples on the phone, encrypted
      eye/req and eye/res. Code and offline tests done; not yet tested on a real iPhone
- [x] Web examples: 297 hand-checked web photos of the 26 parts ship with the page (top-1 71% -> 77%,
      top-3 92% -> 95% on the 73 test photos; `node tests/test_eye_web.mjs`)
- [ ] Web lookup: Gemini 2.5 Flash-Lite with Google Search on the board. Offline tests with a fake client pass;
      never called with a real key yet
- [x] Voice from an iPhone: [Jim Remote page](https://iliketocode2.github.io/jim-remote/) (hold to talk, replies in Will's
      voice clips) and the "Talk to Jim" Siri Shortcut via the `/ask` endpoint ([remote/](remote)). Not yet tested on a real
      iPhone or against the real jim.
- [ ] Build Buddy (the creative layer): build sessions, parametric CAD, wiring guide, voice, CAD lookup

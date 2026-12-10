# Talking to jim from an iPhone

An iPhone can't act as a Bluetooth or USB speaker or microphone for the UNO Q,
so the phone talks to jim over the network instead. There are two ways:

| | Jim Remote page | "Talk to Jim" Shortcut |
|---|---|---|
| Open with | https://iliketocode2.github.io/jim-remote/ | "Hey Siri, talk to Jim" |
| Speech to text | Safari's speech recognition, hold to talk | Siri dictation |
| Path to jim | MQTT `wss://test.mosquitto.org:8081` (same broker as jim's `ws://…:8080`) | HTTP `POST http://<jim>:8095/ask` ([ask_server.py](../unoq_app/python/ask_server.py)) |
| Works on | any network | same network as jim (or jim on the phone's hotspot) |
| jim's voice | one Piper neural voice made in the page (lessac) | Siri's voice |
| Setup | none | build once: [SHORTCUT.md](SHORTCUT.md) |

jim's brain is the same for both: a command from the page or the Shortcut goes
through the same queue, planner and skills as one typed into MQTT.

## Using the page

Open the page and tap **Start**. The first time, the phone downloads Jim's voice
once (about 95 MB), so use Wi-Fi and open it a few minutes early.

The page has five screens. Switch between them with the tab bar floating at the
bottom. Only one screen shows at a time, and the page remembers the last one
until you close the tab.

- Talk: Jim's latest reply in large text, a short history under it, the big
  green **Hold to talk to Jim** button, and a box to type a command instead.
- Build: the current build, from top to bottom:
  - the goal, a line with a small board icon that reads "Built around jim — the
    Arduino UNO Q running the language model", and a short summary (a "Build
    plan" picker appears when Jim has sent more than one; the newest is the
    current build), then a big **See it in AR** button;
  - a progress line ("5 of 8 ready") and the Parts list. Jim itself (the
    Arduino UNO Q) is always the first row, under "The brain". Then the parts to
    print, each with a small 3D picture at its exact size and a **Print** button
    (Preview in 3D, Share / Save, Download STL): the chassis plate, the motor
    mounts, jim's tray and the deck posts that hold it. Then the parts to get
    (motors, the motor driver, the battery, the USB-C power bank that runs jim,
    wheels, and bolts like "M3 × 30 bolts and nuts × 4") with how many. Tap the
    circle on a row to mark it "have"; the page remembers this per plan. Parts
    Jim says you have, and parts the camera was taught, start out ticked;
  - Measure before printing: the part sizes come from datasheets and
    drawings, not from your own parts. A row whose part hasn't been measured yet
    has a small gray Measure before printing chip. Tap it to see what to
    check with calipers (for a TT motor: the bolt hole spacing, the hole distance
    from the shaft, and so on). The chip above the list opens the whole list for
    the build. A printed part gets the chip of the part it holds, so jim's tray
    shows the UNO Q's list;
  - a part with no room on the robot (a plate that's too small, say) says "No
    room on the robot", why, and what would help: Jim's suggestion (for example
    a smaller motor driver), or a plate size that fits everything. In AR
    and the step pictures it stands beside the robot, see-through with a red
    dashed outline;
  - "Not used in this build" lists parts you have that this plan doesn't need,
    and "I don't recognize" lists names Jim couldn't match to a part;
  - the Steps: short numbered steps, each with a picture of the robot after
    that step (the new piece in orange). On a car, jim's steps come after the
    motors: pin the deck posts into the plate, pin jim's tray onto them, screw
    jim onto the tray with USB-C toward the back, then plug in the power bank.
    The wiring step lists the power connections first, and rows that go to jim
    carry a small board icon. Tap a picture to turn it in 3D, full screen.
    **Start building** shows one step at a time with Back and Next.

  When Jim sends the same plan again with changes, the tab redraws in place and
  marks the changes "New" or "New size". When a plan arrives while you're on
  another screen, the Build tab gets a red number and a small "New build plan ·
  View" message appears. The page doesn't switch screens by itself.
- Camera: the live camera picture, a button to turn the camera on or off, and
  what Jim last said about what it saw. Tap the picture (or ⤢) to fill the
  screen; the close (✕) button or Esc comes back.
- Stats: what Jim's language model is doing, from top to bottom:
  - the model card: name, size (1.7B), quantization, context, threads, prompt
    version, RAM used, and whether it's Ready, Warming up or Down;
  - five numbers: commands, how many were answered instantly (rules, intents,
    the plan cache) and how many by the language model, the median language
    model time, the writing speed in tokens a second, and refusals;
  - charts: how Jim decided, the time to plan each of the last 30 commands
    (reading the prompt vs writing the answer), prompt tokens (how many came from
    the cache), tokens written, and writing speed over time. Each chart has a
    one-line summary and a **Show as table** button;
  - recent activity: tap a command to see what the model actually wrote, the
    checks that changed it, the plan Jim ran, and where the time went;
  - the benchmark: prompt v5 (86% alone, 91% with checks, 99% for the whole
    app) and the five models from run 1, from `site/bench.json`.

  The page reads jim's `/log` records and its retained `/llm` summary. It keeps
  the last 100 records on this phone, so the screen isn't empty after a reload;
  **Clear saved activity** (tap twice) at the bottom empties it. Older records
  without the new fields still show, with fewer numbers. In demo mode the screen
  shows made-up numbers marked "Sample data".
- More: Jim's status in detail (connection, what it's doing, voice, camera),
  **Ask Jim for status**, **Stop Jim**, the voice switch, the camera key,
  "Pause the camera while I talk", the AR marker size and a link to print the
  marker, and "Show the debug log".

The pill at the top of every screen sums things up, for example "Jim online ·
idle" or "Jim online · thinking 7s". Tap it to open the details on More. While
Jim is busy, a red **Stop Jim** button appears next to it on every screen.

**See it in AR** opens the camera full screen and draws the robot on the printed
marker at real size. The overlay says "Marker found" or "Point at the marker",
lists the parts with their colors, and names a part when you tap it. Drag to
turn, pinch to zoom, double tap to reset. The close (✕) button or Esc ends AR. The 3D part
preview has its own **Full screen** button.

The first time you turn the camera on, the page opens More at the camera key.
Tap Save and the camera starts.

For a demo without the board, open the page with `?demo=car` or `?demo=arm` (add
`&debug=1` for the log). The composed designs are `?demo=line`, `?demo=turret`,
`?demo=arm2` (an arm with a gripper) and `?demo=water`, and `?demo=refuse` shows a refusal. It opens on Build with the sample plan, and the page
never connects to the broker.

On iPhone, Safari can't put a web page into true full screen, so "full screen"
here fills the browser window and hides the rest of the page. On a laptop or an
Android phone the page also asks the browser for real full screen. The see-through
"glass" look turns solid when the phone's Reduce Transparency setting is on, and
screen changes don't animate when Reduce Motion is on.

## The phone is jim's camera

jim has no camera of its own any more. When you ask "what am I holding?", jim
asks the page, and the page looks through the phone's back camera:

1. On the Camera screen, tap **Turn the camera on**. The first time, the
   More screen asks for the camera key (on jim:
   `cat ~/ArduinoApps/jim/data/cam_key.txt`); Save turns the camera on and
   Safari asks for the camera. The panel shows the video with a dashed
   square: the model only sees what's inside it. The status line under it says
   what's happening ("loading model 12/23 MB", "ready", ...). Change the key on
   the More screen (tapping the status line opens it too).
2. jim publishes an encrypted request on `ME193/q/will/eye/req` ("look",
   "teach", "forget", "list" or "cancel"). [site/eye.js](site/eye.js) runs
   MobileCLIP-S0's image encoder in Safari (transformers.js 4.3.2 from
   jsDelivr, WebAssembly, fp16, with fp32 as a fallback; never the q8 file,
   which is chance-level), compares the frame with the 26 part names and 11
   "not a part" phrases in [site/eye/labels_s0.json](site/eye/labels_s0.json)
   and with 297 web photos of those parts in
   [site/eye/web_s0.json](site/eye/web_s0.json) (see
   [vision/README.md](../vision/README.md#web-examples-trained-on-web-photos)),
   and answers on `ME193/q/will/eye/res`.
3. jim turns the answer into a sentence ("That is an ESP32 board.", "I'm not
   sure. It looks like ...", "I don't see a part ..."). All wording, error
   sentences included, is made on jim.

Parts you teach ("this is my HC-SR04") are saved as image embeddings in this
phone's browser (IndexedDB), not on jim. A different phone or browser starts
with no taught parts.

Encryption. The broker is public, so every request and answer is sealed
with AES-256-GCM. The key is HKDF-SHA256 of the camera key (salt `jim-eye`,
info `v1`); the message is a 12-byte random IV followed by the ciphertext and
tag, and the topic is the additional data. The phone ignores requests more
than 2 minutes old or seen before. The camera key stays in the browser
(localStorage) and never goes over MQTT. The board side is
[eye_crypto.py](../unoq_app/python/eye_crypto.py); a test vector made in
Node's WebCrypto and in Python's `cryptography` comes out byte for byte the
same.

Photos. A photo leaves the phone only when jim asks for one to look a
part up on the web (when it's unsure, or "look it up"): a JPEG of at most
512 px, re-encoded on a canvas so it carries no location data, sent encrypted.

The model download is 23 MB (fp16) plus the WebAssembly runtime, cached by
the browser after the first time. Open the page a few minutes before a demo.
While it loads, jim says "the phone's vision model is still loading". Embedding
one frame took about 0.3 s on a desktop's single WebAssembly thread; expect
0.6 to 1.2 s on a phone.

**Pause the camera while I talk.** iOS may not like the camera and speech
recognition running at once (unproven). If talking breaks, turn this on in
More (or open the page with `?pause=1`): the camera stops while
you hold the talk button and starts again when you let go.

Debug: `?debug=1` shows the live top-3 scores and milliseconds per frame
on the video, once a second.

Keep only one Jim Remote page started. Every started page with the
camera key hears jim's requests. A page with Camera off stays out of
teach/forget/list and answers a look only late, after 1.2 s, so the phone
that has Camera on wins. Still, two pages with Camera on would both answer,
and taught parts live in whichever browser did the teaching.

Before trying it on the iPhone, check the CDN import on a desktop: open
the page in Chrome with `?debug=1`, enter the key, tap Camera, and watch the
model load and the top-3 change as you hold things up. Then run
[tools/eye_cli.py](../tools/eye_cli.py) `look --key <cam key>` from a
laptop (a venv with paho-mqtt and cryptography) to check the whole encrypted
round trip without jim.

Safari may wipe the page's storage. If the page isn't visited for 7 days,
Safari can delete its data: the taught parts (IndexedDB), the camera key
(localStorage) and the cached model. Open the page within a week of a demo,
and expect to teach parts and type the key again after a long break.

To remake the label embeddings after changing [vision/parts.py](../vision/parts.py),
run [vision/make_phone_labels.mjs](../vision/make_phone_labels.mjs) (instructions
at its top). It refuses to write the file unless the 26 part rows match the
bench's `text_mobileclip_s0.npy` (cosine ≥ 0.999).

## Files in site/

| File | What |
|---|---|
| `index.html` | the page: hold to talk, MQTT, the status line, camera panel, build plan cards |
| `flow.js` | the conversation logic (which reply belongs to which command, what to say) and the speech queue; no DOM, tested in Node |
| `tts.js` | jim's voice: Piper (espeak-ng phonemizer + VITS model in onnxruntime-web, WebAssembly, one thread) |
| `sw.js` | service worker that keeps the voice files in the Cache API (cache-first for those URLs only) |
| `phrases.json` | the fixed sentences (Let me think., Done., ...), synthesized when the voice loads |
| `eye.js` | the camera, the vision model, taught parts, the encrypted eye/req and eye/res messages |
| `eye/labels_s0.json` | text embeddings of the part names and "not a part" phrases (S0, 512-d) |
| `eye/web_s0.json` | image embeddings of 297 web photos of the parts (S0 fp16, int8; optional: without it the page works by name) |
| `clips/` | Will's old voice clips; no longer used (see below) |
| `demo.js` | sample build plans (real `make_plan()` output): `?demo=car` / `?demo=arm` (templates), `?demo=line` / `turret` / `arm2` / `water` (composed, plan v2), `?demo=refuse` |
| `preview.js` | the per-part 3D preview (Preview in 3D button on a plan's printed part) |
| `build.js` | the Build tab's data: parts list and steps worked out from a plan, have/need ticks, plan updates |
| `buildtab.js` | the Build tab itself: parts, progress, steps, the Print sheet, Start building |
| `thumbs.js` | the Build tab's pictures: one shared 3D renderer, drawn when they scroll into view, cached |
| `stats.js` | the Stats tab's data: reads `/log` and `/llm`, totals, the 100-record store, demo sample data |
| `statstab.js` | the Stats tab itself: model card, numbers, charts, recent activity, the details sheet |
| `charts.js` | the Stats tab's small SVG charts, each with a summary and a table view |
| `bench.json` | benchmark numbers shown on the Stats tab (from the model comparison in the main README) |
| `screens.js` | the five screens and the tab bar, the Build tab's new-plan badge and the toast |
| `fullscreen.js` | full screen for the camera view, the AR view and the 3D preview (a CSS mode, plus the Fullscreen API where the browser has one) |

## Demo without the board, part preview, AR (Dec 7)

- `?demo=car`, `?demo=arm` (`?demo=1` = car): after Start the page shows a
  sample build plan with a "Demo plan" badge. The plans are real output of
  `unoq_app/python/build_plans.py` (see the top of `site/demo.js` for the exact
  calls). In demo mode the page never connects to the broker, so nothing is
  published (typed commands say "Not connected"; "Send log" is disabled).
- Preview on each printed part opens that one part in 3D (made by stl.js from
  the plan's params, the same shells as the STL). Drag to turn, pinch or scroll to
  zoom, double tap to reset. three.js loads on that tap, and closing the panel frees
  the WebGL context and the geometry.
- AR opens the camera at once, straight from the tap, without waiting for jim's
  voice and without the camera key (the key only lets jim's eye requests through). The
  screen stays on while AR is open (Wake Lock API, where Safari has it; a close +
  reopen while a request is pending never leaves an extra lock held). If camera
  permission was denied, AR says "Camera blocked — allow it in Settings › Safari ›
  Camera" instead of waiting for the camera forever.
- The vision model loads lazily: on jim's first look/teach, or when you tap
  Camera, and always after jim's voice has loaded or failed (both at once crashed
  the iPhone, Dec 6). The other way round too: Voice turned on while the model is
  downloading waits for it ("Voice will load after the camera model"). Never for
  AR: while AR is open no model load starts, and a look then gets "ar_open"
  ("busy" only means too many requests at once). A first look that has to start
  the model waits up to 3.5 s for it (fast from the cache), else jim hears "still
  loading". After a failed model download, a look tries it again (at most once a
  minute) instead of failing until Camera off/on.
- A failed MQTT library load no longer stops jim's voice from loading.
- `marker.html` stores the marker size for the AR view only when `?mm=` is given;
  without it, it draws the size the AR view already uses.
- `node tests/test_phone_page.mjs` covers these (demo plan shape vs stl.js and
  assembly.js, marker size, wake lock, preview math, the lazy model, voice and
  model never loading together, the model retry, "ar_open", index.html's inline
  scripts parse).

## The Build tab reads plan v2 (G5, Dec 9)

A composed design (plan v2, `route: "compose"`) lists its modules, pins, power rails,
checks and runtime, so the Build tab reads them instead of guessing from text.
Template plans and every older plan render exactly as before
(`tests/fixtures/buildtab_v1_render.json` holds the pre-G5 rendering of 148 plans,
and `test_phone_page.mjs` compares them).

- Design card: "Line-following car (a known build)" or "Custom design", jim's
  one-line explanation, what it can do in plain words ("drives on wheels",
  "follows a line"), what jim changed on its own ("I changed: added a PCA9685 ...")
  and what it assumes.
- Run it: "This is my robot" sends `/robot use`, one button per behavior in
  `plan.runtime` sends `/robot run <behavior>`, and a big Stop sends `/stop`. They go
  through the same path as a typed command. jim keeps only its newest design, so an
  older plan picked in the list can't be activated (Stop still works).
- Parts by module: jim first, then each module with its own chips ("need 2",
  "beside the robot", "Fit: unplaced", "Measure before printing"). Printed parts the
  3D engine can't make yet say "planned" and have no Print button.
- Power: one bar per rail (peak current against its limit), jim's rail first,
  the source, the voltage, the runtime and any warning in words.
- Pins on jim: pin, PCA9685 channel or I2C line, then the module's signal; a 5 V
  echo through a divider says so.
- Checks: the ones to look at first, with their numbers; the passes fold away.
- Steps: one group per module in assembly order (plate, drive, actuators,
  sensors, boards, jim, power), each picture highlighting that module's pieces.
- Refusal card: the reason, the rule (`rule: flight`), the numbers and the
  closest build. "Build the closest robot" sends `help me build <closest>`, a phrase
  jim's rules already turn into a build plan (planner.py `_BUILD`). When the closest
  is "the same robot with ...", the card lists what would help and has no button. When "with
  only my parts" was the problem, "Design it with parts to buy" asks again without
  those words.
- Unclear card: three example builds; a tap asks jim for one.
- Upper deck: the plate's STL, preview and Print sheet use the deck the phone's
  packer placed (the one AR draws). If that differs from the plan's own numbers, the
  row says "deck resized to fit your layout".
- AR and pictures: planned printed parts are see-through boxes with a dashed
  orange outline, labeled "planned"; parts that sit beside the robot by design say
  so; an arm's or a pan-tilt head's swing shows in AR as a faint dashed blue box.
- Demo mode disables every button that would talk to jim and says why.
- Tests: `node tests/test_phone_page.mjs` (the cards, the MQTT payloads through
  flow.js, demo modes, the upper deck), `node tests/test_build_v2_props.mjs` (all 300
  fixture plans), `node tests/test_viewer_models.mjs` (ghosting, keep-outs).

## Why the page needs the encrypted broker port

Safari only allows the microphone on HTTPS pages, and an HTTPS page can only
open encrypted websockets (`wss://`). test.mosquitto.org serves the same
broker on 8080 (`ws://`, which jim uses, as the assignment says) and 8081
(`wss://`, which the page uses), so they see the same topics.

## jim's voice

Everything jim says comes out in one voice: Piper's `en_US-lessac-medium`,
synthesized in the page by [site/tts.js](site/tts.js). No recorded clips and
no iPhone speech synthesis (an earlier version mixed both, and it sounded like
two people).

- How: the espeak-ng phonemizer (`@diffusionstudio/piper-wasm` 1.0.0,
  loaded through `@mintplex-labs/piper-tts-web` 1.0.5's module) turns a
  sentence into phoneme ids; the VITS model runs in onnxruntime-web 1.27.0 on
  one WebAssembly thread (GitHub Pages can't turn on cross-origin isolation,
  so no threads). The phonemizer module is made once and its `main()` called
  per sentence.
- Download: about 95 MB the first time (voice 63 MB from Hugging Face,
  phonemizer data 18 MB, ORT WebAssembly 13.5 MB), with "loading jim's voice
  NN/95 MB" under the status line. [site/sw.js](site/sw.js) keeps exactly
  those files in the Cache API, so the next visit loads the voice from the
  phone (2 s on a desktop). Open the page a few minutes before a demo.
- Speed (desktop Chrome, one thread): a short sentence takes 0.2-0.6 s,
  a 5 s sentence about 1.4 s (0.3x real time, phonemizer included). Replies
  are cut into sentences, and sentence 2 is made while sentence 1 plays.
  Recent sentences are kept in memory; the fixed ones (`phrases.json`) are made
  when the voice loads, so "Let me think." plays the instant you let go.
- `?voice=low` uses `en_US-lessac-low` (16 kHz). It's the same download size
  and only a little faster here; try it if the phone lags.
- If the voice can't load, a warning says so and replies are text only.
  More › Jim's voice turns speech off (and skips the download).

Will's Chatterbox clips (`clips/`, made by [render_phrases.py](render_phrases.py))
are still on disk but the page doesn't use them.

## The conversation flow

jim's LLM commands take 15-25 s, so the page keeps you posted, and never gets
stuck waiting:

- You let go of the talk button: "Let me think." straight away, and the
  status line shows `Sending…`, then `jim is thinking… 7s`. At 12 s: "Still
  working on it."
- Every command ends out loud exactly once: jim's reply, or "Done." if jim
  logged the command as OK without a reply (an LED-only plan), or "That didn't
  work." After 45 s with nothing: "Jim is taking too long, so I stopped
  waiting." (a late reply is then shown, faded, but not spoken).
- A new command while one is pending replaces it: the page sends `/stop`,
  then the new command, and says "Okay.". Replies to the old command that still
  arrive are shown faded ("for an earlier command, not spoken"). How the page
  tells them apart: jim runs commands one at a time and ends each with a
  `/log` record naming the command, so a reply belongs to the oldest of our
  commands with no record yet; jim's answer to `/stop` ("Stopped. ...
  dropped N queued command(s).") says how many of them will never get a record.
- Barge-in: pressing the talk button silences jim at once, and nothing
  plays while you hold it.
- The mic can't jam: a speech-recognition session that doesn't end within
  1 s of letting go is thrown away, so the next press always gets a fresh one;
  a press is let go for you after 30 s, or when the page is hidden; lifting
  your finger anywhere ends the press. The button always goes back to "Hold to
  talk".
- `/status` says "Here's my status." (the details are on screen); the `/stop`
  button says "Stopped." when jim confirms, or "Jim didn't confirm the stop."
- Build plans jim publishes on `ME193/q/will/plan` are shown as a card
  (parts, wiring, steps, code, links to the STL files in `site/cad/`).

The logic lives in [site/flow.js](site/flow.js); `node remote/test_flow.mjs`
runs its tests (18, fake clock, no browser).

## Publishing

The page lives in its own public repo, `iliketocode2/jim-remote` (GitHub
Pages from `main`), so nothing else from this project is public. To update it:

```bash
cp -r "Public stuff/projects/Project - Final/remote/site/." "C:/Users/goldm/GitHub Projects/jim-remote/"
cd "C:/Users/goldm/GitHub Projects/jim-remote" && git add -A && git commit -m "..." && git push
```

## Tested so far

- Voice and flow rework (Dec 6), desktop only: headless Chrome ran the
  real page against a stand-in jim on a random topic of the public broker.
  The voice loaded in 15 s on the first visit and 2 s from the service worker
  cache on the second, with no console errors. Checked: "Let me think." then
  the reply; "Done." for a reply-less OK; superseding (old reply shown, not
  spoken; new reply spoken); `/status`; the 45 s timeout note; a plan card; and
  the voice failing to load (warning, text replies, no other voice). With a
  fake recogniser: barge-in silences jim at once, a session that never ends
  is dropped 1 s after letting go and the next press works, two quick presses
  don't mix their words, and a 30 s press lets itself go. First sentence of a
  reply started 0.35-0.8 s after it arrived. Not yet on an iPhone.
- Page ↔ broker ↔ a stand-in for jim (desktop Chromium): commands go out,
  replies, the per-command summary and `/status` come back, and the clips play
  in the right order. This includes the case where the speech engine never
  says it finished, which happens on iOS and used to silence the page.
- Barge-in (desktop, fake recogniser and fake audio with realistic timing):
  pressing talk cancels the phone voice and pauses the clip in the same
  instant, the mic opens 200 ms later, nothing plays while the button is
  held, and replies that arrive meanwhile play after release. `/stop` plays
  only the "Stopped." clip.
- iPhone round 2 found two problems: the mic sometimes never started, and some
  replies weren't spoken. Fixes, tested on desktop with iOS-like fakes:
  - Speech recognition runs in short sessions that restart while the button
    is held, and words carry over between them.
  - A mic that hasn't confirmed it started after 1.5 s is abandoned and
    retried. The first version of this fix waited forever for the dead mic
    to report that it had ended; the test caught that.
  - Clips play through Web Audio, which is resumed on every tap. A clip that
    still can't play within 600 ms is said with the phone voice, so no reply
    is skipped.
  - `navigator.audioSession` is set back to "playback" after each recording,
    so sound comes out of the loudspeaker instead of the earpiece.
  - `?debug=1` shows an event log on the page.
- `/ask`: offline tests over real HTTP (tests/test_offline.py), and against
  the real jim: "I am done" in 26 s.
- Not yet: the microphone on a real iPhone, and both paths against the
  real jim (it was offline while these were built).
- Phone camera (eye.js), in Node only: the encryption matches eye_crypto.py
  byte for byte, tampered or wrong-topic messages are rejected, and
  identify() behaves as specified on made-up embeddings. The S0 model with
  labels_s0.json gets 71% top-1 on the 73 web photos with the page's
  centre-square crop, fp16 and fp32 alike, and the "not a part" phrases
  didn't turn any of them into "I don't see a part". With the web examples
  (web_s0.json) it's 77% top-1 and 95% top-3; the page decodes that file the
  same way in Chromium (checked) as in Node. Not yet on an
  iPhone: camera permission, model download and speed in Safari, and the
  camera together with speech recognition.

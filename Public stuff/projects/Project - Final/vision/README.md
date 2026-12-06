# Part recognition: "Hey jim, what am I holding?"

jim recognises the part you hold up to **the iPhone's camera**. The phone runs
**MobileCLIP-S0** (fp16, fp32 as a fallback) in Safari through
[transformers.js](https://huggingface.co/docs/transformers.js), and the board
asks it for an answer over MQTT. When the phone isn't sure, the board can send
the photo to **Gemini with Google Search** to get a specific name.

The first version used a USB webcam on the board with MobileCLIP-S2. Its
benchmark is kept below as history, because it is how the models were chosen.

> [!NOTE]
> The phone side has not been tested on a real iPhone yet. Everything marked
> "untested" below still needs that test.

## How it works now

```
 iPhone, Jim Remote page (Safari)                       UNO Q "jim"
 ────────────────────────────────                       ──────────────────────────────
 rear camera ─► centre square ─► 256x256 canvas          "what am I holding?"
                  │                                         │
                  ▼                                         ▼
       MobileCLIP-S0 vision, fp16, WASM          phone_vision.py: {"op":"look", ...}
       (transformers.js 4.3.2, 22.9 MB)            sealed with AES-GCM
                  │                                         │
       compare with  ─ taught examples (IndexedDB)          │
                     ─ text embeddings of 26 parts     ME193/q/will/eye/req
                       + "not a part" labels  ◄──── test.mosquitto.org ◄──┘
                     ─ 297 web photos of the 26 parts
                  │
       {"sure", "label", "guesses", "how", [jpeg]} ──► ME193/q/will/eye/res ──► board
                                                                               │
                                                     not sure + photo + key?   ▼
                                                     web_lookup.py ─► Gemini 2.5 Flash-Lite
                                                                      + Google Search
```

- **The phone does the vision.** The page takes the centre square of the rear
  camera's video, draws it onto a 256x256 canvas (the model's input size, so the
  processor doesn't resize again), and embeds it with the MobileCLIP-S0 vision
  model. The square is drawn on screen so you know where to hold the part.
- **By name, with no training.** The text embeddings of the 26 parts in
  [parts.py](parts.py) were computed once with the S0 text model and ship with
  the page as `remote/site/eye/labels_s0.json` (made by
  [make_phone_labels.mjs](make_phone_labels.mjs), which checks every row against
  `bench/results/text_mobileclip_s0.npy`). A few "not a part" labels (an empty
  hand, a face, a table, a phone, ...) let the phone say "I don't see a part"
  instead of naming the closest part.
- **By name, sharpened with web photos.** The page also ships 297 web photos of
  the 26 parts, as image embeddings only (`remote/site/eye/web_s0.json`, 199 KB).
  Each part's score by name gets a bonus: half the mean similarity of its 3
  closest web photos. It's "training on the internet" without retraining the
  model, so the phone needs no new download. See
  [Web examples](#web-examples-trained-on-web-photos) for how they were picked
  and measured.
- **By example.** "This is my HC-SR04 sensor" makes the phone store the
  embeddings of 3 frames (about 300 ms apart) under that name, in the page's
  IndexedDB. A look compares against those first: a nearest-neighbour search
  by cosine similarity. "Forget the HC-SR04" deletes them. The taught examples
  live on that phone, in that browser.
- **The board only asks.** `phone_vision.py` publishes a request on
  `ME193/q/will/eye/req` and waits (4 s, 8 s if it asked for a photo) for the
  answer on `ME193/q/will/eye/res`. Every error sentence ("the phone camera is
  off", "the vision model is still loading") is built on the board.
- **Both topics are encrypted.** The broker is public, so anyone subscribed to
  `#` would see the messages. Each message is a random 12-byte IV followed by
  AES-GCM-256 ciphertext. The key comes from the camera key in
  `data/cam_key.txt` on the board (HKDF-SHA256), which you type into the phone
  once. The topic is bound in as associated data, the phone drops requests older
  than 120 s or with an id it has seen, and the board ignores answers it didn't
  ask for. Both topics are on the planner's forbidden list, so a command can't
  publish to them.
- **Web lookup when unsure.** If the phone isn't sure, it attaches a JPEG
  (about 512 px, quality 0.6, re-encoded from the canvas, so no EXIF or
  location). The board sends that to Gemini through
  [web_lookup.py](../unoq_app/python/web_lookup.py) and adds the answer to its
  question: "I'm not sure. It looks like an IMU board or an ESP32 board. A web
  search says it's an MPU-6050 breakout. What is it? ...". "Look it up" asks
  for a lookup directly. The main [README](../README.md#web-lookup-gemini) has
  the key setup and privacy note.

### When the phone answers and when it asks

Thresholds in `remote/site/eye.js`:

| Constant | Value | Meaning |
|---|---|---|
| `MEMORY_SURE` | 0.85 | a taught example this similar: sure |
| `MEMORY_MAYBE` | 0.75 | a taught example this similar: offered as the first guess |
| `SURE_MARGIN` | 0.025 | best part minus second-best part, by name |
| `FLOOR` | 0.20 | below this, no part is in view |
| `WEB_WEIGHT`, `WEB_K` | 0.5, 3 | web bonus: 0.5 x mean similarity of the 3 closest web photos of that part |
| `WEB_SURE_MARGIN` | 0.04 | the margin used instead of `SURE_MARGIN` when the web photos are loaded |

"No part in view" (`FLOOR` and the "not a part" labels) is decided by the names
alone, so the web photos can't make jim see a part in an empty frame. If
`web_s0.json` doesn't load or doesn't match the labels, the page logs it and
works by name only, as before.

The margin was re-checked for S0 on the board benchmark's saved scores
(similarities are stored to 3 decimals, so the margins are approximate):

| S0 fp32: answer only if margin is at least | Answers | Correct when answering |
|---|---|---|
| 0 (always answer) | 100% | 75% |
| 0.02 | 56% | 93% |
| **0.025 (used)** | **52%** | **95%** |
| 0.03 | 47% | 97% |

S0 has to ask about half the time on these photos, more often than S2 did. In
10 of S0's 18 errors the right part was the second guess, which is why the
question offers two guesses. The memory thresholds (0.85 / 0.75) were set for
S2 and haven't been checked with S0 on real phone frames (untested).

### Why S0 on the phone

- **Download size.** The page downloads the model once and Safari caches it.
  S0's fp16 vision model is 22.9 MB (fp32: 45.5 MB). S2's is 72 MB in fp16 and
  143 MB in fp32, which is slow on a phone and risks Safari killing the tab.
- **Accuracy.** S0 is 11 points behind S2 on the board benchmark (75% vs 86%
  top-1, same 92% top-3). Taught examples close most of that gap for the parts
  we actually use, and the web lookup covers the rest.
- **Same numbers in the browser library.** A laptop run of transformers.js
  (Node.js, CPU, the same 73 photos, same text embeddings) gave S0 fp32 71%
  top-1 / 92% top-3, at a median 25 ms per image. The 4-point difference from
  the board's 75% is probably the image resize; the ranking of models didn't
  change. The script was a throwaway experiment and isn't in the repo.

### Why not int8 (or Roboflow)

- **int8 is broken for MobileCLIP.** transformers.js loads the 8-bit
  (`_quantized`) file by default on WASM, because it's the smallest (11.8 MB for
  S0). It scores at chance: 4% top-1 on the board with ONNX Runtime, and 4.1%
  in the laptop transformers.js run. So `eye.js` sets `dtype: "fp16"`
  explicitly, as a constant. S0 fp16 (22.9 MB) gave the same top-3, in the same
  order, as fp32 on all 73 photos. If fp16 fails or gives garbage on a phone,
  the page switches to fp32 (45.5 MB) once. fp16 on iPhone Safari's WASM
  backend is untested.
- **Roboflow was considered and not used.** Its browser library (inferencejs)
  runs object detectors (YOLO-style, RF-DETR), not CLIP-style models, so it
  can't name parts it was never trained on. A detector needs 30-50 labelled
  boxes per class, training on the free tier can take up to 24 hours, and the
  browser key can't be revoked. That doesn't fit "show it a part 3 times and
  it knows it", or a 2-day deadline.

## Web examples (trained on web photos)

Before you teach jim your own parts, it already knows each of the 26 parts from
web photos as well as by name.

**What it is.** The phone runs the same model; nothing is retrained. 297 web
photos of the parts were run through the same S0 vision model (fp16, the
phone's preprocessing) and their embeddings ship with the page in
`remote/site/eye/web_s0.json`: 199 KB, int8, each row scaled to fill -127..127
and re-normalised on the phone (cosine with the float version is at least
0.999). For each look, every part gets `score by name + 0.5 x (mean similarity
of its 3 closest web photos)`. Your own taught photos are still checked first
and still win.

**Where the photos came from.** `bench/fetch_web_train.py` searched Openverse
(openly licensed, mostly Flickr) and Wikimedia Commons with 2-8 phrases per
part, 30-60 results each. Search results are noisy (the "DC motor" search
returned trucks and trees, and "motor driver" returned driving licences), so I
looked at a contact sheet of every part and kept only the photos that clearly
show the part: 297 of 1,045, 8-17 per part. 6 more were dropped because they
were near-copies of test photos (cosine >= 0.93), so the test below stays fair.
Only the embeddings are committed; the photos and their manifest (source page,
creator and licence of each) stay local, like the test set.

**How the numbers were picked.** On the 297 web photos, leave-one-out
(excluding each photo's own near-copies), I compared four ways to score: the
mean photo per part, the single closest photo, the mean of the 3 closest, and
Tip-Adapter's kernel. Weights from 0.02 to 3 were tried. "Mean of the 3
closest" at weight 0.5 was best on top-3 (99.3%) and close to best on top-1
(84.5%, from 69.2% by name). It also depends less on any one photo than "the
single closest" does. The margin for "sure" was then picked on the same photos:

| Leave-one-out, 297 web photos | sure | sure and right | sure and wrong |
|---|---|---|---|
| by name, margin 0.025 (before) | 41% | 107 | 14 |
| + web photos, margin 0.025 | 72% | 197 | 17 |
| **+ web photos, margin 0.04 (used)** | **63%** | **176** | **10** |
| + web photos, margin 0.06 | 50% | 143 | 6 |

**The check.** Then, once, on the 73 test photos (`bench/web_samples`, not used
for any choice above), with the page's own `identify()` reading the int8 file:

| 73 held-out test photos | top-1 | top-3 | sure and right | sure and wrong |
|---|---|---|---|---|
| by name only (before) | 71.2% | 91.8% | 35 | 2 |
| **+ web photos** | **76.7%** | **94.5%** | **37** | **1** |

The gain on the test set (+5.5 points) is smaller than on the web photos
themselves, and 73 photos is a small test: each photo is 1.4 points. The
remaining errors are mostly look-alikes: LEGO motor vs LEGO hub (all 4 test
photos of old LEGO motors), USB-C vs USB cable, jumper wires vs breadboard.
`make_web_examples.mjs` re-runs this check every time it writes the file and
refuses if top-1 or top-3 gets worse.

**Limits.** These are web photos: product shots and hobby photos, mostly well
lit, with the part filling the frame. The phone sees a part in your hand, at an
angle, in your room. That gap is the same one the "by name" scores already have,
but the gain on real phone frames is unmeasured. Teaching your own demo parts
("this is a ...") is still the most reliable way, and it overrides all of this.

**Rebuilding** (after changing parts.py or the photos):

```
python vision/bench/fetch_web_train.py --sheet      # photos + contact sheets
# look at web_train/sheet_*.jpg, list bad photos in web_train/rejected.txt
node vision/make_web_examples.mjs                    # from a folder with transformers.js 4.3.2
node tests/test_eye_web.mjs
```

## History: the board webcam benchmark (measured on jim)

Before the phone, jim used a USB webcam and ran the model on the board.
`unoq_app/python/vision.py` still contains that code, but `main.py` no longer
imports it. It is the fallback plan if the phone camera can't be made to work.

[bench/vision_bench.py](bench/vision_bench.py), run in the app's own Docker
image with Qwen3-1.7B loaded. The test set is 73 Wikimedia Commons photos of
24 kinds of parts, scored against 26 labels (DC motor and LEGO Technic piece
are distractors). Labels were checked by eye on a contact sheet and wrong
images deleted. Text embeddings are computed once and not counted, because
jim never needs the text model at run time.

| Model | Precision | Top-1 | Top-3 | Time per image | Added memory | File |
|---|---|---|---|---|---|---|
| MobileCLIP-S0 | fp32 | 75% | 92% | 0.45 s | 115 MB | 43 MB |
| **MobileCLIP-S2** | **fp32** | **86%** | **92%** | **1.3 s** | **231 MB** | 136 MB |
| CLIP ViT-B/32 | fp32 | 56% | 85% | 0.54 s | 589 MB | 335 MB |
| CLIP ViT-B/32 | int8 | 59% | 85% | 0.29 s | 201 MB | 85 MB |
| MobileCLIP-S0 | int8 | 4% | 14% | 1.45 s | 86 MB | 11 MB |
| MobileCLIP-S2 | int8 | 0% | 7% | 3.98 s | 120 MB | 35 MB |

- **MobileCLIP beats the original CLIP by 30 points** at a similar speed.
  It was designed for phones, and the A53 is phone-class.
- **The int8 MobileCLIP exports are broken:** chance-level accuracy, and
  3x slower than fp32. The A53 lacks the dot-product instructions that
  make int8 fast, and MobileCLIP's re-parameterised convolutions apparently
  don't survive this quantisation. CLIP's int8 export is fine. Lesson: a
  smaller file is not automatically a better model, so measure.
- **S2 over S0 (on the board):** +11 points top-1 for 0.85 s more per look,
  which is small next to the LLM's ~15 s per command. On the phone the
  download size decided it the other way.

The margin table for S2 on the board:

| Answer only if margin is at least | Answers | Correct when answering |
|---|---|---|
| 0 (always answer) | 100% | 86% |
| 0.01 | 81% | 88% |
| **0.02 (used on the board)** | **62%** | **96%** |
| 0.03 | 52% | 97% |

In 7 of S2's 10 errors the right answer was the second guess.

## The bug worth telling

The first run scored **4-15%** top-1. Every label's text embedding was 0.99
similar to every other ("dog" vs "cat": 1.00). The cause: the token sequences
were padded with the end-of-text token, and these exports pick the sentence
embedding at the position of the largest token id, which *is* the end-of-text
token. Padding with it moved that position into the padding. Padding with 0
fixed it ("dog" vs "cat" 0.92, "dog" vs "circuit board" 0.65). The phone labels
are made the same way, and `make_phone_labels.mjs` fails if they drift from
the benchmark's embeddings.

## Caveats

- Commons photos are not phone camera frames: different lighting, backgrounds
  and framing. The S0 thresholds must be re-checked on our own photos.
- Some Commons "errors" are fair (a Raspberry Pi Pico labelled Raspberry
  Pi, an Arduino with a stepper motor on it).
- CLIP sees the whole square, so hold one part, centred, on a plain background.
- iOS Safari may not let the camera and the microphone run together. The page
  can pause the camera while hold-to-talk listens (off by default; `?pause=1`
  turns it on). Untested on a real iPhone.

## Files

| File | What |
|---|---|
| [parts.py](parts.py) | parts known by name, with phrases and templates, and the "not a part" labels |
| [make_phone_labels.mjs](make_phone_labels.mjs) | writes `remote/site/eye/labels_s0.json` (S0 text embeddings for the phone) |
| [bench/fetch_web_train.py](bench/fetch_web_train.py) | downloads web photos of the parts (Openverse + Commons) for the web examples; not committed, manifest has sources and licences |
| `bench/web_train/rejected.txt` | photos checked by eye and left out (local, with the photos) |
| [make_web_examples.mjs](make_web_examples.mjs) | writes `remote/site/eye/web_s0.json`; refuses if the test score gets worse |
| [../tests/test_eye_web.mjs](../tests/test_eye_web.mjs) | checks for the web examples file and how `identify()` uses it (`node tests/test_eye_web.mjs`) |
| [../remote/site/eye.js](../remote/site/eye.js) | the phone side: camera, model, taught examples, encrypted requests |
| [../unoq_app/python/phone_vision.py](../unoq_app/python/phone_vision.py) | the board side: look / remember / forget requests to the phone |
| [../unoq_app/python/eye_crypto.py](../unoq_app/python/eye_crypto.py) | key derivation and AES-GCM for the eye topics |
| [../unoq_app/python/web_lookup.py](../unoq_app/python/web_lookup.py) | Gemini (+ Google Search) lookup, with a Claude fallback |
| [pack_text_embeddings.py](pack_text_embeddings.py) | ships the S2 text embeddings to `unoq_app/python/assets/` (board webcam version) |
| [bench/fetch_web_samples.py](bench/fetch_web_samples.py) | downloads the Commons test set (not committed; manifest has sources and licences) |
| [bench/vision_bench.py](bench/vision_bench.py) | the benchmark above |
| [bench/check_app_vision.py](bench/check_app_vision.py) | runs the old `vision.py` on photos inside the container |
| [../unoq_app/python/vision.py](../unoq_app/python/vision.py) | the old board webcam version (not imported; fallback plan) |

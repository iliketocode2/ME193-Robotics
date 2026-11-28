# Part recognition: "Hey jim, what am I holding?"

jim recognises parts held up to a USB webcam with **MobileCLIP-S2**, running
on the UNO Q's CPU through ONNX Runtime, inside the app's container. It knows
parts two ways:

- **By name, with no training.** CLIP-style models map images and text into
  the same space. jim compares the camera frame with the text embeddings of
  every part in [parts.py](parts.py) ("a hobby servo motor", "a LEGO
  Education SPIKE motor", ...). Adding a part = adding a line.
- **By example.** "This is my HC-SR04 sensor" stores the image embeddings of
  a few frames under that name, in `/app/data/part_memory.npz` on the board,
  which redeploys never touch. jim compares against those first. Every
  taught frame is also saved as a JPEG, so teaching jim builds our own
  labelled dataset.

When jim isn't sure, it asks: "I'm not sure. It looks like an IMU board or an
ESP32 board. What is it? Say "this is a ..." and I'll remember it."

## Model comparison (measured on jim)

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
- **S2 over S0:** +11 points top-1 for 0.85 s more per look, which is small
  next to the LLM's ~15 s per command.

### When to ask instead of guess

The margin (best minus second-best similarity) is a good confidence signal
for S2:

| Answer only if margin is at least | Answers | Correct when answering |
|---|---|---|
| 0 (always answer) | 100% | 86% |
| 0.01 | 81% | 88% |
| **0.02 (used)** | **62%** | **96%** |
| 0.03 | 52% | 97% |

Below 0.02 jim asks, offering its top two guesses. In 7 of the 10 errors the
right answer was the second guess.

## The bug worth telling

The first run scored **4-15%** top-1. Every label's text embedding was 0.99
similar to every other ("dog" vs "cat": 1.00). The cause: the token sequences
were padded with the end-of-text token, and these exports pick the sentence
embedding at the position of the largest token id, which *is* the end-of-text
token. Padding with it moved that position into the padding. Padding with 0
fixed it ("dog" vs "cat" 0.92, "dog" vs "circuit board" 0.65).

## Caveats

- Commons photos are not our webcam: different lighting, backgrounds and
  framing. The 0.02 threshold and the memory thresholds (0.85 sure, 0.75
  maybe) must be re-checked on our own photos.
- Some Commons "errors" are fair (a Raspberry Pi Pico labelled Raspberry
  Pi, an Arduino with a stepper motor on it).
- CLIP sees the whole frame, so hold one part, centred, on a plain background.

## Files

| File | What |
|---|---|
| [parts.py](parts.py) | parts known by name, with phrases and templates |
| [pack_text_embeddings.py](pack_text_embeddings.py) | ships the text embeddings to `unoq_app/python/assets/` |
| [bench/fetch_web_samples.py](bench/fetch_web_samples.py) | downloads the Commons test set (not committed; manifest has sources and licences) |
| [bench/vision_bench.py](bench/vision_bench.py) | the benchmark above |
| [bench/check_app_vision.py](bench/check_app_vision.py) | runs the app's own `vision.py` on photos inside the container |
| [../unoq_app/python/vision.py](../unoq_app/python/vision.py) | camera, model, memory, identify / remember / forget |

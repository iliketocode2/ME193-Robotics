# Voice-over script: "How a transformer works (inside Jim)"

Video: `transformer_explained.mp4` (3:20, 1920x1080, 30 fps, silent audio track).
Source: `src/transformer_explained.html` (open it in Chrome to preview; it loops).

Read at a calm pace, about 140 words a minute. Each block fits its time slot with a little room to breathe. The on-screen captions say the key idea of each scene, so the voice can add detail instead of repeating them. If you run long in a scene, drop the sentence in [brackets].

## How to record and mix

1. Put the video on a laptop and wear headphones (or keep the volume low) so the phone doesn't record the laptop.
2. Start the phone's voice recorder, then press play on the video. Say "three, two, one" during the first seconds of the title, and start the script when the title appears at 0:00. Read along with the timer.
3. Stop at 3:20. Save as `voiceover.m4a` (iPhone Voice Memos: Share > Save to Files).
4. Trim any lead-in so your first word lines up with 0:01, or use the offset option below.
5. The coordinator mixes it in with this command (run from the `writeup/media/video` folder):

```
ffmpeg -i transformer_explained.mp4 -i voiceover.m4a -map 0:v:0 -map 1:a:0 -c:v copy -c:a aac -b:a 128k -af "apad" -shortest -movflags +faststart transformer_explained_vo.mp4
```

- `-c:v copy` keeps the picture as is, so the mix takes seconds.
- `-af "apad" -shortest` pads a short recording with silence so the video keeps its full length.
- If your voice starts late, cut the extra lead-in by adding `-ss 1.5` (seconds to skip) before `-i voiceover.m4a`. If it starts early, delay it with `-itsoffset 1.0` before `-i voiceover.m4a`.
- For more even volume, use `-af "loudnorm=I=-16:TP=-1.5,apad"` in place of `-af "apad"`.

The result stays well under Notion's 20 MiB limit (the video is about the same size; the voice adds about 3 MB at 128 kbps).

## Timed script

| # | Time | On screen | What to say |
|---|---|---|---|
| 0 | 0:00–0:06 | Title, a board with four glowing cores | "This is how a transformer works, inside Jim, our robot on an Arduino UNO Q." |
| 1 | 0:06–0:21 | Command card, blue model card (Qwen3-1.7B, llama.cpp, Q4_K_M, context 3072), JSON plan, LED matrix smile | "Jim's brain is a language model called Qwen3-1.7B. It runs right on the board, on four small Cortex-A53 cores with 4 gigabytes of memory. Its job is simple: text in, plan out. When I typed 'show me something happy on the matrix please,' it wrote this JSON plan, show_icon smile, and the matrix smiled." |
| 2 | 0:21–0:40 | The instructor's command split into token chips; "illustrative split" tag; stat cards 151,936 / ≈1,327 / +17 to 40 | "First, the model can't read letters. It cuts the text into tokens: whole words, pieces of words, and punctuation. A rare word like MQTT might split into smaller pieces. This split is only an illustration. Qwen3 knows 151,936 different tokens. Jim's instructions and examples are about 1,327 tokens, and each command adds about 17 to 40 more." |
| 3 | 0:40–0:55 | Four tokens turn into colored strips, "2,048 numbers"; 2-D sketch of similar words | "Next, each token becomes a list of numbers, called an embedding. In Qwen3-1.7B, every list is 2,048 numbers long. The model learned these numbers in training, so words with similar meanings end up with similar lists." |
| 4 | 0:55–1:20 | Arcs from the plan token back to "topic", "f", "red"; Query/Key/Value card; then a heat map with the future masked; four small head maps; "16 heads, 8 key/value heads" | "Now attention, the heart of a transformer. Each token makes a query, what am I looking for, and a key, what do I contain. Matching queries against keys tells the model where to look, and the values carry the information over. When Jim writes the topic in its plan, attention points back at 'fred' in my command. A token can only look back, never ahead; that's the causal mask. Qwen3 does this with 16 heads at once in every layer, and those 16 heads share 8 sets of keys and values to save memory." |
| 5 | 1:20–1:37 | A tower of 28 layers; inside one layer: attention, then feed-forward (2,048 → 6,144 → 2,048), with green residual paths | "That was one layer. Qwen3-1.7B stacks 28 of them. Each layer runs attention, then a small feed-forward network that refines each token on its own. The residual path adds the input back in, so nothing already learned gets lost. [Most of the model's 1.7 billion numbers live in these layers.]" |
| 6 | 1:37–1:56 | Probability bars (smile 78%, illustrative); a loop: run 28 layers, score every token, pick one; then the whole plan appearing at 1.9 tokens per second | "At the top of the stack, the model gives a score to every one of those 151,936 tokens. Here, 'smile' wins. Jim adds it to the plan and runs all 28 layers again for the next token. That's all it ever does: predict the next token, over and over. On Jim's cores that's about 1.9 tokens a second, so a 40-token plan takes about 20 seconds." |
| 7 | 1:56–2:19 | 112 KiB per token formula; a grid of 1,330 squares (blue while reading, then grey cached and a few orange new ones); timeline: 278 s cold vs about 7 to 17 s warm | "Reading is the slow part. While reading, every layer saves each token's keys and values, about 112 kilobytes per token. That's the KV cache. The first time, Jim read all 1,326 prompt tokens in 278 seconds, almost five minutes. But Jim's instructions never change, so the next command reuses about 1,315 cached tokens and reads only the new ones, at about 2.4 tokens a second. That's seconds instead of minutes." |
| 8 | 2:19–2:40 | A block of 16-bit weights becomes 4-bit steps with a shared scale; memory bars (≈3.4 GB, 1,056 MB, 1,547 MB vs 4 GB); Q4_K_M vs Q4_0 table and the "wall" mistake | "To fit on a 4 gigabyte board, the model is quantized. Most weights are stored in about 4 bits instead of 16, in small blocks that share a scale. The file shrinks to 1,056 megabytes, and Jim peaks at about 1.5 gigabytes. We also tried a rougher 4-bit format, Q4_0. It was about 5 seconds faster, but it got 54 out of 62 tests right instead of 60, and it even made up a distance to the wall. So Jim stays on Q4_K_M." |
| 9 | 2:40–3:07 | Candidate tokens with JSON-breaking ones blocked; the schema snippet; then the servo story: "270 → 27"; then two cards (grammar → structure, checks → values) and Jim's reply | "The last trick is grammar-constrained decoding. Before each pick, any token that would break the JSON shape gets a probability of zero, so every plan is valid JSON. But a grammar can also hide mistakes. Our grammar capped the servo angle at 180. When I said 'turn the servo to 270 degrees,' the model wrote 2, then 7, and then the zero was forbidden. The plan said 27. So now the grammar only keeps the shape, and Jim checks the values afterward. The angle must be a number you actually said, from 0 to 180, or Jim refuses and says why." |
| 10 | 3:07–3:20 | Eight idea chips; three cards: fits on a 4 GB board, accuracy over speed, honest refusals | "So that's Jim's brain: tokens, embeddings, attention, layers, next-token prediction, a cache, 4-bit weights and a grammar. It's slow, but we chose accuracy and honest refusals over speed." |

Word counts per row are sized for the slot (about 2.3 words a second). Scene 9 is the longest; if it runs over, drop "so every plan is valid JSON."

## Facts and sources

Architecture numbers (checked on 2026-12-08 against the model's own files):

| Number on screen | Value | Source |
|---|---|---|
| Vocabulary | 151,936 tokens (`vocab_size`) | [Qwen/Qwen3-1.7B config.json](https://huggingface.co/Qwen/Qwen3-1.7B/blob/main/config.json) |
| Hidden size (embedding length) | 2,048 (`hidden_size`) | same config.json |
| Feed-forward size | 6,144 (`intermediate_size`) | same config.json |
| Layers | 28 (`num_hidden_layers`) | config.json and [model card](https://huggingface.co/Qwen/Qwen3-1.7B) ("Number of Layers: 28") |
| Attention heads | 16 query heads, 8 key/value heads (grouped-query attention); head size 128 | config.json (`num_attention_heads`, `num_key_value_heads`, `head_dim`) and model card ("16 for Q and 8 for KV") |
| Parameters | 1.7 B total, 1.4 B non-embedding | model card |
| Context | 32,768 tokens native per the model card (config `max_position_embeddings` is 40,960); Jim runs llama.cpp with `-c 3072` | model card, config.json, project README |

Derived numbers:

- KV cache per token: 28 layers × 8 KV heads × 128 × 2 (K and V) × 2 bytes = 114,688 bytes ≈ 112 KiB. This assumes a 16-bit cache, which is llama.cpp's default (same estimate as the README, run 5).
- 16-bit size: 1.7 B parameters × 2 bytes ≈ 3.4 GB. This is a rounded estimate, not a measured file size.

Jim numbers (from the project README and the brief for this video):

- Q4_K_M file 1,056 MB; peak RAM 1,547 MB (run 6, `-c 3072`).
- Cold prompt: 1,326 tokens in 278 s (run 6). The brief gives the cached system prompt as about 1,327 tokens; both are shown as approximate.
- Reused from cache: 1,315 tokens. New tokens per command: about 17 to 40, read at about 2.4 tokens/s, so roughly 7 to 17 s.
- Writing speed: about 1.9 tokens/s (run 6: 1.93).
- Q4_K_M vs Q4_0 (run 5, v4 prompt, 62 commands): 60/62 vs 54/62 correct; median 17.6 s vs 12.8 s; llama-bench prompt reading 4.5 vs 11.8 tokens/s. The Q4_0 mistake "How far away is the wall?" → "The wall is {accel} meters away" is from the README.
- Servo failure: run 6, case #69, "turn the servo to 270 degrees" → `set_servo(27)`. The schema in `planner.py` still caps `angle` at 0–180; the fix is `check_motion_grounded()`, which now refuses with "servo angles are 0 to 180 degrees, not 270."
- Raw output for "show me something happy on the matrix please": `{"steps": [{"skill": "show_icon", "icon": "smile"}]}`.

Shown as illustrations, not measurements (each is labeled on screen):

- The token split of the instructor's command, and the 16-piece split of the plan in scene 6. The real Qwen3 tokenizer was not run.
- Embedding colors, the 2-D "similar meanings" sketch, attention weights and percentages, the four head patterns, the next-token probabilities, the candidate tokens in the grammar scene, and the quantized weight values.

The model and its plans can be wrong. Check any number you plan to quote against the README and the benchmark logs in `llm/bench/results/` before submitting.

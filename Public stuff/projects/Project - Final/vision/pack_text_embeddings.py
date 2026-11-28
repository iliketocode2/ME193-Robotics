#!/usr/bin/env python3
"""Pack the part-name text embeddings for the app.

After changing vision/parts.py, recompute the text embeddings on the board
(vision/bench/vision_bench.py --phase text --model mobileclip_s2:fp32 ...),
copy results/text_mobileclip_s2.npy back here, then:

    python vision/pack_text_embeddings.py

-> unoq_app/python/assets/part_text_mobileclip_s2.npz (labels + embeddings
together, so their order can't drift apart).
"""
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from parts import LABELS  # noqa: E402

emb = np.load(HERE / "bench" / "results" / "text_mobileclip_s2.npy")
assert emb.shape[0] == len(LABELS), f"{emb.shape[0]} embeddings for {len(LABELS)} labels: recompute them"
out = HERE.parent / "unoq_app" / "python" / "assets" / "part_text_mobileclip_s2.npz"
out.parent.mkdir(exist_ok=True)
np.savez(out, labels=np.array(LABELS), emb=emb.astype(np.float32), model="Xenova/mobileclip_s2 text_model.onnx fp32")
print(f"wrote {out} ({len(LABELS)} parts, dim {emb.shape[1]})")

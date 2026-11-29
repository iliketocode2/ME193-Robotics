"""Grab one webcam frame with the app's own vision.py, save it, and say what jim sees.

    docker cp snap.py jim-main-1:/tmp/ && docker exec -w /app/python jim-main-1 /app/.cache/.venv/bin/python /tmp/snap.py

Writes /app/data/snap.jpg (the full frame) and /app/data/snap_crop.jpg (the
centre square the model actually looks at), and prints the top guesses with
timings. Uses the running app's taught-part memory, read-only.
"""
import sys
import time

import numpy as np
from PIL import Image

sys.path.insert(0, "/app/python")
import vision  # noqa: E402

v = vision.PartVision()
t = time.monotonic()
v.load()
print(f"model load {time.monotonic() - t:.1f}s")

t = time.monotonic()
rgb = v.camera.frame()
print(f"camera {v.camera.name}: frame {rgb.shape[1]}x{rgb.shape[0]} in {time.monotonic() - t:.2f}s")
Image.fromarray(rgb).save("/app/data/snap.jpg", quality=90)
h, w = rgb.shape[:2]
s = min(h, w)
Image.fromarray(rgb[(h - s) // 2:(h + s) // 2, (w - s) // 2:(w + s) // 2]).save("/app/data/snap_crop.jpg", quality=90)

t = time.monotonic()
e = v._embed(rgb)
print(f"embed {time.monotonic() - t:.2f}s")
sims = v.text @ e
order = np.argsort(-sims)
for i in order[:5]:
    print(f"  {v.labels[i]:<20} {sims[i]:.3f}")
print("margin", round(float(sims[order[0]] - sims[order[1]]), 4), "(sure if >= 0.02)")
v.camera.frame = lambda: rgb
print("identify():", v.identify())

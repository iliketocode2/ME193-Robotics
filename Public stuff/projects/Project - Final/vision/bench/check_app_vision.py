"""Run the app's own vision.py on photos instead of camera frames.

Checks, inside the running app container, that the app's preprocessing gives
the same answers as the benchmark, and that remember/forget work. Uses a
throwaway memory file so jim's real taught parts are untouched.

    docker cp check_app_vision.py jim-main-1:/tmp/ && docker cp <photos> jim-main-1:/tmp/vt
    docker exec -w /app/python jim-main-1 /app/.cache/.venv/bin/python /tmp/check_app_vision.py /tmp/vt
"""
import glob
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, "/app/python")
import vision  # noqa: E402

root = sys.argv[1]
vision.MEMORY = vision.APP_DATA / "test_memory.npz"
vision.PHOTOS = vision.APP_DATA / "test_photos"
v = vision.PartVision()
v.load()
v.mem_emb, v.mem_labels = v.mem_emb[:0], []

queue = []
v.camera.frame = lambda: np.asarray(Image.open(queue.pop(0)).convert("RGB"))

for f in sorted(glob.glob(f"{root}/*/*.jpg")):
    queue.append(f)
    r = v.identify()
    print(f"{f[len(root) + 1:]:<28} -> {r['label']:<18} sure={r['sure']!s:<5} {r['how']} score {r['score']}")

queue += [f"{root}/ESP32_board/0.jpg"] * 3
print("remember 'my ESP32-C5' ->", v.remember("my ESP32-C5"), "examples")
queue.append(f"{root}/ESP32_board/2.jpg")
print("a different ESP32 photo after teaching ->", v.identify())
queue.append(f"{root}/servo_motor/0.jpg")
print("a servo after teaching (must not become the ESP32) ->", v.identify())
print("forget ->", v.forget("my ESP32-C5"))

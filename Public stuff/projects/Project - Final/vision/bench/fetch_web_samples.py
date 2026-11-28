#!/usr/bin/env python3
"""Download a stand-in test set from Wikimedia Commons until we have our own photos.

    python vision/bench/fetch_web_samples.py            # -> vision/bench/web_samples/<label>/*.jpg
    python vision/bench/fetch_web_samples.py --sheet    # also writes contact_sheet.jpg to check labels by eye

For each part in vision/parts.py it searches Commons (File namespace) with a
query and keeps up to N photos, at 400 px. The images are NOT committed
(gitignored); manifest.json records each file's source page and licence so
the set can be rebuilt. Labels from a search are noisy: look at the contact
sheet and delete wrong images before trusting the accuracy numbers.
"""

import argparse
import json
import sys
import time
import urllib.parse
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from parts import PARTS  # noqa: E402

API = "https://commons.wikimedia.org/w/api.php"
UA = {"User-Agent": "ME193-course-robotics-project/0.1 (student project; part-recognition test set)"}

QUERIES = {
    "servo motor": "servo motor SG90", "DC motor": "small electric motor hobby", "stepper motor": "stepper motor NEMA",
    "USB-C cable": "USB-C cable connector", "USB cable": "micro USB cable", "ESP32 board": "ESP32 development board",
    "Arduino board": "Arduino Uno board", "Raspberry Pi": "Raspberry Pi board", "breadboard": "breadboard electronics",
    "jumper wires": "jumper wire breadboard", "LED": "light-emitting diode 5mm", "resistor": "resistor color code through-hole",
    "potentiometer": "potentiometer knob electronics", "push button": "tactile switch push button",
    "ultrasonic sensor": "HC-SR04 ultrasonic", "IMU board": "MPU-6050", "motor driver": "L298N motor driver",
    "LiPo battery": "lithium polymer battery RC", "battery holder": "AA battery holder", "webcam": "USB webcam",
    "LEGO motor": "LEGO Technic motor", "LEGO sensor": "LEGO Mindstorms sensor", "LEGO hub": "LEGO Mindstorms brick",
    "LEGO brick": "LEGO brick", "LEGO Technic piece": "LEGO Technic gear beam", "LEGO wheel": "LEGO wheel",
}


def get(url, tries=5):
    """GET with backoff: Commons answers 429 if we ask too fast."""
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == tries - 1:
                raise
            wait = int(e.headers.get("Retry-After") or 0) or 5 * 2 ** attempt
            time.sleep(min(wait, 60))


def search(query, n):
    params = {"action": "query", "format": "json", "generator": "search", "gsrsearch": f"filetype:bitmap {query}",
              "gsrnamespace": 6, "gsrlimit": n * 3, "prop": "imageinfo", "iiprop": "url|extmetadata|mime",
              "iiurlwidth": 400}
    data = json.loads(get(API + "?" + urllib.parse.urlencode(params)))
    pages = sorted(data.get("query", {}).get("pages", {}).values(), key=lambda p: p.get("index", 0))
    out = []
    for p in pages:
        ii = (p.get("imageinfo") or [{}])[0]
        if ii.get("mime") not in ("image/jpeg", "image/png"):
            continue
        meta = ii.get("extmetadata", {})
        out.append({"title": p["title"], "thumb": ii.get("thumburl"), "page": ii.get("descriptionurl"),
                    "license": meta.get("LicenseShortName", {}).get("value", "?")})
        if len(out) >= n:
            break
    return out


def contact_sheet(root, out_path):
    from PIL import Image, ImageDraw
    rows = []
    for d in sorted(p for p in root.iterdir() if p.is_dir()):
        files = sorted(d.glob("*.jpg"))
        rows.append((d.name, files))
    cell, label_w = 120, 150
    width = label_w + cell * max(len(f) for _, f in rows)
    sheet = Image.new("RGB", (width, cell * len(rows)), "white")
    draw = ImageDraw.Draw(sheet)
    for r, (name, files) in enumerate(rows):
        draw.text((4, r * cell + cell // 2 - 6), name, fill="black")
        for c, f in enumerate(files):
            im = Image.open(f).convert("RGB")
            im.thumbnail((cell - 4, cell - 4))
            sheet.paste(im, (label_w + c * cell, r * cell))
            draw.text((label_w + c * cell + 2, r * cell + 2), f.stem, fill="red")
    sheet.save(out_path, quality=85)
    print(f"wrote {out_path}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=4)
    ap.add_argument("--sheet", action="store_true")
    a = ap.parse_args()
    root = HERE / "web_samples"
    manifest = {}
    for label, _ in PARTS:
        d = root / label.replace(" ", "_")
        d.mkdir(parents=True, exist_ok=True)
        try:
            hits = search(QUERIES[label], a.n)
        except Exception as e:
            print(f"{label}: search failed ({e})")
            continue
        for i, h in enumerate(hits):
            f = d / f"{i}.jpg"
            if not f.exists():
                try:
                    f.write_bytes(get(h["thumb"]))
                except Exception as e:
                    print(f"  {label} #{i}: download failed ({e})")
                    continue
                time.sleep(1)  # be polite to Commons
            manifest[f"{d.name}/{f.name}"] = h
        print(f"{label}: {len(hits)} images", flush=True)
        time.sleep(2)
    (root / "manifest.json").write_text(json.dumps(manifest, indent=1))
    if a.sheet:
        contact_sheet(root, root / "contact_sheet.jpg")


if __name__ == "__main__":
    main()

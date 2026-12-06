#!/usr/bin/env python3
"""Download web photos of the 26 parts to build the phone's "web examples".

    python vision/bench/fetch_web_train.py              # -> vision/bench/web_train/<label>/*.jpg
    python vision/bench/fetch_web_train.py --sheet      # also one contact sheet per part, to check by eye

Sources: Openverse (openly licensed photos, mostly Flickr) and Wikimedia
Commons, several search phrases per part. Files that are also in the test set
(vision/bench/web_samples, by source page) are skipped, so the accuracy test
stays fair. Photos are NOT committed (gitignored); manifest.json records each
file's source page, creator and licence. Only the numbers computed from them
(make_web_examples.mjs) ship with the page.

Search results are noisy. Look at the contact sheets and list wrong photos in
web_train/rejected.txt (one "<folder>/<file>" per line); the builder skips them.
"""

import argparse
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from parts import PARTS  # noqa: E402

UA = {"User-Agent": "ME193-course-robotics-project/0.1 (student project; part-recognition examples)"}
COMMONS = "https://commons.wikimedia.org/w/api.php"
OPENVERSE = "https://api.openverse.org/v1/images/"
PER_PART = 24
THUMB = 400          # saved size (longest side)
COMMONS_WIDTH = 500  # a standard Commons thumbnail width (https://w.wiki/GHai); other widths get throttled

# Several phrasings per part: different products, angles and settings.
QUERIES = {
    "servo motor": ["SG90 servo", "micro servo motor", "RC servo"],
    "DC motor": ["TT gear motor", "small DC motor", "hobby DC motor", "geared DC motor robot", "electric motor 130", "toy motor", "brushed DC motor", "DC gearmotor"],
    "stepper motor": ["NEMA 17 stepper motor", "stepper motor"],
    "USB-C cable": ["USB-C cable", "USB type-C connector"],
    "USB cable": ["micro USB cable", "USB cable"],
    "ESP32 board": ["ESP32 board", "ESP32 development board", "ESP32 DevKit"],
    "Arduino board": ["Arduino Uno", "Arduino board"],
    "Raspberry Pi": ["Raspberry Pi 4", "Raspberry Pi board", "Raspberry Pi 3", "Raspberry Pi Model B", "Raspberry Pi 5"],
    "breadboard": ["solderless breadboard", "breadboard circuit"],
    "jumper wires": ["jumper wires", "dupont wires"],
    "LED": ["5mm LED", "LED diode"],
    "resistor": ["resistor", "resistors color bands"],
    "potentiometer": ["potentiometer", "rotary potentiometer"],
    "push button": ["tactile switch", "push button switch", "tactile button", "momentary push button", "pushbutton"],
    "ultrasonic sensor": ["HC-SR04", "ultrasonic sensor", "ultrasonic distance sensor", "HC-SR04 Arduino", "ultrasonic ranging module"],
    "IMU board": ["MPU-6050", "MPU6050", "accelerometer breakout board"],
    "motor driver": ["L298N", "motor driver board", "L298N motor driver module", "H-bridge motor driver", "motor controller board Arduino", "TB6612 motor driver"],
    "LiPo battery": ["LiPo battery", "lithium polymer battery"],
    "battery holder": ["AA battery holder", "battery holder"],
    "webcam": ["webcam", "USB webcam"],
    "LEGO motor": ["LEGO Technic motor", "LEGO Power Functions motor", "LEGO Mindstorms motor", "EV3 large motor", "NXT motor", "LEGO SPIKE motor"],
    "LEGO sensor": ["LEGO Mindstorms sensor", "LEGO color sensor", "LEGO ultrasonic sensor", "EV3 sensor", "NXT sensor", "LEGO touch sensor", "LEGO SPIKE sensor"],
    "LEGO hub": ["LEGO Mindstorms EV3", "LEGO Mindstorms NXT", "LEGO hub", "LEGO SPIKE Prime hub", "EV3 brick", "NXT brick", "LEGO Technic hub"],
    "LEGO brick": ["LEGO brick", "LEGO bricks", "LEGO 2x4 brick", "single LEGO brick", "LEGO block"],
    "LEGO Technic piece": ["LEGO Technic", "LEGO Technic gears", "LEGO Technic beam"],
    "LEGO wheel": ["LEGO wheel", "LEGO tire", "LEGO Technic wheel", "LEGO wheels and tires", "LEGO tyre"],
}


def get(url, tries=5):
    """GET with backoff (both APIs answer 429 if asked too fast)."""
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code not in (429, 503) or attempt == tries - 1:
                raise
            wait = int(e.headers.get("Retry-After") or 0) or 5 * 2 ** attempt
            time.sleep(min(wait, 60))


def openverse(query, n):
    params = {"q": query, "page_size": min(n, 20), "license_type": "all", "category": "photograph",
              "mature": "false"}
    data = json.loads(get(OPENVERSE + "?" + urllib.parse.urlencode(params)))
    out = []
    for r in data.get("results", []):
        if not r.get("thumbnail") or not r.get("foreign_landing_url"):
            continue
        out.append({"title": r.get("title") or "", "thumb": r["thumbnail"], "page": r["foreign_landing_url"],
                    "creator": r.get("creator") or "", "license": f"{r.get('license')} {r.get('license_version') or ''}".strip(),
                    "source": "openverse/" + (r.get("source") or "?")})
    return out


def commons(query, n):
    params = {"action": "query", "format": "json", "generator": "search", "gsrsearch": f"filetype:bitmap {query}",
              "gsrnamespace": 6, "gsrlimit": n * 2, "prop": "imageinfo", "iiprop": "url|extmetadata|mime",
              "iiurlwidth": COMMONS_WIDTH}
    data = json.loads(get(COMMONS + "?" + urllib.parse.urlencode(params)))
    pages = sorted(data.get("query", {}).get("pages", {}).values(), key=lambda p: p.get("index", 0))
    out = []
    for p in pages:
        ii = (p.get("imageinfo") or [{}])[0]
        if ii.get("mime") not in ("image/jpeg", "image/png"):
            continue
        meta = ii.get("extmetadata", {})
        out.append({"title": p["title"], "thumb": ii.get("thumburl"), "page": ii.get("descriptionurl"),
                    "creator": meta.get("Artist", {}).get("value", ""),
                    "license": meta.get("LicenseShortName", {}).get("value", "?"), "source": "commons"})
    return out


def to_jpeg(data, path):
    """Any image -> RGB JPEG (flattened on white), longest side <= THUMB."""
    import io
    from PIL import Image
    im = Image.open(io.BytesIO(data))
    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        bg = Image.new("RGB", im.size, "white")
        bg.paste(im, mask=im.split()[-1])
        im = bg
    im = im.convert("RGB")
    im.thumbnail((THUMB, THUMB))
    if min(im.size) < 120:
        raise ValueError(f"too small {im.size}")
    im.save(path, quality=88)


def contact_sheet(d, out_path):
    from PIL import Image, ImageDraw
    files = sorted(d.glob("*.jpg"), key=lambda f: int(f.stem))
    if not files:
        return
    cell, cols = 160, 6
    rows = (len(files) + cols - 1) // cols
    sheet = Image.new("RGB", (cell * cols, cell * rows), "white")
    draw = ImageDraw.Draw(sheet)
    for i, f in enumerate(files):
        im = Image.open(f).convert("RGB")
        im.thumbnail((cell - 6, cell - 6))
        x, y = (i % cols) * cell, (i // cols) * cell
        sheet.paste(im, (x + 3, y + 3))
        draw.rectangle([x + 2, y + 2, x + 30, y + 18], fill="black")
        draw.text((x + 5, y + 4), f.stem, fill="yellow")
    sheet.save(out_path, quality=80)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=PER_PART, help="photos per part")
    ap.add_argument("--sheet", action="store_true")
    ap.add_argument("--only", help="one label, e.g. 'servo motor'")
    a = ap.parse_args()
    root = HERE / "web_train"
    root.mkdir(exist_ok=True)
    test = HERE / "web_samples" / "manifest.json"
    test_pages = {v.get("page") for v in json.loads(test.read_text()).values()} if test.exists() else set()
    mf = root / "manifest.json"
    manifest = json.loads(mf.read_text()) if mf.exists() else {}
    for label, _ in PARTS:
        if a.only and label != a.only:
            continue
        d = root / label.replace(" ", "_")
        d.mkdir(exist_ok=True)
        have = {v["page"] for k, v in manifest.items() if k.startswith(d.name + "/")}
        n = len(list(d.glob("*.jpg")))
        lists = []
        for q in QUERIES[label]:
            for fn in (openverse, commons):
                try:
                    lists.append(fn(q, a.n))
                except Exception as e:
                    print(f"  {label}: {fn.__name__} '{q}' failed ({e})", flush=True)
                time.sleep(1.5)
        # round-robin over the searches, so no single query or source dominates
        hits = [h for i in range(max(map(len, lists), default=0)) for lst in lists if i < len(lst) for h in [lst[i]]]
        seen = set()
        for h in hits:
            if n >= a.n:
                break
            if not h["page"] or h["page"] in seen or h["page"] in have or h["page"] in test_pages:
                continue
            seen.add(h["page"])
            f = d / f"{n}.jpg"
            try:
                to_jpeg(get(h["thumb"]), f)
            except Exception as e:
                print(f"  {label}: skipped one ({e})", flush=True)
                continue
            manifest[f"{d.name}/{f.name}"] = h
            n += 1
            time.sleep(0.5)
        print(f"{label}: {n} photos", flush=True)
        mf.write_text(json.dumps(manifest, indent=1))
        if a.sheet:
            contact_sheet(d, root / f"sheet_{d.name}.jpg")


if __name__ == "__main__":
    main()

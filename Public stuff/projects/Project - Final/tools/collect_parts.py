#!/usr/bin/env python3
"""RETIRED (Dec 2026): jim no longer has a webcam. The camera is now the iPhone
running Jim Remote (remote/site/eye.js), and the board's /snap route this tool
called is gone. Tune the phone's thresholds with the page's ?debug=1 overlay
instead. Kept for the record of how the board-webcam photos were collected.

Photograph your parts with jim's webcam, for the accuracy test and threshold tuning.

    python tools/collect_parts.py            (from the "Project - Final" folder)
    python tools/collect_parts.py --eval     score the photos afterwards

For each part: pick it from jim's list of known parts (by number), or type a
new name (a part jim doesn't know by name; that's the "teach it" case). Then
press Enter once per shot, moving or rotating the part between shots: different
angles, both sides, a bit off-centre. jim shows its live guess for each shot.
Open the Jim Remote page's camera view to see what jim sees while you do this.

The photos are taken by jim's app itself (GET http://<jim>:8095/snap?label=...),
which owns the camera, so this works while the app is running. The laptop must
be on jim's network. Photos land on jim in
~/ArduinoApps/jim/data/eval_photos/<part>/ (not in git).
"""
import json
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
BENCH = HERE.parent / "vision" / "bench"
SHOTS = 8


def host():
    f = HERE / "board_host.txt"
    return f.read_text().strip() if f.exists() else "jim.local"


def get(path, timeout=20):
    try:
        with urllib.request.urlopen(f"http://{host()}:8095{path}", timeout=timeout) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        return json.loads(e.read() or b'{"error": "HTTP error"}')
    except OSError as e:
        sys.exit(f"Can't reach jim at {host()}:8095 ({e}). Is the app running, and is this laptop on jim's network?")


def run_eval():
    data = (BENCH / "eval_own_photos.py").read_bytes()
    ssh = ["ssh", "-o", "ConnectTimeout=6", f"arduino@{host()}"]
    subprocess.run(ssh + ["cat > /tmp/eval_own_photos.py && docker cp /tmp/eval_own_photos.py jim-main-1:/tmp/"],
                   input=data, check=True)
    subprocess.run(ssh + ["docker exec -w /app/python jim-main-1 /app/.cache/.venv/bin/python /tmp/eval_own_photos.py"])


def main():
    if "--eval" in sys.argv:
        return run_eval()
    hello = get("/labels")
    if not hello.get("ready"):
        sys.exit(f"jim's vision isn't ready: {hello.get('status') or hello.get('error')}")
    labels = hello["labels"]
    print("\nParts jim knows by name:")
    for i, l in enumerate(labels, 1):
        print(f"  {i:>2}. {l}")
    print("\nA part not on the list: type its name (e.g. 'ESP32-C5' or 'SPIKE distance sensor').")

    while True:
        pick = input("\nPart number or new name (Enter to finish): ").strip()
        if not pick:
            break
        label = labels[int(pick) - 1] if pick.isdigit() and 1 <= int(pick) <= len(labels) else pick
        print(f"--- {label}: {SHOTS} shots. Move or rotate it between shots. (s = skip the rest)")
        right = taken = 0
        for k in range(1, SHOTS + 1):
            if input(f"  shot {k}/{SHOTS}: Enter ").strip().lower() == "s":
                break
            r = get("/snap?label=" + urllib.parse.quote(label))
            if "error" in r:
                print("   error:", r["error"])
                continue
            taken += 1
            ok = r["top3"][0] == label
            right += ok
            sure = "sure" if r["margin"] >= 0.02 else "unsure"
            print(f"   jim: {r['top3'][0]} ({sure}, margin {r['margin']:.3f})  "
                  f"{'right' if ok else 'next: ' + ', '.join(r['top3'][1:])}")
        if label in labels and taken:
            print(f"   {right}/{taken} right by name")
    print("\nDone. Score them with:  python tools/collect_parts.py --eval")


if __name__ == "__main__":
    main()

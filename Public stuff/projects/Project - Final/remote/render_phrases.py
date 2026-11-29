#!/usr/bin/env python3
"""Render jim's fixed phrases in Will's voice (Chatterbox clone) for the Jim Remote page.

Uses the voice project in C:/Users/goldm/GitHub Projects/video_scripts (its
own Python 3.11 venv and voice profile). Run with that venv:

    "C:/Users/goldm/GitHub Projects/video_scripts/voice/.venv/Scripts/python" remote/render_phrases.py

Writes remote/site/clips/<id>.mp3 and remote/site/phrases.json. Each phrase is
checked by Whisper (re-generated if garbled), trimmed and normalised to the
same loudness so clips and the iPhone voice sit at similar levels.
Unchanged phrases come from the voice project's sentence cache, so re-running
only renders what changed.
"""
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf

VOICE = Path("C:/Users/goldm/GitHub Projects/video_scripts/voice")
sys.path.insert(0, str(VOICE))
import speak  # noqa: E402

HERE = Path(__file__).resolve().parent
OUT = HERE / "site"

# id -> text. The page plays a clip when jim's reply matches it (exactly, or
# as the start of the reply; the rest is read by the iPhone voice).
PHRASES = {
    "greeting": "Hi, I'm Jim. What would you like to build today?",
    "thinking": "Let me think.",
    "still": "Still thinking.",
    "done": "I am done.",
    "sorry": "Sorry, I can't do that.",
    "unsure": "I'm not sure.",
    "gotit": "Got it.",
    "stopped": "Stopped.",
    "status": "Here is my status.",
    "nocam": "I can't see anything. No camera is connected.",
    "didnt_catch": "I didn't catch that. Try again.",
    "busy": "I'm still busy with your last command.",
}


def main():
    synth = speak.Synth(speak.resolve_ref(None, None), verify=True, retries=2)
    (OUT / "clips").mkdir(parents=True, exist_ok=True)
    meta = {}
    for pid, text in PHRASES.items():
        y, sr, score, src = synth.say(text)
        try:
            import pyloudnorm as pyln
            y = pyln.normalize.loudness(y, pyln.Meter(sr).integrated_loudness(y), -16.0)
            y = y * min(1.0, 0.89 / max(np.abs(y).max(), 1e-9))
        except Exception:
            pass
        with tempfile.TemporaryDirectory() as td:
            wav = Path(td) / "x.wav"
            sf.write(wav, y.astype(np.float32), sr, subtype="PCM_16")
            mp3 = OUT / "clips" / f"{pid}.mp3"
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(wav), "-codec:a", "libmp3lame",
                            "-q:a", "4", "-ac", "1", str(mp3)], check=True)
        meta[pid] = {"text": text, "file": f"clips/{pid}.mp3", "seconds": round(len(y) / sr, 2),
                     "whisper_match": round(float(score), 2)}
        print(f"{pid:<12} {src:<5} {len(y) / sr:4.1f}s match {score:.2f}  {text}", flush=True)
    (OUT / "phrases.json").write_text(json.dumps(meta, indent=1))
    print("wrote", OUT / "phrases.json")


if __name__ == "__main__":
    main()

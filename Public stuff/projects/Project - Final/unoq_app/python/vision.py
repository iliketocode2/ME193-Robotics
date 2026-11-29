"""What am I holding? Part recognition with MobileCLIP-S2 on the UNO Q.

Two ways to know a part:

  by name     MobileCLIP compares the camera frame with text embeddings of
              every part in vision/parts.py ("a hobby servo motor", ...),
              computed once on the board and shipped as
              assets/part_text_mobileclip_s2.npz. No training needed.
  by example  parts Will taught it ("this is my HC-SR04"): the image
              embeddings of those frames, kept in /app/data/part_memory.npz.
              /app is the app folder on the board, and deploys never touch
              data/, so jim keeps what it learned.

Benchmark on jim (vision/bench, 73 Commons photos, 26 parts): MobileCLIP-S2
fp32 86% top-1 / 92% top-3, 1.3 s per frame, +231 MB. When the gap between
the best and second-best part was >= 0.02 it was right 96% of the time, so
below that jim asks instead of guessing. The int8 exports were at chance
level, so fp32 it is.

The model files live in /app/data/models/mobileclip_s2/ (vision_model.onnx,
preprocessor_config.json); llm/setup_jim.sh downloads them.
"""

import glob
import json
import re
import sys
import threading
import time
from pathlib import Path

import numpy as np

APP_DATA = Path("/app/data") if Path("/app").exists() else Path(__file__).resolve().parent.parent / "data"
MODEL_DIR = APP_DATA / "models" / "mobileclip_s2"
TEXT_EMB = Path(__file__).resolve().parent / "assets" / "part_text_mobileclip_s2.npz"
MEMORY = APP_DATA / "part_memory.npz"
PHOTOS = APP_DATA / "part_photos"

SURE_MARGIN = 0.02     # by name: best minus second-best similarity; >= this was 96% right in the benchmark
MEMORY_SURE = 0.85     # by example: cosine to a taught photo of the same part (to re-tune on real photos)
MEMORY_MAYBE = 0.75    # by example: worth offering as a guess
TEACH_FRAMES = 3       # frames saved per "remember this as ..."
LAST_LOOK_SAME = 0.80  # the last look joins the taught frames only if it's this similar to them
FRAME_W, FRAME_H = 640, 480


class NoCamera(RuntimeError):
    pass


# --- camera (same approach as Project 9's lock box, which ran on this board) ----

def _video_numbers():
    """/dev/videoN numbers, minus the UNO Q's hardware video encoder/decoder
    (qcom-venus-*), which show up even with no camera plugged in."""
    nums = []
    for p in glob.glob("/sys/class/video4linux/video*"):
        try:
            name = Path(p, "name").read_text().strip()
        except OSError:
            name = ""
        if name.startswith("qcom-venus"):
            continue
        m = re.search(r"(\d+)$", p)
        if m:
            nums.append(int(m.group(1)))
    return sorted(nums)


class Camera:
    """The app is the camera's only owner (Linux lets one program read a webcam;
    a second one just sees "no camera"). While in use, a background thread keeps
    reading frames, so "what am I holding?", the photo collector and the video
    feed all share the latest one. After IDLE_RELEASE_S with nobody using it,
    the thread lets go of the camera (it costs CPU the LLM would like)."""

    IDLE_RELEASE_S = 60
    FPS = 15

    def __init__(self):
        self.cap = None
        self.name = None
        self.lock = threading.Lock()          # guards opening
        self._latest = None                   # BGR frame
        self._latest_t = 0.0
        self._last_use = 0.0
        self._thread = None
        self.error = None

    def _open(self):
        import cv2
        for index in _video_numbers():
            cap = cv2.VideoCapture(index, cv2.CAP_V4L2)
            if not cap.isOpened():
                continue
            cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
            cap.set(cv2.CAP_PROP_FRAME_WIDTH, FRAME_W)
            cap.set(cv2.CAP_PROP_FRAME_HEIGHT, FRAME_H)
            cap.set(cv2.CAP_PROP_FPS, self.FPS)
            cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
            for _ in range(10):                      # first frames can be empty while it wakes up
                ok, frame = cap.read()
                if ok and frame is not None and frame.ndim == 3:
                    self.cap, self.name = cap, f"/dev/video{index}"
                    self._latest, self._latest_t = frame, time.monotonic()
                    return
            cap.release()
        raise NoCamera("no camera is connected")

    def _grab_loop(self, cap):
        fails = 0
        while True:
            if time.monotonic() - self._last_use > self.IDLE_RELEASE_S:
                break
            ok, frame = cap.read()
            if ok and frame is not None:
                self._latest, self._latest_t, fails = frame, time.monotonic(), 0
            else:
                fails += 1
                if fails > 20:                        # unplugged
                    self.error = "the camera stopped sending frames"
                    break
                time.sleep(0.05)
        with self.lock:
            cap.release()
            if self.cap is cap:
                self.cap = None
        print(f"[vision] camera released ({self.error or 'idle'})", flush=True)

    def ensure(self):
        """Open the camera and start reading, if it isn't already. Raises NoCamera."""
        self._last_use = time.monotonic()
        with self.lock:
            if self.cap is None:
                self.error = None
                self._open()
                self._thread = threading.Thread(target=self._grab_loop, args=(self.cap,), daemon=True,
                                                name="camera")
                self._thread.start()

    def frame(self, fresh_after=None, timeout=3.0):
        """An RGB frame (H x W x 3 uint8) taken after this call started (so the
        part you're holding now, not a buffered one). Raises NoCamera."""
        import cv2
        t_req = time.monotonic() if fresh_after is None else fresh_after
        self.ensure()
        end = time.monotonic() + timeout
        while self._latest_t < t_req:
            if time.monotonic() > end or self.cap is None:
                raise NoCamera(self.error or "the camera stopped sending frames")
            time.sleep(0.02)
        return cv2.cvtColor(self._latest, cv2.COLOR_BGR2RGB)

    def latest_bgr(self):
        """The newest frame as-is, for the video feed (keeps the camera awake). Raises NoCamera."""
        self.ensure()
        return self._latest

    def connected(self):
        return self.cap is not None or bool(_video_numbers())


# --- model -----------------------------------------------------------------------

def preprocess(rgb, pre):
    """Exactly what the benchmark did (vision/bench/vision_bench.py): Pillow
    resize of the short side, centre crop, scale to 0-1, no normalisation."""
    from PIL import Image
    img = Image.fromarray(rgb)
    short = pre["size"]["shortest_edge"]
    w, h = img.size
    s = short / min(w, h)
    resample = {2: Image.BILINEAR, 3: Image.BICUBIC}.get(pre.get("resample", 3), Image.BICUBIC)
    img = img.resize((max(short, round(w * s)), max(short, round(h * s))), resample)
    cw, ch = pre["crop_size"]["width"], pre["crop_size"]["height"]
    w, h = img.size
    left, top = (w - cw) // 2, (h - ch) // 2
    x = np.asarray(img.crop((left, top, left + cw, top + ch)), dtype=np.float32) * pre.get("rescale_factor", 1 / 255)
    if pre.get("do_normalize"):
        x = (x - np.array(pre["image_mean"], np.float32)) / np.array(pre["image_std"], np.float32)
    return x.transpose(2, 0, 1)[None]


class PartVision:
    def __init__(self):
        self.camera = Camera()
        self.status = "loading"
        self._sess = None
        self._lock = threading.Lock()          # one identify/remember at a time
        t = np.load(TEXT_EMB)
        self.labels = [str(x) for x in t["labels"]]
        self.text = t["emb"].astype(np.float32)
        self.mem_emb, self.mem_labels = self._load_memory()
        self.last = None                       # (time, embedding, rgb frame) of the last look, for "it's a ..."

    # loading is slow-ish (1.6 s) and needs ~230 MB, so main.py does it in the background
    def load(self):
        try:
            import onnxruntime as ort
            so = ort.SessionOptions()
            so.intra_op_num_threads = 4
            so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            self.pre = json.loads((MODEL_DIR / "preprocessor_config.json").read_text())
            sess = ort.InferenceSession(str(MODEL_DIR / "vision_model.onnx"), so,
                                        providers=["CPUExecutionProvider"])
            self._in = sess.get_inputs()[0].name
            names = [o.name for o in sess.get_outputs()]
            self._out = next((n for n in names if "image_embeds" in n), names[0])
            self._sess = sess
            self.status = "ready"
        except Exception as e:
            self.status = f"model not loaded ({e})"
        print(f"[vision] {self.status}", flush=True)

    def ready(self):
        return self._sess is not None

    def _embed(self, rgb):
        e = self._sess.run([self._out], {self._in: preprocess(rgb, self.pre)})[0][0]
        return e / np.linalg.norm(e)

    # --- memory of taught parts --------------------------------------------------
    def _load_memory(self):
        try:
            m = np.load(MEMORY)
            return m["emb"].astype(np.float32), [str(x) for x in m["labels"]]
        except (OSError, KeyError, ValueError):
            return np.zeros((0, len(self.text[0])), np.float32), []

    def _save_memory(self):
        APP_DATA.mkdir(parents=True, exist_ok=True)
        tmp = MEMORY.with_name("part_memory.tmp.npz")
        np.savez(tmp, emb=self.mem_emb, labels=np.array(self.mem_labels))
        tmp.replace(MEMORY)

    def known_parts(self):
        return sorted(set(self.mem_labels))

    # --- the two skills ------------------------------------------------------------
    def identify(self):
        """Look at the camera. Returns a dict:
            sure     True if confident
            label    best guess
            guesses  up to 2 labels to ask about when not sure
            how      "taught" or "by name"
        Raises NoCamera, or RuntimeError if the model isn't loaded."""
        if not self.ready():
            raise RuntimeError(f"my vision model is {self.status}")
        with self._lock:
            rgb = self.camera.frame()
            e = self._embed(rgb)
            self.last = (time.monotonic(), e, rgb)

            # 1. parts Will taught me (best match per part)
            taught = []
            if self.mem_labels:
                sims = self.mem_emb @ e
                best = {}
                for s, l in zip(sims, self.mem_labels):
                    best[l] = max(best.get(l, -1.0), float(s))
                taught = sorted(best.items(), key=lambda kv: -kv[1])
                if taught[0][1] >= MEMORY_SURE:
                    return {"sure": True, "label": taught[0][0], "guesses": [taught[0][0]], "how": "taught",
                            "score": round(taught[0][1], 3)}

            # 2. parts I know by name
            sims = self.text @ e
            order = np.argsort(-sims)
            margin = float(sims[order[0]] - sims[order[1]])
            guesses = [self.labels[i] for i in order[:2]]
            if taught and taught[0][1] >= MEMORY_MAYBE:
                guesses = [taught[0][0]] + [g for g in guesses if g != taught[0][0]][:1]
            return {"sure": margin >= SURE_MARGIN and not (taught and taught[0][1] >= MEMORY_MAYBE),
                    "label": guesses[0], "guesses": guesses, "how": "by name", "score": round(margin, 3)}

    def remember(self, name):
        """Save a few frames of what's in front of the camera as `name`.
        Uses the last look too if it was in the last 2 minutes (that's the
        frame jim was unsure about). Returns how many examples it now has."""
        if not self.ready():
            raise RuntimeError(f"my vision model is {self.status}")
        name = name.strip()[:40]
        with self._lock:
            frames = []
            for _ in range(TEACH_FRAMES):
                rgb = self.camera.frame()
                frames.append((self._embed(rgb), rgb))
            # The frame jim was unsure about is the best example, but only if
            # it shows the same thing: the last look could have been a
            # different part (found in testing: an ultrasonic sensor got
            # saved as "my ESP32-C5").
            if self.last and time.monotonic() - self.last[0] < 120:
                mean = np.mean([f[0] for f in frames], axis=0)
                if float(self.last[1] @ (mean / np.linalg.norm(mean))) >= LAST_LOOK_SAME:
                    frames.append((self.last[1], self.last[2]))
            self.mem_emb = np.concatenate([self.mem_emb, np.stack([f[0] for f in frames])])
            self.mem_labels += [name] * len(frames)
            self._save_memory()
            self._save_photos(name, [f[1] for f in frames])
            return self.mem_labels.count(name)

    def forget(self, name):
        name = name.strip().lower()
        with self._lock:
            keep = [i for i, l in enumerate(self.mem_labels) if l.lower() != name]
            removed = len(self.mem_labels) - len(keep)
            self.mem_emb = self.mem_emb[keep]
            self.mem_labels = [self.mem_labels[i] for i in keep]
            self._save_memory()
        return removed

    def collect(self, label):
        """One labelled photo for the accuracy test (tools/collect_parts.py, via /snap):
        saved with its embedding under data/eval_photos/<label>/NN.jpg|.npy, plus jim's
        by-name guess for it. Doesn't touch the taught-part memory."""
        if not self.ready():
            raise RuntimeError(f"my vision model is {self.status}")
        from PIL import Image
        with self._lock:
            rgb = self.camera.frame()
            e = self._embed(rgb)
        d = APP_DATA / "eval_photos" / re.sub(r"[^A-Za-z0-9_-]+", "_", label.strip())
        d.mkdir(parents=True, exist_ok=True)
        n = len(list(d.glob("*.jpg")))
        Image.fromarray(rgb).save(d / f"{n:02d}.jpg", quality=92)
        np.save(d / f"{n:02d}.npy", e)
        (d / "label.txt").write_text(label.strip())
        sims = self.text @ e
        order = np.argsort(-sims)
        return {"file": f"{d.name}/{n:02d}.jpg", "top3": [self.labels[i] for i in order[:3]],
                "sims": [round(float(sims[i]), 3) for i in order[:3]],
                "margin": round(float(sims[order[0]] - sims[order[1]]), 4)}

    def _save_photos(self, name, frames):
        """Every taught frame is kept as a JPEG: this is the start of our own
        labelled dataset (for re-tuning thresholds or training a classifier)."""
        try:
            from PIL import Image
            d = PHOTOS / re.sub(r"[^A-Za-z0-9_-]+", "_", name)
            d.mkdir(parents=True, exist_ok=True)
            stamp = time.strftime("%Y%m%d-%H%M%S")
            for i, rgb in enumerate(frames):
                Image.fromarray(rgb).save(d / f"{stamp}_{i}.jpg", quality=90)
        except Exception as e:
            print(f"[vision] couldn't save photos: {e}", file=sys.stderr, flush=True)

    def describe(self):
        cam = "camera connected" if self.camera.connected() else "no camera"
        return f"Vision {self.status}, {cam}, {len(self.known_parts())} taught part(s)"

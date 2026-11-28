#!/usr/bin/env python3
"""Zero-shot part recognition benchmark: CLIP-style models on the UNO Q.

Runs inside the app's own Docker image on jim (Python 3.13, aarch64) with
onnxruntime, next to the running llama-server, so the numbers are what the
app would see:

    python vision_bench.py --models-dir /w/models --images /w/web_samples \
        --model mobileclip_s0:fp32 mobileclip_s0:int8 mobileclip_s2:int8 clip-vit-base-patch32:int8

For each model:
  1. text phase (separate process): embed every part phrase x template with
     the text encoder, average per part, save. jim would do this once,
     offline, so the text model's cost is not counted.
  2. vision phase (fresh process): load only the image encoder; record load
     time, memory (RSS) and time per image; classify every test image by
     cosine similarity to the part embeddings; top-1 / top-3 accuracy.

Results: results/<model>_<variant>.json plus a table on stdout.
"""

import argparse
import json
import os
import statistics
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from parts import PARTS, TEMPLATES  # noqa: E402


def rss_mb():
    for line in open("/proc/self/status"):
        if line.startswith("VmRSS:"):
            return int(line.split()[1]) / 1024
    return 0.0


def session(path, threads):
    import onnxruntime as ort
    so = ort.SessionOptions()
    so.intra_op_num_threads = threads
    so.inter_op_num_threads = 1
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    return ort.InferenceSession(str(path), so, providers=["CPUExecutionProvider"])


def pick_output(sess, want):
    names = [o.name for o in sess.get_outputs()]
    for n in names:
        if want in n:
            return n
    return names[0]


# --- preprocessing (per the model's preprocessor_config.json) -------------------

def load_pre(model_dir):
    return json.loads((model_dir / "preprocessor_config.json").read_text())


def preprocess(img, pre):
    from PIL import Image
    img = img.convert("RGB")
    short = pre["size"]["shortest_edge"]
    w, h = img.size
    s = short / min(w, h)
    resample = {2: Image.BILINEAR, 3: Image.BICUBIC}.get(pre.get("resample", 3), Image.BICUBIC)
    img = img.resize((max(short, round(w * s)), max(short, round(h * s))), resample)
    cw, ch = pre["crop_size"]["width"], pre["crop_size"]["height"]
    w, h = img.size
    left, top = (w - cw) // 2, (h - ch) // 2
    img = img.crop((left, top, left + cw, top + ch))
    x = np.asarray(img, dtype=np.float32) * pre.get("rescale_factor", 1 / 255)
    if pre.get("do_normalize"):
        x = (x - np.array(pre["image_mean"], np.float32)) / np.array(pre["image_std"], np.float32)
    return x.transpose(2, 0, 1)[None]          # 1 x 3 x H x W


# --- phases ----------------------------------------------------------------------

def text_phase(model_dir, out_path, threads):
    from tokenizers import Tokenizer
    tok = Tokenizer.from_file(str(model_dir / "tokenizer.json"))
    sess = session(model_dir / "onnx" / "text_model.onnx", threads)
    inputs = [i.name for i in sess.get_inputs()]
    out_name = pick_output(sess, "text_embeds")
    embs = []
    for label, phrases in PARTS:
        texts = [t.format(p) for p in phrases for t in TEMPLATES]
        # Pad with 0, NOT with the end-of-text token: these exports take the
        # text's embedding at argmax(input_ids), i.e. at the end-of-text token
        # (id 49407, the largest). Padding with 49407 made argmax land on the
        # padding, and every label came out ~0.99 similar to every other
        # (first run: 4-15% top-1, chance level).
        ids = np.zeros((len(texts), 77), dtype=np.int64)
        for i, t in enumerate(texts):
            e = tok.encode(t).ids[:77]
            ids[i, :len(e)] = e
        feed = {"input_ids": ids}
        if "attention_mask" in inputs:
            feed["attention_mask"] = (ids != 0).astype(np.int64)
        e = sess.run([out_name], feed)[0]
        e = e / np.linalg.norm(e, axis=1, keepdims=True)
        m = e.mean(0)
        embs.append(m / np.linalg.norm(m))
    np.save(out_path, np.stack(embs).astype(np.float32))
    print(json.dumps({"text_inputs": inputs, "text_output": out_name}))


def vision_phase(model_dir, variant, text_path, images_dir, threads):
    from PIL import Image
    pre = load_pre(model_dir)
    labels = [l for l, _ in PARTS]
    text = np.load(text_path)
    before = rss_mb()
    t0 = time.monotonic()
    fname = "vision_model.onnx" if variant == "fp32" else f"vision_model_{variant}.onnx"
    sess = session(model_dir / "onnx" / fname, threads)
    in_name = sess.get_inputs()[0].name
    out_name = pick_output(sess, "image_embeds")
    load_s = time.monotonic() - t0

    files = sorted(p for p in images_dir.rglob("*.jpg") if p.parent != images_dir)
    x0 = preprocess(Image.open(files[0]), pre)
    for _ in range(2):                                   # warm-up
        sess.run([out_name], {in_name: x0})
    times, pre_times, cases = [], [], []
    for f in files:
        truth = f.parent.name.replace("_", " ")
        t1 = time.monotonic()
        x = preprocess(Image.open(f), pre)
        t2 = time.monotonic()
        e = sess.run([out_name], {in_name: x})[0][0]
        t3 = time.monotonic()
        pre_times.append(t2 - t1)
        times.append(t3 - t2)
        e = e / np.linalg.norm(e)
        sims = text @ e
        order = np.argsort(-sims)
        top = [labels[i] for i in order[:3]]
        cases.append({"file": f"{f.parent.name}/{f.name}", "truth": truth, "top3": top,
                      "sims": [round(float(sims[i]), 3) for i in order[:3]],
                      "margin": round(float(sims[order[0]] - sims[order[1]]), 4)})
    after = rss_mb()
    n = len(cases)
    top1 = sum(c["top3"][0] == c["truth"] for c in cases)
    top3 = sum(c["truth"] in c["top3"] for c in cases)
    return {
        "variant": variant, "file_mb": round(os.path.getsize(model_dir / "onnx" / fname) / 2**20, 1),
        "threads": threads, "load_s": round(load_s, 2), "rss_added_mb": round(after - before),
        "rss_total_mb": round(after), "infer_ms_median": round(1000 * statistics.median(times)),
        "infer_ms_max": round(1000 * max(times)), "preprocess_ms_median": round(1000 * statistics.median(pre_times)),
        "n_images": n, "top1_pct": round(100 * top1 / n), "top3_pct": round(100 * top3 / n), "cases": cases,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--models-dir", type=Path, required=True)
    ap.add_argument("--images", type=Path, required=True)
    ap.add_argument("--model", nargs="+", required=True, help="repo:variant, e.g. mobileclip_s0:int8")
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--phase", choices=["all", "text", "vision"], default="all")
    ap.add_argument("--out", type=Path, default=HERE / "results")
    a = ap.parse_args()
    a.out.mkdir(exist_ok=True)

    if a.phase == "text":
        repo = a.model[0].split(":")[0]
        text_phase(a.models_dir / repo, a.out / f"text_{repo}.npy", a.threads)
        return
    if a.phase == "vision":
        repo, variant = a.model[0].split(":")
        r = vision_phase(a.models_dir / repo, variant, a.out / f"text_{repo}.npy", a.images, a.threads)
        r["model"] = repo
        (a.out / f"{repo}_{variant}_t{a.threads}.json").write_text(json.dumps(r, indent=1))
        print(json.dumps({k: v for k, v in r.items() if k != "cases"}))
        return

    # all: each phase in its own process so memory numbers aren't polluted
    rows = []
    for spec in a.model:
        repo = spec.split(":")[0]
        if not (a.out / f"text_{repo}.npy").exists():
            subprocess.run([sys.executable, __file__, "--phase", "text", "--model", spec,
                            "--models-dir", str(a.models_dir), "--images", str(a.images),
                            "--threads", str(a.threads), "--out", str(a.out)], check=True)
        p = subprocess.run([sys.executable, __file__, "--phase", "vision", "--model", spec,
                            "--models-dir", str(a.models_dir), "--images", str(a.images),
                            "--threads", str(a.threads), "--out", str(a.out)],
                           check=True, capture_output=True, text=True)
        row = json.loads(p.stdout.strip().splitlines()[-1])
        rows.append(row)
        print(json.dumps(row), flush=True)
    cols = ["model", "variant", "file_mb", "threads", "load_s", "rss_added_mb", "preprocess_ms_median",
            "infer_ms_median", "infer_ms_max", "n_images", "top1_pct", "top3_pct"]
    print("\n| " + " | ".join(cols) + " |\n|" + "---|" * len(cols))
    for r in rows:
        print("| " + " | ".join(str(r.get(c)) for c in cols) + " |")


if __name__ == "__main__":
    main()

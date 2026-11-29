"""Score part recognition on our own webcam photos (collected with tools/collect_parts.py).

Runs inside jim's app container (embeddings were saved next to each photo, so
this takes seconds):

  1. By name (zero-shot): parts on jim's list, top-1 / top-3, and the margin
     table that decides when jim is "sure".
  2. Taught (few-shot): for every part, k of its shots act as the "this is a
     ..." memory and the other shots are the questions. Random splits,
     repeated. Includes parts jim doesn't know by name.
  3. Thresholds: how similar a new shot is to its own part's taught shots vs.
     the best other part's, so MEMORY_SURE / MEMORY_MAYBE can be set from data.

Writes /app/data/eval_results.json and prints a summary.
"""
import json
import os
import random
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, "/app/python")
import vision  # noqa: E402

ROOT = Path(os.environ.get("EVAL_ROOT", "/app/data/eval_photos"))   # EVAL_ROOT: a test set elsewhere
v = vision.PartVision()                 # only for the text embeddings and labels; no model load needed
labels = v.labels

shots = {}                              # label -> [embedding]
for d in sorted(p for p in ROOT.iterdir() if p.is_dir()):
    lab = (d / "label.txt").read_text().strip() if (d / "label.txt").exists() else d.name
    embs = [np.load(f) for f in sorted(d.glob("*.npy"))]
    if embs:
        shots[lab] = embs
if len(shots) < 2:
    sys.exit("need photos of at least 2 parts (python tools/collect_parts.py)")
print(f"{sum(map(len, shots.values()))} photos of {len(shots)} parts: " +
      ", ".join(f"{k} ({len(e)})" for k, e in shots.items()))
out = {"parts": {k: len(e) for k, e in shots.items()}}

# 1. by name -------------------------------------------------------------------------------
named = {k: e for k, e in shots.items() if k in labels}
rows = []
for lab, embs in named.items():
    for e in embs:
        sims = v.text @ e
        order = np.argsort(-sims)
        rows.append({"truth": lab, "top3": [labels[i] for i in order[:3]],
                     "margin": float(sims[order[0]] - sims[order[1]])})
if rows:
    n = len(rows)
    top1 = sum(r["top3"][0] == r["truth"] for r in rows)
    top3 = sum(r["truth"] in r["top3"] for r in rows)
    print(f"\n1. BY NAME ({len(named)} parts on jim's list, {n} photos): top-1 {100*top1/n:.0f}%, top-3 {100*top3/n:.0f}%")
    for lab in named:
        rr = [r for r in rows if r["truth"] == lab]
        wrong = [r["top3"][0] for r in rr if r["top3"][0] != lab]
        print(f"   {lab:<20} {sum(r['top3'][0] == lab for r in rr)}/{len(rr)}"
              + (f"   (said: {', '.join(sorted(set(wrong)))})" if wrong else ""))
    print("   'sure' threshold: answer only if margin >= ...")
    table = []
    for thr in (0.0, 0.01, 0.02, 0.03, 0.04, 0.05):
        sel = [r for r in rows if r["margin"] >= thr]
        acc = sum(r["top3"][0] == r["truth"] for r in sel) / max(1, len(sel))
        table.append({"margin": thr, "answers_pct": round(100 * len(sel) / n), "correct_pct": round(100 * acc)})
        print(f"     {thr:.2f}: answers {100*len(sel)/n:3.0f}%, right when answering {100*acc:3.0f}%")
    out["by_name"] = {"photos": n, "top1_pct": round(100 * top1 / n), "top3_pct": round(100 * top3 / n),
                      "margin_table": table}
else:
    print("\n1. BY NAME: no photos of parts on jim's list")


# 2./3. taught ----------------------------------------------------------------------------
def taught_eval(k, splits=20, seed=0):
    rng = random.Random(seed)
    correct = total = 0
    same, other = [], []                 # best sim to own part's memory / best other part's
    for _ in range(splits):
        mem, queries = [], []
        for lab, embs in shots.items():
            if len(embs) <= k:
                continue
            idx = list(range(len(embs)))
            rng.shuffle(idx)
            mem += [(lab, embs[i]) for i in idx[:k]]
            queries += [(lab, embs[i]) for i in idx[k:]]
        m_lab = [l for l, _ in mem]
        m_emb = np.stack([e for _, e in mem])
        for lab, e in queries:
            s = m_emb @ e
            best = {}
            for l, x in zip(m_lab, s):
                best[l] = max(best.get(l, -1), float(x))
            pred = max(best, key=best.get)
            correct += pred == lab
            total += 1
            same.append(best.get(lab, -1))
            other.append(max(x for l, x in best.items() if l != lab))
    return correct, total, np.array(same), np.array(other)


print("\n2. TAUGHT (k shots of each part remembered, the rest asked; 20 random splits)")
out["taught"] = {}
for k in (1, 3):
    c, t, same, other = taught_eval(k)
    if not t:
        continue
    print(f"   k={k}: {100*c/t:.0f}% right ({t} questions)")
    out["taught"][f"k{k}"] = {"correct_pct": round(100 * c / t), "questions": t}
    if k == 3:
        print("\n3. THRESHOLDS (k=3): similarity of a new shot to ...")
        print(f"   its own part's taught shots:  median {np.median(same):.3f}, 10th percentile {np.percentile(same, 10):.3f}")
        print(f"   the closest OTHER part:       median {np.median(other):.3f}, 90th percentile {np.percentile(other, 90):.3f}")
        # 'sure' when best sim >= thr: pick the lowest thr where a confident answer is right >= 97% of the time
        cands = []
        for thr in np.arange(0.60, 0.96, 0.01):
            sure_right = int(((same >= thr) & (same > other)).sum())
            sure_wrong = int(((other >= thr) & (other > same)).sum())
            answered = sure_right + sure_wrong
            prec = sure_right / answered if answered else 1.0
            cands.append((round(float(thr), 2), prec, answered / len(same)))
        good = [c for c in cands if c[1] >= 0.97]
        sure = good[0] if good else cands[-1]
        # Precision among TAUGHT parts isn't enough: a part you never taught can be about as
        # similar to a taught one as the "closest other part" numbers above. Stay clear of that
        # range, or jim confidently names an untaught part after a taught one.
        floor = round(float(np.percentile(other, 90)) + 0.05, 2)
        if floor > sure[0]:
            match = [c for c in cands if c[0] >= floor]
            sure = match[0] if match else cands[-1]
        maybe = round(max(0.5, sure[0] - 0.10), 2)
        print(f"   -> MEMORY_SURE = {sure[0]} (right {100*sure[1]:.0f}% of the time it's sure; sure on {100*sure[2]:.0f}% of shots;"
              f" kept >= other-part 90th percentile + 0.05 = {floor})")
        print(f"   -> MEMORY_MAYBE = {maybe}   (now: {vision.MEMORY_SURE} / {vision.MEMORY_MAYBE})")
        out["thresholds"] = {"memory_sure": sure[0], "memory_maybe": maybe,
                             "same_median": round(float(np.median(same)), 3),
                             "other_median": round(float(np.median(other)), 3)}

Path("/app/data/eval_results.json").write_text(json.dumps(out, indent=1))
print("\nwrote /app/data/eval_results.json")

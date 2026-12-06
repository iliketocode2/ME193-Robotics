// Make the phone page's web examples: remote/site/eye/web_s0.json
//
// The phone recognises parts by name (labels_s0.json) and, on top of that, by how
// close the frame is to web photos of each part (eye.js: WEB_K, WEB_WEIGHT). This
// script turns the photos in vision/bench/web_train/ (fetch_web_train.py, minus the
// ones listed in web_train/rejected.txt) into MobileCLIP-S0 image embeddings, made
// exactly the way the phone makes them (fp16 weights, the same processor), and
// stores them as int8 (each row scaled to fill -127..127) in base64. Only these numbers ship, never the photos.
//
// Before writing, it scores the 73 test photos in vision/bench/web_samples/ with
// eye.js's own identify(), by name alone and with the new examples, and stops
// without writing if the examples make top-1 or top-3 worse, or if a test photo
// is a near-copy of a training photo (that would make the check meaningless).
//
// Needs Node 18+ and @huggingface/transformers 4.3.2 installed in the folder you
// run it from (not in this repo), plus Python on PATH to read parts.py:
//
//   mkdir labels-tmp && cd labels-tmp && npm init -y && npm i @huggingface/transformers@4.3.2
//   node "<project>/vision/make_web_examples.mjs"
//
// First run downloads vision_model_fp16.onnx (23 MB) from Hugging Face into ./models.

import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const TRAIN = path.join(HERE, "bench", "web_train");
const TEST = path.join(HERE, "bench", "web_samples");
const LABELS = path.join(ROOT, "remote", "site", "eye", "labels_s0.json");
const OUT = path.join(ROOT, "remote", "site", "eye", "web_s0.json");
const REPO = "Xenova/mobileclip_s0";
const NEAR_COPY = 0.93;          // cosine between a test and a training photo that counts as the same picture

const eye = await import(pathToFileURL(path.join(ROOT, "remote", "site", "eye.js")).href);
const req = createRequire(path.join(process.cwd(), "x.js"));
const tf = await import(pathToFileURL(req.resolve("@huggingface/transformers")).href);
tf.env.cacheDir = path.resolve("models");
tf.env.allowLocalModels = false;

const py = process.platform === "win32" ? "python" : "python3";
const P = JSON.parse(execFileSync(py, ["-c",
  "import json, sys; sys.path.insert(0, sys.argv[1]); import parts as p; print(json.dumps(p.LABELS))", HERE],
  { encoding: "utf8" }));
const L = JSON.parse(fs.readFileSync(LABELS, "utf8"));
if (JSON.stringify(L.parts) !== JSON.stringify(P)) throw new Error("labels_s0.json is out of date with parts.py: run make_phone_labels.mjs first");
const labels = { parts: L.parts, reject: L.reject, emb: L.emb.map(e => eye.unit(e)) };
const folderOf = label => label.replace(/ /g, "_");

const processor = await tf.AutoProcessor.from_pretrained(REPO);
const model = await tf.CLIPVisionModelWithProjection.from_pretrained(REPO, { dtype: eye.DTYPE, device: "cpu" });
async function embed(file) {
  let img = await tf.RawImage.read(file);
  if (img.channels === 4) img = img.rgb();
  const out = await model(await processor(img));
  return eye.unit(out.image_embeds.data);
}

// photos: [[part index, file]] for each folder named after a part
function photos(root, skip = new Set()) {
  const out = [];
  P.forEach((label, i) => {
    const d = path.join(root, folderOf(label));
    if (!fs.existsSync(d)) return;
    for (const f of fs.readdirSync(d).sort((a, b) => parseInt(a) - parseInt(b)))
      if (/\.(jpe?g|png)$/i.test(f) && !skip.has(`${folderOf(label)}/${f}`)) out.push([i, path.join(d, f), `${folderOf(label)}/${f}`]);
  });
  return out;
}

const rejectedFile = path.join(TRAIN, "rejected.txt");
const rejected = new Set(fs.existsSync(rejectedFile)
  ? fs.readFileSync(rejectedFile, "utf8").split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith("#")) : []);
const train = photos(TRAIN, rejected);
console.log(`training photos: ${train.length} (${rejected.size} rejected by eye)`);
const lab = [], embs = [];
for (const [i, f] of train) { lab.push(i); embs.push(await embed(f)); }

// int8, each row scaled so its largest value is 127 (the page re-normalises every row,
// so the scale needn't be stored), then read back with the page's own reader
const D = labels.emb[0].length;
const q = new Int8Array(embs.length * D);
embs.forEach((e, j) => {
  const k = 127 / Math.max(...e.map(Math.abs));
  e.forEach((x, i) => { q[j * D + i] = Math.round(x * k); });
});
const file = { model: REPO, dtype: eye.DTYPE, made_by: "vision/make_web_examples.mjs", parts: P, dim: D, q: "int8/row",
               photos: embs.length, sources: "vision/bench/web_train/manifest.json (local only)",
               lab, emb: Buffer.from(q.buffer).toString("base64") };
const web = eye.decodeWeb(JSON.parse(JSON.stringify(file)), labels);     // the page's own reader
const worst = Math.min(...web.emb.map((e, j) => eye.dot(e, embs[j])));
if (worst < 0.999) throw new Error(`int8 round trip lost too much (cosine ${worst})`);

// the check on the held-out test photos
const test = photos(TEST);
if (!test.length) {
  console.log("no test photos in vision/bench/web_samples (fetch_web_samples.py): skipping the check");
} else {
  let copies = [], score = { name: [0, 0, 0, 0], web: [0, 0, 0, 0] };   // top-1, top-3, sure & right, sure & wrong
  for (const [i, f, key] of test) {
    const e = await embed(f);
    embs.forEach((t, j) => { if (eye.dot(t, e) >= NEAR_COPY) copies.push(`${key} ~ ${train[j][2]}`); });
    for (const [k, w] of [["name", null], ["web", web]]) {
      const top3 = eye.rankParts(e, labels, w).slice(0, 3).map(x => x[1]);
      const r = eye.identify(e, labels, [], w);
      score[k][0] += top3[0] === i; score[k][1] += top3.includes(i);
      if (r.sure) score[k][r.label === P[i] ? 2 : 3]++;
    }
  }
  const pct = n => (100 * n / test.length).toFixed(1) + "%";
  for (const k of ["name", "web"])
    console.log(`${k === "name" ? "by name only " : "+ web photos "}: top-1 ${pct(score[k][0])}, top-3 ${pct(score[k][1])}, sure & right ${score[k][2]}, sure & wrong ${score[k][3]}  (${test.length} test photos)`);
  if (copies.length) throw new Error("test photos that are near-copies of training photos (add the training one to rejected.txt):\n  " + copies.join("\n  "));
  if (score.web[0] < score.name[0] || score.web[1] < score.name[1]) throw new Error("the web examples made the test score worse: not writing");
}
fs.writeFileSync(OUT, JSON.stringify(file));
console.log(`wrote ${path.relative(ROOT, OUT)} (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB, ${embs.length} photos)`);

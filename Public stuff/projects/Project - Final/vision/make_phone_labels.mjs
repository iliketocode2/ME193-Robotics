// Make the phone page's label embeddings: remote/site/eye/labels_s0.json
//
// The phone runs only MobileCLIP-S0's image encoder (eye.js). It compares each
// frame with text embeddings of the part names, made here once with the S0 text
// encoder (fp32) exactly the way vision/bench/vision_bench.py makes them:
// every phrase x template, token ids padded with 0 (NOT the end-of-text token),
// each phrase L2-normalised, averaged per part, normalised again.
//
// The 26 part rows must match vision/bench/results/text_mobileclip_s0.npy
// (cosine >= 0.999 each), or the script stops without writing anything. The
// reject rows (parts.py REJECT, "a photo of {}.") are made the same way.
//
// Needs Node 18+ and @huggingface/transformers 4.3.2 installed in the folder you
// run it from (not in this repo), plus Python on PATH to read parts.py:
//
//   mkdir labels-tmp && cd labels-tmp && npm init -y && npm i @huggingface/transformers@4.3.2
//   node "<project>/vision/make_phone_labels.mjs"
//
// First run downloads text_model.onnx (fp32) from Hugging Face into ./models.

import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const NPY = path.join(HERE, "bench", "results", "text_mobileclip_s0.npy");
const OUT = path.join(ROOT, "remote", "site", "eye", "labels_s0.json");
const REPO = "Xenova/mobileclip_s0";
const MIN_COS = 0.999;

// transformers.js from the current folder, so nothing gets installed in the repo
const req = createRequire(path.join(process.cwd(), "x.js"));
const tf = await import(pathToFileURL(req.resolve("@huggingface/transformers")).href);
tf.env.cacheDir = path.resolve("models");

// parts.py is the single source of the labels and phrases
const py = process.platform === "win32" ? "python" : "python3";
const P = JSON.parse(execFileSync(py, ["-c",
  "import json, sys; sys.path.insert(0, sys.argv[1]); import parts as p; " +
  "print(json.dumps({'parts': p.PARTS, 'templates': p.TEMPLATES, 'reject': p.REJECT, 'reject_template': p.REJECT_TEMPLATE}))",
  HERE], { encoding: "utf8" }));

function readNpy(file) {
  const b = fs.readFileSync(file);
  const major = b[6];
  const hl = major === 1 ? b.readUInt16LE(8) : b.readUInt32LE(8);
  const off = major === 1 ? 10 : 12;
  const hdr = b.subarray(off, off + hl).toString("latin1");
  if (!/'descr':\s*'<f4'/.test(hdr) || /'fortran_order':\s*True/.test(hdr)) throw new Error("unexpected npy header " + hdr);
  const shape = hdr.match(/'shape':\s*\(([^)]*)\)/)[1].split(",").filter(s => s.trim()).map(Number);
  const data = new Float32Array(b.buffer.slice(b.byteOffset + off + hl, b.byteOffset + b.length));
  return { shape, data };
}

const unit = v => { let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n); return v.map(x => x / n); };
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

const tokenizer = await tf.AutoTokenizer.from_pretrained(REPO);
const model = await tf.CLIPTextModelWithProjection.from_pretrained(REPO, { dtype: "fp32", device: "cpu" });

async function embedTexts(texts) {
  const L = 77;
  const ids = new BigInt64Array(texts.length * L);           // zeros = padding
  texts.forEach((t, i) => {
    const e = tokenizer.encode(t).slice(0, L);               // with start/end-of-text tokens
    e.forEach((id, j) => { ids[i * L + j] = BigInt(id); });
  });
  const input_ids = new tf.Tensor("int64", ids, [texts.length, L]);
  const feed = { input_ids };
  if (model.sessions?.model?.inputNames?.includes("attention_mask")) {
    feed.attention_mask = new tf.Tensor("int64", ids.map(x => (x !== 0n ? 1n : 0n)), [texts.length, L]);
  }
  const out = await model(feed);
  const E = out.text_embeds, D = E.dims[1];
  const rows = [];
  for (let i = 0; i < texts.length; i++) rows.push(unit(Array.from(E.data.slice(i * D, (i + 1) * D))));
  return rows;
}

async function labelEmbedding(phrases, templates) {
  const rows = await embedTexts(phrases.flatMap(p => templates.map(t => t.replace("{}", p))));
  const m = rows[0].map((_, j) => rows.reduce((s, r) => s + r[j], 0) / rows.length);
  return unit(m);
}

const ref = readNpy(NPY);
const [N, D] = ref.shape;
if (N !== P.parts.length) throw new Error(`${N} rows in ${NPY} but ${P.parts.length} parts in parts.py`);

const parts = [], emb = [];
let worst = 1;
for (let k = 0; k < N; k++) {
  const [label, phrases] = P.parts[k];
  const e = await labelEmbedding(phrases, P.templates);
  if (e.length !== D) throw new Error(`dim ${e.length} != ${D}`);
  const c = dot(e, ref.data.subarray(k * D, (k + 1) * D));
  worst = Math.min(worst, c);
  console.log(`${c.toFixed(5)}  ${label}`);
  if (!(c >= MIN_COS)) throw new Error(`"${label}": cosine ${c} with the bench embedding is below ${MIN_COS}; not writing ${OUT}`);
  parts.push(label); emb.push(e);
}
console.log(`all ${N} part rows match the bench (worst cosine ${worst.toFixed(5)})`);

const reject = [];
for (const r of P.reject) { reject.push(r); emb.push(await labelEmbedding([r], [P.reject_template])); }

// Sanity: a reject row should not be a near-copy of a part row.
for (let i = 0; i < reject.length; i++) {
  let best = -1, who = "";
  for (let k = 0; k < N; k++) { const c = dot(emb[N + i], emb[k]); if (c > best) { best = c; who = parts[k]; } }
  console.log(`reject "${reject[i]}": closest part "${who}" ${best.toFixed(3)}`);
}

const round = v => v.map(x => Math.round(x * 1e4) / 1e4);
const json = { model: REPO + " text_model.onnx fp32", dim: D, parts, reject, emb: emb.map(round) };
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(json));
console.log(`wrote ${OUT} (${parts.length} parts + ${reject.length} reject, ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB)`);

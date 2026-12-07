// Checks for the phone page's web examples (eye.js + eye/web_s0.json). No packages needed:
//
//   node tests/test_eye_web.mjs        (from the "Project - Final" folder, Node 18+)
//
// The accuracy check itself (73 held-out photos, needs the model) is in
// vision/make_web_examples.mjs, which refuses to write web_s0.json if it got worse.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SITE = path.join(ROOT, "remote", "site");
const E = await import(pathToFileURL(path.join(SITE, "eye.js")).href);
let n = 0;
const ok = s => { n++; console.log("ok -", s); };

const L = JSON.parse(fs.readFileSync(path.join(SITE, "eye", "labels_s0.json"), "utf8"));
const labels = { parts: L.parts, reject: L.reject, emb: L.emb.map(e => E.unit(e)) };
const J = JSON.parse(fs.readFileSync(path.join(SITE, "eye", "web_s0.json"), "utf8"));
const P = labels.parts.length;

// ---- the file --------------------------------------------------------------------------
const web = E.decodeWeb(J, labels);
assert.equal(web.emb.length, J.photos);
assert.equal(web.emb.length, J.lab.length);
const count = new Array(P).fill(0); for (const c of web.lab) count[c]++;
assert.ok(Math.min(...count) >= E.WEB_K);
ok(`web_s0.json decodes: ${web.emb.length} photos, ${Math.min(...count)}-${Math.max(...count)} per part, all ${P} parts`);
for (const e of web.emb) assert.ok(Math.abs(E.dot(e, e) - 1) < 1e-5);
ok("every web photo is unit length after decoding");
assert.equal(J.dtype, E.DTYPE);
ok(`made with the same weights the phone runs (${J.dtype})`);
assert.ok(fs.statSync(path.join(SITE, "eye", "web_s0.json")).size < 300 * 1024);
ok("file stays small for a phone (< 300 KB)");

// ---- decodeWeb refuses files that don't fit ------------------------------------------------
const bad = (patch, why, msg) => {
  assert.throws(() => E.decodeWeb({ ...J, ...patch }, labels), msg);
  ok("refused: " + why);
};
bad({ parts: [...J.parts].reverse() }, "part names in another order", /other part names/);
bad({ parts: J.parts.slice(1) }, "fewer part names", /other part names/);
bad({ q: "int8/127" }, "unknown number format", /wrong format/);
bad({ dim: 256 }, "wrong embedding size", /wrong format/);
bad({ emb: J.emb.slice(0, -100) }, "truncated embeddings", /truncated/);
bad({ lab: J.lab.map((c, i) => (i === 0 ? P : c)) }, "a label out of range", /bad label/);
bad({ lab: J.lab.map((c, i) => (i === 0 ? 1.5 : c)) }, "a label that isn't an integer", /bad label/);
{ // keep only 2 photos of part 0
  const keep = []; let seen = 0;
  J.lab.forEach((c, i) => { if (c !== 0 || seen++ < 2) keep.push(i); });
  const D = J.dim, raw = Buffer.from(J.emb, "base64");
  const emb = Buffer.concat(keep.map(i => raw.subarray(i * D, (i + 1) * D))).toString("base64");
  bad({ lab: keep.map(i => J.lab[i]), emb, photos: keep.length }, `a part with fewer than WEB_K=${E.WEB_K} photos`, /only 2 photo/);
}
assert.throws(() => E.decodeWeb(null, labels)); ok("refused: no file at all");

// ---- recognition with web examples ------------------------------------------------------------
// Each web photo, with its own copy left out, should still mostly land on its own part.
let right = 0;
for (let j = 0; j < web.emb.length; j++) {
  const others = { lab: web.lab.filter((_, i) => i !== j), emb: web.emb.filter((_, i) => i !== j) };
  if (E.rankParts(web.emb[j], labels, others)[0][1] === web.lab[j]) right++;
}
const acc = right / web.emb.length;
assert.ok(acc >= 0.80, `leave-one-out top-1 ${acc}`);
ok(`leave-one-out on the web photos: ${(100 * acc).toFixed(1)}% top-1 (names alone get ~69%)`);

// Without web examples, identify() is exactly what it was (the old code, written out here).
function oldIdentify(emb) {
  const r3 = x => Math.round(x * 1000) / 1000;
  const sims = labels.emb.map((e, i) => [E.dot(e, emb), i]);
  const parts = sims.slice(0, P).sort((a, b) => b[0] - a[0]);
  const rejectTop = sims.slice(P).reduce((m, x) => Math.max(m, x[0]), -Infinity);
  const top = parts[0][0], margin = top - parts[1][0];
  if (rejectTop > top || top < E.FLOOR) return { sure: false, label: "", guesses: [], how: "nothing", score: r3(margin) };
  const guesses = parts.slice(0, 2).map(x => labels.parts[x[1]]);
  return { sure: margin >= E.SURE_MARGIN, label: guesses[0], guesses, how: "by name", score: r3(margin) };
}
const frames = [...web.emb.slice(0, 60), ...labels.emb.slice(P)];      // parts, and "not a part" frames
let nothings = 0;
for (const f of frames) {
  const a = E.identify(f, labels, []);
  assert.deepEqual(a, oldIdentify(f));
  if (a.how === "nothing") nothings++;
  const r = E.rankParts(f, labels, null);
  const byName = labels.emb.slice(0, P).map((e, i) => [E.dot(e, f), i]).sort((x, y) => y[0] - x[0]);
  assert.deepEqual(r.map(x => x[1]), byName.map(x => x[1]));
}
assert.ok(nothings > 0);
ok(`web = null gives the old ranking and answers (${frames.length} frames, ${nothings} of them "nothing")`);

// "Nothing there" is decided by names only: a frame that matches "an empty hand" best
// stays "nothing" even if it also looks like some web photos.
const hand = labels.emb[P + labels.reject.indexOf("an empty hand")];
const mixed = E.unit(hand.map((x, i) => x + 0.3 * web.emb[0][i]));
const byName = E.identify(mixed, labels, []);
const withWeb = E.identify(mixed, labels, [], web);
assert.equal(byName.how, "nothing"); assert.equal(withWeb.how, "nothing");
assert.equal(withWeb.score, byName.score);
ok(`the web photos don't change "nothing there", nor its score`);
{
  const empty = E.identify(hand, labels, [], web);
  assert.equal(empty.how, "nothing"); assert.equal(empty.sure, false);
  ok("a pure 'empty hand' frame is still nothing with web examples");
}

// A part you taught still wins over everything.
{
  const f = web.emb[5];
  const r = E.identify(f, labels, [{ label: "my special widget", emb: f }], web);
  assert.equal(r.how, "taught"); assert.equal(r.label, "my special widget"); assert.equal(r.sure, true);
  ok("a taught part beats the web examples");
  // a frame at exactly 0.80 similarity to the taught photo (between MAYBE and SURE)
  const g = web.emb[200], gf = E.dot(g, f);
  const orth = E.unit(g.map((x, i) => x - gf * f[i]));
  const near = E.unit(f.map((x, i) => 0.8 * x + 0.6 * orth[i]));
  const s = E.dot(near, f);
  assert.ok(s >= E.MEMORY_MAYBE && s < E.MEMORY_SURE);
  const m = E.identify(near, labels, [{ label: "my special widget", emb: f }], web);
  assert.equal(m.guesses[0], "my special widget"); assert.equal(m.sure, false);
  ok(`a "maybe" taught part (similarity ${s.toFixed(2)}) goes first and makes it a question`);
}

// Two or more taught parts: taught photos built at exact similarities to one frame q.
{
  const q = web.emb[10];
  const perp = (v, ...against) => {
    let x = Float32Array.from(v);
    for (const a of against) { const d = E.dot(x, a); x = x.map((y, i) => y - d * a[i]); }
    return E.unit(x);
  };
  const w1 = perp(web.emb[100], q), w2 = perp(web.emb[200], q, w1), w3 = perp(web.emb[250], q, w1, w2);
  const at = (s, w) => E.unit(q.map((x, i) => s * x + Math.sqrt(1 - s * s) * w[i]));
  const near = (a, b) => Math.abs(a - b) < 1e-4;

  const tr = E.taughtRank(q, [{ label: "Servo", emb: at(0.80, w1) }, { label: "servo", emb: at(0.84, w2) },
                               { label: "Gear", emb: at(0.70, w3) }]);
  assert.equal(tr.length, 2); assert.equal(tr[0][0], "servo"); assert.ok(near(tr[0][1], 0.84));
  assert.equal(tr[1][0], "Gear"); assert.ok(near(tr[1][1], 0.70));
  ok("taughtRank: best photo per case-insensitive label, best first");

  const pair = E.identify(q, labels, [{ label: "red gear", emb: at(0.84, w1) }, { label: "blue gear", emb: at(0.83, w2) }], web);
  assert.equal(pair.how, "taught"); assert.equal(pair.sure, false); assert.equal(pair.label, "red gear");
  assert.deepEqual(pair.guesses, ["red gear", "blue gear"]); assert.equal(pair.score, 0.84);
  const low = E.identify(q, labels, [{ label: "red gear", emb: at(0.78, w1) }, { label: "blue gear", emb: at(0.77, w2) }], web);
  assert.equal(low.sure, false); assert.deepEqual(low.guesses, ["red gear", "blue gear"]);
  ok("two close taught parts (0.84/0.83 and 0.78/0.77): unsure, asks between the two taught labels");

  const clear = E.identify(q, labels, [{ label: "red gear", emb: at(0.90, w1) }, { label: "blue gear", emb: at(0.80, w2) }], web);
  assert.equal(clear.how, "taught"); assert.equal(clear.sure, true);
  assert.equal(clear.label, "red gear"); assert.deepEqual(clear.guesses, ["red gear"]);
  ok("a clear taught winner (0.90 vs 0.80): sure");

  const one = E.identify(q, labels, [{ label: "red gear", emb: at(0.85, w1) }], web);
  assert.equal(one.how, "taught"); assert.equal(one.sure, true); assert.equal(one.label, "red gear");
  ok("a single taught part above MEMORY_SURE: sure");

  const behind = E.identify(q, labels, [{ label: "red gear", emb: at(0.80, w1) }, { label: "blue gear", emb: at(0.60, w2) }], web);
  assert.equal(behind.how, "by name"); assert.equal(behind.sure, false); assert.equal(behind.guesses[0], "red gear");
  assert.ok(labels.parts.includes(behind.guesses[1]));
  ok("one 'maybe' taught part with the other far behind: still taught first, by-name part second");
}

// "Sure" uses the wider margin when web examples are on.
{
  let checked = 0;
  for (const f of web.emb) {
    const r = E.identify(f, labels, [], web);
    if (r.how !== "by name") continue;
    const rk = E.rankParts(f, labels, web);
    assert.equal(r.sure, rk[0][0] - rk[1][0] >= E.WEB_SURE_MARGIN);
    assert.equal(r.label, labels.parts[rk[0][1]]);
    checked++;
  }
  assert.ok(checked > 100);
  ok(`sure <=> margin >= WEB_SURE_MARGIN (${E.WEB_SURE_MARGIN}) and the label is the top part, on ${checked} photos`);
}

// webScores: the mean of the K best per part.
{
  const f = web.emb[0], s = E.webScores(f, web, P);
  for (let c = 0; c < P; c++) {
    const sims = web.emb.filter((_, j) => web.lab[j] === c).map(e => E.dot(e, f)).sort((a, b) => b - a).slice(0, E.WEB_K);
    assert.ok(Math.abs(s[c] - sims.reduce((a, b) => a + b, 0) / sims.length) < 1e-6);
  }
  ok("webScores = mean of the WEB_K closest photos of each part");
}

// toModelInput: RGBA canvas pixels -> [1,3,H,W] in 0..1, channels planar (R plane, G, B),
// alpha dropped. (Matched exactly against transformers.js's MobileCLIP processor, max
// difference 0, when eye.js stopped using transformers.js.)
{
  const rgba = new Uint8ClampedArray([255, 0, 51, 9, 0, 102, 255, 9, 10, 20, 30, 9, 0, 0, 0, 9]);   // 2x2
  const x = E.toModelInput(rgba, 2);
  const want = [1, 0, 10 / 255, 0, 0, 102 / 255, 20 / 255, 0, 51 / 255, 1, 30 / 255, 0];
  assert.equal(x.length, 12);
  want.forEach((w, i) => assert.ok(Math.abs(x[i] - w) < 1e-7, `index ${i}`));
  ok("toModelInput: planar RGB / 255, alpha dropped");
}

console.log(`\n${n} checks passed`);

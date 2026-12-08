// Tests for the Jim Remote page's Dec 7 changes, no browser and no packages:
//  * demo.js: ?demo=car|arm plans have the shape showPlan / stl.js / assembly.js read
//  * arpose.js markerPageSize: marker.html stores the size only when ?mm is given
//  * ar.js: flattenShells, ScreenWake (wake lock while AR is open)
//  * preview.js: fitDistance, dragTurn, clampZoom
//  * eye.js: the vision model loads lazily (not when the camera starts for AR), waits
//    for the page's gate (jim's voice) and is held while AR is open; getUserMedia is
//    called synchronously inside start() (iOS tap rule)
//  * index.html: the inline module parses (node --check) and never publishes in demo mode
//   node tests/test_phone_page.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..", "remote", "site");
const imp = (f) => import(pathToFileURL(join(SITE, f)).href);

let passed = 0, failed = 0;
async function ok(name, f) {
  try { await f(); passed++; console.log(`ok - ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e && e.stack || e).split("\n").slice(0, 5).join("\n     ")}`); }
}

const STL = await imp("stl.js");
const A = await imp("assembly.js");
const D = await imp("demo.js");
const P = await imp("arpose.js");
const AR = await imp("ar.js");
const PV = await imp("preview.js");

// ── demo plans ──────────────────────────────────────────────────────────────
await ok("demo: ?demo= picks the plan", () => {
  assert.equal(D.demoKind(""), null);
  assert.equal(D.demoKind("?debug=1"), null);
  assert.equal(D.demoKind("?demo=car"), "car");
  assert.equal(D.demoKind("?demo=1"), "car");
  assert.equal(D.demoKind("?demo="), "car");
  assert.equal(D.demoKind("?demo=ARM&debug=1"), "arm");
  assert.equal(D.demoKind("?demo=rocket"), null);
  assert.equal(D.demoPlan("rocket"), null);
  const a = D.demoPlan("car"), b = D.demoPlan("car");
  a.goal = "changed";
  assert.notEqual(b.goal, "changed", "demoPlan returns a copy");
});

for (const kind of ["car", "arm"]) {
  await ok(`demo ${kind}: the shape build_plans.make_plan() publishes`, () => {
    const p = D.demoPlan(kind);
    assert.deepEqual(Object.keys(p).sort(), ["code", "goal", "have", "need", "steps", "stl", "summary", "wiring"]);
    assert.ok(typeof p.goal === "string" && p.goal.length > 5);
    assert.ok(typeof p.summary === "string" && p.summary.length > 20 && p.summary.length <= 300);
    for (const k of ["have", "need", "steps"]) assert.ok(Array.isArray(p[k]) && p[k].every((x) => typeof x === "string"), k);
    assert.ok(p.steps.length >= 3 && p.steps.length <= 8);
    assert.ok(Array.isArray(p.wiring) && p.wiring.length >= 3);
    for (const w of p.wiring) assert.ok(typeof w.from === "string" && typeof w.to === "string", JSON.stringify(w));
    assert.ok(p.code && typeof p.code.text === "string" && p.code.text.length > 100 && p.code.filename && p.code.language);
    assert.ok(Array.isArray(p.stl) && p.stl.length >= 1);
  });
  await ok(`demo ${kind}: every part is a stl.js part, its params are already clamped, and prepare() makes it`, () => {
    for (const s of D.demoPlan(kind).stl) {
      assert.ok(Object.hasOwn(STL.LIMITS, s.name), `unknown part ${s.name}`);
      assert.equal(s.file, `cad/${s.name}.stl`);
      assert.ok(typeof s.why === "string" && s.why.length > 5);
      assert.deepEqual(STL.clampParams(s.name, s.params), s.params, `${s.name} params out of range`);
      const r = STL.prepare(s);
      assert.ok(r.ok, `${s.name}: ${r.error}`);
      assert.ok(r.kb > 0 && r.triangles > 12 && r.label === STL.describe(s.name, s.params));
      const part = STL.buildPart(s.name, s.params);
      assert.ok(part.shells.length && part.shells.every((sh) => sh.length % 9 === 0));
    }
  });
  await ok(`demo ${kind}: the AR view can show it (assembly.js)`, () => {
    const p = D.demoPlan(kind);
    const items = A.assemble(p);
    assert.ok(items.length >= (kind === "car" ? 8 : 3), `${items.length} pieces`);
    assert.ok(items.some((i) => i.printed));
    if (kind === "arm") assert.ok(items.some((i) => i.wave), "the arm waves");
    if (kind === "car") assert.ok(items.find((i) => i.label === "caster"));
  });
}
await ok("demo: the car plan uses the plate size it asked for (10 x 6)", () => {
  const plate = D.demoPlan("car").stl.find((s) => s.name === "chassis_plate");
  assert.equal(plate.params.nx, 10); assert.equal(plate.params.ny, 6);
});

// ── marker.html ─────────────────────────────────────────────────────────────
await ok("marker page: stores the size only when ?mm is given", () => {
  assert.deepEqual(P.markerPageSize("", null), { mm: P.MARKER_MM, store: false });
  assert.deepEqual(P.markerPageSize("?mm=150", null), { mm: 150, store: true });
  assert.deepEqual(P.markerPageSize("?mm=150", "80"), { mm: 150, store: true });
  // no ?mm: draw what the AR view uses, store nothing (the old page wrote 80 on every load)
  assert.deepEqual(P.markerPageSize("", "120"), { mm: 120, store: false });
  assert.deepEqual(P.markerPageSize("?x=1", "95.5"), { mm: 95.5, store: false });
  // bad values: ignored
  assert.deepEqual(P.markerPageSize("?mm=abc", null), { mm: P.MARKER_MM, store: false });
  assert.deepEqual(P.markerPageSize("?mm=", "120"), { mm: 120, store: false });
  assert.deepEqual(P.markerPageSize("?mm=5", null), { mm: P.MARKER_MM, store: false });
  assert.deepEqual(P.markerPageSize("?mm=900", "70"), { mm: 70, store: false });
  assert.deepEqual(P.markerPageSize("", "junk"), { mm: P.MARKER_MM, store: false });
  assert.deepEqual(P.markerPageSize("", "5000"), { mm: P.MARKER_MM, store: false });
});
await ok("marker.html: writes jimMarkerMm only under `if (store)`", () => {
  const html = fs.readFileSync(join(SITE, "marker.html"), "utf8");
  const writes = html.split("\n").filter((l) => l.includes("setItem(\"jimMarkerMm\""));
  assert.equal(writes.length, 1);
  assert.match(writes[0], /if \(store\)/);
  assert.match(html, /markerPageSize\(location\.search, stored\)/);
});

// ── ar.js helpers ───────────────────────────────────────────────────────────
await ok("flattenShells: shells concatenated in order", () => {
  const out = AR.flattenShells([new Float32Array([1, 2, 3]), new Float32Array([]), new Float32Array([4, 5, 6, 7, 8, 9])]);
  assert.deepEqual([...out], [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const part = STL.buildPart("tt_motor_mount", {});
  assert.equal(AR.flattenShells(part.shells).length, part.shells.reduce((c, s) => c + s.length, 0));
});
await ok("shellsGeometry: one position attribute, normals computed (fake three)", () => {
  const calls = [];
  const three = {
    BufferAttribute: class { constructor(a, n) { this.array = a; this.itemSize = n; } },
    BufferGeometry: class { setAttribute(k, v) { calls.push(k); this[k] = v; } computeVertexNormals() { calls.push("normals"); } },
  };
  const g = AR.shellsGeometry(three, [new Float32Array(9), new Float32Array(9)]);
  assert.deepEqual(calls, ["position", "normals"]);
  assert.equal(g.position.array.length, 18); assert.equal(g.position.itemSize, 3);
});

function fakeDoc() {
  const ls = new Map();
  return { visibilityState: "visible",
    addEventListener(t, f) { ls.set(t, f); }, removeEventListener(t, f) { if (ls.get(t) === f) ls.delete(t); },
    fire(t) { ls.get(t)?.(); }, has(t) { return ls.has(t); } };
}
function fakeWakeNav() {
  const nav = { requests: 0, locks: [], wakeLock: { request: async (type) => {
    assert.equal(type, "screen");
    nav.requests++;
    const l = { released: false, release: async () => { l.released = true; } };
    nav.locks.push(l); return l;
  } } };
  return nav;
}
const tick = () => new Promise((r) => setTimeout(r, 0));

await ok("ScreenWake: lock on open, released on close, asked again when the page comes back", async () => {
  const nav = fakeWakeNav(), doc = fakeDoc();
  const w = new AR.ScreenWake(nav, doc);
  w.start(); await tick();
  assert.equal(nav.requests, 1); assert.ok(doc.has("visibilitychange"));
  w.start(); await tick();
  assert.equal(nav.requests, 1, "a second start doesn't ask twice");
  // the browser drops the lock when the page is hidden; visible again -> a new one
  nav.locks[0].released = true; doc.visibilityState = "hidden"; doc.fire("visibilitychange"); await tick();
  assert.equal(nav.requests, 1, "not while hidden");
  doc.visibilityState = "visible"; doc.fire("visibilitychange"); await tick();
  assert.equal(nav.requests, 2);
  doc.fire("visibilitychange"); await tick();
  assert.equal(nav.requests, 2, "still held: no new request");
  w.stop(); await tick();
  assert.ok(nav.locks[1].released, "released on close");
  assert.ok(!doc.has("visibilitychange"), "listener removed");
  doc.fire("visibilitychange"); await tick();
  assert.equal(nav.requests, 2);
});
await ok("ScreenWake: closed while the request is pending -> the late lock is released", async () => {
  let resolve; const lock = { released: false, release: async () => { lock.released = true; } };
  const nav = { wakeLock: { request: () => new Promise((r) => { resolve = r; }) } };
  const w = new AR.ScreenWake(nav, fakeDoc());
  w.start(); w.stop(); resolve(lock); await tick(); await tick();
  assert.ok(lock.released);
});
await ok("ScreenWake: no API, or a refusal -> silent", async () => {
  const logs = [];
  for (const nav of [{}, undefined, { wakeLock: { request: async () => { throw Object.assign(new Error("no"), { name: "NotAllowedError" }); } } }]) {
    const w = new AR.ScreenWake(nav, fakeDoc(), (s) => logs.push(s));
    w.start(); await tick(); w.stop(); await tick();
  }
  assert.deepEqual(logs, ["wake lock: NotAllowedError"]);
});
await ok("ar.js: open() starts the camera before anything async, and wake lock + model hold hooks are wired", () => {
  const src = fs.readFileSync(join(SITE, "ar.js"), "utf8");
  const open = src.slice(src.indexOf("  open(plan) {"), src.indexOf("  cameraNote() {"));
  const iCam = open.indexOf("this.ensureCamera()"), iLibs = open.indexOf("loadLibs()");
  assert.ok(iCam > 0 && iLibs > iCam, "ensureCamera() runs in the tap, before loading libraries");
  assert.ok(open.includes("this.wakeLock.start()") && open.includes("this.onOpen()"));
  const close = src.slice(src.indexOf("  close() {"));
  assert.ok(close.includes("this.wakeLock.stop()") && close.includes("this.onClose()"));
});

// ── Dec 7 review fixes ──────────────────────────────────────────────────────
await ok("ScreenWake: close + reopen while the first request is pending leaves exactly one lock, released on close", async () => {
  const made = [];
  const nav = { wakeLock: { request: () => new Promise((r) => setTimeout(() => {
    const l = { released: false, release: async () => { l.released = true; } }; made.push(l); r(l); }, 20)) } };
  const w = new AR.ScreenWake(nav, fakeDoc());
  w.start(); w.stop(); w.start();                    // the reviewer's wake.mjs repro
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(made.length, 2);
  assert.equal(made.filter((l) => !l.released).length, 1, "one lock held while open");
  assert.equal(w.lock, made[1]);
  w.stop(); await tick(); await tick();
  assert.equal(made.filter((l) => !l.released).length, 0, "no lock left after close");
});
await ok("ScreenWake: a request that finishes after a newer one is released (out of order)", async () => {
  const pend = [];
  const nav = { wakeLock: { request: () => new Promise((r) => pend.push(r)) } };
  const mk = () => { const l = { released: false, release: async () => { l.released = true; } }; return l; };
  const w = new AR.ScreenWake(nav, fakeDoc());
  w.start(); w.request();                            // e.g. a visibilitychange while the first is pending
  const a = mk(), b = mk();
  pend[1](b); await tick(); pend[0](a); await tick(); await tick();
  assert.ok(a.released && !b.released && w.lock === b);
  w.stop(); await tick(); await tick();
  assert.ok(b.released);
});
await ok("ar.js cameraNote: camera permission denied -> 'Camera blocked' (not 'Waiting...' forever)", () => {
  const note = (st, video = { readyState: 0, videoWidth: 0 }) => {
    globalThis.jimEye = st ? { state: () => st } : undefined;
    try { return AR.ARView.prototype.cameraNote.call({ camera_: "started", video }); } finally { delete globalThis.jimEye; }
  };
  assert.equal(note({ camera: "error", note: "camera blocked: allow it in Settings → Safari → Camera, then reload" }),
               "Camera blocked — allow it in Settings › Safari › Camera. ");
  assert.match(note({ camera: "error", note: "camera failed: NotReadableError" }), /didn't start \(camera failed: NotReadableError\)/);
  assert.equal(note({ camera: "starting", note: "" }), "Waiting for the camera... ");
  assert.equal(note(null), "Waiting for the camera... ");
  assert.equal(note({ camera: "live", note: "" }, { readyState: 4, videoWidth: 640 }), "");
});
await ok("demo.js: the header points at the test that exists", () => {
  const src = fs.readFileSync(join(SITE, "demo.js"), "utf8");
  assert.ok(!src.includes("test_demo.mjs") && src.includes("tests/test_phone_page.mjs"));
});

// ── preview.js helpers ──────────────────────────────────────────────────────
await ok("preview: the whole part fits the view", () => {
  for (const r of [5, 40, 120]) {
    const d = PV.fitDistance(r, 35);
    const half = Math.asin(r / d) * 180 / Math.PI;               // the sphere's half-angle seen from d
    assert.ok(half < 35 / 2 && half > 35 / 2 * 0.6, `r ${r}: ${half.toFixed(1)} deg`);
  }
  assert.ok(Number.isFinite(PV.fitDistance(0)) && Number.isFinite(PV.fitDistance(NaN)));
  for (const s of D.demoPlan("car").stl.concat(D.demoPlan("arm").stl)) {
    const [x, y, z] = STL.buildPart(s.name, s.params).want;
    const d = PV.fitDistance(Math.hypot(x, y, z) / 2);
    assert.ok(d > 0 && d < 5000, `${s.name}: camera at ${d} must be inside the far plane`);
  }
});
await ok("preview: drag turns, pitch stops short of the poles, zoom is clamped", () => {
  const v = PV.dragTurn({ yaw: 0, pitch: 0, zoom: 1 }, 100, 0);
  assert.ok(near(v.yaw, 1) && v.pitch === 0 && v.zoom === 1);
  assert.ok(PV.dragTurn({ yaw: 0, pitch: 0, zoom: 1 }, 0, 10000).pitch < Math.PI / 2);
  assert.ok(PV.dragTurn({ yaw: 0, pitch: 0, zoom: 1 }, 0, -10000).pitch > -Math.PI / 2);
  assert.equal(PV.clampZoom(100), 4); assert.equal(PV.clampZoom(0), 0.4); assert.equal(PV.clampZoom(2), 2);
});
function near(a, b, t = 1e-9) { return Math.abs(a - b) <= t; }
await ok("preview.js: three.js loads only inside openPreview (on the tap) and is freed on close", () => {
  const src = fs.readFileSync(join(SITE, "preview.js"), "utf8");
  const top = src.slice(0, src.indexOf("export async function openPreview"));
  assert.ok(!/loadThree\(\)/.test(top), "no three.js load at import time");
  assert.ok(/await loadThree\(\)/.test(src));
  for (const s of ["renderer.dispose()", "forceContextLoss", "geo?.dispose()", "box.remove()"]) assert.ok(src.includes(s), s);
});

// ── eye.js: lazy vision model ───────────────────────────────────────────────
// A fake browser just big enough for eye.js's camera and request path.
const win = new EventTarget();
win.dbgLines = []; win.dbg = (s) => win.dbgLines.push(s);
globalThis.window = win;
globalThis.document = { visibilityState: "visible", addEventListener() {},
  createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {},
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) }) }) };
let gum = 0;
const track = { readyState: "live", muted: false, stop() {}, onended: null };
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "node", mediaDevices: {
  getUserMedia: async () => { gum++; return { getVideoTracks: () => [track], getTracks: () => [track] }; } } } });
const video = { readyState: 4, videoWidth: 640, videoHeight: 480, srcObject: null, play: async () => {} };
const E = await imp("eye.js");
const eye = win.jimEye;

await ok("eye: the AR camera (model: false) starts the camera synchronously and never loads the model", async () => {
  let gates = 0;
  eye.setModelGate(() => { gates++; return new Promise(() => {}); });     // a voice that never finishes
  const p = eye.start({ video, model: false });
  assert.equal(gum, 1, "getUserMedia called inside start(), before any await (iOS tap rule)");
  await p; await tick();
  assert.equal(eye.state().camera, "live");
  assert.equal(eye.state().model, "idle");
  assert.equal(gates, 0, "the model load never even started");
  assert.ok(!win.dbgLines.some((l) => l.includes("loading the vision model")));
  eye.stop();
});

const KEY = "test camera key";
const TOPIC = "ME193/q/test/eye/req";
async function lookRequest() {
  const key = await E.deriveKey(KEY);
  const id = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return { id, bytes: await E.seal(key, TOPIC, { v: 1, id, t: Date.now(), op: "look", photo: "no" }) };
}
async function ask() {
  const key = await E.deriveKey(KEY);
  const { id, bytes } = await lookRequest();
  const answers = [];
  await eye.handle(bytes, TOPIC, (t, b) => answers.push([t, b]));
  for (let i = 0; i < 100 && !answers.length; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(answers.length, 1, "one answer");
  assert.equal(answers[0][0], TOPIC.replace(/req$/, "res"));
  const res = await E.openSealed(key, answers[0][0], answers[0][1]);
  assert.equal(res.id, id);
  return res;
}

await ok("eye: a look while AR holds the model -> 'ar_open', and the model isn't started", async () => {
  let gates = 0;
  eye.setModelGate(() => { gates++; return new Promise(() => {}); });
  await eye.start({ video, key: KEY, model: false });
  eye.holdModel(true);
  const res = await ask();
  assert.equal(res.ok, false); assert.equal(res.err, "ar_open");
  assert.equal(gates, 0);
  assert.equal(eye.state().model, "idle");
  eye.holdModel(false);
});

await ok("eye: jim's first look starts the model load (after the gate) and answers 'model_loading' in time", async () => {
  let gates = 0, open;
  eye.setModelGate(() => { gates++; return new Promise((r) => { open = r; }); });   // jim's voice still loading
  const t0 = Date.now();
  const res = await ask();
  const ms = Date.now() - t0;
  assert.equal(gates, 1, "the look started the model load");
  assert.equal(res.ok, false); assert.equal(res.err, "model_loading");
  assert.ok(ms < 5000, `answered in ${ms} ms (jim waits 6 s)`);
  assert.equal(eye.state().model, "waiting");
  assert.match(eye.state().text, /after jim's voice/);
  // AR opens meanwhile: the voice finishing must not start the download while held
  eye.holdModel(true);
  open(); await tick(); await tick();
  assert.equal(eye.state().model, "waiting");
  assert.match(eye.state().text, /after the AR view closes/);
  assert.ok(!win.dbgLines.some((l) => l.includes("loading the vision model")));
  eye.stop();
});

const html = fs.readFileSync(join(SITE, "index.html"), "utf8");

// ── eye.js + index.html startVoice: Dec 7 review fixes ──────────────────────
// Reset after the test above (AR still holding a load that waits for a voice).
eye.setModelGate(() => Promise.resolve());
eye.holdModel(false); await tick(); await tick();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(f, ms = 3000, what = "condition") {
  const end = Date.now() + ms;
  while (!f()) { if (Date.now() > end) throw new Error("timed out waiting for " + what); await sleep(5); }
}
async function askMany(n) {         // n looks at once -> their answers (decrypted), in arrival order
  const key = await E.deriveKey(KEY), answers = [];
  const reqs = await Promise.all(Array.from({ length: n }, lookRequest));
  await Promise.all(reqs.map((r) => eye.handle(r.bytes, TOPIC, (t, b) => answers.push(E.openSealed(key, t, b)))));
  return { answers, reqs };
}

await ok("eye: while AR is open a look gets 'ar_open'; 'busy' only when the queue is genuinely full", async () => {
  await eye.start({ video, key: KEY, model: false });
  eye.holdModel(true);
  assert.equal((await ask()).err, "ar_open");
  // 6 looks at once while the camera isn't showing frames yet: 1 runs, 4 queue, the 6th is "busy"
  video.readyState = 0;
  const { answers } = await askMany(6);
  await until(() => answers.length >= 1, 2000, "the busy answer");
  assert.equal((await answers[0]).err, "busy");
  video.readyState = 4;                                  // frames arrive: the rest drain as "ar_open"
  await until(() => answers.length === 6, 8000, "all answers");
  const errs = (await Promise.all(answers)).map((a) => a.err).sort();
  assert.deepEqual(errs, ["ar_open", "ar_open", "ar_open", "ar_open", "ar_open", "busy"]);
  assert.equal(eye.state().model, "idle", "AR open: no model load started");
  eye.holdModel(false);
});

// The real startVoice()/setVoiceOn() from index.html, run with fakes. Every load is
// logged into `active`; a voice and a model in it at once is the Dec 6 crash.
const active = new Set(), overlaps = [];
const begin = (what) => { for (const o of active) overlaps.push(`${what} started while ${o} loading`); active.add(what); };
function voiceHarness(voiceOn) {
  const region = html.slice(html.indexOf("let ctx = null, voice = null"), html.indexOf("// ---- the conversation"));
  assert.ok(region.includes("async function startVoice()") && region.includes("function setVoiceOn("));
  const loads = [], bar = { textContent: "", classList: { toggle() {} } };
  const f = new Function("DEFAULT_PHRASES", "localStorage", "$", "Speaker", "dbg", "loadVoice", "VOICE", "flow", "listening",
    "errorText", "render", "AUDIO_WAIT_MS", "VOICE_WAITS_MODEL_MS", "window", region +
    "\n;return { startVoice, setVoiceOn, expectVoice, get voiceSettled() { return voiceSettled; }, setCtx(c) { ctx = c; }, get voice() { return voice; } };");
  class Speaker { constructor() { this.enabled = true; this.speaking = false; } setEnabled(v) { this.enabled = v; } }
  const loadVoice = () => new Promise((ok, bad) => {
    begin("voice");
    loads.push({ ok: () => { active.delete("voice"); ok({ voice: "medium", sampleRate: 22050, pin: async () => {} }); },
                 fail: () => { active.delete("voice"); bad(new Error("voice download failed")); } });
  });
  const h = f({ thinking: "Let me think." }, { getItem: () => (voiceOn ? "on" : "off"), setItem() {} }, () => bar, Speaker,
    (s) => win.dbgLines.push(s), loadVoice, "medium", { pending: false, say() {} }, false, String, () => {}, 3000, 120000, win);
  h.loads = loads; h.bar = bar;
  return h;
}
// Model weights: fetchBytes is faked; each call waits for the test to resolve or reject it.
const modelFetches = [];
E._testHooks({
  getOrt: async () => ({
    Tensor: class { constructor(t, d, s) { this.data = d; this.dims = s; } },
    InferenceSession: { create: async () => ({ inputNames: ["pixel_values"], outputNames: ["image_embeds"],
      run: async () => ({ image_embeds: { data: new Float32Array([1, 0]) } }) }) },
    env: { versions: { web: "fake" } } }),
  fetchBytes: () => new Promise((ok, bad) => {
    begin("model");
    modelFetches.push({ ok: () => { active.delete("model"); ok(new Uint8Array(8)); },
                        fail: () => { active.delete("model"); bad(new Error("model download failed")); } });
  }),
});
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => (String(url).includes("labels")
  ? { ok: true, json: async () => ({ parts: ["servo", "motor"], reject: [], emb: [[1, 0], [0, 1]] }) }
  : { ok: false, status: 404, json: async () => ({}) });

let h1;
await ok("voice first (the Start tap): the model waits for the voice, the voice doesn't wait for a waiting model (no deadlock)", async () => {
  h1 = voiceHarness(true);
  eye.setModelGate(() => h1.voiceSettled);
  h1.setCtx({});
  h1.expectVoice();                                      // Start tap: before the camera
  await eye.start({ video, key: KEY, model: true });     // Camera was on last time
  await tick(); await tick();
  assert.equal(eye.state().model, "waiting");
  h1.startVoice();                                       // after the service-worker wait
  await until(() => h1.loads.length === 1, 1000, "the voice to start loading");
  assert.equal(modelFetches.length, 0, "the model is still waiting for the voice");
  h1.loads[0].ok();
  await until(() => modelFetches.length === 1, 2000, "the model to start after the voice");
  // the model's download fails (fp16, then fp32): the voice never waited for it
  modelFetches[0].fail();
  await until(() => modelFetches.length === 2, 2000, "the fp32 fallback");
  modelFetches[1].fail();
  await until(() => eye.state().model === "failed", 2000, "model failed");
  assert.deepEqual(overlaps, []);
});

await ok("eye: after a failed model load a look retries it, at most once a minute", async () => {
  const n = modelFetches.length;
  assert.equal((await ask()).err, "model_failed", "just failed: no retry yet");
  assert.equal(modelFetches.length, n, "no download started");
  const realNow = Date.now;
  Date.now = () => realNow() + 61000;
  try {
    const p = ask();
    await until(() => modelFetches.length === n + 1, 2000, "the retry");
    assert.ok(win.dbgLines.some((l) => l.includes("trying the vision model again")));
    modelFetches[n].fail();
    await until(() => modelFetches.length === n + 2, 2000, "the retry's fp32 fallback");
    modelFetches[n + 1].fail();
    assert.equal((await p).err, "model_failed");
    assert.equal((await ask()).err, "model_failed", "a second look right after: no second retry");
    assert.equal(modelFetches.length, n + 2);
  } finally { Date.now = realNow; }
  assert.deepEqual(overlaps, []);
});

await ok("model first (Voice off at Start, Camera on, then Voice on): the voice waits for the model with a note", async () => {
  const h2 = voiceHarness(false);
  eye.setModelGate(() => h2.voiceSettled);
  h2.setCtx({});
  const n = modelFetches.length, realNow = Date.now;
  Date.now = () => realNow() + 122000;                  // past the retry wait: the next look loads the model
  try {
    const p = ask();
    await until(() => modelFetches.length === n + 1, 2000, "the model download");
    assert.equal(eye.state().model, "loading");
    h2.setVoiceOn(true);                                 // the tap that crashed the iPhone
    await tick(); await tick();
    assert.equal(h2.loads.length, 0, "the voice waits for the model");
    assert.equal(h2.bar.textContent, "Voice will load after the camera model…");
    modelFetches[n].ok();                                // the model finishes...
    const res = await p;
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(eye.state().model, "ready");
    await until(() => h2.loads.length === 1, 2000, "the voice to load after the model");   // ...then the voice
    h2.loads[0].ok();
    await until(() => h2.voice, 2000, "voice ready");
  } finally { Date.now = realNow; }
  assert.deepEqual(overlaps, []);
});

await ok("a model that fails doesn't keep the voice waiting; a voice that fails doesn't keep the model waiting", async () => {
  // voice fails -> voiceSettled still settles (the model's gate opens)
  const h3 = voiceHarness(true);
  h3.setCtx({});
  const p = h3.startVoice();
  await until(() => h3.loads.length === 1, 1000, "voice load");
  let opened = false; h3.voiceSettled.then(() => { opened = true; });
  h3.loads[0].fail(); await p; await tick();
  assert.ok(opened, "voiceSettled settled after the voice failed");
  assert.match(h3.bar.textContent, /didn't load/);
  // nothing downloading -> modelSettled() is already settled
  let settled = false; eye.modelSettled().then(() => { settled = true; }); await tick();
  assert.ok(settled);
});
globalThis.fetch = realFetch;
E._testHooks();
eye.stop();

await ok("index.html: a failed MQTT script load doesn't stop startVoice()", () => {
  const start = html.slice(html.indexOf("$(\"startBtn\").onclick"));
  assert.match(start, /try \{ connect\(\); \} catch \(e\) \{ dbg\(/);
  assert.match(html, /function connect\(\) \{\s*if \(typeof mqtt === "undefined"\) throw/);
  assert.ok(start.indexOf("connect()") < start.lastIndexOf("startVoice()"));
});

// ── index.html ──────────────────────────────────────────────────────────────
await ok("index.html: every inline script parses (node --check)", () => {
  const scripts = [...html.matchAll(/<script(?: type="module")?>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 2);
  const dir = fs.mkdtempSync(join(os.tmpdir(), "jimpage-"));
  try {
    scripts.forEach((s, i) => {
      const f = join(dir, `inline${i}.mjs`);
      fs.writeFileSync(f, s);
      const r = spawnSync(process.execPath, ["--check", f], { encoding: "utf8" });
      assert.equal(r.status, 0, `inline script ${i}: ${r.stderr}`);
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
await ok("index.html: demo mode skips connect() and the debug send, and badges the plan", () => {
  assert.match(html, /if \(DEMO\) \{[^}]*\} else \{[^}]*try \{ connect\(\); \}/);
  assert.match(html, /\$\("dbgsend"\)\.onclick = \(\) => \{\s*if \(DEMO\)[^\n]*return; \}/);
  assert.match(html, /showPlan\(demoPlan\(DEMO\), \{ demo: true \}\)/);
  assert.match(html, /if \(opts\.demo\) el\("span", "Demo plan"\)/);
  // the only publishes: flow's cmd (needs a connected client), eye answers (needs a client message) and the debug send
  const pubs = html.match(/\.publish\(/g) || [];
  assert.equal(pubs.length, 3, `${pubs.length} publish calls: check each is unreachable in demo mode`);
});
await ok("index.html: the camera no longer waits for the voice; only the model does", () => {
  const camSet = html.slice(html.indexOf("function camSet("), html.indexOf("$(\"cam\").onclick"));
  assert.ok(!camSet.includes("voiceSettled"), "camSet must not wait for the voice");
  assert.match(camSet, /model: !ar/);
  assert.match(html, /eye\.setModelGate\(\(\) => voiceSettled\)/);
  assert.match(html, /onOpen: \(\) => withEye\(eye => eye\.holdModel\(true\)\)/);
  assert.match(html, /onClose: \(\) => withEye\(eye => eye\.holdModel\(false\)\)/);
  // expectVoice() before the Start tap can turn the camera on
  const start = html.slice(html.indexOf("$(\"startBtn\").onclick"));
  assert.ok(start.indexOf("expectVoice()") < start.indexOf("camSet(true)"));
});
await ok("index.html: versioned imports agree (one copy of each module)", () => {
  const files = ["index.html", "ar.js", "preview.js", "assembly.js", "marker.html"].map((f) => fs.readFileSync(join(SITE, f), "utf8"));
  const vers = {};
  for (const src of files) for (const m of src.matchAll(/\.\/(stl|ar|assembly|arpose|preview|demo)\.js\?v=(\d+)/g)) (vers[m[1]] ||= new Set()).add(m[2]);
  for (const [k, s] of Object.entries(vers)) assert.equal(s.size, 1, `${k}.js imported as ?v=${[...s].join(" and ?v=")}`);
});

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

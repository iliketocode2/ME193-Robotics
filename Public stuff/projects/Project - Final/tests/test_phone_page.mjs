// Tests for the Jim Remote page's Dec 7 changes, no browser and no packages:
//  * demo.js: ?demo=car|arm plans have the shape showPlan / stl.js / assembly.js read
//  * arpose.js markerPageSize: marker.html stores the size only when ?mm is given
//  * ar.js: flattenShells, ScreenWake (wake lock while AR is open)
//  * preview.js: fitDistance, dragTurn, clampZoom
//  * eye.js: the vision model loads lazily (not when the camera starts for AR), waits
//    for the page's gate (jim's voice) and is held while AR is open; getUserMedia is
//    called synchronously inside start() (iOS tap rule)
//  * index.html: the inline module parses (node --check) and never publishes in demo mode
//  * fullscreen.js (Dec 8): the CSS full-screen mode, Esc/close/native exits, focus, resize;
//    the AR overlay (legend, hint, close); index.html's stable IDs
//  * screens.js (Dec 8, second pass): one screen at a time, tab bar, Build badge + toast,
//    session restore; the status pill and Stop Jim; the glass fallbacks
//  * build.js / thumbs.js / buildtab.js (third pass): steps and inventory from a plan, have/need,
//    plan updates with New tags, one shared thumbnail renderer, lazy pictures, placeholders
//  * stats.js / charts.js / statstab.js (fourth pass): old and new /log records, /llm, aggregation,
//    the 100-entry store, sample data, charts with aria-labels and table views, the details sheet
//  * G5 (Dec 9): plan v2 on the Build tab: design / run / power / pin / check cards, refusal and
//    unclear cards, buttons through the page's command path, demo modes, v1 plans unchanged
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
const PARTS = await imp("parts.js");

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
    assert.deepEqual(Object.keys(p).sort(), ["board", "code", "goal", "have", "measure", "need", "steps", "stl", "summary", "unknown", "unused", "wiring"]);
    assert.equal(p.board, "unoq");
    assert.ok(p.have.includes("Arduino UNO Q (jim)"), "jim is always in have");
    assert.ok(Array.isArray(p.measure) && p.measure.length && p.measure.every((m) => typeof m.id === "string" && typeof m.label === "string" && Array.isArray(m.what)));
    assert.ok(p.measure.some((m) => m.id === "unoq"), "jim's own numbers are on the measure list");
    assert.deepEqual(p.unused, []); assert.deepEqual(p.unknown, []);
    assert.ok(p.wiring.some((w) => /UNO Q USB-C/.test(w.to)), "a row powers jim");
    for (const n of ["unoq_tray", "deck_post"]) assert.ok(p.stl.some((s) => s.name === n), n);
    assert.ok(typeof p.goal === "string" && p.goal.length > 5);
    assert.ok(typeof p.summary === "string" && p.summary.length > 20 && p.summary.length <= 300);
    for (const k of ["have", "need", "steps"]) assert.ok(Array.isArray(p[k]) && p[k].every((x) => typeof x === "string"), k);
    assert.ok(p.steps.length >= 3 && p.steps.length <= 9);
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
await ok("demo: the car is 14 x 10 (the smallest DC car plate), the arm a 14 x 8 base with 2-pitch posts", () => {
  const car = D.demoPlan("car"), arm = D.demoPlan("arm");
  const plate = car.stl.find((s) => s.name === "chassis_plate");
  assert.equal(plate.params.nx, 14); assert.equal(plate.params.ny, 10);
  assert.ok(car.have.includes("Cytron Maker Drive") && car.have.includes("small USB-C power bank"));
  assert.ok(car.steps.some((s) => /4 M3 x 30 bolts and nuts/.test(s)));
  const base = arm.stl.find((s) => s.name === "chassis_plate");
  assert.equal(base.params.nx, 14); assert.equal(base.params.ny, 8);
  assert.equal(arm.stl.find((s) => s.name === "deck_post").params.pitches, 2);
  assert.match(fs.readFileSync(join(SITE, "demo.js"), "utf8"), /make_plan\('build a robot car that drives forward',/, "the header records the command");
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
  assert.match(html, /buildTab\.add\(p, \{ demo: !!opts\.demo \}\)/);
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
  // every page module and models/*.js: a module imported under two ?v= tags loads twice (two copies of its state)
  const names = [...fs.readdirSync(SITE).filter((f) => /\.(js|html)$/.test(f) && f !== "components.js"),
                 ...fs.readdirSync(join(SITE, "models")).filter((f) => f.endsWith(".js")).map((f) => `models/${f}`)];
  const vers = {};
  for (const f of names) for (const m of fs.readFileSync(join(SITE, f), "utf8").matchAll(/\.\/([\w/-]+)\.js\?v=(\w+)/g)) (vers[m[1]] ||= new Set()).add(m[2]);
  for (const [k, s] of Object.entries(vers)) assert.equal(s.size, 1, `${k}.js imported as ?v=${[...s].join(" and ?v=")}`);
  for (const k of ["assembly", "layout", "stl", "parts", "components", "build", "buildtab", "demo", "ar", "preview", "thumbs"]) assert.ok(vers[k], `${k}.js is imported with a ?v= tag`);
  // the page's own script tags: index.html imports these with the same tags as everyone else
  const tags = {};
  for (const m of html.matchAll(/\.\/(\w+)\.js\?v=(\w+)/g)) tags[m[1]] = m[2];
  for (const k of ["stl", "ar", "preview", "assembly", "build", "buildtab", "thumbs", "demo"]) assert.ok(tags[k] && vers[k].has(tags[k]), k);
});
await ok("index.html: jim's /log show_text / show_icon / clear_display steps reach the AR model's LED matrix", () => {
  assert.match(html, /statsLog\(rec\); flow\.onLog\(rec\); jimMatrixFromLog\(rec\);/);
  const body = html.slice(html.indexOf("function jimMatrixFromLog("), html.indexOf("function jimMatrixFromLog(") + 900);
  const f = new Function("arv", `let jimMatrix; ${body.slice(0, body.indexOf("\n}\n") + 2)}; return (rec) => { jimMatrixFromLog(rec); return jimMatrix; };`);
  const set = [];
  const run = f({ setJimMatrix: (x) => set.push(x) });
  assert.equal(run({ ok: true, plan: [{ skill: "show_text", text: "Hi" }, { skill: "show_icon", icon: "heart" }] }), "heart");
  assert.equal(run({ ok: false, plan: [{ skill: "show_text", text: "no" }] }), "heart", "a failed command changes nothing");
  assert.equal(run({ ok: true, plan: [{ skill: "move", speed: 1 }] }), "heart");
  assert.equal(run({ plan: [{ skill: "clear_display" }] }), "");
  assert.deepEqual(set, ["heart", ""]);
  assert.match(html, /if \(jimMatrix !== undefined\) arv\.setJimMatrix\(jimMatrix\);/);
});

// ── Dec 8 redesign: full screen (fullscreen.js), the AR overlay, Settings ──────
// A fake DOM just big enough for FullView and ARView.open()/close().
const FS = await imp("fullscreen.js");
class FakeEl {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase(); this.doc = doc; this.children = []; this.parentElement = null;
    this.attrs = {}; this.style = {}; this.dataset = {}; this.hidden = false; this.disabled = false; this.textContent = "";
    this.listeners = {}; this.isConnected = true;
    const cls = new Set();
    this.classList = { add: (...c) => c.forEach((x) => cls.add(x)), remove: (...c) => c.forEach((x) => cls.delete(x)),
      contains: (c) => cls.has(c), toggle: (c, on) => { if (on ?? !cls.has(c)) cls.add(c); else cls.delete(c); }, get size() { return cls.size; } };
  }
  set className(v) { String(v).split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c)); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(c) { c.remove?.(); c.parentElement = this; this.children.push(c); c.isConnected = true; return c; }
  insertBefore(c, ref) { c.parentElement = this; const i = this.children.indexOf(ref); this.children.splice(i < 0 ? this.children.length : i, 0, c); return c; }
  remove() { if (this.parentElement) { const k = this.parentElement.children; k.splice(k.indexOf(this), 1); } this.parentElement = null; this.isConnected = false; }
  contains(x) { for (let e = x; e; e = e.parentElement) if (e === this) return true; return false; }
  all() { return this.children.flatMap((c) => [c, ...(c.all ? c.all() : [])]); }
  querySelectorAll() { return this.all().filter((e) => e.tagName === "BUTTON" || e.tagName === "A" || e.tagName === "INPUT"); }
  focus() { this.doc.activeElement = this; }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] || []).filter((x) => x !== f); }
  getBoundingClientRect() { return { left: 0, top: 0, width: this.w || 390, height: this.h || 844 }; }
  closest() { return null; }
}
function fakeDom({ native = false } = {}) {
  const doc = { listeners: {}, activeElement: null, fullscreenElement: null, exits: 0 };
  doc.createElement = (t) => new FakeEl(t, doc);
  doc.createTextNode = (t) => ({ textContent: t, remove() {} });
  doc.body = new FakeEl("body", doc); doc.head = new FakeEl("head", doc);
  doc.addEventListener = (t, f) => { (doc.listeners[t] ||= []).push(f); };
  doc.removeEventListener = (t, f) => { doc.listeners[t] = (doc.listeners[t] || []).filter((x) => x !== f); };
  doc.fire = (t, e = {}) => { for (const f of [...(doc.listeners[t] || [])]) f({ type: t, preventDefault() { e.prevented = true; }, ...e }); return e; };
  doc.count = (t) => (doc.listeners[t] || []).length;
  doc.visibilityState = "visible";
  const el = new FakeEl("div", doc);
  doc.body.appendChild(el);
  if (native) {
    el.requests = 0;
    el.requestFullscreen = function () { this.requests++; doc.fullscreenElement = this; return Promise.resolve(); };
    doc.exitFullscreen = function () { doc.exits++; doc.fullscreenElement = null; return Promise.resolve(); };
  }
  const win = { listeners: {}, addEventListener(t, f) { (this.listeners[t] ||= []).push(f); },
    removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] || []).filter((x) => x !== f); },
    fire(t) { for (const f of [...(this.listeners[t] || [])]) f({ type: t }); },
    requestAnimationFrame: (f) => { f(); return 1; } };
  return { doc, el, win };
}

await ok("fullscreen: enter adds the classes, a focused close button, and resizes; Esc leaves and puts focus back", () => {
  const { doc, el, win } = fakeDom();
  const opener = new FakeEl("button", doc); doc.body.appendChild(opener); opener.focus();
  const sizes = [], exits = [];
  const f = new FS.FullView({ el, doc, win, label: "camera view", onResize: (on) => sizes.push(on), onExit: (r) => exits.push(r) });
  assert.equal(f.enter(), true);
  assert.ok(f.active && el.classList.contains("fs") && doc.body.classList.contains("fs-open"));
  assert.equal(el.getAttribute("role"), "dialog"); assert.equal(el.getAttribute("aria-modal"), "true");
  const btn = el.children.find((c) => c.classList.contains("fsclose"));
  assert.ok(btn, "a close button is made"); assert.equal(doc.activeElement, btn, "focus moves to it");
  assert.match(btn.getAttribute("aria-label"), /Close camera view/);
  assert.deepEqual(sizes, [true], "renderer/crop resized after entering");
  assert.equal(f.enter(), false, "entering twice does nothing");
  win.fire("resize");
  assert.deepEqual(sizes, [true, true], "a window resize while full screen resizes again");
  const e = doc.fire("keydown", { key: "Escape" });
  assert.ok(e.prevented);
  assert.ok(!f.active && !el.classList.contains("fs") && !doc.body.classList.contains("fs-open"));
  assert.equal(el.getAttribute("role"), null);
  assert.ok(!btn.isConnected, "the made button is removed");
  assert.equal(doc.activeElement, opener, "focus goes back to what had it");
  assert.deepEqual(exits, ["esc"]); assert.deepEqual(sizes, [true, true, false]);
  assert.equal(doc.count("keydown") + doc.count("fullscreenchange") + (win.listeners.resize || []).length, 0, "no listeners left");
  win.fire("resize"); doc.fire("keydown", { key: "Escape" });
  assert.deepEqual(exits, ["esc"]); assert.equal(sizes.length, 3);
});
await ok("fullscreen: the close button leaves (and doesn't let the tap reach the view behind)", () => {
  const { doc, el, win } = fakeDom();
  const exits = [];
  const f = new FS.FullView({ el, doc, win, onExit: (r) => exits.push(r) });
  f.enter();
  let stopped = false;
  f.closeTarget().onclick({ stopPropagation() { stopped = true; } });
  assert.ok(!f.active && stopped); assert.deepEqual(exits, ["close"]);
  assert.equal(f.toggle(), true); assert.ok(f.active);
  assert.equal(f.toggle(), true); assert.ok(!f.active); assert.deepEqual(exits, ["close", "api"]);
});
await ok("fullscreen: an owner's own close button is wired and unwired, not removed", () => {
  const { doc, el, win } = fakeDom();
  const mine = new FakeEl("button", doc); el.appendChild(mine);
  const f = new FS.FullView({ el, doc, win, closeButton: mine });
  f.enter();
  assert.equal(doc.activeElement, mine); assert.equal(typeof mine.onclick, "function");
  assert.ok(!el.children.some((c) => c.classList.contains("fsclose")), "no second button");
  mine.onclick({}); assert.ok(!f.active && mine.isConnected && mine.onclick === null);
});
await ok("fullscreen: escape: false leaves Esc to the owner (the preview: Esc exits full screen, then closes)", () => {
  const { doc, el, win } = fakeDom();
  const f = new FS.FullView({ el, doc, win, escape: false });
  f.enter(); doc.fire("keydown", { key: "Escape" });
  assert.ok(f.active);
  f.exit();
});
await ok("fullscreen: the real Fullscreen API is asked for in the tap; the browser's exit leaves; our exit calls it once", () => {
  const { doc, el, win } = fakeDom({ native: true });
  const exits = [];
  const f = new FS.FullView({ el, doc, win, onExit: (r) => exits.push(r) });
  f.enter();
  assert.equal(el.requests, 1, "requestFullscreen called synchronously inside enter()");
  doc.fire("fullscreenchange");                       // the browser says: now full screen
  assert.ok(f.active);
  doc.fullscreenElement = null; doc.fire("fullscreenchange");   // Esc / swipe in the browser
  assert.ok(!f.active); assert.deepEqual(exits, ["native"]);
  assert.equal(doc.exits, 0, "the browser already left: no exitFullscreen()");
  f.enter(); f.exit("close");
  assert.equal(doc.exits, 1); assert.deepEqual(exits, ["native", "close"]);
  assert.equal(new FS.FullView({ el, doc, win, native: false }).enter() && el.requests, 2, "native: false never asks");
});
await ok("fullscreen: no element Fullscreen API (iPhone) or a refusal -> the CSS mode alone", async () => {
  const { doc, el } = fakeDom();
  assert.equal(FS.nativeFullscreen(el, doc), null, "iPhone: no el.requestFullscreen");
  const n = fakeDom({ native: true });
  n.doc.fullscreenEnabled = false;
  assert.equal(FS.nativeFullscreen(n.el, n.doc), null, "fullscreenEnabled false");
  const r = fakeDom({ native: true });
  r.el.requestFullscreen = () => Promise.reject(new Error("not allowed"));
  const f = new FS.FullView({ el: r.el, doc: r.doc, win: r.win });
  f.enter(); await tick();
  assert.ok(f.active && r.el.classList.contains("fs"), "still full screen by CSS");
  const w = fakeDom({ native: true });            // iPad Safari: webkit-prefixed only
  w.el.webkitRequestFullscreen = w.el.requestFullscreen; delete w.el.requestFullscreen;
  w.doc.webkitExitFullscreen = w.doc.exitFullscreen; delete w.doc.exitFullscreen;
  assert.ok(FS.nativeFullscreen(w.el, w.doc));
});
await ok("fullscreen: Tab stays inside the full-screen view", () => {
  const { doc, el, win } = fakeDom();
  const a = new FakeEl("button", doc), b = new FakeEl("button", doc);
  el.appendChild(a); el.appendChild(b);
  const f = new FS.FullView({ el, doc, win });
  f.enter();                                       // made close button is last
  const last = f.closeTarget();
  last.focus(); const e1 = doc.fire("keydown", { key: "Tab" });
  assert.ok(e1.prevented); assert.equal(doc.activeElement, a);
  const e2 = doc.fire("keydown", { key: "Tab", shiftKey: true });
  assert.ok(e2.prevented); assert.equal(doc.activeElement, last);
  b.focus(); const e3 = doc.fire("keydown", { key: "Tab" });
  assert.ok(!e3.prevented, "in the middle: the browser moves focus");
  f.exit();
});

await ok("AR legend: one row per kind of part, printed first, CSS colors", () => {
  const items = A.assemble(D.demoPlan("car"));
  const lg = AR.legendItems(items);
  assert.ok(lg.length >= 3 && lg.length < items.length, `${lg.length} rows for ${items.length} pieces`);
  assert.ok(lg[0].printed, "printed parts first");
  assert.equal(lg.filter((r) => /wheel/.test(r.label)).length, 1, "left/right wheel -> one 'wheel' row");
  for (const r of lg) assert.match(r.color, /^#[0-9a-f]{6}$/);
  assert.deepEqual(AR.legendItems([null, {}, { label: "x", color: 0xff8a1f, printed: true }]), [{ label: "x", printed: true, color: "#ff8a1f" }]);
});

await ok("AR view: opens full screen with the overlay; Esc and ✕ close it; resizing resizes the renderer", () => {
  const { doc, win } = fakeDom();
  const saved = { document: globalThis.document, window: globalThis.window, caf: globalThis.cancelAnimationFrame };
  const wrap = new FakeEl("div", doc); doc.body.appendChild(wrap);
  Object.assign(win, { devicePixelRatio: 2 });
  globalThis.document = doc; globalThis.window = win; globalThis.cancelAnimationFrame = () => {};
  try {
    const calls = [];
    const v = { videoWidth: 640, videoHeight: 480, readyState: 4 };
    const arv = new AR.ARView({ wrap, video: v, ensureCamera: () => { calls.push("camera"); return "started"; },
      releaseCamera: () => calls.push("release"), onOpen: () => calls.push("open"), onClose: () => calls.push("close") });
    const opener = new FakeEl("button", doc); doc.body.appendChild(opener); opener.focus();
    assert.equal(arv.open(D.demoPlan("car")), true);
    assert.deepEqual(calls, ["open", "camera"]);
    assert.ok(wrap.classList.contains("ar") && wrap.classList.contains("fs") && doc.body.classList.contains("fs-open"));
    const all = wrap.all();
    const has = (c) => all.find((e) => e.classList && e.classList.contains(c));
    for (const c of ["arclose", "arstatus", "arhint", "arlegend", "arlabel"]) assert.ok(has(c), c);
    assert.equal(doc.activeElement, arv.closeBtn, "focus on ✕ Close");
    assert.match(has("arhint").textContent, /Tap a part for its name/);
    assert.ok(has("arlegend").children.length >= 3, "legend rows");
    assert.ok(!all.some((e) => e.tagName === "A"), "no Print marker link in the overlay (it's in Settings)");
    // the renderer follows the screen: a fake renderer + camera, then a resize
    const sizes = [];
    Object.assign(arv, { renderer: { setSize: (w, h) => sizes.push([w, h]) }, detectCanvas: {},
      camera: { updateProjectionMatrix() {} } });
    wrap.w = 390; wrap.h = 844;
    win.fire("resize");
    assert.equal(sizes.length, 1, "layout() ran on resize");
    const k = Math.max(390 / 640, 844 / 480);
    assert.deepEqual(sizes[0], [Math.round(640 * k), Math.round(480 * k)], "cover-sized, like the video");
    arv.renderer = null;
    doc.fire("keydown", { key: "Escape" });
    assert.ok(!arv.open_, "Esc closed AR");
    assert.ok(!wrap.classList.contains("ar") && !wrap.classList.contains("fs") && !doc.body.classList.contains("fs-open"));
    assert.deepEqual(calls, ["open", "camera", "release", "close"], "the camera it started is released, once");
    assert.equal(doc.activeElement, opener, "focus back on the See it in AR button");
    assert.equal(doc.count("keydown"), 0);
    // again, closed with ✕ this time
    arv.open(D.demoPlan("arm"));
    arv.closeBtn.onclick({ stopPropagation() {} });
    assert.ok(!arv.open_ && !wrap.classList.contains("fs"));
    assert.deepEqual(calls.slice(-2), ["release", "close"]);
    assert.ok(!wrap.all().some((e) => e.classList && e.classList.contains("arui")), "overlay removed");
  } finally {
    globalThis.document = saved.document; globalThis.window = saved.window; globalThis.cancelAnimationFrame = saved.caf;
  }
});

await ok("ar.js / preview.js / index.html: full screen is wired the way the tests above assume", () => {
  const ar = fs.readFileSync(join(SITE, "ar.js"), "utf8");
  const open = ar.slice(ar.indexOf("  open(plan) {"), ar.indexOf("  cameraNote() {"));
  assert.ok(open.indexOf("this.ensureCamera()") < open.indexOf("this.full.enter()"), "camera first, then full screen, in the tap");
  assert.match(open, /onResize: \(\) => this\.layout\(\), onExit: \(\) => this\.close\(\)/);
  const pv = fs.readFileSync(join(SITE, "preview.js"), "utf8");
  assert.match(pv, /class="pvfull"/);
  assert.match(pv, /if \(full\.active\) full\.exit\("esc"\); else close\(\);/);
  assert.match(pv, /full\.exit\("close"\)/, "closing the preview leaves full screen first");
  assert.match(html, /new FullView\(\{ el: document\.querySelector\("\.camwrap"\), label: "camera view", onResize: camLayout \}\)/);
  assert.match(html, /if \(!camOn && camFull\.active\) camFull\.exit\("api"\);/, "camera off -> out of full screen");
  assert.match(html, /classList\.contains\("ar"\) \|\| camFull\.active/, "a tap in the AR view isn't a camera full-screen tap");
  assert.match(html, /\.camwrap\.fs \{[^}]*touch-action: none/, "no page pinch-zoom in full screen");
  assert.match(html, /100dvh/); assert.match(html, /safe-area-inset-top/);
  assert.match(html, /prefers-reduced-motion: reduce/);
});

await ok("index.html: stable IDs, a tab bar, no prompt(), real buttons with 44 px targets", () => {
  for (const id of ["startBtn", "talk", "typed", "send", "status", "stop", "cam", "sound", "campanel", "camvideo", "caminfo",
    "eyepause", "log", "doing", "voicebar", "conn", "dot", "debug", "debugbar", "dbgcopy", "dbgshare", "dbgsend",
    "camkey", "markermm", "debugtoggle", "camfull", "camchip", "startnote", "pill", "pilltext", "stopmore", "tabbar",
    "tab-talk", "tab-build", "tab-camera", "tab-stats", "tab-more", "screen-talk", "screen-build", "screen-camera", "screen-stats", "screen-more", "statsview",
    "buildbadge", "toast", "toastview", "buildview", "noplans", "latest", "lastseen", "doing2"]) {
    assert.equal((html.match(new RegExp(`id="${id}"`, "g")) || []).length, 1, `#${id} exactly once`);
  }
  assert.match(html, /<nav id="tabbar" class="glass fs-hide" aria-label="Screens">/);
  assert.ok(!/\bprompt\(/.test(html), "no prompt() left in the page");
  assert.ok(!/\bprompt\(/.test(fs.readFileSync(join(SITE, "ar.js"), "utf8")), "nor in the AR view");
  const buttons = html.match(/<button\b[^>]*>/g);
  for (const b of buttons) assert.match(b, /type="(button|submit)"/, b);
  assert.match(html, /button \{[^}]*min-height: 44px/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /:focus-visible/);
});

// ── Dec 8, second pass: four screens + tab bar (screens.js), the pill, Stop, glass ──────
const SC = await imp("screens.js");
function fakeScreensDom() {
  const doc = { activeElement: null, byId: {} };
  const mk = (id, tag = "div") => { const e = new FakeEl(tag, doc); e.id = id; doc.byId[id] = e; return e; };
  for (const t of SC.TABS) { mk(`screen-${t}`, "section"); mk(`tab-${t}`, "button"); }
  for (const id of ["tabbar", "buildbadge", "toast", "toasttext"]) mk(id);
  mk("toastview", "button");
  doc.byId.toast.hidden = true; doc.byId.buildbadge.hidden = true;
  doc.getElementById = (id) => doc.byId[id] || null;
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  const timers = [];
  const setTimer = (f, ms) => { timers.push({ f, ms, live: true }); return timers.length; };
  const clearTimer = (id) => { if (timers[id - 1]) timers[id - 1].live = false; };
  return { doc, storage, store, timers, setTimer, clearTimer };
}
const visible = (doc) => SC.TABS.filter((t) => !doc.byId[`screen-${t}`].hidden);
const current = (doc) => SC.TABS.filter((t) => doc.byId[`tab-${t}`].getAttribute("aria-current") === "page");

await ok("tabs: exactly one screen visible, aria-current on its tab, remembered for the session", () => {
  const f = fakeScreensDom(), changes = [];
  const s = new SC.Screens({ doc: f.doc, storage: f.storage, setTimer: f.setTimer, clearTimer: f.clearTimer, onChange: (n) => changes.push(n) }).bind();
  assert.equal(s.restore("talk"), "talk", "nothing stored yet");
  s.show("talk");
  for (const t of SC.TABS) {
    f.doc.byId[`tab-${t}`].onclick();                  // a tap on the tab bar
    assert.deepEqual(visible(f.doc), [t]); assert.deepEqual(current(f.doc), [t]);
    assert.equal(f.store.get("jimTab"), t);
  }
  assert.deepEqual(changes, SC.TABS, "onChange once per real change");
  // a reload in the same session opens where you were
  const s2 = new SC.Screens({ doc: f.doc, storage: f.storage });
  assert.equal(s2.restore("talk"), "more");
  f.store.set("jimTab", "junk"); assert.equal(s2.restore("talk"), "talk", "junk -> fallback");
  assert.equal(new SC.Screens({ doc: f.doc, storage: null }).restore("build"), "build", "no sessionStorage -> fallback");
  assert.equal(s.show("nope"), "talk", "unknown tab -> Talk");
});
await ok("tabs: arrow keys move between tabs and focus them (keyboard)", () => {
  const f = fakeScreensDom();
  const s = new SC.Screens({ doc: f.doc, storage: f.storage }).bind();
  s.show("talk");
  const key = (k) => { let p = false; for (const h of f.doc.byId.tabbar.listeners.keydown) h({ key: k, preventDefault() { p = true; } }); return p; };
  assert.ok(key("ArrowRight")); assert.deepEqual(visible(f.doc), ["build"]); assert.equal(f.doc.activeElement, f.doc.byId["tab-build"]);
  key("ArrowLeft"); key("ArrowLeft"); assert.deepEqual(visible(f.doc), ["more"], "wraps around");
  key("Home"); assert.deepEqual(visible(f.doc), ["talk"]);
  key("End"); assert.deepEqual(visible(f.doc), ["more"]);
  assert.ok(!key("a"), "other keys untouched");
});
await ok("new plan on another tab: badge on Build + a toast with View; no jump; View opens Build and clears both", () => {
  const f = fakeScreensDom();
  const s = new SC.Screens({ doc: f.doc, storage: f.storage, setTimer: f.setTimer, clearTimer: f.clearTimer }).bind();
  s.show("talk");
  assert.equal(s.notifyPlan(), true);
  assert.deepEqual(visible(f.doc), ["talk"], "still on Talk: not yanked away");
  assert.equal(f.doc.byId.buildbadge.hidden, false); assert.equal(f.doc.byId.buildbadge.textContent, "1");
  assert.equal(f.doc.byId["tab-build"].getAttribute("aria-label"), "Build, 1 new plan");
  assert.equal(f.doc.byId.toast.hidden, false); assert.equal(f.doc.byId.toasttext.textContent, "New build plan");
  assert.equal(f.doc.byId.toastview.textContent, "View");
  s.notifyPlan();
  assert.equal(f.doc.byId.buildbadge.textContent, "2"); assert.equal(f.doc.byId.toasttext.textContent, "2 new build plans");
  f.doc.byId.toastview.onclick();
  assert.deepEqual(visible(f.doc), ["build"]); assert.equal(f.doc.activeElement, f.doc.byId["screen-build"], "focus moves to the Build screen");
  assert.ok(f.doc.byId.buildbadge.hidden && f.doc.byId.toast.hidden);
  assert.equal(f.doc.byId["tab-build"].getAttribute("aria-label"), null);
  assert.equal(s.notifyPlan(), false, "already on Build: no badge, no toast");
  assert.ok(f.doc.byId.buildbadge.hidden && f.doc.byId.toast.hidden);
});
await ok("toast: hides itself after a few seconds; opening Build by its tab also clears it", () => {
  const f = fakeScreensDom();
  const s = new SC.Screens({ doc: f.doc, storage: f.storage, setTimer: f.setTimer, clearTimer: f.clearTimer, toastMs: 6000 }).bind();
  s.show("camera"); s.notifyPlan();
  const t = f.timers.filter((x) => x.live).pop();
  assert.equal(t.ms, 6000);
  t.f(); assert.ok(f.doc.byId.toast.hidden, "auto-hidden");
  assert.equal(f.doc.byId.buildbadge.hidden, false, "the badge stays until Build is opened");
  s.notifyPlan(); f.doc.byId["tab-build"].onclick();
  assert.ok(f.doc.byId.toast.hidden && f.doc.byId.buildbadge.hidden);
});

await ok("index.html: five screens, a tab bar outside them, demo opens Build, plans go to Build", () => {
  for (const t of SC.TABS) {
    assert.match(html, new RegExp(`<section id="screen-${t}" class="screen"`));
    assert.match(html, new RegExp(`<button id="tab-${t}" type="button" class="tab" data-tab="${t}"`));
  }
  assert.equal((html.match(/<section id="screen-[a-z]+" class="screen"[^>]*\bhidden>/g) || []).length, SC.TABS.length - 1, "all screens but Talk start hidden");
  assert.ok(html.indexOf('<nav id="tabbar"') > html.indexOf("</main>"), "tab bar isn't inside a screen");
  assert.match(html, /import \{ Screens \} from "\.\/screens\.js\?v=\d+"/);
  assert.match(html, /screens\.show\(DEMO \? "build" : screens\.restore\("talk"\)\)/);
  const start = html.slice(html.indexOf("$(\"startBtn\").onclick"));
  assert.match(start, /if \(DEMO\) \{[\s\S]*screens\.show\("build"\);\s*showPlan\(demoPlan\(DEMO\), \{ demo: true \}\)/);
  const sp = html.slice(html.indexOf("function showPlan("), html.indexOf("// ---- voice in"));
  assert.match(sp, /screens\.notifyPlan\(/);
  assert.ok(!sp.includes("screens.show("), "a new plan never switches the tab by itself");
});
await ok("Stop Jim: in the top bar (outside every screen) whenever Jim is busy, and on More", () => {
  const top = html.slice(html.indexOf('<div id="topbar"'), html.indexOf('<main id="screens"'));
  assert.match(top, /<button id="stop" type="button" class="danger" hidden>Stop Jim<\/button>/);
  assert.match(top, /<button id="pill"/);
  assert.match(html, /<button id="stopmore" type="button" class="danger">Stop Jim<\/button>/);
  assert.match(html, /\$\("stop"\)\.onclick = \$\("stopmore"\)\.onclick = \(\) => \{ speaker\.stop\(\); userCommand\("\/stop"\);/);
  // the real renderPill(), with fakes: which states show Stop
  const src = html.slice(html.indexOf("function renderPill("), html.indexOf("setInterval(render, 500);"));
  const els = {};
  const $ = (id) => (els[id] ||= { textContent: "", className: "dot", hidden: true });
  const run = (st) => {
    els.conn = { textContent: st.conn || "Jim is online" }; els.voicebar = { textContent: st.vb || "" };
    const f = new Function("$", "flow", "listening", "finishing", "speaker", src + "\n;return renderPill;");
    f($, { phase: () => ({ phase: st.phase || "idle" }) }, !!st.listening, !!st.finishing, { speaking: !!st.speaking })(st.doing || "");
    return { stop: !els.stop.hidden, pill: els.pilltext.textContent };
  };
  assert.deepEqual(run({}), { stop: false, pill: "Jim online · idle" });
  assert.deepEqual(run({ phase: "thinking", doing: "jim is thinking… 7s" }), { stop: true, pill: "Jim online · thinking 7s" });
  assert.equal(run({ phase: "sending", doing: "Sending…" }).stop, true);
  assert.equal(run({ speaking: true, doing: "jim is speaking…" }).stop, true);
  assert.equal(run({ finishing: true, doing: "Sending…" }).stop, true);
  assert.equal(run({ listening: true, doing: "Listening…" }).stop, false, "not while you hold the talk button");
  assert.equal(run({ vb: "loading jim's voice 40/95 MB" }).pill, "Jim online · voice 40/95 MB");
  assert.equal(run({ conn: "Demo · not connected to Jim" }).pill, "Demo · idle");
});
await ok("index.html: glass with fallbacks (no blur support, reduced transparency, reduced motion)", () => {
  assert.match(html, /-webkit-backdrop-filter: var\(--blur\); backdrop-filter: var\(--blur\)/);
  assert.match(html, /@supports not \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\)/);
  assert.match(html, /@media \(prefers-reduced-transparency: reduce\)/);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(html, /@media \(prefers-color-scheme: dark\)/);
  assert.match(html, /body\.fs-open \.fs \{ visibility: visible; \}/, "the full-screen box shows though its screen is hidden");
  // no blur on the video box itself: only the small controls over it
  const cam = html.match(/\.camwrap \{[^}]*\}/)[0];
  assert.ok(!cam.includes("backdrop-filter"));
  assert.ok(!/\.screen \{[^}]*backdrop-filter/.test(html) && !/\.card \{[^}]*backdrop-filter/.test(html), "cards and screens aren't blurred");
});

// ── Dec 8, third pass: the Build tab (build.js, thumbs.js, buildtab.js) ─────────────────
const B = await imp("build.js");
const TH = await imp("thumbs.js");
const BT = await imp("buildtab.js");
const wc = (s) => s.trim().split(/\s+/).length;

await ok("steps: each demo plan -> short ordered steps, each picture = the pieces so far, the new ones highlighted", () => {
  for (const kind of ["car", "arm"]) {
    const plan = D.demoPlan(kind);
    const { items, steps } = B.deriveSteps(plan);
    assert.ok(steps.length >= 4, `${kind}: ${steps.length} steps`);
    steps.forEach((s, i) => {
      assert.equal(s.n, i + 1);
      assert.ok(wc(s.text) <= 15, `${kind} step ${s.n} is ${wc(s.text)} words: ${s.text}`);
      assert.match(s.text, /^[A-Z].*[.!?]$/, s.text);
      assert.equal(s.alt, `Step ${s.n}: ${s.text.replace(/\.$/, "")}`);
    });
    const build = steps.filter((s) => s.kind === "build");
    let before = [];
    for (const s of build) {
      assert.ok(s.added.length > 0 && s.added.every((i) => s.show.includes(i)), "the new pieces are in the picture");
      assert.ok(before.every((i) => s.show.includes(i)), "pieces stay once placed");
      assert.equal(s.show.length, before.length + s.added.length);
      before = s.show;
    }
    assert.deepEqual([...before].sort((a, b) => a - b), items.map((_, i) => i), "every piece gets placed");
    assert.ok(items[build[0].added[0]].printed, "the first step starts from a printed part");
    assert.ok(steps.some((s) => s.kind === "wire" && s.wiring.length === plan.wiring.length));
    assert.ok(steps.some((s) => s.kind === "code" && s.code.filename));
  }
  const car = B.deriveSteps(D.demoPlan("car")).steps.map((s) => s.text);
  assert.ok(car.indexOf("Pin the 2 printed motor mounts onto the plate.") > car.indexOf("Lay the printed chassis plate flat, holes up."));
  const at = (t) => { const i = car.indexOf(t); assert.ok(i >= 0, `missing step: ${t}`); return i; };
  assert.ok(at("Push a wheel onto each motor shaft.") > at("Bolt a TT motor to each mount with 2 M3 bolts and nuts."));
  // jim's deck after the drive: posts, the tray on them, jim on the tray, then the power bank
  const deck = ["Pin the 4 printed deck posts into the plate.", "Pin jim's printed tray onto the deck posts.",
                "Screw jim, the UNO Q, onto its tray, USB-C toward the back.", "Set the power bank in place and plug it into jim's USB-C."].map(at);
  assert.deepEqual(deck, [...deck].sort((a, b) => a - b)); assert.ok(deck[0] > at("Push a wheel onto each motor shaft."));
  assert.ok(!car.includes("Plug the power bank into jim's USB-C."), "jim's own power step isn't repeated as a tip");
  // the arm: the tray lies flat (no deck), then the servo posts and the mount on them
  const arm = B.deriveSteps(D.demoPlan("arm")).steps.map((s) => s.text);
  const ai = (t) => { const i = arm.indexOf(t); assert.ok(i >= 0, `missing arm step: ${t}`); return i; };
  assert.ok(ai("Pin jim's printed tray flat onto the plate.") < ai("Screw jim onto its tray."));
  assert.ok(ai("Screw jim onto its tray.") < ai("Pin the 4 printed servo posts into the plate.") && ai("Pin the 4 printed servo posts into the plate.") < ai("Pin the printed servo mount onto its posts."));
  // label order: "jim's tray" is its own step, never caught by the /^jim\b/ rule
  const { items: ci, steps: cs } = B.deriveSteps(D.demoPlan("car"));
  const trayStep = cs.find((s) => s.added.some((i) => ci[i].label === "jim's tray"));
  assert.deepEqual(trayStep.added.map((i) => ci[i].label), ["jim's tray"]);
  const jimStep = cs.find((s) => s.added.some((i) => ci[i].componentId === "unoq"));
  assert.ok(jimStep.n === trayStep.n + 1 && jimStep.added.length === 1);
  assert.ok(car.includes("Lift the wheels off the table for the first run."), "a tip from jim's steps, cut to one clause");
  // a plan without printed parts: jim's own steps, shortened, no pictures
  const imu = B.deriveSteps({ goal: "read the IMU", steps: ["Wire the MPU-6050 to jim as in the table (or use the Qwiic port).", "Run the script; keep it still while it starts, then turn it."] });
  assert.deepEqual(imu.steps.map((s) => [s.text, s.show]), [["Wire the MPU-6050 to jim as in the table.", null], ["Run the script.", null]]);
  assert.deepEqual(B.deriveSteps(null).steps, []);
  assert.equal(B.concise("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen for"),
               "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen.", "15 words, no dangling 'for'");
});

await ok("inventory: printed parts with size and count, bought parts with quantities, bolts and jim; have/need", () => {
  const inv = B.deriveInventory(D.demoPlan("car"));
  const by = Object.fromEntries(inv.items.map((i) => [i.name, i]));
  assert.equal(inv.key, B.planKey(D.demoPlan("car")));
  assert.equal(inv.items[0].name, "Arduino UNO Q (jim)", "jim first");
  assert.equal(inv.items[0].brain, true); assert.equal(inv.items[0].glyph, "board"); assert.equal(inv.items[0].defaultHave, true);
  assert.match(inv.items[0].note, /brain.*language model/i);
  assert.equal(inv.items.filter((i) => i.kind === "bought" && /UNO Q/.test(i.name)).length, 1, "jim once, though plan.have lists it too");
  assert.equal(by["Chassis plate"].kind, "printed"); assert.equal(by["Chassis plate"].qty, 1);
  assert.match(by["Chassis plate"].size, /112 x 80 x 3.2 mm/, "14 x 10 plate");
  assert.equal(by["TT motor mount"].qty, 2, "two mounts in the assembly");
  assert.equal(by["jim's tray (UNO Q mount)"].qty, 1); assert.equal(by["Deck post"].qty, 4);
  assert.equal(by["TT gear motors"].qty, 2); assert.equal(by["TT gear motors"].defaultHave, true, "jim's 'have' list");
  assert.equal(by["Small USB-C power bank"].defaultHave, true); assert.equal(by["Small USB-C power bank"].componentId, "power_bank_5v3a");
  assert.equal(by["Wheels"].qty, 2); assert.equal(by["Wheels"].note, "for the motor shafts"); assert.equal(by["Wheels"].defaultHave, false);
  assert.equal(by["M3 × 30 bolts and nuts"].qty, 4, "the count from the plan text"); assert.equal(by["M3 × 30 bolts and nuts"].glyph, "bolt");
  assert.ok(inv.items.every((i) => i.fit === true), "everything fits the demo car");
  assert.deepEqual(inv.unused, []); assert.deepEqual(inv.unknown, []);
  assert.equal(inv.items.filter((i) => i.kind === "printed").length, 4);
  assert.deepEqual(B.parseItem("a caster or skid for the front"), { qty: 1, name: "Caster or skid", note: "for the front" });
  assert.deepEqual(B.parseItem("4xAA battery pack"), { qty: 1, name: "4xAA battery pack", note: "" });
  const bolts = B.deriveInventory({ goal: "x", stl: [{ name: "tt_motor_mount", params: {} }], steps: ["Bolt it on with 2 M3 x 30 bolts and nuts."] });
  const b2 = bolts.items.find((i) => i.name === "M3 × 30 bolts and nuts");
  assert.ok(b2, JSON.stringify(bolts.items.map((i) => i.name))); assert.equal(b2.qty, 2, "a 1-motor plan: 2 bolts");
  assert.equal(bolts.items[0].name, "Arduino UNO Q (jim)", "an old plan without plan.board still lists jim");
  const arm = B.deriveInventory(D.demoPlan("arm"));
  assert.deepEqual(arm.items.map((i) => i.name), ["Arduino UNO Q (jim)", "Chassis plate", "Servo mount", "Servo arm (LEGO horn adapter)",
    "jim's tray (UNO Q mount)", "Deck post", "SG90 servo", "Jumper wires"], "no rows beyond the planner's lists (it decides jim's power)");
  assert.equal(B.deriveInventory(null).items.length, 0);
  // every printed part the components data knows has a name on the page
  const P = PARTS;
  for (const name of Object.keys(P.DATA_ROOT.printed)) assert.ok(Object.hasOwn(B.PRINTED_NAMES, name), `PRINTED_NAMES lacks ${name}`);
});
await ok("measure before printing: rows carry what to check; printed parts inherit it from what they hold", () => {
  const plan = D.demoPlan("car");
  const inv = B.deriveInventory(plan);
  const by = Object.fromEntries(inv.items.map((i) => [i.name, i]));
  assert.deepEqual(inv.measure.map((m) => m.id), plan.measure.map((m) => m.id), "the plan's own list");
  const ids = (n) => by[n].verify.map((v) => v.id);
  assert.deepEqual(ids("Arduino UNO Q (jim)"), ["unoq"]);
  assert.deepEqual(ids("jim's tray (UNO Q mount)"), ["unoq"], "the tray depends on jim's hole positions");
  assert.deepEqual(ids("TT motor mount"), ["tt_motor", "m3_bolt_30", "m3_nut"]);
  assert.deepEqual(ids("Chassis plate"), ["lego_technic"], "the LEGO pin fit, said once");
  assert.deepEqual(ids("Deck post"), []);
  assert.deepEqual(ids("Jumper wires"), [], "nothing to print against a wire");
  assert.deepEqual(ids("M3 × 30 bolts and nuts"), ["m3_bolt_30", "m3_nut"]);
  assert.ok(by["TT gear motors"].verify[0].what.includes("bolt hole spacing"));
  // an older plan without plan.measure: parts.js unverifiedFor fills it in
  const old = D.demoPlan("car"); delete old.measure;
  const inv2 = B.deriveInventory(old);
  assert.ok(inv2.measure.some((m) => m.id === "unoq" && m.what.length), JSON.stringify(inv2.measure.map((m) => m.id)));
  // a measured part: no chip
  const done = D.demoPlan("car"); done.measure = done.measure.filter((m) => m.id !== "tt_motor");
  assert.deepEqual(B.deriveInventory(done).items.find((i) => i.name === "TT gear motors").verify, []);
});
await ok("fit: a part with no room on the robot says so, with the reason and what would help", () => {
  const plan = { goal: "tiny car", have: ["2 TT gear motors", "L298N motor driver", "4xAA battery pack"], board: "unoq",
    stl: [{ name: "chassis_plate", params: { nx: 8, ny: 6 } }, { name: "tt_motor_mount", params: {} }, { name: "unoq_tray", params: {} },
          { name: "deck_post", params: {}, why: "print 4: they hold jim's tray above the plate" }], steps: [] };
  const inv = B.deriveInventory(plan);
  const off = inv.items.filter((i) => i.fit === false).map((i) => i.name);
  for (const n of ["Arduino UNO Q (jim)", "jim's tray (UNO Q mount)", "L298N motor driver"]) assert.ok(off.includes(n), `${n} in ${off}`);
  const jim = inv.items[0];
  assert.match(jim.misfit, /8 x 6 plate/); assert.ok(!/bigger plate/.test(jim.suggest), "14 x 10 is the largest plate: never ask for a bigger one");
  assert.match(jim.suggest, /^(Ask jim for a \d+ x \d+ plate|Keep it on the table)/);
  assert.equal(inv.items.find((i) => i.name === "TT gear motors").fit, true);
  const steps = B.deriveSteps(plan).steps.map((s) => s.text);
  assert.ok(steps.includes("Set jim's tray beside the robot: no room on this plate."), steps.join(" | "));
  assert.ok(steps.includes("Set jim beside the robot: no room on this plate."));
  // the planner's "use a ... (they don't fit as listed: ...)" need: the part, with the reason kept apart
  const sug = B.deriveInventory({ goal: "x", need: ["use a Cytron Maker Drive or a TB6612 breakout (they don't fit as listed: the 4 x AA battery holder (Keystone 2477) (58 x 63 mm) is too big)"] });
  const row = sug.items.find((i) => /Maker Drive/.test(i.name));
  assert.equal(row.name, "Cytron Maker Drive or a TB6612 breakout"); assert.match(row.why, /^they don't fit as listed/);
  // no layout fits (L298N + 4 x AA on the largest plate): the planner's suggestion, not a bigger plate
  const big = { ...plan, need: ["use a Cytron Maker Drive or a TB6612 breakout (they don't fit as listed: the 4 x AA battery holder (Keystone 2477) (58 x 63 mm) is too big)"],
    stl: [{ name: "chassis_plate", params: { nx: 14, ny: 10 } }, ...plan.stl.slice(1)] };
  const offs = B.deriveInventory(big).items.filter((i) => i.fit === false);
  assert.ok(offs.length, "something has no room");
  for (const i of offs) assert.equal(i.suggest, "Use a Cytron Maker Drive or a TB6612 breakout instead.");
  // a plan with nothing to print ("what can you build"): jim on the table, no tray step
  const solo = B.deriveSteps({ goal: "what can you build", board: "unoq", have: ["Arduino UNO Q (jim)"], steps: [] }).steps.map((x) => x.text);
  assert.deepEqual(solo, ["Set jim, the UNO Q, on the table."]);
});
await ok("unused / unknown: the plan's names come back beside the rows, not as rows", () => {
  const plan = { ...D.demoPlan("car"), unused: ["HC-SR04"], unknown: ["flux capacitor"] };
  const inv = B.deriveInventory(plan);
  assert.deepEqual(inv.unused, ["HC-SR04"]); assert.deepEqual(inv.unknown, ["flux capacitor"]);
  assert.ok(!inv.items.some((i) => /HC-SR04|flux/i.test(i.name)));
});
await ok("inventory: parts the camera was taught count as 'have'; your ticks are kept per plan", () => {
  const inv = B.deriveInventory(D.demoPlan("car"), { taught: ["wheel", "hc-sr04"] });
  const wheels = inv.items.find((i) => i.name === "Wheels");
  assert.equal(wheels.defaultHave, true); assert.equal(wheels.taught, "wheel");
  assert.equal(B.taughtMatch("Caster or skid", ["wheel"]), null);
  assert.equal(B.taughtMatch("SG90 servo", ["SG90 servos"]), "SG90 servos");
  const mem = new Map(), storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  let st = B.haveState(inv, B.loadHave(storage, inv.key));
  const before = B.progress(inv, st);
  assert.equal(before.text, `${before.ready} of ${inv.items.length} ready`);
  B.saveHave(storage, inv.key, { "print:chassis_plate": true, "buy:tt-gear-motors": false });
  st = B.haveState(inv, B.loadHave(storage, inv.key));
  assert.equal(st["print:chassis_plate"], true); assert.equal(st["buy:tt-gear-motors"], false, "your untick beats jim's 'have'");
  assert.equal(B.progress(inv, st).ready, before.ready);       // +1 plate, -1 motors
  assert.ok([...mem.keys()][0].startsWith("jimHave:"));
  assert.deepEqual(B.loadHave({ getItem: () => "{bad" }, "k"), {}, "junk in storage -> nothing ticked");
});
await ok("plans: newest is current; the same goal again with changes is an update that marks new and resized parts", () => {
  const s = new B.PlanStore();
  const car = D.demoPlan("car");
  assert.equal(s.add(car).kind, "new");
  assert.equal(s.add(JSON.parse(JSON.stringify(car))).kind, "same");
  const car2 = JSON.parse(JSON.stringify(car));
  car2.stl[0].params.nx = 12;                                 // jim made the plate bigger
  car2.have.push("2 wheels for the motor shafts".replace("2 wheels", "an ultrasonic sensor"));
  const r = s.add(car2);
  assert.equal(r.kind, "update"); assert.equal(r.entry.version, 2);
  assert.equal(r.entry.marks["print:chassis_plate"], "resized");
  assert.equal(r.entry.marks["buy:ultrasonic-sensor"], "new");
  assert.equal(r.entry.marks["print:tt_motor_mount"], undefined, "unchanged parts aren't tagged");
  assert.equal(s.add(D.demoPlan("arm")).kind, "new");
  assert.equal(s.current.key, B.planKey(D.demoPlan("arm")));
  assert.equal(s.entries.length, 2);
  s.select(B.planKey(car)); assert.equal(s.current.plan, car2);
  assert.notEqual(B.planSig(car), B.planSig(car2), "a size change changes the pictures' cache key");
});

// a fake three.js that counts WebGL contexts
function fakeThree({ fail = false } = {}) {
  const made = { attempts: 0, contexts: 0, disposed: 0, renders: 0, loads: 0 };
  class Obj { constructor() { this.children = []; this.position = { set() {} }; this.up = { set() {} }; this.matrix = { fromArray() {} }; }
    add(o) { this.children.push(o); } traverse(f) { f(this); for (const c of this.children) (c.traverse ? c.traverse(f) : f(c)); } lookAt() {} updateProjectionMatrix() {} }
  class Geo { dispose() { made.disposed++; } rotateX() {} }
  const T = { WebGLRenderer: class { constructor() { made.attempts++; if (fail) throw new Error("no WebGL"); made.contexts++; }
      setPixelRatio() {} setClearColor() {} setSize() {} render() { made.renders++; } },
    Scene: Obj, Group: Obj, PerspectiveCamera: Obj, HemisphereLight: Obj, DirectionalLight: Obj,
    Mesh: class extends Obj { constructor(g, m) { super(); this.geometry = g; this.material = m; } },
    MeshStandardMaterial: class { dispose() {} }, BoxGeometry: Geo, CylinderGeometry: Geo };
  const urls = { n: 0, revoked: [], createObjectURL() { return `blob:${++this.n}`; }, revokeObjectURL(u) { this.revoked.push(u); } };
  const thumbs = (IO) => TH.createThumbs({ loadThree: async () => { made.loads++; return T; }, shellsGeometry: () => new Geo(),
    buildPart: STL.buildPart, extent: A.extent, stepLook: B.stepLook, IO, urls,
    makeCanvas: () => ({ toBlob(cb) { cb({ size: 1 }); }, addEventListener() {} }) });
  return { T, made, urls, thumbs };
}
await ok("thumbnails: one shared WebGL context for every picture; cached by part+params and plan+step; geometry disposed", async () => {
  const f = fakeThree(), t = f.thumbs(undefined);
  const car = D.demoPlan("car"), arm = D.demoPlan("arm");
  const jobs = [];
  for (const plan of [car, arm]) {
    for (const s of plan.stl) jobs.push(t.part(s.name, s.params, B.stableParams));
    const { items, steps } = B.deriveSteps(plan);
    for (const st of steps) if (st.show) jobs.push(t.step(B.planSig(plan), st, items));
  }
  const urls = await Promise.all(jobs);
  assert.ok(urls.every((u) => /^blob:/.test(u)), "every picture drawn");
  assert.equal(f.made.attempts, 1); assert.equal(f.made.contexts, 1, "never more than one WebGL context");
  assert.equal(t.stats.contexts, 1);
  const n = f.made.renders;
  const distinct = new Set(urls).size;          // the same part + params in both plans (jim's tray) is drawn once
  assert.equal(n, distinct); assert.ok(distinct < urls.length);
  assert.ok(f.made.disposed >= n, "geometries disposed after each picture");
  const again = await t.part(car.stl[0].name, { ...car.stl[0].params }, B.stableParams);
  assert.equal(f.made.renders, n, "same part + params: from the cache"); assert.equal(again, urls[0]);
  await t.part(car.stl[0].name, { ...car.stl[0].params, nx: 12 }, B.stableParams);
  assert.equal(f.made.renders, n + 1, "new size: a new picture");
  assert.equal(TH.partKey("chassis_plate", { ny: 6, nx: 10 }, B.stableParams), TH.partKey("chassis_plate", { nx: 10, ny: 6 }, B.stableParams), "param order doesn't matter");
  const keep = new Set(t.keys().slice(0, 3));
  t.prune(keep); await tick();
  assert.equal(t.keys().length, 3); assert.equal(f.urls.revoked.length, distinct + 1 - 3, "the rest are revoked");
});
await ok("thumbnails: no WebGL -> placeholders (null), and no second try at a context", async () => {
  const f = fakeThree({ fail: true }), t = f.thumbs(undefined);
  const car = D.demoPlan("car");
  const a = await t.part(car.stl[0].name, car.stl[0].params, B.stableParams);
  const b = await t.part(car.stl[1].name, car.stl[1].params, B.stableParams);
  assert.equal(a, null); assert.equal(b, null); assert.ok(t.failed);
  assert.equal(f.made.attempts, 1, "tried once"); assert.equal(f.made.contexts, 0);
});
await ok("thumbnails: lazy -- nothing loads or renders until the picture scrolls into view", async () => {
  const f = fakeThree();
  let ioCb = null; const observed = new Set();
  class IO { constructor(cb) { ioCb = cb; } observe(el) { observed.add(el); } unobserve(el) { observed.delete(el); } }
  const t = f.thumbs(IO);
  const car = D.demoPlan("car"), img = {}, img2 = {}, got = [];
  t.observe(img, () => t.part(car.stl[0].name, car.stl[0].params, B.stableParams), (u) => got.push(u));
  t.observe(img2, () => t.part(car.stl[1].name, car.stl[1].params, B.stableParams), (u) => got.push(u));
  await tick();
  assert.equal(f.made.loads, 0, "three.js not even loaded yet"); assert.equal(f.made.renders, 0);
  ioCb([{ target: img, isIntersecting: false }]); await tick();
  assert.equal(f.made.renders, 0);
  ioCb([{ target: img, isIntersecting: true }]); for (let i = 0; i < 5; i++) await tick();
  assert.equal(f.made.renders, 1); assert.deepEqual(got, ["blob:1"]); assert.ok(!observed.has(img));
  t.forget(img2); assert.ok(!observed.has(img2), "a removed picture stops being watched");
});

// the Build tab with the fake DOM
function buildTabHarness({ canAR = true } = {}) {
  const { doc } = fakeDom();
  FakeEl.prototype.replaceChildren = function (...k) { for (const c of [...this.children]) c.remove(); k.forEach((c) => this.appendChild(c)); };
  FakeEl.prototype.replaceWith = function (n) { const p = this.parentElement; if (!p) return; const i = p.children.indexOf(this); p.children[i] = n; n.parentElement = p; this.parentElement = null; };
  const root = new FakeEl("div", doc); doc.body.appendChild(root);
  const mem = new Map(), storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const calls = { observe: 0, previews: [], ar: [] };
  const thumbs = { observe(img, job, done) { calls.observe++; (calls.jobs ||= []).push({ img, job, done }); }, forget() {}, prune(keep) { calls.kept = keep; } };
  const tab = new BT.BuildTab({ root, doc, storage, thumbs, canShowAR: () => canAR,
    openPreview: (o) => { calls.previews.push(o); return Promise.resolve(); }, openAR: (p) => calls.ar.push(p), taught: () => [] });
  const find = (pred, from = root) => from.all().filter((e) => e.classList && pred(e));
  const byCls = (c, from) => find((e) => e.classList.contains(c), from);
  return { doc, root, tab, calls, mem, byCls, find };
}
await ok("Build tab: parts list, progress, See it in AR, steps with pictures (lazy), tap to tick 'have'", () => {
  const h = buildTabHarness();
  assert.equal(h.tab.add(D.demoPlan("car"), { demo: true }).kind, "new");
  const rows = h.byCls("irow");
  const inv = B.deriveInventory(D.demoPlan("car"));
  assert.equal(rows.length, inv.items.length);
  assert.deepEqual(h.byCls("igroup").map((e) => e.textContent), ["The brain", "To print", "To get"]);
  assert.ok(rows[0].classList.contains("brain") && rows[0].all().some((e) => e.textContent === "Arduino UNO Q (jim)"), "jim's row first");
  assert.equal(h.byCls("demobadge")[0].textContent, "Demo plan");
  const ar = h.byCls("arbutton")[0]; ar.onclick(); assert.equal(h.calls.ar.length, 1);
  assert.equal(h.byCls("iprint").length, 4, "a Print action on each printed part");
  const prog = h.byCls("bprogtext")[0];
  const steps = B.deriveSteps(D.demoPlan("car")).steps;
  assert.equal(h.byCls("stepcard").length, steps.length);
  assert.equal(h.calls.observe, 4 + steps.filter((s) => s.show).length, "pictures are only queued, drawn when seen");
  const img = h.byCls("stepimg")[0].children[0];
  assert.equal(img.alt, steps[0].alt);
  // a missing picture becomes a placeholder with words
  const job = h.calls.jobs.find((j) => j.img === img); job.done(null);
  assert.equal(h.byCls("stepimg")[0].children[0].classList.contains("ph"), true);
  // tick "have" on the chassis plate: progress and storage follow
  const plateRow = rows.find((r) => r.all().some((e) => e.textContent === "Chassis plate"));
  const chk = h.byCls("icheck", plateRow)[0];
  const before = prog.textContent;
  assert.equal(chk.getAttribute("aria-pressed"), "false");
  chk.onclick();
  assert.equal(chk.getAttribute("aria-pressed"), "true"); assert.match(chk.getAttribute("aria-label"), /have it/);
  assert.notEqual(prog.textContent, before);
  assert.equal(JSON.parse([...h.mem.values()][0])["print:chassis_plate"], true);
  // tap a step picture: the full-screen 3D view at that step
  h.byCls("stepimg")[2].onclick();
  const pv = h.calls.previews[0];
  assert.equal(pv.fullscreen, true); assert.equal(pv.pieces.length, steps[2].show.length); assert.match(pv.title, /^Step 3$/);
  assert.equal(pv.look(pv.pieces[pv.pieces.length - 1]).color, 0xff8a1f, "the newly added piece is highlighted");
});
await ok("Build tab: a changed plan re-renders in place with New tags; a second plan adds a picker; ticks survive", () => {
  const h = buildTabHarness();
  h.tab.add(D.demoPlan("car"));
  const plateRow = () => h.byCls("irow").find((r) => r.all().some((e) => e.textContent === "Chassis plate"));
  h.byCls("icheck", plateRow())[0].onclick();                          // tick the plate
  assert.equal(h.byCls("tag").length, 0, "nothing tagged on a first plan");
  const car2 = D.demoPlan("car"); car2.stl[0].params.nx = 12; car2.need.push("an ultrasonic sensor");
  assert.equal(h.tab.add(car2).kind, "update");
  const tags = h.byCls("tag").map((t) => t.textContent).sort();
  assert.deepEqual(tags, ["New", "New size"]);
  assert.equal(h.byCls("icheck", plateRow())[0].getAttribute("aria-pressed"), "true", "ticks kept through the update");
  assert.equal(h.find((e) => e.tagName === "SELECT").length, 0, "one plan: no picker");
  h.tab.add(D.demoPlan("arm"));
  const sel = h.find((e) => e.tagName === "SELECT")[0];
  assert.ok(sel, "two plans: a picker");
  assert.equal(sel.children.length, 2); assert.equal(sel.value, B.planKey(D.demoPlan("arm")), "the newest is current");
  assert.equal(h.byCls("bgoal")[0].textContent, "A servo arm that waves hello");
  sel.value = B.planKey(car2); sel.onchange();
  assert.match(h.byCls("bgoal")[0].textContent, /robot car/);
  assert.equal(h.byCls("arbutton").length, 1, "one See it in AR button");
  assert.ok(h.calls.kept && h.calls.kept.size > 0, "old pictures pruned to what the stored plans use");
});
await ok("Build tab: built around jim; measure chips open a calm sheet; no-room rows; unused / unknown; power wiring first", () => {
  const h = buildTabHarness();
  h.tab.add(D.demoPlan("car"));
  const jim = h.byCls("bjim")[0];
  assert.match(jim.all().map((e) => e.textContent || "").join(" "), /Built around jim.*Arduino UNO Q.*language model/);
  assert.ok(jim.children.some((c) => c.tagName === "SVG"), "a tiny board icon");
  // one summary chip, and a chip on each row that has something to measure
  const all = h.byCls("mchip").filter((c) => c.classList.contains("all"));
  assert.equal(all.length, 1); assert.match(all[0].textContent, /^Measure before printing · 10 parts$/);
  const rowChips = h.byCls("mchip").filter((c) => !c.classList.contains("all"));
  const inv = B.deriveInventory(D.demoPlan("car"));
  assert.equal(rowChips.length, inv.items.filter((i) => i.verify.length).length);
  assert.ok(rowChips.every((c) => c.textContent === "Measure before printing" && /Open the list/.test(c.getAttribute("aria-label"))));
  const motorRow = h.byCls("irow").find((r) => r.all().some((e) => e.textContent === "TT gear motors"));
  h.byCls("mchip", motorRow)[0].onclick();
  const dlg = h.doc.body.children.find((c) => c.tagName === "DIALOG" && c.classList.contains("measuresheet"));
  assert.ok(dlg && dlg.getAttribute("open") === "");
  const text = dlg.all().map((e) => e.textContent).join(" | ");
  assert.match(text, /Measure before printing/); assert.match(text, /TT gear motor/); assert.match(text, /Bolt hole spacing/);
  assert.ok(!/warning|danger|error/i.test(text), "calm wording");
  assert.match(dlg.getAttribute("aria-label"), /TT gear motors/);
  h.byCls("sheettop", dlg)[0].children[1].onclick();
  assert.ok(!h.doc.body.children.includes(dlg), "Done closes it");
  all[0].onclick();
  const dlg2 = h.doc.body.children.find((c) => c.tagName === "DIALOG" && c.classList.contains("measuresheet"));
  assert.equal(h.byCls("mpart", dlg2).length, 10, "the summary chip lists every part");
  assert.equal(h.byCls("misfit").length, 0); assert.equal(h.byCls("iextra").length, 0, "no unused / unknown section when empty");
  // wiring: Power first, jim's rows carry the board glyph
  const wire = h.byCls("stepmore").find((d) => d.all().some((e) => /connections$/.test(e.textContent || "")));
  assert.deepEqual(h.byCls("wgroup", wire).map((e) => e.textContent), ["Power", "Signals"]);
  const power = BT.splitWiring(D.demoPlan("car").wiring).power.map((w) => w.from);
  assert.ok(power.includes("power bank USB-C (5 V, 3 A)") && power.includes("battery +") && power.includes("Maker Drive 5VO"), power.join(", "));
  assert.ok(h.byCls("wjim", wire).length >= 5 && h.byCls("wjim", wire).every((li) => li.children[0].tagName === "SVG"));

  // a plate with no room, and parts jim won't use or doesn't know
  const h2 = buildTabHarness();
  h2.tab.add({ goal: "tiny car", have: ["2 TT gear motors", "L298N motor driver", "4xAA battery pack"], board: "unoq",
    unused: ["HC-SR04"], unknown: ["flux capacitor"], steps: [],
    stl: [{ name: "chassis_plate", params: { nx: 8, ny: 6 } }, { name: "tt_motor_mount", params: {} }, { name: "unoq_tray", params: {} }] });
  const mis = h2.byCls("misfit");
  assert.ok(mis.length >= 3, `${mis.length} rows with no room`);
  assert.ok(mis.every((r) => h2.byCls("ifit", r)[0].textContent === "No room on the robot"));
  assert.match(h2.byCls("ifitwhy", mis[0])[0].textContent, /8 x 6 plate\. (Ask jim for a|Keep it on the table)/);
  const extra = h2.byCls("iextra").map((b) => b.all().map((e) => e.textContent).join(" | "));
  assert.equal(extra.length, 2);
  assert.match(extra[0], /Not used in this build.*HC-SR04/); assert.match(extra[1], /I don't recognize.*flux capacitor/);
});
await ok("Build tab: Start building shows one step at a time with Back / Next and dots", () => {
  const h = buildTabHarness();
  h.tab.add(D.demoPlan("arm"));
  h.byCls("startbuild")[0].onclick();
  const box = h.doc.body.children.find((c) => c.classList && c.classList.contains("stepper"));
  assert.ok(box && box.classList.contains("fs"), "full screen");
  const n = B.deriveSteps(D.demoPlan("arm")).steps.length;
  const count = h.byCls("stepcount", box)[0], dots = h.byCls("dots", box)[0];
  const [back, next] = h.byCls("steppernav", box)[0].children;
  assert.equal(count.textContent, `Step 1 of ${n}`); assert.equal(back.disabled, true);
  assert.equal(dots.children.length, n); assert.ok(dots.children[0].classList.contains("on"));
  next.onclick(); assert.equal(count.textContent, `Step 2 of ${n}`); assert.ok(dots.children[1].classList.contains("on"));
  back.onclick(); assert.equal(count.textContent, `Step 1 of ${n}`);
  for (let i = 1; i < n; i++) next.onclick();
  assert.equal(next.textContent, "Done");
  next.onclick();
  assert.ok(!h.doc.body.children.includes(box), "Done closes it");
});
await ok("Build tab: the Print sheet has Preview in 3D, and Download / Share when the file is ready", () => {
  const h = buildTabHarness();
  h.tab.prepareSTL = (s) => STL.prepare(s);
  h.tab.add(D.demoPlan("car"));
  h.byCls("iprint")[0].onclick();
  const dlg = h.doc.body.children.find((c) => c.tagName === "DIALOG");
  assert.ok(dlg && dlg.getAttribute("open") === "", "opened (no showModal in the fake)");
  const labels = h.byCls("sheetacts", dlg)[0].children.map((b) => b.textContent);
  assert.deepEqual(labels, ["Preview in 3D", "Download STL"], "Share only where the browser can share files");
  h.byCls("sheetacts", dlg)[0].children[0].onclick();
  assert.equal(h.calls.previews[0].name, "chassis_plate");
});
await ok("index.html: plans go to the Build tab module; three.js warms only on the Build tab", () => {
  const sp = html.slice(html.indexOf("function showPlan("), html.indexOf("// ---- voice in"));
  assert.match(sp, /buildTab\.add\(p, \{ demo: !!opts\.demo \}\)/);
  assert.match(sp, /screens\.notifyPlan\(r\.kind === "update" \? "Build plan updated" : ""\)/);
  assert.ok(!sp.includes("screens.show("), "a new plan never switches the tab by itself");
  assert.ok(!/loadARLibs\(\)/.test(sp.slice(0, sp.indexOf("function warmAR"))), "no three.js load when a plan arrives off the Build tab");
  assert.match(html, /if \(name === "build"\) warmAR\(\);/);
  assert.match(html, /createThumbs\(\{ loadThree, shellsGeometry, buildPart, extent, stepLook, log: dbg \}\)/);
  const bt = fs.readFileSync(join(SITE, "buildtab.js"), "utf8");
  assert.match(bt, /if \(e\.demo\) this\.el\("span", "demobadge", "Demo plan", head\)/);
});

// ── Dec 8, fourth pass: the Stats tab (stats.js, charts.js, statstab.js) ─────────────────
const SX = await imp("stats.js");
const CH = await imp("charts.js");
const STB = await imp("statstab.js");
const BENCH = JSON.parse(fs.readFileSync(join(SITE, "bench.json"), "utf8"));

await ok("stats: old log records (no ts / planner_kind / llm) parse, and the planner name gives the kind", () => {
  const old = SX.parseLog({ command: "show a heart", planner: "rules (instant)", plan: [{ skill: "show_icon", icon: "heart" }], plan_ms: 1, results: ["ok"], ok: true, total_ms: 420 }, 1765190000000);
  assert.equal(old.kind, "rule"); assert.deepEqual(old.skills, ["show_icon"]); assert.equal(old.llm, null);
  assert.equal(old.tsKnown, false); assert.equal(old.ts, 1765190000); assert.equal(old.totalMs, 420); assert.equal(old.refused, false);
  assert.equal(SX.parseLog({ command: "x", planner: "intent (instant)", plan: [] }).kind, "intent");
  assert.equal(SX.parseLog({ command: "x", planner: "Qwen3-1.7B (cached)", plan: [] }).kind, "cache");
  assert.equal(SX.parseLog({ command: "x", planner: "rules (LLM down)", plan: [] }).kind, "fallback");
  const r = SX.parseLog({ command: "weather?", planner: "Qwen3-1.7B", plan: [{ skill: "refuse", reason: "no" }], plan_ms: 9000 });
  assert.equal(r.kind, "llm"); assert.equal(r.refused, true);
  assert.equal(SX.parseLog(JSON.stringify({ command: "json text", planner: "intent (instant)" })).kind, "intent", "JSON text works too");
  for (const junk of [null, 5, "not json", {}, { command: 3 }]) assert.equal(SX.parseLog(junk), null);
});
await ok("stats: Jim's real /log (prompt_tokens = new tokens only, cached separate) counts the cache in the prompt", () => {
  // Exactly what the board sent on Dec 8 for "show me something happy on the matrix please".
  const e = SX.parseLog({ ts: 1796709524.737, command: "show me something happy on the matrix please", planner: "llm:Qwen3-1.7B-Q4_K_M",
    planner_kind: "llm", refused: false, skills: ["show_icon"], plan: [{ skill: "show_icon", icon: "smile" }], total_ms: 16881,
    llm: { prompt_tokens: 17, cached_tokens: 1315, gen_tokens: 19, prompt_ms: 7131.4, gen_ms: 9687.8, gen_tok_s: 1.86 } });
  assert.equal(e.llm.promptTokens, 1332); assert.equal(e.llm.cachedTokens, 1315);
  // the page's own convention (prompt already includes the cache) is left alone
  const d = SX.parseLog({ command: "x", planner_kind: "llm", llm: { prompt_tokens: 790, cached_tokens: 742, gen_tokens: 20 } });
  assert.equal(d.llm.promptTokens, 790);
});
await ok("stats: new log records carry kind, refusal, skills and the model's numbers; extra fields are ignored", () => {
  const e = SX.parseLog({ ts: 1765190100, command: "scroll hi", planner: "Qwen3-1.7B", planner_kind: "llm", refused: false, skills: ["scroll_text"],
    plan: [{ skill: "scroll_text", text: "hi" }], plan_ms: 7400, ok: true, total_ms: 8000, future_field: { x: 1 },
    llm: { model: "Qwen3-1.7B-Q4_K_M", prompt_version: "v5", prompt_hash: "abc", prompt_tokens: 812, cached_tokens: 742, gen_tokens: 30,
           prompt_ms: 4300, gen_ms: 6000, prompt_tok_s: 16.3, max_tokens: 256, temperature: 0, grammar: "json-schema", raw: "x".repeat(900),
           postprocess: ["trimmed", 7] } });
  assert.equal(e.kind, "llm"); assert.equal(e.tsKnown, true); assert.deepEqual(e.skills, ["scroll_text"]);
  assert.equal(e.llm.promptTokens, 812); assert.equal(e.llm.cachedTokens, 742); assert.equal(e.llm.genTokens, 30);
  assert.equal(e.llm.genTokS, 5, "worked out from tokens and time when missing");
  assert.equal(e.llm.raw.length, 400, "raw output capped at 400 characters");
  assert.deepEqual(e.llm.postprocess, ["trimmed"], "only strings");
  assert.equal(SX.parseLog({ command: "x", planner_kind: "refused", refused: true }).kind, "refused");
  assert.equal(SX.parseLog({ command: "x", planner_kind: "weird", planner: "intent (instant)" }).kind, "intent", "unknown kind -> from the planner name");
});
await ok("stats: aggregation -- medians, percentages, the kind mix, latency split, tokens", () => {
  const recs = [
    { command: "a", planner_kind: "rule", plan_ms: 1 }, { command: "b", planner_kind: "intent", plan_ms: 0 }, { command: "c", planner_kind: "cache", plan_ms: 2 },
    { command: "d", planner_kind: "llm", refused: true, llm: { prompt_ms: 2000, gen_ms: 6000, prompt_tokens: 800, cached_tokens: 900, gen_tokens: 20, gen_tok_s: 4 } },
    { command: "e", planner_kind: "llm", llm: { prompt_ms: 1000, gen_ms: 3000, prompt_tokens: 790, cached_tokens: 742, gen_tokens: 12, gen_tok_s: 5 } },
    { command: "f", planner: "Qwen3-1.7B", plan_ms: 12000 },                     // an old LLM record: no breakdown
  ].map((r) => SX.parseLog(r));
  const a = SX.aggregate(recs);
  assert.equal(a.count, 6); assert.equal(a.instant, 3); assert.equal(a.instantPct, 50); assert.equal(a.llmPct, 50); assert.equal(a.refusals, 1);
  assert.equal(a.medianLlmMs, 8000, "median of 8000, 4000, 12000");
  assert.equal(a.meanGenTokS, 4.5);
  assert.deepEqual(a.mix.map((m) => [m.kind, m.n]), [["llm", 3], ["rule", 1], ["intent", 1], ["cache", 1], ["fallback", 0], ["refused", 0]]);
  assert.deepEqual(a.latency.map((c) => [c.instant, c.promptMs, c.genMs, c.ms]),
    [[true, null, null, 1], [true, null, null, 0], [true, null, null, 2], [false, 2000, 6000, 8000], [false, 1000, 3000, 4000], [false, null, null, 12000]]);
  // 800 read + 900 cached (Jim's board convention): the prompt is the sum, and cached never exceeds it
  assert.deepEqual([a.tokens[0].prompt, a.tokens[0].cached], [1700, 900], "cache counted inside the prompt");
  assert.equal(a.speed.length, 2);
  assert.equal(SX.median([3, 1, 2]), 2); assert.equal(SX.median([4, 1, 2, 3]), 2.5); assert.equal(SX.median([]), null);
  assert.equal(SX.aggregate([]).instantPct, null);
  assert.equal(SX.aggregate(recs, { last: 2 }).latency.length, 2, "the charts use the last N");
});
await ok("stats: the store keeps the last 100 in localStorage, survives a reload, and clears", () => {
  const mem = new Map(), storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const s = new SX.StatsStore({ storage });
  for (let i = 0; i < 130; i++) s.add({ ts: 1000 + i, command: `c${i}`, planner_kind: "rule" });
  assert.equal(s.entries.length, 100); assert.equal(s.entries[0].command, "c30"); assert.equal(s.entries[99].command, "c129");
  s.setModel({ model: "Qwen3-1.7B", state: "ready" });
  const s2 = new SX.StatsStore({ storage });
  assert.equal(s2.entries.length, 100); assert.equal(s2.model.model, "Qwen3-1.7B");
  assert.equal(s.add("junk"), null); assert.equal(s.entries.length, 100);
  s2.clear(); assert.equal(new SX.StatsStore({ storage }).entries.length, 0);
  mem.set("jimStats", "{broken"); assert.equal(new SX.StatsStore({ storage }).entries.length, 0, "junk in storage -> empty");
  const d = new SX.StatsStore({ storage: { getItem() { throw new Error("no"); }, setItem() { throw new Error("must not write"); } }, persist: false });
  d.add({ command: "x" }); assert.equal(d.entries.length, 1, "demo store: memory only");
});
await ok("stats: /llm summary parses with every field optional", () => {
  const m = SX.parseModel(SX.sampleData().model);
  assert.equal(m.model, "Qwen3-1.7B"); assert.equal(m.paramsB, 1.7); assert.equal(m.quant, "Q4_K_M"); assert.equal(m.ctx, 3072);
  assert.equal(m.threads, 4); assert.equal(m.state, "ready"); assert.deepEqual(m.bench, { llmAlone: 86, checks: 91, wholeApp: 99 });
  const p = SX.parseModel('{"state":"melting","model":"x"}');
  assert.equal(p.state, null); assert.equal(p.ctx, null); assert.equal(SX.parseModel("nope"), null);
});
await ok("stats: demo sample data is realistic -- instant and LLM commands, tokens, a refusal, a ready model", () => {
  const { recs, model } = SX.sampleData(1765190000);
  const e = recs.map((r) => SX.parseLog(r));
  assert.ok(e.every(Boolean));
  const a = SX.aggregate(e);
  assert.ok(a.count >= 20 && a.llmCount >= 8 && a.instant >= 8, JSON.stringify([a.count, a.llmCount, a.instant]));
  assert.ok(a.refusals >= 1);
  assert.ok(a.medianLlmMs > 4000 && a.medianLlmMs < 20000, `median ${a.medianLlmMs}`);
  assert.ok(a.meanGenTokS > 3 && a.meanGenTokS < 7);
  assert.ok(e.filter((x) => x.llm).every((x) => x.llm.cachedTokens <= x.llm.promptTokens && x.llm.raw.length > 0));
  assert.equal(model.state, "ready"); assert.equal(model.ctx, 3072);
});

// charts with the fake DOM
function chartDom() {
  const { doc } = fakeDom();
  FakeEl.prototype.replaceChildren = function (...k) { for (const c of [...this.children]) c.remove(); k.forEach((c) => this.appendChild(c)); };
  return doc;
}
const tagged = (root, tag) => root.all().filter((e) => e.tagName === tag.toUpperCase());
await ok("charts: every chart has a title, a summary as its aria-label, and a 'Show as table' toggle with the same numbers", () => {
  const C = new CH.Charts(chartDom());
  const fig = C.columns({ title: "Time", summary: "Two commands.", fmt: String,
    cols: [{ tip: "<b>a</b>", parts: [{ cls: "m-prompt", v: 10 }, { cls: "m-gen", v: 30 }] }, { tip: "b", parts: [{ cls: "m-instant", v: 0, min: 3 }] }],
    legend: [{ cls: "m-prompt", label: "Prompt" }, { cls: "m-gen", label: "Writing" }],
    table: { head: ["Command", "Ms"], rows: [["<b>a</b>", 40], ["b", 0]] } });
  const svg = tagged(fig, "svg")[0];
  assert.equal(svg.getAttribute("role"), "img"); assert.equal(svg.getAttribute("aria-label"), "Time. Two commands.");
  const table = tagged(fig, "table")[0], btn = fig.all().find((e) => e.classList && e.classList.contains("tablebtn"));
  assert.equal(table.hidden, true); assert.equal(btn.getAttribute("aria-expanded"), "false");
  btn.onclick(); assert.equal(table.hidden, false); assert.equal(btn.getAttribute("aria-expanded"), "true"); assert.equal(btn.textContent, "Hide table");
  btn.onclick(); assert.equal(table.hidden, true);
  assert.equal(tagged(table, "tr").length, 3, "a header row + one per column");
  assert.ok(tagged(fig, "th").some((t) => t.textContent === "<b>a</b>"), "user text stays text (textContent)");
  assert.equal(tagged(fig, "li").length, 2, "a legend for two series");
  const marks = tagged(svg, "path").filter((p) => /\bmark\b/.test(p.getAttribute("class")));
  assert.deepEqual(marks.map((m) => m.getAttribute("class")), ["mark m-prompt", "mark m-gen", "mark m-instant"]);
  const one = C.columns({ title: "One", summary: "s", fmt: String, cols: [{ tip: "x", parts: [{ cls: "m-gen", v: 5 }] }], legend: [{ cls: "m-gen", label: "Writing" }] });
  assert.equal(tagged(one, "ul").length, 0, "no legend for one series");
  // bars never wider than 24 px, even with few columns
  const wide = C.columns({ title: "W", summary: "s", fmt: String, cols: [{ tip: "x", parts: [{ cls: "m-gen", v: 5 }] }] });
  const d = tagged(wide, "path").find((p) => /mark/.test(p.getAttribute("class"))).getAttribute("d");
  const xs = [...d.matchAll(/[MHLQ]\s?(-?[\d.]+)/g)].map((m) => Number(m[1]));
  assert.ok(Math.max(...xs) - Math.min(...xs) <= 24.01, d);
  assert.equal(CH.niceMax(7300), 10000); assert.equal(CH.niceMax(180), 200); assert.equal(CH.niceMax(0), 1);
  const line = C.line({ title: "Speed", summary: "s", points: [4, 5, 4.5], fmt: String, table: { head: ["a"], rows: [["1"]] } });
  assert.ok(tagged(line, "circle").some((c) => c.getAttribute("r") === "4"), "end dot");
  assert.equal(tagged(line, "svg")[0].getAttribute("aria-label"), "Speed. s");
});
function statsHarness(store) {
  const doc = chartDom();
  const root = new FakeEl("div", doc); doc.body.appendChild(root);
  const tab = new STB.StatsTab({ root, doc, store, loadBench: async () => BENCH });
  const byCls = (c, from = root) => from.all().filter((e) => e.classList && e.classList.contains(c));
  return { doc, root, tab, byCls };
}
await ok("Stats tab: sample data -> labeled, model card, five numbers, charts with tables, recent activity", async () => {
  const store = new SX.StatsStore({ persist: false });
  const sd = SX.sampleData(); sd.recs.forEach((r) => store.add(r)); store.setModel(sd.model); store.sample = true;
  const h = statsHarness(store);
  h.tab.render(); await tick(); await tick();
  assert.equal(h.byCls("samplebadge")[0].textContent, "Sample data");
  const dd = h.byCls("mgrid")[0].all().filter((e) => e.tagName === "DD").map((e) => e.textContent);
  for (const v of ["1.7B", "Q4_K_M", "3,072 tokens", "4", "2,210 MB"]) assert.ok(dd.includes(v), `${v} in ${dd}`);
  assert.ok(dd.some((v) => /^v5/.test(v)));
  assert.match(h.byCls("statepill")[0].all().map((e) => e.textContent).join("") + h.byCls("statepill")[0].children.map((c) => c.textContent).join(""), /Ready · warmed up in 118 s/);
  assert.equal(h.byCls("tile").length, 5);
  assert.deepEqual(h.byCls("tlabel").map((t) => t.textContent), ["Commands", "Answered instantly", "Median LLM time", "Writing speed", "Refusals"]);
  const figs = h.byCls("chart");
  assert.ok(figs.length >= 7, `${figs.length} charts (5 + 2 benchmark)`);
  for (const f of figs) {
    assert.ok(tagged(f, "svg")[0].getAttribute("aria-label").length > 10);
    assert.ok(f.all().some((e) => e.classList && e.classList.contains("tablebtn")), "each chart has a table view");
  }
  assert.ok(figs.some((f) => /Five models compared/.test(f.children[0].textContent)), "benchmark from bench.json");
  assert.equal(h.byCls("arow").length, Math.min(30, sd.recs.length));
  assert.equal(h.byCls("clearstats").length, 0, "nothing to clear in the demo");
});
await ok("Stats tab: tapping a command shows what the model wrote, the checks, the plan and the timing", () => {
  const store = new SX.StatsStore({ persist: false });
  const sd = SX.sampleData(); sd.recs.forEach((r) => store.add(r));
  const h = statsHarness(store);
  h.tab.render();
  const llm = [...store.entries].reverse().find((e) => e.llm && e.llm.postprocess.length);
  const row = h.byCls("arow").find((b) => b.getAttribute("aria-label").startsWith(llm.command));
  row.onclick();
  const dlg = h.doc.body.children.filter((c) => c.tagName === "DIALOG").pop();
  const text = dlg.all().map((e) => e.textContent).join("\n");
  assert.ok(text.includes(llm.llm.raw), "the raw output");
  assert.ok(llm.llm.postprocess.every((p) => text.includes(p)), "the checks that fired");
  assert.ok(text.includes(JSON.stringify(llm.plan, null, 2)), "the full plan");
  for (const k of ["Reading the prompt", "Writing the answer", "Total, with running it", "From the cache", "Temperature"]) assert.ok(text.includes(k), k);
  const inst = [...store.entries].reverse().find((e) => e.kind === "rule");
  h.byCls("arow").find((b) => b.getAttribute("aria-label").startsWith(inst.command)).onclick();
  const d2 = h.doc.body.children.filter((c) => c.tagName === "DIALOG").pop();
  assert.ok(d2.all().some((e) => /answered without the language model/.test(e.textContent)));
});
await ok("Stats tab: empty -> a friendly note; Clear needs two taps", () => {
  const mem = new Map(), storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const store = new SX.StatsStore({ storage });
  const h = statsHarness(store);
  h.tab.render();
  assert.ok(h.root.all().some((e) => /No commands yet/.test(e.textContent)));
  assert.ok(h.root.all().some((e) => /Waiting for Jim's model info/.test(e.textContent)));
  store.add({ command: "show a heart", planner: "rules (instant)" });
  h.tab.render();
  const clr = h.byCls("clearstats")[0];
  clr.onclick(); assert.equal(store.entries.length, 1); assert.equal(clr.textContent, "Tap again to clear");
  clr.onclick(); assert.equal(store.entries.length, 0);
  clearTimeout(h.tab.clearArmed);
});
await ok("index.html: Stats is wired to /log and the retained /llm, demo uses labeled sample data, bench.json is complete", () => {
  assert.match(html, /llm: `ME193\/q\/\$\{NAME\}\/llm`/);
  assert.match(html, /client\.subscribe\(\[[^\]]*T\.log[^\]]*T\.llm\]\)/);
  const msg = html.slice(html.indexOf('client.on("message"'), html.indexOf("// ---- build plans"));
  assert.ok(msg.indexOf("if (topic === T.llm)") < msg.indexOf("if (packet.retain) return;"), "/llm is read although it's retained");
  assert.match(msg, /statsLog\(rec\); flow\.onLog\(rec\);/);
  assert.match(html, /const statsStore = DEMO \? new StatsStore\(\{ persist: false \}\)/);
  assert.match(html, /statsStore\.sample = true;/);
  assert.match(html, /if \(name === "stats"\) statsTab\.render\(\);/);
  assert.equal(BENCH.v5.llm_alone_pct, 86); assert.equal(BENCH.v5.checks_pct, 91); assert.equal(BENCH.v5.whole_app_pct, 99);
  assert.equal(BENCH.run1.models.length, 5); assert.ok(BENCH.run1.models.find((m) => m.chosen).model === "Qwen3-1.7B");
  const pubs = html.match(/\.publish\(/g) || [];
  assert.equal(pubs.length, 3, "the Stats tab publishes nothing");
});

// ── G5: the phone reads plan v2 (design / run / power / pins / checks / refusal / unclear) ──────
// tests/fakedom.mjs is a fake DOM with a serializer; tests/fixtures/buildtab_v1_render.json holds
// the Build tab's rendering of every v1 and template plan before G5 (hashes).
const FD = await import(pathToFileURL(join(SITE, "..", "..", "tests", "fakedom.mjs")).href);
const FX = JSON.parse(fs.readFileSync(join(SITE, "..", "..", "tests", "fixtures", "composed_plans.json"), "utf8")).cases;
const GOLDEN = JSON.parse(fs.readFileSync(join(SITE, "..", "..", "tests", "fixtures", "plans_v1_golden.json"), "utf8"));
const RENDER_V1 = JSON.parse(fs.readFileSync(join(SITE, "..", "..", "tests", "fixtures", "buildtab_v1_render.json"), "utf8")).hashes;
const FLOW = await import(pathToFileURL(join(SITE, "flow.js")).href);
const FULL = await PARTS.loadMore();
const LAYOUT = await imp("layout.js");
const fx = (pred) => { const c = FX.find((x) => pred(x.plan, x)); assert.ok(c, "a fixture plan for this test"); return JSON.parse(JSON.stringify(c.plan)); };
// the Build tab wired to a real Flow whose publish is faked (remote/test_flow.mjs's rig, no clock)
function flowHarness(opts = {}) {
  const published = [];
  const flow = new FLOW.Flow({ publish: (t, onSent) => { published.push(t); onSent(); }, speak: () => {}, dropSpeech: () => {}, add: () => {},
    setTimeout: () => 0, clearTimeout: () => {}, now: () => 0 });
  const h = FD.harness(BT, { send: (t) => flow.command(t), ...opts });
  h.tab.full = FULL;
  return { ...h, published };
}

await ok("G5: v1 and template plans render byte for byte as before (Build tab DOM, every golden v1 plan, every template fixture, the car/arm demos)", () => {
  const list = FD.v1Plans(GOLDEN, { cases: FX }, D.demoPlan);
  const bad = [];
  let same = 0;
  for (const [id, p] of list) {
    const h = FD.harness(BT);
    h.tab.add(p, { demo: id.startsWith("demo:") });
    assert.equal(h.byCls("v2card").length, 0, `${id}: no plan v2 card`);
    const was = RENDER_V1[id];
    if (!was || was.plan !== FD.hash(JSON.stringify(p))) continue;     // a regenerated fixture plan: nothing to compare
    same++;
    if (FD.hash(FD.serialize(h.root)) !== was.render) bad.push(id);
  }
  assert.deepEqual(bad, []);
  assert.ok(same >= 100, `${same} plans compared`);
  for (const id of ["demo:car", "demo:arm", "golden:0|0"]) assert.ok(RENDER_V1[id], id);
});
await ok("G5: the design card says what jim designed and why: archetype or custom, capabilities in words, assumptions, changes", () => {
  const p = D.demoPlan("line");
  const h = flowHarness(); h.tab.add(p);
  const card = h.byCls("dcard")[0];
  assert.ok(card, "a design card");
  assert.equal(h.byCls("dbadge", card)[0].textContent, "Line-following car (a known build)");
  assert.match(h.byCls("dexplain", card)[0].textContent, /^Two wheels steer by comparing three line sensors\.$/);
  assert.deepEqual(h.byCls("capchips", card)[0].children.map((c) => c.textContent), ["drives on wheels", "follows a line"]);
  assert.match(h.byCls("dassume", card)[0].textContent, /^Assumes: black tape on a light floor; flat floor\.$/);
  const custom = fx((q) => q.route === "compose" && q.design && q.design.custom && (q.repairs || []).length);
  const h2 = flowHarness(); h2.tab.add(custom);
  const c2 = h2.byCls("dcard")[0];
  assert.equal(h2.byCls("dbadge", c2)[0].textContent, "Custom design");
  assert.ok(h2.byCls("dbadge", c2)[0].classList.contains("custom"));
  assert.match(FD.serialize(c2), /"I changed"/);
  assert.equal(h2.byCls("drepairs", c2)[0].children.length, custom.repairs.filter((r) => r.did).length);
  // without components_more.js loaded yet: ids in plain words, then one re-render once it arrives
  const h3 = FD.harness(BT); let loads = 0;
  h3.tab.more = () => { loads++; return Promise.resolve(FULL); };
  h3.tab.add(D.demoPlan("line"));
  assert.match(FD.serialize(h3.byCls("dcard")[0]), /"move wheels"|"drives on wheels"/);
  return Promise.resolve().then(() => tick()).then(() => {
    assert.equal(loads, 1);
    assert.deepEqual(h3.byCls("capchips")[0].children.map((c) => c.textContent), ["drives on wheels", "follows a line"], "re-rendered with the words");
  });
});
await ok("G5: inventory per module: owned/need, a module's own Measure before printing chip, planned parts with no Print", () => {
  const p = D.demoPlan("arm2");
  const inv = B.deriveInventory(p);
  assert.equal(inv.items.filter((i) => i.brain).length, 1, "jim once");
  assert.equal(inv.items[0].name, "Arduino UNO Q (jim)");
  for (const m of p.modules) assert.ok(inv.items.some((i) => i.module === m.id), `module ${m.id} ${m.type} has rows`);
  const h = flowHarness(); h.tab.add(p);
  const groups = h.byCls("mgroup").map((g) => g.children[0].textContent);
  assert.ok(groups.includes("Servo arm") && groups.includes("Gripper") && groups.includes("PCA9685 servo board"), groups.join(", "));
  const arm = h.byCls("mgroup").find((g) => g.children[0].textContent === "Servo arm");
  assert.match(h.byCls("needchip", arm)[0].textContent, /^need \d+$/);
  const chip = h.byCls("mchip", arm)[0];
  assert.match(chip.getAttribute("aria-label"), /Measure before printing for the Servo arm: .*MG996R/);
  chip.onclick();
  const dlg = h.doc.body.children.find((c) => c.tagName === "DIALOG" && c.classList.contains("measuresheet"));
  assert.match(dlg.getAttribute("aria-label"), /Servo arm/);
  const planned = h.byCls("planned").filter((e) => e.classList.contains("irow"));
  assert.ok(planned.length >= 2, "arm base, arm links, gripper are planned");
  for (const r of planned) {
    assert.equal(h.byCls("iprint", r).length, 0, "no Print for a planned part");
    assert.match(FD.serialize(r), /planned: comes with the 3D engine/);
  }
  // the owned SG90 counts as have; a part not owned is a need
  const st = B.haveState(inv, {});
  assert.ok(inv.items.filter((i) => i.kind === "bought" && i.owned === false).every((i) => !st[i.id]));
});
await ok("G5: steps per module in assembly order; every module with step text is covered; no 'Add the ...' fallback", () => {
  for (const k of ["line", "turret", "arm2", "water"]) {
    const p = D.demoPlan(k);
    const { items, steps } = B.deriveSteps(p);
    for (const m of p.modules) if ((m.step_text || []).length) assert.ok(steps.some((s) => s.module === m.id), `${k}: ${m.type} has steps`);
    assert.ok(!steps.some((s) => /^Add the\b/.test(s.text)), k);
    assert.equal(steps[0].module, p.modules.find((m) => /^chassis_/.test(m.type)).id, `${k}: the plate first`);
    const powerStep = steps.findIndex((s) => s.module === p.modules.find((m) => m.type === "power_jim").id);
    assert.ok(powerStep > steps.findIndex((s) => s.module === p.modules.find((m) => m.type === "core_unoq").id), `${k}: jim's power after jim`);
    for (const s of steps) if (s.kind === "build" && s.added.length) {
      const own = B.piecesByModule(p, items);
      assert.ok(s.added.every((i) => own[i] === s.module), `${k} step ${s.n}: highlights its module's pieces`);
    }
    assert.equal(steps.filter((s) => s.kind === "wire").length, 1);
  }
});
await ok("G5: the power card: jim's rail first, each rail's source, peak against limit, runtime, warnings in plain words", () => {
  const p = D.demoPlan("line");
  const pr = B.powerRows(p);
  assert.equal(pr.rails[0].id, "usb_c"); assert.ok(pr.rails[0].jim);
  const motor = pr.rails.find((r) => r.id === "motor");
  assert.match(motor.text, /^1\.67 A peak of 2 A$/); assert.match(motor.volts, /^4\.8-6\.4 V$/); assert.match(motor.runtime, /^about \d+ min$/);
  assert.equal(motor.level, "warn");
  assert.match(motor.warnings[0].text, /every wheel jams at once.*\(3\.01 A, limit 2 A\)\.$/);
  const h = flowHarness(); h.tab.add(p);
  const card = h.byCls("pcard")[0];
  assert.equal(h.byCls("rail", card).length, p.power.rails.length);
  assert.ok(h.byCls("rail", card)[0].classList.contains("jimrail"));
  assert.match(h.byCls("railname", card)[0].textContent, /^jim: /);
  const bar = h.byCls("railbar", card).find((b) => /Keystone/.test(b.getAttribute("aria-label")));
  assert.equal(bar.children[0].style.width, "84%");
  assert.equal(h.byCls("railwarn", card).length, 1);
});
await ok("G5: the pin table: pin -> module and signal, PCA9685 channels, I2C, 5 V dividers", () => {
  const line = B.pinRows(D.demoPlan("line"));
  assert.deepEqual(line.map((g) => g.label), ["Two-wheel drive", "Line sensors"]);
  assert.deepEqual(line[0].rows.map((r) => `${r.pin}:${r.signal}`), ["D5:M1A", "D6:M1B", "D10:M2A", "D11:M2B"]);
  const arm = B.pinRows(D.demoPlan("arm2"));
  const ch = arm.flatMap((g) => g.rows).filter((r) => r.kind === "channel");
  assert.ok(ch.length >= 4 && ch.every((r) => /^PCA9685 channel \d+$/.test(r.where)));
  assert.ok(arm.flatMap((g) => g.rows).some((r) => r.where === "SDA (I2C)"));
  // plan_v2.py wiring_for notes a divided signal "...; through a 10 kOhm / 20 kOhm divider (5 V echo down to 3.3 V)"
  const div = fx((q) => q.route === "compose" && q.pins && Object.values(q.pins).some((o) => /\.ECHO$/.test(o)));
  const echo = Object.keys(div.pins).find((k) => /\.ECHO$/.test(div.pins[k]));
  const w = div.wiring.find((x) => x.to === `UNO Q ${echo}`);
  assert.ok(w, "the echo's wiring row");
  w.note = `${w.note || ""}; through a 10 kOhm / 20 kOhm divider (5 V echo down to 3.3 V)`;
  assert.ok(B.pinRows(div).flatMap((g) => g.rows).some((r) => r.divider), "a divided 5 V echo says so");
  const h = flowHarness(); h.tab.add(D.demoPlan("arm2"));
  const t = FD.serialize(h.byCls("pincard")[0]);
  assert.match(t, /"PCA9685 channel 0"/); assert.match(t, /"Servo arm"/); assert.match(t, /"Pins on jim"/);
  const h2 = flowHarness(); h2.tab.add(div);
  assert.match(FD.serialize(h2.byCls("pincard")[0]), /10k\/20k divider: 5 V down to 3\.3 V/);
});
await ok("G5: checks and repairs: the ones to look at first with their numbers, the passes folded away", () => {
  const rows = B.checkRows(D.demoPlan("line"));
  assert.equal(rows[0].level, "warn"); assert.equal(rows[0].word, "Check");
  assert.ok(rows.slice(1).every((r) => r.level === "ok"));
  assert.ok(rows.every((r) => !/\b(FAIL|WARN) when\b/.test(r.text)), "a rule's own description is cut to its first clause");
  assert.match(B.plainCheck({ id: "x", why: "jim's own 1.0 A plus its loads", value: 1.0612, limit: 3, unit: "A" }), /^jim's own 1\.0 A plus its loads \(1\.06 A, limit 3 A\)\.$/);
  const h = flowHarness(); h.tab.add(D.demoPlan("line"));
  const card = h.byCls("ccard")[0];
  assert.match(card.children[0].textContent, /^Checks · 1 to look at$/);
  assert.equal(h.byCls("checks", card)[0].children[0].classList.contains("warn"), true);
  const fail = { ...D.demoPlan("line"), checks: [{ id: "z", ok: false, level: "fail", value: 5, limit: 2, unit: "A", why: "too much" }] };
  assert.equal(B.checkRows(fail)[0].word, "Fails");
});
await ok("G5: Run it sends /robot use, /robot run <behavior> and /stop through the page's command path (Flow)", () => {
  const p = D.demoPlan("line");
  const h = flowHarness(); h.tab.add(p);
  const card = h.byCls("runcard")[0];
  const btn = (re) => h.find((e) => e.tagName === "BUTTON" && re.test(e.textContent), card)[0];
  assert.deepEqual(p.runtime.behaviors, ["follow_line"]);
  btn(/^This is my robot$/).onclick();
  btn(/^Run: Follow line$/).onclick();
  btn(/^Stop$/).onclick();
  assert.deepEqual(h.published, ["/robot use", "/robot run follow_line", "/stop"]);
  assert.match(h.byCls("runsent", card)[0].textContent, /^Sent to jim: \/stop$/);
  assert.ok(btn(/^Stop$/).classList.contains("bigstop") && btn(/^Stop$/).classList.contains("danger"));
  // every behavior the plan lists gets its button
  const arm = D.demoPlan("arm2"); const h2 = flowHarness(); h2.tab.add(arm);
  const runs = h2.find((e) => e.tagName === "BUTTON" && e.dataset.command && e.dataset.command.startsWith("/robot run "));
  assert.deepEqual(runs.map((b) => b.dataset.command), arm.runtime.behaviors.map((b) => `/robot run ${b}`));
  // an older composed plan: jim keeps only its newest design, so Use/Run are off (Stop still works)
  h2.tab.add(D.demoPlan("water")); h2.tab.select(B.planKey(arm));
  const use = h2.find((e) => e.tagName === "BUTTON" && e.textContent === "This is my robot")[0];
  assert.equal(use.disabled, true); assert.match(use.title, /newest design/);
  assert.equal(h2.find((e) => e.tagName === "BUTTON" && e.textContent === "Stop")[0].disabled, false);
  // template plans and refusals have no Run card
  const h3 = flowHarness(); h3.tab.add(D.demoPlan("car")); h3.tab.add(D.demoPlan("refuse"));
  assert.equal(h3.byCls("runcard").length, 0);
});
await ok("G5: demo mode: every button that talks to jim is disabled with a note, and a tap sends nothing", () => {
  for (const k of ["line", "refuse"]) {
    const h = flowHarness(); h.tab.add(D.demoPlan(k), { demo: true });
    const cmds = h.find((e) => e.tagName === "BUTTON" && e.dataset.command);
    assert.ok(cmds.length >= 1);
    for (const b of cmds) { assert.equal(b.disabled, true); assert.equal(b.getAttribute("aria-disabled"), "true"); b.onclick(); }
    assert.deepEqual(h.published, []);
    assert.match(h.text(), /Demo mode: nothing is sent to jim\./);
  }
  const h = FD.harness(BT, { send: null }); h.tab.send = null; h.tab.add(D.demoPlan("line"));
  assert.ok(h.find((e) => e.tagName === "BUTTON" && e.dataset.command).every((b) => b.disabled), "no send: disabled too");
});
await ok("G5: the refusal card: reason, rule code, numbers, and Build the closest robot sends jim's own build phrase", () => {
  const p = D.demoPlan("refuse");
  assert.equal(p.route, "refuse"); assert.equal(p.refusal.code, "flight");
  const h = flowHarness(); h.tab.add(p);
  const card = h.byCls("rcard")[0];
  assert.match(h.byCls("rreason", card)[0].textContent, /^Flying needs brushless motors/);
  assert.equal(h.byCls("rcode", card)[0].textContent, "rule: flight");
  assert.equal(h.byCls("ilist").length, 0, "no parts list"); assert.equal(h.byCls("stepcard").length, 0, "no steps");
  assert.equal(h.byCls("arbutton").length, 0, "nothing to see in AR");
  h.byCls("closestbtn", card)[0].onclick();
  assert.deepEqual(h.published, ["help me build a pan-tilt turret that looks up at the sky"]);
  // planner.py _BUILD turns "help me build <goal>" into build_plan {goal}; "the same robot ..." is no robot of its own
  assert.equal(B.closestCommand("a plant waterer (the pump sits in a cup of water; jim stays dry)"), "help me build a plant waterer");
  assert.equal(B.closestCommand("a desk-sized robot car, about 15 cm long"), "help me build a desk-sized robot car");
  assert.equal(B.closestCommand("the same robot with fewer or smaller parts"), null);
  const big = fx((q) => q.route === "refuse" && q.refusal.code === "too_big" && /^the same/.test(q.refusal.closest) && Object.keys(q.refusal.numbers || {}).length);
  const h2 = flowHarness(); h2.tab.add(big);
  assert.equal(h2.byCls("closestbtn").length, 0);
  assert.match(h2.text(), /The numbers: .*need mm² \d+/); assert.match(h2.text(), /The numbers: .*have mm² \d+/);
  assert.match(h2.text(), /What would help \| fewer or smaller parts \| Ask jim again with that change\./);
  // "with only my parts" was the only problem: the same request without those words lists the rest to buy
  const miss = fx((q, c) => q.route === "refuse" && q.refusal.code === "missing_parts" && /only my parts/.test(c.goal));
  const r = B.refusalInfo(miss);
  assert.ok(r.command && r.command.startsWith("help me build ") && !/only my parts/.test(r.command), r.command);
  assert.equal(r.label, "Design it with parts to buy");
});
await ok("G5: the unclear card: three example builds, each a tap that asks jim for it", () => {
  const p = fx((q) => q.route === "unclear" && (q.examples || []).length === 3);
  const h = flowHarness(); h.tab.add(p);
  const ex = h.byCls("uex");
  assert.equal(ex.length, 3);
  ex[1].onclick();
  assert.deepEqual(h.published, [`help me build ${p.examples[1]}`]);
});
await ok("G5: demo modes ?demo=line|turret|arm2|water|refuse: real make_plan output, recorded command, renders, AR shows it", () => {
  for (const k of ["line", "turret", "arm2", "water", "refuse"]) {
    assert.equal(D.demoKind(`?demo=${k}`), k);
    assert.equal(D.demoKind(`?demo=${k.toUpperCase()}&debug=1`), k);
    const p = D.demoPlan(k);
    assert.equal(p.schema, 2);
    for (const key of ["goal", "summary", "have", "need", "wiring", "code", "stl", "steps", "board", "measure", "unused", "unknown",
                       "route", "design", "modules", "pins", "power", "checks", "repairs", "layout", "runtime", "wires", "refusal"]) assert.ok(Object.hasOwn(p, key), `${k}: ${key}`);
    assert.equal(p.route, k === "refuse" ? "refuse" : "compose");
    const h = flowHarness(); h.tab.add(p, { demo: true });
    assert.equal(h.byCls("demobadge")[0].textContent, "Demo plan");
    if (k !== "refuse") {
      assert.ok(p.modules.some((m) => m.type === "core_unoq") && p.modules.some((m) => m.type === "power_jim"));
      assert.equal(A.assemble(p).filter((it) => it.componentId === "unoq").length, 1, `${k}: jim once in AR`);
      assert.ok(h.byCls("dcard").length && h.byCls("runcard").length && h.byCls("pcard").length && h.byCls("ccard").length, k);
    }
  }
  assert.equal(D.demoPlan("arm2").design.archetype, "arm_gripper");
  assert.ok(D.demoPlan("arm2").modules.some((m) => m.type === "gripper"));
  const src = fs.readFileSync(join(SITE, "demo.js"), "utf8");
  for (const cmd of ["make_plan('build a robot that follows a black line', car, {})", "make_plan('build a turret that looks around'",
                     "make_plan('build a robot arm with a gripper'", "make_plan('build a robot that waters my plant'", "make_plan('build a drone that flies', car, {})"]) {
    assert.ok(src.includes(cmd), `demo.js records ${cmd}`);
  }
  assert.match(html, /const DEMO_NAME = \{/);
});
await ok("G5: the upper deck plate prints what the packer placed (layoutModules().upper), with a note when it moved", () => {
  const L = LAYOUT;
  let n = 0;
  for (const c of FX) {
    const p = c.plan;
    if (!B.isComposed(p) || !p.stl.some((s) => s.name === "upper_plate")) continue;
    n++;
    const lay = L.layoutModules(p);
    const row = B.deriveInventory(p).items.find((i) => i.id === "print:upper_plate");
    assert.ok(row, c.id);
    if (lay.upper) {
      const w = lay.upper.window || { i: 0, j: 0, nx: 0, ny: 0 };
      assert.deepEqual([row.params.nx, row.params.ny, row.params.win_i, row.params.win_j, row.params.win_nx, row.params.win_ny],
                       [lay.upper.nx, lay.upper.ny, w.i, w.j, w.nx, w.ny], c.id);
      const own = p.stl.find((s) => s.name === "upper_plate").params;
      const moved = ["nx", "ny", "win_i", "win_j", "win_nx", "win_ny"].some((k) => own[k] !== row.params[k]);
      assert.equal(row.note, moved ? B.DECK_RESIZED : "", c.id);
      assert.deepEqual(STL.clampParams("upper_plate", row.params), row.params, `${c.id}: printable as is`);
      // the AR view draws the same plate
      const ar = A.assemble(p).find((it) => it.name === "upper_plate");
      assert.ok(ar && ar.params.nx === row.params.nx && ar.params.win_nx === row.params.win_nx, c.id);
    } else {
      assert.deepEqual(row.params, p.stl.find((s) => s.name === "upper_plate").params, `${c.id}: no deck placed: the plan's own`);
    }
  }
  assert.ok(n >= 1, "the fixtures hold an upper deck");
  // a moved deck shows the note on the row and on the Print sheet
  const p = JSON.parse(JSON.stringify(FX.find((c) => B.isComposed(c.plan) && c.plan.stl.some((s) => s.name === "upper_plate") && L.layoutModules(c.plan).upper).plan));
  p.stl.find((s) => s.name === "upper_plate").params.nx = 9;
  const h = flowHarness(); h.tab.add(p);
  const row = h.byCls("irow").find((r) => /Upper deck plate/.test(FD.serialize(r)));
  assert.match(FD.serialize(row), /deck resized to fit your layout/);
  h.byCls("iprint", row)[0].onclick();
  assert.match(FD.serialize(h.doc.body.children.find((c) => c.tagName === "DIALOG")), /Deck resized to fit your layout: the file matches the deck/);
});
await ok("index.html: the Build tab's commands go through userCommand (demo and offline send nothing)", () => {
  assert.match(html, /send: text => \{ if \(text === "\/stop"\) speaker\.stop\(\); userCommand\(text\); render\(\); \},/);
  assert.equal((html.match(/\.publish\(/g) || []).length, 3, "no new publish call");
});

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

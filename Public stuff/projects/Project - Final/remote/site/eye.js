// eye.js: the phone is jim's camera.
//
// jim asks over MQTT ("what am I holding?" -> op "look"); this module looks
// through the phone's back camera, runs MobileCLIP-S0's image encoder in the
// browser (transformers.js, WebAssembly), and answers. Parts you teach jim
// ("this is my HC-SR04") are stored here, in this browser's IndexedDB, as image
// embeddings. It also ships ~300 web photos of the 26 parts as image embeddings
// (eye/web_s0.json, made by vision/make_web_examples.mjs), which sharpen the guess
// by name. Every request and answer is encrypted with a key made from the
// camera key (see the envelope below), because the broker is public.
//
// The page loads this as a module; it sets window.jimEye = {start, stop, pause,
// resume, handle, state, onState, setKey, modelSettled, ...}. The pure parts (crypto, identify)
// are exported too, so they can be tested in Node.

import { getOrt as ortGet, withOrt, errorText, fetchBytes as fetchBytesReal } from "./ort.js";   // the runtime shared with jim's voice

// Tests swap these for fakes (no network, no ONNX Runtime in Node).
let getOrt = ortGet, fetchBytes = fetchBytesReal;
export function _testHooks(h = {}) {
  getOrt = h.getOrt || ortGet; fetchBytes = h.fetchBytes || fetchBytesReal;
}

// ---- settings ---------------------------------------------------------------------
// MobileCLIP-S0's image encoder, run directly on the page's one ONNX Runtime (ort.js),
// the same one jim's voice uses. (It used to go through transformers.js, which brought
// its own runtime; with the voice's that was too much memory for an iPhone, Dec 6.)
const MODEL_URL = "https://huggingface.co/Xenova/mobileclip_s0/resolve/main/onnx/";
const MODEL_FILES = { fp16: "vision_model_fp16.onnx", fp32: "vision_model.onnx" };
// fp16 (22.9 MB) gave the same top-3, in the same order, as fp32 (45.5 MB) on all
// 73 web samples (71% top-1, 92% top-3). If it won't load, fp32 is tried.
// NEVER "q8": the quantized MobileCLIP exports are chance-level (4-5% top-1 in
// this project's bench, on the board and in ORT-web WASM alike).
export const DTYPE = "fp16";
export const DTYPE_FALLBACK = "fp32";
const DEVICE = "wasm";             // WebGPU in iOS 26 Safari breaks many ONNX models
const MODEL_MB = { fp16: 22.9, fp32: 45.5 };
const LABELS_URL = "eye/labels_s0.json";
const WEB_URL = "eye/web_s0.json";
const SIDE = 256;                  // MobileCLIP-S0's input: 256x256, RGB / 255, no mean/std (checked
                                   // against transformers.js's processor: tests/test_eye_web.mjs)

export const SURE_MARGIN = 0.025;  // best part this much above the second: sure
export const FLOOR = 0.20;         // best part below this: nothing there
// Taught parts. 0.85 was set on the board's webcam; on the iPhone a part taught a minute
// earlier came back at 0.75-0.85 (Dec 6 log: "not sure, the Arduino Uno board or ..."
// right after teaching it). So 0.82, but only if no other taught part is close behind.
export const MEMORY_SURE = 0.82;   // a taught photo this similar: that's it
export const MEMORY_GAP = 0.03;    // ...and this far ahead of the next taught part
export const MEMORY_MAYBE = 0.75;  // this similar: first guess, but ask
export const LAST_LOOK_SAME = 0.80;
// Web examples: each part's score by name gets WEB_WEIGHT x (mean similarity of its
// WEB_K closest web photos). Tuned on the web photos (leave-one-out), then checked once
// on the 73 held-out test photos: top-1 71% -> 77%, top-3 92% -> 95%, sure-and-wrong 2 -> 1.
// The margin for "sure" is wider with them (scores spread more): at 0.04 jim was sure more
// often AND wrong less often than without web examples at 0.025. "Nothing there" is still
// decided by the names alone, so the web photos can't make jim see a part in an empty frame.
export const WEB_K = 3;
export const WEB_WEIGHT = 0.5;
export const WEB_SURE_MARGIN = 0.04;
export const TEACH_FRAMES = 5;      // more angles per "this is a ..." (was 3)
const TEACH_GAP_MS = 300;
const LAST_LOOK_MS = 120000;
const MAX_SKEW_MS = 120000;        // drop requests older (or newer) than this
const CAMERA_WAIT_MS = 2500;       // a request while the camera is (re)starting waits this long
const MODEL_WAIT_MS = 3500;        // a look/teach that starts the model load waits this long for it
                                   // (jim waits 6 s for a look; from the cache the model is ~1-3 s)
const MAX_QUEUE = 4;
const JPEG_LONG_SIDE = 512;
const JPEG_QUALITY = 0.6;
const JPEG_MAX_B64 = 100000;      // keep the answer well under what the broker passes
const MAX_NAME = 40;
const OFF_ERROR_DELAY_MS = 1200;   // Camera off on this page: error answers wait this long
const MODEL_RETRY_MS = 60000;      // after a failed model load, a look tries it again at most this often

// ---- envelope: iv(12) || AES-256-GCM(ciphertext || tag), AAD = topic ---------------------
// K = HKDF-SHA256(ikm = utf8(cam_key), salt = "jim-eye", info = "v1", 32 bytes).
// Same as unoq_app/python/eye_crypto.py.
const enc = new TextEncoder(), dec = new TextDecoder();

export async function deriveKey(camKey, subtle = globalThis.crypto.subtle) {
  const ikm = await subtle.importKey("raw", enc.encode(camKey), "HKDF", false, ["deriveKey"]);
  return subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode("jim-eye"), info: enc.encode("v1") },
                          ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function seal(key, topic, obj, iv = null) {
  iv = iv || globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(topic) }, key, enc.encode(JSON.stringify(obj))));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv, 0); out.set(ct, 12);
  return out;                      // a Uint8Array: mqtt.js publishes it as binary
}

export async function openSealed(key, topic, data) {
  data = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (data.length < 12 + 16) throw new Error("message too short");
  const plain = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: data.slice(0, 12), additionalData: enc.encode(topic) }, key, data.slice(12));
  const obj = JSON.parse(dec.decode(plain));
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("not a JSON object");
  return obj;
}

// ---- recognition (pure) ---------------------------------------------------------------
export function dot(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }
export function unit(v) {
  let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1;
  const out = new Float32Array(v.length); for (let i = 0; i < v.length; i++) out[i] = v[i] / n; return out;
}
const r3 = x => Math.round(x * 1000) / 1000;

// eye/web_s0.json -> {lab: [part index per photo], emb: [unit Float32Array per photo]}.
// Throws if it doesn't fit these labels (then the page just goes without it).
export function decodeWeb(J, labels) {
  const P = labels.parts.length, D = labels.emb[0].length;
  if (!J || JSON.stringify(J.parts) !== JSON.stringify(labels.parts)) throw new Error("web examples are for other part names");
  if (J.dim !== D || J.q !== "int8/row") throw new Error("web examples have the wrong format");
  const bin = atob(J.emb), n = J.lab.length;
  if (bin.length !== n * D) throw new Error("web examples are truncated");
  const q = new Int8Array(n * D);
  for (let i = 0; i < q.length; i++) q[i] = bin.charCodeAt(i) << 24 >> 24;
  const count = new Array(P).fill(0), lab = [], emb = [];
  for (let j = 0; j < n; j++) {
    const c = J.lab[j];
    if (!Number.isInteger(c) || c < 0 || c >= P) throw new Error("web examples have a bad label");
    count[c]++; lab.push(c); emb.push(unit(q.subarray(j * D, (j + 1) * D)));
  }
  const thin = count.findIndex(c => c < WEB_K);
  if (thin >= 0) throw new Error(`web examples: only ${count[thin]} photo(s) of ${labels.parts[thin]}`);
  return { lab, emb };
}

// Per part: the mean similarity of its WEB_K closest web photos.
export function webScores(emb, web, P) {
  const top = Array.from({ length: P }, () => []);
  for (let j = 0; j < web.emb.length; j++) {
    const t = top[web.lab[j]], s = dot(web.emb[j], emb);
    if (t.length < WEB_K) { t.push(s); t.sort((a, b) => b - a); }
    else if (s > t[WEB_K - 1]) { t[WEB_K - 1] = s; t.sort((a, b) => b - a); }
  }
  return top.map(t => (t.length ? t.reduce((a, b) => a + b, 0) / t.length : 0));
}

// Parts best first: [[score, part index]]. By name, plus the web examples if there are any.
export function rankParts(emb, labels, web = null) {
  const P = labels.parts.length;
  const w = web ? webScores(emb, web, P) : null;
  return labels.emb.slice(0, P).map((e, i) => [dot(e, emb) + (w ? WEB_WEIGHT * w[i] : 0), i])
    .sort((a, b) => b[0] - a[0]);
}

// labels = {parts:[...], reject:[...], emb:[Float32Array per part, then per reject]}
// rows   = [{label, emb}] taught photos. emb is unit length.
// web    = decodeWeb(...) or null
// Taught parts ranked by their best photo: [[label as taught, best sim], ...], best first.
// "My servo" and "my servo" are one label.
export function taughtRank(emb, rows) {
  const best = new Map();                    // lowercase -> [label as taught, best sim]
  for (const r of rows) {
    const s = dot(r.emb, emb), k = r.label.toLowerCase();
    if (Number.isFinite(s) && !(best.has(k) && best.get(k)[1] >= s)) best.set(k, [r.label, s]);
  }
  return [...best.values()].sort((a, b) => b[1] - a[1]);
}

export function identify(emb, labels, rows, web = null) {
  const nothing = score => ({ sure: false, label: "", guesses: [], how: "nothing", score: r3(score) });
  if (!Number.isFinite(dot(emb, emb))) return nothing(0);
  // 1. parts you taught
  const ranked = taughtRank(emb, rows);
  const taught = ranked[0] || null, second = ranked[1] || null;
  const gap = second ? taught[1] - second[1] : 1;
  if (taught && taught[1] >= MEMORY_SURE && gap >= MEMORY_GAP)
    return { sure: true, label: taught[0], guesses: [taught[0]], how: "taught", score: r3(taught[1]) };
  // two taught parts both likely and close together: ask between them, not a by-name part
  if (second && taught[1] >= MEMORY_MAYBE && second[1] >= MEMORY_MAYBE && gap < MEMORY_GAP)
    return { sure: false, label: taught[0], guesses: [taught[0], second[0]], how: "taught", score: r3(taught[1]) };
  const maybe = taught && taught[1] >= MEMORY_MAYBE ? taught : null;

  // 2. parts by name, and things that aren't parts (by name only: see WEB_WEIGHT)
  const P = labels.parts.length;
  const sims = labels.emb.map(e => dot(e, emb));
  const rejectTop = sims.slice(P).reduce((m, x) => Math.max(m, x), -Infinity);
  const byName = sims.slice(0, P).sort((a, b) => b - a);
  const top = P ? byName[0] : -Infinity;
  if ((rejectTop > top || top < FLOOR) && !maybe)        // score: the margin by name, as before
    return nothing(P > 1 ? byName[0] - byName[1] : P ? byName[0] : 0);
  const parts = rankParts(emb, labels, web);
  const margin = parts.length > 1 ? parts[0][0] - parts[1][0] : parts.length ? parts[0][0] : 0;

  // 3. best part by name; a "maybe" taught part goes first and makes it a question
  let guesses = parts.slice(0, 2).map(x => labels.parts[x[1]]);
  if (maybe) guesses = [maybe[0], ...guesses.filter(g => g.toLowerCase() !== maybe[0].toLowerCase())].slice(0, 2);
  return { sure: margin >= (web ? WEB_SURE_MARGIN : SURE_MARGIN) && !maybe, label: guesses[0], guesses, how: "by name",
           score: r3(maybe ? maybe[1] : margin) };
}

export function topK(emb, labels, k = 3) {
  const names = [...labels.parts, ...labels.reject.map(r => "(" + r + ")")];
  return labels.emb.map((e, i) => [names[i], dot(e, emb)]).sort((a, b) => b[1] - a[1]).slice(0, k);
}

export function knownLabels(rows) {
  const seen = new Map();
  for (const r of rows) if (!seen.has(r.label.toLowerCase())) seen.set(r.label.toLowerCase(), r.label);
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

// Is this request well-formed and fresh? Returns an error code, "stale" (too old or
// too new: ignore it, but count it, the phone's clock may be off), "drop" (ignore it
// silently: malformed id or replayed) or null.
export function checkRequest(req, now, seen) {
  if (!req || req.v !== 1 || typeof req.id !== "string" || !/^[0-9a-f]{16}$/.test(req.id)) return "drop";
  if (typeof req.t !== "number" || !Number.isFinite(req.t)) return "drop";
  if (Math.abs(req.t - now) > MAX_SKEW_MS) return "stale";
  if (seen.has(req.id)) return "drop";
  seen.set(req.id, now);
  for (const [id, t] of seen) if (now - t > 2 * MAX_SKEW_MS) seen.delete(id);
  if (!["look", "teach", "forget", "list", "cancel"].includes(req.op)) return "bad_request";
  if (req.op === "teach" || req.op === "forget") {
    // length in code points, like Python's len() on the board
    if (typeof req.name !== "string" || !req.name.trim() || [...req.name].length > MAX_NAME) return "bad_request";
  }
  if (req.op === "cancel" && typeof req.target !== "string") return "bad_request";
  return null;
}

// ---- everything below needs a browser ------------------------------------------------------
const S = {
  wanted: false, paused: false, camera: "off", model: "idle", note: "",
  video: null, stream: null, overlay: null, mb: 0, dtype: DTYPE,
  key: null, keyStr: null, rows: [], labels: null, web: null, lastLook: null,
  queue: [], current: null, seen: new Map(), unreadable: 0, opened: 0, stale: 0, triedFallback: false,
  held: false,                     // holdModel(true): don't start loading the model (the AR view is open)
};
// The model loads lazily: when jim asks for a look/teach, or when the page asks for it
// (the Camera button). Never just because the camera started (the AR view uses the camera
// too). Before downloading it waits for gate() (the page: until jim's voice has loaded or
// failed; both at once was too much memory for an iPhone, Dec 6) and while held.
let gate = () => Promise.resolve();
let unhold = null, heldP = Promise.resolve();
const listeners = new Set();
let ort = null, session = null, loading = null, debugTimer = null;
let modelTriedAt = 0;              // when the last download started (Date.now())
// modelSettled(): pending only while the model's weights are downloading / being built
// (state "loading"), NOT while the load waits for the gate. jim's voice waits for it
// (index.html startVoice), so it must never wait on a model that waits for the voice.
let settledP = Promise.resolve(), settleModel = null;
function setDownloading(on) {
  if (on && !settleModel) settledP = new Promise(r => { settleModel = () => { settleModel = null; r(); }; });
  else if (!on && settleModel) settleModel();
}
function modelSettled() { return settledP; }
let embedChain = Promise.resolve();

function state() {
  return { camera: S.camera, model: S.model, paused: S.paused, note: S.note, mb: S.mb,
           known: knownLabels(S.rows), unreadable: S.unreadable, stale: S.stale, text: statusText() };
}
function statusText() {
  if (S.camera === "error") return S.note || "camera blocked";
  if (!S.wanted) return "camera off";
  if (S.paused) return "camera paused while you talk";
  if (S.model === "waiting") return S.held ? "camera on · the vision model loads after the AR view closes"
                                            : "camera on · the vision model loads after jim's voice";
  if (S.model === "loading") return `loading model ${Math.round(S.mb)}/${MODEL_MB[S.dtype].toFixed(0)} MB…`;
  if (S.model === "failed") return "the vision model failed to load: " + S.note;
  if (S.camera !== "live") return "starting camera…";
  if (S.model !== "ready") return "camera on · the vision model loads when jim first looks";
  const n = knownLabels(S.rows).length;
  // Blame the key only while nothing has opened: once one request has, unreadable
  // messages are someone else's noise on the public broker.
  const bad = S.unreadable && !S.opened ? ` · ${S.unreadable} request(s) unreadable: wrong camera key? tap to change` : "";
  const old = S.stale ? ` · ${S.stale} old request${S.stale === 1 ? "" : "s"} ignored: check the phone's clock` : "";
  return `ready · hold the part inside the square · ${n} taught part${n === 1 ? "" : "s"}${bad}${old}`;
}
function emit() { const s = state(); for (const f of listeners) { try { f(s); } catch {} } }
function onState(f) { listeners.add(f); f(state()); return () => listeners.delete(f); }
function log(s) { if (S.overlay) S.overlay.dataset.log = s; try { window.dbg?.("eye: " + s); } catch {} }

// ---- camera -------------------------------------------------------------------------
function cameraLive() {
  const tr = S.stream && S.stream.getVideoTracks()[0];
  return !!(tr && tr.readyState === "live" && !tr.muted && S.video && S.video.readyState >= 2 && S.video.videoWidth);
}

function stopTracks() {
  if (S.stream) for (const tr of S.stream.getTracks()) { tr.onended = null; tr.stop(); }
  S.stream = null;
  if (S.video) S.video.srcObject = null;
}

let camGen = 0;
async function startCamera() {
  const gen = ++camGen;
  stopTracks();                    // iOS: a second getUserMedia ends the first track anyway
  S.camera = "starting"; emit();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
    if (gen !== camGen || !S.wanted || S.paused) { for (const tr of stream.getTracks()) tr.stop(); return; }
    S.stream = stream;
    const tr = stream.getVideoTracks()[0];
    tr.onended = () => { log("camera track ended"); if (S.wanted && !S.paused) startCamera(); };
    tr.onmute = tr.onunmute = () => { S.camera = cameraLive() ? "live" : "starting"; emit(); };
    S.video.srcObject = stream;
    await S.video.play().catch(() => {});
    await new Promise(res => { if (S.video.readyState >= 2) res(); else S.video.onloadeddata = () => res(); });
    if (gen !== camGen) return;
    S.camera = "live"; S.note = ""; emit();
    log(`camera ${S.video.videoWidth}x${S.video.videoHeight}`);
  } catch (e) {
    if (gen !== camGen) return;
    S.camera = "error";
    S.note = e && e.name === "NotAllowedError" ? "camera blocked: allow it in Settings → Safari → Camera, then reload"
                                                : "camera failed: " + (e && (e.message || e.name));
    emit();
  }
}

async function waitForCamera(ms) {
  const end = Date.now() + ms;
  while (!cameraLive() && S.wanted && Date.now() < end) await new Promise(r => setTimeout(r, 100));
  if (cameraLive() && S.camera !== "live") { S.camera = "live"; emit(); }
  return cameraLive();
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    // After the tab was in the background iOS mutes or ends the track, and a black
    // frame can still look "live", so always get a fresh one.
    if (document.visibilityState === "visible" && S.wanted && !S.paused) startCamera();
  });
}

// ---- model --------------------------------------------------------------------------
function loadModel() {
  if (loading) return loading;
  S.model = "waiting"; S.mb = 0; emit();
  loading = (async () => {
    // jim's voice first (memory), and not while the AR view is open. After AR closes the
    // gate is asked again: the voice may have started loading while AR was open.
    for (;;) {
      await Promise.resolve(gate()).catch(() => {});
      if (!S.held) break;
      while (S.held) await heldP;
    }
    if (!S.wanted) {                                    // Camera turned off meanwhile: not needed yet
      S.model = "idle"; loading = null; emit();
      return;
    }
    S.model = "loading"; modelTriedAt = Date.now(); setDownloading(true); emit();
    log("loading the vision model");
    ort = await getOrt();
    const labelsP = fetch(LABELS_URL).then(r => { if (!r.ok) throw new Error("labels " + r.status); return r.json(); });
    // (a timeout, so a fetch that never settles can't hold up "ready")
    const webP = fetch(WEB_URL, AbortSignal.timeout ? { signal: AbortSignal.timeout(20000) } : {}).then(r => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
    webP.catch(() => {}); labelsP.catch(() => {});   // both handled below; no unhandled rejection if the model fails first
    try { session = await loadWeights(DTYPE); }
    catch (e) {
      log(`${DTYPE} model failed (${errorText(e)}), trying ${DTYPE_FALLBACK}`);
      S.triedFallback = true;
      session = await loadWeights(DTYPE_FALLBACK);
    }
    const L = await labelsP;
    S.labels = { parts: L.parts, reject: L.reject || [], emb: L.emb.map(e => unit(e)) };
    if (S.labels.emb.length !== S.labels.parts.length + S.labels.reject.length) throw new Error("labels file is inconsistent");
    try { S.web = decodeWeb(await webP, S.labels); log(`web examples: ${S.web.emb.length} photos`); }
    catch (e) { S.web = null; log("going without web examples: " + errText(e)); }   // names alone still work
    S.model = "ready"; setDownloading(false); emit();
    log(`model ready (${S.dtype}, ${DEVICE}, ONNX Runtime ${ort.env.versions && ort.env.versions.web})`);
    if (await waitForCamera(5000)) {             // startup sanity check: what does it see?
      const t0 = performance.now();
      try {                                      // (embedFrame switches to fp32 itself if fp16 misbehaves)
        const e = await embedFrame();
        log(`first look ${Math.round(performance.now() - t0)} ms (${S.dtype}): ` + topK(e, S.labels).map(([n, s]) => `${n} ${s.toFixed(3)}`).join(", "));
      } catch (e) { log("first look failed: " + errText(e)); }
    }
  })().catch(e => {
    S.model = "failed"; S.note = errText(e).slice(0, 120); loading = null; setDownloading(false); emit();
    log("model failed: " + errorText(e));
  });
  return loading;
}

const errText = e => (e instanceof Error ? (e.message || errorText(e).split(String.fromCharCode(10))[0]) : String(e));
const fail = (code, why) => Object.assign(new Error(why), { code });   // code = the err sent to jim

async function loadWeights(dtype) {
  S.dtype = dtype; S.mb = 0; emit();
  let got = 0, shown = 0;
  const bytes = await fetchBytes(MODEL_URL + MODEL_FILES[dtype], n => {
    got += n;
    if (got - shown > 250000) { shown = got; S.mb = got / 1e6; emit(); }
  });
  S.mb = got / 1e6; emit();
  return withOrt(() => ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] }));
}

const canvas = typeof document !== "undefined" ? document.createElement("canvas") : null;
if (canvas) { canvas.width = SIDE; canvas.height = SIDE; }

// RGBA pixels (canvas ImageData) -> the model's input: float32 [1, 3, side, side], each
// channel in 0..1 (what transformers.js's MobileCLIP processor makes: rescale 1/255,
// no normalisation). Pure, so the tests can compare it with the processor.
export function toModelInput(rgba, side = SIDE) {
  const hw = side * side, out = new Float32Array(3 * hw);
  for (let i = 0; i < hw; i++) {
    out[i] = rgba[4 * i] / 255;
    out[hw + i] = rgba[4 * i + 1] / 255;
    out[2 * hw + i] = rgba[4 * i + 2] / 255;
  }
  return out;
}

// The centre square of the video, drawn straight at 256x256 (= the model's input), so
// what the dashed square shows is what the model sees.
function grabSquare() {
  const v = S.video, w = v.videoWidth, h = v.videoHeight, s = Math.min(w, h);
  const c = canvas.getContext("2d", { willReadFrequently: true });
  c.drawImage(v, (w - s) / 2, (h - s) / 2, s, s, 0, 0, SIDE, SIDE);
  return c.getImageData(0, 0, SIDE, SIDE).data;
}

async function embedOnce() {
  const x = new ort.Tensor("float32", toModelInput(grabSquare()), [1, 3, SIDE, SIDE]);
  const name = session.inputNames[0];                 // "pixel_values"
  const out = await withOrt(() => session.run({ [name]: x }));   // never at the same moment as the voice
  const raw = (out.image_embeds || out[session.outputNames[0]]).data;
  let n2 = 0; for (const x of raw) n2 += x * x;
  if (!Number.isFinite(n2) || n2 === 0) throw new Error("an empty or NaN embedding");
  return unit(raw);                        // image_embeds are NOT unit length
}

// One frame -> unit embedding, one at a time. Throws fail("camera_off") or
// fail("model_failed"). If fp16 throws or gives garbage on this phone, the fp32
// weights are loaded once and the frame is tried again.
function embedFrame() {
  const run = embedChain.then(async () => {
    if (!cameraLive()) throw fail("camera_off", "camera not live");
    try { return await embedOnce(); }
    catch (e) {
      if (!cameraLive()) throw fail("camera_off", "camera stopped: " + errText(e));
      if (!S.triedFallback && S.dtype !== DTYPE_FALLBACK) {
        S.triedFallback = true;
        log(`${S.dtype} gave "${errText(e)}", switching to ${DTYPE_FALLBACK}`);
        try {
          await Promise.resolve(gate()).catch(() => {});   // not while jim's voice loads (memory)
          S.model = "loading"; setDownloading(true); emit();
          session = await loadWeights(DTYPE_FALLBACK);
          S.model = "ready"; setDownloading(false); emit();
          return await embedOnce();
        } catch (e2) { e = e2; }
      }
      S.model = "failed"; S.note = errText(e).slice(0, 120); setDownloading(false); emit();
      log("model failed: " + S.note);
      throw fail("model_failed", S.note);
    }
  });
  embedChain = run.catch(() => {});
  return run;
}

// -> base64 JPEG, or null (no photo: encoder failed, or still too big after 4 tries)
async function jpegBase64() {
  const v = S.video, w = v.videoWidth, h = v.videoHeight;
  let side = JPEG_LONG_SIDE, q = JPEG_QUALITY;
  for (let i = 0; i < 4; i++) {    // shrink until it's under JPEG_MAX_B64 (normally the first try)
    const k = Math.min(1, side / Math.max(w, h));
    const c = document.createElement("canvas");
    c.width = Math.round(w * k); c.height = Math.round(h * k);
    c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);   // a canvas re-encode carries no EXIF
    const blob = await new Promise(res => c.toBlob(res, "image/jpeg", q));
    if (!blob) return null;
    const b = new Uint8Array(await blob.arrayBuffer());
    let s = ""; for (let j = 0; j < b.length; j += 0x8000) s += String.fromCharCode.apply(null, b.subarray(j, j + 0x8000));
    const out = btoa(s);
    if (out.length <= JPEG_MAX_B64) return out;
    side = Math.round(side * 0.75); q = Math.max(0.4, q - 0.1);
  }
  return null;
}

// ---- taught parts: IndexedDB "jimEye", store "rows" {label, emb, tid, t} -------------------
let dbP = null;
function db() {
  if (dbP) return dbP;
  dbP = new Promise(res => {
    try {
      const rq = indexedDB.open("jimEye", 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore("rows", { keyPath: "id", autoIncrement: true });
      rq.onsuccess = () => res(rq.result);
      rq.onerror = () => res(null);
    } catch { res(null); }
  });
  return dbP;
}
async function store(mode, f) {
  const d = await db();
  if (!d) return null;             // private browsing etc.: memory only
  return new Promise(res => {
    const tx = d.transaction("rows", mode), st = tx.objectStore("rows");
    const out = f(st);
    tx.oncomplete = () => res(out && out.result);
    tx.onerror = tx.onabort = () => res(null);
  });
}
let memoryP = null;
function loadMemory() {
  if (!memoryP) memoryP = store("readonly", st => st.getAll()).then(all => {
    S.rows = (all || []).map(r => ({ ...r, emb: r.emb instanceof Float32Array ? r.emb : new Float32Array(r.emb) }));
    emit();
  });
  return memoryP;
}
async function addRows(rows) {
  S.rows.push(...rows);
  await store("readwrite", st => {
    for (const r of rows) {        // the row's id, so forget/cancel can delete it later
      const rq = st.put({ label: r.label, emb: r.emb, tid: r.tid, t: r.t });
      rq.onsuccess = () => { r.id = rq.result; };
    }
  });
  emit();
}
async function removeRows(test) {
  const gone = S.rows.filter(test);
  S.rows = S.rows.filter(r => !test(r));
  await store("readwrite", st => {   // by content, not id: a row still being saved has no id yet
    const c = st.openCursor();
    c.onsuccess = () => { const cur = c.result; if (cur) { if (test(cur.value)) cur.delete(); cur.continue(); } };
  });
  emit();
  return gone.length;
}

// ---- requests -----------------------------------------------------------------------
function setKey(camKey) {
  camKey = (camKey || "").trim() || null;
  if (camKey === S.keyStr) return;
  S.keyStr = camKey; S.key = camKey ? deriveKey(camKey) : null; S.unreadable = 0; S.opened = 0; emit();
}

// payload: the eye/req message (bytes); topic: the topic it came on (the AAD);
// publish(topic, Uint8Array): sends the encrypted answer on .../eye/res.
async function handle(payload, topic, publish) {
  if (!S.key) { log("request ignored: no camera key on this phone"); return; }
  let req;
  try { req = await openSealed(await S.key, topic, payload); }
  catch { S.unreadable++; emit(); log("request couldn't be decrypted (wrong camera key?)"); return; }
  S.opened++;
  const resTopic = topic.replace(/\/req$/, "/res");
  const reply = async obj => {
    // A page with Camera off answers errors late, so the phone that IS on wins the race
    // (jim prefers an ok answer that comes within ~1.5 s).
    if (!obj.ok && !S.wanted) await new Promise(r => setTimeout(r, OFF_ERROR_DELAY_MS));
    try { publish(resTopic, await seal(await S.key, resTopic, { v: 1, id: req.id, t: Date.now(), known: knownLabels(S.rows), ...obj })); }
    catch (e) { log("couldn't send the answer: " + e); }
  };
  const bad = checkRequest(req, Date.now(), S.seen);
  if (bad === "stale") { S.stale++; emit(); return log(`request dropped: its time is ${Math.round((req.t - Date.now()) / 1000)} s from this phone's`); }
  if (bad === "drop") return log("request dropped (malformed or repeated)");
  if (req.op === "cancel" && !bad) return cancel(req.target);
  // Camera off: stay out of list/teach/forget entirely (another page may hold the
  // taught parts), and only answer a look, late.
  if (!S.wanted && req.op !== "look") return log(`${req.op} ignored: Camera is off on this page`);
  if (bad) return reply({ ok: false, err: bad });
  if (S.queue.length >= MAX_QUEUE) return reply({ ok: false, err: "busy" });
  S.queue.push({ req, reply, aborted: false });
  if (!S.current) pump();
}

async function cancel(target) {
  S.queue = S.queue.filter(j => j.req.id !== target);
  if (S.current && S.current.req.id === target) S.current.aborted = true;
  const n = await removeRows(r => r.tid === target);           // a teach that already saved
  log(`cancelled ${target}` + (n ? `, removed ${n} photo(s)` : ""));
}

async function pump() {
  while (S.queue.length) {
    const job = S.current = S.queue.shift();
    try {
      const res = await run(job);
      if (!job.aborted && res) await job.reply(res);
    } catch (e) {
      log(`${job.req.op} failed: ${errText(e)}`);
      const err = e && e.code ? e.code : cameraLive() ? "model_failed" : "camera_off";
      if (!job.aborted) await job.reply({ ok: false, err });
    }
  }
  S.current = null;
}

async function ready() {           // -> null or an error code
  if (!S.wanted || S.camera === "error") return "camera_off";
  if (!(await waitForCamera(CAMERA_WAIT_MS))) return "camera_off";
  if (S.model === "ready") return null;
  if (S.held) return "ar_open";                  // the AR view is open: no model load now
  if (S.model === "failed") {
    // One failed download shouldn't break every later look until Camera off/on: try
    // again, at most once a minute (loadModel still waits for jim's voice).
    if (Date.now() - modelTriedAt < MODEL_RETRY_MS) return "model_failed";
    log("trying the vision model again");
    loading = null; S.triedFallback = false;
  }
  // first look/teach: start the model now and give it a moment (fast from the cache)
  const p = loadModel();
  await Promise.race([p, new Promise(r => setTimeout(r, MODEL_WAIT_MS))]);
  if (S.model === "ready") return null;
  return S.model === "failed" ? "model_failed" : "model_loading";
}

async function run(job) {
  const { req } = job;
  await loadMemory();
  if (req.op === "list") return { ok: true, err: null };
  if (req.op === "forget") {
    const name = req.name.trim().toLowerCase();
    return { ok: true, err: null, removed: await removeRows(r => r.label.toLowerCase() === name) };
  }
  const err = await ready();
  if (err) return { ok: false, err };

  if (req.op === "look") {
    const e = await embedFrame();
    const r = identify(e, S.labels, S.rows, S.web);
    S.lastLook = { emb: e, t: Date.now() };
    const tr = taughtRank(e, S.rows);
    const taughtTop = !tr.length ? "taught -"
      : "taught " + tr.slice(0, 2).map(([l, s]) => `${l} ${s.toFixed(3)}`).join(", ")
        + (tr.length > 1 ? ` (gap ${(tr[0][1] - tr[1][1]).toFixed(3)})` : "");
    log(`look: ${r.how} ${r.sure ? "sure" : "unsure"} ${r.label || "-"} (${r.score}) [${r.guesses.join(", ")}]`
        + ` | ${taughtTop} | by name ` + rankParts(e, S.labels, S.web).slice(0, 3)
          .map(([sc, i]) => `${S.labels.parts[i]} ${sc.toFixed(3)}`).join(", "));
    const out = { ok: true, err: null, ...r };
    if (req.photo === "yes" || (req.photo === "if_unsure" && !r.sure)) {
      if (!cameraLive()) throw fail("camera_off", "camera stopped before the photo");
      const jpeg = await jpegBase64();
      if (jpeg) out.jpeg = jpeg; else log("photo left out (encoder failed or over 100 KB)");
    }
    return out;
  }

  // teach: a few frames ~300 ms apart, plus the frame jim was just unsure about if
  // it shows the same thing (it could have been a different part)
  const name = req.name.trim();
  const embs = [];
  for (let i = 0; i < TEACH_FRAMES; i++) {
    if (i) await new Promise(r => setTimeout(r, TEACH_GAP_MS));
    if (job.aborted) return null;
    embs.push(await embedFrame());        // throws camera_off / model_failed
  }
  const L = S.lastLook;
  if (L && Date.now() - L.t < LAST_LOOK_MS && dot(L.emb, embs[0]) >= LAST_LOOK_SAME) embs.push(L.emb);
  if (job.aborted) return null;
  const t = Date.now();
  await addRows(embs.map(emb => ({ label: name, emb, tid: req.id, t })));
  const count = S.rows.filter(r => r.label.toLowerCase() === name.toLowerCase()).length;
  log(`taught "${name}": ${embs.length} photo(s), ${count} in all`);
  return { ok: true, err: null, count };
}

// ---- debug overlay (?debug=1): live top-3 every ~1 s --------------------------------------
function debugLoop() {
  clearInterval(debugTimer); debugTimer = null;
  if (!S.overlay || !S.wanted) return;
  debugTimer = setInterval(async () => {
    if (S.model !== "ready" || !cameraLive() || S.current || document.visibilityState !== "visible") return;
    try {
      const t0 = performance.now(), e = await embedFrame(), ms = Math.round(performance.now() - t0);
      const r = identify(e, S.labels, S.rows, S.web);
      const web = S.web ? "\nwith web photos: " + rankParts(e, S.labels, S.web).slice(0, 2)
        .map(([s, i]) => `${S.labels.parts[i]} ${s.toFixed(3)}`).join(", ") : "";
      S.overlay.textContent = topK(e, S.labels).map(([n, s]) => `${s.toFixed(3)} ${n}`).join("\n") + web
        + `\n${ms} ms · ${r.how}${r.sure ? " sure" : ""} ${r.label} (${r.score})`;
    } catch (err) { S.overlay.textContent = "embed failed: " + err; }
  }, 1000);
}

// ---- public API -----------------------------------------------------------------------
// start({video, key, overlay, model}): turn the camera on (asks permission the first
// time). getUserMedia is called synchronously inside this call, so calling start() from
// a tap handler keeps iOS's "user gesture" rule. model: true also loads the vision model
// (after gate() and while not held); false (the AR view) leaves it for the first look.
// overlay: an element for the debug readout.
async function start(opts = {}) {
  if (opts.video) S.video = opts.video;
  if ("key" in opts) setKey(opts.key);
  if ("overlay" in opts) S.overlay = opts.overlay;
  S.wanted = true; S.paused = false;
  const cam = startCamera();       // first: nothing async before getUserMedia
  loadMemory();
  if (opts.model) loadModel();
  debugLoop();
  await cam;
}

// The page's memory rules for the model (see "gate" above).
function setModelGate(f) { gate = typeof f === "function" ? f : () => Promise.resolve(); }
function holdModel(on) {
  on = !!on;
  if (on === S.held) return;
  S.held = on;
  if (on) heldP = new Promise(r => { unhold = r; });
  else if (unhold) { unhold(); unhold = null; }
  emit();
}

function stop() {
  S.wanted = false; S.paused = false; camGen++;
  stopTracks(); S.camera = "off";
  clearInterval(debugTimer); debugTimer = null;
  emit();
}

// While the mic is listening (only if the page's "pause camera while I talk" is on).
function pause() {
  if (!S.wanted || S.paused) return;
  S.paused = true; camGen++; stopTracks(); S.camera = "off"; emit();
}
function resume() {
  if (!S.wanted || !S.paused) return;
  S.paused = false; startCamera();
}

if (typeof window !== "undefined") {
  window.jimEye = { start, stop, pause, resume, handle, state, onState, setKey, loadModel, setModelGate, holdModel, modelSettled };
  window.dispatchEvent(new Event("jimeye"));
}

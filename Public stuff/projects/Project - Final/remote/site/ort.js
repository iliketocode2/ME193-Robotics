// ort.js: ONE ONNX Runtime for the whole page.
//
// jim's voice (tts.js, Piper) and the camera (eye.js, MobileCLIP-S0) both run ONNX
// models. With a runtime each (the voice's own onnxruntime-web 1.27 plus the one inside
// transformers.js), an iPhone ran out of memory: both models failed to load with an
// empty error (Dec 6 debug log), while the same page worked on desktop WebKit. Now both
// load this one runtime, so there is one WebAssembly heap, and withOrt() makes sure
// they never run a model at the same moment. (eye.js no longer uses transformers.js:
// its MobileCLIP preprocessing is just "256x256 RGB / 255", matched exactly in tests.)

export const ORT_VERSION = "1.31.0-dev.20260914-8d85527a0";   // = transformers.js 4.3.2's onnxruntime-web
const DIST = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
const ORT_URL = DIST + "ort.webgpu.bundle.min.mjs";               // the build transformers.js 4.3.2 used on the phone before
const SYMBOL = Symbol.for("onnxruntime");

// The wasm files transformers.js picked for this build (its backends/onnx.js), which
// worked on the iPhone: the asyncify build, or the plain one on Safari < 26 without WebGPU.
function wasmPaths() {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const m = /Version\/(\d+)[.\d]* (?:Mobile\/\S+ )?Safari/.exec(ua);
  const oldSafari = m && +m[1] < 26 && !/Chrome|CriOS|Android/.test(ua);
  const suffix = oldSafari && !(typeof navigator !== "undefined" && navigator.gpu) ? "" : ".asyncify";
  return { mjs: `${DIST}ort-wasm-simd-threaded${suffix}.mjs`, wasm: `${DIST}ort-wasm-simd-threaded${suffix}.wasm` };
}

let loading = null;
export function getOrt() {
  if (!loading) loading = import(ORT_URL).then(mod => {
    const ort = globalThis[SYMBOL] || mod;
    if (!globalThis[SYMBOL]) globalThis[SYMBOL] = ort;
    const w = ort.env.wasm;
    w.numThreads = 1;                 // GitHub Pages can't be cross-origin isolated: no threads
    w.proxy = false;
    if (!w.wasmPaths) w.wasmPaths = wasmPaths();
    return ort;
  }).catch(e => { loading = null; throw e; });
  return loading;
}

// An error as text that says what happened. Safari's Error.stack has no message in it,
// and ONNX Runtime sometimes throws errors with an empty message.
export function errorText(e) {
  if (e == null) return "unknown error";
  if (typeof e !== "object") return `${typeof e}: ${String(e)}`;
  const head = `${e.name || "Error"}: ${e.message || "(no message)"}`;
  const extra = String(e) !== head && String(e) !== "[object Object]" ? ` [${String(e)}]` : "";
  const stack = e.stack ? "\n    " + String(e.stack).split("\n").slice(0, 5).join("\n    ") : "";
  return head + extra + stack;
}

// One model run at a time across the page: the voice and the camera share a
// single-threaded runtime, and two runs interleaving in it isn't safe.
let chain = Promise.resolve();
export function withOrt(fn) {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

// GET a file into one buffer, reporting bytes as they arrive (for "loading 12/23 MB").
export async function fetchBytes(url, onBytes = () => {}, signal) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  const len = +r.headers.get("content-length") || 0;
  if (!r.body || !r.body.getReader) { const b = new Uint8Array(await r.arrayBuffer()); onBytes(b.length); return b; }
  const reader = r.body.getReader();
  let out = new Uint8Array(len || 1 << 20), n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.length > out.length) {
      const bigger = new Uint8Array(Math.max(out.length * 2, n + value.length));
      bigger.set(out.subarray(0, n)); out = bigger;
    }
    out.set(value, n); n += value.length; onBytes(value.length);
  }
  return n === out.length ? out : out.slice(0, n);
}

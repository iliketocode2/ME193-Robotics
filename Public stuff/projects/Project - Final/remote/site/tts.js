// tts.js: jim's one voice. A Piper neural voice (lessac) synthesized in the browser:
// espeak-ng phonemizer (WebAssembly) -> VITS model in onnxruntime-web (WebAssembly,
// one thread, so it works on GitHub Pages without cross-origin isolation).
//
// We run the model ourselves instead of using the piper-tts-web library: that library
// wants OPFS and threads, and re-creates the phonemizer for every sentence. Here the
// phonemizer module is created once and its main() called once per sentence.
//
// All big files (about 95 MB) are fetched by loadVoice() with progress, so the page can
// show "loading voice 34/95 MB". sw.js keeps them in the Cache API, so the second
// visit loads from the phone.
//
//   const v = await loadVoice({ voice: "medium" | "low", onProgress: (got, total) => {} });
//   const pcm = await v.synth("Hello there.");   // Float32Array, mono, v.sampleRate Hz

import { getOrt, withOrt } from "./ort.js";   // the ONE runtime the camera's model uses too (memory on iPhone)
const PHONEMIZE_JS = "https://cdn.jsdelivr.net/npm/@mintplex-labs/piper-tts-web@1.0.5/dist/piper-o91UDS6e.js/+esm";
const PW = "https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize";
const HF = "https://huggingface.co/diffusionstudio/piper-voices/resolve/main/en/en_US/lessac/";
export const VOICES = {
  medium: HF + "medium/en_US-lessac-medium.onnx",   // 22050 Hz, nicer; synth ~0.5x real time on a desktop
  low: HF + "low/en_US-lessac-low.onnx",            // 16000 Hz, about twice as fast, same download size
};
// Sizes for the progress bar when a response has no Content-Length. (The runtime's own
// wasm, ~13 MB, is fetched by ONNX Runtime itself and shared with the camera.)
const SIZES = { pwWasm: 635212, pwData: 18077249, model: 63201294 };

// Fetch into one preallocated buffer (no 2x peak for the 63 MB model), reporting bytes.
async function fetchBytes(url, expect, onBytes, signal) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`${r.status} for ${url}`);
  const len = +r.headers.get("content-length") || 0;
  if (!r.body || !r.body.getReader) {                    // very old browsers
    const b = new Uint8Array(await r.arrayBuffer()); onBytes(b.length); return b;
  }
  const reader = r.body.getReader();
  let out = new Uint8Array(len || expect), n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.length > out.length) {                  // size was wrong: grow
      const bigger = new Uint8Array(Math.max(out.length * 2, n + value.length));
      bigger.set(out.subarray(0, n)); out = bigger;
    }
    out.set(value, n); n += value.length; onBytes(value.length);
  }
  return n === out.length ? out : out.slice(0, n);
}

// Things the phonemizer would read out badly, or that aren't speech at all.
export function cleanForSpeech(text) {
  return String(text || "")
    .replace(/https?:\/\/\S+/g, " a link ")
    .replace(/°/g, " degrees")
    .replace(/[{}[\]<>*_#`|~^\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function loadVoice({ voice = "medium", onProgress = () => {} } = {}) {
  const model = VOICES[voice] || VOICES.medium;
  const total = SIZES.pwWasm + SIZES.pwData + SIZES.model;
  let got = 0, failed = false;
  const bump = n => { got += n; if (!failed) onProgress(Math.min(got, total), total); };
  onProgress(0, total);

  // If one download fails, stop the others (no point fetching 60 MB for nothing).
  const ac = new AbortController(), signal = ac.signal;
  const [ort, phon, cfg, pwWasm, pwData, onnx] = await Promise.all([
    getOrt(),
    import(PHONEMIZE_JS),
    fetch(model + ".json", { signal }).then(r => { if (!r.ok) throw new Error("voice config " + r.status); return r.json(); }),
    fetchBytes(PW + ".wasm", SIZES.pwWasm, bump, signal),
    fetchBytes(PW + ".data", SIZES.pwData, bump, signal),
    fetchBytes(model, SIZES.model, bump, signal),
  ]).catch(e => { failed = true; ac.abort(); throw e; });

  // ort.js already set one thread / no proxy / the wasm files, shared with the camera.
  let sess;
  try { sess = await withOrt(() => ort.InferenceSession.create(onnx, { executionProviders: ["wasm"] })); }
  catch (e) { throw Object.assign(new Error("the voice model didn't load: " + (e && e.message || String(e) || "no reason given")), { cause: e }); }

  // One phonemizer for the whole visit. print() gets one JSON line per call to main().
  let onLine = null;
  const pwDataBuf = pwData.buffer.slice(pwData.byteOffset, pwData.byteOffset + pwData.byteLength);
  const mod = await phon.createPiperPhonemize({
    print: line => { const f = onLine; onLine = null; if (f) f(line); },
    printErr: () => {},
    wasmBinary: pwWasm,
    getPreloadedPackage: () => pwDataBuf,
    locateFile: u => (u.endsWith(".wasm") ? PW + ".wasm" : PW + ".data"),
  });
  const phonemize = text => new Promise((ok, bad) => {
    const guard = setTimeout(() => { onLine = null; bad(new Error("phonemizer gave no output")); }, 5000);
    onLine = line => { clearTimeout(guard); try { ok(JSON.parse(line).phoneme_ids); } catch (e) { bad(e); } };
    try {
      mod.callMain(["-l", cfg.espeak.voice, "--input", JSON.stringify([{ text }]),
                    "--espeak_data", "/espeak-ng-data"]);
    } catch (e) { clearTimeout(guard); onLine = null; bad(e); }
  });

  const s = cfg.inference;
  async function run(text) {
    const ids = await phonemize(text);
    if (!ids || !ids.length) return new Float32Array(0);
    const o = await withOrt(() => sess.run({
      input: new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]),
      input_lengths: new ort.Tensor("int64", BigInt64Array.from([BigInt(ids.length)]), [1]),
      scales: new ort.Tensor("float32", Float32Array.from([s.noise_scale, s.length_scale, s.noise_w]), [3]),
    }));
    return o.output.data;
  }

  // One sentence at a time (an ORT session can't run twice at once), most recent results
  // kept in memory. pin() keeps the page's fixed sentences for good.
  let chain = Promise.resolve();
  const cache = new Map(), pinned = new Map(), CACHE_MAX = 40;
  const stats = { synths: 0, hits: 0, lastMs: 0, lastSeconds: 0 };
  function synth(raw) {
    const text = cleanForSpeech(raw);
    if (!text) return Promise.resolve(new Float32Array(0));
    if (pinned.has(text)) { stats.hits++; return Promise.resolve(pinned.get(text)); }
    if (cache.has(text)) {
      const v = cache.get(text); cache.delete(text); cache.set(text, v); stats.hits++;
      return Promise.resolve(v);
    }
    const p = chain.then(async () => {
      if (cache.has(text)) return cache.get(text);        // made while we waited
      const t0 = performance.now();
      const pcm = await run(text);
      stats.synths++; stats.lastMs = performance.now() - t0; stats.lastSeconds = pcm.length / cfg.audio.sample_rate;
      cache.set(text, pcm);
      while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
      return pcm;
    });
    chain = p.catch(() => {});
    return p;
  }
  async function pin(raw) {
    const text = cleanForSpeech(raw);
    const pcm = await synth(text);
    pinned.set(text, pcm); cache.delete(text);
    return pcm;
  }
  return { synth, pin, sampleRate: cfg.audio.sample_rate, voice: VOICES[voice] ? voice : "medium", stats };
}

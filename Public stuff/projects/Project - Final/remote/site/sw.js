// sw.js: keeps jim's voice files (about 95 MB from jsDelivr and Hugging Face) in the
// Cache API, so the second visit loads the voice from the phone in a few seconds.
// Cache-first for exactly those URLs; everything else (the page itself, MQTT's
// websocket, the labels) is untouched. The camera's model is cached here too now that eye.js
// runs it without transformers.js.
// The URLs are versioned (onnxruntime-web@1.31.0-dev..., piper-wasm@1.0.0, ...), so a cached copy never goes stale;
// bump CACHE when tts.js changes a URL, and old caches are deleted on activate.

const CACHE = "jim-voice-v3";   // v3: one shared ONNX Runtime (ort.js), and the camera model
// The worker's own version. Changing it makes browsers install this file again without
// touching CACHE (a new CACHE name deletes the 95 MB voice cache). The page's own files
// (index.html, *.js incl. preview.js and demo.js) are never cached here: they always come
// from the network, kept fresh by their ?v= query strings in index.html.
const SW_VERSION = "2026-12-07b";   // demo plans, part preview, lazy vision model, AR wake lock
const PREFIXES = [
  "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/",   // ort.js (voice + camera)
  "https://cdn.jsdelivr.net/npm/@mintplex-labs/piper-tts-web@1.0.5/",
  "https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/",
  "https://huggingface.co/diffusionstudio/piper-voices/resolve/main/en/en_US/lessac/",
  "https://huggingface.co/Xenova/mobileclip_s0/resolve/main/onnx/",   // eye.js (the camera model)
  "https://cdn.jsdelivr.net/npm/three@0.170.0/build/",                // ar.js (the AR view); added without
                                                                      // bumping CACHE, so the voice isn't re-downloaded
];

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith("jim-voice-") && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET" || !PREFIXES.some(p => req.url.startsWith(p))) return;   // network as usual
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req.url);
    if (hit) return hit;
    const res = await fetch(req);
    // Only complete, readable answers (Hugging Face redirects to its CDN; fetch follows).
    // Stored in the background, so the page still sees the download's progress.
    if (res.ok && res.status === 200 && res.type !== "opaque") {
      e.waitUntil(cache.put(req.url, res.clone()).catch(() => {}));   // quota full: just don't cache
    }
    return res;
  })());
});

// sw.js: keeps jim's voice files (about 95 MB from jsDelivr and Hugging Face) in the
// Cache API, so the second visit loads the voice from the phone in a few seconds.
// Cache-first for exactly those URLs; everything else (the page itself, MQTT's
// websocket, the vision model, which transformers.js caches on its own) is untouched.
// The URLs are versioned (onnxruntime-web@1.27.0 etc.), so a cached copy never goes stale;
// bump CACHE when tts.js changes a URL, and old caches are deleted on activate.

const CACHE = "jim-voice-v1";
const PREFIXES = [
  "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.27.0/dist/",
  "https://cdn.jsdelivr.net/npm/@mintplex-labs/piper-tts-web@1.0.5/",
  "https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/",
  "https://huggingface.co/diffusionstudio/piper-voices/resolve/main/en/en_US/lessac/",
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

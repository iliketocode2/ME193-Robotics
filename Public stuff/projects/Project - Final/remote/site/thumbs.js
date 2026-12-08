// thumbs.js: small pictures for the Build tab (a printed part at its size; the robot as it
// looks after each step), drawn by ONE shared offscreen three.js renderer into <img> tags.
//  * One WebGL context for all pictures (iPhone Safari caps contexts and memory). If it
//    can't be made, or is lost, every picture falls back to a placeholder (null).
//  * Each picture is cached by what decides it (part name + params; plan sizes + step), as
//    a blob URL; prune() revokes the ones no longer used.
//  * Pictures render one at a time, only when their <img> scrolls into view
//    (IntersectionObserver), so three.js loads only when the Build tab shows a plan.
//  * Every scene's geometries and materials are disposed right after drawing.
// Everything browser-specific is passed in, so tests can run it with fakes.

export function partKey(name, params, stableParams) { return `part:${name}:${stableParams(params)}`; }
export function stepKey(sig, step) { return `step:${sig}:${step.n}:${(step.show || []).join(",")}:${(step.added || []).join(",")}`; }

export function createThumbs({ loadThree, shellsGeometry, buildPart, extent, stepLook,
                               makeCanvas = () => document.createElement("canvas"),
                               IO = globalThis.IntersectionObserver, urls = globalThis.URL, log = () => {} } = {}) {
  const cache = new Map();          // key -> Promise<url | null>
  const stats = { contexts: 0, renders: 0 };
  let renderer = null, canvas = null, failed = false, chain = Promise.resolve();
  let io = null;
  const waiting = new Map();        // img -> job

  function getRenderer(THREE) {
    if (renderer || failed) return renderer;
    try {
      canvas = makeCanvas();
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
      stats.contexts++;
      renderer.setPixelRatio(1);
      renderer.setClearColor(0x000000, 0);
      canvas.addEventListener?.("webglcontextlost", (e) => { e.preventDefault?.(); failed = true; log("thumbs: WebGL context lost"); });
    } catch (e) {
      failed = true; renderer = null; log(`thumbs: no WebGL (${e && e.message})`);
    }
    return renderer;
  }

  function meshFor(THREE, it, look) {
    let geo;
    if (it.kind === "part") geo = shellsGeometry(THREE, it.shells);
    else if (it.kind === "box") geo = new THREE.BoxGeometry(...it.size);
    else { geo = new THREE.CylinderGeometry(it.size[0] / 2, it.size[0] / 2, it.size[2], 24); geo.rotateX(Math.PI / 2); }
    const mat = new THREE.MeshStandardMaterial({ color: look.color, emissive: look.emissive || 0, roughness: 0.6, metalness: 0.05,
                                                 transparent: look.opacity < 1, opacity: look.opacity });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.matrixAutoUpdate = false;
    mesh.matrix.fromArray(it.matrix);
    return mesh;
  }

  // draw pieces (assembly.js items, or one part) from a fixed 3/4 view -> blob URL | null
  async function draw(pieces, lookOf, w, h, frame = null) {
    const THREE = await loadThree();
    const r = getRenderer(THREE);
    if (!r) return null;
    const scene = new THREE.Scene();
    try {
      scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 1.7));
      const sun = new THREE.DirectionalLight(0xffffff, 1.6);
      sun.position.set(300, -400, 800);
      scene.add(sun);
      for (const it of pieces) scene.add(meshFor(THREE, it, lookOf(it)));
      const { lo, hi } = frame || extent(pieces);
      const c = [0, 1, 2].map((a) => (lo[a] + hi[a]) / 2);
      const rad = Math.max(1, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2);
      const fov = 30, d = (rad * 1.15) / Math.sin((fov * Math.PI) / 360);
      const camera = new THREE.PerspectiveCamera(fov, w / h, Math.max(1, d - rad * 2), d + rad * 2);
      const dir = [0.55, -0.75, 0.62], n = Math.hypot(...dir);      // the same 3/4 angle for every picture
      camera.up.set(0, 0, 1);
      camera.position.set(c[0] + (dir[0] / n) * d, c[1] + (dir[1] / n) * d, c[2] + (dir[2] / n) * d);
      camera.lookAt(c[0], c[1], c[2]);
      camera.updateProjectionMatrix?.();
      r.setSize(w, h, false);
      r.render(scene, camera);
      stats.renders++;
      const blob = await new Promise((ok) => { try { canvas.toBlob((b) => ok(b), "image/png"); } catch { ok(null); } });
      return blob ? urls.createObjectURL(blob) : null;
    } catch (e) {
      log(`thumbs: ${e && e.message}`);
      return null;
    } finally {
      scene.traverse?.((o) => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
    }
  }

  // one render at a time; the same key is drawn once
  function cached(key, job) {
    if (!cache.has(key)) {
      const p = chain.then(job, job);
      chain = p.catch(() => null);
      cache.set(key, p.catch(() => null));
    }
    return cache.get(key);
  }

  const api = {
    stats,
    get failed() { return failed; },
    // a printed part at its params (stl.js), alone
    part(name, params, stableParams, w = 160, h = 160) {
      return cached(partKey(name, params, stableParams), () => {
        const { shells } = buildPart(name, params);
        const it = { kind: "part", shells, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], printed: true };
        return draw([it], () => ({ color: 0xff8a1f, emissive: 0, opacity: 1 }), w, h, bboxOf(shells));
      });
    },
    // the robot after one step: the pieces placed so far, the new ones highlighted
    step(sig, step, items, w = 360, h = 270) {
      return cached(stepKey(sig, step), () => {
        const pieces = (step.show || []).map((i) => items[i]).filter(Boolean);
        if (!pieces.length) return Promise.resolve(null);
        const added = new Set((step.added || []).map((i) => items[i]));
        return draw(pieces, (it) => stepLook(it, added.has(it)), w, h);
      });
    },
    // render when the image scrolls into view (or at once without IntersectionObserver)
    observe(img, job, onDone) {
      const run = () => job().then((url) => onDone(url)).catch(() => onDone(null));
      if (typeof IO !== "function") { run(); return; }
      if (!io) {
        io = new IO((entries) => {
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            const j = waiting.get(e.target);
            io.unobserve(e.target);
            waiting.delete(e.target);
            if (j) j();
          }
        }, { rootMargin: "200px 0px" });
      }
      waiting.set(img, run);
      io.observe(img);
    },
    // forget images that are gone from the page
    forget(img) { if (waiting.delete(img) && io) io.unobserve(img); },
    // revoke every cached picture whose key isn't in `keep`
    prune(keep) {
      for (const [k, p] of cache) {
        if (keep.has(k)) continue;
        cache.delete(k);
        p.then((url) => { if (url) urls.revokeObjectURL(url); });
      }
    },
    keys() { return [...cache.keys()]; },
  };
  return api;
}

// bounding box of stl.js shells (Float32Arrays of xyz triples)
function bboxOf(shells) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const s of shells) for (let i = 0; i < s.length; i += 3) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], s[i + a]); hi[a] = Math.max(hi[a], s[i + a]); }
  return { lo, hi };
}

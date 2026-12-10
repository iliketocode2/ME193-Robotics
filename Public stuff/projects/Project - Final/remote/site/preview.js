// preview.js: one printed part in 3D, before you print it.
//
// The Preview button on a plan's part opens a small panel with that one part, made by
// stl.js from the plan's params (the same shells as the STL file), drawn with three.js:
// drag to turn it, pinch or scroll to zoom, the size from describe() underneath.
// three.js is loaded only on the tap (ar.js loadThree, the same copy the AR view uses),
// and closing the panel frees the WebGL context and the geometry (iPhone memory).
import { buildPart, describe } from "./stl.js?v=7";
import { loadThree, shellsGeometry, itemObject, disposeTree, planned } from "./ar.js?v=10";
import { FullView } from "./fullscreen.js?v=1";

const FOV = 35;

// The camera distance that fits a sphere of this radius in view (with a margin).
export function fitDistance(radius, fovDeg = FOV, margin = 1.25) {
  const r = Math.max(1, Number(radius) || 1);
  return (r * margin) / Math.sin((fovDeg * Math.PI) / 180 / 2);
}

// Drag (pixels) -> turn (radians); pitch kept between straight down and straight up.
export function dragTurn(view, dx, dy, k = 0.01) {
  const lim = Math.PI / 2 - 0.05;
  return { yaw: view.yaw + dx * k, pitch: Math.max(-lim, Math.min(lim, view.pitch + dy * k)), zoom: view.zoom };
}

export function clampZoom(z) { return Math.max(0.4, Math.min(4, z)); }

let current = null;               // one preview at a time

// one assembly.js piece (ar.js itemObject: a printed part's shells, a box / cylinder, or a
// procedural model such as jim's board, here at full detail)
function pieceMesh(THREE, it, look, log) {
  return itemObject(THREE, it, { lod: "high", look, edges: false, log: (m) => log(`preview: ${m}`) });
}

export function closePreview() { if (current) current.close(); }

// a build step's caption, plus a note when it shows planned parts (ghosted, plan v2) or
// parts that sit beside the robot by design
export function stepCaption(caption, pieces) {
  const notes = [];
  if ((pieces || []).some(planned)) notes.push("see-through parts are planned: they come with the 3D engine");
  if ((pieces || []).some((p) => p && p.offRobot)) notes.push("some parts sit beside the robot");
  return [caption, ...notes].filter(Boolean).join(" · ");
}

// -> a promise that settles once the part is on screen (or the panel says why not)
// pieces: instead of one part, assembly.js pieces (a build step: the robot so far), with
// look(piece) -> {color, emissive, opacity}, frame = extent(pieces) and a caption.
// fullscreen: open straight into full screen (call from the tap).
export async function openPreview({ name, params, title, pieces = null, look = null, frame = null, caption = "", fullscreen = false,
                                    log = () => {} } = {}) {
  closePreview();
  const box = document.createElement("div");
  box.className = "pvwrap";
  box.innerHTML = `<div class="pvpanel" role="dialog" aria-modal="true" aria-label="part preview">
      <div class="pvtop"><b class="pvtitle"></b>
        <button type="button" class="pvfull" aria-label="Show the preview full screen">⤢ Full screen</button>
        <button type="button" class="pvclose" aria-label="Close the preview">✕</button></div>
      <div class="pvstage"><canvas class="pvcanvas"></canvas><div class="pvmsg">Loading the 3D view...</div></div>
      <div class="pvsize"></div>
      <div class="pvhint">Drag to turn · pinch or scroll to zoom · double tap to reset</div>
    </div>`;
  document.body.appendChild(box);
  const $ = (s) => box.querySelector(s);
  $(".pvtitle").textContent = title || String(name || "part").replace(/_/g, " ");
  if (pieces) $(".pvsize").textContent = stepCaption(caption, pieces);
  else { try { $(".pvsize").textContent = describe(name, params); } catch { /* size line only */ } }
  const canvas = $(".pvcanvas"), msg = $(".pvmsg"), stage = $(".pvstage");
  const opener = document.activeElement;       // focus goes back here on close
  // full screen, the same way as the camera and AR views (fullscreen.js). Esc leaves full
  // screen first, a second Esc closes the preview.
  const full = new FullView({ el: $(".pvpanel"), label: "part preview", closeText: "Exit full screen", escape: false,
    onEnter: () => { $(".pvfull").hidden = true; }, onExit: () => { $(".pvfull").hidden = false; },
    onResize: () => st.size?.() });
  $(".pvfull").onclick = () => full.enter();

  const st = { closed: false, renderer: null, scene: null, geo: null, mats: [], ro: null, raf: 0 };
  const close = () => {
    if (st.closed) return;
    st.closed = true;
    full.exit("close");
    cancelAnimationFrame(st.raf);
    st.ro?.disconnect();
    removeEventListener("keydown", onKey);
    if (st.scene) disposeTree(st.scene);                     // models too (instanced LEDs)
    st.geo?.dispose();
    if (st.renderer) { st.renderer.dispose(); st.renderer.forceContextLoss?.(); }
    st.renderer = st.scene = st.geo = null;
    box.remove();
    if (current === handle) current = null;
    try { if (opener && opener.isConnected) opener.focus({ preventScroll: true }); } catch { /* gone */ }
  };
  const onKey = (e) => { if (e.key === "Escape") { if (full.active) full.exit("esc"); else close(); } };
  addEventListener("keydown", onKey);
  $(".pvclose").onclick = close;
  box.addEventListener("click", (e) => { if (e.target === box) close(); });   // tap outside the panel
  const handle = { close, full, get closed() { return st.closed; } };
  current = handle;
  try { $(".pvclose").focus({ preventScroll: true }); } catch { /* old browsers */ }
  if (fullscreen) full.enter();                  // still inside the tap

  let part = null;
  if (!pieces) {
    try { part = buildPart(name, params); }
    catch (e) { msg.textContent = `Couldn't make this part: ${e.message}`; log(`preview ${name}: ${e.message}`); return handle; }
  }

  let THREE;
  try { THREE = await loadThree(); }
  catch (e) { if (!st.closed) msg.textContent = `Couldn't load the 3D view: ${e.message}`; log(`preview: ${e.message}`); return handle; }
  if (st.closed) return handle;

  const renderer = st.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  const scene = st.scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 5000);
  camera.up.set(0, 0, 1);                                     // stl.js parts are z up (as printed)
  scene.add(new THREE.AmbientLight(0xffffff, 0.55));
  const light = new THREE.DirectionalLight(0xffffff, 2.2);    // the one light, over the camera's shoulder
  camera.add(light); light.position.set(1, 2, 0); scene.add(camera);

  const pivot = new THREE.Group();
  scene.add(pivot);
  let dist;
  if (pieces) {
    // a build step: every piece placed so far, about the middle of the whole
    const inner = new THREE.Group();
    for (const it of pieces) inner.add(pieceMesh(THREE, it, look ? look(it) : null, log));
    const lo = frame ? frame.lo : [0, 0, 0], hi = frame ? frame.hi : [100, 100, 100];
    inner.position.set(-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, -(lo[2] + hi[2]) / 2);
    pivot.add(inner);
    dist = fitDistance(Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2);
  } else {
    const geo = st.geo = shellsGeometry(THREE, part.shells);
    geo.computeBoundingBox(); geo.computeBoundingSphere();
    const c = geo.boundingBox.getCenter(new THREE.Vector3());
    geo.translate(-c.x, -c.y, -c.z);                            // turn about its own middle
    const mat = new THREE.MeshStandardMaterial({ color: 0xff8a1f, roughness: 0.6, metalness: 0.05 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 35), new THREE.LineBasicMaterial({ color: 0x7a3a00 })));
    pivot.add(mesh);
    dist = fitDistance(geo.boundingSphere.radius);
  }
  msg.remove();

  const home = { yaw: -0.6, pitch: 0.55, zoom: 1 };
  let view = { ...home };
  const draw = () => {
    st.raf = 0;
    if (st.closed) return;
    const d = dist / view.zoom;
    camera.position.set(d * Math.cos(view.pitch) * Math.sin(view.yaw), -d * Math.cos(view.pitch) * Math.cos(view.yaw), d * Math.sin(view.pitch));
    camera.lookAt(0, 0, 0);
    renderer.render(scene, camera);
  };
  const redraw = () => { if (!st.raf && !st.closed) st.raf = requestAnimationFrame(draw); };   // only when something changed
  const size = () => {
    const w = Math.max(1, Math.round(stage.clientWidth)), h = Math.max(1, Math.round(stage.clientHeight));
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    redraw();
  };
  st.size = size;
  if (typeof ResizeObserver === "function") { st.ro = new ResizeObserver(size); st.ro.observe(stage); }
  size();

  // drag = turn, two fingers = zoom, wheel = zoom, double tap = reset
  const pts = new Map();
  let start = null, lastTap = 0;
  canvas.style.touchAction = "none";
  canvas.addEventListener("pointerdown", (e) => {
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    canvas.setPointerCapture?.(e.pointerId);
    start = { pts: new Map(pts), view: { ...view }, t: performance.now(), moved: false };
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!pts.has(e.pointerId) || !start) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const a = [...pts.values()], b = [...start.pts.values()];
    if (a.length >= 2 && b.length >= 2) {
      const d = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
      view = { ...view, zoom: clampZoom(start.view.zoom * d(a[0], a[1]) / Math.max(1, d(b[0], b[1]))) };
      start.moved = true;
    } else if (a.length === 1 && b.length === 1) {
      const dx = a[0].x - b[0].x, dy = a[0].y - b[0].y;
      if (Math.hypot(dx, dy) > 4) start.moved = true;
      view = dragTurn(start.view, dx, dy);
    }
    redraw();
  });
  const up = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (start && !start.moved && !pts.size && performance.now() - start.t < 350) {
      const now = performance.now();
      if (now - lastTap < 320) { view = { ...home }; redraw(); }
      lastTap = now;
    }
    if (!pts.size) start = null;
    else start = { pts: new Map(pts), view: { ...view }, t: performance.now(), moved: true };   // one finger left: keep turning from here
  };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    view = { ...view, zoom: clampZoom(view.zoom * Math.exp(-e.deltaY * 0.0015)) };
    redraw();
  }, { passive: false });
  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); if (!st.closed) stage.textContent = "3D view lost; close and open it again."; });
  log(pieces ? `preview: ${pieces.length} pieces` : `preview ${name}: ${Math.round(st.geo.attributes.position.count / 3)} triangles`);
  return handle;
}

// AR view: the planned robot drawn into the phone's live camera feed.
//
// iPhone Safari has no WebXR, so the page tracks the world itself:
//  * marker: a printed jim marker (marker.html) next to where the robot will go.
//    js-aruco2 finds it in each video frame, POS.Posit gives its pose, and the
//    robot is drawn on it at real size (arpose.js has the math, tested in node).
//  * gyro: when the marker leaves the view, the phone's orientation keeps the
//    robot where it was (it turns with the phone; walking around needs the marker).
//  * preview: no marker yet -> the robot floats in front of the camera; drag to
//    turn it, pinch to zoom.
// Tap a part to see what it is. The plan's parts come from assembly.js; printed
// parts are the STLs made by stl.js from the plan's params; jim (the UNO Q), the motor
// driver and the power bank are procedural models (models/index.js). The board's LED
// matrix shows jim's own matrix when the page knows it (ARView.setJimMatrix).
import { assemble, extent, chain, T as Tm, Rz } from "./assembly.js?v=9";
import * as P from "./arpose.js?v=2";
import { describe } from "./stl.js?v=7";
import { FullView } from "./fullscreen.js?v=1";
import { buildModel } from "./models/index.js?v=1";
import { C as PARTS_C } from "./parts.js?v=3";

const THREE_URL = "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js";
const ARUCO = ["svd.js", "posit1.js", "cv.js", "aruco.js"];
const DETECT_MAX = 640;          // detection image long side (px): the full camera frame on an iPhone (640x480)
const LOST_MS = 400;             // keep the last marker pose this long before falling back

let THREE = null, libs = null, threeP = null;

function loadScript(src) {
  return new Promise((ok, bad) => {
    const s = document.createElement("script");
    s.src = src; s.async = false;
    s.onload = ok; s.onerror = () => bad(new Error(`couldn't load ${src}`));
    document.head.appendChild(s);
  });
}

// three.js alone (the per-part preview needs no marker detection). Resolves to the module.
export function loadThree() {
  if (!threeP) {
    threeP = import(THREE_URL).then((m) => { THREE = m; return m; });
    threeP.catch(() => { threeP = null; });       // let a later tap retry
  }
  return threeP;
}

export function loadLibs() {
  if (!libs) {
    libs = (async () => {
      if (!window.AR || !window.POS) for (const f of ARUCO) await loadScript(`vendor/js-aruco2/${f}?v=1`);
      await loadThree();
    })();
    libs.catch(() => { libs = null; });           // let a later tap retry
  }
  return libs;
}

// stl.js shells (Float32Arrays of triangle corners, xyz xyz ...) -> one Float32Array
export function flattenShells(shells) {
  const n = shells.reduce((c, s) => c + s.length, 0);
  const pos = new Float32Array(n);
  let o = 0;
  for (const s of shells) { pos.set(s, o); o += s.length; }
  return pos;
}

// ... -> a three.js BufferGeometry with normals (used by the AR view and the part preview)
export function shellsGeometry(three, shells) {
  const geo = new three.BufferGeometry();
  geo.setAttribute("position", new three.BufferAttribute(flattenShells(shells), 3));
  geo.computeVertexNormals();
  return geo;
}

// A part with no room on the robot (assembly.js fit: false) stands on the table beside it.
export const NO_ROOM = "no room on the robot";
export const misfit = (it) => !!it && it.fit === false;
// Composed plans (plan v2): a printed part stl.js can't make yet (assembly.js planned: true)
// is a see-through placeholder labeled "planned"; a part that sits beside the robot by
// design (offRobot: the pump in its cup, a bench supply) says so.
export const PLANNED = "planned";
export const planned = (it) => !!it && it.planned === true;
export function itemLabel(it) {
  let l = String(it.label || "");
  if (misfit(it) && !l.includes(NO_ROOM)) l = `${l} (${NO_ROOM})`;
  if (planned(it) && !/\bplanned\b/.test(l)) l = `${l.replace(/ \(coming with the 3D engine\)| \(([^()]*), coming with the 3D engine\)/, (m, a) => (a ? ` (${a})` : ""))} (${PLANNED})`;
  if (it && it.offRobot && !/beside the robot/.test(l)) l = `${l} (beside the robot)`;
  return l;
}
// the pieces that are really mounted on the robot (fit: false ones are not)
export const mountedItems = (items) => (items || []).filter((it) => it && !misfit(it) && !it.keepout);

// The AR view's legend: one row per kind of part ("left wheel" and "right wheel" -> "wheel"),
// printed parts first, parts with no room last, colors as CSS hex.
export function legendItems(items) {
  const seen = new Map();
  for (const it of items || []) {
    if (!it || !it.label) continue;
    const label = itemLabel(it).replace(/^((left|right|front|back|rear)\s+)+/i, "");     // "back right deck post" -> "deck post"
    const key = `${label}|${it.printed ? 1 : 0}|${misfit(it) ? 1 : 0}|${planned(it) ? 1 : 0}`;
    if (!seen.has(key)) seen.set(key, { label, printed: !!it.printed, color: "#" + (Number(it.color) >>> 0).toString(16).padStart(6, "0").slice(-6),
      ...(misfit(it) ? { misfit: true } : {}), ...(planned(it) ? { planned: true } : {}) });
  }
  const rank = (e) => (e.misfit ? 3 : e.planned ? 1 : e.printed ? 0 : 2);
  return [...seen.values()].sort((a, b) => rank(a) - rank(b));
}

// What jim's LED matrix shows for a piece: the page's frame (setJimMatrix), else the
// piece's own content if it has one (a word, 8 x 13 rows or 104 values; NOT the 6-number
// LED box assembly.js puts in item.led), else "hi".
export function ledContent(it, frame = null) {
  if (frame != null) return frame;
  const l = it && it.led;
  if (typeof l === "string") return l;
  if (Array.isArray(l) && (l.length === 8 || l.length === 104)) return l;
  return "hi";
}

// a piece's own-frame box [x0, y0, z0, x1, y1, z1] (the frame its matrix maps)
export function localBoxOf(it) {
  const [sx, sy, sz] = it.size;
  if (it.kind === "model" && it.box) return it.box;
  return it.kind === "part" ? [0, 0, 0, sx, sy, sz] : [-sx / 2, -sy / 2, -sz / 2, sx / 2, sy / 2, sz / 2];
}

function mats(obj) {
  const out = [];
  obj.traverse?.((o) => { if (o.material) for (const m of [].concat(o.material)) if (!out.includes(m)) out.push(m); });
  return out;
}

// One assembly.js piece -> a three.js object placed by the piece's matrix (shared by the AR
// view, the preview and the Build-tab pictures). Printed parts are opaque orange with dark
// edges (edges: true); bought parts opaque (Stage 4 adds ghosting as a mode).
//  * kind "model": models/index.js builds the component in its own frame (the matrix's
//    frame: the board corner, z = 0 at the PCB bottom). lod "low" for AR and thumbnails.
//    ledFrame: what jim's LED matrix shows. If the model can't be built, a plain box of
//    the piece's own-frame box stands in (and log says why).
//  * look {color, emissive, opacity} (step pictures): recolors parts and boxes; a model
//    keeps its own colors and takes only the emissive highlight.
//  * fit: false: see-through, with a dashed red outline of its box.
//  * planned: true (a printed part that comes with the 3D engine): see-through (ghosted) with
//    a dashed orange outline, whatever the look says.
// free every geometry, material and instanced buffer under obj (models included)
export function disposeTree(obj) {
  obj.traverse?.((o) => {
    o.geometry?.dispose?.();
    for (const m of o.material ? [].concat(o.material) : []) m.dispose?.();
    if (o.isInstancedMesh) o.dispose?.();
  });
}

export function itemObject(three, it, { lod = "high", ledFrame = null, look = null, edges = true, segments = 32,
                                        build = buildModel, C = PARTS_C, shells = shellsGeometry, log = () => {} } = {}) {
  const off = misfit(it), ghost = planned(it), keep = !!(it && it.keepout);
  const color = look ? look.color : it.color;
  const opacity = keep ? 0.08 : off ? 0.45 : ghost ? 0.35 : look && look.opacity < 1 ? look.opacity : 1;
  const material = (c) => new three.MeshStandardMaterial({ color: c, emissive: (look && look.emissive) || 0, roughness: 0.55,
    metalness: it.printed ? 0.05 : 0.2, transparent: opacity < 1, opacity });
  let obj = null;
  if (it.kind === "model") {
    try {
      obj = build(three, C, it.componentId, { lod, ledFrame: ledContent(it, ledFrame), color: it.model === "unoq" ? undefined : color });
    } catch (e) { log(`model ${it.componentId}: ${e && e.message}`); obj = null; }
    if (obj) {
      for (const m of mats(obj)) {
        if (look && look.emissive && m.emissive && m.emissive.setHex) m.emissive.setHex(look.emissive);
        if (off) { m.transparent = true; m.opacity = Math.min(m.opacity ?? 1, opacity); m.depthWrite = false; }
      }
    } else {
      const b = localBoxOf(it);
      const geo = new three.BoxGeometry(b[3] - b[0], b[4] - b[1], b[5] - b[2]);
      geo.translate?.((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2);
      obj = new three.Mesh(geo, material(color));
    }
  } else {
    let geo;
    if (it.kind === "part") geo = shells(three, it.shells);
    else if (it.kind === "box") geo = new three.BoxGeometry(...it.size);
    else { geo = new three.CylinderGeometry(it.size[0] / 2, it.size[0] / 2, it.size[2], segments); geo.rotateX(Math.PI / 2); }   // along z, like assembly.js
    obj = new three.Mesh(geo, material(color));
    if ((ghost || keep) && obj.material) obj.material.depthWrite = false;
    if (edges && it.printed) obj.add(new three.LineSegments(new three.EdgesGeometry(geo, 35), new three.LineBasicMaterial({ color: 0x7a3a00 })));
  }
  if (off || ghost || keep) {
    try {
      const b = localBoxOf(it), g = new three.BoxGeometry(b[3] - b[0] + 2, b[4] - b[1] + 2, b[5] - b[2] + 2);
      const line = new three.LineSegments(new three.EdgesGeometry(g), new three.LineDashedMaterial({ color: off ? 0xd23c3c : keep ? 0x5b8fd9 : 0xd9822b, dashSize: 4, gapSize: 3 }));
      g.dispose();
      line.position.set((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2);
      line.computeLineDistances();
      line.userData.outline = true;
      obj.add(line);
    } catch { /* an outline is a nicety */ }
  }
  obj.matrixAutoUpdate = false;
  obj.matrix.fromArray(it.matrix);
  (obj.userData ||= {}).item = it;
  return obj;
}

// The AR view's pieces: assembly.js's, plus (composed plans) each swing keep-out layout.js
// reserves for an arm or a pan-tilt head (layoutModules().keepouts: the arm turns +-90 degrees
// toward the front and reaches out above its shoulder), drawn as a faint dashed box so the
// student sees where nothing may stand. The arm itself is drawn upright in its home pose,
// inside that box. Step pictures and thumbnails don't draw the keep-outs.
export function arItems(plan) {
  const detail = {};
  const items = assemble(plan, detail);
  const L = detail.layout, frame = detail.frame;
  if (detail.kind !== "composed" || !L || !Array.isArray(L.keepouts) || !frame) return items;
  for (const k of L.keepouts) {
    const b = k.box;
    if (!Array.isArray(b) || b.length !== 6) continue;
    const size = [b[3] - b[0], b[4] - b[1], b[5] - b[2]];
    if (!size.every((v) => v > 0)) continue;
    items.push({ kind: "box", label: `${k.id || "swing"} (keep clear)`, size, keepout: true, module: k.module, printed: false, color: 0x5b8fd9,
                 matrix: chain(frame, Tm((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2)) });
  }
  return items;
}

// Keep the screen on (AR is hands-busy: you hold the phone over the table). The lock is
// dropped by the browser whenever the page is hidden, so it's asked for again when the
// page comes back. Fails silently where there's no Wake Lock API (older iOS).
// Every request and every stop() bumps a generation number: a lock that arrives after a
// newer request or a close (close + reopen while the first request was pending) is
// released at once, so at most one lock is ever held.
export class ScreenWake {
  constructor(nav = globalThis.navigator, doc = globalThis.document, log = () => {}) {
    this.nav = nav; this.doc = doc; this.log = log; this.on = false; this.lock = null; this.gen = 0;
    this.onVis = () => { if (this.on && this.doc.visibilityState === "visible" && (!this.lock || this.lock.released)) this.request(); };
  }
  async request() {
    const gen = ++this.gen;
    try {
      const wl = this.nav && this.nav.wakeLock;
      if (!wl || typeof wl.request !== "function") return null;
      const lock = await wl.request("screen");
      if (!this.on || gen !== this.gen) {             // closed, or asked again, while asking
        Promise.resolve().then(() => lock.release()).catch(() => {});
        return null;
      }
      const old = this.lock;
      this.lock = lock;
      if (old && old !== lock && !old.released) Promise.resolve().then(() => old.release()).catch(() => {});
      return lock;
    } catch (e) { this.log(`wake lock: ${e && e.name}`); return null; }
  }
  start() {
    if (this.on) return;
    this.on = true;
    this.doc?.addEventListener?.("visibilitychange", this.onVis);
    this.request();
  }
  stop() {
    if (!this.on) return;
    this.on = false; this.gen++;                       // a request still pending is stale now
    this.doc?.removeEventListener?.("visibilitychange", this.onVis);
    const l = this.lock; this.lock = null;
    if (l && !l.released) Promise.resolve().then(() => l.release()).catch(() => {});
  }
}

// ── gyro: DeviceOrientation -> camera quaternion (y up world) ────────────────
function gyroQuat(q, e) {
  const d = Math.PI / 180;
  const euler = new THREE.Euler(e.beta * d, e.alpha * d, -e.gamma * d, "YXZ");
  q.setFromEuler(euler);
  q.multiply(new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)));     // camera looks out of the screen's back
  // iOS: window.orientation is the phone's own rotation (0 upright); screen.orientation
  // can describe the screen instead (emulators report 90 for a portrait phone)
  const angle = typeof window.orientation === "number" ? window.orientation : (screen.orientation && screen.orientation.angle) || 0;
  q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -angle * d));
  return q;
}

export class ARView {
  constructor({ wrap, video, log = () => {}, ensureCamera = () => "on", releaseCamera = () => {}, onOpen = () => {}, onClose = () => {} }) {
    this.wrap = wrap; this.video = video; this.log = log;
    this.ensureCamera = ensureCamera; this.releaseCamera = releaseCamera;
    this.onOpen = onOpen; this.onClose = onClose;
    this.wakeLock = new ScreenWake(navigator, document, log);
    this.open_ = false; this.gen = 0;
    this.jimFrame = null;                    // jim's LED matrix (setJimMatrix); null: "hi"
  }

  // Call straight from a tap: iOS only asks for motion access inside the tap.
  open(plan) {
    if (this.open_) this.close();
    const items = arItems(plan);
    if (!items.length) { this.log("ar: nothing to show in this plan"); return false; }
    let gyroAsk = null;
    const DOE = window.DeviceOrientationEvent;
    if (DOE && typeof DOE.requestPermission === "function") gyroAsk = DOE.requestPermission().catch(() => "denied");
    const gen = ++this.gen;                  // a close + reopen while three.js loads must not build twice
    this.open_ = true;
    this.plan = plan; this.items = items;
    try { this.onOpen(); } catch (e) { this.log(`ar onOpen: ${e.message}`); }
    // the camera starts right here, inside the tap (iOS), without waiting for anything else
    this.camera_ = this.ensureCamera();      // "on" | "started" | "nokey" | "failed"
    this.wakeLock.start();
    // the camera box lives in a panel that's hidden while the camera is off: show it while AR is open
    this.unhid = [];
    for (let e = this.wrap.parentElement; e; e = e.parentElement) if (e.hidden) { e.hidden = false; this.unhid.push(e); }
    this.buildUI(plan);
    // the AR view always fills the screen (CSS; the real Fullscreen API too where there is
    // one, asked for in this tap). Leaving full screen (✕, Esc, the browser's exit) closes AR.
    this.full = new FullView({ el: this.wrap, closeButton: this.closeBtn, label: "AR view", escape: true,
      onResize: () => this.layout(), onExit: () => this.close() });
    this.full.enter();
    this.status("Loading the 3D view...");
    loadLibs().then(async () => {
      const g = gyroAsk ? await gyroAsk : "granted";
      if (!this.open_ || gen !== this.gen) return;
      this.startGyro(g);
      this.buildScene();
      this.loop();
    }).catch((e) => { if (gen === this.gen) this.status(`Couldn't load the 3D view: ${e.message}`); this.log(`ar: ${e.message}`); });
    return true;
  }

  cameraNote() {
    if (this.camera_ === "nokey") return "Camera is off (it needs jim's camera key): close this, tap Camera, then come back. ";
    if (this.camera_ === "failed") return "The camera didn't start. ";
    // permission denied (or no camera): say so, instead of "Waiting..." forever
    let st = null;
    try { st = globalThis.jimEye && globalThis.jimEye.state(); } catch {}
    if (st && st.camera === "error") {
      return /blocked/i.test(st.note || "") || !st.note ? "Camera blocked — allow it in Settings › Safari › Camera. "
                                                         : `The camera didn't start (${st.note}). `;
    }
    const v = this.video;
    if (!(v.readyState >= 2 && v.videoWidth)) return "Waiting for the camera... ";
    return "";
  }

  // ── DOM ─────────────────────────────────────────────────────────────────
  buildUI(plan) {
    const el = (tag, cls, text, parent) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; (parent || this.ui).appendChild(e); return e; };
    this.wrap.classList.add("ar");
    this.ui = document.createElement("div");
    this.ui.className = "arui";
    this.wrap.appendChild(this.ui);
    // A small overlay: title + close, the marker status, a hint, the tapped part's name,
    // and a legend of the parts. The marker size and the printable marker are in the
    // page's Settings sheet.
    const top = el("div", "artop");
    el("div", "artitle", plan.goal ? `Build: ${plan.goal}` : "Build plan", top);
    const x = el("button", "arclose", "✕ Close", top);
    x.type = "button";
    x.setAttribute("aria-label", "Close the AR view");
    this.closeBtn = x;                       // FullView wires it (close = leave full screen = close AR)
    this.statusEl = el("div", "arstatus");
    this.statusEl.setAttribute("role", "status");
    el("div", "arhint", "Tap a part for its name · drag to turn · pinch to zoom");
    const foot = el("div", "arfoot");          // pinned to the bottom: the tapped part, then the legend
    this.labelEl = el("div", "arlabel", null, foot);
    this.labelEl.setAttribute("aria-live", "polite");
    this.labelEl.hidden = true;
    const bottom = el("div", "arbottom", null, foot);
    const legend = el("ul", "arlegend", null, bottom);
    legend.setAttribute("aria-label", "Parts in this view");
    for (const it of legendItems(this.items)) {
      const li = el("li", null, null, legend);
      const sw = el("span", "arswatch", null, li);
      sw.style.background = it.color;
      if (!it.printed) sw.classList.add("bought");
      if (it.misfit) { li.classList.add("misfit"); sw.style.opacity = "0.5"; sw.style.outline = "1px dashed #d23c3c"; }
      if (it.planned) { li.classList.add("planned"); sw.style.opacity = "0.45"; sw.style.outline = "1px dashed #d9822b"; }
      li.appendChild(document.createTextNode(`${it.label}${it.printed ? " (print)" : ""}`));
    }
    const off = this.items.filter(misfit).length;
    if (off) el("div", "arhint", `${off} part${off > 1 ? "s" : ""} with no room on the robot stand${off > 1 ? "" : "s"} beside it (red dashed outline)`, foot);
    const reset = el("button", "arbtn", "Reset view", bottom);
    reset.type = "button";
    reset.onclick = () => this.resetView();
    this.canvas = document.createElement("canvas");
    this.canvas.className = "arcanvas";
    this.wrap.insertBefore(this.canvas, this.ui);
    this.bindTouch();
  }

  markerMm() {
    const n = Number(localStorage.getItem("jimMarkerMm"));
    return Number.isFinite(n) && n >= 10 && n <= 400 ? n : P.MARKER_MM;
  }

  status(text, kind = "") {
    if (!this.statusEl) return;
    if (this.statusEl.textContent !== text) this.statusEl.textContent = text;
    if (this.statusEl.dataset && this.statusEl.dataset.kind !== kind) this.statusEl.dataset.kind = kind;   // CSS colors "found" green
  }

  // ── scene ───────────────────────────────────────────────────────────────
  buildScene() {
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, alpha: true, antialias: true });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(50, 4 / 3, 5, 20000);       // mm
    this.camera.matrixAutoUpdate = true;
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x444455, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(300, 800, 600);
    this.scene.add(sun);
    this.anchor = new THREE.Group(); this.anchor.matrixAutoUpdate = false;
    this.model = new THREE.Group();                                         // user turn + zoom, in marker space
    this.anchor.add(this.model);
    this.scene.add(this.anchor);
    this.meshes = [];
    for (const it of this.items) this.model.add(this.meshFor(it));
    const { lo, hi } = extent(this.items);
    this.radius = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2;
    this.detectCanvas = document.createElement("canvas");
    this.detectCtx = this.detectCanvas.getContext("2d", { willReadFrequently: true });
    this.detector = new window.AR.Detector({ dictionaryName: "ARUCO_MIP_36h12" });
    this.pose = null; this.seenAt = 0; this.worldAnchor = null;
    this.resetView();
    this.onResize = () => this.layout();
    window.addEventListener("resize", this.onResize);
    this.canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); this.status("3D view lost; close and open it again."); });
    this.layout();
  }

  // one piece (itemObject); jim's model at the low level of detail (a phone draws AR every frame)
  meshFor(it) {
    const obj = itemObject(THREE, it, { lod: "low", ledFrame: this.jimFrame, log: (m) => this.log(`ar: ${m}`) });
    this.meshes.push(obj);
    return obj;
  }

  // What jim's LED matrix shows: 8 x 13 (bool or 0..7), 104 values, or a word / icon name
  // (models/unoq.js setMatrix). The page calls this with jim's current matrix (from his
  // MQTT status); it's kept for the next open too. null: back to "hi".
  setJimMatrix(frame) {
    this.jimFrame = frame == null ? null : frame;
    for (const m of this.meshes || []) {
      if (m.userData.item?.model !== "unoq" || typeof m.setMatrix !== "function") continue;
      try { m.setMatrix(ledContent(m.userData.item, this.jimFrame)); } catch (e) { this.log(`ar: jim's matrix: ${e.message}`); }
    }
  }

  resetView() {
    this.turn = 0; this.zoom = 1;
    if (this.model) this.applyModel();
    this.selected && this.select(null);
    if (!this.pose) this.worldAnchor = null;     // no marker yet: bring the preview back in front of the phone
  }

  applyModel() {
    this.model.rotation.set(0, 0, this.turn);
    this.model.scale.setScalar(this.zoom);
  }

  // canvas = the video's own aspect, both object-fit: cover -> identical crop
  layout() {
    if (!this.renderer) return;
    const vw = this.video.videoWidth || 640, vh = this.video.videoHeight || 480;
    const s = Math.min(1, DETECT_MAX / Math.max(vw, vh));
    this.W = Math.round(vw * s); this.H = Math.round(vh * s);
    this.detectCanvas.width = this.W; this.detectCanvas.height = this.H;
    this.f = P.focalFor(this.W, this.H);
    this.posit = null;
    this.camera.fov = P.fovDeg(this.H, this.f);
    this.camera.aspect = this.W / this.H;
    this.camera.updateProjectionMatrix();
    const box = this.wrap.getBoundingClientRect();
    const k = Math.max(box.width / vw, box.height / vh);                       // cover scale
    this.renderer.setSize(Math.round(vw * k), Math.round(vh * k), false);
    this.vw = vw; this.vh = vh;
  }

  // ── gyro ────────────────────────────────────────────────────────────────
  startGyro(permission) {
    this.gyro = null;
    if (permission !== "granted" || !("DeviceOrientationEvent" in window)) { this.log(`ar: gyro ${permission}`); return; }
    this.onOrient = (e) => { if (e.alpha != null) this.gyro = { alpha: e.alpha, beta: e.beta, gamma: e.gamma }; };
    window.addEventListener("deviceorientation", this.onOrient);
  }

  camQuat() { return this.gyro ? gyroQuat(new THREE.Quaternion(), this.gyro) : null; }

  // ── per frame ───────────────────────────────────────────────────────────
  loop() {
    if (!this.open_) return;
    this.raf = requestAnimationFrame(() => this.loop());
    try { this.frame(performance.now()); } catch (e) { this.log(`ar frame: ${e.message}`); }
  }

  frame(now) {
    const v = this.video;
    if (v.videoWidth && (v.videoWidth !== this.vw || v.videoHeight !== this.vh)) this.layout();
    let found = null;
    // detect only on a new camera frame (~30 fps, rAF is 60), and every other new frame
    // if detection is slow (a busy, textured table): keeps touch and drawing smooth
    // (and at least every 150 ms in case a browser doesn't advance currentTime on a live stream)
    const t = v.currentTime;
    const newFrame = t === undefined || t !== this.lastFrameT || now - (this.lastDetectAt || 0) > 150;
    this.skip = this.lastDetectMs > 30 ? !this.skip : false;
    if (v.readyState >= 2 && v.videoWidth && !this.dragging && newFrame && !this.skip) {
      this.lastFrameT = t; this.lastDetectAt = now;
      const t0 = performance.now();
      this.detectCtx.drawImage(v, 0, 0, this.W, this.H);
      const img = this.detectCtx.getImageData(0, 0, this.W, this.H);
      found = this.detector.detect(img).find((m) => m.id === P.MARKER_ID) || null;   // jim's marker only
      this.lastDetectMs = performance.now() - t0;
    }
    const q = this.camQuat();
    if (found) {
      if (!this.posit) this.posit = new window.POS.Posit(this.markerMm(), this.f);
      const pose = this.posit.pose(P.centerCorners(found.corners, this.W, this.H));
      if (P.plausible(pose)) {
        // world up in the camera frame: from the gyro, else the phone's own up
        const up = q ? new THREE.Vector3(0, 1, 0).applyQuaternion(q.clone().invert()).toArray() : [0, 1, 0];
        const pick = P.choosePose(pose, this.pose, up);
        let m = P.poseToMatrix(pick.R, pick.t);
        if (q) m = P.levelPose(m, up);              // on a table: its normal IS gravity's up (steadies a top-down view)
        this.pose = P.smooth(this.pose, m, 0.55);
        this.seenAt = now;
        if (q) {                                     // remember where it is in the gyro's world
          const cam = new THREE.Matrix4().makeRotationFromQuaternion(q);
          this.worldAnchor = cam.multiply(new THREE.Matrix4().fromArray(this.pose));
        }
      }
    }
    const fresh = this.pose && now - this.seenAt < LOST_MS;
    if (fresh) {
      this.camera.quaternion.identity();
      this.anchor.matrix.fromArray(this.pose);
      this.status(`Marker found · real size${this.zoom !== 1 ? ` (zoom ${this.zoom.toFixed(1)}x)` : ""}`, "found");
    } else if (q) {
      if (!this.worldAnchor) this.worldAnchor = this.previewInWorld(q);
      this.camera.quaternion.copy(q);
      this.anchor.matrix.copy(this.worldAnchor);
      this.status(this.cameraNote() + (this.pose ? "Marker out of view · the gyro holds the robot" :
        "Point at the marker to place the robot at real size"), "search");
    } else {
      this.camera.quaternion.identity();
      this.anchor.matrix.fromArray(this.pose || this.previewInCamera());
      this.status(this.cameraNote() + (this.pose ? "Marker out of view" :
        "Point at the marker to place the robot at real size"), "search");
    }
    this.anchor.matrixWorldNeedsUpdate = true;
    this.animate(now);
    this.renderer.render(this.scene, this.camera);
  }

  // no marker: the robot ~35 cm ahead, a little low, on a table seen at an angle
  previewDistance() { return Math.max(300, this.radius * 3.2); }
  previewInCamera() {
    const m = new THREE.Matrix4().makeTranslation(0, -this.radius * 0.4, -this.previewDistance());
    m.multiply(new THREE.Matrix4().makeRotationX(-Math.PI * 0.32));             // table tilted toward the camera
    m.multiply(new THREE.Matrix4().makeRotationZ(-Math.PI / 6));
    return m.toArray();
  }
  previewInWorld(q) {
    // ahead of where the phone points (level), a bit below eye line, lying flat (z up -> world y)
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
    fwd.normalize().multiplyScalar(this.previewDistance());
    const yaw = Math.atan2(-fwd.x, -fwd.z);
    return new THREE.Matrix4().makeTranslation(fwd.x, -this.previewDistance() * 0.45, fwd.z)
      .multiply(new THREE.Matrix4().makeRotationY(yaw))
      .multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2));
  }

  // the servo arm waves like the plan's sketch
  animate(now) {
    for (const mesh of this.meshes) {
      const w = mesh.userData.item.wave;
      if (!w) continue;
      const deg = w.degrees * Math.sin(2 * Math.PI * now / 1000 / w.periodS);
      const [px, py, pz] = w.pivot;
      mesh.matrix.fromArray(chain(Tm(px, py, pz), Rz(deg), Tm(-px, -py, -pz), mesh.userData.item.matrix));
    }
  }

  // ── touch: drag = turn, pinch = zoom, tap = what's this, double tap = reset ─
  bindTouch() {
    const c = this.ui;
    let pts = new Map(), start = null, lastTap = 0;
    c.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button, a, .arlegend")) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      c.setPointerCapture?.(e.pointerId);
      start = { pts: new Map(pts), turn: this.turn, zoom: this.zoom, t: performance.now(), moved: false };
    });
    c.addEventListener("pointermove", (e) => {
      if (!pts.has(e.pointerId) || !start) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const a = [...pts.values()], b = [...start.pts.values()];
      if (a.length >= 2 && b.length >= 2) {
        const d = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
        this.zoom = Math.min(4, Math.max(0.25, start.zoom * d(a[0], a[1]) / Math.max(1, d(b[0], b[1]))));
        start.moved = true;
      } else if (a.length === 1 && b.length === 1) {
        const dx = a[0].x - b[0].x;
        if (Math.abs(dx) > 6) start.moved = true;
        this.turn = start.turn + dx * 0.012;
      }
      this.dragging = start.moved;
      if (this.model) this.applyModel();
    });
    const up = (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (start && !start.moved && pts.size === 0 && performance.now() - start.t < 350) {
        const now = performance.now();
        if (now - lastTap < 320) this.resetView(); else this.tap(e.clientX, e.clientY);
        lastTap = now;
      }
      if (pts.size === 0) { start = null; this.dragging = false; }
    };
    c.addEventListener("pointerup", up);
    c.addEventListener("pointercancel", up);
  }

  tap(x, y) {
    if (!this.renderer) return;
    const r = this.canvas.getBoundingClientRect();
    // the canvas is object-fit: cover inside its box: map the tap into its drawing
    const k = Math.max(r.width / this.vw, r.height / this.vh);
    const dw = this.vw * k, dh = this.vh * k;
    const nx = ((x - r.left - (r.width - dw) / 2) / dw) * 2 - 1;
    const ny = -(((y - r.top - (r.height - dh) / 2) / dh) * 2 - 1);
    const ray = new THREE.Raycaster();
    this.scene.updateMatrixWorld(true);
    ray.setFromCamera(new THREE.Vector2(nx, ny), this.camera);
    // a model is a group of meshes: climb from the mesh hit to the piece it belongs to
    const hit = ray.intersectObjects(this.meshes, true).find((h) => h.object.isMesh && h.object.visible);
    let o = hit ? hit.object : null;
    while (o && !o.userData.item) o = o.parent;
    this.select(o);
  }

  // highlight a piece (every lit material in it), remembering each one's own emissive
  highlight(obj, on) {
    obj.traverse((o) => {
      for (const m of o.material ? [].concat(o.material) : []) {
        if (!m.emissive) continue;
        if (on) { m.userData.emissive0 ??= m.emissive.getHex(); m.emissive.setHex(0x553300); }
        else if (m.userData.emissive0 != null) m.emissive.setHex(m.userData.emissive0);
      }
    });
  }

  select(mesh) {
    if (this.selected) this.highlight(this.selected, false);
    this.selected = mesh;
    if (!mesh) { this.labelEl.hidden = true; return; }
    this.highlight(mesh, true);
    const it = mesh.userData.item;
    let text = it.keepout ? `${itemLabel(it)}: the space the ${it.label.startsWith("pan") ? "head" : "arm"} sweeps; keep it clear` : `${itemLabel(it)}: ${planned(it) ? "a printed part that comes with the 3D engine" : it.printed ? "you print this" : "you buy this"}`;
    if (it.printed) {
      const s = (this.plan.stl || []).find((p) => p && p.name === it.name);
      try { text += ` · ${describe(it.name, s && s.params)}`; } catch { /* label only */ }
    } else {
      text += ` · ${it.size.map((v) => Math.round(v)).join(" x ")} mm`;
    }
    if ((misfit(it) || it.offRobot) && it.why) text += ` · ${it.why}`;
    this.labelEl.textContent = text;
    this.labelEl.hidden = false;
  }

  close() {
    if (!this.open_) return;
    this.open_ = false;
    if (this.full) { const f = this.full; this.full = null; f.exit("close"); }   // its onExit calls close() again: a no-op now
    this.wakeLock.stop();
    cancelAnimationFrame(this.raf);
    if (this.onOrient) window.removeEventListener("deviceorientation", this.onOrient);
    if (this.onResize) window.removeEventListener("resize", this.onResize);
    if (this.scene) disposeTree(this.scene);
    if (this.renderer) { this.renderer.dispose(); this.renderer.forceContextLoss?.(); }
    this.canvas?.remove(); this.ui?.remove();
    this.wrap.classList.remove("ar");
    this.renderer = null; this.scene = null; this.meshes = [];
    this.onOrient = this.onResize = null;
    this.pose = null; this.worldAnchor = null; this.selected = null;
    for (const e of this.unhid || []) e.hidden = true;     // as it was: the camera panel stays hidden if it was
    this.unhid = [];
    if (this.camera_ === "started") this.releaseCamera();  // we turned the camera on just for AR
    try { this.onClose(); } catch (e) { this.log(`ar onClose: ${e.message}`); }
  }
}

export function canShow(plan) {
  return assemble(plan).length > 0;
}

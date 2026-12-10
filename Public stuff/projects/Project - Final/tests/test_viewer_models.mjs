// Tests for how the viewers (ar.js, preview.js, thumbs.js) draw assembly.js pieces,
// Stage 1 (agent 1F): jim's board, the motor driver and the power bank are procedural
// models (models/index.js); parts with no room on the robot are drawn apart.
//   node tests/test_viewer_models.mjs
// Node has no WebGL and three.js comes from a CDN, so ar.js itemObject runs on a fake
// THREE that counts triangles and draw calls the way three.js would draw them.
// 1. kind "model": the model's own frame is placed by the piece's matrix; lod is passed
//    through; jim's 4 holes land on the tray's 4 standoff tops (the frames agree)
// 2. budgets for whole robots (14 x 10 car, servo arm, IMU, LEGO car), <= 60 draw calls:
//    everything (low, AR / thumbnails) <= 30k triangles, (high, preview) <= 60k. The
//    printed parts are stl.js slab meshes with no level of detail (the 14 x 10 plate alone
//    is 13.8k, the tray 5.5k), so the models and boxes the viewers add have their own
//    budget: <= 5k triangles low, <= 10k high.
// 3. fit: false pieces: see-through, dashed outline, "no room on the robot" in the legend,
//    not counted as mounted
// 4. jim's LED matrix: ledContent (never the 6-number LED box), ARView.setJimMatrix
// 5. disposal frees every geometry and material (models included)
// 6. thumbs.js: one WebGL context for pictures of whole robots with models
// 7. composed plans (G5): planned printed parts ghosted with a dashed outline and labeled
//    "planned"; parts beside the robot say so; v1 labels unchanged
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..", "remote", "site");
const imp = (f) => import(pathToFileURL(join(SITE, f)).href);
const AR = await imp("ar.js");
const A = await imp("assembly.js");
const TH = await imp("thumbs.js");
const { C } = await imp("parts.js");
const { TRAY } = await imp("stl.js");
const { TRAY_TOP } = await imp("layout.js");

let passed = 0, failed = 0;
async function ok(name, f) {
  try { await f(); passed++; } catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 6).join("\n     ")}`); }
}
const near = (a, b, tol = 0.05) => Math.abs(a - b) <= tol;

// ── a fake three.js that counts ──────────────────────────────────────────────
function fakeThree() {
  const made = { geos: 0, geosFreed: 0, mats: 0, matsFreed: 0 };
  class Obj {
    constructor() { this.children = []; this.parent = null; this.name = ""; this.userData = {}; this.visible = true;
      const self = this; this.position = { x: 0, y: 0, z: 0, set(x, y, z) { Object.assign(this, { x, y, z }); return self; } };
      this.matrix = { elements: null, fromArray(a) { this.elements = [...a]; return this; } }; this.matrixAutoUpdate = true; }
    add(o) { o.parent = this; this.children.push(o); return this; }
    traverse(f) { f(this); for (const c of this.children) c.traverse(f); }
    getObjectByName(n) { let r; this.traverse((o) => { if (!r && o.name === n) r = o; }); return r; }
  }
  class Attr { constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.count = array.length / itemSize; } }
  class Geo { constructor(tris = 0) { made.geos++; this.attributes = {}; this.index = null; this.tris = tris; }
    setAttribute(k, a) { this.attributes[k] = a; } setIndex(a) { this.index = a; } computeVertexNormals() {} rotateX() { return this; }
    translate() { return this; } dispose() { made.geosFreed++; }
    triangles() { return this.index ? this.index.count / 3 : this.attributes.position ? this.attributes.position.count / 3 : this.tris; } }
  class Mat { constructor(o = {}) { made.mats++; Object.assign(this, { opacity: 1, transparent: false, userData: {} }, o);
      const hex = { v: Number(o.emissive) || 0 }; if (this.constructor.lit) this.emissive = { setHex(h) { hex.v = h; }, getHex() { return hex.v; } }; }
    dispose() { made.matsFreed++; } }
  class Std extends Mat { static lit = true; }
  class Mesh extends Obj { constructor(g, m) { super(); this.geometry = g; this.material = m; this.isMesh = true; } }
  class InstancedMesh extends Mesh { constructor(g, m, n) { super(g, m); this.count = n; this.isInstancedMesh = true;
      this.instanceMatrix = new Attr(new Float32Array(16 * n), 16); this.instanceColor = null; } computeBoundingSphere() {} dispose() {} }
  class LineSegments extends Obj { constructor(g, m) { super(); this.geometry = g; this.material = m; this.isLine = true; } computeLineDistances() { this.dashed = true; return this; } }
  const T = { Object3D: Obj, Group: Obj, Scene: Obj, Mesh, InstancedMesh, LineSegments, BufferGeometry: Geo,
    BufferAttribute: Attr, InstancedBufferAttribute: Attr,
    BoxGeometry: class extends Geo { constructor(x, y, z) { super(12); this.size = [x, y, z]; } },
    CylinderGeometry: class extends Geo { constructor(a, b, h, seg = 32) { super(4 * seg); } },
    EdgesGeometry: class extends Geo {},
    MeshStandardMaterial: Std, MeshBasicMaterial: Mat, LineBasicMaterial: Mat, LineDashedMaterial: Mat };
  return { T, made };
}
// what the GPU would draw for an object tree
function cost(root) {
  let tris = 0, calls = 0;
  const walk = (o) => {
    if (!o.visible) return;
    if (o.isMesh) { tris += o.geometry.triangles() * (o.isInstancedMesh ? o.count : 1); calls++; }
    else if (o.isLine) calls++;
    for (const c of o.children) walk(c);
  };
  walk(root);
  return { tris, calls };
}

// ── plans like build_plans.py makes them (Stage 1 decisions: 14 x 10 car, power bank) ──
const bank = { from: "power bank USB-C (5 V, 3 A)", to: "UNO Q USB-C", note: "jim's own power" };
const PLANS = {
  car: { goal: "a robot car", board: "unoq", have: ["4 x AA battery holder", "2 TT motors"], need: [],
    wiring: [{ from: "Maker Drive IN1", to: "UNO Q D7" }, bank],
    stl: [{ name: "chassis_plate", params: { nx: 14, ny: 10 } }, { name: "tt_motor_mount", params: {} },
          { name: "unoq_tray", params: { fastener: "tap" } }, { name: "deck_post", params: { pitches: 4 } }] },
  carL298: { goal: "a robot car", board: "unoq", have: ["4 x AA battery holder", "2 TT motors", "L298N"], need: [],
    wiring: [{ from: "L298N IN1", to: "UNO Q D7" }, bank],
    stl: [{ name: "chassis_plate", params: { nx: 14, ny: 10 } }, { name: "tt_motor_mount", params: {} },
          { name: "unoq_tray", params: {} }, { name: "deck_post", params: { pitches: 4 } }] },
  arm: { goal: "a robot arm that waves", board: "unoq", have: [], need: [], wiring: [bank],
    stl: [{ name: "chassis_plate", params: { nx: 14, ny: 8 } }, { name: "sg90_mount", params: { servo: "sg90" } },
          { name: "lego_servo_horn_adapter", params: { arm_pitches: 5 } }, { name: "unoq_tray", params: {} }] },
  imu: { goal: "read the yaw", board: "unoq", have: ["MPU-6050"], need: [], wiring: [bank],
    stl: [{ name: "chassis_plate", params: { nx: 14, ny: 8 } }, { name: "unoq_tray", params: {} }] },
  lego: { goal: "a LEGO car", board: "unoq", have: ["LEGO Double Motor"], need: [], wiring: [{ from: "LEGO Double Motor", to: "jim (Bluetooth)" }, bank],
    stl: [{ name: "chassis_plate", params: { nx: 14, ny: 10 } }, { name: "unoq_tray", params: {} }, { name: "deck_post", params: { pitches: 4 } }] },
  tooSmall: { goal: "a robot car", board: "unoq", have: ["4 x AA battery holder", "2 TT motors"], need: [], wiring: [bank],
    stl: [{ name: "chassis_plate", params: { nx: 10, ny: 6 } }, { name: "tt_motor_mount", params: {} },
          { name: "unoq_tray", params: {} }, { name: "deck_post", params: { pitches: 4 } }] },
};
const build = (T, items, lod) => {
  const scene = new T.Scene();
  for (const it of items) scene.add(AR.itemObject(T, it, { lod, edges: lod === "low" ? true : false }));
  return scene;
};

// ── 1. frames ──────────────────────────────────────────────────────────────
await ok("kind model: built by models/index.js in its own frame, placed by the piece's matrix, lod passed through", () => {
  const { T } = fakeThree();
  const items = A.assemble(PLANS.car);
  const models = items.filter((it) => it.kind === "model");
  assert.deepEqual(models.map((m) => m.model).sort(), ["driver", "power_bank", "unoq"]);
  for (const lod of ["high", "low"]) for (const it of models) {
    const o = AR.itemObject(T, it, { lod });
    assert.equal(o.matrixAutoUpdate, false);
    assert.deepEqual(o.matrix.elements, it.matrix, `${it.label}: the matrix is the piece's own`);
    assert.equal(o.userData.item, it);
    if (it.model === "unoq") {
      assert.equal(o.name, "unoq", "the real board model, not a stand-in box");
      assert.equal(o.userData.lod, lod);
      assert.deepEqual(o.userData.box, it.box, "the model's own-frame box is the piece's box");
      assert.ok(o.getObjectByName("led_matrix").isInstancedMesh);
    } else {
      assert.deepEqual(o.userData.box, [0, 0, 0, ...C[it.componentId].envelope], `${it.label}: envelope box from its corner`);
    }
  }
});

await ok("jim's 4 mounting holes sit on the tray's 4 standoff tops (car, arm, IMU, LEGO car)", () => {
  for (const k of ["car", "carL298", "arm", "imu", "lego"]) {
    const items = A.assemble(PLANS[k]);
    const jim = items.filter((it) => it.componentId === "unoq");
    assert.equal(jim.length, 1, `${k}: one jim`);
    const tray = items.find((it) => it.name === "unoq_tray");
    const holes = C.unoq.holes.map(([x, y]) => A.apply(jim[0].matrix, [x, y, 0]));
    const tops = TRAY.standoffs.map(([x, y]) => A.apply(tray.matrix, [x, y, TRAY_TOP]));
    for (const h of holes) {
      const d = Math.min(...tops.map((t) => Math.hypot(t[0] - h[0], t[1] - h[1], t[2] - h[2])));
      assert.ok(d < 0.05, `${k}: hole at ${h.map((v) => v.toFixed(2))} is ${d.toFixed(3)} mm from a standoff top`);
    }
    assert.ok(jim[0].fit !== false, `${k}: jim is mounted`);
  }
});

// ── 2. budgets ───────────────────────────────────────────────────────────────
const BUDGET = { low: { tris: 30000, calls: 60, added: 5000 }, high: { tris: 60000, calls: 60, added: 10000 } };
const measured = {};
for (const [k, plan] of Object.entries(PLANS)) {
  await ok(`budget: ${k} stays under ${BUDGET.low.tris} triangles (AR / thumbnails) and ${BUDGET.high.tris} (preview), ${BUDGET.low.calls} draw calls`, () => {
    const items = A.assemble(plan);
    assert.ok(items.length > 0);
    for (const lod of ["low", "high"]) {
      const { T } = fakeThree();
      const c = cost(build(T, items, lod));
      c.added = cost(build(T, items.filter((it) => !it.printed), lod)).tris;
      (measured[k] ||= {})[lod] = c;
      assert.ok(c.tris <= BUDGET[lod].tris, `${lod}: ${c.tris} triangles`);
      assert.ok(c.added <= BUDGET[lod].added, `${lod}: ${c.added} triangles of models and boxes`);
      assert.ok(c.calls <= BUDGET[lod].calls, `${lod}: ${c.calls} draw calls`);
    }
  });
}

// ── 3. no room on the robot ───────────────────────────────────────────────────
await ok("fit: false: see-through with a dashed red outline; legend says 'no room on the robot'; not mounted", () => {
  const { T } = fakeThree();
  const items = A.assemble(PLANS.tooSmall);
  const off = items.filter((it) => it.fit === false);
  assert.ok(off.length >= 1, "a 10 x 6 car has no room for jim's deck");
  for (const it of off) {
    const o = AR.itemObject(T, it, { lod: "low" });
    const line = o.children.find((c) => c.userData.outline);
    assert.ok(line && line.dashed, `${it.label}: dashed outline`);
    let lit = 0;
    o.traverse((x) => { if (x.isMesh && x.material.opacity < 1 && x.material.transparent) lit++; });
    assert.ok(lit >= 1, `${it.label}: see-through`);
    assert.match(AR.itemLabel(it), /no room on the robot/);
  }
  const mounted = AR.mountedItems(items);
  assert.equal(mounted.length, items.length - off.length);
  assert.ok(!mounted.some((it) => it.fit === false));
  const leg = AR.legendItems(items);
  const bad = leg.filter((e) => e.misfit);
  assert.ok(bad.length >= 1 && bad.every((e) => /no room on the robot/.test(e.label)));
  assert.ok(leg.findIndex((e) => e.misfit) > leg.findIndex((e) => !e.misfit), "misfits listed last");
  assert.equal(new Set(leg.map((e) => e.label)).size, leg.length, "no label twice");
  // a mounted piece is drawn solid, without an outline
  const ok1 = AR.itemObject(T, items.find((it) => it.fit !== false && it.kind === "box"), {});
  assert.equal(ok1.material.opacity, 1); assert.ok(!ok1.children.some((c) => c.userData.outline));
});
await ok("legend: jim reads 'jim (Arduino UNO Q)'; bought parts are opaque", () => {
  const items = A.assemble(PLANS.car);
  const leg = AR.legendItems(items);
  assert.ok(leg.some((e) => e.label === "jim (Arduino UNO Q)" && !e.printed));
  const { T } = fakeThree();
  for (const it of items.filter((x) => !x.printed && x.kind !== "model")) assert.equal(AR.itemObject(T, it, {}).material.opacity, 1, it.label);
});

// ── 4. jim's LED matrix ─────────────────────────────────────────────────────
await ok("ledContent: the page's frame first, never the 6-number LED box, else 'hi'", () => {
  const jim = A.assemble(PLANS.car).find((it) => it.componentId === "unoq");
  assert.equal(jim.led.length, 6, "assembly.js gives the LED box");
  assert.equal(AR.ledContent(jim), "hi");
  assert.equal(AR.ledContent(jim, "heart"), "heart");
  assert.equal(AR.ledContent({ led: "go" }), "go");
  const rows = Array.from({ length: 8 }, () => new Array(13).fill(1));
  assert.equal(AR.ledContent({ led: rows }), rows);
});
await ok("ARView.setJimMatrix lights jim's LEDs now and is kept for the next open", () => {
  const { T } = fakeThree();
  const jim = A.assemble(PLANS.car).find((it) => it.componentId === "unoq");
  const o = AR.itemObject(T, jim, { lod: "low" });
  const leds = o.getObjectByName("led_matrix");
  const lit = () => leds.userData.frame.filter((v) => v > 0).length;
  const hi = lit();
  assert.ok(hi >= 10, "'hi' by default");
  const view = { meshes: [o, AR.itemObject(T, A.assemble(PLANS.car)[0], {})], log: () => {} };
  AR.ARView.prototype.setJimMatrix.call(view, new Array(104).fill(true));
  assert.equal(lit(), 104); assert.equal(view.jimFrame.length, 104);
  AR.ARView.prototype.setJimMatrix.call(view, null);
  assert.equal(lit(), hi, "null: back to 'hi'");
  const o2 = AR.itemObject(T, jim, { lod: "low", ledFrame: "heart" });
  assert.ok(o2.getObjectByName("led_matrix").userData.frame.some((v) => v > 0));
});

// ── 5. disposal ──────────────────────────────────────────────────────────────
await ok("disposeTree frees every geometry and material, models included", () => {
  const { T, made } = fakeThree();
  const scene = build(T, A.assemble(PLANS.car), "high");
  const g = made.geos, m = made.mats;
  AR.disposeTree(scene);
  // the outline's temporary box is freed when made; shared geometries count once
  const geos = new Set(), mats = new Set();
  scene.traverse((o) => { if (o.geometry) geos.add(o.geometry); if (o.material) mats.add(o.material); });
  assert.ok(made.geosFreed >= geos.size && made.matsFreed >= mats.size, `${made.geosFreed}/${g} geometries, ${made.matsFreed}/${m} materials`);
});
await ok("a model that can't be built falls back to a box of its own-frame box (and says why)", () => {
  const { T } = fakeThree();
  const jim = A.assemble(PLANS.car).find((it) => it.componentId === "unoq");
  const logs = [];
  const o = AR.itemObject(T, jim, { build: () => { throw new Error("boom"); }, log: (s) => logs.push(s) });
  assert.ok(o.isMesh); assert.deepEqual(o.geometry.size, [jim.box[3] - jim.box[0], jim.box[4] - jim.box[1], jim.box[5] - jim.box[2]]);
  assert.match(logs[0], /boom/);
});

// ── 6. thumbnails ────────────────────────────────────────────────────────────
await ok("thumbs.js: step pictures of whole robots with models, one WebGL context, everything disposed", async () => {
  const { T, made } = fakeThree();
  let contexts = 0, renders = 0, last = null;
  T.WebGLRenderer = class { constructor() { contexts++; } setPixelRatio() {} setClearColor() {} setSize() {} render(scene) { renders++; last = cost(scene); } };
  T.HemisphereLight = class extends T.Object3D {}; T.DirectionalLight = class extends T.Object3D {};
  T.PerspectiveCamera = class extends T.Object3D { constructor() { super(); this.up = { set() {} }; this.position = { set() {} }; } lookAt() {} updateProjectionMatrix() {} };
  const urls = { n: 0, createObjectURL() { return `blob:${++this.n}`; }, revokeObjectURL() {} };
  const t = TH.createThumbs({ loadThree: async () => T, shellsGeometry: AR.shellsGeometry, buildPart: () => ({ shells: [] }), extent: A.extent,
    stepLook: (it, added) => (added ? { color: 0xff8a1f, emissive: 0x4a2200, opacity: 1 } : { color: it.color, emissive: 0, opacity: 0.9 }),
    urls, makeCanvas: () => ({ toBlob(cb) { cb({}); }, addEventListener() {} }) });
  for (const k of ["car", "arm", "imu", "tooSmall"]) {
    const items = A.assemble(PLANS[k]);
    const all = items.map((_, i) => i);
    const url = await t.step(k, { n: 1, show: all, added: [items.findIndex((it) => it.componentId === "unoq")] }, items);
    assert.match(url, /^blob:/, k);
    assert.ok(last.tris <= BUDGET.low.tris && last.calls <= BUDGET.low.calls, `${k}: ${JSON.stringify(last)}`);
  }
  assert.equal(contexts, 1, "never more than one WebGL context");
  assert.equal(renders, 4);
  assert.ok(made.geosFreed > 0 && made.matsFreed > 0);
});

// ── 7. composed plans (plan v2, G5): planned parts ghosted and labeled, off-robot parts said ──
const DEMO = await imp("demo.js");
const PV = await imp("preview.js");
await ok("composed demos: planned printed parts are see-through with a dashed outline and say \"planned\"; budgets hold", () => {
  for (const k of ["line", "turret", "arm2", "water"]) {
    const items = A.assemble(DEMO.demoPlan(k));
    assert.ok(items.length >= 5, `${k}: ${items.length} pieces`);
    assert.equal(items.filter((it) => it.componentId === "unoq").length, 1, `${k}: jim once`);
    const { T } = fakeThree();
    for (const it of items) {
      const o = AR.itemObject(T, it, { lod: "low" });
      if (AR.planned(it)) {
        assert.ok(o.material.transparent && o.material.opacity <= 0.4 && o.material.depthWrite === false, `${k} ${it.label}: ghosted`);
        assert.ok(o.children.some((c) => c.isLine && c.dashed), `${k} ${it.label}: dashed outline`);
        assert.match(AR.itemLabel(it), /\(planned\)$/);
        assert.ok(!/coming with the 3D engine/.test(AR.itemLabel(it)), "one word, not two notes");
      }
      if (it.offRobot) assert.match(AR.itemLabel(it), /beside the robot/);
    }
    const scene = build(T, items, "low");
    const c = cost(scene);
    assert.ok(c.tris <= 60000 && c.calls <= 90, `${k}: ${JSON.stringify(c)}`);
    const leg = AR.legendItems(items);
    if (items.some(AR.planned)) assert.ok(leg.some((e) => e.planned && /planned/.test(e.label)), `${k}: the legend lists the planned parts`);
  }
  const arm = A.assemble(DEMO.demoPlan("arm2"));
  assert.ok(arm.some((it) => AR.planned(it) && /arm link/.test(it.label)), "the arm's links are planned placeholders");
  assert.match(PV.stepCaption("Step 3", arm), /see-through parts are planned/);
  assert.equal(PV.stepCaption("Step 3", A.assemble(PLANS.car)), "Step 3", "a v1 car's caption is unchanged");
});
await ok("AR: an arm's swing keep-out (layoutModules().keepouts) is a faint dashed box around the upright arm; v1 plans get none", () => {
  const p = DEMO.demoPlan("arm2");
  const items = AR.arItems(p);
  const ko = items.filter((it) => it.keepout);
  assert.equal(ko.length, 1, "one swing for one arm");
  assert.match(AR.itemLabel(ko[0]), /arm swing \(keep clear\)/);
  const { T } = fakeThree();
  const o = AR.itemObject(T, ko[0], { lod: "low" });
  assert.ok(o.material.opacity <= 0.1 && o.material.depthWrite === false && o.children.some((c) => c.isLine && c.dashed));
  assert.equal(AR.mountedItems(items).length, items.length - 1, "a keep-out isn't a mounted part");
  const box = (it) => { const pts = A.corners(it); return [0, 1, 2].map((k) => [Math.min(...pts.map((q) => q[k])), Math.max(...pts.map((q) => q[k]))]); };
  const K = box(ko[0]);
  const arm = p.modules.find((m) => m.type === "arm_ndof").id;
  const above = items.filter((it) => it.module === arm && !it.keepout).filter((it) => box(it)[2][0] >= K[2][0] - 1e-6);
  assert.ok(above.length >= 2, "the arm's upper joints and links");
  for (const it of above) for (const k of [0, 1, 2]) assert.ok(box(it)[k][0] >= K[k][0] - 0.5 && box(it)[k][1] <= K[k][1] + 0.5, `${it.label} inside the swing (axis ${k})`);
  for (const k of Object.keys(PLANS)) assert.equal(AR.arItems(PLANS[k]).length, A.assemble(PLANS[k]).length, `${k}: no keep-outs`);
});
await ok("v1 pieces: labels and the legend are unchanged by the plan v2 labels", () => {
  for (const k of Object.keys(PLANS)) for (const it of A.assemble(PLANS[k])) {
    assert.ok(!AR.planned(it) && !it.offRobot, `${k} ${it.label}`);
    assert.ok(!/planned|beside the robot \(/.test(AR.itemLabel(it)));
  }
});

console.log(`budgets measured (triangles / draw calls): ${Object.entries(measured).map(([k, v]) =>
  v.low && v.high ? `${k} low ${v.low.tris} (models ${v.low.added})/${v.low.calls} high ${v.high.tris} (models ${v.high.added})/${v.high.calls}` : k).join("; ")}`);
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

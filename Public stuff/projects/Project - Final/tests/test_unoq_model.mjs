// Tests for remote/site/models/unoq.js (the procedural UNO Q) and models/index.js.
//   node tests/test_unoq_model.mjs
// Node has no WebGL and three.js comes from a CDN, so buildUnoq runs on a small fake
// THREE (the same idea as test_phone_page.mjs). The pure functions are tested directly.
// 1. unoqParts: every named part, numbers traced to components.json, inside the envelope
// 2. PCB footprint 68.58 x 53.34 from the triangles; holes at C.unoq.holes (± 0.02)
// 3. LED matrix: 104 cells inside x 31..58.3, y 4.6..21; ledMask("hi") >= 10 lit
// 4. LED font and icons equal unoq_app/python/matrix.py
// 5. budgets: high <= 3000 triangles, low <= 1500; <= 12 draw calls; watertight-ish normals
// 6. buildUnoq on a fake THREE: named children, one InstancedMesh with 104, setMatrix
// 7. no components.json number is hard-coded in unoq.js; moving a hole moves the model
// 8. models/index.js registry
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "remote", "site");
const DATA = JSON.parse(readFileSync(join(SITE, "data", "components.json"), "utf8"));
const U = DATA.components.unoq;
const M = await import(pathToFileURL(join(SITE, "models", "unoq.js")).href);
const IDX = await import(pathToFileURL(join(SITE, "models", "index.js")).href);
const { C } = await import(pathToFileURL(join(SITE, "parts.js")).href);

let passed = 0, failed = 0;
function ok(name, f) {
  try { f(); passed++; } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message.split("\n").slice(0, 6).join("\n     ")}`); }
}
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;
const get = (obj, path) => path.split(".").reduce((o, k) => o[k], obj);
const NAMES = ["pcb", "holes", "usb_c", "jdigital", "janalog", "jctl", "jspi", "qwiic", "power_button", "wifi", "led_matrix", "underside"];
const t = U.envelope[2];
const LOCAL = [0, 0, -U.below, U.envelope[0], U.envelope[1], t + U.above];

function bounds(pos) {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { b[k] = Math.min(b[k], pos[i + k]); b[k + 3] = Math.max(b[k + 3], pos[i + k]); }
  return b;
}
const inBox = (b, o, tol = 1e-6) => [0, 1, 2].every((k) => b[k] >= o[k] - tol && b[k + 3] <= o[k + 3] + tol);

// ── 1. parts ────────────────────────────────────────────────────────────────
for (const lod of ["high", "low"]) {
  const parts = M.unoqParts(C, { lod });
  ok(`${lod}: unoqParts names`, () => assert.deepEqual(parts.map((p) => p.name).sort(), [...NAMES].sort()));
  ok(`${lod}: every part has box, dims, at, src, material`, () => {
    for (const p of parts) {
      assert.equal(p.box.length, 6, p.name);
      assert.ok(p.box.every(Number.isFinite), p.name);
      assert.deepEqual(p.dims, [p.box[3] - p.box[0], p.box[4] - p.box[1], p.box[5] - p.box[2]]);
      assert.ok(get(U, p.src.split(".")[0]) !== undefined, `${p.name}.src ${p.src} names a components.unoq field`);
      assert.ok(typeof p.material === "string");
    }
  });
  ok(`${lod}: parts inside envelope + below/above (USB-C may overhang by its own connector box)`, () => {
    for (const p of parts) {
      const allowed = p.name === "usb_c" ? U.connectors.usb_c.box : LOCAL;
      assert.ok(inBox(p.box, LOCAL) || (p.name === "usb_c" && inBox(p.box, allowed)), `${p.name} ${p.box}`);
    }
  });
}
const P = Object.fromEntries(M.unoqParts(C).map((p) => [p.name, p]));
ok("boxes trace to components.json", () => {
  for (const n of ["usb_c", "qwiic"]) assert.deepEqual(P[n].box, get(U, P[n].src));
  for (const n of ["jdigital", "janalog"]) assert.deepEqual(P[n].box, U.connectors[n].box);
  for (const n of ["jctl", "jspi"]) assert.deepEqual(P[n].box, U.connectors[n].box);
  const f = (a) => [a[0], a[1], t, a[2], a[3], t + a[4]];
  assert.deepEqual(P.power_button.box, f(U.features.power_button));
  assert.deepEqual(P.wifi.box, f(U.features.wifi_module));
  assert.deepEqual(P.pcb.box, [0, 0, 0, ...U.envelope]);
  const bars = U.keepout.filter((k) => k.box[5] <= 0);
  assert.equal(bars.length, 2);
  assert.deepEqual(P.underside.bars.map((b) => b.box), bars.map((k) => k.box));
});
ok("header pins: names and xy from pin_xy, split at the UNO R3 gaps", () => {
  for (const n of ["jdigital", "janalog"]) {
    const con = U.connectors[n];
    assert.deepEqual(P[n].pins.map((p) => p.name), con.pins);
    P[n].pins.forEach((p, i) => { assert.ok(near(p.xyz[0], con.pin_xy[i][0]) && near(p.xyz[1], con.pin_xy[i][1])); assert.equal(p.xyz[2], con.box[5]); });
    for (const b of P[n].bodies) assert.ok(inBox(b, con.box), `${n} body inside its box`);
  }
  assert.equal(P.jdigital.bodies.length, 2);
  assert.equal(P.janalog.bodies.length, 2);
  assert.equal(P.jctl.pins.length, 10, "JCTL 5 x 2 on the board pitch");
});
ok("outline: rectangle with two 3.6 mm 45° chamfers on the x = 68.58 edge", () => {
  const o = P.pcb.outline, [ex, ey] = U.envelope;
  assert.equal(o.length, 6);
  for (const [cx, cy, s] of U.outline.chamfers) {
    const hits = o.filter(([x, y]) => near(Math.abs(x - cx) + Math.abs(y - cy), s, 1e-9));
    assert.equal(hits.length, 2, `two chamfer points near ${cx},${cy}`);
  }
  assert.ok(o.every(([x, y]) => x >= 0 && x <= ex && y >= 0 && y <= ey));
});

// ── 2. geometry ─────────────────────────────────────────────────────────────
const HIGH = M.unoqMeshData(C, { lod: "high" }), LOW = M.unoqMeshData(C, { lod: "low" });
for (const [lod, d] of [["high", HIGH], ["low", LOW]]) {
  ok(`${lod}: PCB footprint 68.58 x 53.34 x 1.0`, () => {
    const b = bounds(d.buffers.pcb.position);
    assert.deepEqual(b.map((v) => +v.toFixed(4)), [0, 0, 0, ...U.envelope]);
  });
  ok(`${lod}: whole model inside envelope + below/above + the USB-C box`, () => {
    const all = Object.values(d.buffers).map((b) => bounds(b.position)).concat([bounds(d.ghost.position)]);
    const lim = [U.connectors.usb_c.box[0], 0, -U.below, U.envelope[0], U.envelope[1], t + U.above];
    for (const b of all) assert.ok(inBox(b, lim, 0.02), String(b));
  });
  ok(`${lod}: holes at C.unoq.holes (± 0.02), barrel radius d/2`, () => {
    // the gold plated barrels: group gold vertices at z = 0..t lying on a hole circle
    const g = d.buffers.gold.position;
    for (const [hx, hy, hd] of U.holes) {
      let sx = 0, sy = 0, n = 0, rmin = Infinity;
      for (let i = 0; i < g.length; i += 3) {
        const r = Math.hypot(g[i] - hx, g[i + 1] - hy);
        if (r < hd / 2 + 0.01) { sx += g[i]; sy += g[i + 1]; n++; rmin = Math.min(rmin, r); }
      }
      assert.ok(n >= 8, `barrel vertices around ${hx},${hy}`);
      assert.ok(near(sx / n, hx, 0.02) && near(sy / n, hy, 0.02), `centre ${sx / n},${sy / n}`);
      assert.ok(near(rmin, hd / 2, 0.02));
    }
    // and no PCB triangle covers a hole centre
    const p = d.buffers.pcb.position, idx = d.buffers.pcb.index;
    for (const [hx, hy] of U.holes) for (let k = 0; k < idx.length; k += 3) {
      const [a, b, c] = [idx[k], idx[k + 1], idx[k + 2]].map((v) => [p[v * 3], p[v * 3 + 1]]);
      const s = (u, v) => (v[0] - u[0]) * (hy - u[1]) - (v[1] - u[1]) * (hx - u[0]);
      const s1 = s(a, b), s2 = s(b, c), s3 = s(c, a);
      assert.ok(!((s1 > 1e-9 && s2 > 1e-9 && s3 > 1e-9) || (s1 < -1e-9 && s2 < -1e-9 && s3 < -1e-9)), `PCB covers hole ${hx},${hy}`);
    }
  });
  ok(`${lod}: PCB top and bottom (green + gold pads) cover outline area - holes, no gaps or overlaps`, () => {
    let up = 0, down = 0;
    for (const buf of [d.buffers.pcb, d.buffers.gold]) {
      const p = buf.position, idx = buf.index, nz = buf.normal;
      for (let k = 0; k < idx.length; k += 3) {
        const [a, b, c] = [idx[k], idx[k + 1], idx[k + 2]];
        const z = p[a * 3 + 2];
        const ar = ((p[b * 3] - p[a * 3]) * (p[c * 3 + 1] - p[a * 3 + 1]) - (p[c * 3] - p[a * 3]) * (p[b * 3 + 1] - p[a * 3 + 1])) / 2;
        if (nz[a * 3 + 2] > 0.5 && near(z, t, 1e-6)) { assert.ok(ar > 0, "top faces wind counter-clockwise"); up += ar; }
        if (nz[a * 3 + 2] < -0.5 && near(z, 0, 1e-6)) { assert.ok(ar < 0, "bottom faces wind clockwise"); down -= ar; }
      }
    }
    const o = P.pcb.outline, outline = o.reduce((s, a, k) => { const b = o[(k + 1) % o.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;
    const n = lod === "high" ? 16 : 8, polyHole = (r) => n / 2 * r * r * Math.sin(2 * Math.PI / n);
    const expect = outline - U.holes.reduce((s, [, , dd]) => s + polyHole(dd / 2), 0);
    assert.ok(near(up, expect, 0.01), `top ${up} vs ${expect}`);
    assert.ok(near(down, expect, 0.01), `bottom ${down} vs ${expect}`);
  });
  ok(`${lod}: every triangle's winding agrees with its normal`, () => {
    for (const b of [...Object.values(d.buffers), d.led, d.ghost]) {
      const p = b.position, n = b.normal, idx = b.index;
      for (let k = 0; k < idx.length; k += 3) {
        const [a, bb, c] = [idx[k], idx[k + 1], idx[k + 2]];
        const e1 = [0, 1, 2].map((j) => p[bb * 3 + j] - p[a * 3 + j]), e2 = [0, 1, 2].map((j) => p[c * 3 + j] - p[a * 3 + j]);
        const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
        assert.ok(cr[0] * n[a * 3] + cr[1] * n[a * 3 + 1] + cr[2] * n[a * 3 + 2] > 0, "front face outward");
      }
    }
  });
}

// ── 3. LEDs ─────────────────────────────────────────────────────────────────
ok("LED grid: 104 cells, inside x 31..58.3, y 4.6..21, one per (row, col)", () => {
  const m = U.features.led_matrix, cells = P.led_matrix.cells;
  assert.equal(cells.length, 104);
  assert.equal(m.cols * m.rows, 104);
  const x1 = m.x0 + m.cols * m.dx, y1 = m.y0 + m.rows * m.dy;
  assert.ok(near(x1, 58.3, 1e-9) && y1 <= 21 + 1e-9);
  for (const c of cells) assert.ok(c.x - c.w / 2 >= m.x0 && c.x + c.w / 2 <= x1 && c.y - c.d / 2 >= m.y0 && c.y + c.d / 2 <= y1);
  assert.equal(new Set(cells.map((c) => `${c.row},${c.col}`)).size, 104);
  assert.deepEqual(P.led_matrix.box, [m.x0, m.y0, t, x1, y1, t + m.h]);
});
ok('ledMask("hi") lights at least 10 cells; 8 x 13 booleans', () => {
  const k = M.ledMask("hi");
  assert.equal(k.length, 8); assert.ok(k.every((r) => r.length === 13 && r.every((v) => typeof v === "boolean")));
  assert.ok(k.flat().filter(Boolean).length >= 10);
  assert.ok(M.ledMask("heart").flat().filter(Boolean).length > 20);
  assert.ok(M.ledMask("HELLO WORLD").flat().filter(Boolean).length > 10, "long words show their first letters");
});
ok("normalizeFrame: 8 x 13 bool, 0..7, flat 104, text", () => {
  const b = M.normalizeFrame(M.ledMask("hi"));
  assert.equal(b.length, 104); assert.ok(b.every((v) => v === 0 || v === 1));
  const f = M.ledFrame("hi"); f[0][0] = 3;
  assert.ok(near(M.normalizeFrame(f)[0], 3 / 7));
  assert.deepEqual(M.normalizeFrame(new Array(104).fill(1)), new Array(104).fill(1));
  assert.deepEqual(M.normalizeFrame("hi"), b);
  assert.throws(() => M.normalizeFrame([1, 2, 3]));
});

// ── 4. matrix.py mirror ─────────────────────────────────────────────────────
ok("FONT and ICONS equal unoq_app/python/matrix.py", () => {
  const py = readFileSync(join(ROOT, "unoq_app", "python", "matrix.py"), "utf8");
  const hex = py.match(/_FONT_HEX = \(([\s\S]*?)\n\)/)[1].match(/"([^"]*)"/g).map((s) => s.slice(1, -1)).join("").trim().split(/\s+/);
  assert.equal(hex.length, 95);
  hex.forEach((g, i) => assert.deepEqual(M.FONT[String.fromCharCode(0x20 + i)], [0, 2, 4, 6, 8].map((j) => parseInt(g.slice(j, j + 2), 16)), `glyph ${i}`));
  const icons = {};
  for (const m of py.matchAll(/"(\w+)": \[([\s\S]*?)\]/g)) icons[m[1]] = [...m[2].matchAll(/"([.#]{13})"/g)].map((x) => x[1]);
  assert.deepEqual(Object.keys(icons).sort(), Object.keys(M.ICONS).sort());
  for (const k of Object.keys(icons)) assert.deepEqual(M.ICONS[k], icons[k], k);
  // matrix.py's own example: "Hi" is 9 columns wide, centred
  const hi = M.ledFrame("Hi");
  const used = [...Array(13).keys()].filter((c) => hi.some((r) => r[c]));
  assert.deepEqual([used[0], used[used.length - 1]], [2, 10]);
});
ok("ledFrame scrolls a long word like TextScene (blank at t = 0, letters later)", () => {
  assert.ok(M.ledFrame("HELLO WORLD", 0).flat().every((v) => v === 0));
  assert.ok(M.ledFrame("HELLO WORLD", 2).flat().some((v) => v === 7));
});

// ── 5. budgets ──────────────────────────────────────────────────────────────
ok("triangle budgets: high <= 3000 (Stage 4 budget), low <= 1500", () => {
  assert.ok(HIGH.triangles <= 3000, `high ${HIGH.triangles}`);
  assert.ok(LOW.triangles <= 1500, `low ${LOW.triangles}`);
  assert.ok(LOW.triangles < HIGH.triangles / 2);
});
ok("draw calls: high <= 12, low <= 8", () => {
  assert.ok(HIGH.drawCalls <= 12, `high ${HIGH.drawCalls}`);
  assert.ok(LOW.drawCalls <= 8, `low ${LOW.drawCalls}`);
});

// ── 6. buildUnoq on a fake THREE ────────────────────────────────────────────
class Obj { constructor() { this.children = []; this.name = ""; this.userData = {}; this.visible = true; }
  add(c) { this.children.push(c); c.parent = this; return this; }
  getObjectByName(n) { for (const c of this.children) { if (c.name === n) return c; const r = c.getObjectByName?.(n); if (r) return r; } return undefined; }
  traverse(f) { f(this); for (const c of this.children) c.traverse ? c.traverse(f) : f(c); } }
class Attr { constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.count = array.length / itemSize; this.needsUpdate = false; } }
class Geo { constructor() { this.attributes = {}; this.index = null; } setAttribute(k, a) { this.attributes[k] = a; } setIndex(a) { this.index = a; } }
class Mat { constructor(o) { Object.assign(this, o); } }
class Mesh extends Obj { constructor(g, m) { super(); this.geometry = g; this.material = m; this.isMesh = true; } }
class InstancedMesh extends Mesh { constructor(g, m, n) { super(g, m); this.count = n; this.instanceMatrix = new Attr(new Float32Array(16 * n), 16); this.instanceColor = null; this.isInstancedMesh = true; } }
class BoxGeometry extends Geo { constructor(x, y, z) { super(); this.params = [x, y, z]; } }
const FAKE = { Group: Obj, Object3D: Obj, Mesh, InstancedMesh, BufferGeometry: Geo, BoxGeometry, BufferAttribute: Attr, InstancedBufferAttribute: Attr,
  MeshStandardMaterial: Mat, MeshBasicMaterial: Mat };
// fake Mesh lacks position.set; buildBox needs it
Mesh.prototype.position = undefined;
Object.defineProperty(Mesh.prototype, "position", { get() { return this._p || (this._p = { set: (x, y, z) => { this._p.v = [x, y, z]; } }); } });

function drawStats(g) {
  let calls = 0, tris = 0;
  g.traverse((o) => { if (!o.isMesh || !o.visible) return; calls++; tris += o.geometry.index.count / 3 * (o.isInstancedMesh ? o.count : 1); });
  return { calls, tris };
}
for (const lod of ["high", "low"]) {
  const g = M.buildUnoq(FAKE, C, { lod, ledFrame: "hi" });
  ok(`${lod}: buildUnoq named children`, () => {
    assert.equal(g.name, "unoq");
    for (const n of NAMES) assert.ok(g.getObjectByName(n), n);
    assert.deepEqual(g.getObjectByName("usb_c").userData.box, U.connectors.usb_c.box);
    assert.equal(g.getObjectByName("jdigital").userData.pins.length, 18);
    assert.deepEqual(g.userData.box, LOCAL);
  });
  ok(`${lod}: one InstancedMesh with 104 LEDs at the cell centres`, () => {
    const inst = []; g.traverse((o) => { if (o.isInstancedMesh) inst.push(o); });
    assert.equal(inst.length, 1); assert.equal(inst[0].count, 104); assert.equal(inst[0].name, "led_matrix");
    const im = inst[0].instanceMatrix.array, c0 = P.led_matrix.cells[0];
    assert.ok(near(im[12], c0.x, 1e-4) && near(im[13], c0.y, 1e-4));
  });
  ok(`${lod}: fake-render counts match unoqMeshData`, () => {
    const s = drawStats(g), d = lod === "high" ? HIGH : LOW;
    assert.equal(s.calls, d.drawCalls); assert.equal(s.tris, d.triangles);
  });
  ok(`${lod}: setMatrix / showText / showIcon change instance colors`, () => {
    const leds = g.getObjectByName("led_matrix"), col = leds.instanceColor.array;
    const lit = () => [...Array(104).keys()].filter((k) => col[k * 3] > 0.5).length;
    assert.equal(lit(), M.ledMask("hi").flat().filter(Boolean).length);
    g.setMatrix(null); assert.equal(lit(), 0);
    g.showIcon("heart"); assert.equal(lit(), M.ledMask("heart").flat().filter(Boolean).length);
    g.showText("OK"); assert.ok(lit() > 10);
    M.setMatrix(g, new Array(104).fill(true)); assert.equal(lit(), 104);
    assert.ok(leds.instanceColor.needsUpdate);
  });
}
ok("ghost option hides the underside bars", () => {
  assert.equal(M.buildUnoq(FAKE, C, { ghost: false }).getObjectByName("underside").visible, false);
});

// ── 7. traceability ─────────────────────────────────────────────────────────
ok("no components.unoq number is written into unoq.js", () => {
  const src = readFileSync(join(SITE, "models", "unoq.js"), "utf8").replace(/\/\/.*$/gm, "");
  const nums = new Set();
  (function walk(v) { if (typeof v === "number") nums.add(v); else if (v && typeof v === "object") Object.values(v).forEach(walk); })(U);
  // measured values: >= 10 or with two or more decimals (small counts and style ratios
  // such as 0.5 or 1.5 collide by chance). 13 is the matrix.py frame width (COLS), checked below.
  const measured = (v) => (v >= 10 || !Number.isInteger(Math.round(v * 1000) / 100)) && v !== M.COLS;
  const found = [...src.matchAll(/(?<![\w.])\d+\.?\d*(?![\w.])/g)].map((m) => Number(m[0])).filter((v) => nums.has(v) && measured(v));
  assert.deepEqual([...new Set(found)], [], "literal copies of components.json numbers");
});
ok("frame format (matrix.py ROWS x COLS) matches components.json led_matrix", () => {
  assert.deepEqual([M.ROWS, M.COLS], [U.features.led_matrix.rows, U.features.led_matrix.cols]);
});
ok("changing components.json moves the model (hole, LED origin, PCB color)", () => {
  const u2 = structuredClone(U);
  u2.holes[0][0] += 1.5; u2.features.led_matrix.x0 += 2; u2.render.color = "#123456";
  const p2 = Object.fromEntries(M.unoqParts(u2).map((p) => [p.name, p]));
  assert.ok(near(p2.holes.list[0].x, U.holes[0][0] + 1.5));
  assert.ok(near(p2.led_matrix.cells[0].x, P.led_matrix.cells[0].x + 2));
  const g = M.buildUnoq(FAKE, { unoq: u2 });
  assert.equal(g.getObjectByName("pcb").material.color, "#123456");
});

// ── 8. registry ─────────────────────────────────────────────────────────────
ok("models/index.js: unoq -> buildUnoq, drivers and power bank -> buildBox", () => {
  // index.js imports "./unoq.js?v=..." (a separate module instance in node), so compare names
  assert.match(readFileSync(join(SITE, "models", "index.js"), "utf8"), /from "\.\/unoq\.js\?v=[\w.-]+"/);
  assert.equal(IDX.MODELS.unoq.name, "buildUnoq");
  assert.equal(IDX.modelFor(C, "unoq"), IDX.MODELS.unoq);
  assert.equal(IDX.modelFor(C, "maker_drive"), IDX.buildBox);
  assert.equal(IDX.modelFor(C, "power_bank_5v3a"), IDX.buildBox);
  assert.equal(IDX.modelFor(C, "nope"), null);
  const g = IDX.buildModel(FAKE, C, "unoq", { lod: "low" });
  assert.equal(g.userData.lod, "low");
  const b = IDX.buildModel(FAKE, C, "power_bank_5v3a");
  assert.deepEqual(b.userData.box, [0, 0, 0, ...C.power_bank_5v3a.envelope]);
});

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

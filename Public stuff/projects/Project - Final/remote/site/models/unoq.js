// Procedural model of jim's board, the Arduino UNO Q, built only from the numbers in
// data/components.json (components.unoq). No DOM, no imports: the caller passes THREE
// (ar.js loads three@0.170.0 from jsDelivr), so node tests run it with a fake THREE.
//
// Frame (as components.json documents it): mm, origin at the PCB bottom-left corner,
// USB-C on the x = 0 edge, z = 0 at the PCB bottom, PCB top at z = envelope[2].
//
//   unoqParts(C, {lod})            pure: the parts list [{name, shape, box, src, material, ...}]
//   unoqMeshData(C, {lod})         pure: merged triangle buffers per material + LED cells
//   buildUnoq(THREE, C, {lod, ledFrame, ghost}) -> THREE.Group (named children, see below)
//   ledMask(text)                  8 x 13 booleans (row 0 = top) for a word or an icon name
//   ledFrame(text, t)              8 x 13 brightness 0..7, the same frame matrix.py shows at t s
//   setMatrix(group, frame)        light the LEDs: 8 x 13 (bool or 0..7), 104 flat, or text
//
// Named children of the group: pcb (mesh), holes, usb_c, jdigital, janalog, jctl, jspi,
// qwiic, power_button, wifi (anchors: Object3D with userData.box / src / pins),
// led_matrix (one InstancedMesh, 104 LEDs), underside (ghost mesh of the two bottom bars).
// The other meshes are named "mat_<material>": every static part is merged into one
// mesh per material, so the whole board is at most 10 draw calls.
//
// [Verify] items inherited from components.json: LED matrix position, header pin order,
// underside bar height, USB-C overhang. The LED row/column orientation (row 0 at the
// JDIGITAL side, column 0 at the USB-C side) is a guess until checked on the board.

const LOD = {
  high: { holeSeg: 16, capSeg: 12, usbArc: 6, pads: true, padsBelow: true, silk: true, sockets: true, ledBox: true },
  low:  { holeSeg: 8,  capSeg: 6,  usbArc: 2, pads: true, padsBelow: false, silk: false, sockets: false, ledBox: false },
};

// Look only: colors and proportions of parts whose size components.json gives.
const STYLE = {
  colors: { silk: "#f4f4ee", gold: "#d9a441", black: "#17171a", socket: "#040405", metal: "#c9ccd2", white: "#f1f0ea", ghost: "#8a8f98" },
  padRatio: 1.32,          // gold pad outer radius / hole radius
  tileRatio: 1.5,          // square PCB tile around a hole / hole radius (triangulation only)
  silkInset: [0.55, 0.8],  // silkscreen edge line, distance in from the board edge
  socket: 0.4,             // socket square side / pitch
  malePin: 0.25,           // male pin side / pitch
  maleBase: 1.0,           // plastic base height of a male header / pitch
  ledW: 3 / 4, ledD: 1 / 2, // LED size / cell pitch
  button: { body: 0.55, cap: 0.5 },  // body height / h, cap diameter / min(w, d)
  usbMouth: 0.78,          // dark opening / shell size
  qwiicMouth: [0.7, 0.5],  // opening / face size (along y, along z)
  led: { on: [1.0, 0.34, 0.08], off: [0.05, 0.045, 0.04] },
};

const unoqOf = (C) => (C && C.unoq ? C.unoq : C);
const lodOf = (lod) => LOD[lod] || LOD.high;

// ── LED text and icons (a mirror of unoq_app/python/matrix.py; tests compare them) ──
export const ROWS = 8, COLS = 13, ON = 7;
const FONT_HEX = (
  "0000000000 00005F0000 0007000700 147F147F14 242A7F2A12 2313086462 3649562050 0008070300" +
  " 001C224100 0041221C00 2A1C7F1C2A 08083E0808 0080703000 0808080808 0000606000 2010080402" +
  " 3E5149453E 00427F4000 7249494946 2141494D33 1814127F10 2745454539 3C4A494931 4121110907" +
  " 3649494936 464949291E 0000140000 0040340000 0008142241 1414141414 0041221408 0201590906" +
  " 3E415D594E 7C1211127C 7F49494936 3E41414122 7F4141413E 7F49494941 7F09090901 3E41415173" +
  " 7F0808087F 00417F4100 2040413F01 7F08142241 7F40404040 7F021C027F 7F0408107F 3E4141413E" +
  " 7F09090906 3E4151215E 7F09192946 2649494932 03017F0103 3F4040403F 1F2040201F 3F4038403F" +
  " 6314081463 0304780403 6159494D43 007F414141 0204081020 004141417F 0402010204 4040404040" +
  " 0003070800 2054547840 7F28444438 3844444428 384444287F 3854545418 00087E0902 18A4A49C78" +
  " 7F08040478 00447D4000 2040403D00 7F10284400 00417F4000 7C04780478 7C08040478 3844444438" +
  " FC18242418 18242418FC 7C08040408 4854545424 04043F4424 3C4040207C 1C2040201C 3C4030403C" +
  " 4428102844 4C9090907C 4464544C44 0008364100 0000770000 0041360800 0201020402"
);
export const FONT = {};
FONT_HEX.split(" ").forEach((g, i) => {
  FONT[String.fromCharCode(0x20 + i)] = [0, 2, 4, 6, 8].map((j) => parseInt(g.slice(j, j + 2), 16));
});
export const ICONS = {
  heart: ["...##...##...", "..####.####..", "..#########..", "..#########..", "...#######...", "....#####....", ".....###.....", "......#......"],
  smile: ["....#####....", "...#.....#...", "..#.#...#.#..", "..#.......#..", "..#.#...#.#..", "..#..###..#..", "...#.....#...", "....#####...."],
  sad: ["....#####....", "...#.....#...", "..#.#...#.#..", "..#.......#..", "..#..###..#..", "..#.#...#.#..", "...#.....#...", "....#####...."],
  check: [".............", "..........#..", ".........#...", "........#....", "..#....#.....", "...#..#......", "....##.......", "............."],
  x: ["...#.....#...", "....#...#....", ".....#.#.....", "......#......", ".....#.#.....", "....#...#....", "...#.....#...", "............."],
  arrow_up: ["......#......", ".....###.....", "....#.#.#....", "...#..#..#...", "......#......", "......#......", "......#......", "......#......"],
  arrow_down: ["......#......", "......#......", "......#......", "......#......", "...#..#..#...", "....#.#.#....", ".....###.....", "......#......"],
  arrow_left: [".............", "...#.........", "..#..........", ".#########...", "..#..........", "...#.........", ".............", "............."],
  arrow_right: [".............", ".........#...", "..........#..", "...#########.", "..........#..", ".........#...", ".............", "............."],
};

const blank = () => Array.from({ length: ROWS }, () => new Array(COLS).fill(0));

function glyphColumns(ch) {
  if (ch === " ") return [0, 0, 0];
  let cols = FONT[ch] || FONT["?"];
  let a = 0, b = cols.length;
  while (a < b && cols[a] === 0) a++;
  while (b > a && cols[b - 1] === 0) b--;
  return cols.slice(a, b);
}

// text -> 8 rows of brightness, as wide as it needs (matrix.py text_strip)
export function textStrip(text) {
  const columns = [];
  [...String(text)].forEach((ch, i) => { if (i) columns.push(0); columns.push(...glyphColumns(ch)); });
  const w = Math.max(1, columns.length);
  const strip = Array.from({ length: ROWS }, () => new Array(w).fill(0));
  columns.forEach((byte, c) => { for (let r = 0; r < ROWS; r++) if ((byte >> r) & 1) strip[r][c] = ON; });
  return strip;
}

export function iconFrame(name) {
  const f = blank();
  ICONS[name].forEach((row, r) => [...row].forEach((ch, c) => { if (ch === "#") f[r][c] = ON; }));
  return f;
}

// the frame matrix.py's TextScene shows t seconds in (static when it fits, else a
// right-to-left scroll at 9 columns/s); icon names give the icon
export function ledFrame(text, t = 0) {
  if (Object.hasOwn(ICONS, text)) return iconFrame(text);
  const strip = textStrip(text), w = strip[0].length;
  const f = blank();
  if (w <= COLS) {
    const left = Math.floor((COLS - w) / 2);
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < w; c++) f[r][left + c] = strip[r][c];
    return f;
  }
  const loopW = COLS + w, off = Math.floor(t * 9.0) % loopW;
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const k = (c + off) % loopW;
    f[r][c] = k < COLS ? 0 : strip[r][k - COLS];
  }
  return f;
}

// 8 x 13 booleans for a word or face: the static frame, or the first 13 columns of a
// long word (a still picture should show letters, not the blank scroll start)
export function ledMask(text) {
  if (Object.hasOwn(ICONS, text)) return iconFrame(text).map((r) => r.map(Boolean));
  const strip = textStrip(text);
  if (strip[0].length <= COLS) return ledFrame(text).map((r) => r.map(Boolean));
  return strip.map((r) => r.slice(0, COLS).map(Boolean));
}

// any frame form -> 104 brightness values in 0..1, index = row * 13 + col
export function normalizeFrame(frame) {
  if (frame == null) return new Array(ROWS * COLS).fill(0);
  if (typeof frame === "string") frame = ledMask(frame);
  const flat = Array.isArray(frame[0]) || ArrayBuffer.isView(frame[0]) ? frame.flatMap((r) => [...r]) : [...frame];
  if (flat.length !== ROWS * COLS) throw new Error(`LED frame needs ${ROWS} x ${COLS} values, got ${flat.length}`);
  const nums = flat.map((v) => (v === true ? ON : v === false ? 0 : Number(v) || 0));
  const scale = Math.max(...nums) <= 1 ? 1 : ON;          // 0/1 masks or 0..7 brightness
  return nums.map((v) => Math.min(1, Math.max(0, v / scale)));
}

// ── parts list (pure) ──────────────────────────────────────────────────────────
// Each part: { name, shape, box: [x0, y0, z0, x1, y1, z1], dims, at, src, material, ... }.
// `src` is the components.unoq path the numbers come from.
function header(name, con, top, src) {
  // split the header where the pin gap is wider than the pitch (UNO R3: 8 + 10, 8 + 6)
  const pts = con.pin_xy;
  const alongX = con.box[3] - con.box[0] >= con.box[4] - con.box[1];
  const k = alongX ? 0 : 1;
  const order = pts.map((p, i) => i).sort((a, b) => pts[a][k] - pts[b][k]);
  const segs = [[order[0]]];
  for (let j = 1; j < order.length; j++) {
    const gap = pts[order[j]][k] - pts[order[j - 1]][k];
    if (gap > con.pitch * 1.2) segs.push([]);
    segs[segs.length - 1].push(order[j]);
  }
  const half = con.pitch / 2;
  const bodies = segs.map((s) => {
    const lo = pts[s[0]][k] - half, hi = pts[s[s.length - 1]][k] + half;
    return alongX ? [lo, con.box[1], con.box[2], hi, con.box[4], con.box[5]] : [con.box[0], lo, con.box[2], con.box[3], hi, con.box[5]];
  });
  return {
    name, shape: "header", female: true, box: [...con.box], src, material: "black", bodies, pitch: con.pitch,
    pins: con.pins.map((p, i) => ({ name: p, xyz: [pts[i][0], pts[i][1], con.box[5]] })), top,
  };
}

function maleHeader(name, con, pitch, src) {
  const [x0, y0, z0, x1, y1, z1] = con.box;
  const nx = Math.max(1, Math.round((x1 - x0) / pitch)), ny = Math.max(1, Math.round((y1 - y0) / pitch));
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, pins = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    pins.push({ name: `${name}_${pins.length + 1}`, xyz: [cx + (i - (nx - 1) / 2) * pitch, cy + (j - (ny - 1) / 2) * pitch, z1] });
  }
  return { name, shape: "male_header", box: [...con.box], src, material: "black", pins, pitch, grid: [nx, ny] };
}

const featBox = (f, top) => [f[0], f[1], top, f[2], f[3], top + f[4]];

export function unoqParts(C, { lod = "high" } = {}) {
  const u = unoqOf(C), L = lodOf(lod);
  const [ex, ey, t] = u.envelope;
  const con = u.connectors, feat = u.features;
  const pitch = Math.max(...Object.values(con).map((c) => c.pitch || 0));   // the board's header pitch
  const parts = [];
  const add = (p) => { const b = p.box; p.dims = [b[3] - b[0], b[4] - b[1], b[5] - b[2]]; p.at = [b[0], b[1], b[2]]; parts.push(p); return p; };

  add({ name: "pcb", shape: "outline", box: [0, 0, 0, ex, ey, t], src: "envelope", material: "pcb", color: u.render.color,
        outline: outlinePolygon(u), holes: u.holes.map(([x, y, d]) => ({ x, y, r: d / 2 })) });
  add({ name: "holes", shape: "cyl", box: holesBox(u.holes, t), src: "holes", material: "gold",
        list: u.holes.map(([x, y, d], i) => ({ name: `hole_${i + 1}`, x, y, d })) });
  add({ name: "usb_c", shape: "stadium_x", box: [...con.usb_c.box], src: "connectors.usb_c.box", material: "metal", faces: con.usb_c.faces });
  add(header("jdigital", con.jdigital, t, "connectors.jdigital"));
  add(header("janalog", con.janalog, t, "connectors.janalog"));
  add(maleHeader("jctl", con.jctl, pitch, "connectors.jctl.box"));
  add(maleHeader("jspi", con.jspi, pitch, "connectors.jspi.box"));
  add({ name: "qwiic", shape: "box", box: [...con.qwiic.box], src: "connectors.qwiic.box", material: "white", faces: con.qwiic.faces });
  add({ name: "power_button", shape: "button", box: featBox(feat.power_button, t), src: "features.power_button", material: "metal" });
  add({ name: "wifi", shape: "box", box: featBox(feat.wifi_module, t), src: "features.wifi_module", material: "metal" });

  const m = feat.led_matrix;
  const cells = [];
  for (let r = 0; r < m.rows; r++) for (let c = 0; c < m.cols; c++) {
    // row 0 (top of a frame) at the JDIGITAL side, column 0 at the USB-C side [Verify]
    const x = m.x0 + (c + 0.5) * m.dx, y = m.y0 + (m.rows - 1 - r + 0.5) * m.dy;
    cells.push({ row: r, col: c, x, y, w: m.dx * STYLE.ledW, d: m.dy * STYLE.ledD, h: m.h });
  }
  add({ name: "led_matrix", shape: "leds", box: [m.x0, m.y0, t, m.x0 + m.cols * m.dx, m.y0 + m.rows * m.dy, t + m.h],
        src: "features.led_matrix", material: "led", cells, rows: m.rows, cols: m.cols, lod: L.ledBox ? "box" : "quad" });

  const bars = u.keepout.filter((k) => k.box[5] <= 0);       // the parts under the PCB
  add({ name: "underside", shape: "ghost", box: unionBox(bars.map((k) => k.box)), src: "keepout",
        material: "ghost", bars: bars.map((k) => ({ id: k.id, box: [...k.box] })), verify: bars.some((k) => k.verify) });
  return parts;
}

function holesBox(holes, t) {
  const xs = holes.flatMap(([x, , d]) => [x - d / 2, x + d / 2]), ys = holes.flatMap(([, y, d]) => [y - d / 2, y + d / 2]);
  return [Math.min(...xs), Math.min(...ys), 0, Math.max(...xs), Math.max(...ys), t];
}
function unionBox(boxes) {
  return [0, 1, 2].map((k) => Math.min(...boxes.map((b) => b[k]))).concat([3, 4, 5].map((k) => Math.max(...boxes.map((b) => b[k]))));
}

// the board outline: the envelope rectangle with the 45° chamfers, counter-clockwise.
// outline.step is not drawn: components.json doesn't say where the step is [Verify].
export function outlinePolygon(u) {
  const [ex, ey] = u.envelope;
  const corners = [[0, 0], [ex, 0], [ex, ey], [0, ey]];
  const out = [];
  corners.forEach((p, i) => {
    const ch = (u.outline.chamfers || []).find(([cx, cy]) => Math.abs(cx - p[0]) < 1e-6 && Math.abs(cy - p[1]) < 1e-6);
    if (!ch) { out.push(p); return; }
    const prev = corners[(i + 3) % 4], next = corners[(i + 1) % 4], s = ch[2];
    const toward = (q) => { const dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy); return [p[0] + dx / l * s, p[1] + dy / l * s]; };
    out.push(toward(prev), toward(next));
  });
  return out;
}

// ── triangle buffers (pure) ────────────────────────────────────────────────────
function newBuf() { return { p: [], n: [], i: [] }; }
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// a flat convex polygon facing `nrm` (winding fixed automatically)
function poly(buf, pts, nrm) {
  const same = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 1e-9;
  pts = pts.filter((q, k) => !same(q, pts[(k + pts.length - 1) % pts.length]));   // drop repeated corners
  if (pts.length < 3) return;
  let area = [0, 0, 0];
  for (let k = 1; k + 1 < pts.length; k++) {
    const c = cross(sub(pts[k], pts[0]), sub(pts[k + 1], pts[0]));
    area = [area[0] + c[0], area[1] + c[1], area[2] + c[2]];
  }
  const d = dot(area, nrm);
  if (Math.abs(d) < 1e-9) return;                            // degenerate
  if (d < 0) pts = [...pts].reverse();
  const base = buf.p.length / 3;
  for (const q of pts) { buf.p.push(q[0], q[1], q[2]); buf.n.push(nrm[0], nrm[1], nrm[2]); }
  for (let k = 1; k + 1 < pts.length; k++) {
    const c = cross(sub(pts[k], pts[0]), sub(pts[k + 1], pts[0]));
    if (dot(c, nrm) > 1e-12) buf.i.push(base, base + k, base + k + 1);              // skip slivers
  }
}

function box(buf, [x0, y0, z0, x1, y1, z1], { bottom = true } = {}) {
  poly(buf, [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1]);
  if (bottom) poly(buf, [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]], [0, 0, -1]);
  poly(buf, [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0]);
  poly(buf, [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], [0, 1, 0]);
  poly(buf, [[x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1]], [-1, 0, 0]);
  poly(buf, [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [1, 0, 0]);
}

const circle = (cx, cy, r, n) => Array.from({ length: n }, (_, k) => [cx + r * Math.cos(2 * Math.PI * k / n), cy + r * Math.sin(2 * Math.PI * k / n)]);

// vertical cylinder; sides face outward (or inward for a hole wall)
function cyl(buf, cx, cy, r, z0, z1, n, { top = true, inward = false } = {}) {
  const c = circle(cx, cy, r, n);
  for (let k = 0; k < n; k++) {
    const a = c[k], b = c[(k + 1) % n], mid = 2 * Math.PI * (k + 0.5) / n, s = inward ? -1 : 1;
    poly(buf, [[a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], [a[0], a[1], z1]], [s * Math.cos(mid), s * Math.sin(mid), 0]);
  }
  if (top) poly(buf, c.map(([x, y]) => [x, y, z1]), [0, 0, 1]);
}

// flat ring at height z between two loops with the same vertex count
function ring(buf, inner, outer, z, up) {
  const n = inner.length, nz = [0, 0, up ? 1 : -1];
  for (let k = 0; k < n; k++) {
    const a = inner[k], b = inner[(k + 1) % n], c = outer[(k + 1) % n], d = outer[k];
    poly(buf, [[a[0], a[1], z], [b[0], b[1], z], [c[0], c[1], z], [d[0], d[1], z]], nz);
  }
}

// square of half side a around (cx, cy), sampled at the same angles as circle(n)
const squareLoop = (cx, cy, a, n) => Array.from({ length: n }, (_, k) => {
  const th = 2 * Math.PI * k / n, c = Math.cos(th), s = Math.sin(th), m = Math.max(Math.abs(c), Math.abs(s));
  return [cx + a * c / m, cy + a * s / m];
});

function inside(poly2, [x, y]) {               // convex CCW polygon
  for (let k = 0; k < poly2.length; k++) {
    const a = poly2[k], b = poly2[(k + 1) % poly2.length];
    if ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) < -1e-9) return false;
  }
  return true;
}

function clip(rect, poly2) {                    // Sutherland-Hodgman, convex clip polygon
  let out = rect;
  for (let k = 0; k < poly2.length && out.length; k++) {
    const a = poly2[k], b = poly2[(k + 1) % poly2.length], inp = out; out = [];
    const side = (p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    for (let j = 0; j < inp.length; j++) {
      const p = inp[j], q = inp[(j + 1) % inp.length], sp = side(p), sq = side(q);
      if (sp >= 0) out.push(p);
      if ((sp >= 0) !== (sq >= 0)) { const f = sp / (sp - sq); out.push([p[0] + f * (q[0] - p[0]), p[1] + f * (q[1] - p[1])]); }
    }
  }
  return out;
}
const area2 = (p) => p.reduce((s, a, k) => { const b = p[(k + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;

// the PCB: outline extruded envelope[2], with plated holes. The top and bottom faces are a
// grid of rectangles (merged along rows, clipped to the chamfers) plus a square tile
// around each hole, so no general triangulator is needed.
function pcbGeometry(part, t, L, bufs) {
  const outline = part.outline, holes = part.holes, n = L.holeSeg;
  const tiles = holes.map((h) => {
    let a = h.r * STYLE.tileRatio;
    while (a > h.r * STYLE.padRatio && ![[-1, -1], [1, -1], [1, 1], [-1, 1]].every(([sx, sy]) => inside(outline, [h.x + sx * a, h.y + sy * a]))) a *= 0.97;
    return { ...h, a };
  });
  const xs = [...new Set([...outline.map((p) => p[0]), ...tiles.flatMap((h) => [h.x - h.a, h.x + h.a])])].sort((a, b) => a - b);
  const ys = [...new Set([...outline.map((p) => p[1]), ...tiles.flatMap((h) => [h.y - h.a, h.y + h.a])])].sort((a, b) => a - b);
  const faces = [];
  for (let j = 0; j + 1 < ys.length; j++) {
    let run = null;
    const flush = () => { if (run) faces.push([[run[0], ys[j]], [run[1], ys[j]], [run[1], ys[j + 1]], [run[0], ys[j + 1]]]); run = null; };
    for (let i = 0; i + 1 < xs.length; i++) {
      const cx = (xs[i] + xs[i + 1]) / 2, cy = (ys[j] + ys[j + 1]) / 2;
      if (tiles.some((h) => Math.abs(cx - h.x) < h.a && Math.abs(cy - h.y) < h.a)) { flush(); continue; }
      const rect = [[xs[i], ys[j]], [xs[i + 1], ys[j]], [xs[i + 1], ys[j + 1]], [xs[i], ys[j + 1]]];
      const c = clip(rect, outline), full = (xs[i + 1] - xs[i]) * (ys[j + 1] - ys[j]);
      if (Math.abs(area2(c) - full) < 1e-6) { run = run ? [run[0], xs[i + 1]] : [xs[i], xs[i + 1]]; continue; }
      flush();
      if (area2(c) > 1e-6) faces.push(c);
    }
    flush();
  }
  const b = bufs.pcb;
  for (const f of faces) { poly(b, f.map(([x, y]) => [x, y, t]), [0, 0, 1]); poly(b, f.map(([x, y]) => [x, y, 0]), [0, 0, -1]); }
  for (const h of tiles) {
    const inner = circle(h.x, h.y, L.pads ? h.r * STYLE.padRatio : h.r, n), sq = squareLoop(h.x, h.y, h.a, n);
    ring(b, inner, sq, t, true); ring(b, inner, sq, 0, false);
    const hole = circle(h.x, h.y, h.r, n);
    if (L.pads) {                                       // gold annular ring, both sides
      ring(bufs.gold, hole, inner, t, true);
      ring(L.padsBelow ? bufs.gold : b, hole, inner, 0, false);
    }
    cyl(bufs.gold, h.x, h.y, h.r, 0, t, n, { top: false, inward: true });   // plated barrel
  }
  for (let k = 0; k < outline.length; k++) {           // edge walls
    const a = outline[k], c = outline[(k + 1) % outline.length], dx = c[0] - a[0], dy = c[1] - a[1], l = Math.hypot(dx, dy);
    poly(b, [[a[0], a[1], 0], [c[0], c[1], 0], [c[0], c[1], t], [a[0], a[1], t]], [dy / l, -dx / l, 0]);
  }
  if (L.silk) {                                         // thin white line along the edge
    const loops = STYLE.silkInset.map((d) => insetPolygon(outline, d));
    ring(bufs.silk, loops[1], loops[0], t + 0.01, true);
  }
}

function insetPolygon(pts, d) {                         // convex CCW polygon moved in by d
  const n = pts.length, lines = pts.map((a, k) => {
    const b = pts[(k + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
    const nx = -dy / l, ny = dx / l;                    // inward normal for CCW
    return [a[0] + nx * d, a[1] + ny * d, dx, dy];
  });
  return lines.map((L1, k) => {
    const L0 = lines[(k + n - 1) % n];
    const det = L0[2] * L1[3] - L0[3] * L1[2];
    const s = ((L1[0] - L0[0]) * L1[3] - (L1[1] - L0[1]) * L1[2]) / det;
    return [L0[0] + s * L0[2], L0[1] + s * L0[3]];
  });
}

// USB-C: a stadium (rounded slot) shell along x, the mouth on the -x face
function stadiumLoop(y0, z0, y1, z1, arc, scale = 1) {
  const cy = (y0 + y1) / 2, cz = (z0 + z1) / 2, hw = (y1 - y0) / 2 * scale, hh = (z1 - z0) / 2 * scale, r = hh;
  const pts = [];
  for (let k = 0; k <= arc; k++) { const a = -Math.PI / 2 + Math.PI * k / arc; pts.push([cy + hw - r + r * Math.cos(a), cz + r * Math.sin(a)]); }
  for (let k = 0; k <= arc; k++) { const a = Math.PI / 2 + Math.PI * k / arc; pts.push([cy - hw + r + r * Math.cos(a), cz + r * Math.sin(a)]); }
  return pts;                                            // [y, z], counter-clockwise seen from +x
}
function usbGeometry(part, L, bufs) {
  const [x0, y0, z0, x1, y1, z1] = part.box, outer = stadiumLoop(y0, z0, y1, z1, L.usbArc);
  const n = outer.length, m = bufs.metal;
  for (let k = 0; k < n; k++) {
    const a = outer[k], b = outer[(k + 1) % n], ny = b[1] - a[1], nz = -(b[0] - a[0]), l = Math.hypot(ny, nz);
    poly(m, [[x0, a[0], a[1]], [x1, a[0], a[1]], [x1, b[0], b[1]], [x0, b[0], b[1]]], [0, ny / l, nz / l]);
  }
  poly(m, outer.map(([y, z]) => [x1, y, z]), [1, 0, 0]);
  const mouth = stadiumLoop(y0, z0, y1, z1, L.usbArc, STYLE.usbMouth);
  const fx = part.faces === "+x" ? x1 : x0, fn = part.faces === "+x" ? [1, 0, 0] : [-1, 0, 0], eps = fn[0] * 0.01;
  for (let k = 0; k < n; k++) {                          // metal rim around the mouth
    const a = mouth[k], b = mouth[(k + 1) % n], c = outer[(k + 1) % n], d = outer[k];
    poly(m, [[fx, a[0], a[1]], [fx, b[0], b[1]], [fx, c[0], c[1]], [fx, d[0], d[1]]], fn);
  }
  poly(bufs.socket, mouth.map(([y, z]) => [fx + eps, y, z]), fn);
}

function femaleHeaderGeometry(part, L, bufs) {
  for (const b of part.bodies) box(bufs.black, b, { bottom: false });
  if (!L.sockets) return;
  const s = part.pitch * STYLE.socket / 2;
  for (const p of part.pins) {
    const [x, y, z] = p.xyz;
    poly(bufs.socket, [[x - s, y - s, z + 0.01], [x + s, y - s, z + 0.01], [x + s, y + s, z + 0.01], [x - s, y + s, z + 0.01]], [0, 0, 1]);
  }
}

function maleHeaderGeometry(part, t, bufs) {
  const [x0, y0, , x1, y1, z1] = part.box, baseTop = t + part.pitch * STYLE.maleBase;
  const [nx, ny] = part.grid, p = part.pitch;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  box(bufs.black, [cx - nx * p / 2, cy - ny * p / 2, t, cx + nx * p / 2, cy + ny * p / 2, baseTop], { bottom: false });
  const s = p * STYLE.malePin / 2;
  for (const pin of part.pins) {
    const [x, y] = pin.xyz;
    box(bufs.gold, [x - s, y - s, baseTop, x + s, y + s, z1], { bottom: false });
  }
}

function buttonGeometry(part, L, bufs) {
  const [x0, y0, z0, x1, y1, z1] = part.box, h = z1 - z0, bodyTop = z0 + h * STYLE.button.body;
  box(bufs.metal, [x0, y0, z0, x1, y1, bodyTop], { bottom: false });
  const r = Math.min(x1 - x0, y1 - y0) * STYLE.button.cap / 2;
  cyl(bufs.black, (x0 + x1) / 2, (y0 + y1) / 2, r, bodyTop, z1, L.capSeg);
}

function qwiicGeometry(part, bufs) {
  const [x0, y0, z0, x1, y1, z1] = part.box;
  box(bufs.white, part.box, { bottom: false });
  const fx = part.faces === "-x" ? x0 - 0.01 : x1 + 0.01, n = part.faces === "-x" ? [-1, 0, 0] : [1, 0, 0];
  const [my, mz] = STYLE.qwiicMouth, cy = (y0 + y1) / 2, cz = (z0 + z1) / 2, hy = (y1 - y0) * my / 2, hz = (z1 - z0) * mz / 2;
  poly(bufs.socket, [[fx, cy - hy, cz - hz], [fx, cy + hy, cz - hz], [fx, cy + hy, cz + hz], [fx, cy - hy, cz + hz]], n);
}

export const MATERIALS = ["pcb", "silk", "gold", "black", "socket", "metal", "white"];

// Everything as plain arrays: { buffers: {material: {position, normal, index}}, led: {...},
// ghost: {...}, parts, triangles, drawCalls }. triangles counts all 104 LED instances.
export function unoqMeshData(C, { lod = "high" } = {}) {
  const u = unoqOf(C), L = lodOf(lod), t = u.envelope[2];
  const parts = unoqParts(u, { lod });
  const bufs = Object.fromEntries(MATERIALS.map((m) => [m, newBuf()]));
  const get = (n) => parts.find((p) => p.name === n);
  pcbGeometry(get("pcb"), t, L, bufs);
  usbGeometry(get("usb_c"), L, bufs);
  femaleHeaderGeometry(get("jdigital"), L, bufs);
  femaleHeaderGeometry(get("janalog"), L, bufs);
  maleHeaderGeometry(get("jctl"), t, bufs);
  maleHeaderGeometry(get("jspi"), t, bufs);
  qwiicGeometry(get("qwiic"), bufs);
  buttonGeometry(get("power_button"), L, bufs);
  box(bufs.metal, get("wifi").box, { bottom: false });

  const leds = get("led_matrix"), c0 = leds.cells[0], unit = newBuf();
  const hw = c0.w / 2, hd = c0.d / 2, hh = c0.h / 2;
  if (L.ledBox) box(unit, [-hw, -hd, -hh, hw, hd, hh], { bottom: false });
  else poly(unit, [[-hw, -hd, hh], [hw, -hd, hh], [hw, hd, hh], [-hw, hd, hh]], [0, 0, 1]);
  const ghost = newBuf();
  for (const b of get("underside").bars) box(ghost, b.box);

  const pack = (b) => ({ position: new Float32Array(b.p), normal: new Float32Array(b.n),
    index: b.p.length / 3 > 65535 ? new Uint32Array(b.i) : new Uint16Array(b.i) });
  const buffers = {};
  for (const m of MATERIALS) if (bufs[m].i.length) buffers[m] = pack(bufs[m]);
  const led = { ...pack(unit), cells: leds.cells.map((c) => ({ row: c.row, col: c.col, at: [c.x, c.y, t + c.h / 2] })) };
  const g = pack(ghost);
  const tri = (b) => b.index.length / 3;
  const staticTris = Object.values(buffers).reduce((s, b) => s + tri(b), 0);
  return {
    lod, parts, buffers, led, ghost: g,
    triangles: staticTris + tri(led) * led.cells.length + tri(g),
    drawCalls: Object.keys(buffers).length + 2,       // + the LED InstancedMesh + the ghost
  };
}

// ── three.js ───────────────────────────────────────────────────────────────────
function geometry(THREE, b) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(b.position, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(b.normal, 3));
  g.setIndex(new THREE.BufferAttribute(b.index, 1));
  return g;
}

function material(THREE, name, u) {
  const S = STYLE.colors;
  switch (name) {
    case "pcb": return new THREE.MeshStandardMaterial({ color: u.render.color, roughness: 0.62, metalness: 0 });
    case "silk": return new THREE.MeshStandardMaterial({ color: S.silk, roughness: 0.8, metalness: 0 });
    case "gold": return new THREE.MeshStandardMaterial({ color: S.gold, roughness: 0.32, metalness: 0.7 });
    case "black": return new THREE.MeshStandardMaterial({ color: S.black, roughness: 0.65, metalness: 0 });
    case "socket": return new THREE.MeshStandardMaterial({ color: S.socket, roughness: 0.95, metalness: 0 });
    case "metal": return new THREE.MeshStandardMaterial({ color: S.metal, roughness: 0.38, metalness: 0.55 });
    case "white": return new THREE.MeshStandardMaterial({ color: S.white, roughness: 0.55, metalness: 0 });
    default: throw new Error(`no material ${name}`);
  }
}

// Light the LEDs. frame: 8 x 13 (bool, 0/1 or 0..7 brightness), 104 flat, or a word / icon name.
export function setMatrix(group, frame) {
  const leds = group.isInstancedMesh || group.name === "led_matrix" ? group : group.getObjectByName("led_matrix");
  const v = normalizeFrame(frame), arr = leds.instanceColor.array, { on, off } = STYLE.led;
  for (let k = 0; k < v.length; k++) for (let j = 0; j < 3; j++) arr[k * 3 + j] = off[j] + (on[j] - off[j]) * v[k];
  leds.instanceColor.needsUpdate = true;
  leds.userData.frame = v;
  return leds;
}

export function buildUnoq(THREE, C, { lod = "high", ledFrame: frame = null, ghost = true } = {}) {
  const u = unoqOf(C), data = unoqMeshData(u, { lod });
  const group = new THREE.Group();
  group.name = "unoq";
  const [ex, ey, ez] = u.envelope;
  group.userData = { component: "unoq", lod, frame: u.origin, triangles: data.triangles, drawCalls: data.drawCalls,
    box: [0, 0, -(u.below || 0), ex, ey, ez + (u.above || 0)] };

  for (const [name, b] of Object.entries(data.buffers)) {
    const mesh = new THREE.Mesh(geometry(THREE, b), material(THREE, name, u));
    mesh.name = name === "pcb" ? "pcb" : `mat_${name}`;
    group.add(mesh);
  }

  const n = data.led.cells.length;
  const leds = new THREE.InstancedMesh(geometry(THREE, data.led),
    new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), n);
  leds.name = "led_matrix";
  const im = leds.instanceMatrix.array;
  data.led.cells.forEach((c, k) => {
    im.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, c.at[0], c.at[1], c.at[2], 1], k * 16);
  });
  leds.instanceMatrix.needsUpdate = true;
  leds.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
  leds.userData.cells = data.led.cells;
  if (typeof leds.computeBoundingSphere === "function") leds.computeBoundingSphere();
  group.add(leds);
  setMatrix(leds, frame);

  const gm = new THREE.Mesh(geometry(THREE, data.ghost), new THREE.MeshBasicMaterial({
    color: STYLE.colors.ghost, transparent: true, opacity: 0.28, depthWrite: false }));
  gm.name = "underside";
  gm.visible = !!ghost;
  gm.userData = { keepout: true, bars: data.parts.find((p) => p.name === "underside").bars };
  group.add(gm);

  // anchors: one named Object3D per part, at its box's min corner, with the box and pins
  for (const p of data.parts) {
    if (["pcb", "led_matrix", "underside"].includes(p.name)) {
      const o = group.getObjectByName(p.name);
      Object.assign(o.userData, { box: p.box, src: p.src });
      continue;
    }
    const a = new THREE.Object3D();
    a.name = p.name;
    a.userData = { box: p.box, src: p.src, material: p.material };
    if (p.pins) a.userData.pins = p.pins;
    if (p.list) a.userData.list = p.list;
    group.add(a);
  }

  group.setMatrix = (f) => setMatrix(leds, f);
  group.showText = (text, t = 0) => setMatrix(leds, ledFrame(text, t));
  group.showIcon = (name) => setMatrix(leds, iconFrame(name));
  return group;
}

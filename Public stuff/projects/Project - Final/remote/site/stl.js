// Parametric printable parts for jim's build plans, made on the phone.
//
// A build plan from jim lists parts to print, each with "params" (sizes jim
// picked for the user's parts and goal). This module turns a part name +
// params into a binary STL in the browser. It is a line-for-line port of
// cad/make_stl.py (the Python reference that rendered the standard files in
// cad/): same slab mesher, same loop order, so with default params the output
// matches cad/<name>.stl. Pure ES module, no DOM: tests/test_stl.mjs runs it in
// node.
//
// Every part is a few flat slabs. A slab is a rectangle minus round holes and
// rectangular cut-outs, pushed up to a thickness, meshed on a grid cut along
// every feature edge; each hole sits alone in its own grid cell. Slabs that
// overlap are separate closed shells, which slicers merge.

const SEG = 16;            // segments per hole circle (multiple of 8)
const EPS = 1e-6;
export const LEGO_PITCH = 8.0;   // Technic hole spacing
export const LEGO_HOLE = 4.8;    // Technic pin hole (default hole_d)

// ── slab mesher (make_stl.py: slab) ─────────────────────────────────────────

const round6 = (v) => Math.round(v * 1e6) / 1e6;

export function slab(w, h, t, holes = [], cutouts = [], margin = 0.5) {
  const holeCells = holes.map((hole) => {
    const [cx, cy, d] = hole;
    const s = hole.length > 3 ? hole[3] : d + 2 * margin;
    return [cx - s / 2, cy - s / 2, cx + s / 2, cy + s / 2, cx, cy, d];
  });
  const lines = (vals, hi) => {
    const set = new Set([0, round6(hi)]);
    for (const v of vals) if (v >= -EPS && v <= hi + EPS) set.add(round6(v));
    return [...set].sort((a, b) => a - b);
  };
  const xs = lines([...holeCells.map((c) => c[0]), ...holeCells.map((c) => c[2]),
    ...cutouts.map((c) => c[0]), ...cutouts.map((c) => c[2])], w);
  const ys = lines([...holeCells.map((c) => c[1]), ...holeCells.map((c) => c[3]),
    ...cutouts.map((c) => c[1]), ...cutouts.map((c) => c[3])], h);
  const nx = xs.length - 1, ny = ys.length - 1;

  // classify cells: 0 empty, 1 solid, {hole: n}; Map keeps i-major insertion order
  const kind = new Map();
  const key = (i, j) => i * 100000 + j;
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      const mx = (xs[i] + xs[i + 1]) / 2, my = (ys[j] + ys[j + 1]) / 2;
      let k = 1;
      for (const [x0, y0, x1, y1] of cutouts) if (x0 < mx && mx < x1 && y0 < my && my < y1) k = 0;
      holeCells.forEach((c, n) => {
        if (c[0] < mx && mx < c[2] && c[1] < my && my < c[3]) {
          if (!(Math.abs(xs[i] - c[0]) < 1e-5 && Math.abs(xs[i + 1] - c[2]) < 1e-5
              && Math.abs(ys[j] - c[1]) < 1e-5 && Math.abs(ys[j + 1] - c[3]) < 1e-5)) {
            throw new Error(`hole ${n} cell is crossed by another feature`);
          }
          if (k === 0) throw new Error(`hole ${n} overlaps a cut-out`);
          k = { hole: n };
        }
      });
      kind.set(key(i, j), { i, j, k });
    }
  }
  const solid = (i, j) => i >= 0 && i < nx && j >= 0 && j < ny && kind.get(key(i, j)).k !== 0;

  // boundary points of each hole cell (square projection of circle angles)
  const ring = new Map();
  for (const { i, j, k } of kind.values()) {
    if (typeof k !== "object") continue;
    const [x0, , x1, , cx, cy, d] = holeCells[k.hole];
    const half = (x1 - x0) / 2;
    const r = d / 2 / Math.cos(Math.PI / SEG);     // circumscribed: the flats are d apart
    const sq = [], ci = [];
    for (let n = 0; n < SEG; n++) {
      const a = 2 * Math.PI * n / SEG;
      const c = Math.cos(a), s = Math.sin(a);
      const m = Math.max(Math.abs(c), Math.abs(s));
      sq.push([cx + half * c / m, cy + half * s / m]);
      ci.push([cx + r * c, cy + r * s]);
    }
    ring.set(key(i, j), [sq, ci]);
  }

  const sidesOf = (p, i, j) => {      // 0 bottom, 1 right, 2 top, 3 left
    const [x, y] = p, out = [];
    if (Math.abs(y - ys[j]) < 1e-5) out.push(0);
    if (Math.abs(x - xs[i + 1]) < 1e-5) out.push(1);
    if (Math.abs(y - ys[j + 1]) < 1e-5) out.push(2);
    if (Math.abs(x - xs[i]) < 1e-5) out.push(3);
    return out;
  };
  const sideNeighbor = (i, j, side) => [[i, j - 1], [i + 1, j], [i, j + 1], [i - 1, j]][side];

  const polygon = (i, j) => {
    if (ring.has(key(i, j))) return ring.get(key(i, j))[0];
    const x0 = xs[i], x1 = xs[i + 1], y0 = ys[j], y1 = ys[j + 1];
    const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const pts = [];
    for (let side = 0; side < 4; side++) {
      const a = corners[side], b = corners[(side + 1) % 4];
      pts.push(a);
      const [ni, nj] = sideNeighbor(i, j, side);
      const extra = [];
      const nb = ni >= 0 && nj >= 0 ? ring.get(key(ni, nj)) : undefined;
      if (nb) {
        for (const p of nb[0]) {
          if (sidesOf(p, i, j).includes(side)
              && Math.min(a[0], b[0]) - EPS < p[0] && p[0] < Math.max(a[0], b[0]) + EPS
              && Math.min(a[1], b[1]) - EPS < p[1] && p[1] < Math.max(a[1], b[1]) + EPS
              && Math.abs(p[0] - a[0]) + Math.abs(p[1] - a[1]) > 1e-5
              && Math.abs(p[0] - b[0]) + Math.abs(p[1] - b[1]) > 1e-5) extra.push(p);
        }
      }
      const dist = (p) => Math.abs(p[0] - a[0]) + Math.abs(p[1] - a[1]);
      extra.sort((p, q) => dist(p) - dist(q));        // stable, like Python's sort
      pts.push(...extra);
    }
    return pts;
  };

  const tris = [];
  const tri = (a, b, c) => tris.push(a, b, c);        // flat list of [x,y,z] points
  const at = (p, z) => [p[0], p[1], z];
  for (const { i, j, k } of kind.values()) {
    if (k === 0) continue;
    const poly = polygon(i, j);
    if (ring.has(key(i, j))) {
      const [sq, ci] = ring.get(key(i, j));
      for (let n = 0; n < SEG; n++) {
        const m = (n + 1) % SEG;
        const s0 = sq[n], s1 = sq[m], c0 = ci[n], c1 = ci[m];
        tri(at(s0, t), at(s1, t), at(c1, t));
        tri(at(s0, t), at(c1, t), at(c0, t));
        tri(at(s0, 0), at(c1, 0), at(s1, 0));
        tri(at(s0, 0), at(c0, 0), at(c1, 0));
        tri(at(c1, 0), at(c0, 0), at(c0, t));          // hole wall faces the hole axis
        tri(at(c1, 0), at(c0, t), at(c1, t));
      }
    } else {
      const cx = (xs[i] + xs[i + 1]) / 2, cy = (ys[j] + ys[j + 1]) / 2;
      for (let n = 0; n < poly.length; n++) {
        const p = poly[n], q = poly[(n + 1) % poly.length];
        tri([cx, cy, t], at(p, t), at(q, t));
        tri([cx, cy, 0], at(q, 0), at(p, 0));
      }
    }
    for (let n = 0; n < poly.length; n++) {           // outer / cut-out walls
      const p = poly[n], q = poly[(n + 1) % poly.length];
      const sq = sidesOf(q, i, j);
      const side = Math.min(...sidesOf(p, i, j).filter((s) => sq.includes(s)));
      const [ni, nj] = sideNeighbor(i, j, side);
      if (!solid(ni, nj)) {
        tri(at(p, 0), at(q, 0), at(q, t));
        tri(at(p, 0), at(q, t), at(p, t));
      }
    }
  }
  const out = new Float64Array(tris.length * 3);
  tris.forEach((p, n) => { out[3 * n] = p[0]; out[3 * n + 1] = p[1]; out[3 * n + 2] = p[2]; });
  return out;                 // 9 numbers per triangle
}

// ── transforms + checks ─────────────────────────────────────────────────────

export function move(m, x = 0, y = 0, z = 0) {
  const out = new Float64Array(m.length);
  for (let n = 0; n < m.length; n += 3) { out[n] = m[n] + x; out[n + 1] = m[n + 1] + y; out[n + 2] = m[n + 2] + z; }
  return out;
}

export function rotX90(m) {     // (x, y, z) -> (x, -z, y): a slab in XY becomes a wall in XZ
  const out = new Float64Array(m.length);
  for (let n = 0; n < m.length; n += 3) { out[n] = m[n]; out[n + 1] = -m[n + 2]; out[n + 2] = m[n + 1]; }
  return out;
}

// every directed edge exactly once and its reverse exactly once: watertight and oriented
export function closed(shell) {
  const k = (n) => `${Math.round(shell[n] * 1e5)},${Math.round(shell[n + 1] * 1e5)},${Math.round(shell[n + 2] * 1e5)}`;
  const edges = new Map();
  for (let n = 0; n < shell.length; n += 9) {
    const a = k(n), b = k(n + 3), c = k(n + 6);
    for (const e of [a + "|" + b, b + "|" + c, c + "|" + a]) edges.set(e, (edges.get(e) || 0) + 1);
  }
  for (const [e, n] of edges) {
    const [p, q] = e.split("|");
    if (n !== 1 || edges.get(q + "|" + p) !== 1) return false;
  }
  return true;
}

export function volume(shell) {
  let v = 0;
  for (let n = 0; n < shell.length; n += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = shell.subarray(n, n + 9);
    v += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return v / 6;
}

export function bbox(shells) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const s of shells) {
    for (let n = 0; n < s.length; n++) {
      const a = n % 3;
      if (s[n] < lo[a]) lo[a] = s[n];
      if (s[n] > hi[a]) hi[a] = s[n];
    }
  }
  return hi.map((h, a) => h - lo[a]);
}

export function check(shells) {
  return { closed: shells.every((s) => closed(s) && volume(s) > 0),
           volume: shells.reduce((v, s) => v + volume(s), 0), bbox: bbox(shells) };
}

// binary STL: 80-byte header (never "solid ..."), uint32 count, 50 bytes per triangle
export function toBinarySTL(shells, name) {
  const n = shells.reduce((c, s) => c + s.length / 9, 0);
  const buf = new ArrayBuffer(84 + 50 * n);
  const dv = new DataView(buf);
  const head = `jim ${name} (mm)`.slice(0, 80).padEnd(80, " ");
  for (let i = 0; i < 80; i++) dv.setUint8(i, head.charCodeAt(i) & 0x7f);
  dv.setUint32(80, n, true);
  let off = 84;
  for (const s of shells) {
    for (let t = 0; t < s.length; t += 9) {
      const ux = s[t + 3] - s[t], uy = s[t + 4] - s[t + 1], uz = s[t + 5] - s[t + 2];
      const vx = s[t + 6] - s[t], vy = s[t + 7] - s[t + 1], vz = s[t + 8] - s[t + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz) + 1e-12;
      dv.setFloat32(off, nx / len, true); dv.setFloat32(off + 4, ny / len, true); dv.setFloat32(off + 8, nz / len, true);
      for (let q = 0; q < 9; q++) dv.setFloat32(off + 12 + 4 * q, s[t + q], true);
      dv.setUint16(off + 48, 0, true);
      off += 50;
    }
  }
  return buf;
}

// ── parameters ──────────────────────────────────────────────────────────────
// Bounds are the range every value was tested over (tests/test_stl.mjs sweeps
// them); jim's build_plans.py keeps an identical copy (PART_LIMITS).

const HOLE_D = { type: "float", min: 4.6, max: 5.2, step: 0.1, def: LEGO_HOLE };

// SG90-class servo bodies (mm): body, tab screw span, screw size, screw rows.
// SG90/MG90S tabs take the servo's M2 self-tappers in 2 mm pilots; the MG996R's
// four tabs take M3 bolts with nuts through 3.4 mm clearance holes.
export const SERVOS = {
  sg90: { label: "SG90", body_l: 22.5, body_w: 12.2, span: 27.5, screw_d: 2.0, cell: 3.0, rows: [0] },
  mg90s: { label: "MG90S", body_l: 22.8, body_w: 12.2, span: 27.8, screw_d: 2.0, cell: 3.0, rows: [0] },
  mg996r: { label: "MG996R", body_l: 40.7, body_w: 19.7, span: 49.5, screw_d: 3.4, cell: 4.0, rows: [-5, 5] },
};

export const LIMITS = {
  chassis_plate: { nx: { type: "int", min: 4, max: 14, def: 12 }, ny: { type: "int", min: 3, max: 10, def: 8 }, hole_d: HOLE_D },
  sg90_mount: { servo: { type: "enum", values: Object.keys(SERVOS), def: "sg90" }, hole_d: HOLE_D },
  tt_motor_mount: { slot_dy: { type: "float", min: 7.0, max: 9.5, step: 0.25, def: 8.75 }, hole_d: HOLE_D },
  lego_servo_horn_adapter: { arm_pitches: { type: "int", min: 2, max: 6, def: 2 }, hole_d: HOLE_D },
};

// params -> every key present, in range, on its step; junk -> defaults
export function clampParams(name, p) {
  const lim = LIMITS[name];
  if (!lim || !Object.hasOwn(LIMITS, name)) throw new Error(`unknown part ${name}`);
  const src = p && typeof p === "object" ? p : {};
  const out = {};
  for (const [k, L] of Object.entries(lim)) {
    const v = src[k];
    if (L.type === "enum") {
      out[k] = L.values.includes(v) ? v : L.def;
      continue;
    }
    // numbers only (strings, NaN, Infinity -> the default); halves round up. Same rules as
    // build_plans.py _clamp, so the page builds exactly the part the plan describes.
    let x = typeof v === "number" && Number.isFinite(v) ? v : L.def;
    x = Math.min(L.max, Math.max(L.min, x));
    if (L.type === "int") x = Math.floor(x + 0.5);
    else x = Math.round((L.min + Math.floor((x - L.min) / L.step + 0.5) * L.step) * 1e6) / 1e6;   // on the step grid
    out[k] = x;
  }
  return out;
}

// ── parts (make_stl.py, sizes from params) ──────────────────────────────────

function chassisPlate({ nx, ny, hole_d }) {
  const t = 3.2, holes = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) holes.push([LEGO_PITCH * (i + 0.5), LEGO_PITCH * (j + 0.5), hole_d, LEGO_PITCH]);
  return { shells: [slab(nx * LEGO_PITCH, ny * LEGO_PITCH, t, holes)], want: [nx * LEGO_PITCH, ny * LEGO_PITCH, t] };
}

// a pocket for the servo body, its tab screws, Technic holes 4 mm from each end;
// three slabs so the end holes' grid lines don't cross the middle features
function servoMount({ servo, hole_d }) {
  const S = SERVOS[servo];
  const t = 2.5, clear = 0.4;
  const W = Math.round((S.body_w + clear + 11.4) * 1e6) / 1e6;     // 24 for an SG90
  const k = Math.ceil((S.span + 19) / 16);                           // Technic holes k pitches from the center
  const L = 16 * k + 8;                                              // 56 for an SG90
  const mid = L - 22;
  const end = (L - mid) / 2 + 0.5;
  const cx = mid / 2, cy = W / 2;
  const cut = [cx - (S.body_l + clear) / 2, cy - (S.body_w + clear) / 2, cx + (S.body_l + clear) / 2, cy + (S.body_w + clear) / 2];
  const screws = [];
  for (const sx of [-1, 1]) for (const dy of S.rows) screws.push([cx + sx * S.span / 2, cy + dy, S.screw_d, S.cell]);
  const middle = move(slab(mid, W, t, screws, [cut]), (L - mid) / 2);
  const hx = L / 2 - k * LEGO_PITCH;                                 // 4 mm from the plate end
  const endHoles = [-1, 1].map((s) => [hx, cy + s * LEGO_PITCH / 2, hole_d, 6.4]);
  const left = slab(end, W, t, endHoles);
  const right = move(slab(end, W, t, endHoles.map(([, y, d, c]) => [end - hx, y, d, c])), L - end);
  return { shells: [left, middle, right], want: [L, W, t] };
}

// L-bracket: base pins to the chassis, the wall bolts to a yellow TT gear motor.
// The shaft axis sits 16.5 mm up so the lower M3 head / nut (6.35 mm across a
// nut's corners) clears the base top by >= 0.8 mm even at slot_dy 9.5.
export const TT_AXIS_H = 16.5;   // motor shaft height above the mount's underside
function ttMotorMount({ slot_dy, hole_d }) {
  const L = 40, baseW = 16, t = 3, wallH = 30;
  const base = slab(L, baseW, t, [0, 1, 2].map((k) => [12 + LEGO_PITCH * k, baseW / 2 + 2, hole_d, 6.4]));
  const shaftX = 11.2, axisH = TT_AXIS_H;
  const slotX = 29, slotW = 3.4, slotL = 6;
  const slots = [-1, 1].map((s) => [slotX - slotL / 2, axisH + s * slot_dy - slotW / 2, slotX + slotL / 2, axisH + s * slot_dy + slotW / 2]);
  const wall = move(rotX90(slab(L, wallH, t, [[shaftX, axisH, 7.0]], slots)), 0, t);
  return { shells: [base, wall], want: [L, baseW, wallH] };
}

// a beam screwed to the servo horn: axle cross + horn pilots in the middle,
// Technic holes along both ends (a longer beam is the waving arm)
function hornAdapter({ arm_pitches: k, hole_d }) {
  const L = 16 * k + 8, W = 8, t = 3.2;
  // axle cross = LEGO's 4.8 x 1.8 + 0.2 mm, plus whatever the fit setting adds to the pin
  // holes (hole_d 4.8 -> 5.0 x 2.0; a printer that needs 5.0 mm pin holes gets 5.2 x 2.2).
  // Smaller pin holes (loose pins) never shrink it below 5.0 x 2.0, or the axle won't go in.
  const ax = Math.max(hole_d, LEGO_HOLE);
  const arm = round6(ax + 0.2), wid = round6(ax - 2.8), mid = 24;
  const cx = mid / 2, cy = W / 2;
  const cross = [[cx - arm / 2, cy - wid / 2, cx + arm / 2, cy + wid / 2],
                 [cx - wid / 2, cy + wid / 2, cx + wid / 2, cy + arm / 2],
                 [cx - wid / 2, cy - arm / 2, cx + wid / 2, cy - wid / 2]];
  const pilots = [];
  for (const s of [-1, 1]) for (const dx of [7.0, 10.0]) pilots.push([cx + s * dx, cy, 1.5, wid]);
  const middle = move(slab(mid, W, t, pilots, cross), (L - mid) / 2);
  const end = (L - mid) / 2 + 0.5;
  const xs = [];
  for (let m = 0; m <= k - 2; m++) xs.push(L / 2 - k * LEGO_PITCH + LEGO_PITCH * m);   // 4, 12, ... from the end
  const left = slab(end, W, t, xs.map((x) => [x, cy, hole_d, 6.4]));
  const right = move(slab(end, W, t, xs.map((x) => [end - x, cy, hole_d, 6.4])), L - end);
  return { shells: [left, middle, right], want: [L, W, t] };
}

const BUILDERS = {
  chassis_plate: chassisPlate,
  sg90_mount: servoMount,
  tt_motor_mount: ttMotorMount,
  lego_servo_horn_adapter: hornAdapter,
};

export function buildPart(name, params) {
  if (!Object.hasOwn(BUILDERS, name)) throw new Error(`unknown part ${name}`);
  return BUILDERS[name](clampParams(name, params));
}

const fmt = (x) => String(Math.round(x * 100) / 100);

export function partFilename(name, params) {
  const p = clampParams(name, params);
  const hole = p.hole_d !== LEGO_HOLE ? `_h${fmt(p.hole_d)}` : "";
  const base = {
    chassis_plate: `chassis_plate_${p.nx}x${p.ny}`,
    sg90_mount: `servo_mount_${p.servo}`,
    tt_motor_mount: `tt_motor_mount_${fmt(2 * p.slot_dy)}mm`,
    lego_servo_horn_adapter: `horn_arm_${p.arm_pitches}p`,
  }[name];
  return `${base}${hole}.stl`.replace(/[^\w.-]/g, "_");
}

export function describe(name, params) {
  const p = clampParams(name, params);
  const { want } = BUILDERS[name](p);
  const size = `${fmt(want[0])} x ${fmt(want[1])} x ${fmt(want[2])} mm`;
  const hole = p.hole_d !== LEGO_HOLE ? `, ${fmt(p.hole_d)} mm pin holes` : "";
  const text = {
    chassis_plate: () => `${p.nx} x ${p.ny} holes, ${size}`,
    sg90_mount: () => `for an ${SERVOS[p.servo].label}, ${size}`,
    tt_motor_mount: () => `motor bolt holes ${fmt(2 * p.slot_dy)} mm apart, ${size}`,
    lego_servo_horn_adapter: () => `${fmt(16 * p.arm_pitches + 8)} mm arm, ${size}`,
  }[name];
  return text() + hole;
}

// A File the share sheet will take, or null. The type is picked with the
// synchronous canShare() check, never by retrying after share() rejects: a
// rejection uses up the tap, and iOS then refuses the second share.
export function shareableFile(prep, nav, FileCtor) {
  if (!prep || !prep.ok || !nav || typeof nav.share !== "function" || typeof nav.canShare !== "function") return null;
  for (const type of ["model/stl", "application/octet-stream"]) {
    try {
      const f = new FileCtor([prep.bytes], prep.filename, { type });
      if (nav.canShare({ files: [f] })) return f;
    } catch { /* try the next type */ }
  }
  return null;
}

// One stl entry from a plan -> the file to save. Never throws.
export function prepare(entry) {
  try {
    const name = entry && entry.name;
    if (typeof name !== "string" || !Object.hasOwn(BUILDERS, name)) return { ok: false, error: `unknown part ${name}` };
    const params = clampParams(name, entry.params);
    const { shells, want } = BUILDERS[name](params);
    const box = bbox(shells);
    if (!box.every((v, a) => Math.abs(v - want[a]) < 0.01)) return { ok: false, error: "size check failed" };
    const bytes = toBinarySTL(shells, name);
    const triangles = (bytes.byteLength - 84) / 50;
    return { ok: true, bytes, params, filename: partFilename(name, params), label: describe(name, params), triangles,
             kb: Math.round(bytes.byteLength / 1024) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

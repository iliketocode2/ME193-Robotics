// Where the parts of a build go: the Stage 1 layout packer.
//
// Pure ES module, no DOM: assembly.js draws what this decides, tools/layout_table.mjs
// writes components.json "layouts" from minPlate(), and tests/test_ar.mjs checks both.
//
// Frame: the PLATE frame. Millimetres, origin at the chassis plate's back-left bottom
// corner, x toward the front (the caster end), y to the left side of the plate, z up;
// the plate is PX x PY x PT (PX = 8 nx, PY = 8 ny), so its top face is z = PT and its
// Technic holes sit at (8 i + 4, 8 j + 4). Boxes are [x0, y0, z0, x1, y1, z1].
// assembly.js turns this frame into the world frame (centred, wheels on the table).
//
// The car rule (layoutCar):
//   * bottom deck: the two TT mounts pinned in plate row 1 and row ny - 2, the right one
//     turned 180 degrees and 24 mm further forward so the two shafts are 1.6 mm apart
//     (the closest the 8 mm grid allows). The driver, the motor battery and the power
//     bank go wherever they fit: on the plate, or resting on a mount's 3 mm base.
//   * top deck: jim's tray on 4 deck posts. A post stands on a plate hole and carries a
//     kept tray hole (stl.js TRAY.grid), so the tray sits a whole number of pitches over
//     the plate, overhangs the plate by at most 6 mm a side, and keeps its USB-C edge
//     (-x) toward the back. The posts form a rectangle at least 4 pitches (32 mm) each
//     way, so the tray doesn't rock. The tray underside clears everything under it by
//     2 mm (DECK_CLEAR); the posts are as short as that allows.
//   * the tray's centre is ahead of the axle, so the weight sits between the wheels and the
//     caster [Verify: the real centre of mass on the robot].
//   * a bought part keeps 0.5 mm (CLEAR) of air from every other part sideways; parts may
//     rest on each other (touching in z). Printed parts on the same grid may touch.
// The search is exhaustive over the mount position, the post rectangle, the tray offset
// and the post height; the bought parts are placed by a depth-first search over corner
// positions (every obstacle edge + 0.5 mm, both turns, on the plate or on a mount base).
import COMPONENTS from "./components.js?v=b60b632e3b";
import { TRAY, POST_SIDE, TT_AXIS_H, LEGO_PITCH, SERVOS, buildPart, clampParams } from "./stl.js?v=5";

const CP = COMPONENTS.components;
export const PITCH = LEGO_PITCH;          // 8
export const PT = 3.2;                    // chassis plate thickness
export const CLEAR = 0.5;                 // air a bought part keeps from everything, sideways
export const TOUCH = 0.05;                // overlap that still counts as touching
export const DECK_CLEAR = 2;              // tray underside above the tallest part under it
export const MAX_OVERHANG = 6;            // tray past the plate edge, per side
export const MIN_POST_SPAN = 4;           // pitches between post rows and between post columns
export const USB_CLEAR = 35;              // USB-C plug + cable room past the board's -x edge [Verify]
const POSTS = COMPONENTS.printed.deck_post.limits.pitches;   // 2..6

// ── TT motor mount (stl.js ttMotorMount) and the drawn TT motor / wheel ────────────
// base x 0..40, y 0..16, z 0..3, pin holes x 12/20/28 at y 10; wall y 0..3 up to z 30,
// shaft hole at x 11.2 (legacy TT numbers), z TT_AXIS_H. The motor bolts to the wall's
// outer face (y < 0), body running from 4 mm behind the shaft forward.
export const MOUNT = { L: 40, W: 16, T: 3, wallT: 3, wallH: 30, holeY: 10, holesX: [12, 20, 28] };
const TTL = CP.tt_motor.legacy;
export const TT = { len: TTL.len, w: TTL.w, h: TTL.h, shaftX: TTL.shaft_x };     // 64 x 18.8 x 22.5, shaft 11.2
export const WHEEL = { d: CP.tt_wheel.legacy.d, w: CP.tt_wheel.legacy.w, gap: 4 };  // 4 mm from the motor
export const CASTER = CP.ball_caster_half_inch;                                   // 22 x 12.7 x 13.5
export const INSET = 2;                    // the mount wall's outer face, in from the plate's long edge

// ── small box helpers ───────────────────────────────────────────────────────────────
const r6 = (v) => Math.round(v * 1e6) / 1e6;
export const boxOf = (x0, y0, z0, x1, y1, z1) => [x0, y0, z0, x1, y1, z1].map(r6);
const over = (a, b, k) => Math.min(a[k + 3], b[k + 3]) - Math.max(a[k], b[k]);   // overlap along axis k (< 0: gap)
export const xyOverlap = (a, b) => over(a, b, 0) > TOUCH && over(a, b, 1) > TOUCH;
// Two obstacles collide when they overlap in z (more than touching) and are closer than
// `clear` in both x and y. clear = CLEAR when either is bought, else -TOUCH (may touch).
export function collides(a, b, clear) {
  return over(a, b, 2) > TOUCH && over(a, b, 0) > -clear && over(a, b, 1) > -clear;
}
export const pairClear = (a, b) => (a.bought || b.bought ? CLEAR : -TOUCH);

// ── the static parts of a TT car (plate frame) ──────────────────────────────────────
// ox: the left mount's origin x (a multiple of 8, so its pins meet plate holes). The right
// mount's origin is rx = ox + 24 (turned 180 degrees). Returns placements + obstacles.
export function ttDrive(PX, PY, ox) {
  const s = INSET, rx = ox + 24, top = PT + TT_AXIS_H;
  const lAxle = ox + TT.shaftX, rAxle = rx - TT.shaftX;
  const half = TT.len / 2;
  const mzx = [top - TT.w / 2, top + TT.w / 2];
  const wheelY = WHEEL.gap + TT.h + WHEEL.w / 2;   // wheel centre, out from the wall's outer face
  const R = WHEEL.d / 2;
  const obs = [
    { id: "left motor mount base", group: "left drive", box: boxOf(ox, s, PT, ox + MOUNT.L, s + MOUNT.W, PT + MOUNT.T) },
    { id: "left motor mount wall", group: "left drive", box: boxOf(ox, s, PT, ox + MOUNT.L, s + MOUNT.wallT, PT + MOUNT.wallH) },
    { id: "right motor mount base", group: "right drive", box: boxOf(rx - MOUNT.L, PY - s - MOUNT.W, PT, rx, PY - s, PT + MOUNT.T) },
    { id: "right motor mount wall", group: "right drive", box: boxOf(rx - MOUNT.L, PY - s - MOUNT.wallT, PT, rx, PY - s, PT + MOUNT.wallH) },
  ];
  // motor body: centred (len / 2 - shaft - 4) in front of the shaft (left), behind it (right)
  const lBody = [lAxle + (half - TT.shaftX - 4) - half, lAxle + (half - TT.shaftX - 4) + half];
  const rBody = [rAxle - (half - TT.shaftX - 4) - half, rAxle - (half - TT.shaftX - 4) + half];
  obs.push({ id: "left TT motor", group: "left drive", bought: true, box: boxOf(lBody[0], s - TT.h, mzx[0], lBody[1], s, mzx[1]) });
  obs.push({ id: "right TT motor", group: "right drive", bought: true, box: boxOf(rBody[0], PY - s, mzx[0], rBody[1], PY - s + TT.h, mzx[1]) });
  obs.push({ id: "left wheel", group: "left drive", bought: true, wheel: true,
             box: boxOf(lAxle - R, s - wheelY - WHEEL.w / 2, top - R, lAxle + R, s - wheelY + WHEEL.w / 2, top + R) });
  obs.push({ id: "right wheel", group: "right drive", bought: true, wheel: true,
             box: boxOf(rAxle - R, PY - s + wheelY - WHEEL.w / 2, top - R, rAxle + R, PY - s + wheelY + WHEEL.w / 2, top + R) });
  const bases = obs.filter((o) => o.id.endsWith("base"));
  return { ox, rx, inset: s, axles: [lAxle, rAxle], axleZ: top, wheelY, bases, obs };
}

// left mount origin x values for a plate: both mounts on the plate, the back first. The
// wheels go toward the back and the caster sits at the front, so the deck (and most of the
// weight) stays between the axle and the caster and the car can't tip backwards.
export function mountXs(PX) {
  const out = [];
  for (let ox = 16; ox + MOUNT.L <= PX && ox + 24 <= PX; ox += PITCH) out.push(ox);
  return out;
}

// the caster under the front of the plate (plate frame: its top on the plate's underside)
export function casterBox(PX, PY) {
  const [cl, cw, ch] = CASTER.envelope;
  return boxOf(PX - 1 - cl, PY / 2 - cw / 2, -ch, PX - 1, PY / 2 + cw / 2, 0);
}

// ── jim's tray and the deck posts ───────────────────────────────────────────────────
const KEPT = new Set(TRAY.grid.map(([c, r]) => `${c},${r}`));
export const trayKept = (c, r) => KEPT.has(`${c},${r}`);
const [TRAY_W, TRAY_H, TRAY_T] = TRAY.size;
export const TRAY_TOP = TRAY_T + TRAY.standoff_h;        // standoff tops, 13.2 above the tray underside

// every rectangle of 4 kept tray holes at least `span` pitches apart both ways, biggest first
export function postRects(span = MIN_POST_SPAN) {
  const cols = [...new Set(TRAY.grid.map(([c]) => c))].sort((a, b) => a - b);
  const rows = [...new Set(TRAY.grid.map(([, r]) => r))].sort((a, b) => a - b);
  const out = [];
  for (const c1 of cols) for (const c2 of cols) for (const r1 of rows) for (const r2 of rows) {
    if (c2 - c1 < span || r2 - r1 < span) continue;
    if (![[c1, r1], [c2, r1], [c1, r2], [c2, r2]].every(([c, r]) => trayKept(c, r))) continue;
    out.push([c1, r1, c2, r2]);
  }
  return out.sort((a, b) => (b[2] - b[0]) * (b[3] - b[1]) - (a[2] - a[0]) * (a[3] - a[1])
    || (b[2] - b[0]) - (a[2] - a[0]) || a[0] - b[0] || a[1] - b[1]);
}

// tray offsets (in pitches) that keep the overhang <= MAX_OVERHANG; centred first
export function trayOffsets(PX, PY) {
  const along = (P, W) => {
    const out = [];
    for (let o = Math.ceil(-MAX_OVERHANG / PITCH); PITCH * o + W <= P + MAX_OVERHANG; o++) if (PITCH * o >= -MAX_OVERHANG) out.push(o);
    const mid = (P - W) / 2 / PITCH;
    return out.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid) || a - b);
  };
  const xs = along(PX, TRAY_W), ys = along(PY, TRAY_H);
  const out = [];
  for (const oi of xs) for (const oj of ys) out.push([oi, oj]);
  return out;
}

export const postBox = (i, j, zTop) => boxOf(PITCH * i + (PITCH - POST_SIDE) / 2, PITCH * j + (PITCH - POST_SIDE) / 2, PT,
  PITCH * i + (PITCH + POST_SIDE) / 2, PITCH * j + (PITCH + POST_SIDE) / 2, zTop);

// the tray, its board and the USB-C keep-out for a tray at (tx, ty) with its underside at z
export function deckParts(tx, ty, z) {
  const U = CP.unoq, [bx, by] = TRAY.board_at;
  const ox = tx + bx, oy = ty + by, oz = z + TRAY.board_at[2];          // the board's origin
  const parts = [{ id: "unoq tray", group: "deck", box: boxOf(tx, ty, z, tx + TRAY_W, ty + TRAY_H, z + TRAY_T) }];
  for (const [sx, sy] of TRAY.standoffs) {
    const h = TRAY.stand.nut[0] / 2;                                   // the bigger (nut) standoff
    parts.push({ id: "unoq tray standoff", group: "deck", box: boxOf(tx + sx - h, ty + sy - h, z + TRAY_T, tx + sx + h, ty + sy + h, oz) });
  }
  const [ex, ey, ez] = U.envelope;
  parts.push({ id: "unoq", group: "deck", bought: true, box: boxOf(ox, oy, oz, ox + ex, oy + ey, oz + ez + U.above) });
  for (const k of U.keepout.filter((k) => k.id.startsWith("bottom_bar"))) {
    parts.push({ id: `unoq ${k.id}`, group: "deck", bought: true,
                 box: boxOf(ox + k.box[0], oy + k.box[1], oz + k.box[2], ox + k.box[3], oy + k.box[4], oz + k.box[5]) });
  }
  const usb = U.keepout.find((k) => k.id === "usb_c_plug").box;
  // the plug and its cable: from USB_CLEAR past the board's x = 0 edge to the socket's inner end
  const keep = boxOf(ox - USB_CLEAR, oy + usb[1], oz + usb[2], ox + usb[3], oy + usb[4], oz + usb[5]);
  const led = U.features.led_matrix;
  const ledBox = boxOf(ox + led.x0, oy + led.y0, oz + ez, ox + led.x0 + led.cols * led.dx, oy + led.y0 + led.rows * led.dy, oz + ez + led.h);
  return { parts, board: { origin: [ox, oy, oz] }, usbKeepout: keep, led: ledBox, tray: [tx, ty, z] };
}

// ── bought parts the packer places ──────────────────────────────────────────────────
// role -> preferred end of the plate: the battery at the back, the driver at the front
const PREFER = { battery: 1, power: 1, driver: -1, lego_motor: 1, imu: -1 };
export function envelope(id, env = null) {
  if (env && env[id]) return env[id];
  const c = CP[id];
  if (!c) throw new Error(`unknown component ${id}`);
  return [c.envelope[0], c.envelope[1], c.envelope[2] + (c.above || 0)];
}

// candidate boxes for one item among obstacles, in preference order
function candidates(item, ctx) {
  const { PX, PY, obs } = ctx;
  const [L, W, H] = envelope(item.id, ctx.env);
  const out = [];
  for (const rot of [0, 90]) {
    const w = rot ? W : L, h = rot ? L : W;
    if (w > PX + 1e-9 || h > PY + 1e-9) continue;
    const xs = new Set([0, PX - w, (PX - w) / 2]), ys = new Set([0, PY - h, (PY - h) / 2]);
    for (const o of obs) {
      xs.add(o.box[3] + CLEAR); xs.add(o.box[0] - CLEAR - w);
      ys.add(o.box[4] + CLEAR); ys.add(o.box[1] - CLEAR - h);
    }
    const okX = [...xs].map(r6).filter((x) => x >= -1e-9 && x <= PX - w + 1e-9);
    const okY = [...ys].map(r6).filter((y) => y >= -1e-9 && y <= PY - h + 1e-9);
    for (const z of [PT, PT + MOUNT.T]) {
      for (const x of okX) for (const y of okY) {
        const b = boxOf(x, y, z, x + w, y + h, z + H);
        if (valid(b, ctx)) out.push({ rot, box: b });
      }
    }
  }
  const pref = PREFER[item.role] || 1;
  const cy = PY / 2;
  out.sort((a, b) => a.box[2] - b.box[2]
    || pref * (a.box[0] - b.box[0]) || pref * (a.box[3] - b.box[3])
    || Math.abs((a.box[1] + a.box[4]) / 2 - cy) - Math.abs((b.box[1] + b.box[4]) / 2 - cy)
    || a.rot - b.rot || a.box[1] - b.box[1]);
  return out;
}

function valid(box, ctx) {
  for (const o of ctx.obs) if (collides(box, o.box, CLEAR)) return false;
  if (box[2] > PT + 1e-9) {                     // resting on a mount base: must overlap one
    if (!ctx.bases.some((b) => xyOverlap(box, b.box) && Math.abs(b.box[5] - box[2]) < 1e-6)) return false;
  }
  return true;
}

// depth-first: every item placed, or null. budget caps the nodes per call.
function place(items, ctx, budget) {
  if (!items.length) return [];
  const [first, ...rest] = items;
  for (const c of candidates(first, ctx)) {
    if (--budget.n < 0) return null;
    const sub = place(rest, { ...ctx, obs: [...ctx.obs, { id: first.id, bought: true, box: c.box }] }, budget);
    if (sub) return [{ ...first, rot: c.rot, box: c.box, on: c.box[2] > PT + 1e-9 ? "mount" : "plate" }, ...sub];
  }
  return null;
}

const labelOf = (id) => (CP[id] ? CP[id].label : id);

// ── layoutCar ───────────────────────────────────────────────────────────────────────
// -> { fits, why, kind: "car", plate, mounts, deck, items, unplaced, statics }
// items: [{ id, role, box, rot, on }]; unplaced: [{ id, role, why }] (drawn beside the car).
// pitches: post heights to try, in order (default: lowest first); env: {id: [L, W, H]} overrides
// a component's envelope (tools/layout_table.mjs asks "what size of power bank would fit");
// strict: only try every part on board (no partial layout with parts left beside the car).
const CACHE = new Map();
export function layoutCar(opts = {}) {
  const key = JSON.stringify(opts);
  if (!CACHE.has(key)) { if (CACHE.size > 200) CACHE.clear(); CACHE.set(key, carUncached(opts)); }
  return structuredClone(CACHE.get(key));
}
function carUncached({ plate, motors = "tt", driver = null, battery = null, power = null, lego = null, span = MIN_POST_SPAN, budget = 4000, pitches = null, env = null, strict = false } = {}) {
  const nx = plate.nx, ny = plate.ny, PX = PITCH * nx, PY = PITCH * ny;
  const want = [];
  if (motors === "lego") for (const id of lego || ["lego_double_motor"]) want.push({ id, role: "lego_motor" });
  if (driver) want.push({ id: driver, role: "driver" });
  if (battery) want.push({ id: battery, role: "battery" });
  if (power) want.push({ id: power, role: "power" });
  // try every item, then drop the power bank, then the battery, then the driver (never the motors)
  const dropOrder = ["power", "battery", "driver"];
  const subsets = [want];
  for (let k = 1; k <= (strict ? 0 : dropOrder.length); k++) {
    for (const drop of combos(dropOrder, k)) {
      const s = want.filter((it) => !drop.includes(it.role));
      if (s.length < want.length && !subsets.some((t) => t.length === s.length && t.every((x, i) => x === s[i]))) subsets.push(s);
    }
  }
  let best = null;
  for (const set of subsets) {
    const r = searchCar({ nx, ny, PX, PY, motors, items: set, span, budget, pitches, env });
    if (r) {
      const unplaced = want.filter((it) => !set.includes(it)).map((it) => ({ ...it, why: whyNot(it, { nx, ny, span, env }) }));
      best = { ...r, unplaced };
      break;
    }
  }
  if (!best) return { fits: false, kind: "car", plate: { nx, ny }, why: `jim's tray has no place for its 4 deck posts on a ${nx} x ${ny} plate`, items: [],
                      unplaced: want.map((it) => ({ ...it, why: `no room on a ${nx} x ${ny} plate` })) };
  best.fits = best.unplaced.length === 0;
  best.why = best.fits
    ? `${describeCar(best)}`
    : `${best.unplaced.map((u) => u.why).join("; ")}`;
  return best;
}

function* combos(arr, k, start = 0, acc = []) {
  if (acc.length === k) { yield acc; return; }
  for (let i = start; i < arr.length; i++) yield* combos(arr, k, i + 1, [...acc, arr[i]]);
}

function searchCar({ nx, ny, PX, PY, motors, items, span, budget, pitches, env }) {
  const area = (id) => { const [a, b] = envelope(id, env); return a * b; };
  const sorted = [...items].sort((a, b) => (a.role === "lego_motor" ? -1 : 0) - (b.role === "lego_motor" ? -1 : 0) || area(b.id) - area(a.id));
  const heights = pitches || Array.from({ length: POSTS.max - POSTS.min + 1 }, (_, k) => POSTS.min + k);
  const drives = motors === "tt" ? mountXs(PX).map((ox) => ttDrive(PX, PY, ox)) : [{ ox: null, obs: [], bases: [] }];
  if (!drives.length) return null;
  const rects = postRects(span), offs = trayOffsets(PX, PY);
  // a taller deck only loosens every rule, so if the tallest one fails, all do
  const tallest = Math.max(...heights);
  if (heights[0] !== tallest && !atHeight(tallest)) return null;
  for (const p of heights) {
    const got = atHeight(p);
    if (got) return got;
  }
  return null;
  function atHeight(p) {
    const z = PT + PITCH * p;
    for (const rect of rects) {
      for (const [oi, oj] of offs) {
        const posts = [[rect[0], rect[1]], [rect[2], rect[1]], [rect[0], rect[3]], [rect[2], rect[3]]]
          .map(([c, r]) => ({ tray: [c, r], plate: [c + oi, r + oj] }));
        if (!posts.every(({ plate: [i, j] }) => i >= 0 && j >= 0 && i < nx && j < ny)) continue;
        const tx = PITCH * oi, ty = PITCH * oj;
        const trayFoot = boxOf(tx, ty, z, tx + TRAY_W, ty + TRAY_H, z + TRAY_T);
        const postObs = posts.map(({ plate: [i, j] }) => ({ id: "deck post", group: "posts", box: postBox(i, j, z) }));
        for (const drive of drives) {
          // the tray's centre ahead of the axle (toward the caster), or the car tips backwards
          if (drive.axles && tx + TRAY_W / 2 <= Math.max(...drive.axles)) continue;
          // the drive's printed parts and motors must clear the posts, and the tray must clear them
          if (postObs.some((po) => drive.obs.some((o) => collides(po.box, o.box, pairClear(po, o))))) continue;
          if (drive.obs.some((o) => !o.wheel && xyOverlap(o.box, trayFoot) && o.box[5] > z - DECK_CLEAR + 1e-9)) continue;
          if (drive.obs.some((o) => o.wheel && collides(o.box, trayFoot, CLEAR))) continue;
          // one column for the deck (2 mm under the tray up past jim's top parts) and the USB-C
          // plug's room: a part under the tray stays 2 mm below it, one beside it may stand taller
          const dp = deckParts(tx, ty, z);
          const deckObs = [{ id: "deck", box: boxOf(tx, ty, z - DECK_CLEAR, tx + TRAY_W, ty + TRAY_H, dp.board.origin[2] + 12) },
                           { id: "usb-c plug room", bought: true, box: dp.usbKeepout }];
          const ctx = { PX, PY, obs: [...drive.obs, ...postObs, ...deckObs], bases: drive.bases, env };
          const got = place(sorted, ctx, { n: budget });
          if (!got) continue;
          return { kind: "car", plate: { nx, ny }, motors,
                   mounts: drive.ox == null ? null : { ox: drive.ox, rx: drive.rx, inset: drive.inset },
                   deck: { pitches: p, z, tray: [tx, ty], rect, offset: [oi, oj], posts },
                   items: got, statics: drive.obs };
        }
      }
    }
    return null;
  }
}

// why one item can't join the others on this plate (for the table and the AR label)
function whyNot(item, { nx, ny, span, env }) {
  const [L, W, H] = envelope(item.id, env);
  const name = labelOf(item.id);
  const rects = postRects(span);
  // inner clear space between the widest post rectangle's posts
  const inner = rects.length ? [(rects[0][2] - rects[0][0]) * PITCH - POST_SIDE - 2 * CLEAR, (rects[0][3] - rects[0][1]) * PITCH - POST_SIDE - 2 * CLEAR] : [0, 0];
  const lo = Math.min(L, W), hi = Math.max(L, W);
  if (H + PT + MOUNT.T + DECK_CLEAR > PT + PITCH * POSTS.max && H + PT + DECK_CLEAR > PT + PITCH * POSTS.max) {
    return `the ${name} (${H} mm tall) is taller than the highest deck allows`;
  }
  if (lo > inner[0] && lo > inner[1]) {
    return `the ${name} (${L} x ${W} mm) is too big to sit between the deck posts (at most ${r1(inner[0])} x ${r1(inner[1])} mm) `
      + `and the ${nx} x ${ny} plate has no room for it beside them`;
  }
  return `the ${name} (${L} x ${W} mm) doesn't fit beside the motors, the posts and the other parts on a ${nx} x ${ny} plate`;
}
const r1 = (v) => Math.round(v * 10) / 10;

function describeCar(L) {
  const where = L.items.map((it) => `${labelOf(it.id)} ${it.on === "mount" ? "on a mount base" : "on the plate"}`).join(", ");
  return `jim's tray on 4 deck posts (${L.deck.pitches} pitches)${where ? "; " + where : ""}`;
}

// ── stationary builds: jim's tray pinned flat on a base plate ───────────────────────
// The tray sits at the back of the plate (its USB-C edge over the plate's back edge),
// the power bank on the table behind it, past the USB-C plug's room.
function flatTray(PX, PY) {
  const offs = trayOffsets(PX, PY).filter(([oi]) => oi >= 0 && PITCH * oi + TRAY_W <= PX)
    .filter(([, oj]) => oj >= 0 && PITCH * oj + TRAY_H <= PY).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return offs.length ? offs[0] : null;
}
function benchPower(deck, power) {
  if (!power) return null;
  const [L, W, H] = envelope(power);
  const x1 = deck.usbKeepout[0] - CLEAR;                        // behind the plug's room
  const yc = (deck.usbKeepout[1] + deck.usbKeepout[4]) / 2;
  return { id: power, role: "power", rot: 90, on: "table", box: boxOf(x1 - W, yc - L / 2, -0, x1, yc + L / 2, H) };
}

// the IMU build: plate on the table, tray flat on it, the IMU board beside the tray
export function layoutImu({ plate, power = null, imu = "gy521" } = {}) {
  const PX = PITCH * plate.nx, PY = PITCH * plate.ny;
  const off = flatTray(PX, PY);
  if (!off) {
    const why = `a ${plate.nx} x ${plate.ny} plate is smaller than jim's tray (9 x 7 holes)`;
    return { fits: false, kind: "imu", plate, why, deck: null, items: [], unplaced: [{ id: imu, role: "imu", why }], statics: [] };
  }
  const [tx, ty] = off.map((o) => PITCH * o);
  const deck = deckParts(tx, ty, PT);
  const [L, W, H] = envelope(imu);
  const items = [];
  const unplaced = [];
  // beside the tray toward the front, then beside it in y
  const spots = [];
  for (const rot of [0, 90]) {
    const w = rot ? W : L, h = rot ? L : W;
    spots.push({ rot, box: boxOf(tx + TRAY_W + CLEAR, (PY - h) / 2, PT, tx + TRAY_W + CLEAR + w, (PY + h) / 2, PT + H) });
    spots.push({ rot, box: boxOf((PX - w) / 2, ty + TRAY_H + CLEAR, PT, (PX + w) / 2, ty + TRAY_H + CLEAR + h, PT + H) });
  }
  const spot = spots.find((s) => s.box[3] <= PX + 1e-9 && s.box[4] <= PY + 1e-9);
  if (spot) items.push({ id: imu, role: "imu", rot: spot.rot, on: "plate", box: spot.box });
  else unplaced.push({ id: imu, role: "imu", why: `no room for the ${labelOf(imu)} beside jim's tray` });
  const bank = benchPower(deck, power);
  if (bank) items.push(bank);
  return { fits: !unplaced.length, kind: "imu", plate, why: unplaced.length ? unplaced[0].why : "jim's tray pinned flat on the plate, the IMU beside it",
           deck: { pitches: 0, z: PT, tray: [tx, ty], posts: [], flat: true }, items, unplaced, statics: [] };
}

// the servo build: plate on the table, tray flat at the back; the servo stands on its own
// body (its mount screwed to the servo's ears) on the plate in front of the tray, or on
// the table past the plate's front edge when the plate has no room
export function servoParts(servo) {
  const S = SERVOS[servo];
  const { want: [L, W] } = buildPart("sg90_mount", { servo });
  const bodyH = servo === "mg996r" ? 42.9 : 22.7;
  const above = servo === "mg996r" ? 12 : 6;                    // body above the tabs
  const mountZ = bodyH - above - 2.5;                           // mount underside above the body bottom
  return { S, L, W, bodyH, above, mountZ };
}
// Deck posts that lift the servo mount so the servo body (it hangs mountZ below the mount)
// clears the plate by >= CLEAR: 2 pitches for an SG90 / MG90S, 4 for an MG996R.
export function servoPostPitches(servo) {
  return Math.max(POSTS.min, Math.ceil((servoParts(servo).mountZ + CLEAR) / PITCH));
}
// the arm's swing (+-45 degrees about the shaft, the arm centred on it) misses rect r in xy
function swingClear(shaft, rot, halfLen, r) {
  for (let deg = -45; deg <= 45; deg += 5) {
    const a = (rot + deg) * Math.PI / 180, ux = Math.cos(a), uy = Math.sin(a);
    for (let t = -halfLen; t <= halfLen; t += 2) {
      const x = shaft[0] + ux * t, y = shaft[1] + uy * t;
      if (x > r[0] - 4 && x < r[3] + 4 && y > r[1] - 4 && y < r[4] + 4) return false;   // the arm is 8 wide
    }
  }
  return true;
}
// The servo build: the plate on the table, jim's tray pinned flat at the back. With posts
// (the plan prints deck_post), the servo mount is pinned on 4 posts through its 4 Technic
// holes, as far forward as fits and with the arm's swing clear of jim's LED matrix.
// Without posts (or no room), the servo stands on its own body (the mount screwed to its
// ears) on the plate in front of the tray, or on the table past the plate's front edge.
export function layoutServo({ plate, servo = "sg90", power = null, posts = null, armPitches = 5 } = {}) {
  const PX = PITCH * plate.nx, PY = PITCH * plate.ny;
  const off = flatTray(PX, PY);
  const sp = servoParts(servo);
  if (!off) {
    // too small for jim's tray: the servo stands on the table in front of the plate
    return { fits: false, kind: "servo", plate, why: `a ${plate.nx} x ${plate.ny} plate is smaller than jim's tray (9 x 7 holes)`,
             deck: null, servo: { rot: 0, on: "table", x: PX + CLEAR + 10 + sp.L / 2, y: PY / 2, z: 0, w: sp.L, h: sp.W, servo, ...sp },
             items: [], unplaced: [], statics: [] };
  }
  const [tx, ty] = off.map((o) => PITCH * o);
  const deck = deckParts(tx, ty, PT);
  const S = sp.S, shaftX = S.body_l / 2 - (servo === "mg996r" ? 10 : 5.9), half = (16 * armPitches + 8) / 2;
  const trayFoot = boxOf(tx, ty, PT, tx + TRAY_W, ty + TRAY_H, PT + TRAY_TOP);
  let spot = null;
  if (posts) {
    const p = Math.max(posts, servoPostPitches(servo));
    const cands = [];
    for (const rot of [0, 90]) {
      const w = rot ? sp.W : sp.L, h = rot ? sp.L : sp.W;
      // a hole (+-(L/2 - 4), +-4) from the centre sits on a plate hole: the centre's offsets
      const ex = rot ? 4 : sp.L / 2 - 4, ey = rot ? sp.L / 2 - 4 : 4;
      for (let i = 0; i < plate.nx; i++) for (let j = 0; j < plate.ny; j++) {
        const cx = PITCH * i + 4 + ex, cy = PITCH * j + 4 + ey;
        const foot = boxOf(cx - w / 2, cy - h / 2, PT, cx + w / 2, cy + h / 2, PT + 1);
        if (foot[0] < -1e-9 || foot[1] < -1e-9 || foot[3] > PX + 1e-9 || foot[4] > PY + 1e-9) continue;
        if (over2(foot, trayFoot) > -CLEAR) continue;
        const holes = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b]) => [cx + a * ex, cy + b * ey]);
        if (!holes.every(([x, y]) => x > 0 && y > 0 && x < PX && y < PY)) continue;
        const shaft = rot ? [cx, cy + shaftX] : [cx + shaftX, cy];
        cands.push({ rot, on: "posts", x: cx, y: cy, z: PT + PITCH * p - sp.mountZ, w, h, pitches: p, holes,
                     ledClear: swingClear(shaft, rot, half, deck.led) });
      }
    }
    cands.sort((a, b) => Number(b.ledClear) - Number(a.ledClear) || b.x - a.x || Math.abs(a.y - PY / 2) - Math.abs(b.y - PY / 2) || a.rot - b.rot);
    spot = cands.find((c) => c.ledClear) || null;           // the arm never sweeps over jim's LED matrix
  }
  if (!spot) {
    for (const rot of [0, 90]) {
      const w = rot ? sp.W : sp.L, h = rot ? sp.L : sp.W;
      const x0 = tx + TRAY_W + CLEAR;
      if (x0 + w <= PX + 1e-9 && h <= PY + 1e-9) { spot = { rot, on: "plate", x: PX - w / 2, y: PY / 2, z: PT, w, h }; break; }
    }
  }
  if (!spot) spot = { rot: 0, on: "table", x: PX + CLEAR + 10 + sp.L / 2, y: PY / 2, z: 0, w: sp.L, h: sp.W };
  const items = [];
  const bank = benchPower(deck, power);
  if (bank) items.push(bank);
  const why = { posts: `jim's tray pinned flat at the back, the servo mount on 4 deck posts (${spot.pitches} pitches) in front of it`,
                plate: "jim's tray pinned flat at the back, the servo standing on its own body in front of it",
                table: "jim's tray pinned flat on the plate, the servo standing on the table in front of it (no room on the plate)" }[spot.on];
  return { fits: spot.on !== "table", kind: "servo", plate, why,
           deck: { pitches: 0, z: PT, tray: [tx, ty], posts: [], flat: true }, servo: { ...spot, servo, ...sp }, items, unplaced: [], statics: [] };
}
const over2 = (a, b) => Math.min(over(a, b, 0), over(a, b, 1));

// no base plate: jim's tray on the table (LEGO single motor, 1-motor DC, LEGO IMU)
export function layoutSolo() {
  return { fits: true, kind: "solo", plate: null, why: "jim's tray on the table", deck: { pitches: 0, z: 0, tray: [0, 0], posts: [], flat: true }, items: [], unplaced: [] };
}

// ── smallest plate ──────────────────────────────────────────────────────────────────
const PLATE = COMPONENTS.printed.chassis_plate.limits;
export function platesBySize() {
  const out = [];
  for (let nx = PLATE.nx.min; nx <= PLATE.nx.max; nx++) for (let ny = PLATE.ny.min; ny <= PLATE.ny.max; ny++) out.push({ nx, ny });
  return out.sort((a, b) => a.nx * a.ny - b.nx * b.ny || b.nx - a.nx);
}
// smallest {nx, ny} (by area, then the longer one) for which the layout fits with every
// part on board, or null when no chassis plate is big enough
export function minPlate(kind, opts = {}) {
  for (const plate of platesBySize()) {
    if (kind === "car" && (plate.nx * PITCH + 2 * MAX_OVERHANG < TRAY_W || plate.ny * PITCH + 2 * MAX_OVERHANG < TRAY_H)) continue;
    const L = kind === "car" ? layoutCar({ ...opts, plate, strict: true }) : kind === "servo" ? layoutServo({ ...opts, plate })
      : kind === "imu" ? layoutImu({ ...opts, plate }) : layoutSolo();
    if (L.fits) return plate;
  }
  return null;
}

export { clampParams };

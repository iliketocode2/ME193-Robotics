// Where the parts of a build go: the Stage 1 layout packer.
//
// Pure ES module, no DOM: assembly.js draws what this decides, tools/layout_table.mjs
// writes components.json "layouts" from minPlate(), and tests/test_ar.mjs checks both.
// G2 (the end of this file): layoutModules(plan) lays out a composed plan v2 from its
// modules' ports with a time-capped greedy packer; tests/test_layout_general.mjs checks it.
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
import COMPONENTS from "./components.js?v=cfb19cd18b";
import { TRAY, POST_SIDE, TT_AXIS_H, LEGO_PITCH, SERVOS, buildPart, clampParams } from "./stl.js?v=7";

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

// ── G2: the generic layout for plan v2 modules (writeup/PLAN_general.md G2.4) ───────
// layoutModules(plan) places every module of a composed plan (plan.modules, schema 2) on
// the mount port the board chose (module.port), on the plate the board chose
// (plan.layout.plate). The board decides the topology; this decides the millimetres.
// Greedy and deterministic, never a search: jim's deck is the first post rectangle and
// offset that fits (a few deck choices are tried while time is left), then each module
// takes the first candidate box that clears everything placed so far. A hard clock
// (budgetMs, default 300) stops it; whatever is left goes to `unplaced` with a reason.
// Same plate frame as the templates above (x to the front, y to the left, z up, mm).
const PORTS = COMPONENTS.ports || {};
const PHYS = COMPONENTS.defaults.physics || {};
const PLANNED = COMPONENTS.printed_planned || {};
const PRINTED = COMPONENTS.printed || {};
export const FLOOR_CLEAR = 3;               // line sensors ride >= 3 mm over the floor [Verify: TCRT5000 3-8 mm]
const GRID = 4;                             // candidate step for port placements (half a pitch)
const OFF_KINDS = new Set(["usb_supply", "bench_psu"]);   // never ride on a robot
const HEAVY = new Set(["battery", "lipo", "power_bank"]);

// orientations: rows of R (world = R local), all proper rotations
export const ORIENT = {
  flat0: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  flat90: [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
  face_front: [[0, 0, 1], [1, 0, 0], [0, 1, 0]],     // a board standing up, its top (+z) facing +x
  face_down: [[1, 0, 0], [0, -1, 0], [0, 0, -1]],    // a board upside down, its top facing the floor
};
const localBoxOf = (id) => {
  const c = CP[id];
  return [0, 0, -(c.below || 0), c.envelope[0], c.envelope[1], c.envelope[2] + (c.above || 0)];
};
// a component's box turned by `orient`: its size, and lo = the turned box's min corner
// (the component's own origin sits at -lo from the placed box's min corner)
export function orientedSize(id, orient = "flat0") {
  const R = ORIENT[orient], b = localBoxOf(id);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const x of [b[0], b[3]]) for (const y of [b[1], b[4]]) for (const z of [b[2], b[5]]) {
    for (let k = 0; k < 3; k++) { const v = R[k][0] * x + R[k][1] * y + R[k][2] * z; lo[k] = Math.min(lo[k], v); hi[k] = Math.max(hi[k], v); }
  }
  return { size: hi.map((v, k) => r6(v - lo[k])), lo };
}
const massOf = (id) => (CP[id] && CP[id].mass_g) || 0;
const printedMass = (name) => (PRINTED[name] && PRINTED[name].mass_g) || (PLANNED[name] && PLANNED[name].mass_g) || 0;

// a module's units: [{ slot, id }], one per piece (qty expanded)
export function unitsOf(m) {
  const out = [];
  if (m.component) for (let k = 0; k < (m.qty || 1); k++) out.push({ slot: null, id: m.component });
  for (const c of m.components || []) for (let k = 0; k < (c.qty || 1); k++) out.push({ slot: c.slot, id: c.component });
  return out.filter((u) => u.id && Object.hasOwn(CP, u.id) && CP[u.id].envelope);
}

// ── ports (G2.6) ─────────────────────────────────────────────────────────────────────
// portFrame(port, ctx) -> how a module on that port is placed, in the plate frame:
//   mode "free" (anywhere on the plate or a TT mount base), "front" (the front edge, sliding
//   out on its printed bracket), "under_front" (under the front edge, FLOOR_CLEAR over the
//   floor), "target" (nearest the target point: base.center), "corner" (legs), "tip" (the
//   parent's arm or pan-tilt tip), "upper" (the upper deck), "table" (off the robot)
export function portFrame(port, ctx) {
  const { PX, PY } = ctx;
  const label = (PORTS[port] && PORTS[port].label) || port;
  switch (port) {
    case "chassis.bottom": case "deck.side": return { mode: "free", z: PT, level: 0, label };
    case "chassis.front": return { mode: "front", z: PT, level: 0, label };
    case "chassis.front_under": return { mode: "under_front", z: FLOOR_CLEAR - ctx.underH, level: -1, label };
    case "chassis.corner": return { mode: "corner", z: PT, level: 0, label };
    case "base.center": {
      // the middle of the plate ahead of jim's deck (on a base the deck sits at the back)
      const x0 = ctx.deckFoot ? Math.min(ctx.deckFoot[3], PX - 16) : 0;
      return { mode: "target", z: PT, target: [(x0 + PX) / 2, PY / 2], level: 0, label };
    }
    case "deck.top": case "upper.top": return { mode: "upper", z: ctx.upper ? ctx.upper.top : null, level: 2, label };
    case "arm.tip": case "pan_tilt.top": return { mode: "tip", level: 2, label };
    case "off_robot": return { mode: "table", z: -ctx.underH, level: null, label };
    default: return { mode: "free", z: PT, level: 0, label };
  }
}

// ── the pieces a module is made of ───────────────────────────────────────────────────
// A module is one group: its own pieces may touch; every piece keeps CLEAR from another
// module's bought parts. A piece is bought (id) or printed (a planned part drawn as a box).
// at = offset of the piece's min corner from the module's anchor.
function piece(id, orient, at, extra = {}) {
  const { size } = orientedSize(id, orient);
  return { id, orient, size, at, bought: true, mass: massOf(id), ...extra };
}
function printedPiece(name, size, at, extra = {}) {
  return { id: null, printed: name, orient: "flat0", size, at, bought: false, mass: printedMass(name), ...extra };
}
// pieces stacked on one vertical axis (an arm, a pan-tilt): tip = the top centre
function column(parts) {
  const base = parts[0];
  const cx = base.size[0] / 2, cy = base.size[1] / 2;
  let z = 0;
  const pieces = [];
  for (const p of parts) {
    pieces.push({ ...p, at: [r6(cx - p.size[0] / 2), r6(cy - p.size[1] / 2), r6(z)] });
    z += p.size[2];
  }
  return { pieces, tip: [cx, cy, z] };
}
const servosOf = (m) => unitsOf(m).filter((u) => CP[u.id].kind === "servo");

// a module -> { shape, pieces, tip?, reach?, payload? }
function shapeOf(m) {
  const units = unitsOf(m);
  const p = m.params || {};
  switch (m.type) {
    case "sense_ultrasonic":
      return { shape: "one", pieces: units.slice(0, 1).map((u) => piece(u.id, "face_front", [0, 0, 0])) };
    case "line_array": {
      // the modules side by side along y, sensors down, held by the ir_sensor_bar
      let y = 0;
      const pieces = units.map((u) => { const pc = piece(u.id, "face_down", [0, y, 0]); y += pc.size[1] + CLEAR; return pc; });
      return { shape: "row", pieces };
    }
    case "pen_lift": {
      const sv = units.find((u) => CP[u.id].kind === "servo"), pen = units.find((u) => CP[u.id].kind === "pen");
      const pieces = [];
      if (pen) pieces.push(piece(pen.id, "flat0", [0, 0, 0]));
      const alts = [];
      for (const o of sv ? ["flat90", "flat0"] : [null]) {
        const set = [...pieces];
        if (o) { const s = piece(sv.id, o, [0, 0, 0]); s.at = [-(s.size[0] + CLEAR), 0, 0]; set.push(s); }
        alts.push(set);
      }
      return { shape: "pen", pieces: alts[0], alts };
    }
    case "arm_ndof": {
      // joints base (turntable), shoulder, elbow, wrist: the strongest servos first, as feasibility
      // orders them (a plan lists the units grouped by component, not by joint)
      // (components.js carries no mech data: a heavier hobby servo is the stronger one, SG90 < MG90S < MG996R)
      const torque = (u) => ((CP[u.id].mech || {}).torque_kgcm || [])[0] ?? CP[u.id].mass_g ?? 0;
      // plan v2 params.joints [{joint, component, index}] base -> tip is feasibility.py's own order;
      // without it (older plans), the strongest servos first
      const pj = Array.isArray(p.joints) ? p.joints.filter((j) => j && Object.hasOwn(CP, j.component)) : [];
      const sv = pj.length ? [...pj].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((j) => ({ slot: "servo", id: j.component, joint: j.joint }))
        : servosOf(m).map((u, k) => ({ u, k })).sort((a, b) => torque(b.u) - torque(a.u) || a.k - b.k).map((x) => x.u);
      if (!sv.length) return { shape: "none", pieces: [] };
      const link = p.link_mm || 50;
      const parts = [piece(sv[0].id, "flat0", null, sv[0].joint ? { joint: sv[0].joint } : {})];
      const moving = [];            // what swings out with the arm: servo k at joint k - 1, link k between joints
      for (let k = 1; k < sv.length; k++) {
        parts.push(piece(sv[k].id, "flat0", null, sv[k].joint ? { joint: sv[k].joint } : {}));
        moving.push({ mass: massOf(sv[k].id), r: (k - 1) * link });
        const lm = p.link_g || printedMass("arm_link");
        parts.push(printedPiece("arm_link", [16, 8, link], null, { mass: lm }));
        moving.push({ mass: lm, r: (k - 0.5) * link });
      }
      const col = column(parts), reach = (sv.length - 1) * link;
      // the swing (review G2): the arm turns +-90 degrees toward the front (+x) and reaches out to
      // `reach` above its shoulder: a keep-out box nothing else (jim's deck above all) may enter
      const ko = sweepBox({ kind: "arm", cx: col.tip[0], cy: col.tip[1], hx: parts[0].size[0] / 2, hy: parts[0].size[1] / 2,
                            reach, z0: parts[0].size[2], z1: col.tip[2] + reach });
      return { shape: "column", pieces: [...col.pieces, ko], tip: col.tip, reach, payload: p.payload_g || 0, moving };
    }
    case "pan_tilt": {
      const col = column(servosOf(m).map((u, k) => piece(u.id, k ? "flat90" : "flat0", null)));
      if (col.pieces.length < 2) return { shape: "column", ...col };
      // the head's swing: a cylinder around the pan axis above the pan servo (the head's half
      // diagonal, or the payload's offset), as a box
      const head = col.pieces.slice(1), cx = col.tip[0], cy = col.tip[1];
      const r = Math.max((m.params || {}).offset_mm || 0, ...head.map((q) => Math.hypot(q.size[0], q.size[1]) / 2)) + CLEAR;
      const ko = sweepBox({ kind: "pan", cx, cy, r, z0: col.pieces[0].size[2], z1: col.tip[2] + r });
      return { shape: "column", pieces: [...col.pieces, ko], tip: col.tip };
    }
    case "gripper": case "servo_joint": case "sense_color": case "sense_imu":
      return units.length ? { shape: "column", ...column(units.slice(0, 1).map((u) => piece(u.id, "flat0", null))) } : { shape: "none", pieces: [] };
    case "leg_2dof":
      return { shape: "legs", pieces: [], units, femur: p.femur_mm || 45, tibia: p.tibia_mm || 55 };
    default:
      // boards and packs, each its own free piece (xy_stepper2, servo_power, servo_board, drives)
      return { shape: "split", pieces: units.map((u) => piece(u.id, "flat0", [0, 0, 0], { slot: u.slot })) };
  }
}

// ── collisions ───────────────────────────────────────────────────────────────────────
// The work budget (review G2: results must not depend on the wall clock). WORK counts box tests
// and candidate positions; a layout stops at WORK.max (OPS_PER_MS x budgetMs, calibrated so that
// budgetMs of work is about budgetMs / 3 of Node time on the laptop, i.e. budgetMs on an iPhone
// ~3x slower). The wall clock is only an emergency abort at ABORT x budgetMs, and says so.
export const OPS_PER_MS = 2000;
export const ABORT = 10;
let WORK = null;
function hits(box, bought, group, obs) {
  if (WORK) WORK.n += obs.length;
  for (const o of obs) {
    if (group && o.group === group) continue;
    if (collides(box, o.box, bought || o.bought ? CLEAR : -TOUCH)) return o;
  }
  return null;
}
const insidePlate = (b, PX, PY) => b[0] >= -1e-9 && b[1] >= -1e-9 && b[3] <= PX + 1e-9 && b[4] <= PY + 1e-9;
const boxAt = (size, x, y, z) => boxOf(x, y, z, x + size[0], y + size[1], z + size[2]);
const ROT = { flat0: "flat90", flat90: "flat0" };
// a swing keep-out piece (relative to the module's anchor): an arm's half-disk toward the front
// (+x) out to its reach plus 8 mm for the link, from its shoulder up; a pan-tilt head's cylinder.
// Both as boxes; turning the module keeps an arm's swing toward the front.
function sweepBox(sw) {
  const size = sw.kind === "arm" ? [sw.hx + sw.reach + 8, 2 * (sw.reach + 8), sw.z1 - sw.z0] : [2 * sw.r, 2 * sw.r, sw.z1 - sw.z0];
  const at = sw.kind === "arm" ? [sw.cx - sw.hx, sw.cy - sw.reach - 8, sw.z0] : [sw.cx - sw.r, sw.cy - sw.r, sw.z0];
  return { keepout: true, sweep: sw, id: null, printed: sw.kind === "arm" ? "arm swing" : "pan-tilt swing", bought: false, mass: 0,
           orient: "flat0", size: size.map(r6), at: at.map(r6) };
}
// a quarter turn of a whole module about its anchor (pieces keep their relative layout)
const turn = (pc) => (pc.keepout ? sweepBox({ ...pc.sweep, cx: pc.sweep.cy, cy: pc.sweep.cx, hx: pc.sweep.hy, hy: pc.sweep.hx }) : {
  ...pc, orient: ROT[pc.orient] || pc.orient, size: ROT[pc.orient] ? [pc.size[1], pc.size[0], pc.size[2]] : pc.size,
                        at: pc.at ? [pc.at[1], pc.at[0], pc.at[2]] : pc.at });
const late = (c) => (WORK && WORK.n > WORK.max) || c.now() > c.deadline;
const outOfTime = (c) => (WORK && WORK.n > WORK.max ? `the layout's work budget (${c.budgetMs} ms on a phone) ran out`
  : `the layout was stopped after ${ABORT * c.budgetMs} ms of wall-clock time (the phone is busy)`);

// ── jim's deck: the first post rectangle and offset that fit (on a base: at the back) ──
// in the template search's order (post height, rectangle, tray offset, drive), at most `limit`
function deckChoices(c, drives, pitches, limit = 600) {
  const { PX, PY, nx, ny } = c;
  const rects = postRects(MIN_POST_SPAN), offs = trayOffsets(PX, PY);
  const midY = (PY - TRAY_H) / 2 / PITCH;
  if (c.kind !== "car") offs.sort((a, b) => a[0] - b[0] || Math.abs(a[1] - midY) - Math.abs(b[1] - midY) || a[1] - b[1]);
  const out = [];
  for (const p of pitches) {
    const z = PT + PITCH * p;
    for (const rect of rects) for (const [oi, oj] of offs) {
      const posts = [[rect[0], rect[1]], [rect[2], rect[1]], [rect[0], rect[3]], [rect[2], rect[3]]]
        .map(([cc, r]) => ({ tray: [cc, r], plate: [cc + oi, r + oj] }));
      if (!posts.every(({ plate: [i, j] }) => i >= 0 && j >= 0 && i < nx && j < ny)) continue;
      const tx = PITCH * oi, ty = PITCH * oj;
      const trayFoot = boxOf(tx, ty, z, tx + TRAY_W, ty + TRAY_H, z + TRAY_T);
      const postObs = posts.map(({ plate: [i, j] }, n) => ({ id: "deck post", group: `post ${n}`, box: postBox(i, j, z) }));
      for (const drive of drives) {
        if (drive.axles && tx + TRAY_W / 2 <= Math.max(...drive.axles)) continue;
        if (postObs.some((po) => drive.obs.some((o) => collides(po.box, o.box, pairClear(po, o))))) continue;
        if (drive.obs.some((o) => !o.wheel && xyOverlap(o.box, trayFoot) && o.box[5] > z - DECK_CLEAR + 1e-9)) continue;
        if (drive.obs.some((o) => o.wheel && collides(o.box, trayFoot, CLEAR))) continue;
        out.push({ pitches: p, z, tray: [tx, ty], rect, offset: [oi, oj], posts, postObs, trayFoot, drive });
        if (out.length >= limit) break;
      }
    }
  }
  // a car's deck as far forward as it goes (the drive pack then has the back of the plate,
  // over the mount bases, as in the template layouts); the template order breaks ties
  if (c.kind === "car") out.forEach((d, k) => { d.k = k; });
  if (c.kind === "car") out.sort((a, b) => a.pitches - b.pitches || b.tray[0] - a.tray[0] || a.k - b.k);
  return out;
}
function deckObstacles(d) {
  const dp = deckParts(d.tray[0], d.tray[1], d.z);
  const [tx, ty] = d.tray;
  return [...d.postObs,
    { id: "deck", group: "deck", box: boxOf(tx, ty, d.z - DECK_CLEAR, tx + TRAY_W, ty + TRAY_H, dp.board.origin[2] + 12) },
    { id: "usb-c plug room", group: "usb", bought: true, box: dp.usbKeepout },
    // jim's LED matrix stays in sight: nothing above it
    { id: "LED matrix view", group: "led", box: boxOf(dp.led[0], dp.led[1], dp.led[2], dp.led[3], dp.led[4], dp.led[5] + 1000) }];
}

// ── free pieces: the template packer's corner positions (battery back, driver front) ──
function freeSpots(pc, c, role) {
  const { PX, PY, obs } = c;
  const out = [];
  const pref = PREFER[role] || 1;
  for (const p of ROT[pc.orient] ? [pc, turn(pc)] : [pc]) {
    const [w, h] = p.size;
    if (w > PX + 1e-9 || h > PY + 1e-9) continue;
    const xs = new Set([0, PX - w, (PX - w) / 2]), ys = new Set([0, PY - h, (PY - h) / 2]);
    for (const o of obs) {
      if (o.box[5] < PT - 1e-9 || o.box[2] > PT + 200) continue;
      xs.add(o.box[3] + CLEAR); xs.add(o.box[0] - CLEAR - w); ys.add(o.box[4] + CLEAR); ys.add(o.box[1] - CLEAR - h);
    }
    const okX = [...xs].map(r6).filter((x) => x >= -1e-9 && x <= PX - w + 1e-9);
    const okY = [...ys].map(r6).filter((y) => y >= -1e-9 && y <= PY - h + 1e-9);
    for (const z of c.bases.length ? [PT, PT + MOUNT.T] : [PT]) for (const x of okX) for (const y of okY) out.push({ p, x, y, z });
  }
  if (WORK) WORK.n += out.length;
  const cy = PY / 2;
  // a pack prefers the TT mount bases at the back (where the template layouts put it), the rest the plate
  const zs = role === "battery" ? -1 : 1;
  out.sort((a, b) => zs * (a.z - b.z) || pref * (a.x - b.x) || pref * ((a.x + a.p.size[0]) - (b.x + b.p.size[0]))
    || Math.abs(a.y + a.p.size[1] / 2 - cy) - Math.abs(b.y + b.p.size[1] / 2 - cy) || (a.p.orient === b.p.orient ? 0 : a.p.orient === pc.orient ? -1 : 1) || a.y - b.y);
  return out;
}
function onBase(box, c) {
  if (box[2] <= PT + 1e-9) return true;
  return c.bases.some((b) => xyOverlap(box, b.box) && Math.abs(b.box[5] - box[2]) < 1e-6);
}
function roleOf(id, slot) {
  if (!id) return "printed";
  const k = CP[id].kind;
  if (["motor_driver", "servo_board", "stepper_driver", "switch", "bec"].includes(k)) return "driver";
  if (HEAVY.has(k)) return slot === "source" || k === "power_bank" ? "power" : "battery";
  if (k === "lego_motor" || k === "lego_double") return "lego_motor";
  return k;
}

// ── the greedy pass ──────────────────────────────────────────────────────────────────
function commit(c, group, pieces, m, on) {
  for (const pc of pieces) {
    if (pc.keepout) { c.obs.push({ id: pc.printed, group, keepout: true, box: pc.box }); c.keepouts.push({ module: m.id, id: pc.printed, box: pc.box }); continue; }
    c.items.push({ module: m.id, type: m.type, port: m.port, id: pc.id, printed: pc.printed || null, role: pc.role || roleOf(pc.id, pc.slot),
                   orient: pc.orient || "flat0", box: pc.box, on: pc.on || on, mass: pc.mass || 0, group, ...(pc.label ? { label: pc.label } : {}), ...(pc.joint ? { joint: pc.joint } : {}) });
    c.obs.push({ id: pc.id || pc.printed, group, bought: pc.bought, box: pc.box });
  }
}
// pieces at anchor (x, y, z), or null when one of them hits something
function tryAt(c, group, pieces, x, y, z, check) {
  const out = [];
  for (const pc of pieces) {
    const box = boxAt(pc.size, x + pc.at[0], y + pc.at[1], z + pc.at[2]);
    if ((check && !check(box)) || hits(box, pc.bought, group, c.obs)) return null;
    out.push({ ...pc, box });
  }
  return out;
}
function extentOf(pcs) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of pcs) if (!p.keepout) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p.at[k]); hi[k] = Math.max(hi[k], p.at[k] + p.size[k]); }
  return [...lo, ...hi];
}
// anchor y values that centre an extent [y0, y1] on the plate, then step outward
function centred(PY, y0, y1) {
  const mid = (PY - (y1 - y0)) / 2 - y0, out = [r6(mid)];
  for (let d = GRID; d <= PY; d += GRID) {
    if (mid - d + y0 >= -1e-9) out.push(r6(mid - d));
    if (mid + d + y1 <= PY + 1e-9) out.push(r6(mid + d));
  }
  return out;
}
function settle(c, group, got, m, on, shape, at, set) {
  got.forEach((p, k) => { if (k > 0 && shape.shape === "column") p.on = "stack"; });
  commit(c, group, got, m, on);
  if (shape.tip) {
    const e = extentOf(set);
    const tip = [at[0] + (e[0] + e[3]) / 2, at[1] + (e[1] + e[4]) / 2, at[2] + e[5]];
    c.tips[m.id] = tip;
    if (shape.reach != null) c.arms.push({ module: m.id, base: [tip[0], tip[1]], reach: shape.reach, payload: shape.payload, z: tip[2], moving: [...(shape.moving || [])] });
  }
  return { ok: true };
}

// the printed bracket that holds a part past the plate's front edge (the module's own printed
// part, e.g. ir_sensor_bar, sensor_mast), drawn as a box from the plate's front face out under
// (front) or over (under the plate) the part; left out when something else is in the way
function bracketFor(c, group, m, where) {
  const mine = c.items.filter((i) => i.group === group && i.id && i.box[3] > c.PX + 1e-9);
  if (!mine.length) return;
  const x1 = Math.max(...mine.map((i) => i.box[3])), y0 = Math.min(...mine.map((i) => i.box[1])), y1 = Math.max(...mine.map((i) => i.box[4]));
  const top = Math.max(...mine.map((i) => i.box[5]));
  const box = where === "under" ? boxOf(c.PX, y0, Math.min(top, PT - 2), x1, y1, PT) : boxOf(c.PX, y0, PT - 3, x1, y1, PT);
  if (box[5] - box[2] < 1e-6 || hits(box, false, group, c.obs)) return;
  const name = (m.parts || []).find((p) => Object.hasOwn(PLANNED, p) || Object.hasOwn(PRINTED, p)) || "bracket";
  commit(c, group, [{ id: null, printed: name, orient: "flat0", box, bought: false, mass: printedMass(name), on: "bracket" }], m, "bracket");
}
function placeModule(c, m, shape, groupName = null) {
  const fr = portFrame(m.port, c);
  const group = groupName || `mod ${m.id}`;
  const { PX, PY } = c;
  const fail = (why) => ({ ok: false, why });
  if (shape.shape === "none" || (shape.shape !== "legs" && !shape.pieces.length)) return { ok: true, empty: true };
  if (shape.shape === "split" && shape.pieces.length > 1 && fr.mode !== "free") {
    // separate boards on a placed port (two steppers and their drivers): one at a time, all or none
    // on the upper deck (a window in its middle) the pieces try columns first, then rows
    const before = { items: c.items.length, obs: c.obs.length, tips: { ...c.tips }, arms: c.arms.length };
    let last = null;
    for (const order of fr.mode === "upper" ? [0, 1] : [0]) {
      c.upperOrder = order;
      last = null;
      for (const [k, pc] of shape.pieces.entries()) {
        const r = placeModule(c, { ...m, id: m.id, _part: k }, { shape: "one", pieces: [pc] }, `${group} ${k + 1}`);
        if (!r.ok) {
          c.items.length = before.items; c.obs.length = before.obs; c.tips = before.tips; c.arms.length = before.arms;
          last = r;
          break;
        }
      }
      if (!last) break;
    }
    c.upperOrder = 0;
    return last || { ok: true };
  }
  const scan = (pcs, list, check, onOf, why) => {
    for (const [x, y, z] of list) {
      if (late(c)) return fail(outOfTime(c));
      const got = tryAt(c, group, pcs, x, y, z, check);
      if (got) return settle(c, group, got, m, onOf(x), shape, [x, y, z], pcs);
    }
    return fail(why);
  };
  const name = m.label || m.type.replace(/_/g, " ");
  if (fr.mode === "front") {
    // at the plate's front edge, sliding out past it on the module's printed bracket. A pen
    // stands past the edge with its tip on the paper (the table), its lift servo behind it.
    let last = null;
    for (const alt of shape.alts || [shape.pieces]) {
      const pcs = shape.shape === "pen" ? alt.map((p) => (CP[p.id]?.kind === "pen" ? { ...p, at: [0, 0, -(PT + c.underH)] } : p)) : alt;
      const e = extentOf(pcs), list = [];
      const xs = [];
      if (shape.shape !== "pen") for (let x = PX - e[3]; x < PX + CLEAR - e[0] - 1e-9; x += GRID) xs.push(r6(x));
      if (shape.shape === "pen") xs.push(r6(PX + CLEAR)); else xs.push(r6(PX + CLEAR - e[0]));
      for (const x of xs) for (const y of centred(PY, e[1], e[4])) list.push([x, y, fr.z]);
      last = scan(pcs, list, (b) => b[1] >= -1e-9 && b[4] <= PY + 1e-9 && b[0] >= -1e-9,
        (x) => (x + e[3] <= PX + 1e-9 ? "plate" : "bracket"), `no room for the ${name} at the front edge of the ${c.nx} x ${c.ny} plate`);
      if (last.ok) { bracketFor(c, group, m, "front"); return last; }
    }
    return last;
  }
  if (fr.mode === "under_front") {
    const pcs = shape.pieces, e = extentOf(pcs), list = [];
    for (let x = PX + CLEAR - e[0]; x <= PX + CLEAR + 16 - e[0] + 1e-9; x += GRID) for (const y of centred(PY, e[1], e[4])) list.push([x, y, fr.z - e[2]]);
    const r = scan(pcs, list, null, () => "bracket", `no room for the ${name} under the front edge`);
    if (r.ok) bracketFor(c, group, m, "under");
    return r;
  }
  if (fr.mode === "target") {
    const pcs = shape.pieces, turned = pcs.map(turn), cand = [];
    for (const set of [pcs, turned]) {
      const e = extentOf(set);
      for (let x = -e[0]; x + e[3] <= PX + 1e-9; x += GRID) for (let y = -e[1]; y + e[4] <= PY + 1e-9; y += GRID) {
        cand.push({ set, x, y, d: Math.hypot(x + (e[0] + e[3]) / 2 - fr.target[0], y + (e[1] + e[4]) / 2 - fr.target[1]) });
      }
    }
    cand.sort((a, b) => a.d - b.d || (a.set === pcs ? 0 : 1) - (b.set === pcs ? 0 : 1) || a.x - b.x || a.y - b.y);
    for (const k of cand) {
      if (late(c)) return fail(outOfTime(c));
      const got = tryAt(c, group, k.set, k.x, k.y, fr.z, (b) => b[2] > PT + 1e-9 || insidePlate(b, PX, PY));
      if (got) return settle(c, group, got, m, "plate", shape, [k.x, k.y, fr.z], k.set);
    }
    return fail(`no room for the ${name} on the ${c.nx} x ${c.ny} plate beside jim's deck and the other parts`);
  }
  if (fr.mode === "free") {
    // each piece on its own, by the template's packing rule
    const got = [];
    for (const pc of shape.pieces) {
      let hit = null;
      for (const s of freeSpots(pc, c, pc.role || roleOf(pc.id, pc.slot))) {
        if (late(c)) break;
        const box = boxAt(s.p.size, s.x, s.y, s.z);
        if (!onBase(box, c) || hits(box, true, null, c.obs)) continue;
        hit = { ...s.p, box, on: box[2] > PT + 1e-9 ? "mount" : "plate" };
        break;
      }
      if (!hit) {
        const gone = new Set(got.map((g) => g.box));
        c.obs = c.obs.filter((o) => !gone.has(o.box));
        c.items = c.items.filter((i) => !gone.has(i.box));
        return fail(late(c) ? outOfTime(c)
          : `the ${CP[pc.id].label} (${r1(pc.size[0])} x ${r1(pc.size[1])} mm) doesn't fit beside ${isCar(c) ? "the motors, " : ""}jim's deck and the other parts on a ${c.nx} x ${c.ny} plate`);
      }
      got.push(hit);
      commit(c, `${group} ${got.length}`, [hit], m, hit.on);
    }
    return { ok: true };
  }
  if (fr.mode === "corner") {
    // legs: at each plate corner a hip servo on the plate's side (its leg_hip bracket bolts to
    // the plate edge, its top flush with the plate top), the femur out sideways, the knee servo
    // at the femur's end and the tibia down to the floor
    const { units, femur, tibia } = shape;
    const sv = units.filter((u) => CP[u.id].kind === "servo");
    const n = Math.min(4, Math.max(1, Math.floor(sv.length / 2)));
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]];
    const all = [];
    for (let k = 0; k < n && sv.length; k++) {
      const [fx, fy] = corners[k], side = fy ? 1 : -1;
      const hip = piece(sv[2 * k].id, "flat0", null);
      const hx = fx ? PX - hip.size[0] : 0, hy = side < 0 ? -CLEAR - hip.size[1] : PY + CLEAR;
      const knee = piece((sv[2 * k + 1] || sv[2 * k]).id, "flat0", null);
      const kx = hx + hip.size[0] / 2 - knee.size[0] / 2;
      const fy0 = side < 0 ? hy - femur : hy + hip.size[1];
      const ky = side < 0 ? fy0 - CLEAR - knee.size[1] : fy0 + femur + CLEAR;
      const pcs = [{ ...hip, box: boxAt(hip.size, hx, hy, PT - hip.size[2]), on: "bracket" },
        { ...printedPiece("leg_hip", [8, femur, 4], null), box: boxAt([8, femur, 4], hx + hip.size[0] / 2 - 4, fy0, PT - 4), on: "leg" },
        { ...knee, box: boxAt(knee.size, kx, ky, PT - knee.size[2]), on: "leg" },
        { ...printedPiece("leg_link", [8, 8, tibia], null), box: boxAt([8, 8, tibia], kx + knee.size[0] / 2 - 4, ky + knee.size[1] / 2 - 4, PT - knee.size[2] - tibia), on: "leg", foot: true }];
      const g = `${group} leg ${k}`;
      const bad = pcs.find((p) => hits(p.box, p.bought, g, [...c.obs, ...all]));
      if (bad) {
        const gone = new Set(all.map((p) => p.box));
        c.obs = c.obs.filter((o) => !gone.has(o.box));
        c.items = c.items.filter((i) => !gone.has(i.box));
        return fail(`leg ${k + 1} has no room at its corner of the ${c.nx} x ${c.ny} plate (jim's deck posts or another part are there)`);
      }
      commit(c, g, pcs, m, "plate");
      all.push(...pcs.map((p) => ({ ...p, group: g })));
    }
    c.feet = all.filter((p) => p.foot).map((p) => [(p.box[0] + p.box[3]) / 2, (p.box[1] + p.box[4]) / 2]);
    return { ok: true };
  }
  if (fr.mode === "tip") {
    const par = c.tips[m.parent];
    if (!par) return fail(`its ${m.port === "arm.tip" ? "arm" : "pan-tilt"} has no place on the robot`);
    const pcs = shape.pieces, e = extentOf(pcs);
    const x = par[0] - (e[0] + e[3]) / 2, y = par[1] - (e[1] + e[4]) / 2;
    const pg = `mod ${m.parent}`, saved = c.obs;
    c.obs = saved.filter((o) => !(o.keepout && o.group === pg));
    const got = tryAt(c, group, pcs, x, y, par[2], null);
    c.obs = saved;
    if (!got) return fail(`something is in the way at the ${m.port.replace(/\..*/, "")} tip`);
    const arm = c.arms.find((a) => a.module === m.parent);
    if (arm) for (const q of got) arm.moving.push({ mass: q.mass || 0, r: arm.reach });
    return settle(c, group, got, m, "stack", shape, [x, y, par[2]], pcs);
  }
  if (fr.mode === "upper") {
    if (!c.upper) return fail("its port is the upper deck, and this build has none");
    const u = c.upper;
    // corner positions (the deck's edges and every obstacle's edge + CLEAR), bottom-left first
    const cand = [];
    for (const pcs of [shape.pieces, shape.pieces.map(turn)]) {
      const e = extentOf(pcs), w = e[3] - e[0], h = e[4] - e[1];
      const xs = new Set([u.x0, u.x1 - w]), ys = new Set([u.y0, u.y1 - h]);
      for (const o of c.obs) if (o.box[5] > u.top + 1e-9) { xs.add(o.box[3] + CLEAR); xs.add(o.box[0] - CLEAR - w); ys.add(o.box[4] + CLEAR); ys.add(o.box[1] - CLEAR - h); }
      for (const x of xs) for (const y of ys) if (x >= u.x0 - 1e-9 && x + w <= u.x1 + 1e-9 && y >= u.y0 - 1e-9 && y + h <= u.y1 + 1e-9) cand.push({ pcs, x: r6(x - e[0]), y: r6(y - e[1]), k: c.upperOrder ? y * 1e3 + x : x * 1e3 + y });
    }
    cand.sort((a, b) => a.k - b.k);
    for (const k of cand) {
      if (late(c)) return fail(outOfTime(c));
      const got = tryAt(c, group, k.pcs, k.x, k.y, u.top, null);
      if (got) return settle(c, group, got, m, "upper", shape, [k.x, k.y, u.top], k.pcs);
    }
    return fail(`no room for the ${name} on the upper deck`);
  }
  return fail(`no rule for port ${m.port}`);
}

// ── the upper deck (decision 6, Dec 9): a second plate on 4 posts over jim ──────────
// Over jim's deck first: an upper_plate (printed.upper_plate) on 4 posts that stand on plate
// holes outside jim's tray, either in front of and behind it or on both sides of it, with a
// window of whole grid cells over the LED matrix (+ fit.window_margin) so the matrix stays in
// sight; its underside clears jim's top parts (unoq.above) by fit.clear_above_jim and every
// part under it by DECK_CLEAR. A post taller than one deck_post (6 pitches) is two posts pinned
// end to end. Without jim's deck, or when no such rectangle is free, the old rule: a plate
// beside jim. -> { nx, ny, x0, y0, x1, y1, z, top, pitches, posts, postObs, over, window, pieces }
const UP = (PRINTED.upper_plate && PRINTED.upper_plate.fit) || { window_margin: 2, clear_above_jim: 2 };
const UPL = (PRINTED.upper_plate && PRINTED.upper_plate.limits) || { nx: { min: 8, max: 14 }, ny: { min: 6, max: 10 } };
export const UPPER_POST_MAX = 2 * COMPONENTS.printed.deck_post.limits.pitches.max;
// the window cells (plate grid) over the LED matrix of jim on a tray at plate cell (ti, tj) and height z
export function ledWindow(deck) {
  const dp = deckParts(deck.tray[0], deck.tray[1], deck.z), m = UP.window_margin ?? 2;
  const i0 = Math.floor((dp.led[0] - m) / PITCH + 1e-9), i1 = Math.ceil((dp.led[3] + m) / PITCH - 1e-9);
  const j0 = Math.floor((dp.led[1] - m) / PITCH + 1e-9), j1 = Math.ceil((dp.led[4] + m) / PITCH - 1e-9);
  return { i: i0, j: j0, nx: i1 - i0, ny: j1 - j0, box: [PITCH * i0, PITCH * j0, PITCH * i1, PITCH * j1], led: dp.led,
           jimTop: dp.board.origin[2] + CP.unoq.envelope[2] + (CP.unoq.above || 0) };
}
function upperOverJim(c) {
  const d = c.deck;
  if (!d) return null;
  const w = ledWindow(d);
  const ti0 = Math.round(d.tray[0] / PITCH), tj0 = Math.round(d.tray[1] / PITCH);
  const ti1 = ti0 + Math.ceil(TRAY_W / PITCH), tj1 = tj0 + Math.ceil(TRAY_H / PITCH);     // first cells past the tray
  const P = COMPONENTS.printed.deck_post.limits.pitches;
  const out = [];
  const range = (a, b) => { const r = []; for (let k = a; k <= b; k++) r.push(k); return r; };
  // rectangles of post cells (i0, j0)-(i1, j1): posts outside the tray, the window inside the plate
  const rects = [];
  for (const i0 of range(0, Math.min(w.i, c.nx - 1))) for (const i1 of range(Math.max(w.i + w.nx - 1, i0 + 1), c.nx - 1)) {
    for (const j0 of range(0, Math.min(w.j, c.ny - 1))) for (const j1 of range(Math.max(w.j + w.ny - 1, j0 + 1), c.ny - 1)) {
      const unx = i1 - i0 + 1, uny = j1 - j0 + 1;
      if (unx < UPL.nx.min || unx > UPL.nx.max || uny < UPL.ny.min || uny > UPL.ny.max) continue;
      const outside = (i, j) => i < ti0 || i >= ti1 || j < tj0 || j >= tj1;
      if (![[i0, j0], [i1, j0], [i0, j1], [i1, j1]].every(([i, j]) => outside(i, j))) continue;
      rects.push([i0, j0, i1, j1]);
    }
  }
  // the most room first, then the lowest corner
  rects.sort((a, b) => (b[2] - b[0] + 1) * (b[3] - b[1] + 1) - (a[2] - a[0] + 1) * (a[3] - a[1] + 1) || a[0] - b[0] || a[1] - b[1]);
  for (const [i0, j0, i1, j1] of rects) {
    if (late(c)) return null;
    const x0 = PITCH * i0, y0 = PITCH * j0, x1 = PITCH * (i1 + 1), y1 = PITCH * (j1 + 1);
    let under = Math.max(PT, w.jimTop + (UP.clear_above_jim ?? 2) - DECK_CLEAR);
    for (const o of c.obs) if (o.group !== "led" && o.box[0] < x1 && o.box[3] > x0 && o.box[1] < y1 && o.box[4] > y0 && o.box[2] >= PT - 1e-9 && o.box[5] < 500) under = Math.max(under, o.box[5]);
    const p = Math.max(P.min, Math.ceil((under + DECK_CLEAR - PT) / PITCH - 1e-9));
    if (p > UPPER_POST_MAX) continue;
    const z = PT + PITCH * p;
    const corners = [[i0, j0], [i1, j0], [i0, j1], [i1, j1]];
    const postObs = corners.map(([i, j], n) => ({ id: "upper deck post", group: `upper post ${n}`, box: postBox(i, j, z) }));
    if (postObs.some((po) => hits(po.box, false, po.group, c.obs))) continue;
    // the plate's solid parts around the window (the window itself stays open)
    const [wx0, wy0, wx1, wy1] = w.box, top = z + PT;
    const pieces = [[x0, y0, x1, wy0], [x0, wy1, x1, y1], [x0, wy0, wx0, wy1], [wx1, wy0, x1, wy1]]
      .filter(([a, b2, c2, d2]) => c2 - a > 1e-9 && d2 - b2 > 1e-9).map(([a, b2, c2, d2]) => boxOf(a, b2, z, c2, d2, top));
    if (pieces.some((pb) => hits(pb, false, "upper", c.obs.filter((o) => o.group !== "led")))) continue;
    return { nx: i1 - i0 + 1, ny: j1 - j0 + 1, x0, y0, x1, y1, z, top, pitches: p, posts: corners, postObs, over: true,
             window: { i: w.i - i0, j: w.j - j0, nx: w.nx, ny: w.ny, box: [wx0, wy0, z, wx1, wy1, top] }, pieces };
  }
  return null;
}
function upperDeck(c) {
  const over = upperOverJim(c);
  if (over) return over;
  const pol = (COMPONENTS.plate_policy || {}).upper || { min: [8, 6], max: [14, 10] };
  const tray = c.deckFoot;
  const P = COMPONENTS.printed.deck_post.limits.pitches;
  for (let unx = Math.min(pol.max[0], c.nx); unx >= pol.min[0]; unx--) for (let uny = Math.min(pol.max[1], c.ny); uny >= pol.min[1]; uny--) {
    for (let i0 = 0; i0 + unx <= c.nx; i0++) for (let j0 = 0; j0 + uny <= c.ny; j0++) {
      if (late(c)) return null;
      const x0 = PITCH * i0, y0 = PITCH * j0, x1 = x0 + PITCH * unx, y1 = y0 + PITCH * uny;
      if (tray && x0 < tray[3] + CLEAR && x1 > tray[0] - CLEAR && y0 < tray[4] + CLEAR && y1 > tray[1] - CLEAR) continue;
      let under = PT;
      for (const o of c.obs) if (o.box[0] < x1 && o.box[3] > x0 && o.box[1] < y1 && o.box[4] > y0 && o.box[2] >= PT - 1e-9 && o.box[5] < 500) under = Math.max(under, o.box[5]);
      const p = Math.max(P.min, Math.ceil((under + DECK_CLEAR - PT) / PITCH - 1e-9));
      if (p > P.max) continue;
      const z = PT + PITCH * p;
      const corners = [[i0, j0], [i0 + unx - 1, j0], [i0, j0 + uny - 1], [i0 + unx - 1, j0 + uny - 1]];
      const postObs = corners.map(([i, j], n) => ({ id: "upper deck post", group: `upper post ${n}`, box: postBox(i, j, z) }));
      if (postObs.some((po) => hits(po.box, false, po.group, c.obs))) continue;
      return { nx: unx, ny: uny, x0, y0, x1, y1, z, top: z + PT, pitches: p, posts: corners, postObs, over: false, window: null,
               pieces: [boxOf(x0, y0, z, x1, y1, z + PT)] };
    }
  }
  return null;
}

// ── stability (G2.4 step 5) ──────────────────────────────────────────────────────────
// The model (feasibility.py's tipping checks align with it):
//   masses: every part on the robot at its box centre (components' mass_g, printed parts'
//     mass_g, the plate, jim + tray + 4 posts, TT motors and wheels, the upper deck); parts
//     off the robot (table) don't count.
//   support: the floor contacts, plate frame xy: a TT car's two tyre contacts + the caster's
//     centre; a walker's 4 tibia feet; anything else the base plate's 4 corners. d_edge(P) is
//     the signed distance from P to the nearest edge of their convex hull (> 0 inside).
//   static: COM = sum(m_i p_i) / M; margin = d_edge(COM) > 0.
//   moving robots (car, LEGO car, walker): a_tip = g * margin / h_com >= tip_sf * accel
//     (h_com: the COM's height above the table; g, tip_sf, accel from defaults.physics).
//   arms: the arm stretches out flat at full reach in each of +x, -x, +y, -y (the same four
//     directions as feasibility.py; the swing keep-out only spans the front half, so -x is a
//     margin of safety). The base servo stays on the axis; every other servo k (k = 1..n-1, the
//     strongest first) moves to r = (k - 1) * link_mm, link k to r = (k - 0.5) * link_mm, the
//     gripper and the payload to r = reach = (n - 1) * link_mm, all from the arm's base axis;
//     COM_u = (sum(m_i p_i) + sum_moving m_j u r_j + payload (base + u reach)) / (M + payload);
//     arm_margin = min over u of d_edge(COM_u); it must be > 0 unless the base is clamped
//     (a repair or an assumption says so).
export function stability(items, support, { accel = PHYS.accel ?? 0.5, underH = 0, mobile = false, arms = [], clamped = false } = {}) {
  const g = PHYS.g ?? 9.81, sf = PHYS.tip_sf ?? 1.5;
  let m = 0, sx = 0, sy = 0, sz = 0;
  for (const it of items) {
    if (!it.mass || !it.box) continue;
    m += it.mass; sx += it.mass * (it.box[0] + it.box[3]) / 2; sy += it.mass * (it.box[1] + it.box[4]) / 2;
    sz += it.mass * ((it.box[2] + it.box[5]) / 2 + underH);
  }
  if (!m || support.length < 3) return { com: null, support, margin_mm: null, a_tip: null, ok: true, why: "nothing to tip" };
  const com = [sx / m, sy / m, sz / m];
  const marg = edgeMargin(support, com[0], com[1]);
  let worst = null;
  for (const a of arms) {
    const pay = a.payload || 0, M = m + pay;
    for (const [ux, uy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let ax = sx + pay * (a.base[0] + ux * a.reach), ay = sy + pay * (a.base[1] + uy * a.reach);
      for (const q of a.moving || []) { ax += q.mass * ux * q.r; ay += q.mass * uy * q.r; }
      const v = edgeMargin(support, ax / M, ay / M);
      if (worst == null || v < worst) worst = v;
    }
  }
  const aTip = g * Math.max(marg, 0) / Math.max(com[2], 1);           // mm / mm: m/s²
  const armOk = worst == null || worst > 0 || clamped;
  const ok = marg > 0 && (!mobile || aTip >= sf * accel) && armOk;
  const why = marg <= 0 ? "the centre of mass is outside the wheels, feet or base"
    : mobile && aTip < sf * accel ? `it tips at ${r1(aTip)} m/s² of braking, under ${sf} x ${accel}`
      : !armOk ? `the arm stretched out at full reach with its payload tips the base (${r1(-worst)} mm past the edge)`
        : worst != null && worst <= 0 ? "stable while the base is clamped to the desk (the payload at full reach would tip it)" : "stable";
  return { com: com.map(r1), support, mass_g: r1(m), margin_mm: r1(marg), arm_margin_mm: worst == null ? null : r1(worst), a_tip: r1(aTip),
           arms: Object.fromEntries(arms.map((a) => [a.module, a.base.map(r1)])), ok, why };
}
// signed distance from (x, y) to the nearest edge of the support's convex hull (> 0 inside)
function edgeMargin(poly, x, y) {
  const hull = convexHull(poly);
  let best = Infinity;
  for (let k = 0; k < hull.length; k++) {
    const [ax, ay] = hull[k], [bx, by] = hull[(k + 1) % hull.length];
    const ex = bx - ax, ey = by - ay, L = Math.hypot(ex, ey) || 1;
    best = Math.min(best, (ex * (y - ay) - ey * (x - ax)) / L);
  }
  return best;
}
function convexHull(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], hi = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of [...p].reverse()) { while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}

// ── layoutModules (G2.4) ─────────────────────────────────────────────────────────────
// The layouts row a plan's key stands for. arch:<archetype>:<driver>:<pack> uses the template
// car's row car_tt_<driver>_<pack> (same drive, deck and plate) until the table has arch rows.
export function tableRow(key, table = COMPONENTS.layouts) {
  if (!key || !table) return null;
  if (Object.hasOwn(table, key)) return { key, row: table[key] };
  const m = /^arch:[^:]+:([^:]+):([^:]+)$/.exec(key);
  if (!m) return null;
  for (const k of [`car_tt_${m[1]}_${m[2]}`, `car_tt_${m[1]}`]) if (Object.hasOwn(table, k)) return { key: k, row: table[k] };
  // a driver the table has no row for: the first fitting row with the same pack whose driver
  // covers this one's footprint (unoq_app/python/layout_hint.py table_row, the same rule)
  for (const [k, row] of Object.entries(table)) {
    if (row.kind === "car" && row.motors === "tt" && row.fit && row.battery === m[2] && k === `car_tt_${row.driver}_${m[2]}` && covers(row.driver, m[1])) {
      return { key: k, row };
    }
  }
  return null;
}
// big's footprint holds small's, turned either way, and is at least as tall
export function covers(big, small) {
  if (!Object.hasOwn(CP, big) || !Object.hasOwn(CP, small)) return false;
  const b = CP[big].envelope.slice(0, 2).sort((x, y) => x - y), sm = CP[small].envelope.slice(0, 2).sort((x, y) => x - y);
  return sm[0] <= b[0] && sm[1] <= b[1] && CP[small].envelope[2] <= CP[big].envelope[2];
}
// modules that are the plate, the deck or the drive statics (no pieces of their own)
const SKIP = new Set(["chassis_car", "chassis_base", "core_unoq", "upper_deck", "caster"]);
// fixed-port modules, in placement order
const FIXED_ORDER = ["leg_2dof", "line_array", "sense_ultrasonic", "pen_lift", "arm_ndof", "pan_tilt", "servo_joint", "sense_color",
                     "gripper", "phone_camera"];
const isCar = (c) => c.kind === "car";

// plan (schema 2, plan.modules) -> { fits, kind: "composed", base: car|lego_car|walker|base, plate,
//   underH, mounts, deck, upper, decks, items, unplaced, placements, statics, stability, ms, key, table, why }
// items: [{ module, type, port, id (component) | printed (part name), role, orient, box, on, mass, group }],
//   on: plate | mount (a TT mount base) | stack (on its own module's piece) | bracket (held past the
//   plate edge by its printed bracket) | leg | upper | table (off the robot, with why)
// unplaced: [{ module, id, role, why }]; placements: { module id: { port, on, used? } | null }.
// null when the plan has no modules (assembly.js then uses the template path).
export function layoutModules(plan, { budgetMs = 300, table = COMPONENTS.layouts, now = () => performance.now() } = {}) {
  const t0 = now();
  const mods = Array.isArray(plan?.modules) ? plan.modules.filter((m) => m && typeof m === "object" && typeof m.type === "string") : [];
  if (!mods.length) return null;
  const root = mods.find((m) => m.type === "chassis_car" || m.type === "chassis_base");
  const pol = COMPONENTS.plate_policy || {};
  const asked = plan.layout && Array.isArray(plan.layout.plate) && plan.layout.plate.length === 2 ? plan.layout.plate : null;
  // no plate in the plan: plan_v2.layout_fallback's rule (a car's policy plate, else the base's own, else the servo template's)
  const want = asked || (root?.type === "chassis_car" ? pol.car?.min : root?.params?.plate || COMPONENTS.layouts?.servo?.plate) || [14, 8];
  // never bigger than plate_policy allows (a car's, else a base's max): the board's plate is inside it;
  // anything else is clamped and said (review G2: a 60 x 60 plate took seconds)
  const cap = (root?.type === "chassis_car" ? pol.car?.max : pol.base?.max) || [16, 12];
  const w0 = [Math.round(Number(want[0]) || 0), Math.round(Number(want[1]) || 0)];
  const nx = Math.min(cap[0], Math.max(1, w0[0])), ny = Math.min(cap[1], Math.max(1, w0[1])), PX = PITCH * nx, PY = PITCH * ny;
  const clamped = nx !== w0[0] || ny !== w0[1] ? `the plan's ${want[0]} x ${want[1]} plate is outside plate_policy; laid out on ${nx} x ${ny}` : null;
  const tt = mods.find((m) => m.type === "drive_diff2" && unitsOf(m).some((u) => CP[u.id].kind === "dc_motor"));
  const lego = mods.find((m) => m.type === "drive_lego");
  const legs = mods.find((m) => m.type === "leg_2dof");
  const kind = tt ? "car" : lego ? "lego_car" : legs ? "walker" : "base";
  // a walker stands on its tibias, hung under the knee servos (their tops flush with the plate top)
  const legServo = legs ? unitsOf(legs).find((u) => CP[u.id].kind === "servo") : null;
  const underH = tt ? WHEEL.d / 2 - (PT + TT_AXIS_H) : legs ? ((legs.params || {}).tibia_mm || 55) + (legServo ? orientedSize(legServo.id).size[2] - PT : 0) : 0;
  const hit = tableRow(plan.layout?.key, table);
  const P = COMPONENTS.printed.deck_post.limits.pitches;
  const first = hit?.row?.deck_pitches || COMPONENTS.defaults.deck_posts_pitches || 4;
  const pitches = [first, ...Array.from({ length: P.max - P.min + 1 }, (_, k) => P.min + k).filter((p) => p !== first)];
  const base = { PX, PY, nx, ny, kind, underH, budgetMs, now, deadline: t0 + ABORT * budgetMs };
  const outer = WORK;
  WORK = { n: 0, max: OPS_PER_MS * budgetMs };
  try {
  const drives = tt ? mountXs(PX).map((ox) => ttDrive(PX, PY, ox)) : [{ ox: null, obs: [], bases: [] }];
  const caster = tt ? [{ id: "caster", group: "caster", bought: true, box: casterBox(PX, PY) }] : [];
  // deck choices: the layouts row's own deck first (row.deck [pitches, c1, r1, c2, r2, oi, oj, ox]:
  // the template car's deck from the offline search, tools/layout_table.mjs), then the template order. A deck
  // where the car's boards and packs don't all fit one quick first-fit pass is skipped; at most
  // MAX_TRIES full greedy passes and MAX_QUICK quick passes: counts, never the clock.
  const firstPcs = carPieces(mods, kind);
  let best = null, tries = 0, quick = 0;
  const decks = deckChoices(base, drives, pitches);
  const twoDecks = (plan.layout?.decks || 1) >= 2 || mods.some((m) => m.type === "upper_deck");
  const dk = (twoDecks && hit?.row?.deck2) || hit?.row?.deck;
  const hint = Array.isArray(dk) && dk.length === 8 ? { pitches: dk[0], rect: dk.slice(1, 5), offset: dk.slice(5, 7), ox: dk[7] } : null;
  if (hint) {
    const k = decks.findIndex((d) => d.pitches === (hint.pitches ?? first) && String(d.rect) === String(hint.rect) && String(d.offset) === String(hint.offset)
      && (d.drive.ox == null || d.drive.ox === hint.ox));
    if (k > 0) decks.unshift(...decks.splice(k, 1));
    if (k >= 0) decks[0].hinted = true;
  }
  for (const d of decks) {
    if (tries >= MAX_TRIES || quick >= MAX_QUICK || WORK.n > WORK.max / 2) break;
    if (!d.hinted && firstPcs.length) {
      quick++;
      if (!quickFit(firstPcs, { ...base, drive: d.drive, deck: d, caster })) continue;
    }
    tries++;
    const r = greedy({ ...base, drive: d.drive, deck: d, caster }, mods, plan);
    if (!best || r.unplaced.length < best.unplaced.length) best = r;
    if (!r.unplaced.length) break;
  }
  // no deck fits this plate: jim beside the robot (flagged), the rest packed anyway
  if (!best && decks.length) best = greedy({ ...base, drive: decks[0].drive, deck: decks[0], caster }, mods, plan);
  if (!best) best = greedy({ ...base, drive: drives[0] || { ox: null, obs: [], bases: [] }, deck: null, caster }, mods, plan);
  best.ms = r1(now() - t0);
  best.work = WORK.n;
  best.key = plan.layout?.key || null;
  best.table = hit ? hit.key : null;
  if (clamped) best.why = `${clamped}; ${best.why}`;
  best.plateNote = clamped;
  return best;
  } finally { WORK = outer; }
}

// Offline (tools/layout_table.mjs, no budget): the first deck, in the template search's order,
// where a TT car's driver, pack and power bank all fit AND an upper deck can stand over jim with
// its LED window (decision 6): [pitches, c1, r1, c2, r2, oi, oj, ox], or null. Layouts rows carry it
// as "deck2"; a composed car that asks for 2 decks starts from it.
export function carDeck2({ plate, driver, battery, power }) {
  const [nx, ny] = plate, PX = PITCH * nx, PY = PITCH * ny;
  const mods = [{ id: "c", type: "chassis_car" }, { id: "j", type: "core_unoq", port: "deck.top", component: "unoq", qty: 1 },
    { id: "d", type: "drive_diff2", port: "chassis.bottom", components: [{ slot: "motor", component: "tt_motor", qty: 2 },
      { slot: "driver", component: driver, qty: 1 }, { slot: "wheel", component: "tt_wheel", qty: 2 }, { slot: "pack", component: battery, qty: 1 }] },
    { id: "k", type: "caster", port: "chassis.bottom", component: "ball_caster_half_inch", qty: 1 },
    ...(power ? [{ id: "p", type: "power_jim", port: "deck.side", component: power, qty: 1 }] : []),
    { id: "u", type: "upper_deck", port: "deck.top" }];
  const plan = { modules: mods, layout: { plate, decks: 2 } };
  const P = COMPONENTS.printed.deck_post.limits.pitches;
  const pitches = Array.from({ length: P.max - P.min + 1 }, (_, k) => P.min + k);
  const base = { PX, PY, nx, ny, kind: "car", underH: WHEEL.d / 2 - (PT + TT_AXIS_H), budgetMs: 1e9, now: () => 0, deadline: Infinity };
  const drives = mountXs(PX).map((ox) => ttDrive(PX, PY, ox));
  const caster = [{ id: "caster", group: "caster", bought: true, box: casterBox(PX, PY) }];
  const outer = WORK;
  WORK = null;
  try {
    for (const d of deckChoices(base, drives, pitches, 100000)) {
      const r = greedy({ ...base, drive: d.drive, deck: d, caster }, mods, plan);
      if (r.fits && r.upper && r.upper.over) return [d.pitches, ...d.rect, ...d.offset, d.drive.ox];
    }
    return null;
  } finally { WORK = outer; }
}

function greedy(ctx, mods, plan) {
  const { PX, PY, drive, deck } = ctx;
  const c = { ...ctx, items: [], obs: [], unplaced: [], placements: {}, tips: {}, arms: [], feet: null, upper: null, bases: drive.bases || [], keepouts: [] };
  c.obs.push(...drive.obs.map((o) => ({ ...o, group: o.group || o.id })), ...ctx.caster);
  if (deck) { c.obs.push(...deckObstacles(deck)); c.deckFoot = deck.trayFoot; }
  for (const m of mods) {
    if (m.type === "core_unoq") {
      c.placements[m.id] = deck ? { port: m.port, on: "deck" } : null;
      if (!deck) c.unplaced.push({ module: m.id, id: "unoq", role: "board", why: `jim's tray has no place for its 4 deck posts on a ${c.nx} x ${c.ny} plate` });
    } else if (m.type === "caster") c.placements[m.id] = { port: m.port, on: isCar(c) ? "plate" : "none" };
    else if (m.type === "chassis_car" || m.type === "chassis_base") c.placements[m.id] = { port: null, on: "table" };
  }
  // order: (car) the drive's boards and jim's power first, as the template car packs them;
  // then the fixed ports; then the other boards and packs, biggest first
  const off = [], fixed = [], free = [], first = [];
  for (const m of mods) {
    if (SKIP.has(m.type)) continue;
    const units = unitsOf(m);
    if (m.port === "off_robot" || (units.length && units.every((u) => OFF_KINDS.has(CP[u.id].kind)))) off.push(m);
    else if (m.type === "drive_diff2" || m.type === "drive_lego" || m.type === "power_jim") first.push(m);
    else if (FIXED_ORDER.includes(m.type)) fixed.push(m);
    else free.push(m);
  }
  fixed.sort((a, b) => FIXED_ORDER.indexOf(a.type) - FIXED_ORDER.indexOf(b.type));
  const area = (m) => unitsOf(m).reduce((s, u) => s + CP[u.id].envelope[0] * CP[u.id].envelope[1], 0);
  free.sort((a, b) => area(b) - area(a));
  const carLike = c.kind === "car" || c.kind === "lego_car";
  const order = carLike ? [...fixed, ...free] : [...fixed, ...first, ...free];
  const left = [];
  if (carLike) {
    // the template car's rule: the LEGO motors, then every board and pack biggest first, each on its own
    const pcs = [];
    for (const m of first) for (const pc of drivePieces(m, c).pieces) pcs.push({ m, pc });
    const a = (p) => (p.pc.role === "lego_motor" ? 1e9 : 0) + p.pc.size[0] * p.pc.size[1];
    pcs.sort((p, q) => a(q) - a(p));
    const bad = new Map();
    // a short depth-first pass first (at most DFS_NODES placements tried), as the template does
    const all = dfsFirst(c, pcs, { n: DFS_NODES });
    if (all) {
      all.forEach((hit, k) => commit(c, `mod ${pcs[k].m.id} ${k + 1}`, [hit], pcs[k].m, hit.on));
      pcs.length = 0;
    }
    for (const { m, pc } of pcs) {
      const r = late(c) ? { ok: false, why: outOfTime(c) } : placeModule(c, m, { shape: "split", pieces: [pc] });
      if (!r.ok) { bad.set(m.id, bad.get(m.id) || r.why); c.unplaced.push({ module: m.id, id: pc.id, role: pc.role || roleOf(pc.id, pc.slot), why: r.why }); }
    }
    for (const m of first) c.placements[m.id] = bad.has(m.id) ? null : { port: m.port, on: "robot" };
  }
  // the upper deck (plan.layout.decks >= 2 or an upper_deck module), before the other modules
  // so its posts find room: over jim with its LED window, else beside jim
  const wantUpper = (plan.layout?.decks || 1) >= 2 || mods.some((m) => m.type === "upper_deck");
  const um = mods.find((m) => m.type === "upper_deck");
  if (wantUpper && !late(c)) c.upper = upperDeck(c);
  if (c.upper) {
    // the posts, the plate (2 mm of air under it), and nothing over the LED window
    c.obs.push(...c.upper.postObs, ...c.upper.pieces.map((box) => ({ id: "upper plate", group: "upper", box: [box[0], box[1], box[2] - DECK_CLEAR, box[3], box[4], box[5]] })));
    if (c.upper.window) { const wb = c.upper.window.box; c.obs.push({ id: "LED window view", group: "led", box: boxOf(wb[0], wb[1], wb[2], wb[3], wb[4], wb[5] + 1000) }); }
  }
  for (const m of order) {
    if (late(c)) { left.push({ m, why: outOfTime(c) }); continue; }
    const shape = drivePieces(m, c) || shapeOf(m);
    const r = placeModule(c, m, shape);
    if (r.ok) c.placements[m.id] = { port: m.port, on: r.empty ? "none" : "robot" };
    else left.push({ m, why: r.why, shape });
  }
  // what didn't fit the plate tries the upper deck
  if (c.upper) {
    if (um) c.placements[um.id] = { port: um.port, on: "deck" };
    for (const l of left.splice(0)) {
      if (late(c)) { left.push(l); continue; }
      const shape = l.shape && l.shape.shape !== "legs" ? l.shape : null;
      const r = shape ? placeModule(c, { ...l.m, port: "upper.top" }, shape) : { ok: false, why: "" };
      if (r.ok) c.placements[l.m.id] = { port: l.m.port, used: "upper.top", on: "upper" };
      else left.push({ m: l.m, why: r.why ? `${l.why}; ${r.why}` : l.why });
    }
  } else if (um) {
    c.placements[um.id] = null;
    c.unplaced.push({ module: um.id, id: null, role: "printed", why: wantUpper && late(c) ? outOfTime(c)
      : "no room for an upper deck beside jim's deck (jim's LED matrix stays uncovered)" });
  }
  for (const { m, why } of left) {
    c.placements[m.id] = null;
    const units = unitsOf(m);
    if (!units.length) c.unplaced.push({ module: m.id, id: null, role: m.type, why });
    for (const u of units) c.unplaced.push({ module: m.id, id: u.id, role: roleOf(u.id, u.slot), why });
  }
  // off the robot: on the table along its right side (-y), clear of everything on it
  let yMin = 0;
  for (const o of c.obs) if (o.box[5] > -c.underH) yMin = Math.min(yMin, o.box[1]);
  let x = 0;
  for (const m of off) {
    for (const u of unitsOf(m)) {
      const s = orientedSize(u.id, "flat0").size;
      c.items.push({ module: m.id, type: m.type, port: m.port, id: u.id, printed: null, role: roleOf(u.id, u.slot), orient: "flat0",
                     box: boxAt(s, x, yMin - 20 - s[1], -c.underH), on: "table", mass: 0, group: `mod ${m.id}`,
                     why: m.port === "off_robot" ? (PORTS.off_robot?.label || "beside the robot") : "it plugs into the wall, beside the robot" });
      x += s[0] + 10;
    }
    c.placements[m.id] = { port: m.port, on: "table" };
  }
  // stability: everything on the robot; support from the wheels and the caster, the feet, or the base
  const massItems = c.items.filter((it) => it.on !== "table").slice();
  massItems.push({ box: boxOf(0, 0, 0, PX, PY, PT), mass: printedMass(c.nx > 14 || c.ny > 10 ? "base_plate" : "chassis_plate") });
  if (deck) {
    const dp = deckParts(deck.tray[0], deck.tray[1], deck.z);
    massItems.push({ box: dp.parts.find((p) => p.id === "unoq").box, mass: massOf("unoq") + printedMass("unoq_tray") + 4 * printedMass("deck_post") });
  }
  if (c.upper) {
    const u = c.upper;
    massItems.push({ box: boxOf(u.x0, u.y0, u.z, u.x1, u.y1, u.top), mass: printedMass("upper_plate") + 4 * printedMass("deck_post") * u.pitches / 4 });
  }
  for (const o of drive.obs) {
    if (/TT motor$/.test(o.id)) massItems.push({ box: o.box, mass: massOf("tt_motor") });
    if (o.wheel) massItems.push({ box: o.box, mass: massOf("tt_wheel") });
  }
  let support;
  if (isCar(c)) {
    const cb = casterBox(PX, PY);
    support = drive.obs.filter((o) => o.wheel).map((o) => [(o.box[0] + o.box[3]) / 2, (o.box[1] + o.box[4]) / 2]);
    support.push([(cb[0] + cb[3]) / 2, (cb[1] + cb[4]) / 2]);
  } else if (c.feet && c.feet.length >= 3) support = c.feet;
  else support = [[0, 0], [PX, 0], [PX, PY], [0, PY]];
  const clamped = (plan.repairs || []).some((r) => r && (r.clamped || /clamp/.test(String(r.did || ""))))
    || (plan.design?.assumptions || []).some((a) => /clamped/.test(String(a)));
  const st = stability(massItems, support, { underH: c.underH, mobile: c.kind !== "base", arms: c.arms, clamped });
  return {
    fits: !c.unplaced.length, kind: "composed", base: c.kind, plate: { nx: c.nx, ny: c.ny }, underH: r6(c.underH), motors: isCar(c) ? "tt" : null,
    mounts: isCar(c) ? { ox: drive.ox, rx: drive.rx, inset: drive.inset } : null,
    deck: deck ? { pitches: deck.pitches, z: deck.z, tray: deck.tray, rect: deck.rect, offset: deck.offset, posts: deck.posts } : null,
    upper: c.upper ? { nx: c.upper.nx, ny: c.upper.ny, x0: c.upper.x0, y0: c.upper.y0, z: c.upper.z, top: c.upper.top, pitches: c.upper.pitches,
                       posts: c.upper.posts, over: c.upper.over, window: c.upper.window, pieces: c.upper.pieces } : null,
    decks: [{ level: 0, z: PT, kind: "plate" }, ...(deck ? [{ level: 1, z: deck.z, kind: "tray" }] : []), ...(c.upper ? [{ level: 2, z: c.upper.z, kind: "upper" }] : [])],
    items: c.items, unplaced: c.unplaced, placements: c.placements, statics: drive.obs, stability: st, keepouts: c.keepouts,
    why: !c.unplaced.length ? "every module has its place" : [...new Set(c.unplaced.map((u) => u.why))].join("; "),
  };
}
const MAX_TRIES = 6, MAX_QUICK = 120;
// a car's boards and packs (the drive's driver and pack, jim's power), biggest first
function carPieces(mods, kind) {
  if (kind !== "car" && kind !== "lego_car") return [];
  const out = [];
  for (const m of mods) if (["drive_diff2", "drive_lego", "power_jim"].includes(m.type) && m.port !== "off_robot") {
    for (const u of unitsOf(m)) {
      const k = CP[u.id].kind;
      if (["dc_motor", "wheel"].includes(k) || OFF_KINDS.has(k)) continue;
      out.push(piece(u.id, "flat0", [0, 0, 0], { slot: m.type === "power_jim" ? "source" : u.slot, role: m.type === "drive_lego" ? "lego_motor" : undefined }));
    }
  }
  const a = (p) => (p.role === "lego_motor" ? 1e9 : 0) + p.size[0] * p.size[1];
  return out.sort((p, q) => a(q) - a(p));
}
// do all of them fit, each at its first free spot (no backtracking), with this drive and deck?
function quickFit(pcs, ctx) {
  const obs = [...ctx.drive.obs, ...ctx.caster, ...deckObstacles(ctx.deck)];
  const c = { ...ctx, obs, bases: ctx.drive.bases || [] };
  for (const pc of pcs) {
    let ok = false;
    for (const s of freeSpots(pc, c, pc.role || roleOf(pc.id, pc.slot))) {
      if (late(c)) return false;
      const box = boxAt(s.p.size, s.x, s.y, s.z);
      if (onBase(box, c) && !hits(box, true, null, obs)) { obs.push({ id: pc.id, group: "quick", bought: true, box }); ok = true; break; }
    }
    if (!ok) return false;
  }
  return true;
}
// the car's boards and packs, all on board, or null (a bounded depth-first pass)
const DFS_NODES = 300;
function dfsFirst(c, list, budget, k = 0) {
  if (k === list.length) return [];
  const { pc } = list[k];
  for (const s of freeSpots(pc, c, pc.role || roleOf(pc.id, pc.slot))) {
    if (late(c) || budget.n <= 0) return null;
    const box = boxAt(s.p.size, s.x, s.y, s.z);
    if (!onBase(box, c) || hits(box, true, null, c.obs)) continue;
    budget.n--;
    const ob = { id: pc.id, group: `dfs ${k}`, bought: true, box };
    c.obs.push(ob);
    const sub = dfsFirst(c, list, budget, k + 1);
    c.obs.pop();
    if (sub) return [{ ...s.p, box, on: box[2] > PT + 1e-9 ? "mount" : "plate" }, ...sub];
  }
  return null;
}
// the drive's boards (driver, pack; the motors and wheels are the drive statics), the LEGO
// motors, and jim's own power (a bank or a pack)
function drivePieces(m, c) {
  if (m.type === "drive_diff2") {
    return { shape: "split", pieces: unitsOf(m).filter((u) => !isCar(c) || !["dc_motor", "wheel"].includes(CP[u.id].kind))
      .map((u) => piece(u.id, "flat0", [0, 0, 0], { slot: u.slot })) };
  }
  if (m.type === "drive_lego") return { shape: "split", pieces: unitsOf(m).map((u) => piece(u.id, "flat0", [0, 0, 0], { role: "lego_motor" })) };
  if (m.type === "power_jim") return { shape: "split", pieces: unitsOf(m).map((u) => piece(u.id, "flat0", [0, 0, 0], { slot: "source", role: "power" })) };
  return null;
}

export { clampParams };

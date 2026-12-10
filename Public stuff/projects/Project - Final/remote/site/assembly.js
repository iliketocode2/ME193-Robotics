// How a build plan's parts go together, for the AR view (ar.js), the step pictures
// (build.js, thumbs.js) and the 3D preview (preview.js).
//
// assemble(plan) -> a list of pieces in one frame: millimetres, z up, the table at
// z = 0, the middle of the build at x = y = 0 (where the marker is). layout.js decides
// where everything goes; this module turns its plate-frame placements into pieces.
// Pure module, no DOM: tests/test_ar.mjs runs it in node.
//
// Piece shapes (every piece has label, size, matrix, color, printed):
//   { kind: "part", name, params, shells, size }      a printed part from stl.js; matrix maps
//                                                      the part's own frame (corner at 0) to world
//   { kind: "box", componentId?, size }                a bought part drawn as a box; matrix = centre
//   { kind: "cylinder", componentId?, size: [d, d, len] }   along its local z; matrix = centre
//   { kind: "model", model, componentId, size, box }   NEW (Stage 1): draw the procedural model
//       models/index.js buildModel(THREE, C, componentId) in the component's own frame
//       (components.json "origin": the corner, z = 0 at the bottom; for the UNO Q z = 0 is
//       the PCB bottom). model is "unoq", "driver" or "power_bank". size = the component's
//       envelope; box = [x0, y0, z0, x1, y1, z1] in that frame including below/above (the
//       UNO Q's 5 mm underside bars and 10 mm of parts on top). matrix maps that frame to world.
//   Extra fields: componentId (bought parts), name + params (printed parts), axle (wheels),
//   wave (the servo arm), fit: false + why (a part that has no room on the robot: it stands
//   on the table beside it), led (the UNO Q: the LED matrix box in its own frame).
//   Composed plans (plan v2, route "compose", G2): module (the plan module id) on every piece
//   that belongs to one; offRobot: true + why (a part that sits beside the robot by design:
//   the pump in its cup, a bench supply); planned: true (a printed part stl.js can't make yet,
//   drawn as a box: arm links, leg links, a 16 x 12 base plate, the upper deck plate).
import { buildPart, clampParams, TT_AXIS_H } from "./stl.js?v=7";
import COMPONENTS from "./components.js?v=cfb19cd18b";
import { layoutCar, layoutServo, layoutImu, layoutSolo, deckParts, ttDrive, casterBox, PT, PITCH, WHEEL, TT,
         TRAY_TOP, servoParts, layoutModules, ORIENT, orientedSize } from "./layout.js?v=6";

// ── 4x4 matrices, column-major (three.js Matrix4.fromArray order) ───────────
export const I4 = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export function mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
export const T = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
export function Rz(deg) {
  const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}
export function Rx(deg) {
  const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
}
export const chain = (...ms) => ms.reduce((acc, m) => mul(acc, m), I4());
export function apply(m, [x, y, z]) {
  return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
}
// inverse of a rotation + translation
export function invert(m) {
  const o = I4();
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[c * 4 + r] = m[r * 4 + c];
  const t = apply(o, [0, 0, 0]), p = [m[12], m[13], m[14]];
  for (let r = 0; r < 3; r++) o[12 + r] = t[r] - (o[r] * p[0] + o[4 + r] * p[1] + o[8 + r] * p[2]);
  return o;
}
// rotation by `rad` about the axis through point p with unit direction u
function rotAbout(p, u, rad) {
  const [x, y, z] = u, c = Math.cos(rad), s = Math.sin(rad), C = 1 - c;
  const R = [c + x * x * C, y * x * C + z * s, z * x * C - y * s, 0,
             x * y * C - z * s, c + y * y * C, z * y * C + x * s, 0,
             x * z * C + y * s, y * z * C - x * s, c + z * z * C, 0, 0, 0, 0, 1];
  return chain(T(...p), R, T(-p[0], -p[1], -p[2]));
}

// colours: printed parts stand out; bought parts are muted
export const COLORS = { printed: 0xff8a1f, motor: 0xf2c94c, metal: 0x9aa4ad, wheel: 0x2b2b2b, board: 0x1f7a8c, servo: 0x2f6fd6,
                        driver: 0x2e7d32, battery: 0x5b6470, power: 0x3a3f4a, misfit: 0xd23c3c };

const CP = COMPONENTS.components;
const part = (label, name, params, matrix) => {
  const p = clampParams(name, params);
  const { shells, want } = buildPart(name, p);
  return { kind: "part", label, name, params: p, shells, size: want, matrix, color: COLORS.printed, printed: true };
};
const box = (label, size, center, color, extra = I4()) =>
  ({ kind: "box", label, size, matrix: mul(T(...center), extra), color, printed: false });
// cylinder along its local z: size = [diameter, diameter, length]
const cyl = (label, d, len, matrix, color) => ({ kind: "cylinder", label, size: [d, d, len], matrix, color, printed: false });
// a component's own-frame box (envelope plus below / above)
const localBox = (id) => { const c = CP[id], [x, y, z] = c.envelope; return [0, 0, -(c.below || 0), x, y, z + (c.above || 0)]; };
const MODEL_OF = { unoq: "unoq", motor_driver: "driver", power_bank: "power_bank" };
// a bought part from components.json, its own frame placed by `matrix`
function bought(id, matrix, label = CP[id].label, color = COLORS.metal) {
  const c = CP[id], model = MODEL_OF[c.kind] || (c.kind === "board" ? "unoq" : null);
  if (model) return { kind: "model", model, componentId: id, label, size: [...c.envelope], box: localBox(id), matrix, color, printed: false };
  const b = localBox(id), size = [b[3] - b[0], b[4] - b[1], b[5] - b[2]];
  return { kind: "box", componentId: id, label, size, matrix: mul(matrix, T(b[0] + size[0] / 2, b[1] + size[1] / 2, b[2] + size[2] / 2)), color, printed: false };
}
// a placed layout item (plate-frame box + quarter turn) -> its own-frame matrix in the plate frame
function itemMatrix(it) {
  const [x0, y0, z0, x1] = it.box;
  return it.rot ? chain(T(x1, y0, z0), Rz(90)) : T(x0, y0, z0);
}
const COLOR_OF = { driver: COLORS.driver, battery: COLORS.battery, power: COLORS.power, lego_motor: COLORS.motor, imu: COLORS.board };

// jim on its tray (and the deck posts under it), in the plate frame
function deck(L, stl, frame, out) {
  const d = L.deck, [tx, ty] = d.tray;
  const fit = stl.unoq_tray?.params || {};
  const hole = stl.deck_post?.params?.hole_d ?? stl.chassis_plate?.params?.hole_d;
  const names = ["back right", "front right", "back left", "front left"];
  d.posts.forEach(({ plate: [i, j] }, n) => out.push(part(`${names[n]} deck post`, "deck_post", { pitches: d.pitches, hole_d: hole },
    mul(frame, T(PITCH * i + 0.1, PITCH * j + 0.1, PT)))));
  out.push(part("jim's tray", "unoq_tray", fit, mul(frame, T(tx, ty, d.z))));
  const parts = deckParts(tx, ty, d.z);
  const jim = bought("unoq", mul(frame, T(...parts.board.origin)), "jim (Arduino UNO Q)", COLORS.board);
  const m = CP.unoq.features.led_matrix;
  jim.led = [m.x0, m.y0, CP.unoq.envelope[2], m.x0 + m.cols * m.dx, m.y0 + m.rows * m.dy, CP.unoq.envelope[2] + m.h];
  out.push(jim);
}

// parts with no room on the robot stand on the table beside it (x past the build's front)
function beside(out, unplaced) {
  if (!unplaced.length) return;
  let hiX = -Infinity;
  for (const it of out) for (const p of corners(it)) hiX = Math.max(hiX, p[0]);
  let y = 0;
  const rows = unplaced.map((u) => ({ u, b: localBox(u.id) }));
  const total = rows.reduce((a, r) => a + (r.b[4] - r.b[1]), 0) + 10 * (rows.length - 1);
  y = -total / 2;
  for (const { u, b } of rows) {
    const it = bought(u.id, T(hiX + 20 - b[0], y - b[1], -b[2]), `${CP[u.id].label} (no room on the robot)`, COLORS.misfit);
    it.fit = false;
    it.why = u.why;
    out.push(it);
    y += b[4] - b[1] + 10;
  }
}

// a plate too small for the deck: jim on its tray on the table behind the robot, flagged
function trayBeside(out, stl, why) {
  let loX = Infinity;
  for (const it of out) for (const p of corners(it)) loX = Math.min(loX, p[0]);
  const m = T(loX - 20 - 72, -28, 0);
  const tray = part("jim's tray (no room on the robot)", "unoq_tray", stl.unoq_tray?.params || {}, m);
  const jim = bought("unoq", mul(m, T(...deckParts(0, 0, 0).board.origin)), "jim (Arduino UNO Q)", COLORS.board);
  jim.led = ledBox();
  for (const it of [tray, jim]) { it.fit = false; it.why = why; out.push(it); }
}

// ── what the plan uses (driver, battery, power) ─────────────────────────────
const DRIVERS = [["Maker Drive", "maker_drive"], ["L298N", "l298n"], ["TB6612", "tb6612_sparkfun"], ["DRV8833", "drv8833_pololu"],
                 ["L293D", "l293d"], ["MX1508", "mx1508"]];
const KIND_RES = COMPONENTS.kinds.map(([kind, , pattern, id]) => [kind, new RegExp(pattern), id]);
const MODEL_RES = Object.fromEntries(Object.entries(COMPONENTS.models || {}).map(([k, t]) => [k, Object.entries(t).map(([id, p]) => [id, new RegExp(p)])]));
function componentFor(text) {
  const low = String(text).toLowerCase();
  const row = KIND_RES.find(([, re]) => re.test(low));
  if (!row) return [null, null];
  const hit = (MODEL_RES[row[0]] || []).find(([, re]) => re.test(low));
  return [row[0], hit ? hit[0] : row[2]];
}
// a LiPo by its cell count ("3S LiPo 11.1V" -> lipo_3s); 2S when the name doesn't say
function lipoFor(text) {
  const low = String(text).toLowerCase();
  const m = low.match(/\b([1-6])\s*s\b/), v = low.match(/(\d+(?:\.\d+)?)\s*v\b/);
  const cells = m ? Number(m[1]) : v ? Math.round(Number(v[1]) / 3.7) : 2;
  return CP[`lipo_${cells}s`] ? `lipo_${cells}s` : "lipo_2s";
}
export function planParts(plan) {
  const wiring = Array.isArray(plan?.wiring) ? plan.wiring.filter((w) => w && typeof w === "object") : [];
  const lines = [...(Array.isArray(plan?.have) ? plan.have : []), ...(Array.isArray(plan?.need) ? plan.need : [])].map(String);
  let driver = null;
  for (const w of wiring) for (const [name, id] of DRIVERS) if (!driver && String(w.from || "").startsWith(name + " ")) driver = id;
  let battery = null, lipo = null, banked = false;
  for (const l of lines) {
    const [kind, id] = componentFor(l);
    if (!driver && kind === "motor_driver") driver = id;
    if (kind === "battery" && !battery && CP[id]) battery = id;
    if (kind === "lipo" && !lipo) lipo = lipoFor(l);
    if (kind === "power_bank") banked = true;
  }
  const vin = wiring.some((w) => /UNO Q VIN/.test(String(w.to || "")));
  const bankRow = wiring.find((w) => /power bank/i.test(String(w.from || "")) && /UNO Q USB-C/.test(String(w.to || "")));
  // jim's power (decision D1): the power bank, unless a LiPo feeds jim's VIN, or the plan is
  // a desk build ("power bank ... or your computer") that doesn't list a bank in have / need
  const desk = bankRow && /or your computer/i.test(String(bankRow.from || "")) && !banked;
  return {
    driver: driver || COMPONENTS.defaults.driver,
    battery: battery || lipo || "aa4_keystone_2477",
    power: (vin && !bankRow) || desk ? null : COMPONENTS.defaults.power,
  };
}
// LEGO car motors: the Double Motor, or two Single Motors
function legoMotors(plan) {
  const text = [...(plan?.have || []), ...(plan?.need || []), ...(plan?.wiring || []).map((w) => w && w.from)].join(" ");
  return /single motor/i.test(text) && !/double motor/i.test(text) ? ["lego_motor", "lego_motor"] : ["lego_double_motor"];
}

// post heights to try: the plan's own first, then the lowest that fits
function pitchOrder(stl) {
  const P = COMPONENTS.printed.deck_post.limits.pitches;
  const all = Array.from({ length: P.max - P.min + 1 }, (_, k) => P.min + k);
  const want = stl.deck_post ? clampParams("deck_post", stl.deck_post.params).pitches : COMPONENTS.defaults.deck_posts_pitches;
  return [want, ...all.filter((p) => p !== want)];
}

// ── the TT car ────────────────────────────────────────────────────────────────
function car(plan, stl, detail) {
  const plateP = clampParams("chassis_plate", stl.chassis_plate?.params);
  const mountP = clampParams("tt_motor_mount", stl.tt_motor_mount?.params);
  const PX = plateP.nx * PITCH, PY = plateP.ny * PITCH;
  const use = planParts(plan);
  const L = layoutCar({ plate: { nx: plateP.nx, ny: plateP.ny }, driver: use.driver, battery: use.battery, power: use.power, pitches: pitchOrder(stl) });
  // no layout at all (a plate too small for the tray): the mounts where they always were
  const drive = ttDrive(PX, PY, L.mounts ? L.mounts.ox : Math.max(0, Math.min(16, PX - 32)));
  const frame = carFrame(PX, PY, drive);
  const out = [part("chassis plate", "chassis_plate", plateP, frame)];
  ttDriveParts(out, drive, frame, mountP, PX, PY);
  for (const it of L.items) out.push(bought(it.id, mul(frame, itemMatrix(it)), CP[it.id].label, COLOR_OF[it.role]));
  if (L.deck) deck(L, stl, frame, out);
  beside(out, L.unplaced || []);
  if (!L.deck) trayBeside(out, stl, L.why);
  if (detail) Object.assign(detail, { layout: L, frame, kind: "car" });
  return out;
}

// the plate frame -> world for a TT car. The wheels stand on the table: the plate's underside
// rides `gap` mm up at the axles (32.5 - (3.2 + 16.5) = 12.8). The 13.5 mm ball caster is 0.7 mm
// taller (decision D7), so the car tips nose-up about the line through the two tyre contacts
// until the caster touches too (about 0.4 degrees).
function carFrame(PX, PY, drive) {
  const gap = WHEEL.d / 2 - (PT + TT_AXIS_H);
  const level = T(-PX / 2, -PY / 2, gap);
  const contact = (x, y) => apply(level, [x, y, PT + TT_AXIS_H - WHEEL.d / 2]);
  const left = contact(drive.axles[0], drive.inset - drive.wheelY), right = contact(drive.axles[1], PY - drive.inset + drive.wheelY);
  const cb = casterBox(PX, PY), cc = apply(level, [(cb[0] + cb[3]) / 2, (cb[1] + cb[4]) / 2, cb[2]]);
  const u0 = right.map((v, k) => v - left[k]), n = Math.hypot(...u0), u = u0.map((v) => v / n);
  const v = cc.map((c, k) => c - left[k]);
  const uxv = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const tilt = rotAbout(left, u, Math.atan(-v[2] / uxv[2]));
  return mul(tilt, level);
}

// the TT drive's printed mounts, motors and wheels, and the caster, in the car's frame
function ttDriveParts(out, drive, frame, mountP, PX, PY) {
  const s = drive.inset;
  for (const side of [-1, 1]) {
    const place = side < 0 ? T(drive.ox, s, PT) : chain(T(drive.rx, PY - s, PT), Rz(180));
    out.push(part(side < 0 ? "left motor mount" : "right motor mount", "tt_motor_mount", mountP, mul(frame, place)));
    const body = drive.obs.find((o) => o.id === (side < 0 ? "left TT motor" : "right TT motor")).box;
    const motor = box(side < 0 ? "left TT motor" : "right TT motor", [TT.len, TT.h, TT.w],
      [(body[0] + body[3]) / 2, (body[1] + body[4]) / 2, (body[2] + body[5]) / 2], COLORS.motor);
    motor.matrix = mul(frame, motor.matrix);
    motor.componentId = "tt_motor";
    out.push(motor);
    const axleX = drive.axles[side < 0 ? 0 : 1];
    const yWheel = side < 0 ? s - drive.wheelY : PY - s + drive.wheelY;
    const wheel = cyl(side < 0 ? "left wheel" : "right wheel", WHEEL.d, WHEEL.w, mul(frame, chain(T(axleX, yWheel, drive.axleZ), Rx(90))), COLORS.wheel);
    wheel.componentId = "tt_wheel";
    const a = apply(wheel.matrix, [0, 0, 0]);
    wheel.axle = [a[0], a[2]];                                       // tests check it meets the bracket's shaft hole
    out.push(wheel);
  }
  const cb = casterBox(PX, PY);
  out.push(bought("ball_caster_half_inch", mul(frame, T(cb[0], cb[1], cb[2])), "caster", COLORS.metal));
}

// ── the LEGO car: plate on the table (LEGO wheels have no size in components.json yet) ──
function legoCar(plan, stl, detail) {
  const plateP = clampParams("chassis_plate", stl.chassis_plate?.params);
  const PX = plateP.nx * PITCH, PY = plateP.ny * PITCH;
  const use = planParts(plan);
  const L = layoutCar({ plate: { nx: plateP.nx, ny: plateP.ny }, motors: "lego", lego: legoMotors(plan), power: use.power, pitches: pitchOrder(stl) });
  const frame = T(-PX / 2, -PY / 2, 0);
  const out = [part("chassis plate", "chassis_plate", plateP, frame)];
  for (const it of L.items) out.push(bought(it.id, mul(frame, itemMatrix(it)), CP[it.id].label, COLOR_OF[it.role]));
  if (L.deck) deck(L, stl, frame, out);
  beside(out, (L.unplaced || []).filter((u) => u.role !== "lego_motor"));
  if (!L.deck) trayBeside(out, stl, L.why);
  // LEGO wheels (no size in components.json: 56 mm drawn [Verify]) lie on the table beside
  // the plate, ready to push onto the motor's outputs
  const lines = [...(plan?.have || []), ...(plan?.need || [])].map(String);
  if (lines.some((l) => /wheel/i.test(l))) {
    for (const k of [0, 1]) {
      const w = cyl(`${k ? "right" : "left"} LEGO wheel`, 56, 14, T(-30 + 64 * k, -PY / 2 - 12 - 28, 7), COLORS.wheel);
      w.componentId = "lego_technic";
      w.why = "push it onto the motor's output";
      out.push(w);
    }
  }
  if (detail) Object.assign(detail, { layout: L, frame, kind: "lego_car" });
  return out;
}

// ── stationary builds: tray pinned flat on the base plate ──────────────────────
function flatDeck(L, stl, frame, out) {
  const [tx, ty] = L.deck.tray;
  out.push(part("jim's tray", "unoq_tray", stl.unoq_tray?.params || {}, mul(frame, T(tx, ty, L.deck.z))));
  const parts = deckParts(tx, ty, L.deck.z);
  const jim = bought("unoq", mul(frame, T(...parts.board.origin)), "jim (Arduino UNO Q)", COLORS.board);
  const m = CP.unoq.features.led_matrix;
  jim.led = [m.x0, m.y0, CP.unoq.envelope[2], m.x0 + m.cols * m.dx, m.y0 + m.rows * m.dy, CP.unoq.envelope[2] + m.h];
  out.push(jim);
}

function servoArm(plan, stl, detail) {
  const mountP = clampParams("sg90_mount", stl.sg90_mount?.params);
  const armP = clampParams("lego_servo_horn_adapter", stl.lego_servo_horn_adapter?.params);
  const use = planParts(plan);
  const out = [];
  let frame = I4(), L = null, spot;
  const sp = servoParts(mountP.servo);
  if (stl.chassis_plate) {
    const plateP = clampParams("chassis_plate", stl.chassis_plate.params);
    const posts = stl.deck_post ? clampParams("deck_post", stl.deck_post.params).pitches : null;
    L = layoutServo({ plate: { nx: plateP.nx, ny: plateP.ny }, servo: mountP.servo, power: use.power, posts, armPitches: armP.arm_pitches });
    frame = T(-plateP.nx * PITCH / 2, -plateP.ny * PITCH / 2, 0);
    out.push(part("chassis plate", "chassis_plate", plateP, frame));
    if (L.deck) flatDeck(L, stl, frame, out);
    spot = L.servo;
    if (spot.on === "posts") {
      const hole = stl.deck_post.params?.hole_d ?? plateP.hole_d;
      const names = ["back right", "front right", "back left", "front left"];
      spot.holes.forEach(([x, y], n) => out.push(part(`${names[n]} servo post`, "deck_post", { pitches: spot.pitches, hole_d: hole },
        mul(frame, T(x - 3.9, y - 3.9, PT)))));
    }
  } else {
    // an older plan without a base plate: the servo on the table, jim's tray beside it
    spot = { x: 0, y: 0, z: 0, rot: 0 };
    L = { ...layoutSolo(), items: [] };
    out.push(part("jim's tray", "unoq_tray", stl.unoq_tray?.params || {}, T(-sp.L / 2 - 10 - 72, -28, 0)));
    const parts = deckParts(-sp.L / 2 - 10 - 72, -28, 0);
    out.push(Object.assign(bought("unoq", T(...parts.board.origin), "jim (Arduino UNO Q)", COLORS.board), { led: ledBox() }));
  }
  // the servo frame: origin at the mount's underside centre; the servo body stands on the
  // plate (or the table) and the mount is screwed to its ears
  const sf = mul(frame, chain(T(spot.x, spot.y, spot.z + sp.mountZ), Rz(spot.rot)));
  const pieces = [];
  pieces.push(part("servo mount", "sg90_mount", mountP, mul(sf, T(-sp.L / 2, -sp.W / 2, 0))));
  const body = box(`${sp.S.label} servo`, [sp.S.body_l, sp.S.body_w, sp.bodyH], [0, 0, 2.5 + sp.above - sp.bodyH / 2], COLORS.servo);
  body.matrix = mul(sf, body.matrix);
  body.componentId = mountP.servo;
  pieces.push(body);
  const shaftX = sp.S.body_l / 2 - (mountP.servo === "mg996r" ? 10 : 5.9);
  const topZ = 2.5 + sp.above + 4;                                   // horn top
  const armL = 16 * armP.arm_pitches + 8;
  const arm = part("servo arm", "lego_servo_horn_adapter", armP, mul(sf, T(shaftX - armL / 2, -4, topZ)));
  arm.wave = { pivot: apply(sf, [shaftX, 0, topZ]), degrees: 45, periodS: 2 };   // ar.js swings it like the sketch
  pieces.push(arm);
  const shaft = cyl("servo shaft", 5, 4, mul(sf, T(shaftX, 0, topZ - 2)), COLORS.metal);
  pieces.push(shaft);
  // a plate with no room for the servo: it stands on the table in front, flagged
  if (stl.chassis_plate && spot.on === "table") {
    for (const it of pieces) { it.fit = false; it.why = `no room for the ${sp.S.label} on the plate: it stands on the table in front of it`; }
  }
  out.push(...pieces);
  // the plan prints posts for the servo but it stands on the table: the posts wait beside it
  if (stl.deck_post && spot.on !== "posts") {
    let hiX = -Infinity;
    for (const it of out) for (const p of corners(it)) hiX = Math.max(hiX, p[0]);
    const pp = clampParams("deck_post", stl.deck_post.params);
    for (let k = 0; k < 4; k++) {
      const post = part("servo post (no room on the plate)", "deck_post", pp, T(hiX + 10 + 12 * k, -3.9, 0));
      post.fit = false;
      post.why = `no room for the ${sp.S.label} on the plate, so its posts aren't used`;
      out.push(post);
    }
  }
  for (const it of L.items || []) out.push(bought(it.id, mul(frame, itemMatrix(it)), CP[it.id].label, COLOR_OF[it.role]));
  if (stl.chassis_plate && !L.deck) trayBeside(out, stl, L.why);
  if (detail) Object.assign(detail, { layout: L, frame, kind: "servo" });
  return out;
}
const ledBox = () => {
  const m = CP.unoq.features.led_matrix, t = CP.unoq.envelope[2];
  return [m.x0, m.y0, t, m.x0 + m.cols * m.dx, m.y0 + m.rows * m.dy, t + m.h];
};

function imuBoard(plan, stl, detail) {
  const plateP = clampParams("chassis_plate", stl.chassis_plate?.params);
  const use = planParts(plan);
  const L = layoutImu({ plate: { nx: plateP.nx, ny: plateP.ny }, power: use.power });
  const frame = T(-plateP.nx * PITCH / 2, -plateP.ny * PITCH / 2, 0);
  const out = [part("chassis plate", "chassis_plate", plateP, frame)];
  if (L.deck) flatDeck(L, stl, frame, out);
  for (const it of L.items) out.push(bought(it.id, mul(frame, itemMatrix(it)), CP[it.id].label, COLOR_OF[it.role]));
  beside(out, L.unplaced || []);
  if (!L.deck) trayBeside(out, stl, L.why);
  if (detail) Object.assign(detail, { layout: L, frame, kind: "imu" });
  return out;
}

// anything else: jim on its tray first, then the other printed parts, side by side on the
// table; a TT motor mount gets its motor, and then come the plan's driver and battery
function row(stl, detail, plan = null) {
  const out = [];
  const list = [{ name: "unoq_tray", params: stl.unoq_tray?.params || {} },
                ...Object.values(stl).filter((s) => !["unoq_tray", "deck_post"].includes(s.name))];
  const slots = list.map((s) => {
    const size = buildPart(s.name, s.params).want;
    // the motor's body runs 4 mm behind the mount to 60 mm in front of it
    return s.name === "tt_motor_mount" ? { s, size, x0: -4, x1: 60 } : { s, size, x0: 0, x1: size[0] };
  });
  const motorRow = !!stl.tt_motor_mount;
  const use = motorRow ? planParts(plan) : null;
  const extra = motorRow ? [use.driver, use.battery].filter((id) => id && CP[id]) : [];
  // a LEGO motor plan (one motor, a pointer, the yaw): the LEGO motor beside jim
  for (const l of [...(plan?.have || []), ...(plan?.need || [])]) {
    const [kind, id] = componentFor(l);
    if (["lego_motor", "lego_double"].includes(kind) && CP[id] && !extra.includes(id)) extra.push(id);
  }
  for (const id of extra) { const b = localBox(id); slots.push({ id, x0: 0, x1: b[3] - b[0], size: [b[3], b[4], b[5] - b[2]] }); }
  const total = slots.reduce((a, p) => a + p.x1 - p.x0, 0) + 10 * Math.max(0, slots.length - 1);
  let x = -total / 2;
  for (const sl of slots) {
    const m = T(x - sl.x0, -sl.size[1] / 2, 0);
    if (sl.id) {
      const k = CP[sl.id].kind;
      out.push(bought(sl.id, m, CP[sl.id].label, k === "motor_driver" ? COLORS.driver : k.startsWith("lego") ? COLORS.motor : COLORS.battery));
    } else if (sl.s.name === "unoq_tray") {
      out.push(part("jim's tray", "unoq_tray", sl.s.params, m));
      const d = deckParts(0, 0, 0);
      out.push(Object.assign(bought("unoq", mul(m, T(...d.board.origin)), "jim (Arduino UNO Q)", COLORS.board), { led: ledBox() }));
    } else {
      out.push(part(sl.s.name.replace(/_/g, " "), sl.s.name, sl.s.params, m));
      if (sl.s.name === "tt_motor_mount") {
        // bolted to the wall's outer face (y < 0), shaft through the wall's hole
        const motor = box("TT motor", [TT.len, TT.h, TT.w], [TT.shaftX + (TT.len / 2 - TT.shaftX - 4), -TT.h / 2, TT_AXIS_H], COLORS.motor);
        motor.matrix = mul(m, motor.matrix);
        motor.componentId = "tt_motor";
        out.push(motor);
      }
    }
    x += sl.x1 - sl.x0 + 10;
  }
  if (detail) Object.assign(detail, { layout: layoutSolo(), frame: I4(), kind: "solo" });
  return out;
}

// ── composed plans (G2): layout.js layoutModules places plan.modules on their ports ─────
// a layoutModules item (plate-frame box, orientation) -> its component's own-frame matrix
function orientMatrix(it) {
  const R = ORIENT[it.orient] || ORIENT.flat0, lo = orientedSize(it.id, it.orient).lo;
  const m = [R[0][0], R[1][0], R[2][0], 0, R[0][1], R[1][1], R[2][1], 0, R[0][2], R[1][2], R[2][2], 0, 0, 0, 0, 1];
  return mul(T(it.box[0] - lo[0], it.box[1] - lo[1], it.box[2] - lo[2]), m);
}
const ROLE_COLOR = { driver: COLORS.driver, battery: COLORS.battery, power: COLORS.power, lego_motor: COLORS.motor, servo: COLORS.servo,
                     board: COLORS.board };
const plannedBox = (label, b, frame, extra = {}) => ({ ...box(label, [b[3] - b[0], b[4] - b[1], b[5] - b[2]],
  [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2], COLORS.printed), matrix: mul(frame, T((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2)),
  planned: true, ...extra });
const PLANNED_LABEL = { arm_link: "arm link", leg_hip: "leg hip bracket", leg_link: "leg link", ir_sensor_bar: "line sensor bar",
                        sensor_mast: "sensor mast", color_hood: "color sensor hood", pen_lift: "pen lift bracket", bracket: "bracket" };

function composed(plan, stl, detail) {
  const L = layoutModules(plan);
  if (!L) return null;
  const { nx, ny } = L.plate, PX = nx * PITCH, PY = ny * PITCH;
  const drive = L.base === "car" && L.mounts ? ttDrive(PX, PY, L.mounts.ox) : null;
  const frame = drive ? carFrame(PX, PY, drive) : T(-PX / 2, -PY / 2, L.underH);
  const out = [];
  const lim = COMPONENTS.printed.chassis_plate.limits;
  if (nx <= lim.nx.max && ny <= lim.ny.max && nx >= lim.nx.min && ny >= lim.ny.min) {
    out.push(part("chassis plate", "chassis_plate", { ...(stl.chassis_plate?.params || {}), nx, ny }, frame));
  } else {
    out.push(plannedBox(`base plate (${nx} x ${ny}, coming with the 3D engine)`, [0, 0, 0, PX, PY, PT], frame, { name: "base_plate" }));
  }
  if (drive) ttDriveParts(out, drive, frame, clampParams("tt_motor_mount", stl.tt_motor_mount?.params), PX, PY);
  if (L.deck) deck(L, stl, frame, out);
  if (L.upper) {
    // the upper deck (decision 6): its posts (two pinned end to end past one deck_post's 6
    // pitches) and the plate, with its window over jim's LED matrix when it sits over jim
    const u = L.upper, hole = stl.deck_post?.params?.hole_d;
    const P = COMPONENTS.printed.deck_post.limits.pitches;
    let a = Math.min(P.max, u.pitches), b = u.pitches - a;
    if (b > 0 && b < P.min) { a -= P.min - b; b = P.min; }
    u.posts.forEach(([i, j], n) => {
      out.push(part(`upper deck post ${n + 1}`, "deck_post", { pitches: a, hole_d: hole }, mul(frame, T(PITCH * i + 0.1, PITCH * j + 0.1, PT))));
      if (b) out.push(part(`upper deck post ${n + 1} (top)`, "deck_post", { pitches: b, hole_d: hole }, mul(frame, T(PITCH * i + 0.1, PITCH * j + 0.1, PT + PITCH * a))));
    });
    const w = u.window || { i: 0, j: 0, nx: 0, ny: 0 };
    out.push(part(u.over ? "upper deck plate (window over jim's LED matrix)" : "upper deck plate", "upper_plate",
      { nx: u.nx, ny: u.ny, hole_d: hole, win_i: w.i, win_j: w.j, win_nx: w.nx, win_ny: w.ny }, mul(frame, T(u.x0, u.y0, u.z))));
  }
  const labelOf = (m) => (plan.modules.find((x) => x.id === m) || {}).label;
  for (const it of L.items) {
    if (it.id) {
      // off the robot: on the table itself (a car's frame is tipped 0.4 degrees nose-up)
      const f2 = it.on === "table" ? T(-PX / 2, -PY / 2, L.underH) : frame;
      const p = bought(it.id, mul(f2, orientMatrix(it)), CP[it.id].label, ROLE_COLOR[it.role] || COLOR_OF[it.role] || COLORS.metal);
      p.module = it.module;
      if (it.on === "table") Object.assign(p, { offRobot: true, why: it.why });
      out.push(p);
    } else {
      out.push(plannedBox(`${PLANNED_LABEL[it.printed] || it.printed} (${labelOf(it.module) || it.module})`, it.box, frame, { name: it.printed, module: it.module }));
    }
  }
  beside(out, (L.unplaced || []).filter((u) => u.id && u.id !== "unoq" && Object.hasOwn(CP, u.id)));
  for (const p of out) if (p.fit === false && !p.module) {
    const u = L.unplaced.find((x) => x.id === p.componentId && x.why === p.why);
    if (u) p.module = u.module;
  }
  if (!L.deck) trayBeside(out, stl, L.why);
  if (detail) Object.assign(detail, { layout: L, frame, kind: "composed" });
  return out;
}

// plan (as published on ME193/q/will/plan) -> pieces; [] if nothing to show. Never throws.
// A composed plan (plan v2 with modules, route "compose") is laid out from its modules; every
// other plan (v1, the template plans and their v2 upgrade) keeps the template layouts below.
// detail (optional object) receives { layout, frame, kind }: layout.js's result and the
// plate-frame -> world matrix (tests check the layout rules in the plate frame).
export function assemble(plan, detail = null) {
  try {
    const list = Array.isArray(plan?.stl) ? plan.stl.filter((s) => s && typeof s.name === "string") : [];
    const stl = {};
    for (const s of list) {
      try { clampParams(s.name, s.params); stl[s.name] = s; } catch { /* unknown part: skip */ }
    }
    if (plan?.route === "compose" && Array.isArray(plan.modules) && plan.modules.length) {
      const got = composed(plan, stl, detail);
      if (got) return got;
    }
    if (!Object.keys(stl).length) {
      // nothing to print (the planner's "what can you build" answer): just jim, on the table
      if (plan?.board !== "unoq") return [];
      const e = CP.unoq.envelope, below = CP.unoq.below || 0;
      const jim = Object.assign(bought("unoq", T(-e[0] / 2, -e[1] / 2, below), "jim (Arduino UNO Q)", COLORS.board), { led: ledBox() });
      if (detail) Object.assign(detail, { layout: layoutSolo(), frame: I4(), kind: "solo" });
      return [jim];
    }
    if (stl.chassis_plate && stl.tt_motor_mount) return car(plan, stl, detail);
    if (stl.sg90_mount && stl.lego_servo_horn_adapter) return servoArm(plan, stl, detail);
    if (stl.chassis_plate && stl.deck_post) return legoCar(plan, stl, detail);
    if (stl.chassis_plate) return imuBoard(plan, stl, detail);
    return row(stl, detail, plan);
  } catch {
    // never leave the AR view and the step pictures without jim: the plain row
    try {
      const stl = {};
      for (const e of Array.isArray(plan?.stl) ? plan.stl : []) {
        if (e && typeof e.name === "string" && Object.hasOwn(COMPONENTS.printed, e.name)) stl[e.name] = e;
      }
      return Object.keys(stl).length || plan?.board === "unoq" ? row(stl, detail) : [];
    } catch {
      return [];
    }
  }
}

// corners of a piece's box in world mm (for tests and for framing the view)
export function corners(item) {
  const [sx, sy, sz] = item.size;
  const b = item.kind === "model" && item.box ? item.box
    : item.kind === "part" ? [0, 0, 0, sx, sy, sz] : [-sx / 2, -sy / 2, -sz / 2, sx / 2, sy / 2, sz / 2];
  const pts = [];
  for (const x of [b[0], b[3]]) for (const y of [b[1], b[4]]) for (const z of [b[2], b[5]]) pts.push(apply(item.matrix, [x, y, z]));
  return pts;
}

export function extent(items) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const it of items) for (const p of corners(it)) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]); }
  return { lo, hi };
}

export { TRAY_TOP };

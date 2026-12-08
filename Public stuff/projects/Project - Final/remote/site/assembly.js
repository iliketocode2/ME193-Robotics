// How a build plan's parts go together, for the AR view (ar.js).
//
// assemble(plan) -> a list of pieces in one frame: millimetres, z up, the table
// at z = 0, the middle of the build at x = y = 0 (where the marker is). Printed
// parts come from stl.js (sized by the plan's params); parts you buy (motors,
// wheels, the servo body, jim) are plain boxes and cylinders at their real size,
// so the engineer sees the whole robot, not just the printed bits.
// Pure module, no DOM: tests/test_ar.mjs runs it in node.
import { buildPart, clampParams, SERVOS, TT_AXIS_H } from "./stl.js?v=3";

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

// colours: printed parts stand out; bought parts are muted
export const COLORS = { printed: 0xff8a1f, motor: 0xf2c94c, metal: 0x9aa4ad, wheel: 0x2b2b2b, board: 0x1f7a8c, servo: 0x2f6fd6 };

const part = (label, name, params, matrix) => {
  const { shells, want } = buildPart(name, params);
  return { kind: "part", label, name, shells, size: want, matrix, color: COLORS.printed, printed: true };
};
const box = (label, size, center, color, extra = I4()) =>
  ({ kind: "box", label, size, matrix: mul(T(...center), extra), color, printed: false });
// cylinder along its local z: size = [diameter, diameter, length]
const cyl = (label, d, len, matrix, color) => ({ kind: "cylinder", label, size: [d, d, len], matrix, color, printed: false });

// TT gear motor (mm): gearbox body, shaft 11.2 mm from the gearbox end
const TT = { len: 64, w: 22.5, h: 18.8, shaftX: 11.2 };
const WHEEL = { d: 65, w: 26 };
const UNOQ = [68.6, 53.4, 14];        // jim, an Arduino UNO Q, flat

function car(plan, stl) {
  const plateP = clampParams("chassis_plate", stl.chassis_plate?.params);
  const mountP = clampParams("tt_motor_mount", stl.tt_motor_mount?.params);
  const PX = plateP.nx * 8, PY = plateP.ny * 8, PT = 3.2;
  const out = [part("chassis plate", "chassis_plate", plateP, T(-PX / 2, -PY / 2, 0))];
  // A mount: base x 0..40, y 0..16, z 0..3, with three pin holes at x 12, 20, 28, y 10;
  // wall y 0..3 up to z 30, shaft hole at x 11.2; the motor bolts on the wall's outer
  // face (y < 0). Both mounts pin through plate holes, which sit at 4 + 8i (plate
  // coordinates, 0..PX by 0..PY), so each mount's origin lands where its pins meet holes:
  //   left: origin (ox, 2): holes at ox + 12/20/28, y 12. The wall's outer face is 2 mm in
  //     from the plate's -y edge (the motor body still clears the plate: its bottom is
  //     5.25 mm above the plate top).
  //   right: the same bracket turned 180 degrees about z, origin (rx, PY - 2): holes at
  //     rx - 12/20/28, y PY - 12.
  // On the grid ox and rx are multiples of 8, so the two shafts (ox + 11.2 and rx - 11.2)
  // can't be exactly collinear: rx = ox + 24 is the closest, 1.6 mm apart along x. Each
  // wheel follows its own shaft. The pins always land on plate holes, but a 40 mm base is
  // longer than a short plate: at nx 4-6 a base overhangs a plate end, and at nx 4 the
  // shafts end up 9.6 mm apart.
  const axisZ = PT + TT_AXIS_H;                         // motor axle height above the table (before the lift)
  const ox = Math.max(0, Math.min(16, PX - 32)), rx = Math.max(ox + 24, 32);
  const inset = 2;
  for (const side of [-1, 1]) {
    const place = side < 0 ? T(ox - PX / 2, -PY / 2 + inset, PT) : chain(T(rx - PX / 2, PY / 2 - inset, PT), Rz(180));
    const axleX = side < 0 ? ox - PX / 2 + TT.shaftX : rx - PX / 2 - TT.shaftX;
    out.push(part(side < 0 ? "left motor mount" : "right motor mount", "tt_motor_mount", mountP, place));
    const yOut = side * (PY / 2 - inset + TT.h / 2);   // motor body just outside the wall
    // body runs from just behind the shaft (gearbox end) forward on the left, backward on the right
    const bodyCx = axleX - side * (TT.len / 2 - TT.shaftX - 4);
    out.push(box(side < 0 ? "left TT motor" : "right TT motor", [TT.len, TT.h, TT.w], [bodyCx, yOut, axisZ], COLORS.motor));
    const yWheel = side * (PY / 2 - inset + TT.h + 4 + WHEEL.w / 2);
    const wheel = cyl(side < 0 ? "left wheel" : "right wheel", WHEEL.d, WHEEL.w, chain(T(axleX, yWheel, axisZ), Rx(90)), COLORS.wheel);
    wheel.axle = [axleX, axisZ];                       // tests check it meets the bracket's shaft hole
    out.push(wheel);
  }
  // wheels stand on the table, so the plate rides `gap` mm up; a caster (drawn as a
  // ball-sized roller) fills that gap under the front: 32.5 - (3.2 + 16.5) = 12.8 mm, about
  // a 1/2" ball caster (tests/test_ar.mjs checks it stays a real gap)
  const gap = WHEEL.d / 2 - axisZ;
  out.push(cyl("caster", gap, 12, chain(T(PX / 2 - 10, 0, -gap / 2), Rx(90)), COLORS.metal));
  // battery lengthwise between the motor walls at the back (above their bases; 34 mm wide,
  // so it clears walls 2 mm in from an 8-hole-wide plate's edges), jim at the front; when
  // they overlap along x, jim rides on standoffs over the battery
  const batt = [58, 34, 15], battX0 = -PX / 2 + 3;
  out.push(box("battery pack", batt, [battX0 + batt[0] / 2, 0, PT + 3 + batt[2] / 2], COLORS.metal));
  const jimX0 = PX / 2 - 1 - UNOQ[0];
  const jimZ = jimX0 < battX0 + batt[0] ? PT + 3 + batt[2] + 3 : PT + 5;   // 5 mm standoffs
  out.push(box("jim (Arduino UNO Q)", UNOQ, [jimX0 + UNOQ[0] / 2, 0, jimZ + UNOQ[2] / 2], COLORS.board));
  return lift(out, gap);
}

function servoArm(plan, stl) {
  const mountP = clampParams("sg90_mount", stl.sg90_mount?.params);
  const armP = clampParams("lego_servo_horn_adapter", stl.lego_servo_horn_adapter?.params);
  const S = SERVOS[mountP.servo];
  const { size: [L, W] } = { size: buildPart("sg90_mount", mountP).want };
  const out = [part("servo mount", "sg90_mount", mountP, T(-L / 2, -W / 2, 0))];
  // the servo drops through the pocket; its tabs rest on the mount (2.5 mm thick)
  const bodyH = mountP.servo === "mg996r" ? 42.9 : 22.7;
  const above = mountP.servo === "mg996r" ? 12 : 6;    // body above the tabs
  out.push(box(`${S.label} servo`, [S.body_l, S.body_w, bodyH], [0, 0, 2.5 + above - bodyH / 2], COLORS.servo));
  // output shaft near one end of the body; the arm sits on it
  const shaftX = S.body_l / 2 - (mountP.servo === "mg996r" ? 10 : 5.9);
  const topZ = 2.5 + above + 4;                        // horn top
  const armL = 16 * armP.arm_pitches + 8;
  const arm = part("servo arm", "lego_servo_horn_adapter", armP, chain(T(shaftX, 0, topZ), Rz(0), T(-armL / 2, -4, 0)));
  arm.wave = { pivot: [shaftX, 0, topZ], degrees: 45, periodS: 2 };   // ar.js swings it like the sketch
  out.push(arm);
  out.push(cyl("servo shaft", 5, 4, T(shaftX, 0, topZ - 2), COLORS.metal));   // up to the arm
  return lift(out, bodyH - above - 2.5);               // the servo body's bottom on the table
}

// anything else: the printed parts side by side
function row(stl) {
  const out = [];
  let x = 0;
  const parts = Object.values(stl).map((s) => ({ s, size: buildPart(s.name, s.params).want }));
  const total = parts.reduce((a, p) => a + p.size[0], 0) + 10 * Math.max(0, parts.length - 1);
  for (const { s, size } of parts) {
    out.push(part(s.name.replace(/_/g, " "), s.name, s.params, T(-total / 2 + x, -size[1] / 2, 0)));
    x += size[0] + 10;
  }
  return out;
}

function lift(items, dz) {
  for (const it of items) {
    it.matrix = mul(T(0, 0, dz), it.matrix);
    if (it.wave) it.wave.pivot = [it.wave.pivot[0], it.wave.pivot[1], it.wave.pivot[2] + dz];
  }
  return items;
}

// plan (as published on ME193/q/will/plan) -> pieces; [] if nothing to show. Never throws.
export function assemble(plan) {
  try {
    const list = Array.isArray(plan?.stl) ? plan.stl.filter((s) => s && typeof s.name === "string") : [];
    const stl = {};
    for (const s of list) {
      try { clampParams(s.name, s.params); stl[s.name] = s; } catch { /* unknown part: skip */ }
    }
    if (stl.chassis_plate && stl.tt_motor_mount) return car(plan, stl);
    if (stl.sg90_mount && stl.lego_servo_horn_adapter) return servoArm(plan, stl);
    return row(stl);
  } catch {
    return [];
  }
}

// corners of a piece's box in world mm (for tests and for framing the view)
export function corners(item) {
  const [sx, sy, sz] = item.size;
  const lo = item.kind === "part" ? [0, 0, 0] : [-sx / 2, -sy / 2, item.kind === "cylinder" ? -sz / 2 : -sz / 2];
  const pts = [];
  for (const dx of [0, 1]) for (const dy of [0, 1]) for (const dz of [0, 1]) pts.push(apply(item.matrix, [lo[0] + dx * sx, lo[1] + dy * sy, lo[2] + dz * sz]));
  return pts;
}

export function extent(items) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const it of items) for (const p of corners(it)) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]); }
  return { lo, hi };
}

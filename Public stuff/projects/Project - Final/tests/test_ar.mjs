// Tests for the AR view's pure parts: remote/site/assembly.js (how a plan's parts go
// together), remote/site/layout.js (where they go) and remote/site/arpose.js (marker pose
// -> camera matrices).
//   node tests/test_ar.mjs
// Layout rules checked for every plan kind, every plate the planner can produce (12..14 x
// 8..10) and every driver / battery / power combination:
//   no two parts' boxes intersect (a bought part keeps 0.5 mm sideways; printed parts on the
//   grid may touch; parts may rest on each other), every deck post stands on a plate hole and
//   carries a kept tray hole, the tray clears everything under it by 2 mm, jim (the UNO Q) is
//   there exactly once with its LED matrix facing up and nothing over it, the USB-C plug has
//   35 mm of room, nothing floats, the wheels and the caster touch the table.
// A part with no room on the robot (layout.js "unplaced") is drawn on the table beside it,
// flagged fit: false; the STOP list below records which combinations that happens to.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..", "remote", "site");
const A = await import(pathToFileURL(join(SITE, "assembly.js")));
const STL = await import(pathToFileURL(join(SITE, "stl.js")));
const LY = await import(pathToFileURL(join(SITE, "layout.js")));
const D = await import(pathToFileURL(join(SITE, "demo.js")));
let P = null;
try { P = await import(pathToFileURL(join(SITE, "arpose.js"))); } catch (e) { if (!String(e).includes("Cannot find")) throw e; }

let passed = 0, failed = 0;
function ok(name, f) {
  try { f(); passed++; } catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 4).join("\n     ")}`); }
}
const near = (a, b, tol = 0.05) => Math.abs(a - b) <= tol;
const byLabel = (items, l) => items.find((i) => i.label === l);
const zRange = (it) => { const ps = A.corners(it); return [Math.min(...ps.map((p) => p[2])), Math.max(...ps.map((p) => p[2]))]; };
const xyRange = (it, a) => { const ps = A.corners(it); return [Math.min(...ps.map((p) => p[a])), Math.max(...ps.map((p) => p[a]))]; };
// an item's box in another frame (inv: world -> that frame)
const boxIn = (it, inv) => {
  const ps = A.corners(it).map((p) => A.apply(inv, p));
  return [0, 1, 2].map((a) => Math.min(...ps.map((p) => p[a]))).concat([0, 1, 2].map((a) => Math.max(...ps.map((p) => p[a]))));
};
const fmtBox = (b) => `[${b.map((v) => v.toFixed(1)).join(", ")}]`;

// ── plans like build_plans.py makes them ─────────────────────────────────────
const DRIVERS = { maker_drive: "Maker Drive", l298n: "L298N", tb6612_sparkfun: "TB6612" };
const BATTERIES = { aa4_keystone_2477: "4 x AA battery holder", aa2_keystone_2462: "2 x AA battery holder", lipo_2s: "2S LiPo battery" };
const power = (battery) => (battery === "lipo_2s"
  ? { from: "battery +", to: "UNO Q VIN", note: "7-24 V input" }
  : { from: "power bank USB-C (5 V, 3 A)", to: "UNO Q USB-C", note: "jim's own power" });
const ttCar = (nx, ny, driver = "maker_drive", battery = "aa4_keystone_2477", pitches = 4) => ({
  goal: "a robot car", have: [BATTERIES[battery], "2 TT motors"], need: [],
  wiring: [{ from: `${DRIVERS[driver]} IN1`, to: "UNO Q D7", note: "direction" }, power(battery)],
  stl: [{ name: "chassis_plate", params: { nx, ny } }, { name: "tt_motor_mount", params: {} },
        { name: "unoq_tray", params: { fastener: "tap" } }, { name: "deck_post", params: { pitches } }] });
const legoCar = (nx, ny, device = "LEGO Double Motor") => ({
  goal: "a LEGO car", have: [device], need: [], wiring: [{ from: device, to: "jim / your computer (Bluetooth)" }, power("aa4")],
  stl: [{ name: "chassis_plate", params: { nx, ny } }, { name: "unoq_tray", params: {} }, { name: "deck_post", params: { pitches: 4 } }] });
const servoPlan = (nx, ny, servo = "sg90", k = 5, posts = LY.servoPostPitches(servo)) => ({
  goal: "a robot arm that waves", have: [], need: [], wiring: [power("aa4")],
  stl: [{ name: "chassis_plate", params: { nx, ny } }, { name: "sg90_mount", params: { servo } },
        { name: "lego_servo_horn_adapter", params: { arm_pitches: k } }, { name: "unoq_tray", params: {} },
        ...(posts ? [{ name: "deck_post", params: { pitches: posts } }] : [])] });
const imuPlan = (nx, ny) => ({ goal: "read the yaw", have: ["MPU-6050"], need: [], wiring: [power("aa4")],
  stl: [{ name: "chassis_plate", params: { nx, ny } }, { name: "unoq_tray", params: {} }] });
const armPlan = (servo, k) => ({ goal: "a robot arm that waves", stl: [
  { name: "sg90_mount", params: { servo, hole_d: 4.8 } }, { name: "lego_servo_horn_adapter", params: { arm_pitches: k, hole_d: 4.8 } }] });
const PLATES = [];
for (let nx = 12; nx <= 14; nx++) for (let ny = 8; ny <= 10; ny++) PLATES.push([nx, ny]);

// ── the scene in the plate frame: every box layout.js reasons with ──────────────
function sceneBoxes(det) {
  const L = det.layout, boxes = [];
  const { nx, ny } = L.plate;
  boxes.push({ id: "chassis plate", group: "plate", box: LY.boxOf(0, 0, 0, 8 * nx, 8 * ny, LY.PT) });
  for (const o of L.statics || []) boxes.push(o);
  if (L.deck && !L.deck.flat) {
    L.deck.posts.forEach(({ plate: [i, j] }, n) => boxes.push({ id: "deck post", group: `post ${n}`, box: LY.postBox(i, j, L.deck.z) }));
  }
  if (L.deck) for (const p of LY.deckParts(L.deck.tray[0], L.deck.tray[1], L.deck.z).parts) boxes.push(p);
  for (const it of L.items) boxes.push({ id: it.id, group: `item ${it.role}`, bought: true, box: it.box, item: it });
  if (det.kind === "car") boxes.push({ id: "caster", group: "caster", bought: true, box: LY.casterBox(8 * nx, 8 * ny) });
  return boxes;
}

// every rule, for one assembled plan; returns the layout
function checkScene(plan, name) {
  const det = {};
  const items = A.assemble(plan, det);
  assert.ok(items.length > 0, `${name}: nothing drawn`);
  for (const x of items) for (const v of x.matrix) assert.ok(Number.isFinite(v), `${name}: ${x.label} matrix`);
  // jim exactly once, as the procedural model, LED matrix facing up
  const jims = items.filter((i) => i.componentId === "unoq");
  assert.equal(jims.length, 1, `${name}: ${jims.length} UNO Qs`);
  const jim = jims[0];
  assert.ok(jim.kind === "model" && jim.model === "unoq" && /^jim\b/.test(jim.label), `${name}: jim drawn as ${jim.kind}/${jim.model} "${jim.label}"`);
  assert.ok(jim.matrix[10] > 0.999, `${name}: jim's top faces ${jim.matrix.slice(8, 11)}`);
  const L = det.layout, inv = A.invert(det.frame);
  if (!L || det.kind === "solo") return { det, items };
  const boxes = sceneBoxes(det);
  // 1. no two boxes of different groups collide
  for (let a = 0; a < boxes.length; a++) for (let b = a + 1; b < boxes.length; b++) {
    const p = boxes[a], q = boxes[b];
    if (p.group && p.group === q.group) continue;
    assert.ok(!LY.collides(p.box, q.box, LY.pairClear(p, q)), `${name}: ${p.id} ${fmtBox(p.box)} hits ${q.id} ${fmtBox(q.box)}`);
  }
  // 2. the drawing matches the layout: every placed bought part where layout.js put it
  for (const it of L.items) {
    const drawn = items.filter((x) => x.componentId === it.id && x.fit !== false).map((x) => boxIn(x, inv));
    assert.ok(drawn.some((b) => b.every((v, k) => near(v, it.box[k], 0.01))), `${name}: ${it.id} drawn away from its layout box ${fmtBox(it.box)}`);
  }
  // 3. deck: posts on plate holes and kept tray holes; tray clears what's under it by 2 mm
  const D0 = L.deck;
  const tray = items.find((x) => x.name === "unoq_tray");
  const tb = boxIn(tray, inv);
  assert.ok(near(tb[0], D0.tray[0], 0.01) && near(tb[1], D0.tray[1], 0.01) && near(tb[2], D0.z, 0.01), `${name}: tray at ${fmtBox(tb)}`);
  assert.ok(near(D0.tray[0] % 8, 0, 1e-9) && near(D0.tray[1] % 8, 0, 1e-9), `${name}: tray off the 8 mm grid`);
  const PX = 8 * L.plate.nx, PY = 8 * L.plate.ny;
  assert.ok(tb[0] >= -LY.MAX_OVERHANG - 0.01 && tb[3] <= PX + LY.MAX_OVERHANG + 0.01 && tb[1] >= -LY.MAX_OVERHANG - 0.01 && tb[4] <= PY + LY.MAX_OVERHANG + 0.01,
    `${name}: tray overhangs ${fmtBox(tb)}`);
  if (!D0.flat) {
    const posts = items.filter((x) => x.name === "deck_post");
    assert.equal(posts.length, 4, `${name}: ${posts.length} posts`);
    const plateHoles = [], trayHoles = [];
    for (let i = 0; i < L.plate.nx; i++) for (let j = 0; j < L.plate.ny; j++) plateHoles.push([8 * i + 4, 8 * j + 4]);
    for (const [c, r] of STL.TRAY.grid) trayHoles.push(A.apply(A.mul(inv, tray.matrix), [8 * c + 4, 8 * r + 4, 0]));
    for (const post of posts) {
      const pb = boxIn(post, inv), cx = (pb[0] + pb[3]) / 2, cy = (pb[1] + pb[4]) / 2;
      assert.ok(plateHoles.some(([x, y]) => near(x, cx, 0.01) && near(y, cy, 0.01)), `${name}: post at ${cx}, ${cy} is off the plate holes`);
      assert.ok(near(pb[2], LY.PT, 0.01), `${name}: post bottom ${pb[2]}`);
      assert.ok(near(pb[5], D0.z, 0.01), `${name}: post top ${pb[5]} vs tray ${D0.z}`);
      assert.ok(trayHoles.some((h) => near(h[0], cx, 0.01) && near(h[1], cy, 0.01) && near(h[2], pb[5], 0.01)), `${name}: post at ${cx}, ${cy} meets no kept tray hole`);
      assert.ok(near(post.params.pitches * 8, pb[5] - pb[2], 0.01), `${name}: post params`);
    }
    const xs = posts.map((p) => boxIn(p, inv)[0]), ys = posts.map((p) => boxIn(p, inv)[1]);
    assert.ok(Math.max(...xs) - Math.min(...xs) >= 32 - 0.01 && Math.max(...ys) - Math.min(...ys) >= 32 - 0.01, `${name}: posts closer than 32 mm`);
    const foot = LY.boxOf(D0.tray[0], D0.tray[1], D0.z, D0.tray[0] + 72, D0.tray[1] + 56, D0.z + 3.2);
    for (const b of boxes) {
      if (b.group === "deck" || b.group?.startsWith("post") || b.group === "plate" || !LY.xyOverlap(b.box, foot)) continue;
      assert.ok(b.box[5] <= D0.z - LY.DECK_CLEAR + 1e-6, `${name}: ${b.id} top ${b.box[5]} is within 2 mm of the tray at ${D0.z}`);
    }
  }
  // 4. jim's LED matrix: nothing above it; the USB-C plug's room is empty
  const dp = LY.deckParts(D0.tray[0], D0.tray[1], D0.z);
  const jb = boxIn(jim, inv);
  assert.ok(near(jb[0], dp.board.origin[0], 0.01) && near(jb[2], dp.board.origin[2] - 5, 0.01), `${name}: jim at ${fmtBox(jb)}`);
  for (const b of boxes) {
    if (b.group === "deck") continue;
    assert.ok(!(LY.xyOverlap(b.box, dp.led) && b.box[5] > dp.led[2]), `${name}: ${b.id} covers the LED matrix`);
    assert.ok(!LY.collides(b.box, dp.usbKeepout, 0), `${name}: ${b.id} ${fmtBox(b.box)} is in the USB-C plug's room ${fmtBox(dp.usbKeepout)}`);
  }
  // 5. nothing floats: each box rests on the plate, a mount base, the deck or another box
  const support = (b) => near(b.box[2], LY.PT, 1e-6) || near(b.box[2], 0, 1e-6)
    || boxes.some((o) => o !== b && near(o.box[5], b.box[2], 1e-6) && LY.xyOverlap(o.box, b.box));
  for (const b of boxes) {
    if (/TT motor|wheel|caster|bottom_bar/.test(b.id)) continue;    // bolted to a wall, on a shaft, under the plate, under the board
    assert.ok(support(b), `${name}: ${b.id} ${fmtBox(b.box)} floats`);
  }
  // 6. parts with no room: on the table (world z = 0) beside the robot, flagged
  for (const x of items.filter((i) => i.fit === false)) {
    assert.ok(near(zRange(x)[0], 0, 1e-6) && x.why, `${name}: unplaced ${x.label} not on the table`);
    for (const y of items) if (y !== x && y.fit !== false) {
      const ov = [0, 1, 2].every((a) => xyRange(x, a)[0] < xyRange(y, a)[1] - 0.01 && xyRange(y, a)[0] < xyRange(x, a)[1] - 0.01);
      assert.ok(!ov, `${name}: unplaced ${x.label} overlaps ${y.label}`);
    }
  }
  assert.deepEqual(items.filter((i) => i.fit === false).map((i) => i.componentId).sort(), (L.unplaced || []).map((u) => u.id).sort(), `${name}: unplaced list`);
  return { det, items };
}

// wheels and caster on the table (world), plate above it
function checkGround(items, name) {
  for (const side of ["left", "right"]) {
    const w = byLabel(items, `${side} wheel`);
    const c = A.apply(w.matrix, [0, 0, 0]), az = w.matrix[10];
    const low = c[2] - (w.size[0] / 2) * Math.sqrt(Math.max(0, 1 - az * az));
    // 0.05: the shafts are 1.6 mm apart, so the tilt axis is a hair skewed to the axles
    assert.ok(near(low, 0, 0.05), `${name}: ${side} wheel bottom ${low}`);
  }
  const caster = byLabel(items, "caster");
  const contact = A.apply(caster.matrix, [0, 0, -caster.size[2] / 2]);
  assert.ok(near(contact[2], 0, 0.01), `${name}: caster bottom ${contact[2]}`);
  assert.equal(caster.size[2], 13.5, "the 13.5 mm ball caster");
  for (const x of items) if (!/wheel|caster/.test(x.label)) assert.ok(zRange(x)[0] > -0.05, `${name}: ${x.label} below the table (${zRange(x)[0]})`);
}

// ── the planner's builds ─────────────────────────────────────────────────────
// Combinations where a part has no room on the robot today (decision pending: the student
// picked a 12 x 8 car with a Maker Drive, 4 x AA and a power bank, and no layout holds them).
const unplacedOf = (plan) => { const det = {}; A.assemble(plan, det); return (det.layout?.unplaced || []).map((u) => u.id).sort(); };
for (const [nx, ny] of PLATES) {
  for (const driver of Object.keys(DRIVERS)) for (const battery of Object.keys(BATTERIES)) {
    ok(`TT car ${nx}x${ny} ${driver} ${battery}: layout rules`, () => {
      const { items } = checkScene(ttCar(nx, ny, driver, battery), `${nx}x${ny} ${driver} ${battery}`);
      checkGround(items, `${nx}x${ny} ${driver} ${battery}`);
    });
  }
  ok(`LEGO car ${nx}x${ny}: layout rules`, () => { checkScene(legoCar(nx, ny), `lego ${nx}x${ny}`); checkScene(legoCar(nx, ny, "two LEGO Single Motor"), `lego singles ${nx}x${ny}`); });
  for (const servo of ["sg90", "mg90s", "mg996r"]) ok(`servo ${servo} ${nx}x${ny}: layout rules`, () => checkServo(servoPlan(nx, ny, servo), `${servo} ${nx}x${ny}`));
  ok(`IMU ${nx}x${ny}: layout rules`, () => checkScene(imuPlan(nx, ny), `imu ${nx}x${ny}`));
}
// Decision (Dec 9): the smallest DC car plate is 14 x 10 and jim's power bank is a small one
// (components.json power_bank_5v3a, no bigger than its max_envelope).
const BANK = LY.envelope("power_bank_5v3a");
ok("the default car (14 x 10, Maker Drive, 4 x AA, small power bank) carries every part", () => {
  const det = {};
  A.assemble(ttCar(14, 10), det);
  assert.ok(det.layout.fits, det.layout.why);
  assert.deepEqual(det.layout.items.map((i) => i.id).sort(), ["aa4_keystone_2477", "maker_drive", "power_bank_5v3a"]);
  assert.deepEqual(LY.minPlate("car", { driver: "maker_drive", battery: "aa4_keystone_2477", power: "power_bank_5v3a" }), { nx: 14, ny: 10 });
});
ok("power bank: the spec is inside max_envelope, and a bank of max_envelope still rides on the default car", () => {
  const pb = LY.envelope("power_bank_5v3a");
  const max = JSON.parse(readFileSync(join(SITE, "data", "components.json"), "utf8")).components.power_bank_5v3a.max_envelope;
  assert.ok(pb.every((v, k) => v <= max[k]), `${pb} vs ${max}`);
  assert.ok(LY.layoutCar({ plate: { nx: 14, ny: 10 }, driver: "maker_drive", battery: "aa4_keystone_2477", power: "power_bank_5v3a",
                           env: { power_bank_5v3a: max }, strict: true }).fits, "max_envelope fits");
  assert.ok(!LY.layoutCar({ plate: { nx: 14, ny: 10 }, driver: "maker_drive", battery: "aa4_keystone_2477", power: "power_bank_5v3a",
                            env: { power_bank_5v3a: [90, 60, 22] }, strict: true }).fits, "a 90 x 60 x 22 bank doesn't");
});
ok("14 x 10: only the L298N with 4 x AA leaves parts beside the car (the planner says so)", () => {
  for (const driver of Object.keys(DRIVERS)) for (const battery of Object.keys(BATTERIES)) {
    const u = unplacedOf(ttCar(14, 10, driver, battery));
    if (driver === "l298n" && battery === "aa4_keystone_2477") assert.ok(u.length > 0, "L298N + 4 x AA fits now: update the layouts note");
    else assert.deepEqual(u, [], `${driver} ${battery}: ${u}`);
  }
});
ok("layout: a part that doesn't fit at the tallest deck fits at no deck (the search's shortcut)", () => {
  for (const p of [2, 3, 4, 5, 6]) {
    const L = LY.layoutCar({ plate: { nx: 12, ny: 8 }, driver: "maker_drive", battery: "aa4_keystone_2477", pitches: [p], strict: true });
    assert.equal(L.fits, false, `pitches ${p}`);
  }
});
ok("layout: kept tray holes only, rectangles 4+ pitches each way", () => {
  for (const [c1, r1, c2, r2] of LY.postRects()) {
    assert.ok(c2 - c1 >= 4 && r2 - r1 >= 4);
    for (const [c, r] of [[c1, r1], [c2, r1], [c1, r2], [c2, r2]]) assert.ok(LY.trayKept(c, r), `${c},${r}`);
  }
  // blocked by the tray's standoffs and the board's bars (tray author's list)
  for (const cell of [[1, 0], [2, 0], [8, 0], [8, 1], [8, 4], [1, 6], [2, 6], [1, 3], [7, 3]]) assert.equal(LY.trayKept(...cell), false, String(cell));
});

function checkServo(plan, name) {
  const det = {};
  const items = A.assemble(plan, det);
  assert.equal(items.filter((i) => i.componentId === "unoq").length, 1, `${name}: one UNO Q`);
  const jim = items.find((i) => i.componentId === "unoq");
  assert.ok(jim.matrix[10] > 0.999);
  const group = (l) => (/servo|arm|shaft/.test(l) ? "servo" : /jim/.test(l) ? "deck" : l);   // servo posts: in the servo group
  const solid = items.filter((i) => i.label !== "chassis plate");
  for (let a = 0; a < solid.length; a++) for (let b = a + 1; b < solid.length; b++) {
    const p = solid[a], q = solid[b];
    if (group(p.label) === group(q.label)) continue;
    const ov = [0, 1, 2].every((k) => xyRange(p, k)[0] < xyRange(q, k)[1] - 0.05 && xyRange(q, k)[0] < xyRange(p, k)[1] - 0.05);
    assert.ok(!ov, `${name}: ${p.label} hits ${q.label}`);
  }
  // the arm's whole swing stays clear of jim and its tray, and never over the LED matrix
  const arm = byLabel(items, "servo arm"), [px, py, pz] = arm.wave.pivot;
  for (const deg of [-45, -20, 0, 20, 45]) {
    const m = A.chain(A.T(px, py, pz), A.Rz(deg), A.T(-px, -py, -pz), arm.matrix);
    const sw = { ...arm, matrix: m };
    for (const l of ["jim's tray", "jim (Arduino UNO Q)"]) {
      const o = byLabel(items, l);
      const ov = [0, 1, 2].every((k) => xyRange(sw, k)[0] < xyRange(o, k)[1] && xyRange(o, k)[0] < xyRange(sw, k)[1]);
      assert.ok(!ov, `${name}: the arm at ${deg} deg hits ${l}`);
    }
  }
  // the LED matrix: the arm's whole swing stays off it (seen from above)
  const led = A.apply(jim.matrix, [jim.led[0], jim.led[1], jim.led[5]]), led1 = A.apply(jim.matrix, [jim.led[3], jim.led[4], jim.led[5]]);
  const L = det.layout;
  if (L.servo.on === "posts") {
    for (const deg of [-45, -30, -15, 0, 15, 30, 45]) {
      const m = A.chain(A.T(px, py, pz), A.Rz(deg), A.T(-px, -py, -pz), arm.matrix);
      const sw = { ...arm, matrix: m };
      const ov = [0, 1].every((k) => xyRange(sw, k)[0] < Math.max(led[k], led1[k]) && Math.min(led[k], led1[k]) < xyRange(sw, k)[1]);
      assert.ok(!ov, `${name}: the arm at ${deg} deg passes over jim's LED matrix`);
    }
  }
  const body = items.find((i) => i.label.endsWith(" servo"));
  const plateTop = zRange(byLabel(items, "chassis plate"))[1];
  const posts = items.filter((i) => / servo post$/.test(i.label));
  if (L.servo.on === "posts") {
    // the mount on 4 posts: each post on a plate hole, under one of the mount's 4 Technic holes;
    // the servo body hangs clear of the plate
    assert.equal(posts.length, 4, `${name}: ${posts.length} servo posts`);
    const mount = byLabel(items, "servo mount"), inv = A.invert(det.frame);
    const { want: [ML, MW] } = STL.buildPart("sg90_mount", { servo: mount.params.servo });
    const mh = [[4, MW / 2 - 4], [4, MW / 2 + 4], [ML - 4, MW / 2 - 4], [ML - 4, MW / 2 + 4]].map((h) => A.apply(A.mul(inv, mount.matrix), [...h, 0]));
    for (const post of posts) {
      const pb = boxIn(post, inv), cx = (pb[0] + pb[3]) / 2, cy = (pb[1] + pb[4]) / 2;
      assert.ok(near((cx - 4) % 8, 0, 0.01) && near((cy - 4) % 8, 0, 0.01), `${name}: servo post off the plate holes at ${cx}, ${cy}`);
      assert.ok(near(pb[2], LY.PT, 0.01), `${name}: servo post bottom`);
      assert.ok(mh.some((h) => near(h[0], cx, 0.01) && near(h[1], cy, 0.01) && near(h[2], pb[5], 0.01)), `${name}: no mount hole on the post at ${cx}, ${cy}`);
    }
    assert.ok(zRange(body)[0] >= plateTop + 0.5 - 1e-6, `${name}: servo body bottom ${zRange(body)[0]} vs plate ${plateTop}`);
  } else {
    // standing: the servo body on the plate or the table
    assert.equal(posts.length, 0);
    assert.ok(near(zRange(body)[0], plateTop, 0.01) || near(zRange(body)[0], 0, 0.01), `${name}: servo body bottom ${zRange(body)[0]}`);
  }
  assert.ok(near(zRange(byLabel(items, "jim's tray"))[0], plateTop, 0.01), `${name}: tray on the plate`);
  assert.ok(A.extent(items).lo[2] > -0.05);
}

ok("matrices: rotate then translate; invert", () => {
  const m = A.chain(A.T(10, 0, 0), A.Rz(90));
  const p = A.apply(m, [1, 0, 0]);
  assert.ok(near(p[0], 10) && near(p[1], 1) && near(p[2], 0), String(p));
  const q = A.apply(A.Rx(90), [0, 1, 0]);
  assert.ok(near(q[2], 1) && near(q[1], 0), String(q));
  const back = A.apply(A.mul(A.invert(m), m), [3, 4, 5]);
  assert.ok(near(back[0], 3, 1e-9) && near(back[1], 4, 1e-9) && near(back[2], 5, 1e-9));
});
ok("car: each wheel's axle goes through its bracket's shaft hole (review: the turned bracket was 17.6 mm off)", () => {
  for (const [nx, ny] of [...PLATES, [10, 6], [8, 6]]) {
    const det = {};
    const it = A.assemble(ttCar(nx, ny), det);
    const inv = A.invert(det.frame);
    for (const side of ["left", "right"]) {
      const mount = byLabel(it, `${side} motor mount`), wheel = byLabel(it, `${side} wheel`);
      // shaft hole centre in the bracket's own frame: wall drawn at y 0..3, hole at x 11.2, z TT_AXIS_H
      const hole = A.apply(inv, A.apply(mount.matrix, [11.2, 1.5, STL.TT_AXIS_H]));
      const axle = A.apply(inv, A.apply(wheel.matrix, [0, 0, 0]));
      const wa = A.apply(wheel.matrix, [0, 0, 0]);
      assert.ok(near(hole[0], axle[0], 0.01) && near(hole[2], axle[2], 0.01), `${nx}x${ny} ${side}: hole ${hole} axle ${axle}`);
      assert.ok(near(wheel.axle[0], wa[0], 1e-9) && near(wheel.axle[1], wa[2], 1e-9));
    }
  }
});
ok("car: the mounts' pin holes land on plate holes; the shafts 1.6 mm apart", () => {
  for (const [nx, ny] of [...PLATES, [10, 6]]) {
    const det = {};
    const it = A.assemble(ttCar(nx, ny), det);
    const inv = A.invert(det.frame);
    const plateHoles = [];
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) plateHoles.push([4 + 8 * i, 4 + 8 * j]);
    for (const side of ["left", "right"]) {
      const m = A.mul(inv, byLabel(it, `${side} motor mount`).matrix);
      for (const x of [12, 20, 28]) {
        const h = A.apply(m, [x, 10, 0]);
        const d = Math.min(...plateHoles.map((p) => Math.hypot(p[0] - h[0], p[1] - h[1])));
        assert.ok(d <= 0.05, `${nx}x${ny} ${side} mount hole x${x}: ${d.toFixed(2)} mm from the nearest plate hole`);
        assert.ok(near(h[2], LY.PT, 0.01), `${nx}x${ny}: mount underside on the plate top`);
      }
    }
    const lw = A.apply(inv, A.apply(byLabel(it, "left wheel").matrix, [0, 0, 0]))[0];
    const rw = A.apply(inv, A.apply(byLabel(it, "right wheel").matrix, [0, 0, 0]))[0];
    assert.ok(near(Math.abs(lw - rw), 1.6, 0.01), `${nx}x${ny}: axles ${lw} / ${rw}`);
  }
});
ok("car: the deck sits between the axle and the caster (the wheels at the back), so the car can't tip backwards", () => {
  for (const [nx, ny] of PLATES) for (const battery of Object.keys(BATTERIES)) {
    const det = {};
    A.assemble(ttCar(nx, ny, "maker_drive", battery), det);
    const L = det.layout, axle = L.mounts.ox + 11.2, caster = LY.casterBox(8 * nx, 8 * ny);
    const deckX = L.deck.tray[0] + 36;
    assert.ok(deckX > axle && deckX < caster[0], `${nx}x${ny} ${battery}: axle ${axle}, deck centre ${deckX}, caster ${caster[0]}`);
  }
});
ok("car: the 13.5 mm caster tips the car nose-up under 1 degree (decision D7), wheels still on the table", () => {
  const det = {};
  A.assemble(ttCar(12, 8), det);
  const tilt = Math.acos(det.frame[10]) * 180 / Math.PI;
  assert.ok(tilt > 0.1 && tilt < 1, `tilt ${tilt}`);
  assert.ok(det.frame[2] > 0, "nose up: the plate's +x axis rises");
});
for (const servo of ["sg90", "mg90s", "mg996r"]) {
  ok(`servo arm ${servo} (an older plan, no base plate): body on the table, arm above the mount, pivot on the arm, jim beside`, () => {
    const it = A.assemble(armPlan(servo, 5));
    const body = it.find((i) => i.label.endsWith(" servo"));
    assert.ok(near(zRange(body)[0], 0), `body bottom ${zRange(body)[0]}`);
    const mount = byLabel(it, "servo mount"), arm = byLabel(it, "servo arm");
    assert.ok(zRange(arm)[0] > zRange(mount)[1], "arm above the mount");
    assert.ok(zRange(body)[1] < zRange(arm)[0] + 0.01, "arm above the body");
    assert.ok(near(xyRange(arm, 0)[1] - xyRange(arm, 0)[0], 88, 0.1), "88 mm arm");
    const [px, , pz] = arm.wave.pivot;
    assert.ok(px > xyRange(arm, 0)[0] && px < xyRange(arm, 0)[1] && near(pz, zRange(arm)[0]), "pivot at the arm's axle");
    assert.ok(near(zRange(byLabel(it, "servo shaft"))[1], zRange(arm)[0], 0.01), "the shaft reaches the arm");
    assert.ok(A.extent(it).lo[2] > -0.05);
    assert.equal(it.filter((i) => i.componentId === "unoq").length, 1);
  });
}
ok("other plans: jim's tray first, then the printed parts in a row, centred; one TT motor gets its motor, driver and battery", () => {
  const it = A.assemble({ stl: [{ name: "tt_motor_mount", params: {} }, { name: "unoq_tray", params: {} }],
                          wiring: [{ from: "L298N ENA", to: "UNO Q D5" }], have: ["4xAA battery pack"] });
  assert.deepEqual(it.map((i) => i.label), ["jim's tray", "jim (Arduino UNO Q)", "tt motor mount", "TT motor", "L298N motor driver",
                                            "4 x AA battery holder (Keystone 2477)"]);
  for (let a = 0; a < it.length; a++) for (let b = a + 1; b < it.length; b++) {
    if (/mount|TT motor/.test(it[a].label) && /mount|TT motor/.test(it[b].label)) continue;   // bolted together
    if (/jim/.test(it[a].label) && /jim/.test(it[b].label)) continue;
    assert.ok(xyRange(it[a], 0)[1] <= xyRange(it[b], 0)[0] + 0.01 || xyRange(it[b], 0)[1] <= xyRange(it[a], 0)[0] + 0.01, `${it[a].label} / ${it[b].label}`);
  }
  const motor = byLabel(it, "TT motor"), mount = byLabel(it, "tt motor mount");
  const hole = A.apply(mount.matrix, [11.2, 1.5, STL.TT_AXIS_H]);
  assert.ok(near(zRange(motor)[0] + 11.25, hole[2], 0.01), "the motor's shaft through the mount's hole");
  assert.ok(zRange(motor)[0] > 0, "the motor hangs on the wall, off the table");
  const ex = A.extent(it);
  assert.ok(near(ex.lo[0], -ex.hi[0], 0.01), `${ex.lo[0]} ${ex.hi[0]}`);
  const tray = byLabel(it, "jim's tray"), jim = byLabel(it, "jim (Arduino UNO Q)");
  assert.ok(near(zRange(jim)[0], zRange(tray)[0] + STL.TRAY.board_at[2] - 5, 0.01), "jim on the tray's standoffs");
});
ok("demo plans: assemble, jim once (1D regenerates them for Stage 1)", () => {
  for (const k of ["car", "arm"]) {
    const it = A.assemble(D.demoPlan(k));
    assert.ok(it.length > 3, k);
    assert.equal(it.filter((i) => i.componentId === "unoq").length, 1, k);
  }
});
// review (Stage 0+1): a layout that can't place things still shows jim once, the rest flagged
const jimOnce = (items, name) => assert.equal(items.filter((i) => i.componentId === "unoq").length, 1, `${name}: jim ${items.filter((i) => i.componentId === "unoq").length}x`);
for (const [nx, ny] of [[8, 5], [4, 3]]) {
  ok(`a ${nx} x ${ny} plate (too small for jim's tray): arm, IMU, TT car and LEGO car still draw jim once, misfits flagged`, () => {
    for (const plan of [servoPlan(nx, ny), servoPlan(nx, ny, "mg996r", 5, null), imuPlan(nx, ny), ttCar(nx, ny), legoCar(nx, ny)]) {
      const det = {};
      const it = A.assemble(plan, det);
      const name = `${plan.goal} ${nx}x${ny}`;
      assert.ok(it.length > 2, name);
      jimOnce(it, name);
      const jim = it.find((i) => i.componentId === "unoq");
      assert.ok(jim.fit === false && jim.why, `${name}: jim not flagged`);
      assert.ok(near(zRange(jim)[0], 0, 0.01) || zRange(jim)[0] > 0, name);
      for (const x of it.filter((i) => i.fit === false)) assert.ok(x.why && zRange(x)[0] > -0.01, `${name}: ${x.label}`);
    }
  });
}
ok("MG996R arm: no room on a 14 x 8 plate, so the servo, its mount and arm are flagged fit: false with a why", () => {
  const it = A.assemble(servoPlan(14, 8, "mg996r", 5, null));
  for (const l of ["servo mount", "MG996R servo", "servo arm"]) {
    const x = byLabel(it, l);
    assert.ok(x.fit === false && /no room/.test(x.why), l);
  }
  jimOnce(it, "mg996r");
  assert.ok(it.every((i) => !/servo post/.test(i.label)));
  const posts = A.assemble(servoPlan(14, 8, "mg996r", 5, 4)).filter((i) => /servo post/.test(i.label));
  assert.ok(posts.length === 4 && posts.every((p) => p.fit === false), "printed posts it can't use wait beside it");
});
ok("power: a desk plan ('power bank ... or your computer', no bank listed) draws no bank; a car or a listed bank does", () => {
  const desk = { from: "power bank USB-C (5 V, 3 A) or your computer", to: "UNO Q USB-C" };
  assert.equal(A.planParts({ wiring: [desk], have: [], need: [] }).power, null);
  assert.equal(A.planParts({ wiring: [desk], have: ["Anker power bank"], need: [] }).power, "power_bank_5v3a");
  assert.equal(A.planParts({ wiring: [{ from: "power bank USB-C (5 V, 3 A)", to: "UNO Q USB-C" }] }).power, "power_bank_5v3a");
  assert.equal(A.planParts({ wiring: [{ from: "battery +", to: "UNO Q VIN" }], have: ["2S LiPo"] }).power, null);
  const it = A.assemble({ ...imuPlan(12, 8), wiring: [desk] });
  assert.ok(!it.some((i) => i.componentId === "power_bank_5v3a"), "IMU desk plan draws no bank");
});
ok("LiPo by cell count: '3S LiPo 11.1V' -> lipo_3s, '2S lipo' and 'LiPo' -> lipo_2s", () => {
  assert.equal(A.planParts({ have: ["3S LiPo 11.1V"], wiring: [{ from: "battery +", to: "UNO Q VIN" }] }).battery, "lipo_3s");
  assert.equal(A.planParts({ have: ["2S lipo"] }).battery, "lipo_2s");
  assert.equal(A.planParts({ have: ["LiPo battery"] }).battery, "lipo_2s");
  const it = A.assemble({ ...ttCar(14, 10, "tb6612_sparkfun", "lipo_2s"), have: ["3S LiPo 11.1V"] });
  assert.ok(it.some((i) => i.componentId === "lipo_3s" && /3S/.test(i.label)));
});
ok("LEGO car: the plan's LEGO wheels are drawn, lying on the table beside the plate", () => {
  const it = A.assemble({ ...legoCar(14, 10), have: ["LEGO Double Motor", "LEGO wheels"] });
  const w = it.filter((i) => /LEGO wheel$/.test(i.label));
  assert.equal(w.length, 2);
  for (const x of w) assert.ok(near(zRange(x)[0], 0, 0.01) && x.componentId === "lego_technic");
});
ok("a plan with nothing to print (\"what can you build\") still shows jim, LED matrix up, on the table", () => {
  const it = A.assemble({ goal: "", board: "unoq", have: ["Arduino UNO Q (jim)"], stl: [] });
  assert.equal(it.length, 1);
  assert.ok(it[0].componentId === "unoq" && it[0].matrix[10] > 0.999 && near(zRange(it[0])[0], 0, 1e-9));
});
ok("junk plans -> [] (never throws)", () => {
  for (const p of [null, undefined, {}, { stl: "x" }, { stl: [null, 5, { name: "nope" }] }, { stl: [{ name: "__proto__" }] }]) {
    assert.deepEqual(A.assemble(p), []);
  }
});
ok("piece shapes: printed parts carry meshes + name + params, bought parts a componentId, models a frame box", () => {
  for (const plan of [ttCar(14, 10), servoPlan(14, 8), imuPlan(12, 8), legoCar(12, 8)]) {
    for (const x of A.assemble(plan)) {
      if (x.printed) {
        assert.ok(x.shells.length && x.shells[0].length % 9 === 0 && x.name && x.params, x.label);
      } else {
        assert.ok(!x.shells && ["box", "cylinder", "model"].includes(x.kind), x.label);
        if (!/servo shaft/.test(x.label)) assert.ok(typeof x.componentId === "string", `${x.label}: componentId`);
      }
      if (x.kind === "model") {
        assert.ok(["unoq", "driver", "power_bank"].includes(x.model) && x.box.length === 6, x.label);
        assert.deepEqual(x.size, [...(x.componentId === "unoq" ? [68.58, 53.34, 1.0] : x.size)]);
      }
    }
  }
});

// ── marker pose: the vendored js-aruco2 + arpose.js, end to end, in a sandbox ──
import vm from "node:vm";
const ctx = vm.createContext({ Math, Array, Object, Number, Uint8ClampedArray, Int32Array, Float32Array, Error, console });
for (const f of ["svd.js", "posit1.js", "cv.js", "aruco.js"]) vm.runInContext(readFileSync(join(SITE, "vendor", "js-aruco2", f), "utf8"), ctx, { filename: f });
const { POS, AR } = ctx;

// a scene in three.js camera space (right-handed, camera looks down -z): a marker
// centred at C, its local axes the columns of Q (z = out of the paper, toward the camera)
function rot(ax, deg) {
  const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return ax === "x" ? [[1, 0, 0], [0, c, -s], [0, s, c]] : ax === "y" ? [[c, 0, s], [0, 1, 0], [-s, 0, c]] : [[c, -s, 0], [s, c, 0], [0, 0, 1]];
}
const mm3 = (A, B) => A.map((r, i) => B[0].map((_, j) => r.reduce((s, _, k) => s + A[i][k] * B[k][j], 0)));
const mv = (A, v) => A.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
function scene(C, Q, f, W, H, h) {
  const world = (p) => mv(Q, p).map((v, i) => v + C[i]);
  const px = (p) => { const [x, y, z] = world(p); return { x: W / 2 + f * x / -z, y: H / 2 - f * y / -z }; };
  return { world, corners: [[-h, h, 0], [h, h, 0], [h, -h, 0], [-h, -h, 0]].map(px) };
}
if (P) {
  for (const [name, Q, C] of [["facing the camera", rot("z", 0), [0, 0, -400]],
                              ["tilted like a table, turned 30 deg", mm3(rot("x", -55), rot("z", 30)), [25, -40, -350]],
                              ["off to the side, far", mm3(rot("y", 25), rot("x", -40)), [-120, 60, -900]]]) {
    ok(`pose round trip: ${name}`, () => {
      const W = 640, H = 480, f = P.focalFor(W, H), h = P.MARKER_MM / 2;
      const sc = scene(C, Q, f, W, H, h);
      const pose = new POS.Posit(P.MARKER_MM, f).pose(P.centerCorners(sc.corners, W, H));
      assert.ok(P.plausible(pose), "plausible");
      const M = P.poseToMatrix(...Object.values(P.choosePose(pose, null)).slice(0, 2));
      for (const p of [[0, 0, 0], [h, h, 0], [10, -5, 30], [-20, 15, 60]]) {    // incl. points ABOVE the marker
        const got = A.apply(M, p), want = sc.world(p);
        const err = Math.hypot(...got.map((v, i) => v - want[i]));
        assert.ok(err < 0.02 * -C[2], `point ${p}: got ${got.map((v) => v.toFixed(1))} want ${want.map((v) => v.toFixed(1))}`);
      }
    });
  }
  ok("smooth: halfway, and big jumps are taken at once", () => {
    const a = P.poseToMatrix(rot("z", 0), [0, 0, 400]), b = P.poseToMatrix(rot("z", 40), [10, 0, 400]);
    const m = P.smooth(a, b, 0.5);
    assert.ok(near(m[12], 5, 1e-6));
    const angle = Math.atan2(m[1], m[0]) * 180 / Math.PI;
    assert.ok(near(Math.abs(angle), 20, 0.01), `angle ${angle}`);
    const far = P.poseToMatrix(rot("z", 0), [200, 0, 400]);
    assert.deepEqual(P.smooth(a, far, 0.5), far);
  });
  ok("levelPose: tilt from gravity, heading and position kept; a wall marker untouched", () => {
    const up = [0, Math.cos(0.7), Math.sin(0.7)];                  // camera pitched down ~40 deg
    // a noisy top-down pose: normal 12 deg off gravity, turned 30 deg
    const tableQ = mm3(rot("x", -50), rot("z", 30));
    const noisy = mm3(rot("y", 12), tableQ);
    const M = P.poseToMatrix([[1, 0, 0], [0, 1, 0], [0, 0, 1]], [0, 0, 400]);
    const fake = M.slice();
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) fake[c * 4 + r] = noisy[r][c];
    const L = P.levelPose(fake, up);
    assert.ok(near(L[8], up[0], 1e-9) && near(L[9], up[1], 1e-9) && near(L[10], up[2], 1e-9), "normal = up");
    const det = L[0] * (L[5] * L[10] - L[9] * L[6]) - L[4] * (L[1] * L[10] - L[9] * L[2]) + L[8] * (L[1] * L[6] - L[5] * L[2]);
    assert.ok(near(det, 1, 1e-9), "still a rotation");
    assert.deepEqual([L[12], L[13], L[14]], [fake[12], fake[13], fake[14]]);
    // heading: the marker's x axis stays close to where Posit put it
    assert.ok(L[0] * fake[0] + L[1] * fake[1] + L[2] * fake[2] > 0.95);
    const wall = M.slice();                                          // normal facing the camera: 50 deg from up
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) wall[c * 4 + r] = (r === c ? 1 : 0);
    assert.deepEqual(P.levelPose(wall, up), wall);
  });
  ok("quaternions round-trip", () => {
    const M = P.poseToMatrix(mm3(rot("x", -60), rot("z", 120)), [1, 2, 3]);
    const back = P.quatToMat(P.matToQuat(M), [M[12], M[13], M[14]]);
    M.forEach((v, i) => assert.ok(near(v, back[i], 1e-9), `${i}`));
  });
  ok("plausible rejects junk", () => {
    assert.equal(P.plausible(null), false);
    assert.equal(P.plausible({ bestTranslation: [0, 0, -5], bestError: 1 }), false);
    assert.equal(P.plausible({ bestTranslation: [0, 0, NaN], bestError: 1 }), false);
  });

  // draw the printed marker into an RGBA image (as the camera would see it, square
  // on), detect it, and check the id and distance
  ok("detector finds the jim marker in a drawn frame; Posit gives the right distance", () => {
    const W = 640, H = 480, cell = 20;                 // 8 black cells = 160 px across
    const dict = new AR.Dictionary("ARUCO_MIP_36h12");
    const code = dict.codeList[P.MARKER_ID];
    const n = 6, x0 = 200, y0 = 120;
    const data = new Uint8ClampedArray(W * H * 4).fill(255);
    const paint = (cx, cy, v) => {
      for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) {
        const i = ((y0 + cy * cell + y) * W + (x0 + cx * cell + x)) * 4;
        data[i] = data[i + 1] = data[i + 2] = v;
      }
    };
    for (let cy = 0; cy < n + 2; cy++) for (let cx = 0; cx < n + 2; cx++) {
      const inner = cx > 0 && cy > 0 && cx <= n && cy <= n;
      paint(cx, cy, inner && code[(cy - 1) * n + (cx - 1)] === "1" ? 255 : 0);
    }
    const found = new AR.Detector({ dictionaryName: "ARUCO_MIP_36h12" }).detect({ width: W, height: H, data });
    const m = found.find((k) => k.id === P.MARKER_ID);
    assert.ok(m, `found ids ${found.map((k) => k.id)}`);
    // corner 0 is the printed top-left
    assert.ok(m.corners[0].x < m.corners[1].x && m.corners[0].y < m.corners[3].y, JSON.stringify(m.corners));
    const f = P.focalFor(W, H);
    const pose = new POS.Posit(P.MARKER_MM, f).pose(P.centerCorners(m.corners, W, H));
    const want = f * P.MARKER_MM / (8 * cell);
    assert.ok(Math.abs(pose.bestTranslation[2] - want) / want < 0.05, `z ${pose.bestTranslation[2]} want ${want}`);
    // facing the camera: the anchor's z points back at the viewer (+z in three)
    const M = P.poseToMatrix(pose.bestRotation, pose.bestTranslation);
    assert.ok(M[10] > 0.95, `z axis ${M.slice(8, 11)}`);
  });
}

// A real camera view: the marker lying on a table, seen from above and in front,
// rendered with true perspective (each pixel ray-cast onto the marker plane). The
// detector + Posit + choosePose must put points ABOVE the table back above it, at
// every distance, including far away where the mirror solution nearly fits.
function renderMarker(C, Q, f, W, H, blackMm, code) {
  const data = new Uint8ClampedArray(W * H * 4);
  const n = [Q[0][2], Q[1][2], Q[2][2]], cell = blackMm / 8;
  const nC = n[0] * C[0] + n[1] * C[1] + n[2] * C[2];
  for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) {
    const d = [(u + 0.5 - W / 2) / f, -(v + 0.5 - H / 2) / f, -1];
    const s = nC / (n[0] * d[0] + n[1] * d[1] + n[2] * d[2]);
    let val = 140;                                                       // the table
    if (s > 0) {
      const X = d.map((x) => x * s), r = X.map((x, i) => x - C[i]);
      const lx = Q[0][0] * r[0] + Q[1][0] * r[1] + Q[2][0] * r[2], ly = Q[0][1] * r[0] + Q[1][1] * r[1] + Q[2][1] * r[2];
      const cx = Math.floor(lx / cell + 5), cy = Math.floor(-ly / cell + 5);    // 10 cells across; row 0 = printed top
      if (cx >= 0 && cx < 10 && cy >= 0 && cy < 10) {
        const black = cx >= 1 && cx <= 8 && cy >= 1 && cy <= 8;
        const bit = cx >= 2 && cx <= 7 && cy >= 2 && cy <= 7 && code[(cy - 2) * 6 + (cx - 2)] === "1";
        val = black && !bit ? 0 : 255;
      }
    }
    const i = (v * W + u) * 4;
    data[i] = data[i + 1] = data[i + 2] = val; data[i + 3] = 255;
  }
  return { width: W, height: H, data };
}
if (P) {
  const code = new AR.Dictionary("ARUCO_MIP_36h12").codeList[P.MARKER_ID];
  const det = new AR.Detector({ dictionaryName: "ARUCO_MIP_36h12" });
  // the phone looks down at the table 50 degrees; the marker 25-70 cm ahead, turned
  // 80 mm marker to ~55 cm; a 150 mm one (marker.html?mm=150) to ~1 m
  for (const [dist, yaw, side, mmk] of [[250, 0, 0, 80], [400, 25, 40, 80], [550, -40, -60, 80], [700, 70, 30, 150], [900, 10, 0, 150]]) {
    ok(`perspective view ${dist} mm, ${mmk} mm marker, turned ${yaw} deg: found, and 'up' stays up`, () => {
      const W = 640, H = 480, f = P.focalFor(W, H);                         // the iPhone's camera frame
      const Q = mm3(rot("x", -50), rot("z", yaw));                          // table normal = world up, camera pitched down 40
      const C = [side, -0.1 * dist, -dist];                                 // a little below the middle of the view
      const img = renderMarker(C, Q, f, W, H, mmk, code);
      const m = det.detect(img).find((k) => k.id === P.MARKER_ID);
      assert.ok(m, "marker not found");
      const pose = new POS.Posit(mmk, f).pose(P.centerCorners(m.corners, W, H));
      assert.ok(P.plausible(pose));
      // world up in camera coords: the camera is pitched down 40 deg -> up = (0, cos40, sin40)
      const up = [0, Math.cos(40 * Math.PI / 180), Math.sin(40 * Math.PI / 180)];
      const pick = P.choosePose(pose, null, up);
      const M = P.poseToMatrix(pick.R, pick.t);
      const world = (p) => mv(Q, p).map((v, i) => v + C[i]);
      for (const p of [[0, 0, 0], [0, 0, 40], [20, -10, 80]]) {
        const got = A.apply(M, p), want = world(p);
        const err = Math.hypot(...got.map((v, i) => v - want[i]));
        assert.ok(err < 0.06 * dist, `${p}: got ${got.map((v) => v.toFixed(0))} want ${want.map((v) => v.toFixed(0))} (err ${err.toFixed(1)})`);
      }
    });
  }
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

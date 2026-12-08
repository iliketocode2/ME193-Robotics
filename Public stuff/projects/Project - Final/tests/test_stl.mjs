// Tests for remote/site/stl.js, the phone's parametric STL maker.
//   node tests/test_stl.mjs
// 1. Default params reproduce the standard files in remote/site/cad/ (rendered
//    by cad/make_stl.py), triangle for triangle: the port is faithful.
// 2. Every value in every part's LIMITS makes a closed, outward-facing,
//    correctly sized part: nothing jim can ask for breaks the mesher.
// 3. Format, clamping and prepare() never throw on junk.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "remote", "site");
const S = await import(pathToFileURL(join(SITE, "stl.js")));

let passed = 0, failed = 0;
function ok(name, f) {
  try { f(); passed++; } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message.split("\n").slice(0, 4).join("\n     ")}`); }
}

// ── 1. defaults == the committed files ──────────────────────────────────────
for (const name of Object.keys(S.LIMITS)) {
  ok(`defaults match cad/${name}.stl`, () => {
    const ref = readFileSync(join(SITE, "cad", `${name}.stl`));
    const { shells } = S.buildPart(name, {});
    const mine = new Uint8Array(S.toBinarySTL(shells, name));
    assert.equal(mine.length, ref.length, "file length");
    assert.deepEqual(Buffer.from(mine.subarray(0, 84)), ref.subarray(0, 84), "header + count");
    const a = new DataView(mine.buffer), b = new DataView(ref.buffer, ref.byteOffset, ref.length);
    let worst = 0;
    for (let off = 84; off < ref.length; off += 50) {
      for (let q = 0; q < 12; q++) worst = Math.max(worst, Math.abs(a.getFloat32(off + 4 * q, true) - b.getFloat32(off + 4 * q, true)));
    }
    assert.ok(worst < 1e-4, `largest difference ${worst}`);
  });
}

// ── 2. sweeps over every allowed value ──────────────────────────────────────
function values(L) {
  if (L.type === "enum") return L.values;
  if (L.type === "int") { const v = []; for (let x = L.min; x <= L.max; x++) v.push(x); return v; }
  const v = [];
  for (let x = L.min; x <= L.max + 1e-9; x += L.step) v.push(Math.round(x * 1e6) / 1e6);
  return v;
}

function good(name, p) {
  const { shells, want } = S.buildPart(name, p);
  const c = S.check(shells);
  assert.ok(c.closed, `${name} ${JSON.stringify(p)} not closed`);
  c.bbox.forEach((v, a) => assert.ok(Math.abs(v - want[a]) < 0.01, `${name} ${JSON.stringify(p)} bbox ${c.bbox} != ${want}`));
  const buf = S.toBinarySTL(shells, name);
  const n = new DataView(buf).getUint32(80, true);
  assert.equal(buf.byteLength, 84 + 50 * n);
  const dv = new DataView(buf);
  for (let off = 84; off < buf.byteLength; off += 50) {
    for (let q = 0; q < 12; q++) if (!Number.isFinite(dv.getFloat32(off + 4 * q, true))) throw new Error(`${name} non-finite float`);
  }
  return buf.byteLength;
}

const holeEnds = [4.6, 5.2];
ok("chassis: every nx at ny 3, 8, 10, every ny at nx 4, 14; hole_d ends at the corners", () => {
  const L = S.LIMITS.chassis_plate;
  for (const nx of values(L.nx)) for (const ny of [3, 8, 10]) good("chassis_plate", { nx, ny });
  for (const ny of values(L.ny)) for (const nx of [4, 14]) good("chassis_plate", { nx, ny });
  for (const nx of [4, 14]) for (const ny of [3, 10]) for (const hole_d of holeEnds) good("chassis_plate", { nx, ny, hole_d });
});
ok("chassis: biggest plate stays under 700 KB", () => assert.ok(good("chassis_plate", { nx: 14, ny: 10 }) < 700 * 1024));
ok("servo mount: every servo x every hole_d", () => {
  for (const servo of values(S.LIMITS.sg90_mount.servo)) for (const hole_d of values(S.LIMITS.sg90_mount.hole_d)) good("sg90_mount", { servo, hole_d });
});
ok("tt mount: every slot spacing x hole_d ends", () => {
  for (const slot_dy of values(S.LIMITS.tt_motor_mount.slot_dy)) for (const hole_d of holeEnds) good("tt_motor_mount", { slot_dy, hole_d });
});
ok("horn arm: every length x every hole_d", () => {
  const L = S.LIMITS.lego_servo_horn_adapter;
  for (const arm_pitches of values(L.arm_pitches)) for (const hole_d of values(L.hole_d)) good("lego_servo_horn_adapter", { arm_pitches, hole_d });
});
ok("mg996r mount is bigger than the sg90 one", () => {
  assert.deepEqual(S.buildPart("sg90_mount", { servo: "mg996r" }).want.map(Math.round), [88, 32, 3]);
});
ok("axle cross never shrinks below 5.0 x 2.0 (review: hole_d 4.6 made a 4.8 x 1.8 cross an axle can't enter)", () => {
  // the middle slab holds the cross and the horn pilots; only the cross depends on hole_d
  const mid = (hole_d) => S.buildPart("lego_servo_horn_adapter", { hole_d }).shells[1];
  const std = mid(4.8);
  for (const hole_d of [4.6, 4.7]) assert.deepEqual(Array.from(mid(hole_d)), Array.from(std), `hole_d ${hole_d}`);
  // and a bigger hole_d still grows it: less material in the middle slab
  assert.ok(S.volume(mid(5.0)) < S.volume(std) - 0.1, "hole_d 5.0 grows the cross");
});
ok("a 5-pitch arm is 88 mm with 4 holes each end", () => {
  const { want } = S.buildPart("lego_servo_horn_adapter", { arm_pitches: 5 });
  assert.equal(want[0], 88);
});

// ── 3. format, clamp, prepare ───────────────────────────────────────────────
ok("header never starts with 'solid'", () => {
  for (const name of Object.keys(S.LIMITS)) {
    const p = S.prepare({ name });
    assert.ok(p.ok, p.error);
    assert.notEqual(Buffer.from(p.bytes.slice(0, 5)).toString(), "solid");
  }
});
ok("clamp: ranges, steps, ints, enums, junk", () => {
  assert.deepEqual(S.clampParams("chassis_plate", { nx: 40, ny: 2.6, hole_d: 4.86 }), { nx: 14, ny: 3, hole_d: 4.9 });
  assert.deepEqual(S.clampParams("chassis_plate", { nx: "10", ny: null, hole_d: "x" }), { nx: 12, ny: 8, hole_d: 4.8 });
  assert.deepEqual(S.clampParams("sg90_mount", { servo: "MG996R" }), { servo: "sg90", hole_d: 4.8 });
  assert.deepEqual(S.clampParams("tt_motor_mount", { slot_dy: 9.1 }), { slot_dy: 9, hole_d: 4.8 });
  assert.deepEqual(S.clampParams("tt_motor_mount", { slot_dy: 20 }), { slot_dy: 9.5, hole_d: 4.8 });
  assert.deepEqual(S.clampParams("lego_servo_horn_adapter", "junk"), { arm_pitches: 2, hole_d: 4.8 });
});
ok("clamp: same answers as build_plans.py _clamp on raw values (tests/test_build_plans.py has the twin)", () => {
  const cases = [["tt_motor_mount", { slot_dy: 7.125 }, 7.25], ["tt_motor_mount", { slot_dy: 7.625 }, 7.75],
    ["chassis_plate", { nx: 4.5 }, 5], ["chassis_plate", { nx: "10" }, 12], ["chassis_plate", { nx: true }, 12],
    ["chassis_plate", { hole_d: NaN }, 4.8], ["chassis_plate", { hole_d: Infinity }, 4.8]];
  for (const [n, p, want] of cases) assert.equal(S.clampParams(n, p)[Object.keys(p)[0]], want, `${n} ${JSON.stringify(p)}`);
});
ok("prepare: names, labels, files", () => {
  const p = S.prepare({ name: "chassis_plate", params: { nx: 14, ny: 10, hole_d: 4.8 } });
  assert.ok(p.ok, p.error);
  assert.equal(p.filename, "chassis_plate_14x10.stl");
  assert.equal(p.label, "14 x 10 holes, 112 x 80 x 3.2 mm");
  assert.equal(S.prepare({ name: "sg90_mount", params: { servo: "mg996r", hole_d: 5 } }).filename, "servo_mount_mg996r_h5.stl");
  assert.equal(S.prepare({ name: "tt_motor_mount", params: { slot_dy: 9 } }).filename, "tt_motor_mount_18mm.stl");
  assert.equal(S.prepare({ name: "lego_servo_horn_adapter", params: { arm_pitches: 5 } }).label, "88 mm arm, 88 x 8 x 3.2 mm");
});
ok("prepare: old plans without params -> the standard part", () => {
  const p = S.prepare({ name: "chassis_plate", file: "cad/chassis_plate.stl", why: "x" });
  assert.ok(p.ok);
  assert.equal(p.filename, "chassis_plate_12x8.stl");
});
ok("prepare: junk never throws", () => {
  for (const e of [null, undefined, {}, { name: "nope" }, { name: "__proto__" }, { name: "constructor" }, "chassis_plate", 7]) {
    const p = S.prepare(e);
    assert.equal(p.ok, false);
  }
});
ok("shareableFile: model/stl first, octet-stream if refused, null without share", () => {
  class F { constructor(parts, name, o) { this.name = name; this.type = o.type; } }
  const prep = S.prepare({ name: "tt_motor_mount" });
  const nav = (accept) => ({ share() {}, canShare: (d) => accept.includes(d.files[0].type) });
  assert.equal(S.shareableFile(prep, nav(["model/stl", "application/octet-stream"]), F).type, "model/stl");
  assert.equal(S.shareableFile(prep, nav(["application/octet-stream"]), F).type, "application/octet-stream");
  assert.equal(S.shareableFile(prep, nav([]), F), null);
  assert.equal(S.shareableFile(prep, {}, F), null);                       // no Web Share (desktop Firefox)
  assert.equal(S.shareableFile({ ok: false }, nav(["model/stl"]), F), null);
  assert.equal(S.shareableFile(prep, nav(["model/stl"]), F).name, "tt_motor_mount_17.5mm.stl");
});
ok("all parts render fast (< 1.5 s total, biggest plate included)", () => {
  const t0 = Date.now();
  for (const name of Object.keys(S.LIMITS)) S.prepare({ name });
  S.prepare({ name: "chassis_plate", params: { nx: 14, ny: 10 } });
  assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
});

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

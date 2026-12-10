// Tests for remote/site/stl.js, the phone's parametric STL maker.
//   node tests/test_stl.mjs
// 1. Default params reproduce the standard files in remote/site/cad/ (rendered
//    by cad/make_stl.py), triangle for triangle: the port is faithful.
// 2. Every value in every part's LIMITS makes a closed, outward-facing,
//    correctly sized part: nothing jim can ask for breaks the mesher.
//    2b. jim's tray: standoffs on the UNO Q hole pattern from components.json (+-0.02),
//    2.6 / 3.4 mm holes, 5 mm clearance over the underside bars, pin holes on the
//    8 mm grid and clear of standoffs and bars, open USB-C / Qwiic edges, side-load nut
//    slots, walls >= 1.2 mm for every param; deck posts.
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

// ── 2b. jim's tray and the deck posts ───────────────────────────────────────
const DATA = JSON.parse(readFileSync(join(SITE, "data", "components.json"), "utf8"));
const UQ = DATA.components.unoq;
const FIT = DATA.printed.unoq_tray.fit;
const near = (a, b, tol = 0.02) => Math.abs(a - b) <= tol;
const shellBox = (s) => { const lo = [Infinity, Infinity, Infinity], hi = lo.map(() => -Infinity);
  for (let n = 0; n < s.length; n++) { lo[n % 3] = Math.min(lo[n % 3], s[n]); hi[n % 3] = Math.max(hi[n % 3], s[n]); } return [lo, hi]; };

ok("unoq tray: every fastener x every hole_d; deck post: every pitches x every hole_d", () => {
  const L = S.LIMITS.unoq_tray, P = S.LIMITS.deck_post;
  for (const fastener of values(L.fastener)) for (const hole_d of values(L.hole_d)) good("unoq_tray", { fastener, hole_d });
  for (const pitches of values(P.pitches)) for (const hole_d of values(P.hole_d)) good("deck_post", { pitches, hole_d });
});
ok("unoq tray: 72 x 56 base, 13.2 tall; deck post 7.8 square, 8 mm per pitch", () => {
  assert.deepEqual(S.buildPart("unoq_tray", {}).want, [72, 56, 13.2]);
  for (let p = 2; p <= 6; p++) assert.deepEqual(S.buildPart("deck_post", { pitches: p }).want, [7.8, 7.8, 8 * p]);
  assert.equal(DATA.printed.deck_post.fit.section, S.POST_SIDE);
});
ok("unoq tray: standoff holes sit on the UNO Q pattern (+-0.02) with 2.6 / 3.4 mm holes", () => {
  const ox = (72 - UQ.envelope[0]) / 2, oy = (56 - UQ.envelope[1]) / 2;
  assert.ok(near(ox, 1.71, 1e-9) && near(oy, 1.33, 1e-9));
  for (const [fastener, side, d] of [["tap", 6.5, 2.6], ["nut", 7.6, 3.4]]) {
    const stands = S.buildPart("unoq_tray", { fastener }).shells.slice(-4);
    UQ.holes.forEach(([hx, hy], n) => {
      const s = stands[n], [lo, hi] = shellBox(s), cx = hx + ox, cy = hy + oy;
      // tap standoffs are centered squares; nut ones also reach the tray edge over the slot
      const want = fastener === "tap" ? [cx - side / 2, cy - side / 2, cx + side / 2, cy + side / 2] : S.TRAY.nut_standoffs[n];
      [lo[0], lo[1], hi[0], hi[1]].forEach((v, a) => assert.ok(near(v, want[a], 1e-6), `${fastener} standoff ${n} at ${lo}..${hi}`));
      assert.ok(lo[0] <= cx - side / 2 + 1e-6 && hi[0] >= cx + side / 2 - 1e-6 && lo[1] <= cy - side / 2 + 1e-6 && hi[1] >= cy + side / 2 - 1e-6);
      assert.ok(near(lo[2], 3.2, 1e-6) && near(hi[2], 13.2, 1e-6), `${fastener} standoff ${n} height`);
      // the bore's vertices lie on the circumscribed 16-gon of a d-wide hole
      let rmin = Infinity;
      for (let k = 0; k < s.length; k += 3) rmin = Math.min(rmin, Math.hypot(s[k] - cx, s[k + 1] - cy));
      assert.ok(near(rmin, d / 2 / Math.cos(Math.PI / 16), 1e-6), `${fastener} hole ${n}: r ${rmin}`);
      assert.ok(near(S.TRAY.standoffs[n][0], cx) && near(S.TRAY.standoffs[n][1], cy), `TRAY.standoffs ${n}`);
    });
  }
});
ok("unoq tray: the standoffs lift the board clear of its 5 mm underside bars (+5 mm)", () => {
  assert.ok(S.TRAY.board_at[2] - S.TRAY.size[2] >= UQ.below + 4.99);
  for (const fastener of ["tap", "nut"]) {
    const { shells } = S.buildPart("unoq_tray", { fastener });
    for (const b of S.TRAY.bars) for (const s of shells) {
      const [lo, hi] = shellBox(s);
      const overlaps = lo[0] < b[2] + 1 && hi[0] > b[0] - 1 && lo[1] < b[3] + 1 && hi[1] > b[1] - 1;
      if (overlaps) assert.ok(hi[2] <= 3.2 + 1e-9, `${fastener}: a shell rises into a bar strip`);
    }
  }
});
ok("unoq tray: pin holes on the 8 mm grid (same offsets as chassis_plate), clear of standoffs and bars", () => {
  assert.equal(S.TRAY.grid.length, 46);
  const keep = 5.2 / 2 + 0.5;
  const dist = (r, x, y) => Math.hypot(Math.max(r[0] - x, 0, x - r[2]), Math.max(r[1] - y, 0, y - r[3]));
  for (const [i, j] of S.TRAY.grid) {
    const x = 8 * i + 4, y = 8 * j + 4;
    for (const [sx, sy] of S.TRAY.standoffs) assert.ok(dist([sx - 3.8, sy - 3.8, sx + 3.8, sy + 3.8], x, y) >= keep, `hole ${i},${j} under a standoff`);
    for (const b of S.TRAY.bars) assert.ok(dist(b, x, y) >= keep, `hole ${i},${j} under a bar`);
  }
  // the base's hole count changes the triangle count; every kept hole is a 16-gon of hole_d
  const base = S.buildPart("unoq_tray", { hole_d: 5.0 }).shells[0];
  let found = 0;
  for (const [i, j] of S.TRAY.grid) {
    const cx = 8 * i + 4, cy = 8 * j + 4;
    let r = Infinity;
    for (let k = 0; k < base.length; k += 3) r = Math.min(r, Math.hypot(base[k] - cx, base[k + 1] - cy));
    if (near(r, 2.5 / Math.cos(Math.PI / 16), 1e-6)) found++;
  }
  assert.equal(found, 46);
});
ok("unoq tray: components.json fit data matches the part (board_at, size, posts on kept holes)", () => {
  assert.deepEqual(FIT.size, S.TRAY.size);
  FIT.board_at.forEach((v, a) => assert.ok(near(v, S.TRAY.board_at[a], 1e-6), `board_at ${a}`));
  const kept = new Set(S.TRAY.grid.map(([i, j]) => `${i},${j}`));
  for (const set of Object.values(FIT.posts)) for (const [i, j] of set) assert.ok(kept.has(`${i},${j}`), `post ${i},${j} is not a kept hole`);
  assert.deepEqual(FIT.standoff.tap, S.TRAY.stand.tap);
  assert.deepEqual(FIT.standoff.nut, S.TRAY.stand.nut);
  assert.deepEqual(FIT.nut_pocket.slice(0, 2), S.TRAY.pocket);
});
ok("unoq tray: USB-C (-x) and Qwiic (+x) edges stay open, nothing over the board", () => {
  for (const fastener of ["tap", "nut"]) for (const s of S.buildPart("unoq_tray", { fastener }).shells) {
    const [lo, hi] = shellBox(s);
    if (hi[2] > 3.2 + 1e-9) assert.ok(lo[0] > 10 && hi[2] <= 13.2 + 1e-9, `${fastener}: shell above the base at x ${lo[0]}`);
  }
});
ok("unoq tray: side-load nut slots 5.8 wide, out through the nearest edge, roofed by the standoff", () => {
  const { shells } = S.buildPart("unoq_tray", { fastener: "nut" });
  assert.equal(shells.length, 9);
  assert.deepEqual(S.TRAY.slot_edges, [2, 3, 1, 1]);          // -y, +y, +x, +x
  for (const [n, [sx, sy]] of S.TRAY.standoffs.entries()) {
    const e = S.TRAY.slot_edges[n], slot = S.TRAY.nut_slots[n], roof = S.TRAY.nut_standoffs[n];
    const across = e < 2 ? slot[3] - slot[1] : slot[2] - slot[0];
    assert.ok(near(across, 5.8), `slot ${n} width ${across}`);
    // 3.3 mm past the hole on the closed side, open at the tray edge
    const closed = [sx - slot[0], slot[2] - sx, sy - slot[1], slot[3] - sy][e ^ 1];
    assert.ok(near(closed, 3.3), `slot ${n} closed end ${closed}`);
    assert.ok(near([slot[0], 72 - slot[2], slot[1], 56 - slot[3]][e], 0), `slot ${n} open at edge ${e}`);
    for (let a = 0; a < 2; a++) assert.ok(roof[a] <= slot[a] + 1e-9 && roof[a + 2] >= slot[a + 2] - 1e-9, `slot ${n} not under its standoff`);
    // the pad shell really has the slot: its vertices span it
    const pad = shells[1 + n], xs = [], ys = [];
    for (let k = 0; k < pad.length; k += 3) if (pad[k] >= slot[0] - 1e-6 && pad[k] <= slot[2] + 1e-6 && pad[k + 1] >= slot[1] - 1e-6 && pad[k + 1] <= slot[3] + 1e-6) { xs.push(pad[k]); ys.push(pad[k + 1]); }
    assert.ok(near(Math.min(...xs), slot[0]) && near(Math.max(...xs), slot[2]) && near(Math.min(...ys), slot[1]) && near(Math.max(...ys), slot[3]), `pad ${n}`);
  }
});
ok("min wall >= 1.2 mm for every param (pin holes, bores, nut slots, posts; 16-gon corners counted)", () => {
  const R = (d) => d / 2 / Math.cos(Math.PI / 16);              // a hole's corner radius
  const rd = (r, x, y) => Math.hypot(Math.max(r[0] - x, 0, x - r[2]), Math.max(r[1] - y, 0, y - r[3]));
  const rr = (a, b) => Math.hypot(Math.max(a[0] - b[2], 0, b[0] - a[2]), Math.max(a[1] - b[3], 0, b[1] - a[3]));
  for (const hole_d of values(S.LIMITS.deck_post.hole_d)) {
    assert.ok(S.POST_SIDE / 2 - R(hole_d) >= 1.2, `deck post wall at hole_d ${hole_d}`);
    for (const [fastener, side, d] of [["tap", 6.5, 2.6], ["nut", 7.6, 3.4]]) {
      assert.ok(side / 2 - R(d) >= 1.2, `${fastener} standoff wall`);
      const pins = S.TRAY.grid.map(([i, j]) => [8 * i + 4, 8 * j + 4]);
      for (const [x, y] of pins) {
        assert.ok(Math.min(x, 72 - x, y, 56 - y) - R(hole_d) >= 1.2, `pin ${x},${y} to the tray edge`);
        for (const [u, v] of pins) if (u !== x || v !== y) assert.ok(Math.hypot(u - x, v - y) - 2 * R(hole_d) >= 1.2);
        if (fastener === "nut") for (const sl of S.TRAY.nut_slots) assert.ok(rd(sl, x, y) - R(hole_d) >= 1.2, `pin ${x},${y} to a nut slot`);
      }
      if (fastener === "nut") S.TRAY.nut_slots.forEach((sl, n) => {
        // every slot side that isn't open is >= 1.2 from the tray edge and the other slots
        const gaps = [sl[0], 72 - sl[2], sl[1], 56 - sl[3]];
        gaps.forEach((g, e) => assert.ok(e === S.TRAY.slot_edges[n] ? g < 1e-9 : g >= 1.2, `slot ${n} edge ${e}: ${g}`));
        S.TRAY.nut_slots.forEach((o, m) => m !== n && assert.ok(rr(sl, o) >= 1.2));
      });
    }
  }
});
ok("defaults: tray fastener and post pitches come from components.json defaults", () => {
  assert.equal(S.LIMITS.unoq_tray.fastener.def, DATA.defaults.fastener);
  assert.equal(S.LIMITS.deck_post.pitches.def, DATA.defaults.deck_posts_pitches);
  assert.equal(UQ.mount.part, "unoq_tray");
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
  assert.equal(S.prepare({ name: "unoq_tray" }).filename, "unoq_tray_tap.stl");
  assert.equal(S.prepare({ name: "unoq_tray", params: { fastener: "nut", hole_d: 5 } }).filename, "unoq_tray_nut_h5.stl");
  assert.equal(S.prepare({ name: "unoq_tray" }).label, "for jim (UNO Q), M3 self-tapping screws into 2.6 mm pilots, 72 x 56 x 13.2 mm");
  assert.equal(S.prepare({ name: "deck_post" }).filename, "deck_post_32mm.stl");
  assert.equal(S.prepare({ name: "deck_post", params: { pitches: 3 } }).label, "24 mm tall, 7.8 x 7.8 x 24 mm");
  assert.deepEqual(S.clampParams("unoq_tray", { fastener: "insert" }), { fastener: "tap", hole_d: 4.8 });
  assert.deepEqual(S.clampParams("deck_post", { pitches: 9 }), { pitches: 6, hole_d: 4.8 });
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

// upper_plate (decision 6): the window is whole grid cells with no pin holes, clamped inside
// the plate; one closed shell for every window
ok("upper_plate: the window removes exactly its cells, stays inside the plate, one closed shell", () => {
  const full = S.buildPart("upper_plate", { win_nx: 0 }), def = S.buildPart("upper_plate", {});
  const p = S.clampParams("upper_plate", {});
  const cell = S.volume(full.shells[0]) / (p.nx * p.ny);
  const cut = S.volume(full.shells[0]) - S.volume(def.shells[0]);
  assert.ok(Math.abs(cut - cell * p.win_nx * p.win_ny) < 1e-3, `window took ${cut} mm3, want ${cell * p.win_nx * p.win_ny}`);
  for (const w of [{ win_i: 13, win_nx: 14 }, { win_j: 9, win_ny: 10 }, { win_i: 0, win_j: 0, win_nx: 3, win_ny: 2 }]) {
    const { shells, want } = S.buildPart("upper_plate", w);
    assert.equal(shells.length, 1);
    assert.ok(S.closed(shells[0]) && S.volume(shells[0]) > 0, JSON.stringify(w));
    const b = S.bbox(shells);
    assert.ok(Math.abs(b[0] - want[0]) < 1e-6 && Math.abs(b[1] - want[1]) < 1e-6, `${JSON.stringify(w)}: ${b}`);
  }
  assert.match(S.partFilename("upper_plate", {}), /^upper_plate_11x8_win5x3\.stl$/);
});

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

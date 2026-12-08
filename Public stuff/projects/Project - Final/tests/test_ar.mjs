// Tests for the AR view's pure parts: remote/site/assembly.js (how a plan's parts go
// together) and remote/site/arpose.js (marker pose -> camera matrices).
//   node tests/test_ar.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..", "remote", "site");
const A = await import(pathToFileURL(join(SITE, "assembly.js")));
const STL = await import(pathToFileURL(join(SITE, "stl.js")));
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

const carPlan = { goal: "a robot car", stl: [
  { name: "chassis_plate", params: { nx: 14, ny: 10, hole_d: 4.8 } }, { name: "tt_motor_mount", params: { slot_dy: 8.75, hole_d: 4.8 } }] };
const armPlan = (servo, k) => ({ goal: "a robot arm that waves", stl: [
  { name: "sg90_mount", params: { servo, hole_d: 4.8 } }, { name: "lego_servo_horn_adapter", params: { arm_pitches: k, hole_d: 4.8 } }] });

ok("matrices: rotate then translate", () => {
  const m = A.chain(A.T(10, 0, 0), A.Rz(90));
  const p = A.apply(m, [1, 0, 0]);
  assert.ok(near(p[0], 10) && near(p[1], 1) && near(p[2], 0), String(p));
  const q = A.apply(A.Rx(90), [0, 1, 0]);
  assert.ok(near(q[2], 1) && near(q[1], 0), String(q));
});

for (const [nx, ny] of [[14, 10], [12, 8], [4, 3]]) {
  ok(`car ${nx}x${ny}: wheels on the table, nothing under it, caster touches`, () => {
    const it = A.assemble({ stl: [{ name: "chassis_plate", params: { nx, ny } }, { name: "tt_motor_mount", params: {} }] });
    assert.ok(it.length >= 8, `${it.length} pieces`);
    for (const w of ["left wheel", "right wheel", "caster"]) assert.ok(near(zRange(byLabel(it, w))[0], 0), `${w} bottom ${zRange(byLabel(it, w))[0]}`);
    const lo = A.extent(it).lo[2];
    assert.ok(lo > -0.05, `lowest point ${lo}`);
    const plate = byLabel(it, "chassis plate");
    assert.ok(zRange(plate)[0] > 5, "plate rides above the table");
    // caster top meets the plate bottom
    assert.ok(near(zRange(byLabel(it, "caster"))[1], zRange(plate)[0]), "caster reaches the plate");
    for (const m of ["left motor mount", "right motor mount"]) {
      assert.ok(near(zRange(byLabel(it, m))[0], zRange(plate)[1]), `${m} sits on the plate`);
      const [y0, y1] = xyRange(byLabel(it, m), 1), [py0, py1] = xyRange(plate, 1);
      assert.ok(y0 >= py0 - 0.05 && y1 <= py1 + 0.05, `${m} inside the plate in y`);
    }
    for (const x of it) for (const v of x.matrix) assert.ok(Number.isFinite(v));
  });
}
ok("car: wheels sit outside the motors, either side", () => {
  const it = A.assemble(carPlan);
  const [ly0, ly1] = xyRange(byLabel(it, "left wheel"), 1), [ry0] = xyRange(byLabel(it, "right wheel"), 1);
  assert.ok(ly1 < -40 && ry0 > 40, `${ly1} ${ry0}`);
  const [, lm1] = xyRange(byLabel(it, "left TT motor"), 1);
  assert.ok(ly1 <= lm1 + 0.01 || ly1 < xyRange(byLabel(it, "left TT motor"), 1)[0], "wheel beyond motor");
});
ok("car: each wheel's axle goes through its bracket's shaft hole (review: the turned bracket was 17.6 mm off)", () => {
  for (const [nx, ny] of [[14, 10], [12, 8], [8, 6]]) {
    const it = A.assemble({ stl: [{ name: "chassis_plate", params: { nx, ny } }, { name: "tt_motor_mount" }] });
    for (const side of ["left", "right"]) {
      const mount = byLabel(it, `${side} motor mount`), wheel = byLabel(it, `${side} wheel`);
      // shaft hole centre in the bracket's own frame: wall drawn at y 0..3, hole at x 11.2, z TT_AXIS_H
      const hole = A.apply(mount.matrix, [11.2, 1.5, STL.TT_AXIS_H]);
      const axle = A.apply(wheel.matrix, [0, 0, 0]);
      assert.ok(near(hole[0], axle[0], 0.01) && near(hole[2], axle[2], 0.01), `${nx}x${ny} ${side}: hole ${hole} axle ${axle}`);
    }
  }
});
ok("car: every pinned part's pin holes land on a plate hole (review: the mounts were 2.0 mm off in y, 2.6/1.0 mm in x)", () => {
  for (let nx = 4; nx <= 14; nx++) for (let ny = 3; ny <= 10; ny++) {
    const it = A.assemble({ stl: [{ name: "chassis_plate", params: { nx, ny } }, { name: "tt_motor_mount" }] });
    const plate = byLabel(it, "chassis plate");
    // the plate's hole centers in world coordinates (plate frame: 4 + 8i, 4 + 8j, top face)
    const plateHoles = [];
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) plateHoles.push(A.apply(plate.matrix, [4 + 8 * i, 4 + 8 * j, 3.2]));
    for (const side of ["left", "right"]) {
      const m = byLabel(it, `${side} motor mount`);
      // the mount's base pin holes in its own frame (stl.js ttMotorMount: x 12 + 8k, y 16/2 + 2, underside)
      for (const x of [12, 20, 28]) {
        const h = A.apply(m.matrix, [x, 10, 0]);
        const d = Math.min(...plateHoles.map((p) => Math.hypot(p[0] - h[0], p[1] - h[1])));
        assert.ok(d <= 0.05, `${nx}x${ny} ${side} mount hole x${x}: ${d.toFixed(2)} mm from the nearest plate hole`);
        assert.ok(near(h[2], plateHoles[0][2], 0.01), `${nx}x${ny} ${side}: mount underside on the plate top`);
      }
    }
    // the two shafts: as close to one line as the 8 mm grid allows (1.6 mm) on a plate 6+ holes long
    const lw = byLabel(it, "left wheel").axle[0], rw = byLabel(it, "right wheel").axle[0];
    if (nx >= 6) assert.ok(near(Math.abs(lw - rw), 1.6, 0.01), `${nx}x${ny}: axles ${lw} / ${rw}`);
  }
});
ok("car: the caster fills a real gap under the front (shaft at TT_AXIS_H: 32.5 - 19.7 = 12.8 mm)", () => {
  const it = A.assemble({ stl: [{ name: "chassis_plate", params: { nx: 12, ny: 8 } }, { name: "tt_motor_mount" }] });
  const [c0, c1] = zRange(byLabel(it, "caster")), [p0] = zRange(byLabel(it, "chassis plate"));
  assert.ok(near(c0, 0, 0.01), `caster bottom ${c0}`);
  assert.ok(near(c1, p0, 0.01), `caster top ${c1} vs plate bottom ${p0}`);
  assert.ok(p0 > 8 && p0 < 20, `gap ${p0}`);
  assert.ok(near(p0, 65 / 2 - (3.2 + STL.TT_AXIS_H), 0.01), `gap ${p0}`);
  // the motor box sits above the mount's 3 mm base
  const [m0] = zRange(byLabel(it, "left TT motor"));
  assert.ok(m0 >= p0 + 3.2 + 3 - 0.01, `motor bottom ${m0}`);
});
ok("servo arm: the shaft reaches the arm", () => {
  const it = A.assemble(armPlan("sg90", 5));
  assert.ok(near(zRange(byLabel(it, "servo shaft"))[1], zRange(byLabel(it, "servo arm"))[0], 0.01));
});
ok("car: battery and jim clear the motor mount walls on 8+ hole wide plates (review: the 2 mm inset put the walls into the battery)", () => {
  for (let nx = 4; nx <= 14; nx++) for (const ny of [8, 9, 10]) {
    const it = A.assemble({ stl: [{ name: "chassis_plate", params: { nx, ny } }, { name: "tt_motor_mount" }] });
    for (const side of ["left", "right"]) {
      // the wall in the bracket's own frame: x 0..40, y 0..3, z 0..30
      const m = byLabel(it, `${side} motor mount`).matrix;
      const ps = [];
      for (const x of [0, 40]) for (const y of [0, 3]) for (const z of [0, 30]) ps.push(A.apply(m, [x, y, z]));
      const wr = (a) => [Math.min(...ps.map((p) => p[a])), Math.max(...ps.map((p) => p[a]))];
      for (const l of ["battery pack", "jim (Arduino UNO Q)"]) {
        const b = byLabel(it, l);
        const overlap = [0, 1, 2].every((a) => wr(a)[0] < xyRange(b, a)[1] - 0.01 && xyRange(b, a)[0] < wr(a)[1] - 0.01);
        assert.ok(!overlap, `${nx}x${ny}: ${l} runs into the ${side} wall`);
      }
    }
  }
});
ok("car: jim and the battery don't overlap", () => {
  for (const [nx, ny] of [[14, 10], [12, 8], [6, 4]]) {
    const it = A.assemble({ stl: [{ name: "chassis_plate", params: { nx, ny } }, { name: "tt_motor_mount" }] });
    const j = byLabel(it, "jim (Arduino UNO Q)"), b = byLabel(it, "battery pack");
    const overlap = [0, 1, 2].every((a) => xyRange(j, a)[0] < xyRange(b, a)[1] - 0.01 && xyRange(b, a)[0] < xyRange(j, a)[1] - 0.01);
    assert.ok(!overlap, `${nx}x${ny}`);
  }
});
for (const servo of ["sg90", "mg90s", "mg996r"]) {
  ok(`servo arm ${servo}: body on the table, arm above the mount, waving pivot on the arm`, () => {
    const it = A.assemble(armPlan(servo, 5));
    const body = it.find((i) => i.label.endsWith("servo"));
    assert.ok(near(zRange(body)[0], 0), `body bottom ${zRange(body)[0]}`);
    const mount = byLabel(it, "servo mount"), arm = byLabel(it, "servo arm");
    assert.ok(zRange(arm)[0] > zRange(mount)[1], "arm above the mount");
    assert.ok(zRange(body)[1] < zRange(arm)[0] + 0.01, "arm above the body");
    assert.ok(near(xyRange(arm, 0)[1] - xyRange(arm, 0)[0], 88, 0.1), "88 mm arm");
    const [px, , pz] = arm.wave.pivot;
    assert.ok(px > xyRange(arm, 0)[0] && px < xyRange(arm, 0)[1] && near(pz, zRange(arm)[0]), "pivot at the arm's axle");
    assert.ok(A.extent(it).lo[2] > -0.05);
  });
}
ok("other plans: printed parts in a row, centred", () => {
  const it = A.assemble({ stl: [{ name: "tt_motor_mount", params: {} }] });
  assert.equal(it.length, 1);
  const [x0, x1] = xyRange(it[0], 0);
  assert.ok(near(x0, -x1), `${x0} ${x1}`);
});
ok("junk plans -> [] (never throws)", () => {
  for (const p of [null, undefined, {}, { stl: "x" }, { stl: [null, 5, { name: "nope" }] }, { stl: [{ name: "__proto__" }] }]) {
    assert.deepEqual(A.assemble(p), []);
  }
});
ok("printed pieces carry meshes, bought pieces don't", () => {
  for (const x of A.assemble(carPlan)) {
    if (x.printed) assert.ok(x.shells.length && x.shells[0].length % 9 === 0);
    else assert.ok(!x.shells && ["box", "cylinder"].includes(x.kind));
  }
});

// ── marker pose: the vendored js-aruco2 + arpose.js, end to end, in a sandbox ──
import { readFileSync } from "node:fs";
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

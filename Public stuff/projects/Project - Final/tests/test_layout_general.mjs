// Tests for the generic layout (writeup/PLAN_general.md G2.7): remote/site/layout.js
// layoutModules (the phone's time-capped greedy packer) over every composed plan in
// tests/fixtures/composed_plans.json, and remote/site/assembly.js drawing them.
//   node tests/test_layout_general.mjs
// Property checks on every composed fixture plan:
//   every module placed or listed unplaced with a reason; jim exactly once, LED matrix up;
//   no two parts of different modules collide (bought parts keep 0.5 mm); the USB-C plug's room
//   and the view of jim's LED matrix stay clear; every part rests on the plate, a TT mount base,
//   its own module's part, a printed bracket at the plate edge, its leg, the upper deck, or the
//   table (off the robot, with a reason); deck posts on plate holes and under kept tray holes;
//   wheels and caster on the table; a line sensor >= 3 mm over the floor; nothing under the table;
//   stability ok; the plate and every module's port are the board's (plan.layout.plate,
//   module.port); where Python's estimate says "fits" the packer places everything in >= 97 % of
//   the plans; layout time p95 < 100 ms and max < 300 ms in Node (an iPhone may be ~3x slower).
// Template plans (route "template", v1 plans) keep their exact template layouts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SITE = join(HERE, "..", "remote", "site");
const A = await import(pathToFileURL(join(SITE, "assembly.js")));
const LY = await import(pathToFileURL(join(SITE, "layout.js")));
const O = await import(pathToFileURL(join(HERE, "oracles.mjs")));
const DATA = JSON.parse(readFileSync(join(SITE, "data", "components.json"), "utf8"));
const FIX = JSON.parse(readFileSync(join(HERE, "fixtures", "composed_plans.json"), "utf8")).cases;
const COMPOSED = FIX.filter((c) => c.plan.route === "compose");
const CP = DATA.components;

let passed = 0, failed = 0;
function ok(name, f) {
  try { f(); passed++; } catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 6).join("\n     ")}`); }
}
const none = (problems, max = 6) => assert.ok(!problems.length, problems.slice(0, max).join("\n"));
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const r1 = (v) => Math.round(v * 10) / 10;

// every box layoutModules reasoned with, in the plate frame
function sceneBoxes(L) {
  const PX = 8 * L.plate.nx, PY = 8 * L.plate.ny, boxes = [];
  boxes.push({ id: "plate", group: "plate", box: LY.boxOf(0, 0, 0, PX, PY, LY.PT) });
  for (const o of L.statics || []) boxes.push({ ...o, group: o.group || o.id });
  if (L.base === "car") boxes.push({ id: "caster", group: "caster", bought: true, box: LY.casterBox(PX, PY) });
  if (L.deck) {
    L.deck.posts.forEach(({ plate: [i, j] }, n) => boxes.push({ id: "deck post", group: `post ${n}`, box: LY.postBox(i, j, L.deck.z) }));
    for (const p of LY.deckParts(L.deck.tray[0], L.deck.tray[1], L.deck.z).parts) boxes.push({ ...p, group: "deck" });
  }
  if (L.upper) {
    const u = L.upper;
    u.posts.forEach(([i, j], n) => boxes.push({ id: "upper post", group: `upper post ${n}`, box: LY.postBox(i, j, u.z) }));
    for (const box of u.pieces) boxes.push({ id: "upper plate", group: "upper", box });
  }
  for (const it of L.items) if (it.on !== "table") boxes.push({ id: it.id || it.printed, group: it.group, bought: !!it.id, box: it.box, item: it });
  return boxes;
}

// every check for one composed plan; returns { L, items, det }
function checkPlan(plan, name) {
  const L = LY.layoutModules(plan);
  assert.ok(L && L.kind === "composed", `${name}: no layout`);
  const PX = 8 * L.plate.nx, PY = 8 * L.plate.ny;
  // the board's plate and ports
  assert.deepEqual([L.plate.nx, L.plate.ny], plan.layout.plate, `${name}: plate`);
  // 1. every module placed (with its port) or unplaced with a reason
  for (const m of plan.modules) {
    const pl = L.placements[m.id], un = L.unplaced.filter((u) => u.module === m.id);
    assert.ok(pl || un.length, `${name}: module ${m.id} ${m.type} neither placed nor unplaced`);
    if (pl) assert.equal(pl.port, m.port ?? null, `${name}: ${m.id} port ${pl.port} vs the board's ${m.port}`);
    for (const u of un) assert.ok(typeof u.why === "string" && u.why.length > 10, `${name}: ${m.id} unplaced without a reason`);
    if (pl && pl.used) assert.equal(pl.used, "upper.top", `${name}: ${m.id} moved to ${pl.used}`);
  }
  // 2. collisions, USB-C plug room, LED matrix
  const boxes = sceneBoxes(L);
  none(O.noOverlap(boxes, name));
  if (L.deck) {
    none(O.usbAndLedClear(boxes, LY.deckParts(L.deck.tray[0], L.deck.tray[1], L.deck.z), name));
    none(O.trayOnPosts(L.deck, name));
    none(O.postsOnGrid(L.deck.posts.map((p) => p.plate), L.plate.nx, L.plate.ny, L.deck.z, name));
  }
  if (L.upper) none(O.postsOnGrid(L.upper.posts, L.plate.nx, L.plate.ny, L.upper.z, name));
  // 3. support: each part rests on something, or is held by its bracket / leg, or is on the table
  const byGroup = new Map();
  for (const b of boxes) { if (!byGroup.has(b.group)) byGroup.set(b.group, []); byGroup.get(b.group).push(b); }
  for (const it of L.items) {
    const b = it.box, where = `${name}: ${it.id || it.printed} (${it.module}, on ${it.on}) ${O.fmtBox(b)}`;
    if (it.on === "plate") {
      const stacked = boxes.some((o) => o.box !== b && near(o.box[5], b[2], 1e-6) && LY.xyOverlap(o.box, b));
      assert.ok(near(b[2], LY.PT, 1e-6) || stacked, `${where} floats`);
      assert.ok(b[0] >= -1e-6 && b[1] >= -1e-6 && b[3] <= PX + 1e-6 && b[4] <= PY + 1e-6 || it.type === "pen_lift", `${where} off the plate`);
    } else if (it.on === "mount") {
      assert.ok((L.statics || []).some((o) => /base$/.test(o.id) && near(o.box[5], b[2], 1e-6) && LY.xyOverlap(o.box, b)), `${where}: not on a mount base`);
    } else if (it.on === "stack") {
      assert.ok(L.items.some((o) => o !== it && o.module === it.module && near(o.box[5], b[2], 1e-6) && LY.xyOverlap(o.box, b))
        || L.items.some((o) => o.module !== it.module && near(o.box[5], b[2], 1e-6)), `${where}: stacked on nothing`);
    } else if (it.on === "bracket") {
      // held by the module's printed bracket at the plate edge: touching the plate's footprint edge
      const edge = b[3] >= PX - 1e-6 || b[1] < 0 || b[4] > PY;
      assert.ok(edge, `${where}: on a bracket but not at the plate edge`);
      const m = plan.modules.find((x) => x.id === it.module);
      assert.ok(m && (m.parts || []).length, `${where}: no printed bracket in the module's parts`);
    } else if (it.on === "leg") {
      assert.equal(it.type, "leg_2dof", `${where}`);
    } else if (it.on === "upper") {
      assert.ok(L.upper && near(b[2], L.upper.top, 1e-6), `${where}: not on the upper deck`);
    } else if (it.on === "table") {
      assert.ok(near(b[2], -L.underH, 1e-6) && it.why, `${where}: off the robot but not on the table with a reason`);
    } else assert.fail(`${where}: unknown support ${it.on}`);
  }
  // 4. stability
  assert.ok(L.stability && typeof L.stability.ok === "boolean", `${name}: no stability verdict`);
  // 5. the drawing: jim once, LED up; parts where the layout put them; the floor
  const det = {};
  const items = A.assemble(plan, det);
  assert.equal(det.kind, "composed", `${name}: drawn by ${det.kind}`);
  none(O.jimOnce(items, name));
  for (const x of items) for (const v of x.matrix) assert.ok(Number.isFinite(v), `${name}: ${x.label} matrix`);
  const inv = A.invert(det.frame);
  for (const it of L.items.filter((i) => i.id && i.on !== "table")) {
    const drawn = items.filter((x) => x.componentId === it.id && x.module === it.module && x.fit !== false).map((x) => {
      const ps = A.corners(x).map((p) => A.apply(inv, p));
      return [0, 1, 2].map((a) => Math.min(...ps.map((p) => p[a]))).concat([0, 1, 2].map((a) => Math.max(...ps.map((p) => p[a]))));
    });
    assert.ok(drawn.some((b) => b.every((v, k) => near(v, it.box[k], 0.01))), `${name}: ${it.id} drawn away from its layout box ${O.fmtBox(it.box)}`);
  }
  none(O.aboveTable(items, name, 0.05));
  if (L.base === "car") none(O.wheelsOnTable(items, name, 1.0));
  for (const x of items.filter((i) => i.componentId && CP[i.componentId]?.kind === "line_sensor" && i.fit !== false)) {
    const z = Math.min(...A.corners(x).map((p) => p[2]));
    assert.ok(z >= LY.FLOOR_CLEAR - 0.05, `${name}: line sensor ${r1(z)} mm over the floor`);
  }
  if (L.base === "walker" && !L.unplaced.some((u) => /leg/.test(u.why))) {
    for (const x of items.filter((i) => i.name === "leg_link")) assert.ok(near(Math.min(...A.corners(x).map((p) => p[2])), 0, 0.05), `${name}: a foot off the floor`);
  }
  // unplaced parts on the table beside the robot, flagged
  for (const x of items.filter((i) => i.fit === false)) assert.ok(x.why && near(Math.min(...A.corners(x).map((p) => p[2])), 0, 1e-6), `${name}: unplaced ${x.label}`);
  for (const x of items.filter((i) => i.offRobot)) assert.ok(x.why && near(Math.min(...A.corners(x).map((p) => p[2])), 0, 1e-6), `${name}: off-robot ${x.label}`);
  return { L, items, det };
}

// ── every composed fixture ───────────────────────────────────────────────────────────
ok(`fixtures: ${COMPOSED.length} composed plans (of ${FIX.length}) to lay out`, () => assert.ok(COMPOSED.length >= 100));
const results = [];
for (const c of COMPOSED) {
  ok(`${c.id} ${c.plan.design?.archetype || "custom"}: "${c.goal}"`, () => results.push({ c, ...checkPlan(c.plan, c.id) }));
}

ok("every archetype in the fixtures lays out, and the wave 1 ones fit with every module placed", () => {
  const wave1 = ["line_follower", "obstacle_avoider", "pan_tilt_turret", "arm_gripper", "plant_waterer"];
  const seen = new Set(results.map((r) => r.c.plan.design?.archetype));
  for (const a of wave1) assert.ok(seen.has(a), `no ${a} fixture`);
  // the plain archetype (not custom): every module placed
  for (const r of results.filter((x) => wave1.includes(x.c.plan.design?.archetype) && !x.c.plan.design?.custom)) {
    assert.ok(r.L.fits, `${r.c.id} ${r.c.goal}: ${r.L.why}`);
  }
});
ok("stability: every composed archetype car, walker and arm that fits is stable (arm stretched out with its payload)", () => {
  // custom combinations may tip; they're in tests/fixtures/layout_stability.json for feasibility.py's parity test
  const bad = results.filter((r) => r.L.fits && !r.c.plan.design?.custom && (r.L.base !== "base" || r.c.plan.modules.some((m) => m.type === "arm_ndof")) && !r.L.stability.ok);
  assert.deepEqual(bad.map((r) => `${r.c.id}: ${r.L.stability.why}`), []);
  const tipping = results.filter((r) => r.L.fits && !r.L.stability.ok);
  if (tipping.length) console.log(`     custom plans that tip (feasibility parity): ${tipping.map((r) => r.c.id).join(" ")}`);
});
ok("stability: tests/fixtures/layout_stability.json is current (node tools/export_layout_stability.mjs)", () => {
  const want = JSON.parse(readFileSync(join(HERE, "fixtures", "layout_stability.json"), "utf8")).plans;
  for (const r of results) {
    const s = r.L.stability, w = want[r.c.id];
    assert.ok(w, `${r.c.id} missing`);
    assert.deepEqual([w.margin_mm, w.arm_margin_mm, w.mass_g, w.ok], [s.margin_mm, s.arm_margin_mm, s.mass_g, s.ok], r.c.id);
  }
});
ok("Python/JS: where layout_hint says it fits, the packer places every module in >= 97 % of the plans; every miss has reasons", () => {
  const said = results.filter((r) => r.c.plan.layout.fits === true);
  const placed = said.filter((r) => r.L.fits);
  assert.ok(said.length >= 100, `${said.length} plans with a fit verdict`);
  assert.ok(placed.length / said.length >= 0.97, `${placed.length} of ${said.length}: ${said.filter((r) => !r.L.fits).map((r) => r.c.id).join(" ")}`);
  for (const r of said.filter((x) => !x.L.fits)) assert.ok(r.L.unplaced.every((u) => u.why), r.c.id);
});
ok("Python/JS: the plate and every module's mount port come from the board; the table row both use agrees", () => {
  for (const r of results) {
    assert.deepEqual([r.L.plate.nx, r.L.plate.ny], r.c.plan.layout.plate, r.c.id);
    for (const m of r.c.plan.modules) if (r.L.placements[m.id]) assert.equal(r.L.placements[m.id].port, m.port ?? null, `${r.c.id} ${m.id}`);
    // layout_hint.table_row and layout.js tableRow pick the same layouts row
    assert.equal(r.L.table, r.c.plan.layout.table ?? null, `${r.c.id}: table row ${r.L.table} vs ${r.c.plan.layout.table}`);
  }
});
ok("timing: layoutModules p95 < 100 ms and max < 300 ms per plan in Node (iPhone ~3x slower: p95 < 300 ms there)", () => {
  const ms = [];
  for (const c of COMPOSED) { const t = performance.now(); LY.layoutModules(c.plan); ms.push(performance.now() - t); }
  ms.sort((a, b) => a - b);
  const p95 = ms[Math.floor(ms.length * 0.95)], max = ms[ms.length - 1];
  console.log(`     layout time over ${ms.length} plans: p50 ${r1(ms[Math.floor(ms.length / 2)])} ms, p95 ${r1(p95)} ms, max ${r1(max)} ms`);
  assert.ok(p95 < 100 && max < 300, `p95 ${p95}, max ${max}`);
});
ok("budget: a 1 ms budget stops the packer at once, never throws, and every module left has the budget as its reason", () => {
  for (const c of COMPOSED.slice(0, 40)) {
    let t = 0;
    const L = LY.layoutModules(c.plan, { budgetMs: 1, now: () => (t += 0.4) });     // a fake clock: 0.4 ms a tick
    for (const m of c.plan.modules) assert.ok(L.placements[m.id] || L.unplaced.some((u) => u.module === m.id), `${c.id} ${m.id}`);
    for (const u of L.unplaced) assert.ok(u.why, c.id);
  }
});

// ── ports and decks, on small hand-made plans ────────────────────────────────────────
const mod = (id, type, port, comp, extra = {}) => ({ id, type, port, parent: port && port !== "off_robot" ? "m0" : null,
  ...(typeof comp === "string" ? { component: comp, qty: 1 } : comp ? { components: comp } : {}), params: {}, parts: ["bracket"], ...extra });
const plan = (mods, layout = {}) => ({ route: "compose", modules: [mod("m0", "chassis_base", null, null), mod("m1", "core_unoq", "deck.top", "unoq"), ...mods],
  layout: { plate: [14, 8], decks: 1, key: null, ...layout }, stl: [], design: { archetype: null } });

ok("ports: an ultrasonic sensor at the front faces forward; a pan-tilt head at base.center carries the phone port's parent tip", () => {
  const p = plan([mod("m2", "sense_ultrasonic", "chassis.front", "hc_sr04"), mod("m3", "pan_tilt", "base.center", [{ slot: "servo", component: "sg90", qty: 2 }])], { plate: [16, 12] });
  const { L } = checkPlan(p, "ports");
  const us = L.items.find((i) => i.id === "hc_sr04");
  assert.equal(us.orient, "face_front");
  assert.ok(us.box[3] >= 8 * 14 - 16, `sensor at x ${us.box[3]}: the front edge`);
  const pt = L.items.filter((i) => i.module === "m3" && i.id);
  assert.equal(pt.length, 2);
  assert.ok(pt[1].box[2] >= pt[0].box[5] - 1e-6, "the tilt servo stands on the pan servo");
});
ok("ports: an arm at base.center stands its servos and links in a column, the gripper on the tip", () => {
  const p = plan([mod("m2", "arm_ndof", "base.center", [{ slot: "servo", component: "mg996r", qty: 2 }], { params: { link_mm: 50, payload_g: 50 } }),
                  { ...mod("m3", "gripper", "arm.tip", "sg90"), parent: "m2" }], { plate: [16, 12] });
  const { L } = checkPlan(p, "arm");
  const g = L.items.find((i) => i.module === "m3"), top = Math.max(...L.items.filter((i) => i.module === "m2").map((i) => i.box[5]));
  assert.ok(near(g.box[2], top, 1e-6), `gripper at ${g.box[2]}, arm tip ${top}`);
  assert.ok(L.stability.ok, L.stability.why);
});
ok("ports: four legs at the corners; the walker stands on its feet", () => {
  const p = plan([mod("m2", "leg_2dof", "chassis.corner", "mg90s", { qty: 8, params: { femur_mm: 45, tibia_mm: 55 } })]);
  const { L, items } = checkPlan(p, "legs");
  assert.equal(L.base, "walker");
  assert.equal(L.stability.support.length, 4);
  assert.ok(L.stability.ok, L.stability.why);
  assert.equal(items.filter((i) => i.name === "leg_link").length, 4);
});
ok("ports: the line sensor bar under the front of a car, >= 3 mm over the floor; the pump beside the plant (off the robot)", () => {
  const car = { ...plan([]), modules: [mod("m0", "chassis_car", null, null), mod("m1", "core_unoq", "deck.top", "unoq"),
    mod("m2", "drive_diff2", "chassis.bottom", [{ slot: "motor", component: "tt_motor", qty: 2 }, { slot: "driver", component: "maker_drive", qty: 1 },
      { slot: "wheel", component: "tt_wheel", qty: 2 }, { slot: "pack", component: "aa4_keystone_2477", qty: 1 }]),
    mod("m3", "caster", "chassis.bottom", "ball_caster_half_inch"), mod("m4", "power_jim", "deck.side", "power_bank_5v3a"),
    mod("m5", "line_array", "chassis.front_under", "tcrt5000_module", { qty: 3 }),
    mod("m6", "pump", "off_robot", [{ slot: "pump", component: "pump_5v_mini", qty: 1 }, { slot: "switch", component: "mosfet_logic_module", qty: 1 }])],
    layout: { plate: [14, 10], decks: 1, key: "arch:line_follower:maker_drive:aa4_keystone_2477" } };
  const { L } = checkPlan(car, "line car");
  assert.ok(L.fits, L.why);
  assert.equal(L.table, "car_tt_maker_drive_aa4_keystone_2477");
  assert.equal(L.items.filter((i) => i.module === "m5" && i.id).length, 3);
  assert.ok(L.items.some((i) => i.module === "m5" && i.printed && i.on === "bracket"), "the sensor bar's bracket");
  assert.ok(L.items.filter((i) => i.module === "m6").every((i) => i.on === "table"));
});
// the upper deck over jim (decision 6): window over the LED matrix, posts on the grid outside
// jim's tray, underside clear of jim's top parts, nothing over the window; parts ride on it
function checkUpper(L, name) {
  const u = L.upper;
  assert.ok(u && u.over, `${name}: no upper deck over jim (${L.why})`);
  const dp = LY.deckParts(L.deck.tray[0], L.deck.tray[1], L.deck.z), led = dp.led, w = u.window.box;
  assert.ok(w[0] <= led[0] && w[1] <= led[1] && w[3] >= led[3] && w[4] >= led[4], `${name}: window ${O.fmtBox(w)} misses the LED matrix ${O.fmtBox(led)}`);
  const m = DATA.printed.upper_plate.fit.window_margin;
  assert.ok(led[0] - w[0] >= m - 1e-6 && w[3] - led[3] >= m - 1e-6 && led[1] - w[1] >= m - 1e-6 && w[4] - led[4] >= m - 1e-6, `${name}: window margin`);
  assert.ok(near(w[0] % 8, 0, 1e-6) && near(w[1] % 8, 0, 1e-6), `${name}: window off the grid`);
  const tx = L.deck.tray[0], ty = L.deck.tray[1];
  for (const [i, j] of u.posts) assert.ok(8 * i + 8 <= tx || 8 * i >= tx + 72 || 8 * j + 8 <= ty || 8 * j >= ty + 56, `${name}: upper post (${i}, ${j}) on jim's tray`);
  const jimTop = dp.board.origin[2] + CP.unoq.envelope[2] + CP.unoq.above;
  assert.ok(u.z >= jimTop + DATA.printed.upper_plate.fit.clear_above_jim - 1e-6, `${name}: upper deck at ${u.z}, jim's top ${jimTop}`);
  for (const it of L.items) {
    if (it.box[5] > u.z + 1e-6 && it.box[0] < w[3] - 1e-6 && it.box[3] > w[0] + 1e-6 && it.box[1] < w[4] - 1e-6 && it.box[4] > w[1] + 1e-6) {
      assert.fail(`${name}: ${it.id || it.printed} ${O.fmtBox(it.box)} over the LED window`);
    }
  }
  for (const pc of u.pieces) assert.ok(!LY.xyOverlap(pc, led), `${name}: the plate covers the LED matrix`);
}
const crowded = () => plan([mod("m2", "upper_deck", "deck.top", null),
  mod("m4", "servo_power", "deck.side", [{ slot: "supply", component: "bec_5v_5a", qty: 1 }, { slot: "pack", component: "lipo_3s", qty: 1 }]),
  mod("m5", "power_jim", "deck.side", "power_bank_5v3a"),
  mod("m6", "xy_stepper2", "base.center", [{ slot: "stepper", component: "stepper_28byj48", qty: 2 }, { slot: "driver", component: "uln2003", qty: 2 }])],
  { plate: [16, 12], decks: 2 });
ok("decks: the upper deck sits over jim on 4 posts, its window over the LED matrix, nothing over the window", () => {
  const { L, items } = checkPlan(crowded(), "upper over jim");
  checkUpper(L, "upper over jim");
  assert.ok(L.fits, L.why);
  // drawn as the printed upper_plate with its window cells, on posts (two pinned end to end when taller than 6 pitches)
  const plate = items.find((i) => i.name === "upper_plate");
  assert.ok(plate && plate.params.win_nx === L.upper.window.nx && plate.params.win_ny === L.upper.window.ny, "upper_plate part with the window");
  const posts = items.filter((i) => /^upper deck post/.test(i.label));
  assert.ok(posts.length === 4 || posts.length === 8, `${posts.length} upper posts`);
});
ok("decks: what doesn't fit the plate rides on the upper deck (its stability rechecked)", () => {
  const { L } = checkPlan(crowded(), "upper riders");
  const riders = L.items.filter((i) => i.on === "upper");
  assert.ok(riders.length > 0, "nothing on the upper deck");
  for (const r of riders) assert.ok(near(r.box[2], L.upper.top, 1e-6));
  assert.ok(Object.values(L.placements).some((p) => p && p.used === "upper.top"));
  assert.ok(L.stability.ok, L.stability.why);
  assert.ok(L.stability.com[2] > 0);
});
ok("decks: without room for posts around jim the upper deck goes beside jim or is unplaced with a reason, never over the LED", () => {
  const p = { ...crowded(), layout: { plate: [9, 7], decks: 2, key: null } };
  const L = LY.layoutModules(p);
  if (L.upper && L.upper.over) checkUpper(L, "small");
  else if (L.upper) for (const pc of L.upper.pieces) assert.ok(!L.deck || !LY.xyOverlap(pc, LY.deckParts(L.deck.tray[0], L.deck.tray[1], L.deck.z).led));
  else assert.ok(L.unplaced.some((u) => u.module === "m2" && u.why));
});
ok("stability: a heavy payload held out on a small base tips it (and says so); clamped, it is ok", () => {
  const p = plan([mod("m2", "arm_ndof", "base.center", [{ slot: "servo", component: "mg996r", qty: 3 }], { params: { link_mm: 120, payload_g: 400 } })]);
  const L = LY.layoutModules(p);
  assert.equal(L.stability.ok, false, L.stability.why);
  assert.match(L.stability.why, /payload/);
  const L2 = LY.layoutModules({ ...p, design: { assumptions: ["the base is clamped to the desk"] } });
  assert.equal(L2.stability.ok, true, L2.stability.why);
});
ok("oracles catch a collision, the USB-C plug room and the LED view (mutation check)", () => {
  const r = results.find((x) => x.L.deck && x.L.items.some((i) => i.on === "plate"));
  const L = structuredClone(r.L);
  const it = L.items.find((i) => i.on === "plate");
  const dp = LY.deckParts(L.deck.tray[0], L.deck.tray[1], L.deck.z);
  it.box = [...dp.usbKeepout];
  assert.ok(O.noOverlap(sceneBoxes(L)).length + O.usbAndLedClear(sceneBoxes(L), dp).length > 0);
  it.box = [dp.led[0], dp.led[1], dp.led[2] + 5, dp.led[3], dp.led[4], dp.led[2] + 10];
  assert.ok(O.usbAndLedClear(sceneBoxes(L), dp).length > 0);
});

ok("stability model: the arm's servos and links swing out with it (not only the payload)", () => {
  const p = plan([mod("m2", "arm_ndof", "base.center", [{ slot: "servo", component: "mg996r", qty: 3 }], { params: { link_mm: 100, link_g: 40, payload_g: 0 } })], { plate: [16, 12] });
  const L = LY.layoutModules(p);
  assert.ok(L.stability.arm_margin_mm != null && L.stability.arm_margin_mm < L.stability.margin_mm, JSON.stringify(L.stability));
  const sv = L.items.filter((i) => i.module === "m2" && i.id === "mg996r");
  assert.equal(sv.length, 3);
});
ok("arm servo order: the strongest servo at the base, then shoulder to wrist (feasibility's order)", () => {
  const p = plan([mod("m2", "arm_ndof", "base.center", [{ slot: "servo", component: "sg90", qty: 1 }, { slot: "servo", component: "mg996r", qty: 2 }], { params: { link_mm: 50 } })], { plate: [16, 12] });
  const L = LY.layoutModules(p);
  const sv = L.items.filter((i) => i.module === "m2" && i.id).sort((a, b) => a.box[2] - b.box[2]).map((i) => i.id);
  assert.deepEqual(sv, ["mg996r", "mg996r", "sg90"]);
});

// ── determinism and bounds (review G2) ──────────────────────────────────────────────
const sig = (L) => JSON.stringify({ ...L, ms: 0 });
ok("deterministic: the same layout with a fake clock 1x, 3x, 6x and 20x slower (a work budget, not the wall clock)", () => {
  for (const c of COMPOSED) {
    const a = sig(LY.layoutModules(c.plan));
    for (const f of [1, 3, 6, 20]) {
      // a fake clock that is f x slower than a fast phone: 1 us of work per call, scaled (no real time, so
      // the machine's load can't change the answer); the real clock is only an abort at ABORT x budget
      let t = 0;
      const b = sig(LY.layoutModules(c.plan, { now: () => (t += 0.001 * f) }));
      assert.equal(b, a, `${c.id}: differs at ${f}x`);
    }
  }
});
const pmod = (id, type, port, comp, extra = {}) => mod(id, type, port, comp, extra);
const many = (n, type, port, comp) => Array.from({ length: n }, (_, k) => pmod("x" + k, type, port, comp));
ok("bounds: pathological plans (60 boards, 200 sensors, a 60 x 60 or 80 x 80 plate, 20 arms) stay under 300 ms, clamp the plate, and say why", () => {
  const car = [mod("m0", "chassis_car", null, null), mod("m1", "core_unoq", "deck.top", "unoq"),
    mod("m2", "drive_diff2", "chassis.bottom", [{ slot: "motor", component: "tt_motor", qty: 2 }, { slot: "driver", component: "maker_drive", qty: 1 }, { slot: "wheel", component: "tt_wheel", qty: 2 }, { slot: "pack", component: "aa4_keystone_2477", qty: 1 }]),
    mod("m3", "caster", "chassis.bottom", "ball_caster_half_inch")];
  const cases = [plan(many(60, "servo_board", "deck.side", "pca9685"), { plate: [16, 12], decks: 2 }),
    plan(many(200, "sense_ultrasonic", "chassis.front", "hc_sr04"), { plate: [16, 12], decks: 2 }),
    plan(many(30, "servo_board", "deck.side", "pca9685"), { plate: [60, 60], decks: 2 }),
    { route: "compose", modules: [...car, ...many(40, "servo_board", "deck.side", "pca9685")], layout: { plate: [14, 10], decks: 2, key: "arch:x:maker_drive:aa4_keystone_2477" } },
    { route: "compose", modules: [...car, ...many(10, "servo_board", "deck.side", "pca9685")], layout: { plate: [80, 80], decks: 2 } },
    plan(Array.from({ length: 20 }, (_, k) => pmod("a" + k, "arm_ndof", "base.center", [{ slot: "servo", component: "mg996r", qty: 4 }], { params: { link_mm: 60, payload_g: 50 } })), { plate: [16, 12], decks: 2 })];
  for (const p of cases) {
    const t = performance.now();
    const L = LY.layoutModules(p);
    const ms = performance.now() - t;
    assert.ok(ms < 300, `${ms.toFixed(0)} ms`);
    assert.ok(L.plate.nx <= 16 && L.plate.ny <= 12, JSON.stringify(L.plate));
    if (p.layout.plate[0] > 16) assert.match(L.why, /outside plate_policy/);
    for (const m of p.modules) assert.ok(L.placements[m.id] || L.unplaced.some((u) => u.module === m.id && u.why), m.id);
    assert.equal(sig(LY.layoutModules(p)), sig(L), "deterministic");
  }
});
ok("swing: an arm's and a pan-tilt's swing keep-out never meets jim's deck, the LED view or another module's part", () => {
  let n = 0;
  for (const r of results) {
    const L = LY.layoutModules(r.c.plan, { keepouts: true });
    for (const k of L.keepouts || []) {
      n++;
      const scene = sceneBoxes(L).filter((b) => b.group !== `mod ${k.module}` && !String(b.group).startsWith(`mod ${k.module} `)
        && !(b.item && b.item.port === "arm.tip" && r.c.plan.modules.find((m) => m.id === b.item.module)?.parent === k.module));
      for (const b of scene) assert.ok(!LY.collides(k.box, b.box, -LY.TOUCH), `${r.c.id}: ${k.id} of ${k.module} meets ${b.id} ${O.fmtBox(b.box)}`);
      if (L.deck) {
        const dp = LY.deckParts(L.deck.tray[0], L.deck.tray[1], L.deck.z);
        assert.ok(!LY.collides(k.box, [dp.led[0], dp.led[1], dp.led[2], dp.led[3], dp.led[4], 1e4], -LY.TOUCH), `${r.c.id}: ${k.id} over the LED`);
      }
    }
  }
  assert.ok(n > 10, `${n} swings checked`);
});
ok("decks: a 2-deck car starts from its layouts row's deck2 and carries an upper deck over jim (decision 6)", () => {
  const rowKey = Object.keys(DATA.layouts).find((k) => DATA.layouts[k].deck2);
  assert.ok(rowKey, "no layouts row with deck2");
  const row = DATA.layouts[rowKey];
  const car = { route: "compose", modules: [mod("m0", "chassis_car", null, null), mod("m1", "core_unoq", "deck.top", "unoq"),
    mod("m2", "drive_diff2", "chassis.bottom", [{ slot: "motor", component: "tt_motor", qty: 2 }, { slot: "driver", component: row.driver, qty: 1 },
      { slot: "wheel", component: "tt_wheel", qty: 2 }, { slot: "pack", component: row.battery, qty: 1 }]),
    mod("m3", "caster", "chassis.bottom", "ball_caster_half_inch"), ...(row.power ? [mod("m4", "power_jim", "deck.side", row.power)] : []),
    mod("m5", "upper_deck", "deck.top", null), mod("m6", "servo_board", "deck.side", "pca9685")],
    layout: { plate: row.plate, decks: 2, key: `arch:car_tt:${row.driver}:${row.battery}` }, design: {} };
  const { L } = checkPlan(car, "2-deck car");
  checkUpper(L, "2-deck car");
  assert.deepEqual([L.deck.pitches, ...L.deck.rect, ...L.deck.offset, L.mounts.ox], row.deck2);
  assert.ok(L.fits, L.why);
});

ok("arms: the servo drawn at each joint, base to tip, is params.joints' (feasibility's order) in every arm fixture", () => {
  let n = 0;
  for (const r of results) for (const m of r.c.plan.modules.filter((x) => x.type === "arm_ndof" && Array.isArray(x.params?.joints))) {
    const sv = r.L.items.filter((i) => i.module === m.id && i.id && CP[i.id].kind === "servo").sort((a, b) => a.box[2] - b.box[2]);
    if (!sv.length) continue;                                   // the arm is unplaced (with its reason)
    const want = [...m.params.joints].sort((a, b) => a.index - b.index);
    assert.deepEqual(sv.map((i) => [i.joint, i.id]), want.map((j) => [j.joint, j.component]), `${r.c.id} ${m.id}`);
    n++;
  }
  assert.ok(n >= 10, `${n} arms checked`);
});

// ── templates keep their exact layouts ───────────────────────────────────────────────
ok("template plans (route template, with v2 modules) draw exactly as the same plan without its v2 keys", () => {
  const V2 = ["schema", "route", "design", "modules", "pins", "power", "checks", "repairs", "layout", "runtime", "wires", "refusal"];
  const strip = (x) => JSON.stringify(x, (k, v) => (k === "shells" ? undefined : v));
  let n = 0;
  for (const c of FIX.filter((x) => x.plan.route === "template")) {
    const v1 = Object.fromEntries(Object.entries(c.plan).filter(([k]) => !V2.includes(k)));
    const da = {}, db = {};
    assert.equal(strip(A.assemble(c.plan, da)), strip(A.assemble(v1, db)), c.id);
    assert.notEqual(da.kind, "composed", c.id);
    n++;
  }
  assert.ok(n >= 40, `${n} template plans`);
});
ok("a composed plan with no modules, or junk modules, falls back without throwing", () => {
  assert.equal(LY.layoutModules({ route: "compose", modules: [] }), null);
  const it = A.assemble({ route: "compose", modules: [{ type: "nope" }, null, 5], stl: [{ name: "unoq_tray", params: {} }], board: "unoq" });
  assert.ok(Array.isArray(it));
  assert.ok(it.filter((i) => i.componentId === "unoq").length === 1);
});

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

// Property tests for the Build tab over every plan in tests/fixtures/composed_plans.json (G5):
//  * every plan renders on the Build tab without throwing, with no "undefined" / "NaN" /
//    "[object Object]" in the page
//  * jim is listed once (the brain row) and, for a composed plan, drawn once in AR
//  * every module of a composed plan is visible (a piece in AR / the step pictures) or listed
//    (a row in its module's group of the parts list)
//  * each route gets its own card: compose -> design + power + checks (+ Run it when the plan
//    has a runtime), refuse -> the refusal card and nothing to build, unclear -> three examples
//  * steps: every module with step text has steps; build steps highlight their module's pieces
//  * a refusal's closest-build command, when there is one, is jim's own build phrase
//   node tests/test_build_v2_props.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SITE = join(HERE, "..", "remote", "site");
const imp = (f) => import(pathToFileURL(join(SITE, f)).href);
const B = await imp("build.js"), BT = await imp("buildtab.js"), A = await imp("assembly.js"), P = await imp("parts.js");
const FD = await import(pathToFileURL(join(HERE, "fakedom.mjs")).href);
const FULL = await P.loadMore();
const CASES = JSON.parse(fs.readFileSync(join(HERE, "fixtures", "composed_plans.json"), "utf8")).cases;

let passed = 0, failed = 0;
async function ok(name, f) {
  try { await f(); passed++; console.log(`ok - ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e && e.stack || e).split("\n").slice(0, 5).join("\n     ")}`); }
}
const copy = (x) => JSON.parse(JSON.stringify(x));
const routes = {};
for (const c of CASES) (routes[c.plan.route] ||= []).push(c);

await ok(`fixtures: ${CASES.length} plans (${Object.entries(routes).map(([k, v]) => `${k} ${v.length}`).join(", ")})`, () => {
  assert.ok(CASES.length >= 100);
  for (const r of ["compose", "refuse", "unclear", "template"]) assert.ok((routes[r] || []).length > 0, r);
});

await ok("every plan renders without throwing and with no undefined / NaN / [object Object] text", () => {
  const bad = [];
  for (const c of CASES) {
    const h = FD.harness(BT);
    h.tab.full = FULL;
    try { h.tab.add(copy(c.plan)); } catch (e) { bad.push(`${c.id}: ${e.message}`); continue; }
    const t = FD.serialize(h.root);
    if (/\bundefined\b|\bNaN\b|\[object Object\]/.test(t)) bad.push(`${c.id}: ${t.match(/.*(undefined|NaN|\[object Object\]).*/)[0].trim().slice(0, 120)}`);
  }
  assert.deepEqual(bad, []);
});

await ok("jim once: one brain row in every inventory; drawn once in every composed plan's AR pieces", () => {
  for (const c of CASES) {
    const inv = B.deriveInventory(copy(c.plan));
    if (c.plan.route === "refuse") { assert.equal(inv.items.length, 0, c.id); continue; }
    assert.equal(inv.items.filter((i) => i.brain).length, 1, c.id);
    assert.equal(inv.items[0].name, "Arduino UNO Q (jim)", c.id);
    if (B.isComposed(c.plan)) assert.equal(A.assemble(c.plan).filter((it) => it.componentId === "unoq").length, 1, c.id);
  }
});

await ok("every module of a composed plan is visible (a piece) or listed (a row in its group)", () => {
  const missing = [];
  for (const c of routes.compose) {
    const p = copy(c.plan);
    const pieces = A.assemble(p), owner = B.piecesByModule(p, pieces), inv = B.deriveInventory(p);
    for (const m of p.modules) {
      const seen = owner.includes(m.id), listed = inv.items.some((i) => i.module === m.id);
      if (!seen && !listed) missing.push(`${c.id} ${m.id} ${m.type}`);
    }
    // and every listed module group shows on the page
    const h = FD.harness(BT); h.tab.full = FULL; h.tab.add(p);
    const brain = new Set(inv.items.filter((i) => i.brain).map((i) => i.id));
    const want = inv.modules.filter((m) => m.rows.some((id) => !brain.has(id)) || m.unplaced.length).map((m) => m.label);
    assert.deepEqual(h.byCls("mgroup").map((g) => g.children[0].textContent), want, c.id);
  }
  assert.deepEqual(missing, []);
});

await ok("each route gets its card; refusals have nothing to build; template plans none of the v2 cards", () => {
  for (const c of CASES) {
    const h = FD.harness(BT); h.tab.full = FULL; h.tab.add(copy(c.plan));
    const has = (k) => h.byCls(k).length > 0;
    if (c.plan.route === "compose") {
      assert.ok(has("dcard") && has("pcard") && has("ccard"), c.id);
      assert.equal(has("runcard"), !!(c.plan.runtime && c.plan.runtime.bridge), c.id);
      assert.equal(has("pincard"), Object.keys(c.plan.pins || {}).length > 0, c.id);
    } else if (c.plan.route === "refuse") {
      assert.ok(has("rcard") && !has("ilist") && !has("stepcard") && !has("dcard"), c.id);
    } else if (c.plan.route === "unclear") {
      assert.equal(h.byCls("uex").length, Math.min(3, (c.plan.examples || []).length), c.id);
    } else {
      assert.equal(h.byCls("v2card").length, 0, c.id);
    }
  }
});

await ok("steps: every module with step text has steps, highlighted pieces belong to that module, no 'Add the' fallback", () => {
  for (const c of routes.compose) {
    const p = copy(c.plan);
    const { items, steps } = B.deriveSteps(p);
    const owner = B.piecesByModule(p, items);
    for (const m of p.modules) if ((m.step_text || []).length) assert.ok(steps.some((s) => s.module === m.id), `${c.id} ${m.type}`);
    for (const s of steps) {
      assert.ok(!/^Add the\b/.test(s.text), `${c.id}: ${s.text}`);
      assert.ok(s.added.every((i) => owner[i] === s.module || s === steps.filter((x) => x.kind === "build").pop()), `${c.id} step ${s.n}`);
      if (s.show) assert.ok(s.show.every((i) => i >= 0 && i < items.length), c.id);
    }
  }
});

await ok("refusals: a closest-build command is always jim's own build phrase (planner.py _BUILD: help me build <goal>)", () => {
  for (const c of routes.refuse) {
    const r = B.refusalInfo(c.plan);
    assert.ok(r.reason.length > 10 && r.code, c.id);
    if (r.command) {
      assert.match(r.command, /^help me build [^,;()]{3,80}$/, c.id);
      assert.ok(!/\b(then|tell me|send|show|type|write|wait)\b/i.test(r.command.slice(14)), c.id);
    }
  }
  for (const c of routes.unclear) for (const x of B.unclearExamples(c.plan)) assert.match(x.command, /^help me build \S/, c.id);
});

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

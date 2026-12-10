// The phone's stability numbers for every composed fixture plan, for feasibility.py's parity test.
//
//   node tools/export_layout_stability.mjs           write tests/fixtures/layout_stability.json
//   node tools/export_layout_stability.mjs --check   exit 1 if it is out of date
//
// Per plan id: remote/site/layout.js layoutModules(plan).stability: support (floor contacts, plate
// frame mm), com [x, y, z], mass_g, margin_mm (the COM's distance inside the support hull),
// arm_margin_mm (the worst of the arm-at-full-reach cases, or null), arms {module id: [x, y] arm
// axis}, ok, why; plus fits and the plate. The model is written at the top of layout.js stability().
// Regenerate after tools/export_composed.py. Deterministic (the packer uses a work budget, not the clock).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LY = await import(pathToFileURL(join(ROOT, "remote", "site", "layout.js")).href);
const FIX = join(ROOT, "tests", "fixtures", "composed_plans.json");
const OUT = join(ROOT, "tests", "fixtures", "layout_stability.json");

export function build() {
  const cases = JSON.parse(readFileSync(FIX, "utf8")).cases.filter((c) => c.plan.route === "compose");
  const plans = {};
  for (const c of cases) {
    const L = LY.layoutModules(c.plan);
    const s = L.stability;
    plans[c.id] = { plate: [L.plate.nx, L.plate.ny], base: L.base, fits: L.fits, support: s.support.map((p) => p.map((v) => Math.round(v * 10) / 10)),
                    com: s.com, mass_g: s.mass_g, margin_mm: s.margin_mm, arm_margin_mm: s.arm_margin_mm, arms: s.arms || {}, ok: s.ok, why: s.why };
  }
  return { about: "layout.js stability per composed fixture plan (tools/export_layout_stability.mjs); the model is at the top of stability() in remote/site/layout.js", plans };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const text = JSON.stringify(build(), null, 0).replace(/\},"/g, '},\n"') + "\n";
  if (process.argv.includes("--check")) {
    let cur = "";
    try { cur = readFileSync(OUT, "utf8"); } catch { /* missing */ }
    if (cur !== text) { console.error("tests/fixtures/layout_stability.json is out of date: run node tools/export_layout_stability.mjs"); process.exit(1); }
    console.log("layout_stability.json is current");
  } else {
    writeFileSync(OUT, text);
    console.log(`wrote ${OUT}: ${Object.keys(build().plans).length} plans`);
  }
}

// The layout table: the chassis plate, post height and fit for every build the planner makes.
//
//   node tools/layout_table.mjs            print the table
//   node tools/layout_table.mjs --write    write components.json "layouts", then run
//                                          python tools/sync_components.py
//   node tools/layout_table.mjs --check    exit 1 if components.json "layouts" differs from
//                                          what --write would write
//   node tools/layout_table.mjs --arch     also print the composed archetype rows (G2): which
//                                          table row each arch:<archetype>:<driver>:<pack> key uses
//
// It calls remote/site/layout.js for each (kind, driver, battery, power) the planner
// (unoq_app/python/build_plans.py) looks up: car_tt_<driver>_<battery>, car_tt_<driver>,
// car_tt, car_lego, servo, servo_<model>, imu. A car's plate is the smallest that fits, never
// under defaults.min_car_plate (decision D2/D3). A row whose parts fit no plate gets
// fit: false, why and suggest (a swap that does fit), and its parts that have no room stand
// on the table beside the robot. Deterministic: same data, same table. Standard library only.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "remote", "site");
const SOURCE = join(SITE, "data", "components.json");
const L = await import(pathToFileURL(join(SITE, "layout.js")).href);
const DATA = JSON.parse(readFileSync(SOURCE, "utf8"));
const C = DATA.components;
const MIN_CAR = { nx: DATA.defaults.min_car_plate[0], ny: DATA.defaults.min_car_plate[1] };
// the plates the stationary builds had before Stage 1 (their floor; the packer may need more)
const FLOOR = { servo: { nx: 14, ny: 8 }, imu: { nx: 12, ny: 8 } };

// build_plans.py DRIVER_COMPONENT values, in its order
const DRIVERS = ["maker_drive", "l298n", "tb6612_sparkfun", "drv8833_pololu", "l293d", "mx1508"];
const BATTERIES = ["aa4_keystone_2477", "aa2_keystone_2462", "lipo_2s"];
const SERVOS = ["sg90", "mg90s", "mg996r"];
const BANK = DATA.defaults.power;
// decision D1: a LiPo (and no AA pack) powers jim through VIN; otherwise the power bank rides along
const powerFor = (battery) => (battery === "lipo_2s" ? null : BANK);

export function rows() {
  const out = [];
  const car = (key, driver, battery) => out.push({ key, kind: "car", motors: "tt", driver, battery, power: powerFor(battery) });
  car("car_tt", DATA.defaults.driver, "aa4_keystone_2477");
  for (const d of DRIVERS) {
    car(`car_tt_${d}`, d, "aa4_keystone_2477");
    for (const b of BATTERIES) car(`car_tt_${d}_${b}`, d, b);
  }
  out.push({ key: "car_lego", kind: "car", motors: "lego", driver: null, battery: null, power: BANK });
  out.push({ key: "servo", kind: "servo", motors: null, driver: null, battery: null, power: BANK, servo: "sg90" });
  for (const s of SERVOS) out.push({ key: `servo_${s}`, kind: "servo", motors: null, driver: null, battery: null, power: BANK, servo: s });
  out.push({ key: "imu", kind: "imu", motors: null, driver: null, battery: null, power: BANK });
  return out;
}

const big = (a, b) => (a.nx * a.ny >= b.nx * b.ny ? a : b);
const atLeast = (p, floor) => ({ nx: Math.max(p.nx, floor.nx), ny: Math.max(p.ny, floor.ny) });
function layoutAt(r, plate, extra = {}) {
  if (r.kind === "car") return L.layoutCar({ motors: r.motors, driver: r.driver, battery: r.battery, power: r.power, plate, ...extra });
  if (r.kind === "servo") return L.layoutServo({ plate, servo: r.servo, power: r.power, posts: L.servoPostPitches(r.servo) });
  return L.layoutImu({ plate, power: r.power });
}
const minOf = (r, extra = {}) => (r.kind === "car"
  ? L.minPlate("car", { motors: r.motors, driver: r.driver, battery: r.battery, power: r.power, ...extra })
  : r.kind === "servo" ? L.minPlate("servo", { servo: r.servo, power: r.power, posts: L.servoPostPitches(r.servo) })
    : L.minPlate("imu", { power: r.power }));
const fmt = (p) => (p ? `${p.nx} x ${p.ny}` : "none");
const label = (id) => (id ? C[id].label.replace(/ \(.*\)$/, "") : "-");
const MAX = DATA.printed.chassis_plate.limits;
const MAX_PLATE = { nx: MAX.nx.max, ny: MAX.ny.max };

// a swap that fits the largest plate, for a row that fits none
function suggest(r) {
  if (r.kind === "servo") return `stand the ${label(r.servo)} on its own body on the table in front of the plate (its mount is too long for a ${MAX_PLATE.nx} x ${MAX_PLATE.ny} plate); print no posts for it`;
  if (r.motors === "lego") return "carry jim's power bank elsewhere, or measure your LEGO motor and ask me again";
  if (r.kind !== "car") return "measure the parts you have and ask me again";
  const tries = [];
  if (r.driver !== "maker_drive") tries.push(["a Cytron Maker Drive", { driver: "maker_drive" }]);
  if (r.driver !== "tb6612_sparkfun") tries.push(["a TB6612 breakout", { driver: "tb6612_sparkfun" }]);
  if (r.battery !== "lipo_2s") tries.push(["a 2S LiPo (it powers jim through VIN, no power bank)", { battery: "lipo_2s", power: null }]);
  if (r.battery !== "aa2_keystone_2462") tries.push(["a 2 x AA holder", { battery: "aa2_keystone_2462" }]);
  const ok = tries.filter(([, x]) => L.layoutCar({ motors: "tt", driver: r.driver, battery: r.battery, power: r.power, plate: MAX_PLATE, strict: true, ...x }).fits);
  if (!ok.length) return "use smaller parts: measure them and ask me again";
  return `use ${ok.map(([t]) => t).slice(0, 2).join(" or ")}`;
}

export function table() {
  return rows().map((r) => {
    const min = minOf(r);
    const floor = r.kind === "car" ? MIN_CAR : FLOOR[r.kind];
    const plate = min ? atLeast(big(min, floor), floor) : (r.kind === "car" ? MAX_PLATE : floor);
    const lay = layoutAt(r, plate);
    const fit = !!min && lay.fits;
    const pitches = r.kind === "car" ? (lay.deck ? lay.deck.pitches : null)
      : r.kind === "servo" ? (lay.servo.on === "posts" ? lay.servo.pitches : null) : null;
    // the deck the exhaustive search chose (layouts "deck": G2 composed cars start from it)
    // [pitches, c1, r1, c2, r2, oi, oj, ox] (compact: components.js has a size budget); only on the
    // car_tt_<driver>_<battery> rows (car_tt and car_tt_<driver> repeat the 4 x AA row)
    const deck = r.kind === "car" && r.motors === "tt" && fit && lay.deck && lay.mounts && r.key === `car_tt_${r.driver}_${r.battery}`
      ? [lay.deck.pitches, ...lay.deck.rect, ...lay.deck.offset, lay.mounts.ox] : null;
    // decision 6: a deck that also leaves room for an upper deck over jim (2-deck composed cars)
    const deck2 = deck ? L.carDeck2({ plate: [plate.nx, plate.ny], driver: r.driver, battery: r.battery, power: r.power }) : null;
    return { ...r, min, plate, lay, fit, pitches, deck, deck2 };
  });
}

function whyText(r) {
  const lay = r.lay;
  if (!r.fit) return lay.why || "no room";
  if (r.kind !== "car") return lay.why;
  const parts = lay.items.map((it) => `the ${label(it.id)} ${it.on === "mount" ? "on a mount base" : "on the plate"}`).join(", ");
  return `${parts ? parts + "; " : ""}jim's tray on 4 deck posts ${lay.deck.pitches} pitches tall`;
}

// the layouts keys tools/sync_components.py accepts (fit / suggest / deck_pitches once it knows them)
function acceptedKeys() {
  const src = readFileSync(join(ROOT, "tools", "sync_components.py"), "utf8");
  const m = src.match(/LAYOUT_KEYS\s*=\s*\{([^}]*)\}/);
  return m ? new Set([...m[1].matchAll(/"(\w+)"/g)].map((x) => x[1])) : new Set();
}

function layoutsJson(t, keys) {
  const out = {};
  for (const r of t) {
    const row = { plate: [r.plate.nx, r.plate.ny], kind: r.kind, motors: r.motors, driver: r.driver, battery: r.battery,
                  power: r.power, deck_pitches: r.pitches, fit: r.fit, why: whyText(r), ...(r.deck ? { deck: r.deck } : {}), ...(r.deck2 ? { deck2: r.deck2 } : {}) };
    if (!r.fit) row.suggest = suggest(r);
    out[r.key] = Object.fromEntries(Object.entries(row).filter(([k]) => keys.has(k)));
  }
  return out;
}

// components.json keeps its hand layout: replace only the "layouts" block, one row per line
function writeLayouts(layouts) {
  const text = readFileSync(SOURCE, "utf8");
  const start = text.indexOf('\n  "layouts": {');
  if (start < 0) throw new Error("components.json has no top-level layouts block");
  const end = text.indexOf("\n  }", start + 1);
  const body = Object.entries(layouts).map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v).replace(/,"/g, ', "').replace(/":/g, '": ')}`).join(",\n");
  const next = text.slice(0, start) + `\n  "layouts": {\n${body}` + text.slice(end);
  JSON.parse(next);
  return next;
}

// the composed archetypes' keys (plan_v2.layout_fallback: arch:<archetype>:<driver>:<pack>) and the row each uses
function archRows() {
  const out = [];
  for (const [a, spec] of Object.entries(DATA.archetypes || {})) {
    for (const d of DRIVERS) for (const b of BATTERIES) {
      const key = `arch:${a}:${d}:${b}`;
      const hit = L.tableRow(key, DATA.layouts);
      if (hit && (spec.modules || []).some((m) => (m.type || m) === "drive_diff2")) out.push([key, hit.key]);
    }
  }
  return out;
}

function main(argv) {
  const t = table();
  const w = Math.max(...t.map((r) => r.key.length));
  console.log(`${"layout".padEnd(w)}  plate    smallest  posts  fit    parts`);
  for (const r of t) {
    console.log(`${r.key.padEnd(w)}  ${fmt(r.plate).padEnd(7)}  ${fmt(r.min).padEnd(8)}  ${String(r.pitches ?? "-").padEnd(5)}  ${String(r.fit).padEnd(5)}  `
      + `${r.servo ? label(r.servo) : `${label(r.driver)} / ${label(r.battery)}`} / ${r.power ? "power bank" : "no bank"}`
      + (r.fit ? "" : `  -> ${suggest(r)}`));
  }
  if (argv.includes("--arch")) for (const [k, row] of archRows()) console.log(`${k} -> ${row}`);
  if (argv.includes("--write") || argv.includes("--check")) {
    const keys = acceptedKeys();
    const missing = ["deck_pitches", "fit", "suggest"].filter((k) => !keys.has(k));
    if (missing.length) console.error(`\nnote: tools/sync_components.py doesn't accept ${missing.join(", ")} in layouts yet; left out`);
    const want = layoutsJson(t, keys);
    if (argv.includes("--check")) {
      const same = JSON.stringify(want) === JSON.stringify(DATA.layouts);
      if (!same) console.error("components.json layouts is out of date: run node tools/layout_table.mjs --write");
      return same ? 0 : 1;
    }
    writeFileSync(SOURCE, writeLayouts(want));
    console.log("\nwrote components.json layouts; now run: python tools/sync_components.py");
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main(process.argv.slice(2)));

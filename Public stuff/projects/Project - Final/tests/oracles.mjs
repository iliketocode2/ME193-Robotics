// Layout invariants as importable checks (writeup/PLAN_general.md G2.3), shared by
// tests/test_ar.mjs (the template layouts) and tests/test_layout_general.mjs (composed plans).
// Not a test runner. Every check returns a list of problems ([] when it holds), so a caller can
// assert on it or count it. Boxes are layout.js plate-frame boxes [x0, y0, z0, x1, y1, z1] with
// { id, group, bought, box }; pieces are assembly.js pieces (world frame).
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..", "remote", "site");
const A = await import(pathToFileURL(join(SITE, "assembly.js")));
const LY = await import(pathToFileURL(join(SITE, "layout.js")));

const near = (a, b, tol) => Math.abs(a - b) <= tol;
export const fmtBox = (b) => `[${b.map((v) => v.toFixed(1)).join(", ")}]`;

// no two boxes of different groups collide (a bought part keeps CLEAR = 0.5 mm sideways;
// printed parts may touch; parts may rest on each other)
export function noOverlap(boxes, name = "") {
  const out = [];
  for (let a = 0; a < boxes.length; a++) for (let b = a + 1; b < boxes.length; b++) {
    const p = boxes[a], q = boxes[b];
    if (p.group && p.group === q.group) continue;
    if (LY.collides(p.box, q.box, LY.pairClear(p, q))) out.push(`${name}: ${p.id} ${fmtBox(p.box)} hits ${q.id} ${fmtBox(q.box)}`);
  }
  return out;
}

// jim (the UNO Q) drawn exactly once, as the procedural model, its LED matrix facing up
export function jimOnce(items, name = "") {
  const jims = items.filter((i) => i.componentId === "unoq");
  if (jims.length !== 1) return [`${name}: ${jims.length} UNO Qs`];
  const jim = jims[0], out = [];
  if (!(jim.kind === "model" && jim.model === "unoq" && /^jim\b/.test(jim.label))) out.push(`${name}: jim drawn as ${jim.kind}/${jim.model} "${jim.label}"`);
  if (!(jim.matrix[10] > 0.999)) out.push(`${name}: jim's top faces ${jim.matrix.slice(8, 11)}`);
  return out;
}

// nothing (outside jim's own deck group) over jim's LED matrix, and nothing in the USB-C plug's room
export function usbAndLedClear(boxes, dp, name = "") {
  const out = [];
  for (const b of boxes) {
    if (b.group === "deck") continue;
    if (LY.xyOverlap(b.box, dp.led) && b.box[5] > dp.led[2]) out.push(`${name}: ${b.id} covers the LED matrix`);
    if (LY.collides(b.box, dp.usbKeepout, 0)) out.push(`${name}: ${b.id} ${fmtBox(b.box)} is in the USB-C plug's room ${fmtBox(dp.usbKeepout)}`);
  }
  return out;
}

// deck posts: each on a plate hole of an nx x ny plate (the 8 mm grid), standing on the plate top
export function postsOnGrid(posts, nx, ny, zTop, name = "") {
  const out = [];
  for (const [i, j] of posts) {
    if (!(Number.isInteger(i) && Number.isInteger(j) && i >= 0 && j >= 0 && i < nx && j < ny)) out.push(`${name}: post (${i}, ${j}) off the ${nx} x ${ny} plate`);
    const b = LY.postBox(i, j, zTop);
    if (!near((b[0] + b[3]) / 2, 8 * i + 4, 1e-6) || !near(b[2], LY.PT, 1e-6)) out.push(`${name}: post (${i}, ${j}) not on its hole`);
  }
  return out;
}

// jim's tray on its 4 posts: the tray on the 8 mm grid and every post under a kept tray hole
export function trayOnPosts(deck, name = "") {
  const out = [];
  if (!near(deck.tray[0] % 8, 0, 1e-9) || !near(deck.tray[1] % 8, 0, 1e-9)) out.push(`${name}: tray off the 8 mm grid`);
  for (const p of deck.posts || []) {
    if (!LY.trayKept(...p.tray)) out.push(`${name}: post under tray cell ${p.tray}, not a kept hole`);
    if (p.plate[0] * 8 !== deck.tray[0] + p.tray[0] * 8 || p.plate[1] * 8 !== deck.tray[1] + p.tray[1] * 8) out.push(`${name}: post ${p.plate} not under its tray hole`);
  }
  return out;
}

// world-frame: a TT car's wheels and caster touch the table (within tol mm), nothing else below it
export function wheelsOnTable(items, name = "", tol = 1.0) {
  const out = [];
  for (const side of ["left", "right"]) {
    const w = items.find((i) => i.label === `${side} wheel`);
    if (!w) { out.push(`${name}: no ${side} wheel`); continue; }
    const c = A.apply(w.matrix, [0, 0, 0]), az = w.matrix[10];
    const low = c[2] - (w.size[0] / 2) * Math.sqrt(Math.max(0, 1 - az * az));
    if (!near(low, 0, tol)) out.push(`${name}: ${side} wheel bottom ${low}`);
  }
  const caster = items.find((i) => i.label === "caster");
  if (caster) {
    const contact = A.apply(caster.matrix, [0, 0, -caster.size[2] / 2]);
    if (!near(contact[2], 0, tol)) out.push(`${name}: caster bottom ${contact[2]}`);
  }
  return out;
}

// world-frame: nothing below the table (wheels and the caster touch it by design)
export function aboveTable(items, name = "", tol = 0.05) {
  const out = [];
  for (const x of items) {
    if (/wheel|caster/.test(x.label)) continue;
    const z = Math.min(...A.corners(x).map((p) => p[2]));
    if (z < -tol) out.push(`${name}: ${x.label} below the table (${z.toFixed(2)})`);
  }
  return out;
}

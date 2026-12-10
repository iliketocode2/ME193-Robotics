// build.js: the Build tab's data, worked out on the phone from a plan jim sends
// (ME193/q/<name>/plan: goal, summary, have, need, wiring, code, stl, steps).
//  * deriveInventory: one row per thing you need: jim (the UNO Q, always first: the brain
//    that runs the language model), printed parts (from plan.stl, counted from assembly.js)
//    and bought parts (plan.have / plan.need, bolts named in the steps), with quantities.
//    Rows carry "Measure before printing" lists (plan.measure, else parts.js unverifiedFor)
//    and fit: false + why + suggest for a part with no room on the robot; the plan's
//    unused / unknown names come back beside the rows.
//  * deriveSteps: short numbered steps, each with the pieces placed so far (assembly.js)
//    and the newly added ones, for a picture per step.
//  * PlanStore: the plans seen this session, newest = the current build; a plan with the
//    same goal replaces the old one and marks what changed ("New", "Resized").
//  * have/need ticks, kept per plan in localStorage.
// Pure module, no DOM: tests/test_phone_page.mjs runs it in node.
import { assemble, planParts } from "./assembly.js?v=9";
import { describe } from "./stl.js?v=7";
import { componentFor, unverifiedFor, DATA_ROOT } from "./parts.js?v=3";

// ── small text helpers ─────────────────────────────────────────────────────
export const planKey = (plan) => String((plan && plan.goal) || "plan").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() || "plan";
export const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const words = (s) => String(s).trim().split(/\s+/).filter(Boolean);
export const stableParams = (p) => JSON.stringify(Object.keys(p || {}).sort().map((k) => [k, p[k]]));
// what decides the pictures: the printed parts and their sizes
export const planSig = (plan) => JSON.stringify((Array.isArray(plan && plan.stl) ? plan.stl : [])
  .filter((s) => s && typeof s.name === "string").map((s) => [s.name, stableParams(s.params)]));

const TAIL = new Set(["for", "to", "and", "the", "a", "an", "of", "with", "on", "in", "or", "then", "it", "your", "my"]);
// One short sentence: the first clause, no parentheses, at most `max` words.
export function concise(text, max = 15) {
  let s = String(text || "").split(";")[0].replace(/\s*\([^)]*\)/g, "").replace(/\s+/g, " ").trim();
  let w = words(s);
  if (w.length > max) {
    const head = w.slice(0, max).join(" ");
    const comma = head.lastIndexOf(",");
    s = comma > 20 ? head.slice(0, comma) : head;
    w = words(s);
    while (w.length > 3 && TAIL.has(w[w.length - 1].toLowerCase())) w.pop();   // don't end on "for", "the", ...
    s = w.join(" ");
  }
  s = s.replace(/[\s,:–-]+$/, "");
  return s && !/[.!?]$/.test(s) ? s + "." : s;
}

const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, eight: 8, both: 2, pair: 2 };
// "2 wheels for the motor shafts" -> { qty: 2, name: "Wheels", note: "for the motor shafts" }
export function parseItem(text) {
  let t = String(text || "").trim(), qty = 1;
  let m = t.match(/^(\d+)\s+(.+)$/);
  if (m) { qty = Number(m[1]); t = m[2]; }
  else if ((m = t.match(/^(a|an|one|two|three|four|five|six|eight|both|pair)\s+(?:of\s+)?(.+)$/i))) { qty = NUM[m[1].toLowerCase()]; t = m[2]; }
  let note = "";
  const k = t.search(/\s(for|to|on)\s/);
  if (k > 0) { note = t.slice(k + 1); t = t.slice(0, k); }
  return { qty, name: cap(t.trim()), note };
}

// a simple glyph name per kind of bought part (the page draws a small icon for it)
export function glyphFor(name) {
  const n = String(name).toLowerCase();
  if (/servo/.test(n)) return "servo";
  if (/motor driver|l298|driver|h-bridge/.test(n)) return "driver";
  if (/motor/.test(n)) return "motor";
  if (/wheel|caster|skid/.test(n)) return "wheel";
  if (/batter|aa\b|lipo|power/.test(n)) return "battery";
  if (/uno|arduino|board|jim|esp32|pico/.test(n)) return "board";
  if (/bolt|screw|nut|m\d\b/.test(n)) return "bolt";
  if (/wire|cable|jumper/.test(n)) return "wire";
  return "part";
}

const STOP = new Set(["the", "a", "an", "for", "of", "and", "or", "my", "your", "with", "to", "on", "in"]);
const tokens = (s) => new Set(words(String(s).toLowerCase().replace(/[^a-z0-9 ]+/g, " "))
  .filter((w) => w.length >= 2 && !STOP.has(w)).map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w)));
// A part you taught the phone's camera ("SG90 servo", "battery pack") counts as "have"
// when its words are all in the item's name, or the other way round.
export function taughtMatch(name, taught = []) {
  const a = tokens(name);
  if (!a.size) return null;
  for (const t of taught || []) {
    const b = tokens(t);
    if (!b.size) continue;
    if ([...b].every((w) => a.has(w)) || [...a].every((w) => b.has(w))) return t;
  }
  return null;
}

// ── inventory ──────────────────────────────────────────────────────────────
export const PRINTED_NAMES = { chassis_plate: "Chassis plate", tt_motor_mount: "TT motor mount", sg90_mount: "Servo mount",
                               lego_servo_horn_adapter: "Servo arm (LEGO horn adapter)", unoq_tray: "jim's tray (UNO Q mount)",
                               deck_post: "Deck post", upper_plate: "Upper deck plate" };
export const BOARD_NAME = "Arduino UNO Q (jim)";
export const BOARD_ROLE = "The brain: runs the language model";
function boltsFrom(plan, items) {
  const text = [...(plan.steps || []), ...(plan.stl || []).map((s) => (s && s.why) || "")].join(" ");
  const m = text.match(/(?:(\d+|two|four|six|eight)\s+)?\b(M\d(?:\.\d)?)(?:\s*(?:x|×)\s*(\d+))?\s+(bolts?|screws?)(\s+and\s+nuts)?/i);
  if (!m) return null;
  let qty = m[1] ? (Number(m[1]) || NUM[m[1].toLowerCase()]) : null;
  if (!qty) {
    const motors = items.filter((i) => /TT motor$/.test(i.label)).length;
    if (motors) qty = 2 * motors;                       // a TT motor bolts on with two
  }
  const kind = /screw/i.test(m[4]) ? "screws" : "bolts";
  return { qty, name: `${m[2].toUpperCase()}${m[3] ? ` × ${m[3]}` : ""} ${kind}${m[5] || /nuts/i.test(text) ? " and nuts" : ""}` };
}

// What to measure before printing (plan 0.5): the plan's own list ({id, label, what}),
// or for an older plan without one, parts.js unverifiedFor (same ids, `measure` lists).
export function measureList(plan) {
  if (Array.isArray(plan && plan.measure)) {
    return plan.measure.filter((m) => m && typeof m.id === "string")
      .map((m) => ({ id: m.id, label: String(m.label || m.id), what: (Array.isArray(m.what) ? m.what : []).map(String) }));
  }
  try { return unverifiedFor(plan).map((m) => ({ id: m.id, label: m.label, what: m.measure })); } catch { return []; }
}
// the component ids a row depends on (for its chip): bought parts by name, bolts by kind,
// printed parts by what they're printed against (components.json printed.<name>.for)
const NO_CHIP = new Set(["jumpers"]);                // nothing to print against a wire's length
function rowComponents(it, first) {
  if (it.kind === "printed") {
    const name = it.id.replace(/^print:/, "");
    const p = Object.hasOwn(DATA_ROOT.printed, name) ? DATA_ROOT.printed[name] : null;
    // LEGO pin fit is one test print: say it once, on the first printed part
    return (p ? p.for : []).filter((id) => id !== "lego_technic" || first);
  }
  if (it.glyph === "bolt") return ["m3_bolt_30", "m3_nut"];
  return it.componentId && !NO_CHIP.has(it.componentId) ? [it.componentId] : [];
}

// "use a Cytron Maker Drive or a TB6612 breakout (they don't fit as listed: ...)" -> the part,
// with the long reason kept apart as `why`
function splitReason(text) {
  const t = String(text).trim();
  const k = t.indexOf(" (");
  if (k > 0 && t.endsWith(")") && t.length - k > 30) return { text: t.slice(0, k), why: t.slice(k + 2, -1) };
  return { text: t, why: "" };
}

// the smallest plate in components.json layouts that fits every part of this car, or null
function biggerPlate(plan) {
  try {
    const use = planParts(plan);
    const fits = Object.values(DATA_ROOT.layouts || {}).filter((l) => l && l.kind === "car" && l.fit !== false && l.motors === "tt"
      && l.driver === use.driver && l.battery === use.battery && Array.isArray(l.plate));
    fits.sort((a, b) => a.plate[0] * a.plate[1] - b.plate[0] * b.plate[1]);
    return fits.length ? fits[0].plate : null;
  } catch { return null; }
}

// -> { key, items: [{ id, kind: "printed"|"bought", name, note, qty, size, why, glyph, params, file, defaultHave, taught,
//                     componentId, brain, verify: [{id, label, what}], fit, misfit, suggest }],
//      measure: [{id, label, what}], unused: [names], unknown: [names] }
// jim (the UNO Q) is always the first row: every plan runs on it (plan.board, Stage 1).
export function deriveInventory(plan, { taught = [] } = {}) {
  const items = [];
  if (!plan || typeof plan !== "object") return { key: "plan", items, measure: [], unused: [], unknown: [] };
  if (isComposed(plan)) return moduleInventory(plan, { taught });
  if (isRefusal(plan)) return { key: planKey(plan), items, measure: [], unused: [], unknown: namesOf(plan, "unknown") };
  const detail = {};
  const pieces = assemble(plan, detail);
  const layoutWhy = (detail.layout && detail.layout.why) || "";
  const misfitWhy = (ps) => { const p = ps.find((x) => x.fit === false); return p ? String(p.why || layoutWhy || "") : null; };
  const bought = new Map();
  const addBought = (text, have, extra = {}) => {
    let { text: t, why } = splitReason(text);
    let note0 = "";
    if (/^use\s+/i.test(t)) { t = t.replace(/^use\s+/i, ""); note0 = "instead of what you have"; }
    const it = parseItem(t);
    const id = `buy:${slug(it.name)}`;
    if (!it.name || bought.has(id)) return null;
    let componentId = null;
    try { componentId = componentFor(it.name) || componentFor(t); } catch { /* unknown name */ }
    if (componentId === "unoq" && bought.has(`buy:${slug(BOARD_NAME)}`)) return null;   // jim is listed once
    const tm = taughtMatch(it.name, taught);
    const row = { id, kind: "bought", name: it.name, note: it.note || note0, qty: it.qty, size: "", why, glyph: glyphFor(it.name),
                  params: null, file: null, defaultHave: have || !!tm, taught: tm, componentId, ...extra };
    bought.set(id, row);
    return row;
  };
  // jim first, whatever the plan lists (old plans without plan.board too)
  addBought(BOARD_NAME, true, { glyph: "board", brain: true, note: BOARD_ROLE, componentId: "unoq" });
  const seen = new Set();
  for (const s of Array.isArray(plan.stl) ? plan.stl : []) {
    if (!s || typeof s.name !== "string" || seen.has(s.name)) continue;
    seen.add(s.name);
    let size = "";
    try { size = describe(s.name, s.params); } catch { /* unknown part: name only */ }
    const mine = pieces.filter((p) => p.name === s.name);
    const said = Number(((s.why || "").match(/\(print (\d+)\)|print (\d+):/) || []).slice(1).find(Boolean));
    items.push({ id: `print:${s.name}`, kind: "printed", name: PRINTED_NAMES[s.name] || cap(s.name.replace(/_/g, " ")), note: "", qty: mine.length || said || 1,
                 size, why: s.why || "", glyph: "printed", params: s.params || {}, file: typeof s.file === "string" ? s.file : null,
                 defaultHave: false, taught: null, componentId: null, misfit: misfitWhy(mine) });
  }
  for (const h of Array.isArray(plan.have) ? plan.have : []) if (typeof h === "string") addBought(h, true);
  for (const n of Array.isArray(plan.need) ? plan.need : []) if (typeof n === "string") addBought(n, false);
  const bolts = boltsFrom(plan, pieces);
  if (bolts) addBought(`${bolts.qty || ""} ${bolts.name}`.trim(), false, { componentId: "m3_bolt_30" });
  for (const row of bought.values()) row.misfit = row.componentId ? misfitWhy(pieces.filter((p) => p.componentId === row.componentId)) : null;
  const board = bought.get(`buy:${slug(BOARD_NAME)}`);
  items.unshift(board);
  items.push(...[...bought.values()].filter((r) => r !== board));
  // parts with no room on the robot: why, and what would help
  // what would help: the planner's own suggestion ("use a Cytron Maker Drive or a TB6612
  // breakout"), else a bigger plate that fits (components.json layouts), else the table
  const plate = items.some((i) => i.misfit != null) ? biggerPlate(plan) : null;
  const use = (Array.isArray(plan.need) ? plan.need : []).map((n) => splitReason(String(n)).text).find((t) => /^use\s+/i.test(t));
  for (const it of items) {
    it.fit = it.misfit == null;
    if (it.fit) { delete it.misfit; continue; }
    it.suggest = use ? `${cap(use.replace(/[.\s]+$/, ""))} instead.`
      : plate ? `Ask jim for a ${plate[0]} x ${plate[1]} plate, or keep it on the table beside the robot.`
      : "Keep it on the table beside the robot.";
  }
  // "Measure before printing": each row gets the unverified parts it depends on
  const measure = measureList(plan);
  const byId = new Map(measure.map((m) => [m.id, m]));
  let first = true;
  for (const it of items) {
    const ids = rowComponents(it, it.kind === "printed" && first);
    if (it.kind === "printed") first = false;
    it.verify = [...new Set(ids)].filter((id) => byId.has(id)).map((id) => byId.get(id));
  }
  const names = (k) => (Array.isArray(plan[k]) ? plan[k].filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()) : []);
  return { key: planKey(plan), items, measure, unused: names("unused"), unknown: names("unknown") };
}

// have/need: what you ticked wins; otherwise the plan's (and the camera's) guess
export function haveState(inv, stored = {}) {
  const out = {};
  for (const it of inv.items) out[it.id] = typeof stored[it.id] === "boolean" ? stored[it.id] : !!it.defaultHave;
  return out;
}
export function progress(inv, state) {
  const total = inv.items.length, ready = inv.items.filter((it) => state[it.id]).length;
  return { ready, total, text: `${ready} of ${total} ready` };
}
const HAVE_KEY = (key) => `jimHave:${key}`;
export function loadHave(storage, key) {
  try { const v = JSON.parse(storage.getItem(HAVE_KEY(key)) || "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}
export function saveHave(storage, key, stored) {
  try { storage.setItem(HAVE_KEY(key), JSON.stringify(stored)); } catch { /* full or private mode */ }
}

// ── steps ─────────────────────────────────────────────────────────────────
// Assembly order and wording per kind of piece (labels from assembly.js). Pieces that
// match no rule get a step of their own ("Add the ...").
const RULES = [
  { re: /^chassis plate$/, text: () => "Lay the printed chassis plate flat, holes up." },
  { re: /motor mount$/, text: (n) => (n > 1 ? `Pin the ${n} printed motor mounts onto the plate.` : "Pin the printed motor mount onto the plate.") },
  { re: /TT motor$/, text: (n) => (n > 1 ? "Bolt a TT motor to each mount with 2 M3 bolts and nuts." : "Bolt the TT motor to its mount with 2 M3 bolts and nuts.") },
  { re: /wheel$/, text: (n) => (n > 1 ? "Push a wheel onto each motor shaft." : "Push the wheel onto the motor shaft.") },
  { re: /^caster$/, text: () => "Fit the caster under the front of the plate." },
  { re: /battery/i, text: () => "Set the battery pack in its spot between the motor mounts." },
  { re: /driver|maker drive|l298n|tb6612|drv8833|l293d|mx1508/i, text: () => "Set the motor driver in its spot on the plate." },
  // jim's deck (cars): posts, the tray on them, jim on the tray. "jim's tray" comes before
  // /^jim\b/, which would match it too.
  { re: /deck post$/, text: (n) => `Pin the ${n} printed deck posts into the plate.` },
  { re: /^jim's tray/, text: (n, c) => (c.deck ? "Pin jim's printed tray onto the deck posts." : "Pin jim's printed tray flat onto the plate.") },
  { re: /^jim\b/, text: (n, c) => (!c.tray ? "Set jim, the UNO Q, on the table."
    : c.deck ? "Screw jim, the UNO Q, onto its tray, USB-C toward the back." : "Screw jim onto its tray.") },
  { re: /servo post$/, text: (n) => `Pin the ${n} printed servo posts into the plate.` },
  { re: /^servo mount$/, text: (n, c) => (c.servoPosts ? "Pin the printed servo mount onto its posts." : "Lay the printed servo mount flat.") },
  { re: /servo$|^servo shaft$/, text: () => "Drop the servo into the mount's pocket, shaft up." },
  { re: /^servo arm$/, text: () => "Press the printed arm onto the servo's shaft." },
  { re: /power bank/i, text: () => "Set the power bank in place and plug it into jim's USB-C." },
];
const OFF_ROBOT = / \(no room on the robot\)$/;
const the = (label) => { const l = label.replace(OFF_ROBOT, ""); return /^jim\b/.test(l) ? l : `the ${l}`; };
const HANDLED = /^(print|wire|connect|upload|screw|bolt|pin|put|attach|mount|plug)\b/i;

// -> { items (assembly.js pieces), steps: [{ n, text, kind: "build"|"wire"|"code"|"tip", show: [i], added: [i], alt }] }
export function deriveSteps(plan) {
  if (isComposed(plan)) return moduleSteps(plan);
  if (isRefusal(plan)) return { items: [], steps: [] };
  const items = plan && typeof plan === "object" ? assemble(plan) : [];
  const steps = [];
  const shown = [];
  const push = (s) => { steps.push({ n: steps.length + 1, ...s, alt: `Step ${steps.length + 1}: ${s.text.replace(/\.$/, "")}` }); };
  if (items.length) {
    const used = new Set();
    const groups = [];
    const ctx = { tray: items.some((it) => /^jim's tray/.test(it.label)), deck: items.some((it) => /deck post$/.test(it.label)), servoPosts: items.some((it) => /servo post$/.test(it.label)) };
    for (const r of RULES) {
      const idx = items.map((it, i) => (!used.has(i) && r.re.test(it.label) ? i : -1)).filter((i) => i >= 0);
      if (!idx.length) continue;
      idx.forEach((i) => used.add(i));
      // count real pieces ("left/right wheel" = 2), not the shaft that comes with a servo
      const n = idx.filter((i) => !/shaft$/.test(items[i].label)).length;
      // a part with no room on the robot (fit: false) goes on the table beside it
      const off = idx.every((i) => items[i].fit === false);
      groups.push({ idx, text: off ? `Set ${the(items[idx[0]].label)} beside the robot: no room on this plate.` : r.text(n, ctx) });
    }
    items.forEach((it, i) => { if (!used.has(i)) groups.push({ idx: [i], text: `${it.printed ? "Add the printed" : "Add the"} ${it.label.replace(OFF_ROBOT, "")}.` }); });
    for (const g of groups) {
      shown.push(...g.idx);
      push({ kind: "build", text: concise(g.text), show: [...shown], added: [...g.idx] });
    }
  }
  const all = items.map((_, i) => i);
  if (Array.isArray(plan && plan.wiring) && plan.wiring.length) {
    push({ kind: "wire", text: `Wire it up: ${plan.wiring.length} connections, listed below.`, show: all, added: [], wiring: plan.wiring });
  }
  if (plan && plan.code && plan.code.text) {
    push({ kind: "code", text: "Upload the sketch with Arduino App Lab or the Arduino IDE.", show: all, added: [], code: plan.code });
  }
  for (const s of Array.isArray(plan && plan.steps) ? plan.steps : []) {
    if (typeof s !== "string" || (items.length && HANDLED.test(s.trim()))) continue;
    push({ kind: "tip", text: concise(s), show: items.length ? all : null, added: [] });
  }
  return { items, steps };
}

// colors for a step picture: the newly added pieces stand out, the rest are calmer
export function stepLook(it, isAdded) {
  if (isAdded) return { color: 0xff8a1f, emissive: 0x4a2200, opacity: 1 };
  if (it.printed) return { color: 0xd8c7b4, emissive: 0, opacity: 1 };
  return { color: it.color, emissive: 0, opacity: 0.9 };
}

// ── plans this session ───────────────────────────────────────────────────────
// add(plan) -> { kind: "new" | "update" | "same", entry }. The current build is the
// newest entry. An update (same goal) keeps the have/need ticks and marks what changed:
// marks[id] = "new" (an item that wasn't there) or "resized" (a printed part's size changed).
export class PlanStore {
  constructor() { this.entries = []; this.current = null; }
  add(plan, { demo = false, taught = [] } = {}) {
    const key = planKey(plan);
    const inv = deriveInventory(plan, { taught });
    const old = this.entries.find((e) => e.key === key);
    if (old) {
      const same = JSON.stringify(old.plan) === JSON.stringify(plan);
      const marks = same ? old.marks : diffInventory(old.inv, inv);
      Object.assign(old, { plan, inv, marks, demo: old.demo || demo, version: old.version + (same ? 0 : 1) });
      this.entries.splice(this.entries.indexOf(old), 1);
      this.entries.push(old);
      this.current = old;
      return { kind: same ? "same" : "update", entry: old };
    }
    const entry = { key, plan, inv, marks: {}, demo, version: 1 };
    this.entries.push(entry);
    this.current = entry;
    return { kind: "new", entry };
  }
  select(key) { const e = this.entries.find((x) => x.key === key); if (e) this.current = e; return e || null; }
}
export function diffInventory(before, after) {
  const prev = new Map(before.items.map((it) => [it.id, it]));
  const marks = {};
  for (const it of after.items) {
    const p = prev.get(it.id);
    if (!p) marks[it.id] = "new";
    else if (it.kind === "printed" && (stableParams(p.params) !== stableParams(it.params) || p.qty !== it.qty)) marks[it.id] = "resized";
    else if (p.qty !== it.qty) marks[it.id] = "new";
  }
  return marks;
}

// ── plan v2 (G5): composed designs, refusals, "unclear" ─────────────────────────
// A composed plan (schema 2, route "compose") lists its modules: the inventory, the steps
// and the cards below read them instead of guessing from text. Template plans (route
// "template", and every v1 plan) keep the v1 path above exactly. A refusal has nothing
// to build: no parts, no steps, only its card. An "unclear" plan is today's help plan
// plus three example builds.
export const isComposed = (plan) => !!plan && plan.schema === 2 && plan.route === "compose" && Array.isArray(plan.modules) && plan.modules.length > 0;
export const isRefusal = (plan) => !!plan && plan.schema === 2 && plan.route === "refuse";
export const isUnclear = (plan) => !!plan && plan.schema === 2 && plan.route === "unclear";
// capitalized, except jim's name ("jim's power" stays lowercase, like everywhere on the page)
const capJ = (s) => (/^jim\b/i.test(String(s || "")) ? String(s).replace(/^Jim/, "jim") : cap(String(s || "")));
function namesOf(plan, k) {
  return Array.isArray(plan && plan[k]) ? plan[k].filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()) : [];
}
const CDATA = (id) => (id && Object.hasOwn(DATA_ROOT.components, id) ? DATA_ROOT.components[id] : null);
const PLANNED_DATA = (name) => (DATA_ROOT.printed_planned && Object.hasOwn(DATA_ROOT.printed_planned, name) ? DATA_ROOT.printed_planned[name] : null);
export const componentLabel = (id) => (CDATA(id) && CDATA(id).label) || String(id || "part").replace(/_/g, " ");
export function printedName(name) {
  if (Object.hasOwn(PRINTED_NAMES, name)) return PRINTED_NAMES[name];
  const p = PLANNED_DATA(name);
  return p && p.label ? p.label : cap(String(name).replace(/_/g, " "));
}
// assembly order (G5.3: chassis, drive, actuators, sensors, boards, jim, power), the same
// order plan_v2.py's step texts use
const PHASE = { chassis_car: 0, chassis_base: 0, drive_diff2: 1, drive_lego: 1, caster: 1, leg_2dof: 1, xy_stepper2: 2, arm_ndof: 2,
  gripper: 2, pan_tilt: 2, servo_joint: 2, pen_lift: 2, pump: 2, line_array: 3, sense_ultrasonic: 3, sense_color: 3, sense_soil: 3,
  sense_imu: 3, phone_camera: 3, servo_board: 4, core_unoq: 5, upper_deck: 5, servo_power: 6, power_jim: 7 };
export function moduleOrder(plan) {
  const mods = (plan && Array.isArray(plan.modules) ? plan.modules : []).filter((m) => m && typeof m.id === "string");
  return mods.map((m, i) => [m, i]).sort((a, b) => ((PHASE[a[0].type] ?? 4) - (PHASE[b[0].type] ?? 4)) || a[1] - b[1]).map(([m]) => m);
}
// a module's parts: [{component, qty, owned, slot}] (one component, or several slots)
export function moduleParts(m) {
  if (Array.isArray(m.components) && m.components.length) {
    return m.components.filter((c) => c && c.component).map((c) => ({ component: c.component, qty: Number(c.qty) || 1, owned: !!c.owned, slot: c.slot || "" }));
  }
  return m.component ? [{ component: m.component, qty: Number(m.qty) || 1, owned: !!m.owned, slot: "" }] : [];
}

// The assembly pieces of a composed plan, each with the module it belongs to. assembly.js tags
// the pieces layoutModules places; jim's deck, the plate, the car's drive and caster and the
// upper deck come from the fixed layout, so they are matched here by what they are.
export function piecesByModule(plan, pieces) {
  const first = (types) => { const m = (plan.modules || []).find((x) => types.includes(x.type)); return m ? m.id : null; };
  const core = first(["core_unoq"]), chassis = first(["chassis_car", "chassis_base"]), drive = first(["drive_diff2", "drive_lego"]);
  const caster = first(["caster"]), upper = first(["upper_deck"]);
  return pieces.map((p) => {
    if (p.module) return p.module;
    const l = String(p.label || "");
    if (/^upper deck/.test(l)) return upper || core;
    if (/^jim\b|^jim's tray|deck post$/.test(l)) return core;
    if (/^chassis plate$|^base plate/.test(l)) return chassis;
    if (/^caster$/.test(l)) return caster || drive;
    if (/motor mount$|TT motor$|wheel$/.test(l)) return drive;
    return chassis;
  });
}

// the upper deck plate's params: from the deck the phone's packer really placed
// (layoutModules(plan).upper, the one the AR view draws), else the plan's own params.
// -> { params, changed } (changed: the packer resized or moved the board's first choice)
export function upperPlateParams(plan, layout) {
  const s = (Array.isArray(plan && plan.stl) ? plan.stl : []).find((x) => x && x.name === "upper_plate");
  const own = (s && s.params) || {};
  const u = layout && layout.upper;
  if (!u) return { params: own, changed: false };
  const post = (plan.stl || []).find((x) => x && x.name === "deck_post");
  const w = u.window || { i: 0, j: 0, nx: 0, ny: 0 };
  const params = { hole_d: own.hole_d ?? (post && post.params && post.params.hole_d) ?? 4.8, nx: u.nx, ny: u.ny,
                   win_i: w.i, win_j: w.j, win_nx: w.nx, win_ny: w.ny };
  const changed = ["nx", "ny", "win_i", "win_j", "win_nx", "win_ny"].some((k) => own[k] !== params[k]);
  return { params, changed };
}
export const DECK_RESIZED = "deck resized to fit your layout";

// -> deriveInventory's shape plus modules: [{ id, type, label, why, owned, need, rows: [item ids],
//    verify: [{id,label,what}], unplaced: [why], offRobot }]. Rows carry module (the id).
export function moduleInventory(plan, { taught = [] } = {}) {
  const detail = {};
  let pieces = [];
  try { pieces = assemble(plan, detail); } catch { pieces = []; }
  const L = detail.layout || null;
  const owner = piecesByModule(plan, pieces);
  const measure = measureList(plan);
  const byId = new Map(measure.map((m) => [m.id, m]));
  const mods = moduleOrder(plan);
  const core = mods.find((m) => m.type === "core_unoq");
  const items = [];
  const jim = { id: `buy:${slug(BOARD_NAME)}`, kind: "bought", name: BOARD_NAME, note: BOARD_ROLE, qty: 1, size: "", why: "", glyph: "board",
                params: null, file: null, defaultHave: true, taught: null, componentId: "unoq", brain: true, module: core ? core.id : null };
  items.push(jim);
  // printed parts: plan.stl, each with the module whose parts list holds it
  const seen = new Set();
  for (const s of Array.isArray(plan.stl) ? plan.stl : []) {
    if (!s || typeof s.name !== "string" || seen.has(s.name)) continue;
    seen.add(s.name);
    const holder = mods.find((m) => (m.parts || []).includes(s.name) || (s.name === "chassis_plate" && /^chassis_/.test(m.type)))
      || mods.find((m) => (m.parts || []).includes("base_plate") && s.name === "base_plate");
    let params = s.params || {}, note = "";
    if (s.name === "upper_plate") {
      const u = upperPlateParams(plan, L);
      params = u.params;
      if (u.changed) note = DECK_RESIZED;
    }
    const planned = !!s.planned;
    let size = "";
    if (!planned) { try { size = describe(s.name, params); } catch { /* unknown part: name only */ } }
    const mine = pieces.filter((p) => p.name === s.name);
    const inParts = mods.reduce((n, m) => n + (m.parts || []).filter((x) => x === s.name).length, 0);
    const said = Number(((s.why || "").match(/\(print (\d+)\)|print (\d+):/) || []).slice(1).find(Boolean));
    items.push({ id: `print:${s.name}`, kind: "printed", name: printedName(s.name), note: planned ? "planned: comes with the 3D engine" : note,
                 qty: mine.length || said || inParts || 1, size, why: s.why || "", glyph: "printed", params, file: typeof s.file === "string" ? s.file : null,
                 defaultHave: false, taught: null, componentId: null, planned, module: holder ? holder.id : null,
                 misfit: mine.some((p) => p.fit === false) ? String((mine.find((p) => p.fit === false) || {}).why || "") : null });
  }
  // bought parts, per module
  for (const m of mods) {
    if (m.type === "core_unoq") continue;
    for (const part of moduleParts(m)) {
      const id = `buy:${m.id}:${part.component}`;
      if (items.some((i) => i.id === id)) continue;
      const name = componentLabel(part.component);
      const tm = taughtMatch(name, taught);
      const mine = pieces.filter((p, k) => p.componentId === part.component && owner[k] === m.id);
      const off = mine.find((p) => p.offRobot);
      items.push({ id, kind: "bought", name, note: off ? "beside the robot" : "", qty: part.qty, size: "", why: "", glyph: glyphFor(`${name} ${CDATA(part.component)?.kind || ""}`),
                   params: null, file: null, defaultHave: part.owned || !!tm, taught: tm, componentId: part.component, module: m.id, owned: part.owned,
                   misfit: mine.some((p) => p.fit === false) ? String((mine.find((p) => p.fit === false) || {}).why || "") : null });
    }
  }
  // a module with nothing to buy or print (the phone as jim's eye) still gets its row
  for (const m of mods) {
    if (m.type === "core_unoq" || items.some((i) => i.module === m.id)) continue;
    items.push({ id: `mod:${m.id}`, kind: "bought", name: capJ(m.label || m.type), note: String(m.why || ""), qty: Number(m.qty) || 1, size: "", why: "",
                 glyph: glyphFor(m.label || ""), params: null, file: null, defaultHave: m.owned !== false, taught: null, componentId: null, module: m.id,
                 owned: m.owned !== false });
  }
  // have / need lines no module names (jumper wires, ...)
  const known = new Set(items.map((i) => i.componentId).filter(Boolean));
  for (const [list, have] of [[plan.have, true], [plan.need, false]]) {
    for (const t of Array.isArray(list) ? list : []) {
      if (typeof t !== "string") continue;
      let cid = null;
      try { cid = componentFor(t); } catch { /* unknown */ }
      const it = parseItem(splitReason(t).text);
      if (cid === "unoq" || /\b(jim|uno q)\b/i.test(t) || (cid && known.has(cid)) || items.some((i) => i.name.toLowerCase() === it.name.toLowerCase())) continue;
      const low = t.toLowerCase();
      if (items.some((i) => i.componentId && CDATA(i.componentId) && low.includes(componentLabel(i.componentId).toLowerCase()))) continue;
      const tm = taughtMatch(it.name, taught);
      items.push({ id: `buy:${slug(it.name)}`, kind: "bought", name: it.name, note: it.note, qty: it.qty, size: "", why: "", glyph: glyphFor(it.name),
                   params: null, file: null, defaultHave: have || !!tm, taught: tm, componentId: cid, module: null, owned: have });
      if (cid) known.add(cid);
    }
  }
  let firstPrinted = true;
  for (const it of items) {
    it.fit = it.misfit == null;
    if (it.fit) delete it.misfit;
    else it.suggest = "Keep it on the table beside the robot.";
    const ids = rowComponents(it, it.kind === "printed" && firstPrinted);
    if (it.kind === "printed") firstPrinted = false;
    it.verify = [...new Set(ids)].filter((id) => byId.has(id)).map((id) => byId.get(id));
  }
  const unplacedOf = (mid) => (L && Array.isArray(L.unplaced) ? L.unplaced : []).filter((u) => u.module === mid).map((u) => String(u.why || "no room on the plate"));
  const modules = mods.map((m) => {
    const rows = items.filter((i) => i.module === m.id);
    const ids = Array.isArray(m.measure) ? m.measure : [];
    return { id: m.id, type: m.type, label: m.type === "core_unoq" ? "jim's deck" : capJ(m.label || m.type), why: String(m.why || ""), rows: rows.map((r) => r.id),
             owned: rows.filter((r) => r.kind === "bought").every((r) => r.defaultHave), need: rows.filter((r) => r.kind === "bought" && !r.defaultHave).length,
             verify: [...new Set(ids)].filter((id) => byId.has(id)).map((id) => byId.get(id)), unplaced: [...new Set(unplacedOf(m.id))],
             offRobot: m.port === "off_robot", port: m.port || null };
  });
  // a row's own chip only for what its module's chip doesn't already list
  for (const it of items) {
    const m = modules.find((x) => x.id === it.module);
    if (m && !it.brain) it.verify = it.verify.filter((v) => !m.verify.some((w) => w.id === v.id));
  }
  return { key: planKey(plan), items, measure, unused: namesOf(plan, "unused"), unknown: namesOf(plan, "unknown"), modules, v2: true };
}

// -> { items, steps }: one group of steps per module in assembly order, each picture showing
// everything placed so far with that module's pieces highlighted; then the wiring and code.
export function moduleSteps(plan) {
  let items = [];
  try { items = assemble(plan); } catch { items = []; }
  const owner = piecesByModule(plan, items);
  const steps = [], shown = [];
  const push = (s) => { steps.push({ n: steps.length + 1, ...s, alt: `Step ${steps.length + 1}: ${s.text.replace(/\.$/, "")}` }); };
  const placed = new Set();
  for (const m of moduleOrder(plan)) {
    const texts = (Array.isArray(m.step_text) ? m.step_text : []).filter((t) => typeof t === "string" && t.trim());
    const mine = items.map((_, i) => i).filter((i) => owner[i] === m.id && !placed.has(i));
    mine.forEach((i) => placed.add(i));
    shown.push(...mine);
    for (const t of texts) {
      push({ kind: "build", text: t.trim(), show: items.length ? [...shown] : null, added: [...mine], module: m.id });
    }
  }
  const rest = items.map((_, i) => i).filter((i) => !placed.has(i));
  if (rest.length && steps.length) { const last = steps[steps.length - 1]; last.show.push(...rest); last.added.push(...rest); }
  const all = items.map((_, i) => i);
  if (Array.isArray(plan.wiring) && plan.wiring.length) {
    push({ kind: "wire", text: `Check the wiring: ${plan.wiring.length} connections, listed below.`, show: items.length ? all : null, added: [], wiring: plan.wiring });
  }
  if (plan.code && plan.code.text) {
    push({ kind: "code", text: "Optional: a standalone sketch (it replaces jim's own sketch).", show: null, added: [], code: plan.code });
  }
  return { items, steps };
}

// ── cards ──────────────────────────────────────────────────────────────────────
// numbers in plain words: 0.6649 -> "0.66", 149.47 -> "149", 3.0 -> "3"
export function fmt(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return String(v ?? "");
  const a = Math.abs(v), d = a >= 100 ? 0 : a >= 10 ? 1 : 2;
  return String(Number(v.toFixed(d)));
}
const UNIT = (u) => (u == null ? "" : String(u).replace(/^mm2$/, "mm²").replace(/^min$/, "min"));
const humanId = (id) => String(id || "").replace(/^arch:/, "").replace(/[._]+/g, " ").trim();

// The design card: what jim designed and why. full: components_more's data once loaded
// (loadMore), for capability words and archetype names; without it, the ids in plain words.
export function designInfo(plan, full = null) {
  const d = (plan && plan.design) || {};
  const arch = d.archetype ? (full && full.archetypes && full.archetypes[d.archetype] ? full.archetypes[d.archetype].label : humanId(d.archetype)) : null;
  const capWord = (id) => (full && full.capabilities && Object.hasOwn(full.capabilities, id) ? full.capabilities[id].label : humanId(id));
  return {
    custom: !!d.custom || !arch,
    badge: d.custom || !arch ? "Custom design" : `${cap(arch)} (a known build)`,
    explain: d.explain ? cap(String(d.explain).replace(/\.?$/, ".")) : "",
    caps: (Array.isArray(d.caps) ? d.caps : []).map(capWord),
    assumptions: (Array.isArray(d.assumptions) ? d.assumptions : []).map(String),
    realism: d.realism || null,
    repairs: (Array.isArray(plan && plan.repairs) ? plan.repairs : []).filter((r) => r && r.did)
      .map((r) => `${cap(String(r.did))}${r.why ? `: ${String(r.why)}` : ""}.`.replace(/\.\.$/, ".")),
  };
}

const JIM_RAILS = ["usb_c", "vin"];
// The power card: jim's rail first, then the others; each with its peak current against its limit.
export function powerRows(plan) {
  const p = plan && plan.power;
  if (!p || !Array.isArray(p.rails)) return { rails: [], runtime: null, notes: [] };
  const label = (mid) => { const m = (plan.modules || []).find((x) => x.id === mid); return m ? String(m.label || m.type) : mid; };
  const checks = Array.isArray(plan.checks) ? plan.checks : [];
  const rails = p.rails.filter((r) => r && r.id).map((r) => {
    const v = Array.isArray(r.v) ? `${fmt(r.v[0])}-${fmt(r.v[1])} V` : r.v != null ? `${fmt(r.v)} V` : "";
    const frac = r.i_max ? Math.max(0, Math.min(1, (r.i_peak || 0) / r.i_max)) : 0;
    const warn = checks.filter((c) => c && c.level && c.level !== "ok" && (String(c.id).endsWith(`_${r.id}`)
      || (c.numbers && Array.isArray(c.numbers.loads) && c.numbers.loads.some((l) => (r.loads || []).includes(l)) && c.code === "power")))
      .map((c) => ({ level: c.level, text: plainCheck(c) }));
    const jim = JIM_RAILS.includes(r.id);
    const runtime = r.runtime_min != null ? r.runtime_min : jim && p.runtime_min != null ? p.runtime_min : null;
    return { id: r.id, jim, source: capJ(r.source || r.id), volts: v, peak: r.i_peak || 0, limit: r.i_max || 0, frac,
             text: `${fmt(r.i_peak || 0)} A peak of ${fmt(r.i_max || 0)} A`, runtime: runtime != null ? `about ${fmt(Math.round(runtime))} min` : "",
             loads: (r.loads || []).map(label), warnings: warn, level: warn.some((w) => w.level === "fail") ? "fail" : warn.length ? "warn" : frac > 0.9 ? "warn" : "ok" };
  });
  rails.sort((a, b) => Number(b.jim) - Number(a.jim));
  return { rails, runtime: p.runtime_min != null ? `about ${fmt(Math.round(p.runtime_min))} min` : null, notes: (p.notes || []).map(String) };
}

// one check in plain words: its reason, with the numbers ("3.01 A, limit 2 A")
export function plainCheck(c) {
  let why = String(c.why || humanId(c.id)).replace(/\.$/, "");
  if (/\b(FAIL|WARN) when\b/.test(why)) why = why.split(":")[0];          // the rule's own description: its first clause
  why = capJ(why);
  const nums = typeof c.value === "number" && typeof c.limit === "number" ? ` (${fmt(c.value)} ${UNIT(c.unit)}, limit ${fmt(c.limit)} ${UNIT(c.unit)})`.replace(/ +/g, " ").replace(/ \)/g, ")")
    : typeof c.value === "number" ? ` (${fmt(c.value)} ${UNIT(c.unit)})`.replace(/ \)/, ")") : "";
  return `${why}${nums}.`;
}
// checks and repairs, the ones to look at first: fail, warn, then the passes
export function checkRows(plan) {
  const rank = { fail: 0, warn: 1, ok: 2 };
  const rows = (Array.isArray(plan && plan.checks) ? plan.checks : []).filter((c) => c && c.id).map((c) => {
    const level = c.level || (c.ok === false ? "fail" : "ok");
    return { id: c.id, level, word: level === "fail" ? "Fails" : level === "warn" ? "Check" : "Passes", text: plainCheck(c) };
  });
  return rows.sort((a, b) => (rank[a.level] ?? 2) - (rank[b.level] ?? 2));
}

// The pin table: jim's pin -> module and signal, grouped by module; PCA9685 channels and I2C
// pins say so; a 5 V signal through a divider says that too.
export function pinRows(plan) {
  const pins = plan && plan.pins && typeof plan.pins === "object" ? plan.pins : {};
  const mods = new Map((plan.modules || []).map((m) => [m.id, m]));
  const wiring = Array.isArray(plan.wiring) ? plan.wiring : [];
  const rows = Object.entries(pins).flatMap(([pin, owners]) => String(owners).split(",").map((own) => {
    const [mid, sig] = own.trim().split(".");
    const m = mods.get(mid);
    const ch = pin.match(/^pca9685:(\d+)$/);
    const where = ch ? `PCA9685 channel ${ch[1]}` : /^(SDA|SCL)$/.test(pin) ? `${pin} (I2C)` : pin;
    const kind = ch ? "channel" : /^(SDA|SCL)$/.test(pin) ? "i2c" : /^A\d$/.test(pin) ? "analog" : "digital";
    const divider = !ch && wiring.some((w) => w && String(w.to || "") === `UNO Q ${pin}` && /divider/i.test(`${w.note || ""} ${w.to || ""}`));
    return { pin, where, kind, module: mid, moduleLabel: m ? capJ(m.label || m.type) : mid, signal: sig || "", divider };
  }));
  const order = moduleOrder(plan).map((m) => m.id);
  const pinNum = (p) => { const k = p.match(/^([A-Z]+)(\d+)$/); return k ? [k[1], Number(k[2])] : [p, 0]; };
  rows.sort((a, b) => (order.indexOf(a.module) - order.indexOf(b.module)) || (a.kind === "channel") - (b.kind === "channel")
    || String(pinNum(a.pin)[0]).localeCompare(pinNum(b.pin)[0]) || pinNum(a.pin)[1] - pinNum(b.pin)[1]);
  const groups = [];
  for (const r of rows) {
    let g = groups.find((x) => x.module === r.module);
    if (!g) groups.push(g = { module: r.module, label: r.moduleLabel, rows: [] });
    g.rows.push(r);
  }
  return groups;
}

// The refusal card. The "build the closest robot" button sends a phrase jim's rules already
// turn into a build_plan step (planner.py _BUILD: "help me build <goal>"), only when the
// closest build is a robot of its own ("a pan-tilt turret that looks up at the sky"); "the
// same robot with ..." needs the student to ask again with a change, so there's no button.
export const CLOSEST_PREFIX = "help me build ";
export function closestCommand(closest) {
  let g = String(closest || "").replace(/\s*\([^)]*\)/g, "").split(/[,;]/)[0].trim().replace(/[.!?]+$/, "");
  if (!g || /^the\s+same\b/i.test(g) || !/^(a|an)\s/i.test(g)) return null;
  if (/\b(then|tell\s+me|send|show|type|write|wait)\b/i.test(g) || g.length > 80) return null;
  return CLOSEST_PREFIX + g;
}
export function refusalInfo(plan) {
  const r = (plan && plan.refusal) || {};
  const nums = r.numbers && typeof r.numbers === "object" ? Object.entries(r.numbers)
    .filter(([, v]) => typeof v === "number" || typeof v === "string").map(([k, v]) => `${humanId(k).replace(/\bmm2\b/, "mm²")} ${typeof v === "number" ? fmt(v) : v}`) : [];
  let command = closestCommand(r.closest), label = "Build the closest robot";
  // "with only my parts" was the only problem: the same request without it lists the rest under "need"
  // (decision G-D7, components.json defaults.owned_only_re)
  const re = DATA_ROOT.defaults && DATA_ROOT.defaults.owned_only_re ? new RegExp(DATA_ROOT.defaults.owned_only_re, "i") : null;
  if (!command && r.code === "missing_parts" && re && plan && typeof plan.goal === "string" && re.test(plan.goal)) {
    const g = plan.goal.replace(re, " ").replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "");
    if (g && !/[,;]/.test(g) && g.length <= 80) { command = CLOSEST_PREFIX + g; label = "Design it with parts to buy"; }
  }
  return { reason: cap(String(r.reason || "jim can't build that").replace(/\.?$/, ".")), code: String(r.code || "refused"), rule: r.rule || null,
           closest: r.closest ? String(r.closest) : "", command, label, numbers: nums,
           suggest: [...new Set((Array.isArray(r.suggest) ? r.suggest : []).map(String))] };
}
// the unclear card's three example builds, each a tap that asks jim for it
export function unclearExamples(plan) {
  return (Array.isArray(plan && plan.examples) ? plan.examples : []).filter((x) => typeof x === "string" && x.trim()).slice(0, 3)
    .map((g) => ({ goal: g, command: CLOSEST_PREFIX + g.trim() }));
}
// "Run it": /robot use (this is my robot), /robot run <behavior> per behavior, /stop
export function runInfo(plan) {
  const rt = plan && plan.runtime;
  if (!rt || !rt.bridge) return null;
  const behaviors = (Array.isArray(rt.behaviors) ? rt.behaviors : []).filter((b) => typeof b === "string" && /^[a-z_]+$/.test(b));
  return { use: "/robot use", stop: "/stop", say: (rt.say || []).map(String),
           behaviors: behaviors.map((b) => ({ id: b, label: cap(b.replace(/_/g, " ")), command: `/robot run ${b}` })) };
}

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
import { assemble, planParts } from "./assembly.js?v=6";
import { describe } from "./stl.js?v=5";
import { componentFor, unverifiedFor, DATA_ROOT } from "./parts.js?v=1";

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
                               deck_post: "Deck post" };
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

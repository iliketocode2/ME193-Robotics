// build.js: the Build tab's data, worked out on the phone from a plan jim sends
// (ME193/q/<name>/plan: goal, summary, have, need, wiring, code, stl, steps).
//  * deriveInventory: one row per thing you need: printed parts (from plan.stl, counted
//    from assembly.js) and bought parts (plan.have / plan.need, bolts named in the steps,
//    jim itself), with quantities.
//  * deriveSteps: short numbered steps, each with the pieces placed so far (assembly.js)
//    and the newly added ones, for a picture per step.
//  * PlanStore: the plans seen this session, newest = the current build; a plan with the
//    same goal replaces the old one and marks what changed ("New", "Resized").
//  * have/need ticks, kept per plan in localStorage.
// Pure module, no DOM: tests/test_phone_page.mjs runs it in node.
import { assemble } from "./assembly.js?v=3";
import { describe } from "./stl.js?v=3";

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
                               lego_servo_horn_adapter: "Servo arm (LEGO horn adapter)" };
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

// -> { key, items: [{ id, kind: "printed"|"bought", name, note, qty, size, why, glyph, params, file, defaultHave, taught }] }
export function deriveInventory(plan, { taught = [] } = {}) {
  const items = [];
  if (!plan || typeof plan !== "object") return { key: "plan", items };
  const pieces = assemble(plan);
  const seen = new Set();
  for (const s of Array.isArray(plan.stl) ? plan.stl : []) {
    if (!s || typeof s.name !== "string" || seen.has(s.name)) continue;
    seen.add(s.name);
    let size = "";
    try { size = describe(s.name, s.params); } catch { /* unknown part: name only */ }
    const placed = pieces.filter((p) => p.name === s.name).length;
    const said = Number(((s.why || "").match(/\(print (\d+)\)/) || [])[1]);
    items.push({ id: `print:${s.name}`, kind: "printed", name: PRINTED_NAMES[s.name] || cap(s.name.replace(/_/g, " ")), note: "", qty: placed || said || 1,
                 size, why: s.why || "", glyph: "printed", params: s.params || {}, file: typeof s.file === "string" ? s.file : null,
                 defaultHave: false, taught: null });
  }
  const bought = new Map();
  const addBought = (text, have) => {
    const it = parseItem(text);
    const id = `buy:${slug(it.name)}`;
    if (!it.name || bought.has(id)) return;
    const t = taughtMatch(it.name, taught);
    bought.set(id, { id, kind: "bought", name: it.name, note: it.note, qty: it.qty, size: "", why: "", glyph: glyphFor(it.name),
                     params: null, file: null, defaultHave: have || !!t, taught: t });
  };
  for (const h of Array.isArray(plan.have) ? plan.have : []) if (typeof h === "string") addBought(h, true);
  for (const n of Array.isArray(plan.need) ? plan.need : []) if (typeof n === "string") addBought(n, false);
  const bolts = boltsFrom(plan, pieces);
  if (bolts) addBought(`${bolts.qty || ""} ${bolts.name}`.trim(), false);
  if (pieces.some((p) => /^jim\b/.test(p.label))) addBought("Arduino UNO Q (jim)", true);
  items.push(...bought.values());
  return { key: planKey(plan), items };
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
  { re: /TT motor$/, text: (n) => (n > 1 ? "Bolt a TT motor to each mount with M3 bolts." : "Bolt the TT motor to its mount with M3 bolts.") },
  { re: /wheel$/, text: (n) => (n > 1 ? "Push a wheel onto each motor shaft." : "Push the wheel onto the motor shaft.") },
  { re: /^caster$/, text: () => "Fit the caster under the front of the plate." },
  { re: /battery/, text: () => "Set the battery pack at the back, between the mounts." },
  { re: /^jim\b/, text: () => "Mount jim, the UNO Q, at the front." },
  { re: /^servo mount$/, text: () => "Lay the printed servo mount flat." },
  { re: /servo$|^servo shaft$/, text: () => "Drop the servo into the mount's pocket, shaft up." },
  { re: /^servo arm$/, text: () => "Press the printed arm onto the servo's shaft." },
];
const HANDLED = /^(print|wire|connect|upload|screw|bolt|pin|put|attach|mount)\b/i;

// -> { items (assembly.js pieces), steps: [{ n, text, kind: "build"|"wire"|"code"|"tip", show: [i], added: [i], alt }] }
export function deriveSteps(plan) {
  const items = plan && typeof plan === "object" ? assemble(plan) : [];
  const steps = [];
  const shown = [];
  const push = (s) => { steps.push({ n: steps.length + 1, ...s, alt: `Step ${steps.length + 1}: ${s.text.replace(/\.$/, "")}` }); };
  if (items.length) {
    const used = new Set();
    const groups = [];
    for (const r of RULES) {
      const idx = items.map((it, i) => (!used.has(i) && r.re.test(it.label) ? i : -1)).filter((i) => i >= 0);
      if (!idx.length) continue;
      idx.forEach((i) => used.add(i));
      // count real pieces ("left/right wheel" = 2), not the shaft that comes with a servo
      const n = idx.filter((i) => !/shaft$/.test(items[i].label)).length;
      groups.push({ idx, text: r.text(n) });
    }
    items.forEach((it, i) => { if (!used.has(i)) groups.push({ idx: [i], text: `${it.printed ? "Add the printed" : "Add the"} ${it.label}.` }); });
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

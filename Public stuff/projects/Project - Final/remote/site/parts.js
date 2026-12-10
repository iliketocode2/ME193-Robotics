// Helpers over jim's component data (components.js, generated from data/components.json
// by tools/sync_components.py). Pure ES module, no DOM: tests/test_components.mjs runs it
// in node. unoq_app/python/components.py is the Python twin of kindOf / unverifiedFor
// (and of moduleDef / pinCaps / capabilityLabel: module(), pin_table(), capabilities()).
import DATA from "./components.js?v=cfb19cd18b";

// frozen all the way down: shared data, read-only for every module
(function deepFreeze(o) {
  if (o && typeof o === "object" && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
})(DATA);
export const DATA_ROOT = DATA;
export const C = DATA.components;

// one component's data; throws on an unknown id (a typo should fail loudly)
export function component(id) {
  if (!Object.hasOwn(C, id)) throw new Error(`unknown component ${id}`);
  return C[id];
}

// free-text part name -> kind, or null. Same first-match rule as build_plans.part_kind.
const KIND_RES = DATA.kinds.map(([kind, , pattern, id]) => [kind, new RegExp(pattern), id]);
export function kindOf(text) {
  const low = String(text ?? "").toLowerCase();
  for (const [kind, re] of KIND_RES) if (re.test(low)) return kind;
  return null;
}

// a kind's default component id ("motor_driver" -> "maker_drive"), or null
export function componentForKind(kind) {
  const row = KIND_RES.find(([k]) => k === kind);
  return row ? row[2] : null;
}

// free-text part name -> component id: the kind, then the first matching model in
// models[kind] ("L298N motor driver" -> l298n), else the kind's default; null if no kind
const MODEL_RES = Object.fromEntries(Object.entries(DATA.models || {})
  .map(([kind, t]) => [kind, Object.entries(t).map(([id, p]) => [id, new RegExp(p)])]));
// volts a part name states ("12V battery" -> 12, "3S LiPo" -> 11.1, "18650 cell" -> 3.7), or null
// (components.py stated_volts)
export function statedVolts(text) {
  const low = String(text ?? "").toLowerCase();
  let m = low.match(/(\d+(?:\.\d+)?)\s*v(?:olts?)?\b/);
  if (m) return Number(m[1]);
  m = low.match(/\b([1-6])\s*s\b/);
  if (m) return Math.round(37 * Number(m[1])) / 10;
  m = low.match(/(?:\b([1-6])\s*x\s*)?18650/);
  if (m) return Math.round(37 * Number(m[1] || 1)) / 10;
  return null;
}

export function componentFor(text) {
  const kind = kindOf(text);
  if (!kind) return null;
  const low = String(text).toLowerCase();
  const hit = (MODEL_RES[kind] || []).find(([, re]) => re.test(low));
  if (hit) return hit[0];
  const id = componentForKind(kind);
  // the default only when the name doesn't state a voltage outside its power.v ("9V battery")
  const rng = id && Object.hasOwn(C, id) ? C[id].power?.v : null;
  const volts = statedVolts(text);
  if (rng && volts != null && !(rng[0] <= volts && volts <= rng[1])) return null;
  return id;
}

// the component's box in its own frame, [x0, y0, z0, x1, y1, z1] (envelope plus below/above)
export function localBox(id) {
  const c = component(id);
  const [ex, ey, ez] = c.envelope;
  return [0, 0, -(c.below || 0), ex, ey, ez + (c.above || 0)];
}

// its 8 corners in world space; matrix is a column-major 4x4 (assembly.js / three.js order)
export function envelopeBox(id, matrix) {
  const b = localBox(id);
  const m = matrix || [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const pts = [];
  for (const x of [b[0], b[3]]) for (const y of [b[1], b[4]]) for (const z of [b[2], b[5]]) {
    pts.push([m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]]);
  }
  return pts;
}

// The component ids a plan uses: jim (always), the default component for each have/need
// line's kind, and every component a printed part depends on.
const FROM_PLAN_KINDS = ["servo", "dc_motor", "lego_motor", "lego_double"];
export function planComponents(plan) {
  const ids = [];
  const add = (id) => { if (id && Object.hasOwn(C, id) && !ids.includes(id)) ids.push(id); };
  for (const [id, c] of Object.entries(C)) if (c.always) add(id);
  for (const line of [...(plan?.have || []), ...(plan?.need || [])]) add(componentFor(line));
  for (const s of plan?.stl || []) {
    const p = s && Object.hasOwn(DATA.printed, s.name) ? DATA.printed[s.name] : null;
    // servos come from the part's params, motors from have/need (components.py plan_components)
    for (const id of p?.for || []) if (!FROM_PLAN_KINDS.includes(C[id]?.kind)) add(id);
    const params = s && s.params && typeof s.params === "object" ? s.params : {};
    for (const key of ["servo", "horn"]) if (typeof params[key] === "string") add(params[key]);
  }
  return ids;
}

// [{id, label, measure}] for the plan's components the student hasn't measured yet
// (drives the "Measure before printing" chip)
export function unverifiedFor(plan) {
  return planComponents(plan).filter((id) => !C[id].verified)
    .map((id) => ({ id, label: C[id].label, measure: [...(C[id].measure || [])] }));
}

// [x, y, z] of a named pin in the component frame (top of the header), or null; the first
// pin of that name (a header can have two GNDs). Uses the connector's pin_xy (the UNO R3
// shield grid, with its uneven gaps) when present, else spaces `pitch` evenly in the box.
// The pin positions on the UNO Q headers are [Verify] against the board's silkscreen.
export function pinPosition(id, pinName) {
  const c = component(id);
  for (const con of Object.values(c.connectors || {})) {
    const i = (con.pins || []).indexOf(pinName);
    if (i < 0) continue;
    const [x0, y0, , x1, y1, z1] = con.box;
    if (con.pin_xy) return [con.pin_xy[i][0], con.pin_xy[i][1], z1];
    const alongX = x1 - x0 >= y1 - y0;
    const len = alongX ? x1 - x0 : y1 - y0;
    const start = (alongX ? x0 : y0) + (len - con.pins.length * con.pitch) / 2 + con.pitch * (i + 0.5);
    return alongX ? [start, (y0 + y1) / 2, z1] : [(x0 + x1) / 2, start, z1];
  }
  return null;
}

// ── schema 2: the module library (writeup/PLAN_general.md stage G0) ──────────
// components.js holds what the page needs at startup. The module library, the regexes, step text and
// the citations live in components_more.js, loaded once on demand: `const FULL = await loadMore()` gives
// the whole data (the same object as data/components.json). The four helpers below need it loaded first.
let FULL = null, MORE_PROMISE = null, EXTRA_RES = [];
export function loadMore() {
  MORE_PROMISE ||= import("./components_more.js?v=cfb19cd18b").then(({ default: more }) => {
    const full = { ...DATA, ...more.sections, defaults: { ...DATA.defaults, ...more.defaults },
      components: Object.fromEntries(Object.entries(DATA.components).map(([id, c]) => [id, { ...c, ...(more.components[id] || {}) }])) };
    (function deepFreeze(o) {
      if (o && typeof o === "object" && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
    })(full);
    EXTRA_RES = (full.kinds_extra || []).map(([kind, , pattern]) => [kind, new RegExp(pattern)]);
    FULL = full;
    return full;
  });
  return MORE_PROMISE;
}
function full() {
  if (!FULL) throw new Error("components_more.js isn't loaded: await loadMore() first");
  return FULL;
}

// a module's definition (slots, ports, mount parts, steps); throws on an unknown id
export function moduleDef(id) {
  const mods = full().modules || {};
  if (!Object.hasOwn(mods, id)) throw new Error(`unknown module ${id}`);
  return mods[id];
}

// what a UNO Q header pin can do ("D5" -> ["gpio", "pwm", "can", "soft_servo"]), or [] for an unknown pin.
// From the datasheet pin maps (components.unoq.pins); A0, A1 and D3 aren't 5 V tolerant.
export function pinCaps(pin) {
  const pins = full().components.unoq.pins || {};
  return Object.hasOwn(pins, pin) ? pins[pin].caps : [];
}

// a capability id's words for chips ("sense.line" -> "follows a line"); the id itself when unknown
export function capabilityLabel(id) {
  const caps = full().capabilities || {};
  return Object.hasOwn(caps, id) ? caps[id].label : String(id);
}

// the composer's kind for a part name: kinds_extra (the G0 parts: PCA9685, pump, MOSFET, ...) first, then
// kinds (components.py match_part). kindOf stays the v1 rule the template plans use.
export function partKindOf(text) {
  full();
  const low = String(text ?? "").toLowerCase();
  for (const [kind, re] of EXTRA_RES) if (re.test(low)) return kind;
  return kindOf(text);
}

// fakedom.mjs: a fake DOM just big enough for buildtab.js, with a serializer, shared by
// tests/test_phone_page.mjs, tests/test_build_v2_props.mjs and the one-off capture of tests/fixtures/buildtab_v1_render.json
// (the Build tab's rendering of every v1 / template plan before G5, so the test can show
// those plans still render byte for byte the same). Not a runner.
import { createHash } from "node:crypto";

export class El {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase(); this.doc = doc; this.children = []; this.parentElement = null;
    this.attrs = {}; this.style = {}; this.dataset = {}; this.hidden = false; this.disabled = false; this.textContent = "";
    this.listeners = {}; this.isConnected = true; this.cls = new Set();
    const cls = this.cls;
    this.classList = { add: (...c) => c.forEach((x) => cls.add(x)), remove: (...c) => c.forEach((x) => cls.delete(x)),
      contains: (c) => cls.has(c), toggle: (c, on) => { if (on ?? !cls.has(c)) cls.add(c); else cls.delete(c); }, get size() { return cls.size; } };
  }
  set className(v) { String(v).split(/\s+/).filter(Boolean).forEach((c) => this.cls.add(c)); }
  get className() { return [...this.cls].join(" "); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(c) { c.remove?.(); c.parentElement = this; this.children.push(c); c.isConnected = true; return c; }
  insertBefore(c, ref) { c.remove?.(); c.parentElement = this; const i = this.children.indexOf(ref); this.children.splice(i < 0 ? this.children.length : i, 0, c); return c; }
  remove() { if (this.parentElement) { const k = this.parentElement.children; k.splice(k.indexOf(this), 1); } this.parentElement = null; this.isConnected = false; }
  replaceChildren(...k) { for (const c of [...this.children]) c.remove(); k.forEach((c) => this.appendChild(c)); }
  replaceWith(n) { const p = this.parentElement; if (!p) return; const i = p.children.indexOf(this); p.children[i] = n; n.parentElement = p; this.parentElement = null; }
  contains(x) { for (let e = x; e; e = e.parentElement) if (e === this) return true; return false; }
  all() { return this.children.flatMap((c) => [c, ...(c.all ? c.all() : [])]); }
  querySelectorAll() { return this.all().filter((e) => e.tagName === "BUTTON" || e.tagName === "A" || e.tagName === "INPUT"); }
  focus() { this.doc.activeElement = this; }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] || []).filter((x) => x !== f); }
  getBoundingClientRect() { return { left: 0, top: 0, width: 390, height: 844 }; }
  closest() { return null; }
}

export function fakeDoc() {
  const doc = { listeners: {}, activeElement: null };
  doc.createElement = (t) => new El(t, doc);
  doc.createElementNS = (_ns, t) => new El(t, doc);
  doc.createTextNode = (t) => ({ textContent: t, remove() {} });
  doc.body = new El("body", doc);
  doc.addEventListener = (t, f) => { (doc.listeners[t] ||= []).push(f); };
  doc.removeEventListener = (t, f) => { doc.listeners[t] = (doc.listeners[t] || []).filter((x) => x !== f); };
  return doc;
}

// the Build tab on a fake DOM: tab, root, sent commands, helpers
export function harness(BT, { canAR = true, send } = {}) {
  const doc = fakeDoc();
  const root = new El("div", doc); doc.body.appendChild(root);
  const mem = new Map(), storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const calls = { observe: 0, previews: [], ar: [], sent: [] };
  const thumbs = { observe(img, job, done) { calls.observe++; (calls.jobs ||= []).push({ img, job, done }); }, forget() {}, prune(keep) { calls.kept = keep; } };
  const tab = new BT.BuildTab({ root, doc, storage, thumbs, canShowAR: () => canAR,
    openPreview: (o) => { calls.previews.push(o); return Promise.resolve(); }, openAR: (p) => calls.ar.push(p), taught: () => [],
    send: send || ((t) => { calls.sent.push(t); }) });
  const find = (pred, from = root) => from.all().filter((e) => e.classList && pred(e));
  const byCls = (c, from) => find((e) => e.classList.contains(c), from);
  const text = (from = root) => from.all().map((e) => e.textContent || "").filter(Boolean).join(" | ");
  return { doc, root, tab, calls, mem, byCls, find, text };
}

// the rendered tree as text: tag, classes, attributes, text, disabled/hidden (handlers left out)
export function serialize(el, depth = 0) {
  if (!el || !el.tagName) return `${"  ".repeat(depth)}#text ${JSON.stringify(el && el.textContent)}\n`;
  const attrs = Object.keys(el.attrs).sort().map((k) => `${k}=${JSON.stringify(el.attrs[k])}`).join(" ");
  const extra = ["src", "alt", "width", "height", "value", "type", "id", "selected", "href", "download"]
    .filter((k) => Object.hasOwn(el, k) && el[k] !== undefined && el[k] !== "").map((k) => `.${k}=${JSON.stringify(el[k])}`).join(" ");
  let s = `${"  ".repeat(depth)}<${el.tagName.toLowerCase()} class="${[...el.cls].sort().join(" ")}" ${attrs} ${extra}${el.hidden ? " hidden" : ""}${el.disabled ? " disabled" : ""}${el.style && el.style.width ? ` w=${el.style.width}` : ""}> ${JSON.stringify(el.textContent || "")}\n`;
  for (const c of el.children) s += serialize(c, depth + 1);
  return s;
}
export const hash = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

// every v1 plan and every template-route plan the fixtures hold: [id, plan]
export function v1Plans(golden, composed, demo) {
  const out = [];
  for (const [k, p] of Object.entries(golden.full)) out.push([`golden:${k}`, p]);
  for (const c of composed.cases) if (c.plan.route === "template") out.push([`composed:${c.id}`, c.plan]);
  for (const k of ["car", "arm"]) out.push([`demo:${k}`, demo(k)]);
  return out;
}

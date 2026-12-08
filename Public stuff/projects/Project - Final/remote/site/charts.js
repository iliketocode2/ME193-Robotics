// charts.js: the Stats tab's small charts, hand-made SVG (no chart library).
// Each chart is a <figure>: a title, a one-line summary (also the SVG's aria-label), the
// SVG, a legend when there are two or more series, and a "Show as table" button with the
// same numbers as a table. Marks follow one spec: columns at most 24 px wide with a 4 px
// rounded data end and a square base, 2 px gaps between stacked parts, 2 px lines, end dots
// with a surface ring, hairline gridlines, one y-axis. Colors come from CSS classes
// (m-prompt, m-gen, m-cached, m-instant, m-total, m-count) so light and dark are set in
// one place (index.html). Text uses text colors, never the series color.
// Every label is set with textContent (commands are user text). The document is passed
// in, so tests can build charts with a fake DOM.

const NS = "http://www.w3.org/2000/svg";

export function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v)), f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}
// a column whose top corners are rounded (r <= 4), square at the base
export function topRounded(x, y, w, h) {
  const r = Math.max(0, Math.min(4, w / 2, h));
  return `M${f1(x)} ${f1(y + h)}V${f1(y + r)}Q${f1(x)} ${f1(y)} ${f1(x + r)} ${f1(y)}H${f1(x + w - r)}Q${f1(x + w)} ${f1(y)} ${f1(x + w)} ${f1(y + r)}V${f1(y + h)}Z`;
}
const f1 = (v) => Math.round(v * 10) / 10;

export class Charts {
  constructor(doc = globalThis.document) { this.doc = doc; }
  h(tag, cls, text, parent) {
    const e = this.doc.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  s(tag, attrs = {}, parent) {
    const e = this.doc.createElementNS ? this.doc.createElementNS(NS, tag) : this.doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, String(v));
    if (parent) parent.appendChild(e);
    return e;
  }
  tip(parent, text) { const t = this.s("title", {}, parent); t.textContent = text; return t; }

  // the frame every chart shares
  figure({ title, summary, svg, legend = [], table }) {
    const fig = this.h("figure", "chart");
    this.h("figcaption", "charttitle", title, fig);
    this.h("p", "chartsum", summary, fig);
    if (svg) {
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", `${title}. ${summary}`);
      fig.appendChild(svg);
    }
    if (legend.length >= 2) {
      const ul = this.h("ul", "legend", null, fig);
      for (const l of legend) {
        const li = this.h("li", null, null, ul);
        this.h("span", `key ${l.shape === "line" ? "keyline" : "keybox"} ${l.cls}`, null, li).setAttribute("aria-hidden", "true");
        li.appendChild(this.doc.createTextNode(l.label));
      }
    }
    if (table) {
      const b = this.h("button", "tablebtn", "Show as table", fig);
      b.type = "button";
      b.setAttribute("aria-expanded", "false");
      const t = this.h("table", "charttable", null, fig);
      t.hidden = true;
      this.h("caption", null, title, t);
      const tr = this.h("tr", null, null, this.h("thead", null, null, t));
      for (const c of table.head) this.h("th", null, c, tr).setAttribute("scope", "col");
      const tb = this.h("tbody", null, null, t);
      for (const r of table.rows) { const row = this.h("tr", null, null, tb); r.forEach((c, i) => this.h(i ? "td" : "th", null, String(c), row)); }
      b.onclick = () => { t.hidden = !t.hidden; b.setAttribute("aria-expanded", String(!t.hidden)); b.textContent = t.hidden ? "Show as table" : "Hide table"; };
    }
    return fig;
  }

  axes(svg, { w, h, top, left, bottom, max, fmt }) {
    const g = this.s("g", { class: "axes", "aria-hidden": "true" }, svg);
    for (const k of [0, 0.5, 1]) {
      const y = top + (h - top - bottom) * (1 - k);
      this.s("line", { x1: left, x2: w, y1: f1(y), y2: f1(y), class: k ? "grid" : "baseline" }, g);
      const t = this.s("text", { x: left - 6, y: f1(y + 4), class: "tick", "text-anchor": "end" }, g);
      t.textContent = fmt(max * k);
    }
  }

  // stacked columns, oldest -> newest: parts = [{cls, v}] bottom-up per column
  columns({ title, summary, cols, legend, table, fmt, w = 340, h = 170 }) {
    const top = 18, bottom = 6, left = 44;
    const svg = this.s("svg", { viewBox: `0 0 ${w} ${h}`, class: "chartsvg" });
    const total = (c) => c.parts.reduce((s, p) => s + Math.max(0, p.v || 0), 0);
    const max = niceMax(Math.max(0, ...cols.map(total)));
    this.axes(svg, { w, h, top, left, bottom, max, fmt });
    const plotH = h - top - bottom, band = (w - left - 4) / Math.max(1, cols.length);
    const bw = Math.max(2, Math.min(24, band - 3));
    let maxI = -1, maxV = -1;
    cols.forEach((c, i) => {
      const x = left + 4 + i * band + (band - bw) / 2;
      let base = h - bottom;
      const g = this.s("g", { class: "col" }, svg);
      const visible = c.parts.filter((p) => p.v > 0 || p.min);
      visible.forEach((p, k) => {
        let ph = (Math.max(0, p.v) / max) * plotH;
        if (p.min) ph = Math.max(ph, p.min);
        if (k > 0) base -= 2;                                        // the 2 px surface gap
        const last = k === visible.length - 1;
        const y = base - ph;
        this.s("path", { d: last ? topRounded(x, y, bw, ph) : `M${f1(x)} ${f1(base)}V${f1(y)}H${f1(x + bw)}V${f1(base)}Z`, class: `mark ${p.cls}` }, g);
        base = y;
      });
      const hit = this.s("rect", { x: f1(left + 4 + i * band), y: top, width: f1(band), height: plotH, class: "hit" }, g);   // bigger than the mark
      this.tip(hit, c.tip);
      const v = total(c);
      if (v > maxV) { maxV = v; maxI = i; }
    });
    if (maxI >= 0 && maxV > 0) {                                     // label only the tallest
      const x = left + 4 + maxI * band + band / 2;
      const y = h - bottom - (maxV / max) * plotH - 5;
      const t = this.s("text", { x: f1(Math.min(w - 14, Math.max(left + 14, x))), y: f1(Math.max(11, y)), class: "vlabel", "text-anchor": "middle" }, svg);
      t.textContent = fmt(maxV);
    }
    return this.figure({ title, summary, svg, legend, table });
  }

  // one value per category, horizontal bars, one color, value at the tip
  barList({ title, summary, rows, table, w = 340 }) {
    const rowH = 30, labelW = 112, h = rows.length * rowH + 4;
    const svg = this.s("svg", { viewBox: `0 0 ${w} ${h}`, class: "chartsvg list" });
    const max = Math.max(1, ...rows.map((r) => r.n));
    const span = w - labelW - 70;
    rows.forEach((r, i) => {
      const y = 4 + i * rowH;
      const g = this.s("g", { class: "row" }, svg);
      const name = this.s("text", { x: 0, y: y + 16, class: "rowlabel" }, g);
      name.textContent = r.label;
      const bw = r.n ? Math.max(4, (r.n / max) * span) : 0;
      if (bw) this.s("path", { d: rightRounded(labelW, y + 5, bw, 14), class: "mark m-count" }, g);
      const v = this.s("text", { x: labelW + bw + 6, y: y + 16, class: "vlabel" }, g);
      v.textContent = r.pct == null ? `${r.n}${r.suffix || ""}` : `${r.n} · ${r.pct}%`;
      this.tip(this.s("rect", { x: 0, y, width: w, height: rowH, class: "hit" }, g), `${r.label}: ${r.n}${r.suffix || ""}${r.pct == null ? "" : ` (${r.pct}%)`}`);
    });
    this.s("line", { x1: labelW, x2: labelW, y1: 0, y2: h, class: "baseline", "aria-hidden": "true" }, svg);
    return this.figure({ title, summary, svg, table });
  }

  // one series over time: 2 px line, a light wash under it, the last point dotted + labeled
  line({ title, summary, points, fmt, table, cls = "m-gen", w = 340, h = 150 }) {
    const top = 18, bottom = 6, left = 44, right = 40;
    const svg = this.s("svg", { viewBox: `0 0 ${w} ${h}`, class: "chartsvg" });
    const max = niceMax(Math.max(0, ...points));
    this.axes(svg, { w: w - right + 30, h, top, left, bottom, max, fmt });
    const plotW = w - left - right, plotH = h - top - bottom;
    const xy = points.map((v, i) => [left + (points.length > 1 ? (i / (points.length - 1)) * plotW : plotW / 2), h - bottom - (v / max) * plotH]);
    if (xy.length) {
      const d = xy.map(([x, y], i) => `${i ? "L" : "M"}${f1(x)} ${f1(y)}`).join("");
      this.s("path", { d: `${d}L${f1(xy[xy.length - 1][0])} ${h - bottom}L${f1(xy[0][0])} ${h - bottom}Z`, class: `wash ${cls}` }, svg);
      this.s("path", { d, class: `stroke ${cls}` }, svg);
      const [lx, ly] = xy[xy.length - 1];
      this.s("circle", { cx: f1(lx), cy: f1(ly), r: 4, class: `dot ${cls}` }, svg);
      const t = this.s("text", { x: f1(lx + 8), y: f1(ly + 4), class: "vlabel" }, svg);
      t.textContent = fmt(points[points.length - 1]);
      xy.forEach(([x, y], i) => this.tip(this.s("circle", { cx: f1(x), cy: f1(y), r: 12, class: "hit" }, svg), `${fmt(points[i])}`));
    }
    return this.figure({ title, summary, svg, table });
  }
}

function rightRounded(x, y, w, h) {
  const r = Math.max(0, Math.min(4, h / 2, w));
  return `M${f1(x)} ${f1(y)}H${f1(x + w - r)}Q${f1(x + w)} ${f1(y)} ${f1(x + w)} ${f1(y + r)}V${f1(y + h - r)}Q${f1(x + w)} ${f1(y + h)} ${f1(x + w - r)} ${f1(y + h)}H${f1(x)}Z`;
}

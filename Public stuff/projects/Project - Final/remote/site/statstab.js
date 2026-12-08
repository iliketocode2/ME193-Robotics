// statstab.js: the Stats tab. Top to bottom: jim's model card, five key numbers, "How
// jim decided", latency, tokens, generation speed, recent activity (tap a row for what the
// model actually wrote), the benchmark, and Clear. Data comes from stats.js (a StatsStore);
// charts from charts.js. Only basic DOM calls, and the document is passed in, so tests can
// drive it with a fake DOM.
import { aggregate, fmtMs, fmtNum, KIND_LABELS, INSTANT } from "./stats.js?v=1";
import { Charts } from "./charts.js?v=1";

const STATE = { ready: ["good", "Ready"], warming: ["warning", "Warming up"], down: ["critical", "Down"] };

export class StatsTab {
  constructor({ root, doc = globalThis.document, store, loadBench = async () => null, log = () => {} }) {
    Object.assign(this, { root, doc, store, loadBench, log });
    this.charts = new Charts(doc);
    this.bench = null; this.benchAsked = false; this.clearArmed = null;
  }
  el(tag, cls, text, parent) {
    const e = this.doc.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  btn(text, cls, parent, onclick) { const b = this.el("button", cls, text, parent); b.type = "button"; b.onclick = onclick; return b; }

  render() {
    const root = this.root, st = this.store;
    root.replaceChildren();
    if (!this.benchAsked) {
      this.benchAsked = true;
      Promise.resolve(this.loadBench()).then((b) => { if (b) { this.bench = b; this.render(); } }).catch((e) => this.log(`bench: ${e && e.message}`));
    }
    if (st.sample) {
      const s = this.el("p", "samplebadge", "Sample data", root);
      s.setAttribute("aria-label", "Sample data: made-up numbers for the demo, not from jim");
    }
    this.modelCard(root, st.model);
    const a = aggregate(st.entries);
    this.tiles(root, a);
    if (!a.count) {
      this.el("p", "card empty", "No commands yet. Talk to Jim and the numbers show up here.", root);
    } else {
      this.chartsFor(root, a);
      this.activity(root, st.entries);
    }
    this.benchCard(root, st.model);
    if (st.entries.length && !st.sample) {
      const b = this.btn("Clear saved activity", "clearstats", root, () => {
        if (this.clearArmed) { clearTimeout(this.clearArmed); this.clearArmed = null; st.clear(); this.render(); return; }
        b.textContent = "Tap again to clear";
        this.clearArmed = setTimeout(() => { this.clearArmed = null; b.textContent = "Clear saved activity"; }, 4000);
      });
    }
  }

  modelCard(root, m) {
    const card = this.el("section", "card modelcard", null, root);
    card.setAttribute("aria-label", "Jim's language model");
    const top = this.el("div", "mtop", null, card);
    this.el("h3", null, (m && m.model) || "Jim's language model", top);
    if (m && m.state) {
      const [tone, word] = STATE[m.state];
      const pill = this.el("span", `statepill ${tone}`, null, top);
      this.el("span", "sdot", null, pill).setAttribute("aria-hidden", "true");
      pill.appendChild(this.doc.createTextNode(m.state === "ready" && m.warmupS != null ? `${word} · warmed up in ${fmtNum(m.warmupS)} s` : word));
    }
    if (!m) { this.el("p", "fine", "Waiting for Jim's model info (it's sent when Jim starts).", card); return; }
    const dl = this.el("dl", "mgrid", null, card);
    const row = (k, v) => { if (v == null || v === "") return; const d = this.el("div", null, null, dl); this.el("dt", null, k, d); this.el("dd", null, String(v), d); };
    row("Parameters", m.paramsB != null ? `${fmtNum(m.paramsB, 1)}B` : null);
    row("Quantization", m.quant);
    row("Context", m.ctx != null ? `${fmtNum(m.ctx)} tokens` : null);
    row("Threads", m.threads);
    row("Prompt", m.promptVersion ? `${m.promptVersion}${m.systemPromptTokens ? ` · ${fmtNum(m.systemPromptTokens)} tokens` : ""}` : null);
    row("RAM used", m.ramUsedMb != null ? `${fmtNum(m.ramUsedMb)} MB` : null);
    row("Model file", m.fileMb != null ? `${fmtNum(m.fileMb)} MB` : null);
    row("Plan cache", m.planCacheEntries != null ? `${fmtNum(m.planCacheEntries)} saved plans` : null);
  }

  tiles(root, a) {
    const g = this.el("div", "tiles", null, root);
    const tile = (label, value, sub) => {
      const t = this.el("div", "tile", null, g);
      this.el("div", "tlabel", label, t);
      this.el("div", "tvalue", value, t);
      if (sub) this.el("div", "tsub", sub, t);
    };
    tile("Commands", fmtNum(a.count), "this session and saved");
    tile("Answered instantly", a.instantPct == null ? "–" : `${a.instantPct}%`, a.llmPct == null ? "" : `by the language model: ${a.llmPct}%`);
    tile("Median LLM time", fmtMs(a.medianLlmMs), "prompt + writing");
    tile("Writing speed", a.meanGenTokS == null ? "–" : `${fmtNum(a.meanGenTokS, 1)} tok/s`, "mean, generated tokens");
    tile("Refusals", fmtNum(a.refusals), "commands Jim said no to");
  }

  chartsFor(root, a) {
    const C = this.charts;
    const mix = a.mix.filter((r) => r.n > 0);
    const top = [...mix].sort((p, q) => q.n - p.n)[0];
    root.appendChild(C.barList({
      title: "How Jim decided",
      summary: top ? `${top.label} handled the most commands: ${top.n} of ${a.count}. ${a.instantPct}% were answered instantly, without the language model.` : "",
      rows: mix.map((r) => ({ label: r.label, n: r.n, pct: r.pct })),
      table: { head: ["How", "Commands", "Share"], rows: a.mix.map((r) => [r.label, r.n, `${r.pct ?? 0}%`]) },
    }));
    const lat = a.latency;
    const llmCols = lat.filter((c) => !c.instant);
    const slow = [...lat].sort((p, q) => q.ms - p.ms)[0];
    const hasSplit = lat.some((c) => c.promptMs != null);
    root.appendChild(C.columns({
      title: "Time to plan each command",
      summary: `Last ${lat.length} commands, oldest first. ${lat.length - llmCols.length} were instant; the slowest took ${fmtMs(slow && slow.ms)} (${slow ? `"${slow.command}"` : ""}).`,
      fmt: (v) => (v ? fmtMs(v) : "0"),
      cols: lat.map((c) => ({
        tip: `${c.command}: ${fmtMs(c.ms)}${c.promptMs != null ? ` (reading the prompt ${fmtMs(c.promptMs)}, writing ${fmtMs(c.genMs)})` : c.instant ? " (instant)" : ""}`,
        parts: c.instant ? [{ cls: "m-instant", v: c.ms, min: 3 }]
          : c.promptMs != null ? [{ cls: "m-prompt", v: c.promptMs }, { cls: "m-gen", v: c.genMs }] : [{ cls: "m-total", v: c.ms }],
      })),
      legend: [
        ...(hasSplit ? [{ cls: "m-prompt", label: "Reading the prompt" }, { cls: "m-gen", label: "Writing the answer" }] : []),
        ...(lat.some((c) => !c.instant && c.promptMs == null) ? [{ cls: "m-total", label: "Language model (no breakdown)" }] : []),
        ...(lat.some((c) => c.instant) ? [{ cls: "m-instant", label: "Instant (no language model)" }] : []),
      ],
      table: { head: ["Command", "How", "Prompt", "Writing", "Total"],
               rows: lat.map((c) => [c.command, KIND_LABELS[c.kind] || c.kind, fmtMs(c.promptMs), fmtMs(c.genMs), fmtMs(c.ms)]) },
    }));
    if (a.tokens.length) {
      const t = a.tokens, mp = Math.round(t.reduce((s, x) => s + x.prompt, 0) / t.length), mc = Math.round(t.reduce((s, x) => s + x.cached, 0) / t.length);
      root.appendChild(C.columns({
        title: "Prompt tokens per language model call",
        summary: `About ${fmtNum(mp)} tokens per prompt; ${fmtNum(mc)} of them come from the cache, so only the rest is read again.`,
        fmt: (v) => fmtNum(v),
        cols: t.map((x) => ({ tip: `${x.command}: ${fmtNum(x.prompt)} prompt tokens, ${fmtNum(x.cached)} cached`,
                              parts: [{ cls: "m-cached", v: x.cached }, { cls: "m-prompt", v: x.prompt - x.cached }] })),
        legend: [{ cls: "m-cached", label: "From the cache" }, { cls: "m-prompt", label: "Read this time" }],
        table: { head: ["Command", "Prompt", "Cached", "Read"], rows: t.map((x) => [x.command, x.prompt, x.cached, x.prompt - x.cached]) },
      }));
      const mg = Math.round(t.reduce((s, x) => s + x.gen, 0) / t.length);
      root.appendChild(C.columns({
        title: "Tokens the model wrote per call",
        summary: `${fmtNum(mg)} tokens on average: a short JSON plan.`,
        fmt: (v) => fmtNum(v),
        cols: t.map((x) => ({ tip: `${x.command}: ${fmtNum(x.gen)} tokens written`, parts: [{ cls: "m-gen", v: x.gen }] })),
        table: { head: ["Command", "Written tokens"], rows: t.map((x) => [x.command, x.gen]) },
      }));
    }
    if (a.speed.length) {
      const pts = a.speed.map((s) => s.tokS);
      root.appendChild(C.line({
        title: "Writing speed over time",
        summary: `${fmtNum(Math.min(...pts), 1)} to ${fmtNum(Math.max(...pts), 1)} tokens a second; the latest call wrote ${fmtNum(pts[pts.length - 1], 1)}.`,
        points: pts, fmt: (v) => fmtNum(v, 1),
        table: { head: ["Command", "Tokens a second"], rows: a.speed.map((s) => [s.command, fmtNum(s.tokS, 1)]) },
      }));
    }
  }

  activity(root, entries) {
    this.el("h3", "sechead", "Recent activity", root);
    const ul = this.el("ul", "alist", null, root);
    for (const e of [...entries].reverse().slice(0, 30)) {
      const li = this.el("li", null, null, ul);
      const b = this.btn("", "arow", li, () => this.openSheet(e));
      b.setAttribute("aria-label", `${e.command}. ${KIND_LABELS[e.kind] || e.kind}${e.refused ? ", refused" : ""}, ${fmtMs(e.totalMs)}. Show details.`);
      const l = this.el("span", "aleft", null, b);
      this.el("span", "acmd", e.command, l);
      const meta = this.el("span", "ameta", null, l);
      this.el("span", `chip k-${e.kind}`, KIND_LABELS[e.kind] || e.kind, meta);
      if (e.refused && e.kind !== "refused") this.el("span", "chip k-refused", "Refused", meta);
      const when = e.tsKnown ? clock(e.ts) : "";
      const sk = e.skills.length ? e.skills.slice(0, 3).join(", ") + (e.skills.length > 3 ? "…" : "") : "";
      if (when || sk) meta.appendChild(this.doc.createTextNode([when, sk].filter(Boolean).join(" · ")));
      this.el("span", "atime", fmtMs(e.totalMs), b);
    }
  }

  // the "see what the model actually wrote" sheet
  openSheet(e) {
    const dlg = this.el("dialog", "sheet statsheet glass", null, this.doc.body);
    dlg.setAttribute("aria-label", `Details: ${e.command}`);
    const close = () => { if (typeof dlg.close === "function" && dlg.open) dlg.close(); dlg.remove(); };
    dlg.addEventListener?.("close", () => dlg.remove());
    dlg.addEventListener?.("click", (ev) => { if (ev.target === dlg) close(); });
    const top = this.el("div", "sheettop", null, dlg);
    this.el("h3", null, e.command, top);
    this.btn("Done", "", top, close);
    const meta = this.el("p", "ameta", null, dlg);
    this.el("span", `chip k-${e.kind}`, KIND_LABELS[e.kind] || e.kind, meta);
    meta.appendChild(this.doc.createTextNode([e.tsKnown ? clock(e.ts) : "", e.planner, e.ok ? "ran OK" : "didn't finish"].filter(Boolean).join(" · ")));
    const L = e.llm;
    const sec = (title) => { const s = this.el("section", "ssec", null, dlg); this.el("h4", null, title, s); return s; };
    const kv = (parent, rows) => {
      const dl = this.el("dl", "mgrid", null, parent);
      for (const [k, v] of rows) { if (v == null || v === "–") continue; const d = this.el("div", null, null, dl); this.el("dt", null, k, d); this.el("dd", null, String(v), d); }
      return dl;
    };
    kv(sec("Timing"), [["Planning", fmtMs(e.planMs)], ["Reading the prompt", L ? fmtMs(L.promptMs) : null],
                       ["Writing the answer", L ? fmtMs(L.genMs) : null], ["Total, with running it", fmtMs(e.totalMs)]]);
    if (L) {
      kv(sec("Tokens"), [["Prompt", fmtNum(L.promptTokens)], ["From the cache", fmtNum(L.cachedTokens)], ["Written", fmtNum(L.genTokens)],
                         ["Writing speed", L.genTokS == null ? null : `${fmtNum(L.genTokS, 1)} tok/s`],
                         ["Reading speed", L.promptTokS == null ? null : `${fmtNum(L.promptTokS, 1)} tok/s`]]);
      kv(sec("Settings"), [["Model", L.model || null], ["Prompt", [L.promptVersion, L.promptHash].filter(Boolean).join(" · ") || null],
                           ["Temperature", L.temperature], ["Max tokens", L.maxTokens], ["Grammar", L.grammar == null ? null : String(L.grammar)]]);
    }
    const w = sec("What the model wrote");
    if (L && L.raw) this.el("pre", "raw", L.raw, w);
    else this.el("p", "fine", INSTANT.has(e.kind) ? "Nothing: this command was answered without the language model." : "Jim didn't send the model's raw output for this command.", w);
    if (L && L.postprocess.length) {
      const ul = this.el("ul", null, null, sec("Checks that changed it"));
      for (const p of L.postprocess) this.el("li", null, p, ul);
    }
    this.el("pre", "raw", JSON.stringify(e.plan, null, 2), sec("The plan Jim ran"));
    if (e.results.length) {
      const ul = this.el("ul", null, null, sec("Results"));
      for (const r of e.results) this.el("li", null, typeof r === "string" ? r : JSON.stringify(r), ul);
    }
    if (typeof dlg.showModal === "function") dlg.showModal(); else dlg.setAttribute("open", "");
    return dlg;
  }

  benchCard(root, m) {
    const b = this.bench;
    const v5 = { llmAlone: m && m.bench.llmAlone != null ? m.bench.llmAlone : b && b.v5 && b.v5.llm_alone_pct,
                 checks: m && m.bench.checks != null ? m.bench.checks : b && b.v5 && b.v5.checks_pct,
                 wholeApp: m && m.bench.wholeApp != null ? m.bench.wholeApp : b && b.v5 && b.v5.whole_app_pct };
    if (v5.llmAlone == null && !(b && b.run1)) return;
    this.el("h3", "sechead", "Benchmark", root);
    const C = this.charts;
    if (v5.llmAlone != null) {
      const rows = [["Language model alone", v5.llmAlone], ["With the checks after it", v5.checks], ["Whole app", v5.wholeApp]].filter((r) => r[1] != null);
      root.appendChild(C.barList({
        title: "Correct plans on the 69 test commands (prompt v5)",
        summary: `The language model alone got ${v5.llmAlone}% right; with the checks after it ${v5.checks}%; the whole app, rules and intents included, ${v5.wholeApp}%.`,
        rows: rows.map(([label, n]) => ({ label, n, pct: null, suffix: "%" })),
        table: { head: ["Setup", "Correct"], rows: rows.map(([l, n]) => [l, `${n}%`]) },
      }));
    }
    if (b && b.run1 && Array.isArray(b.run1.models)) {
      const ms = b.run1.models;
      root.appendChild(C.barList({
        title: "Five models compared (run 1)",
        summary: `Qwen3-1.7B was the most correct (${(ms.find((x) => x.chosen) || {}).correct_pct}%) and is the one Jim runs. Prompt v1, 40 commands.`,
        rows: ms.map((x) => ({ label: x.model, n: x.correct_pct, pct: null, suffix: "%" })),
        table: { head: ["Model", "Correct", "In-domain", "Refused off-topic", "Peak RAM", "Median time"],
                 rows: ms.map((x) => [x.model, `${x.correct_pct}%`, `${x.in_domain_pct}%`, `${x.refused_pct}%`, `${fmtNum(x.peak_ram_mb)} MB`, `${x.median_s} s`]) },
      }));
    }
  }
}

function clock(ts) {
  try { return new Date(ts * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }); } catch { return ""; }
}

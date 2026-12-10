// buildtab.js: the Build tab. Top to bottom: the plan (with a picker when there are
// several), See it in AR, "5 of 8 ready", the parts (printed + bought, tap to tick "Have"),
// then numbered steps with a picture each. Pictures come from thumbs.js (one shared
// renderer, lazy); a step picture opens full screen in 3D (preview.js). "Start building"
// shows one step at a time. A plan that arrives again with changes re-renders in place,
// and its new or resized parts get a small tag.
// jim (the Arduino UNO Q) is the center of every build: a line under the goal says so, and
// its row comes first. Rows whose sizes aren't measured yet carry a quiet "Measure before
// printing" chip that opens a sheet of what to measure; a part with no room on the robot
// says so with the reason; parts jim won't use or doesn't recognize get a small section.
// Plan v2 (G5): a composed design gets a design card (what jim designed and why), a "Run it"
// card (/robot use, /robot run <behavior>, a big Stop), parts grouped by module with their own
// chips, a power card, a pin table and the checks; a refusal gets a refusal card with a
// "build the closest robot" button; an "unclear" plan gets three example builds to tap.
// Commands go out through send(text) (the page's userCommand); in demo mode, or without
// send, every button that would talk to jim is disabled and says why. Template and v1 plans
// render exactly as before.
// Only basic DOM calls, and every outside piece is passed in, so tests can drive it.
import { PlanStore, deriveInventory, deriveSteps, haveState, progress, loadHave, saveHave, planSig, stableParams, stepLook,
         isComposed, isRefusal, isUnclear, designInfo, powerRows, pinRows, checkRows, refusalInfo, unclearExamples, runInfo } from "./build.js?v=6";
import { extent } from "./assembly.js?v=9";
import { FullView } from "./fullscreen.js?v=1";
import { partKey, stepKey } from "./thumbs.js?v=5";
import { loadMore } from "./parts.js?v=3";

const GLYPHS = {   // tiny line icons for bought parts (24x24, stroke)
  motor: "M4 9h11v6H4zM15 11h3v2h-3zM18 12h2", servo: "M5 8h14v8H5zM14 8V5h3v3M15.5 5a1.5 1.5 0 1 0 0 .1",
  driver: "M6 6h12v12H6zM9 3v3M12 3v3M15 3v3M9 18v3M12 18v3M15 18v3", wheel: "M12 4a8 8 0 1 0 .1 0M12 9a3 3 0 1 0 .1 0",
  battery: "M4 8h14v8H4zM18 11h2v2h-2zM7 12h4M9 10v4", board: "M4 6h16v12H4zM8 10h3v4H8zM14 9h3M14 12h3M14 15h3",
  bolt: "M9 4h6v3H9zM12 7v13M10 10h4M10 13h4M10 16h4", wire: "M4 18c4 0 4-12 8-12s4 12 8 12", part: "M5 5h14v14H5z",
};
const SVGNS = "http://www.w3.org/2000/svg";

export class BuildTab {
  constructor({ root, doc = globalThis.document, storage = null, thumbs, openPreview = async () => {}, openAR = () => {},
                canShowAR = () => false, prepareSTL = null, shareableFile = () => null, nav = globalThis.navigator,
                FileCtor = globalThis.File, taught = () => [], log = () => {}, send = null, more = loadMore }) {
    Object.assign(this, { root, doc, storage, thumbs, openPreview, openAR, canShowAR, prepareSTL, shareableFile, nav, FileCtor, taught, log, send, more });
    this.full = null;
    this.store = new PlanStore();
    this.preps = new Map();
  }

  // a plan from jim (or the demo) -> { kind: "new" | "update" | "same" }
  add(plan, { demo = false } = {}) {
    if (!plan || typeof plan !== "object") return { kind: "none" };
    const r = this.store.add(plan, { demo, taught: this.taught() });
    if (r.kind !== "same") this.render();
    return r;
  }
  select(key) { if (this.store.select(key)) this.render(); }

  el(tag, cls, text, parent) {
    const e = this.doc.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  btn(text, cls, parent, onclick) { const b = this.el("button", cls, text, parent); b.type = "button"; if (onclick) b.onclick = onclick; return b; }

  render() {
    const e = this.store.current;
    const root = this.root;
    for (const img of this.imgs || []) this.thumbs.forget?.(img);    // images that are about to go
    this.imgs = [];
    root.replaceChildren();
    if (!e) return;
    const plan = e.plan;
    const inv = deriveInventory(plan, { taught: this.taught() });
    this.inv = inv;
    this.state = haveState(inv, loadHave(this.storage, e.key));

    // ── the plan ──
    if (this.store.entries.length > 1) {
      const lab = this.el("label", "bpick", null, root);
      this.el("span", "fine", "Build plan", lab);
      const sel = this.el("select", null, null, lab);
      sel.id = "planpick";
      for (const x of [...this.store.entries].reverse()) {           // newest first
        const o = this.el("option", null, x.plan.goal || "plan", sel);
        o.value = x.key;
        if (x === e) o.selected = true;
      }
      sel.value = e.key;
      sel.onchange = () => this.select(sel.value);
    }
    const head = this.el("div", "bhead", null, root);
    if (e.demo) this.el("span", "demobadge", "Demo plan", head);
    this.el("h3", "bgoal", cap(plan.goal || "Build plan"), head);
    const jim = this.el("p", "bjim", null, head);
    jim.appendChild(this.glyph("board"));
    this.el("span", null, "Built around jim — the Arduino UNO Q running the language model", jim);
    if (isRefusal(plan)) { this.refusalCard(root, plan, e); this.prune(); return; }
    if (plan.summary) this.el("p", "bsum", plan.summary, head);
    if (isUnclear(plan)) this.unclearCard(root, plan, e);
    const v2 = isComposed(plan);
    if (v2) { this.designCard(root, plan); this.runCard(root, plan, e); }
    if (this.canShowAR(plan)) this.btn("See it in AR", "arbutton primary", root, () => this.openAR(plan));

    // ── parts ──
    const pg = progress(inv, this.state);
    const prog = this.el("div", "bprog", null, root);
    prog.setAttribute("role", "status");
    this.progText = this.el("span", "bprogtext", pg.text, prog);
    const bar = this.el("span", "bbar", null, prog);
    this.progFill = this.el("span", null, null, bar);
    this.progFill.style.width = `${pg.total ? Math.round((100 * pg.ready) / pg.total) : 0}%`;
    this.el("h3", "sechead", "Parts", root);
    if (inv.measure && inv.measure.length) {
      const n = inv.measure.length;
      const m = this.btn(`Measure before printing · ${n} part${n > 1 ? "s" : ""}`, "mchip all", root, () => this.measureSheet(inv.measure, "All parts"));
      m.setAttribute("aria-label", `Measure before printing: ${n} part${n > 1 ? "s" : ""} to check. Open the list.`);
    }
    const list = this.el("ul", "ilist", null, root);
    list.setAttribute("aria-label", "Parts for this build");
    if (v2) this.moduleRows(list, inv, e);
    else {
      const groups = [["The brain", inv.items.filter((i) => i.brain)], ["To print", inv.items.filter((i) => i.kind === "printed")],
                      ["To get", inv.items.filter((i) => i.kind === "bought" && !i.brain)]];
      for (const [title, items] of groups) {
        if (!items.length) continue;
        this.el("li", "igroup", title, list);
        for (const it of items) this.row(list, it, e);
      }
    }
    this.extras(root, inv);
    if (v2) { this.powerCard(root, plan); this.pinCard(root, plan); this.checkCard(root, plan); }

    // ── steps ──
    const { items: pieces, steps } = deriveSteps(plan);
    this.steps = steps; this.pieces = pieces;
    const sh = this.el("div", "sechead row", null, root);
    this.el("h3", null, "Steps", sh);
    if (steps.length) this.btn("Start building", "startbuild", sh, () => this.startBuilding(0));
    const ol = this.el("ol", "steps", null, root);
    const sig = planSig(plan);
    for (const st of steps) {
      const li = this.el("li", "stepcard", null, ol);
      if (st.show) this.stepPicture(li, sig, st, pieces, "stepimg");
      const t = this.el("div", "steptext", null, li);
      this.el("span", "stepnum", String(st.n), t);
      this.el("p", null, st.text, t);
      this.stepExtras(li, st);
    }
    this.prune();
  }

  row(list, it, e) {
    const li = this.el("li", `irow${this.state[it.id] ? " have" : ""}`, null, list);
    const th = this.el("span", "ithumb", null, li);
    if (it.planned) {
      const ph = this.el("span", "ph", "planned", th);
      ph.setAttribute("role", "img"); ph.setAttribute("aria-label", `${it.name}: planned, comes with the 3D engine`);
    } else if (it.kind === "printed") {
      const img = this.el("img", null, null, th);
      img.alt = `${it.name}, ${it.size || "printed part"}`;
      img.width = 56; img.height = 56;
      this.lazy(img, () => this.thumbs.part(nameOf(it), it.params, stableParams, 112, 112), it.size);
    } else {
      th.appendChild(this.glyph(it.glyph));
    }
    const tx = this.el("span", "itext", null, li);
    const nm = this.el("span", "iname", it.name, tx);
    const mark = e.marks[it.id];
    if (mark) this.el("span", "tag", mark === "resized" ? "New size" : "New", nm);
    const sub = [it.qty > 1 ? `× ${it.qty}` : "", it.kind === "printed" ? [shortSize(it.size), it.note].filter(Boolean).join(" · ") : it.note, it.taught ? "seen by the camera" : ""]
      .filter(Boolean).join(" · ");
    if (sub) this.el("span", "isub", sub, tx);
    if (it.brain) li.classList.add("brain");
    if (it.planned) li.classList.add("planned");
    if (it.fit === false) {
      li.classList.add("misfit");
      this.el("span", "ifit", "No room on the robot", tx);
      const why = [it.misfit ? cap(String(it.misfit).replace(/\.$/, "")) + "." : "", it.suggest || ""].filter(Boolean).join(" ");
      if (why) this.el("span", "ifitwhy", why, tx);
    }
    if (it.verify && it.verify.length) {
      const c = this.btn("Measure before printing", "mchip", tx, () => this.measureSheet(it.verify, it.name));
      c.setAttribute("aria-label", `Measure before printing: ${it.verify.map((v) => v.label).join(", ")}. Open the list.`);
    }
    if (it.kind === "printed" && !it.planned) this.btn("Print", "iprint", li, () => this.printSheet(it));
    const chk = this.btn("", "icheck", li);
    const paint = () => {
      const on = !!this.state[it.id];
      chk.setAttribute("aria-pressed", String(on));
      chk.setAttribute("aria-label", `${it.name}: ${on ? "have it" : "need it"}`);
      chk.textContent = on ? "✓" : "";
      li.classList.toggle("have", on);
    };
    paint();
    chk.onclick = () => {
      const stored = loadHave(this.storage, e.key);
      stored[it.id] = !this.state[it.id];
      saveHave(this.storage, e.key, stored);
      this.state[it.id] = stored[it.id];
      paint();
      const pg = progress(this.inv, this.state);
      this.progText.textContent = pg.text;
      this.progFill.style.width = `${pg.total ? Math.round((100 * pg.ready) / pg.total) : 0}%`;
    };
  }

  glyph(name) {
    const s = this.doc.createElementNS ? this.doc.createElementNS(SVGNS, "svg") : this.doc.createElement("svg");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true");
    const p = this.doc.createElementNS ? this.doc.createElementNS(SVGNS, "path") : this.doc.createElement("path");
    p.setAttribute("d", GLYPHS[name] || GLYPHS.part);
    s.appendChild(p);
    return s;
  }

  // <img> filled in when it scrolls into view; a placeholder if there's no WebGL
  lazy(img, job, fallback) {
    (this.imgs ||= []).push(img);
    this.thumbs.observe(img, job, (url) => {
      if (url) { img.src = url; return; }
      const ph = this.el("span", "ph", shortSize(fallback) || "No picture");
      ph.setAttribute("role", "img"); ph.setAttribute("aria-label", img.alt || "No picture");
      img.replaceWith ? img.replaceWith(ph) : img.parentElement?.appendChild(ph);
    });
  }

  stepPicture(parent, sig, st, pieces, cls) {
    const b = this.btn("", cls, parent, () => this.openStep(st));
    b.setAttribute("aria-label", `${st.alt}. Open in 3D, full screen.`);
    const img = this.el("img", null, null, b);
    img.alt = st.alt;
    img.width = 360; img.height = 270;
    this.lazy(img, () => this.thumbs.step(sig, st, pieces), "Picture not available");
    return b;
  }

  stepExtras(parent, st) {
    if (st.wiring) {
      const d = this.el("details", "stepmore", null, parent);
      this.el("summary", null, `${st.wiring.length} connections`, d);
      const { power, signal } = splitWiring(st.wiring);
      for (const [title, rows] of [["Power", power], ["Signals", signal]]) {
        if (!rows.length) continue;
        this.el("h4", "wgroup", title, d);
        const ul = this.el("ul", "wlist", null, d);
        for (const w of rows) {
          const li = this.el("li", /UNO Q|\bjim\b/.test(`${w.from} ${w.to}`) ? "wjim" : null, null, ul);
          if (li.classList.contains("wjim")) li.appendChild(this.glyph("board"));
          this.el("span", null, `${w.from} → ${w.to}${w.note ? ` (${w.note})` : ""}`, li);
        }
      }
    }
    if (st.code) {
      const d = this.el("details", "stepmore", null, parent);
      this.el("summary", null, `Code: ${st.code.filename || st.code.language || "sketch"}`, d);
      this.el("pre", null, st.code.text, d);
    }
  }

  // a step in 3D, full screen (preview.js), opened from the tap
  openStep(st) {
    if (!st.show) return;
    const pieces = st.show.map((i) => this.pieces[i]).filter(Boolean);
    if (!pieces.length) return;
    const added = new Set(st.added.map((i) => this.pieces[i]));
    return this.openPreview({ title: `Step ${st.n}`, pieces, look: (it) => stepLook(it, added.has(it)), frame: extent(pieces),
                              caption: st.text, fullscreen: true, log: this.log }).catch?.((err) => this.log(`step preview: ${err && err.message}`));
  }

  // ── Print sheet: Preview in 3D, Share / Save, Download STL ──
  printSheet(it) {
    const name = nameOf(it);
    const prep = this.preps.get(`${name}:${stableParams(it.params)}`) || (this.prepareSTL ? this.prepareSTL({ name, params: it.params, file: it.file }) : null);
    if (prep) this.preps.set(`${name}:${stableParams(it.params)}`, prep);
    const dlg = this.el("dialog", "sheet printsheet glass", null, this.doc.body);
    dlg.setAttribute("aria-label", `Print ${it.name}`);
    const close = () => { if (typeof dlg.close === "function" && dlg.open) dlg.close(); dlg.remove(); };
    dlg.addEventListener?.("close", () => dlg.remove());
    dlg.addEventListener?.("click", (ev) => { if (ev.target === dlg) close(); });
    const top = this.el("div", "sheettop", null, dlg);
    this.el("h3", null, it.name, top);
    this.btn("Done", "", top, close);
    const img = this.el("img", "sheetimg", null, dlg);
    img.alt = `${it.name}, ${it.size}`;
    this.lazy(img, () => this.thumbs.part(name, it.params, stableParams, 112, 112), it.size);
    this.el("p", "sheetsize", [it.size, it.qty > 1 ? `print ${it.qty}` : ""].filter(Boolean).join(" · "), dlg);
    if (it.note) this.el("p", "fine sheetnote", `${cap(it.note)}: the file matches the deck the AR view and the steps show.`, dlg);
    if (it.why) this.el("p", "fine", it.why, dlg);
    const acts = this.el("div", "sheetacts", null, dlg);
    this.btn("Preview in 3D", "primary", acts, () => {
      close();
      this.openPreview({ name, params: it.params, title: it.name, log: this.log })?.catch?.((err) => this.log(`preview: ${err && err.message}`));
    });
    if (prep && prep.ok) {
      const f0 = this.shareableFile(prep, this.nav, this.FileCtor);
      if (f0) {
        const b = this.btn("Share / Save", "", acts, async () => {
          const f = this.shareableFile(prep, this.nav, this.FileCtor);      // synchronous: the tap still counts
          if (!f) return;
          b.disabled = true;
          try { await this.nav.share({ files: [f], title: f.name }); }
          catch (err) { if (err && err.name !== "AbortError") this.log(`share stl: ${err.name}: ${err.message}`); }
          finally { b.disabled = false; }
        });
      }
      this.btn("Download STL", "", acts, () => {
        const url = URL.createObjectURL(new Blob([prep.bytes], { type: "application/octet-stream" }));   // octet-stream: Safari saves it
        const a = this.doc.createElement("a");
        a.href = url; a.download = prep.filename;
        this.doc.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);              // revoking sooner breaks iOS downloads
      });
    } else if (it.file) {
      const a = this.el("a", "btnlink", "Download the standard file", acts);
      a.href = it.file; a.download = "";
    }
    if (typeof dlg.showModal === "function") dlg.showModal(); else dlg.setAttribute("open", "");
    return dlg;
  }

  // parts jim won't use in this build, and names it doesn't recognize (plan.unused / plan.unknown)
  extras(root, inv) {
    const sets = [["Not used in this build", inv.unused, "jim has them, but this plan doesn't need them."],
                  ["I don't recognize", inv.unknown, "jim couldn't match these names to a part it knows. Try another name, or show it to the camera."]];
    for (const [title, names, note] of sets) {
      if (!names || !names.length) continue;
      const box = this.el("div", "iextra", null, root);
      this.el("h4", null, title, box);
      this.el("p", "fine", note, box);
      const ul = this.el("ul", null, null, box);
      for (const n of names) this.el("li", null, n, ul);
    }
  }

  // "Measure before printing": what to check with calipers (components.json measure lists)
  measureSheet(list, about) {
    const dlg = this.el("dialog", "sheet measuresheet glass", null, this.doc.body);
    dlg.setAttribute("aria-label", `Measure before printing: ${about}`);
    const close = () => { if (typeof dlg.close === "function" && dlg.open) dlg.close(); dlg.remove(); };
    dlg.addEventListener?.("close", () => dlg.remove());
    dlg.addEventListener?.("click", (ev) => { if (ev.target === dlg) close(); });
    const top = this.el("div", "sheettop", null, dlg);
    this.el("h3", null, "Measure before printing", top);
    this.btn("Done", "", top, close);
    this.el("p", "fine", "These sizes come from datasheets and drawings, not from your own parts. A quick check with calipers or a ruler helps the printed parts fit the first time.", dlg);
    for (const m of list || []) {
      const sec = this.el("section", "mpart", null, dlg);
      this.el("h4", null, m.label, sec);
      const ul = this.el("ul", null, null, sec);
      for (const w of m.what || []) this.el("li", null, cap(w), ul);
    }
    if (typeof dlg.showModal === "function") dlg.showModal(); else dlg.setAttribute("open", "");
    return dlg;
  }

  // ── Start building: one step at a time, full screen ──
  startBuilding(i = 0) {
    const steps = this.steps || [];
    if (!steps.length) return null;
    const box = this.el("div", "stepper", null, this.doc.body);
    const sig = planSig(this.store.current.plan);
    let at = Math.max(0, Math.min(i, steps.length - 1));
    const full = new FullView({ el: box, doc: this.doc, label: "build steps", native: false, onExit: () => box.remove() });
    const top = this.el("div", "steppertop", null, box);
    const count = this.el("div", "stepcount", "", top);
    const body = this.el("div", "stepperbody", null, box);
    const dots = this.el("div", "dots", null, box);
    dots.setAttribute("aria-hidden", "true");
    const nav = this.el("div", "steppernav", null, box);
    const back = this.btn("Back", "", nav, () => show(at - 1));
    const next = this.btn("Next", "primary", nav, () => (at === steps.length - 1 ? full.exit("close") : show(at + 1)));
    const show = (k) => {
      at = Math.max(0, Math.min(k, steps.length - 1));
      const st = steps[at];
      count.textContent = `Step ${st.n} of ${steps.length}`;
      body.replaceChildren();
      if (st.show) this.stepPicture(body, sig, st, this.pieces, "stepimg big");
      this.el("p", "steppertext", st.text, body);
      this.stepExtras(body, st);
      dots.replaceChildren();
      steps.forEach((_, j) => this.el("span", j === at ? "on" : null, null, dots));
      back.disabled = at === 0;
      next.textContent = at === steps.length - 1 ? "Done" : "Next";
    };
    box.addEventListener("keydown", (ev) => { if (ev.key === "ArrowRight") show(at + 1); else if (ev.key === "ArrowLeft") show(at - 1); });
    show(at);
    full.enter();
    this.stepper = { box, full, show, get at() { return at; } };
    return this.stepper;
  }

  // ── plan v2 cards ──
  // why a button that talks to jim is off right now, or "" when it can send
  offline(e) {
    if (e && e.demo) return "Demo mode: nothing is sent to jim.";
    if (typeof this.send !== "function") return "Not connected to jim.";
    return "";
  }
  // a button that sends one command to jim; disabled (with the reason beside it) when it can't
  cmd(text, cls, parent, command, e, { why = "", sentNote = null } = {}) {
    const off = this.offline(e) || why;
    const b = this.btn(text, cls, parent, () => {
      if (b.disabled) return;
      this.send(command);
      if (sentNote) sentNote.textContent = `Sent to jim: ${command}`;
    });
    b.dataset.command = command;
    if (off) { b.disabled = true; b.setAttribute("aria-disabled", "true"); b.title = off; }
    return b;
  }
  // components_more.js (capability words, archetype names): loaded once, then the card re-renders
  needFull() {
    if (this.full || this.fullLoading || typeof this.more !== "function") return;
    this.fullLoading = Promise.resolve().then(() => this.more()).then((full) => {
      this.full = full;
      if (this.store.current && isComposed(this.store.current.plan)) this.render();
    }).catch((err) => this.log(`components_more: ${err && err.message}`));
  }

  designCard(root, plan) {
    this.needFull();
    const d = designInfo(plan, this.full);
    const card = this.el("section", "v2card dcard", null, root);
    card.setAttribute("aria-label", "What jim designed");
    const top = this.el("div", "v2top", null, card);
    this.el("span", `dbadge${d.custom ? " custom" : ""}`, d.badge, top);
    if (d.realism && d.realism !== "high") this.el("span", "dreal", d.realism === "low" ? "Unlikely to work well" : "Should work, with care", top);
    if (d.explain) this.el("p", "dexplain", d.explain, card);
    if (d.caps.length) {
      const ul = this.el("ul", "capchips", null, card);
      ul.setAttribute("aria-label", "What it can do");
      for (const c of d.caps) this.el("li", null, c, ul);
    }
    if (d.repairs.length) {
      this.el("h4", null, "I changed", card);
      const ul = this.el("ul", "drepairs", null, card);
      for (const r of d.repairs) this.el("li", null, r, ul);
    }
    if (d.assumptions.length) this.el("p", "fine dassume", `Assumes: ${d.assumptions.join("; ")}.`, card);
  }

  // "Run it": This is my robot (/robot use), one button per behavior (/robot run <b>), Stop (/stop)
  runCard(root, plan, e) {
    const r = runInfo(plan);
    if (!r) return;
    const card = this.el("section", "v2card runcard", null, root);
    card.setAttribute("aria-label", "Run it");
    this.el("h4", null, "Run it", card);
    // jim keeps only its newest design (data/last_plan.json): an older plan can't be activated
    const newest = [...this.store.entries].reverse().find((x) => isComposed(x.plan));
    const stale = newest && newest !== e ? "jim keeps only its newest design: ask for this one again to run it." : "";
    const sent = this.el("p", "fine runsent", "", card);
    sent.setAttribute("role", "status");
    const row = this.el("div", "runrow", null, card);
    this.cmd("This is my robot", "primary", row, r.use, e, { why: stale, sentNote: sent });
    for (const b of r.behaviors) this.cmd(`Run: ${b.label}`, "", row, b.command, e, { why: stale, sentNote: sent });
    const stop = this.cmd("Stop", "danger bigstop", card, r.stop, e, { sentNote: sent });
    stop.setAttribute("aria-label", "Stop the robot now");
    const note = this.offline(e) || stale;
    this.el("p", "fine", note || `Wire it as in the pin table, then tap "This is my robot". ${r.say.length ? `Or say: ${r.say.map((s) => `"${s}"`).join(", ")}.` : ""}`.trim(), card);
  }

  // parts grouped by module: jim first, then each module with its own chips
  moduleRows(list, inv, e) {
    const byId = new Map(inv.items.map((i) => [i.id, i]));
    const done = new Set();
    const brain = inv.items.filter((i) => i.brain);
    this.el("li", "igroup", "The brain", list);
    for (const it of brain) { this.row(list, it, e); done.add(it.id); }
    for (const m of inv.modules || []) {
      const rows = m.rows.map((id) => byId.get(id)).filter((it) => it && !done.has(it.id));
      if (!rows.length && !m.unplaced.length) continue;
      const g = this.el("li", "igroup mgroup", null, list);
      this.el("span", null, m.label, g);
      const chips = this.el("span", "mchips", null, g);
      if (m.need) this.el("span", "needchip", `need ${m.need}`, chips);
      if (m.offRobot) this.el("span", "offchip", "beside the robot", chips);
      if (m.unplaced.length) {
        const u = this.el("span", "unplchip", "Fit: unplaced", chips);
        u.title = m.unplaced.join("; ");
      }
      if (m.verify.length) {
        const c = this.btn("Measure before printing", "mchip", chips, () => this.measureSheet(m.verify, m.label));
        c.setAttribute("aria-label", `Measure before printing for the ${m.label}: ${m.verify.map((v) => v.label).join(", ")}. Open the list.`);
      }
      if (m.unplaced.length) this.el("span", "fine mwhy", m.unplaced.join("; "), g);
      for (const it of rows) { this.row(list, it, e); done.add(it.id); }
    }
    const rest = inv.items.filter((i) => !done.has(i.id));
    if (rest.length) {
      this.el("li", "igroup", "Also get", list);
      for (const it of rest) this.row(list, it, e);
    }
  }

  powerCard(root, plan) {
    const p = powerRows(plan);
    if (!p.rails.length) return;
    const card = this.el("section", "v2card pcard", null, root);
    card.setAttribute("aria-label", "Power");
    this.el("h4", null, "Power", card);
    for (const r of p.rails) {
      const div = this.el("div", `rail ${r.level}${r.jim ? " jimrail" : ""}`, null, card);
      const t = this.el("div", "railtop", null, div);
      this.el("span", "railname", r.jim ? `jim: ${r.source}` : r.source, t);
      this.el("span", "railnum", r.text, t);
      const bar = this.el("span", "railbar", null, div);
      bar.setAttribute("role", "img");
      bar.setAttribute("aria-label", `${r.source}: ${r.text}`);
      const fill = this.el("span", null, null, bar);
      fill.style.width = `${Math.round(r.frac * 100)}%`;
      const sub = [r.volts, r.runtime ? `runs ${r.runtime}` : "", r.loads.length ? `feeds ${r.loads.join(", ")}` : ""].filter(Boolean).join(" · ");
      if (sub) this.el("span", "railsub", sub, div);
      for (const w of r.warnings) this.el("span", `railwarn ${w.level}`, w.text, div);
    }
    if (p.runtime) this.el("p", "fine", `jim's battery lasts ${p.runtime} at this load.`, card);
    for (const n of p.notes) this.el("p", "fine", n, card);
  }

  pinCard(root, plan) {
    const groups = pinRows(plan);
    if (!groups.length) return;
    const card = this.el("section", "v2card pincard", null, root);
    card.setAttribute("aria-label", "Pins");
    const h = this.el("h4", null, null, card);
    h.appendChild(this.glyph("board"));
    this.el("span", null, "Pins on jim", h);
    const tbl = this.el("table", "pintable", null, card);
    for (const g of groups) {
      const tb = this.el("tbody", null, null, tbl);
      const hr = this.el("tr", "pgroup", null, tb);
      const th = this.el("th", null, g.label, hr);
      th.setAttribute("colspan", "2");
      for (const r of g.rows) {
        const tr = this.el("tr", r.kind, null, tb);
        this.el("td", "ppin", r.where, tr);
        this.el("td", null, `${r.signal}${r.divider ? " (through a 10k/20k divider: 5 V down to 3.3 V)" : ""}`, tr);
      }
    }
  }

  checkCard(root, plan) {
    const rows = checkRows(plan);
    if (!rows.length) return;
    const card = this.el("section", "v2card ccard", null, root);
    card.setAttribute("aria-label", "Checks");
    const bad = rows.filter((r) => r.level !== "ok"), good = rows.filter((r) => r.level === "ok");
    this.el("h4", null, bad.length ? `Checks · ${bad.length} to look at` : `Checks · all ${good.length} pass`, card);
    const list = (rs, parent) => { const ul = this.el("ul", "checks", null, parent); for (const r of rs) { const li = this.el("li", r.level, null, ul); this.el("span", "cword", r.word, li); this.el("span", null, r.text, li); } };
    if (bad.length) list(bad, card);
    if (good.length) {
      const d = this.el("details", "stepmore", null, card);
      this.el("summary", null, `${good.length} checks pass`, d);
      list(good, d);
    }
  }

  refusalCard(root, plan, e) {
    const r = refusalInfo(plan);
    const card = this.el("section", "v2card rcard", null, root);
    card.setAttribute("aria-label", "jim can't build this");
    const top = this.el("div", "v2top", null, card);
    this.el("span", "rbadge", "Can't build this", top);
    this.el("span", "rcode", `rule: ${r.code}`, top);
    this.el("p", "rreason", r.reason, card);
    if (r.numbers.length) this.el("p", "fine", `The numbers: ${r.numbers.join(" · ")}.`, card);
    if (r.closest) {
      this.el("h4", null, "The closest jim can build", card);
      this.el("p", "rclosest", cap(r.closest.replace(/\.?$/, ".")), card);
    }
    if (r.command) {
      const sent = this.el("p", "fine runsent", "", card);
      sent.setAttribute("role", "status");
      const b = this.cmd(r.label, "primary closestbtn", card, r.command, e, { sentNote: sent });
      b.setAttribute("aria-label", `${r.label}: ${r.command.replace(/^help me build /, "")}`);
      const off = this.offline(e);
      if (off) this.el("p", "fine", off, card);
    }
    if (r.suggest.length && (!r.command || r.code === "missing_parts")) {
      this.el("h4", null, /missing/.test(r.code) ? "Parts to get first" : "What would help", card);
      const ul = this.el("ul", "rsuggest", null, card);
      for (const s of r.suggest) this.el("li", null, s, ul);
      if (!r.command) this.el("p", "fine", "Ask jim again with that change.", card);
    } else if (r.closest && !r.command) {
      this.el("p", "fine", "Ask jim again with that change.", card);
    }
    this.extras(root, { unused: [], unknown: deriveInventory(plan).unknown });
  }

  unclearCard(root, plan, e) {
    const ex = unclearExamples(plan);
    if (!ex.length) return;
    const card = this.el("section", "v2card ucard", null, root);
    card.setAttribute("aria-label", "Try one of these");
    this.el("h4", null, "jim wasn't sure what to build. Try one of these:", card);
    const sent = this.el("p", "fine runsent", "", card);
    sent.setAttribute("role", "status");
    const row = this.el("div", "uexamples", null, card);
    for (const x of ex) this.cmd(cap(x.goal), "uex", row, x.command, e, { sentNote: sent });
    const off = this.offline(e);
    if (off) this.el("p", "fine", off, card);
  }

  // keep the pictures every stored plan uses; revoke the rest
  prune() {
    if (!this.thumbs.prune) return;
    const keep = new Set();
    for (const x of this.store.entries) {
      for (const it of deriveInventory(x.plan).items) if (it.kind === "printed" && !it.planned) keep.add(partKey(nameOf(it), it.params, stableParams));
      const sig = planSig(x.plan);
      for (const st of deriveSteps(x.plan).steps) if (st.show) keep.add(stepKey(sig, st));
    }
    this.thumbs.prune(keep);
  }
}

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
// power rows (jim's power bank or VIN, the battery, a driver's 5 V output) first, then the signals
const POWER_ROW = /power bank|UNO Q (USB-C|VIN)\b|^battery\b|\b5VO\b|5V output/i;
export function splitWiring(rows) {
  const ok = (rows || []).filter((w) => w && typeof w === "object");
  const power = ok.filter((w) => POWER_ROW.test(String(w.from || "")) || POWER_ROW.test(String(w.to || "")));
  return { power, signal: ok.filter((w) => !power.includes(w)) };
}
const nameOf = (it) => it.id.replace(/^print:/, "");
// "10 x 6 holes, 80 x 48 x 3.2 mm" -> "80 x 48 x 3.2 mm"
export function shortSize(s) { const m = String(s || "").match(/[\d.]+ x [\d.]+(?: x [\d.]+)? mm/); return m ? m[0].replace(/ x /g, " × ") : String(s || ""); }

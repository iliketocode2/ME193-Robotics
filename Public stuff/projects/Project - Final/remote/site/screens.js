// screens.js: the page's five screens (Talk, Build, Camera, Stats, More), one visible at a time,
// switched by the floating tab bar. Also the Build tab's "new plan" badge and the small
// toast ("New build plan · View"), so a plan that arrives mid-conversation doesn't pull
// you away from the Talk screen.
//
// Elements (by id): screen-<tab>, tab-<tab>, tabbar, buildbadge, toast, toasttext, toastview.
// No DOM is touched at import time, so the tests can drive it with a fake document.

export const TABS = ["talk", "build", "camera", "stats", "more"];
const LABELS = { talk: "Talk", build: "Build", camera: "Camera", stats: "Stats", more: "More" };

function sessionStore() {
  try { return globalThis.sessionStorage || null; } catch { return null; }   // private mode can throw
}

export class Screens {
  constructor({ doc = globalThis.document, storage = sessionStore(), key = "jimTab", toastMs = 6000,
                setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (t) => clearTimeout(t), onChange = () => {} } = {}) {
    Object.assign(this, { doc, storage, key, toastMs, setTimer, clearTimer, onChange });
    this.tab = null; this.unseen = 0; this.toastTimer = null; this.toastAction = null;
  }

  $(id) { return this.doc.getElementById(id); }

  bind() {
    for (const t of TABS) { const b = this.$(`tab-${t}`); if (b) b.onclick = () => this.show(t); }
    // arrow keys move between tabs (and open them), like iOS's tab bar with a keyboard
    this.$("tabbar")?.addEventListener("keydown", (e) => {
      const i = TABS.indexOf(this.tab);
      const j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TABS.length - 1 }[e.key];
      if (j === undefined) return;
      e.preventDefault?.();
      const t = TABS[(j + TABS.length) % TABS.length];
      this.show(t);
      this.$(`tab-${t}`)?.focus?.();
    });
    const v = this.$("toastview");
    if (v) v.onclick = () => { const f = this.toastAction; this.hideToast(); if (f) f(); };
    return this;
  }

  // the tab to open with: the last one this session, else the fallback
  restore(fallback = "talk") {
    let t = null;
    try { t = this.storage && this.storage.getItem(this.key); } catch { /* no storage */ }
    return TABS.includes(t) ? t : fallback;
  }

  show(name, { focus = false } = {}) {
    if (!TABS.includes(name)) name = "talk";
    const changed = name !== this.tab;
    this.tab = name;
    for (const t of TABS) {
      const s = this.$(`screen-${t}`), b = this.$(`tab-${t}`);
      if (s) s.hidden = t !== name;
      if (b) { if (t === name) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); }
    }
    try { this.storage && this.storage.setItem(this.key, name); } catch { /* no storage */ }
    if (name === "build") { this.clearBadge(); if (this.toastKind === "plan") this.hideToast(); }
    if (focus) { try { this.$(`screen-${name}`)?.focus?.({ preventScroll: true }); } catch { /* old browsers */ } }
    if (changed) { try { this.onChange(name); } catch { /* the owner's problem */ } }
    return name;
  }

  // A new build plan arrived. On the Build tab: nothing to do (false). Elsewhere: a badge
  // on the Build tab and a toast with a View button (true).
  notifyPlan(text = "") {
    if (this.tab === "build") return false;
    this.unseen++;
    const badge = this.$("buildbadge");
    if (badge) { badge.textContent = String(this.unseen); badge.hidden = false; }
    this.$("tab-build")?.setAttribute("aria-label", `Build, ${this.unseen} new plan${this.unseen === 1 ? "" : "s"}`);
    this.toast(text || (this.unseen === 1 ? "New build plan" : `${this.unseen} new build plans`), "View",
               () => this.show("build", { focus: true }), "plan");
    return true;
  }

  clearBadge() {
    this.unseen = 0;
    const badge = this.$("buildbadge");
    if (badge) { badge.hidden = true; badge.textContent = ""; }
    this.$("tab-build")?.removeAttribute("aria-label");
  }

  toast(text, actionLabel, action, kind = "") {
    const box = this.$("toast");
    if (!box) return;
    this.$("toasttext").textContent = text;
    const v = this.$("toastview");
    if (v) { v.textContent = actionLabel || "OK"; v.hidden = !action; }
    this.toastAction = action || null; this.toastKind = kind;
    box.hidden = false;
    if (this.toastTimer) this.clearTimer(this.toastTimer);
    this.toastTimer = this.setTimer(() => this.hideToast(), this.toastMs);
  }

  hideToast() {
    const box = this.$("toast");
    if (box) box.hidden = true;
    if (this.toastTimer) { this.clearTimer(this.toastTimer); this.toastTimer = null; }
    this.toastAction = null; this.toastKind = "";
  }

  label(t) { return LABELS[t] || t; }
}

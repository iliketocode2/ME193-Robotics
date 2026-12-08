// fullscreen.js: one element fills the whole screen (the camera view, the AR view, a part's
// 3D preview), with a close button and Esc.
//
// iPhone Safari has no Fullscreen API for anything but a <video> (webkitEnterFullscreen),
// and that would drop the AR view's three.js canvas. So "full screen" here is a CSS mode:
// the element gets class "fs" (position: fixed; inset: 0; 100dvh; safe-area padding, see
// index.html) and <body> gets "fs-open", which hides the rest of the page. Where the real
// Fullscreen API exists (desktop, Android, iPad) it is asked for too, from the same tap.
// Leaving the browser's full screen (Esc, a swipe) leaves this mode as well.
//
// No DOM is touched at import time, so the tests can drive it with a fake document.

// The element's Fullscreen API, or null (iPhone: element.requestFullscreen is missing).
export function nativeFullscreen(el, doc = globalThis.document) {
  if (!el || !doc) return null;
  const req = el.requestFullscreen || el.webkitRequestFullscreen;
  const exit = doc.exitFullscreen || doc.webkitExitFullscreen;
  if (typeof req !== "function" || typeof exit !== "function") return null;
  if (doc.fullscreenEnabled === false || doc.webkitFullscreenEnabled === false) return null;
  const current = () => doc.fullscreenElement || doc.webkitFullscreenElement || null;
  const quiet = (r) => { if (r && typeof r.catch === "function") r.catch(() => {}); };
  return {
    request() { try { quiet(req.call(el)); } catch { /* refused: the CSS mode is enough */ } },
    exit() { if (current() === el) { try { quiet(exit.call(doc)); } catch { /* already out */ } } },
    isOn: () => current() === el,
  };
}

const FOCUSABLE = "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])";

export class FullView {
  // el: the element to fill the screen. closeButton: an existing button inside el, or
  // none (one is made, and removed on exit). onResize: after entering/leaving and on
  // every resize while on (the AR renderer and the camera's crop square follow the size).
  // onExit(reason): after leaving ("close" | "esc" | "native" | "api"). escape: false
  // when the owner handles Esc itself (the preview: Esc leaves full screen, then closes).
  constructor({ el, doc = globalThis.document, win = globalThis.window, closeButton = null, label = "full screen", closeText = "✕ Close",
                onEnter = () => {}, onExit = () => {}, onResize = () => {}, escape = true, native = true } = {}) {
    Object.assign(this, { el, doc, win, label, closeText, onEnter, onExit, onResize, escape, native });
    this.closeButton = closeButton;
    this.active = false;
    this.madeButton = null;
    this.api = null;
    this.onKey = (e) => {
      if (!this.active) return;
      if (e.key === "Escape" && this.escape) { e.preventDefault?.(); this.exit("esc"); return; }
      if (e.key === "Tab") this.trapTab(e);
    };
    this.onNative = () => { if (this.active && this.api && this.wentNative && !this.api.isOn()) this.exit("native"); else this.resized(); };
    this.onWinResize = () => this.resized();
  }

  // Call straight from a tap: the real Fullscreen API needs the tap.
  enter() {
    if (this.active) return false;
    this.active = true;
    this.returnFocus = this.doc.activeElement || null;
    this.el.classList.add("fs");
    this.doc.body?.classList.add("fs-open");
    this.el.setAttribute?.("role", "dialog");
    this.el.setAttribute?.("aria-modal", "true");
    this.el.setAttribute?.("aria-label", this.label);
    if (!this.closeButton) {
      const b = this.doc.createElement("button");
      b.type = "button";
      b.className = "fsclose";
      b.textContent = this.closeText;
      b.setAttribute("aria-label", `Close ${this.label}`);
      this.el.appendChild(b);
      this.madeButton = b;
    }
    this.closeTarget().onclick = (e) => { e?.stopPropagation?.(); this.exit("close"); };
    this.doc.addEventListener("keydown", this.onKey);
    this.doc.addEventListener("fullscreenchange", this.onNative);
    this.doc.addEventListener("webkitfullscreenchange", this.onNative);
    this.win?.addEventListener?.("resize", this.onWinResize);
    this.wentNative = false;
    this.api = this.native ? nativeFullscreen(this.el, this.doc) : null;
    if (this.api) { this.api.request(); this.wentNative = true; }
    try { this.closeTarget().focus?.({ preventScroll: true }); } catch { /* old browsers */ }
    try { this.onEnter(); } catch { /* the owner's problem */ }
    this.resized();
    return true;
  }

  exit(reason = "api") {
    if (!this.active) return false;
    this.active = false;
    this.doc.removeEventListener("keydown", this.onKey);
    this.doc.removeEventListener("fullscreenchange", this.onNative);
    this.doc.removeEventListener("webkitfullscreenchange", this.onNative);
    this.win?.removeEventListener?.("resize", this.onWinResize);
    if (this.api && reason !== "native") this.api.exit();
    this.api = null;
    this.el.classList.remove("fs");
    this.doc.body?.classList.remove("fs-open");
    for (const a of ["role", "aria-modal", "aria-label"]) this.el.removeAttribute?.(a);
    if (this.madeButton) { this.madeButton.remove(); this.madeButton = null; }
    else if (this.closeButton) this.closeButton.onclick = null;
    const back = this.returnFocus; this.returnFocus = null;
    if (back && back.isConnected !== false) { try { back.focus?.({ preventScroll: true }); } catch { /* gone */ } }
    try { this.onExit(reason); } catch { /* the owner's problem */ }
    this.resized();
    return true;
  }

  toggle() { return this.active ? this.exit("api") : this.enter(); }

  closeTarget() { return this.closeButton || this.madeButton; }

  // after the browser has laid the page out again
  resized() {
    const run = () => { try { this.onResize(this.active); } catch { /* the owner's problem */ } };
    const raf = this.win?.requestAnimationFrame;
    if (typeof raf === "function") raf.call(this.win, run); else run();
  }

  // keep Tab inside the full-screen element (the rest of the page is hidden)
  trapTab(e) {
    const list = [...(this.el.querySelectorAll?.(FOCUSABLE) || [])].filter((x) => !x.disabled && !x.hidden);
    if (!list.length) return;
    const first = list[0], last = list[list.length - 1], cur = this.doc.activeElement;
    if (e.shiftKey && (cur === first || !this.el.contains?.(cur))) { e.preventDefault?.(); last.focus?.(); }
    else if (!e.shiftKey && (cur === last || !this.el.contains?.(cur))) { e.preventDefault?.(); first.focus?.(); }
  }
}

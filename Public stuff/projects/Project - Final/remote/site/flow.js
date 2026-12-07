// flow.js: the conversation logic of the Jim Remote page, with no DOM, MQTT or audio in
// it, so it can be tested in Node (remote/test_flow.mjs). index.html wires it up.
//
// Flow: which command jim is working on, which reply belongs to which command, and
//       what to say so every command ends audibly exactly once.
// Speaker: one queue of sentences in jim's one voice; synthesizes sentence n+1 while
//       sentence n plays, and can be interrupted at once (barge-in).
//
// How replies are matched to commands. jim runs commands one at a time, in order. While
// a command runs, it may publish replies (reply topic); when it's finished it publishes a
// JSON record with the command text (log topic). So a reply belongs to the oldest command
// that has no log record yet. A new command while one is pending supersedes it: the page
// sends "/stop" and then the new command. jim answers the /stop on the status topic with
// "Stopped. Cleared the display and dropped N queued command(s).": the N queued ones
// never get a log record, the one that was running still does. Replies for superseded
// commands are shown but not spoken.

export const DEFAULT_PHRASES = {
  greeting: "Hi, I'm Jim. What would you like to build today?",
  thinking: "Let me think.",
  okay: "Okay.",
  still: "Still working on it.",
  done: "Done.",
  failed: "That didn't work.",
  timeout: "Jim is taking too long, so I stopped waiting.",
  stopped: "Stopped.",
  stop_timeout: "Jim didn't confirm the stop.",
  status: "Here's my status.",
  status_timeout: "Jim didn't answer.",
  didnt_catch: "I didn't catch that. Try again.",
  offline: "I'm not connected to jim yet.",
};

// Sentences, so the first one can play while the next is made. Long ones are cut at a
// comma or semicolon so no single piece takes long to synthesize.
export function splitSentences(text, max = 180) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return [];
  const out = [];
  for (const s of t.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/)) {
    if (s.length <= max) { out.push(s); continue; }
    let rest = s;
    while (rest.length > max) {
      const head = rest.slice(0, max);
      let cut = Math.max(head.lastIndexOf(", "), head.lastIndexOf("; "), head.lastIndexOf(": "));
      if (cut < max / 3) cut = head.lastIndexOf(" ");
      if (cut < 1) cut = max - 1;
      out.push(rest.slice(0, cut + 1).trim());
      rest = rest.slice(cut + 1).trim();
    }
    if (rest) out.push(rest);
  }
  return out;
}

const defaults = () => ({
  thinkMs: 2500,        // "Let me think." only if jim hasn't answered by then (instant answers
                        // came 0.9-2 s after the command in the Dec 6 log; the filler was noise)
  stillMs: 12000,       // "Still working on it."
  timeoutMs: 45000,     // stop waiting for a command
  slashMs: 12000,       // stop waiting for an answer to /stop or /status
  forgetMs: 120000,     // forget a command jim never logged (dropped, or jim restarted)
  phrases: DEFAULT_PHRASES,
  now: () => Date.now(),
  setTimeout: (f, ms) => setTimeout(f, ms),
  clearTimeout: id => clearTimeout(id),
  publish: (text, onSent) => {},           // to the cmd topic; call onSent() when the broker has it
  speak: (text, opts) => {},               // opts: {tag, filler, whole}
  dropSpeech: tag => {},                   // forget queued (and stop playing) speech with this tag
  add: (kind, text, meta) => {},           // kind: you | jim | sys | late
  onChange: () => {},
});

export class Flow {
  constructor(opts = {}) {
    this.o = Object.assign(defaults(), opts);
    this.seq = 0;
    this.fifo = [];        // our commands jim hasn't logged yet, oldest first
    this.pending = null;   // the one entry we're waiting on (state "live"), or null
    this.stops = [];       // /stop messages sent and not answered yet
    this.statusWait = null;
  }

  // A fixed sentence: spoken whole, so it comes straight from the pre-synthesized audio.
  say(id, opts) {
    const t = this.o.phrases[id] || DEFAULT_PHRASES[id];
    if (t) this.o.speak(t, Object.assign({ whole: true }, opts));
  }
  timer(f, ms) { return this.o.setTimeout(f, ms); }
  untimer(...ids) { for (const id of ids) if (id != null) this.o.clearTimeout(id); }

  // A plain-English command (voice or typed), or a slash command.
  command(text) {
    text = String(text || "").trim();
    if (!text) { this.say("didnt_catch"); return null; }
    if (text.startsWith("/")) return this.slash(text);
    const O = this.o;
    // Supersede: jim is still on something of ours (waiting, or given up on but not logged).
    const busy = this.fifo.some(e => e.state === "live" || e.state === "expired");
    if (this.pending) this.retire(this.pending, "superseded");
    for (const e of this.fifo) if (e.state === "expired") e.state = "superseded";
    if (busy) this.sendStop("supersede");
    const e = { id: "c" + ++this.seq, seq: this.seq, text, state: "live", heard: false, sent: false,
                sentAt: O.now(), timers: [] };
    this.fifo.push(e);
    this.pending = e;
    O.add("you", text);
    O.publish(text, () => { e.sent = true; O.onChange(); });
    if (busy) this.say("okay", { tag: e.id, filler: true });       // replacing a running command: say so now
    e.thinkTimer = this.timer(() => {
      if (this.pending === e && !e.heard) this.say("thinking", { tag: e.id, filler: true });
    }, O.thinkMs);
    e.stillTimer = this.timer(() => {
      if (this.pending === e && !e.heard) { e.still = true; this.say("still", { tag: e.id, filler: true }); O.onChange(); }
    }, O.stillMs);
    e.timers.push(e.thinkTimer, e.stillTimer, this.timer(() => this.expire(e), O.timeoutMs));
    e.forget = this.timer(() => this.remove(e), O.forgetMs);
    O.onChange();
    return e;
  }

  // Stop waiting on an entry (it stays in fifo until jim logs it, so its replies are
  // recognised as old). Its queued speech goes.
  retire(e, state) {
    this.untimer(...e.timers); e.timers = [];
    e.state = state;
    if (this.pending === e) this.pending = null;
    this.o.dropSpeech(e.id);
  }

  expire(e) {
    if (this.pending !== e) return;
    const heard = e.heard;
    this.untimer(...e.timers); e.timers = [];
    e.state = "expired";
    this.pending = null;
    if (!heard) { this.o.dropSpeech(e.id); this.say("timeout"); this.o.add("sys", `No answer from jim after ${Math.round(this.o.timeoutMs / 1000)} s.`); }
    this.o.onChange();
  }

  remove(e) {
    const i = this.fifo.indexOf(e);
    if (i >= 0) this.fifo.splice(i, 1);
    this.untimer(...e.timers, e.forget); e.timers = [];
    if (this.pending === e) { this.pending = null; this.o.onChange(); }
  }

  sendStop(kind) {
    const s = { kind, lastSeq: this.seq };
    s.timer = this.timer(() => {
      const i = this.stops.indexOf(s);
      if (i < 0) return;
      this.stops.splice(i, 1);
      if (kind === "user") { this.say("stop_timeout"); this.o.onChange(); }
    }, this.o.slashMs);
    this.stops.push(s);
    this.o.publish("/stop", () => {});
  }

  slash(text) {
    const word = text.split(/\s+/)[0].toLowerCase();
    const O = this.o;
    O.add("you", text);
    if (word === "/stop") {
      if (this.pending) this.retire(this.pending, "superseded");
      for (const e of this.fifo) if (e.state === "expired") e.state = "superseded";
      this.sendStop("user");
    } else {
      if (word === "/status") {
        if (this.statusWait) this.untimer(this.statusWait.timer);
        const w = { timer: this.timer(() => {
          if (this.statusWait === w) { this.statusWait = null; this.say("status_timeout"); O.onChange(); }
        }, O.slashMs) };
        this.statusWait = w;
      }
      O.publish(text, () => {});
    }
    O.onChange();
    return null;
  }

  // ---- messages from jim ----
  onReply(text) {
    const head = this.fifo[0];
    if (head && head.state !== "live") {
      this.o.add("late", text, "for an earlier command, not spoken");
      return;
    }
    this.o.add("jim", text);
    if (head) {
      head.heard = true;
      this.untimer(head.thinkTimer, head.stillTimer);   // no filler after an answer (the timeout stays)
      this.o.speak(text, { tag: head.id });
    } else {
      this.o.speak(text, {});                        // not ours (e.g. "queue full"): say it
    }
    this.o.onChange();
  }

  onLog(rec) {
    if (!rec || typeof rec.command !== "string") return;
    const i = this.fifo.findIndex(e => e.text === rec.command);
    const results = (rec.results || []).join("; ");
    const secs = rec.total_ms != null ? `${(rec.total_ms / 1000).toFixed(1)}s` : "";
    const line = [rec.planner, secs, results].filter(Boolean).join(" · ");
    if (i < 0) { this.o.add("sys", line); return; }   // someone else's command
    const e = this.fifo[i];
    for (const old of this.fifo.slice(0, i)) this.remove(old);   // jim is past those
    this.remove(e);
    this.o.add("sys", line);
    if (e.state === "live") {
      if (!e.heard) {
        const stopped = (rec.results || []).some(r => /stopped by \/stop/.test(r));
        this.say(rec.ok ? "done" : stopped ? "stopped" : "failed", { tag: e.id });
      }
    }
    this.o.onChange();
  }

  onStatus(text) {
    if (/^stopped\b/i.test(text)) {
      const s = this.stops.shift();
      if (s) this.untimer(s.timer);
      // Commands sent before this /stop that jim hasn't logged: the first may still be
      // running (it will log); the last N were queued and dropped without a log.
      const before = this.fifo.filter(e => e.seq <= (s ? s.lastSeq : this.seq));
      const m = text.match(/dropped (\d+)/i);
      const n = m ? Math.min(+m[1], before.length) : Math.max(0, before.length - 1);
      for (const e of before.slice(before.length - n)) this.remove(e);
      if (!s || s.kind === "user") {
        // ours from the button, or someone else's /stop (which stops our command too)
        if (this.pending) this.retire(this.pending, "superseded");
        this.o.add("jim", text, "status");
        this.say("stopped");
      } else {
        this.o.add("sys", text);
      }
    } else {
      this.o.add("jim", text, "status");
      if (this.statusWait) { this.untimer(this.statusWait.timer); this.statusWait = null; this.say("status"); }
    }
    this.o.onChange();
  }

  // For the screen: what's going on right now.
  phase() {
    const p = this.pending;
    if (!p) return { phase: "idle" };
    return { phase: p.sent ? "thinking" : "sending", text: p.text, secs: Math.floor((this.o.now() - p.sentAt) / 1000) };
  }
}

// ---- the speech queue ----------------------------------------------------------------
// synth(text) -> Promise<audio>; play(audio) -> {done: Promise, stop()}. play's done must
// always settle (index.html gives it a watchdog).
export class Speaker {
  constructor(opts = {}) {
    this.o = Object.assign({
      synth: async () => null, play: () => ({ done: Promise.resolve(), stop() {} }),
      setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: id => clearTimeout(id),
      synthTimeoutMs: 20000, onChange: () => {}, log: () => {},
    }, opts);
    this.q = []; this.cur = null; this.held = false; this.enabled = true; this.token = 0;
  }

  get speaking() { return !!this.cur; }

  say(text, opts = {}) {
    if (!this.enabled || !text) return;
    const parts = opts.whole ? [String(text).trim()] : splitSentences(text);
    if (!parts.length) return;
    if (!opts.filler) this.q = this.q.filter(i => !i.filler);     // a real answer beats "still working"
    for (const p of parts) this.q.push({ text: p, tag: opts.tag, filler: !!opts.filler });
    this.pump();
  }

  prep(item) {
    if (item && !item.audio) {
      item.audio = new Promise(ok => {
        const t = this.o.setTimeout(() => { this.o.log("synth timed out: " + item.text); ok(null); }, this.o.synthTimeoutMs);
        Promise.resolve().then(() => this.o.synth(item.text))
          .then(a => { this.o.clearTimeout(t); ok(a); },
                e => { this.o.clearTimeout(t); this.o.log("synth failed: " + e); ok(null); });
      });
    }
    return item && item.audio;
  }

  pump() {
    if (this.cur || this.held || !this.enabled || !this.q.length) return;
    const item = this.q.shift(), my = ++this.token;
    this.cur = item;
    this.prep(item);
    this.prep(this.q[0]);                 // the next sentence is made while this one plays
    this.o.onChange();
    item.audio.then(audio => {
      if (my !== this.token) return;
      if (!audio) return this.next(my);
      let h;
      try { h = this.o.play(audio); } catch (e) { this.o.log("play threw " + e); return this.next(my); }
      item.handle = h;
      this.o.log("speaking: " + item.text);
      Promise.resolve(h.done).then(() => this.next(my), () => this.next(my));
    });
  }

  next(my) {
    if (my !== this.token) return;
    this.cur = null;
    this.o.onChange();
    this.pump();
  }

  stopCurrent() {
    this.token++;
    if (this.cur && this.cur.handle) { try { this.cur.handle.stop(); } catch {} }
    this.cur = null;
  }

  // Barge-in, /stop, voice off: silent now, nothing left to say.
  stop() { this.stopCurrent(); this.q = []; this.o.onChange(); }

  drop(pred) {
    this.q = this.q.filter(i => !pred(i));
    if (this.cur && pred(this.cur)) { this.stopCurrent(); this.o.onChange(); this.pump(); }
  }

  // While the user holds the talk button nothing plays; it all waits for the release.
  hold(on) { this.held = !!on; if (!on) this.pump(); }

  setEnabled(on) { this.enabled = !!on; if (!on) this.stop(); else this.pump(); }
}

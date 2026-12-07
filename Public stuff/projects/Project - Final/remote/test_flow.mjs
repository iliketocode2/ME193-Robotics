// Tests for site/flow.js (the page's conversation logic). Run: node remote/test_flow.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Flow, Speaker, splitSentences, DEFAULT_PHRASES } from "./site/flow.js";

// ---- fake clock ----
function clock() {
  let t = 0, id = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimeout: (f, ms) => { timers.set(++id, { at: t + ms, f }); return id; },
    clearTimeout: i => timers.delete(i),
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        await flush();
        let next = null;
        for (const [i, v] of timers) if (v.at <= end && (!next || v.at < next[1].at)) next = [i, v];
        if (!next) break;
        timers.delete(next[0]); t = next[1].at; next[1].f();
        await flush();
      }
      t = end; await flush();
    },
  };
}
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

// A Flow wired to a real Speaker with fake synth (instant) and fake audio (each sentence
// plays for 1 s of fake time). Records what was published and what was heard.
function rig(extra = {}) {
  const c = clock();
  const published = [], heard = [], shown = [];
  const sp = new Speaker({
    setTimeout: c.setTimeout, clearTimeout: c.clearTimeout,
    synth: async text => ({ text }),
    play: a => {
      let stop;
      const done = new Promise(ok => { const id = c.setTimeout(() => { heard.push(a.text); ok(); }, 1000); stop = () => { c.clearTimeout(id); ok(); }; });
      return { done, stop };
    },
  });
  const flow = new Flow({
    now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout,
    publish: (text, onSent) => { published.push(text); onSent(); },
    speak: (text, opts) => sp.say(text, opts),
    dropSpeech: tag => sp.drop(i => i.tag === tag),
    add: (kind, text) => shown.push([kind, text]),
    thinkMs: 0,            // the older tests expect "Let me think." right away
    ...extra,
  });
  const log = (command, extra = {}) => flow.onLog({ command, ok: true, results: ["ok"], total_ms: 1000, ...extra });
  return { c, flow, sp, published, heard, shown, log };
}
const P = DEFAULT_PHRASES;
let n = 0;
async function test(name, f) { await f(); n++; console.log("ok -", name); }

await test("phrases.json matches DEFAULT_PHRASES", () => {
  const j = JSON.parse(readFileSync(new URL("./site/phrases.json", import.meta.url), "utf8"));
  assert.deepEqual(j, DEFAULT_PHRASES);
});

await test("splitSentences", () => {
  assert.deepEqual(splitSentences("Hi there. I'm Jim! Ready? ok"), ["Hi there.", "I'm Jim!", "Ready? ok"]);
  assert.deepEqual(splitSentences("Pin 3.3 V is 3.3 volts."), ["Pin 3.3 V is 3.3 volts."]);
  const long = "word ".repeat(80) + "end.";
  const parts = splitSentences(long);
  assert.ok(parts.length > 1 && parts.every(p => p.length <= 180));
  assert.equal(parts.join(" "), long.replace(/\s+/g, " ").trim());
  assert.deepEqual(splitSentences("  "), []);
});

await test("reply is spoken after 'Let me think', command ends once", async () => {
  const r = rig();
  r.flow.command("what is your yaw");
  assert.deepEqual(r.published, ["what is your yaw"]);
  await r.c.advance(3000);
  r.flow.onReply("My yaw is 12 degrees.");
  r.log("what is your yaw");
  await r.c.advance(5000);
  assert.deepEqual(r.heard, [P.thinking, "My yaw is 12 degrees."]);
  assert.equal(r.flow.pending, null);
  assert.equal(r.flow.fifo.length, 0);
});

await test("ok log without a reply says Done once; still-working at 12 s", async () => {
  const r = rig();
  r.flow.command("draw a heart");
  await r.c.advance(13000);
  r.log("draw a heart");
  await r.c.advance(5000);
  assert.deepEqual(r.heard, [P.thinking, P.still, P.done]);
  await r.c.advance(60000);
  assert.deepEqual(r.heard, [P.thinking, P.still, P.done]);   // no timeout note later
});

await test("failed log without a reply says it didn't work", async () => {
  const r = rig();
  r.flow.command("fly");
  r.log("fly", { ok: false, results: ["error: x"] });
  await r.c.advance(5000);
  assert.deepEqual(r.heard, [P.failed]);       // ended at once: no "Let me think" before it
});

await test("supersede: /stop then new command; old reply not spoken; new reply spoken", async () => {
  const r = rig();
  r.flow.command("tell me a long story");
  await r.c.advance(5000);
  r.flow.command("what is your yaw");
  assert.deepEqual(r.published, ["tell me a long story", "/stop", "what is your yaw"]);
  // jim: the old command gets cancelled but its reply sneaks out first
  r.flow.onReply("Once upon a time...");
  r.flow.onStatus("Stopped. Cleared the display and dropped 0 queued command(s).");
  r.log("tell me a long story", { ok: false, results: ["stopped by /stop"] });
  r.flow.onReply("My yaw is 3 degrees.");
  r.log("what is your yaw");
  await r.c.advance(10000);
  assert.deepEqual(r.heard, [P.thinking, P.okay, "My yaw is 3 degrees."]);
  assert.ok(r.shown.some(([k, t]) => k === "late" && t === "Once upon a time..."));
  assert.equal(r.flow.fifo.length, 0);
  assert.equal(r.flow.pending, null);
});

await test("supersede twice quickly: queued one dropped without a log", async () => {
  const r = rig();
  r.flow.command("A");
  r.flow.command("B");      // stop #1, B queued behind A on jim
  r.flow.command("C");      // stop #2
  assert.deepEqual(r.published, ["A", "/stop", "B", "/stop", "C"]);
  r.flow.onStatus("Stopped. Cleared the display and dropped 0 queued command(s).");   // A running
  r.flow.onStatus("Stopped. Cleared the display and dropped 1 queued command(s).");   // B dropped
  assert.deepEqual(r.flow.fifo.map(e => e.text), ["A", "C"]);
  r.flow.onReply("A says hi");          // A still finishing: not spoken
  r.log("A", { ok: false, results: ["stopped by /stop"] });
  r.flow.onReply("C says hi");
  r.log("C");
  await r.c.advance(10000);
  assert.deepEqual(r.heard.filter(h => h.includes("says")), ["C says hi"]);
  assert.equal(r.heard.filter(h => h === P.stopped).length, 0);   // supersede stops are silent
});

await test("timeout: spoken note, late reply shown not spoken, next command still supersedes", async () => {
  const r = rig();
  r.flow.command("slow thing");
  await r.c.advance(46000);
  assert.equal(r.flow.pending, null);
  assert.ok(r.heard.includes(P.timeout));
  r.flow.onReply("late answer");
  await r.c.advance(3000);
  assert.ok(!r.heard.includes("late answer"));
  r.flow.command("next");
  assert.deepEqual(r.published.slice(-2), ["/stop", "next"]);   // jim is still on "slow thing"
});

await test("timeout after a reply but no log is silent", async () => {
  const r = rig();
  r.flow.command("x");
  r.flow.onReply("answer");
  await r.c.advance(50000);
  assert.deepEqual(r.heard, ["answer"]);       // answered at once: no filler
});

await test("user /stop: says Stopped once, pending cleared, old log silent", async () => {
  const r = rig();
  r.flow.command("dance");
  r.flow.command("/stop");
  assert.equal(r.flow.pending, null);
  r.flow.onStatus("Stopped. Cleared the display and dropped 0 queued command(s).");
  r.log("dance", { ok: false, results: ["stopped by /stop"] });
  await r.c.advance(5000);
  assert.equal(r.heard.filter(h => h === P.stopped).length, 1);
  assert.ok(!r.heard.includes(P.failed) && !r.heard.includes(P.done));
});

await test("user /stop with no answer: says so after the timeout", async () => {
  const r = rig();
  r.flow.command("/stop");
  await r.c.advance(13000);
  assert.deepEqual(r.heard, [P.stop_timeout]);
});

await test("/status: short spoken note, text on screen; no answer: note", async () => {
  const r = rig();
  r.flow.command("/status");
  r.flow.onStatus("jim is running (up 1h). Now: idle.");
  await r.c.advance(3000);
  assert.deepEqual(r.heard, [P.status]);
  r.flow.command("/status");
  await r.c.advance(13000);
  assert.deepEqual(r.heard, [P.status, P.status_timeout]);
});

await test("empty command: didn't catch that; nothing published", async () => {
  const r = rig();
  r.flow.command("   ");
  await r.c.advance(2000);
  assert.deepEqual(r.published, []);
  assert.deepEqual(r.heard, [P.didnt_catch]);
});

await test("a reply drops a queued 'still working' filler", async () => {
  const r = rig();
  r.sp.hold(true);                       // user holding the button: nothing plays yet
  r.flow.command("x");
  await r.c.advance(13000);              // "Let me think", "Still working" queued
  r.flow.onReply("The answer.");
  r.sp.hold(false);
  await r.c.advance(5000);
  assert.deepEqual(r.heard, ["The answer."]);
});

await test("speaker: barge-in stops at once; multi-sentence reply plays in order", async () => {
  const r = rig();
  r.sp.say("One. Two. Three.");
  await r.c.advance(1500);
  r.sp.stop();
  await r.c.advance(5000);
  assert.deepEqual(r.heard, ["One."]);
  r.sp.say("Four. Five.");
  await r.c.advance(5000);
  assert.deepEqual(r.heard, ["One.", "Four.", "Five."]);
});

await test("speaker: synth failure or hang skips the sentence, queue continues", async () => {
  const c = clock(); const heard = [];
  const sp = new Speaker({
    setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, synthTimeoutMs: 3000,
    synth: t => t === "Bad." ? Promise.reject(new Error("x")) : t === "Hang." ? new Promise(() => {}) : Promise.resolve({ text: t }),
    play: a => { heard.push(a.text); return { done: Promise.resolve(), stop() {} }; },
  });
  sp.say("Bad. Hang. Good.");
  await c.advance(10000);
  assert.deepEqual(heard, ["Good."]);
  assert.equal(sp.speaking, false);
});

await test("speaker: next sentence is synthesized while the current one plays", async () => {
  const c = clock(); const asked = [];
  const sp = new Speaker({
    setTimeout: c.setTimeout, clearTimeout: c.clearTimeout,
    synth: async t => { asked.push(t); return { text: t }; },
    play: () => ({ done: new Promise(ok => c.setTimeout(ok, 1000)), stop() {} }),
  });
  sp.say("First. Second. Third.");
  await flush();
  assert.deepEqual(asked, ["First.", "Second."]);
});

await test("someone else's command log and stray reply", async () => {
  const r = rig();
  r.flow.onReply("hello from another client");
  r.flow.onLog({ command: "not ours", ok: true, results: [] });
  await r.c.advance(3000);
  assert.deepEqual(r.heard, ["hello from another client"]);
});

await test("instant answer: no 'Let me think' (jim answered within 2.5 s)", async () => {
  const r = rig({ thinkMs: 2500 });
  r.flow.command("what is this");
  await r.c.advance(1000);
  r.flow.onReply("That's a servo motor.");
  r.log("what is this");
  await r.c.advance(5000);
  assert.deepEqual(r.heard, ["That's a servo motor."]);
});

await test("slow answer: 'Let me think' at 2.5 s, then the reply", async () => {
  const r = rig({ thinkMs: 2500 });
  r.flow.command("show a heart then tell me the time");
  await r.c.advance(3000);
  r.flow.onReply("It's 3 pm.");
  r.log("show a heart then tell me the time");
  await r.c.advance(5000);
  assert.deepEqual(r.heard, [P.thinking, "It's 3 pm."]);
});

await test("superseding: 'Okay' at once, and the old command's filler never comes", async () => {
  const r = rig({ thinkMs: 2500 });
  r.flow.command("first slow thing");
  await r.c.advance(1000);
  r.flow.command("what is this");
  await r.c.advance(1500);              // 2.5 s after the first command: its filler must not play
  r.flow.onStatus("Stopped. Cleared the display and dropped 0 queued command(s).");
  r.log("first slow thing", { results: ["stopped by /stop"] });
  r.flow.onReply("That's a breadboard.");
  r.log("what is this");
  await r.c.advance(5000);
  assert.ok(!r.heard.includes(P.thinking), JSON.stringify(r.heard));
  assert.equal(r.heard[0], P.okay);
  assert.ok(r.heard.includes("That's a breadboard."));
});

console.log(`${n} tests passed`);

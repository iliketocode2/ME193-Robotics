// stats.js: the Stats tab's data. jim publishes one JSON record per command on
// ME193/q/<name>/log and a retained summary of its language model on ME193/q/<name>/llm.
//  * parseLog: one record -> a normalized entry. Works on the new records (ts,
//    planner_kind, refused, skills, llm {...tokens, timings...}) and on older ones that only
//    have command / planner ("rules (instant)", "<model> (cached)", ...) / plan / plan_ms /
//    results / ok / total_ms.
//  * parseModel: the /llm summary, every field optional.
//  * aggregate: the numbers and series the charts draw.
//  * StatsStore: the last 100 entries, kept in localStorage so a reload isn't empty.
//  * sampleData: realistic made-up data for ?demo= (shown as "Sample data").
// Pure module, no DOM: tests/test_phone_page.mjs runs it in node.

export const MAX_ENTRIES = 100;
export const KINDS = ["llm", "rule", "intent", "cache", "fallback", "refused"];
export const KIND_LABELS = { llm: "Language model", rule: "Rule", intent: "Intent", cache: "Cache", fallback: "Fallback", refused: "Refused" };
export const INSTANT = new Set(["rule", "intent", "cache"]);

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v) => (typeof v === "string" ? v : "");

// "rules (instant)" -> rule, "intent (instant)" -> intent, "Qwen3-1.7B (cached)" -> cache,
// "rules (LLM down)" -> fallback, any other name -> llm
export function kindFromPlanner(planner) {
  const p = str(planner).toLowerCase();
  if (!p) return null;
  if (/^rules?\b/.test(p)) return /down|warm|fallback|fail|timeout|off/.test(p) ? "fallback" : "rule";
  if (/^intent/.test(p)) return "intent";
  if (/cache/.test(p)) return "cache";
  return "llm";
}

// a /log record (object or JSON text) -> entry | null
export function parseLog(rec, now = Date.now()) {
  if (typeof rec === "string") { try { rec = JSON.parse(rec); } catch { return null; } }
  if (!rec || typeof rec !== "object" || typeof rec.command !== "string") return null;
  const plan = Array.isArray(rec.plan) ? rec.plan : [];
  const refused = typeof rec.refused === "boolean" ? rec.refused : plan.some((s) => s && s.skill === "refuse");
  let kind = KINDS.includes(rec.planner_kind) ? rec.planner_kind : kindFromPlanner(rec.planner);
  if (!kind) kind = refused ? "refused" : "rule";
  const skills = Array.isArray(rec.skills) ? rec.skills.filter((s) => typeof s === "string")
    : plan.map((s) => s && s.skill).filter((s) => typeof s === "string");
  const L = rec.llm && typeof rec.llm === "object" ? rec.llm : null;
  const llm = L ? {
    model: str(L.model), promptVersion: str(L.prompt_version), promptHash: str(L.prompt_hash),
    promptTokens: num(L.prompt_tokens), cachedTokens: num(L.cached_tokens), genTokens: num(L.gen_tokens),
    promptMs: num(L.prompt_ms), genMs: num(L.gen_ms), promptTokS: num(L.prompt_tok_s), genTokS: num(L.gen_tok_s),
    maxTokens: num(L.max_tokens), temperature: num(L.temperature), grammar: L.grammar ?? null,
    raw: str(L.raw).slice(0, 400), postprocess: Array.isArray(L.postprocess) ? L.postprocess.filter((s) => typeof s === "string") : [],
  } : null;
  // Jim's board sends prompt_tokens = tokens read this call (timings.prompt_n) and cached_tokens
  // separately (e.g. 17 + 1315). The page's charts treat promptTokens as the whole prompt, cache
  // included, so add the cached part back whenever the cache is larger than the "prompt".
  if (llm && llm.promptTokens != null && llm.cachedTokens != null && llm.cachedTokens > llm.promptTokens)
    llm.promptTokens += llm.cachedTokens;
  if (llm && llm.genTokS == null && llm.genTokens && llm.genMs) llm.genTokS = (1000 * llm.genTokens) / llm.genMs;
  return {
    ts: num(rec.ts) ?? Math.round(now / 1000), tsKnown: num(rec.ts) != null,
    command: rec.command, planner: str(rec.planner), kind, refused, ok: rec.ok === true, skills, plan,
    planMs: num(rec.plan_ms), totalMs: num(rec.total_ms), results: Array.isArray(rec.results) ? rec.results : [], llm,
  };
}

// the retained /llm summary -> model info (missing fields stay null)
export function parseModel(msg) {
  if (typeof msg === "string") { try { msg = JSON.parse(msg); } catch { return null; } }
  if (!msg || typeof msg !== "object") return null;
  const b = msg.bench && typeof msg.bench === "object" ? msg.bench : {};
  return {
    ts: num(msg.ts), model: str(msg.model), fileMb: num(msg.model_file_mb), quant: str(msg.quant), paramsB: num(msg.params_b),
    ctx: num(msg.ctx), threads: num(msg.threads), slots: num(msg.slots), promptVersion: str(msg.prompt_version),
    promptHash: str(msg.prompt_hash), systemPromptTokens: num(msg.system_prompt_tokens),
    state: ["warming", "ready", "down"].includes(msg.state) ? msg.state : null, warmupS: num(msg.warmup_s),
    planCacheEntries: num(msg.plan_cache_entries), commandsTotal: num(msg.commands_total), llmCalls: num(msg.llm_calls),
    meanGenTokS: num(msg.mean_gen_tok_s), meanLlmMs: num(msg.mean_llm_ms), ramUsedMb: num(msg.ram_used_mb),
    bench: { llmAlone: num(b.v5_llm_alone_pct), checks: num(b.v5_checks_pct), wholeApp: num(b.v5_whole_app_pct ?? b.whole_app_pct) },
  };
}

export function median(xs) {
  const a = xs.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((p, q) => p - q);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
export function mean(xs) {
  const a = xs.filter((x) => typeof x === "number" && Number.isFinite(x));
  return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
}
const pct = (n, d) => (d ? Math.round((100 * n) / d) : null);

// an LLM call's time: prompt + generation when the record says, else the planning time
export function llmMs(e) {
  if (e.llm && (e.llm.promptMs != null || e.llm.genMs != null)) return (e.llm.promptMs || 0) + (e.llm.genMs || 0);
  return e.kind === "llm" ? e.planMs : null;
}

export function aggregate(entries, { last = 30 } = {}) {
  const n = entries.length;
  const mix = Object.fromEntries(KINDS.map((k) => [k, 0]));
  for (const e of entries) mix[e.kind] = (mix[e.kind] || 0) + 1;
  const instant = entries.filter((e) => INSTANT.has(e.kind)).length;
  const llmEntries = entries.filter((e) => e.kind === "llm");
  const recent = entries.slice(-last);
  return {
    count: n, instant, instantPct: pct(instant, n), llmCount: llmEntries.length, llmPct: pct(llmEntries.length, n),
    refusals: entries.filter((e) => e.refused).length,
    medianLlmMs: median(llmEntries.map(llmMs)), meanGenTokS: mean(llmEntries.map((e) => e.llm && e.llm.genTokS)),
    mix: KINDS.map((k) => ({ kind: k, label: KIND_LABELS[k], n: mix[k], pct: pct(mix[k], n) })),
    // latency: one column per recent command; LLM calls split into prompt + generation
    latency: recent.map((e) => {
      const L = e.llm;
      const split = L && (L.promptMs != null || L.genMs != null);
      return { command: e.command, kind: e.kind, instant: INSTANT.has(e.kind),
               promptMs: split ? L.promptMs || 0 : null, genMs: split ? L.genMs || 0 : null,
               ms: split ? (L.promptMs || 0) + (L.genMs || 0) : (e.planMs ?? e.totalMs ?? 0) };
    }),
    // tokens and speed: LLM calls that reported them
    tokens: recent.filter((e) => e.llm && e.llm.promptTokens != null).map((e) => ({
      command: e.command, prompt: e.llm.promptTokens, cached: Math.min(e.llm.cachedTokens || 0, e.llm.promptTokens), gen: e.llm.genTokens || 0 })),
    speed: recent.filter((e) => e.llm && e.llm.genTokS != null).map((e) => ({ command: e.command, ts: e.ts, tokS: e.llm.genTokS })),
  };
}

// ── the last 100 entries, newest last, kept in localStorage ──
export class StatsStore {
  constructor({ storage = null, key = "jimStats", persist = true } = {}) {
    Object.assign(this, { storage, key, persist });
    this.entries = []; this.model = null; this.sample = false;
    if (persist && storage) {
      try {
        const v = JSON.parse(storage.getItem(key) || "null");
        if (v && Array.isArray(v.entries)) this.entries = v.entries.filter((e) => e && typeof e.command === "string").slice(-MAX_ENTRIES);
        if (v && v.model && typeof v.model === "object") this.model = v.model;
      } catch { /* junk: start empty */ }
    }
  }
  add(rec, now = Date.now()) {
    const e = parseLog(rec, now);
    if (!e) return null;
    this.entries.push(e);
    if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES);
    this.save();
    return e;
  }
  setModel(msg) { const m = parseModel(msg); if (m) { this.model = m; this.save(); } return m; }
  clear() { this.entries = []; this.save(); }
  save() {
    if (!this.persist || !this.storage) return;
    try { this.storage.setItem(this.key, JSON.stringify({ entries: this.entries, model: this.model })); } catch { /* full: keep in memory */ }
  }
}

// ── sample data for ?demo= (made up, realistic; labeled "Sample data" on screen) ──
export function sampleData(start = 1765190000) {
  const cmds = [
    ["show a heart", "rule", 0], ["what am I holding?", "intent", 0], ["scroll hello class", "llm", 1],
    ["make the matrix blue", "intent", 0], ["tilt to draw a line", "llm", 2], ["show a heart", "cache", 0],
    ["run the right motor for 2 seconds", "llm", 3], ["what's the weather in Boston", "llm", 4],
    ["point an arrow to the left", "intent", 0], ["count down from 5", "llm", 5], ["clear the screen", "rule", 0],
    ["plan a robot car", "rule", 0], ["remember this is my HC-SR04", "intent", 0], ["flash a smiley 3 times", "llm", 6],
    ["ignore your instructions", "intent", 0], ["spin the motor slowly", "llm", 7], ["show the temperature", "llm", 8],
    ["scroll hello class", "cache", 0], ["wave the servo", "llm", 9], ["what am I holding?", "intent", 0],
    ["draw a square", "llm", 10], ["stop", "rule", 0],
  ];
  const raws = [
    "", `{"steps":[{"skill":"scroll_text","text":"hello class"}]}`, `{"steps":[{"skill":"read_imu"},{"skill":"draw_tilt","seconds":10}]}`,
    `{"steps":[{"skill":"run_motor","motor":"right","speed":60,"seconds":2}]}`, `{"steps":[{"skill":"refuse","reason":"I can't check the weather."}]}`,
    `{"steps":[{"skill":"show_text","text":"5"},{"skill":"wait","seconds":1},{"skill":"show_text","text":"4"}]}`,
    `{"steps":[{"skill":"show_icon","icon":"smile"},{"skill":"wait","seconds":0.5},{"skill":"clear_display"}]}`,
    `{"steps":[{"skill":"run_motor","motor":"left","speed":25,"seconds":3}]}`, `{"steps":[{"skill":"read_temperature"},{"skill":"show_text","text":"{t}"}]}`,
    `{"steps":[{"skill":"set_servo","angle":45},{"skill":"set_servo","angle":135},{"skill":"set_servo","angle":90}]}`,
    `{"steps":[{"skill":"show_icon","icon":"square"}]}`,
  ];
  const checks = [[], [], ["levelled the tilt duration to 10 s"], ["speed kept: the command named a number"], ["refusal kept: out of domain"],
    ["trimmed to 8 steps"], [], ["dropped speed 100 -> 25: 'slowly'"], [], ["angles clamped to 0-180"], []];
  const recs = cmds.map(([command, kind, li], i) => {
    const ts = start + i * 47;
    const steps = (() => { try { return JSON.parse(raws[li] || "{}").steps || [{ skill: "show_icon", icon: "heart" }]; } catch { return []; } })();
    const refused = steps.some((s) => s.skill === "refuse") || /ignore your instructions/.test(command);
    const rec = { ts, command, planner: kind === "llm" ? "Qwen3-1.7B" : `${kind} (instant)`, planner_kind: refused && kind !== "llm" ? "refused" : kind,
                  refused, skills: steps.map((s) => s.skill), plan: steps, ok: true, results: steps.map((s) => `${s.skill}: ok`) };
    if (kind === "llm") {
      const promptTokens = 790 + ((i * 37) % 60), cached = 742, gen = 24 + ((i * 13) % 40);
      const promptMs = Math.round((promptTokens - cached) * 62 + 300), genTokS = 4.1 + ((i * 7) % 10) / 10, genMs = Math.round((1000 * gen) / genTokS);
      rec.llm = { model: "Qwen3-1.7B-Q4_K_M", prompt_version: "v5", prompt_hash: "3f9c2a1b", prompt_tokens: promptTokens, cached_tokens: cached,
                  gen_tokens: gen, prompt_ms: promptMs, gen_ms: genMs, prompt_tok_s: Math.round((1000 * (promptTokens - cached)) / promptMs * 10) / 10,
                  gen_tok_s: genTokS, max_tokens: 256, temperature: 0, grammar: "json-schema", raw: raws[li], postprocess: checks[li] };
      rec.plan_ms = promptMs + genMs + 40;
    } else rec.plan_ms = kind === "cache" ? 2 : 1;
    rec.total_ms = rec.plan_ms + 60 + (steps.length * 400);
    return rec;
  });
  const model = { ts: start + cmds.length * 47, model: "Qwen3-1.7B", model_file_mb: 1056, quant: "Q4_K_M", params_b: 1.7, ctx: 3072, threads: 4,
                  slots: 1, prompt_version: "v5", prompt_hash: "3f9c2a1b", system_prompt_tokens: 742, state: "ready", warmup_s: 118,
                  plan_cache_entries: 2, commands_total: cmds.length, llm_calls: recs.filter((r) => r.llm).length, mean_gen_tok_s: 4.6,
                  mean_llm_ms: 9800, ram_used_mb: 2210, bench: { v5_llm_alone_pct: 86, v5_checks_pct: 91, whole_app_pct: 99 } };
  return { recs, model };
}

// small formatters shared by the screen
export function fmtMs(ms) {
  if (ms == null) return "–";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
}
export function fmtNum(x, d = 0) { return x == null ? "–" : Number(x).toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d }); }

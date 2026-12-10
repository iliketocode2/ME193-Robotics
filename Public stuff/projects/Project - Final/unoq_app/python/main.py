"""jim: an UNO Q that takes plain-English commands over MQTT.

  ws://test.mosquitto.org:8080
  ME193/q/will/cmd      commands in (plain English, or /status /stop /help /planner /robot)
  ME193/q/will/reply    answers when a command doesn't name its own topic
  ME193/q/will/status   slash-command answers (/status also goes to /reply, and
                        to a topic you name: "/status fred")
  ME193/q/will/log      one JSON record per command (plan, results, timings, LLM stats)
  ME193/q/will/llm      retained JSON: the model, its state and running averages
  ME193/q/will/online   retained "online" / "offline" (MQTT last will)
  ME193/q/will/eye/req  jim -> phone camera (Jim Remote): "what do you see?" (encrypted)
  ME193/q/will/eye/res  phone camera -> jim: the answer (encrypted; see phone_vision.py)

A command goes into a queue. The worker thread turns it into a plan
(planner.py: LLM with a JSON grammar, or regex rules if the LLM server is
down or PLANNER_MODE = "rules"), checks it (planner.validate), and runs it
(skills.py). Slash commands are answered straight from the MQTT thread so
/status and /stop work even while the model is busy.
"""

import json
import os
import queue
import re
import secrets
import threading
import time
import uuid

import numpy as np
import paho.mqtt.client as mqtt
from arduino.app_utils import App, Bridge, Frame

import ask_server
import matrix
import planner
from imu import Imu
from phone_vision import PhoneVision
from skills import Cancelled, Executor, PartsStore, SkillError, describe

# --- configuration -------------------------------------------------------------
NAME = "will"
BOARD = "jim"
BROKER = "test.mosquitto.org"
PORT = 8080                                   # MQTT over websockets
TOPIC_CMD = f"ME193/q/{NAME}/cmd"
TOPIC_REPLY = f"ME193/q/{NAME}/reply"
TOPIC_STATUS = f"ME193/q/{NAME}/status"
TOPIC_LOG = f"ME193/q/{NAME}/log"
TOPIC_ONLINE = f"ME193/q/{NAME}/online"
TOPIC_EYE_REQ = f"ME193/q/{NAME}/eye/req"     # requests to the phone camera
TOPIC_EYE_RES = f"ME193/q/{NAME}/eye/res"     # its answers
TOPIC_PLAN = f"ME193/q/{NAME}/plan"           # build plans (JSON) for the phone page
TOPIC_LLM = f"ME193/q/{NAME}/llm"             # retained LLM telemetry for the phone page
LEGO_BRIDGE_PORT = 8092                       # unoq_app/host/lego_bridge.py on jim's Linux side
PLANNER_MODE = "llm"          # "llm" (falls back to rules if the server is down) or "rules"
MAX_COMMAND_CHARS = 500
MAX_QUEUE = 5
FPS = 15                      # LED matrix refresh rate while scrolling

START = time.monotonic()

# --- LED matrix ------------------------------------------------------------------


class Display:
    """Holds what the matrix should show; loop() pushes frames to the sketch."""

    def __init__(self):
        self._lock = threading.Lock()
        self._scene = None            # TextScene, an 8x13 array, or None (blank)
        self._t0 = time.monotonic()
        self._last_sent = None
        self._last_error_log = 0.0
        self.description = "blank"

    def show(self, scene):
        with self._lock:
            self._scene = scene
            self._t0 = time.monotonic()
            self.description = (f"text {scene.text!r}" if isinstance(scene, matrix.TextScene)
                                else "icon")

    def clear(self):
        with self._lock:
            self._scene = None
            self.description = "blank"

    def frame(self):
        with self._lock:
            scene, t = self._scene, time.monotonic() - self._t0
        if scene is None:
            return matrix.blank()
        if isinstance(scene, matrix.TextScene):
            return scene.frame(t)
        return scene

    def push(self):
        f = self.frame()
        if self._last_sent is not None and np.array_equal(f, self._last_sent):
            return
        try:
            Bridge.call("draw", Frame(f).to_board_bytes())
        except Exception as e:
            # The sketch is restarting or the Bridge timed out: keep the loop
            # alive and try again next frame (_last_sent unchanged). Log at
            # most every 10 s, not 15 times a second.
            now = time.monotonic()
            if now - self._last_error_log > 10:
                self._last_error_log = now
                print(f"[matrix] draw failed: {e!r}", flush=True)
            return
        self._last_sent = f.copy()


display = Display()
imu = Imu()
Bridge.provide("imu_batch", imu.on_batch)
Bridge.provide("imu_status", imu.on_status)

# --- MQTT ------------------------------------------------------------------------

client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2,
                     client_id=f"{BOARD}-{uuid.uuid4().hex[:8]}",
                     transport="websockets")
client.will_set(TOPIC_ONLINE, "offline", qos=1, retain=True)
client.reconnect_delay_set(min_delay=1, max_delay=30)
mqtt_connected = threading.Event()


capture = {"waiter": None}   # the /ask request waiting on the command now running, if any


def publish(topic, text, qos=1, capture_it=True):
    """capture_it=False: not part of the running command's answer (a /status
    asked meanwhile, a "busy" sent from the MQTT thread)."""
    info = client.publish(topic, text, qos=qos)
    print(f"[mqtt] -> {topic}: {text}", flush=True)
    w = capture["waiter"]
    if capture_it and w is not None and topic not in NOT_SPOKEN:
        w.add(text)                # what the Shortcut will read aloud
    return info


def reply(text, topics=(), capture_it=True):
    """text to the reply topic and to every topic the command named
    (planner.named_topics has already dropped the forbidden ones).
    Only the first copy is captured for /ask: one sentence fanned out to two
    topics is said once, while two real publishes of the same text are both said."""
    for i, t in enumerate([TOPIC_REPLY] + [t for t in topics if t != TOPIC_REPLY]):
        publish(t, text, capture_it=capture_it and i == 0)


# --- planner + worker ------------------------------------------------------------

llm = planner.LLMPlanner()
rules = planner.RulePlanner()
# Plans the LLM already made, kept across restarts in the app's data folder.
_DATA = "/app/data" if os.path.isdir("/app") else os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data")
os.makedirs(_DATA, exist_ok=True)
plan_cache = planner.PlanCache(os.path.join(_DATA, "plan_cache.json"))
mode = PLANNER_MODE
commands = queue.Queue(maxsize=MAX_QUEUE)   # items: (epoch when received, text)
# /stop bumps the epoch and sets the current cancel event, then swaps in a
# fresh one. Anything tagged with an older epoch is dropped or abandoned.
stop_lock = threading.Lock()
epoch = 0
cancel_event = threading.Event()
state = {"doing": "idle", "since": time.monotonic(), "last": "nothing yet", "done": 0}
state_lock = threading.Lock()
FORBIDDEN_TOPICS = {TOPIC_CMD, TOPIC_STATUS, TOPIC_LOG, TOPIC_ONLINE, TOPIC_EYE_REQ, TOPIC_EYE_RES, TOPIC_PLAN, TOPIC_LLM}
# Never read aloud by /ask (Siri): logs, status, and the build plan JSON for the phone page.
NOT_SPOKEN = {TOPIC_LOG, TOPIC_ONLINE, TOPIC_STATUS, TOPIC_PLAN, TOPIC_EYE_REQ, TOPIC_EYE_RES, TOPIC_LLM}

# --- the phone camera ----------------------------------------------------------------
# jim's camera is the phone running Jim Remote (phone_vision.py). They talk
# through the public broker, so every message is encrypted with a key
# derived from this shared secret (eye_crypto.py). The secret lives only on
# the board (data/ survives deploys and is not in git); the page asks for it
# once and keeps it in the phone's browser. It never goes over MQTT.
CAM_KEY_FILE = os.path.join(_DATA, "cam_key.txt")


def load_cam_key():
    """The key, or None (phone camera disabled) if the file can't be read or made."""
    try:
        try:
            with open(CAM_KEY_FILE) as f:
                key = f.read().strip()
            if key:
                return key
        except FileNotFoundError:
            pass
        key = secrets.token_urlsafe(9)
        fd = os.open(CAM_KEY_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(key + "\n")
        print(f"[cam] made a new camera key in {CAM_KEY_FILE}", flush=True)
        return key
    except OSError as e:
        print(f"[cam] no camera key ({e!r}); the phone camera is disabled", flush=True)
        return None


CAM_KEY = load_cam_key()


def publish_eye(topic, payload):
    """Sealed bytes to the phone. Not publish(): an /ask caller must not hear them."""
    client.publish(topic, payload, qos=0)
    print(f"[eye] -> {topic} ({len(payload)} bytes)", flush=True)


phone = PhoneVision(publish_eye, TOPIC_EYE_REQ, TOPIC_EYE_RES, CAM_KEY)

try:
    import web_lookup
    web = web_lookup.WebLookup(_DATA)    # "look it up": the phone's photo, named by a web search
except Exception as e:                   # missing module/package: everything else still works
    print(f"[web] lookup disabled: {e!r}", flush=True)
    web = None

def _host_url(port):
    """jim's Linux side as seen from this container (where llama-server also runs)."""
    from urllib.parse import urlparse
    return f"http://{urlparse(planner.default_llm_url()).hostname}:{port}"


try:
    import hardware
    hw = hardware.HardwareHub(bridge_call=lambda m, *a: Bridge.call(m, *a, timeout=3),
                              lego_url=_host_url(LEGO_BRIDGE_PORT),
                              config_path=os.path.join(_DATA, "hardware.json"))
except Exception as e:                   # no module / bad config: motors become build plans
    print(f"[hw] motors disabled: {e!r}", flush=True)
    hw = None

try:
    import build_plans
except Exception as e:
    print(f"[build] build plans disabled: {e!r}", flush=True)
    build_plans = None

# What the user SAID they have ("I also have resistors and batteries"): data/inventory.json.
parts_store = PartsStore(os.path.join(_DATA, "inventory.json"))
executor = Executor(display, imu, publish, lambda: status_text(), TOPIC_REPLY, phone, web,
                    hardware=hw, builder=build_plans, plan_topic=TOPIC_PLAN, parts=parts_store)
executor.reply_fn = reply          # a refusal's fan-out to named topics is said once by /ask
LAST_PLAN_FILE = os.path.join(_DATA, "last_plan.json")   # the newest design; /robot use activates it
executor.last_plan_path = LAST_PLAN_FILE


def set_doing(text):
    with state_lock:
        state["doing"] = text
        state["since"] = time.monotonic()


def ask_llm(command, cancel):
    """llm.plan() in a helper thread so /stop doesn't have to wait for the
    model to finish (llama-server finishes that request on its own)."""
    box = {}

    def call():
        try:
            box["result"] = llm.plan(command, cancel=cancel)   # streamed: /stop ends the generation too
        except Exception as e:
            box["error"] = e

    t = threading.Thread(target=call, daemon=True)
    t.start()
    while t.is_alive():
        if cancel.wait(0.1):
            raise Cancelled()
    if isinstance(box.get("error"), planner.PlanCancelled):
        raise Cancelled()
    if "error" in box:
        raise box["error"]
    return box["result"]


def make_plan(command, cancel):
    """Returns (steps, planner_name, info). Fastest first:
    1. strict rules: quoted text on the matrix, "send ... message \"...\"",
       clear the screen. They either understand every word or pass (~1 ms).
    2. intents: whole everyday commands (planner.intent_plan), ~1 ms.
    3. the plan cache: the LLM's plan for a command it has seen before (~0 ms).
    4. the LLM (~18 s), whose good plans go into the cache.
    5. all the rules, only when the LLM server is off (or /planner rules)."""
    asked = executor.take_question()      # did jim just ask "What is it?" (read once, whatever answers)
    plan, info = rules.plan(command, strict=True)
    try:
        steps = planner.validate(plan, FORBIDDEN_TOPICS)
        if steps[0]["skill"] != "refuse":
            return steps, "rules (instant)", info
    except planner.PlanError:
        pass
    # 2. intents: the everyday spoken commands, whole ("what am I holding?",
    #    "this is a ...", "run the right motor"), instantly instead of ~20 s.
    plan = planner.intent_plan(command, asked, robot=robot_active(), suggested=executor.has_suggestion())
    if plan is not None:
        try:
            steps = planner.validate(plan, FORBIDDEN_TOPICS)
        except planner.PlanError as e:
            return [{"skill": "refuse", "reason": str(e)}], "intent (instant)", {"ms": 0}
        if plan.get("rest"):
            # "I have a battery now, show a heart on the matrix": the parts are recorded by the
            # intent, and the request after them is planned like any command (rules, cache, LLM).
            more, used, info = make_plan(plan["rest"], cancel)
            return steps + more, f"{used} + intent (instant)", info
        return steps, "intent (instant)", {"ms": 0}
    if mode == "llm":
        if llm.model:
            plan_cache.use(f"{llm.model}|{planner.prompt_tag(llm.prompt_version)}")
        cached = plan_cache.get(command) if plan_cache.tag else None
        if cached is not None:
            # Re-check a remembered plan with today's rules (forbidden topics,
            # icons, limits may have changed, or the cache file was edited).
            # A plan that fails is forgotten and the LLM plans it again.
            # postprocess() too, so a plan cached before a grounding check existed
            # (motor/servo words, distances, servo angles) is held to it.
            try:
                plan, guarded = planner.postprocess({"steps": cached}, command, llm.prompt_version)
                steps = planner.validate(plan, FORBIDDEN_TOPICS)
                if guarded or steps[0]["skill"] == "refuse":
                    raise planner.PlanError("; ".join(s.get("reason", "") for s in steps))
                return steps, f"{llm.name} (cached)", {"ms": 0}
            except planner.PlanError as e:
                print(f"[cache] dropping remembered plan for {command!r}: {e}", flush=True)
                plan_cache.drop(command)
        if llm_warm.is_set():
            set_doing(f"thinking about {command!r} with {llm.model}")
            info = {}
            plan_trace["llm"] = True
            try:
                plan, info = ask_llm(command, cancel)
                steps = planner.validate(plan, FORBIDDEN_TOPICS)
                model = llm.model     # read once: llm_watch can set it to None at any moment
                if steps[0]["skill"] != "refuse" and model and not info.get("guarded"):
                    # Only plans that ran into no refusal are remembered, so
                    # asking again after a "can't" gets a fresh try.
                    plan_cache.use(f"{model}|{planner.prompt_tag(llm.prompt_version)}")
                    plan_cache.put(command, steps)
                return steps, llm.name, info
            except planner.PlanError as e:
                # A plan jim can't carry out (unknown icon, 5-minute wait...): say why.
                # Keep the model's timings for /log (planner attaches them to the error).
                if not info and isinstance(getattr(e, "info", None), dict):
                    info = e.info
                elif info:
                    info = dict(info, postprocess=list(info.get("postprocess") or []) + ["validate:refuse"])
                return [{"skill": "refuse", "reason": str(e)}], llm.name, info
            except OSError as e:
                print(f"[llm] request failed: {e}; using rules", flush=True)
        elif llm.healthy():
            # Up but still warming. The loose rules would get commands like
            # "show a check mark" wrong (typing the words), so wait for the model.
            return [{"skill": "refuse", "reason": "my language model is still warming up; try again "
                     "in a minute (commands with quoted text, like type \"Hi\" on the matrix, work now)."}], rules.name, info
        else:
            print("[llm] offline; using rules", flush=True)
    plan, info = rules.plan(command)
    try:
        steps = planner.validate(plan, FORBIDDEN_TOPICS)
    except planner.PlanError as e:
        steps = [{"skill": "refuse", "reason": str(e)}]
    return steps, rules.name, info


# --- LLM telemetry (ME193/q/will/log fields and the retained ME193/q/will/llm) -------
# Everything here is bookkeeping on data the planner already has: no extra
# llama-server calls per command, and nothing that can raise into the worker.

MODEL_DEFAULT = "Qwen3-1.7B-Q4_K_M"
LLM_THREADS, LLM_CTX_DEFAULT, LLM_SLOTS_DEFAULT = 4, 3072, 1     # llm/llama-server.service flags
MODEL_FILE_MB = {"Qwen3-1.7B-Q4_K_M": 1056}                     # summary_grammar_v5.json file_mb
BENCH_DEFAULT = {"v5_llm_alone_pct": 86, "v5_checks_pct": 91, "whole_app_pct": 99}   # README, run 6
TELEMETRY_MIN_S = 30          # counters republish at most this often
# info keys that are only for the "llm" block, not the record's top level
_LLM_ONLY = ("ms", "raw", "cached_tokens", "prompt_tok_s", "gen_tok_s", "max_tokens", "temperature",
             "grammar", "postprocess", "prompt_version")
plan_trace = {"llm": False}   # make_plan sets "llm" when it asks the model (worker thread only)


def _num(x, cast=float, nd=None):
    try:
        v = cast(x)
        return round(v, nd) if nd is not None else v
    except (TypeError, ValueError):
        return None


def planner_kind(used, steps, llm_called=False):
    """The /log "planner" string -> rule | intent | cache | llm | fallback | refused."""
    u = (used or "").lower()
    if "(cached)" in u:
        return "cache"
    if u.startswith("llm"):
        return "llm"
    if u.startswith("rules (instant)"):
        return "rule"
    if u.startswith("intent"):
        return "intent"
    if not u:
        return "llm" if llm_called else "fallback"
    refused = bool(steps) and isinstance(steps[0], dict) and steps[0].get("skill") == "refuse"
    return "refused" if refused else "fallback"


def llm_block(info, model=None):
    """The record's "llm" object from planner.LLMPlanner.plan()'s info, or None
    if the model wasn't called (or answered nothing we can measure)."""
    if not isinstance(info, dict) or ("raw" not in info and info.get("gen_tokens") is None):
        return None
    version = info.get("prompt_version") or llm.prompt_version
    prompt_ms, gen_ms = _num(info.get("prompt_ms"), float, 1), _num(info.get("gen_ms"), float, 1)
    p_n, g_n = _num(info.get("prompt_tokens"), int), _num(info.get("gen_tokens"), int)
    p_s, g_s = _num(info.get("prompt_tok_s"), float, 2), _num(info.get("gen_tok_s"), float, 2)
    if p_s is None and p_n and prompt_ms:
        p_s = round(p_n * 1000 / prompt_ms, 2)
    if g_s is None and g_n and gen_ms:
        g_s = round(g_n * 1000 / gen_ms, 2)
    temp = info.get("temperature", planner.LLM_TEMPERATURE)
    return {"model": model or llm.model or MODEL_DEFAULT, "prompt_version": version,
            "prompt_hash": planner.prompt_tag(version).rsplit("-", 1)[-1],
            "prompt_tokens": p_n, "cached_tokens": _num(info.get("cached_tokens"), int),
            "gen_tokens": g_n, "prompt_ms": prompt_ms, "gen_ms": gen_ms,
            "prompt_tok_s": p_s, "gen_tok_s": g_s,
            "max_tokens": _num(info.get("max_tokens", planner.LLM_MAX_TOKENS), int),
            "temperature": _num(temp, float),
            "grammar": bool(info.get("grammar", llm.use_grammar)),
            "raw": str(info.get("raw") or "")[:400],
            "postprocess": [str(n)[:40] for n in (info.get("postprocess") or [])]}


def add_telemetry(record, steps, used, info, llm_called=False):
    """The contract's extra /log fields, added in place."""
    steps = steps if isinstance(steps, list) else []
    kind = planner_kind(used, steps, llm_called)
    record["planner_kind"] = kind
    record["llm"] = llm_block(info) if kind == "llm" else None
    # Any refusal counts: "I have a breadboard, send hello to <cmd topic>" is [update_inventory, refuse].
    record["refused"] = any(isinstance(s, dict) and s.get("skill") == "refuse" for s in steps)
    record["skills"] = [s.get("skill") for s in steps if isinstance(s, dict)]
    return record


def ram_used_mb(path="/proc/meminfo"):
    """MemTotal - MemAvailable in MB, or None (not Linux)."""
    try:
        vals = {}
        with open(path) as f:
            for line in f:
                k, _, v = line.partition(":")
                vals[k.strip()] = int(v.split()[0])
        return (vals["MemTotal"] - vals["MemAvailable"]) // 1024
    except (OSError, KeyError, ValueError, IndexError):
        return None


def load_bench(path=None):
    """v5 benchmark percentages: the LLM-alone figure from summary_grammar_v5.json
    when the file is here (it's in the repo, not in the app on the board), the
    rescored ones from the README."""
    out = dict(BENCH_DEFAULT)
    path = path or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "llm", "bench",
                                "results", "summary_grammar_v5.json")
    try:
        with open(path, encoding="utf-8") as f:
            rows = json.load(f)
        row = next(r for r in rows if r.get("prompt") == "v5" and r.get("grammar"))
        out["v5_llm_alone_pct"] = int(row["correct_pct"])
    except Exception:
        pass
    return out


def model_facts(model, props=None):
    """file size, quantization and size in billions from the model's name (and /props)."""
    model = model or MODEL_DEFAULT
    props = props or {}
    mb = MODEL_FILE_MB.get(model)
    path = props.get("model_path") or ""
    try:
        if path and os.path.isfile(path):      # only true when the app runs next to the model file
            mb = round(os.path.getsize(path) / 1e6)
    except OSError:
        pass
    q = re.search(r"(?:^|[-_.])(I?Q\d+_[A-Z0-9]+(?:_[A-Z0-9]+)?|BF16|F16|F32)(?:$|[-_.])", model, re.I)
    b = re.search(r"(?:^|[-_])(\d+(?:\.\d+)?)[bB](?:$|[-_.])", model)
    return {"model_file_mb": mb, "quant": q.group(1).upper() if q else "Q4_K_M",
            "params_b": float(b.group(1)) if b else 1.7}


class LlmTelemetry:
    """State for the retained ME193/q/will/llm message. Thread-safe; publish_fn
    is paho's publish (non-blocking: it only queues the message)."""

    def __init__(self, publish_fn, clock=time.monotonic, min_interval=TELEMETRY_MIN_S):
        self._publish_fn = publish_fn
        self._clock = clock
        self.min_interval = min_interval
        self._lock = threading.Lock()
        self.state = "down"
        self.model = None
        self.props = {}
        self.warmup_s = None
        self.system_prompt_tokens = None
        self.commands_total = 0
        self.llm_calls = 0
        self._gen_tok_s = []      # (sum, n) would do; a list keeps it simple and small enough
        self._llm_ms = []
        self.dirty = False
        self.last_publish = None
        self.bench = load_bench()

    def on_command(self, record):
        with self._lock:
            self.commands_total += 1
            block = record.get("llm")
            if block:
                self.llm_calls += 1
                if block.get("gen_tok_s") is not None:
                    self._gen_tok_s = (self._gen_tok_s + [block["gen_tok_s"]])[-500:]
                if record.get("plan_ms") is not None:
                    self._llm_ms = (self._llm_ms + [record["plan_ms"]])[-500:]
            self.dirty = True

    def set_state(self, state, model=None, props=None, warmup_s=None, system_prompt_tokens=None):
        """warming / ready / down: published at once (not throttled)."""
        with self._lock:
            self.state = state
            if model:
                self.model = model
            if props:
                self.props = props
            if warmup_s is not None:
                self.warmup_s = round(warmup_s, 1)
            if system_prompt_tokens is not None:
                self.system_prompt_tokens = system_prompt_tokens
        self.publish()

    def snapshot(self):
        with self._lock:
            props = self.props or {}
            dgs = props.get("default_generation_settings") or {}
            ctx = _num(dgs.get("n_ctx") or props.get("n_ctx"), int) or LLM_CTX_DEFAULT
            slots = _num(props.get("total_slots"), int) or LLM_SLOTS_DEFAULT
            model = self.model or MODEL_DEFAULT
            out = {"ts": round(time.time(), 3), "model": model}
            out.update(model_facts(model, props))
            out.update({
                "ctx": ctx, "threads": LLM_THREADS, "slots": slots,
                "prompt_version": llm.prompt_version,
                "prompt_hash": planner.prompt_tag(llm.prompt_version).rsplit("-", 1)[-1],
                "system_prompt_tokens": self.system_prompt_tokens,
                "state": self.state, "warmup_s": self.warmup_s,
                "plan_cache_entries": len(plan_cache.plans),
                "commands_total": self.commands_total, "llm_calls": self.llm_calls,
                "mean_gen_tok_s": (round(sum(self._gen_tok_s) / len(self._gen_tok_s), 2)
                                   if self._gen_tok_s else None),
                "mean_llm_ms": round(sum(self._llm_ms) / len(self._llm_ms)) if self._llm_ms else None,
                "ram_used_mb": ram_used_mb(),
                "bench": dict(self.bench)})
            return out

    def publish(self):
        try:
            text = json.dumps(self.snapshot())
            with self._lock:
                self.dirty = False
                self.last_publish = self._clock()
            self._publish_fn(TOPIC_LLM, text, qos=0, retain=True)
        except Exception as e:      # telemetry never breaks a command
            print(f"[llm] telemetry publish failed: {e!r}", flush=True)

    def tick(self):
        """Republish changed counters, at most every min_interval seconds."""
        with self._lock:
            due = self.dirty and (self.last_publish is None
                                  or self._clock() - self.last_publish >= self.min_interval)
        if due:
            self.publish()


telemetry = LlmTelemetry(lambda *a, **kw: client.publish(*a, **kw))


llm_warm = threading.Event()
llm_up = threading.Event()    # last health check, so /status never blocks the MQTT thread on HTTP


def llm_watch():
    """Whenever llama-server (re)appears, send it one throwaway command so
    the long, fixed system prompt is processed and cached before a real
    command arrives (that first pass takes ~0.5-2 min on the A53 cores)."""
    was_up = None                 # None: first check, so "down" is published at startup too
    while True:
        up = llm.healthy()   # never raises
        if up:
            llm_up.set()
        else:
            llm_up.clear()
        if up and not was_up:
            print(f"[llm] {llm.model} is up; warming the prompt cache", flush=True)
            telemetry.set_state("warming", model=llm.model, props=llm.props)
            t0 = time.monotonic()
            try:
                # The first pass over the whole prompt can take minutes on
                # these cores, far longer than a normal command's timeout.
                _, winfo = llm.plan("clear the screen", timeout=600)
                llm_warm.set()
                print(f"[llm] warm after {time.monotonic() - t0:.0f}s", flush=True)
                # The warm-up prompt is the whole system prompt + examples + 3 words.
                n = (winfo.get("prompt_tokens") or 0) + (winfo.get("cached_tokens") or 0)
                telemetry.set_state("ready", warmup_s=time.monotonic() - t0,
                                    system_prompt_tokens=n or None)
            except Exception as e:
                print(f"[llm] warm-up failed: {e}", flush=True)
                up = False
        if not up:
            llm_warm.clear()
            llm.model = None          # the model may be different when it comes back
            if telemetry.state != "down" or was_up is None:
                telemetry.set_state("down")
        was_up = up
        telemetry.tick()
        time.sleep(10)


def worker():
    while True:
        my_epoch, command, waiter = commands.get()
        with stop_lock:
            if my_epoch != epoch:
                if waiter:
                    waiter.finish("Stopped before I started.")
                continue          # arrived before a /stop: dropped
            cancel = cancel_event  # /stop will set exactly this event
        capture["waiter"] = waiter
        t0 = time.monotonic()
        record = {"command": command}
        topics = planner.named_topics(command, (), FORBIDDEN_TOPICS)   # until there's a plan
        steps, used, info = None, None, {}
        plan_trace["llm"] = False
        try:
            steps, used, info = make_plan(command, cancel)
            topics = planner.named_topics(command, steps, FORBIDDEN_TOPICS)
            record.update(planner=used, plan=steps,
                          plan_ms=round(info.get("ms", 0)),
                          **{k: v for k, v in info.items() if k not in _LLM_ONLY})
            print(f"[plan] {used}: {[describe(s) for s in steps]}", flush=True)
            set_doing(f"running {command!r}")
            record["results"] = executor.run(steps, cancel, topics)
            record["ok"] = True
        except Cancelled:
            # /stop already cleared the matrix; clear again in case a step
            # drew in the instant between the /stop and noticing it.
            display.clear()
            record["results"] = ["stopped by /stop"]
            record["ok"] = False
            if waiter:
                waiter.add("Stopped.")
        except SkillError as e:   # e.g. "I can't see the part: the phone camera is off ..."
            record["results"] = [f"couldn't: {e}"]
            record["ok"] = False
            reply(f"Sorry, {str(e).rstrip('.')}.", topics)
        except Exception as e:  # never let one bad command kill the worker
            record["results"] = [f"error: {e}"]
            record["ok"] = False
            reply(f"Something went wrong running {command!r}: {e}", topics)
        record["total_ms"] = round((time.monotonic() - t0) * 1000)
        record["ts"] = round(time.time(), 3)
        try:
            add_telemetry(record, steps, used, info, plan_trace["llm"])
        except Exception as e:    # never let telemetry cost a command its log
            print(f"[llm] telemetry failed: {e!r}", flush=True)
        publish(TOPIC_LOG, json.dumps(record))
        telemetry.on_command(record)
        telemetry.tick()
        with state_lock:
            state["last"] = f"{command!r} -> {'; '.join(record['results'])} ({record['total_ms']} ms)"
            state["done"] += 1
        capture["waiter"] = None
        if waiter:
            waiter.finish()
        set_doing("idle")


# --- slash commands --------------------------------------------------------------


def uptime():
    s = int(time.monotonic() - START)
    return f"{s // 3600}h{s % 3600 // 60:02d}m{s % 60:02d}s"


def status_text():
    with state_lock:
        doing, since, last, done = state["doing"], state["since"], state["last"], state["done"]
    if doing != "idle":
        doing = f"{doing} ({time.monotonic() - since:.1f}s so far"
        if executor.current != "idle":
            doing += f", {executor.current}"
        doing += ")"
    if not llm_up.is_set():
        llm_state = "offline, using rules"
    elif not llm_warm.is_set():
        llm_state = f"{llm.model} warming up"
    else:
        llm_state = f"{llm.model} ready, {len(plan_cache.plans)} plans remembered"
    return (f"{BOARD} is running (up {uptime()}). Now: {doing}. "
            f"Queue: {commands.qsize()}. Commands done: {done}. Last: {last}. "
            f"Planner: {mode} (LLM {llm_state}). Display: {display.description}. "
            f"{imu.describe()}. {phone.describe()}. Inventory: {len(parts_store)} part(s) you told me about. "
            f"{web.describe() if web else 'Web lookup: not installed'}. "
            f"Motors: {_hw_describe()}.")


def _hw_describe():
    if hw is None:
        return "not installed"
    try:
        return hw.describe()
    except Exception as e:
        return f"unknown ({e.__class__.__name__})"


HELP = (f"Send plain English to {TOPIC_CMD}, e.g. 'Type \"Hi\" on the LED matrix and then send back "
        f"on MQTT on topic {NAME} message \"I am done\"' or 'what is your yaw? reply on topic {NAME}'. "
        f"Skills: {', '.join(planner.SKILLS)}. Live values: "
        f"{', '.join('{' + p + '}' for p in planner.PLACEHOLDERS)}. "
        f"Slash commands: /status, /stop, /help, /planner llm|rules, /cache (or /cache clear), "
        f"/robot (use | off | run <behavior> [seconds] | rtt | raw A0-A5). "
        f"Replies go to {TOPIC_REPLY}, and also to a topic you name; slash commands answer on {TOPIC_STATUS} "
        f"(/status also on {TOPIC_REPLY}; '/status fred' sends it to fred too).")


def stop_everything():
    global epoch, cancel_event
    with stop_lock:
        epoch += 1
        cancel_event.set()
        cancel_event = threading.Event()
    dropped = 0
    while True:
        try:
            _, _, w = commands.get_nowait()
            if w:
                w.finish("Stopped before I started.")
            dropped += 1
        except queue.Empty:
            break
    display.clear()
    if hw is not None:
        hw.stop_all()                     # never raises; motors stop even mid-command
    return dropped


def handle_slash(text):
    """Answers on the status topic, and returns the answer (for /ask)."""
    global mode
    word, _, arg = text.partition(" ")
    word = word.lower()
    also = []                         # /status: more topics than TOPIC_STATUS
    if word == "/status":
        out = status_text()
        also = [TOPIC_REPLY]
        if arg.strip():
            try:
                t = planner.clean_topic(arg.strip(), FORBIDDEN_TOPICS)
                if t and t not in also:
                    also.append(t)
            except planner.PlanError as e:
                out += f" (Not sent to {arg.strip()!r}: {e}.)"
    elif word == "/stop":
        dropped = stop_everything()
        out = f"Stopped. Cleared the display and dropped {dropped} queued command(s)."
    elif word == "/help":
        out = HELP
    elif word == "/planner" and arg.strip().lower() in ("llm", "rules"):
        mode = arg.strip().lower()
        out = f"Planner is now {mode}."
    elif word == "/robot":
        out = robot_command(arg)
    elif word == "/cache":
        if arg.strip().lower() == "clear":
            out = f"Forgot {plan_cache.clear()} remembered plan(s)."
        else:
            out = (f"I remember {len(plan_cache.plans)} plan(s) and reused them "
                   f"{plan_cache.hits} time(s) since starting. '/cache clear' forgets them.")
    else:
        out = f"Unknown command {word}. Try /help."
    publish(TOPIC_STATUS, out)
    for t in also:
        # Not captured: this answer goes back to its own /ask caller as the
        # return value, and mustn't be read aloud in a running command's answer.
        publish(t, out, capture_it=False)
    return out


def robot_active():
    """A composed robot is active (/robot use): only then do robot phrases skip the LLM."""
    rt = getattr(hw, "runtime", None) if hw is not None else None
    return bool(rt is not None and rt.loaded)


def robot_command(arg):
    """/robot: the composed robot (plan G3). Answered on the MQTT thread, so nothing here blocks
    for long; a behavior run is queued like a spoken command ("robot follow_line for 10 seconds").
      /robot               what's active and what to say
      /robot use           activate the last design (data/last_plan.json): "I wired it like that"
      /robot off           stop it and forget it
      /robot run X [s]     run behavior X (follow_line, avoid, sweep, track, look, pose, pick_place,
                           water_check, soil) for s seconds
      /robot rtt           Bridge round trip, median and 95th percentile (board session, G-D12)
      /robot raw A2        one raw analog reading (calibration)
      /robot debug on|off  board session only: allow /robot call for 10 minutes
      /robot call F a b    one raw robot-function call that skips the Python checks ("beat 12" feeds
                           the dead-man for 12 s)
    Everything that talks to the sketch is queued for the worker, so /stop never waits behind it."""
    words = arg.strip().split()
    sub = words[0].lower() if words else ""
    if hw is None:
        return "My motor controller isn't available, so I can't run a robot."
    try:
        if sub in ("", "status"):
            return hw.robot_status()
        if sub == "use":
            try:
                with open(LAST_PLAN_FILE, encoding="utf-8") as f:
                    plan = json.load(f)
            except (OSError, ValueError):
                return ("I haven't designed a robot yet. Ask me something like: how do I build a robot "
                        "that follows a line. Then build it and send /robot use.")
            return hw.use_robot(plan)
        if sub == "off":
            return hw.robot_off()
        if sub == "run" and len(words) >= 2:
            if not robot_active():
                return hw.robot_status()
            secs = f" for {words[2]} seconds" if len(words) >= 3 and re.fullmatch(r"\d+(?:\.\d+)?", words[2]) else ""
            text = f"robot {words[1].lower()}{secs}"
        elif sub == "rtt":
            text = "robot rtt"
        elif sub == "raw" and len(words) == 2:
            text = f"robot raw {words[1].lower()}"
        elif sub == "debug" and len(words) == 2 and words[1].lower() in ("on", "off"):
            return hw.robot_debug(words[1].lower() == "on")
        elif sub == "call" and len(words) >= 2:
            if not hw.debug_active():
                return "Debug calls are off. Send /robot debug on first (board testing only)."
            text = "robot call " + " ".join(w.lower() for w in words[1:])
        else:
            text = None
        if text:
            queued = enqueue(text)
            return queued if isinstance(queued, str) else f"Queued: {text}."
    except Exception as e:           # HardwareError and anything the Bridge raises: say it
        return str(e) or e.__class__.__name__
    return "Try /robot, /robot use, /robot off, /robot run follow_line 10, or /robot rtt."


def on_connect(client, userdata, flags, reason_code, properties):
    print(f"[mqtt] connected ({reason_code}); listening on {TOPIC_CMD}", flush=True)
    client.subscribe(TOPIC_CMD, qos=0)
    client.subscribe(TOPIC_EYE_RES, qos=0)
    client.publish(TOPIC_ONLINE, "online", qos=1, retain=True)
    telemetry.publish()           # retained, so a phone that opens later still gets it
    mqtt_connected.set()


def on_disconnect(client, userdata, flags, reason_code, properties):
    mqtt_connected.clear()
    print(f"[mqtt] disconnected ({reason_code})", flush=True)


def on_message(client, userdata, msg):
    # An exception escaping a paho callback ends paho's network thread for
    # good, and /status and /stop with it. Nothing gets out of here.
    try:
        handle_message(msg)
    except Exception as e:
        print(f"[mqtt] error handling {msg.topic}: {e!r}", flush=True)
        try:
            publish(TOPIC_STATUS, f"Error handling that message: {e}")
        except Exception:
            pass


def handle_message(msg):
    if msg.retain:
        return  # a stale command someone left on the broker, not a new one
    if msg.topic == TOPIC_EYE_RES:
        phone.on_response(msg.payload)   # binary and encrypted: not text
        return
    text = msg.payload.decode("utf-8", errors="replace").strip()
    print(f"[mqtt] <- {msg.topic}: {text}", flush=True)
    if not text:
        return
    if text.startswith("/") or planner.is_stop(text):
        handle_slash(text if text.startswith("/") else "/stop")   # "stop" works like /stop: at once
        return
    if len(text) > MAX_COMMAND_CHARS:
        reply(f"That command is too long ({len(text)} characters, max {MAX_COMMAND_CHARS}).",
              planner.named_topics(text, (), FORBIDDEN_TOPICS), capture_it=False)
        return
    enqueue(text)


def enqueue(text, waiter=None):
    """Queue a command (from MQTT, or from /ask with a waiter). Returns the
    waiter, or the sentence to say if the queue is full."""
    try:
        commands.put_nowait((epoch, text, waiter))
        return waiter
    except queue.Full:
        msg = f"I'm busy with {commands.qsize()} commands already; try again soon."
        # An /ask caller gets msg as the return value, so it isn't captured.
        reply(msg, planner.named_topics(text, (), FORBIDDEN_TOPICS), capture_it=False)
        return msg


def ask_submit(text):
    print(f"[ask] <- {text}", flush=True)
    return enqueue(text, ask_server.Waiter())


client.on_connect = on_connect
client.on_disconnect = on_disconnect
client.on_message = on_message
client.connect_async(BROKER, PORT, keepalive=30)
client.loop_start()
threading.Thread(target=worker, daemon=True, name="worker").start()
try:
    ask_server.start(ask_submit, handle_slash)
except OSError as e:          # port taken: MQTT still works without it
    print(f"[ask] not started: {e}", flush=True)
threading.Thread(target=llm_watch, daemon=True, name="llm_watch").start()

# Boot sign: a check mark until the first command arrives.
display.show(matrix.icon_frame("check"))
print(f"[{BOARD}] started; planner mode {mode}; LLM at {llm.url} "
      f"({'up' if llm.healthy() else 'not reachable yet'})", flush=True)


def loop():
    display.push()
    time.sleep(1.0 / FPS)


App.run(user_loop=loop)

"""jim: an UNO Q that takes plain-English commands over MQTT.

  ws://test.mosquitto.org:8080
  ME193/q/will/cmd      commands in (plain English, or /status /stop /help /planner)
  ME193/q/will/reply    answers when a command doesn't name its own topic
  ME193/q/will/status   /status answers
  ME193/q/will/log      one JSON record per command (plan, results, timings)
  ME193/q/will/online   retained "online" / "offline" (MQTT last will)

A command goes into a queue. The worker thread turns it into a plan
(planner.py: LLM with a JSON grammar, or regex rules if the LLM server is
down or PLANNER_MODE = "rules"), checks it (planner.validate), and runs it
(skills.py). Slash commands are answered straight from the MQTT thread so
/status and /stop work even while the model is busy.
"""

import hashlib
import hmac
import json
import os
import queue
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
from skills import Cancelled, Executor, SkillError, describe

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
TOPIC_CAM = f"ME193/q/{NAME}/cam"              # JPEG frames, only while someone is watching
TOPIC_CAM_WATCH = f"ME193/q/{NAME}/cam/watch"  # the Jim Remote page sends a signed "on" every few seconds
TOPIC_CAM_INFO = f"ME193/q/{NAME}/cam/info"    # why there are no frames (no camera, ...)
CAM_WATCH_S = 15              # keep streaming this long after the last "on"
CAM_FPS = 3                   # small and slow: it goes through a public broker
CAM_W, CAM_H, CAM_QUALITY = 320, 240, 60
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
        Bridge.call("draw", Frame(f).to_board_bytes())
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


def publish(topic, text, qos=1):
    info = client.publish(topic, text, qos=qos)
    print(f"[mqtt] -> {topic}: {text}", flush=True)
    w = capture["waiter"]
    if w is not None and topic not in (TOPIC_LOG, TOPIC_ONLINE, TOPIC_STATUS):
        w.add(text)                # what the Shortcut will read aloud
    return info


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
FORBIDDEN_TOPICS = {TOPIC_CMD, TOPIC_STATUS, TOPIC_LOG, TOPIC_ONLINE, TOPIC_CAM, TOPIC_CAM_WATCH, TOPIC_CAM_INFO}

try:
    import vision as vision_mod
    vision = vision_mod.PartVision()      # the model itself loads in the background (below)
except Exception as e:                   # missing assets/packages: everything else still works
    print(f"[vision] disabled: {e!r}", flush=True)
    vision = None

executor = Executor(display, imu, publish, lambda: status_text(), TOPIC_REPLY, vision)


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
            box["result"] = llm.plan(command)
        except Exception as e:
            box["error"] = e

    t = threading.Thread(target=call, daemon=True)
    t.start()
    while t.is_alive():
        if cancel.wait(0.1):
            raise Cancelled()
    if "error" in box:
        raise box["error"]
    return box["result"]


def make_plan(command, cancel):
    """Returns (steps, planner_name, info). Fastest first:
    1. strict rules: quoted text on the matrix, "send ... message \"...\"",
       clear the screen. They either understand every word or pass (~1 ms).
    2. the plan cache: the LLM's plan for a command it has seen before (~0 ms).
    3. the LLM (~18 s), whose good plans go into the cache.
    4. all the rules, only when the LLM server is off (or /planner rules)."""
    plan, info = rules.plan(command, strict=True)
    try:
        steps = planner.validate(plan, FORBIDDEN_TOPICS)
        if steps[0]["skill"] != "refuse":
            return steps, "rules (instant)", info
    except planner.PlanError:
        pass
    if mode == "llm":
        if llm.model:
            plan_cache.use(f"{llm.model}|{llm.prompt_version}")
        cached = plan_cache.get(command) if plan_cache.tag else None
        if cached is not None:
            return cached, f"{llm.name} (cached)", {"ms": 0}
        if llm_warm.is_set():
            set_doing(f"thinking about {command!r} with {llm.model}")
            info = {}
            try:
                plan, info = ask_llm(command, cancel)
                steps = planner.validate(plan, FORBIDDEN_TOPICS)
                model = llm.model     # read once: llm_watch can set it to None at any moment
                if steps[0]["skill"] != "refuse" and model:
                    # Only plans that ran into no refusal are remembered, so
                    # asking again after a "can't" gets a fresh try.
                    plan_cache.use(f"{model}|{llm.prompt_version}")
                    plan_cache.put(command, steps)
                return steps, llm.name, info
            except planner.PlanError as e:
                # A plan jim can't carry out (unknown icon, 5-minute wait...): say why.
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


llm_warm = threading.Event()
llm_up = threading.Event()    # last health check, so /status never blocks the MQTT thread on HTTP


def llm_watch():
    """Whenever llama-server (re)appears, send it one throwaway command so
    the long, fixed system prompt is processed and cached before a real
    command arrives (that first pass takes ~0.5-2 min on the A53 cores)."""
    was_up = False
    while True:
        up = llm.healthy()   # never raises
        if up:
            llm_up.set()
        else:
            llm_up.clear()
        if up and not was_up:
            print(f"[llm] {llm.model} is up; warming the prompt cache", flush=True)
            t0 = time.monotonic()
            try:
                # The first pass over the whole prompt can take minutes on
                # these cores, far longer than a normal command's timeout.
                llm.plan("clear the screen", timeout=600)
                llm_warm.set()
                print(f"[llm] warm after {time.monotonic() - t0:.0f}s", flush=True)
            except Exception as e:
                print(f"[llm] warm-up failed: {e}", flush=True)
                up = False
        if not up:
            llm_warm.clear()
            llm.model = None          # the model may be different when it comes back
        was_up = up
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
        try:
            steps, used, info = make_plan(command, cancel)
            record.update(planner=used, plan=steps,
                          plan_ms=round(info.get("ms", 0)),
                          **{k: v for k, v in info.items() if k not in ("ms", "raw")})
            print(f"[plan] {used}: {[describe(s) for s in steps]}", flush=True)
            set_doing(f"running {command!r}")
            record["results"] = executor.run(steps, cancel)
            record["ok"] = True
        except Cancelled:
            # /stop already cleared the matrix, but a step that was mid-look
            # (identify() can't be interrupted) may have drawn after that.
            display.clear()
            record["results"] = ["stopped by /stop"]
            record["ok"] = False
            if waiter:
                waiter.add("Stopped.")
        except SkillError as e:   # e.g. "I can't see the part: no camera is connected"
            record["results"] = [f"couldn't: {e}"]
            record["ok"] = False
            publish(TOPIC_REPLY, f"Sorry, {e}.")
        except Exception as e:  # never let one bad command kill the worker
            record["results"] = [f"error: {e}"]
            record["ok"] = False
            publish(TOPIC_REPLY, f"Something went wrong running {command!r}: {e}")
        record["total_ms"] = round((time.monotonic() - t0) * 1000)
        publish(TOPIC_LOG, json.dumps(record))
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
            f"{imu.describe()}. {vision.describe() if vision else 'Vision disabled'}.")


HELP = (f"Send plain English to {TOPIC_CMD}, e.g. 'Type \"Hi\" on the LED matrix and then send back "
        f"on MQTT on topic {NAME} message \"I am done\"' or 'what is your yaw? reply on topic {NAME}'. "
        f"Skills: {', '.join(planner.SKILLS)}. Live values: "
        f"{', '.join('{' + p + '}' for p in planner.PLACEHOLDERS)}. "
        f"Slash commands: /status, /stop, /help, /planner llm|rules, /cache (or /cache clear). "
        f"Replies go to {TOPIC_REPLY} unless you name a topic; /status goes to {TOPIC_STATUS}.")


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
    return dropped


def handle_slash(text):
    """Answers on the status topic, and returns the answer (for /ask)."""
    global mode
    word, _, arg = text.partition(" ")
    word = word.lower()
    if word == "/status":
        out = status_text()
    elif word == "/stop":
        dropped = stop_everything()
        out = f"Stopped. Cleared the display and dropped {dropped} queued command(s)."
    elif word == "/help":
        out = HELP
    elif word == "/planner" and arg.strip().lower() in ("llm", "rules"):
        mode = arg.strip().lower()
        out = f"Planner is now {mode}."
    elif word == "/cache":
        if arg.strip().lower() == "clear":
            out = f"Forgot {plan_cache.clear()} remembered plan(s)."
        else:
            out = (f"I remember {len(plan_cache.plans)} plan(s) and reused them "
                   f"{plan_cache.hits} time(s) since starting. '/cache clear' forgets them.")
    else:
        out = f"Unknown command {word}. Try /help."
    publish(TOPIC_STATUS, out)
    return out


def on_connect(client, userdata, flags, reason_code, properties):
    print(f"[mqtt] connected ({reason_code}); listening on {TOPIC_CMD}", flush=True)
    client.subscribe(TOPIC_CMD, qos=0)
    client.subscribe(TOPIC_CAM_WATCH, qos=0)
    client.publish(TOPIC_ONLINE, "online", qos=1, retain=True)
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
    if msg.topic == TOPIC_CAM_WATCH:
        cam_watch(msg.payload)
        return
    text = msg.payload.decode("utf-8", errors="replace").strip()
    print(f"[mqtt] <- {msg.topic}: {text}", flush=True)
    if not text:
        return
    if text.startswith("/"):
        handle_slash(text)
        return
    if len(text) > MAX_COMMAND_CHARS:
        publish(TOPIC_REPLY, f"That command is too long ({len(text)} characters, max {MAX_COMMAND_CHARS}).")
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
        publish(TOPIC_REPLY, msg)
        return msg


def ask_submit(text):
    print(f"[ask] <- {text}", flush=True)
    return enqueue(text, ask_server.Waiter())


# --- video feed (for the Jim Remote page) and the photo collector ---------------------

cam = {"until": 0.0, "seen": {}, "last_reject": 0.0}   # seen: {t: monotonic when accepted}

# The watch topic is on a public broker, so "turn the camera on" has to be
# signed. The key lives only on the board (data/ survives deploys and is not
# in git); the page asks for it once and keeps it in the phone's browser.
# A watch message is "<ms since 1970>.<hex HMAC-SHA256(key, 'watch:<ms>')>".
# The key itself never goes over MQTT. A message is accepted once, and only
# within CAM_CLOCK_SLACK_S of the board's clock, so a recorded one is useless
# a couple of minutes later (even across a restart, when the seen-set is empty).
CAM_KEY_FILE = os.path.join(_DATA, "cam_key.txt")
CAM_CLOCK_SLACK_S = 120       # phone and board clocks (both on NTP) may disagree by this much


def load_cam_key():
    """The key, or None (camera feed disabled) if the file can't be read or made."""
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
        print(f"[cam] no camera key ({e!r}); the camera feed is disabled", flush=True)
        return None


CAM_KEY = load_cam_key()


def cam_watch(payload):
    def reject(why):
        print(f"[cam] watch refused: {why}", flush=True)
        if time.monotonic() - cam["last_reject"] > 5:          # don't let anyone flood cam/info
            cam["last_reject"] = time.monotonic()
            client.publish(TOPIC_CAM_INFO, f"camera refused: {why}", qos=0)

    if CAM_KEY is None:
        return reject("the camera feed is disabled on jim (no key file)")
    try:
        t_text, _, sig = payload.decode("ascii").strip().partition(".")
        t = int(t_text)
    except (UnicodeDecodeError, ValueError):
        return reject("the camera key is missing (old page?)")
    want = hmac.new(CAM_KEY.encode(), f"watch:{t}".encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig.lower(), want):
        return reject("wrong camera key")
    now = time.monotonic()
    seen = cam["seen"]
    for old in [k for k, at in seen.items() if now - at > 2 * CAM_CLOCK_SLACK_S]:
        del seen[old]                     # too old to pass the clock check anyway
    if t in seen:
        return reject("replayed message")
    if abs(t / 1000 - time.time()) > CAM_CLOCK_SLACK_S:
        return reject(f"the phone's clock and mine disagree by more than {CAM_CLOCK_SLACK_S} s")
    seen[t] = now
    cam["until"] = now + CAM_WATCH_S


def cam_stream():
    """While the page's camera panel is open, publish small JPEG frames. Uses the
    same camera owner as "what am I holding?", so they never fight over the camera."""
    import cv2
    last_info = 0.0
    while True:
        if vision is None or time.monotonic() > cam["until"] or not mqtt_connected.is_set():
            time.sleep(0.3)
            continue
        t = time.monotonic()
        try:
            frame = vision.camera.latest_bgr()
            small = cv2.resize(frame, (CAM_W, CAM_H), interpolation=cv2.INTER_AREA)
            ok, jpg = cv2.imencode(".jpg", small, [cv2.IMWRITE_JPEG_QUALITY, CAM_QUALITY])
            if ok:
                client.publish(TOPIC_CAM, jpg.tobytes(), qos=0)
        except Exception as e:                    # NoCamera, unplugged mid-stream, ...
            if time.monotonic() - last_info > 2:
                client.publish(TOPIC_CAM_INFO, str(e), qos=0)
                last_info = time.monotonic()
        time.sleep(max(0.0, 1.0 / CAM_FPS - (time.monotonic() - t)))


def snap_route(q):
    label = (q.get("label") or "").strip()
    if vision is None:
        return 503, {"error": "vision is disabled"}
    if not label:
        return 400, {"error": "add ?label=..."}
    try:
        return 200, vision.collect(label)
    except Exception as e:
        return 503, {"error": str(e)}


def labels_route(q):
    if vision is None:
        return 503, {"error": "vision is disabled"}
    return 200, {"labels": vision.labels, "ready": vision.ready(), "status": vision.status}


client.on_connect = on_connect
client.on_disconnect = on_disconnect
client.on_message = on_message
client.connect_async(BROKER, PORT, keepalive=30)
client.loop_start()
threading.Thread(target=worker, daemon=True, name="worker").start()
try:
    ask_server.start(ask_submit, handle_slash, routes={"/snap": snap_route, "/labels": labels_route})
except OSError as e:          # port taken: MQTT still works without it
    print(f"[ask] not started: {e}", flush=True)
threading.Thread(target=llm_watch, daemon=True, name="llm_watch").start()
if vision:
    threading.Thread(target=vision.load, daemon=True, name="vision_load").start()
    threading.Thread(target=cam_stream, daemon=True, name="cam_stream").start()

# Boot sign: a check mark until the first command arrives.
display.show(matrix.icon_frame("check"))
print(f"[{BOARD}] started; planner mode {mode}; LLM at {llm.url} "
      f"({'up' if llm.healthy() else 'not reachable yet'})", flush=True)


def loop():
    display.push()
    time.sleep(1.0 / FPS)


App.run(user_loop=loop)

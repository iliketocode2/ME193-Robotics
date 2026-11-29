"""Laptop-side checks for the parts of jim that don't need the board or a model.

    my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_offline.py"

Covers the rule planner (milestone 1), plan validation, and the executor
with a fake display / IMU / MQTT.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "unoq_app" / "python"))

import matrix  # noqa: E402
import planner  # noqa: E402
from skills import Executor  # noqa: E402

FAILS = 0


def check(name, got, want):
    global FAILS
    ok = got == want
    FAILS += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name}")
    if not ok:
        print(f"     got:  {got}\n     want: {want}")


# --- rule planner ---------------------------------------------------------------
rp = planner.RulePlanner()
CASES = [
    ('Type "Hi" on the LED matrix and then send back on MQTT on topic fred message "I am done"',
     [{"skill": "show_text", "text": "Hi"},
      {"skill": "send_message", "topic": "fred", "message": "I am done"}]),
    ("write Hi on the LED matrix and then tell me over MQTT that it is done",
     [{"skill": "show_text", "text": "Hi"},
      {"skill": "send_message", "topic": "", "message": "I am done"}]),
    ("Type “Hello world” on the LED matrix",
     [{"skill": "show_text", "text": "Hello world"}]),
    ('send to topic ME193/q/fred/reply message "ready"',
     [{"skill": "send_message", "topic": "ME193/q/fred/reply", "message": "ready"}]),
    ("clear the matrix and let me know when you're done",
     [{"skill": "clear_display"},
      {"skill": "send_message", "topic": "", "message": "I am done"}]),
]
for cmd, want in CASES:
    plan, _ = rp.plan(cmd)
    check(f"rules: {cmd[:60]}", planner.validate(plan, {"ME193/q/will/cmd"}), want)

plan, _ = rp.plan("make me a sandwich")
check("rules: unknown command refuses", plan["steps"][0]["skill"], "refuse")

# Review finding: rules used to do the part they understood and drop the rest.
for cmd in ['Type "Hi" on the LED matrix and then spin the motor',
            'write "OK" on the screen and then tell me the weather on topic fred']:
    plan, _ = rp.plan(cmd)
    check(f"rules: half-understood command refuses: {cmd[:45]}", plan["steps"][0]["skill"], "refuse")

# --- validation -------------------------------------------------------------------
for bad, why in [
    ({"steps": [{"skill": "launch_rocket"}]}, "unknown skill"),
    ({"steps": [{"skill": "send_message", "topic": "ME193/#", "message": "x"}]}, "wildcard topic"),
    ({"steps": [{"skill": "send_message", "topic": "ME193/q/will/cmd", "message": "x"}]}, "own cmd topic"),
    ({"steps": [{"skill": "send_message", "topic": "ME193/q/fred/cmd", "message": "x"}]}, "another bot's cmd topic"),
    ({"steps": [{"skill": "send_message", "topic": "ME193/q/will/online", "message": "offline"}]}, "own system topic"),
    ({"steps": [{"skill": "wait", "seconds": 999}]}, "long wait"),
    ({"steps": []}, "empty plan"),
    ({"steps": [{"skill": "show_icon", "icon": "dragon"}]}, "unknown icon"),
]:
    try:
        planner.validate(bad, {"ME193/q/will/cmd", "ME193/q/will/online"})
        check(f"validate rejects {why}", "accepted", "PlanError")
    except planner.PlanError:
        check(f"validate rejects {why}", "PlanError", "PlanError")

check("validate: refuse wins over other steps",
      planner.validate({"steps": [{"skill": "show_text", "text": "Hi"},
                                  {"skill": "refuse", "reason": "no motors"}]}),
      [{"skill": "refuse", "reason": "no motors"}])

# --- schema is valid JSON schema-ish and lists every skill -------------------------
check("schema skills", planner.SKILLS,
      ["show_text", "show_icon", "clear_display", "reset_yaw", "wait", "send_message",
       "remember_part", "forget_part", "refuse"])


# --- placeholder repair (v3) ---------------------------------------------------------
check("repair: bare 'temperature' -> live value",
      planner.repair_placeholders({"steps": [{"skill": "send_message", "topic": "fred", "message": "temperature"}]},
                                  "tell me the temperature on topic fred")["steps"][0]["message"], "{temperature}")
check("repair: quoted word stays literal",
      planner.repair_placeholders({"steps": [{"skill": "show_text", "text": "yaw"}]},
                                  'show the word "yaw" on the matrix')["steps"][0]["text"], "yaw")
check("repair: normal text untouched",
      planner.repair_placeholders({"steps": [{"skill": "show_text", "text": "Hi"}]}, "type Hi")["steps"][0]["text"], "Hi")
check("schema v3 lets the model name an icon we don't have (validate refuses it)",
      "enum" in planner.PLAN_SCHEMAS["v3"]["properties"]["steps"]["items"]["anyOf"][1]["properties"]["icon"], False)

# --- executor with fakes -------------------------------------------------------------
class FakeDisplay:
    def __init__(self):
        self.shown = []

    def show(self, scene):
        self.shown.append(scene.text if isinstance(scene, matrix.TextScene) else "icon")

    def clear(self):
        self.shown.append("clear")


class FakeImu:
    def __init__(self, snap):
        self.snap = snap

    def snapshot(self):
        return self.snap

    def reset_yaw(self):
        pass


sent = []
disp = FakeDisplay()
ex = Executor(disp, FakeImu({"yaw": 12.5, "pitch": 1.0, "roll": -2.0, "temperature": 24.1,
                             "accel": "a", "gyro": "g", "calibrated": True}),
              lambda t, m: sent.append((t, m)), lambda: "fine", "ME193/q/will/reply")
ex.run([{"skill": "show_text", "text": "Hi"},
        {"skill": "send_message", "topic": "fred", "message": "I am done"}])
check("executor: shows Hi then replies on fred", (disp.shown, sent),
      (["Hi"], [("fred", "I am done")]))

sent.clear()
ex.run([{"skill": "send_message", "topic": "", "message": "yaw {yaw}, temp {temperature}, {bogus}"}])
check("executor: unknown value -> one honest sentence", sent,
      [("ME193/q/will/reply", "I can't read bogus: I have no such sensor.")])
sent.clear()
ex.run([{"skill": "send_message", "topic": "", "message": "yaw {yaw}, temp {temperature}"}])
check("executor: fills live values, default topic", sent,
      [("ME193/q/will/reply", "yaw 12.5, temp 24.1")])

sent.clear()
ex_no_imu = Executor(disp, FakeImu(None), lambda t, m: sent.append((t, m)), lambda: "fine", "r")
ex_no_imu.run([{"skill": "send_message", "topic": "", "message": "yaw is {yaw}"}])
check("executor: no IMU -> says so instead of a made-up number", sent,
      [("r", "I can't read yaw: no IMU is connected.")])

sent.clear()
ex_cal = Executor(disp, FakeImu({"yaw": 0.0, "calibrated": False}), lambda t, m: sent.append((t, m)),
                  lambda: "fine", "r")
ex_cal.run([{"skill": "send_message", "topic": "", "message": "yaw {yaw}"}])
check("executor: yaw before calibration is refused, not 0.0", "calibrating" in sent[0][1], True)

# Review finding: {status} expanded after the length check -> minutes of scrolling.
disp.shown.clear()
ex_long = Executor(disp, FakeImu(None), lambda t, m: None, lambda: "x" * 900, "r")
import skills  # noqa: E402
skills.matrix.TextScene.SCROLL_COLS_PER_S = 1e6   # don't actually wait in the test
ex_long.run([{"skill": "show_text", "text": "{status}"}])
check("executor: filled text is capped", len(disp.shown[-1]) <= skills.MAX_SHOWN_TEXT, True)

# /stop: an already-set cancel event stops the plan before the first step.
import threading  # noqa: E402
ev = threading.Event()
ev.set()
disp.shown.clear()
try:
    ex.run([{"skill": "show_text", "text": "never"}], ev)
    check("executor: pre-set cancel stops the plan", "ran", "Cancelled")
except skills.Cancelled:
    check("executor: pre-set cancel stops the plan", disp.shown, [])

# --- vision skills with a fake PartVision ------------------------------------------------
import vision as vision_mod  # noqa: E402  (needs numpy only at import time)


class FakeVision:
    def __init__(self, result=None, error=None):
        self.result, self.error, self.taught = result, error, []

    def identify(self):
        if self.error:
            raise self.error
        return self.result

    def remember(self, name):
        if self.error:
            raise self.error
        self.taught.append(name)
        return 4

    def forget(self, name):
        return 4 if name in self.taught else 0

    def known_parts(self):
        return sorted(set(self.taught))


def run_with(vis, steps):
    out = []
    Executor(disp, FakeImu(None), lambda t, m: out.append(m), lambda: "fine", "r", vis).run(steps)
    return out


ask = [{"skill": "send_message", "topic": "", "message": "That is {part}."}]
check("vision: sure -> names it with an article",
      run_with(FakeVision({"sure": True, "label": "ESP32 board", "guesses": ["ESP32 board"]}), ask),
      ["That is an ESP32 board."])
got = run_with(FakeVision({"sure": False, "label": "IMU board", "guesses": ["IMU board", "ESP32 board"]}), ask)
check("vision: unsure -> asks with its two guesses instead of guessing",
      got[0].startswith("I'm not sure. It looks like an IMU board or an ESP32 board. What is it?"), True)
check("vision: no camera -> says so",
      run_with(FakeVision(error=vision_mod.NoCamera("no camera is connected")), ask),
      ["I can't read part: no camera is connected."])
check("vision: no vision model at all -> says so",
      run_with(None, ask), ["I can't read part: my vision model isn't available."])
fv = FakeVision()
check("vision: remember_part confirms out loud",
      run_with(fv, [{"skill": "remember_part", "name": "HC-SR04 sensor"}]),
      ["Got it: that's an HC-SR04 sensor. I have 4 photo(s) of it now."])
check("vision: {known_parts} lists taught parts",
      run_with(fv, [{"skill": "send_message", "topic": "", "message": "I know: {known_parts}"}]),
      ["I know: HC-SR04 sensor"])
try:
    run_with(FakeVision(error=vision_mod.NoCamera("no camera is connected")),
             [{"skill": "remember_part", "name": "servo"}])
    check("vision: remember with no camera raises SkillError", "no error", "SkillError")
except skills.SkillError as e:
    check("vision: remember with no camera raises SkillError", str(e), "I can't see the part: no camera is connected")
check("vision: camera picker skips the board's video encoder/decoder",
      all("venus" not in n for n in map(str, vision_mod._video_numbers())), True)
check("planner v4: name cleanup",
      planner.validate({"steps": [{"skill": "remember_part", "name": ' "servo motor". '}]}),
      [{"skill": "remember_part", "name": "servo motor"}])
check("planner: v1-v3 prompts unchanged by the v4 live values",
      "{part}" in planner.SYSTEM_PROMPT_V2 or "{part}" in planner.SYSTEM_PROMPT_V1, False)

# v4 benchmark case 31: a part name the user never said must not be stored.
try:
    planner.check_names_grounded({"steps": [{"skill": "remember_part", "name": "HC-SR04 sensor"}]},
                                 "turn on the camera and take a picture")
    check("grounding: invented part name refused", "accepted", "PlanError")
except planner.PlanError:
    check("grounding: invented part name refused", "PlanError", "PlanError")
for cmd, name in [("remember this as my ESP32-C5", "my ESP32-C5"), ("it's a LEGO color sensor", "LEGO color sensor"),
                  ("this is a servo motor, remember it", "servo motor")]:
    try:
        planner.check_names_grounded({"steps": [{"skill": "remember_part", "name": name}]}, cmd)
        check(f"grounding: real name kept ({name})", "accepted", "accepted")
    except planner.PlanError as e:
        check(f"grounding: real name kept ({name})", str(e), "accepted")

# --- /ask endpoint (for the iOS Shortcut), real HTTP on localhost with a fake jim ---------
import json as _json  # noqa: E402
import urllib.request  # noqa: E402

import ask_server  # noqa: E402


def fake_submit(text):
    if text == "busy please":
        return "I'm busy with 5 commands already; try again soon."
    w = ask_server.Waiter()

    def run():
        w.add(f"You said {text}.")
        w.finish()
    threading.Timer(0.2, run).start()
    return w


srv = ask_server.start(fake_submit, lambda t: f"status for {t}", port=0,
                       routes={"/labels": lambda q: (200, {"labels": ["servo motor"]}),
                               "/snap": lambda q: (200, {"top3": [q.get("label")]}) if q.get("label")
                               else (400, {"error": "add ?label=..."})})
base = f"http://127.0.0.1:{srv.server_address[1]}"


def http(path, body=None, ctype="text/plain"):
    req = urllib.request.Request(base + path, data=body.encode() if body else None,
                                 headers={"Content-Type": ctype})
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()


check("ask: GET waits for the command and returns what jim said",
      http("/ask?text=what%20am%20I%20holding"), (200, "You said what am I holding."))
check("ask: POST JSON works (what the Shortcut sends)",
      http("/ask", _json.dumps({"text": "hi"}), "application/json"), (200, "You said hi."))
check("ask: slash commands answer straight away", http("/ask?text=/status"), (200, "status for /status"))
check("ask: empty -> 'didn't catch that'", http("/ask?text="), (400, "I didn't catch that. Try again."))
check("ask: full queue -> says so", http("/ask?text=busy%20please"),
      (200, "I'm busy with 5 commands already; try again soon."))
check("ask: health", http("/health"), (200, "ok"))
check("ask: extra route /labels (JSON)", http("/labels"), (200, '{"labels": ["servo motor"]}'))
check("ask: /snap passes the query through", http("/snap?label=ESP32%20board"), (200, '{"top3": ["ESP32 board"]}'))
check("ask: /snap without a label -> 400", http("/snap")[0], 400)
srv.shutdown()

# --- strict rules + plan cache ----------------------------------------------------------
strict = planner.RulePlanner()
check("strict rules: quoted text runs instantly",
      strict.plan('Show "ME193" on the matrix', strict=True)[0]["steps"], [{"skill": "show_text", "text": "ME193"}])
check("strict rules: 'a check mark' is left to the LLM (not typed as words)",
      strict.plan("show a check mark on the display", strict=True)[0]["steps"][0]["skill"], "refuse")
check("loose rules still type unquoted text (LLM-down fallback)",
      strict.plan("write Hi on the LED matrix")[0]["steps"], [{"skill": "show_text", "text": "Hi"}])

import tempfile, os  # noqa: E401,E402
cache_file = os.path.join(tempfile.mkdtemp(), "plan_cache.json")
c1 = planner.PlanCache(cache_file, max_entries=2)
c1.use("modelA|v4")
c1.put("What am I holding?", [{"skill": "look"}])
check("cache: same words, different capital/punctuation -> hit",
      c1.get("what am I holding"), [{"skill": "look"}])
check("cache: case inside the command matters ('HI' vs 'Hi')",
      (c1.put("write HI on the matrix", [{"skill": "show_text", "text": "HI"}]), c1.get("write Hi on the matrix"))[1], None)
got = c1.get("what am I holding")
got[0]["skill"] = "edited"
check("cache: editing a returned plan doesn't change the cache", c1.get("what am I holding"), [{"skill": "look"}])
c2 = planner.PlanCache(cache_file)
c2.use("modelA|v4")
check("cache: survives a restart", c2.get("what am I holding"), [{"skill": "look"}])
c3 = planner.PlanCache(cache_file)
c3.use("modelB|v4")
check("cache: another model starts empty", c3.get("what am I holding"), None)
c1.put("clear it", [{"skill": "clear_display"}])
check("cache: oldest entry dropped past max_entries", c1.get("write HI on the matrix") is not None and len(c1.plans), 2)
check("cache: clear", (c1.clear(), c1.get("clear it")), (2, None))

# --- matrix ---------------------------------------------------------------------------
check("matrix: 'Hi' fits without scrolling", matrix.TextScene("Hi").scrolls, False)
check("matrix: 'Hello' scrolls", matrix.TextScene("Hello").scrolls, True)

print("\nall passed" if not FAILS else f"\n{FAILS} FAILED")
sys.exit(1 if FAILS else 0)

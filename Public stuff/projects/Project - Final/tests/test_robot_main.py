"""main.py's /robot command and /stop with a composed robot (plan G3), on a laptop: fake Bridge (a tiny
model of the sketch's robot functions), fake MQTT, no network. Same loading trick as test_main.py.

    my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_robot_main.py"
"""

import importlib.util
import os
import shutil
import sys
import tempfile
import threading
import time
import types
from pathlib import Path

PY = Path(__file__).resolve().parent.parent / "unoq_app" / "python"
sys.path.insert(0, str(PY))
os.environ["LLM_URL"] = "http://127.0.0.1:9"
os.environ["LEGO_URL"] = "http://127.0.0.1:9"

FAILS = 0


def check(name, got, want):
    global FAILS
    ok = got == want
    FAILS += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name}")
    if not ok:
        print(f"     got:  {got}\n     want: {want}")


class FakeBridge:
    calls = []
    lock = threading.Lock()

    @classmethod
    def call(cls, name, *args, **kw):
        with cls.lock:
            cls.calls.append((time.monotonic(), name) + args)
        return {"api_version": 1, "ain": 900, "heartbeat": 1000}.get(name, 0)

    @classmethod
    def provide(cls, name, fn):
        pass

    @classmethod
    def names(cls):
        with cls.lock:
            return [c[1] for c in cls.calls if c[1] != "draw"]


class FakeFrame:
    def __init__(self, f):
        self.f = f

    def to_board_bytes(self):
        return b"x"


class FakeApp:
    @staticmethod
    def run(user_loop=None):
        pass


app_utils = types.ModuleType("arduino.app_utils")
app_utils.App, app_utils.Bridge, app_utils.Frame = FakeApp, FakeBridge, FakeFrame
arduino = types.ModuleType("arduino")
arduino.app_utils = app_utils
sys.modules["arduino"], sys.modules["arduino.app_utils"] = arduino, app_utils
PUBLISHED = []


class FakeClient:
    def __init__(self, *a, **kw):
        pass

    def publish(self, topic, payload, qos=0, retain=False):
        if not topic.endswith("/llm"):
            PUBLISHED.append((topic, payload))

    def will_set(self, *a, **kw): pass
    def reconnect_delay_set(self, *a, **kw): pass
    def connect_async(self, *a, **kw): pass
    def loop_start(self): pass
    def subscribe(self, *a, **kw): pass


mqtt_client = types.ModuleType("paho.mqtt.client")
mqtt_client.Client = FakeClient
mqtt_client.CallbackAPIVersion = types.SimpleNamespace(VERSION2=2)
paho = types.ModuleType("paho")
paho_mqtt = types.ModuleType("paho.mqtt")
paho.mqtt, paho_mqtt.client = paho_mqtt, mqtt_client
sys.modules.update({"paho": paho, "paho.mqtt": paho_mqtt, "paho.mqtt.client": mqtt_client})

import ask_server  # noqa: E402
import planner  # noqa: E402

ask_server.start = lambda *a, **kw: None
planner.LLMPlanner.healthy = lambda self: False


def _no_llm(self, *a, **kw):
    raise OSError("no LLM in tests")


planner.LLMPlanner.plan = _no_llm


class Msg:
    def __init__(self, text):
        self.topic, self.payload, self.retain = "ME193/q/will/cmd", text.encode(), False


tmp = tempfile.mkdtemp(prefix="jim_robot_test_")
try:
    os.makedirs(os.path.join(tmp, "python"))
    shutil.copy(PY / "main.py", os.path.join(tmp, "python", "main.py"))
    spec = importlib.util.spec_from_file_location("main", os.path.join(tmp, "python", "main.py"))
    main = importlib.util.module_from_spec(spec)
    sys.modules["main"] = main
    spec.loader.exec_module(main)
    REPLY, PLAN = main.TOPIC_REPLY, main.TOPIC_PLAN

    def wait_idle(timeout=10):
        end = time.time() + timeout
        time.sleep(0.05)
        while time.time() < end:
            with main.state_lock:
                idle = main.state["doing"] == "idle"
            if idle and main.commands.empty():
                return True
            time.sleep(0.02)
        return False

    def replies():
        return [p for t, p in PUBLISHED if t == REPLY]

    check("/robot before any design", main.handle_slash("/robot"),
          "No robot is active. Ask me to design one, build it, then send /robot use.")
    check("/robot use before any design says how", main.handle_slash("/robot use").startswith("I haven't designed a robot yet"),
          True)
    check("/help mentions /robot", "/robot" in main.HELP, True)

    main.handle_message(Msg("how do I build a robot that follows a line"))
    wait_idle()
    check("a design goes to the phone and is saved for /robot use",
          (any(t == PLAN for t, _ in PUBLISHED), os.path.exists(main.LAST_PLAN_FILE)), (True, True))
    PUBLISHED.clear()
    main.handle_message(Msg("how do I build a drone"))
    wait_idle()
    check("a refusal plan also reaches the phone's plan topic", any(t == PLAN and '"refusal": {' in p for t, p in PUBLISHED),
          True)
    said = main.handle_slash("/robot use")
    check("/robot use activates the saved design", said.startswith("Okay, I'm the line-following car now."), True)
    check("/status names the active robot", "robot: line-following car (follow_line)" in main.status_text(), True)

    PUBLISHED.clear()
    main.handle_message(Msg("follow the line for 1 second"))
    wait_idle()
    check("'follow the line for 1 second': rules-only intent, runs, answers",
          replies()[-1:], ["Followed the line for 1 seconds."])
    check("... and the run ends with stop_all", FakeBridge.names()[-1], "stop_all")

    PUBLISHED.clear()
    main.handle_message(Msg("follow the line for 30 seconds"))
    time.sleep(0.5)
    n0 = len(FakeBridge.calls)
    t0 = time.monotonic()
    main.handle_message(Msg("/stop"))
    check("/stop: stop_all goes to the sketch from the MQTT thread at once", FakeBridge.calls[n0][1], "stop_all")
    wait_idle()
    check("/stop: the behavior ended within 100 ms of /stop",
          [c for c in FakeBridge.calls[n0:] if c[1] == "motor" and c[0] - t0 > 0.1], [])
    check("/stop: nothing said after the stop but the stop itself",
          [p for p in replies() if p.startswith("Followed")], [])

    out = main.handle_slash("/robot run follow_line 1")
    check("/robot run queues the behavior", out, "Queued: robot follow_line for 1 seconds.")
    wait_idle()
    check("/robot run ran it", replies()[-1], "Followed the line for 1 seconds.")
    check("/robot rtt is queued for the worker (never Bridge calls on the MQTT thread)",
          main.handle_slash("/robot rtt"), "Queued: robot rtt.")
    wait_idle()
    check("/robot rtt reports a round trip", replies()[-1].startswith("Bridge round trip over 20 calls"), True)
    check("/robot raw A2 is queued and answers", main.handle_slash("/robot raw A2"), "Queued: robot raw a2.")
    wait_idle()
    check("/robot raw A2 reading", replies()[-1], "A2 reads 900.")
    check("/robot call needs debug on", main.handle_slash("/robot call dout 7 1"),
          "Debug calls are off. Send /robot debug on first (board testing only).")
    check("/robot debug on", main.handle_slash("/robot debug on").startswith("Robot debug calls are on for 10 minutes"), True)
    main.handle_slash("/robot call api_version")
    wait_idle()
    check("/robot call runs a raw call", replies()[-1], "api_version() -> 1")
    main.handle_slash("/robot debug off")
    check("/robot off", main.handle_slash("/robot off"), "Okay, I'm not the line-following car any more; its motors and pump are off.")
    check("/robot run with no robot active doesn't queue anything", main.handle_slash("/robot run follow_line 1"),
          "No robot is active. Ask me to design one, build it, then send /robot use.")
    n0 = len(FakeBridge.calls)
    PUBLISHED.clear()
    main.handle_message(Msg("follow the line"))
    wait_idle()
    check("after /robot off, 'follow the line' is planned as before G3 (no robot run)",
          ([c for c in FakeBridge.calls[n0:] if c[1] not in ("draw", "stop_all")],
           any("no robot is active" in p.lower() for p in replies())), ([], False))
finally:
    shutil.rmtree(tmp, ignore_errors=True)

print("\nall passed" if not FAILS else f"\n{FAILS} FAILED")
sys.exit(1 if FAILS else 0)

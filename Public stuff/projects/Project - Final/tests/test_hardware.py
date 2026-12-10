"""Laptop-side checks for hardware.py (and lego_bridge.py's pure parts), with a
fake lego_bridge HTTP server and a fake Bridge.call. No board, no Bluetooth.

    my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_hardware.py"
"""

import json
import os
import socket
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "unoq_app" / "python"))

from hardware import HardwareError, HardwareHub, parse_pin  # noqa: E402

FAILS = 0


def check(name, got, want):
    global FAILS
    ok = got == want
    FAILS += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name}")
    if not ok:
        print(f"     got:  {got}\n     want: {want}")


def raises(fn):
    """HardwareError's reason, or None if fn didn't raise it."""
    try:
        fn()
    except HardwareError as e:
        return e.reason
    return None


# --- fake lego_bridge ----------------------------------------------------------

class FakeBridge:
    def __init__(self, devices):
        self.devices = devices
        self.calls = []          # (method, path, body)
        self.run_status = None   # force an error status for /run
        self.lock = threading.Lock()
        bridge = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _send(self, status, obj):
                data = json.dumps(obj).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                with bridge.lock:
                    bridge.calls.append(("GET", self.path, None))
                if self.path == "/devices":
                    self._send(200, {"devices": bridge.devices, "scanning": False, "error": None})
                else:
                    self._send(404, {"ok": False})

            def do_POST(self):
                n = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(n) or b"{}")
                with bridge.lock:
                    bridge.calls.append(("POST", self.path, body))
                if self.path == "/run":
                    names = [d["name"] for d in bridge.devices]
                    if bridge.run_status:
                        self._send(bridge.run_status, {"ok": False, "error": "motor stalled"})
                    elif body.get("name") not in names:
                        self._send(404, {"ok": False, "error": "no such motor"})
                    else:
                        self._send(200, {"ok": True, **body})
                elif self.path in ("/stop", "/scan"):
                    self._send(200, {"ok": True, "stopped": []})
                else:
                    self._send(404, {"ok": False})

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.httpd.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def posts(self, path):
        with self.lock:
            return [b for m, p, b in self.calls if m == "POST" and p == path]

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def dev(name, device="double motor", address="AA:BB", ready=True):
    return {"name": name, "kind": "lego", "device": device, "address": address,
            "ready": ready, "detail": f"LEGO {device}"}


class FakeMcu:
    def __init__(self, fail=None):
        self.calls = []
        self.fail = fail
        self.answers = {}            # method -> fixed answer (the robot functions, a -3 servo)

    def __call__(self, method, *args):
        self.calls.append((method, *args))
        if self.fail:
            raise self.fail
        if method in self.answers:
            return self.answers[method]
        if method != "servo":
            return 0
        pin, angle = args
        if not 2 <= pin <= 13:
            return -2
        return -1 if angle < 0 else angle


def closed_port_url():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return f"http://127.0.0.1:{port}"


tmp = tempfile.mkdtemp()
cfg = os.path.join(tmp, "data", "hardware.json")

# --- find(): free text -> canonical name ------------------------------------------
hub = HardwareHub(lego_url=closed_port_url(), config_path=cfg)
for text, want in [("right motor", "right"), ("the right one", "right"), ("RIGHT", "right"),
                   ("motor B", "right"), ("left wheel", "left"), ("motor a", "left"),
                   ("the motor", "motor"), ("lego motor", "motor"), ("it", "motor"),
                   ("the second motor", "motor2"), ("servo", "servo"), ("the servo motor", "servo"),
                   ("banana", None), ("the blender", None)]:
    check(f"find({text!r})", hub.find(text), want)

check("parse_pin D9", parse_pin("D9"), 9)
check("parse_pin 'pin 10'", parse_pin("pin 10"), 10)
check("parse_pin ~3", parse_pin("~3"), 3)
check("parse_pin junk", parse_pin("nine"), None)

# --- LEGO via the fake bridge ---------------------------------------------------
fb = FakeBridge([dev("left"), dev("right")])
hub = HardwareHub(lego_url=fb.url, config_path=cfg, bridge_call=FakeMcu())
m = hub.motors()
check("motors(): double motor sides", sorted(m), ["left", "right"])
check("motors(): kind/ready", (m["right"]["kind"], m["right"]["ready"]), ("lego", True))

t0 = time.monotonic()
msg = hub.run_motor("the right one", speed=60, seconds=0.4)
dt = time.monotonic() - t0
check("run_motor: request body", fb.posts("/run")[-1], {"name": "right", "speed": 60, "seconds": 0.4})
check("run_motor: blocks about `seconds`", 0.35 <= dt < 1.4, True)
check("run_motor: reply", msg, "Ran the right motor at speed 60 for 0.4 seconds.")
check("run_motor: speed clamped, backwards",
      hub.run_motor("left", speed=-250, seconds=0.1), "Ran the left motor backwards at speed 100 for 0.1 seconds.")

reason = raises(lambda: hub.run_motor("motor", seconds=0.1))
check("run_motor: missing motor raises", reason is not None, True)
check("run_motor: missing motor reason is speakable",
      reason, "I don't have a motor connected. I do have: left motor, right motor.")
check("run_motor: unknown name", raises(lambda: hub.run_motor("blender")) is not None, True)
check("run_motor: servo is not a run motor", "angle" in (raises(lambda: hub.run_motor("servo")) or ""), True)

# cancel stops early and sends /stop for that motor
cancel = threading.Event()
threading.Timer(0.2, cancel.set).start()
t0 = time.monotonic()
msg = hub.run_motor("right", speed=50, seconds=5, cancel=cancel)
dt = time.monotonic() - t0
check("cancel: returns early", dt < 1.0, True)
check("cancel: reply", msg, "Stopped the right motor early.")
check("cancel: /stop sent for that motor", fb.posts("/stop")[-1], {"name": "right"})
check("cancel already set: nothing runs", hub.run_motor("right", cancel=cancel), "Cancelled; the right motor didn't run.")

fb.run_status = 503
check("bridge error on /run raises", raises(lambda: hub.run_motor("right", seconds=0.1)),
      "The right motor didn't start: motor stalled.")
fb.run_status = None

n_stop = len(fb.posts("/stop"))
hub.stop_all()
check("stop_all: posts /stop {}", (len(fb.posts("/stop")) - n_stop, fb.posts("/stop")[-1]), (1, {}))

hub.refresh()
check("refresh: asks the bridge to scan", len(fb.posts("/scan")) >= 1, True)

# a single motor alone is "motor"
fb.devices = [dev("motor", device="single motor", address="CC:DD")]
hub.refresh()
check("single motor is 'motor'", sorted(hub.motors()), ["motor"])
check("run 'the motor' on a single motor", hub.run_motor("the motor", seconds=0.1).startswith("Ran the motor"), True)

# --- bridge not reachable ---------------------------------------------------------
down = HardwareHub(lego_url=closed_port_url(), config_path=os.path.join(tmp, "x.json"))
t0 = time.monotonic()
reason = raises(lambda: down.run_motor("right", seconds=1))
check("bridge down: run raises speakable reason", reason,
      "My LEGO motor service isn't answering, so I can't reach any LEGO motors.")
check("bridge down: motors() empty", down.motors(), {})
check("bridge down: describe()", down.describe(), "LEGO bridge not reachable; no servo declared")
check("bridge down: all of that was quick", time.monotonic() - t0 < 3.0, True)
down.stop_all()                      # must not raise
check("stop_all with bridge down doesn't raise", True, True)


def boom(*a, **k):
    raise RuntimeError("network on fire")


down._http = boom
down.stop_all()
check("stop_all when the HTTP layer throws doesn't raise", True, True)

# --- servo ----------------------------------------------------------------------
mcu = FakeMcu()
hub = HardwareHub(lego_url=fb.url, config_path=cfg, bridge_call=mcu)
check("servo before declare raises", "which pin" in (raises(lambda: hub.set_servo(90)) or ""), True)
check("declare bad pin raises", raises(lambda: hub.declare("servo", 40)),
      "Pin 40 can't drive a servo here. Use one of pins 2 to 13.")
check("declare a dc motor raises", raises(lambda: hub.declare("dc motor", 9)) is not None, True)
check("declare servo D9", hub.declare("servo motor", "D9"), "Got it: a servo on pin 9. Say: set the servo to 90 degrees.")
check("declare persisted to hardware.json", json.load(open(cfg))["servo"]["pin"], 9)

hub2 = HardwareHub(lego_url=fb.url, config_path=cfg, bridge_call=mcu)   # fresh start reads the file
check("declared servo survives a restart", hub2.motors().get("servo", {}).get("detail"), "servo on D9")
check("set_servo calls Bridge servo(pin, angle)", (hub2.set_servo(90), mcu.calls[-1]),
      ("Moved the servo on pin 9 to 90 degrees.", ("servo", 9, 90)))
check("set_servo out of range raises", raises(lambda: hub2.set_servo(200)), "Servo angles go from 0 to 180 degrees.")
check("set_servo not a number raises", raises(lambda: hub2.set_servo("up")) is not None, True)
check("release_servo sends -1", (hub2.release_servo(), mcu.calls[-1]), ("Released the servo on pin 9.", ("servo", 9, -1)))

hub2.declare("servo", 5)
check("re-declare on a new pin releases the old pin", mcu.calls[-1], ("servo", 9, -1))
check("re-declare saved", json.load(open(cfg))["servo"]["pin"], 5)

fb.devices = [dev("left"), dev("right")]
hub2.refresh()
check("describe() with no robot active: unchanged", hub2.describe(), "LEGO double motor (left, right) ready; servo on D5")
n0 = len(mcu.calls)
hub2.stop_all()
check("stop_all with no robot ever active: no Bridge call (an old sketch costs /stop nothing)", mcu.calls[n0:], [])

# --- composed robot (plan G3): /stop reaches the sketch, describe() names it, -3 servo answer ----
import build_plans  # noqa: E402
robot_mcu = FakeMcu()
robot_mcu.answers = {"api_version": 1}
rhub = HardwareHub(lego_url=fb.url, config_path=os.path.join(tmp, "robot", "hardware.json"), bridge_call=robot_mcu)
check("a hub with a Bridge link has a robot runtime", rhub.runtime is not None, True)
said = rhub.use_robot(build_plans.make_plan("a car that avoids walls", [], {}))
check("use_robot names the robot and its pins", ("obstacle-avoiding car" in said, "D7 m6.TRIG" in said), (True, True))
check("describe() lists the active robot", rhub.describe().endswith("robot: obstacle-avoiding car (avoid)"), True)
n0 = len(robot_mcu.calls)
rhub.stop_all()
check("stop_all with a robot active sends stop_all to the sketch first", robot_mcu.calls[n0:n0 + 1], [("stop_all",)])
check("robot_status", rhub.robot_status().startswith("Active robot: obstacle-avoiding car"), True)
check("robot_off", rhub.robot_off(), "Okay, I'm not the obstacle-avoiding car any more; its motors and pump are off.")
check("robot_status after off", rhub.robot_status(), "No robot is active. Ask me to design one, build it, then send /robot use.")
check("use_robot refuses a refusal plan", raises(lambda: rhub.use_robot(build_plans.make_plan("a drone", [], {}))),
      "My last design was a refusal, so there's no robot to run.")
busy = FakeMcu()
busy.answers = {"servo": -3}
bhub = HardwareHub(lego_url=fb.url, config_path=cfg, bridge_call=busy)
check("servo -3 (both software channels busy) gives a speakable reason", raises(lambda: bhub.set_servo(10)),
      "My microcontroller already drives 2 servos, its limit. Release one, or use a PCA9685 servo board for more.")

nolink = HardwareHub(lego_url=fb.url, config_path=cfg, bridge_call=None)
check("servo without MCU link raises", raises(lambda: nolink.set_servo(10)),
      "I can't reach my microcontroller, so I can't move the servo.")
old_sketch = HardwareHub(lego_url=fb.url, config_path=cfg,
                         bridge_call=FakeMcu(fail=ValueError("RpcError: method not found: servo")))
check("old sketch without 'servo' gives a speakable reason", raises(lambda: old_sketch.set_servo(10)),
      "My microcontroller doesn't know the servo command yet. The new sketch needs to be uploaded.")
slow = HardwareHub(lego_url=fb.url, config_path=cfg, bridge_call=FakeMcu(fail=TimeoutError()))
check("MCU timeout gives a speakable reason", raises(lambda: slow.set_servo(10)),
      "My microcontroller didn't answer the servo command.")
check("stop_all with a broken MCU link doesn't raise", slow.stop_all(), None)
fb.close()

# --- lego_bridge.py: names, input checks, motor targeting (no BLE) ------------------
try:
    sys.path.insert(0, str(ROOT / "unoq_app" / "host"))
    import legoeducation as le
    import lego_bridge as lb
except ImportError as e:
    print(f"skip lego_bridge checks ({e})")
else:
    class Obj:
        def __init__(self):
            self.connected = True
            self.calls = []

        def motor_run_for_time(self, ms, **kw):
            self.calls.append(("run", ms, kw))

        def motor_stop(self, **kw):
            self.calls.append(("stop", kw))

        def movement_stop(self, **kw):
            self.calls.append(("movement_stop", kw))

    def D(kind, addr, role=None):
        return lb.Device(kind, Obj(), addr, kind, role)

    check("bridge names: two singles", sorted(lb.name_map([D("single", "B"), D("single", "A")])), ["left", "right"])
    check("bridge names: one single", sorted(lb.name_map([D("single", "A")])), ["motor"])
    check("bridge names: double + single", sorted(lb.name_map([D("double", "X"), D("single", "A")])),
          ["left", "motor", "right"])
    check("bridge names: carded single", sorted(lb.name_map([D("single", "A", "right")])), ["right"])
    check("bridge parse_run clamps", lb.parse_run({"name": "Right", "speed": 150, "seconds": 99}), ("right", 100, 60.0))

    w = lb.BleWorker()              # not started: jobs called directly, as the BLE thread would
    dbl = D("double", "X")
    w.devices = [dbl]
    w.job_run("right", 40, 1.5)
    check("bridge run right -> motor=le.MOTOR_RIGHT, signed speed, ms",
          dbl.obj.calls[-1], ("run", 1500, {"direction": le.MOTOR_MOVE_DIRECTION_CLOCKWISE, "speed": 40,
                                            "blocking": False, "motor": le.MOTOR_RIGHT}))
    w.job_stop()
    check("bridge stop all -> movement_stop + motor=le.MOTOR_BOTH (not lelib stop(), left only)",
          dbl.obj.calls[-2:], [("movement_stop", {"blocking": False}),
                               ("stop", {"motor": le.MOTOR_BOTH, "blocking": False})])
    w.job_stop("left")
    check("bridge stop left -> motor=le.MOTOR_LEFT", dbl.obj.calls[-1], ("stop", {"motor": le.MOTOR_LEFT, "blocking": False}))
    try:
        w.job_run("motor", 50, 1)
        got = None
    except lb.BridgeError as e:
        got = e.status
    check("bridge run unknown name -> 404", got, 404)

    def bad_run(ms, **kw):
        raise RuntimeError("ble write failed")

    dbl.obj.motor_run_for_time = bad_run
    try:
        w.job_run("left", 50, 1)
    except lb.BridgeError:
        pass
    check("bridge run failure stops that motor", dbl.obj.calls[-1], ("stop", {"motor": le.MOTOR_LEFT, "blocking": False}))

print("\nall passed" if not FAILS else f"\n{FAILS} FAILED")
sys.exit(1 if FAILS else 0)

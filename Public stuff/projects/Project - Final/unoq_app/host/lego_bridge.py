#!/usr/bin/env python3
"""LEGO Education motors over Bluetooth, for jim's Linux side (the HOST, not
the app's Docker container, which has no Bluetooth).

Runs as a systemd user service (lego-bridge.service, see README.md) with its
own venv (~/lego_venv: legoeducation + bleak). It keeps looking for LEGO
Education Single and Double Motors, keeps them connected, and lets the app
drive them over HTTP on port 8092:

    GET  /health     {"ok": true, "legoeducation": "1.2.0", "adapter": true, ...}
    GET  /devices    {"devices": [{"name": "left", "device": "double motor", "ready": true, ...}], ...}
    POST /run        {"name": "right", "speed": 50, "seconds": 2}   -> starts it, returns at once
    POST /stop       {} = every motor, or {"name": "right"}
    POST /scan       look for new motors now instead of waiting for the next scan

Motor names: a Double Motor's two sides are "left" and "right"
(le.MOTOR_LEFT / le.MOTOR_RIGHT). With no Double Motor, two Single Motors
are "left" and "right" (which is which comes from the Connection Card
settings below; without them it's the order they were found). A lone Single
Motor is "motor" (a second one next to a Double Motor is "motor2").

Speed is -100..100: + = clockwise (seen from the motor's face), - = the
other way. /run uses motor_run_for_time, so the motor's own firmware stops it
after `seconds` even if this service or the app dies halfway.

Every Bluetooth call happens on ONE thread (the BleWorker below), which owns
all device objects; HTTP handlers only queue jobs for it and wait briefly.
legoeducation itself runs its asyncio loop on a second, private thread.
"""

import concurrent.futures
import itertools
import json
import logging
import os
import queue
import signal
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import legoeducation as le                      # constants + raw calls lelib doesn't wrap
from legoeducation import _platform as le_platform
from legoeducation.basic_device import VersionMismatchError
from lelib import doubleMotor, singleMotor      # copy of Public stuff/useful libraries/lelib.py

# --- settings ------------------------------------------------------------------

PORT = int(os.environ.get("LEGO_BRIDGE_PORT", "8092"))
BIND = os.environ.get("LEGO_BRIDGE_BIND", "0.0.0.0")   # the app container reaches the host via its gateway

# Connection Cards: PLACEHOLDERS, set them for your own hardware (the serial is
# printed on the card, e.g. "0049"; keep it a string for leading zeros), either
# here or as environment variables in lego-bridge.service.
# None = no card filter: take whichever motor of that type is advertising
# first. That's fine with one Double Motor near jim, but ambiguous if a
# classmate's motor is also on nearby.
DOUBLE_MOTOR_CARD_SERIAL = os.environ.get("LEGO_DOUBLE_CARD") or None
LEFT_SINGLE_CARD_SERIAL = os.environ.get("LEGO_LEFT_CARD") or None    # Single Motor to call "left"
RIGHT_SINGLE_CARD_SERIAL = os.environ.get("LEGO_RIGHT_CARD") or None  # Single Motor to call "right"
MAX_SINGLE_MOTORS = 2

SCAN_SECONDS = 1.5        # one Bluetooth scan per device type
SCAN_EVERY_S = 10.0       # while a slot is free (and nothing is running)
CONNECT_TRIES = 3
MAX_RUN_S = 60.0
JOB_TIMEOUT_S = 2.5       # an HTTP request waits at most this long for the BLE thread
                          # (hardware.py's /run timeout is 3 s, so the app never gives
                          # up on a run that then starts anyway)

log = logging.getLogger("lego_bridge")


class BridgeError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


class Device:
    """One connected LEGO device. Only the BLE thread touches .obj."""

    def __init__(self, kind, obj, address, ble_name, role=None):
        self.kind = kind            # "double" | "single"
        self.obj = obj              # lelib doubleMotor / singleMotor
        self.address = address
        self.ble_name = ble_name or kind
        self.role = role            # "left"/"right" if found by its configured card
        self.since = time.time()


def name_map(devices):
    """Motor name -> (Device, motor index). Pure function of what's connected."""
    names = {}
    doubles = [d for d in devices if d.kind == "double"]
    singles = sorted((d for d in devices if d.kind == "single"), key=lambda d: d.address)
    if doubles:
        names["left"] = (doubles[0], le.MOTOR_LEFT)
        names["right"] = (doubles[0], le.MOTOR_RIGHT)
    free = []
    for d in singles:
        if d.role in ("left", "right") and d.role not in names:
            names[d.role] = (d, 0)
        else:
            free.append(d)
    if not doubles and len(free) + len([n for n in ("left", "right") if n in names]) >= 2:
        for side in ("left", "right"):
            if side not in names and free:
                names[side] = (free.pop(0), 0)
    for i, d in enumerate(free):
        names["motor" if i == 0 else f"motor{i + 1}"] = (d, 0)
    return names


def describe_entry(name, dev, idx):
    if dev.kind == "double":
        side = "left" if idx == le.MOTOR_LEFT else "right"
        what = f"LEGO double motor, {side} side"
    else:
        what = "LEGO single motor"
        if name in ("left", "right") and dev.role is None:
            what += " (left/right guessed from discovery order; set LEGO_LEFT_CARD/LEGO_RIGHT_CARD)"
    return {"name": name, "kind": "lego", "device": f"{dev.kind} motor",
            "address": dev.address, "ready": bool(dev.obj.connected), "detail": what}


# --- the one thread that talks Bluetooth ------------------------------------------

class BleWorker(threading.Thread):
    def __init__(self):
        super().__init__(name="ble-worker", daemon=True)
        self._jobs = queue.PriorityQueue()
        self._seq = itertools.count()
        self._lock = threading.Lock()          # guards the snapshot fields below
        self.devices = []                      # list[Device] (BLE thread mutates; others read copies)
        self.running = {}                      # name -> monotonic deadline
        self.scanning = False
        self.last_scan = 0.0
        self.last_error = None
        self._scan_due = True
        self._preempt = False                  # set by /run and /stop: abandon the scan/connect
        self._stopping = False
        self._probe_double = doubleMotor()     # reused for scans; becomes the device when one connects
        self._probe_single = singleMotor()

    # -- called from HTTP threads --
    def submit(self, fn, *, priority=5, timeout=JOB_TIMEOUT_S, interrupt_scan=False):
        fut = concurrent.futures.Future()
        self._jobs.put((priority, next(self._seq), fn, fut))
        if interrupt_scan:
            self._preempt = True
            self._cancel_ble_operation()
        try:
            return fut.result(timeout=timeout)
        except concurrent.futures.TimeoutError:
            # Drop the job if it hasn't started: a /run the caller gave up on
            # must not start a motor later.
            fut.cancel()
            raise BridgeError(503, "the Bluetooth thread is busy, try again in a moment") from None

    def request_scan(self):
        self._scan_due = True

    def snapshot(self):
        with self._lock:
            devs = list(self.devices)
            running = dict(self.running)
            scanning, last_scan, err = self.scanning, self.last_scan, self.last_error
        entries = [describe_entry(n, d, i) for n, (d, i) in sorted(name_map(devs).items())]
        for e in entries:
            e["running"] = e["name"] in running
        return {"devices": entries, "scanning": scanning,
                "last_scan_s_ago": round(time.time() - last_scan, 1) if last_scan else None,
                "error": err}

    def _cancel_ble_operation(self):
        """Ask legoeducation to abort a scan/connect in progress (so /stop and
        /run don't wait behind it). Scheduled on its own event loop thread."""
        loop = getattr(le_platform, "_persistent_loop", None)
        mgr = getattr(self._probe_single, "my_worker", None)
        if loop is not None and mgr is not None and not loop.is_closed():
            try:
                loop.call_soon_threadsafe(mgr.cancel_current_operation)
            except RuntimeError:
                pass

    # -- the thread --
    def run(self):
        while not self._stopping:
            try:
                _prio, _seq, fn, fut = self._jobs.get(timeout=0.25)
            except queue.Empty:
                self._maintain()
                continue
            if fut.set_running_or_notify_cancel():
                try:
                    fut.set_result(fn())
                except BaseException as e:      # noqa: BLE001 - handed to the waiting request
                    fut.set_exception(e)

    def shutdown(self):
        """Stop every motor, disconnect, end the thread. Safe to call twice."""
        def job():
            self._stop_all()
            for d in list(self.devices):
                try:
                    d.obj.disconnect()
                except Exception:
                    log.exception("disconnect %s", d.address)
            with self._lock:
                self.devices = []
            self._stopping = True
        if not self.is_alive():
            return
        try:
            self.submit(job, priority=0, timeout=10, interrupt_scan=True)
        except BridgeError:
            log.error("BLE thread didn't finish shutting down in time")

    # -- everything below runs on the BLE thread only --
    def _maintain(self):
        now = time.monotonic()
        gone = [d for d in self.devices if not d.obj.connected]
        if gone:
            for d in gone:
                log.info("lost %s motor %s", d.kind, d.address)
            with self._lock:
                self.devices = [d for d in self.devices if d.obj.connected]
        with self._lock:
            names = name_map(self.devices)
            done = [n for n, t in self.running.items() if now > t + 0.5 or n not in names]
            for n in done:
                self.running.pop(n, None)
        for n in done:
            # The firmware already stopped it (motor_run_for_time); this
            # extra stop is a cheap safety net.
            if n in names:
                self._stop_one(*names[n])
        if not self.running and self._slots_free() and \
                (self._scan_due or time.time() - self.last_scan > SCAN_EVERY_S):
            self._scan_due = False
            self._preempt = False
            self._scan()

    def _slots_free(self):
        kinds = [d.kind for d in self.devices]
        return "double" not in kinds or kinds.count("single") < MAX_SINGLE_MOTORS

    def _scan(self):
        with self._lock:
            self.scanning = True
        try:
            kinds = [d.kind for d in self.devices]
            if "double" not in kinds:
                self._find("double", DOUBLE_MOTOR_CARD_SERIAL, None)
            if kinds.count("single") < MAX_SINGLE_MOTORS and not self._preempt:
                roles = {d.role for d in self.devices}
                carded = [(r, c) for r, c in (("left", LEFT_SINGLE_CARD_SERIAL),
                                              ("right", RIGHT_SINGLE_CARD_SERIAL)) if c]
                if carded:
                    for role, card in carded:
                        if role not in roles and not self._preempt:
                            self._find("single", card, role)
                else:
                    self._find("single", None, None)
            with self._lock:
                self.last_error = None
        except Exception as e:
            log.exception("scan failed")
            with self._lock:
                self.last_error = f"scan failed: {e}"
        finally:
            with self._lock:
                self.scanning = False
                self.last_scan = time.time()

    def _find(self, kind, card_serial, role):
        probe = self._probe_double if kind == "double" else self._probe_single
        found = probe.search(timeout=SCAN_SECONDS, card_serial=card_serial) or []
        if self._preempt:
            return
        known = {d.address for d in self.devices}
        candidates = [dev for dev in found if getattr(dev, "address", None) not in known]
        if not candidates:
            return
        target = candidates[0]
        # lelib's connect(card_serial) runs its own first-match scan and can't
        # be pointed at a device that search() already returned, so this calls
        # the raw legoeducation connect(device) (same method lelib wraps)
        # with lelib's retry idea: try again while .connected stays False.
        for _attempt in range(CONNECT_TRIES):
            if self._preempt:
                break
            try:
                le.SingleMotor.connect(probe, target)
            except VersionMismatchError as e:
                with self._lock:
                    self.last_error = str(e).replace("\n", " ")
                log.error("%s", e)
                return
            except Exception:
                log.exception("connect to %s failed", target.address)
            if probe.connected:
                break
            time.sleep(0.5)
        if not probe.connected:
            log.warning("could not connect to %s motor %s", kind, target.address)
            return
        dev = Device(kind, probe, target.address, getattr(target, "name", None), role)
        with self._lock:
            self.devices.append(dev)
        log.info("connected %s motor %s (%s)%s", kind, dev.address, dev.ble_name,
                 f" as {role}" if role else "")
        if kind == "double":
            self._probe_double = doubleMotor()
        else:
            self._probe_single = singleMotor()

    def _stop_one(self, dev, idx):
        """Stop one motor. Never raises (it's the error/cleanup path)."""
        try:
            if dev.obj.connected:
                if dev.kind == "double":
                    # lelib's doubleMotor.stop() is motor_stop() with the default
                    # motor=0 (left only), so name the side explicitly.
                    dev.obj.motor_stop(motor=idx, blocking=False)
                else:
                    dev.obj.motor_stop(blocking=False)
        except Exception:
            log.exception("stop %s failed", dev.address)

    def _stop_all(self):
        stopped = []
        for d in list(self.devices):
            try:
                if d.obj.connected:
                    if d.kind == "double":
                        # Not lelib's doubleMotor.stop(): that is motor_stop()
                        # with the default motor=0, i.e. the LEFT side only.
                        d.obj.movement_stop(blocking=False)
                        d.obj.motor_stop(motor=le.MOTOR_BOTH, blocking=False)
                    else:
                        d.obj.motor_stop(blocking=False)
                    stopped.append(d.address)
            except Exception:
                log.exception("stop %s failed", d.address)
        with self._lock:
            self.running.clear()
        return stopped

    # -- jobs (run on the BLE thread via submit) --
    def job_run(self, name, speed, seconds):
        names = name_map(self.devices)
        if name not in names:
            have = ", ".join(sorted(names)) or "none"
            raise BridgeError(404, f"no LEGO motor called {name} is connected (connected: {have})")
        dev, idx = names[name]
        if not dev.obj.connected:
            raise BridgeError(409, f"the {name} motor just disconnected")
        if speed == 0 or seconds <= 0:
            self._stop_one(dev, idx)
            return {"ok": True, "name": name, "speed": 0, "seconds": 0}
        kwargs = {"motor": idx} if dev.kind == "double" else {}
        try:
            # Signed speed: a negative speed reverses the given direction
            # (lelib.singleMotor.run() relies on the same behaviour).
            dev.obj.motor_run_for_time(int(round(seconds * 1000)),
                                       direction=le.MOTOR_MOVE_DIRECTION_CLOCKWISE,
                                       speed=speed, blocking=False, **kwargs)
        except Exception as e:
            self._stop_one(dev, idx)
            raise BridgeError(503, f"the {name} motor didn't take the command: {e}") from None
        with self._lock:
            self.running[name] = time.monotonic() + seconds
        log.info("run %s speed %d for %.2f s", name, speed, seconds)
        return {"ok": True, "name": name, "speed": speed, "seconds": seconds}

    def job_stop(self, name=None):
        if name is None:
            return {"ok": True, "stopped": self._stop_all()}
        names = name_map(self.devices)
        if name not in names:
            return {"ok": True, "stopped": []}
        self._stop_one(*names[name])
        with self._lock:
            self.running.pop(name, None)
        return {"ok": True, "stopped": [name]}


# --- HTTP ------------------------------------------------------------------------

worker = None
STARTED = time.time()


def parse_run(body):
    name = str(body.get("name", "")).strip().lower()
    if not name:
        raise BridgeError(400, "name is required")
    try:
        speed = int(round(float(body.get("speed", 50))))
        seconds = float(body.get("seconds", 2.0))
    except (TypeError, ValueError):
        raise BridgeError(400, "speed and seconds must be numbers") from None
    if seconds != seconds:          # NaN
        raise BridgeError(400, "seconds must be a number")
    return name, max(-100, min(100, speed)), max(0.0, min(MAX_RUN_S, seconds))


class Handler(BaseHTTPRequestHandler):
    server_version = "lego_bridge/1"

    def log_message(self, fmt, *args):      # keep the journal quiet; errors are logged elsewhere
        log.debug("%s " + fmt, self.client_address[0], *args)

    def _send(self, status, obj):
        data = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0:
            return {}
        try:
            body = json.loads(self.rfile.read(min(n, 65536)) or b"{}")
        except ValueError:
            raise BridgeError(400, "body must be JSON") from None
        if not isinstance(body, dict):
            raise BridgeError(400, "body must be a JSON object")
        return body

    def do_GET(self):
        path = self.path.split("?")[0].rstrip("/")
        if path == "/health":
            snap = worker.snapshot()
            self._send(200, {"ok": True, "service": "lego_bridge", "legoeducation": le.__version__,
                             "adapter": os.path.isdir("/sys/class/bluetooth/hci0"),
                             "ble_thread": worker.is_alive(), "uptime_s": round(time.time() - STARTED),
                             "devices": len(snap["devices"]), "error": snap["error"]})
        elif path == "/devices":
            self._send(200, worker.snapshot())
        else:
            self._send(404, {"ok": False, "error": "unknown path"})

    def do_POST(self):
        path = self.path.split("?")[0].rstrip("/")
        try:
            body = self._body()
            if path == "/run":
                name, speed, seconds = parse_run(body)
                result = worker.submit(lambda: worker.job_run(name, speed, seconds),
                                       priority=5, interrupt_scan=True)
                self._send(200, result)
            elif path == "/stop":
                name = body.get("name")
                name = str(name).strip().lower() if name else None
                result = worker.submit(lambda: worker.job_stop(name), priority=0, interrupt_scan=True)
                self._send(200, result)
            elif path == "/scan":
                worker.request_scan()
                self._send(200, {"ok": True})
            else:
                self._send(404, {"ok": False, "error": "unknown path"})
        except BridgeError as e:
            self._send(e.status, {"ok": False, "error": e.message})
        except Exception as e:
            log.exception("POST %s", path)
            self._send(500, {"ok": False, "error": str(e)})


def main():
    global worker
    logging.basicConfig(level=os.environ.get("LEGO_BRIDGE_LOG", "INFO"),
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s", stream=sys.stdout)
    # legoeducation warns on every scan that finds nothing; keep only real errors.
    logging.getLogger("legoeducation").setLevel(logging.ERROR)
    logging.getLogger("bleak").setLevel(logging.WARNING)

    worker = BleWorker()
    worker.start()
    httpd = ThreadingHTTPServer((BIND, PORT), Handler)
    httpd.daemon_threads = True

    def on_signal(signum, _frame):
        log.info("signal %d: stopping motors and shutting down", signum)
        threading.Thread(target=httpd.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)
    log.info("lego_bridge on %s:%d (legoeducation %s, cards: double=%s left=%s right=%s)",
             BIND, PORT, le.__version__, DOUBLE_MOTOR_CARD_SERIAL,
             LEFT_SINGLE_CARD_SERIAL, RIGHT_SINGLE_CARD_SERIAL)
    try:
        httpd.serve_forever(poll_interval=0.5)
    finally:
        httpd.server_close()
        worker.shutdown()       # stop every motor, then disconnect
        log.info("bye")


if __name__ == "__main__":
    main()

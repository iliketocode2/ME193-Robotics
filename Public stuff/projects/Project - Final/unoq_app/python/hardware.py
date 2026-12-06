"""Motors jim can actually move: LEGO Education motors and a hobby servo.

LEGO motors: the app's container has no Bluetooth, so a service on jim's
Linux side (unoq_app/host/lego_bridge.py, systemd user unit, port 8092)
keeps the BLE connections and this module talks to it over HTTP with short
timeouts. "Plugged in" for a LEGO motor = connected by that service.
Names: "left"/"right" (a Double Motor's sides, or two Single Motors),
"motor" (a lone Single Motor), "motor2" (a Single Motor next to a Double).

Servo: the sketch provides Bridge "servo" (pin, angle; angle -1 = stop the
pulses). A servo can't be detected electrically, so it counts as plugged in
once the user declares it ("I plugged a servo into pin 9"), which is saved
in data/hardware.json.

Every method is safe to call from the MQTT thread: HTTP calls time out
within about a second (run_motor waits for the run itself, at most
seconds + ~3 s, and stops early when `cancel` is set), and an unreachable
bridge is remembered for a few seconds so /status doesn't hang on it.
"""

import json
import os
import re
import threading
import time
import urllib.error
import urllib.request

LEGO_PORT = 8092
SERVO_PINS = range(2, 14)          # D2..D13 (D0/D1 serial, SDA/SCL carry the IMU)
MAX_RUN_S = 60.0
GET_TIMEOUT = 0.8                  # /devices, /scan
RUN_TIMEOUT = 3.0                  # /run (the bridge gives up on its side after 2.5 s)
STOP_TIMEOUT = 1.0
CACHE_S = 3.0                      # how long a /devices answer is reused
DOWN_RETRY_S = 10.0                # after the bridge didn't answer, wait this long before asking again
SERVO_TIMEOUT = 3.0


class HardwareError(Exception):
    """Raised with a short sentence jim can say out loud."""

    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


def default_lego_url():
    """lego_bridge runs on jim's Linux side: from inside the app's Docker
    container that's the default gateway (same as planner.default_llm_url)."""
    if os.environ.get("LEGO_URL"):
        return os.environ["LEGO_URL"].rstrip("/")
    if os.path.exists("/.dockerenv"):
        try:
            with open("/proc/net/route") as f:
                for line in f.readlines()[1:]:
                    fields = line.split()
                    if fields[1] == "00000000":
                        gw = bytes.fromhex(fields[2])[::-1]
                        return f"http://{'.'.join(map(str, gw))}:{LEGO_PORT}"
        except (OSError, IndexError, ValueError):
            pass
    return f"http://127.0.0.1:{LEGO_PORT}"


def default_config_path():
    data = "/app/data" if os.path.isdir("/app") else os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..", "data")
    return os.path.join(data, "hardware.json")


def parse_pin(pin):
    """9, "9", "D9", "pin 9", "~9" -> 9; anything else -> None."""
    if isinstance(pin, bool):
        return None
    if isinstance(pin, int):
        return pin
    if isinstance(pin, float) and pin.is_integer():
        return int(pin)
    m = re.fullmatch(r"\s*(?:pin\s*)?(?:d|~)?\s*(\d{1,2})\s*", str(pin or ""), re.I)
    return int(m.group(1)) if m else None


_FILLER = {"the", "my", "a", "an", "that", "this", "one", "motor", "motors", "lego", "side",
           "wheel", "please", "on", "of", "port", "s", "thing"}


def _label(name):
    return {"left": "left motor", "right": "right motor", "motor": "motor",
            "motor2": "second motor", "servo": "servo"}.get(name, f"{name} motor")


class HardwareHub:
    def __init__(self, bridge_call=None, lego_url=None, config_path=None, clock=time.monotonic):
        self._bridge_call = bridge_call
        self.lego_url = (lego_url or default_lego_url()).rstrip("/")
        self.config_path = config_path or default_config_path()
        self._clock = clock
        self._lock = threading.Lock()
        self._lego = None             # {"ok", "devices": {name: entry}, "error", "t"}
        self._config = self._load_config()

    # --- config (data/hardware.json) ---------------------------------------
    def _load_config(self):
        try:
            with open(self.config_path, encoding="utf-8") as f:
                cfg = json.load(f)
            return cfg if isinstance(cfg, dict) else {}
        except (OSError, ValueError):
            return {}

    def _save_config(self):
        os.makedirs(os.path.dirname(os.path.abspath(self.config_path)), exist_ok=True)
        tmp = self.config_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self._config, f, indent=2)
        os.replace(tmp, self.config_path)

    def _servo_pin(self):
        servo = self._config.get("servo")
        pin = parse_pin(servo.get("pin")) if isinstance(servo, dict) else None
        return pin if pin in SERVO_PINS else None

    # --- talking to lego_bridge ---------------------------------------------
    def _http(self, method, path, body=None, timeout=GET_TIMEOUT):
        """Returns (status, json). Raises OSError/URLError/TimeoutError if unreachable."""
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.lego_url + path, data=data, method=method,
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status, json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:      # 4xx/5xx with a JSON error body
            try:
                payload = json.loads(e.read() or b"{}")
            except ValueError:
                payload = {"error": str(e)}
            return e.code, payload

    def _fetch_lego(self):
        try:
            status, payload = self._http("GET", "/devices")
            if status != 200:
                raise OSError(payload.get("error") or f"HTTP {status}")
            devices = {}
            for d in payload.get("devices", []):
                if isinstance(d, dict) and d.get("name"):
                    devices[str(d["name"])] = d
            state = {"ok": True, "devices": devices, "error": payload.get("error"), "t": self._clock()}
        except Exception as e:      # unreachable, timeout, bad JSON
            state = {"ok": False, "devices": {}, "error": str(e) or type(e).__name__, "t": self._clock()}
        with self._lock:
            self._lego = state
        return state

    def _lego_state(self, max_age=CACHE_S):
        with self._lock:
            state = self._lego
        if state is not None:
            age = self._clock() - state["t"]
            if age < (max_age if state["ok"] else DOWN_RETRY_S):
                return state
        return self._fetch_lego()

    # --- public API -------------------------------------------------------
    def refresh(self):
        """Ask the bridge to scan now (it returns at once) and re-read the device list."""
        try:
            self._http("POST", "/scan", {}, timeout=GET_TIMEOUT)
        except Exception:
            pass
        self._fetch_lego()

    def motors(self):
        out = {}
        for name, d in self._lego_state()["devices"].items():
            out[name] = {"kind": "lego", "ready": bool(d.get("ready")),
                         "detail": str(d.get("detail") or "LEGO motor")}
        pin = self._servo_pin()
        if pin is not None:
            out["servo"] = {"kind": "servo", "ready": self._bridge_call is not None,
                            "detail": f"servo on D{pin}" + ("" if self._bridge_call else " (no link to the microcontroller)")}
        return out

    def find(self, name):
        """Free text -> "left" | "right" | "motor" | "motor2" | "servo" | None."""
        text = str(name or "").lower()
        if "servo" in text:
            return "servo"
        words = re.findall(r"[a-z0-9]+", text)
        if "left" in words:
            return "left"
        if "right" in words:
            return "right"
        if any(w in words for w in ("second", "other", "motor2", "2", "two")):
            return "motor2"
        # "motor A" / "port B" / "B": A = left, B = right
        if len(words) >= 2 and words[-2] in ("motor", "port") and words[-1] in ("a", "b"):
            return "left" if words[-1] == "a" else "right"
        rest = [w for w in words if w not in _FILLER]
        if rest == ["b"]:
            return "right"
        if set(rest) <= {"it", "single", "first"}:      # "the motor", "it", "the LEGO motor"
            return "motor"
        return None

    def run_motor(self, name, speed=50, seconds=2.0, cancel=None):
        canonical = self.find(name)
        if canonical is None:
            raise HardwareError(f"I don't know which motor {name} is. Say left, right, motor or servo.")
        if canonical == "servo":
            raise HardwareError("The servo turns to an angle instead of running. "
                                "Say something like: set the servo to 90 degrees.")
        try:
            speed = max(-100, min(100, int(round(float(speed)))))
            seconds = float(seconds)
        except (TypeError, ValueError):
            raise HardwareError("I need a speed and a number of seconds for the motor.") from None
        if not seconds == seconds:       # NaN
            raise HardwareError("I need a number of seconds for the motor.")
        seconds = max(0.0, min(MAX_RUN_S, seconds))
        label = _label(canonical)

        state = self._lego_state(max_age=1.0)
        if not state["ok"]:
            raise HardwareError("My LEGO motor service isn't answering, so I can't reach any LEGO motors.")
        if canonical not in state["devices"]:
            present = sorted(state["devices"])
            if present:
                raise HardwareError(f"I don't have a {label} connected. I do have: "
                                    + ", ".join(_label(p) for p in present) + ".")
            raise HardwareError(f"I don't have a {label} connected. No LEGO motors are on near me.")
        if cancel is not None and cancel.is_set():
            return f"Cancelled; the {label} didn't run."
        if speed == 0 or seconds <= 0:
            self._stop_lego(canonical)
            return f"Stopped the {label}."

        try:
            status, payload = self._http("POST", "/run",
                                         {"name": canonical, "speed": speed, "seconds": seconds},
                                         timeout=RUN_TIMEOUT)
        except Exception:
            self._stop_lego(canonical)          # in case it started after all
            self._mark_down()
            raise HardwareError("My LEGO motor service didn't answer, so the motor didn't run.") from None
        if status != 200 or not payload.get("ok"):
            err = str(payload.get("error") or f"error {status}")
            with self._lock:
                self._lego = None               # the device list changed; re-read next time
            if status == 404:
                raise HardwareError(f"I don't have a {label} connected any more.")
            raise HardwareError(f"The {label} didn't start: {err}.")

        end = self._clock() + seconds
        while True:
            remaining = end - self._clock()
            if remaining <= 0:
                break
            step = min(0.1, remaining)
            if cancel is not None:
                if cancel.wait(step):
                    self._stop_lego(canonical)
                    return f"Stopped the {label} early."
            else:
                time.sleep(step)
        direction = "" if speed >= 0 else " backwards"
        return f"Ran the {label}{direction} at speed {abs(speed)} for {seconds:g} seconds."

    def _stop_lego(self, name=None):
        try:
            self._http("POST", "/stop", {"name": name} if name else {}, timeout=STOP_TIMEOUT)
            return True
        except Exception:
            return False

    def _mark_down(self):
        with self._lock:
            self._lego = {"ok": False, "devices": {}, "error": "no answer", "t": self._clock()}

    def stop_all(self):
        """Stop every LEGO motor. Never raises. A servo keeps holding its
        angle (cutting its pulses could drop whatever it holds); use
        release_servo() for that."""
        try:
            self._stop_lego(None)
        except BaseException:   # noqa: BLE001 - must never raise, it's the /stop path
            pass

    def set_servo(self, angle, cancel=None):
        try:
            value = float(angle)
        except (TypeError, ValueError):
            raise HardwareError("Tell me a servo angle from 0 to 180 degrees.") from None
        if not 0 <= value <= 180:
            raise HardwareError("Servo angles go from 0 to 180 degrees.")
        value = int(round(value))
        pin = self._servo_pin()
        if pin is None:
            raise HardwareError("I don't know of a servo plugged into me. Tell me which pin, "
                                "like: I plugged a servo into pin 9.")
        if cancel is not None and cancel.is_set():
            return "Cancelled; the servo didn't move."
        result = self._servo_call(pin, value)
        if result == -2:
            raise HardwareError(f"My microcontroller says pin {pin} can't drive a servo.")
        return f"Moved the servo on pin {pin} to {value} degrees."

    def release_servo(self):
        """Stop the servo pulses (the servo goes limp). Raises HardwareError."""
        pin = self._servo_pin()
        if pin is None:
            raise HardwareError("I don't know of a servo plugged into me.")
        self._servo_call(pin, -1)
        return f"Released the servo on pin {pin}."

    def _servo_call(self, pin, angle):
        if self._bridge_call is None:
            raise HardwareError("I can't reach my microcontroller, so I can't move the servo.")
        try:
            result = self._bridge_call("servo", pin, angle)
        except Exception as e:
            text = str(e).lower()
            if "method" in text or "not found" in text or "not provided" in text:
                raise HardwareError("My microcontroller doesn't know the servo command yet. "
                                    "The new sketch needs to be uploaded.") from None
            if isinstance(e, TimeoutError) or "timeout" in text or "timed out" in text:
                raise HardwareError("My microcontroller didn't answer the servo command.") from None
            raise HardwareError("The servo command failed on my microcontroller.") from None
        try:
            return int(result)
        except (TypeError, ValueError):
            return angle

    def declare(self, kind, pin):
        kind_text = str(kind or "").lower()
        if "lego" in kind_text:
            return ("LEGO motors connect over Bluetooth by themselves; just turn the motor on near me "
                    "and I'll find it.")
        if "servo" not in kind_text:
            raise HardwareError(f"I can only drive a servo from a pin right now, not a {kind or 'part'}.")
        p = parse_pin(pin)
        if p is None or p not in SERVO_PINS:
            raise HardwareError(f"Pin {pin} can't drive a servo here. Use one of pins 2 to 13.")
        old = self._servo_pin()
        if old is not None and old != p and self._bridge_call is not None:
            try:
                self._bridge_call("servo", old, -1)     # stop pulsing the old pin
            except Exception:
                pass
        self._config["servo"] = {"pin": p, "declared_at": time.strftime("%Y-%m-%d %H:%M:%S")}
        try:
            self._save_config()
        except OSError:
            return f"Got it: a servo on pin {p}, but I couldn't save that, so I'll forget it after a restart."
        return f"Got it: a servo on pin {p}. Say: set the servo to 90 degrees."

    def describe(self):
        state = self._lego_state()
        parts = []
        if not state["ok"]:
            parts.append("LEGO bridge not reachable")
        else:
            by_device = {}
            for name, d in sorted(state["devices"].items()):
                key = (d.get("device") or "motor", d.get("address") or name)
                by_device.setdefault(key, []).append((name, bool(d.get("ready"))))
            if not by_device:
                parts.append("no LEGO motors")
            for (device, _addr), names in by_device.items():
                ready = "ready" if all(r for _n, r in names) else "not ready"
                parts.append(f"LEGO {device} ({', '.join(n for n, _r in names)}) {ready}")
            if state.get("error"):
                parts.append(f"LEGO bridge: {state['error']}")
        pin = self._servo_pin()
        if pin is None:
            parts.append("no servo declared")
        else:
            parts.append(f"servo on D{pin}" + ("" if self._bridge_call else " (no microcontroller link)"))
        return "; ".join(parts)

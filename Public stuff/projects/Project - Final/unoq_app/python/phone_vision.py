"""jim's eyes are the phone: the Jim Remote page runs the vision model.

jim has no webcam any more. When a command needs to see a part, jim sends a
request over MQTT to the phone that has Jim Remote open with its camera on.
The page looks through the camera, runs MobileCLIP-S0 itself, and answers:

    jim -> ME193/q/will/eye/req   {"v":1,"id":"<16 hex>","t":<ms>,"op":"look",
                                   "photo":"no"|"if_unsure"|"yes"}
    jim <- ME193/q/will/eye/res   {"v":1,"id":<same>,"t":<ms>,"ok":true,"err":null,
                                   "known":[...],"sure":true,"label":"servo motor",
                                   "guesses":[...],"how":"taught","score":0.91,
                                   "jpeg":"<base64>" (only when a photo was asked for)}

Other ops: "teach" (+name, answer has "count"), "forget" (+name, answer has
"removed"), "list" (just "known"), "cancel" (+target, no answer needed).
Both directions are sealed with eye_crypto (AES-GCM, key from the camera
key), so nobody else on the public broker can read them, fake an answer, or
make the phone take a photo.

The phone builds no sentences; every error becomes a NoCamera here whose
message finishes "I can't read part: ..." in skills.fill.

Threads: identify()/remember()/... run on jim's worker thread and wait for
the answer. on_response() runs on paho's network thread: it only decrypts,
matches the id and sets an Event, and it never blocks or raises.
"""

import base64
import binascii
import math
import secrets
import threading
import time

# A phone embeds one frame in ~0.6-1.2 s (WASM), and the camera may need ~2.5 s
# to come back after the page was in the background, plus two broker hops.
LOOK_S = 6.0            # a look without a photo
LOOK_PHOTO_S = 10.0     # with a photo the answer is ~40 KB bigger
TEACH_S = 12.0          # the phone takes TEACH_FRAMES photos ~300 ms apart
ERROR_GRACE_S = 1.5     # after an error answer, wait this long for an ok one: a second
                        # Jim Remote tab with Camera off must not beat the real phone
FORGET_S = 4.0
LIST_S = 2.0
POLL_S = 0.1            # how often a wait checks for /stop
MAX_NAME = 40

NO_KEY = "the phone camera isn't set up (no camera key on jim)"
NOT_ANSWERING = "the phone camera isn't answering (open Jim Remote and tap Camera)"
# The page's "err" codes -> the reason jim says after "I can't read part: ".
ERRORS = {
    "camera_off": "the phone camera is off (tap Camera in Jim Remote)",
    "model_loading": "the phone's vision model is still loading",
    "model_failed": "the phone's vision model failed to load",
    "busy": "the phone camera is busy with another request",
    # The page answers this while its AR view is open (the camera is in use there).
    "ar_open": "the phone is showing the AR view right now; close it and ask me again",
    "bad_request": "the phone didn't understand my request (reload Jim Remote)",
}


class NoCamera(Exception):
    """The phone can't look right now. The message is the reason, said to the user."""


class PhoneVision:
    def __init__(self, publish_raw, topic_req, topic_res, cam_key, codec=None,
                 look_s=LOOK_S, look_photo_s=LOOK_PHOTO_S, teach_s=TEACH_S,
                 forget_s=FORGET_S, list_s=LIST_S, clock=time.time):
        """publish_raw(topic, payload_bytes) sends one MQTT message.
        cam_key: the shared secret (None: every call raises NoCamera).
        codec: something with seal(topic, dict) -> bytes and open(topic, bytes)
        -> dict; by default AES-GCM with a key derived from cam_key."""
        self.publish_raw = publish_raw
        self.topic_req, self.topic_res = topic_req, topic_res
        self.look_s, self.look_photo_s = look_s, look_photo_s
        self.teach_s, self.forget_s, self.list_s = teach_s, forget_s, list_s
        self.clock = clock
        self.setup_error = None
        self.codec = codec
        if cam_key is None:
            self.codec, self.setup_error = None, NO_KEY
        elif codec is None:
            try:
                import eye_crypto
                self.codec = eye_crypto.AesCodec(cam_key)
            except Exception as e:           # e.g. the cryptography package is missing
                self.setup_error = f"the phone camera isn't set up ({e})"
        self._lock = threading.Lock()
        self._pending = {}           # id -> {"event": Event, "resp": dict or None}
        self.known = []              # taught labels, from the newest answer
        self.last_look = None        # the newest identify() result
        self.last_answer = None      # monotonic time of the newest accepted answer
        self.ignored = 0             # answers that didn't decrypt or matched no request

    # --- what skills.py calls ----------------------------------------------------
    def identify(self, photo="no", cancel=None):
        """Ask the phone what it sees. Returns {"sure", "label", "guesses",
        "how", "score", "jpeg"} (jpeg is bytes or None). Raises NoCamera, or
        skills.Cancelled if cancel is set while waiting."""
        timeout = self.look_s if photo == "no" else self.look_photo_s
        r = self._request("look", timeout, cancel, photo=photo)
        jpeg = None
        if isinstance(r.get("jpeg"), str) and r["jpeg"]:
            try:
                jpeg = base64.b64decode(r["jpeg"], validate=True)
            except (binascii.Error, ValueError):
                jpeg = None
        guesses = [str(g) for g in r.get("guesses") or [] if g][:2]
        result = {"sure": bool(r.get("sure")), "label": str(r.get("label") or ""),
                  "guesses": guesses, "how": str(r.get("how") or "nothing"),
                  "score": _number(r.get("score")), "jpeg": jpeg}
        if not result["guesses"] and result["label"]:
            result["guesses"] = [result["label"]]
        if result["how"] != "nothing" and not result["guesses"]:
            result["how"] = "nothing"        # an answer with nothing to say is "I don't see a part"
        self.last_look = result
        return result

    def remember(self, name, cancel=None):
        """Teach the part in front of the phone. Returns how many photos of it are stored."""
        r = self._request("teach", self.teach_s, cancel, name=name[:MAX_NAME])
        return int(_number(r.get("count")))

    def forget(self, name, cancel=None):
        """Returns how many stored photos were removed (0: no such part)."""
        r = self._request("forget", self.forget_s, cancel, name=name[:MAX_NAME])
        return int(_number(r.get("removed")))

    def known_parts(self, cancel=None):
        """The taught labels. Asks the phone, but if it doesn't answer, the
        list from the last answer is good enough ({known_parts} is not worth
        an error)."""
        try:
            self._request("list", self.list_s, cancel)
        except NoCamera:
            pass
        return list(self.known)

    def describe(self):
        """One line for /status."""
        if self.setup_error:
            return f"Phone camera: unavailable ({self.setup_error})"
        if self.last_answer is None:
            seen = "no answer yet"
        else:
            seen = f"last answered {time.monotonic() - self.last_answer:.0f}s ago"
        return f"Phone camera: {seen}, {len(self.known)} part(s) taught"

    # --- one request, one answer ----------------------------------------------------
    def _request(self, op, timeout, cancel, photo="no", name=None):
        if self.codec is None:
            raise NoCamera(self.setup_error or NO_KEY)
        rid = secrets.token_hex(8)
        msg = {"v": 1, "id": rid, "t": int(self.clock() * 1000), "op": op, "photo": photo}
        if name is not None:
            msg["name"] = name
        slot = {"event": threading.Event(), "resp": None, "err": None, "err_at": 0.0}
        with self._lock:
            self._pending[rid] = slot
        try:
            self._send(msg)
            deadline = time.monotonic() + timeout
            while not slot["event"].is_set():
                if cancel is not None and cancel.is_set():
                    self._send_cancel(rid)
                    from skills import Cancelled      # here, not at the top: skills imports this file
                    raise Cancelled()
                now = time.monotonic()
                if slot["err"] is not None and now - slot["err_at"] >= ERROR_GRACE_S:
                    break                    # only error answers came: say the first one
                left = deadline - now
                if left <= 0:
                    if slot["err"] is not None:
                        break
                    self._send_cancel(rid)   # a slow teach mustn't store photos jim gave up on
                    raise NoCamera(NOT_ANSWERING)
                slot["event"].wait(min(POLL_S, left))
        finally:
            with self._lock:
                self._pending.pop(rid, None)     # a late answer now matches nothing
        r = slot["resp"] if slot["resp"] is not None else slot["err"]
        if not r.get("ok"):
            err = r.get("err")
            raise NoCamera(ERRORS.get(err, f"the phone camera reported an error ({err})"))
        return r

    def _send(self, msg):
        try:
            self.publish_raw(self.topic_req, self.codec.seal(self.topic_req, msg))
        except Exception as e:                  # not connected, codec trouble...
            raise NoCamera(f"I couldn't send to the phone ({e})")

    def _send_cancel(self, target):
        """Tell the phone to drop a request (/stop). Best effort, no answer awaited."""
        msg = {"v": 1, "id": secrets.token_hex(8), "t": int(self.clock() * 1000),
               "op": "cancel", "photo": "no", "target": target}
        try:
            self.publish_raw(self.topic_req, self.codec.seal(self.topic_req, msg))
        except Exception as e:
            print(f"[eye] couldn't send cancel: {e!r}", flush=True)

    # --- paho's network thread ---------------------------------------------------------
    def on_response(self, payload):
        """An eye/res message arrived. Must never block or raise."""
        try:
            if self.codec is None:
                return
            try:
                r = self.codec.open(self.topic_res, payload)
            except ValueError:
                self.ignored += 1             # wrong key, tampered, or not for us
                return
            with self._lock:
                slot = self._pending.get(r.get("id"))
                if slot is None or slot["resp"] is not None:
                    self.ignored += 1         # late, replayed, or a stranger's id
                    return
                if not r.get("ok"):
                    # Keep the first error but wait (ERROR_GRACE_S) in case the
                    # phone that can actually see answers too.
                    if slot["err"] is None:
                        slot["err"], slot["err_at"] = r, time.monotonic()
                    return
                slot["resp"] = r
            if isinstance(r.get("known"), list):
                self.known = [str(k) for k in r["known"]][:100]
            self.last_answer = time.monotonic()
            slot["event"].set()
        except Exception as e:
            print(f"[eye] bad answer ignored: {e!r}", flush=True)


def _number(x):
    """A number from the phone's JSON, or 0.0 for anything odd (None, "x", NaN)."""
    try:
        x = float(x)
    except (TypeError, ValueError):
        return 0.0
    return x if math.isfinite(x) else 0.0

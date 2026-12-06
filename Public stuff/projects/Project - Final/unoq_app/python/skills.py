"""Runs a validated plan, one skill at a time.

The executor doesn't know about MQTT, the Bridge or the model. main.py
hands it four things:

  display   object with show(scene) / clear(); scenes come from matrix.py
  imu       imu.Imu (or anything with snapshot() / reset_yaw())
  publish   publish(topic, text) -> None
  status_fn () -> str, the same text /status sends

so the whole thing can be exercised on a laptop with fakes (see
tests/test_offline.py).

Live values in text/messages ({yaw}, {time}, ...) are filled in at the
moment the step runs, so "wait 5 seconds then tell me the yaw" reports the
yaw after the wait, not when the command arrived.
"""

import re
import threading
import time

import matrix

_PLACEHOLDER = re.compile(r"\{(\w+)\}")
MAX_SHOWN_TEXT = 80      # ~10 s of scrolling at most
MAX_SENT_MESSAGE = 1000


class Cancelled(Exception):
    pass


class SkillError(Exception):
    """A skill couldn't do its job; the message is said to the user."""


ASK = "\x00ask:"   # marks a {part} that is a question, not an error


def _with_article(name):
    """"a servo motor", "an ESP32 board", "an LED", "a USB-C cable", "a LEGO motor"."""
    name = name.strip()
    if re.match(r"^(a|an|the|my|your)\s", name, re.I):
        return name
    first = re.split(r"[\s-]", name)[0]
    if first.isupper() and first not in ("LEGO",):        # an acronym, spoken letter by letter
        vowel_sound = first[:1] in "AEFHILMNORSX"
    else:
        vowel_sound = name[:1].lower() in "aeiou"
    return ("an " if vowel_sound else "a ") + name


class Executor:
    def __init__(self, display, imu, publish, status_fn, default_topic, vision=None):
        self.display = display
        self.imu = imu
        self.vision = vision           # vision.PartVision, or None if it couldn't start
        self.publish = publish
        self.status_fn = status_fn
        self.default_topic = default_topic
        self._cancel = threading.Event()
        self.current = "idle"          # human-readable, read by /status

    # --- live values -------------------------------------------------------
    def _values(self, names):
        """Returns (values, missing): missing maps a name to why it can't be read."""
        values, missing = {}, {}
        if names & {"time", "date"}:
            now = time.localtime()
            values["time"] = time.strftime("%H:%M:%S", now)
            values["date"] = time.strftime("%Y-%m-%d", now)
        if "status" in names:
            values["status"] = self.status_fn()
        imu_names = names & {"yaw", "pitch", "roll", "temperature", "accel", "gyro"}
        if imu_names:
            snap = self.imu.snapshot()
            for n in sorted(imu_names):
                if not snap:
                    missing[n] = "no IMU is connected"
                elif n == "yaw" and not snap.get("calibrated", True):
                    missing[n] = "the gyro is still calibrating (keep me still for 2 seconds)"
                else:
                    values[n] = snap[n]
        if "known_parts" in names:
            known = self.vision.known_parts() if self.vision else []
            values["known_parts"] = ", ".join(known) if known else "none yet (show me a part and tell me what it is)"
        if "part" in names:
            self._look(values, missing)
        for n in names - set(values) - set(missing):
            missing[n] = "I have no such sensor"
        return values, missing

    def _look(self, values, missing):
        """Fill {part}. When jim isn't sure, it asks instead of guessing:
        missing["part"] holds the question, and fill() sends that instead."""
        if self.vision is None:
            missing["part"] = "my vision model isn't available"
            return
        from vision import NoCamera
        try:
            r = self.vision.identify()
        except NoCamera as e:
            missing["part"] = str(e)
            return
        except Exception as e:
            missing["part"] = f"my camera or vision model failed ({e})"
            return
        self.last_look = r
        if r["sure"]:
            values["part"] = _with_article(r["label"])
        else:
            g = [_with_article(x) for x in r["guesses"]]
            ask = f"{g[0]} or {g[1]}" if len(g) > 1 else g[0]
            missing["part"] = ASK + f"It looks like {ask}. What is it? Say \"this is a ...\" and I'll remember it."

    def fill(self, text, limit, short=False):
        """Fill live values, then cap the length: {status} alone can be
        hundreds of characters, and the caps in planner.validate only saw
        the template.

        If a value can't be read, the whole text becomes one honest
        sentence ("I can't read yaw: no IMU is connected") rather than
        "My yaw is unknown degrees". short=True gives "no yaw" for the
        matrix."""
        names = set(_PLACEHOLDER.findall(text))
        if names:
            values, missing = self._values(names)
            if missing:
                ask = missing.get("part", "")
                if ask.startswith(ASK):          # not an error: jim is asking about the part
                    return ("??" if short else "I'm not sure. " + ask[len(ASK):])[:limit]
                if short:
                    return "no " + " ".join(sorted(missing))
                why = "; ".join(sorted(set(missing.values())))
                return f"I can't read {' and '.join(sorted(missing))}: {why}."[:limit]
            text = _PLACEHOLDER.sub(lambda m: str(values[m.group(1)]), text)
        return text if len(text) <= limit else text[:limit - 3] + "..."

    # --- waiting that /stop can interrupt -----------------------------------
    def _sleep(self, seconds):
        if self._cancel.wait(seconds):
            raise Cancelled()

    def _check(self):
        """Call after anything slow that can't be interrupted (a camera look in
        fill(), ~1-2 s), so a /stop during it isn't undone by drawing or
        sending afterwards."""
        if self._cancel.is_set():
            raise Cancelled()

    # --- the skills ----------------------------------------------------------
    def run(self, steps, cancel=None):
        """Run every step. Returns a list of result strings (one per step).

        cancel: a threading.Event that /stop sets. The caller owns it and
        never clears it (main.py swaps in a fresh one for the next command),
        so a /stop can't be erased by a command that is just starting."""
        self._cancel = cancel or threading.Event()
        results = []
        try:
            for i, step in enumerate(steps, 1):
                if self._cancel.is_set():
                    raise Cancelled()
                self.current = f"step {i}/{len(steps)}: {describe(step)}"
                results.append(self._run_step(step))
        finally:
            self.current = "idle"
        return results

    def _run_step(self, step):
        skill = step["skill"]
        if skill == "show_text":
            text = self.fill(step["text"], MAX_SHOWN_TEXT, short=True)
            self._check()
            scene = matrix.TextScene(text)
            self.display.show(scene)
            # Don't move on (e.g. to "I am done") until the whole text has
            # been on screen once.
            self._sleep(scene.duration_once())
            return f"showed {text!r}"
        if skill == "show_icon":
            self.display.show(matrix.icon_frame(step["icon"]))
            return f"showed icon {step['icon']}"
        if skill == "clear_display":
            self.display.clear()
            return "cleared the display"
        if skill == "reset_yaw":
            self.imu.reset_yaw()
            return "yaw reset to 0"
        if skill == "wait":
            self._sleep(step["seconds"])
            return f"waited {step['seconds']:g}s"
        if skill == "send_message":
            topic = step["topic"] or self.default_topic
            message = self.fill(step["message"], MAX_SENT_MESSAGE)
            self._check()
            self.publish(topic, message)
            return f"sent {message!r} to {topic}"
        if skill == "remember_part":
            if self.vision is None:
                raise SkillError("my vision model isn't available")
            from vision import NoCamera
            try:
                n = self.vision.remember(step["name"])
            except NoCamera as e:
                raise SkillError(f"I can't see the part: {e}")
            msg = f"Got it: that's {_with_article(step['name'])}. I have {n} photo(s) of it now."
            self.publish(self.default_topic, msg)
            return msg
        if skill == "forget_part":
            n = self.vision.forget(step["name"]) if self.vision else 0
            msg = (f"Forgot {step['name']} ({n} photos)." if n
                   else f"I didn't know a part called {step['name']}.")
            self.publish(self.default_topic, msg)
            return msg
        if skill == "refuse":
            reason = step["reason"]
            self.publish(self.default_topic, f"Sorry, I can't do that: {reason}")
            return f"refused: {reason}"
        raise ValueError(f"unknown skill {skill}")


def describe(step):
    args = ", ".join(f"{k}={v!r}" for k, v in step.items() if k != "skill")
    return f"{step['skill']}({args})"

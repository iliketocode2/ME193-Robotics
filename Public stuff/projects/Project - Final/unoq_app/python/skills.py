"""Runs a validated plan, one skill at a time.

The executor doesn't know about MQTT, the Bridge or the model. main.py
hands it four things:

  display   object with show(scene) / clear(); scenes come from matrix.py
  imu       imu.Imu (or anything with snapshot() / reset_yaw())
  publish   publish(topic, text) -> None
  status_fn () -> str, the same text /status sends

and, optionally, the phone camera (phone_vision.PhoneVision, for {part},
remember_part, forget_part) and the web lookup (web_lookup.WebLookup, for
{part_web} and for a second opinion when the phone isn't sure), the motors
(hardware.HardwareHub: LEGO motors over Bluetooth, a servo on a pin) and the
build planner (build_plans.make_plan: wiring, code and parts to print, from
the parts jim has seen). The whole thing can be exercised on a laptop with
fakes (see tests/test_offline.py).

Live values in text/messages ({yaw}, {time}, ...) are filled in at the
moment the step runs, so "wait 5 seconds then tell me the yaw" reports the
yaw after the wait, not when the command arrived.
"""

import datetime
import json
import os
import re
import threading
import time

import matrix
from phone_vision import NoCamera

_PLACEHOLDER = re.compile(r"\{(\w+)\}")
MAX_SHOWN_TEXT = 80      # ~10 s of scrolling at most
MAX_SENT_MESSAGE = 1000
TIMEZONE = "America/New_York"   # {time}/{date}: the board's container clock is UTC


def _eastern_fallback(utc):
    """US Eastern without tzdata: EST (UTC-5), or EDT (UTC-4) from 2 a.m. on
    the second Sunday of March to 2 a.m. on the first Sunday of November
    (the US rule since 2007)."""
    def sunday(month, nth):
        first = datetime.datetime(utc.year, month, 1)
        return first + datetime.timedelta(days=(6 - first.weekday()) % 7 + 7 * (nth - 1))
    start = sunday(3, 2) + datetime.timedelta(hours=2 + 5)    # 2:00 EST = 07:00 UTC
    end = sunday(11, 1) + datetime.timedelta(hours=2 + 4)     # 2:00 EDT = 06:00 UTC
    naive = utc.replace(tzinfo=None)
    offset = -4 if start <= naive < end else -5
    return utc.astimezone(datetime.timezone(datetime.timedelta(hours=offset)))


def local_now(utc=None):
    """Now in America/New_York: zoneinfo if the container has tzdata,
    otherwise the fixed US Eastern DST rule above."""
    utc = utc or datetime.datetime.now(datetime.timezone.utc)
    try:
        from zoneinfo import ZoneInfo
        return utc.astimezone(ZoneInfo(TIMEZONE))
    except Exception:          # ImportError, ZoneInfoNotFoundError (no tzdata), ...
        return _eastern_fallback(utc)


class Cancelled(Exception):
    pass


class SkillError(Exception):
    """A skill couldn't do its job; the message is said to the user."""


ASK = "\x00ask:"         # marks a {part} that is a question, not an error
LOOKUP = "\x00lookup:"   # marks a {part_web} failure: "I can't look it up: <why>."
NO_WEB = "web lookup isn't set up on jim"


def _with_article(name):
    """"a servo motor", "an ESP32 board", "an LED", "a USB-C cable", "a LEGO motor"."""
    name = name.strip()
    if re.match(r"^(a|an|the|my|your|some)\s", name, re.I):
        return name
    first = re.split(r"[\s-]", name)[0]
    # "five bolts", "2 LEGO wheels", "jumper wires": no "a" (it said "a five bolts", Dec 6)
    last = name.split()[-1]
    if (re.match(r"^(?:\d+|two|three|four|five|six|seven|eight|nine|ten|twelve|several|many)$", first, re.I)
            or (len(last) > 3 and last.endswith("s") and not last.endswith(("ss", "us", "is")) and not last.isupper())):
        return name
    if first.isupper() and first not in ("LEGO",):        # an acronym, spoken letter by letter
        vowel_sound = first[:1] in "AEFHILMNORSX"
    else:
        vowel_sound = name[:1].lower() in "aeiou"
    return ("an " if vowel_sound else "a ") + name


def _part_key(name):
    """ "2 TT motors" and "TT motor" are the same part when adding or removing."""
    k = re.sub(r"^\d+\s+", "", str(name).strip().lower())
    return k[:-1] if k.endswith("s") and not k.endswith("ss") else k


class PartsStore:
    """The parts the user SAID they have ("I also have resistors and batteries"), kept in
    data/inventory.json on the board (data/ is never deployed or committed), so they
    survive restarts. Items: {"name", "known"}; known = a canonical name the planner knows."""

    MAX_PARTS = 100

    def __init__(self, path=None):
        self.path = path
        self.lock = threading.Lock()
        self.items = []
        if path and os.path.exists(path):
            try:
                with open(path, encoding="utf-8") as f:
                    saved = json.load(f)
                if not isinstance(saved, dict) or not isinstance(saved.get("parts"), list):
                    raise ValueError("not {\"parts\": [...]}")
                for i in saved["parts"]:
                    if isinstance(i, dict) and isinstance(i.get("name"), str) and i["name"].strip():
                        self.items.append({"name": i["name"].strip()[:40], "known": bool(i.get("known"))})
                self.items = self.items[-self.MAX_PARTS:]
            except (OSError, ValueError, TypeError, KeyError, AttributeError) as e:
                # a bad file never stops jim: keep it aside for a look, start empty
                self.items = []
                try:
                    os.replace(path, path + ".bad")
                except OSError:
                    pass
                print(f"[inventory] unreadable {path} ({e!r}); moved to .bad, starting empty", flush=True)

    def parts(self):
        with self.lock:
            return [dict(i) for i in self.items]

    def __len__(self):
        with self.lock:
            return len(self.items)

    def add(self, items):
        """Returns the names added or updated ("2 TT motors" replaces "TT motor")."""
        changed = []
        with self.lock:
            for item in items:
                key = _part_key(item["name"])
                old = next((i for i in self.items if _part_key(i["name"]) == key), None)
                if old is None:
                    old = {"name": item["name"], "known": bool(item.get("known"))}
                    changed.append(item["name"])
                else:
                    self.items.remove(old)       # said again: it's the newest (the newest driver wins)
                    if old["name"] != item["name"] and re.match(r"\d", item["name"]):
                        old["name"] = item["name"]
                        changed.append(item["name"])
                self.items.append(old)
            self.items = self.items[-self.MAX_PARTS:]
            self._save()
        return changed

    def clear(self):
        with self.lock:
            n = len(self.items)
            self.items = []
            self._save()
            return n

    def remove(self, names):
        removed = []
        with self.lock:
            for name in names:
                key = _part_key(name)
                keep = [i for i in self.items if _part_key(i["name"]) != key]
                if len(keep) < len(self.items):
                    removed.append(name)
                self.items = keep
            self._save()
        return removed

    def _save(self):
        if not self.path:
            return
        tmp = self.path + ".tmp"
        try:
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump({"parts": self.items}, f)
            os.replace(tmp, self.path)
        except OSError as e:
            print(f"[inventory] couldn't save: {e}", flush=True)


def _an(n):
    """ "an 8 by 5", "an 11 by 6", "a 10 by 6"."""
    return "an" if str(n).startswith("8") or n in (11, 18) else "a"


def _spoken_names(name):
    """The inventory names a spoken part could be stored under ("the battery" -> "battery pack")."""
    try:
        import planner                     # standard library only; imported here to keep skills light
        found = [p["name"] for p in planner.parse_parts(name) if p["known"]]
    except Exception:
        found = []
    return found + [re.sub(r"^(?:the|my|a|an|some)\s+", "", str(name).strip(), flags=re.I)]


def _join(items):
    items = list(items)
    if len(items) <= 1:
        return "".join(items)
    return ", ".join(items[:-1]) + " and " + items[-1]


class Executor:
    def __init__(self, display, imu, publish, status_fn, default_topic, vision=None, web=None,
                 hardware=None, builder=None, plan_topic=None, parts=None):
        self.display = display
        self.imu = imu
        self.vision = vision           # phone_vision.PhoneVision, or None
        self.web = web                 # web_lookup.WebLookup, or None
        self.hardware = hardware       # hardware.HardwareHub, or None
        self.builder = builder         # the build_plans module (make_plan, summary), or None
        self.plan_topic = plan_topic   # where build plans go as JSON (the phone shows them)
        self.seen = {}                 # part name (lowercase) -> as said: parts jim identified or was taught
        self.parts = parts if parts is not None else PartsStore()   # what the user said they have
        self.last_goal = None          # the last build plan's goal: "the pins are too tight" re-sizes its parts
        self.cad_tweaks = {}           # what the user said about the printed parts: {"hole_d", "nx", "ny", "apart"}
        self.asked_at = None           # when jim last asked "What is it?" (the next answer names the part)
        self.publish = publish
        self.status_fn = status_fn
        self.default_topic = default_topic
        self._cancel = threading.Event()
        self.current = "idle"          # human-readable, read by /status
        self.topics = []               # extra topics the command named (refusals go there too)
        # reply_fn(text, topics): one sentence to the default topic and every
        # named topic as one fan-out (main.reply, so an /ask caller hears it
        # once). None: a plain publish per topic.
        self.reply_fn = None
        # data/last_plan.json: the last design jim made (not a refusal), which /robot use activates.
        self.last_plan_path = None
        self.suggestion = None         # (goal, monotonic time): the closest build jim just offered

    # --- live values -------------------------------------------------------
    def _values(self, names):
        """Returns (values, missing): missing maps a name to why it can't be read."""
        values, missing = {}, {}
        if names & {"time", "date"}:
            now = local_now()
            values["time"] = now.strftime("%H:%M:%S")
            values["date"] = now.strftime("%Y-%m-%d")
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
            known = self.vision.known_parts(cancel=self._cancel) if self.vision else []
            values["known_parts"] = ", ".join(known) if known else "none yet (show me a part and tell me what it is)"
        if "part" in names:
            self._look(values, missing)
        if "part_web" in names:
            self._look_web(values, missing)
        for n in names - set(values) - set(missing):
            missing[n] = "I have no such sensor"
        return values, missing

    def _web_ready(self):
        try:
            return self.web is not None and self.web.available()
        except Exception:
            return False

    def _look(self, values, missing):
        """Fill {part}. When jim isn't sure, it asks instead of guessing:
        missing["part"] holds the question, and fill() sends that instead.
        If web lookup is set up, an unsure phone also sends its photo, and
        the web's answer goes into the question as a hint."""
        if self.vision is None:
            missing["part"] = "my vision model isn't available"
            return
        web = self._web_ready()
        try:
            r = self.vision.identify(photo="if_unsure" if web else "no", cancel=self._cancel)
        except NoCamera as e:
            missing["part"] = str(e)
            return
        except Cancelled:
            raise
        except Exception as e:
            missing["part"] = f"my camera or vision model failed ({e})"
            return
        self._check()
        self.last_look = r
        if r["how"] == "nothing" or not r["guesses"]:
            missing["part"] = ASK + "I don't see a part. Hold it up to the phone camera, inside the square."
            return
        if r["sure"]:
            self._saw(r["label"])
            values["part"] = _with_article(r["label"])
            return
        # Short, because it's spoken: one guess or two, then the question (was 4 sentences, ~6 s).
        g = [_with_article(x) for x in r["guesses"]]
        question = f"I think it's {g[0]}, or maybe {g[1]}." if len(g) > 1 else f"I think it's {g[0]}."
        if web and r.get("jpeg"):
            try:
                name = self.web.identify(r["jpeg"], hints=list(r["guesses"]), cancel=self._cancel)
                if name:
                    question += f" A web search says it's {_with_article(name)}."
            except Exception as e:        # LookupFailed, or anything odd: just leave the hint out
                print(f"[web] no hint: {e}", flush=True)
            self._check()
        missing["part"] = ASK + question + " What is it?"
        self.asked_at = time.monotonic()  # a short answer next ("an Arduino Uno Q") names the part

    def _look_web(self, values, missing):
        """Fill {part_web} ("look it up"): a photo from the phone, named by a
        web search. Any failure becomes "I can't look it up: <why>."."""
        if not self._web_ready():
            why = ""
            if self.web is not None:
                try:
                    why = self.web.why_not()
                except Exception:
                    pass
            missing["part_web"] = LOOKUP + (why or NO_WEB)
            return
        if self.vision is None:
            missing["part_web"] = LOOKUP + "my vision model isn't available"
            return
        try:
            r = self.vision.identify(photo="yes", cancel=self._cancel)
        except NoCamera as e:
            missing["part_web"] = LOOKUP + str(e)
            return
        except Cancelled:
            raise
        except Exception as e:
            missing["part_web"] = LOOKUP + f"my camera failed ({e})"
            return
        self._check()
        self.last_look = r
        if not r.get("jpeg"):
            missing["part_web"] = LOOKUP + "the phone didn't send a photo"
            return
        try:
            name = self.web.identify(r["jpeg"], hints=list(r["guesses"]), cancel=self._cancel)
        except Exception as e:            # web_lookup.LookupFailed: its message is the reason
            self._check()
            missing["part_web"] = LOOKUP + (str(e) or "the web search failed")
            return
        self._check()
        if not name:
            missing["part_web"] = LOOKUP + "the web search found nothing"
            return
        values["part_web"] = _with_article(name)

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
                    return ("??" if short else ask[len(ASK):])[:limit]
                failed = missing.get("part_web", "")
                if failed.startswith(LOOKUP):    # its own sentence, said as is
                    return ("no web" if short else f"I can't look it up: {failed[len(LOOKUP):]}.")[:limit]
                if short:
                    return "no " + " ".join(sorted(missing))
                if "part" in missing:
                    # The camera is the thing to fix; keep its sentence whole so
                    # the page recognises it ("I can't read part: the phone camera is off ...").
                    return f"I can't read part: {missing['part']}."[:limit]
                why = "; ".join(sorted(set(missing.values())))
                return f"I can't read {' and '.join(sorted(missing))}: {why}."[:limit]
            text = _PLACEHOLDER.sub(lambda m: str(values[m.group(1)]), text)
        return text if len(text) <= limit else text[:limit - 3] + "..."

    # --- waiting that /stop can interrupt -----------------------------------
    def _sleep(self, seconds):
        if self._cancel.wait(seconds):
            raise Cancelled()

    def _check(self):
        """Call after anything slow (a phone look or a web lookup in fill()),
        so a /stop during it isn't undone by drawing or sending afterwards."""
        if self._cancel.is_set():
            raise Cancelled()

    # --- the skills ----------------------------------------------------------
    def run(self, steps, cancel=None, topics=()):
        """Run every step. Returns a list of result strings (one per step).

        cancel: a threading.Event that /stop sets. The caller owns it and
        never clears it (main.py swaps in a fresh one for the next command),
        so a /stop can't be erased by a command that is just starting.

        topics: topics the command named (planner.named_topics, already
        checked against the forbidden ones). A refusal goes there as well
        as to the default topic, so 'show a cat ... send on topic fred'
        tells fred why nothing came."""
        self._cancel = cancel or threading.Event()
        self.topics = [t for t in topics if t and t != self.default_topic]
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
            if not self.imu.snapshot():
                raise SkillError("I can't reset yaw: no IMU is connected.")
            self.imu.reset_yaw()          # also re-measures the gyro bias (board must be still ~2 s)
            return "yaw reset to 0 (re-measuring the gyro bias; keep the board still for 2 s)"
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
            try:
                n = self.vision.remember(step["name"], cancel=self._cancel)
            except NoCamera as e:
                raise SkillError(f"I can't see the part: {e}")
            self._check()
            self._saw(step["name"])
            msg = f"Got it: that's {_with_article(step['name'])}. I have {n} photo(s) of it now."
            self.publish(self.default_topic, msg)
            return msg
        if skill == "forget_part":
            # "forget the battery": the camera's photos AND a part the user said they have
            removed = self.parts.remove(_spoken_names(step["name"]))
            camera_off = None
            try:
                n = self.vision.forget(step["name"], cancel=self._cancel) if self.vision else 0
            except NoCamera as e:
                if not removed:
                    raise SkillError(f"I can't see the part: {e}")
                n, camera_off = 0, str(e)
            self._check()
            if n and removed:
                msg = f"Forgot {step['name']} ({n} photos) and took {_join(removed)} off your parts list."
            elif n:
                msg = f"Forgot {step['name']} ({n} photos)."
            elif removed:
                msg = f"Took {_join(removed)} off your parts list."
                if camera_off:
                    msg += f" (The camera is off, so I couldn't check its photos: {camera_off}.)"
            else:
                msg = f"I didn't know a part called {step['name']}."
            self.publish(self.default_topic, msg)
            return msg
        if skill in ("run_motor", "set_servo"):
            return self._move(step)
        if skill == "stop_motors":
            if self.hardware is not None:
                self.hardware.stop_all()
            msg = "Motors stopped."
            self.publish(self.default_topic, msg)
            return msg
        if skill == "build_plan":
            return self._build(step["goal"])
        if skill == "run_robot":
            return self._run_robot(step)
        if skill == "build_suggested":
            goal = self.take_suggestion()
            if not goal:
                raise SkillError("I haven't offered a build in the last few minutes. Tell me what to build")
            return self._build(goal)
        if skill == "suggest_build":
            return self._suggest(step.get("send", True))
        if skill == "declare_servo":
            if self.hardware is None:
                raise SkillError("my motor controller isn't available")
            try:
                msg = self.hardware.declare("servo", step["pin"])
            except Exception as e:          # HardwareError: its message says why
                raise SkillError(str(e) or "I couldn't set up the servo")
            msg = msg if isinstance(msg, str) and msg else f"Okay, the servo is on pin D{step['pin']}."
            self.publish(self.default_topic, msg)
            return msg
        if skill == "update_inventory":
            return self._update_inventory(step.get("add", []), step.get("remove", []))
        if skill == "list_inventory":
            return self._list_inventory()
        if skill == "cad_feedback":
            return self._cad(step.get("text", ""))
        if skill == "say":
            self.publish(self.default_topic, step["text"][:MAX_SENT_MESSAGE])
            return f"said {step['text'][:40]!r}"
        if skill == "refuse":
            reason = step["reason"]
            text = f"Sorry, I can't do that: {reason}"
            if self.reply_fn is not None:
                self.reply_fn(text, self.topics)
            else:
                for topic in [self.default_topic] + self.topics:
                    self.publish(topic, text)
            return f"refused: {reason}"
        raise ValueError(f"unknown skill {skill}")


    # --- motors and build plans ------------------------------------------------
    def _saw(self, name):
        name = str(name).strip()
        if name:
            self.seen[name.lower()] = name

    def inventory(self):
        """Every part jim knows the user has: identified this session, taught (the phone's
        list), or said ("I have a battery"). Said parts jim doesn't know are left out here, so
        they never fill a "need" (list_inventory still says them)."""
        camera = self._camera_parts()
        parts = {c.lower(): c for c in camera}
        spoken = self.parts.parts()
        merge = getattr(self.builder, "merge_inventory", None)
        if merge is not None:
            return merge(camera, spoken)
        return camera + [i["name"] for i in spoken if i["known"] and i["name"].lower() not in parts]

    def _camera_parts(self):
        parts = dict(self.seen)
        if self.vision is not None:
            for k in getattr(self.vision, "known", []) or []:
                parts.setdefault(str(k).lower(), str(k))
        return sorted(parts.values(), key=str.lower)

    def _update_inventory(self, add, remove):
        if remove == ["*"]:                    # "remove everything from my inventory"
            n = self.parts.clear()
            msg = (f"Got it: I cleared the {n} part(s) you told me about. Parts you showed the camera stay; "
                   "say \"forget ...\" for those.")
            self._check()
            self.publish(self.default_topic, msg)
            return msg
        if add:
            self.parts.add(add)
        removed = self.parts.remove(remove) if remove else []
        bits = []
        if add:                    # everything said, also parts already noted ("I have a battery now")
            bits.append(f"you have {_join(i['name'] for i in add)}")
        if removed:
            bits.append(f"removed {_join(removed)}")
        elif remove:
            bits.append(f"you hadn't told me about {_join(remove)} (for a part you showed the camera, "
                        f"say \"forget ...\")")
        msg = "Got it: " + "; ".join(bits) + f". You've told me about {len(self.parts)} part(s)."
        self._check()
        self.publish(self.default_topic, msg[:MAX_SENT_MESSAGE])
        return msg

    def _list_inventory(self):
        if self.vision is not None:
            try:
                self.vision.known_parts(cancel=self._cancel)
            except Cancelled:
                raise
            except Exception:
                pass
        names = self._camera_parts()
        lower = {n.lower() for n in names}
        names += [i["name"] for i in self.parts.parts() if i["name"].lower() not in lower]
        msg = (f"You have {_join(names)}." if names else
               "I don't know your parts yet. Show me one and say \"this is a ...\", or tell me \"I have ...\".")
        self._check()
        self.publish(self.default_topic, msg[:MAX_SENT_MESSAGE])
        return f"listed {len(names)} parts"

    def _cad(self, text):
        """Feedback on the printed parts: re-size them if it's something jim can change
        ("the pins are too tight", "make the plate 10 by 6"), otherwise say what they are.
        Remarks are kept by kind (holes, plate, bolt spacing), newest wins, and every later
        plan and suggestion uses them."""
        b = self.builder
        asked = b.size_tweaks(text) if b is not None and hasattr(b, "size_tweaks") else {}
        facts = getattr(b, "CAD_FACTS", None) or ("I make the printed parts for each build plan; "
                                                  "open the Build tab to preview and download them.")
        if not asked:
            self._check()
            self.publish(self.default_topic, facts[:MAX_SENT_MESSAGE])
            return "said what the printed parts are"
        self.cad_tweaks.update(asked)
        goal = self.last_goal or "a robot car"
        hw, parts = self._hw_and_parts()
        plan = b.make_plan(goal, parts, hw, tweak=dict(self.cad_tweaks))
        stl = {s_.get("name"): s_.get("params", {}) for s_ in plan.get("stl", [])}
        title = plan.get("goal") or goal
        done, notes = [], []
        if "hole_d" in asked and stl:
            done.append(f"pin holes {asked['hole_d']:g} mm (standard is 4.8)")
        if "nx" in asked:
            if "chassis_plate" in stl:
                got = stl["chassis_plate"]
                done.append(f"{_an(got['nx'])} {got['nx']} by {got['ny']} hole plate")
                # the limits for this kind of build (a car's plate carries more than an arm's base)
                kind = b.plate_kind(goal) if hasattr(b, "plate_kind") else "car"
                try:
                    (lo_x, lo_y), (hi_x, hi_y) = b.plate_limits(kind)
                except TypeError:            # an older planner without per-kind limits
                    (lo_x, lo_y), (hi_x, hi_y) = b.plate_limits()
                want = (asked["nx"], asked["ny"])
                if (got["nx"], got["ny"]) != want:
                    # judged on what was ASKED, so "20 by 12" isn't called too small
                    small = want[0] < lo_x or want[1] < lo_y
                    big = want[0] > hi_x or want[1] > hi_y
                    one = (lo_x, lo_y) == (hi_x, hi_y)
                    span = (f"{title}'s plate is always {lo_x} by {lo_y}" if one
                            else f"plates for {title} go from {lo_x} by {lo_y} to {hi_x} by {hi_y} holes")
                    if small and not big:
                        notes.append(f"{want[0]} by {want[1]} is smaller than I make for {title}; "
                                     + (f"its plate is always {lo_x} by {lo_y}" if one else f"the smallest is {lo_x} by {lo_y}"))
                    elif big and not small:
                        notes.append(f"{want[0]} by {want[1]} is bigger than I make; the largest is {hi_x} by {hi_y}")
                    else:
                        notes.append(span)
            else:
                notes.append(f"{title} has no chassis plate, so I'll use {asked['nx']} by {asked['ny']} "
                             "the next time you ask for a robot car")
        if "apart" in asked:
            if "tt_motor_mount" in stl:
                got = 2 * stl["tt_motor_mount"]["slot_dy"]
                done.append(f"motor bolt holes {got:g} mm apart")
                lo, hi = b.bolt_limits()
                if got != asked["apart"]:
                    notes.append(f"{hi:g} mm is the widest the mount allows" if asked["apart"] > hi
                                 else f"{lo:g} mm is the narrowest the mount allows")
            else:
                notes.append(f"{title} has no TT motor mount, so I'll use that spacing next time")
        if done:
            msg = f"Done: {_join(done)} for {title}."
            if notes:
                msg += " " + "; ".join(notes)[:1].upper() + "; ".join(notes)[1:] + "."
            msg += " Open the Build tab to preview and download them."
        else:
            msg = "; ".join(notes)[:1].upper() + "; ".join(notes)[1:] + "." if notes else facts
        self._check()
        if done and self.plan_topic and _has_build_content(plan):
            self.publish(self.plan_topic, json.dumps(plan))
        self.publish(self.default_topic, msg[:MAX_SENT_MESSAGE])
        return msg

    def _motor_name(self, wanted):
        """The connected motor the user means, or None."""
        if self.hardware is None:
            return None
        try:
            name = self.hardware.find(wanted)
            if not name:
                return None
            info = self.hardware.motors().get(name)       # only what's actually there right now
            return name if info and info.get("ready") else None
        except Exception as e:
            print(f"[hw] find {wanted!r}: {e!r}", flush=True)
            return None

    def _move(self, step):
        """run_motor / set_servo on the real hardware if it's there; otherwise
        a build plan for it, said out loud and sent to the phone."""
        if step["skill"] == "set_servo":
            wanted, what = "servo", f"turn the servo to {step['angle']} degrees"
        else:
            wanted = step["motor"]
            what = (f"run the {wanted} motor" if wanted in ("left", "right") else
                    "run both motors" if wanted == "both" else f"run the {wanted}" if wanted == "servo" else "run a motor")
        if wanted == "both":
            names = [self._motor_name("left"), self._motor_name("right")]
            names = names if all(names) else []
        else:
            name = self._motor_name(wanted)
            if not name and wanted == "motor":
                # "run the motor" with only a Double Motor: its sides are "left"/"right"
                name = next((n for n in (self._motor_name(w) for w in ("motor2", "left", "right")) if n), None)
            names = [name] if name else []
        if not names:
            missing = ("a servo" if wanted == "servo" else f"a {wanted} motor" if wanted in ("left", "right")
                       else "two motors" if wanted == "both" else "a motor")
            return self._build(what, lead=f"I don't have {missing} connected.")
        try:
            if step["skill"] == "set_servo":
                self.hardware.set_servo(step["angle"], cancel=self._cancel)
                msg = f"Servo at {step['angle']} degrees."
            else:
                errors = []

                def run(n):
                    try:
                        self.hardware.run_motor(n, step["speed"], step["seconds"], cancel=self._cancel)
                    except Exception as e:      # HardwareError: its message is the reason
                        errors.append(str(e) or repr(e))
                threads = [threading.Thread(target=run, args=(n,), daemon=True) for n in names]
                for t in threads:
                    t.start()
                for t in threads:
                    t.join()
                if errors:
                    raise SkillError(f"the motor didn't run ({errors[0]})")
                direction = " backwards" if step["speed"] < 0 else ""
                which = "both motors" if len(names) > 1 else f"the {names[0]} motor" if names[0] in ("left", "right") else "the motor"
                secs = step["seconds"]
                msg = f"Ran {which}{direction} for {secs:g} second{'' if secs == 1 else 's'} at {abs(step['speed'])}%."
        except SkillError:
            raise
        except Exception as e:
            if self.hardware is not None:
                self.hardware.stop_all()
            raise SkillError(f"the motor didn't run ({e})")
        self._check()
        self.publish(self.default_topic, msg)
        return msg

    SUGGESTION_S = 300.0

    def _remember_suggestion(self, plan):
        """A refusal's closest build, or an unclear goal's first example: what "yes, build that" builds."""
        goal = None
        if isinstance(plan, dict):
            ref = plan.get("refusal") or {}
            if isinstance(ref, dict) and ref.get("closest"):
                goal = str(ref["closest"])
            elif plan.get("route") == "unclear" and plan.get("examples"):
                goal = str(plan["examples"][0])
        self.suggestion = (goal, time.monotonic()) if goal else None

    def has_suggestion(self):
        s = self.suggestion
        return bool(s) and time.monotonic() - s[1] < self.SUGGESTION_S

    def take_suggestion(self):
        """The offered build if it's fresh (used once), else None."""
        s, self.suggestion = self.suggestion, None
        return s[0] if s and time.monotonic() - s[1] < self.SUGGESTION_S else None

    def _save_last_plan(self, plan):
        """Keep the newest real design for /robot use. Refusals and "I don't know" plans don't replace it."""
        if (not self.last_plan_path or not isinstance(plan, dict) or plan.get("refusal")
                or not plan.get("modules")):
            return
        try:
            tmp = self.last_plan_path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(plan, f)
            os.replace(tmp, self.last_plan_path)
        except OSError as e:
            print(f"[build] couldn't save the last plan: {e}", flush=True)

    def _run_robot(self, step):
        """A behavior of the composed robot activated with /robot use (plan G3); rule-only."""
        if self.hardware is None or not hasattr(self.hardware, "run_robot"):
            raise SkillError("my robot runtime isn't available")
        behavior = None if step.get("behavior") in (None, "default") else step["behavior"]
        self.current = f"robot: {behavior or 'its main job'}"
        try:
            if behavior == "rtt":           # /robot rtt, /robot raw A2, /robot call ...: board-session tools
                msg = self.hardware.robot_rtt()
            elif behavior == "raw":
                msg = self.hardware.robot_raw(step.get("arg") or "")
            elif behavior == "call":
                name, *args = (step.get("arg") or "").split()
                msg = self.hardware.robot_debug_call(name, [int(a) for a in args], cancel=self._cancel)
            else:
                msg = self.hardware.run_robot(behavior, step.get("seconds"), step.get("arg"), cancel=self._cancel)
        except Exception as e:          # HardwareError: its message is the reason
            self._check()               # a /stop during the run: say nothing more
            why = str(e) or "the robot didn't run"
            raise SkillError(why[:1].lower() + why[1:])     # said as "Sorry, no robot is active. ..."
        self._check()
        self.publish(self.default_topic, msg[:MAX_SENT_MESSAGE])
        return msg

    def take_question(self, window_s=60.0):
        """True if jim asked "What is it?" less than window_s ago. Used once: the
        next command is the answer or it isn't."""
        asked, self.asked_at = self.asked_at, None
        return asked is not None and time.monotonic() - asked < window_s

    def _hw_and_parts(self):
        """What's connected, and every part the user has (the phone's taught list
        refreshed first: after a reboot it's empty until the phone answers once)."""
        hw = {}
        if self.hardware is not None:
            try:
                hw = self.hardware.motors()
            except Exception:
                hw = {}
        if self.vision is not None:
            try:
                self.vision.known_parts(cancel=self._cancel)
            except Cancelled:
                raise
            except Exception:
                pass             # no phone: use what we have
        return hw, self.inventory()

    def _suggest(self, send=True):
        """ "What can I build with my parts?": the best build for the inventory."""
        if self.builder is None or not hasattr(self.builder, "suggest"):
            raise SkillError("my build planner isn't available")
        hw, parts = self._hw_and_parts()
        if self.cad_tweaks:     # the fit and sizes the user asked for earlier
            plan = self.builder.suggest(parts, hw, tweak=dict(self.cad_tweaks))
        else:
            plan = self.builder.suggest(parts, hw)
        if plan.get("code", {}).get("text") and plan.get("goal"):
            self.last_goal = plan["goal"]
        said = plan.get("summary", "")
        self._check()          # a /stop during the phone refresh: send nothing
        if send and self.plan_topic and plan.get("code", {}).get("text"):
            self.publish(self.plan_topic, json.dumps(plan))
        elif not send:
            said = re.split(r"(?<=[.!?])\s", said, maxsplit=1)[0]   # a build_plan step follows with the details
        self.publish(self.default_topic, said[:MAX_SENT_MESSAGE])
        return f"suggested builds ({len(parts)} parts)"

    def _build(self, goal, lead=""):
        if self.builder is None:
            raise SkillError("my build planner isn't available")
        hw, parts = self._hw_and_parts()
        if self.cad_tweaks:         # "the pins are too tight" earlier: keep that fit
            plan = self.builder.make_plan(goal, parts, hw, tweak=dict(self.cad_tweaks))
        else:
            plan = self.builder.make_plan(goal, parts, hw)
        self.last_goal = goal
        self._save_last_plan(plan)
        self._remember_suggestion(plan)
        said = self.builder.summary(plan)
        msg = f"{lead} {said}".strip() if lead else said
        self._check()          # after a /stop, neither the plan nor the summary goes out
        if self.plan_topic and _has_build_content(plan):
            self.publish(self.plan_topic, json.dumps(plan))
        self.publish(self.default_topic, msg[:MAX_SENT_MESSAGE])
        return f"build plan for {goal!r}"


def _has_build_content(plan):
    """Worth sending to the phone page: some wiring or a part to print, or a refusal
    (its reason and the closest build jim can make go on the Build tab, plan G5). A plan
    with none of these (e.g. "I don't know how to build that") is only said."""
    if not isinstance(plan, dict):
        return False
    return bool(plan.get("wiring")) or bool(plan.get("stl")) or bool(plan.get("refusal"))


def describe(step):
    args = ", ".join(f"{k}={v!r}" for k, v in step.items() if k != "skill")
    return f"{step['skill']}({args})"

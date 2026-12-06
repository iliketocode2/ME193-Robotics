"""Laptop-side checks for web_lookup.py, with a fake Gemini/Claude client.

    my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_web_lookup.py"

No network, no API key, no google-genai needed.
"""

import os
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "unoq_app" / "python"))

import web_lookup  # noqa: E402
from web_lookup import LookupFailed, WebLookup, clean_answer  # noqa: E402

FAILS = 0
JPEG = b"\xff\xd8\xff\xe0fake jpeg\xff\xd9"


def check(name, got, want):
    global FAILS
    ok = got == want
    FAILS += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name}")
    if not ok:
        print(f"     got:  {got}\n     want: {want}")


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


class Factory:
    """client_factory(provider, key, model, timeout_s) -> client with generate()."""

    def __init__(self, answers=None, fail_search=False, fail_all=False, block=None):
        self.answers = answers or {}
        self.fail_search = fail_search
        self.fail_all = fail_all
        self.block = block              # threading.Event: generate() waits for it
        self.calls = []                 # (provider, model, search, prompt)

    def __call__(self, provider, key, model, timeout_s):
        factory = self

        class Client:
            def generate(self, jpeg, prompt, search):
                factory.calls.append((provider, model, search, prompt))
                if factory.block is not None:
                    factory.block.wait(5)
                if factory.fail_all and provider == "gemini":
                    raise RuntimeError("500 internal")
                if search and factory.fail_search:
                    raise RuntimeError("400 tool not supported")
                return factory.answers.get(provider, "SG90 micro servo")
        return Client()


def setup(files=None, factory=None):
    d = tempfile.mkdtemp()
    for name, text in (files or {}).items():
        with open(os.path.join(d, name), "w", encoding="utf-8") as f:
            f.write(text)
    clock = Clock()
    return WebLookup(d, clock=clock, client_factory=factory or Factory()), clock, d


def reason(fn):
    try:
        fn()
        return None
    except LookupFailed as e:
        return str(e)


KEY = {"gemini_key.txt": "test-key\n"}

# --- no key -------------------------------------------------------------------------
w, clock, d = setup()
check("no key: unavailable", w.available(), False)
check("no key: why_not", w.why_not(), "web lookup isn't set up on jim")
check("no key: identify raises the reason", reason(lambda: w.identify(JPEG)), "web lookup isn't set up on jim")
check("no key: describe says why", w.describe(), "web lookup: off (no key in data/gemini_key.txt)")
with open(os.path.join(d, "gemini_key.txt"), "w") as f:
    f.write("added-later")
check("key added later: available without restart", w.available(), True)
check("empty key file counts as no key", setup({"gemini_key.txt": " \n"})[0].available(), False)
check("no SDK + no factory: unavailable (laptop has no google-genai)",
      WebLookup(d).available(), web_lookup._sdk_installed("gemini"))

# --- success + cleaning -------------------------------------------------------------
f = Factory({"gemini": '**"SG90 Micro Servo."**\nIt is a small servo.'})
w, clock, d = setup(KEY, f)
check("available with a key", (w.available(), w.why_not()), (True, None))
check("success: cleaned answer", w.identify(JPEG, hints=["a hobby servo motor", "a DC motor"]), "SG90 Micro Servo")
provider, model, search, prompt = f.calls[0]
check("first try: gemini default model with search", (provider, model, search),
      ("gemini", "gemini-2.5-flash-lite", True))
check("prompt carries the phone's guesses", prompt.endswith("guessed: a hobby servo motor, a DC motor."), True)
check("prompt without hints has no guess sentence", "guessed" in web_lookup.make_prompt(()), False)
check("describe counts lookups", w.describe(), "web lookup: gemini-2.5-flash-lite, 1/40 today")

w, clock, d = setup(dict(KEY, **{"gemini_model.txt": "gemini-3.1-flash-lite\n"}), f2 := Factory())
w.identify(JPEG)
check("gemini_model.txt overrides the model", f2.calls[0][1], "gemini-3.1-flash-lite")

check("clean: markdown bullet", clean_answer("- *MPU-6050* breakout board."), "MPU-6050 breakout board")
check("clean: curly quotes and citation", clean_answer("“HC-SR04 ultrasonic sensor” [1]"), "HC-SR04 ultrasonic sensor")
check("clean: keeps apostrophes inside words", clean_answer("'Adafruit's BNO055 board'"), "Adafruit's BNO055 board")
check("clean: 'Answer:' prefix", clean_answer("Answer: Raspberry Pi Pico."), "Raspberry Pi Pico")
long = clean_answer("Arduino Nano ESP32 development board with USB-C and headers soldered on")
check("clean: at most 60 chars, cut at a word", (len(long) <= 60, long.endswith(" "), long.split()[-1] in
      "Arduino Nano ESP32 development board with USB-C and headers soldered on".split()), (True, False, True))
check("clean: empty", clean_answer("  \n "), "")

w, clock, d = setup(KEY, Factory({"gemini": "  \n"}))
check("empty answer -> didn't name it", reason(lambda: w.identify(JPEG)), "the web search didn't name it")
check("no photo", reason(lambda: setup(KEY)[0].identify(b"")), "there's no photo to look up")

# --- tool error -> retry without the tool -------------------------------------------
f = Factory(fail_search=True)
w, clock, d = setup(KEY, f)
check("tool error: retried without search, answer returned", w.identify(JPEG), "SG90 micro servo")
check("tool error: calls were search then plain", [c[2] for c in f.calls], [True, False])

# --- Anthropic fallback -------------------------------------------------------------
f = Factory({"anthropic": "Pololu DRV8833 motor driver"}, fail_all=True)
w, clock, d = setup(dict(KEY, **{"anthropic_key.txt": "ak"}), f)
check("gemini fails twice -> Claude answers", w.identify(JPEG), "Pololu DRV8833 motor driver")
check("fallback order and model", [(c[0], c[1], c[2]) for c in f.calls],
      [("gemini", "gemini-2.5-flash-lite", True), ("gemini", "gemini-2.5-flash-lite", False),
       ("anthropic", "claude-haiku-5-5", False)])
f = Factory({"anthropic": "Arduino Uno"})
w, clock, d = setup({"anthropic_key.txt": "ak"}, f)
check("only an Anthropic key: available and used", (w.available(), w.identify(JPEG), f.calls[0][0]),
      (True, "Arduino Uno", "anthropic"))
w, clock, d = setup(KEY, Factory(fail_all=True))
check("everything fails -> web search failed", reason(lambda: w.identify(JPEG)), "the web search failed")

# --- rate limit (fake clock) ---------------------------------------------------------
w, clock, d = setup(KEY)
w.identify(JPEG)
clock.t += 2
check("second lookup 2 s later: rate limited", reason(lambda: w.identify(JPEG)),
      "too many lookups; try again in a minute")
clock.t += 3.1
check("5 s after the first: allowed", reason(lambda: w.identify(JPEG)), None)

# --- one in flight ------------------------------------------------------------------
gate = threading.Event()
w, clock, d = setup(KEY, Factory(block=gate))
first = {}
th = threading.Thread(target=lambda: first.update(r=reason(lambda: w.identify(JPEG))))
th.start()
time.sleep(0.2)
clock.t += 60
check("while one lookup is running: busy", reason(lambda: w.identify(JPEG)),
      "I'm still finishing the last lookup; try again in a few seconds")
gate.set()
th.join(3)
check("the running lookup still finishes", first.get("r"), None)

# --- timeout ------------------------------------------------------------------------
gate = threading.Event()
w, clock, d = setup(KEY, Factory(block=gate))
w.TIMEOUT_S = 0.3
t0 = time.monotonic()
r = reason(lambda: w.identify(JPEG))
took = time.monotonic() - t0
check("timeout: reason", r, "the web search timed out")
check("timeout: returns on time (< 1 s)", took < 1.0, True)
clock.t += 60
check("timed-out call still running counts as in flight", reason(lambda: w.identify(JPEG)),
      "I'm still finishing the last lookup; try again in a few seconds")
gate.set()
time.sleep(0.2)
check("after it ends, lookups work again", reason(lambda: w.identify(JPEG)), None)

# --- cancel -------------------------------------------------------------------------
gate = threading.Event()
w, clock, d = setup(KEY, Factory(block=gate))
stop = threading.Event()
threading.Timer(0.2, stop.set).start()
t0 = time.monotonic()
r = reason(lambda: w.identify(JPEG, cancel=stop))
took = time.monotonic() - t0
check("cancel: reason 'stopped'", r, "stopped")
check("cancel: returns within 0.5 s", took < 0.5, True)
gate.set()
f = Factory()
w, clock, d = setup(KEY, f)
check("cancel already set: no call made", (reason(lambda: w.identify(JPEG, cancel=stop)), f.calls), ("stopped", []))

# --- daily cap ----------------------------------------------------------------------
w, clock, d = setup(KEY)
for _ in range(40):
    w.identify(JPEG)
    clock.t += 6
check("41st lookup in a day: refused", reason(lambda: w.identify(JPEG)), "too many lookups today; try again tomorrow")
check("describe shows the cap", w.describe(), "web lookup: gemini-2.5-flash-lite, 40/40 today")
clock.t += 24 * 3600
check("a day later: allowed again", reason(lambda: w.identify(JPEG)), None)

print("\nall passed" if not FAILS else f"\n{FAILS} FAILED")
sys.exit(1 if FAILS else 0)

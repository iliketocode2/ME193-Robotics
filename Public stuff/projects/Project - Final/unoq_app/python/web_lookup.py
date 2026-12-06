"""Web lookup: name a part from a phone photo with Gemini + Google Search.

The phone's on-device model (MobileCLIP-S0) only knows the 26 parts in
vision/parts.py and the ones Will taught it. When it isn't sure, the board can
send the photo it got back from the phone to Gemini and ask for the part's
name. The API key stays on the board, in data/gemini_key.txt.

    web = WebLookup("/app/data")
    if web.available():
        name = web.identify(jpeg, hints=["an IMU board"], cancel=stop_event)

How a lookup runs:

  1. Gemini (google-genai SDK), default model gemini-2.5-flash-lite, with the
     Google Search tool and no response schema. As of Dec 2026 that is the only
     model with free Search grounding, and grounding + a JSON schema fails on
     the 2.5 models. data/gemini_model.txt overrides the model.
  2. On any error, the same request once more without the Search tool.
  3. If that fails too (or there is no Gemini key) and data/anthropic_key.txt
     exists: Claude Haiku 5.5 through the anthropic SDK.

Limits, because every lookup is a cloud call that can hang or cost money: one
lookup at a time, at least 5 s between lookups, at most 40 per 24 h, and 10 s
per lookup. The call runs in a helper thread, so a timeout or /stop returns at
once and the thread is left to finish on its own.

Failures raise LookupFailed. Its message is the reason sentence the board reads
after "I can't look it up: ", e.g. "the web search timed out".

Keys are read when a lookup starts, so adding a key needs no restart. Neither
SDK is imported until it's needed: both are in the board's app venv
(google-genai 2.34.0, anthropic 2.3.0) but not on the laptop.

Privacy: on the free tier Google may use the request (photo included) to
improve its products. Photos leave the phone only for these lookups, and they
cross the public MQTT broker encrypted (see eye_crypto.py).
"""

import base64
import collections
import os
import re
import threading
import time

DEFAULT_GEMINI_MODEL = "gemini-2.5-flash-lite"
ANTHROPIC_MODEL = "claude-haiku-5-5"

NOT_SET_UP = "web lookup isn't set up on jim"
TIMED_OUT = "the web search timed out"
RATE_LIMITED = "too many lookups; try again in a minute"
BUSY = "I'm still finishing the last lookup; try again in a few seconds"
DAILY_CAP_HIT = "too many lookups today; try again tomorrow"
STOPPED = "stopped"
FAILED = "the web search failed"
NO_ANSWER = "the web search didn't name it"
NO_PHOTO = "there's no photo to look up"

PROMPT = ("Name the single object being held up, as specifically as possible "
          "(brand, model or part number if visible). Answer with only the name, "
          "at most 8 words.")

MAX_ANSWER = 60


class LookupFailed(Exception):
    """str(e) is the reason, ready for "I can't look it up: <reason>."."""


def make_prompt(hints=()):
    hints = [h.strip() for h in hints or () if h and h.strip()]
    if not hints:
        return PROMPT
    return PROMPT + " A small on-device model guessed: " + ", ".join(hints) + "."


def clean_answer(text):
    """One line, <= 60 characters, no quotes, markdown or trailing period."""
    if not text:
        return ""
    line = next((ln for ln in str(text).splitlines() if ln.strip()), "")
    line = re.sub(r"\[\d+(?:,\s*\d+)*\]", "", line)               # grounding citations [1]
    line = re.sub(r"^\s*(?:[-*+•]|\d+[.)]|#+)\s+", "", line)     # list bullets, headings
    line = re.sub(r"[*_`]+", "", line)                            # bold, italics, code
    line = re.sub(r"^\s*(?:answer|name|object)\s*:\s*", "", line, flags=re.I)
    line = line.replace("“", "").replace("”", "").replace('"', "")
    line = re.sub(r"(?:(?<=\s)|^)['‘’]+|['‘’]+(?=\s|$)", "", line)  # quotes, not it's
    line = re.sub(r"\s+", " ", line).strip()
    line = line.rstrip(" .!;:,")
    if len(line) > MAX_ANSWER:
        cut = line[:MAX_ANSWER + 1]
        line = cut[:cut.rfind(" ")] if " " in cut else line[:MAX_ANSWER]
        line = line.rstrip(" .,;:-(")
    return line


# --- real clients (the tests pass client_factory instead) ---------------------------
class _GeminiClient:
    def __init__(self, key, model, timeout_s):
        from google import genai
        from google.genai import types
        self._types = types
        self.model = model
        self._client = genai.Client(
            api_key=key, http_options=types.HttpOptions(timeout=int(timeout_s * 1000)))

    def generate(self, jpeg, prompt, search):
        types = self._types
        config = types.GenerateContentConfig(
            tools=[types.Tool(google_search=types.GoogleSearch())] if search else None)
        part = types.Part.from_bytes(data=jpeg, mime_type="image/jpeg")
        resp = self._client.models.generate_content(
            model=self.model, contents=[part, prompt], config=config)
        return resp.text or ""


class _AnthropicClient:
    def __init__(self, key, model, timeout_s):
        import anthropic
        self.model = model
        self._client = anthropic.Anthropic(api_key=key, timeout=timeout_s, max_retries=0)

    def generate(self, jpeg, prompt, search):
        resp = self._client.messages.create(
            model=self.model,
            max_tokens=1024,
            output_config={"effort": "low"},
            messages=[{"role": "user", "content": [
                {"type": "image", "source": {
                    "type": "base64", "media_type": "image/jpeg",
                    "data": base64.standard_b64encode(jpeg).decode("ascii")}},
                {"type": "text", "text": prompt},
            ]}],
        )
        if resp.stop_reason == "refusal":
            raise RuntimeError("Claude declined the request")
        return "".join(b.text for b in resp.content if getattr(b, "type", "") == "text")


def default_client_factory(provider, key, model, timeout_s):
    if provider == "gemini":
        return _GeminiClient(key, model, timeout_s)
    if provider == "anthropic":
        return _AnthropicClient(key, model, timeout_s)
    raise ValueError(provider)


def _sdk_installed(provider):
    """Is the SDK there? find_spec doesn't import it: /status calls this on
    paho's thread, and importing google.genai takes seconds on the A53 cores."""
    import importlib.util
    try:
        name = "google.genai" if provider == "gemini" else "anthropic"
        return importlib.util.find_spec(name) is not None
    except Exception:          # ModuleNotFoundError for a missing parent package
        return False


class WebLookup:
    TIMEOUT_S = 10.0       # whole lookup, retries and fallback included
    MIN_GAP_S = 5.0        # between the starts of two lookups
    DAILY_CAP = 40         # lookups per rolling 24 h
    DAY_S = 24 * 3600

    def __init__(self, data_dir, clock=time.monotonic, client_factory=None):
        self.data_dir = data_dir
        self.clock = clock
        self._factory = client_factory
        self._lock = threading.Lock()
        self._busy = False
        self._last_start = None
        self._starts = collections.deque()
        self.last_error = None   # for /status and logs; never read aloud
        self.last_answer = None
        self._sdk_ok = {}

    # --- configuration --------------------------------------------------------------
    def _read(self, name):
        try:
            with open(os.path.join(self.data_dir, name), encoding="utf-8") as f:
                return f.read().strip() or None
        except OSError:
            return None

    def _sdk(self, provider):
        if self._factory is not None:
            return True
        if provider not in self._sdk_ok:
            self._sdk_ok[provider] = _sdk_installed(provider)
        return self._sdk_ok[provider]

    def _providers(self):
        """[(provider, key, model)] in the order to try them."""
        out = []
        key = self._read("gemini_key.txt")
        if key and self._sdk("gemini"):
            out.append(("gemini", key, self._read("gemini_model.txt") or DEFAULT_GEMINI_MODEL))
        key = self._read("anthropic_key.txt")
        if key and self._sdk("anthropic"):
            out.append(("anthropic", key, ANTHROPIC_MODEL))
        return out

    def available(self):
        return bool(self._providers())

    def why_not(self):
        """None if a lookup can run, else the spoken reason."""
        return None if self.available() else NOT_SET_UP

    def describe(self):
        providers = self._providers()
        if not providers:
            if self._read("gemini_key.txt") and not self._sdk("gemini"):
                return "web lookup: off (google-genai not installed)"
            return "web lookup: off (no key in data/gemini_key.txt)"
        with self._lock:
            self._prune(self.clock())
            used = len(self._starts)
        names = " + ".join(m for _, _, m in providers)
        busy = ", looking something up" if self._busy else ""
        return f"web lookup: {names}, {used}/{self.DAILY_CAP} today{busy}"

    # --- lookup ---------------------------------------------------------------------
    def _prune(self, now):
        while self._starts and now - self._starts[0] >= self.DAY_S:
            self._starts.popleft()

    def identify(self, jpeg_bytes, hints=(), cancel=None):
        """Name the object in the photo. Raises LookupFailed(reason)."""
        if cancel is not None and cancel.is_set():
            raise LookupFailed(STOPPED)
        providers = self._providers()
        if not providers:
            raise LookupFailed(NOT_SET_UP)
        if not jpeg_bytes:
            raise LookupFailed(NO_PHOTO)

        with self._lock:
            now = self.clock()
            self._prune(now)
            if self._busy:
                raise LookupFailed(BUSY)
            if self._last_start is not None and now - self._last_start < self.MIN_GAP_S:
                raise LookupFailed(RATE_LIMITED)
            if len(self._starts) >= self.DAILY_CAP:
                raise LookupFailed(DAILY_CAP_HIT)
            self._busy = True
            self._last_start = now
            self._starts.append(now)

        prompt = make_prompt(hints)
        box = {}
        done = threading.Event()

        def work():
            try:
                box["answer"] = self._run(providers, bytes(jpeg_bytes), prompt)
            except BaseException as e:  # noqa: BLE001 - reported to the caller
                box["error"] = e
            finally:
                with self._lock:
                    self._busy = False
                done.set()

        threading.Thread(target=work, name="web-lookup", daemon=True).start()

        deadline = time.monotonic() + self.TIMEOUT_S
        while not done.wait(0.1):
            if cancel is not None and cancel.is_set():
                print("[web] lookup stopped", flush=True)
                raise LookupFailed(STOPPED)
            if time.monotonic() >= deadline:
                self.last_error = "timed out"
                print(f"[web] lookup timed out after {self.TIMEOUT_S:.0f}s", flush=True)
                raise LookupFailed(TIMED_OUT)
        if cancel is not None and cancel.is_set():
            raise LookupFailed(STOPPED)
        if "error" in box:
            err = box["error"]
            if isinstance(err, LookupFailed):
                raise err
            raise LookupFailed(FAILED)
        return box["answer"]

    def _run(self, providers, jpeg, prompt):
        """Runs in the helper thread: Gemini + Search, Gemini plain, then Claude."""
        last = None
        # Each attempt only gets what is left of the caller's deadline, so a
        # hung first try can't keep this thread (and _busy) going for 3 x 10 s.
        deadline = time.monotonic() + self.TIMEOUT_S
        for provider, key, model in providers:
            attempts = (True, False) if provider == "gemini" else (False,)
            for search in attempts:
                left = deadline - time.monotonic()
                if left <= 0.05:
                    raise LookupFailed(TIMED_OUT)
                try:
                    client = (self._factory or default_client_factory)(provider, key, model, left)
                except Exception as e:  # noqa: BLE001
                    last = e
                    print(f"[web] {provider} client failed: {e!r}", flush=True)
                    break
                try:
                    t0 = time.monotonic()
                    raw = client.generate(jpeg, prompt, search)
                    answer = clean_answer(raw)
                    if not answer:
                        raise ValueError("empty answer")
                    print(f"[web] {model}{' + search' if search else ''}: {answer!r} "
                          f"in {time.monotonic() - t0:.1f}s", flush=True)
                    self.last_error = None
                    self.last_answer = answer
                    return answer
                except Exception as e:  # noqa: BLE001
                    last = e
                    print(f"[web] {model}{' + search' if search else ''} failed: {e!r}", flush=True)
        self.last_error = repr(last)
        if isinstance(last, ValueError) and str(last) == "empty answer":
            raise LookupFailed(NO_ANSWER)
        raise LookupFailed(FAILED)

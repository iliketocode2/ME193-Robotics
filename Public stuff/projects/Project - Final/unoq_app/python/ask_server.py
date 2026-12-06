"""A tiny HTTP front door for jim, for the iOS Shortcut "Talk to Jim".

iOS Shortcuts can't speak MQTT, but they can make a web request and read the
answer aloud. So:

    GET  http://<jim>:8095/ask?text=what%20am%20I%20holding
    POST http://<jim>:8095/ask      body: plain text, or JSON {"text": "..."}

queues the command exactly like a message on ME193/q/will/cmd, waits for it
to finish, and answers with what jim said while running it (plain text).
Slash commands (/status, /stop, /help) answer straight away.
GET /health answers "ok". main.py can pass in extra GET routes (it passes
none now that the board's webcam and its /snap photo collector are gone).

Plain HTTP on the local network only: the phone and jim must be on the same
Wi-Fi (or jim on the phone's hotspot). Anyone on that network can send jim
commands, the same as anyone on the public MQTT broker already can.
"""

import json
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = 8095
WAIT_S = 150          # longest a request waits for the command to finish
MAX_CHARS = 500


class Waiter:
    """Collects what jim says while one command runs."""

    def __init__(self):
        self.replies = []
        self.done = threading.Event()

    def add(self, text):
        self.replies.append(text)

    def finish(self, text=None):
        if text:
            self.replies.append(text)
        self.done.set()

    def answer(self):
        return " ".join(r.strip() for r in self.replies if r.strip()) or "Done."


def make_handler(submit, slash, wait_s=WAIT_S, routes=None):
    """submit(text) -> Waiter, or a string to say instead (e.g. "I'm busy").
    slash(text) -> the text the slash command published.
    routes: {path: fn(query_dict) -> (status, json-able object)} for extra GET endpoints."""
    routes = routes or {}

    class Handler(BaseHTTPRequestHandler):
        server_version = "jim/1"

        def log_message(self, fmt, *args):       # keep the app log readable
            print(f"[ask] {self.address_string()} {fmt % args}", flush=True)

        def _reply(self, code, text, ctype="text/plain; charset=utf-8"):
            body = text.encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _text_from_request(self):
            url = urllib.parse.urlparse(self.path)
            q = urllib.parse.parse_qs(url.query).get("text", [""])[0]
            if q or self.command == "GET":
                return url.path, q
            # max(0, ...): a negative length made rfile.read(-1) wait for the
            # client to hang up, tying up a thread.
            n = max(0, min(int(self.headers.get("Content-Length") or 0), 4096))
            raw = self.rfile.read(n).decode("utf-8", errors="replace").strip()
            if raw.startswith("{"):
                try:
                    raw = str(json.loads(raw).get("text", ""))
                except (ValueError, AttributeError):
                    pass
            return url.path, raw

        def _handle(self):
            try:
                path, text = self._text_from_request()
                if path == "/health":
                    return self._reply(200, "ok")
                if path in routes:
                    q = {k: v[0] for k, v in urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).items()}
                    code, obj = routes[path](q)
                    return self._reply(code, json.dumps(obj), "application/json")
                if path != "/ask":
                    return self._reply(404, "Try /ask?text=...")
                text = text.strip()
                if not text:
                    return self._reply(400, "I didn't catch that. Try again.")
                if len(text) > MAX_CHARS:
                    return self._reply(400, f"That's too long for me ({len(text)} characters).")
                if text.startswith("/"):
                    return self._reply(200, slash(text) or "Done.")
                w = submit(text)
                if isinstance(w, str):
                    return self._reply(200, w)
                if not w.done.wait(wait_s):
                    return self._reply(200, "I'm still working on that. Ask me for my status in a minute.")
                return self._reply(200, w.answer())
            except Exception as e:                  # never take the server thread down
                try:
                    self._reply(500, f"Something went wrong: {e}")
                except Exception:
                    pass

        do_GET = _handle
        do_POST = _handle

    return Handler


def start(submit, slash, port=PORT, routes=None):
    srv = ThreadingHTTPServer(("0.0.0.0", port), make_handler(submit, slash, routes=routes))
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True, name="ask_server").start()
    print(f"[ask] listening on port {port}", flush=True)
    return srv

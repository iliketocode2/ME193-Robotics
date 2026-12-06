#!/usr/bin/env python3
"""Pretend to be jim and ask the phone camera something (no board needed).

    python tools/eye_cli.py look --key <cam key>
    python tools/eye_cli.py look --photo yes --key <cam key> --save part.jpg
    python tools/eye_cli.py teach "servo motor" --key <cam key>
    python tools/eye_cli.py forget "servo motor" --key <cam key>
    python tools/eye_cli.py list --key <cam key>

Sends one sealed request on ME193/q/will/eye/req, exactly as jim's
phone_vision.py does, and prints the phone's decrypted answer from
ME193/q/will/eye/res (the photo is shown as its size; --save writes it).
Open Jim Remote on the phone, enter the same camera key and tap Camera first.

Needs paho-mqtt and cryptography (not in my_env; use a separate venv).
Don't run it while jim itself is online: both would read the answers, and
jim would ignore this tool's ones, but the phone serves one request at a time.
"""

import argparse
import base64
import json
import os
import secrets
import sys
import threading
import time
import uuid

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "unoq_app", "python"))

import paho.mqtt.client as mqtt  # noqa: E402

import eye_crypto  # noqa: E402

NAME = "will"
BROKER, PORT = "test.mosquitto.org", 8080
TOPIC_EYE_REQ = f"ME193/q/{NAME}/eye/req"
TOPIC_EYE_RES = f"ME193/q/{NAME}/eye/res"


def build_request(op, name=None, photo="no"):
    msg = {"v": 1, "id": secrets.token_hex(8), "t": int(time.time() * 1000), "op": op, "photo": photo}
    if name is not None:
        msg["name"] = name[:40]
    return msg


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("op", choices=["look", "teach", "forget", "list"])
    ap.add_argument("name", nargs="?", help="part name, for teach and forget")
    ap.add_argument("--key", required=True, help="the camera key (data/cam_key.txt on jim)")
    ap.add_argument("--host", default=BROKER)
    ap.add_argument("--port", type=int, default=PORT)
    ap.add_argument("--photo", choices=["no", "if_unsure", "yes"], default="no", help="look only")
    ap.add_argument("--wait", type=float, default=15)
    ap.add_argument("--save", help="write the answer's JPEG here")
    a = ap.parse_args()
    if a.op in ("teach", "forget") and not a.name:
        ap.error(f"{a.op} needs a part name")

    key = eye_crypto.derive_key(a.key)
    req = build_request(a.op, a.name if a.op in ("teach", "forget") else None,
                        a.photo if a.op == "look" else "no")
    done = threading.Event()
    subscribed = threading.Event()
    t0 = [0.0]

    def on_connect(client, userdata, flags, reason_code, properties):
        client.subscribe(TOPIC_EYE_RES, qos=0)

    def on_subscribe(client, userdata, mid, reason_codes, properties):
        subscribed.set()

    def on_message(client, userdata, msg):
        try:
            r = eye_crypto.open_sealed(key, TOPIC_EYE_RES, msg.payload)
        except ValueError as e:
            print(f"(an answer I can't open: {e}; wrong key?)")
            return
        if r.get("id") != req["id"]:
            print(f"(an answer to someone else's request {r.get('id')})")
            return
        ms = (time.monotonic() - t0[0]) * 1000
        jpeg = r.pop("jpeg", None)
        if jpeg:
            data = base64.b64decode(jpeg)
            r["jpeg"] = f"<{len(data)} bytes>"
            if a.save:
                with open(a.save, "wb") as f:
                    f.write(data)
                r["jpeg"] += f" saved to {a.save}"
        print(f"answer after {ms:.0f} ms ({len(msg.payload)} bytes sealed):")
        print(json.dumps(r, indent=2))
        done.set()

    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"eye-cli-{uuid.uuid4().hex[:8]}",
                         transport="websockets")
    client.on_connect, client.on_subscribe, client.on_message = on_connect, on_subscribe, on_message
    client.connect(a.host, a.port, keepalive=30)
    client.loop_start()
    try:
        if not subscribed.wait(10):
            sys.exit(f"couldn't connect to {a.host}:{a.port}")
        print(f"-> {TOPIC_EYE_REQ}: {json.dumps(req)}")
        t0[0] = time.monotonic()
        client.publish(TOPIC_EYE_REQ, eye_crypto.seal(key, TOPIC_EYE_REQ, req), qos=0)
        if not done.wait(a.wait):
            # Tell the phone to drop it, as jim does after a /stop or a timeout.
            cancel = {"v": 1, "id": secrets.token_hex(8), "t": int(time.time() * 1000),
                      "op": "cancel", "photo": "no", "target": req["id"]}
            client.publish(TOPIC_EYE_REQ, eye_crypto.seal(key, TOPIC_EYE_REQ, cancel), qos=0)
            time.sleep(0.5)
            sys.exit(f"no answer in {a.wait:g} s (is Jim Remote open with Camera on and the same key?)")
    finally:
        client.loop_stop()
        client.disconnect()


if __name__ == "__main__":
    main()

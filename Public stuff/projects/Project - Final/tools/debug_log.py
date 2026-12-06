#!/usr/bin/env python3
"""Fetch the debug log the phone page sent ("Send log to jim's debug topic" on
https://iliketocode2.github.io/jim-remote/?debug=1).

    python tools/debug_log.py              print the latest log
    python tools/debug_log.py -o log.txt   save it to a file
    python tools/debug_log.py --clear      remove it from the broker

The page publishes it retained on ME193/q/will/debug, so it can be read any time
after it was sent (until someone sends a newer one or clears it).
"""

import argparse
import sys
import threading

import paho.mqtt.client as mqtt

BROKER, PORT = "test.mosquitto.org", 8080


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("-o", "--out")
    ap.add_argument("--clear", action="store_true")
    ap.add_argument("--wait", type=float, default=10)
    ap.add_argument("--name", default="will", help="the page's ?name= (default will)")
    a = ap.parse_args()
    topic = f"ME193/q/{a.name}/debug"
    got, done = [], threading.Event()

    c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, transport="websockets")

    def on_connect(cl, userdata, flags, rc, props):
        if a.clear:
            cl.publish(topic, b"", qos=1, retain=True).wait_for_publish(5)
            print("cleared", file=sys.stderr)
            done.set()
        else:
            cl.subscribe(topic)

    def on_message(cl, userdata, msg):
        if msg.payload:
            got.append(msg.payload.decode("utf-8", errors="replace"))
        done.set()

    c.on_connect, c.on_message = on_connect, on_message
    c.connect(BROKER, PORT)
    c.loop_start()
    done.wait(a.wait)
    c.loop_stop()
    if a.clear:
        return
    if not got:
        sys.exit("no debug log on the broker (tap 'Send log to jim's debug topic' on the page first)")
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(got[-1])
        print(f"saved {len(got[-1]) // 1024} KB to {a.out}", file=sys.stderr)
    else:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        print(got[-1])


if __name__ == "__main__":
    main()

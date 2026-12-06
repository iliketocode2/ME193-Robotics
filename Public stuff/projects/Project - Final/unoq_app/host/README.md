# lego_bridge: LEGO Education motors for jim

The app runs in Docker, which has no Bluetooth. `lego_bridge.py` runs on jim's
Linux side instead, keeps the LEGO Education motors connected over BLE, and
lets the app drive them over HTTP on port 8092 (`python/hardware.py` is the
client). The app reaches it at its Docker gateway, the same way it reaches
llama-server on 8090.

| File | What |
|---|---|
| `lego_bridge.py` | The service: `GET /health`, `GET /devices`, `POST /run`, `POST /stop`, `POST /scan` |
| `lelib.py` | Copy of `Public stuff/useful libraries/lelib.py` (the bridge uses its `singleMotor`/`doubleMotor`) |
| `lego-bridge.service` | systemd user unit |

## Install on jim (once, no sudo)

Debian's Python 3.13 on jim has no `ensurepip`, so the venv is made without
pip and pip is bootstrapped with get-pip.py:

```bash
# from the laptop (Git Bash: put MSYS_NO_PATHCONV=1 in front of the adb lines)
ssh arduino@<board-ip> mkdir -p lego_bridge && scp unoq_app/host/* arduino@<board-ip>:lego_bridge/
#   or over USB:  adb shell mkdir -p /home/arduino/lego_bridge
#                 adb push unoq_app/host/lego_bridge.py unoq_app/host/lelib.py unoq_app/host/lego-bridge.service /home/arduino/lego_bridge/

# on jim
python3 -m venv --without-pip ~/lego_venv
curl -fsSL -o /tmp/get-pip.py https://bootstrap.pypa.io/get-pip.py
~/lego_venv/bin/python /tmp/get-pip.py
~/lego_venv/bin/pip install legoeducation          # brings bleak + dbus-fast
mkdir -p ~/.config/systemd/user
cp ~/lego_bridge/lego-bridge.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now lego-bridge
curl -s localhost:8092/health; curl -s localhost:8092/devices
```

Over `adb shell`, `systemctl --user` needs `export XDG_RUNTIME_DIR=/run/user/$(id -u)` first.
Lingering is already on for `arduino` (set up by `llm/setup_jim.sh`), so the service starts at boot.

Update after editing: copy `lego_bridge.py` (and `lelib.py`) to `~/lego_bridge/` and
`systemctl --user restart lego-bridge`. Logs: `journalctl --user -u lego-bridge -f`.

## Connection Cards

With no settings it connects to the first Double Motor and up to two Single
Motors it hears advertising. That's fine with only your motors switched on;
with other motors nearby, set your cards' serials (printed on the card; they are
placeholders in the unit file) by uncommenting the `Environment=` lines in
`~/.config/systemd/user/lego-bridge.service`, then `daemon-reload` and restart:

- `LEGO_DOUBLE_CARD`: the Double Motor to use
- `LEGO_LEFT_CARD`, `LEGO_RIGHT_CARD`: which Single Motor is "left" / "right"
  (without them two Single Motors are named in the order the bridge finds them)

## Names and behaviour

- Double Motor: `left`, `right` (`le.MOTOR_LEFT` / `le.MOTOR_RIGHT`).
- No Double Motor: two Single Motors are `left`/`right`; one is `motor`.
  A Single Motor next to a Double Motor is `motor` (a second one `motor2`).
- `POST /run {"name": "right", "speed": 50, "seconds": 2}` returns at once; the
  motor runs `motor_run_for_time`, so its firmware stops it on time even if the
  bridge or the app dies. Speed -100..100 (+ = clockwise), seconds 0..60.
- `POST /stop` stops every motor (or `{"name": "right"}` one). It jumps the queue
  and interrupts a scan in progress.
- A motor that is switched off disappears from `/devices` and is found again
  when it comes back (a scan runs every 10 s while there's room for more motors
  and nothing is running; `POST /scan` asks for one now).
- On SIGTERM (`systemctl --user stop`) every motor is stopped and disconnected.

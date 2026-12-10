# G3 board session (about 2 hours)

Goal: prove the new sketch compiles, that jim still does everything it did on Dec 8, and that the robot functions stop by themselves. Nothing below has run on a real board yet. Send commands on `ME193/q/will/cmd` (for example with `tools/mqtt_cmd.py`) and read answers on `/reply` and `/status`.

Before you start:

- Prop the car up so its wheels spin in the air, keep the pump in a cup of water, and keep a hand near the motor battery switch.
- Do all wiring with the motor battery and the servo supply switched off. Switch them on only after jim is running and has answered `/status`.
- Driver and MOSFET inputs should have pull-down resistors (10 kΩ to GND) so they stay off while the board resets [Verify on your modules; many have them already].

## 1. Deploy, and how to roll back (15 min)

1. Deploy with `python tools/deploy.py` (not by copying files by hand). It keeps the running version in `~/jim_previous/` on the board, and it uploads the sketch through `arduino-app-cli`.
2. If the sketch doesn't compile, copy the exact error. Likely spots: `A0`..`A5` in `ANALOG_PINS`, the 6-argument `bridge_motor_cfg`, the zero-argument functions (`bridge_stop_all`, `bridge_heartbeat`, `bridge_api_version`) passed to `Bridge.provide_safe`.
3. To roll back to the previous version:

   ```
   python tools/deploy.py --stop
   python tools/deploy.py --cmd "rm -rf ~/ArduinoApps/jim/python ~/ArduinoApps/jim/sketch && cp -r ~/jim_previous/python ~/jim_previous/sketch ~/ArduinoApps/jim/ && arduino-app-cli app start ~/ArduinoApps/jim"
   ```

- [ ] compiles and uploads
- [ ] the boot check mark shows on the LED matrix

## 2. Dec 8 behavior still works (15 min)

- [ ] `type "Hi" on the LED matrix` scrolls
- [ ] `what is your yaw?` answers (IMU on Qwiic)
- [ ] `I plugged a servo into pin 9`, then `set the servo to 45 degrees`, then 135: it moves
- [ ] `/status` and `/stop` answer at once
- [ ] a second servo: declare pin 10 and `set the servo to 90 degrees`. Declaring pin 10 releases pin 9.
- [ ] Unplug the servo from D10 before section 3: the line follower drives D10. (Running a robot also releases leftover servo pulses on every pin it doesn't use as a servo, but don't rely on that with a wire attached.)

## 3. Line follower and the stop paths (40 min)

Design and activate it: `how do I build a robot that follows a line`, then `/robot use`. Wire the Maker Drive to D5/D6 (left) and D10/D11 (right) and the three TCRT5000 outputs to A0, A1, A2, as the plan says. The robot phrases ("follow the line", "look left", ...) only skip the language model while a robot is active.

- [ ] `/robot rtt` prints the Bridge round trip. Write down the median and 95th percentile (input for G-D12, the self-balancer: under 10 ms?).
- [ ] Calibrate: `/robot raw A0`, `/robot raw A1`, `/robot raw A2` with each sensor over tape and over floor. Note the numbers. Is the range 0-1023?
- [ ] `/robot run follow_line 3`: over white paper it spins (searching); over black tape both wheels go forward; it stops after 3 s.
- [ ] Wheel directions: if the car turns the wrong way, note which side to flip (`invert_left` / `invert_right`) or `swap`.
- [ ] `/stop` during `follow the line for 30 seconds`: the wheels stop at once.
- [ ] Motor TTL by itself: `/robot debug on`, then `/robot call motor_cfg 0 0 5 6 -1 50`, then `/robot call motor 0 40 500`. The left wheel runs for half a second and stops on its own.
- [ ] Dead-man, Python only: start `follow the line for 30 seconds`, then kill only the Python process, not the app (`python tools/deploy.py --cmd "ps aux | grep main.py"`, then `kill <pid>`) [Verify how App Lab runs Python]. The LED matrix keeps its last frame (the sketch is alive) and the wheels stop within 1 s. Film it.
- [ ] Stopping the whole app during a run (`python tools/deploy.py --stop`) also stops the wheels within 1 s.
- [ ] While the language model is busy (send a long question first, then `follow the line for 10 seconds`): the run is smooth and `/stop` still works.

Obstacle avoider (`how do I build a car that avoids walls`, `/robot use`; HC-SR04 TRIG on D7, ECHO on D12):

- [ ] `avoid obstacles for 10 seconds` with the car propped up: a box at 30 cm leaves the wheels going forward; at 15 cm they back up, then turn. Move the box slowly to find where it switches (target 20 cm, within 2 cm).

## 4. Pan-tilt, arm, waterer (30 min, whatever parts are on hand)

- [ ] Turret (servos on D9 and D12): `look left`, `look up`, `sweep for 5 seconds`. Servos hold after `/stop`.
- [ ] Jitter: with both turret servos holding, add the HC-SR04 and the IMU stream. Watch for servo twitching and IMU gaps (`what is your yaw?` still sensible).
- [ ] Arm on a PCA9685 (SDA/SCL, 0x40, its own 5-6 V supply): `go home`, `reach`, `grab`, `drop`. Check the pose angles before putting a block in the gripper; the defaults are guesses.
- [ ] Waterer (soil on A0, MOSFET module on D7): `/robot raw A0` with the probe in air and in a glass of water (numbers for `dry_raw` / `wet_raw`). Then `water my plant` with the probe in air: the pump runs 3 s. Ask again at once: it says it waits 60 s. Restart the app and ask again: it still waits.
- [ ] Pump cap on the board itself: `/robot debug on`, `/robot call io_mode 7 3`, `/robot call dout 7 1`, `/robot call beat 12`. The heartbeats keep the dead-man fed, and the pump still goes off at 10 s.
- [ ] Sketch-side refusals: `/robot call io_mode 0 1` and `/robot call io_mode 1 1` answer -2 (D0/D1). With the arm's PCA9685 set up, `/robot call io_mode 18 1` (A4) answers -2. With a servo on D9, `/robot call io_mode 9 1` answers -3.
- [ ] `/robot debug off` when done.

## 5. Power and reset (10 min)

- [ ] Press the board's reset button with the motor battery on: no wheel or pump twitch while it restarts.
- [ ] Let the motor battery sag (or switch it off and on mid-run): jim keeps running; the wheels stop or restart, nothing stays on.

## 6. Write down (10 min)

- Bridge round trip median / p95, and `make_plan` time for one composed goal
- `ain` range, line sensor tape/floor values, soil air/water values
- any pin or direction fixes, the jitter and IMU observations
- whether the dead-man ever failed to stop something (a stalled `loop()` would stop it too, see the sketch header)

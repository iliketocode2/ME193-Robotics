"""sketch.ino against python/bridge_contract.py (plan G3.6). No compiler here, so this is a text check:
every Bridge.provide_safe("name", fn) matches the contract's names and argument counts, the constants
the Python side relies on are the same numbers, the whitelist never includes D0/D1, and loop()
services the dead-man.

    my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_sketch_contract.py"
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "unoq_app" / "python"))
import bridge_contract as bc  # noqa: E402

FAILS = 0


def check(name, got, want):
    global FAILS
    ok = got == want
    FAILS += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name}")
    if not ok:
        print(f"     got:  {got}\n     want: {want}")


src = (ROOT / "unoq_app" / "sketch" / "sketch.ino").read_text(encoding="utf-8")
code = re.sub(r"//[^\n]*", "", src)                      # comments out

provided = dict(re.findall(r'Bridge\.provide_safe\("(\w+)",\s*(\w+)\)', code))
robot = {k: v for k, v in provided.items() if k != "draw"}
check("every contract function is provided, and nothing else", sorted(robot), sorted(bc.FUNCTIONS))


def signature(fn):
    m = re.search(r"\bint\s+" + fn + r"\s*\(([^)]*)\)\s*\{", code)
    if not m:
        return None
    args = [a.strip() for a in m.group(1).split(",") if a.strip()]
    return [a.split()[0] for a in args]


for name, fn in sorted(robot.items()):
    sig = signature(fn)
    check(f"{name} -> {fn}: int return, all-int args, {len(bc.FUNCTIONS[name])} of them",
          sig, ["int"] * len(bc.FUNCTIONS[name]))


def const(name):
    m = re.search(r"\bconst\s+[\w ]+?\b" + name + r"\s*=\s*(-?(?:0x[0-9A-Fa-f]+|\d+))", code)
    return int(m.group(1), 0) if m else None


for cname, want in [("ERR_PIN", bc.ERR_PIN), ("ERR_BUSY", bc.ERR_BUSY), ("ERR_ARG", bc.ERR_ARG),
                    ("ERR_SETUP", bc.ERR_SETUP), ("API_VERSION", bc.API_VERSION),
                    ("PIN_MIN_CODE", bc.PIN_MIN_CODE), ("PIN_MAX_CODE", bc.PIN_MAX_CODE),
                    ("ANALOG_FIRST_CODE", bc.ANALOG_FIRST_CODE), ("DEADMAN_MS", bc.DEADMAN_MS),
                    ("MOTOR_TTL_MAX_MS", bc.MOTOR_TTL_MAX_MS), ("KILL_MAX_MS", bc.KILL_MAX_MS),
                    ("PING_TIMEOUT_US", bc.PING_TIMEOUT_US), ("MOTOR_CHANNELS", bc.MOTOR_CHANNELS),
                    ("SERVO_CHANNELS", bc.SERVO_CHANNELS), ("SERVO_MIN_US", bc.SERVO_MIN_US),
                    ("SERVO_MAX_US", bc.SERVO_MAX_US), ("PCA_MIN_US", bc.PCA_MIN_US), ("PCA_MAX_US", bc.PCA_MAX_US),
                    ("PCA_PERIOD_US", bc.PCA_PERIOD_US), ("PCA_PRESCALE_50HZ", bc.PCA_PRESCALE_50HZ),
                    ("PCA_LED0", bc.PCA_LED0), ("SERVO_MIN_PIN", min(bc.SERVO_PIN_CODES)),
                    ("SERVO_MAX_PIN", max(bc.SERVO_PIN_CODES))]:
    check(f"const {cname} == bridge_contract ({want})", const(cname), want)
m = re.search(r"PWM_CODES\[6\]\s*=\s*\{([^}]*)\}", code)
check("PWM pins match", tuple(int(x) for x in m.group(1).split(",")) if m else None, bc.PWM_CODES)
check("analog pins A0..A5 in order", bool(re.search(r"ANALOG_PINS\[6\]\s*=\s*\{A0,\s*A1,\s*A2,\s*A3,\s*A4,\s*A5\}", code)), True)
check("whitelist starts at D2: D0/D1 never allowed", const("PIN_MIN_CODE") >= 2, True)
check("whitelist ends at A5: SDA/SCL (D20/D21) never allowed", const("PIN_MAX_CODE") <= 19, True)
check("whitelist filled in setup()", bool(re.search(
    r"void setup\(\)[\s\S]*for \(int c = PIN_MIN_CODE; c <= PIN_MAX_CODE; c\+\+\) pinAllowed\[c\] = true;", code)), True)
check("every robot function checks the whitelist (pinOf) or its range",
      all(re.search(r"int " + fn + r"\s*\([^)]*\)\s*\{[\s\S]*?(?:pinOf|ERR_ARG|ERR_SETUP|stopAll|feedDeadman|API_VERSION|SERVO_MIN_PIN)",
                    code) for fn in robot.values()), True)
loop = re.search(r"void loop\(\)\s*\{([\s\S]*?)\n\}", code).group(1)
calls = re.findall(r"(service\w+)\(\)", loop)
check("loop(): serviceServo, then serviceDeadman, then serviceImu", calls, ["serviceServo", "serviceDeadman", "serviceImu"])
dead = re.search(r"void serviceDeadman\(\)\s*\{([\s\S]*?)\n\}", code).group(1)
check("dead-man calls stopAll after DEADMAN_MS", "lastBeatMs >= DEADMAN_MS) stopAll()" in dead, True)
check("motor TTL is enforced in serviceDeadman", "motors[ch].stopAtMs" in dead and "motorStop(ch)" in dead, True)
stop = re.search(r"void stopAll\(\)\s*\{([\s\S]*?)\n\}", code).group(1)
check("stopAll: motors and kill pins, never the servos (they hold)",
      ("motorStop(ch)" in stop, "ROLE_KILL" in stop, "servo" in stop.lower()), (True, True, False))
check("motor caps speed at max_duty", "if (speed > m.maxDuty) speed = m.maxDuty;" in code, True)
check("motor caps ttl at MOTOR_TTL_MAX_MS", "if (ttlMs > (int)MOTOR_TTL_MAX_MS) ttlMs = MOTOR_TTL_MAX_MS;" in code, True)
check("the original servo function keeps its name and contract", provided.get("servo"), "servo")
check("draw is still provided (LED matrix)", provided.get("draw"), "draw")
check("braces balance", code.count("{") == code.count("}"), True)
pinof = re.search(r"int pinOf\(int code\)\s*\{([\s\S]*?)\n\}", code).group(1)
check("pinOf refuses A4/A5 while the IMU or a PCA9685 uses Wire", "wireInUse()" in pinof, True)
check("wireInUse: the IMU on Wire or a PCA9685 set up",
      bool(re.search(r"bool wireInUse\(\)\s*\{\s*return bus == &Wire \|\| pcaAddr != 0;", code)), True)
ping = re.search(r"int bridge_ping\([^)]*\)\s*\{([\s\S]*?)\n\}", code).group(1)
check("ping waits (bounded) for a leftover echo to end before triggering",
      ping.index("while (digitalRead(e) == HIGH)") < ping.index("digitalWrite(t, HIGH)"), True)
servo_fn = re.search(r"int servo\(int pin, int angle\)\s*\{([\s\S]*?)\n\}", code).group(1)
check("servo refuses any pin another function owns (release always allowed)",
      "if (angle >= 0 && pinRole[pin] != ROLE_FREE && pinRole[pin] != ROLE_SERVO) return -2;" in servo_fn, True)
check("io_mode, motor_cfg and ping refuse servo pins",
      all(re.search(r"int " + fn + r"\([^)]*\)\s*\{[\s\S]*?ROLE_SERVO[\s\S]*?\n\}", code)
          for fn in ("bridge_io_mode", "bridge_motor_cfg", "bridge_ping")), True)
check("stop paths use pinRaw (they never refuse a pin they own)",
      all("pinOf(" not in re.search(r"void " + fn + r"\([^)]*\)\s*\{([\s\S]*?)\n\}", code).group(1)
          for fn in ("motorStop", "stopAll", "serviceDeadman")), True)
check("the loop-only dead-man limit is documented for the board session", "[Verify]" in src and "k_timer" in src, True)

print("\nall passed" if not FAILS else f"\n{FAILS} FAILED")
sys.exit(1 if FAILS else 0)

"""The robot I/O functions jim's sketch provides over the Bridge (plan G3.2), in one table.

sketch.ino registers each with Bridge.provide_safe("name", bridge_name); tests/test_sketch_contract.py
parses the sketch and checks it against FUNCTIONS (names, argument counts) and the constants below.
module_drivers.py and robot_runtime.py only reach the sketch through SafeBridge, which checks every
call here first, so a bad pin or value is refused in Python before it reaches the microcontroller,
and the sketch checks it again.

Pin codes: D2..D13 -> 2..13, A0..A5 -> 14..19. D0/D1 (serial) and SDA/SCL (the IMU's bus) have no
code. A PCA9685 channel is written "pca9685:N" in a plan (pins.py) and is not a pin code.

Standard library only, Python 3.9 syntax.
"""

import re

API_VERSION = 1

# return codes (same numbers as the sketch's ERR_* constants)
ERR_PIN = -2           # pin not allowed for this function
ERR_BUSY = -3          # another function owns the pin, or no free servo channel
ERR_ARG = -4           # argument out of range
ERR_SETUP = -5         # not set up yet (io_mode / motor_cfg / pca_init first)
NO_ECHO = -1           # ping: nothing came back within PING_TIMEOUT_US
ERRORS = {ERR_PIN: "that pin isn't allowed for this", ERR_BUSY: "that pin is already in use",
          ERR_ARG: "a value was out of range", ERR_SETUP: "it wasn't set up first"}

PIN_MIN_CODE = 2
PIN_MAX_CODE = 19
ANALOG_FIRST_CODE = 14
PWM_CODES = (3, 5, 6, 9, 10, 11)
SERVO_PIN_CODES = tuple(range(2, 14))      # software servo pulses: D2..D13 only
SERVO_CHANNELS = 2                         # G-D4
MOTOR_CHANNELS = 2
DEADMAN_MS = 1000
MOTOR_TTL_MAX_MS = 1000
KILL_MAX_MS = 10000
PING_TIMEOUT_US = 25000
ADC_MAX = 1023                             # ain() range [Verify] on the board (10-bit by default)
SERVO_MIN_US = 544                         # the sketch's software servo pulse range (0..180 deg)
SERVO_MAX_US = 2400
PCA_MIN_US = 500
PCA_MAX_US = 2500
PCA_PERIOD_US = 20000
PCA_PRESCALE_50HZ = 121
PCA_LED0 = 0x06
PCA_CHANNELS = 16
PCA_BAD_ADDRS = (0x68, 0x69, 0x70)         # MPU-6050, and the PCA9685's All Call address
IO_MODES = {"input": 0, "output": 1, "pullup": 2, "kill": 3}

# name -> argument kinds, in order. Kinds:
#   pin       a pin code on the whitelist (and, in SafeBridge, one the plan uses)
#   apin      an analog pin code (A0..A5)
#   pwm       a pin code that has hardware PWM
#   pwm_or_none  -1, or a PWM pin code (motor_cfg's en for style 0)
#   servo_pin a pin code D2..D13
#   (lo, hi)  an integer range
FUNCTIONS = {
    "api_version": (),
    "io_mode": ("pin", (0, 3)),
    "dout": ("pin", (0, 1)),
    "din": ("pin",),
    "ain": ("apin",),
    "motor_cfg": ((0, MOTOR_CHANNELS - 1), (0, 1), "pin", "pin", "pwm_or_none", (1, 100)),
    "motor": ((0, MOTOR_CHANNELS - 1), (-100, 100), (0, MOTOR_TTL_MAX_MS)),
    "ping": ("pin", "pin"),
    "pca_init": ((0x40, 0x7F),),
    "pca_us": ((0, PCA_CHANNELS - 1), (0, PCA_MAX_US)),
    "heartbeat": (),
    "stop_all": (),
    "servo": ("servo_pin", (-1, 180)),
}
# what each returns, for the sketch-contract test and the docs
RETURNS = {
    "api_version": "API_VERSION",
    "io_mode": "the mode, or -2/-3/-4",
    "dout": "0 or 1, or -2/-5 (not an output)",
    "din": "0 or 1, or -2/-5 (not an input)",
    "ain": "0..1023, or -2/-3",
    "motor_cfg": "ch, or -2/-3/-4",
    "motor": "the speed applied (capped at max_duty), or -4/-5",
    "ping": "mm, -1 (no echo in 25 ms), or -2/-3",
    "pca_init": "the address, or -4/-5 (nothing answered)",
    "pca_us": "the pulse applied (0 = off), or -4/-5",
    "heartbeat": "DEADMAN_MS",
    "stop_all": "0",
    "servo": "the angle, -1 released, -2 bad pin, -3 both channels busy",
}

_PIN = re.compile(r"^\s*(?:pin\s*)?([DA])\s*(\d{1,2})\s*$", re.I)


def pin_code(name):
    """"D9" -> 9, "A0" -> 14, 9 -> 9; anything not on the whitelist -> None."""
    if isinstance(name, bool):
        return None
    if isinstance(name, int):
        code = name
    else:
        m = _PIN.match(str(name or ""))
        if not m:
            return None
        n = int(m.group(2))
        if m.group(1).upper() == "A":
            if not 0 <= n <= 5:
                return None
            code = ANALOG_FIRST_CODE + n
        else:
            if n >= ANALOG_FIRST_CODE:      # D14..D19 are the A pins; D20/D21 are SDA/SCL
                return None
            code = n
    return code if PIN_MIN_CODE <= code <= PIN_MAX_CODE else None


def pin_name(code):
    return "A%d" % (code - ANALOG_FIRST_CODE) if code >= ANALOG_FIRST_CODE else "D%d" % code


def pca_channel(name):
    """"pca9685:3" -> 3, else None."""
    m = re.match(r"^pca9685:(\d{1,2})$", str(name or "").strip())
    if not m:
        return None
    ch = int(m.group(1))
    return ch if 0 <= ch < PCA_CHANNELS else None


def servo_us(angle, lo_us=SERVO_MIN_US, hi_us=SERVO_MAX_US):
    """0..180 degrees -> pulse width, the sketch's software-servo mapping (integer math, like the sketch)."""
    a = max(0, min(180, int(round(angle))))
    return lo_us + (hi_us - lo_us) * a // 180


def pca_ticks(us):
    """Pulse width -> PCA9685 OFF count at 50 Hz, exactly as bridge_pca_us computes it."""
    us = max(PCA_MIN_US, min(PCA_MAX_US, int(us)))
    return (us * 4096 + PCA_PERIOD_US // 2) // PCA_PERIOD_US


def pca_bytes(ch, us):
    """(register, [ON_L, ON_H, OFF_L, OFF_H]) the sketch writes for pca_us(ch, us)."""
    if us <= 0:
        return PCA_LED0 + 4 * ch, [0, 0, 0, 0x10]
    t = pca_ticks(us)
    return PCA_LED0 + 4 * ch, [0, 0, t & 0xFF, (t >> 8) & 0x0F]


class ContractError(ValueError):
    """A call SafeBridge refused before sending it; the message says why."""


class BridgeReplyError(RuntimeError):
    """The sketch answered something that isn't a whole number: treated as a failure, never as 0."""


class SafeBridge(object):
    """bridge_call wrapped with the contract and the plan's own pins.

    allowed: pin codes the active plan wires (anything else is refused here, before the sketch sees it).
    Returns the sketch's integer answer. Negative answers are returned, not raised: the caller decides
    (a ping's -1 is normal). Exceptions from bridge_call (timeout, an old sketch) pass through."""

    def __init__(self, bridge_call, allowed=()):
        self._call = bridge_call
        self.allowed = set(allowed)
        self.log = None                       # tests may set a list to see every call

    def check(self, name, args):
        kinds = FUNCTIONS.get(name)
        if kinds is None:
            raise ContractError("%s is not a robot function" % name)
        if len(args) != len(kinds):
            raise ContractError("%s takes %d values, not %d" % (name, len(kinds), len(args)))
        for kind, v in zip(kinds, args):
            if isinstance(v, bool) or not isinstance(v, int):
                raise ContractError("%s needs whole numbers, got %r" % (name, v))
            if isinstance(kind, tuple):
                if not kind[0] <= v <= kind[1]:
                    raise ContractError("%s: %d is outside %d..%d" % (name, v, kind[0], kind[1]))
                continue
            if kind == "pwm_or_none" and v == -1:
                continue
            if not PIN_MIN_CODE <= v <= PIN_MAX_CODE:
                raise ContractError("%s: pin code %d isn't on the whitelist (D2-D13, A0-A5)" % (name, v))
            if v not in self.allowed:
                raise ContractError("%s: %s isn't wired in the active robot plan" % (name, pin_name(v)))
            if kind == "apin" and v < ANALOG_FIRST_CODE:
                raise ContractError("%s: %s isn't an analog pin" % (name, pin_name(v)))
            if kind in ("pwm", "pwm_or_none") and v not in PWM_CODES:
                raise ContractError("%s: %s has no hardware PWM" % (name, pin_name(v)))
            if kind == "servo_pin" and v not in SERVO_PIN_CODES:
                raise ContractError("%s: %s can't make servo pulses" % (name, pin_name(v)))
        if name == "pca_init" and args[0] in PCA_BAD_ADDRS:
            raise ContractError("pca_init: 0x%02X is taken" % args[0])
        if name == "motor_cfg":
            ch, style, a, b, en, _duty = args
            if a == b or (style == 1 and en in (a, b)):
                raise ContractError("motor_cfg: a motor needs separate pins")
            if style == 0 and (en != -1 or a not in PWM_CODES or b not in PWM_CODES):
                raise ContractError("motor_cfg: a two-input driver needs two PWM pins and en = -1")
            if style == 1 and en == -1:
                raise ContractError("motor_cfg: an EN/IN driver needs its EN pin")
        if name == "ping" and args[0] == args[1]:
            raise ContractError("ping: trigger and echo must be different pins")

    def __call__(self, name, *args):
        args = tuple(args)
        self.check(name, args)
        if self.log is not None:
            self.log.append((name,) + args)
        result = self._call(name, *args)
        try:
            whole = not isinstance(result, bool) and isinstance(result, (int, float)) and result == int(result)
        except (ValueError, OverflowError):     # nan, inf
            whole = False
        if not whole:
            raise BridgeReplyError("the microcontroller answered %s with %r" % (name, result))
        return int(result)

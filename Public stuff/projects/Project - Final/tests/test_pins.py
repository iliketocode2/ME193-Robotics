"""Pin allocator (writeup/PLAN_general.md G1.7, G1.9).

    my_env/Scripts/python "Public stuff/projects/Project - Final/tests/test_pins.py"

The six template drivers reproduce build_plans.DRIVER_PINS; a first servo gets D9; an HC-SR04
echo never lands on A0/A1/D3; 7 PWM needs raise PinShortage; I2C buses with address checks
(PCA9685 All Call 0x70 included); reserved D0/D1; divider fallback; deterministic over 100 runs.
"""

import ast
import contextlib
import copy
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "unoq_app" / "python"))

import build_plans as bp  # noqa: E402
import components  # noqa: E402
import modgraph  # noqa: E402
import pins  # noqa: E402

FAILS = 0


def check(name, got, want):
    global FAILS
    ok = got == want
    FAILS += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {name}")
    if not ok:
        print(f"     got:  {got}\n     want: {want}")


@contextlib.contextmanager
def patched(fn):
    """change the cached components.json in memory for one test, then restore it"""
    data = components.load()
    saved = copy.deepcopy(data)
    try:
        fn(data)
        yield
    finally:
        data.clear()
        data.update(saved)


def graph(*mods, **kw):
    g = modgraph.Graph(kw.pop("source", "composer"))
    for m in ("core_unoq", "power_jim") + tuple(kw.pop("base", ("chassis_car",))):
        g.add(m)
    for m in mods:
        if isinstance(m, tuple):
            g.add(m[0], **m[1])
        else:
            g.add(m)
    return g


def shortage(g, **kw):
    try:
        pins.allocate(g, **kw)
    except pins.PinShortage as e:
        return e.need, e.have
    return None


TABLE = components.pin_table()
COMPS_ADDR = components.load()["components"]["gy521"]["needs"]["i2c_addr"]   # occupied addresses (i2c_alt not used)
NOT5 = {p for p, v in TABLE.items() if v.get("v5_tolerant") is False}

print("-- the six template drivers reproduce build_plans.DRIVER_PINS")
check("six drivers", sorted(bp.DRIVER_PINS), sorted(bp.DRIVER_COMPONENT))
for name, cid in bp.DRIVER_COMPONENT.items():
    g = graph("caster", ("drive_diff2", {"slots": {"driver": cid}}))
    mid = g.find("drive_diff2")[0].id
    want = {}
    for ch in ("A", "B"):
        spec = bp.DRIVER_PINS[name][ch]
        want.update({"D%d" % spec[k + 1]: "%s.%s" % (mid, spec[k]) for k in range(0, len(spec), 2)})
    check(f"{name} ({cid}): allocate gives today's pins", pins.allocate(g), want)
car = graph("caster", "drive_diff2", source="template")
check("the default car (Maker Drive) on D5/D6/D10/D11", sorted(pins.allocate(car)), ["D10", "D11", "D5", "D6"])

print("-- servos")
g = graph("servo_joint", base=("chassis_base",))
check("a first servo gets D9", pins.allocate(g), {"D9": "m4.SIG"})
g = graph("pan_tilt", "servo_power", base=("chassis_base",))
check("pan-tilt: two software servos on D9 and D12", pins.allocate(g), {"D9": "m4.SIG1", "D12": "m4.SIG2"})
g = graph("servo_joint", "servo_joint", "servo_joint", base=("chassis_base",))
check("a third software servo is a soft_servo shortage (G-D4: 2)", shortage(g), ({"soft_servo": 1}, {"soft_servo": 2}))
g = graph("servo_joint", "servo_joint", "servo_joint", "servo_board", base=("chassis_base",))
a = pins.allocate_full(g)
check("with a PCA9685 every servo takes a channel, none a pin",
      (a.channels, [p for p, v in a.pins.items() if "SIG" in v]),
      ({"m4.SIG": "pca9685:0", "m5.SIG": "pca9685:1", "m6.SIG": "pca9685:2"}, []))
check("the PCA9685 sits on SDA/SCL", (a.pins.get("SDA"), a.pins.get("SCL"), a.buses), ("m7.SDA", "m7.SCL", {"i2c2": ["m7"]}))
g = graph("arm_ndof", "gripper", "servo_board", "servo_power", base=("chassis_base",))
check("arm + gripper: 4 PCA9685 channels in module order", pins.allocate_full(g).channels,
      {"m4.SIG1": "pca9685:0", "m4.SIG2": "pca9685:1", "m4.SIG3": "pca9685:2", "m5.SIG": "pca9685:3"})

print("-- 5 V inputs (HC-SR04 echo)")
g = graph("caster", "drive_diff2", "sense_ultrasonic")
p = pins.allocate(g)
check("obstacle car: echo on D12, trigger on D7, motors keep D5/D6/D10/D11",
      p, {"D5": "m5.M1A", "D6": "m5.M1B", "D10": "m5.M2A", "D11": "m5.M2B", "D12": "m6.ECHO", "D7": "m6.TRIG"})
g = graph("caster", ("drive_diff2", {"slots": {"driver": "l298n"}}), "sense_ultrasonic", "sense_ultrasonic")
p = pins.allocate(g)
echo = [k for k, v in p.items() if v.endswith(".ECHO")]
check("two echoes next to an L298N: D12, D13, never A0/A1/D3", (echo, set(echo) & NOT5), (["D12", "D13"], set()))
bad_prefs = dict(components.pin_prefs(), v5_in=["A0", "A1", "D3", "D2"])
p = pins.allocate(graph("sense_ultrasonic"), prefs=bad_prefs)
check("even a pin_prefs list that starts A0/A1/D3 can't put an echo there", [k for k, v in p.items() if v.endswith(".ECHO")], ["D2"])
no_v5 = dict(components.pin_prefs(), v5_in=[])
tolerant_off = {k: dict(v, v5_tolerant=False) if k != "D0" else v for k, v in TABLE.items()}
check("no 5 V tolerant pin left: PinShortage v5_in", shortage(graph("sense_ultrasonic"), table=tolerant_off, prefs=no_v5),
      ({"v5_in": 1}, {"v5_in": 0}))
gd = graph("sense_ultrasonic")
gd.options = {"dividers": True}
a = pins.allocate_full(gd, table=tolerant_off, prefs=no_v5)
check("with divider rows allowed the echo takes a plain pin and is listed", (a.dividers, a.by_module["m4"]["ECHO"]), (["m4.ECHO"], "D7"))
gr = graph("sense_ultrasonic")
gr.repairs.append({"rule": "logic_levels", "did": "divider", "why": "", "dividers": True})
check("a logic_levels repair record turns dividers on (survives Graph.copy)", pins.options(gr.copy()), {"dividers": True})

print("-- PWM, ADC and plain GPIO")
fake = {"kind": "motor_driver", "needs": {"signals": [{"name": "EN", "cap": "pwm"}], "supply": None}, "mass_g": 1}
with patched(lambda d: d["components"].__setitem__("x_one_pwm", fake)):
    g = graph(("drive_diff2", {"slots": {"driver": "maker_drive"}}), ("drive_diff2", {"slots": {"driver": "l298n"}}),
              ("drive_diff2", {"slots": {"driver": "x_one_pwm"}}))
    check("7 PWM needs raise PinShortage (6 PWM pins)", shortage(g), ({"pwm": 1}, {"pwm": 6}))
    try:
        pins.allocate(g)
    except pins.PinShortage as e:
        check("the message says how many and of what", str(e), "needs 1 more pwm pin (6 free)")
g = graph("caster", "drive_diff2", ("line_array", {"n": 3}))
p = pins.allocate(g)
check("line follower: 3 sensors on A0, A1, A2 (3.3 V sources take A0/A1 first)",
      {k: v for k, v in p.items() if k.startswith("A")}, {"A0": "m6.OUT1", "A1": "m6.OUT2", "A2": "m6.OUT3"})
g = graph("caster", "drive_diff2", ("line_array", {"n": 5}), "sense_soil", base=("chassis_car",))
p = pins.allocate(g)
check("6 ADC signals fill A0-A5", sorted(k for k in p if k.startswith("A")), ["A0", "A1", "A2", "A3", "A4", "A5"])
g = graph("caster", "drive_diff2", ("line_array", {"n": 5}), "sense_soil", "sense_soil")
check("a 7th ADC signal is an adc shortage", shortage(g), ({"adc": 1}, {"adc": 6}))
g = graph("xy_stepper2", "pen_lift", "servo_power", base=("chassis_base",))
p = pins.allocate(g)
check("pen plotter: 8 stepper inputs take pin_prefs.gpio in order, the pen servo D9",
      [k for k, v in p.items() if ".IN" in v], components.pin_prefs()["gpio"][:8])
big = graph("xy_stepper2", "pen_lift", "servo_power", "sense_ultrasonic", "sense_ultrasonic", ("pump", {}),
            ("line_array", {"n": 5}), "sense_soil", base=("chassis_base",))
r = shortage(big)
check("a graph that wants every pin runs short instead of touching D0/D1", r is not None, True)
try:
    pins.allocate(big)
except pins.PinShortage as e:
    check("the shortage is counted per pin class", sorted(e.need), ["gpio"])
bigger = graph("xy_stepper2", "pen_lift", "servo_power", "sense_ultrasonic", ("line_array", {"n": 3}), base=("chassis_base",))
check("D0/D1 are never allocated", {"D0", "D1"} & set(pins.allocate(bigger)), set())

print("-- I2C buses and addresses")
g = graph("sense_imu", "sense_color", base=("chassis_base",))
a = pins.allocate_full(g)
check("IMU to Qwiic first, other devices to SDA/SCL", a.buses, {"i2c4": ["m4"], "i2c2": ["m5"]})
check("bus pins name their devices", (a.pins["QWIIC"], a.pins["SDA"]), ("m4.I2C", "m5.SDA"))
g = graph("sense_imu", "sense_imu", base=("chassis_base",))
check("a second MPU-6050 (0x68) moves to SDA/SCL", pins.allocate_full(g).buses, {"i2c4": ["m4"], "i2c2": ["m5"]})
g = graph("sense_imu", "sense_imu", "sense_imu", base=("chassis_base",))
try:
    pins.allocate(g)
    check("a third MPU-6050 clashes on every bus", "no clash", "I2cClash")
except pins.I2cClash as e:
    check("a third MPU-6050 clashes on every bus", (e.mid, e.addrs, sorted(e.against)), ("m6", COMPS_ADDR, ["i2c2", "i2c4"]))
dev70 = {"kind": "color_sensor", "needs": {"signals": [], "supply": None, "i2c_addr": [0x70]}, "mass_g": 1}
with patched(lambda d: d["components"].__setitem__("x_dev70", dev70)):
    g = graph("servo_board", ("sense_color", {"slots": {"sensor": "x_dev70"}}), "servo_joint", base=("chassis_base",))
    a = pins.allocate_full(g)
    check("a device at 0x70 can't share SDA/SCL with the PCA9685 (All Call 0x70): it moves to Qwiic",
          a.buses, {"i2c2": ["m4"], "i2c4": ["m5"]})
check("A4/A5 are a separate bus (I2C3): SDA/SCL use doesn't take them",
      "A4" in pins.allocate(graph("servo_board", ("line_array", {"n": 5}), "caster", "drive_diff2")), True)

print("-- determinism")
runs = {repr(pins.allocate_full(graph("caster", ("drive_diff2", {"slots": {"driver": "l298n"}}), "sense_ultrasonic",
                                      ("line_array", {"n": 3}), "sense_imu"))) for _ in range(100)}
check("100 runs give one allocation", len(runs), 1)
d = {"modules": [{"type": "core_unoq"}, {"type": "drive_diff2", "slots": {"driver": "l298n"}}, {"type": "servo_joint"}]}
check("a plain dict graph works too (ids default to m1, m2, ...)", pins.allocate(d)["D9"], "m3.SIG")

try:
    for f in ("test_pins.py",):
        ast.parse((ROOT / "tests" / f).read_text(encoding="utf8"), feature_version=(3, 9))
    for f in ("pins.py", "feasibility.py", "repair.py"):
        ast.parse((ROOT / "unoq_app" / "python" / f).read_text(encoding="utf8"), feature_version=(3, 9))
    check("pins.py, feasibility.py, repair.py and this test are Python 3.9 syntax", True, True)
except SyntaxError as e:
    check("Python 3.9 syntax", str(e), True)

print("all passed" if not FAILS else f"{FAILS} FAILED")
sys.exit(1 if FAILS else 0)

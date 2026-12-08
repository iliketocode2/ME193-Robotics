// demo.js: sample build plans for showing the page without the board (?demo=car, ?demo=arm,
// ?demo=1 = car). They are real output of unoq_app/python/build_plans.py make_plan()
// (Dec 7), so the card, the printed parts (stl.js) and the AR view (assembly.js) see
// exactly what jim would send on ME193/q/<name>/plan:
//   car: make_plan("build a robot car that drives forward on a 10 by 6 plate",
//                  ["2 TT gear motors", "L298N motor driver", "4xAA battery pack", "jumper wires"], {})
//   arm: make_plan("make a servo arm that waves hello", ["SG90 servo", "jumper wires"], {})
// In demo mode the page doesn't connect to the broker at all, so nothing is published.
// tests/test_phone_page.mjs checks these against stl.js and assembly.js.

export const DEMO_PLANS = {
  "car": {
    "goal": "build a robot car that drives forward on a 10 by 6 plate",
    "summary": "To drive forward with your parts: wire the DC motors through the L298N with a battery. You still need 2 wheels for the motor shafts and a caster or skid for the front. I sent the wiring, the code and parts sized for you to print to your phone.",
    "have": [
      "2 TT gear motors",
      "L298N motor driver",
      "4xAA battery pack",
      "jumper wires"
    ],
    "need": [
      "2 wheels for the motor shafts",
      "a caster or skid for the front"
    ],
    "wiring": [
      {
        "from": "L298N ENA",
        "to": "UNO Q D5",
        "note": "PWM: speed"
      },
      {
        "from": "L298N IN1",
        "to": "UNO Q D7",
        "note": "direction"
      },
      {
        "from": "L298N IN2",
        "to": "UNO Q D8",
        "note": "direction"
      },
      {
        "from": "L298N OUT1/OUT2",
        "to": "left motor's two wires",
        "note": "swap them if it spins the wrong way"
      },
      {
        "from": "L298N ENB",
        "to": "UNO Q D6",
        "note": "PWM: speed"
      },
      {
        "from": "L298N IN3",
        "to": "UNO Q D2",
        "note": "direction"
      },
      {
        "from": "L298N IN4",
        "to": "UNO Q D4",
        "note": "direction"
      },
      {
        "from": "L298N OUT3/OUT4",
        "to": "right motor's two wires",
        "note": "swap them if it spins the wrong way"
      },
      {
        "from": "battery +",
        "to": "L298N 12V",
        "note": "remove the ENA/ENB jumpers; leave the 5V jumper on for <= 12 V, don't wire its 5V pin to jim"
      },
      {
        "from": "battery -",
        "to": "L298N GND and UNO Q GND",
        "note": "common ground, or nothing moves"
      }
    ],
    "code": {
      "filename": "drive_forward.ino",
      "language": "arduino",
      "text": "// Drive forward: 2 DC motor(s) through a L298N on the Arduino UNO Q.\n// UNO Q pins are 3.3 V logic. Motor power comes from the battery, not the board.\n// Note: uploading this replaces jim's own sketch; re-upload jim's afterwards.\nconst int ENA = 5, IN1 = 7, IN2 = 8;   // left motor (A)\nconst int ENB = 6, IN3 = 2, IN4 = 4;   // right motor (B)\nconst int SPEED = 60;              // -100..100\nconst unsigned long RUN_MS = 2000;\n\n// speed -100..100: direction pins pick the way, PWM on the enable pin sets the speed\nvoid motor(int en, int a, int b, int speed) {\n  speed = constrain(speed, -100, 100);\n  digitalWrite(a, speed > 0 ? HIGH : LOW);\n  digitalWrite(b, speed < 0 ? HIGH : LOW);\n  analogWrite(en, abs(speed) * 255 / 100);\n}\nvoid left(int s)  { motor(ENA, IN1, IN2, s); }\nvoid right(int s) { motor(ENB, IN3, IN4, s); }\n\nvoid setup() {\n  int pins[] = {ENA, IN1, IN2, ENB, IN3, IN4};\n  for (int p : pins) pinMode(p, OUTPUT);\n  left(SPEED);\n  right(SPEED);\n  delay(RUN_MS);\n  left(0);\n  right(0);\n}\n\nvoid loop() {}\n"
    },
    "stl": [
      {
        "name": "chassis_plate",
        "file": "cad/chassis_plate.stl",
        "why": "the robot's base, 10 x 6 holes: motor mounts, the L298N, the battery and jim sit on it",
        "params": {
          "nx": 10,
          "ny": 6,
          "hole_d": 4.8
        }
      },
      {
        "name": "tt_motor_mount",
        "file": "cad/tt_motor_mount.stl",
        "why": "bolts a TT motor to the chassis plate or LEGO beams (print 2)",
        "params": {
          "slot_dy": 8.75,
          "hole_d": 4.8
        }
      }
    ],
    "steps": [
      "Print the chassis plate and 2 TT motor mounts; bolt the motors on with M3 screws.",
      "Wire the L298N to jim as in the table (D5 and D6 must be PWM pins).",
      "Connect the battery to the driver, then join the battery minus to jim's GND.",
      "Upload the sketch with Arduino App Lab or the Arduino IDE.",
      "Lift the wheels off the table for the first run; swap a motor's wires if it turns backwards."
    ]
  },
  "arm": {
    "goal": "make a servo arm that waves hello",
    "summary": "To wave an arm with your parts: wire the servo to D9, 5V and GND. I sent the wiring, the code and parts sized for you to print to your phone.",
    "have": [
      "SG90 servo",
      "jumper wires"
    ],
    "need": [],
    "wiring": [
      {
        "from": "servo signal (orange/yellow)",
        "to": "UNO Q D9",
        "note": "PWM pin; 3.3 V signal is fine for an SG90"
      },
      {
        "from": "servo power (red)",
        "to": "UNO Q 5V",
        "note": "one small servo only; 2+ servos need their own 5-6 V supply"
      },
      {
        "from": "servo ground (brown/black)",
        "to": "UNO Q GND",
        "note": "with a separate supply, join its ground here too"
      }
    ],
    "code": {
      "filename": "wave_an_arm.ino",
      "language": "arduino",
      "text": "// Wave an arm: hobby servo on D9 of the Arduino UNO Q.\n// Software 50 Hz pulses, so it needs no Servo library.\n// Note: uploading this replaces jim's own sketch; re-upload jim's afterwards.\nconst int SERVO_PIN = 9;\n\n// Hold the servo at an angle (0..180) for ms milliseconds.\nvoid hold(int angle, unsigned long ms) {\n  int us = map(constrain(angle, 0, 180), 0, 180, 500, 2400);\n  for (unsigned long t = 0; t < ms; t += 20) {\n    digitalWrite(SERVO_PIN, HIGH);\n    delayMicroseconds(us);\n    digitalWrite(SERVO_PIN, LOW);\n    delay(20 - us / 1000);\n  }\n}\n\nvoid setup() {\n  pinMode(SERVO_PIN, OUTPUT);\n  for (int i = 0; i < 3; i++) {\n    hold(45, 400);\n    hold(135, 400);\n  }\n  hold(90, 400);\n}\n\nvoid loop() {}\n"
    },
    "stl": [
      {
        "name": "sg90_mount",
        "file": "cad/sg90_mount.stl",
        "why": "holds your SG90 servo and pins onto LEGO Technic or the chassis plate",
        "params": {
          "servo": "sg90",
          "hole_d": 4.8
        }
      },
      {
        "name": "lego_servo_horn_adapter",
        "file": "cad/lego_servo_horn_adapter.stl",
        "why": "an 88 mm arm for the servo horn, LEGO axle and pin holes",
        "params": {
          "arm_pitches": 5,
          "hole_d": 4.8
        }
      }
    ],
    "steps": [
      "Print the servo mount and the horn adapter (optional, but it keeps the servo steady).",
      "Screw the servo into the mount and the horn onto the adapter.",
      "Wire signal to D9, red to 5V, brown to GND.",
      "Upload the sketch with Arduino App Lab or the Arduino IDE."
    ]
  }
};

// location.search -> "car" | "arm" | null
export function demoKind(search) {
  const v = new URLSearchParams(search || "").get("demo");
  if (v == null) return null;
  const k = v.trim().toLowerCase();
  if (k === "arm" || k === "servo") return "arm";
  if (k === "car" || k === "1" || k === "true" || k === "") return "car";
  return null;
}

// a fresh copy (the page may annotate the plan it shows)
export function demoPlan(kind) {
  return Object.hasOwn(DEMO_PLANS, kind) ? JSON.parse(JSON.stringify(DEMO_PLANS[kind])) : null;
}

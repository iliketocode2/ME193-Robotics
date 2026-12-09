// demo.js: sample build plans for showing the page without the board (?demo=car, ?demo=arm,
// ?demo=1 = car). They are real output of unoq_app/python/build_plans.py make_plan()
// (Stage 1, Dec 9: jim always in "have", the power bank, jim's tray and deck posts, and the
// board / measure / unused / unknown keys), so the card, the printed parts (stl.js) and the
// AR view (assembly.js) see exactly what jim would send on ME193/q/<name>/plan.
// Regenerate them from unoq_app/python with the venv Python:
//   cd unoq_app/python
//   ../../../../../my_env/Scripts/python.exe -c "import json; from build_plans import make_plan; print(json.dumps({
//     'car': make_plan('build a robot car that drives forward',
//                      ['2 TT gear motors', 'Cytron Maker Drive', '4xAA battery pack', 'small USB-C power bank', 'jumper wires'], {}),
//     'arm': make_plan('make a servo arm that waves hello', ['SG90 servo', 'jumper wires'], {})}, indent=2, ensure_ascii=False))"
// and paste the result below. The car is a 14 x 10 plate with a Maker Drive, a 4 x AA pack and a
// small power bank; the arm is a 14 x 8 base with the servo mount on 2-pitch deck posts.
// In demo mode the page doesn't connect to the broker at all, so nothing is published.
// tests/test_phone_page.mjs checks these against stl.js and assembly.js.

export const DEMO_PLANS = {
  "car": {
    "goal": "a robot car that drives forward",
    "summary": "To drive forward with your parts: wire the DC motors through the Maker Drive with a battery. You still need 2 wheels for the motor shafts and a caster or skid for the front. I sent the wiring, the code and parts to print to your phone.",
    "have": [
      "2 TT gear motors",
      "Cytron Maker Drive",
      "4xAA battery pack",
      "jumper wires",
      "small USB-C power bank",
      "Arduino UNO Q (jim)"
    ],
    "need": [
      "2 wheels for the motor shafts",
      "a caster or skid for the front"
    ],
    "wiring": [
      {
        "from": "Maker Drive M1A",
        "to": "UNO Q D5",
        "note": "PWM: speed and direction"
      },
      {
        "from": "Maker Drive M1B",
        "to": "UNO Q D6",
        "note": "PWM: speed and direction"
      },
      {
        "from": "Maker Drive M1A/M1B motor terminals",
        "to": "left motor's two wires",
        "note": "swap them if it spins the wrong way"
      },
      {
        "from": "Maker Drive M2A",
        "to": "UNO Q D10",
        "note": "PWM: speed and direction"
      },
      {
        "from": "Maker Drive M2B",
        "to": "UNO Q D11",
        "note": "PWM: speed and direction"
      },
      {
        "from": "Maker Drive M2A/M2B motor terminals",
        "to": "right motor's two wires",
        "note": "swap them if it spins the wrong way"
      },
      {
        "from": "battery +",
        "to": "Maker Drive VB+",
        "note": "2.5-9.5 V only (4 x AA is fine, a 12 V supply is too much); 1 A per motor"
      },
      {
        "from": "battery -",
        "to": "Maker Drive VB- and UNO Q GND",
        "note": "common ground, or nothing moves"
      },
      {
        "from": "Maker Drive pin labels",
        "to": "check your board",
        "note": "pins are from Cytron's Maker Drive datasheet; if your board's labels differ, follow the board"
      },
      {
        "from": "power bank USB-C (5 V, 3 A)",
        "to": "UNO Q USB-C",
        "note": "jim's own power: 5 V / 3 A per the UNO Q datasheet"
      },
      {
        "from": "Maker Drive 5VO",
        "to": "nothing",
        "note": "a 5 V, 200 mA output, too weak for jim (it needs up to 3 A): never wire it to jim's 5V"
      }
    ],
    "code": {
      "filename": "drive_forward.ino",
      "language": "arduino",
      "text": "// Drive forward: 2 DC motor(s) through a Maker Drive on the Arduino UNO Q.\n// UNO Q pins are 3.3 V logic. Motor power comes from the battery, not the board.\n// Note: uploading this replaces jim's own sketch; re-upload jim's afterwards.\nconst int M1A = 5, M1B = 6;   // left motor (A)\nconst int M2A = 10, M2B = 11;   // right motor (B)\nconst int SPEED = 60;              // -100..100\nconst int MAX_DUTY = 100;           // 100 = full battery voltage\nconst unsigned long RUN_MS = 2000;\n\n// speed -100..100: PWM on one input, the other held low\nvoid motor(int in1, int in2, int speed) {\n  speed = constrain(speed, -MAX_DUTY, MAX_DUTY);\n  analogWrite(in1, speed > 0 ? speed * 255 / 100 : 0);\n  analogWrite(in2, speed < 0 ? -speed * 255 / 100 : 0);\n}\nvoid left(int s)  { motor(M1A, M1B, s); }\nvoid right(int s) { motor(M2A, M2B, s); }\n\nvoid setup() {\n  int pins[] = {M1A, M1B, M2A, M2B};\n  for (int p : pins) pinMode(p, OUTPUT);\n  left(SPEED);\n  right(SPEED);\n  delay(RUN_MS);\n  left(0);\n  right(0);\n}\n\nvoid loop() {}\n"
    },
    "stl": [
      {
        "name": "chassis_plate",
        "file": "cad/chassis_plate.stl",
        "why": "the robot's base, 14 x 10 holes: motor mounts, the Maker Drive, the battery and the power bank sit on it, jim's tray on 4 deck posts above",
        "params": {
          "nx": 14,
          "ny": 10,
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
      },
      {
        "name": "unoq_tray",
        "file": "cad/unoq_tray.stl",
        "why": "jim's tray: the UNO Q screws onto its 4 posts, USB-C edge open",
        "params": {
          "fastener": "tap",
          "hole_d": 4.8
        }
      },
      {
        "name": "deck_post",
        "file": "cad/deck_post.stl",
        "why": "print 4: they hold jim's tray above the plate (the top deck)",
        "params": {
          "pitches": 4,
          "hole_d": 4.8
        }
      }
    ],
    "steps": [
      "Print the chassis plate, 2 TT motor mounts, jim's tray and 4 deck posts.",
      "Bolt the motors to their mounts with 4 M3 x 30 bolts and nuts (2 per motor).",
      "Pin the 4 deck posts into the plate, screw jim onto its tray (USB-C toward the back) and pin the tray onto the posts.",
      "Wire the Maker Drive to jim as in the table (D5, D6, D10 and D11 must be PWM pins).",
      "Connect the battery to the driver, then join the battery minus to jim's GND.",
      "Plug the power bank into jim's USB-C.",
      "Upload the sketch with Arduino App Lab or the Arduino IDE.",
      "Lift the wheels off the table for the first run; swap a motor's wires if it turns backwards."
    ],
    "board": "unoq",
    "measure": [
      {
        "id": "unoq",
        "label": "Arduino UNO Q (jim)",
        "what": [
          "board outline 68.58 x 53.34",
          "mounting hole positions",
          "underside height (text says under 2 mm, drawing shows 5 mm bars) and bar x positions",
          "LED matrix first LED position",
          "USB-C height above the PCB and how far it sticks out past the edge (0.52 or 0.73)",
          "header pin order against the silkscreen"
        ]
      },
      {
        "id": "tt_motor",
        "label": "TT gear motor",
        "what": [
          "bolt hole spacing",
          "hole distance from the shaft",
          "shaft distance from the gearbox end",
          "body length"
        ]
      },
      {
        "id": "maker_drive",
        "label": "Cytron Maker Drive",
        "what": [
          "board size",
          "mounting hole positions and diameter",
          "height of the terminal blocks"
        ]
      },
      {
        "id": "aa4_keystone_2477",
        "label": "4 x AA battery holder (Keystone 2477)",
        "what": [
          "the holder you own: length, width, height",
          "where the wires leave"
        ]
      },
      {
        "id": "jumpers",
        "label": "jumper wires",
        "what": [
          "length you have (10 or 20 cm)"
        ]
      },
      {
        "id": "power_bank_5v3a",
        "label": "small USB-C power bank (5 V)",
        "what": [
          "the bank you own: length, width, height",
          "which end the USB-C port is on"
        ]
      },
      {
        "id": "ball_caster_half_inch",
        "label": "Pololu ball caster, 1/2 inch ball",
        "what": [
          "total height without spacers",
          "hole spacing",
          "hole diameter"
        ]
      },
      {
        "id": "lego_technic",
        "label": "LEGO Technic pieces",
        "what": [
          "pin fit in a test print (hole_d 4.6-5.2)"
        ]
      },
      {
        "id": "m3_bolt_30",
        "label": "M3 x 30 bolt",
        "what": [
          "head diameter and height"
        ]
      },
      {
        "id": "m3_nut",
        "label": "M3 nut",
        "what": [
          "width across flats"
        ]
      }
    ],
    "unused": [],
    "unknown": []
  },
  "arm": {
    "goal": "a servo arm that waves hello",
    "summary": "To wave an arm with your parts: wire the servo to D9, 5V and GND. I sent the wiring, the code and parts sized for you to print to your phone.",
    "have": [
      "SG90 servo",
      "jumper wires",
      "Arduino UNO Q (jim)"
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
      },
      {
        "from": "power bank USB-C (5 V, 3 A) or your computer",
        "to": "UNO Q USB-C",
        "note": "jim's own power: 5 V / 3 A per the UNO Q datasheet; on the desk a computer's USB works too"
      }
    ],
    "code": {
      "filename": "wave_an_arm.ino",
      "language": "arduino",
      "text": "// Wave an arm: hobby servo on D9 of the Arduino UNO Q.\n// Software 50 Hz pulses, so it needs no Servo library.\n// Note: uploading this replaces jim's own sketch; re-upload jim's afterwards.\nconst int SERVO_PIN = 9;\n\n// Hold the servo at an angle (0..180) for ms milliseconds.\nvoid hold(int angle, unsigned long ms) {\n  int us = map(constrain(angle, 0, 180), 0, 180, 500, 2400);\n  for (unsigned long t = 0; t < ms; t += 20) {\n    digitalWrite(SERVO_PIN, HIGH);\n    delayMicroseconds(us);\n    digitalWrite(SERVO_PIN, LOW);\n    delay(20 - us / 1000);\n  }\n}\n\nvoid setup() {\n  pinMode(SERVO_PIN, OUTPUT);\n  for (int i = 0; i < 3; i++) {\n    hold(45, 400);\n    hold(135, 400);\n  }\n  hold(90, 400);\n}\n\nvoid loop() {}\n"
    },
    "stl": [
      {
        "name": "chassis_plate",
        "file": "cad/chassis_plate.stl",
        "why": "the base, 14 x 8 holes: jim's tray pins onto it, the servo mount stands on 4 deck posts in front",
        "params": {
          "nx": 14,
          "ny": 8,
          "hole_d": 4.8
        }
      },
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
      },
      {
        "name": "unoq_tray",
        "file": "cad/unoq_tray.stl",
        "why": "jim's tray: the UNO Q screws onto its 4 posts, USB-C edge open",
        "params": {
          "fastener": "tap",
          "hole_d": 4.8
        }
      },
      {
        "name": "deck_post",
        "file": "cad/deck_post.stl",
        "why": "print 4: they lift the servo mount so the servo body clears the plate",
        "params": {
          "pitches": 2,
          "hole_d": 4.8
        }
      }
    ],
    "steps": [
      "Print the base plate, the servo mount, the horn adapter, jim's tray and 4 deck posts.",
      "Screw the servo into the mount and the horn onto the adapter.",
      "Screw jim onto its tray and pin the tray onto the plate.",
      "Pin the 4 deck posts into the plate and pin the servo mount on top.",
      "Wire signal to D9, red to 5V, brown to GND.",
      "Upload the sketch with Arduino App Lab or the Arduino IDE."
    ],
    "board": "unoq",
    "measure": [
      {
        "id": "unoq",
        "label": "Arduino UNO Q (jim)",
        "what": [
          "board outline 68.58 x 53.34",
          "mounting hole positions",
          "underside height (text says under 2 mm, drawing shows 5 mm bars) and bar x positions",
          "LED matrix first LED position",
          "USB-C height above the PCB and how far it sticks out past the edge (0.52 or 0.73)",
          "header pin order against the silkscreen"
        ]
      },
      {
        "id": "sg90",
        "label": "SG90 servo",
        "what": [
          "body length and width",
          "tab screw spacing",
          "tab height from the bottom"
        ]
      },
      {
        "id": "jumpers",
        "label": "jumper wires",
        "what": [
          "length you have (10 or 20 cm)"
        ]
      },
      {
        "id": "lego_technic",
        "label": "LEGO Technic pieces",
        "what": [
          "pin fit in a test print (hole_d 4.6-5.2)"
        ]
      }
    ],
    "unused": [],
    "unknown": []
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

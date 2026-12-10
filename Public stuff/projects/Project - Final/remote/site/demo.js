// demo.js: sample build plans for showing the page without the board. ?demo=car, ?demo=arm
// (?demo=1 = car) are template plans; ?demo=line (a line follower), ?demo=turret (a pan-tilt
// turret), ?demo=arm2 (a 3-joint arm with a gripper) and ?demo=water (a plant waterer) are
// composed plan v2 designs, and ?demo=refuse is a refusal ("a drone that flies") with the
// closest build. All are real output of unoq_app/python/build_plans.py make_plan(), so the
// card, the printed parts (stl.js) and the AR view (assembly.js) see exactly what jim would
// send on ME193/q/<name>/plan.
// Regenerate them from unoq_app/python with the venv Python:
//   cd unoq_app/python
//   ../../../../../my_env/Scripts/python.exe -c "import json; from build_plans import make_plan; print(json.dumps({
//     'car': make_plan('build a robot car that drives forward',
//                      ['2 TT gear motors', 'Cytron Maker Drive', '4xAA battery pack', 'small USB-C power bank', 'jumper wires'], {}),
//     'arm': make_plan('make a servo arm that waves hello', ['SG90 servo', 'jumper wires'], {})}, indent=2, ensure_ascii=False))"
// and for the plan v2 demos (G5, Dec 9; PYTHONIOENCODING=utf-8 so "kg·cm" survives the Windows console):
//   PYTHONIOENCODING=utf-8 ../../../../../my_env/Scripts/python.exe -c "import json; from build_plans import make_plan;
//     car = ['2 TT gear motors', 'Cytron Maker Drive', '4xAA battery pack', 'small USB-C power bank', 'jumper wires']; print(json.dumps({
//     'line': make_plan('build a robot that follows a black line', car, {}),
//     'turret': make_plan('build a turret that looks around', ['SG90 servo', 'small USB-C power bank', 'jumper wires'], {}),
//     'arm2': make_plan('build a robot arm with a gripper', ['SG90 servo', 'jumper wires'], {}),
//     'water': make_plan('build a robot that waters my plant', ['jumper wires'], {}),
//     'refuse': make_plan('build a drone that flies', car, {})}, indent=2, ensure_ascii=False))"
// and paste the results below (the car and arm plans were made before plan v2 and keep their
// v1 shape). The car is a 14 x 10 plate with a Maker Drive, a 4 x AA pack and a
// small power bank; the arm is a 14 x 8 base with the servo mount on 2-pitch deck posts.
// In demo mode the page doesn't connect to the broker at all, so nothing is published, and
// the Build tab's buttons that would talk to jim are disabled.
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
  },

  "line": {
    "goal": "a robot that follows a black line",
    "summary": "I designed a line-following car: two wheels steer by comparing three line sensors. You still need 2 x TT wheel, Pololu ball caster, 1/2 inch ball and 3 x TCRT5000 line sensor module. I sent the parts, the pin table and the steps to your phone.",
    "have": [
      "small USB-C power bank",
      "2 TT gear motors",
      "Cytron Maker Drive",
      "4xAA battery pack",
      "jumper wires",
      "Arduino UNO Q (jim)"
    ],
    "need": [
      "2 x TT wheel",
      "Pololu ball caster, 1/2 inch ball",
      "3 x TCRT5000 line sensor module"
    ],
    "wiring": [
      {
        "from": "small USB-C power bank (5 V)",
        "to": "UNO Q USB-C",
        "note": "jim's own power: 5 V / 3 A per the UNO Q datasheet"
      },
      {
        "from": "Cytron Maker Drive M1A",
        "to": "UNO Q D5",
        "note": "PWM pin"
      },
      {
        "from": "Cytron Maker Drive M1B",
        "to": "UNO Q D6",
        "note": "PWM pin"
      },
      {
        "from": "Cytron Maker Drive M2A",
        "to": "UNO Q D10",
        "note": "PWM pin"
      },
      {
        "from": "Cytron Maker Drive M2B",
        "to": "UNO Q D11",
        "note": "PWM pin"
      },
      {
        "from": "Cytron Maker Drive motor outputs",
        "to": "the two motors' wires",
        "note": "swap a motor's two wires if it spins backwards"
      },
      {
        "from": "4 x AA battery holder (Keystone 2477) +",
        "to": "Cytron Maker Drive motor power input",
        "note": "the pack runs only the motors"
      },
      {
        "from": "4 x AA battery holder (Keystone 2477) -",
        "to": "Cytron Maker Drive GND and UNO Q GND",
        "note": "common ground, or nothing moves"
      },
      {
        "from": "Cytron Maker Drive 5V output",
        "to": "nothing",
        "note": "too weak for jim (it needs up to 3 A): never wire it to jim's 5V"
      },
      {
        "from": "TCRT5000 line sensor module OUT1",
        "to": "UNO Q A0",
        "note": "analog input"
      },
      {
        "from": "TCRT5000 line sensor module OUT2",
        "to": "UNO Q A1",
        "note": "analog input"
      },
      {
        "from": "TCRT5000 line sensor module OUT3",
        "to": "UNO Q A2",
        "note": "analog input"
      },
      {
        "from": "line sensors VCC",
        "to": "UNO Q 3.3V",
        "note": "jim's 3.3V pin"
      },
      {
        "from": "line sensors GND",
        "to": "UNO Q GND",
        "note": ""
      }
    ],
    "code": {
      "filename": "",
      "language": "python",
      "text": ""
    },
    "stl": [
      {
        "name": "unoq_tray",
        "file": "cad/unoq_tray.stl",
        "why": "for the jim (Arduino UNO Q)",
        "params": {
          "fastener": "tap",
          "hole_d": 4.8
        }
      },
      {
        "name": "deck_post",
        "file": "cad/deck_post.stl",
        "why": "for the jim (Arduino UNO Q) (print 4)",
        "params": {
          "pitches": 4,
          "hole_d": 4.8
        }
      },
      {
        "name": "chassis_plate",
        "file": "cad/chassis_plate.stl",
        "why": "for the car plate (14 x 10)",
        "params": {
          "nx": 14,
          "ny": 10,
          "hole_d": 4.8
        }
      },
      {
        "name": "tt_motor_mount",
        "file": "cad/tt_motor_mount.stl",
        "why": "for the two-wheel drive (print 2)",
        "params": {
          "slot_dy": 8.75,
          "hole_d": 4.8
        }
      },
      {
        "name": "caster_mount",
        "file": "cad/caster_mount.stl",
        "why": "for the ball caster: Caster adapter plate, coming with the 3D engine",
        "params": {},
        "planned": true
      },
      {
        "name": "ir_sensor_bar",
        "file": "cad/ir_sensor_bar.stl",
        "why": "for the line sensors: Line sensor bar, coming with the 3D engine",
        "params": {},
        "planned": true
      }
    ],
    "steps": [
      "Print the 14 x 10 car plate. Bolt the two TT motors into their printed mounts with M3 x 30 bolts and press the mounts into the plate.",
      "Press a wheel onto each motor shaft. Put the 4 x AA battery holder (Keystone 2477) between the motor walls; its wires go to the driver's power input.",
      "Mount the Cytron Maker Drive on the plate and connect both motors to its outputs.",
      "Wire the Cytron Maker Drive to jim as in the pin table (M1A to D5, M1B to D6, M2A to D10, M2B to D11). Bolt the ball caster under the back of the plate.",
      "Print the sensor bar, clip in 3 line sensors facing down 3-8 mm above the floor, and fix it under the plate front.",
      "Wire each line sensor's output to its pin in the table, VCC to 3.3V and GND to GND. Print 4 deck posts and press them into the plate around jim's spot.",
      "Print jim's tray, screw jim (the UNO Q) onto it and set it on the deck posts, USB-C toward the open edge.",
      "Give jim power: small USB-C power bank (5 V) into its USB-C port."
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
        "id": "power_bank_5v3a",
        "label": "small USB-C power bank (5 V)",
        "what": [
          "the bank you own: length, width, height",
          "which end the USB-C port is on"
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
        "id": "tt_wheel",
        "label": "TT wheel",
        "what": [
          "tire outer diameter",
          "tire width"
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
        "id": "ball_caster_half_inch",
        "label": "Pololu ball caster, 1/2 inch ball",
        "what": [
          "total height without spacers",
          "hole spacing",
          "hole diameter"
        ]
      },
      {
        "id": "tcrt5000_module",
        "label": "TCRT5000 line sensor module",
        "what": [
          "module board size",
          "sensor height above the board",
          "which pin is AO"
        ]
      }
    ],
    "unused": [],
    "unknown": [],
    "schema": 2,
    "route": "compose",
    "design": {
      "source": "composer",
      "archetype": "line_follower",
      "custom": false,
      "caps": [
        "move.wheels",
        "sense.line"
      ],
      "explain": "two wheels steer by comparing three line sensors",
      "assumptions": [
        "black tape on a light floor",
        "flat floor"
      ],
      "realism": "high"
    },
    "modules": [
      {
        "id": "m1",
        "type": "core_unoq",
        "label": "jim (Arduino UNO Q)",
        "component": "unoq",
        "qty": 1,
        "owned": true,
        "params": {},
        "port": "deck.top",
        "parent": "m3",
        "pins": {},
        "rail": "usb_c",
        "i_typ": 0.5,
        "i_peak": 1.0,
        "mass_g": 30.0,
        "parts": [
          "unoq_tray",
          "deck_post",
          "deck_post",
          "deck_post",
          "deck_post"
        ],
        "driver": null,
        "measure": [
          "unoq"
        ],
        "why": "jim runs the robot and the language model",
        "steps": [
          "deck_posts",
          "jim_tray"
        ],
        "step_text": [
          "Print 4 deck posts and press them into the plate around jim's spot.",
          "Print jim's tray, screw jim (the UNO Q) onto it and set it on the deck posts, USB-C toward the open edge."
        ]
      },
      {
        "id": "m2",
        "type": "power_jim",
        "label": "jim's power",
        "component": "power_bank_5v3a",
        "qty": 1,
        "owned": true,
        "params": {},
        "port": "deck.side",
        "parent": "m3",
        "pins": {},
        "rail": "usb_c",
        "i_typ": 0.0,
        "i_peak": 0.0,
        "mass_g": 100.0,
        "parts": [],
        "driver": null,
        "measure": [
          "power_bank_5v3a"
        ],
        "why": "jim needs it",
        "steps": [
          "jim_power"
        ],
        "step_text": [
          "Give jim power: small USB-C power bank (5 V) into its USB-C port."
        ]
      },
      {
        "id": "m3",
        "type": "chassis_car",
        "label": "car plate (14 x 10)",
        "component": null,
        "qty": 1,
        "owned": true,
        "params": {},
        "port": null,
        "parent": null,
        "pins": {},
        "rail": null,
        "i_typ": 0.0,
        "i_peak": 0.0,
        "mass_g": 0,
        "parts": [
          "chassis_plate"
        ],
        "driver": null,
        "measure": [],
        "why": "",
        "steps": [
          "plate"
        ],
        "step_text": [
          "Print the 14 x 10 car plate."
        ]
      },
      {
        "id": "m4",
        "type": "drive_diff2",
        "label": "two-wheel drive",
        "components": [
          {
            "slot": "motor",
            "component": "tt_motor",
            "qty": 2,
            "owned": true
          },
          {
            "slot": "driver",
            "component": "maker_drive",
            "qty": 1,
            "owned": true
          },
          {
            "slot": "wheel",
            "component": "tt_wheel",
            "qty": 2,
            "owned": false
          },
          {
            "slot": "pack",
            "component": "aa4_keystone_2477",
            "qty": 1,
            "owned": true
          }
        ],
        "qty": 1,
        "owned": false,
        "params": {},
        "port": "chassis.bottom",
        "parent": "m3",
        "pins": {
          "M1A": "D5",
          "M1B": "D6",
          "M2A": "D10",
          "M2B": "D11"
        },
        "rail": "motor",
        "i_typ": 0.33,
        "i_peak": 3.01,
        "mass_g": 231.2,
        "parts": [
          "tt_motor_mount",
          "tt_motor_mount"
        ],
        "driver": "diff_drive",
        "measure": [
          "tt_motor",
          "maker_drive",
          "tt_wheel",
          "aa4_keystone_2477"
        ],
        "why": "drives on wheels, runs a motor",
        "steps": [
          "motor_mounts",
          "wheels",
          "pack",
          "driver_board",
          "wire_signals"
        ],
        "step_text": [
          "Bolt the two TT motors into their printed mounts with M3 x 30 bolts and press the mounts into the plate.",
          "Press a wheel onto each motor shaft.",
          "Put the 4 x AA battery holder (Keystone 2477) between the motor walls; its wires go to the driver's power input.",
          "Mount the Cytron Maker Drive on the plate and connect both motors to its outputs.",
          "Wire the Cytron Maker Drive to jim as in the pin table (M1A to D5, M1B to D6, M2A to D10, M2B to D11)."
        ]
      },
      {
        "id": "m5",
        "type": "caster",
        "label": "ball caster",
        "component": "ball_caster_half_inch",
        "qty": 1,
        "owned": false,
        "params": {},
        "port": "chassis.bottom",
        "parent": "m3",
        "pins": {},
        "rail": null,
        "i_typ": 0.0,
        "i_peak": 0.0,
        "mass_g": 5.0,
        "parts": [
          "caster_mount"
        ],
        "driver": null,
        "measure": [
          "ball_caster_half_inch"
        ],
        "why": "",
        "steps": [
          "caster"
        ],
        "step_text": [
          "Bolt the ball caster under the back of the plate."
        ]
      },
      {
        "id": "m6",
        "type": "line_array",
        "label": "line sensors",
        "component": "tcrt5000_module",
        "qty": 3,
        "owned": false,
        "params": {
          "n": 3
        },
        "port": "chassis.front_under",
        "parent": "m3",
        "pins": {
          "OUT1": "A0",
          "OUT2": "A1",
          "OUT3": "A2"
        },
        "rail": "logic3",
        "i_typ": 0.06,
        "i_peak": 0.06,
        "mass_g": 9.0,
        "parts": [
          "ir_sensor_bar"
        ],
        "driver": "line_array",
        "measure": [
          "tcrt5000_module"
        ],
        "why": "follows a line",
        "steps": [
          "line_bar",
          "wire_sensors"
        ],
        "step_text": [
          "Print the sensor bar, clip in 3 line sensors facing down 3-8 mm above the floor, and fix it under the plate front.",
          "Wire each line sensor's output to its pin in the table, VCC to 3.3V and GND to GND."
        ]
      }
    ],
    "pins": {
      "A0": "m6.OUT1",
      "A1": "m6.OUT2",
      "A2": "m6.OUT3",
      "D10": "m4.M2A",
      "D11": "m4.M2B",
      "D5": "m4.M1A",
      "D6": "m4.M1B"
    },
    "power": {
      "rails": [
        {
          "id": "usb_c",
          "source": "small USB-C power bank (5 V)",
          "v": 5.0,
          "i_max": 3.0,
          "i_peak": 1.06,
          "loads": [
            "m1",
            "m6"
          ],
          "runtime_min": 142.4
        },
        {
          "id": "logic3",
          "source": "jim's 3.3V pin",
          "v": 3.3,
          "i_max": 0.15,
          "i_peak": 0.06,
          "loads": [
            "m6"
          ]
        },
        {
          "id": "motor",
          "source": "4 x AA battery holder (Keystone 2477)",
          "v": [
            4.8,
            6.4
          ],
          "i_max": 2.0,
          "i_peak": 1.67,
          "loads": [
            "m4"
          ],
          "runtime_min": 290.9
        }
      ],
      "runtime_min": 142,
      "notes": []
    },
    "checks": [
      {
        "id": "forbidden",
        "ok": true,
        "value": null,
        "limit": null,
        "unit": null,
        "why": "no refusal rule matches",
        "level": "ok"
      },
      {
        "id": "jim_present",
        "ok": true,
        "value": 1.0,
        "limit": 1.0,
        "unit": "modules",
        "why": "jim (the UNO Q) is the one main computer",
        "level": "ok",
        "code": "physics",
        "numbers": {
          "core_unoq": 1
        }
      },
      {
        "id": "jim_power",
        "ok": true,
        "value": null,
        "limit": null,
        "unit": null,
        "why": "jim runs from its USB-C input",
        "level": "ok",
        "module": "m2",
        "numbers": {
          "source": "power_bank_5v3a"
        }
      },
      {
        "id": "no_power_on_5vsys",
        "ok": true,
        "value": 0.0,
        "limit": 0.0,
        "unit": "loads",
        "why": "datasheet p.10: 5V_SYS is jim's USB net and feeds the whole board. Only template plans (never composed ones) keep one micro servo there, counted against USB-C",
        "level": "ok"
      },
      {
        "id": "rail_current_usb_c",
        "ok": true,
        "value": 1.06,
        "limit": 3.0,
        "unit": "A",
        "why": "jim's own 1.0 A plus its 5V and 3.3V loads",
        "level": "ok",
        "module": "m1",
        "code": "power",
        "numbers": {
          "i_peak": 1.06,
          "i_max": 3.0,
          "loads": [
            "m1",
            "m6"
          ],
          "board": 1.0
        }
      },
      {
        "id": "rail_current_logic3",
        "ok": true,
        "value": 0.06,
        "limit": 0.15,
        "unit": "A",
        "why": "sum of the peak currents on logic3",
        "level": "ok",
        "module": "m6",
        "code": "power",
        "numbers": {
          "i_peak": 0.06,
          "i_max": 0.15,
          "loads": [
            "m6"
          ]
        }
      },
      {
        "id": "rail_current_motor",
        "ok": true,
        "value": 1.67,
        "limit": 2.0,
        "unit": "A",
        "why": "running 0.33 A + the largest stall step 1.34 A from the 4 x AA battery holder (Keystone 2477)",
        "level": "ok",
        "module": "m4",
        "code": "power",
        "numbers": {
          "i_peak": 1.67,
          "i_max": 2.0,
          "loads": [
            "m4"
          ],
          "running": 0.33,
          "largest_step": 1.34,
          "all_stall": 3.01
        }
      },
      {
        "id": "motor_stall_together",
        "ok": true,
        "value": 3.01,
        "limit": 2.0,
        "unit": "A",
        "why": "if every wheel jams at once the motors draw 3.01 A and the 4 x AA battery holder (Keystone 2477) (2.0 A) sags; jim is on its own supply, so it won't reset",
        "level": "warn",
        "module": "m4",
        "code": "power",
        "numbers": {
          "all_stall": 3.01,
          "i_max": 2.0,
          "loads": [
            "m4"
          ]
        }
      },
      {
        "id": "drive_torque_m4",
        "ok": true,
        "value": 0.1195,
        "limit": 0.32,
        "unit": "kg·cm",
        "why": "each motor needs 0.12 kg·cm to move 438 g up a 5° slope; with the pack sagged to 4.8 V a TT gear motor stalls at 0.64, so it can give 0.32 (50 %)",
        "level": "ok",
        "module": "m4",
        "code": "physics",
        "numbers": {
          "mass_g": 437.5,
          "mass_from": "parts",
          "wheel_d_mm": 65.0,
          "n_motors": 2,
          "motor_v": 4.8,
          "stall_kgcm": 0.64,
          "warn_frac": 0.3,
          "fail_frac": 0.5,
          "warn_at": 0.192,
          "force_n": 0.722
        }
      },
      {
        "id": "driver_current_m4",
        "ok": true,
        "value": 1.5,
        "limit": 1.5,
        "unit": "A",
        "why": "tt_motor stalls at 1.50 A; the maker_drive gives 1.0 A per channel (1.5 A peak)",
        "level": "ok",
        "module": "m4",
        "code": "power",
        "numbers": {
          "driver": "maker_drive",
          "motor": "tt_motor",
          "stall_a": 1.5,
          "i_typ": 0.16,
          "i_channel": [
            1.0,
            1.5
          ]
        }
      },
      {
        "id": "servo_count",
        "ok": true,
        "value": 0.0,
        "limit": 2.0,
        "unit": "servos",
        "why": "more than 2 servos need a PCA9685 (jim's sketch pulses at most 2 in software)",
        "level": "ok",
        "code": "too_many_signals",
        "numbers": {
          "soft_servos": 0
        }
      },
      {
        "id": "pins_enough",
        "ok": true,
        "value": 7.0,
        "limit": null,
        "unit": "pins",
        "why": "every signal has a pin",
        "level": "ok",
        "numbers": {
          "pins": 7,
          "pca_channels": 0
        }
      },
      {
        "id": "i2c_addresses",
        "ok": true,
        "value": null,
        "limit": null,
        "unit": null,
        "why": "no two I2C devices share an address on a bus",
        "level": "ok",
        "numbers": {
          "buses": {}
        }
      },
      {
        "id": "logic_levels",
        "ok": true,
        "value": 0.0,
        "limit": 0.0,
        "unit": "signals",
        "why": "every signal is on a pin that takes its voltage",
        "level": "ok",
        "code": "too_many_signals",
        "numbers": {
          "bad": [],
          "dividers": []
        }
      },
      {
        "id": "runtime",
        "ok": true,
        "value": 142.4151,
        "limit": 10.0,
        "unit": "min",
        "why": "80 % of 3145 mAh at 1.06 A on usb_c",
        "level": "ok",
        "code": "power",
        "numbers": {
          "rail": "usb_c",
          "capacity_mah": 3145.0,
          "i_avg": 1.06,
          "fail_min": 3,
          "all": {
            "usb_c": 142.4,
            "motor": 290.9
          }
        }
      },
      {
        "id": "size",
        "ok": true,
        "value": 0.0,
        "limit": [
          14,
          10
        ],
        "unit": null,
        "why": "the parts fill 0 of 1043 mm2 the 14 x 10 plate has free",
        "level": "ok",
        "code": "too_big",
        "numbers": {
          "plate": [
            14,
            10
          ],
          "decks": 1,
          "key": "arch:line_follower:maker_drive:aa4_keystone_2477",
          "placements": null,
          "ports": {
            "m1": "deck.top",
            "m2": "deck.side",
            "m4": "chassis.bottom",
            "m5": "chassis.bottom",
            "m6": "chassis.front_under"
          },
          "fits": true,
          "need": 0,
          "why": "the parts fill 0 of 1043 mm2 the 14 x 10 plate has free",
          "table": "car_tt_maker_drive_aa4_keystone_2477",
          "level0_mm2": 0,
          "usable_mm2": 1044,
          "support": [
            [
              27.2,
              -33.8
            ],
            [
              28.8,
              113.8
            ],
            [
              100.0,
              40.0
            ]
          ],
          "com": [
            54.4,
            40.0,
            30.0
          ],
          "mass_g": 375.2,
          "arms": {}
        }
      }
    ],
    "repairs": [],
    "layout": {
      "plate": [
        14,
        10
      ],
      "decks": 1,
      "key": "arch:line_follower:maker_drive:aa4_keystone_2477",
      "placements": null,
      "ports": {
        "m1": "deck.top",
        "m2": "deck.side",
        "m4": "chassis.bottom",
        "m5": "chassis.bottom",
        "m6": "chassis.front_under"
      },
      "fits": true,
      "need": 0,
      "why": "the parts fill 0 of 1043 mm2 the 14 x 10 plate has free",
      "table": "car_tt_maker_drive_aa4_keystone_2477",
      "level0_mm2": 0,
      "usable_mm2": 1044,
      "support": [
        [
          27.2,
          -33.8
        ],
        [
          28.8,
          113.8
        ],
        [
          100.0,
          40.0
        ]
      ],
      "com": [
        54.4,
        40.0,
        30.0
      ],
      "mass_g": 375.2,
      "arms": {}
    },
    "runtime": {
      "bridge": true,
      "behaviors": [
        "follow_line"
      ],
      "say": [
        "follow the line",
        "stop"
      ]
    },
    "wires": [
      {
        "module": "m2",
        "rail": "usb_c"
      },
      {
        "module": "m4",
        "pin": "D5"
      },
      {
        "module": "m4",
        "pin": "D6"
      },
      {
        "module": "m4",
        "pin": "D10"
      },
      {
        "module": "m4",
        "pin": "D11"
      },
      {
        "module": "m4",
        "kind": "motor_out"
      },
      {
        "module": "m4",
        "rail": "motor"
      },
      {
        "module": "m4",
        "kind": "gnd"
      },
      {
        "module": "m4",
        "kind": "note"
      },
      {
        "module": "m6",
        "pin": "A0"
      },
      {
        "module": "m6",
        "pin": "A1"
      },
      {
        "module": "m6",
        "pin": "A2"
      },
      {
        "module": "m6",
        "rail": "logic3"
      },
      {
        "module": "m6",
        "kind": "gnd"
      }
    ],
    "refusal": null
  },
  "turret": {
    "goal": "a turret that looks around",
    "summary": "I designed a pan-tilt turret: two small servos turn and tilt a head; the phone can ride on top as its eye. You still need SG90 servo and 5-6 V 3 A bench or wall supply. I sent the parts, the pin table and the steps to your phone. I changed: grew the plate to 16 x 12.",
    "have": [
      "small USB-C power bank",
      "SG90 servo",
      "jumper wires",
      "Arduino UNO Q (jim)"
    ],
    "need": [
      "SG90 servo",
      "5-6 V 3 A bench or wall supply"
    ],
    "wiring": [
      {
        "from": "small USB-C power bank (5 V)",
        "to": "UNO Q USB-C",
        "note": "jim's own power: 5 V / 3 A per the UNO Q datasheet"
      },
      {
        "from": "SG90 servo SIG1",
        "to": "UNO Q D9",
        "note": "servo signal"
      },
      {
        "from": "SG90 servo SIG2",
        "to": "UNO Q D12",
        "note": "servo signal"
      },
      {
        "from": "5-6 V 3 A bench or wall supply +",
        "to": "pan-tilt head power (red)",
        "note": "never jim's 5V pin"
      },
      {
        "from": "5-6 V 3 A bench or wall supply +",
        "to": "servo and pump power power (red)",
        "note": "never jim's 5V pin"
      },
      {
        "from": "5-6 V 3 A bench or wall supply -",
        "to": "UNO Q GND",
        "note": "join the grounds"
      }
    ],
    "code": {
      "filename": "",
      "language": "python",
      "text": ""
    },
    "stl": [
      {
        "name": "unoq_tray",
        "file": "cad/unoq_tray.stl",
        "why": "for the jim (Arduino UNO Q)",
        "params": {
          "fastener": "tap",
          "hole_d": 4.8
        }
      },
      {
        "name": "deck_post",
        "file": "cad/deck_post.stl",
        "why": "for the jim (Arduino UNO Q) (print 4)",
        "params": {
          "pitches": 4,
          "hole_d": 4.8
        }
      },
      {
        "name": "base_plate",
        "file": "cad/base_plate.stl",
        "why": "for the base plate (up to 16 x 12): Base plate (non-car, up to 16 x 12), coming with the 3D engine",
        "params": {},
        "planned": true
      },
      {
        "name": "pan_base",
        "file": "cad/pan_base.stl",
        "why": "for the pan-tilt head: Pan servo base, coming with the 3D engine",
        "params": {},
        "planned": true
      },
      {
        "name": "tilt_yoke",
        "file": "cad/tilt_yoke.stl",
        "why": "for the pan-tilt head: Tilt yoke, coming with the 3D engine",
        "params": {},
        "planned": true
      }
    ],
    "steps": [
      "Print the 16 x 12 non-car base plate.",
      "Print the pan base and tilt yoke, fit the pan servo in the base and the tilt servo in the yoke.",
      "Wire the 2 servos as in the pin table; their red wires go to the servo supply, never jim's 5V.",
      "Print 4 deck posts and press them into the plate around jim's spot.",
      "Print jim's tray, screw jim (the UNO Q) onto it and set it on the deck posts, USB-C toward the open edge.",
      "Connect the 5-6 V 3 A bench or wall supply to the servo board or servos; join its minus to jim's GND.",
      "Give jim power: small USB-C power bank (5 V) into its USB-C port."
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
        "id": "power_bank_5v3a",
        "label": "small USB-C power bank (5 V)",
        "what": [
          "the bank you own: length, width, height",
          "which end the USB-C port is on"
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
        "id": "bench_psu_5v",
        "label": "5-6 V 3 A bench or wall supply",
        "what": [
          "output voltage and current on the label",
          "the plug or terminal type"
        ]
      }
    ],
    "unused": [],
    "unknown": [],
    "schema": 2,
    "route": "compose",
    "design": {
      "source": "composer",
      "archetype": "pan_tilt_turret",
      "custom": false,
      "caps": [
        "aim.pan_tilt"
      ],
      "explain": "two small servos turn and tilt a head; the phone can ride on top as its eye",
      "assumptions": [],
      "realism": "high"
    },
    "modules": [
      {
        "id": "m1",
        "type": "core_unoq",
        "label": "jim (Arduino UNO Q)",
        "component": "unoq",
        "qty": 1,
        "owned": true,
        "params": {},
        "port": "deck.top",
        "parent": "m3",
        "pins": {},
        "rail": "usb_c",
        "i_typ": 0.5,
        "i_peak": 1.0,
        "mass_g": 30.0,
        "parts": [
          "unoq_tray",
          "deck_post",
          "deck_post",
          "deck_post",
          "deck_post"
        ],
        "driver": null,
        "measure": [
          "unoq"
        ],
        "why": "jim runs the robot and the language model",
        "steps": [
          "deck_posts",
          "jim_tray"
        ],
        "step_text": [
          "Print 4 deck posts and press them into the plate around jim's spot.",
          "Print jim's tray, screw jim (the UNO Q) onto it and set it on the deck posts, USB-C toward the open edge."
        ]
      },
      {
        "id": "m2",
        "type": "power_jim",
        "label": "jim's power",
        "component": "power_bank_5v3a",
        "qty": 1,
        "owned": true,
        "params": {},
        "port": "deck.side",
        "parent": "m3",
        "pins": {},
        "rail": "usb_c",
        "i_typ": 0.0,
        "i_peak": 0.0,
        "mass_g": 100.0,
        "parts": [],
        "driver": null,
        "measure": [
          "power_bank_5v3a"
        ],
        "why": "jim needs it",
        "steps": [
          "jim_power"
        ],
        "step_text": [
          "Give jim power: small USB-C power bank (5 V) into its USB-C port."
        ]
      },
      {
        "id": "m3",
        "type": "chassis_base",
        "label": "base plate (up to 16 x 12)",
        "component": null,
        "qty": 1,
        "owned": true,
        "params": {
          "plate": [
            16,
            12
          ]
        },
        "port": null,
        "parent": null,
        "pins": {},
        "rail": null,
        "i_typ": 0.0,
        "i_peak": 0.0,
        "mass_g": 0,
        "parts": [
          "base_plate"
        ],
        "driver": null,
        "measure": [],
        "why": "",
        "steps": [
          "plate"
        ],
        "step_text": [
          "Print the 16 x 12 non-car base plate."
        ]
      },
      {
        "id": "m4",
        "type": "pan_tilt",
        "label": "pan-tilt head",
        "component": "sg90",
        "qty": 2,
        "owned": false,
        "params": {
          "payload_g": 0,
          "offset_mm": 30
        },
        "port": "base.center",
        "parent": "m3",
        "pins": {
          "SIG1": "D9",
          "SIG2": "D12"
        },
        "rail": "servo5",
        "i_typ": 0.3,
        "i_peak": 1.3,
        "mass_g": 18.0,
        "parts": [
          "pan_base",
          "tilt_yoke"
        ],
        "driver": "pan_tilt",
        "measure": [
          "sg90"
        ],
        "why": "turns and tilts",
        "steps": [
          "pan_tilt",
          "wire_servos"
        ],
        "step_text": [
          "Print the pan base and tilt yoke, fit the pan servo in the base and the tilt servo in the yoke.",
          "Wire the 2 servos as in the pin table; their red wires go to the servo supply, never jim's 5V."
        ]
      },
      {
        "id": "m5",
        "type": "servo_power",
        "label": "servo and pump power",
        "component": "bench_psu_5v",
        "qty": 1,
        "owned": false,
        "params": {},
        "port": "off_robot",
        "parent": null,
        "pins": {},
        "rail": "servo5",
        "i_typ": 0.0,
        "i_peak": 0.0,
        "mass_g": 0.0,
        "parts": [],
        "driver": null,
        "measure": [
          "bench_psu_5v"
        ],
        "why": "it sits beside the robot: beside the robot, not on it",
        "steps": [
          "servo_power"
        ],
        "step_text": [
          "Connect the 5-6 V 3 A bench or wall supply to the servo board or servos; join its minus to jim's GND."
        ]
      }
    ],
    "pins": {
      "D12": "m4.SIG2",
      "D9": "m4.SIG1"
    },
    "power": {
      "rails": [
        {
          "id": "usb_c",
          "source": "small USB-C power bank (5 V)",
          "v": 5.0,
          "i_max": 3.0,
          "i_peak": 1.0,
          "loads": [
            "m1"
          ],
          "runtime_min": 151.0
        },
        {
          "id": "servo5",
          "source": "5-6 V 3 A bench or wall supply",
          "v": 5.0,
          "i_max": 3.0,
          "i_peak": 0.8,
          "loads": [
            "m4"
          ]
        }
      ],
      "runtime_min": 151,
      "notes": []
    },
    "checks": [
      {
        "id": "forbidden",
        "ok": true,
        "value": null,
        "limit": null,
        "unit": null,
        "why": "no refusal rule matches",
        "level": "ok"
      },
      {
        "id": "jim_present",
        "ok": true,
        "value": 1.0,
        "limit": 1.0,
        "unit": "modules",
        "why": "jim (the UNO Q) is the one main computer",
        "level": "ok",
        "code": "physics",
        "numbers": {
          "core_unoq": 1
        }
      },
      {
        "id": "jim_power",
        "ok": true,
        "value": null,
        "limit": null,
        "unit": null,
        "why": "jim runs from its USB-C input",
        "level": "ok",
        "module": "m2",
        "numbers": {
          "source": "power_bank_5v3a"
        }
      },
      {
        "id": "no_power_on_5vsys",
        "ok": true,
        "value": 0.0,
        "limit": 0.0,
        "unit": "loads",
        "why": "datasheet p.10: 5V_SYS is jim's USB net and feeds the whole board. Only template plans (never composed ones) keep one micro servo there, counted against USB-C",
        "level": "ok"
      },
      {
        "id": "rail_current_usb_c",
        "ok": true,
        "value": 1.0,
        "limit": 3.0,
        "unit": "A",
        "why": "jim's own 1.0 A plus its 5V and 3.3V loads",
        "level": "ok",
        "module": "m1",
        "code": "power",
        "numbers": {
          "i_peak": 1.0,
          "i_max": 3.0,
          "loads": [
            "m1"
          ],
          "board": 1.0
        }
      },
      {
        "id": "rail_current_servo5",
        "ok": true,
        "value": 0.8,
        "limit": 3.0,
        "unit": "A",
        "why": "running 0.30 A + the largest stall step 0.50 A on 5-6 V 3 A bench or wall supply",
        "level": "ok",
        "module": "m4",
        "code": "power",
        "numbers": {
          "i_peak": 0.8,
          "i_max": 3.0,
          "loads": [
            "m4"
          ],
          "running": 0.3,
          "largest_step": 0.5,
          "supply": "bench_psu_5v"
        }
      },
      {
        "id": "servo_hold_m4_1",
        "ok": true,
        "value": 0.0,
        "limit": 1.2,
        "unit": "kg·cm",
        "why": "the tilt servo holds 0 g 3 cm off its axis: it needs 0.0 kg·cm and the SG90 servo gives 1.2",
        "level": "ok",
        "module": "m4",
        "code": "payload",
        "numbers": {
          "payload_g": 0.0,
          "payload_from": "param",
          "offset_mm": 30,
          "joint": "tilt",
          "servo": "sg90",
          "tau": 0.0,
          "sf": 2.0,
          "indexes": [
            1
          ]
        }
      },
      {
        "id": "servo_count",
        "ok": true,
        "value": 2.0,
        "limit": 2.0,
        "unit": "servos",
        "why": "more than 2 servos need a PCA9685 (jim's sketch pulses at most 2 in software)",
        "level": "ok",
        "module": "m4",
        "code": "too_many_signals",
        "numbers": {
          "soft_servos": 2
        }
      },
      {
        "id": "pins_enough",
        "ok": true,
        "value": 2.0,
        "limit": null,
        "unit": "pins",
        "why": "every signal has a pin",
        "level": "ok",
        "numbers": {
          "pins": 2,
          "pca_channels": 0
        }
      },
      {
        "id": "i2c_addresses",
        "ok": true,
        "value": null,
        "limit": null,
        "unit": null,
        "why": "no two I2C devices share an address on a bus",
        "level": "ok",
        "numbers": {
          "buses": {}
        }
      },
      {
        "id": "logic_levels",
        "ok": true,
        "value": 0.0,
        "limit": 0.0,
        "unit": "signals",
        "why": "every signal is on a pin that takes its voltage",
        "level": "ok",
        "code": "too_many_signals",
        "numbers": {
          "bad": [],
          "dividers": []
        }
      },
      {
        "id": "runtime",
        "ok": true,
        "value": 150.96,
        "limit": 10.0,
        "unit": "min",
        "why": "80 % of 3145 mAh at 1.00 A on usb_c",
        "level": "ok",
        "code": "power",
        "numbers": {
          "rail": "usb_c",
          "capacity_mah": 3145.0,
          "i_avg": 1.0,
          "fail_min": 3,
          "all": {
            "usb_c": 151.0
          }
        }
      },
      {
        "id": "size",
        "ok": true,
        "value": 1593.0,
        "limit": [
          16,
          12
        ],
        "unit": null,
        "why": "the parts fill 1592 of 6022 mm2 the 16 x 12 plate has free",
        "level": "ok",
        "code": "too_big",
        "numbers": {
          "plate": [
            16,
            12
          ],
          "decks": 1,
          "key": "arch:pan_tilt_turret",
          "placements": null,
          "ports": {
            "m1": "deck.top",
            "m2": "deck.side",
            "m4": "base.center",
            "m5": "off_robot"
          },
          "fits": true,
          "need": 1593,
          "why": "the parts fill 1592 of 6022 mm2 the 16 x 12 plate has free",
          "table": null,
          "level0_mm2": 1593,
          "usable_mm2": 6022,
          "support": [
            [
              0.0,
              0.0
            ],
            [
              128.0,
              0.0
            ],
            [
              128.0,
              96.0
            ],
            [
              0.0,
              96.0
            ]
          ],
          "com": [
            62.7,
            48.0,
            30.0
          ],
          "mass_g": 148.0,
          "arms": {}
        }
      }
    ],
    "repairs": [
      {
        "rule": "size",
        "did": "grew the plate to 16 x 12",
        "why": "the pan-tilt head swings 30 mm around its axis and a 14 x 8 plate has 40 mm in front of jim's deck",
        "check": "size"
      }
    ],
    "layout": {
      "plate": [
        16,
        12
      ],
      "decks": 1,
      "key": "arch:pan_tilt_turret",
      "placements": null,
      "ports": {
        "m1": "deck.top",
        "m2": "deck.side",
        "m4": "base.center",
        "m5": "off_robot"
      },
      "fits": true,
      "need": 1593,
      "why": "the parts fill 1592 of 6022 mm2 the 16 x 12 plate has free",
      "table": null,
      "level0_mm2": 1593,
      "usable_mm2": 6022,
      "support": [
        [
          0.0,
          0.0
        ],
        [
          128.0,
          0.0
        ],
        [
          128.0,
          96.0
        ],
        [
          0.0,
          96.0
        ]
      ],
      "com": [
        62.7,
        48.0,
        30.0
      ],
      "mass_g": 148.0,
      "arms": {}
    },
    "runtime": {
      "bridge": true,
      "behaviors": [
        "sweep"
      ],
      "say": [
        "look left",
        "look up",
        "sweep"
      ]
    },
    "wires": [
      {
        "module": "m2",
        "rail": "usb_c"
      },
      {
        "module": "m4",
        "pin": "D9"
      },
      {
        "module": "m4",
        "pin": "D12"
      },
      {
        "module": "m4",
        "rail": "servo5"
      },
      {
        "module": "m5",
        "rail": "servo5"
      },
      {
        "module": "m5",
        "kind": "gnd"
      }
    ],
    "refusal": null
  },
  "arm2": {
    "goal": "a robot arm with a gripper",
    "summary": "I designed a 3-joint arm with gripper: two MG996R and an MG90S move the arm, an SG90 closes the gripper; a PCA9685 drives all four. You still need 6 more parts, listed on your phone. I sent the parts, the pin table and the steps to your phone.",
    "have": [
      "SG90 servo",
      "jumper wires",
      "Arduino UNO Q (jim)"
    ],
    "need": [
      "a small USB-C power bank for jim, no bigger than 41 x 30 x 40 mm (5 V / 3 A recommended, the UNO Q datasheet's rating; a smaller bank may brown out)",
      "MG996R servo",
      "MG90S servo",
      "SG90 servo",
      "PCA9685 16-channel servo board",
      "5 V 5 A bench or wall supply"
    ],
    "wiring": [
      {
        "from": "small USB-C power bank (5 V)",
        "to": "UNO Q USB-C",
        "note": "jim's own power: 5 V / 3 A per the UNO Q datasheet"
      },
      {
        "from": "SG90 servo SIG1",
        "to": "PCA9685 channel 0",
        "note": "servo signal"
      },
      {
        "from": "SG90 servo SIG2",
        "to": "PCA9685 channel 1",
        "note": "servo signal"
      },
      {
        "from": "SG90 servo SIG3",
        "to": "PCA9685 channel 2",
        "note": "servo signal"
      },
      {
        "from": "SG90 servo SIG",
        "to": "PCA9685 channel 3",
        "note": "servo signal"
      },
      {
        "from": "PCA9685 16-channel servo board SCL",
        "to": "UNO Q SCL",
        "note": ""
      },
      {
        "from": "PCA9685 16-channel servo board SDA",
        "to": "UNO Q SDA",
        "note": ""
      },
      {
        "from": "PCA9685 servo board VCC",
        "to": "UNO Q 3.3V",
        "note": "jim's 3.3V pin"
      },
      {
        "from": "PCA9685 servo board GND",
        "to": "UNO Q GND",
        "note": ""
      },
      {
        "from": "5 V 5 A bench or wall supply +",
        "to": "PCA9685 V+",
        "note": "servo power; never jim's 5V"
      },
      {
        "from": "5 V 5 A bench or wall supply -",
        "to": "UNO Q GND",
        "note": "join the grounds"
      }
    ],
    "code": {
      "filename": "",
      "language": "python",
      "text": ""
    },
    "stl": [
      {
        "name": "unoq_tray",
        "file": "cad/unoq_tray.stl",
        "why": "for the jim (Arduino UNO Q)",
        "params": {
          "fastener": "tap",
          "hole_d": 4.8
        }
      },
      {
        "name": "deck_post",
        "file": "cad/deck_post.stl",
        "why": "for the jim (Arduino UNO Q) (print 4)",
        "params": {
          "pitches": 4,
          "hole_d": 4.8
        }
      },
      {
        "name": "base_plate",
        "file": "cad/base_plate.stl",
        "why": "for the base plate (up to 16 x 12): Base plate (non-car, up to 16 x 12), coming with the 3D engine",
        "params": {},
        "planned": true
      },
      {
        "name": "arm_base",
        "file": "cad/arm_base.stl",
        "why": "for the servo arm: Arm turntable base, coming with the 3D engine",
        "params": {},
        "planned": true
      },
      {
        "name": "arm_link",
        "file": "cad/arm_link.stl",
        "why": "for the servo arm (print 3): Arm link, coming with the 3D engine",
        "params": {},
        "planned": true
      },
      {
        "name": "gripper",
        "file": "cad/gripper.stl",
        "why": "for the gripper: Gripper jaws, coming with the 3D engine",
        "params": {},
        "planned": true
      },
      {
        "name": "board_mount",
        "file": "cad/board_mount.stl",
        "why": "for the PCA9685 servo board: Board mount (standoffs), coming with the 3D engine",
        "params": {},
        "planned": true
      }
    ],
    "steps": [
      "Print the 16 x 12 non-car base plate. Print the arm base and screw the base servo into it. Print 3 arm links and join them servo to servo, horns screwed tight.",
      "Wire the 3 servos as in the pin table; their red wires go to the servo supply, never jim's 5V.",
      "Print the gripper, fit the SG90 servo and screw it to the arm's tip.",
      "Wire the SG90 servo's signal to PCA9685 channel 3, red to the servo supply's +, brown to GND (join the grounds).",
      "Mount the PCA9685: SDA/SCL to jim's SDA/SCL, VCC to 3.3V, the servo supply to V+. Print 4 deck posts and press them into the plate around jim's spot.",
      "Print jim's tray, screw jim (the UNO Q) onto it and set it on the deck posts, USB-C toward the open edge.",
      "Connect the 5 V 5 A bench or wall supply to the servo board or servos; join its minus to jim's GND.",
      "Give jim power: small USB-C power bank (5 V) into its USB-C port."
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
        "id": "power_bank_5v3a",
        "label": "small USB-C power bank (5 V)",
        "what": [
          "the bank you own: length, width, height",
          "which end the USB-C port is on"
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
        "id": "mg996r",
        "label": "MG996R servo",
        "what": [
          "body length and width",
          "tab screw spacing (both rows)",
          "tab height from the bottom"
        ]
      },
      {
        "id": "mg90s",
        "label": "MG90S servo",
        "what": [
          "body length and width",
          "tab screw spacing",
          "tab height from the bottom"
        ]
      },
      {
        "id": "pca9685",
        "label": "PCA9685 16-channel servo board",
        "what": [
          "board size and hole positions",
          "height with headers and the terminal block"
        ]
      },
      {
        "id": "bench_psu_5v_5a",
        "label": "5 V 5 A bench or wall supply",
        "what": [
          "output voltage and current on the label",
          "the plug or terminal type"
        ]
      }
    ],
    "unused": [],
    "unknown": [],
    "schema": 2,
    "route": "compose",
    "design": {
      "source": "composer",
      "archetype": "arm_gripper",
      "custom": false,
      "caps": [
        "arm",
        "grab"
      ],
      "explain": "two MG996R and an MG90S move the arm, an SG90 closes the gripper; a PCA9685 drives all four",
      "assumptions": [
        "payload up to 50 g",
        "reach about 10 cm (two 50 mm links past the shoulder)",
        "arm sits on a desk"
      ],
      "realism": "high"
    },
    "modules": [
      {
        "id": "m1",
        "type": "core_unoq",
        "label": "jim (Arduino UNO Q)",
        "component": "unoq",
        "qty": 1,
        "owned": true,
        "params": {},
        "port": "deck.top",
        "parent": "m3",
        "pins": {},
        "rail": "usb_c",
        "i_typ": 0.5,
        "i_peak": 1.0,
        "mass_g": 30.0,
        "parts": [
          "unoq_tray",
          "deck_post",
          "deck_post",
          "deck_post",
          "deck_post"
        ],
        "driver": null,
        "measure": [
          "unoq"
        ],
        "why": "jim runs the robot and the language model",
        "steps": [
          "deck_posts",
          "jim_tray"
        ],
        "step_text": [
          "Print 4 deck posts and press them into the plate around jim's spot.",
          "Print jim's tray, screw jim (the UNO Q) onto it and set it on the deck posts, USB-C toward the open edge."
        ]
      },
      {
        "id": "m2",
        "type": "power_jim",
        "label": "jim's power",
        "component": "power_bank_5v3a",
        "qty": 1,
        "owned": false,
        "params": {},
        "port": "deck.side",
        "parent": "m3",
        "pins": {},
        "rail": "usb_c",
        "i_typ": 0.0,
        "i_peak": 0.0,
        "mass_g": 100.0,
        "parts": [],
        "driver": null,
        "measure": [
          "power_bank_5v3a"
        ],
        "why": "jim needs it",
        "steps": [
          "jim_power"
        ],
        "step_text": [
          "Give jim power: small USB-C power bank (5 V) into its USB-C port."
        ]
      },
      {
        "id": "m3",
        "type": "chassis_base",
        "label": "base plate (up to 16 x 12)",
        "component": null,
        "qty": 1,
        "owned": true,
        "params": {
          "plate": [
            16,
            12
          ]
        },
        "port": null,
        "parent": null,
        "pins": {},
        "rail": null,
        "i_typ": 0.0,
        "i_peak": 0.0,
        "mass_g": 0,
        "parts": [
          "base_plate"
        ],
        "driver": null,
        "measure": [],
        "why": "",
        "steps": [
          "plate"
        ],
        "step_text": [
          "Print the 16 x 12 non-car base plate."
        ]
      },
      {
        "id": "m4",
        "type": "arm_ndof",
        "label": "servo arm",
        "components": [
          {
            "slot": "servo",
            "component": "sg90",
            "qty": 1,
            "owned": true
          },
          {
            "slot": "servo",
            "component": "mg996r",
            "qty": 1,
            "owned": false
          },
          {
            "slot": "servo",
            "component": "mg90s",
            "qty": 1,
            "owned": false
          }
        ],
        "qty": 1,
        "owned": false,
        "params": {
          "n": 3,
          "link_mm": 50,
          "payload_g": 50,
          "link_g": 15
        },
        "port": "base.center",
        "parent": "m3",
        "pins": {
          "SIG1": "pca9685:0",
          "SIG2": "pca9685:1",
          "SIG3": "pca9685:2"
        },
        "rail": "servo5",
        "i_typ": 1.25,
        "i_peak": 3.85,
        "mass_g": 77.4,
        "parts": [
          "arm_base",
          "arm_link",
          "arm_link",
          "arm_link"
        ],
        "driver": "arm",
        "measure": [
          "sg90",
          "mg996r",
          "mg90s"
        ],
        "why": "reaches with an arm",
        "steps": [
          "arm_base",
          "arm_links",
          "wire_servos"
        ],
        "step_text": [
          "Print the arm base and screw the base servo into it.",
          "Print 3 arm links and join them servo to servo, horns screwed tight.",
          "Wire the 3 servos as in the pin table; their red wires go to the servo supply, never jim's 5V."
        ]
      },
      {
        "id": "m5",
        "type": "gripper",
        "label": "gripper",
        "component": "sg90",
        "qty": 1,
        "owned": false,
        "params": {
          "jaw_mm": 30
        },
        "port": "arm.tip",
        "parent": "m4",
        "pins": {
          "SIG": "pca9685:3"
        },
        "rail": "servo5",
        "i_typ": 0.15,
        "i_peak": 0.65,
        "mass_g": 9.0,
        "parts": [
          "gripper"
        ],
        "driver": "gripper",
        "measure": [
          "sg90"
        ],
        "why": "picks things up",
        "steps": [
          "gripper",
          "wire_servo"
        ],
        "step_text": [
          "Print the gripper, fit the SG90 servo and screw it to the arm's tip.",
          "Wire the SG90 servo's signal to PCA9685 channel 3, red to the servo supply's +, brown to GND (join the grounds)."
        ]
      },
      {
        "id": "m6",
        "type": "servo_board",
        "label": "PCA9685 servo board",
        "component": "pca9685",
        "qty": 1,
        "owned": false,
        "params": {},
        "port": "deck.side",
        "parent": "m3",
        "pins": {
          "SCL": "SCL",
          "SDA": "SDA"
        },
        "rail": "logic3",
        "i_typ": 0.01,
        "i_peak": 0.01,
        "mass_g": 9.0,
        "parts": [
          "board_mount"
        ],
        "driver": null,
        "measure": [
          "pca9685"
        ],
        "why": "",
        "steps": [
          "servo_board"
        ],
        "step_text": [
          "Mount the PCA9685: SDA/SCL to jim's SDA/SCL, VCC to 3.3V, the servo supply to V+."
        ]
      },
      {
        "id": "m7",
        "type": "servo_power",
        "label": "servo and pump power",
        "component": "bench_psu_5v_5a",
        "qty": 1,
        "owned": false,
        "params": {},
        "port": "off_robot",
        "parent": null,
        "pins": {},
        "rail": "servo5",
        "i_typ": 0.0,
        "i_peak": 0.0,
        "mass_g": 0.0,
        "parts": [],
        "driver": null,
        "measure": [
          "bench_psu_5v_5a"
        ],
        "why": "it sits beside the robot: beside the robot, not on it",
        "steps": [
          "servo_power"
        ],
        "step_text": [
          "Connect the 5 V 5 A bench or wall supply to the servo board or servos; join its minus to jim's GND."
        ]
      }
    ],
    "pins": {
      "SCL": "m6.SCL",
      "SDA": "m6.SDA",
      "pca9685:0": "m4.SIG1",
      "pca9685:1": "m4.SIG2",
      "pca9685:2": "m4.SIG3",
      "pca9685:3": "m5.SIG"
    },
    "power": {
      "rails": [
        {
          "id": "usb_c",
          "source": "small USB-C power bank (5 V)",
          "v": 5.0,
          "i_max": 3.0,
          "i_peak": 1.01,
          "loads": [
            "m1",
            "m6"
          ],
          "runtime_min": 149.5
        },
        {
          "id": "logic3",
          "source": "jim's 3.3V pin",
          "v": 3.3,
          "i_max": 0.15,
          "i_peak": 0.01,
          "loads": [
            "m6"
          ]
        },
        {
          "id": "servo5",
          "source": "5 V 5 A bench or wall supply",
          "v": 5.0,
          "i_max": 5.0,
          "i_peak": 3.0,
          "loads": [
            "m4",
            "m5"
          ]
        }
      ],
      "runtime_min": 149,
      "notes": []
    },
    "checks": [
      {
        "id": "forbidden",
        "ok": true,
        "value": null,
        "limit": null,
        "unit": null,
        "why": "no refusal rule matches",
        "level": "ok"
      },
      {
        "id": "jim_present",
        "ok": true,
        "value": 1.0,
        "limit": 1.0,
        "unit": "modules",
        "why": "jim (the UNO Q) is the one main computer",
        "level": "ok",
        "code": "physics",
        "numbers": {
          "core_unoq": 1
        }
      },
      {
        "id": "jim_power",
        "ok": true,
        "value": null,
        "limit": null,
        "unit": null,
        "why": "jim runs from its USB-C input",
        "level": "ok",
        "module": "m2",
        "numbers": {
          "source": "power_bank_5v3a"
        }
      },
      {
        "id": "no_power_on_5vsys",
        "ok": true,
        "value": 0.0,
        "limit": 0.0,
        "unit": "loads",
        "why": "datasheet p.10: 5V_SYS is jim's USB net and feeds the whole board. Only template plans (never composed ones) keep one micro servo there, counted against USB-C",
        "level": "ok"
      },
      {
        "id": "rail_current_usb_c",
        "ok": true,
        "value": 1.01,
        "limit": 3.0,
        "unit": "A",
        "why": "jim's own 1.0 A plus its 5V and 3.3V loads",
        "level": "ok",
        "module": "m1",
        "code": "power",
        "numbers": {
          "i_peak": 1.01,
          "i_max": 3.0,
          "loads": [
            "m1",
            "m6"
          ],
          "board": 1.0
        }
      },
      {
        "id": "rail_current_logic3",
        "ok": true,
        "value": 0.01,
        "limit": 0.15,
        "unit": "A",
        "why": "sum of the peak currents on logic3",
        "level": "ok",
        "module": "m6",
        "code": "power",
        "numbers": {
          "i_peak": 0.01,
          "i_max": 0.15,
          "loads": [
            "m6"
          ]
        }
      },
      {
        "id": "rail_current_servo5",
        "ok": true,
        "value": 3.0,
        "limit": 5.0,
        "unit": "A",
        "why": "running 1.40 A + the largest stall step 1.60 A on 5 V 5 A bench or wall supply",
        "level": "ok",
        "module": "m4",
        "code": "power",
        "numbers": {
          "i_peak": 3.0,
          "i_max": 5.0,
          "loads": [
            "m4",
            "m5"
          ],
          "running": 1.4,
          "largest_step": 1.6,
          "supply": "bench_psu_5v_5a"
        }
      },
      {
        "id": "servo_stall_together",
        "ok": true,
        "value": 3.85,
        "limit": 5.0,
        "unit": "A",
        "why": "servos rarely all stall at once: FAIL when the running currents plus the largest single stall step (i_peak - i_typ) exceed the supply; WARN when the joints that hold the payload together (arm_ndof.load_joints plus a gripper) could stall at once beyond it",
        "level": "ok",
        "module": "m4",
        "code": "power",
        "numbers": {
          "servos": [
            "mg996r",
            "mg90s",
            "sg90"
          ]
        }
      },
      {
        "id": "servo_hold_m4_1",
        "ok": true,
        "value": 1.614,
        "limit": 9.4,
        "unit": "kg·cm",
        "why": "the shoulder mg996r must give 2.0 x the 0.81 kg·cm it holds",
        "level": "ok",
        "module": "m4",
        "code": "payload",
        "numbers": {
          "joint": "shoulder",
          "servo": "mg996r",
          "tau": 0.807,
          "sf": 2.0,
          "payload_g": 50.0,
          "reach_mm": 100.0,
          "link_mm": 50.0,
          "link_g": 15.0,
          "tip_g": 9,
          "items": [
            [
              59.0,
              10.0
            ],
            [
              15.0,
              2.5
            ],
            [
              15.0,
              7.5
            ],
            [
              13.4,
              5.0
            ]
          ]
        }
      },
      {
        "id": "servo_hold_m4_2",
        "ok": true,
        "value": 0.665,
        "limit": 1.8,
        "unit": "kg·cm",
        "why": "the elbow mg90s must give 2.0 x the 0.33 kg·cm it holds",
        "level": "ok",
        "module": "m4",
        "code": "payload",
        "numbers": {
          "joint": "elbow",
          "servo": "mg90s",
          "tau": 0.332,
          "sf": 2.0,
          "payload_g": 50.0,
          "reach_mm": 100.0,
          "link_mm": 50.0,
          "link_g": 15.0,
          "tip_g": 9,
          "items": [
            [
              59.0,
              5.0
            ],
            [
              15.0,
              2.5
            ]
          ]
        }
      },
      {
        "id": "payload_limit",
        "ok": true,
        "value": 50.0,
        "limit": 500.0,
        "unit": "g",
        "why": "an arm on jim's parts lifts at most 500 g",
        "level": "ok",
        "module": "m4",
        "code": "payload",
        "numbers": {
          "payload_g": 50.0
        }
      },
      {
        "id": "servo_count",
        "ok": true,
        "value": 0.0,
        "limit": 2.0,
        "unit": "servos",
        "why": "more than 2 servos need a PCA9685 (jim's sketch pulses at most 2 in software)",
        "level": "ok",
        "code": "too_many_signals",
        "numbers": {
          "soft_servos": 0
        }
      },
      {
        "id": "pins_enough",
        "ok": true,
        "value": 2.0,
        "limit": null,
        "unit": "pins",
        "why": "every signal has a pin",
        "level": "ok",
        "numbers": {
          "pins": 2,
          "pca_channels": 4
        }
      },
      {
        "id": "i2c_addresses",
        "ok": true,
        "value": null,
        "limit": null,
        "unit": null,
        "why": "no two I2C devices share an address on a bus",
        "level": "ok",
        "numbers": {
          "buses": {
            "i2c2": [
              "m6"
            ]
          }
        }
      },
      {
        "id": "logic_levels",
        "ok": true,
        "value": 0.0,
        "limit": 0.0,
        "unit": "signals",
        "why": "every signal is on a pin that takes its voltage",
        "level": "ok",
        "code": "too_many_signals",
        "numbers": {
          "bad": [],
          "dividers": []
        }
      },
      {
        "id": "tipping_arm_m4",
        "ok": true,
        "value": 25.5721,
        "limit": 9.6,
        "unit": "mm",
        "why": "50 g held 10 cm out stays upright: its weight lands 26 mm inside the base's edge",
        "level": "ok",
        "module": "m4",
        "code": "physics",
        "numbers": {
          "payload_g": 50.0,
          "reach_mm": 100.0,
          "m_robot_g": 376.7,
          "margin_mm": 25.6,
          "reserve_mm": 9.6,
          "base": [
            64.0,
            48.0
          ],
          "geometry": "fallback (plate centre, parts)",
          "moving": [
            [
              50.0,
              100.0,
              "payload"
            ],
            [
              24.0,
              100.0,
              "gripper"
            ],
            [
              15.0,
              25.0,
              "link 1"
            ],
            [
              15.0,
              75.0,
              "link 2"
            ],
            [
              13.4,
              50.0,
              "mg90s"
            ]
          ],
          "clamped": false
        }
      },
      {
        "id": "runtime",
        "ok": true,
        "value": 149.4653,
        "limit": 10.0,
        "unit": "min",
        "why": "80 % of 3145 mAh at 1.01 A on usb_c",
        "level": "ok",
        "code": "power",
        "numbers": {
          "rail": "usb_c",
          "capacity_mah": 3145.0,
          "i_avg": 1.01,
          "fail_min": 3,
          "all": {
            "usb_c": 149.5
          }
        }
      },
      {
        "id": "size",
        "ok": true,
        "value": 3861.0,
        "limit": [
          16,
          12
        ],
        "unit": null,
        "why": "the parts fill 3861 of 6022 mm2 the 16 x 12 plate has free",
        "level": "ok",
        "code": "too_big",
        "numbers": {
          "plate": [
            16,
            12
          ],
          "decks": 1,
          "key": "arch:arm_gripper",
          "placements": null,
          "ports": {
            "m1": "deck.top",
            "m2": "deck.side",
            "m4": "base.center",
            "m5": "arm.tip",
            "m6": "deck.side",
            "m7": "off_robot"
          },
          "fits": true,
          "need": 3861,
          "why": "the parts fill 3861 of 6022 mm2 the 16 x 12 plate has free",
          "table": null,
          "level0_mm2": 3861,
          "usable_mm2": 6022,
          "support": [
            [
              0.0,
              0.0
            ],
            [
              128.0,
              0.0
            ],
            [
              128.0,
              96.0
            ],
            [
              0.0,
              96.0
            ]
          ],
          "com": [
            72.6,
            48.0,
            30.0
          ],
          "mass_g": 225.4,
          "arms": {
            "m4": [
              100.0,
              48.0
            ]
          }
        }
      }
    ],
    "repairs": [],
    "layout": {
      "plate": [
        16,
        12
      ],
      "decks": 1,
      "key": "arch:arm_gripper",
      "placements": null,
      "ports": {
        "m1": "deck.top",
        "m2": "deck.side",
        "m4": "base.center",
        "m5": "arm.tip",
        "m6": "deck.side",
        "m7": "off_robot"
      },
      "fits": true,
      "need": 3861,
      "why": "the parts fill 3861 of 6022 mm2 the 16 x 12 plate has free",
      "table": null,
      "level0_mm2": 3861,
      "usable_mm2": 6022,
      "support": [
        [
          0.0,
          0.0
        ],
        [
          128.0,
          0.0
        ],
        [
          128.0,
          96.0
        ],
        [
          0.0,
          96.0
        ]
      ],
      "com": [
        72.6,
        48.0,
        30.0
      ],
      "mass_g": 225.4,
      "arms": {
        "m4": [
          100.0,
          48.0
        ]
      }
    },
    "runtime": {
      "bridge": true,
      "behaviors": [
        "pose"
      ],
      "say": [
        "home",
        "reach",
        "grab",
        "drop"
      ]
    },
    "wires": [
      {
        "module": "m2",
        "rail": "usb_c"
      },
      {
        "module": "m4",
        "pin": "pca9685:0"
      },
      {
        "module": "m4",
        "pin": "pca9685:1"
      },
      {
        "module": "m4",
        "pin": "pca9685:2"
      },
      {
        "module": "m5",
        "pin": "pca9685:3"
      },
      {
        "module": "m6",
        "pin": "SCL"
      },
      {
        "module": "m6",
        "pin": "SDA"
      },
      {
        "module": "m6",
        "rail": "logic3"
      },
      {
        "module": "m6",
        "kind": "gnd"
      },
      {
        "module": "m6",
        "rail": "servo5"
      },
      {
        "module": "m7",
        "kind": "gnd"
      }
    ],
    "refusal": null
  },
  "water": {
    "goal": "a robot that waters my plant",
    "summary": "I designed a plant waterer: a soil sensor in the pot tells jim when to run a small pump for a few seconds. You still need 5 more parts, listed on your phone. I sent the parts, the pin table and the steps to your phone.",
    "have": [
      "jumper wires",
      "Arduino UNO Q (jim)"
    ],
    "need": [
      "USB-C wall supply (5 V 3 A)",
      "capacitive soil moisture sensor v1.2",
      "mini 5 V submersible water pump",
      "logic-level MOSFET switch module (AO3400 or IRLZ44N)",
      "5-6 V 3 A bench or wall supply"
    ],
    "wiring": [
      {
        "from": "USB-C wall supply (5 V 3 A)",
        "to": "UNO Q USB-C",
        "note": "jim's own power: 5 V / 3 A per the UNO Q datasheet"
      },
      {
        "from": "capacitive soil moisture sensor v1.2 AOUT",
        "to": "UNO Q A0",
        "note": "analog input"
      },
      {
        "from": "soil moisture sensor VCC",
        "to": "UNO Q 3.3V",
        "note": "jim's 3.3V pin"
      },
      {
        "from": "soil moisture sensor GND",
        "to": "UNO Q GND",
        "note": ""
      },
      {
        "from": "logic-level MOSFET switch module (AO3400 or IRLZ44N) SIG",
        "to": "UNO Q D7",
        "note": "digital pin"
      },
      {
        "from": "5-6 V 3 A bench or wall supply +",
        "to": "water pump power (red)",
        "note": "never jim's 5V pin"
      },
      {
        "from": "5-6 V 3 A bench or wall supply +",
        "to": "servo and pump power power (red)",
        "note": "never jim's 5V pin"
      },
      {
        "from": "5-6 V 3 A bench or wall supply -",
        "to": "UNO Q GND",
        "note": "join the grounds"
      }
    ],
    "code": {
      "filename": "",
      "language": "python",
      "text": ""
    },
    "stl": [
      {
        "name": "unoq_tray",
        "file": "cad/unoq_tray.stl",
        "why": "for the jim (Arduino UNO Q)",
        "params": {
          "fastener": "tap",
          "hole_d": 4.8
        }
      },
      {
        "name": "deck_post",
        "file": "cad/deck_post.stl",
        "why": "for the jim (Arduino UNO Q) (print 4)",
        "params": {
          "pitches": 4,
          "hole_d": 4.8
        }
      },
      {
        "name": "chassis_plate",
        "file": "cad/chassis_plate.stl",
        "why": "for the base plate (up to 16 x 12)",
        "params": {
          "nx": 14,
          "ny": 8,
          "hole_d": 4.8
        }
      },
      {
        "name": "pump_bracket",
        "file": "cad/pump_bracket.stl",
        "why": "for the water pump: Pump bracket, coming with the 3D engine",
        "params": {},
        "planned": true
      },
      {
        "name": "tube_clip",
        "file": "cad/tube_clip.stl",
        "why": "for the water pump (print 2): Tube clip, coming with the 3D engine",
        "params": {},
        "planned": true
      }
    ],
    "steps": [
      "Print the 14 x 8 non-car base plate. Put the pump in a cup of water below the plant and run the tube into the pot.",
      "Wire the pump through the MOSFET module: its signal to D7, the pump to its output, the 5 V supply to its input.",
      "Push the soil sensor into the pot up to its line.",
      "Wire the capacitive soil moisture sensor v1.2: signal to A0, power and GND as in the table.",
      "Print 4 deck posts and press them into the plate around jim's spot.",
      "Print jim's tray, screw jim (the UNO Q) onto it and set it on the deck posts, USB-C toward the open edge.",
      "Connect the 5-6 V 3 A bench or wall supply to the servo board or servos; join its minus to jim's GND.",
      "Give jim power: USB-C wall supply (5 V 3 A) into its USB-C port."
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
        "id": "usb_wall_5v3a",
        "label": "USB-C wall supply (5 V 3 A)",
        "what": [
          "the 5 V current on its label (3 A or more)"
        ]
      },
      {
        "id": "soil_capacitive_v12",
        "label": "capacitive soil moisture sensor v1.2",
        "what": [
          "probe length and width",
          "dry and wet readings in your soil"
        ]
      },
      {
        "id": "pump_5v_mini",
        "label": "mini 5 V submersible water pump",
        "what": [
          "body size",
          "outlet diameter for the tube",
          "running current at 5 V"
        ]
      },
      {
        "id": "mosfet_logic_module",
        "label": "logic-level MOSFET switch module (AO3400 or IRLZ44N)",
        "what": [
          "board size and holes",
          "MOSFET part number printed on it"
        ]
      },
      {
        "id": "bench_psu_5v",
        "label": "5-6 V 3 A bench or wall supply",
        "what": [
          "output voltage and current on the label",
          "the plug or terminal type"
        ]
      }
    ],
    "unused": [],
    "unknown": [],
    "schema": 2,
    "route": "compose",
    "design": {
      "source": "composer",
      "archetype": "plant_waterer",
      "custom": false,
      "caps": [
        "sense.soil",
        "water.pump"
      ],
      "explain": "a soil sensor in the pot tells jim when to run a small pump for a few seconds",
      "assumptions": [
        "jim stays plugged into a USB wall supply",
        "the pump sits in a cup of water below jim"
      ],
      "realism": "high"
    },
    "modules": [
      {
        "id": "m1",
        "type": "core_unoq",
        "label": "jim (Arduino UNO Q)",
        "component": "unoq",
        "qty": 1,
        "owned": true,
        "params": {},
        "port": "deck.top",
        "parent": "m3",
        "pins": {},
        "rail": "usb_c",
        "i_typ": 0.5,
        "i_peak": 1.0,
        "mass_g": 30.0,
        "parts": [
          "unoq_tray",
          "deck_post",
          "deck_post",
          "deck_post",
          "deck_post"
        ],
        "driver": null,
        "measure": [
          "unoq"
        ],
        "why": "jim runs the robot and the language model",
        "steps": [
          "deck_posts",
          "jim_tray"
        ],
        "step_text": [
          "Print 4 deck posts and press them into the plate around jim's spot.",
          "Print jim's tray, screw jim (the UNO Q) onto it and set it on the deck posts, USB-C toward the open edge."
        ]
      },
      {
        "id": "m2",
        "type": "power_jim",
        "label": "jim's power",
        "component": "usb_wall_5v3a",
        "qty": 1,
        "owned": false,
        "params": {},
        "port": "deck.side",
        "parent": "m3",
        "pins": {},
        "rail": "usb_c",
        "i_typ": 0.0,
        "i_peak": 0.0,
        "mass_g": 0.0,
        "parts": [],
        "driver": null,
        "measure": [
          "usb_wall_5v3a"
        ],
        "why": "jim needs it",
        "steps": [
          "jim_power"
        ],
        "step_text": [
          "Give jim power: USB-C wall supply (5 V 3 A) into its USB-C port."
        ]
      },
      {
        "id": "m3",
        "type": "chassis_base",
        "label": "base plate (up to 16 x 12)",
        "component": null,
        "qty": 1,
        "owned": true,
        "params": {},
        "port": null,
        "parent": null,
        "pins": {},
        "rail": null,
        "i_typ": 0.0,
        "i_peak": 0.0,
        "mass_g": 0,
        "parts": [
          "base_plate"
        ],
        "driver": null,
        "measure": [],
        "why": "",
        "steps": [
          "plate"
        ],
        "step_text": [
          "Print the 14 x 8 non-car base plate."
        ]
      },
      {
        "id": "m4",
        "type": "sense_soil",
        "label": "soil moisture sensor",
        "component": "soil_capacitive_v12",
        "qty": 1,
        "owned": false,
        "params": {},
        "port": "off_robot",
        "parent": null,
        "pins": {
          "AOUT": "A0"
        },
        "rail": "logic3",
        "i_typ": 0.005,
        "i_peak": 0.005,
        "mass_g": 5.0,
        "parts": [],
        "driver": "soil",
        "measure": [
          "soil_capacitive_v12"
        ],
        "why": "checks the soil",
        "steps": [
          "soil_sensor",
          "wire_sensor"
        ],
        "step_text": [
          "Push the soil sensor into the pot up to its line.",
          "Wire the capacitive soil moisture sensor v1.2: signal to A0, power and GND as in the table."
        ]
      },
      {
        "id": "m5",
        "type": "pump",
        "label": "water pump",
        "components": [
          {
            "slot": "pump",
            "component": "pump_5v_mini",
            "qty": 1,
            "owned": false
          },
          {
            "slot": "switch",
            "component": "mosfet_logic_module",
            "qty": 1,
            "owned": false
          }
        ],
        "qty": 1,
        "owned": false,
        "params": {
          "max_on_s": 3,
          "min_gap_s": 60
        },
        "port": "off_robot",
        "parent": null,
        "pins": {
          "SIG": "D7"
        },
        "rail": "pump5",
        "i_typ": 0.18,
        "i_peak": 0.3,
        "mass_g": 35.0,
        "parts": [
          "pump_bracket",
          "tube_clip",
          "tube_clip"
        ],
        "driver": "pump",
        "measure": [
          "pump_5v_mini",
          "mosfet_logic_module"
        ],
        "why": "waters plants",
        "steps": [
          "pump",
          "pump_switch"
        ],
        "step_text": [
          "Put the pump in a cup of water below the plant and run the tube into the pot.",
          "Wire the pump through the MOSFET module: its signal to D7, the pump to its output, the 5 V supply to its input."
        ]
      },
      {
        "id": "m6",
        "type": "servo_power",
        "label": "servo and pump power",
        "component": "bench_psu_5v",
        "qty": 1,
        "owned": false,
        "params": {},
        "port": "off_robot",
        "parent": null,
        "pins": {},
        "rail": "pump5",
        "i_typ": 0.0,
        "i_peak": 0.0,
        "mass_g": 0.0,
        "parts": [],
        "driver": null,
        "measure": [
          "bench_psu_5v"
        ],
        "why": "it sits beside the robot: beside the robot, not on it",
        "steps": [
          "servo_power"
        ],
        "step_text": [
          "Connect the 5-6 V 3 A bench or wall supply to the servo board or servos; join its minus to jim's GND."
        ]
      }
    ],
    "pins": {
      "A0": "m4.AOUT",
      "D7": "m5.SIG"
    },
    "power": {
      "rails": [
        {
          "id": "usb_c",
          "source": "USB-C wall supply (5 V 3 A)",
          "v": 5.0,
          "i_max": 3.0,
          "i_peak": 1.005,
          "loads": [
            "m1",
            "m4"
          ]
        },
        {
          "id": "logic3",
          "source": "jim's 3.3V pin",
          "v": 3.3,
          "i_max": 0.15,
          "i_peak": 0.005,
          "loads": [
            "m4"
          ]
        },
        {
          "id": "pump5",
          "source": "5-6 V 3 A bench or wall supply",
          "v": 5.0,
          "i_max": 3.0,
          "i_peak": 0.3,
          "loads": [
            "m5"
          ]
        }
      ],
      "runtime_min": null,
      "notes": []
    },
    "checks": [
      {
        "id": "forbidden",
        "ok": true,
        "value": null,
        "limit": null,
        "unit": null,
        "why": "no refusal rule matches",
        "level": "ok"
      },
      {
        "id": "jim_present",
        "ok": true,
        "value": 1.0,
        "limit": 1.0,
        "unit": "modules",
        "why": "jim (the UNO Q) is the one main computer",
        "level": "ok",
        "code": "physics",
        "numbers": {
          "core_unoq": 1
        }
      },
      {
        "id": "jim_power",
        "ok": true,
        "value": null,
        "limit": null,
        "unit": null,
        "why": "jim runs from its USB-C input",
        "level": "ok",
        "module": "m2",
        "numbers": {
          "source": "usb_wall_5v3a"
        }
      },
      {
        "id": "no_power_on_5vsys",
        "ok": true,
        "value": 0.0,
        "limit": 0.0,
        "unit": "loads",
        "why": "datasheet p.10: 5V_SYS is jim's USB net and feeds the whole board. Only template plans (never composed ones) keep one micro servo there, counted against USB-C",
        "level": "ok"
      },
      {
        "id": "rail_current_usb_c",
        "ok": true,
        "value": 1.005,
        "limit": 3.0,
        "unit": "A",
        "why": "jim's own 1.0 A plus its 5V and 3.3V loads",
        "level": "ok",
        "module": "m1",
        "code": "power",
        "numbers": {
          "i_peak": 1.005,
          "i_max": 3.0,
          "loads": [
            "m1",
            "m4"
          ],
          "board": 1.0
        }
      },
      {
        "id": "rail_current_logic3",
        "ok": true,
        "value": 0.005,
        "limit": 0.15,
        "unit": "A",
        "why": "sum of the peak currents on logic3",
        "level": "ok",
        "module": "m4",
        "code": "power",
        "numbers": {
          "i_peak": 0.005,
          "i_max": 0.15,
          "loads": [
            "m4"
          ]
        }
      },
      {
        "id": "rail_current_pump5",
        "ok": true,
        "value": 0.3,
        "limit": 3.0,
        "unit": "A",
        "why": "running 0.18 A + the largest stall step 0.12 A on 5-6 V 3 A bench or wall supply",
        "level": "ok",
        "module": "m5",
        "code": "power",
        "numbers": {
          "i_peak": 0.3,
          "i_max": 3.0,
          "loads": [
            "m5"
          ],
          "running": 0.18,
          "largest_step": 0.12,
          "supply": "bench_psu_5v"
        }
      },
      {
        "id": "servo_count",
        "ok": true,
        "value": 0.0,
        "limit": 2.0,
        "unit": "servos",
        "why": "more than 2 servos need a PCA9685 (jim's sketch pulses at most 2 in software)",
        "level": "ok",
        "code": "too_many_signals",
        "numbers": {
          "soft_servos": 0
        }
      },
      {
        "id": "pins_enough",
        "ok": true,
        "value": 2.0,
        "limit": null,
        "unit": "pins",
        "why": "every signal has a pin",
        "level": "ok",
        "numbers": {
          "pins": 2,
          "pca_channels": 0
        }
      },
      {
        "id": "i2c_addresses",
        "ok": true,
        "value": null,
        "limit": null,
        "unit": null,
        "why": "no two I2C devices share an address on a bus",
        "level": "ok",
        "numbers": {
          "buses": {}
        }
      },
      {
        "id": "logic_levels",
        "ok": true,
        "value": 0.0,
        "limit": 0.0,
        "unit": "signals",
        "why": "every signal is on a pin that takes its voltage",
        "level": "ok",
        "code": "too_many_signals",
        "numbers": {
          "bad": [],
          "dividers": []
        }
      },
      {
        "id": "runtime",
        "ok": true,
        "value": null,
        "limit": 10.0,
        "unit": "min",
        "why": "everything runs from a wall supply",
        "level": "ok"
      },
      {
        "id": "size",
        "ok": true,
        "value": 0.0,
        "limit": [
          14,
          8
        ],
        "unit": null,
        "why": "the parts fill 0 of 3462 mm2 the 14 x 8 plate has free",
        "level": "ok",
        "code": "too_big",
        "numbers": {
          "plate": [
            14,
            8
          ],
          "decks": 1,
          "key": "arch:plant_waterer",
          "placements": null,
          "ports": {
            "m1": "deck.top",
            "m2": "deck.side",
            "m4": "off_robot",
            "m5": "off_robot",
            "m6": "off_robot"
          },
          "fits": true,
          "need": 0,
          "why": "the parts fill 0 of 3462 mm2 the 14 x 8 plate has free",
          "table": null,
          "level0_mm2": 0,
          "usable_mm2": 3462,
          "support": [
            [
              0.0,
              0.0
            ],
            [
              112.0,
              0.0
            ],
            [
              112.0,
              64.0
            ],
            [
              0.0,
              64.0
            ]
          ],
          "com": [
            36.0,
            32.0,
            30.0
          ],
          "mass_g": 30.0,
          "arms": {}
        }
      }
    ],
    "repairs": [],
    "layout": {
      "plate": [
        14,
        8
      ],
      "decks": 1,
      "key": "arch:plant_waterer",
      "placements": null,
      "ports": {
        "m1": "deck.top",
        "m2": "deck.side",
        "m4": "off_robot",
        "m5": "off_robot",
        "m6": "off_robot"
      },
      "fits": true,
      "need": 0,
      "why": "the parts fill 0 of 3462 mm2 the 14 x 8 plate has free",
      "table": null,
      "level0_mm2": 0,
      "usable_mm2": 3462,
      "support": [
        [
          0.0,
          0.0
        ],
        [
          112.0,
          0.0
        ],
        [
          112.0,
          64.0
        ],
        [
          0.0,
          64.0
        ]
      ],
      "com": [
        36.0,
        32.0,
        30.0
      ],
      "mass_g": 30.0,
      "arms": {}
    },
    "runtime": {
      "bridge": true,
      "behaviors": [
        "water_check"
      ],
      "say": [
        "water the plant",
        "check the soil"
      ]
    },
    "wires": [
      {
        "module": "m2",
        "rail": "usb_c"
      },
      {
        "module": "m4",
        "pin": "A0"
      },
      {
        "module": "m4",
        "rail": "logic3"
      },
      {
        "module": "m4",
        "kind": "gnd"
      },
      {
        "module": "m5",
        "pin": "D7"
      },
      {
        "module": "m5",
        "rail": "pump5"
      },
      {
        "module": "m6",
        "rail": "pump5"
      },
      {
        "module": "m6",
        "kind": "gnd"
      }
    ],
    "refusal": null
  },
  "refuse": {
    "goal": "a drone that flies",
    "summary": "I can't build that: flying needs brushless motors, a flight controller and far more power than jim's parts give. The closest I can build is a pan-tilt turret that looks up at the sky; want that?",
    "have": [],
    "need": [],
    "wiring": [],
    "code": {
      "filename": "",
      "language": "python",
      "text": ""
    },
    "stl": [],
    "steps": [],
    "board": "unoq",
    "measure": [],
    "unused": [],
    "unknown": [],
    "schema": 2,
    "route": "refuse",
    "design": null,
    "modules": [],
    "pins": {},
    "power": null,
    "checks": [],
    "repairs": [],
    "layout": null,
    "runtime": null,
    "wires": [],
    "refusal": {
      "code": "flight",
      "reason": "flying needs brushless motors, a flight controller and far more power than jim's parts give",
      "closest": "a pan-tilt turret that looks up at the sky",
      "numbers": {},
      "suggest": [],
      "rule": "refusals.flight"
    }
  }
};

export const DEMO_KINDS = ["car", "arm", "line", "turret", "arm2", "water", "refuse"];
// location.search -> one of DEMO_KINDS | null
export function demoKind(search) {
  const v = new URLSearchParams(search || "").get("demo");
  if (v == null) return null;
  const k = v.trim().toLowerCase();
  if (k === "arm" || k === "servo") return "arm";
  if (k === "car" || k === "1" || k === "true" || k === "") return "car";
  if (DEMO_KINDS.includes(k)) return k;
  return null;
}

// a fresh copy (the page may annotate the plan it shows)
export function demoPlan(kind) {
  return Object.hasOwn(DEMO_PLANS, kind) ? JSON.parse(JSON.stringify(DEMO_PLANS[kind])) : null;
}

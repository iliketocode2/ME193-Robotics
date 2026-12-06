"""The parts jim knows by name, before it has seen any of your photos.

Each entry: (label, [phrases]). The label is what jim says ("a servo
motor"). The phrases are what CLIP compares the camera frame against; its
text embeddings are averaged over the phrases and the prompt templates, which
usually works better than a single phrase.

Adding a part jim can recognise with no training = adding a line here.
(Parts you teach it with "remember this as ..." are stored separately, as
image embeddings of your own photos.)
"""

PARTS = [
    ("servo motor", ["a hobby servo motor", "a micro servo SG90", "an RC servo with a horn"]),
    ("DC motor", ["a small DC motor", "a yellow TT gear motor", "a brushed DC hobby motor"]),
    ("stepper motor", ["a stepper motor", "a NEMA 17 stepper motor"]),
    ("USB-C cable", ["a USB-C cable", "a USB type-C connector on a cable"]),
    ("USB cable", ["a USB cable", "a micro USB cable"]),
    ("ESP32 board", ["an ESP32 development board", "an ESP32 microcontroller board"]),
    ("Arduino board", ["an Arduino Uno board", "an Arduino microcontroller board"]),
    ("Raspberry Pi", ["a Raspberry Pi single board computer"]),
    ("breadboard", ["a solderless breadboard", "a white prototyping breadboard"]),
    ("jumper wires", ["jumper wires", "colorful dupont jumper wires"]),
    ("LED", ["a light emitting diode", "an LED with two legs"]),
    ("resistor", ["a resistor with colored bands", "through-hole resistors"]),
    ("potentiometer", ["a potentiometer with a knob", "a rotary potentiometer"]),
    ("push button", ["a tactile push button switch", "a small push button"]),
    ("ultrasonic sensor", ["an HC-SR04 ultrasonic distance sensor", "an ultrasonic sensor with two round transducers"]),
    ("IMU board", ["an MPU-6050 accelerometer gyroscope breakout board", "a small IMU sensor breakout board"]),
    ("motor driver", ["a motor driver board", "an L298N motor driver module"]),
    ("LiPo battery", ["a lithium polymer battery pack", "a LiPo battery with a connector"]),
    ("battery holder", ["a AA battery holder", "a battery pack with AA batteries"]),
    ("webcam", ["a USB webcam", "a small computer camera"]),
    ("LEGO motor", ["a LEGO Technic motor", "a LEGO Powered Up motor", "a LEGO Education SPIKE motor"]),
    ("LEGO sensor", ["a LEGO color sensor", "a LEGO Technic sensor", "a LEGO Education SPIKE sensor"]),
    ("LEGO hub", ["a LEGO Technic hub", "a LEGO Education SPIKE hub", "a LEGO Mindstorms brick"]),
    ("LEGO brick", ["a LEGO brick", "a plastic LEGO building block"]),
    ("LEGO Technic piece", ["a LEGO Technic beam", "a LEGO Technic gear", "LEGO Technic axles and pins"]),
    ("LEGO wheel", ["a LEGO wheel with a tire", "a LEGO Technic wheel"]),
]

TEMPLATES = ["a photo of {}.", "a close-up photo of {} on a table.", "{}, electronics part."]

LABELS = [label for label, _ in PARTS]

# Things that are NOT a part. The phone's model compares the frame against these
# too: if one of them wins, jim says "I don't see a part" instead of guessing.
# One phrase each, one template (make_phone_labels.mjs).
REJECT = ["an empty table", "a wall", "a person's face", "an empty hand", "a phone", "a laptop",
          "a keyboard", "a coffee mug", "a water bottle", "a pen", "a book"]

REJECT_TEMPLATE = "a photo of {}."

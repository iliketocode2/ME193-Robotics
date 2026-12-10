"""Optional standalone .ino for a composed robot (plan G3.5), behind plan_v2.standalone_ino(plan).

jim normally runs a composed robot through its own sketch (robot_runtime.py), so it keeps talking,
its LED matrix and /stop. This export is for someone who wants the robot to run without jim's
software: a plain Arduino sketch built from the same pin map. Its first line says what uploading it
costs. It is generated text that no agent could compile: check it in App Lab before relying on it.

The snippets are kept here as strings (not a sketch_parts/ folder) so the export can't lose a file
in a deploy. Pins come from module_drivers (the same resolution the runtime uses).

Standard library only, Python 3.9 syntax.
"""

import bridge_contract as bc
import module_drivers as md

WARNING = ("// WARNING: Uploading this replaces jim's own sketch: jim stops talking and its LED matrix goes "
           "dark until you re-upload jim's sketch.")
RUN_MS = 60000          # the standalone robot stops by itself after a minute (no /stop without jim)


class _NoBus(object):
    """Drivers are built only to read their pins; nothing is ever sent."""

    def __call__(self, *a):
        raise RuntimeError("the export never talks to the board")


def _c(code):
    """Pin code -> C expression: 9 -> "9", 14 -> "A0"."""
    return bc.pin_name(code) if code >= bc.ANALOG_FIRST_CODE else str(code)


def _servo_lines(name, out, consts, servos, pca):
    """A ServoOut -> a const (direct pin) or a PCA channel; returns the C call that moves it."""
    if out.pca is not None:
        consts.append("const int %s_CH = %d;   // pca9685:%d" % (name, out.pca, out.pca))
        pca.append(name)
        return "pcaAngle(%s_CH, %%s)" % name
    consts.append("const int %s_PIN = %s;   // %s" % (name, _c(out.pin), bc.pin_name(out.pin)))
    servos.append(name)
    return "%s.write(%%s)" % name


def standalone_ino(plan):
    """Plan v2 -> sketch text, or "" when there's nothing it can run (a refusal, a template plan)."""
    if not isinstance(plan, dict) or plan.get("refusal") or not (plan.get("runtime") or {}).get("bridge"):
        return ""
    drivers, skipped = md.build(plan, _NoBus(), lambda: 0.0)
    find = lambda cls: next((d for d in drivers.values() if isinstance(d, cls)), None)   # noqa: E731
    drive, line, eye = find(md.DiffDrive), find(md.LineArray), find(md.Ultrasonic)
    pt, arm, grip = find(md.PanTilt), find(md.Arm), find(md.Gripper)
    soil, pump, board = find(md.SoilSensor), find(md.Pump), find(md.PcaBoard)
    consts, servos, pca, setup, helpers = [], [], [], [], []

    if drive:
        for i, (a, b, en) in enumerate(drive.channels):
            side = "L" if i == 0 else "R"
            consts.append("const int %s_A = %s;   // %s" % (side, _c(a), bc.pin_name(a)))
            consts.append("const int %s_B = %s;   // %s" % (side, _c(b), bc.pin_name(b)))
            if en != -1:
                consts.append("const int %s_EN = %s;   // %s" % (side, _c(en), bc.pin_name(en)))
            setup.append("    pinMode(%s_A, OUTPUT); pinMode(%s_B, OUTPUT);%s" % (
                side, side, (" pinMode(%s_EN, OUTPUT);" % side) if en != -1 else ""))
        consts.append("const int MAX_DUTY = %d;   // %% PWM cap" % drive.max_duty)
        if drive.style == 0:
            body = ("    int d = constrain(abs(speed), 0, MAX_DUTY) * 255 / 100;\n"
                    "    analogWrite(speed >= 0 ? b : a, 0);\n"
                    "    analogWrite(speed >= 0 ? a : b, d);")
            sig = "void motorOut(int a, int b, int speed)"
            call_l, call_r = "motorOut(L_A, L_B, left)", "motorOut(R_A, R_B, right)"
        else:
            body = ("    digitalWrite(a, speed >= 0 ? HIGH : LOW);\n"
                    "    digitalWrite(b, speed >= 0 ? LOW : HIGH);\n"
                    "    analogWrite(en, constrain(abs(speed), 0, MAX_DUTY) * 255 / 100);")
            sig = "void motorOut(int a, int b, int en, int speed)"
            call_l, call_r = "motorOut(L_A, L_B, L_EN, left)", "motorOut(R_A, R_B, R_EN, right)"
        helpers.append("%s {\n%s\n}\n\nvoid drive(int left, int right) {\n    %s;\n    %s;\n}" % (
            sig, body, call_l, call_r))
    if line:
        consts.append("const int LINE_N = %d;" % len(line.pins))
        consts.append("const int LINE_PINS[LINE_N] = {%s};   // %s" % (
            ", ".join(_c(p) for p in line.pins), ", ".join(bc.pin_name(p) for p in line.pins)))
        helpers.append(
            "// -1 (line under the left sensor) .. 1 (right); 9 = no line. Dark reads high [Verify].\n"
            "float linePos() {\n    float sum = 0, total = 0;\n"
            "    for (int i = 0; i < LINE_N; i++) {\n        float v = analogRead(LINE_PINS[i]) / 1023.0;\n"
            "        if (v < %.2f) v = 0;\n        sum += v * (-1.0 + 2.0 * i / (LINE_N - 1));\n        total += v;\n    }\n"
            "    return total > 0 ? sum / total : 9;\n}" % line.threshold)
    if eye:
        consts.append("const int TRIG = %s;   // %s" % (_c(eye.trig), bc.pin_name(eye.trig)))
        consts.append("const int ECHO = %s;   // %s" % (_c(eye.echo), bc.pin_name(eye.echo)))
        setup.append("    pinMode(TRIG, OUTPUT); pinMode(ECHO, INPUT);")
        helpers.append("long distanceMm() {   // -1 = no echo within 25 ms\n"
                       "    digitalWrite(TRIG, LOW); delayMicroseconds(2);\n"
                       "    digitalWrite(TRIG, HIGH); delayMicroseconds(10); digitalWrite(TRIG, LOW);\n"
                       "    unsigned long us = pulseIn(ECHO, HIGH, 25000);\n"
                       "    return us ? (long)(us * 343UL / 2000UL) : -1;\n}")
    move = {}
    if pt:
        move["PAN"] = _servo_lines("PAN", pt.pan, consts, servos, pca)
        move["TILT"] = _servo_lines("TILT", pt.tilt, consts, servos, pca)
    if arm:
        for i, j in enumerate(arm.joints):
            move["J%d" % (i + 1)] = _servo_lines("J%d" % (i + 1), j, consts, servos, pca)
    if grip:
        move["GRIP"] = _servo_lines("GRIP", grip.servo, consts, servos, pca)
    if soil:
        consts.append("const int SOIL = %s;   // %s" % (_c(soil.pin), bc.pin_name(soil.pin)))
    if pump:
        consts.append("const int PUMP = %s;   // %s" % (_c(pump.pin), bc.pin_name(pump.pin)))
        consts.append("const unsigned long PUMP_ON_MS = %d;" % int(pump.max_on_s * 1000))
        setup.append("    pinMode(PUMP, OUTPUT); digitalWrite(PUMP, LOW);")
    if pca:
        addr = board.addr if board else md.PCA_DEFAULT_ADDR
        consts.append("const uint8_t PCA_ADDR = 0x%02X;" % addr)
        helpers.append(
            "void pcaWrite(uint8_t reg, uint8_t v) {\n    Wire.beginTransmission(PCA_ADDR);\n"
            "    Wire.write(reg); Wire.write(v);\n    Wire.endTransmission();\n}\n\n"
            "void pcaAngle(int ch, int angle) {\n"
            "    unsigned long us = %d + (unsigned long)(%d - %d) * constrain(angle, 0, 180) / 180;\n"
            "    unsigned long t = (us * 4096UL + %d) / %dUL;\n"
            "    pcaWrite(%d + 4 * ch, 0); pcaWrite(%d + 4 * ch, 0);\n"
            "    pcaWrite(%d + 4 * ch, t & 0xFF); pcaWrite(%d + 4 * ch, (t >> 8) & 0x0F);\n}" % (
                bc.SERVO_MIN_US, bc.SERVO_MAX_US, bc.SERVO_MIN_US, bc.PCA_PERIOD_US // 2, bc.PCA_PERIOD_US,
                bc.PCA_LED0, bc.PCA_LED0 + 1, bc.PCA_LED0 + 2, bc.PCA_LED0 + 3))
        setup.append("    Wire.begin();\n    pcaWrite(0x00, 0x30); pcaWrite(0xFE, %d); pcaWrite(0x00, 0x20);\n"
                     "    delay(1); pcaWrite(0x00, 0xA0);" % bc.PCA_PRESCALE_50HZ)
    for name in servos:
        setup.append("    %s.attach(%s_PIN);" % (name, name))

    behavior = next((b for b in ((plan.get("runtime") or {}).get("behaviors") or [])), None)
    loop = _loop(behavior, drive, line, eye, pt, arm, grip, soil, pump, move)
    goal = str(plan.get("goal") or "a robot").replace("\n", " ")
    arch = str((plan.get("design") or {}).get("archetype") or "custom")
    lines = [WARNING,
             "// Standalone sketch for %s (%s), generated from the plan's pin map." % (goal, arch),
             "// Nobody has compiled it: check it in App Lab. It stops by itself after %d s; to stop it" % (RUN_MS // 1000),
             "// sooner, unplug the motor or pump supply. Re-upload jim's sketch to get jim back."]
    if skipped:
        lines.append("// Not driven here: " + ", ".join("%s (%s)" % s for s in skipped))
    lines.append("")
    if pca:
        lines.append("#include <Wire.h>")
    if servos:
        lines.append("#include <Servo.h>")
    lines.append("")
    lines += consts
    lines.append("const unsigned long RUN_MS = %dUL;" % RUN_MS)
    for name in servos:
        lines.append("Servo %s;" % name)
    lines.append("")
    for h in helpers:
        lines += [h, ""]
    lines += ["void stopAll() {"]
    if drive:
        lines.append("    drive(0, 0);")
    if pump:
        lines.append("    digitalWrite(PUMP, LOW);")
    lines += ["}", "", "void setup() {"] + setup + ["}", "", "void loop() {",
              "    if (millis() > RUN_MS) {", "        stopAll();", "        return;", "    }"]
    lines += loop + ["}", ""]
    return "\n".join(lines)


def _loop(behavior, drive, line, eye, pt, arm, grip, soil, pump, move):
    b = behavior
    if b == "follow_line" and drive and line:
        return ["    float p = linePos();",
                "    if (p > 8) drive(%d, -%d);   // no line: spin to find it" % (35, 35),
                "    else drive(40 + 35 * p, 40 - 35 * p);",
                "    delay(20);"]
    if b == "avoid" and drive and eye:
        return ["    long d = distanceMm();",
                "    if (d > 0 && d < 200) {",
                "        drive(-45, -45); delay(400);",
                "        drive(45, -45); delay(600);",
                "    } else {",
                "        drive(45, 45);",
                "    }",
                "    delay(60);"]
    if b == "sweep" and pt:
        return ["    static int a = 20, step = 3;",
                "    a += step;",
                "    if (a >= 160 || a <= 20) step = -step;",
                "    " + move["PAN"] % "a" + ";",
                "    " + move["TILT"] % "90" + ";",
                "    delay(50);"]
    if b == "water_check" and soil and pump:
        return ["    static unsigned long lastRun = 0;",
                "    int raw = analogRead(SOIL);   // lower = wetter [Verify]",
                "    if (raw > %d && (lastRun == 0 || millis() - lastRun > %dUL)) {" % (
                    int(0.65 * bc.ADC_MAX), int(pump.min_gap_s * 1000)),
                "        digitalWrite(PUMP, HIGH); delay(PUMP_ON_MS); digitalWrite(PUMP, LOW);",
                "        lastRun = millis();",
                "    }",
                "    delay(1000);"]
    if b in ("pose", "pick_place") and arm:
        js = ["J%d" % (i + 1) for i in range(len(arm.joints))]
        out = ["    static bool done = false;", "    if (done) return;"]
        for pose, g in (("home", None), ("reach", "open"), (None, "close"), ("lift", None), ("drop", None),
                        (None, "open"), ("home", None)):
            if g and grip:
                out.append("    " + move["GRIP"] % (grip.open_deg if g == "open" else grip.closed_deg) + ";")
            if pose:
                for jn, a in zip(js, arm.pose_angles(pose)):
                    out.append("    " + move[jn] % a + ";")
            out.append("    delay(800);")
        return out + ["    done = true;"]
    return ["    stopAll();   // nothing to run for this design", "    delay(1000);"]

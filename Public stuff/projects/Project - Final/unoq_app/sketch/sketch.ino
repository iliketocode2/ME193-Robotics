// jim -- MCU side.
//
// 1. LED matrix: python/main.py sends whole 8x13 frames with
//    Bridge.call("draw", bytes); loop() keeps redrawing the latest one.
// 2. IMU: samples an MPU-6050 at 100 Hz and sends ten samples at a time with
//    Bridge.notify("imu_batch", "ax,ay,az,gx,gy,gz,t;..."), raw counts
//    (accel +-16 g, gyro +-2000 deg/s, temperature register). Python
//    (imu.py) does the unit conversion and yaw integration.
//    Wiring: Qwiic connector (Wire1) or the SDA/SCL header pins (Wire); the
//    sketch looks for the IMU at 0x68 / 0x69 on both and keeps looking once a
//    second if it's missing, sending Bridge.notify("imu_status", ...).
//    No IMU is fine: everything else works and yaw reads "unknown".
// 3. Servo: python/hardware.py calls Bridge.call("servo", pin, angle) with
//    pin 2..13 and angle 0..180; angle -1 stops the pulses (servo goes limp).
//    Returns the angle set, -1 when released, -2 for a pin it won't use.
//    The pulses are made in loop() (see serviceServo) rather than with the
//    Servo library: Servo 1.3.0 does support this core (it uses the
//    counter_servo timer in the UNO Q devicetree), but its timer interrupt
//    fires every 4 us for as long as any Servo object exists, which would
//    compete with the IMU sampling and Bridge traffic. A 0.5-2.4 ms
//    busy-wait every 20 ms is cheaper and needs no extra library.
//    Up to 2 servos at once (2 software channels, plan G-D4); a third pin
//    returns -3. More servos go on a PCA9685 board (pca_init / pca_us).
// 4. Robot I/O (plan G3): small generic functions python/robot_runtime.py uses
//    to run a composed robot: io_mode, dout, din, ain, motor_cfg, motor, ping,
//    pca_init, pca_us, heartbeat, stop_all, api_version. The table of names,
//    arguments and return codes is python/bridge_contract.py, and
//    tests/test_sketch_contract.py checks this file against it. Safety:
//    - pins are codes 2..13 (D2..D13) and 14..19 (A0..A5); D0/D1 (serial) and
//      SDA/SCL (the IMU's bus) are never accepted, and a pin one function owns
//      (a servo, a motor, a pump) is refused by the others;
//    - motor() stops by itself after ttl_ms (at most 1000 ms) unless refreshed;
//    - a pin set up with io_mode(pin, 3) (a pump) goes low after 10 s on;
//    - dead-man: once a motor, a pump pin or heartbeat() has run, the sketch
//      calls stop_all() itself if Python is silent for 1000 ms;
//    - stop_all() stops motors and pumps; servos keep their angle (G-D9).
//    ping() waits for the echo for up to 25 ms, so a call can cost 2-3 IMU
//    samples (the IMU batch protocol tolerates that).
//    The TTL and dead-man checks run in loop() (serviceDeadman). If loop()
//    itself stalls (a Bridge.notify that blocks, an I2C read that hangs) they
//    stall too. A Zephyr k_timer or the hardware watchdog could cover that,
//    but neither was added without a compiler to try them on; the board
//    session measures it instead [Verify].
//
// IMU code adapted from Project 11 (Campus Navigator).

#include <Arduino_RouterBridge.h>
#include <Arduino_LED_Matrix.h>
#include <Wire.h>
#include <vector>

// --- LED matrix -------------------------------------------------------------
Arduino_LED_Matrix matrix;
const uint8_t FRAME_SIZE = 8 * 13;
uint8_t frame[FRAME_SIZE] = {0};

void draw(std::vector<uint8_t> newFrame) {
    size_t len = min(newFrame.size(), (size_t)FRAME_SIZE);
    memcpy(frame, newFrame.data(), len);
}

// --- MPU-6050 -----------------------------------------------------------------
const uint8_t MPU_ADDRS[] = {0x68, 0x69};
const unsigned long SAMPLE_US = 10000;      // 100 Hz
const int BATCH_SIZE = 10;
const int MAX_READ_FAILS = 5;

const uint8_t REG_SMPLRT_DIV = 0x19;
const uint8_t REG_CONFIG = 0x1A;
const uint8_t REG_GYRO_CONFIG = 0x1B;
const uint8_t REG_ACCEL_CONFIG = 0x1C;
const uint8_t REG_ACCEL_XOUT_H = 0x3B;
const uint8_t REG_PWR_MGMT_1 = 0x6B;

TwoWire *bus = nullptr;
uint8_t addr = 0;
int readFails = 0;
String batch;
int batchCount = 0;
unsigned long nextSampleUs = 0;
unsigned long lastSearchMs = 0;
unsigned long lastMissingMs = 0;

bool writeReg(uint8_t reg, uint8_t value) {
    bus->beginTransmission(addr);
    bus->write(reg);
    bus->write(value);
    return bus->endTransmission() == 0;
}

bool setupImu() {
    return writeReg(REG_PWR_MGMT_1, 0x01)       // wake up, clock = gyro X PLL
        && writeReg(REG_SMPLRT_DIV, 9)          // 1 kHz / (1 + 9) = 100 Hz
        && writeReg(REG_CONFIG, 0x03)           // 44 Hz low-pass filter
        && writeReg(REG_GYRO_CONFIG, 0x18)      // +-2000 deg/s
        && writeReg(REG_ACCEL_CONFIG, 0x18);    // +-16 g
}

bool findImu() {
    TwoWire *buses[] = {&Wire1, &Wire};         // Qwiic first, then header pins
    for (TwoWire *b : buses) {
        b->begin();
        b->setClock(400000);
        for (uint8_t a : MPU_ADDRS) {
            b->beginTransmission(a);
            if (b->endTransmission() == 0) {
                bus = b;
                addr = a;
                delay(100);
                if (setupImu()) {
                    readFails = 0;
                    return true;
                }
            }
        }
    }
    bus = nullptr;
    return false;
}

bool readImu(int16_t out[7]) {
    bus->beginTransmission(addr);
    bus->write(REG_ACCEL_XOUT_H);
    if (bus->endTransmission(false) != 0) return false;
    if (bus->requestFrom(addr, (uint8_t)14) != 14) return false;
    uint8_t raw[14];
    for (int i = 0; i < 14; i++) raw[i] = bus->read();
    // registers: accel xyz (0-5), temperature (6-7), gyro xyz (8-13), big-endian
    const int offsets[7] = {0, 2, 4, 8, 10, 12, 6};
    for (int i = 0; i < 7; i++) out[i] = (int16_t)((raw[offsets[i]] << 8) | raw[offsets[i] + 1]);
    return true;
}

void serviceImu() {
    if (bus == nullptr) {
        if (millis() - lastSearchMs >= 1000) {
            lastSearchMs = millis();
            if (findImu()) {
                Bridge.notify("imu_status", String("found MPU-6050"));
                lastMissingMs = 0;
                nextSampleUs = micros();
            } else if (millis() - lastMissingMs >= 10000) {
                // Repeated every 10 s: Python may not have been listening yet
                // the first time (the sketch starts before the app does).
                Bridge.notify("imu_status", String("no MPU-6050 on Qwiic or SDA/SCL"));
                lastMissingMs = millis();
            }
        }
        return;
    }
    if ((long)(micros() - nextSampleUs) < 0) return;
    nextSampleUs += SAMPLE_US;

    int16_t v[7];
    if (!readImu(v)) {
        if (++readFails >= MAX_READ_FAILS) {
            bus = nullptr;
            batch = "";
            batchCount = 0;
            Bridge.notify("imu_status", String("lost the MPU-6050"));
        }
        return;
    }
    readFails = 0;
    for (int i = 0; i < 7; i++) {
        batch += v[i];
        batch += (i < 6) ? ',' : ';';
    }
    if (++batchCount >= BATCH_SIZE) {
        Bridge.notify("imu_batch", batch);
        batch = "";
        batchCount = 0;
    }
}

// --- robot I/O: generic, safe Bridge functions (plan G3) ---------------------
// Pin codes: 2..13 = D2..D13, 14..19 = A0..A5. Return codes (python/bridge_contract.py):
const int ERR_PIN = -2;                     // pin not allowed for this function
const int ERR_BUSY = -3;                    // another function owns the pin (or no free channel)
const int ERR_ARG = -4;                     // argument out of range
const int ERR_SETUP = -5;                   // not set up yet (io_mode / motor_cfg / pca_init first)
const int API_VERSION = 1;

const int PIN_MIN_CODE = 2;                 // D0/D1 are serial: never
const int PIN_MAX_CODE = 19;                // A5; SDA/SCL (D20/D21) carry the IMU: never
const int PIN_CODES = 20;
const int ANALOG_FIRST_CODE = 14;
const int ANALOG_PINS[6] = {A0, A1, A2, A3, A4, A5};
const int PWM_CODES[6] = {3, 5, 6, 9, 10, 11};
const unsigned long DEADMAN_MS = 1000;      // Python silent this long -> stop_all()
const unsigned long MOTOR_TTL_MAX_MS = 1000;
const unsigned long KILL_MAX_MS = 10000;    // a pump pin never stays high longer
const unsigned long PING_TIMEOUT_US = 25000;

enum { ROLE_FREE, ROLE_IN, ROLE_OUT, ROLE_KILL, ROLE_SERVO, ROLE_MOTOR, ROLE_PING };
bool pinAllowed[PIN_CODES] = {false};       // filled in setup()
uint8_t pinRole[PIN_CODES] = {0};
bool killHigh[PIN_CODES] = {false};
unsigned long killOnMs[PIN_CODES] = {0};
bool deadmanArmed = false;
unsigned long lastBeatMs = 0;

uint8_t pcaAddr = 0;                        // PCA9685 on Wire; 0 = not set up

// A4/A5 [Verify: whether the header's A4/A5 are wired to SDA/SCL on the UNO Q] are refused
// while the IMU or a PCA9685 uses Wire, so a robot can never drive the I2C lines.
bool wireInUse() {
    return bus == &Wire || pcaAddr != 0;
}

// The Arduino pin for a code (no checks): only for pins a function already owns.
int pinRaw(int code) {
    return code >= ANALOG_FIRST_CODE ? ANALOG_PINS[code - ANALOG_FIRST_CODE] : code;
}

// The Arduino pin for a code a function wants to use, or -1 if it isn't allowed now.
int pinOf(int code) {
    if (code < PIN_MIN_CODE || code > PIN_MAX_CODE || !pinAllowed[code]) return -1;
    if ((code == ANALOG_FIRST_CODE + 4 || code == ANALOG_FIRST_CODE + 5) && wireInUse()) return -1;
    return pinRaw(code);
}

bool isPwm(int code) {
    for (int i = 0; i < 6; i++) {
        if (PWM_CODES[i] == code) return true;
    }
    return false;
}

void feedDeadman() {
    deadmanArmed = true;
    lastBeatMs = millis();
}

// mode 0 input, 1 output, 2 input pull-up, 3 output that stop_all() and the
// dead-man drive low (a pump through a MOSFET module).
int bridge_io_mode(int code, int mode) {
    int pin = pinOf(code);
    if (pin < 0) return ERR_PIN;
    if (pinRole[code] == ROLE_SERVO || pinRole[code] == ROLE_MOTOR) return ERR_BUSY;
    if (mode == 0 || mode == 2) {
        pinMode(pin, mode == 0 ? INPUT : INPUT_PULLUP);
        pinRole[code] = ROLE_IN;
    } else if (mode == 1 || mode == 3) {
        pinMode(pin, OUTPUT);
        digitalWrite(pin, LOW);
        pinRole[code] = (mode == 3) ? ROLE_KILL : ROLE_OUT;
    } else {
        return ERR_ARG;
    }
    killHigh[code] = false;
    return mode;
}

int bridge_dout(int code, int value) {
    int pin = pinOf(code);
    if (pin < 0) return ERR_PIN;
    if (pinRole[code] != ROLE_OUT && pinRole[code] != ROLE_KILL) return ERR_SETUP;
    bool high = value != 0;
    digitalWrite(pin, high ? HIGH : LOW);
    if (pinRole[code] == ROLE_KILL) {
        if (high && !killHigh[code]) killOnMs[code] = millis();
        killHigh[code] = high;
        if (high) feedDeadman();
    }
    return high ? 1 : 0;
}

int bridge_din(int code) {
    int pin = pinOf(code);
    if (pin < 0) return ERR_PIN;
    if (pinRole[code] != ROLE_IN) return ERR_SETUP;
    return digitalRead(pin) == HIGH ? 1 : 0;
}

int bridge_ain(int code) {
    int pin = pinOf(code);
    if (pin < 0 || code < ANALOG_FIRST_CODE) return ERR_PIN;
    if (pinRole[code] != ROLE_FREE && pinRole[code] != ROLE_IN) return ERR_BUSY;
    return analogRead(pin);
}

// --- DC motors through a driver board ---
// style 0: two inputs, both PWM (Maker Drive, DRV8833, MX1508): PWM on a = forward.
// style 1: EN/IN (L298N, TB6612, L293D): a/b set the direction, PWM on en.
const int MOTOR_CHANNELS = 2;
struct MotorCh {
    bool cfg;
    int style;
    int a;
    int b;
    int en;
    int maxDuty;
    int speed;
    unsigned long stopAtMs;
};
MotorCh motors[MOTOR_CHANNELS] = {};

bool motorOwns(int ch, int code) {
    const MotorCh &m = motors[ch];
    return m.cfg && (m.a == code || m.b == code || (m.style == 1 && m.en == code));
}

void motorStop(int ch) {
    MotorCh &m = motors[ch];
    if (!m.cfg) return;
    if (m.style == 0) {
        analogWrite(pinRaw(m.a), 0);
        analogWrite(pinRaw(m.b), 0);
    } else {
        analogWrite(pinRaw(m.en), 0);
        digitalWrite(pinRaw(m.a), LOW);
        digitalWrite(pinRaw(m.b), LOW);
    }
    m.speed = 0;
}

int bridge_motor_cfg(int ch, int style, int a, int b, int en, int maxDuty) {
    if (ch < 0 || ch >= MOTOR_CHANNELS || maxDuty < 1 || maxDuty > 100) return ERR_ARG;
    if (style != 0 && style != 1) return ERR_ARG;
    if (pinOf(a) < 0 || pinOf(b) < 0 || a == b) return ERR_PIN;
    if (style == 0 && (!isPwm(a) || !isPwm(b) || en != -1)) return ERR_PIN;
    if (style == 1 && (pinOf(en) < 0 || !isPwm(en) || en == a || en == b)) return ERR_PIN;
    int codes[3] = {a, b, style == 1 ? en : -1};
    for (int i = 0; i < 3; i++) {
        int c = codes[i];
        if (c < 0) continue;
        if (pinRole[c] == ROLE_SERVO || pinRole[c] == ROLE_KILL) return ERR_BUSY;
        if (pinRole[c] == ROLE_MOTOR && !motorOwns(ch, c)) return ERR_BUSY;
    }
    motorStop(ch);                          // let go of this channel's old pins
    MotorCh &m = motors[ch];
    if (m.cfg) {
        pinRole[m.a] = ROLE_FREE;
        pinRole[m.b] = ROLE_FREE;
        if (m.style == 1) pinRole[m.en] = ROLE_FREE;
    }
    for (int i = 0; i < 3; i++) {
        if (codes[i] < 0) continue;
        pinMode(pinRaw(codes[i]), OUTPUT);
        digitalWrite(pinRaw(codes[i]), LOW);
        pinRole[codes[i]] = ROLE_MOTOR;
    }
    m.cfg = true;
    m.style = style;
    m.a = a;
    m.b = b;
    m.en = en;
    m.maxDuty = maxDuty;
    m.stopAtMs = 0;
    motorStop(ch);
    return ch;
}

// speed -100..100 (capped at max_duty); stops by itself after ttl_ms unless called again.
int bridge_motor(int ch, int speed, int ttlMs) {
    if (ch < 0 || ch >= MOTOR_CHANNELS) return ERR_ARG;
    MotorCh &m = motors[ch];
    if (!m.cfg) return ERR_SETUP;
    if (pinOf(m.a) < 0 || pinOf(m.b) < 0 || (m.style == 1 && pinOf(m.en) < 0)) {
        motorStop(ch);                      // its pins were taken back (A4/A5 while Wire is in use)
        return ERR_PIN;
    }
    if (speed > m.maxDuty) speed = m.maxDuty;
    if (speed < -m.maxDuty) speed = -m.maxDuty;
    if (speed == 0 || ttlMs <= 0) {
        motorStop(ch);
        return 0;
    }
    if (ttlMs > (int)MOTOR_TTL_MAX_MS) ttlMs = MOTOR_TTL_MAX_MS;
    int duty = (speed < 0 ? -speed : speed) * 255 / 100;
    bool fwd = speed > 0;
    if (m.style == 0) {
        analogWrite(pinRaw(fwd ? m.b : m.a), 0);
        analogWrite(pinRaw(fwd ? m.a : m.b), duty);
    } else {
        digitalWrite(pinRaw(m.a), fwd ? HIGH : LOW);
        digitalWrite(pinRaw(m.b), fwd ? LOW : HIGH);
        analogWrite(pinRaw(m.en), duty);
    }
    m.speed = speed;
    m.stopAtMs = millis() + ttlMs;
    feedDeadman();
    return speed;
}

// HC-SR04: distance in mm, or -1 when no echo comes back within 25 ms.
int bridge_ping(int trig, int echo) {
    int t = pinOf(trig);
    int e = pinOf(echo);
    if (t < 0 || e < 0 || trig == echo) return ERR_PIN;
    int codes[2] = {trig, echo};
    for (int i = 0; i < 2; i++) {
        int r = pinRole[codes[i]];
        if (r == ROLE_SERVO || r == ROLE_MOTOR || r == ROLE_KILL) return ERR_BUSY;
    }
    pinMode(t, OUTPUT);
    pinMode(e, INPUT);
    pinRole[trig] = ROLE_PING;
    pinRole[echo] = ROLE_PING;
    digitalWrite(t, LOW);
    unsigned long quiet = micros();         // a leftover echo from the last ping must end first
    while (digitalRead(e) == HIGH) {
        if (micros() - quiet > PING_TIMEOUT_US) return -1;
    }
    delayMicroseconds(2);
    digitalWrite(t, HIGH);
    delayMicroseconds(10);
    digitalWrite(t, LOW);
    unsigned long start = micros();
    while (digitalRead(e) == LOW) {
        if (micros() - start > PING_TIMEOUT_US) return -1;
    }
    unsigned long rise = micros();
    while (digitalRead(e) == HIGH) {
        if (micros() - start > PING_TIMEOUT_US) return -1;
    }
    return (int)((micros() - rise) * 343UL / 2000UL);   // speed of sound 343 m/s, there and back
}

// --- PCA9685 16-channel servo board on Wire (the SDA/SCL header) ---
const uint8_t PCA_MODE1 = 0x00;
const uint8_t PCA_MODE2 = 0x01;
const uint8_t PCA_LED0 = 0x06;
const uint8_t PCA_PRESCALE = 0xFE;
const uint8_t PCA_PRESCALE_50HZ = 121;      // 25 MHz / (4096 * 50 Hz) - 1
const unsigned long PCA_PERIOD_US = 20000;
const int PCA_MIN_US = 500;
const int PCA_MAX_US = 2500;

bool pcaWrite(uint8_t reg, const uint8_t *data, uint8_t n) {
    Wire.beginTransmission(pcaAddr);
    Wire.write(reg);
    for (uint8_t i = 0; i < n; i++) Wire.write(data[i]);
    return Wire.endTransmission() == 0;
}

int bridge_pca_init(int address) {
    // 0x40-0x7F; never the MPU-6050's 0x68/0x69 or the PCA9685's All Call 0x70
    if (address < 0x40 || address > 0x7F || address == 0x68 || address == 0x69 || address == 0x70) return ERR_ARG;
    Wire.begin();
    pcaAddr = (uint8_t)address;
    const uint8_t sleepAi = 0x30;           // auto-increment + sleep (prescale only changes while asleep)
    const uint8_t prescale = PCA_PRESCALE_50HZ;
    const uint8_t totemPole = 0x04;
    const uint8_t wakeAi = 0x20;
    const uint8_t restartAi = 0xA0;
    if (!pcaWrite(PCA_MODE1, &sleepAi, 1)) {
        pcaAddr = 0;
        return ERR_SETUP;                   // nothing answered at that address
    }
    pcaWrite(PCA_PRESCALE, &prescale, 1);
    pcaWrite(PCA_MODE2, &totemPole, 1);
    pcaWrite(PCA_MODE1, &wakeAi, 1);
    delayMicroseconds(500);                 // oscillator start-up
    pcaWrite(PCA_MODE1, &restartAi, 1);
    return address;
}

// us 500..2500 (clamped) sets a servo pulse; us <= 0 turns the channel off.
int bridge_pca_us(int ch, int us) {
    if (pcaAddr == 0) return ERR_SETUP;
    if (ch < 0 || ch > 15) return ERR_ARG;
    uint8_t d[4] = {0, 0, 0, 0x10};         // full off
    if (us > 0) {
        if (us < PCA_MIN_US) us = PCA_MIN_US;
        if (us > PCA_MAX_US) us = PCA_MAX_US;
        unsigned long ticks = ((unsigned long)us * 4096UL + PCA_PERIOD_US / 2) / PCA_PERIOD_US;
        d[2] = ticks & 0xFF;
        d[3] = (ticks >> 8) & 0x0F;
    }
    if (!pcaWrite(PCA_LED0 + 4 * ch, d, 4)) return ERR_SETUP;
    return us > 0 ? us : 0;
}

// --- stopping ---
void stopAll() {
    for (int ch = 0; ch < MOTOR_CHANNELS; ch++) motorStop(ch);
    for (int c = PIN_MIN_CODE; c <= PIN_MAX_CODE; c++) {
        if (pinRole[c] == ROLE_KILL) {
            digitalWrite(pinRaw(c), LOW);
            killHigh[c] = false;
        }
    }
    deadmanArmed = false;                   // servos keep their angle (G-D9)
}

int bridge_stop_all() {
    stopAll();
    return 0;
}

int bridge_heartbeat() {
    feedDeadman();
    return (int)DEADMAN_MS;
}

int bridge_api_version() {
    return API_VERSION;
}

// Motor TTLs, the pump's 10 s cap and the 1 s dead-man.
void serviceDeadman() {
    unsigned long now = millis();
    for (int ch = 0; ch < MOTOR_CHANNELS; ch++) {
        if (motors[ch].cfg && motors[ch].speed != 0 && (long)(now - motors[ch].stopAtMs) >= 0) motorStop(ch);
    }
    for (int c = PIN_MIN_CODE; c <= PIN_MAX_CODE; c++) {
        if (killHigh[c] && now - killOnMs[c] >= KILL_MAX_MS) {
            digitalWrite(pinRaw(c), LOW);
            killHigh[c] = false;
        }
    }
    if (deadmanArmed && now - lastBeatMs >= DEADMAN_MS) stopAll();
}

// --- servo (software 50 Hz pulses, 2 channels) --------------------------------
const int SERVO_MIN_PIN = 2;                // D0/D1 are serial; SDA/SCL carry the IMU
const int SERVO_MAX_PIN = 13;
const unsigned long SERVO_PERIOD_US = 20000; // 50 Hz
const int SERVO_MIN_US = 544;               // same pulse range as the Arduino Servo library
const int SERVO_MAX_US = 2400;
const int SERVO_CHANNELS = 2;               // G-D4: at worst 2 x 2.4 ms of every 20 ms

int servoPins[SERVO_CHANNELS] = {-1, -1};   // -1 = no pulses on that channel
unsigned int servoPulseUs[SERVO_CHANNELS] = {1500, 1500};
unsigned long servoNextUs[SERVO_CHANNELS] = {0, 0};

// Runs between loop() iterations (provide_safe), so it never changes the pin
// in the middle of a pulse. Returns the angle, -1 released, -2 a pin it won't
// use (outside D2-D13, or a motor or pump pin), -3 both channels busy.
int servo(int pin, int angle) {
    if (pin < SERVO_MIN_PIN || pin > SERVO_MAX_PIN) return -2;
    // a pin a robot function owns (motor, pump, sensor input, ping, output) never gets servo pulses;
    // release (angle -1) is always allowed
    if (angle >= 0 && pinRole[pin] != ROLE_FREE && pinRole[pin] != ROLE_SERVO) return -2;
    int ch = -1;
    for (int i = 0; i < SERVO_CHANNELS; i++) {
        if (servoPins[i] == pin) ch = i;
    }
    if (angle < 0) {                        // release
        if (ch >= 0) {
            digitalWrite(pin, LOW);
            servoPins[ch] = -1;
            pinRole[pin] = ROLE_FREE;
        }
        return -1;
    }
    if (angle > 180) angle = 180;
    if (ch < 0) {
        for (int i = 0; i < SERVO_CHANNELS; i++) {
            if (servoPins[i] < 0) {
                ch = i;
                break;
            }
        }
        if (ch < 0) return -3;
        pinMode(pin, OUTPUT);
        digitalWrite(pin, LOW);
        servoPins[ch] = pin;
        pinRole[pin] = ROLE_SERVO;
        servoNextUs[ch] = micros() + ch * (SERVO_PERIOD_US / 2);   // keep the two pulses apart
    }
    servoPulseUs[ch] = SERVO_MIN_US + (unsigned long)(SERVO_MAX_US - SERVO_MIN_US) * angle / 180;
    return angle;
}

void serviceServo() {
    for (int i = 0; i < SERVO_CHANNELS; i++) {
        if (servoPins[i] < 0) continue;
        unsigned long now = micros();
        if ((long)(now - servoNextUs[i]) < 0) continue;
        // No catch-up: a late pulse just makes that period a little longer,
        // which hobby servos don't mind (anything from ~40 to 60 Hz works).
        servoNextUs[i] = now + SERVO_PERIOD_US;
        digitalWrite(servoPins[i], HIGH);
        delayMicroseconds(servoPulseUs[i]);
        digitalWrite(servoPins[i], LOW);
    }
}

// --- main ---------------------------------------------------------------------
unsigned long lastDrawMs = 0;

void setup() {
    matrix.begin();
    matrix.setGrayscaleBits(3);
    matrix.clear();
    Bridge.begin();
    // provide_safe runs draw() between loop() iterations, so a frame is never
    // overwritten halfway through matrix.draw() (same as Project 9's sketch).
    Bridge.provide_safe("draw", draw);
    Bridge.provide_safe("servo", servo);
    // Robot I/O (plan G3). The whitelist: D2..D13 and A0..A5, never D0/D1 or SDA/SCL.
    for (int c = PIN_MIN_CODE; c <= PIN_MAX_CODE; c++) pinAllowed[c] = true;
    Bridge.provide_safe("api_version", bridge_api_version);
    Bridge.provide_safe("io_mode", bridge_io_mode);
    Bridge.provide_safe("dout", bridge_dout);
    Bridge.provide_safe("din", bridge_din);
    Bridge.provide_safe("ain", bridge_ain);
    Bridge.provide_safe("motor_cfg", bridge_motor_cfg);
    Bridge.provide_safe("motor", bridge_motor);
    Bridge.provide_safe("ping", bridge_ping);
    Bridge.provide_safe("pca_init", bridge_pca_init);
    Bridge.provide_safe("pca_us", bridge_pca_us);
    Bridge.provide_safe("heartbeat", bridge_heartbeat);
    Bridge.provide_safe("stop_all", bridge_stop_all);
    batch.reserve(BATCH_SIZE * 48);
    nextSampleUs = micros();
}

void loop() {
    serviceServo();     // first, so its 20 ms period stays steady
    serviceDeadman();   // motor TTLs, pump cap, 1 s dead-man
    serviceImu();
    // Redraw at ~100 Hz without blocking, so IMU sampling stays on time.
    if (millis() - lastDrawMs >= 10) {
        lastDrawMs = millis();
        matrix.draw(frame);
    }
}

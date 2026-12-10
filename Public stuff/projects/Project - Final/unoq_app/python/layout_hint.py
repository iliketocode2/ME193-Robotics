"""The board's layout hint for a composed design (writeup/PLAN_general.md G2.2, G2.5).

    estimate(graph) -> {"plate": [nx, ny], "decks": 1 | 2, "key": str | None, "placements": None,
                        "fits": bool, "need": mm2, "why": str, "table": layouts key | None,
                        "level0_mm2": mm2, "usable_mm2": mm2, "ports": {module id: port}}
    table_row(key) -> (layouts key, row) or (None, None)

Who decides what (decision G-D8): the board (this module, with modgraph's port choice) decides the
topology: which port each module uses, the plate size, the number of decks, and whether the build
fits at all. The phone (remote/site/layout.js layoutModules) turns that into millimetres with a
time-capped greedy packer. The estimate is conservative on purpose, so a "fits" here means the
phone places every module (tests/test_layout_general.mjs checks that on the composed fixtures):

  * a layouts row the key stands for (arch:<archetype>:<driver>:<pack> -> car_tt_<driver>_<pack>,
    as layout.js tableRow) covers the drive's boards and jim's power bank when the row fits;
  * every other level-0 module (ports chassis.bottom, deck.side, base.center; the front, the
    corners, the tips and off_robot don't use plate area) needs
        sum(footprint) <= FILL x (usable plate area - the row's own boards)
    with usable = plate - the 4 deck post squares - the TT mount bases' walls;
  * no part's long side may exceed the plate's long side - 16 mm;
  * the deck holds only jim: a second module on deck.top needs an upper deck;
  * an upper deck (decks 2, decision 6) sits over jim on 4 posts outside jim's tray, with a window
    over the LED matrix; it adds FILL_UPPER x (its area - the window) when the plate (or a car's layouts
    deck) leaves a free hole row or column on both sides of the tray for its posts.

Every number comes from components.json (envelopes, plate_policy, printed, layouts); FILL and the
16 mm margin are this estimate's own conservatism (G2.5). Standard library only, Python 3.9.
"""

import math
import re

import components
import plan_v2

PITCH = 8.0
FILL = 0.5                  # G2.5: level-0 footprints fill at most this share of the free plate (0.55 in the plan; 0.5 keeps the phone's greedy packer within reach)
FILL_UPPER = 0.15           # the upper deck: a window in its middle and posts at its corners pack worse (calibrated on the fixtures)
LONG_MARGIN = 16.0          # G2.5: a part's long side <= the plate's long side - 16 mm
POST_SIDE = 7.8             # remote/site/stl.js POST_SIDE (deck_post section, printed.deck_post.fit)
OFF_KINDS = ("usb_supply", "bench_psu")
DRIVE_STATIC = ("dc_motor", "wheel")
# port -> how layout.js places it ("plate": needs plate area; "edge": past the plate edge or stacked)
PORT_USE = {"chassis.bottom": "plate", "deck.side": "plate", "base.center": "plate", "chassis.front": "edge",
            "chassis.front_under": "edge", "chassis.corner": "edge", "arm.tip": "edge", "pan_tilt.top": "edge",
            "deck.top": "deck", "upper.top": "upper", "off_robot": "off"}
SKIP = ("chassis_car", "chassis_base", "core_unoq", "upper_deck", "caster")
# modules layout.js stacks on one footprint (an arm's servos and links, a pan-tilt head, one servo)
COLUMNS = ("arm_ndof", "pan_tilt", "servo_joint", "gripper", "sense_color", "sense_imu")


def _comps():
    return components.load()["components"]


def table_row(key):
    """The layouts row a plan key stands for (layout.js tableRow): (row key, row) or (None, None)."""
    rows = components.load().get("layouts", {})
    if not key:
        return None, None
    if key in rows:
        return key, rows[key]
    m = re.match(r"^arch:[^:]+:([^:]+):([^:]+)$", key)
    if not m:
        return None, None
    driver, pack = m.group(1), m.group(2)
    for k in ("car_tt_%s_%s" % (driver, pack), "car_tt_%s" % driver):
        if k in rows:
            return k, rows[k]
    # a driver the table has no row for: the first fitting row with the same pack whose driver
    # covers this one's footprint (a smaller board fits where the bigger one did)
    for k, row in rows.items():
        if row.get("kind") == "car" and row.get("motors") == "tt" and row.get("fit") and row.get("battery") == pack \
                and k == "car_tt_%s_%s" % (row.get("driver"), pack) and covers(row.get("driver"), driver):
            return k, row
    return None, None


def covers(big, small):
    """big's footprint holds small's, turned either way (component ids)"""
    comps = _comps()
    if big not in comps or small not in comps:
        return False
    b, s = sorted(comps[big]["envelope"][:2]), sorted(comps[small]["envelope"][:2])
    return s[0] <= b[0] and s[1] <= b[1] and comps[small]["envelope"][2] <= comps[big]["envelope"][2]


def _post_side():
    fit = (components.load()["printed"].get("deck_post") or {}).get("fit") or {}
    return float(fit.get("section", POST_SIDE))


def _tray_mm():
    fit = (components.load()["printed"].get("unoq_tray") or {}).get("fit") or {}
    return fit.get("size") or [72, 56]


def _footprint(cid):
    env = _comps()[cid].get("envelope") or [0, 0, 0]
    return float(env[0]), float(env[1])


def _is_tt_car(graph):
    return any(m.type == "drive_diff2" and any(_comps().get(c, {}).get("kind") == "dc_motor" for _, c, _ in m.components())
               for m in graph.modules)


def _window_cells():
    """grid cells of the upper plate's LED window: the LED matrix (unoq.features.led_matrix, on
    jim's tray at unoq_tray.fit.board_at) plus printed.upper_plate.fit.window_margin, in whole cells"""
    data = components.load()
    led = data["components"]["unoq"]["features"]["led_matrix"]
    bx, by = (data["printed"]["unoq_tray"].get("fit") or {}).get("board_at", [0, 0])[:2]
    m = float(((data["printed"].get("upper_plate") or {}).get("fit") or {}).get("window_margin", 2.0))
    x0, y0 = bx + led["x0"] - m, by + led["y0"] - m
    x1, y1 = bx + led["x0"] + led["cols"] * led["dx"] + m, by + led["y0"] + led["rows"] * led["dy"] + m
    return (int(math.ceil(x1 / PITCH - 1e-9)) - int(math.floor(x0 / PITCH + 1e-9))) * \
           (int(math.ceil(y1 / PITCH - 1e-9)) - int(math.floor(y0 / PITCH + 1e-9)))


def _upper_region(nx, ny, deck=None):
    """area (mm2) an upper deck adds (decision 6: over jim on 4 posts outside jim's tray, with a
    window over the LED matrix), or 0. The posts need a free hole row on both sides of the tray
    (ny >= tray rows + 2) or a free column on both sides (nx >= tray columns + 2); a car's deck is
    the layouts row's (deck [.., oi, oj, ox]), so there the tray's own offset must leave that room."""
    lim = (components.load()["printed"].get("upper_plate") or {}).get("limits") or {}
    mx = (lim.get("nx", {}).get("max", 14), lim.get("ny", {}).get("max", 10))
    tw, th = _tray_mm()[:2]
    tc, tr = int(math.ceil(tw / PITCH)), int(math.ceil(th / PITCH))
    if deck:
        oi, oj = deck[5], deck[6]                 # layouts deck [pitches, c1, r1, c2, r2, oi, oj, ox]
        ok = (oj >= 1 and oj + tr <= ny - 1) or (oi >= 1 and oi + tc <= nx - 1)
    else:
        ok = ny >= tr + 2 or nx >= tc + 2
    if not ok:
        return 0.0
    return max(0.0, (min(nx, mx[0]) * min(ny, mx[1]) - _window_cells()) * PITCH * PITCH)


def estimate(graph):
    """Plate, decks and key (plan_v2.layout_fallback, so the plan's plate never changes here), plus
    a conservative fit verdict with its numbers. Deterministic and cheap (no geometry search)."""
    lay = plan_v2.layout_fallback(graph)
    out = dict(lay)
    out["ports"] = dict((m.id, m.port) for m in graph.modules if m.port)
    plate = lay.get("plate")
    if not plate:
        out.update(fits=True, need=0, why="no plate: jim sits on the table", table=None, level0_mm2=0, usable_mm2=0)
        return out
    px, py = plate[0] * PITCH, plate[1] * PITCH
    comps = _comps()
    car = _is_tt_car(graph)
    pieces, on_deck, too_long = [], [], []
    for m in graph.modules:
        if m.type in SKIP:
            continue
        use = PORT_USE.get(m.port or "", "plate")
        if use == "off":
            continue
        units = [c for _, c, _ in m.components() if c in comps and comps[c].get("envelope")]
        if units and all(comps[c].get("kind") in OFF_KINDS for c in units):
            continue
        if use == "deck":
            on_deck.append(m.id)
            continue
        slots = dict((c, sl) for sl, c, _ in m.components())
        if m.type in COLUMNS and units:
            units = [max(units, key=lambda c: _footprint(c)[0] * _footprint(c)[1])]   # a stack stands on its base
        for cid in units:
            kind = comps[cid].get("kind")
            if kind in OFF_KINDS or (car and kind in DRIVE_STATIC):
                continue
            L, W = _footprint(cid)
            if max(L, W) > max(px, py) - LONG_MARGIN:
                too_long.append(cid)
            if use == "plate":
                pieces.append((m.id, cid, L * W, "driver" if kind == "motor_driver" else slots.get(cid)))
    # the table row's own boards (driver, pack, jim's bank) are known to fit with the template deck
    row_key, row = table_row(lay.get("key"))
    covered = 0.0
    if row and row.get("fit") and list(row.get("plate") or []) == list(plate):
        for cid in (row.get("driver"), row.get("battery"), row.get("power")):
            k = next((i for i, p in enumerate(pieces) if p[1] == cid), None)
            if k is None and cid == row.get("driver"):
                k = next((i for i, p in enumerate(pieces) if p[3] == "driver" and covers(cid, p[1])), None)
            if k is not None:
                covered += pieces.pop(k)[2]
    else:
        row_key = None
    side = _post_side()
    usable = px * py - 4 * side * side
    if car:
        usable -= 2 * 40.0 * 3.0                  # the TT mount walls (layout.js MOUNT: 40 long, 3 thick)
    free = usable - covered
    need = sum(p[2] for p in pieces)
    decks = lay.get("decks") or 1
    upper = 0.0
    if decks >= 2:
        # a car: only the layouts row's 2-deck deck (deck2, tools/layout_table.mjs) leaves room for posts around jim
        deck2 = (row or {}).get("deck2") if car and row_key else None
        upper = _upper_region(plate[0], plate[1], deck2) if (deck2 or not car) else 0.0
    room = FILL * free + FILL_UPPER * upper
    edge = _front_problem(graph, plate, car) or _swing_problem(graph, plate, car)
    fits = need <= room + 1e-9 and not too_long and (len(on_deck) == 0 or decks >= 2) and not edge
    if fits:
        why = "the parts fill %d of %d mm2 the %d x %d plate has free" % (need, room, plate[0], plate[1])
    elif edge:
        why = edge
    elif too_long:
        why = "the %s is longer than a %d x %d plate allows" % (comps[too_long[0]].get("label", too_long[0]), plate[0], plate[1])
    elif on_deck and decks < 2:
        why = "jim's deck holds only jim; another module there needs an upper deck"
    else:
        why = "the parts need about %d mm2 of plate and a %d x %d plate has about %d free beside jim's deck%s" % (
            need, plate[0], plate[1], room, " and the motors" if car else "")
    out.update(fits=bool(fits), need=int(round(need)), why=why, table=row_key, level0_mm2=int(round(need)),
               usable_mm2=int(round(room)))
    rd = (row or {}).get("deck2") if decks >= 2 and (row or {}).get("deck2") else (row or {}).get("deck")
    out.update(geometry(graph, plate, car, rd if row_key else None))
    return out


# ── the front edge and the swings (review G2) ────────────────────────────────────────

def _front_width(m):
    """how much of the front edge (along y, mm) a chassis.front module takes, as layout.js places it"""
    comps = _comps()
    units = [c for _, c, _ in m.components() if c in comps and comps[c].get("envelope")]
    if not units:
        return 0.0
    if m.type == "sense_ultrasonic":
        return max(comps[c]["envelope"][0] for c in units)          # standing, facing forward: its length
    if m.type == "pen_lift":
        return max(min(comps[c]["envelope"][:2]) for c in units)    # the pen lift's servo turns flat either way
    if m.type == "arm_ndof":
        return max(min(comps[c]["envelope"][:2]) for c in units)
    return max(comps[c]["envelope"][1] for c in units)


def _front_problem(graph, plate, car):
    """the chassis.front modules side by side must fit the plate's front edge (CLEAR between them)"""
    py = plate[1] * PITCH
    front = [m for m in graph.modules if m.port == "chassis.front"]
    width = sum(_front_width(m) for m in front) + 0.5 * max(0, len(front) - 1)
    if width > py + 1e-9:
        return "the parts at the front edge need about %d mm and the %d x %d plate's front is %d mm wide" % (
            width, plate[0], plate[1], py)
    if any(m.type == "arm_ndof" for m in front) and any(m.type == "pen_lift" for m in front):
        return "the arm at the front would swing into the pen lift"
    return None


def _swing_problem(graph, plate, car):
    """layout.js keeps a pan-tilt head's swing (a cylinder, radius = the payload offset or the head's
    half diagonal) clear of jim's deck, which sits at the back of a base: the plate's front part
    (beyond jim's tray) must hold that radius plus half the head's length"""
    swings = [m for m in graph.modules if m.type in ("arm_ndof", "pan_tilt") and m.port == "base.center"]
    if len(swings) > 1:
        return "two swinging heads (%s) on one base would sweep into each other" % " and ".join(m.label for m in swings[:2])
    if car:
        return None
    comps = _comps()
    px = plate[0] * PITCH
    tray = _tray_mm()[0]
    for m in graph.modules:
        if m.type != "pan_tilt" or m.port != "base.center":
            continue
        sv = [c for _, c, _ in m.components() if comps.get(c, {}).get("kind") == "servo"]
        if len(sv) < 2:
            continue
        L, W = _footprint(sv[1])
        r = max(float((m.params or {}).get("offset_mm") or 0), math.hypot(L, W) / 2) + 0.5
        need = r + L / 2
        if px - tray - 0.5 < need - 1e-9:
            return "the pan-tilt head swings %d mm around its axis and a %d x %d plate has %d mm in front of jim's deck" % (
                r, plate[0], plate[1], px - tray)
    return None


# ── geometry for feasibility's tipping checks (the phone's layout.js stability model) ──

def _tt():
    c = _comps()
    return c["tt_motor"]["legacy"], c["tt_wheel"]["legacy"], c["ball_caster_half_inch"]["envelope"]


def support_points(graph, plate, car, deck=None):
    """the floor contacts in the plate frame (mm), as layout.js: a TT car's two tyre contacts and the
    caster's centre (left mount at deck[7] or 16 mm, the right one 24 mm ahead); a walker's 4 feet;
    else the plate's 4 corners"""
    px, py = plate[0] * PITCH, plate[1] * PITCH
    if car:
        tt, wh, cast = _tt()
        ox = deck[7] if deck and len(deck) == 8 and deck[7] is not None else 16
        inset, gap = 2.0, 4.0
        wheel_y = gap + tt["h"] + wh["w"] / 2.0
        return [[ox + tt["shaft_x"], inset - wheel_y], [ox + 24 - tt["shaft_x"], py - inset + wheel_y],
                [px - 1 - cast[0] / 2.0, py / 2.0]]
    legs = next((m for m in graph.modules if m.type == "leg_2dof"), None)
    if legs is not None:
        sv = [c for _, c, _ in legs.components() if _comps().get(c, {}).get("kind") == "servo"]
        if sv:
            env = _comps()[sv[0]]["envelope"]
            femur = float((legs.params or {}).get("femur_mm") or 45)
            L, W = env[0], env[1]
            feet = []
            for fx, fy in ((0, 0), (1, 0), (0, 1), (1, 1)):
                hx = px - L if fx else 0.0
                kx = hx + L / 2.0
                if fy:
                    ky = py + 0.5 + W + femur + 0.5 + W / 2.0
                else:
                    ky = -0.5 - W - femur - 0.5 - W / 2.0
                feet.append([kx, ky])
            return feet
    return [[0.0, 0.0], [px, 0.0], [px, py], [0.0, py]]


def geometry(graph, plate, car, deck=None):
    """{"support": hull points, "com": [x, y, z] (an estimate: every module's mass at its port's
    point; the phone's exact numbers are in tests/fixtures/layout_stability.json), "mass_g", "arms":
    {module id: [x, y] shoulder axis}} in the plate frame, mm"""
    px, py = plate[0] * PITCH, plate[1] * PITCH
    tray = _tray_mm()
    front_x = (min(tray[0], px - 16) + px) / 2.0 if not car else px / 2.0
    pts = {"base.center": [front_x, py / 2.0], "chassis.front": [px, py / 2.0], "deck.top": [tray[0] / 2.0, py / 2.0]}
    arms, m_tot, sx, sy, sz = {}, 0.0, 0.0, 0.0, 0.0
    for m in graph.modules:
        p = pts.get(m.port or "", [px / 2.0, py / 2.0])
        if m.port == "off_robot":
            continue
        mass = sum(float(_comps()[c].get("mass_g") or 0) for _, c, _ in m.components() if c in _comps()
                   and _comps()[c].get("kind") not in OFF_KINDS)
        m_tot += mass
        sx += mass * p[0]
        sy += mass * p[1]
        sz += mass * 30.0
        if m.type == "arm_ndof":
            arms[m.id] = [round(p[0], 1), round(p[1], 1)]
    com = [round(sx / m_tot, 1), round(sy / m_tot, 1), round(sz / m_tot, 1)] if m_tot else None
    return {"support": [[round(a, 1), round(b, 1)] for a, b in support_points(graph, plate, car, deck)],
            "com": com, "mass_g": round(m_tot, 1), "arms": arms}

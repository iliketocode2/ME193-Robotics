"""Render jim's printable parts to binary STL without OpenSCAD.

    my_env/Scripts/python "Public stuff/projects/Project - Final/cad/make_stl.py"

The .scad files next to this script are the parametric source. OpenSCAD isn't
installed on the laptop, so this script builds the same parts (same numbers,
copied from the .scad files) and writes them to remote/site/cad/<name>.stl,
where the Jim Remote page serves them.

How it works: every part is a few flat slabs. A slab is a 2D region (a
rectangle minus round holes and rectangular cut-outs) pushed up to a
thickness. The region is cut into a rectilinear grid along every feature
edge; each grid cell is solid, empty, or a square with one round hole. That
gives one watertight, consistently oriented shell per slab with no polygon
triangulation library. Slabs that overlap (the two arms of an L-bracket) are
written as separate shells, which slicers merge.

Needs numpy (it's in my_env). Prints a check line per part: triangle count,
bounding box in mm, volume, file size, and whether every shell is closed.
"""

import math
import struct
import sys
from pathlib import Path

import numpy as np

OUT = Path(__file__).resolve().parent.parent / "remote" / "site" / "cad"
SEG = 16          # segments per hole circle (must be a multiple of 8)
EPS = 1e-6


# ── slab builder ─────────────────────────────────────────────────────────────

def slab(w, h, t, holes=(), cutouts=(), margin=0.5):
    """A w x h x t plate, corner at the origin, z from 0 to t.

    holes:   (cx, cy, d[, cell]) round through-holes. Each hole sits in a
             square grid cell of side `cell` (default d + 2*margin); cells of
             two holes may touch but not overlap, and no cut-out may cross one.
    cutouts: (x0, y0, x1, y1) rectangular through-cuts.
    Returns a (n, 3, 3) float array of triangles, outward-facing (CCW).
    """
    hole_cells = []
    for hole in holes:
        cx, cy, d = hole[:3]
        s = hole[3] if len(hole) > 3 else d + 2 * margin
        hole_cells.append((cx - s / 2, cy - s / 2, cx + s / 2, cy + s / 2, cx, cy, d))

    def lines(vals, hi):
        out = sorted({round(v, 6) for v in vals if -EPS <= v <= hi + EPS} | {0.0, round(hi, 6)})
        return out

    xs = lines([c[0] for c in hole_cells] + [c[2] for c in hole_cells]
               + [c[0] for c in cutouts] + [c[2] for c in cutouts], w)
    ys = lines([c[1] for c in hole_cells] + [c[3] for c in hole_cells]
               + [c[1] for c in cutouts] + [c[3] for c in cutouts], h)
    nx, ny = len(xs) - 1, len(ys) - 1

    # classify cells: 0 empty, 1 solid, ("hole", idx)
    kind = {}
    for i in range(nx):
        for j in range(ny):
            mx, my = (xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2
            k = 1
            for (x0, y0, x1, y1) in cutouts:
                if x0 < mx < x1 and y0 < my < y1:
                    k = 0
            for n, c in enumerate(hole_cells):
                if c[0] < mx < c[2] and c[1] < my < c[3]:
                    if not (abs(xs[i] - c[0]) < 1e-5 and abs(xs[i + 1] - c[2]) < 1e-5
                            and abs(ys[j] - c[1]) < 1e-5 and abs(ys[j + 1] - c[3]) < 1e-5):
                        raise ValueError(f"hole {n} cell is crossed by another feature")
                    if k == 0:
                        raise ValueError(f"hole {n} overlaps a cut-out")
                    k = ("hole", n)
            kind[i, j] = k

    def solid(i, j):
        return 0 <= i < nx and 0 <= j < ny and kind[i, j] != 0

    # boundary points of each hole cell (square projection of circle angles)
    ring = {}
    for (i, j), k in kind.items():
        if isinstance(k, tuple):
            x0, y0, x1, y1, cx, cy, d = hole_cells[k[1]]
            half = (x1 - x0) / 2
            r = d / 2 / math.cos(math.pi / SEG)      # circumscribed: the flats are d apart
            sq, ci = [], []
            for n in range(SEG):
                a = 2 * math.pi * n / SEG
                c, s = math.cos(a), math.sin(a)
                m = max(abs(c), abs(s))
                sq.append((cx + half * c / m, cy + half * s / m))
                ci.append((cx + r * c, cy + r * s))
            ring[i, j] = (sq, ci)

    def sides_of(p, i, j):
        """Set of sides of cell (i, j) the point lies on: 0 bottom, 1 right, 2 top, 3 left."""
        x, y = p
        out = set()
        if abs(y - ys[j]) < 1e-5:
            out.add(0)
        if abs(x - xs[i + 1]) < 1e-5:
            out.add(1)
        if abs(y - ys[j + 1]) < 1e-5:
            out.add(2)
        if abs(x - xs[i]) < 1e-5:
            out.add(3)
        return out

    def side_neighbor(i, j, side):
        return [(i, j - 1), (i + 1, j), (i, j + 1), (i - 1, j)][side]

    def polygon(i, j):
        """CCW boundary of cell (i, j) including every point a neighbour hole cell puts on it."""
        if (i, j) in ring:
            return ring[i, j][0]
        x0, x1, y0, y1 = xs[i], xs[i + 1], ys[j], ys[j + 1]
        corners = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
        pts = []
        for side in range(4):
            a, b = corners[side], corners[(side + 1) % 4]
            pts.append(a)
            nb = side_neighbor(i, j, side)
            extra = []
            if nb in ring:
                for p in ring[nb][0]:
                    if side in sides_of(p, i, j) and min(a[0], b[0]) - EPS < p[0] < max(a[0], b[0]) + EPS \
                            and min(a[1], b[1]) - EPS < p[1] < max(a[1], b[1]) + EPS \
                            and abs(p[0] - a[0]) + abs(p[1] - a[1]) > 1e-5 \
                            and abs(p[0] - b[0]) + abs(p[1] - b[1]) > 1e-5:
                        extra.append(p)
            extra.sort(key=lambda p: abs(p[0] - a[0]) + abs(p[1] - a[1]))
            pts.extend(extra)
        return pts

    tris = []

    def tri(a, b, c):
        tris.append((a, b, c))

    for (i, j), k in kind.items():
        if k == 0:
            continue
        poly = polygon(i, j)
        if (i, j) in ring:
            sq, ci = ring[i, j]
            for n in range(SEG):
                m = (n + 1) % SEG
                s0, s1, c0, c1 = sq[n], sq[m], ci[n], ci[m]
                tri((*s0, t), (*s1, t), (*c1, t))
                tri((*s0, t), (*c1, t), (*c0, t))
                tri((*s0, 0), (*c1, 0), (*s1, 0))
                tri((*s0, 0), (*c0, 0), (*c1, 0))
                # hole wall faces the hole axis
                tri((*c1, 0), (*c0, 0), (*c0, t))
                tri((*c1, 0), (*c0, t), (*c1, t))
        else:
            cx = (xs[i] + xs[i + 1]) / 2
            cy = (ys[j] + ys[j + 1]) / 2
            for n in range(len(poly)):
                p, q = poly[n], poly[(n + 1) % len(poly)]
                tri((cx, cy, t), (*p, t), (*q, t))
                tri((cx, cy, 0), (*q, 0), (*p, 0))
        # outer / cut-out walls
        for n in range(len(poly)):
            p, q = poly[n], poly[(n + 1) % len(poly)]
            side = min(sides_of(p, i, j) & sides_of(q, i, j))   # the side both ends share
            if not solid(*side_neighbor(i, j, side)):
                tri((*p, 0), (*q, 0), (*q, t))
                tri((*p, 0), (*q, t), (*p, t))
    return np.array(tris, dtype=float)


# ── transforms ───────────────────────────────────────────────────────────────

def move(m, x=0.0, y=0.0, z=0.0):
    return m + np.array([x, y, z])


def rot_x90(m):
    """Rotate +90 deg about X: (x, y, z) -> (x, -z, y). A slab in XY becomes a wall in XZ."""
    out = m.copy()
    out[..., 1], out[..., 2] = -m[..., 2], m[..., 1]
    return out


# ── checks + output ──────────────────────────────────────────────────────────

def closed(shell):
    """True if every directed edge has exactly one opposite partner (watertight, oriented)."""
    key = lambda p: tuple(np.round(p, 5))
    edges = {}
    for a, b, c in shell:
        for p, q in ((a, b), (b, c), (c, a)):
            e = (key(p), key(q))
            edges[e] = edges.get(e, 0) + 1
    return all(n == 1 and edges.get((e[1], e[0]), 0) == 1 for e, n in edges.items())


def volume(shell):
    a, b, c = shell[:, 0], shell[:, 1], shell[:, 2]
    return float(np.einsum("ij,ij->i", a, np.cross(b, c)).sum() / 6)


def write_stl(path, shells, name):
    m = np.concatenate(shells)
    n = np.cross(m[:, 1] - m[:, 0], m[:, 2] - m[:, 0])
    n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-12
    with open(path, "wb") as f:
        f.write(f"jim {name} (mm)".encode()[:80].ljust(80, b" "))
        f.write(struct.pack("<I", len(m)))
        rec = np.zeros(len(m), dtype=[("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")])
        rec["n"], rec["v"] = n, m
        f.write(rec.tobytes())
    return m


# ── parts (numbers mirror the .scad files) ───────────────────────────────────

LEGO_PITCH = 8.0      # Technic hole spacing
LEGO_HOLE = 4.8       # Technic pin hole


def chassis_plate():
    """chassis_plate.scad: 12 x 8 Technic-grid plate, 96 x 64 x 3.2 mm."""
    nx, ny, t = 12, 8, 3.2
    holes = [(LEGO_PITCH * (i + 0.5), LEGO_PITCH * (j + 0.5), LEGO_HOLE, LEGO_PITCH)
             for i in range(nx) for j in range(ny)]
    return [slab(nx * LEGO_PITCH, ny * LEGO_PITCH, t, holes=holes)], (96, 64, 3.2)


def sg90_mount():
    """sg90_mount.scad: plate with a pocket for an SG90 body and its two tab screws, Technic holes at the ends.

    Built as three slabs (a middle one with the pocket and screw holes, two ends
    with the Technic holes) because a slab's grid lines run the full width and
    would otherwise cut through the end holes. The slabs overlap by 0.5 mm.
    """
    L, W, t = 56.0, 24.0, 2.5
    body_l, body_w, clear = 22.5, 12.2, 0.4          # SG90 body + clearance
    screw_span, screw_d = 27.5, 2.0                   # tab hole centers (32.2 mm tab span), M2 self-tap
    mid = 34.0                                        # middle slab length
    end = (L - mid) / 2 + 0.5
    cx, cy = mid / 2, W / 2
    cut = (cx - (body_l + clear) / 2, cy - (body_w + clear) / 2,
           cx + (body_l + clear) / 2, cy + (body_w + clear) / 2)
    screws = [(cx - screw_span / 2, cy, screw_d, 3.0), (cx + screw_span / 2, cy, screw_d, 3.0)]
    middle = move(slab(mid, W, t, holes=screws, cutouts=[cut]), x=(L - mid) / 2)
    # Technic holes 3 pitches (24 mm) either side of the center, two rows 8 mm apart
    hx = L / 2 - 3 * LEGO_PITCH                       # 4 mm from the plate end
    ends_holes = [(hx, cy + s * LEGO_PITCH / 2, LEGO_HOLE, 6.4) for s in (-1, 1)]
    left = slab(end, W, t, holes=ends_holes)
    right = move(slab(end, W, t, holes=[(end - hx, y, d, c) for _, y, d, c in ends_holes]), x=L - end)
    return [left, middle, right], (56, 24, 2.5)


def tt_motor_mount():
    """tt_motor_mount.scad: L-bracket. Base pins onto the chassis; the wall bolts to a yellow TT gear motor."""
    L, base_w, t = 40.0, 16.0, 3.0
    wall_h = 30.0
    base_holes = [(12.0 + LEGO_PITCH * k, base_w / 2 + 2, LEGO_HOLE, 6.4) for k in range(3)]
    base = slab(L, base_w, t, holes=base_holes)
    # wall drawn flat (x along the motor, y = height), then stood up at the base's back edge
    # shaft 11.2 mm from the gearbox end, 16.5 mm up: the lower M3 head / nut (6.35 mm
    # across a nut's corners) then clears the base top by >= 0.8 mm at every slot_dy (7-9.5)
    shaft_x, axis_h = 11.2, 16.5
    shaft = (shaft_x, axis_h, 7.0)                    # clearance for the shaft boss
    slot_x, slot_dy, slot_w, slot_l = 29.0, 17.5 / 2, 3.4, 6.0   # M3 slots, +-1.3 mm play along x
    slots = [(slot_x - slot_l / 2, axis_h + s * slot_dy - slot_w / 2,
              slot_x + slot_l / 2, axis_h + s * slot_dy + slot_w / 2) for s in (-1, 1)]
    wall = slab(L, wall_h, t, holes=[shaft], cutouts=slots)
    wall = move(rot_x90(wall), y=t)                   # occupies y 0..t, z 0..wall_h
    # the motor bolts to the outer face (y < 0) and hangs past the chassis edge;
    # the base reaches inward (y > 0) so its Technic holes stay free
    return [base, wall], (40, 16, 30)


def lego_servo_horn_adapter():
    """lego_servo_horn_adapter.scad: a short beam screwed to a servo horn, Technic axle cross in the middle.

    Three slabs again: the middle one has the axle cross and the horn screw
    pilots (their cells are exactly the cross's width so the grid lines line
    up), the ends have the Technic pin holes.
    """
    L, W, t = 40.0, 8.0, 3.2
    # LEGO axle cross 4.8 x 1.8 + 0.2 mm + whatever the fit setting adds to the pin holes
    # (stl.js ties it to hole_d; at the standard 4.8 mm that is 5.0 x 2.0)
    # (stl.js uses max(hole_d, 4.8), so a smaller hole_d never shrinks it below 5.0 x 2.0)
    ax = max(LEGO_HOLE, 4.8)
    arm, wid = round(ax + 0.2, 6), round(ax - 2.8, 6)
    mid = 24.0
    cx, cy = mid / 2, W / 2
    cross = [(cx - arm / 2, cy - wid / 2, cx + arm / 2, cy + wid / 2),    # horizontal bar
             (cx - wid / 2, cy + wid / 2, cx + wid / 2, cy + arm / 2),    # upper arm
             (cx - wid / 2, cy - arm / 2, cx + wid / 2, cy - wid / 2)]    # lower arm
    pilots = [(cx + s * dx, cy, 1.5, wid) for s in (-1, 1) for dx in (7.0, 10.0)]   # horn screw pilots
    middle = move(slab(mid, W, t, holes=pilots, cutouts=cross), x=(L - mid) / 2)
    end = (L - mid) / 2 + 0.5
    hx = L / 2 - 2 * LEGO_PITCH                       # Technic holes 16 mm either side of the center
    left = slab(end, W, t, holes=[(hx, cy, LEGO_HOLE, 6.4)])
    right = move(slab(end, W, t, holes=[(end - hx, cy, LEGO_HOLE, 6.4)]), x=L - end)
    return [left, middle, right], (40, 8, 3.2)


PARTS = {
    "chassis_plate": chassis_plate,
    "sg90_mount": sg90_mount,
    "tt_motor_mount": tt_motor_mount,
    "lego_servo_horn_adapter": lego_servo_horn_adapter,
}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    ok = True
    for name, fn in PARTS.items():
        shells, want = fn()
        path = OUT / f"{name}.stl"
        m = write_stl(path, shells, name)
        lo, hi = m.reshape(-1, 3).min(0), m.reshape(-1, 3).max(0)
        size = hi - lo
        good_box = np.allclose(size, want, atol=0.01)
        good_shells = all(closed(s) and volume(s) > 0 for s in shells)
        kb = path.stat().st_size / 1024
        ok &= good_box and good_shells and kb < 500
        print(f"{'ok  ' if good_box and good_shells and kb < 500 else 'FAIL'} {name}.stl: "
              f"{len(m)} triangles, {size[0]:.1f} x {size[1]:.1f} x {size[2]:.1f} mm, "
              f"{sum(volume(s) for s in shells) / 1000:.2f} cm3, {kb:.0f} KB, "
              f"{len(shells)} shell(s) {'closed' if good_shells else 'NOT CLOSED'}")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()

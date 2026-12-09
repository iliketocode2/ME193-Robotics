// unoq_tray.scad - jim's tray: the Arduino UNO Q on a 9 x 7 Technic plate.
//
// 72 x 56 x 3.2 mm base on the 8 mm Technic grid (holes at the same offsets as
// chassis_plate, so tray holes stack on plate holes), and four 10 mm standoffs
// on the UNO Q's mounting holes. The board sits centered, at (1.71, 1.33), with
// its USB-C edge on the tray's open -x edge (a cable or right-angle plug fits)
// and the Qwiic edge on the open +x edge. Nothing covers the LED matrix.
// The standoffs lift the board 10 mm, so its 5 mm underside bars clear the base
// by 5 mm. Pin holes under a standoff, a nut pocket or a bar are left out
// (a pin poking up through the tray would reach the bars).
//
// fastener = "tap": M3 self-tapping screws into 2.6 mm pilots (default, D5).
// fastener = "nut": 3.4 mm holes in 7.6 mm standoffs, M3 bolts from the top, and
//                   under each standoff a side-load nut slot 5.8 wide that runs
//                   out through the nearest tray edge (standoffs 1-2: -y / +y,
//                   3-4: +x). Every standoff is 3.9-4.3 mm from an edge, so a
//                   closed pocket would leave a wall under 1.2 mm; the slot has
//                   none there, and the standoff reaches the edge to roof it.
//                   Slide the nut in, then the bolt pulls it up to the roof.
// The tray stands on four deck_post.stl columns pinned into tray holes
// (0,0), (7,0), (0,6), (7,6), or (0,1), (6,1), (0,5), (6,5) on a narrow plate
// (grid cells; (8,0) and (8,1) are under standoff 3). The layout code may move them.
//
// make_stl.py / remote/site/stl.js build the same part; this file is the
// readable source for the default sizes. Print flat, base down, PETG
// (self-tapping bosses), 0.2 mm layers, 4 walls, 30 % infill, no supports.

include <jim_common.scad>

fastener  = "tap";      // "tap" or "nut"
nx = 9; ny = 7; t = 3.2; stand_h = 10;
side = fastener == "nut" ? 7.6 : 6.5;
bore = fastener == "nut" ? m3_clear : m3_tap;
W = nx * lego_pitch; H = ny * lego_pitch;
ox = (W - unoq_l) / 2; oy = (H - unoq_w) / 2;
pin_keep = 5.2 / 2 + 0.5;

function edge_of(h) = let(x = h[0] + ox, y = h[1] + oy, d = [x, W - x, y, H - y])
    [for (k = [0 : 3]) if (d[k] == min(d)) k][0];             // 0 -x, 1 +x, 2 -y, 3 +y
function stretch(r, e) = e == 0 ? [0, r[1], r[2], r[3]] : e == 1 ? [r[0], r[1], W, r[3]]
                       : e == 2 ? [r[0], 0, r[2], r[3]] : [r[0], r[1], r[2], H];
function nut_stand(h) = stretch([h[0] + ox - 3.8, h[1] + oy - 3.8, h[0] + ox + 3.8, h[1] + oy + 3.8], edge_of(h));
function rect_dist(r, x, y) = norm([max(r[0] - x, 0, x - r[2]), max(r[1] - y, 0, y - r[3])]);
function pocket(h) = let(e = edge_of(h), a = m3_nut_pocket[0] / 2, c = m3_nut_pocket[1] / 2,
                          x = h[0] + ox, y = h[1] + oy)
    stretch(e < 2 ? [x - a, y - c, x + a, y + c] : [x - c, y - a, x + c, y + a], e);
function pad(p) = [floor(p[0] / lego_pitch) * lego_pitch, floor(p[1] / lego_pitch) * lego_pitch,
                   ceil(p[2] / lego_pitch) * lego_pitch, ceil(p[3] / lego_pitch) * lego_pitch];
function keep(x, y) =
    len([for (h = unoq_holes) if (rect_dist(nut_stand(h), x, y) < pin_keep) 1]) == 0
    && len([for (b = unoq_bars) if (rect_dist([b[0] + ox, b[1] + oy, b[2] + ox, b[3] + oy], x, y) < pin_keep) 1]) == 0
    && len([for (h = unoq_holes) let(q = pad(pocket(h))) if (q[0] < x && x < q[2] && q[1] < y && y < q[3]) 1]) == 0;

difference() {
    union() {
        cube([W, H, t]);
        for (h = unoq_holes) {
            s = fastener == "nut" ? nut_stand(h)
                : [h[0] + ox - side / 2, h[1] + oy - side / 2, h[0] + ox + side / 2, h[1] + oy + side / 2];
            translate([s[0], s[1], t]) cube([s[2] - s[0], s[3] - s[1], stand_h]);
        }
    }
    for (i = [0 : nx - 1], j = [0 : ny - 1])
        if (keep((i + 0.5) * lego_pitch, (j + 0.5) * lego_pitch))
            through_hole((i + 0.5) * lego_pitch, (j + 0.5) * lego_pitch, lego_hole, t);
    for (h = unoq_holes) {
        // tap: a blind pilot down to the base top; nut: a clearance hole into the pocket
        translate([h[0] + ox, h[1] + oy, fastener == "nut" ? -1 : t]) cylinder(d = bore, h = t + stand_h + 2);
        if (fastener == "nut") {
            p = pocket(h);
            translate([p[0] - (p[0] == 0 ? 1 : 0), p[1] - (p[1] == 0 ? 1 : 0), -1])
                cube([p[2] - p[0] + (p[0] == 0 || p[2] == W ? 1 : 0), p[3] - p[1] + (p[1] == 0 || p[3] == H ? 1 : 0), t + 1]);
        }
    }
}

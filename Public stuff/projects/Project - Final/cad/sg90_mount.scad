// sg90_mount.scad - holds an SG90 micro servo; pins or bolts to a LEGO
// Technic grid (chassis_plate.stl, LEGO beams).
//
// The servo body drops through the rectangular pocket and its two tabs sit on
// the plate; the screws that came with the servo go through the tabs into the
// 2 mm pilot holes. Four 4.8 mm Technic holes (two each end, 3 pitches = 24 mm
// from the center) attach it with Technic pins or M4 bolts.
//
// 56 x 24 x 2.5 mm. Print flat, 0.2 mm layers, 100 % infill around the screw
// holes (or 4 walls). No supports.

include <jim_common.scad>

length    = 56;
width     = 24;
thickness = 2.5;
clearance = 0.4;    // added to the body size so the servo slides in

difference() {
    cube([length, width, thickness]);
    // pocket for the servo body
    translate([length / 2, width / 2, thickness / 2])
        cube([sg90_body_l + clearance, sg90_body_w + clearance, thickness + 2], center = true);
    // tab screw pilots
    for (s = [-1, 1])
        through_hole(length / 2 + s * sg90_screw_span / 2, width / 2, sg90_screw_d, thickness);
    // Technic holes at both ends
    for (s = [-1, 1], r = [-1, 1])
        through_hole(length / 2 + s * 3 * lego_pitch, width / 2 + r * lego_pitch / 2, lego_hole, thickness);
}

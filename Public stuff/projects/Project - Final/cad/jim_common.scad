// jim_common.scad - shared dimensions for jim's printable parts.
// Include with:  include <jim_common.scad>
//
// All units are millimeters. Sources:
//   LEGO Technic: 8 mm hole pitch, 4.8 mm pin hole, axle cross 4.8 x 1.8 mm.
//   SG90 micro servo datasheet: body 22.5 x 12.2 mm (x ~22.7 tall), mounting
//     tabs span 32.2 mm, tab holes ~2 mm, hole centers ~27.5 mm apart.
//   Yellow "TT" gear motor (DG01D / 1:48): gearbox 22.5 mm wide x 18.8 mm
//     thick, shaft 11.2 mm from the gearbox end. Mounting-hole positions vary
//     between makers (the 17.5 mm bolt spacing and 29 mm slot position are
//     datasheet guesses), so the mount uses slots; measure yours and edit
//     tt_slot_x / tt_slot_dy in tt_motor_mount.scad if they don't line up.
//
// make_stl.py renders the same parts without OpenSCAD and copies these
// numbers. If you change one here, change it there too.

$fn = 48;               // circle smoothness for OpenSCAD renders

lego_pitch   = 8.0;     // Technic hole spacing
lego_hole    = 4.8;     // Technic pin hole (prints a little small; 4.9-5.0 if pins are tight)
// Axle cross = LEGO's 4.8 x 1.8 + 0.2 mm clearance, plus whatever extra you gave
// lego_hole for your printer (4.8 -> 5.0 x 2.0; 5.0 -> 5.2 x 2.2). A smaller lego_hole
// never shrinks it below 5.0 x 2.0. stl.js does the same with hole_d.
axle_arm     = max(lego_hole, 4.8) + 0.2;     // axle cross length
axle_width   = max(lego_hole, 4.8) - 2.8;     // axle cross arm width (= 1.8 + 0.2 + extra)

sg90_body_l     = 22.5;
sg90_body_w     = 12.2;
sg90_tab_span   = 32.2;
sg90_screw_span = 27.5;
sg90_screw_d    = 2.0;  // pilot for the M2 self-tapping screws that come with the servo

tt_width     = 22.5;
tt_thick     = 18.8;
tt_shaft_x   = 11.2;    // shaft center from the gearbox end

// A through hole at (x, y) in a plate of thickness t (use inside difference()).
module through_hole(x, y, d, t) {
    translate([x, y, -1]) cylinder(d = d, h = t + 2);
}

// LEGO axle cross hole, centered at (x, y).
module axle_cross(x, y, t) {
    translate([x, y, t / 2]) {
        cube([axle_arm, axle_width, t + 2], center = true);
        cube([axle_width, axle_arm, t + 2], center = true);
    }
}

// Arduino UNO Q (jim), from remote/site/data/components.json components.unoq.
// Board frame: PCB bottom-left corner, USB-C on the x = 0 edge. [Verify] with calipers.
unoq_l       = 68.58;
unoq_w       = 53.34;
unoq_holes   = [[13.97, 2.54], [15.24, 50.80], [66.04, 7.62], [66.04, 35.56]];   // M3, 3.2 mm
unoq_bars    = [[10.18, 7.43, 13.19, 45.93], [57.05, 7.43, 60.05, 45.93]];     // x0, y0, x1, y1; 5 mm tall under the PCB
unoq_below   = 5.0;     // underside bars (the text says < 2 mm, the drawing 5 mm; 5 is safe)

// M3 fasteners into printed posts (decision D5)
m3_tap       = 2.6;     // self-tapping pilot (default)
m3_clear     = 3.4;     // clearance for a bolt + nut
m3_nut_pocket = [6.6, 5.8];   // nut slot: 6.6 along it (6.35 corners), 5.8 across (5.5 flats): it can't turn

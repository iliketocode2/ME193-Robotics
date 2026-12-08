// lego_servo_horn_adapter.scad - turns a servo horn into a LEGO Technic
// output: a 40 x 8 x 3.2 mm beam with an axle cross in the middle and Technic
// pin holes 16 mm (2 pitches) either side.
//
// Screw the servo's single-arm or cross horn to the beam through two of the
// four 1.5 mm pilots (7 mm and 10 mm from the center, the usual SG90 horn hole
// spacing) with the small horn screws, push the horn onto the servo, then put a
// short Technic axle in the cross hole from the top or pin LEGO beams to the
// end holes. Fit the horn's center screw before the axle.
//
// The axle cross is 5.0 x 2.0 mm at the standard lego_hole (4.8); it grows with
// lego_hole (see jim_common.scad), so one fit setting loosens pins and axles together.
//
// Print flat, 0.15 mm layers, 100 % infill (it's tiny and takes torque).

include <jim_common.scad>

length    = 40;
width     = 8;
thickness = 3.2;
pilot_d   = 1.5;

difference() {
    cube([length, width, thickness]);
    axle_cross(length / 2, width / 2, thickness);
    for (s = [-1, 1]) {
        through_hole(length / 2 + s * 2 * lego_pitch, width / 2, lego_hole, thickness);
        for (dx = [7, 10])
            through_hole(length / 2 + s * dx, width / 2, pilot_d, thickness);
    }
}

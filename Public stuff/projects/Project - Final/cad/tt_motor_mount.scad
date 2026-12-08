// tt_motor_mount.scad - L-bracket for a yellow TT gear motor.
//
// The base (40 x 16 mm) pins or bolts to chassis_plate.stl through three
// Technic holes. The motor bolts to the OUTER face of the wall with two M3 x 25
// bolts through its gearbox; the shaft boss pokes through the 7 mm hole and the
// wheel goes on the shaft's other end, outside the robot. Print two, one per
// side (the part is symmetric enough to use on either side).
//
// The mounting holes are slots (6 mm long) because TT motors from different
// makers put their holes in slightly different places. If yours still don't
// line up, measure from the gearbox end (the end nearest the shaft) and edit
// tt_slot_x / tt_slot_dy.
//
// The shaft axis is 16.5 mm above the base underside so the head or nut of the
// lower bolt (up to 6.35 mm across a nut's corners) clears the 3 mm base by at
// least 0.8 mm for any tt_slot_dy from 7 to 9.5.
//
// 40 x 16 x 30 mm. Print standing on the base, 0.2 mm layers, 4 walls,
// 30 % infill. No supports.

include <jim_common.scad>

length     = 40;
base_w     = 16;
thickness  = 3;
wall_h     = 30;
axis_h     = 16.5;                       // shaft height above the base underside (bolt heads clear the base)
shaft_hole = 7;                          // clearance for the gearbox shaft boss
tt_slot_x  = 29;                         // slot center from the gearbox end
tt_slot_dy = 17.5 / 2;                   // slots above / below the shaft axis (7-9.5; measure your motor)
slot_w     = 3.4;                        // M3 clearance
slot_l     = 6;

// base
difference() {
    cube([length, base_w, thickness]);
    for (k = [0 : 2])
        through_hole(12 + k * lego_pitch, base_w / 2 + 2, lego_hole, thickness);
}

// wall (in the XZ plane at y = 0..thickness)
difference() {
    cube([length, thickness, wall_h]);
    translate([tt_shaft_x, -1, axis_h]) rotate([-90, 0, 0]) cylinder(d = shaft_hole, h = thickness + 2);
    for (s = [-1, 1])
        translate([tt_slot_x, thickness / 2, axis_h + s * tt_slot_dy])
            cube([slot_l, thickness + 2, slot_w], center = true);
}

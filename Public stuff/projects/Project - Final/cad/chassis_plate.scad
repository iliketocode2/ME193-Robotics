// chassis_plate.scad - a flat robot base with a LEGO Technic hole grid.
//
// 12 x 8 holes on the 8 mm Technic pitch: 96 x 64 x 3.2 mm. LEGO motors,
// beams and wheels pin straight on; the 4.8 mm holes also take M4 bolts,
// which is how tt_motor_mount.stl and sg90_mount.stl attach (or use Technic
// pins: both mounts have Technic holes on the same pitch).
//
// Print flat, 0.2 mm layers, 3 walls, 20 % infill, PLA or PETG. No supports.

include <jim_common.scad>

holes_x   = 12;     // holes along the length
holes_y   = 8;      // holes across
thickness = 3.2;

difference() {
    cube([holes_x * lego_pitch, holes_y * lego_pitch, thickness]);
    for (i = [0 : holes_x - 1], j = [0 : holes_y - 1])
        through_hole((i + 0.5) * lego_pitch, (j + 0.5) * lego_pitch, lego_hole, thickness);
}

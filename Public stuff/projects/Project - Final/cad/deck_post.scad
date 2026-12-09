// deck_post.scad - a column that holds jim's tray above the chassis plate.
//
// 7.8 x 7.8 mm (inside one 8 mm grid cell), 8 mm per pitch tall (default 4
// pitches = 32 mm, so the tray's underside clears an L298N at 27 mm and the TT
// mount walls at 30 mm), with a Technic pin bore straight through: one pin
// goes into the chassis plate, one into the tray. 7.8 keeps a 1.25 mm wall
// around the bore even with 5.2 mm pin holes. Print 4, standing up, PETG,
// 0.2 mm layers, 100 % infill, no supports.

include <jim_common.scad>

pitches = 4;            // 2-6 (components.json defaults.deck_posts_pitches)
side = 7.8;

difference() {
    cube([side, side, lego_pitch * pitches]);
    translate([side / 2, side / 2, -1]) cylinder(d = lego_hole, h = lego_pitch * pitches + 2);
}

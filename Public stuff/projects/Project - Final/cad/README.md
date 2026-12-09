# cad: parts jim tells you to print

When jim makes a build plan ("how do I build a robot that turns?"), it lists
which of these to print, **sized for that plan**. Each part in the plan carries
`params` (below), and the Jim Remote page makes the STL on the phone with
[remote/site/stl.js](../remote/site/stl.js), a port of `make_stl.py`. Under each
part the page shows its size and has **Share / Save** (the iOS share sheet:
Save to Files, AirDrop, a slicer app) and **Download** buttons. The standard-size
STLs in [remote/site/cad/](../remote/site/cad) are still linked as a fallback.

## Sizes jim picks

| Part | Params (default) | Range | jim picks |
|---|---|---|---|
| `chassis_plate` | `nx` (12), `ny` (8) holes | 4-14 x 3-10 | every car (DC or LEGO) gets 14 x 10, the smallest plate that carries two motors, the driver, the battery, the small power bank and jim's tray on 4 deck posts (`defaults.min_car_plate`); a smaller size you ask for is enlarged and the plan says why. A servo or IMU base uses its own layout (14 x 8 for a servo, 12 x 8 for the IMU) and never goes below jim's tray, 9 x 7 |
| `sg90_mount` | `servo` (`sg90`) | `sg90`, `mg90s`, `mg996r` | from your servo's name ("MG996R servo"); the MG996R mount is 88 x 31.5 mm with four 3.4 mm clearance holes for M3 bolts and nuts, so measure yours first |
| `tt_motor_mount` | `slot_dy` (8.75 = half the bolt spacing) | 7-9.5 mm, 0.25 steps (wider and the lower slot runs into the base) | "my motor's holes are 18 mm apart" gives 9 |
| `lego_servo_horn_adapter` | `arm_pitches` (2) | 2-6 | 5 (an 88 mm arm) to wave, 3 to point at an angle |
| `unoq_tray` | `fastener` (`tap`) | `tap`, `nut` | `tap` (M3 self-tapping screws into 2.6 mm pilots); `nut` gives 3.4 mm holes and a side-load nut slot under each standoff |
| `deck_post` | `pitches` (4) | 2-6 | from the plan's layout (`layouts.<key>.deck_pitches`): 4 (32 mm) on most cars, 2-3 with a low LiPo; 2 under an SG90 / MG90S servo mount; print 4 |
| all of them | `hole_d` (4.8 mm) | 4.6-5.2 | 5.0 if you say the pins are too tight, 4.7 if they're loose |

`unoq_app/python/build_plans.py` (`PART_LIMITS`, `_stl`) keeps a copy of
`stl.js`'s `LIMITS`; `tests/test_build_plans.py` checks the two match.
`node tests/test_stl.mjs` checks that the defaults reproduce the standard files
triangle for triangle, and that every value in every range makes a closed,
correctly sized part.

| Part | Size (mm) | What it's for |
|---|---|---|
| `chassis_plate` | 96 x 64 x 3.2 | Robot base: 12 x 8 grid of 4.8 mm holes on the 8 mm LEGO Technic pitch. LEGO motors, beams and wheels pin on; the mounts below pin or bolt (M4) on. |
| `sg90_mount` | 56 x 24 x 2.5 | Holds an SG90 micro servo: the body drops through a 22.9 x 12.6 mm pocket, the tabs screw into 2 mm pilots 27.5 mm apart, and four Technic holes attach it to LEGO or the chassis plate. |
| `tt_motor_mount` | 40 x 16 x 30 | L-bracket for a yellow TT gear motor. The base pins to the chassis; the motor bolts to the wall's outer face with two M3 x 30 bolts through 6 mm slots (TT motors from different makers put their holes in slightly different places). The shaft sits 16.5 mm above the base underside so the lower bolt's head or nut clears the base by at least 0.8 mm at every `slot_dy`. |
| `lego_servo_horn_adapter` | 40 x 8 x 3.2 | A short beam you screw to a servo horn (1.5 mm pilots at 7 and 10 mm from the center). LEGO axle cross in the middle (5.0 x 2.0 mm, LEGO's 4.8 x 1.8 plus 0.2 mm; it grows with `hole_d`), Technic pin holes 16 mm either side. |
| `unoq_tray` | 72 x 56 x 13.2 | jim's tray: a 9 x 7 Technic plate (holes at the chassis plate's offsets, so they stack) with four 10 mm standoffs on the UNO Q's M3 holes. The board sits centered, 13.2 mm above the tray's underside, so its 5 mm underside bars clear the base by 5 mm. The USB-C edge (-x) and Qwiic edge (+x) are open, and nothing covers the LED matrix. Pin holes under a standoff or a bar are left out (46 of 63 remain). With `fastener: nut`, each standoff gets a nut slot 5.8 mm wide (the nut's flats, so it can't turn) that runs out through the nearest tray edge, and the standoff reaches that edge to roof it. A closed pocket there would leave a wall under 1.2 mm. Slide the nut in from the side; the bolt pulls it up. Deck posts go in tray grid cells (0,0), (7,0), (0,6), (7,6) (the wide set) or (0,1), (6,1), (0,5), (6,5) (the narrow set, span 48 x 32). Cells (8,0) and (8,1) sit under standoff 3. `printed.unoq_tray.fit` in `components.json` lists these numbers for the layout code, which may choose other kept holes. |
| `deck_post` | 7.8 x 7.8 x 32 | A column with a Technic pin bore straight through, 7.8 mm square so the wall stays at least 1.2 mm even with 5.2 mm holes. A pin goes into the chassis plate below and one into the tray above, so the tray's underside sits 8 mm x `pitches` over the plate. |

## Print settings

PLA or PETG, 0.2 mm layers (0.15 mm for the horn adapter), 3-4 walls, 20-30 %
infill (100 % for the horn adapter, it's small and takes torque). Every part
prints flat on the bed with no supports; print `tt_motor_mount` standing on its
base. Printed holes come out a little small: if Technic pins are too tight,
raise `hole_d` (the page and build plans; `lego_hole` in the .scad files) to
4.9-5.0 mm. The axle cross in the horn adapter grows by the same amount. Technic
pins in a 3.2 mm plate hold by friction only (a LEGO beam is 7.2 mm thick), so
expect them to pull out more easily than in real LEGO.

## Files

- `*.scad` are the parametric source for the **default sizes only**, with every
  dimension named and commented in `jim_common.scad` (LEGO pitch and hole, SG90
  and TT motor datasheet sizes). Open them in OpenSCAD to change a size and
  export a new STL. They don't read a build plan's `params`: the MG90S and
  MG996R servo mounts, longer arms (`arm_pitches`), other plate sizes (`nx` /
  `ny`) and non-default `hole_d` exist only in `remote/site/stl.js`, which makes
  them on the phone. (You can hand-edit `holes_x` / `holes_y` or `lego_hole`,
  but nothing checks those edits; there is no MG90S, MG996R or longer-arm
  .scad.)
- `make_stl.py` renders the same six default parts without OpenSCAD (OpenSCAD isn't
  installed on the laptop). It's pure Python plus numpy: each part is one or
  more flat slabs (a rectangle minus round holes and rectangular cut-outs),
  each written as a closed shell. Overlapping slabs stay separate shells, and
  slicers merge them. It copies its numbers from the .scad files, so if you
  change one, change the other. Run it with:

  ```
  my_env/Scripts/python "Public stuff/projects/Project - Final/cad/make_stl.py"
  ```

  It prints one line per part (triangles, bounding box, volume, file size, and
  whether every shell is closed) and exits non-zero if a box size is off, a
  shell has holes in it, or a file is over 500 KB. The 500 KB cap covers only
  these standard files (the 12 x 8 default plate is the biggest standard file); a
  car plan's 14 x 10 plate, which the phone makes, is about 675 KB, and `tests/test_stl.mjs` caps that
  at 700 KB.

The TT motor hole positions are the least certain numbers here: the 17.5 mm
bolt spacing and the slot position (29 mm from the gearbox end) are datasheet
guesses, not measured from a motor. The slots allow about 1.3 mm of play;
measure your motor and edit `tt_slot_x` / `tt_slot_dy` (or ask jim for the
spacing, `slot_dy` = half of it) if it still doesn't fit.

# cad: parts jim tells you to print

When jim makes a build plan ("how do I build a robot that turns?"), it lists
which of these to print. The rendered STLs live in
[remote/site/cad/](../remote/site/cad), so the Jim Remote page can link to them.

| Part | Size (mm) | What it's for |
|---|---|---|
| `chassis_plate` | 96 x 64 x 3.2 | Robot base: 12 x 8 grid of 4.8 mm holes on the 8 mm LEGO Technic pitch. LEGO motors, beams and wheels pin on; the mounts below pin or bolt (M4) on. |
| `sg90_mount` | 56 x 24 x 2.5 | Holds an SG90 micro servo: the body drops through a 22.9 x 12.6 mm pocket, the tabs screw into 2 mm pilots 27.5 mm apart, and four Technic holes attach it to LEGO or the chassis plate. |
| `tt_motor_mount` | 40 x 16 x 27 | L-bracket for a yellow TT gear motor. The base pins to the chassis; the motor bolts to the wall's outer face with two M3 x 25 bolts through 6 mm slots (TT motors from different makers put their holes in slightly different places). |
| `lego_servo_horn_adapter` | 40 x 8 x 3.2 | A short beam you screw to a servo horn (1.5 mm pilots at 7 and 10 mm from the centre). LEGO axle cross in the middle, Technic pin holes 16 mm either side. |

## Print settings

PLA or PETG, 0.2 mm layers (0.15 mm for the horn adapter), 3-4 walls, 20-30 %
infill (100 % for the horn adapter, it's small and takes torque). Every part
prints flat on the bed with no supports; print `tt_motor_mount` standing on its
base. Printed holes come out a little small: if Technic pins are too tight,
raise `lego_hole` to 4.9-5.0 mm.

## Files

- `*.scad` are the parametric source, with every dimension named and commented
  in `jim_common.scad` (LEGO pitch and hole, SG90 and TT motor datasheet sizes).
  Open them in OpenSCAD to change a size and export a new STL.
- `make_stl.py` renders the same four parts without OpenSCAD (OpenSCAD isn't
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
  shell has holes in it, or a file is over 500 KB.

The TT motor hole positions are the least certain numbers here. The slots
allow about 1.3 mm of play; measure your motor and edit `tt_slot_x` /
`tt_slot_dy` if it still doesn't fit.

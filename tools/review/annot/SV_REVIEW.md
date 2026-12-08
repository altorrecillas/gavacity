# Street View review: game render vs Street View, pose by pose

Goal: the game map of Gavà must match the town as it is today, facade by facade. You compare each game render with
the Street View (SV) photo taken from the same spot, same heading and same field of view, find the facades that are
clearly wrong, and write corrections ("patches") for their facade sheets. You also note other errors for the map
builder. SV is a visual reference only: never copy SV pixels anywhere.

Working directory for all commands: /media/alejandro/WDBLACK4T/GavaNite/tools/review
Python: `PYTHONPATH=pylibs python3 ...`

## Inputs

- Your pose ids (given in your task) all look like `079_carrer_de_sant_joan__02`: street number, street, view index.
- Review sheets: `PYTHONPATH=pylibs python3 scripts/tour_sheet.py <street prefix> 2` writes
  `tour/review/<prefix>_<k>.jpg`: one row per pose, GAME on the LEFT (800x500), SV on the RIGHT (scaled to
  800x500). The SV panel shows the address and the photo date (e.g. "jul 2024").
- Facade field definitions: /media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild/FACADES.md
  (read it once: wall/mat/base/base_mat/base_h, ground and upper letters, shut/shut_type, frame, door_col,
  balc/rail/rail_col, signs, yard_wall..., floors).
- Which parcel a facade belongs to: `PYTHONPATH=pylibs python3 scripts/ray_parcel.py <pose id> <x> [x ...]`, where
  x is the pixel column (0-799) of that facade in the GAME frame (the left half of the sheet; same x). It prints
  the distance, the cadastral parcel ref(s) hit and the current sheet values of that parcel. Use two or three x
  values across one facade to be sure; take the ref that is consistent.

## What to compare, per facade (nearest first, then the ones further away that are still clearly visible)

1. Wall finish: colour and material (render, brick, stone, tiles, concrete). Judge the paint as it would look in
   sun: a wall in shade looks darker and bluer in the photo; do not "darken" a sheet because of shade.
2. Ground floor cladding (base, base_mat, base_h; 3.0 = whole ground floor).
3. Ground floor openings (ground letters): shop window vs roller shutter vs garage vs door vs plain wall. Shops change
   over the years: the SV photo (2019 or newer) is the truth for today. Shop sign colours (signs).
4. Upper floors: number of floors (floors), balconies (balc, rail, rail_col), shutters (shut colour, shut_type),
   window frames (frame), laundry screens / lattice (J), the window rhythm (upper letters, one per bay).
5. Front yard walls and fences (yard_wall, yard_wall_col, yard_wall_h, fence).

## When to write a patch

Only for a clear, certain difference that a person would notice, seen on a facade that is not hidden by trees,
vans or scaffolding, and only for fields you can see. Typical: wrong wall colour family (white vs ochre vs pink
vs brick), brick shown as render or the reverse, ground floor cladding missing, shops where SV shows garages,
wrong floor count, missing balconies, wrong shutter colour. Do not patch for lighting, for small hue shifts, for
details too small to matter at street distance, or when unsure which parcel the facade belongs to.

If the SV photo is older than the facade sheet would suggest (e.g. SV 2015 while the sheet describes a newer
building), do not patch; mention it in your report.

Patch format: one JSON line per parcel, appended to the patch file named in your task:

    {"ref": "6533404DF1763D", "patch": true, "wall": "#ECEAE4", "base": "#B39A78", "base_mat": "stone", "base_h": 0.9, "notes": "SV jul 2026 190_carrer_de_l_angel__00: repainted white, tan stone plinth"}

Only the changed fields, plus `ref`, `"patch": true` and a short `notes` with the SV date and pose id. Colours as
#RRGGBB. Letters strings (ground, upper) must keep their meaning from FACADES.md: when you change `ground`, write
the full new string for that facade. Never rewrite or delete existing lines in any file.

## Report other errors (not facade sheets)

Append to the report file named in your task, one line each, `pose id | x | what is wrong`, for:
- missing or extra buildings, wrong building height or roof shape, a building where SV shows a gap or a plot;
- street geometry: road/pavement width, missing pedestrian crossings, curbs, parking bays, medians;
- walls and fences along the street, plaza furniture, missing landmarks (fountains, kiosks, monuments);
- trees: missing/extra, clearly wrong species or size (palm vs pine vs plane), but not their exact look;
- anything else that makes the place unrecognisable.
Skip cars, people, sky, lighting, and the general look of trees/asphalt (handled globally).

## Order of work

Street by street, in the order given. For each street: build its review sheet(s), view them, check every facade,
run ray_parcel for each facade you want to patch, append patches and report lines, then go to the next street.
Append after every street so nothing is lost. At the end, report: poses reviewed, patches written, report lines.

# tools/review: street-by-street QA tools (never shipped with the game)

These are the helper scripts used to compare the game with Street View (SV) and to write the facade sheets. They
lived in a tmpfs scratchpad and were lost on a reboot (2026-12-08); `replay_from_transcript.py` rebuilt them by
replaying every edit recorded in the Claude conversation transcript. They are kept here, in the project, from now on.

Street View and the Catastro facade photos are visual references only: the captures and photos stay in local
caches, never in this repository or in the game.

## Layout (a working copy is expected in a scratch directory with this structure)

- `scripts/` Python helpers. Main ones:
  - `tour_poses.py`: game poses from the captured SV panoramas (`tour/sv/index.jsonl` → `tour/game_poses.json`).
    The Maps viewer's fov is vertical; it is converted to the horizontal fov that `tour.mjs` takes. One pose per
    id (last capture wins; a street pano beats a user photosphere).
  - `tour_sheet.py <street prefix> [rows]`: side-by-side sheets, game left / SV right → `tour/review/`.
  - `ray_parcel.py <pose id> <x> [...]`: which building / cadastral parcel a pixel column of a game render looks
    at, with its current facade sheet.
  - `topdown.py <pose id> [R]`: 10 cm ortho around a pose with building footprints, curbs and the camera.
  - `annot_prep.py`: contact sheets of 6 Catastro facade photos (`annot/sheets/sNNNN.jpg` + `annot/manifest.json`)
    for every parcel that has no facade sheet yet, centre of Gavà first. It skips refs already in
    `/media/alejandro/WDBLACK4T/GavaNite/cache/raw/fachadas/sheets/*.jsonl`, so re-running it renumbers the remaining work from s0000:
    name the new output files with a new prefix (e.g. `c_s0000.jsonl`) so they do not collide with the `b_*` ones.
  - `lm_frame.py`, `lm_pair.py`, `landmark_poses.py`: landmark modelling (nDSM in a landmark frame, SV pairs).
  - `glslcheck.py`, `glslcheck_walls.py`: compile-check the facade / wall shaders.
  - `svpause.sh stop|cont`: pause or resume the SV capture (it competes with renders for CPU).
  - `street_objects_qa.py [x z r]`: every parked car and bin container (and the poles, benches, shelters) of the
    packs against the game's curbs, the carriageway left free, crossings, buildings and each other; counts per
    problem and `tour/objects_qa.json`. `objects_sheet.py "<problem>" [n] [R] [seed]` draws flagged ones over the
    10 cm ortho (`QA_FILE=` another list, e.g. one made from `cache/raw/_cache/cars_dropped.pkl`, which the cars
    step writes with every car it leaves out and why). `objects_poses.py out.json name:x,z ...` makes street-level
    and aerial poses at given spots. `ortho_cars_veg.py`: 2022 LiDAR heights and colour under the photo's cars.
    2026-12-11, global pass: cars flagged 2977 of 15979 → 232 of 12526, containers 259 of 841 → 9 of 658 (what
    remains is mostly the checker's own curb tangent at corners and a few lots).
- `shot/` Node (puppeteer-core 23, system Chromium, swiftshader): `tour.mjs <poses.json> <outdir>` renders game
  views (needs the game served at http://127.0.0.1:8123, e.g. `python3 -m http.server 8123` in the project root;
  `EXTRA='&shade=1.1,1,0.9'` appends URL parameters); `sv_tour.mjs <poses.json> <outdir>` captures the SV
  reference views (resumable, rejects black frames); `npm install` here first.
- `annot/`: `INSTRUCTIONS.md` (facade sheet rules for annotation agents), `SV_REVIEW.md` (rules for SV review
  agents: compare renders with SV, patch facade sheets), `prompt_template.txt`, `progress.md` (batch log).
- `marks/`: lighting / white-balance variant poses used for calibration.

## Paths on this machine (moved here on 2026-12-08)

The scripts use absolute paths. On the current machine (`mx`, 192.168.1.15) they are:
- working directory: `/media/alejandro/WDBLACK4T/GavaNite/tools/review` (this folder: `scripts/`, `shot/`,
  `annot/` live here; `tour/`, `sv/`, `landmarks/`, `props_build/`, `annot/sheets/` are created here and are
  git-ignored because they hold Street View captures and Catastro photos). Run the scripts from this folder.
- project: `/media/alejandro/WDBLACK4T/GavaNite`,
- data cache: `/media/alejandro/WDBLACK4T/GavaNite/cache` (git-ignored; raw data in `raw/`). The disk is exFAT,
  which has no symlinks: `catastro/`, `dem/`, `ortho/`, `osm/` are real folders inside `raw/` (on the original
  machine they sat next to `raw/` and were linked into it).

Before the move the paths were `/tmp/claude-1000/s/887349882969/scratchpad` (scratch),
`/home/alejandro/Dropbox/ServerDebianIA/Webs/JuegosHTML/GavaNite` (project) and `/home/alejandro/.cache/gavanite`
(cache); `replay_from_transcript.py` still uses them because it reads the old transcript.

Python libs for the map build and these scripts are in `/media/alejandro/WDBLACK4T/GavaNite/tools/pylibs`
(`pip install --target` of pyproj shapely scipy tifffile pyshp numpy pillow): run with
`PYTHONPATH=/media/alejandro/WDBLACK4T/GavaNite/tools/pylibs` (the scripts' own `sys.path.insert(0, 'pylibs')` is
then unused). Node and Blender are in `tools/node` and `tools/blender-5.3.0` (also git-ignored).

## State when the tools were rescued (2026-12-08)

- Facade sheets: `cache/raw/fachadas/sheets/` holds 35 files / 3804 lines. Batches s0000–s0584 are
  complete. Three were cut by the reboot: `b_s0585.jsonl` (114 lines, last ref 7042115DF1764D),
  `b_s0605.jsonl` (96, last 7142818DF1774A), `b_s0625.jsonl` (66, last 6844208DF1764D). The old manifest was
  lost: re-run `annot_prep.py` (it leaves out every ref already described) and continue with the new sheets.
- Street View captures (`tour/sv`, ~800, and `landmarks/sv`, 45) were lost with the scratchpad: re-capture with
  `sv_tour.mjs` from `tour/poses.json` (regenerate it with `streets_inventory.py`; it was also lost).
- Review log and global to-do list: `tools/mapbuild/review/streets.md`.

## Photometric calibration and debugging (2026-12-08)

- `scripts/calib.py <game dir> [mask dir]`: medians over all poses of ground luminance percentiles, sky (mean /
  zenith / horizon), tree colour and shade / sun chroma, Street View vs game. Masks come from
  `EXTRA='&mask=sky' node shot/tour.mjs tour/game_poses.json tour/mask` (sky magenta, leaves green).
- `scripts/sweep.sh tour/sweep_poses.json name1 'EXTRA1' name2 'EXTRA2' ...`: renders a pose subset once per URL
  variant into tour/ab/<name> and prints calib.py for each. Overrides understood by the game:
  `&atmo=k:v,...` (Atmosphere options: turbidity, rayleigh, mie, mieG, clouds, skyBright, domeBright, skySat,
  skyHor:r/g/b, envIntensity, hemiGain, wb:r/g/b, exposure) and `&leaf=r/g/b,shadowFloor,skyFill,transmission`.
- `scripts/ab_sheet.py out.jpg <prefix | @list.json> dirA [dirB ...]`: side-by-side sheets with the SV column; the
  list may hold pose ids or pose objects.
- `shot/probe.mjs <poses.json> <pose id> x,y ...`: ray-casts pixels of a tour pose and prints the mesh, point and
  triangle hit (found the 45 m gable of piece 22594 and the LiDAR 'island' shrubs at Sant Joan).
- Full tour after the 2026-12-08 calibration (565 poses): lum p10/p25/p50/p75/p90 SV 69/103/139/163/182, game
  87/115/142/164/186; sky SV 154/178/210, game 145/175/207.

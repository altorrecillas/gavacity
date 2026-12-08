# Street review log

Status: `pending` (not compared yet), `reviewed` (differences listed), `fixed` (differences fixed and re-checked).

## Global issues (affect every street)

- [ ] **Trees pass, in progress (2026-12-08):** leaf cards now face the camera (trees.js vertex shader, aCen/aCard attributes from treeGen.js), leaf specular cut, clump self-shade + contrast curve + cool shade / warm sun hue, lobed broad-leaf sprig texture, bark x1.2 (was 1.7). v2 render (scratchpad dbg/trees2) better than v1 but crown a bit sparse: v3 code (broad-leaf cards x1.25, limbs inside crowns x0.55) written, NOT yet rendered. Next: render dbg/trees2.json again and compare with SV.
- [ ] **Paving colour from the ortho (2026-12-08):** single-level platforms (sidewalk kind 5) and panot sidewalks use fixed grey/brown tones in streets.js; Sant Nicasi's platform is reddish-mauve pavers with beige sides (ortho and SV agree). Give the sidewalk triangles a per-vertex tint from the ortho (sunlit-percentile colour per 8 m block, like asphalt_colour), centred on each material's calibrated albedo.
- [ ] **Shade warmth (2026-12-08):** over 67 pose pairs, shaded pixels in SV have chroma (1.124, 1.009, 0.867) vs game (1.037, 1.028, 0.935); luminance distribution matches (p10..p90 SV 48/83/124/162/199, game 67/94/128/167/195). Added Atmosphere shadeTint (env sky + hemisphere gain, URL `shade=r,g,b`); calibrating.
- [ ] **Sky brightness (2026-12-08):** with true FOV, on 9 poses the game sky averages (125,167,211) vs SV (147,180,220); looking away from the sun (Tresols, heading ~N) the game zenith is far deeper (64,125,190 vs 127,167,227). Recalibrate turbidity / skyBright on the whole re-rendered tour (sky.js), not on two streets.
- [ ] **Tour pose duplicates (2026-12-08):** a pose captured twice (photosphere first, street pano later) gave two game poses; tour_poses.py now keeps one per id (last capture, street pano over photosphere).
- [x] **Street View capture (2026-12-08):** from 23:55 on 12-07 the long-running capture browser lost its WebGL context and saved 198 black frames as done. sv_tour.mjs now checks every frame (black JPEG < 40 KB → retry, fresh browser, else not recorded) and restarts the browser every 30 shots; the 198 poses are being captured again.
- [x] **Comparison FOV (2026-12-08):** the Maps viewer's `fov` (the `y` value in its URL) is the VERTICAL field of view; game renders used it as horizontal, so every game frame was magnified ×1.59 against its Street View photo. tour_poses.py now converts it (80° vertical → 106.3° horizontal at 16:10). All street comparisons logged before this date must be re-rendered and re-checked.

- [ ] Facades: generic styles → per-parcel facade sheets (FACADES.md). Shader + build done; sheets being written from the Catastro photos.
- [ ] C-32 asphalt polygon covers verges and median.
- [ ] Pavements / plazas too light in places (Joan Carles I).
- [ ] C-32 interchanges: the ortho marking detector draws bridge edges, guard rails and verge edges as lines (follows from the asphalt polygon above).
- [x] Stone cladding finish looked like grey cinder blocks → 60 × 40 cm stacked slabs with fine speckle (buildingMaterials.js `finish` m == 2).
- [x] Front-yard walls: random material → from the parcel's facade sheet (`yard_wall`, `yard_wall_col`, `fence`), with an iron / mesh / panel fence on top; rubble stone redrawn as irregular Voronoi stones.
- [x] Street-tree species was a hash of the street name (palms on Sant Joan); now plane / broadleaf by default, palms only on the seafront, trees inside Catastro blocks (yards, schools) are never street trees; per-street species seen on Street View go to `review/street_trees.json`.
- [x] Ortho markings: the sunlit flanks of cars parked against the curb were taken for dashed lines (the car merged with the pavement and was not found as a vehicle); a carriageway-only car pass now removes paint hugging a car (marks.py `HUG_FILTER`).
- [ ] Yellow curb paint (no-parking) visible on the ortho is often not detected.
- [ ] Parked cars: LiDAR 2022 positions only; Street View 2026 shows full rows on most streets.
- [x] Gable-end walls stood 0.35 m out from the facade (in the plane of the roof overhang); now a pentagon in the wall plane that meets the roof underside.
- [ ] Landmarks (tools/mapbuild/landmarks.json): L01 Sant Pere modelled part by part (LiDAR + SV), iterating; next L02 Ajuntament (sheet OK, check render), L03 Torre Lluch museum, L07 Torre American Lake (pink villa, crenellated tower), L08 Santa Teresa (white, cylindrical apse), L09 Mercagavà (brown brick, curved corner, big lettering).
- [ ] Shop / building signage with real text (Mercagavà, Mercadona, pharmacies, bars): canvas-drawn text decals; needed for recognisability.
- [ ] **Trees (major):** crowns too small, pale and see-through (few leaf cards, far LOD = 5 crossing cards), trunks whitish (bark ×1.7); Street View shows dense dark-green crowns (orange trees on Sant Pere's north square, big leafy trees on Carrer de la Rectoria). Needs a dedicated pass: real species shapes, dense crowns, bark tones, compared on tree-lined streets.
- [x] Brick / stone / tile / block joints aliased into moiré bands at 8–20 m; now box-filtered (exact pixel coverage) in buildingMaterials.js and streets.js.
- [x] Garden-wall vertices without a LiDAR height took the 1.6 m default next to measured 0.5 m ones (white wedge at Sant Pere); now interpolated from measured neighbours.
- [ ] Plaza furniture: playgrounds (Sant Pere north square: red slides), café terraces (umbrellas, tables), benches, rubble retaining walls.

## Streets

| street | status | notes |
|---|---|---|
| Avinguda de Joan Carles I | reviewed | lighting calibrated; vegetation bank density, parked cars left side pending |
| Rambla de Pompeu Fabra | reviewed | school facade (red band), yard behind left wall changed after 2020 |
| Carrer de Sant Joan | reviewed | school boundary: brown rubble-stone wall + iron fence, leafy trees (fixed via sheet patch); 26: ground floor beige render in 2026 (patched); false dashed lines beside parked cars (fixed); car body looks raised off the road (checking) |
| Carrer de Sant Joan (re-check, true FOV, 2026-12-08) | ok | 4 poses: corner with Santa Teresa (school glass front, crossing), 48 (pink house, salmon band), 26 (brick + balconies, rubble wall + fence, tree), 11 (ochre house, beige row). Geometry and colours match. Left: crown look (tree pass), yellow curb paint |
| Carrer de l'Àngel (true FOV) | ok | 4: white house with brick plinth shows beige-green (facade sheet to check); 11 (2015 SV): rubble wall + fence + trees, pink/white houses with red shutters match |
| Carrer Tresols (true FOV) | ok | 90: building under scaffolding in 2026 SV; 60: left house beige render + wooden door in SV, game white (check sheet); brick block with glass balconies matches |

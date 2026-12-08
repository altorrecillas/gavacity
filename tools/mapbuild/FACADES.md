# Facade sheets ("fichas de fachada")

Every parcel of Gavà gets a facade sheet that tells the facade shader how its street front really looks:
colours, materials, the window / balcony layout of the upper floors and the shops, doors and garages of the
ground floor. Sheets are written by looking at the parcel's Catastro facade photo (private cache
`/media/alejandro/WDBLACK4T/GavaNite/cache/raw/fachadas/<ref>.jpg`, never shipped) and, where it changed since 2015, at Street View
(visual reference only). Only the sheet (numbers and codes) goes into the game.

Sheets live in `/media/alejandro/WDBLACK4T/GavaNite/cache/raw/fachadas/sheets/*.jsonl`, one JSON object per line. A later line for the
same `ref` replaces an earlier one, so corrections are appended (e.g. `sheets/zz_sv_fixes.jsonl`).

## Fields

```json
{"ref": "6533423DF1763D", "ok": true, "kind": "block", "floors": 4,
 "wall": "#B0583E", "mat": "brick", "wall2": "#D8C6A2", "wall2_mat": "render", "wall2_at": "ground",
 "base": "#8E8A85", "base_mat": "stone", "base_h": 0.9,
 "upper": "BWB", "top": "", "ground": "GPG",
 "balc": "individual", "rail": "iron", "rail_col": "#F2F2F0",
 "shut": "#E8E4DA", "shut_type": "roller", "frame": "#E6E6E4",
 "awn": "#2F7D5B", "signs": [], "cornice": false, "attic": false,
 "win_w": 0.45, "notes": "white wrought-iron curved railings, green awnings"}
```

| field | meaning |
|---|---|
| `ref` | 14-character Catastro parcel reference (the photo file name) |
| `ok` | `false` when the photo shows no usable facade (trees, empty plot, wrong building); then only `ref`, `ok` and `notes` are needed |
| `kind` | `block` (flats), `house` (terraced / town house), `villa` (detached), `industrial`, `commercial`, `public` (school, civic, sports), `church`, `other` |
| `floors` | floors visible on the main facade, ground floor included |
| `wall`, `mat` | main wall colour (as it would look in soft daylight, not in deep shade) and material: `render` (painted plaster), `brick` (exposed brick), `stone`, `tile` (ceramic cladding / gresite), `concrete`, `metal` (sandwich / sheet panels), `glass` (curtain wall), `corrugated` |
| `wall2`, `wall2_mat`, `wall2_at` | second finish and where it is: `none`, `ground` (ground floor only), `top` (top floor), `upper` (every floor above the ground floor), `frames` (window surrounds), `strips` (vertical strips between bays), `bands` (horizontal band at each slab), `balconies` (balcony fronts and slab edges), `corners` (pilasters at the ends of walls over 2.5 m: not on every step of a stepped front), `alternate` (every other bay) |
| `base`, `base_mat`, `base_h` | plinth (zócalo) colour, material (`stone`, `tile`, `render`, `brick`, `none`) and height in metres (0 = none; 3.0 = the whole ground floor clad, whatever its height) |
| `upper` | the upper floors' bays from left to right, one letter per window column (its length is the number of bays) |
| `top` | the top floor's bays when it differs (attic, terrace), else empty |
| `ground` | the ground floor from left to right, one letter per opening / shop |
| `balc` | `none`, `individual` (a slab per balcony door), `continuous` (one slab along several bays), `recessed` (loggias) |
| `rail`, `rail_col` | balcony railing: `iron` (bars), `glass`, `masonry` (solid wall in the facade finish), `brick`, `panel` (solid metal / frosted sheet), `none`; its colour |
| `shut`, `shut_type` | roller shutter (persiana) colour and type: `roller`, `louvred` (folding librillo), `none` |
| `frame` | window frame colour |
| `awn` | awning (toldo) colour, `null` if there are none |
| `awn2`, `awn_style`, `awn_place`, `awn_drop`, `awn_scallop` | optional; normally read from `notes` (facade_sheets.awning_style): second colour of the stripes / bands, `solid` / `striped` / `bands` (a band of `awn2` near each end), where they hang (`balconies`, `windows`, `both`, `shops` = only over ground-floor shops), mostly lowered / vertical, scalloped valance |
| `signs` | shop sign colours, one per `S`/`R` letter of `ground`, in order |
| `cornice` | a visible cornice / overhanging eave at the top |
| `attic` | the top floor is set back (ático) |
| `win_w` | window width as a fraction of the bay width (0.25–0.8) |
| `slab` | colour of the balcony slab edges / soffits when they differ from plain concrete (white or painted slab fronts are very common), else `null` |
| `parapet`, `parapet_col` | roof parapet above the top floor: `none`, `solid` (plain wall), `balustrade` (balusters), `railing` (iron railing of a roof terrace); its colour |
| `door_col` | colour of the garage doors / house doors when they are not plain grey metal or varnished wood, else `null` |
| `shopshut_col` | colour of the shops' metal roller shutters when not plain grey, else `null` |
| `conf` | how sure you are of the sheet, 0–1 (hidden parts, cut-off top, ambiguous floors → lower) |
| `yard_wall`, `yard_wall_col`, `yard_wall_h` | wall along the street in front of the building when it stands back (villas, schools, yards): `none`, `render`, `stone` (rubble masonry), `brick`, `block` (concrete block), `concrete`, its colour and height in metres |
| `fence` | what tops or replaces that wall: `none`, `iron` (bars), `mesh` (wire / welded mesh), `panel` (solid metal or wood boards), `hedge` |
| `notes` | anything the codes miss (shown to nobody, used when reviewing) |

### `upper` / `top` letters

| letter | opening |
|---|---|
| `W` | window with a sill (≈1.0–1.4 m wide) |
| `B` | balcony door with its own protruding balcony |
| `C` | balcony door on a continuous balcony shared with the neighbouring `C` bays |
| `F` | French window with a railing flush with the wall (no slab) |
| `L` | recessed loggia / terrace (dark recess with a railing) |
| `T` | enclosed glazed balcony (tribuna) |
| `s` | small window (bathroom, stairs) |
| `H` | horizontal ribbon window (offices, industry) |
| `G` | floor-to-ceiling glazing |
| `A` | tall round-headed window (church, chapel, old civic building), leaded glass, voussoir ring |
| `O` | round window (oculus, rose window), centred in its bay; its diameter is 4 × `win_w` metres (0.4 → 1.6 m) |
| `K` | open round-headed belfry opening |
| `J` | louvred laundry screen (tendedero de lamas) closing a recess or a whole bay |
| `Z` | clock face (church or town-hall tower) |
| `X` | blank wall |

### `ground` letters

| letter | opening |
|---|---|
| `S` | shop with its glazed front visible |
| `R` | shop closed by a roller shutter (persiana metálica) |
| `P` | building entrance (portal) |
| `G` | garage door |
| `D` | house front door |
| `W` | window, usually with an iron grille |
| `I` | large industrial / warehouse door |
| `A` | arcade / porch (open, dark) |
| `V` | large commercial glazing (showroom, supermarket) |
| `Q` | round-arched open portico bay with an iron gate (church porch) |
| `N` | round-arched wooden door |
| `K`, `O` | belfry opening / oculus on a one-storey part (same as upper `K` / `O`) |
| `X` | blank wall |

## Encoding (build_map.py → buildings.bin.gz `fd`, 20 RGBA8 texels per sheet)

| texel | r g b | a |
|---|---|---|
| 0 | wall | mat (3 bits) + wall2_at << 3 (4 bits) |
| 1 | wall2 | wall2_mat |
| 2 | base | base_h in dm (5 bits) + base_mat << 5 |
| 3 | shutter | shut_type |
| 4 | frame | balc (2 bits) + rail << 2 (3 bits) + cornice << 5 + attic << 6 |
| 5 | rail colour | kind |
| 6 | awning | 1 if awnings |
| 7, 8 | upper letters, 2 per byte (low nibble first), 15 = end | |
| 9 | ground letters, 2 per byte, 15 = end | |
| 10 | sign 1 | number of bays |
| 11 | sign 2 | bay width in dm |
| 12 | top letters, 2 per byte, 15 = end | |
| 13 | win_w × 255, ground floor height cap in dm (0 = equal floors), flags (1 = annotated sheet), floors in the photo | |
| 14 | sign 3 | parapet type |
| 15 | balcony slab colour | 1 if set |
| 16 | parapet colour | confidence × 100 |
| 17 | door colour | 1 if set |
| 18 | shop shutter colour | 1 if set |
| 19 | awning second colour | pattern (0 solid, 1 stripes, 2 edge bands) + place << 2 (0 balconies, 1 windows, 2 both, 3 shops) + drop << 4 + scallop << 5 + 128 |

## Corrections

Files are read in name order and a later line for the same `ref` replaces the earlier one. A line with `"patch": true`
only overrides the fields it lists: `sheets/zz_sv_fixes.jsonl` holds such patches, made while comparing the game with
recent Street View (the Catastro photos are from ~2015 and some ground floors, colours and shops have changed).

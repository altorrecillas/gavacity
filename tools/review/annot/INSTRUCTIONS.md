# Writing facade sheets for Gavà (GavaNite map)

You are helping build a hyper-realistic 3D model of the town of Gavà (Barcelona). Every building's street facade
is drawn by a shader from a compact "facade sheet". Your job: look at Catastro facade photos (one per parcel,
mostly taken on 11/12/2015) and write one sheet per photo.

Read the field definitions first:
`/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild/FACADES.md`

## Input

- Contact sheets: `/media/alejandro/WDBLACK4T/GavaNite/tools/review/annot/sheets/sNNNN.jpg`. Each one holds up to 6 photos in a 3 × 2 grid. A yellow label `k: REF` in each tile's top-left corner gives the photo's number and its 14-character parcel reference.
- `annot/manifest.json` lists the refs of each sheet in order. It also gives an automatic wall-colour estimate (`hints`), measured on the photo and corrected for shade. It runs 30–60 % too dark (overcast 2015 photos): use it for the hue, and raise it to the colour the wall has in daylight. Ignore it when it measured a tree, an awning or a sign.
- When a tile is too small to count windows or read the ground floor, open the full photo: `/media/alejandro/WDBLACK4T/GavaNite/cache/raw/fachadas/REF.jpg`. Do this only when you really need it (at most one or two photos per sheet): it is slow. Do not crop or process images with scripts.

## What each photo shows

- The parcel's building is the one in the centre of the photo; neighbours are often cut off at the sides. Describe the central building only.
- Corner buildings show two facades. Describe the larger or more central one, and mention the other in `notes`.
- A row of identical terraced houses: describe ONE house unit (its own bays) and say in `notes` how many identical units the photo shows.
- A detached block or house seen from an angle: describe its main facade (the one with the entrance and the most windows, facing the street), never a gable end or blank side wall; say in `notes` which face it is.
- If there is no building, mark it `ok: false`. That covers empty plots, a wall or fence with only a garden behind it, trees hiding everything, or a photo of something else. If only part of the facade is hidden, still describe what you can see.

## How to fill the fields

- `upper` is the key field. Use one letter per window column of the upper floors, left to right, on the main facade.
  - Count columns, not windows: a 4-floor block with 3 windows per floor has `upper` of length 3.
  - Use the most common floor. If floors differ, describe the typical middle floor, and use `top` for a different top floor.
  - Balcony doors with their own small slab are `B`.
  - Several doors sharing one long balcony are `C` (e.g. `CCC`, `WCCW`).
  - A door with a railing directly on the wall (no slab) is `F`.
- `ground` lists the ground floor left to right. For example, "garage, building entrance, shop with a closed shutter" is `GPR`.
  - Shops whose glass front is visible are `S`; shops closed by a metal roller shutter are `R`.
  - Big glazed supermarket or showroom fronts are `V`.
- `signs`: one colour per `S`/`R`/`V` letter, in order, for the shop sign or fascia above it. Use `"#000000"` for a shop with no sign.
- `floors`: count them, ground floor included. Do not count the roof-terrace railing.
- Colours:
  - Give the colour the material really has in soft daylight. A white wall in shade is still white (`#E8E6E0`-ish), not grey-blue.
  - Common values:
    - Gavà exposed brick: `#A85A3E` to `#B87050`.
    - Cream render: `#E6D9BC`. Ochre: `#D7A243`. Salmon: `#E0A88A`.
    - Grey granite plinth: `#9E9A94`.
    - Dark grey stone or tile plinth: `#6E6B68`.
    - White aluminium frames: `#E4E4E2`. Dark anodised frames: `#3A3A3C`.
    - Green persianas: `#4E6E4A`. Brown persianas: `#6B4A35`. White persianas: `#ECEAE4`.
    - Beige persianas: `#CDBE9E`. Grey persianas: `#9EA0A0`.
- `mat`:
  - `brick` only for exposed brick; brick-coloured paint is `render`.
  - `tile` is small glossy ceramic tiles (gresite) or flat ceramic cladding.
  - `stone` is real stone blocks, or granite slabs as cladding.
- `wall2_at`: where a second finish is visible.
  - A granite or tiled ground floor under rendered floors is `ground`.
  - Light horizontal lines at each slab are `bands`.
  - Painted or stone window surrounds are `frames`.
  - Brick strips between windows on a rendered facade are `strips`.
  - Balcony fronts in a different finish are `balconies`.
- `base` is the plinth (zócalo): a band of stone or tile at the bottom of the wall, usually 0.5–1.2 m. Use `base_h: 0` if there is none, and `base_h: 3.0` when the whole ground floor is clad in another material or colour.
- Louvred laundry screens (tendederos de lamas) closing a bay: upper letter `J`.
- `win_w`: windows are usually 0.35–0.55 of the bay width. Use 0.6–0.8 for wide modern windows and 0.25–0.35 for narrow old ones.
- New fields (always present): `slab` (balcony slab edge colour or null), `parapet` + `parapet_col` (roof parapet:
  none / solid / balustrade / railing), `door_col` (garage / house door colour or null), `shopshut_col` (shop roller
  shutter colour or null), `conf` (0–1, how sure you are).
- Front yards: `yard_wall` (none / render / stone / brick / block / concrete), `yard_wall_col`, `yard_wall_h` (m) and
  `fence` (none / iron / mesh / panel / hedge) describe the wall along the street when the building stands back from
  it (villas, schools, workshops with a yard). Use `"yard_wall": "none", "fence": "none"` for buildings on the street line.
- Front yards: `yard_wall` (none / render / stone / brick / block / concrete), `yard_wall_col`, `yard_wall_h` (m) and
  `fence` (none / iron / mesh / panel / hedge) describe the wall along the street when the building stands back from
  it (villas, schools, workshops with a yard). Use `"yard_wall": "none", "fence": "none"` for buildings on the street line.
- Front yards: `yard_wall` (none / render / stone / brick / block / concrete), `yard_wall_col`, `yard_wall_h` (m) and
  `fence` (none / iron / mesh / panel / hedge) describe the wall along the street when the building stands back from
  it (villas, schools, workshops with a yard). Use `"yard_wall": "none", "fence": "none"` for buildings on the street line.
- Single-storey buildings: `"upper": ""`. Narrow facades with an off-centre opening: pad with `X` (e.g. `XB`).
- Garages / workshops on their own: `kind` `other` (garage) or `industrial` (workshop).
- Projecting closed box balconies: `B`/`C` with `rail` `masonry`; describe in `notes`.
- New fields (always present): `slab` (balcony slab edge colour or null), `parapet` + `parapet_col` (roof parapet:
  none / solid / balustrade / railing), `door_col` (garage / house door colour or null), `shopshut_col` (shop roller
  shutter colour or null), `conf` (0–1, how sure you are).
- Single-storey buildings: `"upper": ""`. Narrow facades with an off-centre opening: pad with `X` (e.g. `XB`).
- Garages / workshops on their own: `kind` `other` (garage) or `industrial` (workshop).
- Projecting closed box balconies: `B`/`C` with `rail` `masonry`; describe in `notes`.
- `notes`: one short phrase about what makes the building recognisable (e.g. "curved white railings, green awnings", "tyre shop with red sign", "corner rotunda"). Mention any important feature the codes cannot express.

## Examples (parcels on Carrer de Sant Joan)

```
{"ref":"6533423DF1763D","ok":true,"kind":"block","floors":4,"wall":"#A4553D","mat":"brick","wall2":"#A9A39A","wall2_mat":"stone","wall2_at":"ground","base":"#B49F80","base_mat":"stone","base_h":0.6,"upper":"FCC","top":"","ground":"PG","balc":"continuous","rail":"iron","rail_col":"#F0F0EC","shut":"#C9C3B8","shut_type":"roller","frame":"#DADAD6","awn":"#2E7A55","signs":[],"cornice":false,"attic":false,"win_w":0.45,"slab":"#EDEBE6","parapet":"solid","parapet_col":"#A4553D","door_col":null,"shopshut_col":null,"conf":0.85,"notes":"white curved wrought-iron railings, green awnings on every balcony"}
{"ref":"6533412DF1763D","ok":true,"kind":"house","floors":2,"wall":"#E6D9BE","mat":"render","wall2":"#A8A29C","wall2_mat":"stone","wall2_at":"ground","base":"#A8A29C","base_mat":"stone","base_h":0.0,"upper":"BBCC","top":"","ground":"DGSP","balc":"continuous","rail":"glass","rail_col":"#AEB3B3","shut":"#F2F0EA","shut_type":"louvred","frame":"#E4E4E2","awn":"#C9C0A6","signs":["#C8201E"],"cornice":true,"attic":false,"win_w":0.5,"slab":"#E6D9BE","parapet":"balustrade","parapet_col":"#E6D9BE","door_col":"#F2F2F0","shopshut_col":null,"conf":0.9,"notes":"granite ground floor, tyre shop with red/white striped jambs and red sign"}
{"ref":"6533201DF1763D","ok":true,"kind":"public","floors":2,"wall":"#E3B9A3","mat":"render","wall2":"#EFE3CB","wall2_mat":"render","wall2_at":"frames","base":"#E3B9A3","base_mat":"none","base_h":0.0,"upper":"WWWXWWW","top":"","ground":"WWWXWWW","balc":"none","rail":"none","rail_col":"#202020","shut":"#6B3B2C","shut_type":"none","frame":"#6B3B2C","awn":null,"signs":[],"cornice":true,"attic":false,"win_w":0.62,"slab":null,"parapet":"none","parapet_col":"#E3B9A3","door_col":"#6B3B2C","shopshut_col":null,"conf":0.95,"yard_wall":"stone","yard_wall_col":"#9A8A72","yard_wall_h":1.0,"fence":"iron","notes":"school, grouped windows with cream surrounds, brown wooden frames, tiled eave"}
{"ref":"0000000XX0000X","ok":false,"notes":"only trees and a fence visible"}
```

## Output

Append one JSON object per photo, one per line, to the output file you are given. Rules:
- Write valid JSON with every field present, in the exact formats above.
- Write lines as you finish each sheet, so the work is saved if you stop.
- Do every photo of every sheet you are given, in order.
- Accuracy matters more than speed: these sheets are what makes each building recognisable to people who live there. Keep `notes` short.
- When you finish, reply with how many photos you described, how many `ok:false`, and anything about the data you think the map builder should know.

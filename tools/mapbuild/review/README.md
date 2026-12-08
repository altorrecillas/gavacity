# Street-by-street review against Street View

Every named street of Gavà inside the play area (318 streets, 1,080 viewpoints every ~110 m along the
carriageway) is rendered in the game from the exact pose of the nearest official Street View panorama and
compared side by side. Street View is a visual reference only: no Street View image is stored in this repository
or shipped with the game.

Tooling (scratchpad scripts, see the session notes):
- `streets_inventory.py`: OSM named highways in the municipal boundary ∩ play area → viewpoints (`tour/poses.json`).
- `shot/sv_tour.mjs`: Street View capture of every viewpoint (one persistent browser; user photospheres are skipped).
- `tour_poses.py`: the panoramas' own positions / headings → game poses.
- `shot/tour.mjs`: game renders of many poses in one page load.
- `tour_sheet.py`: game | Street View review sheets per street.
- `view_parcels.py`: parcels visible from a pose, with their Catastro facade photos.

`streets.md` keeps one entry per street: status (pending / reviewed / fixed) and every difference found.

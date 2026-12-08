#!/bin/bash
# Render the sweep poses once per config and print the photometric calibration of each.
# usage (from tools/review): scripts/sweep.sh <poses.json> name1 'EXTRA1' [name2 'EXTRA2' ...]
# renders go to tour/ab/<name>; masks come from tour/mask (render them with EXTRA='&mask=sky').
P=$1; shift
while [ $# -ge 2 ]; do
  n=$1; e=$2; shift 2
  (cd shot && FRAMES=${FRAMES:-40} FORCE=1 EXTRA="$e" node tour.mjs ../$P ../tour/ab/$n > /dev/null 2>&1)
  echo "== $n  $e"
  PYTHONPATH=/media/alejandro/WDBLACK4T/GavaNite/tools/pylibs python3 scripts/calib.py tour/ab/$n | tail -n +2
done

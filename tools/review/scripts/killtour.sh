#!/bin/bash
# stop the game tour renderer (node tour.mjs) and its browser
for p in $(pgrep -f "^node tour[.]mjs"); do pkill -P $p; kill $p; done

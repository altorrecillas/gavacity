#!/bin/bash
# pause / resume the Street View capture (node sv_tour + its browser): svpause.sh stop|cont
sig=$1
for p in $(pgrep -f "^node sv_tour.mjs"); do
  kill -$( [ "$sig" = stop ] && echo STOP || echo CONT ) $p
  for c in $(pgrep -P $p); do kill -$( [ "$sig" = stop ] && echo STOP || echo CONT ) $c; for g in $(pgrep -P $c); do kill -$( [ "$sig" = stop ] && echo STOP || echo CONT ) $g; for h in $(pgrep -P $g); do kill -$( [ "$sig" = stop ] && echo STOP || echo CONT ) $h; done; done; done
done

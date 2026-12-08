#!/bin/bash
# usage: itch_dl.sh <itch page url> <outdir>
UA="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"
P="$1"; OUT="$2"; mkdir -p "$OUT"; J="$OUT/jar.txt"
curl -s -m 30 -A "$UA" -c "$J" -b "$J" "$P" -o "$OUT/page.html"
T=$(grep -o 'name="csrf_token" value="[^"]*"' "$OUT/page.html" | head -1 | sed 's/.*value="//;s/"//')
DL=$(curl -s -m 30 -A "$UA" -c "$J" -b "$J" -X POST --data-urlencode "csrf_token=$T" "$P/download_url" | python3 -I -c "import sys,json;print(json.load(sys.stdin)['url'])")
curl -s -m 30 -A "$UA" -c "$J" -b "$J" "$DL" -o "$OUT/dlpage.html"
KEY=$(echo "$DL" | sed 's#.*/download/##')
T2=$(grep -o 'name="csrf_token" value="[^"]*"' "$OUT/dlpage.html" | head -1 | sed 's/.*value="//;s/"//'); [ -z "$T2" ] && T2="$T"
for U in $(grep -o 'data-upload_id="[0-9]*"' "$OUT/dlpage.html" | sort -u | grep -o '[0-9]*'); do
  FU=$(curl -s -m 30 -A "$UA" -c "$J" -b "$J" -X POST --data-urlencode "csrf_token=$T2" "$P/file/$U?source=game_download&key=$KEY" | python3 -I -c "import sys,json;print(json.load(sys.stdin).get('url',''))")
  [ -n "$FU" ] && curl -s -L -m 600 -A "$UA" -o "$OUT/upload_$U.zip" -w "upload $U %{http_code} %{size_download}\n" "$FU"
done

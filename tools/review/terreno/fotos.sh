#!/bin/bash
# Fotos 3D de los sitios de control del terreno, para comparar antes y después de un cambio.
#   bash tools/review/terreno/fotos.sh <sufijo>      (con el servidor de pruebas «gavanite-qa» en el 8151)
# Deja tools/review/terreno/fotos/<sitio>_<sufijo>.png. Cámara: x,y,z,rumbo,cabeceo (rumbo 0 mira al norte, −z).
cd "$(dirname "$0")/../../.." || exit 1
S=${1:?sufijo}; D=tools/review/terreno/fotos; mkdir -p $D
foto() { nice -n 15 node tools/review/shot/shot.mjs "http://127.0.0.1:8151/?cam=$2&fov=${3:-50}&nogate=1" $D/$1_$S.png 180000 1280 720 2>&1 | grep -i "error\|timeout" | head -3; echo "$1 $(ls -la $D/$1_$S.png 2>/dev/null | awk '{print $5}')"; }
foto begues_conductor  "-2690,91.5,-1778.6,1.37,-0.03"  60    # carretera de Begues, a la altura de los ojos, hacia el badén
foto begues_lado       "-2738,97,-1762,0.05,-0.15"     50    # el mismo tramo, de perfil
foto begues_alto       "-2733,125,-1750,0,-0.75"        50
foto hipacia           "422,30,-1632,0,-0.65"           50    # carrer d'Hipàcia sobre el cauce (sin puente en OSM)
foto carril            "1298,30,-2087,0,-0.65"          50    # carril al pie del terraplén de la autopista
foto riera             "2189,28,-2529,0,-0.65"          50    # calle que cruza una riera sin puente
foto avmar             "-330,40,-272,0,-0.65"           50    # puente de la avenida del Mar sobre la C-31
foto tintorer          "-1852,69,-2196,0,-0.65"         50    # salto del circuito Can Tintorer – Can Tries
foto tries             "-2376,77,-2390,0,-0.65"         50

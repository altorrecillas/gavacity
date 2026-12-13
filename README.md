# Gavá City

Battle royale para navegador sobre un mapa fiel de **Gavà (Barcelona)**: calles, aceras, bordillos, edificios,
árboles, farolas, muros y coches colocados a partir de datos cartográficos oficiales y abiertos.

> Estado: **en desarrollo**. El mapa (motor de render + pipeline de datos) está muy avanzado; la jugabilidad
> (personaje principal Alejandro de *Puños de Barrio*, bots, armas, botín, tormenta, HUD) es la siguiente fase.

## Ejecutar

Es una web estática (three.js, sin build). Sirve la carpeta con cualquier servidor HTTP:

```sh
python3 -m http.server 8123
# http://127.0.0.1:8123/index.html
```

Parámetros útiles: `?cam=x,y,z,yaw,pitch` (y negativa = altura sobre el terreno), `&fast` (no esperar a la carga completa).
Calidad: `?q=low|medium|high|ultra` (se recuerda en ese navegador; `?q=auto` vuelve a la detección automática),
`?pr=` fija la resolución, `?eye=` la altura de los ojos sobre la acera (1.70 m por defecto).

Probar desde otro dispositivo de la red local (móvil, tablet): `python3 tools/serve_lan.py` y abrir la dirección
que imprime (solo sirve los ficheros del juego). En pantallas táctiles aparecen un joystick y botones.

## Subir a GitHub

`bash subir_a_github.sh`: hace el commit con tu identidad, lo sube al repositorio `gavacity` (o al que elijas) y,
si quieres, lo publica con GitHub Pages para jugar desde el navegador.

## Mundo

- Unidades en metros. Origen UTM 31N (EPSG:25831) E 417700 / N 4571600; +X este, +Y arriba, +Z sur.
- Zona jugable: x ±2500, z ±3000 (Gavà poble, Gavà Mar y el Delta).

## Generar el mapa

Los datos de `assets/map/` se generan con `tools/mapbuild/build_map.py` a partir de las fuentes de abajo
(descargadas a una caché local que **no** forma parte del repositorio):

```sh
GAVA_PYLIBS=<site-packages con numpy, scipy, shapely, pyproj, tifffile, pyshp> \
  python3 -I tools/mapbuild/build_map.py <raw_dir> assets/map [pasos...]
# pasos: terrain buildings vectors walls cars props trees paint omarks (por defecto, todos)
```

Las marcas viales (`omarks`) se miden sobre la ortofoto de 10 cm del ICGC; sus teselas se descargan antes con
`python3 tools/mapbuild/orto10.py <raw_dir>` (solo las que tocan la calzada, ~1.750 teselas de 100 m, a 1 petición/s).

`tools/mapbuild/inspect_area.py` genera hojas de inspección (ortofoto + capas) para revisar el mapa calle a calle.

## Fuentes de datos y atribuciones

| Datos | Uso en el juego | Licencia |
|---|---|---|
| © Dirección General del Catastro — INSPIRE Buildings, parcelas, manzanas | Huellas y alturas (plantas) de los edificios, espacio público | Catastro, uso libre con atribución |
| Dirección General del Catastro — fotografías de fachada | Solo **valores derivados** (color de la fachada, ladrillo visto); las fotos no se publican | Catastro |
| AMB / ICGC — Mapa topogràfic metropolità 1:1000 (MTM v2.2) | Bordillos, pasos de cebra, árboles aislados, farolas, muros, vallas, barandillas, quitamiedos | CC BY 4.0 |
| ICGC — LiDAR AMB 2022 (MDS / MDT) | Relieve, anchura de calzadas, alturas de edificios, árboles, setos, coches aparcados, contenedores | CC BY 4.0 |
| ICGC — Ortofoto | Color del suelo y del asfalto calle a calle, especies de árbol, tejados | CC BY 4.0 |
| ICGC — Ortofoto 10 cm (2020) | Marcas viales medidas: líneas, discontinuas, aparcamiento, flechas, símbolos, pintura amarilla y su desgaste | CC BY 4.0 |
| © Instituto Geográfico Nacional — MDT05 / MDT25 | Relieve fuera de la zona LiDAR | CC BY 4.0 (scne.es) |
| © OpenStreetMap contributors | Red viaria, nombres (placas de calle en las esquinas), usos del suelo, mobiliario, semáforos, señales, paradas de bus | ODbL 1.0 |

El logotipo usa los contornos de **Noto Sans Display** (Google, SIL Open Font License 1.1), convertidos a trazados
por `tools/ui/make_logo.py`; los fondos de la pantalla de carga son capturas del propio juego (`tools/ui/make_loading_bg.py`).

Las imágenes de Google Maps / Street View se han usado **solo como referencia visual** para comparar el resultado;
ninguna imagen de Google se guarda ni se distribuye con el juego.

## Software

- [three.js](https://threejs.org) (MIT), en `vendor/three`.
- Modelos de coches y mobiliario generados con Blender (`tools/blender`).

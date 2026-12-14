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

**Resolución en pantallas pequeñas.** Un móvil tiene pocos píxeles de página (844×390) y muchos reales (×3): dibujar
a una resolución fija de ×1 se ve borroso. Cada nivel de calidad tiene, además de su tope de resolución (`prCap`), un
presupuesto de píxeles (`px` en `src/core/quality.js`: 0,6 M en low, 1,3 M en medium, 2,3 M en high, 3,6 M en
ultra) y `pixelRatioCap()` da el mayor de los dos sin pasar de los píxeles reales de la pantalla: un móvil en medium
dibuja a 1677×775 en vez de 844×390 y un monitor de 1080p sigue exactamente igual que antes. La resolución dinámica
(`ResolutionGovernor`) baja desde ahí si el equipo no llega, y `setCap()` le pone el tope nuevo cuando la ventana
cambia de tamaño o el dispositivo se gira. Cada escalón es un tirón en un móvil (rehace el lienzo y los búferes del
posproceso): tras tres pruebas se asienta 20 s y en ese tiempo solo baja si los fotogramas van un 30 % más lentos que
al asentarse; `restart()` lo deja buscar de nuevo (otra escena) y `relaxed = true` (menús de un juego hecho sobre el
mapa) no sube nunca y solo baja por debajo de unos 25 fps.

**Sin tirones al llegar el mapa.** Las manzanas y calles que construyen los workers no se enseñan todas el fotograma en
que llegan: `uploadNextFrame(mesh, { spread: true })` (`src/world/gpuOnly.js`) las pone en cola y cada fotograma
enseña unas pocas según la calidad (de 1 MB y 3 mallas en low a 8 MB y 14 en ultra), que es cuando suben a la
gráfica; antes llegaban a subirse cien de golpe (tirones de hasta 57 ms con el procesador de un móvil).
`uploadsWaiting()` y `uploadsPending(x, z, r)` dicen cuántas esperan, y `idle()` / `done` de edificios y calles
cuentan con ellas. La exposición automática (`src/render/exposure.js`) lee su imagen de 32×18 de forma asíncrona (un
búfer de lectura y una valla, recogidos un fotograma o dos después): con `readPixels` normal la CPU esperaba a que la
gráfica acabara el fotograma, uno de cada cuatro.

## Colisiones

Nada atraviesa las paredes: al andar (tecla G) o volar, la cámara se para en fachadas, muros, vallas, árboles, farolas,
coches aparcados y mobiliario, resbala a lo largo de ellos y se posa en los tejados. `?col=0` lo desactiva para
inspeccionar el mapa por dentro.

Es parte del motor del mapa, para que todos los juegos hechos sobre él lo tengan sin rehacerlo:

- `src/world/collision.js`: lo sólido del mapa con su altura, en una rejilla de 8 m. `extractStatics(paquetes, alturaDelTerreno)`
  antes de que edificios y calles consuman los paquetes; después `statics.move()` (un círculo que anda o vuela),
  `statics.sweep()` / `blocked()` (primer obstáculo, línea de visión), `statics.roofAt()` (tejado bajo un punto) y
  `contacts()` (una caja orientada: un vehículo).
- `src/world/ground.js`: altura y tipo de suelo (calzada, acera, plataforma única, campo), con el bordillo de 14 cm;
  `roll()` da la altura para una rueda en marcha, con los pliegues del terreno (triángulos de 4 m) suavizados.
- `src/world/crossings.js`: `openCrossings(muros, vectores)` abre las calles donde las cruza un puente. El mapa
  todavía dibuja los puentes a ras de suelo, y los quitamiedos, vallas y medianas de la vía de arriba caían
  atravesados en la de abajo (no se podía seguir la avenida del Mar bajo la autopista). Corta lo que cruza cualquiera
  de las dos calzadas en los 302 cruces con puentes y deja lo que corre a lo largo. Se llama al cargar, antes de
  `extractStatics()` y de las calles, para que lo que se ve y lo que choca coincidan.
- `src/world/bridges.js`: tableros de puente. El relieve es suelo desnudo y bajo cada puente hay un hueco (la avenida
  del Mar sobre la autovía de Castelldefels era un agujero de 6,5 m). `findDecks()` encuentra los 111 huecos entre
  estribos y `new Decks(lista)` da su altura; `new Ground(terreno, statics, decks)` los cuenta como suelo solo si
  alguien los marca (`decks.along(camino)` marca los puentes por los que pasa un camino, no los que cruza por
  debajo; `decks.rails()` da sus pretiles para las colisiones) y `ground.level()` es el terreno o el tablero.
  `src/world/bridgeMeshes.js` dibuja la losa con su calzada, líneas y pretiles. El mapa aún no los dibuja todos:
  hay que repasarlos uno a uno contra la realidad (`node tools/review/cruces/puentes.mjs` los lista).
- `src/render/exposure.js`: `autoExp.window = [x0, y0, x1, y1]` (fracciones de la imagen desde abajo a la izquierda)
  cambia la zona que mide la exposición automática; `null` vuelve al 60 % inferior. Para vistas en que parte de la
  imagen no es la escena (desde dentro de un coche se mide por el parabrisas).

Pruebas: `node tools/review/cruces/cruces.mjs [x z radio]` (cruces abiertos y metros de muro cortados; con un punto,
qué desaparece a su alrededor), `node tools/review/colision/prueba.mjs` (miles de paseos y vuelos al azar sin navegador) y
`node tools/review/shot/colision.mjs` (en el navegador: contra una fachada, a lo largo de ella, volando, sobre un tejado
y contra un coche aparcado).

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

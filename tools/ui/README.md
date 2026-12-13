# Pantalla de carga y logotipo

- `make_logo.py`: el logotipo «GAVÁ CITY» como trazados SVG (sin fichero de fuente en el juego), a partir de
  Noto Sans Display (SIL OFL 1.1) que trae el sistema en `/usr/share/fonts/truetype/noto`. Escribe
  `assets/ui/logo.svg` y lo incrusta en `index.html` entre `<!--logo-->` y `<!--/logo-->`. El interletraje
  (A-V, V-Á) está ajustado a mano; el acento de la Á va aparte, en ámbar. `ttglyphs.py` lee los contornos TrueType.
- `loading_poses.json`: las cuatro tomas aéreas de los fondos, con su rótulo (posición, rumbo, sol bajo).
- `make_loading_bg.py`: etalona esas capturas (curva fílmica, sombras frías / luces cálidas, filtro degradado
  en el cielo) y las guarda en WebP a 1920 y 1280 px (`assets/ui/load_<id>.webp`, `..._s.webp`). Las capturas
  se hacen con el propio juego:

      cd tools/review && W=2880 H=1620 FRAMES=60 FORCE=1 node shot/tour.mjs ../ui/loading_poses.json tour/loadbg_final
      python3 tools/ui/make_loading_bg.py

- La pantalla está en `index.html` (`#loading`), `css/style.css` (`.ld-*`) y `src/ui/loading.js` (pase de fondos,
  consejos, liberar las imágenes al terminar). `main.js` solo informa del progreso con `setLoad(p, detalle, fase)`.
- Revisión: `index.html?holdload` deja la pantalla puesta; `tools/review/shot/loading_shots.mjs` la captura en
  ordenador, portátil, móvil (vertical y horizontal) y tableta.

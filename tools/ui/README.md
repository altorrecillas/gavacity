# Pantalla de carga y logotipo

- `make_logo.py`: el logotipo «GAVÁ CITY» como trazados SVG (sin fichero de fuente en el juego), a partir de
  Noto Sans Display (SIL OFL 1.1) que trae el sistema en `/usr/share/fonts/truetype/noto`. Escribe
  `assets/ui/logo.svg` y lo incrusta en `index.html` entre `<!--logo-->` y `<!--/logo-->`. Cada letra de «GAVÁ»
  es un trazado aparte (`.lg-l`, `--i` = orden) para la entrada letra a letra. El interletraje (A-V, V-Á) está
  ajustado a mano; el acento de la Á va aparte, en ámbar. `ttglyphs.py` lee los contornos TrueType.
- `loading_poses.json`: las cinco tomas aéreas de los fondos, en el orden del pase, con su rótulo (posición,
  rumbo, sol bajo).
- Las tomas se hacen con el propio juego. `render_loading.mjs` guarda, por toma, el color y la profundidad
  (`<id>_depth.png`) y en `shots.json` dónde cae el sol en la imagen y la altura del horizonte:

      cd tools/review && W=2880 H=1620 node shot/render_loading.mjs tour/loadbg_final
      python3 tools/ui/make_loading_bg.py

- `make_loading_bg.py`: etalona esas capturas (curva fílmica, sombras frías / luces cálidas, filtro degradado
  en el cielo) y las guarda en WebP a 1920 y 1280 px (`assets/ui/load_<id>.webp`, `..._s.webp`), más el mapa de
  profundidad a 960×540 sin pérdidas (`..._d.webp`: `sqrt(disparidad)`, 0 = cielo, normalizado por toma). Escribe
  las `<img>` de `index.html` entre `<!--shots-->` y `<!--/shots-->`, con el sol (`data-sun`) y el horizonte (`data-hz`).
- La pantalla está en `index.html` (`#loading`), `css/style.css` (`.ld-*`), `src/ui/loading.js` y
  `src/ui/loadingGL.js`:
  - `loadingGL.js` dibuja el fondo vivo en WebGL2, en un worker (OffscreenCanvas) para que no se pare mientras
    el juego construye la ciudad, o en la página si el navegador no puede: paralaje real con la profundidad
    (y siguiendo el ratón), nubes que pasan detrás de los montes, rayos y destello del sol, motas de luz, y cada
    toma aparece desde el horizonte hacia la cámara. Calidad baja en táctiles y equipos de ≤ 4 núcleos, y baja
    sola la resolución si la GPU no llega. Sin WebGL2, o con «reducir movimiento», pasan las imágenes con CSS.
  - `loading.js`: consejos, el título entra cuando el fondo ya está en pantalla (`.go`) y se inclina hacia el
    ratón, y al terminar la carga «Pulsa cualquier tecla / Toca para empezar» (esa tecla no llega al juego);
    luego la luz crece, la pantalla se va y libera imágenes, worker y contexto GL.
  - `main.js` solo informa del progreso con `setLoad(p, detalle, fase)` y llama a `__loadingDone()` al acabar;
    mientras la pantalla tapa el juego, la ciudad se dibuja uno de cada 8 fotogramas.
- Parámetros: `?holdload` deja la pantalla puesta; `?nogate` (o `?cam=`, `?fast`) entra sin esperar la tecla;
  `?nogl` fuerza las imágenes CSS; `?glmain` dibuja el fondo en la página sin worker; `?glstats` mide el fondo.
- Revisión (en `tools/review`, `GL=gpu` para tener el worker: Vulkan sin ventana no da WebGL2 en workers):
  - `shot/loading_shots.mjs` captura ordenador, portátil, móvil (vertical y horizontal) y tableta;
  - `shot/loading_flow.mjs` prueba el recorrido completo (espera la tecla, la tecla no llega al juego, libera todo,
    el arnés `?cam=` no ve la espera, el modo sin WebGL);
  - `shot/loading_perf.mjs` mide el tiempo de GPU por fotograma del fondo y los fps (`BGONLY=1`: sin el juego);
  - `shot/loading_video.mjs` graba un vídeo MP4 de la presentación (sin ffmpeg: lo graba el propio Chromium).

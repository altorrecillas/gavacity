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
mapa) no sube nunca y solo baja por debajo de unos 25 fps. `restart()` además deshace la prueba que estuviera a medias,
medida en la escena de antes.

**Resolución dinámica para juegos** (`SceneGovernor`, `src/core/sceneGovernor.js`, 2026-12-26). Un juego va por escenas
(una carrera cada una, con su pantalla de carga delante) y lo que dicen unos segundos engaña: la salida con todos los
coches juntos, otro programa que ocupa la gráfica un rato, el ahorro de batería a 30 fps. Por eso el nivel se decide
entre una escena y la siguiente, en `restart()` (mejor con la pantalla de carga delante, donde no se ve), con lo que ha
tardado de media el fotograma en toda la anterior pasados los primeros 18 s, y se guarda en localStorage (`memoria`):

- A menos de 50 fps, un escalón menos; si no ha ido un 7 % más rápida, no eran los píxeles: vuelve atrás.
- A unos 55 fps o más, o si los píxeles dan igual, un escalón más; si no lo aguanta, vuelve atrás. En una pantalla de más
  de 60 Hz el tiempo del fotograma demuestra lo que sobra y va directo a ese nivel.
- Lo que falla se deja en paz: 10 minutos la primera vez y seis veces más cada vez que vuelve a fallar, hasta 7 días.
- Dentro de la escena el nivel no se toca, salvo la primera de todas (busca su nivel, solo hacia abajo), una urgencia
  (4,5 s seguidos por debajo de 45 fps y un 30 % más lento que de costumbre) o una gráfica rápida que queda libre.

El nivel es una fracción del tope, así que lo sigue cuando este cambia un poco (la barra del navegador), y es de cada
calidad. Sustituye a las opciones `memoria` y `holdForScene` de `ResolutionGovernor` (2026-12-21), que buscaban el nivel
en plena carrera y solo lo bajaban: una carrera con la gráfica ocupada dejaba el juego borroso para siempre, y una a 30 fps
por el ahorro de batería podía dejarlo a tope y lento. Con 200 móviles simulados al azar: 0,08 cambios a la vista por carrera
(antes 0,57), con los mismos fps y una nitidez parecida. `tools/test/resolucion_logica.mjs` del juego lo comprueba sin
navegador en 2 segundos, y `resolucion.mjs` y `resolucion_ocupada.mjs`, en el juego de verdad.

**Sin tirones al llegar el mapa.** Las manzanas y calles que construyen los workers no se enseñan todas el fotograma en
que llegan: `uploadNextFrame(mesh, { spread: true })` (`src/world/gpuOnly.js`) las pone en cola y cada fotograma
enseña unas pocas según la calidad (de 1 MB y 3 mallas en low a 8 MB y 14 en ultra), que es cuando suben a la
gráfica; antes llegaban a subirse cien de golpe (tirones de hasta 57 ms con el procesador de un móvil).
`uploadsWaiting()` y `uploadsPending(x, z, r)` dicen cuántas esperan, y `idle()` / `done` de edificios y calles
cuentan con ellas. La exposición automática (`src/render/exposure.js`) lee su imagen de 32×18 de forma asíncrona (un
búfer de lectura y una valla, recogidos un fotograma o dos después): con `readPixels` normal la CPU esperaba a que la
gráfica acabara el fotograma, uno de cada cuatro.

**Píxeles sanos** (2026-12-26). Para los juegos que dibujan en un búfer de media precisión antes de pasarlo a la pantalla:
`src/render/pixelSano.js` (lo carga `ssao.js`) hace que ningún material de three escriba un píxel que no sea un número o
que pase de 16000, porque uno solo se contagia con el resplandor, el desenfoque o un reflejo que se alimenta de sí mismo
(en Gava Circuit dejó todos los coches en negro). `src/render/mezcla.js` da `ADITIVO`, la mezcla aditiva que no toca el
alfa: los halos de farola sumaban el suyo y el juego los tomaba por suelo mojado. En los sombreadores propios, nada de
`pow()` de un número negativo (en GLSL no está definido y en algunas gráficas no da un número): al cuadrado, a mano. El
mapa se ve igual: siete vistas comparadas antes y después difieren lo mismo que dos capturas seguidas.

**Móviles con poca memoria** (2026-12-20). En un teléfono la memoria del procesador y la de la gráfica son la misma, y
una pestaña que se pasa se cierra sin aviso. Medido con `tools/review/shot/mem.mjs` en calidad low (Rambla, 1280×720):

- **Árboles** (`src/world/trees.js`): ya no se precalcula nada por árbol salvo su altura del suelo. Su matriz, su color y
  el factor del tronco salen del registro del paquete al dibujarlo (el giro, de una tabla de 1024 ángulos). Los búferes
  de instancias empiezan pequeños y crecen con lo que hay a la vista, en vez de tener sitio para toda la especie (los
  460.000 arbustos). Los búferes de JS bajan de 234 a 131 MB, la geometría de los árboles de 58 a 3,6 MB y el proceso
  de la gráfica de 719 a 617 MB. Cada actualización tarda la mitad: sin la copia por `subarray`, que dejaba un objeto
  por árbol para el recolector. Con el viento quieto se ven igual: la publicada contra la local da 9,7 de diferencia y
  dos capturas locales seguidas, 10,6.
- **Mallas vacías ocultas** (árboles, mobiliario y coches aparcados): three.js prepara y lanza una llamada de dibujo por
  cada malla con instancias aunque no tenga ninguna. Eran un 30 % de las llamadas en low (130 de 445). Se ocultan
  mientras están vacías y llevan `userData.compilar` para que el juego compile igual sus sombreadores de antemano.
- **La foto del suelo a media resolución** (`src/core/bigTexture.js`, con `mobileLite()` de `quality.js`: móviles y
  tabletas, y low en cualquier equipo; `?lite=0|1` lo fuerza): 2 m por píxel en vez de 1, y 19 MB de gráfica en vez de
  75. El suelo cercano lo cubre la ortofoto de 10 cm desde medium. El mapa de mezcla de suelos también va a la mitad,
  pero reducido en la propia gráfica (`halveOnGpu`): su canal alfa es un peso, y el navegador, al reducirlo, pasa por
  alfa premultiplicado y estropea el color donde el alfa es bajo. Cada píxel es la media exacta de cuatro (comparado
  con numpy: diferencia media <0,1, máxima 1), y tras perder el contexto se vuelve a dibujar. Las dos imágenes grandes
  se descomprimen fuera del hilo principal y se suelta su copia en cuanto están en la gráfica, como ya hacía Gavá
  Circuit. En low, la gráfica pasa de 553 a 437 MB.
- **Como mucho 60 fotogramas por segundo en móviles y tabletas** (`src/core/frameCap.js`, 2026-12-21). El ordenador
  dibuja a lo que pida su pantalla. Los móviles de 90, 120 o 144 Hz llaman a `requestAnimationFrame` así de a menudo,
  y dibujar en cada llamada los calienta y gasta batería sin que se note más suavidad. Qué es un móvil lo dice
  `isMobileDevice()` de `quality.js` en cuanto se carga (antes solo lo miraba `detectTier`, y un juego con la calidad
  elegida a mano no lo llamaba: ese móvil se quedaba sin los ahorros de memoria). El tiempo entre llamadas se va sumando y se dibuja cuando
  se junta un fotograma entero (con 3 ms de margen para los saltos del reloj). Lo que sobra pasa al siguiente, con un
  máximo de medio fotograma para que tras un tirón no recupere a ráfagas. Así 120 Hz dibuja uno de cada dos refrescos,
  90 Hz dos de cada tres y 144 Hz alterna dos y tres, y una pantalla de 60 Hz no se salta ninguno. Sin dibujar, la
  pantalla sigue enseñando el último fotograma. Lo usan el bucle del mapa, el reparto de subidas a la gráfica de
  `gpuOnly.js` (un lote por fotograma dibujado, no por refresco) y la animación de la pantalla de carga
  (`loadingGL.js` lleva su propia copia: es un script normal). `?fps=N` lo pone en cualquier aparato (`?fps=30` en un
  móvil, `?fps=60` en el ordenador) y `?fps=0` lo quita (las herramientas que miden sin límite de fotogramas,
  `perf.mjs`, `flight.mjs` y `arboles/coste.mjs`, lo quitan). `tools/review/shot/fpscap.mjs` lo comprueba con una
  pantalla de mentira (un `requestAnimationFrame` cambiado que salta a 60, 90, 120 o 144 Hz) y el agente de usuario
  de un Android. En low, como móvil, dibuja 60,2 a 60 Hz, 59,2 a 90, 60,0 a 120 y 60,2 a 144 Hz, y con `?fps=30`
  30,2. Como ordenador a 120 Hz dibuja 120, y con `?fps=60` 60.

**Edificios en cuadros compactos** (2027-01-01). Muros y tejados eran dos mallas por manzana, 514 manzanas, y se llevaban
la mayor parte de las llamadas de dibujo y 131 MB de la gráfica. Ahora todo el pueblo está siempre puesto en 102 cuadros
de 4×4 manzanas (menos en el centro, donde hay más edificios), con una malla de muros y otra de tejados cada uno
(`src/world/buildings.js`, `buildings.worker.js`). No hay versiones lejanas: es la misma geometría a cualquier distancia, así
que nada cambia a la vista al acercarse. Los balcones y barandillas en 3D siguen yendo por manzana y solo cerca.

- **Vértices de 28 y 20 bytes** en vez de 44. Las posiciones van en una rejilla de 1/56 m común a todo el pueblo. Las
  esquinas que comparten varios edificios vienen del mapa con hasta 15 mm de diferencia, así que antes se juntan en un solo
  punto (`weld()`): si no, entre dos casas pegadas se abre una rendija por la que se ve el cielo. Entre las dos cosas, una
  pared se mueve como mucho 17 mm. La semilla de cada fachada viaja exacta, en dos mitades, porque con el
  último bit cambiado salen otras ventanas.
- **Lo que solo se ve desde arriba** (la azotea, la cara interior del pretil y su remate) va al final de cada malla,
  ordenado por altura, y `update()` dibuja hasta donde pide la altura de la cámara. Los 50.012 muros que tapa entero el
  edificio de al lado, o que el mapa trae repetidos, no se construyen.
- **Esquinas cerradas**: las paredes de menos de 5 cm no se construían, y en 1.048 esquinas (fachadas curvas, escalones
  entre casas pegadas) quedaba una ranura por la que se veía el fondo. Ahora se construyen todas.
- **Sombras**: en la pasada del sol solo se dibujan los árboles y las teselas de terreno que pueden dejar sombra en su mapa
  (`sunBox` de `src/world/sky.js`): por eso `terrain.update()` y `trees.update()` van detrás de `atmo.update()`, o el
  primer fotograma tras un salto de cámara sale sin esas sombras. Aceras y bordillos van en una sola malla.
- `buildings.readyAround(x, z, r)` dice si lo que hay a menos de r metros está construido y en la gráfica, balcones ya
  pedidos incluidos (lo que espera un juego detrás de su pantalla de carga). `chunks` solo lleva ya los balcones;
  cuántas manzanas están construidas lo dice `built`.

| Media de las poses de `poses.json` | Llamadas | Triángulos | Búferes de la gráfica |
|---|---|---|---|
| alta, 1280×720 (17 poses) | 1021 → 407 | 7,45 → 6,90 M | 196 → 133 MB |
| media, 1280×720 (4 poses) | 602 → 261 | 4,55 → 4,16 M | 193 → 130 MB |
| baja, móvil 844×390 ×3 (17 poses) | 553 → 220 | 3,00 → 2,66 M | 175 → 112 MB |

En alta, con las dos versiones a la vez y el procesador frenado ×4, dibujar un fotograma pasa de 83 a 40 ms. Las fotos de
antes y después se diferencian en 0,49 de 255 de media (dos tandas de la misma versión, en 0,16): líneas de ventanas y
ladrillos que caen en el píxel de al lado. Herramientas, en `tools/review/edificios/`: `mide.mjs <versión> <salida> [calidad]
[poses]` cuenta llamadas, triángulos y búferes y saca las fotos, y `compara.py <antes> <después> [ruido]` las compara.
`tools/review/shot/ctxloss.mjs` con `CARGA=1` pierde el contexto también a media carga.

## Colisiones

Nada atraviesa las paredes: al andar (tecla G) o volar, la cámara se para en fachadas, muros, vallas, árboles, farolas,
coches aparcados y mobiliario, resbala a lo largo de ellos y se posa en los tejados. `?col=0` lo desactiva para
inspeccionar el mapa por dentro.

Es parte del motor del mapa, para que todos los juegos hechos sobre él lo tengan sin rehacerlo:

- `src/world/collision.js`: lo sólido del mapa con su altura, en una rejilla de 8 m. `extractStatics(paquetes, alturaDelTerreno)`
  antes de que edificios y calles consuman los paquetes; después `statics.move()` (un círculo que anda o vuela),
  `statics.sweep()` / `blocked()` (primer obstáculo, línea de visión), `statics.roofAt()` (tejado bajo un punto) y
  `contacts()` (una caja orientada: un vehículo).
- `src/world/townMap.js`: el plano de la ciudad para minimapas y mapas: el mar, parques y demás zonas, las plantas de
  los 37.848 edificios, las calles por clase y con su anchura real, rieras y vías del tren, y los nombres de barrios y
  sitios. `extractTownMap(paquetes, alturaDelTerreno)` antes de que edificios y calles consuman los paquetes; después
  `plan.prepare()` (cada fotograma: dibuja por pasos los trozos que faltan, sin parar la imagen) y `plan.draw(ctx, …)`
  en un lienzo 2D que ya lleva la escala y el giro que se quiera; `plan.streetAt(x, z, rumbo)` da la calle bajo un
  punto, `plan.areaAt()` el barrio y `plan.townOf(calle)` el municipio (Gavà, Viladecans o Castelldefels).
- **Cosas que un juego puede quitar y volver a poner** (2027-01-01): `trees.hide(k, sí)` y `props.hide(k, sí)` dejan de
  dibujar el árbol o el objeto número k de sus datos (o lo devuelven), y `weather.setLamp(k, encendida)` apaga o enciende
  la farola que es el objeto k: su charco de luz, su halo y su reflejo. `trees.put(k, M, C, S, sitio)` da la matriz, el
  color y el estirado del tronco con los que se dibuja un árbol. Con eso Gava Circuit rompe lo que un coche se lleva por
  delante y lo dibuja cayendo; las colisiones no cambian (`omit` en `contacts()` y `sweep()` deja pasar árboles y postes).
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

## Tráfico

Calles para conducir y coches que circulan por ellas obedeciendo lo que enseñan los semáforos. Es parte del mapa, para
la conducción libre del juego de carreras y lo que venga después. `?trafico=1` (o `?trafico=N`, N coches) lo enseña
alrededor de la cámara; el texto de depuración dice cuántos coches hay y lo que cuestan.

- `src/world/roadGraph.js`: la red de calles. `const grafo = buildRoadGraph(vectores, props, { heightAt, parked: coches, statics })`
  antes de que las calles consuman el paquete de vectores (unos 370 ms con `statics`, 220 sin; no usa three.js y corre
  también en Node). 518 km de
  calles de las clases 1 a 9: nudos (los cruces del OSM, los extremos de cada calle y los cruces a nivel que no tienen
  nudo, con 3 m de tolerancia porque las calles medidas con LiDAR se movieron al centro de la calzada), tramos con sus
  carriles y su sentido (dirección única; etiqueta `lanes` o, si no, la anchura), los giros posibles en cada cruce (curvas
  de Bézier, qué giros se cruzan, también con los de los nudos a menos de 14 m), rotondas (las marcadas y los anillos de
  dirección única que se cierran sobre sí mismos, salvo los huecos de la mediana de una avenida), velocidad por clase
  (en ciudad y fuera) y por curva, ceda el paso y stop de las señales R1 y R2, y los 139 semáforos unidos al tramo que
  regulan, con su línea de parada (los que están en la esquina o al otro lado del cruce paran antes de él). Con `parked`
  (el paquete de coches aparcados) los carriles de cada tramo se apartan de las filas de coches aparcados (y se
  estrechan o pierden un carril si hace falta; las vías principales conservan los suyos); una calle de doble sentido
  de hasta 120 m que no da para dos carriles junto a sus coches aparcados se queda con uno solo para los dos sentidos
  (`grafo.edgeNarrow`), y el tráfico la pasa por turnos, un sentido cada vez, como hacen allí los conductores (los
  tramos más largos, caminos sobre todo, conservan sus dos carriles). Con `statics` (el mundo de colisiones,
  `world/collision.js`) los carriles también se apartan de lo que está fijo dentro de la calzada: muros, vallas,
  barandillas, setos, fachadas, árboles, farolas, contenedores y marquesinas (no los bolardos, que se pueden pisar, ni
  lo que queda por encima o por debajo de la calle), mirando un corte cada 3 m entre los cruces. Solo cuenta donde los
  carriles caben apartándose (movidos, más estrechos o con uno menos); si no caben, el tramo queda como sin ello: lo fijo
  nunca hace que una calle se pase por turnos ni que se suelte una fila de aparcados (en las piezas cortas de una plaza,
  el que espera para entrar en una calle por turnos tapa la salida del que viene). De los 700 km de carriles, los que
  tienen algo en medio bajan del 2,0 % al 1,6 % (`tools/review/trafico/carriles.mjs` lo mide y dice dónde, con
  `NOSTATICS=1` para comparar; lo que queda son sobre todo avenidas con un seto o una barandilla que el eje del OSM
  cruza y caminos entre muros, que un solo desplazamiento por tramo no resuelve). `tools/review/trafico/sim.mjs` ya
  construye la red así.
  `grafo.parkedInLanes` dice qué coches aparcados siguen en medio de un carril (unos 1 600 de 12 526: sobre todo
  coches que circulaban o esperaban cuando se tomaron el LiDAR y la ortofoto, a veces cruzados en una vía principal, y
  los que se arriman en los caminos estrechos y largos). Un juego con tráfico los quita con
  `cars.setHidden(grafo.parkedInLanes)` (no se dibujan) y `statics.setParkedSolid(grafo.parkedInLanes, false)` (no
  chocan); `setHidden(null)` y `setParkedSolid(lista, true)` los devuelven. Sin llamarlos, el mapa sale como siempre.
  - Los anillos de un solo nudo (pasillos de aparcamiento), los caminos de tierra, las calles peatonales y los túneles
    (el mapa no los dibuja) quedan fuera del tráfico; una calle que solo sigue hacia uno de ellos cuenta como fondo de
    saco al elegir por dónde ir.
  - `grafo.nearestLane(x, z, hx, hz, distMax)`: el carril bajo un punto (con rumbo, el que va en ese sentido).
  - `grafo.route(ax, az, bx, bz, { metric: 'time' | 'length', cars, hx, hz })`: el camino (A*) respetando los
    sentidos únicos y sin cambios de sentido salvo en un fondo de saco: tramos, nudos, puntos cada 3 m, longitud,
    tiempo y nombres de las calles (el destino vale en los dos sentidos de su calle; con `hx, hz` la salida va en el
    sentido de ese rumbo; con `cars` solo por calles del tráfico). Unos 0,5 ms por camino.
  - `grafo.spawnPoints(n, { x, z, r, minGap })`: puntos repartidos por las calles, para salidas y pruebas.
  - `grafo.lanePoint(tramo, carril, u)`, `grafo.movements(nudo)`, `grafo.signals`, `grafo.stopsOf(tramo)`.
  - `signalState(fase, t)`: 0 verde, 1 ámbar, 2 rojo, el mismo ciclo de 60 s que pintan las lentes de `props.js`
    (verde 26 s, ámbar 3, rojo 31; la fase de cada semáforo es la de su prop).
- `src/world/traffic.js`: el tráfico.
  `const trafico = new Traffic(grafo, { scene, models: await loadTrafficModels('assets/models/cars.glb'), count, radius, signalTime })`;
  cada fotograma `trafico.update(dt, foco, externos)`; `trafico.boxes` (Float32Array, 10 números por coche: x, y, z,
  rumbo hx, hz, medio largo, medio ancho, alto, velocidad, índice; `trafico.count` cajas); `trafico.dispose()`.
  - Conducen con el modelo IDM: siguen al de delante, se paran en rojo y en ámbar si les da tiempo, ceden al entrar en
    las rotondas y en los cruces (la vía principal primero, quien gira a la izquierda cede, luego quien llegó antes),
    no entran en un cruce del que no pueden salir y nunca se atraviesan (miran su camino contra las cajas de los demás;
    esperan un poco antes de la línea donde los giros de los otros les pasarían rozando, `movimiento.hold`, y se
    arriman a la derecha cuando uno viene de frente muy cerca). Los atascos en círculo se deshacen solos; un coche atascado mucho rato se retira cuando no se ve. Eligen por dónde
    seguir en cada cruce (más las calles principales, seguir recto y por la misma calle); casi nunca dan la vuelta (ni
    cambio de sentido ni por el hueco de una mediana) y no se meten en fondos de saco.
  - Aparecen y desaparecen alrededor del foco y fuera de la vista: coches y radio según el nivel de calidad (low 16 en
    210 m, medium 28 en 260 m, high 42 en 320 m, ultra 56 en 380 m). `trafico.camera = camara` basta para lo de la vista;
    un juego puede dar su propia prueba con `trafico.visible = (x, y, z) => …`.
  - Los mismos modelos y colores que los coches aparcados, instanciados por tipo y distancia, con luces de freno,
    intermitentes y luces de noche (`trafico.lights` de 0 a 1).
  - Los coches del juego: `externos` es una lista de `{ x, z, y, hx, hz, v, len, wid }`. Frenan ante ellos, se apartan
    si uno viene rápido por detrás y pitan si les cierran el paso (`trafico.onHorn = (x, y, z, i) => …`).
  - `trafico.stats` (coches, milisegundos de la simulación y de las instancias, retirados y por qué) y
    `trafico.explain(coche)` (por qué está parado y a quién cede).
  - Coches que se lleva el juego (un choque los saca de su carril): `trafico.loosen(i)` deja el coche `i` fuera de las
    reglas (suelta lo que ocupaba en los cruces y calles estrechas, pone los cuatro intermitentes) y sigue en
    `trafico.boxes`, así que los demás frenan ante él; el juego lo mueve con `trafico.setPose(i, x, y, z, ejes, v)`
    (ejes: hacia delante, arriba y a la derecha del modelo, 9 números). Se retira solo cuando nadie lo ve y lleva unos
    segundos quieto, o con `trafico.remove(i)`.

Coste medido: el grafo, unos 230 ms una vez al cargar (los giros de cada cruce se hacen cuando el tráfico llega a él;
los 16 908 del mapa, unos 160 ms en total). La simulación sin dibujo (Node) cuesta por fotograma una mediana de 0,13 ms
con 42 coches (high), 0,18–0,21 ms con 56 (ultra) y 0,04–0,05 ms con 16 (low), p99 por debajo de 0,5 ms. En el
navegador (high, 42 coches): 0,25–0,30 ms de media por fotograma (simulación unos 0,27 + instancias 0,015; p95 0,4 ms,
el reloj va a saltos de 0,1 ms), 9–15 llamadas de dibujo y de 48 000 a 127 000 triángulos más; en un móvil (844×390,
low) 16 coches, 0,15–0,17 ms y 3–5 llamadas (medido otra vez con `statics`, el 15/12/2026). Un camino con `route`,
unos 0,5 ms.

Pruebas (en `tools/review/trafico/`): `node --import ./three-hook.mjs sim.mjs [segundos] [sitio]` simula sin navegador
en el centro, la rotonda de la riera de Sant Llorenç, la avenida del Mar y un cruce con semáforos (solapes, carril,
rojos saltados, atascos, coste; `N=`, `R=`, `SEED=`, `JIT=1` con fotogramas desiguales como en un navegador, y
`WHY=1`, `OVL=1`, `MUT=1`, `TRACE=x,z,r` explican los atascos y los choques);
`node --import ./three-hook.mjs plano.mjs x z [radio] [segundos]` dibuja el plano de la red y del tráfico en un PNG;
`flock /tmp/claude-1000/gc-pruebas.lock nice -n 15 node trafico.mjs` lo prueba en el navegador en los mismos sitios,
con capturas a pie de calle, desde arriba y en un móvil (844×390).

## Noche y lluvia

El tiempo es parte del mapa (`src/world/weather.js`, con los trozos de sombreador en `src/world/weatherShader.js`):
noche con luna, estrellas y el resplandor del área metropolitana, farolas encendidas, ventanas y escaparates con luz,
lluvia con suelo mojado, charcos, cortina de agua y rayos. **De día y en seco no hace nada**: cada trozo nuevo de
los sombreadores va dentro de `if (uWxOn > 0.5)` (y lo del cielo, de `skyWx`), que vale 0 mientras no haya noche,
lluvia ni suelo mojado, y el día sale exactamente como antes.

```js
const weather = new Weather(renderer, scene, { atmo, terrain, props, autoExp });
weather.set({ night: 1, rain: 1, lightning: true, instant: true });  // night 0..1, rain 0..1 (wet y puddle la siguen)
weather.update(dt, camera);                                           // cada fotograma, antes de atmo.update
weather.patch(material) / weather.patchScene(grupo);                  // materiales que no son del mapa (coches de un juego)
weather.setCarLights([{ x, y, z, dx, dy, dz, r, g, b, range, kind, spread }]);   // faros de un juego (hasta 12)
weather.setGlints([{ x, y, z, gy, r, g, b, size, len }]);             // sus reflejos en el asfalto mojado
weather.reflOut = true;   // el suelo mojado dice en su alfa (2,5..3) cuánto espejo es, para un posproceso que alargue los reflejos
weather.onLightning = (segundosHastaElTrueno, fuerza) => { … };      // para el sonido
```

En la página: `?hora=noche` (o `anochecer`), `?lluvia=1` (o 0..1), `?mojado=1` (suelo mojado sin lluvia), `?rayos=1`.
Por ejemplo http://127.0.0.1:8151/?hora=noche&lluvia=1&rayos=1.

- **Farolas** (las ~21 500 de `props`): cada una pinta su charco de luz en una textura vista desde arriba (520 m
  alrededor de la cámara en alta, 420 en media, 320 en baja; se rehace solo al moverse un octavo de ella) y los
  materiales del suelo, las fachadas, los árboles y los coches la leen como una luz más, con la altura media de las
  farolas guardada en el canal alfa para que una fachada se ilumine hasta su altura y no más. Sodio naranja en unas
  zonas, LED neutro o cálido en otras (por manzanas de 190 m), alguna fundida. La bombilla se ve como un halo de cara
  a la cámara (más grande con lluvia) y en el suelo mojado cada farola deja su reflejo alargado hacia quien mira.
  En calidad baja y media la luz de las farolas es solo difusa (`WX_CHEAP`); en alta y ultra, con brillo.
- **Ventanas** (`buildingMaterials.js`): de noche se encienden un tercio, cálidas, blancas o frías, alguna con el
  parpadeo de la tele y cortinas; los portales, los escaparates (la mayoría cerrados) y los rótulos.
- **Lluvia**: el suelo se oscurece y brilla según lo que absorbe cada cosa (asfalto, acera, tierra, tejas, fachadas),
  con charcos donde el suelo es llano que reflejan y tienen ondas; los coches aparcados y los árboles, también
  mojados. Cortina de gotas alrededor de la cámara (2 200, 5 000 o 9 000 según la calidad): trazos de menos de un
  píxel con su borde suavizado, muy transparentes, todos con la misma inclinación y tan largos como lo que cae la
  gota en el tiempo de la foto más un poco de lo que se mueve la cámara; casi no se ven contra el cielo oscuro y sí a
  contraluz, junto a las farolas y en el haz de los faros. La lluvia se nota sobre todo en el suelo: los charcos son
  casi espejos (reflejan el cielo y las fachadas también de día) y cada farola, faro, piloto o ventana deja en el
  asfalto mojado su reflejo alargado hacia quien mira. Salpicaduras en el suelo (ninguna en baja), cielo cubierto,
  luz gris y niebla. Rayos: un destello que ilumina las nubes y la calle y, a veces, el rayo en el horizonte.
- **Reflejos largos** (para un juego con posproceso): con `weather.reflOut = true` las calles y el terreno escriben
  en el alfa de la imagen, de 2,5 a 3, cuánto refleja cada punto del suelo mojado (`uWxReflOut`; apagado de serie y
  de día en seco); el posproceso del juego estira hacia abajo, solo ahí, lo que brilla (las luces), como las estelas
  de luz de una calle mojada de noche.
- Lo que cambia en las piezas calibradas con fotos (todo añadido y apagado por defecto):
  - `src/world/sky.js`: el cielo de noche y el cubierto (`SKY_WX_GLSL`, solo si `skyWx` no es cero), y
    `atmo.setWeather({ night, overcast, rain })` / `atmo.setFlash(f)`. El cielo de noche cubierto es pardo muy
    oscuro, con el resplandor de la ciudad hacia el horizonte. Con la noche, el sol pasa a ser la luna (luz
    fría y muy baja), el cielo ambiente baja a lo de una noche en ciudad, la exposición base sube y las sombras del sol
    se apagan (de noche no hay sombras de luna que se vean entre las farolas); con lluvia, luz gris y pareja, más
    niebla. `setSun()` guarda la luz del día que calcula y, sin tiempo, la deja tal cual: el día no cambia.
  - `src/render/exposure.js`: `autoExp.targetMul` (1 de serie) multiplica el gris al que apunta la exposición
    automática: una foto de noche es más oscura que una de día (0,32) y una de día nublado algo menos (0,82). El
    tiempo también acota `min`/`max` de noche para que la medida no suba la calle a brillo de día.
  - `src/render/grade.js` no cambia.
- Materiales de fuera del mapa: `weather.patch()` engancha la luz de farolas y faros y el mojado a cualquier
  `MeshStandardMaterial` (la página engancha así el agua, las cortezas, el césped y los edificios singulares).

Coste medido (alta, 1280×720, RTX 3060 Ti; `tools/review/shot/clima.mjs`, tres sitios de la ciudad): el tiempo no
encarece el fotograma. De día, 13,9–15,8 ms y 286–334 llamadas de dibujo; de noche, con lluvia o las dos cosas,
11,5–13,0 ms y 191–255 llamadas, porque bajo el cielo cubierto y de noche se apagan las sombras del sol (unas 90
llamadas menos), que pagan la textura de las farolas, la cortina de agua (una sola llamada) y los halos. El día queda
igual: mismas llamadas y misma exposición en seis sitios, y la diferencia de píxeles entre antes y después del
tiempo es la de las hojas que mueve el viento. Herramientas:
`node tools/review/shot/clima.mjs <carpeta> [A,B,C] [day,night,rain,nightrain]` (capturas y coste de cada tiempo en
cada sitio) y `node tools/review/shot/wxdbg.mjs` (prueba pasos de JavaScript sobre la página con capturas) y, para el juego,
`node tools/review/clima/sonda.mjs <circuito> <hora> <clima> <t> <carpeta> '<js>'…` (una carrera parada en el segundo t
y una captura tras cada paso), siempre con
el cerrojo (`flock /tmp/claude-1000/gc-pruebas.lock nice -n 15 …`).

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

**Calzada y acera, regla a regla** (`step_vectors`, 2026-12-19). La calzada sale de los bordillos medidos (AMB 1:1000)
y del LiDAR, y la acera es lo que queda entre la calzada y las fachadas. Lo que se corrigió al repasar el mapa con los
circuitos del juego de carreras encima:

- **Por el eje de una calle se puede pasar**: `snap_asphalt_to_curbs` ya no deja una lengua de acera cruzando el eje de
  una calle de coches (`_axis_through`); antes un bordillo mal emparejado cerraba el paso.
- **Un coche aparcado no es una isleta**: los huecos que el LiDAR abría en la calzada bajo furgonetas y coches (con su
  altura y su tamaño) se rellenan; las isletas de verdad se quedan.
- **El color del asfalto** se mide solo donde la ortofoto enseña asfalto (ni bajo copas de árbol ni sobre pintura o
  coches de color).
- **Los caminos sin asfaltar no tienen acera** a los lados.
- **Jardineras** (`ct1m_medians`): una línea de parterre que se cierra sobre sí misma dentro de la calzada es una
  jardinera, no una mediana: se recorta de la calzada con su forma (antes se dibujaba como una tira de seto por
  mitad de la calle y dejaba pasos de 2 m). Si está plantada lleva su seto a lo largo; si da a un bordillo, el hueco
  hasta él se cierra. Las de más de 40 m² son **jardines** (la isla de una rotonda, una plaza con su fuente): suelo
  abierto, sin acera ni seto. En el último pase: 128 jardineras sin plantar, 14 plantadas, 27 pegadas a un bordillo
  y 37 jardines.

Herramientas de repaso del suelo, en `tools/review/suelo/` (leen la geometría de `cache/raw/_cache/vectors_geo.pkl`):
`mide.py <geo.pkl> [<geo de antes.pkl> [cambios.json]]` (hectáreas de calzada y acera, metros de eje que caen sobre
acera, isletas por tamaño y, con dos geometrías, lo ganado y lo perdido pieza a pieza), `compara.py <salida.jpg>
"x,z,radio"…` (la ortofoto junto al mapa, o antes | después con `ANTES=`), `islas.py` (los huecos de la calzada) y
`ejes_en_acera.mjs` (los tramos de eje sobre acera, desde el juego). Antes de dar por buena una regla nueva: copia de
la geometría anterior en `cache/respaldo/`, `mide.py` contra ella y hojas de antes y después de los sitios que cambian.

**El suelo bajo las calzadas** (`tools/mapbuild/terrain.py` y `roadgrade.py`, 2026-12-20). Fuera de la zona LiDAR el
relieve sale del MDT05 del IGN, que guarda **metros enteros**: una carretera que sube al 5 % era una escalera con un
escalón de 1 m cada 20 m (en la subida de Begues la pendiente saltaba de 1,7 % a 13,7 % y los coches despegaban).
Lo que hace ahora `build_near`, en orden:

- `dequantize`: suaviza el MDT sin apartarse más de medio metro de lo guardado (tres pasadas de σ 24, 12 y 6 m con
  tope de ±0,5 m y un gaussiano final de 4 m).
- `merge_lidar`: el LiDAR de 0,5 m se queda tal cual; fuera, el MDT se corrige con la diferencia LiDAR − MDT de la
  franja de contacto, extendida hacia fuera y apagada en 400 m (antes se fundían en los últimos 60 m del LiDAR y
  quedaba un escalón en el borde).
- `roadgrade.grade`: el perfil de cada vía con firme (clases 1 a 9 y pistas) cada 2 m, la mediana de cinco puntos del
  LiDAR fino sobre el eje (o la malla fuera de él), suavizado con un spline sobre toda la red a la vez para que las
  calles coincidan en los cruces (λ 16 m con LiDAR y 60 m sin él, tolerancia 0,35 y 1,0 m). Las muestras a más de 1 m
  de un perfil largo de referencia (una riera bajo la calle, un tablero encima) no cuentan y el perfil las salta. En
  la malla, la calzada queda a la altura de su perfil, con la inclinación transversal que mide el LiDAR (hasta un 7 %;
  la mitad de las calles tienen 1,3 % o más) hasta 1 m más allá del bordillo (2 m sin LiDAR) y al menos a 4,5 m del
  eje; después un talud vuelve al terreno en 3 m (20 m sin LiDAR, donde nadie midió el talud y uno más estrecho que
  la malla deja celdas retorcidas). Junto a una calle medida, lo que esté a otro nivel (más de 1,5 m) se queda; bajo
  un tablero de puente el suelo no sube nunca; los últimos 12 m de una calle que acaba en un puente quedan como se
  midieron.

Resultado, medido con las herramientas de abajo sobre los ejes de las calles de coches: cambios bruscos de pendiente
(más de 7 puntos entre los 5 m de antes y los de después) 739 → 240 (zona LiDAR 472 → 189, borde 19 → 12, MDT
248 → 39); calzada inclinada de lado más de un 8 %: 7,2 → 3,0 km en el LiDAR y 16,1 → 0,8 km fuera; distancia del eje
del juego al LiDAR fino: 2,3 → 1,6 cm de media y 18 → 12 cm en el p99 (en los bordes de la calzada, igual: 4,4 cm). En
la subida de Begues la pendiente va de 1,7 a 8,3 % sin badenes (antes de 2,4 a 11,8 %). El 94,6 % de los nodos de la
zona LiDAR se mueve menos de 5 cm; los edificios conservan planta y altura y su pie sigue al terreno (en el LiDAR, el
93,5 % se mueve menos de 5 cm y ninguno más de 0,43 m). Los tableros de puente pasan de 70 a 68: los dos que se
pierden están fuera de la zona de juego (el puente del passeig de la Pineda sobre la C-31 en Castelldefels, que era
una rampa, y uno de una pista sobre una cuneta) y se pierden ya al quitar los metros enteros, sin explanar nada.
Variantes probadas y descartadas: respetar el otro nivel desde el mismo bordillo (saltos en el LiDAR 222 → 275),
escribir cada calzada por encima de los taludes de las demás (fuera del LiDAR 39 → 50 saltos y 0,8 → 2,0 km de
calzada torcida) y un talud de 6 m fuera del LiDAR (celdas retorcidas más de 1 m: 1.533 → 4.844, un damero de luz al
borde de las carreteras de montaña; con 20 m, 1.062). Lo que queda: más de la mitad de los 189 saltos de la zona
LiDAR están junto a puentes y túneles (rampas de autopista sin puente en OpenStreetMap, estribos); el resto son
celdas de muro de contención que cruzan un eje, rampas de garaje y rieras bajo calles sin puente.

**Sombreado del terreno** (`src/world/terrain.js`): las teselas no llevaban atributo `normal` y three.js sombreaba
cada triángulo plano (`FLAT_SHADED`, la normal de las derivadas de pantalla) sin usar la normal suave que el shader
calcula del mapa de alturas; cada celda retorcida se veía como un triángulo claro junto a uno oscuro. Ahora llevan
una normal de relleno y el terreno se sombrea liso.

Después de cambiar el terreno hay que rehacer lo que guarda su altura: `terrain buildings trees props`. Para probar
un paso sin tocar la caché, `GAVA_CACHE=<carpeta>` le da otra (con enlaces a los `.pkl` que no cambian).
Herramientas, en `tools/review/terreno/`: `saltos.mjs [--alturas <carpeta>] [--json f] [--antes f]` (los saltos y la
inclinación lateral por zona, desde el juego, con los tableros de puente; `saltos_antes.json` y `saltos_despues.json`
son las listas de este cambio), `pendientes.py` (lo mismo sobre la malla desnuda), `cambios.py A B` (nodos que
cambian por zona y tamaño, celdas retorcidas y las manchas mayores), `fidelidad.py A [B…]` (la malla frente al LiDAR
fino en eje y bordes), `perfil.py` (perfil y pendiente a lo largo de una línea o de una pista de Gava Circuit en
varios terrenos), `edificios.py A B` (el pie de los edificios), `tableros.mjs A [B]` (los tableros que se pierden o
nacen) y `fotos.sh <sufijo>` (nueve vistas 3D de control con `gavanite-qa`, en `fotos/`, fuera del repositorio).

**Los árboles** (`step_trees`, `src/world/treeGen.js` y `trees.js`, 2026-12-20). Cada árbol del paquete es una
posición, una altura y un radio de copa medidos (LiDAR del ICGC y troncos del 1:1000 del AMB) y una especie por el
sitio. Lo que se corrigió al mirar la avinguda de l'Eramprunyà desde un móvil:

- **Nada de árboles de balcón**: la máscara de edificios con la que el LiDAR busca copas se ensancha 1,5 m (antes
  0,5 m), lo que sobresalen balcones, toldos y aleros; un balcón con plantas salía como un árbol de 17,7 m pegado a
  la fachada. Se van 5.405 copas falsas (el 97 % a menos de 3 m de un edificio; en la ortofoto, verde mediano −1
  frente a 16 de las que se quedan). Un tronco medido sin copa detectada toma la altura del modelo de copas sin
  contar los píxeles de edificio (2.185 árboles pequeños dejan de medir lo que el bloque) y un radio de 0,28 × la
  altura hasta 2,6 m y, pasado eso, hasta 0,8 × la distancia al tronco vecino (máximo 4,5 m: los plátanos de 15 m
  de una rambla salían con copa de 2,6 m); 3.795 copas crecen, sin cambiar posiciones, alturas ni especies (árboles
  con alto/radio de más de 4: 6.937 → 4.801).
- **El modelo no se estira**: antes cada modelo se escalaba distinto en alto y en ancho para llegar a lo medido, y un
  árbol de 4 m de copa medido con 17 m quedaba como un palo con una bola encima. Ahora la copa toma el radio medido
  con escala uniforme y solo lo que queda por debajo de la copa (tronco y arranque de las ramas) se alarga o se
  acorta (atributo `aShape`, en el shader de hojas, de corteza y de sombra).
- **Árboles que crecen rama a rama**: pino piñonero (tronco alto y copa en paraguas), pino carrasco (abierto, de
  matas), plátano (tronco a 4 m que se abre en ramas que suben), frondoso de calle y olivo salen de un esqueleto de
  tronco, ramas y ramitas con las hojas en las puntas; la luz del cielo dentro de cada copa se calcula con una rejilla
  de densidad (las hojas de dentro, más oscuras). Palmeras, ciprés y arbusto siguen con su forma, con texturas nuevas.
- **Corteza de verdad**: seis cortezas pintadas con su mapa de normales (piñonero de placas, gris de surcos, plátano
  a manchas, base de hojas de palmera, gris lisa y fibra de washingtonia), con colores medios de corteza real (antes
  un albedo de 0,08 para todas: troncos negros en la sombra).
- **Cada árbol distinto sin más llamadas de dibujo**: cada instancia deja fuera un 14 % de sus hojas (otras en cada
  árbol) y gira la textura de las hojas a su manera.
- **Vista despejada para los juegos** (2026-12-21): `treeUniforms.uFocus` (x, y, z: lo que se mira, el jugador; w: un
  radio) y `treeUniforms.uNearFade` (un radio alrededor de la cámara) aclaran con un tramado de 4×4 las hojas que
  quedan entre la cámara y ese punto o pegadas a la cámara. La copa se abre sin saltos y su sombra sigue. En el visor
  del mapa van a 0 (apagado); Gava Circuit los pone cada fotograma (1,5 y 2 m) y así la cámara que sigue al coche ya
  no se mete en una copa. Las hojas lejanas salen del cálculo con una sola comparación.
- **Los troncos, del derecho** (2027-01-01): los triángulos de troncos y ramas estaban puestos al revés, así que de cada
  tronco se veía la cara de dentro de la pared del fondo, con la luz del lado contrario. Ahora miran todos hacia fuera
  (5.958 triángulos entre las nueve especies y sus tres detalles); mismas instancias, medidas y llamadas de dibujo.
- **El viento, también en la sombra** (2027-01-02): antes solo se movían las hojas, cada árbol hacia un lado distinto, y
  su sombra en la calle estaba quieta. Ahora hojas, madera y pasada de sombras usan la misma función (`windBend`, en
  `WIND_GLSL` de `trees.js`): el árbol se dobla de 1 m para arriba con una brisa de mar que llega a rachas por la calle, y
  las ramas cabecean más cuanto más lejos del tronco. Por debajo de 1 m no se mueve nada (el tocón que deja un juego casa
  con el tronco) y un árbol que un juego dibuja cayendo se queda quieto en los primeros 14°. `treeUniforms.uWind` lo sube, lo baja
  o lo apaga (0). Cuesta 0,1 ms por fotograma o menos, medido alternando los materiales de antes y los de ahora.
- **Los coches aparcados y el tráfico viajan comprimidos** (2027-01-02): `assets/models/cars.min.glb`, 0,66 MB en vez de 1,73
  (0,27 por la red en vez de 0,65). Los modelos se abren con `loadGLB` (`src/core/gltf.js`), que lleva el descompresor de
  meshopt de three; los números que salen son los mismos, en metros. Al rehacer el modelo con `tools/blender/build_cars.py`
  se comprime con `tools/modelos/comprime.mjs`, de Gava Circuit. `cars.glb`, sin comprimir, se queda donde estaba: lo piden
  las versiones de Gava Circuit hasta la 0.27 y los navegadores que tengan en caché un módulo de antes, que no llevan
  descompresor. El código sigue diciendo `cars.glb`, y es `src/world/carScene.js` quien pide el comprimido. Si no se puede
  abrir (la red, o un navegador sin WebAssembly), los coches salen como cajas de su tamaño y el mapa abre igual.

Coste, con `coste.mjs` en un RTX 3060 Ti a 1280×720 (dibujo + sombras, sin posproceso): los árboles pasan de 1,8 a
2,1 ms en la vista del móvil y quedan igual o mejor en el pinar (3,2 → 3,3) y el monte (3,3 → 2,0); las mismas
llamadas de dibujo y del orden del doble de triángulos (lo que más pesa son los cerca de 100 m, `LOD_D`).
Herramientas, en `tools/review/arboles/`: `galeria.html` (las nueve especies con los materiales del juego, `?one=N`
encuadra una, `?tex=1` enseña las texturas), `hoja_especies.sh <etiqueta>` (hoja de contactos de las nueve),
`modelos.mjs [antes]` (triángulos y medidas de cada modelo), `caras.mjs [treeGen.js]`
(que todos los triángulos de los troncos miren hacia fuera), `antes.html` (el juego con los árboles de antes del
cambio, datos incluidos), `antes_despues.sh [vista…]` (antes | después desde los mismos sitios, con la referencia de
Street View en `sv/`) y `coste.mjs <pose>` (lo que cuesta dibujarlos, antes y ahora). Fotos y capturas quedan fuera
del repositorio.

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

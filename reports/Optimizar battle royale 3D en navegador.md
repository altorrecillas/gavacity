# Domar la memoria antes que los fotogramas

Para que GavaNite se pueda jugar en casi cualquier dispositivo, el primer obstáculo es la memoria, no la tasa de fotogramas. Hoy el juego mantiene ~865 MB de heap JS con los ~480 chunks construidos a la vez. Eso ya supera lo que un iPhone tolera antes de que iOS cierre la pestaña sin avisar. Según ingenieros de WebKit, el límite blando es de ~1,5 GB, menor en modelos con poca RAM y bastante menor en la práctica. CrazyGames, además, exige que el juego vaya fluido en Chromebooks de 4 GB. Las fuentes apuntan a este orden de trabajo:

1. Medir por pasada y por dispositivo.
2. Convertir el streaming por áreas ya planificado en una caché LRU con presupuesto en bytes y un LOD lejano siempre residente.
3. Cuantizar la geometría de los chunks (posiciones de 16 bits), que reduce su RAM y VRAM a la mitad o menos.
4. Reducir el arranque de 40 MB a un núcleo de 5–20 MB, con nombres con hash y caché propia en un Service Worker, porque GitHub Pages fuerza `max-age=600` y limita la transferencia a 100 GB/mes.
5. Pasar las texturas a KTX2/ETC1S, que ocupa 8 veces menos VRAM que RGBA8. En el atlas fijo de ortofoto (2048², ~21 MB) el ahorro es de solo ~18 MB; donde más rinde es en las texturas de fachadas y materiales.
6. Solo entonces, atacar el coste por fotograma: 1–2 materiales por chunk con texturas en array, poda de emisores de sombra, impostores para los 590 000 árboles, y eliminar o aprovechar la pasada previa de profundidad del GTAO.
7. Al final, escalar resolución, sombras, AO y antialiasing por niveles.

Los primeros pasos no restan calidad en la RTX 3060 Ti; al contrario, liberan margen que luego se reinvierte en el nivel alto. Quedarse en `WebGLRenderer` es la decisión correcta hoy, por tres motivos:

- La única medición reciente sitúa `WebGPURenderer` en ~2× más CPU por fotograma (r183).
- Migrar obligaría a reescribir todo el GLSL de `onBeforeCompile` y la cadena de `EffectComposer`.
- En junio de 2026 solo ~68 % de los jugadores de Poki tenía WebGPU, frente a ~98 % con WebGL2.

La evidencia es desigual: hay pocas mediciones duras y muchas opiniones de practicantes. Además, ningún juego de navegador publicado intenta un mundo fotorrealista de 5×6 km. Por eso «casi todos» exige un nivel bajo muy austero, telemetría propia y un sondeo de dispositivo que avise con claridad a quien no llegue al mínimo, como hizo Roblox.

*Leyenda de evidencia, usada en todo el informe:*

- *[medido]: cifra de una medición, telemetría o encuesta.*
- *[oficial]: documentación, notas de versión o declaración de mantenedores o de ingenieros del navegador.*
- *[anécdota]: informe aislado de foro o de bug.*
- *[opinión]: recomendación de un practicante.*
- *[inferencia]: deducción de este informe a partir de las fuentes, sin medir en GavaNite.*
- *(pre-2025): la fuente es anterior a 2025.*

## Diez cambios priorizados: primero bytes, luego pasadas, después píxeles

El tipo de fallo dicta el orden. Primero va lo que provoca fallos binarios (la pestaña se cierra o el jugador abandona la carga), porque ningún ajuste gráfico rescata ese dispositivo. Después va lo que no baja al reducir la resolución: CPU, draw calls y pasadas de geometría. Por último va lo que sí se escala por niveles, el coste por píxel. Los ocho primeros cambios no afectan a la calidad en el equipo de referencia.

| # | Acción | Ganancia esperada | Evidencia | Fuente |
|---|---|---|---|---|
| 1 | **Medir por pasada y dispositivo**: `renderer.info` por pasada, ms de CPU por `render()`, ms de GPU con timer queries (stats-gl), bytes con `webgl-memory`, instantánea de heap. Probar en Android de gama media, iPhone y Chromebook o portátil con iGPU tras 3–5 min de juego | No ahorra nada por sí solo, pero dice si el cuello está en CPU, GPU o memoria | [oficial]/[opinión] | [stats-gl](https://github.com/RenaudRohlinger/stats-gl), [PR #31944](https://github.com/mrdoob/three.js/pull/31944) |
| 2 | **Streaming con LRU en bytes**, colas con prioridad y cancelación, LOD lejano residente y liberación de las copias CPU de la geometría ya subida | ~−90 % de geometría de detalle residente (≈50 de 480 chunks en 1 km de radio) | [inferencia aritmética] sobre un patrón [oficial] | [3DTilesRendererJS](https://github.com/NASA-AMMOS/3DTilesRendererJS/blob/master/src/core/renderer/API.md) |
| 3 | **Geometría cuantizada** (posiciones de 16 bits relativas al chunk) con el códec meshopt sobre los packs propios, sin Draco | De ~32 a ~12–16 B por vértice; meshopt decodifica 28–61× más rápido que Draco | [inferencia aritmética] + [medido, pre-2025] | [gist de zeux](https://gist.github.com/zeux/b48678a44944187c16f55ad6cca45e78) |
| 4 | **Arranque de 5–20 MB** (código, LOD lejano, zona de salto); nombres con hash y Service Worker con caché primero; CDN delante cuando el tráfico se acerque a los 100 GB/mes de Pages | En otro juego de Poki, 40 MB daban 29,5 s de carga mediana y ~50 % de conversión; 6 MB, 3,7 s y 72 % | [medido] | [Poki](https://poki.com/blog/what-makes-high-quality-browser-game) |
| 5 | **Texturas en KTX2/ETC1S** (fachadas y materiales; UASTC solo para normales), un único `KTX2Loader` y subidas limitadas por fotograma | 8× menos VRAM por textura; el atlas fijo de ortofoto (2048²) pasaría de ~21 a ~2,7 MB | [oficial] (fórmula) + [medido, proveedor] | [McCurdy](https://www.donmccurdy.com/2024/02/11/web-texture-formats/), [Ludicon](https://www.ludicon.com/castano/blog/?p=1570) |
| 6 | **1–2 materiales por chunk** con `DataArrayTexture`; fusionar dentro del chunk, nunca entre chunks; HLOD por grupos de chunks | ~8 → 1–2 draw calls por chunk y pasada; fusionar entre chunks sube los triángulos un 59 % | [inferencia] + [medido, solo conteos] | [Paprika3D](https://paprika3d.com/docs/guides/threejs-too-many-meshes-merge-or-instance) |
| 7 | **Podar emisores de sombra**, `SunLight` con 2 cascadas y proxies de sombra por chunk | Con todo proyectando sombra, los triángulos dibujados pasaron del 13 % al 53 % (~15 fps menos en un móvil medio) | [medido, pre-2025] | [foro three.js](https://discourse.threejs.org/t/enabling-cast-shadow-on-meshes-makes-frustum-culling-less-efficient/27241) |
| 8 | **Árboles con InstancedMesh2** (BVH, LOD, LOD de sombra) e impostores hemi-octaédricos con casco convexo | −30 % de píxeles de overdraw con el casco; coste de CPU independiente del número de árboles | [medido por autores] | [foro: bosque de impostores](https://discourse.threejs.org/t/a-forest-of-octahedral-impostors/85735), [Cinevva](https://app.cinevva.com/blog/2026-05-04-open-world-browser-part-19-imposters) |
| 9 | **AO sin pasada extra y a media resolución**; en niveles bajos, N8AO Performance con `halfRes` o AO horneado | Una de las tres pasadas de geometría menos; AO a media resolución 2–4× más rápido | [inferencia] + afirmación del autor | [GTAOPass](https://threejs.org/docs/pages/GTAOPass.html), [N8AO](https://github.com/N8python/n8ao) |
| 10 | **Niveles con controlador de resolución**, tope de 30 fps en móvil, bandera de fallo de sesión y `compileAsync` de todas las variantes | La escala de render es la palanca inmediata; en un proyecto, la tarea de arranque más larga bajó de 1,9 s a 0,42 s | [oficial]/[medido, un proyecto] | [drei](https://drei.docs.pmnd.rs/performances/performance-monitor), [PR #833](https://github.com/ch-bas/threejs-sims-house-builder/pull/833) |

El paso 1 condiciona todo lo demás. Con cuatro llamadas a `render()` por fotograma, `renderer.info` se reinicia en cada una. Hay que leerlo tras cada pasada o desactivar `autoReset` [inferencia]. El tiempo de GPU por pasada exige `EXT_disjoint_timer_query_webgl2`, que es lo que usa stats-gl. Safari solo lo expone activando una opción de WebKit [oficial] ([stats-gl](https://github.com/RenaudRohlinger/stats-gl)), y Firefox ofrecería solo la variante antigua de la extensión [anécdota] ([Mozilla, bug 1328882](https://bugzilla.mozilla.org/show_bug.cgi?id=1328882)). Algunos drivers devuelven tiempos erróneos, así que conviene leerlos en relativo [anécdota] ([figma/webgl-profiler](https://github.com/figma/webgl-profiler)). Una captura de Spector.js muestra qué dibuja cada pasada. Una grabación de rendimiento de DevTools revela pausas de recolección de basura y el coste de `updateMatrixWorld` [opinión] ([Utsubo](https://www.utsubo.com/blog/threejs-best-practices-100-tips)). Los mantenedores insisten en medir tiempo de fotograma, no en contar llamadas. Mugen87 rechazó fusionar `InstancedMesh` en un `BatchedMesh` como optimización general, porque reducir llamadas no garantiza reducir el tiempo [oficial] ([PR #31944](https://github.com/mrdoob/three.js/pull/31944)).

## La memoria es el muro: 865 MB de heap no caben en un iPhone

### iOS tolera 1,5 GB sobre el papel y bastante menos en la práctica

La cifra más sólida procede de ingenieros de WebKit. Los procesos WebContent del iPhone tienen un límite blando de **~1,5 GB**, algo menor en modelos con menos RAM. Por encima de él, jetsam puede cerrar la pestaña si hay presión de memoria, y la recomendación explícita es diseñar para no superarlo [oficial] ([WebKit, bug 277848](https://bugs.webkit.org/show_bug.cgi?id=277848)). Otro ingeniero precisó dos cosas [oficial] ([WebKit, bug 268816](https://bugs.webkit.org/show_bug.cgi?id=268816)):

- En un iPad de 8 GB el límite ronda los 4 GB.
- La «Gigacage», que aloja typed arrays y memoria Wasm, admitía 2 GB en iOS y se amplió en 2024.

Los registros de jetsam que publican los desarrolladores encajan con esto: 1536 MB «InactiveSoft» en un iPhone SE y 2048 MB «ActiveHard» en un iPhone 17 Pro de 12 GB [anécdota] ([Apple Developer Forums 823061](https://developer.apple.com/forums/thread/823061)). Sin embargo, desarrolladores de Unity hablan de **~500 MB** por pestaña en iPhones de 4 GB y de equipos antiguos que no arrancan ni con 100 MB [anécdota, pre-2025] ([Unity Discussions](https://discussions.unity.com/t/webgl-memory-increment-issue-and-crash-on-ios/894771)). En el foro de three.js también se citan límites de VRAM de unos 500 MB en iOS antiguos [anécdota] ([foro three.js](https://discourse.threejs.org/t/issues-with-complex-scene-on-ios/46356)).

Las dos cifras se contradicen menos de lo que parece. 1,5 GB es el techo sin presión en iPhones modernos. El límite es blando, así que con otras apps en memoria el sistema cierra la pestaña antes. Baja también en modelos con menos RAM, y en 2017 era de 840 MB ([WebKit, bug 171944](https://bugs.webkit.org/show_bug.cgi?id=171944)). Además, Unity necesita un heap Wasm contiguo, cuyo crecimiento falla mucho antes que el límite del proceso [oficial] ([manual de Unity 6.6](https://docs.unity.com/en-us/engine/6000.6/manual/platform-specific/webgl/develop/memory)). Apple añade que el límite no es un número fijo, porque depende de la RAM y de la carga del sistema, y rechazó ampliarlo ([Apple Developer Forums 741624](https://developer.apple.com/forums/thread/741624); [WebKit, bug 274637](https://bugs.webkit.org/show_bug.cgi?id=274637)). No está confirmado si la memoria del proceso de GPU cuenta para el límite de la pestaña.

La lectura operativa es tratar 1,5 GB como una línea que nunca se roza y diseñar el nivel bajo para **~600–700 MB de pestaña completa** [inferencia]:

- heap JS: ≤250–300 MB;
- texturas: ≤150–200 MB;
- geometría: ≤100 MB.

Con 865 MB solo de heap JS, GavaNite hoy no cabe.

El fallo, además, es silencioso. iOS cierra la página y la recarga en bucle hasta mostrar «A problem repeatedly occurred». No llega a JavaScript ningún error de memoria ni salta antes `webglcontextlost` [anécdota, bug abierto] ([WebKit, bug 300782](https://bugs.webkit.org/show_bug.cgi?id=300782)). En el foro de three.js, un mapa de sombras de 4096² bastó para provocarlo en un iPhone, y bajarlo a 2048 lo resolvió [anécdota] ([foro three.js](https://discourse.threejs.org/t/a-problem-repeatedly-occurred-in-safari-when-shadow-map-size-too-big/44542)). La única señal es la propia recarga, así que hace falta una bandera de fallo [inferencia]: escribir en `sessionStorage` el nivel que se va a cargar antes de pedir los recursos pesados, borrarla tras unos segundos de juego estable y bajar un nivel si sigue ahí al arrancar.

En Android no hay un límite por pestaña publicado. Los fallos a partir de ~256 MB en Chrome de 32 bits son de 2020 [anécdota, pre-2025] ([Unity Discussions](https://discussions.unity.com/t/android-chromium-unable-to-grow-allocated-memory-above-256mb-confirmed/818820)). En el bug de WebKit citado, un comentario de 2026 sostiene que un Android equivalente carga entre 4 y 16 veces más memoria que un iPhone [anécdota]. La referencia práctica es CrazyGames [oficial] ([CrazyGames](https://docs.crazygames.com/requirements/technical/)):

- Desactiva el juego en ChromeOS si no va fluido con **4 GB de RAM**.
- Fuerza DPR 1 en iOS y en Android con poca memoria.

`navigator.deviceMemory` solo existe en Chromium y da valores muy gruesos [oficial] ([MDN](https://developer.mozilla.org/docs/Web/API/Navigator/deviceMemory)). En iOS no queda más remedio que suponer un nivel bajo o medio.

### Un presupuesto en bytes, no en chunks, gobierna el streaming

El streaming por áreas ya planificado es la pieza de mayor alcance, y el ecosistema ya ha resuelto el patrón. 3DTilesRendererJS (NASA-AMMOS) combina tres mecanismos [oficial] ([API de 3DTilesRendererJS](https://github.com/NASA-AMMOS/3DTilesRendererJS/blob/master/src/core/renderer/API.md)):

- una LRU con presupuesto en bytes, de mínimo ≈322 MB y máximo ≈430 MB por defecto;
- colas de prioridad acotadas, de 6 trabajos por defecto y 5 de parseo;
- la retirada de la escena de lo que sale del frustum.

Su lección menos obvia es que, con la caché llena, no se cargan teselas nuevas. Se queda en pantalla la versión gruesa en lugar de crecer la memoria [oficial] ([README](https://github.com/NASA-AMMOS/3DTilesRendererJS)). En el foro de three.js se insiste en que el límite de la LRU sea el coste en RAM y no un número de chunks [anécdota] ([foro three.js](https://discourse.threejs.org/t/questions-on-threejs-lod-memory-impact/10536)).

Para GavaNite eso se traduce en seis piezas [inferencia]:

1. Un índice de packs por área.
2. Un anillo «caliente» de chunks construidos en workers.
3. Una LRU de ~150–250 MB en móvil y ~400–600 MB en escritorio.
4. Unas 4–6 descargas concurrentes ordenadas por distancia y frustum, con `AbortController` para lo que sale del anillo.
5. Un LOD lejano de todo el mapa (relieve grueso más bloques de edificios), siempre residente.

La ortofoto ya sigue este modelo y sirve de plantilla. Alimenta un atlas fijo de 4×4 teselas (2048², ~21 MB con mipmaps) que solo se usa en suelo natural a menos de ~230 m de la cámara, así que su memoria no crece con el tamaño del mapa. La geometría tiene que llegar a ese mismo tipo de presupuesto fijo.

La aritmética lo justifica: 5×6 km en chunks de 256 m son **≈480 chunks**, y un radio de 1 km necesita **≈50**, alrededor del 10 % [inferencia].

Vortelli's Pizza Delivery, un mundo abierto de PlayCanvas con 6 millones de partidas en 30 días, aplica este modelo. Solo descarga la isla inicial (58 peticiones y 2,14 MB) y carga y descarga islas al cruzar puentes. El coste es perder un par de fotogramas en algunos dispositivos [medido/anécdota] ([Poki](https://poki.com/blog/6-million-plays-in-30-days-vortellis-pizza-delivery)).

El tirón que queda no está en la descarga sino en la subida a la GPU. Un colaborador de three.js distingue dos costes, decodificar y subir, y recuerda que `ImageBitmap` solo resuelve el primero [anécdota] ([foro three.js](https://discourse.threejs.org/t/loader-textureloader-imagebitmaploader-blocks-js-main-thread-causing-temporary-freeze/44579)). Una traza de WebKit muestra el proceso bloqueado **14 ms por cada `texImage2D(imageBitmap)`** [medido] ([WebKit, bug 234920](https://bugs.webkit.org/show_bug.cgi?id=234920)). three.js no tiene una API de subida asíncrona de texturas [oficial] ([issue #28101](https://github.com/mrdoob/three.js/issues/28101)). La solución es racionar: 1–2 mallas de chunk y 1–2 texturas nuevas por fotograma, con `initTexture()` antes de añadirlas a la escena [inferencia].

Los workers ya pueden devolver los typed arrays como objetos transferibles, sin copia [oficial] ([MDN](https://developer.mozilla.org/docs/Web/API/Web_Workers_API/Transferable_objects)). `SharedArrayBuffer` no hace falta y además exige cabeceras COOP/COEP, que GitHub Pages no permite configurar [oficial] ([GitHub community #13309](https://github.com/orgs/community/discussions/13309)). El parche coi-serviceworker lo esquiva, pero recarga la página en la primera visita [oficial] ([coi-serviceworker](https://github.com/gzuidhof/coi-serviceworker)).

Liberar memoria es manual: three.js no libera nada al quitar una malla de la escena [oficial] ([manual de three.js](https://threejs.org/manual/pages/how-to-dispose-of-objects.html)). Geometrías, materiales, texturas y render targets necesitan `dispose()`, y los `ImageBitmap` necesitan `close()`. Para medir:

- `renderer.info.memory` cuenta objetos, no bytes.
- `webgl-memory` estima los bytes por contexto [oficial] ([webgl-memory](https://npmjs.com/package/webgl-memory)).
- Spector.js calcula mal el tamaño de las texturas comprimidas [anécdota] ([foro three.js](https://discourse.threejs.org/t/compressed-textures-using-more-memory-than-uncompressed-textures/30077)).

La prueba definitiva es un vuelo guionizado que recorra el mapa entero y compruebe que geometrías, texturas, bytes de `webgl-memory` y el contador de la LRU se estabilizan [inferencia].

### KTX2 divide por ocho cada textura, aunque la ortofoto ya es pequeña

PNG, JPEG y WebP se descomprimen a 32 bits por píxel en la GPU, pesen lo que pesen en la descarga: una textura de 4096² con mipmaps ocupa ~90 MB. Los formatos de GPU reducen memoria y tiempo de subida **4–8×** [oficial] ([Don McCurdy](https://www.donmccurdy.com/2024/02/11/web-texture-formats/)).

En GavaNite la ortofoto ya está acotada. Son 1754 teselas WebP de 512 px por cada 100 m (~20 cm/px), 126 MB en total y ~72 KB de media, que alimentan un atlas fijo de 2048². Ese atlas ocupa ~21 MB con mipmaps en RGBA8; en ETC1S (4 bits por píxel) ocuparía ~2,7 MB. Por tesela de 512², el paso sería de ~1,4 MB a ~0,17 MB [inferencia aritmética con la fórmula de McCurdy]. El ahorro real son ~18 MB: útil en el nivel bajo, pero no urgente. En ese nivel hay alternativas aún más simples, como un atlas de 1024² (~5,3 MB en RGBA8) o un radio menor que 230 m [inferencia].

Donde KTX2 rinde más es en las texturas de fachadas y materiales que propone la sección siguiente, cuyo tamaño crece con la variedad. Para la ortofoto hay dos costes que vigilar [inferencia, sin fuente específica]:

- Los archivos ETC1S pesan como un JPEG, así que los 126 MB de WebP probablemente crecerían.
- Actualizar teselas dentro de un atlas comprimido obliga a subir cada nivel de mip por separado y alineado a bloques de 4×4 píxeles.

La medición de Ludicon con cuatro texturas de 2K confirma la proporción: 11,2 MB en ETC1S frente a 22,4 MB en UASTC. También pone precio a la transcodificación con cuatro hilos: 170 ms en ETC1S en un Galaxy S23 y 175 ms en un Pixel 8, aproximadamente el doble en UASTC. Además, **UASTC colgó un Pixel 7** [medido, pero por un proveedor que vende un producto competidor] ([Ludicon](https://www.ludicon.com/castano/blog/?p=1570)). Por proporción de píxeles, una tesela de 512² tiene 16 veces menos píxeles que una textura de 2K, así que costaría unos pocos milisegundos [inferencia aritmética].

Conclusiones prácticas:

- ETC1S para la ortofoto y el albedo de las fachadas; UASTC solo para mapas de normales y casos críticos.
- Una única instancia de `KTX2Loader`, porque cada instancia crea su propio transcodificador y sus workers [oficial] ([KTX2Loader](https://threejs.org/docs/pages/KTX2Loader.html.md)).
- Una cola de transcodificación acotada.
- Atlas y arrays de 4096 como máximo: el 100 % de los Android admite texturas de 4096², pero solo el **79 % admite 8192²** [medido] ([web3dsurvey](https://preview.web3dsurvey.com/webgl2/parameters/MAX_TEXTURE_SIZE)). Los practicantes recomiendan ≤2048 salvo en piezas protagonistas [opinión] ([Utsubo](https://www.utsubo.com/blog/threejs-best-practices-100-tips)).

### La cuantización, no Draco, reduce la geometría residente

Comprimir la geometría para el transporte no reduce la memoria en ejecución: ni Draco ni meshopt mejoran directamente el rendimiento una vez cargados [oficial] ([glTF-Transform](https://gltf-transform.dev/modules/extensions/classes/EXTMeshoptCompression)). Lo que reduce RAM y VRAM es la cuantización. Con chunks de 256 m, posiciones `Int16`/`Uint16` normalizadas respecto al origen del chunk dan **≈3,9 mm** de precisión. Sumando normales de 8 bits e índices de 16 bits, cada vértice pasa de ~32 a ~12–16 bytes [inferencia aritmética].

Para el transporte, el códec de vértices e índices de meshoptimizer descomprime a 3–6 GB/s en un escritorio moderno [oficial] ([meshoptimizer](https://github.com/zeux/meshoptimizer)). En la comparación de 2019 fue **entre 28 y 61 veces más rápido que Draco**: por ejemplo, 12,8 ms frente a 782 ms en *bistro_interior*, con tamaños parecidos tras gzip [medido, pre-2025, escritorio] ([gist de zeux](https://gist.github.com/zeux/b48678a44944187c16f55ad6cca45e78)). Se puede aplicar directamente a los packs de typed arrays propios sin pasar por glTF [inferencia]. Draco queda descartado para chunks en streaming en móvil.

El heap de 865 MB pide además una instantánea de DevTools ordenada por tamaño retenido [inferencia]:

- Si dominan millones de `Object` o `Array` (uno por edificio, árbol o marca vial), hay que pasarlos a estructuras de arrays tipados por chunk, que además se transfieren sin copia.
- Las copias en CPU de la geometría ya subida a la GPU pueden soltarse y reconstruirse desde el pack si el chunk vuelve a entrar.

## Cada draw call se paga tres veces: recortar pasadas antes que triángulos

Hoy cada fotograma tiene ~620 draw calls y unos 5 ms de CPU de render (4 × 1,3 ms). Ese es el único coste que **no baja al reducir la resolución**. En un Chromebook o un móvil, con una CPU varias veces más lenta, ese trabajo puede llevarse por sí solo el presupuesto entero de 33 ms [inferencia]. Los presupuestos de los practicantes varían, y todos son opinión:

- Menos de 100 draw calls y 100 000 vértices en móvil, atribuido a Don McCurdy ([Utsubo](https://www.utsubo.com/blog/threejs-best-practices-100-tips)).
- Menos de 200 como buena cifra para juegos web ([NotBlox](https://raw.githubusercontent.com/iErcann/NotBlox/main/PERFORMANCE.md)).
- Unos pocos cientos o menos, según la documentación de R3F ([R3F](https://r3f.docs.pmnd.rs/advanced/scaling-performance)).

Lo que sí es estructural es que cada malla se dibuja en tres pasadas de geometría: sombra, pasada previa de profundidad y pasada principal.

### Uno o dos materiales por chunk y HLOD para lo lejano

La mayoría de las ~620 llamadas sale de multiplicar tres factores [inferencia]:

- 8 o más mallas por chunk (muros, tejados, balcones, barandillas, aceras, bordillos, marcas viales, vallas);
- los chunks visibles;
- las tres pasadas.

Cada objeto de material distinto es un draw call aparte, aunque los materiales sean idénticos [opinión] ([Paprika3D](https://paprika3d.com/docs/guides/threejs-too-many-meshes-merge-or-instance)). La solución estándar es que objetos de aspecto distinto compartan material mediante atlas o `DataArrayTexture`, con el índice de capa en un atributo de vértice. Es lo mismo que hacen los proxies HLOD de Unreal: una malla y un material con texturas en atlas por proxy [oficial] ([Unreal HLOD](https://dev.epicgames.com/documentation/en-us/unreal-engine/hierarchical-level-of-detail-overview-in-unreal-engine)). Con un material opaco y otro alpha-test (barandillas, vallas), cada chunk pasa de ~8 mallas a 1–2 [inferencia].

El ensayo de Paprika3D muestra el riesgo de fusionar mal [medido, solo conteos; el autor descarta los tiempos, tomados con SwiftShader]:

- Fusionar 300 rocas distintas redujo las llamadas un 32 %, pero **subió los triángulos dibujados un 59 %**: la malla fusionada tiene una sola esfera envolvente y se dibuja entera en cuanto se ve una roca.
- Instanciar los objetos repetidos y agrupar los distintos en un `BatchedMesh` dejó 3 llamadas, un −99 %.

Un chunk de 256 m ya es la unidad de descarte, así que fusionar dentro del chunk apenas pierde precisión; fusionar entre chunks sí la pierde [inferencia].

`BatchedMesh` tienta como alternativa, pero en WebGL tiene trampas hoy:

- Su ruta multi-draw emula la instanciación repitiendo parámetros. En una prueba con WebGL puro, la ruta realmente instanciada era ~1,5× más rápida en una iGPU Radeon 780M y ~2× en una RTX 4080 que la que usa three.js [medido] ([issue #31935](https://github.com/mrdoob/three.js/issues/31935)).
- Firefox carece de la API instanciada, y un mantenedor sospecha de un bug de Chromium que sigue abierto.
- MDN no considera Baseline la extensión ([MDN](https://developer.mozilla.org/docs/Web/API/WEBGL_multi_draw)).
- En D3D11, ANGLE la implementaría como un bucle [anécdota] ([foro Babylon.js](https://forum.babylonjs.com/t/webgl-multi-draw-extension/47345)).

La regla es usar mallas fusionadas por chunk y material como base, y `BatchedMesh` solo donde una medición en hardware objetivo lo justifique.

Para lo lejano, los workers que ya construyen cada chunk pueden emitir también un proxy HLOD por grupo de 2×2 o 4×4 chunks. Ese proxy iría fusionado, simplificado con `meshopt_simplify`, sin balcones ni bordillos y con la fachada horneada en un atlas. Así, más allá de ~500 m–1 km, un kilómetro cuadrado costaría un solo draw call [inferencia, basada en los tipos de HLOD de Unreal ([World Partition HLOD](https://dev.epicgames.com/documentation/en-us/unreal-engine/world-partition---hierarchical-level-of-detail-in-unreal-engine)) y en el simplificador de [meshoptimizer](https://github.com/zeux/meshoptimizer)]. No existe una implementación de HLOD urbano en three.js con cifras publicadas.

Tampoco hay descarte por oclusión de serie: las consultas de oclusión nunca entraron en `WebGLRenderer` y solo existen en `WebGPURenderer` [oficial] ([PR #15450](https://github.com/mrdoob/three.js/pull/15450)). Como el mapa es estático, se podría precalcular por chunk qué es potencialmente visible desde las calles de Gavà y evitar así lecturas de la GPU. Es una idea de diseño sin fuente [inferencia].

### 590 000 árboles piden BVH, LOD de sombra e impostores

El LOD clásico (`THREE.LOD`) reduce triángulos, no llamadas, y añade comprobaciones por objeto. En un hilo de 2025 llegó incluso a ralentizar una escena [anécdota] ([foro three.js](https://discourse.threejs.org/t/when-is-it-actually-beneficial-to-use-lod-in-three-js-for-performance/87697)). Para vegetación masiva, la referencia en three.js es `InstancedMesh2` (@three.ez/instanced-mesh). Ofrece [oficial] ([hilo de InstancedMesh2](https://discourse.threejs.org/t/three-ez-instancedmesh2-enhanced-instancedmesh-with-frustum-culling-fast-raycasting-bvh-sorting-visibility-management-lod-skinning-and-more/69344)):

- descarte por instancia, con BVH opcional;
- `addLOD`;
- sobre todo, **`addShadowLOD`**, que dibuja una geometría más simple solo en el mapa de sombras.

Su versión 1.0.0-beta (octubre de 2026) añade soporte para WebGPU.

La demo de agargaro con 200 000 árboles encadena tres niveles [anécdota, sin fps publicados] ([foro: bosque de impostores](https://discourse.threejs.org/t/a-forest-of-octahedral-impostors/85735)):

- malla completa hasta ~15 unidades;
- malla simplificada con meshoptimizer entre 15 y 100;
- impostor hemi-octaédrico más allá (16 sprites por lado, atlas de 2048², alpha-test).

En el mismo hilo, el autor del motor Meep aporta datos medidos con su propio sistema [medido por el autor]:

- Un casco convexo de 5 vértices en lugar de un quad reduce **~30 % los píxeles de overdraw**.
- Si se cambia a impostor cuando ocupa en pantalla no más que su resolución de horneado, sobra el fundido cruzado, que obligaría a pagar dos LOD a la vez.

En la serie de Cinevva, que apunta a ~1 millón de árboles, orientar los impostores en GPU con un único uniform de cámara, en lugar de un `lookAt` por quad en CPU, hizo el coste de CPU **independiente del número de árboles**. Su atlas hemi-octaédrico de 12×12 pesó ~9 MB, frente a 1,6 MB con una rejilla de azimut × elevación [medido, sin fps] ([Cinevva](https://app.cinevva.com/blog/2026-05-04-open-world-browser-part-19-imposters)).

Si los 590 000 árboles viven en pocos `InstancedMesh` globales, hay un problema añadido. `InstancedMesh` se descarta entero o no se descarta, así que cada pasada procesa todas las instancias aunque solo se vea una parte. Conviene repartirlo por áreas o descartar por instancia [opinión] ([Paprika3D](https://paprika3d.com/docs/guides/threejs-too-many-meshes-merge-or-instance); [foro three.js](https://discourse.threejs.org/t/can-i-emulate-a-batchedmesh-with-instancedmeshes-that-share-a-material/95853)).

### Sombras y AO consumen pasadas que el jugador no ve

three.js redibuja cada objeto con `castShadow` para cada cámara de sombra [oficial] ([manual de sombras](https://threejs.org/manual/en/shadows.html)). Además, lo descarta contra el frustum de esa cámara, no contra el de la cámara principal. Con una cámara ortográfica amplia sobre una ciudad, la pasada de sombras puede dibujar más que la propia vista. En la escena de looeee, activar sombras en todas las mallas hizo que los triángulos dibujados pasaran del **13 % al 53 %** del total, unos 15 fps menos en un móvil de gama media [medido, pre-2025] ([foro three.js](https://discourse.threejs.org/t/enabling-cast-shadow-on-meshes-makes-frustum-culling-less-efficient/27241)). En ese mismo hilo, dividir la luz en dos (una estática que se renderiza una vez y otra dinámica) dejó el descarte como sin sombras, aunque las sombras salieron más claras.

Las palancas, apoyadas en esas fuentes [inferencia]:

- Sacar de los emisores balcones, barandillas, bordillos, marcas viales, props pequeños y árboles lejanos.
- Usar un proxy de sombra por chunk, hecho de extrusiones sin detalle.
- Aplicar `addShadowLOD` a los árboles.
- Ajustar el frustum de sombra a lo que se ve.

Instanciar y fusionar ahorra llamadas dos veces, porque la luz vuelve a dibujar los mismos objetos [opinión] ([Paprika3D](https://paprika3d.com/docs/guides/threejs-too-many-meshes-merge-or-instance)).

La pasada previa de profundidad del GTAO es la tercera pasada completa de geometría. Según la documentación de `GTAOPass` [oficial] ([GTAOPass](https://threejs.org/docs/pages/GTAOPass.html)):

- Si no recibe texturas de G-buffer, crea un render target interno para profundidad y normales.
- Si no recibe normales, las reconstruye a partir de la profundidad.

De ahí salen dos caminos que hay que medir [inferencia]:

- **Eliminar la pasada previa.** Pasar a GTAO la `depthTexture` del render target principal ahorra una pasada de geometría, en torno a una cuarta parte de la CPU de render. Hay que comprobar cómo se resuelve la profundidad con MSAA.
- **Aprovecharla.** Mantener la pasada previa y, en la pasada principal, usar prueba de profundidad igual sin escritura. Así el sombreado caro de las hojas alpha-test se ejecuta una sola vez por píxel. Solo compensa si el shader de la pasada previa es mínimo: alpha-test y nada de iluminación.

Lo que no tiene sentido es pagar la pasada previa sin aprovechar ninguna de las dos ventajas.

### Los tirones vienen de compilar shaders, no de los fps

Los tirones más visibles de un mundo abierto en three.js no aparecen en el contador de fps. Son compilaciones perezosas de shaders la primera vez que se ve un material o una combinación de estados. `renderer.compileAsync(scene, camera, targetScene)` usa `KHR_parallel_shader_compile` donde existe y solo resuelve cuando la escena puede renderizarse sin bloqueos [oficial] ([WebGLRenderer](https://threejs.org/docs/pages/WebGLRenderer.html)). En un proyecto, compilar durante la pantalla de carga bajó la tarea más larga del arranque de **1,9 s a 0,42 s** [medido, autodeclarado] ([PR #833](https://github.com/ch-bas/threejs-sims-house-builder/pull/833)). Sin la extensión, `compileAsync` resuelve de inmediato y el primer render compila de forma síncrona [anécdota, pre-2025] ([foro three.js](https://discourse.threejs.org/t/reducing-shader-compile-time-on-scene-initialization/56572)).

Con muchos materiales `onBeforeCompile`, `customProgramCacheKey` decide cuántos programas existen [oficial/anécdota] ([foro three.js](https://discourse.threejs.org/t/defines-vs-customprogramcachekey/43711)). Una clave aleatoria crea programas sin límite. Dos materiales con el mismo código y distinto comportamiento pueden acabar compartiendo programa por error. La receta [inferencia]:

1. Generar la clave con una máscara de bits determinista.
2. Montar una escena de calentamiento con una instancia de cada variante en cada pasada (principal, sombra y profundidad) y compilarla con `compileAsync`.
3. Comprobar que `renderer.info.programs.length` no crece al recorrer todo el mapa.

Otras medidas de higiene:

- `matrixAutoUpdate = false` en las mallas estáticas [oficial] ([manual de three.js](https://threejs.org/manual/en/matrix-transformations.html)).
- Cero asignaciones de memoria por fotograma, y pools para proyectiles, efectos y mensajes de red [opinión] ([Utsubo](https://www.utsubo.com/blog/threejs-best-practices-100-tips); [web.dev](https://web.dev/articles/speed-static-mem-pools)).

Slow Roads, que llega a móviles de hace una década, atribuye parte de su fluidez a preasignar la memoria de cada fotograma y a reciclar geometría [oficial] ([web.dev: Slow Roads](https://web.dev/case-studies/slow-roads)). Renderizar en un worker con `OffscreenCanvas` libera el hilo principal para la entrada del jugador, pero no reduce el trabajo total [inferencia].

### WebGLRenderer gana hoy a WebGPURenderer por 2× en CPU

El manual de three.js sigue calificando `WebGPURenderer` de experimental. Admite que, según la escena, `WebGLRenderer` puede rendir mejor, y que este último se mantiene sin grandes funciones nuevas [oficial] ([manual de WebGPURenderer](https://threejs.org/manual/pages/webgpurenderer.html)). La medición más reciente es de mayo de 2026, con r183, una RTX 4090 Laptop, 4000 mallas y ~8 M de triángulos [medido] ([foro three.js](https://discourse.threejs.org/t/webgpurenderer-2x-slower-cpu-and-5-10x-slower-first-frame-than-webglrenderer-on-many-mesh-scenes-r183-same-on-both-backends/91904)):

| Renderizador | CPU por `render()` | Primer fotograma |
|---|---|---|
| `WebGLRenderer` | **4,5 ms** | 32 ms |
| `WebGPURenderer` (backend WebGPU) | 9,7 ms | 167 ms |
| `WebGPURenderer` forzado a WebGL2 | 10,3 ms | 344 ms |

Las versiones r185 a r187 recortan sobrecarga de CPU (UBO, bind groups) ([releases](https://github.com/mrdoob/three.js/releases)), pero nadie ha vuelto a medir.

Para GavaNite, migrar sería caro por cuatro motivos:

- `onBeforeCompile` y `customProgramCacheKey` solo funcionan en `WebGLRenderer`, así que habría que portar todos los shaders a TSL [oficial] ([Material](https://threejs.org/docs/pages/Material.html)).
- `EffectComposer` no existe en `WebGPURenderer` [oficial] ([manual de WebGPURenderer](https://threejs.org/manual/pages/webgpurenderer.html)).
- N8AO aún no soporta WebGPU ([N8AO](https://github.com/N8python/n8ao)).
- Incluir ambos renderizadores sube el bundle de 220 a 307 KB gzip [medido] ([Utsubo, migración](https://www.utsubo.com/blog/webgpu-threejs-migration-guide)).

Chrome explica por qué el cambio tampoco ayudaría a los árboles. Con muchas copias de una malla, ambas API emiten un único draw instanciado, así que WebGPU no acelera nada. Sus ventajas reales son los render bundles, el descarte en compute shaders con draws indirectos y los datos de instancia actualizados en la GPU [oficial] ([Chrome for Developers](https://developer.chrome.com/docs/modern-web-guidance/guides/performance/large-scene-rendering.md.txt)). Ninguna de ellas existe en el fallback a WebGL2 ([Utsubo](https://www.utsubo.com/blog/webgpu-threejs-migration-guide)). Con un tercio de los jugadores sin WebGPU, habría que construirlas dos veces.

La cobertura depende de a quién se mida:

| Fuente | Cobertura de WebGPU |
|---|---|
| caniuse (agosto de 2026, vía fuente secundaria) ([Utsubo](https://www.utsubo.com/blog/webgpu-threejs-migration-guide)) | ~87 % de navegadores |
| web3dsurvey ([web3dsurvey](https://preview.web3dsurvey.com/webgpu)) | 83 % de adaptadores funcionales; solo 72 % en Android |
| Jugadores reales de Poki (junio de 2026) [medido] ([Poki](https://poki.com/blog/building-web-browser-games-2026)) | **~68 %** |

WebGL2, en comparación, llega al 98,27 % ([web3dsurvey](https://web3dsurvey.com/webgl2)). Para un juego web vale la cifra de Poki, porque su público se inclina hacia Android barato y Chromebooks. En móvil los datos tampoco son concluyentes: en un Pixel 5, WebGL2 fue bastante más rápido que WebGPU en junio de 2026, pero en septiembre el problema ya no se reproducía, sin causa conocida [anécdota] ([foro Babylon.js](https://forum.babylonjs.com/t/webgpu-on-mobile-is-it-ready/63694)).

Hay precedentes en los dos sentidos. Roblox pasó su Web Play a WebGPU en exclusiva, con un sondeo que deja fuera a los dispositivos no soportados, y reconoce que consume más memoria que el cliente nativo [oficial] ([Roblox DevForum](https://devforum.roblox.com/t/sharper-web-play-rendering-with-webgpu/4996719)). El shooter Freeze Out, hecho con three.js r187, usa `WebGPURenderer` con fallback a WebGL2 [oficial] ([foro three.js](https://discourse.threejs.org/t/freeze-out-a-first-person-4v4-snowball-fight-in-the-browser-three-js-webgpu-mobile-gamepad/96804)).

La decisión prudente [inferencia]:

1. Lanzar con `WebGLRenderer` r187, que corrige el sesgo PCF con profundidad invertida, el modo que usa este proyecto ([releases](https://github.com/mrdoob/three.js/releases)).
2. Mantener los shaders modulares para poder portarlos a TSL.
3. Repetir la comparación en esta misma escena con cada versión.

## Escalar la imagen por niveles: resolución en caliente, memoria solo al cargar

Con la estructura saneada, lo que queda es coste por píxel, y ese sí se puede escalar. Ninguna fuente mide una escena comparable en una iGPU o un móvil. Como orden de magnitud, una iGPU con entre 1/5 y 1/8 del rendimiento de la 3060 Ti tardaría 60–90 ms por fotograma con los ajustes actuales [inferencia]. Dos datos de campo lo respaldan:

- En Roblox Web Play, un Ryzen 7 7735HS con Radeon 680M promedió ~22 ms por fotograma con picos de más de 52 ms, limitado por el hilo principal [anécdota] ([Roblox DevForum](https://devforum.roblox.com/t/sharper-web-play-rendering-with-webgpu/4996719)).
- Slow Roads, con estética estilizada, solo consigue que el **52 % de los jugadores supere los 55 fps** [medido, ~2023] ([web.dev: Slow Roads](https://web.dev/case-studies/slow-roads)). Concentra el detalle en el corredor de la carretera y renderiza lo lejano a menor resolución.

El análogo publicado más cercano es Simply City en Poki: una ciudad de 1,5 × 1,5 km, 13 veces menos superficie que Gavà, que apunta a 30–60 fps en móviles antiguos. El artículo no se pudo recuperar, así que sus técnicas no están verificadas [anécdota, resumen de buscador] ([Poki](https://poki.com/blog/building-multiplayer-open-world-web-games-that-run-everywhere)). Ninguna palanca basta por sí sola.

### La resolución dinámica es la válvula principal

La resolución actúa al instante y no toca la memoria; por eso va primero. Lo habitual es limitar el DPR a ~1 en escritorio y ~1,5 en móvil [opinión] ([Codrops](https://tympanus.net/codrops/2025/02/11/building-efficient-three-js-scenes-optimize-performance-while-maintaining-quality/)). CrazyGames fuerza DPR 1 en iOS y en Android con poca memoria [oficial] ([CrazyGames](https://docs.crazygames.com/requirements/technical/)).

Encima va un controlador con histéresis. `PerformanceMonitor` de drei funciona así [oficial] ([drei](https://drei.docs.pmnd.rs/performances/performance-monitor)):

- promedia los fps en ventanas de 250 ms;
- actúa cuando 7 de 10 mediciones salen de los límites (50–60 fps a 60 Hz);
- mueve un factor de calidad en pasos de 0,1;
- deja de ajustar si oscila demasiadas veces.

Codrops multiplica el DPR por 0,8 y apaga el postprocesado cuando el rendimiento cae [opinión].

Dos matices [inferencia]:

- `setPixelRatio` redimensiona todos los render targets (composer, GTAO, pasada previa). Es más barato renderizar en un target de tamaño máximo fijo, variar el viewport y reescalar al final.
- El zoom del navegador y el escalado fraccionario del sistema cambian el DPR sin avisar ([foro three.js](https://discourse.threejs.org/t/hidpi-fractional-scaling-performance-pitfalls-and-best-practices/87114)).

Para recuperar nitidez a baja resolución existen ports comunitarios de FSR1 (EASU + RCAS) como pasada de postprocesado, pero ningún módulo mantenido. EASU necesita una entrada ya suavizada y en espacio sRGB [anécdota/oficial] ([foro three.js](https://discourse.threejs.org/t/integrating-fsr-support-into-three-js-using-postprocess/66689); [AMD FSR1](https://gpuopen.com/manuals/fidelityfx_sdk/techniques/super-resolution-spatial/)).

### Sombras, AO y antialiasing cambian de técnica según el nivel

**Sombras.** r186 incorporó `SunLight`, sombras en cascada nativas para `WebGLRenderer` [oficial] ([PR #34221](https://github.com/mrdoob/three.js/pull/34221)):

- empaqueta las cascadas en un atlas, de 1024² por cascada por defecto;
- las reajusta al frustum en cada fotograma, alineadas a los téxeles para evitar parpadeo;
- funde los bordes entre cascadas;
- su único parámetro habitual es `shadow.camera.far`.

Mugen87 calificó de frágil el addon CSM anterior, basado en `onBeforeCompile`. El texto del PR habla de 4 cascadas, pero las notas de r186 recogen un cambio posterior que las reduce a 2 y otro que traslada `SunLight` a addons ([r186](https://github.com/mrdoob/three.js/releases/tag/r186)). Lo publicado casi seguro usa 2 cascadas; conviene confirmarlo en el código.

Las cascadas que siguen a la cámara no se pueden congelar con `autoUpdate = false`, porque sus matrices cambian en cada fotograma [opinión, desarrolladores de Babylon.js] ([foro Babylon.js](https://forum.babylonjs.com/t/cascaded-shadow-map-issue-when-rendering-once/25554)). Cachear sí sirve para una luz de frustum fijo, aunque los resultados son mixtos según si la sombra era el cuello de botella [anécdota] ([foro three.js](https://discourse.threejs.org/t/renderer-shadowmap-autoupdate-false/50401)). Tamaños recomendados:

- 1k o 2k como máximo [opinión] ([foro three.js](https://discourse.threejs.org/t/how-to-optimize-shadow-rendering-in-three-js-for-better-performance/64681));
- 2 cascadas de 512 en el ejemplo móvil de NotBlox [opinión] ([NotBlox](https://raw.githubusercontent.com/iErcann/NotBlox/main/PERFORMANCE.md));
- nunca 4096 en iPhone, por el riesgo de cierre descrito antes.

**AO.** La oclusión ambiental en pantalla es de lo más caro del postprocesado web. Según la documentación de three.js, `GTAOPass` da mejor calidad que `SSAOPass` pero cuesta más, y no tiene opción de media resolución: se controla con el tamaño del constructor o con `setSize()` [oficial] ([GTAOPass](https://threejs.org/docs/pages/GTAOPass.html)). N8AO publica cifras propias en un Apple M5 Max a 1080p [medido por el autor en hardware de gama altísima / afirmación] ([N8AO](https://github.com/N8python/n8ao)):

- ~0,70 ms en el preset Medium y ~2,0 ms en Ultra;
- `halfRes` sería 2–4× más rápido, con un reescalado de ~0,1 ms;
- recomienda el preset Performance (8 muestras) para móvil e iGPU.

En una iGPU o un móvil hay que esperar varias veces esos tiempos [inferencia]. Needle Engine activa `halfRes` siempre que el DPR supera 1 ([código de Needle](https://app.unpkg.com/@needle-tools/engine@5.0.2/files/lib/engine-components/postprocessing/Effects/ScreenspaceAmbientOcclusionN8.js)). Un informe de 2021 vio caer los fps al 35–45 % con SAOPass a pantalla completa [anécdota, pre-2025] ([foro three.js](https://discourse.threejs.org/t/saopass-fps-drop-other-questions/28109)). Como el mapa es fijo, la oclusión a gran escala (bajo los árboles, al pie de las fachadas, en las calles estrechas) puede hornearse en texturas o colores de vértice. El AO de pantalla queda así corto y barato, o apagado en móvil [inferencia].

**Antialiasing.** En las GPU móviles por teselas (tilers), el MSAA 4× es barato si se resuelve dentro de la misma pasada. Meta mide **+0,5–1,5 ms por fotograma** (~10–19 %): por ejemplo, de 2,65 a 3,15 ms en una escena iluminada. Desaconseja pasar de 4× [medido] ([Meta](https://developers.meta.com/horizon/documentation/native/android/mobile-msaa-analysis/)). Esa ventaja se pierde con las cadenas de postprocesado, que obligan a almacenar y resolver el target [oficial, pre-2025] ([Samsung](https://developer.samsung.com/galaxy-gamedev/blog/en/2021/06/01/using-conservative-morphological-anti-aliasing-to-improve-game-visuals)). N8AO no funciona con antialiasing por hardware y recomienda SMAA después [oficial] ([N8AO](https://github.com/N8python/n8ao)). SMAA cuesta más que FXAA y menos que MSAA o TAA [oficial] ([Godot](https://docs.godotengine.org/en/stable/tutorials/3d/3d_antialiasing.html)).

En three.js, `antialias: true` del contexto solo afecta al framebuffer por defecto. Con `EffectComposer`, el MSAA depende de `samples` en su render target. Conviene verificar que el MSAA actual del proyecto cubre de verdad la ruta con postprocesado [inferencia no verificada].

El follaje complica la elección [oficial] ([Material](https://threejs.org/docs/pages/Material.html)):

- `alphaToCoverage` suaviza los bordes alpha-test, pero exige MSAA.
- `alphaHash` evita ordenar, pero necesita TAA para quitar el grano, y el TAA con vectores de movimiento solo existe en la pila WebGPU/TSL [oficial] ([postprocesado WebGPU](https://threejs.org/manual/pages/webgpu-postprocessing.html)).

Hay además un informe de Firefox en el que lienzos grandes con `antialias: true` se ven a saltos [anécdota] ([foro three.js](https://discourse.threejs.org/t/is-webgpu-bottlenecked-by-canvas-resolution/89052)).

**Shaders.** El shader procedural del suelo admite tres variantes con `defines` y `customProgramCacheKey`. Cambiar de variante recompila, así que se elige una al arrancar [inferencia sobre el mecanismo oficial] ([Material](https://threejs.org/docs/pages/Material.html)):

- alta: ruido completo con relieve por derivadas;
- media: menos octavas, con relieve solo cerca;
- baja: albedo y normales horneados por tesela.

Chrome recomendaba `mediump` en móvil por rendimiento [oficial, pre-2025] ([Chrome](https://developer.chrome.com/blog/use-mediump-precision-in-webgl-when-possible)). Pero en drivers Mali y Adreno hay artefactos documentados con `mediump`, cuya mantisa de ~10 bits colapsa valores cercanos [anécdota] ([foro three.js](https://discourse.threejs.org/t/how-to-gracefully-handle-highp-mediump-switch-for-mobile-android-browsers/77335)). Con las coordenadas de un mapa de 5×6 km, todo cálculo de posición o de ruido debe quedarse en `highp`, y `mediump` debe reservarse para el color [inferencia].

### Cuatro niveles concretos para GavaNite

La tabla es una síntesis propia [inferencia] a partir de varias fuentes:

- presets de N8AO;
- cascadas y tamaños de mapa de sombras de NotBlox y Utsubo;
- topes de DPR de Codrops y CrazyGames;
- presupuestos de memoria derivados de los límites de iOS.

Es un punto de partida para medir, no una receta validada.

| Ajuste | Bajo | Medio | Alto | Ultra |
|---|---|---|---|---|
| Dispositivo objetivo | Chromebook de 4 GB, Android de gama media de 3–4 años, iPhone antiguo | iPhone reciente, portátil con iGPU | Portátil con GPU dedicada | RTX 3060 Ti o superior |
| Fotogramas | Tope de 30 | 30, o 60 si aguanta | 60 | 60+ |
| Escala de render / DPR | 0,6–1,0 dinámica, DPR 1 | 0,75–1,0, DPR ≤1,25 | 1,0, DPR ≤1,5 | 1,0 nativa |
| Antialiasing | FXAA, o MSAA 4× sin postprocesado | MSAA 4× sin AO; SMAA con AO | SMAA o MSAA | MSAA + `alphaToCoverage` en el follaje |
| Sombras | 1 cascada de 512–1024 o ninguna, más manchas bajo los personajes | 2 × 1024 | 2 × 2048 | 2 × 2048 con proxies más detallados |
| AO | Apagado; AO horneado | N8AO Performance + `halfRes` | GTAO a media resolución | GTAO completo |
| Árboles | Impostores desde cerca; sombra solo los cercanos | LOD + impostores + LOD de sombra | Igual, con más distancia | Malla completa hasta más lejos |
| Suelo | Albedo horneado | Ruido reducido | Completo | Completo |
| Memoria de la pestaña | ~600–700 MB | ~1 GB | 1,5–2 GB | 1,5–2 GB |

### Detectar sin fiarse: semilla, reglas duras y controlador en vivo

La detección estática falla justo donde más importa:

- detect-gpu (pmndrs) asigna niveles de 0 a 3 según los fps de gfxbench. **Su fuente de datos dejó de actualizarse en diciembre de 2025**, así que las GPU nuevas reciben un valor conservador por defecto [oficial] ([detect-gpu](https://github.com/pmndrs/detect-gpu)).
- Safari siempre informa «Apple GPU», y Firefox recorta el nombre del renderizador [oficial/anécdota] ([Castle.io](https://blog.castle.io/the-role-of-webgl-renderer-in-browser-fingerprinting/)).
- CrazyGames desaconseja usar `ontouchstart` o `maxTouchPoints` para distinguir dispositivos, porque muchos portátiles tienen pantalla táctil [oficial] ([CrazyGames](https://docs.crazygames.com/requirements/technical/)).

El esquema que sale de las fuentes [inferencia]:

1. **Semilla:** detect-gpu con sus datos alojados en el propio sitio.
2. **Reglas duras:** iOS como máximo en nivel medio; `MAX_TEXTURE_SIZE` < 8192, nivel bajo; SwiftShader o `failIfMajorPerformanceCaveat`, pantalla de aviso.
3. **Prueba breve:** 1–2 s dentro de la escena de carga.
4. **Controlador en vivo**, que baja en este orden: escala de render; distancia de sombra y AO; densidad de vegetación y distancia de dibujado.

Todo lo que cambia la memoria (tamaño del mapa de sombras, resolución de texturas, radio de streaming) se decide al cargar y nunca durante la partida, porque en iOS el riesgo es el cierre. La bandera de fallo de sesión es imprescindible, sabiendo que Safari puede borrar el almacenamiento. El CTO de Poki cuenta que les ocurrió en plena partida [anécdota] ([SED 1934](https://softwareengineeringdaily.com/wp-content/uploads/2026/05/SED1934-Erik-Dubbelboer.txt)).

El suelo de compatibilidad también se ha movido:

- Desde Chrome 139, crear un contexto WebGL **falla** donde antes se recurría a SwiftShader por software [oficial] ([blink-dev](https://groups.google.com/a/chromium.org/g/blink-dev/c/yhFguWS_3pM)).
- El 7,77 % de los informes de WebGL2 lleva la marca de rendimiento muy degradado, es decir, software o GPU en lista negra [medido] ([web3dsurvey](https://web3dsurvey.com/webgl2)).
- Slow Roads vio que los jugadores con la aceleración por hardware desactivada hundían sus estadísticas, y ahora les muestra un aviso [medido/oficial] ([web.dev: Slow Roads](https://web.dev/case-studies/slow-roads)).
- En portátiles con dos GPU, Chrome elige la integrada [oficial] ([Roblox DevForum](https://devforum.roblox.com/t/sharper-web-play-rendering-with-webgpu/4996719)). La pista habitual para pedir la dedicada es `powerPreference: "high-performance"` [opinión] ([Codrops](https://tympanus.net/codrops/2025/02/11/building-efficient-three-js-scenes-optimize-performance-while-maintaining-quality/)).

Roblox también legitima no fingir compatibilidad: un sondeo de dispositivo que muestra un mensaje claro a quien no puede jugar [oficial] ([Roblox DevForum](https://devforum.roblox.com/t/sharper-web-play-rendering-with-webgpu/4996719)).

### El calor y iOS imponen 30 fps y otra forma de jugar

Los móviles pierden rendimiento sostenido. En la prueba de estrés de 20 minutos de 3DMark, el iPhone 17 Pro Max y el Air se quedan en una estabilidad del 65 %, es decir, pierden ~35 % [medido, resumen del artículo] ([Tom's Guide](https://www.tomsguide.com/uk/phones/iphones/iphone-17-pro-max-endurance-tested-does-the-new-design-actually-improve-performance)). Un Snapdragon 8 Elite Gen 5 llegó a perder un 70 % en 3DMark, y aun así mantuvo 59,2 fps en Genshin Impact limitado a 60 [medido] ([Notebookcheck](https://www.notebookcheck.net/Top-smartphone-throttles-to-70-performance-and-it-seems-to-make-absolutely-no-difference.1240291.0.html)). Es decir, un tope de fotogramas aleja al juego del límite térmico. Los practicantes prefieren 30 fps estables a oscilar entre 40 y 60 [opinión] ([Abratabia](https://www.abratabia.com/babylonjs/mobile-browser.php)).

La traducción para GavaNite [inferencia]:

- Tope de 30 fps en móvil, con 60 como opción en gama alta.
- Lógica de juego basada en el tiempo transcurrido entre fotogramas, porque el modo de bajo consumo de iOS limita `requestAnimationFrame` a 30 fps sin forma de evitarlo [oficial] ([WebKit, bug 215745](https://bugs.webkit.org/show_bug.cgi?id=215745)).
- Medir tras 3–5 minutos de partida, no solo al arrancar.
- En lobby, menús y modo espectador, bajar el ritmo de render o detener el mundo. R3F ofrece `frameloop="demand"` justo para eso ([R3F](https://r3f.docs.pmnd.rs/advanced/scaling-performance)).

Para la jugabilidad futura, iOS impone tres restricciones:

- No hay Pointer Lock en iOS ni iPadOS [oficial, 2024] ([WebKit](https://lists.webkit.org/pipermail/webkit-unassigned/2024-April/1158543.html)).
- La API Fullscreen en iPhone es inestable [anécdota] ([Apple Developer Forums 770080](https://developer.apple.com/forums/thread/770080)).
- Safari 26 abre como app web cualquier sitio añadido a la pantalla de inicio, lo que da pantalla completa real [oficial] ([WebKit, Safari 26.0](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/)).

Poki, además, exige formato vertical y controles táctiles en tabletas [oficial] ([Poki](https://poki.com/blog/building-web-browser-games-2026)).

## Arrancar con 5 MB y cachear el mapa pese a GitHub Pages

Los ~40 MB gzip de arranque ya filtran audiencia por sí solos. El caso que midió Poki es Stickman Hook [medido] ([Poki](https://poki.com/blog/what-makes-high-quality-browser-game)):

| Versión | Carga mediana | Conversión a jugar |
|---|---|---|
| WebGL, 40 MB | 29,5 s | ~50 % |
| Reconstruida, 6 MB | 3,7 s | **72 %** |

Otros datos apuntan en la misma dirección:

- El CTO de Poki estima que cada megabyte extra cuesta un par de puntos porcentuales de jugadores [opinión basada en datos de plataforma] ([Poki](https://poki.com/blog/building-web-browser-games-2026)).
- KinematicSoup vio unas 4 veces más abandono por encima de 15 MB [medido, pre-2025] ([KinematicSoup](https://kinematicsoup.com/news/2019/9/8/the-economics-of-web-based-multiplayer-games)).
- El 46 % de los jugadores web encuestados dejó un juego móvil por tardar en abrir [medido, encuesta en EE. UU. y Reino Unido] ([Poki, State of Web Gaming 2026](https://poki.com/blog/state-of-web-gaming-report-2026)).

Los portales fijan los límites:

- **Poki:** pide menos de 8 MB iniciales en su SDK ([Poki SDK](https://sdk.poki.com/new-requirements)) pero ≤5 MB en su guía ([guía de Poki](https://developers.poki.com/guide/web-game-engines)); conviene planificar con 5. Además exige carga en menos de 10 s y ninguna petición externa ([requisitos de Poki](https://developers.poki.com/guide/requirements-quality)).
- **CrazyGames:** admite ≤50 MB iniciales (≤20 MB para salir en la portada móvil), ≤250 MB y 1500 archivos en total, y ≤20 s hasta jugar. La descarga inicial se cuenta hasta el evento `gameplayStart` [oficial] ([CrazyGames](https://docs.crazygames.com/requirements/technical/)).

La consecuencia es un núcleo de arranque de 5–20 MB con código, UI, el LOD lejano de todo el mapa y la zona de aparición; el resto llega por streaming [inferencia]. El battle royale regala una ventana: mientras el jugador cae desde el avión, se puede precargar la zona de aterrizaje que ha elegido. Con 126 MB de ortofoto y ~40 MB de packs, el mapa entero cabe en el límite total de 250 MB de CrazyGames, pero no en el de 1500 archivos. Las 1754 teselas habría que agruparlas, por ejemplo en packs por chunk o por bloque del atlas [inferencia]. La regla de Poki de no hacer peticiones externas solo choca si los datos se sirven desde un CDN propio. Elegir portal condiciona la arquitectura.

En GitHub Pages el tamaño no es el problema; la caché y la transferencia sí. Sus límites son [oficial] ([GitHub Docs](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)):

- El sitio publicado no puede superar **1 GB**: el código, ~40 MB de packs y 126 MB de ortofoto caben de sobra.
- Tiene un límite blando de **100 GB/mes** de transferencia.
- Responde con error 429 cuando se le limita.

Además, según una respuesta del soporte de GitHub recogida en una copia de StackExchange, Pages sirve todo con `Cache-Control: max-age=600` y no se puede cambiar [oficial, fuente indirecta] ([copia de StackExchange](https://backiee.wasmer.app/http_webapps_stackexchange_com/questions/119286/caching-assets-in-website-served-from-github-pages)). Así, cualquier visita posterior a esos 10 minutos revalidaría cientos de archivos. En cuanto al tráfico, una sesión nueva que recorra todo el mapa descargaría ~170 MB (packs más ortofoto completa), y 100 GB/mes dan para unas ~600 sesiones así [inferencia aritmética]. Con streaming y caché, una sesión típica bajará bastante menos, pero el techo sigue siendo bajo para un juego con público.

El plan natural [inferencia]:

- Todo en Pages mientras el tráfico sea pequeño.
- Nombres de archivo con hash del contenido, más un manifiesto pequeño que siempre se consulta primero a la red.
- Un Service Worker que sirve primero desde la Cache API, de modo que `max-age=600` deja de importar tras la primera visita.
- Cuando la transferencia se acerque a 100 GB/mes, un CDN delante o un almacenamiento de objetos con CORS (imprescindible para texturas WebGL) y caché `immutable`.

Las cuotas de almacenamiento lo permiten [oficial] ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)):

- Chrome y Safari 17+ dan hasta ~60 % del disco por origen.
- Firefox, en modo best-effort, da el menor de 10 % del disco o 10 GiB.
- `navigator.storage.persist()` protege los datos de la limpieza por falta de espacio.
- Safari borra lo escrito por scripts tras **7 días sin interacción**, salvo en las apps añadidas a la pantalla de inicio.

Con ~170 MB, el mapa entero cabe en la caché incluso en móvil: el riesgo real es el borrado de Safari, no la cuota [inferencia].

## La red móvil pide WebSocket binario hoy y datagramas mañana

Aunque la jugabilidad no está construida, la red también decide quién puede jugar. La contradicción entre notas sobre Safari se resuelve a favor de la fuente primaria:

- WebKit anunció WebTransport en **Safari 26.4** (24 de marzo de 2026), con datagramas no fiables y un fallback sobre HTTP/2 y TCP [oficial] ([WebKit, Safari 26.4](https://webkit.org/blog/17862/webkit-features-for-safari-26-4/)).
- MDN lo marca como Baseline desde marzo de 2026 ([MDN](https://developer.mozilla.org/docs/Web/API/WebTransport/datagrams)).
- El artículo que lo sitúa en Safari 17.4 (marzo de 2024) se equivoca [anécdota contradicha] ([Lupyd](https://blogs.lupyd.com/blog/the-state-of-webtransport-and-the-proxy-problem/)).

Sigue sin confirmarse si Safari 26.4 lo trae también en iOS y iPadOS, porque las notas no lo especifican.

El lado del servidor está verde. Según el análisis de Lupyd [anécdota/opinión] ([Lupyd](https://blogs.lupyd.com/blog/the-state-of-webtransport-and-the-proxy-problem/)):

- nginx, el proxy de Cloudflare, AWS ALB/CloudFront, HAProxy y Traefik no enrutan WebTransport.
- Envoy es la única excepción madura.
- Node y Deno no lo traen de serie.

Colyseus marca su transporte WebTransport como experimental [oficial] ([Colyseus](https://docs.colyseus.io/server/transport/webtransport)).

Los shooters .io con detalles públicos usan WebSocket: agar.io [pre-2025] ([Gaffer On Games](https://gafferongames.com/post/why_cant_i_send_udp_packets_from_a_browser/)) y la recreación abierta de surviv.io, con uWebSockets.js [oficial] ([survev](https://github.com/survev/survev)). El precio de TCP es el bloqueo en cabeza de cola: un paquete perdido retiene todo el estado posterior [opinión] ([Gaffer On Games](https://gafferongames.com/post/why_cant_i_send_udp_packets_from_a_browser/)). Es justo el caso de las redes móviles: una traza real de Apex mostró latencias de 31, 263 y 522 ms (mínima, media y máxima) [medido, pre-2025] ([EA/Respawn](https://www.ea.com/games/apex-legends/news/servers-netcode-developer-deep-dive)).

La recomendación [inferencia]:

- WebSocket binario (uWebSockets.js o Bun) detrás de una interfaz de transporte intercambiable.
- `wss://` con un certificado válido, porque el cliente se sirve por HTTPS desde Pages.
- Datagramas WebTransport para snapshots e inputs cuando el servidor lo soporte, sabiendo que no podrán ir detrás del proxy de Cloudflare.

Colyseus 0.18 ya incluye predicción, reconciliación, rebobinado para validar impactos y filtrado de estado por cliente. Su demo de battle royale tiene 50 jugadores [oficial] ([Colyseus](https://docs.colyseus.io/netcode)).

El presupuesto de ancho de banda define la experiencia en 4G. Referencias publicadas:

- Apex funciona a **20 Hz** con ~60 kB/s por cliente al empezar la partida, y calcula que 60 Hz triplicaría esa cifra [medido, pre-2025] ([EA/Respawn](https://www.ea.com/games/apex-legends/news/servers-netcode-developer-deep-dive)).
- Epic apuntó a 20 Hz con 100 jugadores en Fortnite [oficial, pre-2025] ([Unreal Engine](https://unrealengine.com/en-US/tech-blog/unreal-engine-improvements-for-fortnite-battle-royale)).
- survev simula a 100 Hz y envía a 33 Hz [oficial, configuración] ([survev](https://raw.githubusercontent.com/survev/survev/master/configType.ts)).

Gaffer muestra cuánto se puede comprimir: su cuantización pasa de 321 a 80 bits por objeto, y aún menos con deltas respecto al último estado confirmado [medido, pre-2025] ([Gaffer On Games](https://gafferongames.com/post/snapshot_compression/)). Con eso, 20–40 entidades relevantes a 20 Hz suponen ~4–8 kB/s de carga útil por cliente [inferencia].

Para no enviarlo todo a todos, basta una rejilla de interés: celdas de 100–250 m y menos frecuencia de envío cuanto más lejos. Es la versión sencilla del Replication Graph que Epic creó porque 100 jugadores y ~50 000 actores saturaban la CPU del servidor [oficial] ([Epic](https://dev.epicgames.com/documentation/unreal-engine/replication-graph-in-unreal-engine)). El peor caso es el círculo final, cuando todos están dentro del área de interés de todos. En el cliente móvil, un búfer de interpolación adaptativo y el reenvío redundante de inputs absorben la variación de latencia [inferencia basada en las técnicas de Gambetta] ([Gambetta](https://gabrielgambetta.com/entity-interpolation.html)).

Como el cliente de navegador es totalmente inspeccionable, la autoridad del servidor es el único antitrampas real. Krunker limitaba los ángulos de apuntado en el cliente sin revalidarlos en el servidor [anécdota] ([AnticheatJS](https://www.github.com/hrt/AnticheatJS)). Para alojar, conviene un contenedor portable: Hathora cerró su hosting de juegos en 2026 y Stormgate perdió sus modos online [oficial/prensa] ([GamesBeat](https://gamesbeat.com/hathora-acquired-will-exit-game-infrastructure-biz-and-hand-over-customers-to-nitrado/); [TechSpot](https://www.techspot.com/news/111969-stormgate-servers-go-dark-following-ai-focused-hosting.html)).

## Diez contradicciones resueltas y los huecos que solo medirá el proyecto

| Tema | Una fuente dice | Otra dice | Resolución |
|---|---|---|---|
| Memoria por pestaña en iOS | ~1,5 GB de límite blando, menos en iPhones con poca RAM; 4 GB+ en iPad de 8 GB ([WebKit 277848](https://bugs.webkit.org/show_bug.cgi?id=277848), [268816](https://bugs.webkit.org/show_bug.cgi?id=268816)) | ~500 MB; equipos viejos que no arrancan con 100 MB ([Unity](https://discussions.unity.com/t/webgl-memory-increment-issue-and-crash-on-ios/894771), [foro three.js](https://discourse.threejs.org/t/issues-with-complex-scene-on-ios/46356)) | Ambas son ciertas en su contexto. 1,5 GB es el techo sin presión en iPhones modernos; el cierre llega antes con presión, poca RAM o un heap Wasm contiguo. Planificar ~600–700 MB en el nivel bajo |
| WebTransport en Safari | Safari 17.4, marzo de 2024 ([Lupyd](https://blogs.lupyd.com/blog/the-state-of-webtransport-and-the-proxy-problem/)) | Safari 26.4, marzo de 2026 ([WebKit](https://webkit.org/blog/17862/webkit-features-for-safari-26-4/)) | Gana WebKit, y el Baseline de MDN desde marzo de 2026 lo confirma. Sin confirmar en iOS |
| Cascadas de `SunLight` | 4 (texto del [PR #34221](https://github.com/mrdoob/three.js/pull/34221)) | 2, tras un commit posterior ([notas de r186](https://github.com/mrdoob/three.js/releases/tag/r186)) | Lo publicado casi seguro usa 2; verificar en el código |
| Cobertura de WebGPU | ~87 % (caniuse) | 83 % (web3dsurvey); 68 % (jugadores de Poki) | Son poblaciones distintas; para un juego web, planificar con el 68 % |
| WebGPU en Safari 26 | Activo por defecto en macOS Tahoe e iOS 26 ([WebKit](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/)) | caniuse lo marca parcial en Safari 26.0–27.1 para macOS ([caniuse](https://caniuse.com/webgpu)) | Disponible pero con huecos; en macOS antiguos no existe `navigator.gpu` |
| Descarga inicial en Poki | <8 MB ([SDK](https://sdk.poki.com/new-requirements)) | ≤5 MB ([guía](https://developers.poki.com/guide/web-game-engines)) | Planificar con 5 MB |
| Memoria en Android | Fallos por encima de 256 MB en Chrome de 32 bits (2020) | Entre 4 y 16 veces más que iOS (comentario de 2026) | La primera está superada en equipos de 64 bits; no hay límite publicado, así que hay que medir |
| WebGPU en móvil | Pixel 5: WebGL2 mucho más rápido (junio de 2026) | No se reproduce en septiembre de 2026 ([foro Babylon.js](https://forum.babylonjs.com/t/webgpu-on-mobile-is-it-ready/63694)) | Causa desconocida; medir por clase de dispositivo |
| Sombras cacheadas | `autoUpdate=false` redujo los draw calls a la mitad | Sin ganancia en un móvil ([foro three.js](https://discourse.threejs.org/t/shadowmap-halves-my-fps/11519)) | Depende de si la sombra era el cuello; no aplica a cascadas que siguen a la cámara |
| Presupuesto de draw calls | <100 en móvil (McCurdy, vía Utsubo) | <200 (NotBlox); unos pocos cientos (R3F) | Todo es opinión; los mantenedores piden medir tiempo, no contar llamadas |

Faltan mediciones clave, y casi todas solo puede aportarlas el propio proyecto:

- No hay ningún desglose de tiempos por pasada de un mundo abierto three.js comparable en iGPU o móvil.
- Ningún benchmark de 2025–2026 compara en tiempo de fotograma `BatchedMesh`, mallas fusionadas e `InstancedMesh` en WebGL2. Paprika3D solo da conteos.
- Nadie ha vuelto a medir `WebGPURenderer` frente a `WebGLRenderer` desde r184.
- No hay tiempos de GTAO en iGPU ni de N8AO en móvil.
- No hay ninguna medición independiente de la transcodificación de KTX2 en Android de gama baja o en iPhone; solo la de Ludicon, que es proveedor.
- No se conoce el límite de memoria de iOS por modelo, ni si la memoria de GPU cuenta para él.
- No se sabe si siguen abiertos la regresión de caché de sombras posterior a r164 y el bug de multi-draw en Chromium.
- No hay estudios sobre la precisión con que detect-gpu predice los fps reales.
- Ningún battle royale de navegador publica su ancho de banda por cliente ni su uso de WebTransport.

La consecuencia práctica es que la telemetría (fps, escala de render, nivel elegido, nombre de la GPU, banderas de fallo), que Slow Roads ya envía a su analítica, se convertirá en la fuente más fiable del proyecto [inferencia sobre [web.dev: Slow Roads](https://web.dev/case-studies/slow-roads)].

## Conclusión

La lectura de conjunto contradice la intuición habitual: lo que limita un aspecto «nuevo AAA» en el navegador son los bytes y las pasadas, más que los shaders. Los cambios que más amplían el alcance son invisibles en una RTX 3060 Ti:

- streaming con presupuesto de memoria;
- texturas comprimidas para la GPU;
- buffers cuantizados;
- uno o dos materiales por chunk;
- proxies de sombra;
- impostores.

Por eso no hay que elegir entre fidelidad y alcance hasta llegar al escalón de los niveles. El activo estratégico es la canalización de workers que ya construye los chunks. Si ese mismo paso genera todos los derivados (proxies HLOD, proxies de sombra, buffers meshopt cuantizados, referencias KTX2 y conjuntos de visibilidad precalculados), la construcción del mapa se convierte en el optimizador. Ahí está lo de «hiperoptimizado»: en el pipeline de datos, no en trucos por fotograma.

«Casi todos» tiene que ser un contrato medido y no una aspiración. Por ejemplo, ≥30 fps sostenidos tras cinco minutos en un Chromebook de 4 GB o en un Android de gama media de 3–4 años, y ≤700 MB de pestaña en iPhone. Por debajo de ese suelo, un sondeo honesto al estilo de Roblox, porque Slow Roads demuestra que sin telemetría no se sabe a quién se pierde. El propio formato ayuda a calibrar presupuestos. Al principio de la partida los jugadores están dispersos: la red pesa poco y el streaming mucho. En el círculo final ocurre lo contrario: el área es pequeña, pero se concentran los 100 jugadores con sus mallas animadas y todo el tráfico de red. Ese momento es el peor caso simultáneo de CPU, GPU y red, así que conviene fijar los presupuestos del nivel bajo para él y no para el paseo inicial.

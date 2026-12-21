// Loading screen (index.html #loading, css/style.css .ld-*). A classic script, so it runs before the game's
// module graph (three.js) has even downloaded.
//  - Background: src/ui/loadingGL.js draws the shots live (depth parallax, clouds, sun rays), in a worker when the
//    browser can; without WebGL2, or with reduced motion, the plain images cycle with a CSS drift.
//  - Tips rotate, the title follows the mouse a little.
//  - main.js reports progress (#loadbar, #loadstage, #loadtext, #loadpct) and calls window.__loadingDone() when the
//    city is built: "press any key" (skipped for the review harness: ?cam=, ?nogate), then the light swells
//    into the game and the screen goes, freeing its images and its GL context.
(() => {
  const root = document.getElementById('loading');
  if (!root) return;
  const params = new URLSearchParams(location.search);
  const shots = [...root.querySelectorAll('.ld-shot')];
  const cap = document.getElementById('ldcap');
  const tip = document.getElementById('ldtip');
  const touch = matchMedia('(pointer: coarse)').matches;
  // phones and tablets, as isMobileDevice() in src/core/quality.js: there the background is drawn at most 60 times a second
  const mobileDevice = /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || '') || (navigator.maxTouchPoints > 1 && /macintosh/i.test(navigator.userAgent || ''));
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const go = document.getElementById('ldgo');
  if (go) go.querySelector('.ld-key').textContent = touch ? 'Toca' : 'Pulsa cualquier tecla';

  // ---- tips: the controls first, then facts about the map in a shuffled order
  const CONTROLS = touch ? [
    'Arrastra el dedo en la parte izquierda de la pantalla para moverte y en el resto para mirar.',
    'Los botones de la derecha suben, bajan, aceleran y cambian entre volar y caminar.',
  ] : [
    'W A S D para moverte y arrastra con el ratón para mirar.',
    'Pulsa G para cambiar entre volar y caminar a pie de calle.',
    'Mayúsculas para ir más rápido. En vuelo, Q y E bajan y suben.',
    'La rueda del ratón ajusta la velocidad de vuelo.',
  ];
  const FACTS = [
    'Cada edificio sale del Catastro: su planta y su número de pisos.',
    'El relieve, los árboles y los coches aparcados vienen del LiDAR del ICGC de 2022.',
    'Las marcas viales están medidas sobre la ortofoto de 10 cm del ICGC.',
    'Más de 12.000 coches aparcados, cada uno donde lo vieron el LiDAR o la ortofoto.',
    'Las placas con el nombre de la calle están en las esquinas, como en Gavà.',
  ].sort(() => Math.random() - 0.5);
  const order = CONTROLS.concat(FACTS);
  let ti = 0;
  tip.textContent = order[ti++];
  const tipTimer = setInterval(() => {
    tip.classList.add('swap');
    setTimeout(() => { tip.textContent = order[ti++ % order.length]; tip.classList.remove('swap'); }, 450);
  }, 6500);

  const setCap = (i) => {
    cap.classList.add('swap');
    setTimeout(() => { cap.textContent = shots[i].dataset.cap || ''; cap.classList.remove('swap'); }, 600);
  };

  // ---- the title comes in once the picture behind it is on screen (the live background, else the first image)
  const begin = () => root.classList.add('go');
  setTimeout(begin, 2500);

  // ---- the title leans towards the mouse
  let mx = 0, my = 0;
  addEventListener('pointermove', (e) => {
    mx = e.clientX / innerWidth * 2 - 1; my = e.clientY / innerHeight * 2 - 1;
    root.style.setProperty('--mx', mx.toFixed(3)); root.style.setProperty('--my', my.toFixed(3));
    if (gl) gl.post({ type: 'mouse', x: mx, y: my });
  }, { passive: true });

  // ---- background: live WebGL, or the CSS slideshow
  const url = (p) => new URL(p, location.href).href;
  const shotData = shots.map((im) => {
    const id = im.dataset.id, sun = im.dataset.sun ? im.dataset.sun.split(',').map(Number) : null;
    return { id, col: url(`assets/ui/load_${id}.webp`), colS: url(`assets/ui/load_${id}_s.webp`), dep: url(`assets/ui/load_${id}_d.webp`),
      sun, hz: +im.dataset.hz || 0.3 };
  });
  let canvas = document.getElementById('ldgl');
  let gl = null, cssTimer = 0;

  function cssSlideshow() {
    if (shots[0].complete) begin(); else shots[0].addEventListener('load', begin, { once: true });
    // the first shot is in the HTML (preloaded); the others load once it is on screen, at low priority
    const ready = shots.map((im, i) => i === 0);
    setTimeout(() => shots.forEach((im, i) => {
      if (i === 0) return;
      im.fetchPriority = 'low';
      im.onload = () => { ready[i] = true; };
      im.sizes = '100vw'; im.srcset = `assets/ui/load_${im.dataset.id}_s.webp 1280w, assets/ui/load_${im.dataset.id}.webp 1920w`;
      im.src = `assets/ui/load_${im.dataset.id}_s.webp`;
    }), 2500);
    let cur = 0;
    cssTimer = setInterval(() => {
      let n = (cur + 1) % shots.length;
      while (n !== cur && !ready[n]) n = (n + 1) % shots.length;
      if (n === cur) return;
      const a = shots[cur], b = shots[n];
      a.classList.remove('on'); a.classList.add('was');
      b.classList.remove('was'); b.classList.add('on');
      setTimeout(() => a.classList.remove('was'), 2000);
      setCap(n);
      cur = n;
    }, 8000);
  }

  // in a worker when the browser draws WebGL2 there (smooth while the game loads), else on this thread, else CSS
  function startGL(inWorker) {
    const tier = touch || (navigator.hardwareConcurrency || 8) <= 4 ? 'low' : 'high';
    const init = { type: 'init', shots: shotData, w: innerWidth, h: innerHeight, dpr: Math.min(devicePixelRatio || 1, 2), tier,
      stats: params.has('glstats'), maxFps: params.get('fps') ? +params.get('fps') || 0 : mobileDevice ? 60 : 0 };   // (src/core/frameCap.js)
    let worker = null;
    const onMsg = (m) => {
      if (m.type === 'ready') { root.classList.add('gl'); root.dataset.bg = inWorker ? 'worker' : 'main'; setTimeout(begin, 250); }
      else if (m.type === 'shot') setCap(m.i);
      else if (m.type === 'stats') root.dataset.glfps = `${m.fps} ${m.w}x${m.h}`;
      else if (m.type === 'bench') root.dataset.glms = m.ms;
      else if (m.type === 'fail') {
        gl = null; root.classList.remove('gl');
        if (inWorker) {
          // the transferred canvas cannot be drawn here: a fresh one for this thread
          if (worker) worker.terminate();
          const c = document.createElement('canvas'); c.id = 'ldgl'; canvas.replaceWith(c); canvas = c;
          startGL(false);
        } else { console.warn('loading screen: no live background:', m.why); root.dataset.bg = 'css'; cssSlideshow(); }
      }
    };
    if (inWorker) {
      const off = canvas.transferControlToOffscreen();
      const w = worker = new Worker('src/ui/loadingGL.js');
      w.onmessage = (e) => onMsg(e.data);
      w.onerror = (e) => { e.preventDefault(); w.terminate(); onMsg({ type: 'fail', why: e.message || 'worker error' }); };
      w.postMessage({ ...init, canvas: off }, [off]);
      gl = { post: (m) => w.postMessage(m) };
    } else {
      gl = { post: () => {} };
      const run = () => {
        const inst = self.LoadingGL(canvas, init, onMsg);
        if (inst && gl) gl.post = (m) => inst[m.type] && inst[m.type](m);
      };
      if (self.LoadingGL) run();
      else {
        const s = document.createElement('script');
        s.src = 'src/ui/loadingGL.js'; s.onload = run; s.onerror = () => onMsg({ type: 'fail', why: 'script' });
        document.head.appendChild(s);
      }
    }
  }
  addEventListener('resize', () => gl && gl.post({ type: 'resize', w: innerWidth, h: innerHeight, dpr: Math.min(devicePixelRatio || 1, 2) }));
  if (still || params.has('nogl')) cssSlideshow();
  else startGL(typeof canvas.transferControlToOffscreen === 'function' && typeof Worker === 'function' && !params.has('glmain'));

  // ---- the end: press any key, then into the game
  const gate = !(params.has('cam') || params.has('nogate') || params.has('fast'));
  let leaving = false;
  window.__loadingCovers = true;           // main.js draws the city only now and then while this covers it
  const leave = () => {
    if (leaving) return;
    leaving = true;
    window.__loadingCovers = false;
    root.classList.add('leaving');
    if (gl) gl.post({ type: 'exit' });
    setTimeout(() => root.classList.add('hidden'), 650);
  };
  window.__loadingDone = () => {
    root.classList.add('ready');
    if (!gate) { leave(); return; }
    const onKey = (e) => {
      if (e.repeat || ['Shift', 'Control', 'Alt', 'Meta', 'Tab'].includes(e.key)) return;
      e.preventDefault(); e.stopImmediatePropagation();          // the key that starts does not also fly
      off(); leave();
    };
    const onPtr = (e) => { e.preventDefault(); off(); leave(); };
    const off = () => { removeEventListener('keydown', onKey, true); root.removeEventListener('pointerdown', onPtr); };
    addEventListener('keydown', onKey, true);
    root.addEventListener('pointerdown', onPtr);
  };

  // once hidden and faded: stop, drop the images and the GL context (?holdload keeps it, to review it)
  const hold = params.has('holdload');
  new MutationObserver((_, obs) => {
    if (!root.classList.contains('hidden')) return;
    if (hold) { root.classList.remove('hidden', 'leaving'); leaving = false; return; }
    obs.disconnect();
    setTimeout(() => {
      clearInterval(tipTimer); clearInterval(cssTimer);
      if (gl) gl.post({ type: 'stop' });
      gl = null;
      for (const im of shots) { im.removeAttribute('srcset'); im.removeAttribute('src'); }
      root.style.display = 'none';
    }, 1300);
  }).observe(root, { attributes: true, attributeFilter: ['class'] });
})();

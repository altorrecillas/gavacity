// Loading screen (index.html #loading, css/style.css .ld-*). A classic script, so it runs before the game's
// module graph (three.js) has even downloaded: the shots cycle and the tips rotate from the first paint.
// main.js only reports progress (#loadbar, #loadstage, #loadtext, #loadpct) and adds .hidden when the city is
// built; this then frees the shots (several MB of decoded images, which a phone wants back for the map).
(() => {
  const root = document.getElementById('loading');
  if (!root) return;
  const shots = [...root.querySelectorAll('.ld-shot')];
  const cap = document.getElementById('ldcap');
  const tip = document.getElementById('ldtip');
  const touch = matchMedia('(pointer: coarse)').matches;

  const TIPS = (touch ? [
    'Arrastra el dedo en la parte izquierda de la pantalla para moverte y en el resto para mirar.',
    'Los botones de la derecha suben, bajan, aceleran y cambian entre volar y caminar.',
  ] : [
    'W A S D para moverte y arrastra con el ratón para mirar.',
    'Pulsa G para cambiar entre volar y caminar a pie de calle.',
    'Mayúsculas para ir más rápido. En vuelo, Q y E bajan y suben.',
    'La rueda del ratón ajusta la velocidad de vuelo.',
  ]).concat([
    'Cada edificio sale del Catastro: su planta y su número de pisos.',
    'El relieve, los árboles y los coches aparcados vienen del LiDAR del ICGC de 2022.',
    'Las marcas viales están medidas sobre la ortofoto de 10 cm del ICGC.',
    'Más de 12.000 coches aparcados, cada uno donde lo vieron el LiDAR o la ortofoto.',
    'Las placas con el nombre de la calle están en las esquinas, como en Gavà.',
  ]);
  // controls first, then the facts in a shuffled order
  const facts = TIPS.slice(touch ? 2 : 4).sort(() => Math.random() - 0.5);
  const order = TIPS.slice(0, touch ? 2 : 4).concat(facts);
  let ti = 0;
  const showTip = () => {
    tip.classList.add('swap');
    setTimeout(() => { tip.textContent = order[ti++ % order.length]; tip.classList.remove('swap'); }, 450);
  };
  tip.textContent = order[ti++];
  const tipTimer = setInterval(showTip, 6500);

  // the first shot is in the HTML (preloaded); the others load once it is on screen, at low priority
  const srcOf = (id) => ({ src: `assets/ui/load_${id}_s.webp`, srcset: `assets/ui/load_${id}_s.webp 1280w, assets/ui/load_${id}.webp 1920w` });
  const ready = shots.map((im, i) => i === 0);
  setTimeout(() => shots.forEach((im, i) => {
    if (!im.dataset.id) return;
    im.fetchPriority = 'low';
    im.onload = () => { ready[i] = true; };
    const s = srcOf(im.dataset.id);
    im.sizes = '100vw'; im.srcset = s.srcset; im.src = s.src;
  }), 2500);

  let cur = 0;
  const next = () => {
    let n = (cur + 1) % shots.length;
    while (n !== cur && !ready[n]) n = (n + 1) % shots.length;     // skip shots still downloading
    if (n === cur) return;
    const a = shots[cur], b = shots[n];
    a.classList.remove('on'); a.classList.add('was');
    b.classList.remove('was'); b.classList.add('on');
    setTimeout(() => a.classList.remove('was'), 2000);
    cap.classList.add('swap');
    setTimeout(() => { cap.textContent = b.dataset.cap || ''; cap.classList.remove('swap'); }, 600);
    cur = n;
  };
  const shotTimer = setInterval(next, 8000);

  // once main.js hides the screen and the fade is over: stop, and drop the images (?holdload keeps it, to review it)
  const hold = new URLSearchParams(location.search).has('holdload');
  new MutationObserver((_, obs) => {
    if (!root.classList.contains('hidden')) return;
    if (hold) { root.classList.remove('hidden'); return; }
    obs.disconnect();
    setTimeout(() => {
      clearInterval(tipTimer); clearInterval(shotTimer);
      for (const im of shots) { im.removeAttribute('srcset'); im.removeAttribute('src'); }
      root.style.display = 'none';
    }, 1300);
  }).observe(root, { attributes: true, attributeFilter: ['class'] });
})();

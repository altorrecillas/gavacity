// Living background of the loading screen: the in-game shots of Gavà (assets/ui/load_*.webp) drawn in WebGL2 with
// their depth maps, so the camera drifts through them with real parallax (and follows the mouse), clouds sail
// behind the hills, the low sun throws rays through the skyline with a lens flare, dust glints in the light,
// and each shot reveals the next one from the horizon towards the camera.
//
// Runs in a worker on an OffscreenCanvas when the browser can (the game builds the city on the main thread
// meanwhile, and this keeps its own pace); otherwise loading.js loads it as a plain script and calls
// self.LoadingGL(canvas, opts, post). Messages: init / resize / mouse / exit / stop in, ready / shot / fail out.
(() => {
  const HOLD = 8.5, TRANS = 2.6;                     // seconds on a shot, seconds of the reveal into the next
  const PAR = 0.022, FOCUS = 0.3;                    // parallax (screen widths per unit of disparity), pivot depth

  function create(canvas, opts, post) {
    const tier = opts.tier === 'low' ? 'low' : 'high';
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false,
      premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: tier === 'low' ? 'low-power' : 'default' });
    if (!gl) { post({ type: 'fail', why: 'no webgl2' }); return null; }

    const Q = tier === 'low' ? { steps: 12, rays: 18, oct: 4, px: 0.9e6 } : { steps: 26, rays: 40, oct: 5, px: 2.2e6 };
    const VS = `#version 300 es
      in vec2 p; out vec2 vUv;
      void main() { vUv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5); gl_Position = vec4(p, 0.0, 1.0); }`;
    const FS = `#version 300 es
      precision highp float;
      #define STEPS ${Q.steps}
      #define RAYS ${Q.rays}
      #define OCT ${Q.oct}
      in vec2 vUv; out vec4 o;
      uniform sampler2D uC0, uD0, uC1, uD1;
      uniform vec4 uXf0, uXf1;          // image uv = screen uv * xy + zw
      uniform vec2 uPar0, uPar1;        // parallax offset, image uv per unit of disparity
      uniform vec3 uSun0, uSun1;        // sun in image uv; z = 1 when it is in front of the camera
      uniform float uHz0, uHz1;         // horizon, image uv y
      uniform float uSeed0, uSeed1;
      uniform vec3 uSunS;               // sun in screen uv (blended between the shots), z = its visibility
      uniform float uMix, uT, uExit, uAsp;
      uniform vec2 uMouse;

      float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
      }
      float fbm(vec2 p) {
        float s = 0.0, a = 0.5; mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
        for (int i = 0; i < OCT; i++) { s += a * noise(p); p = m * p; a *= 0.5; }
        return s;
      }
      float dep(sampler2D D, vec2 p) { return texture(D, p).r; }             // sqrt(disparity); 0 = sky
      float sky(sampler2D D, vec2 p) { return 1.0 - smoothstep(0.0, 0.03, dep(D, p)); }

      // parallax occlusion: march the view ray from the nearest depth back to the sky, then refine
      vec2 pom(sampler2D D, vec2 uv, vec2 par, out float hit) {
        float stepH = 1.0 / float(STEPS);
        float h = 1.0; vec2 p = uv - par * (h - ${FOCUS.toFixed(2)});
        float v = dep(D, p), d = v * v;
        float ph = h, pd = d;
        for (int i = 0; i < STEPS; i++) {
          if (d >= h) break;
          ph = h; pd = d; h -= stepH;
          p = uv - par * (h - ${FOCUS.toFixed(2)});
          v = dep(D, p); d = v * v;
        }
        float a = ph - pd, b = d - h;
        float hh = mix(ph, h, clamp(a / max(a + b, 1e-5), 0.0, 1.0));
        p = uv - par * (hh - ${FOCUS.toFixed(2)});
        hit = dep(D, p);
        return p;
      }

      vec4 clouds(vec2 q, float hz, vec3 sun, float seed, vec3 skyc) {
        float e = hz - q.y;                                     // height above the horizon
        if (e <= 0.0) return vec4(0.0);
        float k = 1.0 / (e * 2.0 + 0.06);
        vec2 cp = vec2((q.x - 0.5) * 1.7778 * k * 1.1, k * 1.7) + vec2(uT * 0.03, uT * 0.008) + seed * 17.0;
        float n = fbm(cp);
        float dens = smoothstep(0.46, 0.74, n);
        vec2 toSun = normalize((sun.xy - q) * vec2(1.7778, 1.0) + 1e-4);
        float n2 = fbm(cp + vec2(toSun.x, -toSun.y) * 0.22);
        float rim = clamp((n - n2) * 5.0 + 0.45, 0.0, 1.0);
        float sd = length((q - sun.xy) * vec2(1.7778, 1.0));
        float glow = exp(-sd * 2.6) * sun.z;
        float lum = dot(skyc, vec3(0.299, 0.587, 0.114));
        vec3 shade = mix(vec3(0.34, 0.29, 0.36), skyc * 0.55, 0.3) * (0.65 + 0.45 * lum);
        vec3 lit = vec3(1.0, 0.74, 0.5) * (0.85 + 0.45 * lum);
        vec3 c = mix(shade, lit, clamp(rim * 0.75 + glow * 0.9, 0.0, 1.0)) + vec3(1.0, 0.62, 0.32) * glow * rim * 0.6;
        return vec4(c, dens * smoothstep(0.02, 0.16, e) * 0.9);
      }

      vec3 rays(sampler2D D, vec2 q, vec3 sun) {
        if (sun.z < 0.5) return vec3(0.0);
        vec2 dl = sun.xy - q;
        float jit = hash(gl_FragCoord.xy + fract(uT * 7.0) * 61.0);
        float acc = 0.0;
        for (int i = 0; i < RAYS; i++) {
          vec2 p = q + dl * ((float(i) + jit) / float(RAYS)) * 0.96;
          float dd = length((p - sun.xy) * vec2(1.7778, 1.0));
          acc += sky(D, p) * exp(-dd * 4.5);
        }
        acc /= float(RAYS);
        float d0 = length(dl * vec2(1.7778, 1.0));
        return vec3(1.0, 0.66, 0.36) * acc * exp(-d0 * 2.4) * 0.12;
      }

      vec3 shot(sampler2D C, sampler2D D, vec2 uv, vec4 xf, vec2 par, vec3 sun, float hz, float seed, out float hit) {
        vec2 q = uv * xf.xy + xf.zw;
        vec2 p = pom(D, q, par, hit);
        vec2 ca = (uv - 0.5) * 0.0022 * length(uv - 0.5);    // a little chromatic aberration towards the edges
        vec3 c = vec3(texture(C, p + ca).r, texture(C, p).g, texture(C, p - ca).b);
        float s = 1.0 - smoothstep(0.0, 0.03, hit);
        if (s > 0.0) {
          // a deeper sky away from the sun (graduated, cooler towards the top), then the clouds
          float sd = length((p - sun.xy) * vec2(1.7778, 1.0));
          float up = clamp((hz - p.y) / max(hz, 0.05), 0.0, 1.0);
          vec3 deep = c * mix(vec3(1.0), vec3(0.62, 0.7, 0.86), up * (1.0 - exp(-sd * 2.2)) * mix(1.0, 0.5, 1.0 - sun.z));
          c = mix(c, deep, s);
          vec4 cl = clouds(p, hz, sun, seed, c); c = mix(c, cl.rgb, cl.a * s);
        }
        vec3 bl = textureLod(C, p, 4.5).rgb;                  // bloom of the bright parts (sea glitter, sky)
        c += max(bl - 0.75, 0.0) * 0.3;
        c += rays(D, p, sun);
        return c;
      }

      vec3 motes(vec2 uv) {
        vec3 acc = vec3(0.0);
        for (int L = 0; L < 2; L++) {
          float fl = float(L);
          float sc = mix(7.0, 4.0, fl);
          vec2 q = vec2(uv.x * uAsp, uv.y) * sc + vec2(uT * 0.05, -uT * (0.1 + 0.06 * fl)) + uMouse * (0.15 + 0.25 * fl);
          vec2 id = floor(q), f = fract(q);
          float h = hash(id + fl * 17.0);
          if (h > 0.62) {
            vec2 c = vec2(0.3 + 0.4 * hash(id + 3.1), 0.3 + 0.4 * hash(id + 7.7)) + 0.1 * vec2(sin(uT * 0.7 + h * 40.0), cos(uT * 0.5 + h * 20.0));
            float sz = mix(0.035, 0.09, fl) * (0.6 + h);
            float b = smoothstep(sz, sz * 0.25, length(f - c)) * (0.55 + 0.45 * sin(uT * 1.3 + h * 50.0));
            float sb = exp(-length((uv - uSunS.xy) * vec2(uAsp, 1.0)) * 1.8);
            acc += vec3(1.0, 0.84, 0.6) * b * (0.02 + 0.12 * sb * uSunS.z);
          }
        }
        return acc;
      }

      vec3 flare(vec2 uv) {
        vec2 s = uSunS.xy;
        float vis = uSunS.z;
        if (vis <= 0.0) return vec3(0.0);
        vec2 d = (uv - s) * vec2(uAsp, 1.0);
        float r = length(d);
        vec3 c = vec3(1.0, 0.9, 0.7) * smoothstep(0.016, 0.009, r) * 0.7 + vec3(1.0, 0.8, 0.55) * (exp(-r * 30.0) * 0.4 + exp(-r * 6.0) * 0.06);
        c += vec3(1.0, 0.72, 0.45) * exp(-abs(d.y) * 140.0) * exp(-abs(d.x) * 2.6) * 0.18;    // anamorphic streak
        vec2 dir = vec2(0.5) - s;
        c += vec3(0.45, 0.7, 1.0) * smoothstep(0.05, 0.03, length((uv - (s + dir * 0.7)) * vec2(uAsp, 1.0))) * 0.05;
        c += vec3(1.0, 0.6, 0.3) * smoothstep(0.09, 0.05, length((uv - (s + dir * 1.25)) * vec2(uAsp, 1.0))) * 0.04;
        c += vec3(0.6, 1.0, 0.7) * smoothstep(0.025, 0.012, length((uv - (s + dir * 1.6)) * vec2(uAsp, 1.0))) * 0.07;
        float ring = length((uv - (s + dir * 2.0)) * vec2(uAsp, 1.0));
        c += vec3(0.8, 0.6, 1.0) * smoothstep(0.02, 0.0, abs(ring - 0.16)) * 0.035;
        return c * vis;
      }

      void main() {
        vec2 uv = vUv;
        float h0, h1;
        vec3 c = shot(uC0, uD0, uv, uXf0, uPar0, uSun0, uHz0, uSeed0, h0);
        if (uMix > 0.0) {
          vec3 c1 = shot(uC1, uD1, uv, uXf1, uPar1, uSun1, uHz1, uSeed1, h1);
          // the next shot comes in from the horizon towards the camera, along a ragged, glowing front
          float key = (1.0 - h1 * h1) + (fbm(uv * vec2(uAsp, 1.0) * 5.0) - 0.5) * 0.3;
          float edge = mix(1.3, -0.3, uMix);
          float m = smoothstep(edge - 0.06, edge + 0.06, key);
          c = mix(c, c1, m);
          c += vec3(1.0, 0.7, 0.4) * exp(-abs(key - edge) * 26.0) * (1.0 - abs(uMix * 2.0 - 1.0)) * 0.3;
        }
        // grade: filmic contrast and a little more colour, then the light on top
        vec3 cl1 = clamp(c, 0.0, 1.0);
        c = mix(cl1, cl1 * cl1 * (3.0 - 2.0 * cl1), 0.45) + max(c - 1.0, 0.0);
        float l = dot(c, vec3(0.299, 0.587, 0.114));
        c = l + (c - l) * 1.12;
        c += flare(uv) + motes(uv);
        c = mix(c, 0.8 + 0.2 * (1.0 - exp(-(c - 0.8) / 0.2)), step(0.8, c));   // soft shoulder: no hard white
        // into the game: the light swells to a warm white
        c = mix(c, vec3(1.0, 0.95, 0.86), smoothstep(0.25, 1.0, uExit) * 0.92);
        float vg = smoothstep(1.25, 0.35, length((uv - 0.5) * vec2(uAsp * 0.62, 1.0)));
        c *= mix(0.62, 1.0, vg);
        c += (hash(uv * 913.0 + fract(uT * 13.0)) - 0.5) * 0.035;      // film grain
        o = vec4(c, 1.0);
      }`;

    const sh = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    let prog;
    try {
      prog = gl.createProgram();
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
      gl.bindAttribLocation(prog, 0, 'p'); gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    } catch (e) { post({ type: 'fail', why: String(e.message || e) }); return null; }
    gl.useProgram(prog);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const U = {};
    for (const n of ['uC0', 'uD0', 'uC1', 'uD1', 'uXf0', 'uXf1', 'uPar0', 'uPar1', 'uSun0', 'uSun1', 'uHz0', 'uHz1', 'uSeed0', 'uSeed1',
      'uSunS', 'uMix', 'uT', 'uExit', 'uAsp', 'uMouse']) U[n] = gl.getUniformLocation(prog, n);
    gl.uniform1i(U.uC0, 0); gl.uniform1i(U.uD0, 1); gl.uniform1i(U.uC1, 2); gl.uniform1i(U.uD1, 3);

    // ---- shots: fetched as compressed bytes once, decoded and uploaded only around their turn (a phone keeps
    // two shots on the GPU, not five)
    const shots = opts.shots.map((s, i) => ({ ...s, i, blobs: null, tex: null, seed: (i * 0.371) % 1 }));
    const big = opts.w * opts.dpr > 1400;
    const fetchBlobs = (s) => s.blobs || (s.blobs = Promise.all([
      fetch(big ? s.col : s.colS).then(r => r.blob()), fetch(s.dep).then(r => r.blob())]));
    const upload = async (s) => {
      if (s.tex) return s.tex;
      const [cb, db] = await fetchBlobs(s);
      const [ci, di] = await Promise.all([createImageBitmap(cb), createImageBitmap(db, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })]);
      const mk = (img, mip) => {
        const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, mip ? gl.RGBA : gl.R8, mip ? gl.RGBA : gl.RED, gl.UNSIGNED_BYTE, img);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
        if (mip) gl.generateMipmap(gl.TEXTURE_2D);
        return t;
      };
      s.tex = { c: mk(ci, true), d: mk(di, false), aspect: ci.width / ci.height };
      ci.close(); di.close();
      return s.tex;
    };
    const drop = (s) => { if (s.tex) { gl.deleteTexture(s.tex.c); gl.deleteTexture(s.tex.d); s.tex = null; } };

    // ---- size
    let W = 0, H = 0;
    const resize = (m) => {
      const css = m.w * m.h, scale = Math.min(m.dpr, Math.sqrt(Q.px / css));
      W = Math.max(2, Math.round(m.w * scale)); H = Math.max(2, Math.round(m.h * scale));
      canvas.width = W; canvas.height = H; gl.viewport(0, 0, W, H);
    };
    resize(opts);

    // ---- motion of a shot over its own clock: a slow dolly with parallax, a push in, the mouse on top
    const mouse = [0, 0], mouseS = [0, 0];
    const xf = (s, tau, push) => {
      const u = Math.min(1.25, tau / (HOLD + 2 * TRANS));
      const a = W / H, ia = s.tex ? s.tex.aspect : 16 / 9;
      let sx = 1, sy = 1;
      if (a > ia) sy = ia / a; else sx = a / ia;
      const z = 1.05 + 0.09 * u + push;
      const dirx = s.i % 2 ? -1 : 1;
      const px = dirx * (u * 2 - 1) * 0.008 + mouseS[0] * 0.006, py = (u * 2 - 1) * -0.004 + mouseS[1] * 0.004;
      const kx = sx / z, ky = sy / z;
      const xfv = [kx, ky, 0.5 - 0.5 * kx + px * kx, 0.5 - 0.5 * ky + py * ky];
      // parallax in image uv: screen widths x the visible fraction of the image
      const par = [(dirx * (u * 2 - 1) * PAR + mouseS[0] * PAR * 0.9) * kx, ((u * 2 - 1) * PAR * 0.25 + mouseS[1] * PAR * 0.5) * ky];
      return { xf: xfv, par };
    };
    const sunScreen = (s, m) => {
      if (!s.sun) return null;
      // the sky moves by -par * FOCUS: where the sun shows on screen
      const ix = s.sun[0] + m.par[0] * FOCUS, iy = s.sun[1] + m.par[1] * FOCUS;
      return [(ix - m.xf[2]) / m.xf[0], (iy - m.xf[3]) / m.xf[1]];
    };
    const bind = (slot, s, m) => {
      gl.activeTexture(gl.TEXTURE0 + slot * 2); gl.bindTexture(gl.TEXTURE_2D, s.tex.c);
      gl.activeTexture(gl.TEXTURE1 + slot * 2); gl.bindTexture(gl.TEXTURE_2D, s.tex.d);
      gl.uniform4fv(U['uXf' + slot], m.xf); gl.uniform2fv(U['uPar' + slot], m.par);
      gl.uniform3f(U['uSun' + slot], s.sun ? s.sun[0] : 0.5, s.sun ? s.sun[1] : -1, s.sun ? 1 : 0);
      gl.uniform1f(U['uHz' + slot], s.hz); gl.uniform1f(U['uSeed' + slot], s.seed);
    };

    // ---- timeline
    let cur = 0, next = -1, t0 = 0, start0 = 0, start1 = 0, transAt = 0, exitAt = -1, raf = 0, stopped = false, shown = false;
    const now = () => performance.now() / 1000;
    const prefetch = () => { for (const s of shots) fetchBlobs(s); };
    const raf_ = self.requestAnimationFrame ? (f) => self.requestAnimationFrame(f) : (f) => setTimeout(() => f(performance.now()), 16);
    const caf_ = self.cancelAnimationFrame ? (id) => self.cancelAnimationFrame(id) : clearTimeout;
    let slowFrames = 0, lastT = 0, statN = 0, statT = 0;
    // at most opts.maxFps frames a second (60) on 90/120/144 Hz screens: the same gate as src/core/frameCap.js,
    // copied here because this runs as a plain script
    const capFrame = ((fps) => {
      if (!(fps > 0)) return () => true;
      const step = 1000 / fps, slack = Math.min(3, step * 0.2);
      let last = -1, budget = 0;
      return (ms) => {
        const d = ms - last;
        if (last < 0 || d < 0 || d > 1000) { last = ms; budget = 0; return true; }
        last = ms; budget += d;
        if (budget < step - slack) return false;
        budget = Math.min(budget - step, step * 0.5);
        return true;
      };
    })(opts.maxFps === undefined ? 60 : opts.maxFps);

    const frame = () => {
      if (stopped) return;
      raf = raf_(frame);
      if (!capFrame(performance.now())) return;
      const t = now() - t0;
      // adaptive: if the GPU struggles (a weak laptop, a phone), draw fewer pixels
      if (lastT && t - lastT > 0.034 && t > 2) { if (++slowFrames > 40 && Q.px > 0.35e6) { Q.px *= 0.7; resize(opts); slowFrames = 0; } }
      else slowFrames = Math.max(0, slowFrames - 1);
      lastT = t;
      if (opts.stats && ++statN >= 90) { post({ type: 'stats', fps: +(statN / (t - statT)).toFixed(1), w: W, h: H }); statN = 0; statT = t; }
      const a = shots[cur];
      if (next < 0 && t >= transAt) {
        const n = (cur + 1) % shots.length;
        if (n !== cur && shots[n].tex) { next = n; start1 = t; post({ type: 'shot', i: n }); }
        else transAt = t + 0.5;                           // not decoded yet: hold a little longer
      }
      let mix = 0;
      if (next >= 0) {
        mix = Math.min(1, (t - start1) / TRANS);
        mix = mix * mix * (3 - 2 * mix);
      }
      mouseS[0] += (mouse[0] - mouseS[0]) * 0.04; mouseS[1] += (mouse[1] - mouseS[1]) * 0.04;
      const ex = exitAt >= 0 ? Math.min(1, (t - exitAt) / 1.1) : 0;
      const push = ex * ex * 0.35;
      const m0 = xf(a, t - start0, push);
      bind(0, a, m0);
      let sunS = sunScreen(a, m0), vis = sunS ? 1 : 0;
      if (next >= 0) {
        const b = shots[next], m1 = xf(b, t - start1, push);
        bind(1, b, m1);
        const s1 = sunScreen(b, m1);
        if (sunS && s1) sunS = [sunS[0] + (s1[0] - sunS[0]) * mix, sunS[1] + (s1[1] - sunS[1]) * mix];
        else if (s1) sunS = s1;
        vis = (a.sun ? 1 - mix : 0) + (b.sun ? mix : 0);
      }
      gl.uniform3f(U.uSunS, sunS ? sunS[0] : 0, sunS ? sunS[1] : 0, vis);
      gl.uniform1f(U.uMix, mix); gl.uniform1f(U.uT, t); gl.uniform1f(U.uExit, ex); gl.uniform1f(U.uAsp, W / H);
      gl.uniform2f(U.uMouse, mouseS[0], mouseS[1]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (!shown) {
        shown = true; post({ type: 'ready' }); prefetch();
        if (opts.stats) {                                  // GPU time of one frame: 20 draws, then wait for them
          const px = new Uint8Array(4), b0 = performance.now();
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          const b1 = performance.now();
          for (let k = 0; k < 20; k++) gl.drawArrays(gl.TRIANGLES, 0, 3);
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          post({ type: 'bench', ms: +((performance.now() - b1) / 20).toFixed(2), sync: +(b1 - b0).toFixed(2) });
        }
      }
      if (next >= 0 && mix >= 1) {
        const old = cur; cur = next; next = -1; start0 = start1; transAt = t + HOLD;
        drop(shots[old]);
        upload(shots[(cur + 1) % shots.length]).catch(() => {});
      }
    };

    upload(shots[0]).then(() => {
      t0 = now(); start0 = 0; transAt = HOLD;
      upload(shots[1 % shots.length]).catch(() => {});
      raf = raf_(frame);
    }).catch((e) => post({ type: 'fail', why: String(e && e.message || e) }));

    return {
      resize: (m) => { Object.assign(opts, m); resize(opts); },
      mouse: (m) => { mouse[0] = m.x; mouse[1] = m.y; },
      exit: () => { exitAt = now() - t0; },
      stop: () => {
        stopped = true; caf_(raf);
        for (const s of shots) drop(s);
        const lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
      },
    };
  }

  const inWorker = typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope;
  if (inWorker) {
    let inst = null;
    self.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'init') inst = create(m.canvas, m, (msg) => self.postMessage(msg));
      else if (inst && inst[m.type]) inst[m.type](m);
      if (m.type === 'stop') self.close();
    };
  } else {
    self.LoadingGL = create;
  }
})();

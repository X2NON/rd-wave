'use strict';
/* The light behind RD Wave: translucent ribbons of "silk" drawn with WebGL.
   Each ribbon is a mesh bent by layered sine fields. It is lit like glossy fabric: almost
   invisible where it faces you, bright where it turns edge-on (a fresnel term), with a
   specular sheen and thin bright lines along its folds. Sparkles drift along the surface.
   Everything is added as light (alpha 0, premultiplied) over the page's themed sky,
   so posters and colours show through. Returns null when WebGL isn't available. */

/* The music, for the waves. The PC hears RD Wave's own sound (AppAudioMeter.cs); a phone hears everything it
   plays (Android's Visualizer), or only the theme when it may not. Each sends four bands in dB, about 20–30 times
   a second; here they become 0–1 levels that follow the song's own loudness, beats (a sudden rise in the bass),
   and ripples that run along the silk, one per beat. */
window.WaveViz = (function () {
  const raw = [0, 0, 0, 0], sm = [0, 0, 0, 0], peak = [-40, -40, -40, -40];
  // tuned on a test song with known beats (a steady part, a heavy bass line, a quiet four-on-the-floor part):
  // the PC caught 56 of 68 kicks with 6 wrong flashes (the earlier way: 28, and none under the heavy bass line)
  let ONSET_K = 0.8, ONSET_MIN = 5, W_LOW = 0.7, W_MID = 0.35, MEDIAN = false, GAP = 190;
  let at = 0, lastBeat = 0, kick = 0, prevB = null, prevL = null;
  const hist = [];   // the onset strength over the last second and a half: {t, f}
  const rips = [];   // {t0, a}
  function feed(db) {
    if (!db || db.length < 4) return;
    const now = performance.now();
    const dt = at ? Math.min(0.2, (now - at) / 1000) : 0.033;
    at = now;
    for (let i = 0; i < 4; i++) {
      const d = +db[i];
      if (!(d > -78)) { raw[i] = 0; continue; }   // silence
      // the loudest lately sets the top; it sinks slowly, so quiet songs still move the waves
      peak[i] = Math.max(d, peak[i] - dt * 4, -45);
      raw[i] = Math.max(0, Math.min(1, (d - (peak[i] - 32)) / 32));
    }
    // Beats: how sharply the sound rose just now (an onset), against what's usual in this song lately.
    // The PC sends the rise of the low end (kick drums) and the middle (snares, claps); a phone only the bands.
    let f;
    if (db.length >= 6) f = W_LOW * +db[4] + W_MID * +db[5];
    else f = prevB == null ? 0 : Math.max(0, db[0] - prevB) * 0.7 + Math.max(0, db[1] - prevL) * 0.3;
    prevB = +db[0]; prevL = +db[1];
    if (!(db[0] > -78) || !isFinite(f)) f = 0;
    hist.push({ t: now, f });
    while (hist.length && now - hist[0].t > 1500) hist.shift();
    let thr;
    if (MEDIAN) {   // the usual level lately (the beats themselves don't raise it)
      const v = hist.map(x => x.f).sort((a, b) => a - b);
      thr = v[v.length >> 1] * ONSET_K + ONSET_MIN;
    } else {
      let mean = 0, sd = 0;
      for (const x of hist) mean += x.f;
      mean /= hist.length;
      for (const x of hist) sd += (x.f - mean) * (x.f - mean);
      sd = Math.sqrt(sd / hist.length);
      thr = mean + ONSET_K * sd + ONSET_MIN;
    }
    if (hist.length > 8 && f > thr && now - lastBeat > GAP) {
      lastBeat = now;
      const strong = Math.min(1, (f - thr) / (thr + 0.5));
      kick = Math.min(1, 0.6 + strong * 0.5);
      rips.push({ t0: now, a: 0.6 + strong * 0.4 });
      if (rips.length > 3) rips.shift();
    }
  }
  const out = { bass: 0, low: 0, mid: 0, high: 0, level: 0, kick: 0, ripX: [9, 9, 9], ripA: [0, 0, 0] };
  /** Each frame: smoothed levels (quick up, slower down), or null while nothing has been heard for a while. */
  function frame(ms, dt) {
    const fresh = at && performance.now() - at < 400;
    let any = false;
    for (let i = 0; i < 4; i++) {
      const target = fresh ? raw[i] : 0;
      const k = target > sm[i] ? 1 - Math.exp(-dt * 70) : 1 - Math.exp(-dt * 6);   // up at once (on the beat), down gently
      sm[i] += (target - sm[i]) * k;
      if (sm[i] > 0.003) any = true;
    }
    kick *= Math.exp(-dt * 5.5);
    const now = performance.now();
    while (rips.length && now - rips[0].t0 > 2600) rips.shift();
    if (!any && kick < 0.01 && !rips.length) return null;
    out.bass = sm[0]; out.low = sm[1]; out.mid = sm[2]; out.high = sm[3];
    out.level = (sm[0] * 1.2 + sm[1] + sm[2] * 0.8 + sm[3] * 0.5) / 3.5;
    out.kick = kick;
    for (let i = 0; i < 3; i++) {
      const r = rips[rips.length - 1 - i];
      if (!r) { out.ripX[i] = 9; out.ripA[i] = 0; continue; }
      const s = (now - r.t0) / 1000;
      out.ripX[i] = -2.3 + s * 2.1;                    // left to right across the screen
      out.ripA[i] = r.a * Math.exp(-s * 0.9) * Math.min(1, s * 30);
    }
    return out;
  }
  return { feed, frame, tune(k, m, wl, wm, med, gap) { ONSET_K = k; ONSET_MIN = m; if (wl != null) { W_LOW = wl; W_MID = wm; MEDIAN = !!med; } if (gap) GAP = gap; }, get live() { return !!at && performance.now() - at < 400 && (raw[0] + raw[1] + raw[2] + raw[3]) > 0; } };
})();

window.WaveGL = (function () {
  const WAVE_FN = `
    uniform float uTime;
    uniform float uAmp;
    uniform float uPhase;
    uniform float uWidth;
    uniform vec3 uRipX;   // music: up to three ripples running along the silk (one per beat), where they are
    uniform vec3 uRipA;   // and how strong
    uniform float uShimmer;   // the high middle: fine fast folds
    float ripple(float x, float at, float a) {
      float d = x - at;
      return a * exp(-d * d * 4.5) * cos(d * 7.0);
    }
    float waveY(vec2 p) {
      float t = uTime;
      float y = sin(p.x * 1.55 + t * 0.21 + uPhase) * 0.30
              + sin(p.x * 2.90 - t * 0.33 + p.y * 2.6 + uPhase * 1.7) * 0.12
              + sin(p.x * 0.75 + t * 0.13 + p.y * 5.0 + uPhase * 0.6) * 0.10
              + cos(p.y * 7.0 + p.x * 1.7 - t * 0.27) * 0.05
              + sin(p.x * 9.0 - t * 2.3 + p.y * 3.0 + uPhase) * 0.035 * uShimmer;
      float r = ripple(p.x, uRipX.x, uRipA.x) + ripple(p.x, uRipX.y, uRipA.y) + ripple(p.x, uRipX.z, uRipA.z);
      return y * uAmp + r * 0.32 * (0.6 + 0.4 * cos(p.y * 3.0 + uPhase));
    }
    vec3 surface(vec2 g) {
      vec2 p = vec2(mix(-1.9, 1.9, g.x), (g.y - 0.5) * uWidth);
      // the ribbon twists: its width tilts along x
      float twist = sin(p.x * 0.9 + uTime * 0.12 + uPhase) * 1.1;
      vec2 q = vec2(p.x, p.y * cos(twist));
      float lift = p.y * sin(twist);
      return vec3(p.x, waveY(q) + lift, q.y);
    }`;

  const PROJECT = `
    uniform float uYOff;
    uniform float uYScale;
    uniform float uXScale;
    vec4 project(vec3 s) {
      // a gentle fixed view from slightly above: depth shifts things up the screen
      return vec4(s.x * uXScale, (s.y * uYScale) + uYOff - s.z * 0.30 * uYScale, 0.0, 1.0);
    }`;

  const VS_SHEET = `
    attribute vec2 aGrid;
    ${WAVE_FN}
    ${PROJECT}
    varying vec3 vN;
    varying vec2 vG;
    void main() {
      float e = 0.004;
      vec3 a = surface(aGrid);
      vec3 b = surface(aGrid + vec2(e, 0.0));
      vec3 c = surface(aGrid + vec2(0.0, e));
      vN = normalize(cross(c - a, b - a));
      vG = aGrid;
      gl_Position = project(a);
    }`;

  const FS_SHEET = `
    precision mediump float;
    varying vec3 vN;
    varying vec2 vG;
    uniform vec3 uTint;
    uniform float uAlpha;
    uniform float uGlow;   // music: brighter on the beat
    void main() {
      vec3 n = normalize(vN);
      vec3 v = normalize(vec3(0.0, 0.42, 1.0));
      float ndv = abs(dot(n, v));
      float fres = pow(1.0 - ndv, 2.4);
      vec3 h = normalize(normalize(vec3(-0.35, 0.9, 0.45)) + v);
      float spec = pow(abs(dot(n, h)), 80.0);
      float across = smoothstep(0.0, 0.22, vG.y) * smoothstep(1.0, 0.78, vG.y);
      float along = smoothstep(0.0, 0.16, vG.x) * smoothstep(1.0, 0.84, vG.x);
      float light = (0.045 + fres * 0.85 * (1.0 + uGlow * 0.9) + spec * 0.5 * (1.0 + uGlow * 2.0)) * across * along * uAlpha;
      gl_FragColor = vec4(uTint * light, 0.0);
    }`;

  const FS_LINE = `
    precision mediump float;
    varying vec3 vN;
    varying vec2 vG;
    uniform vec3 uTint;
    uniform float uAlpha;
    uniform float uGlow;
    void main() {
      float along = smoothstep(0.0, 0.2, vG.x) * smoothstep(1.0, 0.8, vG.x);
      gl_FragColor = vec4(uTint * along * uAlpha * (1.0 + uGlow * 2.2), 0.0);
    }`;

  const VS_SPARK = `
    attribute vec3 aSeed;
    ${WAVE_FN}
    ${PROJECT}
    uniform float uDpr;
    uniform float uHigh;   // music: the treble makes the sparkles flare and lift off the silk
    varying float vA;
    void main() {
      float gx = fract(aSeed.x + uTime * 0.004 * (0.4 + aSeed.z));
      vec2 g = vec2(gx, 0.15 + aSeed.y * 0.7);
      vec3 s = surface(g);
      s.y += (aSeed.z - 0.5) * 0.10 * (1.0 + uHigh * 2.5);
      gl_Position = project(s);
      float tw = sin(uTime * (0.6 + aSeed.z * 1.6) * (1.0 + uHigh * 2.0) + aSeed.x * 60.0);
      vA = (0.15 + 0.85 * tw * tw) * smoothstep(0.0, 0.1, gx) * smoothstep(1.0, 0.9, gx) * (1.0 + uHigh * 1.6);
      gl_PointSize = (1.4 + aSeed.z * 2.6) * (1.0 + uHigh * 1.3 * aSeed.y) * uDpr;
    }`;

  const FS_SPARK = `
    precision mediump float;
    varying float vA;
    uniform vec3 uTint;
    void main() {
      float d = length(gl_PointCoord - vec2(0.5));
      float a = smoothstep(0.5, 0.0, d);
      gl_FragColor = vec4(uTint * a * a * vA * 0.9, 0.0);
    }`;

  function compile(gl, vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name] = gl.getUniformLocation(p, info.name); }
    return { p, u };
  }

  function create(canvas) {
    let gl = null;
    try {
      gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: true, depth: false, powerPreference: 'low-power' }) ||
           canvas.getContext('experimental-webgl');
    } catch (e) { gl = null; }
    if (!gl) return null;

    let sheet, line, spark;
    try {
      sheet = compile(gl, VS_SHEET, FS_SHEET);
      line = compile(gl, VS_SHEET, FS_LINE);
      spark = compile(gl, VS_SPARK, FS_SPARK);
    } catch (e) {
      console.warn('WebGL waves unavailable:', e);
      return null;
    }

    const phone = () => innerWidth < 760;
    // the mesh: NX x NZ grid, as triangles and as lines along its length
    const NX = 180, NZ = 28;
    const grid = new Float32Array(NX * NZ * 2);
    for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) { grid[(j * NX + i) * 2] = i / (NX - 1); grid[(j * NX + i) * 2 + 1] = j / (NZ - 1); }
    const tri = [];
    for (let j = 0; j < NZ - 1; j++) for (let i = 0; i < NX - 1; i++) {
      const a = j * NX + i, b = a + 1, c = a + NX, d = c + 1;
      tri.push(a, b, c, b, d, c);
    }
    const lines = [];
    for (const j of [1, Math.round(NZ * 0.5), NZ - 2]) for (let i = 0; i < NX - 1; i++) lines.push(j * NX + i, j * NX + i + 1);
    const gridBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, gridBuf);
    gl.bufferData(gl.ARRAY_BUFFER, grid, gl.STATIC_DRAW);
    const triBuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, triBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(tri), gl.STATIC_DRAW);
    const lineBuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lineBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(lines), gl.STATIC_DRAW);
    const NS = 160;
    const seeds = new Float32Array(NS * 3);
    for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
    const seedBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, seedBuf);
    gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);

    // two sheets: a broad main ribbon and a thinner one drifting against it
    const SHEETS = [
      { amp: 1.15, phase: 0.0, width: 0.92, alpha: 1.0, y: -0.17, lineAlpha: 0.20, rip: 1.0, glow: 1.0, color: 0.55 },
      { amp: 0.85, phase: 2.4, width: 0.46, alpha: 0.6, y: -0.24, lineAlpha: 0.12, rip: 0.75, glow: 1.3, color: 1.0 },
      { amp: 0.62, phase: 4.1, width: 1.30, alpha: 0.32, y: -0.11, lineAlpha: 0.06, rip: 0.5, glow: 1.6, color: 0.8 }
    ];
    let tint = [1, 1, 1], accent = [1, 1, 1];
    let w = 0, h = 0, dpr = 1, raf = 0, calm = false, last = 0;
    let tt = 40, lastMs = 0;   // the waves' own clock: runs faster while the music is loud
    const V = window.WaveViz;

    function size() {
      dpr = Math.min(phone() ? 1.5 : 2, window.devicePixelRatio || 1);
      w = canvas.width = Math.round(innerWidth * dpr);
      h = canvas.height = Math.round(innerHeight * dpr);
      gl.viewport(0, 0, w, h);
    }

    let m = null;   // this frame's music (WaveViz.frame), or null
    function common(prog, sh, t) {
      const portrait = h > w;
      gl.uniform1f(prog.u.uTime, t);
      gl.uniform1f(prog.u.uAmp, sh.amp * (m ? 1 + m.bass * 0.42 + m.kick * 0.18 : 1));
      if (prog.u.uRipX) {
        gl.uniform3fv(prog.u.uRipX, m ? m.ripX : [9, 9, 9]);
        gl.uniform3fv(prog.u.uRipA, m ? m.ripA.map(a => a * sh.rip) : [0, 0, 0]);
        gl.uniform1f(prog.u.uShimmer, m ? m.mid : 0);
      }
      if (prog.u.uGlow) gl.uniform1f(prog.u.uGlow, m ? (m.kick * 0.8 + m.low * 0.35) * sh.glow : 0);
      if (prog.u.uHigh) gl.uniform1f(prog.u.uHigh, m ? m.high : 0);
      gl.uniform1f(prog.u.uPhase, sh.phase);
      gl.uniform1f(prog.u.uWidth, sh.width);
      gl.uniform1f(prog.u.uYOff, portrait ? sh.y + 0.02 : sh.y);
      gl.uniform1f(prog.u.uYScale, portrait ? 0.36 : 0.5);
      gl.uniform1f(prog.u.uXScale, portrait ? 0.95 : 0.6);
      if (prog.u.uTint) {
        // on a beat the light leans toward the theme's colour (the thinner ribbons more)
        const k = m ? Math.min(1, (m.kick * 0.7 + m.low * 0.25) * sh.color) : 0;
        gl.uniform3fv(prog.u.uTint, k ? tint.map((v, i) => v + (accent[i] - v) * k) : tint);
      }
    }

    function draw(ms) {
      const dt = lastMs ? Math.min(0.1, (ms - lastMs) / 1000) : 0;
      lastMs = ms;
      m = V ? V.frame(ms, dt) : null;
      tt += dt * (m ? 1 + m.level * 1.6 : 1);
      const t = tt;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);

      gl.bindBuffer(gl.ARRAY_BUFFER, gridBuf);
      for (const sh of SHEETS) {
        gl.useProgram(sheet.p);
        const loc = gl.getAttribLocation(sheet.p, 'aGrid');
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
        common(sheet, sh, t);
        gl.uniform1f(sheet.u.uAlpha, sh.alpha);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, triBuf);
        gl.drawElements(gl.TRIANGLES, tri.length, gl.UNSIGNED_SHORT, 0);

        gl.useProgram(line.p);
        const ll = gl.getAttribLocation(line.p, 'aGrid');
        gl.enableVertexAttribArray(ll);
        gl.vertexAttribPointer(ll, 2, gl.FLOAT, false, 0, 0);
        common(line, sh, t);
        gl.uniform1f(line.u.uAlpha, sh.lineAlpha);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lineBuf);
        gl.drawElements(gl.LINES, lines.length, gl.UNSIGNED_SHORT, 0);
      }

      gl.useProgram(spark.p);
      gl.bindBuffer(gl.ARRAY_BUFFER, seedBuf);
      const sl = gl.getAttribLocation(spark.p, 'aSeed');
      gl.enableVertexAttribArray(sl);
      gl.vertexAttribPointer(sl, 3, gl.FLOAT, false, 0, 0);
      common(spark, SHEETS[0], t);
      gl.uniform1f(spark.u.uDpr, dpr);
      gl.drawArrays(gl.POINTS, 0, Math.round((phone() ? 50 : 90) + (m ? m.high * (phone() ? 40 : 70) : 0)));
    }

    let idle = false;   // behind another window or under a video: hold still (a game in front wants the graphics card)
    function loop(ms) {
      raf = 0;
      if (document.hidden || idle) return;
      if (ms - last > (phone() ? 32 : 15)) { draw(ms); last = ms; }
      if (!calm) raf = requestAnimationFrame(loop);
    }
    function kick() { if (!raf && !calm) raf = requestAnimationFrame(loop); }

    addEventListener('resize', () => { size(); draw(last || performance.now()); });
    document.addEventListener('visibilitychange', kick);
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); cancelAnimationFrame(raf); raf = 0; });
    size();
    return {
      kind: 'webgl',
      start() { draw(performance.now()); kick(); },
      setCalm(v) { calm = v; if (v) draw(performance.now()); else kick(); },
      setIdle(v) { idle = !!v; if (!idle) kick(); },
      get idle() { return idle || calm || document.hidden; },
      setTint(hex) {
        const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
        if (!m) { tint = [1, 1, 1]; return; }
        // mostly white light, warmed a little toward the theme's accent
        const c = [1, 2, 3].map(i => parseInt(m[i], 16) / 255);
        tint = c.map(v => 0.72 + 0.28 * v);
        // the beat's colour: the accent itself, lifted so dark accents still glow
        const top = Math.max(...c, 0.01);
        accent = c.map(v => 0.25 + 0.95 * v / top);
      }
    };
  }

  return { create };
})();

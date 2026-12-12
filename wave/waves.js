'use strict';
/* The light behind RD Wave: translucent ribbons of "silk" drawn with WebGL.
   Each ribbon is a mesh bent by layered sine fields. It is lit like glossy fabric: almost
   invisible where it faces you, bright where it turns edge-on (a fresnel term), with a
   specular sheen and thin bright lines along its folds. Sparkles drift along the surface.
   Everything is added as light (alpha 0, premultiplied) over the page's themed sky,
   so posters and colours show through. Returns null when WebGL isn't available. */

window.WaveGL = (function () {
  const WAVE_FN = `
    uniform float uTime;
    uniform float uAmp;
    uniform float uPhase;
    uniform float uWidth;
    float waveY(vec2 p) {
      float t = uTime;
      float y = sin(p.x * 1.55 + t * 0.21 + uPhase) * 0.30
              + sin(p.x * 2.90 - t * 0.33 + p.y * 2.6 + uPhase * 1.7) * 0.12
              + sin(p.x * 0.75 + t * 0.13 + p.y * 5.0 + uPhase * 0.6) * 0.10
              + cos(p.y * 7.0 + p.x * 1.7 - t * 0.27) * 0.05;
      return y * uAmp;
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
    void main() {
      vec3 n = normalize(vN);
      vec3 v = normalize(vec3(0.0, 0.42, 1.0));
      float ndv = abs(dot(n, v));
      float fres = pow(1.0 - ndv, 2.4);
      vec3 h = normalize(normalize(vec3(-0.35, 0.9, 0.45)) + v);
      float spec = pow(abs(dot(n, h)), 80.0);
      float across = smoothstep(0.0, 0.22, vG.y) * smoothstep(1.0, 0.78, vG.y);
      float along = smoothstep(0.0, 0.16, vG.x) * smoothstep(1.0, 0.84, vG.x);
      float light = (0.045 + fres * 0.85 + spec * 0.5) * across * along * uAlpha;
      gl_FragColor = vec4(uTint * light, 0.0);
    }`;

  const FS_LINE = `
    precision mediump float;
    varying vec3 vN;
    varying vec2 vG;
    uniform vec3 uTint;
    uniform float uAlpha;
    void main() {
      float along = smoothstep(0.0, 0.2, vG.x) * smoothstep(1.0, 0.8, vG.x);
      gl_FragColor = vec4(uTint * along * uAlpha, 0.0);
    }`;

  const VS_SPARK = `
    attribute vec3 aSeed;
    ${WAVE_FN}
    ${PROJECT}
    uniform float uDpr;
    varying float vA;
    void main() {
      float gx = fract(aSeed.x + uTime * 0.004 * (0.4 + aSeed.z));
      vec2 g = vec2(gx, 0.15 + aSeed.y * 0.7);
      vec3 s = surface(g);
      s.y += (aSeed.z - 0.5) * 0.10;
      gl_Position = project(s);
      float tw = sin(uTime * (0.6 + aSeed.z * 1.6) + aSeed.x * 60.0);
      vA = (0.15 + 0.85 * tw * tw) * smoothstep(0.0, 0.1, gx) * smoothstep(1.0, 0.9, gx);
      gl_PointSize = (1.4 + aSeed.z * 2.6) * uDpr;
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
    const NS = 90;
    const seeds = new Float32Array(NS * 3);
    for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
    const seedBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, seedBuf);
    gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);

    // two sheets: a broad main ribbon and a thinner one drifting against it
    const SHEETS = [
      { amp: 1.15, phase: 0.0, width: 0.92, alpha: 1.0, y: -0.17, lineAlpha: 0.20 },
      { amp: 0.85, phase: 2.4, width: 0.46, alpha: 0.6, y: -0.24, lineAlpha: 0.12 },
      { amp: 0.62, phase: 4.1, width: 1.30, alpha: 0.32, y: -0.11, lineAlpha: 0.06 }
    ];
    let tint = [1, 1, 1];
    let w = 0, h = 0, dpr = 1, raf = 0, calm = false, last = 0;
    const t0 = performance.now() - 40000;

    function size() {
      dpr = Math.min(phone() ? 1.5 : 2, window.devicePixelRatio || 1);
      w = canvas.width = Math.round(innerWidth * dpr);
      h = canvas.height = Math.round(innerHeight * dpr);
      gl.viewport(0, 0, w, h);
    }

    function common(prog, sh, t) {
      const portrait = h > w;
      gl.uniform1f(prog.u.uTime, t);
      gl.uniform1f(prog.u.uAmp, sh.amp);
      gl.uniform1f(prog.u.uPhase, sh.phase);
      gl.uniform1f(prog.u.uWidth, sh.width);
      gl.uniform1f(prog.u.uYOff, portrait ? sh.y + 0.02 : sh.y);
      gl.uniform1f(prog.u.uYScale, portrait ? 0.36 : 0.5);
      gl.uniform1f(prog.u.uXScale, portrait ? 0.95 : 0.6);
      if (prog.u.uTint) gl.uniform3fv(prog.u.uTint, tint);
    }

    function draw(ms) {
      const t = (ms - t0) / 1000;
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
      gl.drawArrays(gl.POINTS, 0, phone() ? 50 : NS);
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
      setTint(hex) {
        const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
        if (!m) { tint = [1, 1, 1]; return; }
        // mostly white light, warmed a little toward the theme's accent
        const c = [1, 2, 3].map(i => parseInt(m[i], 16) / 255);
        tint = c.map(v => 0.72 + 0.28 * v);
      }
    };
  }

  return { create };
})();

'use strict';
/* Sound for RD Wave: the system effects and the menu theme through Web Audio (decoded once, so they
   play instantly and the theme loops without a gap), and the start-up intro.
   Each part can be turned off in Settings (read lazily: Settings lives in app.js). */

const conf = () => (typeof Settings !== 'undefined' ? Settings : {});

const Sound = (() => {
  const NAMES = ['cursor', 'decide', 'category', 'option', 'cancel', 'oskenter', 'oskcancel', 'ok', 'ng', 'trophy', 'coldboot'];
  const buf = {};
  const last = {};
  let ctx = null, master = null, loading = null, broken = false;
  let cinema = false;   // a video is playing: the menu page (squeezed beside it as the room sidebar) stays silent
  let focused = true;   // while another window is in front, the app makes no sound at all

  function ensure() {
    if (ctx) {
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return ctx;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC || broken) return null;
    // A PC with no working audio output (no speakers, the audio service off, a broken driver) refuses to start
    // Web Audio. Then the app is simply silent: nothing here may throw, or the click that asked for a sound dies.
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.75;
      master.connect(ctx.destination);
    } catch (e) {
      ctx = null; master = null; broken = true;
      console.warn('No sound on this PC:', e && e.message);
      return null;
    }
    loading = Promise.all(NAMES.map(n => fetch('sound/' + n + '.flac')
      .then(r => r.arrayBuffer())
      .then(a => new Promise((ok, bad) => ctx.decodeAudioData(a, ok, bad)))
      .then(b => { buf[n] = b; })
      .catch(() => { /* a missing sound just stays quiet */ })));
    return ctx;
  }

  /** Plays an effect; returns a handle with stop(fadeSeconds). */
  function play(name, volume) {
    try { return playNow(name, volume); } catch (e) { return null; }   // a sound must never break what asked for it
  }
  function playNow(name, volume) {
    if (!focused || cinema) return null;
    if (conf().sounds === false && name !== 'coldboot') return null;
    const c = ensure();
    if (!c || !buf[name]) return null;
    const now = performance.now();
    if (last[name] && now - last[name] < 40) return null;   // held keys shouldn't machine-gun
    last[name] = now;
    const src = c.createBufferSource();
    src.buffer = buf[name];
    const g = c.createGain();
    g.gain.value = volume == null ? 1 : volume;
    src.connect(g);
    g.connect(master);
    src.start();
    return {
      stop(fade) {
        try {
          g.gain.setTargetAtTime(0, c.currentTime, (fade || 0.3) / 3);
          src.stop(c.currentTime + (fade || 0.3) + 0.05);
        } catch (e) { /* already ended */ }
      }
    };
  }

  // Where autoplay is blocked, the first touch or key starts audio.
  ['pointerdown', 'keydown', 'touchstart'].forEach(ev => addEventListener(ev, () => { try { ensure(); Music.unlock(); } catch (e) { /* silent PC */ } }, { passive: true, capture: true }));

  /** The window came to the front (true) or another one did (false): effects still ringing are cut short
      and the menu theme fades out, and both come back with the window. */
  function setFocused(v) {
    v = !!v;
    if (v === focused) return;
    focused = v;
    try {
      if (ctx && master) {
        const g = master.gain, t = ctx.currentTime;
        g.cancelScheduledValues(t);
        g.setValueAtTime(g.value, t);
        g.linearRampToValueAtTime(v ? 0.75 : 0, t + (v ? 0.05 : 0.12));
      }
      Music.setFocused(v);
    } catch (e) { /* silent PC */ }
  }

  /** A video opened (true) or closed (false) in this window. */
  function setCinema(v) {
    cinema = !!v;
    try { Music.setCinema(cinema); } catch (e) { /* silent PC */ }
  }

  return { ensure, play, setFocused, setCinema, get focused() { return focused; }, ready: () => { try { ensure(); } catch (e) { /* silent */ } return loading || Promise.resolve(); } };
})();

const Music = (() => {
  /* The menu theme: a short intro played once, then the main track looping for as long as the menu is up.
     Both are decoded once and played through Web Audio, so the intro runs into the loop on the exact
     sample and the loop has no gap. A video or the background pauses it; afterwards it carries on from
     where it was (never from the top), even if the page reloaded in between. */
  let wanted = false, held = false, away = false, behind = false, cinema = false, other = false;
  let ctx = null, gain = null, intro = null, loop = null, loading = null, tap = null;
  let sources = [], playing = false, startedAt = 0, offset = 0, fadeTok = 0, pendingLoop = null;
  const on = () => conf().music !== false;
  const level = () => (conf().musicVolume != null ? conf().musicVolume : 0.45);

  // position on the theme's timeline: [0, intro) is the intro, after that the loop goes round
  const KEY = 'wave.musicAt';
  const store = (k, v) => { try { if (typeof Store !== 'undefined') { if (v == null) Store.del(k); else Store.set(k, v); } else if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* fine */ } };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (saved && saved.held && Date.now() - saved.at < 4 * 3600e3) offset = saved.pos || 0;   // left for a video, then the page reloaded
  } catch (e) { /* from the top */ }
  function remember(forVideo) { store(KEY, { pos: position(), at: Date.now(), held: !!forVideo }); }

  function load() {
    if (loading) return loading;
    ctx = Sound.ensure();
    if (!ctx) return (loading = Promise.reject(new Error('no audio')));
    try {
      gain = ctx.createGain();
      gain.gain.value = 0;
      gain.connect(ctx.destination);
    } catch (e) { ctx = null; gain = null; return (loading = Promise.reject(e)); }
    try { tap = ctx.createAnalyser(); tap.fftSize = 1024; tap.smoothingTimeConstant = 0.5; gain.connect(tap); } catch (e) { tap = null; }   // for the waves
    const get = name => fetch('sound/' + name).then(r => r.arrayBuffer()).then(a => new Promise((ok, bad) => ctx.decodeAudioData(a, ok, bad)));
    const i = get('menu-intro.flac').then(b => { intro = b; }).catch(() => { intro = null; });
    get('menu.flac').then(b => { loop = b; if (pendingLoop) { const p = pendingLoop; pendingLoop = null; startLoop(p.when); } }).catch(() => { /* quiet */ });
    loading = i;   // the intro is enough to begin; the loop is decoded while it plays
    return loading;
  }

  function introLen() { return intro ? intro.duration : 0; }
  function position() { return playing && ctx ? offset + Math.max(0, ctx.currentTime - startedAt) : offset; }

  function stopSources() {
    sources.forEach(s => { try { s.stop(); } catch (e) { /* not started */ } s.disconnect(); });
    sources = [];
    pendingLoop = null;
  }
  /** The loop, its timeline beginning at audio time `when` (it may be already under way). */
  function startLoop(when) {
    if (!loop) { pendingLoop = { when }; return; }
    const s = ctx.createBufferSource();
    s.buffer = loop;
    s.loop = true;
    s.connect(gain);
    const late = Math.max(0, ctx.currentTime + 0.01 - when);
    s.start(Math.max(when, ctx.currentTime + 0.01), late % loop.duration);
    sources.push(s);
  }
  /** Plays the timeline from position p. */
  function playFrom(p) {
    stopSources();
    const t0 = ctx.currentTime + 0.03;
    const I = introLen();
    if (intro && p < I) {
      const a = ctx.createBufferSource();
      a.buffer = intro;
      a.connect(gain);
      a.start(t0, p);
      sources.push(a);
      startLoop(t0 + (I - p));                 // the loop starts on the sample the intro ends
    } else startLoop(t0 - (p - I));
    startedAt = t0;
    offset = p;
    playing = true;
  }
  function ramp(to, ms) {
    const g = gain.gain, t = ctx.currentTime;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(to, t + Math.max(0.02, ms / 1000));
  }

  async function up(ms) {
    if (!wanted || !on() || held || away || behind || cinema || other || document.hidden) return;
    const tok = ++fadeTok;
    try { await load(); } catch (e) { return; }
    if (tok !== fadeTok || !wanted || !on() || held || away || behind || cinema || other || document.hidden) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    if (!playing) playFrom(offset);
    ramp(level(), ms == null ? 1500 : ms);
  }
  function down(ms, forVideo) {
    const tok = ++fadeTok;
    if (!playing || !ctx) { if (forVideo) remember(true); return; }
    ms = ms == null ? 600 : ms;
    ramp(0, ms);
    setTimeout(() => {
      if (tok !== fadeTok || !playing) return;
      offset = position();
      playing = false;
      stopSources();
      remember(forVideo);
    }, ms + 30);
  }

  // (a stop while a video holds the theme keeps the video's place, so it still carries on afterwards)
  document.addEventListener('visibilitychange', () => { if (document.hidden) down(300, held); else up(900); });
  addEventListener('focus', () => { if (held && !cinema) { held = false; up(1200); } });   // not while the sidebar beside a video has the focus
  addEventListener('pagehide', () => { if (playing) remember(held); });

  return {
    start() { wanted = true; up(); },
    /** A video is starting: fade out until the menu is back in front. */
    holdForVideo() { held = true; down(500, true); },
    /** While a video plays the theme stays down, whatever has the focus; closing it lets release() bring it back. */
    setCinema(v) { cinema = v; if (v) { held = true; down(500, true); } },
    /** Back from a video: carry on where the music was (it is never restarted). */
    release() { if (held) { held = false; up(1200); } },
    /** Other music plays in the app (a room's music): the theme stays down until it stops. */
    setOther(v) { other = !!v; if (v) down(500, true); else up(1200); },
    get position() { return position(); },
    get introLength() { return introLen(); },
    pauseApp() { away = true; down(250, true); },
    resumeApp() { away = false; held = false; up(900); },
    setEnabled(v) { if (v) up(700); else down(350); },
    /** Another window came in front (false) or this one is back (true); called by Sound.setFocused. */
    setFocused(v) { behind = !v; if (v) up(700); else down(250, held); },
    get playing() { return playing; },
    /** The theme's sound in four bands (dB), for the waves; null while it isn't playing. */
    bands() {
      if (!playing || !tap || !ctx) return null;
      const d = this.fd || (this.fd = new Float32Array(tap.frequencyBinCount));
      tap.getFloatFrequencyData(d);
      const bin = ctx.sampleRate / tap.fftSize, edges = [30, 160, 600, 3000, 12000], r = [];
      for (let b = 0; b < 4; b++) {
        const lo = Math.max(1, Math.floor(edges[b] / bin)), hi = Math.min(d.length - 1, Math.floor(edges[b + 1] / bin));
        let sum = 0;
        for (let k = lo; k <= hi; k++) sum += Math.pow(10, d[k] / 10);
        r.push(10 * Math.log10(sum / (hi - lo + 1) + 1e-12));
      }
      return r;
    },
    setVolume() { if (playing) ramp(level(), 150); },
    unlock() { if (ctx && ctx.state === 'suspended') ctx.resume().then(() => up(800)).catch(() => {}); }
  };
})();

// The Android app tells the page when it goes to the background and comes back.
window.onAppPause = () => Music.pauseApp();
window.onAppResume = () => Music.resumeApp();

/** The start-up sequence: a line of light opens, the sky and ribbons rise out of black,
    the name glows in with the boot chime, then the menu fades up. Any key or tap skips it. */
const Intro = {
  run(done) {
    if (conf().intro === false) { done(); return; }
    let finished = false, chime = null;
    const phone = innerWidth < 760;
    const el = document.createElement('div');
    el.id = 'intro';
    el.innerHTML = '<div class="flare"></div><div class="halo"></div><div class="word">RD<span>WAVE</span></div>' +
      '<div class="skip">' + (phone ? 'Tap to skip' : 'Press any key to skip') + '</div>';
    document.body.append(el);
    document.body.classList.add('booting');
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      removeEventListener('keydown', skip, true);
      removeEventListener('pointerdown', skip, true);
      el.classList.add('out');
      document.body.classList.remove('booting');
      setTimeout(() => el.remove(), 900);
      done();
    };
    const skip = e => {
      if (finished) return;
      if (e && e.type === 'keydown') e.preventDefault();
      if (chime) chime.stop(0.6);
      finish();
    };
    const timer = setTimeout(finish, 9000);
    addEventListener('keydown', skip, true);
    addEventListener('pointerdown', skip, true);
    try { Sound.ready().then(() => { if (!finished) chime = Sound.play('coldboot', 1); }).catch(() => {}); } catch (e) { /* silent PC */ }
  }
};

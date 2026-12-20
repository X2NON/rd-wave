'use strict';
/* The soundboard: short sound effects anyone in a room can play for everyone (Side shows the buttons, the room
   carries a { k: 'sfx', what } message, and every main page plays it here through Web Audio, over the film).
   The files are in wave/sfx and ship with the app (no internet needed). Sources and licences: wave/sfx/CREDITS.txt. */

const SFX = [
  // key, label, file, longest it plays (seconds)
  ['airhorn', 'Air horn', 'airhorn.mp3', 3],
  ['rimshot', 'Ba-dum-tss', 'rimshot.mp3', 3.2],
  ['trombone', 'Sad trombone', 'trombone.ogg', 4.5],
  ['dundun', 'Dun dun duuun', 'dundun.ogg', 4.5],
  ['laugh', 'Laughter', 'laugh.wav', 3],
  ['applause', 'Applause', 'applause.mp3', 3.5],
  ['hurray', 'Hurray', 'hurray.ogg', 4],
  ['ooh', 'Ooh, aah', 'ooh.ogg', 4.6],
  ['crickets', 'Crickets', 'crickets.mp3', 4],
  ['drumroll', 'Drum roll', 'drumroll.mp3', 5],
  ['scratch', 'Record scratch', 'scratch.mp3', 2],
  ['bell', 'Ding', 'bell.mp3', 2.2],
  ['whoosh', 'Whoosh', 'whoosh.mp3', 2],
  ['boing', 'Boing', 'boing.mp3', 2.5],
  ['kiss', 'Kiss', 'kiss.mp3', 1.5],
  ['partyhorn', 'Party horn', 'partyhorn.mp3', 3]
];
const SFX_BY = Object.fromEntries(SFX.map(s => [s[0], s]));

const Sfx = (() => {
  let ctx = null, out = null;
  const buf = {}, loading = {}, playing = [];
  const lastBy = {};

  function context() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); return ctx; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { ctx = new AC(); out = ctx.createGain(); out.connect(ctx.destination); } catch (e) { ctx = null; return null; }
    return ctx;
  }

  /** Decoded once; each is evened out to about the same loudness (some files are much louder than others). */
  function load(key) {
    if (buf[key]) return Promise.resolve(buf[key]);
    if (loading[key]) return loading[key];
    const c = context(), s = SFX_BY[key];
    if (!c || !s) return Promise.resolve(null);
    loading[key] = fetch('sfx/' + s[2]).then(r => r.arrayBuffer())
      .then(a => new Promise((ok, bad) => c.decodeAudioData(a, ok, bad)))
      .then(b => {
        let sum = 0, n = 0;
        const end = Math.min(b.length, Math.round(b.sampleRate * s[3]));
        for (let ch = 0; ch < b.numberOfChannels; ch++) { const d = b.getChannelData(ch); for (let i = 0; i < end; i += 4) { sum += d[i] * d[i]; n++; } }
        const rms = Math.sqrt(sum / Math.max(1, n)) || .1;
        buf[key] = { b, gain: Math.max(.25, Math.min(3, .12 / rms)) };
        return buf[key];
      })
      .catch(() => null);
    return loading[key];
  }

  const volume = () => (typeof Settings !== 'undefined' && Settings.sfx === false) ? 0 : (typeof Settings !== 'undefined' && Settings.sfxVolume != null ? Settings.sfxVolume : .7);

  /** Plays one for this device (everyone's device does this when someone presses it). */
  async function play(key, by) {
    const v = volume();
    if (!v || !SFX_BY[key]) return false;
    const now = performance.now();
    if (by && lastBy[by] && now - lastBy[by] < 700) return false;   // one person can't machine-gun the room
    if (by) lastBy[by] = now;
    const it = await load(key);
    const c = context();
    if (!it || !c) return false;
    while (playing.length >= 3) stop(playing.shift(), .15);   // never more than three at once
    const src = c.createBufferSource(), g = c.createGain();
    src.buffer = it.b;
    const max = SFX_BY[key][3], len = Math.min(it.b.duration, max), t = c.currentTime;
    g.gain.setValueAtTime(v * it.gain, t);
    if (it.b.duration > max) { g.gain.setValueAtTime(v * it.gain, t + len - .35); g.gain.linearRampToValueAtTime(0, t + len); }
    src.connect(g); g.connect(out);
    src.start(t);
    src.stop(t + len + .02);
    const h = { src, g };
    playing.push(h);
    src.onended = () => { const i = playing.indexOf(h); if (i >= 0) playing.splice(i, 1); };
    return true;
  }

  function stop(h, fade) {
    try { h.g.gain.setTargetAtTime(0, ctx.currentTime, fade / 3); h.src.stop(ctx.currentTime + fade + .05); } catch (e) { /* ended */ }
  }

  /** Quiet mode: whatever is still playing fades out now. */
  function hush() { while (playing.length) stop(playing.shift(), .2); }

  /** Warm up the decoder for all of them (when a room starts), so the first press isn't late. */
  function preload() { SFX.forEach(s => load(s[0])); }

  return { play, preload, hush };
})();

'use strict';
/* Voice chat in rooms (loaded after room.js).

   Everyone's voice goes through the host, over the connection each guest already has with it: every host–guest
   connection carries VOICE_SLOTS audio lines, set up with the connection itself, so nothing has to be negotiated
   again when someone starts talking. Line 0 is the guest's own voice to the host; line 1 brings the host's;
   lines 2–8 bring the other guests' (each guest has a line number in the roster, vslot), which the host passes on.

   Two ways to talk (Settings → Voice chat, or the Together tab): hold a key (Q unless changed, or a mouse side
   button), here or over the video; or an open microphone, where speaking is noticed by its loudness and only then
   sent. While someone else talks, the film plays quieter (unless turned off in Settings). */

const VOICE_SLOTS = 9;

/** A key or mouse button for push-to-talk, as stored: {code, vk, label}. Mouse side buttons: code "Mouse4"/"Mouse5". */
const TALK_KEY_DEFAULT = { code: 'KeyQ', vk: 81, label: 'Q' };

const Voice = {
  mic: null,          // the microphone's stream
  track: null,
  asking: null,       // while the microphone permission is being asked
  held: false,        // push-to-talk held down
  talking: false,     // what the room was last told about us
  talkSent: 0,
  talkers: new Map(), // member id -> {until, who, color}
  players: new Map(), // "<peer id>:<line>" -> <audio>
  sent: new WeakMap(),// RTCRtpSender -> the track last put on it
  ducked: 1,
  muted: false,       // open mic, turned off for a moment

  /** Open mic: how loud counts as speaking (Settings: sensitivity 0–100, higher hears quieter voices). */
  gate() { const v = Settings.voiceSens == null ? 60 : Math.max(0, Math.min(100, Number(Settings.voiceSens) || 0)); return 0.002 * Math.pow(50, (100 - v) / 100); },
  mode() { return Settings.voiceMode === 'open' ? 'open' : 'ptt'; },
  key() { const k = Settings.talkKey; return k && k.code ? k : TALK_KEY_DEFAULT; },
  volume() { const v = Number(Settings.voiceVolume); return isFinite(v) && Settings.voiceVolume != null ? Math.max(0, Math.min(1, v)) : 1; },
  get on() { return !!(this.track && this.track.readyState === 'live'); },
  /** Whether this device is sending its voice right now. */
  get live() { return this.on && !!this.out && this.out.enabled; },

  /** The microphone and speakers picked in Settings ('' = the system's default). */
  micId() { return typeof Settings.voiceMic === 'string' ? Settings.voiceMic : ''; },
  speakerId() { return typeof Settings.voiceSpeaker === 'string' ? Settings.voiceSpeaker : ''; },
  canPickSpeaker() { return typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype; },

  /** Opens a microphone: the one picked in Settings, or the default when that one isn't plugged in. */
  async openMic(id) {
    const want = id === undefined ? this.micId() : id;
    const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if (this.testStream) return this.testStream(want);
    if (want) {
      try { return await navigator.mediaDevices.getUserMedia({ audio: Object.assign({ deviceId: { exact: want } }, audio) }); }
      catch (e) {
        if (!e || (e.name !== 'OverconstrainedError' && e.name !== 'NotFoundError' && e.name !== 'NotReadableError')) throw e;
        toast('The microphone picked in Settings isn\'t there, so the default one is used.');
      }
    }
    return navigator.mediaDevices.getUserMedia({ audio });
  },

  /** Asks for the microphone (once): true when it's on. */
  async start() {
    if (this.on) return true;
    if (this.asking) return this.asking;
    this.asking = (async () => {
      try {
        this.take(await this.openMic());
        this.muted = false;
        this.applyMode();
        Room.rlog('voice: microphone on (' + (this.mode() === 'open' ? 'open mic' : 'hold ' + this.key().label + ' to talk') + ')' + (this.micId() ? ', a picked microphone' : ''));
        return true;
      } catch (e) {
        const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
        toast(denied ? 'RD Wave isn\'t allowed to use the microphone. Allow it in your system\'s privacy settings, then try again.' :
          e && e.name === 'NotFoundError' ? 'No microphone found.' : 'The microphone didn\'t start' + (e && e.message ? ': ' + e.message : '.'), true);
        return false;
      } finally { this.asking = null; Room.changed(); }
    })();
    return this.asking;
  },
  /** Uses a newly opened microphone (at the start, or after picking another one in Settings). */
  take(st) {
    const was = this.out ? this.out.enabled : false;
    const old = this.mic, oldOut = this.out;
    this.mic = st;
    this.track = st.getAudioTracks()[0];   // always on: the loudness is measured on it
    this.track.onended = () => { if (this.mic === st) this.stop(); };
    this.out = this.track.clone();          // what the others get: on only while you talk
    this.out.enabled = was;
    if (old) old.getTracks().forEach(t => { t.onended = null; try { t.stop(); } catch (e) { /* gone */ } });
    if (oldOut) try { oldOut.stop(); } catch (e) { /* gone */ }
  },
  /** Settings: another microphone. In voice, it takes over at once (the others hear the new one). */
  async setMic(id) {
    Settings.voiceMic = id || '';
    saveSettings();
    if (!this.on) return true;
    try {
      this.take(await this.openMic(id || ''));
      this.applyMode();
      if (Room.s) this.wire(Room.s);
      Room.rlog('voice: switched microphone');
      return true;
    } catch (e) { toast('That microphone didn\'t start' + (e && e.message ? ': ' + e.message : '.'), true); return false; }
  },
  /** Settings: where voices play. */
  setSpeaker(id) {
    Settings.voiceSpeaker = id || '';
    saveSettings();
    for (const a of this.players.values()) this.sink(a);
  },
  sink(a) {
    if (!this.canPickSpeaker()) return Promise.resolve();
    return a.setSinkId(this.speakerId()).catch(() => a.setSinkId('').catch(() => null));
  },
  /** The microphones and speakers this device has; names show only once the microphone has been allowed. */
  async devices() {
    const all = navigator.mediaDevices && navigator.mediaDevices.enumerateDevices ? await navigator.mediaDevices.enumerateDevices() : [];
    const list = kind => all.filter(d => d.kind === kind && d.deviceId && d.deviceId !== 'default');
    return { mics: list('audioinput'), speakers: list('audiooutput'), named: all.some(d => d.kind === 'audioinput' && d.label) };
  },
  /** Settings: a short tone through the picked speakers. */
  testSpeaker() {
    const rate = 22050, n = Math.round(rate * 0.7), buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const str = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      const t = i / rate, f = t < 0.35 ? 660 : 880, env = Math.min(1, t * 40, (0.7 - t) * 20) * (t % 0.35 < 0.3 ? 1 : 0);
      v.setInt16(44 + i * 2, Math.round(Math.sin(2 * Math.PI * f * t) * env * 9000), true);
    }
    const a = new Audio(URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })));
    a.volume = Math.max(0.15, this.volume());
    return this.sink(a).then(() => a.play()).finally(() => setTimeout(() => URL.revokeObjectURL(a.src), 2000));
  },
  /** Settings: how loud a microphone hears you, for a few seconds (the one in use when in voice). Returns a stop function. */
  async probe(id, onLevel) {
    let st = null;
    if (!this.on || (id || '') !== this.micId()) st = await this.openMic(id || '');
    const track = st ? st.getAudioTracks()[0] : this.track;
    const ac = this.ac || (this.ac = new AudioContext());
    if (ac.state === 'suspended') ac.resume().catch(() => null);
    const src = ac.createMediaStreamSource(new MediaStream([track]));
    const an = ac.createAnalyser();
    an.fftSize = 1024;
    src.connect(an);
    const d = new Float32Array(an.fftSize);
    const t = setInterval(() => { an.getFloatTimeDomainData(d); let sum = 0; for (const x of d) sum += x * x; onLevel(Math.sqrt(sum / d.length)); }, 60);
    let done = false;
    const stop = () => {
      if (done) return;
      done = true;
      clearInterval(t);
      try { src.disconnect(); } catch (e) { /* gone */ }
      if (st) st.getTracks().forEach(x => { try { x.stop(); } catch (e) { /* gone */ } });
      onLevel(-1);
    };
    setTimeout(stop, 12000);
    return stop;
  },
  stop() {
    if (this.mic) this.mic.getTracks().forEach(t => { try { t.stop(); } catch (e) { /* gone */ } });
    if (this.out) try { this.out.stop(); } catch (e) { /* gone */ }
    this.mic = this.track = this.out = null;
    this.held = false;
    this.level(false);
    this.setTalk(false);
    if (Room.s) this.wire(Room.s);
    Room.changed();
  },
  /** After the mode changes (or the microphone starts): push-to-talk sends only while held; open mic always. */
  applyMode() {
    if (!this.on) return;
    const open = this.mode() === 'open';
    // open mic: sent only while you're speaking (level() turns it on and off), so the room's film mostly stays out
    this.out.enabled = open ? false : this.held;
    this.level(open && !this.muted);
    if (!open || this.muted) this.setTalk(open ? false : this.held);
    Host.pc('room/social', { kind: 'talkmode', on: open ? '1' : '0' }).catch(() => null);
  },
  setMode(m) {
    Settings.voiceMode = m === 'open' ? 'open' : 'ptt';
    saveSettings();
    this.held = false;
    this.applyMode();
    Room.changed();
  },
  setMuted(on) { this.muted = !!on; this.applyMode(); Room.changed(); },

  /** Push-to-talk pressed or let go (the key, a mouse side button, the button in the Together tab or on the video). */
  async ptt(down) {
    down = !!down;
    if (!Room.s || down === this.held) return;
    if (!this.on) {   // the key alone never turns the microphone on
      if (down && Date.now() - (this.hintAt || 0) > 8000) { this.hintAt = Date.now(); toast('Join voice in the Together tab first, then hold ' + this.key().label + ' to talk.'); }
      return;
    }
    if (this.mode() === 'open') return;
    this.held = down;
    if (this.out) this.out.enabled = this.held;
    this.setTalk(this.held);
    Room.changed();
  },

  /** Tells the room whether we're talking (for the glow by our name, and so the film plays quieter). */
  setTalk(on) {
    on = !!on;
    if (on === this.talking) return;
    this.talking = on;
    this.talkSent = Date.now();
    if (Room.s) Room.social({ k: 'talk', on: on ? 1 : 0 });
    this.hud();
  },

  /** Open mic: speaking is noticed by its loudness (and goes quiet 0.8 s after). */
  level(on) {
    clearInterval(this.levelT);
    this.levelT = 0;
    if (this.levelSrc) { try { this.levelSrc.disconnect(); } catch (e) { /* gone */ } this.levelSrc = null; }
    if (!on || !this.mic) return;
    try {
      const ac = this.ac || (this.ac = new AudioContext());
      if (ac.state === 'suspended') ac.resume().catch(() => null);
      const src = this.levelSrc = ac.createMediaStreamSource(this.mic);
      const an = ac.createAnalyser();
      an.fftSize = 1024;
      src.connect(an);
      const buf = new Float32Array(an.fftSize);
      let loudAt = 0;
      this.levelT = setInterval(() => {
        an.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        const rms = Math.sqrt(sum / buf.length);
        this.rms = rms;
        const now = Date.now();
        if (rms > this.gate()) loudAt = now;
        const on = now - loudAt < 800;
        if (this.out) this.out.enabled = on;
        this.setTalk(on);
        if (this.onLevel) this.onLevel(rms);
      }, 50);
    } catch (e) { console.warn('voice level', e); }
  },

  /** Someone in the room started or stopped talking. */
  heard(s, m, who, color) {
    if (m.on) this.talkers.set(m.by, { until: Date.now() + 9000, who, color });
    else this.talkers.delete(m.by);
    this.duck();
    this.hud();
    Room.changed();
  },

  /** The player's list of who's in voice, in a corner over the video (Settings: "Who's talking, over the video"). */
  hud() {
    const s = Room.s;
    const list = [];
    if (s && Settings.voiceHud !== false) {
      const all = s.host ? [{ id: s.id }, ...s.members.values()] : ((s.roster && s.roster.members) || []);
      for (const m of all) {
        if (m.offline || m.online === false) continue;   // gone (or not answering): not in voice
        const me = m.id === s.id;
        const mic = me ? (this.on ? (this.mode() === 'open' && this.muted ? 'muted' : true) : false) : (m.stats && m.stats.mic);
        if (!mic) continue;
        list.push({ n: me ? s.name : m.name, c: personColor(m.id), t: this.talkers.has(m.id) || (me && this.talking) ? 1 : 0, m: mic === 'muted' ? 1 : 0, me: me ? 1 : 0 });
      }
    }
    const open = !!(s && s.mine && s.mine.open);
    // one line each: name, colour, talking, muted, you (tabs between)
    const key = list.map(x => [String(x.n || '').replace(/[\t\n]/g, ' ').slice(0, 24), x.c, x.t, x.m, x.me].join('\t')).join('\n');
    if (key === this.hudKey && open === this.hudOpen) return;
    // a player that just opened starts at full volume: tell it if someone is talking
    if (open && !this.hudOpen && this.ducked !== 1) Host.pc('room/cmd', { cmd: 'duck', t: this.ducked }).catch(() => null);
    this.hudKey = key;
    this.hudOpen = open;
    Host.pc('room/social', { kind: 'voice', text: key }).catch(() => null);
  },

  /** The film quieter while anyone talks (back up a moment after the last one stops). */
  duck() {
    const s = Room.s;
    // someone else talking (your own voice doesn't lower your film)
    const any = !!s && Settings.voiceDuck !== false && [...this.talkers.keys()].some(id => id !== s.id);
    clearTimeout(this.duckT);
    const set = v => { if (v !== this.ducked) { this.ducked = v; Host.pc('room/cmd', { cmd: 'duck', t: v }).catch(() => null); } };
    if (any) set(0.3);
    else this.duckT = setTimeout(() => set(1), 700);
  },

  // ---------------------------------------------------------------- the audio lines

  /** A new host–guest connection (the host's side makes the lines). */
  made(peer, initiator, voice) {
    peer.pc.ontrack = e => this.onTrack(peer, e);
    if (initiator && voice) for (let i = 0; i < VOICE_SLOTS; i++) peer.pc.addTransceiver('audio', { direction: i === 0 ? 'recvonly' : 'sendonly' });
  },
  /** Guest, answering the host: line 0 sends our voice, the rest bring others'. */
  beforeAnswer(pc) {
    const ts = pc.getTransceivers();
    if (ts.length >= VOICE_SLOTS) ts.forEach((t, i) => { t.direction = i === 0 ? 'sendonly' : 'recvonly'; });
  },
  lines(peer) {
    if (!peer || !peer.pc) return [];
    try { return peer.pc.getTransceivers(); } catch (e) { return []; }
  },
  onTrack(peer, e) {
    const s = Room.s;
    if (!s) return;
    const i = this.lines(peer).indexOf(e.transceiver);
    if (i < 0 || (s.host ? i !== 0 : i === 0)) return;
    const key = peer.id + ':' + i;
    let a = this.players.get(key);
    if (!a) { a = new Audio(); a.autoplay = true; this.players.set(key, a); this.sink(a); }
    a.srcObject = new MediaStream([e.track]);
    a.volume = this.volume();
    a.play().catch(() => null);
  },
  /** Once a second: what each audio line carries. */
  wire(s) {
    if (!s) return;
    const mine = this.on ? this.out : null;   // silent while switched off
    if (s.host) {
      for (const g of s.members.values()) {
        const ts = this.lines(s.peers.get(g.id));
        if (ts.length < VOICE_SLOTS) continue;
        this.put(ts[1].sender, mine);
        for (const x of s.members.values()) {
          if (x === g || !x.vslot) continue;
          const xs = this.lines(s.peers.get(x.id));
          const up = xs.length >= VOICE_SLOTS && x.stats && x.stats.mic ? xs[0].receiver.track : null;
          this.put(ts[x.vslot].sender, up);
        }
      }
    } else {
      const ts = this.lines(s.peers.get(s.hostId));
      if (ts.length >= VOICE_SLOTS) this.put(ts[0].sender, mine);
    }
  },
  put(sender, track) {
    if (!sender || this.sent.get(sender) === track) return;
    this.sent.set(sender, track);
    sender.replaceTrack(track).catch(e => { this.sent.delete(sender); console.warn('voice line', e); });
  },
  /** Whether voice can reach the host (a guest on an older host, or with no direct connection, can't). */
  reachable(s) {
    if (!s) return false;
    if (s.host) return true;
    const p = s.peers.get(s.hostId);
    return !!(p && p.open && this.lines(p).length >= VOICE_SLOTS);
  },

  tick(s) {
    const now = Date.now();
    if (this.talking && now - this.talkSent > 4000) { this.talkSent = now; Room.social({ k: 'talk', on: 1 }); }   // still talking
    let gone = false;
    for (const [id, t] of this.talkers) if (t.until < now) { this.talkers.delete(id); gone = true; }
    if (gone) { this.duck(); Room.changed(); }
    for (const a of this.players.values()) a.volume = this.volume();
    this.wire(s);
    this.hud();
    if (!this.toldPlayer) { this.toldPlayer = true; this.tellPlayer(); }
  },
  dropPeer(id) {
    for (const [k, a] of [...this.players]) if (k.startsWith(id + ':')) { a.srcObject = null; this.players.delete(k); }
    if (this.talkers.delete(id)) this.duck();
  },
  leave() {
    for (const a of this.players.values()) a.srcObject = null;
    this.players.clear();
    this.talkers.clear();
    this.stop();
    clearTimeout(this.duckT);
    this.ducked = 1;
    this.hudKey = null;
    this.toldPlayer = false;
  },

  // ---------------------------------------------------------------- the Together tab

  /** The voice panel under everyone's cards: join or leave voice, push-to-talk or an open mic, mute. */
  drawBar(s, el) {
    if (!el || !el.isConnected) return;
    const reach = this.reachable(s);
    const open = this.mode() === 'open';
    const k = [this.on, open, this.muted, reach, this.key().label, !!this.asking, this.talkers.size].join('|');
    if (k === el.dataset.k) { this.lit(el); return; }
    el.dataset.k = k;
    el.innerHTML = '';
    const keyName = this.key().label;
    let t;
    if (!reach) t = 'Voice goes through a direct connection to ' + (s.hostName || 'the host') + ', which isn\'t there yet. Still trying…';
    else if (!this.on) t = open ? 'Join to talk to everyone here. Your mic will be open: they hear you whenever you speak.' : 'Join to talk to everyone here. Hold ' + keyName + ' (or the button) to talk.';
    else if (open) t = this.muted ? 'You\'re muted. The others can\'t hear you.' : 'Your mic is open: the others hear you whenever you speak. Headphones keep the film out of it.';
    else t = 'Hold ' + keyName + ' to talk, here or over the video, or hold the button. Change the key in Settings.';
    const seg = h('div.vb-seg', null,
      h('button.f' + (open ? '' : '.on'), { onclick: () => this.setMode('ptt') }, 'Push to talk'),
      h('button.f' + (open ? '.on' : ''), { onclick: () => this.setMode('open') }, 'Open mic'));
    const acts = h('div.vb-acts', null, seg);
    if (!this.on) {
      acts.append(h('button.btn.primary.f', { 'data-key': 'voice', disabled: !reach || !!this.asking, onclick: () => this.start(),
        html: (this.asking ? '<span class="spinner"></span>' : icon('mic')) + '<span>' + (this.asking ? 'Starting…' : 'Join voice') + '</span>' }));
    } else {
      if (open) acts.append(h('button.btn.f' + (this.muted ? '.danger' : ''), { 'data-key': 'mute', onclick: () => this.setMuted(!this.muted),
        html: icon(this.muted ? 'micoff' : 'mic') + '<span>' + (this.muted ? 'Unmute' : 'Mute') + '</span>' }));
      else {
        const hold = h('button.btn.primary.vb-hold', { 'data-key': 'hold', html: icon('mic') + '<span>Hold to talk</span>' });
        hold.onpointerdown = e => { if (e.button !== 0) return; e.preventDefault(); hold.setPointerCapture(e.pointerId); this.ptt(true); };
        hold.onpointerup = hold.onpointercancel = hold.onlostpointercapture = () => this.ptt(false);
        acts.append(hold);
      }
      acts.append(h('button.btn.quiet.f', { 'data-key': 'unvoice', onclick: () => this.stop(), html: icon('phone') + '<span>Leave voice</span>' }));
    }
    el.append(h('div.vb-head', null, h('span.vb-ic', { html: icon('mic') }), h('div', null, h('div.t1', null, 'Voice chat'), h('div.t3', null, t))), acts);
    this.lit(el);
  },
  /** The hold button glows while you talk. */
  lit(el) {
    const b = el.querySelector('.vb-hold');
    if (b) b.classList.toggle('talking', this.held);
    const ic = el.querySelector('.vb-ic');
    if (ic) ic.classList.toggle('talking', this.talking);
  },

  // ---------------------------------------------------------------- the key

  /** Whether a key or mouse event is the push-to-talk one. */
  isKey(e) {
    const k = this.key();
    if (e.type.startsWith('mouse') || e.type.startsWith('pointer')) return k.code === 'Mouse' + (e.button + 1);
    return e.code === k.code;
  },
  /** What to store for a pressed key (or mouse side button): {code, vk, label}. */
  keyOf(e) {
    if (e.type.startsWith('mouse') || e.type.startsWith('pointer')) return { code: 'Mouse' + (e.button + 1), vk: e.button === 3 ? -4 : -5, label: e.button === 3 ? 'Mouse back button' : 'Mouse forward button' };
    const c = e.code || '';
    const label = /^Key[A-Z]$/.test(c) ? c.slice(3) : /^Digit\d$/.test(c) ? c.slice(5) : /^F\d+$/.test(c) ? c :
      ({ Backquote: '`', Space: 'Space', CapsLock: 'Caps Lock', Tab: 'Tab', AltLeft: 'Left Alt', AltRight: 'Right Alt', ControlLeft: 'Left Ctrl', ControlRight: 'Right Ctrl', ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift' })[c] || (e.key && e.key.length === 1 ? e.key.toUpperCase() : c);
    // Windows tells left and right Shift, Ctrl and Alt apart; the page doesn't
    const sides = { ShiftLeft: 160, ShiftRight: 161, ControlLeft: 162, ControlRight: 163, AltLeft: 164, AltRight: 165 };
    const byCode = /^Key([A-Z])$/.test(c) ? c.charCodeAt(3) : /^Digit(\d)$/.test(c) ? 48 + Number(c[5]) : /^F(\d+)$/.test(c) ? 111 + Number(c.slice(1)) :
      ({ Backquote: 192, Space: 32, CapsLock: 20, Tab: 9 })[c] || 0;
    return { code: c, vk: sides[c] || e.keyCode || byCode, label };
  },
  /** The player needs the key too (it has the keyboard while a video plays). */
  tellPlayer() {
    Host.pc('room/social', { kind: 'talkkey', what: String(this.key().vk) }).catch(() => null);
    Host.pc('room/social', { kind: 'talkmode', on: this.mode() === 'open' ? '1' : '0' }).catch(() => null);
  }
};

// the push-to-talk key and mouse side buttons, on RD Wave's pages (the player has its own, below)
(() => {
  const typing = t => t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  document.addEventListener('keydown', e => {
    if (!Room.s || e.repeat || typing(e.target) || document.body.classList.contains('voice-binding') || !Voice.isKey(e)) return;
    e.preventDefault();
    Voice.ptt(true);
  }, true);
  document.addEventListener('keyup', e => { if (Voice.held && Voice.isKey(e)) { e.preventDefault(); Voice.ptt(false); } }, true);
  const side = e => e.button === 3 || e.button === 4;
  document.addEventListener('mousedown', e => {
    if (!side(e) || !Room.s || document.body.classList.contains('voice-binding') || !Voice.isKey(e)) return;
    e.preventDefault();
    Voice.ptt(true);
  }, true);
  document.addEventListener('mouseup', e => { if (side(e) && Voice.isKey(e)) { e.preventDefault(); Voice.ptt(false); } }, true);
  window.addEventListener('blur', () => { if (Voice.held) Voice.ptt(false); });
  // from the player: its key, mouse side button or microphone button
  Host.on('social-send', m => {
    if (m.kind === 'talk') Voice.ptt(!!m.on);
    else if (m.kind === 'mute') { if (!Voice.on) Voice.start(); else Voice.setMuted(!Voice.muted); }
  });
})();

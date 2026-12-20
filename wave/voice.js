'use strict';
/* Voice chat in rooms (loaded after room.js).

   Everyone's voice goes through the host, over the connection each guest already has with it: every host–guest
   connection carries VOICE_SLOTS audio lines, set up with the connection itself, so nothing has to be negotiated
   again when someone starts talking. Line 0 is the guest's own voice to the host; line 1 brings the host's;
   lines 2–8 bring the other guests' (each guest has a line number in the roster, vslot), which the host passes on.

   Two ways to talk (Settings → Voice chat, or the Together tab): hold a key (Q unless changed, or a mouse side
   button), here or over the video; or an open microphone, where speaking is noticed by its loudness and only then
   sent. */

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

  /** Tells the room whether we're talking (for the glow by our name). */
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
    this.hud();
    Room.changed();
  },

  /** The player's list of who's in voice, in a corner over the video (Settings: "Who's talking, over the video"). */
  hud() {
    const s = Room.s;
    const list = [];
    if (s) {
      const all = s.host ? [{ id: s.id }, ...s.members.values()] : ((s.roster && s.roster.members) || []);
      for (const m of all) {
        if (m.offline || m.online === false) continue;   // gone (or not answering): not in voice
        const me = m.id === s.id;
        const mic = me ? (this.on ? (this.mode() === 'open' && this.muted ? 'muted' : true) : false) : (m.stats && m.stats.mic);
        if (!mic) continue;
        const p = me ? { v: 1, off: false } : this.person(m.id);
        list.push({ n: me ? s.name : m.name, c: personColor(m.id), t: this.talkers.has(m.id) || (me && this.talking) ? 1 : 0, m: mic === 'muted' ? 1 : 0, me: me ? 1 : 0,
          id: m.id, v: Math.round(p.v * 100), off: p.off ? 1 : 0 });
      }
    }
    const open = !!(s && s.mine && s.mine.open);
    // one line each: name, colour, talking, muted, you, their id, your volume for them (0–100), you muted them (tabs between)
    const key = list.map(x => [String(x.n || '').replace(/[\t\n]/g, ' ').slice(0, 24), x.c, x.t, x.m, x.me, x.id, x.v, x.off].join('\t')).join('\n');
    // shown over the video or not: the player still gets the list (its mic button goes by it)
    const show = Settings.voiceHud !== false;
    if (show !== this.hudShow) { this.hudShow = show; Host.pc('room/social', { kind: 'voicehud', on: show ? 1 : 0 }).catch(() => null); Side.setHud(show); }
    if (key === this.hudKey && open === this.hudOpen) return;
    this.hudKey = key;
    this.hudOpen = open;
    Host.pc('room/social', { kind: 'voice', text: key }).catch(() => null);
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
    a.volume = this.gainOf(this.whoOnLine(key));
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
    return !!(p && p.open && this.lines(p).length >= VOICE_SLOTS) || (VoiceRelay.ok && s.status === 'in' && !!s.hostId);   // else through the relay
  },

  tick(s) {
    const now = Date.now();
    if (this.talking && now - this.talkSent > 4000) { this.talkSent = now; Room.social({ k: 'talk', on: 1 }); }   // still talking
    let gone = false;
    for (const [id, t] of this.talkers) if (t.until < now) { this.talkers.delete(id); gone = true; }
    if (gone) Room.changed();
    this.applyVolumes();
    this.wire(s);
    try { VoiceRelay.tick(s); } catch (e) { console.warn('voice relay', e); }
    this.hud();
    if (!this.toldPlayer) { this.toldPlayer = true; this.tellPlayer(); }
  },
  // ---------------------------------------------------------------- each person's volume

  /** Whose voice an audio line brings ("<peer id>:<line>"): to the host, line 0 is that guest's; to a guest, line 1 is
      the host's and the others are the guests with that line number (vslot) in the roster. */
  whoOnLine(key) {
    const s = Room.s;
    if (!s) return null;
    const i = key.lastIndexOf(':'), peer = key.slice(0, i), n = Number(key.slice(i + 1));
    if (s.host) return n === 0 ? peer : null;
    if (n === 1) return s.hostId;
    const m = ((s.roster && s.roster.members) || []).find(x => x.vslot === n);
    return m ? m.id : null;
  },
  /** Someone in the room by id: {name, dev} (dev: their device, so their volume follows them when they come back). */
  memberOf(id) {
    const s = Room.s;
    if (!s || !id) return null;
    if (s.host) return s.members.get(id) || null;
    return ((s.roster && s.roster.members) || []).find(x => x.id === id) || null;
  },
  personKey(id) {
    const m = this.memberOf(id);
    if (!m) return null;
    return m.dev ? 'd:' + m.dev : 'n:' + String(m.name || '').trim().toLowerCase();
  },
  /** Your setting for one person: {v: 0–1, off: muted}. */
  person(id) {
    const k = this.personKey(id);
    const p = k && Settings.voiceUsers && Settings.voiceUsers[k];
    const v = p && isFinite(Number(p.v)) ? Math.max(0, Math.min(1, Number(p.v))) : 1;
    return { v, off: !!(p && p.off) };
  },
  /** How loud to play someone: the voice volume (Settings) times theirs; 0 when you muted them. */
  gainOf(id) {
    if (!id) return this.volume();
    const p = this.person(id);
    return p.off ? 0 : this.volume() * p.v;
  },
  setPerson(id, change) {
    const k = this.personKey(id);
    if (!k) return;
    const users = Object.assign({}, Settings.voiceUsers || {});
    const next = Object.assign(this.person(id), change);
    delete users[k];   // (re)added last: the list keeps its order by last change
    if (!(next.v === 1 && !next.off)) users[k] = { v: Math.round(next.v * 100) / 100, off: next.off };
    // a long list of people met once is no use: keep the 60 most recently changed
    const keys = Object.keys(users);
    if (keys.length > 60) delete users[keys[0]];
    Settings.voiceUsers = users;
    this.applyVolumes();
  },
  applyVolumes() {
    for (const [k, a] of this.players) a.volume = this.gainOf(this.whoOnLine(k));
    for (const [by, d] of VoiceRelay.decs) d.out.gain.value = this.gainOf(by);
  },
  /** From the player's corner list (PC and phone): v 0–1 (or null: unchanged), off, and whether to save now. */
  playerVolume(id, v, off, save) {
    const change = {};
    if (v != null && isFinite(Number(v))) change.v = Math.max(0, Math.min(1, Number(v)));
    if (off != null) change.off = !!off && off !== '0';
    this.setPerson(id, change);
    if (save) saveSettings();
    this.hud();
    if (save && Room.cards && Room.cards.has(id)) { Room.sig = null; Room.changed(); }   // the slider on their card too (once let go)
  },
  /** The list of who's in voice over the video, on or off (Settings, the player, or the panel beside it). */
  setHud(on) {
    Settings.voiceHud = !!on;
    saveSettings();
    this.hud();
  },
  /** On someone's card in the Together tab: mute them, or turn them down, just for you. */
  personControl(id) {
    const name = (this.memberOf(id) || {}).name || 'them';
    const p = this.person(id);
    const pct = h('span.vv-pct');
    const btn = h('button.vv-mute', { type: 'button' });
    const r = h('input.range', { type: 'range', min: '0', max: '100', step: '5', value: String(Math.round(p.v * 100)), 'aria-label': 'Volume of ' + name });
    const show = () => {
      const q = this.person(id);
      btn.innerHTML = icon(q.off || q.v === 0 ? 'speakeroff' : 'speaker');
      btn.title = q.off ? 'Unmute ' + name : 'Mute ' + name + ' (just for you)';
      btn.classList.toggle('on', q.off);
      r.disabled = q.off;
      pct.textContent = q.off ? 'Muted' : Math.round(q.v * 100) + '%';
    };
    btn.onclick = () => { this.setPerson(id, { off: !this.person(id).off }); saveSettings(); show(); };
    r.oninput = () => { this.setPerson(id, { v: r.value / 100 }); show(); };
    r.onchange = () => saveSettings();
    show();
    return h('div.vvol', { title: 'How loud ' + name + ' is, for you only' }, btn, r, pct);
  },

  dropPeer(id) {
    for (const [k, a] of [...this.players]) if (k.startsWith(id + ':')) { a.srcObject = null; this.players.delete(k); }
    this.talkers.delete(id);
  },
  leave() {
    for (const a of this.players.values()) a.srcObject = null;
    this.players.clear();
    this.talkers.clear();
    VoiceRelay.stopAll();
    this.stop();
    this.hudKey = null;
    this.toldPlayer = false;
  },

  // ---------------------------------------------------------------- the Together tab

  /** The voice panel under everyone's cards: join or leave voice, push-to-talk or an open mic, mute. */
  drawBar(s, el) {
    if (!el || !el.isConnected) return;
    const reach = this.reachable(s);
    const open = this.mode() === 'open';
    const k = [this.on, open, this.muted, reach, this.key().label, !!this.asking, this.talkers.size, VoiceRelay.mine(s)].join('|');
    if (k === el.dataset.k) { this.lit(el); return; }
    el.dataset.k = k;
    el.innerHTML = '';
    const keyName = this.key().label;
    let t;
    if (!reach) t = 'Voice goes through a direct connection to ' + (s.hostName || 'the host') + ', which isn\'t there yet. Still trying…';
    else if (!s.host && VoiceRelay.mine(s) && this.on) t = 'No direct connection to ' + (s.hostName || 'the host') + ', so voice goes the slower way: a moment late, but it works. ' + (open ? (this.muted ? 'You\'re muted.' : 'Your mic is open.') : 'Hold ' + keyName + ' or the button to talk.');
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
    else if (m.kind === 'pvol' && m.who) Voice.playerVolume(m.who, m.v, m.off, m.save);   // someone's volume, from over the video
    else if (m.kind === 'hud') Voice.setHud(Settings.voiceHud === false);
    else if (m.kind === 'break' && typeof Party !== 'undefined') Party.fromPlayer();
  });
})();

/* Voice without a direct connection. Some networks never let two RD Waves connect directly; the room still works
   through the relay (the meeting place), and so does voice now: the voice is coded small (Opus, about 24 kbit/s)
   and sent in packets of about a sixth of a second as room messages.
   - A guest with no direct connection to the host sends its voice to the host this way, and the host passes it on
     to everyone (with the room's other messages).
   - The host codes what that guest should hear (its own voice and the other guests') and sends it the same way.
   Only while someone is talking; everything else about voice (push to talk, open mic, who's talking) is the same. */

function voxB64(u8) { let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s); }
function voxBytes(b64) { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }

/** Codes one voice (a microphone, or a voice heard over a direct line) into packets, while talking() says so. */
class VoxEnc {
  constructor(track, talking, send) {
    this.track = track; this.talking = talking; this.send = send;
    this.frames = []; this.q = 0; this.enc = null; this.closed = false; this.was = false;
    this.reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    this.loop();
  }
  async loop() {
    while (!this.closed) {
      let r;
      try { r = await this.reader.read(); } catch (e) { break; }
      if (r.done) break;
      const ad = r.value;
      try {
        const on = this.talking();
        if (on) {
          if (!this.enc || this.sr !== ad.sampleRate || this.ch !== ad.numberOfChannels) this.make(ad.sampleRate, ad.numberOfChannels);
          this.enc.encode(ad);
        } else if (this.was) { this.enc && this.enc.flush().then(() => this.flush()).catch(() => null); }
        this.was = on;
      } catch (e) { console.warn('voice relay: coding', e); this.enc = null; }
      ad.close();
    }
  }
  make(sr, ch) {
    try { if (this.enc) this.enc.close(); } catch (e) { /* gone */ }
    this.sr = sr; this.ch = ch;
    this.enc = new AudioEncoder({
      output: c => { const b = new Uint8Array(c.byteLength); c.copyTo(b); this.frames.push(b); if (this.frames.length >= 8) this.flush(); },   // 0.16 s a packet
      error: e => { console.warn('voice relay: coder', e); this.enc = null; }
    });
    this.enc.configure({ codec: 'opus', sampleRate: sr, numberOfChannels: ch, bitrate: 24000 });
  }
  flush() {
    if (!this.frames.length) return;
    const f = this.frames.map(voxB64);
    this.frames = [];
    this.send({ sr: this.sr, ch: this.ch, q: this.q++, f });
  }
  close() {
    this.closed = true;
    try { this.reader.cancel(); } catch (e) { /* gone */ }
    try { if (this.enc) this.enc.close(); } catch (e) { /* gone */ }
  }
}

/** Plays one person's packets: decoded, and lined up a quarter of a second ahead so small delays don't break it up. */
class VoxDec {
  constructor(ctx, out) { this.ctx = ctx; this.out = out; this.dec = null; this.next = 0; this.ts = 0; this.lastQ = -1; }
  push(m) {
    if (typeof m.q === 'number') { if (m.q <= this.lastQ && this.lastQ - m.q < 1000) return; this.lastQ = m.q; }
    if (!this.dec || this.sr !== m.sr || this.ch !== m.ch) {
      try { if (this.dec) this.dec.close(); } catch (e) { /* gone */ }
      this.sr = m.sr; this.ch = m.ch;
      this.dec = new AudioDecoder({ output: ad => this.play(ad), error: e => { console.warn('voice relay: decoder', e); this.dec = null; } });
      this.dec.configure({ codec: 'opus', sampleRate: m.sr, numberOfChannels: m.ch });
    }
    for (const f of m.f || []) {
      try { this.dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: this.ts, data: voxBytes(f) })); } catch (e) { return; }
      this.ts += 20000;
    }
  }
  play(ad) {
    try {
      const buf = this.ctx.createBuffer(ad.numberOfChannels, ad.numberOfFrames, ad.sampleRate);
      for (let c = 0; c < ad.numberOfChannels; c++) ad.copyTo(buf.getChannelData(c), { planeIndex: c, format: 'f32-planar' });
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.out);
      const now = this.ctx.currentTime;
      if (this.next < now + 0.02 || this.next > now + 1.4) this.next = now + 0.35;   // a gap (or too far behind): start a little ahead
      src.start(this.next);
      this.next += buf.duration;
    } catch (e) { console.warn('voice relay: play', e); }
    ad.close();
  }
  close() { try { if (this.dec) this.dec.close(); } catch (e) { /* gone */ } }
}

const VoiceRelay = {
  ok: typeof AudioEncoder === 'function' && typeof AudioDecoder === 'function' && typeof MediaStreamTrackProcessor === 'function' && typeof EncodedAudioChunk === 'function',
  encs: new Map(),   // whose voice -> VoxEnc
  decs: new Map(),   // whose voice -> VoxDec
  sent: 0,

  /** A direct connection with its voice lines, between this guest and the host (or the host and guest mem). */
  linked(s, id) { const p = s.peers.get(id); return !!(p && p.open && Voice.lines(p).length >= VOICE_SLOTS); },
  /** This guest's voice goes the relay way. */
  mine(s) { return !!(s && !s.host && this.ok && s.status === 'in' && s.hostId && !this.linked(s, s.hostId)); },

  /** Once a second (Voice.tick): which voices to code, and for whom. */
  tick(s) {
    if (!this.ok || !s) return;
    const want = new Map();   // id -> { track, talking }
    if (s.host) {
      // everyone without a direct line hears the room's voices this way (as the others hear them over theirs)
      this.listeners = [...s.members.values()].filter(m => !m.offline && !this.linked(s, m.id)).map(m => m.id);
      if (this.listeners.length) {
        if (Voice.on && Voice.out) want.set(s.id, { track: Voice.out, talking: () => Voice.talking });
        for (const x of s.members.values()) {
          if (!this.linked(s, x.id) || !(x.stats && x.stats.mic)) continue;
          const t = Voice.lines(s.peers.get(x.id))[0].receiver.track;
          if (t) want.set(x.id, { track: t, talking: () => Voice.talkers.has(x.id) });
        }
      }
    } else if (Voice.on && Voice.out && this.mine(s)) want.set(s.id, { track: Voice.out, talking: () => Voice.talking });
    for (const [id, e] of [...this.encs]) if (!want.has(id) || want.get(id).track !== e.track) { e.close(); this.encs.delete(id); }
    for (const [id, w] of want) {
      if (this.encs.has(id)) continue;
      try { this.encs.set(id, new VoxEnc(w.track, w.talking, pk => this.send(id, pk))); } catch (e) { console.warn('voice relay', e); }
    }
    if (this.encs.size && !this.said) { this.said = true; Room.rlog('voice: through the relay (' + (s.host ? 'for ' + this.listeners.map(id => Room.nameOf(id)).join(', ') : 'no direct connection to the host') + ')'); }
    if (!this.encs.size) this.said = false;
    for (const [by, d] of this.decs) d.out.gain.value = Voice.gainOf(by);
  },
  /** A packet of id's voice: from a guest to the host; from the host to each guest that has no direct line. */
  send(id, pk) {
    const s = Room.s;
    if (!s) return;
    this.sent++;
    if (!s.host) { Room.sendHost(Object.assign({ type: 'soc', k: 'vox' }, pk)); return; }
    // one message through the relay for all of them (one each was more than the public relays let through)
    const m = Object.assign({ type: 'soc', k: 'vox', by: id, for: this.listeners || [] }, pk);
    Room.stamp(m);
    s.sig.send(m).catch(() => null);
  },
  /** A packet arrived (every device). */
  got(s, m) {
    if (!this.ok || !m.by || m.by === s.id || !Array.isArray(m.f)) return;
    if (Array.isArray(m.for) && !m.for.includes(s.id)) return;   // for those without a direct line (the others hear it over theirs)
    let d = this.decs.get(m.by);
    if (!d) {
      const ctx = this.ctx || (this.ctx = new AudioContext({ latencyHint: 'interactive' }));
      if (ctx.state === 'suspended') ctx.resume().catch(() => null);
      if (ctx.setSinkId && Voice.speakerId() && this.sink !== Voice.speakerId()) { this.sink = Voice.speakerId(); ctx.setSinkId(this.sink).catch(() => null); }
      const g = ctx.createGain();
      g.gain.value = Voice.gainOf(m.by);
      g.connect(ctx.destination);
      d = new VoxDec(ctx, g);
      this.decs.set(m.by, d);
    }
    d.push(m);
  },
  stopAll() {
    for (const e of this.encs.values()) e.close();
    for (const d of this.decs.values()) d.close();
    this.encs.clear(); this.decs.clear(); this.said = false;
  }
};

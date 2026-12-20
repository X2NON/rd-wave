'use strict';
/* Watch together (the PC app). One person hosts a room and picks a video; friends join with the room's code.

   The video: guests get it from the host's PC, sent straight between the two PCs (WebRTC) as the host's copy
   downloads, so they need no Real-Debrid of their own. A guest who has Real-Debrid can instead fetch the same
   release from their own account (through their sources, Torrentio's included), which spares the host's upload.

   The players stay together: whoever plays, pauses or skips does it for everyone; the host's position is the
   clock everyone follows; and when someone's copy falls behind, everyone waits for them.

   Finding each other goes through public MQTT brokers (several at once, in case one is unreachable), with every
   message encrypted by a key made from the room's code. The brokers only see noise on a topic that is a hash of
   the code. Once two PCs reach each other directly, the room talks over that connection instead. */

const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no O/0, I/1/L: easy to read out
const ROOM_BROKERS = CFG.roomBrokers || ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt', 'wss://test.mosquitto.org:8081/mqtt'];
const ROOM_ICE = CFG.roomIce || [
  { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] },
  { urls: ['stun:stun.miwifi.com:3478', 'stun:stun.chat.bilibili.com:3478'] }
];
const ROOM_CHUNK = 64 * 1024;
// The video goes to each guest over several connections side by side: networks that slow each connection down
// (common for UDP, and between countries) then give each one its own share.
const ROOM_LANES = CFG.roomLanes || 4;
const LANE_BLOCK = 256 * 1024;
const ROOM_SLOT = 2 ** 45;          // a piece of a coming episode: its position plus slot × this (a slot per queued episode)   // sent whole on one connection
const LANE_CAP = 2 << 20;        // queued per connection, at most
const SHARE_FWD = 0xFFFFFFFF;    // a piece one guest sends another through the host: starts with this (a NaN as an offset)
const ALT_SLOT = 255;            // a piece of another release: a guest who switched to a faster guest's copy

// ------------------------------------------------------------------ a small MQTT 3.1.1 client over WebSocket

class Mqtt {
  constructor(url, onMessage) {
    this.url = url;
    this.onMessage = onMessage;
    this.id = 'rdw' + Math.random().toString(36).slice(2, 12);
    this.topics = new Set();
    this.up = false;
    this.closed = false;
    this.pid = 0;
    this.tries = 0;
    this.buf = new Uint8Array(0);
    this.connect();
  }
  static utf(s) {
    const b = new TextEncoder().encode(s);
    const o = new Uint8Array(b.length + 2);
    o[0] = b.length >> 8; o[1] = b.length & 255; o.set(b, 2);
    return o;
  }
  static join(...parts) {
    const o = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let i = 0;
    for (const p of parts) { o.set(p, i); i += p.length; }
    return o;
  }
  static packet(first, body) {
    const len = [];
    let x = body.length;
    do { let d = x % 128; x = Math.floor(x / 128); if (x > 0) d |= 128; len.push(d); } while (x > 0);
    return Mqtt.join(Uint8Array.of(first, ...len), body);
  }
  connect() {
    if (this.closed) return;
    let ws;
    try { ws = new WebSocket(this.url, ['mqtt']); } catch (e) { this.retry(); return; }
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => ws.send(Mqtt.packet(0x10, Mqtt.join(Mqtt.utf('MQTT'), Uint8Array.of(4, 2, 0, 60), Mqtt.utf(this.id))));
    ws.onmessage = ev => { try { this.feed(new Uint8Array(ev.data)); } catch (e) { console.warn('mqtt', e); } };
    ws.onclose = () => { this.up = false; clearInterval(this.ping); if (this.ws === ws) this.retry(); };
    ws.onerror = () => { /* onclose follows */ };
  }
  retry() {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.connect(), Math.min(30e3, 1500 * Math.pow(2, this.tries++)));
  }
  feed(bytes) {
    this.buf = this.buf.length ? Mqtt.join(this.buf, bytes) : bytes;
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      let len = 0, mul = 1, i = 1, d;
      do {
        if (i >= b.length) return;
        d = b[i++]; len += (d & 127) * mul; mul *= 128;
      } while ((d & 128) && i < 5);
      if (b.length < i + len) return;
      const first = b[0], body = b.subarray(i, i + len);
      this.buf = b.subarray(i + len);
      const type = first >> 4;
      if (type === 2) {   // CONNACK
        if (body[1] !== 0) { this.ws.close(); continue; }
        this.up = true;
        this.tries = 0;
        this.topics.forEach(t => this.sendSub(t));
        clearInterval(this.ping);
        this.ping = setInterval(() => this.send(Uint8Array.of(0xc0, 0)), 30e3);
      } else if (type === 3) {   // PUBLISH
        const tl = (body[0] << 8) | body[1];
        const topic = new TextDecoder().decode(body.subarray(2, 2 + tl));
        const qos = (first >> 1) & 3;
        try { this.onMessage(topic, body.slice(2 + tl + (qos ? 2 : 0))); } catch (e) { console.error(e); }
      }
    }
  }
  send(p) { if (this.ws && this.ws.readyState === 1) this.ws.send(p); }
  sendSub(topic) {
    this.pid = this.pid % 65535 + 1;
    this.send(Mqtt.packet(0x82, Mqtt.join(Uint8Array.of(this.pid >> 8, this.pid & 255), Mqtt.utf(topic), Uint8Array.of(0))));
  }
  sub(topic) { this.topics.add(topic); if (this.up) this.sendSub(topic); }
  pub(topic, payload) { if (this.up) this.send(Mqtt.packet(0x30, Mqtt.join(Mqtt.utf(topic), payload))); }
  close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearInterval(this.ping);
    try { if (this.ws) { if (this.up) this.ws.send(Uint8Array.of(0xe0, 0)); this.ws.close(); } } catch (e) { /* already gone */ }
  }
}

/** The room's meeting place: every broker at once, messages sealed with the room code's key. */
class RoomSignal {
  async open(code, onMsg) {
    this.onMsg = onMsg;
    const te = new TextEncoder();
    const base = await crypto.subtle.importKey('raw', te.encode(code), 'PBKDF2', false, ['deriveKey']);
    this.key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: te.encode('rd-wave-room-1'), iterations: 120000, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode('rd-wave-room-topic|' + code)));
    this.topic = 'rdwave/r1/' + [...hash.slice(0, 16)].map(x => x.toString(16).padStart(2, '0')).join('');
    if (this.closed) return;
    this.conns = ROOM_BROKERS.map(u => { const c = new Mqtt(u, (t, p) => this.recv(p)); c.sub(this.topic); return c; });
  }
  up() { return (this.conns || []).filter(c => c.up).length; }
  async send(obj) {
    if (!this.key || !this.conns) return;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.key, new TextEncoder().encode(JSON.stringify(obj))));
    const p = Mqtt.join(iv, ct);
    (this.conns || []).forEach(c => c.pub(this.topic, p));
  }
  async recv(p) {
    if (!this.key || p.length < 29) return;
    let obj;
    try { obj = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: p.subarray(0, 12) }, this.key, p.subarray(12)))); } catch (e) { return; }
    if (this.onMsg) this.onMsg(obj, 'mqtt');
  }
  close() { this.closed = true; (this.conns || []).forEach(c => c.close()); this.conns = []; this.onMsg = null; }
}

// ------------------------------------------------------------------ a direct connection between two PCs

class RoomPeer {
  constructor(id, initiator, game, voice) {
    this.id = id;
    this.ctl = null;
    this.game = null;   // games' many small updates: unordered, and a late one is dropped rather than waited for
    this.data = null;
    this.cands = [];
    this.lanes = [];
    this.made = Date.now();
    const pc = this.pc = new RTCPeerConnection({ iceServers: ROOM_ICE });
    pc.onicecandidate = e => { if (!CFG.testNoDirect) Room.signal(id, { cand: e.candidate ? e.candidate.toJSON() : null }); };   // test copies: no direct connection
    pc.onconnectionstatechange = () => { Room.changed(); Room.rlog(Room.nameOf(id) + ': direct connection ' + pc.connectionState); };
    if (typeof Voice !== 'undefined') Voice.made(this, initiator, voice);   // host–guest: the voice lines, set up with it
    if (initiator) {
      this.wire(pc.createDataChannel('ctl', { ordered: true }));
      this.wire(pc.createDataChannel('data', { ordered: true }));
      if (game) this.wire(pc.createDataChannel('game', { ordered: false, maxPacketLifeTime: 300, priority: 'high' }));
      pc.createOffer().then(o => pc.setLocalDescription(o)).then(() => Room.signal(id, { sdp: pc.localDescription.toJSON() }))
        .catch(e => console.warn('room offer', e));
    } else pc.ondatachannel = e => this.wire(e.channel);
  }
  wire(ch) {
    ch.binaryType = 'arraybuffer';
    if (ch.label === 'ctl') {
      this.ctl = ch;
      ch.onmessage = e => { try { Room.receive(JSON.parse(e.data), 'dc'); } catch (x) { console.error(x); } };
    } else if (ch.label === 'game') {
      this.game = ch;
      ch.onmessage = e => { try { Room.receive(JSON.parse(e.data), 'dc'); } catch (x) { console.error(x); } };
    } else {
      this.data = ch;
      ch.bufferedAmountLowThreshold = LANE_CAP >> 2;
      ch.onmessage = e => Room.onData(e.data, this.id + ':0');
    }
    ch.onopen = ch.onclose = () => Room.changed();
  }
  get open() { return !!(this.ctl && this.ctl.readyState === 'open') && !['disconnected', 'failed', 'closed'].includes(this.pc.connectionState); }
  get failed() { return ['failed', 'closed'].includes(this.pc.connectionState); }
  /** A game's update, if it can go now; a stale one is worse than none. */
  sendFast(obj) {
    const ch = this.game && this.game.readyState === 'open' ? this.game : this.open ? this.ctl : null;
    if (!ch) return false;
    if (ch.bufferedAmount > 48e3) return true;   // backed up: skip this one, the next is newer anyway
    try { ch.send(JSON.stringify(obj)); return true; } catch (e) { return false; }
  }
  onSignal(m) {
    if (CFG.testNoDirect && m.cand) return;   // test copies: a network where no direct connection gets through
    return applySignal(this.pc, this.cands, m, sdp => Room.signal(this.id, { sdp }), pc => { if (typeof Voice !== 'undefined') Voice.beforeAnswer(pc); });
  }
  send(obj) {
    if (!this.open) return false;
    try { this.ctl.send(JSON.stringify(obj)); return true; } catch (e) { return false; }
  }
  /** The extra connections for the video (lane 0 is this connection's own data channel), from the side that sends. */
  keepLanes(n) {
    if (!this.data || this.data.readyState !== 'open') return;
    const now = Date.now();
    for (let i = 1; i < (n || ROOM_LANES); i++) {
      const l = this.lanes[i];
      if (l && (l.open || (!l.failed && now - l.made < 20e3))) continue;   // working, or still connecting
      if (l && l.tries >= 3 && now - l.made < 120e3) continue;              // keeps failing: again in a while
      if (l) l.close();
      const n = new RoomLane(this.id, i, true);
      n.tries = l && l.tries < 3 ? l.tries + 1 : 1;
      this.lanes[i] = n;
    }
  }
  onLane(m) {
    const i = m.lane | 0;
    if (i < 1 || i >= 8) return;
    let l = this.lanes[i];
    if (m.sdp && m.sdp.type === 'offer') { if (l) l.close(); l = this.lanes[i] = new RoomLane(this.id, i, false); }
    if (l) l.onSignal(m);
  }
  /** The open ways to send video to this guest. */
  paths() {
    const out = [];
    for (const l of this.lanes) if (l && l.ch && l.ch.readyState === 'open') out.push(l.ch);
    if (this.data && this.data.readyState === 'open' && !(out.length && Games.sim && Games.sim.ticks)) out.unshift(this.data);
    return out;
  }
  close() {
    for (const l of this.lanes) if (l) l.close();
    try { this.pc.close(); } catch (e) { /* gone */ }
  }
}

/** One more connection between host and guest, only for the video. Set up over the first connection. */
class RoomLane {
  constructor(peerId, i, initiator) {
    this.peerId = peerId;
    this.i = i;
    this.ch = null;
    this.cands = [];
    this.made = Date.now();
    this.tries = 0;
    const pc = this.pc = new RTCPeerConnection({ iceServers: ROOM_ICE });
    pc.onicecandidate = e => Room.laneSignal(peerId, { lane: i, cand: e.candidate ? e.candidate.toJSON() : null });
    if (initiator) {
      this.wire(pc.createDataChannel('lane', { ordered: true }));
      pc.createOffer().then(o => pc.setLocalDescription(o)).then(() => Room.laneSignal(peerId, { lane: i, sdp: pc.localDescription.toJSON() }))
        .catch(e => console.warn('room lane offer', e));
    } else pc.ondatachannel = e => this.wire(e.channel);
  }
  wire(ch) {
    ch.binaryType = 'arraybuffer';
    ch.bufferedAmountLowThreshold = LANE_CAP >> 2;
    ch.onmessage = e => Room.onData(e.data, this.peerId + ':' + this.i);
    this.ch = ch;
  }
  get open() { return !!(this.ch && this.ch.readyState === 'open'); }
  get failed() { return ['failed', 'closed'].includes(this.pc.connectionState); }
  onSignal(m) { return applySignal(this.pc, this.cands, m, sdp => Room.laneSignal(this.peerId, { lane: this.i, sdp })); }
  close() { try { this.pc.close(); } catch (e) { /* gone */ } }
}

async function applySignal(pc, pending, m, reply, before) {
  try {
    if (m.sdp) {
      await pc.setRemoteDescription(m.sdp);
      if (m.sdp.type === 'offer') {
        if (before) before(pc);
        await pc.setLocalDescription(await pc.createAnswer());
        reply(pc.localDescription.toJSON());
      }
      for (const c of pending.splice(0)) if (c) await pc.addIceCandidate(c).catch(() => null);
    } else if (m.cand) {
      if (!pc.remoteDescription) pending.push(m.cand);
      else await pc.addIceCandidate(m.cand).catch(() => null);
    }
  } catch (e) { console.warn('room signal', e); }
}

/** Sending a copy to one person: what they're missing (most needed first), of what is here.
    The host sends its copy to each guest. A guest who is ahead (help) sends theirs to someone slower, straight to
    them, or through the host's RD Wave when the two can't connect. The host's download fills in 16 MB stretches
    side by side, so it sends whatever is finished, not only the start. */
class RoomSender {
  constructor(mem, help) {
    this.mem = mem;
    this.help = help || null;   // a guest helping someone slower: {to}
    this.room = Room.s;
    this.gaps = [];
    this.onWay = [];   // {a, b, ch, mark, left}: sent, maybe not arrived yet when the guest last said what it's missing
    this.queued = new WeakMap();   // connection -> bytes handed to it so far
    this.gen = 0;
    this.sent = 0;
    this.counted = 0;
    this.speed = 0;
    this.stopped = false;
    this.fid = '';
    // test copies: a slow line to one guest, to try sharing between guests
    const t = CFG.testSlowTo;
    this.cap = !help && t && t.name === mem.name ? t.rate : 0;
    this.bucket = { tokens: 0, at: Date.now() };
    this.run();
  }
  /** f: a coming episode's slot (0: the room's video now). fid: which file the helper should send (its size). */
  want(gaps, f, fid) {
    f = f | 0;
    if (f !== (this.f | 0)) { this.f = f; this.onWay = []; }
    if (fid != null && String(fid) !== this.fid) { this.fid = String(fid); this.onWay = []; }
    this.gaps = Array.isArray(gaps) ? gaps.filter(g => Array.isArray(g) && g[1] > g[0]) : [];
    this.settle();
    this.gen++;
    if (this.wake) this.wake();
  }
  /** Sent data counts as on its way until it has left this end (not just been queued here) and had a few
      seconds to arrive and show up in the guest's list; or until its connection closed, so it goes again. */
  settle() {
    const now = Date.now();
    this.onWay = this.onWay.filter(x => {
      if (x.ch.readyState !== 'open') return false;
      if (!x.left && (this.queued.get(x.ch) || 0) - x.ch.bufferedAmount >= x.mark) x.left = now;
      return !x.left || now - x.left < 5000;
    });
  }
  /** The next stretch to send: in the guest's order of need, not already on its way, and finished here. */
  next(have) {
    for (const g of this.gaps) {
      let segs = [[g[0], g[1]]];
      for (const x of this.onWay) segs = Spans.cut(segs, x.a, x.b);
      for (const sg of segs) { const hit = Spans.firstIn(have, sg[0], sg[1]); if (hit) return hit; }
    }
    return null;
  }
  rate() {
    const d = this.sent - this.counted;
    this.counted = this.sent;
    this.speed = this.speed ? this.speed * 0.55 + d * 0.45 : d;
    if (this.speed < 2048) this.speed = 0;
    return Math.round(this.speed);
  }
  nap(ms) { return new Promise(r => { this.wake = r; setTimeout(r, ms); }); }
  stop() { this.stopped = true; if (this.wake) this.wake(); }
  /** What to send from: {path, ranges, slot}. */
  source(s) {
    if (this.help) {
      const c = Room.myCopy(s);
      return c && c.fid === this.fid ? c : null;
    }
    const v = s.video;
    // the room's video, or (once the guest has all of it) the coming episode it asked for
    const q = this.f ? (s.queue || []).find(x => x.n === this.f && x.state === 'ready' && x.path) : null;
    const path = this.f ? q && q.path : v && v.path;
    return path ? { path, ranges: this.f ? (q.ranges || []) : (s.ranges || []), slot: this.f | 0 } : null;
  }
  /** Which connections to send on: straight to them, or (a helper who can't reach them) through the host. */
  way(s) {
    const p = s.peers.get(this.mem.id);
    const direct = p && p.open ? p.paths() : [];
    if (direct.length || !this.help) return { chs: direct, via: 'direct' };
    const no = Room.noOf(s, this.mem.id);
    const hp = s.peers.get(s.hostId);
    if (s.roster && s.roster.fwd && no != null && hp && hp.open) return { chs: hp.paths(), via: 'host', no };
    return { chs: [], via: 'none' };
  }
  /** Through the host: what it can pass on. Cut back when it says it's dropping pieces, raised again while it isn't. */
  ease() {
    const now = Date.now();
    if (now - (this.easedAt || 0) < 400) return;
    this.easedAt = now;
    this.hostCap = Math.max(256 << 10, (this.hostCap || this.speed || (4 << 20)) * 0.7);
  }
  async gate(n, via) {
    if (this.help && via === 'host' && this.hostCap) {
      const now = Date.now();
      if (now - (this.easedAt || 0) > 1000) {   // a second without complaint: a little faster
        this.hostCap *= 1 + 0.08 * Math.min(5, (now - Math.max(this.easedAt || 0, this.grewAt || 0)) / 1000);
        this.grewAt = now;
        if (this.hostCap > (200 << 20)) this.hostCap = 0;
      }
      if (this.hostCap) {
        const b = this.hostBucket || (this.hostBucket = { tokens: 0, at: now });
        b.tokens = Math.min(this.hostCap / 4, b.tokens + (now - b.at) / 1000 * this.hostCap);
        b.at = now;
        b.tokens -= n;
        if (b.tokens < 0) await sleep(-b.tokens / this.hostCap * 1000);
      }
    }
    if (this.help) return Share.take(n);
    if (!this.cap) return;
    const b = this.bucket, now = Date.now();
    b.tokens = Math.min(this.cap, b.tokens + (now - b.at) / 1000 * this.cap);
    b.at = now;
    b.tokens -= n;
    if (b.tokens < 0) await sleep(-b.tokens / this.cap * 1000);
  }
  async run() {
    while (!this.stopped) {
      const s = Room.s;
      if (s !== this.room) return;
      this.settle();
      const src = this.source(s);
      const w = src ? this.way(s) : null;
      this.via = w ? w.via : this.via;
      const seg = w && w.chs.length ? this.next(src.ranges || []) : null;
      if (!seg) { await this.nap(400); continue; }
      const gen = this.gen;
      const off = seg[0];
      const len = Math.min(2 << 20, seg[1] - seg[0]);
      let buf;
      try {
        const r = await fetch('/pc/room/read?path=' + enc(src.path) + '&off=' + off + '&len=' + len + '&k=' + enc(Host.key));
        if (!r.ok) throw new Error('read ' + r.status);
        buf = await r.arrayBuffer();
      } catch (e) { await this.nap(1000); continue; }
      if (!buf.byteLength) { await this.nap(400); continue; }
      // in blocks, each whole on whichever connection has the least waiting to go
      for (let i = 0; i < buf.byteLength;) {
        if (this.gen !== gen || this.stopped) break;   // the guest's needs changed: pick again
        const way = this.way(s);
        const paths = way.chs;
        if (!paths.length) break;
        let ch = paths[0];
        for (const c of paths) if (c.bufferedAmount < ch.bufferedAmount) ch = c;
        if (ch.bufferedAmount > LANE_CAP) { await this.drained(paths); continue; }
        const end = Math.min(buf.byteLength, i + LANE_BLOCK);
        await this.gate(end - i, way.via);
        if (this.stopped) break;   // (a change in what they need waits for the next block: this one is paid for)
        const fwd = way.via === 'host';
        const H = fwd ? 16 : 8;
        let j = i;
        try {
          while (j < end) {
            const n = Math.min(ROOM_CHUNK, end - j);
            const msg = new Uint8Array(H + n);
            const dv = new DataView(msg.buffer);
            if (fwd) { dv.setUint32(0, SHARE_FWD); dv.setUint8(4, way.no); dv.setUint8(5, src.slot); dv.setFloat64(8, off + j); }
            else dv.setFloat64(0, src.slot * ROOM_SLOT + off + j);
            msg.set(new Uint8Array(buf, j, n), H);
            ch.send(msg);
            this.queued.set(ch, (this.queued.get(ch) || 0) + msg.byteLength);
            j += n;
          }
        } catch (e) { /* that connection just closed */ }
        if (j > i) {
          this.onWay.push({ a: off + i, b: off + j, ch, mark: this.queued.get(ch) || 0, left: 0 });
          this.sent += j - i;
        }
        if (j < end) break;
        i = end;
      }
    }
  }
  /** Until one of the connections has room again (a moment at most). */
  drained(paths) {
    return new Promise(r => {
      const done = () => { clearTimeout(t); paths.forEach(c => c.removeEventListener('bufferedamountlow', done)); r(); };
      const t = setTimeout(done, 300);
      paths.forEach(c => c.addEventListener('bufferedamountlow', done));
    });
  }
}

/** How much of this device's upload helping others may use: the first seconds of sending go unlimited to see what
    the line can do; after that, the share set in Settings → Watch together (70% unless changed). Measured again every few
    minutes, and sooner when the limit is what holds the sending back. */
const Share = {
  sent: 0, peak: 0, probePeak: 0, probeUntil: 0, nextProbe: 0, tokens: 0, at: 0, atCap: 0, busy: 0,
  pct() { const v = Settings.shareCap != null ? Number(Settings.shareCap) : 70; return Math.max(30, Math.min(100, v || 70)) / 100; },
  limit() { return Date.now() < this.probeUntil || !this.peak || this.pct() >= 1 ? 0 : this.peak * this.pct(); },
  /** Once a second, while helping someone. */
  tick(active) {
    const now = Date.now();
    const rate = this.sent;
    this.sent = 0;
    if (!active) return;
    if (now < this.probeUntil) { this.probePeak = Math.max(this.probePeak, rate); return; }
    if (this.probeUntil && this.probePeak) { this.peak = this.probePeak; this.probePeak = 0; this.probeUntil = 0; Room.rlog('helping others: upload measured at ' + fmtSpeed(this.peak) + ', sending at most ' + fmtSpeed(this.limit())); }
    const lim = this.limit();
    this.atCap = lim && rate >= lim * 0.92 ? this.atCap + 1 : 0;
    if (now >= this.nextProbe || this.atCap >= 8) {   // the limit is what holds it back: maybe the line can do more now
      this.probeUntil = now + 10e3;
      this.nextProbe = now + 300e3;
      this.probePeak = 0;
      this.atCap = 0;
    }
  },
  async take(n) {
    this.sent += n;
    const lim = this.limit();
    if (!lim) return;
    const now = Date.now();
    this.tokens = Math.min(lim / 2, this.tokens + (now - (this.at || now)) / 1000 * lim);
    this.at = now;
    this.tokens -= n;
    if (this.tokens < 0) await sleep(-this.tokens / lim * 1000);
  }
};

// ------------------------------------------------------------------ byte ranges ([from, to) pairs, sorted)

const Spans = {
  add(list, a, b) {
    if (b <= a) return list;
    const out = [];
    let na = a, nb = b, placed = false;
    for (const x of list) {
      if (x[1] < na) out.push(x);
      else if (x[0] > nb) { if (!placed) { out.push([na, nb]); placed = true; } out.push(x); }
      else { na = Math.min(na, x[0]); nb = Math.max(nb, x[1]); }
    }
    if (!placed) out.push([na, nb]);
    return out;
  },
  total(list) { return list.reduce((t, x) => t + x[1] - x[0], 0); },
  /** The end of the run that includes pos (pos itself when pos isn't there). */
  end(list, pos) { for (const x of list) if (x[0] <= pos && pos < x[1]) return x[1]; return pos; },
  /** list without [a, b). */
  cut(list, a, b) {
    const out = [];
    for (const x of list) {
      if (x[1] <= a || x[0] >= b) out.push(x);
      else { if (x[0] < a) out.push([x[0], a]); if (x[1] > b) out.push([b, x[1]]); }
    }
    return out;
  },
  /** The first stretch of list inside [a, b). */
  firstIn(list, a, b) {
    for (const x of list) { const lo = Math.max(x[0], a), hi = Math.min(x[1], b); if (lo < hi) return [lo, hi]; }
    return null;
  },
  /** What list lacks of [a, b). */
  missing(list, a, b) { return b > a ? list.reduce((segs, x) => this.cut(segs, x[0], x[1]), [[a, b]]) : []; },
  /** The first missing byte at or after pos; -1 when everything from pos on is here. */
  gap(list, pos, size) {
    let p = pos;
    for (const x of list) { if (x[1] <= p) continue; if (x[0] > p) return p; p = x[1]; }
    return p < size ? p : -1;
  }
};

// ------------------------------------------------------------------ the room

const Room = {
  s: null,

  name() { return String(Store.get('wave.roomName', '') || '').trim().slice(0, 24); },
  hosting() { return !!(this.s && this.s.host); },
  members() { return this.s ? (this.s.host ? this.s.members.size + 1 : ((this.s.roster && this.s.roster.members) || []).length) : 0; },

  /** This RD Wave's own id, kept across rooms: someone who leaves and comes back (or whose app restarted) is the
      same person to the host, not a second copy of them. */
  device() {
    let d = Store.get('wave.deviceId', '');
    if (!/^[a-z0-9]{12}$/.test(d)) { d = [...crypto.getRandomValues(new Uint8Array(12))].map(x => 'abcdefghijklmnopqrstuvwxyz0123456789'[x % 36]).join(''); Store.set('wave.deviceId', d); }
    return d;
  },

  newCode() {
    const r = crypto.getRandomValues(new Uint8Array(6));
    return [...r].map(x => ROOM_ALPHABET[x % ROOM_ALPHABET.length]).join('');
  },
  normal(code) { return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); },
  pretty(code) { return code.slice(0, 3) + ' ' + code.slice(3); },
  defaultMode() {
    const saved = Store.get('wave.roomMode', null);
    if (saved === 'relay') return 'relay';
    if (saved === 'torrent' && Torrent.available()) return 'torrent';
    return RD.hasAuth() && Addons.list.length ? 'own' : 'relay';
  },

  fresh(code, host) {
    const id = 'u' + Math.random().toString(36).slice(2, 10);
    return {
      code, host, id,
      name: this.name() || (host ? 'Host' : 'Guest'),
      hostId: host ? id : null,
      hostName: host ? this.name() : '',
      status: host ? 'in' : 'looking',
      sig: new RoomSignal(),
      members: new Map(),   // host: the guests, by id
      peers: new Map(),     // host: one per guest; guest: the host's
      roster: null,         // guest: the host's latest word on the room
      video: null,          // what's on: name, size, title, label, ctx, hash, binge, q, duration (the host also has path)
      phase: 'lobby',       // lobby, starting, playing
      play: { t: 0, paused: true },
      lastT: 0,
      seen: new Map(),
      mine: { open: false, ready: false, waiting: false, t: 0, len: 0, paused: true },
      mode: host ? 'host' : this.defaultMode(),
      queue: [],            // host: the coming episodes, fetched ahead ({ n, title, label, ctx, src, path, name, size, state, ranges })
      qn: 0,
      preN: host ? Store.get('wave.roomPreload', 2) : 0,   // host: how many to have ready
      pre: null,            // guest: the coming episode being filled ahead now
      preDone: {},          // guest: coming episodes already whole here (name|size)
      keepPanel: null,      // the panel beside the player, to open again beside the next episode
      rtt: 300,
      lastHost: Date.now(),
      n: 0
    };
  },

  async host() {
    if (!this.supported()) throw new Error('Watching together works in the RD Wave app on a PC or an Android phone.');
    this.leave();
    const s = this.s = this.fresh(this.newCode(), true);
    setTimeout(() => { Side.meColor(); Games.here(); }, 0);
    this.keepAwake(true);
    this.changed();
    await s.sig.open(s.code, (m, via) => this.receive(m, via));
    this.loop(s);
  },

  async join(raw) {
    if (!this.supported()) throw new Error('Watching together works in the RD Wave app on a PC or an Android phone.');
    const code = this.normal(raw);
    if (code.length !== 6 || [...code].some(c => !ROOM_ALPHABET.includes(c))) throw new Error('A room code is 6 letters and numbers, like K7Q M2P.');
    this.leave();
    const s = this.s = this.fresh(code, false);
    setTimeout(() => { Side.meColor(); Games.here(); }, 0);
    this.keepAwake(true);
    this.changed();
    await s.sig.open(code, (m, via) => this.receive(m, via));
    this.loop(s);
  },

  /** The PC app, or the Android app (which answers the same room requests and takes the pieces over its bridge). */
  supported() { return Host.kind === 'pc' || !!(Host.android && Host.android.roomWrite); },
  /** The phone keeps the room going with the screen off. */
  keepAwake(on) { if (Host.android && Host.android.roomActive) { try { Host.android.roomActive(!!on); } catch (e) { /* older app */ } } },

  /** Gets a room's video onto this device. The phone downloads from the file's own address, so a Real-Debrid
      file link is unrestricted first (the PC app does that itself). */
  async fetchHere(p) {
    if (Host.kind === 'android' && p.link && !p.url) {
      const u = await RD.call('POST', '/unrestrict/link', { link: p.link });
      p = Object.assign({}, p, { url: u.download, name: p.name || u.filename || '' });
    }
    return Host.pc('room/fetch', p);
  },

  leave() {
    const s = this.s;
    if (!s) return;
    this.s = null;
    this.keepAwake(false);
    if (Host.kind === 'pc') Host.pc('room/hasnext', { on: 0 }).catch(() => null);
    Side.clear();
    Side.setQuiet(false);   // it was that room's
    if (Side.on) Host.pc('room/panel', { on: 0 }).catch(() => null);
    const bye = s.host ? { type: 'closed' } : { type: 'bye', to: s.hostId };
    bye.from = s.id;
    bye.mid = Math.random().toString(36).slice(2);
    s.peers.forEach(p => p.send(bye));
    s.sig.send(bye).catch(() => null);
    setTimeout(() => { s.sig.close(); s.peers.forEach(p => p.close()); }, 500);   // let the goodbye go out first
    clearTimeout(s.timer);
    s.members.forEach(m => { if (m.sender) m.sender.stop(); });
    if (typeof Voice !== 'undefined') Voice.leave();
    if (typeof Tunes !== 'undefined') Tunes.reset();
    if (s.mine.open) Host.pc('room/cmd', { cmd: 'close' }).catch(() => null);
    this.dropTorrent(s);
    if (!s.host) Host.pc('room/leave').catch(() => null);
    this.changed();
  },

  loop(s) {
    if (typeof Sfx !== 'undefined') setTimeout(() => Sfx.preload(), 3000);   // the soundboard ready before anyone presses it
    const tick = async () => {
      if (this.s !== s) return;
      s.n++;
      try { await (s.host ? this.hostTick(s) : this.guestTick(s)); } catch (e) { console.warn('room', e); }
      try { if (this.s === s && typeof Voice !== 'undefined') Voice.tick(s); } catch (e) { console.warn('voice', e); }
      try { if (this.s === s && typeof Party !== 'undefined') Party.tick(s); } catch (e) { console.warn('party', e); }
      try { if (this.s === s && s.host && typeof Tunes !== 'undefined') Tunes.hostTick(s); } catch (e) { console.warn('music', e); }
      if (this.s === s) s.timer = setTimeout(tick, 1000);
    };
    s.timer = setTimeout(tick, 100);
  },

  // ---------------------------------------------------------------- messages

  stamp(m) {
    m.from = this.s.id;
    m.mid = Math.random().toString(36).slice(2, 12);
    m.seq = this.s.seqN = (this.s.seqN || 0) + 1;
    if (this.s.host) m.ht = Date.now();   // the host's clock, so guests can tell how old a position is
    return m;
  },
  /** A line in RD Wave's log about the room, so a room that didn't stay together can be looked into afterwards. */
  rlog(text) { if (Host.kind !== 'web') Host.pc('room/log', { text: String(text).slice(0, 300) }).catch(() => null); },
  nameOf(id) {
    const s = this.s;
    if (!s) return 'someone';
    if (id === s.hostId) return s.hostName || 'the host';
    const m = s.members && s.members.get(id);
    if (m) return m.name;
    const r = s.roster && (s.roster.members || []).find(x => x.id === id);   // a guest, to another guest
    return r ? r.name : 'someone';
  },
  /** Closes this device's room player on the room's say (not something the viewer did). */
  closeMine(s) { s.closingMine = Date.now(); return Host.pc('room/cmd', { cmd: 'close' }).catch(() => null); },
  mqtt(m) { if (this.s) this.s.sig.send(this.stamp(m)).catch(e => console.warn('room send', e)); },
  signal(to, payload) { this.mqtt(Object.assign({ type: 'sig', to }, payload)); },
  /** Setting up the extra video connections: over the first connection (the meeting place if need be). */
  laneSignal(id, payload) {
    const s = this.s;
    if (!s) return;
    const m = Object.assign({ type: 'lane' }, payload);
    if (s.host) this.sendTo(id, m);
    else if (id === s.hostId) this.sendHost(m);
    else this.sendPeer(id, m);
  },

  /** Host: to one guest, directly when connected, else through the meeting place. */
  sendTo(id, m) {
    const s = this.s;
    if (!s) return;
    m.to = id;
    this.stamp(m);
    const p = s.peers.get(id);
    if (!p || !p.send(m) || m.type === 'soc') s.sig.send(m).catch(() => null);   // a game hand: both ways too, the first copy wins
  },
  /** Host: to every guest (but one), each the quickest way. */
  toAll(m, except) {
    const s = this.s;
    if (!s || !s.host) return;
    this.stamp(m);
    let slow = false;
    for (const mem of s.members.values()) {
      if (mem.id === except) continue;
      const p = s.peers.get(mem.id);
      if (!p || !p.send(m)) slow = true;
    }
    if (m.type === 'cmd' || m.type === 'start' || m.type === 'closed' || (m.type === 'roster' && s.n % 3 === 0)) slow = true;
    // chat, reactions and drawings also go the relay way: on the direct connection they queue behind the video
    // (megabytes of it on a home upload), which held them up for half a minute or more. Each guest keeps the first copy.
    // turn-based games the same: a move held up behind the video looked like a game that wouldn't go on
    // (the music's regular repeat: the relay only now and then; voice packets only for whoever has no direct connection)
    if (m.type === 'soc' && m.k !== 'vox' && ((m.k !== 'game' && m.k !== 'music') || m.relay !== false)) slow = true;
    if (slow) s.sig.send(Object.assign({}, m, except ? { not: except } : {})).catch(() => null);
  },
  /** Guest: to the host. */
  sendHost(m) {
    const s = this.s;
    if (!s || !s.hostId) return;
    m.to = s.hostId;
    this.stamp(m);
    const p = s.peers.get(s.hostId);
    if (!p || !p.send(m) || m.type === 'ev' || m.type === 'next' || m.type === 'soc') s.sig.send(m).catch(() => null);   // chat and drawings: both ways, the first wins
  },

  // ---------------------------------------------------------------- chat, reactions and games (games.js)

  /** Chat or a reaction from this device: everyone in the room sees it (guests' go through the host). */
  social(m) {
    const s = this.s;
    if (!s) return;
    if (m.k === 'chat' && typeof Party !== 'undefined' && Party.chatCommand(s, m.text)) return;   // /break, /back, /quiet
    if (Side.quiet && this.LOUD.includes(m.k)) {   // quiet mode: for everyone, the host too
      const t = 'Quiet mode is on: no effects or soundboard';
      if (s.mine && s.mine.open) this.cmdMine('note', 0, t); else toast(t + '.');
      return;
    }
    m.type = 'soc';
    m.by = s.id;
    m.who = s.name;
    if (s.host) this.toAll(m);
    else this.sendHost(m);
    this.gotSoc(s, Object.assign({}, m, { by: s.id }));
  },
  /** Host: a game's news for everyone; fast ones only over direct connections. */
  socAll(m, fast) {
    const s = this.s;
    if (!s || !s.host) return;
    m.type = 'soc';
    if (!fast) { this.toAll(m); return; }
    this.stamp(m);
    let slow = false;
    for (const mem of s.members.values()) { const p = s.peers.get(mem.id); if (!p || !p.sendFast(m)) slow = true; }
    // no direct connection (some networks block it): every third update through the relay, smoothed on arrival
    if (slow && (this.slowN = (this.slowN || 0) + 1) % 3 === 0) s.sig.send(m).catch(() => null);
  },
  socTo(id, m) { m.type = 'soc'; this.sendTo(id, m); },
  /** What quiet mode stops: reactions (the effects over the video) and the soundboard. */
  LOUD: ['react', 'sfx'],
  /** Host: quiet mode on or off for the whole room. The host stops passing them on (so it holds for guests on an older
      RD Wave too), and everyone's app stops offering them. */
  setQuiet(on) {
    const s = this.s;
    if (!s || !s.host || !!s.quiet === !!on) return;
    s.quiet = !!on;
    Side.setQuiet(s.quiet);
    this.rlog('quiet mode ' + (on ? 'on' : 'off'));
    this.toAll({ type: 'roster', roster: this.roster(s) });
    this.note(on ? s.name + ' turned on quiet mode: no effects or soundboard.' : s.name + ' turned quiet mode off.');
    this.command(s, 'note', 0, on ? 'Quiet mode is on' : 'Quiet mode is off').catch(() => null);
    this.changed();
  },
  /** Host: a line in everyone's chat ("Ana started Chess."). */
  note(text) {
    const s = this.s;
    if (!s || !s.host) return;
    this.toAll({ type: 'soc', k: 'note', text });
    this.gotSoc(s, { k: 'note', text });
  },
  gotSoc(s, m) {
    if (m.k === 'game') { Games.client(m); return; }
    if (m.k === 'music') { if (typeof Tunes !== 'undefined' && !s.host) Tunes.got(m); return; }
    if (m.k === 'vox') { if (typeof VoiceRelay !== 'undefined') VoiceRelay.got(s, m); return; }
    if (m.k === 'vote') { if (s.host && typeof Party !== 'undefined') Party.gotVote(s, m); return; }
    if (m.k === 'note') { Side.add({ note: String(m.text || '').slice(0, 160) }); return; }
    if (Side.quiet && this.LOUD.includes(m.k)) return;   // one that was already on its way
    const mine = m.by === s.id;
    const who = mine ? s.name : String(m.who || 'Someone').slice(0, 24);
    const color = personColor(m.by);
    if (m.k === 'draw') {   // a line drawn over the video; yours is already on your screen
      const fromHost = s.host ? m.by === s.id : m.by === s.hostId;
      if (!mine && typeof m.d === 'string') Host.pc('room/social', { kind: 'draw', what: m.d.slice(0, 4000), name: who, text: (fromHost ? 'h:' : 'g:') + m.by, mine: 0, color }).catch(() => null);
      return;
    }
    if (m.k === 'chat') {
      const text = String(m.text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      if (!text) return;
      Side.add({ who, text, color, mine });
      Host.pc('room/social', { kind: 'chat', name: who, text, mine: mine ? 1 : 0, color }).then(r => { if (!mine && r && r.open === false) toast(who + ': ' + text); }).catch(() => null);
    } else if (m.k === 'react' && REACT_GLYPH[m.what]) {
      Side.add({ who, react: m.what, color, mine });
      Host.pc('room/social', { kind: 'react', what: m.what, name: who, mine: mine ? 1 : 0, color }).catch(() => null);
    } else if (m.k === 'talk' && typeof Voice !== 'undefined') {
      Voice.heard(s, m, who, color);
    } else if (m.k === 'sfx' && typeof SFX_BY !== 'undefined' && SFX_BY[m.what]) {
      Sfx.play(m.what, m.by).then(ok => { if (ok) { Side.add({ who, sfx: m.what, color, mine }); Side.sfxLit(m.what, color); } });
    }
  },

  receive(m, via) {
    const s = this.s;
    if (!s || !m || m.from === s.id) return;
    if (m.to && m.to !== s.id) return;
    if (m.not && m.not === s.id) return;
    if (m.mid) {
      if (s.seen.has(m.mid)) return;
      s.seen.set(m.mid, 1);
      if (s.seen.size > 800) s.seen.delete(s.seen.keys().next().value);
    }
    m.via = via === 'mqtt' ? 'relay' : 'direct';
    if (m.seq && !s.host && m.from === s.hostId && (m.type === 'roster' || m.type === 'cmd' || m.type === 'start')) {
      if (m.seq <= (s.hostSeq || 0)) return;   // older than what the host already said (it came the slow way)
      s.hostSeq = m.seq;
    }
    if (m.seq && s.host && m.type === 'ev') {
      const mem = s.members.get(m.from);
      if (mem) { if (m.seq <= (mem.evSeq || 0)) return; mem.evSeq = m.seq; }
    }
    if (s.host) this.hostGot(s, m);
    else this.guestGot(s, m, via);
  },

  hostGot(s, m) {
    if (m.type === 'hello') return this.onHello(s, m);
    if (m.type === 'sig') { const p = s.peers.get(m.from); if (p) p.onSignal(m); return; }
    if (m.type === 'lane') { const p = s.peers.get(m.from); if (p) p.onLane(m); return; }
    const mem = s.members.get(m.from);
    if (m.type === 'bye') { if (mem) this.drop(s, mem, mem.name + ' left the room.'); return; }
    if (!mem) { if (m.type === 'stats') this.mqtt({ type: 'who', to: m.from }); return; }   // after a restart of ours: say hello again
    mem.seen = Date.now();
    if (m.type === 'soc') {
      m.by = mem.id;
      m.who = mem.name;
      if (m.k === 'game') { Games.hostOp(mem.id, m); return; }
      if (m.k === 'music') { if (typeof Tunes !== 'undefined') Tunes.hostOp(mem.id, m); return; }
      if (m.k === 'vote') { if (typeof Party !== 'undefined') Party.gotVote(s, m); return; }   // only the host counts them
      if (s.quiet && this.LOUD.includes(m.k)) return;   // quiet mode: not passed on to anyone
      if (m.k !== 'chat' && m.k !== 'react' && m.k !== 'draw' && m.k !== 'sfx' && m.k !== 'talk' && m.k !== 'vox') return;
      // passed on to the other guests: without the guest's "to the host" address, or every other guest drops it as not theirs
      const fwd = Object.assign({}, m);
      delete fwd.to; delete fwd.not; delete fwd.via;
      this.toAll(fwd, mem.id);
      this.gotSoc(s, m);
      return;
    }
    switch (m.type) {
      case 'stats': {
        const st = m.stats || {};
        if (st.waiting && !(mem.stats && mem.stats.waiting)) mem.waitSince = Date.now();
        if (!st.waiting) mem.waitSince = 0;
        mem.stats = st;
        mem.mode = st.mode || mem.mode;
        break;
      }
      case 'want': if (!mem.sender) mem.sender = new RoomSender(mem); mem.sender.want(m.gaps, m.f); break;
      case 'next': this.nextEp(s, mem.name); break;
      case 'ev': this.hostEvent(s, mem, m); break;
      case 'ping': this.sendTo(mem.id, { type: 'pong', at: m.at, w: m.w }); break;
      case 'name': mem.name = String(m.name || mem.name).slice(0, 24); break;
    }
    this.changed();
  },

  onHello(s, m) {
    let mem = s.members.get(m.from);
    let back = false;
    const dev = /^[a-z0-9]{12}$/.test(m.dev || '') ? m.dev : '';
    if (!mem && dev) {   // the same device again (left and came back, or its app restarted): the old copy goes
      for (const old of [...s.members.values()]) if (old.dev === dev) { back = true; this.rlog(old.name + ' rejoined'); this.drop(s, old, null); }
    }
    if (!mem) {
      if (s.members.size >= 7) { this.mqtt({ type: 'full', to: m.from }); return; }
      mem = { id: m.from, name: String(m.name || 'Guest').slice(0, 24), mode: 'relay', stats: {}, seen: Date.now(), joined: Date.now(), no: s.nextNo = (s.nextNo || 0) % 250 + 1 };
      // a voice line of its own on everyone else's connection (1 is the host's)
      const used = new Set([...s.members.values()].map(x => x.vslot));
      for (let v = 2; v < 9; v++) if (!used.has(v)) { mem.vslot = v; break; }
      mem.dev = dev;
      s.members.set(m.from, mem);
      toast(mem.name + (back ? ' is back in the room.' : ' joined the room.'), false, 'trophy');
    }
    if (m.v && mem.v !== m.v) {
      mem.v = String(m.v).slice(0, 12);
      this.rlog(mem.name + ' runs RD Wave ' + mem.v + (m.p === 'android' ? ' (Android)' : ''));
      const mine = CFG.version || '';   // compared only between the same kind of device: a phone's 1.x isn't older than a PC's 3.x
      if (mine && m.p === Host.kind && typeof Updates !== 'undefined' && Updates.newer(mine, mem.v)) toast(mem.name + ' has an older RD Wave (' + mem.v + '). Ask them to update in Settings → About.', true);
    }
    mem.seen = Date.now();
    this.mqtt({ type: 'welcome', to: m.from, name: s.name });
    const p = s.peers.get(m.from);
    if (!p || p.failed || (!p.open && Date.now() - p.made > 15e3)) {
      if (p) p.close();
      s.peers.set(m.from, new RoomPeer(m.from, true, !!m.g, true));
    }
    this.sendTo(mem.id, { type: 'roster', roster: this.roster(s) });
    this.changed();
  },

  drop(s, mem, note) {
    s.members.delete(mem.id);
    Games.left(mem.id);
    if (mem.sender) mem.sender.stop();
    if (typeof Voice !== 'undefined') Voice.dropPeer(mem.id);
    const p = s.peers.get(mem.id);
    if (p) { p.close(); s.peers.delete(mem.id); }
    if (note) toast(note);
    this.changed();
  },

  guestGot(s, m, via) {
    if (!s.hostId) {
      if (m.type === 'beacon') { this.mqtt({ type: 'hello', to: m.from, name: s.name, rd: RD.hasAuth(), g: 1, v: CFG.version || '', p: Host.kind, dev: this.device() }); return; }
      if (m.to !== s.id) return;   // another guest's business
      // the first word addressed to us comes from the room's host (only the code's holders can write here)
      s.hostId = m.from;
      s.hostName = String(m.name || s.hostName || 'the host').slice(0, 24);
      s.status = 'in';
      Sound.play('trophy');
    }
    if (m.from !== s.hostId) { this.peerGot(s, m); return; }   // other guests: only to help each other with the video
    s.lastHost = Date.now();
    switch (m.type) {
      case 'beacon': return;
      case 'welcome': if (m.name) s.hostName = String(m.name).slice(0, 24); break;
      case 'full': toast('That room is full (8 people).', true); this.leave(); return;
      case 'who': this.mqtt({ type: 'hello', to: m.from, name: s.name, rd: RD.hasAuth(), g: 1, v: CFG.version || '', p: Host.kind, dev: this.device() }); return;
      case 'sig': {
        let p = s.peers.get(m.from);
        if (m.sdp && m.sdp.type === 'offer') { if (p) p.close(); p = new RoomPeer(m.from, false); s.peers.set(m.from, p); }
        if (p) p.onSignal(m);
        return;
      }
      case 'lane': { const p = s.peers.get(m.from); if (p) p.onLane(m); return; }
      case 'closed':
        toast((s.hostName || 'The host') + ' closed the room.');
        this.leave();
        return;
      case 'roster': this.onRoster(s, m.roster); break;
      case 'start': s.selfClosed = false; this.openMine(s); break;
      case 'cmd': this.onCmd(s, m); break;
      case 'soc': this.gotSoc(s, m); return;
      case 'ease':   // the host couldn't pass on all we send someone through it: slower for a while
        if (s.help) for (const hp of s.help.values()) if (hp.sender && this.noOf(s, hp.to) === m.no) hp.sender.ease();
        return;
      case 'nextfail': if (this.nextId) Next.say(this.nextId, String(m.text || '').slice(0, 200), true); break;
      case 'pong': {
        s.rtt = Math.max(20, Math.min(3000, performance.now() - m.at));
        // how far the host's clock is from ours, from the quickest of the last pings (the least held up)
        if (m.ht && m.w) {
          const rtt = Date.now() - m.w;
          s.clk = (s.clk || []).concat({ rtt, off: m.ht - (m.w + rtt / 2) }).slice(-12);
          s.off = s.clk.reduce((a, b) => b.rtt < a.rtt ? b : a).off;
        }
        break;
      }
    }
    this.changed();
  },

  /** Guest: another guest, setting up a connection to send us pieces, or asking us for some. */
  peerGot(s, m) {
    if (!s.roster || !(s.roster.members || []).some(x => x.id === m.from)) return;
    switch (m.type) {
      case 'sig': {
        let p = s.peers.get(m.from);
        if (m.sdp && m.sdp.type === 'offer') {
          if (CFG.testNoMesh) return;   // test copies: as if the two couldn't reach each other
          if (p) p.close();
          p = new RoomPeer(m.from, false);
          s.peers.set(m.from, p);
        }
        if (p) p.onSignal(m);
        return;
      }
      case 'lane': { const p = s.peers.get(m.from); if (p) p.onLane(m); return; }
      case 'want': {
        const hp = s.help && s.help.get(m.from);
        if (!hp) return;   // only people the host paired us with
        if (!hp.sender) hp.sender = new RoomSender({ id: m.from }, hp);
        hp.sender.want(m.gaps, 0, m.fid);
        return;
      }
    }
  },
  /** Guest: to another guest, directly when connected, else through the meeting place. */
  sendPeer(id, m) {
    const s = this.s;
    if (!s) return;
    m.to = id;
    this.stamp(m);
    const p = s.peers.get(id);
    if (!p || !p.send(m)) s.sig.send(m).catch(() => null);
  },

  // ---------------------------------------------------------------- host

  async hostTick(s) {
    if (s.n % 4 === 1) this.mqtt({ type: 'beacon', name: s.name });
    const v = s.video;
    if (v && v.path) {
      const a = await Host.pc('room/avail', { path: v.path }).catch(() => null);
      if (a) { s.avail = a.avail; s.ranges = a.ranges || []; s.copy = { down: a.speed, have: a.have, size: a.size }; }
      if (!v.duration && a && a.avail >= (1 << 20) && s.n % 2 === 0) {
        const d = await Host.pc('room/duration', { path: v.path }).catch(() => null);
        if (d && d.duration > 0) v.duration = d.duration;
      }
    }
    if (s.n % 2 === 0) for (const q of s.queue) {
      if (q.state !== 'ready' || !q.path) continue;
      const a = await Host.pc('room/avail', { path: q.path }).catch(() => null);
      if (a) { q.ranges = a.ranges || []; q.have = a.have || 0; }
    }
    for (const mem of [...s.members.values()]) {
      mem.up = mem.sender ? mem.sender.rate() : 0;
      const peer = s.peers.get(mem.id);
      if (peer && mem.sender) peer.keepLanes();   // once they want the video: more connections for it
      const quiet = Date.now() - mem.seen;
      if ((quiet > 12e3) !== !!mem.offline) this.rlog(mem.name + (quiet > 12e3 ? ' went quiet' : ' is back'));
      mem.offline = quiet > 12e3;
      if (quiet > 60e3) this.drop(s, mem, mem.name + ' lost the connection.');
    }
    await this.pollMine(s);
    if (s.phase === 'playing') {
      if (s.mine.open) {
        const hd = s.held, now = Date.now();
        const want = hd ? (hd.paused ? hd.t : hd.t + (now - hd.at) / 1000) : 0;
        if (hd && now - hd.at < 4000 && !(s.mine.paused === hd.paused && Math.abs(s.mine.t - want) < 2)) s.play = { t: want, paused: hd.paused };
        else { s.held = null; s.play = { t: s.mine.t, paused: s.mine.paused }; }
        s.playAt = s.mine.at || now;
      }
      this.autoWait(s);
    }
    await this.busy(s);
    s.fwd = Settings.roomVia !== false && !s.gaming;
    this.planShare(s);
    this.toAll({ type: 'roster', roster: this.roster(s) });
    this.changed();
  },

  /** Whether game mode holds this device back now (PC: a game runs and the setting is on). Checked every 5 s. */
  async busy(s) {
    if (Host.kind !== 'pc' || s.n % 5 !== 1) return;
    const b = await Host.pc('room/busy').catch(() => null);
    const g = !!(b && b.gaming);
    if (g !== !!s.gaming) this.rlog(g ? 'game mode: not helping others while a game runs' : 'game mode off: can help others again');
    s.gaming = g;
  },

  /** Host: who falls behind (their copy won't stay ahead of the video) and who could send them pieces: anyone
      ahead with the same file (from the host, Torrentio or their own Real-Debrid), not in a game. Starts after a
      few seconds behind, ends once they've kept up for 20 s. With nobody on the same file, someone much faster on
      another release of the same video: the slow one switches to that (once per video). */
  planShare(s) {
    const v = s.video;
    if (!v || !v.size || !v.duration || s.phase === 'starting') { s.share = []; return; }
    const vid = v.name + '|' + v.size + '|' + (v.at || 0);
    if (s.shareFor !== vid) { s.shareFor = vid; s.share = []; s.members.forEach(m => { m.switched = m.helped = false; m.slowSince = m.okSince = 0; }); }
    const ref = this.myStats(s);
    const now = Date.now();
    const need = v.size / v.duration;
    const mems = [...s.members.values()].filter(m => !m.offline && m.stats && m.stats.fid);
    for (const m of mems) {
      const st = m.stats;
      const recv = st.mode === 'relay' || st.mode === 'torrent';
      // judged on what comes without any help: once that's enough (what's here lasts), the help ends
      const hl = this.health(st.base != null ? Object.assign({}, st, { down: st.base }) : st, v, ref);
      if (recv && hl.slow) { m.okSince = 0; m.slowSince = m.slowSince || now; }
      else { m.slowSince = 0; m.okSince = m.okSince || now; }
      if (!recv || (st.have || 0) >= (st.size || v.size)) m.helped = false;   // everything's here: nothing more to send
      else if (m.slowSince && now - m.slowSince > 5e3) m.helped = true;
      else if (m.okSince && now - m.okSince > 20e3) m.helped = false;
    }
    const can = c => !c.offline && c.stats && c.stats.fid && !c.stats.gaming && c.stats.share !== false;
    const missingOf = st => Spans.missing(st.ranges || [], st.pos || 0, st.size || v.size);
    const useful = (c, gaps) => {
      let t = 0;
      for (const g of gaps) for (const x of c.stats.ranges || []) { const lo = Math.max(x[0], g[0]), hi = Math.min(x[1], g[1]); if (hi > lo) t += hi - lo; }
      return t;
    };
    const fast = c => (c.stats.down || 0) >= need * 1.2 || (c.stats.have || 0) >= (c.stats.size || 1) * 0.98;
    const load = new Map();
    const out = [];
    const keep = (s.share || []).filter(p => {
      const to = s.members.get(p.to), from = s.members.get(p.from);
      return to && from && to.helped && can(from) && from.stats.fid === p.fid && (to.stats.fid === p.fid || p.sw);
    });
    for (const p of keep) { out.push(p); load.set(p.from, (load.get(p.from) || 0) + 1); }
    const receivers = mems.filter(m => m.helped).sort((a, b) => (a.stats.have || 0) / (a.stats.size || 1) - (b.stats.have || 0) / (b.stats.size || 1));
    for (const m of receivers) {
      const st = m.stats;
      const gaps = missingOf(st);
      let mine = out.filter(p => p.to === m.id);
      if (mine.some(p => p.sw)) continue;
      const cands = [];
      for (const c of mems) {
        if (c === m || !can(c) || (load.get(c.id) || 0) >= 2 || mine.some(p => p.from === c.id)) continue;
        if (c.stats.fid !== st.fid) continue;
        const u = useful(c, gaps);
        if (u < (8 << 20) && !fast(c)) continue;
        cands.push({ c, score: u + (c.stats.down || 0) * 30 });
      }
      cands.sort((a, b) => b.score - a.score);
      for (const x of cands) {
        if (mine.length >= 3) break;
        const p = { from: x.c.id, to: m.id, fid: st.fid };
        out.push(p);
        mine.push(p);
        load.set(x.c.id, (load.get(x.c.id) || 0) + 1);
        this.rlog('sharing: ' + x.c.name + ' starts sending to ' + m.name);
      }
      // nobody on the same file: another release, if that's much faster and little is here yet
      if (!mine.length && !m.switched && this.health(st, v, ref).lvl === 'bad' && (st.have || 0) < (st.size || v.size) * 0.5) {
        const alt = mems.filter(c => c !== m && can(c) && c.stats.fid !== st.fid && (load.get(c.id) || 0) < 2 &&
          ((c.stats.down || 0) >= need * 1.5 || (c.stats.have || 0) >= (c.stats.size || 1) * 0.9))
          .sort((a, b) => (b.stats.have || 0) - (a.stats.have || 0))[0];
        if (alt) {
          m.switched = true;
          out.push({ from: alt.id, to: m.id, fid: alt.stats.fid, sw: true });
          load.set(alt.id, (load.get(alt.id) || 0) + 1);
          this.rlog('sharing: ' + m.name + ' switches to ' + alt.name + '\'s release to get it from them');
        }
      }
    }
    for (const p of s.share || []) if (!out.some(q => q.from === p.from && q.to === p.to)) {
      const a = s.members.get(p.from), b = s.members.get(p.to);
      this.rlog('sharing: ' + (a ? a.name : '?') + ' stops sending to ' + (b ? b.name : '?'));
    }
    s.share = out;
  },

  roster(s) {
    const me = { id: s.id, name: s.name, host: true, stats: this.myStats(s), online: true, link: 'host', no: 0, vslot: 1, dev: this.device() };
    const others = [...s.members.values()].map(m => {
      const p = s.peers.get(m.id);
      return { id: m.id, name: m.name, stats: Object.assign({}, m.stats), online: !m.offline, link: p && p.open ? 'direct' : 'relay', no: m.no, vslot: m.vslot, dev: m.dev || '' };
    });
    const queue = (s.queue || []).map(q => ({ n: q.n, title: q.title, label: q.label || null, name: q.name, size: q.size, state: q.state }));
    return { members: [me, ...others], video: this.publicVideo(s), phase: s.phase, play: s.play, at: s.playAt || 0, lastT: s.lastT, queue,
      share: s.share || [], fwd: !!s.fwd,
      brk: s.brk ? { left: Math.max(0, s.brk.until - Date.now()) } : null,   // a break (party.js): how long it still runs
      poll: s.poll || null, quiet: !!s.quiet };
  },
  publicVideo(s) {
    if (!s.video) return null;
    const o = Object.assign({}, s.video);
    delete o.path;
    return o;
  },

  /** Host: makes a video the room's. src: {link} a Real-Debrid file, {url} a source's link, or {path} a download here. */
  async pick(src, title, ctx, extra) {
    const s = this.s;
    if (!s || !s.host) return;
    extra = extra || {};
    const label = ctx ? await Eps.labelFor(ctx).catch(() => null) : null;
    s.picking = { title: title || src.name || 'the video', note: 'Getting it ready…' };
    App.setCat('together', { force: true });
    let r;
    try {
      if (src.path) r = { path: src.path, name: src.name, size: src.size };
      else {
        for (let i = 0; ; i++) {
          r = await this.fetchHere(src.url ? { url: src.url, name: src.name || '', title: title || '' } : { link: src.link, name: src.name || '', title: title || '' });
          if (!r.pending) break;
          if (this.s !== s || i > 60) throw new Error('Real-Debrid is taking a long time to get this one. Try another source.');
          s.picking.note = 'Real-Debrid is getting it. This can take a minute…';
          this.changed();
          await sleep(10000);
          if (this.s !== s || !s.picking) return;
        }
      }
    } catch (e) {
      if (this.s === s) { s.picking = null; this.changed(); }
      throw e;
    }
    if (this.s !== s) return;
    s.picking = null;
    if (s.phase !== 'lobby') await this.stopAll(s);
    s.video = {
      path: r.path, name: r.name, size: r.size, title: title || r.name, label: label || null,
      ctx: ctx && ctx.imdb ? { imdb: ctx.imdb, type: ctx.type, season: ctx.season, episode: ctx.episode } : null,
      hash: extra.hash || null, binge: extra.binge || null, q: extra.q || null, fileName: src.name || r.name, duration: 0, at: Date.now()
    };
    s.avail = 0;
    s.ranges = [];
    s.lastT = 0;
    s.members.forEach(m => { if (m.sender) m.sender.want([]); });
    s.queue = [];
    this.hasNext(s);
    this.toAll({ type: 'roster', roster: this.roster(s) });
    Downloads.poke();
    this.changed();
    this.fillQueue(s);
  },

  // ---------------- what comes next: the host has the next few episodes ready, and everyone moves on together

  /** Whether the room's player offers Next: when the room's video is an episode. */
  hasNext(s) {
    const v = s.video;
    const on = !!v && ((v.ctx && v.ctx.type === 'series') || !!Next.ep(v.fileName || v.name) || !!Next.ep(v.title));
    if (Host.kind === 'pc') Host.pc('room/hasnext', { on: on ? 1 : 0, host: s.host ? 1 : 0 }).catch(() => null);
    return on;
  },

  qItem(s, it) {
    s.qn = s.qn % 250 + 1;
    return { n: s.qn, title: it.title, label: it.label || null, ctx: it.ctx || null, src: it.src, hash: (it.extra && it.extra.hash) || null, binge: (it.extra && it.extra.binge) || null,
      fileName: it.src.name || '', name: it.src.name || '', size: it.src.size || 0, state: 'fetching', note: '', ranges: [], have: 0 };
  },

  /** Host: finds and fetches episodes until preN are lined up after the room's video. */
  async fillQueue(s) {
    if (!s.host || s.filling) return;
    s.filling = true;
    try {
      while (this.s === s && s.video && s.queue.length < s.preN && this.hasNext(s)) {
        const v = s.video;
        const after = s.queue.length ? s.queue[s.queue.length - 1] : v;
        if (after.state === 'failed') break;
        const it = await Next.findAfter(after, () => this.s === s && s.video === v).catch(e => { this.rlog('next episode: ' + e.message); return null; });
        if (this.s !== s || s.video !== v) continue;   // the video changed meanwhile: line up from the new one
        if (!it || s.queue.length >= s.preN) break;
        const q = this.qItem(s, it);
        s.queue.push(q);
        this.rlog('up next: ' + (q.label || q.title));
        this.changed();
        await this.fetchQ(s, q);
      }
    } finally { s.filling = false; }
    this.changed();
  },

  /** Host: gets a coming episode onto this PC (a download, or Real-Debrid downloading it here). */
  async fetchQ(s, q) {
    try {
      let r;
      if (q.src.path) r = { path: q.src.path, name: q.src.name, size: q.src.size };
      else {
        for (let i = 0; ; i++) {
          r = await this.fetchHere(q.src.url ? { url: q.src.url, name: q.src.name || '', title: q.title || '' } : { link: q.src.link, name: q.src.name || '', title: q.title || '' });
          if (!r.pending) break;
          if (this.s !== s || !s.queue.includes(q) || i > 60) throw new Error('Real-Debrid is taking a long time to get it.');
          q.note = 'Real-Debrid is getting it…';
          this.changed();
          await sleep(10000);
        }
      }
      if (this.s !== s || !s.queue.includes(q)) return;
      Object.assign(q, { path: r.path, name: r.name, size: r.size, state: 'ready', note: '' });
      if (q.ctx) q.label = await Eps.labelFor(q.ctx).catch(() => null) || q.label;
      Downloads.poke();
    } catch (e) {
      q.state = 'failed';
      q.note = e.message || 'Couldn\'t get it.';
    }
    this.changed();
  },

  setPreload(n) {
    const s = this.s;
    if (!s || !s.host) return;
    s.preN = Math.max(0, Math.min(6, n | 0));
    Store.set('wave.roomPreload', s.preN);
    if (s.queue.length > s.preN) s.queue = s.queue.slice(0, s.preN);
    this.changed();
    this.fillQueue(s);
  },

  /** Next in someone's player: the host moves everyone on; a guest asks the host. */
  askNext(id) {
    const s = this.s;
    if (!s) return;
    this.nextId = id;
    if (s.host) { this.nextEp(s, s.name); return; }
    Next.say(id, 'Asking ' + (s.hostName || 'the host') + ' for the next episode…');
    this.sendHost({ type: 'next' });
  },

  /** Host: everyone on to the next episode, now: the one lined up, else found there and then. */
  async nextEp(s, who) {
    if (!s.host || !s.video || s.advancing) return;
    s.advancing = true;
    try {
      let q = s.queue.find(x => x.state === 'ready');
      if (!q) {
        if (s.phase !== 'lobby') this.command(s, 'note', 0, 'Getting the next episode…');
        const busy = s.queue.find(x => x.state === 'fetching');
        for (let i = 0; busy && busy.state === 'fetching' && i < 600 && this.s === s; i++) await sleep(500);
        if (busy && busy.state === 'ready') q = busy;
        if (!q) {
          const it = await Next.findAfter(s.video, () => this.s === s);
          if (this.s !== s) return;
          if (!it) throw new Error('RD Wave can\'t find a next episode.');
          q = this.qItem(s, it);
          s.queue.unshift(q);
          await this.fetchQ(s, q);
          if (q.state !== 'ready') throw new Error(q.note || 'Couldn\'t get the next episode.');
        }
      }
      s.queue = s.queue.slice(s.queue.indexOf(q) + 1);
      await this.switchTo(s, q, who);
    } catch (e) {
      const t = e.message || 'Couldn\'t get the next episode.';
      this.note(t);
      if (this.nextId) Next.say(this.nextId, t, true);
      this.toAll({ type: 'nextfail', text: t });
    } finally { s.advancing = false; this.changed(); }
  },

  /** Host: the room's video becomes q; if the room was watching, everyone's player opens on it straight away. */
  async switchTo(s, q, who) {
    const on = s.phase !== 'lobby';
    if (Side.on) s.keepPanel = { tab: Side.tab, wide: Side.wide };
    if (on) await this.stopAll(s);
    s.video = {
      path: q.path, name: q.name, size: q.size, title: q.title, label: q.label || null,
      ctx: q.ctx && q.ctx.imdb ? { imdb: q.ctx.imdb, type: q.ctx.type, season: q.ctx.season, episode: q.ctx.episode } : null,
      hash: q.hash || null, binge: q.binge || null, q: null, fileName: q.fileName || q.name, duration: 0, at: Date.now()
    };
    s.avail = 0;
    s.ranges = q.ranges || [];
    s.lastT = 0;
    s.members.forEach(m => { if (m.sender) m.sender.want([]); });
    this.hasNext(s);
    this.toAll({ type: 'roster', roster: this.roster(s) });
    this.note(who + ' moved everyone on to ' + (q.label ? q.label : q.title) + '.');
    this.changed();
    this.fillQueue(s);
    if (on) await this.start(s, true);
  },

  async start(s, quick) {
    if (!s.video || s.phase !== 'lobby') return;
    const from = s.lastT > 30 ? s.lastT : 0;
    s.phase = 'starting';
    s.members.forEach(m => { m.ready = false; });
    this.toAll({ type: 'start' });
    this.changed();
    await this.openMine(s);
    const t0 = Date.now();
    // everyone's player opens paused at the start; wait for them (not forever: latecomers catch up)
    while (this.s === s && Date.now() - t0 < 30e3) {
      const all = s.mine.ready && [...s.members.values()].every(m => m.offline || (m.stats && m.stats.ready));
      if (all) break;
      await sleep(300);
    }
    if (this.s !== s || s.phase !== 'starting') return;
    for (const n of quick ? [] : [3, 2, 1]) {
      await this.command(s, 'note', 0, from ? 'Carrying on in ' + n + '…' : 'Starting in ' + n + '…');
      await sleep(1000);
      if (this.s !== s || s.phase !== 'starting') return;
    }
    if (quick) {   // the next episode: no countdown
      await this.command(s, 'note', 0, s.video.label || 'Next episode');
      await sleep(600);
      if (this.s !== s || s.phase !== 'starting') return;
    }
    if (from) await this.command(s, 'seek', from);
    s.phase = 'playing';
    s.autoPaused = false;
    await this.command(s, 'play', from);
    this.changed();
  },

  async stopAll(s) {
    s.lastT = s.mine.open ? s.mine.t : s.play.t;
    s.phase = 'lobby';
    await this.command(s, 'close', 0);
    this.changed();
  },

  /** Host: does something to every player, its own too. */
  async command(s, cmd, t, note, except) {
    if (cmd === 'play') s.play.paused = false;
    if (cmd === 'pause') s.play.paused = true;
    if (cmd === 'seek') s.play.t = t;
    if (cmd === 'play' || cmd === 'pause' || cmd === 'seek') s.playAt = Date.now();
    if (cmd === 'play' || cmd === 'pause' || cmd === 'seek') { s.held = { t: cmd === 'seek' ? t : s.play.t, paused: s.play.paused, at: Date.now() }; this.rlog('everyone: ' + cmd + ' at ' + clock(cmd === 'seek' ? t : s.play.t) + (note ? ' (' + note + ')' : '')); }
    this.toAll({ type: 'cmd', cmd, t, note: note || '' }, except);
    if (s.mine.open) await this.cmdMine(cmd, t, note);
  },

  hostEvent(s, mem, m) {
    // a guest did something in their player (mem null: the host did)
    const who = mem ? mem.name : s.name;
    if (mem) {
      mem.stats = mem.stats || {};
      if (m.ev === 'ready') { mem.stats.ready = true; mem.stats.player = true; }
      if (m.ev === 'closed') { mem.stats.player = false; mem.stats.ready = false; mem.stats.waiting = false; }
      if (m.ev === 'waiting') { mem.stats.waiting = !!m.on; mem.waitSince = m.on ? Date.now() : 0; }
    }
    if (m.ev === 'play' || m.ev === 'pause' || m.ev === 'seek') {
      if (s.phase !== 'playing') { this.rlog(who + ' ' + m.ev + ' at ' + clock(m.t) + ' ignored: the room is ' + s.phase); return; }
      s.autoPaused = false;
      const note = m.ev === 'pause' ? who + ' paused' : m.ev === 'play' ? who + ' pressed play' : who + ' went to ' + clock(m.t);
      if (m.ev === 'play') { s.play.paused = false; if (typeof Party !== 'undefined') Party.playPressed(s); }   // play ends a break
      if (m.ev === 'pause') s.play.paused = true;
      s.play.t = m.t;
      s.playAt = Date.now();
      s.held = { t: m.t, paused: s.play.paused, at: Date.now() };
      this.rlog(note + (mem ? ' (' + m.via + ')' : '') + '; telling everyone');
      this.toAll({ type: 'cmd', cmd: m.ev, t: m.t, note }, mem ? mem.id : null);
      if (mem && s.mine.open) this.cmdMine(m.ev, m.t, note);
    }
    if (m.ev === 'closed' && !mem && s.phase !== 'lobby') {
      // the host closing the player stops it for everyone; they can carry on from here
      s.lastT = m.t || s.play.t;
      s.phase = 'lobby';
      this.toAll({ type: 'cmd', cmd: 'close', t: 0 });
    }
    this.changed();
  },

  /** Host: while someone's copy is behind, everyone waits (it has to last a moment, so a blip doesn't stop the room). */
  autoWait(s) {
    const now = Date.now();
    const waiting = [];
    if (s.mine.open && s.mine.waiting && now - (s.mine.waitSince || now) > 1200) waiting.push(s.name);
    for (const m of s.members.values()) {
      const st = m.stats || {};
      if (!m.offline && st.player && st.ready && st.waiting && m.waitSince && now - m.waitSince > 1200) waiting.push(m.name);
    }
    if (waiting.length && !s.play.paused) {
      s.autoPaused = true;
      this.command(s, 'pause', s.play.t, 'Waiting for ' + waiting.join(' and ') + '…');
    } else if (!waiting.length && s.autoPaused && s.play.paused) {
      s.autoPaused = false;
      this.command(s, 'play', s.play.t, 'Everyone\'s caught up');
    }
  },

  // ---------------------------------------------------------------- guest

  async guestTick(s) {
    if (!s.hostId) {
      if (s.n % 3 === 1) this.mqtt({ type: 'hello', name: s.name, rd: RD.hasAuth(), g: 1, v: CFG.version || '', p: Host.kind, dev: this.device() });
      if (s.n > 30) s.status = 'notfound';
      this.changed();
      return;
    }
    const p = s.peers.get(s.hostId);
    if ((!p || p.failed || (!p.open && Date.now() - p.made > 20e3)) && s.n % 6 === 0) this.mqtt({ type: 'hello', to: s.hostId, name: s.name, rd: RD.hasAuth(), g: 1, dev: this.device() });
    if (s.video) {
      if (s.mode !== 'own') await this.relayTick(s);
      else await this.ownTick(s);
    }
    await this.busy(s);
    this.shareTick(s);
    await this.pollMine(s);
    if (s.phase === 'playing' && s.video && !s.mine.open && !s.opening && !s.selfClosed && Date.now() - (s.openTried || 0) > 15e3) {
      s.openTried = Date.now();
      this.rlog('the room is watching: opening your player');
      this.openMine(s);
    }
    this.sendHost({ type: 'stats', stats: this.myStats(s) });
    if (s.n % 3 === 0 || (s.clk || []).length < 3) this.sendHost({ type: 'ping', at: performance.now(), w: Date.now() });
    s.status = Date.now() - s.lastHost > 20e3 ? 'lost' : 'in';
    this.changed();
  },

  onRoster(s, r) {
    if (!r) return;
    const before = s.video;
    s.roster = r;
    s.brkUntil = r.brk ? Date.now() + r.brk.left : 0;
    Side.setQuiet(!!r.quiet);
    if (r.play) { s.play = r.play; s.playAt = r.at || 0; }
    s.lastT = r.lastT || 0;
    const wasPlaying = s.phase === 'playing';
    s.phase = r.phase;
    const host = (r.members || []).find(x => x.host);
    if (host) s.hostName = host.name;
    const same = before && r.video && before.name === r.video.name && before.size === r.video.size && before.at === r.video.at;
    if (!same) {
      s.video = r.video;
      this.newVideo(s);
    } else if (r.video) s.video.duration = r.video.duration;
    if (s.phase === 'playing') this.follow(s);
    else if (wasPlaying && s.mine.open) this.closeMine(s);
  },

  /** Guest: the host picked something; get it the chosen way. */
  newVideo(s) {
    if (s.mine.open && Side.on) s.keepPanel = { tab: Side.tab, wide: Side.wide };
    s.recv = null;
    s.pre = null;
    s.own = null;
    this.hasNext(s);
    this.dropTorrent(s);
    s.selfClosed = false;
    if (s.mine.open) this.closeMine(s);
    if (!s.video) { Host.pc('room/leave').catch(() => null); return; }
    if (s.mode === 'own') this.startOwn(s);
    else if (s.mode === 'torrent') this.startTorrent(s);
    else this.startRelay(s);
  },

  async setMode(mode) {
    const s = this.s;
    if (!s || s.host || s.mode === mode) return;
    const was = s.mode;
    s.mode = mode;
    Store.set('wave.roomMode', mode);
    if (s.video) {
      if (mode === 'own') this.sendHost({ type: 'want', gaps: [] });
      // between the host and Torrentio the copy stays: only where else it fills from changes
      if (was !== 'own' && mode === 'torrent' && s.recv) this.startTorrent(s, true);
      else if (was === 'torrent' && mode === 'relay' && s.recv) this.dropTorrent(s);
      else this.newVideo(s);
    }
    this.changed();
  },

  async startRelay(s) {
    const v = s.video;
    try {
      const r = await Host.pc('room/open', { name: v.name, size: v.size });
      if (this.s !== s || s.video !== v) return;
      s.recv = this.newRecv(r.path, v.size);
    } catch (e) { fail(e); }
  },

  newRecv(path, size) {
    return { path, size, ranges: [], bytes: 0, counted: 0, rate: 0, have: 0, prefix: 0, pos: 0,
      batches: new Map(), queue: [], writing: false, flushT: 0, src: {}, srcCounted: {}, srcRate: {}, wants: {} };
  },

  /** Guest: the same file from the torrent's own peers too (Torrentio), into the copy the host also fills.
      The app writes each checked piece into that copy; the host goes on sending what's still missing. */
  async startTorrent(s, keep) {
    const v = s.video;
    if (!keep || !s.recv) await this.startRelay(s);
    if (this.s !== s || s.video !== v || !s.recv) return;
    this.dropTorrent(s);
    const bt = s.bt = { note: 'Torrentio · finding the torrent…', hash: '', file: -1, peers: 0, speed: 0 };
    this.changed();
    const alive = () => this.s === s && s.video === v && s.bt === bt;
    try {
      let hash = /^[0-9a-f]{40}$/.test(v.hash || '') ? v.hash : '';
      let tr = [];
      if (!hash) {
        const pick = await this.findOwn(v, true);
        if (pick) { hash = pick.d.hash; tr = Torrent.trackers(pick.s); }
      } else {
        // the torrent's own trackers, when the guest's sources list it too (more people found sooner)
        this.findOwn(v, true).then(p => {
          if (p && p.d.hash === hash && alive()) Torrent.call('open', { hash, tr: JSON.stringify(Torrent.trackers(p.s)) }).catch(() => null);
        }).catch(() => null);
      }
      if (!alive()) return;
      if (!hash) throw new Error('Your sources don\'t list this video as a torrent.');
      bt.hash = hash;
      const st = await Torrent.files(hash, tr, x => { if (alive()) { bt.note = 'Torrentio · ' + x; this.changed(); } }, alive);
      if (!st || !alive()) return;
      const f = st.files.find(x => x.size === v.size && baseName(x.path) === v.name) || st.files.find(x => x.size === v.size);
      if (!f) throw new Error('That torrent doesn\'t have the host\'s exact file.');
      bt.file = f.i;
      await Torrent.call('feed', { hash, file: f.i });
      if (!alive()) return;
      bt.note = '';
      this.changed();
    } catch (e) {
      if (!alive()) return;
      this.dropTorrent(s);
      toast(e.message + ' Getting it from ' + (s.hostName || 'the host') + ' only.', true);
      this.changed();
    }
  },

  /** Stops the torrent filling the guest's copy (the video changed, or the guest chose otherwise, or left). */
  dropTorrent(s) {
    const bt = s.bt;
    s.bt = null;
    if (bt && bt.hash) Torrent.call('stop', { hash: bt.hash }).catch(() => null);
  },

  /** Guest: a piece of the video arrived (from the host, or from a guest helping). The host: a piece one guest
      sends another through it, to pass on. key: which connection ("<peer id>:<lane>"). */
  onData(buf, key) {
    const s = this.s;
    if (!s || !(buf instanceof ArrayBuffer) || buf.byteLength <= 8) return;
    const dv = new DataView(buf);
    let src = String(key).split(':')[0];
    let off, H = 8;
    if (dv.getUint32(0) === SHARE_FWD) {
      if (buf.byteLength <= 16) return;
      if (s.host) { this.passOn(s, buf, src); return; }
      const no = dv.getUint8(4);
      src = this.idOfNo(s, no) || 'no' + no;
      key = 'via:' + no;
      off = dv.getUint8(5) * ROOM_SLOT + dv.getFloat64(8);
      H = 16;
    } else off = dv.getFloat64(0);
    let r = s.recv;
    const slot = Math.floor(off / ROOM_SLOT);
    off -= slot * ROOM_SLOT;
    if (slot === ALT_SLOT) { if (!r || !r.alt) return; }      // the faster guest's release: only into a copy of it
    else if (slot) r = s.pre && s.pre.n === slot ? s.pre : null;   // a coming episode's
    else if (r && r.alt) return;                              // the host's release, but this copy switched away from it
    if (!r) return;
    const body = new Uint8Array(buf, H);
    const n = body.length;
    r.bytes += n;
    if (r.src) r.src[src] = (r.src[src] || 0) + n;
    // each connection brings its own run of the file: gathered separately, so they stay in one piece
    const k = String(key);
    let b = r.batches.get(k);
    if (b && b.end === off && b.len + n <= (4 << 20)) { b.parts.push(body); b.len += n; b.end += n; }
    else { if (b) this.flushOne(r, k); b = { off, end: off + n, len: n, parts: [body] }; r.batches.set(k, b); }
    if (b.len >= (4 << 20)) this.flushOne(r, k);
    else if (!r.flushT) r.flushT = setTimeout(() => { r.flushT = 0; this.flush(r); }, 150);
  },

  /** Host: a guest's piece for another guest, who it can't reach directly. Dropped when the way on is full
      (the guest asks for it again) or the host is in a game. */
  passOn(s, buf, fromId) {
    if (!s.fwd) return;
    const from = s.members.get(fromId);
    const dv = new DataView(buf);
    const no = dv.getUint8(4);
    const to = [...s.members.values()].find(m => m.no === no);
    if (!from || !to || to === from) return;
    const p = s.peers.get(to.id);
    const paths = p && p.open ? p.paths() : [];
    if (!paths.length) return;
    let ch = paths[0];
    for (const c of paths) if (c.bufferedAmount < ch.bufferedAmount) ch = c;
    if (ch.bufferedAmount > LANE_CAP) {
      s.fwdDropped = (s.fwdDropped || 0) + buf.byteLength;
      const now = Date.now();   // tell the sender to ease off (at most twice a second)
      if (now - (from.fullAt || 0) > 500) { from.fullAt = now; this.sendTo(from.id, { type: 'ease', no: to.no }); }
      return;
    }
    dv.setUint8(4, from.no);   // now: who it's from
    try { ch.send(buf); s.fwdSent = (s.fwdSent || 0) + buf.byteLength; } catch (e) { /* closed just now */ }
  },
  noOf(s, id) {
    const m = s.roster && (s.roster.members || []).find(x => x.id === id);
    return m && m.no != null ? m.no : null;
  },
  idOfNo(s, no) {
    const m = s.roster && (s.roster.members || []).find(x => x.no === no);
    return m ? m.id : null;
  },
  flush(r) { for (const k of [...r.batches.keys()]) this.flushOne(r, k); },
  flushOne(r, k) {
    const b = r.batches.get(k);
    if (!b) return;
    r.batches.delete(k);
    r.queue.push(b);
    this.pump(r);
  },
  async pump(r) {
    if (r.writing) return;
    r.writing = true;
    while (r.queue.length && this.s && (this.s.recv === r || this.s.pre === r)) {
      const b = r.queue[0];
      try {
        if (Host.kind === 'android') await this.writeAndroid(b);
        else {
          const res = await fetch('/pc/room/write?off=' + b.off + (r.pre ? '&pre=' + enc(r.key) : '') + '&k=' + enc(Host.key), { method: 'POST', body: new Blob(b.parts) });
          if (!res.ok) console.warn('room write', res.status);
        }
      } catch (e) { console.warn('room write', e); }
      r.queue.shift();
    }
    r.writing = false;
  },

  /** The phone's bridge carries text: the piece goes over as base64, in 1 MB parts. */
  async writeAndroid(b) {
    const blob = new Blob(b.parts);
    const step = 1 << 20;
    for (let at = 0; at < blob.size; at += step) {
      const url = await new Promise((res, rej) => {
        const fr = new FileReader();
        fr.onload = () => res(fr.result);
        fr.onerror = () => rej(fr.error);
        fr.readAsDataURL(blob.slice(at, at + step));
      });
      Host.android.roomWrite(b.off + at, url.slice(url.indexOf(',') + 1));
    }
  },

  /** Guest: how much is here, and asks the host for what the player needs next. */
  async relayTick(s) {
    const r = s.recv;
    if (!r) return;
    const st = await Host.pc('room/state').catch(() => null);
    if (!st || !st.open || this.s !== s || s.recv !== r) return;
    const d = r.bytes - r.counted;
    r.counted = r.bytes;
    r.rate = r.rate ? r.rate * 0.55 + d * 0.45 : d;
    if (r.rate < 2048) r.rate = 0;
    let ranges = (st.ranges || []).map(x => [x[0], x[1]]);
    for (const b of [...r.queue, ...r.batches.values()]) if (b) ranges = Spans.add(ranges, b.off, b.end);
    r.ranges = ranges;
    r.have = Spans.total(ranges);
    r.pos = s.mine.open ? st.pos : 0;
    r.prefix = Spans.end(ranges, r.pos);
    if (s.bt && s.bt.file >= 0) {
      // the torrent fetches near where the player is, and nothing the copy has already (once it's whole, it only shares);
      // while the host keeps up, from a little past what the host is sending, so the two don't fetch the same part
      const lead = r.rate > 65536 ? Math.min(32 << 20, r.rate * 6) : 0;
      const at = Math.min(r.size - 1, r.prefix + lead);
      const have = ranges.length > 200 ? ranges.slice().sort((a, b) => (b[1] - b[0]) - (a[1] - a[0])).slice(0, 200) : ranges;
      const x = await Torrent.call('focus', { hash: s.bt.hash, file: s.bt.file, pos: at, have: JSON.stringify(have) }).catch(() => null);
      if (x && s.bt) { s.bt.peers = x.peers || 0; s.bt.speed = r.have >= r.size ? 0 : x.speed || 0; }
    }
    // all of it is here: the host's spare upload fills the coming episodes ahead (PC guests getting it from the host)
    if (r.have >= r.size) {   // nothing more wanted from the guests helping
      for (const id of Object.keys(r.wants)) if (id !== s.hostId) { this.sendPeer(id, { type: 'want', gaps: [], fid: String(r.size) }); delete r.wants[id]; }
    }
    if (r.have >= r.size && Host.kind === 'pc' && s.mode === 'relay' && !s.bt && !r.alt) { await this.preTick(s); return; }
    if (s.pre) { s.pre = null; delete r.wants[s.hostId]; }
    // what's missing, most needed first: from where the player is to the end, then what's before it
    this.askFor(s, r, Spans.missing(ranges, r.pos, r.size).concat(Spans.missing(ranges, 0, r.pos)));
  },

  /** Guest: says what's missing to whoever sends it: the host, and the guests helping (when the host paired some
      with us). Each stretch goes to one of them: whoever has it and would get it here soonest. */
  askFor(s, r, all) {
    const now = Date.now();
    for (const id of Object.keys(r.src)) {
      const d = r.src[id] - (r.srcCounted[id] || 0);
      r.srcCounted[id] = r.src[id];
      r.srcRate[id] = r.srcRate[id] != null ? r.srcRate[id] * 0.6 + d * 0.4 : d;
    }
    const roster = s.roster || {};
    const mem = id => (roster.members || []).find(x => x.id === id);
    const fid = String(r.size);
    const sources = [];
    if (!r.alt) { const hm = mem(s.hostId); sources.push({ id: s.hostId, host: true, ranges: (hm && hm.stats && hm.stats.ranges) || [] }); }
    for (const p of roster.share || []) {
      const m = p.to === s.id && p.fid === fid && mem(p.from);
      if (m && m.stats) sources.push({ id: m.id, ranges: m.stats.ranges || [] });
    }
    const want = {};
    if (sources.length === 1 && sources[0].host) want[s.hostId] = all.slice(0, 24);
    else if (sources.length) {
      const rate = x => Math.max(256 << 10, r.srcRate[x.id] || 0);
      const B = 4 << 20;
      const blocks = [], rest = [];
      for (const g of all) {
        for (let a = g[0]; a < g[1]; a += B) {
          if (blocks.length >= 64) { rest.push([a, g[1]]); break; }
          blocks.push([a, Math.min(g[1], a + B)]);
        }
      }
      const load = {};
      for (const x of sources) { load[x.id] = 0; want[x.id] = []; }
      const left = [];
      for (const b of blocks) {
        let best = null, bestT = Infinity, bestEnd = 0;
        for (const x of sources) {
          const e = Math.min(b[1], Spans.end(x.ranges, b[0]));
          if (e <= b[0]) continue;
          const t = (load[x.id] + (e - b[0])) / rate(x);
          if (t < bestT) { bestT = t; best = x; bestEnd = e; }
        }
        if (!best) { left.push(b); continue; }
        want[best.id].push([b[0], bestEnd]);
        load[best.id] += bestEnd - b[0];
        if (bestEnd < b[1]) left.push([bestEnd, b[1]]);
      }
      // what nobody says they have: the host (it may have it by now), or the quickest helper
      const back = sources.find(x => x.host) || sources.slice().sort((a, b) => rate(b) - rate(a))[0];
      want[back.id] = want[back.id].concat(left, rest);
      const order = a => a >= r.pos ? a - r.pos : a + r.size;
      for (const id of Object.keys(want)) {
        const out = [];
        for (const g of want[id].sort((a, b) => order(a[0]) - order(b[0]))) {
          const l = out[out.length - 1];
          if (l && l[1] === g[0]) l[1] = g[1]; else out.push([g[0], g[1]]);
        }
        want[id] = out.slice(0, 24);
      }
    }
    const send = (id, gaps) => { if (id === s.hostId) this.sendHost({ type: 'want', gaps }); else this.sendPeer(id, { type: 'want', gaps, fid }); };
    for (const id of Object.keys(want)) {
      const key = JSON.stringify(want[id]);
      const w = r.wants[id] || (r.wants[id] = { key: '', at: 0 });
      if (key !== w.key || now - w.at > 3000) { w.key = key; w.at = now; send(id, want[id]); }
    }
    for (const id of Object.keys(r.wants)) if (!want[id]) { send(id, []); delete r.wants[id]; }
  },

  /** Guest: what this device has of the room's video, to send on: {path, ranges, fid (its size), slot, name}. */
  myCopy(s) {
    const v = s.video;
    if (!v || s.host) return null;
    if (s.mode === 'own') {
      const o = s.own;
      if (!o || !o.path || !o.size) return null;
      const fid = String(o.size);
      return { path: o.path, ranges: o.ranges || [], fid, slot: fid === String(v.size) ? 0 : ALT_SLOT, name: o.path.split(/[\\/]/).pop() };
    }
    const r = s.recv;
    if (!r || !r.path) return null;
    return { path: r.path, ranges: r.ranges || [], fid: String(r.size), slot: r.alt ? ALT_SLOT : 0, name: r.name || v.name };
  },

  /** Guest: helping the people the host paired us with, and the connections that takes. */
  shareTick(s) {
    const pairs = (s.roster && s.roster.share) || [];
    s.help = s.help || new Map();
    const mine = s.gaming ? [] : pairs.filter(p => p.from === s.id);
    for (const [id, hp] of s.help) if (!mine.some(p => p.to === id)) {
      if (hp.sender) hp.sender.stop();
      s.help.delete(id);
      this.rlog('sharing: stopped sending to ' + this.nameOf(id));
    }
    const now = Date.now();
    for (const p of mine) {
      let hp = s.help.get(p.to);
      if (!hp) { hp = { to: p.to, tries: 0, lastTry: 0, rate: 0, via: 'none' }; s.help.set(p.to, hp); this.rlog('sharing: sending to ' + this.nameOf(p.to)); }
      let peer = s.peers.get(p.to);
      const stale = !peer || peer.failed || (!peer.open && now - peer.made > 20e3);
      if (!CFG.testNoMesh && stale && now - hp.lastTry > (hp.tries < 3 ? 25e3 : 120e3)) {
        if (peer) peer.close();
        peer = new RoomPeer(p.to, true, false);
        s.peers.set(p.to, peer);
        hp.tries++;
        hp.lastTry = now;
      }
      if (peer && peer.open) peer.keepLanes(3);
      hp.rate = hp.sender ? hp.sender.rate() : 0;
      const via = hp.sender && hp.sender.via || 'none';
      if (via !== hp.via && via !== 'none') this.rlog('sharing: to ' + this.nameOf(p.to) + (via === 'host' ? ' through the host' : ' directly'));
      hp.via = via;
    }
    Share.tick(mine.length > 0);
    // connections to other guests that nobody needs any more
    const keep = new Set([s.hostId]);
    for (const p of pairs) { if (p.from === s.id) keep.add(p.to); if (p.to === s.id) keep.add(p.from); }
    for (const [id, peer] of [...s.peers]) if (!keep.has(id) && now - peer.made > 15e3) { peer.close(); s.peers.delete(id); }
    // the host found someone much faster with another release of this video: switch to theirs
    const sw = pairs.find(p => p.to === s.id && p.sw);
    if (sw && s.recv && !s.recv.alt && String(s.recv.size) !== sw.fid && !s.switching && s.mode !== 'own') this.switchCopy(s, sw);
  },

  async switchCopy(s, sw) {
    const m = (s.roster.members || []).find(x => x.id === sw.from);
    const size = Number(sw.fid);
    if (!m || !m.stats || !(size > 0)) return;
    s.switching = true;
    try {
      this.sendHost({ type: 'want', gaps: [] });
      this.dropTorrent(s);
      if (s.mine.open) this.closeMine(s);
      const name = m.stats.fname || s.video.name;
      const r = await Host.pc('room/open', { name, size });
      if (this.s !== s) return;
      s.recv = this.newRecv(r.path, size);
      s.recv.alt = true;
      s.recv.name = name;
      s.selfClosed = false;
      toast('Getting the video from ' + m.name + ' now: their copy comes faster. It\'s another release of the same video.');
      this.rlog('switched to ' + m.name + '\'s release (' + fmtBytes(size) + ')');
    } catch (e) { fail(e); } finally { s.switching = false; this.changed(); }
  },

  /** Guest: fills the first coming episode that isn't whole here yet, from the host. */
  async preTick(s) {
    const list = ((s.roster && s.roster.queue) || []).filter(q => q.state === 'ready' && q.size > 0 && q.name);
    const keep = list.map(q => q.name + '|' + q.size).join('\n');
    let p = s.pre;
    if (p && !list.some(q => q.n === p.n)) p = s.pre = null;
    if (!p) {
      for (const q of list) {
        const id = q.name + '|' + q.size;
        if (s.preDone[id]) continue;
        const st = await Host.pc('room/pre', { name: q.name, size: q.size, keep }).catch(() => null);
        if (!st || this.s !== s) return;
        if (st.have >= st.size) { s.preDone[id] = true; continue; }
        p = s.pre = { pre: true, n: q.n, key: st.key, id, name: q.name, size: q.size, ranges: (st.ranges || []).map(x => [x[0], x[1]]), have: st.have,
          bytes: 0, counted: 0, rate: 0, batches: new Map(), queue: [], writing: false, flushT: 0, lastGaps: null, lastWantAt: 0 };
        this.rlog('filling ahead: ' + (q.label || q.title || q.name));
        break;
      }
      if (!p) {   // everything coming is here already: nothing more wanted
        if (s.preAsked) { s.preAsked = false; this.sendHost({ type: 'want', gaps: [] }); }
        return;
      }
    } else {
      const st = await Host.pc('room/pre', { name: p.name, size: p.size, keep }).catch(() => null);
      if (!st || this.s !== s || s.pre !== p) return;
      p.ranges = (st.ranges || []).map(x => [x[0], x[1]]);
      p.have = st.have;
      if (st.have >= st.size) { s.preDone[p.id] = true; s.pre = null; this.rlog('filled ahead: ' + p.name); return; }
    }
    const d = p.bytes - p.counted;
    p.counted = p.bytes;
    p.rate = p.rate ? p.rate * 0.55 + d * 0.45 : d;
    let ranges = p.ranges;
    for (const b of [...p.queue, ...p.batches.values()]) if (b) ranges = Spans.add(ranges, b.off, b.end);
    const gaps = Spans.missing(ranges, 0, p.size).slice(0, 24);
    const key = JSON.stringify(gaps), now = Date.now();
    if (key !== p.lastGaps || now - p.lastWantAt > 3000) {
      p.lastGaps = key;
      p.lastWantAt = now;
      s.preAsked = true;
      this.sendHost({ type: 'want', gaps, f: p.n });
    }
  },

  /** Guest with Real-Debrid: the same release from their own sources and account. */
  async startOwn(s) {
    const v = s.video;
    const o = s.own = { note: 'Looking for the same release in your sources…' };
    this.changed();
    try {
      if (!RD.hasAuth()) throw new Error('Connect Real-Debrid first.');
      const pick = await this.findOwn(v);
      if (!pick) throw new Error('Your sources don\'t have this one.');
      for (let i = 0; ; i++) {
        if (this.s !== s || s.own !== o) return;
        let r = null;
        if (pick.kind === 'url') r = await this.fetchHere({ url: pick.url, name: pick.name || '', title: v.title || '' });
        else r = await this.ownTorrent(pick, v);
        if (r && r.path) { o.path = r.path; o.size = r.size; o.note = ''; break; }
        if (i > 900) throw new Error('Your Real-Debrid is taking too long to get it.');
        const x = pick.kind === 'torrent' && Activity.byHash.get(pick.d.hash);
        const pct = x && x.progress != null ? Math.floor(x.progress) : null;
        o.note = pick.kind !== 'torrent' ? 'Your Real-Debrid is getting it…' :
          !x || x.status === 'adding' || x.status === 'magnet_conversion' ? 'Torrentio → your Real-Debrid: adding the torrent…' :
          x.status === 'queued' ? 'Torrentio → your Real-Debrid: waiting in its queue…' :
          'Torrentio → your Real-Debrid: ' + (pct != null ? pct + '%' : 'downloading') + (x.speed ? ' · ' + (x.speed / 1048576).toFixed(1) + ' MB/s' : '') + '. Then it comes to you.';
        this.changed();
        await sleep(pick.kind === 'torrent' ? 4000 : 10000);
      }
    } catch (e) {
      if (this.s !== s || s.own !== o) return;
      toast(e.message + ' Getting it from ' + (s.hostName || 'the host') + ' instead.', true);
      s.mode = 'relay';
      this.newVideo(s);
    }
    this.changed();
  },

  /** needHash: only sources that say which torrent they are (to get it from the torrent itself). */
  async findOwn(v, needHash) {
    const c = v.ctx;
    if (!c || !c.imdb || !c.type) return null;
    const id = c.type === 'series' ? [c.imdb, c.season, c.episode].join(':') : c.imdb;
    const found = [];
    await Promise.race([
      Addons.streams(c.type, id, (a, list) => list.forEach(st => { if (st && (st.url || st.infoHash)) found.push({ s: st, d: describe(st) }); })),
      sleep(20000)
    ]);
    await Activity.known().catch(() => null);
    let best = null, score = -1;
    for (const f of found) {
      if (f.d.kind !== 'url' && f.d.kind !== 'torrent') continue;
      if (needHash && !/^[0-9a-f]{40}$/.test(f.d.hash || '')) continue;
      const bh = f.s.behaviorHints || {};
      let sc = 0;
      if (v.hash && f.d.hash === v.hash) sc += 1e8;
      if (v.fileName && bh.filename === v.fileName) sc += 5e7;
      if (v.binge && bh.bingeGroup === v.binge) sc += 1e7;
      if (f.d.kind === 'url' && /\[[A-Z]{2}\+\]/.test(f.s.name || '')) sc += 1e6;   // Torrentio: already in Real-Debrid's cache
      const x = f.d.hash && Activity.byHash.get(f.d.hash);
      if (x && DONE.includes(x.status)) sc += 1e6;
      if (v.q && f.d.q === v.q) sc += 1e5;
      sc += Math.min(99999, Number(f.d.seeds) || 0);
      if (sc > score) { score = sc; best = f; }
    }
    if (!best) return null;
    // a Torrentio link names its torrent: add that torrent to your own Real-Debrid (rather than downloading
    // Torrentio's link itself), then download the file from Real-Debrid
    if (best.d.kind === 'url' && /^[0-9a-f]{40}$/.test(best.d.hash || '')) {
      const t = best.s;
      return { kind: 'torrent', s: { infoHash: best.d.hash, name: t.name, title: t.title, description: t.description, behaviorHints: t.behaviorHints, sources: t.sources }, d: best.d };
    }
    if (best.d.kind === 'url') return { kind: 'url', url: best.s.url, name: (best.s.behaviorHints || {}).filename || '', s: best.s, d: best.d };
    return { kind: 'torrent', s: best.s, d: best.d };
  },

  /** Adds the torrent to the guest's Real-Debrid (when it isn't there) and, once it's ready, starts the download. */
  async ownTorrent(pick, v) {
    let x = Activity.byHash.get(pick.d.hash);
    if (!x || ((x.status === 'failed' || FAILED.includes(x.status)) && !pick.tried)) { pick.tried = true; x = await Activity.add(pick.s, v.ctx); }
    if (x && (x.status === 'failed' || FAILED.includes(x.status))) throw new Error('Your Real-Debrid couldn\'t get that torrent' + (x.error ? ' (' + x.error + ')' : '') + '.');
    if (!x || !DONE.includes(x.status)) return null;
    if (!x.info || !x.info.links || !x.info.links.length) x.info = await RD.call('GET', '/torrents/info/' + x.id);
    const files = torrentFiles(x.info).filter(f => isVideo(f.name));
    if (!files.length) throw new Error('Real-Debrid has no video in that torrent.');
    const se = v.ctx && v.ctx.type === 'series' ? new RegExp('S0*' + v.ctx.season + '[ ._-]?E0*' + v.ctx.episode + '(?!\\d)', 'i') : null;
    const f = files.find(z => z.name === v.fileName || z.name === v.name) || (se && files.find(z => se.test(z.name))) ||
      files.slice().sort((a, b) => (b.bytes || 0) - (a.bytes || 0))[0];
    return this.fetchHere({ link: f.link, name: f.name || '', title: v.title || '' });
  },

  async ownTick(s) {
    const o = s.own;
    if (!o || !o.path) return;
    const a = await Host.pc('room/avail', { path: o.path }).catch(() => null);
    if (a) Object.assign(o, { down: a.speed, have: a.have, size: a.size, prefix: a.avail, ranges: (a.ranges || []).map(x => [x[0], x[1]]) });
  },

  /** Guest: keeps their player with the host's (the host's time comes with every roster). */
  async follow(s) {
    if (!s.mine.open || !s.mine.ready || s.following || s.opening) return;
    if (Date.now() - (s.localAt || 0) < 1200) return;
    const host = s.play;
    if (s.pend) {
      // you just did something: wait until the host's word has it (or it's clearly not coming)
      const age = Date.now() - s.pend.at;
      const yours = s.pend.paused ? s.pend.t : s.pend.t + age / 1000;
      if (age < 8000 && !(host.paused === s.pend.paused && Math.abs(host.t + (host.paused ? 0 : (s.rtt || 0) / 2000) - yours) < 3)) return;
      s.pend = null;
    }
    s.following = true;
    try {
      const me = await Host.pc('room/cmd', {});
      if (!me.open || this.s !== s) return;
      // how old the host's position is: by the host's clock when we know it (a message held up behind the
      // video or on the relay arrives late by a different amount each time), else half a round trip
      let age = s.rtt / 2000;
      if (s.playAt && s.off != null) { const a = (Date.now() + s.off - s.playAt) / 1000; if (a > -0.5 && a < 8) age = Math.max(0, a); }
      const target = host.t + (host.paused ? 0 : age);
      const drift = me.t - target;
      if (Math.abs(drift) > 2.5) s.drifts = [];
      if (Math.abs(drift) > 2.5) { this.rlog('catching up: ' + Math.abs(drift).toFixed(1) + ' s ' + (drift > 0 ? 'ahead of' : 'behind') + ' ' + (s.hostName || 'the host') + ', going to ' + clock(target)); await this.cmdMine('seek', target); }
      if (host.paused !== me.paused && !me.ended) { s.drifts = []; this.rlog('catching up: ' + (host.paused ? 'pausing' : 'playing') + ' like ' + (s.hostName || 'the host')); await this.cmdMine(host.paused ? 'pause' : 'play', target); }
      // catch up gently (the players keep the pitch). Each change of speed is a moment the sound can stumble,
      // so only start on a steady reading (three in a row on the same side, the middle one 0.4 s or more off),
      // keep going until steadily back within 0.12 s (or past it), and never start again within 4 s
      const was = s.rate || 1, now = Date.now();
      s.drifts = (s.drifts || []).concat(drift).slice(-3);
      const ds = s.drifts.slice().sort((a, b) => a - b), mid = ds[1];
      const steady = ds.length === 3 && (ds[0] > 0) === (ds[2] > 0) && Math.abs(mid) >= 0.4;
      let rate = was;
      if (host.paused || Math.abs(drift) > 2.5) rate = 1;
      else if (was === 1) { if (steady && now - (s.rateAt || 0) > 4000) rate = mid > 0 ? 0.94 : 1.06; }
      else {
        // stop on a steady reading too: the last two both within 0.12 s, or both past the line (one stray reading isn't enough)
        const l2 = s.drifts.slice(-2), past = d => (d > 0) !== (was < 1);
        if (now - s.rateAt > 1500 && l2.length === 2 && (l2.every(d => Math.abs(d) < 0.12) || l2.every(past))) rate = 1;
        else if (now - s.rateAt > 1500 && past(drift) && Math.abs(drift) > 0.6) rate = 1;   // clearly overshot
      }
      if (rate !== was) {
        s.rate = rate; s.rateAt = now;
        if (rate !== 1) this.rlog('catching up gently: ' + Math.abs(mid).toFixed(1) + ' s ' + (mid > 0 ? 'ahead of ' : 'behind ') + (s.hostName || 'the host') + ', playing at ' + rate + 'x');
        else if (!host.paused) this.rlog('in step with ' + (s.hostName || 'the host') + ' again');
        await this.cmdMine('rate', rate);
      }
    } catch (e) { /* the player closed meanwhile */ } finally { s.following = false; }
  },

  onCmd(s, m) {
    if (m.cmd !== 'note') this.rlog((s.hostName || 'host') + ': ' + m.cmd + (m.cmd === 'close' ? '' : ' at ' + clock(m.t)) + (m.note ? ' (' + m.note + ')' : '') + ' (' + m.via + ')' + (s.mine.open ? '' : ', your player isn\'t open'));
    if (m.cmd === 'close') {
      if (s.mine.open && Side.on) s.keepPanel = { tab: Side.tab, wide: Side.wide };   // the next episode opens it again
      s.phase = 'lobby';
      if (s.mine.open) this.closeMine(s);
      return;
    }
    if (m.cmd === 'play' || m.cmd === 'pause' || m.cmd === 'seek') s.pend = null;   // someone's newer say
    if (m.cmd === 'play') { s.play.paused = false; s.brkUntil = 0; }
    if (m.cmd === 'pause') s.play.paused = true;
    if (m.cmd === 'seek' || m.cmd === 'play' || m.cmd === 'pause') { s.play.t = m.t; s.playAt = m.ht || 0; s.drifts = []; }
    if (m.cmd === 'play' && s.phase !== 'playing') s.phase = 'playing';
    if (s.mine.open) this.cmdMine(m.cmd, m.t, m.note);
  },

  // ---------------------------------------------------------------- this PC's player

  cmdMine(cmd, t, note) {
    return Host.pc('room/cmd', { cmd, t: t || 0, text: note || '' }).catch(() => null);
  },

  async pollMine(s) {
    if (!s.mine.open || s.opening) return;
    const r = await Host.pc('room/cmd', {}).catch(() => null);
    if (this.s !== s) return;
    if (!r || !r.open) { s.mine.open = false; s.mine.ready = false; return; }
    if (r.waiting && !s.mine.waiting) s.mine.waitSince = Date.now();
    Object.assign(s.mine, { t: r.t, at: Date.now(), len: r.len, paused: r.paused, waiting: r.waiting, ready: r.ready, ended: r.ended });
    if (r.len > 0 && s.video && !s.video.duration && s.host) s.video.duration = r.len;
  },

  /** Opens this PC's player on the room's video, paused; waits for the start of the video to be here first. */
  async openMine(s) {
    if (!s.video || s.opening || s.mine.open) return;
    s.opening = true;
    this.changed();
    try {
      for (let i = 0; i < 900; i++) {
        if (this.s !== s || !s.video) return;
        const st = this.myStats(s);
        if (st.size > 0 && st.prefix >= Math.min(st.size, 8 << 20) && (s.host || s.mode !== 'own' || (s.own && s.own.path))) break;
        await sleep(400);
      }
      Music.holdForVideo();
      s.mine = { open: true, ready: false, waiting: false, t: 0, len: 0, paused: true };   // before: its "ready" can come back first
      if (s.host) await Host.pc('room/playlocal', { path: s.video.path });
      else if (s.mode === 'own') await Host.pc('room/playlocal', { path: s.own.path });
      else await Host.pc('room/play', { title: s.video.title || '', label: s.video.label || '' });
      if (s.keepPanel) {   // the panel was open beside the last episode (a game, the chat): open it again
        const kp = s.keepPanel;
        s.keepPanel = null;
        setTimeout(() => { if (this.s === s && s.mine.open) Host.pc('room/panel', { on: 1, tab: kp.tab, wide: kp.wide ? 1 : 0 }).catch(() => null); }, 1500);
      }
    } catch (e) { s.mine.open = false; fail(e); } finally {
      s.opening = false;
      this.changed();
      if (!s.host && s.phase === 'playing') setTimeout(() => this.follow(s), 800);
    }
  },

  /** Player events from RD Wave (only a room's player sends them). */
  onPlayer(m) {
    const s = this.s;
    if (!s) return;
    if (m.ev === 'ready') { s.mine.ready = true; s.mine.open = true; if (m.len > 0 && s.host && s.video && !s.video.duration) s.video.duration = m.len; }
    if (m.ev === 'closed') { s.mine = { open: false, ready: false, waiting: false, t: m.t, len: m.len, paused: true }; }
    if (m.ev === 'waiting') { if (m.on && !s.mine.waiting) s.mine.waitSince = Date.now(); s.mine.waiting = !!m.on; }
    if (s.host) this.hostEvent(s, null, m);
    else {
      if (m.ev === 'play' || m.ev === 'pause' || m.ev === 'seek') {
        s.localAt = Date.now(); s.play.t = m.t; if (m.ev !== 'seek') s.play.paused = m.ev === 'pause';
        s.playAt = s.off != null ? Date.now() + s.off : 0; s.drifts = [];
        s.pend = { t: m.t, paused: s.play.paused, at: Date.now() };
        this.rlog('you: ' + m.ev + ' at ' + clock(m.t));
      }
      if (m.ev === 'closed' && s.phase === 'playing' && Date.now() - (s.closingMine || 0) > 4000) s.selfClosed = true;   // you closed it: stay out until you join again
      this.sendHost({ type: 'ev', ev: m.ev, t: m.t, on: m.on });
      if (m.ev === 'ready' && s.phase === 'playing') setTimeout(() => this.follow(s), 300);
    }
    this.changed();
  },

  myStats(s) {
    const v = s.video;
    const st = { mode: s.host ? 'host' : s.mode, down: 0, up: 0, have: 0, size: v ? v.size : 0, prefix: 0, pos: 0,
      player: s.mine.open, ready: s.mine.ready, waiting: s.mine.waiting, note: '' };
    const posOf = size => (s.mine.open && s.mine.len > 0 ? Math.floor(Math.min(1, s.mine.t / s.mine.len) * size) : 0);
    if (s.host) {
      const c = s.copy || {};
      st.down = c.down || 0;
      st.have = c.have || 0;
      st.size = c.size || st.size;
      st.pos = posOf(st.size);
      st.prefix = Spans.end(s.ranges || [], st.pos);
      st.whole = Spans.total(s.ranges || []);
      st.up = [...s.members.values()].reduce((a, m) => a + (m.up || 0), 0);
      if (s.picking) st.note = s.picking.note;
    } else if (s.mode === 'own') {
      const o = s.own || {};
      st.down = o.down || 0;
      st.have = o.have || 0;
      st.size = o.size || st.size;
      st.prefix = o.prefix || 0;
      st.pos = posOf(st.size);
      st.note = o.note || '';
    } else {
      const r = s.recv || {};
      st.down = Math.round(r.rate || 0) + (s.bt ? s.bt.speed || 0 : 0);
      if (s.bt && s.bt.note) st.note = s.bt.note;
      st.have = r.have || 0;
      st.prefix = r.prefix || 0;
      st.pos = r.pos || 0;
      if (r.size) st.size = r.size;
      if (r.alt) st.alt = true;
      // what comes without the guests helping: to tell when the help can stop
      const helped = Object.keys(r.wants || {}).some(id => id !== s.hostId);
      st.base = r.alt ? 0 : helped ? Math.round(((r.srcRate || {})[s.hostId] || 0) + (s.bt ? s.bt.speed || 0 : 0)) : st.down;
    }
    // for sharing between guests: which file this is (its size), what of it is here, whether a game holds us back
    st.gaming = !!s.gaming;
    if (typeof Voice !== 'undefined' && Voice.on && Voice.reachable(s)) st.mic = Voice.mode() === 'open' && Voice.muted ? 'muted' : true;
    if (s.host) { if (v && v.size) { st.fid = String(v.size); st.ranges = this.fewRanges(s.ranges || []); } }
    else {
      const c = this.myCopy(s);
      if (c) { st.fid = c.fid; st.fname = c.name; st.ranges = this.fewRanges(c.ranges); }
      st.helping = s.help ? [...s.help.values()].map(hp => ({ to: hp.to, rate: hp.rate || 0, via: hp.via })) : [];
      st.up = st.helping.reduce((a, x) => a + x.rate, 0);
    }
    return st;
  },
  /** The biggest stretches only (the roster goes out every second): fewer than there are, never more. */
  fewRanges(list) {
    if (list.length <= 32) return list.map(x => [x[0], x[1]]);
    return list.slice().sort((a, b) => (b[1] - b[0]) - (a[1] - a[0])).slice(0, 32).sort((a, b) => a[0] - b[0]).map(x => [x[0], x[1]]);
  },

  /** Whether a copy arrives fast enough to play through without stopping, and if not, how long until it would.
      ref: the host's figures, for a guest who gets it from the host (once caught up, it comes as fast as the host gets it). */
  health(st, v, ref) {
    if (!v || !st) return { lvl: 'idle', text: 'Nothing picked yet', ratio: 0 };
    if (st.note) return { lvl: 'idle', text: st.note, ratio: 0 };
    const size = st.size || v.size;
    if (!size) return { lvl: 'idle', text: 'Starting…', ratio: 0 };
    if (st.prefix >= size || st.have >= size) return { lvl: 'good', text: 'All here', ratio: 1 };
    if (!v.duration) return { lvl: 'idle', text: st.down > 0 ? 'Checking the video\'s length…' : 'Starting…', ratio: 0 };
    const need = size / v.duration;   // bytes a second the video plays through
    let speed = st.down || 0;
    const caughtUp = ref && !st.alt && (st.mode === 'relay' || st.mode === 'torrent') && (st.have || 0) >= (ref.whole || 0) - (2 << 20);
    if (caughtUp) speed = Math.max(speed, ref.down || 0);
    if (speed <= 0) return { lvl: st.have > 0 ? 'bad' : 'idle', text: st.have > 0 ? 'Not coming in right now' : 'Starting…', ratio: 0, slow: st.have > 0 };
    const ratio = Math.min(1, speed / need);
    const pos = st.pos || 0;
    const ahead = Math.max(0, st.prefix - pos);
    const startNeed = Math.min(size - pos, Math.max(8 << 20, need * 10));   // the player opens with ~10 s in hand
    if (speed >= need * 1.08) {
      if (ahead < startNeed) return { lvl: 'warn', text: 'Fast enough · getting the start', ratio };
      return { lvl: 'good', text: 'Fast enough · ' + (speed / need).toFixed(1) + '× needed', ratio };
    }
    // slower than the video plays: smooth only if what's here lasts until the rest arrives
    const left = Math.max(0, size - st.prefix);
    const wait = (left * (need - speed) - ahead * speed) / (speed * need);
    if (wait <= 0 && ahead >= startNeed) return { lvl: 'good', text: 'Enough is here to play through', ratio: 1 };
    if (wait > 4 * 3600) return { lvl: 'bad', text: 'Too slow to keep up', ratio, slow: true };
    const mins = wait < 90 ? Math.max(1, Math.round(wait / 10) * 10) + ' s' : Math.round(wait / 60) + ' min';
    return wait <= 180 ? { lvl: 'warn', text: 'Smooth in about ' + mins, ratio, slow: true } : { lvl: 'bad', text: 'Too slow: smooth in about ' + mins, ratio, slow: true };
  },

  // ---------------------------------------------------------------- the page

  changed() {
    if (this.drawQueued) return;
    this.drawQueued = true;
    requestAnimationFrame(() => { this.drawQueued = false; this.draw(); this.badge(); });
  },

  badge() {
    const b = document.querySelector('.cat[data-cat="together"] span');
    if (!b) return;
    let c = b.querySelector('.count');
    const n = this.s ? this.members() : 0;
    if (n && !c) { c = h('b.count'); b.append(c); }
    if (c) { if (n) c.textContent = n; else c.remove(); }
  },

  view() {
    const v = h('div.view.together');
    this.root = v;
    this.sig = null;
    this.draw();
    App.timers.push(() => { if (this.root === v) this.root = null; });
    return v;
  },

  /** Redraws the Together page: rebuilt when its shape changes, otherwise only the moving parts. */
  draw() {
    const v = this.root;
    if (!v) return;
    if (!v.isConnected && this.sig !== null) { this.root = null; return; }   // left the page
    const s = this.s;
    const r = s && (s.host ? this.roster(s) : s.roster);
    const ids = r ? (r.members || []).map(m => m.id).join(',') : '';
    const sig = !s ? 'out' : [s.status, s.host, s.mode, s.video ? s.video.name + s.video.at : '', s.phase, ids, !!s.picking, s.opening, s.mine.open].join('|');
    if (sig !== this.sig) {
      const had = document.activeElement && v.contains(document.activeElement) ? document.activeElement.dataset.key : null;
      this.sig = sig;
      v.innerHTML = '';
      this.cards = new Map();
      v.append(s ? this.lobby(s, r) : this.outside());
      if (had) { const f = v.querySelector('[data-key="' + had + '"]'); if (f) f.focus({ preventScroll: true }); }
    }
    if (s) this.update(s, r);
  },

  outside() {
    const name = h('input.field', { value: this.name(), placeholder: 'Your name', maxlength: 24, 'data-key': 'name',
      oninput: e => Store.set('wave.roomName', e.target.value.trim()) });
    const code = h('input.field.codein', { placeholder: 'K7Q M2P', maxlength: 8, 'data-key': 'code', autocomplete: 'off', spellcheck: false,
      oninput: e => { const c = this.normal(e.target.value).slice(0, 6); e.target.value = c.length > 3 ? c.slice(0, 3) + ' ' + c.slice(3) : c; },
      onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); join(); } } });
    const join = async () => {
      if (!await this.askName()) return;
      try { await this.join(code.value); } catch (e) { fail(e); }
    };
    const hostIt = async () => {
      if (!await this.askName()) return;
      try { await this.host(); } catch (e) { fail(e); }
    };
    return h('div.page', null,
      h('h1', null, 'Watch together'),
      h('div.sub', null, 'Watch in sync with friends on their own PCs or phones. Whoever pauses, skips or plays does it for everyone. ',
        'Friends don\'t need Real-Debrid: your RD Wave sends them the video directly while it downloads.'),
      h('div.namebox', null, h('label', null, 'Your name in rooms'), name),
      h('div.duo', null,
        h('div.panel.rcard', null,
          h('div.tile', { html: icon('broadcast') }),
          h('h2', null, 'Host a room'),
          h('p', null, 'You get a code to send your friends, and you pick what everyone watches.'),
          h('div.grow'),
          h('div', null, h('button.btn.primary.f', { 'data-key': 'host', onclick: hostIt, html: icon('group') + '<span>Host a room</span>' }))),
        h('div.panel.rcard', null,
          h('div.tile', { html: icon('door') }),
          h('h2', null, 'Join a room'),
          h('p', null, 'Type the code your friend sent you.'),
          code,
          h('div', null, h('button.btn.primary.f', { 'data-key': 'join', onclick: join, html: icon('door') + '<span>Join</span>' })))));
  },

  /** Host or Join without a name: asks for it there and then (and keeps it), instead of sending you to look for the box. */
  askName() {
    if (this.name()) return Promise.resolve(true);
    return modal(done => {
      const ok = () => {
        const v = f.value.trim().slice(0, 24);
        if (!v) { f.focus(); return; }
        Store.set('wave.roomName', v);
        const box = document.querySelector('.together [data-key="name"]');
        if (box) box.value = v;
        done(true);
      };
      const f = h('input.field.f', { placeholder: 'Your name', maxlength: 24, autocomplete: 'nickname',
        onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); ok(); } } });
      return h('div.box.panel', null,
        h('h2', null, 'What should the others call you?'),
        h('p', null, 'Your name shows next to you in the room. You can change it later on this page.'),
        f,
        h('div.acts', null, btn('quiet', null, 'Cancel', () => done(false)), btn('primary', null, 'Continue', ok)));
    });
  },

  lobby(s, r) {
    const page = h('div.page');
    // the code, who's here, leave
    const code = h('div.roomcode', { title: 'The room\'s code' }, ...[...s.code].map((c, i) => i === 3 ? [h('i'), h('b', null, c)] : h('b', null, c)).flat());
    const status = h('span.pill.live', null, h('span.dot'), h('span.txt'));
    const head = h('div.lobbyhead', null,
      h('div', null, h('div.kicker', null, s.host ? 'Your room' : (s.hostName ? s.hostName + '\'s room' : 'Room')), code),
      h('div.headside', null,
        status,
        h('button.btn.f', { 'data-key': 'copy', html: icon('copy') + '<span>Copy code</span>', onclick: () => Host.copy(this.pretty(s.code)).then(() => toast('Copied. Send it to your friends.')).catch(() => toast(this.pretty(s.code))) }),
        h('button.btn.quiet.f', { 'data-key': 'leave', html: icon('back') + '<span>' + (s.host ? 'Close the room' : 'Leave') + '</span>', onclick: async () => {
          if (s.host && s.members.size && !await confirmBox('Close the room?', 'Everyone in it leaves, and their players stop.', 'Close it', true)) return;
          this.leave();
        } })));
    page.append(head);

    if (!s.host && s.status === 'looking') {
      page.append(h('div.panel.nowcard.searching', null, h('span.spinner'), h('div', null, h('div.t1', null, 'Looking for the room…'), h('div.t3', null, 'Checking code ' + this.pretty(s.code) + '. The host\'s RD Wave has to be open.'))));
      return page;
    }
    if (!s.host && s.status === 'notfound') {
      page.append(h('div.panel.nowcard', null, h('div', null, h('div.t1', null, 'No room with that code is open'), h('div.t3', null, 'Check the code with your friend, and that their room is still open. Still looking…'))),
        h('div', null, h('button.btn.f', { 'data-key': 'retry', onclick: () => { const c = s.code; this.join(c).catch(fail); }, html: icon('refresh') + '<span>Try again</span>' })));
      return page;
    }

    // what's on, and what comes next
    page.append(this.nowCard(s));
    this.upEl = s.video ? h('div.panel.upnext') : null;
    if (this.upEl) page.append(this.upEl);
    // a break, and the vote on what to watch (party.js)
    if (typeof Party !== 'undefined') page.append(Party.view());

    // start / stop, right under what's on
    const bar = h('div.startbar');
    page.append(bar);

    // the room's music (tunes.js)
    if (typeof Tunes !== 'undefined') page.append(Tunes.view());

    // everyone
    const grid = h('div.members');
    for (const m of (r && r.members) || []) {
      const c = this.memberCard(s, m);
      this.cards.set(m.id, c);
      grid.append(c.el);
    }
    if (s.host && !s.members.size) grid.append(h('div.panel.member.invite', null, h('div.tile', { html: icon('group') }), h('div', null, h('div.nm', null, 'Waiting for friends'), h('div.role', null, 'Send them the code ' + this.pretty(s.code) + '. They open RD Wave, go to Together and type it in.'))));
    page.append(grid);
    // voice chat (filled in by update)
    this.voiceEl = typeof Voice !== 'undefined' && Host.kind !== 'web' ? h('div.panel.voicebar') : null;
    if (this.voiceEl) page.append(this.voiceEl);
    // who sends whom pieces (filled in by update)
    this.shareEl = h('div.share-note', { style: { display: 'none' } });
    this.shareKey = '';
    page.append(this.shareEl);

    this.startEls = { bar, text: h('div.summary') };
    if (s.video) {
      if (s.host) {
        if (s.phase === 'lobby') bar.append(h('button.btn.primary.big.f', { 'data-key': 'start', onclick: () => this.start(s).catch(fail), html: icon('play') + '<span>' + (s.lastT > 30 ? 'Carry on from ' + clock(s.lastT) : 'Start watching') + '</span>' }));
        else if (s.phase === 'starting') bar.append(h('button.btn.primary.big', { disabled: true, html: '<span class="spinner"></span><span>Starting…</span>' }));
        else {
          if (!s.mine.open && !s.opening) bar.append(h('button.btn.primary.big.f', { 'data-key': 'back', onclick: () => this.openMine(s).then(() => this.follow(s)), html: icon('play') + '<span>Back to the video</span>' }));
          bar.append(h('button.btn.danger.f', { 'data-key': 'stop', onclick: () => this.stopAll(s).catch(fail), html: icon('pause') + '<span>Stop for everyone</span>' }));
        }
      } else if (s.phase === 'playing' && !s.mine.open) {
        bar.append(h('button.btn.primary.big.f', { 'data-key': 'back', disabled: !!s.opening, onclick: () => { s.selfClosed = false; this.openMine(s); }, html: icon('play') + '<span>' + (s.opening ? 'Opening…' : 'Join the video') + '</span>' }));
      }
      bar.append(this.startEls.text);
    }
    if (!bar.childNodes.length) bar.remove();
    return page;
  },

  nowCard(s) {
    const v = s.video;
    if (s.host && s.picking) {
      return h('div.panel.nowcard', null, h('span.spinner'), h('div', null, h('div.t1', null, s.picking.title), h('div.t2.note', null, s.picking.note)));
    }
    if (!v) {
      if (!s.host) return h('div.panel.nowcard.empty2', null, h('div.tile', { html: icon('film', true) }), h('div', null, h('div.t1', null, 'Nothing picked yet'), h('div.t3', null, (s.hostName || 'The host') + ' is choosing what to watch.')));
      return h('div.panel.nowcard.empty2', null,
        h('div.tile', { html: icon('film', true) }),
        h('div', null, h('div.t1', null, 'Pick something to watch'),
          h('div.t3', null, 'Open any film or episode and press Watch together on a source, or pick one of your downloads.')),
        h('div.acts2', null,
          h('button.btn.primary.f', { 'data-key': 'browse', onclick: () => App.setCat('series'), html: icon('find') + '<span>Browse</span>' }),
          h('button.btn.f', { 'data-key': 'fromdl', onclick: () => this.pickDownload().catch(fail), html: icon('down') + '<span>From downloads</span>' })));
    }
    const right = h('div.acts2');
    if (s.host && s.phase === 'lobby') {
      right.append(h('button.btn.f', { 'data-key': 'change', onclick: () => App.setCat('series'), html: icon('find') + '<span>Change</span>' }),
        h('button.btn.quiet.f', { 'data-key': 'fromdl', onclick: () => this.pickDownload().catch(fail), html: icon('down') + '<span>Downloads</span>' }));
    }
    if (!s.host) {
      const own = RD.hasAuth();
      right.append(h('div.modes', null,
        h('button.chip.f' + (s.mode === 'relay' ? '.on' : ''), { 'data-key': 'relay', onclick: () => this.setMode('relay'), title: 'Your friend\'s RD Wave sends it to you' }, 'From ' + (s.hostName || 'the host')),
        h('button.chip.f' + (s.mode === 'own' ? '.on' : ''), { 'data-key': 'own', disabled: !own, onclick: () => this.setMode('own'), title: own ? 'Torrentio finds the same release, your Real-Debrid downloads it, then you download it from Real-Debrid' : 'Connect Real-Debrid to use your own' }, 'My Real-Debrid'),
        Torrent.available() ? h('button.chip.f' + (s.mode === 'torrent' ? '.on' : ''), { 'data-key': 'torrent', onclick: () => this.setMode('torrent'), title: 'Also get it from the people sharing the torrent (Torrentio), as Stremio does. ' + (s.hostName || 'The host') + ' still sends what\'s missing.' }, 'Torrentio') : null));
    }
    const playing = s.phase === 'playing' ? h('div.t2.live', null, h('span.dot'), h('span.clock', null, 'Watching')) : null;
    return h('div.panel.nowcard', null,
      h('div.poster2', { html: icon('film', true) }),
      h('div', { style: { minWidth: 0 } },
        h('div.t1', null, v.title || v.name),
        v.label ? h('div.t2', null, v.label) : null,
        h('div.t3', { title: v.name }, v.name + '  ·  ' + fmtBytes(v.size) + (v.duration ? '  ·  ' + clock(v.duration) : '')),
        playing),
      right);
  },

  memberCard(s, m) {
    const hue = [...m.name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
    const ring = h('div.health');
    const down = h('span.n'), up = h('span.n'), amount = h('span'), state = h('span.hl'), role = h('div.role'), bar = h('div.bar', null, h('i'));
    const el = h('div.panel.member' + (m.id === s.id ? '.me' : ''), null,
      h('div.avatar', { style: { '--h': hue } }, (m.name || '?').trim().charAt(0).toUpperCase(), h('span.vmic', { html: icon('mic') })),
      h('div.who', null, h('div.nm', null, m.name + (m.id === s.id ? ' (you)' : '')), role),
      ring,
      h('div.speeds', null,
        h('span.down', { title: 'Coming in' }, h('span', { html: icon('down') }), down),
        h('span.up', { title: 'Sending out' }, h('span', { html: icon('upload') }), up)),
      bar,
      h('div.foot', null, amount, state),
      m.id !== s.id && typeof Voice !== 'undefined' ? Voice.personControl(m.id) : null);   // how loud they are, for you
    return { el, ring, down, up, amount, state, role, bar };
  },

  /** The coming episodes: the host picks how many to have ready; everyone sees how far along they are. */
  drawUpNext(s, r) {
    const el = this.upEl;
    if (!el || !el.isConnected) return;
    const v = s.video;
    const ep = !!v && ((v.ctx && v.ctx.type === 'series') || !!Next.ep(v.fileName || v.name) || !!Next.ep(v.title));
    el.hidden = !ep;
    if (!ep) return;
    const list = s.host ? s.queue : ((r && r.queue) || []);
    const pct = (a, b) => b > 0 ? Math.min(100, Math.floor(a / b * 100)) : 0;
    const rows = list.map(q => {
      let st;
      if (q.state === 'fetching') st = q.note || 'Getting it…';
      else if (q.state === 'failed') st = q.note || 'Couldn\'t get it';
      else if (s.host) st = q.size && q.have >= q.size ? 'Ready' : 'Downloading here ' + pct(q.have || 0, q.size) + '%';
      else if (s.preDone[q.name + '|' + q.size]) st = 'Here, ready to play';
      else if (s.pre && s.pre.n === q.n) st = 'Coming to you ' + pct(Spans.total(s.pre.ranges), q.size) + '%';
      else st = Host.kind === 'pc' && s.mode === 'relay' ? 'Comes to you once this one has' : 'Comes when it starts';
      return h('div.uprow' + (q.state === 'failed' ? '.bad' : ''), null, h('b', null, q.label || q.title || q.name), h('span', null, st));
    });
    const sig = JSON.stringify([rows.map(x => x.textContent), s.host && s.preN, s.phase]);
    if (sig === this.upSig) return;
    this.upSig = sig;
    el.innerHTML = '';
    const head = h('div.uphead', null, h('b', null, 'Up next'));
    if (s.host) {
      const chips = h('div.modes', null, h('span.uplabel', null, 'Have ready'),
        [0, 1, 2, 3, 4, 6].map(n => h('button.chip' + (s.preN === n ? '.on' : ''), { type: 'button', title: n ? 'The next ' + n + ' episode' + (n > 1 ? 's' : '') + ', downloaded here and sent to everyone ahead of time' : 'Nothing ahead', onclick: () => this.setPreload(n) }, String(n))));
      head.append(chips);
      if (s.phase !== 'lobby') head.append(h('button.btn.f', { type: 'button', 'data-key': 'nextep', disabled: !!s.advancing, onclick: () => this.nextEp(s, s.name), html: icon('next') + '<span>Next episode</span>' }));
    }
    el.append(head);
    if (rows.length) rows.forEach(x => el.append(x));
    else el.append(h('div.t3', null, s.host ? (s.preN ? (s.filling ? 'Looking for the next episode…' : 'Nothing found after this one.') : 'Pick how many episodes to have ready, so the next one starts straight away.') : (s.hostName || 'The host') + ' hasn\'t lined anything up.'));
  },

  update(s, r) {
    this.drawUpNext(s, r);
    if (typeof Party !== 'undefined') Party.draw(s);
    if (!r) return;
    const v = s.video;
    let worst = null;
    const order = { good: 0, idle: 1, warn: 2, bad: 3 };
    const hostM = (r.members || []).find(m => m.host);
    const ref = s.host ? this.myStats(s) : hostM && hostM.stats;
    for (const m of r.members || []) {
      const c = this.cards && this.cards.get(m.id);
      if (!c) continue;
      const st = m.id === s.id ? this.myStats(s) : (m.stats || {});
      const hl = this.health(st, v, m.host ? null : ref);
      const modeText = m.host ? 'Host' + (st.down > 0 && st.have < (st.size || 1) ? ' · downloading' : '') : st.mode === 'own' ? 'Own Real-Debrid' : st.mode === 'torrent' ? 'Torrentio + ' + (s.host ? 'you' : (s.hostName || 'the host')) : 'From ' + (s.host ? 'you' : (s.hostName || 'the host'));
      const linkText = m.id !== s.id && !m.host && m.link === 'relay' && st.mode !== 'own' ? ' · connecting…' : '';
      // game mode holds someone back from sending others pieces: everyone else sees it on their row
      const gameText = st.gaming && m.id !== s.id ? (m.host ? ' · game mode: only sends their own copy' : ' · game mode: not sending to others') : '';
      c.role.textContent = (m.online === false ? 'Not responding · ' : '') + modeText + linkText + (st.player ? (st.waiting ? ' · waiting' : st.ready ? ' · in the player' : ' · opening') : '') + gameText;
      c.el.classList.toggle('off', m.online === false);
      if (typeof Voice !== 'undefined') {   // in voice: a mic by the name; talking: a green ring round the letter
        const mic = m.id === s.id ? (Voice.on ? (Voice.mode() === 'open' && Voice.muted ? 'muted' : true) : false) : m.online === false ? false : st.mic;
        c.el.classList.toggle('invoice', !!mic);
        c.el.classList.toggle('muted', mic === 'muted');
        c.el.classList.toggle('talking', Voice.talkers.has(m.id) || (m.id === s.id && Voice.talking));
      }
      c.down.textContent = st.down > 0 ? fmtSpeed(st.down) : '—';
      c.up.textContent = st.up > 0 ? fmtSpeed(st.up) : '—';
      const size = st.size || (v && v.size) || 0;
      const pct = size ? Math.min(100, (st.have || 0) * 100 / size) : 0;
      c.amount.textContent = v ? (size ? fmtBytes(st.have || 0) + ' of ' + fmtBytes(size) + ' · ' + Math.floor(pct) + '%' : '—') : '';
      c.bar.firstChild.style.width = pct + '%';
      c.state.textContent = hl.text;
      c.state.className = 'hl ' + hl.lvl;
      this.drawRing(c.ring, hl);
      if (v && (worst == null || order[hl.lvl] > order[worst.hl.lvl])) worst = { hl, name: m.id === s.id ? 'You' : m.name };
    }
    this.drawShare(s, r);
    if (typeof Voice !== 'undefined') Voice.drawBar(s, this.voiceEl);
    // the live line and the summary next to Start
    const pill = this.root && this.root.querySelector('.pill .txt');
    if (pill) {
      const n = (r.members || []).length;
      pill.textContent = s.sig.up() ? (n === 1 ? 'Only you so far' : n + ' in the room') : 'Connecting…';
    }
    const clk = this.root && this.root.querySelector('.nowcard .clock');
    if (clk && v) clk.textContent = (s.play.paused ? 'Paused at ' : 'Watching · ') + clock(s.play.t) + (v.duration ? ' of ' + clock(v.duration) : '');
    if (this.startEls && this.startEls.text && v) {
      let t = '';
      if (s.phase === 'lobby') {
        if (!worst) t = '';
        else if (worst.hl.lvl === 'good') t = 'Everyone can watch without stopping.';
        else if (worst.hl.lvl === 'warn') t = worst.name + ': ' + worst.hl.text.toLowerCase() + '. You can start now; everyone waits for whoever falls behind.';
        else if (worst.hl.lvl === 'bad') t = worst.name + (worst.name === 'You' ? ' are' : ' is') + ' too slow to keep up yet. Starting now means stops while it catches up.';
        else t = 'Getting everyone\'s copy going…';
        if (!s.host) t = (s.hostName || 'The host') + ' starts it for everyone. ' + t;
      } else if (s.phase === 'starting') t = 'Opening everyone\'s player…';
      else if (s.autoPaused) t = 'Paused while someone catches up.';
      this.startEls.text.textContent = t;
    }
  },

  /** "Ana is sending to Bo · 3.1 MB/s": the guests helping someone slower, as the host paired them. */
  drawShare(s, r) {
    const el = this.shareEl;
    if (!el) return;
    const all = r.members || [];
    const nm = id => id === s.id ? 'You' : (all.find(x => x.id === id) || {}).name || 'Someone';
    const lines = (r.share || []).map(p => {
      const st = p.from === s.id ? this.myStats(s) : ((all.find(x => x.id === p.from) || {}).stats || {});
      const hp = (st.helping || []).find(x => x.to === p.to) || {};
      const from = nm(p.from), to = p.to === s.id ? 'you' : nm(p.to);
      const via = hp.via === 'host' ? ' through ' + (s.host ? 'you' : (s.hostName || 'the host')) : '';
      const sw = p.sw ? ' (' + (p.to === s.id ? 'you' : to) + ' switched to ' + (p.from === s.id ? 'your' : from + '\'s') + ' release of it)' : '';
      return from + (from === 'You' ? ' are' : ' is') + ' sending to ' + to + via + (hp.rate ? ' · ' + fmtSpeed(hp.rate) : '') + sw;
    });
    const key = lines.join('\n');
    if (key === this.shareKey) return;
    this.shareKey = key;
    el.style.display = lines.length ? '' : 'none';
    el.replaceChildren(...lines.map(t => h('div.line', null, h('span.sn-ic', { html: icon('upload') }), h('span', null, t))));
  },

  drawRing(el, hl) {
    const sym = { good: 'M7 12.5l3.2 3.2L17 8.8', warn: 'M12 7.5V12l3 1.8', bad: 'M12 7v6.2M12 16.6v.2', idle: 'M7.5 12h.01M12 12h.01M16.5 12h.01' }[hl.lvl];
    const sig = hl.lvl + Math.round((hl.ratio || 0) * 40);
    if (el.dataset.sig === sig) return;
    el.dataset.sig = sig;
    el.className = 'health ' + hl.lvl;
    const C = 2 * Math.PI * 19;
    const arc = hl.lvl === 'idle' ? 0 : Math.max(0.06, hl.ratio || 0);
    el.innerHTML = '<svg class="ring" viewBox="0 0 46 46"><circle class="track" cx="23" cy="23" r="19"/><circle class="arc" cx="23" cy="23" r="19" stroke-dasharray="' +
      (arc * C).toFixed(1) + ' ' + C.toFixed(1) + '"/></svg>' +
      '<svg class="sym" viewBox="0 0 24 24">' + (hl.lvl === 'warn' ? '<circle cx="12" cy="12" r="7.5"/>' : '') + '<path d="' + sym + '"/></svg>';
  },

  /** Host: one of this PC's downloads as the room's video. */
  async pickDownload() {
    const list = await Downloads.load();
    const items = ((list && list.items) || []).filter(it => it.media && (it.state === 'done' || it.state === 'downloading' || it.state === 'paused'));
    if (!items.length) { toast('There are no videos in Downloads yet. Pick a source instead.'); return; }
    const i = await choose('Which video?', items.map(it => (it.title || it.name) + '  ·  ' + fmtBytes(it.bytes) + (it.state === 'done' ? '' : '  ·  ' + Math.floor(it.pct) + '%')));
    if (i == null) return;
    const it = items[i];
    if (it.state === 'paused' && it.canResume) await Host.pc('resume', { path: it.path }).catch(() => null);
    await this.pick({ path: it.path, name: it.name, size: it.bytes }, it.title || it.name, Plays.find ? Plays.find(it.link, it.name) : null);
  }
};

Host.on('player', m => Room.onPlayer(m));
addEventListener('pagehide', () => Room.leave());

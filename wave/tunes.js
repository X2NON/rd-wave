/* Music in a room: songs from YouTube and YouTube Music, heard by everyone at the same time.
   Nothing is passed on between devices: each person's RD Wave plays the song in YouTube's own embedded
   player, and the host keeps one clock (which song, where in it, playing or paused) that every player follows,
   its own included. Anyone in the room can add songs, skip or pause; the host's word settles it.
   Messages are room 'soc' messages with k: 'music'. */

const TUNES_MAX = 300;                // songs in the queue, at most
const TUNES_ID = /^[A-Za-z0-9_-]{11}$/;

const TUNES_FRAME = 'https://app.rdwave';   // the PC app serves yt.html here (see WaveWindow); the phone's own page is there already

/** On the PC: YouTube's player in yt.html, driven by messages; answers like YT.Player for what Tunes uses. */
class TunesFrame {
  constructor(frame, events) {
    this.f = frame; this.ev = events;
    this.s = { st: -1, t: 0, d: 0 }; this.at = performance.now();
    this.h = e => {
      if (e.source !== frame.contentWindow || e.origin !== TUNES_FRAME) return;
      const m = e.data;
      if (!m || m.rdw !== 1) return;
      if (m.ev === 'ready') events.onReady();
      else if (m.ev === 'state') { this.s = { st: m.st, t: +m.t || 0, d: +m.d || 0 }; this.at = performance.now(); }
      else if (m.ev === 'change') { this.s.st = m.st; events.onStateChange({ data: m.st }); }
      else if (m.ev === 'error') events.onError({ data: m.code });
      else if (m.ev === 'noapi') events.onNoApi();
    };
    addEventListener('message', this.h);
  }
  send(m) { m.rdw = 1; try { this.f.contentWindow.postMessage(m, TUNES_FRAME); } catch (e) { /* not loaded yet */ } }
  mark(st, t) { this.s.st = st; this.s.t = t; this.at = performance.now(); }
  loadVideoById(o) { this.mark(3, o.startSeconds || 0); this.send({ cmd: 'load', id: o.videoId, at: o.startSeconds || 0 }); }
  cueVideoById(o) { this.mark(5, o.startSeconds || 0); this.send({ cmd: 'cue', id: o.videoId, at: o.startSeconds || 0 }); }
  playVideo() { this.send({ cmd: 'play' }); }
  pauseVideo() { this.send({ cmd: 'pause' }); }
  seekTo(t) { this.mark(this.s.st, t); this.send({ cmd: 'seek', at: t }); }
  setVolume(v) { this.send({ cmd: 'vol', v }); }
  isMuted() { return false; }
  unMute() { }
  getPlayerState() { return this.s.st; }
  getCurrentTime() { return this.s.t + (this.s.st === 1 ? (performance.now() - this.at) / 1000 : 0); }
  getDuration() { return this.s.d; }
  destroy() { removeEventListener('message', this.h); }
}

const Tunes = {
  // every device: the room's music as the host last said
  list: [],          // { id, t: title, a: artist, by: who added it, d: length in seconds (once known) }
  lv: 0,             // the list's version
  i: 0, on: false, pos: 0, at: 0,   // the song, playing?, where it was at performance.now() = at
  ver: 0,
  // the host: the clock
  H: null,
  // this device's player
  yt: null, apiP: null, ready: false, loadedId: '', lastSeek: 0, state: -1, err: '', errId: '',
  dock: null, card: null, timer: 0, busy: '',

  /** Room music is actually playing here, and can be heard (for the waves). */
  audible() { return !!(Room.s && this.on && this.state === 1 && this.vol() > 0); },
  vol() { const v = Number(Store.get('wave.tunesVol', 70)); return isFinite(v) ? Math.max(0, Math.min(100, v)) : 70; },
  cur() { return this.list[this.i] || null; },
  expected() { return this.on ? this.pos + (performance.now() - this.at) / 1000 : this.pos; },
  active() { return !!(Room.s && this.list.length); },

  // ---------------------------------------------------------------- links

  /** What a pasted link points at: { v: a song's id, list: a playlist's id } (either may be missing). */
  parse(raw) {
    const text = String(raw || '').trim();
    if (TUNES_ID.test(text)) return { v: text };
    let u;
    try { u = new URL(/^https?:\/\//i.test(text) ? text : 'https://' + text); } catch (e) { return null; }
    const host = u.hostname.replace(/^(www|m|music)\./, '');
    let v = '', list = u.searchParams.get('list') || '';
    if (host === 'youtu.be') v = u.pathname.slice(1, 12);
    else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      v = u.searchParams.get('v') || '';
      const p = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/);
      if (p) v = p[1];
    } else return null;
    if (!TUNES_ID.test(v)) v = '';
    if (!/^[A-Za-z0-9_-]{10,64}$/.test(list)) list = '';
    if (list.startsWith('WL') || list === 'LL' || list === 'LM') list = '';   // Watch later / liked: private, can't be read
    return v || list ? { v, list } : null;
  },

  /** A song's title and channel from YouTube (null: it doesn't exist, or it can't play outside YouTube). */
  async meta(id) {
    try {
      const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id));
      if (!r.ok) return r.status === 401 || r.status === 403 || r.status === 404 ? null : { id, t: '', a: '' };
      const j = await r.json();
      return { id, t: String(j.title || '').slice(0, 120), a: String(j.author_name || '').replace(/ - Topic$/, '').slice(0, 60) };
    } catch (e) { return { id, t: '', a: '' }; }   // no answer: add it anyway, the player will tell
  },

  /** The songs in a playlist or album: a small player of our own reads it (YouTube gives up to 200). */
  async playlist(list) {
    if (Host.kind === 'pc') return this.playlistPc(list);
    await this.api();
    return new Promise((resolve, reject) => {
      const box = h('div', { style: { position: 'fixed', left: '-400px', top: '0', width: '200px', height: '200px', opacity: '0', pointerEvents: 'none' } });
      const slot = h('div');
      box.append(slot);
      document.body.append(box);
      let p = null;
      const done = (ids, err) => { clearTimeout(t); try { p && p.destroy(); } catch (e) { /* gone */ } box.remove(); if (ids && ids.length) resolve(ids); else reject(new Error(err || 'That playlist is empty, private, or can\'t be read.')); };
      const t = setTimeout(() => done(p && p.getPlaylist && p.getPlaylist(), 'YouTube didn\'t answer. Check this device can reach YouTube.'), 15000);
      p = new YT.Player(slot, {
        width: 200, height: 200, playerVars: { listType: 'playlist', list, autoplay: 0, mute: 1, origin: location.origin },
        events: {
          onReady: () => { const ids = p.getPlaylist && p.getPlaylist(); if (ids && ids.length) done(ids); },
          onStateChange: () => { const ids = p.getPlaylist && p.getPlaylist(); if (ids && ids.length) done(ids); },
          onError: () => done(null)
        }
      });
    });
  },

  playlistPc(list) {
    return new Promise((resolve, reject) => {
      const f = h('iframe', { src: TUNES_FRAME + '/yt.html?list=' + encodeURIComponent(list) + '&o=' + encodeURIComponent(location.origin), style: { position: 'fixed', left: '-400px', top: '0', width: '200px', height: '200px', opacity: '0', pointerEvents: 'none', border: '0' } });
      const done = (ids, err) => { clearTimeout(t); removeEventListener('message', on); f.remove(); if (ids && ids.length) resolve(ids); else reject(new Error(err || 'That playlist is empty, private, or can\'t be read.')); };
      const on = e => { if (e.source === f.contentWindow && e.origin === TUNES_FRAME && e.data && e.data.rdw === 1) { if (e.data.ev === 'list') done(e.data.ids); else if (e.data.ev === 'noapi') done(null, 'YouTube can\'t be reached from this PC.'); } };
      const t = setTimeout(() => done(null, 'YouTube didn\'t answer. Check this PC can reach YouTube.'), 18000);
      addEventListener('message', on);
      document.body.append(f);
    });
  },

  /** Searching for songs: YouTube's own search (the Data API), needing the app's key; links work without it. */
  searchKey() { return CFG.ytKey || ''; },
  async search(q) {
    if (!this.searchKey()) throw new Error('Searching isn\'t set up in this RD Wave yet. Paste a link from YouTube Music instead (Share → Copy link).');
    const u = (CFG.ytApi || 'https://www.googleapis.com/youtube/v3') + '/search?part=snippet&type=video&videoEmbeddable=true&videoCategoryId=10&maxResults=15&q=' + encodeURIComponent(q) + '&key=' + encodeURIComponent(this.searchKey());
    let r;
    try { r = await fetch(u); } catch (e) { throw new Error('YouTube can\'t be reached from this device.'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const why = j.error && j.error.errors && j.error.errors[0] && j.error.errors[0].reason;
      throw new Error(why === 'quotaExceeded' || why === 'dailyLimitExceeded' ? 'Today\'s searches are used up (YouTube allows RD Wave about 100 a day). Paste a link instead; searching works again tomorrow.' : 'YouTube\'s search didn\'t work (' + (why || r.status) + '). Paste a link instead.');
    }
    const plain = t => { const d = document.createElement('textarea'); d.innerHTML = String(t || ''); return d.value; };
    return (j.items || []).filter(x => x.id && TUNES_ID.test(x.id.videoId)).map(x => ({
      id: x.id.videoId, t: plain(x.snippet.title).slice(0, 120), a: plain(x.snippet.channelTitle).replace(/ - Topic$/, '').slice(0, 60),
      img: x.snippet.thumbnails && x.snippet.thumbnails.default && x.snippet.thumbnails.default.url
    }));
  },
  /** Adds songs already looked up (a search result). */
  addFound(items, next) {
    this.tell('add', { items: items.map(x => ({ id: x.id, t: x.t, a: x.a })), next: !!next });
    toast('“' + (items[0].t || 'The song') + '”' + (next ? ' will play next.' : ' added.'));
  },

  /** Adds what a link points at (wholeList: a song's playlist too). Titles are looked up here, then the host gets them. */
  async addLink(raw, wholeList, next) {
    const p = this.parse(raw);
    if (!p) throw new Error('That isn\'t a YouTube or YouTube Music link. Copy the song\'s or playlist\'s link with Share, then paste it here.');
    let ids = [];
    if (p.list && (wholeList || !p.v)) {
      this.setBusy('Reading the playlist…');
      ids = await this.playlist(p.list);
      if (p.v && ids.includes(p.v)) ids = ids.slice(ids.indexOf(p.v));   // from the song the link was on
      else if (p.v && p.list.startsWith('RD')) ids.unshift(p.v);   // a song's radio: the song first, then the ones like it
    } else ids = [p.v];
    return this.addIds(ids, { next, radio: !!(p.list && p.list.startsWith('RD') && (wholeList || !p.v)) });
  },
  /** A song's radio on YouTube Music: songs like it (a playlist YouTube makes, RDAMVM + the song). */
  radioId(id) { return 'RDAMVM' + id; },
  /** Adds the radio of song id (auto: the room's radio keeping the music going; quiet, and no repeats). */
  async addRadio(id, auto) {
    if (!auto) this.setBusy('Finding songs like it…');
    let ids = await this.playlist(this.radioId(id));
    const had = new Set(this.list.map(x => x.id));
    ids = ids.filter(x => x !== id && !had.has(x)).slice(0, 25);
    if (!ids.length) throw new Error('YouTube Music has no radio for that song.');
    return this.addIds(ids, { radio: true, auto, from: id });
  },
  async addIds(ids, o) {
    o = o || {};
    const next = o.next;
    ids = [...new Set(ids.filter(x => TUNES_ID.test(x)))].slice(0, TUNES_MAX);
    const out = [];
    let blocked = 0, k = 0;
    const worker = async () => {
      while (k < ids.length) {
        const n = k++;
        this.setBusy(ids.length > 1 ? 'Looking up ' + (n + 1) + ' of ' + ids.length + '…' : 'Looking it up…');
        const m = await this.meta(ids[n]);
        if (m) out[n] = m; else blocked++;
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, ids.length) }, worker));
    this.setBusy('');
    const items = out.filter(Boolean);
    if (!items.length) throw new Error(blocked ? 'YouTube doesn\'t let ' + (ids.length > 1 ? 'those songs' : 'that song') + ' play outside its own app or site. Try another upload of it (a "Topic" or lyric version often works).' : 'Nothing to add from that link.');
    const from = o.from && this.list.find(x => x.id === o.from);
    this.tell('add', { items, next: !!next, radio: !!o.radio, auto: !!o.auto, from: from ? from.t : '' });
    if (o.auto) return;
    const said = o.radio ? 'A radio of ' + items.length + ' songs' : items.length === 1 ? '“' + (items[0].t || 'The song') + '”' : items.length + ' songs';
    toast(said + (next ? ' will play next.' : ' added.') + (blocked ? ' ' + blocked + ' can\'t play outside YouTube, so they were left out.' : ''), false);
  },
  setBusy(text) { const was = !!this.busy; this.busy = text; const b = this.card && this.card.querySelector('.tn-busy'); if (b) { b.textContent = text; b.hidden = !text; } if (was !== !!text) this.refresh(true); },

  // ---------------------------------------------------------------- the room

  /** A change from this device: the host makes it, a guest asks the host. */
  tell(op, d) {
    const s = Room.s;
    if (!s) return;
    if (s.host) this.hostOp(s.id, { op, d: d || {} });
    else Room.sendHost({ type: 'soc', k: 'music', op, d: d || {} });
  },

  hostNow() { const H = this.H; return H.on ? H.pos0 + (performance.now() - H.t0) / 1000 : H.pos0; },
  hostSet(i, pos, on) {
    const H = this.H;
    H.i = i; H.pos0 = Math.max(0, pos || 0); H.t0 = performance.now(); H.on = !!on && i < H.list.length;
    this.publish();
  },
  hostGo(i) {
    const H = this.H;
    i = Math.max(0, i);
    while (i < H.list.length && H.list[i].bad) i++;
    if (i >= H.list.length) this.hostSet(H.list.length, 0, false);
    else this.hostSet(i, 0, true);
  },
  hostOp(by, m) {
    const s = Room.s;
    if (!s || !s.host) return;
    if (!this.H) this.H = { list: [], i: 0, on: false, pos0: 0, t0: performance.now(), lv: 1 };
    const H = this.H, d = m.d || {};
    const who = by === s.id ? s.name : Room.nameOf(by);
    const listChanged = () => { H.lv++; };
    switch (m.op) {
      case 'add': {
        const items = (Array.isArray(d.items) ? d.items : []).filter(x => x && TUNES_ID.test(x.id)).slice(0, TUNES_MAX - H.list.length)
          .map(x => ({ id: x.id, t: String(x.t || '').slice(0, 120), a: String(x.a || '').slice(0, 60), by: String(who).slice(0, 24) }));
        if (!items.length) { if (by !== s.id) Room.socTo(by, { k: 'music', op: 'full' }); return; }
        const ended = H.i >= H.list.length;
        if (d.next && !ended) H.list.splice(H.i + 1, 0, ...items);
        else H.list.push(...items);
        listChanged();
        const from = String(d.from || '').slice(0, 120);
        if (d.auto) Room.note('Radio: ' + items.length + ' more songs' + (from ? ' like “' + from + '”' : '') + '.');
        else if (d.radio) Room.note(who + ' started a radio' + (from ? ' from “' + from + '”' : '') + ' (' + items.length + ' songs).');
        else Room.note(who + (items.length === 1 ? ' added “' + (items[0].t || 'a song') + '”' : ' added ' + items.length + ' songs') + (d.next && !ended ? ' to play next.' : ' to the music.'));
        if (ended) { this.hostGo(H.i); return; }
        break;
      }
      case 'play': if (H.i < H.list.length) this.hostSet(H.i, this.hostNow(), true); else this.hostGo(0); return;
      case 'pause': this.hostSet(H.i, this.hostNow(), false); return;
      case 'seek': if (H.i < H.list.length) this.hostSet(H.i, Math.min(Number(d.pos) || 0, (H.list[H.i].d || 1e5) - 1), H.on); return;
      case 'skip': this.hostGo(H.i + 1); return;
      case 'prev': if (this.hostNow() > 5) this.hostSet(H.i, 0, true); else this.hostGo(Math.max(0, H.i - 1)); return;
      case 'jump': { const i = d.i | 0; if (i >= 0 && i < H.list.length && (!d.id || H.list[i].id === d.id)) { H.list[i].bad = false; this.hostGo(i); } return; }
      case 'remove': {
        const i = d.i | 0;
        if (i < 0 || i >= H.list.length || (d.id && H.list[i].id !== d.id)) return;
        H.list.splice(i, 1);
        listChanged();
        if (i < H.i) H.i--;
        else if (i === H.i) { this.hostGo(H.i); return; }
        break;
      }
      case 'radio': H.radio = !!d.on; Room.note(who + (H.radio ? ' turned the radio on: when the queue runs out, songs like the last one carry on.' : ' turned the radio off.')); break;
      case 'clear': H.list = []; listChanged(); Room.note(who + ' cleared the music.'); this.hostSet(0, 0, false); return;
      case 'dur': { const it = H.list.find(x => x.id === d.id); const n = Number(d.d); if (it && !it.d && n > 1 && n < 36000) { it.d = n; listChanged(); } break; }
      case 'ended': if (by === s.id && H.on && H.list[H.i] && H.list[H.i].id === d.id) this.hostGo(H.i + 1); return;
      case 'bad': {   // the host's own player can't play it: nobody's can, as a rule
        const it = H.list[H.i];
        if (by !== s.id || !it || it.id !== d.id) return;
        it.bad = true;
        listChanged();
        Room.note('“' + (it.t || 'That song') + '” can\'t play outside YouTube, so it was skipped.');
        this.hostGo(H.i + 1);
        return;
      }
      case 'want': if (by !== s.id) this.publish(false, by); return;
      default: return;
    }
    this.publish();
  },
  /** The host's word to everyone (to: just one guest). The list goes along when it changed, and now and then. */
  publish(again, to) {
    const s = Room.s, H = this.H;
    if (!s || !s.host || !H) return;
    this.verN = Math.max((this.verN || 0) + 1, Date.now());
    const full = !again || to || H.lv !== this.sentLv || (this.repN = (this.repN || 0) + 1) % 6 === 0;
    const msg = { k: 'music', op: 'state', ver: this.verN, i: H.i, on: H.on, pos: Math.round(this.hostNow() * 100) / 100, lv: H.lv, radio: !!H.radio };
    if (full) { msg.list = H.list; this.sentLv = H.lv; }
    if (to) Room.socTo(to, msg);
    else if (s.members.size) {
      if (again) msg.relay = (this.againN = (this.againN || 0) + 1) % 4 === 0;
      Room.socAll(msg, false);
    }
    if (!to) this.got(msg, 0);
  },
  /** The host, every second: the next song when this one is over; quiet while the room watches a film. */
  hostTick(s) {
    const H = this.H;
    if (!H) return;
    if (H.on && s.phase !== 'lobby') { this.hostSet(H.i, this.hostNow(), false); Room.note('The music paused for the film.'); return; }
    const it = H.list[H.i];
    if (H.on && it && it.d && this.hostNow() >= it.d + 1.5) { this.hostGo(H.i + 1); return; }   // its player didn't say (an ad, a hiccup)
    // the radio: near the end of the queue, songs like the last one (at most a try every half minute)
    if (H.radio && H.list.length && H.i >= H.list.length - 2 && !this.radioBusy && performance.now() - (this.radioAt || -1e9) > 30000) {
      const last = [...H.list].reverse().find(x => !x.bad);
      if (last) {
        this.radioBusy = true; this.radioAt = performance.now();
        this.addRadio(last.id, true).catch(e => console.warn('music radio', e)).finally(() => { this.radioBusy = false; });
      }
    }
    if (H.list.length && s.n % 3 === 0) this.publish(true);
  },

  /** Every device: the room's music changed. lat: how old the news is, in ms. */
  got(m, lat) {
    if (m.op === 'full') { toast('The music queue is full (' + TUNES_MAX + ' songs).', true); return; }
    if (m.op !== 'state') return;
    if (m.ver && m.ver < this.ver) return;   // an older copy that came the slow way
    this.ver = m.ver || this.ver;
    if (Array.isArray(m.list)) { this.list = m.list.slice(0, TUNES_MAX); this.lv = m.lv; }
    else if (m.lv !== this.lv && Room.s && !Room.s.host && performance.now() - (this.askedAt || 0) > 3000) { this.askedAt = performance.now(); this.tell('want'); }
    const was = this.cur() && this.cur().id;
    this.i = m.i | 0; this.on = !!m.on; this.pos = Number(m.pos) || 0; this.radio = !!m.radio;
    this.at = performance.now() - (lat == null ? this.latency() : lat);
    if (this.cur() && this.cur().id !== was) { this.err = ''; this.errId = ''; }
    if (this.list.length) this.ensure();
    this.follow();
    this.refresh();
  },
  latency() { const s = Room.s; return s ? Math.min(800, (s.rtt || 300) / 2) : 150; },

  /** Out of the room: the music stops here. */
  reset() {
    this.list = []; this.lv = 0; this.i = 0; this.on = false; this.pos = 0; this.ver = 0; this.H = null; this.sentLv = 0;
    this.err = ''; this.errId = ''; this.busy = ''; this.found = null; this.draft = ''; this.radio = false; this.radioBusy = false; this.radioAt = 0;
    clearInterval(this.timer); this.timer = 0;
    try { this.yt && this.yt.destroy(); } catch (e) { /* gone */ }
    this.yt = null; this.ready = false; this.loadedId = '';
    if (this.dock) { this.dock.remove(); this.dock = null; }
    if (this.ro) { this.ro.disconnect(); this.ro = null; }
    this.placed = '';
    this.quietMenu(false);
    this.refresh();
  },

  // ---------------------------------------------------------------- this device's player

  api() {
    if (window.YT && YT.Player) return Promise.resolve();
    if (this.apiP) return this.apiP;
    this.apiP = new Promise((resolve, reject) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { if (prev) try { prev(); } catch (e) { /* theirs */ } resolve(); };
      const sc = document.createElement('script');
      sc.src = 'https://www.youtube.com/iframe_api';
      sc.onerror = () => { this.apiP = null; reject(new Error('YouTube can\'t be reached from this device.')); };
      document.head.append(sc);
      setTimeout(() => { if (!(window.YT && YT.Player)) { this.apiP = null; reject(new Error('YouTube can\'t be reached from this device.')); } }, 20000);
    });
    return this.apiP;
  },

  /** The player, made once the room has music. It floats where the Together page keeps room for it, or small in a corner. */
  ensure() {
    if (this.dock || !Room.s) return;
    const pc = Host.kind === 'pc';
    const frame = pc ? h('iframe', { src: TUNES_FRAME + '/yt.html?o=' + encodeURIComponent(location.origin), allow: 'autoplay; encrypted-media', title: 'YouTube' }) : null;
    this.dock = h('div.tn-dock', null, h('div.tn-frame', null, frame || h('div', { id: 'tn-player' })),
      h('button.tn-go.f', { title: 'The room\'s music', onclick: () => App.setCat('together'), html: icon('music') }));
    (document.getElementById('stage') || document.body).append(this.dock);   // in the page's scrolling: it moves with the page
    this.timer = setInterval(() => this.tick(), 400);
    this.watchLayout();
    const events = {
      onReady: () => { this.ready = true; this.yt.setVolume(this.vol()); this.follow(); },
      onStateChange: e => this.onState(e.data),
      onError: e => this.onError(e.data),
      onNoApi: () => { this.err = 'YouTube can\'t be reached from this device.'; this.refresh(); }
    };
    if (pc) { this.yt = new TunesFrame(frame, events); return; }
    this.api().then(() => {
      if (!this.dock) return;
      this.yt = new YT.Player('tn-player', {
        width: '100%', height: '100%',
        playerVars: { autoplay: 0, playsinline: 1, rel: 0, modestbranding: 1, origin: location.origin },
        events
      });
    }).catch(e => { this.err = e.message; this.refresh(); });
  },

  onState(st) {
    this.state = st;
    const s = Room.s, it = this.cur();
    if (st === 1 && it) {
      this.err = ''; this.errId = '';
      const d = this.yt.getDuration();
      if (d > 1 && !it.d) this.tell('dur', { id: it.id, d: Math.round(d) });
    }
    if (st === 0 && s && s.host && it && this.loadedId === it.id) this.tell('ended', { id: it.id });
    this.quietMenu(st === 1 && this.vol() > 0);
    this.refresh(true);
  },
  onError(code) {
    const it = this.cur();
    if (!it) return;
    const s = Room.s;
    // 101, 150, 153: not allowed outside YouTube; 100: gone or private; 2: a bad id; 5: the player itself
    this.errId = it.id;
    this.err = code === 5 ? 'YouTube\'s player had a problem with this song here.' : code === 100 || code === 2 ? 'This song is gone or private.' : 'This song can\'t play here (YouTube doesn\'t allow it outside its own app, or not in your country).';
    if (s && s.host) this.tell('bad', { id: it.id });
    this.refresh();
  },

  /** Keeps this device's player on the room's song, at the room's place (within two seconds). */
  follow() {
    const p = this.yt;
    if (!p || !this.ready || typeof p.loadVideoById !== 'function') return;
    const it = this.cur();
    if (!it) { if (this.state === 1 || this.state === 3) p.pauseVideo(); this.loadedId = ''; return; }
    if (it.id === this.errId) return;
    const want = this.expected();
    if (this.loadedId !== it.id) {
      this.loadedId = it.id;
      this.lastSeek = performance.now();
      if (this.on) p.loadVideoById({ videoId: it.id, startSeconds: Math.max(0, want) });
      else p.cueVideoById({ videoId: it.id, startSeconds: Math.max(0, want) });
      return;
    }
    const st = p.getPlayerState();
    if (this.on) {
      if (st === 2 || st === 5 || st === -1) { p.playVideo(); return; }
      if (st === 0 && want < (it.d || 1e9) - 3) { p.seekTo(want, true); p.playVideo(); return; }
      // more than a second out (a slow start, an ad, a stall): jump to the room's place, a little ahead for the jump itself
      if (st === 1 && performance.now() - this.lastSeek > 5000 && Math.abs(p.getCurrentTime() - want) > 1.2) { this.lastSeek = performance.now(); p.seekTo(want + 0.4, true); }
    } else {
      if (st === 1 || st === 3) p.pauseVideo();
      if (performance.now() - this.lastSeek > 1500 && Math.abs(p.getCurrentTime() - want) > 1.5) { this.lastSeek = performance.now(); p.seekTo(want, true); }
    }
  },

  setVol(v) {
    Store.set('wave.tunesVol', v);
    if (this.yt && this.ready) { this.yt.setVolume(v); if (v > 0 && this.yt.isMuted()) this.yt.unMute(); }
    this.quietMenu(this.state === 1 && v > 0);
  },
  /** RD Wave's own menu music steps aside while the room's music plays here. */
  quietMenu(on) {
    if (this.menuQuiet === on) return;
    this.menuQuiet = on;
    try { if (typeof Music !== 'undefined' && Music.setOther) Music.setOther(on); } catch (e) { /* silent */ }
  },

  /** Twice a second or so: the player follows, the dock goes where there's room for it, the clock moves. */
  tick() {
    if (!Room.s) { this.reset(); return; }
    this.follow();
    this.place();
    this.drawTime();
  },
  /** On the Together page the player sits over its place, inside the page's scrolling area, so it scrolls with the page
      by itself; anywhere else it's small in a corner. */
  place() {
    const d = this.dock;
    if (!d) return;
    const slot = document.querySelector('.tn-slot');
    const stage = document.getElementById('stage');
    if (stage && d.parentNode !== stage && !this.yt) stage.append(d);
    let at = null;
    if (slot && slot.isConnected && slot.offsetWidth && stage) {
      at = { x: 0, y: 0 };
      for (let el = slot; el && el !== stage; el = el.offsetParent) {
        if (!el.offsetParent && el !== stage) { at = null; break; }
        at.x += el.offsetLeft; at.y += el.offsetTop;
      }
    }
    d.classList.toggle('mini', !at);
    // hidden (still playing) under a layer, with nothing queued, or as the corner player when that's turned off in Settings
    d.classList.toggle('away', document.body.classList.contains('layered') || !this.list.length || (!at && Settings.musicPopout === false));
    const want = at ? [at.x + 'px', at.y + 'px', slot.offsetWidth + 'px', slot.offsetHeight + 'px'] : ['', '', '', ''];
    const key = want.join(',');
    if (key === this.placed) return;
    this.placed = key;
    Object.assign(d.style, { left: want[0], top: want[1], width: want[2], height: want[3] });
  },
  watchLayout() {
    if (this.ro || typeof ResizeObserver === 'undefined') return;
    this.ro = new ResizeObserver(() => this.place());   // the card grew or shrank (a note, the results): the player follows at once
    const v = document.querySelector('.view.together');
    if (v) this.ro.observe(v);
  },

  // ---------------------------------------------------------------- the Together page

  /** The music card in the room's lobby. */
  view() {
    const s = Room.s;
    const canSearch = !!this.searchKey();
    const input = h('input.field.tn-in', { placeholder: canSearch ? 'Search for a song, or paste a YouTube Music link' : 'Paste a YouTube Music or YouTube link: a song, album or playlist', 'data-key': 'tunes-link', autocomplete: 'off', spellcheck: false, enterkeyhint: canSearch ? 'search' : 'done',
      onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); go(false); } },
      oninput: e => { this.draft = e.target.value; drawChoice(); } });
    input.value = this.draft || '';   // the page is rebuilt when someone joins: what you pasted stays
    const choice = h('div.tn-choice');
    const found = h('div.tn-found');
    const showFound = (list, q) => {
      found.innerHTML = '';
      if (!list) return;
      if (!list.length) { found.append(h('div.dimtext', null, 'Nothing found for “' + q + '” that can play outside YouTube.')); return; }
      found.append(h('div.tn-fhead', null, h('span.dimtext', null, 'Results for “' + q + '”'), h('button.btn.quiet.f', { 'data-key': 'tn-fclose', onclick: () => { this.found = null; showFound(null); } , html: '<span>Close</span>' })));
      list.forEach((x, n) => found.append(h('div.tn-row', null,
        h('button.tn-pick.f', { 'data-key': 'tn-f' + n, title: 'Add it to the queue', onclick: () => this.addFound([x], false) },
          h('img', { src: x.img || 'https://i.ytimg.com/vi/' + x.id + '/default.jpg', alt: '', loading: 'lazy' }),
          h('span.tn-tt', null, h('b', null, x.t), h('i', null, x.a))),
        h('button.btn.icon.quiet.f', { 'data-key': 'tn-fa' + n, title: 'Add to the queue', onclick: () => this.addFound([x], false), html: icon('plus') }),
        h('button.btn.icon.quiet.f', { 'data-key': 'tn-fn' + n, title: 'Play it next', onclick: () => this.addFound([x], true), html: icon('next') }))));
    };
    const go = (next, whole) => {
      const v = input.value.trim();
      if (!v || this.busy) return;
      const p = this.parse(v);
      if (!p && !/^(https?:|www\.|youtu)/i.test(v)) {   // words: a search
        this.setBusy('Searching…');
        this.search(v).then(list => { this.setBusy(''); this.found = { q: v, list }; showFound(list, v); }).catch(e => { this.setBusy(''); fail(e); });
        return;
      }
      if (p && p.v && p.list && whole === undefined) { drawChoice(true); return; }
      this.addLink(v, !!whole, next).then(() => { input.value = ''; this.draft = ''; drawChoice(); }).catch(e => { this.setBusy(''); fail(e); });
    };
    const drawChoice = force => {
      choice.innerHTML = '';
      const p = this.parse(input.value);
      if (!(force && p && p.v && p.list)) return;
      const radio = p.list.startsWith('RD');
      choice.append(h('span.dimtext', null, radio ? 'This link is a song with its radio.' : 'This link is a song in a playlist.'),
        h('button.btn.f', { 'data-key': 'tn-one', onclick: () => go(false, false), html: '<span>Just this song</span>' }),
        h('button.btn.f', { 'data-key': 'tn-all', onclick: () => go(false, true), html: '<span>' + (radio ? 'The radio' : 'The whole playlist') + '</span>' }));
    };
    const card = h('div.panel.tunes', null,
      h('div.tn-head', null, h('div.kicker', null, 'Music'), h('div.tn-note.dimtext', null, 'Everyone hears it at the same time. Each person\'s RD Wave plays it from YouTube.')),
      h('div.tn-top', null,
        h('div.tn-slot'),
        h('div.tn-side', null, h('div.tn-now'), h('div.tn-time', null, h('span.tn-a'), h('input.range.tn-seek', { type: 'range', min: '0', max: '100', value: '0', 'aria-label': 'Where in the song', 'data-key': 'tn-seek',
          onchange: e => { const it = this.cur(); if (it && it.d) this.tell('seek', { pos: e.target.value / 100 * it.d }); } }), h('span.tn-b')),
          h('div.tn-ctl'),
          h('label.tn-vol', null, h('span.dimtext', null, 'Volume here'), h('input.range', { type: 'range', min: '0', max: '100', value: String(this.vol()), 'aria-label': 'Music volume on this device', 'data-key': 'tn-vol', oninput: e => this.setVol(+e.target.value) })))),
      h('div.tn-add', null, input,
        h('button.btn.primary.f', { 'data-key': 'tn-add', title: canSearch ? 'Search, or add the link' : 'Add the link', onclick: () => go(false), html: icon(canSearch ? 'find' : 'plus') + '<span>' + (canSearch ? 'Search or add' : 'Add') + '</span>' }),
        h('button.btn.f', { 'data-key': 'tn-next', title: 'Play the link after the current song', onclick: () => go(true), html: icon('next') + '<span>Play next</span>' })),
      choice,
      found,
      h('div.tn-busy.dimtext', { hidden: !this.busy }, this.busy),
      h('div.tn-err'),
      h('div.tn-q'));
    if (this.found) showFound(this.found.list, this.found.q);   // the page is rebuilt when someone joins: the results stay
    this.card = card;
    this.qKey = '';
    requestAnimationFrame(() => {   // once it's on the page
      this.refresh(); this.place();
      if (this.ro) { this.ro.disconnect(); this.ro.observe(card.closest('.view') || card); }
    });
    if (s && !this.list.length && !s.host && !this.ver) this.tell('want');
    return card;
  },

  /** Updates the card (light: only the buttons and the clock, not the queue). */
  refresh(light) {
    const c = this.card;
    if (!c || !c.isConnected) return;   // not on the page (yet, or any more: the next card replaces it)
    const it = this.cur(), playing = this.on && !!it;
    c.classList.toggle('empty', !this.list.length);
    const now = c.querySelector('.tn-now');
    now.innerHTML = '';
    if (it) now.append(h('div.t1', { title: it.t }, it.t || 'A song from YouTube'), h('div.t3', null, [it.a, 'added by ' + it.by].filter(Boolean).join('  ·  ')));
    else now.append(h('div.t1', null, this.list.length ? 'The queue has finished' : 'No music yet'), h('div.t3', null, this.list.length ? 'Add more, or play it again from the top.' : 'Paste a link below. Anyone in the room can add songs.'));
    const ctl = c.querySelector('.tn-ctl');
    const key = [playing, !!it, this.list.length, this.radio, !!this.busy].join('|');
    if (ctl.dataset.k !== key) {
      ctl.dataset.k = key;
      ctl.innerHTML = '';
      ctl.append(
        h('button.btn.icon.f', { 'data-key': 'tn-prev', title: 'Back', disabled: !it, onclick: () => this.tell('prev'), html: icon('prev') }),
        h('button.btn.primary.f', { 'data-key': 'tn-play', disabled: !this.list.length, onclick: () => this.tell(playing ? 'pause' : 'play'), html: icon(playing ? 'pause' : 'play') + '<span>' + (playing ? 'Pause' : it ? 'Play' : 'Play from the top') + '</span>' }),
        h('button.btn.icon.f', { 'data-key': 'tn-skip', title: 'Next song', disabled: !it, onclick: () => this.tell('skip'), html: icon('next') }),
        h('button.btn.f', { 'data-key': 'tn-radio', title: 'Add songs like this one (YouTube Music\'s radio for it)', disabled: !it || !!this.busy, onclick: () => this.addRadio(it.id).catch(e => { this.setBusy(''); fail(e); }), html: icon('broadcast') + '<span>Radio from this song</span>' }),
        h('button.chip.f' + (this.radio ? '.on' : ''), { 'data-key': 'tn-keep', title: 'When the queue runs out, carry on with songs like the last one', disabled: !this.list.length, onclick: () => this.tell('radio', { on: !this.radio }) }, 'Keep it going'),
        this.list.length ? h('button.btn.quiet.f', { 'data-key': 'tn-clear', onclick: () => confirmBox('Clear the music?', 'The queue empties for everyone.', 'Clear it', true).then(ok => { if (ok) this.tell('clear'); }), html: icon('trash') + '<span>Clear</span>' }) : '');   // ('' not null: append would write "null")
    }
    const err = c.querySelector('.tn-err');
    err.textContent = this.err && (!it || this.errId === it.id || !this.errId) ? this.err : '';
    this.drawTime();
    if (light) return;
    const q = c.querySelector('.tn-q');
    const qKey = this.lv + '|' + this.i + '|' + this.list.length;
    if (qKey === this.qKey) return;
    this.qKey = qKey;
    q.innerHTML = '';
    if (!this.list.length) return;
    const from = Math.max(0, this.i - 2);
    this.list.forEach((x, n) => {
      if (n < from) return;
      q.append(h('div.tn-row' + (n === this.i ? '.on' : '') + (n < this.i ? '.done' : '') + (x.bad ? '.bad' : ''), null,
        h('button.tn-pick.f', { 'data-key': 'tn-r' + n, title: x.bad ? 'Can\'t play outside YouTube' : 'Play this now', onclick: () => this.tell('jump', { i: n, id: x.id }) },
          h('img', { src: 'https://i.ytimg.com/vi/' + x.id + '/default.jpg', alt: '', loading: 'lazy' }),
          h('span.tn-tt', null, h('b', null, x.t || 'A song from YouTube'), h('i', null, [x.a, x.d ? clock(x.d) : '', x.by].filter(Boolean).join('  ·  ')))),
        h('button.btn.icon.quiet.f', { 'data-key': 'tn-x' + n, title: 'Take it off the queue', onclick: () => this.tell('remove', { i: n, id: x.id }), html: icon('trash') })));
    });
    if (from) q.prepend(h('div.dimtext.tn-more', null, from + ' played'));
  },
  drawTime() {
    const c = this.card;
    if (!c || !c.isConnected) return;
    const it = this.cur();
    const t = it ? Math.max(0, this.expected()) : 0, d = it && it.d || 0;
    c.querySelector('.tn-a').textContent = it ? clock(Math.min(t, d || t)) : '';
    c.querySelector('.tn-b').textContent = d ? clock(d) : '';
    const seek = c.querySelector('.tn-seek');
    seek.disabled = !d;
    if (document.activeElement !== seek) seek.value = d ? String(Math.min(100, t / d * 100)) : '0';
  }
};

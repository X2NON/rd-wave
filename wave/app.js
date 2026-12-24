'use strict';
/* RD Wave: browse films and series, pick a source, send it to Real-Debrid, play it.
   It is the whole app on Windows (its own window, served from 127.0.0.1) and on Android. */

const CFG = Object.assign({
  rdBase: 'https://api.real-debrid.com',
  cinemeta: 'https://v3-cinemeta.strem.io',
  stremioApi: 'https://api.strem.io/api/',
  stremioLink: 'https://link.stremio.com/api/v2/',
  subtitles: 'https://opensubtitles-v3.strem.io',
  version: '1.0'
}, window.WAVE_CONFIG || {});
/** Set in an experimental build (experimental.js): its name, date and what it is trying. */
const EXP = window.WAVE_EXPERIMENTAL && window.WAVE_EXPERIMENTAL.notes ? window.WAVE_EXPERIMENTAL : null;
const RD_CLIENT_ID = 'X245A4XAIBGVM';   // Real-Debrid's client id for open-source apps

// ------------------------------------------------------------------ small helpers

const $ = (s, r) => (r || document).querySelector(s);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const enc = encodeURIComponent;

/** h('button.btn.f', {onclick}, 'text', child) — tiny DOM builder. */
function h(spec, props, ...kids) {
  const m = spec.match(/^([a-z0-9]+)?((?:\.[\w-]+)*)$/i);
  const el = document.createElement((m && m[1]) || 'div');
  if (m && m[2]) el.className = m[2].slice(1).replace(/\./g, ' ');
  if (props) for (const k in props) {
    const v = props[k];
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') { for (const p in v) { if (p.startsWith('--')) el.style.setProperty(p, v[p]); else el.style[p] = v[p]; } }
    else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : String(k));
  return el;
}

function fmtBytes(b) {
  if (!b || b <= 0) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return (b >= 100 || i < 2 ? Math.round(b) : b.toFixed(1)) + ' ' + u[i];
}
const fmtSpeed = b => (b > 0 ? fmtBytes(b) + '/s' : '');
function fmtDate(s) {
  const d = new Date(s);
  return isNaN(d) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
const isVideo = p => /\.(mkv|mp4|avi|m4v|mov|ts|m2ts|wmv|webm|mpg|mpeg|flv|vob|iso)$/i.test(p || '');
const baseName = p => String(p || '').split(/[\\/]/).pop();
// Artwork servers some networks block (some block metahub and TMDB's images): the PC or
// phone app fetches these, falls back to IMDb's copy of a poster, and keeps them.
const ART = /^https:\/\/(images\.metahub\.space|episodes\.metahub\.space|image\.tmdb\.org)\//;
const art = u => (u && ART.test(u) && (window.AndroidHost || /^(127\.0\.0\.1|localhost)$/.test(location.hostname)) ? '/img?u=' + enc(u) : u);

// ------------------------------------------------------------------ host (PC app, Android app, or a plain browser)

const Host = (() => {
  const hp = new URLSearchParams(location.hash.slice(1));
  let key = hp.get('k') || '';
  try {
    if (key) sessionStorage.setItem('wave.k', key);
    else key = sessionStorage.getItem('wave.k') || '';
  } catch (e) { /* storage may be blocked */ }
  if (hp.get('k')) history.replaceState(null, '', location.pathname);

  const A = window.AndroidHost || null;
  const LG = window.LGHost || null;   // the LG TV app (webos/host.js): its requests go through its own service on the TV
  const kind = A ? 'android' : LG ? 'web' : (/^(127\.0\.0\.1|localhost)$/.test(location.hostname) && location.port ? 'pc' : 'web');

  /** Every outside request goes through the host, which isn't bound by the browser's CORS rules.
      A read (GET) that fails on the way, or that a server answers with a passing error, is tried again twice:
      on some networks the line to some servers (Torrentio, Real-Debrid) drops now and then,
      and a second try usually gets through. */
  async function http(url, opt) {
    opt = opt || {};
    const method = opt.method || 'GET';
    if (method !== 'GET' || opt.once) return http1(url, opt, method);
    for (let i = 0; ; i++) {
      let r = null, err = null;
      // a try that hangs (a stalled line) is given up after half a minute, so the next one starts
      const stop = new AbortController(), t = setTimeout(() => stop.abort(), opt.wait || 30e3);
      try { r = await http1(url, Object.assign({}, opt, { signal: stop.signal }), method); }
      catch (e) { err = stop.signal.aborted ? new Error('No answer from ' + hostOf(url) + ' in ' + Math.round((opt.wait || 30e3) / 1000) + ' seconds') : e; }
      finally { clearTimeout(t); }
      if (i >= 2 || (r && !PASSING.includes(r.status))) { if (err) throw err; return r; }
      await new Promise(ok => setTimeout(ok, i ? 4000 : 1500));
    }
  }
  function hostOf(url) { try { return new URL(url).hostname; } catch (e) { return 'the server'; } }
  const PASSING = [408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524];
  function http1(url, opt, method) {
    if (kind === 'web') return (LG ? LG.fetch : fetch)(url, { method, headers: opt.headers, body: opt.body, signal: opt.signal, wait: opt.wait });
    // Percent-encoding only (no '+' for spaces), so every host decodes it the same way.
    const q = [['u', url], ['m', method]];
    if (opt.body != null) q.push(['b', opt.body]);
    if (opt.headers) q.push(['h', JSON.stringify(opt.headers)]);
    if (key) q.push(['k', key]);
    return fetch('/x?' + q.map(p => p[0] + '=' + enc(p[1])).join('&'), { signal: opt.signal });
  }

  async function json(url, opt) {
    const r = await http(url, opt);
    if (!r.ok) {
      // the app around the page answers {ok:false, error} when it couldn't reach the server at all
      let why = null;
      try { const j = await r.clone().json(); if (j && j.ok === false && j.error) why = j.error; } catch (e) { /* not ours */ }
      let host = '';
      try { host = new URL(url).hostname; } catch (e) { /* keep it short */ }
      const e = new Error(why ? 'Couldn\'t reach ' + (host || 'the server') + ' (' + why + ')' : 'The server answered ' + r.status);
      e.status = r.status;
      throw e;
    }
    return r.json();
  }

  /** Asks the PC app to do something; its errors come back as exceptions with its own wording. */
  function pc(path, params) {
    const q = new URLSearchParams();
    for (const k in params || {}) if (params[k] != null) q.set(k, params[k]);
    q.set('k', key);
    return fetch('/pc/' + path + '?' + q.toString()).then(r => r.json().catch(() => ({ ok: false, error: 'RD Wave didn\'t answer (' + r.status + ').' })).then(j => {
      if (j && j.ok === false) { const e = new Error(j.error || 'Something went wrong.'); e.status = r.status; throw e; }
      return j;
    }));
  }

  // Messages from the app around the page: toasts, downloads changing, the player opening and closing.
  const wv = window.chrome && window.chrome.webview;
  const listeners = {};
  function emit(m) { (listeners[m.type] || []).forEach(f => { try { f(m); } catch (e) { console.error(e); } }); }
  if (wv) wv.addEventListener('message', ev => emit(ev.data || {}));
  window.onDownloads = () => emit({ type: 'downloads' });   // the Android app calls this

  return {
    kind, key, http, json, pc,
    on(type, f) { (listeners[type] = listeners[type] || []).push(f); },
    post(m) { if (wv) wv.postMessage(m); },
    emit,
    android: A,
    lg: LG,
    openUrl(u) { if (A) A.openUrl(u); else window.open(u, '_blank', 'noopener'); },
    copy(t) {
      if (A) { A.copy(t); return Promise.resolve(); }
      return navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject(new Error('no clipboard'));
    }
  };
})();

const Store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* full or blocked */ } Store.changed(); },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } Store.changed(); },
  /* The page's own storage belongs to its address, and on the PC that address has a port in it, which can
     change from one run to the next. So the PC app keeps a copy of everything saved here (page.json) and puts
     it back before the page loads when it is newer than what this address has: settings survive any restart. */
  timer: 0,
  changed() { if (Host.kind === 'pc') { clearTimeout(Store.timer); Store.timer = setTimeout(Store.mirror, 300); } },
  mirror() {
    clearTimeout(Store.timer);
    if (Host.kind !== 'pc') return;
    try {
      localStorage.setItem('wave.savedAt', JSON.stringify(Date.now()));
      const all = {};
      for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); all[k] = localStorage.getItem(k); }
      Host.post({ type: 'store', data: JSON.stringify(all) });
    } catch (e) { /* the copy is a nicety; the page still has its own */ }
  }
};
addEventListener('pagehide', () => Store.mirror());

// ------------------------------------------------------------------ Real-Debrid

class RDError extends Error {
  constructor(msg, code, status) { super(msg); this.code = code; this.status = status; }
}

function rdMessage(err, code, status) {
  const by = {
    8: 'Your Real-Debrid sign-in has expired.',
    9: 'Real-Debrid refused that. Check that your premium is active.',
    21: 'Real-Debrid says too many downloads are active on your account.',
    23: 'Your Real-Debrid traffic allowance is used up for now.',
    24: 'Real-Debrid says this file is unavailable.',
    25: 'Real-Debrid is unavailable right now.',
    29: 'That torrent is too big for Real-Debrid.',
    30: 'Real-Debrid couldn\'t read that torrent.',
    33: 'That torrent is already on your Real-Debrid.',
    34: 'Real-Debrid is asking to slow down. Try again in a minute.',
    35: 'Real-Debrid won\'t download this one (it\'s flagged as infringing).',
    36: 'Real-Debrid\'s fair-usage limit has been reached.',
    5: 'Real-Debrid is asking to slow down. Try again in a minute.'
  };
  if (by[code]) return by[code];
  if (status === 401) return 'Your Real-Debrid sign-in has expired.';
  if (status >= 500) return 'Real-Debrid is having trouble right now (' + status + ').';
  return 'Real-Debrid: ' + String(err || 'error ' + status).replace(/_/g, ' ') + '.';
}

const RD = {
  auth: null,
  user: null,

  pcAuth: true,   // on the PC the app keeps the sign-in; this follows what it says
  load() { if (Host.kind !== 'pc') this.auth = Store.get('rd.auth', null); },
  hasAuth() { return Host.kind === 'pc' ? this.pcAuth : !!(this.auth && this.auth.access); },

  async call(method, path, form, retried) {
    const body = form ? new URLSearchParams(form).toString() : null;
    let res;
    if (Host.kind === 'pc') {
      // The app holds the sign-in and adds it.
      const q = new URLSearchParams({ m: method, p: path, k: Host.key });
      if (body) q.set('b', body);
      res = await fetch('/rd?' + q.toString());
      if (res.status === 401) this.pcAuth = false;
    } else {
      if (!this.auth) throw new RDError('Not signed in to Real-Debrid.', 8, 401);
      await this.fresh();
      const headers = { Authorization: 'Bearer ' + this.auth.access };
      if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
      res = await Host.http(CFG.rdBase + '/rest/1.0' + path, { method, headers, body });
      if (res.status === 401 && !retried && this.auth.refresh && await this.refresh()) return this.call(method, path, form, true);
      if (res.status === 401) { this.auth = null; this.user = null; Store.del('rd.auth'); }
    }
    const text = await res.text();
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch (e) { data = text; } }
    if (!res.ok) {
      const code = data && data.error_code;
      throw new RDError(rdMessage(data && data.error, code, res.status), code, res.status);
    }
    return data;
  },

  async loadUser() {
    this.user = await this.call('GET', '/user');
    return this.user;
  },

  // ---- sign-in (on the PC the app does the talking and keeps the result, encrypted for this Windows account)
  async startDevice() {
    if (Host.kind === 'pc') return Host.pc('signin/start');
    return Host.json(CFG.rdBase + '/oauth/v2/device/code?client_id=' + RD_CLIENT_ID + '&new_credentials=yes');
  },
  async pollDevice(dev) {
    if (Host.kind === 'pc') {
      const p = await Host.pc('signin/poll');
      if (p.done) this.pcAuth = true;
      return !!p.done;
    }
    const r = await Host.http(CFG.rdBase + '/oauth/v2/device/credentials?client_id=' + RD_CLIENT_ID + '&code=' + enc(dev.device_code));
    if (!r.ok) return false;
    const c = await r.json();
    if (!c || !c.client_id || !c.client_secret) return false;
    const t = await this.token(c.client_id, c.client_secret, dev.device_code);
    this.save({ mode: 'oauth', clientId: c.client_id, clientSecret: c.client_secret, access: t.access_token, refresh: t.refresh_token, expires: Date.now() + (t.expires_in || 3600) * 1000 });
    return true;
  },
  async token(id, secret, code) {
    const body = new URLSearchParams({ client_id: id, client_secret: secret, code, grant_type: 'http://oauth.net/grant_type/device/1.0' }).toString();
    const r = await Host.http(CFG.rdBase + '/oauth/v2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    if (!r.ok) throw new RDError('Real-Debrid didn\'t accept the sign-in.', 0, r.status);
    return r.json();
  },
  async fresh() {
    if (this.auth && this.auth.mode === 'oauth' && Date.now() > (this.auth.expires || 0) - 5 * 60e3) await this.refresh();
  },
  async refresh() {
    const a = this.auth;
    if (!a || a.mode !== 'oauth' || !a.refresh) return false;
    try {
      const t = await this.token(a.clientId, a.clientSecret, a.refresh);
      this.save(Object.assign({}, a, { access: t.access_token, refresh: t.refresh_token || a.refresh, expires: Date.now() + (t.expires_in || 3600) * 1000 }));
      return true;
    } catch (e) {
      return false;
    }
  },
  async useToken(tok) {
    if (Host.kind === 'pc') {
      await Host.pc('signin/token', { t: tok.trim() });
      this.pcAuth = true;
      await this.loadUser().catch(() => null);
      return;
    }
    const old = this.auth;
    this.auth = { mode: 'token', access: tok.trim() };
    try {
      await this.loadUser();
      this.save(this.auth);
    } catch (e) {
      this.auth = old;
      throw e;
    }
  },
  save(a) { this.auth = a; Store.set('rd.auth', a); },
  async signOut() {
    if (Host.kind === 'pc') { await Host.pc('signout'); this.pcAuth = false; }
    this.auth = null; this.user = null; Store.del('rd.auth');
  }
};

// ------------------------------------------------------------------ catalogs (Cinemeta) and stream sources (Stremio addons)

function normalizeAddonUrl(raw) {
  let u = String(raw || '').trim();
  if (!u) return '';
  u = u.replace(/^stremio:\/\//i, 'https://');
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  u = u.replace(/\/+$/, '');
  if (!/\/manifest\.json$/i.test(u)) u += '/manifest.json';
  return u;
}

function addonServes(m, resource, type, id) {
  const res = (m.resources || []).find(r => (typeof r === 'string' ? r : r && r.name) === resource);
  if (!res) return false;
  const types = (typeof res === 'object' && res.types) || m.types || [];
  const prefixes = (typeof res === 'object' && res.idPrefixes) || m.idPrefixes;
  if (types.length && type && types.indexOf(type) < 0) return false;
  if (prefixes && prefixes.length && id && !prefixes.some(p => id.startsWith(p))) return false;
  return true;
}

const Addons = {
  list: [],
  cache: new Map(),

  load() { this.list = Store.get('wave.addons', []); },
  save() { Store.set('wave.addons', this.list); },

  async install(raw) {
    const url = normalizeAddonUrl(raw);
    if (!url) throw new Error('Paste the addon\'s link first.');
    let m;
    try { m = await Host.json(url); } catch (e) { throw new Error('Couldn\'t load that addon (' + e.message + ').'); }
    if (!m || !m.id || !m.resources) throw new Error('That link isn\'t a Stremio addon manifest.');
    if (!addonServes(m, 'stream')) throw new Error('"' + (m.name || m.id) + '" doesn\'t provide streams, so it can\'t be used as a source.');
    const entry = {
      url, base: url.replace(/\/manifest\.json$/i, ''),
      manifest: { id: m.id, name: m.name, version: m.version, description: m.description, logo: m.logo, resources: m.resources, types: m.types, idPrefixes: m.idPrefixes }
    };
    this.list = this.list.filter(a => a.url !== url);
    this.list.push(entry);
    this.save();
    return entry;
  },
  remove(url) { this.list = this.list.filter(a => a.url !== url); this.save(); },

  flying: new Map(),   // address -> the request under way (a page drawn twice asks once)
  async cached(url, ttl, keep) {
    const hit = this.cache.get(url);
    if (hit && Date.now() - hit.t < Math.max(ttl || 600e3, hit.keep || 0)) return hit.v;
    if (this.flying.has(url)) return this.flying.get(url);
    const done = () => this.flying.delete(url);
    const p = Host.json(url).then(v => {
      done();
      // "no sources" is often a source that timed out: asked again soon, not kept for the next episode
      const empty = v && 'streams' in v && !(v.streams && v.streams.length);
      this.cache.set(url, { t: empty ? Date.now() - Math.max(0, (ttl || 600e3) - 20e3) : Date.now(), v, keep: empty ? 0 : keep || 0 });
      if (this.cache.size > 300) this.cache.delete(this.cache.keys().next().value);
      return v;
    }, e => { done(); throw e; });
    this.flying.set(url, p);
    return p;
  },

  /** Asks every source now and keeps good answers a while (Next episode, ahead of time). */
  warm(type, id, keep) {
    return Promise.all(this.sourcesFor(type, id).map(a =>
      this.cached(a.base + '/stream/' + type + '/' + enc(id) + '.json', 120e3, keep).catch(() => null)));
  },

  async catalog(type, id, extra) {
    const parts = Object.keys(extra || {}).filter(k => extra[k] != null && extra[k] !== '').map(k => k + '=' + enc(extra[k]));
    const url = CFG.cinemeta + '/catalog/' + type + '/' + id + (parts.length ? '/' + parts.join('&') : '') + '.json';
    const r = await this.cached(url);
    return (r && r.metas) || [];
  },

  async meta(type, id) {
    const r = await this.cached(CFG.cinemeta + '/meta/' + type + '/' + id + '.json', 3600e3);
    return r && r.meta;
  },

  sourcesFor(type, id) { return this.list.filter(a => addonServes(a.manifest, 'stream', type, id)); },

  /** Asks every source at once; calls back as each answers. */
  streams(type, id, onResult) {
    return Promise.all(this.sourcesFor(type, id).map(a =>
      this.cached(a.base + '/stream/' + type + '/' + enc(id) + '.json', 120e3)
        .then(r => onResult(a, (r && r.streams) || [], null))
        .catch(e => onResult(a, [], e))));
  }
};

/** Dolby Vision with no HDR10 version inside (most "DV" web releases): VLC's engine, so the built-in player too,
    shows those purple and green. "DV HDR" releases and Blu-ray ones carry HDR10 and play fine. */
function dvOnly(text) {
  text = String(text || '');
  return /\bdv\b|dolby.?vision|\bdovi\b/i.test(text) && !/hdr(?!ip)/i.test(text) && !/remux|blu-?ray|\bbdrip\b|\bbd\b|\bbdmv\b/i.test(text);
}
const DV_ONLY_TIP = 'Dolby Vision only: the colours will look purple and green in the player. Pick an HDR or non-DV version.';

/** Reads quality, size and so on out of a stream's free-text description. */
function describe(s) {
  const hint = (s.behaviorHints && s.behaviorHints.filename) || '';
  const text = [s.name, s.title, s.description, hint].filter(Boolean).join('\n');
  // the resolution written in the name wins: "UHD.BluRay.1080p" and "4K.Remastered.1080p" are 1080p copies of a 4K master
  const q = /2160p/i.test(text) ? '4K' : /1080[pi]/i.test(text) ? '1080p' : /720p/i.test(text) ? '720p' : /480p|576p|\bsd\b/i.test(text) ? 'SD' : /\b4k\b|\buhd\b/i.test(text) ? '4K' : '';
  const hdr = /\bdv\b|dolby.?vision|\bdovi\b/i.test(text) ? 'DV' : /hdr(?!ip)/i.test(text) ? 'HDR' : '';   // HDRip is not HDR
  const dvo = dvOnly(text);
  // the add-on's own figures first (💾 this file, 👤 seeders): a size or the word "seed" can be part of the release's name
  const size = text.match(/💾\s*(\d+(?:[.,]\d+)?)\s*(TB|GB|MB)\b/i) || text.match(/(\d+(?:[.,]\d+)?)\s*(TB|GB|MB)\b/i);
  const seeds = text.match(/👤\s*(\d+)/) || text.match(/(?:seeds?:|seeders:?)\s*(\d+)/i);
  const lines = String(s.title || s.description || '').split('\n').map(x => x.trim()).filter(Boolean);
  // What kind of copy it is, read from the release's own name (the add-on's label can't be trusted with "TS")
  const rel = [lines[0], hint].filter(Boolean).map(x => x.replace(/\.(mkv|mp4|avi|m4v|mov|ts|m2ts|wmv|webm)$/i, '')).join(' ');
  // a bare TS or TC counts only after the year or the resolution, where release names put it (a show can be called "The TS Files")
  // and a bare CAM too: a film can be called "Cam", a show "Body Cam"
  const cam = /(^|[\s._\-\[(])(camrip|hdcam|hd-cam|hdts|hd-ts|telesync|hdtc|telecine)(?=$|[\s._\-\])])/i.test(rel) || /((19|20)\d\d|\d{3,4}p)\S*[\s._\-](TS|TC|CAM)(?=$|[\s._\-\])])/.test(rel);
  const codec = /\bav1\b/i.test(rel) ? 'AV1' : /\b(hevc|[xh]\.?265)\b/i.test(rel) ? 'HEVC' : /\b(avc|[xh]\.?264)\b/i.test(rel) ? 'H.264' : '';
  const sound = /atmos/i.test(rel) ? 'Atmos' : /dts[\s.\-:]?x\b/i.test(rel) ? 'DTS:X' : /true\s?hd/i.test(rel) ? 'TrueHD' : /dts[\s.\-]?(hd|ma)/i.test(rel) ? 'DTS-HD' : /\bdts\b/i.test(rel) ? 'DTS' :
    /\b(ddp|dd\+|e-?ac-?3)/i.test(rel) ? 'Dolby Digital+' : '';
  const chan = (rel.match(/(^|[\s._\-])([257])[. ]([01])(?=$|[\s._\-])/) || []).slice(2, 4).join('.');
  const flags = [...new Set(text.match(/(?:\uD83C[\uDDE6-\uDDFF]){2}/g) || [])].slice(0, 6).join(' ');
  const multi = !flags && /\b(multi|dual[\s.\-]?audio)\b/i.test(rel) ? 'Multi' : '';
  const unit = { TB: 1024 * 1024, GB: 1024, MB: 1 };
  const kind = s.infoHash || (s.url && /^magnet:/i.test(s.url)) ? 'torrent' : s.url && /^https?:/i.test(s.url) ? 'url' : 'other';
  return {
    q, hdr, remux: /remux/i.test(text), dvOnly: dvo, dvHdr: hdr === 'DV' && !dvo && /hdr(?!ip)/i.test(text),
    cam, codec, sound: [sound, chan].filter(Boolean).join(' '), langs: flags || multi,
    instant: /\[[A-Z]{2,3}\s?(\+|\u26a1)/.test(String(s.name || '')),   // a debrid add-on says its service has it already: [RD+], [RD⚡]
    waits: /\[[A-Z]{2,3}\s?(download|\u2b07|\u23f3)/i.test(String(s.name || '')),   // ... or that it would have to fetch it first: [RD download]
    mb: size ? parseFloat(size[1].replace(',', '.')) * unit[size[2].toUpperCase()] : 0,
    seedN: seeds ? parseInt(seeds[1], 10) : -1,
    size: size ? size[1].replace(',', '.') + ' ' + size[2].toUpperCase() : '',
    seeds: seeds ? seeds[1] : '',
    file: hint || lines[0] || String(s.name || '').replace(/\n/g, ' '),
    label: String(s.name || '').replace(/\n/g, ' · '),
    kind,
    // Torrentio's Real-Debrid links carry the torrent's hash in their path (…/<hash>/…), so a room knows the torrent
    hash: (s.infoHash || (String(s.url || '').match(/btih:([a-z0-9]+)/i) || [])[1] || (String(s.url || '').match(/\/([0-9a-f]{40})(?=\/|$)/i) || [])[1] || '').toLowerCase()
  };
}

// ------------------------------------------------------------------ sending torrents to Real-Debrid, and playing them

function magnetOf(s, name) {
  if (s.url && /^magnet:/i.test(s.url)) return s.url;
  let m = 'magnet:?xt=urn:btih:' + s.infoHash;
  if (name) m += '&dn=' + enc(name);
  (s.sources || []).forEach(src => { if (/^tracker:/.test(src)) m += '&tr=' + enc(src.slice(8)); });
  return m;
}

/** Which files of a torrent to fetch: the one the source points at, else the episode, else the film. */
function pickFiles(info, s, ctx) {
  const files = info.files || [];
  const want = s && s.behaviorHints && s.behaviorHints.filename;
  if (want) {
    const f = files.find(x => baseName(x.path) === want);
    if (f) return [f.id];
  }
  if (s && s.fileIdx != null) {
    const f = files.find(x => x.id === s.fileIdx + 1);
    if (f && isVideo(f.path)) return [f.id];
  }
  const vids = files.filter(x => isVideo(x.path));
  if (ctx && ctx.season != null && ctx.episode != null) {
    const re = new RegExp('s0*' + ctx.season + '[ ._-]*e0*' + ctx.episode + '(?!\\d)|\\b0*' + ctx.season + 'x0*' + ctx.episode + '(?!\\d)', 'i');
    const f = vids.find(x => re.test(x.path));
    if (f) return [f.id];
  }
  if (ctx && ctx.type === 'movie' && vids.length > 1) {
    return [vids.slice().sort((a, b) => b.bytes - a.bytes)[0].id];
  }
  return (vids.length ? vids : files).map(x => x.id);
}

const DONE = ['downloaded'];
const FAILED = ['magnet_error', 'error', 'virus', 'dead'];

/** Torrents this session is watching, by info hash. */
const Activity = {
  byHash: new Map(),
  listeners: new Set(),
  timer: null,
  rdList: null,
  rdListAt: 0,

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
  emit() { this.listeners.forEach(fn => { try { fn(); } catch (e) { console.error(e); } }); },

  ids: new Map(),   // info hash -> every torrent of the account with it (a pack is added once per episode)

  /** The account's torrents, kept for 30 s, to show which sources are already there. */
  async known() {
    if (this.rdList && Date.now() - this.rdListAt < 30e3) return this.rdList;
    try {
      this.take((await RD.call('GET', '/torrents?limit=500')) || [], 500);
    } catch (e) {
      this.rdList = this.rdList || [];
    }
    return this.rdList;
  },

  /** The account's list as just read: what is new is learnt, what moved on is brought up to date, what was deleted is forgotten. */
  take(list, limit) {
    this.rdList = list;
    this.rdListAt = Date.now();
    const there = new Set(), ids = new Map();
    for (const t of list) {
      const k = (t.hash || '').toLowerCase();
      if (!k) continue;
      there.add(t.id);
      if (!ids.has(k)) ids.set(k, []);
      ids.get(k).push(t);
    }
    this.ids = ids;
    let changed = false, live = false;
    // only a whole list says what is gone (a list cut at its limit doesn't)
    if (list.length < limit) for (const [k, x] of this.byHash) {
      if (x.id && !x.busy && !there.has(x.id)) { this.byHash.delete(k); changed = true; }
    }
    for (const [k, ts] of ids) {
      const x = this.byHash.get(k);
      if (!x) { const t = ts[0]; this.byHash.set(k, { id: t.id, status: t.status, progress: t.progress, speed: t.speed, info: null }); changed = true; }
      else if (!x.busy) {
        const t = ts.find(y => y.id === x.id);
        if (t && (t.status !== x.status || t.progress !== x.progress)) {
          if (t.status !== x.status) x.info = null;
          Object.assign(x, { status: t.status, progress: t.progress, speed: t.speed || 0 });
          changed = true;
        }
      }
      const now = this.byHash.get(k);
      if (now && now.id && !DONE.includes(now.status) && !FAILED.includes(now.status) && now.status !== 'failed') live = true;
    }
    if (live) this.watch();
    if (changed) this.emit();
  },

  /** A pack on Real-Debrid holds only the files that were asked for. Does it hold this episode?
      true or false, or null while it is finding out (everyone listening is told when it knows). */
  fits(hash, ep) {
    const x = this.byHash.get(hash);
    if (!x || !x.id || !DONE.includes(x.status)) return null;
    const key = ep.season + 'x' + ep.episode;
    x.fit = x.fit || {};
    if (key in x.fit) return x.fit[key];
    x.asking = x.asking || {};
    if (x.asking[key]) return null;
    x.asking[key] = true;
    this.fitsNow(hash, ep).then(() => { delete x.asking[key]; this.emit(); });
    return null;
  },

  /** The same question, waited for. When the account has the pack several times, the copy with this episode becomes the one in use. */
  async fitsNow(hash, ep) {
    const x = this.byHash.get(hash);
    if (!x || !x.id || !DONE.includes(x.status)) return false;
    const key = ep.season + 'x' + ep.episode;
    x.fit = x.fit || {};
    if (key in x.fit) return x.fit[key];
    // a torrent whose files carry no episode numbers at all is taken as it is
    const has = info => { const v = torrentFiles(info).filter(f => isVideo(f.name)); return v.some(f => Next.is(f.name, ep)) || !v.some(f => Next.ep(f.name)); };
    let ok = true;
    try {
      if (!x.info || !x.info.links || !x.info.links.length) x.info = await RD.call('GET', '/torrents/info/' + x.id);
      ok = has(x.info);
      if (!ok) {
        for (const t of (this.ids.get(hash) || []).filter(y => y.id !== x.id && DONE.includes(y.status)).slice(0, 8)) {
          const info = await RD.call('GET', '/torrents/info/' + t.id);
          if (has(info)) { x.id = t.id; x.info = info; x.fit = {}; ok = true; break; }
        }
      }
    } catch (e) { ok = true; /* can't tell: Play says what is wrong */ }
    x.fit[key] = ok;
    return ok;
  },

  async add(s, ctx) {
    const d = describe(s);
    const key = d.hash;
    const slot = { id: null, status: 'adding', progress: 0, speed: 0, info: null, error: null, busy: true, s, ctx };
    if (key) this.byHash.set(key, slot);
    this.emit();
    try {
      const add = await RD.call('POST', '/torrents/addMagnet', { magnet: magnetOf(s, d.file) });
      slot.id = add.id;
      let info = await RD.call('GET', '/torrents/info/' + add.id);
      for (let i = 0; i < 30 && info.status === 'magnet_conversion'; i++) {
        slot.status = info.status;
        this.emit();
        await sleep(1500);
        info = await RD.call('GET', '/torrents/info/' + add.id);
      }
      if (info.status === 'waiting_files_selection') {
        await RD.call('POST', '/torrents/selectFiles/' + add.id, { files: pickFiles(info, s, ctx).join(',') });
        info = await RD.call('GET', '/torrents/info/' + add.id);
      }
      Object.assign(slot, { status: info.status, progress: info.progress, speed: info.speed || 0, info });
      this.rdListAt = 0;
      this.watch();
    } catch (e) {
      slot.status = 'failed';
      slot.error = e.message;
      throw e;
    } finally {
      slot.busy = false;
      this.emit();
    }
    return slot;
  },

  watch() {
    if (this.timer) return;
    this.timer = setInterval(async () => {
      const live = [...this.byHash.values()].filter(x => x.id && x.status && !DONE.includes(x.status) && !FAILED.includes(x.status) && x.status !== 'failed' && x.status !== 'adding');
      if (!live.length) { clearInterval(this.timer); this.timer = null; return; }
      for (const x of live) {
        try {
          let info = await RD.call('GET', '/torrents/info/' + x.id);
          const was = x.status;
          // a magnet that took its time: the files are chosen now, as they would have been at once
          if (info.status === 'waiting_files_selection' && x.s && !x.busy) {
            await RD.call('POST', '/torrents/selectFiles/' + x.id, { files: pickFiles(info, x.s, x.ctx).join(',') });
            info = await RD.call('GET', '/torrents/info/' + x.id);
          }
          Object.assign(x, { status: info.status, progress: info.progress, speed: info.speed || 0, info });
          if (!DONE.includes(was) && DONE.includes(info.status)) toast('Ready on Real-Debrid: ' + (info.filename || 'your download'), false, 'trophy');
        } catch (e) { /* try again next round */ }
      }
      this.emit();
    }, 3000);
  }
};

function statusText(x) {
  if (!x) return '';
  if (x.status === 'adding') return 'Sending to Real-Debrid…';
  if (x.status === 'failed') return x.error || 'Failed';
  if (DONE.includes(x.status)) return 'Ready on Real-Debrid';
  if (FAILED.includes(x.status)) return 'Real-Debrid couldn\'t get this torrent';
  if (x.status === 'magnet_conversion') return 'Real-Debrid is finding the torrent…';
  if (x.status === 'waiting_files_selection') return 'Waiting for a file choice';
  if (x.status === 'queued') return 'Queued on Real-Debrid';
  if (x.status === 'downloading') return 'Real-Debrid is downloading · ' + (x.progress || 0) + '%' + (x.speed ? ' · ' + fmtSpeed(x.speed) : '');
  if (x.status === 'compressing' || x.status === 'uploading') return 'Real-Debrid is finishing up · ' + (x.progress || 0) + '%';
  return x.status;
}

/** The selected files of a finished torrent, each with its link. */
function torrentFiles(info) {
  const sel = (info.files || []).filter(f => f.selected === 1);
  const links = info.links || [];
  const hash = (info.hash || '').toLowerCase();
  if (sel.length !== links.length) return links.map((l, i) => ({ id: i, name: links.length === 1 ? info.filename : info.filename + ' (' + (i + 1) + ')', bytes: links.length === 1 ? info.bytes : 0, link: l, hash }));
  return sel.map((f, i) => ({ id: f.id, name: baseName(f.path), bytes: f.bytes, link: links[i], hash }));
}

/* Intro and recap times for the players' "Skip Intro" button, from two open, crowd-sourced databases
   (IntroDB and TheIntroDB), looked up by IMDb id, season and episode. The players also use the
   file's own chapters when they are named Intro, Opening or Recap. */
const Skips = {
  /** Remembers which title a torrent is, so playing it later from the Real-Debrid list can look it up. */
  remember(hash, ctx) {
    if (!hash || !ctx || !/^tt\d+$/.test(ctx.imdb || '')) return;
    const t = Store.get('wave.titles', {});
    t[hash.toLowerCase()] = { imdb: ctx.imdb, type: ctx.type, season: ctx.season, episode: ctx.episode, at: Date.now() };
    const keys = Object.keys(t);
    if (keys.length > 400) keys.sort((a, b) => t[a].at - t[b].at).slice(0, keys.length - 400).forEach(k => delete t[k]);
    Store.set('wave.titles', t);
  },
  forHash(hash) { return hash ? Store.get('wave.titles', {})[hash.toLowerCase()] || null : null; },

  /** The episode a file is: its name (S08E01, 8x01) wins over what's known about its torrent. */
  forFile(base, name, several) {
    if (!base) return null;
    const c = Object.assign({}, base);
    if (c.type !== 'series') return c;
    const m = /S(\d{1,2})[ ._-]?E(\d{1,3})/i.exec(name || '') || /\b(\d{1,2})x(\d{2,3})\b/i.exec(name || '');
    if (m) { c.season = +m[1]; c.episode = +m[2]; return c; }
    return several ? null : c;   // a season pack with names we can't read: better no button than a wrong one
  },

  /** {intro: [from, to], recap: [from, to]} in seconds, or null. Never takes more than a few seconds. */
  async lookup(ctx) {
    if (Settings.skipIntro === false || !ctx || !/^tt\d+$/.test(ctx.imdb || '')) return null;
    const series = ctx.type === 'series';
    if (series && (ctx.season == null || ctx.episode == null)) return null;
    const key = ctx.imdb + (series ? ':' + ctx.season + ':' + ctx.episode : '');
    const cache = Store.get('wave.skips', {});
    if (cache[key] && Date.now() - cache[key].at < 14 * 864e5) return cache[key].v;
    const q = 'imdb_id=' + ctx.imdb + (series ? '&season=' + ctx.season + '&episode=' + ctx.episode : '');
    const get = url => Promise.race([Host.json(url).catch(() => null), sleep(3500).then(() => null)]);
    const [a, b] = await Promise.all([
      get('https://api.introdb.app/segments?' + q + (series ? '' : '&is_movie=true')),
      get('https://api.theintrodb.org/v4/media?' + q)]);
    const v = {};
    const take = (name, seg) => {
      if (v[name] || !seg) return;
      const from = seg.start_ms != null ? seg.start_ms / 1000 : seg.start_sec != null ? seg.start_sec : 0;
      const to = seg.end_ms != null ? seg.end_ms / 1000 : seg.end_sec;
      if (to != null && to - from >= 5 && to - from <= 300) v[name] = [Math.round(from * 100) / 100, Math.round(to * 100) / 100];
    };
    if (a) { take('intro', a.intro); take('recap', a.recap); }
    if (b) { take('intro', (b.intro || [])[0]); take('recap', (b.recap || [])[0]); }
    const out = v.intro || v.recap ? v : null;
    if (a || b) {   // remember answers (even "nothing known"), not failures
      cache[key] = { at: Date.now(), v: out };
      const keys = Object.keys(cache);
      if (keys.length > 600) keys.sort((x, y) => cache[x].at - cache[y].at).slice(0, keys.length - 600).forEach(k => delete cache[k]);
      Store.set('wave.skips', cache);
    }
    return out;
  },
  async safe(ctx) { try { return await this.lookup(ctx); } catch (e) { return null; } }
};

// ------------------------------------------------------------------ subtitles from the internet

/* OpenSubtitles, through Stremio's free OpenSubtitles v3 service (no key): every film and episode RD Wave knows the
   IMDb id of. Ranked for this very video: a subtitle made for the same release (group, source, resolution) is
   timed to it. The player lists them under the file's own tracks and adds one by itself when your language is missing. */
const OnlineSubs = {
  LANGS: { eng: 'English', spa: 'Spanish', spn: 'Spanish (Latin America)', fre: 'French', fra: 'French', ger: 'German', deu: 'German',
    ita: 'Italian', por: 'Portuguese', pob: 'Portuguese (Brazil)', rus: 'Russian', chi: 'Chinese', zho: 'Chinese', zht: 'Chinese (Traditional)',
    ze: 'Chinese (bilingual)', jpn: 'Japanese', kor: 'Korean', ara: 'Arabic', hin: 'Hindi', tur: 'Turkish', pol: 'Polish', dut: 'Dutch', nld: 'Dutch',
    swe: 'Swedish', nor: 'Norwegian', dan: 'Danish', fin: 'Finnish', gre: 'Greek', ell: 'Greek', heb: 'Hebrew', tha: 'Thai', vie: 'Vietnamese',
    ind: 'Indonesian', may: 'Malay', msa: 'Malay', cze: 'Czech', ces: 'Czech', slo: 'Slovak', slk: 'Slovak', hun: 'Hungarian', rum: 'Romanian',
    ron: 'Romanian', bul: 'Bulgarian', hrv: 'Croatian', scc: 'Serbian', srp: 'Serbian', slv: 'Slovenian', ukr: 'Ukrainian', per: 'Persian',
    fas: 'Persian', est: 'Estonian', lav: 'Latvian', lit: 'Lithuanian', mac: 'Macedonian', mkd: 'Macedonian', alb: 'Albanian', sqi: 'Albanian',
    bos: 'Bosnian', cat: 'Catalan', baq: 'Basque', eus: 'Basque', glg: 'Galician', ice: 'Icelandic', isl: 'Icelandic', ben: 'Bengali', tam: 'Tamil',
    tel: 'Telugu', mal: 'Malayalam', urd: 'Urdu', tgl: 'Tagalog', fil: 'Filipino' },
  pending: new Map(),
  cache: new Map(),

  /** The words of a release name that tell releases apart ("the.office.s08e01.1080p.web.h264-ggez" -> 1080p, web, h264, ggez). */
  words(n) {
    return String(n || '').toLowerCase().replace(/\.(mkv|mp4|avi|srt|sub|ass)$/, '').split(/[^a-z0-9]+/)
      .filter(w => w && !/^s\d+e\d+$|^s\d+$|^e\d+$/.test(w) && w.length > 1);
  },

  /** Starts looking (for a video about to play, alongside the other lookups before it starts). */
  early(ctx, file) { this.find(ctx, file, 0).catch(() => {}); },

  /** [{l: 'English', c: 'eng', u: url, r: release}], best match to this video first, at most 3 a language.
      Waits at most `wait` ms so a slow service never holds a video up; the answer is kept for next time. */
  async find(ctx, file, wait = 3500) {
    if (!ctx || !/^tt\d+$/.test(ctx.imdb || '') || Settings.onlineSubs === false) return [];
    const series = ctx.type === 'series';
    if (series && (ctx.season == null || ctx.episode == null)) return [];
    const id = ctx.imdb + (series ? ':' + ctx.season + ':' + ctx.episode : '');
    let list = this.cache.get(id);
    if (!list) {
      let p = this.pending.get(id);
      if (!p) {
        p = (async () => {
          const ctl = new AbortController();
          const timer = setTimeout(() => ctl.abort(), 15000);
          try {
            const r = await (Host.lg ? Host.http : fetch)(CFG.subtitles + '/subtitles/' + (series ? 'series' : 'movie') + '/' + encodeURIComponent(id) + '.json', { signal: ctl.signal, once: true });
            const l = r.ok ? ((await r.json()).subtitles || []) : [];
            if (l.length) this.cache.set(id, l);
            return l;
          } catch (e) { return []; } finally { clearTimeout(timer); this.pending.delete(id); }
        })();
        this.pending.set(id, p);
      }
      list = (await Promise.race([p, new Promise(r => setTimeout(() => r(null), wait))])) || [];
    }
    const mine = new Set(this.words(file));
    const group = (/-([a-z0-9]+)$/i.exec(String(file || '').replace(/\.[a-z0-9]{2,4}$/i, '')) || [])[1];
    const score = s => {
      const rel = s.movieReleaseName || s.subtitleFileName || '';
      let n = this.words(rel).filter(w => mine.has(w)).length;
      if (group && (s.releaseGroup || '').toLowerCase() === group.toLowerCase()) n += 4;
      return n;
    };
    const out = [], per = {};
    list.map((s, i) => ({ s, i, n: score(s) })).sort((a, b) => b.n - a.n || a.i - b.i).forEach(({ s }) => {
      const c = String(s.lang || '').toLowerCase();
      if (!s.url || !/^https:|^http:\/\/127\.0\.0\.1[:/]/i.test(s.url)) return;   // (a local stand-in in tests)
      if ((per[c] = (per[c] || 0) + 1) > 3) return;
      out.push({ l: this.LANGS[c] || c.toUpperCase(), c, u: s.url, r: String(s.movieReleaseName || s.subtitleFileName || '').slice(0, 80) });
    });
    return out.slice(0, 80);
  },
  /** For the PC's player: the list as one request parameter ('' when there are none). */
  async param(ctx, file) { try { const l = await this.find(ctx, file); return l.length ? JSON.stringify(l) : ''; } catch (e) { return ''; } }
};

const Player = {
  label() { return 'Play'; },

  /** Plays a Real-Debrid file. On the PC it downloads (fast, many connections) and plays as soon as the start is in. */
  /** One start at a time: a second press while the first is getting ready does nothing, and a slow start says so. */
  async once(key, fn) {
    if (this.starting === key && Date.now() - this.startingAt < 20e3) return;
    this.starting = key;
    this.startingAt = Date.now();
    const slow = setTimeout(() => toast('Starting…'), 1200);
    try { return await fn(); }
    finally { clearTimeout(slow); if (this.starting === key) this.starting = null; }
  },

  play(file, title, ctx) { return this.once('p:' + (file && (file.link || file.name)), () => this.playNow(file, title, ctx)); },
  async playNow(file, title, ctx) {
    Music.holdForVideo();
    if (dvOnly(file && file.name)) toast(DV_ONLY_TIP);
    Next.remember(file, title, ctx, 'play');
    OnlineSubs.early(ctx, file && file.name);
    const pc = Host.kind === 'pc';
    const [skips, label, subs] = await Promise.all([Skips.safe(ctx), pc ? Eps.labelFor(ctx).catch(() => '') : '', pc ? OnlineSubs.param(ctx, file.name) : '']);
    if (pc) {
      const r = await Host.pc('play', { link: file.link, name: file.name || '', title: title || '', label, size: file.bytes || 0, skips: skips ? JSON.stringify(skips) : '', resume: resumeFor(ctx) || null, subs });
      if (r.message) toast(r.message);
      return;
    }
    const u = await RD.call('POST', '/unrestrict/link', { link: file.link });
    if (Host.android) await this.androidPlay(u.download, title || u.filename || file.name || '', skips, u.filename || file.name, ctx, file.link);
    else if (Host.lg) await TvPlayer.open({ url: u.download, title: title || u.filename || file.name || '', file: u.filename || file.name || '', ctx, link: file.link, skips });
    else window.open(u.download, '_blank', 'noopener');
  },

  /** Plays a Real-Debrid file straight from Real-Debrid without keeping it (PC; the phone always streams). */
  async streamFile(file, title, ctx) {
    const u = await RD.call('POST', '/unrestrict/link', { link: file.link });
    await this.stream(u.download, title || u.filename || file.name, ctx, u.filename || file.name, { file });
  },

  /** The phone's built-in player (or VLC/another app when chosen). `link` comes back with what was watched, for Stremio. */
  async androidPlay(url, title, skips, file, ctx, link) {
    if (Store.get('wave.player', 'builtin') === 'builtin' && Host.android.playInternal) {
      // "S1 · E8 · Name" under the title, and Next episode for a stream whose link doesn't say it's an episode
      const [label, subs] = await Promise.all([Eps.labelFor(ctx).catch(() => ''), OnlineSubs.find(ctx, file).catch(() => [])]);
      const extra = JSON.stringify({ resume: resumeFor(ctx) || 0, link: link || url, file: file || '', label: label || '', ep: !!(ctx && ctx.type === 'series'), subs });
      Host.android.playInternal(url, title, 0, 0, Settings.skipIntro === false ? 'off' : JSON.stringify(Object.assign({ file: file || '' }, skips || {})), extra);
    } else Host.android.play(url, title);
  },

  /** Plays a link without keeping it. opts: {file} the Real-Debrid file it came from, {binge} the source's
      release group (Torrentio's bingeGroup), so Next episode carries on with the same release. */
  stream(url, title, ctx, file, opts) { return this.once('s:' + url, () => this.streamNow(url, title, ctx, file, opts)); },
  async streamNow(url, title, ctx, file, opts) {
    Music.holdForVideo();
    if (dvOnly(file)) toast(DV_ONLY_TIP);
    if (ctx) Plays.remember({ link: url }, ctx);
    const rd = opts && opts.file;
    Next.remember(rd ? Object.assign({}, rd, { name: file || rd.name }) : { name: file || '', link: url }, title, ctx, 'stream', opts && opts.binge);
    OnlineSubs.early(ctx, file);
    const pc = Host.kind === 'pc';
    const [skips, label, subs] = await Promise.all([Skips.safe(ctx), pc ? Eps.labelFor(ctx).catch(() => '') : '', pc ? OnlineSubs.param(ctx, file) : '']);
    if (pc) {
      // the file's name and whether it's an episode let the player offer Next episode for a stream too
      const r = await Host.pc('stream', { url, title: title || '', file: file || '', ep: ctx && ctx.type === 'series' ? '1' : '', label, skips: skips ? JSON.stringify(skips) : '', resume: resumeFor(ctx) || null, subs });
      if (r.message) toast(r.message);
    } else if (Host.android) await this.androidPlay(url, title || '', skips, file || '', ctx, url);
    else if (Host.lg) await TvPlayer.open({ url, title: title || '', file: file || '', ctx, link: url, skips });
    else window.open(url, '_blank', 'noopener');
  },

  /** Picks the file of a finished torrent (asking when there are several videos), then plays, streams or downloads it. */
  async playTorrent(info, title, how, ctx, extra) {
    const files = torrentFiles(info);
    if (!files.length) throw new Error('Real-Debrid has no links for this torrent yet.');
    let pick = files[0];
    let vids = files.filter(f => isVideo(f.name));
    const ep = ctx && ctx.season != null && ctx.episode != null ? { season: +ctx.season, episode: +ctx.episode } : null;
    if (ep && vids.length) {
      const mine = vids.filter(f => Next.is(f.name, ep));
      if (mine.length) vids = mine;
      else if (vids.some(f => Next.ep(f.name))) throw new Error('Real-Debrid has other episodes of this pack, but not this one. Add it to Real-Debrid from here to get it.');
    }
    if (vids.length > 1) {
      const i = await choose('Which file?', vids.map(f => f.name + (f.bytes ? '  ·  ' + fmtBytes(f.bytes) : '') + (dvOnly(f.name) ? '  ·  DV only, colours will be off' : '')));
      if (i == null) return;
      pick = vids[i];
    } else if (vids.length === 1) pick = vids[0];
    const c = Skips.forFile(ctx || Skips.forHash(info.hash), pick.name, vids.length > 1);
    if (how === 'save') await Downloads.start(pick, title, c);
    else if (how === 'room') { Plays.remember(pick, c); await Room.pick({ link: pick.link, name: pick.name }, title, c, Object.assign({ hash: info.hash }, extra)); }
    else if (how === 'stream') await this.streamFile(pick, title, c);
    else await this.play(pick, title, c);
  }
};

// ------------------------------------------------------------------ torrents played directly (no Real-Debrid)

/* Like Stremio: RD Wave itself gets a torrent from the people sharing it and plays it while it comes in. The app
   (PC or phone) runs the torrent and serves the file to its player; the page asks for the file list and the link. */
const Torrent = {
  available() { return Host.kind === 'pc' || !!(Host.android && Host.android.torrent); },

  async call(cmd, params) {
    if (Host.kind === 'pc') return Host.pc('bt/' + cmd, params);
    const r = JSON.parse(Host.android.torrent(cmd, JSON.stringify(params || {})) || '{}');
    if (r.ok === false) throw new Error(r.error || 'Something went wrong.');
    return r;
  },

  trackers(s) { return ((s && s.sources) || []).filter(x => /^tracker:/.test(x)).map(x => x.slice(8)); },

  people(n) { return n + (n === 1 ? ' person' : ' people'); },

  /** Starts it and waits for its file list. say(text) tells how it goes; alive() false stops waiting. */
  async files(hash, trackers, say, alive) {
    let st = await this.call('open', { hash, tr: JSON.stringify(trackers || []) });
    const t0 = Date.now();
    while (!st.files) {
      if (alive && !alive()) return null;
      if (Date.now() - t0 > 120e3) throw new Error(st.peers ? 'The people sharing this torrent didn\'t send its file list. Try another source.' : 'No one seems to be sharing this torrent right now. Try another source.');
      if (say) say(st.peers ? 'Connected to ' + this.people(st.peers) + ' · getting the file list' : 'Looking for people sharing it' + (st.known ? ' · ' + st.known + ' found' : '…'));
      await sleep(600);
      st = await this.call('status', { hash });
    }
    return st;
  },

  /** The file to play: the one the source names, else the episode, else the biggest video. */
  pick(files, s, ctx) {
    const vids = files.filter(f => isVideo(f.path));
    const want = s && s.behaviorHints && s.behaviorHints.filename;
    if (want) { const f = files.find(x => baseName(x.path) === want); if (f) return f; }
    if (s && s.fileIdx != null) { const f = files.find(x => x.i === +s.fileIdx); if (f && isVideo(f.path)) return f; }
    if (ctx && ctx.type === 'series' && ctx.season != null && ctx.episode != null) {
      const re = new RegExp('s0*' + ctx.season + '[ ._-]*e0*' + ctx.episode + '(?!\\d)|\\b0*' + ctx.season + 'x0*' + ctx.episode + '(?!\\d)', 'i');
      const f = vids.find(x => re.test(baseName(x.path)));
      if (f) return f;
    }
    return vids.sort((a, b) => b.size - a.size)[0] || null;
  },

  /** The link to play a torrent source: its file list, then the start and end of the file (so the player opens at once). */
  async open(s, ctx, say, alive) {
    const d = describe(s);
    if (!d.hash) throw new Error('This source doesn\'t say which torrent it is.');
    const st = await this.files(d.hash, this.trackers(s), say, alive);
    if (!st) return null;
    const f = this.pick(st.files, s, ctx);
    if (!f) throw new Error('This torrent has no video in it.');
    const sel = await this.call('select', { hash: d.hash, file: f.i });
    const t0 = Date.now();
    for (;;) {
      if (alive && !alive()) return null;
      const x = await this.call('status', { hash: d.hash });
      const need = Math.min(x.size || 0, 4 << 20);
      if ((x.ready || 0) >= need && x.tail) break;
      if (Date.now() - t0 > 180e3) throw new Error('This torrent is coming in too slowly to play. Try another source.');
      if (say) say('Getting the start · ' + this.people(x.peers || 0) + (x.speed > 0 ? ' · ' + fmtBytes(x.speed) + '/s' : ''));
      await sleep(500);
    }
    return { url: sel.url, name: sel.name, size: sel.size, hash: d.hash };
  }
};

// ------------------------------------------------------------------ the players' Next episode button

/* Episode lists from the show's details (Cinemeta): the players' "S1 · E8 · Name" line, and which episode
   comes next (specials skipped; after a season's last episode, the next season). */
const Eps = {
  shows: new Map(),   // imdb -> {name, list: [{season, episode, name}] in order}
  keep(meta) {
    if (!meta || !meta.id || !Array.isArray(meta.videos)) return;
    const list = meta.videos
      .map(v => ({ season: +v.season, episode: +(v.episode != null ? v.episode : v.number), name: v.name || v.title || '' }))
      .filter(v => v.season > 0 && v.episode > 0)
      .sort((x, y) => x.season - y.season || x.episode - y.episode);
    this.shows.set(String(meta.id).split(':')[0], { name: meta.name || '', list });
  },
  async load(imdb) {
    if (!imdb) return null;
    if (!this.shows.has(imdb)) { try { this.keep(await Addons.meta('series', imdb)); } catch (e) { /* no names, then */ } }
    return this.shows.get(imdb) || null;
  },
  find(imdb, season, episode) {
    const sh = this.shows.get(imdb);
    return sh ? sh.list.find(v => v.season === +season && v.episode === +episode) || null : null;
  },
  /** "S1 · E8 · The Name" for an episode (just "S1 · E8" when the name isn't known); '' for a film. */
  label(ctx) {
    if (!ctx || ctx.type !== 'series' || ctx.season == null || ctx.episode == null) return '';
    const v = this.find(ctx.imdb, ctx.season, ctx.episode);
    return 'S' + ctx.season + ' · E' + ctx.episode + (v && v.name ? ' · ' + v.name : '');
  },
  /** The same, fetching the show's episode list first if need be (never holding a video up for long). */
  async labelFor(ctx) {
    if (ctx && ctx.type === 'series' && ctx.imdb && !this.shows.has(ctx.imdb)) await Promise.race([this.load(ctx.imdb), sleep(2500)]);
    return this.label(ctx);
  },
  /** The episode after season s episode e: {season, episode}, null after the last one, undefined if unknown. */
  after(imdb, s, e) {
    const sh = this.shows.get(imdb);
    if (!sh || !sh.list.length) return undefined;
    return sh.list.find(v => v.season > s || (v.season === s && v.episode > e)) || null;
  }
};

/* The players' Next episode button. With the show known (it was opened from its page in RD Wave), it asks
   the sources (Torrentio) for the next episode of that very show, by its IMDb id, and keeps to the same
   release when the source says which one it is (Torrentio's bingeGroup, as Stremio does). The same season
   pack, when that's what is playing, is used directly. Only when the show isn't known does it look through
   the account's torrents, and then only for one named exactly like the show. It plays the way the last one
   played: streamed, or downloaded and played. */
const Next = {
  last: null,
  busy: 0,

  remember(file, title, ctx, how, binge) {
    if (ctx) Plays.remember(file, ctx);
    else if (file) ctx = Plays.find(file.link, file.name);
    if (file && (file.name || file.link)) this.last = { name: file.name || '', hash: file.hash || null, link: file.link || null, title: title || '', ctx: ctx || null, how: how || 'play', binge: binge || null };
    this.warm(ctx);
  },

  /** While an episode plays, asks the sources for the one after it, quietly, so Next finds them ready
      (on a slow network an answer can take half a minute). Kept 40 minutes. */
  warm(ctx) {
    clearTimeout(this.warmT);
    if (!ctx || ctx.type !== 'series' || !/^tt\d+$/.test(ctx.imdb || '') || ctx.season == null || ctx.episode == null) return;
    this.warmT = setTimeout(async () => {
      try {
        await Promise.race([Eps.load(ctx.imdb), sleep(8000)]);
        const nx = Eps.after(ctx.imdb, +ctx.season, +ctx.episode);
        if (nx === null) return;   // the last episode there is
        const w = nx || { season: +ctx.season, episode: +ctx.episode + 1 };
        await Addons.warm('series', ctx.imdb + ':' + w.season + ':' + w.episode, 40 * 60e3);
      } catch (e) { /* Next asks again when it's pressed */ }
    }, 20e3);
  },

  /** {season, from, to} from a name like S07E25-E26, S08E01 or 8x01. */
  ep(n) {
    n = String(n || '');
    let m = /S(\d{1,2})[ ._-]*E(\d{1,3})(?:[-_ ]?E(\d{1,3}))?(?!\d)/i.exec(n);
    if (!m) m = /(?:^|[^a-z\d])(\d{1,2})x(\d{2,3})(?!\d)/i.exec(n);
    return m ? { season: +m[1], from: +m[2], to: m[3] ? +m[3] : +m[2] } : null;
  },
  is(n, w) { const e = this.ep(n); return !!e && e.season === w.season && w.episode >= e.from && w.episode <= e.to; },

  /** The show's name, squeezed, from a file or torrent name: "The.Office.US.S08..." -> "theofficeus". */
  show(n) {
    const head = String(n || '').split(/[ ._\-[(]*(?:S\d{1,2}(?:[ ._-]*E\d{1,3})?(?![a-z\d])|\d{1,2}x\d{2,3}(?!\d)|season[ ._-]*\d|complete(?![a-z]))/i)[0];
    return head.toLowerCase().replace(/(^|[^\d])(19|20)\d\d(?!\d)/g, '$1').replace(/[^a-z0-9]+/g, '');
  },
  /** The same show by name: exactly the same name. (Never "starts with": Adventure Time is not Adventure Time: Fionna & Cake.) */
  same(a, b) { return !!a && !!b && a === b; },

  say(id, text, failed) {
    if (Host.kind === 'pc') return Host.pc('next', { id, text, failed: failed ? '1' : '' }).catch(() => null);
    if (Host.android && Host.android.nextNote) Host.android.nextNote(String(text), !!failed);
    if (Host.lg && typeof TvPlayer !== 'undefined') TvPlayer.note(String(text), !!failed);
  },

  /** The player's request: {id, file, title, link}. */
  async go(m) {
    const id = m.id || 0;
    // in a room, Next moves everyone on together
    if (typeof Room !== 'undefined' && Room.s && Room.s.video && Room.s.phase !== 'lobby') { Room.askNext(id); return; }
    const run = ++this.busy;
    const say = (t, failed) => { if (run === this.busy) this.say(id, t, failed); };
    try {
      const last = this.last && ((m.file && this.last.name === m.file) || (m.link && this.last.link === m.link) || (!m.file && this.last.title === m.title)) ? this.last : null;
      const name = m.file || (last && last.name) || m.title || '';
      const base = last && last.ctx && last.ctx.type === 'series' ? last.ctx : null;
      // which episode this is: the show's page said so; else the file's name
      const fromPage = base && base.season != null && base.episode != null ? { season: +base.season, from: +base.episode, to: +base.episode } : null;
      const fromName = this.ep(name) || this.ep(m.title);
      const cur = fromPage && fromName && fromName.season === fromPage.season && fromName.from === fromPage.from ? fromName : fromPage || fromName;
      if (!cur) throw new Error('This doesn\'t look like an episode of a show.');
      const key = this.show(name) || this.show(m.title);
      const imdb = (base && base.imdb) || this.imdbFor(key, last && last.hash);

      let wants = [{ season: cur.season, episode: cur.to + 1 }, { season: cur.season + 1, episode: 1 }];
      if (imdb) {
        await Promise.race([Eps.load(imdb), sleep(4000)]);
        const nx = Eps.after(imdb, cur.season, cur.to);
        if (nx === null) throw new Error('That was the last episode there is.');
        if (nx) wants = [{ season: nx.season, episode: nx.episode }];
      }
      say('Looking for S' + wants[0].season + ' E' + wants[0].episode);   // under the ring at once, not a silent spinner
      const show = (imdb && Eps.shows.get(imdb) && Eps.shows.get(imdb).name) || (base && last.title) || '';

      // already downloaded to this phone: that copy (no data used, and it plays offline)
      const local = Host.android && Host.android.playDownload ? this.inDownloads(wants, key) : null;
      if (local) {
        if (run !== this.busy) return;
        const it = local.it;
        const ctx = base ? Object.assign({}, base, { season: local.w.season, episode: local.w.episode }) : Plays.find(it.link, it.name);
        this.remember({ name: it.name, link: it.link }, it.title || it.name, ctx, 'play');
        say(Eps.label(ctx) || local.label);
        const subs = await OnlineSubs.find(ctx, it.name).catch(() => []);
        Host.android.playDownload(it.id, JSON.stringify({ resume: resumeFor(ctx) || 0, label: Eps.label(ctx) || '', ep: true, subs }));
        return;
      }
      const rd = RD.hasAuth();
      if (!rd && !Torrent.available()) throw new Error('Connect Real-Debrid first.');

      // the same season pack (the very same torrent), then the sources by the show's IMDb id;
      // the account's other torrents only when the show isn't known, and only with exactly its name
      let found = rd && last && last.hash ? await this.inAccount(wants, null, last.hash, base) : null;
      if (!found && imdb) found = await this.fromSources(imdb, wants, name, last && last.binge, say, run);
      else if (!found && !rd) throw new Error('RD Wave doesn\'t know which show this is, so it can\'t ask your sources for the next episode. Play it from the show\'s page in RD Wave.');
      else if (!found) {
        found = await this.inAccount(wants, key, null, base);
        if (!found) throw new Error('RD Wave doesn\'t know which show this is, so it can\'t ask your sources for the next episode. Play it from the show\'s page in RD Wave.');
      }
      if (run !== this.busy) return;
      if (!found) throw new Error('Your sources don\'t have the next episode.');
      const title = show || found.title;
      say(Eps.label(found.ctx) || found.label);   // which episode is coming, under the ring
      if (found.url) {
        await Player.stream(found.url, title, found.ctx, found.fileName, { binge: found.binge });
        return;
      }
      Skips.remember(found.file.hash, found.ctx);
      if (last && last.how === 'stream' && Host.kind === 'pc') await Player.streamFile(found.file, title, found.ctx);
      else await Player.play(found.file, title, found.ctx);
    } catch (e) {
      say(e.message || 'Couldn\'t get the next episode.', true);
    }
  },

  /** For a room: the episode after v ({name, fileName, title, ctx, hash, binge}), as Room.pick takes it:
      { src, title, ctx, extra, label }, or null when there's none. A download on this PC first, then the same pack
      in Real-Debrid, then the sources. alive() false: stop looking. */
  async findAfter(v, alive) {
    const name = v.fileName || v.name || v.title || '';
    const base = v.ctx && v.ctx.type === 'series' ? v.ctx : null;
    const fromPage = base && base.season != null && base.episode != null ? { season: +base.season, from: +base.episode, to: +base.episode } : null;
    const fromName = this.ep(name) || this.ep(v.title);
    const cur = fromPage && fromName && fromName.season === fromPage.season && fromName.from === fromPage.from ? fromName : fromPage || fromName;
    if (!cur) return null;
    const key = this.show(name) || this.show(v.title);
    const imdb = (base && base.imdb) || this.imdbFor(key, v.hash);
    let wants = [{ season: cur.season, episode: cur.to + 1 }, { season: cur.season + 1, episode: 1 }];
    if (imdb) {
      await Promise.race([Eps.load(imdb), sleep(4000)]);
      const nx = Eps.after(imdb, cur.season, cur.to);
      if (nx === null) return null;
      if (nx) wants = [{ season: nx.season, episode: nx.episode }];
    }
    const ctxFor = w => base ? Object.assign({}, base, { season: w.season, episode: w.episode }) : imdb ? { imdb, type: 'series', season: w.season, episode: w.episode } : null;
    const show = (imdb && Eps.shows.get(imdb) && Eps.shows.get(imdb).name) || v.title || '';
    if (Host.kind === 'pc') {
      const list = await Host.pc('downloads').catch(() => null);
      for (const w of wants) {
        const x = list && (list.items || []).find(i => i.media && i.path && i.state !== 'error' && this.is(i.name, w) && (!key || this.same(this.show(i.name), key)));
        if (x) return { src: { path: x.path, name: x.name, size: x.bytes }, title: show || x.title || x.name, ctx: ctxFor(w) || Plays.find(x.link, x.name), extra: {}, label: 'S' + w.season + ' E' + w.episode };
      }
    }
    if (!alive()) return null;
    const rd = RD.hasAuth();
    let found = rd && v.hash ? await this.inAccount(wants, null, String(v.hash).toLowerCase(), base) : null;
    if (!found && rd && !imdb && key) found = await this.inAccount(wants, key, null, base);
    if (!found && imdb && alive()) found = await this.fromSources(imdb, wants, name, v.binge, () => {}, alive);
    if (!found || !alive()) return null;
    const title = show || found.title;
    if (found.url) return { src: { url: found.url, name: found.fileName || '' }, title, ctx: found.ctx, extra: { hash: found.hash || null, binge: found.binge || null }, label: found.label };
    return { src: { link: found.file.link, name: found.file.name }, title, ctx: found.ctx, extra: { hash: found.hash || null, binge: v.binge || null }, label: found.label };
  },

  /** A finished download on this phone of one of the wanted episodes, of the same show. */
  inDownloads(wants, key) {
    let items = [];
    try { items = JSON.parse(Host.android.downloads() || '{}').items || []; } catch (e) { return null; }
    for (const w of wants) {
      const it = items.find(i => i.state === 'done' && this.is(i.name, w) && (!key || this.same(this.show(i.name), key)));
      if (it) return { it, w, label: 'S' + w.season + ' E' + w.episode };
    }
    return null;
  },

  /** In the account already: the same pack, else other torrents of the show. */
  async inAccount(wants, key, hash, base) {
    Activity.rdListAt = 0;
    const list = (await Activity.known()).filter(t => DONE.includes(t.status));
    const mine = list.filter(t => (hash && (t.hash || '').toLowerCase() === hash) || (key && this.same(this.show(t.filename), key)));
    mine.sort((a, b) => ((b.hash || '').toLowerCase() === hash) - ((a.hash || '').toLowerCase() === hash));
    const infos = new Map();
    for (const w of wants) {
      let tried = 0;
      for (const t of mine) {
        const e = this.ep(t.filename);
        const isPack = !e || (t.hash || '').toLowerCase() === hash;
        if (!isPack && !this.is(t.filename, w)) continue;                // a single episode, but not this one
        if (!isPack && e && e.season !== w.season) continue;
        if (++tried > 12) break;
        let info = infos.get(t.id);
        if (!info) { info = await RD.call('GET', '/torrents/info/' + t.id); infos.set(t.id, info); }
        const files = torrentFiles(info).filter(f => isVideo(f.name));
        const f = files.find(x => this.is(x.name, w)) || (files.length === 1 && this.is(info.filename, w) ? files[0] : null);
        if (!f) continue;
        const known = Skips.forHash(info.hash) || base;
        const ctx = known && known.type === 'series' ? Object.assign({}, known, { season: w.season, episode: w.episode }) : null;
        return { file: f, title: titleOf(info, f), ctx, label: 'S' + w.season + ' E' + w.episode, hash: info.hash };
      }
    }
    return null;
  },

  /** Which show (IMDb id) a torrent of the account was played as, from RD Wave's own notes. */
  imdbFor(key, hash) {
    const titles = Store.get('wave.titles', {});
    if (hash && titles[hash] && titles[hash].type === 'series') return titles[hash].imdb;
    const list = Activity.rdList || [];
    for (const t of list) {
      const k = (t.hash || '').toLowerCase();
      if (titles[k] && titles[k].type === 'series' && this.same(this.show(t.filename), key)) return titles[k].imdb;
    }
    return null;
  },

  /** Asks the sources for the episode, by the show's IMDb id. Best: the same release as the one playing
      (bingeGroup), already on Real-Debrid (Torrentio's [RD+], or a torrent already in the account), from
      Torrentio, the same quality. A link (Torrentio with Real-Debrid) is streamed as it is; a plain torrent is
      sent to Real-Debrid first. */
  async fromSources(imdb, wants, curName, binge, say, run) {
    const gone = () => typeof run === 'function' ? !run() : run !== this.busy;
    const like = describe({ title: curName });
    const torrentio = a => /torrentio/i.test([a.manifest && a.manifest.id, a.manifest && a.manifest.name, a.base].join(' '));
    const cachedLink = x => /\[[A-Za-z]{2,3}\+\]/.test(String(x.name || ''));
    for (const w of wants) {
      const found = [], errs = [];
      let asked = 0;
      await Addons.streams('series', imdb + ':' + w.season + ':' + w.episode, (a, streams, err) => {
        asked++;
        if (err) errs.push((a.manifest && a.manifest.name || 'A source') + ': ' + err.message);
        streams.forEach(x => { if (x) found.push({ a, x }); });
      });
      if (gone()) return null;
      const usable = found.filter(({ x }) => { const k = describe(x).kind; return k === 'torrent' || k === 'url'; });
      // no source could be asked at all: say why, rather than going on as if the episode didn't exist
      if (!usable.length && asked && errs.length === asked) throw new Error('The sources didn\'t answer. ' + errs.join(' · '));
      if (!usable.length) continue;
      await Activity.known();
      const score = ({ a, x }) => {
        const d = describe(x);
        const have = d.hash && Activity.byHash.get(d.hash);
        return (binge && x.behaviorHints && x.behaviorHints.bingeGroup === binge ? 1e7 : 0) +
          (cachedLink(x) || (have && DONE.includes(have.status)) ? 1e6 : 0) + (torrentio(a) ? 1e5 : 0) +
          (like.q && d.q === like.q ? 1e4 : 0) + (d.dvOnly ? 0 : 1000) + (like.hdr === d.hdr ? 100 : 0) + Math.min(+d.seeds || 0, 99);
      };
      usable.sort((p, q) => score(q) - score(p));
      const pick = usable[0].x;
      const d = describe(pick);
      const ctx = { imdb, type: 'series', season: w.season, episode: w.episode };
      const label = 'S' + w.season + ' E' + w.episode;
      if (d.kind === 'url') return { hash: d.hash || null, url: pick.url, fileName: (pick.behaviorHints && pick.behaviorHints.filename) || '', binge: (pick.behaviorHints && pick.behaviorHints.bingeGroup) || null, title: '', ctx, label };
      if (!RD.hasAuth()) {
        // no Real-Debrid: the torrent itself, as Stremio does
        const r = await Torrent.open(pick, ctx, t => say(label + ' · ' + t), () => !gone());
        if (!r) return null;
        return { url: r.url, fileName: r.name, binge: (pick.behaviorHints && pick.behaviorHints.bingeGroup) || null, title: '', ctx, label };
      }
      Skips.remember(d.hash, ctx);
      let x = d.hash && Activity.byHash.get(d.hash);
      // the pack is on Real-Debrid from an earlier episode, without this one: it is asked for too
      if (x && x.id && DONE.includes(x.status) && !(await Activity.fitsNow(d.hash, w))) x = null;
      if (!x || !x.id || x.status === 'failed' || FAILED.includes(x.status)) {
        say('Adding S' + w.season + ' E' + w.episode + ' to Real-Debrid');
        x = await Activity.add(pick, ctx);
      }
      const t0 = Date.now();
      while (!DONE.includes(x.status)) {
        if (gone()) return null;
        if (x.status === 'failed' || FAILED.includes(x.status)) throw new Error('Real-Debrid couldn\'t get the next episode.');
        if (Date.now() - t0 > 45 * 60e3) throw new Error('Real-Debrid is still fetching the next episode. It\'ll be in your list when it\'s done.');
        say('Real-Debrid is fetching S' + w.season + ' E' + w.episode + (x.progress ? ' · ' + x.progress + '%' : ''));
        await sleep(3000);
        const info = await RD.call('GET', '/torrents/info/' + x.id);
        Object.assign(x, { status: info.status, progress: info.progress, speed: info.speed || 0, info });
      }
      if (!x.info || !x.info.links || !x.info.links.length) x.info = await RD.call('GET', '/torrents/info/' + x.id);
      const files = torrentFiles(x.info).filter(f => isVideo(f.name));
      const f = files.find(y => this.is(y.name, w)) || (files.length === 1 && !this.ep(files[0].name) ? files[0] : null);   // never another episode
      if (f) return { file: f, title: titleOf(x.info, f), ctx, label, hash: x.info.hash };
    }
    return null;
  }
};
Host.on('next', m => Next.go(m));
window.onNextEpisode = m => Next.go(typeof m === 'string' ? JSON.parse(m) : m);   // the Android player
Host.on('cinema', m => { if (!m.on) Next.busy++; });                              // the player closed: stop looking

// ------------------------------------------------------------------ downloads: files kept on this PC or phone

const Downloads = {
  list: null,
  listeners: new Set(),
  available() { return Host.kind === 'pc' || !!(Host.android && Host.android.downloads); },
  where() { return Host.kind === 'pc' ? 'this PC' : 'your ' + device(); },

  async load() {
    if (Host.kind === 'pc') this.list = await Host.pc('downloads');
    else if (Host.android && Host.android.downloads) this.list = JSON.parse(Host.android.downloads() || '{"items":[]}');
    else this.list = { items: [] };
    this.badge();
    this.listeners.forEach(f => { try { f(this.list); } catch (e) { console.error(e); } });
    return this.list;
  },
  on(f) { this.listeners.add(f); return () => this.listeners.delete(f); },
  poke() {
    clearTimeout(this.pokeTimer);
    this.pokeTimer = setTimeout(() => this.load().catch(() => null), 150);
  },
  /** How many are downloading, next to Downloads in the spine. */
  badge() {
    const n = ((this.list && this.list.items) || []).filter(i => i.state === 'downloading').length;
    const b = document.querySelector('.cat[data-cat="downloads"] span');
    if (!b) return;
    let c = b.querySelector('.count');
    if (n && !c) { c = h('b.count'); b.append(c); }
    if (c) { if (n) c.textContent = n; else c.remove(); }
  },

  /** Download: asks what to keep (all of it, or on the PC only part of it), then starts. */
  async start(file, title, ctx) {
    Plays.remember(file, ctx);
    if (Host.kind === 'web') { const u = await RD.call('POST', '/unrestrict/link', { link: file.link }); window.open(u.download, '_blank', 'noopener'); return; }
    const skips = await Skips.safe(ctx);
    if (Host.android) {
      const u = await RD.call('POST', '/unrestrict/link', { link: file.link });
      const r = JSON.parse(Host.android.download(u.download, u.filename || file.name || 'video', file.link, title || '', skips ? JSON.stringify(skips) : '') || '{}');
      if (r.error) throw new Error(r.error);
      toast(r.message || 'Downloading to your ' + device() + '. It\'s in Downloads.', false, 'trophy');
      this.poke();
      return;
    }
    const choice = await downloadDialog(file, title);
    if (!choice) return;
    if (choice.play) Music.holdForVideo();
    const label = await Eps.labelFor(ctx);
    const r = await Host.pc('download', { link: file.link, name: file.name || '', title: title || '', label, size: file.bytes || 0, play: choice.play ? '1' : '0',
      from: choice.from, to: choice.to, skips: skips ? JSON.stringify(skips) : '' });
    if (r.message) toast(r.message, false, 'trophy');
    this.poke();
  },

  /** Play, pause, resume, show or delete one of them. */
  async act(what, it) {
    if (Host.kind === 'pc') {
      if (what === 'play') { Music.holdForVideo(); Next.remember({ name: it.name, link: it.link }, it.title, null); }
      const r = await Host.pc({ play: 'playlocal', pause: 'pause', resume: 'resume', reveal: 'reveal', delete: 'delete' }[what], { path: it.path });
      if (r.message) toast(r.message);
    } else {
      const A = Host.android;
      if (what === 'play') {
        Music.holdForVideo();
        Next.remember({ name: it.name, link: it.link }, it.title, null);
        const pc = Plays.find(it.link, it.name);
        OnlineSubs.find(pc, it.name).catch(() => []).then(subs => A.playDownload(it.id, JSON.stringify({ resume: resumeFor(pc) || 0, subs })));
      }
      else if (what === 'pause') A.pauseDownload(it.id);
      else if (what === 'delete') A.deleteDownload(it.id);
      else if (what === 'resume') {
        if (!it.link) throw new Error('Real-Debrid no longer has a link for this file.');
        const u = await RD.call('POST', '/unrestrict/link', { link: it.link });
        A.resumeDownload(it.id, u.download);
      }
    }
    this.poke();
  }
};
Host.on('downloads', () => Downloads.poke());

/** Seconds from what was typed, read the way the PC app reads it: 1:12:00, 12:30 (minutes:seconds when the video is
    under an hour, else hours:minutes), 45 (minutes), or 1h12m. NaN when it can't be read. */
function parseClock(text, length) {
  const s = String(text || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!s) return NaN;
  const u = /^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m(?:in)?)?(?:(\d+(?:\.\d+)?)s)?$/.exec(s);
  if (u && (u[1] || u[2] || u[3])) return (+u[1] || 0) * 3600 + (+u[2] || 0) * 60 + (+u[3] || 0);
  const p = s.split(':');
  if (p.length > 3 || p.some(x => !/^\d+(?:\.\d+)?$/.test(x))) return NaN;
  const v = p.map(Number);
  if (v.length === 3) return v[0] * 3600 + v[1] * 60 + v[2];
  if (v.length === 2) return length > 0 && length < 3600 ? v[0] * 60 + v[1] : v[0] * 3600 + v[1] * 60;
  return v[0] * 60;
}

/** Always hours:minutes:seconds (1:05:09, 0:45:30), so it can't be read the wrong way round. */
function hms(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  return Math.floor(sec / 3600) + ':' + String(Math.floor(sec % 3600 / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
}

/** A track with two knobs for a stretch of the video, From and To. onChange(from, to) in seconds as they move. */
function spanSlider(onChange) {
  const fill = h('div.fill');
  const ka = h('button.knob.f', { 'aria-label': 'From', type: 'button' });
  const kb = h('button.knob.f', { 'aria-label': 'To', type: 'button' });
  const track = h('div.track', null, fill, ka, kb);
  const ends = h('div.ends', null, h('span', null, '0:00:00'), h('span'));
  const el = h('div.span.off', null, track, ends);
  let length = 0, a = 0, b = 0, drag = null;
  function draw() {
    const pa = length ? a / length * 100 : 0, pb = length ? b / length * 100 : 100;
    ka.style.left = pa + '%';
    kb.style.left = pb + '%';
    fill.style.left = pa + '%';
    fill.style.width = Math.max(0, pb - pa) + '%';
  }
  function put(which, sec, tell) {
    sec = Math.round(Math.max(0, Math.min(length, sec)));
    if (which === 'a') a = Math.min(sec, Math.max(0, b - 5)); else b = Math.max(sec, Math.min(length, a + 5));
    draw();
    if (tell) onChange(a, b);
  }
  const at = ev => { const r = track.getBoundingClientRect(); return (ev.clientX - r.left) / r.width * length; };
  track.addEventListener('pointerdown', ev => {
    if (!length) return;
    const sec = at(ev);
    drag = ev.target === ka ? 'a' : ev.target === kb ? 'b' : Math.abs(sec - a) <= Math.abs(sec - b) ? 'a' : 'b';
    (drag === 'a' ? ka : kb).focus({ preventScroll: true });
    try { track.setPointerCapture(ev.pointerId); } catch (e) { /* the drag still follows the track */ }
    el.classList.add('drag');
    put(drag, sec, true);
    ev.preventDefault();
  });
  track.addEventListener('pointermove', ev => { if (drag) put(drag, at(ev), true); });
  const stop = () => { drag = null; el.classList.remove('drag'); };
  track.addEventListener('pointerup', stop);
  track.addEventListener('pointercancel', stop);
  [[ka, 'a'], [kb, 'b']].forEach(([k, w]) => k.addEventListener('keydown', ev => {
    const step = ev.shiftKey ? 60 : 10;
    const d = ev.key === 'ArrowLeft' || ev.key === 'ArrowDown' ? -step : ev.key === 'ArrowRight' || ev.key === 'ArrowUp' ? step : 0;
    if (!d || !length) return;
    put(w, (w === 'a' ? a : b) + d, true);
    ev.preventDefault();
    ev.stopPropagation();
  }));
  draw();
  return {
    el,
    setLength(n) { length = Math.max(0, n || 0); el.classList.toggle('off', !length); ends.lastChild.textContent = length ? hms(length) : ''; if (!b) b = length; draw(); },
    set(x, y) {
      if (!length) return;
      if (isFinite(x)) a = Math.max(0, Math.min(length, x));
      if (isFinite(y)) b = Math.max(0, Math.min(length, y));
      draw();
    }
  };
}

/** The PC's download question: all of it, or only part (a time range), and whether to play it straight away. */
async function downloadDialog(file, title) {
  let state = null;
  try { state = await Host.pc('state'); } catch (e) { /* the dialog still works without it */ }
  return modal(done => {
    const from = h('input.field.f', { value: '0:00:00', autocomplete: 'off', spellcheck: false, 'aria-label': 'From' });
    const to = h('input.field.f', { placeholder: '…', autocomplete: 'off', spellcheck: false, 'aria-label': 'To' });
    const note = h('div.dimtext', { style: { minHeight: '20px', fontSize: '13px', marginTop: '10px' } });
    let partOn = false, probed = null, timer = 0;
    const span = spanSlider((a, b) => {   // dragging writes the times into the fields
      from.value = hms(a);
      to.value = hms(b);
      clearTimeout(timer);
      if (probed) timer = setTimeout(probe, 450);
    });
    const fields = h('div', { hidden: true, style: { marginTop: '14px' } },
      h('div.inline', null, h('span.faint', { style: { width: '44px' } }, 'From'), from, h('span.faint', { style: { width: '24px', textAlign: 'center' } }, 'to'), to),
      span.el, note);
    const len = () => (probed && probed.duration) || 0;
    const typed = () => span.set(parseClock(from.value, len()), to.value ? parseClock(to.value, len()) : len());   // typing moves the slider
    async function probe() {
      note.textContent = 'Reading the file\'s length and seek index…';
      note.style.color = '';
      try {
        const r = await Host.pc('probe', { link: file.link, name: file.name || '', size: file.bytes || 0, from: from.value, to: to.value });
        if (!probed) { probed = r; span.setLength(r.duration || 0); if (!to.value && r.durationText) { to.value = r.durationText; typed(); return probe(); } typed(); }
        note.textContent = r.problem ? r.problem : 'It runs ' + r.durationText + '. ' + (r.note || '');
        note.style.color = r.problem ? 'var(--bad)' : '';
      } catch (e) { note.textContent = e.message; note.style.color = 'var(--bad)'; }
    }
    [from, to].forEach(f => f.addEventListener('input', () => { typed(); clearTimeout(timer); if (probed) timer = setTimeout(probe, 450); }));
    const partBtn = h('button.chip.f', {
      onclick: () => {
        partOn = !partOn;
        partBtn.classList.toggle('on', partOn);
        fields.hidden = !partOn;
        if (partOn && !probed) probe();
        if (partOn) setTimeout(() => from.focus(), 30);
      }
    }, 'Only part of it');
    const go = play => () => done({ play, from: partOn ? from.value : '', to: partOn ? to.value : '' });
    return h('div.box.panel.dl', null,
      h('h2', null, 'Download to this PC'),
      h('div.dlname', null, title && title !== file.name ? h('div', null, title) : null, h('div.faint', null, (file.name || '') + (file.bytes ? '  ·  ' + fmtBytes(file.bytes) : ''))),
      state ? h('div.faint', { style: { fontSize: '13px', marginTop: '10px' } }, 'Saves to ' + state.dir + (state.free >= 0 ? '  ·  ' + fmtBytes(state.free) + ' free' : '')) : null,
      isVideo(file.name) ? h('div', { style: { marginTop: '16px' } }, partBtn, fields) : null,
      h('div.acts', { style: { marginTop: '22px' } },
        btn('quiet', null, 'Cancel', () => done(null)),
        isVideo(file.name) ? btn('', 'play', 'Download and play', go(true)) : null,
        btn('primary', 'down', 'Download', go(false))));
  });
}

// ------------------------------------------------------------------ Stremio account: library, Continue Watching, watched episodes

/** Which title a played file was, by its link and by its name, so what the player reports can be saved to Stremio. */
const Plays = {
  remember(file, ctx) {
    if (!file || !ctx || !/^tt\d+$/.test(ctx.imdb || '')) return;
    if (Stremio.credited && Stremio.credited === Stremio.vid(ctx)) Stremio.credited = null;   // started again: its next ending counts
    const m = Store.get('wave.plays', {});
    const v = { imdb: ctx.imdb, type: ctx.type, season: ctx.season, episode: ctx.episode, at: Date.now() };
    if (file.link) m['l:' + file.link] = v;
    if (file.name) m['n:' + String(file.name).toLowerCase()] = v;
    const keys = Object.keys(m);
    if (keys.length > 500) keys.sort((a, b) => m[a].at - m[b].at).slice(0, keys.length - 500).forEach(k => delete m[k]);
    Store.set('wave.plays', m);
  },
  find(link, name) {
    const m = Store.get('wave.plays', {});
    return (link && m['l:' + link]) || (name && m['n:' + String(name).toLowerCase()]) || null;
  }
};

/* Stremio keeps an account's library as items, one per film or series, each with where you got to (state).
   Series also carry which episodes are watched, packed as "anchorVideoId:length:base64(zlib(bits))", the bits in
   the order of the series' videos sorted by season, episode and air date (the same as Stremio's own apps). */
const WatchedBits = {
  order(meta) {
    const n = v => (v == null || v === '' || isNaN(+v) ? -Infinity : +v);
    const t = v => { const x = v ? Date.parse(v) : NaN; return isNaN(x) ? -Infinity : x; };
    return (meta.videos || []).slice().sort((a, b) =>
      (n(a.season) - n(b.season)) || (n(a.episode != null ? a.episode : a.number) - n(b.episode != null ? b.episode : b.number)) || (t(a.released) - t(b.released)))
      .map(v => v.id).map(String);
  },
  async bytes(stream) { return new Uint8Array(await new Response(stream).arrayBuffer()); },
  async inflate(b64) {
    const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    return this.bytes(new Blob([bin]).stream().pipeThrough(new DecompressionStream('deflate')));
  },
  async deflate(u8) {
    const out = await this.bytes(new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate')));
    let s = '';
    for (let i = 0; i < out.length; i += 0x8000) s += String.fromCharCode.apply(null, out.subarray(i, i + 0x8000));
    return btoa(s);
  },
  /** The watched flags for ids (an array of booleans), or null when the stored value can't be read (then it is left alone). */
  async read(str, ids) {
    const out = ids.map(() => false);
    if (!str) return out;
    const parts = String(str).split(':');
    if (parts.length < 3) return null;
    const b64 = parts.pop(), len = parseInt(parts.pop(), 10), anchor = parts.join(':');
    if (!(len > 0)) return null;
    const at = ids.indexOf(anchor);
    if (at < 0) return null;
    let bits;
    try { bits = await this.inflate(b64); } catch (e) { return null; }
    const offset = (len - 1) - at;
    for (let i = 0; i < ids.length; i++) {
      const j = i + offset;
      if (j >= 0 && j < bits.length * 8) out[i] = !!((bits[j >> 3] >> (j & 7)) & 1);
    }
    return out;
  },
  async write(flags, ids) {
    const u8 = new Uint8Array(Math.ceil(ids.length / 8) || 1);
    let last = 0;
    flags.forEach((f, i) => { if (f) { u8[i >> 3] |= 1 << (i & 7); last = i; } });
    return ids[last] + ':' + (last + 1) + ':' + await this.deflate(u8);
  }
};

const Stremio = {
  api: CFG.stremioApi,
  linkApi: CFG.stremioLink,
  auth: null,            // { key, email }
  lib: null,             // the account's library items
  syncedAt: 0,
  busy: null,
  listeners: [],

  load() { this.auth = Store.get('stremio.auth', null); this.lib = Store.get('stremio.lib', null); },
  on() { return !!(this.auth && this.auth.key); },
  changed() { this.listeners = this.listeners.filter(f => f() !== false); },
  /** f runs whenever the library changes; it returns false once it's no longer needed. */
  watch(f) { this.listeners.push(f); },

  async call(method, body) {
    const r = await Host.http(this.api + method, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let j = null;
    try { j = await r.json(); } catch (e) { throw new Error('Stremio didn\'t answer (' + r.status + ').'); }
    if (j && j.error) {
      const e = new Error(j.error.message || 'Stremio refused that.');
      e.code = j.error.code;
      if (method !== 'login' && /session|auth.?key|not logged/i.test(j.error.message || '')) { this.forget(); e.message = 'Your Stremio sign-in has expired. Sign in again in Settings.'; }
      throw e;
    }
    return j ? j.result : null;
  },
  key() { return this.auth && this.auth.key; },

  async signIn(email, password) {
    const r = await this.call('login', { type: 'Login', email, password, facebook: false });
    if (!r || !r.authKey) throw new Error('Stremio didn\'t sign you in.');
    this.keep(r.authKey, (r.user && r.user.email) || email);
  },
  async linkStart() {
    const j = await Host.json(this.linkApi + 'create?type=Create');
    if (!j || !j.result || !j.result.code) throw new Error((j && j.error && j.error.message) || 'Stremio didn\'t give a code.');
    return j.result;
  },
  /** The account's key once the code has been confirmed, else null (not yet). */
  async linkRead(code) {
    const j = await Host.json(this.linkApi + 'read?type=Read&code=' + enc(code));
    return j && j.result && j.result.authKey ? j.result.authKey : null;
  },
  async useKey(key) {
    let email = '';
    try { const u = await this.call('getUser', { type: 'GetUser', authKey: key }); email = (u && (u.email || (u.user && u.user.email))) || ''; } catch (e) { /* the name is only for show */ }
    this.keep(key, email);
  },
  keep(key, email) {
    this.auth = { key, email: email || '' };
    Store.set('stremio.auth', this.auth);
    this.sync().catch(fail);
  },
  forget() {
    this.auth = null;
    this.lib = null;
    Store.del('stremio.auth');
    Store.del('stremio.lib');
    this.changed();
  },
  signOut() {
    const key = this.key();
    this.forget();
    if (key) this.call('logout', { type: 'Logout', authKey: key }).catch(() => null);
  },

  /** The whole library, fresh from Stremio. */
  sync() {
    if (!this.on()) return Promise.resolve(null);
    if (this.busy) return this.busy;
    this.busy = (async () => {
      try {
        const items = await this.call('datastoreGet', { authKey: this.key(), collection: 'libraryItem', ids: [], all: true });
        this.lib = (Array.isArray(items) ? items : []).filter(i => i && i._id && i.type !== 'other');
        this.syncedAt = Date.now();
        this.save();
        this.changed();
        return this.lib;
      } finally { this.busy = null; }
    })();
    return this.busy;
  },
  save() {
    // kept for a quick start; posters and the bits that drive the shelves are all that's needed
    Store.set('stremio.lib', (this.lib || []).map(i => ({ _id: i._id, name: i.name, type: i.type, poster: i.poster, removed: i.removed, temp: i.temp, _mtime: i._mtime, state: i.state })));
  },
  item(id) { return (this.lib || []).find(i => i._id === id) || null; },
  when(s) { const t = s ? Date.parse(s) : NaN; return isNaN(t) ? 0 : t; },
  continuing(type) {
    return (this.lib || []).filter(i => i.type === type && (!i.removed || i.temp) && i.state && i.state.timeOffset > 0)
      .sort((a, b) => this.when(b.state.lastWatched) - this.when(a.state.lastWatched));
  },
  saved(type) {
    return (this.lib || []).filter(i => i.type === type && !i.removed && !i.temp).sort((a, b) => this.when(b._mtime) - this.when(a._mtime));
  },
  vid(ctx) { return ctx.type === 'series' ? ctx.imdb + ':' + ctx.season + ':' + ctx.episode : ctx.imdb; },
  /** Where Stremio says you stopped in this film or episode, in seconds (0 when nowhere worth resuming). */
  resumeFor(ctx) {
    if (!this.on() || !ctx || !ctx.imdb) return 0;
    const it = this.item(ctx.imdb);
    if (!it || !it.state || it.state.video_id !== this.vid(ctx)) return 0;
    const s = (it.state.timeOffset || 0) / 1000, d = (it.state.duration || 0) / 1000;
    return s > 30 && (!d || s < d * 0.92) ? Math.round(s) : 0;
  },
  /** Which of a series' episodes are watched, as a Set of video ids. */
  async watchedIn(meta) {
    const it = this.item(meta.id);
    if (!it || !it.state || !it.state.watched) return new Set();
    const ids = WatchedBits.order(meta);
    const flags = await WatchedBits.read(it.state.watched, ids);
    return new Set(flags ? ids.filter((id, i) => flags[i]) : []);
  },

  blank(type, id, meta) {
    const now = new Date().toISOString();
    return {
      _id: id, name: (meta && meta.name) || '', type, poster: (meta && meta.poster) || null, posterShape: 'poster',
      removed: true, temp: true, _ctime: now, _mtime: now,
      state: { lastWatched: null, timeWatched: 0, timeOffset: 0, overallTimeWatched: 0, timesWatched: 0, flaggedWatched: 0, duration: 0, video_id: null, watched: null, noNotif: false },
      behaviorHints: { defaultVideoId: type === 'movie' ? id : null, featuredVideoId: null, hasScheduledVideos: false }
    };
  },
  /** The item as Stremio has it right now (another device may have changed it), else ours, else a new one. */
  async fresh(type, id, meta) {
    let it = null;
    try { const got = await this.call('datastoreGet', { authKey: this.key(), collection: 'libraryItem', ids: [id], all: false }); it = Array.isArray(got) && got[0] ? got[0] : null; }
    catch (e) { if (!this.on()) throw e; it = this.item(id); }
    if (!it) it = this.blank(type, id, meta);
    it.state = Object.assign(this.blank(type, id).state, it.state || {});
    return it;
  },
  async put(it) {
    it._mtime = new Date().toISOString();
    await this.call('datastorePut', { authKey: this.key(), collection: 'libraryItem', changes: [it] });
    this.lib = (this.lib || []).filter(i => i._id !== it._id).concat([it]);
    this.save();
    this.changed();
  },

  async setSaved(type, meta, on) {
    const it = await this.fresh(type, meta.id, meta);
    it.removed = !on;
    it.temp = false;
    if (!it.name) it.name = meta.name || '';
    if (!it.poster) it.poster = meta.poster || null;
    await this.put(it);
  },

  /** What the player reported when it closed: {link, file, sec, len, watched}. Saves the place to Stremio the way Stremio's
      own player does: past 70% counts as watched, and in the credits it moves on to the next episode. */
  played(m) {
    // one at a time, in the order they were told: a place and an ending arriving together must not cross on the way
    const run = () => this.playedNow(m);
    const p = (this.telling || Promise.resolve()).then(run, run);
    this.telling = p.catch(() => null);
    return p;
  },
  async playedNow(m) {
    if (!this.on() || !m || !(m.len > 0)) return;
    const ctx = Plays.find(m.link, m.file);
    if (!ctx || !/^tt\d+$/.test(ctx.imdb || '')) return;
    const type = ctx.type === 'series' ? 'series' : 'movie';
    if (type === 'series' && (ctx.season == null || ctx.episode == null)) return;
    const vid = this.vid(Object.assign({}, ctx, { type }));
    const ms = Math.round(m.sec * 1000), dur = Math.round(m.len * 1000);
    // A player can say where it is more than once (the phone went to the background at the end, then the video was
    // closed). The ending of one viewing counts once: a second word from the credits of the same video is dropped.
    // (Within ten minutes: watched to its end again later is another viewing. A save that failed isn't remembered,
    // so the second word then does the saving.)
    const ending = !!m.watched || ms > dur * 0.9;
    if (ending && this.credited === vid && Date.now() - (this.creditedAt || 0) < 600e3) return;
    this.credited = ending ? vid : null;
    this.creditedAt = Date.now();
    try { await this.record(m, ctx, type, vid, ms, dur); }
    catch (e) { if (ending && this.credited === vid) this.credited = null; throw e; }
  },
  async record(m, ctx, type, vid, ms, dur) {
    let meta = null;
    try { meta = await Addons.meta(type, ctx.imdb); } catch (e) { /* saved without the episode list */ }
    const it = await this.fresh(type, ctx.imdb, meta);
    const s = it.state;
    if (s.video_id === vid && ms < 30000 && !m.watched && (s.timeOffset || 0) > 30000) return;   // opened and closed again
    if (s.video_id !== vid) { s.overallTimeWatched += s.timeWatched; s.timeWatched = 0; s.flaggedWatched = 0; s.video_id = vid; s.timeOffset = 0; }
    const gain = Math.max(0, ms - (s.timeOffset || 0));
    s.timeWatched += gain;
    s.overallTimeWatched += gain;
    s.timeOffset = ms;
    s.duration = dur;
    s.lastWatched = new Date().toISOString();
    const credits = !!m.watched || ms > dur * 0.9;
    if (!s.flaggedWatched && (s.timeWatched > dur * 0.7 || credits)) {
      s.flaggedWatched = 1;
      s.timesWatched = (s.timesWatched || 0) + 1;
      if (type === 'series' && meta) {
        const ids = WatchedBits.order(meta);
        const flags = await WatchedBits.read(s.watched, ids);
        const i = ids.indexOf(vid);
        if (flags && i >= 0) { flags[i] = true; s.watched = await WatchedBits.write(flags, ids); }
      }
    }
    if (credits) {
      s.timeOffset = 0;
      const next = type === 'series' && meta ? this.after(meta, vid) : null;
      if (next) { s.overallTimeWatched += s.timeWatched; s.timeWatched = 0; s.flaggedWatched = 0; s.video_id = next; s.timeOffset = 1; }
    }
    if (!it.name && meta) it.name = meta.name || '';
    if (!it.poster && meta) it.poster = meta.poster || null;
    await this.put(it);
  },
  /** The episode after vid that has aired (specials last), or null. */
  after(meta, vid) {
    const vids = (meta.videos || []).filter(v => v.season != null).slice()
      .sort((a, b) => ((a.season === 0) - (b.season === 0)) || a.season - b.season || (a.episode || a.number) - (b.episode || b.number));
    const i = vids.findIndex(v => String(v.id) === vid);
    const n = i >= 0 ? vids[i + 1] : null;
    return n && !(n.released && Date.parse(n.released) > Date.now()) && n.season !== 0 ? String(n.id) : null;
  },

  /** Adds the account's add-ons that provide streams to RD Wave's sources. Returns how many were new. */
  async importAddons() {
    const r = await this.call('addonCollectionGet', { type: 'AddonCollectionGet', authKey: this.key(), update: true });
    let added = 0;
    for (const d of (r && r.addons) || []) {
      const url = d && d.transportUrl, m = (d && d.manifest) || {};
      if (!url || !/^https?:\/\//i.test(url) || /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/i.test(url)) continue;   // Stremio's own local add-ons need Stremio
      if (!m.id || !addonServes(m, 'stream') || Addons.list.some(a => a.url === url)) continue;
      Addons.list.push({ url, base: url.replace(/\/manifest\.json$/i, ''),
        manifest: { id: m.id, name: m.name, version: m.version, description: m.description, logo: m.logo, resources: m.resources, types: m.types, idPrefixes: m.idPrefixes } });
      added++;
    }
    if (added) Addons.save();
    return added;
  }
};
Host.on('played', m => Stremio.played(m).catch(e => console.warn('Stremio:', e.message)));

/* The same things kept on this device, for people without a Stremio account: where you stopped (Continue
   watching, and the player picks up there whichever copy you choose), which films and episodes are watched,
   and a list of your own. One entry per film or series:
   { type, name, poster, at (last watched), saved (when it went on the list, or 0), vid (the film, or the episode
     you are on), sec, len, seen: { video id: when } }. */
const Mine = {
  KEY: 'wave.mine',
  MAX: 400,
  listeners: [],
  known: new Map(),   // titles opened since the app started: their name and poster
  /** A title's page is open: its name and poster are at hand for whatever gets played from it. */
  note(meta) {
    if (!meta || !meta.id || !meta.name) return;
    this.known.set(meta.id, { name: meta.name, poster: meta.poster || null });
    const e = this.get(meta.id);
    if (e && (!e.name || (!e.poster && meta.poster))) { e.name = e.name || meta.name; e.poster = e.poster || meta.poster || null; this.put(meta.id, e); }
  },
  all() { return Store.get(this.KEY, {}); },
  get(id) { return this.all()[id] || null; },
  watch(f) { this.listeners.push(f); },
  changed() { this.listeners = this.listeners.filter(f => f() !== false); },
  put(id, e) {
    const m = this.all();
    if (e) m[id] = e; else delete m[id];
    const ids = Object.keys(m);
    // the oldest go first, never anything on your list
    if (ids.length > this.MAX) ids.filter(k => !m[k].saved).sort((a, b) => (m[a].at || 0) - (m[b].at || 0)).slice(0, ids.length - this.MAX).forEach(k => delete m[k]);
    Store.set(this.KEY, m);
    this.changed();
  },
  blank(type, meta) { return { type, name: (meta && meta.name) || '', poster: (meta && meta.poster) || null, at: 0, saved: 0, vid: null, sec: 0, len: 0, seen: {} }; },
  /** An entry worth keeping has something in it. */
  tidy(id, e) { this.put(id, e.saved || e.sec > 0 || e.vid || Object.keys(e.seen || {}).length ? e : null); },

  /** What the player reported when it closed, as Stremio.played gets it. */
  async played(m) {
    if (!m || !(m.len > 0)) return;
    const ctx = Plays.find(m.link, m.file);
    if (!ctx || !/^tt\d+$/.test(ctx.imdb || '')) return;
    const type = ctx.type === 'series' ? 'series' : 'movie';
    if (type === 'series' && (ctx.season == null || ctx.episode == null)) return;
    let meta = null;
    try { meta = await Addons.meta(type, ctx.imdb); } catch (e) { /* kept without its name; opening the title fills it in */ }
    if (!meta) meta = this.known.get(ctx.imdb) || null;   // the catalogue didn't answer: what the title's page showed
    const e = this.get(ctx.imdb) || this.blank(type, meta);
    const vid = Stremio.vid(Object.assign({}, ctx, { type }));
    if (e.vid === vid && m.sec < 30 && !m.watched && e.sec > 30) return;   // opened and closed again: the place stays
    delete e.fresh; delete e.quiet;   // you are watching it again
    e.type = type;
    if (meta) { e.name = meta.name || e.name; e.poster = meta.poster || e.poster; }
    e.at = Date.now();
    e.vid = vid;
    e.sec = Math.round(m.sec);
    e.len = Math.round(m.len);
    if (m.watched || m.sec > m.len * 0.9) {
      e.seen = e.seen || {};
      e.seen[vid] = Date.now();
      e.sec = 0;
      // a series moves on to the next episode that has aired; a finished film leaves Continue watching
      const next = type === 'series' && meta ? Stremio.after(meta, vid) : null;
      e.vid = next;
      e.len = 0;
    } else if (m.sec < 30) {   // barely started: nothing to come back to (an episode stays the one you are on)
      e.sec = 0;
      if (type === 'movie') { e.vid = null; e.len = 0; }
    }
    this.tidy(ctx.imdb, e);
  },

  /** Entries in the shape of Stremio's library items, so the same shelves draw them. */
  item(id, e) {
    return { _id: id, name: e.name, poster: e.poster, type: e.type, fresh: !!e.fresh && e.fresh === e.vid,
      state: { timeOffset: e.sec > 0 ? e.sec * 1000 : (e.vid && e.type === 'series' ? 1 : 0), duration: (e.len || 0) * 1000, video_id: e.vid } };
  },
  continuing(type) {
    const m = this.all();
    return Object.keys(m).filter(id => m[id].type === type && m[id].vid && (m[id].sec > 0 || type === 'series'))
      .sort((a, b) => (m[b].at || 0) - (m[a].at || 0)).map(id => this.item(id, m[id]));
  },
  saved(type) {
    const m = this.all();
    return Object.keys(m).filter(id => m[id].type === type && m[id].saved).sort((a, b) => m[b].saved - m[a].saved).map(id => this.item(id, m[id]));
  },
  /** The same answer Stremio's state gives the episode list: {video_id, timeOffset (ms), duration (ms)}. */
  state(id) { const e = this.get(id); return e && e.vid ? this.item(id, e).state : null; },
  resumeFor(ctx) {
    if (!ctx || !ctx.imdb) return 0;
    const e = this.get(ctx.imdb);
    if (!e || e.vid !== Stremio.vid(ctx)) return 0;
    return e.sec > 30 && (!e.len || e.sec < e.len * 0.92) ? Math.round(e.sec) : 0;
  },
  seen(id) { const e = this.get(id); return new Set(Object.keys((e && e.seen) || {})); },

  setSaved(type, meta, on) {
    const e = this.get(meta.id) || this.blank(type, meta);
    e.saved = on ? Date.now() : 0;
    if (!e.name) e.name = meta.name || '';
    if (!e.poster) e.poster = meta.poster || null;
    this.tidy(meta.id, e);
  },
  /** Ticks or unticks a film or an episode by hand. */
  setSeen(type, meta, vid, on) {
    const e = this.get(meta.id) || this.blank(type, meta);
    e.seen = e.seen || {};
    if (on) e.seen[vid] = Date.now(); else delete e.seen[vid];
    if (on && !e.at) e.at = Date.now();   // ticked by hand: episodes out before today aren't "new" to you
    if (on && e.vid === vid) { e.sec = 0; e.len = 0; e.vid = type === 'series' ? Stremio.after(meta, vid) : null; }
    if (!e.name) e.name = meta.name || '';
    if (!e.poster) e.poster = meta.poster || null;
    this.tidy(meta.id, e);
  },
  /** Caught up to an episode by hand: the one after it becomes the one you are on, unless you are part-way through another. */
  upNext(meta, vid) {
    const e = this.get(meta.id);
    if (!e || e.sec > 0) return;
    e.vid = Stremio.after(meta, vid);
    e.at = Date.now();
    this.tidy(meta.id, e);
  },
  /** Adds a backup (the text Copy a backup made) to what is here. Returns how many titles it brought. */
  merge(text) {
    let b = null;
    try { b = JSON.parse(String(text || '').trim()); } catch (e) { throw new Error('That isn\'t a backup: paste all of the text, from the first { to the last }.'); }
    if (!b || b.app !== 'rd-wave' || b.kind !== 'library' || !b.mine || typeof b.mine !== 'object') throw new Error('That text isn\'t an RD Wave library backup.');
    const m = this.all();
    let n = 0;
    const num = x => (typeof x === 'number' && isFinite(x) && x > 0 ? x : 0);
    for (const id of Object.keys(b.mine)) {
      const x = b.mine[id];
      if (!/^tt\d+$/.test(id) || !x || (x.type !== 'movie' && x.type !== 'series')) continue;
      const e = m[id] || this.blank(x.type, null);
      const newer = num(x.at) > num(e.at);
      e.type = x.type;
      e.name = e.name || String(x.name || '').slice(0, 300);
      if (!e.poster && typeof x.poster === 'string' && /^https:\/\//.test(x.poster)) e.poster = x.poster.slice(0, 500);
      e.saved = Math.max(num(e.saved), num(x.saved));
      if (newer) { e.at = num(x.at); e.vid = typeof x.vid === 'string' && x.vid.indexOf(id) === 0 ? x.vid : null; e.sec = e.vid ? num(x.sec) : 0; e.len = e.vid ? num(x.len) : 0; }
      e.seen = e.seen || {};
      for (const v of Object.keys(x.seen || {})) if (v.indexOf(id) === 0 && v.length < 40) e.seen[v] = Math.max(num(e.seen[v]), num(x.seen[v]) || 1);
      m[id] = e;
      n++;
    }
    if (!n) throw new Error('That backup is empty.');
    Store.set(this.KEY, m);
    this.changed();
    return n;
  },
  /** Out of Continue watching: the place is forgotten, ticks and the list stay. */
  forget(id) {
    const e = this.get(id);
    if (!e) return;
    e.vid = null; e.sec = 0; e.len = 0;
    delete e.fresh;
    if (e.type === 'series') e.quiet = 1;   // taken out by hand: new episodes don't bring it back until you watch it again
    this.tidy(id, e);
  },

  /** Series you are caught up on: when an episode has aired since you last watched, the show comes back into Continue
      watching with that episode next, marked New. Asks the catalogue at most every six hours, for the 25 series you
      watched most recently. Returns the names of the shows that came back. */
  async airing(force) {
    if (Stremio.on() || this.asking) return [];
    if (!force && Date.now() - Store.get('wave.mineAired', 0) < 6 * 3600e3) return [];
    this.asking = true;
    const back = [];
    try {
      const m = this.all();
      const ids = Object.keys(m).filter(id => m[id].type === 'series' && !m[id].vid && !m[id].quiet && Object.keys(m[id].seen || {}).length)
        .sort((a, b) => (m[b].at || 0) - (m[a].at || 0)).slice(0, 25);
      let asked = 0;
      for (const id of ids) {
        let meta = null;
        try { meta = await Addons.meta('series', id); asked++; } catch (e) { continue; }
        const e = this.get(id);
        if (!meta || !e || e.vid || e.quiet) continue;
        const vids = (meta.videos || []).filter(v => v.season != null && v.season !== 0)
          .sort((a, b) => a.season - b.season || (a.episode || a.number) - (b.episode || b.number));
        let far = -1;
        vids.forEach((v, i) => { if (e.seen[String(v.id)]) far = i; });
        const n = far >= 0 ? vids[far + 1] : null;
        // only an episode that came out after you last watched: one you skipped or left behind stays left behind
        const out = n && n.released ? Date.parse(n.released) : NaN;
        // ticked by hand with no date on it: there is nothing to be "newer than", so it counts from this first look
        if (!e.at && !e.since) { e.since = Date.now(); this.put(id, e); continue; }
        if (!n || !(out <= Date.now()) || !(out > (e.at || e.since)) || e.seen[String(n.id)]) continue;
        e.vid = String(n.id); e.sec = 0; e.len = 0; e.at = Date.now(); e.fresh = e.vid;
        if (meta.name) e.name = meta.name;
        if (meta.poster) e.poster = meta.poster;
        this.put(id, e);
        back.push(e.name || 'a series');
      }
      if (asked || !ids.length) Store.set('wave.mineAired', Date.now());   // nothing answered (offline): it asks again next time
    } finally { this.asking = false; }
    return back;
  }
};
/** Coming up: the next episode that hasn't aired yet, with its date, for the series in your library (Stremio's when
    signed in, else this device's). And Just out: an episode that aired within the last week and you haven't watched
    (of a season put out in one go, the first you haven't). The catalogue is asked at most every six hours, for the 30
    series you touched last; what it said is kept as each series' episodes from a week back to two months ahead, so
    both shelves follow the clock and the library without asking again. */
const Upcoming = {
  KEY: 'wave.upcoming',
  WEEK: 7 * 86400e3,
  listeners: [],
  seenSets: {},      // Stremio's ticks for the series with something just out: id -> Set of video ids, or null when they can't be read here
  watch(f) { this.listeners.push(f); },
  changed() { this.listeners = this.listeners.filter(f => f() !== false); },
  ids() {
    if (Stremio.on()) {
      return (Stremio.lib || []).filter(i => i.type === 'series' && (!i.removed || i.temp))
        .sort((a, b) => Stremio.when(b._mtime) - Stremio.when(a._mtime)).slice(0, 30).map(i => i._id);
    }
    const m = Mine.all(), last = e => Math.max(e.at || 0, e.saved || 0);
    return Object.keys(m).filter(id => m[id].type === 'series' && (m[id].saved || m[id].vid || Object.keys(m[id].seen || {}).length))
      .sort((a, b) => last(m[b]) - last(m[a])).slice(0, 30);
  },
  /** "Yesterday", "Today", "Tomorrow", "In 4 days", then the date. */
  words(at, now) {
    const day = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
    const n = Math.round((day(at) - day(now)) / 86400e3);
    if (n === 0) return 'Today';
    if (n === -1) return 'Yesterday';
    if (n < 0) return -n + ' days ago';
    if (n === 1) return 'Tomorrow';
    if (n < 7) return 'In ' + n + ' days';
    return new Date(at).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  },
  /** What the catalogue said last: [{_id, name, poster, eps: [{v, at}]}], episodes in the order they come. */
  shows() {
    const got = Store.get(this.KEY, null);
    if (!got || !Array.isArray(got.shows)) return [];
    const mine = new Set(this.ids());
    return got.shows.filter(s => s && mine.has(s._id) && Array.isArray(s.eps));
  },
  item(s, ep, now) {
    return { _id: s._id, name: s.name, poster: s.poster, type: 'series', at: ep.at, when: this.words(ep.at, now), state: { video_id: ep.v } };
  },
  /** The next episode of each series that hasn't aired, soonest first. */
  list() {
    const now = Date.now();
    return this.shows().map(s => { const ep = s.eps.find(e => e.at > now); return ep ? this.item(s, ep, now) : null; })
      .filter(Boolean).sort((a, b) => a.at - b.at);
  },
  /** Which of a series' episodes are watched: a Set, or null when that can't be known here. */
  seen(id) {
    if (!Stremio.on()) return Mine.seen(id);
    return Object.prototype.hasOwnProperty.call(this.seenSets, id) ? this.seenSets[id] : null;
  },
  /** Aired in the last week and not watched, newest first. */
  out() {
    const now = Date.now(), own = !Stremio.on(), lib = own ? Mine.all() : {};
    return this.shows().map(s => {
      const aired = s.eps.filter(e => e.at <= now && now - e.at < this.WEEK);
      if (!aired.length) return null;
      const seen = this.seen(s._id);
      if (!seen) return null;   // Stremio's ticks aren't read yet, or can't be on this device: not shown as new on a guess
      // the newest day's episodes (a whole season can come out at once): the first of them not watched
      const newest = aired[aired.length - 1].at;
      const ep = aired.filter(e => newest - e.at < 86400e3).find(e => !seen.has(e.v));
      if (!ep) return null;
      if (own && lib[s._id] && lib[s._id].fresh === ep.v) return null;   // already in Continue watching, marked New: once is enough
      return this.item(s, ep, now);
    }).filter(Boolean).sort((a, b) => b.at - a.at);
  },
  /** Stremio's ticks for one series, from its list of episodes (null: they can't be read on this device). */
  async ticks(meta) {
    const it = Stremio.item(meta.id);
    if (!it || !it.state || !it.state.watched) return new Set();
    const ids = WatchedBits.order(meta);
    const flags = await WatchedBits.read(it.state.watched, ids);
    return flags ? new Set(ids.filter((id, i) => flags[i])) : null;
  },
  /** Signed in to Stremio: reads its ticks again for the series with something just out (their episode lists are
      kept for an hour, so this seldom asks the catalogue anything). */
  async recheck() {
    if (!Stremio.on() || this.checking) { this.recheckAgain = this.checking; return; }
    this.checking = true;
    try {
      const now = Date.now();
      for (const s of this.shows()) {
        if (!s.eps.some(e => e.at <= now && now - e.at < this.WEEK)) continue;
        try { const meta = await Addons.meta('series', s._id); if (meta) this.seenSets[s._id] = await this.ticks(meta); } catch (e) { /* what it knew stays */ }
      }
    } finally { this.checking = false; }
    this.changed();
    if (this.recheckAgain) { this.recheckAgain = false; this.recheck().catch(() => null); }
  },
  async refresh(force) {
    if (this.asking) { if (force) this.again = true; else this.stale = true; return; }   // asked for while one runs: looked at again after it
    const ids = this.ids(), key = ids.slice().sort().join(',');
    const got = Store.get(this.KEY, null), since = got ? Date.now() - (got.asked || 0) : Infinity;
    const age = since < 0 ? Infinity : since;   // "asked in the future": the clock was changed, so it counts as old
    const old = got && Array.isArray(got.shows) ? got.shows : null;
    if (!force) {
      if (old && age < 6 * 3600e3 && got.key === key) return;   // known, and the same library
      // a library that changed (a series added, signed in or out of Stremio) is asked about again, though not more than
      // once a minute (once in ten after a round nothing answered: offline, the catalogue down): then it is done
      // when that time is up
      const tried = Date.now() - (this.triedAt || 0);   // (below zero: the clock was set back since, so that try doesn't count)
      const wait = Math.max(old ? 60e3 - age : 0, tried < 0 ? 0 : (this.gap || 60e3) - tried);
      if (wait > 0) {
        if (!this.later) this.later = setTimeout(() => { this.later = 0; this.refresh().catch(() => null); }, Math.min(600e3, Math.max(1000, wait + 500)));
        return;
      }
    }
    this.triedAt = Date.now();
    this.asking = true;
    try {
      const shows = [];
      let answered = 0;
      for (const id of ids) {
        let meta = null;
        try { meta = await Addons.meta('series', id); answered++; }
        catch (e) {   // this one didn't answer: what was known about it stays
          const was = old && old.find(s => s && s._id === id);
          if (was) shows.push(was);
          continue;
        }
        if (!meta) continue;
        const now = Date.now(), n = x => (x == null || isNaN(+x) ? 0 : +x);
        const eps = (meta.videos || []).filter(v => v.season != null && v.season !== 0 && v.released && !isNaN(Date.parse(v.released)))
          .map(v => ({ v: String(v.id || id + ':' + v.season + ':' + (v.episode != null ? v.episode : v.number)), at: Date.parse(v.released), s: n(v.season), e: n(v.episode != null ? v.episode : v.number) }))
          .filter(e => e.at > now - this.WEEK && e.at < now + 60 * 86400e3)   // further off than two months isn't "coming up"
          .sort((a, b) => a.at - b.at || a.s - b.s || a.e - b.e)
          .map(e => ({ v: e.v, at: e.at }));
        if (!eps.length) continue;
        shows.push({ _id: id, name: meta.name || '', poster: meta.poster || null, eps });
        if (Stremio.on() && eps.some(e => e.at <= now)) { try { this.seenSets[id] = await this.ticks(meta); } catch (e) { /* unknown: not shown */ } }
      }
      if (answered || !ids.length) Store.set(this.KEY, { asked: Date.now(), key, shows });   // nothing answered (offline): asked again later
      this.gap = answered || !ids.length ? 60e3 : 600e3;
    } finally { this.asking = false; }
    this.changed();
    if (this.again) { this.again = this.stale = false; this.refresh(true).catch(() => null); }
    else if (this.stale) { this.stale = false; this.refresh().catch(() => null); }
  }
};
// the shelves follow the library: a series taken out, an episode ticked, one that came back as New; a series that is
// new to it is asked about
Mine.watch(() => { Upcoming.changed(); Upcoming.refresh().catch(() => null); });
// and Stremio's: something watched on another device, or flagged watched before its end, leaves Just out when Stremio says so
Stremio.watch(() => {
  const on = Stremio.on();
  if (Upcoming.wasOn === undefined) Upcoming.wasOn = on;
  if (on !== Upcoming.wasOn) { Upcoming.wasOn = on; Upcoming.seenSets = {}; }   // signed in or out: the other library's ticks say nothing here
  Upcoming.changed();
  Upcoming.refresh().catch(() => null);
  clearTimeout(Upcoming.recheckTimer);
  Upcoming.recheckTimer = setTimeout(() => Upcoming.recheck().catch(() => null), 2000);
});
// and the clock: left open overnight, "Tomorrow" becomes "Today" and what has aired moves to Just out
setInterval(() => { Upcoming.changed(); Upcoming.recheck().catch(() => null); }, 300e3);
// soon after opening: what is kept is read against Stremio's ticks (they aren't kept), and the catalogue is asked if that is due
setTimeout(() => { Upcoming.recheck().catch(() => null); Upcoming.refresh().catch(e => console.warn('Coming up:', e.message)); }, 20000);
setInterval(() => Upcoming.refresh().catch(e => console.warn('Coming up:', e.message)), 3600e3);

/** Now and then (and soon after opening): has a show you are caught up on put out an episode? */
function mineAiring() {
  Mine.airing().then(back => {
    if (back.length === 1) toast('A new episode of ' + back[0] + ' is out. It\'s in Continue watching.');
    else if (back.length > 1) toast('New episodes are out for ' + back.length + ' of your series. They\'re in Continue watching.');
  }).catch(e => console.warn('New episodes:', e.message));
}
setTimeout(mineAiring, 12000);
setInterval(mineAiring, 3600e3);
Host.on('played', m => Mine.played(m).catch(e => console.warn('Library:', e.message)));

/** Where to pick up a film or an episode: Stremio's place when signed in, else the one kept here. */
// Signed in to Stremio, Stremio's place is the one (it may have moved on from another device); otherwise this device's own.
function resumeFor(ctx) { return Stremio.on() ? Stremio.resumeFor(ctx) : Mine.resumeFor(ctx); }

// No sound after switching to another window, and sound again on coming back (it always starts with
// sound). The PC app says when that changes (the page's own focus events miss it whenever the video
// or a dialog has the keyboard); in a plain browser tab the tab's focus is enough. On the phone, the
// app going to the background already stops it.
// The moving background holds still too while another window is in front or a video plays: drawing it
// sixty times a second slowed down games running beside RD Wave.
const Still = { away: false, film: false, set(k, v) { this[k] = !!v; try { Waves.setIdle(this.away || this.film); } catch (e) { /* not built yet */ } } };
if (Host.kind === 'pc') Host.on('focus', m => { Sound.setFocused(!!m.on); Still.set('away', !m.on); });
else if (Host.kind === 'web') {
  addEventListener('blur', () => { Sound.setFocused(false); Still.set('away', true); });
  addEventListener('focus', () => { Sound.setFocused(true); Still.set('away', false); });
}
window.onPlayed = m => Host.emit(Object.assign({ type: 'played' }, typeof m === 'string' ? JSON.parse(m) : m));   // the Android app calls this
window.onPlayerClosed = () => Host.emit({ type: 'cinema', on: false });   // the phone's player closed: stop looking for a next episode

/** Stremio's sign-in by code: confirm it on any device signed in to Stremio. */
async function stremioByCode() {
  let r;
  try { r = await Stremio.linkStart(); } catch (e) { fail(e); return false; }
  let stop = false;
  return modal(done => {
    const finish = v => { if (stop) return; stop = true; done(v); };
    const st = h('div.dimtext', { style: { marginTop: '14px', minHeight: '20px' } }, h('span.spinner'), ' Waiting for you to confirm it…');
    (async () => {
      const until = Date.now() + 10 * 60e3;
      while (!stop && Date.now() < until) {
        await new Promise(ok => setTimeout(ok, 3000));
        if (stop) return;
        let key = null;
        try { key = await Stremio.linkRead(r.code); } catch (e) { /* not yet, or a hiccup */ }
        if (key && !stop) {
          st.textContent = 'Signing in…';
          await Stremio.useKey(key);
          toast('Signed in to Stremio.');
          finish(true);
          return;
        }
      }
      if (!stop) st.textContent = 'That code has expired. Close this and get a new one.';
    })();
    return h('div.box.panel.stlink', null,
      h('h2', null, 'Sign in to Stremio'),
      h('p', null, 'On a phone or computer where you\'re signed in to Stremio, open this link (or scan the code) and confirm:'),
      h('div.stcode', null, h('img.qr', { src: art(r.qrcode), alt: '' }),
        h('div', null, h('div.code', null, r.code), h('button.linkish.f', { onclick: () => Host.openUrl(r.link) }, r.link.replace(/^https?:\/\//, '')))),
      st,
      h('div.acts', { style: { marginTop: '18px' } }, btn('quiet', null, 'Cancel', () => finish(false))));
  }).then(v => { stop = true; return v; });
}

/** Stremio's sign-in with email and password, typed here and sent only to Stremio. */
function stremioByPassword() {
  return modal(done => {
    const email = h('input.field.f', { type: 'email', placeholder: 'Email', autocomplete: 'username', spellcheck: false });
    const pass = h('input.field.f', { type: 'password', placeholder: 'Password', autocomplete: 'current-password' });
    const note = h('div.dimtext', { style: { minHeight: '20px', marginTop: '12px', fontSize: '13px' } });
    let busy = false;
    const go = async () => {
      if (busy) return;
      if (!email.value.trim() || !pass.value) { note.textContent = 'Type your email and password.'; return; }
      busy = true;
      note.style.color = '';
      note.textContent = 'Signing in…';
      try { await Stremio.signIn(email.value.trim(), pass.value); toast('Signed in to Stremio.'); done(true); }
      catch (e) { note.textContent = e.message; note.style.color = 'var(--bad)'; }
      finally { busy = false; }
    };
    pass.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    email.addEventListener('keydown', e => { if (e.key === 'Enter') pass.focus(); });
    return h('div.box.panel', null,
      h('h2', null, 'Sign in to Stremio'),
      h('p', null, 'Your password goes only to Stremio. RD Wave keeps the sign-in Stremio gives back, not the password. (Signed up with Facebook or Apple? Use a code instead.)'),
      h('div', { style: { display: 'grid', gap: '10px', marginTop: '14px' } }, email, pass), note,
      h('div.acts', null, btn('quiet', null, 'Cancel', () => done(false)), btn('primary', null, 'Sign in', go)));
  });
}

/** The host's own Gemini key, for pop quizzes in rooms. It stays on this device and goes only to Google. */
// ------------------------------------------------------------------ how subtitles look (both players use VLC's text renderer)

const SubStyle = {
  DEFAULT: { color: '#ffffff', opacity: 100, size: 100, bold: false, outline: 'normal', outlineColor: '#000000', outlineOpacity: 100, shadow: true, box: 0, boxColor: '#000000' },
  OUTLINES: { none: 'None', thin: 'Thin', normal: 'Normal', thick: 'Thick' },
  TEXT_COLORS: [['#ffffff', 'White'], ['#fff3a3', 'Soft yellow'], ['#ffd60a', 'Yellow'], ['#d9d9d9', 'Light grey'], ['#8ee6ff', 'Cyan'], ['#a8f0a0', 'Green'], ['#ffb3d1', 'Pink']],
  EDGE_COLORS: [['#000000', 'Black'], ['#3a3a3a', 'Dark grey'], ['#0b1a3a', 'Navy'], ['#ffffff', 'White']],

  get() {
    const s = Object.assign({}, this.DEFAULT, Settings.subStyle || {});
    const hex = v => /^#[0-9a-f]{6}$/i.test(v || '');
    if (!hex(s.color)) s.color = this.DEFAULT.color;
    if (!hex(s.outlineColor)) s.outlineColor = this.DEFAULT.outlineColor;
    if (!hex(s.boxColor)) s.boxColor = this.DEFAULT.boxColor;
    if (!this.OUTLINES[s.outline]) s.outline = 'normal';
    const clamp = (v, a, b, d) => { v = Number(v); return isFinite(v) ? Math.max(a, Math.min(b, Math.round(v))) : d; };
    s.opacity = clamp(s.opacity, 10, 100, 100);
    s.outlineOpacity = clamp(s.outlineOpacity, 0, 100, 100);
    s.box = clamp(s.box, 0, 100, 0);
    s.size = clamp(s.size, 50, 250, 100);
    s.bold = !!s.bold;
    s.shadow = s.shadow !== false;
    return s;
  },
  set(patch) {
    Settings.subStyle = Object.assign(this.get(), patch);
    saveSettings();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.send(), 250);
  },
  reset() { Settings.subStyle = Object.assign({}, this.DEFAULT); saveSettings(); this.send(); },
  isDefault() { const s = this.get(); return Object.keys(this.DEFAULT).every(k => s[k] === this.DEFAULT[k]); },

  /** To the players: the PC keeps it in player.json, the phone in its settings. Both use it from the next video on. */
  send() {
    const json = JSON.stringify(this.get());
    if (json === this.sent) return;
    this.sent = json;
    if (Host.kind === 'pc') Host.pc('prefs', { subStyle: json }).catch(() => { this.sent = null; });
    else if (Host.android && Host.android.subStyle) Host.android.subStyle(json);
  },

  rgba(hex, pct) {
    const n = parseInt(hex.slice(1), 16);
    return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + (pct / 100) + ')';
  },

  /** The sample line in Settings, drawn the way VLC will draw it. */
  paint(el) {
    const s = this.get();
    const w = { none: 0, thin: 1, normal: 1.6, thick: 2.6 }[s.outline];
    const sh = [];
    if (w > 0) {
      const c = this.rgba(s.outlineColor, s.outlineOpacity);
      for (let a = 0; a < 16; a++) sh.push((Math.cos(a * Math.PI / 8) * w).toFixed(2) + 'px ' + (Math.sin(a * Math.PI / 8) * w).toFixed(2) + 'px 0 ' + c);
    }
    if (s.shadow) sh.push((w + 1.5) + 'px ' + (w + 1.5) + 'px 2px rgba(0,0,0,.5)');
    el.style.color = this.rgba(s.color, s.opacity);
    el.style.fontSize = (19 * s.size / 100).toFixed(1) + 'px';
    el.style.fontWeight = s.bold ? '700' : '400';
    el.style.textShadow = sh.join(', ') || 'none';
    el.style.background = s.box > 0 ? this.rgba(s.boxColor, s.box) : 'transparent';
  }
};

function subStyleSection() {
  const sec = h('div.section');
  const draw = () => {
    const s = SubStyle.get();
    sec.innerHTML = '';
    const line = h('span.ss-line', null, 'The keeper never left the lighthouse.');
    SubStyle.paint(line);
    const repaint = () => { SubStyle.paint(line); reset.disabled = SubStyle.isDefault(); };
    const change = patch => { SubStyle.set(patch); repaint(); };

    const colors = (list, key) => {
      const row = h('div.ss-colors');
      const pick = h('input.ss-pick', { type: 'color', value: s[key], title: 'Any colour', 'aria-label': 'Any colour' });
      const mark = v => row.querySelectorAll('.ss-dot').forEach(d => d.classList.toggle('on', d.dataset.v === v));
      list.forEach(([v, name]) => row.append(h('button.ss-dot.f' + (s[key] === v ? '.on' : ''), {
        title: name, 'aria-label': name, 'data-v': v, style: { background: v },
        onclick: () => { pick.value = v; mark(v); change({ [key]: v }); }
      })));
      pick.addEventListener('input', () => { mark(pick.value); change({ [key]: pick.value }); });
      row.append(pick);
      return row;
    };
    const slider = (key, min, max, unit, label) => {
      const val = h('span.ss-val', null, s[key] + unit);
      const r = h('input.range', { type: 'range', min: String(min), max: String(max), step: '5', value: String(s[key]), 'aria-label': label });
      r.addEventListener('input', () => { val.textContent = r.value + unit; SubStyle.set({ [key]: Number(r.value) }); repaint(); });
      return h('div.inline', null, r, val);
    };
    const chips = (key, options) => {
      const wrap = h('div.seg');
      Object.keys(options).forEach(k => wrap.append(h('button.chip.f' + (s[key] === k ? '.on' : ''), {
        onclick: e => { wrap.querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c === e.currentTarget)); change({ [key]: k }); }
      }, options[k])));
      return wrap;
    };
    const onOff = (key, label) => {
      const b = h('button.chip.f' + (s[key] ? '.on' : ''), {
        onclick: () => { const v = !SubStyle.get()[key]; b.classList.toggle('on', v); b.textContent = v ? 'On' : 'Off'; change({ [key]: v }); }
      }, s[key] ? 'On' : 'Off');
      return h('div.inline', null, b, h('span.dimtext', null, label));
    };
    const row = (name, ...kids) => h('div.ss-row', null, h('div.ss-name', null, name), h('div.ss-ctl', null, ...kids));

    const reset = btn('', 'refresh', 'Back to normal', () => { SubStyle.reset(); draw(); });
    reset.disabled = SubStyle.isDefault();

    sec.append(h('h3', null, 'Subtitles'),
      h('div.dimtext', null, 'How subtitles look in RD Wave\'s player' + (Host.kind === 'android' ? '' : ' on this PC') + ', from the next video you open. Subtitles that come with their own styling (anime, mostly) keep it.'),
      h('div.ss-preview', null, h('div.ss-scene'), line),
      row('Text colour', colors(SubStyle.TEXT_COLORS, 'color')),
      row('Text opacity', slider('opacity', 10, 100, '%', 'Text opacity')),
      row('Size', slider('size', 50, 250, '%', 'Size')),
      row('Bold', onOff('bold', '')),
      row('Outline', chips('outline', SubStyle.OUTLINES)),
      row('Outline colour', colors(SubStyle.EDGE_COLORS, 'outlineColor')),
      row('Outline opacity', slider('outlineOpacity', 0, 100, '%', 'Outline opacity')),
      row('Shadow', onOff('shadow', '')),
      row('Background box', slider('box', 0, 100, '%', 'Background box opacity')),
      row('Box colour', colors(SubStyle.EDGE_COLORS, 'boxColor')),
      h('div', { style: { marginTop: '14px' } }, reset));
  };
  draw();
  return sec;
}

// ------------------------------------------------------------------ updates (the newest release on GitHub, installed from inside the app)

const Updates = {
  repo() { return CFG.updateRepo || 'X2NON/rd-wave'; },
  api() { return CFG.updateApi || 'https://api.github.com/repos/' + this.repo() + '/releases/latest'; },
  page() { return 'https://github.com/' + this.repo() + '/releases/latest'; },
  can() { return Host.kind === 'pc' || (Host.kind === 'android' && Host.android && !!Host.android.update); },
  info: null,

  /** "3.14" vs "3.9": compared number by number. */
  newer(a, b) {
    const pa = String(a || '').match(/\d+/g) || [], pb = String(b || '').match(/\d+/g) || [];
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const x = +(pa[i] || 0), y = +(pb[i] || 0);
      if (x !== y) return x > y;
    }
    return false;
  },

  /**
   * What's newest for this device. The release's notes carry a hidden note saying which version each app is at
   * and each file's SHA-256: <!-- wave-update {"pc":{...},"android":{...}} -->. Checked at most every six hours.
   */
  async check(force) {
    if (!this.canCheck()) return null;
    const cached = Store.get('wave.update', null);
    if (!force && cached && Date.now() - (cached.at || 0) < 6 * 3600e3) return (this.info = cached.info || null);
    const r = this.parse(await Host.json(this.api(), { headers: { Accept: 'application/vnd.github+json' } }));
    const mine = r.man && r.man[this.mine()];
    let info = null;
    if (mine && mine.version) {
      const asset = r.assets.find(a => a.name === mine.asset);
      info = {
        version: String(mine.version), size: mine.size || (asset && asset.size) || 0,
        sha256: mine.sha256 || (asset && asset.digest) || '',
        url: asset ? asset.browser_download_url : '',
        notes: r.notes.slice(0, 8000), pics: r.pics, ref: r.ref,
        date: r.date
      };
    }
    Store.set('wave.update', { at: Date.now(), info });
    return (this.info = info);
  },
  /** Which app's line in the release's hidden note is this one's. */
  mine() { return Host.kind === 'pc' ? 'pc' : Host.kind === 'android' ? 'android' : Host.lg ? 'lg' : ''; },
  /** The LG app can't install its own updates (the TV's developer tools do), but it can say one is out. */
  canCheck() { return this.can() || !!Host.lg; },

  /**
   * A release as GitHub gives it: its notes (the hidden note taken out) and its pictures. Pictures are listed in the
   * hidden note ("pictures":[{"file":"docs/images/…","caption":"…"}], "ref": the tag they're at); releases from
   * before that have them only as images in the notes.
   */
  parse(r) {
    const body = String((r && r.body) || '');
    const m = /<!--\s*wave-update\s*(\{[\s\S]*?\})\s*-->/.exec(body);
    let man = null;
    try { man = m ? JSON.parse(m[1]) : null; } catch (e) { man = null; }
    const ok = f => typeof f === 'string' && /^[\w./-]+\.(jpe?g|png|webp)$/i.test(f) && !f.includes('..');
    let pics = [], ref = (man && typeof man.ref === 'string' && /^[\w.-]+$/.test(man.ref)) ? man.ref : 'main';
    if (man && Array.isArray(man.pictures)) pics = man.pictures.filter(p => p && ok(p.file)).map(p => ({ file: p.file, caption: String(p.caption || '') }));
    else {
      const re = /!\[([^\]]*)\]\(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/raw\/([\w.-]+)\/([^)\s]+)\)/g;
      let x;
      while ((x = re.exec(body))) if (ok(x[3])) { pics.push({ file: x[3], caption: x[1] }); ref = x[2]; }
    }
    return {
      tag: String((r && r.tag_name) || ''), name: String((r && (r.name || r.tag_name)) || ''), date: (r && r.published_at) || '',
      notes: body.replace(/<!--[\s\S]*?-->/g, '').trim(), man, pics: pics.slice(0, 6), ref, assets: (r && r.assets) || []
    };
  },
  /** Earlier releases, newest first, ten at a time (the first ten kept for six hours: GitHub allows 60 asks an hour). */
  /** The versions from before GitHub (RD Player 1.0 to 3.14), bundled with the app (changelog.js), in history()'s shape. */
  early() {
    const k = this.mine();
    return (Array.isArray(window.WAVE_EARLY) ? window.WAVE_EARLY : []).map(e => ({
      tag: 'early-' + e.pc, name: e.name, label: e.name, date: e.date, notes: e.notes, pics: [], ref: 'main', version: String((k && e[k]) || '')
    }));
  },
  async history(page) {
    const c = page === 1 ? Store.get('wave.updHist', null) : null;
    if (c && c.v === CFG.version && Date.now() - (c.at || 0) < 6 * 3600e3) return c.list;
    const rs = await Host.json(this.api().replace(/\/latest\/?$/, '') + '?per_page=10&page=' + page, { headers: { Accept: 'application/vnd.github+json' } });
    const list = (Array.isArray(rs) ? rs : []).filter(r => r && !r.draft && !r.prerelease).map(r => {
      const p = this.parse(r), mine = p.man && p.man[this.mine()];
      return { tag: p.tag, name: p.name, date: p.date, notes: p.notes.slice(0, 8000), pics: p.pics, ref: p.ref, version: mine && mine.version ? String(mine.version) : '' };
    });
    if (page === 1) Store.set('wave.updHist', { at: Date.now(), v: CFG.version, list });
    return list;
  },

  /**
   * A picture of what's new, as a blob: address. Fetched the way the app fetches everything else (through the PC or
   * phone app, and the PC's proxy): jsDelivr first (reachable on networks where GitHub's raw file server
   * often isn't), then GitHub itself. Kept for as long as the app is open.
   */
  shots: new Map(),
  picUrls(file, ref) {
    if (CFG.updatePicBase) return [CFG.updatePicBase.replace(/\/$/, '') + '/' + file];
    return ['https://cdn.jsdelivr.net/gh/' + this.repo() + '@' + ref + '/' + file, 'https://github.com/' + this.repo() + '/raw/' + ref + '/' + file];
  },
  picture(file, ref) {
    const k = ref + ':' + file;
    if (!this.shots.has(k)) this.shots.set(k, (async () => {
      let last = null;
      for (const u of this.picUrls(file, ref)) {
        try {
          const r = await Host.http(u, { once: true, wait: 20000 });
          if (r.ok) {
            const b = await r.blob();
            if (b.size > 200) return URL.createObjectURL(/^image\//.test(b.type) ? b : new Blob([b], { type: /\.png$/i.test(file) ? 'image/png' : 'image/jpeg' }));
          }
          last = new Error('The server answered ' + r.status);
        } catch (e) { last = e; }
      }
      throw last || new Error('No picture');
    })().catch(e => { this.shots.delete(k); throw e; }));
    return this.shots.get(k);
  },

  available() { return !!(this.info && this.info.url && this.newer(this.info.version, CFG.version)); },

  /** Downloads it, checks it and installs it; tell(state) hears how it's going. */
  async install(tell) {
    const u = this.info;
    if (!u || !u.url) throw new Error('No update found.');
    const start = Host.kind === 'pc'
      ? () => Host.pc('update/start', { url: u.url, sha256: u.sha256, size: u.size, version: u.version })
      : async () => { const j = JSON.parse(Host.android.update(u.url, u.sha256, String(u.size || 0), u.version)); if (j.ok === false) throw new Error(j.error); return j; };
    const poll = Host.kind === 'pc' ? () => Host.pc('update/state') : async () => JSON.parse(Host.android.updateState());
    let st = await start();
    for (;;) {
      tell(st);
      if (st.state === 'error') throw new Error(st.error || 'The update failed.');
      if (st.state === 'done' || st.state === 'ready') return st;
      if (st.state === 'installing' && Host.kind === 'android') { await sleep(1500); }
      await sleep(600);
      try { st = await poll(); }
      catch (e) { if (Host.kind === 'pc' && st.state === 'starting') return st; throw e; }   // the installer has closed the app
    }
  },

  /** Once per new version: a word on starting, so nobody has to go looking. */
  async quietly() {
    try {
      await this.check(false);
      if (!this.available() || Store.get('wave.updateTold', '') === this.info.version) return;
      Store.set('wave.updateTold', this.info.version);
      toast('RD Wave ' + this.info.version + ' is out. Settings → Updates to see what\'s new' + (this.can() ? ' and install it.' : '.'));
    } catch (e) { console.warn('update check:', e.message); }
  },

  /** The first start after an update: offer once to show what's new (not on a first install). */
  welcome() {
    // not over the opening titles (or a film already playing): a moment after they're gone
    if (document.body.classList.contains('booting') || document.getElementById('intro') || document.body.classList.contains('cinema')) { setTimeout(() => this.welcome(), 1500); return; }
    const ver = String(CFG.version || '').replace(/\s.*$/, '');
    const seen = Store.get('wave.seenVersion', null);
    if (seen === ver || !this.canCheck()) return;
    // users from before this was kept: the update check has left its mark
    const before = seen || (Store.get('wave.update', null) || Store.get('wave.updateTold', null) ? 'older' : null);
    Store.set('wave.seenVersion', ver);
    if (!before || (seen && !this.newer(ver, seen))) return;
    const card = h('div.panel', { id: 'whatsnew', role: 'status' },
      h('div', null, h('div.wn-t', null, 'Updated to RD Wave ' + ver), h('div.faint', null, 'See what\'s new in this version.')),
      h('div.wn-acts', null,
        btn('primary', null, 'What\'s new', () => { close(); App.setCat('settings', { tab: 'updates' }); }),
        btn('quiet', null, 'Not now', () => close())));
    const close = () => { clearTimeout(t); card.remove(); };
    const t = setTimeout(close, 25000);
    document.body.append(card);
  }
};

/** Release notes as text with headings, lists and bold, built as elements (never as HTML from the notes). */
function mdView(text) {
  const root = h('div.md');
  let list = null, para = [];
  const flush = () => { if (para.length) root.append(h('p', null, mdInline(para.join(' ')))); para = []; };
  for (const raw of String(text || '').replace(/<!--[\s\S]*?-->/g, '').replace(/\r/g, '').split('\n')) {
    const l = raw.replace(/\s+$/, '');
    let m;
    if (!l.trim() || /^\s*!\[[^\]]*\]\([^)]*\)\s*$/.test(l) || /^\s*(---+|\*\*\*+)\s*$/.test(l)) { flush(); list = null; continue; }   // pictures show above
    if ((m = /^\s*(#{1,6})\s+(.*?)\s*#*$/.exec(l))) { flush(); list = null; root.append(h(m[1].length <= 2 ? 'h4' : 'h5', null, mdInline(m[2]))); continue; }
    if ((m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(l))) {
      flush();
      const ord = /\d/.test(m[2]);
      if (!list || list.ord !== ord) { list = { el: h(ord ? 'ol' : 'ul'), ord }; root.append(list.el); }
      list.el.append(h('li' + (m[1].length >= 2 ? '.sub' : ''), null, mdInline(m[3])));
      continue;
    }
    if (list && /^\s{2,}\S/.test(l)) { list.el.lastChild.append(' ', ...mdInline(l.trim())); continue; }
    list = null;
    para.push(l.trim());
  }
  flush();
  return root;
}
function mdInline(s) {
  const out = [], re = /\*\*(.+?)\*\*|__(.+?)__|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|\*([^*\s][^*]*?)\*/g;
  let at = 0, m;
  while ((m = re.exec(s))) {
    if (m.index > at) out.push(s.slice(at, m.index));
    if (m[1] || m[2]) out.push(h('b', null, mdInline(m[1] || m[2])));
    else if (m[3]) out.push(h('code', null, m[3]));
    else if (m[4]) { const u = m[5]; out.push(h('a.f', { href: u, onclick: e => { e.preventDefault(); Host.openUrl(u); } }, m[4])); }
    else out.push(h('i', null, m[6]));
    at = re.lastIndex;
  }
  if (at < s.length) out.push(s.slice(at));
  return out;
}

/** A row of a release's pictures; each opens full screen. If they can't load, the notes still show. */
function updPics(pics, ref) {
  if (!pics || !pics.length) return null;
  const row = h('div.upd-pics'), note = h('div.faint.upd-picnote');
  let lost = 0;
  pics.forEach((p, i) => {
    const b = h('button.upd-pic.f', { type: 'button', 'aria-label': (p.caption || 'Picture ' + (i + 1)) + ', full screen', onclick: () => updViewer(pics, i, ref) }, h('span.spinner'));
    row.append(b);
    Updates.picture(p.file, ref).then(url => { b.innerHTML = ''; b.append(h('img', { src: url, alt: '' }), p.caption ? h('span.cap', null, p.caption) : null); },
      () => { b.remove(); lost++; note.textContent = lost === pics.length ? 'Pictures couldn\'t load.' : 'Some pictures couldn\'t load.'; });
  });
  return h('div.upd-gallery', null, row, note);
}

/** Pictures full screen: arrows (or a swipe) go between them, Back closes. */
function updViewer(pics, start, ref) {
  let i = start;
  const img = h('img.pv-img', { alt: '' }), cap = h('div.pv-cap'), count = h('div.pv-n'), miss = h('div.faint.pv-miss');
  const draw = () => {
    const p = pics[i];
    count.textContent = pics.length > 1 ? (i + 1) + ' / ' + pics.length : '';
    cap.textContent = p.caption || '';
    miss.textContent = '';
    img.removeAttribute('src');
    Updates.picture(p.file, ref).then(u => { if (pics[i] === p) img.src = u; }, () => { if (pics[i] === p) miss.textContent = 'This picture couldn\'t load.'; });
  };
  const go = d => { if (pics.length < 2) return; i = (i + d + pics.length) % pics.length; Sound.play('cursor', 0.9); draw(); };
  const key = e => {
    const d = e.keyCode === 37 || e.key === 'ArrowLeft' ? -1 : e.keyCode === 39 || e.key === 'ArrowRight' ? 1 : 0;
    if (!d || $('#modal').hidden) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    go(d);
  };
  let x0 = null;
  addEventListener('keydown', key, true);
  return modal(done => {
    const box = h('div.pv', {
      ontouchstart: e => { x0 = e.touches[0].clientX; },
      ontouchend: e => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null; if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1); }
    },
      h('div.pv-stage', null, img, miss),
      h('div.pv-bar', null,
        pics.length > 1 ? btn('', null, '‹', () => go(-1)) : null,
        h('div.pv-text', null, cap, count),
        pics.length > 1 ? btn('', null, '›', () => go(1)) : null,
        btn('quiet', null, 'Close', () => done(null))));
    draw();
    return box;
  }).finally(() => removeEventListener('keydown', key, true));
}

/** Settings → Updates: this version, a new one with its pictures and Install, and the ones before. */
function updatesTab() {
  const top = h('div.section'), fresh = h('div.section.upd-new'), past = h('div.section');
  const kindName = Host.kind === 'pc' ? 'Windows' : Host.kind === 'android' ? 'Android' : 'LG TV';
  let busy = false, note = '', bad = false;
  const drawTop = () => {
    top.innerHTML = '';
    const c = Store.get('wave.update', null);
    const msg = h('div.dimtext.upd-msg');
    if (note) { msg.textContent = note; if (bad) msg.style.color = 'var(--bad)'; }
    else if (Updates.available()) msg.textContent = 'A new version is out: see below.';
    else if (c) msg.textContent = 'You have the newest version.';
    top.append(h('h3', null, 'This version'),
      h('div.upd-ver', null, 'RD Wave ' + CFG.version, EXP ? h('span.exptag', null, 'experimental') : null),
      h('div.faint', null, kindName + (c && c.at ? ' · last checked ' + new Date(c.at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '')),
      msg);
    const row = h('div.inline.upd-row');
    if (!busy) row.append(btn('', 'refresh', 'Check for updates', async () => {
      note = 'Asking GitHub…'; bad = false; drawTop();
      try { await Updates.check(true); note = ''; }
      catch (e) { note = 'Couldn\'t reach GitHub (' + e.message + ').'; bad = true; }
      drawTop(); drawFresh();
    }));
    row.append(btn('', 'link', 'Releases on GitHub', () => Host.openUrl(Updates.page())));
    top.append(row);
  };
  const drawFresh = () => {
    fresh.innerHTML = '';
    fresh.hidden = !Updates.available();
    if (fresh.hidden) return;
    const u = Updates.info;
    fresh.append(h('h3', null, 'New update'),
      h('div.upd-ver', null, 'RD Wave ' + u.version),
      h('div.faint', null, [fmtDate(u.date), u.size >= 1048576 ? Math.round(u.size / 1048576) + ' MB' : ''].filter(Boolean).join(' · ')));
    const prog = h('div.dimtext.upd-msg');
    if (Updates.can()) {
      const go = btn('primary', 'down', 'Install ' + u.version.replace(/[<>&]/g, ''), async () => {
        if (busy) return;
        const ok = Host.kind === 'pc'
          ? await confirmBox('Update RD Wave now?', 'RD Wave downloads ' + u.version + ' from GitHub, closes for a moment and opens again. Downloads pause and pick up where they left off. A video playing now stops.', 'Update')
          : await confirmBox('Update RD Wave now?', 'RD Wave downloads ' + u.version + ' from GitHub, then Android asks you to install it. The first time, Android asks you to let RD Wave install apps: allow it, then come back.', 'Update');
        if (!ok) return;
        busy = true; go.disabled = true; drawTop();
        prog.style.color = ''; prog.textContent = 'Starting…';
        try {
          await Updates.install(st => {
            const pct = st.total > 0 ? ' ' + Math.floor(st.got * 100 / st.total) + '%' : '';
            prog.textContent = st.state === 'downloading' ? 'Downloading ' + u.version + '…' + pct
              : st.state === 'verifying' ? 'Checking the download…'
              : st.state === 'starting' ? 'Installing. RD Wave closes and opens again in a moment…'
              : st.state === 'installing' ? 'Android is asking you to install it.'
              : st.state === 'ready' ? 'Downloaded and checked (test copy: not installed).' : 'Working…';
          });
        } catch (e) { prog.textContent = e.message; prog.style.color = 'var(--bad)'; }
        busy = false; go.disabled = false; drawTop();
      });
      fresh.append(h('div.inline.upd-row', null, go), prog);
    } else fresh.append(h('div.dimtext.upd-msg', null, 'To update, install RDWave-LG.ipk from the Releases page with webOS Dev Manager on your computer, the same way as the first time. Your sign-ins stay.'));
    fresh.append(h('h4.upd-wn', null, 'What\'s new'), updPics(u.pics, u.ref || 'main'), mdView(u.notes));
  };

  // past updates, ten at a time; each opens to its pictures and notes
  const list = h('div.upd-list'), pstate = h('div.dimtext.upd-msg');
  let page = 0;
  const more = btn('', null, 'Show more', () => load());
  more.hidden = true;
  const mineVer = String(CFG.version || '').replace(/\s.*$/, '');
  const entry = r => {
    const label = r.label || (r.version ? 'RD Wave ' + r.version : r.name);
    const extra = [fmtDate(r.date), r.version === mineVer ? 'your version' : '', r.pics.length ? r.pics.length + (r.pics.length === 1 ? ' picture' : ' pictures') : ''].filter(Boolean).join(' · ');
    const body = h('div.upd-body');
    body.hidden = true;
    const head = h('button.item.f.upd-item', { type: 'button', 'aria-expanded': 'false', onclick: () => {
      body.hidden = !body.hidden;
      head.setAttribute('aria-expanded', body.hidden ? 'false' : 'true');
      head.classList.toggle('open', !body.hidden);
      if (!body.hidden && !body.firstChild) body.append(updPics(r.pics, r.ref) || '', mdView(r.notes));
    } }, h('div.name', null, label), h('div.faint', null, extra));
    return h('div.upd-entry', null, head, body);
  };
  // after the last GitHub release come the versions from before it, back to RD Player 1.0, also ten at a time
  const early = Updates.early();
  let ghDone = false, shown = 0;
  const moreEarly = () => {
    early.slice(shown, shown + 10).forEach(r => list.append(entry(r)));
    shown = Math.min(early.length, shown + 10);
    more.hidden = shown >= early.length;
  };
  async function load() {
    more.hidden = true;
    if (ghDone) { moreEarly(); return; }
    pstate.style.color = '';
    pstate.textContent = 'Loading…';
    try {
      const got = await Updates.history(page + 1);
      page++;
      got.forEach(r => list.append(entry(r)));
      pstate.textContent = page === 1 && !got.length && !early.length ? 'No releases yet.' : '';
      if (got.length < 10) {
        ghDone = true;
        if (got.length) more.hidden = !early.length;
        else moreEarly();
      } else more.hidden = false;
    } catch (e) {
      pstate.textContent = 'Couldn\'t load past updates (' + e.message + ').';
      pstate.style.color = 'var(--bad)';
      more.hidden = false;
    }
  }
  past.append(h('h3', null, 'Past updates'), list, pstate, h('div.inline.upd-row', null, more));
  // an experimental build says what it is trying, above everything from GitHub
  const trying = EXP ? h('div.section.upd-new', null, h('h3', null, 'What this experimental build is trying'),
    h('div.faint', null, [EXP.name, fmtDate(EXP.date)].filter(Boolean).join(' · ')), mdView(EXP.notes)) : null;

  drawTop();
  drawFresh();
  load();
  if (!Updates.info) Updates.check(false).then(() => { if (top.isConnected) { drawTop(); drawFresh(); } }).catch(() => null);
  return [top, trying, fresh, past];
}


function aboutSection() {
  const sec = h('div.section');
  const kind = Host.kind === 'pc' ? 'Windows' : Host.kind === 'android' ? 'Android' : Host.lg ? 'LG TV' : 'browser';
  const draw = (busy, note, bad) => {
    sec.innerHTML = '';
    sec.append(h('h3', null, 'About'), h('div.faint', null, 'RD Wave ' + CFG.version + (EXP ? ' (experimental build)' : '') + ' · ' + kind + ' · catalogue by Cinemeta'),
      h('div.faint', { style: { fontSize: '12px', marginTop: '6px', maxWidth: '640px', lineHeight: '1.5' } },
        'Soundboard: most sounds CC0 from BigSoundBank (Joseph Sardin) and PDSounds. "Approx 800 Laugh 1" by lonemonk and "Sad Trombone" by Joe Lamb, CC BY 3.0; "DunDunDunnn" by copyc4t, CC BY 4.0; via Wikimedia Commons.'));
    if (Host.kind === 'pc' || (Host.kind === 'web' && !Host.lg)) sec.append(h('div.inline', { style: { marginTop: '12px' } }, btn('', null, 'Keyboard shortcuts', () => keysHelp())));
    if (!Updates.canCheck()) return;
    sec.append(h('div.inline', { style: { marginTop: '12px' } }, btn('', 'refresh', Updates.available() ? 'RD Wave ' + String(Updates.info.version).replace(/[<>&]/g, '') + ' is out: see Updates' : 'Updates', () => App.setCat('settings', { tab: 'updates' }))));
  };
  draw();
  if (Updates.canCheck() && !Updates.info) Updates.check(false).then(() => { if (sec.isConnected) draw(); }).catch(() => null);
  return sec;
}

function geminiSection() {
  const sec = h('div.section');
  const where = device();
  const draw = () => {
    sec.innerHTML = '';
    if (typeof QuizAI === 'undefined') return;
    const using = QuizAI.pick();
    const picked = QuizAI.choice() || (using === Claude ? 'claude' : 'gemini');
    const choose = h('div.seg', { style: { marginTop: '12px' } });
    [['gemini', 'Gemini (free key)'], ['claude', 'Claude (your API key)']].forEach(([id, label]) =>
      choose.append(h('button.chip.f' + (picked === id ? '.on' : ''), { onclick: () => { QuizAI.setChoice(id); draw(); } }, label)));
    sec.append(h('h3', null, 'Pop quiz'),
      h('div.dimtext', null, 'When you host a room, an AI can quiz everyone about the film so far, from its dialogue and a few pictures. Only the host needs a key. It stays on this ' + where + ' and goes only to the AI\'s maker.'),
      choose);
    const ai = picked === 'claude' ? Claude : Gemini;
    const maker = ai === Claude ? 'Anthropic' : 'Google';
    sec.append(h('div.dimtext', { style: { marginTop: '10px', fontSize: '13px' } }, ai === Claude
      ? 'Create a key at platform.claude.com (API keys). Anthropic bills it per quiz to your Claude Console account, separate from a claude.ai subscription. Anthropic doesn\'t train on what\'s sent through the API.'
      : 'Create a key free at aistudio.google.com (Get API key). On the free tier Google may use what\'s sent to improve its products.'));
    if (ai === Claude) {
      const models = h('div.seg', { style: { marginTop: '10px' } });
      Claude.MODELS.forEach(m => models.append(h('button.chip.f' + (Claude.model() === m.id ? '.on' : ''), { title: m.note, onclick: () => { Claude.setModel(m.id); draw(); } }, m.name)));
      const cur = Claude.MODELS.find(m => m.id === Claude.model());
      sec.append(models, h('div.faint', { style: { marginTop: '6px', fontSize: '12px' } }, cur.name + ': ' + cur.note + '.'));
    }
    const note = h('div.dimtext', { style: { minHeight: '20px', marginTop: '10px', fontSize: '13px' } });
    if (ai.key()) {
      note.textContent = ai.label + ' key saved (ending ' + ai.key().slice(-4) + ').' + (using && using !== ai ? '' : ' Quizzes use ' + ai.label + '.');
      sec.append(note, h('div.inline', { style: { gap: '10px', marginTop: '12px', flexWrap: 'wrap' } },
        btn('', 'refresh', 'Check key', async () => {
          note.style.color = ''; note.textContent = 'Asking ' + maker + '…';
          try { const m = await ai.check(); note.textContent = 'The key works. Quizzes will use ' + m + '.'; note.style.color = 'var(--good)'; }
          catch (e) { note.textContent = e.message; note.style.color = 'var(--bad)'; }
        }),
        btn('danger', null, 'Remove key', () => { ai.setKey(''); draw(); })));
      return;
    }
    if (using && using !== ai) note.textContent = 'No ' + ai.label + ' key yet, so quizzes use ' + using.label + '.';
    const field = h('input.field.f', { type: 'password', placeholder: 'Paste your ' + ai.label + ' API key', autocomplete: 'off', spellcheck: false, style: { maxWidth: '420px' } });
    const save = async () => {
      const k = field.value.trim();
      if (!k) { note.textContent = 'Paste the key first.'; return; }
      ai.setKey(k);
      QuizAI.setChoice(picked);
      note.style.color = ''; note.textContent = 'Checking it with ' + maker + '…';
      try { const m = await ai.check(); toast(ai.label + ' key saved. Quizzes will use ' + m + '.'); draw(); }
      catch (e) { if (e.key) ai.setKey(''); note.textContent = e.message + (e.key ? '' : ' The key is saved anyway; check it again later.'); note.style.color = 'var(--bad)'; if (!e.key) setTimeout(draw, 4000); }
    };
    field.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
    sec.append(h('div.inline', { style: { gap: '10px', marginTop: '14px', flexWrap: 'wrap' } }, field, btn('primary', null, 'Save key', save)), note);
  };
  draw();
  return sec;
}

/** Settings: what RD Wave keeps on this device about your watching, a way to clear it, and a backup to carry it
    to another device (text you copy on one and paste on the other; no sign-ins or sources are in it). */
function librarySection() {
  const sec = h('div.section');
  const draw = () => {
    const m = Mine.all(), ids = Object.keys(m);
    const going = ids.filter(id => m[id].vid).length, saved = ids.filter(id => m[id].saved).length;
    const ticks = ids.reduce((n, id) => n + Object.keys(m[id].seen || {}).length, 0);
    sec.innerHTML = '';
    sec.append(h('h3', null, 'Your library on this ' + device()),
      h('div.dimtext', null, (Stremio.on()
        ? 'While you are signed in to Stremio, the shelves show your Stremio library. RD Wave also keeps its own copy here, for when you sign out: '
        : 'Continue watching, My list and the ticks on what you have watched are kept on this ' + device() + ', no account needed: ') +
        going + ' in Continue watching, ' + saved + ' on My list, ' + ticks + ' watched.'),
      h('div.inline', { style: { gap: '10px', marginTop: '14px', flexWrap: 'wrap' } },
        btn('', null, 'Copy a backup', async () => {
          const text = JSON.stringify({ app: 'rd-wave', kind: 'library', v: 1, at: Date.now(), mine: Mine.all() });
          try { await Host.copy(text); toast('Copied. Paste it into Restore on your other device, or keep it somewhere safe.'); }
          catch (e) { await modal(done => h('div.box.panel', null, h('h2', null, 'Your backup'), h('p', null, 'Copy all of this text:'),
            h('textarea.field.f', { rows: 6, readOnly: true, style: { width: '100%' }, onfocus: ev => ev.target.select() }, text),
            h('div.acts', null, btn('primary', null, 'Done', () => done(null))))); }
        }),
        btn('', null, 'Restore a backup', async () => {
          const box = h('textarea.field.f', { rows: 6, placeholder: 'Paste the backup text here', style: { width: '100%' }, spellcheck: false });
          const ok = await modal(done => h('div.box.panel', null, h('h2', null, 'Restore a backup'),
            h('p', null, 'Paste the text from Copy a backup. It is added to what is here: nothing is removed, and the newer place wins.'), box,
            h('div.acts', null, btn('quiet', null, 'Cancel', () => done(false)), btn('primary', null, 'Restore', () => done(true)))));
          if (!ok) return;
          try { toast('Restored ' + Mine.merge(box.value) + ' titles.'); draw(); } catch (e) { fail(e); }
        }),
        ids.length ? btn('danger', null, 'Clear', async () => {
          if (!await confirmBox('Clear your library on this ' + device() + '?', 'Continue watching, My list and the watched ticks kept here are removed. ' + (Stremio.on() ? 'Your Stremio library is not touched.' : 'This can\'t be undone.'), 'Clear', true)) return;
          Store.del(Mine.KEY); Mine.changed(); draw(); toast('Cleared.');
        }) : null));
  };
  draw();
  return sec;
}

function stremioSection() {
  const sec = h('div.section');
  const draw = () => {
    sec.innerHTML = '';
    sec.append(h('h3', null, 'Stremio'));
    if (!Stremio.on()) {
      sec.append(h('div.dimtext', null, 'Sign in with your Stremio account to see your library and Continue Watching here, with watched episodes ticked. What you watch in RD Wave is saved back to Stremio, so you can pick it up there too.'),
        h('div.inline', { style: { gap: '10px', marginTop: '14px', flexWrap: 'wrap' } },
          btn('primary', 'link', 'Sign in with a code', async () => { if (await stremioByCode()) draw(); }),
          btn('', null, 'Email and password', async () => { if (await stremioByPassword()) draw(); })));
      return;
    }
    const info = h('div.dimtext');
    const say = () => {
      const n = Stremio.lib ? Stremio.saved('movie').length + Stremio.saved('series').length : null;
      info.textContent = 'Signed in' + (Stremio.auth && Stremio.auth.email ? ' as ' + Stremio.auth.email : '') + '.' + (n != null ? ' ' + n + (n === 1 ? ' title' : ' titles') + ' in your library.' : ' Getting your library…');
    };
    say();
    Stremio.watch(() => { if (!info.isConnected) return false; if (Stremio.on()) say(); else draw(); return true; });
    sec.append(info,
      h('div.inline', { style: { gap: '10px', marginTop: '14px', flexWrap: 'wrap' } },
        btn('', 'refresh', 'Sync now', async () => { try { await Stremio.sync(); toast('Up to date with Stremio.'); draw(); } catch (e) { fail(e); } }),
        btn('', 'plus', 'Use my Stremio add-ons', async () => {
          try { const k = await Stremio.importAddons(); toast(k ? 'Added ' + k + (k === 1 ? ' source' : ' sources') + ' from Stremio.' : 'No new sources: RD Wave already has your Stremio add-ons that give streams.'); }
          catch (e) { fail(e); }
        }),
        btn('danger', null, 'Sign out', async () => {
          if (!await confirmBox('Sign out of Stremio?', 'Your library stays in your Stremio account. RD Wave stops showing it and stops saving what you watch to it.', 'Sign out', true)) return;
          Stremio.signOut();
          draw();
        })));
  };
  draw();
  return sec;
}

/** On a film's or series' page: in your Stremio library or not, and (films) where you got to. */
function stremioLine(type, m) {
  const line = h('div.stline');
  const draw = () => {
    line.innerHTML = '';
    const it = Stremio.item(m.id);
    const inLib = !!(it && !it.removed && !it.temp);
    const b = h('button.chip.f' + (inLib ? '.on' : ''), {
      onclick: async () => {
        b.disabled = true;
        try { await Stremio.setSaved(type, m, !inLib); toast(inLib ? 'Removed from your Stremio library.' : 'Added to your Stremio library.'); }
        catch (e) { fail(e); b.disabled = false; }
      }
    }, inLib ? '✓ In your library' : '+ Add to library');
    line.append(b);
    const st = it && it.state;
    if (type === 'movie' && st) {
      if (st.timeOffset > 1000 && st.video_id === m.id) line.append(h('span.dimtext', null, 'Stopped at ' + clock(st.timeOffset / 1000) + (st.duration ? ' of ' + clock(st.duration / 1000) : '')));
      else if (st.timesWatched > 0 || st.flaggedWatched) line.append(h('span.dimtext', null, '✓ Watched'));
    }
  };
  draw();
  Stremio.watch(() => { if (!line.isConnected) return false; draw(); return true; });
  return line;
}

/** The same line without a Stremio account: My list, where you stopped, and a tick you can set by hand. */
function mineLine(type, m) {
  const line = h('div.stline');
  const draw = () => {
    const had = line.contains(document.activeElement) ? [...line.children].indexOf(document.activeElement) : -1;
    line.innerHTML = '';
    if (!m || !m.id) return;
    const e = Mine.get(m.id);
    const on = !!(e && e.saved);
    line.append(h('button.chip.f' + (on ? '.on' : ''), { onclick: () => { Mine.setSaved(type, m, !on); toast(on ? 'Removed from My list.' : 'Added to My list.'); } }, on ? '✓ In My list' : '+ My list'));
    if (type === 'movie') {
      const seen = !!(e && e.seen && e.seen[m.id]);
      line.append(h('button.chip.f' + (seen ? '.on' : ''), { onclick: () => Mine.setSeen(type, m, m.id, !seen) }, seen ? '✓ Watched' : 'Mark as watched'));
      if (e && e.vid === m.id && e.sec > 0) line.append(h('span.dimtext', null, 'Stopped at ' + clock(e.sec) + (e.len ? ' of ' + clock(e.len) : '')));
    }
    if (e && e.vid) line.append(h('button.chip.f', { title: 'Takes it out of Continue watching', onclick: () => { Mine.forget(m.id); toast('Taken out of Continue watching.'); } }, 'Forget my place'));
    if (had >= 0) { const b = line.children[Math.min(had, line.children.length - 1)]; if (b && b.focus) b.focus({ preventScroll: true }); }
  };
  draw();
  Mine.watch(() => { if (!line.isConnected) return false; draw(); return true; });
  return line;
}

/** Above an episode's sources: tick it as watched by hand, or everything up to it (catching up on a show you know). */
function epLine(meta, ep) {
  const line = h('div.stline.epline');
  const vid = String(ep.id);
  const draw = () => {
    const had = line.contains(document.activeElement) ? [...line.children].indexOf(document.activeElement) : -1;
    line.innerHTML = '';
    const seen = Mine.seen(meta.id).has(vid);
    line.append(h('button.chip.f' + (seen ? '.on' : ''), { onclick: () => Mine.setSeen('series', meta, vid, !seen) }, seen ? '✓ Watched' : 'Mark as watched'));
    const before = (meta.videos || []).filter(v => v.season === ep.season && v.season !== 0 && (v.episode || v.number) <= (ep.episode || ep.number));
    if (before.length > 1 && before.some(v => !Mine.seen(meta.id).has(String(v.id))))
      line.append(h('button.chip.f', { title: 'Ticks every episode of this season up to this one', onclick: () => { before.forEach(v => Mine.setSeen('series', meta, String(v.id), true)); Mine.upNext(meta, vid); toast('Ticked ' + before.length + ' episodes.'); } }, 'Mark all up to here'));
    if (had >= 0) { const b = line.children[Math.min(had, line.children.length - 1)]; if (b) b.focus({ preventScroll: true }); }
  };
  draw();
  Mine.watch(() => { if (!line.isConnected) return false; draw(); return true; });
  return line;
}

/** Mouse arrows at both ends of a ribbon: a row has no scrollbar, and the wheel scrolls the page,
 *  so without them a mouse could only reach further along by pointing at the last poster, and never back. */
function nudges(shelfEl, row) {
  const arrow = (dir, glyph) => {
    const b = h('button.nudge.' + dir, { type: 'button', tabindex: '-1', 'aria-label': dir === 'left' ? 'Scroll back' : 'Scroll on' }, glyph);
    b.addEventListener('click', e => { e.stopPropagation(); row.scrollBy({ left: (dir === 'left' ? -1 : 1) * Math.max(200, row.clientWidth * .8), behavior: Settings.calm ? 'auto' : 'smooth' }); Sound.play('cursor', 0.7); });
    // the wheel over an arrow moves along the row
    b.addEventListener('wheel', e => { e.preventDefault(); row.scrollBy({ left: (e.deltaY || e.deltaX) * 2, behavior: 'auto' }); }, { passive: false });
    return b;
  };
  const l = arrow('left', '‹'), r = arrow('right', '›');
  const sync = () => {
    l.classList.toggle('off', row.scrollLeft < 8);
    r.classList.toggle('off', row.scrollLeft + row.clientWidth > row.scrollWidth - 8);
  };
  row.addEventListener('scroll', sync, { passive: true });
  shelfEl.addEventListener('mouseenter', sync);
  new MutationObserver(sync).observe(row, { childList: true });
  shelfEl.classList.add('nudged');
  shelfEl.append(l, r);
  sync();
}

/** A shelf from the Stremio library (Continue Watching, or your library), with how far you got under each poster. */
function stremioShelf(type, title, pick, info, from) {
  const row = h('div.row');
  const el = h('section.shelf.stremio', null, h('h2', null, title), row);
  nudges(el, row);
  let drawn = null, ids = [];
  const fill = () => {
    const items = pick().slice(0, 40);
    // nothing about it changed: the posters stay as they are (and so does the focus on one of them)
    const sig = JSON.stringify(items.map(i => [i._id, i.name, i.poster, i.fresh, i.when, i.state && [i.state.video_id, i.state.timeOffset, i.state.duration]]));
    if (sig === drawn) return true;
    drawn = sig;
    // the poster that has the focus, or that a title was opened from, is found again after the row is drawn anew
    const at = n => (n && n.parentNode === row ? [...row.children].indexOf(n) : -1);
    const focused = at(document.activeElement), opened = at(App.lastPoster);
    const again = was => (was < 0 ? null : row.children[Math.max(0, items.findIndex(i => i._id === ids[was]))] || null);
    el.hidden = !items.length;
    row.innerHTML = '';
    items.forEach(i => {
      const p = poster(type, { id: i._id, name: i.name, poster: i.poster, type: i.type }, info);
      const s = i.state || {};
      if (s.timeOffset > 1 && s.duration > 0) p.append(h('div.prog', null, h('i', { style: { width: Math.min(100, s.timeOffset / s.duration * 100) + '%' } })));
      if (type === 'series' && s.video_id) {
        const m = /:(\d+):(\d+)$/.exec(s.video_id);
        if (m) p.append(h('div.epbadge', null, 'S' + m[1] + ' E' + m[2]));
      }
      if (i.fresh) p.append(h('div.newbadge', null, 'NEW'));
      if (i.when) p.append(h('div.whenbadge', null, i.when));
      row.append(p);
    });
    const f = again(focused), o = again(opened);
    ids = items.map(i => i._id);
    if (o) App.lastPoster = o;
    if (f) { f.focus({ preventScroll: true }); App.lastPoster = f; }
    if (f) {   // the row you are in: the poster you are on is brought into view (it may have moved to the front)
      const a = f.getBoundingClientRect(), b = row.getBoundingClientRect();
      if (a.width && (a.left < b.left || a.right > b.right)) row.scrollLeft += a.left - b.left - 24;
    }
    return true;
  };
  fill();
  (from || Stremio).watch(() => (el.isConnected ? fill() : false));   // the view is on screen before any sync finishes
  return el;
}

// ------------------------------------------------------------------ icons (line art, drawn here)

const ICON = {
  next: '<path d="M6 6l8 6-8 6z" fill="currentColor"/><path d="M17 6v12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  search: '<circle cx="15" cy="15" r="8.5"/><path d="M21.5 21.5 28 28"/>',
  film: '<rect x="5" y="7" width="24" height="20" rx="3"/><path d="M5 13h24M5 21h24M11 7v20M23 7v20"/>',
  tv: '<rect x="4" y="8" width="26" height="17" rx="3"/><path d="M12 30h10M17 25v5M13 3l4 5 4-5"/>',
  // symmetric about x = 17 and spanning y 8–26, so it sits in the middle of its box; the arrow is on the cloud's centre line
  cloud: '<path d="M9 26h16a5 5 0 0 0 0-10A8 8 0 0 0 9 16a5 5 0 0 0 0 10Z"/><path d="M17 13v9m-3.5-3.5L17 22l3.5-3.5"/>',
  plug: '<path d="M13 4v7M21 4v7M9 11h16v5a8 8 0 0 1-16 0v-5ZM17 24v6"/>',
  gear: '<circle cx="17" cy="17" r="4"/><path d="M17 4v3.5M17 26.5V30M4 17h3.5M26.5 17H30M7.8 7.8l2.5 2.5M23.7 23.7l2.5 2.5M7.8 26.2l2.5-2.5M23.7 10.3l2.5-2.5"/>',
  play: '<path d="M8 5.5v13l10.5-6.5L8 5.5Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  down: '<path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/>',
  back: '<path d="M15 5 8 12l7 7"/>',
  trash: '<path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"/>',
  copy: '<rect x="8" y="8" width="11" height="11" rx="2"/><path d="M5 15V6a1 1 0 0 1 1-1h9"/>',
  refresh: '<path d="M19 12a7 7 0 1 1-2.05-4.95M19 5v4h-4"/>',
  pause: '<path d="M8.5 5.5v13M15.5 5.5v13"/>',
  prev: '<path d="M18 6l-8 6 8 6z" fill="currentColor"/><path d="M7 6v12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  music: '<path d="M9 17.5V6l10-2v11.5"/><circle cx="6.8" cy="17.5" r="2.3"/><circle cx="16.8" cy="15.5" r="2.3"/>',
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z"/>',
  wave: '<path d="M3 12c2.2-4 4.4-4 6.6 0s4.4 4 6.6 0 3.3-3 4.8-1.5"/>',
  dl: '<path d="M17 4v17m-7-7 7 7 7-7"/><path d="M5 24v3a3 3 0 0 0 3 3h18a3 3 0 0 0 3-3v-3"/>',
  // watch together (people: the spine's 34 box; the rest: 24)
  people: '<circle cx="13" cy="12" r="4.5"/><path d="M4.5 27c.9-5.2 4.2-8.2 8.5-8.2s7.6 3 8.5 8.2"/><circle cx="23.5" cy="13.5" r="3.6"/><path d="M22.6 19.2c4.2-.4 7.3 2.4 7.9 6.8"/>',
  group: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3 19.5c.6-3.7 3-5.8 6-5.8s5.4 2.1 6 5.8"/><circle cx="16.8" cy="9.6" r="2.6"/><path d="M16.2 13.7c2.9-.3 5 1.6 5.5 4.8"/>',
  door: '<path d="M14 4H6.5A1.5 1.5 0 0 0 5 5.5v13A1.5 1.5 0 0 0 6.5 20H14"/><path d="M11 12h10m-3.5-3.5L21 12l-3.5 3.5"/>',
  broadcast: '<circle cx="12" cy="12" r="2"/><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8"/>',
  upload: '<path d="M12 19V8m-5 5 5-5 5 5M5 4h14"/>',
  find: '<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/>',
  flag: '<path d="M6 21V4.5M6 4.5h11.5l-2.5 4 2.5 4H6"/>',
  speaker: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  speakeroff: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
  mic: '<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5"/>',
  micoff: '<path d="M15 9.5V6.5a3 3 0 0 0-5.6-1.5M9 9v2.5a3 3 0 0 0 4.6 2.5M5.5 11.5a6.5 6.5 0 0 0 10.6 5M18.5 11.5a6.4 6.4 0 0 1-.5 2.5M12 18v2.5M4 4l16 16"/>',
  phone: '<path d="M4 15.5c4.8-4.6 11.2-4.6 16 0l-2.4 2.6-3.1-1.6v-2.4a9.5 9.5 0 0 0-5 0v2.4l-3.1 1.6Z"/>'
};
function icon(name, big) {
  return '<svg viewBox="0 0 ' + (big ? 34 : 24) + ' ' + (big ? 34 : 24) + '" aria-hidden="true">' + ICON[name] + '</svg>';
}
function btn(cls, iconName, label, onclick) {
  return h('button.btn.f' + (cls ? '.' + cls : ''), { onclick, html: (iconName ? icon(iconName) : '') + '<span>' + label + '</span>' });
}

// ------------------------------------------------------------------ themes and the ribbons of light

const THEMES = {
  auto:     { name: 'Through the day' },
  ocean:    { name: 'Ocean',    sky: ['#06122c', '#0d3478', '#02060f'], accent: '#8fd3ff' },
  night:    { name: 'Midnight', sky: ['#050816', '#141c4a', '#010208'], accent: '#a9b8ff' },
  teal:     { name: 'Lagoon',   sky: ['#03181d', '#065a63', '#010a0c'], accent: '#7ff0e6' },
  emerald:  { name: 'Emerald',  sky: ['#04170d', '#0d5a30', '#010a05'], accent: '#8ff0b0' },
  violet:   { name: 'Amethyst', sky: ['#120726', '#4a1b78', '#06020f'], accent: '#d8b4ff' },
  crimson:  { name: 'Ember',    sky: ['#1d0508', '#7a1424', '#0a0103'], accent: '#ffb0b8' },
  amber:    { name: 'Dusk',     sky: ['#1c0f02', '#7a4a0b', '#0a0501'], accent: '#ffd59a' },
  graphite: { name: 'Graphite', sky: ['#0b0c0f', '#2b2f38', '#030304'], accent: '#d6dbe6' }
};
function themeFor(id) {
  if (id !== 'auto' && THEMES[id]) return THEMES[id];
  const hr = new Date().getHours();
  return THEMES[hr < 5 ? 'night' : hr < 9 ? 'teal' : hr < 16 ? 'ocean' : hr < 19 ? 'amber' : hr < 22 ? 'violet' : 'night'];
}
function applyTheme() {
  const t = themeFor(Settings.theme);
  const r = document.documentElement.style;
  r.setProperty('--sky1', t.sky[0]);
  r.setProperty('--sky2', t.sky[1]);
  r.setProperty('--sky3', t.sky[2]);
  r.setProperty('--accent', t.accent);
  document.body.classList.toggle('calm', !!Settings.calm);
  Waves.setTint(t.accent);
  Waves.setCalm(!!Settings.calm);
  // The players use the theme too: the PC's title bar and player, the phone's player.
  const sig = t.accent + t.sky.join();
  if (sig !== applyTheme.sent) {
    applyTheme.sent = sig;
    if (Host.kind === 'pc') Host.pc('prefs', { accent: t.accent, sky: t.sky.join(',') }).catch(() => null);
    else if (Host.android && Host.android.theme) Host.android.theme(t.accent, t.sky.join(','));
  }
}

const Waves = (() => {
  const c = document.getElementById('waves');
  // WebGL silk ribbons when possible (waves.js), these flat 2D lines otherwise
  const glw = window.WaveGL ? window.WaveGL.create(c) : null;
  if (glw) return glw;
  const x = c.getContext('2d');
  let w = 0, hgt = 0, dpr = 1, last = 0, calm = false, raf = 0;
  const phone = () => innerWidth < 760;
  const sparks = Array.from({ length: 46 }, () => ({ u: Math.random(), v: Math.random(), s: Math.random() * 1.4 + .5, p: Math.random() * 6.28 }));

  function size() {
    dpr = Math.min(phone() ? 1.5 : 2, window.devicePixelRatio || 1);
    w = c.width = Math.round(innerWidth * dpr);
    hgt = c.height = Math.round(innerHeight * dpr);
  }
  function y(t, i, px) {
    const k = 1 + i * .17;
    return hgt * (.58 + i * .04)
      + Math.sin(px / w * 6.283 * .85 * k + t * .00017 * (1 + i * .33) + i * 1.9) * hgt * .075
      + Math.sin(px / w * 6.283 * 2.2 - t * .00026 * (1 + i * .21) + i) * hgt * .022;
  }
  function draw(t) {
    x.clearRect(0, 0, w, hgt);
    const step = (phone() ? 14 : 8) * dpr;
    for (let i = 0; i < 4; i++) {
      const thick = hgt * (.045 + .03 * Math.sin(t * .00021 + i * 2.1));
      x.beginPath();
      for (let px = -step; px <= w + step; px += step) x.lineTo(px, y(t, i, px));
      for (let px = w + step; px >= -step; px -= step) x.lineTo(px, y(t + 1400, i, px) + thick);
      x.closePath();
      const g = x.createLinearGradient(0, hgt * .45, 0, hgt);
      g.addColorStop(0, 'rgba(255,255,255,' + (.085 - i * .014) + ')');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = g;
      x.fill();
      x.beginPath();
      for (let px = -step; px <= w + step; px += step) x.lineTo(px, y(t, i, px));
      x.strokeStyle = 'rgba(255,255,255,' + (.36 - i * .07) + ')';
      x.lineWidth = (i === 0 ? 1.6 : 1) * dpr;
      if (!phone()) { x.shadowColor = 'rgba(255,255,255,.85)'; x.shadowBlur = 12 * dpr; }
      x.stroke();
      x.shadowBlur = 0;
    }
    const n = phone() ? 20 : sparks.length;
    for (let i = 0; i < n; i++) {
      const s = sparks[i];
      const px = ((s.u + t * .000011 * s.s) % 1) * w;
      const py = y(t, (s.v * 3) | 0, px) + (s.v - .5) * hgt * .09;
      const a = .22 + .38 * Math.sin(t * .0021 * s.s + s.p);
      if (a <= 0) continue;
      x.fillStyle = 'rgba(255,255,255,' + a.toFixed(3) + ')';
      x.beginPath();
      x.arc(px, py, s.s * dpr, 0, 6.283);
      x.fill();
    }
  }
  let idle = false;
  function loop(ts) {
    raf = 0;
    if (document.hidden || idle) return;
    if (ts - last > (phone() ? 40 : 30)) { draw(ts); last = ts; }
    if (!calm) raf = requestAnimationFrame(loop);
  }
  function kick() { if (!raf && !calm) raf = requestAnimationFrame(loop); }
  addEventListener('resize', () => { size(); draw(last || 30000); });
  document.addEventListener('visibilitychange', kick);
  size();
  return {
    kind: '2d',
    start() { draw(30000); kick(); },
    setCalm(v) { calm = v; if (v) draw(30000); else kick(); },
    setIdle(v) { idle = !!v; if (!idle) kick(); },
    setTint() {}
  };
})();

/* The waves move with the music (Settings → Look: "Waves move with the music"). The PC hears RD Wave's own sound
   (room music, the theme, voices); a phone hears what it plays once it may use the microphone (Android treats
   listening to the phone's sound that way), or else just the theme. */
const WaveMusic = {
  on: null, themeT: 0, phoneAt: 0,
  // only the room's music: while a song is playing (the theme, voices and sounds don't count)
  want() { return Settings.vizMusic !== false && !Settings.calm && !document.hidden && !(Waves.idle) && typeof Tunes !== 'undefined' && Tunes.audible(); },
  /** Someone talking in voice chat comes out of the same speakers: the waves ignore those moments. */
  talk() { const s = Room.s; return !!(s && typeof Voice !== 'undefined' && [...Voice.talkers.keys()].some(id => id !== s.id)); },
  feed(b) {
    if (!this.on || this.talk()) return;
    // Settings: the waves a little later, for sound that reaches the ears late (Bluetooth headphones, audio software)
    const ms = Math.max(0, Math.min(400, Number(Settings.vizDelay) || 0));
    if (ms) setTimeout(() => WaveViz.feed(b), ms); else WaveViz.feed(b);
  },
  tick() {
    const on = this.want();
    if (on === this.on) return;
    this.on = on;
    if (Host.kind === 'pc') Host.post({ type: 'viz', on });
    else if (Host.android && Host.android.viz) try { Host.android.viz(on); } catch (e) { /* an older app */ }
  },
  init() {
    if (!window.WaveViz) return;
    if (Host.kind !== 'pc') WaveViz.tune(0.8, 3);   // a phone reports less often (each rise covers more time)
    Host.on('viz', m => this.feed(m.b));
    window.onViz = b => this.feed(b);   // the Android app
    window.onVizAllowed = () => { this.on = null; this.tick(); if (App.cat === 'settings') App.setCat('settings', { force: true }); };
    setInterval(() => this.tick(), 500);
    document.addEventListener('visibilitychange', () => this.tick());
    this.tick();
  }
};

// ------------------------------------------------------------------ toast, dialogs

let toastTimer = 0;
function toast(msg, bad, sound) {
  if (sound !== false) Sound.play(sound || (bad ? 'ng' : 'ok'), 0.8);
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('bad', !!bad);
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), bad ? 6000 : 3800);
}
/** The internet going away and coming back: said once each way. On its return, whatever is showing "Try again" is
    tried again, so a page that failed while it was away fills in without being asked. */
const Net = {
  down: false, timer: 0,
  quiet: () => document.body.classList.contains('cinema'),   // a video is on: no sound effect over it
  init() {
    addEventListener('offline', () => {
      clearTimeout(this.timer);
      // a moment's blip (Wi-Fi hopping to another access point) isn't worth a message
      this.timer = setTimeout(() => {
        if (navigator.onLine !== false || this.down) return;
        this.down = true;
        toast('No internet connection.' + (Downloads.available() ? ' What you have downloaded still plays.' : ''), true, this.quiet() ? false : undefined);
      }, 2500);
    });
    addEventListener('online', () => {
      clearTimeout(this.timer);
      if (!this.down) return;
      this.down = false;
      toast('Back online.', false, this.quiet() ? false : undefined);
      const again = [...document.querySelectorAll('#stage .btn, #layer .btn')].filter(b => b.textContent.trim() === 'Try again' && b.offsetParent !== null && !b.closest('.item'));
      again.slice(0, 4).forEach(b => { try { b.click(); } catch (e) { /* its page has gone */ } });
    });
  }
};
function fail(e) {
  console.error(e);
  toast(e && e.message ? e.message : String(e), true);
}

let modalDone = null;
function modal(build) {
  return new Promise(resolve => {
    const m = $('#modal');
    const back = document.activeElement;
    modalDone = v => {
      m.hidden = true;
      m.innerHTML = '';
      modalDone = null;
      if (back && back.focus) back.focus({ preventScroll: true });
      resolve(v);
    };
    m.innerHTML = '';
    m.append(build(modalDone));
    m.hidden = false;
    const first = m.querySelector('.f');
    if (first) first.focus();
  });
}
function confirmBox(title, text, ok, danger) {
  return modal(done => h('div.box.panel', null,
    h('h2', null, title), h('p', null, text),
    h('div.acts', null,
      btn('quiet', null, 'Cancel', () => done(false)),
      btn(danger ? 'danger' : 'primary', null, ok, () => done(true)))));
}
/** Every key the app and its player answer to, on one card (press ? anywhere outside a text box). */
function keysHelp() {
  if (modalDone) return;
  const pc = Host.kind === 'pc';
  const rows = list => h('div.keys', null, list.map(([k, what]) => h('div.keyrow', null, h('span.keycaps', null, k.split(' ').map((x, i, all) => (all.length > 1 && x === '/' ? h('i', null, 'or') : h('kbd', null, x)))), h('span', null, what))));
  modal(done => h('div.box.panel.keysbox', null,
    h('h2', null, 'Keyboard shortcuts'),
    h('h3', null, 'Everywhere'),
    rows([['↑ ↓ ← →', 'Move around'], ['Enter', 'Choose'], ['Esc / Backspace', 'Go back'], ['/', 'Search'], ['?', 'This card']].concat(pc ? [['F11', 'Full screen']] : [])),
    pc ? h('h3', null, 'While a video plays') : null,
    pc ? rows([['Space / K', 'Play or pause'], ['← →', 'Back or on 10 seconds (with Shift: a minute)'], ['↑ ↓', 'Volume'], ['M', 'Mute'], ['F', 'Full screen'],
      ['A', 'Sound: language'], ['S', 'Subtitles'], ['G / H', 'Subtitles earlier or later'], ['[ / ]', 'Slower or faster (voices keep their pitch)'], [', / .', 'Sound earlier or later'], ['Z', 'Fit the picture'], ['C', 'Crop'],
      ['I', 'Skip the intro or credits'], ['N', 'Next episode'], ['P', 'More: speed, sleep timer, sound timing'], ['Tab', 'Details about the video'], ['Home', 'From the start'], ['Esc', 'Close the video']]) : null,
    h('div.acts', null, btn('primary', null, 'Close', () => done(null)))));
}

function choose(title, options) {
  return modal(done => h('div.box.panel', null,
    h('h2', null, title),
    h('div.pick', null, options.map((o, i) => h('button.item.f', { onclick: () => done(i) }, h('div.name', null, o)))),
    h('div.acts', null, btn('quiet', null, 'Cancel', () => done(null)))));
}

// ------------------------------------------------------------------ keyboard, remote and gamepad navigation

/** What to call the device RD Wave is running on, in its own words. */
function device() { return Host.kind === 'pc' ? 'PC' : Nav.tv ? 'TV' : 'phone'; }

const Nav = {
  scope() {
    if (!$('#modal').hidden) return $('#modal');
    if (!$('#layer').hidden) return $('#layer');
    return document;
  },
  /** A TV (the remote's arrows are all there is): every button, field and switch, not only the marked ones. */
  tv: !!window.LGHost || !!(window.AndroidHost && AndroidHost.tv && (() => { try { return AndroidHost.tv(); } catch (e) { return false; } })()),
  ALL: '.f, button, a[href], input:not([type=hidden]), select, textarea, [tabindex]:not([tabindex="-1"]), .poster',
  items() {
    const sc = this.scope();
    const list = [...sc.querySelectorAll(this.tv ? this.ALL : '.f')];
    if (sc === document) list.push(...document.querySelectorAll('#spine .f'));
    return [...new Set(list)].filter(e => !e.disabled && e.offsetParent !== null && (!this.tv || this.seen(e)));
  },
  /** On a TV: not hidden behind something else, and not inside a closed part of the page. */
  seen(e) {
    const r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const st = getComputedStyle(e);
    return st.visibility !== 'hidden' && +st.opacity !== 0 && !e.closest('[hidden], [aria-hidden="true"]');
  },
  move(dir) {
    const items = this.items();
    const cur = document.activeElement;
    if (!items.includes(cur)) {
      const first = items.find(e => !e.closest('#spine')) || items[0];
      if (first) this.focus(first);
      return;
    }
    const best = this.pick(cur, dir, items);
    if (best) { this.focus(best); Sound.play('cursor', 0.9); }
  },
  /** What an arrow goes to from `cur`, or null when there is nothing that way. */
  pick(cur, dir, items) {
    // Where each thing sits, not where it floats: the picked card is lifted a few pixels off the page, which made
    // the cards beside it count as "below" it, so Down went sideways along a shelf instead of to the next one.
    const up = e => { try { return Juice.lift(e) || 0; } catch (x) { return 0; } };
    const r = cur.getBoundingClientRect();
    const top = r.top + up(cur), cx = r.left + r.width / 2, cy = top + r.height / 2;
    const side = dir === 'left' || dir === 'right';
    const strict = cur.classList.contains('poster') || !!cur.closest('#spine');   // (the menu is a list: sideways never moves along it)
    let best = null, score = Infinity;
    for (const e of items) {
      if (e === cur) continue;
      const q = e.getBoundingClientRect();
      const qt = q.top + up(e);
      const dx = q.left + q.width / 2 - cx, dy = qt + q.height / 2 - cy;
      let s;
      if (dir === 'right') { if (dx <= 4) continue; s = dx + Math.abs(dy) * 2.6; }
      else if (dir === 'left') { if (dx >= -4) continue; s = -dx + Math.abs(dy) * 2.6; }
      else if (dir === 'down') { if (dy <= 4) continue; s = dy + Math.abs(dx) * .55; }
      else { if (dy >= -4) continue; s = -dy + Math.abs(dx) * .55; }
      // Left and right prefer what is level with you: anything on your row wins over anything that is not. From a
      // poster they go nowhere else: before, Right at the end of a shelf jumped into the middle of the shelf above or
      // below. (The menu and the page are reached sideways whatever the height, and so is a lone button that has
      // nothing level with it, which the arrows could not get to otherwise.)
      if (side) {
        const shared = Math.min(top + r.height, qt + q.height) - Math.max(top, qt);
        if (shared < Math.min(r.height, q.height) * .3) {
          if (strict && !cur.closest('#spine') === !e.closest('#spine')) continue;
          s += 1e5;
        }
      }
      // stay in the same list when moving along it
      if (!side && cur.closest('#spine') && !e.closest('#spine')) s += 5000;
      // a TV: up and down stay in the menu, or in the page (left and right go between them)
      if (this.tv && !side && !cur.closest('#spine') !== !e.closest('#spine')) continue;
      if (s < score) { score = s; best = e; }
    }
    // a TV: left from the page goes to the category you're in, not whichever one is level with you
    if (this.tv && best && dir === 'left' && !cur.closest('#spine') && best.closest('#spine')) {
      const on = document.querySelector('#spine .cat.on');
      if (on && items.includes(on)) best = on;
    }
    return best;
  },
  focus(e) {
    e.focus({ preventScroll: true });
    Juice.select(e);
    e.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: Settings.calm ? 'auto' : 'smooth' });
  },
  back() {
    if (modalDone) { Sound.play('cancel'); modalDone(null); return true; }
    if (!$('#layer').hidden) { Sound.play('cancel'); Layer.back(); return true; }
    if (App.cat !== 'movies') { Sound.play('cancel'); App.setCat('movies', { quiet: true }); return true; }
    return false;
  }
};

if (Nav.tv) document.documentElement.classList.add('tv');   // a TV: the picked item shows clearly from across the room

/** A text box you can type in (not a checkbox, button or the like). */
const isTextBox = e => !!e && (e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && !/^(checkbox|radio|range|button|submit|reset|color|file|hidden)$/i.test(e.type)));
/** A TV: the remote moves onto a text box without the on-screen keyboard popping up and taking over the remote,
    and left and right move on from it. The box stays read-only (which also lets the remote's OK reach the page)
    until OK opens the keyboard; once you leave the box, the next visit is quiet again. */
const TvKeys = {
  editing: e => !Nav.tv || !isTextBox(e) || e.dataset.tvEdit === '1',
  open(e) {
    e.dataset.tvEdit = '1';
    if (e.dataset.tvRo !== '1') e.readOnly = false;
    TvKeys.lift(e);
    if (window.AndroidHost && AndroidHost.showKeyboard) { try { AndroidHost.showKeyboard(); return; } catch (x) { } }
    TvKeys.moving = true;
    try { e.blur(); e.focus({ preventScroll: true }); } finally { TvKeys.moving = false; }   // LG: the keyboard comes up on focus
  },
  /** A TV's keyboard covers the bottom half of the screen: move the box up near the top, so you see what you type. */
  lift(e) {
    document.body.classList.add('tvtyping');   // room below the page to scroll that far, and pop-ups at the top
    requestAnimationFrame(() => {
      let p = e.parentElement;
      while (p && p !== document.body) {
        const o = getComputedStyle(p).overflowY;
        if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) break;
        p = p.parentElement;
      }
      if (!p || p === document.body) return;
      const want = p.getBoundingClientRect().top + 16;
      p.scrollBy({ top: e.getBoundingClientRect().top - want, behavior: 'auto' });
    });
  }
};
if (Nav.tv) {
  document.addEventListener('focusin', ev => {
    const e = ev.target;
    if (!isTextBox(e) || e.dataset.tvEdit === '1') return;
    if (!('tvRo' in e.dataset)) e.dataset.tvRo = e.readOnly ? '1' : '';
    e.readOnly = true;
  }, true);
  document.addEventListener('focusout', ev => {
    const e = ev.target;
    if (TvKeys.moving || !isTextBox(e)) return;
    delete e.dataset.tvEdit;
    document.body.classList.remove('tvtyping');
    if (e.dataset.tvRo !== '1') e.readOnly = false;   // typeable again for anything but the remote (a paste, a script)
  }, true);
}

document.addEventListener('keydown', e => {
  const a = document.activeElement;
  // ? shows the keys, / goes to Search (not while typing, and not on a TV remote)
  if (!Nav.tv && !e.ctrlKey && !e.altKey && !e.metaKey && !isTextBox(a) && !document.body.classList.contains('cinema')) {
    if (e.key === '?') { e.preventDefault(); keysHelp(); return; }
    if (e.key === '/' && !modalDone) { e.preventDefault(); App.setCat('search', { force: true }); return; }
  }
  // a TV's text box takes OK to open the keyboard, and lets left and right move on until then
  if (Nav.tv && isTextBox(a) && !TvKeys.editing(a) && (e.key === 'Enter' || e.keyCode === 23)) { e.preventDefault(); TvKeys.open(a); return; }
  const typing = /^(INPUT|TEXTAREA)$/.test(a && a.tagName) && TvKeys.editing(a);
  if (e.repeat && !typing && (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape' || e.key === 'Backspace' || e.key === 'BrowserBack' || e.key === 'GoBack' || e.keyCode === 461)) { e.preventDefault(); return; }
  const dirs = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
  if (dirs[e.key] && !(typing && (e.key === 'ArrowLeft' || e.key === 'ArrowRight'))) {
    e.preventDefault();
    Nav.move(dirs[e.key]);
  } else if (e.key === 'Escape' || (e.key === 'Backspace' && !typing) || e.key === 'BrowserBack' || e.key === 'GoBack' || e.keyCode === 461) {
    if (Nav.back()) e.preventDefault();
    else if (e.keyCode === 461 && Host.lg) { e.preventDefault(); leaveLG(); }   // an LG remote's Back on the first page
  } else if ((e.key === 'Enter' || e.key === ' ') && !typing && document.activeElement && (document.activeElement.classList.contains('f') || (Nav.tv && document.activeElement !== document.body && !/^(BUTTON|A|SELECT)$/.test(document.activeElement.tagName)))) {
    e.preventDefault();
    document.activeElement.click();
  }
});

// Controllers: d-pad or left stick to move, the bottom face button to choose, the right one to go back.
(function gamepads() {
  const held = {};
  let wasMine = false;
  let front = true;   // the PC app says when its window is, and isn't, the one in front
  Host.on('front', m => { front = !!m.on; if (!front) { wasMine = false; for (const k in held) delete held[k]; } });
  const press = (name, fn, now) => {
    const h0 = held[name];
    if (!h0) { held[name] = { at: now, next: now + 380 }; fn(); }
    else if (now >= h0.next && name !== 'ok' && name !== 'back') { h0.next = now + 120; fn(); }
  };
  function poll(now) {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    // Only while RD Wave is the window in front, and not behind a video (unless the sidebar beside it is in use).
    // A controller reports to every program at once: without this, playing a game beside RD Wave moved its menus
    // and pressed its buttons.
    const behindVideo = document.body.classList.contains('cinema') && !document.hasFocus();
    const mine = front && !Still.away && document.visibilityState !== 'hidden' && !behindVideo
      && (Host.kind !== 'web' || document.hasFocus());
    const p = mine ? [...pads].find(Boolean) : null;
    if (!p) { for (const k in held) delete held[k]; wasMine = false; }
    else if (!wasMine) {
      // just came to the front: a button still held from the game isn't a press here
      wasMine = true;
      const b = i => p.buttons[i] && p.buttons[i].pressed;
      ['ok', 'back'].forEach((k, i) => { if (b(i)) held[k] = { at: now, next: Infinity }; });
    } else {
      const b = i => p.buttons[i] && p.buttons[i].pressed;
      const ax = p.axes[0] || 0, ay = p.axes[1] || 0;
      const state = {
        up: b(12) || ay < -.6, down: b(13) || ay > .6, left: b(14) || ax < -.6, right: b(15) || ax > .6,
        ok: b(0), back: b(1)
      };
      for (const k in state) {
        if (state[k]) press(k, () => {
          if (k === 'ok') { const a = document.activeElement; if (a && a.classList.contains('f')) a.click(); }
          else if (k === 'back') Nav.back();
          else Nav.move(k);
        }, now);
        else delete held[k];
      }
    }
    requestAnimationFrame(poll);
  }
  addEventListener('gamepadconnected', () => requestAnimationFrame(poll), { once: true });
})();

window.onAndroidBack = () => Nav.back();

/** An LG TV: Back on the first page asks before leaving RD Wave. */
async function leaveLG() {
  if (leaveLG.open) return;
  leaveLG.open = true;
  try { if (await choose('Leave RD Wave?', ['Leave']) === 0) Host.lg.exit(); } finally { leaveLG.open = false; }
}

// Clicks and taps get the matching system sound (categories play theirs when they switch).
document.addEventListener('click', e => {
  const f = e.target && e.target.closest ? e.target.closest('.f, .btn, .chip, .poster, .swatch') : null;
  if (!f || f.classList.contains('cat')) return;
  if (f.classList.contains('back') || f.classList.contains('quiet')) Sound.play('cancel');
  else if (f.classList.contains('src') || f.classList.contains('item') || f.classList.contains('chip') || f.classList.contains('swatch') || f.classList.contains('ep')) Sound.play('option');
  else Sound.play('decide');
}, true);
window.onMagnet = async m => {
  const dn = (m.match(/[?&]dn=([^&]+)/) || [])[1];
  const name = dn ? decodeURIComponent(dn.replace(/\+/g, ' ')) : 'this magnet link';
  App.setCat('rd');
  if (!RD.hasAuth()) { toast('Connect Real-Debrid first, then open the link again.', true); return; }
  if (!await confirmBox('Add to Real-Debrid?', name, 'Add')) return;
  try { await Activity.add({ url: m }, {}); toast('Added to Real-Debrid.'); App.setCat('rd', { force: true }); } catch (e) { fail(e); }
};

// ------------------------------------------------------------------ settings

const Settings = Object.assign({ theme: 'auto', calm: false, vizMusic: true, vizDelay: 0, musicPopout: true, intro: true, music: true, musicVolume: 0.45, sounds: true, sfx: true, sfxVolume: 0.7, gentle: true, gameMode: true, roomVia: true, shareCap: 70, voiceMode: 'ptt', voiceHud: true, voiceVolume: 1, voiceUsers: {}, voiceSens: 60, skipIntro: true, onlineSubs: true, autoDelete: false },
  Store.get('wave.settings', {}));
function saveSettings() { Store.set('wave.settings', Object.assign({}, Settings)); applyTheme(); }

// ------------------------------------------------------------------ the frame: clock, spine, stage, layer

const CATS = [
  { id: 'search', label: 'Search', icon: 'search' },
  { id: 'movies', label: 'Movies', icon: 'film' },
  { id: 'series', label: 'Series', icon: 'tv' },
  { id: 'rd', label: 'Real-Debrid', short: 'RD', icon: 'cloud' },   // short: the name in a phone's bottom bar
  { id: 'downloads', label: 'Downloads', icon: 'dl', when: () => Downloads.available() },
  { id: 'together', label: 'Together', icon: 'people', when: () => Host.kind === 'pc' || !!(Host.android && Host.android.roomWrite) },
  { id: 'sources', label: 'Sources', icon: 'plug' },
  { id: 'settings', label: 'Settings', icon: 'gear' }
];

/** Full screen from the button in the top corner (the PC app; F11 does the same). The app says when it changes. */
const Full = {
  GROW: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  SHRINK: 'M9 4v5H4M15 4v5h5M15 20v-5h5M9 20v-5H4',
  init() {
    const b = $('#full');
    if (!b || Host.kind !== 'pc') return;
    b.hidden = false;
    b.addEventListener('click', () => Host.post({ type: 'fullscreen' }));
    Host.on('fullscreen', m => this.show(!!m.on));
    this.show(false);
  },
  show(on) {
    const b = $('#full');
    b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + (on ? this.SHRINK : this.GROW) + '"/></svg>';
    b.title = on ? 'Leave full screen (F11)' : 'Full screen (F11)';
    b.setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen');
  }
};

function tickClock() {
  const d = new Date();
  $('#clock').innerHTML = d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) +
    '<b>' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) + '</b>';
}

const App = {
  cat: null,
  timers: [],

  setCat(id, opts) {
    if (!$('#layer').hidden) Layer.close();
    if (opts && opts.tab) { this.settingsTab = opts.tab; if (this.cat === id) opts = Object.assign({}, opts, { force: true }); }
    if (this.cat === id && !(opts && opts.force)) return;
    if (this.cat && this.cat !== id && !(opts && opts.quiet)) Sound.play('category');
    this.cat = id;
    this.fromSpine = !!(opts && opts.fromSpine);
    this.timers.forEach(t => (typeof t === 'function' ? t() : clearInterval(t)));
    this.timers = [];
    document.querySelectorAll('.cat').forEach(b => b.classList.toggle('on', b.dataset.cat === id));
    document.body.dataset.cat = id;   // a phone's bottom bar has no Sources: Settings lights up for it
    const stage = $('#stage');
    for (const c of [...stage.children]) if (!c.classList.contains('tn-dock')) c.remove();   // a room's music player stays (moving it would restart the song)
    stage.scrollTop = 0;
    const view = ({ search: viewSearch, movies: () => viewCatalog('movie'), series: () => viewCatalog('series'), rd: viewRD, downloads: viewDownloads, together: () => Room.view(), sources: viewSources, settings: viewSettings })[id]();
    stage.append(view);
  },

  buildSpine() {
    const sp = $('#spine');
    sp.innerHTML = '';
    let pending = 0;
    for (const c of CATS) {
      if (c.when && !c.when()) continue;
      const label = c.short ? '<em class="lg">' + c.label + '</em><em class="sm">' + c.short + '</em>' : c.label;
      const b = h('button.cat.f', { 'data-cat': c.id, html: icon(c.icon, true) + '<span>' + label + '</span>', onclick: () => this.setCat(c.id) });
      // Moving through the spine with keys or a controller switches category as you go, like a console menu.
      b.addEventListener('focus', () => {
        clearTimeout(pending);
        if (b.matches(':focus-visible')) pending = setTimeout(() => { if (document.activeElement === b) this.setCat(c.id, { fromSpine: true }); }, 220);
      });
      sp.append(b);
    }
  }
};

const Layer = {
  stack: [],
  open(render) {
    const L = $('#layer');
    this.stack.push(render);
    L.hidden = false;
    document.body.classList.add('layered');
    L.innerHTML = '';
    L.scrollTop = 0;
    L.append(render());
  },
  back() {
    const L = $('#layer');
    const top = this.stack[this.stack.length - 1];
    if (top && top.onBack && top.onBack()) return;
    const gone = this.stack.pop();
    if (gone && gone.cleanup) { try { gone.cleanup(); } catch (e) { console.error(e); } gone.cleanup = null; }
    if (!this.stack.length) { this.close(); return; }
    L.innerHTML = '';
    L.append(this.stack[this.stack.length - 1]());
  },
  close() {
    const L = $('#layer');
    this.stack.forEach(r => r.cleanup && r.cleanup());
    this.stack = [];
    L.hidden = true;
    L.innerHTML = '';
    document.body.classList.remove('layered');
    const f = document.querySelector('#stage .poster:focus, #stage .f');
    if (App.lastPoster && document.body.contains(App.lastPoster)) {
      const p = App.lastPoster, row = p.parentElement;
      p.focus({ preventScroll: true });
      // (the page keeps its place; only the shelf slides, and only when the poster isn't in view along it)
      if (row && row.classList.contains('row')) {
        const a = p.getBoundingClientRect(), b = row.getBoundingClientRect();
        if (a.width && (a.left < b.left || a.right > b.right)) row.scrollLeft += a.left - b.left - 24;
      }
    }
    else if (f) f.focus({ preventScroll: true });
  }
};

// ------------------------------------------------------------------ catalogs: shelves of posters

function focusInfo() {
  const title = h('h1', null, ' ');
  const line = h('div.metaline');
  const desc = h('p');
  const el = h('div.focusinfo', null, title, line, desc);
  return {
    el,
    show(m) {
      title.textContent = m.name || '';
      line.innerHTML = '';
      const bits = [];
      if (m.releaseInfo || m.year) bits.push(h('span', null, m.releaseInfo || m.year));
      if (m.imdbRating) bits.push(h('span', null, h('span.star', null, '★ '), m.imdbRating));
      if (m.runtime) bits.push(h('span', null, m.runtime));
      if (m.genres && m.genres.length) bits.push(h('span', null, m.genres.slice(0, 3).join(' · ')));
      line.append(...bits);
      desc.textContent = m.description || '';
    }
  };
}

function poster(type, m, info) {
  const img = h('img', { alt: '', loading: 'lazy', decoding: 'async' });
  const b = h('button.poster.f', { 'aria-label': m.name || '' }, h('div.ph', null, m.name || ''), img);
  if (m.poster) {
    img.addEventListener('load', () => img.classList.add('ok'));
    img.src = art(m.poster);
  }
  b.addEventListener('focus', () => { App.lastPoster = b; if (info) info.show(m); });
  b.addEventListener('mouseenter', () => { if (info && innerWidth >= 760) info.show(m); });
  b.addEventListener('click', () => { App.lastPoster = b; openTitle(type, m.id, m); });
  return b;
}

function shelf(type, def, info) {
  const row = h('div.row', null, h('div.note', null, h('span.spinner')));
  const el = h('section.shelf', null, h('h2', null, def.title), row);
  nudges(el, row);
  let skip = 0, busy = false, end = false;
  const seen = new Set();
  async function more() {
    if (busy || end) return;
    busy = true;
    try {
      const extra = Object.assign({}, def.extra || {}, skip ? { skip } : {});
      const metas = await Addons.catalog(type, def.id, extra);
      if (!skip) row.innerHTML = '';
      let added = 0;
      for (const m of metas) {
        if (!m || !m.id || seen.has(m.id)) continue;
        seen.add(m.id);
        row.append(poster(type, m, info));
        added++;
      }
      skip += metas.length;
      if (!metas.length || added === 0) end = true;
      if (!skip && !added) row.append(h('div.note', null, 'Nothing here right now.'));
    } catch (e) {
      if (!skip) { row.innerHTML = ''; row.append(h('div.note', null, 'Couldn\'t load this shelf: ' + e.message)); }
      end = true;
    } finally {
      busy = false;
    }
  }
  row.addEventListener('scroll', () => { if (row.scrollLeft + row.clientWidth > row.scrollWidth - 600) more(); }, { passive: true });
  row.addEventListener('focusin', e => {
    const kids = row.children;
    if (kids.length && [...kids].indexOf(e.target) > kids.length - 6) more();
  });
  more();
  return el;
}

const GENRES = ['Action', 'Adventure', 'Animation', 'Biography', 'Comedy', 'Crime', 'Documentary', 'Drama', 'Family', 'Fantasy', 'History', 'Horror', 'Mystery', 'Romance', 'Sci-Fi', 'Sport', 'Thriller', 'War', 'Western'];

/** A strip of genres under the first shelf, and Surprise me: one press opens a well-liked title picked at random. */
function genreBar(type) {
  const strip = h('div.genrerow', null,
    h('button.chip.f.surprise', { onclick: () => surprise(type) }, '✦ Surprise me'),
    GENRES.map(g => h('button.chip.f', { onclick: () => openGenre(type, g) }, g)));
  const el = h('section.shelf.genres', null, h('h2', null, 'Browse by genre'), strip);
  nudges(el, strip);
  return el;
}

async function surprise(type) {
  if (surprise.busy) return;
  surprise.busy = true;
  try {
    // one of the first few hundred of the most popular, so it is something worth watching
    const metas = await Addons.catalog(type, 'top', { skip: Math.floor(Math.random() * 4) * 100 || null });
    const pool = (metas.length ? metas : await Addons.catalog(type, 'top')).filter(m => m && m.id && m.poster);
    if (!pool.length) throw new Error('The catalogue has nothing to offer right now.');
    const m = pool[Math.floor(Math.random() * pool.length)];
    openTitle(type, m.id, m);
  } catch (e) { fail(e); }
  finally { surprise.busy = false; }
}

/** Everything in one genre, as a wall of posters that keeps filling as you go down. */
function openGenre(type, genre) {
  const SORTS = [['top', 'Most popular'], ['imdbRating', 'Best rated']];
  let by = 'top', skip = 0, busy = false, end = false, run = 0, top = 0, last = null, failed = false;
  const seen = new Set();
  const grid = h('div.grid');
  const note = h('div.note');
  const sorts = h('div.filters');
  const el = h('div.view.genreview', null,
    h('div.page', { style: { paddingBottom: '0', maxWidth: 'none' } },
      btn('quiet.back', 'back', 'Back', () => Layer.back()),
      h('h1', null, genre + ' · ' + (type === 'movie' ? 'films' : 'series')), sorts),
    grid, note);
  function drawSorts() {
    sorts.innerHTML = '';
    SORTS.forEach(([id, name]) => sorts.append(h('button.chip.f' + (id === by ? '.on' : ''), { onclick: () => { if (by === id) return; by = id; restart(); drawSorts(); sorts.querySelector('.on').focus(); } }, name)));
  }
  function restart() { run++; skip = 0; end = false; busy = false; seen.clear(); grid.innerHTML = ''; more(); }
  async function more() {
    if (busy || end) return;
    busy = true;
    failed = false;
    const mine = run;
    note.innerHTML = '';
    note.append(h('span.spinner'));
    try {
      const metas = await Addons.catalog(type, by, Object.assign({ genre }, skip ? { skip } : {}));
      if (mine !== run) return;
      let added = 0;
      for (const m of metas) {
        if (!m || !m.id || seen.has(m.id)) continue;
        seen.add(m.id);
        const p = poster(type, m, null);
        p.dataset.id = m.id;
        grid.append(h('div.gcell', null, p, h('div.gname', null, m.name || ''), h('div.gsub', null, [m.releaseInfo || m.year, m.imdbRating ? '★ ' + m.imdbRating : ''].filter(Boolean).join('  ·  '))));
        added++;
      }
      skip += metas.length;
      if (!metas.length || !added) end = true;
      note.innerHTML = '';
      if (!grid.children.length) note.append('Nothing here right now.');
    } catch (e) {
      if (mine !== run) return;
      note.innerHTML = '';
      note.append('Couldn\'t load this: ' + e.message + '  ', btn('', 'refresh', 'Try again', () => more()));
      end = false;
      failed = true;   // it waits for "Try again" (or for more scrolling), it doesn't hammer the catalogue
    } finally {
      if (mine === run) busy = false;
    }
    // a tall screen shows the whole first page: keep going until there is something to scroll
    const L = $('#layer');
    if (mine === run && !end && !failed && el.isConnected && L.scrollHeight <= L.clientHeight + 200) more();
  }
  // where the wall was when a poster was opened (heard on the way down, before the poster opens its title)
  grid.addEventListener('click', e => { const p = e.target.closest && e.target.closest('.poster'); if (p && p.dataset.id) { last = p.dataset.id; top = $('#layer').scrollTop; } }, true);
  const onScroll = () => { const L = $('#layer'); if (el.isConnected && !failed && L.scrollTop + L.clientHeight > L.scrollHeight - 900) more(); };
  grid.addEventListener('focusin', e => { const cells = grid.children; const i = [...cells].indexOf(e.target.closest('.gcell')); if (i > cells.length - 12) more(); });
  const render = () => {
    // coming back from a title: the same wall, at the same place
    setTimeout(() => {
      $('#layer').scrollTop = top;
      const p = last && grid.querySelector('.poster[data-id="' + last + '"]');
      if (p) p.focus({ preventScroll: true });
      else { const f = el.querySelector('.grid .poster') || el.querySelector('.f'); if (f && !el.contains(document.activeElement)) f.focus({ preventScroll: true }); }
    }, 0);
    return el;
  };
  $('#layer').addEventListener('scroll', onScroll, { passive: true });
  render.cleanup = () => $('#layer').removeEventListener('scroll', onScroll);
  drawSorts();
  Layer.open(render);
  more();
}

function viewCatalog(type) {
  const info = focusInfo();
  const year = new Date().getFullYear();
  const defs = type === 'movie'
    ? [{ title: 'Popular', id: 'top' }, { title: 'Featured', id: 'imdbRating' }, { title: 'New in ' + year, id: 'year', extra: { genre: String(year) } },
       { title: 'Animation', id: 'top', extra: { genre: 'Animation' } }, { title: 'Science fiction', id: 'top', extra: { genre: 'Sci-Fi' } }, { title: 'Comedy', id: 'top', extra: { genre: 'Comedy' } }]
    : [{ title: 'Popular', id: 'top' }, { title: 'Featured', id: 'imdbRating' }, { title: 'New in ' + year, id: 'year', extra: { genre: String(year) } },
       { title: 'Animation', id: 'top', extra: { genre: 'Animation' } }, { title: 'Drama', id: 'top', extra: { genre: 'Drama' } }];
  const mine = Stremio.on() ? [
    stremioShelf(type, 'Continue watching', () => Stremio.continuing(type), info),
    stremioShelf(type, type === 'movie' ? 'Your films' : 'Your series', () => Stremio.saved(type), info)]
    : [stremioShelf(type, 'Continue watching', () => Mine.continuing(type), info, Mine),
       stremioShelf(type, 'My list', () => Mine.saved(type), info, Mine)];
  if (type === 'series') {
    mine.push(stremioShelf(type, 'Just out', () => Upcoming.out(), info, Upcoming));
    mine.push(stremioShelf(type, 'Coming up', () => Upcoming.list(), info, Upcoming));
    Upcoming.refresh().catch(e => console.warn('Coming up:', e.message));
  }
  const shelves = defs.map(d => shelf(type, d, info));
  shelves.splice(1, 0, genreBar(type));
  return h('div.view', null, info.el, mine, shelves);
}

function viewSearch() {
  const info = focusInfo();
  const input = h('input.field.f', { type: 'search', placeholder: 'Search films and series', enterkeyhint: 'search', autocomplete: 'off', spellcheck: false });
  const results = h('div');
  let timer = 0, last = null;   // null: nothing drawn yet, so the empty page gets its hint (or the recent searches)
  /** A search counts once it led somewhere: Enter, or a title opened from its results. */
  function keep() {
    const q = input.value.trim();
    if (q.length < 2 || q.length > 60 || /^magnet:/i.test(q)) return;   // a pasted link isn't a search to offer again
    Store.set('wave.searches', [q].concat(Store.get('wave.searches', []).filter(x => String(x).toLowerCase() !== q.toLowerCase())).slice(0, 8));
  }
  function recent() {
    const past = Store.get('wave.searches', []).filter(x => typeof x === 'string');
    if (!past.length) return null;
    return h('div.recent', null, h('div.faint', null, 'Recent searches'),
      h('div.filters', null, past.map(q => h('button.chip.f', { onclick: () => { input.value = q; clearTimeout(timer); run(); keep(); const p = results.querySelector('.poster'); if (p) Nav.focus(p); } }, q)),
        h('button.chip.f.quietchip', { onclick: () => { Store.del('wave.searches'); last = null; run(); input.focus(); } }, 'Clear')));
  }
  function run() {
    const q = input.value.trim();
    if (q === last) return;
    last = q;
    results.innerHTML = '';
    if (q.length < 2) {
      results.append(recent() || h('div.empty', null, 'Type a title. Results come from the Cinemeta catalogue, the same one Stremio uses.'));
      return;
    }
    // a magnet link pasted here belongs on Real-Debrid
    if (/^magnet:\?/i.test(q)) {
      let adding = false;
      results.append(h('div.empty', null, h('div', null, RD.hasAuth() ? 'That\'s a magnet link. It can go straight to your Real-Debrid.' : 'That\'s a magnet link. Sign in to Real-Debrid (under Real-Debrid) to add it.'),
        RD.hasAuth() ? h('div.inline', { style: { marginTop: '16px', justifyContent: 'center' } }, btn('primary', 'plus', 'Add to Real-Debrid', async () => {
          if (adding) return;   // Real-Debrid can take a while over a magnet: one press adds it once
          adding = true;
          try {
            await Activity.add({ url: q }, {});
            toast('Added to Real-Debrid.');
            // still here, looking at this: on to the Real-Debrid page (not when you have moved on meanwhile)
            if (results.isConnected && last === q && $('#layer').hidden) { input.value = ''; App.setCat('rd', { force: true }); }
          } catch (e) { fail(e); }
          adding = false;
        })) : null));
      return;
    }
    // an IMDb number, or a link with one in it (pasted from a message, a review): that very title
    const tt = /(?:^|[^a-z0-9])(tt\d{6,10})(?![a-z0-9])/i.exec(q);
    if (tt) { byNumber(q, tt[1].toLowerCase()); return; }
    results.append(shelf('movie', { title: 'Films', id: 'top', extra: { search: q } }, info), shelf('series', { title: 'Series', id: 'top', extra: { search: q } }, info));
  }
  function byNumber(q, id) {
    results.append(h('div.empty', null, h('span.spinner')));
    Promise.all(['movie', 'series'].map(t => Addons.meta(t, id).catch(() => null))).then(ms => {
      if (last !== q || !results.isConnected) return;   // typed on, or left, while it was looked up
      results.innerHTML = '';
      // (a catalogue that answers a film's number under "series" too would show it twice: only what it says it is)
      const hits = ms.map((m, i) => { const type = i ? 'series' : 'movie'; return m && m.name && (!m.type || m.type === type) ? { m, type } : null; }).filter(Boolean);
      if (!hits.length) { results.append(h('div.empty', null, 'Nothing in the catalogue has the IMDb number ' + id + '.')); return; }
      const row = h('div.row', null, hits.map(x => poster(x.type, Object.assign({ id }, x.m), info)));
      results.append(h('section.shelf', null, h('h2', null, 'IMDb ' + id), row));
    });
  }
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 450); });
  results.addEventListener('click', e => { if (e.target.closest('.poster')) keep(); }, true);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { Sound.play('oskenter'); clearTimeout(timer); run(); keep(); input.blur(); const p = results.querySelector('.poster'); if (p) Nav.focus(p); } });
  run();
  if (!App.fromSpine) setTimeout(() => input.focus(), 60);
  return h('div.view', null, h('div.page', { style: { paddingBottom: '0' } }, h('h1', null, 'Search'), input), info.el, results);
}

// ------------------------------------------------------------------ a film or series

function metaLine(m) {
  const bits = [];
  if (m.releaseInfo || m.year) bits.push(h('span', null, m.releaseInfo || m.year));
  if (m.runtime) bits.push(h('span', null, m.runtime));
  if (m.imdbRating) bits.push(h('span', null, h('span.star', null, '★ '), m.imdbRating));
  if (m.genres && m.genres.length) bits.push(h('span', null, m.genres.slice(0, 4).join(' · ')));
  return h('div.metaline', null, bits);
}

/** The video id of a title's trailer on YouTube, when the catalogue has one. */
function trailerOf(m) {
  const t = (m.trailerStreams || []).find(x => x && x.ytId) || (m.trailers || []).find(x => x && x.source && (!x.type || /trailer/i.test(x.type)));
  const id = t && (t.ytId || t.source);
  return id && /^[\w-]{6,20}$/.test(id) ? id : null;
}

/** Under a title's description: its trailer, and its genres as buttons that open the genre's wall. */
function extrasLine(type, m) {
  const yt = Host.lg ? null : trailerOf(m);
  const genres = (m.genres || []).filter(g => GENRES.includes(g)).slice(0, 4);
  if (!yt && !genres.length) return null;
  return h('div.stline.extras', null,
    yt ? h('button.chip.f', { title: 'Opens the trailer on YouTube', onclick: () => Host.openUrl('https://www.youtube.com/watch?v=' + yt) }, '▶ Trailer') : null,
    genres.map(g => h('button.chip.f.quietchip', { title: 'More ' + g, onclick: () => openGenre(type, g) }, g)));
}

async function openTitle(type, id, preview) {
  // a press that repeats (a held OK, a double click) opens the title once
  const onTop = Layer.stack[Layer.stack.length - 1];
  if (onTop && onTop.titleId === type + ':' + id) return;
  let meta = preview || { id, name: '' };
  Mine.note(meta);
  let right = null;            // what the right-hand column shows
  let episode = null;          // for series: the chosen episode
  let keepRight = false;       // the details arrived: the sources already listed stay as they are
  let failed = null;           // why the details (and a series' episodes) couldn't be loaded
  const render = () => {
    const m = meta;
    const left = h('div.left', null, m.poster ? h('img', { src: art(m.poster), alt: '' }) : null,
      innerWidth < 760 ? h('div', null, m.logo ? h('img.logo', { src: art(m.logo), alt: m.name, onerror: e => e.target.replaceWith(h('h1', null, m.name)) }) : h('h1', null, m.name), metaLine(m)) : null);
    const mid = h('div.mid', null,
      innerWidth >= 760 ? (m.logo ? h('img.logo', { src: art(m.logo), alt: m.name, onerror: e => e.target.replaceWith(h('h1', null, m.name)) }) : h('h1', null, m.name)) : null,
      innerWidth >= 760 ? metaLine(m) : null,
      Stremio.on() ? stremioLine(type, m) : mineLine(type, m),
      typeof Party !== 'undefined' && Room.s && Room.s.host ? h('div.stline', null, Party.titleButton(type, m)) : null,   // the room's vote
      h('p.desc', null, m.description || ''),
      extrasLine(type, m),
      (m.cast && m.cast.length) || (m.director && m.director.length)
        ? h('div.people', null,
          m.director && m.director.length ? h('div', null, 'Directed by ' + [].concat(m.director).slice(0, 3).join(', ')) : null,
          m.cast && m.cast.length ? h('div', null, 'With ' + m.cast.slice(0, 6).join(', ')) : null)
        : null);
    if (!(keepRight && right)) { right = h('div.rightcol'); fillRight(); }
    keepRight = false;
    return h('div.view.title', null, btn('quiet.back', 'back', 'Back', () => Layer.back()), left, mid, right);
  };
  function fillRight() {
    if (!right) return;
    right.innerHTML = '';
    if (type === 'series' && !episode) right.append(episodesPanel());
    else {
      const sid = type === 'series' ? episode.id : meta.id || id;
      const ctx = type === 'series' ? { type, season: episode.season, episode: episode.episode || episode.number } : { type };
      const label = type === 'series' ? 'S' + episode.season + ' · E' + (episode.episode || episode.number) + (episode.name || episode.title ? ' · ' + (episode.name || episode.title) : '') : null;
      if (type === 'series' && !Stremio.on()) right.append(epLine(meta, episode));
      right.append(sourcesPanel(type, sid, ctx, meta.name, label));
    }
    const f = right.querySelector('.f');
    if (f && document.activeElement && document.activeElement.closest('#layer') == null) setTimeout(() => f.focus({ preventScroll: true }), 30);
  }
  let season = null;
  function episodesPanel() {
    const vids = (meta.videos || []).filter(v => v.season != null);
    if (!vids.length) return h('div.panel', { style: { padding: '18px' } },
      failed ? h('div.empty', null, 'Couldn\'t load the episodes: ' + failed, h('div', { style: { marginTop: '12px' } }, btn('', 'refresh', 'Try again', () => { failed = null; fillRight(); load(); })))
        : meta.videos ? h('div.empty', null, 'No episodes listed.') : h('span.spinner'));
    const seasons = [...new Set(vids.map(v => v.season))].sort((a, b) => (a === 0) - (b === 0) || a - b);
    const st = Stremio.on() ? (Stremio.item(meta.id || id) || {}).state || null : Mine.state(meta.id || id);
    const upTo = st && st.video_id ? vids.find(v => String(v.id) === st.video_id) : null;   // Stremio's next or current episode
    if (season == null && upTo) season = upTo.season;
    if (season == null) season = seasons.find(s => s > 0) != null ? seasons.find(s => s > 0) : seasons[0];
    const list = h('div');
    const chips = h('div.seasons', null, seasons.map(s => h('button.chip.f' + (s === season ? '.on' : ''), {
      onclick: () => { season = s; const p = episodesPanel(); right.innerHTML = ''; right.append(p); const c = p.querySelector('.chip.on'); if (c) c.focus(); }
    }, s === 0 ? 'Specials' : 'Season ' + s)));
    const now = Date.now();
    vids.filter(v => v.season === season).sort((a, b) => (a.episode || a.number) - (b.episode || b.number)).forEach(v => {
      const aired = v.released ? new Date(v.released) : null;
      const future = aired && aired.getTime() > now;
      const here = upTo === v && st.timeOffset > 1;
      list.append(h('button.ep.f', { onclick: () => { episode = v; fillRight(); }, 'data-vid': String(v.id) },
        h('div.thumb', { style: { backgroundImage: v.thumbnail ? 'url("' + art(v.thumbnail) + '")' : '' } }),
        h('div', null,
          h('div.t', null, (v.episode || v.number) + '. ' + (v.name || v.title || 'Episode ' + (v.episode || v.number))),
          h('div.d', null, (aired ? (future ? 'Airs ' : '') + fmtDate(aired) : '') + (here && st.timeOffset > 1000 ? (aired ? '  ·  ' : '') + 'stopped at ' + clock(st.timeOffset / 1000) : '')))));
    });
    const top = upTo && !(upTo.released && Date.parse(upTo.released) > now)
      ? h('button.ep.f.cont', { onclick: () => { episode = upTo; fillRight(); } },
        h('div.thumb', { style: { backgroundImage: upTo.thumbnail ? 'url("' + art(upTo.thumbnail) + '")' : '' } }),
        h('div', null, h('div.t', null, (st.timeOffset > 1000 ? 'Continue' : 'Up next') + ' · S' + upTo.season + ' E' + (upTo.episode || upTo.number)),
          h('div.d', null, (upTo.name || upTo.title || '') + (st.timeOffset > 1000 ? '  ·  from ' + clock(st.timeOffset / 1000) : ''))))
      : null;
    const tick = seen => list.querySelectorAll('.ep').forEach(b => b.classList.toggle('seen', seen.has(b.dataset.vid)));
    if (!Stremio.on()) tick(Mine.seen(meta.id || id));
    else if (st && st.watched) Stremio.watchedIn(meta).then(tick).catch(() => null);
    return h('div.panel', null, h('h3', null, 'Episodes'), top, chips, list);
  }
  const renderer = render;
  renderer.onBack = () => {
    if (type === 'series' && episode) { episode = null; fillRight(); return true; }
    return false;
  };
  renderer.titleId = type + ':' + id;
  Layer.open(renderer);
  async function load() {
    try {
      const full = await Addons.meta(type, id);
      if (type === 'series') Eps.keep(full);
      if (!full) {
        if (type === 'series') throw new Error('the catalogue doesn\'t list this show');
        return;   // a film the catalogue doesn't know: what the poster told us stays, and its sources are there already
      }
      const sameId = (full.id || id) === (meta.id || id);
      meta = Object.assign({}, preview || {}, full);
      Mine.note(meta);
      if (Layer.stack[Layer.stack.length - 1] === renderer) {
        const L = $('#layer');
        const keep = L.scrollTop;
        // a film's sources (or an episode's) are already there, maybe open or starting: only what is around them is redrawn
        const had = document.activeElement;
        keepRight = !!(right && right.isConnected && sameId && (type !== 'series' || episode));
        const kept = keepRight;
        L.innerHTML = '';
        L.append(renderer());
        L.scrollTop = keep;
        if (kept && had && right.contains(had)) had.focus({ preventScroll: true });
        else {
          const f = L.querySelector(type === 'series' ? '.chip.on, .ep' : '.src, .btn:not(.back)') || L.querySelector('.f');
          if (f) f.focus({ preventScroll: true });
        }
      }
    } catch (e) {
      failed = e.message;
      if (type === 'series' && !episode && Layer.stack[Layer.stack.length - 1] === renderer) fillRight();
      else fail(new Error('Couldn\'t load details: ' + e.message));
    }
  }
  await load();
}

function sourcesPanel(type, id, ctx, title, label) {
  const box = h('div');             // the rows, in the order chosen
  const list = h('div', null, box);  // and anything said after them
  const count = h('span.srccount');
  const head = h('h3', null, h('span', null, label ? 'Sources · ' + label : 'Sources'), count, h('span.grow'), h('span.spinner'));
  const filters = h('div.filters');
  const bestBar = h('div.bestbar');   // one press: the best version that plays at once
  bestBar.hidden = true;
  const panel = h('div.panel', null, head, bestBar, filters, list);
  const addons = Addons.sourcesFor(type, id);
  const tctx = Object.assign({ imdb: String(id).split(':')[0] }, ctx);
  if (!addons.length) {
    head.lastChild.remove();
    list.append(h('div.empty', null,
      'No sources yet. Add a Stremio addon that provides streams, and its results for this title show up here.',
      h('div', { style: { marginTop: '14px' } }, btn('primary', 'plus', 'Add a source', () => App.setCat('sources')))));
    return panel;
  }
  const rows = [];
  let filter = 'All';
  let only = '';   // 'hdr' or 'instant': a second filter on top of the quality
  const SORTS = [['listed', 'As listed'], ['big', 'Largest first'], ['small', 'Smallest first'], ['seeds', 'Most seeded']];
  let sort = Store.get('wave.srcSort', 'listed');
  if (!SORTS.some(x => x[0] === sort)) sort = 'listed';
  const wantQ = Store.get('wave.srcQ', 'All');   // the quality picked last time, when this title has it
  let picked = false;
  const errs = [];
  let pending = addons.length;
  const bump = () => {
    pending--;
    if (pending <= 0 && head.querySelector('.spinner')) head.querySelector('.spinner').remove();
  };
  const isReady = r => r.d.instant || (!!r.d.hash && !!Activity.byHash.get(r.d.hash) && DONE.includes(Activity.byHash.get(r.d.hash).status));
  function drawFilters() {
    const at = filters.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    const qs = ['All', '4K', '1080p', '720p'].filter(q => q === 'All' || rows.some(r => r.d.q === q));
    if (!picked && wantQ !== 'All' && qs.includes(wantQ)) filter = wantQ;
    if (filter !== 'All' && !qs.includes(filter)) filter = 'All';
    filters.innerHTML = '';
    if (qs.length > 2) qs.forEach(q => filters.append(h('button.chip.f' + (q === filter ? '.on' : ''), { 'data-k': 'q' + q,
      onclick: () => { filter = q; picked = true; Store.set('wave.srcQ', q); drawFilters(); apply(); } }, q)));
    const extra = (key, text, tip, test) => {
      if (only !== key && !rows.some(test)) return;
      filters.append(h('button.chip.f' + (only === key ? '.on' : ''), { 'data-k': key, title: tip, onclick: () => { only = only === key ? '' : key; drawFilters(); apply(); } }, text));
    };
    extra('hdr', 'HDR', 'Only HDR and Dolby Vision versions', r => !!r.d.hdr && !r.d.dvOnly);
    extra('instant', 'Ready now', 'Only what your debrid service already has', isReady);
    if (rows.length > 3) filters.append(h('button.chip.f.sortchip', { 'data-k': 'sort', title: 'Change the order',
      onclick: () => { sort = SORTS[(SORTS.findIndex(x => x[0] === sort) + 1) % SORTS.length][0]; Store.set('wave.srcSort', sort); drawFilters(); order(); } },
      '⇅ ' + SORTS.find(x => x[0] === sort)[1]));
    if (at) { const b = [...filters.children].find(c => c.dataset.k === at) || filters.firstElementChild; if (b) b.focus({ preventScroll: true }); }
  }
  function apply() {
    let shown = 0;
    rows.forEach(r => {
      r.el.hidden = (filter !== 'All' && r.d.q !== filter) || (only === 'hdr' && !(r.d.hdr && !r.d.dvOnly)) || (only === 'instant' && !isReady(r));
      if (!r.el.hidden) shown++;
    });
    count.textContent = rows.length ? (shown === rows.length ? String(rows.length) : shown + ' of ' + rows.length) : '';
    drawBest();
  }
  /** The version "Play best" starts: among those shown that play at once, never a cinema recording or a Dolby-Vision-only
      copy; the quality you picked last (1080p when you never picked) first; then the order the source listed them in. */
  function best() {
    const pref = filter !== 'All' ? filter : picked ? 'All' : wantQ;
    const rank = q => (pref !== 'All' && q === pref ? 0 : q === '1080p' ? 1 : q === '4K' ? 2 : q === '720p' ? 3 : 4);
    const ok = rows.filter(r => !r.el.hidden && r.canPlay());
    return ok.sort((a, b) => rank(a.d.q) - rank(b.d.q) || a.n - b.n)[0] || null;
  }
  let bestBusy = false, bestSig = null, bestRow = null;
  /** Still on screen: the title page wasn't left (or covered by a video) while something was being fetched. */
  const here = () => panel.isConnected && panel.getClientRects().length > 0 && !document.body.classList.contains('cinema');
  function drawBest() {
    const r = bestBusy && bestRow ? bestRow : best();
    const sig = r ? r.n + '|' + bestBusy : '';
    if (sig === bestSig) return;
    bestSig = sig;
    const had = bestBar.contains(document.activeElement);
    bestBar.innerHTML = '';
    bestBar.hidden = !r;
    if (!r) { if (had) { const f = list.querySelector('.src:not([hidden])'); if (f) f.focus({ preventScroll: true }); } return; }
    const what = [r.d.q, r.d.dvOnly ? '' : r.d.dvHdr ? 'DV HDR' : r.d.hdr, r.d.size, r.d.label || r.who].filter(Boolean).join(' · ');
    const b = btn('primary', 'play', bestBusy ? 'Starting…' : 'Play best', async () => {
      if (bestBusy) return;
      bestBusy = true;
      bestRow = r;
      drawBest();
      try { await r.playNow(); } catch (e) { if (here()) fail(e); }
      bestBusy = false;
      bestRow = null;
      drawBest();
    });
    b.title = 'Plays the best version that starts at once. Pick a quality below to change what "best" means.';
    bestBar.append(b, h('span.faint', null, what));
    if (had) b.focus({ preventScroll: true });
  }
  /** Puts the rows in the chosen order. Copies that look wrong in this player (Dolby Vision alone) and cinema
      recordings always go last, whatever the order. */
  function order() {
    const junk = r => (r.d.cam ? 2 : r.d.dvOnly ? 1 : 0);
    const by = sort === 'big' ? (a, b) => b.d.mb - a.d.mb : sort === 'small' ? (a, b) => (a.d.mb || 1e12) - (b.d.mb || 1e12) : sort === 'seeds' ? (a, b) => b.d.seedN - a.d.seedN : () => 0;
    const want = rows.slice().sort((a, b) => junk(a) - junk(b) || by(a, b) || a.n - b.n);
    if (want.every((r, i) => box.children[i] === r.el)) return;
    const had = document.activeElement && box.contains(document.activeElement) ? document.activeElement : null;
    want.forEach(r => box.append(r.el));
    if (had) had.focus({ preventScroll: true });
  }

  function row(addon, s) {
    const d = describe(s);
    const badges = [];
    if (d.q) badges.push(h('span.badge' + (d.q === '4K' ? '.q4k' : ''), null, d.q));
    if (d.cam) badges.push(h('span.badge.dvwarn', { title: 'Filmed in a cinema: poor picture and sound.' }, 'CAM'));
    if (d.instant) badges.push(h('span.badge.inst', { title: 'Your debrid service already has it: it starts at once.' }, 'Ready'));
    if (d.dvOnly) badges.push(h('span.badge.dvwarn', { title: DV_ONLY_TIP }, 'DV only'));
    else if (d.hdr) badges.push(h('span.badge.hdr', null, d.dvHdr ? 'DV HDR' : d.hdr));
    if (d.remux) badges.push(h('span.badge.rm', null, 'REMUX'));
    const st = h('div.st');
    const acts = h('div.acts');
    const tech = [d.codec, d.sound, d.langs].filter(Boolean).join(' · ');
    const el = h('div.src.f' + (d.dvOnly ? '.dvo' : '') + (d.cam ? '.camrow' : ''), { tabindex: 0, role: 'button' },
      h('div.l1', null, badges, d.size ? h('span', null, d.size) : null, d.seeds ? h('span', null, '👤 ' + d.seeds) : null, tech ? h('span.tech', null, tech) : null, h('span.who', null, d.label || addon.manifest.name)),
      h('div.l2', null, d.file || '(no name)'),
      d.dvOnly ? h('div.dvnote', null, 'Colours will look purple and green: this is Dolby Vision without HDR. Pick another version.') : null,
      st, acts);
    acts.hidden = true;
    let busy = null, runs = 0;   // a torrent starting here, played directly: how it goes
    let shown = null;            // what the buttons were last drawn for
    const ep = ctx && ctx.season != null && ctx.episode != null ? { season: +ctx.season, episode: +ctx.episode } : null;
    /** A button that gets the torrent going in the app itself, then hands its link to then(r). */
    function viaTorrent(cls, ic, label, then) {
      return btn(cls, ic, label, async ev => {
        ev.stopPropagation();
        const run = ++runs;
        busy = 'Starting…';
        draw();
        try {
          Skips.remember(d.hash, tctx);
          const r = await Torrent.open(s, tctx, t => { if (run === runs) { busy = t; draw(); } }, () => run === runs);
          if (r && run === runs) await then(r);
        } catch (e) { if (run === runs) fail(e); }
        if (run === runs) { busy = null; draw(); }
      });
    }
    function direct(primary) {
      if (!Torrent.available()) return null;
      const bh = s.behaviorHints || {};
      return viaTorrent(primary ? 'primary' : '', primary ? 'play' : 'people', primary ? 'Play' : 'Play directly',
        r => Player.stream(r.url, title, tctx, r.name, { binge: bh.bingeGroup || null }));
    }
    function draw() {
      const at = acts.contains(document.activeElement) ? [...acts.querySelectorAll('.btn')].indexOf(document.activeElement) : -1;
      if (!paint() || at < 0) return;
      const b = acts.querySelectorAll('.btn');
      (b[Math.min(at, b.length - 1)] || el).focus({ preventScroll: true });
    }
    /** Draws the row's line of status and, when something about them changed, its buttons (true when it did). */
    function paint() {
      const x = d.hash ? Activity.byHash.get(d.hash) : null;
      // a pack on Real-Debrid holds the episodes that were asked for: is this one of them?
      const fit = x && ep && d.kind === 'torrent' && DONE.includes(x.status) ? Activity.fits(d.hash, ep) : null;
      st.innerHTML = '';
      if (busy) st.append(h('span', null, busy));
      else if (x) {
        st.append(h('span', null, fit === false ? 'On Real-Debrid, but without this episode yet' : statusText(x)));
        if (x.status === 'downloading' || x.status === 'compressing' || x.status === 'uploading') st.append(h('div.bar', null, h('i', { style: { width: (x.progress || 0) + '%' } })));
      }
      if (acts.hidden) { shown = null; return false; }
      const now = [!!busy, x ? x.id + ':' + x.status : '', fit, RD.hasAuth(), Room.hosting()].join('|');
      if (now === shown) return false;
      shown = now;
      acts.innerHTML = '';
      if (busy) {
        acts.append(btn('', 'back', 'Stop', ev => { ev.stopPropagation(); runs++; busy = null; draw(); }));
        return true;
      }
      const ready = x && DONE.includes(x.status) && fit !== false;
      if (d.kind === 'torrent' && !RD.hasAuth() && Torrent.available()) {
        // no Real-Debrid: straight from the people sharing it, as in Stremio
        acts.append(direct(true));
        // a room: the host's copy fills from the torrent here, and the room gets it from that as usual
        if (Room.hosting()) acts.append(viaTorrent('', 'group', 'Watch together', r => {
          const bh = s.behaviorHints || {};
          Plays.remember({ name: r.name }, tctx);
          return Room.pick({ url: r.url, name: r.name }, title, tctx, { hash: d.hash, binge: bh.bingeGroup, q: d.q });
        }));
      } else if (d.kind === 'torrent') {
        const also = direct(false);
        if (ready) {
          acts.append(btn('primary', 'play', Player.label(), async ev => { ev.stopPropagation(); try { await ensureInfo(x); Skips.remember(d.hash, tctx); await Player.playTorrent(x.info, title, undefined, tctx); } catch (e) { fail(e); } }));
          if (Host.kind === 'pc') acts.append(btn('', 'wave', 'Stream', async ev => { ev.stopPropagation(); try { await ensureInfo(x); Skips.remember(d.hash, tctx); await Player.playTorrent(x.info, title, 'stream', tctx); } catch (e) { fail(e); } }));
          if (Downloads.available()) acts.append(btn('', 'down', 'Download', async ev => { ev.stopPropagation(); try { await ensureInfo(x); Skips.remember(d.hash, tctx); await Player.playTorrent(x.info, title, 'save', tctx); } catch (e) { fail(e); } }));
          if (Room.hosting()) acts.append(btn('', 'group', 'Watch together', async ev => { ev.stopPropagation(); try { await ensureInfo(x); Skips.remember(d.hash, tctx); await Player.playTorrent(x.info, title, 'room', tctx, { hash: d.hash, q: d.q }); } catch (e) { fail(e); } }));
        } else if (!x || x.status === 'failed' || FAILED.includes(x.status) || fit === false) {
          acts.append(btn('primary', 'plus', fit === false ? 'Get this episode' : 'Add to Real-Debrid', async ev => {
            ev.stopPropagation();
            if (!RD.hasAuth()) { App.setCat('rd'); return; }
            try {
              Skips.remember(d.hash, tctx);
              const slot = await Activity.add(s, ctx);
              if (DONE.includes(slot.status)) toast('It\'s ready: Real-Debrid already had it.');
              else toast('Added. Real-Debrid is fetching it; you can keep browsing.');
            } catch (e) { fail(e); }
          }));
        } else acts.append(h('span.faint', null, 'Real-Debrid is on it. This updates by itself.'));
        if (also) acts.append(also);
      } else if (d.kind === 'url') {
        acts.append(btn('primary', 'play', 'Play', async ev => { ev.stopPropagation(); try { await Player.stream(s.url, title, tctx, (s.behaviorHints && s.behaviorHints.filename) || '', { binge: s.behaviorHints && s.behaviorHints.bingeGroup }); } catch (e) { fail(e); } }));
        if (Room.hosting()) acts.append(btn('', 'group', 'Watch together', async ev => {
          ev.stopPropagation();
          const bh = s.behaviorHints || {};
          Plays.remember({ name: bh.filename || '' }, tctx);
          try { await Room.pick({ url: s.url, name: bh.filename || '' }, title, tctx, { hash: d.hash, binge: bh.bingeGroup, q: d.q }); } catch (e) { fail(e); }
        }));
      } else acts.append(h('span.faint', null, 'This source type isn\'t supported here.'));
      return true;
    }
    el.addEventListener('click', () => {
      const open = acts.hidden;
      list.querySelectorAll('.src.open').forEach(o => { if (o !== el) { o.classList.remove('open'); const a = o.querySelector('.acts'); if (a) a.hidden = true; } });
      acts.hidden = !open;
      el.classList.toggle('open', open);
      draw();
      if (open) { const b = acts.querySelector('.btn'); if (b) b.focus({ preventScroll: true }); }
    });
    /** Whether this one plays at once (for "Play best"): a link, a torrent played directly, or one Real-Debrid has. */
    const canPlay = () => {
      if (d.cam || d.dvOnly) return false;
      if (d.kind === 'url') return !d.waits;
      if (d.kind !== 'torrent' || !d.hash) return false;
      if (!RD.hasAuth()) return Torrent.available();
      const x = Activity.byHash.get(d.hash);
      if (x && DONE.includes(x.status)) return !ep || Activity.fits(d.hash, ep) !== false || !!d.instant;
      return !!d.instant && (!x || x.status === 'failed' || FAILED.includes(x.status));
    };
    /** Plays it the quickest way there is: adds it to Real-Debrid first when the source says Real-Debrid already has it. */
    async function playNow() {
      const bh = s.behaviorHints || {};
      if (d.kind === 'url') return Player.stream(s.url, title, tctx, bh.filename || '', { binge: bh.bingeGroup });
      if (!RD.hasAuth()) {   // straight from the torrent: the row's own button shows how it's going
        if (acts.hidden) el.click();
        const b = acts.querySelector('.btn.primary');
        if (b) b.click();
        try { el.scrollIntoView({ block: 'nearest' }); } catch (e) { /* an old TV */ }
        return;
      }
      let x = Activity.byHash.get(d.hash);
      const lacks = x && ep && DONE.includes(x.status) && Activity.fits(d.hash, ep) === false;
      if (!x || lacks || x.status === 'failed' || FAILED.includes(x.status)) {
        Skips.remember(d.hash, tctx);
        x = await Activity.add(s, ctx);
        if (!here()) return;   // you went elsewhere while Real-Debrid took it in: it is in your list, and nothing starts by itself
      }
      if (!DONE.includes(x.status)) { toast('Real-Debrid is fetching it. It will be ready here in a moment.'); return; }
      await ensureInfo(x);
      if (!here()) return;
      Skips.remember(d.hash, tctx);
      await Player.playTorrent(x.info, title, undefined, tctx);
    }
    const r = { el, d, draw, n: rows.length, canPlay, playNow, who: addon.manifest.name };
    rows.push(r);
    draw();
    return el;
  }

  async function ensureInfo(x) {
    if (!x.info || !x.info.links || !x.info.links.length) x.info = await RD.call('GET', '/torrents/info/' + x.id);
  }

  const off = Activity.on(() => {
    if (!panel.isConnected && rows.length) { off(); return; }   // the page it was on is gone
    rows.forEach(r => r.draw());
    if (only === 'instant') apply();
    else drawBest();
  });
  const stop = () => off();
  const top = Layer.stack[Layer.stack.length - 1];
  if (top) { const prev = top.cleanup; top.cleanup = () => { stop(); if (prev) prev(); }; }

  Activity.known().then(() => { rows.forEach(r => r.draw()); drawBest(); });
  Addons.streams(type, id, (addon, streams, err) => {
    if (err) errs.push(addon.manifest.name + ': ' + err.message);
    const usable = streams.filter(s => s && (s.infoHash || s.url));
    usable.forEach(s => box.append(row(addon, s)));
    bump();
    drawFilters();
    order();
    apply();
    if (pending <= 0) {
      if (!rows.length) list.append(h('div.empty', null, errs.length ? 'No sources answered. ' + errs.join(' · ') : 'No sources found for this ' + (ctx.season != null ? 'episode' : 'title') + '.'));
      else if (errs.length) list.append(h('div.empty', { style: { padding: '10px 12px' } }, 'Not answering: ' + errs.join(' · ')));
    }
    if (!$('#layer').contains(document.activeElement) || document.activeElement.classList.contains('back')) {
      const first = bestBar.querySelector('.btn') || list.querySelector('.src:not([hidden])');
      if (first && rows.length === usable.length) first.focus({ preventScroll: true });
    }
  });
  return panel;
}

// ------------------------------------------------------------------ Real-Debrid: account queue

/** A readable name for a file of a torrent: the torrent's name, plus the episode when the file is one of several. */
function titleOf(t, f) {
  const base = String(t.filename || '').replace(/\.(mkv|mp4|avi|m4v|mov|ts|m2ts|wmv|webm)$/i, '');
  const ep = /S(\d{1,2})[ ._-]?E(\d{1,3})/i.exec(f.name || '');
  return ep && !/S\d{1,2}[ ._-]?E\d{1,3}/i.test(base) ? base + ' · S' + ep[1].padStart(2, '0') + 'E' + ep[2].padStart(2, '0') : base || f.name;
}

function signInView(onDone) {
  const code = h('div.code', null, h('span.spinner'));
  const note = h('div.dimtext', null, 'Getting a code…');
  const token = h('input.field.f', { type: 'password', placeholder: 'Or paste an API token', autocomplete: 'off' });
  let alive = true;
  const el = h('div.center', null, h('div.signin.panel', null,
    h('h1', null, 'Connect Real-Debrid'),
    h('div.dimtext', null, Host.lg ? 'On your phone or computer, open real-debrid.com/device where you\'re signed in to Real-Debrid, and enter this code:' : 'Open real-debrid.com/device where you\'re signed in to Real-Debrid, and enter this code:'),
    code,
    Host.lg ? null : h('div.inline', null,
      btn('primary', 'link', 'Open real-debrid.com/device', () => Host.openUrl('https://real-debrid.com/device')),
      btn('', 'copy', 'Copy code', () => Host.copy(code.textContent).then(() => toast('Code copied.'), () => toast('Couldn\'t copy.', true)))),
    h('div', { style: { margin: '14px 0 22px' } }, note),
    h('div.inline', null, token, btn('', null, 'Connect', async () => {
      if (token.value.trim().length < 10) { toast('Paste your API token from real-debrid.com/apitoken first.', true); return; }
      try { await RD.useToken(token.value); alive = false; onDone(); } catch (e) { fail(e); }
    }))));
  (async () => {
    while (alive) {
      let dev;
      try { dev = await RD.startDevice(); } catch (e) { note.textContent = 'Couldn\'t reach Real-Debrid (' + e.message + '). Retrying…'; await sleep(5000); continue; }
      code.textContent = dev.user_code;
      note.textContent = 'Waiting for you to approve it…';
      const end = Date.now() + (dev.expires_in || 600) * 1000;
      while (alive && Date.now() < end) {
        await sleep(Math.max(2, dev.interval || 5) * 1000);
        if (!alive || !document.body.contains(el)) { alive = false; return; }
        try {
          if (await RD.pollDevice(dev)) { alive = false; await RD.loadUser().catch(() => null); toast('Connected to Real-Debrid.'); onDone(); return; }
        } catch (e) { /* keep waiting */ }
      }
    }
  })();
  App.timers.push(() => { alive = false; });
  return el;
}

function viewRD() {
  const v = h('div.view');
  if (!RD.hasAuth()) { v.append(signInView(() => App.setCat('rd', { force: true }))); return v; }
  const sub = h('div.sub', null, ' ');
  const magnet = h('input.field.f', { placeholder: 'Paste a magnet link to add it', autocomplete: 'off', spellcheck: false });
  const list = h('div.list', null, h('div.empty', null, h('span.spinner')));
  // a long list gets a box to find things in it, and a line saying how much is there
  const find = h('input.field.f', { placeholder: 'Find in your Real-Debrid', autocomplete: 'off', spellcheck: false });
  const tally = h('span.faint.rdtally');
  // the order of the list: as Real-Debrid gives it (newest first), by name, or the biggest first
  const SORTS = [['new', 'Newest first'], ['name', 'By name'], ['big', 'Largest first']];
  let order = Store.get('wave.rdSort', 'new');
  if (!SORTS.some(x => x[0] === order)) order = 'new';
  const sortWord = () => SORTS.find(x => x[0] === order)[1];
  const sortBtn = h('button.chip.f.rdsort', { title: 'Change the order of the list', onclick: () => {
    order = SORTS[(SORTS.findIndex(x => x[0] === order) + 1) % SORTS.length][0];
    Store.set('wave.rdSort', order);
    sortBtn.textContent = sortWord();
    sorted(all).forEach(t => { const e = list.querySelector('.item[data-tid="' + t.id + '"]'); if (e) list.append(e); });
  } }, sortWord());
  const sorted = ts => {
    const a = ts.slice();
    if (a.length < 8) return a;   // a short list has no sort button: it stays in Real-Debrid's own order
    if (order === 'name') a.sort((x, y) => String(x.filename || '').localeCompare(String(y.filename || ''), undefined, { numeric: true, sensitivity: 'base' }));
    else if (order === 'big') a.sort((x, y) => (y.bytes || 0) - (x.bytes || 0));
    return a;
  };
  const findRow = h('div.inline.rdfind', { hidden: true }, find, tally, sortBtn);
  const none = h('div.empty', { hidden: true }, 'Nothing here matches that.');
  const page = h('div.page', null, h('h1', null, 'Real-Debrid'), sub,
    h('div.inline', null, magnet, btn('primary', 'plus', 'Add', addMagnet)), findRow, list, none);
  v.append(page);
  magnet.addEventListener('keydown', e => { if (e.key === 'Enter') addMagnet(); });
  let all = [];
  /** Shows the rows whose name has every word typed (dots and dashes in names count as spaces). */
  function sift() {
    const words = find.value.toLowerCase().split(/[\s._-]+/).filter(Boolean);
    let shown = 0, bytes = 0;
    all.forEach(t => {
      const e = list.querySelector('.item[data-tid="' + t.id + '"]');
      const name = String(t.filename || '').toLowerCase();
      const hit = !words.length || words.every(w => name.includes(w));
      if (e) e.hidden = !hit;
      if (hit) { shown++; bytes += t.bytes || 0; }
    });
    findRow.hidden = all.length < 8 && !find.value;
    none.hidden = !(all.length && !shown);
    tally.textContent = (words.length ? shown + ' of ' + all.length : all.length + (all.length === 200 ? ' newest' : '') + ' items') + ' · ' + fmtBytes(bytes);
  }
  find.addEventListener('input', sift);
  find.addEventListener('keydown', e => { if (e.key === 'Escape' && find.value) { e.stopPropagation(); find.value = ''; sift(); } });

  async function addMagnet() {
    const m = magnet.value.trim();
    if (!/^magnet:\?/i.test(m)) { toast('That doesn\'t look like a magnet link.', true); return; }
    try {
      await Activity.add({ url: m }, {});
      magnet.value = '';
      toast('Added to Real-Debrid.');
      load();
    } catch (e) { fail(e); }
  }

  RD.loadUser().then(u => {
    const until = u.expiration ? new Date(u.expiration) : null;
    sub.textContent = (u.username || '') + (u.type === 'premium' ? ' · premium' + (until ? ' until ' + fmtDate(until) : '') : ' · free account (adding torrents needs premium)');
  }).catch(e => {
    if (e.status === 401 && !RD.hasAuth()) { App.setCat('rd', { force: true }); return; }
    sub.textContent = e.message;
  });

  let open = null;
  async function load() {
    let ts;
    try { ts = (await RD.call('GET', '/torrents?limit=200')) || []; } catch (e) {
      all = []; sift();
      list.innerHTML = '';
      list.append(h('div.empty', null, e.message, h('div', { style: { marginTop: '12px' } }, btn('', 'refresh', 'Try again', load))));
      return;
    }
    if (!v.isConnected) return;   // the view was left while Real-Debrid answered: no list to draw, nothing to keep asking
    Activity.take(ts, 200);
    const keep = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.tid : null;
    // rows that haven't changed stay as they are (an open one keeps its buttons and focus); only the rest are rebuilt
    const old = new Map();
    list.querySelectorAll('.item[data-tid]').forEach(e => old.set(e.dataset.tid, e));
    const rows = sorted(ts).map(t => { const e = old.get(t.id); return e && e.dataset.sig === sig(t) ? e : item(t); });
    Array.from(list.children).forEach(c => { if (!rows.includes(c)) c.remove(); });
    rows.forEach((r, i) => { if (list.children[i] !== r) list.insertBefore(r, list.children[i] || null); });
    if (!ts.length) list.append(h('div.empty', null, 'Nothing on your Real-Debrid yet. Find something under Movies or Series, or paste a magnet link above.'));
    all = ts;
    sift();
    if (keep && !list.contains(document.activeElement)) { const e = list.querySelector('[data-tid="' + keep + '"]'); if (e) e.focus({ preventScroll: true }); }
    const busy = ts.some(t => !DONE.includes(t.status) && !FAILED.includes(t.status));
    if (busy && !timer) { timer = setInterval(load, 5000); App.timers.push(timer); }
    if (!busy && timer) { clearInterval(timer); timer = null; }
  }
  let timer = null;
  const sig = t => [t.status, t.progress, t.speed, t.filename, t.bytes, t.added].join('|');

  function item(t) {
    const done = DONE.includes(t.status);
    const failed = FAILED.includes(t.status);
    const el = h('div.item.f' + (open === t.id ? '.open' : ''), { 'data-tid': t.id, tabindex: 0, role: 'button' },
      h('div', { style: { minWidth: 0 } }, h('div.name', null, t.filename || t.id),
        h('div.sub', null, h('span', null, fmtBytes(t.bytes)), h('span', null, fmtDate(t.added)), done ? null : h('span', { style: { color: failed ? 'var(--bad)' : 'var(--accent)' } }, statusText({ status: t.status, progress: t.progress, speed: t.speed })))),
      h('div.side', null, done ? 'Ready' : failed ? 'Failed' : (t.progress || 0) + '%'),
      !done && !failed ? h('div.bar', null, h('i', { style: { width: (t.progress || 0) + '%' } })) : null);
    el.dataset.sig = sig(t);
    const acts = h('div.acts');
    if (open === t.id) { el.append(acts); show(false); }
    el.addEventListener('click', () => {
      if (open === t.id) { open = null; acts.remove(); el.classList.remove('open'); return; }
      list.querySelectorAll('.item.open').forEach(o => { o.classList.remove('open'); const a = o.querySelector('.acts'); if (a) a.remove(); });
      open = t.id;
      el.classList.add('open');
      el.append(acts);
      show(true);
    });
    async function show(focus) {
      acts.innerHTML = '';
      acts.append(h('span.spinner'));
      let info = null;
      try { info = await RD.call('GET', '/torrents/info/' + t.id); } catch (e) { /* show what we can */ }
      if (open !== t.id || !el.isConnected) return;   // closed, or the row was rebuilt, while this loaded
      acts.innerHTML = '';
      if (done && info) {
        const files = torrentFiles(info).filter(f => isVideo(f.name) || torrentFiles(info).length === 1);
        files.slice(0, 40).forEach(f => {
          acts.append(h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center', width: '100%', flexWrap: 'wrap' } },
            h('span', { style: { flex: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--dim)', fontSize: '13px' } }, f.name + (f.bytes ? '  ·  ' + fmtBytes(f.bytes) : '')),
            btn('primary', 'play', Player.label(), async ev => { ev.stopPropagation(); try { await Player.play(f, titleOf(t, f), Skips.forFile(Skips.forHash(t.hash), f.name, files.length > 1)); } catch (e) { fail(e); } }),
            Host.kind === 'pc' ? btn('', 'wave', 'Stream', async ev => { ev.stopPropagation(); try { await Player.streamFile(f, titleOf(t, f), Skips.forFile(Skips.forHash(t.hash), f.name, files.length > 1)); } catch (e) { fail(e); } }) : null,
            Downloads.available() ? btn('', 'down', 'Download', async ev => { ev.stopPropagation(); try { await Downloads.start(f, titleOf(t, f), Skips.forFile(Skips.forHash(t.hash), f.name, files.length > 1)); } catch (e) { fail(e); } }) : null));
        });
      } else if (info && info.status === 'waiting_files_selection') {
        acts.append(btn('primary', null, 'Fetch all video files', async ev => {
          ev.stopPropagation();
          try { await RD.call('POST', '/torrents/selectFiles/' + t.id, { files: pickFiles(info, null, {}).join(',') }); load(); } catch (e) { fail(e); }
        }));
      } else if (!done) acts.append(h('span.faint', null, statusText({ status: t.status, progress: t.progress, speed: t.speed })));
      acts.append(btn('danger', 'trash', 'Delete', async ev => {
        ev.stopPropagation();
        if (!await confirmBox('Delete from Real-Debrid?', '"' + (t.filename || t.id) + '" will be removed from your Real-Debrid account. Files already on your devices stay.', 'Delete', true)) return;
        try {
          await RD.call('DELETE', '/torrents/delete/' + t.id);
          // its sources say "Add to Real-Debrid" again, not "Ready"
          for (const [k, x] of Activity.byHash) if (x.id === t.id) Activity.byHash.delete(k);
          open = null; toast('Deleted.'); Activity.rdListAt = 0; Activity.emit(); load();
        } catch (e) { fail(e); }
      }));
      const b = focus && acts.querySelector('.btn');
      if (b) b.focus({ preventScroll: true });
    }
    return el;
  }
  load();
  return v;
}

// ------------------------------------------------------------------ downloads

function viewDownloads() {
  const v = h('div.view');
  const pc = Host.kind === 'pc';
  const sub = h('div.sub', null, ' ');
  const tools = h('div.inline', { style: { gap: '10px', flexWrap: 'wrap', marginBottom: '18px' } });
  const list = h('div.list', null, h('div.empty', null, h('span.spinner')));
  v.append(h('div.page', null, h('h1', null, 'Downloads'), sub, tools, list));
  if (pc) {
    tools.append(
      btn('', 'folder', 'Change folder', async () => { try { const r = await Host.pc('changedir'); if (r.dir) toast('Downloads now go to ' + r.dir + '.'); Downloads.poke(); } catch (e) { fail(e); } }),
      btn('', 'folder', 'Open folder', () => Host.pc('opendir').catch(fail)));
  }
  // several at once: one press pauses them all (the connection is wanted for something else) or carries them all on
  let current = [];
  const each = (what, pick) => async () => {
    // on a phone they come down one after another: the ones still waiting are paused first, or each would start as the one before it stops
    const todo = current.filter(pick).sort((a, b) => (b.speed > 0 ? 0 : 1) - (a.speed > 0 ? 0 : 1));
    // one that can't (its link has gone) doesn't hold the others up: it is said once, at the end
    let wrong = null;
    for (const it of todo) { try { await Downloads.act(what, it); } catch (e) { wrong = wrong || e; } }
    if (wrong) fail(wrong);
    Downloads.poke();
  };
  const going = x => x.state === 'downloading';
  const held = x => x.state === 'paused' && x.canResume && (pc || !!x.link);   // (a phone's download carries on from its Real-Debrid link)
  const pauseAll = btn('', 'pause', 'Pause all', each('pause', going));
  const resumeAll = btn('', 'down', 'Resume all', each('resume', held));
  const tally = h('span.faint.dltally');
  pauseAll.hidden = resumeAll.hidden = true;
  tools.append(pauseAll, resumeAll, tally);
  /** What is going on in all: how many, how fast, how long still; or how much is here. */
  function totals(items) {
    current = items;
    const live = items.filter(going);
    const was = document.activeElement;
    pauseAll.hidden = live.length < 2;
    resumeAll.hidden = items.filter(held).length < 2;
    if ((was === pauseAll && pauseAll.hidden) || (was === resumeAll && resumeAll.hidden)) {   // the button that was pressed has gone: the other one, or the list
      const to = !resumeAll.hidden ? resumeAll : !pauseAll.hidden ? pauseAll : list.querySelector('.item');
      if (to) to.focus({ preventScroll: true });
    }
    const speed = live.reduce((a, x) => a + (x.speed > 0 ? x.speed : 0), 0);
    const left = live.reduce((a, x) => a + Math.max(0, (x.want || 0) - (x.have || 0)), 0);
    const here = items.reduce((a, x) => a + (x.state === 'done' ? x.want || 0 : x.have || 0), 0);
    tally.textContent = !items.length ? '' : live.length > 1
      ? live.length + ' downloading' + (speed > 0 ? '  ·  ' + fmtSpeed(speed) + (left > 0 ? '  ·  ' + eta(left / speed) + ' left in all' : '') : '')
      : items.length > 1 ? items.length + ' items  ·  ' + fmtBytes(here) + ' here' : '';
  }
  let open = null;
  const rows = new Map();

  function stateLine(it) {
    const bits = [];
    if (it.part) bits.push(h('span', null, it.part));
    if (it.state === 'downloading') {
      bits.push(h('span', { style: { color: 'var(--accent)' } }, fmtBytes(it.have) + ' of ' + fmtBytes(it.want)));
      if (it.speed > 0) bits.push(h('span', null, fmtSpeed(it.speed)));
      if (it.game) bits.push(h('span', { title: 'Game mode: slowed while ' + it.game + ' runs (Settings → Downloads)' }, 'game mode'));
      if (it.eta > 0) bits.push(h('span', null, eta(it.eta) + ' left'));
      if (it.waiting) bits.push(h('span', null, 'plays once the start is in'));
      if (it.message && !(it.speed > 0)) bits.push(h('span', null, it.message));
    } else if (it.state === 'done') bits.push(h('span', null, fmtBytes(it.want)), it.resume > 30 ? h('span', null, 'watched to ' + clock(it.resume)) : null);
    else if (it.state === 'error') bits.push(h('span', { style: { color: 'var(--bad)' } }, 'Stopped: ' + (it.message || 'the download failed')));
    else bits.push(h('span', null, 'Paused at ' + Math.floor(it.pct) + '%'), h('span', null, fmtBytes(it.have) + ' of ' + fmtBytes(it.want)));
    return bits;
  }

  function row(it) {
    const key = it.path || it.id;
    const name = h('div.name');
    const subl = h('div.sub');
    const side = h('div.side');
    const bar = h('div.bar', null, h('i'));
    const acts = h('div.acts');
    const el = h('div.item.f.dlitem', { tabindex: 0, role: 'button' }, h('div', { style: { minWidth: 0 } }, name, subl), side, bar, acts);
    acts.hidden = true;
    const r = { el, acts, draw, it };
    el.addEventListener('click', () => {
      open = open === key ? null : key;
      rows.forEach((x, k) => { x.el.classList.toggle('open', k === open); x.acts.hidden = k !== open; if (k === open) x.draw(x.it, true); });
      if (open === key) { const b = acts.querySelector('.btn'); if (b) b.focus({ preventScroll: true }); }
    });
    el.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === el) { e.preventDefault(); el.click(); } });
    function draw(x, force) {
      r.it = x;
      name.textContent = x.title || x.name;
      name.title = x.name;
      subl.innerHTML = '';
      if (x.title && x.title !== x.name) subl.append(h('span.faint', { style: { maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, x.name));
      subl.append(...stateLine(x).filter(Boolean));
      side.textContent = x.state === 'done' ? (x.media ? 'Ready' : 'Done') : Math.floor(x.pct) + '%';
      side.style.color = x.state === 'done' ? 'var(--good)' : x.state === 'error' ? 'var(--bad)' : '';
      bar.hidden = x.state === 'done';
      bar.firstChild.style.width = Math.max(0, Math.min(100, x.pct)) + '%';
      el.classList.toggle('live', x.state === 'downloading');
      const sig = [x.state, x.ready, x.canResume, x.media, x.resume > 30].join();
      if (acts.hidden || (!force && acts.dataset.sig === sig)) return;
      acts.dataset.sig = sig;
      const focusIdx = [...acts.querySelectorAll('.btn')].indexOf(document.activeElement);
      acts.innerHTML = '';
      const go = (what, confirm) => async ev => {
        ev.stopPropagation();
        try {
          if (confirm && !await confirmBox('Delete "' + (x.title || x.name) + '"?', 'It\'s removed from ' + Downloads.where() + '. It stays on your Real-Debrid, so you can download it again.', 'Delete', true)) return;
          await Downloads.act(what, r.it);
        } catch (e) { fail(e); }
      };
      if (x.media && (x.state === 'done' || x.ready)) acts.append(btn('primary', 'play', x.resume > 30 && x.state === 'done' ? 'Continue' : 'Play', go('play')));
      else if (x.media && x.state === 'downloading') acts.append(btn('primary', 'play', 'Play when ready', go('play')));
      if (x.state === 'downloading') acts.append(btn('', 'pause', 'Pause', go('pause')));
      if (x.canResume) acts.append(btn(x.media && x.state !== 'done' ? '' : 'primary', 'down', x.state === 'error' ? 'Try again' : 'Resume', go('resume')));
      if ((pc || Host.kind === 'android') && x.media && Room.hosting() && x.state !== 'error') acts.append(btn('', 'group', 'Watch together', async ev => {
        ev.stopPropagation();
        try {
          if (x.state === 'paused' && x.canResume) await Host.pc('resume', { path: x.path });
          await Room.pick({ path: x.path, name: x.name, size: x.bytes }, x.title || x.name, Plays.find(x.link, x.name));
        } catch (e) { fail(e); }
      }));
      if (pc) acts.append(btn('', 'folder', 'Show in folder', go('reveal')));
      acts.append(btn('danger', 'trash', 'Delete', go('delete', true)));
      const again = acts.querySelectorAll('.btn')[focusIdx];
      if (again) again.focus({ preventScroll: true });
    }
    draw(it);
    return r;
  }

  function render(d) {
    const items = (d && d.items) || [];
    if (pc) sub.textContent = 'Saving to ' + d.dir + (d.free >= 0 ? '  ·  ' + fmtBytes(d.free) + ' free' : '') + (d.downloader === false ? '  ·  the downloader isn\'t running' : '');
    else sub.textContent = items.length ? 'On your ' + device() + ', in Movies › RD Wave.' : '';
    const seen = new Set();
    totals(items);
    if (!items.length) {
      list.innerHTML = '';
      rows.clear();
      list.append(h('div.empty', null, 'Nothing downloaded yet. Pick Download on a file in Real-Debrid, or on a source for a film or episode, and it lands here' +
        (pc ? ' (and in your download folder), ready to watch without the internet.' : ', ready to watch offline.')));
      return;
    }
    if (list.querySelector('.empty')) list.innerHTML = '';
    items.forEach((it, i) => {
      const key = it.path || it.id;
      seen.add(key);
      let r = rows.get(key);
      if (!r) { r = row(it); rows.set(key, r); }
      else r.draw(it);
      if (list.children[i] !== r.el) list.insertBefore(r.el, list.children[i] || null);
    });
    rows.forEach((r, k) => { if (!seen.has(k)) { r.el.remove(); rows.delete(k); } });
  }

  const off = Downloads.on(render);
  const t = setInterval(() => { if (!v.isConnected) { clearInterval(t); off(); return; } Downloads.load().catch(() => null); }, 2000);
  Downloads.load().catch(e => { list.innerHTML = ''; list.append(h('div.empty', null, e.message)); });
  return v;
}

function eta(s) {
  if (s >= 3600) return Math.floor(s / 3600) + ' h ' + Math.floor(s % 3600 / 60) + ' min';
  if (s >= 60) return Math.ceil(s / 60) + ' min';
  return Math.max(1, Math.round(s)) + ' s';
}
function clock(s) {
  s = Math.floor(s);
  const hh = Math.floor(s / 3600), mm = Math.floor(s % 3600 / 60), ss = s % 60;
  return (hh ? hh + ':' + String(mm).padStart(2, '0') : mm) + ':' + String(ss).padStart(2, '0');
}

// ------------------------------------------------------------------ sources (Stremio addons)

/** The plain Torrentio add-on, offered on the Sources page while no sources have been added. */
const TORRENTIO_URL = 'https://torrentio.strem.fun/manifest.json';

/** Asks one source for the streams of a title everyone has (the first of the catalogue's popular films, or series
    for a source that only does those), and says how that went. Whether a source answers at all is the first thing
    to know when a title shows no sources. */
async function testSource(a) {
  const m = a.manifest;
  // two titles: the newest hit can simply have nothing yet for a source that only lists what a debrid service holds
  const pick = async type => (await Addons.catalog(type, 'top', {})).filter(x => x && /^tt\d+$/.test(x.id || '')).slice(0, 2)
    .map(t => ({ type, id: type === 'series' ? t.id + ':1:1' : t.id, name: (t.name || 'a popular title') + (type === 'series' ? ', season 1 episode 1' : '') }))
    .filter(t => addonServes(m, 'stream', t.type, t.id));
  let titles = [];
  try { titles = await pick('movie'); if (!titles.length) titles = await pick('series'); }
  catch (e) { return { ok: false, text: 'The catalogue didn\'t answer, so there was no title to ask it about. Try again in a moment.' }; }
  if (!titles.length) return { ok: false, text: 'It doesn\'t offer streams for films or series.' };
  let said = null, first = '';
  const none = [];
  for (const t of titles) {
    const t0 = Date.now();
    let r = null;
    try {
      // as long as a title's own page waits for it (half a minute a try), so "slow" isn't called "down"
      r = await Promise.race([Host.json(a.base + '/stream/' + t.type + '/' + enc(t.id) + '.json', { wait: 30000 }),
        new Promise((ok, no) => setTimeout(() => no(new Error('no answer in 35 seconds')), 35000))]);
    } catch (e) {
      if (said) return said;   // it did answer, for the title before: that is what there is to say
      const why = String(e.message || e).replace(/https?:\/\/\S+/g, 'its address');   // (its address can hold a key: never shown)
      return { ok: false, text: 'It didn\'t answer (' + why + '). It may be down, or blocked on this network.' };
    }
    const sec = (Date.now() - t0) / 1000, s = sec.toFixed(1), n = (r && r.streams && r.streams.length) || 0;
    if (n) return { ok: true, text: (sec >= 15 ? 'It answered, but slowly: ' + s + ' s, with ' : 'It answered in ' + s + ' s with ') + n + (n === 1 ? ' stream' : ' streams') + ' for ' + t.name + '.' };
    none.push(t.name);   // (only the titles it did answer for are named)
    said = { ok: false, text: 'It answered in ' + (first || s) + ' s, but with no streams for ' + none.join(' or ') + '. Its own settings (a debrid key, which providers are on) may need a look.' };
    first = first || s;
  }
  return said;
}

function viewSources() {
  const field = h('input.field.f', { placeholder: 'https://…/manifest.json  or  stremio://…', autocomplete: 'off', spellcheck: false });
  const list = h('div.list');
  function draw() {
    list.innerHTML = '';
    list.append(h('div.item', { style: { cursor: 'default' } },
      h('div', { style: { display: 'flex', gap: '14px', alignItems: 'center', minWidth: 0 } },
        h('div.addon-logo', { style: { display: 'grid', placeItems: 'center' }, html: icon('film') }),
        h('div', { style: { minWidth: 0 } }, h('div.name', null, 'Cinemeta'), h('div.sub', null, 'Built in · posters, details and episode lists'))),
      h('div.side', null, 'Catalogue')));
    if (!Addons.list.length) {
      // only while there are none: one press adds plain Torrentio (nothing is added without it)
      const quick = btn('primary', 'plus', 'Add Torrentio', async () => {
        if (quick.disabled) return;
        quick.disabled = true;
        quick.querySelector('span').textContent = 'Adding Torrentio…';
        try {
          const a = await Addons.install(TORRENTIO_URL);
          toast('Added ' + (a.manifest.name || 'Torrentio') + '.');
          draw();
        } catch (e) {
          quick.disabled = false;
          quick.querySelector('span').textContent = 'Add Torrentio';
          fail(e);
        }
      });
      list.append(h('div.empty', null,
        h('div', null, 'No stream sources yet. Add Torrentio, or in Stremio open Addons, find one that provides streams, and use its "Copy link" (or share) option. Paste that link above.'),
        h('div.inline', { style: { marginTop: '16px' } }, quick)));
    }
    Addons.list.forEach(a => {
      const m = a.manifest;
      const said = h('div.sub.srctest', { hidden: true });
      let testing = false;   // (not the button's own "disabled": that would drop the focus it has)
      const test = btn('', 'refresh', 'Test', async () => {
        if (testing) return;
        testing = true;
        said.hidden = false; said.className = 'sub srctest'; said.textContent = 'Asking it…';
        let r;
        try { r = await testSource(a); } catch (e) { r = { ok: false, text: 'The test couldn\'t be run: ' + e.message }; }
        testing = false;
        if (!said.isConnected) return;
        said.textContent = r.text;
        said.classList.add(r.ok ? 'good' : 'bad');
      });
      list.append(h('div.item.srcrow', { style: { cursor: 'default' } },
        h('div', { style: { display: 'flex', gap: '14px', alignItems: 'center', minWidth: 0 } },
          m.logo ? h('img.addon-logo', { src: m.logo, alt: '', onerror: e => { e.target.style.visibility = 'hidden'; } }) : h('div.addon-logo'),
          h('div', { style: { minWidth: 0 } }, h('div.name', null, (m.name || m.id) + (m.version ? '  ' : ''), m.version ? h('span.faint', null, 'v' + m.version) : null),
            h('div.sub', null, m.description ? String(m.description).slice(0, 140) : new URL(a.url).host), said)),
        h('div.inline.srcacts', { style: { flexShrink: 0 } }, test,
          btn('danger', 'trash', 'Remove', async () => {
            if (!await confirmBox('Remove this source?', (m.name || m.id) + ' will stop being asked for streams.', 'Remove', true)) return;
            Addons.remove(a.url);
            draw();
          }))));
    });
  }
  async function add() {
    const v = field.value.trim();
    if (!v) { field.focus(); return; }
    try {
      const a = await Addons.install(v);
      field.value = '';
      toast('Added ' + (a.manifest.name || 'the source') + '.');
      draw();
    } catch (e) { fail(e); }
  }
  field.addEventListener('keydown', e => { if (e.key === 'Enter') add(); });
  draw();
  return h('div.view', null, h('div.page', null,
    h('h1', null, 'Sources'),
    h('div.sub', null, 'Sources are Stremio addons that find streams for a title. RD Wave asks each one when you open a film or an episode, and sends the one you pick to Real-Debrid. Nothing is preinstalled; add the addons you already use.'),
    h('div.inline', null, field, btn('primary', 'plus', 'Add', add)), list));
}

// ------------------------------------------------------------------ settings

/** Which player "Play" uses: the built-in one (libVLC) or the separate VLC app. */
function playerChoice() {
  const row = h('div.seg', { style: { marginTop: '12px' } });
  const opts = [['builtin', 'Built-in player'], ['vlc', Host.kind === 'android' ? 'VLC app' : 'VLC']];
  function draw(cur) {
    row.innerHTML = '';
    opts.forEach(([id, label]) => row.append(h('button.chip.f' + (cur === id ? '.on' : ''), {
      onclick: async () => {
        try {
          if (Host.kind === 'pc') await Host.pc('prefs', { player: id });
          Store.set('wave.player', id);
          draw(id);
        } catch (e) { fail(e); }
      }
    }, label)));
  }
  if (Host.kind === 'pc') Host.pc('prefs').then(r => draw(r.player || 'builtin')).catch(() => draw('builtin'));
  else draw(Store.get('wave.player', 'builtin'));
  return Host.kind === 'web' ? null : row;
}

/** Where the PC keeps downloads. */
function folderSection() {
  const line = h('div.dimtext', null, '…');
  const draw = () => Host.pc('state').then(st => { line.textContent = st.dir + (st.free >= 0 ? '  ·  ' + fmtBytes(st.free) + ' free' : ''); }).catch(e => { line.textContent = e.message; });
  draw();
  return h('div.section', null, h('h3', null, 'Downloads'), line,
    h('div.inline', { style: { marginTop: '12px', gap: '10px' } },
      btn('', 'folder', 'Change folder', async () => { try { const r = await Host.pc('changedir'); if (r.dir) { toast('Downloads now go to ' + r.dir + '.'); draw(); } } catch (e) { fail(e); } }),
      btn('', 'folder', 'Open folder', () => Host.pc('opendir').catch(fail))),
    autoDeleteRow({ marginTop: '14px' }));
}

/** Delete after watching: the PC sends a watched download to the Recycle Bin, the phone deletes it. */
function autoDeleteRow(style) {
  return h('div.inline', { style: Object.assign({ gap: '14px' }, style || {}) }, toggle('autoDelete', v => {
    if (Host.kind === 'pc') Host.pc('prefs', { autoDelete: v ? '1' : '0' }).catch(() => null);
    else if (Host.android && Host.android.autoDelete) Host.android.autoDelete(!!v);
  }),
    h('span.dimtext', null, "Delete after watching: once you finish a download in RD Wave's player (to the end, or into the credits), it's deleted" +
      (Host.kind === 'pc' ? ', to the Recycle Bin when it fits there.' : ' from your ' + device() + '.')));
}

/** An On/Off chip bound to a setting. */
function toggle(key, onChange) {
  const b = h('button.chip.f' + (Settings[key] !== false ? '.on' : ''), {
    onclick: () => {
      Settings[key] = Settings[key] === false;
      saveSettings();
      b.classList.toggle('on', Settings[key]);
      b.textContent = Settings[key] ? 'On' : 'Off';
      if (onChange) onChange(Settings[key]);
    }
  }, Settings[key] !== false ? 'On' : 'Off');
  return b;
}

function sfxVolume() {
  const r = h('input.range', { type: 'range', min: '0', max: '100', value: String(Math.round((Settings.sfxVolume != null ? Settings.sfxVolume : 0.7) * 100)), 'aria-label': 'Soundboard volume' });
  r.addEventListener('input', () => { Settings.sfxVolume = r.value / 100; });
  r.addEventListener('change', () => { saveSettings(); if (typeof Sfx !== 'undefined') Sfx.play('bell'); });
  return r;
}

/** Settings → Watch together: how much of this device's upload helping others in a room may use. */
function shareCap() {
  const v = () => Math.max(30, Math.min(100, Number(Settings.shareCap) || 70));
  const out = h('b', null, v() + '%');
  const r = h('input.range', { type: 'range', min: '30', max: '100', step: '5', value: String(v()), 'aria-label': 'Upload limit for helping others' });
  r.addEventListener('input', () => { Settings.shareCap = Number(r.value); out.textContent = r.value + '%'; });
  r.addEventListener('change', () => saveSettings());
  return h('div.inline', { style: { gap: '14px' } }, r, out);
}

/** Settings → Voice chat: which microphone and which speakers or headphones, each with a quick test. */
function voiceDevices() {
  const box = h('div.vdev');
  let stopProbe = null, drawing = false;
  const nice = l => String(l || '').replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '').replace(/^Communications - /, 'Calls: ') || 'Unnamed device';
  const chips = (list, cur, onPick) => {
    const row = h('div.vdev-list');
    const draw = () => {
      row.innerHTML = '';
      const now = cur();
      [{ deviceId: '', label: 'System default' }].concat(list).forEach(d =>
        row.append(h('button.chip.f' + (now === d.deviceId ? '.on' : ''), { title: d.deviceId ? nice(d.label) : 'Whatever Windows or Android uses now', onclick: async () => { await onPick(d.deviceId); draw(); } }, d.deviceId ? nice(d.label) : d.label)));
    };
    draw();
    return row;
  };
  const draw = async () => {
    if (drawing) return;
    drawing = true;
    let d = { mics: [], speakers: [], named: true };
    try { d = await Voice.devices(); } catch (e) { /* no list */ }
    drawing = false;
    if (stopProbe) { stopProbe(); stopProbe = null; }
    box.innerHTML = '';
    // microphone
    const meter = h('div.vmeter', null, h('i'));
    meter.hidden = true;
    const testLabel = h('span', null, 'Test microphone');
    const test = h('button.btn.f', { html: icon('mic') }, testLabel);
    test.onclick = async () => {
      if (stopProbe) { stopProbe(); return; }
      try {
        testLabel.textContent = 'Say something… (stop)';
        meter.hidden = false;
        stopProbe = await Voice.probe(Voice.micId(), rms => {
          if (rms < 0 || !meter.isConnected) { meter.hidden = true; testLabel.textContent = 'Test microphone'; stopProbe = null; return; }
          meter.firstChild.style.width = Math.min(100, Math.sqrt(rms / 0.1) * 100) + '%';
          meter.classList.toggle('loud', rms > Voice.gate());
        });
      } catch (e) { testLabel.textContent = 'Test microphone'; meter.hidden = true; toast('The microphone didn\'t start' + (e && e.message ? ': ' + e.message : '.'), true); }
    };
    const missingMic = Voice.micId() && d.named && !d.mics.some(m => m.deviceId === Voice.micId());
    box.append(h('div.dimtext', null, h('b', null, 'Microphone'), missingMic ? ' · the one you picked isn\'t connected, so the default is used until it\'s back.' : Voice.on ? ' · a change takes over at once.' : ''),
      chips(d.mics, () => Voice.micId(), async id => { if (stopProbe) stopProbe(); await Voice.setMic(id); }),
      h('div.inline.vdev-test', null, test, meter));
    // speakers
    if (Voice.canPickSpeaker()) {
      const play = h('button.btn.f', { html: icon('broadcast') + '<span>Play a test sound</span>', onclick: () => Voice.testSpeaker().catch(e => toast('The test sound didn\'t play: ' + (e && e.message ? e.message : 'unknown'), true)) });
      const missingOut = Voice.speakerId() && d.named && !d.speakers.some(m => m.deviceId === Voice.speakerId());
      box.append(h('div.dimtext', { style: { marginTop: '16px' } }, h('b', null, 'Voices play on'), missingOut ? ' · the one you picked isn\'t connected, so the default is used until it\'s back.' : ' · only the others\' voices: the film and menu sounds stay where they are.'),
        chips(d.speakers, () => Voice.speakerId(), id => Voice.setSpeaker(id)),
        h('div.inline.vdev-test', null, play));
    }
    else box.append(h('div.dimtext', { style: { marginTop: '14px' } }, h('b', null, 'Voices play on'), ' · wherever this ' + device() + '\'s sound goes now' + (Nav.tv ? '.' : ': its speaker, headphones or Bluetooth.')));
    if (!d.named) {
      box.append(h('div.inline', { style: { gap: '12px', marginTop: '12px' } },
        h('span.dimtext', null, 'Device names show once RD Wave may use the microphone.'),
        btn('', 'mic', 'Show my devices', async () => {
          try { const st = await Voice.openMic(''); st.getTracks().forEach(t => t.stop()); }
          catch (e) { toast(e && e.name === 'NotAllowedError' ? 'RD Wave isn\'t allowed to use the microphone. Allow it in your system\'s privacy settings.' : 'No microphone found.', true); }
          draw();
        })));
    }
  };
  draw();
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    const changed = () => { if (!box.isConnected) { navigator.mediaDevices.removeEventListener('devicechange', changed); return; } draw(); };
    navigator.mediaDevices.addEventListener('devicechange', changed);
  }
  return box;
}

/** Settings → Voice chat: push-to-talk or an open mic, the key, how loud counts as speaking, what you hear. */
function voiceSection() {
  // keys the player already uses (it would give them up in a room)
  const PLAYER_KEYS = { Space: 'play and pause', KeyA: 'audio tracks', KeyC: 'crop', KeyD: 'drawing', KeyF: 'full screen', KeyG: 'games', KeyH: 'subtitle timing',
    KeyI: 'info', KeyJ: 'going back', KeyK: 'pausing', KeyL: 'going forward', KeyM: 'mute', KeyN: 'next episode', KeyS: 'subtitles', KeyT: 'chat', KeyV: 'subtitles', KeyZ: 'zoom',
    Digit1: 'reactions', Digit2: 'reactions', Digit3: 'reactions', Digit4: 'reactions', Escape: 'closing', Enter: 'full screen', Tab: 'the controls', Home: 'the start', F11: 'full screen',
    ArrowLeft: 'seeking', ArrowRight: 'seeking', ArrowUp: 'volume', ArrowDown: 'volume' };
  const modeRow = h('div.inline', { style: { gap: '8px' } });
  const drawMode = () => {
    modeRow.innerHTML = '';
    [['ptt', 'Push to talk'], ['open', 'Open mic']].forEach(([id, label]) =>
      modeRow.append(h('button.chip.f' + (Voice.mode() === id ? '.on' : ''), { onclick: () => { Voice.setMode(id); drawMode(); sensRow.hidden = id !== 'open'; keyRow.hidden = id === 'open' || Host.kind === 'android'; phoneRow.hidden = id === 'open' || Host.kind !== 'android'; } }, label)));
  };
  const keyBtn = h('button.chip.f.on');
  const keyNote = h('span.dimtext');
  const drawKey = () => { keyBtn.textContent = Voice.key().label; keyNote.textContent = 'Hold it to talk, on RD Wave\'s pages and over the video. Mouse side buttons work too.'; };
  let stopBind = null;
  keyBtn.onclick = () => {
    if (stopBind) { stopBind(); return; }
    keyBtn.textContent = 'Press a key…';
    keyNote.textContent = 'Press the key or mouse side button to use. Esc cancels.';
    document.body.classList.add('voice-binding');
    const done = k => {
      stopBind();
      if (k) {
        const clash = PLAYER_KEYS[k.code];
        if (clash) { drawKey(); keyNote.textContent = k.label + ' is the player\'s key for ' + clash + '. Pick another one.'; return; }
        Settings.talkKey = k;
        saveSettings();
        Voice.tellPlayer();
        toast('Push-to-talk key: ' + k.label);
      }
      drawKey();
    };
    const onKey = e => {
      e.preventDefault(); e.stopPropagation();
      if (e.code === 'Escape') done(null);
      else done(Voice.keyOf(e));
    };
    const onMouse = e => { if (e.button === 3 || e.button === 4) { e.preventDefault(); e.stopPropagation(); done(Voice.keyOf(e)); } };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onMouse, true);
    window.addEventListener('mouseup', onMouse, true);
    stopBind = () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onMouse, true);
      window.removeEventListener('mouseup', onMouse, true);
      document.body.classList.remove('voice-binding');
      stopBind = null;
    };
  };
  drawKey();
  const reset = h('button.btn.quiet.f', { onclick: () => { if (stopBind) stopBind(); Settings.talkKey = null; saveSettings(); Voice.tellPlayer(); drawKey(); } }, 'Use Q');
  const keyRow = h('div.inline', { style: { gap: '14px', marginTop: '14px' } }, h('span.dimtext', null, h('b', null, 'Push-to-talk key')), keyBtn, reset, keyNote);

  const sens = h('input.range', { type: 'range', min: '0', max: '100', value: String(Settings.voiceSens == null ? 60 : Settings.voiceSens), 'aria-label': 'Open mic sensitivity' });
  const meter = h('div.vmeter', null, h('i'), h('b'));
  const drawGate = () => { meter.lastChild.style.left = Math.min(100, Math.sqrt(Voice.gate() / 0.1) * 100) + '%'; };
  sens.addEventListener('input', () => { Settings.voiceSens = Number(sens.value); drawGate(); });
  sens.addEventListener('change', () => saveSettings());
  drawGate();
  Voice.onLevel = rms => { if (!meter.isConnected) { Voice.onLevel = null; return; } meter.firstChild.style.width = Math.min(100, Math.sqrt(rms / 0.1) * 100) + '%'; meter.classList.toggle('loud', rms > Voice.gate()); };
  const sensRow = h('div', { style: { marginTop: '14px' } },
    h('div.dimtext', null, h('b', null, 'Open mic sensitivity'), ' · how quiet a voice still counts as speaking. Only speaking is sent, so the room\'s film stays out of it unless it\'s loud.' + (Voice.on ? ' The bar shows your mic now; the mark is where speaking starts.' : '')),
    h('div.inline', { style: { gap: '14px', marginTop: '10px' } }, sens, meter));
  const phone = Host.kind === 'android';
  const phoneRow = h('div.dimtext', { style: { marginTop: '14px' } }, 'Hold the mic button in the player, or Hold to talk in the Together tab.');
  sensRow.hidden = Voice.mode() !== 'open';
  keyRow.hidden = Voice.mode() === 'open' || phone;
  phoneRow.hidden = Voice.mode() === 'open' || !phone;
  drawMode();

  const vol = h('input.range', { type: 'range', min: '0', max: '100', value: String(Math.round(Voice.volume() * 100)), 'aria-label': 'Voice volume' });
  vol.addEventListener('input', () => { Settings.voiceVolume = vol.value / 100; });
  vol.addEventListener('change', () => saveSettings());

  const devices = voiceDevices();

  return h('div.section', null, h('h3', null, 'Voice chat'),
    h('div.dimtext', null, 'Talk to the others in a room: join voice in the Together tab. Push to talk sends your voice only while you hold the key; an open mic sends it whenever you speak.'),
    h('div', { style: { marginTop: '14px' } }, modeRow),
    keyRow, phoneRow, sensRow, devices,
    h('div.inline', { style: { gap: '14px', marginTop: '14px' } }, toggle('voiceHud', () => { Voice.hudKey = null; Voice.hud(); }),
      h('span.dimtext', null, h('b', null, 'Who\'s talking, over the video'), ' · everyone in voice, top left of the player; whoever\'s speaking lights up.')),
    h('div.inline', { style: { gap: '14px', marginTop: '14px' } }, h('span.dimtext', null, 'Voices'), vol));
}

function volume() {
  const r = h('input.range', { type: 'range', min: '0', max: '100', value: String(Math.round((Settings.musicVolume != null ? Settings.musicVolume : 0.45) * 100)), 'aria-label': 'Music volume' });
  r.addEventListener('input', () => { Settings.musicVolume = r.value / 100; Music.setVolume(); });
  r.addEventListener('change', () => saveSettings());
  return r;
}

function viewSettings() {
  const acct = h('div.dimtext', null, RD.hasAuth() ? 'Checking…' : 'Not connected.');
  if (RD.hasAuth()) RD.loadUser().then(u => {
    const until = u.expiration ? new Date(u.expiration) : null;
    acct.textContent = 'Signed in as ' + u.username + (u.type === 'premium' ? ', premium' + (until ? ' until ' + fmtDate(until) : '') : ', free account') + '.';
  }).catch(e => { acct.textContent = e.message; });

  const sw = h('div.swatches');
  Object.keys(THEMES).forEach(id => {
    const t = id === 'auto' ? themeFor('auto') : THEMES[id];
    const bg = id === 'auto'
      ? 'conic-gradient(from 200deg, #0d3478, #065a63, #7a4a0b, #4a1b78, #141c4a, #0d3478)'
      : 'linear-gradient(160deg, ' + t.sky[0] + ', ' + t.sky[1] + ' 60%, ' + t.sky[2] + ')';
    sw.append(h('button.swatch.f' + (Settings.theme === id ? '.on' : ''), {
      title: THEMES[id].name,
      onclick: () => { Settings.theme = id; saveSettings(); sw.querySelectorAll('.swatch').forEach(s => s.classList.toggle('on', s.title === THEMES[id].name)); }
    }, h('i', { style: { background: bg } }), h('span', null, THEMES[id].name)));
  });
  const calm = h('button.chip.f' + (Settings.calm ? '.on' : ''), { onclick: () => { Settings.calm = !Settings.calm; saveSettings(); calm.classList.toggle('on', Settings.calm); calm.textContent = Settings.calm ? 'On' : 'Off'; } }, Settings.calm ? 'On' : 'Off');

  const where = Host.kind === 'pc'
    ? 'Play downloads the file to this PC over many connections (through your Windows proxy if one is on) and starts playing as soon as the start is in. Stream plays it straight from Real-Debrid without keeping it.'
    : Host.kind === 'android' ? 'Play streams the file straight from Real-Debrid. Download keeps it on your ' + device() + ' to watch offline.' : Host.lg ? 'Play streams the file straight from Real-Debrid on this TV. Some files need a sound format the TV can\'t play (DTS, TrueHD): pick another version of the film if one is silent.' : 'Play opens the Real-Debrid link in a new tab.';

  const T = Host.kind;
  // Each tab is built only when it's shown (the voice meter and the like run only while they're on screen).
  const tabs = [
    ['accounts', 'Accounts', () => [
      h('div.section', null, h('h3', null, 'Real-Debrid'), acct,
        h('div', { style: { marginTop: '12px' } }, RD.hasAuth()
          ? btn('danger', null, 'Sign out', async () => {
            if (!await confirmBox('Sign out of Real-Debrid?', 'You can sign in again any time with a new code.' + (Host.kind === 'web' ? '' : ' Downloads already on ' + Downloads.where() + ' stay.'), 'Sign out', true)) return;
            try { await RD.signOut(); } catch (e) { fail(e); }
            App.setCat('settings', { force: true });
          })
          : btn('primary', 'link', 'Connect Real-Debrid', () => App.setCat('rd')))),
      stremioSection(),
      librarySection(),
      T !== 'web' ? geminiSection() : null,
      // phones: Sources lives here, so the bottom bar keeps room for its names
      h('div.section.phoneonly', null, h('h3', null, 'Sources'),
        h('div.dimtext', null, 'The add-ons RD Wave asks for films and episodes, like Torrentio.'),
        h('div', { style: { marginTop: '12px' } }, btn('', 'plug', 'Sources', () => App.setCat('sources'))))]],
    ['playback', 'Playback', () => [
      h('div.section', null, h('h3', null, 'Playback'), h('div.dimtext', null, where), playerChoice(),
        h('div.inline', { style: { gap: '14px', marginTop: '14px' } }, toggle('skipIntro', v => { if (T === 'pc') Host.pc('prefs', { skipIntro: v ? '1' : '0' }).catch(() => null); }),
          h('span.dimtext', null, 'Show a "Skip Intro" button while a show\'s opening or recap plays, using the video\'s own chapters or the open IntroDB and TheIntroDB timings.')),
        h('div.inline', { style: { gap: '14px', marginTop: '14px' } }, toggle('onlineSubs'),
          h('span.dimtext', null, 'Subtitles from OpenSubtitles in the player\'s Subtitles menu, for every film and episode. When a video has none in your language, the best match is added by itself.'))),
      T !== 'web' ? subStyleSection() : null]],
    ['downloads', 'Downloads', () => [
      T === 'pc' ? folderSection() : null,
      T !== 'pc' && Downloads.available() ? h('div.section', null, h('h3', null, 'Downloads'), autoDeleteRow()) : null,
      T === 'pc' ? h('div.section', null, h('h3', null, 'Network'),
        h('div.inline', { style: { gap: '14px' } }, toggle('gameMode', v => Host.pc('prefs', { gameMode: v ? '1' : '0' }).catch(() => null)),
          h('span.dimtext', null, h('b', null, 'Game mode'), ' · while a game is running, downloads slow to 3 MB/s so online games don\'t lag. A video you\'re watching still gets enough to keep playing.')),
        h('div.inline', { style: { gap: '14px', marginTop: '14px' } }, toggle('gentle', v => Host.pc('prefs', { gentle: v ? '1' : '0' }).catch(() => null)),
          h('span.dimtext', null, 'Leave room for games and calls: once the video you\'re watching has downloaded well ahead of where you are, the rest comes down at a gentler speed.'))) : null]],
    ['together', 'Watch together', () => [
      T !== 'web' && typeof Voice !== 'undefined' ? voiceSection() : null,
      typeof Tunes !== 'undefined' ? h('div.section', null, h('h3', null, 'Room music'),
        h('div.inline', { style: { gap: '14px' } }, toggle('musicPopout', () => Tunes.place()),
          h('span.dimtext', null, h('b', null, 'Small player in the corner'), ' · when you leave the Together page while a song plays. Off: the music keeps playing without it; the player is on the Together page.'))) : null,
      T !== 'web' ? h('div.section', null, h('h3', null, 'Sharing in rooms'),
        h('div.dimtext', null, 'In a room, whoever is falling behind also gets pieces from people who are ahead (including those using Torrentio or their own Real-Debrid), unless they\'re playing a game with game mode on.'),
        h('div.inline', { style: { gap: '14px', marginTop: '14px' } }, toggle('roomVia'),
          h('span.dimtext', null, h('b', null, 'Pass pieces through the host'), ' · when two people in your room can\'t connect to each other directly, your RD Wave passes the pieces between them while you host. It uses some of your internet both ways, and stops while you\'re in a game with game mode on.')),
        h('div.dimtext', { style: { marginTop: '18px' } }, h('b', null, 'Upload limit for helping others'), ' · RD Wave measures how fast your connection can send during the first seconds of sending, then uses at most this much of it, so your browsing and calls stay smooth.'),
        h('div', { style: { marginTop: '12px' } }, shareCap())) : null]],
    ['look', 'Look & sound', () => [
      h('div.section', null, h('h3', null, 'Theme'), sw),
      h('div.section', null, h('h3', null, 'Calm mode'), h('div.inline', { style: { gap: '14px' } }, calm, h('span.dimtext', null, 'Holds the light ribbons still and turns off animations.'))),
      h('div.section', null, h('h3', null, 'Waves and music'),
        h('div.inline', { style: { gap: '14px' } }, toggle('vizMusic', () => WaveMusic.tick()),
          h('span.dimtext', null, Host.kind === 'pc'
            ? 'The light ribbons move with the room\'s music while a song plays. Nothing else on the PC counts.'
            : 'The light ribbons move with the room\'s music while a song plays.')),
        Host.kind === 'android' && Host.android && Host.android.vizAsk && !(Host.android.vizCan && Host.android.vizCan())
          ? h('div.inline', { style: { gap: '14px', marginTop: '12px' } },
              h('button.btn.f', { onclick: () => Host.android.vizAsk() }, 'Let them hear room music'),
              h('span.dimtext', null, 'Android counts listening to the ' + device() + '\'s own sound as using the microphone, so it asks first. Nothing is recorded or sent.'))
          : null,
        (() => {
          const v = () => Math.max(0, Math.min(400, Number(Settings.vizDelay) || 0));
          const label = h('span.dimtext', null);
          const say = () => { label.textContent = v() ? v() + ' ms later' : 'Right away'; };
          const r = h('input.range', { type: 'range', min: '0', max: '400', step: '10', value: String(v()), 'aria-label': 'Waves timing',
            oninput: () => { Settings.vizDelay = Number(r.value); say(); }, onchange: () => saveSettings() });
          say();
          return h('div', { style: { marginTop: '14px' } },
            h('div.dimtext', null, h('b', null, 'Timing'), ' · if the waves move before the beat you hear (Bluetooth headphones, audio software), move this right until they match.'),
            h('div.inline', { style: { gap: '14px', marginTop: '10px' } }, r, label));
        })()),
      h('div.section', null, h('h3', null, 'Sound'),
        h('div.inline', { style: { gap: '14px' } }, toggle('music', v => Music.setEnabled(v)), h('span.dimtext', null, 'Menu music'), volume()),
        h('div.inline', { style: { gap: '14px', marginTop: '12px' } }, toggle('sounds'), h('span.dimtext', null, 'Sound effects')),
        h('div.inline', { style: { gap: '14px', marginTop: '12px' } }, toggle('sfx'), h('span.dimtext', null, 'Soundboard in rooms (what others press plays here)'), sfxVolume()),
        h('div.inline', { style: { gap: '14px', marginTop: '12px' } }, toggle('intro'), h('span.dimtext', null, 'Intro when RD Wave starts')))]],
    ['updates', 'Updates', () => updatesTab()],
    ['about', 'About', () => [
      typeof Report !== 'undefined' && Report.can() ? Report.section() : null,
      aboutSection()]]
  ].map(([id, name, build]) => ({ id, name, build }))
    .filter(t => t.id === 'downloads' ? T === 'pc' || Downloads.available() : t.id === 'together' ? T !== 'web' : t.id === 'updates' ? Updates.canCheck() : true);

  let cur = App.settingsTab || Store.get('wave.settingsTab', 'accounts');
  App.settingsTab = null;
  if (!tabs.some(t => t.id === cur)) cur = tabs[0].id;
  const bar = h('div.stabs', { role: 'tablist' });
  const body = h('div.stab-body', { role: 'tabpanel' });
  const show = (id, focus) => {
    cur = id;
    Store.set('wave.settingsTab', id);
    bar.querySelectorAll('.chip').forEach(b => { const on = b.dataset.tab === id; b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); });
    // narrow screens: the tab row scrolls sideways; keep the chosen tab in sight without moving the page
    requestAnimationFrame(() => { const b = bar.querySelector('.chip.on'); if (b && bar.scrollWidth > bar.clientWidth) bar.scrollTo({ left: Math.max(0, b.offsetLeft - bar.offsetLeft - (bar.clientWidth - b.offsetWidth) / 2), behavior: focus ? 'smooth' : 'auto' }); });
    body.innerHTML = '';
    body.append(...tabs.find(t => t.id === id).build().filter(Boolean));
  };
  tabs.forEach(t => bar.append(h('button.chip.f', { role: 'tab', 'data-tab': t.id, onclick: () => { if (cur !== t.id) { Sound.play('category'); show(t.id, true); } } }, t.name)));
  show(cur);
  return h('div.view', null, h('div.page', null, h('h1', null, 'Settings'), bar, body));
}

// ------------------------------------------------------------------ start

// The app plays video in this window: the page fades to black while it does, and back after.
Host.on('cinema', m => {
  document.body.classList.toggle('cinema', !!m.on);
  Sound.setCinema(!!m.on);   // the room sidebar beside the video is this page: no menu sounds or music over the film
  Still.set('film', !!m.on);
  if (!m.on) { Music.release(); Downloads.poke(); }
});
Host.on('toast', m => toast(m.text, m.bad));
Host.on('quit', async () => {
  if (await confirmBox('Close RD Wave?', 'A download is still running. It pauses now and picks up where it left off next time you open RD Wave.', 'Close')) Host.pc('quit').catch(() => null);
});
document.addEventListener('keydown', e => { if (e.key === 'F11' && Host.kind === 'pc') { e.preventDefault(); Host.post({ type: 'fullscreen' }); } });

function boot() {
  RD.load();
  Addons.load();
  Stremio.load();
  if (Stremio.on()) Stremio.sync().catch(e => console.warn('Stremio:', e.message));
  // keep up with what's watched on other devices
  setInterval(() => { if (Stremio.on() && !document.hidden && !document.body.classList.contains('cinema') && Date.now() - Stremio.syncedAt > 10 * 60e3) Stremio.sync().catch(() => null); }, 60e3);
  applyTheme();
  if (Host.kind === 'android') SubStyle.send();
  App.buildSpine();
  tickClock();
  Full.init();
  setInterval(() => { tickClock(); if (Settings.theme === 'auto') applyTheme(); }, 15000);
  Waves.start();
  WaveMusic.init();
  Net.init();
  App.setCat('movies');
  if (RD.hasAuth()) RD.loadUser().catch(() => null);
  setTimeout(() => Updates.quietly(), 8000);
  setTimeout(() => Updates.welcome(), 4000);
  if (Host.kind === 'pc') {
    Host.pc('prefs', { skipIntro: Settings.skipIntro !== false ? '1' : '0', autoDelete: Settings.autoDelete ? '1' : '0', gentle: Settings.gentle !== false ? '1' : '0', gameMode: Settings.gameMode !== false ? '1' : '0' }).catch(() => null);
    SubStyle.send();
    Host.pc('state').then(st => {
      RD.pcAuth = !!st.signedIn;
      if (!RD.pcAuth && (App.cat === 'rd' || App.cat === 'settings')) App.setCat(App.cat, { force: true });
    }).catch(() => null);
    Host.post({ type: 'ready' });
    Store.mirror();
  }
  if (Host.android && Host.android.autoDelete) Host.android.autoDelete(!!Settings.autoDelete);
  if (Downloads.available()) Downloads.load().catch(() => null);
  Intro.run(() => {
    Music.start();
    setTimeout(() => {
      const first = $('#stage .poster') || $('.cat.on');
      if (first && innerWidth >= 760) first.focus({ preventScroll: true });
    }, 300);
  });
}

// an experimental build wears a small tag by its name, so it's never mistaken for the normal one beside it
if (EXP && $('#brand')) $('#brand').append(h('span.exptag', { title: 'An experimental build: Settings → Updates says what it is trying.' }, 'experimental'));

boot();

// A stand-in for the Real-Debrid API, for testing RD Player without a real account.
// Serves the endpoints the app uses plus throttled, range-capable fake "video" files
// whose bytes are a function of their offset, so a download can be verified exactly.
//
//   node mock-rd.js [port]        env MOCK_RATE = bytes/second per connection
'use strict';
const http = require('http');

const fs = require('fs');
const PORT = parseInt(process.argv[2] || '18765', 10);
// Optional: a JSON file listing real files to offer as torrents: [{"name": "...", "path": "..."}]
const EXTRA = process.argv[3] ? JSON.parse(fs.readFileSync(process.argv[3], 'utf8').replace(/^﻿/, '')) : [];
const realPaths = {};  // file name -> local path
const BASE = `http://127.0.0.1:${PORT}`;
// Download links can name another host (e.g. 127.0.0.2, which nothing listens on) so a test
// download only works if it really goes through a proxy that forwards to this server.
const DLBASE = process.env.MOCK_DL_HOST ? `http://${process.env.MOCK_DL_HOST}:${PORT}` : BASE;
const TOKEN = 'TESTTOKEN';
const RATE = parseInt(process.env.MOCK_RATE || String(6 * 1024 * 1024), 10);
const MB = 1024 * 1024;

const files = {};      // file name -> size in bytes
const linkToFile = {}; // restricted link -> file name
let linkSeq = 0;
function link(name, size) {
  files[name] = size;
  const l = `https://real-debrid.com/d/MOCK${String(++linkSeq).padStart(4, '0')}`;
  linkToFile[l] = name;
  return l;
}

function torrent(id, filename, status, progress, added, fileList) {
  // fileList: [name, size, selected]
  const tfiles = fileList.map((f, i) => ({ id: i + 1, path: '/' + filename + '/' + f[0], bytes: f[1], selected: f[2] ? 1 : 0 }));
  const selected = fileList.filter(f => f[2]);
  const links = status === 'downloaded' ? selected.map(f => link(f[0], f[1])) : [];
  return {
    id, filename, hash: 'a'.repeat(40), bytes: selected.reduce((a, f) => a + f[1], 0), host: 'real-debrid.com',
    split: 2000, progress, status, added, links, files: tfiles,
  };
}

const torrents = [];
EXTRA.forEach((x, i) => {
  realPaths[x.name] = x.path;
  torrents.push(torrent('R' + String(i + 1).padStart(3, '0'), x.name.replace(/\.[^.]+$/, ''), 'downloaded', 100,
    '2026-11-25T12:00:00.000Z', [[x.name, fs.statSync(x.path).size, true]]));
});
torrents.push(
  torrent('T001', 'Sintel.2010.2160p.HDR.x265-OPEN', 'downloaded', 100, '2026-11-20T18:02:11.000Z',
    [['Sintel.2010.2160p.HDR.x265-OPEN.mkv', 320 * MB, true]]),
  torrent('T002', 'Tears.of.Steel.2012.1080p.BluRay.x264-OPEN', 'downloaded', 100, '2026-11-18T09:40:00.000Z',
    [['Tears.of.Steel.2012.1080p.BluRay.x264-OPEN.mkv', 260 * MB, true], ['Sample.mkv', 12 * MB, true], ['info.nfo', 2048, false]]),
  torrent('T003', 'Caminandes.S01.1080p.WEB.x264-OPEN', 'downloaded', 100, '2026-11-12T21:15:30.000Z',
    [['Caminandes.S01E10.Finale.mkv', 31 * MB, true], ['Caminandes.S01E02.Gran.Dillama.mkv', 28 * MB, true],
     ['Caminandes.S01E01.Llama.Drama.mkv', 30 * MB, true], ['Caminandes.S01E03.Llamigos.mkv', 33 * MB, true]]),
  torrent('T004', 'Cosmos.Laundromat.2015.1080p.WEB-OPEN', 'downloading', 43, '2026-11-24T08:00:00.000Z',
    [['Cosmos.Laundromat.2015.1080p.WEB-OPEN.mkv', 900 * MB, true]]),
  torrent('T005', 'Spring.2019.2160p.WEB-OPEN', 'queued', 0, '2026-11-24T08:05:00.000Z',
    [['Spring.2019.2160p.WEB-OPEN.mkv', 700 * MB, true]]));
// A torrent Real-Debrid packed into one archive: 3 selected files, 1 link.
(function () {
  const t = torrent('T006', 'Elephants.Dream.2006.Extras', 'downloaded', 100, '2026-10-30T12:00:00.000Z',
    [['Extras/Making.Of.mkv', 40 * MB, true], ['Extras/Storyboard.pdf', 5 * MB, true], ['Extras/Poster.png', 2 * MB, true]]);
  t.links = [link('Elephants.Dream.2006.Extras.rar', 47 * MB)];
  torrents.push(t);
})();
for (let i = 1; i <= 46; i++) {
  const n = String(i).padStart(2, '0');
  torrents.push(torrent('F' + n, `Open.Movie.Collection.Vol.${n}.1080p.WEB-OPEN`, 'downloaded', 100,
    new Date(Date.UTC(2026, 8, 30 - (i % 28), 12, i)).toISOString(),
    [[`Open.Movie.Collection.Vol.${n}.1080p.WEB-OPEN.mkv`, (1200 + i * 37) * MB, true]]));
}

const downloads = [];
function download(id, name, size, generated) {
  const l = link(name, size);
  downloads.push({ id, filename: name, mimeType: 'video/x-matroska', filesize: size, link: l, host: 'real-debrid.com',
    chunks: 16, download: `${DLBASE}/dl/${encodeURIComponent(name)}`, generated });
}
download('D001', 'Agent.327.Operation.Barbershop.2017.1080p.mkv', 150 * MB, '2026-11-22T20:11:00.000Z');
download('D002', 'Big.Buck.Bunny.2008.2160p.60fps.mkv', 210 * MB, '2026-11-21T19:00:00.000Z');
download('D003', 'Glass.Half.2015.1080p.mkv', 44 * MB, '2026-11-02T10:30:00.000Z');
// A history entry whose generated link has expired; the app must ask for a new one.
(function () {
  const name = 'Hero.2018.1080p.mkv';
  const l = link(name, 60 * MB);
  downloads.push({ id: 'D004', filename: name, mimeType: 'video/x-matroska', filesize: 60 * MB, link: l, host: 'real-debrid.com',
    chunks: 16, download: `${BASE}/expired/${encodeURIComponent(name)}`, generated: '2026-09-01T10:30:00.000Z' });
})();

let devicePolls = 0;
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);

function json(res, status, body) {
  const s = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) });
  res.end(s);
}

function gen(pos, n) {
  const b = Buffer.allocUnsafe(n);
  for (let i = 0; i < n; i++) {
    const o = pos + i;
    b[i] = ((o >>> 16) * 31 + (o & 0xffff) * 7 + (o >>> 8)) & 0xff;
  }
  return b;
}

function serveFile(req, res, name) {
  const size = files[name];
  if (size === undefined) { res.writeHead(404); return res.end(); }
  let start = 0, end = size - 1, status = 200;
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  if (m) { start = +m[1]; if (m[2]) end = Math.min(+m[2], size - 1); status = 206; }
  if (start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
  const headers = { 'Content-Type': 'video/x-matroska', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 };
  if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  res.writeHead(status, headers);
  if (req.method === 'HEAD') return res.end();
  log('GET', name, `${start}-${end}`);
  const CHUNK = 128 * 1024, wait = 1000 * CHUNK / RATE;
  const real = realPaths[name];
  const fd = real ? fs.openSync(real, 'r') : null;
  let pos = start, closed = false;
  res.on('close', () => {
    closed = true;
    if (fd !== null) fs.closeSync(fd);
    // What actually went over the wire, for checking that only the wanted part was fetched.
    console.log(`SENT ${name} ${start} ${pos - start}`);
  });
  (function pump() {
    if (closed) return;
    if (pos > end) return res.end();
    const n = Math.min(CHUNK, end - pos + 1);
    let chunk;
    if (fd !== null) { chunk = Buffer.alloc(n); fs.readSync(fd, chunk, 0, n, pos); } else chunk = gen(pos, n);
    const ok = res.write(chunk);
    pos += n;
    const next = () => setTimeout(pump, wait);
    if (ok) next(); else res.once('drain', next);
  })();
}

function readBody(req) {
  return new Promise(resolve => {
    let s = '';
    req.on('data', c => { s += c; });
    req.on('end', () => resolve(new URLSearchParams(s)));
  });
}

// ---- magnets added through the API (RD Wave), with a simulated download
const OPEN_MOVIES = {
  '08ada5a7a6183aae1e09d831df6748d566095a10': { name: 'Sintel.2010.2160p.HDR.x265', cached: true,
    files: [['Sintel.2010.2160p.HDR.x265.mkv', 420 * MB], ['Sample/sample.mkv', 12 * MB], ['Sintel.nfo', 4096]] },
  '209c8226b299b308beaf2b9cd3fb49212dbd13ec': { name: 'Tears.of.Steel.2012.1080p.BluRay.x264', cached: false,
    files: [['Tears.of.Steel.2012.1080p.BluRay.x264.mkv', 190 * MB]] },
  'dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c': { name: 'Big.Buck.Bunny.2008.720p', cached: false,
    files: [['Big.Buck.Bunny.2008.720p.mkv', 70 * MB], ['poster.jpg', 300000]] },
  'aaaabbbbccccddddeeeeffff0000111122223333': { name: 'Open.Show.S01.1080p.WEB', cached: true,
    files: [['Open.Show.S01E01.1080p.WEB.mkv', 60 * MB], ['Open.Show.S01E02.1080p.WEB.mkv', 61 * MB], ['Open.Show.S01E03.1080p.WEB.mkv', 59 * MB]] }
};
const RD_SECONDS = parseFloat(process.env.MOCK_RD_SECONDS || '6');
let magnetSeq = 0;
function tickAdded() {
  const now = Date.now();
  for (const t of torrents) {
    if (!t.added_by_api) continue;
    if (t.status === 'magnet_conversion' && now - t.t0 > 1500) t.status = 'waiting_files_selection';
    if (t.status === 'downloading' || t.status === 'queued') {
      t.progress = Math.min(100, Math.round((now - t.t1) / (RD_SECONDS * 1000) * 100));
      t.speed = t.progress < 100 ? 6 * MB : undefined;
      t.seeders = 40;
      if (t.progress >= 100) finish(t);
    }
  }
}
function finish(t) {
  t.status = 'downloaded';
  t.progress = 100;
  delete t.speed;
  delete t.seeders;
  t.links = t.files.filter(f => f.selected).map(f => link(f.path.split('/').pop(), f.bytes));
  t.bytes = t.files.filter(f => f.selected).reduce((a, f) => a + f.bytes, 0);
  t.ended = new Date().toISOString();
}
const ADDON = {
  id: 'test.open.movies', version: '1.0.0', name: 'Test Sources', description: 'Open-licence Blender films, for testing RD Wave',
  resources: ['stream'], types: ['movie', 'series'], idPrefixes: ['tt'], catalogs: []
};
// A show like the user's: Torrentio with Real-Debrid answers with links, not torrents; each names its release (bingeGroup).
const SPINOFF = 'tt9000001', SPIN = 'Adventure.Time.Fionna.and.Cake';
function spinoffStreams(s, e) {
  const ep = `S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`;
  return [
    { name: '[RD+] Torrentio\n4k', title: `${SPIN}.${ep}.2160p.OTHER\n👤 90 💾 4 GB ⚙️ Test`, url: `${DLBASE}/dl/${encodeURIComponent(`${SPIN}.${ep}.2160p.OTHER.mkv`)}`,
      behaviorHints: { bingeGroup: 'torrentio|4k|OTHER', filename: `${SPIN}.${ep}.2160p.OTHER.mkv` } },
    { name: '[RD+] Torrentio\n1080p', title: `${SPIN}.${ep}.1080p.WEB\n👤 50 💾 1 GB ⚙️ Test`, url: `${DLBASE}/dl/${encodeURIComponent(`${SPIN}.${ep}.1080p.WEB.mkv`)}`,
      behaviorHints: { bingeGroup: 'torrentio|1080p|WEB', filename: `${SPIN}.${ep}.1080p.WEB.mkv` } }
  ];
}
// Cinemeta's details for it: a special (season 0), ten episodes in season 1, three in season 2.
function spinoffMeta() {
  const videos = [{ id: SPINOFF + ':0:1', season: 0, episode: 1, name: 'A Special' }];
  for (let e = 1; e <= 10; e++) videos.push({ id: `${SPINOFF}:1:${e}`, season: 1, episode: e, name: 'Test Episode ' + e });
  for (let e = 1; e <= 3; e++) videos.push({ id: `${SPINOFF}:2:${e}`, season: 2, episode: e, name: 'Second Season ' + e });
  return { meta: { id: SPINOFF, type: 'series', name: 'Adventure Time: Fionna & Cake', videos } };
}
// Optional: torrent sources to list first for movies (MOCK_BT, a JSON array), e.g. one a local seeder shares
const BT_STREAMS = process.env.MOCK_BT ? JSON.parse(process.env.MOCK_BT) : [];
function addonStreams(type, id) {
  if (type === 'series' && id.startsWith(SPINOFF + ':')) {
    // MOCK_BT_SERIES: the show's episodes come as the MOCK_BT torrents instead (Next episode without Real-Debrid)
    const [, s, e] = id.split(':');
    if (process.env.MOCK_BT_SERIES) {
      const ep = `${SPIN}.S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}.1080p.WEB`;
      return BT_STREAMS.map(x => Object.assign({}, x, { title: ep + '\n👤 1 💾 78 MB ⚙️ LocalSeed', behaviorHints: Object.assign({}, x.behaviorHints, { filename: ep + '.mkv' }) }));
    }
    return spinoffStreams(+s, +e);
  }
  if (type === 'series') {
    const [, s, e] = id.split(':');
    return [
      { name: 'Test\n1080p', title: `Open.Show.S01.1080p.WEB (pack)\n👤 210 💾 180 MB ⚙️ Test`, infoHash: 'aaaabbbbccccddddeeeeffff0000111122223333',
        fileIdx: Math.max(0, parseInt(e || '1', 10) - 1), behaviorHints: { filename: `Open.Show.S0${s || 1}E0${e || 1}.1080p.WEB.mkv` } }
    ];
  }
  return [
    ...BT_STREAMS,
    { name: 'Test\n4K HDR', title: 'Sintel.2010.2160p.HDR.x265.mkv\n👤 512 💾 420 MB ⚙️ Test', infoHash: '08ada5a7a6183aae1e09d831df6748d566095a10', fileIdx: 0,
      behaviorHints: { filename: 'Sintel.2010.2160p.HDR.x265.mkv' } },
    { name: 'Test\n1080p', title: 'Tears.of.Steel.2012.1080p.BluRay.x264.mkv\n👤 128 💾 190 MB ⚙️ Test', infoHash: '209c8226b299b308beaf2b9cd3fb49212dbd13ec' },
    { name: 'Test\n720p', title: 'Big.Buck.Bunny.2008.720p.mkv\n👤 64 💾 70 MB ⚙️ Test', infoHash: 'dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c' },
    { name: 'Test\ndirect', title: 'Agent.327.Operation.Barbershop.2017.1080p.mkv (direct link)', url: `${DLBASE}/dl/${encodeURIComponent('Agent.327.Operation.Barbershop.2017.1080p.mkv')}` }
  ];
}

// A pretend Stremio account (api.strem.io and link.stremio.com) for the sign-in and library sync:
// the library comes from the JSON file in MOCK_STREMIO; GET /stremio/_puts shows what the app saved.
const STREMIO_KEY = 'MOCKSTREMIOKEY';
let stremioLib = [];
try { if (process.env.MOCK_STREMIO) stremioLib = JSON.parse(fs.readFileSync(process.env.MOCK_STREMIO, 'utf8')); } catch (e) { console.error('MOCK_STREMIO:', e.message); }
const stremioPuts = [];
let linkPolls = 0;
function readRaw(req) {
  return new Promise(resolve => { let s = ''; req.on('data', c => { s += c; }); req.on('end', () => resolve(s)); });
}
async function stremio(req, res, method) {
  if (method === '_puts') return json(res, 200, stremioPuts);
  let b = {};
  try { b = JSON.parse(await readRaw(req) || '{}'); } catch (e) { return json(res, 200, { error: { code: 2, message: 'bad json' } }); }
  log('stremio', method, method === 'login' ? '(email ' + (b.email || '') + ')' : '');
  if (method === 'login') {
    if (b.type !== 'Login' || b.password !== 'mock-password') return json(res, 200, { error: { code: 2, message: 'Wrong passphrase' } });
    return json(res, 200, { result: { authKey: STREMIO_KEY, user: { _id: 'u1', email: b.email } } });
  }
  if (b.authKey !== STREMIO_KEY) return json(res, 200, { error: { code: 1, message: 'Session does not exist' } });
  if (method === 'getUser') return json(res, 200, { result: { _id: 'u1', email: 'tester@example.com' } });
  if (method === 'logout') return json(res, 200, { result: { success: true } });
  if (method === 'datastoreGet') {
    const items = b.all ? stremioLib : stremioLib.filter(i => (b.ids || []).includes(i._id));
    return json(res, 200, { result: items });
  }
  if (method === 'datastorePut') {
    for (const c of b.changes || []) { stremioPuts.push(c); stremioLib = stremioLib.filter(i => i._id !== c._id).concat([c]); }
    return json(res, 200, { result: { success: true } });
  }
  if (method === 'addonCollectionGet') {
    return json(res, 200, { result: { lastModified: new Date().toISOString(), addons: [
      { transportUrl: 'https://v3-cinemeta.strem.io/manifest.json', manifest: { id: 'com.linvo.cinemeta', name: 'Cinemeta', resources: ['catalog', 'meta'], types: ['movie', 'series'] }, flags: { official: true } },
      { transportUrl: 'http://127.0.0.1:11470/local-addon/manifest.json', manifest: { id: 'org.stremio.local', name: 'Local Files', resources: ['stream'], types: ['movie'] }, flags: {} },
      { transportUrl: 'https://mock-addon.example/manifest.json', manifest: { id: 'org.mock.streams', name: 'Mock streams', resources: [{ name: 'stream', types: ['movie', 'series'], idPrefixes: ['tt'] }], types: ['movie', 'series'] }, flags: {} }
    ] } });
  }
  return json(res, 200, { error: { code: 3, message: 'unknown method ' + method } });
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, BASE);
  const p = u.pathname;

  if (p.startsWith('/stremio/api/')) return stremio(req, res, p.slice('/stremio/api/'.length));
  if (p === '/stremio-link/api/v2/create') { linkPolls = 0; return json(res, 200, { result: { success: true, code: 'MOCK', link: BASE + '/stremio-link/MOCK', qrcode: BASE + '/stremio-link/qr.png' } }); }
  if (p === '/stremio-link/api/v2/read') {
    linkPolls++;
    log('stremio link read', u.searchParams.get('code'), linkPolls);
    if (u.searchParams.get('code') !== 'MOCK' || linkPolls < 3) return json(res, 200, { error: { code: 101, message: 'Invalid or expired token' } });
    return json(res, 200, { result: { authKey: STREMIO_KEY } });
  }
  if (p === '/stremio-link/qr.png') {   // a 1x1 png
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length });
    return res.end(png);
  }

  if (p.startsWith('/dl/')) return serveFile(req, res, decodeURIComponent(p.slice(4)));
  if (p.startsWith('/expired/')) { res.writeHead(404); return res.end(); }

  if (p === '/oauth/v2/device/code') {
    devicePolls = 0;
    log('device code issued');
    return json(res, 200, { device_code: 'MOCKDEVICECODE', user_code: 'ABCD1234', interval: 1, expires_in: 1800,
      verification_url: 'https://real-debrid.com/device' });
  }
  if (p === '/oauth/v2/device/credentials') {
    devicePolls++;
    const approveAfter = parseInt(process.env.MOCK_APPROVE_AFTER || '3', 10);
    if (devicePolls < approveAfter) return json(res, 403, { error: 'action_pending', error_code: 2 });
    log('device approved');
    return json(res, 200, { client_id: 'MOCKCLIENT', client_secret: 'MOCKSECRET' });
  }
  if (p === '/oauth/v2/token' && req.method === 'POST') {
    const f = await readBody(req);
    log('token exchange grant=' + f.get('grant_type'));
    if (f.get('client_id') !== 'MOCKCLIENT' || f.get('client_secret') !== 'MOCKSECRET') return json(res, 403, { error: 'invalid_client' });
    return json(res, 200, { access_token: TOKEN, expires_in: 3600, token_type: 'Bearer', refresh_token: 'MOCKREFRESH' });
  }

  if (p.startsWith('/cinemeta/catalog/')) {   // a few made-up titles for the rows (test copies have no internet catalogue)
    res.setHeader('Access-Control-Allow-Origin', '*');
    const type = p.split('/')[3] === 'series' ? 'series' : 'movie';
    const poster = n => 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="hsl(' + (n * 47 % 360) + ',45%,32%)"/><text x="100" y="160" font-size="34" text-anchor="middle" fill="#fff" font-family="sans-serif">' + n + '</text></svg>');
    const metas = Array.from({ length: 12 }, (_, i) => ({ id: type === 'series' && i === 0 ? SPINOFF : 'tt95000' + String(i).padStart(2, '0'), type, name: (type === 'series' ? 'Test Show ' : 'Test Film ') + (i + 1), poster: poster(i + 1), releaseInfo: '2026' }));
    return json(res, 200, { metas });
  }
  if (p.startsWith('/cinemeta/meta/')) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    log('cinemeta', p);
    return p === `/cinemeta/meta/series/${SPINOFF}.json` ? json(res, 200, spinoffMeta()) : json(res, 200, { meta: null });
  }
  if (p === '/addon/manifest.json') { res.setHeader('Access-Control-Allow-Origin', '*'); return json(res, 200, ADDON); }
  if (p.startsWith('/addon/stream/')) {
    const m = p.match(/^\/addon\/stream\/(movie|series)\/(.+)\.json$/);
    log('addon streams', m ? m[1] + ' ' + decodeURIComponent(m[2]) : p);
    res.setHeader('Access-Control-Allow-Origin', '*');
    return json(res, 200, { streams: m ? addonStreams(m[1], decodeURIComponent(m[2])) : [] });
  }

  if (!p.startsWith('/rest/1.0/')) { res.writeHead(404); return res.end(); }
  if (req.headers.authorization !== 'Bearer ' + TOKEN) return json(res, 401, { error: 'bad_token', error_code: 8 });
  const path = p.slice('/rest/1.0'.length);
  log(req.method, path + u.search);

  tickAdded();
  if (path === '/torrents/addMagnet' && req.method === 'POST') {
    const f = await readBody(req);
    const mag = f.get('magnet') || '';
    const hash = ((mag.match(/btih:([a-z0-9]+)/i) || [])[1] || '').toLowerCase();
    if (!hash) return json(res, 400, { error: 'parameter_invalid', error_code: 2 });
    const known = OPEN_MOVIES[hash];
    const dn = (mag.match(/[?&]dn=([^&]+)/) || [])[1];
    const name = known ? known.name : (dn ? decodeURIComponent(dn.replace(/\+/g, ' ')) : 'Magnet ' + hash.slice(0, 8));
    const list = known ? known.files : [[name + '.mkv', 300 * MB]];
    const t = { id: 'M' + String(++magnetSeq).padStart(3, '0'), filename: name, hash, bytes: 0, host: 'real-debrid.com', split: 2000,
      progress: 0, status: 'magnet_conversion', added: new Date().toISOString(), links: [], t0: Date.now(), added_by_api: true, cached: known ? known.cached : false,
      files: list.map((x, i) => ({ id: i + 1, path: '/' + name + '/' + x[0], bytes: x[1], selected: 0 })) };
    torrents.unshift(t);
    log('addMagnet', hash, name);
    return json(res, 201, { id: t.id, uri: BASE + '/rest/1.0/torrents/info/' + t.id });
  }
  if (path.startsWith('/torrents/selectFiles/') && req.method === 'POST') {
    const t = torrents.find(x => x.id === path.split('/').pop());
    if (!t) return json(res, 404, { error: 'unknown_ressource', error_code: 7 });
    const f = await readBody(req);
    const want = (f.get('files') || '').split(',');
    t.files.forEach(x => { x.selected = want.includes('all') || want.includes(String(x.id)) ? 1 : 0; });
    log('selectFiles', t.id, want.join(','));
    t.bytes = t.files.filter(x => x.selected).reduce((a, x) => a + x.bytes, 0);
    t.t1 = Date.now();
    if (t.cached) finish(t); else t.status = 'downloading';
    res.writeHead(204); return res.end();
  }
  if (path.startsWith('/torrents/delete/') && req.method === 'DELETE') {
    const i = torrents.findIndex(x => x.id === path.split('/').pop());
    if (i < 0) return json(res, 404, { error: 'unknown_ressource', error_code: 7 });
    log('delete', torrents[i].id);
    torrents.splice(i, 1);
    res.writeHead(204); return res.end();
  }
  if (path === '/user') {
    return json(res, 200, { id: 1, username: 'tester', email: 'tester@example.test', points: 0, locale: 'en', avatar: '',
      type: 'premium', premium: 8640000, expiration: '2027-03-12T10:00:00.000Z' });
  }
  if (path === '/torrents' || path === '/downloads') {
    const all = path === '/torrents' ? torrents.map(t => { const c = Object.assign({}, t); delete c.files; delete c.t0; delete c.t1; delete c.added_by_api; delete c.cached; return c; }) : downloads;
    const limit = parseInt(u.searchParams.get('limit') || '100', 10);
    const page = parseInt(u.searchParams.get('page') || '1', 10);
    const slice = all.slice((page - 1) * limit, page * limit);
    if (slice.length === 0) { res.writeHead(204); return res.end(); }
    res.setHeader('X-Total-Count', String(all.length));
    return json(res, 200, slice);
  }
  if (path.startsWith('/torrents/info/')) {
    const t = torrents.find(x => x.id === decodeURIComponent(path.slice('/torrents/info/'.length)));
    if (!t) return json(res, 404, { error: 'unknown_ressource', error_code: 7 });
    return json(res, 200, Object.assign({ original_filename: t.filename, original_bytes: t.bytes }, t));
  }
  if (path === '/unrestrict/link' && req.method === 'POST') {
    const f = await readBody(req);
    const name = linkToFile[f.get('link')];
    if (!name) return json(res, 503, { error: 'hoster_unavailable', error_code: 19 });
    return json(res, 200, { id: 'U' + name.length, filename: name, mimeType: 'video/x-matroska', filesize: files[name],
      link: f.get('link'), host: 'real-debrid.com', chunks: 16, crc: 1, download: `${DLBASE}/dl/${encodeURIComponent(name)}`, streamable: 1 });
  }
  return json(res, 404, { error: 'unknown_method', error_code: 3 });
}).listen(PORT, '127.0.0.1', () => log(`mock Real-Debrid on ${BASE} at ${(RATE / MB).toFixed(1)} MB/s per connection`));

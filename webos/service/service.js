/* RD Wave on LG TVs: the app's web requests. An LG app runs from the TV's own files and other sites refuse its
   requests (CORS), so the page asks this small service on the TV to make them, like the PC and phone apps do.
   Plain old JavaScript on purpose: older TVs run an old Node (0.12 on webOS 3 and 4, 8 on webOS 5 and 6). */
var Service = require('webos-service');
var http = require('http');
var https = require('https');
var urlLib = require('url');

var service = new Service('com.rdwave.app.service');
var LIMIT = 16 * 1024 * 1024;   // an answer bigger than this isn't something the page needs whole

function textual(type) {
  return !type || /^text\/|json|xml|javascript|x-www-form-urlencoded|mpegurl|subrip|vtt/i.test(type);
}

function request(url, method, headers, body, wait, hops, done) {
  var u;
  try { u = urlLib.parse(url); } catch (e) { return done(new Error('That isn\'t a web address.')); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return done(new Error('That isn\'t a web address.'));
  var lib = u.protocol === 'https:' ? https : http;
  var h = {};
  var k;
  for (k in headers || {}) if (headers.hasOwnProperty(k)) h[k] = String(headers[k]);
  if (!h['User-Agent'] && !h['user-agent']) h['User-Agent'] = 'RDWave-LG';
  if (body != null) h['Content-Length'] = Buffer.byteLength(String(body));
  var finished = false;
  function finish(err, r) { if (!finished) { finished = true; clearTimeout(timer); done(err, r); } }
  var req = lib.request({
    protocol: u.protocol, hostname: u.hostname, port: u.port, path: u.path, method: method, headers: h
  }, function (res) {
    var st = res.statusCode;
    if (st >= 300 && st < 400 && res.headers.location && hops < 6) {
      res.resume();
      var next = urlLib.resolve(url, res.headers.location);
      var m2 = st === 307 || st === 308 ? method : 'GET';
      clearTimeout(timer);
      finished = true;
      return request(next, m2, headers, m2 === method ? body : null, wait, hops + 1, done);
    }
    var parts = [];
    var size = 0;
    res.on('data', function (d) {
      size += d.length;
      if (size > LIMIT) { req.abort(); finish(new Error('The answer was too big.')); return; }
      parts.push(d);
    });
    res.on('end', function () {
      var buf = Buffer.concat(parts);
      var type = res.headers['content-type'] || '';
      var out = { returnValue: true, status: st, headers: res.headers, url: url };
      if (textual(type)) out.body = buf.toString('utf8');
      else out.b64 = buf.toString('base64');
      finish(null, out);
    });
    res.on('error', function (e) { finish(e); });
  });
  var timer = setTimeout(function () { req.abort(); finish(new Error('No answer from ' + u.hostname + ' in ' + Math.round(wait / 1000) + ' seconds')); }, wait);
  req.on('error', function (e) { finish(e); });
  if (body != null) req.write(String(body));
  req.end();
}

service.register('http', function (message) {
  var p = message.payload || {};
  var wait = Math.max(1000, Math.min(120000, +p.wait || 30000));
  request(String(p.url || ''), String(p.method || 'GET').toUpperCase(), p.headers, p.body == null ? null : p.body, wait, 0, function (err, r) {
    if (err) message.respond({ returnValue: false, errorText: String((err && err.message) || err), errorCode: String((err && err.code) || '') });
    else message.respond(r);
  });
});

service.register('ping', function (message) { message.respond({ returnValue: true, ok: true }); });

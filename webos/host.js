/* RD Wave on LG TVs (webOS), loaded before app.js. It gives the page what the PC and phone apps give it:
   web requests (through the app's own service on the TV, com.rdwave.app.service), and a few things older TV
   browsers lack. Plain old JavaScript here, so a TV too old for RD Wave can still say so. */
(function () {
  'use strict';
  if (!window.PalmServiceBridge) return;

  // ------------------------------------------------------------------ too old?
  var ok = true;
  try { new Function('async function f() { await 1; } return { ...{ a: 1 } };'); } catch (e) { ok = false; }
  if (!ok) {
    window.LGTooOld = true;
    document.addEventListener('DOMContentLoaded', function () {
      document.body.innerHTML = '<div style="position:fixed;left:0;top:0;right:0;bottom:0;display:flex;align-items:center;justify-content:center;background:#050b18;color:#dfe8ff;font:28px sans-serif;text-align:center;padding:80px">' +
        'This TV\'s software is too old for RD Wave.<br><br><span style="font-size:22px;color:#8ea2c8">It needs an LG TV from 2020 or newer (webOS 5 or later). Check for a software update in the TV\'s settings.</span></div>';
    });
    return;
  }

  // ------------------------------------------------------------------ what older TV browsers lack
  function def(o, name, fn) { if (!o[name]) Object.defineProperty(o, name, { value: fn, writable: true, configurable: true }); }
  def(Array.prototype, 'flat', function (d) {
    d = d === undefined ? 1 : +d;
    var out = [];
    (function add(a, n) { for (var i = 0; i < a.length; i++) { if (Array.isArray(a[i]) && n > 0) add(a[i], n - 1); else if (i in a) out.push(a[i]); } })(this, d);
    return out;
  });
  def(Array.prototype, 'flatMap', function (f, t) { return Array.prototype.map.call(this, f, t).flat(); });
  def(Object, 'fromEntries', function (it) { var o = {}; Array.from(it, function (p) { o[p[0]] = p[1]; }); return o; });
  function at(i) { i = Math.trunc(i) || 0; if (i < 0) i += this.length; return i < 0 || i >= this.length ? undefined : this[i]; }
  def(Array.prototype, 'at', at);
  def(String.prototype, 'at', at);
  def(String.prototype, 'replaceAll', function (a, b) { return typeof a === 'string' ? this.split(a).join(b) : this.replace(a, b); });
  if (!window.globalThis) window.globalThis = window;

  // ------------------------------------------------------------------ the service on the TV
  var SERVICE = 'luna://com.rdwave.app.service/';
  var live = new Set();   // a bridge forgotten before it answers is collected, and its answer lost

  function call(method, params) {
    return new Promise(function (resolve, reject) {
      var b = new window.PalmServiceBridge();
      live.add(b);
      b.onservicecallback = function (text) {
        live.delete(b);
        var r;
        try { r = JSON.parse(text); } catch (e) { r = { returnValue: false, errorText: 'The TV gave an answer RD Wave couldn\'t read.' }; }
        if (r.returnValue === false) { var e = new Error(r.errorText || 'The TV couldn\'t do that.'); e.code = r.errorCode || ''; reject(e); }
        else resolve(r);
      };
      b.call(SERVICE + method, JSON.stringify(params || {}));
    });
  }

  function bytes(b64) {
    var s = atob(b64), a = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
    return a;
  }

  /** fetch(), made by the service: answers with a real Response. */
  function lgFetch(url, opt) {
    opt = opt || {};
    var p = call('http', { url: String(url), method: opt.method || 'GET', headers: opt.headers || {}, body: opt.body == null ? null : String(opt.body), wait: opt.wait || 30000 })
      .catch(function (e) {
        // 2020-21 TVs run an old Node whose list of trusted certificates can be out of date, and a TV may not
        // have started the service at all: then the TV's own browser tries (it works where the site allows pages to ask)
        var tls = /CERT|SELF_SIGNED|UNABLE_TO|TLS|SSL|EPROTO/i.test((e.code || '') + ' ' + e.message);
        var noService = /service|not exist|unknown method|denied/i.test(e.message) && !e.code;
        if (!tls && !noService) throw e;
        return window.fetch(url, { method: opt.method || 'GET', headers: opt.headers || {}, body: opt.body == null ? undefined : opt.body })
          .then(function (res) { return { direct: res }; }, function () { throw e; });
      })
      .then(function (r) {
        if (r.direct) return r.direct;
        var st = r.status | 0;
        var empty = st === 204 || st === 205 || st === 304;
        var h = new Headers();
        for (var k in r.headers || {}) {
          var v = r.headers[k];
          try { h.set(k, Array.isArray(v) ? v.join(', ') : String(v)); } catch (e) { /* a header the browser won't hold */ }
        }
        return new Response(empty ? null : (r.b64 != null ? bytes(r.b64) : (r.body || '')), { status: st >= 200 && st <= 599 ? st : 502, headers: h });
      });
    if (!opt.signal) return p;
    return new Promise(function (resolve, reject) {
      if (opt.signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
      opt.signal.addEventListener('abort', function () { reject(new DOMException('Aborted', 'AbortError')); });
      p.then(resolve, reject);
    });
  }

  // Spacing in rows and columns ("gap" on flex boxes) came to LG's browser with 2022's TVs (Chromium 84+). On older
  // ones the same space is given with margins on the items, watching the page as it changes.
  function flexGapWorks() {
    var box = document.createElement('div'), a = document.createElement('div'), b = document.createElement('div');
    box.style.cssText = 'display:flex;flex-direction:column;row-gap:1px;position:absolute;visibility:hidden';
    a.style.height = b.style.height = '1px';
    box.appendChild(a); box.appendChild(b);
    document.documentElement.appendChild(box);
    var ok = box.scrollHeight === 3;
    box.remove();
    return ok;
  }
  function spaceOut(el, force) {
    var cs = getComputedStyle(el);
    if (cs.display !== 'flex' && cs.display !== 'inline-flex') return;
    var col = parseFloat(cs.columnGap) || 0, row = parseFloat(cs.rowGap) || 0;
    if (!col && !row) return;
    var down = cs.flexDirection.indexOf('column') === 0, wrap = cs.flexWrap !== 'nowrap', first = true;
    for (var c = el.firstElementChild; c; c = c.nextElementSibling) {
      var ccs = getComputedStyle(c);
      if (ccs.display === 'none' || ccs.position === 'absolute' || ccs.position === 'fixed') continue;
      if (wrap) {   // every item keeps its space after it, across and down
        if (col && ccs.marginRight === '0px') c.style.marginRight = col + 'px';
        if (row && ccs.marginBottom === '0px') c.style.marginBottom = row + 'px';
      } else if (!first) {
        if (down && row && ccs.marginTop === '0px') c.style.marginTop = row + 'px';
        if (!down && col && ccs.marginLeft === '0px') c.style.marginLeft = col + 'px';
      }
      first = false;
    }
    if (wrap && row && cs.marginBottom === '0px') el.style.marginBottom = -row + 'px';
    if (force) { el.style.columnGap = '0px'; el.style.rowGap = '0px'; }   // a test on a newer browser: as an old one draws it
  }
  function gapless(force) {
    var queued = [], timer = 0;
    function run() {
      timer = 0;
      var list = queued; queued = [];
      list.forEach(function (root) {
        if (!root.isConnected) return;
        spaceOut(root, force);
        var all = root.querySelectorAll('*');
        for (var i = 0; i < all.length; i++) spaceOut(all[i], force);
      });
    }
    function add(n) {
      if (n.nodeType !== 1) return;
      queued.push(n);
      if (!timer) timer = requestAnimationFrame(run);
    }
    new MutationObserver(function (ms) {
      ms.forEach(function (m) {
        if (m.type === 'childList') { add(m.target); m.addedNodes.forEach(add); }
        else add(m.target);   // a class change can make a box a row
      });
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    add(document.documentElement);
  }
  function startGaps() {
    var force = /[?&]nogap\b/.test(location.search);
    if (force || !flexGapWorks()) { document.documentElement.classList.add('nogap'); gapless(force); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startGaps); else startGaps();

  window.LGHost = {
    fetch: lgFetch,
    call: call,
    exit: function () { window.close(); }
  };
})();

/* panel.html: the room's chat and games beside the phone's player. The room itself lives in RD Wave's main
   page; this page shows what it sends (Panel.got) and passes on what you do (PanelHost.toMain). */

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

const Store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* full */ } }
};
const Sound = { play() {} };
const PH = window.PanelHost;
const Host = {
  kind: 'panel', android: null,
  on() {}, emit() {}, post() {},
  pc(path, params) { try { PH.cmd(path, JSON.stringify(params || {})); } catch (e) { /* closing */ } return Promise.resolve({}); }
};
function toast() {}
const toMain = o => { try { PH.toMain(JSON.stringify(o)); } catch (e) { /* closing */ } };
const Room = { s: null, social(m) { toMain({ fn: 'social', m }); }, setQuiet(on) { toMain({ fn: 'quiet', on: !!on }); }, sendHost() {} };
window.Panel = {
  got(o) {
    const a = o.arg;
    if (o.fn === 'sync') {
      window.synced = true;
      Room.s = a.me;
      Side.log = a.log || [];
      Side.quiet = !!a.quiet;
      Side.drawQuiet();
      Side.setHud(a.hud !== false);
      Games.games = a.games || {}; Games.at = a.at || null; Games.where = a.where || {}; Games.hand = a.hand; Games.drawn = a.drawn; Games.hands = a.hands || {};
      if (Side.el) { Side.drawLog(); Games.draw(); Side.who(); }
    } else if (o.fn === 'hud') Side.setHud(!!a);
    else if (o.fn === 'quiet') { Side.quiet = !!a; Side.drawQuiet(); }
    else if (o.fn === 'add') Side.add(a);
    else if (o.fn === 'client') Games.client(a);
    else if (o.fn === 'reset') { Side.log = []; Games.games = {}; Games.at = null; Games.where = {}; Games.hand = null; Games.hands = {}; if (Side.el) { Side.drawLog(); Games.draw(); Side.who(); } }
  }
};

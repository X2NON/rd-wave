'use strict';
// ================================================================== Chess: two players, everyone watches
// Loaded before games.js, which lists it among the room's games. The host's copy keeps the real game (ChessSim);
// every device draws it (ChessView) and works out the legal moves itself, with the same rules, to show them.

const CH_START = 'rnbqkbnrpppppppp' + '.'.repeat(32) + 'PPPPPPPPRNBQKBNR';   // a8 … h8, a7 … h1
const CH_DOT = ['#f2ead8', '#3a3f4f'], CH_NAMES = ['White', 'Black'];
const CH_KN = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const CH_KG = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const CH_ROOK = [[-1, 0], [1, 0], [0, -1], [0, 1]], CH_BISHOP = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

/** The rules. A position is { b: 64 letters ('.' empty, capitals white), t: side to move (0 white, 1 black), c: castling 'KQkq', ep: en-passant square or -1 }. */
const Chess = {
  side(p) { return p === '.' ? -1 : (p < 'a' ? 0 : 1); },
  sq(i) { return 'abcdefgh'[i & 7] + (8 - (i >> 3)); },

  /** Is square i attacked by side `by`? */
  attacked(b, i, by) {
    const r = i >> 3, c = i & 7;
    const has = (rr, cc, kinds) => {
      if (rr < 0 || rr > 7 || cc < 0 || cc > 7) return false;
      const p = b[rr * 8 + cc];
      return p !== '.' && Chess.side(p) === by && kinds.includes(p.toLowerCase());
    };
    const pr = by === 0 ? r + 1 : r - 1;   // a white pawn attacks the row above it
    if (has(pr, c - 1, 'p') || has(pr, c + 1, 'p')) return true;
    for (const [dr, dc] of CH_KN) if (has(r + dr, c + dc, 'n')) return true;
    for (const [dr, dc] of CH_KG) if (has(r + dr, c + dc, 'k')) return true;
    for (const [dirs, kinds] of [[CH_ROOK, 'rq'], [CH_BISHOP, 'bq']]) {
      for (const [dr, dc] of dirs) {
        let rr = r + dr, cc = c + dc;
        while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
          const p = b[rr * 8 + cc];
          if (p !== '.') { if (Chess.side(p) === by && kinds.includes(p.toLowerCase())) return true; break; }
          rr += dr; cc += dc;
        }
      }
    }
    return false;
  },
  inCheck(pos, s) { const k = pos.b.indexOf(s === 0 ? 'K' : 'k'); return k >= 0 && Chess.attacked(pos.b, k, 1 - s); },

  /** Every move the side to move could make, before checking that it doesn't leave its own king in check. */
  pseudo(pos) {
    const b = pos.b, t = pos.t, out = [];
    const enemy = j => b[j] !== '.' && Chess.side(b[j]) !== t;
    for (let i = 0; i < 64; i++) {
      const p = b[i];
      if (p === '.' || Chess.side(p) !== t) continue;
      const r = i >> 3, c = i & 7, k = p.toLowerCase();
      if (k === 'p') {
        const dir = t === 0 ? -1 : 1, last = t === 0 ? 0 : 7, home = t === 0 ? 6 : 1;
        const add = (to, ep) => {
          if ((to >> 3) === last) for (const q of 'qrbn') out.push({ f: i, t: to, p: q });
          else out.push(ep ? { f: i, t: to, ep: true } : { f: i, t: to });
        };
        const one = i + dir * 8;
        if (b[one] === '.') {
          add(one);
          if (r === home && b[one + dir * 8] === '.') out.push({ f: i, t: one + dir * 8 });
        }
        for (const dc of [-1, 1]) {
          const cc = c + dc;
          if (cc < 0 || cc > 7) continue;
          const to = (r + dir) * 8 + cc;
          if (enemy(to)) add(to);
          else if (to === pos.ep) add(to, true);
        }
      } else if (k === 'n' || k === 'k') {
        for (const [dr, dc] of k === 'n' ? CH_KN : CH_KG) {
          const rr = r + dr, cc = c + dc;
          if (rr < 0 || rr > 7 || cc < 0 || cc > 7) continue;
          const to = rr * 8 + cc;
          if (b[to] === '.' || enemy(to)) out.push({ f: i, t: to });
        }
        if (k === 'k') Chess.castles(pos, i, out);
      } else {
        const dirs = k === 'r' ? CH_ROOK : k === 'b' ? CH_BISHOP : CH_ROOK.concat(CH_BISHOP);
        for (const [dr, dc] of dirs) {
          let rr = r + dr, cc = c + dc;
          while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
            const to = rr * 8 + cc;
            if (b[to] === '.') out.push({ f: i, t: to });
            else { if (enemy(to)) out.push({ f: i, t: to }); break; }
            rr += dr; cc += dc;
          }
        }
      }
    }
    return out;
  },
  castles(pos, i, out) {
    const b = pos.b, t = pos.t, home = t === 0 ? 60 : 4, foe = 1 - t;
    if (i !== home || Chess.attacked(b, home, foe)) return;
    const rook = t === 0 ? 'R' : 'r';
    if (pos.c.includes(t === 0 ? 'K' : 'k') && b[home + 1] === '.' && b[home + 2] === '.' && b[home + 3] === rook &&
      !Chess.attacked(b, home + 1, foe) && !Chess.attacked(b, home + 2, foe)) out.push({ f: i, t: home + 2, castle: 'K' });
    if (pos.c.includes(t === 0 ? 'Q' : 'q') && b[home - 1] === '.' && b[home - 2] === '.' && b[home - 3] === '.' && b[home - 4] === rook &&
      !Chess.attacked(b, home - 1, foe) && !Chess.attacked(b, home - 2, foe)) out.push({ f: i, t: home - 2, castle: 'Q' });
  },

  /** The position after move m, with what it took (cap) and whether a pawn moved. */
  apply(pos, m) {
    const b = pos.b.split(''), t = pos.t, p = b[m.f];
    let cap = b[m.t];
    b[m.t] = p; b[m.f] = '.';
    if (m.ep) { const j = m.t + (t === 0 ? 8 : -8); cap = b[j]; b[j] = '.'; }
    if (m.p) b[m.t] = t === 0 ? m.p.toUpperCase() : m.p;
    if (m.castle) {
      const home = t === 0 ? 60 : 4;
      const [rf, rt] = m.castle === 'K' ? [home + 3, home + 1] : [home - 4, home - 1];
      b[rt] = b[rf]; b[rf] = '.';
    }
    let c = pos.c;
    if (p === 'K') c = c.replace(/[KQ]/g, '');
    if (p === 'k') c = c.replace(/[kq]/g, '');
    for (const [sq, right] of [[63, 'K'], [56, 'Q'], [7, 'k'], [0, 'q']]) if (m.f === sq || m.t === sq) c = c.replace(right, '');
    const pawn = p.toLowerCase() === 'p';
    const ep = pawn && Math.abs(m.t - m.f) === 16 ? (m.f + m.t) / 2 : -1;
    return { b: b.join(''), t: 1 - t, c, ep, cap: cap === '.' ? '' : cap, pawn };
  },

  legal(pos) {
    return Chess.pseudo(pos).filter(m => !Chess.inCheck(Chess.apply(pos, m), pos.t));
  },

  /** The move as it's written down: Nf3, exd5, O-O, e8=Q+ … */
  san(pos, m, legal) {
    const next = Chess.apply(pos, m);
    let s;
    if (m.castle) s = m.castle === 'K' ? 'O-O' : 'O-O-O';
    else {
      const p = pos.b[m.f].toUpperCase(), takes = next.cap ? 'x' : '';
      if (p === 'P') s = (takes ? 'abcdefgh'[m.f & 7] + 'x' : '') + Chess.sq(m.t) + (m.p ? '=' + m.p.toUpperCase() : '');
      else {
        const rivals = legal.filter(o => o.t === m.t && o.f !== m.f && pos.b[o.f] === pos.b[m.f]);
        let dis = '';
        if (rivals.length) {
          if (!rivals.some(o => (o.f & 7) === (m.f & 7))) dis = 'abcdefgh'[m.f & 7];
          else if (!rivals.some(o => (o.f >> 3) === (m.f >> 3))) dis = String(8 - (m.f >> 3));
          else dis = Chess.sq(m.f);
        }
        s = p + dis + takes + Chess.sq(m.t);
      }
    }
    if (Chess.inCheck(next, next.t)) s += Chess.legal(next).length ? '+' : '#';
    return s;
  },

  /** Too few pieces left for either side to mate. */
  bare(b) {
    const rest = [];
    for (let i = 0; i < 64; i++) if (b[i] !== '.' && b[i].toLowerCase() !== 'k') rest.push([b[i].toLowerCase(), ((i >> 3) + (i & 7)) & 1]);
    if (rest.length === 0) return true;
    if (rest.length === 1) return rest[0][0] === 'n' || rest[0][0] === 'b';
    return rest.every(x => x[0] === 'b') && rest.every(x => x[1] === rest[0][1]);   // only bishops, all on one colour
  }
};

class ChessSim {
  constructor(people, by) {
    this.id = 'chess';
    this.seats = [by, null];
    this.wins = [0, 0];
    this.round = 0;
    this.reset();
  }
  reset() {
    this.pos = { b: CH_START, t: 0, c: 'KQkq', ep: -1 };
    this.moves = []; this.last = null; this.end = null; this.half = 0; this.offer = -1;
    this.seen = {}; this.seen[this.key()] = 1;
    this.round++;
  }
  key() { return this.pos.b + this.pos.t + this.pos.c + this.pos.ep; }
  stop() {}
  input(by, op, d) {
    const me = this.seats.indexOf(by), both = !!(this.seats[0] && this.seats[1]);
    if (op === 'sit') {
      const i = d.seat === 1 ? 1 : 0;
      if (this.seats[i] || me >= 0) return false;
      this.seats[i] = by;
      return true;
    }
    if (op === 'again') {
      if (!this.end || me < 0) return false;
      this.seats.reverse(); this.wins.reverse();   // swap colours each game
      this.reset();
      return true;
    }
    if (me < 0 || !both || this.end) return false;
    if (op === 'resign') { this.end = { kind: 'resign', w: 1 - me }; this.wins[1 - me]++; return true; }
    if (op === 'draw') {
      if (this.offer === 1 - me) { this.end = { kind: 'agreed', w: -1 }; return true; }
      if (this.offer === me) return false;
      this.offer = me;
      return true;
    }
    if (op !== 'move' || me !== this.pos.t) return false;
    const legal = Chess.legal(this.pos);
    const m = legal.find(x => x.f === (d.f | 0) && x.t === (d.t | 0) && (!x.p || x.p === (/^[qrbn]$/.test(d.p) ? d.p : 'q')));
    if (!m) return false;
    const san = Chess.san(this.pos, m, legal);
    const next = Chess.apply(this.pos, m);
    this.half = next.pawn || next.cap ? 0 : this.half + 1;
    this.pos = { b: next.b, t: next.t, c: next.c, ep: next.ep };
    this.moves.push(san);
    this.last = { f: m.f, t: m.t };
    this.offer = -1;
    const k = this.key();
    this.seen[k] = (this.seen[k] || 0) + 1;
    if (!Chess.legal(this.pos).length) {
      if (Chess.inCheck(this.pos, this.pos.t)) { this.end = { kind: 'mate', w: me }; this.wins[me]++; }
      else this.end = { kind: 'stalemate', w: -1 };
    } else if (Chess.bare(this.pos.b)) this.end = { kind: 'material', w: -1 };
    else if (this.seen[k] >= 3) this.end = { kind: 'repeat', w: -1 };
    else if (this.half >= 100) this.end = { kind: 'fifty', w: -1 };
    return true;
  }
  leave(id) {
    const i = this.seats.indexOf(id);
    if (i < 0) return false;
    this.seats[i] = null;   // the game stays: someone else can sit down and carry on
    this.offer = -1;
    return true;
  }
  pub() {
    return { seats: this.seats.map(id => id ? { id, n: Games.nameOf(id) } : null), b: this.pos.b, t: this.pos.t, c: this.pos.c, ep: this.pos.ep,
      last: this.last, moves: this.moves, end: this.end, offer: this.offer, wins: this.wins, round: this.round };
  }
}

// ---------------- the pieces: plain shapes of our own, drawn on a 100 × 100 grid
const CH_BASE = 'M22 80h56a4 4 0 0 1 4 4v6H18v-6a4 4 0 0 1 4-4z';
const CH_SHAPES = {
  p: 'M50 16a13 13 0 1 1 0 26a13 13 0 1 1 0-26z M36 46h28l-3 7H39z M41 53h18c1 11 5 19 12 27H29c7-8 11-16 12-27z ' + CH_BASE,
  r: 'M27 16h10v8h8v-8h10v8h8v-8h10v19l-8 7v26l8 12H27l8-12V42l-8-7z ' + CH_BASE,
  n: 'M72 80C74 60 74 40 64 28L66 12L57 21C48 18 38 22 32 30C24 38 18 46 17 52C16 58 21 61 27 58L33 53C38 51 43 50 47 47C47 57 39 65 31 72L29 80z ' + CH_BASE,
  b: 'M50 8a6 6 0 1 1 0 12a6 6 0 1 1 0-12z M50 21c-11 9-17 19-16 30c1 7 7 11 16 11s15-4 16-11c1-11-5-21-16-30z M36 62h28l-3 7H39z M41 69h18c2 4 6 8 11 11H30c5-3 9-7 11-11z ' + CH_BASE,
  q: 'M20 23a5 5 0 1 1 0 10a5 5 0 1 1 0-10z M35 16a5 5 0 1 1 0 10a5 5 0 1 1 0-10z M50 12a5 5 0 1 1 0 10a5 5 0 1 1 0-10z M65 16a5 5 0 1 1 0 10a5 5 0 1 1 0-10z M80 23a5 5 0 1 1 0 10a5 5 0 1 1 0-10z ' +
    'M22 33L33 60L36 26L45 56L50 22L55 56L64 26L67 60L78 33L71 70H29z M29 70h42l2 9H27z ' + CH_BASE,
  k: 'M46 5h8v8h8v8h-8v8h-8v-8h-8v-8h8z M50 31c-8-5-30-6-30 12c0 11 8 19 9 27h42c1-8 9-16 9-27c0-18-22-17-30-12z M29 70h42l2 9H27z ' + CH_BASE
};
const CH_DETAIL = { r: 'M35 42h30', b: 'M57 31L46 44', k: 'M50 34v16', n: 'M58 32C64 46 65 62 61 76' };
const CH_DOTS = { n: [[40, 33, 2.8], [22, 53, 1.6]] };
let chPaths = null;
function chPath(k) {
  if (!chPaths) {
    chPaths = {};
    for (const x of Object.keys(CH_SHAPES)) chPaths[x] = { body: new Path2D(CH_SHAPES[x]), line: CH_DETAIL[x] ? new Path2D(CH_DETAIL[x]) : null };
  }
  return chPaths[k];
}
/** A piece with its top-left at (x, y), s across. */
function chPiece(x, px, py, s, p, alpha) {
  const k = p.toLowerCase(), white = p < 'a', P = chPath(k);
  x.save();
  if (alpha != null) x.globalAlpha = alpha;
  x.translate(px, py);
  x.scale(s / 100, s / 100);
  x.shadowColor = 'rgba(0,0,0,.45)'; x.shadowBlur = 6 * 100 / s; x.shadowOffsetY = 2 * 100 / s;
  const g = x.createLinearGradient(0, 10, 0, 90);
  if (white) { g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#ddd5c2'); } else { g.addColorStop(0, '#3d4252'); g.addColorStop(1, '#1b1e27'); }
  x.fillStyle = g;
  x.fill(P.body);
  x.shadowColor = 'transparent';
  x.lineJoin = 'round'; x.lineCap = 'round';
  x.strokeStyle = white ? '#1a1d26' : 'rgba(236,230,216,.85)';
  x.lineWidth = 3.4;
  x.stroke(P.body);
  if (P.line) x.stroke(P.line);
  for (const [cx, cy, r] of CH_DOTS[k] || []) { x.fillStyle = x.strokeStyle; x.beginPath(); x.arc(cx, cy, r, 0, 7); x.fill(); }
  x.restore();
}

class ChessView {
  constructor(area) {
    this.area = area;
    this.head = h('div.f-head');
    this.cv = h('canvas.g-canvas.ch-board');
    this.stage = h('div.g-stage.f-stage.ch-stage', null, this.cv);
    this.list = h('div.ch-moves');
    this.status = h('div.f-status');
    this.drawBtn = h('button.btn', { type: 'button', hidden: true, onclick: () => Games.tell('in', { op: 'draw' }) }, 'Offer draw');
    this.resignBtn = h('button.btn', { type: 'button', hidden: true, onclick: () => { if (this.resignAsk) { this.resignAsk = false; Games.tell('in', { op: 'resign' }); } else { this.resignAsk = true; this.resignBtn.textContent = 'Sure? Resign'; setTimeout(() => { this.resignAsk = false; this.resignBtn.textContent = 'Resign'; }, 3000); } } }, 'Resign');
    this.again = h('button.btn.primary', { type: 'button', hidden: true, onclick: () => Games.tell('in', { op: 'again' }) }, 'Play again');
    area.append(this.head, this.stage, this.list, h('div.f-foot', null, this.status, this.drawBtn, this.resignBtn, this.again));
    this.sel = -1; this.targets = []; this.drag = null; this.promo = null; this.anim = null; this.hover = -1;
    this.cv.addEventListener('pointerdown', e => this.down(e));
    this.cv.addEventListener('pointermove', e => this.move(e));
    this.cv.addEventListener('pointerup', e => this.up(e));
    this.cv.addEventListener('pointerleave', () => { this.hover = -1; });
    this.alive = true;
    const loop = () => { if (!this.alive) return; if (this.area.isConnected && Side.on) this.paint(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }
  stop() { this.alive = false; }
  mine() { const me = Games.meId(); return this.st ? this.st.seats.findIndex(p => p && p.id === me) : -1; }
  pos() { return { b: this.st.b, t: this.st.t, c: this.st.c, ep: this.st.ep }; }
  myTurn() { const st = this.st, m = this.mine(); return !!st && m >= 0 && m === st.t && !st.end && !!st.seats[0] && !!st.seats[1]; }
  key(e) { if (e.key === 'Escape') { this.sel = -1; this.targets = []; this.promo = null; } }

  geo() {
    const w = this.cv.clientWidth, hh = this.cv.clientHeight;
    const cs = Math.floor(Math.min(w, hh) / 8);
    return { w, hh, cs, x0: Math.round((w - cs * 8) / 2), y0: Math.round((hh - cs * 8) / 2), flip: this.mine() === 1 };
  }
  /** Board square (0 = a8) to its top-left corner on screen, and back. */
  at(i, g) { let r = i >> 3, c = i & 7; if (g.flip) { r = 7 - r; c = 7 - c; } return [g.x0 + c * g.cs, g.y0 + r * g.cs]; }
  square(e, g) {
    const rc = this.cv.getBoundingClientRect();
    let c = Math.floor((e.clientX - rc.left - g.x0) / g.cs), r = Math.floor((e.clientY - rc.top - g.y0) / g.cs);
    if (c < 0 || c > 7 || r < 0 || r > 7) return -1;
    if (g.flip) { r = 7 - r; c = 7 - c; }
    return r * 8 + c;
  }

  down(e) {
    if (!this.st) return;
    const g = this.geo(), i = this.square(e, g);
    if (this.promo) {
      const pick = this.promoAt(e, g);
      const pr = this.promo;
      this.promo = null;
      if (pick) this.send(pr.f, pr.t, pick);
      return;
    }
    if (this.sel >= 0 && this.targets.includes(i)) { this.go(this.sel, i); return; }
    if (i >= 0 && this.myTurn() && Chess.side(this.st.b[i]) === this.st.t) {
      this.sel = i;
      this.targets = Chess.legal(this.pos()).filter(m => m.f === i).map(m => m.t);
      this.drag = { i, x: e.clientX, y: e.clientY, moved: false };
      try { this.cv.setPointerCapture(e.pointerId); } catch (er) { /* fine */ }
      return;
    }
    this.sel = -1; this.targets = [];
  }
  move(e) {
    const g = this.geo();
    this.hover = this.square(e, g);
    if (!this.drag) return;
    const rc = this.cv.getBoundingClientRect();
    this.drag.px = e.clientX - rc.left; this.drag.py = e.clientY - rc.top;
    if (Math.hypot(e.clientX - this.drag.x, e.clientY - this.drag.y) > 5) this.drag.moved = true;
  }
  up(e) {
    const d = this.drag;
    this.drag = null;
    if (!d || !d.moved) return;   // a click: the piece stays picked up, waiting for where it goes
    const i = this.square(e, this.geo());
    if (this.targets.includes(i)) this.go(d.i, i);
  }
  /** A move from this device: a pawn reaching the far side asks what it becomes first. */
  go(f, t) {
    const p = this.st.b[f].toLowerCase(), row = t >> 3;
    if (p === 'p' && (row === 0 || row === 7)) { this.promo = { f, t }; return; }
    this.send(f, t, null);
  }
  send(f, t, p) {
    const pos = this.pos();
    const m = Chess.legal(pos).find(x => x.f === f && x.t === t && (!x.p || x.p === (p || 'q')));
    this.sel = -1; this.targets = [];
    if (!m) return;
    Games.tell('in', { op: 'move', f, t, p: p || undefined });
    // shown straight away; the host's copy follows (and puts it right if it disagrees)
    const next = Chess.apply(pos, m);
    this.anim = { f, t, p: pos.b[f], at: performance.now(), mine: true };
    this.st = Object.assign({}, this.st, { b: next.b, t: next.t, c: next.c, ep: next.ep, last: { f, t } });
    this.shown = (this.st.moves || []).length + 1;
  }
  promoAt(e, g) {
    const pr = this.promo, rc = this.cv.getBoundingClientRect();
    const [x, y0] = this.at(pr.t, g), down = (pr.t >> 3) === 0 ? !g.flip : g.flip;
    const ex = e.clientX - rc.left, ey = e.clientY - rc.top;
    if (ex < x || ex > x + g.cs) return null;
    const k = Math.floor(down ? (ey - y0) / g.cs : (y0 + g.cs - ey) / g.cs);
    return k >= 0 && k < 4 ? 'qrbn'[k] : null;
  }

  update(st) {
    const old = this.st, now = performance.now();
    const n = (st.moves || []).length;
    if (old && old.round === st.round && st.last && n === (this.shown || 0) + 1 && !(this.anim && this.anim.mine && this.anim.t === st.last.t && n === this.shown))
      this.anim = { f: st.last.f, t: st.last.t, p: st.b[st.last.t], at: now };
    if (!old || old.round !== st.round) { this.sel = -1; this.targets = []; this.promo = null; }
    const fresh = old && old.round === st.round && !old.end && st.end;
    this.st = st;
    this.shown = n;
    if (this.sel >= 0 && !this.myTurn()) { this.sel = -1; this.targets = []; }
    const me = Games.meId(), mine = this.mine(), both = !!(st.seats[0] && st.seats[1]);
    this.head.innerHTML = '';
    st.seats.forEach((p, i) => {
      this.head.append(h('div.f-seat' + (st.t === i && !st.end && both ? '.turn' : '') + (st.end && st.end.w === i ? '.won' : ''), { style: { '--c': i ? '#8f9bb8' : CH_DOT[0] } },
        h('span.f-dot.ch-dot' + (i ? '.ch-black' : '')),
        p ? h('b', null, p.n + (p.id === me ? ' (you)' : '')) : h('button.btn', { type: 'button', onclick: () => Games.tell('in', { op: 'sit', seat: i }) }, 'Play ' + CH_NAMES[i]),
        h('span.f-wins', { title: 'Wins' }, '★ ' + st.wins[i])));
    });
    // the moves so far, newest at the end
    this.list.innerHTML = '';
    (st.moves || []).forEach((m, i) => {
      if (i % 2 === 0) this.list.append(h('span.ch-no', null, (i / 2 + 1) + '.'));
      this.list.append(h('span' + (i === n - 1 ? '.ch-last' : ''), null, m));
    });
    this.list.hidden = !n;
    this.list.scrollLeft = this.list.scrollWidth;
    const name = i => st.seats[i] ? st.seats[i].n : CH_NAMES[i];
    const check = Chess.inCheck(this.pos(), st.t);
    let s;
    if (st.end) {
      const w = st.end.w, who = w === mine ? 'You win!' : name(w) + ' wins!';
      s = { mate: 'Checkmate. ' + who, resign: name(1 - w) + ' resigned. ' + who, stalemate: 'Stalemate: a draw.', fifty: 'A draw: 50 moves with no capture or pawn move.',
        repeat: 'A draw: the same position three times.', material: 'A draw: not enough pieces left to checkmate.', agreed: 'Draw agreed.' }[st.end.kind] || 'Game over.';
    } else if (!both) s = 'Waiting for a second player…';
    else if (st.t === mine) s = check ? 'Your move: you’re in check!' : 'Your move.';
    else s = name(st.t) + ' to move' + (check ? ' (in check)' : '') + (mine < 0 ? '.' : '…');
    if (!st.end && st.offer >= 0 && mine >= 0) s += st.offer === mine ? ' You offered a draw.' : ' ' + name(st.offer) + ' offers a draw.';
    this.status.textContent = s;
    this.status.classList.toggle('mine', this.myTurn());
    const playing = mine >= 0 && both && !st.end;
    this.drawBtn.hidden = !playing || st.offer === mine;
    this.drawBtn.textContent = st.offer >= 0 && st.offer !== mine ? 'Accept draw' : 'Offer draw';
    this.resignBtn.hidden = !playing;
    this.again.hidden = !st.end || mine < 0;
    if (fresh) {
      const w = st.end.w;
      if (w >= 0) setTimeout(() => {
        burst(this.stage, w ? ['#3d4252', '#8f9bb8', '#ffffff', '#ffd166'] : ['#ffffff', '#f2ead8', '#ffd166', '#8fd3ff']);
        banner(this.stage, st.end.kind === 'mate' ? 'Checkmate!' : (w === mine ? 'You win!' : name(w) + ' wins!'), w ? '#a9b4d0' : '#f2ead8');
      }, 250);
      else setTimeout(() => banner(this.stage, 'Draw', '#cfe0ff'), 250);
    }
  }

  paint() {
    const st = this.st;
    if (!st) return;
    const cv = this.cv, dpr = window.devicePixelRatio || 1, g = this.geo();
    if (!g.w || !g.hh || g.cs < 8) return;
    if (cv.width !== Math.round(g.w * dpr) || cv.height !== Math.round(g.hh * dpr)) { cv.width = Math.round(g.w * dpr); cv.height = Math.round(g.hh * dpr); }
    const x = cv.getContext('2d');
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    x.clearRect(0, 0, g.w, g.hh);
    const now = performance.now(), cs = g.cs;
    // the board
    x.save();
    roundRect(x, g.x0 - 3, g.y0 - 3, cs * 8 + 6, cs * 8 + 6, 8);
    x.fillStyle = '#2a3554'; x.fill();
    x.restore();
    for (let i = 0; i < 64; i++) {
      const [sx, sy] = this.at(i, g), light = (((i >> 3) + (i & 7)) & 1) === 0;
      x.fillStyle = light ? '#dfe5f2' : '#7d8fbf';
      x.fillRect(sx, sy, cs, cs);
      if (st.last && (i === st.last.f || i === st.last.t)) { x.fillStyle = 'rgba(255,209,102,.42)'; x.fillRect(sx, sy, cs, cs); }
      if (i === this.sel) { x.fillStyle = 'rgba(143,211,255,.55)'; x.fillRect(sx, sy, cs, cs); }
      if (this.drag && this.drag.moved && i === this.hover && this.targets.includes(i)) { x.strokeStyle = 'rgba(255,255,255,.85)'; x.lineWidth = 3; x.strokeRect(sx + 1.5, sy + 1.5, cs - 3, cs - 3); }
    }
    // file letters and rank numbers along two edges
    if (cs >= 26) {
      x.font = '600 ' + Math.max(9, Math.round(cs * .19)) + 'px ' + getComputedStyle(document.body).fontFamily;
      const light = i => (((i >> 3) + (i & 7)) & 1) === 0;
      for (let k = 0; k < 8; k++) {
        // letters along the bottom edge, numbers down the left, whichever way round the board is
        const bottom = (g.flip ? 0 : 56) + k, left = k * 8 + (g.flip ? 7 : 0);
        let [ax, ay] = this.at(bottom, g);
        x.fillStyle = light(bottom) ? '#7d8fbf' : '#dfe5f2';
        x.textAlign = 'right'; x.textBaseline = 'bottom';
        x.fillText('abcdefgh'[k], ax + cs - 3, ay + cs - 2);
        [ax, ay] = this.at(left, g);
        x.fillStyle = light(left) ? '#7d8fbf' : '#dfe5f2';
        x.textAlign = 'left'; x.textBaseline = 'top';
        x.fillText(String(8 - k), ax + 3, ay + 2);
      }
    }
    // a red glow under a king in check
    const pos = this.pos();
    if (Chess.inCheck(pos, pos.t)) {
      const k = pos.b.indexOf(pos.t === 0 ? 'K' : 'k'), [kx, ky] = this.at(k, g);
      const rg = x.createRadialGradient(kx + cs / 2, ky + cs / 2, cs * .1, kx + cs / 2, ky + cs / 2, cs * .62);
      rg.addColorStop(0, 'rgba(255,60,60,.95)'); rg.addColorStop(1, 'rgba(255,60,60,0)');
      x.fillStyle = rg; x.fillRect(kx, ky, cs, cs);
    }
    // the pieces (the one moving slides there; the one you're dragging follows the pointer)
    let a = this.anim, ak = 0;
    if (a) { ak = Math.min(1, (now - a.at) / 190); if (ak >= 1) a = this.anim = null; }
    const pad = cs * .06;
    for (let i = 0; i < 64; i++) {
      const p = st.b[i];
      if (p === '.') continue;
      if (a && i === a.t) continue;
      if (this.drag && this.drag.moved && i === this.drag.i) { const [sx, sy] = this.at(i, g); chPiece(x, sx + pad, sy + pad, cs - pad * 2, p, .3); continue; }
      const [sx, sy] = this.at(i, g);
      chPiece(x, sx + pad, sy + pad, cs - pad * 2, p);
    }
    if (a) {
      const [fx, fy] = this.at(a.f, g), [tx, ty] = this.at(a.t, g), e = 1 - Math.pow(1 - ak, 3);
      chPiece(x, fx + (tx - fx) * e + pad, fy + (ty - fy) * e + pad, cs - pad * 2, st.b[a.t] !== '.' ? st.b[a.t] : a.p);
    }
    // where the picked-up piece can go
    for (const t of this.targets) {
      const [sx, sy] = this.at(t, g);
      x.fillStyle = 'rgba(20,30,60,.38)';
      if (st.b[t] !== '.' || (st.b[this.sel] && st.b[this.sel].toLowerCase() === 'p' && t === st.ep)) {
        x.beginPath(); x.arc(sx + cs / 2, sy + cs / 2, cs * .47, 0, 7); x.arc(sx + cs / 2, sy + cs / 2, cs * .38, 0, 7, true); x.fill();
      } else { x.beginPath(); x.arc(sx + cs / 2, sy + cs / 2, cs * .15, 0, 7); x.fill(); }
    }
    if (this.drag && this.drag.moved && this.drag.px != null) chPiece(x, this.drag.px - cs * .55, this.drag.py - cs * .6, cs * 1.1, st.b[this.drag.i]);
    // a pawn on the far side: what does it become?
    if (this.promo) {
      const pr = this.promo, [px, py] = this.at(pr.t, g), down = (pr.t >> 3) === 0 ? !g.flip : g.flip;
      x.fillStyle = 'rgba(3,8,20,.55)'; x.fillRect(g.x0, g.y0, cs * 8, cs * 8);
      'qrbn'.split('').forEach((k, j) => {
        const yy = down ? py + j * cs : py - j * cs;
        x.fillStyle = '#f4f7ff'; roundRect(x, px + 2, yy + 2, cs - 4, cs - 4, 8); x.fill();
        chPiece(x, px + pad, yy + pad, cs - pad * 2, pos.t === 0 ? k.toUpperCase() : k);
      });
    }
  }
}

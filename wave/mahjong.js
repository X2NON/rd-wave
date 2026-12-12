// Mahjong: four seats round a table. People sit down; bots take the empty seats (and the seat of anyone who leaves),
// so one to four people can play. Hong Kong-style rules, kept simple: chow, pung, kong, and a win is any four sets
// and a pair (or seven pairs, or thirteen orphans). The host runs the table; each player only ever gets their own tiles.
//
// Tiles are numbers 0-33: 0-8 characters 1-9, 9-17 dots 1-9, 18-26 bamboo 1-9, 27-30 winds E S W N, 31-33 dragons red, green, white.

const MJ_WINDS = ['East', 'South', 'West', 'North'];
const MJ_WIND_CH = ['東', '南', '西', '北'];
const MJ_NUM_CH = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
const MJ_CLAIM_MS = 10000;   // how long people get to claim a discard
const MJ_BOT_MS = 900;       // how long a bot "thinks" (so the others can follow)
const MJ_WAIT = 75e3;        // how long one player can hold the table up before the others can move it on

function mjSuit(k) { return k < 27 ? Math.floor(k / 9) : 3; }   // 0 characters, 1 dots, 2 bamboo, 3 honours
function mjNum(k) { return k < 27 ? k % 9 + 1 : 0; }
function mjName(k) {
  if (k < 27) return mjNum(k) + ' ' + ['Characters', 'Dots', 'Bamboo'][mjSuit(k)];
  if (k < 31) return MJ_WINDS[k - 27] + ' Wind';
  return ['Red', 'Green', 'White'][k - 31] + ' Dragon';
}

// ------------------------------------------------------------------ the rules

const MJ = {
  counts(tiles) { const c = new Array(34).fill(0); for (const t of tiles) c[t]++; return c; },
  sorted(tiles) { return tiles.slice().sort((a, b) => a - b); },

  /** Every way to make n sets (pungs and chows) out of the counts c, using them all. */
  decomp(c, n) {
    let i = 0;
    while (i < 34 && !c[i]) i++;
    if (i === 34) return n === 0 ? [[]] : [];
    if (n === 0) return [];
    const out = [];
    if (c[i] >= 3) {
      c[i] -= 3;
      for (const d of this.decomp(c, n - 1)) out.push([{ k: 'pung', t: i }].concat(d));
      c[i] += 3;
    }
    if (i < 27 && i % 9 <= 6 && c[i + 1] && c[i + 2]) {
      c[i]--; c[i + 1]--; c[i + 2]--;
      for (const d of this.decomp(c, n - 1)) out.push([{ k: 'chow', t: i }].concat(d));
      c[i]++; c[i + 1]++; c[i + 2]++;
    }
    return out;
  },

  /** The ways a hand is complete: concealed tiles plus the melds already laid down (each one set). */
  splits(tiles, melds) {
    const need = 4 - melds.length;
    if (tiles.length !== need * 3 + 2) return [];
    const c = this.counts(tiles), out = [];
    for (let p = 0; p < 34; p++) {
      if (c[p] < 2) continue;
      c[p] -= 2;
      for (const d of this.decomp(c, need)) out.push({ pair: p, sets: d });
      c[p] += 2;
    }
    if (!melds.length && tiles.length === 14) {
      if (c.filter(x => x === 2).length === 7) out.push({ seven: true });
      const ends = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];
      if (ends.every(k => c[k] >= 1) && ends.reduce((a, k) => a + c[k], 0) === 14) out.push({ orphans: true });
    }
    return out;
  },
  wins(tiles, melds) { return this.splits(tiles, melds).length > 0; },

  /** What a winning hand is worth: the best reading of it. ctx: { self, seat, round, kongTile, lastTile } */
  score(tiles, melds, ctx) {
    let best = null;
    for (const sp of this.splits(tiles, melds)) {
      const f = this.fan(sp, tiles, melds, ctx);
      const total = f.reduce((a, x) => a + x[1], 0);
      if (!best || total > best.total) best = { fan: f, total };
    }
    return best;
  },
  fan(sp, tiles, melds, ctx) {
    if (sp.orphans) return [['Thirteen orphans', 13]].concat(ctx.self ? [['Self-drawn', 1]] : []);
    const f = [];
    if (ctx.self) f.push(['Self-drawn', 1]);
    if (melds.every(m => !m.open) && !ctx.self) f.push(['Concealed hand', 1]);
    const all = tiles.concat(...melds.map(m => m.k === 'chow' ? [m.t, m.t + 1, m.t + 2] : [m.t, m.t, m.t]));
    const suits = new Set(all.filter(t => t < 27).map(mjSuit)), honours = all.some(t => t >= 27);
    if (sp.seven) f.push(['Seven pairs', 4]);
    else {
      const sets = sp.sets.concat(melds.map(m => ({ k: m.k === 'chow' ? 'chow' : 'pung', t: m.t })));
      if (sets.every(s => s.k === 'chow')) f.push(['All chows', 1]);
      if (sets.every(s => s.k === 'pung')) f.push(['All pungs', 3]);
      for (const s of sets) {
        if (s.k !== 'pung') continue;
        if (s.t >= 31) f.push([['Red', 'Green', 'White'][s.t - 31] + ' dragons', 1]);
        if (s.t === 27 + ctx.seat) f.push(['Seat wind', 1]);
        if (s.t === 27 + ctx.round) f.push(['Round wind', 1]);
      }
    }
    if (!suits.size) f.push(['All honours', 10]);
    else if (suits.size === 1) f.push(honours ? ['Mixed one suit', 3] : ['Pure one suit', 6]);
    if (ctx.kongTile) f.push(['Won on a kong tile', 1]);
    if (ctx.lastTile) f.push(['Last tile of the wall', 1]);
    return f;
  },
  value(total) { return Math.pow(2, Math.min(total, 8)); },

  /** The chows the next player could make with t: the lowest tile of each run. */
  chows(tiles, t) {
    if (t >= 27) return [];
    const c = this.counts(tiles), n = t % 9, out = [];
    for (let s = t - 2; s <= t; s++) {
      if (s < t - n || s + 2 > t - n + 8) continue;   // the run stays in the suit
      const need = [s, s + 1, s + 2].filter(x => x !== t);
      if (need.every(x => c[x] > 0)) out.push(s);
    }
    return out;
  },

  /** Which tile a bot (or someone away) throws: the one that fits least with the rest. */
  worst(tiles, melds, seat, round) {
    const c = this.counts(tiles);
    let pick = tiles[0], low = Infinity;
    for (const t of new Set(tiles)) {
      let v = c[t] >= 3 ? 9 : c[t] === 2 ? 5 : 0;
      if (t < 27) {
        const n = t % 9;
        if (n >= 1 && c[t - 1]) v += 3;
        if (n <= 7 && c[t + 1]) v += 3;
        if (n >= 2 && c[t - 2]) v += 1.5;
        if (n <= 6 && c[t + 2]) v += 1.5;
        if (n === 0 || n === 8) v -= .5;
      } else if (c[t] >= 2 && (t >= 31 || t === 27 + seat || t === 27 + round)) v += 2;
      if (v < low || (v === low && t > pick)) { low = v; pick = t; }
    }
    return pick;
  }
};

// ------------------------------------------------------------------ the table (run by the host)

class MahjongSim {
  constructor(people, by) {
    this.id = 'mahjong';
    this.seats = [{ id: by, bot: false }, null, null, null];
    this.scores = [0, 0, 0, 0];
    this.phase = 'lobby';
    this.dealer = 0; this.rot = 0; this.handNo = 0;
    this.log = ['Sit down, then deal. Bots take the empty seats.'];
    this.timers = [];
    this.hands = {};
    this.moved = Date.now();
  }
  stop() { for (const t of this.timers) clearTimeout(t); this.timers = []; }
  later(ms, fn) { const t = setTimeout(() => { this.timers = this.timers.filter(x => x !== t); fn(); }, ms); this.timers.push(t); }
  drawnFor() { return null; }   // the drawn tile goes with each player's own tiles
  seatOf(id) { return this.seats.findIndex(s => s && !s.bot && s.id === id); }
  name(i) { const s = this.seats[i]; return !s ? 'Empty' : s.bot ? 'Bot ' + (i + 1) : Games.nameOf(s.id); }
  wind(i) { return (i - this.dealer + 4) % 4; }
  round() { return Math.floor(this.rot / 4) % 4; }
  say(t) { this.log.push(t); if (this.log.length > 6) this.log.shift(); }
  humans() { return this.seats.filter(s => s && !s.bot).length; }

  deal() {
    if (this.passDeal) { this.dealer = (this.dealer + 1) % 4; this.rot++; this.passDeal = false; }
    for (let i = 0; i < 4; i++) if (!this.seats[i]) this.seats[i] = { id: null, bot: true };
    const wall = [];
    for (let k = 0; k < 34; k++) for (let n = 0; n < 4; n++) wall.push(k);
    this.wall = shuffle(wall);
    this.tiles = [0, 1, 2, 3].map(() => this.wall.splice(0, 13));
    this.melds = [[], [], [], []];
    this.disc = [[], [], [], []];
    this.drew = [null, null, null, null];
    this.claim = null; this.last = null; this.result = null; this.kongTile = false;
    this.phase = 'play';
    this.handNo++;
    this.turn = this.dealer;
    this.say('Hand ' + this.handNo + ': ' + this.name(this.dealer) + ' deals (East).');
    this.draw(this.dealer);
  }
  /** The next tile from the wall; none left: nobody wins this hand. */
  draw(i) {
    if (!this.wall.length) { this.endHand(null); return false; }
    const t = this.wall.pop();
    this.tiles[i].push(t);
    this.drew[i] = t;
    this.turn = i;
    this.after();
    return true;
  }
  /** After every change: a bot whose turn it is takes it in a moment. */
  after() {
    this.moved = Date.now();
    if (this.phase === 'play' && !this.claim && this.seats[this.turn].bot) {
      const hand = this.handNo, turn = this.turn, n = this.tiles[turn].length;
      this.later(MJ_BOT_MS, () => {
        if (this.phase !== 'play' || this.claim || this.handNo !== hand || this.turn !== turn || this.tiles[turn].length !== n || !this.seats[turn].bot) return;
        this.botTurn(turn);
        Games.publish('mahjong');
      });
    }
  }
  botTurn(i) {
    const tiles = this.tiles[i], melds = this.melds[i];
    if (MJ.wins(tiles, melds)) { this.endHand(i, { self: true }); return; }
    const c = MJ.counts(tiles);
    const k = c.findIndex(x => x === 4);
    if (k >= 0 && this.wall.length) { this.kong(i, k); return; }
    this.discard(i, MJ.worst(tiles, melds, this.wind(i), this.round()));
  }
  kong(i, t) {
    const c = MJ.counts(this.tiles[i]);
    const up = this.melds[i].find(m => m.k === 'pung' && m.t === t && m.open);
    if (c[t] === 4) { this.take(i, t, 4); this.melds[i].push({ k: 'kong', t, open: false }); }
    else if (up && c[t] >= 1) { this.take(i, t, 1); up.k = 'kong'; }
    else return false;
    this.say(this.name(i) + ' made a kong of ' + mjName(t) + '.');
    this.drew[i] = null;
    if (this.draw(i)) this.kongTile = true;
    return true;
  }
  take(i, t, n) { for (let k = 0; k < n; k++) this.tiles[i].splice(this.tiles[i].indexOf(t), 1); }
  discard(i, t) {
    if (!this.tiles[i].includes(t)) return false;
    this.take(i, t, 1);
    this.disc[i].push(t);
    this.drew[i] = null;
    this.kongTile = false;
    this.last = { seat: i, t, n: this.disc[i].length - 1 };
    this.openClaim(i, t);
    return true;
  }

  /** Who could use the discard: Mahjong (anyone), pung or kong (anyone), chow (only the next player). */
  openClaim(from, t) {
    const opts = {};
    for (let d = 1; d < 4; d++) {
      const j = (from + d) % 4, tiles = this.tiles[j], c = MJ.counts(tiles), o = {};
      if (MJ.wins(tiles.concat(t), this.melds[j])) o.win = true;
      if (c[t] >= 2) o.pung = true;
      if (c[t] >= 3 && this.wall.length) o.kong = true;
      if (d === 1) { const ch = MJ.chows(tiles, t); if (ch.length) o.chow = ch; }
      if (Object.keys(o).length) opts[j] = o;
    }
    const seats = Object.keys(opts).map(Number);
    if (!seats.length) { this.next(from); return; }
    this.claim = { from, t, opts, resp: {}, ends: Date.now() + MJ_CLAIM_MS };
    for (const j of seats) if (this.seats[j].bot) this.claim.resp[j] = this.botClaim(j, opts[j], t);
    this.moved = Date.now();
    if (this.pending().length) {
      const cl = this.claim;
      this.later(MJ_CLAIM_MS + 50, () => { if (this.claim === cl) { this.resolve(); Games.publish('mahjong'); } });
    } else this.later(MJ_BOT_MS * .7, () => { if (this.claim) { this.resolve(); Games.publish('mahjong'); } });
  }
  pending() { return this.claim ? Object.keys(this.claim.opts).map(Number).filter(j => !(j in this.claim.resp)) : []; }
  botClaim(j, o, t) {
    if (o.win) return { k: 'win' };
    const open = this.melds[j].some(m => m.open);
    const worth = t >= 31 || t === 27 + this.wind(j) || t === 27 + this.round();
    if (o.kong) return { k: 'kong' };
    if (o.pung && (worth || open || Math.random() < .45)) return { k: 'pung' };
    if (o.chow && (open || Math.random() < .3)) return { k: 'chow', s: o.chow[0] };
    return { k: 'pass' };
  }
  /** Everyone has answered (or the time ran out): Mahjong beats pung and kong, which beat chow. */
  resolve() {
    const cl = this.claim;
    if (!cl) return;
    this.claim = null;
    const order = [1, 2, 3].map(d => (cl.from + d) % 4);
    const pick = k => order.find(j => cl.resp[j] && cl.resp[j].k === k);
    let j;
    if ((j = pick('win')) !== undefined) {
      this.tiles[j].push(cl.t);
      this.disc[cl.from].pop();
      this.endHand(j, { self: false, from: cl.from, t: cl.t });
      return;
    }
    j = pick('kong');
    if (j === undefined) j = pick('pung');
    if (j !== undefined) {
      const kong = cl.resp[j].k === 'kong';
      this.disc[cl.from].pop();
      this.take(j, cl.t, kong ? 3 : 2);
      this.melds[j].push({ k: kong ? 'kong' : 'pung', t: cl.t, open: true });
      this.say(this.name(j) + ' called ' + (kong ? 'kong' : 'pung') + ' on ' + mjName(cl.t) + '.');
      this.last = null;
      this.turn = j;
      if (kong) { if (this.draw(j)) this.kongTile = true; }
      else this.after();
      return;
    }
    if ((j = pick('chow')) !== undefined) {
      const s = cl.resp[j].s;
      this.disc[cl.from].pop();
      for (const x of [s, s + 1, s + 2]) if (x !== cl.t) this.take(j, x, 1);
      this.melds[j].push({ k: 'chow', t: s, open: true });
      this.say(this.name(j) + ' called chow.');
      this.last = null;
      this.turn = j;
      this.after();
      return;
    }
    this.next(cl.from);
  }
  next(from) { this.draw((from + 1) % 4); }

  endHand(w, how) {
    this.phase = 'done';
    this.claim = null;
    const reveal = this.tiles.map(t => MJ.sorted(t));
    if (w === null) {
      this.result = { w: null, reveal, melds: this.melds };
      this.say('The wall is empty: nobody wins this hand.');
    } else {
      const sc = MJ.score(this.tiles[w], this.melds[w], { self: how.self, seat: this.wind(w), round: this.round(), kongTile: how.self && this.kongTile, lastTile: !this.wall.length });
      const v = MJ.value(sc.total), pay = [0, 0, 0, 0];
      if (how.self) for (let i = 0; i < 4; i++) { if (i !== w) { pay[i] -= v; pay[w] += v; } }
      else { pay[how.from] -= v * 2; pay[w] += v * 2; }
      for (let i = 0; i < 4; i++) this.scores[i] += pay[i];
      const wt = how.self ? this.drew[w] : how.t;
      this.result = { w, t: wt === undefined ? null : wt, self: !!how.self, from: how.self ? null : how.from, fan: sc.fan, total: sc.total, value: v, pay, reveal, melds: this.melds };
      this.say(this.name(w) + ' wins' + (how.self ? ' (self-drawn)' : ' on ' + this.name(how.from) + '’s discard') + ': ' + sc.total + ' fan.');
    }
    // the deal moves on (at the next deal, so the winds stay as they were while everyone looks) unless the dealer won, or nobody did
    this.passDeal = w !== null && w !== this.dealer;
    this.moved = Date.now();
  }

  /** Someone has held the table up a while: move it on for them (throw their loosest tile). */
  stuck() {
    if (this.phase !== 'play' || this.claim) return null;
    const s = this.seats[this.turn];
    return s && !s.bot && Date.now() - this.moved > MJ_WAIT ? this.turn : null;
  }

  input(by, op, d) {
    const ok = this.input1(by, op, d || {});
    if (ok && op !== 'sit' && op !== 'stand') this.moved = Date.now();
    return ok;
  }
  input1(by, op, d) {
    const me = this.seatOf(by);
    if (op === 'sit') {
      if (me >= 0) return false;
      const i = d.seat | 0;
      if (i < 0 || i > 3) return false;
      const s = this.seats[i];
      if (s && !s.bot) return false;
      if (this.phase === 'lobby' && s) return false;
      this.seats[i] = { id: by, bot: false };   // in a game: takes the bot's tiles as they are
      this.say(Games.nameOf(by) + ' sat down' + (s ? ' in place of Bot ' + (i + 1) : '') + '.');
      if (this.phase === 'play') this.after();
      return true;
    }
    if (op === 'stand') { if (me < 0) return false; this.leave(by); return true; }
    if (op === 'deal') {
      if (me < 0 || (this.phase !== 'lobby' && this.phase !== 'done')) return false;
      this.deal();
      return true;
    }
    if (op === 'skip') {
      const i = this.stuck();
      if (i === null || i === me || (me < 0 && !this.humans())) return false;
      this.say(Games.nameOf(by) + ' moved the game on: ' + this.name(i) + ' seems to be away.');
      this.discard(i, this.drew[i] !== null ? this.drew[i] : MJ.worst(this.tiles[i], this.melds[i], this.wind(i), this.round()));
      return true;
    }
    if (me < 0 || this.phase !== 'play') return false;
    // a discard on the table: claim it, or pass
    if (this.claim) {
      const o = this.claim.opts[me];
      if (!o || me in this.claim.resp) return false;
      if (op === 'pass') this.claim.resp[me] = { k: 'pass' };
      else if (op === 'win' && o.win) this.claim.resp[me] = { k: 'win' };
      else if (op === 'pung' && o.pung) this.claim.resp[me] = { k: 'pung' };
      else if (op === 'kong' && o.kong) this.claim.resp[me] = { k: 'kong' };
      else if (op === 'chow' && o.chow && o.chow.includes(d.s | 0)) this.claim.resp[me] = { k: 'chow', s: d.s | 0 };
      else return false;
      // nobody better can still answer: settle it now
      if (!this.pending().length) this.resolve();
      return true;
    }
    if (this.turn !== me) return false;
    const tiles = this.tiles[me];
    if (op === 'win') { if (!MJ.wins(tiles, this.melds[me])) return false; this.endHand(me, { self: true }); return true; }
    if (op === 'kong') { if (!this.wall.length) return false; return this.kong(me, d.t | 0); }
    if (op === 'discard') { if (tiles.length % 3 !== 2) return false; return this.discard(me, d.t | 0); }
    return false;
  }
  /** Out of the game: a bot plays on with their tiles (before the deal: the seat is free again). */
  leave(id) {
    const i = this.seatOf(id);
    if (i < 0) return false;
    if (this.phase === 'lobby') this.seats[i] = null;
    else {
      this.seats[i] = { id: null, bot: true };
      this.say(Games.nameOf(id) + ' left: Bot ' + (i + 1) + ' plays on.');
      if (this.claim && this.claim.opts[i] && !(i in this.claim.resp)) {
        this.claim.resp[i] = this.botClaim(i, this.claim.opts[i], this.claim.t);
        if (!this.pending().length) this.resolve();
      }
      this.after();
    }
    return true;
  }

  /** What one player may do now (only they see it). */
  optsFor(i) {
    if (this.phase !== 'play') return null;
    if (this.claim) {
      const o = this.claim.opts[i];
      return o && !(i in this.claim.resp) ? { claim: o, t: this.claim.t } : null;
    }
    if (this.turn !== i || this.tiles[i].length % 3 !== 2) return null;
    const c = MJ.counts(this.tiles[i]), kongs = [];
    if (this.wall.length) {
      for (let k = 0; k < 34; k++) if (c[k] === 4) kongs.push(k);
      for (const m of this.melds[i]) if (m.k === 'pung' && m.open && c[m.t]) kongs.push(m.t);
    }
    return { discard: true, win: MJ.wins(this.tiles[i], this.melds[i]), kongs };
  }
  pub() {
    const now = Date.now(), live = this.phase !== 'lobby';
    this.hands = {};
    if (live) for (let i = 0; i < 4; i++) {
      const s = this.seats[i];
      if (s && !s.bot) this.hands[s.id] = { seat: i, tiles: MJ.sorted(this.tiles[i]), drew: this.drew[i], opts: this.optsFor(i), hand: this.handNo };
    }
    const stuck = this.stuck();
    return {
      phase: this.phase, hand: this.handNo, dealer: this.dealer, round: this.round(), turn: live ? this.turn : null, wall: live ? this.wall.length : 0,
      seats: this.seats.map((s, i) => s ? {
        id: s.bot ? null : s.id, bot: s.bot, n: this.name(i), wind: this.wind(i), score: this.scores[i],
        count: live ? this.tiles[i].length : 0, melds: live ? this.melds[i] : [], disc: live ? this.disc[i] : [], drew: live && this.drew[i] !== null
      } : null),
      last: this.last,
      claim: this.claim ? { from: this.claim.from, t: this.claim.t, left: Math.max(0, this.claim.ends - now), waiting: this.pending() } : null,
      result: this.result, log: this.log, waiting: stuck
    };
  }
}

// ------------------------------------------------------------------ the tiles, drawn

const MJ_FONT = "'Microsoft YaHei','PingFang SC','Noto Sans CJK SC','Source Han Sans SC','Noto Sans SC',sans-serif";
const MJ_BLUE = '#1d5bb8', MJ_GREEN = '#17844a', MJ_RED = '#c62f2c', MJ_INK = '#1c2a44';
const mjSvgCache = {};

function mjDots(n) {
  const L = {
    1: [[15, 19, 9]], 2: [[15, 11, 5], [15, 28, 5]], 3: [[8, 9, 4.3], [15, 19, 4.3], [22, 29, 4.3]],
    4: [[9, 11, 4.4], [21, 11, 4.4], [9, 27, 4.4], [21, 27, 4.4]], 5: [[9, 10, 4], [21, 10, 4], [15, 19, 4], [9, 28, 4], [21, 28, 4]],
    6: [[9, 9, 3.9], [21, 9, 3.9], [9, 19.5, 3.9], [21, 19.5, 3.9], [9, 30, 3.9], [21, 30, 3.9]],
    7: [[7, 7, 3.3], [15, 10.5, 3.3], [23, 14, 3.3], [9, 23, 3.5], [21, 23, 3.5], [9, 31.5, 3.5], [21, 31.5, 3.5]],
    8: [[9, 7, 3.4], [21, 7, 3.4], [9, 15.3, 3.4], [21, 15.3, 3.4], [9, 23.6, 3.4], [21, 23.6, 3.4], [9, 32, 3.4], [21, 32, 3.4]],
    9: [[7, 9, 3.5], [15, 9, 3.5], [23, 9, 3.5], [7, 19.5, 3.5], [15, 19.5, 3.5], [23, 19.5, 3.5], [7, 30, 3.5], [15, 30, 3.5], [23, 30, 3.5]]
  }[n];
  const col = (i) => {
    if (n === 1) return MJ_RED;
    if (n === 2) return i ? MJ_BLUE : MJ_GREEN;
    if (n === 3) return [MJ_BLUE, MJ_RED, MJ_GREEN][i];
    if (n === 4) return i === 0 || i === 3 ? MJ_BLUE : MJ_GREEN;
    if (n === 5) return i === 2 ? MJ_RED : i === 0 || i === 4 ? MJ_BLUE : MJ_GREEN;
    if (n === 6) return i < 2 ? MJ_GREEN : MJ_RED;
    if (n === 7) return i < 3 ? MJ_GREEN : MJ_RED;
    if (n === 8) return MJ_BLUE;
    return [MJ_BLUE, MJ_RED, MJ_GREEN][Math.floor(i / 3)];
  };
  return L.map(([x, y, r], i) => {
    const c = col(i);
    return '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + c + '"/>' +
      '<circle cx="' + x + '" cy="' + y + '" r="' + (r * .62).toFixed(2) + '" fill="none" stroke="#f6f1e3" stroke-width="' + (r * .2).toFixed(2) + '"/>' +
      '<circle cx="' + x + '" cy="' + y + '" r="' + (r * .22).toFixed(2) + '" fill="#f6f1e3"/>' +
      (n === 1 ? '<circle cx="15" cy="19" r="6.4" fill="none" stroke="' + MJ_GREEN + '" stroke-width="1.3"/>' : '');
  }).join('');
}
function mjStick(x, y, hgt, c) {
  const w = 3.4;
  return '<rect x="' + (x - w / 2) + '" y="' + (y - hgt / 2) + '" width="' + w + '" height="' + hgt + '" rx="1.6" fill="' + c + '"/>' +
    '<rect x="' + (x - w / 2 - .6) + '" y="' + (y - .7) + '" width="' + (w + 1.2) + '" height="1.4" rx=".7" fill="' + c + '"/>' +
    '<path d="M' + x + ' ' + (y - hgt / 2 + 1.6) + 'V' + (y + hgt / 2 - 1.6) + '" stroke="#f6f1e3" stroke-width=".7" opacity=".55"/>';
}
function mjBamboo(n) {
  if (n === 1) {   // one tall stalk with leaves
    return mjStick(15, 20, 26, MJ_GREEN) + '<path d="M15 12c-5-1-8-4-9-7 4 0 7 2 9 5zM15 17c5-1 8-4 9-7-4 0-7 2-9 5z" fill="' + MJ_GREEN + '"/><circle cx="15" cy="6" r="2.4" fill="' + MJ_RED + '"/>';
  }
  const G = MJ_GREEN, R = MJ_RED;
  const L = {
    2: [[15, 11, 12, G], [15, 28, 12, G]],
    3: [[15, 11, 12, G], [9, 28, 12, G], [21, 28, 12, G]],
    4: [[9, 11, 12, G], [21, 11, 12, G], [9, 28, 12, G], [21, 28, 12, G]],
    5: [[8, 11, 12, G], [22, 11, 12, G], [15, 19.5, 12, R], [8, 28, 12, G], [22, 28, 12, G]],
    6: [[7.5, 11, 12, G], [15, 11, 12, G], [22.5, 11, 12, G], [7.5, 28, 12, R], [15, 28, 12, R], [22.5, 28, 12, R]],
    7: [[15, 8, 10, R], [7.5, 20, 9, G], [15, 20, 9, G], [22.5, 20, 9, G], [7.5, 31, 9, G], [15, 31, 9, G], [22.5, 31, 9, G]],
    8: [[6, 11, 12, G], [12, 11, 12, G], [18, 11, 12, G], [24, 11, 12, G], [6, 28, 12, R], [12, 28, 12, R], [18, 28, 12, R], [24, 28, 12, R]],
    9: [[7.5, 8, 9, G], [15, 8, 9, R], [22.5, 8, 9, G], [7.5, 19.5, 9, G], [15, 19.5, 9, R], [22.5, 19.5, 9, G], [7.5, 31, 9, G], [15, 31, 9, R], [22.5, 31, 9, G]]
  }[n];
  return L.map(([x, y, hh, c]) => mjStick(x, y, hh, c)).join('');
}
function mjText(t, x, y, size, color, weight) {
  return '<text x="' + x + '" y="' + y + '" font-family="' + MJ_FONT + '" font-size="' + size + '" font-weight="' + (weight || 700) + '" fill="' + color + '" text-anchor="middle">' + t + '</text>';
}
/** One tile as an SVG picture (k: 0-33; -1: face down). */
function mjSvg(k) {
  if (mjSvgCache[k]) return mjSvgCache[k];
  let face;
  const body = '<rect x="1" y="2.6" width="28" height="36.4" rx="4" fill="#b8ab88"/><rect x="1" y="1" width="28" height="36" rx="4" fill="#f6f1e3" stroke="#d3c8ab" stroke-width=".8"/>';
  if (k < 0) {
    face = '<rect x="1" y="2.6" width="28" height="36.4" rx="4" fill="#0f4a35"/><rect x="1" y="1" width="28" height="36" rx="4" fill="#1f7a55"/><rect x="4.5" y="4.5" width="21" height="29" rx="2.5" fill="none" stroke="#5fbf93" stroke-width=".9" opacity=".7"/>';
    return (mjSvgCache[k] = '<svg viewBox="0 0 30 40" aria-hidden="true">' + face + '</svg>');
  }
  const s = mjSuit(k), n = mjNum(k);
  if (s === 1) face = mjDots(n);
  else if (s === 2) face = mjBamboo(n);
  else if (s === 0) face = mjText(MJ_NUM_CH[n - 1], 15, 17, 13, MJ_INK) + mjText('萬', 15, 33, 13, MJ_RED) + mjText(String(n), 4.6, 7.6, 5.5, '#7a7466', 600);
  else if (k < 31) face = mjText(MJ_WIND_CH[k - 27], 15, 27, 19, MJ_INK) + mjText('ESWN'[k - 27], 4.8, 7.8, 5.5, '#7a7466', 600);
  else if (k === 31) face = mjText('中', 15, 27, 20, MJ_RED);
  else if (k === 32) face = mjText('發', 15, 27, 19, MJ_GREEN);
  else face = '<rect x="6" y="7" width="18" height="24" rx="2" fill="none" stroke="' + MJ_BLUE + '" stroke-width="1.8"/><rect x="9" y="10" width="12" height="18" rx="1" fill="none" stroke="' + MJ_BLUE + '" stroke-width="1"/>';
  return (mjSvgCache[k] = '<svg viewBox="0 0 30 40" aria-hidden="true">' + body + face + '</svg>');
}
function mjTile(k, cls, attrs) {
  const el = h('span.mj-t' + (cls || ''), Object.assign({ title: k >= 0 ? mjName(k) : '' }, attrs || {}));
  el.innerHTML = mjSvg(k);
  return el;
}
function mjMeld(m, cls) {
  const ts = m.k === 'chow' ? [m.t, m.t + 1, m.t + 2] : m.k === 'kong' ? [m.t, m.t, m.t, m.t] : [m.t, m.t, m.t];
  return h('span.mj-meld', null, ts.map((t, i) => mjTile(m.k === 'kong' && !m.open && (i === 0 || i === 3) ? -1 : t, cls)));
}
function mjBadge(w, dealer) { return h('span.mj-wind' + (dealer ? '.dealer' : ''), { title: MJ_WINDS[w] + (dealer ? ' (dealer)' : '') }, MJ_WIND_CH[w]); }

// ------------------------------------------------------------------ what everyone sees

class MahjongView {
  constructor(area) {
    this.area = area;
    // the table needs room: the wide panel (as Box Office does)
    if (Side.on && !Side.wide && Host.kind !== 'web') {
      if (Host.kind !== 'pc' || (Room.s && Room.s.mine.open)) Host.pc('room/panel', { on: 1, tab: 'games', wide: 1 }).catch(() => null);
      else setTimeout(() => { if (Side.on && !Side.wide) Side.show({ on: 1, tab: 'games', wide: 1 }); }, 0);
    }
    this.root = h('div.mj');
    area.append(this.root);
    this.sel = null;       // the tile picked to throw (by kind)
    this.timer = setInterval(() => this.tick(), 200);
  }
  stop() { clearInterval(this.timer); }
  mine() {
    const st = this.st, me = Games.meId(), hd = (Games.hands || {}).mahjong;
    const seat = st ? st.seats.findIndex(s => s && !s.bot && s.id === me) : -1;
    return { seat, hd: seat >= 0 && hd && hd.hand === st.hand && hd.seat === seat ? hd : null };
  }
  update(st) {
    const was = this.st;
    this.st = st;
    if (was && st.last && (!was.last || was.last.seat !== st.last.seat || was.last.n !== st.last.n)) Sound.play('cursor', .35);
    this.render();
  }
  hand() { this.render(); }
  tick() {
    const bar = this.root.querySelector('.mj-clock i');
    if (bar && this.clock) {
      const left = Math.max(0, this.clock.left - (performance.now() - this.clock.at));
      bar.style.width = (left / MJ_CLAIM_MS * 100) + '%';
    }
  }
  act(op, d) { Games.tell('in', Object.assign({ op }, d || {})); }

  render() {
    const st = this.st;
    if (!st) return;
    const { seat: mySeat, hd } = this.mine();
    // the same table again (it's sent every few seconds): leave the screen be
    const sig = JSON.stringify([st, hd, this.sel], (k, v) => k === 'left' ? undefined : v);
    if (sig === this.sig) return;
    this.sig = sig;
    if (st.claim) this.clock = { left: st.claim.left, at: performance.now() }; else this.clock = null;
    const r = this.root;
    r.innerHTML = '';
    if (st.phase === 'lobby') { this.lobby(st, mySeat); return; }

    r.append(h('div.mj-top', null,
      h('span', null, MJ_WINDS[st.round] + ' round · hand ' + st.hand),
      h('span.grow'),
      h('span.mj-wall', null, mjTile(-1, '.xs'), st.wall + ' left in the wall')));

    if (st.phase === 'done') r.append(this.resultBox(st, mySeat));
    r.append(this.table(st, mySeat));


    if (mySeat >= 0) r.append(this.myArea(st, mySeat, hd));
    else {
      const free = st.seats.map((s, i) => s && s.bot ? i : -1).filter(i => i >= 0);
      r.append(h('div.mj-acts', null, free.length ? free.map(i => h('button.btn', { type: 'button', onclick: () => this.act('sit', { seat: i }) }, 'Take over ' + st.seats[i].n)) : h('span.mj-small', null, 'All four seats are taken: you’re watching.')));
    }

    // someone away holds the table up
    if (st.waiting !== null && st.waiting !== mySeat && st.phase === 'play') {
      const w = st.seats[st.waiting];
      r.append(h('div.mj-acts', null, h('span.mj-small', null, w.n + ' hasn’t played for a while. Away, or lost touch?'),
        h('button.btn', { type: 'button', onclick: () => this.act('skip') }, 'Play a tile for ' + w.n)));
    }
    r.append(h('div.mj-log', null, (st.log || []).slice(-3).map(l => h('div', null, l))));
    this.tick();
  }

  lobby(st, mySeat) {
    const r = this.root;
    r.append(h('div.mj-small', null, 'Sit down, then deal. Bots take the empty seats, so you can play with one, two or three friends (or alone). Make four sets (three the same, or three in a row in one suit) and a pair to win.'));
    const seats = h('div.mj-seats');
    st.seats.forEach((s, i) => {
      seats.append(h('div.mj-seat' + (s ? '.taken' : ''), null,
        h('b', null, 'Seat ' + (i + 1)),
        s ? h('span', null, s.n + (s.id === Games.meId() ? ' (you)' : '')) : mySeat < 0 ? h('button.btn', { type: 'button', onclick: () => this.act('sit', { seat: i }) }, 'Sit here') : h('span.mj-small', null, 'A bot, unless someone sits')));
    });
    r.append(seats);
    const acts = h('div.mj-acts');
    if (mySeat >= 0) acts.append(h('button.btn.primary', { type: 'button', onclick: () => this.act('deal') }, 'Deal'), h('button.btn', { type: 'button', onclick: () => this.act('stand') }, 'Stand up'));
    r.append(acts);
  }

  /** The table seen from your seat (watching: from seat 1's): each player at their side with their tiles face down and
      their called sets; in the middle, each one's discards facing them, round a compass that shows whose turn it is. */
  table(st, mySeat) {
    const base = mySeat >= 0 ? mySeat : 0, pos = ['bottom', 'right', 'top', 'left'];
    const t = h('div.mj-table'), center = h('div.mj-center');
    const comp = h('div.mj-compass', { title: MJ_WINDS[st.round] + ' round, ' + st.wall + ' tiles left in the wall' },
      h('div.mj-round', null, MJ_WIND_CH[st.round]), h('div.mj-wleft', null, st.wall + ' left'));
    for (let d = 0; d < 4; d++) {
      const i = (base + d) % 4, s = st.seats[i];
      const on = st.phase === 'play' && (st.claim ? st.claim.waiting.includes(i) : st.turn === i);
      comp.append(h('span.mj-cw.' + pos[d] + (on ? '.on' : ''), null, MJ_WIND_CH[s.wind]));
      const pond = h('div.mj-pond.' + pos[d]);
      s.disc.forEach((x, n) => pond.append(mjTile(x, st.last && st.last.seat === i && st.last.n === n ? '.latest' : '')));
      center.append(pond);
    }
    center.append(comp);
    t.append(center);
    for (let d = 0; d < 4; d++) {
      const i = (base + d) % 4, s = st.seats[i], me = i === mySeat;
      const turn = st.phase === 'play' && !st.claim && st.turn === i, deciding = st.claim && st.claim.waiting.includes(i);
      const tag = h('div.mj-tag' + (turn || deciding ? '.on' : ''), null, mjBadge(s.wind, st.dealer === i),
        h('b', null, me ? 'You' : s.n), h('span.mj-score' + (s.score < 0 ? '.neg' : ''), null, String(s.score)),
        turn ? h('span.mj-turn', null, me ? 'Your turn' : 'Playing') : deciding ? h('span.mj-turn', null, 'Deciding') : null);
      const side = d === 1 || d === 3;
      const melds = s.melds.length ? h('div.mj-zmelds', null, s.melds.map(m => mjMeld(m, side ? '.zs' : '.zm'))) : null;
      let backs = null;
      if (!me && st.phase === 'play') {
        backs = h('div.mj-zbacks');
        for (let k = 0; k < s.count; k++) backs.append(side ? h('span.mj-rot', null, mjTile(-1, '.zb')) : mjTile(-1, '.zb'));
      } else if (st.phase === 'done' && st.result && st.result.reveal) {
        backs = h('div.mj-zbacks.open');   // the hand is over: everyone's tiles face up
        for (const x of st.result.reveal[i]) backs.append(side ? h('span.mj-rot', null, mjTile(x, '.zb')) : mjTile(x, '.zb'));
      }
      t.append(h('div.mj-zone.' + pos[d] + (turn ? '.turn' : ''), null, h('div.mj-zinfo', null, tag, melds), backs));
    }
    return t;
  }

  seatRow(st, i, me) {
    const s = st.seats[i];
    const turn = st.phase === 'play' && st.turn === i && !st.claim;
    const row = h('div.mj-row' + (turn ? '.turn' : '') + (me ? '.me' : ''));
    const head = h('div.mj-who', null, mjBadge(s.wind, st.dealer === i), h('b', null, s.n), h('span.mj-score' + (s.score < 0 ? '.neg' : ''), null, String(s.score)),
      !me && st.phase === 'play' ? h('span.mj-backs', null, mjTile(-1, '.xs'), '×' + s.count) : null,
      turn ? h('span.mj-turn', null, me ? 'Your turn' : 'Playing') : null,
      st.claim && st.claim.waiting.includes(i) ? h('span.mj-turn', null, 'Deciding') : null);
    // one line: who, what they've thrown away (on the felt), the sets they've called
    const disc = h('div.mj-disc');
    s.disc.forEach((t, n) => {
      const latest = st.last && st.last.seat === i && st.last.n === n;
      disc.append(mjTile(t, '.xs' + (latest ? '.latest' : '')));
    });
    row.append(h('div.mj-line', null, head, disc, s.melds.length ? h('div.mj-melds', null, s.melds.map(m => mjMeld(m, me ? '.md' : '.sm'))) : null));
    return row;
  }

  myArea(st, i, hd) {
    const box = h('div.mj-mine');
    if (!hd) { box.append(h('div.mj-small', null, 'Getting your tiles…')); return box; }
    const opts = hd.opts || {};
    // my tiles: the one just drawn sits apart
    const tiles = hd.tiles.slice();
    let drew = null;
    if (hd.drew !== null && hd.drew !== undefined && st.phase === 'play') { const k = tiles.lastIndexOf(hd.drew); if (k >= 0) { tiles.splice(k, 1); drew = hd.drew; } }
    if (this.sel !== null && !hd.tiles.includes(this.sel)) this.sel = null;
    const hand = h('div.mj-hand' + (opts.discard ? '.can' : ''));
    const tileEl = (t, extra) => {
      const el = mjTile(t, '.lg' + (extra || '') + (opts.discard && this.sel === t ? '.sel' : ''), opts.discard ? { role: 'button' } : null);
      if (opts.discard) el.addEventListener('click', () => {
        if (this.sel === t) { this.sel = null; this.act('discard', { t }); }
        else { this.sel = t; this.sig = ''; this.render(); }
      });
      return el;
    };
    tiles.forEach(t => hand.append(tileEl(t)));
    if (drew !== null) hand.append(tileEl(drew, '.drawn'));
    box.append(hand);

    const acts = h('div.mj-acts');
    if (st.phase === 'done') {
      acts.append(h('button.btn.primary', { type: 'button', onclick: () => this.act('deal') }, 'Next hand'), h('button.btn', { type: 'button', onclick: () => this.act('stand') }, 'Stand up'));
    } else if (opts.claim) {
      const o = opts.claim, t = opts.t, from = st.claim ? st.seats[st.claim.from] : null;
      acts.append(h('div.mj-claimed', null, mjTile(t, '.md'), h('div', null, h('b', null, (from ? from.n : 'Someone') + ' threw away ' + mjName(t)), h('div.mj-clock', null, h('i')))));
      if (o.win) acts.append(h('button.btn.primary.mj-win', { type: 'button', onclick: () => this.act('win') }, 'Mahjong!'));
      if (o.kong) acts.append(h('button.btn', { type: 'button', onclick: () => this.act('kong') }, 'Kong', mjMeld({ k: 'kong', t, open: true }, '.xs')));
      if (o.pung) acts.append(h('button.btn', { type: 'button', onclick: () => this.act('pung') }, 'Pung', mjMeld({ k: 'pung', t }, '.xs')));
      for (const s of o.chow || []) acts.append(h('button.btn', { type: 'button', onclick: () => this.act('chow', { s }) }, 'Chow', mjMeld({ k: 'chow', t: s }, '.xs')));
      acts.append(h('button.btn', { type: 'button', onclick: () => this.act('pass') }, 'Pass'));
    } else if (opts.discard) {
      if (opts.win) acts.append(h('button.btn.primary.mj-win', { type: 'button', onclick: () => this.act('win') }, 'Mahjong!'));
      for (const k of opts.kongs || []) acts.append(h('button.btn', { type: 'button', onclick: () => this.act('kong', { t: k }) }, 'Kong', mjMeld({ k: 'kong', t: k, open: true }, '.xs')));
      if (this.sel !== null) acts.append(h('button.btn' + (opts.win ? '' : '.primary'), { type: 'button', onclick: () => { const t = this.sel; this.sel = null; this.act('discard', { t }); } }, 'Throw away ' + mjName(this.sel)));
      else acts.append(h('span.mj-small', null, 'Your turn: tap a tile to pick it, tap it again to throw it away.'));
    } else if (st.phase === 'play' && st.claim && st.claim.waiting.length) {
      acts.append(h('span.mj-small', null, 'Waiting for ' + st.claim.waiting.map(j => st.seats[j].n).join(', ') + ' to decide on the ' + mjName(st.claim.t) + '…'), h('div.mj-clock.mini', null, h('i')));
    } else if (st.phase === 'play' && !st.claim) {
      acts.append(h('span.mj-small', null, st.seats[st.turn].n + ' is playing…'));
    }
    box.append(acts);
    return box;
  }

  resultBox(st, mySeat) {
    const res = st.result, box = h('div.mj-result');
    if (res.w === null) box.append(h('b', null, 'Nobody won this hand: the wall ran out.'));
    else {
      const w = st.seats[res.w];
      box.append(h('b.big', null, (res.w === mySeat ? 'You win' : w.n + ' wins') + (res.self ? ', self-drawn!' : ' on ' + (res.from === mySeat ? 'your' : st.seats[res.from].n + '’s') + ' discard!')));
      box.append(h('div.mj-fan', null, (res.fan.length ? res.fan : [['Chicken hand (no fan)', 0]]).map(([n, f]) => h('span', null, n + (f ? ' +' + f : ''))),
        h('span.total', null, res.total + ' fan = ' + res.value + ' points' + (res.self ? ' from each player' : ', double from the discarder'))));
      // the winning hand, the tile that finished it apart and lit up
      const rest = res.reveal[res.w].slice(), k = res.t !== null && res.t !== undefined ? rest.lastIndexOf(res.t) : -1;
      if (k >= 0) rest.splice(k, 1);
      box.append(h('div.mj-reveal', null, rest.map(t => mjTile(t, '.md')), (res.melds[res.w] || []).map(m => mjMeld(m, '.md')), k >= 0 ? mjTile(res.t, '.md.win', { title: mjName(res.t) + ' (the winning tile)' }) : null));
    }
    box.append(h('div.mj-pay', null, st.seats.map((s, i) => h('span' + (res.pay && res.pay[i] < 0 ? '.neg' : res.pay && res.pay[i] > 0 ? '.pos' : ''), null, s.n + ' ' + (res.pay ? (res.pay[i] > 0 ? '+' : '') + res.pay[i] : '0')))));
    return box;
  }
}

ICONS.mahjong = '<rect x="4" y="3.5" width="10" height="13.5" rx="1.8"/><rect x="10" y="7" width="10" height="13.5" rx="1.8"/><circle cx="15" cy="11.5" r="1.6"/><circle cx="15" cy="16" r="1.6"/>';
GAME_KINDS.mahjong = { name: 'Mahjong', icon: 'mahjong', blurb: 'Four seats; bots fill the empty ones, so 1–4 people can play. Chow, pung, kong, and four sets and a pair wins.', Sim: MahjongSim, View: MahjongView };

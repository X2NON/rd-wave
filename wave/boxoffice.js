// Box Office: a property-trading board game for the room, round a film studio. Roll, move, buy places, charge rent,
// build sets up, trade, and be the last one not bankrupt. The host runs the game (like the others in games.js).

const BO_GROUPS = [
  { c: '#c8925f', n: 'Indie', house: 50 }, { c: '#7fd1ff', n: 'Comedy', house: 50 },
  { c: '#ff8fc8', n: 'Romance', house: 100 }, { c: '#ff9a3d', n: 'Horror', house: 100 },
  { c: '#ff5a5a', n: 'Action', house: 150 }, { c: '#ffe14d', n: 'Sci-fi', house: 150 },
  { c: '#4fd18b', n: 'Fantasy', house: 200 }, { c: '#7d88ff', n: 'Blockbuster', house: 200 }
];
// kinds: go, prop (g: group), cin (cinema), util, tax, prem / goss (cards), jail, free, gojail
const BO = [
  { k: 'go', n: 'Action!', i: 'clapper' },
  { k: 'prop', g: 0, n: 'Basement Screening', s: 'Basement', i: 'reel', p: 60 },
  { k: 'goss', n: 'Gossip', i: 'paper' },
  { k: 'prop', g: 0, n: 'Film School', s: 'School', i: 'cap', p: 70 },
  { k: 'tax', n: 'Agent’s Cut', s: 'Agent', i: 'briefcase', p: 200 },
  { k: 'cin', n: 'North Cinema', s: 'North', i: 'cinema', p: 200 },
  { k: 'prop', g: 1, n: 'Open Mic Night', s: 'Open Mic', i: 'mic', p: 100 },
  { k: 'prem', n: 'Premiere', i: 'star' },
  { k: 'prop', g: 1, n: 'Sitcom Stage', s: 'Sitcom', i: 'sofa', p: 100 },
  { k: 'prop', g: 1, n: 'Improv Theatre', s: 'Improv', i: 'mask', p: 120 },
  { k: 'jail', n: 'Cutting Room', i: 'scissors' },
  { k: 'prop', g: 2, n: 'Rooftop Cinema', s: 'Rooftop', i: 'moon', p: 140 },
  { k: 'util', n: 'Generators', s: 'Power', i: 'bolt', p: 150 },
  { k: 'prop', g: 2, n: 'Café Set', s: 'Café', i: 'cup', p: 140 },
  { k: 'prop', g: 2, n: 'Wedding Chapel', s: 'Chapel', i: 'heart', p: 160 },
  { k: 'cin', n: 'East Multiplex', s: 'East', i: 'cinema', p: 200 },
  { k: 'prop', g: 3, n: 'Haunted Manor', s: 'Manor', i: 'house', p: 180 },
  { k: 'goss', n: 'Gossip', i: 'paper' },
  { k: 'prop', g: 3, n: 'Fog Alley', s: 'Fog Alley', i: 'cloud', p: 180 },
  { k: 'prop', g: 3, n: 'Scream Studio', s: 'Scream', i: 'ghost', p: 200 },
  { k: 'free', n: 'Coffee Break', s: 'Coffee', i: 'pause' },
  { k: 'prop', g: 4, n: 'Stunt Yard', s: 'Stunts', i: 'sword', p: 220 },
  { k: 'prem', n: 'Premiere', i: 'star' },
  { k: 'prop', g: 4, n: 'Car Chase Freeway', s: 'Car Chase', i: 'car', p: 220 },
  { k: 'prop', g: 4, n: 'Explosion Range', s: 'Boom', i: 'burst', p: 240 },
  { k: 'cin', n: 'South Drive-In', s: 'Drive-In', i: 'cinema', p: 200 },
  { k: 'prop', g: 5, n: 'Spaceship Set', s: 'Spaceship', i: 'rocket', p: 260 },
  { k: 'prop', g: 5, n: 'Green Screen Dome', s: 'Green Scr.', i: 'screen', p: 260 },
  { k: 'util', n: 'Streaming Servers', s: 'Servers', i: 'signal', p: 150 },
  { k: 'prop', g: 5, n: 'Alien Planet Lot', s: 'Planet', i: 'planet', p: 280 },
  { k: 'gojail', n: 'Reshoots!', i: 'loop' },
  { k: 'prop', g: 6, n: 'Dragon Cave', s: 'Dragon', i: 'flame', p: 300 },
  { k: 'prop', g: 6, n: 'Castle Backlot', s: 'Castle', i: 'castle', p: 300 },
  { k: 'goss', n: 'Gossip', i: 'paper' },
  { k: 'prop', g: 6, n: 'Enchanted Forest', s: 'Forest', i: 'tree', p: 320 },
  { k: 'cin', n: 'West Dome Theatre', s: 'West Dome', i: 'cinema', p: 200 },
  { k: 'prem', n: 'Premiere', i: 'star' },
  { k: 'prop', g: 7, n: 'Red Carpet', s: 'Carpet', i: 'rope', p: 350 },
  { k: 'tax', n: 'Insurance', s: 'Insure', i: 'shield', p: 100 },
  { k: 'prop', g: 7, n: 'Premiere Palace', s: 'Palace', i: 'crown', p: 400 }
];
const r5 = v => Math.max(5, Math.round(v / 5) * 5);
for (const sp of BO) if (sp.k === 'prop') { const b = Math.max(2, Math.round(sp.p * .07)); sp.rent = [b, r5(b * 5), r5(b * 15), r5(b * 42), r5(b * 55), r5(b * 70)]; }
const BO_JAIL = 10, BO_CINEMAS = [5, 15, 25, 35], BO_UTILS = [12, 28];
const BO_TOKENS = ['#ff6f61', '#2ed3b7', '#ffc845', '#9d8bff', '#ff8fd0', '#7fd1ff', '#b6f06b', '#ffa94d'];

// The cards: [text, effect, value]
const BO_PREM = [
  ['Your trailer goes viral. Advance to Action! and collect 200.', 'to', 0],
  ['Invited to Premiere Palace. Go there now.', 'to', 39],
  ['Stunt rehearsal: advance to Stunt Yard. Pass Action!? Collect 200.', 'to', 21],
  ['Location scout: advance to Rooftop Cinema.', 'to', 11],
  ['Press tour: go to the nearest cinema and pay the owner double.', 'cin', 2],
  ['Midnight screening: go to the nearest cinema and pay the owner double.', 'cin', 2],
  ['Power cut: go to the nearest utility. If it’s owned, pay 10× your roll.', 'util', 10],
  ['Box office bonus: collect 50.', 'cash', 50],
  ['Director’s pass: get out of the Cutting Room free. Keep this card.', 'card', 0],
  ['Wrong set! Go back 3 spaces.', 'back', 3],
  ['The edit is a mess. Go straight to the Cutting Room.', 'jail', 0],
  ['Set repairs: pay 25 for each set piece and 100 for each premiere stage.', 'fix', [25, 100]],
  ['Parking ticket on the lot: pay 15.', 'cash', -15],
  ['Press screening at North Cinema: go there now.', 'to', 5],
  ['You’re made head of the guild: pay each player 50.', 'each', -50],
  ['Sequel greenlit! Collect 150.', 'cash', 150]
];
const BO_GOSS = [
  ['Fan theory goes viral. Advance to Action! and collect 200.', 'to', 0],
  ['Streaming royalties: collect 200.', 'cash', 200],
  ['Stunt went wrong: pay the doctor 50.', 'cash', -50],
  ['You sold your old props: collect 50.', 'cash', 50],
  ['A friend on the jury: get out of the Cutting Room free. Keep this card.', 'card', 0],
  ['Leaked script! Go straight to the Cutting Room.', 'jail', 0],
  ['Opening night party: collect 50 from every player.', 'each', 50],
  ['Award season: collect 100.', 'cash', 100],
  ['Tax refund on your equipment: collect 20.', 'cash', 20],
  ['Birthday on set: collect 10 from every player.', 'each', 10],
  ['Merch sales: collect 100.', 'cash', 100],
  ['Pay your stunt double: 100.', 'cash', -100],
  ['Acting classes: pay 50.', 'cash', -50],
  ['Script consulting: collect 25.', 'cash', 25],
  ['Studio renovations: pay 40 for each set piece and 115 for each premiere stage.', 'fix', [40, 115]],
  ['Second prize in a short film contest: collect 10.', 'cash', 10]
];

const BO_WAIT = 75e3;   // how long one player can hold the game up before the others can move it on

class PolySim {
  constructor(people, by) {
    this.id = 'poly';
    this.starter = by;
    this.players = [];
    this.join(by);
    this.own = BO.map(() => ({ o: null, h: 0, m: 0 }));
    this.phase = 'lobby';
    this.evs = [];
    this.seq = 0;
    this.log = ['Join, then deal when everyone’s in. Everyone starts with 1500.'];
    this.decks = { prem: shuffle(BO_PREM.map((c, i) => i)), goss: shuffle(BO_GOSS.map((c, i) => i)) };
    this.owes = {};
    this.trade = null;
    this.auction = null;
    this.card = null;
    this.timers = [];
    this.moved = Date.now();   // when the game last went on (someone away holds it up: the others can move it on)
  }
  stop() { for (const t of this.timers) clearTimeout(t); clearInterval(this.auTick); }
  join(id) {
    if (this.players.some(p => p.id === id) || this.players.length >= 8) return false;
    const used = new Set(this.players.map(p => p.c));
    this.players.push({ id, c: BO_TOKENS.find(c => !used.has(c)), cash: 1500, pos: 0, jail: 0, out: false, gc: 0 });
    return true;
  }
  P(id) { return this.players.find(p => p.id === id); }
  cur() { return this.players[this.turn]; }
  live() { return this.players.filter(p => !p.out); }
  say(t) { this.log.push(t); if (this.log.length > 6) this.log.shift(); }
  ev(k, more) { this.evs.push(Object.assign({ q: ++this.seq, k }, more || {})); if (this.evs.length > 24) this.evs.shift(); }
  name(id) { return Games.nameOf(id); }
  debtors() { return this.players.filter(p => !p.out && p.cash < 0); }

  pay(p, to, n, why) {
    if (n <= 0) return;
    p.cash -= n;
    if (to) to.cash += n;
    this.ev('pay', { from: p.id, to: to ? to.id : null, n });
    if (p.cash < 0) { this.owes[p.id] = to ? to.id : null; this.say(this.name(p.id) + ' owes ' + (-p.cash) + (why ? ' (' + why + ')' : '') + ': mortgage or sell, or go bankrupt.'); }
  }
  gain(p, n) { if (n > 0) { p.cash += n; this.ev('pay', { from: null, to: p.id, n }); } }
  owned(g, id) { return BO.map((s, i) => i).filter(i => BO[i].g === g && BO[i].k === 'prop').every(i => this.own[i].o === id); }
  countKind(k, id) { return BO.filter((s, i) => s.k === k && this.own[i].o === id).length; }
  rent(i, dice, mul) {
    const sp = BO[i], o = this.own[i];
    if (sp.k === 'prop') return o.h ? sp.rent[o.h] : sp.rent[0] * (this.owned(sp.g, o.o) ? 2 : 1);
    if (sp.k === 'cin') return 25 * Math.pow(2, this.countKind('cin', o.o) - 1) * (mul || 1);
    if (sp.k === 'util') return dice * (mul || (this.countKind('util', o.o) === 2 ? 10 : 4));
    return 0;
  }

  /** Moves a player along the board (collecting 200 for passing Action!) and deals with where they land. */
  move(p, steps, how) {
    const from = p.pos;
    let to = ((from + steps) % 40 + 40) % 40;
    if (steps > 0 && to < from) { this.gain(p, 200); this.say(this.name(p.id) + ' passed Action!: +200.'); }
    p.pos = to;
    this.ev('move', { by: p.id, from, to, n: steps, how: how || 'walk' });
    this.land(p);
  }
  jump(p, to, collect) {   // straight to a space, forwards round the board
    const steps = ((to - p.pos) % 40 + 40) % 40;
    if (collect === false) { const from = p.pos; p.pos = to; this.ev('move', { by: p.id, from, to, n: steps, how: 'fly' }); return; }
    this.move(p, steps, 'walk');
  }
  jail(p) {
    const from = p.pos;
    p.pos = BO_JAIL; p.jail = 1; this.doubles = 0; this.again = false;
    this.ev('move', { by: p.id, from, to: BO_JAIL, n: 0, how: 'fly' });
    this.ev('jail', { by: p.id });
    this.say(this.name(p.id) + ' is stuck in the Cutting Room.');
  }
  land(p, mul) {
    const i = p.pos, sp = BO[i], o = this.own[i];
    if (sp.k === 'prop' || sp.k === 'cin' || sp.k === 'util') {
      if (!o.o) { this.phase = 'buy'; this.say(this.name(p.id) + ' landed on ' + sp.n + ' (' + sp.p + ').'); return; }
      if (o.o === p.id || o.m) { this.say(this.name(p.id) + ' landed on ' + sp.n + (o.m ? ' (mortgaged: no rent).' : ' (their own).')); return; }
      const owner = this.P(o.o);
      if (!owner || owner.out) return;
      const n = this.rent(i, this.dice[0] + this.dice[1], mul);
      this.say(this.name(p.id) + ' pays ' + this.name(owner.id) + ' ' + n + ' rent for ' + sp.n + '.');
      this.pay(p, owner, n, 'rent');
      return;
    }
    if (sp.k === 'tax') { this.say(this.name(p.id) + ' pays ' + sp.p + ' for ' + sp.n + '.'); this.pay(p, null, sp.p, sp.n); return; }
    if (sp.k === 'gojail') { this.jail(p); return; }
    if (sp.k === 'prem' || sp.k === 'goss') this.draw(p, sp.k);
  }
  draw(p, deck) {
    const d = this.decks[deck];
    let idx = d.shift();
    d.push(idx);
    const c = (deck === 'prem' ? BO_PREM : BO_GOSS)[idx];
    this.card = { deck, text: c[0], by: p.id, q: this.seq + 1 };
    this.ev('card', { by: p.id, deck, text: c[0] });
    const [, k, v] = c;
    if (k === 'to') this.jump(p, v);
    else if (k === 'cash') { if (v > 0) this.gain(p, v); else this.pay(p, null, -v, 'card'); }
    else if (k === 'card') p.gc++;
    else if (k === 'back') this.move(p, -v, 'back');
    else if (k === 'jail') this.jail(p);
    else if (k === 'fix') {
      let n = 0;
      for (const o of this.own) if (o.o === p.id) n += o.h === 5 ? v[1] : o.h * v[0];
      if (n) this.pay(p, null, n, 'repairs'); else this.say('No set pieces to repair.');
    } else if (k === 'each') {
      for (const q of this.live()) if (q !== p) { if (v > 0) this.pay(q, p, v, 'card'); else this.pay(p, q, -v, 'card'); }
    } else if (k === 'cin' || k === 'util') {
      const list = k === 'cin' ? BO_CINEMAS : BO_UTILS;
      const later = list.find(x => x > p.pos), to = later != null ? later : list[0];
      const steps = ((to - p.pos) % 40 + 40) % 40;
      const from = p.pos;
      if (to < from) { this.gain(p, 200); }
      p.pos = to;
      this.ev('move', { by: p.id, from, to, n: steps, how: 'walk' });
      this.land(p, v);
    }
  }
  nextTurn() {
    this.again = false; this.doubles = 0; this.card = null;
    if (this.live().length < 2) return this.finish();
    do this.turn = (this.turn + 1) % this.players.length; while (this.players[this.turn].out);
    this.phase = 'roll';
    this.ev('turn', { by: this.cur().id });
  }
  finish(byWorth) {
    const worth = p => p.cash + this.own.reduce((a, o, i) => a + (o.o === p.id ? (o.m ? BO[i].p / 2 : BO[i].p) + o.h * (BO_GROUPS[BO[i].g] ? BO_GROUPS[BO[i].g].house : 0) : 0), 0);
    const left = this.live().sort((a, b) => worth(b) - worth(a));
    this.phase = 'over';
    this.winner = left[0] ? left[0].id : null;
    this.ev('win', { by: this.winner });
    this.say(byWorth ? 'Game over: ' + this.name(this.winner) + ' is the richest studio boss!' : this.name(this.winner) + ' wins: everyone else went bankrupt!');
    clearInterval(this.auTick); this.auction = null; this.trade = null;
  }
  bankrupt(p) {
    const to = this.owes[p.id] ? this.P(this.owes[p.id]) : null;
    // sell every set piece back at half, then hand over what's left
    this.own.forEach((o, i) => { if (o.o === p.id && o.h) { p.cash += o.h * BO_GROUPS[BO[i].g].house / 2; o.h = 0; } });
    if (to && p.cash < 0) to.cash += p.cash;   // they never got what couldn't be paid
    if (to && p.cash > 0) to.cash += p.cash;
    this.own.forEach(o => { if (o.o === p.id) { if (to) o.o = to.id; else { o.o = null; o.m = 0; } } });
    if (to) to.gc += p.gc;
    p.cash = 0; p.gc = 0; p.out = true; delete this.owes[p.id];
    this.ev('out', { by: p.id, to: to ? to.id : null });
    this.say(this.name(p.id) + ' went bankrupt' + (to ? ': everything goes to ' + this.name(to.id) + '.' : '.'));
    if (this.trade && (this.trade.from === p.id || this.trade.to === p.id)) this.trade = null;
    if (this.live().length < 2) return this.finish();
    if (this.cur() === p) { this.phase = 'act'; this.nextTurn(); }
  }
  startAuction(i) {
    this.phase = 'auction';
    this.auction = { sp: i, bid: 0, by: null, ends: Date.now() + 10000 };
    this.say('Auction for ' + BO[i].n + '! Everyone can bid.');
    clearInterval(this.auTick);
    this.auTick = setInterval(() => { if (this.auction && Date.now() >= this.auction.ends) { this.closeAuction(); Games.publish('poly'); } }, 250);
  }
  closeAuction() {
    clearInterval(this.auTick);
    const a = this.auction;
    this.auction = null;
    this.moved = Date.now();
    if (a.by) {
      const p = this.P(a.by);
      p.cash -= a.bid;
      this.own[a.sp].o = p.id;
      this.ev('pay', { from: p.id, to: null, n: a.bid });
      this.ev('buy', { by: p.id, sp: a.sp });
      this.say(this.name(p.id) + ' won ' + BO[a.sp].n + ' for ' + a.bid + '.');
    } else this.say('Nobody bid on ' + BO[a.sp].n + '.');
    this.phase = 'act';
  }
  canBuild(id, i) {
    const sp = BO[i], o = this.own[i];
    if (sp.k !== 'prop' || o.o !== id || o.h >= 5 || !this.owned(sp.g, id)) return false;
    const grp = BO.map((s, j) => j).filter(j => BO[j].g === sp.g && BO[j].k === 'prop');
    if (grp.some(j => this.own[j].m)) return false;
    return o.h <= Math.min(...grp.map(j => this.own[j].h));
  }
  canSell(id, i) {
    const sp = BO[i], o = this.own[i];
    if (sp.k !== 'prop' || o.o !== id || !o.h) return false;
    const grp = BO.map((s, j) => j).filter(j => BO[j].g === sp.g && BO[j].k === 'prop');
    return o.h >= Math.max(...grp.map(j => this.own[j].h));
  }
  canMortgage(id, i) {
    const sp = BO[i], o = this.own[i];
    if (o.o !== id || o.m) return false;
    if (sp.k === 'prop' && BO.some((s, j) => s.g === sp.g && s.k === 'prop' && this.own[j].h)) return false;
    return true;
  }
  tradable(id, i) { const sp = BO[i]; return this.own[i].o === id && !(sp.k === 'prop' && BO.some((s, j) => s.g === sp.g && s.k === 'prop' && this.own[j].h)); }

  input(by, op, d) {
    const ok = this.input1(by, op, d);
    if (ok && op !== 'offer' && op !== 'cancel' && op !== 'accept') this.moved = Date.now();
    return ok;
  }
  /** Someone has held the game up for a while (away, or their RD Wave lost touch): the others move it on for them. */
  stuck() {
    if (this.phase === 'lobby' || this.phase === 'over' || this.phase === 'auction') return null;
    const d = this.debtors();
    const p = d.length ? d[0] : this.cur();
    return p && Date.now() - this.moved > BO_WAIT ? p : null;
  }
  skip(by) {
    const p = this.stuck(), me = this.P(by);
    if (!p || !me || me.out || p === me) return false;
    if (p.cash < 0) {   // raise what they owe for them: sell set pieces, then mortgage; if that isn't enough, out
      this.say(this.name(by) + ' sold up for ' + this.name(p.id) + ', who seems to be away.');
      for (let guard = 0; p.cash < 0 && guard < 200; guard++) {
        const i = BO.findIndex((s, j) => this.canSell(p.id, j));
        if (i >= 0) { this.own[i].h--; p.cash += BO_GROUPS[BO[i].g].house / 2; continue; }
        const k = BO.findIndex((s, j) => this.canMortgage(p.id, j));
        if (k >= 0) { this.own[k].m = 1; p.cash += BO[k].p / 2; continue; }
        break;
      }
      if (p.cash < 0) this.bankrupt(p);
      else delete this.owes[p.id];
      return true;
    }
    this.say(this.name(by) + ' moved the game on: ' + this.name(p.id) + ' seems to be away.');
    if (this.phase === 'buy') { this.again = false; this.startAuction(p.pos); return true; }
    this.phase = 'act';
    this.nextTurn();
    return true;
  }
  input1(by, op, d) {
    const p = this.P(by);
    if (op === 'join') return this.phase === 'lobby' && this.join(by);
    if (op === 'deal') {
      if (this.phase !== 'lobby' || this.players.length < 2 || !p) return false;
      this.turn = Math.floor(Math.random() * this.players.length);
      this.phase = 'roll'; this.doubles = 0; this.dice = [1, 1];
      this.say('Everyone has 1500. ' + this.name(this.cur().id) + ' rolls first.');
      this.ev('turn', { by: this.cur().id });
      return true;
    }
    if (op === 'skip') return this.skip(by);
    if (op === 'finish') { if (this.phase === 'lobby' || this.phase === 'over' || by !== this.starter) return false; this.finish(true); return true; }
    if (!p || p.out || this.phase === 'over' || this.phase === 'lobby') return false;
    d = d || {};
    const i = d.sp | 0, o = this.own[i];
    // things you can do any time: build, sell, mortgage, trade, settle a debt
    if (op === 'build') {
      if (!this.canBuild(by, i)) return false;
      const cost = BO_GROUPS[BO[i].g].house;
      if (p.cash < cost) return false;
      p.cash -= cost; o.h++;
      this.ev('build', { by, sp: i, h: o.h });
      this.ev('pay', { from: by, to: null, n: cost });
      this.say(this.name(by) + (o.h === 5 ? ' opened a premiere stage on ' : ' added a set piece to ') + BO[i].n + '.');
      return true;
    }
    if (op === 'sell') {
      if (!this.canSell(by, i)) return false;
      o.h--; this.gain(p, BO_GROUPS[BO[i].g].house / 2);
      this.ev('build', { by, sp: i, h: o.h });
      return true;
    }
    if (op === 'mortgage') {
      if (!this.canMortgage(by, i)) return false;
      o.m = 1; this.gain(p, BO[i].p / 2);
      this.say(this.name(by) + ' mortgaged ' + BO[i].n + ' for ' + (BO[i].p / 2) + '.');
      return true;
    }
    if (op === 'unmortgage') {
      const cost = Math.ceil(BO[i].p * .55);
      if (o.o !== by || !o.m || p.cash < cost) return false;
      o.m = 0; p.cash -= cost; this.ev('pay', { from: by, to: null, n: cost });
      this.say(this.name(by) + ' paid off ' + BO[i].n + '.');
      return true;
    }
    if (op === 'bankrupt') { if (p.cash >= 0) return false; this.bankrupt(p); return true; }
    if (op === 'offer') {
      const q = this.P(d.to);
      if (!q || q.out || q === p || this.trade) return false;
      const give = (d.give || []).filter(j => this.tradable(by, j)), get = (d.get || []).filter(j => this.tradable(q.id, j));
      const gc = Math.max(0, Math.min(p.cash, d.gcash | 0)), tc = Math.max(0, Math.min(q.cash, d.tcash | 0));
      if (!give.length && !get.length && !gc && !tc) return false;
      this.trade = { from: by, to: q.id, give, get, gcash: gc, tcash: tc };
      this.say(this.name(by) + ' offers ' + this.name(q.id) + ' a trade.');
      return true;
    }
    if (op === 'cancel') { if (!this.trade || (this.trade.from !== by && this.trade.to !== by)) return false; this.say(this.trade.to === by ? this.name(by) + ' turned the trade down.' : 'Trade withdrawn.'); this.trade = null; return true; }
    if (op === 'accept') {
      const t = this.trade;
      if (!t || t.to !== by) return false;
      const a = this.P(t.from), b = p;
      if (!t.give.every(j => this.tradable(a.id, j)) || !t.get.every(j => this.tradable(b.id, j)) || a.cash < t.gcash || b.cash < t.tcash) { this.trade = null; this.say('That trade no longer works.'); return true; }
      for (const j of t.give) this.own[j].o = b.id;
      for (const j of t.get) this.own[j].o = a.id;
      if (t.gcash) { a.cash -= t.gcash; b.cash += t.gcash; this.ev('pay', { from: a.id, to: b.id, n: t.gcash }); }
      if (t.tcash) { b.cash -= t.tcash; a.cash += t.tcash; this.ev('pay', { from: b.id, to: a.id, n: t.tcash }); }
      this.ev('trade', { a: a.id, b: b.id });
      this.say(this.name(a.id) + ' and ' + this.name(b.id) + ' made a deal.');
      this.trade = null;
      return true;
    }
    if (op === 'bid') {
      const a = this.auction;
      if (this.phase !== 'auction' || !a) return false;
      const n = a.bid + Math.max(1, d.n | 0);
      if (n > p.cash || a.by === by) return false;
      a.bid = n; a.by = by; a.ends = Math.max(a.ends, Date.now() + 4000);
      this.ev('bid', { by, n });
      return true;
    }
    // your turn
    if (this.cur() !== p || this.debtors().length) return false;
    if (op === 'jailpay' || op === 'jailcard') {
      if (this.phase !== 'roll' || !p.jail) return false;
      if (op === 'jailcard') { if (!p.gc) return false; p.gc--; }
      else { if (p.cash < 50) return false; this.pay(p, null, 50, 'bail'); }
      p.jail = 0;
      this.ev('free', { by });
      this.say(this.name(by) + ' is out of the Cutting Room.');
      return true;
    }
    if (op === 'roll') {
      if (this.phase !== 'roll' && !(this.phase === 'act' && this.again)) return false;
      const a = 1 + Math.floor(Math.random() * 6), b = 1 + Math.floor(Math.random() * 6);
      this.dice = [a, b]; this.card = null; this.again = false;
      this.ev('roll', { by, d: [a, b] });
      this.phase = 'act';
      if (p.jail) {
        if (a === b) { p.jail = 0; this.say(this.name(by) + ' rolled doubles and is out!'); this.move(p, a + b); return true; }
        if (p.jail >= 3) { p.jail = 0; this.say(this.name(by) + ' pays 50 to leave the Cutting Room.'); this.pay(p, null, 50, 'bail'); this.move(p, a + b); return true; }
        p.jail++;
        this.say(this.name(by) + ' didn’t roll doubles.');
        return true;
      }
      if (a === b) {
        this.doubles = (this.doubles || 0) + 1;
        if (this.doubles === 3) { this.say('Three doubles in a row: ' + this.name(by) + ' is sent to the Cutting Room!'); this.jail(p); return true; }
        this.again = true;
      }
      this.say(this.name(by) + ' rolled ' + (a + b) + (a === b ? ' (doubles!)' : '') + '.');
      this.move(p, a + b);
      if (p.jail) this.again = false;
      return true;
    }
    if (op === 'buy') {
      if (this.phase !== 'buy') return false;
      const sp = BO[p.pos];
      if (p.cash < sp.p) return false;
      p.cash -= sp.p;
      this.own[p.pos].o = by;
      this.ev('pay', { from: by, to: null, n: sp.p });
      this.ev('buy', { by, sp: p.pos });
      this.say(this.name(by) + ' bought ' + sp.n + '.');
      this.phase = 'act';
      return true;
    }
    if (op === 'pass') { if (this.phase !== 'buy') return false; this.startAuction(p.pos); return true; }
    if (op === 'end') { if (this.phase !== 'act' || this.again) return false; this.nextTurn(); return true; }
    return false;
  }
  leave(id) {
    const p = this.P(id);
    if (!p) return false;
    if (this.phase === 'lobby') { this.players.splice(this.players.indexOf(p), 1); return true; }
    if (p.out) return false;
    p.cash = Math.min(p.cash, -1); this.owes[id] = null;
    this.bankrupt(p);
    return true;
  }
  pub() {
    const now = Date.now();
    return {
      phase: this.phase, turn: this.phase === 'lobby' || this.phase === 'over' ? null : this.cur().id, dice: this.dice || [1, 1], again: !!this.again,
      waiting: this.stuck() ? this.stuck().id : null,
      players: this.players.map(p => ({ id: p.id, n: this.name(p.id), c: p.c, cash: p.cash, pos: p.pos, jail: p.jail, out: p.out, gc: p.gc })),
      own: this.own.map(o => [o.o, o.h, o.m]), log: this.log, evs: this.evs, card: this.card, trade: this.trade, starter: this.starter, winner: this.winner || null,
      auction: this.auction ? { sp: this.auction.sp, bid: this.auction.bid, by: this.auction.by, left: Math.max(0, this.auction.ends - now) } : null
    };
  }
}

// ------------------------------------------------------------------ what everyone sees

/** A button that asks "Sure?" on the first tap and acts on the second (no browser dialogs: the phone's panel can't show them). */
function boTwice(cls, label, fn) {
  const b = h('button.btn' + cls, { type: 'button' }, label);
  let armed = 0;
  b.addEventListener('click', () => {
    if (armed) { clearTimeout(armed); fn(); return; }
    b.textContent = 'Sure? Tap again';
    b.classList.add('armed');
    armed = setTimeout(() => { armed = 0; b.textContent = label; b.classList.remove('armed'); }, 3000);
  });
  return b;
}

function boCell(i) {   // where a space sits on the 11×11 grid: Action! at the bottom right, going clockwise
  if (i === 0) return [11, 11];
  if (i < 10) return [11, 11 - i];
  if (i === 10) return [11, 1];
  if (i < 20) return [11 - (i - 10), 1];
  if (i === 20) return [1, 1];
  if (i < 30) return [1, 1 + (i - 20)];
  if (i === 30) return [1, 11];
  return [1 + (i - 30), 11];
}
function boSide(i) { return i > 0 && i < 10 ? 'b' : i > 10 && i < 20 ? 'l' : i > 20 && i < 30 ? 't' : i > 30 ? 'r' : 'c'; }
function boPips(n) { const m = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] }[n] || []; return h('div.bo-die', null, [0, 1, 2, 3, 4, 5, 6, 7, 8].map(k => h('i' + (m.includes(k) ? '.on' : '')))); }

class PolyView {
  constructor(area) {
    this.area = area;
    // the board needs room: the wide panel (beside the player when it's open; on a PC with no film on, this page's own panel,
    // since asking for the player's panel then closed this one)
    if (Side.on && !Side.wide && Host.kind !== 'web') {
      if (Host.kind !== 'pc' || (Room.s && Room.s.mine.open)) Host.pc('room/panel', { on: 1, tab: 'games', wide: 1 }).catch(() => null);
      else setTimeout(() => { if (Side.on && !Side.wide) Side.show({ on: 1, tab: 'games', wide: 1 }); }, 0);
    }
    this.board = h('div.bo-board');
    this.cells = BO.map((sp, i) => {
      const [r, c] = boCell(i), g = BO_GROUPS[sp.g], tint = g ? g.c : sp.k === 'prem' ? '#ffd166' : sp.k === 'goss' ? '#8fd3ff' : sp.k === 'tax' ? '#ff8f8f' : sp.k === 'cin' ? '#e9d8ff' : sp.k === 'util' ? '#9dffb0' : '#ffd98a';
      const el = h('div.bo-cell.bo-' + sp.k + '.side-' + boSide(i), { style: { gridRow: r, gridColumn: c, '--g': g ? g.c : 'transparent', '--t': tint }, title: sp.n, onclick: () => this.info(i) },
        g ? h('div.bo-band') : null, h('div.bo-body', null, gIcon(sp.i, '.bo-ico'), h('div.bo-tx', null, h('div.bo-nm', null, (sp.k === 'go' || sp.k === 'jail' || sp.k === 'free' || sp.k === 'gojail') ? sp.n : sp.s || sp.n), sp.p && sp.k !== 'tax' ? h('div.bo-pr', null, String(sp.p)) : sp.k === 'tax' ? h('div.bo-pr', null, '−' + sp.p) : null)),
        h('div.bo-flag'), h('div.bo-built'));
      this.board.append(el);
      return el;
    });
    this.center = h('div.bo-center');
    this.board.append(this.center);
    this.toks = new Map();
    this.chips = h('div.bo-chips');
    area.append(this.board, this.chips);
    this.seen = -1;
    this.q = [];          // events still to show
    this.busy = false;
    this.shownPos = {};   // where each token is drawn (moves step by step)
    this.shownCash = {};
    this.ro = new ResizeObserver(() => this.placeAll());
    this.ro.observe(this.board);
    this.timer = setInterval(() => this.tickAuction(), 200);
  }
  stop() { this.ro.disconnect(); clearInterval(this.timer); this.q = []; }
  update(st) {
    const first = !this.st;
    const evs = (st.evs || []).filter(e => e.q > this.seen);
    if (evs.length) this.seen = evs[evs.length - 1].q;
    // the same table again (it's sent every few seconds): leave the screen be, or a "Sure? Tap again" button forgets the first tap
    const sig = JSON.stringify(Object.assign({}, st, { auction: st.auction && Object.assign({}, st.auction, { left: 0 }) }));
    if (!first && !evs.length && sig === this.sig) { this.st = st; return; }
    this.sig = sig;
    this.st = st;
    if (first) { for (const p of st.players) { this.shownPos[p.id] = p.pos; this.shownCash[p.id] = p.cash; } this.render(); return; }
    this.q.push(...evs);
    if (this.q.length > 40) this.q = this.q.filter(e => e.k === 'win');   // far behind (a slow device): skip to now
    this.pump();
  }
  hand() {}
  /** Shows what happened, one thing after another (dice, then the walk, then the money), then the table as it is now. */
  async pump() {
    if (this.busy) return;
    this.busy = true;
    while (this.q.length && this.area.isConnected) {
      const e = this.q.shift();
      try { await this.show(e); } catch (x) { console.warn('box office', x); }
    }
    this.busy = false;
    if (this.st) { for (const p of this.st.players) { this.shownPos[p.id] = p.pos; this.shownCash[p.id] = p.cash; } this.render(); }
  }
  wait(ms) { return new Promise(ok => setTimeout(ok, this.q.length > 12 ? ms / 4 : ms)); }
  async show(e) {
    const st = this.st;
    if (e.k === 'roll') {
      this.renderCenter(true);
      const dice = this.center.querySelector('.bo-dice');
      if (dice) {
        for (let k = 0; k < 7; k++) {
          dice.replaceChildren(boPips(1 + Math.floor(Math.random() * 6)), boPips(1 + Math.floor(Math.random() * 6)));
          dice.classList.toggle('shake', k % 2 === 0);
          await this.wait(70);
        }
        dice.classList.remove('shake');
        dice.replaceChildren(boPips(e.d[0]), boPips(e.d[1]));
        dice.classList.add('land');
        if (e.d[0] === e.d[1]) dice.append(h('div.bo-dbl', null, 'Doubles!'));
      }
      Sound.play('cursor', .5);
      await this.wait(350);
    } else if (e.k === 'move') {
      const tok = this.tok(e.by);
      if (e.how === 'fly') {
        this.shownPos[e.by] = e.to;
        this.place(e.by, true);
        await this.wait(560);
      } else {
        const dir = e.n < 0 ? -1 : 1;
        for (let s = 0; s < Math.abs(e.n); s++) {
          this.shownPos[e.by] = ((this.shownPos[e.by] != null ? this.shownPos[e.by] : e.from) + dir + 40) % 40;
          this.place(e.by, false, true);
          if (tok) tok.animate([{ translate: '0 0' }, { translate: '0 -' + Math.round(this.cs() * .35) + 'px' }, { translate: '0 0' }], { duration: 150, easing: 'ease-out', composite: 'add' });
          await this.wait(150);
        }
      }
      this.shownPos[e.by] = e.to;
    } else if (e.k === 'pay') {
      if (e.from) { this.shownCash[e.from] = (this.shownCash[e.from] || 0) - e.n; this.floatMoney(e.from, -e.n); }
      if (e.to) { this.shownCash[e.to] = (this.shownCash[e.to] || 0) + e.n; this.floatMoney(e.to, e.n); }
      if (e.from && e.to) this.flyCoins(e.from, e.to);
      this.renderChips();
      await this.wait(e.from && e.to ? 500 : 260);
    } else if (e.k === 'card') {
      this.renderCenter(true, e);
      await this.wait(1800);
    } else if (e.k === 'buy') {
      const own = st.own[e.sp];
      this.cells[e.sp].classList.add('bought');
      this.paintCell(e.sp, [e.by, own ? own[1] : 0, own ? own[2] : 0]);
      setTimeout(() => this.cells[e.sp].classList.remove('bought'), 900);
      await this.wait(300);
    } else if (e.k === 'build') {
      const own = st.own[e.sp];
      this.paintCell(e.sp, [e.by, e.h, own ? own[2] : 0]);
      this.cells[e.sp].classList.add('bought');
      setTimeout(() => this.cells[e.sp].classList.remove('bought'), 900);
      await this.wait(200);
    } else if (e.k === 'jail') {
      const t = this.tok(e.by);
      if (t) { t.classList.add('jailed'); setTimeout(() => t.classList.remove('jailed'), 1200); }
      await this.wait(500);
    } else if (e.k === 'win') {
      const p = st.players.find(x => x.id === e.by);
      burst(this.area, ['#ffd166', '#ff6f61', '#2ed3b7', '#9d8bff', '#ffffff'], { n: 150 });
      banner(this.area, e.by === Games.meId() ? 'You win!' : (p ? p.n : 'Someone') + ' wins!', p ? p.c : '#fff');
    } else if (e.k === 'out') {
      const t = this.tok(e.by);
      if (t) t.classList.add('gone');
      await this.wait(400);
    } else if (e.k === 'turn') {
      this.render();
      await this.wait(120);
    }
  }
  cs() { return this.cells[1].offsetWidth || this.board.clientWidth / 12.4; }
  tok(id) {
    let t = this.toks.get(id);
    const p = this.st && this.st.players.find(x => x.id === id);
    if (!t && p) {
      t = h('div.bo-tok', { style: { '--c': p.c }, title: p.n }, (p.n || '?').trim().charAt(0).toUpperCase());
      this.board.append(t);
      this.toks.set(id, t);
    }
    return t;
  }
  place(id, fly, step) {
    const t = this.tok(id), st = this.st;
    if (!t || !st) return;
    const pos = this.shownPos[id] || 0, cell = this.cells[pos], body = cell.querySelector('.bo-body') || cell;
    const cx = cell.offsetLeft + (body === cell ? 0 : body.offsetLeft) + body.offsetWidth / 2, cy = cell.offsetTop + (body === cell ? 0 : body.offsetTop) + body.offsetHeight / 2;
    const here = st.players.filter(p => !p.out && (this.shownPos[p.id] != null ? this.shownPos[p.id] : p.pos) === pos);
    const k = Math.max(0, here.findIndex(p => p.id === id)), n = here.length;
    const cs = this.cs(), ts = Math.max(14, cs * .42);
    t.style.width = t.style.height = ts + 'px';
    t.style.fontSize = Math.round(ts * .55) + 'px';
    const cols = n > 4 ? 3 : 2, row = Math.floor(k / cols), col = k % cols;
    const spread = n > 1 ? ts * .55 : 0;
    const x = cx + (col - (Math.min(n, cols) - 1) / 2) * spread - ts / 2;
    const y = cy + (row - (Math.ceil(n / cols) - 1) / 2) * spread - ts / 2;
    t.style.transition = fly ? 'left .55s cubic-bezier(.3,1.3,.5,1), top .55s cubic-bezier(.3,1.3,.5,1)' : step ? 'left .14s ease-out, top .14s ease-out' : 'none';
    t.style.left = x + 'px'; t.style.top = y + 'px';
    t.classList.toggle('turn', st.turn === id);
  }
  placeAll() { if (!this.st) return; for (const p of this.st.players) if (!p.out) this.place(p.id); }
  paintCell(i, o) {
    const el = this.cells[i], st = this.st, b = el.querySelector('.bo-built');
    const owner = o && o[0] ? st.players.find(p => p.id === o[0]) : null;
    el.style.setProperty('--o', owner ? owner.c : 'transparent');
    el.classList.toggle('owned', !!owner);
    el.classList.toggle('mort', !!(o && o[2]));
    b.innerHTML = '';
    if (o && o[1] === 5) b.append(h('i.stage', null, '★'));
    else if (o) for (let k = 0; k < o[1]; k++) b.append(h('i'));
  }
  render() {
    const st = this.st;
    if (!st) return;
    st.own.forEach((o, i) => this.paintCell(i, o));
    for (const p of st.players) { if (p.out) { const t = this.toks.get(p.id); if (t) t.classList.add('gone'); } else this.place(p.id); }
    this.renderChips();
    this.renderCenter(false);
    this.renderTrade();
  }
  renderChips() {
    const st = this.st, me = Games.meId();
    this.chips.innerHTML = '';
    for (const p of st.players) {
      const cash = this.shownCash[p.id] != null ? this.shownCash[p.id] : p.cash;
      this.chips.append(h('div.bo-chip' + (st.turn === p.id ? '.turn' : '') + (p.out ? '.out' : '') + (p.id === me ? '.me' : '') + (cash < 0 ? '.debt' : ''), { style: { '--c': p.c }, 'data-id': p.id },
        h('span.bo-dot', null, (p.n || '?').trim().charAt(0).toUpperCase()),
        h('b', null, p.id === me ? 'You' : p.n),
        h('span.bo-cash', null, p.out ? 'out' : '$' + cash.toLocaleString()),
        h('span.bo-deeds', null, st.own.map((o, i) => o[0] === p.id ? h('i' + (o[2] ? '.m' : ''), { style: { '--g': BO_GROUPS[BO[i].g] ? BO_GROUPS[BO[i].g].c : BO[i].k === 'cin' ? '#e9d8ff' : '#9dffb0' }, title: BO[i].n }) : null)),
        p.gc ? h('span.bo-gc', { title: 'Get out of the Cutting Room free' }, gIcon('ticket'), p.gc > 1 ? '×' + p.gc : '') : null,
        p.jail && !p.out ? h('span.bo-jl', { title: 'In the Cutting Room' }, gIcon('scissors')) : null,
        st.phase !== 'lobby' && st.phase !== 'over' && p.id !== me && !p.out && st.players.some(x => x.id === me && !x.out) && !st.trade ? h('button.bo-tradebtn', { type: 'button', title: 'Offer a trade', onclick: () => this.tradeWith(p.id) }, gIcon('trade')) : null));
    }
  }
  floatMoney(id, n) {
    const chip = this.chips.querySelector('[data-id="' + id + '"]');
    if (!chip) return;
    const f = h('div.bo-float' + (n < 0 ? '.neg' : ''), null, (n > 0 ? '+' : '−') + '$' + Math.abs(n));
    chip.append(f);
    setTimeout(() => f.remove(), 1300);
  }
  flyCoins(from, to) {
    const a = this.chips.querySelector('[data-id="' + from + '"]'), b = this.chips.querySelector('[data-id="' + to + '"]');
    if (!a || !b) return;
    const ar = this.area.getBoundingClientRect(), r1 = a.getBoundingClientRect(), r2 = b.getBoundingClientRect();
    for (let k = 0; k < 5; k++) {
      const c = h('div.bo-coin', null, '$');
      this.area.append(c);
      const x1 = r1.left - ar.left + r1.width / 2, y1 = r1.top - ar.top + r1.height / 2, x2 = r2.left - ar.left + r2.width / 2, y2 = r2.top - ar.top + r2.height / 2;
      c.animate([{ transform: 'translate(' + x1 + 'px,' + y1 + 'px) scale(.6)', opacity: 0 }, { transform: 'translate(' + ((x1 + x2) / 2) + 'px,' + (Math.min(y1, y2) - 50) + 'px) scale(1)', opacity: 1 }, { transform: 'translate(' + x2 + 'px,' + y2 + 'px) scale(.7)', opacity: .2 }],
        { duration: 520, delay: k * 60, easing: 'ease-in-out', fill: 'both' }).onfinish = () => c.remove();
    }
  }
  renderCenter(busy, cardEv) {
    const st = this.st, me = Games.meId(), meP = st.players.find(p => p.id === me);
    const c = this.center;
    c.innerHTML = '';
    c.append(h('div.bo-marquee', null, h('div.bo-title', null, 'Box Office'), h('div.bo-sub', null, st.phase === 'lobby' ? 'Now casting' : st.phase === 'over' ? 'That’s a wrap' : 'Now showing')));
    if (st.phase === 'lobby') {
      c.append(h('div.bo-msg', null, st.players.length + ' joined: ' + st.players.map(p => p.n).join(', ')));
      const acts = h('div.bo-acts');
      if (!meP && st.players.length < 8) acts.append(h('button.btn.primary', { type: 'button', onclick: () => Games.tell('in', { op: 'join' }) }, 'Join'));
      if (meP && st.players.length >= 2) acts.append(h('button.btn.primary', { type: 'button', onclick: () => Games.tell('in', { op: 'deal' }) }, 'Start the game'));
      if (st.players.length < 2) acts.append(h('div.bo-small', null, 'Needs at least 2 players.'));
      c.append(acts, h('div.bo-small', null, 'Roll and move round the studio. Buy places, charge rent, collect a whole colour to add set pieces (higher rent), trade with each other. Last one not bankrupt wins.'));
      return;
    }
    const dice = h('div.bo-dice', null, boPips(st.dice[0]), boPips(st.dice[1]));
    c.append(dice);
    const card = cardEv || (!busy && st.card);
    if (card) c.append(h('div.bo-card.' + card.deck, null, h('b', null, gIcon(card.deck === 'prem' ? 'star' : 'paper'), card.deck === 'prem' ? 'Premiere' : 'Gossip'), h('span', null, card.text)));
    if (busy) return;
    const turnP = st.players.find(p => p.id === st.turn);
    const mine = turnP && turnP.id === me;
    const acts = h('div.bo-acts');
    const debt = st.players.filter(p => !p.out && p.cash < 0);
    if (st.phase === 'over') {
      const w = st.players.find(p => p.id === st.winner);
      c.append(h('div.bo-msg.big', null, (w ? (w.id === me ? 'You win!' : w.n + ' wins!') : 'Game over')));
    } else if (meP && meP.cash < 0) {
      c.append(h('div.bo-msg.warn', null, 'You owe $' + (-meP.cash) + '. Tap your places to sell set pieces or mortgage them, or give up.'));
      acts.append(boTwice('', 'Go bankrupt', () => Games.tell('in', { op: 'bankrupt' })));
    } else if (debt.length) {
      c.append(h('div.bo-msg', null, 'Waiting for ' + debt.map(p => p.n).join(', ') + ' to raise money…'));
    } else if (st.phase === 'auction' && st.auction) {
      const a = st.auction, sp = BO[a.sp], lead = st.players.find(p => p.id === a.by);
      c.append(h('div.bo-msg', null, 'Auction: ' + sp.n + ' (worth $' + sp.p + ')'),
        h('div.bo-bid', null, a.by ? '$' + a.bid + ' — ' + (a.by === me ? 'you' : lead ? lead.n : '') : 'No bids yet'),
        h('div.bo-timer', null, h('i', { style: { width: Math.min(100, a.left / 100) + '%' } })));
      if (meP && !meP.out && a.by !== me) for (const n of [1, 10, 50, 100]) acts.append(h('button.btn' + (n === 10 ? '.primary' : ''), { type: 'button', disabled: a.bid + n > meP.cash, onclick: () => Games.tell('in', { op: 'bid', n }) }, '+' + n));
      this.auAt = { left: a.left, at: performance.now() };
    } else if (mine) {
      if (st.phase === 'roll' && turnP.jail) {
        c.append(h('div.bo-msg', null, 'You’re in the Cutting Room. Roll doubles to get out, or pay.'));
        acts.append(h('button.btn.primary', { type: 'button', onclick: () => Games.tell('in', { op: 'roll' }) }, 'Roll for doubles'),
          h('button.btn', { type: 'button', disabled: turnP.cash < 50, onclick: () => Games.tell('in', { op: 'jailpay' }) }, 'Pay 50'),
          turnP.gc ? h('button.btn', { type: 'button', onclick: () => Games.tell('in', { op: 'jailcard' }) }, 'Use your pass') : null);
      } else if (st.phase === 'buy') {   // before "roll again": doubles onto a free place still needs buying or auctioning first
        const sp = BO[turnP.pos];
        c.append(h('div.bo-msg', null, 'Buy ' + sp.n + ' for $' + sp.p + '?' + (st.again ? ' Then roll again (doubles).' : '')));
        acts.append(h('button.btn.primary', { type: 'button', disabled: turnP.cash < sp.p, onclick: () => Games.tell('in', { op: 'buy' }) }, 'Buy $' + sp.p),
          h('button.btn', { type: 'button', onclick: () => Games.tell('in', { op: 'pass' }) }, 'Auction it'));
      } else if (st.phase === 'roll' || st.again) {
        c.append(h('div.bo-msg', null, st.again ? 'Doubles: roll again!' : 'Your turn!'));
        acts.append(h('button.btn.primary.bo-roll', { type: 'button', onclick: () => Games.tell('in', { op: 'roll' }) }, gIcon('dice'), 'Roll'));
      } else {
        c.append(h('div.bo-msg', null, 'Build, trade or mortgage now if you like.'));
        acts.append(h('button.btn.primary', { type: 'button', onclick: () => Games.tell('in', { op: 'end' }) }, 'End turn'));
      }
    } else if (turnP) {
      c.append(h('div.bo-msg', null, (st.phase === 'buy' ? turnP.n + ' is deciding whether to buy…' : turnP.n + '’s turn')));
    }
    const away = st.waiting && st.players.find(p => p.id === st.waiting);
    if (away && away.id !== me && meP && !meP.out) {
      c.append(h('div.bo-small', null, away.n + (away.cash < 0 ? ' hasn’t sorted out what they owe' : ' hasn’t moved') + ' for a while. Away, or lost touch?'));
      acts.append(boTwice('', away.cash < 0 ? 'Sell up for ' + away.n : 'Move on for ' + away.n, () => Games.tell('in', { op: 'skip' })));
    }
    c.append(acts);
    c.append(h('div.bo-log', null, st.log.slice(-3).map(l => h('div', null, l))));
    if (st.phase !== 'over' && st.starter === me) { const b = boTwice('.bo-finish', 'End game now (richest wins)', () => Games.tell('in', { op: 'finish' })); c.append(b); }
  }
  tickAuction() {
    const st = this.st, bar = this.center.querySelector('.bo-timer i');
    if (!bar || !st || !st.auction || !this.auAt) return;
    const left = this.auAt.left - (performance.now() - this.auAt.at);
    bar.style.width = Math.max(0, Math.min(100, left / 100)) + '%';
  }
  /** A space's card: rents, who owns it, and what you can do with it. */
  info(i) {
    const st = this.st, sp = BO[i], me = Games.meId();
    if (!st) return;
    const o = st.own[i], owner = o[0] ? st.players.find(p => p.id === o[0]) : null, g = BO_GROUPS[sp.g];
    const sim = Object.assign(Object.create(PolySim.prototype), { own: st.own.map(o => ({ o: o[0], h: o[1], m: o[2] })) });   // the rules, checked against what this device sees
    const rows = [];
    if (sp.k === 'prop') {
      rows.push(['Rent', sp.rent[0]], ['Whole colour', sp.rent[0] * 2]);
      for (let k = 1; k <= 4; k++) rows.push([k + ' set piece' + (k > 1 ? 's' : ''), sp.rent[k]]);
      rows.push(['Premiere stage ★', sp.rent[5]], ['Set piece costs', g.house]);
    } else if (sp.k === 'cin') rows.push(['1 cinema', 25], ['2 cinemas', 50], ['3 cinemas', 100], ['All 4', 200]);
    else if (sp.k === 'util') rows.push(['One owned', '4× roll'], ['Both owned', '10× roll']);
    const box = h('div.bo-info', { style: { '--g': g ? g.c : '#8fd3ff' } },
      h('div.bo-info-h', null, gIcon(sp.i), h('b', null, sp.n)),
      h('div.bo-info-b', null,
        sp.p && sp.k !== 'tax' ? h('div', null, 'Price $' + sp.p + (sp.k !== 'tax' ? ' · mortgage $' + sp.p / 2 : '')) : null,
        sp.k === 'tax' ? h('div', null, 'Pay $' + sp.p + ' when you land here.') : null,
        sp.k === 'go' ? h('div', null, 'Collect $200 every time you pass.') : null,
        sp.k === 'jail' ? h('div', null, 'Stuck here: roll doubles, pay $50, or use a pass. Just passing by is fine.') : null,
        sp.k === 'gojail' ? h('div', null, 'Go straight to the Cutting Room. Don’t collect $200.') : null,
        sp.k === 'free' ? h('div', null, 'Nothing happens. Have a coffee.') : null,
        sp.k === 'prem' || sp.k === 'goss' ? h('div', null, 'Draw a card.') : null,
        rows.length ? h('table', null, rows.map(r => h('tr', null, h('td', null, r[0]), h('td', null, typeof r[1] === 'number' ? '$' + r[1] : r[1])))) : null,
        owner ? h('div.bo-owner', { style: { '--c': owner.c } }, 'Owned by ' + (owner.id === me ? 'you' : owner.n) + (o[2] ? ' · mortgaged' : '') + (o[1] === 5 ? ' · premiere stage' : o[1] ? ' · ' + o[1] + ' set piece' + (o[1] > 1 ? 's' : '') : '')) : sp.p && sp.k !== 'tax' ? h('div.bo-owner', null, 'Not owned yet') : null));
    const acts = h('div.bo-acts');
    if (owner && owner.id === me && st.phase !== 'over') {
      const ok = (fn) => fn.call(sim, me, i);
      if (sp.k === 'prop' && ok(PolySim.prototype.canBuild) && o[1] < 5 && !o[2]) acts.append(h('button.btn.primary', { type: 'button', onclick: () => { Games.tell('in', { op: 'build', sp: i }); box.remove(); } }, (o[1] === 4 ? 'Premiere stage' : 'Add set piece') + ' $' + g.house));
      if (sp.k === 'prop' && o[1] && ok(PolySim.prototype.canSell)) acts.append(h('button.btn', { type: 'button', onclick: () => { Games.tell('in', { op: 'sell', sp: i }); box.remove(); } }, 'Sell one +$' + g.house / 2));
      if (!o[2] && !o[1] && ok(PolySim.prototype.canMortgage)) acts.append(h('button.btn', { type: 'button', onclick: () => { Games.tell('in', { op: 'mortgage', sp: i }); box.remove(); } }, 'Mortgage +$' + sp.p / 2));
      if (o[2]) acts.append(h('button.btn', { type: 'button', onclick: () => { Games.tell('in', { op: 'unmortgage', sp: i }); box.remove(); } }, 'Pay off −$' + Math.ceil(sp.p * .55)));
    }
    box.append(acts, h('button.btn.bo-close', { type: 'button', onclick: () => box.remove() }, 'Close'));
    this.area.querySelectorAll('.bo-info').forEach(e => e.remove());
    this.area.append(box);
  }
  /** Make an offer: some of your places and money for some of theirs. */
  tradeWith(id) {
    const st = this.st, me = Games.meId(), them = st.players.find(p => p.id === id), meP = st.players.find(p => p.id === me);
    const built = g => BO.some((s, j) => s.g === g && s.k === 'prop' && st.own[j][1]);
    const mineList = BO.map((s, i) => i).filter(i => st.own[i][0] === me && !(BO[i].k === 'prop' && built(BO[i].g)));
    const theirList = BO.map((s, i) => i).filter(i => st.own[i][0] === id && !(BO[i].k === 'prop' && built(BO[i].g)));
    const pick = (list) => h('div.bo-tl', null, list.length ? list.map(i => h('label', { style: { '--g': BO_GROUPS[BO[i].g] ? BO_GROUPS[BO[i].g].c : '#8fd3ff' } }, h('input', { type: 'checkbox', value: i }), BO[i].n + (st.own[i][2] ? ' (mortgaged)' : ''))) : h('div.bo-small', null, 'Nothing to trade.'));
    const give = pick(mineList), get = pick(theirList);
    const gcash = h('input', { type: 'number', min: 0, max: meP.cash, step: 10, value: 0 }), tcash = h('input', { type: 'number', min: 0, max: them.cash, step: 10, value: 0 });
    const box = h('div.bo-info.bo-trade', null, h('div.bo-info-h', null, gIcon('trade'), h('b', null, 'Trade with ' + them.n)),
      h('div.bo-cols', null, h('div', null, h('div.bo-small', null, 'You give'), give, h('label.bo-cashin', null, '$ ', gcash)), h('div', null, h('div.bo-small', null, 'You get'), get, h('label.bo-cashin', null, '$ ', tcash))),
      h('div.bo-acts', null, h('button.btn.primary', { type: 'button', onclick: () => {
        const sel = el => [...el.querySelectorAll('input:checked')].map(x => +x.value);
        Games.tell('in', { op: 'offer', to: id, give: sel(give), get: sel(get), gcash: +gcash.value || 0, tcash: +tcash.value || 0 });
        box.remove();
      } }, 'Send offer'), h('button.btn', { type: 'button', onclick: () => box.remove() }, 'Cancel')));
    this.area.querySelectorAll('.bo-info').forEach(e => e.remove());
    this.area.append(box);
  }
  renderTrade() {
    const st = this.st, me = Games.meId(), t = st.trade;
    const old = this.area.querySelector('.bo-offer');
    if (!t) { if (old) old.remove(); return; }
    const key = JSON.stringify(t);
    if (old && old.dataset.key === key) return;
    if (old) old.remove();
    const a = st.players.find(p => p.id === t.from), b = st.players.find(p => p.id === t.to);
    const list = (ids, cash) => h('div.bo-tl', null, ids.map(i => h('div', { style: { '--g': BO_GROUPS[BO[i].g] ? BO_GROUPS[BO[i].g].c : '#8fd3ff' } }, BO[i].n)), cash ? h('div', null, '$' + cash) : null, !ids.length && !cash ? h('div.bo-small', null, 'nothing') : null);
    const box = h('div.bo-offer', { 'data-key': key },
      h('div.bo-info-h', null, gIcon('trade'), h('b', null, (a.id === me ? 'You' : a.n) + ' → ' + (b.id === me ? 'you' : b.n))),
      h('div.bo-cols', null, h('div', null, h('div.bo-small', null, (a.id === me ? 'You' : a.n) + ' give' + (a.id === me ? '' : 's')), list(t.give, t.gcash)), h('div', null, h('div.bo-small', null, 'for'), list(t.get, t.tcash))),
      h('div.bo-acts', null,
        b.id === me ? h('button.btn.primary', { type: 'button', onclick: () => Games.tell('in', { op: 'accept' }) }, 'Accept') : null,
        b.id === me ? h('button.btn', { type: 'button', onclick: () => Games.tell('in', { op: 'cancel' }) }, 'No thanks') : null,
        a.id === me ? h('button.btn', { type: 'button', onclick: () => Games.tell('in', { op: 'cancel' }) }, 'Withdraw') : null,
        a.id !== me && b.id !== me ? h('div.bo-small', null, 'Waiting for ' + b.n + '…') : null));
    this.area.append(box);
  }
}

GAME_KINDS.poly = { name: 'Box Office', icon: 'clapper', blurb: 'Roll round a film studio, buy places, charge rent, build sets up and trade. Last one not bankrupt wins. 2–8 players (the board opens the wide panel).', Sim: PolySim, View: PolyView };

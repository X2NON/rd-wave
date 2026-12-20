'use strict';
/* Watch-party extras for rooms (loaded after room.js and voice.js).

   A break: the host pauses everyone for a few minutes. A countdown shows over everyone's video and on the Together
   tab, and the film carries on for everyone when it runs out, or sooner when someone presses play. The host calls
   one from the Together tab, by pressing B in the player (PC), or by typing /break (or /break 10) in the room's
   chat; /back ends it.

   A vote on what to watch: the host adds up to four films or shows from their pages ("Add to the room's vote"),
   everyone taps one on the Together tab, and the host picks the winner (a tie: chance decides). The winner's page
   opens for the host, to pick a source as usual. */

const Party = {
  // ---------------------------------------------------------------- the break

  /** How long the break still has to run (ms); 0 when there's none. */
  left(s) {
    if (!s) return 0;
    const until = s.host ? (s.brk && s.brk.until) : s.brkUntil;
    return until ? Math.max(0, until - Date.now()) : 0;
  },
  on(s) { return !!s && (s.host ? !!s.brk : !!s.brkUntil); },
  clock(ms) { const t = Math.ceil(ms / 1000); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); },
  noteText(s) { return 'Break  ·  back in ' + this.clock(this.left(s)); },

  async startBreak(s, min) {
    if (!s || !s.host) return;
    if (s.phase !== 'playing') { toast('A break is for while you\'re watching something.'); return; }
    min = Math.max(1, Math.min(60, Math.round(Number(min) || 5)));
    s.autoPaused = false;   // a pause for someone's copy mustn't end the break when it catches up
    s.brk = { until: Date.now() + min * 60e3, min };
    Room.rlog('break: ' + min + ' min');
    await Room.command(s, 'pause', s.play.t, this.noteText(s));
    this.push(s);
    Room.note(s.name + ' called a ' + min + '-minute break.');
  },
  more(s, min) {
    if (!s || !s.host || !s.brk) return;
    s.brk.until += min * 60e3;
    this.push(s);
    this.tellPlayer(s);
  },
  async endBreak(s, note) {
    if (!s || !s.host || !s.brk) return;
    s.brk = null;
    Room.rlog('break over');
    this.push(s);
    if (s.phase === 'playing') await Room.command(s, 'play', s.play.t, note || 'Break\'s over');
  },
  /** Someone pressed play during the break (room.js): it's over. */
  playPressed(s) {
    if (!s || !s.host || !s.brk) return;
    s.brk = null;
    this.push(s);
  },
  /** From the player (B on the PC): a 5-minute break, or the end of the one that's on. */
  fromPlayer() {
    const s = Room.s;
    if (!s) return;
    if (!s.host) { Room.cmdMine('note', 0, (s.hostName || 'The host') + ' can call a break'); return; }
    if (s.brk) this.endBreak(s, 'Break\'s over');
    else this.startBreak(s, 5);
  },
  /** The room's chat: /break, /break 10, /back. True when it was one (and so isn't sent as chat). */
  chatCommand(s, text) {
    const q = /^\/quiet\b\s*(on|off)?/i.exec(String(text || '').trim());   // /quiet, /quiet off: quiet mode
    if (q && s) {
      if (!s.host) Side.add({ note: 'Only ' + (s.hostName || 'the host') + ' can turn quiet mode on or off.' });
      else Room.setQuiet(q[1] ? q[1].toLowerCase() === 'on' : !s.quiet);
      return true;
    }
    const m = /^\/(break|pause|back|resume)\b\s*(\d+)?/i.exec(String(text || '').trim());
    if (!m || !s) return false;
    if (!s.host) { Side.add({ note: 'Only ' + (s.hostName || 'the host') + ' can call a break.' }); return true; }
    const ending = /back|resume/i.test(m[1]);
    if (ending) { if (s.brk) this.endBreak(s, 'Break\'s over'); else Side.add({ note: 'There\'s no break on.' }); return true; }
    if (s.brk) { this.more(s, Number(m[2]) || 5); Side.add({ note: 'The break is now ' + this.clock(this.left(s)) + ' longer.' }); return true; }
    this.startBreak(s, Number(m[2]) || 5);
    return true;
  },
  /** Host: everyone gets the news now, not at the next update. */
  push(s) {
    Room.toAll({ type: 'roster', roster: Room.roster(s) });
    Room.changed();
  },
  /** Once a second (Room's loop). */
  tick(s) {
    if (s.host && s.brk && s.phase !== 'playing') { s.brk = null; this.push(s); }   // the video was stopped
    if (s.host && s.brk && Date.now() >= s.brk.until) { this.endBreak(s, 'Break\'s over'); return; }
    if (!s.host && s.brkUntil && Date.now() > s.brkUntil + 15e3) s.brkUntil = 0;   // the host's word that it's over got lost
    if (this.on(s)) this.tellPlayer(s);
    this.tickView(s);
  },
  /** The countdown over the video (the player's note, kept up by saying it again each second). */
  tellPlayer(s) {
    if (s.mine && s.mine.open && this.left(s) > 0) Room.cmdMine('note', 0, this.noteText(s));
  },

  // ---------------------------------------------------------------- the vote

  poll(s) { return s ? (s.host ? s.poll : (s.roster && s.roster.poll) || null) : null; },
  /** On a film's or show's page: the host can put it up for a vote. */
  titleButton(type, m) {
    const s = Room.s;
    if (!s || !s.host || !m || !m.id) return null;
    const p = s.poll && s.poll.winner == null ? s.poll : null;
    const inIt = !!(p && p.items.some(x => x.id === m.id));
    const b = h('button.chip.f' + (inIt ? '.on' : ''), { onclick: () => {
      if (inIt) { this.remove(s, s.poll.items.findIndex(x => x.id === m.id)); toast('Taken out of the vote.'); }
      else this.add(type, m);
      b.replaceWith(this.titleButton(type, m) || h('span'));
    } }, inIt ? '✓ In the room\'s vote' : '+ Add to the room\'s vote');
    return b;
  },
  add(type, m) {
    const s = Room.s;
    if (!s || !s.host) return;
    if (!s.poll || s.poll.winner != null) s.poll = { id: Math.random().toString(36).slice(2, 10), items: [], votes: {}, winner: null };
    const p = s.poll;
    if (p.items.some(x => x.id === m.id)) return;
    if (p.items.length >= 4) { toast('The vote already has four. Take one out first (on the Together tab).'); return; }
    p.items.push({ type, id: m.id, name: String(m.name || 'Untitled').slice(0, 80), poster: m.poster || '', year: String(m.releaseInfo || m.year || '').slice(0, 12) });
    if (p.items.length === 2) Room.note('Vote on what to watch next, on the Together tab.');
    toast(p.items.length < 2 ? 'Added to the room\'s vote. Add at least one more.' : 'Added to the room\'s vote (' + p.items.length + ' of 4).');
    this.push(s);
  },
  remove(s, i) {
    const p = s && s.host && s.poll;
    if (!p || i < 0 || i >= p.items.length) return;
    p.items.splice(i, 1);
    for (const k of Object.keys(p.votes)) {
      if (p.votes[k] === i) delete p.votes[k];
      else if (p.votes[k] > i) p.votes[k]--;
    }
    if (!p.items.length) s.poll = null;
    this.push(s);
  },
  vote(i) {
    const s = Room.s;
    const p = this.poll(s);
    if (!p || p.winner != null || !p.items[i]) return;
    s.myVote = { poll: p.id, i };
    if (s.host) this.gotVote(s, { by: s.id, poll: p.id, i });
    else Room.sendHost({ type: 'soc', k: 'vote', poll: p.id, i, by: s.id });
    this.drawPoll(s, true);
  },
  /** Host: someone's vote (theirs replaces any earlier one). */
  gotVote(s, m) {
    const p = s.host && s.poll;
    if (!p || p.id !== m.poll || p.winner != null || !m.by) return;
    const i = Number(m.i);
    if (!(i >= 0 && i < p.items.length)) return;
    p.votes[m.by] = i;
    this.push(s);
  },
  counts(p) {
    const c = p.items.map(() => 0);
    for (const k in p.votes) if (c[p.votes[k]] != null) c[p.votes[k]]++;
    return c;
  },
  pick(s) {
    const p = s && s.host && s.poll;
    if (!p || p.items.length < 2) return;
    const c = this.counts(p);
    const top = Math.max(...c);
    const best = c.map((n, i) => n === top ? i : -1).filter(i => i >= 0);
    p.winner = best[Math.floor(Math.random() * best.length)];
    const w = p.items[p.winner];
    Room.note(w.name + ' won the vote' + (best.length > 1 ? ' (a tie, so chance decided)' : '') + '.');
    Room.rlog('vote: ' + w.name + ' won (' + c.join('/') + ')');
    this.push(s);
    openTitle(w.type, w.id, { id: w.id, type: w.type, name: w.name, poster: w.poster }).catch(fail);
  },
  clear(s) { if (s && s.host) { s.poll = null; this.push(s); } },

  // ---------------------------------------------------------------- the Together tab

  /** Its place on the Together tab (room.js lobby). */
  view() {
    this.el = h('div.party');
    this.sig = '';
    return this.el;
  },
  draw(s) {
    const el = this.el;
    if (!el || !el.isConnected) return;
    const p = this.poll(s);
    const sig = JSON.stringify([s.host, s.phase, this.on(s), p && [p.id, p.items.map(x => x.id), p.votes, p.winner], s.myVote, Side.quiet]);
    if (sig === this.sig) { this.tickView(s); return; }
    this.sig = sig;
    el.innerHTML = '';
    const brk = this.drawBreak(s);
    if (brk) el.append(brk);
    const poll = this.drawPoll(s);
    if (poll) el.append(poll);
    const quiet = this.drawQuiet(s);
    if (quiet) el.append(quiet);
  },
  /** Quiet mode: the host's switch; the others only see it while it's on. */
  drawQuiet(s) {
    if (!s.host && !Side.quiet) return null;
    const on = Side.quiet;
    return h('div.panel.pquiet' + (on ? '.on' : ''), null,
      h('div', null, h('div.t1', null, 'Quiet mode' + (on ? ' is on' : '')),
        h('div.t3', null, s.host ? 'Nobody can use effects (reactions) or the soundboard, you included. Chat and voice still work. From the player: type /quiet in the chat.'
          : (s.hostName || 'The host') + ' turned off effects and the soundboard for everyone. Chat and voice still work.')),
      s.host ? h('button.chip.f' + (on ? '.on' : ''), { 'data-key': 'quiet', 'aria-pressed': on ? 'true' : 'false', onclick: () => Room.setQuiet(!on) }, on ? 'On' : 'Off') : null);
  },
  drawBreak(s) {
    if (this.on(s)) {
      this.cd = h('div.pb-time', null, this.clock(this.left(s)));
      const acts = s.host ? h('div.pb-acts', null,
        h('button.btn.f', { 'data-key': 'brk5', onclick: () => this.more(s, 5), html: icon('plus') + '<span>5 minutes</span>' }),
        h('button.btn.primary.f', { 'data-key': 'brkend', onclick: () => this.endBreak(s, 'Break\'s over').catch(fail), html: icon('play') + '<span>Carry on now</span>' })) : null;
      return h('div.panel.pbreak', null,
        h('div', null, h('div.kicker', null, 'Break'), this.cd,
          h('div.t3', null, 'The film carries on for everyone when the time\'s up' + (s.host ? '.' : ', or when ' + (s.hostName || 'the host') + ' says so.'))),
        acts);
    }
    this.cd = null;
    if (!s.host || s.phase !== 'playing') return null;
    return h('div.panel.pbreak.off', null,
      h('div', null, h('div.t1', null, 'Take a break'),
        h('div.t3', null, 'Pauses everyone with a countdown on their screens. From the player: press B, or type /break 10 in the chat.')),
      h('div.pb-acts', null, [5, 10, 15].map(n => h('button.btn.f', { 'data-key': 'brk' + n, onclick: () => this.startBreak(s, n).catch(fail) }, n + ' min'))));
  },
  tickView(s) {
    if (this.cd && this.cd.isConnected) this.cd.textContent = this.clock(this.left(s));
  },
  drawPoll(s, again) {
    if (again) { this.sig = ''; this.draw(s); return null; }
    const p = this.poll(s);
    if (!p || !p.items.length) {
      if (!s.host || s.phase === 'playing') return null;
      return h('div.panel.ppoll.empty', null, h('div.t1', null, 'Can\'t decide what to watch?'),
        h('div.t3', null, 'Open a film or show and press "Add to the room\'s vote". Add two to four, and everyone here picks one.'));
    }
    const c = this.counts(p);
    const total = c.reduce((a, b) => a + b, 0);
    const mine = p.votes[s.id] != null ? p.votes[s.id] : s.myVote && s.myVote.poll === p.id ? s.myVote.i : null;
    const done = p.winner != null;
    const cards = p.items.map((it, i) => {
      const card = h('button.pp-card' + (mine === i ? '.mine' : '') + (done && p.winner === i ? '.won' : '') + (done && p.winner !== i ? '.lost' : ''), {
        type: 'button', disabled: done, 'data-key': 'vote' + i, onclick: () => this.vote(i),
        title: done ? '' : mine === i ? 'Your vote' : 'Vote for ' + it.name },
        it.poster ? h('img', { src: art(it.poster), alt: '', loading: 'lazy' }) : h('div.pp-noart', { html: icon(it.type === 'series' ? 'tv' : 'film', true) }),
        h('div.pp-name', null, it.name),
        h('div.pp-count', null, c[i] + (c[i] === 1 ? ' vote' : ' votes') + (mine === i ? ' · yours' : '')),
        h('div.pp-bar', null, h('i', { style: { width: (total ? c[i] / total * 100 : 0) + '%' } })));
      if (s.host && !done) card.append(h('span.pp-x', { title: 'Take it out', onclick: e => { e.stopPropagation(); this.remove(s, i); } }, '×'));
      return card;
    });
    const head = done
      ? h('div.t1', null, p.items[p.winner].name + ' won' + (s.host ? '' : '. ' + (s.hostName || 'The host') + ' is setting it up.'))
      : h('div.t1', null, 'Vote on what to watch', h('span.dimtext', null, '  ·  ' + total + ' of ' + Room.members() + ' voted'));
    const acts = s.host ? h('div.pb-acts', null,
      done ? h('button.btn.f', { 'data-key': 'pollopen', onclick: () => { const w = p.items[p.winner]; openTitle(w.type, w.id, { id: w.id, type: w.type, name: w.name, poster: w.poster }).catch(fail); }, html: icon('play') + '<span>Open ' + p.items[p.winner].name + '</span>' })
        : h('button.btn.primary.f', { 'data-key': 'pollpick', disabled: p.items.length < 2, onclick: () => this.pick(s), html: icon('flag') + '<span>Pick the winner</span>' }),
      h('button.btn.quiet.f', { 'data-key': 'pollclear', onclick: () => this.clear(s) }, done ? 'Done' : 'Cancel the vote')) : null;
    return h('div.panel.ppoll', null, h('div.pp-head', null, head, acts),
      !done && p.items.length < 2 && s.host ? h('div.t3', null, 'Add at least one more from a film\'s or show\'s page.') : null,
      h('div.pp-cards', null, cards));
  }
};

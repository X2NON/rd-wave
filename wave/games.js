/* The side panel next to the player in a room: chat (the comments also fly over the video), reactions
   everyone sees, and games to play together while the film runs. The room's host runs every game: the
   others send their moves to it, and it sends everyone what the game looks like now. */

const PERSON_COLORS = ['#8fd3ff', '#ffb86b', '#9dffa8', '#ff8fd0', '#d3b8ff', '#ffe27a', '#7af0e0', '#ff9a8f'];
function personColor(id) {
  let x = 0;
  for (const ch of String(id || '')) x = (x * 31 + ch.charCodeAt(0)) >>> 0;
  return PERSON_COLORS[x % PERSON_COLORS.length];
}
// each plays its own animation over the video (PlayerSocial.cs on PC, Social.java on Android)
const REACTIONS = [['party', '\u{1F389}', 'Confetti'], ['up', '\u{1F44D}', 'Thumbs up'], ['down', '\u{1F44E}', 'Thumbs down'], ['lol', '\u{1F602}', 'Crying laughing'],
  ['love', '\u2764\uFE0F', 'Love it'], ['wow', '\u{1F62E}', 'Wow'], ['fire', '\u{1F525}', 'Fire'], ['clap', '\u{1F44F}', 'Applause'],
  ['cry', '\u{1F62D}', 'Sobbing'], ['scared', '\u{1F631}', 'Scared'], ['dead', '\u{1F480}', 'I\u2019m dead'], ['mind', '\u{1F92F}', 'Mind blown']];
const REACT_GLYPH = Object.fromEntries(REACTIONS.map(([k, g]) => [k, g]));

// ================================================================== the panel

const Side = {
  on: false, tab: 'chat', wide: false, el: null, quiet: false, hud: typeof Settings === 'undefined' || Settings.voiceHud !== false, log: [], flying: Store.get('wave.danmaku', true), lastReact: 0, lastSfx: 0, sfxOpen: Store.get('wave.sfxOpen', true),

  build() {
    if (this.el) return this.el;
    const tabBtn = (id, label) => h('button.side-tab', { type: 'button', 'data-tab': id, onclick: () => this.setTab(id) }, label, h('span.side-who'));
    this.logEl = h('div.side-log');
    this.input = h('input.side-input', { type: 'text', maxlength: '120', placeholder: 'Say something to the room…', autocomplete: 'off' });
    const form = h('form.side-say', { onsubmit: e => { e.preventDefault(); this.say(); } }, this.input, h('button.side-send', { type: 'submit' }, 'Send'));
    const reacts = h('div.side-reacts', null, REACTIONS.map(([k, g, t]) => h('button.side-react.r-' + k, { type: 'button', title: t, onclick: () => this.react(k) }, h('span.rg', null, g))));
    const fly = h('input', { type: 'checkbox', onchange: e => { this.flying = e.target.checked; Store.set('wave.danmaku', this.flying); if (Host.kind !== 'web') Host.pc('room/social', { kind: 'danmaku', on: this.flying ? 1 : 0 }).catch(() => null); } });
    fly.checked = this.flying;
    // the soundboard: everyone in the room hears what you press
    this.sfxBtns = {};
    const grid = h('div.sfx-grid', null, SFX.map(([k, label]) => (this.sfxBtns[k] = h('button.sfx-btn', { type: 'button', title: 'Play "' + label + '" for everyone', onclick: () => this.sfx(k) }, h('i.sfx-wave'), h('span', null, label)))));
    const sfxHead = h('button.sfx-head', { type: 'button', onclick: () => { this.sfxOpen = !this.sfxOpen; Store.set('wave.sfxOpen', this.sfxOpen); box.classList.toggle('open', this.sfxOpen); } },
      h('span.sfx-note', null, '\u266A'), h('span', null, 'Soundboard'), h('span.sfx-sub', null, 'everyone hears it'), h('span.sfx-chev', null, '\u203A'));
    const box = h('div.sfx' + (this.sfxOpen ? '.open' : ''), null, sfxHead, grid);
    this.quietNote = h('div.side-quiet', null, 'Quiet mode is on: no effects or soundboard.');
    this.quietBox = h('input', { type: 'checkbox', onchange: e => Room.setQuiet(e.target.checked) });
    this.quietOpt = h('label.side-opt.side-tight', null, this.quietBox, h('span', null, 'Quiet mode: no effects or soundboard for anyone'));
    this.hudBox = h('input', { type: 'checkbox', onchange: e => this.askHud(e.target.checked) });
    this.hudBox.checked = this.hud;
    const hudOpt = h('label.side-opt.side-tight', null, this.hudBox, h('span', null, 'Show who\'s in voice over the video'));
    this.chatEl = h('div.side-chat', null, this.logEl, this.quietNote, reacts, box, form, h('label.side-opt', null, fly, h('span', null, 'Show comments flying over the video')), hudOpt, this.quietOpt);
    this.gamesEl = h('div.side-games');
    this.wideBtn = h('button.side-icon', { type: 'button', title: 'Wider panel', onclick: () => Host.pc('room/panel', { on: 1, tab: this.tab, wide: this.wide ? 0 : 1 }).catch(() => null) }, '⇔');
    this.el = h('aside', { id: 'side' },
      h('div.side-head', null, tabBtn('chat', 'Chat'), tabBtn('games', 'Games'), h('div.grow'), this.wideBtn,
        h('button.side-icon', { type: 'button', title: 'Close (back to the video)', onclick: () => Host.pc('room/panel', { on: 0 }).catch(() => null) }, '×')),
      this.chatEl, this.gamesEl);
    document.body.append(this.el);
    this.drawQuiet();
    document.addEventListener('keydown', e => {
      if (!this.on) return;
      if (e.key === 'Escape') { e.preventDefault(); Host.pc('room/panel', { focus: 1 }).catch(() => null); return; }
      if (this.tab === 'games') Games.key(e);
    }, true);
    this.drawLog();
    return this.el;
  },

  /** Quiet mode (the host's, see Room.setQuiet): reactions and the soundboard go, here and in the player. */
  setQuiet(on) {
    if (this.quiet === !!on) return;
    this.quiet = !!on;
    if (Host.kind !== 'web' && Host.kind !== 'panel') Host.pc('room/social', { kind: 'quiet', on: this.quiet ? 1 : 0 }).catch(() => null);
    if (this.quiet && typeof Sfx !== 'undefined' && Sfx.hush) Sfx.hush();
    Mirror.send('quiet', this.quiet);
    this.drawQuiet();
  },
  /** The voice list over the video, on or off (Voice.setHud keeps it). */
  askHud(on) { if (Host.kind === 'panel') toMain({ fn: 'hud', on: !!on }); else if (typeof Voice !== 'undefined') Voice.setHud(on); },
  setHud(on) {
    this.hud = !!on;
    if (this.hudBox) this.hudBox.checked = this.hud;
    Mirror.send('hud', this.hud);
  },
  drawQuiet() {
    if (!this.el) return;
    this.chatEl.classList.toggle('quiet', this.quiet);
    this.quietBox.checked = this.quiet;
    this.quietOpt.hidden = !(Room.s && Room.s.host);   // the host's to turn on and off
  },

  /** The app opened or closed the panel beside the player. */
  show(m) {
    this.build();
    this.drawQuiet();
    this.on = !!m.on;
    this.wide = !!m.wide;
    document.body.classList.toggle('side', this.on);
    this.wideBtn.classList.toggle('on', this.wide);
    if (m.tab) this.setTab(m.tab, true);
    if (this.on && this.tab === 'chat' && m.focus) setTimeout(() => this.input.focus(), 60);
    if (!this.on) Games.paused();
    else Games.draw();
    Games.here();
  },

  setTab(t, quiet) {
    this.tab = t === 'games' ? 'games' : 'chat';
    this.el.querySelectorAll('.side-tab').forEach(b => b.classList.toggle('on', b.dataset.tab === this.tab));
    this.chatEl.hidden = this.tab !== 'chat';
    this.gamesEl.hidden = this.tab !== 'games';
    if (this.tab === 'games') Games.draw();
    else { this.logEl.scrollTop = this.logEl.scrollHeight; if (!quiet) this.input.focus(); }
    if (!quiet) Sound.play('cursor', 0.7);
    Games.here();
  },

  /** Little dots on each tab for the people on it (the host keeps everyone's whereabouts). */
  who() {
    if (!this.el) return;
    this.el.querySelectorAll('.side-tab').forEach(b => {
      const box = b.querySelector('.side-who');
      if (!box) return;
      const ids = Object.keys(Games.where).filter(id => Games.where[id].tab === b.dataset.tab);
      box.innerHTML = '';
      for (const id of ids.slice(0, 6)) box.append(h('span.g-dot', { style: { background: personColor(id) } }));
      if (ids.length > 6) box.append(h('span.side-more', null, '+' + (ids.length - 6)));
      const games = b.dataset.tab === 'games' ? ids.map(id => Games.nameOf(id) + (Games.where[id].game ? ' (' + GAME_KINDS[Games.where[id].game].name + ')' : '')) : ids.map(id => Games.nameOf(id));
      b.title = ids.length ? (b.dataset.tab === 'games' ? 'In Games: ' : 'In Chat: ') + games.join(', ') : '';
    });
  },

  say() {
    const t = this.input.value.trim();
    if (!t || !Room.s) return;
    this.input.value = '';
    Room.social({ k: 'chat', text: t.slice(0, 120) });
  },

  react(what) {
    if (!Room.s || !REACT_GLYPH[what]) return;
    if (Date.now() - this.lastReact < 350) return;   // one at a time, so a held button can't flood everyone
    this.lastReact = Date.now();
    Room.social({ k: 'react', what });
  },

  sfx(key) {
    if (!Room.s || !SFX_BY[key]) return;
    if (Date.now() - this.lastSfx < 1200) return;   // one sound at a time from each person
    this.lastSfx = Date.now();
    Room.social({ k: 'sfx', what: key });
  },
  /** Someone played a sound: its button lights up in their colour. */
  sfxLit(key, color) {
    const b = this.sfxBtns && this.sfxBtns[key];
    if (!b) return;
    b.style.setProperty('--who', color || 'rgb(var(--glow))');
    b.classList.remove('lit'); void b.offsetWidth; b.classList.add('lit');
  },

  /** A piece of a line drawn over the video ("id|part|end|x,y,…|colour, erase or clear", 0-1000 across the picture): everyone sees it. */
  draw(d) {
    if (!Room.s || typeof d !== 'string' || !/^[a-z0-9]{1,12}|d{1,4}|[01]|[d,]*|(#[0-9a-f]{6}|erase|clear)$/i.test(d)) return;
    Room.social({ k: 'draw', d: d.slice(0, 4000) });
  },
  /** The player draws your lines in your colour. */
  meColor() { if (Room.s && Host.kind !== 'web') Host.pc('room/social', { kind: 'me', color: personColor(Room.s.id), on: Room.s.host ? 1 : 0 }).catch(() => null); },

  /** A line for the chat: a message, a reaction, or a note from the room. */
  add(entry) {
    this.log.push(entry);
    Mirror.send('add', entry);
    if (this.log.length > 200) this.log.shift();
    if (this.el) this.drawLog();
  },

  drawLog() {
    const L = this.logEl;
    const atEnd = L.scrollTop + L.clientHeight > L.scrollHeight - 30;
    L.innerHTML = '';
    if (!this.log.length) L.append(h('div.side-empty', null, Room.s ? 'Say hi. What you write here also flies across everyone’s video.' : 'You’re not in a room.'));
    for (const e of this.log) {
      if (e.note) { L.append(h('div.side-note', null, e.note)); continue; }
      L.append(h('div.side-line' + (e.mine ? '.mine' : ''), null,
        h('b', { style: { color: e.color } }, e.who), ' ', e.react ? h('span.side-big.rg.r-' + e.react, null, REACT_GLYPH[e.react])
          : e.sfx ? h('span.side-sfx', null, '\u266A ' + (SFX_BY[e.sfx] ? SFX_BY[e.sfx][1] : e.sfx)) : e.text));
    }
    if (atEnd || this.log.length && this.log[this.log.length - 1].mine) L.scrollTop = L.scrollHeight;
  },

  clear() { this.log = []; if (this.el) this.drawLog(); Games.reset(); }
};

Host.on('panel', m => Side.show(m));
Host.on('social-send', m => { if (m.kind === 'react') Side.react(m.what); else if (m.kind === 'draw') Side.draw(m.what); });

// The phone's player shows the panel in a page of its own (panel.html); this page, which is in the room,
// keeps it up to date and takes what you do there.
const Mirror = {
  on() { return Host.kind === 'android' && Host.android && Host.android.toPanel; },
  send(fn, arg) { if (this.on()) { try { Host.android.toPanel(JSON.stringify({ fn, arg: arg === undefined ? null : arg })); } catch (e) { /* the player closed */ } } },
  snapshot() {
    const s = Room.s;
    return { quiet: Side.quiet, hud: Side.hud, me: s ? { id: s.id, name: s.name, host: !!s.host, quizWhy: typeof QuizNotes !== 'undefined' ? QuizNotes.why() : '' } : null, log: Side.log, games: Games.games, at: Games.at, where: Games.where, hand: Games.hand, drawn: Games.drawn, hands: Games.hands || {} };
  }
};
if (Host.kind !== 'panel') {
  window.Panel = {
    fromPanel(j) {
      const o = JSON.parse(j);
      if (o.fn === 'social') Room.social(o.m);
      else if (o.fn === 'quiet') Room.setQuiet(!!o.on);
      else if (o.fn === 'hud') Voice.setHud(!!o.on);
      else if (o.fn === 'tell') Games.tell(o.op, o.d);
      else if (o.fn === 'hello') Mirror.send('sync', Mirror.snapshot());
    }
  };
}

// ================================================================== line icons (the games don't use emoji)

const ICONS = {
 "reel": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><circle cx=\"12\" cy=\"12\" r=\"1.6\"/><circle cx=\"12\" cy=\"6.6\" r=\"1.9\"/><circle cx=\"17.1\" cy=\"10.3\" r=\"1.9\"/><circle cx=\"15.2\" cy=\"16.4\" r=\"1.9\"/><circle cx=\"8.8\" cy=\"16.4\" r=\"1.9\"/><circle cx=\"6.9\" cy=\"10.3\" r=\"1.9\"/>",
 "cap": "<path d=\"M2 9l10-5 10 5-10 5z\"/><path d=\"M6 11v5c0 1.5 3 3 6 3s6-1.5 6-3v-5\"/><path d=\"M22 9v6\"/>",
 "briefcase": "<rect x=\"3\" y=\"7\" width=\"18\" height=\"13\" rx=\"2\"/><path d=\"M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2\"/><path d=\"M3 13h18\"/><path d=\"M11 13v2h2v-2\"/>",
 "cinema": "<path d=\"M3 21V9l9-5 9 5v12z\"/><path d=\"M3 21h18\"/><path d=\"M8 21v-6h8v6\"/><path d=\"M7 10.5h10\"/><circle cx=\"8\" cy=\"8\" r=\".5\"/><circle cx=\"12\" cy=\"6.5\" r=\".5\"/><circle cx=\"16\" cy=\"8\" r=\".5\"/>",
 "mic": "<rect x=\"9\" y=\"3\" width=\"6\" height=\"11\" rx=\"3\"/><path d=\"M5.5 11a6.5 6.5 0 0 0 13 0\"/><path d=\"M12 17.5V21\"/><path d=\"M8.5 21h7\"/>",
 "sofa": "<path d=\"M5 11V8a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v3\"/><path d=\"M3 12a2 2 0 0 1 4 0v2h10v-2a2 2 0 0 1 4 0v5H3z\"/><path d=\"M5 17v2\"/><path d=\"M19 17v2\"/>",
 "mask": "<path d=\"M4 5c5 2 11 2 16 0v6a8 8 0 0 1-16 0z\"/><path d=\"M8 10.2l2.5-.4\"/><path d=\"M16 10.2l-2.5-.4\"/><path d=\"M9 14.5c1.8 1.4 4.2 1.4 6 0\"/>",
 "moon": "<path d=\"M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z\"/><path d=\"M17 3v3\"/><path d=\"M15.5 4.5h3\"/>",
 "bolt": "<path d=\"M13 2L4 14h7l-1 8 9-12h-7z\"/>",
 "cup": "<path d=\"M4 8h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z\"/><path d=\"M17 10h1.5a2 2 0 0 1 0 4H17\"/><path d=\"M8 2.5c-.8 1 .8 1.5 0 3\"/><path d=\"M12 2.5c-.8 1 .8 1.5 0 3\"/><path d=\"M3 22h15\"/>",
 "heart": "<path d=\"M12 20s-8-4.6-8-10.2A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 8 2.8C20 15.4 12 20 12 20z\"/>",
 "house": "<path d=\"M3 11l9-7 9 7\"/><path d=\"M5 9.5V20h14V9.5\"/><path d=\"M10 20v-5h4v5\"/><path d=\"M16 5.5V3h2v4\"/><path d=\"M7.5 12.5h2\"/>",
 "cloud": "<path d=\"M7 16h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 7.5 4.3 4.3 0 0 0 7 16z\"/><path d=\"M4 19.5h9\"/><path d=\"M15 19.5h5\"/><path d=\"M7 22h11\"/>",
 "ghost": "<path d=\"M6 20V10a6 6 0 0 1 12 0v10l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5z\"/><circle cx=\"10\" cy=\"10.5\" r=\".9\"/><circle cx=\"14\" cy=\"10.5\" r=\".9\"/><path d=\"M10.5 14h3\"/>",
 "flame": "<path d=\"M12 3c1 4 6 6 6 11a6 6 0 0 1-12 0c0-3 2-4 2-7 2 1 3 3 3 5 1-2 1-6 1-9z\"/><path d=\"M12 20a2.5 2.5 0 0 1-2.5-2.5c0-1.5 1.5-2.5 2.5-4 1 1.5 2.5 2.5 2.5 4A2.5 2.5 0 0 1 12 20z\"/>",
 "car": "<path d=\"M3 16v-3l2.5-5h13l2.5 5v3z\"/><path d=\"M6.5 12.5h11\"/><circle cx=\"7\" cy=\"17\" r=\"2\"/><circle cx=\"17\" cy=\"17\" r=\"2\"/><path d=\"M1 9h3\"/><path d=\"M0 12h2\"/>",
 "burst": "<path d=\"M12 2l1.8 5.2L19 5l-2.2 5.2L22 12l-5.2 1.8L19 19l-5.2-2.2L12 22l-1.8-5.2L5 19l2.2-5.2L2 12l5.2-1.8L5 5l5.2 2.2z\"/><circle cx=\"12\" cy=\"12\" r=\"2.5\"/>",
 "rocket": "<path d=\"M12 2c3 2 5 6 4 12H8C7 8 9 4 12 2z\"/><path d=\"M8 14l-3 4h4\"/><path d=\"M16 14l3 4h-4\"/><path d=\"M10.5 18l1.5 3 1.5-3\"/><circle cx=\"12\" cy=\"9\" r=\"1.6\"/>",
 "screen": "<rect x=\"3\" y=\"4\" width=\"18\" height=\"13\" rx=\"1.5\"/><path d=\"M8 21h8\"/><path d=\"M12 17v4\"/><path d=\"M7 8l3 3\"/><path d=\"M7 12l1 1\"/><path d=\"M14 13l3-3\"/>",
 "signal": "<path d=\"M12 21v-9\"/><circle cx=\"12\" cy=\"10\" r=\"1.6\"/><path d=\"M8.5 13.5a5 5 0 0 1 0-7\"/><path d=\"M15.5 6.5a5 5 0 0 1 0 7\"/><path d=\"M5.5 16.5a9 9 0 0 1 0-13\"/><path d=\"M18.5 3.5a9 9 0 0 1 0 13\"/>",
 "planet": "<circle cx=\"12\" cy=\"12\" r=\"6\"/><path d=\"M5 15.5c-2.5 2.3-.8 3.5 3.5 2.2 2.6-.8 5.6-2.3 8.2-4.3 3.8-3 4.6-5.6 1.5-5.2\"/>",
 "sword": "<path d=\"M20 4L9.5 14.5\"/><path d=\"M20 4h-4.5\"/><path d=\"M20 4v4.5\"/><path d=\"M7 12l5 5\"/><path d=\"M8.5 15.5L4 20\"/><circle cx=\"3.6\" cy=\"20.4\" r=\"1\"/>",
 "castle": "<path d=\"M4 21V8h3v2h2V8h2v2h2V8h2v2h2V8h3v13z\"/><path d=\"M10 21v-4a2 2 0 0 1 4 0v4\"/><path d=\"M12 8V3l3 1.2-3 1.3\"/>",
 "tree": "<path d=\"M12 3l6 8h-3l4 6H5l4-6H6z\"/><path d=\"M12 17v4\"/><path d=\"M9 21h6\"/>",
 "rope": "<path d=\"M5 20V9.5\"/><path d=\"M19 20V9.5\"/><circle cx=\"5\" cy=\"7.5\" r=\"2\"/><circle cx=\"19\" cy=\"7.5\" r=\"2\"/><path d=\"M5 10.5c4 5 10 5 14 0\"/><path d=\"M3 21h4\"/><path d=\"M17 21h4\"/>",
 "shield": "<path d=\"M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z\"/><path d=\"M8.8 12l2.2 2.2 4.2-4.4\"/>",
 "crown": "<path d=\"M3 8l4.5 4L12 5l4.5 7L21 8l-2 10H5z\"/><path d=\"M5 21h14\"/><circle cx=\"12\" cy=\"13.5\" r=\"1\"/>",
 "star": "<path d=\"M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z\"/>",
 "paper": "<path d=\"M17 8h3v10a2 2 0 0 1-4 0V4H4v14a2 2 0 0 0 2 2h12\"/><path d=\"M7 8h6\"/><path d=\"M7 11.5h6\"/><path d=\"M7 15h4\"/>",
 "clapper": "<path d=\"M3 10h18v10H3z\"/><path d=\"M3 10l1.5-5.5 16 3.5-.8 2\"/><path d=\"M8.5 5.7L10 10\"/><path d=\"M14 6.9l1.5 3.1\"/><path d=\"M3 14h18\"/>",
 "scissors": "<circle cx=\"6\" cy=\"6\" r=\"3\"/><circle cx=\"6\" cy=\"18\" r=\"3\"/><path d=\"M8.6 7.6L20 18\"/><path d=\"M8.6 16.4L20 6\"/>",
 "pause": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M10 8.5v7\"/><path d=\"M14 8.5v7\"/>",
 "loop": "<path d=\"M4 12a8 8 0 0 1 14-5.3\"/><path d=\"M19 3v4h-4\"/><path d=\"M20 12a8 8 0 0 1-14 5.3\"/><path d=\"M5 21v-4h4\"/>",
 "ticket": "<path d=\"M3 7h18v3a2 2 0 0 0 0 4v3H3v-3a2 2 0 0 0 0-4z\"/><path d=\"M14.5 7v10\" stroke-dasharray=\"1.6 1.8\"/>",
 "dice": "<rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"4\"/><circle cx=\"8\" cy=\"8\" r=\"1.2\"/><circle cx=\"16\" cy=\"8\" r=\"1.2\"/><circle cx=\"12\" cy=\"12\" r=\"1.2\"/><circle cx=\"8\" cy=\"16\" r=\"1.2\"/><circle cx=\"16\" cy=\"16\" r=\"1.2\"/>",
 "four": "<rect x=\"2.5\" y=\"4\" width=\"19\" height=\"15\" rx=\"2\"/><circle cx=\"7\" cy=\"9\" r=\"1.8\"/><circle cx=\"12\" cy=\"9\" r=\"1.8\"/><circle cx=\"17\" cy=\"9\" r=\"1.8\"/><circle cx=\"7\" cy=\"14\" r=\"1.8\"/><circle cx=\"12\" cy=\"14\" r=\"1.8\"/><circle cx=\"17\" cy=\"14\" r=\"1.8\"/><path d=\"M5 19v2\"/><path d=\"M19 19v2\"/>",
 "cards": "<rect x=\"3\" y=\"5\" width=\"11\" height=\"15\" rx=\"2\" transform=\"rotate(-10 8.5 12.5)\"/><rect x=\"10\" y=\"4\" width=\"11\" height=\"15\" rx=\"2\" transform=\"rotate(8 15.5 11.5)\"/><path d=\"M15.5 9.5v4\"/><path d=\"M13.5 11.5h4\"/>",
 "chess": "<path d=\"M9 4h6v3l-1.5 2v5l2.5 3H8l2.5-3V9L9 7z\"/><path d=\"M6 20h12\"/><path d=\"M7 17h10v3H7z\"/><path d=\"M10 4V2.5h4V4\"/>",
 "trade": "<path d=\"M4 8h14l-3-3\"/><path d=\"M20 16H6l3 3\"/>"
};
function gIcon(name, cls) {
  const s = h('span.ic' + (cls || ''));
  s.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' + (ICONS[name] || '') + '</svg>';
  return s;
}

// ================================================================== games: shared plumbing
// Several games can run at once. Each person opens the one they want (or none); leaving takes only you out,
// and a game ends when nobody is left in it. The host keeps who is where and tells everyone.

const Games = {
  sims: {},         // host: the games it runs, by kind
  games: {},        // every device: each running game's latest state, by kind
  at: null,         // the game this person has open (null: the list of games)
  where: {},        // who is where: id -> { tab: 'chat' | 'games' | 'video', game, n: name }
  hand: null,       // cards: this device's own hand
  hands: {},        // every game's private part for this device (Duo's hand, Mahjong's tiles), by kind
  drawn: null,
  pubTimer: 0,

  get cur() { return this.at && this.games[this.at] ? { game: this.at, st: this.games[this.at] } : null; },
  /** The room's connections favour a game that ticks. */
  get sim() { const L = Object.values(this.sims); return L.find(g => g.ticks) || L[0] || null; },

  meId() { return Room.s ? Room.s.id : ''; },
  people() {
    const s = Room.s;
    if (!s || !s.host) return [];
    return [{ id: s.id, name: s.name }].concat([...s.members.values()].map(m => ({ id: m.id, name: m.name })));
  },
  nameOf(id) {
    const s = Room.s;
    if (!s) return '?';
    if (id === s.id) return s.name;
    const m = s.members && s.members.get(id);
    if (m) return m.name;
    return this.where[id] && this.where[id].n || 'Someone';
  },
  /** Who has game id open, as names. */
  inGame(id) { return Object.keys(this.where).filter(p => this.where[p].game === id); },

  /** A move or a request from this device: the host handles its own, a guest sends it to the host. */
  tell(op, d) {
    d = Object.assign({}, d || {});
    if (op === 'start') this.open(d.game);
    else if (op === 'leave') { d.game = d.game || this.at; this.open(null); return; }   // open(null) tells the room
    else if (op === 'where') { this.lastTab = d.tab; d = { tab: d.tab, game: this.at || '' }; const k = d.tab + '|' + d.game; if (k === this.hereKey) return; this.hereKey = k; }
    else if (op === 'in' && !d.game) d.game = this.at;
    const s = Room.s;
    if (!s) return;
    if (s.host) this.hostOp(s.id, { op, d });
    else Room.sendHost({ type: 'soc', k: 'game', op, d });
  },
  /** Opens a game on this device (or goes back to the list), and tells the room. */
  open(g) {
    if (g && !GAME_KINDS[g]) g = null;
    if (this.at === g) return;
    const was = this.at;
    this.at = g;
    Mirror.send('client', { op: 'at', game: g });
    // no answer from the host (a game you can't start, a lost message): back to the list
    clearTimeout(this.openTimer);
    if (g && !this.games[g]) this.openTimer = setTimeout(() => { if (this.at === g && !this.games[g]) this.open(null); }, 6000);
    this.draw();
    this.here();
    if (was && !g && Room.s) {   // left: out of your seat (the game goes on for everyone else)
      if (Room.s.host) this.hostOp(Room.s.id, { op: 'leave', d: { game: was } });
      else Room.sendHost({ type: 'soc', k: 'game', op: 'leave', d: { game: was } });
    }
  },
  /** Where you are: the panel's tab (or the film) and the game you have open. */
  here() {
    if (!Room.s) return;
    if (Host.kind === 'panel') { Games.tell('where', { tab: Side.on ? Side.tab : 'video' }); return; }
    const tab = Host.kind === 'android' ? (this.lastTab || 'video') : (Side.on ? Side.tab : 'video');
    this.tell('where', { tab });
  },

  // ---------------- host side
  hostOp(by, m) {
    const s = Room.s;
    if (!s || !s.host) return;
    const d = m.d || {};
    if (m.op === 'where') {
      const was = this.where[by] || {};
      const w = { tab: /^(chat|games|video)$/.test(d.tab) ? d.tab : 'video', game: GAME_KINDS[d.game] && this.sims[d.game] ? d.game : '', n: this.nameOf(by) };
      this.where[by] = w;
      if (was.game && was.game !== w.game) this.quit(was.game, by);
      this.pubWhere();
      this.timer();
      return;
    }
    if (m.op === 'start') {
      const id = d.game, G = GAME_KINDS[id];
      if (!G) return;
      if (!this.sims[id]) {
        if (G.hostOnly && by !== s.id) return;   // a pop quiz is the host's to start
        this.sims[id] = new G.Sim(this.people(), by);
        Room.note(this.nameOf(by) + ' started ' + G.name + '.');
      }
      this.where[by] = { tab: (this.where[by] || {}).tab || 'games', game: id, n: this.nameOf(by) };
      this.publish(id);
      this.pubWhere();
      this.timer();
      return;
    }
    if (m.op === 'leave' || m.op === 'stop') {   // 'stop': "Close game" in an older RD Wave
      const id = d.game || (this.where[by] || {}).game || '';
      if (!this.sims[id]) return;
      if (this.where[by] && this.where[by].game === id) this.where[by].game = '';
      this.quit(id, by);
      this.pubWhere();
      return;
    }
    if (m.op === 'in') {
      const ids = Object.keys(this.sims);
      const id = this.sims[d.game] ? d.game : (this.where[by] || {}).game || (ids.length === 1 ? ids[0] : '');
      const g = this.sims[id];
      if (g && g.input(by, d.op, d)) this.publish(id);
    }
  },
  /** by left game id: out of their seat. The game goes on, and ends only when nobody has it open any more. */
  quit(id, by) {
    const g = this.sims[id];
    if (!g) return;
    if (id !== 'quiz' && g.leave(by)) this.publish(id);   // a pop quiz is everyone's: leaving it just closes it for you
    if (!this.inGame(id).length) this.end(id);
  },
  end(id) {
    const g = this.sims[id];
    if (!g) return;
    g.stop();
    delete this.sims[id];
    this.verN = Math.max((this.verN || 0) + 1, Date.now());
    Room.socAll({ k: 'game', op: 'end', game: id, ver: this.verN });
    this.client({ op: 'end', game: id, ver: this.verN });
  },
  /** again: the regular repeat (nothing new). */
  publish(id, again) {
    if (id === undefined) { for (const k of Object.keys(this.sims)) if (!this.sims[k].ticks) this.publish(k, again); return; }
    const g = this.sims[id];
    if (!g || !Room.s) return;
    // numbered: the same update comes both ways (direct and the relay), so an older one arriving late is ignored
    this.verN = Math.max((this.verN || 0) + 1, Date.now());
    const msg = { k: 'game', op: 'state', game: id, st: g.pub(), ver: this.verN };
    if (again) msg.relay = (this.againN = (this.againN || 0) + 1) % 4 === 0;   // the every-few-seconds repeat: through the relay now and then
    Room.socAll(msg, !!g.ticks);
    this.client({ op: 'state', game: id, st: msg.st });
    if (g.hands) {
      for (const p of Object.keys(g.hands)) {
        const hm = { k: 'game', op: 'hand', game: id, hand: g.hands[p], drawn: g.drawnFor(p), ver: this.verN };
        if (p === Room.s.id) this.client(hm);
        else Room.socTo(p, hm);
      }
    }
  },
  pubWhere() {
    for (const id of Object.keys(this.where)) this.where[id].n = this.nameOf(id);
    const msg = { k: 'game', op: 'where', w: this.where };
    Room.socAll(msg);
    this.client({ op: 'where', w: this.where });
  },
  /** Every few seconds: the games again (late joiners, lost messages) and who is where. */
  timer() {
    if (this.pubTimer) return;
    this.pubTimer = setInterval(() => { if (!Room.s || !Room.s.host) return; this.publish(undefined, true); this.pubWhere(); }, 2500);
  },
  left(id) {
    delete this.where[id];
    for (const k of Object.keys(this.sims)) {
      if (this.sims[k].leave(id)) this.publish(k);
      if (this.sims[k] && !this.inGame(k).length) this.end(k);
    }
    this.pubWhere();
  },
  reset() {
    Mirror.send('reset');
    for (const k of Object.keys(this.sims)) this.sims[k].stop();
    this.sims = {}; this.games = {}; this.at = null; this.where = {}; this.whereJ = ''; this.hereKey = ''; this.vers = {}; this.hands = {};
    this.hand = null; this.drawn = null;
    clearInterval(this.pubTimer); this.pubTimer = 0;
    if (Side.el) { this.draw(); Side.who(); }
  },

  // ---------------- every device: what to show
  client(m) {
    Mirror.send('client', m);
    if (m.op === 'at') { if (Host.kind === 'panel') { this.at = m.game || null; this.draw(); } return; }
    if (m.op === 'where') {
      const j = JSON.stringify(m.w || {});
      if (j === this.whereJ) return;
      this.whereJ = j;
      this.where = m.w || {};
      Side.who();
      if (!this.at) this.draw(); else this.drawHere();
      return;
    }
    if (m.ver && (m.op === 'state' || m.op === 'hand' || m.op === 'end')) {
      const key = m.op === 'hand' ? 'hand:' + (m.game || 'cards') : m.game || '';
      this.vers = this.vers || {};
      if (this.vers[key] && m.ver < this.vers[key]) return;   // an older copy that came the slow way
      this.vers[key] = m.ver;
    }
    if (m.op === 'end') {
      if (m.game) delete this.games[m.game]; else this.games = {};
      if (m.game === 'cards' || !m.game) { this.hand = null; this.drawn = null; }
      if (this.hands) { if (m.game) delete this.hands[m.game]; else this.hands = {}; }
      if (!m.game || this.at === m.game) { this.at = null; this.draw(); this.here(); }
      else if (!this.at) this.draw();
      return;
    }
    if (m.op === 'hand') {   // each game its own (someone can sit at Duo and at Mahjong)
      const g = m.game || 'cards';
      this.hands = this.hands || {};
      this.hands[g] = m.hand;
      if (g === 'cards') { this.hand = m.hand || []; this.drawn = m.drawn || null; }
      if (this.view && this.view.hand && this.at === g) this.view.hand();
      return;
    }
    if (m.op === 'state') {
      const fresh = !this.games[m.game];
      this.games[m.game] = m.st;
      // a pop quiz opens on everyone's screen, beside the film
      if (m.game === 'quiz' && fresh && Host.kind !== 'panel' && Room.s) {
        Host.pc('room/panel', { on: 1, tab: 'games' }).catch(() => null);
        this.open('quiz');
        return;
      }
      if (this.at === m.game) { if (!this.view || this.viewKind !== m.game) this.draw(); else this.view.update(m.st); }
      else if (fresh && !this.at) this.draw();
    }
  },

  names(ids) {
    const me = this.meId();
    return ids.map(id => id === me ? 'you' : this.nameOf(id)).join(', ');
  },
  draw() {
    const box = Side.gamesEl;
    if (!box) return;
    if (this.view && this.view.stop) this.view.stop();
    this.view = null; this.viewKind = null; this.hereEl = null;
    box.innerHTML = '';
    if (!Room.s) { box.append(h('div.side-empty', null, 'Games are for rooms: join or start one first.')); return; }
    const st = this.cur && this.cur.st;
    if (this.at && !st) { box.append(h('div.side-empty', null, 'Starting ' + GAME_KINDS[this.at].name + '…')); return; }   // the host's answer is on its way
    if (!st) {
      box.append(h('div.g-intro', null, 'Play with the room while the film plays. Nobody has to join; leave whenever you like.'));
      for (const id of Object.keys(GAME_KINDS)) {
        const G = GAME_KINDS[id], running = !!this.games[id], who = this.inGame(id);
        let why = '';
        if (G.hostOnly && !running) why = Host.kind === 'panel' ? (Room.s.host ? Room.s.quizWhy || '' : 'The host starts pop quizzes.') : QuizNotes.why();
        const start = why
          ? (/Gemini key/.test(why) && typeof App !== 'undefined'
            ? h('button.btn.g-start', { type: 'button', onclick: () => { Host.pc('room/panel', { on: 0 }).catch(() => null); App.setCat('settings', { tab: 'accounts' }); } }, 'Settings')
            : h('button.btn.g-start', { type: 'button', disabled: true }, 'Start'))
          : h('button.btn.primary.g-start', { type: 'button', onclick: () => { this.tell('start', { game: id }); Sound.play('confirm'); } }, running ? 'Join' : 'Start');
        box.append(h('div.g-card' + (why ? '.g-off' : '') + (running ? '.g-live' : ''), null,
          h('div.g-icon', null, gIcon(G.icon)),
          h('div.g-text', null, h('b', null, G.name),
            running ? h('span.g-who', null, who.length ? 'Playing now: ' + this.names(who) : 'Running') : null,
            h('span', null, why || G.blurb)),
          start));
      }
      return;
    }
    const G = GAME_KINDS[this.at];
    const area = h('div.g-area');
    this.hereEl = h('span.g-here');
    box.append(h('div.g-bar', null, h('b.g-name', null, gIcon(G.icon, '.g-bico'), G.name), this.hereEl, h('div.grow'),
      h('button.btn.g-stop', { type: 'button', title: 'Back to the games. It goes on for everyone else.', onclick: () => this.tell('leave') }, 'Leave')), area);
    this.drawHere();
    this.view = new G.View(area);
    this.viewKind = this.at;
    this.view.update(st);
    if (this.view.hand) this.view.hand();
  },
  /** The people in the game you have open, beside its name. */
  drawHere() {
    if (!this.hereEl || !this.at) return;
    const ids = this.inGame(this.at);
    this.hereEl.innerHTML = '';
    for (const id of ids) this.hereEl.append(h('span.g-dot', { title: this.nameOf(id), style: { background: personColor(id) } }));
    this.hereEl.title = ids.length ? 'Here: ' + this.names(ids) : '';
  },
  paused() { /* the panel closed: views keep their state */ },
  key(e) { if (this.view && this.view.key && !(e.target && /^(INPUT|TEXTAREA)$/.test(e.target.tagName))) this.view.key(e); }
};

// ================================================================== shared effects

/** Confetti over an element for a moment (a win), then gone. */
function burst(over, colors, opts) {
  if (!over || !over.isConnected) return;
  const cv = h('canvas.g-burst');
  over.append(cv);
  const r = over.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  const w = r.width, hh = r.height;
  cv.width = Math.round(w * dpr); cv.height = Math.round(hh * dpr);
  const x = cv.getContext('2d');
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  const bits = [];
  const n = (opts && opts.n) || 110;
  for (let i = 0; i < n; i++) {
    const side = i % 2, th = (side ? -1 : 1) * (0.15 + Math.random() * .55) - Math.PI / 2, sp = 380 + Math.random() * 420;
    bits.push({ x: side ? w + 4 : -4, y: hh * .72, vx: Math.cos(th) * sp * (side ? -1 : 1) * (side ? -1 : 1), vy: Math.sin(th) * sp,
      r: Math.random() * 6, vr: (Math.random() - .5) * 14, c: colors[i % colors.length], s: 4 + Math.random() * 4, ph: Math.random() * 6, life: 2.2 + Math.random() * 1.2 });
  }
  for (const b of bits) if (b.x > w) b.vx = -Math.abs(b.vx); else b.vx = Math.abs(b.vx);
  let last = performance.now(), age = 0;
  const frame = now => {
    const dt = Math.min(.05, (now - last) / 1000);
    last = now; age += dt;
    x.clearRect(0, 0, w, hh);
    let any = false;
    for (const b of bits) {
      if (age > b.life) continue;
      any = true;
      b.vy += 900 * dt; b.vx *= Math.pow(.4, dt); b.vy = Math.min(b.vy, 140 + 30 * Math.sin(b.ph));
      b.x += (b.vx + Math.sin(age * 6 + b.ph) * 30) * dt; b.y += b.vy * dt; b.r += b.vr * dt;
      x.save();
      x.globalAlpha = Math.min(1, (b.life - age) / .5);
      x.translate(b.x, b.y); x.rotate(b.r); x.scale(1, Math.cos(age * 8 + b.ph));
      x.fillStyle = b.c;
      x.fillRect(-b.s / 2, -b.s * .35, b.s, b.s * .7);
      x.restore();
    }
    if (any && cv.isConnected) requestAnimationFrame(frame); else cv.remove();
  };
  requestAnimationFrame(frame);
}

/** A big line of text that pops in over a game for a moment ("Ana wins!"). */
function banner(over, text, color) {
  if (!over || !over.isConnected) return;
  const b = h('div.g-banner', { style: { '--c': color || '#fff' } }, text);
  over.append(b);
  setTimeout(() => b.classList.add('out'), 2600);
  setTimeout(() => b.remove(), 3200);
}

function shade(hex, k) {   // lighter (k > 0) or darker (k < 0)
  const n = parseInt(hex.slice(1), 16);
  const f = c => Math.max(0, Math.min(255, Math.round(k > 0 ? c + (255 - c) * k : c * (1 + k))));
  return 'rgb(' + f(n >> 16) + ',' + f((n >> 8) & 255) + ',' + f(n & 255) + ')';
}

function roundRect(x, a, b, w, hh, r) {
  r = Math.min(r, w / 2, hh / 2);
  x.beginPath();
  x.moveTo(a + r, b);
  x.arcTo(a + w, b, a + w, b + hh, r);
  x.arcTo(a + w, b + hh, a, b + hh, r);
  x.arcTo(a, b + hh, a, b, r);
  x.arcTo(a, b, a + w, b, r);
  x.closePath();
}

// ================================================================== Four in a Row: two players, everyone watches

const FOUR_COLORS = ['#ff7a6b', '#5fe0c1'], FOUR_NAMES = ['Coral', 'Mint'];

class FourSim {
  constructor(people, by) {
    this.id = 'four';
    this.seats = [by, null];
    this.wins = [0, 0];
    this.first = 0;
    this.round = 0;
    this.reset();
  }
  reset() { this.board = new Array(42).fill(0); this.turn = this.first; this.win = null; this.last = -1; this.draw = false; this.round++; }
  stop() {}
  input(by, op, d) {
    if (op === 'sit') {
      const i = d.seat === 1 ? 1 : 0;
      if (this.seats[i] || this.seats.includes(by)) return false;
      this.seats[i] = by;
      return true;
    }
    if (op === 'again') {
      if (!this.win && !this.draw) return false;
      this.first = 1 - this.first;
      this.reset();
      return true;
    }
    if (op !== 'drop' || this.win || this.draw) return false;
    const me = this.seats.indexOf(by);
    if (me !== this.turn || !this.seats[0] || !this.seats[1]) return false;
    const c = d.c | 0;
    if (c < 0 || c > 6) return false;
    let r = 5;
    while (r >= 0 && this.board[r * 7 + c]) r--;
    if (r < 0) return false;
    this.board[r * 7 + c] = me + 1;
    this.last = r * 7 + c;
    const line = this.line(r, c, me + 1);
    if (line) { this.win = { p: me, cells: line }; this.wins[me]++; }
    else if (this.board.every(v => v)) this.draw = true;
    else this.turn = 1 - this.turn;
    return true;
  }
  line(r, c, v) {
    for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
      const cells = [r * 7 + c];
      for (const s of [1, -1]) {
        let rr = r + dr * s, cc = c + dc * s;
        while (rr >= 0 && rr < 6 && cc >= 0 && cc < 7 && this.board[rr * 7 + cc] === v) { cells.push(rr * 7 + cc); rr += dr * s; cc += dc * s; }
      }
      if (cells.length >= 4) return cells.sort((a, b) => a - b);
    }
    return null;
  }
  leave(id) {
    const i = this.seats.indexOf(id);
    if (i < 0) return false;
    this.seats[i] = null;
    if (!this.win && !this.draw) this.reset();
    return true;
  }
  pub() {
    return { seats: this.seats.map(id => id ? { id, n: Games.nameOf(id) } : null), board: this.board.join(''), turn: this.turn, win: this.win, draw: this.draw, last: this.last, wins: this.wins, round: this.round };
  }
}

class FourView {
  constructor(area) {
    this.area = area;
    this.head = h('div.f-head');
    this.cv = h('canvas.g-canvas.f-board');
    this.status = h('div.f-status');
    this.again = h('button.btn.primary', { type: 'button', hidden: true, onclick: () => Games.tell('in', { op: 'again' }) }, 'Play again');
    this.stage = h('div.g-stage.f-stage', null, this.cv);
    area.append(this.head, this.stage, h('div.f-foot', null, this.status, this.again));
    this.hover = -1;
    this.hx = 3;            // where the disc you're holding is (eases after the pointer)
    this.drops = new Map(); // cell -> when it started falling
    this.leaving = null;    // the last board's discs falling out for a new round
    this.cv.addEventListener('pointermove', e => { this.hover = this.col(e); });
    this.cv.addEventListener('pointerleave', () => { this.hover = -1; });
    this.cv.addEventListener('click', e => { const c = this.col(e); if (c >= 0) this.drop(c); });
    this.alive = true;
    this.last = performance.now();
    const loop = () => { if (!this.alive) return; if (this.area.isConnected && Side.on) this.paint(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }
  stop() { this.alive = false; }
  drop(c) { Games.tell('in', { op: 'drop', c }); }
  key(e) {
    const n = parseInt(e.key, 10);
    if (n >= 1 && n <= 7) { e.preventDefault(); this.hover = n - 1; this.drop(n - 1); }
  }
  geo() {
    const w = this.cv.clientWidth, hh = this.cv.clientHeight;
    const cs = Math.min(w / 7.4, (hh - 8) / 7.1, 76);
    return { w, hh, cs, x0: (w - cs * 7) / 2, y0: Math.max(cs * 1.05, (hh - cs * 6) / 2 + cs * .45) };
  }
  col(e) {
    const r = this.cv.getBoundingClientRect(), g = this.geo();
    const c = Math.floor((e.clientX - r.left - g.x0) / g.cs);
    return c >= 0 && c < 7 ? c : -1;
  }
  update(st) {
    const old = this.st, now = performance.now();
    if (old && old.round !== st.round && /[12]/.test(old.board)) this.leaving = { board: old.board, at: now };
    if (old && old.round === st.round) for (let i = 0; i < 42; i++) if (old.board[i] === '0' && st.board[i] !== '0') this.drops.set(i, now);
    const fresh = old && !(old.win || old.draw) && old.round === st.round;
    this.st = st;
    const me = Games.meId();
    this.head.innerHTML = '';
    st.seats.forEach((p, i) => {
      const chip = h('div.f-seat' + (st.turn === i && !st.win && !st.draw && st.seats[0] && st.seats[1] ? '.turn' : '') + (st.win && st.win.p === i ? '.won' : ''), { style: { '--c': FOUR_COLORS[i] } },
        h('span.f-dot'), p ? h('b', null, p.n + (p.id === me ? ' (you)' : '')) : h('button.btn', { type: 'button', onclick: () => Games.tell('in', { op: 'sit', seat: i }) }, 'Play ' + FOUR_NAMES[i]),
        h('span.f-wins', { title: 'Wins' }, '★ ' + st.wins[i]));
      this.head.append(chip);
    });
    const mine = st.seats.findIndex(p => p && p.id === me);
    let s;
    if (!st.seats[0] || !st.seats[1]) s = 'Waiting for a second player…';
    else if (st.win) s = (mine === st.win.p ? 'You win!' : st.seats[st.win.p].n + ' wins!');
    else if (st.draw) s = 'A draw: the board is full.';
    else if (st.turn === mine) s = 'Your turn: click a column (or press 1–7).';
    else s = st.seats[st.turn].n + '’s turn' + (mine < 0 ? '' : '…');
    this.status.textContent = s;
    this.status.classList.toggle('mine', st.turn === mine && !st.win && !st.draw && !!st.seats[0] && !!st.seats[1]);
    this.again.hidden = !(st.win || st.draw) || mine < 0;
    // a win: confetti in the winner's colour, once the last disc has landed (no sound)
    if (fresh && st.win) {
      this.winAt = now + 420;
      setTimeout(() => { burst(this.stage, [FOUR_COLORS[st.win.p], shade(FOUR_COLORS[st.win.p], .5), '#ffffff', '#ffd166']); banner(this.stage, mine === st.win.p ? 'You win!' : st.seats[st.win.p].n + ' wins!', FOUR_COLORS[st.win.p]); }, 420);
    } else if (fresh && st.draw) setTimeout(() => banner(this.stage, 'A draw!', '#cfe0ff'), 420);
  }
  board(g) {
    const key = g.w + 'x' + g.hh + 'x' + g.cs;
    if (this.bk === key) return this.bc;
    const dpr = window.devicePixelRatio || 1, pad = 10;
    const c = document.createElement('canvas');
    c.width = Math.round((g.cs * 7 + pad * 2) * dpr); c.height = Math.round((g.cs * 6 + pad * 2 + 10) * dpr);
    const x = c.getContext('2d');
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = g.cs * 7 + pad * 2, H = g.cs * 6 + pad * 2;
    const grad = x.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, '#3550b0'); grad.addColorStop(.5, '#243c93'); grad.addColorStop(1, '#172a6e');
    x.fillStyle = grad;
    roundRect(x, 0, 0, W, H, 18); x.fill();
    // the holes
    x.globalCompositeOperation = 'destination-out';
    for (let r = 0; r < 6; r++) for (let cc = 0; cc < 7; cc++) { x.beginPath(); x.arc(pad + (cc + .5) * g.cs, pad + (r + .5) * g.cs, g.cs * .4, 0, 7); x.fill(); }
    x.globalCompositeOperation = 'source-over';
    // a lip round each hole, and a shine across the top
    for (let r = 0; r < 6; r++) for (let cc = 0; cc < 7; cc++) {
      const hx = pad + (cc + .5) * g.cs, hy = pad + (r + .5) * g.cs;
      const lip = x.createLinearGradient(hx, hy - g.cs * .45, hx, hy + g.cs * .45);
      lip.addColorStop(0, 'rgba(0,0,20,.55)'); lip.addColorStop(1, 'rgba(160,190,255,.35)');
      x.strokeStyle = lip; x.lineWidth = 2.5;
      x.beginPath(); x.arc(hx, hy, g.cs * .41, 0, 7); x.stroke();
    }
    const shine = x.createLinearGradient(0, 0, 0, H * .5);
    shine.addColorStop(0, 'rgba(255,255,255,.16)'); shine.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = shine;
    roundRect(x, 2, 2, W - 4, H * .5, 16); x.fill();
    x.strokeStyle = 'rgba(170,195,255,.45)'; x.lineWidth = 1.5;
    roundRect(x, .75, .75, W - 1.5, H - 1.5, 18); x.stroke();
    // feet
    x.fillStyle = '#132257';
    roundRect(x, 8, H - 4, 26, 14, 4); x.fill();
    roundRect(x, W - 34, H - 4, 26, 14, 4); x.fill();
    this.bk = key; this.bc = c; this.bpad = pad;
    return c;
  }
  disc(x, cx, cy, r, v, glow) {
    const c = FOUR_COLORS[v - 1];
    if (glow) { x.shadowColor = c; x.shadowBlur = glow; }
    const g = x.createRadialGradient(cx - r * .35, cy - r * .4, r * .1, cx, cy, r);
    g.addColorStop(0, shade(c, .55)); g.addColorStop(.55, c); g.addColorStop(1, shade(c, -.35));
    x.fillStyle = g;
    x.beginPath(); x.arc(cx, cy, r, 0, 7); x.fill();
    x.shadowBlur = 0;
    x.strokeStyle = 'rgba(255,255,255,.28)'; x.lineWidth = 2;
    x.beginPath(); x.arc(cx, cy, r * .66, 0, 7); x.stroke();
    x.strokeStyle = shade(c, -.3); x.lineWidth = 1.5;
    x.beginPath(); x.arc(cx, cy, r * .6, 0, 7); x.stroke();
  }
  paint() {
    const st = this.st;
    if (!st) return;
    const cv = this.cv, dpr = window.devicePixelRatio || 1, g = this.geo();
    if (!g.w || !g.hh) return;
    if (cv.width !== Math.round(g.w * dpr) || cv.height !== Math.round(g.hh * dpr)) { cv.width = Math.round(g.w * dpr); cv.height = Math.round(g.hh * dpr); }
    const x = cv.getContext('2d');
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    x.clearRect(0, 0, g.w, g.hh);
    const now = performance.now(), dt = Math.min(.05, (now - this.last) / 1000);
    this.last = now;
    const r = g.cs * .37;
    const cellX = c => g.x0 + (c + .5) * g.cs, cellY = rr => g.y0 + (rr + .5) * g.cs;
    const mine = st.seats.findIndex(p => p && p.id === Games.meId());
    const playing = !st.win && !st.draw && st.seats[0] && st.seats[1];
    // the disc in your hand, over the column you point at
    if (mine >= 0 && mine === st.turn && playing && this.hover >= 0) {
      this.hx += (this.hover - this.hx) * (1 - Math.pow(.0001, dt));
      const bob = Math.sin(now / 260) * 3;
      x.globalAlpha = .95;
      this.disc(x, cellX(this.hx), g.y0 - g.cs * .62 + bob, r, mine + 1, 10);
      x.globalAlpha = 1;
    }
    // the last board's discs fall out
    if (this.leaving) {
      const k = (now - this.leaving.at) / 700;
      if (k >= 1) this.leaving = null;
      else for (let i = 0; i < 42; i++) {
        const v = +this.leaving.board[i];
        if (!v) continue;
        const rr = Math.floor(i / 7), c = i % 7, d = Math.max(0, k - (5 - rr) * .04);
        this.disc(x, cellX(c), cellY(rr) + d * d * g.hh * 1.6, r, v);
      }
    }
    // the discs, behind the board so they sit in its holes
    for (let i = 0; i < 42; i++) {
      const v = +st.board[i];
      if (!v) continue;
      const rr = Math.floor(i / 7), c = i % 7;
      let cy = cellY(rr);
      const t0 = this.drops.get(i);
      if (t0 != null) {
        const fall = 260 + rr * 45, p = (now - t0) / fall;
        if (p < 1) cy = g.y0 - g.cs * .62 + (cy - g.y0 + g.cs * .62) * p * p;
        else {
          const b = (now - t0 - fall) / 260;
          if (b < 1) cy -= Math.sin(b * Math.PI) * g.cs * .12 * (1 - b);
          else this.drops.delete(i);
        }
      }
      this.disc(x, cellX(c), cy, r, v);
    }
    // a soft light down the column you'd drop into
    const bc = this.board(g);
    if (mine >= 0 && mine === st.turn && playing && this.hover >= 0) {
      x.fillStyle = 'rgba(160,200,255,.07)';
      roundRect(x, g.x0 + this.hover * g.cs + 3, g.y0 - 4, g.cs - 6, g.cs * 6 + 8, 10); x.fill();
    }
    x.drawImage(bc, g.x0 - this.bpad, g.y0 - this.bpad, bc.width / dpr, bc.height / dpr);
    // the winning four: a glow, and a line drawn through them
    if (st.win && (!this.winAt || now >= this.winAt)) {
      const t = this.winAt ? Math.min(1, (now - this.winAt) / 450) : 1;
      const cells = st.win.cells, col = FOUR_COLORS[st.win.p];
      for (const i of cells) {
        x.strokeStyle = '#fff'; x.lineWidth = 3;
        x.shadowColor = col; x.shadowBlur = 14 + Math.sin(now / 150) * 8;
        x.beginPath(); x.arc(cellX(i % 7), cellY(Math.floor(i / 7)), r + 2, 0, 7); x.stroke();
      }
      x.shadowBlur = 0;
      const a = cells[0], b = cells[cells.length - 1];
      const ax = cellX(a % 7), ay = cellY(Math.floor(a / 7)), bx = cellX(b % 7), by = cellY(Math.floor(b / 7));
      x.strokeStyle = 'rgba(255,255,255,.9)'; x.lineWidth = 5; x.lineCap = 'round';
      x.beginPath(); x.moveTo(ax, ay); x.lineTo(ax + (bx - ax) * t, ay + (by - ay) * t); x.stroke();
      x.lineCap = 'butt';
    }
  }
}

// ================================================================== Duo: match the colour or the number, 2 to 8 players round a table

const DUO = 'Duo';
const LC_SUITS = { a: ['#ff6f61', 'Coral', '✦'], b: ['#ffc845', 'Sun', '●'], c: ['#2ed3b7', 'Lagoon', '▲'], d: ['#9d8bff', 'Iris', '◆'] };
const LC_FACE = { S: '⊘', R: '⇄', D: '+2', W: '✱', F: '+4' };

class CardSim {
  constructor(people, by) {
    this.id = 'cards';
    this.players = [by];   // the rest join if they want
    this.hands = {};
    this.scores = {};
    this.called = {};
    this.caught = {};
    this.phase = 'lobby';
    this.log = 'Deal when everyone who wants to play has joined.';
    this.lastWinner = null;
    this.evs = [];
    this.seq = 0;
    this.dir = 1;
  }
  stop() {}
  ev(k, by, more) { this.evs.push(Object.assign({ q: ++this.seq, k, by }, more || {})); if (this.evs.length > 12) this.evs.shift(); }
  drawnFor(id) { return this.phase === 'play' && this.players[this.turn] === id ? this.drawn : null; }
  deal() {
    const deck = [];
    for (const s of 'abcd') {
      deck.push(s + '0');
      for (let n = 1; n <= 9; n++) deck.push(s + n, s + n);
      for (const a of 'SRD') deck.push(s + a, s + a);
    }
    for (let i = 0; i < 4; i++) deck.push('W', 'F');
    shuffle(deck);
    this.deck = deck;
    this.hands = {};
    for (const id of this.players) this.hands[id] = deck.splice(0, 7);
    let top;
    do { top = this.deck.shift(); if (!/^[abcd]\d$/.test(top)) this.deck.push(top); } while (!/^[abcd]\d$/.test(top));
    this.pile = [top];
    this.color = top[0];
    this.dir = 1;
    const w = this.players.indexOf(this.lastWinner);
    this.turn = w >= 0 ? w : Math.floor(Math.random() * this.players.length);
    this.drawn = null;
    this.called = {};
    this.caught = {};
    this.winner = null;
    this.phase = 'play';
    this.ev('deal', null);
    this.log = Games.nameOf(this.players[this.turn]) + ' goes first.';
  }
  top() { return this.pile[this.pile.length - 1]; }
  fits(card) {
    if (card === 'W' || card === 'F') return true;
    const t = this.top();
    return card[0] === this.color || (t.length > 1 && card[1] === t[1]);
  }
  take(id, n) {
    let got = 0;
    for (let i = 0; i < n; i++) {
      if (!this.deck.length) {
        const t = this.pile.pop();
        this.deck = shuffle(this.pile);
        this.pile = [t];
        if (!this.deck.length) break;
      }
      this.hands[id].push(this.deck.shift());
      got++;
    }
    if (got) this.ev('draw', id, { n: got });
    if (this.hands[id].length > 2) { this.called[id] = false; this.caught[id] = false; }
  }
  step(n) { const L = this.players.length; this.turn = ((this.turn + this.dir * n) % L + L) % L; this.drawn = null; }
  input(by, op, d) {
    const name = Games.nameOf(by);
    if (op === 'join') {
      if (this.phase === 'play' || this.players.includes(by) || this.players.length >= 8) return false;
      this.players.push(by);
      return true;
    }
    if (op === 'deal') {
      if (this.phase === 'play' || this.players.length < 2 || !this.players.includes(by)) return false;
      this.deal();
      return true;
    }
    if (op === 'call') {
      if (this.phase !== 'play' || !this.hands[by] || this.hands[by].length > 2 || this.called[by]) return false;
      this.called[by] = true;
      this.caught[by] = false;
      this.ev('call', by);
      this.log = name + ': “' + DUO + '!”';
      return true;
    }
    if (op === 'catch') {
      const t = d.id;
      if (this.phase !== 'play' || !this.caught[t] || t === by) return false;
      this.caught[t] = false;
      this.take(t, 2);
      this.ev('catch', by, { to: t });
      this.log = name + ' caught ' + Games.nameOf(t) + ' not calling “' + DUO + '”: +2.';
      return true;
    }
    if (this.phase !== 'play' || this.players[this.turn] !== by) return false;
    const hand = this.hands[by];
    // anyone who could be caught stays catchable only until the next move
    for (const id of Object.keys(this.caught)) this.caught[id] = false;
    if (op === 'draw') {
      if (this.drawn) return false;
      this.take(by, 1);
      const c = hand[hand.length - 1];
      if (c && this.fits(c)) { this.drawn = c; this.log = name + ' drew a card and can play it.'; }
      else { this.log = name + ' drew a card.'; this.step(1); }
      return true;
    }
    if (op === 'pass') {
      if (!this.drawn) return false;
      this.log = name + ' kept it and passed.';
      this.step(1);
      return true;
    }
    if (op !== 'play') return false;
    const card = String(d.card || '');
    const at = hand.indexOf(card);
    if (at < 0 || (this.drawn && card !== this.drawn) || !this.fits(card)) return false;
    const wild = card === 'W' || card === 'F';
    if (wild && !LC_SUITS[d.color]) return false;
    hand.splice(at, 1);
    this.pile.push(card);
    this.color = wild ? d.color : card[0];
    this.drawn = null;
    this.ev('play', by, { card, color: this.color });
    if (hand.length === 1 && !this.called[by]) this.caught[by] = true;
    if (hand.length === 0) {
      this.phase = 'over';
      this.winner = by;
      this.lastWinner = by;
      this.scores[by] = (this.scores[by] || 0) + 1;
      this.ev('win', by);
      this.log = name + ' played their last card and wins!';
      return true;
    }
    const kind = wild ? card : card[1];
    const next = () => this.players[((this.turn + this.dir) % this.players.length + this.players.length) % this.players.length];
    if (kind === 'S') { const v = next(); this.ev('skip', v); this.log = name + ' skipped ' + Games.nameOf(v) + '.'; this.step(2); }
    else if (kind === 'R') {
      if (this.players.length === 2) { this.log = name + ' reversed: another turn.'; this.ev('rev', by); this.step(2); }
      else { this.dir = -this.dir; this.ev('rev', by); this.log = name + ' turned the order around.'; this.step(1); }
    } else if (kind === 'D' || kind === 'F') {
      const n = kind === 'D' ? 2 : 4, v = next();
      this.take(v, n);
      this.ev('skip', v);
      this.log = Games.nameOf(v) + ' draws ' + n + ' and misses a turn' + (wild ? '; colour is ' + LC_SUITS[this.color][1] : '') + '.';
      this.step(2);
    } else {
      this.log = name + ' played' + (wild ? ' a wild: colour is ' + LC_SUITS[this.color][1] : '') + '.';
      this.step(1);
    }
    return true;
  }
  leave(id) {
    const i = this.players.indexOf(id);
    if (i < 0) return false;
    if (this.hands[id] && this.deck) this.deck.push(...this.hands[id]);
    delete this.hands[id];
    this.players.splice(i, 1);
    if (this.phase === 'play') {
      if (this.players.length < 2) { this.phase = 'over'; this.winner = this.players[0] || null; this.log = 'Not enough players left.'; }
      else { if (i < this.turn) this.turn--; this.turn %= this.players.length; this.drawn = null; }
    }
    return true;
  }
  pub() {
    return {
      phase: this.phase, log: this.log, top: this.phase === 'lobby' ? null : this.top(), color: this.color, dir: this.dir, pile: this.pile ? this.pile.length : 0,
      turn: this.phase === 'play' ? this.players[this.turn] : null, deck: this.deck ? this.deck.length : 0, winner: this.winner, drew: !!this.drawn, evs: this.evs,
      players: this.players.map(id => ({ id, n: Games.nameOf(id), cards: this.hands[id] ? this.hands[id].length : 0, called: !!this.called[id], catch: !!this.caught[id], score: this.scores[id] || 0 }))
    };
  }
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
  return a;
}

function lcCard(card, opts) {
  const wild = card === 'W' || card === 'F';
  const face = wild ? LC_FACE[card] : LC_FACE[card[1]] || card[1];
  const suit = wild ? null : LC_SUITS[card[0]];
  const el = h((opts && opts.tag) || 'button.lc-card', { type: 'button', style: suit ? { '--c': suit[0] } : null, title: wild ? (card === 'F' ? 'Wild +4' : 'Wild') : suit[1] + ' ' + face },
    h('span.lc-corner', null, face), h('span.lc-face', null, face), h('span.lc-suit', null, suit ? suit[2] : ''), h('span.lc-corner.lc-br', null, face));
  if (wild) el.classList.add('wild');
  if (opts && opts.onclick) el.addEventListener('click', opts.onclick);
  return el;
}

function cardBack(cls) { return h('div.lc-back' + (cls || ''), null, h('span', null, DUO)); }

class CardView {
  constructor(area) {
    this.area = area;
    this.ring = h('div.dc-ring');
    this.arrows = h('div.dc-arrows', { html: '<svg viewBox="0 0 100 100"><path class="arc" d="M53.66 8.16 A42 42 0 0 1 87.42 30.93"/><path class="hd" d="M90.15,36.28 L90.52,27.11 L82.50,31.19 z"/><path class="arc" d="M91.84 53.66 A42 42 0 0 1 69.07 87.42"/><path class="hd" d="M63.72,90.15 L72.89,90.52 L68.81,82.50 z"/><path class="arc" d="M46.34 91.84 A42 42 0 0 1 12.58 69.07"/><path class="hd" d="M9.85,63.72 L9.48,72.89 L17.50,68.81 z"/><path class="arc" d="M8.16 46.34 A42 42 0 0 1 30.93 12.58"/><path class="hd" d="M36.28,9.85 L27.11,9.48 L31.19,17.50 z"/></svg>' });
    this.needle = h('div.dc-needle', null, h('span'));
    this.halo = h('div.dc-halo');
    this.deckEl = h('button.dc-deck', { type: 'button', title: 'Draw a card', onclick: () => Games.tell('in', { op: 'draw' }) });
    this.pileEl = h('div.dc-pile');
    this.mid = h('div.dc-mid', null, this.deckEl, this.pileEl);
    this.seatsEl = h('div.dc-seats');
    this.table = h('div.dc-table', null, this.ring, this.arrows, this.halo, this.needle, this.mid, this.seatsEl);
    this.log = h('div.lc-log');
    this.acts = h('div.lc-acts');
    this.handEl = h('div.lc-hand');
    area.append(this.table, this.log, this.acts, this.handEl);
    this.seen = -1;      // the last table event shown
    this.angle = null;   // where the needle points (keeps turning the way play goes)
    this.pileCards = []; // the top few cards, each a little askew
    this.handWas = null;
    this.clicked = null;
    this.ro = new ResizeObserver(() => this.place());
    this.ro.observe(this.table);
  }
  stop() { this.ro.disconnect(); this.flying = 0; }
  update(st) {
    const first = !this.st;
    // what happened since last time, shown as it happened (cards played fly to the pile first)
    const evs = (st.evs || []).filter(e => e.q > this.seen);
    if (evs.length) this.seen = evs[evs.length - 1].q;
    if (!first) this.flying = (this.flying || 0) + evs.filter(e => e.k === 'play').length;
    this.st = st;
    this.render();
    if (!first) for (const e of evs) this.event(e);
  }
  hand() { this.renderHand(); }
  order() {
    const st = this.st, me = Games.meId();
    const L = st.players.length, mi = st.players.findIndex(p => p.id === me), base = mi < 0 ? 0 : mi;
    return st.players.map((p, i) => ({ p, k: ((i - base) % L + L) % L }));   // k: seats round from you, the way play goes
  }
  seatAngle(k, L) { return Math.PI / 2 + k * Math.PI * 2 / L; }   // you at the bottom; play goes clockwise when the arrows say so
  place() {
    const st = this.st;
    if (!st) return;
    const W = this.table.clientWidth, H = this.table.clientHeight;
    if (!W || !H) return;
    const L = st.players.length, rx = W / 2 - 46, ry = H / 2 - 40;
    for (const { p, k } of this.order()) {
      const el = this.seatEls && this.seatEls.get(p.id);
      if (!el) continue;
      const a = this.seatAngle(k, L);
      el.style.left = (W / 2 + Math.cos(a) * rx) + 'px';
      el.style.top = (H / 2 + Math.sin(a) * ry) + 'px';
    }
    this.aim(false);
  }
  /** The needle in the middle points at whoever's turn it is, turning the way play goes. */
  aim(animate) {
    const st = this.st;
    if (!st || st.phase !== 'play' || !st.turn) { this.needle.classList.add('off'); return; }
    this.needle.classList.remove('off');
    const o = this.order().find(x => x.p.id === st.turn);
    if (!o) return;
    const W = this.table.clientWidth, H = this.table.clientHeight, L = st.players.length;
    const a = this.seatAngle(o.k, L), rx = W / 2 - 46, ry = H / 2 - 40;
    let deg = Math.atan2(Math.sin(a) * ry, Math.cos(a) * rx) * 180 / Math.PI + 90;
    if (this.angle == null) this.angle = deg;
    else {
      let d = ((deg - this.angle) % 360 + 360) % 360;
      if (st.dir < 0 && d > 0) d -= 360;
      this.angle += d;
    }
    this.needle.style.transition = animate === false ? 'none' : '';
    this.needle.style.height = Math.max(60, Math.hypot(Math.cos(a) * rx, Math.sin(a) * ry) - 30) + 'px';
    this.needle.style.transform = 'translate(-50%, -100%) rotate(' + this.angle + 'deg)';
  }
  render() {
    const st = this.st;
    if (!st) return;
    const me = Games.meId(), myTurn = st.turn === me && st.phase === 'play';
    const inGame = st.players.some(p => p.id === me);
    // the seats round the table
    this.seatEls = new Map();
    this.seatsEl.innerHTML = '';
    for (const { p } of this.order()) {
      const turn = st.turn === p.id;
      const fan = h('div.dc-fan');
      const shown = Math.min(p.cards, 7);
      for (let i = 0; i < shown; i++) fan.append(h('i', { style: { '--i': i - (shown - 1) / 2 } }));
      const el = h('div.dc-seat' + (turn ? '.turn' : '') + (p.id === me ? '.me' : '') + (st.winner === p.id && st.phase === 'over' ? '.won' : ''), { style: { '--pc': personColor(p.id) } },
        h('div.dc-av', null, (p.n || '?').trim().charAt(0).toUpperCase()),
        h('div.dc-name', null, p.id === me ? 'You' : p.n),
        st.phase === 'lobby' ? h('div.dc-count', null, 'ready') : h('div.dc-count', null, fan, h('b', null, String(p.cards))),
        p.score ? h('div.dc-score', null, '★' + p.score) : null,
        p.called && p.cards <= 2 && st.phase === 'play' ? h('div.dc-duo', null, DUO + '!') : null,
        p.catch && p.id !== me ? h('button.btn.dc-catch', { type: 'button', onclick: () => Games.tell('in', { op: 'catch', id: p.id }) }, 'Catch!') : null);
      this.seatEls.set(p.id, el);
      this.seatsEl.append(el);
    }
    // the middle: the arrows show which way play goes; the halo, the colour to match
    this.table.classList.toggle('ccw', st.dir < 0);
    this.table.classList.toggle('live', st.phase === 'play');
    const col = LC_SUITS[st.color];
    this.halo.style.background = st.top && col ? 'radial-gradient(circle, ' + col[0] + '55 0%, ' + col[0] + '18 45%, transparent 70%)' : 'transparent';
    this.halo.style.borderColor = st.top && col ? col[0] : 'transparent';
    this.deckEl.disabled = !myTurn || st.drew;
    this.deckEl.classList.toggle('can', myTurn && !st.drew);
    this.deckEl.innerHTML = '';
    if (st.top) {
      this.deckEl.append(cardBack(), h('small', null, st.deck + ' left'));
      if (!this.flying && (!this.pileCards.length || this.pileCards[this.pileCards.length - 1].card !== st.top)) this.addPile(st.top, 'x' + st.pile, true);
      this.mid.hidden = false;
    } else {
      this.mid.hidden = true;
      this.pileCards = [];
      this.pileEl.innerHTML = '';
    }
    this.place();
    this.aim();
    // what's going on, and what you can do
    let line = st.log;
    if (st.phase === 'lobby') line = inGame ? (st.players.length < 2 ? 'Waiting for someone else to join…' : 'Everyone in? Deal the cards.') : 'Join to play.';
    this.log.textContent = line;
    this.log.classList.toggle('mine', myTurn);
    if (myTurn) this.log.textContent = 'Your turn' + (st.drew ? ': play the card you drew, or keep it.' : '.') + '  ' + st.log;
    this.acts.innerHTML = '';
    if (st.phase !== 'play') {
      if (!inGame && st.players.length < 8) this.acts.append(h('button.btn.primary', { type: 'button', onclick: () => Games.tell('in', { op: 'join' }) }, 'Join'));
      if (inGame && st.players.length >= 2) this.acts.append(h('button.btn.primary', { type: 'button', onclick: () => Games.tell('in', { op: 'deal' }) }, st.phase === 'over' ? 'Deal again' : 'Deal'));
      if (st.phase === 'lobby') this.acts.append(h('div.dc-rules', null, 'Match the colour or the number. ⊘ skips the next player, ⇄ turns the order around, +2 and +4 make the next player draw. Wilds pick the colour. Down to two cards? Call “' + DUO + '!” before you play, or anyone can catch you for +2.'));
    }
    this.renderHand();
  }
  renderHand() {
    const st = this.st;
    if (!st) return;
    const me = Games.meId(), myTurn = st.turn === me && st.phase === 'play';
    const inGame = st.players.some(p => p.id === me);
    const hand = Games.hand || [];
    // the call button lives with your hand
    const old = this.acts.querySelectorAll('.dc-call, .dc-pass');
    old.forEach(e => e.remove());
    if (st.phase === 'play' && inGame) {
      const meP = st.players.find(p => p.id === me);
      if (hand.length <= 2 && hand.length > 0 && !(meP && meP.called)) this.acts.prepend(h('button.btn.lc-last.dc-call', { type: 'button', onclick: () => { Games.tell('in', { op: 'call' }); Sound.play('confirm'); } }, DUO + '!'));
      if (myTurn && st.drew) this.acts.append(h('button.btn.dc-pass', { type: 'button', onclick: () => Games.tell('in', { op: 'pass' }) }, 'Keep it and pass'));
    }
    const was = this.handWas || [];
    this.handEl.innerHTML = '';
    this.handEl.classList.toggle('turn', myTurn);
    if (st.phase !== 'play' || !inGame) { this.handWas = null; return; }
    const top = st.top;
    const fits = c => c === 'W' || c === 'F' || c[0] === st.color || (top && top.length > 1 && c[1] === top[1]);
    const sorted = hand.slice().sort(lcOrder);
    const left = was.slice();
    const n = sorted.length, wAvail = this.handEl.clientWidth || 340;
    const overlap = n > 1 ? Math.min(6, (wAvail - 62) / (n - 1) - 62) : 6;
    sorted.forEach((c, i) => {
      const ok = myTurn && fits(c) && (!Games.drawn || c === Games.drawn);
      const el = lcCard(c, { onclick: e => { if (ok) { this.clicked = { rect: el.getBoundingClientRect(), card: c, at: performance.now() }; this.play(c); } } });
      el.classList.add(ok ? 'ok' : 'no');
      el.style.setProperty('--r', ((i - (n - 1) / 2) * Math.min(4, 26 / Math.max(1, n))).toFixed(2) + 'deg');
      if (i) el.style.marginLeft = overlap.toFixed(1) + 'px';
      const j = left.indexOf(c);
      if (j >= 0) left.splice(j, 1);
      else if (this.handWas) { el.classList.add('new'); el.style.animationDelay = (Math.min(4, i % 5) * 40) + 'ms'; }
      if (Games.drawn && c === Games.drawn && myTurn) el.classList.add('drawn');
      this.handEl.append(el);
    });
    this.handWas = hand.slice();
  }
  rel(el) {
    const a = this.area.getBoundingClientRect(), r = el.getBoundingClientRect ? el.getBoundingClientRect() : el;
    return { x: r.left - a.left + r.width / 2, y: r.top - a.top + r.height / 2, w: r.width, h: r.height };
  }
  /** A card (or a card back) flies from one place to another over the table. */
  fly(node, from, to, ms, delay, then) {
    node.classList.add('dc-fly');
    this.area.append(node);
    const w = node.offsetWidth || 58, hh = node.offsetHeight || 86;
    const s0 = from.w ? Math.min(1.2, from.w / w) : .5, s1 = to.w ? Math.min(1.2, to.w / w) : .5;
    const tr = (p, s, r) => 'translate(' + (p.x - w / 2) + 'px,' + (p.y - hh / 2) + 'px) scale(' + s + ') rotate(' + r + 'deg)';
    const r1 = (Math.random() - .5) * 24;
    const midP = { x: (from.x + to.x) / 2, y: Math.min(from.y, to.y) - 40 };
    const an = node.animate([
      { transform: tr(from, s0, 0), opacity: delay ? 0 : 1 },
      { transform: tr(midP, (s0 + s1) / 2 * 1.1, r1 / 2), opacity: 1, offset: .5 },
      { transform: tr(to, s1, r1), opacity: 1 }
    ], { duration: ms, delay: delay || 0, easing: 'cubic-bezier(.3,.7,.3,1)', fill: 'both' });
    an.onfinish = () => { node.remove(); if (then) then(); };
  }
  addPile(card, q, quiet) {
    const r = ((String(q).split('').reduce((a, ch) => a * 31 + ch.charCodeAt(0), 7) % 25) - 12);
    this.pileCards.push({ card, r });
    if (this.pileCards.length > 4) this.pileCards.shift();
    this.pileEl.innerHTML = '';
    this.pileCards.forEach((p, i) => {
      const el = lcCard(p.card, { tag: 'div.lc-card' });
      el.style.transform = 'rotate(' + p.r + 'deg)';
      if (i === this.pileCards.length - 1 && !quiet) el.classList.add('land');
      this.pileEl.append(el);
    });
  }
  event(e) {
    const seat = id => this.seatEls && this.seatEls.get(id);
    const me = Games.meId();
    if (e.k === 'play') {
      let from = null;
      if (e.by === me && this.clicked && this.clicked.card === e.card && performance.now() - this.clicked.at < 3000) from = this.clicked.rect;
      else if (seat(e.by)) from = seat(e.by).querySelector('.dc-av');
      const land = () => { this.flying = Math.max(0, (this.flying || 0) - 1); this.addPile(e.card, e.q); };
      if (from && !this.mid.hidden) this.fly(lcCard(e.card, { tag: 'div.lc-card' }), this.rel(from), this.rel(this.pileEl), 420, 0, land);
      else land();
      if (e.by !== me) Sound.play('cursor', .5);
    } else if (e.k === 'draw') {
      const to = e.by === me ? this.handEl : seat(e.by) && seat(e.by).querySelector('.dc-av');
      if (!to) return;
      const from = this.rel(this.deckEl), dest = this.rel(to);
      if (e.by === me) dest.y = this.rel(this.handEl).y;
      for (let i = 0; i < Math.min(4, e.n || 1); i++) this.fly(cardBack(), from, dest, 380, i * 110);
    } else if (e.k === 'rev') {
      this.table.classList.remove('flip');
      void this.table.offsetWidth;
      this.table.classList.add('flip');
      clearTimeout(this.flipT);
      this.flipT = setTimeout(() => this.table.classList.remove('flip'), 900);
    } else if (e.k === 'skip') {
      const s = seat(e.by);
      if (s) { s.classList.remove('skipped'); void s.offsetWidth; s.classList.add('skipped'); }
    } else if (e.k === 'call') {
      const s = seat(e.by);
      if (s) s.append(h('div.dc-shout', null, DUO + '!'));
    } else if (e.k === 'catch') {
      const s = seat(e.to);
      if (s) s.append(h('div.dc-shout.bad', null, 'Caught! +2'));
    } else if (e.k === 'win') {
      const st = this.st, w = st.players.find(p => p.id === e.by);
      setTimeout(() => {
        burst(this.area, ['#ff6f61', '#ffc845', '#2ed3b7', '#9d8bff', '#ffffff'], { n: 140 });
        banner(this.area, e.by === me ? 'You win!' : (w ? w.n : 'Someone') + ' wins!', personColor(e.by));
      }, 450);
    }
  }
  play(card) {
    if (card !== 'W' && card !== 'F') { Games.tell('in', { op: 'play', card }); Sound.play('confirm'); return; }
    const pick = h('div.lc-pick', null, h('div.lc-pick-t', null, 'Pick the colour'),
      h('div.lc-pick-row', null, Object.keys(LC_SUITS).map(k => h('button.lc-pick-c', { type: 'button', style: { '--c': LC_SUITS[k][0] }, title: LC_SUITS[k][1], onclick: () => { pick.remove(); Games.tell('in', { op: 'play', card, color: k }); Sound.play('confirm'); } }, h('span', null, LC_SUITS[k][2]), h('small', null, LC_SUITS[k][1])))),
      h('button.btn', { type: 'button', onclick: () => pick.remove() }, 'Cancel'));
    this.area.append(pick);
  }
}
function lcOrder(a, b) {
  const k = c => (c === 'W' ? 'y' : c === 'F' ? 'z' : c[0] + ('0123456789SRD'.indexOf(c[1]) + 10));
  return k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : 0;
}

const GAME_KINDS = {
  four: { name: 'Four in a Row', icon: 'four', blurb: 'Two players drop discs; line up four to win. The rest of the room watches.', Sim: FourSim, View: FourView },
  chess: { name: 'Chess', icon: 'chess', blurb: 'Two players, the rest of the room watches. Click a piece to see where it can go.', Sim: ChessSim, View: ChessView },
  cards: { name: DUO, icon: 'cards', blurb: 'Join the table, match the colour or number, hit people with +2s and skips, be first to empty your hand. 2–8 players.', Sim: CardSim, View: CardView }
};

// The player's reaction buttons show these pictures; the PC player can't draw colour emoji itself.
(function sendEmojiArt() {
  if (Host.kind === 'android' && !Side.flying) Host.pc('room/social', { kind: 'danmaku', on: 0 }).catch(() => null);
  if (Host.kind !== 'pc') return;
  const list = Object.assign({}, REACT_GLYPH, { chat: '\u{1F4AC}', games: '\u{1F3AE}' });
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  const out = {};
  for (const k of Object.keys(list)) {
    x.clearRect(0, 0, 128, 128);
    x.font = '100px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';
    x.textAlign = 'center';
    x.textBaseline = 'alphabetic';
    const m = x.measureText(list[k]);
    const asc = m.actualBoundingBoxAscent || 88, desc = m.actualBoundingBoxDescent || 12;
    x.fillText(list[k], 64, 64 + (asc - desc) / 2);
    out[k] = c.toDataURL('image/png').split(',')[1];
  }
  Host.post({ type: 'emoji', items: out });
  if (!Side.flying) Host.pc('room/social', { kind: 'danmaku', on: 0 }).catch(() => null);
})();

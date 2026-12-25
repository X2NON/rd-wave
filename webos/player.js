'use strict';
/* RD Wave on LG TVs: the player (loaded after app.js). The TV plays the video itself (its own decoder, so MKV,
   4K and HDR play as in LG's own apps); this is the screen around it, worked with the remote:
   OK shows the controls with the time bar picked, left and right skip, down goes to the buttons, Back hides the
   controls and then leaves. The remote's play, pause, stop, rewind and fast-forward keys work too. */

const TvPlayer = {
  el: null, v: null, o: null, osdT: 0, pick: -1, menu: null, cues: null, subOn: null, ended: false,

  // ------------------------------------------------------------------ opening

  /** {url, title, file, ctx, link, skips}. A second open while playing (Next episode) changes the video. */
  async open(o) {
    if (this.v && this.o) this.report(false);
    this.build();
    const was = document.activeElement;
    if (was && !this.el.contains(was) && was !== document.body) this.backTo = was;   // where the remote goes after
    if (this.o !== o) this.awayClear();
    this.o = o;
    this.ended = false;
    this.toldAt = Date.now();   // the first word on where it is comes a minute and a half in
    this.cues = null; this.subOn = null; this.subs = null; this.sound = 0; this.full = 0; this.lastAt = 0;
    this.closeMenu();
    this.hideUpNext();
    this.el.hidden = false;
    this.titleEl.textContent = o.title || o.file || '';
    this.labelEl.textContent = '';
    Eps.labelFor(o.ctx).then(l => { if (this.o === o) this.labelEl.textContent = l || ''; }).catch(() => {});
    this.nextBtn.hidden = !this.isEpisode();
    this.spin(true);
    Host.emit({ type: 'cinema', on: true });
    document.body.classList.add('tvp-on');
    const v = this.v;
    v.removeAttribute('src');
    v.load();
    v.src = o.url;
    this.stalled();
    // where you left it: Stremio's place when signed in, else the one kept on this TV
    const resume = (typeof resumeFor === 'function' ? resumeFor(o.ctx) : Stremio.resumeFor(o.ctx)) || 0;
    if (this.openDone) this.openDone();   // an opening still waiting gives way to this one
    await new Promise(ok => {
      const done = () => { v.removeEventListener('loadedmetadata', done); v.removeEventListener('error', done); if (this.openDone === done) this.openDone = null; ok(); };
      this.openDone = done;   // closing while it loads fires neither event: close() ends the wait itself
      v.addEventListener('loadedmetadata', done);
      v.addEventListener('error', done);
    });
    if (this.o !== o || v.error) return;
    const len = this.len();
    if (resume >= 30 && (!len || resume < len - 60)) this.askResume(resume);
    else this.start(0);
    // subtitles: the online list (fetched in the background), and any the file has inside it
    OnlineSubs.find(o.ctx, o.file).then(list => { if (this.o === o) { this.subs = list; this.autoSubs(); } }).catch(() => {});
    this.watchTextTracks();
  },

  start(at) {
    const v = this.v;
    if (at > 0) try { v.currentTime = at; } catch (e) { /* before it can seek: from the start */ }
    if (this.rate !== 1) try { v.playbackRate = this.rate; } catch (e) { /* this TV plays at its own speed */ }
    const p = v.play();
    if (p && p.catch) p.catch(() => {});
    this.showOsd(true);
  },

  askResume(at) {
    this.resumeBox.hidden = false;
    this.resumeBox.querySelector('.tvp-rq').textContent = 'Carry on from ' + clock(at) + '?';
    this.resumeAt = at;
    this.resumePick = 0;
    this.drawResume();
    this.spin(false);
  },
  drawResume() { [...this.resumeBox.querySelectorAll('button')].forEach((b, i) => b.classList.toggle('on', i === this.resumePick)); },
  answerResume(yes) {
    this.resumeBox.hidden = true;
    this.start(yes ? this.resumeAt : 0);
  },

  // ------------------------------------------------------------------ closing

  close() {
    if (!this.el || this.el.hidden) return;
    this.report(this.ended);
    this.awayClear();
    this.closeMenu();
    this.hideUpNext();
    const v = this.v;
    v.pause();
    v.removeAttribute('src');
    v.load();
    this.el.hidden = true;
    this.o = null;
    if (this.openDone) this.openDone();
    // the sleep timer was for this sitting: it doesn't pause, or stop autoplay for, whatever is played next time
    this.sleepAt = 0; this.sleepEnd = false; this.sleepWarned = false;
    document.body.classList.remove('tvp-on');
    Host.emit({ type: 'cinema', on: false });
    const back = this.backTo;
    this.backTo = null;
    if (back && document.contains(back)) Nav.focus(back);
  },

  /** How far it got, for "carry on" and Stremio (as the other players say it). */
  report(ended) {
    const o = this.o, v = this.v;
    if (!o || !v) return;
    const len = this.len(), sec = ended ? len : this.where();
    if (!(len > 0) || sec < 5) return;
    Host.emit({ type: 'played', link: o.link || o.url, file: o.file || '', sec, len, watched: ended || sec > len * 0.9 });
  },

  /** A TV gets switched off in the middle of a film: where it is gets told every minute and a half while it plays, and
      whenever the app leaves the screen, so "carry on" is there next time. The last tenth is left to the real ending. */
  progress(now) {
    const o = this.o, v = this.v;
    if (!o || !v || this.ended || (this.resumeBox && !this.resumeBox.hidden)) return;
    const len = this.len(), sec = this.where();
    if (!(len > 0) || sec < 30 || sec > len * 0.9) return;
    if (!now && Date.now() - (this.toldAt || 0) < 90000) return;
    this.toldAt = Date.now();
    Host.emit({ type: 'played', link: o.link || o.url, file: o.file || '', sec, len, watched: false });
  },

  len() { if (this.away && this.away.len) return this.away.len; const d = this.v && this.v.duration; return isFinite(d) && d > 0 ? d : 0; },
  isEpisode() { const o = this.o; return !!o && ((o.ctx && o.ctx.type === 'series') || !!Next.ep(o.file) || !!Next.ep(o.title)); },

  // ------------------------------------------------------------------ the screen

  build() {
    if (this.el) return;
    const b = (cls, label, text, fn) => {
      const e = h('button.tvp-b' + cls, { type: 'button', title: label, 'aria-label': label, onclick: ev => { ev.stopPropagation(); fn(); this.showOsd(); } });
      e.innerHTML = text;
      return e;
    };
    this.v = h('video.tvp-v', { playsinline: true, preload: 'auto' });
    this.subEl = h('div.tvp-sub');
    this.titleEl = h('div.tvp-title');
    this.labelEl = h('div.tvp-label');
    this.timeEl = h('span.tvp-time', null, '0:00');
    this.lenEl = h('span.tvp-time.r', null, '');
    this.fill = h('div.tvp-fill');
    this.buf = h('div.tvp-buf');
    this.knob = h('div.tvp-knob');
    this.bar = h('div.tvp-bar', { onclick: ev => { const r = this.bar.getBoundingClientRect(); this.seekTo(this.len() * (ev.clientX - r.left) / r.width); } }, this.buf, this.fill, this.knob);
    this.playBtn = b('.big', 'Pause', icon('pause'), () => this.toggle());
    this.nextBtn = b('', 'Next episode', icon('next') + '<span>Next</span>', () => this.next());
    this.audioBtn = b('', 'Audio', '<span>Audio</span>', () => this.audioMenu());
    this.subBtn = b('', 'Subtitles', '<span>Subtitles</span>', () => this.subMenu());
    this.autoBtn = b('.sw', 'Autoplay', '<span>Autoplay</span><i></i>', () => this.setAuto(!this.auto()));
    this.moreBtn = b('', 'More: speed and sleep timer', '<span>More</span>', () => this.moreMenu());
    this.btns = [b('', 'Back 10 seconds', '<span>−10</span>', () => this.skip(-10)), this.playBtn, b('', 'Forward 30 seconds', '<span>+30</span>', () => this.skip(30)),
      this.nextBtn, this.audioBtn, this.subBtn, this.moreBtn, this.autoBtn];
    this.osd = h('div.tvp-osd', null,
      h('div.tvp-head', null, this.titleEl, this.labelEl),
      h('div.tvp-seek', null, this.timeEl, this.bar, this.lenEl),
      h('div.tvp-row', null, ...this.btns));
    this.noteEl = h('div.tvp-note', { hidden: true });
    this.skipEl = h('button.tvp-skip', { type: 'button', hidden: true, onclick: () => this.skipIntro() }, 'Skip intro');
    this.spinEl = h('div.tvp-spin', null, h('span.spinner'));
    this.resumeBox = h('div.tvp-resume', { hidden: true }, h('div.tvp-rq'),
      h('div.tvp-ra', null,
        h('button.tvp-b', { type: 'button', onclick: () => this.answerResume(true) }, 'Continue'),
        h('button.tvp-b', { type: 'button', onclick: () => this.answerResume(false) }, 'Start over')));
    this.upNext = h('div.tvp-upnext', { hidden: true });
    this.menuEl = h('div.tvp-menu', { hidden: true });
    this.el = h('div', { id: 'tvp', hidden: true }, this.v, this.subEl, this.spinEl, this.osd, this.skipEl, this.noteEl, this.resumeBox, this.upNext, this.menuEl);
    document.body.append(this.el);

    const v = this.v;
    v.addEventListener('timeupdate', () => this.tick());
    v.addEventListener('progress', () => this.drawBuffered());
    v.addEventListener('waiting', () => { this.spin(true); this.stalled(); });
    v.addEventListener('playing', () => {
      clearTimeout(this.stallT);
      const a = this.away;
      if (a && a.open) {   // it got going again by itself
        this.away = null; clearTimeout(a.t); this.noteEl.hidden = true;
        if (a.moved) this.seekTo(a.at);
      }
      this.spin(false); this.drawPlay();
    });
    v.addEventListener('pause', () => {
      this.drawPlay(); this.showOsd(true);
      if (Date.now() - (this.toldAt || 0) > 15000) this.progress(true);   // paused, and the TV may be switched off like this
    });
    v.addEventListener('play', () => this.drawPlay());
    v.addEventListener('ended', () => this.finished());
    v.addEventListener('error', () => this.failed());
    v.addEventListener('loadedmetadata', () => { this.full = Math.max(this.full || 0, this.len()); this.drawAudio(); this.tick(); });
    this.el.addEventListener('mousemove', () => this.showOsd());   // the Magic Remote's pointer
    addEventListener('keydown', e => this.key(e), true);
    setInterval(() => { if (this.o && !this.v.paused) this.progress(false); this.sleepCheck(); }, 15000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden || !this.o) return;
      this.progress(true);    // leaving the app (Home, the TV going off): say where it is now
      if (!this.v.paused) this.v.pause();
    });
    this.drawAuto();
  },

  spin(on) { this.spinEl.hidden = !on; },
  drawPlay() {
    const p = this.v.paused;
    this.playBtn.innerHTML = icon(p ? 'play' : 'pause');
    this.playBtn.title = p ? 'Play' : 'Pause';
  },
  tick() {
    const len = this.len(), t = this.where();
    if (!this.away && !this.v.ended && t > 0) this.lastAt = t;
    this.timeEl.textContent = clock(t);
    this.lenEl.textContent = len ? clock(len) : '';
    const f = len ? Math.min(1, t / len) : 0;
    this.fill.style.width = (f * 100) + '%';
    this.knob.style.left = (f * 100) + '%';
    this.drawSub(t);
    this.drawSkip(t);
  },
  drawBuffered() {
    const v = this.v, len = this.len();
    if (!len || !v.buffered.length) return;
    let end = 0;
    for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 1) end = Math.max(end, v.buffered.end(i));
    this.buf.style.width = Math.min(100, end / len * 100) + '%';
  },

  showOsd(stay) {
    this.osd.classList.add('on');
    this.el.classList.add('osd');
    clearTimeout(this.osdT);
    if (!stay && !this.v.paused) this.osdT = setTimeout(() => this.hideOsd(), 5000);
    else if (stay && !this.v.paused) this.osdT = setTimeout(() => this.hideOsd(), 6000);
    this.drawPick();
  },
  hideOsd() {
    if (this.v.paused || this.menu) return;
    clearTimeout(this.osdT);
    this.osd.classList.remove('on');
    this.el.classList.remove('osd');
  },
  osdOn() { return this.osd.classList.contains('on'); },

  /** What the remote has picked: -1 the time bar, 0.. a button. */
  drawPick() {
    this.bar.classList.toggle('on', this.pick === -1);
    this.btns.forEach((b, i) => b.classList.toggle('on', i === this.pick));
  },
  shown() { return this.btns.map((b, i) => i).filter(i => !this.btns[i].hidden); },
  along(dir) {
    const s = this.shown();
    const at = s.indexOf(this.pick);
    const n = at < 0 ? 1 : Math.max(0, Math.min(s.length - 1, at + dir));
    this.pick = s[n];
    this.drawPick();
  },

  note(text, failed) {
    if (!this.el || this.el.hidden) return;
    this.noteEl.hidden = false;
    this.noteEl.textContent = text;
    this.noteEl.classList.toggle('bad', !!failed);
    clearTimeout(this.noteT);
    this.noteT = setTimeout(() => { this.noteEl.hidden = true; if (this.away) this.awaySay(); }, failed ? 8000 : 5000);
  },

  // ------------------------------------------------------------------ when the connection goes
  /* At the start or half way: it says so, keeps asking, and carries on from the same place by itself once the video
     answers again (as the PC's and Android's players do). */

  away: null, returns: 0, backAt: 0, lostAt: -99,
  AWAY_WAITS: [2, 3, 4, 5, 8, 10, 15],
  AWAY_FOR: 15 * 60000,   // after this long it waits for OK: nobody wants a film starting by itself at night

  awayClear() { clearTimeout(this.stallT); if (this.away) clearTimeout(this.away.t); this.away = null; this.returns = 0; this.lostAt = -99; if (this.noteEl) this.noteEl.hidden = true; },

  /** Does the link answer? 'up', 'busy', 'off' (nothing does) or 'gone'. */
  async reach(url) {
    let st;
    try { st = (await Host.fetch(url, { headers: { Range: 'bytes=0-0' }, wait: 12000 })).status; }
    catch (e) {
      if (/too big/i.test(e.message)) return 'up';   // it sent the video itself
      // the TV's service couldn't ask: its browser can at least tell whether anything is there
      try { await window.fetch(url, { method: 'HEAD', mode: 'no-cors' }); return 'up'; } catch (x) { return 'off'; }
    }
    return st < 400 || st === 405 ? 'up' : st >= 500 || st === 408 || st === 429 ? 'busy' : 'gone';
  },

  /** Waiting for more of the video. A TV can go on like that for minutes before it calls it an error: after a few
      seconds the link is asked, and if nothing answers it says so. */
  stalled(again) {
    clearTimeout(this.stallT);
    this.stallT = setTimeout(async () => {
      const o = this.o, v = this.v, stuck = () => this.o === o && !this.away && (!v.paused || !this.len()) && !v.error && v.readyState < 3;
      if (!o || !stuck()) return;
      const got = await this.reach(o.url);
      if (!stuck()) return;
      if (got === 'up') { this.stalled(true); return; }
      this.away = { at: this.where(), begun: this.len() > 0, len: this.len(), state: got === 'gone' ? 'off' : got, tries: 0, since: Date.now(), t: 0, held: false, open: true };
      this.awayNext();
    }, again ? 10000 : 4000);
  },

  /** The video stopped with an error: is it the connection? The TV says "can't play this format" for that too. */
  async lost(why) {
    const o = this.o, at = this.v.ended || !this.v.currentTime ? this.lastAt || 0 : this.where(), begun = this.len() > 0 || this.full > 0;
    if (this.backAt && Date.now() - this.backAt > 25000) this.returns = 0;
    this.away = { at, begun, len: Math.max(this.full || 0, this.len()), state: 'off', tries: 0, since: Date.now(), t: 0, held: false };
    const a = this.away;
    this.spin(true);
    const got = await this.reach(o.url);
    if (this.away !== a || this.o !== o) return;
    const same = Math.abs(at - this.lostAt) < 5;
    this.lostAt = at;
    if (got === 'up' && (!begun || this.returns >= (this.v.ended && same ? 1 : 3))) {   // the link is fine, so it is this file
      this.awayClear();
      this.spin(false);
      this.note(why, true);
      this.showOsd(true);
      return;
    }
    a.state = got;
    if (got === 'up') { this.comeBack(); return; }
    this.awayNext();
  },

  awayNext() {
    const a = this.away;
    if (!a) return;
    if (this.sleepAt && this.sleepAt <= Date.now()) { this.sleepAt = 0; a.held = true; }
    if (a.state === 'gone' || Date.now() - a.since > this.AWAY_FOR) a.held = true;
    this.awaySay();
    clearTimeout(a.t);
    if (!a.held) a.t = setTimeout(() => this.awayAsk(), this.AWAY_WAITS[Math.min(a.tries, this.AWAY_WAITS.length - 1)] * 1000);
  },

  async awayAsk() {
    const a = this.away, o = this.o;
    if (!a || !o || a.asking) return;
    clearTimeout(a.t);
    if (document.hidden) { a.t = setTimeout(() => this.awayAsk(), 3000); return; }   // nothing starts while another app is up
    a.asking = true;
    a.tries++;
    const got = await this.reach(o.url);
    a.asking = false;
    if (this.away !== a || this.o !== o) return;
    a.state = got;
    if (got === 'up' && !a.held && !document.hidden) this.comeBack(); else this.awayNext();
  },

  awaySay() {
    const a = this.away;
    if (!a) return;
    const what = a.state === 'busy' ? 'The video\'s server is busy.' : 'The connection dropped.';
    this.spin(!a.held);
    clearTimeout(this.noteT);
    this.noteEl.hidden = false;
    this.noteEl.classList.toggle('bad', a.held);
    this.noteEl.textContent = a.state === 'gone' ? 'This link doesn\'t work any more. Go back and pick another source.'
      : a.held ? what + ' Press OK on Play to try again.'
      : what + (a.begun ? ' It carries on by itself when ' : ' It starts by itself when ') + (a.state === 'busy' ? 'it answers.' : 'the connection is back.');
  },

  /** The video answers again: opened afresh, from where it was, with the sound track that was on. */
  comeBack() {
    const a = this.away, o = this.o, v = this.v;
    if (a.open && !a.moved && !v.error && !a.waited) {   // still open: it gets a moment to go on by itself
      a.waited = true;
      a.t = setTimeout(() => { if (this.away === a) this.comeBack(); }, 4000);
      return;
    }
    this.away = null;
    this.returns++;
    this.backAt = Date.now();
    this.noteEl.hidden = true;
    if (!a.begun) { this.open(o); return; }
    const on = this.sound || 0;
    v.src = o.url;
    v.addEventListener('loadedmetadata', () => {
      if (this.o !== o) return;
      if ((this.rate || 1) !== 1) try { v.playbackRate = this.rate; } catch (e) { /* this TV plays at its own speed */ }
      const t = this.tracks();
      if (on > 0 && t[on]) t.forEach((x, i) => { x.enabled = i === on; });
      this.start(a.at);
    }, { once: true });
  },

  /** Where it is, or will carry on. */
  where() { return this.away ? this.away.at : this.cutShort() ? this.lastAt : (this.v && this.v.currentTime) || 0; },

  /** It "ended", but long before its length: a stream that broke off, or a copy that isn't whole. */
  cutShort() {
    const full = this.full || 0;
    return !!(this.v && this.v.ended && full > 0 && (this.lastAt || 0) < full - (full < 1440 ? Math.min(90, full / 8) : Math.max(90, full / 30)));
  },

  failed() {
    const e = this.v.error;
    if (this.away) this.away.open = false;
    if (!this.o || !e || this.away) return;
    this.spin(false);
    const why = e.code === 4 ? 'This TV can\'t play this file\'s format. Try another source: MP4 or MKV with H.264 or H.265 video and AAC or Dolby Digital sound play on every LG TV.'
      : e.code === 2 ? 'The video stopped coming in. Check the TV\'s internet connection, then try again.'
      : 'The TV couldn\'t play this (error ' + e.code + '). Try another source.';
    this.showOsd(true);
    this.lost(why);
  },

  // ------------------------------------------------------------------ playing

  toggle() {
    const v = this.v;
    if (this.away) {   // Play, while it waits: asks at once
      const a = this.away;
      if (a.held) { a.held = false; a.since = Date.now(); }
      a.tries = 0;
      if (a.state === 'gone') a.state = 'off';
      this.awaySay();
      this.awayAsk();
      return;
    }
    if (v.paused) { const p = v.play(); if (p && p.catch) p.catch(() => {}); }
    else v.pause();
  },
  skip(sec) { this.seekTo(this.where() + sec); },
  seekTo(t) {
    const len = this.len();
    t = Math.max(0, len ? Math.min(len - 1, t) : t);
    if (this.away) { this.away.at = t; this.away.moved = true; this.tick(); return; }   // it carries on from there once it is back
    try { this.v.currentTime = t; } catch (e) { return; }
    this.tick();
  },
  next() {
    if (!this.o) return;
    this.hideUpNext();
    this.note('Next episode…');
    Next.go({ id: Date.now(), file: this.o.file || '', title: this.o.title || '', link: this.o.link || '' });
  },
  finished() {
    if (this.away) return;
    // a stream that breaks off "ends" too (and the browser then calls that its length): only the real end counts
    if (this.cutShort()) { this.lost('This copy stops here. Go back and pick another source.'); return; }
    this.ended = true;
    this.report(true);
    // the sleep timer: this ending is where the evening stops
    const sleeping = this.sleepEnd || (this.sleepAt && this.sleepAt - Date.now() < 20000);
    if (sleeping) { this.sleepEnd = false; this.sleepAt = 0; }
    if (this.isEpisode() && this.auto() && !sleeping) this.countdown();
    else setTimeout(() => { if (this.ended) this.close(); }, 1500);
  },

  auto() { return Store.get('wave.tvAutoplay', true) !== false; },
  setAuto(on) { Store.set('wave.tvAutoplay', !!on); this.drawAuto(); },
  drawAuto() { this.autoBtn.classList.toggle('yes', this.auto()); },

  countdown() {
    let n = 10;
    this.upNext.hidden = false;
    const draw = () => { this.upNext.innerHTML = ''; this.upNext.append(h('div.tvp-un1', null, 'Next episode in ' + n), h('div.tvp-un2', null, 'OK: start now   ·   Back: stop')); };
    draw();
    clearInterval(this.unT);
    this.unT = setInterval(() => {
      if (--n <= 0) { this.hideUpNext(); this.ended = false; this.next(); return; }
      draw();
    }, 1000);
  },
  hideUpNext() { clearInterval(this.unT); if (this.upNext) this.upNext.hidden = true; },

  drawSkip(t) {
    const s = this.o && this.o.skips;
    const seg = s && ['recap', 'intro'].map(k => s[k] && t >= s[k][0] && t < s[k][1] - 2 ? [k, s[k]] : null).find(Boolean);
    this.skipSeg = seg ? seg[1] : null;
    this.skipEl.hidden = !seg;
    if (seg) this.skipEl.textContent = 'OK: Skip ' + (seg[0] === 'recap' ? 'recap' : 'intro');
  },
  skipIntro() { if (this.skipSeg) this.seekTo(this.skipSeg[1]); },

  // ------------------------------------------------------------------ more: speed and a sleep timer

  SPEEDS: [0.5, 0.75, 1, 1.25, 1.5, 2],
  rate: 1, sleepAt: 0, sleepEnd: false,

  moreMenu() {
    this.openMenu('More', [
      { label: 'Speed  ·  ' + (this.rate === 1 ? 'normal' : this.rate + '×'), pick: () => this.speedMenu() },
      { label: 'Sleep timer  ·  ' + this.sleepWords(), pick: () => this.sleepMenu() }]);
  },
  speedMenu() {
    this.openMenu('Speed', this.SPEEDS.map(s => ({ label: s === 1 ? 'Normal' : s + '×', on: s === this.rate, pick: () => this.setRate(s) })));
  },
  /** Faster or slower; the TV keeps voices at their own pitch. Not every TV plays at every speed: it says so. */
  setRate(s) {
    const v = this.v;
    this.rate = s;
    try { v.playbackRate = s; } catch (e) { /* said below */ }
    setTimeout(() => {
      if (!this.o) return;
      if (Math.abs((v.playbackRate || 1) - s) > 0.01) { this.rate = 1; try { v.playbackRate = 1; } catch (e) { /* as it was */ } this.note('This TV can\'t play at ' + s + '×.', true); }
      else this.note(s === 1 ? 'Normal speed' : 'Speed ' + s + '×');
    }, 400);
  },
  sleepWords() {
    if (this.sleepEnd) return 'when this ends';
    if (!this.sleepAt) return 'off';
    const left = this.sleepAt - Date.now();
    return left <= 60000 ? 'under a minute' : Math.ceil(left / 60000) + ' min left';
  },
  sleepMenu() {
    const off = !this.sleepAt && !this.sleepEnd;
    this.openMenu('Sleep timer', [{ label: 'Off', on: off, pick: () => this.setSleep(0, false) }]
      .concat([15, 30, 45, 60, 90].map(m => ({ label: m + ' minutes', pick: () => this.setSleep(m, false) })))
      .concat([{ label: 'When this video ends', on: this.sleepEnd, pick: () => this.setSleep(0, true) }]));
  },
  setSleep(min, atEnd) {
    this.sleepEnd = !!atEnd;
    this.sleepAt = min > 0 ? Date.now() + min * 60000 : 0;
    this.sleepWarned = false;
    this.note(atEnd ? 'Pausing when this video ends' : min > 0 ? 'Pausing in ' + min + ' minutes' : 'Sleep timer off');
  },
  /** Every few seconds: the timer's minute of warning, then a pause that keeps your place. */
  sleepCheck() {
    if (!this.sleepAt || !this.o) return;
    if (this.away && !this.away.held && this.sleepAt <= Date.now()) { this.awayNext(); return; }
    const left = this.sleepAt - Date.now();
    if (left <= 0) {
      this.sleepAt = 0;
      this.sleepWarned = false;
      if (!this.v.paused) this.v.pause();
      this.progress(true);
      this.note('Sleep timer: paused. Your place is kept.');
    } else if (left <= 60000 && !this.sleepWarned) { this.sleepWarned = true; this.note('Pausing in a minute'); }
  },

  // ------------------------------------------------------------------ audio

  tracks() { const a = this.v.audioTracks; return a && a.length ? [...Array(a.length).keys()].map(i => a[i]) : []; },
  drawAudio() { this.audioBtn.hidden = this.tracks().length < 2; },
  audioMenu() {
    const t = this.tracks();
    if (t.length < 2) { this.note('This video has one sound track.'); return; }
    this.openMenu('Audio', t.map((x, i) => ({ label: trackName(x, i), on: x.enabled, pick: () => { t.forEach((y, j) => { y.enabled = j === i; }); this.sound = i; } })));
  },

  // ------------------------------------------------------------------ subtitles

  /** The ones inside the file, when the TV shows them to the page. */
  watchTextTracks() {
    const tt = this.v.textTracks;
    if (!tt) return;
    for (let i = 0; i < tt.length; i++) tt[i].mode = 'disabled';
  },
  inFile() {
    const tt = this.v.textTracks, out = [];
    if (tt) for (let i = 0; i < tt.length; i++) if (/subtitles|captions/.test(tt[i].kind) || !tt[i].kind) out.push(tt[i]);
    return out;
  },
  subMenu() {
    const items = [{ label: 'Off', on: !this.subOn, pick: () => this.setSub(null) }];
    this.inFile().forEach((t, i) => items.push({ label: trackName(t, i) + '  ·  in the file', on: this.subOn === t, pick: () => this.setSub(t) }));
    (this.subs || []).forEach(s => items.push({ label: s.l + (s.r ? '  ·  ' + s.r : ''), on: this.subOn === s, pick: () => this.setSub(s) }));
    if (items.length === 1) items.push({ label: this.subs ? 'No subtitles found for this one' : 'Still looking for subtitles…', on: false, pick: () => {} });
    this.openMenu('Subtitles', items);
  },
  autoSubs() {
    const want = Store.get('wave.tvSubLang', '');
    if (!want || this.subOn) return;
    const s = (this.subs || []).find(x => x.c === want);
    if (s) this.setSub(s, true);
  },
  async setSub(s, quiet) {
    this.inFile().forEach(t => { t.mode = 'disabled'; t.oncuechange = null; });
    this.cues = null;
    this.subOn = s;
    this.subEl.textContent = '';
    if (!s) { Store.set('wave.tvSubLang', ''); return; }
    if (s.mode !== undefined) {   // a track in the file: the TV reads it, the page shows it
      s.mode = 'hidden';
      s.oncuechange = () => { const c = s.activeCues; this.subEl.textContent = c && c.length ? [...Array(c.length).keys()].map(i => c[i].text).join('\n').replace(/<[^>]+>/g, '') : ''; };
      return;
    }
    Store.set('wave.tvSubLang', s.c);
    try {
      const r = await Host.http(s.u, { once: true, wait: 20000 });
      if (!r.ok) throw new Error('answer ' + r.status);
      const text = new TextDecoder('utf-8').decode(await r.arrayBuffer());
      if (this.subOn !== s) return;
      this.cues = parseSubs(text);
      if (!quiet) this.note(s.l + ' subtitles on');
      this.drawSub(this.v.currentTime || 0);
    } catch (e) {
      if (this.subOn === s) { this.subOn = null; this.note('Couldn\'t get those subtitles. Try another.', true); }
    }
  },
  drawSub(t) {
    if (!this.cues) return;
    let lo = 0, hi = this.cues.length - 1, hit = null;
    while (lo <= hi) {
      const m = (lo + hi) >> 1, c = this.cues[m];
      if (t < c.a) hi = m - 1; else if (t >= c.b) lo = m + 1; else { hit = c; break; }
    }
    const text = hit ? hit.t : '';
    if (this.subEl.textContent !== text) this.subEl.textContent = text;
  },

  // ------------------------------------------------------------------ lists (audio, subtitles)

  openMenu(title, items) {
    this.menu = { items, at: Math.max(0, items.findIndex(x => x.on)) };
    this.menuEl.hidden = false;
    this.menuTitle = title;
    this.drawMenu();
    clearTimeout(this.osdT);
  },
  drawMenu() {
    const m = this.menu;
    this.menuEl.innerHTML = '';
    this.menuEl.append(h('div.tvp-mt', null, this.menuTitle));
    const list = h('div.tvp-ml');
    m.items.forEach((x, i) => list.append(h('button.tvp-mi' + (i === m.at ? '.at' : '') + (x.on ? '.yes' : ''), { type: 'button', onclick: ev => { ev.stopPropagation(); m.at = i; this.menuOk(); } }, x.label)));
    this.menuEl.append(list);
    const at = list.children[m.at];
    if (at) at.scrollIntoView({ block: 'nearest' });
  },
  menuOk() { const m = this.menu, x = m && m.items[m.at]; this.closeMenu(); if (x) x.pick(); this.showOsd(); },
  closeMenu() { this.menu = null; if (this.menuEl) this.menuEl.hidden = true; },

  // ------------------------------------------------------------------ the remote

  key(e) {
    if (!this.el || this.el.hidden) return;
    const k = e.keyCode;
    const name = { 37: 'left', 38: 'up', 39: 'right', 40: 'down', 13: 'ok', 461: 'back', 27: 'back', 8: 'back',
      415: 'play', 19: 'pause', 413: 'stop', 417: 'ff', 412: 'rw', 179: 'toggle', 32: 'ok' }[k] || ({ MediaPlayPause: 'toggle', MediaPlay: 'play', MediaPause: 'pause', MediaStop: 'stop', MediaFastForward: 'ff', MediaRewind: 'rw', GoBack: 'back' })[e.key];
    if (!name) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const hold = e.repeat ? (this.holdN = (this.holdN || 0) + 1) : (this.holdN = 0);
    const step = hold > 12 ? 60 : hold > 4 ? 30 : 10;

    if (name === 'play') { if (this.v.paused) this.toggle(); this.showOsd(); return; }
    if (name === 'pause') { if (!this.v.paused) this.toggle(); return; }
    if (name === 'toggle') { this.toggle(); this.showOsd(); return; }
    if (name === 'stop') { this.close(); return; }
    if (name === 'ff') { this.skip(30); this.showOsd(); return; }
    if (name === 'rw') { this.skip(-10); this.showOsd(); return; }

    if (!this.upNext.hidden) {
      if (name === 'ok') { this.hideUpNext(); this.ended = false; this.next(); }
      else if (name === 'back') { this.hideUpNext(); this.close(); }
      return;
    }
    if (!this.resumeBox.hidden) {
      if (name === 'left' || name === 'right') { this.resumePick = name === 'left' ? 0 : 1; this.drawResume(); }
      else if (name === 'ok') this.answerResume(this.resumePick === 0);
      else if (name === 'back') { this.resumeBox.hidden = true; this.close(); }
      return;
    }
    if (this.menu) {
      const m = this.menu;
      if (name === 'up') { m.at = Math.max(0, m.at - 1); this.drawMenu(); }
      else if (name === 'down') { m.at = Math.min(m.items.length - 1, m.at + 1); this.drawMenu(); }
      else if (name === 'ok') this.menuOk();
      else if (name === 'back') { this.closeMenu(); this.showOsd(); }
      return;
    }
    if (name === 'back') {
      if (this.osdOn() && !this.v.paused) this.hideOsd();
      else this.close();
      return;
    }
    if (!this.osdOn()) {
      if (name === 'ok' && !this.skipEl.hidden) { this.skipIntro(); return; }
      if (name === 'left') { this.skip(-step); this.flash(); return; }
      if (name === 'right') { this.skip(step); this.flash(); return; }
      this.pick = -1;
      this.showOsd();
      return;
    }
    if (this.pick === -1) {
      if (name === 'left') this.skip(-step);
      else if (name === 'right') this.skip(step);
      else if (name === 'ok') this.toggle();
      else if (name === 'down') { this.pick = this.shown()[1] != null ? 1 : 0; }
      this.showOsd();
      return;
    }
    if (name === 'left') this.along(-1);
    else if (name === 'right') this.along(1);
    else if (name === 'up') this.pick = -1;
    else if (name === 'ok') this.btns[this.pick].click();
    this.showOsd();
  },

  /** A skip with the controls hidden: the time bar shows for a moment. */
  flash() { this.pick = -1; this.showOsd(); }
};

function trackName(t, i) {
  const lang = t.language && (OnlineSubs.LANGS[t.language] || t.language.toUpperCase());
  return t.label && t.label !== t.language ? t.label + (lang ? ' (' + lang + ')' : '') : lang || 'Track ' + (i + 1);
}

/** SRT or WebVTT -> [{a, b, t}] sorted by start, in seconds. */
function parseSubs(text) {
  const out = [];
  const time = s => { const m = /(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/.exec(s); return m ? (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4].padEnd(3, '0')) / 1000 : null; };
  String(text).replace(/\r/g, '').split(/\n\s*\n/).forEach(block => {
    const lines = block.split('\n').filter(l => l.trim() !== '');
    const i = lines.findIndex(l => l.indexOf('-->') >= 0);
    if (i < 0) return;
    const [x, y] = lines[i].split('-->');
    const a = time(x), b = time(y);
    if (a == null || b == null) return;
    const t = lines.slice(i + 1).join('\n').replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '').trim();
    if (t) out.push({ a, b, t });
  });
  return out.sort((p, q) => p.a - q.a);
}

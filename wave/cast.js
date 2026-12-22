'use strict';
/* Play on TV (loaded after app.js). Samsung, LG, Sony, Philips and most other smart TVs play a video another device
   on the same Wi-Fi hands them (DLNA). The TV button in the top corner finds them; once one is picked, Play sends
   films, episodes and downloads there instead of this device's player, and a small bar works the TV. The app (PC:
   Cast.cs, phone: Cast.java) finds the TVs, serves them the video and talks to them. */

const Cast = {
  to: null,          // the TV picked: {id, name}; null = this device
  tvs: [],
  timer: 0,

  available() { return Host.kind === 'pc' || !!(Host.android && Host.android.cast); },
  async call(cmd, params) {
    if (Host.kind === 'pc') return Host.pc('cast/' + cmd, params);
    // the phone's calls wait on the network: off the page's thread, the answer comes back by id
    return new Promise((ok, bad) => {
      const id = 'c' + Math.random().toString(36).slice(2);
      (this.waiting = this.waiting || {})[id] = { ok, bad };
      Host.android.cast(cmd, JSON.stringify(params || {}), id);
    });
  },
  /** The phone's answer (Cast.java). */
  answer(id, json) {
    const w = this.waiting && this.waiting[id];
    if (!w) return;
    delete this.waiting[id];
    let r;
    try { r = JSON.parse(json || '{}'); } catch (e) { r = { ok: false, error: 'Something went wrong.' }; }
    if (r.ok === false) w.bad(new Error(r.error || 'Something went wrong.')); else w.ok(r);
  },

  here() { return Host.kind === 'pc' ? 'This PC' : 'This phone'; },

  init() {
    if (!this.available()) return;
    const corner = $('#corner');
    if (!corner) return;
    this.btn = h('button.f', { id: 'castbtn', type: 'button', onclick: () => this.pick().catch(fail) });
    corner.insertBefore(this.btn, $('#full'));
    this.bar = h('div', { id: 'castbar', hidden: true });
    document.body.append(this.bar);
    this.drawBtn();
    this.hook();
  },
  drawBtn() {
    if (!this.btn) return;
    this.btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/></svg>';
    if (this.to) this.btn.append(h('span', null, this.to.name));
    this.btn.classList.toggle('on', !!this.to);
    this.btn.title = this.to ? 'Playing on ' + this.to.name + '. Click to change' : 'Play on a TV';
    this.btn.setAttribute('aria-label', this.btn.title);
  },

  /** Where Play goes: this device, or a TV found on the network. */
  async pick() {
    let list, look;
    const draw = (box, searching, err) => {
      list.innerHTML = '';
      list.append(h('button.item.f' + (!this.to ? '.on' : ''), { type: 'button', onclick: () => box(null) }, h('div.name', null, this.here()), h('div.dimtext', null, 'RD Wave\'s own player')));
      for (const t of this.tvs) list.append(h('button.item.f' + (this.to && this.to.id === t.id ? '.on' : ''), { type: 'button', onclick: () => box(t) }, h('div.name', null, t.name), t.model ? h('div.dimtext', null, t.model) : null));
      if (searching) list.append(h('div.cast-looking', null, h('span.spinner'), 'Looking for TVs on this network…'));
      else if (!this.tvs.length) list.append(h('p.dimtext.cast-none', null, err || 'No TV answered. It has to be on, on the same Wi-Fi as this ' + (Host.kind === 'pc' ? 'PC' : 'phone') + ', with screen sharing / DLNA allowed in its settings (Samsung: "Connected devices" access; LG: "Device connection" or Screen Share).'));
    };
    const search = async box => {
      look.disabled = true;
      draw(box, true);
      try { const r = await this.call('find'); this.tvs = r.tvs || []; draw(box, false); }
      catch (e) { draw(box, false, e.message); }
      look.disabled = false;
    };
    const chosen = await modal(done => {
      list = h('div.pick.cast-pick');
      look = h('button.btn.quiet.f', { type: 'button', onclick: () => search(done) }, 'Look again');
      setTimeout(() => search(done), 0);
      return h('div.box.panel', null, h('h2', null, 'Play on'),
        h('p.dimtext', null, 'Pick a TV and RD Wave sends what you play to it: films, episodes and downloads. Subtitles stay with RD Wave\'s own player.'),
        list, h('div.acts', null, look, btn('quiet', null, 'Close', () => done(undefined))));
    });
    if (chosen === undefined) return;
    this.to = chosen ? { id: chosen.id, name: chosen.name } : null;
    this.drawBtn();
    toast(this.to ? 'Play sends to ' + this.to.name + ' now.' : 'Play uses ' + this.here().toLowerCase() + ' again.');
  },

  /** Sends one to the TV: {url} a link, {path} a file on the PC, {download} one of the phone's downloads. */
  async send(what) {
    if (!this.to) return false;
    Music.holdForVideo();
    toast('Sending it to ' + this.to.name + '…');
    await this.call('play', Object.assign({ tv: this.to.id, title: what.title || '', name: what.name || '', start: what.start || 0 }, what.url ? { url: what.url } : what.path ? { path: what.path } : { download: what.download }));
    this.show(what.title || what.name || '');
    return true;
  },

  // ---------------------------------------------------------------- the bar while the TV plays

  show(title) {
    this.title = title;
    this.bar.hidden = false;
    this.bar.innerHTML = '';
    this.timeEl = h('span.cast-time', null, 'Starting…');
    const b = (ic, label, fn, text) => h('button.f.cast-b', { type: 'button', title: label, 'aria-label': label, onclick: () => fn().catch(fail), html: text ? '<span class="cast-n">' + text + '</span>' : icon(ic) });
    this.playBtn = b('pause', 'Pause', () => this.toggle());
    this.bar.append(
      h('div.cast-what', null, h('div.cast-on', null, 'On ' + this.to.name), h('div.cast-title', null, title)),
      this.timeEl,
      b(null, 'Back 10 seconds', () => this.skip(-10), '−10'), this.playBtn, b(null, 'Forward 30 seconds', () => this.skip(30), '+30'),
      h('button.btn.quiet.f', { type: 'button', onclick: () => this.stop().catch(fail) }, 'Stop'));
    clearInterval(this.timer);
    this.timer = setInterval(() => this.poll(), 2000);
    this.poll();
  },
  async poll() {
    let s;
    try { s = await this.call('state'); } catch (e) { return; }
    if (!s.on) { this.hide(); return; }
    this.st = s;
    const playing = s.state === 'PLAYING' || s.state === 'TRANSITIONING';
    this.playBtn.innerHTML = icon(playing ? 'pause' : 'play');
    this.playBtn.title = playing ? 'Pause' : 'Play';
    this.timeEl.textContent = s.state === 'UNREACHABLE' ? 'The TV isn\'t answering' : s.len ? clock(s.t) + ' / ' + clock(s.len) : s.state === 'STOPPED' ? 'Stopped' : 'Starting…';
  },
  async toggle() {
    const playing = this.st && (this.st.state === 'PLAYING' || this.st.state === 'TRANSITIONING');
    await this.call('cmd', { cmd: playing ? 'pause' : 'play' });
    setTimeout(() => this.poll(), 400);
  },
  async skip(sec) {
    const t = Math.max(0, ((this.st && this.st.t) || 0) + sec);
    await this.call('cmd', { cmd: 'seek', t });
    if (this.st) this.st.t = t;
    setTimeout(() => this.poll(), 700);
  },
  async stop() {
    await this.call('cmd', { cmd: 'stop' });
    this.hide();
  },
  hide() {
    clearInterval(this.timer);
    this.bar.hidden = true;
  },

  /** Play goes to the TV while one is picked (the room's player stays this device's). */
  hook() {
    const play = Player.play, stream = Player.stream, act = Downloads.act;
    Player.play = async function (file, title, ctx) {
      if (!Cast.to) return play.apply(this, arguments);
      const u = await RD.call('POST', '/unrestrict/link', { link: file.link });
      Next.remember(file, title, ctx, 'stream');
      return Cast.send({ url: u.download, title: title || u.filename || file.name, name: u.filename || file.name, start: Stremio.resumeFor(ctx) || 0 });
    };
    Player.stream = async function (url, title, ctx, file) {
      if (!Cast.to) return stream.apply(this, arguments);
      return Cast.send({ url, title: title || file, name: file || '', start: Stremio.resumeFor(ctx) || 0 });
    };
    Downloads.act = async function (what, it) {
      if (what !== 'play' || !Cast.to) return act.apply(this, arguments);
      return Cast.send(Host.kind === 'pc' ? { path: it.path, title: it.title || it.name, name: it.name } : { download: it.id, title: it.title || it.name, name: it.name });
    };
  }
};

Cast.init();

'use strict';
/* "Report a problem": what went wrong in the user's words, a line about this device, a few settings and the newest part
   of RD Wave's log, with keys, tokens, links, addresses, e-mails and the user's name taken out. Nothing leaves without
   the user reading it first: they can change any of it, then send it to the developer, open it on GitHub, or save it / share it with an app. */

const Report = {
  repo: 'https://github.com/X2NON/rd-wave',
  // reports sent from the app go to the developer's inbox through Web3Forms: this key names that inbox
  // without saying what it is (the address itself is in no file and no build)
  sendKey: CFG.reportKey || '',
  sendUrl: CFG.reportUrl || 'https://api.web3forms.com/submit',
  can() { return Host.kind === 'pc' || (Host.kind === 'android' && Host.android && !!Host.android.report); },

  /** Everything the page keeps that is private: the exact values are taken out of the log wherever they appear. */
  secrets() {
    const out = new Set();
    const walk = v => {
      if (typeof v === 'string') { if (v.length >= 8) out.add(v); if (/^https?:\/\//i.test(v)) { try { const u = new URL(v); u.pathname.split('/').forEach(p => { if (p.length >= 12) out.add(decodeURIComponent(p)); }); } catch (e) { /* not a link */ } } }
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') Object.keys(v).forEach(k => walk(v[k]));
    };
    ['rd.auth', 'stremio.auth', 'wave.addons', 'wave.claudeKey', 'wave.geminiKey'].forEach(k => walk(Store.get(k, null)));
    if (typeof Room !== 'undefined' && Room.s && Room.s.code) out.add(Room.s.code);
    return [...out].sort((a, b) => b.length - a.length);
  },

  /** Takes private things out of a text. names: false also takes out file paths and names of videos. */
  clean(text, names, secrets) {
    let t = String(text || '');
    for (const s of secrets || []) if (s && t.includes(s)) t = t.split(s).join('[hidden]');
    t = t
      .replace(/\bmagnet:\?[^\s"'<>]+/gi, 'magnet:[link]')
      .replace(/\b((?:https?|wss?|ftp):\/\/)(?:[^\s/@"'<>]*@)?([^\s/?#"'<>)\]]+)([^\s"'<>)\]]*)/gi, (m, sch, host, rest) => sch + host + (rest && rest !== '/' ? '/[…]' : ''))
      .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, '$1 [hidden]')
      .replace(/\b(api[_-]?key|apikey|key|token|access[_-]?token|refresh[_-]?token|secret|password|passwd|auth|code|client[_-]?id|client[_-]?secret)(["']?\s*[=:]\s*["']?)[^\s"'&,;]{4,}/gi, '$1$2[hidden]')
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[e-mail]')
      .replace(/\b([A-Za-z]:[\\/](?:Users|Documents and Settings)[\\/])[^\\/\r\n"'<>|:]+/gi, '$1[user]')
      .replace(/(\/(?:home|Users)\/)[^/\s"'<>]+/g, '$1[user]')
      // keys and tokens: long runs of letters and digits (a release name's short words joined by dots or dashes stay)
      .replace(/[A-Za-z0-9_-]{20,}/g, w => (/^[0-9a-f]{32,}$/i.test(w) || w.split(/[_-]/).some(p => p.length >= 18 && /\d/.test(p) && /[A-Za-z]/.test(p))) ? '[hidden]' : w)
      // addresses on the internet (this PC's own 127.x and 0.0.0.0 stay; version numbers aren't addresses)
      .replace(/(^|[^\w.])((?:\d{1,3}\.){3}\d{1,3})(?![\w.])/g, (m, pre, ip, off, all) => {
        const before = all.slice(Math.max(0, off - 12), off + pre.length);
        if (/(?:\bv|version |WebView2? |VLC |Android |build )$/i.test(before)) return m;
        if (ip.split('.').some(o => +o > 255)) return m;
        return pre + (/^(127\.|0\.0\.0\.0$)/.test(ip) ? ip : /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) ? '[home address]' : '[address]');
      })
      .replace(/\[?\b(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}\b\]?/gi, w => (/[a-f]/i.test(w) || w.includes('::')) && w.replace(/[^:]/g, '').length >= 2 && !/^\d{1,2}:\d{2}(:\d{2})?$/.test(w) ? '[address]' : w);
    if (!names) {
      const ext = '(?:mkv|mp4|m4v|avi|mov|webm|ts|m2ts|wmv|flv|mpg|mpeg|iso|srt|ass|ssa|vtt|sub|idx|torrent|part|aria2|nfo)';
      t = t
        .replace(new RegExp('(?:(?<![A-Za-z])[A-Za-z]:[\\\\/](?!/)|\\\\\\\\|/(?:storage|sdcard|data|mnt)/)[^\\r\\n"<>|]*?\\.(' + ext + ')\\b', 'gi'), '[file].$1')
        .replace(new RegExp('[^\\s\\\\/:"<>|]+\\.(' + ext + ')\\b', 'gi'), '[file].$1');
    }
    return t;
  },

  settingsLine() {
    const out = [];
    for (const k of Object.keys(Settings).sort()) {
      const v = Settings[k];
      if (typeof v === 'boolean') out.push(k + '=' + (v ? 'on' : 'off'));
      else if (typeof v === 'number') out.push(k + '=' + v);
      else if (typeof v === 'string' && v.length <= 16 && /^[\w.-]*$/.test(v)) out.push(k + '=' + v);
    }
    out.push('player=' + Store.get('wave.player', 'builtin'));
    return out.join(', ');
  },

  pageLine() {
    const p = [Host.kind, innerWidth + '×' + innerHeight + ' @' + (Math.round(devicePixelRatio * 100) / 100) + 'x', navigator.onLine ? 'online' : 'offline'];
    if (typeof Room !== 'undefined' && Room.s) p.push('in a room as ' + (Room.s.host ? 'host' : 'guest') + ' with ' + Room.members() + ' people');
    if (typeof Voice !== 'undefined' && Voice.on) p.push('in voice (' + Voice.mode() + ')');
    if (typeof Room !== 'undefined' && Room.s && Host.kind !== 'web') p.push(Room.s.video ? 'room video set' : 'no room video yet');
    return p.join(' · ');
  },

  async gather() {
    if (Host.kind === 'pc') return Host.pc('report');
    return JSON.parse(Host.android.report());
  },

  /** The whole report, cleaned, as the user will see it. */
  build(raw, what, names) {
    const sec = this.secrets();
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const off = -now.getTimezoneOffset();
    const when = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes()) +
      ' (UTC' + (off >= 0 ? '+' : '-') + Math.floor(Math.abs(off) / 60) + (Math.abs(off) % 60 ? ':' + pad(Math.abs(off) % 60) : '') + ')';
    const log = this.clean(String(raw.log || '').replace(/\r/g, '').replace(/\x1b\[[0-9;]*m/g, '').trimEnd(), names, sec);
    return {
      head: ['RD Wave problem report · ' + when, '',
        'WHAT HAPPENED', (what || '').trim() || '(not described)', '',
        'THIS DEVICE', this.clean(raw.system || '', true, sec), this.clean(this.pageLine(), true, sec), '',
        'SETTINGS', this.settingsLine(), ''].join('\n'),
      log
    };
  },

  text(r) { return r.head + '\nLOG (newest at the bottom; keys, links, addresses' + ' and names taken out)\n' + r.log + '\n'; },

  fileName() {
    const d = new Date(), pad = n => String(n).padStart(2, '0');
    return 'RD Wave report ' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + pad(d.getMinutes()) + '.txt';
  },

  /** A new GitHub issue with as much as fits in a link: the words, the device and the newest log lines. */
  issueUrl(r, what) {
    const first = ((what || '').trim().split('\n')[0] || 'Something went wrong').slice(0, 70);
    const title = 'Report: ' + first;
    const lines = r.log.split('\n');
    const body = n => r.head.replace(/^WHAT HAPPENED/m, '### What happened').replace(/^THIS DEVICE/m, '### This device').replace(/^SETTINGS/m, '### Settings') +
      '\n### Log (newest ' + n + ' lines)\n```\n' + lines.slice(-n).join('\n') + '\n```\n' +
      (n < lines.length ? '\n_The whole log is in the saved report file: drag it into this box to attach it._\n' : '');
    let n = Math.min(lines.length, 400);
    const url = k => this.repo + '/issues/new?title=' + encodeURIComponent(title) + '&body=' + encodeURIComponent(body(k));
    while (n > 0 && url(n).length > 7600) n = Math.max(0, n - Math.max(5, Math.ceil(n * 0.15)));
    return url(n);
  },

  /** Sends the report to the developer's inbox (privately; nobody else sees it). reply: an address to answer, if given. */
  async send(text, what, reply) {
    if (!this.sendKey) throw new Error('Sending isn\'t set up in this RD Wave. Save the report instead.');
    const max = 60000;   // the newest part of the log, if it's very long
    const body = text.length > max ? text.slice(0, text.indexOf('\nLOG (') + 1 || 2000) + '\n[… older log lines left out …]\n' + text.slice(-(max - 4000)) : text;
    const first = ((what || '').trim().split('\n')[0] || 'Something went wrong').slice(0, 70);
    const data = { access_key: this.sendKey, subject: 'RD Wave report: ' + first, from_name: 'RD Wave ' + (CFG.version || '') + (Host.kind === 'android' ? ' (Android)' : ' (PC)'), message: body, botcheck: '' };
    if (reply && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(reply.trim())) data.email = reply.trim();
    let r;
    try { r = await fetch(this.sendUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(data) }); }
    catch (e) { throw new Error('Couldn\'t reach the report service. Check the internet, or save the report and send it yourself.'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.success === false) throw new Error('The report service said no' + (j.message ? ': ' + String(j.message).slice(0, 120) : ' (' + r.status + ')') + '. Save the report and send it yourself instead.');
    return true;
  },

  async save(text, show) {
    if (Host.kind === 'android') { Host.android.shareReport(this.fileName(), text); return null; }
    const r = await fetch('/pc/report/save?k=' + encodeURIComponent(Host.key) + '&show=' + (show ? 1 : 0), { method: 'POST', body: new Blob([text], { type: 'text/plain;charset=utf-8' }) });
    const j = await r.json().catch(() => ({ ok: false, error: 'RD Wave didn\'t answer (' + r.status + ').' }));
    if (j.ok === false) throw new Error(j.error || 'Couldn\'t save it.');
    return j.name;
  },

  /** The window where the user describes it, reads what goes, and sends it. */
  async open() {
    let raw;
    try { raw = await this.gather(); } catch (e) { toast('Couldn\'t read RD Wave\'s log: ' + e.message, true); return; }
    const phone = Host.kind === 'android';
    await modal(done => {
      const what = h('textarea.field.f.rp-what', { rows: 4, maxlength: 4000, placeholder: 'What were you doing, what went wrong, and what did you expect? For example: "In a room as a guest, pressing Next in the player did nothing."' });
      const names = h('input', { type: 'checkbox' });
      const prev = h('textarea.field.rp-prev', { spellcheck: false, wrap: 'off', 'aria-label': 'The report, as it will be sent' });
      const size = h('span.faint.rp-size');
      const note = h('div.faint.rp-note');
      let edited = false, report = null;
      const redo = () => {
        report = this.build(raw, what.value, names.checked);
        if (!edited) prev.value = this.text(report);
        size.textContent = Math.max(1, Math.round(new Blob([prev.value]).size / 1024)) + ' KB · ' + prev.value.split('\n').length + ' lines';
      };
      what.addEventListener('input', () => { if (!edited) redo(); });
      names.addEventListener('change', () => { edited = false; redo(); });
      prev.addEventListener('input', () => { edited = true; size.textContent = Math.max(1, Math.round(new Blob([prev.value]).size / 1024)) + ' KB · changed by you'; });
      redo();
      const current = () => {
        if (!edited) return { text: this.text(report), r: report };
        const v = prev.value, at = v.indexOf('\nLOG (');
        const head = at >= 0 ? v.slice(0, at + 1) : v, log = at >= 0 ? v.slice(v.indexOf('\n', at + 1) + 1) : '';
        return { text: v, r: { head, log: log.trimEnd() } };
      };
      const need = () => { if (what.value.trim().length >= 3) return true; what.focus(); note.textContent = 'Write a few words about what went wrong first.'; note.style.color = 'var(--bad)'; return false; };
      const reply = h('input.field.f.rp-reply', { type: 'email', maxlength: 120, placeholder: 'Your e-mail, if you\'d like an answer (optional)', autocomplete: 'email' });
      let sent = false;
      const send = this.sendKey ? btn('primary', 'upload', 'Send to the developer', async () => {
        if (!need() || sent) return;
        send.disabled = true;
        note.style.color = '';
        note.textContent = 'Sending…';
        try {
          await this.send(current().text, what.value, reply.value);
          sent = true;
          note.textContent = 'Sent. Thank you: the developer will read it' + (reply.value.trim() ? ' and can answer you by e-mail.' : '.');
          send.querySelector('span').textContent = 'Sent';
        } catch (e) { send.disabled = false; note.style.color = 'var(--bad)'; note.textContent = e.message; }
      }) : null;
      const gh = btn(this.sendKey ? 'quiet' : 'primary', 'link', 'Open on GitHub', async () => {
        if (!need()) return;
        const c = current();
        let saved = null;
        if (!phone) { try { saved = await this.save(c.text, true); } catch (e) { /* the issue still opens */ } }
        Host.openUrl(this.issueUrl(c.r, what.value));
        note.style.color = '';
        note.textContent = phone
          ? 'GitHub is opening in your browser with the report filled in. Check it and press Create. If the log there is cut short, come back and use Share report to send the whole file too.'
          : 'GitHub is opening in your browser with the report filled in. Check it and press Create.' + (saved ? ' The whole report is also in your Downloads folder as "' + saved + '": drag it into the issue to attach it.' : '');
      });
      const keep = btn('', phone ? 'upload' : 'down', phone ? 'Share report' : 'Save report', async () => {
        if (!need()) return;
        try {
          const name = await this.save(current().text, true);
          note.style.color = '';
          note.textContent = phone ? 'Pick the app to send it with: mail, a chat, Drive… Send it to whoever helps you with RD Wave.' : 'Saved in your Downloads folder as "' + name + '". Send it to whoever helps you with RD Wave.';
        } catch (e) { note.style.color = 'var(--bad)'; note.textContent = e.message; }
      });
      return h('div.box.panel.rp', null,
        h('h2', null, 'Report a problem'),
        h('p', null, 'Describe what went wrong. RD Wave adds this device, your settings and its recent log, with keys, tokens, links, addresses, e-mails and your user name taken out. Read it below and change anything before it goes.'),
        what,
        h('label.inline.rp-opt', null, names, h('span.dimtext', null, 'Include the names of files and videos (helps when the problem is with one video)')),
        h('details.rp-more', null, h('summary', null, 'What gets sent ', size), prev),
        note,
        this.sendKey ? reply : null,
        h('div.faint.rp-where', null, this.sendKey
          ? 'Send to the developer: it goes privately, only they read it. On GitHub everyone can read reports, and you need a free GitHub account.'
          : 'On GitHub everyone can read reports, and you need a free GitHub account. ' + (phone ? 'Sharing' : 'Saving') + ' it instead lets you send it privately.'),
        h('div.acts', null, btn('quiet', null, 'Close', () => done(null)), gh, keep, send));
    });
  },

  section() {
    return h('div.section', null, h('h3', null, 'Report a problem'),
      h('div.dimtext', null, 'Something not working? Describe it and RD Wave puts together a report with its recent log, private details taken out. You read it first, then ' + (Report.sendKey ? 'send it to the developer, ' : '') + 'open it on GitHub or ' + (Host.kind === 'android' ? 'share it with any app' : 'save it to send yourself') + '.'),
      h('div.inline', { style: { gap: '10px', marginTop: '12px' } }, btn('', 'flag', 'Report a problem', () => Report.open())));
  }
};

// The page's own errors go into RD Wave's log on the PC (the Android app catches them itself), so a report has them.
if (Host.kind === 'pc') {
  let told = 0, since = Date.now();
  const tell = text => {
    if (Date.now() - since > 60000) { told = 0; since = Date.now(); }
    if (++told > 15) return;
    Host.pc('log', { text: String(text).slice(0, 300) }).catch(() => null);
  };
  window.addEventListener('error', e => tell('error: ' + (e.message || e) + (e.filename ? ' (' + e.filename.replace(/^.*\//, '') + ':' + e.lineno + ')' : '')));
  window.addEventListener('unhandledrejection', e => { const r = e.reason; tell('unhandled: ' + (r && r.stack ? r.stack.split('\n').slice(0, 2).join(' ') : r)); });
}

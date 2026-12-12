// ================================================================== Pop quiz: Gemini asks about the film so far
//
// The host's RD Wave keeps notes while the room watches: the dialogue, read from the video file's own subtitles,
// and a small picture every minute or so. When the host starts a pop quiz, Gemini (with the host's own key) writes
// questions from those notes alone, up to where everyone is. Each question's proof is checked against the notes
// before anyone sees it. The video pauses for everyone, everyone answers on their own screen, then it plays on.

/** 75 -> "1:15", 3725 -> "1:02:05" */
function qzClock(s) {
  s = Math.max(0, Math.floor(s || 0));
  const hh = Math.floor(s / 3600), mm = Math.floor(s / 60) % 60, ss = s % 60;
  return (hh ? hh + ':' + String(mm).padStart(2, '0') : mm) + ':' + String(ss).padStart(2, '0');
}

const QUIZ_N = 5, QUIZ_SECS = 20, QUIZ_REVEAL = 7000, QUIZ_FRAME_EVERY = 60, QUIZ_FRAMES = 60;
const QUIZ_WAIT = 45;   // seconds to wait for the AI's answer, per model (Claude gets twice that: one model, no second try)

// ------------------------------------------------------------------ Gemini (the host's key; only the host's page calls it)

const Gemini = {
  label: 'Gemini',
  base() { return String((typeof CFG !== 'undefined' && CFG.geminiBase) || 'https://generativelanguage.googleapis.com').replace(/\/+$/, ''); },
  key() { return typeof Store !== 'undefined' ? String(Store.get('wave.geminiKey', '') || '').trim() : ''; },
  setKey(k) { if (k) Store.set('wave.geminiKey', k.trim()); else Store.del('wave.geminiKey'); this.list = null; },
  list: null, listAt: 0,

  /** One request, given up after ms (a stuck connection otherwise waits forever, and the quiz with it). */
  async call(path, body, ms) {
    ms = ms || 30000;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ms);
    const slow = () => Object.assign(new Error('Gemini didn\'t answer within ' + Math.round(ms / 1000) + ' seconds.'), { next: true, slow: true });
    let r, j = null;
    try {
      try {
        r = await fetch(this.base() + path, {
          method: body ? 'POST' : 'GET',
          headers: Object.assign({ 'x-goog-api-key': this.key() }, body ? { 'Content-Type': 'application/json' } : {}),
          body: body ? JSON.stringify(body) : undefined,
          signal: ctl.signal
        });
      } catch (e) {
        if (ctl.signal.aborted) throw slow();
        throw Object.assign(new Error('Couldn\'t reach Gemini. In mainland China it only works while your proxy (SakuraCat) is on.'), { net: true });
      }
      try { j = await r.json(); } catch (e) { if (ctl.signal.aborted) throw slow(); /* not JSON */ }
    } finally { clearTimeout(timer); }
    if (r.ok) return j || {};
    const msg = (j && j.error && j.error.message) || ('HTTP ' + r.status);
    const reason = JSON.stringify((j && j.error && j.error.details) || '') + ' ' + msg;
    if (r.status === 400 && /API_KEY_INVALID|API key not valid/i.test(reason) || r.status === 401 || (r.status === 403 && /key|permission|PERMISSION_DENIED/i.test(reason)))
      throw Object.assign(new Error('Gemini didn\'t accept that key. Check it in Settings.'), { key: true });
    if (r.status === 429) throw Object.assign(new Error('Gemini\'s free limit is used up for now. Try again in a minute.'), { next: true, busy: true });
    if (r.status === 503 || /high demand|overloaded|unavailable/i.test(msg)) throw Object.assign(new Error('Gemini is very busy right now. Try again in a minute.'), { next: true, busy: true });
    if (r.status === 404 || r.status >= 500 || (r.status === 400 && /model|not supported|not found/i.test(msg))) throw Object.assign(new Error('Gemini: ' + msg), { next: true });
    throw new Error('Gemini: ' + msg);
  },

  /** The models this key can use, best first: the newest Flash, then the newest Flash-Lite (Google renames them often). */
  async models() {
    if (this.list && Date.now() - this.listAt < 3600e3) return this.list;
    const all = [];
    let page = '';
    for (let i = 0; i < 5; i++) {
      const j = await this.call('/v1beta/models?pageSize=200' + (page ? '&pageToken=' + encodeURIComponent(page) : ''));
      (j.models || []).forEach(m => all.push(m));
      page = j.nextPageToken;
      if (!page) break;
    }
    const can = all.filter(m => (m.supportedGenerationMethods || []).includes('generateContent'));
    const ver = n => { const x = /gemini-(\d+(?:\.\d+)?)/.exec(n); return x ? parseFloat(x[1]) : 0; };
    const bad = /preview|exp|live|tts|audio|image|embed|vision|thinking|learnlm|gemma|aqa|nano|banana|omni|translate/i;
    const name = m => String(m.name || '').replace(/^models\//, '');
    const flash = can.filter(m => /^gemini-[\d.]+-flash(-lite)?(-\d{3})?$/.test(name(m)))
      .sort((a, b) => ver(name(b)) - ver(name(a)) || (/-lite/.test(name(a)) - /-lite/.test(name(b))));
    const other = can.filter(m => !flash.includes(m) && /^gemini/.test(name(m)) && !bad.test(name(m)))
      .sort((a, b) => /flash/.test(name(b)) - /flash/.test(name(a)) || ver(name(b)) - ver(name(a)));
    this.list = flash.concat(other).map(m => 'models/' + name(m)).slice(0, 6);
    this.listAt = Date.now();
    if (!this.list.length) throw new Error('This Gemini key can\'t use any model that reads pictures and writes text.');
    return this.list;
  },

  /**
   * One request, on the best model that takes it. Thinking is kept short (a quiz doesn't need long thought, and
   * long thought is what keeps everyone waiting). A model that doesn't answer in time is passed over once, for the next.
   * step(model) is told each model as it's asked.
   */
  async generate(body, step) {
    let last = null, slow = 0;
    const think = Object.assign({}, body, { generationConfig: Object.assign({}, body.generationConfig, { thinkingConfig: { thinkingBudget: 1024 } }) });
    for (const m of await this.models()) {
      try {
        if (step) step(m.replace(/^models\//, ''), null);
        let j;
        try { j = await this.call('/v1beta/' + m + ':generateContent', think, QUIZ_WAIT * 1000); }
        catch (e) {
          // a model that can't set its thinking: ask it without
          if (!/thinking/i.test(e.message)) throw e;
          j = await this.call('/v1beta/' + m + ':generateContent', body, QUIZ_WAIT * 1000);
        }
        const c = (j.candidates || [])[0];
        if (!c) throw new Error(j.promptFeedback && j.promptFeedback.blockReason ? 'Gemini wouldn\'t write this quiz (' + j.promptFeedback.blockReason.toLowerCase() + ').' : 'Gemini sent nothing back.');
        const text = ((c.content && c.content.parts) || []).map(p => p.text || '').join('');
        if (!text) throw new Error('Gemini stopped early (' + String(c.finishReason || 'no reason').toLowerCase() + ').');
        return { text, model: m.replace(/^models\//, '') };
      } catch (e) {
        last = e;
        if (step) step(m.replace(/^models\//, ''), e);
        if (!e.next) throw e;
        if (e.slow && ++slow >= 2) break;   // two models in a row too slow: it's the connection, not the model
      }
    }
    if (last && last.slow) throw new Error('Gemini didn\'t answer in time. Check your connection (in mainland China, that SakuraCat is on) and try again.');
    throw last || new Error('Gemini is busy. Try again in a minute.');
  },

  /** Settings' "Check key": a real but free request (the model list). */
  async check() { this.list = null; const l = await this.models(); return l[0].replace(/^models\//, ''); },

  /** One quiz: parts are {text} and {image: base64 JPEG}, in order. Returns {text, model}. */
  write(system, parts, step) {
    return this.generate({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: parts.map(p => p.image ? { inline_data: { mime_type: 'image/jpeg', data: p.image } } : { text: p.text }) }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0.5 }
    }, step);
  }
};

// ------------------------------------------------------------------ Claude (the host's own Anthropic API key; only the host's page calls it)

// The questions' shape, enforced by the API (structured outputs), so the answer always parses.
const QUIZ_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['questions'],
  properties: {
    questions: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['question', 'options', 'answer', 'source', 'at', 'evidence', 'explain'],
        properties: {
          question: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
          answer: { type: 'integer' },
          source: { type: 'string', enum: ['dialogue', 'frame'] },
          at: { type: 'string' },
          evidence: { type: 'string' },
          explain: { type: 'string' }
        }
      }
    }
  }
};

const Claude = {
  label: 'Claude',
  MODELS: [
    { id: 'claude-opus-5-5', name: 'Opus 5.5', note: 'best questions, about $0.05–0.20 a quiz' },
    { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', note: 'about half the price' },
    { id: 'claude-haiku-5-5', name: 'Haiku 5.5', note: 'fastest, about a cent a quiz' }
  ],
  key() { return typeof Store !== 'undefined' ? String(Store.get('wave.claudeKey', '') || '').trim() : ''; },
  setKey(k) { if (k) Store.set('wave.claudeKey', k.trim()); else Store.del('wave.claudeKey'); this.sdk = null; },
  model() { const m = Store.get('wave.claudeModel', ''); return this.MODELS.some(x => x.id === m) ? m : this.MODELS[0].id; },
  setModel(m) { Store.set('wave.claudeModel', m); },
  modelName(id) { const m = this.MODELS.find(x => x.id === id); return m ? 'Claude ' + m.name : id; },

  /** The official SDK (wave/vendor/anthropic-sdk.js). The key is the host's own, kept on this device, so calling from the page is fine. */
  client() {
    if (typeof Anthropic === 'undefined') throw new Error('Claude\'s toolkit didn\'t load. Restart RD Wave.');
    if (this.sdk && this.sdkKey === this.key()) return this.sdk;
    const opts = { apiKey: this.key(), dangerouslyAllowBrowser: true, maxRetries: 1, timeout: QUIZ_WAIT * 2000 };
    if (typeof CFG !== 'undefined' && CFG.claudeBase) opts.baseURL = CFG.claudeBase;   // test copies: a stand-in server
    this.sdk = new Anthropic(opts);
    this.sdkKey = this.key();
    return this.sdk;
  },

  /** What went wrong, in words for the quiz screen (typed SDK errors, most specific first). */
  explain(e) {
    const A = typeof Anthropic !== 'undefined' ? Anthropic : null;
    const said = (e && e.error && e.error.error && e.error.error.message) || (e && e.message) || String(e);
    if (!A) return e;
    if (e instanceof A.AuthenticationError) return Object.assign(new Error('Claude didn\'t accept that key. Check it in Settings.'), { key: true });
    if (e instanceof A.PermissionDeniedError) return new Error('This Claude key isn\'t allowed to do that: ' + said);
    if (e instanceof A.NotFoundError) return new Error(this.modelName(this.model()) + ' isn\'t available to this key. Pick another model in Settings.');
    if (e instanceof A.RateLimitError) return Object.assign(new Error('Claude is rate-limiting this key for now. Try again in a minute.'), { busy: true });
    if (e instanceof A.APIConnectionTimeoutError) return Object.assign(new Error('Claude didn\'t answer in time. Check your connection (in mainland China, that SakuraCat is on) and try again.'), { slow: true });
    if (e instanceof A.APIConnectionError) return Object.assign(new Error('Couldn\'t reach Claude. In mainland China it only works while your proxy (SakuraCat) is on.'), { net: true });
    if (e instanceof A.APIError && (e.status === 529 || e.status >= 500)) return Object.assign(new Error('Claude is very busy right now. Try again in a minute.'), { busy: true });
    if (e instanceof A.APIError) return new Error('Claude: ' + said);
    return e;
  },

  /** One quiz: parts are {text} and {image: base64 JPEG}, in order. Returns {text, model}. */
  async write(system, parts, step) {
    const model = this.model();
    const content = parts.map(p => p.image
      ? { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: p.image } }
      : { type: 'text', text: p.text });
    if (step) step(this.modelName(model), null);
    let msg;
    try {
      msg = await this.client().messages.create({
        model, max_tokens: 8000, system,
        messages: [{ role: 'user', content }],
        // a quiz doesn't need long thought, and long thought is what keeps everyone waiting
        output_config: { effort: 'low', format: { type: 'json_schema', schema: QUIZ_SCHEMA } }
      });
    } catch (e) { const x = this.explain(e); if (step) step(this.modelName(model), x); throw x; }
    if (msg.stop_reason === 'refusal') throw new Error('Claude wouldn\'t write this quiz.');
    const text = (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
    if (!text || msg.stop_reason === 'max_tokens') throw new Error('Claude stopped before the quiz was finished. Try again.');
    return { text, model: this.modelName(model) };
  },

  /** Settings' "Check key": a free request (the chosen model's details). */
  async check() {
    try { const m = await this.client().models.retrieve(this.model()); return m.display_name || this.modelName(this.model()); }
    catch (e) { throw this.explain(e); }
  }
};

// ------------------------------------------------------------------ which AI writes the quiz (Settings picks; either works with its own key)

const QuizAI = {
  choice() { return typeof Store !== 'undefined' ? Store.get('wave.quizAI', '') : ''; },
  setChoice(c) { Store.set('wave.quizAI', c); },
  /** The one to use: the one picked if it has a key, else whichever has one. */
  pick() {
    const c = this.choice();
    if (c === 'claude' && Claude.key()) return Claude;
    if (c === 'gemini' && Gemini.key()) return Gemini;
    return Gemini.key() ? Gemini : Claude.key() ? Claude : null;
  },
  ready() { return !!this.pick(); },
  name() { const p = this.pick(); return p ? p.label : 'The AI'; },
  write(system, parts, step) { const p = this.pick(); if (!p) throw new Error('Add a Gemini or Claude key in Settings first.'); return p.write(system, parts, step); }
};


// ------------------------------------------------------------------ the dialogue: a video file's own text subtitles (MKV)

/** Reads the subtitle lines out of a Matroska file, a piece at a time, as far as the file is downloaded. */
class MkvSubs {
  constructor(path, size) {
    this.path = path; this.size = size;
    this.buf = null; this.bufOff = 0;
    this.scale = 1e6;          // nanoseconds per timecode tick
    this.tracks = [];          // the text subtitle tracks found
    this.track = 0;            // the one read
    this.enc = null;           // its compression, if any
    this.lines = [];
    this.cursor = -1;          // the next top-level element (after the header): how far it has read
    this.done = false;
    this.none = '';            // why there's no dialogue to read, if there isn't
  }

  async read(off, len) {
    const r = await fetch('/pc/room/read?path=' + encodeURIComponent(this.path) + '&off=' + off + '&len=' + len + '&k=' + encodeURIComponent(Host.key));
    if (!r.ok) throw new Error('read ' + r.status);
    return new Uint8Array(await r.arrayBuffer());
  }
  /** Makes bytes [off, off+need) readable from this.buf; false if they aren't in the file (downloaded) yet. */
  async ensure(off, need, limit) {
    need = Math.min(need, this.size - off);   // the last few bytes of the file
    if (need <= 0) return false;
    if (this.buf && off >= this.bufOff && off + need <= this.bufOff + this.buf.length) return true;
    if (off + need > limit) return false;
    const len = Math.min(limit - off, Math.max(need, 8 << 20));
    this.buf = await this.read(off, len);
    this.bufOff = off;
    this.bytes = (this.bytes || 0) + this.buf.length;
    return off + need <= this.bufOff + this.buf.length;
  }
  at(off) { return this.buf[off - this.bufOff]; }
  /** An element's id and size at off: { id, size (-1: unknown), hl (header length) } or null. */
  head(off) {
    const b0 = this.at(off);
    if (!b0) return null;
    let il = 1; while (il <= 4 && !(b0 & (0x80 >> (il - 1)))) il++;
    if (il > 4) return null;
    let id = 0;
    for (let i = 0; i < il; i++) id = id * 256 + this.at(off + i);
    const s0 = this.at(off + il);
    let sl = 1; while (sl <= 8 && !(s0 & (0x80 >> (sl - 1)))) sl++;
    if (sl > 8) return null;
    let size = s0 & (0xff >> sl), ones = size === (0xff >> sl);
    for (let i = 1; i < sl; i++) { const b = this.at(off + il + i); size = size * 256 + b; if (b !== 255) ones = false; }
    return { id, size: ones ? -1 : size, hl: il + sl };
  }
  uint(off, n) { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + this.at(off + i); return v; }
  str(off, n) { return new TextDecoder().decode(this.buf.subarray(off - this.bufOff, off - this.bufOff + n)).replace(/\0+$/, ''); }

  /** Goes on reading: up to budget bytes, never past limit (what's downloaded). */
  async step(limit, budget) {
    if (this.done || this.none) return;
    const start = this.bytes || 0;
    if (this.cursor < 0) { await this.header(limit); if (this.cursor < 0 || this.none) return; }
    while (!this.done && (this.bytes || 0) - start < budget) {
      const p = this.cursor;
      if (p >= this.segEnd || p >= this.size) { this.done = true; break; }
      if (!await this.ensure(p, 12, limit)) return;
      const e = this.head(p);
      if (!e) { this.done = true; break; }
      if (e.id === 0x1F43B675) {   // Cluster
        const end = await this.cluster(p + e.hl, e.size < 0 ? Infinity : p + e.hl + e.size, limit);
        if (end < 0) return;       // not downloaded that far yet: carry on from this cluster next time
        this.cursor = end;
      } else {
        if (e.size < 0) { this.done = true; break; }
        this.cursor = p + e.hl + e.size;
      }
    }
  }

  async header(limit) {
    if (!await this.ensure(0, 64, limit)) return;
    let p = 0;
    let e = this.head(p);
    if (!e || e.id !== 0x1A45DFA3) { this.none = 'not a Matroska (MKV) file'; return; }
    p += e.hl + e.size;
    if (!await this.ensure(p, 16, limit)) return;
    e = this.head(p);
    if (!e || e.id !== 0x18538067) { this.none = 'no Matroska segment'; return; }
    const segStart = p + e.hl;
    this.segEnd = e.size < 0 ? Infinity : segStart + e.size;
    p = segStart;
    for (let n = 0; n < 64; n++) {
      if (!await this.ensure(p, 12, limit)) return;
      e = this.head(p);
      if (!e) { this.none = 'unreadable header'; return; }
      if (e.id === 0x1F43B675) break;   // the first Cluster: the header's over
      if (e.id === 0x1549A966 || e.id === 0x1654AE6B) {   // Info, Tracks
        if (e.size > (4 << 20) || !await this.ensure(p, e.hl + e.size, limit)) return;
        if (e.id === 0x1549A966) this.info(p + e.hl, p + e.hl + e.size); else this.parseTracks(p + e.hl, p + e.hl + e.size);
      }
      if (e.size < 0) break;
      p += e.hl + e.size;
    }
    this.pick();
    if (!this.none) this.cursor = p;
  }
  info(a, b) {
    for (let p = a; p < b;) { const e = this.head(p); if (!e) break; if (e.id === 0x2AD7B1) this.scale = this.uint(p + e.hl, e.size) || 1e6; p += e.hl + e.size; }
  }
  parseTracks(a, b) {
    for (let p = a; p < b;) {
      const e = this.head(p);
      if (!e) break;
      if (e.id === 0xAE) {
        const t = { num: 0, type: 0, codec: '', lang: 'eng', name: '', def: true, forced: false, enc: null };
        for (let q = p + e.hl, qe = p + e.hl + e.size; q < qe;) {
          const f = this.head(q);
          if (!f) break;
          const v = q + f.hl;
          if (f.id === 0xD7) t.num = this.uint(v, f.size);
          else if (f.id === 0x83) t.type = this.uint(v, f.size);
          else if (f.id === 0x86) t.codec = this.str(v, f.size);
          else if (f.id === 0x22B59C) t.lang = this.str(v, f.size);
          else if (f.id === 0x22B59D) t.lang = this.str(v, f.size);
          else if (f.id === 0x536E) t.name = this.str(v, f.size);
          else if (f.id === 0x88) t.def = !!this.uint(v, f.size);
          else if (f.id === 0x55AA) t.forced = !!this.uint(v, f.size);
          else if (f.id === 0x6D80) t.enc = this.encoding(v, v + f.size);
          q += f.hl + f.size;
        }
        if (t.type === 0x11 && /^S_TEXT\/(UTF8|ASS|SSA|WEBVTT)|^S_(ASS|SSA)$/i.test(t.codec)) this.tracks.push(t);
      }
      p += e.hl + e.size;
    }
  }
  encoding(a, b) {
    // ContentEncodings > ContentEncoding > ContentCompression > ContentCompAlgo (0 zlib, 3 header stripping) / ContentCompSettings
    const out = { algo: -1, strip: null };
    const walk = (x, y) => {
      for (let p = x; p < y;) {
        const e = this.head(p);
        if (!e) break;
        if (e.id === 0x6240 || e.id === 0x5034) walk(p + e.hl, p + e.hl + e.size);
        else if (e.id === 0x4254) out.algo = this.uint(p + e.hl, e.size);
        else if (e.id === 0x4255) out.strip = this.buf.slice(p + e.hl - this.bufOff, p + e.hl + e.size - this.bufOff);
        else if (e.id === 0x5035) out.encrypted = true;
        p += e.hl + e.size;
      }
    };
    walk(a, b);
    if (out.algo === -1) out.algo = 0;   // a ContentCompression without an algo means zlib
    return out;
  }
  /** English first, then the default track; never "forced" (signs and foreign bits only) unless that's all. */
  pick() {
    if (!this.tracks.length) { this.none = 'no text subtitles in this file'; return; }
    const score = t => (/^en/i.test(t.lang) ? 8 : 0) + (t.def ? 2 : 0) + (t.forced || /forced|signs/i.test(t.name) ? -20 : 0) + (/sdh|cc/i.test(t.name) ? 1 : 0);
    const best = this.tracks.slice().sort((a, b) => score(b) - score(a))[0];
    if (best.enc && best.enc.encrypted) { this.none = 'the subtitles are encrypted'; return; }
    this.track = best.num;
    this.enc = best.enc;
    this.trackInfo = best;
  }

  /** Reads one cluster's subtitle blocks; returns where it ends, or -1 when the file isn't downloaded that far. */
  async cluster(a, b, limit) {
    let tc = 0;
    for (let p = a; p < b;) {
      if (!await this.ensure(p, 12, limit)) return p >= this.size ? p : -1;
      const e = this.head(p);
      if (!e) return b === Infinity ? p : b;
      if (b === Infinity && (e.id === 0x1F43B675 || e.id === 0x1C53BB6B || e.id === 0x1254C367 || e.id === 0x1941A469 || e.id === 0x1043A770)) return p;   // the next top-level element
      const v = p + e.hl, end = v + e.size;
      if (e.id === 0xE7) tc = this.uint(v, e.size);
      else if (e.id === 0xA3) {   // SimpleBlock
        if (!await this.ensure(v, 4, limit)) return -1;
        if ((this.at(v) & 0x7f) === this.track && this.at(v) & 0x80) {
          if (!await this.ensure(v, e.size, limit)) return -1;
          await this.block(v, end, tc, 0);
        }
      } else if (e.id === 0xA0) {   // BlockGroup: a Block, and how long it shows
        if (!await this.ensure(v, Math.min(e.size, 16), limit)) return -1;
        const be = this.head(v);
        if (be && be.id === 0xA1 && (this.at(v + be.hl) & 0x7f) === this.track && this.at(v + be.hl) & 0x80) {
          if (!await this.ensure(v, e.size, limit)) return -1;
          let dur = 0;
          for (let q = v; q < end;) { const f = this.head(q); if (!f) break; if (f.id === 0x9B) dur = this.uint(q + f.hl, f.size); q += f.hl + f.size; }
          await this.block(v + be.hl, v + be.hl + be.size, tc, dur);
        }
      }
      if (e.size < 0) return -1;
      p = end;
    }
    return b;
  }
  async block(a, b, tc, dur) {
    // track (a 1-byte vint for track numbers under 127), a 16-bit relative timecode, flags, then the text
    const rel = (this.at(a + 1) << 8 | this.at(a + 2)) << 16 >> 16;
    const flags = this.at(a + 3);
    if (flags & 0x06) return;   // laced: subtitles never are
    let data = this.buf.slice(a + 4 - this.bufOff, b - this.bufOff);
    if (this.enc) {
      if (this.enc.algo === 3 && this.enc.strip) { const x = new Uint8Array(this.enc.strip.length + data.length); x.set(this.enc.strip); x.set(data, this.enc.strip.length); data = x; }
      else if (this.enc.algo === 0) { try { data = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer()); } catch (e) { return; } }
      else return;
    }
    let text = new TextDecoder().decode(data);
    if (/ASS|SSA/i.test(this.trackInfo.codec)) { const parts = text.split(','); text = parts.length > 8 ? parts.slice(8).join(',') : text; text = text.replace(/\{[^}]*\}/g, '').replace(/\\[Nn]/g, ' ').replace(/\\h/g, ' '); }
    else text = text.replace(/<[^>]+>/g, '');
    text = text.replace(/\s+/g, ' ').trim();
    if (!text) return;
    const t = (tc + rel) * this.scale / 1e9;
    const last = this.lines[this.lines.length - 1];
    if (last && last.text === text && t - last.t < 8) return;
    this.lines.push({ t, text });
  }
}

// ------------------------------------------------------------------ the host's notes on the film so far

const QuizNotes = {
  key: '', frames: [], subs: null, busy: false, snapping: false, timer: 0,

  start() {
    if (this.timer || typeof Room === 'undefined' || Host.kind === 'panel' || Host.kind === 'web') return;
    this.timer = setInterval(() => this.tick().catch(e => console.warn('quiz notes', e)), 4000);
  },
  /** Why a pop quiz can't start right now (for the host), or '' if it can. */
  why() {
    const s = typeof Room !== 'undefined' && Room.s;
    if (!s) return 'Join a room first.';
    if (!s.host) return 'The host starts pop quizzes.';
    if (!QuizAI.ready()) return 'Add a Gemini or Claude key in Settings first.';
    if (!s.video || s.phase !== 'playing') return 'Start the film first: the quiz is about what you\'ve watched.';
    return '';
  },
  async tick() {
    const s = Room.s;
    if (!s || !s.host || !s.video || !s.video.path || !QuizAI.ready()) return;
    const key = s.video.path + '|' + s.video.size;
    if (key !== this.key) { this.key = key; this.frames = []; this.subs = new MkvSubs(s.video.path, s.video.size); }
    // a picture every minute of watching (from wherever it is: after a jump, the new part gets its own)
    if (s.phase === 'playing' && s.mine.open && s.mine.ready && !s.mine.paused && !this.snapping) {
      const t = s.mine.t;
      if (t > 5 && !this.frames.some(f => Math.abs(f.t - t) < QUIZ_FRAME_EVERY)) {
        this.snapping = true;
        try {
          const r = await Host.pc('room/snap', { w: 480 });
          if (r && r.ok && r.data && this.key === key) { this.frames.push({ t: r.t > 0 ? r.t : t, data: r.data }); this.frames.sort((a, b) => a.t - b.t); this.thin(); }
        } catch (e) { /* the player closed meanwhile */ } finally { this.snapping = false; }
      }
    }
    // the dialogue: read on through the file as far as it's downloaded, a little at a time
    if (!this.busy && this.subs && !this.subs.done && !this.subs.none) {
      this.busy = true;
      try {
        await this.subs.step(this.limit(s, s.mine.t + 120), 48 << 20);
      } catch (e) { console.warn('quiz subtitles', e); } finally { this.busy = false; }
    }
  },
  /** How far into the file to read: what's downloaded, and (when the length's known) not much past the time asked for. */
  limit(s, t) {
    const have = s.copy && s.copy.have >= s.video.size ? s.video.size : Math.max(Spans.end(s.ranges || [], 0), 0);
    const len = s.mine.len || s.video.duration || 0;
    if (!(len > 0)) return have;
    return Math.min(have, Math.ceil(s.video.size * Math.min(1, t / len)) + (32 << 20));
  },
  /** At most QUIZ_FRAMES pictures, spread out: when there are more, the one closest to its neighbours goes. */
  thin() {
    while (this.frames.length > QUIZ_FRAMES) {
      let best = 1, gap = Infinity;
      for (let i = 1; i < this.frames.length - 1; i++) { const g = this.frames[i + 1].t - this.frames[i - 1].t; if (g < gap) { gap = g; best = i; } }
      this.frames.splice(best, 1);
    }
  },
  /** Reads the dialogue up to now (it may not have got there yet in the background). */
  async catchUp(s, upTo) {
    if (!this.subs) return;
    const until = Date.now() + 20000;   // then quiz on what's been read
    for (let i = 0; i < 400 && !this.subs.done && !this.subs.none && Date.now() < until; i++) {
      const last = this.subs.lines[this.subs.lines.length - 1];
      if (last && last.t > upTo + 30) break;
      const have = this.limit(s, upTo + 120);
      const before = this.subs.cursor;
      while (this.busy && Date.now() < until) await sleep(100);
      if (this.busy) break;
      this.busy = true;
      try { await this.subs.step(have, 64 << 20); } finally { this.busy = false; }
      if (this.subs.cursor === before) break;   // nothing more downloaded yet
    }
  }
};

// ------------------------------------------------------------------ writing the questions

const QuizMaker = {
  system: [
    'You write a pop quiz for friends who are watching a film or an episode together and have paused it.',
    'You are given material from the part they have watched so far: the dialogue from the subtitles with timestamps, and still frames with timestamps.',
    'Write multiple-choice questions that someone who watched attentively could answer.',
    'Rules:',
    '- Every question and its correct answer must be clearly supported by the material given: a subtitle line, or something plainly visible in a frame. If the material does not prove it, do not ask it.',
    '- Ask only about what happened before the stopping time. Never mention, hint at or ask about anything later in the story, even if you know this title.',
    '- You may use what you know about the title only to name characters and places correctly.',
    '- Exactly four options per question and exactly one correct. Wrong options should be believable but clearly wrong to someone who watched.',
    '- Prefer memorable things: what happened, who said or did what, names, places, objects, numbers, decisions. Avoid trivia like the colour of a wall or the exact wording of filler lines.',
    '- Spread the questions over the whole part watched, early and recent.',
    '- Keep each question under 130 characters and each option under 60.',
    '- For each question give "evidence". For dialogue, copy the subtitle text that proves the answer exactly as written, at least six words. For a frame, write the frame\'s time.',
    'Reply with JSON only, in this shape:',
    '{"questions":[{"question":"...","options":["...","...","...","..."],"answer":0,"source":"dialogue","at":"12:34","evidence":"...","explain":"one short sentence saying why"}]}',
    '"answer" is the index (0-3) of the correct option. "source" is "dialogue" or "frame". "at" is the time (m:ss or h:mm:ss) of the moment the question is about.'
  ].join('\n'),

  async make(s, upTo, step) {
    const v = s.video;
    step = step || (() => {});
    step('Reading the dialogue so far…');
    await QuizNotes.catchUp(s, upTo);
    const lines = QuizNotes.subs ? QuizNotes.subs.lines.filter(l => l.t <= upTo + 1) : [];
    const frames = QuizNotes.frames.filter(f => f.t <= upTo + 1);
    if (lines.length < 15 && frames.length < 3) {
      const why = QuizNotes.subs && QuizNotes.subs.none ? 'This video has ' + QuizNotes.subs.none.replace(/^no /, 'no ') + ', and' : 'There\'s too little dialogue so far, and';
      throw new Error(why + ' the quiz takes a picture each minute you watch. Watch a few more minutes, then try again.');
    }
    const title = (v.title || v.name || 'the video') + (v.ctx && v.ctx.type === 'series' && v.ctx.season ? ' (season ' + v.ctx.season + ', episode ' + v.ctx.episode + ')' : '');
    const parts = [{ text: 'Title: ' + title + '\nFile: ' + (v.name || '') + '\nThey have watched up to ' + qzClock(upTo) + '. Write ' + (QUIZ_N + 3) + ' questions.' }];
    for (const f of frames) { parts.push({ text: 'Frame at ' + qzClock(f.t) + ':' }); parts.push({ image: f.data }); }
    parts.push({ text: lines.length ? 'Dialogue so far:\n' + lines.map(l => '[' + qzClock(l.t) + '] ' + l.text).join('\n') : 'No dialogue is available for this video: use the frames.' });
    const ai = QuizAI.name();
    step(ai + ' is writing questions about the first ' + qzClock(upTo) + '…', lines.length + ' subtitle lines, ' + frames.length + ' pictures');
    const r = await QuizAI.write(this.system, parts, (m, e) => e ? step(null, m + ': ' + e.message) : step(null, null, m));
    const qs = this.check(r.text, lines, frames, upTo, ai);
    if (qs.length < 3) throw new Error(ai + '\'s questions didn\'t check out against the film (' + qs.length + ' of them did). Try again.');
    // more than needed: keep ones spread over the film, early to recent
    const keep = qs.length <= QUIZ_N ? qs : Array.from({ length: QUIZ_N }, (_, i) => qs[Math.round(i * (qs.length - 1) / (QUIZ_N - 1))]);
    return { questions: keep, model: r.model, lines: lines.length, frames: frames.length };
  },

  /** Keeps the questions whose proof is really in the notes, up to now. */
  check(text, lines, frames, upTo, ai) {
    let j;
    try { j = JSON.parse(String(text).replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '')); } catch (e) { throw new Error((ai || 'The AI') + '\'s answer wasn\'t readable. Try again.'); }
    const norm = x => String(x || '').toLowerCase().replace(/[’‘`]/g, '\'').replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
    const said = norm(lines.map(l => l.text).join(' '));
    const secs = x => { const c = String(x || '').replace(/[^\d:.]/g, '').replace(/^:+|:+$/g, ''); if (!c) return -1; const p = c.split(':').map(Number); if (p.some(isNaN)) return -1; return p.reduce((a, b) => a * 60 + b, 0); };
    const out = [];
    for (const q of (j && j.questions) || []) {
      if (!q || typeof q.question !== 'string' || !Array.isArray(q.options) || q.options.length !== 4) continue;
      const opts = q.options.map(o => String(o || '').trim().slice(0, 90));
      if (opts.some(o => !o) || new Set(opts.map(norm)).size !== 4) continue;
      const ans = q.answer | 0;
      if (ans < 0 || ans > 3 || ans !== Number(q.answer)) continue;
      const at = secs(q.at);
      if (at > upTo + 5) continue;   // later than where everyone is
      const ev = norm(q.evidence);
      if (q.source === 'frame') { if (!frames.some(f => at >= 0 && Math.abs(f.t - at) <= 90)) continue; }
      else if (ev.split(' ').length < 4 || !said.includes(ev)) continue;
      // the right answer isn't always in the same place
      const order = [0, 1, 2, 3].sort(() => Math.random() - .5);
      out.push({ q: q.question.trim().slice(0, 200), o: order.map(i => opts[i]), a: order.indexOf(ans), at: at >= 0 ? at : null,
        why: String(q.explain || '').trim().slice(0, 220), ev: q.source === 'frame' ? '' : String(q.evidence).trim().slice(0, 220) });
    }
    // spread over the film rather than bunched
    return out.sort((a, b) => (a.at || 0) - (b.at || 0));
  }
};

// ------------------------------------------------------------------ the quiz: the host runs it, everyone plays

class QuizSim {
  constructor(people, by) {
    this.id = 'quiz';
    this.ticks = false;
    this.alive = true;
    this.phase = 'making';
    this.qs = [];
    this.i = -1;
    this.answers = {};
    this.scores = {};
    people.forEach(p => { this.scores[p.id] = { pts: 0, right: 0 }; });
    const s = Room.s;
    this.upTo = s.mine.open ? s.mine.t : s.play.t;
    this.note = QuizAI.name() + ' is writing questions about the first ' + qzClock(this.upTo) + '…';
    this.make();
  }
  pubNow() { if (Games.sims.quiz === this) Games.publish('quiz'); }
  async make() {
    const why = QuizNotes.why();
    if (why) { this.phase = 'error'; this.note = why; return; }
    Room.rlog('pop quiz: asking ' + QuizAI.name() + ' about the first ' + qzClock(this.upTo));
    const run = this.run = {};
    const t0 = Date.now();
    let model = '', asked = 0;
    this.started = t0;
    // while it's being made: everyone sees which step it's on and for how long
    clearInterval(this.ticker);
    this.ticker = setInterval(() => { if (this.run === run && this.phase === 'making') this.pubNow(); else clearInterval(this.ticker); }, 1000);
    const step = (note, info, m) => {
      if (this.run !== run || !this.alive) return;
      if (note) { this.note = note; this.started = Date.now(); }
      if (info) Room.rlog('pop quiz: ' + info + (m || note ? ' read in ' + ((Date.now() - t0) / 1000).toFixed(1) + 's' : ''));
      if (m) { model = m; asked = Date.now(); Room.rlog('pop quiz: asking ' + m); }
      this.pubNow();
    };
    try {
      const r = await QuizMaker.make(Room.s, this.upTo, step);
      if (!this.alive || this.run !== run) return;
      clearInterval(this.ticker);
      Room.rlog('pop quiz: ' + model + ' answered in ' + ((Date.now() - asked) / 1000).toFixed(1) + 's');
      this.qs = r.questions;
      this.made = r;
      Room.rlog('pop quiz: ' + r.questions.length + ' questions from ' + r.model + ' (' + r.lines + ' subtitle lines, ' + r.frames + ' pictures)');
      const s = Room.s;
      this.resume = !!(s && s.phase === 'playing' && !s.play.paused);
      if (this.resume) await Room.command(s, 'pause', s.mine.open ? s.mine.t : s.play.t, 'Pop quiz!');
      this.next();
    } catch (e) {
      if (!this.alive || this.run !== run) return;
      clearInterval(this.ticker);
      this.phase = 'error';
      this.note = e.message;
      Room.rlog('pop quiz failed after ' + Math.round((Date.now() - t0) / 1000) + 's: ' + e.message);
      this.pubNow();
    }
  }
  next() {
    clearTimeout(this.timer);
    this.i++;
    if (this.i >= this.qs.length) { this.finish(); return; }
    this.phase = 'q';
    this.answers = {};
    this.ends = Date.now() + QUIZ_SECS * 1000;
    this.timer = setTimeout(() => this.reveal(), QUIZ_SECS * 1000);
    this.pubNow();
  }
  reveal() {
    if (this.phase !== 'q') return;
    clearTimeout(this.timer);
    this.phase = 'reveal';
    const q = this.qs[this.i];
    for (const id of Object.keys(this.answers)) {
      const a = this.answers[id];
      if (!this.scores[id]) this.scores[id] = { pts: 0, right: 0 };
      if (a.c === q.a) { this.scores[id].right++; this.scores[id].pts += 500 + Math.round(500 * Math.max(0, a.left) / (QUIZ_SECS * 1000)); }
    }
    this.timer = setTimeout(() => this.next(), QUIZ_REVEAL);
    this.pubNow();
  }
  async finish() {
    this.phase = 'done';
    this.pubNow();
    const s = Room.s;
    if (this.resume && s && s.phase === 'playing') { this.resume = false; setTimeout(() => { if (Room.s === s && s.play.paused) Room.command(s, 'play', s.mine.open ? s.mine.t : s.play.t, 'Back to the film'); }, 5000); }
  }
  present() { return Games.people().map(p => p.id); }
  input(by, op, d) {
    if (op === 'ans' && this.phase === 'q' && (d.i | 0) === this.i && !(by in this.answers)) {
      const c = d.c | 0;
      if (c < 0 || c > 3) return false;
      this.answers[by] = { c, left: this.ends - Date.now() };
      if (this.present().every(id => id in this.answers)) { this.reveal(); return false; }   // everyone's in: no need to wait
      return true;
    }
    if (op === 'again' && this.phase === 'error' && by === Room.s.id) {
      this.phase = 'making';
      this.upTo = Room.s.mine.open ? Room.s.mine.t : Room.s.play.t;
      this.note = QuizAI.name() + ' is writing questions about the first ' + qzClock(this.upTo) + '…';
      this.make();
      return true;
    }
    return false;
  }
  leave(id) { if (this.phase === 'q' && this.present().every(x => x in this.answers) && Object.keys(this.answers).length) { this.reveal(); return false; } return true; }
  stop() {
    this.alive = false;
    clearTimeout(this.timer);
    clearInterval(this.ticker);
    const s = Room.s;
    if (this.resume && s && s.phase === 'playing' && s.play.paused) Room.command(s, 'play', s.mine.open ? s.mine.t : s.play.t, 'Back to the film');
  }
  pub() {
    const q = this.qs[this.i];
    const st = { phase: this.phase, note: this.note, n: this.i + 1, of: this.qs.length, upTo: Math.round(this.upTo) };
    if (this.phase === 'making') st.waited = Math.floor((Date.now() - (this.started || Date.now())) / 1000);
    if (q && (this.phase === 'q' || this.phase === 'reveal')) {
      st.q = q.q; st.o = q.o; st.at = q.at;
      st.left = this.phase === 'q' ? Math.max(0, this.ends - Date.now()) : 0;
      st.got = Object.keys(this.answers).length;
      st.ppl = this.present().length;
      st.mine = {};   // who picked what: only once it's shown
      if (this.phase === 'reveal') {
        st.a = q.a; st.why = q.why; st.ev = q.ev;
        for (const id of Object.keys(this.answers)) st.mine[id] = this.answers[id].c;
      } else for (const id of Object.keys(this.answers)) st.mine[id] = -1;
    }
    st.board = Object.keys(this.scores).map(id => ({ id, n: Games.nameOf(id), pts: this.scores[id].pts, right: this.scores[id].right }))
      .sort((a, b) => b.pts - a.pts);
    return st;
  }
}

class QuizView {
  constructor(area) {
    this.area = area;
    this.box = h('div.qz');
    area.append(this.box);
    this.picked = {};
    this.alive = true;
    const loop = () => { if (!this.alive) return; this.clockTick(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }
  stop() { this.alive = false; }
  key(e) {
    if (!this.st || this.st.phase !== 'q') return;
    const k = e.key.toLowerCase();
    const i = '1234'.indexOf(k) >= 0 ? '1234'.indexOf(k) : 'abcd'.indexOf(k);
    if (i >= 0) { e.preventDefault(); this.pick(i); }
  }
  pick(c) {
    const st = this.st;
    if (!st || st.phase !== 'q' || this.picked[st.n] != null) return;
    this.picked[st.n] = c;
    Games.tell('in', { op: 'ans', i: st.n - 1, c });
    if (typeof Sound !== 'undefined' && Sound.play) Sound.play('confirm');
    this.render();
  }
  update(st) {
    const was = this.st;
    this.st = st;
    if (st.phase === 'q') this.ends = performance.now() + (st.left || 0);
    const fresh = !was || was.phase !== st.phase || was.n !== st.n;
    if (fresh) this.render(); else this.refresh();
    if (st.phase === 'done' && was && was.phase !== 'done') {
      const top = st.board[0];
      if (top && top.pts > 0) { burst(this.box, ['#ffd36b', '#8fd3ff', '#ff8fd0', '#4fd18b']); banner(this.box, top.n + ' wins!', '#ffd36b'); }
    }
    if (st.phase === 'reveal' && was && was.phase === 'q') {
      const me = Room.s && Room.s.id, mine = st.mine && st.mine[me];
      if (typeof Sound !== 'undefined' && Sound.play) Sound.play(mine === st.a ? 'confirm' : 'back');
    }
  }
  clockTick() {
    if (!this.bar || !this.st || this.st.phase !== 'q') return;
    const left = Math.max(0, this.ends - performance.now());
    this.bar.style.transform = 'scaleX(' + (left / (QUIZ_SECS * 1000)).toFixed(4) + ')';
    const sec = Math.ceil(left / 1000);
    if (this.secs && this.secs.textContent !== String(sec)) { this.secs.textContent = sec; this.secs.classList.toggle('low', sec <= 5); }
  }
  refresh() {
    const st = this.st;
    if (this.count && st.phase === 'q') this.count.textContent = st.got + ' of ' + st.ppl + ' answered';
    if (this.noteEl && st.phase === 'making') { this.noteEl.textContent = st.note; this.waitEl.textContent = st.waited >= 3 ? st.waited + ' s' : ''; }
    if (this.boardEl) this.fillBoard();
  }
  fillBoard() {
    const st = this.st, me = Room.s && Room.s.id;
    this.boardEl.innerHTML = '';
    st.board.forEach((r, i) => this.boardEl.append(h('div.qz-row' + (r.id === me ? '.me' : ''), null,
      h('span.qz-rank', null, String(i + 1)), h('span.qz-who', null, r.n), h('span.qz-right', null, r.right + ' right'), h('b.qz-pts', null, String(r.pts)))));
  }
  render() {
    const st = this.st, box = this.box, me = Room.s && Room.s.id;
    box.innerHTML = '';
    this.bar = this.secs = this.count = this.boardEl = this.noteEl = this.waitEl = null;
    box.className = 'qz qz-' + st.phase;
    if (st.phase === 'making') {
      this.noteEl = h('div.qz-note', null, st.note);
      this.waitEl = h('div.qz-waited');
      box.append(h('div.qz-wait', null, h('div.qz-orb', null, h('span'), h('span'), h('span')),
        h('div.qz-title', null, 'Pop quiz'), this.noteEl, this.waitEl,
        h('div.qz-small', null, 'The AI reads the dialogue and the pictures from the film so far, nothing after. It usually takes 10 to 40 seconds.')));
      this.refresh();
      return;
    }
    if (st.phase === 'error') {
      const host = Room.s && Room.s.host;
      box.append(h('div.qz-wait', null, h('div.qz-title', null, 'No quiz this time'), h('div.qz-note', null, st.note),
        host ? h('button.btn.primary', { type: 'button', onclick: () => Games.tell('in', { op: 'again' }) }, 'Try again') : ''));
      return;
    }
    if (st.phase === 'done') {
      this.boardEl = h('div.qz-board');
      box.append(h('div.qz-title', null, 'Final scores'), h('div.qz-small', null, 'Questions about the first ' + qzClock(st.upTo) + '. The film carries on in a moment.'), this.boardEl);
      this.fillBoard();
      return;
    }
    const picked = st.phase === 'reveal' ? (st.mine || {})[me] : this.picked[st.n];
    const head = h('div.qz-head', null, h('span.qz-n', null, 'Question ' + st.n + ' of ' + st.of), st.at != null ? h('span.qz-at', null, 'around ' + qzClock(st.at)) : null, h('div.grow'));
    if (st.phase === 'q') { this.secs = h('span.qz-secs'); head.append(this.secs); }
    box.append(head);
    if (st.phase === 'q') { this.bar = h('i'); box.append(h('div.qz-timer', null, this.bar)); }
    box.append(h('div.qz-q', null, st.q));
    const opts = h('div.qz-opts');
    st.o.forEach((o, i) => {
      let cls = 'button.qz-opt.f.c' + i;
      if (picked === i) cls += '.picked';
      if (st.phase === 'reveal') cls += i === st.a ? '.right' : picked === i ? '.wrong' : '.dim';
      const who = st.phase === 'reveal' ? Object.keys(st.mine || {}).filter(id => st.mine[id] === i).map(id => (st.board.find(r => r.id === id) || {}).n).filter(Boolean) : [];
      opts.append(h(cls, { type: 'button', disabled: st.phase !== 'q' || picked != null, onclick: () => this.pick(i) },
        h('span.qz-letter', null, 'ABCD'[i]), h('span.qz-text', null, o), who.length ? h('span.qz-pickers', null, who.join(', ')) : null));
    });
    box.append(opts);
    if (st.phase === 'q') { this.count = h('div.qz-small'); box.append(this.count); this.refresh(); }
    else {
      const right = picked === st.a;
      box.append(h('div.qz-verdict' + (right ? '.ok' : picked != null ? '.no' : ''), null, right ? 'Right!' : picked != null ? 'Not this time.' : 'No answer.'));
      if (st.why) box.append(h('div.qz-why', null, st.why));
      if (st.ev) box.append(h('div.qz-ev', null, '"' + st.ev + '"'));
      this.boardEl = h('div.qz-board.mini');
      box.append(this.boardEl);
      this.fillBoard();
    }
  }
}

ICONS.quiz = '<circle cx="12" cy="12" r="9"/><path d="M9.3 9.2a2.8 2.8 0 0 1 5.4 1c0 1.9-2.7 2.3-2.7 4"/><circle cx="12" cy="17.4" r=".6"/>';
GAME_KINDS.quiz = { name: 'Pop quiz', icon: 'quiz', hostOnly: true, blurb: 'Gemini or Claude asks everyone about the film so far, from its dialogue and pictures. The film pauses while you answer.', Sim: QuizSim, View: QuizView };
QuizNotes.start();

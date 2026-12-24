'use strict';
/* Card "juice" for whatever is under the pointer, held under a finger, or selected with keys or a
   controller: it eases up and out of the page, tilts in 3D toward the pointer and catches a glint
   of light. Let go, it eases back down. No shake, no bounce: the springs are critically damped, so
   they glide to rest without overshooting. They run on requestAnimationFrame only while something moves.
   Calm mode (or the system's reduce-motion setting) swaps it for a plain, still enlargement. */
const Juice = (() => {
  const SEL = '.poster, .ep, .src, .item, .swatch, .title .left img';
  const live = new Map();
  let current = null, raf = 0, last = 0;
  const still = () => (typeof Settings !== 'undefined' && Settings.calm) || matchMedia('(prefers-reduced-motion: reduce)').matches;

  function state(el) {
    let s = live.get(el);
    if (!s) {
      const w = Math.max(40, el.offsetWidth || 150);        // layout width, unaffected by transforms
      s = {
        pop: 1 + Math.min(0.1, 14 / w),                      // big lift for cards, a nudge for wide rows
        tilt: Math.max(1.2, Math.min(12, 1800 / w)),         // degrees at the card's edge
        lift: Math.min(7, 1000 / w),
        persp: Math.max(700, w * 5),
        glare: el.classList.contains('poster'),
        hot: false, ptr: false, px: 0.5, py: 0.5,
        s: 1, vs: 0, rx: 0, vrx: 0, ry: 0, vry: 0, y: 0, vy: 0, g: 0
      };
      live.set(el, s);
    }
    return s;
  }

  // one step of a critically damped spring toward `to` (fastest settle with no overshoot); returns [position, velocity]
  function spring(x, v, to, k, dt) {
    const c = 2 * Math.sqrt(k);
    const n = Math.ceil(dt * 240);                            // small steps, so a slow frame can't make it jitter
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      v += (-k * (x - to) - c * v) * h;
      x += v * h;
    }
    return [x, v];
  }

  function frame(t) {
    const dt = Math.min(1 / 30, Math.max(0.001, (t - (last || t - 16)) / 1000));
    last = t;
    for (const [el, s] of live) {
      if (!el.isConnected) { live.delete(el); continue; }
      let tx = 0, ty = 0;
      if (s.hot && s.ptr) {                                   // face the pointer; selected with keys it stays level
        tx = (0.5 - s.py) * 2 * s.tilt;
        ty = (s.px - 0.5) * 2 * s.tilt;
      }
      [s.s, s.vs] = spring(s.s, s.vs, s.hot ? s.pop : 1, 420, dt);
      [s.rx, s.vrx] = spring(s.rx, s.vrx, tx, 260, dt);
      [s.ry, s.vry] = spring(s.ry, s.vry, ty, 260, dt);
      [s.y, s.vy] = spring(s.y, s.vy, s.hot ? s.lift : 0, 420, dt);
      const k = s.pop > 1 ? Math.max(0, Math.min(1, (s.s - 1) / (s.pop - 1))) : 0;

      const settled = !s.hot && Math.abs(s.s - 1) < 0.0015 && Math.abs(s.vs) < 0.01 && Math.abs(s.rx) < 0.05 &&
        Math.abs(s.ry) < 0.05 && s.y < 0.05;
      if (settled) {
        el.style.transform = '';
        el.style.removeProperty('--ga');
        el.classList.remove('juiced');
        live.delete(el);
        continue;
      }
      el.style.transform = 'perspective(' + s.persp + 'px) translateY(' + (-s.y).toFixed(2) + 'px) rotateX(' + s.rx.toFixed(2) +
        'deg) rotateY(' + s.ry.toFixed(2) + 'deg) scale(' + s.s.toFixed(4) + ')';
      if (s.glare) {
        const gx = s.ptr ? s.px : 0.5;
        const gy = s.ptr ? s.py : 0.3;
        el.style.setProperty('--gx', (gx * 100).toFixed(1) + '%');
        el.style.setProperty('--gy', (gy * 100).toFixed(1) + '%');
        el.style.setProperty('--ga', Math.min(1, k).toFixed(3));
      }
    }
    raf = live.size ? requestAnimationFrame(frame) : 0;
    if (!raf) last = 0;
  }
  function kick() { if (!raf) raf = requestAnimationFrame(frame); }

  function select(el, ptr, x, y) {
    if (!el || (el.classList.contains('open'))) return;    // an opened row holds buttons: leave it flat
    if (current === el) {
      const s = live.get(el);
      if (s) { s.ptr = ptr; if (ptr) aim(el, x, y); }
      return;
    }
    release(current);
    current = el;
    if (still()) { el.classList.add('juiced', 'still'); return; }
    const s = state(el);
    s.hot = true;
    s.ptr = ptr;
    if (ptr) aim(el, x, y);
    el.classList.add('juiced');
    kick();
  }
  function release(el) {
    if (!el) return;
    if (current === el) current = null;
    el.classList.remove('still');
    const s = live.get(el);
    if (s) { s.hot = false; kick(); } else el.classList.remove('juiced');
  }
  function aim(el, x, y) {
    const s = live.get(el);
    if (!s || x == null) return;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    s.px = Math.max(0, Math.min(1, (x - r.left) / r.width));
    s.py = Math.max(0, Math.min(1, (y - r.top) / r.height));
  }
  const target = e => (e.target && e.target.closest ? e.target.closest(SEL) : null);

  // mouse and pen: whatever is under the pointer
  document.addEventListener('pointerover', e => {
    if (e.pointerType === 'touch') return;
    const el = target(e);
    if (el) select(el, true, e.clientX, e.clientY);
  }, { passive: true });
  document.addEventListener('pointerout', e => {
    if (e.pointerType === 'touch' || !current) return;
    if (target(e) === current && !current.contains(e.relatedTarget)) {
      const s = live.get(current);
      if (!s || s.ptr) release(current);
    }
  }, { passive: true });
  document.addEventListener('pointermove', e => {
    if (e.pointerType !== 'touch' && current) aim(current, e.clientX, e.clientY);
  }, { passive: true });

  // touch: the card pops under the finger and settles when it lifts (or the row starts scrolling)
  let touchTimer = 0;
  document.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') return;
    const el = target(e);
    if (!el) return;
    clearTimeout(touchTimer);
    select(el, true, e.clientX, e.clientY);
  }, { passive: true });
  const lift = e => {
    if (e.pointerType !== 'touch' || !current) return;
    const el = current;
    clearTimeout(touchTimer);
    touchTimer = setTimeout(() => release(el), e.type === 'pointercancel' ? 0 : 160);
  };
  document.addEventListener('pointerup', lift, { passive: true });
  document.addEventListener('pointercancel', lift, { passive: true });

  // keyboard: the selected card (a controller goes through Juice.select from the menu navigation)
  document.addEventListener('focusin', e => {
    const el = target(e);
    if (el && el === e.target && el.matches(':focus-visible')) select(el, false);
  });
  document.addEventListener('focusout', e => {
    const s = current && live.get(current);
    if (current && e.target === current && (!s || !s.ptr)) release(current);
  });

  return {
    select: el => { if (el && el.matches && el.matches(SEL)) select(el, false); }, release, SEL,
    /** How far (px) a card is lifted off its place right now: the arrow keys judge where things are by where they sit, not where they float. */
    lift: el => { const s = live.get(el); return s ? s.y : 0; }
  };
})();

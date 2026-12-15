/* Focus Room FX
   - Background picker (videos + animated colours); the choice is remembered after refresh
   - Press animation on every button
   No dependencies. Add to each page:
     <link rel="stylesheet" href="assets/focus-fx.css">
     <script src="assets/focus-fx.js" defer></script>
*/
(() => {
  'use strict';
  if (window.__focusFx) return;
  window.__focusFx = true;

  const KEY = 'focusroom.bg.v1';
  const BASE = document.currentScript && document.currentScript.src
    ? new URL('.', document.currentScript.src).href
    : 'assets/';
  const MEDIA = BASE + 'bg/';

  // To add a video: put <id>.mp4 and <id>.jpg in assets/bg/ and add a line here.
  const VIDEOS = [
    ['nier-2b', '2B Casual Pose'],
    ['bleach-ichigo', 'Ichigo Bankai'],
    ['jjk-mahoraga', 'Mahoraga'],
    ['midnight-vending', 'Midnight Vending'],
    ['nte-sakura', 'Sakura'],
  ].map(([id, name]) => ({ id, name, type: 'video' }));

  const COLOURS = [
    ['aurora', 'Aurora'], ['sunset', 'Sunset'], ['ocean', 'Ocean'],
    ['forest', 'Forest'], ['neon', 'Neon Grid'], ['stars', 'Starry Night'],
  ].map(([id, name]) => ({ id, name, type: 'css' }));

  const ALL = [...VIDEOS, ...COLOURS];
  const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- saved choice (survives refresh) ---------- */
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) {}
  const state = {
    id: ALL.some(b => b.id === saved.id) ? saved.id : 'default',
    dim: Number.isFinite(saved.dim) ? Math.min(0.8, Math.max(0, saved.dim)) : 0.25,
  };
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} };

  /* ---------- tiny DOM helper ---------- */
  const h = (tag, props, ...kids) => {
    const n = document.createElement(tag);
    for (const k in props) {
      if (k === 'class') n.className = props[k];
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), props[k]);
      else n.setAttribute(k, props[k]);
    }
    n.append(...kids);
    return n;
  };

  /* ---------- background layers ---------- */
  const html = document.documentElement;
  const layer = h('div', { id: 'ffx-layer', 'aria-hidden': 'true' });
  const dimmer = h('div', { id: 'ffx-dimmer', 'aria-hidden': 'true' });
  document.body.prepend(layer, dimmer);
  const setDim = () => html.style.setProperty('--ffx-dim', state.dim);

  // Your site's own looping background video is hidden while a custom background is on.
  const legacyVideos = () => [...document.querySelectorAll('video')].filter(v => !layer.contains(v) && v.loop);
  function hideLegacy(on) {
    legacyVideos().forEach(v => {
      if (on && !v.hasAttribute('data-ffx-legacy')) {
        v.setAttribute('data-ffx-legacy', v.paused ? 'paused' : 'playing');
        v.pause();
      } else if (!on && v.hasAttribute('data-ffx-legacy')) {
        const wasPlaying = v.getAttribute('data-ffx-legacy') === 'playing';
        v.removeAttribute('data-ffx-legacy');
        if (wasPlaying) v.play().catch(() => {});
      }
    });
  }

  function makeVideo(item) {
    const poster = MEDIA + item.id + '.jpg';
    layer.style.cssText = 'background:url("' + poster + '") center/cover no-repeat';
    const v = h('video', { muted: '', loop: '', playsinline: '', preload: 'auto', 'aria-hidden': 'true' });
    v.muted = true; v.loop = true; v.playsInline = true; v.poster = poster;
    v.addEventListener('loadeddata', () => v.classList.add('ffx-ready'), { once: true });
    v.addEventListener('error', () => {
      apply('default');
      say('Could not load this video. Check that assets/bg/' + item.id + '.mp4 is uploaded.');
    });
    v.src = MEDIA + item.id + '.mp4';
    if (reduceMotion()) {
      v.classList.add('ffx-ready');          // show the still picture only
    } else {
      v.autoplay = true;
      const p = v.play();
      if (p && p.catch) p.catch(() => {});
    }
    return v;
  }

  function apply(id, save = true) {
    const item = ALL.find(b => b.id === id);
    say('');
    layer.className = '';
    layer.style.cssText = '';
    layer.replaceChildren();
    if (item) {
      state.id = id;
      html.classList.add('ffx-on');
      hideLegacy(true);
      if (item.type === 'css') layer.className = 'ffx-' + id;
      else layer.append(makeVideo(item));
    } else {
      state.id = 'default';
      html.classList.remove('ffx-on');
      hideLegacy(false);
    }
    cards.forEach((btn, key) => {
      const on = key === state.id;
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    if (save) persist();
  }

  /* ---------- picker UI ---------- */
  const cards = new Map();
  const thumb = item => item.type === 'video'
    ? h('img', { class: 'ffx-thumb', src: MEDIA + item.id + '.jpg', alt: '', loading: 'lazy', decoding: 'async' })
    : h('div', { class: 'ffx-thumb ' + (item.type === 'css' ? 'ffx-' + item.id : 'ffx-orig') }, item.type === 'default' ? '\u21BA' : '');
  const card = item => {
    const b = h('button', { class: 'ffx-card', type: 'button', 'aria-pressed': 'false', onclick: () => apply(item.id) },
      thumb(item), h('span', {}, item.name));
    cards.set(item.id, b);
    return b;
  };
  const group = (title, items) => h('div', {}, h('h3', {}, title), h('div', { class: 'ffx-grid' }, ...items.map(card)));

  const msg = h('p', { id: 'ffx-msg', role: 'status' });
  const say = t => { msg.textContent = t; };

  const range = h('input', { type: 'range', min: '0', max: '80', value: String(Math.round(state.dim * 100)), 'aria-label': 'Dim background' });
  range.addEventListener('input', () => { state.dim = range.value / 100; setDim(); persist(); });

  const panel = h('section', { id: 'ffx-panel', role: 'dialog', 'aria-label': 'Choose a background', hidden: '' },
    h('header', {}, h('h2', {}, 'Choose your background'),
      h('button', { id: 'ffx-close', type: 'button', 'aria-label': 'Close', onclick: () => open(false) }, '\u2715')),
    group('Original', [{ id: 'default', name: 'Original', type: 'default' }]),
    group('Video backgrounds', VIDEOS),
    group('Animated colours', COLOURS),
    h('label', { class: 'ffx-dim' }, 'Dim', range),
    msg);
  const toggle = h('button', { id: 'ffx-toggle', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'ffx-panel', onclick: () => open(panel.hidden) },
    '\uD83C\uDFA8 Backgrounds');
  document.body.append(h('div', { id: 'ffx-root' }, toggle, panel));

  function open(show) {
    panel.hidden = !show;
    toggle.setAttribute('aria-expanded', String(show));
  }
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) { open(false); toggle.focus(); } });
  document.addEventListener('pointerdown', e => { if (!panel.hidden && !e.target.closest('#ffx-root')) open(false); });

  /* ---------- press animation on every button ---------- */
  const PRESSABLE = 'button, [role="button"], .btn, input[type="button"], input[type="submit"]';
  const press = t => {
    const b = t && t.closest && t.closest(PRESSABLE);
    if (!b || b.disabled || b.hasAttribute('data-no-fx') || reduceMotion()) return;
    b.classList.remove('ffx-press');
    void b.offsetWidth;                      // restart the animation on quick repeat clicks
    b.classList.add('ffx-press');
    clearTimeout(b._ffxTimer);
    b._ffxTimer = setTimeout(() => b.classList.remove('ffx-press'), 600);
  };
  document.addEventListener('pointerdown', e => press(e.target), { passive: true });
  document.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') press(e.target); });

  /* ---------- go ---------- */
  setDim();
  apply(state.id, false);
  window.addEventListener('load', () => { if (state.id !== 'default') hideLegacy(true); });
})();

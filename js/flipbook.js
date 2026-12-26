/* Moment Cut — 플립북 (flip book) + 꾸미기 "✨ 더 만들기" menu.
 *
 * 플립북: the session's frames become a paper flip book that riffles page by page. With 움직이는 네컷 clips
 * (MC.motion.clipsFor(): 4 × ~20 frames) every frame is a page; without them the 8 stills are the pages.
 * The book starts on a cover (the frame's title and colours) and ends on the finished 4-cut.
 * Everything is drawn here: a procedural paper texture, a binding, the page stack, and a page curl made of
 * texture-mapped triangles. Saved as a video (MP4/WebM through MediaRecorder on a canvas) or a GIF (lib/gifenc.js).
 * Nothing leaves the device.
 *
 * Also defines MC.editorMore — one "✨ 더 만들기" button in #slotEdit that opens a sheet of extra makers
 * (플립북, 입체 보기, 카드 만들기, 옷 색 맞춤, 날짜·날씨 도장 …), so the editor's button row stays short.
 *   MC.editorMore.add({id, icon, title, desc, onClick, order, when}) → {remove()} ; open(); close(); items()
 *   when(): true = available, or a string = why not (the tile shows it and stays disabled).
 *
 * Public: MC.flipbook = { open(), available(), pages(), makeVideo(onProgress, tok), makeGif(onProgress, tok), canVideo(), _t }
 */
(() => {
  'use strict';
  const tt = (s) => (window.MC && typeof window.MC.t === 'function' ? window.MC.t(s) : s);   // English UI (js/i18n.js)
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const $ = (s, r) => (r || document).querySelector(s);
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* ignore */ } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const reduceMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
  const stamp = () => { try { return MC.stamp(); } catch (e) { return String(Date.now()); } };
  const yieldUI = () => new Promise((r) => setTimeout(r, 0));
  function el(tag, props, kids) {
    const e = document.createElement(tag);
    for (const k in (props || {})) {
      const v = props[k];
      if (k === 'text') e.textContent = v; else if (k === 'class') e.className = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, ''); else if (v !== false && v != null) e.setAttribute(k, v);
    }
    (kids || []).forEach((c) => c != null && e.append(c));
    return e;
  }
  function trapFocus(m, card, onClose) {
    m.addEventListener('click', (e) => { if (e.target === m) onClose(); });
    m.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
      if (e.key !== 'Tab') return;
      const f = Array.from(card.querySelectorAll('button,input,select,textarea,a[href]')).filter((b) => !b.hidden && !b.disabled && b.offsetParent !== null);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    });
  }

  /* =====================================================================
   * MC.editorMore — the "✨ 더 만들기" sheet
   * ===================================================================== */
  if (!MC.editorMore) {
    const items = [];
    let btn = null, sheet = null, last = null;
    const framegen = () => document.body.classList.contains('mc-framegen');
    const sync = () => { if (btn) btn.hidden = framegen() || !items.length; };
    const close = () => {
      if (!sheet || sheet.m.hidden) return;
      sheet.m.hidden = true;
      try { last && last.focus && last.focus(); } catch (e) { /* ignore */ }
    };
    function build() {
      const m = el('div', { class: 'modal mcx-more', hidden: true, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mcxMoreT' });
      const card = el('div', { class: 'modal-card' });
      const grid = el('div', { class: 'mcx-grid', role: 'list' });
      card.append(el('button', { class: 'close', type: 'button', 'aria-label': '닫기', text: '✕', onclick: close }),
        el('h2', { id: 'mcxMoreT', text: '더 만들기' }),
        el('p', { text: '이 네컷으로 다른 것도 만들어 보세요.' }), grid);
      m.append(card); trapFocus(m, card, close); document.body.appendChild(m);
      sheet = { m, card, grid };
    }
    function fill() {
      sheet.grid.textContent = '';
      items.slice().sort((a, b) => a.order - b.order).forEach((it) => {
        let why = true;
        try { why = it.when ? it.when() : true; } catch (e) { why = true; }
        const off = why !== true && why !== undefined && why !== null && why !== false ? String(why) : (why === false ? '지금은 쓸 수 없어요' : '');
        const b = el('button', { type: 'button', class: 'mcx-tile', role: 'listitem', 'aria-disabled': off ? 'true' : null,
          onclick: () => {
            if (off) { toast(off); return; }
            close();
            try { it.onClick(); } catch (e) { console.warn('[more]', e); }
          } }, [el('span', { class: 'mcx-ic', 'aria-hidden': 'true', text: it.icon || '✨' }),
          el('span', { class: 'mcx-tx' }, [el('b', { text: it.title }), el('small', { text: off || (typeof it.desc === 'function' ? it.desc() : it.desc) || '' })])]);
        if (off) b.classList.add('off');
        sheet.grid.appendChild(b);
      });
    }
    function open() {
      if (!sheet) build();
      last = document.activeElement;
      fill();
      sheet.m.hidden = false;
      setTimeout(() => { const f = sheet.grid.querySelector('button:not(.off)') || sheet.card.querySelector('.close'); try { f.focus(); } catch (e) { /* ignore */ } }, 0);
    }
    const CSS = `
    .mcx-more .modal-card{max-width:560px}
    .mcx-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px;text-align:left}
    .mcx-tile{display:flex;align-items:center;gap:12px;min-height:64px;padding:12px 14px;border-radius:var(--mc-r-md,14px);border:1px solid var(--mc-border,rgba(255,255,255,.12));
      background:var(--mc-surface,rgba(255,255,255,.055));color:var(--mc-text,#f7f3ec);font:inherit;cursor:pointer;text-align:left}
    .mcx-tile:hover{background:var(--mc-surface-hover,rgba(255,255,255,.13))}
    .mcx-tile:focus-visible{outline:2px solid var(--mc-focus,#f2c14e);outline-offset:2px}
    .mcx-tile.off{opacity:.6;cursor:default}
    .mcx-ic{font-size:26px;line-height:1;flex:0 0 auto}
    .mcx-tx b{display:block;font-weight:600}
    .mcx-tx small{display:block;color:var(--mc-muted,#b6bdd5);font-size:var(--mc-fs-sm,13px);line-height:1.45;margin-top:2px}
    #mcxMoreBtn[hidden]{display:none}
    @media print{.mcx-more{display:none!important}}`;
    MC.editorMore = {
      add(o) {
        if (!o || !o.id || typeof o.onClick !== 'function') return null;
        const i = items.findIndex((x) => x.id === o.id); if (i >= 0) items.splice(i, 1);
        const it = { order: 50, ...o };
        items.push(it); sync();
        if (sheet && !sheet.m.hidden) fill();
        return { remove() { const j = items.indexOf(it); if (j >= 0) items.splice(j, 1); sync(); } };
      },
      open, close, items: () => items.map((x) => ({ id: x.id, title: x.title, order: x.order })),
      _sync: sync
    };
    MC.onReady(() => {
      const st = el('style', { id: 'mcx-more-css' }); st.textContent = CSS; (document.head || document.body).appendChild(st);
      const slot = $('#slotEdit');
      if (slot) {
        btn = el('button', { class: 'secondary', type: 'button', id: 'mcxMoreBtn', text: '✨ 더 만들기', 'aria-haspopup': 'dialog', onclick: open });
        slot.appendChild(btn);
      }
      sync();
    });
    MC.hooks.onEditor.push(sync);
    MC.hooks.onShow.push((id) => { if (id !== 's-edit') close(); else sync(); });
  }

  /* =====================================================================
   * 플립북
   * ===================================================================== */
  const MAXP = 64;                 // pages from motion clips (subsampled evenly)
  const FL = { coverHold: 0.9, coverFlip: 0.7, riffle: 0.1, stillHold: 0.32, stillFlip: 0.36, endHold: 1.8 };
  const FB = { gif: null, vid: null, busy: false };

  function filterOf(cfg) { const L = MC.FILTERS || []; return (L.find((f) => f.id === cfg.filter) || L[0] || {}).p || null; }
  function filteredImageData(im, p) {
    if (MC.motion && MC.motion._t && typeof MC.motion._t.applyFilter === 'function') { try { return MC.motion._t.applyFilter(im, p); } catch (e) { /* fall through */ } }
    return im;
  }

  /** Pages for the current selection: [{img: canvas, n}] — motion frames when available, else the stills. */
  function pages() {
    const st = MC.state; if (!st || !st.shots || !st.shots.length) return null;
    const cfg = st.cfg || {}, p = filterOf(cfg);
    let clips = null;
    try { clips = MC.motion && MC.motion.clipsFor ? MC.motion.clipsFor() : null; } catch (e) { clips = null; }
    if (clips && MC.motion.on && MC.motion.on() !== false) {
      const all = [];
      clips.forEach((c) => c.frames.forEach((f) => all.push(f)));
      const step = all.length > MAXP ? all.length / MAXP : 1, out = [];
      for (let i = 0; i < all.length && out.length < MAXP; i += step) out.push(all[Math.floor(i)]);
      return { kind: 'motion', list: out.map((im) => {
        const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
        c.getContext('2d').putImageData(p ? filteredImageData(im, p) : im, 0, 0); return c;
      }) };
    }
    const list = [];
    for (let i = 0; i < st.shots.length; i++) {
      let c = null;
      try { c = MC.filtered ? MC.filtered(i) : null; } catch (e) { c = null; }
      list.push(c || st.shots[i]);
    }
    return { kind: 'stills', list: list.filter(Boolean) };
  }
  function available() { const P = pages(); return !!(P && P.list.length >= 2); }
  function whyNot() {
    if (document.body.classList.contains('duo-guest')) return '같이 찍기에서는 촬영 버튼을 누른 쪽에서 만들 수 있어요.';
    const st = MC.state || {};
    if (!st.shots || st.shots.length < 2) return '먼저 사진을 찍어 주세요.';
    return true;
  }

  /* ---------- paper ---------- */
  function mulberry(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  let paperTile = null;
  function paper() {
    if (paperTile) return paperTile;
    const S = 256, c = document.createElement('canvas'); c.width = c.height = S;
    const x = c.getContext('2d'), r = mulberry(1229);
    x.fillStyle = '#f6f0e2'; x.fillRect(0, 0, S, S);
    const im = x.getImageData(0, 0, S, S), d = im.data;
    for (let i = 0; i < d.length; i += 4) { const n = (r() - 0.5) * 14; d[i] += n; d[i + 1] += n; d[i + 2] += n * 0.8; }
    x.putImageData(im, 0, 0);
    x.globalAlpha = 0.09; x.strokeStyle = '#8b7a5a'; x.lineWidth = 0.6;
    for (let i = 0; i < 70; i++) {          // fibres
      const px = r() * S, py = r() * S, a = r() * Math.PI * 2, l = 4 + r() * 14;
      x.beginPath(); x.moveTo(px, py); x.quadraticCurveTo(px + Math.cos(a) * l * 0.5 + r() * 3, py + Math.sin(a) * l * 0.5, px + Math.cos(a) * l, py + Math.sin(a) * l); x.stroke();
    }
    x.globalAlpha = 0.12; x.fillStyle = '#6b5a3e';
    for (let i = 0; i < 40; i++) { x.beginPath(); x.arc(r() * S, r() * S, 0.4 + r() * 0.8, 0, 7); x.fill(); }
    paperTile = c; return c;
  }
  function fillPaper(x, w, h) { const p = x.createPattern(paper(), 'repeat'); x.fillStyle = p || '#f6f0e2'; x.fillRect(0, 0, w, h); }

  function hexRgb(h) { const m = /^#?([0-9a-f]{6})$/i.exec(String(h || '')); if (!m) return null; const n = parseInt(m[1], 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
  function mix(a, b, t) { return a.map((v, i) => Math.round(v + (b[i] - v) * t)); }
  const rgb = (a) => `rgb(${a[0]},${a[1]},${a[2]})`;
  function palette() {
    const cfg = (MC.state && MC.state.cfg) || {};
    let top = null, bottom = null;
    try { const a = MC.ambience && MC.ambience.current && MC.ambience.current(); if (a) { top = a.top; bottom = a.bottom; } } catch (e) { /* ignore */ }
    const fx = cfg.bg === 'studio' && cfg.bgFx ? cfg.bgFx : null;
    const accent = hexRgb(cfg.titleColor) || [242, 193, 78];
    const base = hexRgb(fx && fx.c1) || hexRgb(cfg.bgColor) || [42, 77, 122];
    return { top: top || rgb(mix(base, [10, 14, 40], 0.55)), bottom: bottom || rgb(mix(base, [6, 8, 24], 0.78)), accent, base,
      cover: rgb(mix(base, [255, 255, 255], 0.06)), title: String(cfg.titleText || '').trim() || 'Moment Cut', msg: String(cfg.message || '').trim() };
  }

  /* ---------- page textures ---------- */
  function coverPage(PW, PH, pal) {
    const c = document.createElement('canvas'); c.width = PW; c.height = PH; const x = c.getContext('2d');
    x.fillStyle = pal.cover; x.fillRect(0, 0, PW, PH);
    x.globalAlpha = 0.18; fillPaper(x, PW, PH); x.globalAlpha = 1;
    const k = PW / 600;
    x.strokeStyle = rgb(pal.accent); x.globalAlpha = 0.75; x.lineWidth = 3 * k; x.strokeRect(26 * k, 26 * k, PW - 52 * k, PH - 52 * k);
    x.lineWidth = 1 * k; x.strokeRect(36 * k, 36 * k, PW - 72 * k, PH - 72 * k); x.globalAlpha = 1;
    x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = rgb(pal.accent);
    x.font = `italic 700 ${Math.round(22 * k)}px 'Playfair Display', Georgia, serif`;
    x.fillText('Moment Cut', PW / 2, PH * 0.24);
    let fs = 58 * k; x.font = `${Math.round(fs)}px 'Jua', 'IBM Plex Sans KR', sans-serif`;
    while (x.measureText(pal.title).width > PW * 0.8 && fs > 18) { fs *= 0.92; x.font = `${Math.round(fs)}px 'Jua', 'IBM Plex Sans KR', sans-serif`; }
    x.fillStyle = '#ffffff'; x.fillText(pal.title, PW / 2, PH * 0.5);
    x.font = `${Math.round(18 * k)}px 'IBM Plex Sans KR', sans-serif`; x.globalAlpha = 0.85;
    const d = new Date(), ds = `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
    x.fillText((pal.msg ? pal.msg + '  ·  ' : '') + ds, PW / 2, PH * 0.66);
    x.font = `${Math.round(15 * k)}px 'IBM Plex Sans KR', sans-serif`; x.globalAlpha = 0.7;
    x.fillText(tt('넘겨 보세요 →'), PW / 2, PH * 0.82); x.globalAlpha = 1;
    return c;
  }
  function photoPage(PW, PH, img, n, total) {
    const c = document.createElement('canvas'); c.width = PW; c.height = PH; const x = c.getContext('2d');
    fillPaper(x, PW, PH);
    const m = PW * 0.07, bw = PW - m * 1.6 - m * 0.2, bh = PH - m * 2.2;
    let w = bw, h = w * 3 / 4; if (h > bh) { h = bh; w = h * 4 / 3; }
    const px = (PW - w) / 2 + m * 0.2, py = m * 0.8;
    x.save(); x.shadowColor = 'rgba(60,40,10,.25)'; x.shadowBlur = 6; x.shadowOffsetY = 2;
    x.fillStyle = '#fff'; x.fillRect(px - 3, py - 3, w + 6, h + 6); x.restore();
    const iw = img.width, ih = img.height; let sw = iw, sh = iw * h / w; if (sh > ih) { sh = ih; sw = ih * w / h; }
    x.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, px, py, w, h);
    x.fillStyle = 'rgba(70,55,30,.55)'; x.textAlign = 'right'; x.textBaseline = 'alphabetic';
    x.font = `${Math.round(PW * 0.032)}px 'Jua', 'IBM Plex Sans KR', sans-serif`;
    x.fillText(`${n} / ${total}`, PW - m * 0.8, PH - m * 0.45);
    return c;
  }
  function finalPage(PW, PH, fin) {
    const c = document.createElement('canvas'); c.width = PW; c.height = PH; const x = c.getContext('2d');
    fillPaper(x, PW, PH);
    if (fin && fin.width) {
      const m = PW * 0.06, s = Math.min((PW - 2 * m) / fin.width, (PH - 2 * m) / fin.height), w = fin.width * s, h = fin.height * s;
      x.save(); x.shadowColor = 'rgba(40,25,5,.32)'; x.shadowBlur = 10; x.shadowOffsetY = 3;
      x.drawImage(fin, (PW - w) / 2, (PH - h) / 2, w, h); x.restore();
    }
    return c;
  }

  /* ---------- the scene ---------- */
  function buildScene(S, opts) {
    opts = opts || {};
    const P = pages(); if (!P || P.list.length < 2) return null;
    const pal = palette();
    const W = S, H = S, PW = Math.round(W * 0.8), PH = Math.round(PW * 0.82);
    const ox = Math.round((W - PW) / 2 + W * 0.015), oy = Math.round((H - PH) / 2 + H * 0.02);
    let fin = null; try { fin = opts.final !== false && MC.exportCanvas ? MC.exportCanvas() : null; } catch (e) { fin = null; }
    const tex = [coverPage(PW, PH, pal)];
    P.list.forEach((img, i) => tex.push(photoPage(PW, PH, img, i + 1, P.list.length)));
    if (fin) { tex.push(finalPage(PW, PH, fin)); fin.width = fin.height = 0; }
    // timeline
    const ev = []; let T = 0;
    const still = P.kind === 'stills';
    ev.push({ t: T, d: FL.coverHold, page: 0 }); T += FL.coverHold;
    for (let i = 0; i < tex.length - 1; i++) {
      const fd = i === 0 ? FL.coverFlip : still ? FL.stillFlip : FL.riffle;
      ev.push({ t: T, d: fd, page: i, flip: true }); T += fd;
      const hold = i === tex.length - 2 ? FL.endHold : still ? FL.stillHold : 0;
      if (hold) { ev.push({ t: T, d: hold, page: i + 1 }); T += hold; }
    }
    const dur = T;
    const bgGrad = (x) => {
      const g = x.createRadialGradient(W * 0.5, H * 0.42, W * 0.1, W * 0.5, H * 0.5, W * 0.75);
      g.addColorStop(0, pal.top); g.addColorStop(1, pal.bottom); x.fillStyle = g; x.fillRect(0, 0, W, H);
    };
    function at(t) {
      t = ((t % dur) + dur) % dur;
      let e = ev[ev.length - 1];
      for (let i = 0; i < ev.length; i++) { if (t < ev[i].t + ev[i].d) { e = ev[i]; break; } }
      return e.flip ? { page: e.page, p: Math.max(0, Math.min(1, (t - e.t) / e.d)) } : { page: e.page, p: 0 };
    }
    function stack(x, n, side) {   // page edges under the current page (right/bottom) or the flipped pile (left)
      const lines = Math.min(10, Math.ceil(n / 4));
      for (let i = lines; i >= 1; i--) {
        const d = i * 1.6 * (W / 720);
        x.fillStyle = i % 2 ? '#e9e1cf' : '#d9cfb8';
        if (side === 'r') x.fillRect(ox + d, oy + d, PW, PH);
        else x.fillRect(ox - d * 0.6, oy + d, 6, PH);
      }
    }
    // texture-mapped triangle: source (s0,s1,s2) → dest (d0,d1,d2)
    function tri(x, img, s0, s1, s2, d0, d1, d2) {
      x.save();
      x.beginPath(); x.moveTo(d0[0], d0[1]); x.lineTo(d1[0], d1[1]); x.lineTo(d2[0], d2[1]); x.closePath(); x.clip();
      const den = s0[0] * (s1[1] - s2[1]) + s1[0] * (s2[1] - s0[1]) + s2[0] * (s0[1] - s1[1]);
      if (Math.abs(den) < 1e-6) { x.restore(); return; }
      const a = (d0[0] * (s1[1] - s2[1]) + d1[0] * (s2[1] - s0[1]) + d2[0] * (s0[1] - s1[1])) / den;
      const b = (d0[1] * (s1[1] - s2[1]) + d1[1] * (s2[1] - s0[1]) + d2[1] * (s0[1] - s1[1])) / den;
      const c = (d0[0] * (s2[0] - s1[0]) + d1[0] * (s0[0] - s2[0]) + d2[0] * (s1[0] - s0[0])) / den;
      const d = (d0[1] * (s2[0] - s1[0]) + d1[1] * (s0[0] - s2[0]) + d2[1] * (s1[0] - s0[0])) / den;
      const e = (d0[0] * (s1[0] * s2[1] - s2[0] * s1[1]) + d1[0] * (s2[0] * s0[1] - s0[0] * s2[1]) + d2[0] * (s0[0] * s1[1] - s1[0] * s0[1])) / den;
      const f = (d0[1] * (s1[0] * s2[1] - s2[0] * s1[1]) + d1[1] * (s2[0] * s0[1] - s0[0] * s2[1]) + d2[1] * (s0[0] * s1[1] - s1[0] * s0[1])) / den;
      x.transform(a, b, c, d, e, f);
      x.drawImage(img, 0, 0);
      x.restore();
    }
    const NS = opts.strips || 18;
    // the curling page: each column u turns by its own angle; the lower corner leads.
    function curl(x, img, p) {
      const th = p * Math.PI;
      const ang = (u, v) => Math.min(Math.PI, th * (0.55 + 0.9 * u) * (1 + 0.22 * v * Math.sin(p * Math.PI)));
      const pt = (u, v) => {
        const a = ang(u, v), cos = Math.cos(a), sin = Math.sin(a);
        const lift = 1 + 0.07 * sin * u;                    // nearer the eye → slightly bigger
        return [ox + u * PW * cos, oy + PH / 2 + (v - 0.5) * PH * lift - sin * u * PW * 0.035, cos, sin];
      };
      const pts = [];
      for (let i = 0; i <= NS; i++) { const u = i / NS; pts.push([pt(u, 0), pt(u, 1)]); }
      // soft shadow on the page below, along the moving edge
      const edge = pts[NS];
      const ex = Math.max(edge[0][0], edge[1][0]);
      if (p > 0 && p < 1) {
        const sw = PW * 0.18 * Math.sin(p * Math.PI);
        const g = x.createLinearGradient(ex, 0, ex + sw, 0);
        g.addColorStop(0, 'rgba(0,0,0,' + (0.28 * Math.sin(p * Math.PI)).toFixed(3) + ')'); g.addColorStop(1, 'rgba(0,0,0,0)');
        x.save(); x.beginPath(); x.rect(ox, oy, PW, PH); x.clip(); x.fillStyle = g; x.fillRect(ex, oy, sw + 1, PH); x.restore();
      }
      for (let i = 0; i < NS; i++) {
        const [a0, a1] = pts[i], [b0, b1] = pts[i + 1];
        const cos = (a0[2] + b0[2]) / 2;
        if (cos <= 0.015) continue;                         // edge-on or turned past the spine: hidden in the pile
        const u0 = i / NS * PW, u1 = (i + 1) / NS * PW, ov = 1.2;
        tri(x, img, [u0, 0], [u1 + ov, 0], [u0, PH], [a0[0], a0[1]], [b0[0] + ov, b0[1]], [a1[0], a1[1]]);
        tri(x, img, [u1 + ov, 0], [u1 + ov, PH], [u0, PH], [b0[0] + ov, b0[1]], [b1[0] + ov, b1[1]], [a1[0], a1[1]]);
        const sin = (a0[3] + b0[3]) / 2, shade = Math.max(0, 0.42 * sin - 0.05 * (1 - cos));
        if (shade > 0.01) {
          x.beginPath(); x.moveTo(a0[0], a0[1]); x.lineTo(b0[0] + ov, b0[1]); x.lineTo(b1[0] + ov, b1[1]); x.lineTo(a1[0], a1[1]); x.closePath();
          x.fillStyle = `rgba(30,20,5,${shade.toFixed(3)})`; x.fill();
          const hl = Math.max(0, Math.sin(th * 2) * 0.12 * (1 - i / NS));
          if (hl > 0.01) { x.fillStyle = `rgba(255,255,255,${hl.toFixed(3)})`; x.fill(); }
        }
      }
    }
    function draw(x, t) {
      const s = at(t);
      x.setTransform(1, 0, 0, 1, 0, 0);
      bgGrad(x);
      // shadow of the book
      x.save(); x.shadowColor = 'rgba(0,0,0,.45)'; x.shadowBlur = W * 0.04; x.shadowOffsetY = W * 0.012;
      x.fillStyle = '#e9e1cf'; x.fillRect(ox, oy, PW, PH); x.restore();
      stack(x, tex.length - s.page - 1, 'r');
      stack(x, s.page, 'l');
      const under = s.p > 0 ? tex[Math.min(tex.length - 1, s.page + 1)] : tex[s.page];
      x.drawImage(under, ox, oy);
      if (s.p > 0) curl(x, tex[s.page], s.p);
      // binding: a cloth strip and three rings
      const bw = Math.max(8, W * 0.022);
      x.fillStyle = rgb(mix(pal.base, [20, 16, 12], 0.5)); x.fillRect(ox - bw * 0.7, oy - 2, bw, PH + 4);
      x.fillStyle = 'rgba(255,255,255,.12)'; x.fillRect(ox - bw * 0.7, oy - 2, bw * 0.3, PH + 4);
      for (let i = 0; i < 3; i++) {
        const ry = oy + PH * (0.2 + i * 0.3);
        x.beginPath(); x.ellipse(ox - bw * 0.2, ry, bw * 0.55, bw * 0.95, 0, 0, Math.PI * 2);
        x.strokeStyle = '#c9ced8'; x.lineWidth = Math.max(2, W * 0.005); x.stroke();
      }
    }
    return { W, H, dur, draw, count: tex.length, kind: P.kind, free() { tex.forEach((c) => { c.width = c.height = 0; }); } };
  }

  /* ---------- export ---------- */
  function videoMime() {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return null;
    const list = ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    for (const m of list) { try { if (MediaRecorder.isTypeSupported(m)) return m; } catch (e) { /* ignore */ } }
    return null;
  }
  function canVideo() { return !!(videoMime() && typeof HTMLCanvasElement !== 'undefined' && HTMLCanvasElement.prototype.captureStream); }
  function sig() {
    const st = MC.state || {};
    let cl = null; try { cl = MC.motion && MC.motion.clipsFor ? MC.motion.clipsFor() : null; } catch (e) { cl = null; }
    try { return JSON.stringify([st.cfg, st.stickers, st.selected, (st.shots || []).length, cl ? cl.map((c) => c.id) : null]); } catch (e) { return String(Math.random()); }
  }

  async function makeVideo(onProg, tok) {
    tok = tok || {};
    const key = sig();
    if (FB.vid && FB.vid.sig === key) return FB.vid.blob;
    const mime = videoMime(); if (!mime || !canVideo()) throw new Error('novideo');
    const sc = buildScene(720); if (!sc) throw new Error('nopages');
    const c = document.createElement('canvas'); c.width = sc.W; c.height = sc.H;
    const x = c.getContext('2d'); sc.draw(x, 0);
    const chunks = []; let mr = null, stream = null;
    try {
      stream = c.captureStream(30);
      mr = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 3500000 });
      mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      const stopped = new Promise((r) => { mr.onstop = r; });
      mr.start(250);
      const t0 = performance.now(), fps = 30, n = Math.ceil(sc.dur * fps);
      for (let j = 0; j <= n; j++) {
        if (tok.cancel) break;
        sc.draw(x, Math.min(sc.dur - 0.001, j / fps));
        if (onProg) onProg(j / n);
        const due = t0 + (j + 1) * 1000 / fps;
        await sleep(Math.max(0, due - performance.now()));
      }
      await sleep(120);
      try { mr.stop(); } catch (e) { /* ignore */ }
      await Promise.race([stopped, sleep(3000)]);
    } finally {
      try { stream && stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ }
      sc.free(); c.width = c.height = 0;
    }
    if (tok.cancel || !chunks.length) return null;
    const type = ((mr && mr.mimeType) || mime).split(';')[0];
    const blob = new Blob(chunks, { type });
    if (sig() === key) FB.vid = { sig: key, blob, name: `momentcut-flipbook-${stamp()}.${type.includes('mp4') ? 'mp4' : 'webm'}` };
    return blob;
  }

  let GIF_LIMIT = 5 * 1024 * 1024;
  async function makeGif(onProg, tok) {
    tok = tok || {};
    const key = sig();
    if (FB.gif && FB.gif.sig === key) return FB.gif.blob;
    if (!window.MCGif) throw new Error('nogif');
    let size = 360, fps = 12, tol = 10;
    for (let attempt = 0; attempt < 3; attempt++) {
      const sc = buildScene(size, { strips: 12 }); if (!sc) throw new Error('nopages');
      const c = document.createElement('canvas'); c.width = sc.W; c.height = sc.H; const x = c.getContext('2d', { willReadFrequently: true }) || c.getContext('2d');
      const n = Math.ceil(sc.dur * fps), frame = (j) => { sc.draw(x, Math.min(sc.dur - 0.001, j / fps)); return x.getImageData(0, 0, sc.W, sc.H).data; };
      const samples = [frame(0), frame(Math.floor(n * 0.4)), frame(n - 1)];
      const enc = new window.MCGif.Encoder(sc.W, sc.H, { palette: window.MCGif.palette(samples, 255), loop: 0, tolerance: tol });
      let aborted = false;
      for (let j = 0; j < n; j++) {
        if (tok.cancel) { sc.free(); return null; }
        enc.addFrame(frame(j), { delay: Math.round(1000 / fps) });
        if (onProg) onProg((j + 1) / n, attempt);
        if (attempt < 2 && j >= 10 && enc.size() / (j + 1) * n > GIF_LIMIT * 1.08) { aborted = true; break; }
        if (j % 3 === 0) await yieldUI();
      }
      sc.free(); c.width = c.height = 0;
      if (!aborted) {
        const bytes = enc.finish();
        if (bytes.length <= GIF_LIMIT || attempt === 2) {
          const blob = new Blob([bytes], { type: 'image/gif' });
          if (sig() === key) FB.gif = { sig: key, blob, name: `momentcut-flipbook-${stamp()}.gif` };
          return blob;
        }
      }
      size = Math.round(size * 0.8); fps = Math.max(8, fps - 2); tol += 6;
    }
    return null;
  }

  if (Array.isArray(MC.hooks.files)) {
    MC.hooks.files.push(() => {
      const key = sig(), out = [];
      if (FB.vid && FB.vid.sig === key) out.push({ name: FB.vid.name, type: FB.vid.blob.type, blob: FB.vid.blob });
      else if (FB.gif && FB.gif.sig === key) out.push({ name: FB.gif.name, type: 'image/gif', blob: FB.gif.blob });
      return out;
    });
  }
  MC.hooks.onReset.push(() => { FB.gif = FB.vid = null; });

  /* ---------- UI ---------- */
  const CSS = `
  .mcfb-modal .modal-card{max-width:560px;padding:26px 22px 22px}
  .mcfb-prev{position:relative;display:flex;justify-content:center;margin:4px auto 12px}
  .mcfb-prev canvas{display:block;width:min(100%,46vh,420px);height:auto;aspect-ratio:1;border-radius:var(--mc-r-md,14px);box-shadow:var(--mc-shadow-photo,0 18px 50px rgba(0,0,0,.55))}
  .mcfb-play{position:absolute;right:8px;bottom:8px;min-width:44px;min-height:44px;border-radius:var(--mc-r-pill,999px);border:1px solid rgba(255,255,255,.3);background:rgba(6,10,28,.66);color:#fff;font:inherit;font-size:var(--mc-fs-sm,13px);padding:6px 14px;cursor:pointer}
  .mcfb-prog{margin:0 0 12px}
  .mcfb-prog[hidden]{display:none}
  .mcfb-prog .bar{height:8px;border-radius:999px;background:var(--mc-surface-2,rgba(255,255,255,.09));overflow:hidden}
  .mcfb-prog .bar i{display:block;height:100%;width:0;background:linear-gradient(90deg,var(--mc-gold-lo,#c48c28),var(--mc-gold,#f2c14e))}
  .mcfb-prog span{display:block;margin-top:6px;font-size:var(--mc-fs-sm,13px);color:var(--mc-muted,#b6bdd5)}
  .mcfb-row{display:flex;flex-wrap:wrap;gap:8px;justify-content:center}
  .mcfb-row > button{flex:1 1 180px;min-height:48px}
  .mcfb-row > button[hidden]{display:none}
  @media print{.mcfb-modal{display:none!important}}`;
  let ui = null, play = null, job = null;
  function buildModal() {
    const m = el('div', { class: 'modal mcfb-modal', hidden: true, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mcfbT' });
    const card = el('div', { class: 'modal-card' });
    const cv = el('canvas', { role: 'img', 'aria-label': '플립북 미리 보기' });
    const playB = el('button', { class: 'mcfb-play', type: 'button', text: '▶ 넘겨 보기', 'aria-pressed': 'false', onclick: togglePlay });
    const bar = el('i'), status = el('span', { 'aria-live': 'polite' });
    const prog = el('div', { class: 'mcfb-prog', hidden: true }, [el('div', { class: 'bar' }, [bar]), status]);
    const vidB = el('button', { class: 'primary', type: 'button', text: '🎬 영상으로 저장', onclick: onVid });
    const gifB = el('button', { class: 'secondary', type: 'button', text: '💾 GIF로 저장', onclick: onGif });
    const note = el('p', { class: 'small' });
    card.append(el('button', { class: 'close', type: 'button', 'aria-label': '닫기', text: '✕', onclick: closeModal }),
      el('h2', { id: 'mcfbT', text: '플립북' }), el('p', { class: 'mcfb-sub' }),
      el('div', { class: 'mcfb-prev' }, [cv, playB]), prog, el('div', { class: 'mcfb-row' }, [vidB, gifB]), note);
    m.append(card); trapFocus(m, card, closeModal); document.body.appendChild(m);
    ui = { m, card, cv, playB, prog, bar, status, vidB, gifB, note, sub: card.querySelector('.mcfb-sub'), last: null };
  }
  function setProg(p, text) {
    if (!ui) return;
    if (p == null) { ui.prog.hidden = true; return; }
    ui.prog.hidden = false; ui.bar.style.width = Math.round(Math.max(0, Math.min(1, p)) * 100) + '%';
    if (text != null) ui.status.textContent = text;
  }
  const kb = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB';
  function stopPlay() { if (play && play.raf) { cancelAnimationFrame(play.raf); play.raf = 0; } if (ui) { ui.playB.textContent = '▶ 넘겨 보기'; ui.playB.setAttribute('aria-pressed', 'false'); } }
  function startPlay() {
    if (!play) return;
    stopPlay();
    const t0 = performance.now() - play.t * 1000;
    const step = (now) => { play.t = (now - t0) / 1000; play.sc.draw(play.x, play.t % play.sc.dur); play.raf = requestAnimationFrame(step); };
    play.raf = requestAnimationFrame(step);
    ui.playB.textContent = '⏸ 멈춤'; ui.playB.setAttribute('aria-pressed', 'true');
  }
  function togglePlay() { if (!play) return; if (play.raf) stopPlay(); else startPlay(); }
  function setBusy(b) { FB.busy = b; if (ui) { ui.vidB.disabled = b; ui.gifB.disabled = b; } }
  function openModal() {
    const why = whyNot();
    if (why !== true) { toast(why); return; }
    if (!ui) buildModal();
    ui.last = document.activeElement;
    ui.m.hidden = false;
    const sc = buildScene(Math.min(720, Math.round(420 * Math.min(2, window.devicePixelRatio || 1))));
    if (!sc) { closeModal(); toast('사진이 두 장 이상 있어야 만들 수 있어요'); return; }
    ui.cv.width = sc.W; ui.cv.height = sc.H;
    play = { sc, x: ui.cv.getContext('2d'), t: 0, raf: 0 };
    sc.draw(play.x, 0);
    ui.sub.textContent = sc.kind === 'motion' ? `움직이는 네컷 ${sc.count - 2}장을 종이 만화처럼 넘겨요. 마지막 장은 완성한 네컷이에요.`
      : `찍은 ${sc.count - 2}장을 한 장씩 넘겨요. 움직이는 네컷을 켜고 찍으면 더 부드럽게 움직여요.`;
    ui.vidB.hidden = !canVideo(); ui.gifB.className = canVideo() ? 'secondary' : 'primary';
    ui.note.textContent = `${Math.round(sc.dur)}초쯤 돼요. 영상은 만드는 데 그만큼 걸려요. 이 기기 안에서만 만들어요.`;
    setProg(null);
    if (!reduceMotion()) startPlay();
    setTimeout(() => { try { (canVideo() ? ui.vidB : ui.gifB).focus(); } catch (e) { /* ignore */ } }, 0);
  }
  function closeModal() {
    if (!ui || ui.m.hidden) return;
    if (job) job.cancel = true;
    stopPlay(); if (play) { play.sc.free(); play = null; }
    ui.m.hidden = true; setBusy(false);
    try { ui.last && ui.last.focus && ui.last.focus(); } catch (e) { /* ignore */ }
  }
  async function run(kind) {
    const have = kind === 'gif' ? FB.gif : FB.vid;
    let blob = have && have.sig === sig() ? have.blob : null;
    if (!blob) {
      if (job) job.cancel = true;
      const tok = job = { cancel: false };
      setBusy(true);
      setProg(0, kind === 'gif' ? 'GIF를 만드는 중이에요… 0%' : '영상을 만드는 중이에요… 0%');
      try {
        blob = kind === 'gif'
          ? await makeGif((p, again) => setProg(p, `${again ? '크기를 줄여서 다시 만드는 중이에요' : 'GIF를 만드는 중이에요'}… ${Math.round(p * 100)}%`), tok)
          : await makeVideo((p) => setProg(p, `영상을 만드는 중이에요… ${Math.round(p * 100)}%`), tok);
      } catch (e) { console.warn('[flipbook]', e); blob = null; }
      finally { if (job === tok) { job = null; setBusy(false); } }
      if (tok.cancel) return;
      if (!blob) { setProg(null); toast(kind === 'gif' ? 'GIF를 만들지 못했어요. 다시 눌러 주세요' : '이 브라우저에서는 영상을 만들지 못했어요. GIF로 저장해 주세요'); return; }
      setProg(1, `${kind === 'gif' ? 'GIF' : '영상'} 준비됐어요 · ${kb(blob.size)}`);
      if (MC.IS_TOUCH) { toast('다 만들었어요. 한 번 더 누르면 저장해요'); return; }   // a fresh tap keeps the share sheet allowed
    }
    const name = (kind === 'gif' ? FB.gif : FB.vid) ? (kind === 'gif' ? FB.gif : FB.vid).name : `momentcut-flipbook-${stamp()}.${kind === 'gif' ? 'gif' : 'mp4'}`;
    const ok = await MC.saveBlob(blob, name);
    if (ok) toast(MC.IS_TOUCH ? '공유 창에서 저장을 누르면 사진첩에 들어가요' : '플립북을 저장했어요');
  }
  const onVid = () => run('vid'), onGif = () => run('gif');

  MC.onReady(() => {
    const st = el('style', { id: 'mcfb-css' }); st.textContent = CSS; (document.head || document.body).appendChild(st);
    if (MC.editorMore) MC.editorMore.add({ id: 'flipbook', icon: '📖', title: '플립북', desc: '찍은 장면을 종이 만화처럼 넘기는 영상', order: 10, when: whyNot, onClick: openModal });
  });
  MC.hooks.onShow.push((id) => { if (id !== 's-edit') closeModal(); });

  MC.flipbook = { open: openModal, available, pages, makeVideo, makeGif, canVideo,
    _t: { buildScene, paper, palette, sig, FB, FL, setLimit: (n) => { GIF_LIMIT = n; }, whyNot } };
})();

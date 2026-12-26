/* Moment Cut — 입체 보기 (tilt / parallax viewer).
 *
 * The finished 4-cut is split into three layers and shown with a subtle parallax:
 *   photos (behind the frame, they slide the other way) · frame (background, decorations, text) · stickers (in front).
 * The photo layer is read through MC.hooks.layer (stage 'photos': background + photos, before decorations); the frame
 * layer is the finished frame with the plain photo pixels cut out of the photo slots; stickers are drawn on their own.
 * Without the layer hook the photos simply move inside their slots.
 * Input: tilt the phone (DeviceOrientation; on iOS the permission is asked from the button tap), move the mouse, or
 * drag. With no input the card sways gently (not with prefers-reduced-motion). "영상으로 저장" records a 3-second
 * loop (MediaRecorder on a canvas; GIF when the browser can't record). Nothing leaves the device.
 *
 * Public: MC.tilt = { open(), layers(scale) → {W,H,frame,photos,stickers,slots}, draw(ctx, layers, tx, ty), makeLoop(onProgress, tok), _t }
 */
(() => {
  'use strict';
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const $ = (s, r) => (r || document).querySelector(s);
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* ignore */ } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const reduceMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
  const stamp = () => { try { return MC.stamp(); } catch (e) { return String(Date.now()); } };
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

  /* ---------------- layers ---------------- */
  let grab = null;   // {canvas, snap} while we compose for the viewer
  const HAS_LAYER = Array.isArray(MC.hooks.layer);
  if (HAS_LAYER) {
    MC.hooks.layer.push((ctx, L, cfg, o) => {
      if (!grab || !o || o.stage !== 'photos' || ctx.canvas !== grab.canvas) return;
      const c = document.createElement('canvas'); c.width = ctx.canvas.width; c.height = ctx.canvas.height;
      c.getContext('2d').drawImage(ctx.canvas, 0, 0);
      grab.snap = c;
    });
  }
  const EMOJI_FONT = "'Apple Color Emoji','Segoe UI Emoji','Noto Color Emoji',sans-serif";
  function lum(hex) { const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '')); if (!m) return 1; const n = parseInt(m[1], 16); return (0.299 * (n >> 16 & 255) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) / 255; }
  /** Same drawing as the core's sticker pass. */
  function drawStickers(ctx, L, list) {
    (list || []).forEach((st) => {
      ctx.save(); ctx.translate(st.x * L.W, st.y * L.H); ctx.rotate(st.r || 0); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      if (st.t === 'text') {
        ctx.font = `${st.s}px 'Jua', 'Apple SD Gothic Neo', sans-serif`; ctx.lineWidth = st.s * 0.14;
        ctx.strokeStyle = lum(st.c) > 0.55 ? 'rgba(0,0,0,.45)' : 'rgba(255,255,255,.9)'; ctx.lineJoin = 'round';
        ctx.strokeText(st.e, 0, 0); ctx.fillStyle = st.c; ctx.fillText(st.e, 0, 0);
      } else if (st.a) { const A = MC.ART; if (A && typeof A[st.a] === 'function') A[st.a](ctx, st.s); }
      else { ctx.font = `${st.s}px ${EMOJI_FONT}`; ctx.fillText(st.e, 0, 0); }
      ctx.restore();
    });
  }
  function layers(scale) {
    const st = MC.state; if (!st || !st.cfg) return null;
    const cfg = st.cfg, L = MC.getLayout(cfg.layout, cfg);
    let imgs = []; try { imgs = MC.images ? MC.images() : []; } catch (e) { imgs = []; }
    const full = document.createElement('canvas');
    grab = { canvas: full, snap: null };
    try { MC.compose(full, cfg, imgs, { scale, stickers: [], active: -1, bgImg: st.bgImg || null }); }
    finally { /* keep grab until read */ }
    const snap = grab.snap || full; grab = null;
    const W = full.width, H = full.height;
    const slots = L.slots.map((s) => ({ x: Math.round(s.x * scale), y: Math.round(s.y * scale), w: Math.round(s.w * scale), h: Math.round(s.h * scale) }));
    // frame layer: the finished frame with the plain photo pixels removed from the slots
    const frame = document.createElement('canvas'); frame.width = W; frame.height = H;
    const fx = frame.getContext('2d', { willReadFrequently: true }) || frame.getContext('2d');
    fx.drawImage(full, 0, 0);
    let photos = snap;
    if (snap !== full) {
      const sx = snap.getContext('2d', { willReadFrequently: true }) || snap.getContext('2d');
      slots.forEach((r) => {
        const a = fx.getImageData(r.x, r.y, r.w, r.h), b = sx.getImageData(r.x, r.y, r.w, r.h), d = a.data, e = b.data;
        for (let i = 0; i < d.length; i += 4) {
          if (Math.abs(d[i] - e[i]) + Math.abs(d[i + 1] - e[i + 1]) + Math.abs(d[i + 2] - e[i + 2]) < 10) d[i + 3] = 0;
        }
        fx.putImageData(a, r.x, r.y);
      });
    } else {
      // no layer hook: photos are the slot areas of the finished frame, the frame keeps them as a backdrop
      photos = full;
    }
    const stk = document.createElement('canvas'); stk.width = W; stk.height = H;
    const sxc = stk.getContext('2d'); sxc.setTransform(scale, 0, 0, scale, 0, 0);
    drawStickers(sxc, L, st.stickers || []);
    const hasStickers = !!(st.stickers && st.stickers.length);
    return { W, H, frame, photos, stickers: hasStickers ? stk : null, slots, separated: snap !== full, free() { [full, frame, stk].forEach((c) => { c.width = c.height = 0; }); if (snap !== full) { snap.width = snap.height = 0; } } };
  }

  /** Draw the card for a tilt (tx, ty in −1..1). */
  function draw(ctx, Ls, tx, ty, opts) {
    opts = opts || {};
    const W = Ls.W, H = Ls.H, D = Math.min(W, H) * (opts.depth || 0.018);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    // photos: zoomed a little so they can slide inside their slots without showing the edge
    if (Ls.separated) ctx.drawImage(Ls.frame, 0, 0);   // frame behind too, so antialiased edges stay clean
    Ls.slots.forEach((r) => {
      const z = 1.07, mx = r.w * (z - 1) / 2, my = r.h * (z - 1) / 2;
      const ox = clamp(-tx * D * 1.3, -mx, mx), oy = clamp(-ty * D * 1.3, -my, my);
      ctx.save(); ctx.beginPath(); ctx.rect(r.x, r.y, r.w, r.h); ctx.clip();
      ctx.drawImage(Ls.photos, r.x, r.y, r.w, r.h, r.x - mx + ox, r.y - my + oy, r.w * z, r.h * z);
      ctx.restore();
    });
    if (Ls.separated) ctx.drawImage(Ls.frame, 0, 0);
    else {   // older core: redraw everything outside the slots on top
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W, H); Ls.slots.forEach((r) => ctx.rect(r.x + r.w, r.y, -r.w, r.h)); ctx.clip('evenodd');
      ctx.drawImage(Ls.frame, 0, 0); ctx.restore();
    }
    if (Ls.stickers) {
      ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.28)'; ctx.shadowBlur = D * 0.9; ctx.shadowOffsetX = -tx * D * 0.5; ctx.shadowOffsetY = D * 0.5 - ty * D * 0.3;
      ctx.drawImage(Ls.stickers, tx * D * 1.6, ty * D * 1.6); ctx.restore();
    }
    // light sheen that follows the tilt
    const g = ctx.createLinearGradient(W * (0.5 - tx * 0.6) - W * 0.4, H * (0.5 - ty * 0.6) - H * 0.4, W * (0.5 - tx * 0.6) + W * 0.4, H * (0.5 - ty * 0.6) + H * 0.4);
    const a = 0.05 + 0.1 * Math.min(1, Math.hypot(tx, ty));
    g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.5, `rgba(255,255,255,${a.toFixed(3)})`); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }

  /* ---------------- loop export ---------------- */
  function videoMime() {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return null;
    for (const m of ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) { try { if (MediaRecorder.isTypeSupported(m)) return m; } catch (e) { /* ignore */ } }
    return null;
  }
  const canVideo = () => !!(videoMime() && typeof HTMLCanvasElement !== 'undefined' && HTMLCanvasElement.prototype.captureStream);
  const LOOP = 3;   // seconds
  const pathAt = (t) => { const a = t / LOOP * Math.PI * 2; return [Math.sin(a) * 0.85, Math.cos(a) * 0.55]; };
  async function makeLoop(onProg, tok) {
    tok = tok || {};
    const L = MC.getLayout(MC.state.cfg.layout, MC.state.cfg);
    if (canVideo()) {
      const sc = Math.min(720 / L.W, 1280 / L.H);
      const Ls = layers(sc); if (!Ls) throw new Error('nolayers');
      const c = document.createElement('canvas'); c.width = Ls.W & ~1; c.height = Ls.H & ~1;
      const x = c.getContext('2d'); draw(x, Ls, 0, 0.55);
      const mime = videoMime(), chunks = []; let mr = null, stream = null;
      try {
        stream = c.captureStream(30);
        mr = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 3000000 });
        mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
        const stopped = new Promise((r) => { mr.onstop = r; });
        mr.start(250);
        const n = LOOP * 30 * 2, t0 = performance.now();     // two loops: players that skip the first frames still loop smoothly
        for (let j = 0; j <= n; j++) {
          if (tok.cancel) break;
          const [tx, ty] = pathAt(j / 30); draw(x, Ls, tx, ty);
          if (onProg) onProg(j / n);
          await sleep(Math.max(0, t0 + (j + 1) * 1000 / 30 - performance.now()));
        }
        await sleep(100);
        try { mr.stop(); } catch (e) { /* ignore */ }
        await Promise.race([stopped, sleep(3000)]);
      } finally { try { stream && stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ } Ls.free(); c.width = c.height = 0; }
      if (tok.cancel || !chunks.length) return null;
      const type = ((mr && mr.mimeType) || mime).split(';')[0];
      return { blob: new Blob(chunks, { type }), name: `momentcut-3d-${stamp()}.${type.includes('mp4') ? 'mp4' : 'webm'}` };
    }
    if (!window.MCGif) throw new Error('noexport');
    const sc = Math.min(360 / L.W, 540 / L.H), Ls = layers(sc); if (!Ls) throw new Error('nolayers');
    const c = document.createElement('canvas'); c.width = Ls.W; c.height = Ls.H; const x = c.getContext('2d', { willReadFrequently: true }) || c.getContext('2d');
    const n = 30, frames = [];
    for (let j = 0; j < n; j++) { const [tx, ty] = pathAt(j / n * LOOP); draw(x, Ls, tx, ty); frames.push(x.getImageData(0, 0, c.width, c.height).data); if (onProg) onProg(j / n * 0.5); }
    const enc = new window.MCGif.Encoder(c.width, c.height, { palette: window.MCGif.palette([frames[0], frames[n >> 1]], 255), loop: 0, tolerance: 6 });
    for (let j = 0; j < n; j++) { if (tok.cancel) break; enc.addFrame(frames[j], { delay: 100 }); if (onProg) onProg(0.5 + (j + 1) / n * 0.5); if (j % 4 === 0) await sleep(0); }
    Ls.free(); c.width = c.height = 0;
    if (tok.cancel) return null;
    return { blob: new Blob([enc.finish()], { type: 'image/gif' }), name: `momentcut-3d-${stamp()}.gif` };
  }

  /* ---------------- viewer ---------------- */
  const CSS = `
  .mct-modal .modal-card{max-width:620px;padding:24px 20px 20px}
  .mct-stage{position:relative;display:flex;justify-content:center;align-items:center;margin:4px auto 14px;perspective:900px;touch-action:none;min-height:160px;padding:10px}
  .mct-stage canvas{display:block;max-width:100%;max-height:min(58vh,620px);width:auto;height:auto;border-radius:6px;box-shadow:var(--mc-shadow-photo,0 18px 50px rgba(0,0,0,.55));
    transform-style:preserve-3d;will-change:transform}
  .mct-hint{font-size:var(--mc-fs-sm,13px);color:var(--mc-muted,#b6bdd5);margin:0 0 10px}
  .mct-row{display:flex;flex-wrap:wrap;gap:8px;justify-content:center}
  .mct-row > button{flex:1 1 170px;min-height:48px}
  .mct-row > button[hidden]{display:none}
  .mct-prog{font-size:var(--mc-fs-sm,13px);color:var(--mc-muted,#b6bdd5);min-height:1.4em;margin:8px 0 0}
  @media print{.mct-modal{display:none!important}}`;
  let ui = null, V = null, job = null, saved = null;
  function build() {
    const m = el('div', { class: 'modal mct-modal', hidden: true, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mctT' });
    const card = el('div', { class: 'modal-card' });
    const cv = el('canvas', { role: 'img', 'aria-label': '입체로 움직이는 완성 네컷' });
    const stage = el('div', { class: 'mct-stage' }, [cv]);
    const hint = el('p', { class: 'mct-hint', 'aria-live': 'polite' });
    const tiltB = el('button', { class: 'secondary', type: 'button', text: '📱 기울여서 보기', onclick: enableTilt });
    const vidB = el('button', { class: 'primary', type: 'button', text: '🎬 영상으로 저장', onclick: onSave });
    const prog = el('p', { class: 'mct-prog', 'aria-live': 'polite' });
    card.append(el('button', { class: 'close', type: 'button', 'aria-label': '닫기', text: '✕', onclick: close }),
      el('h2', { id: 'mctT', text: '입체 보기' }), hint, stage, el('div', { class: 'mct-row' }, [tiltB, vidB]), prog);
    m.append(card);
    m.addEventListener('click', (e) => { if (e.target === m) close(); });
    m.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
      if (e.key !== 'Tab') return;
      const f = Array.from(card.querySelectorAll('button')).filter((b) => !b.hidden && !b.disabled && b.offsetParent !== null);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    });
    const pt = (e) => {
      const r = cv.getBoundingClientRect(); if (!r.width) return;
      V.tx = clamp(((e.clientX - r.left) / r.width - 0.5) * 2, -1, 1); V.ty = clamp(((e.clientY - r.top) / r.height - 0.5) * 2, -1, 1);
      V.lastInput = performance.now(); V.src = 'pointer';
    };
    stage.addEventListener('pointermove', (e) => { if (!V || V.src === 'orient') return; if (e.pointerType === 'mouse' || e.buttons) pt(e); });
    stage.addEventListener('pointerdown', (e) => { if (!V || V.src === 'orient') return; pt(e); });
    stage.addEventListener('pointerleave', () => { if (V && V.src === 'pointer') { V.tx = 0; V.ty = 0; } });
    document.body.appendChild(m);
    ui = { m, card, cv, stage, hint, tiltB, vidB, prog, last: null };
  }
  const hasOrient = () => typeof window.DeviceOrientationEvent !== 'undefined' && (MC.IS_TOUCH || ('ontouchstart' in window));
  function onOrient(e) {
    if (!V || e.beta == null || e.gamma == null) return;
    if (V.base == null) V.base = [e.beta, e.gamma];
    const amp = reduceMotion() ? 0.5 : 1;
    V.tx = clamp((e.gamma - V.base[1]) / 18, -1, 1) * amp; V.ty = clamp((e.beta - V.base[0]) / 18, -1, 1) * amp;
    V.lastInput = performance.now(); V.src = 'orient';
  }
  async function enableTilt() {
    if (!V) return;
    if (V.src === 'orient') { V.base = null; ui.hint.textContent = '지금 기울기를 가운데로 맞췄어요.'; return; }
    const D = window.DeviceOrientationEvent;
    try {
      if (D && typeof D.requestPermission === 'function') {          // iOS 13+: only from a tap
        const r = await D.requestPermission();
        if (r !== 'granted') { ui.hint.textContent = '기울기 권한이 꺼져 있어요. 손가락으로 끌어서 움직여 보세요.'; return; }
      }
      window.addEventListener('deviceorientation', onOrient);
      V.orient = true; V.src = 'orient'; V.base = null;
      ui.tiltB.textContent = '↺ 가운데 맞추기';
      ui.hint.textContent = '폰을 살짝 기울여 보세요. 사진, 프레임, 스티커가 따로 움직여요.';
      setTimeout(() => { if (V && V.base == null) { ui.hint.textContent = '기울기를 읽지 못했어요. 손가락으로 끌어서 움직여 보세요.'; V.src = 'pointer'; } }, 1500);
    } catch (e) { ui.hint.textContent = '이 기기에서는 기울기를 쓸 수 없어요. 손가락으로 끌어 보세요.'; }
  }
  function loop(now) {
    if (!V) return;
    let tx = V.tx, ty = V.ty;
    if (!reduceMotion() && now - V.lastInput > 2500) {      // idle sway
      const a = (now - V.t0) / 1000 * 1.1; tx = Math.sin(a) * 0.45; ty = Math.cos(a * 0.8) * 0.3;
    }
    V.cx += (tx - V.cx) * 0.12; V.cy += (ty - V.cy) * 0.12;
    if (Math.abs(V.cx - V.dx) > 0.002 || Math.abs(V.cy - V.dy) > 0.002 || V.first) {
      draw(V.x, V.Ls, V.cx, V.cy); V.dx = V.cx; V.dy = V.cy; V.first = false;
      const rx = (-V.cy * 7).toFixed(2), ry = (V.cx * 7).toFixed(2);
      ui.cv.style.transform = `rotateX(${rx}deg) rotateY(${ry}deg)`;
    }
    V.raf = requestAnimationFrame(loop);
  }
  function open() {
    const st = MC.state || {};
    if (!st.selected || st.selected.length !== (typeof MC.photoCount === 'function' ? MC.photoCount() : 4)) { toast('먼저 사진을 ' + (typeof MC.photoCount === 'function' ? MC.photoCount() : 4) + '장 골라 주세요'); return; }
    if (!ui) build();
    ui.last = document.activeElement;
    ui.m.hidden = false;
    const L = MC.getLayout(st.cfg.layout, st.cfg);
    const dpr = Math.min(2, window.devicePixelRatio || 1), sc = Math.min(560 / L.H, 560 / L.W, 1) * dpr * 1.2;
    const Ls = layers(sc);
    if (!Ls) { close(); return; }
    ui.cv.width = Ls.W; ui.cv.height = Ls.H; ui.cv.className = st.cfg.layout;
    V = { Ls, x: ui.cv.getContext('2d'), tx: 0, ty: 0, cx: 0, cy: 0, dx: 9, dy: 9, first: true, t0: performance.now(), lastInput: reduceMotion() ? Infinity : -1e9, raf: 0, src: 'pointer', base: null, orient: false };
    ui.tiltB.hidden = !hasOrient();
    ui.tiltB.textContent = '📱 기울여서 보기';
    ui.vidB.hidden = !(canVideo() || window.MCGif);
    ui.vidB.textContent = canVideo() ? '🎬 영상으로 저장' : '💾 GIF로 저장';
    ui.prog.textContent = '';
    ui.hint.textContent = hasOrient() ? '‘기울여서 보기’를 누르고 폰을 기울이거나, 손가락으로 끌어 보세요.' : '마우스를 사진 위에서 움직여 보세요.';
    V.raf = requestAnimationFrame(loop);
    setTimeout(() => { try { (hasOrient() ? ui.tiltB : ui.vidB).focus(); } catch (e) { /* ignore */ } }, 0);
  }
  function close() {
    if (!ui || ui.m.hidden) return;
    if (job) job.cancel = true;
    if (V) { cancelAnimationFrame(V.raf); if (V.orient) window.removeEventListener('deviceorientation', onOrient); V.Ls.free(); V = null; }
    ui.m.hidden = true;
    try { ui.last && ui.last.focus && ui.last.focus(); } catch (e) { /* ignore */ }
  }
  async function onSave() {
    const key = (() => { try { return JSON.stringify([MC.state.cfg, MC.state.stickers, MC.state.selected]); } catch (e) { return ''; } })();
    if (saved && saved.key === key) {
      const ok = await MC.saveBlob(saved.blob, saved.name);
      if (ok) toast(MC.IS_TOUCH ? '공유 창에서 저장을 누르면 사진첩에 들어가요' : '입체 영상을 저장했어요');
      return;
    }
    if (job) job.cancel = true;
    const tok = job = { cancel: false };
    ui.vidB.disabled = true; ui.prog.textContent = '만드는 중이에요… 6초쯤 걸려요';
    let r = null;
    try { r = await makeLoop((p) => { ui.prog.textContent = `만드는 중이에요… ${Math.round(p * 100)}%`; }, tok); } catch (e) { console.warn('[tilt]', e); r = null; }
    finally { if (job === tok) job = null; if (ui) ui.vidB.disabled = false; }
    if (tok.cancel) return;
    if (!r) { ui.prog.textContent = ''; toast('이 브라우저에서는 저장하지 못했어요'); return; }
    saved = { key, ...r };
    ui.prog.textContent = '다 만들었어요.';
    if (MC.IS_TOUCH) { ui.vidB.textContent = '💾 저장하기'; toast('한 번 더 누르면 저장해요'); return; }
    const ok = await MC.saveBlob(r.blob, r.name);
    if (ok) toast('입체 영상을 저장했어요');
  }

  MC.hooks.onShow.push((id) => { if (id !== 's-edit') close(); });
  MC.hooks.onReset.push(() => { saved = null; });
  MC.onReady(() => {
    const st = el('style', { id: 'mct-css' }); st.textContent = CSS; (document.head || document.body).appendChild(st);
    const o = { id: 'tilt', icon: '🌀', title: '입체 보기', desc: '폰을 기울이면 사진이 입체처럼 움직여요', order: 20,
      when: () => (MC.state && MC.state.selected && MC.state.selected.length === (typeof MC.photoCount === 'function' ? MC.photoCount() : 4)) ? true : '먼저 사진을 ' + (typeof MC.photoCount === 'function' ? MC.photoCount() : 4) + '장 골라 주세요.', onClick: open };
    if (MC.editorMore) MC.editorMore.add(o);
    else { const slot = $('#slotEdit'); if (slot) slot.appendChild(el('button', { class: 'secondary', type: 'button', text: '🌀 입체 보기', onclick: open })); }
  });

  MC.tilt = { open, layers, draw, makeLoop, _t: { drawStickers, pathAt, HAS_LAYER, canVideo } };
})();

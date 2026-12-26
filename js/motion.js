/* Moment Cut — 움직이는 네컷 (moving 4-cut).
 *
 * While the camera shoots, a small ring buffer keeps low-res frames (288×216, 10 fps) from the same source the photo
 * comes from (#video with the same 4:3 crop and mirror, or MC.hooks.recSource when 같이 찍기 provides one). Around each
 * shutter it keeps 1.2 s before + the moment + 0.7 s after = 20 frames. In the editor, "움직이는 네컷" composes the
 * finished frame with MC.compose (same frame, decorations, text, stickers, filter) with each photo slot animated, and
 * saves it as an animated GIF (lib/gifenc.js, ≤ 4 MB, boomerang loop) or a short "live" clip (MP4/WebM through
 * MediaRecorder where the browser can). Nothing leaves the device; the GIF also rides along the QR transfer when the
 * core's MC.hooks.files patch is in.
 *
 * Public: MC.motion = { on(), setOn(v), available(), clipsFor(), makeGif(onProgress), makeVideo(onProgress), open(), _t }
 */
(() => {
  'use strict';
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const FW = 288, FH = 216, FPS = 10, PRE = 12, POST = 7, LEN = PRE + 1 + POST, AT = PRE;
  let GIF_LIMIT = 4 * 1024 * 1024;
  const KEY = 'momentcut:motion:v1';
  const $ = (s, r) => (r || document).querySelector(s);
  const onScreen = (id) => { try { return MC.onScreen ? MC.onScreen(id) : !!($('#' + id) && $('#' + id).classList.contains('active')); } catch (e) { return false; } };
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* ignore */ } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const reduceMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
  const stamp = () => { try { return MC.stamp(); } catch (e) { return String(Date.now()); } };

  /* ---------------- prefs ---------------- */
  function loadOn() {
    try { const p = JSON.parse(localStorage.getItem(KEY) || 'null'); if (p && typeof p.on === 'boolean') return p.on; } catch (e) { /* ignore */ }
    // default on, so the clips exist when people discover the button after shooting; off on low-memory devices
    try { if (navigator.deviceMemory && navigator.deviceMemory <= 2) return false; } catch (e) { /* ignore */ }
    return true;
  }
  const M = { on: loadOn(), ring: [], pending: [], clips: [], seq: 0, gif: null, vid: null, busy: false, timer: null };
  function setOn(v) {
    M.on = !!v;
    try { localStorage.setItem(KEY, JSON.stringify({ on: M.on })); } catch (e) { /* ignore */ }
    if (!M.on) { M.ring = []; M.pending = []; }
    syncChecks();
  }

  /* ---------------- frame grab (same crop/mirror as MC.captureVideo) ---------------- */
  let gc = null, gx = null;
  function grabCtx() {
    if (!gc) {
      gc = document.createElement('canvas'); gc.width = FW; gc.height = FH;
      gx = gc.getContext('2d', { willReadFrequently: true }) || gc.getContext('2d');
    }
    return gx;
  }
  function grab() {
    const x = grabCtx(); if (!x) return null;
    let rs = null;
    try { rs = MC.hooks.recSource && MC.hooks.recSource(); } catch (e) { rs = null; }
    try {
      x.save();
      if (rs) x.drawImage(rs, 0, 0, FW, FH);     // 같이 찍기: already the combined, correctly oriented 4:3 picture
      else {
        if (MC.hooks.capture) { x.restore(); return null; }   // another module makes the photo: we can't match it
        const v = $('#video');
        if (!v || !(v.readyState >= 2) || !v.videoWidth) { x.restore(); return null; }
        const vw = v.videoWidth, vh = v.videoHeight;
        let sw = vw, sh = vw * 3 / 4; if (sh > vh) { sh = vh; sw = vh * 4 / 3; }
        if (MC.state && MC.state.mirror) { x.translate(FW, 0); x.scale(-1, 1); }
        x.drawImage(v, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, FW, FH);
      }
      x.restore();
      return x.getImageData(0, 0, FW, FH);
    } catch (e) { try { x.restore(); } catch (_) { /* ignore */ } return null; }
  }

  function finalize(p) {
    const fr = p.frames.filter(Boolean);
    M.pending = M.pending.filter((q) => q !== p);
    if (!fr.length) return;
    let at = Math.min(p.at, fr.length - 1);
    const out = [];
    for (let t = 0; t < LEN; t++) {
      const j = at - AT + t;
      out.push(fr[Math.max(0, Math.min(fr.length - 1, j))]);
    }
    M.clips[p.i] = { id: ++M.seq, shot: p.shot, frames: out };
    M.gif = M.vid = null;
  }
  function finishPending() { M.pending.slice().forEach(finalize); }

  function tick() {
    if (!M.on) return;
    const st = MC.state || {};
    const live = !!st.shooting && onScreen('s-cam');
    if (!live && !M.pending.length) { if (M.ring.length) M.ring = []; return; }
    const f = grab();
    if (f) { M.ring.push(f); if (M.ring.length > PRE) M.ring.shift(); }
    M.pending.slice().forEach((p) => { if (f) p.frames.push(f); if (--p.need <= 0) finalize(p); });
  }

  MC.hooks.afterShot.push((i, canvas) => {
    if (!M.on) return;
    const now = grab();
    const pre = M.ring.slice(-PRE);
    M.pending = M.pending.filter((q) => q.i !== i);
    delete M.clips[i];
    const frames = pre.concat(now ? [now] : (pre.length ? [pre[pre.length - 1]] : []));
    M.pending.push({ i, shot: canvas, frames, at: Math.max(0, frames.length - 1), need: POST });
    M.gif = M.vid = null;
  });
  MC.hooks.onReset.push(() => { M.ring = []; M.pending = []; M.clips = []; M.gif = M.vid = null; });

  /* ---------------- clips for the current selection ---------------- */
  function clipsFor() {
    finishPending();
    const st = MC.state; if (!st || !Array.isArray(st.selected) || st.selected.length !== nPhotos()) return null;
    const out = st.selected.map((i) => { const c = M.clips[i]; return c && st.shots && c.shot === st.shots[i] ? c : null; });
    return out.every(Boolean) ? out : null;
  }
  function available() { return !!clipsFor(); }
  // photos in the frame: 4, or 6 / 9 with the core's 단체 모드 (MC.photoCount)
  function nPhotos() { try { return typeof MC.photoCount === 'function' ? MC.photoCount() : 4; } catch (e) { return 4; } }
  function whyNot() {
    const st = MC.state || {};
    if (document.body.classList.contains('duo-guest')) return '같이 찍기에서는 촬영 버튼을 누른 쪽에서 만들 수 있어요.';
    if (!st.shots || !st.shots.length) return '먼저 사진을 찍어 주세요.';
    if (!M.on) return '움직이는 네컷이 꺼져 있어요. 켜면 다음 촬영부터 컷마다 2초씩 같이 찍어요.';
    return '이번 사진에는 움직임이 없어요. 다시 찍으면 만들 수 있어요. (불러온 사진, 다시 연 촬영, 같이 찍기 친구 화면에는 움직임이 없어요.)';
  }

  /* ---------------- rendering (MC.compose with animated photos) ---------------- */
  function filterOf(cfg) { const L = MC.FILTERS || []; return (L.find((f) => f.id === cfg.filter) || L[0] || {}).p || null; }
  function applyFilter(src, p) {   // same pixel math as the core's filtered()
    const im = new ImageData(new Uint8ClampedArray(src.data), src.width, src.height), d = im.data, k = (255 - p.lift) / 255;
    for (let i = 0; i < d.length; i += 4) {
      let r = d[i], g = d[i + 1], b = d[i + 2]; const l = 0.299 * r + 0.587 * g + 0.114 * b;
      r = l + (r - l) * p.s; g = l + (g - l) * p.s; b = l + (b - l) * p.s;
      r = (r - 128) * p.c + 128 + p.b; g = (g - 128) * p.c + 128 + p.b; b = (b - 128) * p.c + 128 + p.b;
      r *= p.rm; g *= p.gm; b *= p.bm;
      d[i] = p.lift + r * k; d[i + 1] = p.lift + g * k; d[i + 2] = p.lift + b * k;
    }
    return im;
  }
  function renderer(scale) {
    const st = MC.state, clips = clipsFor(); if (!clips) return null;
    const cfg = st.cfg, p = filterOf(cfg), stickers = (st.stickers || []).slice(), bgImg = st.bgImg || null;
    const slot = clips.map(() => { const c = document.createElement('canvas'); c.width = FW; c.height = FH; return c; });
    const fcache = new Map();
    const L = MC.getLayout(cfg.layout, cfg);
    return {
      L, scale, w: Math.round(L.W * scale), h: Math.round(L.H * scale),
      draw(t, target) {
        clips.forEach((cl, k) => {
          let fr = cl.frames[Math.max(0, Math.min(LEN - 1, t))];
          // 배경 바꾸기 · 보정 (js/photofx.js), before the filter as for the photos
          const fx = MC.photofx && typeof MC.photofx.motionFrame === 'function' ? MC.photofx : null;
          if (fx) { try { const o = fx.motionFrame(st.selected[k], fr, cl.id + ':' + t); if (o) fr = o; } catch (e) { /* keep the original frame */ } }
          if (p) { const key = cl.id + ':' + t + (fx ? ':' + fx.sig() : ''); if (!fcache.has(key)) fcache.set(key, applyFilter(fr, p)); fr = fcache.get(key); }
          slot[k].getContext('2d').putImageData(fr, 0, 0);
        });
        const c = target || document.createElement('canvas');
        MC.compose(c, cfg, slot, { scale, stickers, active: -1, bgImg });
        return c;
      }
    };
  }
  function seqOf() { const s = []; for (let t = 0; t < LEN; t++) s.push(t); for (let t = LEN - 2; t >= 1; t--) s.push(t); return s; }   // boomerang
  function rgba(c) { return c.getContext('2d').getImageData(0, 0, c.width, c.height).data; }
  function sig() {
    const st = MC.state, cl = clipsFor();
    const extra = [MC.photofx && MC.photofx.sig ? MC.photofx.sig() : '', MC.doodle && MC.doodle.sig ? MC.doodle.sig() : ''];   // 보정·배경 / 낙서 changes
    try { return JSON.stringify([st.cfg, st.stickers, st.selected, cl ? cl.map((c) => c.id) : null, !!st.bgImg, extra]); } catch (e) { return String(Math.random()); }
  }
  function gifScale(L, shrink) { return Math.min(640 / L.W, 960 / L.H, Math.sqrt(380000 / (L.W * L.H))) * (shrink || 1); }
  const yieldUI = () => new Promise((r) => setTimeout(r, 0));

  async function makeGif(onProg, tok) {
    tok = tok || {};
    const key = sig();
    if (M.gif && M.gif.sig === key) return M.gif.blob;
    if (!window.MCGif) throw new Error('nogif');
    const seq = seqOf();
    let shrink = 1, tol = 8;
    for (let attempt = 0; attempt < 3; attempt++) {
      const L = MC.getLayout(MC.state.cfg.layout, MC.state.cfg);
      const R = renderer(gifScale(L, shrink)); if (!R) throw new Error('noclips');
      const cache = new Map(), tgt = document.createElement('canvas');   // one canvas, reused (iOS counts canvas memory)
      const px = (t) => { if (!cache.has(t)) cache.set(t, rgba(R.draw(t, tgt))); return cache.get(t); };
      const pal = window.MCGif.palette([px(0), px(AT), px(LEN - 1)], 255);
      const enc = new window.MCGif.Encoder(R.w, R.h, { palette: pal, loop: 0, tolerance: tol });
      let aborted = false;
      for (let j = 0; j < seq.length; j++) {
        if (tok.cancel) return null;
        enc.addFrame(px(seq[j]), { delay: 1000 / FPS });
        if (onProg) onProg((j + 1) / seq.length, attempt);
        if (attempt < 2 && j >= 6 && enc.size() / (j + 1) * seq.length > GIF_LIMIT * 1.08) { aborted = true; break; }
        await yieldUI();
      }
      cache.clear(); tgt.width = tgt.height = 0;
      if (!aborted) {
        const bytes = enc.finish();
        if (bytes.length <= GIF_LIMIT || attempt === 2) {
          const blob = new Blob([bytes], { type: 'image/gif' });
          if (sig() === key) M.gif = { sig: key, blob, name: `momentcut-motion-${stamp()}.gif` };
          return blob;
        }
      }
      shrink *= 0.8; tol += 4;
    }
    return null;
  }

  function videoMime() {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return null;
    const list = ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    for (const m of list) { try { if (MediaRecorder.isTypeSupported(m)) return m; } catch (e) { /* ignore */ } }
    return null;
  }
  function canVideo() {
    return !!(videoMime() && typeof HTMLCanvasElement !== 'undefined' && HTMLCanvasElement.prototype.captureStream);
  }
  async function makeVideo(onProg, tok) {
    tok = tok || {};
    const key = sig();
    if (M.vid && M.vid.sig === key) return M.vid.blob;
    const mime = videoMime(); if (!mime || !canVideo()) throw new Error('novideo');
    const L = MC.getLayout(MC.state.cfg.layout, MC.state.cfg);
    const R = renderer(Math.min(720 / L.W, 960 / L.H)); if (!R) throw new Error('noclips');
    const w = R.w & ~1, h = R.h & ~1;
    const frames = [], tgt = document.createElement('canvas');
    const free = () => { frames.forEach((c) => { c.width = c.height = 0; }); tgt.width = tgt.height = 0; };
    for (let t = 0; t < LEN; t++) {
      if (tok.cancel) { free(); return null; }
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      c.getContext('2d').drawImage(R.draw(t, tgt), 0, 0, w, h);
      frames.push(c);
      if (onProg) onProg((t + 1) / LEN * 0.25);
      await yieldUI();
    }
    const rc = document.createElement('canvas'); rc.width = w; rc.height = h;
    const chunks = [];
    let mr = null;
    try {
      const x = rc.getContext('2d'); x.drawImage(frames[0], 0, 0);
      const stream = rc.captureStream(30);
      mr = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 3000000 });
      mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      const stopped = new Promise((r) => { mr.onstop = r; });
      mr.start(250);
      const seq = seqOf().concat([0]);
      const t0 = performance.now();
      await sleep(150);                                         // a short hold on the first frame
      for (let j = 0; j < seq.length; j++) {
        if (tok.cancel) break;
        x.drawImage(frames[seq[j]], 0, 0);
        if (onProg) onProg(0.25 + (j + 1) / seq.length * 0.75);
        const due = t0 + 150 + (j + 1) * (1000 / FPS);
        await sleep(Math.max(0, due - performance.now()));
      }
      await sleep(120);
      try { mr.stop(); } catch (e) { /* ignore */ }
      await Promise.race([stopped, sleep(3000)]);
      try { stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ }
    } finally { free(); rc.width = rc.height = 0; }
    if (tok.cancel || !chunks.length) return null;
    const type = (mr.mimeType || mime).split(';')[0];
    const blob = new Blob(chunks, { type });
    const ext = type.includes('mp4') ? 'mp4' : 'webm';
    if (sig() === key) M.vid = { sig: key, blob, name: `momentcut-live-${stamp()}.${ext}` };
    return blob;
  }

  // QR transfer: the core's MC.hooks.files (buildFiles) adds these when present; without it the button is hidden
  if (Array.isArray(MC.hooks.files)) {
    MC.hooks.files.push(() => {
      if (!available()) return null;
      const key = sig(), out = [];
      if (M.gif && M.gif.sig === key) out.push({ name: M.gif.name, type: 'image/gif', blob: M.gif.blob });
      if (M.vid && M.vid.sig === key) out.push({ name: M.vid.name, type: M.vid.blob.type, blob: M.vid.blob });
      return out;
    });
  }

  /* ---------------- UI ---------------- */
  const CSS = `
  .mcm-btn[hidden]{display:none}
  .mcm-modal .modal-card{max-width:520px;padding:26px 24px 22px}
  .mcm-prev{position:relative;display:flex;justify-content:center;align-items:center;margin:4px auto 14px;min-height:120px}
  .mcm-prev canvas{display:block;max-width:100%;max-height:min(46vh,440px);width:auto;height:auto;border-radius:6px;box-shadow:var(--mc-shadow-photo,0 18px 50px rgba(0,0,0,.55))}
  .mcm-prev[hidden]{display:none}
  .mcm-play{position:absolute;right:8px;bottom:8px;min-width:44px;min-height:44px;border-radius:var(--mc-r-pill,999px);border:1px solid rgba(255,255,255,.3);
    background:rgba(6,10,28,.66);color:#fff;font:inherit;font-size:var(--mc-fs-sm,13px);padding:6px 14px;cursor:pointer}
  .mcm-prog{margin:0 0 12px}
  .mcm-prog .bar{height:8px;border-radius:999px;background:var(--mc-surface-2,rgba(255,255,255,.09));overflow:hidden}
  .mcm-prog .bar i{display:block;height:100%;width:0;background:linear-gradient(90deg,var(--mc-gold-lo,#c48c28),var(--mc-gold,#f2c14e));transition:width .2s}
  .mcm-prog span{display:block;margin-top:6px;font-size:var(--mc-fs-sm,13px);color:var(--mc-muted,#b6bdd5)}
  .mcm-row{display:flex;flex-wrap:wrap;gap:8px;justify-content:center}
  .mcm-row > button{flex:1 1 180px;min-height:48px}
  .mcm-row > button[hidden]{display:none}
  .mcm-note{margin:12px 0 0!important;font-size:var(--mc-fs-sm,13px)!important}
  .mcm-why{color:var(--mc-text,#f7f3ec)!important;font-size:var(--mc-fs-md,15px)!important}
  .mcx-cam{margin-top:2px}
  @media (prefers-reduced-motion:reduce){.mcm-prog .bar i{transition:none}}
  @media print{.mcm-modal{display:none!important}}`;

  let ui = null, play = null, job = null;
  function el(tag, props, kids) {
    const e = document.createElement(tag);
    for (const k in (props || {})) {
      const v = props[k];
      if (k === 'text') e.textContent = v; else if (k === 'class') e.className = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, ''); else if (v !== false && v != null) e.setAttribute(k, v);
    }
    (kids || []).forEach((c) => c && e.append(c));
    return e;
  }

  function buildModal() {
    const m = el('div', { class: 'modal mcm-modal', id: 'mcmModal', hidden: true, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mcmT' });
    const card = el('div', { class: 'modal-card' });
    const close = el('button', { class: 'close', type: 'button', 'aria-label': '닫기', text: '✕', onclick: closeModal });
    const prevC = el('canvas', { id: 'mcmPrev', role: 'img', 'aria-label': '움직이는 네컷 미리 보기' });
    const playB = el('button', { class: 'mcm-play', type: 'button', text: '⏸ 멈춤', onclick: togglePlay });
    const bar = el('i'), status = el('span', { 'aria-live': 'polite' });
    const prog = el('div', { class: 'mcm-prog', hidden: true }, [el('div', { class: 'bar', role: 'presentation' }, [bar]), status]);
    const gifB = el('button', { class: 'primary', type: 'button', id: 'mcmGif', text: '💾 GIF로 저장', onclick: onGif });
    const vidB = el('button', { class: 'secondary', type: 'button', id: 'mcmVid', text: '🎬 라이브 영상으로 저장', onclick: onVid });
    const qrB = el('button', { class: 'primary green', type: 'button', id: 'mcmQr', text: '📱 QR로 핸드폰에 받기', onclick: onQr });
    const why = el('p', { class: 'mcm-why', hidden: true });
    const note = el('p', { class: 'small mcm-note' });
    card.append(close, el('h2', { id: 'mcmT', text: '움직이는 네컷' }),
      el('p', { text: '사진 칸마다 찍기 전후 2초가 움직여요. 프레임, 글씨, 스티커는 그대로예요.' }),
      why, el('div', { class: 'mcm-prev' }, [prevC, playB]), prog, el('div', { class: 'mcm-row' }, [gifB, vidB, qrB]), note);
    m.append(card);
    m.addEventListener('click', (e) => { if (e.target === m) closeModal(); });
    m.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closeModal(); return; }
      if (e.key !== 'Tab') return;
      const f = Array.from(card.querySelectorAll('button')).filter((b) => !b.hidden && !b.disabled && b.offsetParent !== null);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    });
    document.body.appendChild(m);
    ui = { m, card, close, prevC, playB, prog, bar, status, gifB, vidB, qrB, why, note, last: null };
  }

  function setProg(p, text) {
    if (!ui) return;
    if (p == null) { ui.prog.hidden = true; return; }
    ui.prog.hidden = false;
    ui.bar.style.width = Math.round(Math.max(0, Math.min(1, p)) * 100) + '%';
    if (text != null) ui.status.textContent = text;
  }
  const kb = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB';

  function stopPlay() { if (play) { clearInterval(play.timer); play.timer = 0; } }
  function startPreview() {
    stopPlay();
    const L = MC.getLayout(MC.state.cfg.layout, MC.state.cfg);
    const R = renderer(Math.min(1, 440 / L.H, 460 / L.W)); if (!R) return;
    const frames = []; for (let t = 0; t < LEN; t++) frames.push(R.draw(t));
    const c = ui.prevC; c.width = R.w; c.height = R.h; c.className = MC.state.cfg.layout;
    const x = c.getContext('2d'), seq = seqOf();
    play = { frames, seq, j: AT, timer: 0, x };
    x.drawImage(frames[AT], 0, 0);
    if (reduceMotion()) { ui.playB.textContent = '▶ 움직임 보기'; ui.playB.setAttribute('aria-pressed', 'false'); }
    else resumePlay();
  }
  function resumePlay() {
    if (!play) return;
    stopPlay();
    play.timer = setInterval(() => { play.j = (play.j + 1) % play.seq.length; play.x.drawImage(play.frames[play.seq[play.j]], 0, 0); }, 1000 / FPS);
    ui.playB.textContent = '⏸ 멈춤'; ui.playB.setAttribute('aria-pressed', 'true');
  }
  function togglePlay() {
    if (!play) return;
    if (play.timer) { stopPlay(); ui.playB.textContent = '▶ 움직임 보기'; ui.playB.setAttribute('aria-pressed', 'false'); }
    else resumePlay();
  }

  function setBusy(b) {
    M.busy = b;
    if (!ui) return;
    ui.gifB.disabled = b; ui.vidB.disabled = b; ui.qrB.disabled = b;
  }
  function hasFilesHook() { return Array.isArray(MC.hooks.files) && MC.hooks.files.length > 0; }

  function openModal() {
    if (!ui) buildModal();
    ui.last = document.activeElement;
    ui.m.hidden = false;
    const ok = available();
    ui.why.hidden = ok; ui.why.textContent = ok ? '' : whyNot();
    ui.prevC.parentNode.hidden = !ok;
    ui.gifB.hidden = !ok; ui.qrB.hidden = !ok || !hasFilesHook() || !MC.openShare;
    ui.vidB.hidden = !ok || !canVideo();
    ui.note.textContent = ok ? (canVideo() ? 'GIF는 어디서나 움직여요. 라이브 영상은 사진 앱에 짧은 영상으로 들어가요.' : 'GIF는 어디서나 움직여요.') : '';
    setProg(null);
    setTimeout(() => { try { (ok ? ui.gifB : ui.close).focus(); } catch (e) { /* ignore */ } }, 0);
    if (!ok) return;
    try { startPreview(); } catch (e) { console.warn('[motion] preview', e); }
    prepareGif();
  }
  function closeModal() {
    if (!ui) return;
    if (job) job.cancel = true;
    stopPlay();
    if (play) play.frames.forEach((c) => { c.width = c.height = 0; });
    play = null;
    ui.m.hidden = true;
    setBusy(false);
    try { ui.last && ui.last.focus && ui.last.focus(); } catch (e) { /* ignore */ }
  }

  async function prepareGif() {
    if (M.gif && M.gif.sig === sig()) { setProg(1, `GIF 준비됐어요 · ${kb(M.gif.blob.size)}`); ui.gifB.textContent = '💾 GIF로 저장'; return M.gif.blob; }
    if (job) job.cancel = true;
    const tok = job = { cancel: false };
    setBusy(true);
    setProg(0, '움직이는 네컷을 만드는 중이에요… 0%');
    try {
      const blob = await makeGif((p, again) => setProg(p, `${again ? '파일 크기를 줄여서 다시 만드는 중이에요' : '움직이는 네컷을 만드는 중이에요'}… ${Math.round(p * 100)}%`), tok);
      if (tok.cancel) return null;
      if (!blob) throw new Error('empty');
      setProg(1, `GIF 준비됐어요 · ${kb(blob.size)}`);
      return blob;
    } catch (e) {
      console.warn('[motion] gif', e);
      if (!tok.cancel) { setProg(null); toast('GIF를 만들지 못했어요. 다시 눌러 주세요'); }
      return null;
    } finally { if (job === tok) { job = null; setBusy(false); } }
  }
  async function onGif() {
    let blob = M.gif && M.gif.sig === sig() ? M.gif.blob : null;
    if (!blob) { blob = await prepareGif(); if (!blob) return; if (MC.IS_TOUCH) { toast('다 만들었어요. 한 번 더 누르면 저장해요'); return; } }   // a fresh tap keeps the share sheet allowed
    const ok = await MC.saveBlob(blob, M.gif ? M.gif.name : `momentcut-motion-${stamp()}.gif`);
    if (ok) toast(MC.IS_TOUCH ? '공유 창에서 이미지 저장을 누르면 사진첩에 들어가요' : '움직이는 네컷을 저장했어요');
  }
  async function onVid() {
    let blob = M.vid && M.vid.sig === sig() ? M.vid.blob : null;
    if (!blob) {
      if (job) job.cancel = true;
      const tok = job = { cancel: false };
      setBusy(true);
      setProg(0, '라이브 영상을 만드는 중이에요… 4초쯤 걸려요');
      try { blob = await makeVideo((p) => setProg(p, `라이브 영상을 만드는 중이에요… ${Math.round(p * 100)}%`), tok); }
      catch (e) { console.warn('[motion] video', e); blob = null; }
      finally { if (job === tok) { job = null; setBusy(false); } }
      if (tok.cancel) return;
      if (!blob) { setProg(null); toast('이 브라우저에서는 영상을 만들지 못했어요. GIF로 저장해 주세요'); return; }
      setProg(1, `라이브 영상 준비됐어요 · ${kb(blob.size)}`);
      ui.vidB.textContent = '💾 라이브 영상 저장';
      if (MC.IS_TOUCH) { toast('다 만들었어요. 한 번 더 누르면 저장해요'); return; }
    }
    const ok = await MC.saveBlob(blob, M.vid ? M.vid.name : `momentcut-live-${stamp()}.mp4`);
    if (ok) toast(MC.IS_TOUCH ? '공유 창에서 비디오 저장을 누르면 사진첩에 들어가요' : '라이브 영상을 저장했어요');
  }
  async function onQr() {
    const blob = await prepareGif(); if (!blob) return;
    closeModal();
    try { MC.openShare(); } catch (e) { console.warn(e); }
  }

  /* editor button */
  let edBtn = null;
  function syncEditorBtn() {
    if (!edBtn) return;
    const fg = document.body.classList.contains('mc-framegen');
    edBtn.hidden = fg;
    edBtn.textContent = '🎞️ 움직이는 네컷 (GIF)';
    edBtn.setAttribute('aria-describedby', 'mcmHint');
  }

  /* settings: camera side panel + 촬영 옵션 */
  const checks = [];
  function checkRow(label, id) {
    const inp = el('input', { type: 'checkbox', id });
    inp.checked = M.on;
    inp.addEventListener('change', () => {
      setOn(inp.checked);
      toast(M.on ? '움직이는 네컷을 켰어요. 컷마다 2초씩 같이 찍어요' : '움직이는 네컷을 껐어요');
    });
    checks.push(inp);
    return el('label', { class: 'check' }, [inp, document.createTextNode(' ' + label)]);
  }
  function syncChecks() { checks.forEach((c) => { c.checked = M.on; }); refreshHomeCard(); }
  function addShootOption(title, node) {
    try { if (MC.shell && typeof MC.shell.addShootOption === 'function') return MC.shell.addShootOption(title, node); } catch (e) { console.warn(e); }
    // fallback: put a card in 촬영 옵션 right before its "이 설정으로 촬영하기" button
    const col = $('#s-shootopts .mcs-opts > div:last-child');
    if (!col) return null;
    const card = el('div', { class: 'mcs-card' }, [el('h3', { text: title }), node]);
    const go = col.querySelector(':scope > button.primary');
    col.insertBefore(card, go || null);
    return card;
  }

  let homeCard = null;
  function homeDesc() { return M.on ? '켜져 있어요 · 컷마다 2초 영상이 같이 찍혀요' : '컷마다 2초 영상을 같이 찍어 GIF로 남겨요'; }
  function refreshHomeCard() { if (homeCard && homeCard.update) try { homeCard.update({ desc: homeDesc() }); } catch (e) { /* ignore */ } }

  MC.onReady(() => {
    const st = document.createElement('style'); st.id = 'mcm-css'; st.textContent = CSS;
    (document.head || document.body).appendChild(st);
    M.timer = setInterval(tick, 1000 / FPS);

    // With the app shell the switch lives in 설정 > 촬영 (the camera panel has a "⚙︎ 촬영 옵션" link and a one-line summary);
    // without it, a checkbox in the camera panel as before.
    const hasShell = !!(MC.shell && typeof MC.shell.addShootOption === 'function');
    const slotCam = $('#slotCam');
    if (slotCam && !hasShell) slotCam.appendChild(el('div', { class: 'mcx-cam' }, [checkRow('움직이는 네컷 (컷마다 2초)', 'mcmCamChk')]));

    const slotEdit = $('#slotEdit');
    if (slotEdit) {
      edBtn = el('button', { class: 'secondary mcm-btn', type: 'button', id: 'mcmBtn', onclick: openModal });
      slotEdit.appendChild(edBtn);
      slotEdit.appendChild(el('span', { id: 'mcmHint', hidden: true, text: '찍기 전후 2초가 움직이는 GIF나 짧은 영상으로 저장해요' }));
      syncEditorBtn();
    }

    addShootOption('움직이는 네컷', el('div', null, [
      checkRow('컷마다 2초 영상을 같이 찍어요', 'mcmOptChk'),
      el('div', { class: 'small', text: '꾸미기 화면에서 GIF나 짧은 라이브 영상으로 저장해요. 영상은 이 기기 안에만 있어요.' })
    ]));

    // No home card: 움직이는 네컷 is saved from the editor (#slotEdit) and switched in 설정 > 촬영.
  });
  MC.hooks.onEditor.push(syncEditorBtn);
  MC.hooks.onShow.push((id) => { if (id !== 's-edit' && ui && !ui.m.hidden) closeModal(); if (id === 's-edit') syncEditorBtn(); });

  MC.motion = {
    on: () => M.on, setOn, available, clipsFor, makeGif, makeVideo, canVideo, open: openModal,
    _t: { M, setLimit: (n) => { GIF_LIMIT = n; }, tick, grab, finalize, finishPending, renderer, seqOf, sig, applyFilter, gifScale, LEN, AT, FW, FH }
  };
})();

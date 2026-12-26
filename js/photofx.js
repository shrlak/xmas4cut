/* Moment Cut — 배경 바꾸기 · 필터와 보정 (editor, 사진 tab).
 *
 * 배경 바꾸기: finds the person in each of the four chosen photos on the device (MediaPipe Tasks Vision
 *   ImageSegmenter + the selfie segmenter model, vendored under lib/mediapipe/, loaded with import() only the first
 *   time someone picks a background) and puts them in front of an original, code-drawn scene (눈 내리는 거리, 한옥
 *   마당, 벚꽃길, 졸업식 강당, 생일 파티룸, 별밤, 바닷가 노을 …), a softly blurred version of their own background,
 *   or a picture of their own. Per photo or for all four, with feathered edges.
 * 보정: 피부 보정 (edge-preserving smoothing on skin-coloured pixels, limited to the person when the mask exists),
 *   밝기 and 대비 for this 4-cut. The one-tap looks are the core's FILTERS (원본 · 뽀샤시 · 따뜻하게 · 겨울빛 · 필름 ·
 *   흑백, + 빈티지 · 맑게 · 차갑게 · 선명하게 from the core patch, or added here at run time when the patch is missing).
 *
 * Nothing is uploaded. MC.state.shots are never changed, so "원래대로" / "보정 처음으로" always bring the originals back.
 * Needs the core's MC.hooks.photo (per-photo step inside filtered(), see /tmp/photofx-patches/index.html.patch);
 * without it the 보정 / 배경 sections explain that they need an app update and nothing else changes.
 *
 * Public: MC.photofx = { sig(), state(), setBg(id, target?), setAdjust({skin, bright, contrast}), reset(),
 *   backgrounds(), motionFrame(shotIndex, imageData, key), loadSegmenter(), _t }
 *         MC.vision = { load() } — shared lazy loader of lib/mediapipe (one import, one wasm fileset per page)
 */
(() => {
  'use strict';
  const tt = (s) => (window.MC && typeof window.MC.t === 'function' ? window.MC.t(s) : s);   // English UI (js/i18n.js)
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const PATCHED = Array.isArray(MC.hooks.photo);
  const WORK_MAX = 1280;          // processing width (export slots are ≤ ~1080 px wide)
  const MASK_MAX = 512;           // segmentation input width
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* ignore */ } };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const absURL = (p) => { try { return new URL(p, document.baseURI).href; } catch (e) { return p; } };
  const framegen = () => !!(document.body && document.body.classList.contains('mc-framegen'));
  function canvas(w, h) { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; }
  function ctx2d(c, read) { return (read && c.getContext('2d', { willReadFrequently: true })) || c.getContext('2d'); }
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'text') e.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const k of kids.flat()) if (k != null) e.appendChild(typeof k === 'string' ? document.createTextNode(k) : k);
    return e;
  }
  function mulberry(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

  /* ================= extra looks (only when the core patch didn't add them) ================= */
  const EXTRA_FILTERS = [
    { id: 'vintage', name: '빈티지', p: { b: -2, c: 0.94, s: 0.68, rm: 1.08, gm: 1.0, bm: 0.82, lift: 26 }, css: 'sepia(.35) contrast(.92) saturate(.75) brightness(1.04)' },
    { id: 'clear', name: '맑게', p: { b: 12, c: 1.0, s: 1.04, rm: 0.99, gm: 1.01, bm: 1.04, lift: 4 }, css: 'brightness(1.1) saturate(1.05)' },
    { id: 'cool', name: '차갑게', p: { b: 2, c: 1.03, s: 0.95, rm: 0.9, gm: 0.99, bm: 1.12, lift: 4 }, css: 'saturate(.95) hue-rotate(-8deg) brightness(1.02)' },
    { id: 'vivid', name: '선명하게', p: { b: 0, c: 1.14, s: 1.28, rm: 1, gm: 1, bm: 1, lift: 0 }, css: 'contrast(1.12) saturate(1.3)' },
  ];
  function ensureLooks() {
    const F = MC.FILTERS; if (!Array.isArray(F)) return 0;
    let added = 0;
    for (const f of EXTRA_FILTERS) if (!F.some((x) => x.id === f.id)) { F.push(f); added++; }
    if (!added) return 0;
    // the core built its segmented controls from the old list: add the missing buttons with the same behaviour
    ['#filterSeg', '#camFilterSeg', '#mcsFilter'].forEach((sel) => {
      const seg = $(sel); if (!seg) return;
      for (const f of EXTRA_FILTERS) {
        if ($(`button[data-v="${f.id}"]`, seg)) continue;
        const b = h('button', { 'data-v': f.id, type: 'button', text: f.name });
        if (sel === '#mcsFilter') b.onclick = () => { const c = $(`#camFilterSeg button[data-v="${f.id}"]`); if (c) c.click(); $$('button', seg).forEach((x) => x.classList.toggle('on', x === b)); };
        else b.onclick = () => { $$('button', seg).forEach((x) => x.classList.toggle('on', x === b)); MC.state.cfg.filter = f.id; MC.markAll(); MC.render(); };
        seg.appendChild(b);
      }
    });
    return added;
  }

  /* ================= state ================= */
  const FX = { bg: {}, skin: 0, bright: 0, contrast: 0, target: 'all', upload: null, uploadVer: 0, ver: 0 };
  const cache = new Map();   // shot index → entry {src, work, mask, maskState, comp, prep, out}
  function bump() { FX.ver++; }
  function neutral() { return !(FX.skin > 0 || FX.bright || FX.contrast); }
  function entry(idx, src) {
    let e = cache.get(idx);
    if (!e || e.src !== src) { e = { src, work: null, mask: null, maskState: '', comp: null, prep: null, out: null }; cache.set(idx, e); }
    return e;
  }
  function workOf(e) {
    if (e.work) return e.work;
    const s = e.src, w = Math.min(WORK_MAX, s.width), hh = Math.round(s.height * w / s.width);
    if (w === s.width) return (e.work = s);
    const c = canvas(w, hh), x = ctx2d(c); x.imageSmoothingQuality = 'high'; x.drawImage(s, 0, 0, w, hh);
    return (e.work = c);
  }
  function selectedShots() { const st = MC.state || {}; return (st.selected || []).filter((i) => st.shots && st.shots[i]); }
  function targets() { const sel = selectedShots(); return FX.target === 'all' ? sel : sel.filter((_, k) => k === FX.target); }
  function refresh(indices) {
    (indices || selectedShots()).forEach((i) => { try { MC.clearCacheFor(i); } catch (e) { /* ignore */ } });
    try { MC.render(); } catch (e) { /* ignore */ }
  }

  /* ================= segmentation (lazy) ================= */
  const SIMD_TEST = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
  function simdOK() { try { return typeof WebAssembly === 'object' && WebAssembly.validate(SIMD_TEST); } catch (e) { return false; } }
  if (!MC.vision) {
    let p = null;
    MC.vision = {
      base: 'lib/mediapipe/',
      load() {   // → Promise<{mod, fileset}>; one import + fileset for every MediaPipe user on the page
        if (!p) p = (async () => {
          if (!simdOK()) throw Object.assign(new Error('이 기기는 WebAssembly SIMD를 지원하지 않아요'), { code: 'nosimd' });
          const src = absURL(MC.vision.base + 'vision_bundle.mjs');
          let mod;
          try { mod = await import(src); }
          catch (e) {   // a host that serves .mjs with a non-JS type (some app web views): load the same file as a JS blob
            const r = await fetch(src); if (!r.ok) throw e;
            const u = URL.createObjectURL(new Blob([await r.text()], { type: 'text/javascript' }));
            try { mod = await import(u); } finally { setTimeout(() => URL.revokeObjectURL(u), 1000); }
          }
          const fileset = await mod.FilesetResolver.forVisionTasks(absURL(MC.vision.base + 'wasm'));
          return { mod, fileset };
        })().catch((e) => { p = null; throw e; });
        return p;
      }
    };
  }
  let seg = null, segP = null, segFail = null;
  function loadSegmenter() {
    if (seg) return Promise.resolve(seg);
    if (segP) return segP;
    segP = (async () => {
      const { mod, fileset } = await MC.vision.load();
      const opts = (delegate) => ({ baseOptions: { modelAssetPath: absURL(MC.vision.base + 'selfie_segmenter.tflite'), delegate },
        runningMode: 'IMAGE', outputCategoryMask: false, outputConfidenceMasks: true });
      try { seg = await mod.ImageSegmenter.createFromOptions(fileset, opts('CPU')); }
      catch (e) { seg = await mod.ImageSegmenter.createFromOptions(fileset, opts('GPU')); }
      segFail = null;
      return seg;
    })().catch((e) => { segP = null; segFail = e; throw e; });
    return segP;
  }

  // confidence (0..1, person) → feathered alpha; flips a mask that reads as "background" (person in the middle)
  function refineMask(conf, w, hgt) {
    const n = w * hgt; let edge = 0, ne = 0, mid = 0, nm = 0, sum = 0;
    for (let y = 0; y < hgt; y++) for (let x = 0; x < w; x++) {
      const v = conf[y * w + x]; sum += v;
      const bx = x < w * 0.08 || x > w * 0.92, by = y < hgt * 0.1;
      if (bx && by) { edge += v; ne++; }
      if (x > w * 0.35 && x < w * 0.65 && y > hgt * 0.3 && y < hgt * 0.8) { mid += v; nm++; }
    }
    const inv = ne && nm && edge / ne > 0.75 && mid / nm < 0.25;
    const a = new Float32Array(n);
    let cover = 0;
    for (let i = 0; i < n; i++) {
      let v = conf[i]; if (inv) v = 1 - v;
      const t = clamp((v - 0.42) / (0.84 - 0.42), 0, 1), s = t * t * (3 - 2 * t);
      a[i] = s; cover += s;
    }
    const r = Math.max(1, Math.round(w / 256));
    const b = blurF(blurF(a, w, hgt, r), w, hgt, r);
    const out = new Uint8ClampedArray(n);
    for (let i = 0; i < n; i++) out[i] = b[i] * 255;
    return { w, h: hgt, a: out, cover: cover / n, inverted: !!inv, mean: sum / n };
  }
  function blurF(src, w, hgt, r) {   // separable box blur, Float32
    const tmp = new Float32Array(src.length), dst = new Float32Array(src.length), d = 2 * r + 1;
    for (let y = 0; y < hgt; y++) {
      const o = y * w; let acc = 0;
      for (let k = -r; k <= r; k++) acc += src[o + clamp(k, 0, w - 1)];
      for (let x = 0; x < w; x++) { tmp[o + x] = acc / d; acc += src[o + Math.min(w - 1, x + r + 1)] - src[o + Math.max(0, x - r)]; }
    }
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += tmp[clamp(k, 0, hgt - 1) * w + x];
      for (let y = 0; y < hgt; y++) { dst[y * w + x] = acc / d; acc += tmp[Math.min(hgt - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x]; }
    }
    return dst;
  }
  function segmentNow(img) {   // sync, needs seg
    const iw = img.width, ih = img.height, w = Math.min(MASK_MAX, iw), hh = Math.max(1, Math.round(ih * w / iw));
    let input = img;
    if (w !== iw || typeof ImageData !== 'undefined' && img instanceof ImageData) {
      const c = canvas(w, hh), x = ctx2d(c);
      if (typeof ImageData !== 'undefined' && img instanceof ImageData) { const t = canvas(iw, ih); ctx2d(t).putImageData(img, 0, 0); x.drawImage(t, 0, 0, w, hh); }
      else x.drawImage(img, 0, 0, w, hh);
      input = c;
    }
    const r = seg.segment(input);
    try {
      const ms = r && r.confidenceMasks; if (!ms || !ms.length) throw new Error('nomask');
      const m = ms[ms.length - 1];
      return refineMask(m.getAsFloat32Array(), m.width, m.height);
    } finally { try { r.close(); } catch (e) { /* ignore */ } }
  }
  function maskCanvas(mask) {
    if (mask.canvas) return mask.canvas;
    const c = canvas(mask.w, mask.h), x = ctx2d(c), im = x.createImageData(mask.w, mask.h), d = im.data;
    for (let i = 0, j = 0; i < mask.a.length; i++, j += 4) { d[j] = d[j + 1] = d[j + 2] = 255; d[j + 3] = mask.a[i]; }
    x.putImageData(im, 0, 0);
    return (mask.canvas = c);
  }

  let maskRun = null, maskAgain = false;
  function ensureMasks() {
    if (maskRun) { maskAgain = true; return maskRun; }   // asked again while running: one more pass afterwards
    const st = MC.state;
    const need = Object.keys(FX.bg).map(Number).filter((i) => FX.bg[i] && FX.bg[i] !== 'none' && st.shots[i]);
    const todo = need.filter((i) => { const e = entry(i, st.shots[i]); return !e.mask && e.maskState !== 'none'; });
    if (!todo.length) return Promise.resolve();
    status('busy', seg ? '사람을 찾고 있어요…' : '배경을 바꿀 준비를 하고 있어요… 처음 한 번만 약 4MB를 받아요');
    const t0 = Date.now();
    maskRun = loadSegmenter().then(async () => {
      let none = 0;
      for (const i of todo) {
        const src = st.shots[i]; if (!src) continue;
        const e = entry(i, src);
        status('busy', '사람을 찾고 있어요…');
        await new Promise((r) => setTimeout(r, 0));
        try {
          const m = segmentNow(workOf(e));
          if (m.cover < 0.015) { e.maskState = 'none'; none++; } else { e.mask = m; e.maskState = 'ok'; }
        } catch (err) { console.warn('[photofx] segment', err); e.maskState = 'none'; none++; }
        e.comp = e.prep = e.out = null;
        try { MC.clearCacheFor(i); } catch (x) { /* ignore */ }
      }
      bump(); try { MC.render(); } catch (x) { /* ignore */ }
      const allBlur = todo.every((i) => FX.bg[i] === 'blur');
      status('', none ? (none === todo.length ? '사진에서 사람을 찾지 못했어요. 얼굴이 잘 보이는 사진에서 해 보세요.' : `${none}장에서는 사람을 찾지 못해서 원래 배경을 뒀어요.`)
        : `${allBlur ? '배경을 흐리게 했어요' : '배경을 바꿨어요'}${Date.now() - t0 > 2500 ? '. 다음부터는 바로 돼요' : ''}. 사진은 이 기기 안에서만 처리돼요.`);
      markTiles();
    }).catch((err) => {
      console.warn('[photofx] segmenter', err);
      const why = err && err.code === 'nosimd' ? '이 기기의 브라우저에서는 배경 바꾸기를 쓸 수 없어요.'
        : (navigator.onLine === false ? '인터넷에 연결된 뒤 처음 한 번 준비해야 해요.' : '배경 바꾸기를 준비하지 못했어요. 잠시 뒤 다시 눌러 주세요.');
      for (const i of need) delete FX.bg[i];
      bump(); markTiles(); status('err', why + ' 다른 꾸미기는 그대로 쓸 수 있어요.');
      refresh(need);
    }).finally(() => { maskRun = null; if (maskAgain) { maskAgain = false; setTimeout(ensureMasks, 0); } });
    return maskRun;
  }

  /* ================= backgrounds (original drawings) ================= */
  function lin(x, x0, y0, x1, y1, stops) { const g = x.createLinearGradient(x0, y0, x1, y1); stops.forEach(([o, c]) => g.addColorStop(o, c)); return g; }
  function rad(x, cx, cy, r0, r1, stops) { const g = x.createRadialGradient(cx, cy, r0, cx, cy, r1); stops.forEach(([o, c]) => g.addColorStop(o, c)); return g; }
  function fillAll(x, W, H, style) { x.fillStyle = style; x.fillRect(0, 0, W, H); }
  function dot(x, cx, cy, r, c) { x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.fillStyle = c; x.fill(); }
  function bokeh(x, W, H, R, n, colors, rmin, rmax, a, yTop, yBot) {
    x.save(); x.globalCompositeOperation = 'lighter';
    for (let i = 0; i < n; i++) {
      const r = (rmin + R() * (rmax - rmin)) * W, cx = R() * W, cy = H * (yTop + R() * (yBot - yTop)), c = colors[(R() * colors.length) | 0];
      x.globalAlpha = a * (0.5 + R() * 0.5); x.fillStyle = rad(x, cx, cy, 0, r, [[0, c], [0.65, c], [1, 'rgba(0,0,0,0)']]);
      x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.fill();
    }
    x.restore();
  }
  function snow(x, W, H, R, n, a) {
    x.save();
    for (let i = 0; i < n; i++) { const r = W * (0.002 + R() * 0.005); x.globalAlpha = a * (0.4 + R() * 0.6); dot(x, R() * W, R() * H, r, '#fff'); }
    x.restore();
  }
  function heart(x, cx, cy, s) {
    x.beginPath(); x.moveTo(cx, cy + s * 0.35);
    x.bezierCurveTo(cx - s * 1.1, cy - s * 0.35, cx - s * 0.45, cy - s * 1.05, cx, cy - s * 0.45);
    x.bezierCurveTo(cx + s * 0.45, cy - s * 1.05, cx + s * 1.1, cy - s * 0.35, cx, cy + s * 0.35); x.closePath();
  }
  function stringLights(x, W, y0, sag, n, R, colors) {
    x.save(); x.strokeStyle = 'rgba(20,20,30,.8)'; x.lineWidth = W * 0.002;
    x.beginPath(); for (let i = 0; i <= 40; i++) { const t = i / 40; x.lineTo(t * W, y0 + Math.sin(t * Math.PI) * sag); } x.stroke();
    x.globalCompositeOperation = 'lighter';
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n, px = t * W, py = y0 + Math.sin(t * Math.PI) * sag + W * 0.008, c = colors[i % colors.length];
      x.fillStyle = rad(x, px, py, 0, W * 0.03, [[0, c], [0.25, c], [1, 'rgba(0,0,0,0)']]); x.globalAlpha = 0.8;
      x.beginPath(); x.arc(px, py, W * 0.03, 0, Math.PI * 2); x.fill();
      x.globalAlpha = 1; dot(x, px, py, W * 0.005, '#fffbe8');
    }
    x.restore();
  }
  function balloon(x, cx, cy, r, c) {
    x.save(); x.strokeStyle = 'rgba(255,255,255,.55)'; x.lineWidth = r * 0.05;
    x.beginPath(); x.moveTo(cx, cy + r * 1.15); x.bezierCurveTo(cx + r * 0.3, cy + r * 1.8, cx - r * 0.3, cy + r * 2.3, cx, cy + r * 3.2); x.stroke();
    x.fillStyle = rad(x, cx - r * 0.35, cy - r * 0.4, r * 0.1, r * 1.3, [[0, 'rgba(255,255,255,.85)'], [0.18, c], [1, c]]);
    x.beginPath(); x.ellipse(cx, cy, r * 0.88, r * 1.08, 0, 0, Math.PI * 2); x.fill();
    x.beginPath(); x.moveTo(cx - r * 0.12, cy + r * 1.2); x.lineTo(cx + r * 0.12, cy + r * 1.2); x.lineTo(cx, cy + r * 1.05); x.fill();
    x.restore();
  }

  const SCENES = [
    { id: 'xmas_street', ed: 'xmas', name: '눈 내리는 거리', draw(x, W, H, R) {
      fillAll(x, W, H, lin(x, 0, 0, 0, H, [[0, '#0b1438'], [0.55, '#2a2257'], [1, '#4a2f5c']]));
      // buildings
      let bx = -W * 0.05;
      while (bx < W * 1.05) {
        const bw = W * (0.12 + R() * 0.12), bh = H * (0.35 + R() * 0.35), top = H * 0.78 - bh, hue = ['#1b2147', '#241d45', '#1f2a4f', '#2b2048'][(R() * 4) | 0];
        x.fillStyle = hue; x.fillRect(bx, top, bw, bh + H);
        x.fillStyle = 'rgba(255,255,255,.07)'; x.fillRect(bx, top, bw, H * 0.012);   // snow on the roof
        const cols = Math.max(2, Math.round(bw / (W * 0.035))), rows = Math.max(2, Math.round(bh / (H * 0.07)));
        for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols; c++) {
          if (R() < 0.45) continue;
          const wx = bx + bw * (c + 0.25) / cols, wy = top + bh * (r + 0.3) / rows;
          x.fillStyle = R() < 0.8 ? 'rgba(255,205,120,.85)' : 'rgba(255,150,120,.75)'; x.fillRect(wx, wy, bw / cols * 0.5, bh / rows * 0.45);
        }
        bx += bw + W * 0.01;
      }
      // street and snow
      x.fillStyle = lin(x, 0, H * 0.76, 0, H, [[0, '#cfd8ef'], [1, '#f3f6ff']]); x.fillRect(0, H * 0.76, W, H * 0.24);
      x.fillStyle = 'rgba(80,90,140,.25)'; x.beginPath(); x.moveTo(W * 0.38, H * 0.76); x.lineTo(W * 0.62, H * 0.76); x.lineTo(W * 0.95, H); x.lineTo(W * 0.05, H); x.fill();
      // lamps
      [0.12, 0.88].forEach((t) => {
        const lx = W * t; x.fillStyle = '#121633'; x.fillRect(lx - W * 0.006, H * 0.32, W * 0.012, H * 0.46);
        x.save(); x.globalCompositeOperation = 'lighter'; x.fillStyle = rad(x, lx, H * 0.31, 0, W * 0.14, [[0, 'rgba(255,214,140,.9)'], [0.2, 'rgba(255,190,110,.45)'], [1, 'rgba(0,0,0,0)']]);
        x.beginPath(); x.arc(lx, H * 0.31, W * 0.14, 0, Math.PI * 2); x.fill(); x.restore();
      });
      stringLights(x, W, H * 0.08, H * 0.12, 16, R, ['#ff5a5a', '#ffd36b', '#6be08a', '#6bb8ff']);
      stringLights(x, W, H * 0.2, H * 0.08, 13, R, ['#ffd36b', '#ff8a5a', '#fff2c4']);
      bokeh(x, W, H, R, 22, ['rgba(255,200,120,1)', 'rgba(255,120,120,1)', 'rgba(140,200,255,1)'], 0.015, 0.05, 0.35, 0.25, 0.75);
      snow(x, W, H, R, 260, 0.9);
    } },
    { id: 'xmas_room', ed: 'xmas', name: '트리 거실', draw(x, W, H, R) {
      fillAll(x, W, H, lin(x, 0, 0, 0, H, [[0, '#5c1d24'], [0.7, '#7a2a2c'], [1, '#3b1a16']]));
      for (let i = 0; i < 18; i++) { x.fillStyle = i % 2 ? 'rgba(255,255,255,.03)' : 'rgba(0,0,0,.05)'; x.fillRect(i * W / 18, 0, W / 36, H * 0.72); }
      x.fillStyle = '#4a2a1c'; x.fillRect(0, H * 0.72, W, H * 0.28);
      x.fillStyle = 'rgba(255,255,255,.06)'; for (let i = 0; i < 9; i++) x.fillRect(0, H * (0.74 + i * 0.03), W, H * 0.003);
      // fireplace (right)
      const fx = W * 0.66, fw = W * 0.3, fy = H * 0.42;
      x.fillStyle = '#d9cfc2'; x.fillRect(fx, fy, fw, H * 0.32); x.fillStyle = '#efe8dd'; x.fillRect(fx - W * 0.02, fy - H * 0.035, fw + W * 0.04, H * 0.04);
      x.fillStyle = '#1a0f0c'; x.fillRect(fx + fw * 0.18, fy + H * 0.08, fw * 0.64, H * 0.24);
      x.save(); x.globalCompositeOperation = 'lighter';
      x.fillStyle = rad(x, fx + fw / 2, fy + H * 0.29, 0, fw * 0.5, [[0, 'rgba(255,200,90,1)'], [0.3, 'rgba(255,120,40,.7)'], [1, 'rgba(0,0,0,0)']]);
      x.fillRect(fx, fy, fw, H * 0.32); x.restore();
      // tree (left)
      const tx = W * 0.2, tb = H * 0.74;
      x.fillStyle = '#3b2412'; x.fillRect(tx - W * 0.02, tb - H * 0.06, W * 0.04, H * 0.06);
      for (let i = 0; i < 4; i++) {
        const w = W * (0.3 - i * 0.06), y = tb - H * 0.05 - i * H * 0.14;
        x.fillStyle = ['#14532d', '#166534', '#15803d', '#16a34a'][i];
        x.beginPath(); x.moveTo(tx - w / 2, y); x.lineTo(tx + w / 2, y); x.lineTo(tx, y - H * 0.24); x.fill();
      }
      x.fillStyle = '#ffd34d'; x.beginPath(); for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? W * 0.012 : W * 0.03; x.lineTo(tx + Math.cos(a) * r, tb - H * 0.66 + Math.sin(a) * r); } x.fill();
      for (let i = 0; i < 26; i++) { const t = R(), y = tb - H * 0.08 - t * H * 0.52, w = W * 0.13 * (1 - t * 0.85); dot(x, tx + (R() - 0.5) * w * 1.8, y, W * 0.008, ['#ff5a5a', '#ffd34d', '#7cc8ff', '#fff'][i % 4]); }
      bokeh(x, W, H, R, 26, ['rgba(255,210,130,1)', 'rgba(255,170,90,1)'], 0.01, 0.035, 0.45, 0.02, 0.6);
    } },
    { id: 'hanok', ed: 'ny', name: '한옥 마당', draw(x, W, H, R) {
      fillAll(x, W, H, lin(x, 0, 0, 0, H, [[0, '#a9cdea'], [0.55, '#e8eef0'], [1, '#efe4d0']]));
      [['#9fb3a8', 0.42, 0.05], ['#869d92', 0.47, 0.04]].forEach(([c, y, a]) => {
        x.fillStyle = c; x.beginPath(); x.moveTo(0, H); for (let i = 0; i <= 20; i++) x.lineTo(i * W / 20, H * (y + Math.sin(i * 0.9 + y * 30) * a)); x.lineTo(W, H); x.fill();
      });
      // building
      const top = H * 0.3, base = H * 0.68;
      x.fillStyle = '#efe6d6'; x.fillRect(W * 0.04, top + H * 0.1, W * 0.92, base - top - H * 0.1);
      for (let i = 0; i < 6; i++) {   // pillars + paper doors
        const px = W * (0.06 + i * 0.176);
        x.fillStyle = '#7a4a2a'; x.fillRect(px, top + H * 0.1, W * 0.018, base - top - H * 0.1);
        if (i < 5) {
          const dx = px + W * 0.03, dw = W * 0.135, dy = top + H * 0.15, dh = base - dy - H * 0.04;
          x.fillStyle = '#f7f0df'; x.fillRect(dx, dy, dw, dh);
          x.strokeStyle = 'rgba(122,74,42,.75)'; x.lineWidth = W * 0.002;
          for (let g = 1; g < 4; g++) { x.beginPath(); x.moveTo(dx + dw * g / 4, dy); x.lineTo(dx + dw * g / 4, dy + dh); x.stroke(); }
          for (let g = 1; g < 6; g++) { x.beginPath(); x.moveTo(dx, dy + dh * g / 6); x.lineTo(dx + dw, dy + dh * g / 6); x.stroke(); }
          x.strokeRect(dx, dy, dw, dh);
        }
      }
      x.fillStyle = '#5e3a22'; x.fillRect(W * 0.03, top + H * 0.085, W * 0.94, H * 0.022);   // beam
      // giwa roof with upturned eaves
      x.fillStyle = '#3c4149'; x.beginPath(); x.moveTo(-W * 0.04, top + H * 0.02);
      x.quadraticCurveTo(W * 0.06, top + H * 0.11, W * 0.2, top + H * 0.09); x.lineTo(W * 0.8, top + H * 0.09);
      x.quadraticCurveTo(W * 0.94, top + H * 0.11, W * 1.04, top + H * 0.02); x.lineTo(W * 0.86, top - H * 0.12); x.lineTo(W * 0.14, top - H * 0.12); x.closePath(); x.fill();
      x.strokeStyle = 'rgba(255,255,255,.12)'; x.lineWidth = W * 0.003;
      for (let i = 1; i < 26; i++) { const t = i / 26; x.beginPath(); x.moveTo(W * (0.14 + t * 0.72), top - H * 0.12); x.lineTo(W * (-0.02 + t * 1.04), top + H * 0.08); x.stroke(); }
      x.fillStyle = '#2b2f36'; x.fillRect(W * 0.12, top - H * 0.14, W * 0.76, H * 0.03);
      // stone base and yard
      x.fillStyle = '#b9b1a3'; x.fillRect(W * 0.02, base, W * 0.96, H * 0.05);
      x.fillStyle = lin(x, 0, base + H * 0.05, 0, H, [[0, '#d8c6a4'], [1, '#e9dcc2']]); x.fillRect(0, base + H * 0.05, W, H);
      // 청사초롱
      [0.25, 0.5, 0.75].forEach((t) => {
        const lx = W * t, ly = top + H * 0.2;
        x.strokeStyle = '#5e3a22'; x.beginPath(); x.moveTo(lx, top + H * 0.11); x.lineTo(lx, ly - H * 0.04); x.stroke();
        x.fillStyle = '#c8243a'; x.fillRect(lx - W * 0.02, ly - H * 0.04, W * 0.04, H * 0.045);
        x.fillStyle = '#2f4aa0'; x.fillRect(lx - W * 0.02, ly + H * 0.005, W * 0.04, H * 0.03);
        x.save(); x.globalCompositeOperation = 'lighter'; x.fillStyle = rad(x, lx, ly, 0, W * 0.06, [[0, 'rgba(255,220,150,.45)'], [1, 'rgba(0,0,0,0)']]);
        x.fillRect(lx - W * 0.06, ly - W * 0.06, W * 0.12, W * 0.12); x.restore();
      });
    } },
    { id: 'ny_moon', ed: 'ny', name: '보름달 밤', draw(x, W, H, R) {
      fillAll(x, W, H, lin(x, 0, 0, 0, H, [[0, '#0b1636'], [0.7, '#1f2f63'], [1, '#2c3a6e']]));
      for (let i = 0; i < 140; i++) dot(x, R() * W, R() * H * 0.6, W * (0.0008 + R() * 0.0016), `rgba(255,255,255,${0.4 + R() * 0.6})`);
      x.save(); x.globalCompositeOperation = 'lighter'; x.fillStyle = rad(x, W * 0.72, H * 0.24, W * 0.05, W * 0.3, [[0, 'rgba(255,236,180,.5)'], [1, 'rgba(0,0,0,0)']]); x.fillRect(0, 0, W, H); x.restore();
      dot(x, W * 0.72, H * 0.24, W * 0.085, '#fff1c7');
      x.fillStyle = 'rgba(220,200,150,.35)'; dot(x, W * 0.69, H * 0.21, W * 0.016, 'rgba(220,200,150,.35)'); dot(x, W * 0.75, H * 0.27, W * 0.02, 'rgba(220,200,150,.3)');
      [[0.62, '#121b3d'], [0.7, '#0c1430']].forEach(([y, c], j) => {   // roof silhouettes
        x.fillStyle = c; x.beginPath(); x.moveTo(0, H);
        for (let i = 0; i < 4; i++) { const s = W * (j ? 0.32 : 0.28), ox = i * s - (j ? s * 0.4 : 0), yy = H * y;
          x.lineTo(ox, yy + H * 0.03); x.quadraticCurveTo(ox + s * 0.12, yy - H * 0.01, ox + s * 0.25, yy - H * 0.04); x.lineTo(ox + s * 0.75, yy - H * 0.04); x.quadraticCurveTo(ox + s * 0.88, yy - H * 0.01, ox + s, yy + H * 0.03); }
        x.lineTo(W, H); x.fill();
      });
      for (let i = 0; i < 7; i++) {
        const lx = W * (0.08 + i * 0.14), ly = H * (0.78 + (i % 2) * 0.04);
        x.save(); x.globalCompositeOperation = 'lighter'; x.fillStyle = rad(x, lx, ly, 0, W * 0.07, [[0, 'rgba(255,120,80,.7)'], [1, 'rgba(0,0,0,0)']]); x.fillRect(lx - W * 0.07, ly - W * 0.07, W * 0.14, W * 0.14); x.restore();
        x.fillStyle = '#d2283c'; x.beginPath(); x.ellipse(lx, ly, W * 0.018, W * 0.024, 0, 0, Math.PI * 2); x.fill();
      }
    } },
    { id: 'sakura', ed: 'val', name: '벚꽃길', draw(x, W, H, R) {
      fillAll(x, W, H, lin(x, 0, 0, 0, H, [[0, '#cfe6f7'], [0.6, '#fbe9ee'], [1, '#f3dfe1']]));
      x.fillStyle = '#d9c3b6'; x.beginPath(); x.moveTo(W * 0.44, H * 0.55); x.lineTo(W * 0.56, H * 0.55); x.lineTo(W * 0.9, H); x.lineTo(W * 0.1, H); x.fill();
      x.fillStyle = '#b8d4a8'; x.beginPath(); x.moveTo(0, H * 0.55); x.lineTo(W * 0.44, H * 0.55); x.lineTo(W * 0.1, H); x.lineTo(0, H); x.fill();
      x.beginPath(); x.moveTo(W, H * 0.55); x.lineTo(W * 0.56, H * 0.55); x.lineTo(W * 0.9, H); x.lineTo(W, H); x.fill();
      const tree = (tx, ty, s) => {
        x.strokeStyle = '#5b3b33'; x.lineWidth = s * 0.08; x.lineCap = 'round';
        x.beginPath(); x.moveTo(tx, ty); x.lineTo(tx, ty - s * 0.9); x.stroke();
        x.lineWidth = s * 0.035; [[-0.5, -1.2], [0.45, -1.25], [-0.1, -1.4]].forEach(([dx, dy]) => { x.beginPath(); x.moveTo(tx, ty - s * 0.7); x.lineTo(tx + dx * s, ty + dy * s); x.stroke(); });
        for (let i = 0; i < 26; i++) {
          const a = R() * Math.PI * 2, r = s * (0.2 + R() * 0.55), cx = tx + Math.cos(a) * r * 1.2, cy = ty - s * 1.25 + Math.sin(a) * r * 0.7;
          dot(x, cx, cy, s * (0.12 + R() * 0.14), ['#f7b6c8', '#f9c9d6', '#f29db6', '#fde1e8'][(R() * 4) | 0]);
        }
      };
      for (let i = 0; i < 5; i++) { const t = i / 4, s = W * (0.06 + t * 0.12); tree(W * (0.4 - t * 0.38), H * (0.56 + t * 0.4), s); tree(W * (0.6 + t * 0.38), H * (0.56 + t * 0.4), s); }
      for (let i = 0; i < 90; i++) { x.save(); x.translate(R() * W, R() * H); x.rotate(R() * 3); x.fillStyle = `rgba(247,160,185,${0.5 + R() * 0.5})`; x.beginPath(); x.ellipse(0, 0, W * 0.006, W * 0.0035, 0, 0, Math.PI * 2); x.fill(); x.restore(); }
    } },
    { id: 'val_hearts', ed: 'val', name: '하트 조명', draw(x, W, H, R) {
      fillAll(x, W, H, lin(x, 0, 0, W, H, [[0, '#3a0f2e'], [0.6, '#5a1640'], [1, '#2a0b26']]));
      x.save(); x.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 34; i++) {
        const s = W * (0.02 + R() * 0.05), cx = R() * W, cy = R() * H, c = ['255,120,170', '255,170,200', '255,90,130', '255,210,160'][(R() * 4) | 0];
        x.globalAlpha = 0.25 + R() * 0.45; heart(x, cx, cy, s); x.fillStyle = `rgb(${c})`; x.shadowColor = `rgb(${c})`; x.shadowBlur = s; x.fill();
      }
      x.restore();
      stringLights(x, W, H * 0.06, H * 0.1, 14, R, ['#ff8fb1', '#ffd1dc', '#ff5c8a']);
    } },
    { id: 'grad_hall', ed: 'grad', name: '졸업식 강당', draw(x, W, H, R) {
      fillAll(x, W, H, '#1a1230');
      for (let i = 0; i < 24; i++) {   // curtain folds
        const cx = i * W / 24; x.fillStyle = lin(x, cx, 0, cx + W / 24, 0, [[0, '#5c1020'], [0.5, '#a3243a'], [1, '#5c1020']]); x.fillRect(cx, 0, W / 24 + 1, H * 0.74);
      }
      x.fillStyle = lin(x, 0, 0, 0, H * 0.12, [[0, '#3a0a16'], [1, '#7a1a2c']]); x.beginPath(); x.moveTo(0, 0); x.lineTo(W, 0); x.lineTo(W, H * 0.08);
      for (let i = 10; i >= 0; i--) x.quadraticCurveTo(W * (i + 0.5) / 10, H * 0.15, W * i / 10, H * 0.08); x.fill();
      // banner
      x.fillStyle = '#f5edd6'; x.fillRect(W * 0.24, H * 0.17, W * 0.52, H * 0.1); x.strokeStyle = '#c9a24a'; x.lineWidth = W * 0.004; x.strokeRect(W * 0.25, H * 0.18, W * 0.5, H * 0.08);
      x.fillStyle = '#7a1a2c'; x.font = `700 ${Math.round(H * 0.055)}px 'Song Myung', 'Apple SD Gothic Neo', serif`; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.fillText(tt('축 졸 업'), W / 2, H * 0.223);
      // stage
      x.fillStyle = lin(x, 0, H * 0.74, 0, H, [[0, '#8a5a32'], [1, '#5b3a20']]); x.fillRect(0, H * 0.74, W, H * 0.26);
      x.fillStyle = 'rgba(255,255,255,.08)'; for (let i = 0; i < 12; i++) x.fillRect(i * W / 12, H * 0.74, W * 0.002, H * 0.26);
      x.save(); x.globalCompositeOperation = 'lighter';
      [0.25, 0.5, 0.75].forEach((t) => { x.fillStyle = lin(x, 0, 0, 0, H, [[0, 'rgba(255,240,200,.35)'], [1, 'rgba(255,240,200,0)']]);
        x.beginPath(); x.moveTo(W * t - W * 0.02, 0); x.lineTo(W * t + W * 0.02, 0); x.lineTo(W * t + W * 0.14, H); x.lineTo(W * t - W * 0.14, H); x.fill(); });
      x.restore();
      for (let i = 0; i < 60; i++) { x.save(); x.translate(R() * W, R() * H * 0.9); x.rotate(R() * 3); x.fillStyle = ['#f2c14e', '#ffffff', '#6aa6ff'][i % 3]; x.globalAlpha = 0.85; x.fillRect(0, 0, W * 0.012, W * 0.005); x.restore(); }
    } },
    { id: 'bday_party', ed: 'bday', name: '생일 파티룸', draw(x, W, H, R) {
      fillAll(x, W, H, lin(x, 0, 0, 0, H, [[0, '#c9b6ef'], [0.75, '#e9d9f6'], [1, '#d6c1e8']]));
      for (let i = 0; i < 20; i++) { x.fillStyle = i % 2 ? 'rgba(255,255,255,.18)' : 'rgba(255,255,255,0)'; x.fillRect(i * W / 20, 0, W / 20, H * 0.8); }
      x.fillStyle = '#b98ad6'; x.fillRect(0, H * 0.8, W, H * 0.2);
      // bunting
      [[0.05, 0.08], [0.2, 0.06]].forEach(([y0, sag], k) => {
        const n = 11; x.strokeStyle = 'rgba(80,40,90,.6)'; x.lineWidth = W * 0.002; x.beginPath();
        for (let i = 0; i <= 30; i++) { const t = i / 30; x.lineTo(t * W, H * (y0 + Math.sin(t * Math.PI) * sag)); } x.stroke();
        for (let i = 0; i < n; i++) { const t = (i + 0.5) / n, px = t * W, py = H * (y0 + Math.sin(t * Math.PI) * sag), s = W * 0.03;
          x.fillStyle = ['#ff6b8b', '#ffd166', '#4ecdc4', '#7a6cff', '#ff9f43'][(i + k * 2) % 5]; x.beginPath(); x.moveTo(px - s, py); x.lineTo(px + s, py); x.lineTo(px, py + s * 1.6); x.fill(); }
      });
      balloon(x, W * 0.08, H * 0.45, W * 0.055, '#ff6b8b'); balloon(x, W * 0.16, H * 0.38, W * 0.05, '#ffd166'); balloon(x, W * 0.05, H * 0.3, W * 0.045, '#4ecdc4');
      balloon(x, W * 0.92, H * 0.42, W * 0.055, '#7a6cff'); balloon(x, W * 0.84, H * 0.35, W * 0.05, '#ff9f43'); balloon(x, W * 0.95, H * 0.28, W * 0.045, '#ff6b8b');
      for (let i = 0; i < 120; i++) { x.save(); x.translate(R() * W, R() * H); x.rotate(R() * 3); x.globalAlpha = 0.8; x.fillStyle = ['#ff6b8b', '#ffd166', '#4ecdc4', '#7a6cff', '#fff'][i % 5]; x.fillRect(0, 0, W * 0.009, W * 0.004); x.restore(); }
    } },
    { id: 'stars', name: '별밤', draw(x, W, H, R) {
      fillAll(x, W, H, lin(x, 0, 0, 0, H, [[0, '#050a22'], [0.6, '#16204d'], [1, '#2c2a5a']]));
      x.save(); x.translate(W * 0.5, H * 0.45); x.rotate(-0.5);
      x.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 700; i++) { const px = (R() - 0.5) * W * 1.6, py = (R() + R() + R() - 1.5) * H * 0.12; dot(x, px, py, W * (0.0006 + R() * 0.0012), `rgba(220,215,255,${0.15 + R() * 0.5})`); }
      x.fillStyle = rad(x, 0, 0, 0, W * 0.7, [[0, 'rgba(160,140,220,.22)'], [1, 'rgba(0,0,0,0)']]); x.scale(1, 0.25); x.beginPath(); x.arc(0, 0, W * 0.7, 0, Math.PI * 2); x.fill();
      x.restore();
      for (let i = 0; i < 220; i++) dot(x, R() * W, R() * H * 0.85, W * (0.0006 + R() * 0.002), `rgba(255,255,255,${0.3 + R() * 0.7})`);
      for (let i = 0; i < 7; i++) { const sx = R() * W, sy = R() * H * 0.6, s = W * 0.012; x.strokeStyle = 'rgba(255,255,255,.8)'; x.lineWidth = W * 0.0015;
        x.beginPath(); x.moveTo(sx - s, sy); x.lineTo(sx + s, sy); x.moveTo(sx, sy - s); x.lineTo(sx, sy + s); x.stroke(); }
      x.fillStyle = '#0a0d24'; x.beginPath(); x.moveTo(0, H); for (let i = 0; i <= 16; i++) x.lineTo(i * W / 16, H * (0.86 + Math.sin(i * 1.3) * 0.03 + R() * 0.01)); x.lineTo(W, H); x.fill();
    } },
    { id: 'sunset', name: '바닷가 노을', draw(x, W, H, R) {
      fillAll(x, W, H, lin(x, 0, 0, 0, H * 0.6, [[0, '#3b2a6b'], [0.45, '#c3507a'], [0.8, '#f59a5c'], [1, '#ffd08a']]));
      x.save(); x.globalCompositeOperation = 'lighter'; x.fillStyle = rad(x, W * 0.5, H * 0.58, 0, W * 0.45, [[0, 'rgba(255,220,150,.7)'], [1, 'rgba(0,0,0,0)']]); x.fillRect(0, 0, W, H); x.restore();
      dot(x, W * 0.5, H * 0.58, W * 0.075, '#ffe3a3');
      x.fillStyle = lin(x, 0, H * 0.6, 0, H * 0.82, [[0, '#7a3f6e'], [1, '#2f2c5c']]); x.fillRect(0, H * 0.6, W, H * 0.22);
      for (let i = 0; i < 26; i++) { const y = H * (0.61 + i * 0.008), w = W * (0.18 - i * 0.005) * (0.7 + R() * 0.6); x.fillStyle = `rgba(255,210,150,${0.5 - i * 0.016})`; x.fillRect(W * 0.5 - w / 2 + (R() - 0.5) * W * 0.03, y, w, H * 0.003); }
      x.fillStyle = lin(x, 0, H * 0.8, 0, H, [[0, '#d9a27a'], [1, '#f1c9a1']]); x.beginPath(); x.moveTo(0, H * 0.84); x.quadraticCurveTo(W * 0.5, H * 0.79, W, H * 0.85); x.lineTo(W, H); x.lineTo(0, H); x.fill();
      x.strokeStyle = 'rgba(255,255,255,.45)'; x.lineWidth = W * 0.002; x.beginPath(); x.moveTo(0, H * 0.835); x.quadraticCurveTo(W * 0.5, H * 0.785, W, H * 0.845); x.stroke();
      x.strokeStyle = 'rgba(40,20,50,.7)'; x.lineWidth = W * 0.003;
      for (let i = 0; i < 4; i++) { const bx = W * (0.18 + R() * 0.6), by = H * (0.2 + R() * 0.2), s = W * 0.015; x.beginPath(); x.moveTo(bx - s, by); x.quadraticCurveTo(bx - s / 2, by - s / 2, bx, by); x.quadraticCurveTo(bx + s / 2, by - s / 2, bx + s, by); x.stroke(); }
    } },
    { id: 'studio_cream', name: '스튜디오 크림', draw(x, W, H) {
      fillAll(x, W, H, rad(x, W * 0.5, H * 0.42, W * 0.05, W * 0.8, [[0, '#f6efe4'], [0.7, '#e2d6c4'], [1, '#bfae96']]));
      x.fillStyle = lin(x, 0, H * 0.78, 0, H, [[0, 'rgba(0,0,0,0)'], [1, 'rgba(90,70,50,.25)']]); x.fillRect(0, H * 0.78, W, H * 0.22);
    } },
    { id: 'studio_navy', name: '스튜디오 블루', draw(x, W, H) {
      fillAll(x, W, H, rad(x, W * 0.5, H * 0.42, W * 0.05, W * 0.8, [[0, '#3a4c86'], [0.7, '#1d2754'], [1, '#0c1230']]));
      x.fillStyle = lin(x, 0, H * 0.78, 0, H, [[0, 'rgba(0,0,0,0)'], [1, 'rgba(0,0,0,.35)']]); x.fillRect(0, H * 0.78, W, H * 0.22);
    } },
  ];
  const SPECIAL = [{ id: 'none', name: '원래대로' }, { id: 'blur', name: '배경 흐리게' }];
  function edNow() { return (MC.state && MC.state.edition) || 'xmas'; }
  function backgrounds(ed) {
    ed = ed || edNow();
    const mine = SCENES.filter((s) => s.ed === ed), any = SCENES.filter((s) => !s.ed), other = SCENES.filter((s) => s.ed && s.ed !== ed);
    return SPECIAL.concat(mine, any, other, [{ id: 'upload', name: '내 사진' }]).map((s) => ({ id: s.id, name: s.name, ed: s.ed || null }));
  }
  const sceneCache = new Map();
  function sceneCanvas(id, W, H) {
    const key = id + ':' + W + 'x' + H;
    if (sceneCache.has(key)) return sceneCache.get(key);
    const S = SCENES.find((s) => s.id === id); if (!S) return null;
    // drawn at half size and scaled up: a soft, out-of-focus look that keeps the person in front sharp
    const sw = Math.max(64, Math.round(W / 2)), sh = Math.max(48, Math.round(H / 2)), small = canvas(sw, sh), sx = ctx2d(small);
    try { S.draw(sx, sw, sh, mulberry(id.length * 7919 + 13)); } catch (e) { console.warn('[photofx] scene', id, e); }
    const c = canvas(W, H), x = ctx2d(c); x.imageSmoothingQuality = 'high'; x.drawImage(small, 0, 0, W, H);
    if (sceneCache.size > 12) { const k = sceneCache.keys().next().value; sceneCache.delete(k); }
    sceneCache.set(key, c);
    return c;
  }
  function drawCover(x, img, W, H) {
    const iw = img.width, ih = img.height, s = Math.max(W / iw, H / ih), w = iw * s, hh = ih * s;
    x.drawImage(img, (W - w) / 2, (H - hh) / 2, w, hh);
  }
  function backdrop(id, base, W, H) {   // → canvas W×H or null
    if (id === 'blur') {   // portrait-mode look: their own background, out of focus (small copy, box-blurred 3×, scaled up)
      const tw = Math.max(8, Math.round(W / 8)), th = Math.max(6, Math.round(H / 8)), t = canvas(tw, th), tx = ctx2d(t, true);
      tx.imageSmoothingQuality = 'high'; tx.drawImage(base, 0, 0, tw, th);
      const im = tx.getImageData(0, 0, tw, th), r = Math.max(1, Math.round(tw / 60));
      im.data.set(boxBlurRGB(boxBlurRGB(boxBlurRGB(im.data, tw, th, r), tw, th, r), tw, th, r)); tx.putImageData(im, 0, 0);
      const c = canvas(W, H), x = ctx2d(c); x.imageSmoothingQuality = 'high'; x.drawImage(t, 0, 0, W, H);
      return c;
    }
    if (id === 'upload') {
      if (!FX.upload) return null;
      const c = canvas(W, H), x = ctx2d(c); x.imageSmoothingQuality = 'high'; drawCover(x, FX.upload, W, H); return c;
    }
    return sceneCanvas(id, W, H);
  }
  // person over a new background (mask: refined alpha at low res, scaled up with smoothing = feathered edge)
  function composite(base, mask, bgId) {
    const W = base.width, H = base.height, back = backdrop(bgId, base, W, H);
    if (!back) return base;
    const person = canvas(W, H), px = ctx2d(person);
    px.drawImage(base, 0, 0, W, H);
    px.globalCompositeOperation = 'destination-in'; px.imageSmoothingEnabled = true; px.imageSmoothingQuality = 'high';
    px.drawImage(maskCanvas(mask), 0, 0, W, H);
    const out = canvas(W, H), ox = ctx2d(out);
    ox.drawImage(back, 0, 0);
    ox.drawImage(person, 0, 0);
    return out;
  }

  /* ================= 피부 보정 · 밝기 · 대비 ================= */
  function boxBlurRGB(src, W, H, r) {   // RGBA in, RGBA out (alpha copied), separable box
    const tmp = new Uint8ClampedArray(src.length), dst = new Uint8ClampedArray(src.length), d = 2 * r + 1;
    for (let y = 0; y < H; y++) {
      const row = y * W * 4;
      for (let c = 0; c < 3; c++) {
        let acc = 0;
        for (let k = -r; k <= r; k++) acc += src[row + clamp(k, 0, W - 1) * 4 + c];
        for (let x = 0; x < W; x++) { tmp[row + x * 4 + c] = acc / d; acc += src[row + Math.min(W - 1, x + r + 1) * 4 + c] - src[row + Math.max(0, x - r) * 4 + c]; }
      }
    }
    for (let x = 0; x < W; x++) {
      for (let c = 0; c < 3; c++) {
        let acc = 0;
        for (let k = -r; k <= r; k++) acc += tmp[clamp(k, 0, H - 1) * W * 4 + x * 4 + c];
        for (let y = 0; y < H; y++) { dst[(y * W + x) * 4 + c] = acc / d; acc += tmp[Math.min(H - 1, y + r + 1) * W * 4 + x * 4 + c] - tmp[Math.max(0, y - r) * W * 4 + x * 4 + c]; }
      }
    }
    for (let i = 3; i < src.length; i += 4) dst[i] = src[i];
    return dst;
  }
  // skin weight: skin-coloured (YCbCr), away from strong detail (eyes, brows, lips, hair edges), inside the person mask
  function skinPrep(d, W, H, mask) {
    const r = Math.max(2, Math.round(W / 170));
    const blur = boxBlurRGB(boxBlurRGB(d, W, H, r), W, H, r);
    const wt = new Float32Array(W * H);
    const mw = mask ? mask.w : 0, mh = mask ? mask.h : 0;
    for (let y = 0, i = 0; y < H; y++) {
      const my = mask ? Math.min(mh - 1, (y * mh / H) | 0) * mw : 0;
      for (let x = 0; x < W; x++, i++) {
        const j = i * 4, R = d[j], G = d[j + 1], B = d[j + 2];
        const Y = 0.299 * R + 0.587 * G + 0.114 * B, Cb = 128 - 0.168736 * R - 0.331264 * G + 0.5 * B, Cr = 128 + 0.5 * R - 0.418688 * G - 0.081312 * B;
        const ds = ((Cb - 109) / 21) ** 2 + ((Cr - 152) / 17) ** 2;
        let s = clamp((1.7 - ds) / 0.8, 0, 1);
        if (Y < 50) s *= Math.max(0, (Y - 20) / 30);
        if (s <= 0) continue;
        const Yb = 0.299 * blur[j] + 0.587 * blur[j + 1] + 0.114 * blur[j + 2];
        const e = clamp(1 - Math.abs(Y - Yb) / 24, 0, 1);
        s *= e * e;
        if (mask) s *= mask.a[my + Math.min(mw - 1, (x * mw / W) | 0)] / 255;
        wt[i] = s;
      }
    }
    const ws = blurF(wt, W, H, Math.max(1, Math.round(W / 400)));
    const w8 = new Uint8ClampedArray(W * H); for (let i = 0; i < ws.length; i++) w8[i] = ws[i] * 255;
    return { blur, w: w8, W, H };
  }
  function bcLUT(bright, contrast) {
    const lut = new Uint8ClampedArray(256), cf = 1 + contrast / 100, bf = bright * 1.4;
    for (let v = 0; v < 256; v++) lut[v] = (v - 128) * cf + 128 + bf;
    return lut;
  }
  function applyAdjust(d, prep, skin, bright, contrast) {   // in place on RGBA
    if (skin > 0 && prep) {
      const k = clamp(skin / 100, 0, 1) * 0.92, b = prep.blur, w = prep.w;
      for (let i = 0, j = 0; i < w.length; i++, j += 4) {
        const a = w[i]; if (!a) continue;
        const t = k * a / 255, lift = t * 5;
        d[j] = d[j] + t * (b[j] - d[j]) + lift; d[j + 1] = d[j + 1] + t * (b[j + 1] - d[j + 1]) + lift; d[j + 2] = d[j + 2] + t * (b[j + 2] - d[j + 2]) + lift;
      }
    }
    if (bright || contrast) {
      const lut = bcLUT(bright, contrast);
      for (let j = 0; j < d.length; j += 4) { d[j] = lut[d[j]]; d[j + 1] = lut[d[j + 1]]; d[j + 2] = lut[d[j + 2]]; }
    }
  }

  /* ================= the per-photo hook ================= */
  function bgFor(idx, e) { const id = FX.bg[idx]; if (!id || id === 'none') return 'none'; if (id === 'upload' && !FX.upload) return 'none'; return e && e.maskState === 'none' ? 'none' : id; }
  function process(src, idx) {
    if (framegen()) return null;
    const e = entry(idx, src);
    let bg = bgFor(idx, e);
    if (FX.skin === 0) e.prep = null;   // free the smoothing buffers when they aren't used
    if (bg === 'none') e.comp = null;
    if (bg === 'none' && neutral()) { e.out = null; return null; }
    let base = workOf(e), baseKey = 'work';
    if (bg !== 'none') {
      if (e.mask) {
        const key = bg + ':' + (bg === 'upload' ? FX.uploadVer : 0);
        if (!e.comp || e.comp.key !== key) e.comp = { key, canvas: composite(base, e.mask, bg) };
        base = e.comp.canvas; baseKey = key;
      } else if (e.maskState !== 'none') { setTimeout(ensureMasks, 0); }
    }
    if (neutral()) { e.out = null; return base; }
    const key = baseKey + '|' + FX.skin + '|' + FX.bright + '|' + FX.contrast;
    if (e.out && e.out.key === key) return e.out.canvas;
    const W = base.width, H = base.height;
    const c = e.out && e.out.canvas.width === W && e.out.canvas.height === H ? e.out.canvas : canvas(W, H);
    const x = ctx2d(c, true); x.clearRect(0, 0, W, H); x.drawImage(base, 0, 0);
    const im = x.getImageData(0, 0, W, H);
    let prep = null;
    if (FX.skin > 0) {
      if (!e.prep || e.prep.key !== baseKey + ':' + (e.mask ? 'm' : '')) e.prep = { key: baseKey + ':' + (e.mask ? 'm' : ''), data: skinPrep(new Uint8ClampedArray(im.data), W, H, e.mask) };
      prep = e.prep.data;
    }
    applyAdjust(im.data, prep, FX.skin, FX.bright, FX.contrast);
    x.putImageData(im, 0, 0);
    e.out = { key, canvas: c };
    return c;
  }
  if (PATCHED) MC.hooks.photo.push(process);

  /* ================= 움직이는 네컷 frames (js/motion.js patch calls this) ================= */
  const motionCache = new Map(); let motionSig = '';
  function motionFrame(idx, img, key) {
    if (framegen() || !img) return null;
    const bgId = FX.bg[idx] && FX.bg[idx] !== 'none' && !(FX.bg[idx] === 'upload' && !FX.upload) ? FX.bg[idx] : 'none';
    const useBg = bgId !== 'none' && !!seg;
    if (!useBg && neutral()) return null;
    const s = sig(); if (s !== motionSig) { motionCache.clear(); motionSig = s; }
    const ck = idx + ':' + key;
    if (motionCache.has(ck)) return motionCache.get(ck);
    const W = img.width, H = img.height, c = canvas(W, H), x = ctx2d(c, true);
    x.putImageData(img, 0, 0);
    let base = c, mask = null;
    if (useBg) {
      try { mask = segmentNow(img); if (mask.cover >= 0.015) base = composite(c, mask, bgId); else mask = null; } catch (e) { mask = null; }
    }
    let out;
    if (neutral()) out = ctx2d(base, true).getImageData(0, 0, W, H);
    else {
      const bx = ctx2d(base, true); out = bx.getImageData(0, 0, W, H);
      applyAdjust(out.data, FX.skin > 0 ? skinPrep(new Uint8ClampedArray(out.data), W, H, mask) : null, FX.skin, FX.bright, FX.contrast);
    }
    if (motionCache.size > 200) motionCache.clear();
    motionCache.set(ck, out);
    return out;
  }

  /* ================= public state changes ================= */
  function setBg(id, target) {
    const st = MC.state; if (!st) return;
    const list = target == null ? targets() : [].concat(target);
    if (!list.length) return;
    if (id === 'upload' && !FX.upload) return;
    list.forEach((i) => { if (id === 'none') delete FX.bg[i]; else FX.bg[i] = id; const e = cache.get(i); if (e) { if (e.maskState === 'none') e.maskState = ''; e.out = null; } });
    bump();
    markTiles();
    if (id !== 'none') {
      const missing = list.some((i) => { const e = st.shots[i] && entry(i, st.shots[i]); return e && !e.mask; });
      if (missing) { ensureMasks(); return; }
      status('', id === 'blur' ? '배경을 흐리게 했어요.' : '배경을 바꿨어요.');
    } else status('', '원래 배경으로 돌렸어요.');
    refresh(list);
  }
  let adjTimer = null;
  function setAdjust(o, now) {
    let ch = false;
    for (const k of ['skin', 'bright', 'contrast']) if (o && Number.isFinite(+o[k]) && +o[k] !== FX[k]) { FX[k] = clamp(Math.round(+o[k]), k === 'skin' ? 0 : -50, k === 'skin' ? 100 : 50); ch = true; }
    if (!ch) { if (now && adjTimer) { clearTimeout(adjTimer); adjTimer = null; refresh(); } return; }
    bump();
    clearTimeout(adjTimer); adjTimer = null;
    if (now) refresh(); else adjTimer = setTimeout(() => { adjTimer = null; refresh(); }, 90);
  }
  function reset(all) {
    FX.bg = {}; FX.skin = FX.bright = FX.contrast = 0; FX.target = 'all';
    if (all) { FX.upload = null; cache.clear(); motionCache.clear(); }
    bump();
  }
  function sig() { return 'fx' + FX.ver; }

  /* ================= UI (editor 사진 tab) ================= */
  let ui = null;
  function status(kind, text) {
    if (!ui) return;
    ui.st.textContent = text || '';
    ui.st.className = 'small pfx-st' + (kind ? ' ' + kind : '');
    ui.root.setAttribute('aria-busy', kind === 'busy' ? 'true' : 'false');
  }
  function markTiles() {
    if (!ui) return;
    const t = targets(), ids = t.map((i) => FX.bg[i] || 'none');
    const one = ids.length && ids.every((v) => v === ids[0]) ? ids[0] : null;
    $$('button[data-bg]', ui.tiles).forEach((b) => { const on = b.dataset.bg === one; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
    $$('button[data-tg]', ui.pick).forEach((b) => { const on = String(FX.target) === b.dataset.tg; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
  }
  function buildPicker() {
    if (!ui) return;
    const st = MC.state, sel = selectedShots();
    ui.pick.innerHTML = '';
    ui.pick.appendChild(h('button', { type: 'button', 'data-tg': 'all', class: 'pfx-all', 'aria-label': '네 장 모두', onclick: () => { FX.target = 'all'; markTiles(); }, text: '모두' }));
    sel.forEach((si, k) => {
      const c = canvas(64, 48); try { const x = ctx2d(c); drawCover(x, st.shots[si], 64, 48); } catch (e) { /* ignore */ }
      const b = h('button', { type: 'button', 'data-tg': String(k), 'aria-label': `${k + 1}번 사진만`, onclick: () => { FX.target = k; markTiles(); } }, c, h('span', { text: String(k + 1) }));
      ui.pick.appendChild(b);
    });
    if (FX.target !== 'all' && FX.target >= sel.length) FX.target = 'all';
  }
  function tileThumb(id) {
    const c = canvas(96, 72), x = ctx2d(c);
    if (id === 'none' || id === 'blur') {
      x.fillStyle = lin(x, 0, 0, 96, 72, [[0, '#8aa0c8'], [1, '#c8a0b8']]); x.fillRect(0, 0, 96, 72);
      if (id === 'blur') { x.fillStyle = 'rgba(255,255,255,.35)'; for (let i = 0; i < 6; i++) dot(x, 10 + i * 16, 20 + (i % 2) * 22, 12, 'rgba(255,255,255,.25)'); }
      x.fillStyle = 'rgba(30,30,50,.75)'; dot(x, 48, 32, 12, 'rgba(30,30,50,.75)'); x.beginPath(); x.ellipse(48, 72, 26, 22, 0, 0, Math.PI * 2); x.fill();
    } else if (id === 'upload') {
      if (FX.upload) drawCover(x, FX.upload, 96, 72);
      else { x.fillStyle = 'rgba(255,255,255,.08)'; x.fillRect(0, 0, 96, 72); x.font = '30px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('🖼️', 48, 37); }
    } else { const s = sceneCanvas(id, 192, 144); if (s) x.drawImage(s, 0, 0, 96, 72); }
    return c;
  }
  function buildTiles() {
    if (!ui) return;
    ui.tiles.innerHTML = '';
    for (const b of backgrounds()) {
      const btn = h('button', { type: 'button', 'data-bg': b.id, 'aria-pressed': 'false' }, tileThumb(b.id), b.name);
      btn.onclick = () => { if (b.id === 'upload') { ui.file.click(); return; } setBg(b.id); };
      ui.tiles.appendChild(btn);
    }
    markTiles();
  }
  function onFile(ev) {
    const f = ev.target.files && ev.target.files[0]; ev.target.value = '';
    if (!f) return;
    if (!/^image\//.test(f.type || 'image/')) { toast('사진 파일을 골라 주세요'); return; }
    const url = URL.createObjectURL(f), im = new Image();
    im.onload = () => {
      const s = Math.min(1, 2000 / Math.max(im.naturalWidth, im.naturalHeight)), c = canvas(im.naturalWidth * s, im.naturalHeight * s);
      ctx2d(c).drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      FX.upload = c; FX.uploadVer++;
      cache.forEach((e) => { if (e.comp && e.comp.key.startsWith('upload')) e.comp = null; });
      const ub = $('button[data-bg="upload"]', ui.tiles); if (ub) { const old = ub.querySelector('canvas'); if (old) old.replaceWith(tileThumb('upload')); }
      setBg('upload');
    };
    im.onerror = () => { URL.revokeObjectURL(url); toast('이 사진은 열 수 없어요'); };
    im.src = url;
  }
  function slider(id, label, min, max, val, onIn) {
    const inp = h('input', { type: 'range', id, min: String(min), max: String(max), step: '1', value: String(val), 'aria-label': label });
    const out = h('output', { for: id, text: String(val) });
    inp.addEventListener('input', () => { out.textContent = inp.value; onIn(+inp.value, false); });
    inp.addEventListener('change', () => onIn(+inp.value, true));
    return h('label', { class: 'pfx-range' }, h('span', { text: label }), inp, out);
  }
  function syncSliders() {
    if (!ui) return;
    [['pfxSkin', FX.skin], ['pfxBright', FX.bright], ['pfxContrast', FX.contrast]].forEach(([id, v]) => { const i = $('#' + id); if (i) { i.value = String(v); const o = i.parentNode.querySelector('output'); if (o) o.textContent = String(v); } });
  }
  function buildUI() {
    const tab = $('#s-edit .tab[data-t="photo"]'); if (!tab || $('#pfxAdjust')) return;
    const css = h('style', { id: 'pfxCss' }); css.textContent = CSS; document.head.appendChild(css);
    const filterSec = $('#filterSeg') ? $('#filterSeg').closest('section') : null;
    if (filterSec) { const h3 = filterSec.querySelector('h3'); if (h3) h3.textContent = '필터'; filterSec.appendChild(h('div', { class: 'small', text: '한 번 누르면 네 장에 같이 들어가요.' })); }
    let adjust, bgSec;
    if (!PATCHED) {
      adjust = h('section', { id: 'pfxAdjust' }, h('h3', { text: '보정 · 배경 바꾸기' }),
        h('p', { class: 'small', text: '이 기능은 앱을 새로 고친 뒤에 쓸 수 있어요.' }));
    } else {
      adjust = h('section', { id: 'pfxAdjust' }, h('h3', { text: '보정' }),
        slider('pfxSkin', '피부 보정', 0, 100, FX.skin, (v, now) => setAdjust({ skin: v }, now)),
        slider('pfxBright', '밝기', -40, 40, FX.bright, (v, now) => setAdjust({ bright: v }, now)),
        slider('pfxContrast', '대비', -40, 40, FX.contrast, (v, now) => setAdjust({ contrast: v }, now)),
        h('div', { class: 'pfx-row' }, h('button', { type: 'button', class: 'secondary', id: 'pfxAdjReset', text: '보정 처음으로', onclick: () => { setAdjust({ skin: 0, bright: 0, contrast: 0 }, true); syncSliders(); } })),
        h('p', { class: 'small', text: '피부는 매끈하게, 눈·눈썹·머리카락은 또렷하게 둬요.' }));
      const file = h('input', { type: 'file', accept: 'image/*', id: 'pfxFile', class: 'pfx-file', tabindex: '-1', 'aria-hidden': 'true' });
      file.addEventListener('change', onFile);
      bgSec = h('section', { id: 'pfxBg', 'aria-busy': 'false' }, h('h3', { text: '배경 바꾸기' }),
        h('p', { class: 'small', text: '사람만 따서 배경을 바꿔요. 바꿀 사진을 고른 뒤 배경을 눌러요.' }),
        h('div', { class: 'pfx-pick', id: 'pfxPick', role: 'group', 'aria-label': '배경을 바꿀 사진' }),
        h('div', { class: 'tiles four pfx-tiles', id: 'pfxTiles', role: 'group', 'aria-label': '새 배경' }),
        file,
        h('p', { class: 'small pfx-st', id: 'pfxSt', role: 'status', 'aria-live': 'polite' }),
        h('p', { class: 'small pfx-note', text: '사진은 이 기기 안에서만 처리되고, 원본은 그대로 남아요.' }));
    }
    const after = filterSec && filterSec.nextSibling;
    tab.insertBefore(adjust, after || null);
    if (bgSec) tab.insertBefore(bgSec, adjust.nextSibling);
    if (bgSec) ui = { root: bgSec, pick: $('#pfxPick'), tiles: $('#pfxTiles'), st: $('#pfxSt'), file: $('#pfxFile') };
  }
  let tilesEd = '';
  function onEditor() {
    const keep = new Set(selectedShots());
    for (const i of [...cache.keys()]) if (!keep.has(i)) cache.delete(i);   // photos no longer in the 4-cut
    if (!ui) return;
    buildPicker();
    if (tilesEd !== edNow()) { tilesEd = edNow(); buildTiles(); } else markTiles();
    syncSliders();
    if (!seg && !segP) status('', segFail ? '' : '처음 한 번 배경 바꾸기 도구(약 4MB)를 받아요.');
  }

  /* ================= hooks ================= */
  MC.hooks.onReset.push(() => { reset(false); cache.clear(); motionCache.clear(); syncSliders(); markTiles(); status('', ''); });
  MC.hooks.afterShot.push((i) => { cache.delete(i); });
  MC.hooks.onEditor.push(onEditor);
  MC.onReady(() => {
    ensureLooks();
    buildUI();
    // order swaps / reselects change which shots the four positions point to
    const order = $('#order'); if (order && order.addEventListener) order.addEventListener('click', () => setTimeout(() => { buildPicker(); markTiles(); }, 0));
  });

  const CSS = `
  #pfxAdjust .pfx-range{display:grid;grid-template-columns:5.5em 1fr 2.6em;align-items:center;gap:10px;min-height:44px;font-size:var(--mc-fs-sm,13px);color:var(--mc-text,#fff)}
  #pfxAdjust .pfx-range input{width:100%;min-height:44px;margin:0}
  #pfxAdjust .pfx-range output{font-variant-numeric:tabular-nums;color:var(--mc-muted,#bbb);text-align:right}
  .pfx-row{display:flex;gap:8px;margin:6px 0 4px}
  .pfx-row button{min-height:44px;flex:1 1 auto}
  .pfx-pick{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;margin:8px 0 10px}
  .pfx-pick button{position:relative;min-height:44px;padding:0;border:2px solid transparent;border-radius:var(--mc-r-sm,10px);overflow:hidden;background:var(--mc-surface,rgba(255,255,255,.06));color:var(--mc-text,#fff);font:inherit;font-size:var(--mc-fs-sm,13px);cursor:pointer}
  .pfx-pick button canvas{display:block;width:100%;height:auto;aspect-ratio:4/3}
  .pfx-pick button span{position:absolute;left:3px;top:3px;min-width:20px;height:20px;border-radius:10px;background:rgba(0,0,0,.6);color:#fff;font-size:12px;display:flex;align-items:center;justify-content:center}
  .pfx-pick button.on{border-color:var(--mc-gold,#f2c14e);background:var(--mc-sel-bg,rgba(242,193,78,.14))}
  .pfx-pick button.on span{background:var(--mc-gold,#f2c14e);color:var(--mc-on-gold,#2a1d00)}
  .pfx-tiles button canvas{aspect-ratio:4/3;width:100%;max-height:none}
  .pfx-file{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}
  .pfx-st{min-height:1.5em;margin:8px 0 0}
  .pfx-st.busy::before{content:'';display:inline-block;width:.9em;height:.9em;margin-right:6px;vertical-align:-1px;border-radius:50%;border:2px solid var(--mc-gold,#f2c14e);border-right-color:transparent;animation:pfxSpin .8s linear infinite}
  .pfx-st.err{color:var(--mc-danger,#ffb3bb)}
  .pfx-note{color:var(--mc-faint,#99a)}
  @keyframes pfxSpin{to{transform:rotate(360deg)}}
  @media (prefers-reduced-motion: reduce){.pfx-st.busy::before{animation:none;border-right-color:var(--mc-gold,#f2c14e)}}
  `;

  MC.photofx = {
    sig, state: () => JSON.parse(JSON.stringify({ bg: FX.bg, skin: FX.skin, bright: FX.bright, contrast: FX.contrast, target: FX.target, upload: !!FX.upload })),
    setBg, setAdjust, reset, backgrounds, motionFrame, loadSegmenter, patched: PATCHED,
    _t: { FX, cache, process, refineMask, blurF, boxBlurRGB, skinPrep, applyAdjust, bcLUT, composite, backdrop, sceneCanvas, SCENES, EXTRA_FILTERS, ensureLooks, simdOK,
      setSeg: (s) => { seg = s; segP = s ? Promise.resolve(s) : null; }, ensureMasks }
  };
})();

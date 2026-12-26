/* Moment Cut — 옷 색 맞춤 (outfit colour match).
 *
 * In the editor ("✨ 더 만들기" → 옷 색 맞춤) the 4 chosen photos are read in their lower-centre area (where the
 * clothes usually are). When MC.photofx offers a person mask (personMask(canvas) or mask(canvas) → canvas /
 * ImageData / {data,width,height}, alpha = person), only person pixels count. Skin tones are left out, the rest
 * is clustered (k-means in Lab) into the main clothing colours, and three frame colour schemes are suggested:
 * 톤온톤 (analogous), 보색 포인트 (complementary) and 깊은 톤 (dark) — or neutral schemes for black/white/grey
 * clothes. One tap applies one (studio background colours + title/text colours, contrast-checked); 되돌리기 undoes.
 * Everything runs on the device.
 *
 * Public: MC.outfit = { open(), analyse() → Promise<{colors:[{hex, share}], neutral}>, schemes(colors), apply(scheme), undo(), _t }
 */
(() => {
  'use strict';
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const $ = (s, r) => (r || document).querySelector(s);
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* ignore */ } };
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

  /* ---------------- colour maths ---------------- */
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const hex2 = (n) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0');
  const toHex = (r, g, b) => '#' + hex2(r) + hex2(g) + hex2(b);
  function hexRgb(h) { const m = /^#?([0-9a-f]{6})$/i.exec(String(h || '')); if (!m) return [0, 0, 0]; const n = parseInt(m[1], 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
  function rgbHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
    if (mx === mn) return [0, 0, l];
    const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h * 60, s, l];
  }
  function hsl(h, s, l) {
    h = ((h % 360) + 360) % 360; s = clamp(s, 0, 1); l = clamp(l, 0, 1);
    const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
    const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return toHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
  }
  function lin(c) { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
  function relLum(hex) { const [r, g, b] = hexRgb(hex); return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b); }
  function contrast(a, b) { const x = relLum(a), y = relLum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  function mixHex(a, b, t) { const A = hexRgb(a), B = hexRgb(b); return toHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t); }
  /** Push a text colour lighter or darker (keeping its hue) until it reaches `min` contrast on bg. */
  function ensure(fg, bg, min) {
    if (contrast(fg, bg) >= min) return fg;
    const towards = relLum(bg) > 0.4 ? '#000000' : '#ffffff';
    for (let t = 0.1; t <= 1.001; t += 0.1) { const c = mixHex(fg, towards, t); if (contrast(c, bg) >= min) return c; }
    return towards;
  }
  function rgbLab(r, g, b) {
    const R = lin(r), G = lin(g), B = lin(b);
    let x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047, y = R * 0.2126 + G * 0.7152 + B * 0.0722, z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
    const f = (t) => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
    x = f(x); y = f(y); z = f(z);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  }
  function isSkin(r, g, b) {
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b, cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    return cb >= 80 && cb <= 125 && cr >= 136 && cr <= 170 && r > 70 && r > b;
  }

  /* ---------------- sampling ---------------- */
  const SW = 72, SH = 54, REG = { x0: 0.2, x1: 0.8, y0: 0.56, y1: 0.98 };
  async function maskFor(canvas) {
    const fx = MC.photofx; if (!fx) return null;
    const fn = typeof fx.personMask === 'function' ? fx.personMask : typeof fx.mask === 'function' ? fx.mask : null;
    if (!fn) return null;
    try {
      const m = await Promise.race([Promise.resolve(fn.call(fx, canvas)), new Promise((r) => setTimeout(() => r(null), 2500))]);
      if (!m) return null;
      if (m.data && m.width && m.height) return m;
      if (m.getContext) { const x = m.getContext('2d'); return x.getImageData(0, 0, m.width, m.height); }
    } catch (e) { console.warn('[outfit] mask', e); }
    return null;
  }
  async function samplePixels(canvas, useMask) {
    const c = document.createElement('canvas'); c.width = SW; c.height = SH;
    const x = c.getContext('2d', { willReadFrequently: true }) || c.getContext('2d');
    const w = canvas.width, h = canvas.height;
    x.drawImage(canvas, w * REG.x0, h * REG.y0, w * (REG.x1 - REG.x0), h * (REG.y1 - REG.y0), 0, 0, SW, SH);
    const d = x.getImageData(0, 0, SW, SH).data;
    const mask = useMask ? await maskFor(canvas) : null;
    const out = [];
    for (let j = 0; j < SH; j++) for (let i = 0; i < SW; i++) {
      const p = (j * SW + i) * 4, r = d[p], g = d[p + 1], b = d[p + 2];
      let wgt = 1;
      if (mask) {
        const mx = Math.floor((REG.x0 + (i + 0.5) / SW * (REG.x1 - REG.x0)) * mask.width), my = Math.floor((REG.y0 + (j + 0.5) / SH * (REG.y1 - REG.y0)) * mask.height);
        wgt = mask.data[(my * mask.width + mx) * 4 + 3] / 255;
        if (wgt < 0.5) continue;
      }
      if (isSkin(r, g, b)) continue;
      // the centre column counts a bit more (the person is usually in the middle)
      wgt *= 1 - 0.5 * Math.abs(i / SW - 0.5);
      out.push([r, g, b, wgt]);
    }
    return { px: out, masked: !!mask };
  }

  function kmeans(px, k) {
    if (!px.length) return [];
    const lab = px.map((p) => rgbLab(p[0], p[1], p[2]));
    const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
    // farthest-point init (deterministic)
    const cent = [lab[Math.floor(lab.length / 2)].slice()];
    while (cent.length < k) {
      let best = -1, bi = 0;
      for (let i = 0; i < lab.length; i += 3) { let m = Infinity; for (const c of cent) m = Math.min(m, d2(lab[i], c)); if (m > best) { best = m; bi = i; } }
      if (best <= 0) break;
      cent.push(lab[bi].slice());
    }
    const asg = new Int16Array(lab.length);
    for (let it = 0; it < 10; it++) {
      const sum = cent.map(() => [0, 0, 0, 0, 0, 0, 0]);
      for (let i = 0; i < lab.length; i++) {
        let bi = 0, bd = Infinity;
        for (let c = 0; c < cent.length; c++) { const v = d2(lab[i], cent[c]); if (v < bd) { bd = v; bi = c; } }
        asg[i] = bi; const s = sum[bi], w = px[i][3];
        s[0] += lab[i][0] * w; s[1] += lab[i][1] * w; s[2] += lab[i][2] * w; s[3] += w; s[4] += px[i][0] * w; s[5] += px[i][1] * w; s[6] += px[i][2] * w;
      }
      sum.forEach((s, c) => { if (s[3] > 0) cent[c] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]; cent[c].rgb = [s[4] / s[3], s[5] / s[3], s[6] / s[3]]; cent[c].w = s[3]; });
    }
    const tot = cent.reduce((a, c) => a + (c.w || 0), 0) || 1;
    return cent.filter((c) => c.rgb && c.w).map((c) => ({ hex: toHex(c.rgb[0], c.rgb[1], c.rgb[2]), share: c.w / tot, lab: [c[0], c[1], c[2]] }))
      .sort((a, b) => b.share - a.share);
  }
  /** Merge near-identical clusters and drop specks. */
  function tidy(list) {
    const out = [];
    for (const c of list) {
      const twin = out.find((o) => Math.hypot(o.lab[0] - c.lab[0], o.lab[1] - c.lab[1], o.lab[2] - c.lab[2]) < 14);
      if (twin) twin.share += c.share; else out.push({ ...c });
    }
    return out.filter((c) => c.share >= 0.07).sort((a, b) => b.share - a.share).slice(0, 3);
  }

  function selectedShots() {
    const st = MC.state || {};
    if (!Array.isArray(st.selected) || !st.shots) return [];
    return st.selected.map((i) => st.shots[i]).filter((c) => c && c.width);
  }
  let cache = null;
  async function analyse() {
    const shots = selectedShots();
    if (!shots.length) return null;
    const key = shots.map((c) => (c._mcid || (c._mcid = Math.random().toString(36).slice(2)))).join(',');
    if (cache && cache.key === key) return cache.res;
    let px = [], masked = false;
    for (const s of shots) { const r = await samplePixels(s, true); px = px.concat(r.px); masked = masked || r.masked; }
    if (px.length > 6000) { const step = px.length / 6000, t = []; for (let i = 0; i < px.length; i += step) t.push(px[Math.floor(i)]); px = t; }
    const colors = tidy(kmeans(px, 5)).map((c) => { const [r, g, b] = hexRgb(c.hex); const [h, s, l] = rgbHsl(r, g, b); return { hex: c.hex, share: c.share, h, s, l }; });
    const chroma = colors.filter((c) => c.s > 0.18 && c.l > 0.1 && c.l < 0.92);
    const res = { colors, neutral: !chroma.length, main: chroma[0] || colors[0] || null, accent: chroma[1] || null, masked };
    cache = { key, res };
    return res;
  }

  /* ---------------- schemes ---------------- */
  const avgBg = (fx) => fx.mode === 'solid' ? fx.c1 : mixHex(fx.c1, fx.c2, fx.mode === 'grad' ? 0.5 : 0.3);
  function finish(s) {
    const bg = avgBg(s.fx), hardest = [s.fx.c1, s.fx.mode === 'grad' ? s.fx.c2 : s.fx.c1];
    let t = s.title, x = s.text;
    hardest.forEach((b) => { t = ensure(t, b, 3.2); x = ensure(x, b, 4.5); });
    return { ...s, title: t, text: x, bg };
  }
  function schemes(res) {
    if (!res || !res.main) return [];
    const m = res.main, h = m.h, s = m.s;
    let out;
    if (res.neutral) {
      const dark = m.l < 0.45;
      const acc = res.accent;
      out = [
        { id: 'mono', name: dark ? '모노 블랙' : '모노 화이트', why: dark ? '어두운 옷이 또렷해 보여요' : '밝은 옷이 깨끗해 보여요',
          fx: dark ? { mode: 'grad', c1: '#f4f4f2', c2: '#d9d9d6', angle: 180, size: 28 } : { mode: 'grad', c1: '#2b2d33', c2: '#15161a', angle: 180, size: 28 },
          title: dark ? '#1c1d21' : '#ffffff', text: dark ? '#3a3c43' : '#e6e6e6' },
        { id: 'beige', name: '따뜻한 베이지', why: '무채색 옷과 잘 어울리는 부드러운 톤이에요',
          fx: { mode: 'dots', c1: '#efe4d1', c2: '#e2d3b9', angle: 0, size: 26 }, title: '#6b4a2b', text: '#5a4632' },
        acc ? { id: 'accent', name: '포인트 컬러', why: '옷에 있는 색을 하나 골라 살렸어요',
          fx: { mode: 'grad', c1: hsl(acc.h, Math.min(0.7, acc.s), 0.86), c2: hsl(acc.h + 20, Math.min(0.6, acc.s), 0.74), angle: 160, size: 28 }, title: hsl(acc.h, 0.6, 0.3), text: hsl(acc.h, 0.35, 0.28) }
          : { id: 'navy', name: '클래식 네이비', why: '흑백 옷에 단정한 대비를 줘요',
            fx: { mode: 'grad', c1: '#22345f', c2: '#101a36', angle: 180, size: 28 }, title: '#f2c14e', text: '#e5eaf7' }
      ];
    } else {
      out = [
        { id: 'analog', name: '톤온톤', why: '옷과 같은 계열 색이라 자연스러워요',
          fx: { mode: 'grad', c1: hsl(h, Math.min(0.7, s * 0.7 + 0.1), 0.88), c2: hsl(h + 28, Math.min(0.6, s * 0.6 + 0.1), 0.78), angle: 180, size: 28 },
          title: hsl(h, 0.6, 0.3), text: hsl(h + 10, 0.35, 0.28) },
        { id: 'comp', name: '보색 포인트', why: '반대 색 배경이라 옷 색이 더 살아나요',
          fx: { mode: 'dots', c1: hsl(h + 180, 0.35, 0.9), c2: hsl(h + 180, 0.45, 0.8), angle: 0, size: 24 },
          title: hsl(h, Math.max(0.55, s), 0.38), text: hsl(h + 180, 0.4, 0.24) },
        { id: 'deep', name: '깊은 톤', why: '옷 색을 진하게 깔아 차분하고 고급스러워요',
          fx: { mode: 'grad', c1: hsl(h, Math.min(0.55, s), 0.24), c2: hsl(h + 18, Math.min(0.5, s), 0.12), angle: 180, size: 28 },
          title: res.accent ? hsl(res.accent.h, 0.7, 0.82) : hsl(h + 40, 0.75, 0.82), text: '#f1eee8' }
      ];
    }
    return out.map(finish);
  }

  /* ---------------- apply / undo ---------------- */
  let undoCfg = null, applied = '';
  const hasStudio = () => (MC.BGS || []).some((b) => b.id === 'studio');
  function cfgWith(base, sc) {
    const c = JSON.parse(JSON.stringify(base));
    if (hasStudio()) { c.bg = 'studio'; c.bgFx = { ...sc.fx, on: true }; }
    else { c.bg = 'custom'; c.bgColor = sc.fx.c1; }
    c.preset = ''; c.titleColor = sc.title; c.textColor = sc.text;
    return c;
  }
  function apply(sc) {
    const st = MC.state; if (!st || !st.cfg || !sc) return false;
    if (!undoCfg) undoCfg = JSON.parse(JSON.stringify(st.cfg));
    const ops = MC._studio && MC._studio.ops;
    if (hasStudio() && ops && typeof ops.setFx === 'function' && typeof ops.setCore === 'function') {
      ops.setFx({ mode: sc.fx.mode, c1: sc.fx.c1, c2: sc.fx.c2, angle: sc.fx.angle, size: sc.fx.size });
      ops.setCore('titleColor', sc.title); ops.setCore('textColor', sc.text);
    } else {
      const c = cfgWith(st.cfg, sc);
      Object.keys(st.cfg).forEach((k) => { if (!(k in c)) delete st.cfg[k]; });
      Object.assign(st.cfg, c);
    }
    applied = sc.id;
    try { MC.markAll && MC.markAll(); } catch (e) { /* ignore */ }
    try { MC.render(); } catch (e) { /* ignore */ }
    try { MC.ambience && MC.ambience.auto && MC.ambience.auto(); } catch (e) { /* ignore */ }
    return true;
  }
  function undo() {
    const st = MC.state; if (!undoCfg || !st) return false;
    Object.keys(st.cfg).forEach((k) => delete st.cfg[k]);
    Object.assign(st.cfg, undoCfg);
    undoCfg = null; applied = '';
    try { MC.markAll && MC.markAll(); } catch (e) { /* ignore */ }
    try { MC.render(); } catch (e) { /* ignore */ }
    return true;
  }

  /* ---------------- UI ---------------- */
  const CSS = `
  .mcoc-modal .modal-card{max-width:640px}
  .mcoc-sw{display:flex;gap:8px;justify-content:center;align-items:center;flex-wrap:wrap;margin:0 0 14px}
  .mcoc-sw span{display:inline-flex;align-items:center;gap:6px;font-size:var(--mc-fs-sm,13px);color:var(--mc-muted,#b6bdd5)}
  .mcoc-sw i{display:inline-block;width:26px;height:26px;border-radius:50%;border:2px solid rgba(255,255,255,.7);box-shadow:0 1px 4px rgba(0,0,0,.4)}
  .mcoc-list{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
  .mcoc-opt{display:flex;flex-direction:column;align-items:center;gap:6px;padding:10px 8px 12px;border-radius:var(--mc-r-md,14px);border:1px solid var(--mc-border,rgba(255,255,255,.12));
    background:var(--mc-surface,rgba(255,255,255,.055));color:var(--mc-text,#f7f3ec);font:inherit;cursor:pointer;min-height:44px}
  .mcoc-opt:hover{background:var(--mc-surface-hover,rgba(255,255,255,.13))}
  .mcoc-opt[aria-pressed="true"]{border-color:var(--mc-gold,#f2c14e);background:var(--mc-sel-bg,rgba(242,193,78,.14))}
  .mcoc-opt:focus-visible{outline:2px solid var(--mc-focus,#f2c14e);outline-offset:2px}
  .mcoc-opt canvas{display:block;max-width:100%;max-height:min(30vh,230px);width:auto;height:auto;border-radius:4px;box-shadow:0 6px 18px rgba(0,0,0,.4)}
  .mcoc-opt b{font-weight:600}
  .mcoc-opt small{color:var(--mc-muted,#b6bdd5);font-size:var(--mc-fs-xs,12px);line-height:1.4}
  .mcoc-row{display:flex;gap:8px;justify-content:center;margin-top:14px;flex-wrap:wrap}
  .mcoc-row button{min-height:44px;flex:1 1 160px}
  .mcoc-row button[hidden]{display:none}
  @media (max-width:560px){.mcoc-list{grid-template-columns:1fr 1fr 1fr;gap:6px}.mcoc-opt small{display:none}}
  @media print{.mcoc-modal{display:none!important}}`;
  let ui = null;
  function build() {
    const m = el('div', { class: 'modal mcoc-modal', hidden: true, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mcocT' });
    const card = el('div', { class: 'modal-card' });
    const sw = el('div', { class: 'mcoc-sw', 'aria-live': 'polite' }), list = el('div', { class: 'mcoc-list' });
    const undoB = el('button', { class: 'secondary', type: 'button', text: '↩︎ 원래 색으로', hidden: true, onclick: () => { if (undo()) { toast('원래 프레임 색으로 돌렸어요'); refresh(); } } });
    const doneB = el('button', { class: 'primary', type: 'button', text: '완료', onclick: close });
    card.append(el('button', { class: 'close', type: 'button', 'aria-label': '닫기', text: '✕', onclick: close }),
      el('h2', { id: 'mcocT', text: '옷 색 맞춤' }), el('p', { text: '사진 속 옷 색을 읽어서 어울리는 프레임 색을 골랐어요. 눌러서 바로 바꿔 보세요.' }),
      sw, list, el('div', { class: 'mcoc-row' }, [undoB, doneB]),
      el('p', { class: 'small', text: '사진은 이 기기 안에서만 읽어요.' }));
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
    document.body.appendChild(m);
    ui = { m, card, sw, list, undoB, last: null, res: null, sch: [] };
  }
  function refresh() {
    if (!ui) return;
    ui.undoB.hidden = !undoCfg;
    Array.from(ui.list.children).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === applied)));
  }
  function preview(sc) {
    const c = document.createElement('canvas');
    const base = undoCfg || MC.state.cfg, cfg = cfgWith(base, sc);
    const L = MC.getLayout(cfg.layout, cfg), scale = Math.min(230 / L.H, 190 / L.W) * Math.min(2, window.devicePixelRatio || 1);
    let imgs = []; try { imgs = MC.images ? MC.images() : []; } catch (e) { imgs = []; }
    try { MC.compose(c, cfg, imgs, { scale, stickers: MC.state.stickers || [], active: -1, bgImg: null }); } catch (e) { console.warn('[outfit] preview', e); }
    c.setAttribute('aria-hidden', 'true');
    return c;
  }
  const NAMES = [[0, 0.12, '검정'], [0.88, 1.01, '흰색']];
  function colorName(c) {
    for (const [a, b, n] of NAMES) if (c.l >= a && c.l < b) return n;
    if (c.s < 0.15) return c.l < 0.5 ? '짙은 회색' : '밝은 회색';
    const h = c.h, base = h < 15 || h >= 340 ? '빨강' : h < 40 ? '주황' : h < 65 ? '노랑' : h < 160 ? '초록' : h < 200 ? '청록' : h < 250 ? '파랑' : h < 290 ? '보라' : '분홍';
    if (base === '주황' && c.l < 0.45) return '갈색';
    return (c.l < 0.35 ? '진한 ' : c.l > 0.72 ? '연한 ' : '') + base;
  }
  async function open() {
    if (selectedShots().length < 1) { toast('먼저 사진을 골라 주세요'); return; }
    if (!ui) build();
    ui.last = document.activeElement;
    ui.m.hidden = false;
    ui.sw.textContent = '옷 색을 읽는 중이에요…'; ui.list.textContent = '';
    let res = null;
    try { res = await analyse(); } catch (e) { console.warn('[outfit]', e); }
    if (ui.m.hidden) return;
    if (!res || !res.main) { ui.sw.textContent = '옷 색을 찾지 못했어요. 옷이 화면 아래쪽에 보이게 찍으면 더 잘 읽어요.'; refresh(); return; }
    ui.res = res; ui.sch = schemes(res);
    ui.sw.textContent = '';
    ui.sw.append(el('span', { text: '찍힌 옷 색' }));
    res.colors.forEach((c) => ui.sw.append(el('span', null, [el('i', { style: `background:${c.hex}`, 'aria-hidden': 'true' }), document.createTextNode(`${colorName(c)} ${Math.round(c.share * 100)}%`)])));
    ui.sch.forEach((sc) => {
      const b = el('button', { type: 'button', class: 'mcoc-opt', 'data-id': sc.id, 'aria-pressed': 'false', 'aria-label': `${sc.name} 적용: ${sc.why}`,
        onclick: () => { apply(sc); refresh(); toast(`${sc.name} 색을 적용했어요`); } }, [preview(sc), el('b', { text: sc.name }), el('small', { text: sc.why })]);
      ui.list.appendChild(b);
    });
    refresh();
    setTimeout(() => { const f = ui.list.querySelector('button'); try { f && f.focus(); } catch (e) { /* ignore */ } }, 0);
  }
  function close() {
    if (!ui || ui.m.hidden) return;
    ui.m.hidden = true;
    try { ui.last && ui.last.focus && ui.last.focus(); } catch (e) { /* ignore */ }
  }

  MC.hooks.onReset.push(() => { cache = null; undoCfg = null; applied = ''; });
  MC.hooks.onShow.push((id) => { if (id !== 's-edit') { close(); undoCfg = null; applied = ''; } });
  MC.onReady(() => {
    const st = el('style', { id: 'mcoc-css' }); st.textContent = CSS; (document.head || document.body).appendChild(st);
    const add = (o) => {
      if (MC.editorMore) return MC.editorMore.add(o);
      const slot = $('#slotEdit'); if (slot) slot.appendChild(el('button', { class: 'secondary', type: 'button', text: o.icon + ' ' + o.title, onclick: o.onClick }));
      return null;
    };
    add({ id: 'outfit', icon: '🎨', title: '옷 색 맞춤', desc: '옷 색에 어울리는 프레임 색 추천', order: 30,
      when: () => selectedShots().length ? true : '먼저 사진을 골라 주세요.', onClick: open });
  });

  MC.outfit = { open, analyse, schemes, apply, undo, _t: { kmeans, tidy, isSkin, rgbHsl, hsl, contrast, ensure, samplePixels, cfgWith, colorName, reset: () => { cache = null; undoCfg = null; applied = ''; } } };
})();

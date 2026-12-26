/* Moment Cut — 카드 만들기 (postcards, invitations, thank-you cards).
 *
 * "✨ 더 만들기" → 카드 만들기 turns the finished 4-cut (MC.exportCanvas()) into:
 *   · 엽서      4×6 in postcard: 앞면 (photo + title + short line) and 뒷면 (message, To/From, address lines, a tiny stamp).
 *   · 초대장    5×7 in folded card: 겉면 (photo + event title) and 안쪽 (message, 언제 / 어디서 / 메모, From).
 *   · 감사 카드 5×7 in folded card: 겉면 (photo + title) and 안쪽 (To, message, From).
 * Templates per occasion (colours, title, procedural motif — all originals). Every text field is editable; the
 * entries are remembered on this device (localStorage['momentcut:cards:v1']).
 * Export: each page as PNG (300 dpi), a PDF (one page per side; folded cards as 10×7 in sheets with a fold line, to print
 * both sides and fold), and print (the same sheets through the browser's print dialog).
 *
 * Public: MC.cards = { open(kind?, template?), render(page, opts) → canvas, pages() → [{id,name}], makePDF() → Blob, print(), state(), _t }
 */
(() => {
  'use strict';
  const tt = (s) => (window.MC && typeof window.MC.t === 'function' ? window.MC.t(s) : s);   // English UI (js/i18n.js)
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const KEY = 'momentcut:cards:v1';
  const DPI = 300;
  const $ = (s, r) => (r || document).querySelector(s);
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* ignore */ } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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

  /* ---------------- kinds and templates ---------------- */
  const KINDS = {
    postcard: { name: '엽서', size: [6, 4], pages: [{ id: 'front', name: '앞면' }, { id: 'back', name: '뒷면' }], fields: ['title', 'line', 'to', 'message', 'from'] },
    invite: { name: '초대장', size: [5, 7], fold: true, pages: [{ id: 'cover', name: '겉면' }, { id: 'inside', name: '안쪽' }], fields: ['title', 'line', 'message', 'when', 'where', 'memo', 'from'] },
    thanks: { name: '감사 카드', size: [5, 7], fold: true, pages: [{ id: 'cover', name: '겉면' }, { id: 'inside', name: '안쪽' }], fields: ['title', 'to', 'message', 'from'] }
  };
  const FIELD = {
    title: { label: '제목', max: 24 }, line: { label: '작은 글', max: 40 }, to: { label: '받는 사람', max: 20 }, from: { label: '보내는 사람', max: 20 },
    message: { label: '메시지', max: 240, area: true }, when: { label: '언제', max: 40, ph: '예: 1월 11일 토요일 저녁 6시' },
    where: { label: '어디서', max: 50, ph: '예: 우리 집 / ○○카페 2층' }, memo: { label: '메모', max: 60, ph: '예: 오는지 1월 5일까지 알려 주세요' }
  };
  const T = {
    postcard: [
      { id: 'xmas', name: '크리스마스', paper: '#fbf6ec', ink: '#7d1220', accent: '#1f7048', motif: 'snow', title: 'Merry Christmas', line: '따뜻한 크리스마스 보내요', message: '올해도 고마웠어요. 행복한 크리스마스 보내요!' },
      { id: 'ny', name: '새해 인사', paper: '#f7efe0', ink: '#9b1b25', accent: '#c48c28', motif: 'knots', title: '새해 복 많이 받으세요', line: '올해도 잘 부탁해요', message: '새해에는 늘 건강하고 좋은 일만 가득하길 바라요.' },
      { id: 'love', name: '사랑해요', paper: '#fff1f4', ink: '#a3194f', accent: '#e8487a', motif: 'hearts', title: 'With Love', line: '함께라서 좋아요', message: '같이 찍은 오늘, 오래오래 기억할게요.' },
      { id: 'daily', name: '안부', paper: '#f4f7fb', ink: '#22345f', accent: '#5a8fd0', motif: 'dots', title: '잘 지내요?', line: '오늘의 우리', message: '문득 생각나서 엽서를 보내요. 곧 또 봐요!' },
      { id: 'travel', name: '여행', paper: '#eef8f6', ink: '#145a5a', accent: '#e39a3b', motif: 'waves', title: 'Greetings from', line: '여기서 인사를 보내요', message: '여기는 날씨가 정말 좋아요. 다음엔 같이 와요!' }
    ],
    invite: [
      { id: 'party', name: '생일 파티', paper: '#fff6ea', ink: '#8a2a5a', accent: '#e8487a', motif: 'confetti', title: '생일 파티에 초대해요', line: '함께 축하해 주세요', message: '맛있는 것 먹고 사진도 찍어요. 꼭 와 주세요!' },
      { id: 'gather', name: '모임', paper: '#f3f6fb', ink: '#22345f', accent: '#f2a93b', motif: 'stars', title: '우리 모여요', line: '편하게 놀러 오세요', message: '오랜만에 다 같이 얼굴 봐요.' },
      { id: 'wedding', name: '결혼식', paper: '#fbf8f2', ink: '#5b4a33', accent: '#b9975b', motif: 'leaves', title: '저희 결혼합니다', line: '소중한 날에 함께해 주세요', message: '서로를 아끼며 살아가겠습니다. 오셔서 축복해 주세요.' },
      { id: 'event', name: '행사', paper: '#f2f5f0', ink: '#1f4f36', accent: '#3a8f62', motif: 'ribbon', title: '초대합니다', line: '함께해 주세요', message: '즐거운 시간을 준비했어요.' }
    ],
    thanks: [
      { id: 'thanks', name: '고마워요', paper: '#fdf7ee', ink: '#6b3a1e', accent: '#e39a3b', motif: 'dots', title: 'Thank You', line: '정말 고마워요', message: '덕분에 행복한 하루였어요. 진심으로 고마워요.' },
      { id: 'congrats', name: '축하해요', paper: '#f4f1fb', ink: '#3a1f78', accent: '#f2c14e', motif: 'confetti', title: '축하해요!', line: '', message: '정말 수고 많았어요. 앞으로도 응원할게요!' },
      { id: 'teacher', name: '감사합니다', paper: '#f3f8f1', ink: '#24553a', accent: '#c8202f', motif: 'leaves', title: '감사합니다', line: '', message: '늘 따뜻하게 가르쳐 주셔서 감사합니다.' },
      { id: 'family', name: '사랑해요', paper: '#fff3f1', ink: '#8a1f2e', accent: '#e8627c', motif: 'hearts', title: '사랑해요', line: '', message: '늘 곁에 있어 줘서 고마워요. 사랑해요.' }
    ]
  };
  const EDITION_DEFAULT = { xmas: ['postcard', 'xmas'], ny: ['postcard', 'ny'], val: ['postcard', 'love'], grad: ['thanks', 'congrats'], bday: ['invite', 'party'] };

  function loadState() {
    try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s && typeof s === 'object') return s; } catch (e) { /* ignore */ }
    return null;
  }
  const S = { kind: 'postcard', tpl: 'xmas', page: 0, f: {}, fixed: false };
  (() => { const s = loadState(); if (s) { if (KINDS[s.kind]) S.kind = s.kind; if (typeof s.tpl === 'string') S.tpl = s.tpl; if (s.f && typeof s.f === 'object') S.f = s.f; S.fixed = true; } })();
  function saveState() { try { localStorage.setItem(KEY, JSON.stringify({ kind: S.kind, tpl: S.tpl, f: S.f })); } catch (e) { /* ignore */ } }
  const clean = (v, n) => String(v == null ? '' : v).replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '').slice(0, n);
  function tpl() { return (T[S.kind] || T.postcard).find((t) => t.id === S.tpl) || T[S.kind][0]; }
  function val(k) {
    const own = S.f[S.kind] && S.f[S.kind][k];
    if (own != null && own !== '') return clean(own, FIELD[k].max);
    const t = tpl();
    return t[k] != null ? tt(t[k]) : '';
  }

  /* ---------------- drawing helpers ---------------- */
  const FONT_UI = "'IBM Plex Sans KR', 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif";
  const FONT_HAND = "'Jua', 'IBM Plex Sans KR', 'Apple SD Gothic Neo', sans-serif";
  const FONT_DISP = "'Song Myung', 'IBM Plex Sans KR', serif";
  const FONT_BRAND = "'Playfair Display', Georgia, serif";
  function wrap(x, text, maxW) {
    const out = [];
    String(text || '').split('\n').forEach((para) => {
      let line = '';
      const tokens = para.match(/\S+\s*|\s+/g) || [''];
      tokens.forEach((tk) => {
        if (x.measureText(line + tk).width <= maxW) { line += tk; return; }
        if (line.trim()) { out.push(line.trimEnd()); line = ''; }
        // a word longer than the line (often Korean without spaces): break by characters
        for (const ch of Array.from(tk)) {
          if (x.measureText(line + ch).width > maxW && line) { out.push(line); line = ''; }
          line += ch;
        }
      });
      out.push(line.trimEnd());
    });
    return out;
  }
  /** Fit text into a box: shrinks the font until it fits; returns the used size. */
  function textBox(x, text, { x: bx, y: by, w, h, size, min, font, color, align = 'center', lh = 1.45, valign = 'top' }) {
    let s = size, lines;
    for (;;) { x.font = font.replace('{s}', Math.round(s)); lines = wrap(x, text, w); if (lines.length * s * lh <= h || s <= min) break; s *= 0.92; }
    const maxLines = Math.max(1, Math.floor(h / (s * lh)));
    if (lines.length > maxLines) { lines = lines.slice(0, maxLines); lines[maxLines - 1] = lines[maxLines - 1].replace(/.?$/, '…'); }
    x.fillStyle = color; x.textAlign = align; x.textBaseline = 'top';
    const tot = lines.length * s * lh;
    let y = valign === 'middle' ? by + (h - tot) / 2 : valign === 'bottom' ? by + h - tot : by;
    const ax = align === 'center' ? bx + w / 2 : align === 'right' ? bx + w : bx;
    lines.forEach((ln) => { x.fillText(ln, ax, y + s * (lh - 1) / 2); y += s * lh; });
    return { size: s, height: tot };
  }
  function hexRgb(h) { const m = /^#?([0-9a-f]{6})$/i.exec(String(h || '')); if (!m) return [0, 0, 0]; const n = parseInt(m[1], 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
  const rgba = (h, a) => { const c = hexRgb(h); return `rgba(${c[0]},${c[1]},${c[2]},${a})`; };
  function rnd(seed) { let a = seed | 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function paperFill(x, W, H, col) {
    x.fillStyle = col; x.fillRect(0, 0, W, H);
    const r = rnd(77); x.fillStyle = 'rgba(90,70,40,.05)';
    for (let i = 0; i < W * H / 9000; i++) { x.beginPath(); x.arc(r() * W, r() * H, 0.6 + r() * 1.6, 0, 7); x.fill(); }
  }
  function heart(x, cx, cy, s) { x.beginPath(); x.moveTo(cx, cy + s * 0.35); x.bezierCurveTo(cx - s * 0.6, cy - s * 0.05, cx - s * 0.28, cy - s * 0.5, cx, cy - s * 0.18); x.bezierCurveTo(cx + s * 0.28, cy - s * 0.5, cx + s * 0.6, cy - s * 0.05, cx, cy + s * 0.35); x.fill(); }
  function starP(x, cx, cy, r) { x.beginPath(); for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * 0.45 : r; x.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr); } x.closePath(); x.fill(); }
  function flake(x, cx, cy, r) { x.save(); x.translate(cx, cy); x.lineCap = 'round'; for (let i = 0; i < 6; i++) { x.rotate(Math.PI / 3); x.beginPath(); x.moveTo(0, 0); x.lineTo(0, -r); x.moveTo(0, -r * 0.55); x.lineTo(r * 0.25, -r * 0.8); x.moveTo(0, -r * 0.55); x.lineTo(-r * 0.25, -r * 0.8); x.stroke(); } x.restore(); }
  function leaf(x, cx, cy, s, a) { x.save(); x.translate(cx, cy); x.rotate(a); x.beginPath(); x.moveTo(0, 0); x.quadraticCurveTo(s * 0.5, -s * 0.35, s, 0); x.quadraticCurveTo(s * 0.5, s * 0.35, 0, 0); x.fill(); x.restore(); }
  /** Decoration along the edges; `safe` = rectangles to keep clear (photo, text). */
  function motif(x, W, H, t, safe) {
    const r = rnd(t.id.length * 131 + W), u = Math.min(W, H);
    const free = (px, py, pad) => !(safe || []).some((b) => px > b.x - pad && px < b.x + b.w + pad && py > b.y - pad && py < b.y + b.h + pad);
    const edgePts = (n) => { const pts = []; let tries = 0; while (pts.length < n && tries++ < n * 30) { const e = r() < 0.5, px = e ? r() * W : (r() < 0.5 ? r() * W * 0.09 : W - r() * W * 0.09), py = e ? (r() < 0.5 ? r() * H * 0.09 : H - r() * H * 0.09) : r() * H; if (free(px, py, u * 0.02)) pts.push([px, py]); } return pts; };
    x.save();
    if (t.motif === 'snow') { x.strokeStyle = rgba(t.accent, 0.55); x.lineWidth = u * 0.004; edgePts(26).forEach(([a, b]) => flake(x, a, b, u * (0.012 + r() * 0.02))); }
    else if (t.motif === 'hearts') { x.fillStyle = rgba(t.accent, 0.5); edgePts(24).forEach(([a, b]) => heart(x, a, b, u * (0.02 + r() * 0.025))); }
    else if (t.motif === 'stars') { x.fillStyle = rgba(t.accent, 0.7); edgePts(22).forEach(([a, b]) => starP(x, a, b, u * (0.008 + r() * 0.016))); }
    else if (t.motif === 'confetti') {
      const cols = [t.accent, t.ink, '#f2c14e', '#5aa7d6'];
      edgePts(40).forEach(([a, b], i) => { x.fillStyle = rgba(cols[i % 4], 0.7); x.save(); x.translate(a, b); x.rotate(r() * 3); x.fillRect(-u * 0.007, -u * 0.003, u * 0.014, u * 0.006); x.restore(); });
    } else if (t.motif === 'leaves') { x.fillStyle = rgba(t.accent, 0.45); edgePts(22).forEach(([a, b]) => leaf(x, a, b, u * (0.03 + r() * 0.02), r() * 6.3)); }
    else if (t.motif === 'waves') {
      x.strokeStyle = rgba(t.accent, 0.45); x.lineWidth = u * 0.005;
      for (let k = 0; k < 3; k++) { const y = H - u * (0.025 + k * 0.018); x.beginPath(); for (let px = 0; px <= W; px += u * 0.01) x.lineTo(px, y + Math.sin(px / (u * 0.04) + k) * u * 0.006); x.stroke(); }
    } else if (t.motif === 'knots') {
      x.strokeStyle = rgba(t.ink, 0.35); x.lineWidth = u * 0.004; const m = u * 0.035;
      x.strokeRect(m, m, W - 2 * m, H - 2 * m); x.strokeRect(m * 1.35, m * 1.35, W - 2.7 * m, H - 2.7 * m);
      x.fillStyle = rgba(t.ink, 0.55); [[m, m], [W - m, m], [m, H - m], [W - m, H - m]].forEach(([a, b]) => { x.save(); x.translate(a, b); x.rotate(Math.PI / 4); x.fillRect(-m * 0.35, -m * 0.35, m * 0.7, m * 0.7); x.restore(); });
    } else if (t.motif === 'ribbon') {
      x.fillStyle = rgba(t.accent, 0.8); x.fillRect(0, H * 0.06, W, u * 0.012); x.fillRect(0, H * 0.94 - u * 0.012, W, u * 0.012);
    } else { x.fillStyle = rgba(t.accent, 0.35); edgePts(36).forEach(([a, b]) => { x.beginPath(); x.arc(a, b, u * (0.004 + r() * 0.008), 0, 7); x.fill(); }); }
    x.restore();
  }
  function placePhoto(x, img, box, opts) {
    opts = opts || {};
    const s = Math.min(box.w / img.width, box.h / img.height), w = img.width * s, h = img.height * s;
    const px = box.x + (box.w - w) / 2, py = box.y + (opts.top ? 0 : (box.h - h) / 2);
    x.save(); x.shadowColor = 'rgba(40,25,5,.28)'; x.shadowBlur = Math.min(w, h) * 0.04; x.shadowOffsetY = Math.min(w, h) * 0.012;
    x.drawImage(img, px, py, w, h); x.restore();
    return { x: px, y: py, w, h };
  }
  function brandMark(x, cx, y, size, col) {
    x.save(); x.fillStyle = col; x.textAlign = 'center'; x.textBaseline = 'alphabetic'; x.globalAlpha = 0.55;
    x.font = `italic 700 ${Math.round(size)}px ${FONT_BRAND}`; x.fillText('Moment Cut', cx, y); x.restore();
  }

  /* ---------------- pages ---------------- */
  let photo = null;   // the finished 4-cut, made when the dialog opens
  function getPhoto() {
    if (photo && photo.width) return photo;
    try { photo = MC.exportCanvas(); } catch (e) { photo = null; }
    return photo;
  }
  function pageSize(kind) { const K = KINDS[kind]; return [Math.round(K.size[0] * DPI), Math.round(K.size[1] * DPI)]; }

  function postFront(x, W, H, t, img) {
    paperFill(x, W, H, t.paper);
    const m = W * 0.05, a = img.width / img.height;
    let pb, tb;
    if (a < 1.4) {   // strip or square: photo on the left, words on the right
      const ph = H - 2 * m; pb = { x: m, y: m, w: Math.min(ph * a, W * 0.56), h: ph };
      const r = placePhoto(x, img, pb);
      tb = { x: r.x + r.w + m, y: m * 1.4, w: W - (r.x + r.w + m) - m, h: H - 2.8 * m };
      pb = r;
    } else {         // wide: photo on top, words below
      pb = placePhoto(x, img, { x: m, y: m, w: W - 2 * m, h: H * 0.62 }, { top: true });
      tb = { x: m, y: pb.y + pb.h + m * 0.6, w: W - 2 * m, h: H - (pb.y + pb.h + m * 0.6) - m };
    }
    motif(x, W, H, t, [pb, tb]);
    const title = val('title'), line = val('line');
    const r1 = textBox(x, title, { ...tb, h: tb.h * 0.6, size: H * 0.1, min: H * 0.04, font: `{s}px ${FONT_DISP}`, color: t.ink, valign: line ? 'bottom' : 'middle', lh: 1.25 });
    if (line) textBox(x, line, { x: tb.x, y: tb.y + tb.h * 0.6 + H * 0.02, w: tb.w, h: tb.h * 0.4 - H * 0.02, size: Math.min(H * 0.045, r1.size * 0.55), min: H * 0.025, font: `{s}px ${FONT_HAND}`, color: rgba(t.ink, 0.8) });
    brandMark(x, tb.x + tb.w / 2, H - m * 0.6, H * 0.028, t.ink);
  }
  function miniStamp(x, img, bx, by, bw, bh, t) {
    // a tiny postage stamp made of the first photo slot of the 4-cut, with perforated edges
    x.save();
    x.fillStyle = '#ffffff'; x.shadowColor = 'rgba(0,0,0,.18)'; x.shadowBlur = bw * 0.04; x.fillRect(bx, by, bw, bh); x.shadowBlur = 0;
    const hole = bw * 0.035;
    x.globalCompositeOperation = 'destination-out';
    for (let px = bx; px <= bx + bw + 0.1; px += hole * 2.6) { x.beginPath(); x.arc(px, by, hole, 0, 7); x.arc(px, by + bh, hole, 0, 7); x.fill(); }
    for (let py = by; py <= by + bh + 0.1; py += hole * 2.6) { x.beginPath(); x.arc(bx, py, hole, 0, 7); x.arc(bx + bw, py, hole, 0, 7); x.fill(); }
    x.globalCompositeOperation = 'source-over';
    const ix = bx + bw * 0.1, iy = by + bh * 0.1, iw = bw * 0.8, ih = bh * 0.68;
    if (img) {
      const L = MC.state && MC.state.cfg ? MC.getLayout(MC.state.cfg.layout, MC.state.cfg) : null, sl = L && L.slots && L.slots[0];
      const sc = L ? img.width / L.W : 1;
      const sx = sl ? sl.x * sc : 0, sy = sl ? sl.y * sc : 0, sw = sl ? sl.w * sc : img.width, sh = sl ? sl.h * sc : img.height;
      const k = Math.max(iw / sw, ih / sh), cw = iw / k, ch = ih / k;
      x.drawImage(img, sx + (sw - cw) / 2, sy + (sh - ch) / 2, cw, ch, ix, iy, iw, ih);
    }
    x.fillStyle = t.ink; x.textAlign = 'center'; x.textBaseline = 'middle'; x.font = `700 ${Math.round(bh * 0.1)}px ${FONT_UI}`;
    x.fillText('MOMENT CUT', bx + bw / 2, by + bh * 0.89);
    x.restore();
  }
  function postBack(x, W, H, t, img) {
    paperFill(x, W, H, t.paper);
    const m = W * 0.05, mid = W * 0.56;
    x.fillStyle = t.ink; x.textAlign = 'left'; x.textBaseline = 'alphabetic';
    x.font = `italic 700 ${Math.round(H * 0.065)}px ${FONT_BRAND}`; x.fillText('Post Card', m, m + H * 0.05);
    x.strokeStyle = rgba(t.ink, 0.35); x.lineWidth = W * 0.0018;
    x.beginPath(); x.moveTo(mid, m * 1.6); x.lineTo(mid, H - m * 1.2); x.stroke();
    // message (left)
    textBox(x, val('message'), { x: m, y: m + H * 0.11, w: mid - 2 * m, h: H * 0.6, size: H * 0.05, min: H * 0.026, font: `{s}px ${FONT_HAND}`, color: t.ink, align: 'left', lh: 1.6 });
    const from = val('from');
    if (from) { x.font = `${Math.round(H * 0.042)}px ${FONT_HAND}`; x.fillStyle = t.ink; x.textAlign = 'right'; x.textBaseline = 'alphabetic'; x.fillText('From. ' + from, mid - m, H - m * 1.4); }
    // stamp + address (right)
    const sw = W * 0.14, sh = sw * 1.2;
    miniStamp(x, img, W - m - sw, m, sw, sh, t);
    const to = val('to');
    const ly0 = H * 0.5, gap = H * 0.11;
    for (let i = 0; i < 4; i++) { x.beginPath(); x.moveTo(mid + m, ly0 + i * gap); x.lineTo(W - m, ly0 + i * gap); x.stroke(); }
    x.font = `${Math.round(H * 0.045)}px ${FONT_HAND}`; x.fillStyle = t.ink; x.textAlign = 'left'; x.textBaseline = 'alphabetic';
    x.fillText('To. ' + (to || ''), mid + m, ly0 - H * 0.02);
    motif(x, W, H, t, [{ x: m * 0.5, y: m * 0.5, w: W - m, h: H - m }]);
    brandMark(x, W - m - sw / 2, H - m * 0.6, H * 0.026, t.ink);
  }
  function foldCover(x, W, H, t, img) {
    paperFill(x, W, H, t.paper);
    const m = W * 0.08;
    const pb = placePhoto(x, img, { x: m, y: m, w: W - 2 * m, h: H * 0.6 });
    const tb = { x: m, y: pb.y + pb.h + H * 0.035, w: W - 2 * m, h: H - (pb.y + pb.h + H * 0.035) - m * 1.2 };
    motif(x, W, H, t, [pb, tb]);
    const title = val('title'), sub = S.kind === 'thanks' ? (val('to') ? 'To. ' + val('to') : '') : val('line');
    textBox(x, title, { x: tb.x, y: tb.y, w: tb.w, h: tb.h * (sub ? 0.6 : 1), size: W * 0.09, min: W * 0.04, font: `{s}px ${FONT_DISP}`, color: t.ink, valign: 'middle', lh: 1.25 });
    if (sub) textBox(x, sub, { x: tb.x, y: tb.y + tb.h * 0.62, w: tb.w, h: tb.h * 0.38, size: W * 0.045, min: W * 0.026, font: `{s}px ${FONT_HAND}`, color: rgba(t.ink, 0.82) });
  }
  function foldInside(x, W, H, t) {
    paperFill(x, W, H, t.paper);
    const m = W * 0.1;
    motif(x, W, H, t, [{ x: m * 0.6, y: m * 0.6, w: W - m * 1.2, h: H - m * 1.2 }]);
    let y = m * 1.2;
    x.textAlign = 'center'; x.textBaseline = 'top';
    if (S.kind === 'thanks') {
      const to = val('to');
      if (to) { x.font = `${Math.round(W * 0.05)}px ${FONT_HAND}`; x.fillStyle = t.ink; x.textAlign = 'left'; x.fillText('To. ' + to, m, y); y += W * 0.1; }
      textBox(x, val('message'), { x: m, y, w: W - 2 * m, h: H * 0.62, size: W * 0.06, min: W * 0.03, font: `{s}px ${FONT_HAND}`, color: t.ink, align: 'left', lh: 1.7, valign: 'middle' });
    } else {
      x.font = `${Math.round(W * 0.07)}px ${FONT_DISP}`; x.fillStyle = t.ink; x.fillText(val('title') || tt('초대합니다'), W / 2, y); y += W * 0.13;
      const r = textBox(x, val('message'), { x: m, y, w: W - 2 * m, h: H * 0.24, size: W * 0.056, min: W * 0.028, font: `{s}px ${FONT_HAND}`, color: t.ink, lh: 1.6, valign: 'middle' });
      y += Math.max(r.height, H * 0.12) + H * 0.05;
      x.strokeStyle = rgba(t.accent, 0.8); x.lineWidth = W * 0.004; x.beginPath(); x.moveTo(W * 0.4, y); x.lineTo(W * 0.6, y); x.stroke(); y += H * 0.04;
      [['when', '언제'], ['where', '어디서'], ['memo', '메모']].forEach(([k, lab]) => {
        const v = val(k); if (!v) return;
        x.textAlign = 'center'; x.textBaseline = 'top'; x.font = `700 ${Math.round(W * 0.036)}px ${FONT_UI}`; x.fillStyle = t.accent; x.fillText(tt(lab), W / 2, y); y += W * 0.06;
        const rr = textBox(x, v, { x: m, y, w: W - 2 * m, h: H * 0.11, size: W * 0.056, min: W * 0.028, font: `{s}px ${FONT_UI}`, color: t.ink, lh: 1.4 });
        y += rr.height + H * 0.05;
      });
    }
    const from = val('from');
    if (from) { x.font = `${Math.round(W * 0.05)}px ${FONT_HAND}`; x.fillStyle = t.ink; x.textAlign = 'right'; x.textBaseline = 'alphabetic'; x.fillText('From. ' + from, W - m, H - m); }
  }
  function foldBack(x, W, H, t) {
    paperFill(x, W, H, t.paper);
    brandMark(x, W / 2, H * 0.9, W * 0.05, t.ink);
    x.save(); x.fillStyle = rgba(t.ink, 0.45); x.textAlign = 'center'; x.font = `${Math.round(W * 0.025)}px ${FONT_UI}`; x.fillText(tt('우리만의 네컷'), W / 2, H * 0.93); x.restore();
  }

  /** Render one page (index into KINDS[kind].pages) or a print sheet ('sheet-out' / 'sheet-in'). */
  function render(page, opts) {
    opts = opts || {};
    const img = getPhoto(); if (!img) return null;
    const K = KINDS[S.kind], t = tpl(), [W, H] = pageSize(S.kind), sc = opts.scale || 1;
    const c = document.createElement('canvas');
    const id = typeof page === 'string' ? page : K.pages[page] ? K.pages[page].id : K.pages[0].id;
    if (id === 'sheet-out' || id === 'sheet-in') {   // folded card: 10×7 in sheet, left | right panel, fold line in the middle
      c.width = Math.round(W * 2 * sc); c.height = Math.round(H * sc);
      const x = c.getContext('2d'); x.scale(sc, sc);
      const panel = (fn, ox) => { x.save(); x.translate(ox, 0); x.beginPath(); x.rect(0, 0, W, H); x.clip(); fn(x, W, H, t, img); x.restore(); };
      if (id === 'sheet-out') { panel(foldBack, 0); panel(foldCover, W); } else { panel((xx, w, h, tt) => { paperFill(xx, w, h, tt.paper); motif(xx, w, h, tt, [{ x: w * 0.12, y: h * 0.12, w: w * 0.76, h: h * 0.76 }]); }, 0); panel(foldInside, W); }
      x.setLineDash([W * 0.01, W * 0.012]); x.strokeStyle = 'rgba(0,0,0,.18)'; x.lineWidth = W * 0.0015;
      x.beginPath(); x.moveTo(W, 0); x.lineTo(W, H * 0.03); x.moveTo(W, H * 0.97); x.lineTo(W, H); x.stroke();
      return c;
    }
    c.width = Math.round(W * sc); c.height = Math.round(H * sc);
    const x = c.getContext('2d'); x.scale(sc, sc);
    const fn = { front: postFront, back: postBack, cover: foldCover, inside: foldInside }[id] || postFront;
    fn(x, W, H, t, img);
    return c;
  }
  function pages() { return KINDS[S.kind].pages.map((p) => ({ ...p })); }
  function sheets() { return KINDS[S.kind].fold ? ['sheet-out', 'sheet-in'] : KINDS[S.kind].pages.map((p) => p.id); }

  /* ---------------- PDF (JPEG pages, DCTDecode) ---------------- */
  function b64bytes(dataURL) {
    const b = atob(dataURL.slice(dataURL.indexOf(',') + 1)), u = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
    return u;
  }
  function buildPDF(imgs) {   // imgs: [{jpeg: Uint8Array, w, h (px), pw, ph (pt)}]
    const enc = new TextEncoder(), parts = [], offs = [];
    let len = 0;
    const push = (p) => { const u = typeof p === 'string' ? enc.encode(p) : p; parts.push(u); len += u.length; };
    const obj = (n, body) => { offs[n] = len; push(`${n} 0 obj\n`); body(); push('\nendobj\n'); };
    push('%PDF-1.4\n%MCUT\n');
    const n = imgs.length, kids = [];
    for (let i = 0; i < n; i++) kids.push(`${3 + i * 3} 0 R`);
    obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
    obj(2, () => push(`<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${n} >>`));
    imgs.forEach((im, i) => {
      const p = 3 + i * 3, cId = p + 1, xId = p + 2, pw = im.pw.toFixed(2), ph = im.ph.toFixed(2);
      obj(p, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im${i} ${xId} 0 R >> >> /Contents ${cId} 0 R >>`));
      const cs = `q ${pw} 0 0 ${ph} 0 0 cm /Im${i} Do Q`;
      obj(cId, () => { push(`<< /Length ${cs.length} >>\nstream\n`); push(cs); push('\nendstream'); });
      obj(xId, () => { push(`<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.jpeg.length} >>\nstream\n`); push(im.jpeg); push('\nendstream'); });
    });
    const xref = len, total = 3 + n * 3;
    let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
    for (let i = 1; i < total; i++) x += String(offs[i]).padStart(10, '0') + ' 00000 n \n';
    push(x + `trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    const out = new Uint8Array(len); let o = 0; parts.forEach((u) => { out.set(u, o); o += u.length; });
    return out;
  }
  async function makePDF() {
    const list = [];
    for (const id of sheets()) {
      const c = render(id); if (!c) return null;
      const jpeg = b64bytes(c.toDataURL('image/jpeg', 0.92));
      list.push({ jpeg, w: c.width, h: c.height, pw: c.width / DPI * 72, ph: c.height / DPI * 72 });
      c.width = c.height = 0;
      await sleep(0);
    }
    return new Blob([buildPDF(list)], { type: 'application/pdf' });
  }

  /* ---------------- print ---------------- */
  async function print() {
    ['mccPrint', 'mccPrintCss'].forEach((id) => { const o = document.getElementById(id); if (o) o.remove(); });
    document.body.classList.remove('mcc-printing');
    const ids = sheets(), K = KINDS[S.kind];
    const [w, h] = K.fold ? [K.size[0] * 2, K.size[1]] : K.size;
    const box = el('div', { id: 'mccPrint', 'aria-hidden': 'true' });
    const style = el('style', { id: 'mccPrintCss' });
    style.textContent = `@media print{@page{size:${w}in ${h}in;margin:0}
      body.mcc-printing > *:not(#mccPrint){display:none!important}
      body.mcc-printing #mccPrint{display:block!important}
      #mccPrint img{display:block;width:${w}in;height:${h}in;page-break-after:always;break-after:page}
      #mccPrint img:last-child{page-break-after:auto;break-after:auto}}
      #mccPrint{display:none}`;
    const loads = ids.map((id) => new Promise((res) => {
      const c = render(id); const im = new Image(); im.alt = '';
      im.onload = im.onerror = () => res(); im.src = c.toDataURL('image/jpeg', 0.95); c.width = c.height = 0; box.appendChild(im);
    }));
    document.head.appendChild(style); document.body.appendChild(box);
    await Promise.all(loads);
    document.body.classList.add('mcc-printing');
    const done = () => { document.body.classList.remove('mcc-printing'); box.remove(); style.remove(); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    await sleep(60);
    try { window.print(); } catch (e) { /* ignore */ }
  }

  /* ---------------- UI ---------------- */
  const CSS = `
  .mcc-modal .modal-card{max-width:940px;width:100%;padding:22px 20px 18px;text-align:left}
  .mcc-modal .modal-card h2{text-align:center}
  .mcc-grid{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:18px;align-items:start}
  .mcc-prev{display:flex;flex-direction:column;align-items:center;gap:10px;position:sticky;top:0}
  .mcc-prev canvas{display:block;max-width:100%;max-height:min(56vh,560px);width:auto;height:auto;border-radius:4px;box-shadow:var(--mc-shadow-photo,0 18px 50px rgba(0,0,0,.55))}
  .mcc-seg{display:flex;flex-wrap:wrap;gap:6px}
  .mcc-seg button{flex:1 1 0;min-width:70px;min-height:44px;border-radius:var(--mc-r-pill,999px);border:1px solid var(--mc-border,rgba(255,255,255,.12));background:var(--mc-surface,rgba(255,255,255,.055));color:var(--mc-text,#f7f3ec);font:inherit;cursor:pointer;padding:6px 12px}
  .mcc-seg button[aria-pressed="true"]{border-color:var(--mc-gold,#f2c14e);background:var(--mc-sel-bg,rgba(242,193,78,.14));color:var(--mc-gold-hi,#ffdf8c)}
  .mcc-seg button:focus-visible{outline:2px solid var(--mc-focus,#f2c14e);outline-offset:2px}
  .mcc-form{display:grid;gap:10px}
  .mcc-fields{display:grid;grid-template-columns:1fr 1fr;gap:8px}
  .mcc-fields label{display:flex;flex-direction:column;gap:4px;font-size:var(--mc-fs-sm,13px);color:var(--mc-muted,#b6bdd5)}
  .mcc-fields label.wide{grid-column:1/-1}
  .mcc-fields input,.mcc-fields textarea{min-height:44px;border-radius:var(--mc-r-sm,10px);border:1px solid var(--mc-border-strong,rgba(255,255,255,.24));background:var(--mc-sunken,rgba(3,7,24,.42));color:var(--mc-text,#f7f3ec);font:inherit;padding:8px 12px}
  .mcc-fields textarea{min-height:84px;resize:vertical}
  .mcc-acts{display:flex;flex-wrap:wrap;gap:8px}
  .mcc-acts button{flex:1 1 130px;min-height:48px}
  .mcc-sub{font-size:var(--mc-fs-sm,13px);color:var(--mc-muted,#b6bdd5);margin:0}
  @media (max-width:760px){.mcc-grid{grid-template-columns:1fr}.mcc-prev{position:static}.mcc-prev canvas{max-height:38vh}.mcc-fields{grid-template-columns:1fr}}
  @media print{.mcc-modal{display:none!important}}`;
  let ui = null, redrawT = 0;
  function seg(items, cur, onPick, label) {
    const box = el('div', { class: 'mcc-seg', role: 'group', 'aria-label': label });
    items.forEach((it) => box.appendChild(el('button', { type: 'button', 'data-v': it.id, 'aria-pressed': String(it.id === cur), text: it.name, onclick: () => onPick(it.id) })));
    return box;
  }
  function build() {
    const m = el('div', { class: 'modal mcc-modal', hidden: true, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mccT' });
    const card = el('div', { class: 'modal-card' });
    const cv = el('canvas', { role: 'img', 'aria-label': '카드 미리 보기' });
    const pageBox = el('div', { class: 'mcc-pages' });
    const kindBox = el('div'), tplBox = el('div'), fields = el('div', { class: 'mcc-fields' }), sub = el('p', { class: 'mcc-sub' });
    const pngB = el('button', { class: 'primary', type: 'button', text: '💾 PNG로 저장', onclick: onPNG });
    const pdfB = el('button', { class: 'secondary', type: 'button', text: '📄 PDF로 저장', onclick: onPDF });
    const prB = el('button', { class: 'secondary', type: 'button', text: '🖨️ 인쇄하기', onclick: () => print() });
    card.append(el('button', { class: 'close', type: 'button', 'aria-label': '닫기', text: '✕', onclick: close }),
      el('h2', { id: 'mccT', text: '카드 만들기' }),
      el('div', { class: 'mcc-grid' }, [
        el('div', { class: 'mcc-prev' }, [cv, pageBox, sub]),
        el('div', { class: 'mcc-form' }, [kindBox, tplBox, fields, el('div', { class: 'mcc-acts' }, [pngB, pdfB, prB]),
          el('p', { class: 'mcc-sub', text: '300dpi로 만들어요. 접는 카드는 양면 인쇄 후 가운데를 접어요. 이 기기 안에서만 만들어요.' })])
      ]));
    m.append(card);
    m.addEventListener('click', (e) => { if (e.target === m) close(); });
    m.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
      if (e.key !== 'Tab') return;
      const f = Array.from(card.querySelectorAll('button,input,textarea')).filter((b) => !b.disabled && b.offsetParent !== null);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    });
    document.body.appendChild(m);
    ui = { m, card, cv, pageBox, kindBox, tplBox, fields, sub, pngB, pdfB, prB, last: null };
  }
  function fill() {
    const K = KINDS[S.kind];
    ui.kindBox.replaceChildren(seg(Object.keys(KINDS).map((k) => ({ id: k, name: KINDS[k].name })), S.kind, (k) => {
      if (k === S.kind) return;
      S.kind = k; S.tpl = T[k][0].id; S.page = 0; saveState(); fill(); redraw();
    }, '카드 종류'));
    ui.tplBox.replaceChildren(seg(T[S.kind].map((t) => ({ id: t.id, name: t.name })), S.tpl, (id) => {
      S.tpl = id; saveState(); Array.from(ui.tplBox.querySelectorAll('button')).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === id))); fillFields(); redraw();
    }, '어떤 카드'));
    fillFields();
    ui.pageBox.replaceChildren(seg(K.pages.map((p, i) => ({ id: String(i), name: p.name })), String(S.page), (i) => {
      S.page = +i; Array.from(ui.pageBox.querySelectorAll('button')).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === i))); redraw();
    }, '면 고르기'));
    ui.sub.textContent = K.fold ? `${K.size[0]}×${K.size[1]}인치 접는 카드 · 펼치면 ${K.size[0] * 2}×${K.size[1]}인치` : `${K.size[0]}×${K.size[1]}인치 엽서`;
  }
  function fillFields() {
    const K = KINDS[S.kind], t = tpl();
    S.f[S.kind] = S.f[S.kind] || {};
    ui.fields.replaceChildren(...K.fields.map((k) => {
      const F = FIELD[k], cur = S.f[S.kind][k];
      const inp = F.area ? el('textarea', { maxlength: String(F.max), rows: '3' }) : el('input', { type: 'text', maxlength: String(F.max) });
      inp.placeholder = F.ph || (t[k] != null && t[k] !== '' ? t[k] : '');
      inp.value = cur != null ? cur : '';
      inp.addEventListener('input', () => {
        S.f[S.kind][k] = clean(inp.value, F.max); saveState();
        // jump to the side that shows this field
        const side = { message: 1, to: 1, from: 1, when: 1, where: 1, memo: 1, title: 0, line: 0 }[k];
        if (side != null && side !== S.page) { S.page = side; Array.from(ui.pageBox.querySelectorAll('button')).forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.v === side))); }
        clearTimeout(redrawT); redrawT = setTimeout(redraw, 140);
      });
      return el('label', { class: F.area ? 'wide' : (k === 'title' || k === 'where' || k === 'memo' ? 'wide' : '') }, [F.label + (t[k] != null && !F.ph ? ' (비우면 기본 문구)' : ''), inp]);
    }));
  }
  function redraw() {
    if (!ui || ui.m.hidden) return;
    const [W, H] = pageSize(S.kind), target = 560 * Math.min(2, window.devicePixelRatio || 1);
    const c = render(S.page, { scale: Math.min(1, target / Math.max(W, H)) });
    if (!c) return;
    ui.cv.width = c.width; ui.cv.height = c.height; ui.cv.getContext('2d').drawImage(c, 0, 0); c.width = c.height = 0;
  }
  function open(kind, template) {
    const st = MC.state || {};
    if (!st.selected || st.selected.length !== (typeof MC.photoCount === 'function' ? MC.photoCount() : 4)) { toast('먼저 사진을 ' + (typeof MC.photoCount === 'function' ? MC.photoCount() : 4) + '장 골라 주세요'); return; }
    if (!ui) build();
    photo = null;
    if (kind && KINDS[kind]) { S.kind = kind; S.tpl = template && T[kind].some((t) => t.id === template) ? template : T[kind][0].id; }
    else if (!S.fixed) { const d = EDITION_DEFAULT[st.edition]; if (d) { S.kind = d[0]; S.tpl = d[1]; } }
    if (!T[S.kind].some((t) => t.id === S.tpl)) S.tpl = T[S.kind][0].id;
    S.page = 0;
    ui.last = document.activeElement;
    ui.m.hidden = false;
    fill(); redraw();
    setTimeout(() => { const f = ui.kindBox.querySelector('button[aria-pressed="true"]'); try { f && f.focus(); } catch (e) { /* ignore */ } }, 0);
  }
  function close() {
    if (!ui || ui.m.hidden) return;
    ui.m.hidden = true; photo = null;
    try { ui.last && ui.last.focus && ui.last.focus(); } catch (e) { /* ignore */ }
  }
  const toBlob = (c, type, q) => new Promise((r) => c.toBlob(r, type, q));
  async function onPNG() {
    const K = KINDS[S.kind], files = [];
    ui.pngB.disabled = true;
    try {
      for (let i = 0; i < K.pages.length; i++) {
        const c = render(i); const b = c && await toBlob(c, 'image/png'); if (c) c.width = c.height = 0;
        if (b) files.push({ name: `momentcut-${S.kind}-${K.pages[i].id}-${stamp()}.png`, blob: b });
      }
    } finally { ui.pngB.disabled = false; }
    if (!files.length) { toast('만들지 못했어요. 다시 눌러 주세요'); return; }
    // phones: one share sheet with every side; elsewhere: one download per side
    if (MC.IS_TOUCH && navigator.canShare) {
      try {
        const fs = files.map((f) => new File([f.blob], f.name, { type: 'image/png' }));
        if (navigator.canShare({ files: fs })) { await navigator.share({ files: fs }); return; }
      } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    for (const f of files) { await MC.saveBlob(f.blob, f.name); await sleep(350); }
    toast(`${K.name} ${files.length}장을 저장했어요`);
  }
  async function onPDF() {
    ui.pdfB.disabled = true;
    let b = null;
    try { b = await makePDF(); } catch (e) { console.warn('[cards] pdf', e); } finally { ui.pdfB.disabled = false; }
    if (!b) { toast('PDF를 만들지 못했어요'); return; }
    const ok = await MC.saveBlob(b, `momentcut-${S.kind}-${stamp()}.pdf`);
    if (ok) toast('PDF를 저장했어요');
  }

  MC.hooks.onShow.push((id) => { if (id !== 's-edit') close(); });
  MC.onReady(() => {
    const st = el('style', { id: 'mcc-css' }); st.textContent = CSS; (document.head || document.body).appendChild(st);
    const o = { id: 'cards', icon: '💌', title: '카드 만들기', desc: '엽서 · 초대장 · 감사 카드', order: 15,
      when: () => (MC.state && MC.state.selected && MC.state.selected.length === (typeof MC.photoCount === 'function' ? MC.photoCount() : 4)) ? true : '먼저 사진을 ' + (typeof MC.photoCount === 'function' ? MC.photoCount() : 4) + '장 골라 주세요.', onClick: () => open() };
    if (MC.editorMore) MC.editorMore.add(o);
    else { const slot = $('#slotEdit'); if (slot) slot.appendChild(el('button', { class: 'secondary', type: 'button', text: '💌 카드 만들기', onclick: () => open() })); }
  });

  MC.cards = { open, render, pages, makePDF, print, state: () => JSON.parse(JSON.stringify({ kind: S.kind, tpl: S.tpl, page: S.page })),
    _t: { KINDS, T, FIELD, wrap, buildPDF, sheets, val, set: (k, t) => { S.kind = k; S.tpl = t; }, setField: (k, v) => { S.f[S.kind] = S.f[S.kind] || {}; S.f[S.kind][k] = v; }, resetPhoto: () => { photo = null; } } };
})();

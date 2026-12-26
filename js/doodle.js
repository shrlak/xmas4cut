/* Moment Cut — 손글씨 낙서 (editor tab "낙서").
 *
 * While the 낙서 tab is open, a transparent canvas lies exactly over the editor picture (#out) and takes pen,
 * finger or mouse strokes: 펜 (pressure from an Apple Pencil / stylus), 붓 (width follows speed and pressure),
 * 형광펜 (see-through) and 지우개 (erases only the doodle, never the photo), in colours and sizes, with
 * 되돌리기 / 다시 하기 / 모두 지우기 (also Ctrl/⌘+Z, Ctrl/⌘+Shift+Z, Ctrl+Y while drawing).
 * Strokes are kept as vectors in layout units in MC.state.doodle (this 4-cut only: cleared on a new shoot, never
 * written into frames or localStorage) and drawn by MC.compose's layer stage 'top' (over the stickers), so the
 * saved PNG/JPG, QR transfer, print, gallery copy and 움직이는 네컷 all include them. Changing 세로/가로/사각형
 * keeps the drawing, scaled to fit the new shape.
 * Needs the core patch's 'top' layer stage (/tmp/photofx-patches/index.html.patch); without it the doodle is drawn
 * by a compose hook, under the stickers.
 *
 * Public: MC.doodle = { sig(), has(), strokes(), undo(), redo(), clear(), open(), setTool(id), setColor(hex), setSize(v), _t }
 */
(() => {
  'use strict';
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const HAS_TOP = Array.isArray(MC.hooks.photo) && Array.isArray(MC.hooks.layer);   // same core patch adds the 'top' stage
  const PREF = 'momentcut:doodle:v1';   // tool, colour, size only — never the drawing
  const TOOLS = [
    { id: 'pen', name: '펜', icon: '✏️' }, { id: 'brush', name: '붓', icon: '🖌️' },
    { id: 'hl', name: '형광펜', icon: '🖍️' }, { id: 'eraser', name: '지우개', icon: '🧽' }];
  const COLORS = [
    ['#ffffff', '흰색'], ['#1b1b22', '검정'], ['#e0344a', '빨강'], ['#ff8fb1', '분홍'], ['#ffb347', '주황'],
    ['#f2c14e', '금색'], ['#ffe14d', '노랑'], ['#3fb27f', '초록'], ['#6cc4ff', '하늘'], ['#3d5afe', '파랑'], ['#9b6cff', '보라']];
  const SIZES = [{ id: 's', name: '가늘게', v: 3 }, { id: 'm', name: '보통', v: 6 }, { id: 'l', name: '굵게', v: 11 }];
  const MAX_PTS = 4000, MAX_STROKES = 600;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* ignore */ } };
  const framegen = () => !!(document.body && document.body.classList.contains('mc-framegen'));
  const onEdit = () => { try { return MC.onScreen ? MC.onScreen('s-edit') : true; } catch (e) { return false; } };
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

  const CSS = `
  #s-edit .canvas-box{position:relative}
  .dd-ov{position:absolute;left:0;top:0;z-index:3;touch-action:none;cursor:crosshair;border-radius:4px;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
  .dd-ov[hidden]{display:none}
  body.dd-on #s-edit .canvas-tip{display:none}
  body.mc-framegen #tabs button[data-t="doodle"]{display:none}
  .dd-quick{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:center}
  .dd-quick[hidden]{display:none}
  .dd-quick button{min-width:44px;min-height:44px;border-radius:var(--mc-r-pill,999px);border:1px solid var(--mc-border,rgba(255,255,255,.12));background:var(--mc-surface,rgba(255,255,255,.06));color:var(--mc-text,#fff);font:inherit;font-size:var(--mc-fs-md,15px);cursor:pointer;padding:0 12px}
  .dd-quick button:disabled{opacity:.4;cursor:default}
  .dd-quick .dd-done{border-color:var(--mc-gold,#f2c14e);color:var(--mc-gold-hi,#ffdf8c)}
  .dd-quick .dd-hint{font-size:var(--mc-fs-xs,12px);color:var(--mc-muted,#bbb);margin-right:4px}
  .dd-dot{width:18px;height:18px;border-radius:50%;border:2px solid var(--mc-border-strong,rgba(255,255,255,.3));box-sizing:border-box}
  .dd-colors{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
  .dd-colors button{width:44px;height:44px;border-radius:50%;border:2px solid var(--mc-border-strong,rgba(255,255,255,.24));background:var(--dd-c);cursor:pointer;padding:0;box-shadow:inset 0 0 0 3px rgba(0,0,0,.18)}
  .dd-colors button.on{border-color:var(--mc-gold,#f2c14e);box-shadow:0 0 0 2px var(--mc-gold,#f2c14e),inset 0 0 0 3px rgba(0,0,0,.25)}
  .dd-custom{position:relative;width:44px;height:44px;border-radius:50%;overflow:hidden;border:2px dashed var(--mc-border-strong,rgba(255,255,255,.24));display:inline-flex;cursor:pointer;background:conic-gradient(#f44,#fd4,#4d8,#4cf,#84f,#f4a,#f44)}
  .dd-custom input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;border:0;padding:0}
  .dd-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
  .dd-seg{margin-bottom:8px}
  .dd-range{display:grid;grid-template-columns:3.5em 1fr 2.2em;align-items:center;gap:10px;min-height:44px;font-size:var(--mc-fs-sm,13px)}
  .dd-range input{width:100%;min-height:44px;margin:0}
  .dd-range output{font-variant-numeric:tabular-nums;color:var(--mc-muted,#bbb);text-align:right}
  .dd-tools button:disabled{opacity:.45;cursor:default}
  @media (hover:none){.dd-kbd{display:none}}
  `;

  /* ---------------- data ---------------- */
  const D = { strokes: [], undo: [], redo: [], ver: 0 };
  let tool = 'pen', color = '#e0344a', size = 6;
  try {
    const p = JSON.parse(localStorage.getItem(PREF) || 'null');
    if (p) { if (TOOLS.some((t) => t.id === p.tool)) tool = p.tool; if (/^#[0-9a-f]{6}$/i.test(p.color)) color = p.color; if (Number.isFinite(p.size)) size = clamp(p.size, 1, 30); }
  } catch (e) { /* ignore */ }
  function savePrefs() { try { localStorage.setItem(PREF, JSON.stringify({ tool, color, size })); } catch (e) { /* ignore */ } }
  function changed() { D.ver++; layerCache.clear(); syncButtons(); paintOverlay(true); if (!mode) { try { MC.render(); } catch (e) { /* ignore */ } } }
  function addStroke(s) {
    if (!s || !s.p || !s.p.length) return;
    if (D.strokes.length >= MAX_STROKES) { toast('낙서가 너무 많아요. 몇 개를 지운 뒤 그려 주세요'); return; }
    D.strokes.push(s); D.undo.push({ t: 'add', s }); D.redo = []; changed();
  }
  function undo() {
    const op = D.undo.pop(); if (!op) { toast('되돌릴 낙서가 없어요'); return false; }
    if (op.t === 'add') { const i = D.strokes.lastIndexOf(op.s); if (i >= 0) D.strokes.splice(i, 1); }
    else if (op.t === 'clear') D.strokes = op.list.slice();
    D.redo.push(op); changed(); return true;
  }
  function redo() {
    const op = D.redo.pop(); if (!op) return false;
    if (op.t === 'add') D.strokes.push(op.s); else if (op.t === 'clear') D.strokes = [];
    D.undo.push(op); changed(); return true;
  }
  function clear() {
    if (!D.strokes.length) return false;
    D.undo.push({ t: 'clear', list: D.strokes.slice() }); D.strokes = []; D.redo = []; changed();
    toast('낙서를 모두 지웠어요. 되돌리기로 다시 살릴 수 있어요');
    return true;
  }
  function resetAll() { D.strokes = []; D.undo = []; D.redo = []; live = null; D.ver++; layerCache.clear(); syncButtons(); paintOverlay(true); }

  /* ---------------- drawing ---------------- */
  // stroke: {t, c, s (width, layout units), p: [x, y, w, ...] (layout units of lw×lh, w = width factor), lw, lh}
  function drawStroke(x, st, k, LW, LH) {
    const P = st.p, n = (P.length / 3) | 0; if (!n) return;
    const sc = Math.min(LW / st.lw, LH / st.lh), ox = (LW - st.lw * sc) / 2, oy = (LH - st.lh * sc) / 2;
    x.save();
    x.setTransform(k * sc, 0, 0, k * sc, k * ox, k * oy);
    x.lineCap = 'round'; x.lineJoin = 'round';
    if (st.t === 'eraser') { x.globalCompositeOperation = 'destination-out'; x.strokeStyle = x.fillStyle = '#000'; }
    else { x.strokeStyle = x.fillStyle = st.c; }
    if (st.t === 'hl') x.globalAlpha = 0.4;
    const base = st.s * (st.t === 'hl' ? 2.8 : st.t === 'eraser' ? 2.4 : 1);
    if (n === 1) { x.beginPath(); x.arc(P[0], P[1], Math.max(0.5, base * P[2] / 2), 0, Math.PI * 2); x.fill(); x.restore(); return; }
    let uniform = st.t === 'hl' || st.t === 'eraser';
    if (!uniform) { uniform = true; for (let i = 5; i < P.length; i += 3) if (Math.abs(P[i] - P[2]) > 0.02) { uniform = false; break; } }
    const mx = (i) => (P[i * 3] + P[(i + 1) * 3]) / 2, my = (i) => (P[i * 3 + 1] + P[(i + 1) * 3 + 1]) / 2;
    if (uniform) {
      x.lineWidth = base * P[2];
      x.beginPath(); x.moveTo(P[0], P[1]);
      if (n === 2) x.lineTo(P[3], P[4]);
      else { x.lineTo(mx(0), my(0)); for (let i = 1; i < n - 1; i++) x.quadraticCurveTo(P[i * 3], P[i * 3 + 1], mx(i), my(i)); x.lineTo(P[(n - 1) * 3], P[(n - 1) * 3 + 1]); }
      x.stroke();
    } else {
      for (let i = 0; i < n; i++) {
        x.lineWidth = Math.max(0.4, base * P[i * 3 + 2]);
        x.beginPath();
        if (i === 0) { x.moveTo(P[0], P[1]); x.lineTo(mx(0), my(0)); }
        else if (i === n - 1) { x.moveTo(mx(n - 2), my(n - 2)); x.lineTo(P[i * 3], P[i * 3 + 1]); }
        else { x.moveTo(mx(i - 1), my(i - 1)); x.quadraticCurveTo(P[i * 3], P[i * 3 + 1], mx(i), my(i)); }
        x.stroke();
      }
    }
    x.restore();
  }
  function drawAll(x, strokes, k, LW, LH) { for (const s of strokes) drawStroke(x, s, k, LW, LH); }
  const layerCache = new Map();
  function layer(W, H, L) {
    const key = W + 'x' + H + ':' + L.W + 'x' + L.H + ':' + D.ver;
    let c = layerCache.get(key);
    if (c) return c;
    if (layerCache.size >= 2) { const [k0, c0] = layerCache.entries().next().value; layerCache.delete(k0); c0.width = c0.height = 0; }
    c = document.createElement('canvas'); c.width = Math.max(1, W); c.height = Math.max(1, H);
    drawAll(c.getContext('2d'), D.strokes, W / L.W, L.W, L.H);
    layerCache.set(key, c);
    return c;
  }
  // only the current 4-cut: the editor picture (#out, unless the overlay is showing the doodle) and offscreen
  // copies of it (save, QR, print, gallery, 움직이는 네컷) — never frame tiles, previews or the frame generator
  function eligible(canvas, cfg) {
    if (!D.strokes.length || framegen() || !MC.state || cfg !== MC.state.cfg) return false;
    if (!canvas) return true;
    if (canvas.id === 'out') return !mode;
    return !canvas.isConnected;
  }
  function paintInto(ctx, L, scale) {
    const W = Math.round(L.W * scale), H = Math.round(L.H * scale);
    ctx.drawImage(layer(W, H, L), 0, 0, L.W, L.H);
  }
  if (HAS_TOP) MC.hooks.layer.push((ctx, L, cfg, o) => { if (o && o.stage === 'top' && eligible(ctx.canvas, cfg)) paintInto(ctx, L, (o && o.scale) || 1); });
  else MC.hooks.compose.push((ctx, L, cfg, o) => { if (eligible(ctx.canvas, cfg)) paintInto(ctx, L, (o && o.scale) || 1); });

  /* ---------------- overlay (drawing surface) ---------------- */
  let mode = false, ov = null, ovx = null, ovBase = null, ovBaseKey = '', live = null, penAt = 0, raf = 0, prevTab = 'frame';
  function layoutNow() { try { return MC.getLayout(MC.state.cfg.layout, MC.state.cfg); } catch (e) { return { W: 600, H: 1800, k: 1 }; } }
  function place() {
    const out = $('#out'), box = out && out.parentNode; if (!ov || !out || !box) return false;
    const r = out.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    ov.style.left = (r.left - b.left + box.scrollLeft) + 'px'; ov.style.top = (r.top - b.top + box.scrollTop) + 'px';
    ov.style.width = r.width + 'px'; ov.style.height = r.height + 'px';
    const dpr = clamp(window.devicePixelRatio || 1, 1, 2.5), W = Math.round(r.width * dpr), H = Math.round(r.height * dpr);
    if (ov.width !== W || ov.height !== H) { ov.width = W; ov.height = H; ovBaseKey = ''; }
    return true;
  }
  function paintOverlay(force) {
    if (!ov || !mode) return;
    if (force) ovBaseKey = '';
    const L = layoutNow(), W = ov.width, H = ov.height, k = W / L.W;
    const key = W + 'x' + H + ':' + L.W + 'x' + L.H + ':' + D.ver;
    if (key !== ovBaseKey) {
      if (!ovBase) ovBase = document.createElement('canvas');
      ovBase.width = W; ovBase.height = H;
      drawAll(ovBase.getContext('2d'), D.strokes, k, L.W, L.H);
      ovBaseKey = key;
    }
    ovx.setTransform(1, 0, 0, 1, 0, 0); ovx.clearRect(0, 0, W, H); ovx.drawImage(ovBase, 0, 0);
    if (live && live.st.p.length) drawStroke(ovx, live.st, k, L.W, L.H);
  }
  function schedule() { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; paintOverlay(false); }); }
  function addPoint(ev) {
    const r = ov.getBoundingClientRect(); if (!r.width) return;
    const st = live.st, x = (ev.clientX - r.left) / r.width * st.lw, y = (ev.clientY - r.top) / r.height * st.lh, t = ev.timeStamp || performance.now();
    const pen = ev.pointerType === 'pen', pr = pen && ev.pressure > 0 ? ev.pressure : 0.5;
    const last = live.last;
    if (last) { const dx = x - last.x, dy = y - last.y; if (dx * dx + dy * dy < 0.36) return; }
    let w = 1;
    if (st.t === 'pen') w = pen ? clamp(0.45 + pr * 1.1, 0.35, 1.6) : 1;
    else if (st.t === 'brush') {
      const dt = last ? Math.max(1, t - last.t) : 16, v = last ? Math.hypot(x - last.x, y - last.y) / dt / Math.max(1, st.s / 4) : 0;
      const target = clamp(1.55 - v * 1.4, 0.3, 1.55) * (pen ? clamp(0.35 + pr * 1.3, 0.3, 1.6) : 1);
      w = last ? last.w * 0.55 + target * 0.45 : 0.55;
    }
    if (st.p.length / 3 >= MAX_PTS) return;
    st.p.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(w * 100) / 100);
    live.last = { x, y, t, w };
  }
  function onDown(e) {
    if (!mode || (e.button && e.button > 0)) return;
    if (e.pointerType === 'pen') penAt = Date.now();
    if (e.pointerType === 'touch' && Date.now() - penAt < 1500) return;   // palm while drawing with a pencil
    if (live) { if (live.pid !== e.pointerId) { live = null; paintOverlay(false); } return; }   // second finger: cancel (pinch / scroll)
    e.preventDefault();
    try { ov.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ }
    const L = layoutNow();
    live = { pid: e.pointerId, last: null, st: { t: tool, c: color, s: Math.round(size * (L.k || 1) * 10) / 10, p: [], lw: L.W, lh: L.H } };
    addPoint(e); schedule();
  }
  function onMove(e) {
    if (!live || e.pointerId !== live.pid) return;
    e.preventDefault();
    if (e.pointerType === 'pen') penAt = Date.now();
    const list = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
    (list && list.length ? list : [e]).forEach(addPoint);
    schedule();
  }
  function onUp(e) {
    if (!live || e.pointerId !== live.pid) return;
    const st = live.st; live = null;
    if (e.type === 'pointercancel' && st.p.length < 9) { paintOverlay(false); return; }
    addStroke(st);
  }
  function setMode(v) {
    v = !!v && onEdit() && !framegen();
    if (v === mode) { if (v) { place(); paintOverlay(true); } return; }
    mode = v; live = null;
    document.body.classList.toggle('dd-on', mode);
    if (ov) ov.hidden = !mode;
    if (quick) quick.hidden = !mode;
    if (mode) { try { MC.state.active = -1; } catch (e) { /* ignore */ } }
    try { MC.render(); } catch (e) { /* ignore */ }   // #out drops the doodle while the overlay shows it, and gets it back after
    if (mode) { place(); paintOverlay(true); }
  }
  function leave() { const b = $(`#tabs button[data-t="${prevTab}"]`) || $('#tabs button[data-t="frame"]'); if (b) b.click(); }

  /* ---------------- UI ---------------- */
  let pane = null, tabBtn = null, quick = null;
  function seg(id, label, items, cur, onPick) {
    const box = h('div', { class: 'seg dd-seg', id, role: 'group', 'aria-label': label });
    items.forEach((it) => box.appendChild(h('button', { type: 'button', 'data-v': it.id, 'aria-pressed': String(it.id === cur), class: it.id === cur ? 'on' : null,
      onclick: () => onPick(it.id) }, it.icon ? h('span', { 'aria-hidden': 'true', text: it.icon + ' ' }) : null, it.name)));
    return box;
  }
  function syncButtons() {
    if (!pane) return;
    $$('#ddTools button').forEach((b) => { const on = b.dataset.v === tool; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    $$('#ddColors button').forEach((b) => { const on = b.dataset.c.toLowerCase() === color.toLowerCase(); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    const cp = $('#ddColor'); if (cp && cp.value.toLowerCase() !== color.toLowerCase()) cp.value = color;
    const sz = SIZES.find((s) => s.v === size);
    $$('#ddSizes button').forEach((b) => { const on = !!sz && b.dataset.v === sz.id; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    const r = $('#ddSize'); if (r) { r.value = String(size); const o = $('#ddSizeV'); if (o) o.textContent = String(size); }
    const canU = D.undo.length > 0, canR = D.redo.length > 0, has = D.strokes.length > 0;
    $$('.dd-undo').forEach((b) => { b.disabled = !canU; }); $$('.dd-redo').forEach((b) => { b.disabled = !canR; }); $$('.dd-clear').forEach((b) => { b.disabled = !has; });
    const dotEl = $('#ddQuickDot'); if (dotEl) { dotEl.style.background = tool === 'eraser' ? 'transparent' : color; dotEl.title = (TOOLS.find((t) => t.id === tool) || TOOLS[0]).name; }
    if (tabBtn) tabBtn.textContent = has ? '낙서 ●' : '낙서';
    if (tabBtn) tabBtn.setAttribute('aria-label', has ? '낙서 (그린 것 있음)' : '낙서');
  }
  function setTool(id) { if (!TOOLS.some((t) => t.id === id)) return; tool = id; savePrefs(); syncButtons(); }
  function setColor(c) { if (!/^#[0-9a-f]{6}$/i.test(c)) return; color = c; if (tool === 'eraser') tool = 'pen'; savePrefs(); syncButtons(); }
  function setSize(v) { v = clamp(Math.round(+v), 1, 30); if (!Number.isFinite(v)) return; size = v; savePrefs(); syncButtons(); }
  function buildPane() {
    const colors = h('div', { class: 'dd-colors', id: 'ddColors', role: 'group', 'aria-label': '색' },
      COLORS.map(([c, n]) => h('button', { type: 'button', 'data-c': c, 'aria-label': n, title: n, style: `--dd-c:${c}`, onclick: () => setColor(c) })),
      h('label', { class: 'dd-custom', title: '다른 색' }, h('span', { class: 'dd-sr', text: '다른 색 고르기' }),
        h('input', { type: 'color', id: 'ddColor', value: color, oninput: (e) => setColor(e.target.value) })));
    const range = h('label', { class: 'dd-range' }, h('span', { text: '굵기' }),
      h('input', { type: 'range', id: 'ddSize', min: '1', max: '30', step: '1', value: String(size), 'aria-label': '굵기', oninput: (e) => setSize(e.target.value) }),
      h('output', { id: 'ddSizeV', for: 'ddSize', text: String(size) }));
    pane.append(
      h('section', null, h('h3', { text: '도구' }), seg('ddTools', '낙서 도구', TOOLS, tool, setTool)),
      h('section', null, h('h3', { text: '색' }), colors),
      h('section', null, h('h3', { text: '굵기' }), seg('ddSizes', '굵기', SIZES, (SIZES.find((s) => s.v === size) || {}).id, (id) => setSize(SIZES.find((s) => s.id === id).v)), range),
      h('section', null, h('div', { class: 'tools dd-tools' },
        h('button', { type: 'button', class: 'dd-undo', onclick: undo, text: '↶ 되돌리기' }),
        h('button', { type: 'button', class: 'dd-redo', onclick: redo, text: '↷ 다시 하기' }),
        h('button', { type: 'button', class: 'dd-clear', onclick: clear, text: '모두 지우기' })),
        h('p', { class: 'small', text: '이 탭이 열려 있는 동안 사진 위에 손가락, 펜, 마우스로 그려요. 낙서는 이번 네컷에만 들어가고, 저장·QR·인쇄·움직이는 네컷에 같이 담겨요.' }),
        h('p', { class: 'small dd-kbd' }, h('kbd', { text: 'Ctrl' }), '+', h('kbd', { text: 'Z' }), ' 되돌리기 · ', h('kbd', { text: 'Ctrl' }), '+', h('kbd', { text: 'Shift' }), '+', h('kbd', { text: 'Z' }), ' 다시 하기')));
  }
  function buildTab() {
    const tabs = $('#tabs'), body = $('#s-edit .tabbody');
    if (!tabs || !body || $('#tabs button[data-t="doodle"]')) return;
    tabBtn = h('button', { 'data-t': 'doodle', type: 'button', text: '낙서' });
    const st = $('#tabs button[data-t="sticker"]');
    if (st && st.nextSibling) tabs.insertBefore(tabBtn, st.nextSibling); else tabs.appendChild(tabBtn);
    pane = h('div', { class: 'tab', 'data-t': 'doodle', id: 'ddPane' });
    body.appendChild(pane);
    buildPane();
    if (MC._ready) tabBtn.addEventListener('click', () => {   // the core binds #tabs at init; bind ourselves when loaded later
      $$('#tabs button').forEach((x) => x.classList.toggle('on', x === tabBtn));
      $$('#s-edit .tab').forEach((x) => x.classList.toggle('on', x.dataset.t === 'doodle'));
    });
    tabs.addEventListener('click', (e) => { const on = $('#tabs button.on'); if (on && on.dataset.t !== 'doodle' && e.target !== on) prevTab = on.dataset.t; }, true);
    new MutationObserver(() => setMode(pane.classList.contains('on'))).observe(pane, { attributes: true, attributeFilter: ['class'] });
    // overlay + quick bar under the picture
    const out = $('#out'), box = out && out.parentNode;
    if (box) {
      ov = h('canvas', { class: 'dd-ov', hidden: true, 'aria-label': '낙서 그리는 곳', role: 'img' });
      ovx = ov.getContext('2d');
      ov.addEventListener('pointerdown', onDown); ov.addEventListener('pointermove', onMove);
      ov.addEventListener('pointerup', onUp); ov.addEventListener('pointercancel', onUp);
      ov.addEventListener('contextmenu', (e) => { if (mode) e.preventDefault(); });
      box.appendChild(ov);
      quick = h('div', { class: 'dd-quick', hidden: true, role: 'toolbar', 'aria-label': '낙서' },
        h('span', { class: 'dd-dot', id: 'ddQuickDot', 'aria-hidden': 'true' }),
        h('span', { class: 'dd-hint', text: '사진 위에 그려요' }),
        h('button', { type: 'button', class: 'dd-undo', 'aria-label': '되돌리기', onclick: undo, text: '↶' }),
        h('button', { type: 'button', class: 'dd-redo', 'aria-label': '다시 하기', onclick: redo, text: '↷' }),
        h('button', { type: 'button', class: 'dd-done', onclick: leave, text: '그리기 끝' }));
      if (out.nextSibling) box.insertBefore(quick, out.nextSibling); else box.appendChild(quick);
      if (typeof ResizeObserver === 'function') new ResizeObserver(() => { if (mode && place()) paintOverlay(false); }).observe(out);
      addEventListener('resize', () => { if (mode && place()) paintOverlay(false); });
    }
    const css = h('style', { id: 'ddCss' }); css.textContent = CSS; document.head.appendChild(css);
    syncButtons();
  }
  document.addEventListener('keydown', (e) => {
    if (!mode || !onEdit()) return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const k = String(e.key).toLowerCase(), mod = e.ctrlKey || e.metaKey;
    if (mod && (k === 'z' || k === 'y')) { e.preventDefault(); e.stopPropagation(); if (k === 'y' || e.shiftKey) redo(); else undo(); return; }
    if (k === 'escape') { e.stopPropagation(); leave(); }
  }, true);

  /* ---------------- hooks ---------------- */
  MC.hooks.onReset.push(resetAll);
  MC.hooks.onShow.push((id) => { if (id !== 's-edit') setMode(false); });
  MC.hooks.onEditor.push(() => { setMode(!!pane && pane.classList.contains('on')); });
  buildTab();
  MC.onReady(() => {
    if (!pane) buildTab();
    try { MC.state.doodle = D; } catch (e) { /* ignore */ }
    new MutationObserver(() => { if (framegen() && pane && pane.classList.contains('on')) leave(); else if (framegen()) setMode(false); })
      .observe(document.body, { attributes: true, attributeFilter: ['class'] });
    const ls = $('#layoutSeg'); if (ls) ls.addEventListener('click', () => setTimeout(() => { layerCache.clear(); if (mode && place()) paintOverlay(true); }, 0));
  });


  MC.doodle = {
    sig: () => 'dd' + D.ver, has: () => D.strokes.length > 0, strokes: () => D.strokes.slice(),
    undo, redo, clear, setTool, setColor, setSize,
    open() { const b = $('#tabs button[data-t="doodle"]'); if (b) b.click(); },
    _t: { D, drawStroke, layer, eligible, addStroke, resetAll, setMode, mode: () => mode, HAS_TOP, onDown, onMove, onUp, prefs: () => ({ tool, color, size }) }
  };
})();

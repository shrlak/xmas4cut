/* Moment Cut · 프레임 만들기 (frame studio)
 * Editor tabs:
 *   "만들기"  : 프레임 그림(overlay PNG + 템플릿), 배경 색(단색/그라데이션/무늬), 사진 칸 다듬기,
 *               글자 더 넣기(최대 5개, 미리보기에서 끌어서 옮기기), 프레임 스티커(고정), 로고
 *   "내 프레임": save/apply/rename/delete my frames, file export/import, 공유 코드
 * "내 프레임" tiles on the frame-pick screen (s-frame).
 *
 * cfg fields owned by this module (all optional; unset = the built-in look):
 *   logo          {src: dataURL, pos: 'bc'|'bl'|'br'|'tc', size: 0.3..1, opacity: 0.2..1}
 *   overlay       {pos: 'over'|'under', strip?: id, wide?: id, square?: id}   image data lives in IndexedDB ('momentcut-studio'/'img')
 *   bgFx          {mode: 'solid'|'grad'|'dots'|'stripes'|'check', c1, c2: '#rrggbb', angle: 0..360, size: 8..80, on: bool}  used when cfg.bg === 'studio'
 *   slotRadius    0..60   (layout units × L.k)    \
 *   slotGap       0..60                            | drawn by the core (getLayout/drawPhoto),
 *   slotMargin    -50..60                          | only when the core supports it (studio2-core.patch)
 *   slotBorder    {w: 0..12, c: '#rrggbb'}         |
 *   slotShadow    0..1                            /
 *   texts         [{id, t, font, size 6..160, c, o, ow 0..12, x 0..1, y 0..1, r -180..180 (deg)}]  max 5
 *   frameStickers [{x, y, s, r, k, e | a | t:'text'+e+c}]  max 30, drawn on every photo of the frame
 * Storage: localStorage 'momentcut:myframes' (array, newest first, max 20); overlay images in IndexedDB.
 * Applying a saved frame keeps the current layout (세로/가로/사각형), like the built-in presets do.
 *
 * Edit targets: every edit op takes an optional target T = {cfg, render(), soon(), mark(), sync(part), lists(), sel}
 * (default LIVE = MC.state.cfg + the editor UI). js/frametab.js passes its own draft target, so editing a frame
 * there never touches the cfg used for the next shoot until the user saves/applies.
 */
(() => {
'use strict';
  const tt = (s) => (window.MC && typeof window.MC.t === 'function' ? window.MC.t(s) : s);   // English UI (js/i18n.js)
const MC = window.MC;
if (!MC) return;

const KEY = 'momentcut:myframes', MAX = 20, LOGO_MAX = 512;
const MAX_FILE = 24 * 1024 * 1024, MAX_PLAIN = 2 * 1024 * 1024;  // frame file with / without frame pictures
const EXPORT_SCALE = 2;                       // MC.exportCanvas() composes at scale 2
const POS = [{id:'bc',name:'아래 가운데'},{id:'bl',name:'아래 왼쪽'},{id:'br',name:'아래 오른쪽'},{id:'tc',name:'위 가운데'}];
const POS_IDS = POS.map(p => p.id);
const LOGO_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const OV_RE = /^ov_[a-z0-9]{6,40}$/;
const HEX = /^#[0-9a-f]{6}$/i;
// Layouts from the core (단체 모드 adds 6컷 세로 · 6컷 가로 · 9컷 사각형); the core exports them before modules load.
const LAYOUTS = (window.MC && Array.isArray(window.MC.LAYOUTS)) ? window.MC.LAYOUTS.map(l => l.id) : ['strip', 'wide', 'square'];
const LAY_NAME = (window.MC && typeof window.MC.layoutName === 'function') ? Object.fromEntries(LAYOUTS.map(l => [l, window.MC.layoutName(l)])) : {strip:'세로', wide:'가로', square:'사각형'};
// layouts with the same photo count as `lay` (the overlay note lists only those)
const sameCount = lay => { const P = window.MC && window.MC.photoCount; return typeof P === 'function' ? LAYOUTS.filter(l => P(l) === P(lay)) : LAYOUTS; };
const TXT_LIM = {titleText:22, message:28, brandText:30};
const FX_MODES = [{id:'solid',name:'단색'},{id:'grad',name:'그라데이션'},{id:'dots',name:'물방울'},{id:'stripes',name:'줄무늬'},{id:'check',name:'체크'}];
const FX_IDS = FX_MODES.map(m => m.id);
const DEF_FX = {mode:'grad', c1:'#ffd6e0', c2:'#a9c8ff', angle:180, size:28};
const MAX_TEXTS = 5, MAX_PINS = 30;
const SLOT_KEYS = ['slotRadius', 'slotGap', 'slotMargin', 'slotBorder', 'slotShadow'];
const STUDIO_KEYS = ['logo', 'overlay', 'bgFx', 'texts', 'frameStickers', ...SLOT_KEYS];
const EMOJI_FONT = "'Apple Color Emoji','Segoe UI Emoji','Noto Color Emoji',sans-serif";
const HAS_LAYER = !!(MC.hooks && Array.isArray(MC.hooks.layer));   // core patch: overlay can go under the photos
let HAS_SLOTS = false;                                             // core patch: slot gap/margin/radius/border/shadow (checked on ready)

let pro = null;            // null = unknown, then the result of MC.entitled('studio')
let built = false, ready = false;
let selTxt = '';           // id of the extra text being edited
const redrawFns = new Set(), changeFns = new Set();   // js/frametab.js: async image loads / saved-frame list changes
function notify(set) { for (const f of set) { try { f(); } catch (e) { console.warn(e); } } }

/* ---------------- image cache (decoded logos) ---------------- */
const imgCache = new Map();  // src -> {img, ok, bad}
function getImg(src) {
  let e = imgCache.get(src);
  if (e) return e.ok ? e.img : null;
  if (imgCache.size >= 24) imgCache.delete(imgCache.keys().next().value);
  const img = new Image();
  e = {img, ok:false, bad:false};
  imgCache.set(src, e);
  img.onload = () => { e.ok = true; scheduleRedraw(); };
  img.onerror = () => { e.bad = true; };
  img.src = src;
  return null;
}
let redrawT = null;
function scheduleRedraw() {
  clearTimeout(redrawT);
  redrawT = setTimeout(() => {
    if (!MC._ready) return;
    try { if (MC.onScreen('s-edit')) MC.render(); else MC.refreshPreviews(); } catch (e) { console.warn(e); }
    refreshLists();
    notify(redrawFns);
  }, 40);
}

/* ---------------- overlay images: IndexedDB (memory fallback) ---------------- */
const mem = new Map();       // id -> dataURL (fallback when IndexedDB is unavailable, and for fresh uploads)
let dbP = null, idbOk = true;
function db() {
  if (dbP) return dbP;
  dbP = new Promise((res, rej) => {
    let r;
    try { if (typeof indexedDB === 'undefined' || !indexedDB) throw new Error('noidb'); r = indexedDB.open('momentcut-studio', 1); }
    catch (e) { rej(e); return; }
    r.onupgradeneeded = () => { try { r.result.createObjectStore('img', {keyPath:'id'}); } catch (e) {} };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error || new Error('idb'));
    r.onblocked = () => rej(new Error('blocked'));
  });
  dbP.catch(() => { idbOk = false; });
  return dbP;
}
function idbReq(mode, fn) {
  return db().then(d => new Promise((res, rej) => {
    const tx = d.transaction('img', mode), st = tx.objectStore('img'), q = fn(st);
    tx.oncomplete = () => res(q && q.result);
    tx.onerror = () => rej(tx.error || new Error('tx'));
    tx.onabort = () => rej(tx.error || new Error('abort'));
  }));
}
async function putImage(id, data) {
  mem.set(id, data);
  try { await idbReq('readwrite', st => st.put({id, data, at:Date.now()})); return true; }
  catch (e) {
    idbOk = false;
    MC.toast(isQuota(e) ? '저장 공간이 부족해서 그림은 새로고침하면 사라져요.' : '이 브라우저에서는 그림이 기기에 저장되지 않아서 새로고침하면 사라져요.');
    return false;
  }
}
async function readImageData(id) {
  if (mem.has(id)) return mem.get(id);
  try { const r = await idbReq('readonly', st => st.get(id)); return r && typeof r.data === 'string' ? r.data : null; }
  catch (e) { return null; }
}
async function delImage(id) {
  mem.delete(id); ovCache.delete(id);
  try { await idbReq('readwrite', st => st.delete(id)); } catch (e) {}
}
const ovCache = new Map();   // id -> {img, ok, state:'loading'|'ok'|'missing'}
function getOverlay(id) {
  let e = ovCache.get(id);
  if (e) return e.state === 'ok' ? e.img : null;
  e = {img:null, state:'loading'};
  ovCache.set(id, e);
  readImageData(id).then(data => {
    if (!data || !LOGO_RE.test(data)) { e.state = 'missing'; return; }
    const img = new Image();
    img.onload = () => { e.img = img; e.state = 'ok'; scheduleRedraw(); };
    img.onerror = () => { e.state = 'missing'; };
    img.src = data;
  });
  return null;
}
// An image is still in use if any stored value (my frames, both editions' cfg, events…) or the live cfg names it.
function inUse(id) {
  if (JSON.stringify(MC.state.cfg.overlay || {}).includes(id)) return true;
  try {
    for (let i = 0; i < localStorage.length; i++) { const v = localStorage.getItem(localStorage.key(i)); if (v && v.includes(id)) return true; }
  } catch (e) { return true; }
  return false;
}
// Only ids the user detached (replaced, removed, deleted frame) are candidates, so nothing another module keeps is touched.
function dropImages(ids) {
  setTimeout(() => { for (const id of ids) if (id && OV_RE.test(id) && !inUse(id)) delImage(id); }, 300);   // after render() has saved the cfg
}
function overlayIds(cfg) {
  const o = cfg && cfg.overlay, out = [];
  if (o && typeof o === 'object') for (const L of LAYOUTS) if (typeof o[L] === 'string' && OV_RE.test(o[L])) out.push(o[L]);
  return out;
}

/* ---------------- small helpers ---------------- */
function clamp(v, a, b, d) { return Number.isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
function clone(o) { return JSON.parse(JSON.stringify(o)); }
function lum(hex) { const n = parseInt(String(hex).slice(1), 16) || 0; return (0.299 * (n >> 16 & 255) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) / 255; }
function hexOr(v, d) { return typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : d; }
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const k in attrs || {}) {
    const v = attrs[k];
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e[k] = v;
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const c of kids) if (c != null) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  return e;
}
function curScreen() { return ['s-edit', 's-frame', 's-intro', 's-cam', 's-select'].find(id => { try { return MC.onScreen(id); } catch (e) { return false; } }) || ''; }
function isQuota(e) { return e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014); }
async function checkPro() { try { pro = !!(await MC.entitled('studio')); } catch (e) { pro = null; } }
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function sid() { return Math.random().toString(36).slice(2, 10) || 'x1'; }
function fonts() { return MC.TITLE_FONTS || []; }
function fontOf(id) { const F = fonts(); return F.find(t => t.id === id) || F.find(t => t.id === 'jua') || F[0] || {id:'jua', f:"{s}px 'Jua', sans-serif", m:1}; }
function layoutOf(cfg) { try { return MC.getLayout(cfg.layout, cfg); } catch (e) { return MC.getLayout(cfg.layout); } }
function isOut(ctx) { const o = MC.$ && MC.$('#out'); return !!(o && ctx && ctx.canvas === o); }
function makeOpen() { const t = MC.$ && MC.$('#s-edit .tab[data-t="make"]'); return !!(t && t.classList && t.classList.contains('on')); }

/* ---------------- edit targets ---------------- */
const LIVE = {
  live:true,
  get cfg() { return MC.state.cfg; },
  get sel() { return selTxt; }, set sel(v) { selTxt = v || ''; },
  render() { MC.render(); }, soon() { renderSoon(); }, mark() { MC.markAll(); },
  sync(part) { const f = {logo:syncLogoUI, overlay:syncOverlayUI, fx:syncFxUI, slot:syncSlotUI, text:syncTextUI, pin:syncPinUI}[part]; if (f) { if (built) f(); } else syncAll(); },
  lists() { refreshLists(); }
};
const nop = () => {};
// Any object with a cfg works as a target; missing callbacks do nothing.
function tgt(T) {
  if (!T || T === LIVE || !T.cfg || typeof T.cfg !== 'object') return LIVE;
  if (!T._ok) for (const k of ['render', 'soon', 'mark', 'sync', 'lists']) if (typeof T[k] !== 'function') T[k] = k === 'soon' ? (T.render || nop) : nop;
  T._ok = true;
  return T;
}

/* ---------------- logo drawing ---------------- */
function spaced(t) { return /^[\x20-\x7e]+$/.test(t) && !/[a-z]/.test(t) && !t.includes('  ') ? t.split(' ').map(w => w.split('').join(' ')).join('   ') : t; }
function fitW(ctx, tpl, size, text, maxW) {
  let s = size; ctx.font = tpl.replace('{s}', s);
  let w = ctx.measureText(text).width;
  while (s > 8 && w > maxW) { s *= 0.92; ctx.font = tpl.replace('{s}', s); w = ctx.measureText(text).width; }
  return Math.min(w, maxW);
}
function dateText(cfg) {
  const X = window.__merrycut;
  try { if (X && X.dateStr) return X.dateStr(cfg.dateFmt); } catch (e) {}
  return 'Dec 25, 2026';
}
// Width the centred footer text really uses (same fonts as the core), so side logos never cover it.
function usedTextW(ctx, L, cfg) {
  const k = L.k, maxW = L.W * 0.62;
  const TFS = fonts();
  const TF = TFS.find(t => t.id === cfg.titleFont) || TFS[0];
  let used = 0;
  try {
    const title = String(cfg.titleText || '').trim();
    if (title && TF) used = Math.max(used, fitW(ctx, TF.f, 44 * k * TF.m, title, maxW));
    const line = [String(cfg.message || '').trim(), cfg.dateOn ? dateText(cfg) : ''].filter(Boolean).join('  ·  ');
    if (line) used = Math.max(used, fitW(ctx, "{s}px 'Jua', 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif", 18 * k, line, maxW));
    if (cfg.brandOn) {
      const ED = MC.ED || {};
      const b = String(cfg.brandText ?? '').trim() || (ED[cfg.edition] || ED.xmas || {}).brand || '';
      ctx.font = `${10 * k}px 'Jua', sans-serif`;
      used = Math.max(used, Math.min(maxW, ctx.measureText(spaced(b)).width));
    }
  } catch (e) { used = maxW; }
  if (!isFinite(used) || used < 0) used = maxW;
  return Math.min(used, maxW);
}
// Box (layout coords) the logo may use, so the footer text stays readable:
//  bl/br: beside the centred title/message, never under it (at least the 19% side margins).
//  bc: under the title/message line, where the small brand text sits (brand gets turned off).
//  tc: the top margin; at large sizes it may overlap the top of the first photo a little.
function logoBox(ctx, L, cfg, pos) {
  const f = L.footer, k = L.k, W = L.W, m = Math.max(0, L.slots[0].x), pad = 8 * k;
  if (pos === 'tc') {
    const top = Math.max(L.slots[0].y, 12 * k);
    return {x:W * 0.25, y:6 * k, w:W * 0.5, h:Math.max(24 * k, top + L.slots[0].h * 0.08 - 6 * k), ax:'c', ay:'top', top};
  }
  if (pos === 'bc') {
    const title = String(cfg.titleText || '').trim();
    const line = String(cfg.message || '').trim() || cfg.dateOn;
    const ty = L.ty || [0.42, 0.68, 0.88];
    let y0 = f.y + (line ? f.h * (title ? ty[1] : ty[0]) + 7 * k : title ? f.h * ty[0] + 14 * k : pad);
    const y1 = f.y + f.h - 5 * k;
    if (y1 - y0 < 22 * k) y0 = y1 - 22 * k;
    return {x:W * 0.25, y:y0, w:W * 0.5, h:y1 - y0, ax:'c', ay:'c'};
  }
  const used = usedTextW(ctx, L, cfg);
  const bw = Math.max(20 * k, Math.min(W * 0.3, (W - used) / 2 - m - pad));
  return {x:pos === 'bl' ? m : W - m - bw, y:f.y + pad, w:bw, h:f.h - 2 * pad, ax:pos === 'bl' ? 'l' : 'r', ay:'c'};
}
function drawLogo(ctx, L, cfg) {
  const lg = cfg && cfg.logo;
  if (!lg || typeof lg.src !== 'string' || pro === false) return;
  const img = getImg(lg.src);
  if (!img || !img.width || !img.height) return;
  const pos = POS_IDS.includes(lg.pos) ? lg.pos : 'br';
  const size = clamp(+lg.size, 0.3, 1, 0.7), op = clamp(+lg.opacity, 0.2, 1, 1);
  const B = logoBox(ctx, L, cfg, pos);
  const s = Math.min(B.w / img.width, B.h / img.height) * size;
  const dw = img.width * s, dh = img.height * s;
  const x = B.ax === 'l' ? B.x : B.ax === 'r' ? B.x + B.w - dw : B.x + (B.w - dw) / 2;
  const y = B.ay === 'top' ? Math.max(B.y, (B.top - dh) / 2) : B.y + (B.h - dh) / 2;
  ctx.globalAlpha = op;
  ctx.drawImage(img, x, y, dw, dh);
  ctx.globalAlpha = 1;
}

/* ---------------- custom background (an extra entry in MC.BGS, id 'studio') ---------------- */
function fxOf(cfg) {
  const f = cfg && cfg.bgFx && typeof cfg.bgFx === 'object' ? cfg.bgFx : {};
  return {mode:FX_IDS.includes(f.mode) ? f.mode : DEF_FX.mode, c1:hexOr(f.c1, DEF_FX.c1), c2:hexOr(f.c2, DEF_FX.c2),
    angle:clamp(+f.angle, 0, 360, DEF_FX.angle), size:clamp(+f.size, 8, 80, DEF_FX.size)};
}
function fxLum(fx) { return fx.mode === 'solid' ? lum(fx.c1) : fx.mode === 'grad' ? (lum(fx.c1) + lum(fx.c2)) / 2 : lum(fx.c1) * 0.65 + lum(fx.c2) * 0.35; }
function drawFx(ctx, L, fx) {
  const W = L.W, H = L.H, k = L.k || 1;
  ctx.fillStyle = fx.c1; ctx.fillRect(0, 0, W, H);
  if (fx.mode === 'solid') return;
  const a = fx.angle * Math.PI / 180;
  if (fx.mode === 'grad') {     // CSS convention: 0° = to top, 90° = to right, 180° = to bottom
    const dx = Math.sin(a), dy = -Math.cos(a), r = Math.abs(W / 2 * dx) + Math.abs(H / 2 * dy);
    const g = ctx.createLinearGradient(W / 2 - dx * r, H / 2 - dy * r, W / 2 + dx * r, H / 2 + dy * r);
    g.addColorStop(0, fx.c1); g.addColorStop(1, fx.c2);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    return;
  }
  let sp = fx.size * k;
  while ((W / sp) * (H / sp) > 9000) sp *= 1.25;     // keep big frames fast
  ctx.fillStyle = fx.c2;
  if (fx.mode === 'dots') {
    const r = sp * 0.2;
    for (let y = sp / 2, row = 0; y < H + sp; y += sp * 0.87, row++)
      for (let x = row % 2 ? sp : sp / 2; x < W + sp; x += sp) { ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill(); }
  } else if (fx.mode === 'stripes') {
    const D = Math.hypot(W, H) / 2 + sp;
    ctx.save(); ctx.translate(W / 2, H / 2); ctx.rotate(a);
    for (let x = -D; x < D; x += sp) ctx.fillRect(x, -D, sp / 2, 2 * D);
    ctx.restore();
  } else if (fx.mode === 'check') {
    ctx.globalAlpha = 0.42;
    for (let x = 0; x < W; x += sp) ctx.fillRect(x, 0, sp / 2, H);
    for (let y = 0; y < H; y += sp) ctx.fillRect(0, y, W, sp / 2);
    ctx.globalAlpha = 1;
  }
}
// The core's isLight() reads MC.LIGHT_BGS; keep 'studio' in it exactly when the colours drawn are light.
function syncLight(fx) {
  const arr = MC.LIGHT_BGS;
  if (!Array.isArray(arr)) return;
  const i = arr.indexOf('studio'), light = fxLum(fx) > 0.6;
  if (light && i < 0) arr.push('studio'); else if (!light && i >= 0) arr.splice(i, 1);
}
const STUDIO_BG = {id:'studio', name:'직접 만든 배경', title:null, text:null,
  light:cfg => fxLum(fxOf(cfg)) > 0.6,
  draw(ctx, L, R, cfg) { const fx = fxOf(cfg); drawFx(ctx, L, fx); syncLight(fx); }};
function installBg() {
  const B = MC.BGS;
  if (Array.isArray(B) && !B.some(b => b.id === 'studio')) {
    const i = B.findIndex(b => b.id === 'custom');
    B.splice(i >= 0 ? i : B.length, 0, STUDIO_BG);   // before 단색, after the themed backgrounds
  }
}
function autoTextColors(c, force) {
  const fx = fxOf(c), dark = fxLum(fx) < 0.55;
  if (!force && c._stDark === dark) return;
  c.titleColor = dark ? '#ffffff' : '#b3263a'; c.textColor = dark ? '#e8eefc' : '#3b4a66';
  c._stDark = dark;
}

/* ---------------- overlay, extra texts, pinned stickers (drawing) ---------------- */
function drawOverlay(ctx, L, cfg) {
  if (pro === false) return;
  const ov = cfg.overlay;
  if (!ov || typeof ov !== 'object') return;
  const id = ov[L.type || cfg.layout];
  if (typeof id !== 'string' || !OV_RE.test(id)) return;
  const img = getOverlay(id);
  if (img && img.width) ctx.drawImage(img, 0, 0, L.W, L.H);
}
const mctx = (() => { try { return document.createElement('canvas').getContext('2d'); } catch (e) { return null; } })();
function textMetrics(t, L, ctx) {
  const F = fontOf(t.font), px = clamp(+t.size, 6, 160, 24) * L.k * (F.m || 1);
  const c = ctx || mctx, font = F.f.replace('{s}', px);
  let w = px * String(t.t).length * 0.6;
  if (c) { c.font = font; w = c.measureText(String(t.t)).width; }
  return {font, px, w};
}
function drawTexts(ctx, L, cfg) {
  const arr = cfg.texts;
  if (!Array.isArray(arr)) return;
  const sel = isOut(ctx) && makeOpen() ? selTxt : '';
  for (const t of arr) {
    if (!t || typeof t.t !== 'string' || !t.t.trim()) continue;
    const m = textMetrics(t, L, ctx);
    ctx.save();
    ctx.translate(clamp(+t.x, 0, 1, 0.5) * L.W, clamp(+t.y, 0, 1, 0.5) * L.H);
    ctx.rotate(clamp(+t.r, -180, 180, 0) * Math.PI / 180);
    ctx.font = m.font; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const ow = clamp(+t.ow, 0, 12, 0);
    if (ow > 0) { ctx.lineJoin = 'round'; ctx.lineWidth = ow * L.k * 2; ctx.strokeStyle = hexOr(t.o, '#000000'); ctx.strokeText(t.t, 0, 0); }
    ctx.fillStyle = hexOr(t.c, '#ffffff'); ctx.fillText(t.t, 0, 0);
    if (sel && t.id === sel) {
      ctx.setLineDash([6 * L.k, 4 * L.k]); ctx.lineWidth = 2 * L.k; ctx.strokeStyle = '#f2c14e';
      ctx.strokeRect(-m.w / 2 - 6 * L.k, -m.px * 0.62, m.w + 12 * L.k, m.px * 1.24);
    }
    ctx.restore();
  }
}
function drawPins(ctx, L, cfg) {
  const arr = cfg.frameStickers;
  if (!Array.isArray(arr)) return;
  for (const st of arr) {
    if (!st) continue;
    const s = clamp(+st.s, 8, 400, 70) * L.k / clamp(+st.k, 0.5, 3, 1);
    ctx.save();
    ctx.translate(clamp(+st.x, 0, 1, 0.5) * L.W, clamp(+st.y, 0, 1, 0.5) * L.H);
    ctx.rotate(clamp(+st.r, -20, 20, 0));
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (st.t === 'text') {
      const c = hexOr(st.c, '#ffffff');
      ctx.font = `${s}px 'Jua', 'Apple SD Gothic Neo', sans-serif`; ctx.lineWidth = s * 0.14; ctx.lineJoin = 'round';
      ctx.strokeStyle = lum(c) > 0.55 ? 'rgba(0,0,0,.45)' : 'rgba(255,255,255,.9)';
      ctx.strokeText(st.e, 0, 0); ctx.fillStyle = c; ctx.fillText(st.e, 0, 0);
    } else if (st.a) { const A = MC.ART; if (A && typeof A[st.a] === 'function') A[st.a](ctx, s); }
    else if (typeof st.e === 'string') { ctx.font = `${s}px ${EMOJI_FONT}`; ctx.fillText(st.e, 0, 0); }
    ctx.restore();
  }
}
// Order inside one compose hook: (overlay if the core has no layer hook) → logo → extra texts → pinned stickers.
MC.hooks.compose.push((ctx, L, cfg) => {
  if (ready && cfg === MC.state.cfg && cfg.bgFx && typeof cfg.bgFx === 'object') cfg.bgFx.on = cfg.bg === 'studio';
  if (!HAS_LAYER) { ctx.save(); try { drawOverlay(ctx, L, cfg); } finally { ctx.restore(); } }
  ctx.save(); try { drawLogo(ctx, L, cfg); } finally { ctx.restore(); }
  ctx.save(); try { drawTexts(ctx, L, cfg); } finally { ctx.restore(); }
  drawPins(ctx, L, cfg);
});
if (HAS_LAYER) MC.hooks.layer.push((ctx, L, cfg, o) => {
  const under = cfg.overlay && cfg.overlay.pos === 'under';
  if ((o && o.stage) === (under ? 'bg' : 'photos')) drawOverlay(ctx, L, cfg);
});

/* ---------------- validation ---------------- */
function sanitizeLogo(l) {
  if (!l || typeof l !== 'object' || typeof l.src !== 'string') return undefined;
  if (l.src.length > 2.8e6 || !LOGO_RE.test(l.src)) return undefined;
  return {src:l.src, pos:POS_IDS.includes(l.pos) ? l.pos : 'br', size:clamp(+l.size, 0.3, 1, 0.7), opacity:clamp(+l.opacity, 0.2, 1, 1)};
}
function cleanStr(v, n) { return typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, n) : ''; }
function sanitizeText(t) {
  if (!t || typeof t !== 'object') return null;
  return {id:typeof t.id === 'string' && /^[a-z0-9]{1,16}$/.test(t.id) ? t.id : sid(), t:cleanStr(t.t, 40),
    font:fontOf(t.font).id, size:clamp(+t.size, 6, 160, 24), c:hexOr(t.c, '#ffffff'), o:hexOr(t.o, '#000000'), ow:clamp(+t.ow, 0, 12, 0),
    x:clamp(+t.x, 0, 1, 0.5), y:clamp(+t.y, 0, 1, 0.5), r:clamp(+t.r, -180, 180, 0)};
}
function sanitizePin(p) {
  if (!p || typeof p !== 'object') return null;
  const o = {x:clamp(+p.x, 0, 1, 0.5), y:clamp(+p.y, 0, 1, 0.5), s:clamp(+p.s, 8, 400, 70), r:clamp(+p.r, -20, 20, 0), k:clamp(+p.k, 0.5, 3, 1)};
  if (p.t === 'text') { const e = cleanStr(p.e, 16); if (!e.trim()) return null; return {...o, t:'text', e, c:hexOr(p.c, '#ffffff')}; }
  if (typeof p.a === 'string' && /^[a-z_0-9]{1,24}$/.test(p.a)) return {...o, a:p.a};
  if (typeof p.e === 'string' && p.e.length && p.e.length <= 12 && !/[<>\x00-\x1f]/.test(p.e)) return {...o, e:p.e};
  return null;
}
// Optional studio fields; anything unknown or out of range is dropped or clamped.
function sanitizeStudio(raw, out) {
  for (const k of STUDIO_KEYS) delete out[k];
  if (raw.bgFx && typeof raw.bgFx === 'object') out.bgFx = {...fxOf(raw), on:out.bg === 'studio'};
  else if (out.bg === 'studio') out.bgFx = {...DEF_FX, on:true};
  const num = (k, a, b) => { if (Number.isFinite(raw[k])) out[k] = clamp(raw[k], a, b, 0); };
  num('slotRadius', 0, 60); num('slotGap', 0, 60); num('slotMargin', -50, 60); num('slotShadow', 0, 1);
  const sb = raw.slotBorder;
  if (sb && typeof sb === 'object' && Number.isFinite(sb.w) && sb.w > 0) out.slotBorder = {w:clamp(sb.w, 0, 12, 0), c:hexOr(sb.c, '#ffffff')};
  if (Array.isArray(raw.texts)) { const t = raw.texts.map(sanitizeText).filter(Boolean).slice(0, MAX_TEXTS); if (t.length) out.texts = t; }
  if (Array.isArray(raw.frameStickers)) { const p = raw.frameStickers.map(sanitizePin).filter(Boolean).slice(0, MAX_PINS); if (p.length) out.frameStickers = p; }
  const ov = raw.overlay;
  if (ov && typeof ov === 'object') {
    const o = {pos:ov.pos === 'under' ? 'under' : 'over'};
    let any = false;
    for (const L of LAYOUTS) if (typeof ov[L] === 'string' && OV_RE.test(ov[L])) { o[L] = ov[L]; any = true; }
    if (any) out.overlay = o;
  }
  const lg = sanitizeLogo(raw.logo);
  if (lg) out.logo = lg;
  return out;
}
// Rebuild a cfg from a trusted base: only known keys with the right type, known ids, hex colours.
function sanitizeCfg(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const ed = typeof MC.edOk === 'function' ? MC.edOk(raw.edition) : raw.edition === 'ny' ? 'ny' : 'xmas';
  const base = MC.cfgFromPreset(MC.ED[ed].first);
  const out = clone(base);
  for (const k of Object.keys(base)) {
    if (!(k in raw) || k === 'edition' || k === 'v') continue;
    const v = raw[k], bv = base[k];
    if (Array.isArray(bv)) { if (Array.isArray(v)) out[k] = v.filter(s => typeof s === 'string' && s.length < 40).slice(0, 30); }
    else if (typeof bv === 'string' && typeof v === 'string') out[k] = v.slice(0, TXT_LIM[k] || 60);
    else if (typeof bv === 'boolean' && typeof v === 'boolean') out[k] = v;
    else if (typeof bv === 'number' && Number.isFinite(v)) out[k] = v;
  }
  for (const k of Object.keys(out)) if (/Color$/.test(k) && !HEX.test(out[k])) out[k] = base[k];
  const okEd = x => !x.ed || x.ed === ed;
  if (!LAYOUTS.includes(out.layout)) out.layout = 'strip';
  if (out.bg === 'image') out.bg = 'custom';   // the background photo itself is never stored
  if (out.bg !== 'studio' && !(MC.BGS || []).some(b => b.id === out.bg && okEd(b) && !b.hidden)) out.bg = base.bg;
  if (out.preset && !(MC.PRESETS || []).some(p => p.id === out.preset)) out.preset = '';
  if (!fonts().some(t => t.id === out.titleFont)) out.titleFont = base.titleFont;
  if (!(MC.FILTERS || []).some(t => t.id === out.filter)) out.filter = base.filter;
  const X = window.__merrycut;   // core option lists, when present
  if (X) {
    const has = (arr, id) => !arr || arr.some(x => x.id === id && okEd(x));
    out.top = out.top.filter(t => has(X.TOPS, t));
    if (!has(X.CORNERS, out.corner)) out.corner = 'none';
    if (!has(X.BOTTOMS, out.bottom)) out.bottom = 'none';
    if (!has(X.BORDERS, out.border)) out.border = base.border;
    if (!has(X.DATE_FMTS, out.dateFmt)) out.dateFmt = 'dot';
  }
  out.edition = ed;
  return sanitizeStudio(raw, out);
}
function sanitizeFrame(f) {
  if (!f || typeof f !== 'object') return null;
  const cfg = sanitizeCfg(f.cfg);
  if (!cfg) return null;
  const name = (typeof f.name === 'string' ? f.name.trim() : '').slice(0, 30) || '내 프레임';
  return {id:typeof f.id === 'string' && f.id.length < 40 ? f.id : uid(), name, at:Number.isFinite(f.at) ? f.at : Date.now(), cfg};
}

/* ---------------- storage ---------------- */
function loadFrames() {
  try { const a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a.map(sanitizeFrame).filter(Boolean).slice(0, MAX) : []; }
  catch (e) { return []; }
}
function storeFrames(a) {
  try { localStorage.setItem(KEY, JSON.stringify(a)); notify(changeFns); return true; }
  catch (e) {
    MC.toast(isQuota(e) ? '저장 공간이 부족해요. 안 쓰는 프레임을 지운 뒤 다시 해 주세요.' : '저장하지 못했어요.');
    return false;
  }
}
function addFrame(fr) {
  const list = loadFrames();
  let dropped = null;
  if (list.length >= MAX) {
    if (!window.confirm(`내 프레임은 ${MAX}개까지 저장돼요. 가장 오래된 "${list[list.length - 1].name}" 프레임을 지우고 저장할까요?`)) return false;
    dropped = list.pop();
  }
  list.unshift(fr);
  if (!storeFrames(list)) return false;
  if (dropped) dropImages(overlayIds(dropped.cfg));
  refreshLists();
  return true;
}
function snapshotCfg() {
  const c = clone(MC.state.cfg);
  // keep the music mood of the frame it was made from (the preset id is dropped on save; see MC.music in index.html)
  if (!c.mood && MC.music && MC.music.moodOf) { try { c.mood = MC.music.moodOf(c); } catch (e) { /* ignore */ } }
  let note = '';
  if (c.bg === 'image') { c.bg = 'custom'; note = '배경 사진은 저장되지 않아서 단색 배경으로 저장했어요.'; }
  return {cfg:sanitizeCfg(c), note};
}
// signature to mark the saved frame that matches the current design (layout/preset ignored)
function sig(cfg) {
  if (!cfg) return '';
  const c = {...cfg}; delete c.layout; delete c.preset; delete c._stDark; delete c.mood;
  if (c.logo) c.logo = {...c.logo, src:c.logo.src.length + ':' + c.logo.src.slice(-48)};
  if (c.bg === 'image') c.bg = 'custom';
  if (c.bgFx) { c.bgFx = {...c.bgFx}; delete c.bgFx.on; if (c.bg !== 'studio') delete c.bgFx; }
  try { return JSON.stringify(Object.keys(c).sort().map(k => [k, c[k]])); } catch (e) { return ''; }
}

/* ---------------- apply ---------------- */
// opts.quiet: no toast (js/frametab.js re-applies a frame that is in use after saving it).
async function applyFrame(fr, opts) {
  opts = opts || {};
  const st = MC.state;
  const cfg = clone(fr.cfg);
  if (cfg.logo || cfg.overlay) {
    const ok = await MC.requirePro('studio');
    if (ok) pro = true; else { delete cfg.logo; delete cfg.overlay; MC.toast('로고와 프레임 그림 없이 적용했어요'); }
  }
  const scr = curScreen(), layout = st.cfg.layout;
  if (cfg.edition !== st.edition) {
    if (scr === 's-edit' && st.stickers.length && !window.confirm('이 프레임은 다른 에디션이라 붙인 스티커가 사라져요. 적용할까요?')) return false;
    MC.setEdition(cfg.edition);        // this shows s-intro; we go back below
  }
  st.cfg = {...cfg, layout, preset:''};
  selTxt = '';
  if (curScreen() !== scr && scr === 's-edit') MC.goEditor();
  else if (curScreen() !== scr && scr === 's-frame') MC.goFrame();
  else { MC.markAll(); MC.buildTiles(); MC.render(); }
  refreshLists();
  syncAll();
  let msg = `"${fr.name}" 프레임을 적용했어요`;
  if (cfg.overlay && !cfg.overlay[layout] && LAYOUTS.some(l => cfg.overlay[l])) msg += ` (프레임 그림은 ${LAYOUTS.filter(l => cfg.overlay[l]).map(l => LAY_NAME[l]).join('·')} 모양에만 있어요)`;
  if (!opts.quiet) MC.toast(msg);
  return true;
}

/* ---------------- image reading ---------------- */
function readImage(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), im = new Image();
    im.onload = () => res({im, url});
    im.onerror = () => { URL.revokeObjectURL(url); rej(new Error('decode')); };
    im.src = url;
  });
}
async function resizeLogo(file) {
  const {im, url} = await readImage(file);
  try {
    const type = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';   // PNG keeps transparency
    let out = '';
    for (const max of [LOGO_MAX, 384, 256]) {
      const s = Math.min(1, max / Math.max(im.width, im.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(im.width * s)); c.height = Math.max(1, Math.round(im.height * s));
      const x = c.getContext('2d');
      x.imageSmoothingQuality = 'high';
      x.drawImage(im, 0, 0, c.width, c.height);
      out = c.toDataURL(type, 0.9);
      if (out.length < 900000) break;
    }
    if (!LOGO_RE.test(out)) throw new Error('encode');
    return out;
  } finally { URL.revokeObjectURL(url); }
}
function decodes(src) {
  return new Promise(res => {
    const im = new Image(); let done = false;
    const fin = ok => { if (!done) { done = true; res(ok); } };
    im.onload = () => fin(!!(im.width && im.height)); im.onerror = () => fin(false);
    setTimeout(() => fin(false), 8000);
    im.src = src;
  });
}

/* ---------------- frame picture (overlay) ---------------- */
// Encodes the picture at the export size of the layout (stretched to the frame's shape), PNG first to keep transparency.
function encodeOverlay(im, L) {
  const tw = Math.round(L.W * EXPORT_SCALE), th = Math.round(L.H * EXPORT_SCALE);
  let cw = Math.min(tw, Math.max(1, im.width)), out = '';
  for (let tries = 0; tries < 4; tries++) {
    const ch = Math.max(1, Math.round(cw * L.H / L.W));
    const c = document.createElement('canvas'); c.width = cw; c.height = ch;
    const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(im, 0, 0, cw, ch);
    out = c.toDataURL('image/png');
    if (out.length > 9e6) { const w = c.toDataURL('image/webp', 0.92); if (/^data:image\/webp/.test(w) && w.length < out.length) out = w; }
    if (out.length <= 9e6) break;
    cw = Math.round(cw * 0.75);
  }
  if (!LOGO_RE.test(out) || out.length > 12e6) throw new Error('encode');
  return out;
}
// Share of the photo windows that are see-through (alpha < 128), on a small copy.
function slotClearShare(im, L) {
  try {
    const w = 60, hh = Math.max(1, Math.round(60 * L.H / L.W)), c = document.createElement('canvas');
    c.width = w; c.height = hh;
    const x = c.getContext('2d'); x.drawImage(im, 0, 0, w, hh);
    const d = x.getImageData(0, 0, w, hh).data, sx = w / L.W, sy = hh / L.H;
    let n = 0, clear = 0;
    for (const s of L.slots) for (let yy = Math.floor(s.y * sy); yy < Math.min(hh, Math.ceil((s.y + s.h) * sy)); yy++)
      for (let xx = Math.floor(s.x * sx); xx < Math.min(w, Math.ceil((s.x + s.w) * sx)); xx++) { n++; if (d[(yy * w + xx) * 4 + 3] < 128) clear++; }
    return n ? clear / n : 1;
  } catch (e) { return 1; }   // tainted or unsupported: don't guess
}
async function onOverlayFile(e, T) {
  const f = e && e.target && e.target.files && e.target.files[0];
  if (e && e.target) e.target.value = '';
  if (!f) return;
  return overlayFromFile(f, T);
}
async function overlayFromFile(f, T) {
  T = tgt(T);
  if (!f) return;
  if (!/^image\/(png|jpeg|webp)$/.test(f.type)) { MC.toast('PNG, JPG, WEBP 파일만 쓸 수 있어요'); return; }
  if (f.size > 30 * 1024 * 1024) { MC.toast('파일이 너무 커요 (30MB까지)'); return; }
  if (!(await MC.requirePro('studio'))) return;
  pro = true;
  const c = T.cfg, lay = c.layout, L = layoutOf(c);
  let im, url, data, share = 1;
  try { ({im, url} = await readImage(f)); } catch (err) { MC.toast('이미지를 읽지 못했어요'); return; }
  try {
    const want = L.W / L.H, ar = im.width / im.height;
    if (Math.abs(ar / want - 1) > 0.04 &&
      !window.confirm(`그림 비율이 ${LAY_NAME[lay]} 프레임(${Math.round(L.W * EXPORT_SCALE)}×${Math.round(L.H * EXPORT_SCALE)})과 달라서 늘어나 보일 수 있어요. 그래도 넣을까요?`)) return;
    data = encodeOverlay(im, L);
    share = slotClearShare(im, L);
  } catch (err) { MC.toast('그림을 처리하지 못했어요. 더 작은 파일로 해 주세요.'); return; }
  finally { URL.revokeObjectURL(url); }
  const id = 'ov_' + uid();
  await putImage(id, data);
  const prev = c.overlay && typeof c.overlay === 'object' ? c.overlay : {pos:'over'};
  const old = prev[lay];
  c.overlay = {...prev, [lay]:id};
  let msg = `${LAY_NAME[lay]} 프레임 그림을 넣었어요`;
  if (c.overlay.pos !== 'under' && share < 0.3) {
    if (HAS_LAYER) { c.overlay.pos = 'under'; msg = '사진 칸이 투명하지 않아서 그림을 사진 아래에 깔았어요'; }
    else msg = '사진 칸이 투명하지 않아서 사진이 가려져요. 사진 칸을 투명하게 비운 PNG를 올려 주세요';
  }
  T.render(); T.sync(); T.lists();
  if (old && old !== id) dropImages([old]);
  MC.toast(msg);
  return id;
}
function removeOverlay(T) {
  T = tgt(T);
  const c = T.cfg, ov = c.overlay;
  if (!ov || !ov[c.layout]) return;
  const old = ov[c.layout], next = {...ov};
  delete next[c.layout];
  if (LAYOUTS.some(l => next[l])) c.overlay = next; else delete c.overlay;
  T.render(); T.sync(); T.lists();
  dropImages([old]);
  MC.toast('프레임 그림을 뺐어요');
}
function setOverlayPos(p, T) {
  T = tgt(T);
  const c = T.cfg;
  if (!c.overlay) c.overlay = {pos:'over'};
  c.overlay.pos = p === 'under' && HAS_LAYER ? 'under' : 'over';
  if (!LAYOUTS.some(l => c.overlay[l])) { T.sync(); return; }
  T.render(); T.sync();
}
function plainFrame(T) {
  T = tgt(T);
  const c = T.cfg;
  Object.assign(c, {top:[], corner:'none', bottom:'none', titleText:'', message:'', dateOn:false, brandOn:false, preset:''});
  T.mark(); T.render(); T.sync();
  MC.toast(T.live ? '기본 장식과 글자를 껐어요. 장식·글자 탭에서 다시 켤 수 있어요' : '기본 장식과 글자를 껐어요');
}
// Guide PNG at the export size: transparent photo windows (dashed, numbered), footer area marked.
function makeTemplate(lay, base) {
  const cfg = {...(base || MC.state.cfg), layout:lay}, L = layoutOf(cfg), S = EXPORT_SCALE, k = L.k;
  const c = document.createElement('canvas');
  c.width = Math.round(L.W * S); c.height = Math.round(L.H * S);
  const x = c.getContext('2d');
  x.setTransform(S, 0, 0, S, 0, 0);
  x.fillStyle = '#f4efe9'; x.fillRect(0, 0, L.W, L.H);
  x.strokeStyle = 'rgba(0,0,0,.06)'; x.lineWidth = 1;
  for (let gx = 50; gx < L.W; gx += 50) { x.beginPath(); x.moveTo(gx, 0); x.lineTo(gx, L.H); x.stroke(); }
  for (let gy = 50; gy < L.H; gy += 50) { x.beginPath(); x.moveTo(0, gy); x.lineTo(L.W, gy); x.stroke(); }
  x.textAlign = 'center'; x.textBaseline = 'middle';
  L.slots.forEach((s, i) => {
    x.clearRect(s.x, s.y, s.w, s.h);
    x.save(); x.setLineDash([12 * k, 8 * k]); x.strokeStyle = '#e8456b'; x.lineWidth = 3 * k; x.strokeRect(s.x + 1.5 * k, s.y + 1.5 * k, s.w - 3 * k, s.h - 3 * k); x.restore();
    x.fillStyle = 'rgba(200,40,80,.85)';
    x.font = `${Math.round(28 * k)}px 'Jua', 'Apple SD Gothic Neo', sans-serif`; x.fillText(tt(`사진 ${i + 1}`), s.x + s.w / 2, s.y + s.h / 2 - 16 * k);
    x.font = `${Math.round(14 * k)}px 'Jua', 'Apple SD Gothic Neo', sans-serif`; x.fillText(tt('이 칸은 투명하게 비워 주세요'), s.x + s.w / 2, s.y + s.h / 2 + 18 * k);
  });
  const f = L.footer, ins = 8 * k;
  x.save(); x.setLineDash([10 * k, 7 * k]); x.strokeStyle = 'rgba(60,110,200,.7)'; x.lineWidth = 2 * k;
  x.strokeRect(ins, f.y + ins, L.W - 2 * ins, f.h - 2 * ins); x.restore();
  x.fillStyle = 'rgba(40,80,160,.8)';
  x.font = `${Math.round(16 * k)}px 'Jua', 'Apple SD Gothic Neo', sans-serif`;
  x.fillText(tt('제목·문구 자리 · 자유롭게 꾸며요'), L.W / 2, f.y + f.h * 0.42);
  x.font = `${Math.round(11 * k)}px 'Jua', 'Apple SD Gothic Neo', sans-serif`;
  x.fillText(tt(`Moment Cut ${LAY_NAME[lay]} 프레임 · ${c.width}×${c.height}px · PNG로 저장해 올려 주세요`), L.W / 2, f.y + f.h * 0.72);
  return c;
}
function downloadTemplate(T) {
  T = tgt(T);
  const lay = T.cfg.layout, c = makeTemplate(lay, T.cfg);
  const name = `momentcut-template-${lay}-${c.width}x${c.height}.png`;
  try { c.toBlob(b => { if (b) { MC.download(b, name); MC.toast(`${LAY_NAME[lay]} 템플릿을 받았어요`); } else MC.toast('템플릿을 만들지 못했어요'); }, 'image/png'); }
  catch (e) { MC.toast('템플릿을 만들지 못했어요'); }
  return c;
}

/* ---------------- UI ---------------- */
const V = (n, d) => `var(--mc-${n}, ${d})`;
const CSS = `
.st-btns{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:4px}
.st-btns > *{flex:1 1 auto}
.st-sm{font-size:13px !important;padding:6px 9px !important;border-radius:9px !important}
.st-sm:disabled{opacity:.45;cursor:default}
.st-file{position:relative;overflow:hidden;cursor:pointer;text-align:center}
.st-file input{position:absolute;inset:0;opacity:0;width:100%;cursor:pointer}
.st-range{display:flex;align-items:center;gap:10px;font-size:14px;color:${V('muted', 'var(--muted)')};margin-top:10px}
.st-range span{width:74px;flex:none}
.st-range input{flex:1;min-width:0;accent-color:${V('accent', 'var(--gold)')}}
.st-range b{width:40px;flex:none;text-align:right;font-weight:normal;font-size:12px}
.st-save{display:flex;gap:8px;margin-bottom:6px}
.st-save input{flex:1;min-width:0}
.st-save button{flex:none;padding:9px 16px !important;font-size:15px !important}
.st-row{display:flex;align-items:center;gap:10px;padding:8px;border:1px solid ${V('border', 'var(--line)')};border-radius:${V('radius', '12px')};background:${V('surface-2', 'rgba(255,255,255,.04)')};margin-top:8px}
.st-row.on{border-color:${V('accent', 'var(--gold)')};background:rgba(242,193,78,.1)}
.st-row canvas{height:64px;width:auto;max-width:96px;border-radius:4px;flex:none}
.st-row .nm{flex:1;min-width:0;font-size:14px;line-height:1.35;overflow:hidden}
.st-row .nm b{display:block;font-weight:normal;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.st-row .nm small{color:${V('muted', 'var(--muted)')};font-size:12px}
.st-row .bt{display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end;max-width:180px}
.st-empty{font-size:13px;color:${V('muted', 'var(--muted)')};padding:10px 2px}
.st-det{border:1px solid ${V('border', 'var(--line)')};border-radius:${V('radius', '12px')};background:${V('surface-2', 'rgba(255,255,255,.04)')};margin:0 0 10px;padding:0 12px}
.st-det > summary{cursor:pointer;list-style:none;padding:12px 0;font-size:15px;color:${V('text', 'var(--text)')};display:flex;align-items:center;justify-content:space-between;gap:8px;font-family:${V('font-ui', 'inherit')}}
.st-det > summary::-webkit-details-marker{display:none}
.st-det > summary::after{content:'';width:8px;height:8px;border-right:2px solid currentColor;border-bottom:2px solid currentColor;transform:rotate(45deg);opacity:.55;transition:transform .2s;margin-right:4px}
.st-det[open] > summary::after{transform:rotate(225deg)}
.st-det > summary small{color:${V('muted', 'var(--muted)')};font-size:12px;margin-left:auto}
.st-det > .st-in{padding:0 0 12px}
.st-colors{display:flex;gap:12px;flex-wrap:wrap;margin-top:10px}
.st-colors label{display:flex;align-items:center;gap:6px;font-size:13px;color:${V('muted', 'var(--muted)')}}
.st-colors input[type=color]{width:38px;height:30px;border:1px solid ${V('border', 'var(--line)')};border-radius:8px;background:none;padding:0;cursor:pointer}
.st-sub{font-size:13px;color:${V('muted', 'var(--muted)')};margin:12px 0 6px}
.st-txtlist{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px}
.st-txtlist button{max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.st-txted{border-top:1px dashed ${V('border', 'var(--line)')};margin-top:10px;padding-top:6px}
.st-code{width:100%;min-height:62px;box-sizing:border-box;font:12px/1.4 ui-monospace,Menlo,monospace;color:${V('text', 'var(--text)')};background:${V('surface', 'rgba(0,0,0,.2)')};border:1px solid ${V('border', 'var(--line)')};border-radius:10px;padding:8px;resize:vertical;word-break:break-all}
.st-ftlink{display:flex;flex-direction:column;gap:4px;margin:0 0 12px}
.st-ftlink button{align-self:flex-start}
body.mc-framegen .st-ftlink{display:none}
#stPreMine[hidden],#stLogoOpts[hidden],.st-txted[hidden],[data-st-hide][hidden]{display:none}
#stPreMine .tiles button{position:relative}
#stPreMine .st-badge{position:absolute;top:4px;right:4px;font-size:10px;background:${V('accent', 'var(--gold)')};color:#2a1d00;border-radius:5px;padding:0 4px}
`;

function edLabel(ed) { const E = MC.ED && typeof MC.edOk === 'function' && MC.ED[MC.edOk(ed)]; return E && E.name ? E.name : ed === 'ny' ? '설날' : '크리스마스'; }
function tileCanvas(fr, scale) {
  const c = document.createElement('canvas');
  try { MC.compose(c, {...fr.cfg, layout:MC.state.cfg.layout, preset:''}, [], {scale}); } catch (e) { console.warn(e); }
  return c;
}
function tabButton(t, label) {
  const btn = h('button', {'data-t':t, text:label});
  btn.onclick = () => {   // same switching as the core tabs
    MC.$$('#tabs button').forEach(x => x.classList.toggle('on', x === btn));
    MC.$$('#s-edit .tab').forEach(x => x.classList.toggle('on', x.dataset.t === t));
    syncAll(); refreshLists();
    if (t === 'make' || selTxt) MC.render();   // shows / hides the text selection box
  };
  return btn;
}
function range(id, label, min, max, step, onInput) {
  const inp = h('input', {type:'range', id, min:String(min), max:String(max), step:String(step), 'aria-label':label});
  const val = h('b', {id:id + 'V'});
  inp.oninput = () => { onInput(+inp.value); val.textContent = inp.value; };
  return h('label', {class:'st-range'}, h('span', {text:label}), inp, val);
}
function color(id, label, onInput) {
  const inp = h('input', {type:'color', id, 'aria-label':label});
  inp.oninput = () => onInput(inp.value);
  return h('label', null, label, inp);
}
function chipRow(id, items, onPick) {
  const box = h('div', {class:'chips', id});
  items.forEach(it => box.appendChild(h('button', {'data-v':it.id, text:it.name, onclick:() => onPick(it.id)})));
  return box;
}
function det(title, id, open, ...kids) {
  return h('details', {class:'st-det', id, open:!!open}, h('summary', null, title, h('small', {id:id + 'Sum'})), h('div', {class:'st-in'}, ...kids));
}
function setVal(id, v) { const e = MC.$('#' + id); if (e) e.value = String(v); const b = MC.$('#' + id + 'V'); if (b) b.textContent = String(v); }

function buildMakeTab(body) {
  // 1. 프레임 그림
  const ovFile = h('input', {type:'file', accept:'image/png,image/webp,image/jpeg', id:'stOvFile', 'aria-label':'프레임 그림 고르기'});
  ovFile.onchange = e => onOverlayFile(e);
  const ovPos = chipRow('stOvPos', [{id:'over', name:'사진 위에'}, {id:'under', name:'사진 아래에'}], p => setOverlayPos(p));
  const secOv = det('프레임 그림 올리기', 'stDetOv', true,
    h('div', {class:'st-btns'},
      h('button', {class:'secondary st-sm', id:'stTpl', text:'템플릿 받기', onclick:() => downloadTemplate()}),
      h('label', {class:'secondary st-sm st-file'}, '그림 고르기', ovFile),
      h('button', {class:'secondary st-sm', id:'stOvDel', text:'그림 빼기', onclick:() => removeOverlay()})),
    h('div', {class:'small', id:'stOvNote'}),
    h('div', {'data-st-hide':'', id:'stOvPosWrap', hidden:!HAS_LAYER}, h('div', {class:'st-sub', text:'그림 위치'}), ovPos),
    h('div', {class:'st-btns', style:'margin-top:10px'}, h('button', {class:'secondary st-sm', text:'기본 장식·글자 끄기', onclick:() => plainFrame()})),
    h('div', {class:'small', text:'템플릿을 받아 사진 칸을 투명하게 비운 PNG를 만들어 올려 주세요. 모양(세로·가로·사각형)마다 따로 넣을 수 있어요.'}));

  // 2. 색 직접 고르기
  const secFx = det('색 직접 고르기', 'stDetFx', false,
    h('div', {class:'st-sub', text:'배경'}),
    chipRow('stFxMode', FX_MODES, m => setFx({mode:m})),
    h('div', {class:'st-colors'}, color('stFxC1', '색 1', v => setFx({c1:v})), color('stFxC2', '색 2', v => setFx({c2:v}))),
    h('div', {id:'stFxAngleWrap', 'data-st-hide':''}, range('stFxAngle', '방향', 0, 360, 5, v => setFx({angle:v}))),
    h('div', {id:'stFxSizeWrap', 'data-st-hide':''}, range('stFxSize', '무늬 크기', 8, 80, 1, v => setFx({size:v}))),
    h('div', {class:'st-sub', text:'글자와 테두리'}),
    h('div', {class:'st-colors'},
      color('stColTitle', '제목', v => setCore('titleColor', v)),
      color('stColText', '문구', v => setCore('textColor', v)),
      color('stColBorder', '사진 테두리', v => setCore('borderColor', v))),
    h('div', {class:'small', text:'색을 바꾸면 배경 탭의 "직접 만든 배경"으로 바뀌어요.'}));

  // 3. 사진 칸 다듬기 (needs core support)
  const secSlot = det('사진 칸 다듬기', 'stDetSlot', false,
    range('stSlR', '모서리', 0, 60, 1, v => setSlot('slotRadius', v)),
    range('stSlG', '사진 간격', 0, 60, 1, v => setSlot('slotGap', v)),
    range('stSlM', '바깥 여백', -50, 60, 1, v => setSlot('slotMargin', v)),
    range('stSlBW', '사진 선', 0, 12, 1, v => setSlotBorder({w:v})),
    h('div', {class:'st-colors'}, color('stSlBC', '선 색', v => setSlotBorder({c:v}))),
    range('stSlS', '그림자', 0, 100, 5, v => setSlot('slotShadow', v / 100)),
    h('div', {class:'st-btns', style:'margin-top:10px'}, h('button', {class:'secondary st-sm', text:'처음대로', onclick:() => resetSlots()})),
    h('div', {class:'small', text:'간격과 여백을 바꾸면 사진 크기가 맞춰 바뀌어요. 프레임 그림을 쓴다면 템플릿을 다시 받아 주세요.'}));
  secSlot.hidden = !HAS_SLOTS;

  // 4. 글자 더 넣기
  const fontChips = chipRow('stTxFont', fonts().map(f => ({id:f.id, name:f.name})), v => setTxt({font:v}));
  const txIn = h('input', {type:'text', id:'stTxIn', maxlength:'40', placeholder:'넣을 글자'});
  txIn.oninput = () => setTxt({t:txIn.value}, true);
  const secTx = det('글자 더 넣기', 'stDetTx', false,
    h('div', {class:'st-txtlist', id:'stTxList'}),
    h('div', {class:'st-btns'}, h('button', {class:'secondary st-sm', id:'stTxAdd', text:'+ 글자 추가', onclick:() => addText()})),
    h('div', {class:'st-txted', id:'stTxEd', hidden:true},
      txIn,
      h('div', {class:'st-sub', text:'글꼴'}), fontChips,
      range('stTxSize', '크기', 8, 120, 1, v => setTxt({size:v})),
      h('div', {class:'st-colors'}, color('stTxC', '글자 색', v => setTxt({c:v})), color('stTxO', '외곽선 색', v => setTxt({o:v, ow:curTxt() && !curTxt().ow ? 2 : undefined}))),
      range('stTxOW', '외곽선', 0, 12, 1, v => setTxt({ow:v})),
      range('stTxX', '가로 위치', 0, 100, 1, v => setTxt({x:v / 100})),
      range('stTxY', '세로 위치', 0, 100, 1, v => setTxt({y:v / 100})),
      range('stTxR', '기울기', -90, 90, 1, v => setTxt({r:v})),
      h('div', {class:'st-btns', style:'margin-top:10px'},
        h('button', {class:'secondary st-sm', text:'복제', onclick:() => dupText()}),
        h('button', {class:'secondary st-sm', text:'이 글자 지우기', onclick:() => delText()}))),
    h('div', {class:'small', text:'미리보기에서 글자를 끌어서 옮길 수도 있어요. 최대 5개까지 넣을 수 있어요.'}));

  // 5. 프레임 스티커
  const secPin = det('프레임 스티커', 'stDetPin', false,
    h('div', {class:'small', id:'stPinNote'}),
    h('div', {class:'st-btns', style:'margin-top:8px'},
      h('button', {class:'secondary st-sm', id:'stPinAdd', text:'붙인 스티커 고정하기', onclick:pinStickers}),
      h('button', {class:'secondary st-sm', id:'stPinUndo', text:'고정 풀기', onclick:unpinStickers}),
      h('button', {class:'secondary st-sm', id:'stPinClr', text:'고정 스티커 지우기', onclick:clearPins})),
    h('div', {class:'small', text:'고정한 스티커는 프레임에 함께 저장되고, 새로 찍을 때도 그대로 붙어 있어요.'}));

  // 6. 로고
  const posChips = chipRow('stPosChips', POS, p => setPos(p));
  const logoFile = h('input', {type:'file', accept:'image/png,image/jpeg', id:'stLogoFile', 'aria-label':'로고 파일 고르기'});
  logoFile.onchange = e => onLogoFile(e);
  const secLogo = det('로고 넣기', 'stDetLogo', false,
    h('div', {class:'st-btns'},
      h('label', {class:'secondary st-sm st-file'}, '로고 파일 고르기', logoFile),
      h('button', {class:'secondary st-sm', id:'stLogoDel', text:'로고 빼기', onclick:() => removeLogo()})),
    h('div', {class:'small', text:'PNG나 JPG를 올려 주세요. 배경이 투명한 PNG가 가장 깔끔해요.'}),
    h('div', {id:'stLogoOpts', hidden:true},
      h('div', {class:'st-sub', text:'로고 위치'}), posChips,
      range('stSize', '크기', 30, 100, 5, v => setLogo({size:v / 100})),
      range('stOpac', '투명도', 20, 100, 5, v => setLogo({opacity:v / 100})),
      h('div', {class:'small', id:'stPosNote'})));

  body.appendChild(h('div', {class:'tab', 'data-t':'make'}, h('section', null,
    ftLink('stFtMake', '프레임 탭에서 크게 만들기', '샘플 사진으로 넓게 보며 만들고 내 프레임에 저장해요.', () => openFrameTab('new')),
    secOv, secFx, secSlot, secTx, secPin, secLogo)));
}

function buildMineTab(body) {
  const nameIn = h('input', {type:'text', id:'stName', maxlength:'30', placeholder:'프레임 이름 (예: 우리 교회 송년회)'});
  nameIn.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); saveCurrent(); } };
  const impFile = h('input', {type:'file', accept:'.json,application/json', id:'stImport', 'aria-label':'프레임 파일 고르기'});
  impFile.onchange = onImportFile;
  const code = h('textarea', {class:'st-code', id:'stCode', rows:'3', placeholder:'받은 공유 코드를 여기에 붙여 넣어 주세요', spellcheck:'false', autocomplete:'off'});
  body.appendChild(h('div', {class:'tab', 'data-t':'mine'},
    ftLink('stFtMine', '프레임 탭에서 내 프레임 고치기', '저장한 프레임을 크게 보며 고치고 관리해요.', () => openFrameTab()),
    h('section', null,
      h('h3', {text:'내 프레임으로 저장'}),
      h('div', {class:'st-save'}, nameIn, h('button', {class:'primary green', id:'stSave', text:'저장', onclick:saveCurrent})),
      h('div', {class:'small', text:'지금 꾸민 프레임(배경·장식·글자·그림·고정 스티커·로고)을 저장해요. 사진은 저장되지 않아요.'}),
      frameBill() && frameBill().note ? h('div', {class:'small st-framenote', text:frameBill().note() + '이에요. 저장한 프레임을 고치는 건 무료예요.'}) : null,
      h('div', {id:'stList'}),
      h('div', {class:'small', text:'적용해도 모양(세로·가로·사각형)은 지금 고른 그대로예요.'})),
    h('section', null,
      h('h3', {text:'다른 기기로 옮기기'}),
      h('div', {class:'st-btns'},
        h('button', {class:'secondary st-sm', id:'stExport', text:'파일로 내보내기', onclick:() => exportFrame(null)}),
        h('label', {class:'secondary st-sm st-file'}, '파일에서 불러오기', impFile)),
      h('div', {class:'small', text:'.momentcut-frame.json 파일에는 프레임 그림과 로고도 함께 들어가요.'})),
    h('section', null,
      h('h3', {text:'공유 코드'}),
      code,
      h('div', {class:'st-btns', style:'margin-top:8px'},
        h('button', {class:'secondary st-sm', id:'stCodeCopy', text:'지금 프레임 코드 복사', onclick:copyShareCode}),
        h('button', {class:'secondary st-sm', id:'stCodeLoad', text:'코드로 불러오기', onclick:loadShareCode})),
      h('div', {class:'small', text:'짧은 글자 코드로 프레임을 보내요. 그림과 로고는 코드에 들어가지 않아요.'}))));
}

// Shortcut from the post-shoot editor to the frame studio (js/frametab.js), hidden until it exists.
function ftLink(id, label, sub, onclick) {
  return h('div', {class:'st-ftlink', id, 'data-st-hide':'', hidden:true},
    h('button', {class:'secondary st-sm', type:'button', onclick}, label + ' →'), h('div', {class:'small', text:sub}));
}
function openFrameTab(what) {
  const F = MC.frameTab;
  if (!F || typeof F.open !== 'function') return;
  if (what === 'new') F.open('new'); else F.open();
}
function syncFtLinks() {
  const on = !!(MC.frameTab && typeof MC.frameTab.open === 'function');
  ['#stFtMake', '#stFtMine'].forEach(sel => { const e = MC.$(sel); if (e) e.hidden = !on; });
}
function buildEditorTabs() {
  const tabs = MC.$('#tabs'), body = MC.$('#s-edit .tabbody');
  if (!tabs || !body) return;
  tabs.appendChild(tabButton('make', '만들기'));
  tabs.appendChild(tabButton('mine', '내 프레임'));
  buildMakeTab(body);
  buildMineTab(body);
}

function buildFrameRow() {
  const prePresets = MC.$('#prePresets');
  if (!prePresets || !prePresets.parentNode) return;
  const sec = h('div', {id:'stPreMine', hidden:true},
    h('h3', {text:'내 프레임', style:'margin-top:14px'}),
    h('div', {class:'tiles', id:'stPreTiles'}));
  const go = MC.$('#goShootBtn');
  if (go && go.parentNode === prePresets.parentNode) prePresets.parentNode.insertBefore(sec, go);
  else prePresets.parentNode.appendChild(sec);
}

function frameTags(cfg) {
  const t = [];
  if (cfg.overlay) t.push('그림');
  if (cfg.logo) t.push('로고');
  if (cfg.texts) t.push('글자 ' + cfg.texts.length);
  if (cfg.frameStickers) t.push('스티커 ' + cfg.frameStickers.length);
  return t;
}
function refreshLists() {
  if (!built) return;
  const list = loadFrames(), cur = sig(MC.state.cfg);
  const lay = MC.state.cfg.layout;
  // frame-pick screen tiles
  const sec = MC.$('#stPreMine'), box = MC.$('#stPreTiles');
  if (sec && box) {
    box.innerHTML = '';
    sec.hidden = !list.length;
    list.forEach(fr => {
      const b = h('button', {class:sig(fr.cfg) === cur ? 'on' : '', title:fr.name, 'aria-label':'내 프레임 ' + fr.name});
      b.appendChild(tileCanvas(fr, lay === 'strip' ? 0.1 : 0.07));
      b.appendChild(document.createTextNode(fr.name));
      if (fr.cfg.logo || fr.cfg.overlay) b.appendChild(h('span', {class:'st-badge', text:fr.cfg.overlay ? '그림' : '로고'}));
      b.onclick = () => applyFrame(fr);
      box.appendChild(b);
    });
  }
  // editor list
  const ul = MC.$('#stList');
  if (ul) {
    ul.innerHTML = '';
    if (!list.length) ul.appendChild(h('div', {class:'st-empty', text:'아직 저장한 프레임이 없어요.'}));
    list.forEach(fr => {
      const row = h('div', {class:'st-row' + (sig(fr.cfg) === cur ? ' on' : '')});
      row.appendChild(tileCanvas(fr, lay === 'strip' ? 0.08 : 0.06));
      row.appendChild(h('div', {class:'nm'}, h('b', {text:fr.name}), h('small', {text:[edLabel(fr.cfg.edition), ...frameTags(fr.cfg)].join(' · ')})));
      row.appendChild(h('div', {class:'bt'},
        h('button', {class:'secondary st-sm', text:'적용', onclick:() => applyFrame(fr)}),
        h('button', {class:'secondary st-sm', text:'이름 바꾸기', onclick:() => renameFrame(fr.id)}),
        h('button', {class:'secondary st-sm', text:'내보내기', onclick:() => exportFrame(fr)}),
        h('button', {class:'secondary st-sm', text:'삭제', onclick:() => deleteFrame(fr.id)})));
      ul.appendChild(row);
    });
  }
}

/* ---------------- sync controls from state.cfg ---------------- */
function syncAll() { if (!built) return; syncLogoUI(); syncOverlayUI(); syncFxUI(); syncSlotUI(); syncTextUI(); syncPinUI(); }
function syncLogoUI() {
  if (!built) return;
  const lg = MC.state.cfg.logo, opts = MC.$('#stLogoOpts'), del = MC.$('#stLogoDel');
  if (opts) opts.hidden = !lg;
  if (del) del.disabled = !lg;
  const sum = MC.$('#stDetLogoSum'); if (sum) sum.textContent = lg ? '넣음' : '';
  if (!lg) return;
  MC.$$('#stPosChips button').forEach(b => b.classList.toggle('on', b.dataset.v === lg.pos));
  setVal('stSize', Math.round(clamp(+lg.size, 0.3, 1, 0.7) * 100));
  setVal('stOpac', Math.round(clamp(+lg.opacity, 0.2, 1, 1) * 100));
  const note = MC.$('#stPosNote');
  if (note) {
    const strip = MC.state.cfg.layout === 'strip';
    note.textContent = pro === false ? '구독하면 프레임에 로고가 보여요.'
      : lg.pos === 'bc' ? '제목과 문구 아래, 맨 아래 작은 글씨 자리에 들어가요.' + (strip ? ' 세로 프레임에서는 작게 보여요.' : '')
      : lg.pos === 'tc' ? '맨 위 여백에 들어가요. 크게 하면 첫 사진에 살짝 겹쳐요.'
      : '제목 옆 빈 자리에 들어가서 글자를 가리지 않아요.';
  }
}
function syncOverlayUI() {
  const c = MC.state.cfg, ov = c.overlay || {}, lay = c.layout;
  const tpl = MC.$('#stTpl'); if (tpl) tpl.textContent = `템플릿 받기 (${LAY_NAME[lay]})`;
  const del = MC.$('#stOvDel'); if (del) del.disabled = !ov[lay];
  MC.$$('#stOvPos button').forEach(b => b.classList.toggle('on', b.dataset.v === (ov.pos === 'under' && HAS_LAYER ? 'under' : 'over')));
  const note = MC.$('#stOvNote');
  if (note) note.textContent = sameCount(lay).map(l => `${LAY_NAME[l]} ${ov[l] ? '있음' : '없음'}`).join(' · ') +
    (ov[lay] && !HAS_LAYER ? ' · 그림은 사진 위에 놓여요.' : ov[lay] && ov.pos === 'under' ? ' · 그림이 사진 아래에 깔려요.' : ov[lay] ? ' · 그림이 사진 위에 놓여요.' : '');
  const sum = MC.$('#stDetOvSum'); if (sum) sum.textContent = ov[lay] ? '넣음' : '';
}
function syncFxUI() {
  const c = MC.state.cfg, fx = fxOf(c), on = c.bg === 'studio';
  MC.$$('#stFxMode button').forEach(b => b.classList.toggle('on', on && b.dataset.v === fx.mode));
  setVal('stFxC1', fx.c1); setVal('stFxC2', fx.c2); setVal('stFxAngle', fx.angle); setVal('stFxSize', fx.size);
  const aw = MC.$('#stFxAngleWrap'); if (aw) aw.hidden = !(fx.mode === 'grad' || fx.mode === 'stripes');
  const sw = MC.$('#stFxSizeWrap'); if (sw) sw.hidden = !['dots', 'stripes', 'check'].includes(fx.mode);
  const c2 = MC.$('#stFxC2'); if (c2) c2.disabled = fx.mode === 'solid';
  setVal('stColTitle', hexOr(c.titleColor, '#ffffff')); setVal('stColText', hexOr(c.textColor, '#ffffff')); setVal('stColBorder', hexOr(c.borderColor, '#ffffff'));
  const sum = MC.$('#stDetFxSum'); if (sum) sum.textContent = on ? (FX_MODES.find(m => m.id === fx.mode) || {}).name : '';
}
function baseGap(lay) { const L = MC.getLayout(lay), S = L.slots; return Math.round((lay === 'strip' ? S[1].y - S[0].y - S[0].h : S[1].x - S[0].x - S[0].w) / L.k); }
function syncSlotUI() {
  const c = MC.state.cfg, sec = MC.$('#stDetSlot');
  if (sec) sec.hidden = !HAS_SLOTS;
  if (!HAS_SLOTS) return;
  setVal('stSlR', Number.isFinite(c.slotRadius) ? c.slotRadius : (c.border === 'round' ? 11 : 0));
  setVal('stSlG', Number.isFinite(c.slotGap) ? c.slotGap : baseGap(c.layout));
  setVal('stSlM', Number.isFinite(c.slotMargin) ? c.slotMargin : 0);
  setVal('stSlBW', c.slotBorder ? c.slotBorder.w : 0);
  setVal('stSlBC', c.slotBorder ? c.slotBorder.c : '#ffffff');
  setVal('stSlS', Math.round((Number.isFinite(c.slotShadow) ? c.slotShadow : 0) * 100));
  const sum = MC.$('#stDetSlotSum'); if (sum) sum.textContent = SLOT_KEYS.some(k => c[k] != null) ? '바꿈' : '';
}
function curTxt() { return curTxtOf(LIVE); }
function syncTextUI() {
  const arr = Array.isArray(MC.state.cfg.texts) ? MC.state.cfg.texts : [];
  if (selTxt && !arr.some(t => t.id === selTxt)) selTxt = '';
  const list = MC.$('#stTxList');
  if (list) {
    list.innerHTML = '';
    arr.forEach((t, i) => list.appendChild(h('button', {class:'secondary st-sm' + (t.id === selTxt ? ' on' : ''), 'aria-pressed':t.id === selTxt ? 'true' : 'false',
      text:(t.id === selTxt ? '✓ ' : '') + (t.t.trim() || `글자 ${i + 1}`), onclick:() => { selTxt = t.id; syncTextUI(); MC.render(); }})));
  }
  const add = MC.$('#stTxAdd'); if (add) add.disabled = arr.length >= MAX_TEXTS;
  const sum = MC.$('#stDetTxSum'); if (sum) sum.textContent = arr.length ? arr.length + '개' : '';
  const ed = MC.$('#stTxEd'), t = curTxt();
  if (ed) ed.hidden = !t;
  if (!t) return;
  const inp = MC.$('#stTxIn'); if (inp && document.activeElement !== inp) inp.value = t.t;
  MC.$$('#stTxFont button').forEach(b => b.classList.toggle('on', b.dataset.v === t.font));
  setVal('stTxSize', Math.round(t.size)); setVal('stTxC', t.c); setVal('stTxO', t.o); setVal('stTxOW', t.ow);
  setVal('stTxX', Math.round(t.x * 100)); setVal('stTxY', Math.round(t.y * 100)); setVal('stTxR', Math.round(t.r));
}
function syncPinUI() {
  const n = (MC.state.cfg.frameStickers || []).length, live = (MC.state.stickers || []).length;
  const note = MC.$('#stPinNote');
  if (note) note.textContent = n ? `고정된 스티커 ${n}개 · 지금 붙인 스티커 ${live}개` : `고정된 스티커가 없어요. 스티커 탭에서 붙인 스티커 ${live}개를 고정할 수 있어요.`;
  const a = MC.$('#stPinAdd'); if (a) a.disabled = !live;
  const u = MC.$('#stPinUndo'); if (u) u.disabled = !n;
  const c = MC.$('#stPinClr'); if (c) c.disabled = !n;
  const sum = MC.$('#stDetPinSum'); if (sum) sum.textContent = n ? n + '개' : '';
}

/* ---------------- edits ---------------- */
let renderT = null;
function renderSoon() { if (renderT) return; renderT = setTimeout(() => { renderT = null; MC.render(); }, 30); }
function setFx(patch, T) {
  T = tgt(T);
  const c = T.cfg, was = c.bg === 'studio';
  c.bgFx = {...fxOf(c), ...patch, on:true};
  for (const k of ['c1', 'c2']) c.bgFx[k] = hexOr(c.bgFx[k], DEF_FX[k]);
  c.bg = 'studio'; c.preset = '';
  autoTextColors(c, !was);
  T.mark(); T.soon(); T.sync('fx');
}
function setCore(k, v, T) {
  T = tgt(T);
  if (!HEX.test(v)) return;
  T.cfg[k] = v; T.cfg.preset = '';
  T.mark(); T.soon();
}
function setSlot(k, v, T) {
  T = tgt(T);
  if (!HAS_SLOTS || !SLOT_KEYS.includes(k)) return;
  T.cfg[k] = v; T.soon();
  if (T.live) { const s = MC.$('#stDetSlotSum'); if (s) s.textContent = '바꿈'; } else T.sync('slot');
}
function setSlotBorder(p, T) {
  T = tgt(T);
  if (!HAS_SLOTS) return;
  const c = T.cfg, cur = c.slotBorder || {w:0, c:'#ffffff'};
  const nb = {w:p.w != null ? p.w : (cur.w || 2), c:hexOr(p.c, cur.c)};
  if (nb.w > 0) c.slotBorder = nb; else delete c.slotBorder;
  T.soon(); T.sync('slot');
}
function resetSlots(T) { T = tgt(T); const c = T.cfg; SLOT_KEYS.forEach(k => delete c[k]); T.render(); T.sync('slot'); MC.toast('사진 칸을 처음대로 되돌렸어요'); }
function curTxtOf(T, id) { const a = T.cfg.texts, want = id || T.sel; return Array.isArray(a) ? a.find(t => t.id === want) || null : null; }
function addText(T, init) {
  T = tgt(T);
  const c = T.cfg, arr = Array.isArray(c.texts) ? c.texts : (c.texts = []);
  if (arr.length >= MAX_TEXTS) { MC.toast(`글자는 ${MAX_TEXTS}개까지 넣을 수 있어요`); return; }
  const t = sanitizeText({t:'여기에 글자', font:'jua', size:26, c:hexOr(c.titleColor, '#ffffff'), o:'#000000', ow:0, x:0.5, y:0.45 + 0.05 * arr.length, r:0, ...(init || {})});
  arr.push(t); T.sel = t.id;
  T.render(); T.sync('text');
  if (T.live) { const inp = MC.$('#stTxIn'); if (inp && inp.focus) { try { inp.focus(); if (inp.select) inp.select(); } catch (e) {} } }
  return t;
}
function setTxt(patch, keepInput, T, id) {
  T = tgt(T);
  const t = curTxtOf(T, id);
  if (!t) return;
  for (const k in patch) if (patch[k] !== undefined) t[k] = patch[k];
  Object.assign(t, sanitizeText(t), {id:t.id});
  T.soon();
  if (!T.live) { if (!keepInput) T.sync('text'); return t; }
  if (!keepInput) syncTextUI();
  else { const b = MC.$$('#stTxList button').find(x => x.getAttribute && x.getAttribute('aria-pressed') === 'true'); if (b) b.textContent = '✓ ' + (t.t.trim() || '글자'); }
  return t;
}
function dupText(T, id) {
  T = tgt(T);
  const c = T.cfg, t = curTxtOf(T, id);
  if (!t) return;
  if (c.texts.length >= MAX_TEXTS) { MC.toast(`글자는 ${MAX_TEXTS}개까지 넣을 수 있어요`); return; }
  const n = {...t, id:sid(), x:Math.min(1, t.x + 0.04), y:Math.min(1, t.y + 0.03)};
  c.texts.push(n); T.sel = n.id; T.render(); T.sync('text');
  return n;
}
function delText(T, id) {
  T = tgt(T);
  const c = T.cfg, want = id || T.sel;
  if (!Array.isArray(c.texts)) return;
  c.texts = c.texts.filter(t => t.id !== want);
  if (!c.texts.length) delete c.texts;
  T.sel = ''; T.render(); T.sync('text');
}
function pinStickers() {
  const st = MC.state, c = st.cfg, L = layoutOf(c);
  const pins = Array.isArray(c.frameStickers) ? c.frameStickers : [];
  const keep = [];
  let added = 0;
  for (const s of st.stickers) {
    if (s.a && !(MC.ART && MC.ART[s.a])) { keep.push(s); continue; }
    if (pins.length >= MAX_PINS) { keep.push(s); continue; }
    const p = sanitizePin({...s, k:L.k});
    if (p) { pins.push(p); added++; } else keep.push(s);
  }
  if (!added) { MC.toast(st.stickers.length ? '고정할 수 있는 스티커가 없어요' : '스티커 탭에서 먼저 스티커를 붙여 주세요'); return 0; }
  c.frameStickers = pins;
  st.stickers = keep; st.active = -1; st.history = [];
  MC.render(); syncPinUI();
  MC.toast(keep.length ? `스티커 ${added}개를 고정했어요 (${keep.length}개는 고정할 수 없어요)` : `스티커 ${added}개를 프레임에 고정했어요`);
  return added;
}
function unpinStickers() {
  const st = MC.state, c = st.cfg, L = layoutOf(c);
  if (!Array.isArray(c.frameStickers) || !c.frameStickers.length) return;
  for (const p of c.frameStickers) {
    const s = {x:p.x, y:p.y, s:p.s * L.k / (p.k || 1), r:p.r};
    if (p.t === 'text') Object.assign(s, {t:'text', e:p.e, c:p.c}); else if (p.a) s.a = p.a; else s.e = p.e;
    st.stickers.push(s);
  }
  delete c.frameStickers; st.history = [];
  MC.render(); syncPinUI();
  MC.toast('고정을 풀었어요. 이제 스티커 탭에서 옮길 수 있어요');
}
function clearPins() {
  const c = MC.state.cfg;
  if (!c.frameStickers) return;
  if (!window.confirm('고정한 스티커를 모두 지울까요?')) return;
  delete c.frameStickers; MC.render(); syncPinUI(); MC.toast('고정 스티커를 지웠어요');
}

/* ---------------- logo edits ---------------- */
function setLogo(patch, T) {
  T = tgt(T);
  const lg = T.cfg.logo;
  if (!lg) return;
  Object.assign(lg, patch);
  T.soon();
}
function setPos(p, T) {
  T = tgt(T);
  const c = T.cfg;
  if (!c.logo || !POS_IDS.includes(p)) return;
  c.logo.pos = p;
  if (p === 'bc' && c.brandOn) { c.brandOn = false; MC.toast('로고가 맨 아래 작은 글씨 자리에 들어가서 작은 글씨는 껐어요'); }
  T.mark(); T.render(); T.sync('logo');
}
function removeLogo(T) {
  T = tgt(T);
  if (!T.cfg.logo) return;
  delete T.cfg.logo;
  T.render(); T.sync('logo'); T.lists();
  MC.toast('로고를 뺐어요');
}
async function onLogoFile(e, T) {
  const f = e && e.target && e.target.files && e.target.files[0];
  if (e && e.target) e.target.value = '';
  if (!f) return;
  return logoFromFile(f, T);
}
async function logoFromFile(f, T) {
  T = tgt(T);
  if (!f) return;
  if (!/^image\/(png|jpeg)$/.test(f.type)) { MC.toast('PNG나 JPG 파일만 쓸 수 있어요'); return; }
  if (f.size > 20 * 1024 * 1024) { MC.toast('파일이 너무 커요 (20MB까지)'); return; }
  if (!(await MC.requirePro('studio'))) return;
  pro = true;
  let src;
  try { src = await resizeLogo(f); } catch (err) { MC.toast('이미지를 읽지 못했어요'); return; }
  const prev = T.cfg.logo;
  T.cfg.logo = {src, pos:prev ? prev.pos : 'br', size:prev ? prev.size : 0.7, opacity:prev ? prev.opacity : 1};
  T.render(); T.sync('logo');
  MC.toast('로고를 넣었어요');
  return src;
}

/* ---------------- save / rename / delete / file ---------------- */
// js/billing.js: a frame you save yourself uses one purchased frame (₩4,900 / $4.99); without billing it is free.
const frameBill = () => (MC.billing && MC.billing.frames) || null;
function frameFree() { const f = frameBill(); if (!f || typeof f.left !== 'function') return true; try { return f.left() > 0; } catch (e) { return true; } }
async function frameGate() { const f = frameBill(); if (!f || typeof f.need !== 'function') return true; try { return !!(await f.need()); } catch (e) { return false; } }
function frameClaim(id) { const f = frameBill(); if (f && typeof f.claim === 'function') { try { f.claim(id); } catch (e) { /* ignore */ } } }
// synchronous while a frame can be saved (as before); waits for the purchase sheet otherwise
function saveCurrent() {
  if (!frameFree()) return frameGate().then((ok) => { if (ok) saveNow(); });
  saveNow();
}
function saveNow() {
  const inp = MC.$('#stName');
  const c = MC.state.cfg;
  let name = (inp && inp.value || '').trim().slice(0, 30);
  if (!name) name = (String(c.titleText || '').trim() || '내 프레임 ' + (loadFrames().length + 1)).slice(0, 30);
  const {cfg, note} = snapshotCfg();
  if (!cfg) { MC.toast('저장하지 못했어요.'); return; }
  const id = uid();
  if (addFrame({id, name, at:Date.now(), cfg})) {
    frameClaim(id);
    if (inp) inp.value = '';
    MC.toast(note || `"${name}" 프레임을 저장했어요`);
  }
}
// name given → no prompt (js/frametab.js asks in its own dialog). Returns the new name, or false.
function renameFrame(id, newName) {
  const list = loadFrames(), fr = list.find(x => x.id === id);
  if (!fr) return false;
  const n = typeof newName === 'string' ? newName : window.prompt('새 이름을 적어 주세요', fr.name);
  if (n == null) return false;
  const name = n.trim().slice(0, 30);
  if (!name) { MC.toast('이름을 적어 주세요'); return false; }
  fr.name = name;
  if (storeFrames(list)) { refreshLists(); MC.toast('이름을 바꿨어요'); return name; }
  return false;
}
// opts.ask === false: the caller already confirmed.
function deleteFrame(id, opts) {
  const list = loadFrames(), i = list.findIndex(x => x.id === id);
  if (i < 0) return false;
  if (!(opts && opts.ask === false) && !window.confirm(`"${list[i].name}" 프레임을 지울까요?`)) return false;
  const [gone] = list.splice(i, 1);
  if (storeFrames(list)) { refreshLists(); dropImages(overlayIds(gone.cfg)); MC.toast('지웠어요'); return true; }
  return false;
}
function getFrame(id) { return loadFrames().find(x => x.id === id) || null; }
// Overwrite a saved frame (cfg and/or name); frame pictures the old version used and the new one doesn't are cleaned up.
function updateFrame(id, patch) {
  const list = loadFrames(), i = list.findIndex(x => x.id === id);
  if (i < 0 || !patch) return null;
  const old = list[i], next = sanitizeFrame({id, name:patch.name != null ? patch.name : old.name, at:Date.now(), cfg:patch.cfg || old.cfg});
  if (!next) return null;
  list[i] = next;
  if (!storeFrames(list)) return null;
  const keep = new Set(overlayIds(next.cfg));
  dropImages(overlayIds(old.cfg).filter(x => !keep.has(x)));
  refreshLists();
  return next;
}
// Copy with a new id, right after the original. Frame pictures are shared (an image stays while any frame uses it).
function duplicateFrame(id) {
  const fr = getFrame(id);
  if (!fr) return null;
  const list = loadFrames();
  if (list.length >= MAX) { MC.toast(`내 프레임은 ${MAX}개까지 저장돼요. 안 쓰는 프레임을 지운 뒤 다시 해 주세요.`); return null; }
  const base = fr.name.replace(/ \(\d+\)$/, '').slice(0, 25);
  let n = 2;
  while (list.some(x => x.name === `${base} (${n})`)) n++;
  const copy = {id:uid(), name:`${base} (${n})`, at:Date.now(), cfg:clone(fr.cfg)};
  list.splice(list.findIndex(x => x.id === id) + 1, 0, copy);
  if (!storeFrames(list)) return null;
  refreshLists();
  MC.toast('복제했어요');
  return copy;
}
// Draw a frame on any canvas (default: the core's sample photos). opts {scale, images, layout}.
function renderPreview(canvas, cfg, opts) {
  opts = opts || {};
  const c = {...cfg, preset:''};
  if (opts.layout && LAYOUTS.includes(opts.layout)) c.layout = opts.layout;
  if (!LAYOUTS.includes(c.layout)) c.layout = 'strip';
  try { MC.compose(canvas, c, opts.images || [], {scale:opts.scale || 0.2}); } catch (e) { console.warn(e); }
  return canvas;
}
async function importShareCode(code) {
  const r = await readShareCode(code);
  if (r === 'nozip') { MC.toast('이 브라우저에서는 이 코드를 열 수 없어요. 파일로 받아 주세요'); return false; }
  if (!r) { MC.toast('올바른 공유 코드가 아니에요'); return false; }
  return importRaw({name:r.name, cfg:r.cfg}, 'code');
}
function fileName(name) {
  const n = String(name || 'frame').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '').replace(/\s+/g, '_').slice(0, 40) || 'frame';
  return n + '.momentcut-frame.json';
}
async function exportFrame(fr) {
  let name, cfg;
  if (fr) { name = fr.name; cfg = fr.cfg; }
  else {
    const s = snapshotCfg(); cfg = s.cfg;
    const inp = MC.$('#stName');
    name = ((inp && inp.value || '').trim() || String(MC.state.cfg.titleText || '').trim() || '내 프레임').slice(0, 30);
    if (s.note) MC.toast('배경 사진은 파일에 들어가지 않아요');
  }
  if (!cfg) { MC.toast('내보내지 못했어요'); return; }
  cfg = clone(cfg);
  const images = {};
  let lost = 0;
  for (const id of overlayIds(cfg)) {
    const d = await readImageData(id);
    if (d && LOGO_RE.test(d)) images[id] = d;
    else { lost++; for (const L of LAYOUTS) if (cfg.overlay[L] === id) delete cfg.overlay[L]; }
  }
  if (cfg.overlay && !LAYOUTS.some(l => cfg.overlay[l])) delete cfg.overlay;
  const data = {kind:'momentcut-frame', v:2, name, edition:cfg.edition, created:new Date().toISOString(), cfg};
  if (Object.keys(images).length) data.images = images;
  const blob = new Blob([JSON.stringify(data)], {type:'application/json'});
  if (blob.size > MAX_FILE) { MC.toast('파일이 24MB를 넘어요. 그림이나 로고를 더 작은 이미지로 바꿔 주세요.'); return; }
  MC.download(blob, fileName(name));
  if (lost) MC.toast('찾을 수 없는 프레임 그림은 빼고 내보냈어요');
  return data;
}
async function onImportFile(e) {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (f.size > MAX_FILE) { MC.toast('24MB보다 큰 파일은 불러올 수 없어요'); return; }
  let text;
  try { text = await f.text(); } catch (err) { MC.toast('파일을 읽지 못했어요'); return; }
  return importText(text);
}
async function importText(text) {
  let raw;
  try { raw = JSON.parse(text); } catch (err) { MC.toast('Moment Cut 프레임 파일이 아니에요'); return false; }
  if (!raw || raw.kind !== 'momentcut-frame' || !raw.cfg || typeof raw.cfg !== 'object') { MC.toast('Moment Cut 프레임 파일이 아니에요'); return false; }
  return importRaw(raw, 'file');
}
// raw = {name, cfg, images?}; images are copied into IndexedDB under new ids.
async function importRaw(raw, via) {
  const hadLogo = !!raw.cfg.logo, hadOv = !!raw.cfg.overlay;
  const fr = sanitizeFrame({name:raw.name, cfg:raw.cfg});
  if (!fr) { MC.toast('프레임을 읽지 못했어요'); return false; }
  fr.id = uid(); fr.at = Date.now();
  const notes = [];
  if (fr.cfg.logo && !(await decodes(fr.cfg.logo.src))) { delete fr.cfg.logo; notes.push('로고'); }
  else if (hadLogo && !fr.cfg.logo && via === 'file') notes.push('로고');
  if (fr.cfg.overlay) {
    const imgs = raw.images && typeof raw.images === 'object' && !Array.isArray(raw.images) ? raw.images : {};
    const map = {};
    let lost = false;
    for (const L of LAYOUTS) {
      const id = fr.cfg.overlay[L];
      if (!id) continue;
      if (!(id in map)) {
        const d = Object.prototype.hasOwnProperty.call(imgs, id) ? imgs[id] : null;
        if (typeof d === 'string' && d.length <= 12e6 && LOGO_RE.test(d) && await decodes(d)) { map[id] = 'ov_' + uid(); await putImage(map[id], d); }
        else map[id] = null;
      }
      if (map[id]) fr.cfg.overlay[L] = map[id]; else { delete fr.cfg.overlay[L]; lost = true; }
    }
    if (!LAYOUTS.some(l => fr.cfg.overlay[l])) delete fr.cfg.overlay;
    if (lost && via === 'file') notes.push('프레임 그림');
  } else if (hadOv && via === 'file') notes.push('프레임 그림');
  if (!addFrame(fr)) { dropImages(overlayIds(fr.cfg)); return false; }
  MC.toast(notes.length ? `${notes.join('과 ')}을 읽지 못해서 빼고 불러왔어요` : `"${fr.name}" 프레임을 불러왔어요`);
  return fr;
}

/* ---------------- share code (no pictures) ---------------- */
function b64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(s) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}
async function pipe(bytes, Stream, kind) {
  const r = new Response(new Blob([bytes]).stream().pipeThrough(new Stream(kind)));
  return new Uint8Array(await r.arrayBuffer());
}
const canZip = () => typeof CompressionStream === 'function' && typeof DecompressionStream === 'function' && typeof Response === 'function' && typeof Blob === 'function';
async function makeShareCode(fromCfg, fromName) {
  const cfg = fromCfg ? sanitizeCfg(clone(fromCfg)) : snapshotCfg().cfg;
  if (!cfg) return '';
  delete cfg.logo; delete cfg.overlay;
  const inp = fromCfg ? null : MC.$('#stName');
  const name = (String(fromName || '').trim() || (inp && inp.value || '').trim() || String(cfg.titleText || '').trim() || '공유 프레임').slice(0, 30);
  const bytes = new TextEncoder().encode(JSON.stringify({n:name, c:cfg}));
  if (canZip()) { try { return 'MC2.' + b64url(await pipe(bytes, CompressionStream, 'deflate-raw')); } catch (e) {} }
  return 'MC1.' + b64url(bytes);
}
async function readShareCode(code) {
  const s = String(code || '').replace(/\s+/g, '');
  const m = /^MC([12])\.([A-Za-z0-9_-]{8,40000})$/.exec(s);
  if (!m) return null;
  try {
    let bytes = unb64url(m[2]);
    if (m[1] === '2') { if (!canZip()) return 'nozip'; bytes = await pipe(bytes, DecompressionStream, 'deflate-raw'); }
    if (bytes.length > 200000) return null;
    const o = JSON.parse(new TextDecoder().decode(bytes));
    if (!o || typeof o !== 'object' || !o.c || typeof o.c !== 'object') return null;
    return {name:typeof o.n === 'string' ? o.n : '', cfg:o.c};
  } catch (e) { return null; }
}
async function copyShareCode(fr) {
  fr = fr && fr.cfg ? fr : null;
  const code = await makeShareCode(fr && fr.cfg, fr && fr.name);
  if (!code) { MC.toast('코드를 만들지 못했어요'); return ''; }
  const box = fr ? null : MC.$('#stCode');
  if (box) box.value = code;
  const notes = [], src = fr ? fr.cfg : MC.state.cfg;
  if (src.overlay || src.logo) notes.push('그림과 로고는 빠져요');
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(code); MC.toast(['공유 코드를 복사했어요', ...notes].join(' · ')); return code; }
  } catch (e) {}
  if (box && box.select) { try { box.focus(); box.select(); } catch (e) {} }
  if (fr) { try { window.prompt('이 코드를 복사해 주세요', code); } catch (e) {} return code; }
  MC.toast('코드를 길게 눌러 복사해 주세요');
  return code;
}
async function loadShareCode() {
  const box = MC.$('#stCode');
  const code = box ? box.value : '';
  if (!String(code).trim()) { MC.toast('공유 코드를 붙여 넣어 주세요'); return false; }
  const fr = await importShareCode(code);
  if (fr && box) box.value = '';
  return fr;
}

/* ---------------- drag extra texts on #out (only while 만들기 is open) ---------------- */
let tdrag = null;
function ptrOf(e, out) { const r = out.getBoundingClientRect(); return {x:(e.clientX - r.left) / r.width, y:(e.clientY - r.top) / r.height}; }
function hitText(p, cfg) {
  const c = cfg || MC.state.cfg, arr = Array.isArray(c.texts) ? c.texts : [], L = layoutOf(c);
  for (let i = arr.length - 1; i >= 0; i--) {
    const t = arr[i];
    if (!t.t || !t.t.trim()) continue;
    const m = textMetrics(t, L, null), a = -t.r * Math.PI / 180;
    const dx = (p.x - t.x) * L.W, dy = (p.y - t.y) * L.H, lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
    if (Math.abs(lx) < m.w / 2 + 8 * L.k && Math.abs(ly) < m.px * 0.62) return t;
  }
  return null;
}
function bindDrag() {
  const out = MC.$('#out');
  if (!out || !out.addEventListener) return;
  out.addEventListener('pointerdown', e => {
    if (!makeOpen()) return;
    const p = ptrOf(e, out), t = hitText(p);
    if (!t) { if (selTxt) { selTxt = ''; syncTextUI(); } return; }   // let the core handle stickers
    e.stopImmediatePropagation(); e.preventDefault();
    selTxt = t.id; tdrag = {id:t.id, dx:p.x - t.x, dy:p.y - t.y};
    try { out.setPointerCapture(e.pointerId); } catch (err) {}
    const det = MC.$('#stDetTx'); if (det) det.open = true;
    syncTextUI(); MC.render();
  }, true);
  out.addEventListener('pointermove', e => {
    if (!tdrag) return;
    e.stopImmediatePropagation();
    const t = curTxt();
    if (!t || t.id !== tdrag.id) { tdrag = null; return; }
    const p = ptrOf(e, out);
    t.x = clamp(p.x - tdrag.dx, 0, 1, t.x); t.y = clamp(p.y - tdrag.dy, 0, 1, t.y);
    setVal('stTxX', Math.round(t.x * 100)); setVal('stTxY', Math.round(t.y * 100));
    renderSoon();
  }, true);
  const end = e => { if (!tdrag) return; e.stopImmediatePropagation(); tdrag = null; syncTextUI(); };
  out.addEventListener('pointerup', end, true);
  out.addEventListener('pointercancel', end, true);
}

/* keep studio fields when a preset tile is tapped (core applyPreset rebuilds cfg without unknown keys) */
function guardPresetTiles(sel) {
  const box = MC.$(sel);
  if (!box || !box.addEventListener) return;
  let held = null;
  box.addEventListener('click', () => {
    const c = MC.state.cfg;
    held = {};
    for (const k of STUDIO_KEYS) if (c[k] !== undefined) held[k] = c[k];
  }, true);
  box.addEventListener('click', () => {
    if (held) {
      const c = MC.state.cfg;
      let changed = false;
      for (const k in held) if (c[k] === undefined) { c[k] = held[k]; changed = true; }
      if (changed) MC.render();
    }
    held = null; refreshLists(); syncAll();
  });
}
// The core's setBg() picks text colours from the plain colour; for 'studio' use the drawn colours.
function guardBgTiles() {
  const box = MC.$('#bgs');
  if (!box || !box.addEventListener) return;
  box.addEventListener('click', () => {
    const c = MC.state.cfg;
    if (c.bg === 'studio') { c.bgFx = {...fxOf(c), on:true}; autoTextColors(c, true); MC.markAll(); MC.render(); }
    syncFxUI();
  });
}

MC.hooks.onShow.push(id => {
  if (id === 's-frame' || id === 's-edit') checkPro().then(() => { refreshLists(); syncAll(); });
});
MC.hooks.onEditor.push(() => { syncAll(); refreshLists(); syncFtLinks(); });

MC.onReady(() => {
  installBg();
  try { const a = MC.getLayout('strip'), b = MC.getLayout('strip', {slotGap:0}); HAS_SLOTS = !!(b && b.slots && Math.abs(b.slots[1].y - a.slots[1].y) > 1); } catch (e) { HAS_SLOTS = false; }
  ready = true;
  // The core loads the saved cfg before modules can add the 'studio' background, so it may have swapped it out.
  const c = MC.state.cfg;
  if (c.bgFx && c.bgFx.on && c.bg !== 'studio') { c.bg = 'studio'; try { MC.savePrefs(); } catch (e) {} }
  const st = document.createElement('style');
  st.textContent = CSS;
  (document.head || document.body).appendChild(st);
  buildEditorTabs();
  buildFrameRow();
  built = true;
  syncFtLinks();
  guardPresetTiles('#presets');
  guardPresetTiles('#prePresets');
  guardBgTiles();
  bindDrag();
  const tb = MC.$('#tabs');   // leaving 만들기 through a core tab: drop the text selection box
  if (tb && tb.addEventListener) tb.addEventListener('click', () => { if (selTxt && !makeOpen()) renderSoon(); });
  ['#preLayoutSeg', '#layoutSeg'].forEach(sel => {
    const s = MC.$(sel);
    if (s && s.addEventListener) s.addEventListener('click', () => setTimeout(() => { refreshLists(); syncAll(); }, 0));
  });
  checkPro().then(() => { refreshLists(); syncAll(); });
});

// internals for tests
MC._studio = {sanitizeCfg, sanitizeFrame, logoBox, loadFrames, addFrame, applyFrame, importText, exportFrame, saveCurrent, KEY, frameGate, frameClaim,
  resizeLogo,   // js/eventkit.js: same logo downscale (≤512 px, PNG keeps transparency) for 행사 맞춤
  makeTemplate, onOverlayFile, removeOverlay, setOverlayPos, setFx, setSlot, setSlotBorder, addText, setTxt, hitText, pinStickers, unpinStickers,
  makeShareCode, readShareCode, copyShareCode, loadShareCode, getOverlay, putImage, readImageData, inUse, deleteFrame,
  caps:() => ({layer:HAS_LAYER, slots:HAS_SLOTS}), select:id => { selTxt = id; },
  setPro:v => { pro = v; },
  // for js/frametab.js (frame studio): edit ops take a target {cfg, render, soon, mark, sync, lists, sel}
  ops:{overlayFromFile, removeOverlay, setOverlayPos, plainFrame, downloadTemplate, setFx, setCore, setSlot, setSlotBorder, resetSlots,
    addText, setTxt, dupText, delText, setLogo, setPos, removeLogo, logoFromFile},
  LIVE, sanitizeText, sanitizePin, fxOf, sig, overlayIds, dropImages, textMetrics, renderPreview, importRaw, importShareCode,
  getFrame, updateFrame, renameFrame, duplicateFrame, storeFrames, uid,
  onRedraw:fn => { redrawFns.add(fn); return () => redrawFns.delete(fn); },
  onChange:fn => { changeFns.add(fn); return () => changeFns.delete(fn); },
  consts:{MAX, MAX_TEXTS, MAX_PINS, LAYOUTS, LAY_NAME, POS, FX_MODES, DEF_FX, SLOT_KEYS, STUDIO_KEYS, EMOJI_FONT},
  baseGap:lay => baseGap(lay), syncFtLinks,
  // for js/shell.js (설정 > 데이터): remove every saved frame and its frame pictures, without asking (the caller confirms)
  clearFrames:() => { const list = loadFrames(); if (!storeFrames([])) return false; refreshLists(); dropImages(list.flatMap(fr => overlayIds(fr.cfg))); return list.length; },
  count:() => loadFrames().length};
})();

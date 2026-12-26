/* Moment Cut · 프레임 만들기 (frame studio)
 * - editor tab "내 프레임": logo (paid: 'studio'), save/apply/rename/delete my frames,
 *   export/import a frame as .momentcut-frame.json
 * - "내 프레임" tiles on the frame-pick screen (s-frame)
 * Storage: localStorage 'momentcut:myframes' (array, newest first, max 20).
 * Logo lives in state.cfg.logo = {src: dataURL, pos: 'bc'|'bl'|'br'|'tc', size: 0.3..1, opacity: 0.2..1}.
 * Applying a saved frame keeps the current layout (세로/가로/사각형), like the built-in presets do.
 */
(() => {
'use strict';
const MC = window.MC;
if (!MC) return;

const KEY = 'momentcut:myframes', MAX = 20, MAX_FILE = 2 * 1024 * 1024, LOGO_MAX = 512;
const POS = [{id:'bc',name:'아래 가운데'},{id:'bl',name:'아래 왼쪽'},{id:'br',name:'아래 오른쪽'},{id:'tc',name:'위 가운데'}];
const POS_IDS = POS.map(p => p.id);
const LOGO_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const LAYOUTS = ['strip', 'wide', 'square'];
const TXT_LIM = {titleText:22, message:28, brandText:30};

let pro = null;            // null = unknown, then the result of MC.entitled('studio')
let built = false;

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
  }, 40);
}

/* ---------------- logo drawing (compose hook) ---------------- */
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
  const TFS = MC.TITLE_FONTS || [];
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
  const f = L.footer, k = L.k, W = L.W, m = L.slots[0].x, pad = 8 * k;
  if (pos === 'tc') {
    const top = L.slots[0].y;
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
MC.hooks.compose.push((ctx, L, cfg) => drawLogo(ctx, L, cfg));

/* ---------------- helpers ---------------- */
function clamp(v, a, b, d) { return Number.isFinite(v) ? Math.min(b, Math.max(a, v)) : d; }
function clone(o) { return JSON.parse(JSON.stringify(o)); }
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

/* ---------------- validation ---------------- */
function sanitizeLogo(l) {
  if (!l || typeof l !== 'object' || typeof l.src !== 'string') return undefined;
  if (l.src.length > 2.8e6 || !LOGO_RE.test(l.src)) return undefined;
  return {src:l.src, pos:POS_IDS.includes(l.pos) ? l.pos : 'br', size:clamp(+l.size, 0.3, 1, 0.7), opacity:clamp(+l.opacity, 0.2, 1, 1)};
}
// Rebuild a cfg from a trusted base: only known keys with the right type, known ids, hex colours.
function sanitizeCfg(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const ed = raw.edition === 'ny' ? 'ny' : 'xmas';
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
  for (const k of Object.keys(out)) if (/Color$/.test(k) && !/^#[0-9a-f]{6}$/i.test(out[k])) out[k] = base[k];
  const okEd = x => !x.ed || x.ed === ed;
  if (!LAYOUTS.includes(out.layout)) out.layout = 'strip';
  if (out.bg === 'image') out.bg = 'custom';   // the background photo itself is never stored
  if (!(MC.BGS || []).some(b => b.id === out.bg && okEd(b) && !b.hidden)) out.bg = base.bg;
  if (out.preset && !(MC.PRESETS || []).some(p => p.id === out.preset)) out.preset = '';
  if (!(MC.TITLE_FONTS || []).some(t => t.id === out.titleFont)) out.titleFont = base.titleFont;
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
  const lg = sanitizeLogo(raw.logo);
  if (lg) out.logo = lg; else delete out.logo;
  return out;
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
  try { localStorage.setItem(KEY, JSON.stringify(a)); return true; }
  catch (e) {
    MC.toast(isQuota(e) ? '저장 공간이 부족해요. 안 쓰는 프레임을 지운 뒤 다시 해 주세요.' : '저장하지 못했어요.');
    return false;
  }
}
function addFrame(fr) {
  const list = loadFrames();
  if (list.length >= MAX) {
    if (!window.confirm(`내 프레임은 ${MAX}개까지 저장돼요. 가장 오래된 "${list[list.length - 1].name}" 프레임을 지우고 저장할까요?`)) return false;
    list.pop();
  }
  list.unshift(fr);
  if (!storeFrames(list)) return false;
  refreshLists();
  return true;
}
function snapshotCfg() {
  const c = clone(MC.state.cfg);
  let note = '';
  if (c.bg === 'image') { c.bg = 'custom'; note = '배경 사진은 저장되지 않아서 단색 배경으로 저장했어요.'; }
  return {cfg:sanitizeCfg(c), note};
}
// signature to mark the saved frame that matches the current design (layout/preset ignored)
function sig(cfg) {
  if (!cfg) return '';
  const c = {...cfg}; delete c.layout; delete c.preset;
  if (c.logo) c.logo = {...c.logo, src:c.logo.src.length + ':' + c.logo.src.slice(-48)};
  if (c.bg === 'image') c.bg = 'custom';
  try { return JSON.stringify(Object.keys(c).sort().map(k => [k, c[k]])); } catch (e) { return ''; }
}

/* ---------------- apply ---------------- */
async function applyFrame(fr) {
  const st = MC.state;
  const cfg = clone(fr.cfg);
  if (cfg.logo) {
    const ok = await MC.requirePro('studio');
    if (ok) pro = true; else { delete cfg.logo; MC.toast('로고 없이 프레임을 적용했어요'); }
  }
  const scr = curScreen(), layout = st.cfg.layout;
  if (cfg.edition !== st.edition) {
    if (scr === 's-edit' && st.stickers.length && !window.confirm('이 프레임은 다른 에디션이라 붙인 스티커가 사라져요. 적용할까요?')) return;
    MC.setEdition(cfg.edition);        // this shows s-intro; we go back below
  }
  st.cfg = {...cfg, layout, preset:''};
  if (curScreen() !== scr && scr === 's-edit') MC.goEditor();
  else if (curScreen() !== scr && scr === 's-frame') MC.goFrame();
  else { MC.markAll(); MC.buildTiles(); MC.render(); }
  refreshLists();
  syncLogoUI();
  MC.toast(`"${fr.name}" 프레임을 적용했어요`);
}

/* ---------------- logo upload ---------------- */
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
    setTimeout(() => fin(false), 5000);
    im.src = src;
  });
}

/* ---------------- UI ---------------- */
const CSS = `
.st-pro{font-size:11px;background:var(--gold);color:#2a1d00;border-radius:6px;padding:1px 6px;margin-left:6px;vertical-align:2px}
.st-btns{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:4px}
.st-btns > *{flex:1 1 auto}
.st-sm{font-size:13px !important;padding:6px 9px !important;border-radius:9px !important}
.st-sm:disabled{opacity:.45;cursor:default}
.st-file{position:relative;overflow:hidden;cursor:pointer}
.st-file input{position:absolute;inset:0;opacity:0;width:100%;cursor:pointer}
.st-range{display:flex;align-items:center;gap:10px;font-size:14px;color:var(--muted);margin-top:10px}
.st-range span{width:46px;flex:none}
.st-range input{flex:1;accent-color:var(--gold)}
.st-save{display:flex;gap:8px;margin-bottom:6px}
.st-save input{flex:1;min-width:0}
.st-save button{flex:none;padding:9px 16px !important;font-size:15px !important}
.st-row{display:flex;align-items:center;gap:10px;padding:8px;border:1px solid var(--line);border-radius:12px;background:rgba(255,255,255,.04);margin-top:8px}
.st-row.on{border-color:var(--gold);background:rgba(242,193,78,.1)}
.st-row canvas{height:64px;width:auto;max-width:96px;border-radius:4px;flex:none}
.st-row .nm{flex:1;min-width:0;font-size:14px;line-height:1.35;overflow:hidden}
.st-row .nm b{display:block;font-weight:normal;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.st-row .nm small{color:var(--muted);font-size:12px}
.st-row .bt{display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end;max-width:180px}
.st-empty{font-size:13px;color:var(--muted);padding:10px 2px}
#stPreMine[hidden],#stLogoOpts[hidden]{display:none}
#stPreMine .tiles button{position:relative}
#stPreMine .st-badge{position:absolute;top:4px;right:4px;font-size:10px;background:var(--gold);color:#2a1d00;border-radius:5px;padding:0 4px}
`;

function edLabel(ed) { return ed === 'ny' ? '설날' : '크리스마스'; }
function tileCanvas(fr, scale) {
  const c = document.createElement('canvas');
  try { MC.compose(c, {...fr.cfg, layout:MC.state.cfg.layout, preset:''}, [], {scale}); } catch (e) { console.warn(e); }
  return c;
}

function buildEditorTab() {
  const tabs = MC.$('#tabs'), body = MC.$('#s-edit .tabbody');
  if (!tabs || !body) return;
  const btn = h('button', {'data-t':'mine', text:'내 프레임'});
  btn.onclick = () => {   // same switching as the core tabs
    MC.$$('#tabs button').forEach(x => x.classList.toggle('on', x === btn));
    MC.$$('#s-edit .tab').forEach(t => t.classList.toggle('on', t.dataset.t === 'mine'));
    syncLogoUI(); refreshLists();
  };
  tabs.appendChild(btn);

  const posChips = h('div', {class:'chips', id:'stPosChips'});
  POS.forEach(p => posChips.appendChild(h('button', {'data-v':p.id, text:p.name, onclick:() => setPos(p.id)})));
  const size = h('input', {type:'range', id:'stSize', min:'30', max:'100', step:'5', value:'70', 'aria-label':'로고 크기'});
  const opac = h('input', {type:'range', id:'stOpac', min:'20', max:'100', step:'5', value:'100', 'aria-label':'로고 투명도'});
  size.oninput = () => setLogo({size:+size.value / 100});
  opac.oninput = () => setLogo({opacity:+opac.value / 100});
  const logoFile = h('input', {type:'file', accept:'image/png,image/jpeg', id:'stLogoFile', 'aria-label':'로고 파일 고르기'});
  logoFile.onchange = onLogoFile;
  const nameIn = h('input', {type:'text', id:'stName', maxlength:'30', placeholder:'프레임 이름 (예: 우리 교회 송년회)'});
  nameIn.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); saveCurrent(); } };
  const impFile = h('input', {type:'file', accept:'.json,application/json', id:'stImport', 'aria-label':'프레임 파일 고르기'});
  impFile.onchange = onImportFile;
  const logoTitle = h('h3', null, '로고 넣기', h('span', {class:'st-pro', text:'PRO'}));

  const panel = h('div', {class:'tab', 'data-t':'mine'},
    h('section', null,
      logoTitle,
      h('div', {class:'st-btns'},
        h('label', {class:'secondary st-sm st-file'}, '로고 파일 고르기', logoFile),
        h('button', {class:'secondary st-sm', id:'stLogoDel', text:'로고 빼기', onclick:removeLogo})),
      h('div', {class:'small', text:'PNG나 JPG를 올려 주세요. 배경이 투명한 PNG가 가장 깔끔해요.'}),
      h('div', {id:'stLogoOpts', hidden:true},
        h('h3', {text:'로고 위치', style:'margin-top:12px'}), posChips,
        h('label', {class:'st-range'}, h('span', {text:'크기'}), size),
        h('label', {class:'st-range'}, h('span', {text:'투명도'}), opac),
        h('div', {class:'small', id:'stPosNote'}))),
    h('section', null,
      h('h3', {text:'내 프레임으로 저장'}),
      h('div', {class:'st-save'}, nameIn, h('button', {class:'primary green', id:'stSave', text:'저장', onclick:saveCurrent})),
      h('div', {class:'small', text:'지금 꾸민 프레임(배경·장식·글자·로고)을 저장해요. 사진과 스티커는 저장되지 않아요.'}),
      h('div', {id:'stList'}),
      h('div', {class:'small', text:'적용해도 모양(세로·가로·사각형)은 지금 고른 그대로예요.'})),
    h('section', null,
      h('h3', {text:'다른 기기로 옮기기'}),
      h('div', {class:'st-btns'},
        h('button', {class:'secondary st-sm', id:'stExport', text:'파일로 내보내기', onclick:() => exportFrame(null)}),
        h('label', {class:'secondary st-sm st-file'}, '파일에서 불러오기', impFile)),
      h('div', {class:'small', text:'내보낸 .momentcut-frame.json 파일을 다른 기기에서 불러오면 같은 프레임을 쓸 수 있어요.'})));
  body.appendChild(panel);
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
      if (fr.cfg.logo) b.appendChild(h('span', {class:'st-badge', text:'로고'}));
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
      row.appendChild(h('div', {class:'nm'}, h('b', {text:fr.name}), h('small', {text:edLabel(fr.cfg.edition) + (fr.cfg.logo ? ' · 로고' : '')})));
      row.appendChild(h('div', {class:'bt'},
        h('button', {class:'secondary st-sm', text:'적용', onclick:() => applyFrame(fr)}),
        h('button', {class:'secondary st-sm', text:'이름 바꾸기', onclick:() => renameFrame(fr.id)}),
        h('button', {class:'secondary st-sm', text:'내보내기', onclick:() => exportFrame(fr)}),
        h('button', {class:'secondary st-sm', text:'삭제', onclick:() => deleteFrame(fr.id)})));
      ul.appendChild(row);
    });
  }
}

function syncLogoUI() {
  if (!built) return;
  const lg = MC.state.cfg.logo, opts = MC.$('#stLogoOpts'), del = MC.$('#stLogoDel');
  if (opts) opts.hidden = !lg;
  if (del) del.disabled = !lg;
  if (!lg) return;
  MC.$$('#stPosChips button').forEach(b => b.classList.toggle('on', b.dataset.v === lg.pos));
  const s = MC.$('#stSize'), o = MC.$('#stOpac');
  if (s) s.value = String(Math.round(clamp(+lg.size, 0.3, 1, 0.7) * 100));
  if (o) o.value = String(Math.round(clamp(+lg.opacity, 0.2, 1, 1) * 100));
  const note = MC.$('#stPosNote');
  if (note) {
    const strip = MC.state.cfg.layout === 'strip';
    note.textContent = pro === false ? '구독하면 프레임에 로고가 보여요.'
      : lg.pos === 'bc' ? '제목과 문구 아래, 맨 아래 작은 글씨 자리에 들어가요.' + (strip ? ' 세로 프레임에서는 작게 보여요.' : '')
      : lg.pos === 'tc' ? '맨 위 여백에 들어가요. 크게 하면 첫 사진에 살짝 겹쳐요.'
      : '제목 옆 빈 자리에 들어가서 글자를 가리지 않아요.';
  }
}

let renderT = null;
function renderSoon() { if (renderT) return; renderT = setTimeout(() => { renderT = null; MC.render(); }, 30); }
function setLogo(patch) {
  const lg = MC.state.cfg.logo;
  if (!lg) return;
  Object.assign(lg, patch);
  renderSoon();
}
function setPos(p) {
  const c = MC.state.cfg;
  if (!c.logo) return;
  c.logo.pos = p;
  if (p === 'bc' && c.brandOn) { c.brandOn = false; MC.toast('로고가 맨 아래 작은 글씨 자리에 들어가서 작은 글씨는 껐어요'); }
  MC.markAll(); MC.render(); syncLogoUI();
}
function removeLogo() {
  if (!MC.state.cfg.logo) return;
  delete MC.state.cfg.logo;
  MC.render(); syncLogoUI(); refreshLists();
  MC.toast('로고를 뺐어요');
}
async function onLogoFile(e) {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (!/^image\/(png|jpeg)$/.test(f.type)) { MC.toast('PNG나 JPG 파일만 쓸 수 있어요'); return; }
  if (f.size > 20 * 1024 * 1024) { MC.toast('파일이 너무 커요 (20MB까지)'); return; }
  if (!(await MC.requirePro('studio'))) return;
  pro = true;
  let src;
  try { src = await resizeLogo(f); } catch (err) { MC.toast('이미지를 읽지 못했어요'); return; }
  const prev = MC.state.cfg.logo;
  MC.state.cfg.logo = {src, pos:prev ? prev.pos : 'br', size:prev ? prev.size : 0.7, opacity:prev ? prev.opacity : 1};
  MC.render(); syncLogoUI();
  MC.toast('로고를 넣었어요');
}

function saveCurrent() {
  const inp = MC.$('#stName');
  const c = MC.state.cfg;
  let name = (inp && inp.value || '').trim().slice(0, 30);
  if (!name) name = (String(c.titleText || '').trim() || '내 프레임 ' + (loadFrames().length + 1)).slice(0, 30);
  const {cfg, note} = snapshotCfg();
  if (!cfg) { MC.toast('저장하지 못했어요.'); return; }
  if (addFrame({id:uid(), name, at:Date.now(), cfg})) {
    if (inp) inp.value = '';
    MC.toast(note || `"${name}" 프레임을 저장했어요`);
  }
}
function renameFrame(id) {
  const list = loadFrames(), fr = list.find(x => x.id === id);
  if (!fr) return;
  const n = window.prompt('새 이름을 적어 주세요', fr.name);
  if (n == null) return;
  const name = n.trim().slice(0, 30);
  if (!name) { MC.toast('이름을 적어 주세요'); return; }
  fr.name = name;
  if (storeFrames(list)) { refreshLists(); MC.toast('이름을 바꿨어요'); }
}
function deleteFrame(id) {
  const list = loadFrames(), i = list.findIndex(x => x.id === id);
  if (i < 0) return;
  if (!window.confirm(`"${list[i].name}" 프레임을 지울까요?`)) return;
  list.splice(i, 1);
  if (storeFrames(list)) { refreshLists(); MC.toast('지웠어요'); }
}
function fileName(name) {
  const n = String(name || 'frame').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '').replace(/\s+/g, '_').slice(0, 40) || 'frame';
  return n + '.momentcut-frame.json';
}
function exportFrame(fr) {
  let name, cfg;
  if (fr) { name = fr.name; cfg = fr.cfg; }
  else {
    const s = snapshotCfg(); cfg = s.cfg;
    const inp = MC.$('#stName');
    name = ((inp && inp.value || '').trim() || String(MC.state.cfg.titleText || '').trim() || '내 프레임').slice(0, 30);
    if (s.note) MC.toast('배경 사진은 파일에 들어가지 않아요');
  }
  if (!cfg) { MC.toast('내보내지 못했어요'); return; }
  const data = {kind:'momentcut-frame', v:1, name, edition:cfg.edition, created:new Date().toISOString(), cfg};
  const blob = new Blob([JSON.stringify(data)], {type:'application/json'});
  if (blob.size > MAX_FILE) { MC.toast('파일이 2MB를 넘어요. 로고를 더 작은 이미지로 바꿔 주세요.'); return; }
  MC.download(blob, fileName(name));
  return data;
}
async function onImportFile(e) {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (f.size > MAX_FILE) { MC.toast('2MB보다 큰 파일은 불러올 수 없어요'); return; }
  let text;
  try { text = await f.text(); } catch (err) { MC.toast('파일을 읽지 못했어요'); return; }
  return importText(text);
}
async function importText(text) {
  let raw;
  try { raw = JSON.parse(text); } catch (err) { MC.toast('Moment Cut 프레임 파일이 아니에요'); return false; }
  if (!raw || raw.kind !== 'momentcut-frame' || !raw.cfg || typeof raw.cfg !== 'object') { MC.toast('Moment Cut 프레임 파일이 아니에요'); return false; }
  const hadLogo = !!raw.cfg.logo;
  const fr = sanitizeFrame({name:raw.name, cfg:raw.cfg});
  if (!fr) { MC.toast('프레임을 읽지 못했어요'); return false; }
  fr.id = uid(); fr.at = Date.now();
  let msg = `"${fr.name}" 프레임을 불러왔어요`;
  if (fr.cfg.logo && !(await decodes(fr.cfg.logo.src))) { delete fr.cfg.logo; msg = '로고 이미지를 읽지 못해서 로고 없이 불러왔어요'; }
  else if (hadLogo && !fr.cfg.logo) msg = '로고가 이미지 파일이 아니어서 로고 없이 불러왔어요';
  if (!addFrame(fr)) return false;
  MC.toast(msg);
  return fr;
}

/* keep the logo when a preset tile is tapped (core applyPreset rebuilds cfg without unknown keys) */
function guardPresetTiles(sel) {
  const box = MC.$(sel);
  if (!box || !box.addEventListener) return;
  let held = null;
  box.addEventListener('click', () => { held = MC.state.cfg.logo || null; }, true);
  box.addEventListener('click', () => {
    if (held && !MC.state.cfg.logo) { MC.state.cfg.logo = held; MC.render(); }
    held = null; refreshLists(); syncLogoUI();
  });
}

MC.hooks.onShow.push(id => {
  if (id === 's-frame' || id === 's-edit') checkPro().then(() => { refreshLists(); syncLogoUI(); });
});
MC.hooks.onEditor.push(() => { syncLogoUI(); refreshLists(); });

MC.onReady(() => {
  const st = document.createElement('style');
  st.textContent = CSS;
  (document.head || document.body).appendChild(st);
  buildEditorTab();
  buildFrameRow();
  built = true;
  guardPresetTiles('#presets');
  guardPresetTiles('#prePresets');
  ['#preLayoutSeg', '#layoutSeg'].forEach(sel => {
    const s = MC.$(sel);
    if (s && s.addEventListener) s.addEventListener('click', () => setTimeout(() => { refreshLists(); syncLogoUI(); }, 0));
  });
  checkPro().then(() => { refreshLists(); syncLogoUI(); });
});

// internals for tests
MC._studio = {sanitizeCfg, sanitizeFrame, logoBox, loadFrames, addFrame, applyFrame, importText, exportFrame, saveCurrent, KEY,
  setPro:v => { pro = v; }};
})();

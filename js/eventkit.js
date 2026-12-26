// Moment Cut · 행사 맞춤 (event kit): branded frames for weddings, churches, company events, birthdays and clubs,
// and a 행사 앨범 that gathers every 4-cut taken at the event.
//
// 1. 행사 맞춤 (screen s-eventkit; home card + 설정 entry): pick the event type, name, date, a short phrase, optional
//    hashtag / initials / logo and two colours. It builds one 내 프레임 entry (js/studio.js) with a studio background
//    (bgFx), slot styling, the logo, the texts, and a drawn frame picture per layout (세로/가로/사각형) stored through
//    MC._studio.putImage — so the same frame works in all three shapes. Optionally it applies the frame and opens
//    행사 모드 (js/event.js) with "지금 프레임으로 고정" ticked.
// 2. 행사 앨범 (screen s-evalbum): while an event is collecting, every finished 4-cut on this device (and every photo
//    guests send to the 손님 갤러리, js/gallery.js) is stored in MC.library under owner 'ev:<eventId>' — so it never
//    mixes with the normal 갤러리 and is kept in 행사 모드 too. Grid, viewer, slideshow, one ZIP of everything.
//    Online album (only when js/backend-config.js is configured and the host is signed in with a real account): the
//    host uploads the photos to the Worker (server/src/album.js); guests open index.html?album=<id> (screen s-album)
//    from a QR / link and save one photo or a ZIP. Without the backend the online part is hidden behind a calm line.
//
// API: MC.eventkit = { open(), openAlbum(id), events(), active(), zip(files) → Blob, _t }
(() => {
'use strict';
  const tt = (s) => (window.MC && typeof window.MC.t === 'function' ? window.MC.t(s) : s);   // English UI (js/i18n.js)
const MC = window.MC;
if (!MC || !MC.hooks) return;

const KEY = 'momentcut:eventkit', MAX_EVENTS = 20;
const ALBUM_RE = /^[A-Za-z0-9_-]{22}$/;
const UPLOAD_MAX = 600 * 1024;
const LAYOUTS = [['strip', '세로'], ['wide', '가로'], ['square', '사각형']];
// 단체 모드 (core): a generated frame gets a frame picture for every layout, 6컷 and 9컷 included
const FRAME_LAYOUTS = Array.isArray(MC.LAYOUTS) && MC.LAYOUTS.length ? MC.LAYOUTS.map((l) => l.id) : LAYOUTS.map((l) => l[0]);
const nPhotos = () => { try { return typeof MC.photoCount === 'function' ? MC.photoCount() : 4; } catch (e) { return 4; } };
// wizard previews: the three 4컷 shapes, plus the current 6컷/9컷 shape when that is what is being shot
function previewLayouts() {
  const cur = MC.state && MC.state.cfg && MC.state.cfg.layout;
  if (nPhotos() === 4 || !cur || LAYOUTS.some((l) => l[0] === cur) || !FRAME_LAYOUTS.includes(cur)) return LAYOUTS;
  let name = cur; try { name = MC.layoutName(cur); } catch (e) { /* ignore */ }
  return LAYOUTS.concat([[cur, name]]);
}
const TYPES = [
  { id: 'wedding', name: '결혼식', icon: '💍', bg: '#f8f3e9', accent: '#a9843a', font: 'serif',
    ph: '민지 ♥ 준호', phrases: ['오래오래 행복하게', '두 사람의 첫 페이지', '함께라서 좋은 날'],
    swatches: [['#f8f3e9', '#a9843a'], ['#ffffff', '#8c7a5b'], ['#f3ecef', '#9b5a6c'], ['#1f2a44', '#d9b873']] },
  { id: 'church', name: '교회', icon: '⛪', bg: '#f7f5ef', accent: '#4a5f8f', font: 'myeongjo',
    ph: '청년부 겨울 수련회', phrases: ['감사와 기쁨으로', '함께 예배하는 기쁨', '사랑으로 하나 되어'],
    swatches: [['#f7f5ef', '#4a5f8f'], ['#fbf8f1', '#7a6a3c'], ['#eef3f0', '#3f6b57'], ['#20264a', '#e7d9a8']] },
  { id: 'company', name: '회사 행사', icon: '🏢', bg: '#ffffff', accent: '#1f4ea8', font: 'myeongjo',
    ph: '2027 신년회', phrases: ['함께 만든 한 해', '다음 목표를 향해', '우리 팀 최고'],
    swatches: [['#ffffff', '#1f4ea8'], ['#f4f5f7', '#111827'], ['#ffffff', '#c8202f'], ['#0f172a', '#38bdf8']] },
  { id: 'birthday', name: '생일 파티', icon: '🎂', bg: '#fff0f4', accent: '#d0457a', font: 'gaegu',
    ph: '지우의 열 번째 생일', phrases: ['생일 축하해요', '오늘의 주인공', '행복한 하루'],
    swatches: [['#fff0f4', '#d0457a'], ['#fff8e6', '#e0782a'], ['#eef6ff', '#4b6fd6'], ['#2a1840', '#ffb3d1']] },
  { id: 'club', name: '동아리', icon: '🎯', bg: '#eef5ff', accent: '#2a6f9e', font: 'jua',
    ph: '사진 동아리 정기전', phrases: ['우리 동아리 파이팅', '함께라서 즐거운 날', '오늘을 기억해요'],
    swatches: [['#eef5ff', '#2a6f9e'], ['#f1fbf4', '#2a7a5a'], ['#fff6e8', '#c0581f'], ['#151a3a', '#f2c14e']] },
  { id: 'other', name: '기타', icon: '✨', bg: '#1c2147', accent: '#f2c14e', font: 'serif',
    ph: '우리들의 모임', phrases: ['오늘을 기억해요', '함께한 순간', '반가운 얼굴들'],
    swatches: [['#1c2147', '#f2c14e'], ['#ffffff', '#5a2558'], ['#f7f1e6', '#c0283a'], ['#0b1230', '#8fd3ff']] }
];
const typeOf = (id) => TYPES.find((t) => t.id === id) || TYPES[TYPES.length - 1];
const SLOT_STYLE = {
  wedding: { slotRadius: 6, slotBorder: { w: 2, c: null }, slotShadow: 0.25 },
  church: { slotRadius: 14, slotShadow: 0.35 },
  company: { slotRadius: 0, slotShadow: 0 },
  birthday: { slotRadius: 18, slotBorder: { w: 3, c: '#ffffff' }, slotShadow: 0.3 },
  club: { slotRadius: 4, slotBorder: { w: 2, c: null }, slotShadow: 0.2 },
  other: { slotRadius: 8, slotShadow: 0.3 }
};

/* ================= small helpers ================= */
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  if (props) for (const k in props) {
    const v = props[k];
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'hidden') e.hidden = true;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  return e;
}
const $ = (s, r) => (r || document).querySelector(s);
const toast = (t) => { try { MC.toast(t); } catch (e) { /* not ready */ } };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const qs = () => { try { return new URLSearchParams(location.search); } catch (e) { return new URLSearchParams(''); } };
const HEX = /^#[0-9a-f]{6}$/i;
const hexOr = (v, d) => (typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : d);
const rgb = (hx) => { const n = parseInt(String(hx).slice(1), 16) || 0; return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const toHex = (a) => '#' + a.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
const mix = (a, b, t) => { const A = rgb(a), B = rgb(b); return toHex(A.map((v, i) => v + (B[i] - v) * t)); };
const rgba = (hx, al) => { const [r, g, b] = rgb(hx); return `rgba(${r},${g},${b},${al})`; };
const lum = (hx) => { const [r, g, b] = rgb(hx); return (0.299 * r + 0.587 * g + 0.114 * b) / 255; };
const clean = (v, n) => (typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n) : '');
const reduceMotion = () => { try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; } };
const lib = () => (MC.library && MC.library.available ? MC.library : null);
const B = () => MC.backend || null;
const online = () => !!(B() && B().configured && B().apiBase);
const realUser = () => { try { return !!(MC.auth && MC.auth.signedIn && MC.auth.signedIn()); } catch (e) { return false; } };
const fmtDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d.replace(/-/g, '.') : '');
const fileSafe = (s) => (String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '').replace(/\s+/g, '-').slice(0, 40) || 'momentcut');
function confirmAsk(text) { try { return window.confirm(text); } catch (e) { return false; } }
// 360 px wide JPEG thumbnail, white under transparent edges (same as js/library.js makes)
function thumbOf(src, w, hh) {
  try {
    const tw = Math.min(360, w || 360), th = Math.max(1, Math.round(tw * (hh || 1) / (w || 1)));
    const c = document.createElement('canvas'); c.width = tw; c.height = th;
    const x = c.getContext('2d'); if (!x) return Promise.resolve(null);
    x.fillStyle = '#fff'; x.fillRect(0, 0, tw, th); x.drawImage(src, 0, 0, tw, th);
    return blobOf(c, 'image/jpeg', 0.82);
  } catch (e) { return Promise.resolve(null); }
}
function blobOf(canvas, type, q) { return new Promise((res) => { try { canvas.toBlob((b) => res(b || null), type, q); } catch (e) { res(null); } }); }
function loadImage(src) {
  return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('decode')); im.src = src; });
}
async function blobImage(blob) {
  if (typeof createImageBitmap === 'function') { try { return await createImageBitmap(blob); } catch (e) { /* fall back */ } }
  const u = URL.createObjectURL(blob);
  try { return await loadImage(u); } finally { setTimeout(() => { try { URL.revokeObjectURL(u); } catch (e) { /* ignore */ } }, 1000); }
}

/* ================= storage ================= */
function sanitizeEvent(e) {
  if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !/^[a-z0-9]{4,24}$/.test(e.id)) return null;
  const T = typeOf(e.type);
  const al = e.album && typeof e.album === 'object' && ALBUM_RE.test(e.album.id || '') ? {
    id: e.album.id, expiresAt: +e.album.expiresAt || 0,
    viewUrl: typeof e.album.viewUrl === 'string' && /^https:\/\//.test(e.album.viewUrl) ? e.album.viewUrl.slice(0, 300) : ''
  } : null;
  const up = {};
  if (e.uploaded && typeof e.uploaded === 'object') for (const k of Object.keys(e.uploaded).slice(0, 2000)) if (/^p_[a-z0-9]{4,30}$/.test(k) && /^[A-Za-z0-9_-]{16}$/.test(e.uploaded[k])) up[k] = e.uploaded[k];
  return {
    id: e.id, type: T.id, name: clean(e.name, 22) || T.name, date: /^\d{4}-\d{2}-\d{2}$/.test(e.date || '') ? e.date : '',
    phrase: clean(e.phrase, 28), hashtag: clean(e.hashtag, 20).replace(/^#+/, ''), monogram: clean(e.monogram, 7),
    bg: hexOr(e.bg, T.bg), accent: hexOr(e.accent, T.accent), frameId: typeof e.frameId === 'string' ? e.frameId.slice(0, 40) : '',
    createdAt: +e.createdAt || Date.now(), collect: !!e.collect, album: al, uploaded: up, autoUpload: e.autoUpload !== false
  };
}
function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    const events = (Array.isArray(raw.events) ? raw.events : []).map(sanitizeEvent).filter(Boolean).slice(0, MAX_EVENTS);
    let active = typeof raw.active === 'string' && events.some((e) => e.id === raw.active && e.collect) ? raw.active : null;
    return { events, active };
  } catch (e) { return { events: [], active: null }; }
}
let store = load();
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(store)); return true; }
  catch (e) { toast('저장 공간이 부족해서 행사 정보를 저장하지 못했어요'); return false; }
}
const evById = (id) => store.events.find((e) => e.id === id) || null;
const activeEv = () => (store.active ? evById(store.active) : null);
function setCollect(ev, on) {
  store.events.forEach((e) => { if (e !== ev) e.collect = false; });
  ev.collect = !!on;
  store.active = on ? ev.id : (store.active === ev.id ? null : store.active);
  save(); refreshHome();
}
const owner = (ev) => 'ev:' + ev.id;

/* ================= CSS ================= */
function injectCss() {
  if ($('#mcek-css')) return;
  const css = `
  .mcek{max-width:900px;margin:0 auto;padding:8px 16px calc(var(--mc-tabbar-h,0px) + 40px)}
  .mcek-head{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:6px 0 16px}
  .mcek-head h2{font-family:var(--mc-font-display,serif);font-size:var(--mc-fs-2xl,28px);margin:0;line-height:1.25;font-weight:400}
  .mcek-head h2:focus{outline:none}
  .mcek-head p{margin:4px 0 0;color:var(--mc-muted,#b6bdd5);font-size:var(--mc-fs-sm,13px);line-height:1.55;max-width:560px}
  .mcek-card{background:var(--mc-surface,rgba(255,255,255,.055));border:1px solid var(--mc-border,rgba(255,255,255,.12));border-radius:var(--mc-r-lg,20px);
    padding:18px;margin-bottom:14px;box-shadow:var(--mc-shadow-1,none)}
  .mcek-card > h3{margin:0 0 12px;font-size:var(--mc-fs-xs,12px);font-weight:600;letter-spacing:.08em;color:var(--mc-gold,#f2c14e)}
  .mcek-card p{margin:0 0 10px;color:var(--mc-muted,#b6bdd5);font-size:var(--mc-fs-sm,13px);line-height:1.6}
  .mcek-calm{color:var(--mc-text,#f7f3ec)!important;font-size:var(--mc-fs-md,15px)!important}
  .mcek fieldset{border:0;margin:0 0 14px;padding:0;min-width:0}
  .mcek legend,.mcek-lbl{display:block;font-size:var(--mc-fs-sm,13px);font-weight:600;color:var(--mc-text,#f7f3ec);margin:0 0 8px;padding:0}
  .mcek-lbl small{font-weight:400;color:var(--mc-muted,#b6bdd5);margin-left:6px}
  .mcek-types{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
  .mcek-type{display:flex;align-items:center;gap:10px;min-height:52px;padding:8px 12px;border-radius:var(--mc-r-md,14px);border:1px solid var(--mc-border,rgba(255,255,255,.12));
    background:var(--mc-sunken,rgba(3,7,24,.3));color:var(--mc-text,#f7f3ec);font:inherit;font-size:var(--mc-fs-md,15px);cursor:pointer;text-align:left;transition:border-color .15s,background .15s}
  .mcek-type span{font-size:22px;line-height:1}
  .mcek-type:hover{border-color:var(--mc-border-strong,rgba(255,255,255,.24))}
  .mcek-type[aria-checked="true"]{border-color:var(--mc-gold,#f2c14e);background:var(--mc-sel-bg,rgba(242,193,78,.14));color:var(--mc-gold-hi,#ffdf8c)}
  .mcek-field{margin:0 0 14px}
  .mcek-field input[type=text],.mcek-field input[type=date]{display:block;width:100%;box-sizing:border-box;min-height:46px;padding:10px 14px;border-radius:var(--mc-r-sm,10px);
    border:1px solid var(--mc-border,rgba(255,255,255,.12));background:rgba(255,255,255,.06);color:var(--mc-text,#f7f3ec);font:inherit;font-size:16px}
  .mcek-field input[type=date]{color-scheme:dark}
  .mcek-field input:focus-visible{outline:2px solid var(--mc-focus,#f2c14e);outline-offset:2px}
  .mcek-grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
  .mcek-sugg{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
  .mcek-sugg button,.mcek-chip{min-height:36px;padding:6px 12px;border-radius:var(--mc-r-pill,999px);border:1px solid var(--mc-border,rgba(255,255,255,.12));background:none;
    color:var(--mc-muted,#b6bdd5);font:inherit;font-size:var(--mc-fs-sm,13px);cursor:pointer}
  .mcek-sugg button:hover{color:var(--mc-text,#f7f3ec);border-color:var(--mc-border-strong,rgba(255,255,255,.24))}
  .mcek-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  .mcek-row > .primary,.mcek-row > .secondary{flex:1 1 auto;min-width:140px;min-height:46px}
  .mcek-logo{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
  .mcek-logo img{width:56px;height:56px;object-fit:contain;border-radius:10px;background:repeating-conic-gradient(#ddd 0 25%,#fff 0 50%) 0 0/12px 12px;border:1px solid var(--mc-border,rgba(255,255,255,.12))}
  .mcek-file{position:relative;overflow:hidden;display:inline-flex;align-items:center;justify-content:center}
  .mcek-file input{position:absolute;inset:0;opacity:0;cursor:pointer;font-size:0}
  .mcek-file:focus-within{outline:2px solid var(--mc-focus,#f2c14e);outline-offset:3px}
  .mcek-sw{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  .mcek-sw button{width:44px;height:44px;border-radius:50%;border:2px solid var(--mc-border,rgba(255,255,255,.12));padding:0;cursor:pointer;position:relative;overflow:hidden}
  .mcek-sw button i{position:absolute;right:6px;bottom:6px;width:14px;height:14px;border-radius:50%;box-shadow:0 0 0 2px rgba(255,255,255,.7)}
  .mcek-sw button[aria-pressed="true"]{border-color:var(--mc-gold,#f2c14e);box-shadow:0 0 0 2px var(--mc-gold,#f2c14e)}
  .mcek-color{display:inline-flex;align-items:center;gap:8px;min-height:44px;font-size:var(--mc-fs-sm,13px);color:var(--mc-muted,#b6bdd5);margin-right:10px}
  .mcek-color input{width:44px;height:36px;border:1px solid var(--mc-border,rgba(255,255,255,.12));border-radius:8px;background:none;padding:2px;cursor:pointer}
  .mcek-prev{display:flex;gap:14px;align-items:flex-end;justify-content:center;flex-wrap:wrap;padding:14px;border-radius:var(--mc-r-md,14px);background:var(--mc-sunken,rgba(3,7,24,.42))}
  .mcek-prev figure{margin:0;text-align:center}
  .mcek-prev canvas{display:block;max-width:100%;height:auto;border-radius:4px;box-shadow:var(--mc-shadow-photo,0 10px 30px rgba(0,0,0,.5))}
  .mcek-prev canvas.strip{width:92px}.mcek-prev canvas.wide{width:250px}.mcek-prev canvas.square{width:140px}.mcek-prev canvas.grid6{width:120px}.mcek-prev canvas.grid6w{width:190px}.mcek-prev canvas.grid9{width:140px}
  .mcek-prev figcaption{margin-top:8px;font-size:var(--mc-fs-xs,12px);color:var(--mc-muted,#b6bdd5)}
  .mcek .check{display:flex;align-items:flex-start;gap:10px;min-height:44px;margin:4px 0;font-size:var(--mc-fs-md,15px);line-height:1.45;cursor:pointer}
  .mcek .check input{width:20px;height:20px;margin:2px 0 0;flex:none;accent-color:var(--mc-gold,#f2c14e)}
  .mcek .check small{display:block;color:var(--mc-muted,#b6bdd5);font-size:var(--mc-fs-sm,13px)}
  .mcek-err{color:var(--mc-danger,#ffb3bb);min-height:20px;font-size:var(--mc-fs-sm,13px);margin:6px 0}
  .mcek-ev{display:grid;grid-template-columns:52px minmax(0,1fr);gap:12px;align-items:start}
  .mcek-ev + .mcek-ev{margin-top:14px;padding-top:14px;border-top:1px solid var(--mc-border,rgba(255,255,255,.12))}
  .mcek-ev .ico{width:52px;height:52px;border-radius:14px;display:flex;align-items:center;justify-content:center;font-size:26px;border:1px solid rgba(255,255,255,.2)}
  .mcek-ev b{display:block;font-size:var(--mc-fs-lg,17px);font-weight:600;line-height:1.35}
  .mcek-ev .meta{color:var(--mc-muted,#b6bdd5);font-size:var(--mc-fs-sm,13px);margin:2px 0 10px}
  .mcek-ev .mcek-row > button{flex:0 1 auto;min-width:0;min-height:44px;font-size:var(--mc-fs-sm,13px);padding:8px 14px}
  .mcek-live{display:inline-flex;align-items:center;gap:6px;padding:2px 9px;border-radius:999px;border:1px solid rgba(242,193,78,.5);color:var(--mc-gold,#f2c14e);font-size:11px;font-weight:600;margin-left:6px;vertical-align:2px}
  .mcek-live::before{content:'';width:6px;height:6px;border-radius:50%;background:currentColor}
  .mcek-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:10px}
  .mcek-grid button{position:relative;padding:0;border:0;border-radius:10px;overflow:hidden;background:var(--mc-sunken,rgba(3,7,24,.42));cursor:pointer;aspect-ratio:3/4;min-height:44px}
  .mcek-grid img{width:100%;height:100%;object-fit:contain;display:block}
  .mcek-grid button:focus-visible{outline:2px solid var(--mc-focus,#f2c14e);outline-offset:2px}
  .mcek-grid .up{position:absolute;right:6px;top:6px;font-size:11px;padding:1px 7px;border-radius:999px;background:rgba(9,13,36,.8);color:var(--mc-gold,#f2c14e)}
  .mcek-empty{padding:28px 10px;text-align:center;color:var(--mc-muted,#b6bdd5)}
  .mcek-qr{display:flex;gap:16px;align-items:center;flex-wrap:wrap}
  .mcek-qr canvas{width:156px;height:156px;background:#fff;border-radius:12px;padding:6px;box-sizing:border-box}
  .mcek-qr .lnk{word-break:break-all;font-size:var(--mc-fs-sm,13px);color:var(--mc-muted,#b6bdd5);margin:6px 0}
  .mcek-bar{height:6px;border-radius:999px;background:rgba(255,255,255,.12);overflow:hidden;margin:8px 0}
  .mcek-bar i{display:block;height:100%;background:var(--mc-gold,#f2c14e);width:0;transition:width .3s}
  .mcek-view{position:fixed;inset:0;z-index:60;background:rgba(4,7,22,.94);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:16px;gap:12px}
  .mcek-view[hidden]{display:none}
  .mcek-view img{max-width:100%;max-height:calc(100vh - 150px);object-fit:contain;border-radius:6px;box-shadow:0 20px 60px rgba(0,0,0,.6)}
  .mcek-view .cap{color:var(--mc-muted,#b6bdd5);font-size:var(--mc-fs-sm,13px)}
  .mcek-view .mcek-row{justify-content:center}
  .mcek-view .mcek-row > button{flex:0 0 auto;min-width:44px}
  .mcek-show{position:fixed;inset:0;z-index:70;background:#05081a;display:flex;align-items:center;justify-content:center;cursor:none}
  .mcek-show[hidden]{display:none}
  .mcek-show img{max-width:96vw;max-height:92vh;object-fit:contain;opacity:1;transition:opacity .8s ease}
  .mcek-show img.fade{opacity:0}
  .mcek-show .t{position:absolute;left:0;right:0;bottom:18px;text-align:center;color:rgba(255,255,255,.75);font-size:var(--mc-fs-md,15px);letter-spacing:.04em}
  .mcek-show .x{position:absolute;right:16px;top:16px;cursor:pointer;opacity:.75}
  .mcek-show:hover .x,.mcek-show .x:focus-visible{opacity:1}
  .mcek-show:hover{cursor:default}
  body.mcek-guest .mc-tabbar,body.mcek-guest #slotHeader,body.mcek-guest #edBtn,body.mcek-guest #mcsSetBtn{display:none!important}
  @media (max-width:640px){.mcek-types{grid-template-columns:repeat(2,minmax(0,1fr))}.mcek-grid2{grid-template-columns:1fr}.mcek-prev canvas.wide{width:100%}}
  @media (prefers-reduced-motion:reduce){.mcek-show img,.mcek-type,.mcek-bar i{transition:none}}
  @media print{.mcek-view,.mcek-show{display:none!important}}`;
  const st = h('style', { id: 'mcek-css' }); st.textContent = css;
  (document.head || document.body).appendChild(st);
}

/* ================= frame generation ================= */
function rng(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function seedOf(str) { let x = 2166136261; for (const ch of String(str)) { x ^= ch.charCodeAt(0); x = Math.imul(x, 16777619); } return x >>> 0; }
function textOn(bg, accent) {
  const dark = lum(bg) < 0.5;
  const title = dark ? (lum(accent) > 0.5 ? accent : '#ffffff') : (lum(accent) < 0.62 ? accent : mix(accent, '#000000', 0.45));
  const text = dark ? mix('#ffffff', bg, 0.18) : mix('#3a3a48', bg, 0.1);
  return { title, text, dark };
}
function fxFor(spec) {
  const bg = spec.bg, A = spec.accent;
  switch (spec.type) {
    case 'wedding': return { mode: 'grad', c1: bg, c2: mix(bg, A, 0.1), angle: 180, size: 28 };
    case 'church': return { mode: 'grad', c1: mix(bg, '#ffffff', 0.5), c2: mix(bg, A, 0.14), angle: 180, size: 28 };
    case 'company': return { mode: 'solid', c1: bg, c2: bg, angle: 180, size: 28 };
    case 'birthday': return { mode: 'dots', c1: bg, c2: mix(bg, A, 0.14), angle: 0, size: 34 };
    case 'club': return { mode: 'stripes', c1: bg, c2: mix(bg, A, 0.08), angle: 45, size: 44 };
    default: return { mode: 'grad', c1: bg, c2: mix(bg, A, 0.22), angle: 160, size: 28 };
  }
}
function brandLine(spec) {
  return [fmtDate(spec.date), spec.hashtag ? '#' + spec.hashtag : ''].filter(Boolean).join('  ·  ').slice(0, 30);
}
// Frame cfg for js/studio.js (everything inside its whitelist); overlay ids are filled in by makeFrame.
function buildCfg(spec, overlay) {
  const ed = MC.state && MC.state.edition === 'ny' ? 'ny' : 'xmas';
  const E = (MC.ED && MC.ED[ed]) || {};
  const base = MC.cfgFromPreset(E.first);
  const T = typeOf(spec.type), col = textOn(spec.bg, spec.accent);
  const fonts = MC.TITLE_FONTS || [];
  const cfg = Object.assign({}, base, {
    edition: ed, preset: '', layout: (MC.state && MC.state.cfg && MC.state.cfg.layout) || 'strip',
    bg: 'studio', bgFx: Object.assign(fxFor(spec), { on: true }),
    top: [], corner: 'none', bottom: 'none', border: 'none', borderColor: spec.accent,
    titleText: spec.name.slice(0, 22), titleFont: fonts.some((f) => f.id === T.font) ? T.font : base.titleFont,
    titleColor: col.title, textColor: col.text, message: spec.phrase.slice(0, 28), dateOn: false,
    brandText: brandLine(spec), brandOn: !!brandLine(spec), filter: base.filter || 'none',
    mood: MC.music && MC.music.moodForEvent ? MC.music.moodForEvent(spec.type) : ''   // background music by event type
  });
  const ss = SLOT_STYLE[spec.type] || {};
  if (ss.slotRadius != null) cfg.slotRadius = ss.slotRadius;
  if (ss.slotShadow != null) cfg.slotShadow = ss.slotShadow;
  if (ss.slotBorder) cfg.slotBorder = { w: ss.slotBorder.w, c: ss.slotBorder.c || spec.accent };
  if (spec.logo) {
    if (spec.type === 'company') cfg.logo = { src: spec.logo, pos: 'tc', size: 1, opacity: 1 };
    else {
      cfg.logo = { src: spec.logo, pos: 'bc', size: 0.9, opacity: 1 };
      const bl = brandLine(spec);
      cfg.brandOn = false;    // the logo sits where the small brand line goes
      if (bl) {   // as much of "phrase · date · #tag" as fits the 28-character line
        const cands = [[spec.phrase, fmtDate(spec.date), spec.hashtag ? '#' + spec.hashtag : ''], [spec.phrase, fmtDate(spec.date)], [spec.phrase, spec.hashtag ? '#' + spec.hashtag : ''], [spec.phrase]]
          .map((a) => a.filter(Boolean).join('  ·  '));
        cfg.message = (cands.find((m) => m.length <= 28) || spec.phrase).slice(0, 28);
      }
    }
  }
  if (overlay) cfg.overlay = Object.assign({ pos: 'over' }, overlay);
  return cfg;
}
function layoutFor(type, cfg) { try { return MC.getLayout(type, cfg); } catch (e) { return MC.getLayout(type); } }

/* ---- drawing helpers (layout units) ---- */
function sprig(x, cx, cy, ang, len, col) {
  x.save(); x.translate(cx, cy); x.rotate(ang);
  x.strokeStyle = col; x.fillStyle = col; x.lineWidth = Math.max(1, len * 0.05);
  x.beginPath(); x.moveTo(0, 0); x.quadraticCurveTo(len * 0.5, -len * 0.12, len, 0); x.stroke();
  for (let i = 1; i <= 3; i++) {
    const t = i / 4, px = len * t, py = -len * 0.12 * (1 - Math.abs(0.5 - t) * 2) * 0.9, s = len * 0.17 * (1.1 - t * 0.3);
    for (const sgn of [-1, 1]) {
      x.save(); x.translate(px, py); x.rotate(sgn * 0.75 - 0.15);
      x.beginPath(); x.ellipse(s * 0.55, 0, s * 0.6, s * 0.24, 0, 0, Math.PI * 2); x.fill(); x.restore();
    }
  }
  x.beginPath(); x.ellipse(len * 1.05, 0, len * 0.09, len * 0.045, 0, 0, Math.PI * 2); x.fill();
  x.restore();
}
function star(x, cx, cy, r, pts, inner, col) {
  x.save(); x.fillStyle = col; x.beginPath();
  for (let i = 0; i < pts * 2; i++) { const a = -Math.PI / 2 + i * Math.PI / pts, rr = i % 2 ? r * inner : r; x.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr); }
  x.closePath(); x.fill(); x.restore();
}
function diamond(x, cx, cy, s, col) { x.save(); x.fillStyle = col; x.beginPath(); x.moveTo(cx, cy - s); x.lineTo(cx + s, cy); x.lineTo(cx, cy + s); x.lineTo(cx - s, cy); x.closePath(); x.fill(); x.restore(); }
function cornerTicks(x, W, H, ins, len, lw, col) {
  x.save(); x.strokeStyle = col; x.lineWidth = lw; x.lineCap = 'square';
  for (const [px, py, dx, dy] of [[ins, ins, 1, 1], [W - ins, ins, -1, 1], [ins, H - ins, 1, -1], [W - ins, H - ins, -1, -1]]) {
    x.beginPath(); x.moveTo(px + dx * len, py); x.lineTo(px, py); x.lineTo(px, py + dy * len); x.stroke();
  }
  x.restore();
}
function inFooterText(L, px, py) { const f = L.footer; return py >= f.y && Math.abs(px - L.W / 2) < L.W * 0.34; }

function drawDeco(x, L, spec, cfg) {
  const W = L.W, H = L.H, k = L.k || 1, S = L.slots, f = L.footer, A = spec.accent, bg = spec.bg;
  const top = S[0].y, mx = S[0].x;
  const dark = lum(bg) < 0.5;
  x.lineCap = 'round'; x.lineJoin = 'round';
  const R = rng(seedOf(spec.type + spec.name + W));
  if (spec.type === 'wedding') {
    x.strokeStyle = A; x.lineWidth = 1.6 * k; x.strokeRect(10 * k, 10 * k, W - 20 * k, H - 20 * k);
    x.globalAlpha = 0.6; x.lineWidth = 0.8 * k; x.strokeRect(15 * k, 15 * k, W - 30 * k, H - 30 * k); x.globalAlpha = 1;
    const len = Math.min(mx, top) * 0.95;
    sprig(x, 15 * k, 15 * k, Math.PI / 4, len, rgba(A, 0.85));
    sprig(x, W - 15 * k, 15 * k, Math.PI * 3 / 4, len, rgba(A, 0.85));
    sprig(x, 15 * k, H - 15 * k, -Math.PI / 4, len, rgba(A, 0.85));
    sprig(x, W - 15 * k, H - 15 * k, -Math.PI * 3 / 4, len, rgba(A, 0.85));
    const fy = f.y + f.h * ((L.ty && L.ty[0]) || 0.42);
    diamond(x, W * 0.1, fy, 3.2 * k, A); diamond(x, W * 0.9, fy, 3.2 * k, A);
    x.strokeStyle = rgba(A, 0.6); x.lineWidth = 0.8 * k;
    x.beginPath(); x.moveTo(W * 0.1 + 7 * k, fy); x.lineTo(W * 0.15, fy); x.moveTo(W * 0.9 - 7 * k, fy); x.lineTo(W * 0.85, fy); x.stroke();
    if (spec.monogram && top >= 28 * k) {
      const r = Math.min(top * 0.4, 18 * k), cy = top / 2 + 1 * k;
      x.fillStyle = bg; x.beginPath(); x.arc(W / 2, cy, r + 3 * k, 0, Math.PI * 2); x.fill();
      x.strokeStyle = A; x.lineWidth = 1.2 * k; x.beginPath(); x.arc(W / 2, cy, r, 0, Math.PI * 2); x.stroke();
      let fs = r * 0.95;
      x.font = `italic 700 ${fs}px 'Playfair Display', Georgia, serif`;
      while (fs > 6 && x.measureText(spec.monogram).width > r * 1.7) { fs *= 0.9; x.font = `italic 700 ${fs}px 'Playfair Display', Georgia, serif`; }
      x.fillStyle = A; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(spec.monogram, W / 2, cy + fs * 0.04);
    }
  } else if (spec.type === 'church') {
    x.save(); x.beginPath(); x.rect(0, 0, W, f.y); x.clip();      // light from above, never over the footer text
    const g = x.createRadialGradient(W / 2, -H * 0.02, 0, W / 2, -H * 0.02, Math.min(Math.max(W, H) * 0.75, f.y * 1.1));
    g.addColorStop(0, dark ? 'rgba(255,244,214,.30)' : 'rgba(255,252,240,.85)'); g.addColorStop(1, 'rgba(255,252,240,0)');
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    x.fillStyle = rgba(dark ? '#fff4d6' : A, dark ? 0.07 : 0.05);
    for (let i = 0; i < 9; i++) {
      const a0 = Math.PI * (0.18 + i * 0.075), a1 = a0 + Math.PI * 0.03, rr = Math.hypot(W, H);
      x.beginPath(); x.moveTo(W / 2, 0); x.lineTo(W / 2 + Math.cos(a0) * rr, Math.sin(a0) * rr); x.lineTo(W / 2 + Math.cos(a1) * rr, Math.sin(a1) * rr); x.closePath(); x.fill();
    }
    x.restore();
    x.strokeStyle = rgba(A, 0.45); x.lineWidth = 1 * k; x.strokeRect(12 * k, 12 * k, W - 24 * k, H - 24 * k);
    if (top >= 28 * k) {
      const ch = top * 0.56, cw = Math.max(2 * k, ch * 0.13), cy = top / 2;
      x.fillStyle = A; x.fillRect(W / 2 - cw / 2, cy - ch / 2, cw, ch); x.fillRect(W / 2 - ch * 0.34, cy - ch * 0.2, ch * 0.68, cw);
    }
    const fy = f.y + f.h * ((L.ty && L.ty[0]) || 0.42), len = Math.min(W * 0.07, 30 * k);
    sprig(x, W * 0.06, fy, 0, len, rgba(A, 0.6)); sprig(x, W * 0.94, fy, Math.PI, len, rgba(A, 0.6));
  } else if (spec.type === 'company') {
    x.fillStyle = A; x.fillRect(0, 0, W, 5 * k); x.fillRect(0, H - 5 * k, W, 5 * k);
    cornerTicks(x, W, H, 12 * k, 22 * k, 2 * k, A);
    const fy = f.y + f.h * ((L.ty && L.ty[0]) || 0.42);
    x.strokeStyle = rgba(A, 0.5); x.lineWidth = 1 * k;
    x.beginPath(); x.moveTo(W * 0.06, fy); x.lineTo(W * 0.17, fy); x.moveTo(W * 0.83, fy); x.lineTo(W * 0.94, fy); x.stroke();
  } else if (spec.type === 'birthday') {
    const cols = [A, mix(A, '#ffffff', 0.45), '#ffd166', '#7bdff2', '#9be08f', '#c3a6ff'];
    const inSlot = (px, py) => S.some((s) => px > s.x - 4 * k && px < s.x + s.w + 4 * k && py > s.y - 4 * k && py < s.y + s.h + 4 * k);
    const n = Math.round((W + H) / (12 * k)) + 24;        // pieces in the margins, not wasted under the photos
    for (let i = 0, tries = 0; i < n && tries < n * 12; tries++) {
      const px = R() * W, py = R() * H;
      if (inFooterText(L, px, py) || inSlot(px, py)) continue;
      i++;
      x.fillStyle = cols[Math.floor(R() * cols.length)];
      x.save(); x.translate(px, py); x.rotate(R() * Math.PI);
      if (R() < 0.5) { x.beginPath(); x.arc(0, 0, (2 + R() * 2.6) * k, 0, Math.PI * 2); x.fill(); }
      else x.fillRect(-1.6 * k, -3.6 * k, 3.2 * k, 7.2 * k);
      x.restore();
    }
    const br = Math.min(f.h * 0.2, W * 0.05), by = f.y + f.h * 0.38;
    for (const [bx, c] of [[W * 0.085, A], [W * 0.915, mix(A, '#ffd166', 0.5)]]) {
      x.strokeStyle = rgba(dark ? '#ffffff' : '#333333', 0.5); x.lineWidth = 0.9 * k;
      x.beginPath(); x.moveTo(bx, by + br); x.quadraticCurveTo(bx - br * 0.4, by + br * 1.8, bx, by + br * 2.4); x.stroke();
      x.fillStyle = c; x.beginPath(); x.ellipse(bx, by, br * 0.82, br, 0, 0, Math.PI * 2); x.fill();
      x.fillStyle = 'rgba(255,255,255,.45)'; x.beginPath(); x.ellipse(bx - br * 0.3, by - br * 0.35, br * 0.18, br * 0.3, -0.5, 0, Math.PI * 2); x.fill();
    }
  } else if (spec.type === 'club') {
    x.strokeStyle = rgba(A, 0.5); x.lineWidth = 1 * k; x.strokeRect(10 * k, 10 * k, W - 20 * k, H - 20 * k);
    const y0 = Math.min(top * 0.22, 12 * k), sag = top * 0.12, th = top * 0.5, step = 26 * k;
    x.strokeStyle = rgba(dark ? '#ffffff' : '#333333', 0.45); x.lineWidth = 0.8 * k;
    x.beginPath(); x.moveTo(mx * 0.5, y0); x.quadraticCurveTo(W / 2, y0 + sag * 2, W - mx * 0.5, y0); x.stroke();
    const cols = [A, mix(A, '#ffffff', 0.5), mix(A, '#f2c14e', 0.5)];
    let i = 0;
    for (let px = mx * 0.5 + step / 2; px < W - mx * 0.5 - step / 2; px += step, i++) {
      const t = (px - mx * 0.5) / (W - mx), py = y0 + sag * 4 * t * (1 - t);
      x.fillStyle = cols[i % cols.length]; x.beginPath(); x.moveTo(px - step * 0.4, py); x.lineTo(px + step * 0.4, py); x.lineTo(px, py + th); x.closePath(); x.fill();
    }
    const fy = f.y + f.h * ((L.ty && L.ty[0]) || 0.42), sr = Math.min(f.h * 0.15, 12 * k);
    star(x, W * 0.09, fy, sr, 5, 0.45, A); star(x, W * 0.91, fy, sr, 5, 0.45, A);
  } else {
    x.strokeStyle = rgba(A, 0.5); x.lineWidth = 1 * k; x.strokeRect(12 * k, 12 * k, W - 24 * k, H - 24 * k);
    const sp = [[20 * k, 20 * k, 9], [W - 20 * k, 20 * k, 7], [20 * k, H - 20 * k, 7], [W - 20 * k, H - 20 * k, 9], [W * 0.09, f.y + f.h * 0.42, 8], [W * 0.91, f.y + f.h * 0.42, 6]];
    for (const [px, py, r] of sp) star(x, px, py, r * k, 4, 0.28, A);
    for (let i = 0; i < 18; i++) {
      const px = R() * W, py = R() * H;
      if (inFooterText(L, px, py)) continue;
      star(x, px, py, (2 + R() * 2.5) * k, 4, 0.3, rgba(A, 0.55));
    }
  }
  // keep the photo windows clear (plus the slot border the core draws)
  const pad = ((cfg.slotBorder && cfg.slotBorder.w) || 0) * k + 1.5 * k;
  for (const s of S) x.clearRect(s.x - pad, s.y - pad, s.w + 2 * pad, s.h + 2 * pad);
}
// Transparent PNG frame picture for one layout at the export size (studio composes at scale 2).
function overlayCanvas(type, spec, cfg, scale) {
  const L = layoutFor(type, Object.assign({}, cfg, { layout: type }));
  const sc = scale || 2;
  const c = document.createElement('canvas');
  c.width = Math.round(L.W * sc); c.height = Math.round(L.H * sc);
  const x = c.getContext('2d');
  if (!x) return c;
  x.setTransform(sc, 0, 0, sc, 0, 0);
  try { drawDeco(x, L, spec, cfg); } catch (e) { console.warn('[eventkit] deco', e); }
  return c;
}

async function resizeLogo(file) {
  const S = MC._studio;
  if (S && typeof S.resizeLogo === 'function') return S.resizeLogo(file);
  const u = URL.createObjectURL(file);
  try {
    const im = await loadImage(u);
    const type = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    let out = '';
    for (const max of [512, 384, 256]) {
      const s = Math.min(1, max / Math.max(im.width, im.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(im.width * s)); c.height = Math.max(1, Math.round(im.height * s));
      const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(im, 0, 0, c.width, c.height);
      out = c.toDataURL(type, 0.9);
      if (out.length < 900000) break;
    }
    if (!/^data:image\/(png|jpeg);base64,/.test(out)) throw new Error('encode');
    return out;
  } finally { URL.revokeObjectURL(u); }
}

// Saves the frame (내 프레임) with one frame picture per layout. Returns the saved frame or null.
async function makeFrame(spec) {
  const S = MC._studio;
  if (!S || typeof S.addFrame !== 'function' || typeof S.putImage !== 'function' || typeof S.sanitizeCfg !== 'function') { toast('프레임 기능을 불러오지 못했어요'); return null; }
  const pre = buildCfg(spec, null);
  const overlay = {};
  for (const type of FRAME_LAYOUTS) {
    const c = overlayCanvas(type, spec, pre, 2);
    let data = '';
    try { data = c.toDataURL('image/png'); } catch (e) { data = ''; }
    if (!/^data:image\/png;base64,/.test(data)) continue;
    const id = 'ov_' + uid().replace(/[^a-z0-9]/g, '');
    await S.putImage(id, data);
    overlay[type] = id;
  }
  const cfg = S.sanitizeCfg(buildCfg(spec, Object.keys(overlay).length ? overlay : null));
  if (!cfg) { toast('프레임을 만들지 못했어요'); return null; }
  const frame = { id: uid(), name: (spec.name || typeOf(spec.type).name).slice(0, 30), at: Date.now(), cfg };
  if (!S.addFrame(frame)) return null;
  return frame;
}
function findFrame(id) {
  const S = MC._studio;
  try { return (S && S.loadFrames ? S.loadFrames() : []).find((f) => f.id === id) || null; } catch (e) { return null; }
}

/* ================= screens ================= */
let built = false;
const el = {};
function screen(id, label) {
  const sec = h('section', { class: 'screen', id, 'aria-label': label });
  const main = $('main') || document.body;
  main.appendChild(sec);
  return sec;
}
function heading(title, desc, extra) {
  return h('div', { class: 'mcek-head' }, h('div', null, h('h2', { tabindex: '-1', text: title }), desc ? h('p', { text: desc }) : null), extra || null);
}
function focusHead(sec) { const hd = sec && sec.querySelector('h2'); if (hd) { try { hd.focus({ preventScroll: true }); } catch (e) { /* ignore */ } } }
function build() {
  if (built) return;
  built = true;
  injectCss();
  el.kit = screen('s-eventkit', '행사 맞춤');
  el.album = screen('s-evalbum', '행사 앨범');
  el.guest = screen('s-album', '공유 앨범');
  el.viewer = h('div', { class: 'mcek-view', role: 'dialog', 'aria-modal': 'true', 'aria-label': '사진 크게 보기', hidden: true });
  el.show = h('div', { class: 'mcek-show', role: 'dialog', 'aria-modal': 'true', 'aria-label': '슬라이드쇼', hidden: true });
  document.body.appendChild(el.viewer); document.body.appendChild(el.show);
  document.addEventListener('keydown', onKey, true);
}

/* ---------------- 행사 맞춤 (list + wizard) ---------------- */
let form = null;
function defaultSpec(type) {
  const T = typeOf(type || 'wedding');
  return { type: T.id, name: '', date: '', phrase: tt(T.phrases[0]), hashtag: '', monogram: '', logo: '', bg: T.bg, accent: T.accent, collect: true, lock: false };
}
function openKit(opts) {
  build();
  renderKit(opts || {});
  MC.show('s-eventkit');
  focusHead(el.kit);
}
function renderKit(opts) {
  const sec = el.kit;
  sec.innerHTML = '';
  const wrap = h('div', { class: 'mcek' });
  wrap.appendChild(heading('행사 맞춤', '결혼식, 교회, 회사 행사에 맞춰 로고와 문구를 넣은 프레임을 만들고, 그날 찍은 네컷을 한 앨범에 모아요.'));
  if (store.events.length && !opts.newOnly) wrap.appendChild(eventList());
  wrap.appendChild(wizard(opts.type));
  sec.appendChild(wrap);
}
function eventList() {
  const card = h('div', { class: 'mcek-card', role: 'group', 'aria-labelledby': 'mcekListT' }, h('h3', { id: 'mcekListT', text: '내 행사' }));
  store.events.forEach((ev) => {
    const T = typeOf(ev.type);
    const meta = [T.name, fmtDate(ev.date), ev.album ? '온라인 앨범 있음' : ''].filter(Boolean).join(' · ');
    const count = h('span', { text: '' });
    const L = lib();
    if (L) L.list(owner(ev)).then((items) => { count.textContent = ` · 사진 ${items.length}장`; }).catch(() => {});
    const row = h('div', { class: 'mcek-row' },
      h('button', { class: 'primary', type: 'button', text: '이 프레임으로 찍기', onclick: () => useFrame(ev, false) }),
      h('button', { class: 'secondary', type: 'button', text: '🔒 행사 모드로 고정', onclick: () => useFrame(ev, true) }),
      h('button', { class: 'secondary', type: 'button', text: '앨범 보기', onclick: () => openAlbum(ev.id) }),
      h('button', { class: 'secondary', type: 'button', 'aria-pressed': ev.collect ? 'true' : 'false', text: ev.collect ? '앨범에 모으는 중 · 멈추기' : '이 행사 앨범에 모으기',
        onclick: () => { setCollect(ev, !ev.collect); toast(ev.collect ? `"${ev.name}" 앨범에 모아요` : '앨범에 모으기를 멈췄어요'); renderKit({}); } }),
      h('button', { class: 'secondary', type: 'button', text: '지우기', 'aria-label': `${ev.name} 행사 지우기`, onclick: () => removeEvent(ev) }));
    card.appendChild(h('div', { class: 'mcek-ev' },
      h('div', { class: 'ico', 'aria-hidden': 'true', style: `background:${ev.bg};color:${ev.accent}`, text: T.icon }),
      h('div', null, h('b', null, ev.name, ev.collect ? h('span', { class: 'mcek-live', text: '모으는 중' }) : null), h('div', { class: 'meta' }, meta, count), row)));
  });
  return card;
}
function wizard(type) {
  const spec = defaultSpec(type);
  form = { spec };
  const err = h('div', { class: 'mcek-err', 'aria-live': 'polite' });
  // type
  const types = h('div', { class: 'mcek-types', role: 'radiogroup', 'aria-label': '행사 종류' });
  TYPES.forEach((T) => types.appendChild(h('button', { type: 'button', class: 'mcek-type', role: 'radio', 'aria-checked': T.id === spec.type ? 'true' : 'false', 'data-v': T.id,
    onclick: () => setType(T.id) }, h('span', { 'aria-hidden': 'true', text: T.icon }), T.name)));
  types.addEventListener('keydown', (e) => {
    if (!/^Arrow(Left|Right|Up|Down)$/.test(e.key)) return;
    e.preventDefault();
    const i = TYPES.findIndex((t) => t.id === spec.type), d = /Left|Up/.test(e.key) ? -1 : 1;
    const n = TYPES[(i + d + TYPES.length) % TYPES.length];
    setType(n.id); const b = types.querySelector(`[data-v="${n.id}"]`); if (b) b.focus();
  });
  const inp = (id, label, opt, attrs) => {
    const i = h('input', Object.assign({ type: 'text', id, autocomplete: 'off' }, attrs || {}));
    return { i, wrap: h('div', { class: 'mcek-field' }, h('label', { class: 'mcek-lbl', for: id }, label, opt ? h('small', { text: opt }) : null), i) };
  };
  const name = inp('mcekName', '행사 이름', '프레임 제목이 돼요 · 22자', { maxlength: '22' });
  const date = inp('mcekDate', '날짜', '선택', { type: 'date' });
  const tag = inp('mcekTag', '해시태그', '선택 · 20자', { maxlength: '21', placeholder: '#우리의날' });
  const phrase = inp('mcekPhrase', '짧은 문구', '28자', { maxlength: '28' });
  const mono = inp('mcekMono', '이니셜', '선택 · 프레임 위 동그라미 안에 들어가요', { maxlength: '7', placeholder: 'M & J' });
  const sugg = h('div', { class: 'mcek-sugg', role: 'group', 'aria-label': '문구 추천' });
  // logo
  const logoImg = h('img', { alt: '고른 로고', hidden: true });
  const logoFile = h('input', { type: 'file', accept: 'image/png,image/jpeg', 'aria-label': '로고 파일 고르기' });
  const logoDel = h('button', { class: 'secondary', type: 'button', text: '로고 빼기', hidden: true });
  const logoBox = h('div', { class: 'mcek-field' }, h('div', { class: 'mcek-lbl' }, '로고', h('small', { text: '선택 · PNG(투명 배경 추천) 또는 JPG' })),
    h('div', { class: 'mcek-logo' }, logoImg, h('label', { class: 'secondary mcek-file' }, '로고 파일 고르기', logoFile), logoDel));
  // colours
  const sw = h('div', { class: 'mcek-sw', role: 'group', 'aria-label': '추천 색 조합' });
  const bgIn = h('input', { type: 'color', id: 'mcekBg', 'aria-label': '배경 색' });
  const acIn = h('input', { type: 'color', id: 'mcekAc', 'aria-label': '포인트 색' });
  const colors = h('div', { class: 'mcek-field' }, h('div', { class: 'mcek-lbl', text: '색' }), sw,
    h('div', { class: 'mcek-row', style: 'margin-top:10px' }, h('label', { class: 'mcek-color' }, bgIn, '배경 색'), h('label', { class: 'mcek-color' }, acIn, '포인트 색')));
  // previews
  const prev = h('div', { class: 'mcek-prev', 'aria-label': '프레임 미리보기', role: 'group' });
  const cvs = {};
  const PREV = previewLayouts();
  PREV.forEach(([t, n]) => { cvs[t] = h('canvas', { class: t, role: 'img', 'aria-label': n + ' 프레임 미리보기' }); prev.appendChild(h('figure', null, cvs[t], h('figcaption', { text: n }))); });
  // options
  const collect = h('input', { type: 'checkbox', checked: true });
  const lock = h('input', { type: 'checkbox' });
  const opts = h('div', { class: 'mcek-field' },
    h('label', { class: 'check' }, collect, h('span', null, '행사 앨범에 모으기', h('small', { text: '이 기기에서 완성한 네컷과 손님 폰에서 온 사진을 이 행사 앨범에 담아요.' }))),
    h('label', { class: 'check' }, lock, h('span', null, '만든 뒤 행사 모드로 고정하기', h('small', { text: 'PIN을 정하면 손님은 이 프레임으로 바로 찍어요.' }))));
  const go = h('button', { class: 'primary', type: 'button', text: '프레임 만들기' });
  const cancel = h('button', { class: 'secondary', type: 'button', text: '홈으로', onclick: () => { try { MC.show('s-intro'); } catch (e) { /* ignore */ } } });

  function setType(id) {
    const T = typeOf(id), was = typeOf(spec.type);
    spec.type = T.id;
    if (!phrase.i.value || was.phrases.includes(phrase.i.value) || was.phrases.map(tt).includes(phrase.i.value)) { phrase.i.value = tt(T.phrases[0]); spec.phrase = tt(T.phrases[0]); }
    if (spec.bg === was.bg && spec.accent === was.accent || was.swatches.some(([b, a]) => b === spec.bg && a === spec.accent)) { spec.bg = T.bg; spec.accent = T.accent; }
    name.i.placeholder = T.ph;
    types.querySelectorAll('.mcek-type').forEach((b) => b.setAttribute('aria-checked', b.dataset.v === T.id ? 'true' : 'false'));
    mono.wrap.hidden = T.id !== 'wedding';
    sugg.innerHTML = '';
    T.phrases.forEach((p) => sugg.appendChild(h('button', { type: 'button', text: p, onclick: () => { phrase.i.value = tt(p); spec.phrase = tt(p); draw(); } })));
    sw.innerHTML = '';
    T.swatches.forEach(([b, a], i) => sw.appendChild(h('button', { type: 'button', 'aria-label': `색 조합 ${i + 1}`, 'aria-pressed': b === spec.bg && a === spec.accent ? 'true' : 'false', style: `background:${b}`,
      onclick: () => { spec.bg = b; spec.accent = a; syncColors(); draw(); } }, h('i', { style: `background:${a}` }))));
    syncColors(); draw();
  }
  function syncColors() {
    bgIn.value = spec.bg; acIn.value = spec.accent;
    sw.querySelectorAll('button').forEach((b, i) => { const s = typeOf(spec.type).swatches[i]; b.setAttribute('aria-pressed', s && s[0] === spec.bg && s[1] === spec.accent ? 'true' : 'false'); });
  }
  let drawT = null;
  function draw() { clearTimeout(drawT); drawT = setTimeout(renderPreviews, 60); }
  function renderPreviews() {
    const sp = readSpec();
    const cfg = buildCfg(sp, null);
    for (const [t] of PREV) {
      const c = cvs[t];
      try {
        MC.compose(c, Object.assign({}, cfg, { layout: t }), [], { scale: 0.34 });
        const ov = overlayCanvas(t, sp, cfg, 0.68);
        const x = c.getContext('2d');
        if (x && ov.width) { x.setTransform(1, 0, 0, 1, 0, 0); x.drawImage(ov, 0, 0, c.width, c.height); }
      } catch (e) { console.warn('[eventkit] preview', e); }
    }
  }
  function readSpec() {
    spec.name = clean(name.i.value, 22) || typeOf(spec.type).ph;
    spec.date = /^\d{4}-\d{2}-\d{2}$/.test(date.i.value) ? date.i.value : '';
    spec.phrase = clean(phrase.i.value, 28);
    spec.hashtag = clean(tag.i.value, 21).replace(/^#+/, '').replace(/\s+/g, '').slice(0, 20);
    spec.monogram = spec.type === 'wedding' ? clean(mono.i.value, 7) : '';
    return Object.assign({}, spec);
  }
  [name, date, tag, phrase, mono].forEach((f) => f.i.addEventListener('input', draw));
  bgIn.addEventListener('input', () => { spec.bg = hexOr(bgIn.value, spec.bg); syncColors(); draw(); });
  acIn.addEventListener('input', () => { spec.accent = hexOr(acIn.value, spec.accent); syncColors(); draw(); });
  logoFile.addEventListener('change', async () => {
    const f = logoFile.files && logoFile.files[0];
    logoFile.value = '';
    if (!f) return;
    if (!/^image\/(png|jpeg)$/.test(f.type)) { err.textContent = 'PNG나 JPG 파일만 쓸 수 있어요'; return; }
    if (f.size > 20 * 1024 * 1024) { err.textContent = '파일이 너무 커요 (20MB까지)'; return; }
    try { spec.logo = await resizeLogo(f); } catch (e) { err.textContent = '이미지를 읽지 못했어요'; return; }
    err.textContent = '';
    logoImg.src = spec.logo; logoImg.hidden = false; logoDel.hidden = false;
    draw(); setTimeout(draw, 400);       // the studio decodes the logo on first use
  });
  logoDel.addEventListener('click', () => { spec.logo = ''; logoImg.hidden = true; logoImg.removeAttribute('src'); logoDel.hidden = true; draw(); });
  go.addEventListener('click', async () => {
    if (go.disabled) return;
    const sp = readSpec();
    if (!clean(name.i.value, 22)) { err.textContent = '행사 이름을 넣어 주세요'; try { name.i.focus(); } catch (e) { /* ignore */ } return; }
    err.textContent = '';
    go.disabled = true; go.textContent = '만드는 중…';
    try { await createEvent(sp, { collect: collect.checked, lock: lock.checked }); }
    finally { go.disabled = false; go.textContent = '프레임 만들기'; }
  });

  const card = h('div', { class: 'mcek-card', role: 'group', 'aria-labelledby': 'mcekNewT' },
    h('h3', { id: 'mcekNewT', text: store.events.length ? '새 행사 만들기' : '행사 프레임 만들기' }),
    h('fieldset', null, h('legend', { text: '어떤 행사예요?' }), types),
    name.wrap, h('div', { class: 'mcek-grid2' }, date.wrap, tag.wrap),
    h('div', { class: 'mcek-field' }, phrase.wrap, sugg), mono.wrap, logoBox, colors,
    h('div', { class: 'mcek-field' }, h('div', { class: 'mcek-lbl', text: '미리보기' }), prev,
      h('p', { style: 'margin:8px 0 0', text: '세 모양 모두 만들어져요. 촬영할 때 고른 모양으로 나와요.' })),
    opts, err, h('div', { class: 'mcek-row' }, go, cancel));
  form.el = card; form.renderPreviews = renderPreviews; form.readSpec = readSpec;
  setTimeout(() => setType(spec.type), 0);
  return card;
}
async function createEvent(spec, o) {
  const frame = await makeFrame(spec);
  if (!frame) return null;
  const ev = sanitizeEvent({ id: uid().replace(/[^a-z0-9]/g, ''), type: spec.type, name: spec.name, date: spec.date, phrase: spec.phrase, hashtag: spec.hashtag,
    monogram: spec.monogram, bg: spec.bg, accent: spec.accent, frameId: frame.id, createdAt: Date.now(), collect: false });
  store.events.unshift(ev);
  while (store.events.length > MAX_EVENTS) store.events.pop();
  if (o && o.collect) setCollect(ev, true); else save();
  toast(`"${ev.name}" 프레임을 만들었어요. 내 프레임에도 있어요`);
  if (o && o.lock) await useFrame(ev, true);
  else renderKit({});
  return ev;
}
async function useFrame(ev, lock) {
  const S = MC._studio, fr = findFrame(ev.frameId);
  if (!fr || !S || typeof S.applyFrame !== 'function') { toast('이 행사 프레임을 찾지 못했어요. 내 프레임에서 지웠다면 새로 만들어 주세요'); return; }
  await S.applyFrame(fr);
  try { MC.goFrame(); } catch (e) { MC.show('s-frame'); }
  if (lock && MC.event && typeof MC.event.open === 'function') {
    if (MC.event.isOn && MC.event.isOn()) { toast('행사 모드가 이미 켜져 있어요'); return; }
    await Promise.resolve(MC.event.open());
    // tick "지금 프레임으로 고정해요" in event.js's dialog
    setTimeout(() => {
      const m = document.querySelector('.mcev-modal');
      const chk = m && [...m.querySelectorAll('label.check')].map((l) => l.querySelector('input[type=checkbox]')).find(Boolean);
      if (chk) chk.checked = true;
    }, 0);
  }
}
async function removeEvent(ev) {
  const L = lib();
  let n = 0;
  if (L) { try { n = (await L.list(owner(ev))).length; } catch (e) { n = 0; } }
  const msg = `"${ev.name}" 행사를 지울까요?` + (n ? ` 이 기기의 행사 앨범 사진 ${n}장도 함께 지워져요.` : '') + (ev.album ? ' 온라인 앨범은 그대로 있어요 (앨범 화면에서 지울 수 있어요).' : '') + ' 프레임은 내 프레임에 남아요.';
  if (!confirmAsk(msg)) return;
  if (L && n) { try { await L.clear({ owner: owner(ev) }); } catch (e) { /* ignore */ } }
  store.events = store.events.filter((e) => e !== ev);
  if (store.active === ev.id) store.active = null;
  save(); refreshHome(); renderKit({});
  toast('행사를 지웠어요');
}

/* ---------------- 행사 앨범 (host) ---------------- */
let cur = null;           // {ev, items, urls}
function revoke() { if (cur && cur.urls) cur.urls.forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) { /* ignore */ } }); }
async function openAlbum(id) {
  build();
  const ev = evById(id) || activeEv() || store.events[0];
  if (!ev) { openKit(); return; }
  revoke();
  cur = { ev, items: [], urls: [] };
  MC.show('s-evalbum');
  await renderAlbum();
  focusHead(el.album);
}
async function renderAlbum() {
  if (!cur) return;
  const ev = cur.ev, sec = el.album, L = lib();
  revoke(); cur.urls = [];
  cur.items = L ? await L.list(owner(ev)).catch(() => []) : [];
  sec.innerHTML = '';
  const wrap = h('div', { class: 'mcek' });
  const n = cur.items.length;
  wrap.appendChild(heading(ev.name + ' 앨범', [typeOf(ev.type).name, fmtDate(ev.date), `사진 ${n}장`].filter(Boolean).join(' · ')));
  const tools = h('div', { class: 'mcek-row', style: 'margin-bottom:14px' },
    h('button', { class: 'primary', type: 'button', text: '▶ 슬라이드쇼', disabled: !n, onclick: () => slideshow() }),
    h('button', { class: 'secondary', type: 'button', text: 'ZIP으로 모두 저장', disabled: !n, onclick: (e) => saveZip(e.currentTarget) }),
    h('button', { class: 'secondary', type: 'button', 'aria-pressed': ev.collect ? 'true' : 'false', text: ev.collect ? '모으는 중 · 멈추기' : '이 앨범에 모으기',
      onclick: () => { setCollect(ev, !ev.collect); toast(ev.collect ? '이제 찍는 네컷을 이 앨범에 모아요' : '앨범에 모으기를 멈췄어요'); renderAlbum(); } }),
    h('button', { class: 'secondary', type: 'button', text: '행사 맞춤', onclick: () => openKit() }));
  wrap.appendChild(tools);
  if (!L) wrap.appendChild(h('div', { class: 'mcek-card' }, h('p', { class: 'mcek-calm', text: '이 브라우저는 기기에 사진을 보관할 수 없어서 행사 앨범을 쓸 수 없어요.' })));
  const grid = h('div', { class: 'mcek-grid', role: 'group', 'aria-label': '행사 앨범 사진' });
  cur.items.forEach((it, i) => {
    let u = ''; try { u = it.thumb ? URL.createObjectURL(it.thumb) : ''; } catch (e) { u = ''; }
    if (u) cur.urls.push(u);
    grid.appendChild(h('button', { type: 'button', 'aria-label': `사진 ${n - i} 크게 보기`, onclick: () => viewHost(i) },
      u ? h('img', { src: u, alt: '', loading: 'lazy', decoding: 'async' }) : h('span', { text: '🖼️' }),
      ev.uploaded[it.id] ? h('span', { class: 'up', text: '올림' }) : null));
  });
  wrap.appendChild(h('div', { class: 'mcek-card' }, n ? grid : h('div', { class: 'mcek-empty' },
    ev.collect ? '아직 사진이 없어요. 네컷을 완성하면 여기에 모여요.' : '아직 사진이 없어요. "이 앨범에 모으기"를 켜고 촬영해 주세요.')));
  wrap.appendChild(onlineCard(ev));
  sec.appendChild(wrap);
}
function viewHost(i) {
  const items = cur ? cur.items : [];
  const go = async (j) => {
    const it = items[j]; if (!it) return;
    const L = lib(); let blob = null;
    try { const r = await L.get(it.id); blob = r && r.blob; } catch (e) { blob = null; }
    if (!blob) { toast('사진을 열지 못했어요'); return; }
    openViewer({ blob, cap: `${items.length - j} / ${items.length}`, name: `${fileSafe(cur.ev.name)}-${String(items.length - j).padStart(3, '0')}.jpg`,
      prev: j < items.length - 1 ? () => go(j + 1) : null, next: j > 0 ? () => go(j - 1) : null,
      del: async () => { if (!confirmAsk('이 사진을 행사 앨범에서 지울까요?')) return false; await L.remove([it.id]); toast('지웠어요'); renderAlbum(); return true; } });
  };
  go(i);
}
let viewerUrl = '', viewerLast = null;
function openViewer(o) {
  const v = el.viewer;
  if (viewerUrl) { try { URL.revokeObjectURL(viewerUrl); } catch (e) { /* ignore */ } viewerUrl = ''; }
  if (v.hidden) viewerLast = document.activeElement;
  v.innerHTML = '';
  let src = o.src || '';
  if (o.blob) { viewerUrl = URL.createObjectURL(o.blob); src = viewerUrl; }
  const close = h('button', { class: 'secondary', type: 'button', text: '닫기', onclick: closeViewer });
  const save = h('button', { class: 'primary', type: 'button', text: '저장', onclick: async () => {
    let b = o.blob;
    if (!b && o.fetch) { try { b = await o.fetch(); } catch (e) { b = null; } }
    if (!b) { toast('사진을 받지 못했어요. 인터넷 연결을 확인해 주세요'); return; }
    try { await MC.saveBlob(b, o.name || 'momentcut.jpg'); } catch (e) { toast('저장하지 못했어요'); }
  } });
  v.append(h('img', { src, alt: o.alt || '행사 네컷' }), h('div', { class: 'cap', 'aria-live': 'polite', text: o.cap || '' }),
    h('div', { class: 'mcek-row' },
      h('button', { class: 'secondary', type: 'button', text: '‹', 'aria-label': '이전 사진', disabled: !o.prev, onclick: () => o.prev && o.prev() }),
      save,
      o.del ? h('button', { class: 'secondary', type: 'button', text: '지우기', onclick: async () => { if (await o.del()) closeViewer(); } }) : null,
      close,
      h('button', { class: 'secondary', type: 'button', text: '›', 'aria-label': '다음 사진', disabled: !o.next, onclick: () => o.next && o.next() })));
  v.hidden = false;
  v._o = o;
  setTimeout(() => { try { save.focus(); } catch (e) { /* ignore */ } }, 20);
}
function closeViewer() {
  const v = el.viewer; if (!v || v.hidden) return;
  v.hidden = true; v.innerHTML = ''; v._o = null;
  if (viewerUrl) { try { URL.revokeObjectURL(viewerUrl); } catch (e) { /* ignore */ } viewerUrl = ''; }
  try { viewerLast && viewerLast.focus && viewerLast.focus(); } catch (e) { /* ignore */ }
}

/* ---- slideshow (newest photos join while it runs) ---- */
const SS = { on: false, i: 0, t: null, url: '', last: null, src: null };
function slideshow(srcList) {
  const v = el.show;
  SS.src = srcList || null;            // guest: [{url}] ; host: library items
  SS.on = true; SS.i = 0; SS.last = document.activeElement;
  v.innerHTML = '';
  const img = h('img', { alt: '' });
  const cap = h('div', { class: 't', 'aria-live': 'off' });
  const x = h('button', { class: 'secondary x', type: 'button', text: '닫기', onclick: stopShow });
  v.append(img, cap, x);
  v.hidden = false;
  try { if (v.requestFullscreen && !document.fullscreenElement) v.requestFullscreen().catch(() => {}); } catch (e) { /* ignore */ }
  setTimeout(() => { try { x.focus(); } catch (e) { /* ignore */ } }, 20);
  showNext(img, cap);
}
async function showNext(img, cap) {
  if (!SS.on) return;
  let list, src = '';
  if (SS.src) list = SS.src;
  else { const L = lib(); list = cur && L ? await L.list(owner(cur.ev)).catch(() => []) : []; }
  if (!list.length) { stopShow(); return; }
  const i = SS.i % list.length, it = list[i];
  SS.i = i + 1;
  if (SS.src) src = it.url;
  else {
    try { const r = await lib().get(it.id); if (r && r.blob) { if (SS.url) URL.revokeObjectURL(SS.url); SS.url = URL.createObjectURL(r.blob); src = SS.url; } } catch (e) { src = ''; }
  }
  if (!SS.on) return;
  const ev = cur && cur.ev;
  const apply = () => { if (src) img.src = src; cap.textContent = (ev ? ev.name + ' · ' : '') + `${i + 1} / ${list.length}`; img.classList.remove('fade'); };
  if (reduceMotion() || !img.src) apply();
  else { img.classList.add('fade'); setTimeout(apply, 450); }
  clearTimeout(SS.t);
  SS.t = setTimeout(() => showNext(img, cap), 5000);
}
function stopShow() {
  SS.on = false; clearTimeout(SS.t);
  if (SS.url) { try { URL.revokeObjectURL(SS.url); } catch (e) { /* ignore */ } SS.url = ''; }
  const v = el.show; if (v) { v.hidden = true; v.innerHTML = ''; }
  try { if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {}); } catch (e) { /* ignore */ }
  try { SS.last && SS.last.focus && SS.last.focus(); } catch (e) { /* ignore */ }
}
function onKey(e) {
  if (el.show && !el.show.hidden) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stopShow(); } return; }
  if (el.viewer && !el.viewer.hidden) {
    const o = el.viewer._o || {};
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeViewer(); }
    else if (e.key === 'ArrowLeft' && o.prev) { e.preventDefault(); o.prev(); }
    else if (e.key === 'ArrowRight' && o.next) { e.preventDefault(); o.next(); }
    else if (e.key === 'Tab') {      // keep focus inside the dialog
      const f = [...el.viewer.querySelectorAll('button:not([disabled])')];
      if (!f.length) return;
      const k = f.indexOf(document.activeElement);
      if (e.shiftKey && k <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && k === f.length - 1) { e.preventDefault(); f[0].focus(); }
    }
  }
}

/* ---- ZIP (store only, no compression: JPEGs don't shrink anyway) ---- */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(u8) { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
async function bytesOf(b) {
  if (ArrayBuffer.isView(b)) return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  if (b instanceof ArrayBuffer) return new Uint8Array(b);
  if (b && typeof b.arrayBuffer === 'function') return new Uint8Array(await b.arrayBuffer());
  return new Uint8Array(await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error); fr.readAsArrayBuffer(b); }));
}
// files: [{name, data: Blob|Uint8Array, date?: Date}] → Blob (application/zip). Names are UTF-8 (flag bit 11).
async function zip(files) {
  const enc = new TextEncoder(), parts = [], central = [];
  let off = 0;
  const used = new Set();
  for (const f of files) {
    let nm = String(f.name || 'file').replace(/[\\]/g, '/').replace(/^\/+/, '').replace(/\.\.+\//g, '');
    while (used.has(nm)) nm = nm.replace(/(\.[^.]*)?$/, (m) => '_' + m);
    used.add(nm);
    const name = enc.encode(nm), data = await bytesOf(f.data), crc = crc32(data);
    const d = f.date instanceof Date ? f.date : new Date();
    const dosT = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const dosD = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, dosT, true); lh.setUint16(12, dosD, true); lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true);
    lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
    ch.setUint16(12, dosT, true); ch.setUint16(14, dosD, true); ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
    ch.setUint16(28, name.length, true); ch.setUint16(30, 0, true); ch.setUint16(32, 0, true); ch.setUint16(34, 0, true); ch.setUint16(36, 0, true);
    ch.setUint32(38, 0, true); ch.setUint32(42, off, true);
    central.push(new Uint8Array(ch.buffer), name);
    off += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, off, true); end.setUint16(20, 0, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}
async function saveZip(btn) {
  if (!cur) return;
  const L = lib(); if (!L) return;
  const items = cur.items.slice().reverse();     // oldest first → 001 is the first photo of the day
  if (!items.length) return;
  const old = btn && btn.textContent;
  if (btn) { btn.disabled = true; btn.textContent = '묶는 중…'; }
  try {
    const files = [];
    for (let i = 0; i < items.length; i++) {
      const r = await L.get(items[i].id).catch(() => null);
      if (!r || !r.blob) continue;
      const ext = r.blob.type === 'image/png' ? 'png' : 'jpg';
      files.push({ name: `${fileSafe(cur.ev.name)}-${String(i + 1).padStart(3, '0')}.${ext}`, data: r.blob, date: new Date(items[i].ts || Date.now()) });
    }
    const z = await zip(files);
    await MC.saveBlob(z, `${fileSafe(cur.ev.name)}-앨범-${files.length}장.zip`);
    toast(`${files.length}장을 ZIP으로 묶었어요`);
  } catch (e) { console.warn('[eventkit] zip', e); toast('ZIP을 만들지 못했어요. 저장 공간을 확인해 주세요'); }
  finally { if (btn) { btn.disabled = false; btn.textContent = old; } }
}

/* ---- online album (host) ---- */
const ERR = {
  rate_limited: '요청이 너무 많아요. 잠시 뒤 다시 해 주세요.', daily_limit: '오늘 올릴 수 있는 양을 다 썼어요. 내일 다시 올려 주세요.',
  storage_full: '온라인 앨범 저장 공간이 가득 찼어요.', album_full: '이 앨범에 올릴 수 있는 사진 수를 다 채웠어요.',
  too_many_albums: '온라인 앨범은 10개까지 만들 수 있어요. 안 쓰는 앨범을 지워 주세요.', account_required: '로그인한 계정으로만 온라인 앨범을 만들 수 있어요.',
  not_configured: '온라인 앨범은 아직 준비 중이에요.', not_found: '온라인 앨범을 찾지 못했어요. 기간이 지나 지워졌을 수 있어요.', expired: '온라인 앨범 기간이 끝났어요.',
  network: '서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.', timeout: '서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.', too_large: '사진이 너무 커요.'
};
const errText = (e) => ERR[(e && e.code) || ''] || '잠시 뒤 다시 해 주세요.';
function albumUrl(ev) {
  if (!ev.album) return '';
  if (ev.album.viewUrl) return ev.album.viewUrl;
  let base = ''; try { base = MC.appBase(); } catch (e) { base = ''; }
  return /^https:\/\//.test(base) ? base.split('?')[0].split('#')[0] + '?album=' + ev.album.id : '';
}
function onlineCard(ev) {
  const card = h('div', { class: 'mcek-card', role: 'group', 'aria-labelledby': 'mcekOnT' }, h('h3', { id: 'mcekOnT', text: '온라인 공유 앨범' }));
  if (!online()) {
    card.appendChild(h('p', { class: 'mcek-calm', text: '손님이 링크로 보는 온라인 앨범은 준비하고 있어요.' }));
    card.appendChild(h('p', { text: '지금은 "ZIP으로 모두 저장"으로 사진을 묶어 손님들께 나눠 주세요. 사진은 이 기기에만 있어요.' }));
    return card;
  }
  if (!realUser()) {
    card.appendChild(h('p', { class: 'mcek-calm', text: '로그인하면 QR 하나로 손님 모두가 보고 저장하는 온라인 앨범을 만들 수 있어요.' }));
    if (MC.auth && typeof MC.auth.open === 'function') card.appendChild(h('div', { class: 'mcek-row' }, h('button', { class: 'primary', type: 'button', text: '로그인', onclick: () => MC.auth.open() })));
    return card;
  }
  if (!ev.album || (ev.album.expiresAt && ev.album.expiresAt < Date.now())) {
    card.appendChild(h('p', { text: '앨범 사진을 서버에 올려서, 손님이 QR이나 링크로 보고 저장할 수 있게 해요. 90일 뒤 자동으로 지워져요. 링크를 아는 사람은 누구나 볼 수 있어요.' }));
    const msg = h('p', { class: 'mcek-err', 'aria-live': 'polite' });
    const mk = h('button', { class: 'primary', type: 'button', text: '온라인 앨범 만들기' });
    mk.addEventListener('click', async () => {
      if (typeof MC.requirePro === 'function' && !(await MC.requirePro('album'))) return;   // 프로 이용권 (js/billing.js)
      mk.disabled = true; msg.textContent = '';
      try {
        const r = await B().invoke('album-create', { title: ev.name, eventType: ev.type, date: ev.date, phrase: ev.phrase });
        if (!r || !ALBUM_RE.test(r.albumId || '')) throw Object.assign(new Error('bad'), { code: 'server' });
        ev.album = { id: r.albumId, expiresAt: +r.expiresAt || 0, viewUrl: typeof r.viewUrl === 'string' && /^https:\/\//.test(r.viewUrl) ? r.viewUrl : '' };
        ev.uploaded = {}; save();
        toast('온라인 앨범을 만들었어요. 사진을 올릴게요');
        renderAlbum().then(() => uploadPending(ev));
      } catch (e) { msg.textContent = errText(e); mk.disabled = false; }
    });
    card.append(h('div', { class: 'mcek-row' }, mk), msg);
    return card;
  }
  const url = albumUrl(ev);
  const qr = h('canvas', { width: '300', height: '300', role: 'img', 'aria-label': '온라인 앨범 QR 코드' });
  try { if (url) MC.drawQR(url, qr); } catch (e) { /* ignore */ }
  const total = cur ? cur.items.length : 0, done = cur ? cur.items.filter((it) => ev.uploaded[it.id]).length : 0;
  const bar = h('div', { class: 'mcek-bar', role: 'progressbar', 'aria-label': '올린 사진', 'aria-valuemin': '0', 'aria-valuemax': String(total || 1), 'aria-valuenow': String(done) }, h('i', { style: `width:${total ? Math.round(done / total * 100) : 0}%` }));
  const st = h('p', { 'aria-live': 'polite', text: `${total}장 중 ${done}장 올렸어요` + (ev.album.expiresAt ? ` · ${new Date(ev.album.expiresAt).toLocaleDateString((window.MC && window.MC.lang && window.MC.lang() === 'en' ? 'en-US' : 'ko-KR'))}까지 볼 수 있어요` : '') });
  el.upStatus = st; el.upBar = bar;
  const auto = h('input', { type: 'checkbox', checked: ev.autoUpload });
  auto.addEventListener('change', () => { ev.autoUpload = auto.checked; save(); if (auto.checked) uploadPending(ev); });
  card.append(
    h('div', { class: 'mcek-qr' }, qr, h('div', { style: 'flex:1 1 220px;min-width:0' },
      h('p', { class: 'mcek-calm', text: '손님이 이 QR을 찍으면 앨범을 보고 저장할 수 있어요.' }),
      h('div', { class: 'lnk', text: url }),
      h('div', { class: 'mcek-row' },
        h('button', { class: 'secondary', type: 'button', text: '링크 복사', onclick: async () => {
          try { await navigator.clipboard.writeText(url); toast('링크를 복사했어요'); } catch (e) { toast('복사하지 못했어요. 링크를 길게 눌러 복사해 주세요'); }
        } }),
        h('button', { class: 'secondary', type: 'button', text: '새 사진 올리기', disabled: done >= total, onclick: () => uploadPending(ev, true) })))),
    bar, st,
    h('label', { class: 'check' }, auto, h('span', null, '새 사진 자동으로 올리기', h('small', { text: '앨범에 모인 사진을 바로 온라인 앨범에도 올려요.' }))),
    h('div', { class: 'mcek-row', style: 'margin-top:8px' }, h('button', { class: 'secondary', type: 'button', text: '온라인 앨범 지우기', onclick: () => deleteOnline(ev) })));
  return card;
}
async function toJpeg(blob) {
  if (blob.type === 'image/jpeg' && blob.size <= UPLOAD_MAX) return blob;
  const im = await blobImage(blob);
  try {
    let scale = Math.min(1, 2400 / Math.max(im.width, im.height)), q = 0.9, out = null;
    for (let t = 0; t < 8; t++) {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(im.width * scale)); c.height = Math.max(1, Math.round(im.height * scale));
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(im, 0, 0, c.width, c.height);
      out = await blobOf(c, 'image/jpeg', q);
      if (out && out.size <= UPLOAD_MAX) return out;
      if (q > 0.72) q -= 0.08; else scale *= 0.82;
    }
    throw Object.assign(new Error('too large'), { code: 'too_large' });
  } finally { try { im.close && im.close(); } catch (e) { /* ignore */ } }
}
let uploading = null;
async function uploadPending(ev, manual) {
  if (!online() || !realUser() || !ev.album) return;
  if (uploading) { uploading.again = true; return; }
  uploading = { again: false };
  const L = lib();
  try {
    do {
      uploading.again = false;
      const items = L ? (await L.list(owner(ev)).catch(() => [])).reverse() : [];
      const todo = items.filter((it) => !ev.uploaded[it.id]);
      for (const it of todo) {
        if (!ev.album) return;
        const r = await L.get(it.id).catch(() => null);
        if (!r || !r.blob) continue;
        const jpg = await toJpeg(r.blob);
        const res = await postPhoto(ev.album.id, jpg);
        ev.uploaded[it.id] = res.photoId; save();
        const done = items.filter((x) => ev.uploaded[x.id]).length;
        if (el.upStatus && el.upStatus.isConnected) el.upStatus.textContent = `${items.length}장 중 ${done}장 올렸어요`;
        if (el.upBar && el.upBar.isConnected) { el.upBar.firstChild.style.width = Math.round(done / items.length * 100) + '%'; el.upBar.setAttribute('aria-valuenow', String(done)); el.upBar.setAttribute('aria-valuemax', String(items.length)); }
      }
    } while (uploading.again);
    if (manual) toast('모두 올렸어요');
  } catch (e) {
    console.warn('[eventkit] upload', e && e.code);
    if (e && e.code === 'not_found') { ev.album = null; ev.uploaded = {}; save(); }
    toast(errText(e));
  } finally {
    uploading = null;
    if (cur && cur.ev === ev && MC.onScreen && MC.onScreen('s-evalbum')) renderAlbum();
  }
}
async function postPhoto(albumId, blob) {
  const b = B();
  const s = await b.session();
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const t = ctl ? setTimeout(() => ctl.abort(), 30000) : 0;
  let res;
  try {
    res = await window.fetch(b.apiBase + '/v1/album-upload?album=' + encodeURIComponent(albumId), {
      method: 'POST', headers: { Authorization: 'Bearer ' + s.access_token, 'Content-Type': 'image/jpeg' }, body: blob, signal: ctl ? ctl.signal : undefined });
  } catch (e) { throw Object.assign(new Error('network'), { code: e && e.name === 'AbortError' ? 'timeout' : 'network' }); }
  finally { if (t) clearTimeout(t); }
  let j = null; try { j = await res.json(); } catch (e) { j = null; }
  if (!res.ok || !j || !/^[A-Za-z0-9_-]{16}$/.test(j.photoId || '')) throw Object.assign(new Error('upload'), { code: (j && j.error) || (res.status === 429 ? 'rate_limited' : 'server') });
  return j;
}
async function deleteOnline(ev) {
  if (!ev.album) return;
  if (!confirmAsk('온라인 앨범을 지울까요? 링크로는 더 이상 볼 수 없어요. 이 기기의 사진은 그대로 있어요.')) return;
  try { await B().invoke('album-delete', { albumId: ev.album.id }); }
  catch (e) { if (!(e && e.code === 'not_found')) { toast(errText(e)); return; } }
  ev.album = null; ev.uploaded = {}; save();
  toast('온라인 앨범을 지웠어요');
  renderAlbum();
}

/* ---------------- 공유 앨범 (guest, ?album=<id>) ---------------- */
let guestId = null;
async function openGuest(id) {
  build();
  document.body.classList.add('mcek-guest');
  const sec = el.guest;
  sec.innerHTML = '';
  const wrap = h('div', { class: 'mcek' });
  sec.appendChild(wrap);
  MC.show('s-album');
  const calm = (t, sub) => { wrap.innerHTML = ''; wrap.append(heading('공유 앨범', null), h('div', { class: 'mcek-card' }, h('p', { class: 'mcek-calm', text: t }), sub ? h('p', { text: sub }) : null)); focusHead(sec); };
  if (!online()) { calm('이 앨범은 지금 열 수 없어요.', '앨범을 만든 분께 사진을 받아 주세요.'); return; }
  wrap.append(heading('공유 앨범', '불러오는 중…'));
  let data;
  try {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const t = ctl ? setTimeout(() => ctl.abort(), 15000) : 0;
    const res = await window.fetch(B().apiBase + '/v1/album-view', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ albumId: id }), signal: ctl ? ctl.signal : undefined });
    if (t) clearTimeout(t);
    data = await res.json().catch(() => null);
    if (!res.ok) { calm(res.status === 404 ? '앨범을 찾지 못했어요.' : res.status === 429 ? '잠시 뒤 다시 열어 주세요.' : '앨범을 불러오지 못했어요.', res.status === 404 ? '링크가 맞는지, 기간이 지나지 않았는지 확인해 주세요.' : null); return; }
  } catch (e) { calm('앨범을 불러오지 못했어요.', '인터넷 연결을 확인하고 다시 열어 주세요.'); return; }
  const A = data && data.album, photos = (data && Array.isArray(data.photos) ? data.photos : []).filter((p) => p && /^[A-Za-z0-9_-]{16}$/.test(p.id || ''));
  if (!A) { calm('앨범을 불러오지 못했어요.'); return; }
  const base = B().apiBase;
  const urlOf = (p) => base + '/album/' + id + '/' + p.id + '.jpg';
  const title = clean(A.title, 40) || '공유 앨범';
  try { document.title = title + ' · Moment Cut'; } catch (e) { /* ignore */ }
  wrap.innerHTML = '';
  const sub = [typeOf(A.eventType).name, fmtDate(A.date), clean(A.phrase, 60), `사진 ${photos.length}장`].filter(Boolean).join(' · ');
  wrap.appendChild(heading(title, sub));
  const fetchBlob = async (p) => { const r = await window.fetch(urlOf(p)); if (!r.ok) throw new Error('http ' + r.status); return r.blob(); };
  const zipBtn = h('button', { class: 'secondary', type: 'button', text: '모두 저장 (ZIP)', disabled: !photos.length });
  zipBtn.addEventListener('click', async () => {
    zipBtn.disabled = true; const old = zipBtn.textContent;
    try {
      const files = [];
      const list = photos.slice().reverse();
      for (let i = 0; i < list.length; i++) {
        zipBtn.textContent = `받는 중… ${i + 1}/${list.length}`;
        try { files.push({ name: `${fileSafe(title)}-${String(i + 1).padStart(3, '0')}.jpg`, data: await fetchBlob(list[i]), date: new Date(list[i].ts || Date.now()) }); } catch (e) { /* skip one */ }
      }
      if (!files.length) throw new Error('none');
      await MC.saveBlob(await zip(files), `${fileSafe(title)}-${files.length}장.zip`);
      if (files.length < list.length) toast(`${list.length - files.length}장은 받지 못했어요`);
    } catch (e) { toast('사진을 받지 못했어요. 인터넷 연결을 확인해 주세요'); }
    finally { zipBtn.disabled = false; zipBtn.textContent = old; }
  });
  wrap.appendChild(h('div', { class: 'mcek-row', style: 'margin-bottom:14px' },
    h('button', { class: 'primary', type: 'button', text: '▶ 슬라이드쇼', disabled: !photos.length, onclick: () => slideshow(photos.map((p) => ({ url: urlOf(p) }))) }), zipBtn));
  const grid = h('div', { class: 'mcek-grid', role: 'group', 'aria-label': '앨범 사진' });
  const view = (i) => {
    const p = photos[i]; if (!p) return;
    openViewer({ src: urlOf(p), cap: `${i + 1} / ${photos.length}`, name: `${fileSafe(title)}-${String(photos.length - i).padStart(3, '0')}.jpg`, fetch: () => fetchBlob(p),
      prev: i > 0 ? () => view(i - 1) : null, next: i < photos.length - 1 ? () => view(i + 1) : null });
  };
  photos.forEach((p, i) => grid.appendChild(h('button', { type: 'button', 'aria-label': `사진 ${i + 1} 크게 보기`, onclick: () => view(i) },
    h('img', { src: urlOf(p), alt: '', loading: 'lazy', decoding: 'async' }))));
  wrap.appendChild(h('div', { class: 'mcek-card' }, photos.length ? grid : h('div', { class: 'mcek-empty', text: '아직 올라온 사진이 없어요. 조금 뒤 다시 열어 주세요.' })));
  wrap.appendChild(h('p', { class: 'mcek-head', style: 'display:block;color:var(--mc-muted);font-size:var(--mc-fs-xs,12px)', text:
    (A.expiresAt ? new Date(A.expiresAt).toLocaleDateString((window.MC && window.MC.lang && window.MC.lang() === 'en' ? 'en-US' : 'ko-KR')) + '까지 볼 수 있어요. ' : '') + 'Moment Cut으로 만든 앨범이에요.' }));
  focusHead(sec);
}

/* ================= collecting the event's 4-cuts ================= */
const shotIds = new WeakMap(); let shotN = 0;
const sid = (c) => { if (!c || typeof c !== 'object') return 0; if (!shotIds.has(c)) shotIds.set(c, ++shotN); return shotIds.get(c); };
const sessions = new Map();   // session key (the 4 chosen shots) → {item id, sig}
let capT = null, capBusy = false, capAgain = false;
function collecting() {
  const ev = activeEv();
  if (!ev || !ev.collect || !lib()) return null;
  const q = qs();
  if (q.has('get') || q.has('join') || q.has('album')) return null;
  if (document.body.classList.contains('mc-framegen')) return null;
  try { if (MC.gallery && MC.gallery._guest && MC.gallery._guest.on) return null; } catch (e) { /* ignore */ }
  const st = MC.state;
  if (!st || !Array.isArray(st.selected) || st.selected.length !== nPhotos() || !st.selected.every((i) => st.shots && st.shots[i])) return null;
  return ev;
}
function sigNow() { const st = MC.state; try { return JSON.stringify([st.cfg, st.stickers, st.edition, !!st.bgImg]); } catch (e) { return String(Date.now()); } }
function scheduleCapture(ms) { clearTimeout(capT); capT = setTimeout(captureNow, ms); }
async function captureNow() {
  const ev = collecting();
  if (!ev) return null;
  if (capBusy) { capAgain = true; return null; }
  const st = MC.state;
  const key = ev.id + '|' + st.selected.map((i) => sid(st.shots[i])).join(',');
  const sig = sigNow(), prev = sessions.get(key);
  if (prev && prev.sig === sig) return null;
  capBusy = true;
  try {
    let c;
    try { c = MC.exportCanvas(); } catch (e) { return null; }
    try { const x = c.getContext('2d'); x.setTransform(1, 0, 0, 1, 0, 0); x.globalCompositeOperation = 'destination-over'; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.globalCompositeOperation = 'source-over'; } catch (e) { /* ignore */ }
    const blob = await blobOf(c, 'image/jpeg', 0.9);
    if (!blob) return null;
    const thumb = await thumbOf(c, c.width, c.height);
    const item = await lib().add(blob, { owner: owner(ev), w: c.width, h: c.height, thumb, layout: st.cfg.layout, edition: st.edition, via: 'event' });
    sessions.set(key, { id: item.id, sig });
    if (prev && prev.id) {      // keep only the newest version of the same 4-cut
      try { await lib().remove([prev.id]); } catch (e) { /* ignore */ }
      if (ev.uploaded[prev.id]) delete ev.uploaded[prev.id];
    }
    afterAdd(ev);
    return item;
  } catch (e) {
    if (e && e.name === 'LibraryFull') toast('보관함이 가득 차서 행사 앨범에 담지 못했어요. 갤러리에서 안 쓰는 사진을 지워 주세요');
    else if (e && e.name === 'QuotaExceededError') toast('기기 저장 공간이 부족해서 행사 앨범에 담지 못했어요');
    else console.warn('[eventkit] capture', e);
    return null;
  } finally {
    capBusy = false;
    if (capAgain) { capAgain = false; scheduleCapture(300); }
  }
}
let afterT = null;
function afterAdd(ev) {
  refreshHome();
  clearTimeout(afterT);
  afterT = setTimeout(() => {
    if (cur && cur.ev === ev && MC.onScreen && MC.onScreen('s-evalbum')) renderAlbum();
    if (ev.album && ev.autoUpload) uploadPending(ev);
  }, 400);
}
// photos guests send to the 손님 갤러리 (js/gallery.js) join the album too
const seenGuest = new WeakSet();
async function pollGuests() {
  const ev = activeEv();
  if (!ev || !ev.collect || !lib()) return;
  let photos = null;
  try { photos = MC.gallery && MC.gallery._host && MC.gallery._host.photos; } catch (e) { photos = null; }
  if (!Array.isArray(photos)) return;
  for (const p of photos) {
    if (!p || !p.blob || seenGuest.has(p)) continue;
    seenGuest.add(p);
    try {
      let meta = { owner: owner(ev), via: 'guest', edition: MC.state && MC.state.edition };
      const im = await Promise.race([blobImage(p.blob).catch(() => null), new Promise((r) => setTimeout(() => r(null), 8000))]);
      if (!im || !im.width) continue;          // not a picture we can show
      meta = Object.assign(meta, { w: im.width, h: im.height, thumb: await thumbOf(im, im.width, im.height) });
      try { im.close && im.close(); } catch (e) { /* ignore */ }
      await lib().add(p.blob, meta); afterAdd(ev);
    }
    catch (e) { if (e && e.name === 'LibraryFull') { toast('보관함이 가득 차서 손님 사진을 행사 앨범에 담지 못했어요'); return; } }
  }
}
function wireCapture() {
  MC.hooks.onEditor.push(() => { if (collecting()) scheduleCapture(1200); });
  // after saving / sharing / printing, and after a pause in decorating, keep the newest version
  document.addEventListener('click', (e) => {
    const t = e.target && e.target.closest ? e.target.closest('#saveBtn,#jpgBtn,#qrBtn,#copyBtn,#printBtn,#vidBtn') : null;
    if (t && collecting()) scheduleCapture(700);
  }, true);
  const idle = () => { if (MC.onScreen && MC.onScreen('s-edit') && collecting()) scheduleCapture(2500); };
  ['pointerup', 'keyup', 'change'].forEach((t) => document.addEventListener(t, idle, { capture: true, passive: true }));
  MC.hooks.onShow.push((id) => {
    if (id !== 's-edit') clearTimeout(capT);
    if (id !== 's-album') document.body.classList.remove('mcek-guest');
    if (id !== 's-evalbum') { revoke(); }
    if (id === 's-intro' || id === 's-together') refreshHome();
  });
  setInterval(pollGuests, 2000);
}

/* ================= entries: 함께 tab (행사 group) ================= */
// With js/shell.js: two cards in 함께 > 행사 — 행사 맞춤 (my events + wizard) and 행사 앨범 (only once an event exists).
// Without the shell's tab option (older shell): one home card and a 설정 section, as before.
let card = null, albumCard = null, setBox = null, tabbedShell = false;
function cardDesc() {
  const ev = activeEv();
  return ev ? `"${ev.name}" 앨범에 모으는 중이에요` : '결혼식·교회·회사 행사 프레임과 공유 앨범';
}
function albumEv() { return activeEv() || store.events[0] || null; }
function albumDesc() {
  const ev = albumEv();
  if (!ev) return '';
  return activeEv() ? `"${ev.name}" 사진을 모으고 있어요` : `"${ev.name}" 사진을 모아 보고 내려받아요`;
}
function refreshHome() {
  try { if (card && card.update) card.update(tabbed() ? { desc: activeEv() ? cardDesc() : '행사 종류에 맞춘 로고·문구 프레임을 만들어요' } : { desc: cardDesc(), badge: activeEv() ? '모으는 중' : '' }); } catch (e) { /* ignore */ }
  try { if (albumCard && albumCard.update) albumCard.update({ desc: albumDesc(), badge: activeEv() ? '모으는 중' : '' }); } catch (e) { /* ignore */ }
  drawSettings();
}
const tabbed = () => tabbedShell;
function addEntry() {
  const S = MC.shell;
  if (!S || typeof S.addHomeCard !== 'function') return;
  // the shell with tabs exposes openSettings(); its addHomeCard takes {tab, group}
  tabbedShell = typeof S.openSettings === 'function';
  if (tabbedShell) {
    try {
      card = S.addHomeCard({ id: 'eventkit', tab: 'together', group: 'event', order: 3, icon: '💐', title: '행사 맞춤', desc: '행사 종류에 맞춘 로고·문구 프레임을 만들어요',
        label: '행사 맞춤: 행사 프레임과 공유 앨범 만들기', onClick: () => openKit() });
      albumCard = S.addHomeCard({ id: 'evalbum', tab: 'together', group: 'event', order: 4, icon: '🖼️', title: '행사 앨범', desc: albumDesc(),
        when: () => store.events.length > 0, onClick: () => { const ev = albumEv(); if (ev) openAlbum(ev.id); else openKit(); } });
    } catch (e) { console.warn('[eventkit] cards', e); }
    refreshHome();
    return;
  }
  try { card = S.addHomeCard({ id: 'eventkit', icon: '💐', title: '행사 맞춤', desc: cardDesc(), badge: activeEv() ? '모으는 중' : '', order: 12, label: '행사 맞춤: 행사 프레임과 공유 앨범 만들기', onClick: () => (activeEv() ? openAlbum(activeEv().id) : openKit()) }); }
  catch (e) { console.warn('[eventkit] home card', e); }
  if (typeof S.addSettingsSection === 'function') {
    setBox = h('div');
    try { S.addSettingsSection('행사 맞춤', setBox); } catch (e) { setBox = null; }
    drawSettings();
  }
}
function drawSettings() {
  if (!setBox) return;
  setBox.innerHTML = '';
  const ev = activeEv();
  setBox.append(
    h('p', { text: ev ? `"${ev.name}" 행사 앨범에 사진을 모으고 있어요.` : '행사 종류에 맞춘 로고·문구 프레임과, 그날의 네컷을 모으는 행사 앨범을 만들어요.' }),
    h('div', { class: 'mcek-row' },
      h('button', { class: 'secondary', type: 'button', text: '행사 맞춤 열기', onclick: () => openKit() }),
      store.events.length ? h('button', { class: 'secondary', type: 'button', text: '행사 앨범 보기', onclick: () => openAlbum((ev || store.events[0]).id) }) : null));
}

/* ================= wiring ================= */
MC.hooks.route.push((params) => {
  const id = params.get('album');
  if (!id || !ALBUM_RE.test(id) || params.has('get') || params.has('join')) return false;
  guestId = id;
  return true;
});
wireCapture();
MC.onReady(() => {
  build();
  addEntry();
  if (guestId) openGuest(guestId);
});

MC.eventkit = {
  open: openKit, openAlbum, events: () => store.events.map((e) => Object.assign({}, e)), active: () => (activeEv() ? Object.assign({}, activeEv()) : null), zip,
  _t: { buildCfg, overlayCanvas, makeFrame, createEvent, captureNow, collecting, sanitizeEvent, crc32, zip, toJpeg, uploadPending, setCollect,
    reload: () => { store = load(); }, store: () => store, TYPES, textOn, brandLine, openGuest, sessions }
};
})();

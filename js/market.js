/* Moment Cut · 프레임 마켓 / 나눔터 — load after js/frametab.js, js/shell.js, js/wallet.js (and js/account.js).
 *
 * Where it lives: the 프레임 tab gets a two-way switch at the top — "내 프레임 | 프레임 마켓". Frames you get from the
 * market land in 내 프레임 in the same tab, so browsing, buying and shooting with a frame stay in one place, and the
 * bottom bar keeps its five tabs. The switch hides while a frame is being edited. Without the shell / frame tab, the
 * market opens on its own screen (<section id="s-market">) through MC.market.open().
 *
 *   둘러보기   새로 올라온 · 인기 · 무료 나눔 · 받은 프레임, edition filter, search; cards with the creator's thumbnail
 *   자세히     thumbnail + a live preview drawn here from the listing's cfg (MC._studio.renderPreview, sample photos; frame
 *              pictures and logos come only with the frame), 받기 / N 크레딧으로 사기 / 내 프레임에 넣기, 좋아요, 후기,
 *              신고, 이 판매자 숨기기 (this device), seller: 고치기 · 내리기, admins: 숨기기 · 차단 · 다시 보이기
 *   올리기     pick a 내 프레임, title, description, tags, price (0 = 무료 나눔), "직접 만들었어요" check; the file is the same
 *              momentcut-frame JSON as 파일로 내보내기, checked again by the server (server/src/market.js)
 * Purchases are one server transaction (balance ↓, creator share ↑, commission recorded, license) — see server/MARKET.md.
 * Not configured → the switch still shows 프레임 마켓 with one calm "준비 중" line; nothing else changes.
 *
 * API: MC.market = { open(view?), close(), isOpen(), refresh(), renderOwned(container), renderSales(container), _t }
 */
(() => {
'use strict';
const MC = window.MC;
if (!MC || !MC.hooks) return;
const MCFG = (window.MC_CONFIG && window.MC_CONFIG.MARKET) || { ENABLED: true, PRICE_STEPS: [0, 300, 500, 1000, 1500, 2000, 3000, 5000] };
if (MCFG.ENABLED === false) return;
const LS_GOT = 'momentcut:market:got', LS_HIDE = 'momentcut:market:hidden-sellers', LS_VIEW = 'momentcut:market:v1';

/* ---------- helpers ---------- */
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const k in attrs || {}) {
    const v = attrs[k];
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'disabled' || k === 'value') e[k] = v;
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c);
  return e;
}
const B = () => (MC.backend && MC.backend.configured ? MC.backend : null);
const S = () => MC._studio || null;
const signedIn = () => { try { return !!(MC.auth && MC.auth.signedIn && MC.auth.signedIn()); } catch (e) { return false; } };
const toast = (t) => { try { MC.toast(t); } catch (e) { /* ignore */ } };
const cr = (n) => (Number(n) || 0).toLocaleString('ko-KR') + ' 크레딧';
const lsJ = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || 'null') || d; } catch (e) { return d; } };
const lsS = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } };
const pageURL = (name) => { let b = ''; try { b = MC.appBase(); } catch (e) { b = ''; } return b.replace(/[^/]*$/, '') + name; };
const edName = (e) => { const E = MC.ED && MC.ED[e]; return E ? (E.emoji ? E.emoji + ' ' : '') + E.name : ''; };
const LAYN = { strip: '세로', wide: '가로', square: '사각형' };
function errText(e) {
  const c = e && e.code;
  const own = { bad_frame: '이 프레임은 올릴 수 없어요. 글자에 링크나 기호(<, >)가 있으면 빼 주세요.', bad_title: '제목을 2글자 이상 적어 주세요.', bad_price: '가격을 다시 골라 주세요.',
    seller_required: '판매자 이름과 판매자 약관 동의가 먼저 필요해요.', too_many_items: '올릴 수 있는 프레임 수를 다 썼어요. 안 쓰는 프레임을 내려 주세요.', daily_cap: '오늘은 더 올릴 수 없어요. 내일 다시 해 주세요.',
    storage_full: '마켓 저장 공간이 가득 찼어요.', too_large: '프레임 파일이 너무 커요. 그림이나 로고를 더 작은 이미지로 바꿔 주세요.', bad_image: '미리보기를 만들지 못했어요.',
    license_required: '먼저 받거나 사야 해요.', not_available: '지금은 받을 수 없는 프레임이에요.', price_changed: '가격이 바뀌었어요. 다시 확인해 주세요.', own_item: '내가 올린 프레임이에요.',
    blocked: '운영 정책에 따라 내려간 프레임이에요.', forbidden: '권한이 없어요.', not_found: '프레임을 찾지 못했어요.', login_required: '로그인이 필요해요.' };
  if (own[c]) return own[c];
  if (MC.wallet && MC.wallet.errText) return MC.wallet.errText(e);
  if (c === 'not_configured') return '아직 준비 중이에요.';
  if (c === 'network' || c === 'timeout') return '인터넷 연결을 확인해 주세요.';
  return '잠시 뒤 다시 해 주세요.';
}
async function call(name, body) { return B().invoke(name, body || {}); }
// Raw-body Worker call (uploads are bigger than invoke's JSON limit on the server).
async function rawCall(name, text) {
  const s = await B().session();
  const r = await fetch(B().apiBase + '/v1/' + name, { method: 'POST', headers: { Authorization: 'Bearer ' + s.access_token, 'Content-Type': 'application/json' }, body: text });
  let j = null; try { j = await r.json(); } catch (e) { j = null; }
  if (!r.ok) throw Object.assign(new Error((j && j.message) || 'HTTP ' + r.status), { code: (j && j.error) || 'server', status: r.status });
  return j || {};
}
const thumbURL = (it) => (B() ? B().apiBase + it.thumb : '');
function needLogin() {
  if (signedIn()) return false;
  toast('로그인하면 프레임을 받고 올릴 수 있어요');
  try { MC.auth.open(); } catch (e) { /* ignore */ }
  return true;
}
const hiddenSellers = () => new Set(lsJ(LS_HIDE, []));
const got = () => lsJ(LS_GOT, {});
function samples() {
  try { if (MC.frameTab && MC.frameTab._t && MC.frameTab._t.sampleImages) return MC.frameTab._t.sampleImages(); } catch (e) { /* ignore */ }
  return [];
}

/* ---------- dialogs ---------- */
let dlg = null;
function openDialog(label, build, opts) {
  closeDialog();
  const last = document.activeElement;
  const card = h('div', { class: 'modal-card mkt-card' + ((opts && opts.wide) ? ' wide' : '') });
  const wrap = h('div', { class: 'modal mkt-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': label }, card);
  const close = () => { if (dlg !== d) return; wrap.remove(); dlg = null; try { last && last.focus && last.focus(); } catch (e) { /* ignore */ } if (opts && opts.onClose) opts.onClose(); };
  const d = { wrap, card, close };
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  wrap.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  card.appendChild(h('button', { type: 'button', class: 'mkt-x', 'aria-label': '닫기', text: '×', onclick: close }));
  build(card, close);
  document.body.appendChild(wrap);
  dlg = d;
  setTimeout(() => { const f = card.querySelector('[data-focus]') || card.querySelector('button.primary,button:not(.mkt-x),input'); try { f && f.focus(); } catch (e) { /* ignore */ } }, 30);
  return d;
}
function closeDialog() { if (dlg) dlg.close(); }
function ask(title, lines, okText, danger) {
  return new Promise((res) => {
    let done = false;
    const fin = (v) => { if (done) return; done = true; res(v); };
    openDialog(title, (card, close) => {
      card.append(h('h2', { text: title }), ...lines.map((l) => h('p', { class: 'mkt-p', text: l })),
        h('div', { class: 'mkt-btns' }, h('button', { type: 'button', class: 'secondary', text: '취소', onclick: () => { fin(false); close(); } }),
          h('button', { type: 'button', class: 'primary' + (danger ? ' mkt-danger' : ''), 'data-focus': '', text: okText, onclick: () => { fin(true); close(); } })));
    }, { onClose: () => fin(false) });
  });
}

/* ---------- CSS ---------- */
const CSS = `
.mkt-switch{display:flex;justify-content:center;margin:2px auto 10px;max-width:420px}
.mkt-switch .seg{width:100%;display:grid;grid-template-columns:1fr 1fr}
.mkt-switch button{min-height:44px}
body.mkt-editing .mkt-switch{display:none}
.mkt{max-width:1100px;margin:0 auto;padding:0 4px 12px;text-align:left}
.mkt-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin-bottom:10px}
.mkt-head h2{margin:0;font-size:var(--mc-fs-xl,22px)}
.mkt-head .sp{flex:1 1 auto}
.mkt-badge{display:inline-flex;align-items:center;min-height:26px;padding:2px 10px;border-radius:var(--mc-r-pill,999px);border:1px dashed var(--mc-gold,#f2c14e);color:var(--mc-gold,#f2c14e);font-size:var(--mc-fs-xs,12px)}
.mkt-bal{min-height:44px;padding:6px 14px;border-radius:var(--mc-r-pill,999px);border:1px solid var(--mc-border-strong,rgba(255,255,255,.25));background:var(--mc-surface,rgba(255,255,255,.08));color:var(--mc-text,#fff);font:inherit;font-size:var(--mc-fs-sm,13px);font-variant-numeric:tabular-nums;cursor:pointer}
.mkt-bal:focus-visible,.mkt-cardbtn:focus-visible{outline:2px solid var(--mc-focus,#f2c14e);outline-offset:2px}
.mkt-tools{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px}
.mkt-tools input[type=search]{flex:1 1 200px;min-height:44px;padding:8px 14px;border-radius:var(--mc-r-pill,999px);border:1px solid var(--mc-border-strong,rgba(255,255,255,.25));background:var(--mc-sunken,rgba(0,0,0,.25));color:var(--mc-text,#fff);font:inherit}
.mkt-tools select{min-height:44px;padding:6px 10px;border-radius:var(--mc-r-sm,10px);border:1px solid var(--mc-border-strong,rgba(255,255,255,.25));background:var(--mc-sunken,rgba(0,0,0,.25));color:var(--mc-text,#fff);font:inherit}
.mkt-sorts{display:flex;gap:4px;flex-wrap:wrap}
.mkt-sorts button{min-height:44px;padding:6px 14px;border-radius:var(--mc-r-pill,999px);border:1px solid var(--mc-border,rgba(255,255,255,.15));background:none;color:var(--mc-muted,#bbb);font:inherit;font-size:var(--mc-fs-sm,13px);cursor:pointer}
.mkt-sorts button[aria-pressed="true"]{border-color:var(--mc-gold,#f2c14e);color:var(--mc-text,#fff);background:var(--mc-sel-bg,rgba(242,193,78,.1))}
.mkt-grid{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:12px}
.mkt-cardbtn{display:flex;flex-direction:column;width:100%;height:100%;padding:0;border-radius:var(--mc-r-md,12px);overflow:hidden;border:1px solid var(--mc-border,rgba(255,255,255,.12));background:var(--mc-surface,rgba(255,255,255,.06));color:var(--mc-text,#fff);font:inherit;text-align:left;cursor:pointer;transition:transform .15s,border-color .15s}
.mkt-cardbtn:hover{border-color:var(--mc-border-strong,rgba(255,255,255,.3));transform:translateY(-2px)}
.mkt-th{display:flex;align-items:center;justify-content:center;height:200px;background:var(--mc-sunken,rgba(0,0,0,.25))}
.mkt-th img{max-width:100%;max-height:100%;object-fit:contain}
.mkt-meta{display:flex;flex-direction:column;gap:2px;padding:8px 10px 10px}
.mkt-meta b{font-size:var(--mc-fs-sm,14px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mkt-meta small{color:var(--mc-muted,#bbb);font-size:var(--mc-fs-xs,12px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mkt-price{align-self:flex-start;margin-top:4px;padding:2px 9px;border-radius:var(--mc-r-pill,999px);background:var(--mc-surface-2,rgba(255,255,255,.1));font-size:var(--mc-fs-xs,12px);font-variant-numeric:tabular-nums}
.mkt-price.free{background:none;border:1px solid var(--mc-gold,#f2c14e);color:var(--mc-gold,#f2c14e)}
.mkt-price.own{background:var(--mc-gold,#f2c14e);color:var(--mc-on-gold,#1a1838)}
.mkt-calm{color:var(--mc-muted,#bbb);font-size:var(--mc-fs-sm,13px);margin:8px 0}
.mkt-more{display:flex;justify-content:center;margin-top:12px}
.mkt-modal .modal-card.mkt-card{text-align:left;max-width:520px}
.mkt-modal .modal-card.mkt-card.wide{max-width:880px}
.mkt-x{position:absolute;top:8px;right:8px;width:44px;height:44px;border:0;border-radius:50%;background:none;color:var(--mc-text,#fff);font-size:24px;cursor:pointer;z-index:1}
.mkt-p{margin:6px 0;color:var(--mc-muted,#bbb);font-size:var(--mc-fs-sm,14px)}
.mkt-btns{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;margin-top:14px}
.mkt-btns button{min-height:44px}
.mkt-danger{background:var(--mc-danger,#e8456b)!important;border-color:var(--mc-danger,#e8456b)!important}
.mkt-det{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.1fr);gap:18px}
.mkt-prev{display:flex;flex-direction:column;gap:8px;align-items:center}
.mkt-prev .stage{display:flex;align-items:center;justify-content:center;width:100%;height:min(52vh,440px);border-radius:var(--mc-r-md,12px);background:var(--mc-sunken,rgba(0,0,0,.25))}
.mkt-prev .stage img,.mkt-prev .stage canvas{max-width:100%;max-height:100%;object-fit:contain}
.mkt-prev .seg button{min-height:40px;font-size:var(--mc-fs-xs,12px)}
.mkt-info h2{margin:0 36px 2px 0;font-size:var(--mc-fs-xl,22px)}
.mkt-info .by{color:var(--mc-muted,#bbb);font-size:var(--mc-fs-sm,13px);margin:0 0 8px}
.mkt-info .desc{white-space:pre-wrap;font-size:var(--mc-fs-sm,14px);margin:8px 0}
.mkt-tags{display:flex;gap:6px;flex-wrap:wrap}
.mkt-tags span{font-size:var(--mc-fs-xs,12px);padding:2px 9px;border-radius:var(--mc-r-pill,999px);border:1px solid var(--mc-border,rgba(255,255,255,.15));color:var(--mc-muted,#bbb)}
.mkt-actions{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}
.mkt-actions button{min-height:44px}
.mkt-note{font-size:var(--mc-fs-xs,12px);color:var(--mc-faint,var(--mc-muted,#999));margin:4px 0}
.mkt-revs{list-style:none;margin:8px 0 0;padding:0;display:flex;flex-direction:column;gap:8px;max-height:190px;overflow:auto}
.mkt-revs li{padding:8px 10px;border-radius:var(--mc-r-sm,10px);background:var(--mc-surface-2,rgba(255,255,255,.05));font-size:var(--mc-fs-sm,13px)}
.mkt-revs small{color:var(--mc-muted,#bbb)}
.mkt-form{display:flex;flex-direction:column;gap:10px}
.mkt-form label.f{display:flex;flex-direction:column;gap:4px;font-size:var(--mc-fs-xs,12px);color:var(--mc-muted,#bbb)}
.mkt-form input[type=text],.mkt-form textarea,.mkt-form select,.mkt-rev textarea,.mkt-rev select{min-height:44px;padding:8px 12px;border-radius:var(--mc-r-sm,10px);border:1px solid var(--mc-border-strong,rgba(255,255,255,.25));background:var(--mc-sunken,rgba(0,0,0,.25));color:var(--mc-text,#fff);font:inherit;font-size:var(--mc-fs-sm,14px)}
.mkt-form textarea,.mkt-rev textarea{min-height:60px;resize:vertical}
.mkt-two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.mkt-pick{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px;max-height:220px;overflow:auto}
.mkt-pick button{display:flex;flex-direction:column;align-items:center;gap:4px;width:100%;min-height:44px;padding:6px;border-radius:var(--mc-r-sm,10px);border:1px solid var(--mc-border,rgba(255,255,255,.15));background:var(--mc-surface-2,rgba(255,255,255,.05));color:var(--mc-text,#fff);font:inherit;font-size:11px;cursor:pointer}
.mkt-pick button[aria-pressed="true"]{border-color:var(--mc-gold,#f2c14e);box-shadow:0 0 0 2px var(--mc-gold,#f2c14e)}
.mkt-pick canvas{max-width:100%;height:96px;object-fit:contain}
.mkt-form .check,.mkt-rev .check{display:flex;gap:8px;align-items:flex-start;min-height:44px;font-size:var(--mc-fs-sm,13px);color:var(--mc-text,#fff)}
.mkt-form .check input{width:20px;height:20px;margin-top:2px;flex:none}
.mkt-msg{min-height:1.2em;margin:0;font-size:var(--mc-fs-sm,13px);color:var(--mc-gold,#f2c14e)}
.mkt-rows{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.mkt-rows li{display:grid;grid-template-columns:56px minmax(0,1fr) auto;gap:10px;align-items:center;padding:6px;border-radius:var(--mc-r-sm,10px);background:var(--mc-surface-2,rgba(255,255,255,.05))}
.mkt-rows img{width:56px;height:56px;object-fit:contain;background:var(--mc-sunken,rgba(0,0,0,.25));border-radius:8px}
.mkt-rows small{display:block;color:var(--mc-muted,#bbb);font-size:var(--mc-fs-xs,12px)}
.mkt-rows button{min-height:40px;padding:4px 12px;font-size:var(--mc-fs-xs,12px)}
.mkt-sum{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:8px 0}
.mkt-sum div{padding:10px;border-radius:var(--mc-r-sm,10px);background:var(--mc-surface-2,rgba(255,255,255,.05));font-size:var(--mc-fs-xs,12px);color:var(--mc-muted,#bbb)}
.mkt-sum b{display:block;font-size:var(--mc-fs-md,16px);color:var(--mc-text,#fff);font-variant-numeric:tabular-nums}
#s-market .mkt{padding-top:8px}
@media (max-width:760px){.mkt-det{grid-template-columns:1fr}.mkt-prev .stage{height:min(40vh,320px)}.mkt-two{grid-template-columns:1fr}}
@media (max-width:480px){.mkt-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.mkt-th{height:160px}.mkt-sum{grid-template-columns:1fr 1fr}}
@media (prefers-reduced-motion: reduce){.mkt-cardbtn{transition:none}.mkt-cardbtn:hover{transform:none}}
`;

/* ---------- placement ---------- */
let host = null, sec = null, ftBox = null, view = null, switchEl = null, open_ = false, ownScreen = false;
const prefs = lsJ(LS_VIEW, {});
function mount() {
  if (host) return;
  const st = document.createElement('style'); st.textContent = CSS; (document.head || document.body).appendChild(st);
  sec = document.getElementById('s-frametab');
  ftBox = document.getElementById('mcsFrameTab');
  if (!sec || !ftBox) {
    ownScreen = true;
    sec = h('section', { class: 'screen', id: 's-market', 'aria-label': '프레임 마켓' });
    const main = document.querySelector('main') || document.body;
    main.appendChild(sec);
  }
  host = h('div', { class: 'mkt', id: 'mktView', hidden: !ownScreen });
  if (!ownScreen) {
    switchEl = h('div', { class: 'mkt-switch' }, h('div', { class: 'seg', role: 'tablist', 'aria-label': '프레임 보기' },
      h('button', { type: 'button', role: 'tab', 'data-v': 'mine', text: '내 프레임', onclick: () => setOpen(false, true) }),
      h('button', { type: 'button', role: 'tab', 'data-v': 'market', text: '프레임 마켓', onclick: () => setOpen(true, true) })));
    sec.insertBefore(switchEl, sec.firstChild);
    sec.appendChild(host);
    // the frame editor needs the whole screen: hide the switch (and the market) while it edits
    try {
      const mo = new MutationObserver(() => syncEditing());
      mo.observe(ftBox, { subtree: true, attributes: true, attributeFilter: ['class'], childList: true });
    } catch (e) { /* ignore */ }
    syncEditing();
    setOpen(!!prefs.open, false);
  } else sec.appendChild(host);
}
function editing() { try { return !!(MC.frameTab && MC.frameTab.mode && MC.frameTab.mode() === 'edit'); } catch (e) { return false; } }
function syncEditing() {
  const ed = editing();
  document.body.classList.toggle('mkt-editing', ed);
  if (ed && open_) setOpen(false, false);
}
function setOpen(on, focus) {
  open_ = !!on;
  prefs.open = open_; lsS(LS_VIEW, prefs);
  if (ownScreen) return;
  ftBox.hidden = open_;
  host.hidden = !open_;
  if (switchEl) switchEl.querySelectorAll('button').forEach((b) => { const sel = (b.dataset.v === 'market') === open_; b.setAttribute('aria-selected', sel ? 'true' : 'false'); b.classList.toggle('on', sel); b.tabIndex = sel ? 0 : -1; });
  if (open_) { renderBrowse(); try { if (MC.ambience && MC.ambience.reset) MC.ambience.reset(); } catch (e) { /* ignore */ } }
  else { try { if (MC.ambience && MC.ambience.auto) MC.ambience.auto(); } catch (e) { /* ignore */ } }
  if (focus) { const t = open_ ? host.querySelector('h2') : null; if (t) { t.tabIndex = -1; try { t.focus({ preventScroll: true }); } catch (e) { /* ignore */ } } }
}
function open(v) {
  mount();
  if (v) q.sort = v;
  if (ownScreen) { MC.show('s-market'); renderBrowse(); return; }
  if (MC.shell && MC.shell.tab && MC.shell.tab() !== 'frame') MC.shell.go('frame');
  setOpen(true, true);
}

/* ---------- browse ---------- */
const q = { sort: 'new', edition: '', text: '', offset: 0 };
let items = [], next = null, testMode = true, browseEl = null, listSeq = 0;
function renderBrowse() {
  if (!host) return;
  host.innerHTML = '';
  if (!B()) {
    host.append(h('div', { class: 'mkt-head' }, h('h2', { text: '프레임 마켓' })),
      h('p', { class: 'mkt-calm', text: '프레임 마켓은 준비 중이에요. 열리면 다른 사람이 만든 프레임을 받아 쓰고, 내 프레임도 나눌 수 있어요.' }));
    return;
  }
  const bal = h('button', { type: 'button', class: 'mkt-bal', text: '💳 크레딧', onclick: () => { if (needLogin()) return; if (MC.account) MC.account.open('wallet'); } });
  const syncBal = () => { const s = MC.wallet && MC.wallet.state && MC.wallet.state(); bal.textContent = signedIn() ? '💳 ' + (s ? cr(s.balance) : '크레딧') : '💳 크레딧'; bal.setAttribute('aria-label', '내 크레딧' + (s ? ' ' + cr(s.balance) : '')); };
  syncBal();
  if (MC.wallet && MC.wallet.onChange && !renderBrowse._sub) renderBrowse._sub = MC.wallet.onChange(() => { const b = host.querySelector('.mkt-bal'); if (b) b.dispatchEvent(new Event('mkt-sync')); });
  bal.addEventListener('mkt-sync', syncBal);
  const badge = h('span', { class: 'mkt-badge', text: '테스트', title: '테스트 모드: 실제 결제가 되지 않아요', hidden: !testMode });
  host.appendChild(h('div', { class: 'mkt-head' }, h('h2', { id: 'mktTitle', text: '프레임 마켓' }), badge, h('span', { class: 'sp' }), bal,
    h('button', { type: 'button', class: 'primary', text: '＋ 내 프레임 올리기', onclick: () => openUpload() })));
  const search = h('input', { type: 'search', placeholder: '프레임, 태그, 만든 사람 검색', 'aria-label': '프레임 검색', value: q.text, maxlength: '40' });
  let st = 0;
  search.addEventListener('input', () => { clearTimeout(st); st = setTimeout(() => { q.text = search.value.trim(); reload(); }, 350); });
  const sorts = h('div', { class: 'mkt-sorts', role: 'group', 'aria-label': '정렬' });
  [['new', '새로 올라온'], ['popular', '인기'], ['free', '무료 나눔'], ['owned', '받은 프레임']].forEach(([v, t]) => sorts.appendChild(h('button', { type: 'button', 'data-v': v, text: t, 'aria-pressed': q.sort === v ? 'true' : 'false',
    onclick: () => { if (v === 'owned' && needLogin()) return; q.sort = v; sorts.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === v ? 'true' : 'false')); reload(); } })));
  const ed = h('select', { 'aria-label': '에디션' }, h('option', { value: '', text: '모든 에디션' }), Object.keys(MC.ED || {}).map((k) => h('option', { value: k, text: edName(k) })));
  ed.value = q.edition;
  ed.addEventListener('change', () => { q.edition = ed.value; reload(); });
  host.appendChild(h('div', { class: 'mkt-tools' }, search, sorts, ed));
  browseEl = h('div', { 'aria-live': 'polite' });
  host.appendChild(browseEl);
  reload();
}
function reload() { q.offset = 0; items = []; next = null; loadList(); }
async function loadList() {
  if (!browseEl) return;
  const seq = ++listSeq;
  if (!items.length) { browseEl.innerHTML = ''; browseEl.appendChild(h('p', { class: 'mkt-calm', text: '불러오는 중이에요…' })); }
  try {
    const r = await call('market-list', { sort: q.sort, edition: q.edition || undefined, q: q.text || undefined, offset: q.offset });
    if (seq !== listSeq) return;
    testMode = r.test !== false;
    const badge = host && host.querySelector('.mkt-badge'); if (badge) badge.hidden = !testMode;
    items = items.concat(r.items || []);
    next = r.next;
    drawGrid();
  } catch (e) {
    if (seq !== listSeq) return;
    browseEl.innerHTML = '';
    browseEl.appendChild(h('p', { class: 'mkt-calm', text: errText(e) }));
  }
}
function priceTag(it) {
  if (it.mine) return h('span', { class: 'mkt-price own', text: '내가 올림' });
  if (it.owned) return h('span', { class: 'mkt-price own', text: '받음' });
  return it.price ? h('span', { class: 'mkt-price', text: cr(it.price) }) : h('span', { class: 'mkt-price free', text: '무료 나눔' });
}
function drawGrid() {
  browseEl.innerHTML = '';
  const hide = hiddenSellers();
  const show = items.filter((x) => !hide.has(x.sellerKey) || x.mine);
  if (!show.length) {
    browseEl.appendChild(h('p', { class: 'mkt-calm', text: q.sort === 'owned' ? '아직 받은 프레임이 없어요.' : q.text ? '찾는 프레임이 없어요. 다른 말로 찾아보세요.' : '아직 올라온 프레임이 없어요. 첫 프레임을 올려 보세요!' }));
  }
  const ul = h('ul', { class: 'mkt-grid', 'aria-labelledby': 'mktTitle' });
  show.forEach((it) => {
    const img = h('img', { alt: '', loading: 'lazy', decoding: 'async', src: thumbURL(it) });
    img.addEventListener('error', () => { img.remove(); });
    ul.appendChild(h('li', null, h('button', { type: 'button', class: 'mkt-cardbtn', 'aria-label': `${it.title}, ${it.sellerName}, ${it.price ? cr(it.price) : '무료'}`, onclick: () => openItem(it.id) },
      h('span', { class: 'mkt-th' }, img),
      h('span', { class: 'mkt-meta' }, h('b', { text: it.title }), h('small', { text: [it.sellerName, edName(it.edition), it.likes ? '♥ ' + it.likes : '', it.rating ? '★ ' + it.rating : ''].filter(Boolean).join(' · ') }), priceTag(it)))));
  });
  browseEl.appendChild(ul);
  if (hide.size && items.some((x) => hide.has(x.sellerKey))) {
    browseEl.appendChild(h('div', { class: 'mkt-more' }, h('button', { type: 'button', class: 'secondary', text: `숨긴 판매자 ${hide.size}명 다시 보기`, onclick: () => { lsS(LS_HIDE, []); drawGrid(); } })));
  }
  if (next != null) browseEl.appendChild(h('div', { class: 'mkt-more' }, h('button', { type: 'button', class: 'secondary', text: '더 보기', onclick: (e) => { e.currentTarget.disabled = true; q.offset = next; loadList(); } })));
}

/* ---------- detail ---------- */
async function openItem(id) {
  let r;
  try { r = await call('market-item', { id }); } catch (e) { toast(errText(e)); return; }
  const it = r.item;
  openDialog(it.title, (card, close) => {
    const stage = h('div', { class: 'stage' });
    const img = h('img', { alt: it.title + ' 미리보기', src: thumbURL(it) });
    let live = null;
    const showThumb = () => { stage.innerHTML = ''; stage.appendChild(img); };
    const showLive = (lay) => {
      stage.innerHTML = '';
      const c = document.createElement('canvas');
      c.setAttribute('role', 'img'); c.setAttribute('aria-label', it.title + ' · ' + LAYN[lay] + ' 미리보기');
      try { const cfg = S() && S().sanitizeCfg ? S().sanitizeCfg(r.previewCfg) : null; if (cfg) S().renderPreview(c, cfg, { scale: lay === 'square' ? 0.32 : 0.26, layout: lay, images: samples() }); } catch (e) { console.warn('[market] preview', e); }
      stage.appendChild(c); live = lay;
    };
    img.addEventListener('error', () => showLive(it.layout));
    showThumb();
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': '미리보기' },
      h('button', { type: 'button', class: 'on', 'aria-pressed': 'true', text: '대표 이미지', onclick: (e) => { mark(e.target); showThumb(); } }),
      ...Object.keys(LAYN).map((l) => h('button', { type: 'button', 'aria-pressed': 'false', text: LAYN[l], onclick: (e) => { mark(e.target); showLive(l); } })));
    function mark(b) { seg.querySelectorAll('button').forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on ? 'true' : 'false'); }); }
    const prev = h('div', { class: 'mkt-prev' }, stage, seg,
      it.pictures ? h('p', { class: 'mkt-note', text: '모양별 미리보기에는 프레임 그림·로고가 빠져 있어요. 받으면 모두 들어가요.' }) : null);
    const msg = h('p', { class: 'mkt-msg', role: 'status', 'aria-live': 'polite' });
    const info = h('div', { class: 'mkt-info' },
      h('h2', { text: it.title }),
      h('p', { class: 'by', text: [it.sellerName, edName(it.edition), LAYN[it.layout], it.sales ? `${it.sales}명이 받았어요` : ''].filter(Boolean).join(' · ') }),
      it.tags.length ? h('div', { class: 'mkt-tags' }, it.tags.map((t) => h('span', { text: '#' + t }))) : null,
      it.description ? h('p', { class: 'desc', text: it.description }) : null,
      it.status !== 'live' ? h('p', { class: 'mkt-note', text: it.status === 'hidden' ? '지금은 마켓에 보이지 않는 프레임이에요(검토 중).' : it.status === 'blocked' ? '운영 정책에 따라 내려간 프레임이에요.' : '' }) : null);
    const acts = h('div', { class: 'mkt-actions' });
    info.append(acts, msg);
    const owned = it.owned || it.mine;
    const main = h('button', { type: 'button', class: 'primary', 'data-focus': '', text: owned ? '내 프레임에 넣기' : it.price ? `${cr(it.price)}으로 사기` : '무료로 받기',
      onclick: async () => { main.disabled = true; try { await (owned ? download(it, msg) : buy(it, msg, () => { it.owned = true; main.textContent = '내 프레임에 넣기'; })); } finally { main.disabled = false; } } });
    if (it.status === 'live' || owned) acts.appendChild(main);
    const like = h('button', { type: 'button', class: 'secondary', 'aria-pressed': it.liked ? 'true' : 'false', text: (it.liked ? '♥ ' : '♡ ') + (it.likes || 0),
      onclick: async () => {
        if (needLogin()) return;
        try { const x = await call('market-like', { id: it.id, on: !it.liked }); it.liked = x.liked; it.likes = x.likes; like.textContent = (it.liked ? '♥ ' : '♡ ') + x.likes; like.setAttribute('aria-pressed', it.liked ? 'true' : 'false'); }
        catch (e) { msg.textContent = errText(e); }
      } });
    like.setAttribute('aria-label', '좋아요');
    acts.appendChild(like);
    if (it.mine) {
      acts.appendChild(h('button', { type: 'button', class: 'secondary', text: '고치기', onclick: () => { close(); openUpload(it); } }));
      acts.appendChild(h('button', { type: 'button', class: 'secondary', text: '내리기', onclick: async () => {
        if (!(await ask('이 프레임을 마켓에서 내릴까요?', ['이미 받은 사람은 계속 쓸 수 있어요.'], '내리기', true))) return;
        try { await call('market-delete', { id: it.id }); toast('마켓에서 내렸어요'); reload(); } catch (e) { toast(errText(e)); }
      } }));
    } else {
      acts.appendChild(h('button', { type: 'button', class: 'secondary', text: '신고', onclick: () => { close(); openReport(it); } }));
      acts.appendChild(h('button', { type: 'button', class: 'secondary', text: '이 판매자 숨기기', onclick: () => {
        const s = hiddenSellers(); s.add(it.sellerKey); lsS(LS_HIDE, [...s]); close(); drawGrid(); toast('이 기기에서 이 판매자의 프레임을 숨겼어요');
      } }));
    }
    if (r.admin) {
      const adm = h('div', { class: 'mkt-actions' }, h('span', { class: 'mkt-note', text: '관리자' }));
      [['hide', '숨기기'], ['unhide', '다시 보이기'], ['block', '차단']].forEach(([a, t]) => adm.appendChild(h('button', { type: 'button', class: 'secondary', text: t, onclick: async () => {
        try { await call('market-admin', { action: a, id: it.id }); msg.textContent = t + ' 완료'; reload(); } catch (e) { msg.textContent = errText(e); }
      } })));
      info.appendChild(adm);
    }
    if (it.price && !owned) info.appendChild(h('p', { class: 'mkt-note', text: '디지털 콘텐츠라 받은 뒤에는 청약철회가 제한될 수 있어요. 미리보기로 먼저 확인해 주세요.' + (r.test ? ' 지금은 테스트 모드라 실제 결제가 되지 않아요.' : '') }));
    // reviews
    const revs = h('div', null, h('h3', { class: 'mkt-p', text: it.ratingN ? `후기 ${it.ratingN}개 · ★ ${it.rating}` : '후기' }));
    const ul = h('ul', { class: 'mkt-revs' });
    (r.reviews || []).forEach((x) => ul.appendChild(h('li', null, h('b', { text: '★'.repeat(x.rating) + '☆'.repeat(5 - x.rating) }), ' ', h('small', { text: x.author + (x.mine ? ' (나)' : '') }), x.body ? h('div', { text: x.body }) : null)));
    if (!ul.children.length) ul.appendChild(h('li', null, h('small', { text: '아직 후기가 없어요.' })));
    revs.appendChild(ul);
    if (it.owned && !it.mine) {
      const rate = h('select', { 'aria-label': '별점' }, [5, 4, 3, 2, 1].map((n) => h('option', { value: String(n), text: '★'.repeat(n) })));
      const txt = h('textarea', { maxlength: '300', rows: '2', placeholder: '이 프레임 어땠나요? (선택)', 'aria-label': '후기' });
      const mine = (r.reviews || []).find((x) => x.mine);
      if (mine) { rate.value = String(mine.rating); txt.value = mine.body; }
      revs.appendChild(h('div', { class: 'mkt-rev mkt-form' }, rate, txt, h('div', { class: 'mkt-btns' }, h('button', { type: 'button', class: 'secondary', text: mine ? '후기 고치기' : '후기 남기기', onclick: async () => {
        try { await call('market-review', { id: it.id, rating: +rate.value, body: txt.value }); msg.textContent = '후기를 남겼어요. 고마워요!'; } catch (e) { msg.textContent = errText(e); }
      } }))));
    }
    info.appendChild(revs);
    card.appendChild(h('div', { class: 'mkt-det' }, prev, info));
  }, { wide: true });
}

async function buy(it, msg, onOwned) {
  if (needLogin()) return;
  if (it.price) {
    const s = MC.wallet && MC.wallet.state && MC.wallet.state();
    const bal = s ? s.balance : null;
    const lines = [bal != null ? `내 크레딧 ${cr(bal)} → ${cr(Math.max(0, bal - it.price))}` : `${cr(it.price)}이 빠져요.`,
      '받은 프레임은 내 프레임에 바로 저장돼요. 디지털 콘텐츠라 받은 뒤에는 환불이 어려울 수 있어요.'];
    if (testMode) lines.push('테스트 모드: 테스트 크레딧만 쓰여요.');
    if (!(await ask(`${cr(it.price)}으로 살까요?`, lines, '사기'))) return;
  }
  msg.textContent = '받는 중이에요…';
  const idem = 'b' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  try {
    await call('market-buy', { id: it.id, price: it.price, idem });
  } catch (e) {
    if (e.code === 'insufficient_credits' && MC.wallet && MC.wallet.topupSheet) {
      msg.textContent = '크레딧이 모자라요.';
      const okUp = await MC.wallet.topupSheet(e.need || it.price);
      if (okUp) msg.textContent = '충전했어요. 다시 눌러 받아 주세요.';
      return;
    }
    msg.textContent = errText(e); return;
  }
  try { if (MC.wallet && MC.wallet.refresh) MC.wallet.refresh().catch(() => {}); } catch (e) { /* ignore */ }
  onOwned && onOwned();
  await download(it, msg);
}
async function download(it, msg) {
  if (needLogin()) return;
  if (!S() || !S().importText) { msg.textContent = '이 버전에서는 프레임을 넣을 수 없어요.'; return; }
  msg.textContent = '내 프레임에 넣는 중이에요…';
  let r;
  try { r = await call('market-download', { id: it.id }); } catch (e) { msg.textContent = errText(e); return; }
  const fr = await S().importText(r.file);
  if (!fr) { msg.textContent = '내 프레임에 넣지 못했어요.'; return; }
  const g = got(); g[it.id] = { frame: fr.id, v: r.version, at: Date.now() }; lsS(LS_GOT, g);
  msg.textContent = '';
  closeDialog();
  toast(`"${fr.name}"을 내 프레임에 넣었어요`);
  if (!ownScreen) { setOpen(false, false); try { if (MC.frameTab && MC.frameTab.open) MC.frameTab.open(); } catch (e) { /* ignore */ } }
  drawGrid && browseEl && drawGrid();
}

function openReport(it) {
  if (needLogin()) return;
  openDialog('신고하기', (card, close) => {
    const why = h('select', { 'aria-label': '신고 이유' }, [['copyright', '저작권·상표 침해 (남의 캐릭터·로고·사진)'], ['offensive', '불쾌하거나 해로운 내용'], ['personal', '개인정보가 들어 있어요'], ['spam', '광고·스팸'], ['other', '기타']].map(([v, t]) => h('option', { value: v, text: t })));
    const note = h('textarea', { maxlength: '300', rows: '3', placeholder: '자세히 적어 주시면 빨리 확인할 수 있어요 (선택)', 'aria-label': '자세한 내용' });
    const msg = h('p', { class: 'mkt-msg', role: 'status', 'aria-live': 'polite' });
    card.append(h('h2', { text: '이 프레임 신고하기' }), h('p', { class: 'mkt-p', text: it.title + ' · ' + it.sellerName }),
      h('div', { class: 'mkt-form' }, h('label', { class: 'f' }, '이유', why), h('label', { class: 'f' }, '내용', note)), msg,
      h('div', { class: 'mkt-btns' }, h('button', { type: 'button', class: 'secondary', text: '취소', onclick: close }),
        h('button', { type: 'button', class: 'primary', 'data-focus': '', text: '신고하기', onclick: async () => {
          try { await call('market-report', { id: it.id, reason: why.value, note: note.value }); close(); toast('신고를 받았어요. 확인할게요.'); } catch (e) { msg.textContent = errText(e); }
        } })));
  });
}

/* ---------- upload ---------- */
function frameFile(fr, images) {
  const cfg = JSON.parse(JSON.stringify(fr.cfg));
  const data = { kind: 'momentcut-frame', v: 2, name: fr.name, edition: cfg.edition, created: new Date().toISOString(), cfg };
  if (images && Object.keys(images).length) data.images = images;
  return JSON.stringify(data);
}
async function frameImages(fr) {
  const st = S(), out = {};
  const ids = st.overlayIds ? st.overlayIds(fr.cfg) : [];
  for (const id of ids) {
    const d = await st.readImageData(id);
    if (typeof d === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(d)) out[id] = d;
  }
  return out;
}
function blobB64(b) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).replace(/^data:[^,]*,/, '')); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
}
// Thumbnail = the frame// Thumbnail = the frame with sample photos in its own layout, ≤ 115 KB JPEG (base64, no prefix).
async function makeThumb(fr) {
  const st = S();
  const ids = st.overlayIds ? st.overlayIds(fr.cfg) : [];
  for (let i = 0; i < 15 && ids.some((id) => !st.getOverlay(id)); i++) await new Promise((r) => setTimeout(r, 100));
  for (const sc of [0.3, 0.24, 0.18]) {
    const c = document.createElement('canvas');
    st.renderPreview(c, fr.cfg, { scale: sc, layout: fr.cfg.layout, images: samples() });
    if (c.width > 1200 || c.height > 1600) continue;
    for (const qy of [0.82, 0.7, 0.58]) {
      const b = await new Promise((res) => c.toBlob(res, 'image/jpeg', qy));
      if (b && b.size <= 115 * 1024) return blobB64(b);
    }
  }
  return null;
}
function openUpload(edit) {
  if (!B()) { toast('프레임 마켓은 준비 중이에요'); return; }
  if (needLogin()) return;
  const st = S();
  if (!st || !st.loadFrames) { toast('이 버전에서는 프레임을 올릴 수 없어요'); return; }
  const frames = st.loadFrames();
  openDialog(edit ? '마켓 프레임 고치기' : '내 프레임 올리기', async (card, close) => {
    card.appendChild(h('h2', { text: edit ? '마켓 프레임 고치기' : '내 프레임 올리기' }));
    const body = h('div', { class: 'mkt-form' });
    card.appendChild(body);
    let prof = null;
    try { prof = (await call('profile-get', {})).profile; } catch (e) { body.appendChild(h('p', { class: 'mkt-calm', text: errText(e) })); return; }
    if (!edit && !frames.length) {
      body.append(h('p', { class: 'mkt-calm', text: '올릴 내 프레임이 없어요. 내 프레임에서 먼저 만들어 주세요.' }),
        h('div', { class: 'mkt-btns' }, h('button', { type: 'button', class: 'primary', text: '프레임 만들러 가기', onclick: () => { close(); setOpen(false, true); try { MC.frameTab.open('new'); } catch (e) { /* ignore */ } } })));
      return;
    }
    let picked = edit ? null : frames[0];
    const pick = h('ul', { class: 'mkt-pick', 'aria-label': '올릴 프레임' });
    if (edit) pick.appendChild(h('li', null, h('button', { type: 'button', 'aria-pressed': 'true', 'data-id': '', onclick: (e) => choose(null, e.currentTarget) }, h('span', { text: '파일은 그대로' }))));
    frames.forEach((fr, i) => {
      const c = document.createElement('canvas');
      try { st.renderPreview(c, fr.cfg, { scale: 0.08, layout: fr.cfg.layout, images: samples() }); } catch (e) { /* ignore */ }
      pick.appendChild(h('li', null, h('button', { type: 'button', 'aria-pressed': !edit && i === 0 ? 'true' : 'false', 'data-id': fr.id, onclick: (e) => choose(fr, e.currentTarget) }, c, h('span', { text: fr.name }))));
    });
    const title = h('input', { type: 'text', maxlength: '30', value: edit ? edit.title : (picked ? picked.name : '') });
    function choose(fr, btn) {
      picked = fr;
      pick.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === btn ? 'true' : 'false'));
      if (fr && !edit && (!title.value.trim() || frames.some((x) => x.name === title.value))) title.value = fr.name;
    }
    const desc = h('textarea', { maxlength: '400', rows: '2', placeholder: '어떤 행사·분위기에 어울리는지 적어 주세요' }); desc.value = edit ? edit.description || '' : '';
    const tags = h('input', { type: 'text', maxlength: '80', placeholder: '#겨울 #가족 (최대 6개)', value: edit ? edit.tags.map((t) => '#' + t).join(' ') : '' });
    const steps = (MCFG.PRICE_STEPS || [0]).slice();
    if (edit && !steps.includes(edit.price)) steps.push(edit.price);
    const price = h('select', null, steps.map((p) => h('option', { value: String(p), text: p ? cr(p) : '무료 나눔 (0 크레딧)' })));
    price.value = String(edit ? edit.price : 0);
    const own = h('input', { type: 'checkbox' });
    body.append(h('label', { class: 'f' }, edit ? '파일 바꾸기 (선택)' : '올릴 프레임', pick),
      h('div', { class: 'mkt-two' }, h('label', { class: 'f' }, '제목', title), h('label', { class: 'f' }, '가격', price)),
      h('label', { class: 'f' }, '설명 (선택)', desc), h('label', { class: 'f' }, '태그 (선택)', tags));
    let sname = null, agree = null;
    if (!prof.sellerName || !prof.sellerAgreedAt) {
      sname = h('input', { type: 'text', maxlength: '20', value: prof.sellerName || '', placeholder: '마켓에 보일 판매자 이름' });
      agree = h('input', { type: 'checkbox', checked: !!prof.sellerAgreedAt, disabled: !!prof.sellerAgreedAt });
      body.append(h('label', { class: 'f' }, '판매자 이름 (처음 한 번)', sname),
        h('label', { class: 'check' }, agree, h('span', null, '판매자 약관에 동의해요 · ', h('a', { href: pageURL('terms.html#market'), target: '_blank', rel: 'noopener', text: '약관 보기' }))));
    }
    body.appendChild(h('label', { class: 'check' }, own, h('span', { text: '내가 직접 만들었고, 다른 사람의 캐릭터·로고·사진·글꼴 그림을 허락 없이 쓰지 않았어요.' })));
    const msg = h('p', { class: 'mkt-msg', role: 'status', 'aria-live': 'polite' });
    const go = h('button', { type: 'button', class: 'primary', text: edit ? '저장' : '마켓에 올리기', onclick: async () => {
      if (!own.checked) { msg.textContent = '직접 만든 프레임인지 확인해 주세요.'; own.focus(); return; }
      if (!edit && !picked) { msg.textContent = '올릴 프레임을 골라 주세요.'; return; }
      go.disabled = true;
      try {
        if (sname) {
          const patch = {};
          if (sname.value.trim() !== (prof.sellerName || '')) patch.sellerName = sname.value;
          if (!prof.sellerAgreedAt) { if (!agree.checked) { msg.textContent = '판매자 약관 동의가 필요해요.'; return; } patch.sellerAgree = true; }
          if (Object.keys(patch).length) { msg.textContent = '판매자 정보를 저장하는 중이에요…'; await call('profile-update', patch); }
        }
        msg.textContent = '올리는 중이에요…';
        const payload = { title: title.value, description: desc.value, tags: tags.value, price: +price.value };
        if (edit) payload.id = edit.id;
        if (picked) {
          const imgs = await frameImages(picked);
          payload.file = frameFile(picked, imgs);
          const th = await makeThumb(picked);
          if (th) payload.thumb = th;
        }
        const r = await rawCall('market-upload', JSON.stringify(payload));
        close();
        toast(edit ? '고쳤어요' : `"${r.item.title}"을 마켓에 올렸어요`);
        q.sort = edit ? q.sort : 'new';
        if (!ownScreen && !open_) setOpen(true, false); else renderBrowse();
      } catch (e) { console.warn('[market] upload', e); msg.textContent = errText(e); }
      finally { go.disabled = false; }
    } });
    card.append(msg, h('p', { class: 'mkt-note', text: `유료 프레임은 판매 금액에서 수수료를 뺀 만큼이 판매 수익으로 쌓여요. 출금(정산)은 아직 준비 중이에요.${testMode ? ' 지금은 테스트 모드예요.' : ''}` }),
      h('div', { class: 'mkt-btns' }, h('button', { type: 'button', class: 'secondary', text: '취소', onclick: close }), go));
  });
}

/* ---------- account page parts (js/account.js) ---------- */
function rowItem(it, btns) {
  const img = h('img', { alt: '', loading: 'lazy', src: thumbURL(it) });
  img.addEventListener('error', () => { img.style.visibility = 'hidden'; });
  return h('li', null, img, h('span', null, h('b', { text: it.title }), h('small', { text: [it.sellerName || '', it.price ? cr(it.price) : '무료', it.status && it.status !== 'live' ? { hidden: '숨김(검토 중)', blocked: '차단됨', deleted: '내려감' }[it.status] : ''].filter(Boolean).join(' · ') })),
    h('span', { class: 'mkt-row-b' }, btns));
}
function renderOwned(container) {
  container.innerHTML = '';
  if (!B()) { container.appendChild(h('p', { class: 'mkt-calm', text: '프레임 마켓은 준비 중이에요.' })); return; }
  const ul = h('ul', { class: 'mkt-rows', 'aria-label': '받은 프레임' });
  const msg = h('p', { class: 'mkt-msg', role: 'status', 'aria-live': 'polite' });
  container.append(h('p', { class: 'mkt-calm', text: '마켓에서 받거나 산 프레임이에요. 내 프레임에서 지웠다면 다시 넣을 수 있어요.' }), ul, msg);
  call('market-list', { sort: 'owned' }).then((r) => {
    if (!r.items.length) ul.appendChild(h('li', { style: 'grid-template-columns:1fr' }, h('span', { class: 'mkt-calm', text: '아직 받은 프레임이 없어요.' })));
    r.items.forEach((it) => ul.appendChild(rowItem(it, h('button', { type: 'button', class: 'secondary', text: '내 프레임에 넣기', onclick: () => download(it, msg) }))));
  }).catch((e) => { msg.textContent = errText(e); });
}
function renderSales(container) {
  container.innerHTML = '';
  if (!B()) { container.appendChild(h('p', { class: 'mkt-calm', text: '프레임 마켓은 준비 중이에요.' })); return; }
  const msg = h('p', { class: 'mkt-msg', role: 'status', 'aria-live': 'polite' });
  container.appendChild(h('p', { class: 'mkt-calm', text: '불러오는 중이에요…' }));
  call('market-sales', {}).then((r) => {
    container.innerHTML = '';
    const pct = Math.round((r.commissionBps || 0) / 100);
    container.append(h('div', { class: 'mkt-sum' },
      h('div', null, '판매 수익', h('b', { text: (r.earned || 0).toLocaleString('ko-KR') })),
      h('div', null, '판매 건수', h('b', { text: String(r.sales.length) })),
      h('div', null, '수수료', h('b', { text: pct + '%' }))),
      h('p', { class: 'mkt-calm', text: `판매 금액의 ${pct}%는 Moment Cut 수수료, 나머지가 판매 수익이에요. 출금은 준비 중이에요.${r.test ? ' (테스트 기록)' : ''}` }));
    const ul = h('ul', { class: 'mkt-rows', 'aria-label': '내가 올린 프레임' });
    if (!r.items.length) ul.appendChild(h('li', { style: 'grid-template-columns:1fr' }, h('span', { class: 'mkt-calm', text: '아직 올린 프레임이 없어요. 프레임 탭 › 프레임 마켓에서 올릴 수 있어요.' })));
    r.items.forEach((it) => ul.appendChild(rowItem(Object.assign({ thumb: '/market/' + it.id + '/thumb.jpg' }, it), [
      h('small', { text: `${it.sales}회 · 수익 ${(it.earned || 0).toLocaleString('ko-KR')}` }),
      h('button', { type: 'button', class: 'secondary', text: '보기', onclick: () => openItem(it.id) })])));
    container.append(h('h3', { class: 'mkt-p', text: '내가 올린 프레임' }), ul);
    if (r.sales.length) {
      const sl = h('ul', { class: 'mkt-rows', 'aria-label': '최근 판매' });
      r.sales.slice(0, 10).forEach((s) => sl.appendChild(h('li', { style: 'grid-template-columns:1fr auto' }, h('span', null, h('b', { text: s.title || '프레임' }), h('small', { text: new Date(s.at).toLocaleDateString('ko-KR') + ` · ${cr(s.price)} − 수수료 ${s.fee.toLocaleString('ko-KR')}` + (s.test ? ' · 테스트' : '') })), h('b', { text: '+' + s.share.toLocaleString('ko-KR') }))));
      container.append(h('h3', { class: 'mkt-p', text: '최근 판매' }), sl);
    }
    container.appendChild(msg);
  }).catch((e) => { container.innerHTML = ''; container.appendChild(h('p', { class: 'mkt-calm', text: errText(e) })); });
}

/* ---------- wiring ---------- */
MC.hooks.onShow.push((id) => {
  if (id === 's-frametab' && host && open_ && !ownScreen) renderBrowse();
  if (id !== 's-frametab' && id !== 's-market') closeDialog();
});
MC.market = {
  open, close: () => { if (!ownScreen) setOpen(false, false); closeDialog(); }, isOpen: () => open_ || (ownScreen && !!sec && sec.classList.contains('active')),
  refresh: () => { if (host && (open_ || ownScreen)) renderBrowse(); }, renderOwned, renderSales, openItem, openUpload,
  _t: { errText, frameFile, frameImages, makeThumb, setOpen, syncEditing, q, items: () => items, priceTag, mount }
};
MC.onReady(() => {
  mount();
  if (B() && MC.backend.onUser) MC.backend.onUser(() => { if (host && (open_ || ownScreen) && !host.hidden) renderBrowse(); });
});
})();

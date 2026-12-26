// Moment Cut · event module: 행사 모드 (paid), 이어서 하기 (crash recovery), 인쇄 (4x6, strip x2)
(() => {
'use strict';
const MC = window.MC;
if (!MC || !MC.hooks) return;

/* ================= small helpers ================= */
const LS_KEY = 'momentcut:event';
const HAS_IDB = typeof indexedDB !== 'undefined' && !!indexedDB;
const now = () => Date.now();
const qs = () => { try { return new URLSearchParams(location.search) } catch (e) { return new URLSearchParams('') } };
const clone = (o) => JSON.parse(JSON.stringify(o));
const S = () => MC.state;
const byId = (id) => document.querySelector('#' + id);
const NSHOTS = () => MC.SHOTS || 8;
// 단체 모드 (core): photos per frame (4 / 6 / 9); a saved session may hold up to the largest plan (12 shots)
const NPICK = () => { try { return typeof MC.photoCount === 'function' ? MC.photoCount() : 4 } catch (e) { return 4 } };
const MAXSHOTS = () => { const p = MC.SHOT_PLAN; return Math.max(NSHOTS(), ...(p && typeof p === 'object' ? Object.values(p).filter((v) => Number.isInteger(v) && v > 0 && v <= 40) : [])) };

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
function remove(el) { if (el && el.parentNode) el.parentNode.removeChild(el) }
function toast(t) { try { MC.toast(t) } catch (e) {} }

/* ================= CSS ================= */
function injectCss() {
  const css = `
  .mcev-entry{font-size:14px;padding:8px 16px;margin-top:10px}
  .mcev-badge{display:inline-flex;align-items:center;gap:4px;padding:6px 12px;border-radius:999px;border:1px solid var(--gold);color:var(--gold);
    background:rgba(0,0,0,.28);font:inherit;font-size:13px;cursor:pointer;white-space:nowrap;margin-right:6px}
  body.mc-event #edBtn,body.mc-event #rawBtn,body.mc-event #againBtn{display:none!important}
  body.mc-event #slotHeader>:not(.mcev-badge){display:none!important}
  body.mc-event.mc-lock #changeFrameBtn{display:none!important}
  body.mc-event #home{cursor:default}
  .mcev-modal{z-index:40}
  .mcev-modal .modal-card{max-width:420px;text-align:center}
  .mcev-modal label.mcev-lbl{display:block;font-size:14px;color:var(--muted);margin:10px 0 6px;text-align:left}
  .mcev-pin{display:block;margin:0 auto;font:inherit;font-size:28px;letter-spacing:14px;text-align:center;width:190px;padding:10px 0 10px 14px;
    border-radius:12px;border:1px solid var(--line);background:rgba(255,255,255,.07);color:var(--text);box-sizing:border-box}
  .mcev-modal .seg{margin:0 0 6px}
  .mcev-modal .check{justify-content:flex-start;text-align:left;margin:12px 0 4px}
  .mcev-err{color:#ff9a9a;min-height:22px;font-size:14px;margin:8px 0 2px}
  .mcev-btns{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:12px}
  .mcev-btns .primary{font-size:17px;padding:12px 22px}
  .mcev-note{font-size:12px;color:var(--muted);margin-top:12px;line-height:1.5}
  .mcev-over{position:fixed;inset:0;z-index:45;background:rgba(5,10,25,.82);display:flex;align-items:center;justify-content:center;padding:20px;text-align:center}
  .mcev-over[hidden]{display:none}
  .mcev-over .box{max-width:460px}
  .mcev-over h2{font-weight:normal;font-size:26px;margin:0 0 10px;line-height:1.4}
  .mcev-over .num{font-size:84px;color:var(--gold);line-height:1;margin:10px 0 22px;font-variant-numeric:tabular-nums}
  @media print{.mcev-modal,.mcev-over,.mcev-badge{display:none!important}}`;
  const st = h('style', { id: 'mcev-css' }); st.textContent = css;
  (document.head || document.body).appendChild(st);
}

/* ================= generic modal ================= */
let openModals = 0;
function modal(title, desc, body, buttons, opts = {}) {
  const card = h('div', { class: 'modal-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
  const wrap = h('div', { class: 'modal mcev-modal' }, card);
  card.appendChild(h('h2', { text: title }));
  if (desc) card.appendChild(h('p', { text: desc }));
  for (const b of body || []) card.appendChild(b);
  const row = h('div', { class: 'mcev-btns' });
  for (const b of buttons || []) row.appendChild(b);
  card.appendChild(row);
  if (opts.note) card.appendChild(h('div', { class: 'mcev-note', text: opts.note }));
  document.body.appendChild(wrap); openModals++;
  let closed = false;
  const close = () => { if (closed) return; closed = true; openModals = Math.max(0, openModals - 1); remove(wrap) };
  return { wrap, card, close };
}
function pinInput(label) {
  return h('input', { class: 'mcev-pin', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: '4', autocomplete: 'off', 'aria-label': label, placeholder: '••••' });
}
const digits4 = (v) => /^\d{4}$/.test(v || '');

/* ================= PIN hashing ================= */
async function hashPin(pin, alg) {
  const s = 'momentcut-event:' + pin;
  if (alg !== 'fnv') {
    try {
      const c = typeof crypto !== 'undefined' ? crypto : null;
      if (c && c.subtle && typeof TextEncoder !== 'undefined') {
        const b = await c.subtle.digest('SHA-256', new TextEncoder().encode(s));
        return 'sha256:' + [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
      }
    } catch (e) {}
  }
  // fallback when crypto.subtle is missing (non-https page)
  let x = 0x811c9dc5; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619) }
  return 'fnv:' + (x >>> 0).toString(16);
}
let wrong = 0, lockUntil = 0;
async function checkPin(pin) {
  if (now() < lockUntil) return 'locked';
  const stored = ev.hash || '';
  const got = await hashPin(pin, stored.startsWith('fnv:') ? 'fnv' : 'sha');
  if (got === stored) { wrong = 0; return 'ok' }
  if (++wrong >= 5) { wrong = 0; lockUntil = now() + 30000; return 'locked' }
  return 'bad';
}
// Promise<boolean>: asks for the admin PIN.
function askPin(title, desc) {
  return new Promise((resolve) => {
    const inp = pinInput('관리자 PIN');
    const err = h('div', { class: 'mcev-err', 'aria-live': 'polite' });
    let m;
    const done = (v) => { m.close(); resolve(v) };
    const ok = h('button', { class: 'primary', type: 'button', text: '확인' });
    const cancel = h('button', { class: 'secondary', type: 'button', text: '취소', onclick: () => done(false) });
    const submit = async () => {
      if (!digits4(inp.value)) { err.textContent = 'PIN 4자리를 넣어 주세요'; return }
      const r = await checkPin(inp.value);
      if (r === 'ok') return done(true);
      inp.value = '';
      err.textContent = r === 'locked' ? '여러 번 틀렸어요. 30초 뒤에 다시 해 주세요' : 'PIN이 맞지 않아요';
    };
    ok.addEventListener('click', submit);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') done(false) });
    m = modal(title, desc, [inp, err], [ok, cancel]);
    m.wrap.addEventListener('click', (e) => { if (e.target === m.wrap) done(false) });
    setTimeout(() => { try { inp.focus() } catch (e) {} }, 30);
  });
}

/* ================= 행사 모드 ================= */
function loadEv() { try { return JSON.parse(localStorage.getItem(LS_KEY) || 'null') } catch (e) { return null } }
function saveEv() { try { localStorage.setItem(LS_KEY, JSON.stringify(ev)) } catch (e) {} }
let ev = Object.assign({ on: false, idle: 60, lock: false }, loadEv() || {});
if (![30, 60, 120].includes(+ev.idle)) ev.idle = 60;
if (ev.on && !ev.hash) ev.on = false;

let entryBtn = null, badge = null, over = null, overNum = null, overTimer = null, overLeft = 0;
let lastInput = now(), doneAt = 0, qrWasOpen = false, tickTimer = null, lockedBg = null;

function applyEvent() {
  const on = !!ev.on;
  document.body.classList.toggle('mc-event', on);
  document.body.classList.toggle('mc-lock', on && !!ev.lock);
  const slotI = byId('slotIntro'), slotH = byId('slotHeader');
  if (on) {
    remove(entryBtn);
    if (!badge) badge = h('button', { class: 'mcev-badge', type: 'button', title: '행사 모드 설정', text: '🔒 행사 모드', onclick: onBadge });
    if (slotH && badge.parentNode !== slotH) { if (slotH.insertBefore && slotH.firstChild) slotH.insertBefore(badge, slotH.firstChild); else slotH.appendChild(badge) }
    lastInput = now(); doneAt = 0;
    if (!tickTimer) tickTimer = setInterval(tick, 1000);
  } else {
    remove(badge); hideOver();
    if (!shellEntry()) {
      if (!entryBtn) entryBtn = h('button', { class: 'secondary mcev-entry', type: 'button', text: '🔒 행사 모드', onclick: onEntry });
      if (slotI && entryBtn.parentNode !== slotI) slotI.appendChild(entryBtn);
    }
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null }
  }
}

// The entry lives in the app shell's 함께 tab (행사 group) when js/shell.js is loaded; the shell hides it in 행사 모드.
let evCard = null;
function shellEntry() {
  const S = MC.shell;
  if (!S || typeof S.addHomeCard !== 'function') return false;
  if (!evCard) {
    try { evCard = S.addHomeCard({ id: 'event', tab: 'together', group: 'event', order: 2, icon: '🔒', title: '행사 모드', desc: 'PIN으로 잠그고 손님을 차례로 맞아요', onClick: onEntry }); }
    catch (e) { evCard = null; return false; }
  }
  return true;
}

// With 프레임 고정 on, every guest starts from the frame saved at setup.
function applyLockedCfg() {
  if (!(ev.on && ev.lock && ev.cfg)) return;
  const st = S();
  st.cfg = clone(ev.cfg);
  if (st.cfg.bg === 'image') {
    if (lockedBg) st.bgImg = lockedBg;
    else { const P = MC.PRESETS.find((p) => p.id === st.cfg.preset) || MC.PRESETS.find((p) => p.id === MC.ED[st.edition].first); if (P) st.cfg.bg = P.bg }
  }
  try { MC.markAll(); MC.savePrefs() } catch (e) {}
}

async function onEntry() {
  let ok = false;
  try { ok = await MC.requirePro('event') } catch (e) { ok = false }
  if (!ok) return;
  setupDialog();
}

function setupDialog() {
  const p1 = pinInput('관리자 PIN'), p2 = pinInput('PIN 한 번 더');
  const CH = [30, 60, 120];
  let idle = +ev.idle || 60;
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': '아무도 안 쓰면 처음 화면으로' });
  const segBtns = CH.map((s) => h('button', { type: 'button', 'data-v': String(s), text: s + '초' }));
  const mark = () => segBtns.forEach((b, i) => b.classList.toggle('on', CH[i] === idle));
  segBtns.forEach((b, i) => { b.addEventListener('click', () => { idle = CH[i]; mark() }); seg.appendChild(b) });
  mark();
  const lockChk = h('input', { type: 'checkbox' }); lockChk.checked = !!ev.lock;
  const lockLbl = h('label', { class: 'check' }, lockChk, ' 지금 프레임으로 고정해요 (바로 촬영)');
  const err = h('div', { class: 'mcev-err', 'aria-live': 'polite' });
  let m;
  const ok = h('button', { class: 'primary', type: 'button', text: '행사 모드 켜기' });
  const cancel = h('button', { class: 'secondary', type: 'button', text: '취소', onclick: () => m.close() });
  ok.addEventListener('click', async () => {
    if (!digits4(p1.value)) { err.textContent = 'PIN 4자리를 숫자로 넣어 주세요'; return }
    if (p1.value !== p2.value) { err.textContent = '두 PIN이 달라요'; p2.value = ''; return }
    const st = S();
    ev = { on: true, hash: await hashPin(p1.value), idle, lock: !!lockChk.checked, edition: st.edition, cfg: lockChk.checked ? clone(st.cfg) : null, ts: now() };
    lockedBg = st.bgImg || null;
    saveEv(); m.close(); applyEvent(); blockBack();
    toast(ev.lock ? '행사 모드를 켰어요. 시작하면 바로 촬영해요' : '행사 모드를 켰어요');
  });
  m = modal('행사 모드', '손님이 쓰는 동안 메뉴를 숨기고, 다 찍고 나면 처음 화면으로 돌아가요. 끌 때는 PIN이 필요해요.',
    [h('label', { class: 'mcev-lbl', text: '관리자 PIN 4자리' }), p1, h('label', { class: 'mcev-lbl', text: 'PIN 한 번 더' }), p2,
      h('label', { class: 'mcev-lbl', text: '아무도 안 쓰면 처음 화면으로' }), seg, lockLbl, err],
    [ok, cancel], { note: 'PIN을 잊으면 이 브라우저의 사이트 데이터를 지워야 풀려요.' });
  setTimeout(() => { try { p1.focus() } catch (e) {} }, 30);
}

async function onBadge() {
  if (!ev.on) return;
  if (!(await askPin('행사 모드를 끌까요?', '관리자 PIN을 넣어 주세요.'))) return;
  ev = { on: false, idle: ev.idle, lock: ev.lock };
  saveEv(); applyEvent(); toast('행사 모드를 껐어요');
}

// Reset for the next guest. The camera stream stays open so the next start is fast.
function resetSession() {
  hideOver();
  const st = S();
  try { MC.cancelShooting() } catch (e) {}
  const sm = byId('shareModal'); if (sm) sm.hidden = true;
  if (ev.edition && st.edition !== ev.edition) { try { MC.setEdition(ev.edition) } catch (e) {} }
  try { MC.resetShots() } catch (e) {}
  st.stickers = []; st.history = []; st.active = -1; st.orderPick = -1;
  applyLockedCfg();
  doneAt = 0; qrWasOpen = false; lastInput = now();
  MC.show('s-intro');
}

function showOver() {
  if (!over) {
    overNum = h('div', { class: 'num', 'aria-live': 'polite' });
    const more = h('button', { class: 'primary green', type: 'button', text: '더 할게요', onclick: () => { hideOver(); doneAt = 0; lastInput = now() } });
    over = h('div', { class: 'mcev-over', role: 'alertdialog', 'aria-label': '처음 화면으로 돌아가요', hidden: true },
      h('div', { class: 'box' }, h('h2', { text: '다음 분을 위해 처음 화면으로 돌아가요' }), overNum, more));
    document.body.appendChild(over);
  }
  overLeft = 10; overNum.textContent = String(overLeft); over.hidden = false;
  clearInterval(overTimer);
  overTimer = setInterval(() => { overLeft--; overNum.textContent = String(Math.max(0, overLeft)); if (overLeft <= 0) resetSession() }, 1000);
}
function hideOver() { clearInterval(overTimer); overTimer = null; if (over) over.hidden = true }
const overOn = () => !!(over && !over.hidden);

function tick() {
  if (!ev.on || overOn()) return;
  const t = now();
  const sm = byId('shareModal'), qrOpen = !!(sm && !sm.hidden);
  if (qrOpen || openModals > 0) { qrWasOpen = qrWasOpen || qrOpen; lastInput = t; return }
  if (qrWasOpen) { qrWasOpen = false; doneAt = t }
  if (!(MC.onScreen('s-select') || MC.onScreen('s-edit'))) return;
  if (S().shooting) { lastInput = t; return }
  const idle = (+ev.idle || 60) * 1000, limit = doneAt ? Math.min(20000, idle) : idle;
  if (t - Math.max(lastInput, doneAt) >= limit) showOver();
}

function blockBack() {
  try {
    if (!history.pushState || blockBack.done) return; blockBack.done = true;
    history.pushState({ mcev: 1 }, '', location.href);
    addEventListener('popstate', () => { if (!ev.on) return; history.pushState({ mcev: 1 }, '', location.href); toast('행사 모드에서는 뒤로 갈 수 없어요') });
  } catch (e) {}
}

// capture-phase listeners run before the core's onclick handlers
function wireEventGuards() {
  const mark = () => { lastInput = now() };
  ['pointerdown', 'keydown', 'wheel', 'touchstart', 'input'].forEach((t) => addEventListener(t, mark, { capture: true, passive: true }));
  addEventListener('click', (e) => {
    const t = e.target && e.target.closest ? e.target : null;
    if (!t) return;
    if (t.closest('#saveBtn,#jpgBtn,#copyBtn,#printBtn,#vidBtn')) doneAt = now();
    if (!ev.on) return;
    if (t.closest('#home')) {
      e.stopPropagation(); e.preventDefault();
      if (MC.onScreen('s-intro')) return;
      askPin('처음 화면으로 갈까요?', '찍은 사진이 사라져요. 관리자 PIN을 넣어 주세요.').then((ok) => { if (ok) resetSession() });
      return;
    }
    if (t.closest('#edBtn,#againBtn,#rawBtn')) { e.stopPropagation(); e.preventDefault(); return }
    if (ev.lock && t.closest('#startBtn')) {
      e.stopPropagation(); e.preventDefault();
      const go = byId('goShootBtn'); if (go) go.click();   // same path as the frame screen's "이 프레임으로 촬영하기"
    }
  }, true);
  addEventListener('beforeunload', (e) => { if (ev.on) { e.preventDefault(); e.returnValue = '' } });
  addEventListener('afterprint', () => { doneAt = now(); lastInput = now() });
}

MC.hooks.onShow.push((id) => {
  if (ev.on && id === 's-edition') Promise.resolve().then(() => { try { MC.setEdition(ev.edition || 'xmas'); applyLockedCfg() } catch (e) {} });
  if (id === 's-intro' || id === 's-cam') hideOver();
});

/* ================= 이어서 하기 (IndexedDB) ================= */
const DB = 'momentcut', STORE = 'recovery', MAX_AGE = 3 * 3600 * 1000;
let dbp = null, gen = 0, restored = false, cont = false, opening = false, hasData = false, lastMeta = '';

function openDb(version) {
  return new Promise((res) => {
    let r; try { r = version ? indexedDB.open(DB, version) : indexedDB.open(DB) } catch (e) { res(null); return }
    r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE) };
    r.onsuccess = () => res(r.result);
    r.onerror = () => res(null);
  });
}
// Opens the shared 'momentcut' db at whatever version it has; adds our store with a version bump if missing.
function db() {
  if (!HAS_IDB) return null;
  if (!dbp) dbp = openDb().then(async (d) => {
    if (d && !d.objectStoreNames.contains(STORE)) { const v = d.version + 1; d.close(); d = await openDb(v) }
    if (d) d.onversionchange = () => { try { d.close() } catch (e) {} dbp = null };
    return d;
  }).catch(() => null);
  return dbp;
}
function tx(mode, fn) {
  const p = db(); if (!p) return Promise.resolve(null);
  return p.then((d) => d && new Promise((res) => {
    let t; try { t = d.transaction(STORE, mode) } catch (e) { res(null); return }
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => res(out);
    t.onerror = t.onabort = () => res(null);
  }));
}
function meta() {
  const st = S();
  return { v: 1, ts: now(), edition: st.edition, cfg: clone(st.cfg), selected: (st.selected || []).slice(), stickers: clone(st.stickers || []), n: st.shots.length };
}
const sigOf = (m) => JSON.stringify([m.cfg, m.selected, m.stickers, m.n]);
function saveShot(i, c) {
  if (!HAS_IDB || !c || !c.toBlob) return;
  const g = gen;
  try {
    c.toBlob((b) => {
      if (!b || g !== gen) return;
      const m = meta(); lastMeta = sigOf(m);
      tx('readwrite', (s) => { s.put(b, 'shot:' + i); s.put(m, 'meta') }).then(() => { if (g === gen) hasData = true });
    }, 'image/jpeg', 0.9);
  } catch (e) {}
}
function saveMeta() {
  if (!HAS_IDB || !hasData || !S().shots.length) return;
  const m = meta(), sig = sigOf(m);
  if (sig === lastMeta) return; lastMeta = sig;
  const g = gen; tx('readwrite', (s) => { if (g === gen) s.put(m, 'meta') });
}
function clearRecovery() { gen++; hasData = false; lastMeta = ''; if (HAS_IDB) tx('readwrite', (s) => { s.clear() }) }
function readRecovery() {
  return tx('readonly', (s) => {
    const o = { meta: null, blobs: [] };
    const rm = s.get('meta'); rm.onsuccess = () => { o.meta = rm.result || null };
    for (let i = 0; i < MAXSHOTS(); i++) { const r = s.get('shot:' + i); r.onsuccess = () => { o.blobs[i] = r.result || null } }
    return o;
  });
}
// shots must be contiguous from index 0
const countShots = (blobs) => { let n = 0; while (n < blobs.length && blobs[n]) n++; return n };
function blobToCanvas(b) {
  const draw = (img, w, hh) => { const c = document.createElement('canvas'); c.width = w; c.height = hh; c.getContext('2d').drawImage(img, 0, 0, w, hh); return c };
  if (typeof createImageBitmap === 'function') return createImageBitmap(b).then((bm) => { const c = draw(bm, bm.width, bm.height); try { bm.close() } catch (e) {} return c }).catch(() => null);
  return new Promise((res) => {
    const u = URL.createObjectURL(b), im = new Image();
    im.onload = () => { const c = draw(im, im.naturalWidth || im.width, im.naturalHeight || im.height); URL.revokeObjectURL(u); res(c) };
    im.onerror = () => { URL.revokeObjectURL(u); res(null) }; im.src = u;
  });
}

MC.hooks.afterShot.push((i, c) => saveShot(i, c));
MC.hooks.onReset.push(() => { clearRecovery(); restored = false; cont = false });
MC.hooks.onShow.push((id) => {
  if (id === 's-select' || id === 's-edit') saveMeta();
  // a restored session has shots but no camera yet: open it when the camera screen shows
  if (id === 's-cam' && restored && !S().stream && !opening) {
    opening = true;
    Promise.resolve().then(() => MC.openCamera(qs().has('demo'))).catch(() => {}).then(() => { opening = false; if (cont && MC.onScreen('s-cam')) contLabel() });
  }
  if (cont) {
    if (id === 's-select' && S().shots.length < NSHOTS()) Promise.resolve().then(nextCont);
    else if (id === 's-select') { cont = false; toast(NSHOTS() + '장을 다 찍었어요. ' + NPICK() + '장을 골라요') }
    else if (id !== 's-cam') cont = false;
  }
});
function contLabel() {
  const n = S().shots.length, lab = byId('shotLabel'), btn = byId('shootBtn');
  if (lab) lab.textContent = `${n + 1} / ${NSHOTS()} · 이어서 찍어요`;
  if (btn) { btn.disabled = false; btn.textContent = `${n + 1}번째 컷 찍기` }
}
function nextCont() {
  const st = S(); if (!cont || st.shooting) return;
  st.retake = st.shots.length;           // the core's one-shot path (shootOne) fills this index, then opens s-select
  try { MC.renderThumbs() } catch (e) {}
  MC.show('s-cam'); contLabel();
}

async function restore(data) {
  const blobs = data.blobs.slice(0, countShots(data.blobs));
  const ed = typeof MC.edOk === 'function' ? MC.edOk(data.meta.edition) : data.meta.edition === 'ny' ? 'ny' : 'xmas';
  try { MC.cancelShooting() } catch (e) {}
  MC.setEdition(ed);                      // loads that edition's cfg and clears stickers, so set the rest after it
  const canvases = [];
  for (const b of blobs) { const c = await blobToCanvas(b); if (!c) break; canvases.push(c) }
  if (!canvases.length) { toast('사진을 불러오지 못했어요'); clearRecovery(); return }
  const st = S(), m = data.meta, n = canvases.length;
  if (m.cfg && typeof m.cfg === 'object') {
    st.cfg = Object.assign({}, st.cfg, m.cfg, { edition: ed });
    if (!Array.isArray(st.cfg.top)) st.cfg.top = [];
    if (st.cfg.bg === 'image') {   // an uploaded background is not kept
      const P = MC.PRESETS.find((p) => p.id === st.cfg.preset) || MC.PRESETS.find((p) => p.id === MC.ED[ed].first);
      if (P) st.cfg.bg = P.bg;
    }
  }
  st.bgImg = null; st.retake = -1; st.videoBlob = null;
  st.shots = canvases;
  if (typeof MC.isLayout === 'function' && !MC.isLayout(st.cfg.layout)) st.cfg.layout = 'strip';
  for (let i = 0; i < Math.max(n, NSHOTS()); i++) { try { MC.clearCacheFor(i) } catch (e) {} }
  st.selected = (Array.isArray(m.selected) ? m.selected : []).filter((i) => Number.isInteger(i) && i < n).slice(0, NPICK());
  st.stickers = Array.isArray(m.stickers) ? m.stickers : []; st.history = []; st.active = -1;
  hasData = true; restored = true;
  try { MC.markAll(); MC.buildTiles(); MC.renderThumbs(); MC.savePrefs() } catch (e) {}
  if (n >= NPICK()) {
    MC.goSelect();
    toast(n < NSHOTS() ? `${n}장을 불러왔어요. ${NPICK()}장을 골라요` : '찍던 사진을 불러왔어요');
  } else {
    cont = true; nextCont();
    toast(`${n}장을 불러왔어요. 이어서 찍어요`);
  }
}

function offerRecovery(data) {
  const n = countShots(data.blobs);
  const mins = Math.max(1, Math.round((now() - data.meta.ts) / 60000));
  let m, auto = null;
  const close = () => { clearTimeout(auto); m.close() };
  const go = h('button', { class: 'primary', type: 'button', text: '이어서 하기', onclick: () => { close(); restore(data).catch((e) => { console.warn(e); toast('사진을 불러오지 못했어요') }) } });
  const del = h('button', { class: 'secondary', type: 'button', text: '지우기', onclick: () => { close(); clearRecovery(); toast('남은 사진을 지웠어요') } });
  m = modal('찍던 사진이 남아 있어요', '이어서 할까요?', [h('p', { class: 'small', text: `${n}장 · ${mins < 60 ? mins + '분' : Math.round(mins / 60) + '시간'} 전` })], [go, del]);
  // at an event the guest may have left: close the question after a minute (the photos stay until the next shoot)
  if (ev.on) auto = setTimeout(close, 60000);
  setTimeout(() => { try { go.focus() } catch (e) {} }, 30);
  return m;
}

async function checkRecovery() {
  if (!HAS_IDB) return;
  const q = qs(); if (q.has('get') || q.has('join') || q.has('duo')) return;
  const data = await readRecovery();
  if (!data || !data.meta) return;
  const n = countShots(data.blobs);
  if (!(now() - (+data.meta.ts || 0) < MAX_AGE) || n < 1) { clearRecovery(); return }
  if (S().shots.length) return;   // a session already started
  hasData = true;
  offerRecovery(data);
}

/* ================= 인쇄 ================= */
let printAt = 0, printCss = null;
function setPrintPage(size) {
  remove(printCss);
  printCss = h('style', { id: 'mcev-print' });
  printCss.textContent = `@page{size:${size};margin:0}
  @media print{html,body{margin:0!important;padding:0!important;height:100vh;overflow:hidden;background:#fff!important}
    .modal{display:none!important}
    #printArea{display:flex!important;width:100vw;height:100vh;align-items:center;justify-content:center;overflow:hidden;break-inside:avoid;page-break-inside:avoid}
    #printArea img{width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;object-fit:contain}}`;
  (document.head || document.body).appendChild(printCss);
}
function printPhoto() {
  toast('인쇄 창을 여는 중이에요');
  const t = now(); if (t - printAt < 6000) return; printAt = t;
  let c; try { c = MC.exportCanvas() } catch (e) { toast('인쇄할 사진을 만들지 못했어요'); return }
  let out = c, size = '4in 6in';
  if (S().cfg.layout === 'strip') {
    // classic 2x6 strips: two copies side by side on one 4x6 sheet
    const d = document.createElement('canvas'); d.width = c.width * 2; d.height = c.height;
    const x = d.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, d.width, d.height);
    x.drawImage(c, 0, 0); x.drawImage(c, c.width, 0); out = d;
  } else if (c.width > c.height) size = '6in 4in';
  setPrintPage(size);
  const im = byId('printImg'); if (!im) return;
  im.onload = () => { im.onload = null; setTimeout(() => { try { window.print() } catch (e) { toast('인쇄를 시작하지 못했어요') } }, 60) };
  im.src = out.toDataURL('image/png');
  return { canvas: out, size };
}
addEventListener('afterprint', () => { setTimeout(() => { remove(printCss); printCss = null }, 300) });

/* ================= start ================= */
MC.onReady(() => {
  injectCss();
  wireEventGuards();
  const pb = byId('printBtn'); if (pb) pb.onclick = printPhoto;
  MC._printImgCore = MC.printImg; MC.printImg = printPhoto;
  const q = qs(), away = q.has('get') || q.has('join') || q.has('duo');
  if (ev.on && !away) { try { MC.setEdition(ev.edition || 'xmas'); applyLockedCfg() } catch (e) {} blockBack() }
  applyEvent();
  setInterval(() => { if (MC.onScreen('s-edit')) saveMeta() }, 10000);
  addEventListener('pagehide', saveMeta);
  checkRecovery().catch((e) => console.warn('recovery', e));
});
MC.event = { resetSession, isOn: () => !!ev.on,
  // for js/shell.js (설정 > 행사 모드): the same entry as the 🔒 행사 모드 button / header badge (PIN logic stays here)
  open: () => (ev.on ? onBadge() : onEntry()), options: () => ({ on: !!ev.on, idle: +ev.idle || 60, lock: !!ev.lock }),
  _t: { printPhoto, restore, offerRecovery, tick, hashPin, checkPin, ev: () => ev, setEv: (o) => { ev = o; applyEvent() } } };
})();

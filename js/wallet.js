/* Moment Cut 크레딧 (wallet) — load after js/auth.js and js/billing.js, before js/account.js and js/market.js.
 *
 * The server (server/src/wallet.js) is the only source of truth: this file shows the balance, history and top-up
 * packages it returns, and never sends an amount — only a package id.
 *   Web:          Stripe Checkout (hosted page; nothing is loaded into the app) in TEST MODE, or the server's
 *                 "테스트 충전" button while PAYMENT_MODE = "test". Back from Stripe: ?mc_pay=done&order=… → wallet-confirm.
 *   iOS/Android:  ONLY Apple In-App Purchase / Google Play Billing (RevenueCat consumables, MC_CONFIG.CREDITS). The app
 *                 never shows or mentions the web top-up (App Store 3.1.1 · 3.1.3, Google Play Payments policy).
 * Without a configured backend or a real login, everything here stays hidden or shows one calm line.
 *
 * API: MC.wallet = { available(), signedIn(), native(), state() → {balance, earned, mode}|null, refresh(), packages(),
 *                    topup(packageId, method?), fmt(n), onChange(fn) → unsubscribe, renderPanel(container), topupSheet(need?),
 *                    deleteNote() → string, errText(e) }
 */
(() => {
'use strict';
const MC = window.MC;
if (!MC) return;
const CFG = (window.MC_CONFIG && window.MC_CONFIG.CREDITS) || { NATIVE_PURCHASES: false, PACKS: [] };

/* ---------- helpers ---------- */
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const k in attrs || {}) {
    const v = attrs[k];
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c);
  return e;
}
const B = () => (MC.backend && MC.backend.configured ? MC.backend : null);
const toast = (t) => { try { MC.toast(t); } catch (e) { /* not ready */ } };
const Cap = () => window.Capacitor;
const isNative = () => { try { return !!(Cap() && Cap().isNativePlatform && Cap().isNativePlatform()); } catch (e) { return false; } };
const signedIn = () => { try { return !!(MC.auth && MC.auth.signedIn && MC.auth.signedIn()); } catch (e) { return false; } };
const fmt = (n) => (Number(n) || 0).toLocaleString('ko-KR') + ' 크레딧';
const won = (n) => '₩' + (Number(n) || 0).toLocaleString('ko-KR');
const day = (t) => { try { const d = new Date(t); return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`; } catch (e) { return ''; } };
function errText(e) {
  const c = e && e.code;
  if (c === 'not_configured') return '아직 준비 중이에요.';
  if (c === 'auth' || c === 'login_required') return '로그인이 필요해요.';
  if (c === 'insufficient_credits') return '크레딧이 모자라요.';
  if (c === 'balance_limit') return '한 계정이 가질 수 있는 크레딧 한도를 넘어요.';
  if (c === 'rate_limited') return '요청이 많아요. 잠시 뒤 다시 해 주세요.';
  if (c === 'credits_used') return '이미 쓴 크레딧이 있어서 환불할 수 없어요.';
  if (c === 'refund_window') return '환불할 수 있는 기간이 지났어요.';
  if (c === 'store_refund') return '앱에서 산 크레딧은 App Store · Google Play에서 환불을 요청해 주세요.';
  if (c === 'not_refundable') return '환불할 수 없는 충전이에요.';
  if (c === 'payment_provider') return '결제 서비스에 연결하지 못했어요. 잠시 뒤 다시 해 주세요.';
  if (c === 'network' || c === 'timeout') return '인터넷 연결을 확인해 주세요.';
  return '잠시 뒤 다시 해 주세요.';
}
const KIND = { topup: '충전', purchase: '프레임 구매', sale: '판매 수익', commission: '수수료', refund: '환불', clawback: '환불 회수', adjust: '조정' };

/* ---------- state ---------- */
let st = null, pk = null, loading = null;
const fns = new Set();
const emit = () => fns.forEach((f) => { try { f(st); } catch (e) { console.warn('[wallet]', e); } });
async function refresh() {
  if (!B() || !signedIn()) { st = null; emit(); return null; }
  if (!loading) {
    loading = B().invoke('wallet-get', { limit: 30 }).then((r) => { st = r; emit(); return r; })
      .catch((e) => { console.warn('[wallet] get', e && e.code); throw e; }).finally(() => { loading = null; });
  }
  return loading;
}
async function packages(force) {
  if (!B()) return null;
  if (!pk || force) pk = await B().invoke('wallet-packages', {});
  return pk;
}

/* ---------- native: RevenueCat consumables ---------- */
function plugin() {
  const C = Cap();
  if (!C) return null;
  if (C.Plugins && C.Plugins.Purchases) return C.Plugins.Purchases;
  try { return typeof C.registerPlugin === 'function' ? C.registerPlugin('Purchases') : null; } catch (e) { return null; }
}
const nativeReady = () => isNative() && CFG.NATIVE_PURCHASES === true && !!plugin();
async function buyNative(id) {
  const P = plugin();
  try { const c = await P.isConfigured(); if (c && c.isConfigured === false) throw new Error('not configured'); } catch (e) { throw Object.assign(new Error('rc'), { code: 'not_configured' }); }
  const r = await P.getProducts({ productIdentifiers: [id], type: 'NON_SUBSCRIPTION' });
  const prod = r && r.products && r.products[0];
  if (!prod) throw Object.assign(new Error('no product'), { code: 'not_configured' });
  try { await P.purchaseStoreProduct({ product: prod }); }
  catch (e) { if (e && (e.userCancelled || (e.data && e.data.userCancelled) || String(e.code) === '1')) return { cancelled: true }; throw e; }
  // The RevenueCat webhook credits the wallet; ask the server to re-check through the RevenueCat API too.
  const before = st ? st.balance : 0;
  for (let i = 0; i < 6; i++) {
    try { await B().invoke('wallet-sync-store', {}); } catch (e) { /* webhook may still come */ }
    const s = await refresh().catch(() => null);
    if (s && s.balance > before) return { ok: true };
    await new Promise((res) => setTimeout(res, 1500 + i * 1000));
  }
  return { pending: true };
}

/* ---------- top-up ---------- */
async function topup(packageId, method) {
  if (!B()) throw Object.assign(new Error('nc'), { code: 'not_configured' });
  if (!signedIn()) { try { MC.auth.open(); } catch (e) { /* ignore */ } throw Object.assign(new Error('login'), { code: 'login_required' }); }
  if (isNative()) {
    if (!nativeReady()) throw Object.assign(new Error('native off'), { code: 'not_configured' });
    return buyNative(packageId);
  }
  const r = await B().invoke('wallet-topup', { packageId, method: method || 'stripe' });
  if (r.url) {
    // Only the hosted Stripe Checkout page; the server checked the address too.
    if (!/^https:\/\/checkout\.stripe\.com\//.test(r.url)) throw Object.assign(new Error('bad url'), { code: 'payment_provider' });
    try { sessionStorage.setItem('momentcut:wallet:order', r.orderId); } catch (e) { /* ignore */ }
    location.assign(r.url);
    return { redirect: true };
  }
  await refresh().catch(() => {});
  return r;
}
async function refund(orderId) {
  await B().invoke('wallet-refund', { orderId });
  await refresh().catch(() => {});
}

/* ---------- UI ---------- */
const CSS = `
.mcw{display:flex;flex-direction:column;gap:12px;text-align:left}
.mcw-test{display:flex;gap:8px;align-items:flex-start;padding:10px 12px;border-radius:var(--mc-r-md,12px);border:1px dashed var(--mc-gold,#f2c14e);background:var(--mc-sel-bg,rgba(242,193,78,.08));font-size:var(--mc-fs-sm,13px);color:var(--mc-text,#fff)}
.mcw-test b{color:var(--mc-gold,#f2c14e)}
.mcw-bal{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.mcw-bal>div{padding:12px 14px;border-radius:var(--mc-r-md,12px);background:var(--mc-surface-2,rgba(255,255,255,.06));border:1px solid var(--mc-border,rgba(255,255,255,.12))}
.mcw-bal small{display:block;color:var(--mc-muted,#bbb);font-size:var(--mc-fs-xs,12px)}
.mcw-bal b{display:block;font-size:var(--mc-fs-xl,22px);font-variant-numeric:tabular-nums;margin-top:2px}
.mcw-bal .mcw-earn b{font-size:var(--mc-fs-lg,18px)}
.mcw-packs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.mcw-pack{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;min-height:64px;padding:8px;border-radius:var(--mc-r-md,12px);border:1px solid var(--mc-border-strong,rgba(255,255,255,.25));background:var(--mc-surface,rgba(255,255,255,.08));color:var(--mc-text,#fff);font:inherit;cursor:pointer}
.mcw-pack:hover{background:var(--mc-surface-hover,rgba(255,255,255,.13))}
.mcw-pack:focus-visible{outline:2px solid var(--mc-focus,#f2c14e);outline-offset:2px}
.mcw-pack b{font-size:var(--mc-fs-md,15px);font-variant-numeric:tabular-nums}
.mcw-pack small{color:var(--mc-muted,#bbb);font-size:var(--mc-fs-xs,12px)}
.mcw-pack[disabled]{opacity:.5;cursor:default}
.mcw-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.mcw-calm{color:var(--mc-muted,#bbb);font-size:var(--mc-fs-sm,13px);margin:0}
.mcw-msg{min-height:1.2em;margin:0;font-size:var(--mc-fs-sm,13px);color:var(--mc-gold,#f2c14e)}
.mcw-hist{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;max-height:300px;overflow:auto;border-top:1px solid var(--mc-border,rgba(255,255,255,.12))}
.mcw-hist li{display:grid;grid-template-columns:1fr auto;gap:2px 10px;padding:9px 2px;border-bottom:1px solid var(--mc-border,rgba(255,255,255,.08));font-size:var(--mc-fs-sm,13px)}
.mcw-hist .amt{font-variant-numeric:tabular-nums;font-weight:600;text-align:right}
.mcw-hist .amt.plus{color:var(--mc-gold,#f2c14e)}
.mcw-hist small{color:var(--mc-muted,#bbb);font-size:var(--mc-fs-xs,12px)}
.mcw-tag{display:inline-block;margin-left:6px;padding:1px 6px;border-radius:var(--mc-r-pill,999px);border:1px solid var(--mc-border-strong,rgba(255,255,255,.25));font-size:10.5px;color:var(--mc-muted,#bbb);vertical-align:1px}
.mcw-orders button{min-height:36px;padding:4px 10px;font-size:var(--mc-fs-xs,12px)}
.mcw h3{margin:4px 0 0;font-size:var(--mc-fs-md,15px)}
.mcw-sheet .modal-card{text-align:left;max-width:440px}
.mcw-x{position:absolute;top:10px;right:10px;width:44px;height:44px;border:0;border-radius:50%;background:none;color:var(--mc-text,#fff);font-size:24px;cursor:pointer}
@media (max-width:420px){.mcw-packs{grid-template-columns:1fr}}
`;
let cssDone = false;
function css() { if (cssDone) return; cssDone = true; const s = document.createElement('style'); s.textContent = CSS; (document.head || document.body).appendChild(s); }

function testBanner(mode) {
  if (mode === 'live') return null;
  return h('div', { class: 'mcw-test', role: 'note' }, h('span', { 'aria-hidden': 'true', text: '🧪' }),
    h('span', null, h('b', { text: '테스트 모드' }), ' · 실제 결제는 되지 않아요. 크레딧과 거래 기록은 테스트용이에요.'));
}
function packButtons(p, onPick) {
  const wrap = h('div', { class: 'mcw-packs', role: 'group', 'aria-label': '충전할 크레딧' });
  const list = isNative() ? (CFG.PACKS || []) : (p && p.packages) || [];
  list.forEach((x) => {
    const priceLine = isNative() ? '스토어 가격으로 결제' : won(x.price);
    wrap.appendChild(h('button', { type: 'button', class: 'mcw-pack', 'data-id': x.id, onclick: () => onPick(x) }, h('b', { text: fmt(x.credits) }), h('small', { text: priceLine })));
  });
  return wrap;
}
// The buying part (used by the panel and the "크레딧이 모자라요" sheet). Resolves once a top-up went through or redirected.
function buyBox(p, msgEl, done) {
  const box = h('div', { class: 'mcw' });
  if (isNative()) {
    if (!nativeReady()) { box.appendChild(h('p', { class: 'mcw-calm', text: '앱에서 크레딧 충전은 준비 중이에요.' })); return box; }
    box.appendChild(packButtons(p, async (x) => {
      msgEl.textContent = '스토어 결제 창을 여는 중이에요…';
      try {
        const r = await topup(x.id);
        msgEl.textContent = r && r.cancelled ? '' : r && r.pending ? '결제가 확인되면 곧 크레딧이 들어와요.' : '충전했어요.';
        if (r && r.ok) done && done();
      } catch (e) { msgEl.textContent = errText(e); }
    }));
    box.appendChild(h('p', { class: 'mcw-calm', text: 'App Store · Google Play 계정으로 결제돼요. 환불은 스토어에서 요청해요.' }));
    return box;
  }
  const methods = (p && p.methods) || {};
  if (!methods.stripe && !methods.test) { box.appendChild(h('p', { class: 'mcw-calm', text: '크레딧 충전은 준비 중이에요.' })); return box; }
  box.appendChild(packButtons(p, async (x) => {
    msgEl.textContent = methods.stripe ? '결제 페이지로 이동하는 중이에요…' : '충전하는 중이에요…';
    try {
      const r = await topup(x.id, methods.stripe ? 'stripe' : 'test');
      if (r && r.redirect) return;
      msgEl.textContent = (r && r.test ? '테스트 크레딧을 ' : '크레딧을 ') + fmt(r.credited) + ' 넣었어요.';
      done && done();
    } catch (e) { msgEl.textContent = errText(e); }
  }));
  if (methods.stripe && methods.test) {
    box.appendChild(h('button', { type: 'button', class: 'secondary', text: '🧪 결제 없이 테스트 크레딧 1,000 받기', onclick: async () => {
      msgEl.textContent = '충전하는 중이에요…';
      try { const r = await topup(p.packages[0].id, 'test'); msgEl.textContent = '테스트 크레딧을 ' + fmt(r.credited) + ' 넣었어요.'; done && done(); } catch (e) { msgEl.textContent = errText(e); }
    } }));
  }
  box.appendChild(h('p', { class: 'mcw-calm', text: methods.stripe
    ? `Stripe 결제 페이지에서 결제해요${p.mode === 'live' ? '' : ' (테스트: 실제로 돈이 나가지 않아요)'}. 쓰지 않은 충전은 ${p.refundDays || 7}일 안에 환불할 수 있어요.`
    : '테스트 모드에서는 결제 없이 테스트 크레딧이 들어와요.' }));
  return box;
}

function historyList(s) {
  const ul = h('ul', { class: 'mcw-hist', 'aria-label': '크레딧 내역' });
  (s.history || []).forEach((x) => {
    const plus = x.amount > 0;
    ul.appendChild(h('li', null,
      h('span', null, KIND[x.kind] || x.kind, x.bucket === 'earned' ? h('span', { class: 'mcw-tag', text: '수익' }) : null, x.test ? h('span', { class: 'mcw-tag', text: '테스트' }) : null),
      h('span', { class: 'amt' + (plus ? ' plus' : ''), text: (plus ? '+' : '') + (x.amount || 0).toLocaleString('ko-KR') }),
      h('small', { text: [day(x.at), x.memo && x.kind !== 'topup' ? x.memo : ''].filter(Boolean).join(' · ') }),
      h('small', { class: 'amt', text: x.balanceAfter != null ? '잔액 ' + x.balanceAfter.toLocaleString('ko-KR') : '' })));
  });
  if (!ul.children.length) ul.appendChild(h('li', null, h('span', { class: 'mcw-calm', text: '아직 내역이 없어요.' })));
  return ul;
}
function ordersList(s, onDone, msgEl) {
  const rows = (s.orders || []).filter((o) => o.status === 'paid' && o.provider !== 'revenuecat' && Date.now() - (o.paidAt || 0) < (s.refundDays || 7) * 86400000);
  if (!rows.length || isNative()) return null;
  const box = h('div', { class: 'mcw-orders' }, h('h3', { text: '환불할 수 있는 충전' }),
    h('p', { class: 'mcw-calm', text: `쓰지 않은 충전은 ${s.refundDays || 7}일 안에 전액 환불돼요(청약철회).` }));
  rows.forEach((o) => box.appendChild(h('div', { class: 'mcw-row' },
    h('span', { text: `${day(o.createdAt)} · ${fmt(o.credits)}${o.test ? ' (테스트)' : ''}` }),
    h('button', { type: 'button', class: 'secondary', text: '환불 요청', onclick: async (e) => {
      if (!window.confirm(`${fmt(o.credits)} 충전을 환불할까요? 크레딧이 그만큼 빠져요.`)) return;
      e.target.disabled = true;
      try { await refund(o.orderId); msgEl.textContent = '환불을 요청했어요.'; onDone(); } catch (err) { msgEl.textContent = errText(err); e.target.disabled = false; }
    } }))));
  return box;
}

// 크레딧 page body (js/account.js puts this in 설정 > 계정 > 크레딧).
function renderPanel(container) {
  css();
  container.innerHTML = '';
  if (!B()) { container.appendChild(h('p', { class: 'mcw-calm', text: 'Moment Cut 크레딧은 준비 중이에요.' })); return; }
  if (!signedIn()) { container.appendChild(h('p', { class: 'mcw-calm', text: '로그인하면 크레딧을 충전하고 프레임 마켓에서 쓸 수 있어요.' })); return; }
  const root = h('div', { class: 'mcw' });
  const msg = h('p', { class: 'mcw-msg', role: 'status', 'aria-live': 'polite' });
  container.appendChild(root);
  root.appendChild(h('p', { class: 'mcw-calm', text: '불러오는 중이에요…' }));
  const draw = (s, p) => {
    root.innerHTML = '';
    const tb = testBanner((s && s.mode) || (p && p.mode));
    if (tb) root.appendChild(tb);
    root.appendChild(h('div', { class: 'mcw-bal' },
      h('div', null, h('small', { text: '내 크레딧' }), h('b', { text: (s.balance || 0).toLocaleString('ko-KR') })),
      h('div', { class: 'mcw-earn' }, h('small', { text: '판매 수익 (정산 준비 중)' }), h('b', { text: (s.earned || 0).toLocaleString('ko-KR') }))));
    root.appendChild(h('h3', { text: '충전하기' }));
    root.appendChild(buyBox(p, msg, () => load()));
    root.appendChild(msg);
    const ol = ordersList(s, () => load(), msg);
    if (ol) root.appendChild(ol);
    root.appendChild(h('h3', { text: '내역' }));
    root.appendChild(historyList(s));
    root.appendChild(h('p', { class: 'mcw-calm', text: '판매 수익은 크레딧과 따로 쌓여요. 출금(정산)은 아직 준비 중이에요.' }));
  };
  const load = () => Promise.all([refresh(), packages().catch(() => null)])
    .then(([s, p]) => { if (s) draw(s, p); })
    .catch((e) => { root.innerHTML = ''; root.appendChild(h('p', { class: 'mcw-calm', text: errText(e) })); });
  load();
}

// "크레딧이 모자라요" sheet for js/market.js. Resolves true when the balance went up (or the page left for Stripe).
function topupSheet(need) {
  css();
  return new Promise((resolve) => {
    const last = document.activeElement;
    const msg = h('p', { class: 'mcw-msg', role: 'status', 'aria-live': 'polite' });
    const card = h('div', { class: 'modal-card' });
    const sheet = h('div', { class: 'modal mcw-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mcwSheetT' }, card);
    const close = (v) => { sheet.remove(); try { last && last.focus && last.focus(); } catch (e) { /* ignore */ } resolve(v); };
    sheet.addEventListener('click', (e) => { if (e.target === sheet) close(false); });
    sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(false); } });
    card.append(h('button', { type: 'button', class: 'mcw-x', 'aria-label': '닫기', text: '×', onclick: () => close(false) }),
      h('h2', { id: 'mcwSheetT', text: '크레딧 충전' }),
      h('p', { class: 'mcw-calm', text: need ? `${fmt(need)}이 더 필요해요.` : '충전할 크레딧을 골라 주세요.' }));
    document.body.appendChild(sheet);
    packages().then((p) => {
      const tb = testBanner(p && p.mode);
      if (tb) card.appendChild(tb);
      card.appendChild(buyBox(p, msg, () => close(true)));
      card.appendChild(msg);
      const f = card.querySelector('.mcw-pack,.secondary'); try { f && f.focus(); } catch (e) { /* ignore */ }
    }).catch((e) => { card.appendChild(h('p', { class: 'mcw-calm', text: errText(e) })); });
  });
}

function deleteNote() {
  if (!st || !(st.balance > 0 || st.earned > 0)) return '';
  return `남은 크레딧 ${(st.balance || 0).toLocaleString('ko-KR')}과 판매 수익 ${(st.earned || 0).toLocaleString('ko-KR')}은 계정과 함께 사라지고 되돌릴 수 없어요. 결제·구매 기록은 법에 따라 이름 없이 5년 보관돼요.`;
}

/* ---------- back from Stripe Checkout: ?mc_pay=done|cancel&order=… ---------- */
let pendingReturn = null;
MC.hooks.route.push((q) => {
  const p = q.get('mc_pay');
  if (!p) return false;
  const order = String(q.get('order') || '');
  pendingReturn = { done: p === 'done', order: /^o_[A-Za-z0-9_-]{16}$/.test(order) ? order : null };
  try {
    q.delete('mc_pay'); q.delete('order');
    const qs = q.toString();
    history.replaceState(history.state, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
  } catch (e) { /* ignore */ }
  try { MC.show('s-intro'); } catch (e) { /* ignore */ }
  return true;
});
async function handleReturn() {
  const r = pendingReturn; pendingReturn = null;
  if (!r) return;
  const open = () => { try { if (MC.account && MC.account.open) MC.account.open('wallet'); } catch (e) { /* ignore */ } };
  if (!r.done) { toast('충전을 취소했어요'); open(); return; }
  if (!B() || !r.order) { open(); return; }
  // the account may still be loading (Firebase restores the session asynchronously)
  for (let i = 0; i < 20 && !signedIn(); i++) await new Promise((res) => setTimeout(res, 250));
  let status = 'pending';
  for (let i = 0; i < 5 && status === 'pending'; i++) {
    try { status = (await B().invoke('wallet-confirm', { orderId: r.order })).status; } catch (e) { status = 'error'; }
    if (status === 'pending') await new Promise((res) => setTimeout(res, 1500));
  }
  await refresh().catch(() => {});
  toast(status === 'paid' ? '크레딧을 충전했어요' : status === 'pending' ? '결제를 확인하고 있어요. 잠시 뒤 내역을 확인해 주세요.' : '결제를 확인하지 못했어요. 내역을 확인해 주세요.');
  open();
}

MC.wallet = {
  available: () => !!B(), signedIn, native: isNative, state: () => st, refresh, packages, topup, refund, fmt, won, errText,
  onChange(fn) { if (typeof fn !== 'function') return () => {}; fns.add(fn); return () => fns.delete(fn); },
  renderPanel, topupSheet, deleteNote,
  _t: { buyBox, historyList, nativeReady, handleReturn: () => handleReturn(), setState: (s) => { st = s; emit(); } }
};
MC.onReady(() => {
  css();
  if (B() && MC.backend.onUser) MC.backend.onUser((u) => { if (u && !u.is_anonymous) refresh().catch(() => {}); else { st = null; emit(); } });
  if (pendingReturn) setTimeout(handleReturn, 0);
});
})();

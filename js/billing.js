// Moment Cut billing: entitlements + paywall.
// Native app (Capacitor + RevenueCat): real App Store / Google Play purchases.
// Web: plans are shown for information, purchase happens in the app; a hidden "테스트 코드" unlocks for testing.
(() => {
  'use strict';
  const MC = window.MC;
  if (!MC) return;
  const CFG = window.MC_CONFIG || {};
  const ENT = CFG.ENTITLEMENTS || { PRO: 'pro', EVENT: 'event' };
  const PROD = CFG.PRODUCTS || { EVENT_PASS: 'event_pass_7d', PRO_MONTHLY: 'pro_monthly', PRO_YEARLY: 'pro_yearly' };
  const DAY = 86400000;
  const EVENT_DAYS = CFG.EVENT_PASS_DAYS || 7;
  const LS_TEST = 'mc_test_unlock_until';
  const LS_CACHE = 'mc_billing_cache_v1';

  // Paid features. Every one is unlocked by 'pro' or an active 'event' pass.
  const FEATURES = {
    duo: { name: '친구와 같이 찍기', desc: '서로 다른 폰 두 대로 한 프레임에 같이 찍어요' },
    gallery: { name: '손님 폰 갤러리', desc: '행사 사진을 손님이 QR로 바로 받아 가요' },
    event: { name: '행사 모드', desc: '무인 촬영, 자동 초기화, 키오스크 화면' },
    studio: { name: '로고 프레임', desc: '내 로고와 문구를 넣은 맞춤 프레임' }
  };
  const PLANS = [
    { id: PROD.EVENT_PASS, title: '7일 행사 이용권', sub: '결혼식·생일·교회 행사에 딱 일주일', note: '자동 갱신 없음', kind: 'event' },
    { id: PROD.PRO_MONTHLY, title: '프리미엄 월간', sub: '모든 유료 기능을 매달', note: '매월 자동 갱신', kind: 'sub' },
    { id: PROD.PRO_YEARLY, title: '프리미엄 연간', sub: '1년 내내 가장 알뜰하게', note: '매년 자동 갱신', kind: 'sub', best: true }
  ];

  /* ---------- platform ---------- */
  const Cap = () => window.Capacitor;
  const isNative = () => { try { return !!(Cap() && Cap().isNativePlatform && Cap().isNativePlatform()); } catch (e) { return false; } };
  const platform = () => { try { return Cap().getPlatform(); } catch (e) { return 'web'; } };
  function plugin(name) {
    const C = Cap();
    if (!C) return null;
    if (C.Plugins && C.Plugins[name]) return C.Plugins[name];
    if (typeof C.registerPlugin === 'function') { try { return C.registerPlugin(name); } catch (e) { /* fall through */ } }
    if (typeof C.nativePromise === 'function') return new Proxy({}, { get: (_, m) => (m === 'then' || typeof m !== 'string' || m === 'addCustomerInfoUpdateListener' ? undefined : (opts) => C.nativePromise(name, m, opts || {})) });
    return null;
  }
  const now = () => Date.now();
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* private mode */ } };
  const baseProductId = (id) => String(id || '').split(':')[0];
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* not ready */ } };

  /* ---------- state ---------- */
  // {pro:bool, proUntil:ms|null, eventUntil:ms|0, source:'store'|'test'|'cache'|'none', checkedAt:ms}
  let state = null;
  let initPromise = null;
  let Purchases = null;
  let offeringsCache = null;
  let rcReady = false;   // RevenueCat configured on this device

  function testUntil() { const v = Number(lsGet(LS_TEST) || 0); return v > now() ? v : 0; }

  function computeFromCustomerInfo(info) {
    const active = (info && info.entitlements && info.entitlements.active) || {};
    const pro = active[ENT.PRO];
    const proActive = !!(pro && pro.isActive !== false);
    const proUntil = proActive ? (pro.expirationDateMillis || (pro.expirationDate ? Date.parse(pro.expirationDate) : null)) : null;
    // Non-renewing pass: RevenueCat never expires it, so expiry = latest purchase of the pass + EVENT_DAYS.
    let lastEvent = 0;
    for (const t of (info && info.nonSubscriptionTransactions) || []) {
      if (baseProductId(t.productIdentifier) !== PROD.EVENT_PASS) continue;
      const ms = t.purchaseDateMillis || Date.parse(t.purchaseDate || '');
      if (ms && ms > lastEvent) lastEvent = ms;
    }
    const eventUntil = lastEvent ? lastEvent + EVENT_DAYS * DAY : 0;
    return { pro: proActive, proUntil, eventUntil, source: 'store', checkedAt: now() };
  }

  function saveCache(s) { if (s && s.source === 'store') lsSet(LS_CACHE, JSON.stringify(s)); }
  function loadCache() {
    try {
      const s = JSON.parse(lsGet(LS_CACHE) || 'null');
      if (!s) return null;
      // Offline grace: trust a cached subscription until its expiry, or 3 days after the last check if no expiry.
      const proOk = s.pro && (s.proUntil ? s.proUntil > now() : (now() - s.checkedAt) < 3 * DAY);
      return { pro: !!proOk, proUntil: s.proUntil || null, eventUntil: s.eventUntil || 0, source: 'cache', checkedAt: s.checkedAt };
    } catch (e) { return null; }
  }

  function webState() {
    const t = testUntil();
    return { pro: false, proUntil: null, eventUntil: t, source: t ? 'test' : 'none', checkedAt: now() };
  }

  async function init() {
    if (!isNative()) { state = webState(); return state; }
    Purchases = plugin('Purchases');
    const key = platform() === 'ios' ? CFG.REVENUECAT_IOS_KEY : CFG.REVENUECAT_ANDROID_KEY;
    if (!Purchases || !key || key === 'REPLACE_ME') {
      console.warn('[billing] RevenueCat not configured (plugin or key missing)');
      state = loadCache() || { pro: false, proUntil: null, eventUntil: 0, source: 'none', checkedAt: now() };
      return state;
    }
    try {
      let configured = false;
      try { configured = !!(await Purchases.isConfigured()).isConfigured; } catch (e) { /* older plugin */ }
      if (!configured) await Purchases.configure({ apiKey: key });
      rcReady = true;
      if (typeof Purchases.addCustomerInfoUpdateListener === 'function') {
        try {
          Promise.resolve(Purchases.addCustomerInfoUpdateListener((info) => { applyInfo(info && info.customerInfo ? info.customerInfo : info); })).catch(() => {});
        } catch (e) { /* listener unavailable */ }
      }
      const r = await Purchases.getCustomerInfo();
      applyInfo(r && r.customerInfo);
    } catch (e) {
      console.warn('[billing] init failed', e);
      state = loadCache() || { pro: false, proUntil: null, eventUntil: 0, source: 'none', checkedAt: now() };
    }
    return state;
  }

  function applyInfo(info) {
    if (!info) return state;
    state = computeFromCustomerInfo(info);
    state.managementURL = info.managementURL || null;
    saveCache(state);
    updateChip();
    return state;
  }

  function ensure() {
    if (!initPromise) initPromise = init().then(() => { updateChip(); return state; });
    return initPromise;
  }

  function isActive(s) {
    if (!s) return false;
    if (s.pro && (!s.proUntil || s.proUntil > now())) return true;
    if (s.eventUntil && s.eventUntil > now()) return true;
    return false;
  }

  async function currentState() {
    await ensure();
    if (!isNative()) state = webState(); // test unlock may have been entered or expired
    return state;
  }

  async function entitled(feature) {
    if (feature && !FEATURES[feature]) console.warn('[billing] unknown feature', feature);
    return isActive(await currentState());
  }

  async function requirePro(feature) {
    if (await entitled(feature)) return true;
    return openPaywall(feature);
  }

  /* ---------- store actions (native) ---------- */
  async function getOfferings() {
    if (offeringsCache) return offeringsCache;
    const r = await Purchases.getOfferings();
    const off = (CFG.OFFERING_ID && r && r.all && r.all[CFG.OFFERING_ID]) || (r && r.current);
    const map = {};
    for (const p of (off && off.availablePackages) || []) map[baseProductId(p.product && p.product.identifier)] = p;
    offeringsCache = map;
    return map;
  }

  async function purchase(productId) {
    const pkgs = await getOfferings();
    const pkg = pkgs[productId];
    if (!pkg) throw Object.assign(new Error('상품을 찾지 못했어요'), { code: 'NO_PRODUCT' });
    const r = await Purchases.purchasePackage({ aPackage: pkg });
    applyInfo(r && r.customerInfo);
    return isActive(state);
  }

  async function restore() {
    const r = await Purchases.restorePurchases();
    applyInfo(r && r.customerInfo);
    return isActive(state);
  }

  const isCancel = (e) => {
    const code = String((e && (e.code != null ? e.code : e.data && e.data.code)) ?? '');
    return code === '1' || !!(e && (e.userCancelled || (e.data && e.data.userCancelled)));
  };

  function openExternal(url) {
    const a = document.createElement('a');
    a.href = url; a.target = '_blank'; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
  }
  function manageSubscriptions() {
    const url = (state && state.managementURL) ||
      (platform() === 'android'
        ? CFG.MANAGE_SUBSCRIPTIONS_ANDROID + '?package=' + encodeURIComponent(CFG.ANDROID_PACKAGE || '')
        : CFG.MANAGE_SUBSCRIPTIONS_IOS);
    openExternal(url);
  }
  const pageURL = (name) => { let b = ''; try { b = MC.appBase(); } catch (e) { b = MC.PUBLIC_URL || ''; } b = b.replace(/[^/]*$/, ''); return b + name; };

  /* ---------- web test code ---------- */
  async function sha256Hex(text) {
    if (!(window.crypto && crypto.subtle)) throw new Error('nocrypto');
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  async function redeemTestCode(code) {
    if (isNative()) return false; // store builds never accept codes (App Store 3.1.1 / Play payments policy)
    const norm = String(code || '').trim().toUpperCase();
    if (!norm || !CFG.TEST_UNLOCK_SHA256) return false;
    const h = await sha256Hex(norm);
    if (h !== String(CFG.TEST_UNLOCK_SHA256).toLowerCase()) return false;
    lsSet(LS_TEST, String(now() + (CFG.TEST_UNLOCK_DAYS || 7) * DAY));
    state = webState();
    updateChip();
    return true;
  }

  /* ---------- UI ---------- */
  const CSS = `
  .mcpw{position:fixed;inset:0;z-index:200;display:flex;align-items:center;justify-content:center;background:rgba(5,8,20,.72);padding:16px;backdrop-filter:blur(4px)}
  .mcpw[hidden]{display:none}
  .mcpw-card{position:relative;width:min(520px,100%);max-height:calc(100vh - 32px);overflow:auto;background:linear-gradient(180deg,var(--bg2),var(--bg1));border:1px solid var(--line);border-radius:22px;padding:22px 20px 16px;color:var(--text);box-shadow:0 20px 60px rgba(0,0,0,.5)}
  .mcpw h2{margin:0 0 4px;font-weight:normal;color:var(--gold);font-size:24px;text-align:center}
  .mcpw .mcpw-lead{margin:0 0 14px;text-align:center;color:var(--muted);font-size:14px}
  .mcpw-x{position:absolute;top:10px;right:12px;background:none;border:none;color:var(--muted);font-size:24px;cursor:pointer;line-height:1;padding:6px}
  .mcpw-feats{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:0 0 14px;padding:0;list-style:none}
  .mcpw-feats li{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:8px 10px;font-size:14px}
  .mcpw-feats li.on{border-color:var(--gold)}
  .mcpw-feats li small{display:block;color:var(--muted);font-size:12px;margin-top:2px}
  .mcpw-plans{display:flex;flex-direction:column;gap:8px}
  .mcpw-plan{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;text-align:left;background:var(--panel);border:2px solid var(--line);border-radius:14px;padding:12px 14px;color:var(--text);font:inherit;cursor:pointer}
  .mcpw-plan:hover:not(:disabled),.mcpw-plan:focus-visible{border-color:var(--gold)}
  .mcpw-plan:disabled{cursor:default;opacity:.85}
  .mcpw-plan b{font-weight:normal;font-size:17px;display:block}
  .mcpw-plan small{color:var(--muted);font-size:12px}
  .mcpw-plan .p{font-size:16px;color:var(--gold);white-space:nowrap;text-align:right}
  .mcpw-plan .p small{display:block}
  .mcpw-best{display:inline-block;margin-left:6px;font-size:11px;background:var(--gold);color:#2a1d00;border-radius:999px;padding:1px 7px;vertical-align:2px}
  .mcpw-msg{min-height:18px;margin:10px 0 0;text-align:center;font-size:14px;color:var(--gold)}
  .mcpw-links{display:flex;flex-wrap:wrap;gap:4px 12px;justify-content:center;margin-top:10px}
  .mcpw-links button,.mcpw-links a{background:none;border:none;color:var(--muted);font:inherit;font-size:13px;text-decoration:underline;cursor:pointer;padding:4px}
  .mcpw-legal{color:var(--muted);font-size:11.5px;line-height:1.5;margin:10px 2px 0;text-align:center}
  .mcpw-web{margin:12px 0 0;padding:10px;border:1px dashed var(--line);border-radius:12px;text-align:center;font-size:14px}
  .mcpw-test{display:flex;gap:6px;justify-content:center;margin-top:8px}
  .mcpw-test input{flex:1;max-width:200px;background:rgba(0,0,0,.25);border:1px solid var(--line);border-radius:10px;color:var(--text);padding:8px 10px;font:inherit;font-size:14px}
  .mcpw-test button{background:var(--panel);border:1px solid var(--line);color:var(--text);border-radius:10px;padding:8px 12px;font:inherit;font-size:14px;cursor:pointer}
  .mcpw-status{background:rgba(242,193,78,.12);border:1px solid var(--gold);border-radius:12px;padding:8px 10px;text-align:center;font-size:14px;margin:0 0 12px}
  .mc-pro-chip{display:inline-flex;align-items:center;height:26px;align-self:center;padding:0 9px;border-radius:999px;background:linear-gradient(180deg,#ffd978,#e0a92e);color:#2a1d00;font-size:12px;letter-spacing:.06em;cursor:pointer;border:none;font-family:inherit}
  @media (max-width:420px){.mcpw-feats{grid-template-columns:1fr}}
  `;

  let el = null, resolver = null, highlighted = null;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtDate = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}월 ${d.getDate()}일`; };

  function build() {
    if (el) return el;
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    el = document.createElement('div');
    el.className = 'mcpw'; el.hidden = true;
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'mcpwTitle');
    el.innerHTML = `<div class="mcpw-card">
      <button class="mcpw-x" data-a="close" aria-label="닫기">×</button>
      <h2 id="mcpwTitle">Moment Cut 프리미엄</h2>
      <p class="mcpw-lead" id="mcpwLead">행사와 특별한 날을 위한 기능을 열어요</p>
      <div id="mcpwStatus"></div>
      <ul class="mcpw-feats" id="mcpwFeats"></ul>
      <div class="mcpw-plans" id="mcpwPlans"></div>
      <div id="mcpwWeb"></div>
      <p class="mcpw-msg" id="mcpwMsg" aria-live="polite"></p>
      <p class="mcpw-legal" id="mcpwLegal"></p>
      <div class="mcpw-links" id="mcpwLinks"></div>
    </div>`;
    document.body.appendChild(el);
    el.addEventListener('click', onClick);
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    return el;
  }

  const $in = (id) => el.querySelector('#' + id);
  const setMsg = (t) => { $in('mcpwMsg').textContent = t || ''; };

  function renderStatic() {
    $in('mcpwFeats').innerHTML = Object.entries(FEATURES).map(([id, f]) =>
      `<li class="${id === highlighted ? 'on' : ''}">${esc(f.name)}<small>${esc(f.desc)}</small></li>`).join('');
    const s = state;
    let status = '';
    if (s && s.pro && (!s.proUntil || s.proUntil > now())) status = `프리미엄 이용 중이에요${s.proUntil ? ` · ${fmtDate(s.proUntil)}까지` : ''}`;
    else if (s && s.eventUntil > now()) status = `${s.source === 'test' ? '테스트 코드' : '7일 행사 이용권'} 이용 중 · ${fmtDate(s.eventUntil)}까지`;
    $in('mcpwStatus').innerHTML = status ? `<div class="mcpw-status">${esc(status)}</div>` : '';
    const native = isNative();
    const store = platform() === 'android' ? 'Google 계정' : 'Apple ID';
    $in('mcpwLegal').textContent = native
      ? `결제는 구매 확인 시 ${store}로 청구돼요. 프리미엄 월간·연간은 기간이 끝나기 최소 24시간 전에 해지하지 않으면 같은 가격으로 자동 갱신되고, 갱신 요금은 기간 종료 전 24시간 안에 청구돼요. 구독은 구독 관리에서 언제든 해지할 수 있어요. 7일 행사 이용권은 구매한 때부터 7일 동안 쓸 수 있고 자동 갱신되지 않아요.`
      : '프리미엄 월간·연간은 자동 갱신 구독이고, 7일 행사 이용권은 자동 갱신되지 않아요.';
    $in('mcpwLinks').innerHTML = (native ? '<button data-a="restore">구매 복원</button><button data-a="manage">구독 관리</button>' : '') +
      '<button data-a="terms">이용약관</button><button data-a="privacy">개인정보처리방침</button>';
    $in('mcpwWeb').innerHTML = native ? '' : `<div class="mcpw-web">결제는 앱스토어·구글 플레이 앱에서 구매할 수 있어요.
      <div class="mcpw-test"><input id="mcpwCode" type="text" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="테스트 코드" aria-label="테스트 코드"><button data-a="code">확인</button></div></div>`;
    const ci = $in('mcpwCode');
    if (ci) ci.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); redeemFromInput(); } });
  }

  function planRow(p, price, enabled) {
    return `<button class="mcpw-plan" data-a="buy" data-id="${esc(p.id)}" ${enabled ? '' : 'disabled'}>
      <span><b>${esc(p.title)}${p.best ? '<span class="mcpw-best">추천</span>' : ''}</b><small>${esc(p.sub)}</small></span>
      <span class="p">${esc(price || '')}<small>${esc(p.note)}</small></span></button>`;
  }

  async function renderPlans() {
    const box = $in('mcpwPlans');
    if (!isNative()) {
      const hint = CFG.WEB_PRICE_HINT || {};
      box.innerHTML = PLANS.map((p) => planRow(p, hint[p.id], false)).join('');
      return;
    }
    if (!Purchases) { box.innerHTML = ''; setMsg('지금은 결제를 불러올 수 없어요. 잠시 뒤 다시 열어 주세요.'); return; }
    box.innerHTML = PLANS.map((p) => planRow(p, '…', false)).join('');
    try {
      const pkgs = await getOfferings();
      box.innerHTML = PLANS.map((p) => { const k = pkgs[p.id]; return planRow(p, k && k.product ? k.product.priceString : '준비 중', !!k); }).join('');
      if (!Object.keys(pkgs).length) setMsg('상품 정보를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.');
    } catch (e) {
      console.warn('[billing] offerings', e);
      offeringsCache = null;
      box.innerHTML = PLANS.map((p) => planRow(p, '', false)).join('');
      setMsg('상품 정보를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.');
    }
  }

  async function redeemFromInput() {
    const ci = $in('mcpwCode');
    if (!ci) return;
    try {
      if (await redeemTestCode(ci.value)) { setMsg('테스트 코드가 적용됐어요. 7일 동안 모든 기능을 쓸 수 있어요.'); ci.value = ''; renderStatic(); finish(true); }
      else setMsg('코드가 맞지 않아요.');
    } catch (e) { setMsg('이 브라우저에서는 코드를 확인할 수 없어요.'); }
  }

  let busy = false;
  async function onClick(e) {
    if (e.target === el) { close(); return; }
    const b = e.target.closest('[data-a]');
    if (!b || busy) return;
    const a = b.dataset.a;
    if (a === 'close') return close();
    if (a === 'terms') return openExternal(pageURL('terms.html'));
    if (a === 'privacy') return openExternal(pageURL('privacy.html'));
    if (a === 'manage') return manageSubscriptions();
    if (a === 'code') return redeemFromInput();
    if (!isNative() || !Purchases) return;
    busy = true;
    el.querySelectorAll('button').forEach((x) => { x.dataset.wasDisabled = x.disabled ? '1' : ''; x.disabled = x.dataset.a !== 'close'; });
    try {
      if (a === 'buy') {
        setMsg('결제 창을 여는 중이에요…');
        const ok = await purchase(b.dataset.id);
        setMsg(ok ? '구매가 완료됐어요. 고마워요!' : '구매를 확인하는 중이에요. 잠시 뒤 다시 열어 주세요.');
        if (ok) { renderStatic(); toast('프리미엄 기능이 열렸어요 ✨'); finish(true); }
      } else if (a === 'restore') {
        setMsg('구매 내역을 확인하는 중이에요…');
        const ok = await restore();
        setMsg(ok ? '구매를 복원했어요.' : '복원할 구매 내역이 없어요.');
        if (ok) { renderStatic(); finish(true); }
      }
    } catch (err) {
      if (isCancel(err)) setMsg('');
      else { console.warn('[billing]', err); setMsg(err && err.code === 'NO_PRODUCT' ? '이 상품은 아직 준비 중이에요.' : '결제를 마치지 못했어요. 잠시 뒤 다시 시도해 주세요.'); }
    } finally {
      busy = false;
      if (el) el.querySelectorAll('button').forEach((x) => { x.disabled = x.dataset.wasDisabled === '1'; });
    }
  }

  let lastFocus = null;
  function openPaywall(feature) {
    build();
    highlighted = feature || null;
    const f = feature && FEATURES[feature];
    $in('mcpwLead').textContent = f ? `‘${f.name}’은(는) 프리미엄 기능이에요` : '행사와 특별한 날을 위한 기능을 열어요';
    setMsg('');
    if (resolver) { const r = resolver; resolver = null; r(false); }
    lastFocus = document.activeElement;
    el.hidden = false;
    return ensure().then(() => {
      renderStatic();
      renderPlans();
      const first = el.querySelector('.mcpw-x'); if (first) first.focus();
      return new Promise((res) => { resolver = res; });
    });
  }
  function finish(ok) {
    if (!ok) return;
    setTimeout(() => { if (resolver) { const r = resolver; resolver = null; r(true); } close(true); }, 900);
  }
  function close(silent) {
    if (!el || el.hidden) return;
    el.hidden = true;
    if (resolver) { const r = resolver; resolver = null; r(isActive(state)); }
    try { if (lastFocus && lastFocus.focus) lastFocus.focus(); } catch (e) { /* ignore */ }
    if (!silent) updateChip();
  }

  function updateChip() {
    const slot = document.getElementById('slotHeader');
    if (!slot) return;
    let chip = slot.querySelector('.mc-pro-chip');
    const on = isActive(state);
    if (!on) { if (chip) chip.remove(); return; }
    if (!chip) {
      chip = document.createElement('button');
      chip.className = 'mc-pro-chip';
      chip.type = 'button';
      chip.textContent = 'PRO';
      chip.onclick = () => openPaywall(null);
      slot.appendChild(chip);
    }
    const until = state.pro ? state.proUntil : state.eventUntil;
    chip.title = until ? `프리미엄 이용 중 · ${fmtDate(until)}까지` : '프리미엄 이용 중';
    chip.setAttribute('aria-label', chip.title);
  }

  /* ---------- install ---------- */
  const allFree = !!CFG.ALL_FREE;
  MC.entitled = allFree ? async () => true : entitled;
  MC.requirePro = allFree ? async () => true : requirePro;
  if (allFree) { const st = document.createElement('style'); st.textContent = '.duo-pro,.st-pro,.mc-pro-chip{display:none!important}'; document.head.appendChild(st); }
  MC.billing = {
    FEATURES, PLANS,
    open: openPaywall, close,
    buy: async (productId) => { await ensure(); if (!isNative() || !Purchases) return false; return purchase(productId); },
    restore: () => (isNative() && Purchases ? restore() : Promise.resolve(false)),
    manage: manageSubscriptions, state: () => (state ? { ...state, active: isActive(state) } : null),
    refresh: async () => { initPromise = null; offeringsCache = null; await ensure(); return isActive(state); },
    redeemTestCode,
    _computeFromCustomerInfo: computeFromCustomerInfo
  };
  MC.onReady(() => { ensure(); });

  // Server entitlements (server/src/revenuecat.js, the Worker's /v1/revenuecat-webhook) need RevenueCat customers keyed
  // by the Firebase uid. js/backend.js gives every device a (silent, anonymous) Firebase user; log RevenueCat in as that
  // user before any purchase. A provider login keeps the same uid (linkWithCredential; Kakao maps to it on the server);
  // switching to another account logs RevenueCat in as that one.
  if (MC.backend && MC.backend.configured && typeof MC.backend.onUser === 'function' && isNative()) {
    let rcUser = null;
    MC.backend.onUser((u) => {
      if (!u || u.id === rcUser) return;
      ensure().then(() => {
        if (!rcReady || !Purchases || typeof Purchases.logIn !== 'function' || u.id === rcUser) return;
        rcUser = u.id;
        return Purchases.logIn({ appUserID: u.id }).then((r) => applyInfo(r && r.customerInfo));
      }).catch((e) => { rcUser = null; console.warn('[billing] RevenueCat logIn', e); });
    });
    MC.onReady(() => { MC.backend.session().catch((e) => console.warn('[billing] no backend session', e && e.code)); });
  }
  // Re-check when the app comes back to the foreground (subscription may have changed in the store).
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (isNative() && Purchases && state) {
      Purchases.getCustomerInfo().then((r) => applyInfo(r && r.customerInfo)).catch(() => {});
    } else if (!isNative()) { state = webState(); updateChip(); }
  });
})();

// Moment Cut billing: 7-day passes (베이직 · 행사 · 프로), per-frame custom frames, watermark and locks, paywall.
// Native app (Capacitor + RevenueCat): real App Store / Google Play purchases.
// Web: CFG.PAYMENT_MODE 'test' = "테스트 결제" buttons that grant the pass / frame on this browser only and charge
// nothing (there is no real web payment code); a hidden "테스트 코드" still unlocks everything for testing.
(() => {
  'use strict';
  const MC = window.MC;
  if (!MC) return;
  const CFG = window.MC_CONFIG || {};
  const ENT = CFG.ENTITLEMENTS || { PRO: 'pro', EVENT: 'event', BASIC: 'basic' };
  const PROD = CFG.PRODUCTS || {};
  const ID = {
    basic: PROD.PASS_BASIC || 'pass_basic_7d', event: PROD.PASS_EVENT || 'pass_event_7d', pro: PROD.PASS_PRO || 'pass_pro_7d',
    frame: PROD.CUSTOM_FRAME || 'custom_frame'
  };
  const DAY = 86400000;
  const PASS_DAYS = CFG.PASS_DAYS || CFG.EVENT_PASS_DAYS || 7;
  const LS_TEST = 'mc_test_unlock_until';
  const LS_CACHE = 'mc_billing_cache_v2';
  const LS_TESTBUY = 'mc_testpay_v1';                  // web test mode: {passes:{productId: purchasedAt}, frames:n}
  const LS_PAID = 'momentcut:frames:paid:v1';          // ids of saved frames that used a purchased frame
  const LS_CUR = 'momentcut:currency';                 // 'KRW' | 'USD' (pricing page toggle)
  const allFree = !!CFG.ALL_FREE;
  const testPay = () => String(CFG.PAYMENT_MODE || 'test') === 'test';

  /* ---------- tiers, features, products ---------- */
  const TIERS = ['free', 'basic', 'event', 'pro'];
  const rank = (t) => Math.max(0, TIERS.indexOf(t));
  const TIER_NAME = { free: '무료', basic: '베이직', event: '행사', pro: '프로' };
  // One table: feature → the smallest pass that has it (MC_CONFIG.FEATURES; the copy below is the fallback).
  // MC.requirePro(feature) / MC.entitled(feature) read this.
  const FEATURES = CFG.FEATURES ? Object.fromEntries(Object.entries(CFG.FEATURES).map(([k, v]) => [k, { ...v }])) : {
    nomark: { tier: 'basic', name: '워터마크 없음', desc: '사진과 영상에 Moment Cut 표시가 없어요' },
    frames: { tier: 'basic', name: '모든 프레임', desc: '에디션마다 모든 기본 프레임' },
    stickers: { tier: 'basic', name: '모든 스티커', desc: '에디션마다 모든 스티커' },
    studio: { tier: 'event', name: '로고·행사 이름 프레임', desc: '내 로고와 행사 이름을 넣은 프레임' },
    event: { tier: 'event', name: '행사 모드', desc: '무인 촬영, 자동 초기화, 키오스크 화면' },
    gallery: { tier: 'event', name: '손님 폰 갤러리', desc: '행사 사진을 손님이 QR로 바로 받아 가요' },
    duo: { tier: 'pro', name: '친구와 같이 찍기', desc: '서로 다른 폰 두 대로 한 프레임에 같이 찍어요' },
    album: { tier: 'pro', name: '우리 앨범·공유 앨범', desc: '사진을 모아 앨범으로 나눠요' }
  };
  const PRICES = CFG.PRICES || {};
  const DEVICES = CFG.DEVICES || { free: 1, basic: 1, event: 3, pro: 5 };
  const PLANS = [
    { id: ID.basic, tier: 'basic', title: '베이직 이용권', sub: '워터마크 없이, 모든 프레임·스티커' },
    { id: ID.event, tier: 'event', title: '행사 이용권', sub: '베이직 + 로고 프레임·행사 모드·손님 폰 갤러리', best: true },
    { id: ID.pro, tier: 'pro', title: '프로 이용권', sub: '행사 + 친구와 같이 찍기·우리 앨범' }
  ].map((p) => Object.assign(p, { devices: DEVICES[p.tier], note: `${PASS_DAYS}일 · 자동 갱신 없음` }));
  const FRAME = { id: ID.frame, title: '내 프레임 1개', sub: '직접 만든 프레임 하나를 저장해요', note: '한 번 결제 · 계속 써요' };
  // product id → tier (current + legacy ids)
  const PASS_TIER = Object.assign({ event_pass_7d: 'event' }, CFG.LEGACY_PASSES || {}, { [ID.basic]: 'basic', [ID.event]: 'event', [ID.pro]: 'pro' });
  const ENT_TIER = { [ENT.PRO || 'pro']: 'pro', [ENT.EVENT || 'event']: 'event', [ENT.BASIC || 'basic']: 'basic' };

  /* ---------- small helpers ---------- */
  const now = () => Date.now();
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  const lsJSON = (k, d) => { try { const v = JSON.parse(lsGet(k) || 'null'); return v == null ? d : v; } catch (e) { return d; } };
  const baseProductId = (id) => String(id || '').split(':')[0];
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* not ready */ } };

  /* ---------- currency + prices ---------- */
  // KRW for a Korean browser (or the Korean UI), USD otherwise; the 요금제 page toggle overrides it.
  function currency() {
    const o = lsGet(LS_CUR);
    if (o === 'KRW' || o === 'USD') return o;
    const ui = String(lsGet('momentcut:lang') || '');
    if (/^en/i.test(ui)) return 'USD';
    if (/^ko/i.test(ui)) return 'KRW';
    const nav = (typeof navigator !== 'undefined' && (navigator.language || (navigator.languages && navigator.languages[0]))) || '';
    if (!nav) return 'KRW';                       // the UI is Korean
    return /^ko/i.test(nav) ? 'KRW' : 'USD';
  }
  function setCurrency(c) { lsSet(LS_CUR, c === 'KRW' || c === 'USD' ? c : null); }
  function fmtPrice(productId, cur) {
    cur = cur || currency();
    const p = PRICES[productId];
    if (!p) return '';
    if (cur === 'USD') return '$' + (p.USD / 100).toFixed(2);
    return '₩' + String(Math.round(p.KRW)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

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

  /* ---------- state ---------- */
  // {tiers:{basic,event,pro: ms until}, frames: n bought, source:'store'|'test'|'testpay'|'cache'|'none', checkedAt, managementURL}
  let state = null;
  let initPromise = null;
  let Purchases = null;
  let offeringsCache = null;
  let rcReady = false;   // RevenueCat configured on this device

  const emptyTiers = () => ({ basic: 0, event: 0, pro: 0 });
  function testUntil() { const v = Number(lsGet(LS_TEST) || 0); return v > now() ? v : 0; }
  function testBuys() {
    const b = lsJSON(LS_TESTBUY, {});
    return { passes: (b && typeof b.passes === 'object' && b.passes) || {}, frames: Math.max(0, Math.floor(Number(b && b.frames) || 0)) };
  }

  function tiersFromPasses(map) {   // {productId: purchasedAtMs}
    const t = emptyTiers();
    for (const [id, at] of Object.entries(map || {})) {
      const tier = PASS_TIER[baseProductId(id)];
      if (!tier || !at) continue;
      t[tier] = Math.max(t[tier], Number(at) + PASS_DAYS * DAY);
    }
    return t;
  }

  function computeFromCustomerInfo(info) {
    const tiers = emptyTiers();
    // Subscriptions (legacy pro_monthly / pro_yearly) carry an expiry and are trusted as they are. An entitlement without
    // one comes from a non-renewing pass, which RevenueCat never ends by itself: passes are worked out from the purchase
    // date below, so attaching a pass to an entitlement in the dashboard can never make it last forever.
    const active = (info && info.entitlements && info.entitlements.active) || {};
    for (const [key, e] of Object.entries(active)) {
      const tier = ENT_TIER[key] || ENT_TIER[e && e.identifier];
      if (!tier || !e || e.isActive === false) continue;
      const exp = e.expirationDateMillis || (e.expirationDate ? Date.parse(e.expirationDate) : 0);
      if (exp && exp > now()) tiers[tier] = Math.max(tiers[tier], exp);
    }
    const last = {};
    let frames = 0;
    for (const t of (info && info.nonSubscriptionTransactions) || []) {
      const id = baseProductId(t.productIdentifier);
      if (id === ID.frame) { frames++; continue; }
      if (!PASS_TIER[id]) continue;
      const ms = t.purchaseDateMillis || Date.parse(t.purchaseDate || '');
      if (ms && ms > (last[id] || 0)) last[id] = ms;
    }
    const fromPass = tiersFromPasses(last);
    for (const k of Object.keys(tiers)) tiers[k] = Math.max(tiers[k], fromPass[k]);
    return { tiers, frames, source: 'store', checkedAt: now() };
  }

  function saveCache(s) { if (s && s.source === 'store') lsSet(LS_CACHE, JSON.stringify({ tiers: s.tiers, frames: s.frames, checkedAt: s.checkedAt })); }
  function loadCache() {
    const s = lsJSON(LS_CACHE, null);
    if (!s || !s.tiers) return null;
    return { tiers: Object.assign(emptyTiers(), s.tiers), frames: Math.max(0, Number(s.frames) || 0), source: 'cache', checkedAt: s.checkedAt || 0 };
  }

  function webState() {
    const t = testUntil();
    const b = testBuys();
    const tiers = tiersFromPasses(b.passes);
    if (t) tiers.pro = Math.max(tiers.pro, t);           // 테스트 코드 = everything
    const any = Object.values(tiers).some((v) => v > now());
    return { tiers, frames: b.frames, source: t ? 'test' : any || b.frames ? 'testpay' : 'none', checkedAt: now(), code: !!t };
  }

  // highest tier that is still running, and its end
  function tierOf(s) {
    if (allFree) return { tier: 'pro', until: 0 };
    if (!s || !s.tiers) return { tier: 'free', until: 0 };
    for (let i = TIERS.length - 1; i > 0; i--) { const t = TIERS[i]; if (s.tiers[t] > now()) return { tier: t, until: s.tiers[t] }; }
    return { tier: 'free', until: 0 };
  }
  // synchronous view (web recomputes from localStorage every time; native uses the last store / cache answer)
  function live() { if (!isNative()) state = webState(); else if (!state) state = loadCache(); return state; }
  const tierNow = () => tierOf(live()).tier;
  const needTier = (feature) => (FEATURES[feature] ? FEATURES[feature].tier : 'basic');
  function hasSync(feature) {
    if (allFree) return true;
    if (feature && !FEATURES[feature]) console.warn('[billing] unknown feature', feature);
    return rank(tierNow()) >= rank(needTier(feature));
  }

  async function init() {
    if (!isNative()) { state = webState(); return state; }
    Purchases = plugin('Purchases');
    const key = platform() === 'ios' ? CFG.REVENUECAT_IOS_KEY : CFG.REVENUECAT_ANDROID_KEY;
    if (!Purchases || !key || key === 'REPLACE_ME') {
      console.warn('[billing] RevenueCat not configured (plugin or key missing)');
      state = loadCache() || { tiers: emptyTiers(), frames: 0, source: 'none', checkedAt: now() };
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
      state = loadCache() || { tiers: emptyTiers(), frames: 0, source: 'none', checkedAt: now() };
    }
    return state;
  }

  const listeners = new Set();
  let lastKey = null;
  function changed() {
    const k = tierNow() + ':' + framesBought();
    if (k === lastKey) return;
    const first = lastKey === null;
    lastKey = k;
    updateChip();
    if (!first || isNative()) refreshUI();
    listeners.forEach((f) => { try { f(); } catch (e) { console.warn(e); } });
  }

  function applyInfo(info) {
    if (!info) return state;
    state = computeFromCustomerInfo(info);
    state.managementURL = info.managementURL || null;
    saveCache(state);
    changed();
    return state;
  }

  function ensure() {
    if (!initPromise) initPromise = init().then(() => { changed(); return state; });
    return initPromise;
  }

  const isActive = (s) => tierOf(s).tier !== 'free';

  async function currentState() {
    await ensure();
    if (!isNative()) state = webState();
    return state;
  }

  async function entitled(feature) {
    await currentState();
    if (!feature) return isActive(state);
    return hasSync(feature);
  }

  async function requirePro(feature) {
    if (await entitled(feature)) return true;
    await openPaywall(feature);
    return entitled(feature);
  }

  /* ---------- custom frames (₩4,900 / $4.99 each) ---------- */
  // Rule: 기본 프레임 (and changing their colours / text in 꾸미기) are free. A frame you make yourself and keep in 내 프레임
  // uses one purchased frame. Editing a frame you already have is free; deleting a paid frame gives its place back.
  // Frames saved before this rule, imported files / share codes, market downloads and 행사 맞춤 frames don't count.
  function framesBought() { const s = live(); return (s && s.frames) || 0; }
  const paidIds = () => { const a = lsJSON(LS_PAID, []); return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []; };
  function savedIds() {
    try { if (MC._studio && typeof MC._studio.loadFrames === 'function') return new Set(MC._studio.loadFrames().map((f) => f && f.id)); } catch (e) { /* ignore */ }
    return null;
  }
  function framesUsed() { const ids = savedIds(); const p = paidIds(); return ids ? p.filter((id) => ids.has(id)).length : p.length; }
  function framesLeft() { return allFree ? Infinity : Math.max(0, framesBought() - framesUsed()); }
  function isPaidFrame(id) { return paidIds().includes(id); }
  // Mark a just-saved frame as paid. Returns false when no purchased frame is left (call need() first).
  function claimFrame(id) {
    if (!id) return false;
    if (allFree || isPaidFrame(id)) return true;
    if (framesLeft() <= 0) return false;
    const ids = savedIds();
    const keep = paidIds().filter((x) => !ids || ids.has(x));
    keep.push(id);
    lsSet(LS_PAID, JSON.stringify(keep));
    listeners.forEach((f) => { try { f(); } catch (e) { /* ignore */ } });
    return true;
  }
  // Resolves true when one frame can be saved now (opens the purchase sheet when none is left).
  async function needFrame() {
    if (allFree) return true;
    await ensure();
    if (framesLeft() > 0) return true;
    await openPaywall('frame');
    return framesLeft() > 0;
  }
  const framesNote = () => `기본 프레임은 무료, 직접 만든 프레임은 하나에 ${fmtPrice(ID.frame)}`;

  /* ---------- watermark and locked frames / stickers ---------- */
  const FREE_SHARE = Number.isFinite(+CFG.FREE_SHARE) ? Math.min(1, Math.max(0, +CFG.FREE_SHARE)) : 0.5;
  const freeCount = (n) => Math.ceil(n * FREE_SHARE);
  // kind 'frames' | 'stickers'; i = position in that edition's list (the core's order), n = list length
  function locked(kind, i, n) {
    if (allFree || hasSync(kind === 'stickers' ? 'stickers' : 'frames')) return false;
    return i >= freeCount(n);
  }
  function presetLocked(id) {
    if (allFree || !id || hasSync('frames')) return false;
    const all = MC.PRESETS || [];
    const P = all.find((p) => p.id === id);
    if (!P) return false;
    if (MC.ED && MC.ED[P.ed] && MC.ED[P.ed].first === id) return false;   // the edition's start frame is always free
    const list = all.filter((p) => !p.ed || p.ed === P.ed);
    return locked('frames', list.indexOf(P), list.length);
  }
  const noMark = () => allFree || !CFG.FREE_WATERMARK || hasSync('nomark');

  function framegen() { try { return document.body.classList.contains('mc-framegen'); } catch (e) { return false; } }
  // only the finished 4-cut: the editor picture (#out) and offscreen copies of state.cfg (save, QR, print, gallery, GIF);
  // never frame tiles, previews or the frame generator
  function markEligible(ctx, cfg) {
    if (noMark() || framegen()) return false;
    if (!MC.state || cfg !== MC.state.cfg) return false;
    const c = ctx && ctx.canvas;
    if (!c) return false;
    return c.id === 'out' || !c.isConnected;
  }
  // bottom corners already used by the 사진 속 메시지 QR (js/message.js) or the 날짜·날씨 도장 (js/stamp.js)
  function takenCorners() {
    const t = new Set();
    try {
      const a = MC.message && MC.message.attached && MC.message.attached();
      if (a && a.status === 'uploaded') { const p = lsJSON('momentcut:message', {}); t.add(p && p.pos === 'left' ? 'bl' : 'br'); }
    } catch (e) { /* ignore */ }
    try {
      if (MC.stamp2 && MC.stamp2.on && MC.stamp2.on()) {
        const pos = (MC.stamp2.prefs && MC.stamp2.prefs().pos) || 'auto';
        if (pos === 'br' || pos === 'bl') t.add(pos);
        else if (pos === 'auto') t.add(t.has('br') ? 'bl' : 'br');
      }
    } catch (e) { /* ignore */ }
    return t;
  }
  // "Moment Cut", Playfair italic, ~2.5 % of the width, in a free bottom corner (the footer margin, under the photos)
  function drawMark(ctx, L, scale) {
    const W = L.W, H = L.H;
    const fs = Math.max(9, W * 0.025);
    const pad = Math.max(6, W * 0.022);
    const text = 'Moment Cut';
    const taken = takenCorners();
    const corner = !taken.has('br') ? 'br' : !taken.has('bl') ? 'bl' : 'bc';
    ctx.save();
    ctx.font = `italic 700 ${fs}px 'Playfair Display', Georgia, serif`;
    ctx.textAlign = corner === 'br' ? 'right' : corner === 'bl' ? 'left' : 'center'; ctx.textBaseline = 'alphabetic';
    const tw = ctx.measureText ? ctx.measureText(text).width || fs * 5 : fs * 5;
    const x = corner === 'br' ? W - pad : corner === 'bl' ? pad : W / 2, y = H - pad * 0.8;
    const left = corner === 'br' ? x - tw : corner === 'bl' ? x : x - tw / 2;
    // light or dark ink from the pixels under the mark
    let dark = false;
    try {
      const s = scale || 1, sx = Math.max(0, Math.floor(left * s)), sy = Math.max(0, Math.floor((y - fs) * s));
      const d = ctx.getImageData(sx, sy, Math.max(1, Math.floor(tw * s)), Math.max(1, Math.floor(fs * s))).data;
      let sum = 0, n = 0;
      for (let k = 0; k < d.length; k += 16) { sum += 0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2]; n++; }
      dark = n > 0 && sum / n > 150;
    } catch (e) { /* no pixels: light ink with a shadow */ }
    ctx.globalAlpha = 0.72;
    if (dark) { ctx.fillStyle = 'rgba(40,28,52,1)'; ctx.shadowColor = 'rgba(255,255,255,.55)'; }
    else { ctx.fillStyle = 'rgba(255,255,255,1)'; ctx.shadowColor = 'rgba(0,0,0,.45)'; }
    ctx.shadowBlur = fs * 0.35;
    ctx.fillText(text, x, y);
    ctx.restore();
  }
  if (MC.hooks && Array.isArray(MC.hooks.layer)) {
    MC.hooks.layer.push((ctx, L, cfg, o) => { if (o && o.stage === 'top' && markEligible(ctx, cfg)) drawMark(ctx, L, o.scale); });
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
  // a product that is not in the offering (e.g. custom_frame): ask the store directly
  async function storeProduct(productId) {
    if (typeof Purchases.getProducts !== 'function') return null;
    try {
      const r = await Purchases.getProducts({ productIdentifiers: [productId], type: 'NON_SUBSCRIPTION' });
      const list = (r && (r.products || r)) || [];
      return (Array.isArray(list) ? list : []).find((p) => baseProductId(p.identifier) === productId) || null;
    } catch (e) { return null; }
  }
  async function priceString(productId) {
    const pkgs = await getOfferings();
    const k = pkgs[productId];
    if (k && k.product) return k.product.priceString;
    const p = await storeProduct(productId);
    return p ? p.priceString : null;
  }

  async function purchase(productId) {
    const before = framesBought();
    const pkgs = await getOfferings();
    const pkg = pkgs[productId];
    let r;
    if (pkg) r = await Purchases.purchasePackage({ aPackage: pkg });
    else {
      const prod = await storeProduct(productId);
      if (!prod || typeof Purchases.purchaseStoreProduct !== 'function') throw Object.assign(new Error('상품을 찾지 못했어요'), { code: 'NO_PRODUCT' });
      r = await Purchases.purchaseStoreProduct({ product: prod });
    }
    applyInfo(r && r.customerInfo);
    if (productId === ID.frame) return framesBought() > before;
    return rank(tierNow()) >= rank(PASS_TIER[productId] || 'basic');
  }

  // web test mode: grant on this browser, charge nothing
  function testPurchase(productId) {
    if (isNative() || !testPay()) return false;
    const b = testBuys();
    if (productId === ID.frame) b.frames += 1;
    else if (PASS_TIER[productId]) b.passes[productId] = now();
    else return false;
    lsSet(LS_TESTBUY, JSON.stringify(b));
    state = webState();
    changed();
    return true;
  }
  function resetTest() { if (isNative()) return; lsSet(LS_TESTBUY, null); lsSet(LS_TEST, null); state = webState(); changed(); }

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

  // one entry point for every buy button (paywall, 요금제 page). Resolves true when the pass / frame is there.
  async function buy(productId) {
    await ensure();
    if (!isNative()) return testPurchase(productId);
    if (!Purchases || !rcReady) return false;
    return purchase(productId);
  }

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
    changed();
    return true;
  }

  /* ---------- UI ---------- */
  const CSS = `
  .mcpw{position:fixed;inset:0;z-index:200;display:flex;align-items:center;justify-content:center;background:rgba(5,8,20,.72);padding:16px;backdrop-filter:blur(4px)}
  .mcpw[hidden]{display:none}
  .mcpw-card{position:relative;width:min(520px,100%);max-height:calc(100vh - 32px);overflow:auto;background:linear-gradient(180deg,var(--bg2),var(--bg1));border:1px solid var(--line);border-radius:22px;padding:22px 20px 16px;color:var(--text);box-shadow:0 20px 60px rgba(0,0,0,.5)}
  .mcpw h2{margin:0 0 4px;font-weight:normal;color:var(--gold);font-size:24px;text-align:center}
  .mcpw .mcpw-lead{margin:0 0 14px;text-align:center;color:var(--muted);font-size:14px}
  .mcpw-x{position:absolute;top:6px;right:8px;background:none;border:none;color:var(--muted);font-size:24px;cursor:pointer;line-height:1;min-width:44px;min-height:44px}
  .mcpw-feats{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:0 0 14px;padding:0;list-style:none}
  .mcpw-feats:empty{display:none}
  .mcpw-feats li{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:8px 10px;font-size:14px}
  .mcpw-feats li.on{border-color:var(--gold)}
  .mcpw-feats li small{display:block;color:var(--muted);font-size:12px;margin-top:2px}
  .mcpw-feats li em{font-style:normal;font-size:11px;color:var(--gold);margin-left:4px}
  .mcpw-plans{display:flex;flex-direction:column;gap:8px}
  .mcpw-plan{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;min-height:56px;text-align:left;background:var(--panel);border:2px solid var(--line);border-radius:14px;padding:12px 14px;color:var(--text);font:inherit;cursor:pointer}
  .mcpw-plan:hover:not(:disabled),.mcpw-plan:focus-visible{border-color:var(--gold)}
  .mcpw-plan.need{border-color:var(--gold)}
  .mcpw-plan:disabled{cursor:default;opacity:.6}
  .mcpw-plan b{font-weight:normal;font-size:17px;display:block}
  .mcpw-plan small{color:var(--muted);font-size:12px}
  .mcpw-plan .p{font-size:16px;color:var(--gold);white-space:nowrap;text-align:right}
  .mcpw-plan .p small{display:block}
  .mcpw-best{display:inline-block;margin-left:6px;font-size:11px;background:var(--gold);color:#2a1d00;border-radius:999px;padding:1px 7px;vertical-align:2px}
  .mcpw-testnote{margin:0 0 10px;padding:8px 10px;border:1px dashed var(--gold);border-radius:12px;text-align:center;font-size:13px;color:var(--gold)}
  .mcpw-msg{min-height:18px;margin:10px 0 0;text-align:center;font-size:14px;color:var(--gold)}
  .mcpw-links{display:flex;flex-wrap:wrap;gap:4px 12px;justify-content:center;margin-top:10px}
  .mcpw-links button,.mcpw-links a{background:none;border:none;color:var(--muted);font:inherit;font-size:13px;text-decoration:underline;cursor:pointer;padding:4px;min-height:44px}
  .mcpw-links .mcpw-more{color:var(--gold)}
  .mcpw-legal{color:var(--muted);font-size:11.5px;line-height:1.5;margin:10px 2px 0;text-align:center}
  .mcpw-web{margin:12px 0 0;padding:10px;border:1px dashed var(--line);border-radius:12px;text-align:center;font-size:14px}
  .mcpw-test{display:flex;gap:6px;justify-content:center;margin-top:8px}
  .mcpw-test input{flex:1;max-width:200px;background:rgba(0,0,0,.25);border:1px solid var(--line);border-radius:10px;color:var(--text);padding:8px 10px;font:inherit;font-size:14px;min-height:44px}
  .mcpw-test button{background:var(--panel);border:1px solid var(--line);color:var(--text);border-radius:10px;padding:8px 12px;font:inherit;font-size:14px;cursor:pointer;min-height:44px}
  .mcpw-status{background:rgba(242,193,78,.12);border:1px solid var(--gold);border-radius:12px;padding:8px 10px;text-align:center;font-size:14px;margin:0 0 12px}
  .mc-pro-chip{display:inline-flex;align-items:center;height:26px;align-self:center;padding:0 9px;border-radius:999px;background:linear-gradient(180deg,#ffd978,#e0a92e);color:#2a1d00;font-size:12px;letter-spacing:.06em;cursor:pointer;border:none;font-family:inherit}
  @media (max-width:420px){.mcpw-feats{grid-template-columns:1fr}}
  @media (prefers-reduced-motion:reduce){.mcpw{backdrop-filter:none}}
  `;

  let el = null, resolver = null, highlighted = null;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtDate = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}월 ${d.getDate()}일`; };
  let cssDone = false;
  function css() { if (cssDone) return; cssDone = true; const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st); }

  function build() {
    if (el) return el;
    css();
    el = document.createElement('div');
    el.className = 'mcpw'; el.hidden = true;
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'mcpwTitle');
    el.innerHTML = `<div class="mcpw-card">
      <button class="mcpw-x" data-a="close" aria-label="닫기">×</button>
      <h2 id="mcpwTitle">Moment Cut 이용권</h2>
      <p class="mcpw-lead" id="mcpwLead">행사와 특별한 날을 위한 기능을 열어요</p>
      <div id="mcpwStatus"></div>
      <div id="mcpwTest"></div>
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
  const frameMode = () => highlighted === 'frame';

  function statusText() {
    const s = live();
    const { tier, until } = tierOf(s);
    if (tier === 'free' || allFree) return '';
    const name = s && s.code ? '테스트 코드' : TIER_NAME[tier] + ' 이용권';
    return `${name} 이용 중${until ? ` · ${fmtDate(until)}까지` : ''}`;
  }

  function renderStatic() {
    const native = isNative();
    const need = frameMode() || !FEATURES[highlighted] ? null : needTier(highlighted);
    $in('mcpwTitle').textContent = frameMode() ? '내 프레임 만들기' : 'Moment Cut 이용권';
    $in('mcpwFeats').innerHTML = frameMode() ? '' : Object.entries(FEATURES).map(([id, f]) =>
      `<li class="${id === highlighted ? 'on' : ''}">${esc(f.name)}<em>${esc(TIER_NAME[f.tier])}부터</em><small>${esc(f.desc)}</small></li>`).join('');
    const left = framesLeft();
    const status = frameMode() ? `구매한 프레임 ${framesBought()}개 · 남은 자리 ${left === Infinity ? '무제한' : left + '개'}` : statusText();
    $in('mcpwStatus').innerHTML = status ? `<div class="mcpw-status">${esc(status)}</div>` : '';
    $in('mcpwTest').innerHTML = !native && testPay() ? '<p class="mcpw-testnote">테스트 결제 모드예요 · 실제로 청구되지 않아요</p>' : '';
    const store = platform() === 'android' ? 'Google 계정' : 'Apple ID';
    const charge = native ? `결제는 구매 확인 시 ${store}로 청구돼요. ` : '';
    $in('mcpwLegal').textContent = frameMode()
      ? charge + '한 번 결제하면 프레임 하나를 계속 쓰고 고칠 수 있어요. 지우면 그 자리에 새 프레임을 저장할 수 있어요.'
      : charge + `이용권은 구매한 때부터 ${PASS_DAYS}일 동안 쓸 수 있고 자동으로 갱신되지 않아요. 사용하지 않았다면 7일 안에 전액 환불돼요.`;
    $in('mcpwLinks').innerHTML = '<button data-a="pricing" class="mcpw-more">요금제 자세히 보기</button>' +
      (native ? '<button data-a="restore">구매 복원</button>' : '') +
      (native && state && state.managementURL ? '<button data-a="manage">구독 관리</button>' : '') +
      '<button data-a="terms">이용약관</button><button data-a="privacy">개인정보처리방침</button>';
    $in('mcpwWeb').innerHTML = native ? '' : `<div class="mcpw-web">${testPay() ? '실제 결제는 앱스토어·구글 플레이 앱에서 할 수 있어요.' : '결제는 앱스토어·구글 플레이 앱에서 구매할 수 있어요.'}
      <div class="mcpw-test"><input id="mcpwCode" type="text" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="테스트 코드" aria-label="테스트 코드"><button data-a="code">확인</button></div></div>`;
    const ci = $in('mcpwCode');
    if (ci) ci.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); redeemFromInput(); } });
    return need;
  }

  function planRow(p, price, enabled, need) {
    const short = !!(need && p.tier && rank(p.tier) < rank(need));
    const own = !!(p.tier && !frameMode() && rank(tierNow()) >= rank(p.tier));
    const note = short ? `‘${FEATURES[highlighted].name}’ 없음` : own ? '이용 중' : p.note + (p.devices ? ` · 기기 ${p.devices}대` : '');
    return `<button class="mcpw-plan${need && p.tier === need ? ' need' : ''}" data-a="buy" data-id="${esc(p.id)}" ${enabled && !short && !own ? '' : 'disabled'}>
      <span><b>${esc(p.title)}${p.best ? '<span class="mcpw-best">추천</span>' : ''}</b><small>${esc(p.sub)}</small></span>
      <span class="p">${esc(price || '')}<small>${esc(note)}</small></span></button>`;
  }
  const listFor = () => (frameMode() ? [FRAME] : PLANS);

  async function renderPlans(need) {
    const box = $in('mcpwPlans');
    const list = listFor();
    if (!isNative()) {
      const t = testPay();
      box.innerHTML = list.map((p) => planRow(p, fmtPrice(p.id) + (t ? ' · 테스트' : ''), t, need)).join('');
      return;
    }
    if (!Purchases || !rcReady) { box.innerHTML = list.map((p) => planRow(p, '준비 중', false, need)).join(''); setMsg('결제는 준비 중이에요.'); return; }
    box.innerHTML = list.map((p) => planRow(p, '…', false, need)).join('');
    try {
      const prices = await Promise.all(list.map((p) => priceString(p.id).catch(() => null)));
      box.innerHTML = list.map((p, i) => planRow(p, prices[i] || '준비 중', !!prices[i], need)).join('');
      if (!prices.some(Boolean)) setMsg('상품 정보를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.');
    } catch (e) {
      console.warn('[billing] offerings', e);
      offeringsCache = null;
      box.innerHTML = list.map((p) => planRow(p, '', false, need)).join('');
      setMsg('상품 정보를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.');
    }
  }

  async function redeemFromInput() {
    const ci = $in('mcpwCode');
    if (!ci) return;
    try {
      if (await redeemTestCode(ci.value)) { setMsg('테스트 코드가 적용됐어요. 7일 동안 모든 기능을 쓸 수 있어요.'); ci.value = ''; renderPlans(renderStatic()); finish(true); }
      else setMsg('코드가 맞지 않아요.');
    } catch (e) { setMsg('이 브라우저에서는 코드를 확인할 수 없어요.'); }
  }

  const doneFor = () => (frameMode() ? framesLeft() > 0 : highlighted && FEATURES[highlighted] ? hasSync(highlighted) : isActive(live()));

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
    if (a === 'pricing') { close(); if (MC.pricing && MC.pricing.open) MC.pricing.open(); else openExternal(pageURL('pricing.html')); return; }
    if (a === 'buy' && !isNative()) {
      if (testPurchase(b.dataset.id)) {
        setMsg('테스트 결제가 끝났어요. 실제로 청구되지 않았어요.');
        renderPlans(renderStatic());
        toast(b.dataset.id === ID.frame ? '프레임 1개를 저장할 수 있어요 (테스트)' : '이용권이 열렸어요 (테스트) ✨');
        if (doneFor()) finish(true);
      }
      return;
    }
    if (!isNative() || !Purchases) return;
    busy = true;
    el.querySelectorAll('button').forEach((x) => { x.dataset.wasDisabled = x.disabled ? '1' : ''; x.disabled = x.dataset.a !== 'close'; });
    try {
      if (a === 'buy') {
        setMsg('결제 창을 여는 중이에요…');
        const ok = await purchase(b.dataset.id);
        setMsg(ok ? '구매가 완료됐어요. 고마워요!' : '구매를 확인하는 중이에요. 잠시 뒤 다시 열어 주세요.');
        if (ok) { toast(b.dataset.id === ID.frame ? '프레임 1개를 저장할 수 있어요' : '이용권이 열렸어요 ✨'); if (doneFor()) finish(true); }
      } else if (a === 'restore') {
        setMsg('구매 내역을 확인하는 중이에요…');
        const ok = await restore();
        setMsg(ok || framesBought() ? '구매를 복원했어요.' : '복원할 구매 내역이 없어요.');
        if ((ok || framesBought()) && doneFor()) finish(true);
      }
    } catch (err) {
      if (isCancel(err)) setMsg('');
      else { console.warn('[billing]', err); setMsg(err && err.code === 'NO_PRODUCT' ? '이 상품은 아직 준비 중이에요.' : '결제를 마치지 못했어요. 잠시 뒤 다시 시도해 주세요.'); }
    } finally {
      busy = false;
      if (el) {
        el.querySelectorAll('button').forEach((x) => { x.disabled = x.dataset.wasDisabled === '1'; });
        if (!el.hidden) renderPlans(renderStatic());
      }
    }
  }

  let lastFocus = null;
  // feature: a FEATURES id, 'frame' (buy a custom frame) or null (all passes). Resolves true when it is unlocked.
  function openPaywall(feature) {
    build();
    highlighted = feature || null;
    const f = feature && FEATURES[feature];
    $in('mcpwLead').textContent = feature === 'frame' ? framesNote() + '이에요'
      : f ? `‘${f.name}’은(는) ${TIER_NAME[f.tier]} 이용권부터 쓸 수 있어요` : '행사와 특별한 날을 위한 기능을 열어요';
    setMsg('');
    if (resolver) { const r = resolver; resolver = null; r(false); }
    lastFocus = document.activeElement;
    el.hidden = false;
    return ensure().then(() => {
      renderPlans(renderStatic());
      const first = el.querySelector('.mcpw-x'); if (first) first.focus();
      return new Promise((res) => { resolver = res; });
    });
  }
  function finish(ok) {
    if (!ok) return;
    setTimeout(() => { if (resolver) { const r = resolver; resolver = null; r(true); } close(true); }, 700);
  }
  function close(silent) {
    if (!el || el.hidden) return;
    el.hidden = true;
    if (resolver) { const r = resolver; resolver = null; r(doneFor()); }
    try { if (lastFocus && lastFocus.focus) lastFocus.focus(); } catch (e) { /* ignore */ }
    if (!silent) updateChip();
  }

  function updateChip() {
    const slot = document.getElementById('slotHeader');
    if (!slot || allFree) return;
    let chip = slot.querySelector('.mc-pro-chip');
    const { tier } = tierOf(live());
    if (tier === 'free') { if (chip) chip.remove(); return; }
    if (!chip) {
      chip = document.createElement('button');
      chip.className = 'mc-pro-chip';
      chip.type = 'button';
      chip.onclick = () => { if (MC.pricing && MC.pricing.open) MC.pricing.open(); else openPaywall(null); };
      slot.appendChild(chip);
    }
    chip.textContent = tier === 'pro' ? 'PRO' : tier === 'event' ? '행사' : '베이직';
    chip.title = statusText() || TIER_NAME[tier] + ' 이용 중';
    chip.setAttribute('aria-label', chip.title);
  }

  // tiles, stickers and the editor picture follow the tier
  function refreshUI() {
    try { if (MC._ready && typeof MC.buildTiles === 'function') MC.buildTiles(); } catch (e) { /* ignore */ }
    try { if (MC._ready && typeof MC.buildStickers === 'function') MC.buildStickers(); } catch (e) { /* ignore */ }
    try { if (MC._ready && MC.onScreen && MC.onScreen('s-edit') && typeof MC.render === 'function') MC.render(); } catch (e) { /* ignore */ }
    syncUnmark();
  }

  // editor: a quiet "워터마크 없애기" button while the mark is on
  let unmarkBtn = null;
  function syncUnmark() { if (unmarkBtn) unmarkBtn.hidden = noMark(); }
  function mountUnmark() {
    if (allFree || !CFG.FREE_WATERMARK || unmarkBtn) return;
    const slot = document.getElementById('slotEdit');
    if (!slot) return;
    unmarkBtn = document.createElement('button');
    unmarkBtn.type = 'button';
    unmarkBtn.className = 'secondary mc-unmark';
    unmarkBtn.id = 'mcUnmarkBtn';
    unmarkBtn.textContent = '워터마크 없애기';
    unmarkBtn.title = '이용권이 있으면 사진과 영상에 Moment Cut 표시가 없어요';
    unmarkBtn.onclick = () => { requirePro('nomark'); };
    slot.appendChild(unmarkBtn);
    syncUnmark();
  }

  /* ---------- install ---------- */
  MC.entitled = allFree ? async () => true : entitled;
  MC.requirePro = allFree ? async () => true : requirePro;
  if (allFree) { const st = document.createElement('style'); st.textContent = '.duo-pro,.st-pro,.mc-pro-chip,.mc-lock{display:none!important}'; document.head.appendChild(st); }
  MC.billing = {
    FEATURES, PLANS, FRAME, TIERS, TIER_NAME, PRODUCT_IDS: ID, PASS_DAYS, DEVICES,
    open: openPaywall, close,
    buy,
    restore: () => (isNative() && Purchases ? restore() : Promise.resolve(false)),
    manage: manageSubscriptions,
    state: () => { const s = live(); if (!s) return null; const t = tierOf(s); return { ...s, tier: t.tier, until: t.until, active: t.tier !== 'free' }; },
    tier: () => tierNow(),
    has: (feature) => hasSync(feature),
    needTier,
    refresh: async () => { initPromise = null; offeringsCache = null; await ensure(); return isActive(state); },
    onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    redeemTestCode,
    // prices
    currency, setCurrency, price: fmtPrice,
    storePrice: async (id) => { await ensure(); return isNative() && Purchases && rcReady ? priceString(id).catch(() => null) : null; },
    native: isNative, testMode: () => !isNative() && testPay(), resetTest,
    // watermark + locks (synchronous; the core's tiles and stickers read them)
    noMark, locked, presetLocked, freeCount, drawMark,
    // custom frames
    frames: { bought: framesBought, used: framesUsed, left: framesLeft, isPaid: isPaidFrame, claim: claimFrame, need: needFrame, note: framesNote, price: () => fmtPrice(ID.frame) },
    _computeFromCustomerInfo: computeFromCustomerInfo, _tierOf: tierOf
  };
  MC.onReady(() => { ensure(); mountUnmark(); });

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
  // Re-check when the app comes back to the foreground (a pass may have ended, or been bought on another device).
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (isNative() && Purchases && state) {
      Purchases.getCustomerInfo().then((r) => applyInfo(r && r.customerInfo)).catch(() => {});
    } else if (!isNative()) { state = webState(); changed(); }
  });
})();

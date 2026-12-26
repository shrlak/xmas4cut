// Moment Cut 크레딧 (wallet) — the server is the only source of truth for balances. TEST MODE by default.
//
//   POST /v1/wallet-get       { limit?, before? }                 → { balance, earned, history[], next, mode }
//   POST /v1/wallet-packages  {}                                  → { packages[], methods{stripe,test}, mode, maxBalance }
//   POST /v1/wallet-topup     { packageId, method:'stripe'|'test' } → stripe: { orderId, url }  ·  test: { orderId, credited, balance }
//   POST /v1/wallet-confirm   { orderId }                         → { status, credits, balance }   (after the Stripe redirect)
//   POST /v1/wallet-refund    { orderId }                         → { ok, status }   (unused web/test top-up, within 7 days)
//   POST /v1/wallet-sync-store {}                                 → { credited }   (in-app purchases, via RevenueCat REST)
//   POST /hooks/stripe        Stripe webhook (Stripe-Signature, STRIPE_WEBHOOK_SECRET)
//   onRevenueCatEvent(env, ev) is called by revenuecat.js for consumable credit packs bought in the iOS/Android app.
//
// Money rules (see server/MARKET.md):
//   - The client never sends an amount. It sends a package id; the price and the credits come from PACKAGES below.
//   - Web top-ups: Stripe Checkout (hosted page, no script in the app). Credits are added only after the server itself has
//     seen the payment as paid: the signed webhook, or a server-side GET of the Checkout Session (wallet-confirm).
//   - In the iOS/Android app, credits are bought ONLY with Apple In-App Purchase / Google Play Billing (consumables through
//     RevenueCat); the app never shows the web top-up (App Store 3.1.1 / 3.1.3, Google Play Payments policy).
//   - PAYMENT_MODE (wrangler.toml) is "test" until the owner changes it. In test mode only sk_test_/rk_test_ keys are
//     accepted, Stripe objects with livemode=true are refused, and every ledger row is marked test=1.
//   - Every credit change is one D1 batch (a single SQLite transaction; a failing statement rolls back all of it):
//     the balance can never go below 0 (CHECK), and each payment is applied once (UNIQUE ledger idem / topup provider_ref).
import { HttpError, b64urlEncode, enc, hex, hmac, isSet, json, list, log, now, randomToken, safeEqual } from './util.js';
import { limitBy } from './limits.js';
import { anonId, realUser } from './account.js';
import { UID_RE } from './revenuecat.js';

const DAY = 86400000;
export const LIMITS = {
  walletGet: { user: [120, 600] },
  walletPackages: { user: [120, 600], ip: [600, 600] },
  walletTopup: { user: [20, 3600] },
  walletTestTopup: { user: [10, 86400] },
  walletConfirm: { user: [60, 600] },
  walletRefund: { user: [10, 86400] },
  walletSync: { user: [20, 3600] },
  stripeHook: { ip: [600, 600] }
};

/* ---------- settings ---------- */
const num = (v, d, lo, hi) => { const n = Number(v); return v != null && String(v).trim() !== '' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : d; };
export const mode = (env) => (String(env.PAYMENT_MODE || '').trim().toLowerCase() === 'live' ? 'live' : 'test');
export const isTest = (env) => mode(env) === 'test';
// Credit packs. id = the store product id too (App Store Connect / Play Console consumables, js/config.js CREDIT_PACKS).
// 1 크레딧 = ₩1 on the web price; prices include VAT. Override with CREDIT_PACKAGES="id:credits:price,…".
export const DEFAULT_PACKAGES = [
  { id: 'credits_1000', credits: 1000, price: 1000 },
  { id: 'credits_5000', credits: 5000, price: 5000 },
  { id: 'credits_10000', credits: 10000, price: 10000 }
];
export function packages(env) {
  if (!isSet(env.CREDIT_PACKAGES)) return DEFAULT_PACKAGES;
  const out = [];
  for (const part of list(env.CREDIT_PACKAGES)) {
    const m = /^([a-z0-9_.]{3,64}):(\d{1,7}):(\d{1,7})$/.exec(part);
    if (m && +m[2] > 0 && +m[3] >= 100) out.push({ id: m[1], credits: +m[2], price: +m[3] });
  }
  return out.length ? out : DEFAULT_PACKAGES;
}
export function caps(env) {
  return {
    // 무기명 선불전자지급수단 보유 한도(50만원)를 넘지 않게: see MARKET.md (법률 검토 필요).
    maxBalance: num(env.WALLET_MAX_BALANCE, 500000, 1000, 2000000),
    refundDays: num(env.WALLET_REFUND_DAYS, 7, 0, 365)
  };
}
function stripeKeyOk(env) {
  const k = String(env.STRIPE_SECRET_KEY || '').trim();
  if (!isSet(k)) return false;
  return isTest(env) ? /^(sk|rk)_test_/.test(k) : /^(sk|rk)_live_/.test(k);
}
const testTopupOn = (env) => isTest(env) && String(env.WALLET_TEST_TOPUP || 'true').trim().toLowerCase() !== 'false';
function returnUrl(env) {
  const u = list(env.WALLET_RETURN_URL || env.WEB_RETURN_URLS)[0] || '';
  if (!/^https:\/\//.test(u) && !/^http:\/\/localhost/.test(u)) throw new HttpError(503, 'not_configured', 'server is missing WALLET_RETURN_URL');
  return u;
}
export function admins(env) { return list(env.MARKET_ADMIN_UIDS).filter((x) => UID_RE.test(x)); }

/* ---------- ledger primitives ---------- */
export const ensureWallet = (env, uid, t) => env.DB.prepare('INSERT INTO wallets (uid, balance, earned, updated_at) VALUES (?, 0, 0, ?) ON CONFLICT (uid) DO NOTHING').bind(uid, t);
export function ledgerRow(env, { id, uid, kind, bucket, amount, ref, idem, memo, t }) {
  // balance_after is read inside the same transaction, after the wallet UPDATE that comes before this row in the batch
  const after = bucket === 'balance' ? '(SELECT balance FROM wallets WHERE uid = ?1)' : bucket === 'earned' ? '(SELECT earned FROM wallets WHERE uid = ?1)' : 'NULL';
  return env.DB.prepare(`INSERT INTO ledger (id, uid, kind, bucket, amount, balance_after, ref, idem, test, memo, created_at)
    VALUES (?2, ?1, ?3, ?4, ?5, ${after}, ?6, ?7, ?8, ?9, ?10)`)
    .bind(uid, id || 'l_' + randomToken(12), kind, bucket, amount, ref || null, idem || null, isTest(env) ? 1 : 0, String(memo || '').slice(0, 80), t);
}
export const isConstraint = (e) => /constraint|UNIQUE|CHECK|NOT NULL/i.test(String(e && e.message));
export async function balanceOf(env, uid) {
  const w = await env.DB.prepare('SELECT balance, earned FROM wallets WHERE uid = ?').bind(uid).first();
  return { balance: w ? w.balance : 0, earned: w ? w.earned : 0 };
}

// Credit a paid top-up once. `order` row must exist. Returns true when credited now, false when it already was.
async function creditOrder(env, orderId, patch) {
  const o = await env.DB.prepare('SELECT * FROM topups WHERE id = ?').bind(orderId).first();
  if (!o) throw new HttpError(404, 'not_found', 'order');
  if (o.status === 'paid' || o.status === 'refunded') return false;
  const c = caps(env);
  const bal = await balanceOf(env, o.uid);
  if (bal.balance + o.credits > c.maxBalance) log('wallet', 'credited over maxBalance (payment already taken)', { order: orderId });
  const t = now();
  try {
    await env.DB.batch([
      ensureWallet(env, o.uid, t),
      env.DB.prepare(`UPDATE topups SET status = 'paid', paid_at = ?, provider_ref = COALESCE(?, provider_ref), payment_ref = COALESCE(?, payment_ref)
        WHERE id = ? AND status IN ('pending', 'expired', 'failed')`).bind(t, (patch && patch.providerRef) || null, (patch && patch.paymentRef) || null, orderId),
      env.DB.prepare('UPDATE wallets SET balance = balance + (SELECT credits FROM topups WHERE id = ? AND status = \'paid\' AND paid_at = ?), updated_at = ? WHERE uid = ?').bind(orderId, t, t, o.uid),
      ledgerRow(env, { uid: o.uid, kind: 'topup', bucket: 'balance', amount: o.credits, ref: orderId, idem: 'topup:' + orderId, memo: o.package_id, t })
    ]);
  } catch (e) {
    if (isConstraint(e)) return false;     // applied concurrently (webhook and redirect at the same time)
    throw e;
  }
  log('wallet', 'credited', { order: orderId, provider: o.provider, credits: o.credits });
  return true;
}

// Take back a refunded top-up: what is left of it in the balance (never below 0). Returns the credits taken.
async function clawback(env, orderId, reason) {
  const o = await env.DB.prepare('SELECT * FROM topups WHERE id = ?').bind(orderId).first();
  if (!o || o.status !== 'paid') return 0;
  const bal = await balanceOf(env, o.uid);
  const take = Math.min(bal.balance, o.credits);
  const t = now();
  try {
    await env.DB.batch([
      ensureWallet(env, o.uid, t),
      env.DB.prepare("UPDATE topups SET status = 'refunded', refunded_at = ? WHERE id = ? AND status = 'paid'").bind(t, orderId),
      env.DB.prepare('UPDATE wallets SET balance = balance - ?, updated_at = ? WHERE uid = ?').bind(take, t, o.uid),
      ledgerRow(env, { uid: o.uid, kind: take < o.credits ? 'clawback' : 'refund', bucket: 'balance', amount: -take, ref: orderId, idem: 'refund:' + orderId, memo: reason, t })
    ]);
  } catch (e) { if (isConstraint(e)) return 0; throw e; }
  if (take < o.credits) log('wallet', 'refund larger than remaining balance', { order: orderId, short: o.credits - take });
  return take;
}

/* ---------- Stripe (REST, form-encoded; no SDK) ---------- */
function form(obj, prefix, out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v == null) continue;
    const key = prefix ? prefix + '[' + k + ']' : k;
    if (typeof v === 'object') form(v, key, out);
    else out.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(v)));
  }
  return out.join('&');
}
async function stripe(env, method, path, params, idem) {
  if (!stripeKeyOk(env)) throw new HttpError(503, 'not_configured', 'STRIPE_SECRET_KEY missing or not a ' + mode(env) + ' key');
  const headers = { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY.trim() };
  let body;
  if (params) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = form(params); }
  if (idem) headers['Idempotency-Key'] = idem;
  const r = await fetch('https://api.stripe.com/v1/' + path, { method, headers, body });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { log('stripe', 'error', { path: path.split('/')[0], status: r.status, type: j.error && j.error.type }); throw new HttpError(502, 'payment_provider', 'stripe ' + r.status); }
  if (typeof j.livemode === 'boolean' && j.livemode !== !isTest(env)) throw new HttpError(503, 'not_configured', 'stripe livemode does not match PAYMENT_MODE');
  return j;
}
// A Checkout Session is fulfilled only when everything matches the order we created.
function sessionMatches(env, s, o) {
  return s && s.object === 'checkout.session' && s.client_reference_id === o.id && s.payment_status === 'paid' &&
    Number(s.amount_total) === o.price && String(s.currency).toLowerCase() === 'krw' && s.livemode === !isTest(env) &&
    s.metadata && s.metadata.order_id === o.id && s.metadata.uid === o.uid;
}
async function confirmStripeOrder(env, o, sessionObj) {
  if (o.status === 'paid' || o.status === 'refunded') return o.status;
  if (!o.provider_ref) return o.status;
  const s = sessionObj && sessionObj.id === o.provider_ref ? sessionObj : await stripe(env, 'GET', 'checkout/sessions/' + encodeURIComponent(o.provider_ref));
  if (s.id !== o.provider_ref) throw new HttpError(502, 'payment_provider', 'session mismatch');
  if (sessionMatches(env, s, o)) { await creditOrder(env, o.id, { paymentRef: typeof s.payment_intent === 'string' ? s.payment_intent : null }); return 'paid'; }
  if (s.status === 'expired') { await env.DB.prepare("UPDATE topups SET status = 'expired' WHERE id = ? AND status = 'pending'").bind(o.id).run(); return 'expired'; }
  if (s.payment_status === 'paid') log('wallet', 'paid session does not match order', { order: o.id });
  return 'pending';
}

// Stripe-Signature: t=<unix>,v1=<hex hmac-sha256 of "t.payload">  (https://docs.stripe.com/webhooks#verify-manually)
export async function verifyStripeSignature(secret, header, payload, tolerance = 300, nowSec = Math.floor(now() / 1000)) {
  if (!isSet(secret) || !header) return false;
  const parts = String(header).split(',').map((x) => x.trim().split('='));
  const t = Number((parts.find((p) => p[0] === 't') || [])[1]);
  const sigs = parts.filter((p) => p[0] === 'v1').map((p) => p[1]);
  if (!Number.isFinite(t) || !sigs.length || Math.abs(nowSec - t) > tolerance) return false;
  const want = hex(await hmac(secret, t + '.' + payload));
  return sigs.some((s) => safeEqual(s, want));
}
async function stripeHook(req, env) {
  await limitBy(req, env, 'stripeHook', null, LIMITS.stripeHook).catch((e) => { if (e.code !== 'auth') throw e; });
  const payload = await req.text();
  if (payload.length > 256 * 1024) throw new HttpError(413, 'bad_request', 'too large');
  if (!(await verifyStripeSignature(env.STRIPE_WEBHOOK_SECRET, req.headers.get('Stripe-Signature'), payload))) throw new HttpError(400, 'bad_signature', 'bad signature');
  let ev;
  try { ev = JSON.parse(payload); } catch (e) { throw new HttpError(400, 'bad_request', 'invalid json'); }
  if (!ev || typeof ev.type !== 'string') throw new HttpError(400, 'bad_request', 'no event');
  if (ev.livemode !== !isTest(env)) { log('stripe', 'event ignored: livemode does not match PAYMENT_MODE', { type: ev.type }); return json(req, env, 200, { ok: true, ignored: true }); }
  const obj = (ev.data && ev.data.object) || {};
  if (/^checkout\.session\.(completed|async_payment_succeeded)$/.test(ev.type)) {
    const o = obj.client_reference_id && await env.DB.prepare("SELECT * FROM topups WHERE id = ? AND provider = 'stripe'").bind(String(obj.client_reference_id)).first();
    if (o && o.provider_ref === obj.id) await confirmStripeOrder(env, o, obj);
  } else if (ev.type === 'checkout.session.expired') {
    if (obj.client_reference_id) await env.DB.prepare("UPDATE topups SET status = 'expired' WHERE id = ? AND status = 'pending' AND provider_ref = ?").bind(String(obj.client_reference_id), String(obj.id)).run();
  } else if (ev.type === 'charge.refunded' || ev.type === 'refund.created' || ev.type === 'charge.dispute.created') {
    const pi = typeof obj.payment_intent === 'string' ? obj.payment_intent : null;
    const full = ev.type !== 'charge.refunded' || obj.refunded === true || Number(obj.amount_refunded) >= Number(obj.amount);
    const o = pi && await env.DB.prepare("SELECT id FROM topups WHERE provider = 'stripe' AND payment_ref = ?").bind(pi).first();
    if (o && full) await clawback(env, o.id, ev.type === 'charge.dispute.created' ? 'dispute' : 'stripe refund');
  }
  return json(req, env, 200, { ok: true });
}

/* ---------- RevenueCat (in-app consumables) ---------- */
// Called from revenuecat.js for every verified webhook event, before entitlements are applied.
export async function onRevenueCatEvent(env, ev) {
  const pk = packages(env).find((p) => p.id === String(ev.product_id || '').split(':')[0]);
  if (!pk) return false;
  const uid = String(ev.app_user_id || '');
  if (!UID_RE.test(uid)) return false;
  const ref = String(ev.transaction_id || ev.original_transaction_id || ev.id || '');
  if (!ref) return false;
  if (ev.type === 'NON_RENEWING_PURCHASE' || ev.type === 'INITIAL_PURCHASE') return creditStore(env, uid, pk, ref, ev.environment === 'PRODUCTION', ev.store);
  if (ev.type === 'CANCELLATION' && ev.cancel_reason === 'CUSTOMER_SUPPORT') {      // refund by Apple/Google
    const o = await env.DB.prepare("SELECT id FROM topups WHERE provider = 'revenuecat' AND provider_ref = ?").bind(ref).first();
    if (o) await clawback(env, o.id, 'store refund');
    return true;
  }
  return false;
}
async function creditStore(env, uid, pk, ref, live, store) {
  const id = 'o_' + randomToken(12), t = now();
  try {
    await env.DB.prepare(`INSERT INTO topups (id, uid, package_id, credits, price, currency, provider, provider_ref, status, livemode, store, created_at)
      VALUES (?, ?, ?, ?, ?, 'krw', 'revenuecat', ?, 'pending', ?, ?, ?)`).bind(id, uid, pk.id, pk.credits, pk.price, ref, live ? 1 : 0, String(store || '').slice(0, 20) || null, t).run();
  } catch (e) { if (isConstraint(e)) return false; throw e; }     // this store transaction is already recorded
  if (live && isTest(env)) log('wallet', 'production store purchase while PAYMENT_MODE=test (credited: the store charged it)', { order: id });
  return creditOrder(env, id);
}

/* ---------- routes ---------- */
function orderView(o) {
  return { orderId: o.id, packageId: o.package_id, credits: o.credits, price: o.price, provider: o.provider, status: o.status, createdAt: o.created_at, paidAt: o.paid_at, test: !o.livemode };
}
async function walletGet(req, env, body, who) {
  realUser(who);
  await limitBy(req, env, 'walletGet', who, LIMITS.walletGet);
  const lim = num(body.limit, 30, 1, 100);
  const before = num(body.before, 0, 0, 1e15);
  const rows = (await env.DB.prepare(`SELECT id, kind, bucket, amount, balance_after, ref, test, memo, created_at FROM ledger
    WHERE uid = ? ${before ? 'AND created_at < ?' : ''} ORDER BY created_at DESC, id DESC LIMIT ?`).bind(...(before ? [who.uid, before, lim + 1] : [who.uid, lim + 1])).all()).results;
  const more = rows.length > lim;
  const hist = rows.slice(0, lim).map((r) => ({ id: r.id, kind: r.kind, bucket: r.bucket, amount: r.amount, balanceAfter: r.balance_after, ref: r.ref, test: !!r.test, memo: r.memo, at: r.created_at }));
  const orders = (await env.DB.prepare('SELECT * FROM topups WHERE uid = ? ORDER BY created_at DESC LIMIT 20').bind(who.uid).all()).results.map(orderView);
  const c = caps(env);
  return Object.assign(await balanceOf(env, who.uid), { history: hist, next: more ? hist[hist.length - 1].at : null, orders, mode: mode(env), refundDays: c.refundDays });
}
async function walletPackages(req, env, body, who) {
  await limitBy(req, env, 'walletPackages', who, LIMITS.walletPackages);
  return { packages: packages(env), methods: { stripe: stripeKeyOk(env), test: testTopupOn(env) }, mode: mode(env), maxBalance: caps(env).maxBalance, refundDays: caps(env).refundDays };
}
async function walletTopup(req, env, body, who) {
  realUser(who);
  const pk = packages(env).find((p) => p.id === String(body.packageId || ''));
  if (!pk) throw new HttpError(400, 'bad_request', 'packageId');
  const method = String(body.method || 'stripe');
  if (method !== 'stripe' && method !== 'test') throw new HttpError(400, 'bad_request', 'method');
  await limitBy(req, env, 'walletTopup', who, LIMITS.walletTopup);
  const bal = await balanceOf(env, who.uid);
  if (bal.balance + pk.credits > caps(env).maxBalance) throw new HttpError(409, 'balance_limit', 'balance limit');
  const id = 'o_' + randomToken(12), t = now();
  if (method === 'test') {
    if (!testTopupOn(env)) throw new HttpError(403, 'not_allowed', 'test top-up is off');
    await limitBy(req, env, 'walletTestTopup', who, LIMITS.walletTestTopup);
    await env.DB.prepare(`INSERT INTO topups (id, uid, package_id, credits, price, currency, provider, status, livemode, created_at)
      VALUES (?, ?, ?, ?, ?, 'krw', 'test', 'pending', 0, ?)`).bind(id, who.uid, pk.id, pk.credits, pk.price, t).run();
    await creditOrder(env, id);
    return Object.assign({ orderId: id, credited: pk.credits, test: true }, await balanceOf(env, who.uid));
  }
  if (!stripeKeyOk(env)) throw new HttpError(503, 'not_configured', 'web payments are not set up');
  const back = returnUrl(env);
  const sep = back.includes('?') ? '&' : '?';
  await env.DB.prepare(`INSERT INTO topups (id, uid, package_id, credits, price, currency, provider, status, livemode, created_at)
    VALUES (?, ?, ?, ?, ?, 'krw', 'stripe', 'pending', ?, ?)`).bind(id, who.uid, pk.id, pk.credits, pk.price, isTest(env) ? 0 : 1, t).run();
  const name = 'Moment Cut 크레딧 ' + pk.credits.toLocaleString('en-US') + (isTest(env) ? ' (테스트)' : '');
  let s;
  try {
    s = await stripe(env, 'POST', 'checkout/sessions', {
      mode: 'payment',
      client_reference_id: id,
      line_items: { 0: { quantity: 1, price_data: { currency: 'krw', unit_amount: pk.price, product_data: { name } } } },
      metadata: { order_id: id, uid: who.uid, package_id: pk.id },
      payment_intent_data: { metadata: { order_id: id } },
      locale: 'ko',
      expires_at: Math.floor(t / 1000) + 3600,
      success_url: back + sep + 'mc_pay=done&order=' + id,
      cancel_url: back + sep + 'mc_pay=cancel&order=' + id
    }, 'mc_' + id);
  } catch (e) {
    await env.DB.prepare("UPDATE topups SET status = 'failed' WHERE id = ?").bind(id).run();
    throw e;
  }
  if (!s.id || typeof s.url !== 'string' || !/^https:\/\/checkout\.stripe\.com\//.test(s.url)) throw new HttpError(502, 'payment_provider', 'no checkout url');
  await env.DB.prepare('UPDATE topups SET provider_ref = ? WHERE id = ?').bind(s.id, id).run();
  return { orderId: id, url: s.url, test: isTest(env) };
}
async function walletConfirm(req, env, body, who) {
  realUser(who);
  await limitBy(req, env, 'walletConfirm', who, LIMITS.walletConfirm);
  const o = await env.DB.prepare('SELECT * FROM topups WHERE id = ? AND uid = ?').bind(String(body.orderId || ''), who.uid).first();
  if (!o) throw new HttpError(404, 'not_found', 'order');
  const status = o.provider === 'stripe' ? await confirmStripeOrder(env, o) : o.status;
  return Object.assign({ status, credits: o.credits }, await balanceOf(env, who.uid));
}
// 청약철회: an unused top-up (its credits still all in the balance) bought on the web, within WALLET_REFUND_DAYS.
async function walletRefund(req, env, body, who) {
  realUser(who);
  await limitBy(req, env, 'walletRefund', who, LIMITS.walletRefund);
  const o = await env.DB.prepare('SELECT * FROM topups WHERE id = ? AND uid = ?').bind(String(body.orderId || ''), who.uid).first();
  if (!o) throw new HttpError(404, 'not_found', 'order');
  if (o.provider === 'revenuecat') throw new HttpError(409, 'store_refund', 'refunds of in-app purchases go through Apple / Google');
  if (o.status !== 'paid') throw new HttpError(409, 'not_refundable', 'status ' + o.status);
  if (now() - o.paid_at > caps(env).refundDays * DAY) throw new HttpError(409, 'refund_window', 'refund window passed');
  const bal = await balanceOf(env, who.uid);
  if (bal.balance < o.credits) throw new HttpError(409, 'credits_used', 'part of these credits was used');
  // reserve first (atomic: balance ≥ credits), then ask Stripe; put it back if Stripe refuses
  const t = now();
  try {
    await env.DB.batch([
      env.DB.prepare("UPDATE topups SET status = 'refunding' WHERE id = ? AND status = 'paid'").bind(o.id),
      env.DB.prepare("UPDATE wallets SET balance = balance - (SELECT credits FROM topups WHERE id = ? AND status = 'refunding'), updated_at = ? WHERE uid = ?").bind(o.id, t, who.uid),
      ledgerRow(env, { uid: who.uid, kind: 'refund', bucket: 'balance', amount: -o.credits, ref: o.id, idem: 'refund:' + o.id + ':' + t, memo: '청약철회', t })   // once: paid → refunding
    ]);
  } catch (e) { if (isConstraint(e)) throw new HttpError(409, 'not_refundable', 'already refunded or credits used'); throw e; }
  if (o.provider === 'stripe') {
    try { await stripe(env, 'POST', 'refunds', { payment_intent: o.payment_ref, metadata: { order_id: o.id } }, 'mc_refund_' + o.id); }
    catch (e) {
      const t2 = now();
      await env.DB.batch([
        env.DB.prepare("UPDATE topups SET status = 'paid' WHERE id = ? AND status = 'refunding'").bind(o.id),
        env.DB.prepare('UPDATE wallets SET balance = balance + ?, updated_at = ? WHERE uid = ?').bind(o.credits, t2, who.uid),
        ledgerRow(env, { uid: who.uid, kind: 'adjust', bucket: 'balance', amount: o.credits, ref: o.id, idem: 'refund-undo:' + o.id + ':' + t2, memo: '환불 실패로 되돌림', t: t2 })
      ]);
      throw e;
    }
  }
  await env.DB.prepare("UPDATE topups SET status = 'refunded', refunded_at = ? WHERE id = ? AND status = 'refunding'").bind(now(), o.id).run();
  return { ok: true, status: 'refunded' };
}
// Webhook backup for in-app packs: RevenueCat REST v1 subscriber → non_subscriptions.
async function walletSyncStore(req, env, body, who) {
  realUser(who);
  await limitBy(req, env, 'walletSync', who, LIMITS.walletSync);
  if (!isSet(env.REVENUECAT_SECRET_API_KEY)) return { credited: 0, available: false };
  const r = await fetch('https://api.revenuecat.com/v1/subscribers/' + encodeURIComponent(who.uid), { headers: { Authorization: 'Bearer ' + env.REVENUECAT_SECRET_API_KEY } });
  if (!r.ok) throw new HttpError(502, 'payment_provider', 'revenuecat ' + r.status);
  const sub = ((await r.json()) || {}).subscriber || {};
  let credited = 0;
  for (const [pid, buys] of Object.entries(sub.non_subscriptions || {})) {
    const pk = packages(env).find((p) => p.id === pid.split(':')[0]);
    if (!pk) continue;
    for (const b of buys || []) {
      const ref = String(b.store_transaction_id || b.id || '');
      if (ref && await creditStore(env, who.uid, pk, ref, b.is_sandbox === false, b.store)) credited += pk.credits;
    }
  }
  return Object.assign({ credited, available: true }, await balanceOf(env, who.uid));
}

export const routes = {
  'wallet-get': { fn: walletGet, auth: 'required' },
  'wallet-packages': { fn: walletPackages, auth: 'optional' },
  'wallet-topup': { fn: walletTopup, auth: 'required' },
  'wallet-confirm': { fn: walletConfirm, auth: 'required' },
  'wallet-refund': { fn: walletRefund, auth: 'required' },
  'wallet-sync-store': { fn: walletSyncStore, auth: 'required' }
};
export const http = [{ methods: ['POST'], match: /^\/hooks\/stripe$/, fn: (req, env) => stripeHook(req, env) }];
export function health(env) { return { wallet: true, paymentsLive: !isTest(env), stripe: stripeKeyOk(env), testTopup: testTopupOn(env) }; }
export async function cleanup(env) {
  await env.DB.prepare("UPDATE topups SET status = 'expired' WHERE status = 'pending' AND created_at < ?").bind(now() - DAY).run();
}
// Records of payments must be kept (전자상거래법 시행령 제6조: 대금결제·재화 공급 기록 5년), so ledger and top-up rows stay,
// with the uid replaced by a keyed pseudonym. The wallet row (balance) is removed: the client warns before deletion.
export async function deleteUser(env, uid) {
  const a = await anonId(env, uid);
  await env.DB.batch([
    env.DB.prepare('UPDATE ledger SET uid = ? WHERE uid = ?').bind(a, uid),
    env.DB.prepare('UPDATE topups SET uid = ? WHERE uid = ?').bind(a, uid),
    env.DB.prepare('DELETE FROM wallets WHERE uid = ?').bind(uid)
  ]);
}
// For admin summaries (선불 발행잔액 / 연간 총발행액 — the numbers the 선불업 registration thresholds are measured in).
export async function summary(env) {
  const y0 = Date.UTC(new Date(now()).getUTCFullYear(), 0, 1);
  const out = await env.DB.prepare(`SELECT
    (SELECT COALESCE(SUM(balance), 0) FROM wallets) AS outstanding,
    (SELECT COALESCE(SUM(earned), 0) FROM wallets) AS creatorEarned,
    (SELECT COALESCE(SUM(amount), 0) FROM ledger WHERE kind = 'topup' AND created_at >= ?) AS issuedThisYear,
    (SELECT COALESCE(SUM(amount), 0) FROM ledger WHERE uid = 'platform' AND kind = 'commission') AS commission,
    (SELECT COUNT(*) FROM wallets) AS wallets`).bind(y0).first();
  return Object.assign({ mode: mode(env), testRows: !!(await env.DB.prepare('SELECT 1 AS x FROM ledger WHERE test = 1 LIMIT 1').first()) }, out);
}
export const _test = { form, sessionMatches, packages, stripeKeyOk, creditOrder, clawback, b64urlEncode, enc };

// Offline tests for 내 계정 · 크레딧 · 프레임 마켓 (account.js, wallet.js, market.js) through the real Worker (src/index.js).
// D1 = node:sqlite with the real migrations (main DB + migrations-market/), outside services = fake fetch.
// Run: node --no-warnings test/market.test.mjs
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../src/index.js';
import { b64urlEncode, hex, hmac } from '../src/util.js';
import * as market from '../src/market.js';
import * as wallet from '../src/wallet.js';

const here = dirname(fileURLToPath(import.meta.url));
let fails = 0, passes = 0;
const ok = (c, m) => { if (c) passes++; else { fails++; console.log('FAIL ' + m); } if (process.env.VERBOSE) console.log((c ? 'ok   ' : 'FAIL ') + m); };

/* ---------- D1 shim (same as worker.test.mjs) ---------- */
class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...a) { return new Stmt(this.db, this.sql, a); }
  _p() { return this.db.prepare(this.sql); }
  async first() { const r = this._p().get(...this.args); return r === undefined ? null : { ...r }; }
  async all() { return { results: this._p().all(...this.args).map((r) => ({ ...r })), success: true }; }
  async run() { const r = this._p().run(...this.args); return { success: true, meta: { changes: r.changes } }; }
}
function makeD1(dir) {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(dir).filter((x) => /^\d+_.*\.sql$/.test(x)).sort()) db.exec(readFileSync(join(dir, f), 'utf8'));
  return {
    raw: db, prepare: (sql) => new Stmt(db, sql),
    async batch(stmts) { db.exec('BEGIN'); try { const out = []; for (const s of stmts) out.push(await s.run()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } }
  };
}
const DB = makeD1(join(here, '..', 'migrations'));
const MDB = makeD1(join(here, '..', 'migrations-market'));
ok(readFileSync(join(here, '..', 'migrations-market', '0001_files.sql'), 'utf8') === market.FILES_SQL, 'migrations-market/0001_files.sql matches market.FILES_SQL');

/* ---------- Firebase ID tokens ---------- */
const tmp = mkdtempSync(join(tmpdir(), 'mc-market-test-'));
const sh = (...a) => execFileSync('openssl', a, { stdio: ['ignore', 'pipe', 'ignore'] });
sh('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(tmp, 'st.key'), '-out', join(tmp, 'st.crt'), '-subj', '/CN=securetoken', '-days', '2');
sh('genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048', '-out', join(tmp, 'sa.key'));
const pem = (f) => readFileSync(join(tmp, f), 'utf8');
const RS = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const der = (p, label) => Buffer.from(p.replace(new RegExp('-----(BEGIN|END) ' + label + '-----', 'g'), '').replace(/\s+/g, ''), 'base64');
const stKey = await crypto.subtle.importKey('pkcs8', der(pem('st.key'), 'PRIVATE KEY'), RS, false, ['sign']);
const PROJECT = 'moment-cut-test';
const T = () => Math.floor(Date.now() / 1000);
async function idToken(uid, provider = 'google.com', extra = {}) {
  const h = b64urlEncode(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' }));
  const p = b64urlEncode(JSON.stringify(Object.assign({ iss: 'https://securetoken.google.com/' + PROJECT, aud: PROJECT, auth_time: T() - 10, user_id: uid, sub: uid,
    iat: T() - 10, exp: T() + 3600, firebase: { identities: {}, sign_in_provider: provider } }, extra)));
  const s = await crypto.subtle.sign(RS, stKey, new TextEncoder().encode(h + '.' + p));
  return h + '.' + p + '.' + b64urlEncode(s);
}

/* ---------- fake outside world ---------- */
const calls = [];
const stripeSessions = new Map();
let sessionSeq = 0;
let stripeRefundFail = false;
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  calls.push({ url: u, init });
  if (u.startsWith('https://www.googleapis.com/robot/v1/metadata/x509/')) return json(200, { k1: pem('st.crt') });
  if (u === 'https://oauth2.googleapis.com/token') return json(200, { access_token: 'ya29.test', expires_in: 3599 });
  if (u === 'https://identitytoolkit.googleapis.com/v1/accounts:delete') return json(200, {});
  if (u === 'https://api.stripe.com/v1/checkout/sessions' && init.method === 'POST') {
    const f = new URLSearchParams(init.body);
    const id = 'cs_test_' + (++sessionSeq);
    const s = { id, object: 'checkout.session', livemode: false, url: 'https://checkout.stripe.com/c/pay/' + id, client_reference_id: f.get('client_reference_id'),
      amount_total: Number(f.get('line_items[0][price_data][unit_amount]')), currency: f.get('line_items[0][price_data][currency]'), payment_status: 'unpaid', status: 'open',
      metadata: { order_id: f.get('metadata[order_id]'), uid: f.get('metadata[uid]'), package_id: f.get('metadata[package_id]') }, payment_intent: null, _form: f };
    stripeSessions.set(id, s);
    return json(200, s);
  }
  const m = u.match(/^https:\/\/api\.stripe\.com\/v1\/checkout\/sessions\/(cs_test_\d+)$/);
  if (m) { const s = stripeSessions.get(m[1]); return s ? json(200, s) : json(404, { error: { type: 'invalid_request_error' } }); }
  if (u === 'https://api.stripe.com/v1/refunds') return stripeRefundFail ? json(400, { error: { type: 'invalid_request_error' } }) : json(200, { id: 're_1', object: 'refund', livemode: false, status: 'succeeded' });
  throw new Error('unexpected fetch ' + u);
};

/* ---------- env / helpers ---------- */
const env = {
  DB, MARKET_DB: MDB, FIREBASE_PROJECT_ID: PROJECT, FIREBASE_SA_EMAIL: 'firebase-adminsdk-x@' + PROJECT + '.iam.gserviceaccount.com',
  FIREBASE_SA_PRIVATE_KEY: pem('sa.key'), RATE_LIMIT_SALT: 'salt', ALLOWED_ORIGINS: 'https://shrlak.github.io', WEB_RETURN_URLS: 'https://shrlak.github.io/momentcut/',
  PAYMENT_MODE: 'test', WALLET_TEST_TOPUP: 'true', MARKET_COMMISSION_BPS: '3000', MARKET_ADMIN_UIDS: 'adminUser1', MARKET_AUTO_HIDE_REPORTS: '3',
  REVENUECAT_WEBHOOK_SECRET: 'rc-secret-0123456789abcdef', STRIPE_WEBHOOK_SECRET: 'whsec_test_secret_123'
};
let ipN = 1;
const freshIp = () => '203.0.113.' + (ipN++ % 250);
async function call(name, body, { token, ip = freshIp(), e = env, raw = null } = {}) {
  const headers = { 'content-type': raw ? 'application/octet-stream' : 'application/json', 'cf-connecting-ip': ip, Origin: 'https://shrlak.github.io' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await worker.fetch(new Request('https://api.example.workers.dev/v1/' + name, { method: 'POST', headers, body: raw != null ? raw : JSON.stringify(body || {}) }), e);
  let j = null; try { j = await res.json(); } catch (err) { j = null; }
  return { status: res.status, j };
}
const q1 = (sql, ...a) => DB.raw.prepare(sql).get(...a);
const qa = (sql, ...a) => DB.raw.prepare(sql).all(...a);

function jpeg(w = 300, h = 400, pad = 800) {
  const head = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00];
  const u = new Uint8Array(head.length + pad + 2);
  u.set(head); for (let i = 0; i < pad; i++) u[head.length + i] = (i * 31) & 0x7f; u[u.length - 2] = 0xff; u[u.length - 1] = 0xd9;
  return u;
}
const b64 = (u8) => Buffer.from(u8).toString('base64');
const PNG = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 1, 2, 3, 4]).toString('base64');
function frameFile(over = {}) {
  const cfg = Object.assign({ edition: 'xmas', layout: 'strip', bg: 'studio', titleText: 'MERRY CUT', top: ['star'], texts: [{ id: 'a1', t: '우리의 겨울', x: 0.5, y: 0.9 }],
    overlay: { pos: 'over', strip: 'ov_abc123' } }, over.cfg || {});
  const f = { kind: 'momentcut-frame', v: 2, name: over.name || '겨울 프레임', edition: cfg.edition, created: new Date().toISOString(), cfg };
  if (over.images !== null) f.images = over.images || { ov_abc123: PNG };
  return JSON.stringify(f);
}
const upload = (token, body) => call('market-upload', null, { token, raw: JSON.stringify(body) });

const tokSeller = await idToken('sellerUser1', 'google.com', { email: 'seller@example.com', email_verified: true });
const tokBuyer = await idToken('buyerUser1', 'apple.com');
const tokOther = await idToken('otherUser1', 'google.com');
const tokAnon = await idToken('anonUser9', 'anonymous');
const tokAdmin = await idToken('adminUser1', 'google.com');

/* ================= unit: validation ================= */
{
  const v = market._test.validateFrameFile(frameFile(), 1200 * 1024);
  ok(v.edition === 'xmas' && v.layout === 'strip' && v.pictures === 1 && !JSON.parse(v.previewText).overlay, 'validateFrameFile: ok file → preview cfg without pictures');
  const bad = [
    ['not json', '{'], ['wrong kind', JSON.stringify({ kind: 'x', v: 2, cfg: {} })],
    ['link in a string', frameFile({ cfg: { titleText: 'https://evil.example/x' } })],
    ['markup', frameFile({ cfg: { titleText: '<img src=x onerror=alert(1)>' } })],
    ['proto key', frameFile().replace('"titleText"', '"__proto__"')],
    ['unused picture', frameFile({ images: { ov_zzz: PNG } })],
    ['fake png', frameFile({ images: { ov_abc123: 'data:image/png;base64,' + Buffer.from('GIF89a-not-a-png').toString('base64') } })],
    ['svg picture', frameFile({ images: { ov_abc123: 'data:image/svg+xml;base64,PHN2Zz4=' } })],
    ['extra top-level key', JSON.stringify(Object.assign(JSON.parse(frameFile()), { script: 1 }))]
  ];
  for (const [n, t] of bad) { let e = null; try { market._test.validateFrameFile(t, 1200 * 1024); } catch (x) { e = x; } ok(e && e.status >= 400 && e.status < 500, 'validateFrameFile rejects: ' + n); }
  let big = null; try { market._test.validateFrameFile(frameFile(), 100); } catch (x) { big = x; } ok(big && big.status === 413, 'validateFrameFile: size cap → 413');
  ok(JSON.stringify(market._test.cleanTags('#겨울, Xmas  xmas 가족!! a,b,c,d,e,f,g')) === '["겨울","xmas","가족","a","b","c"]', 'cleanTags: dedupe, lower case, ≤ 6');
  ok(wallet._test.form({ a: 1, b: { c: 'x y', d: { 0: 'z' } } }) === 'a=1&b%5Bc%5D=x%20y&b%5Bd%5D%5B0%5D=z', 'Stripe form encoding with nested keys');
  const sig = 't=' + T() + ',v1=' + hex(await hmac('whsec_x', T() + '.{"a":1}'));
  ok(await wallet.verifyStripeSignature('whsec_x', sig, '{"a":1}'), 'Stripe signature: valid');
  ok(!(await wallet.verifyStripeSignature('whsec_x', sig, '{"a":2}')), 'Stripe signature: tampered payload refused');
  ok(!(await wallet.verifyStripeSignature('whsec_x', 't=' + (T() - 1000) + ',v1=' + hex(await hmac('whsec_x', (T() - 1000) + '.{"a":1}')), '{"a":1}')), 'Stripe signature: old timestamp refused');
}

/* ================= profile ================= */
{
  let r = await call('profile-get', {}, { token: tokAnon });
  ok(r.status === 403 && r.j.error === 'login_required', 'profile: anonymous session refused (403 login_required)');
  r = await call('profile-get', {}, {});
  ok(r.status === 401, 'profile: no token → 401');
  r = await call('profile-get', {}, { token: tokSeller });
  ok(r.status === 200 && r.j.profile.name === '' && r.j.login.email === 'seller@example.com' && r.j.wallet.balance === 0 && r.j.seller.payouts === false, 'profile-get: empty profile, login e-mail from the token, payouts off');
  r = await call('profile-update', { name: '  스펜서  ', phone: '010-1234-5678', contactEmail: 'me@example.com', birthday: '1999-03-04', marketing: true, bio: '안녕\n\n\n\n하세요' }, { token: tokSeller });
  ok(r.status === 200 && r.j.profile.name === '스펜서' && r.j.profile.phone === '01012345678' && r.j.profile.contactEmail === 'me@example.com' && r.j.profile.marketing === true && r.j.profile.marketingAt > 0 && r.j.profile.bio === '안녕\n\n하세요', 'profile-update: cleaned and saved, consent time recorded');
  for (const [n, b] of [['bad email', { contactEmail: 'nope' }], ['bad phone', { phone: '12' }], ['bad birthday', { birthday: '2001-02-30' }], ['future birthday', { birthday: '2999-01-01' }], ['marketing not boolean', { marketing: 'yes' }], ['seller name too short', { sellerName: 'a' }]]) {
    const x = await call('profile-update', b, { token: tokSeller });
    ok(x.status === 400, 'profile-update rejects: ' + n);
  }
  r = await call('profile-update', { phone: '' }, { token: tokSeller });
  ok(r.j.profile.phone === '', 'profile-update: phone can be removed');
  r = await call('profile-photo', null, { token: tokSeller, raw: jpeg(256, 256) });
  ok(r.status === 200 && /^data:image\/jpeg;base64,/.test(r.j.photo), 'profile-photo: JPEG stored');
  r = await call('profile-photo', null, { token: tokSeller, raw: new Uint8Array(300) });
  ok(r.status === 400, 'profile-photo: non-JPEG refused');
  r = await call('profile-photo', null, { token: tokSeller, raw: jpeg(256, 256, 70000) });
  ok(r.status === 413, 'profile-photo: > 64 KB refused');
}

/* ================= wallet: test top-up ================= */
{
  let r = await call('wallet-packages', {}, {});
  ok(r.status === 200 && r.j.mode === 'test' && r.j.methods.test === true && r.j.methods.stripe === false && r.j.packages.length === 3, 'wallet-packages: test mode, test button on, Stripe not set up');
  r = await call('wallet-topup', { packageId: 'credits_1000', method: 'test' }, { token: tokAnon });
  ok(r.status === 403, 'wallet-topup: anonymous refused');
  r = await call('wallet-topup', { packageId: 'credits_999', method: 'test' }, { token: tokBuyer });
  ok(r.status === 400, 'wallet-topup: unknown package refused');
  r = await call('wallet-topup', { packageId: 'credits_1000', method: 'test', credits: 999999, price: 1 }, { token: tokBuyer });
  ok(r.status === 200 && r.j.credited === 1000 && r.j.balance === 1000 && r.j.test === true, 'wallet-topup test: +1000 (client amounts ignored)');
  r = await call('wallet-topup', { packageId: 'credits_1000', method: 'stripe' }, { token: tokBuyer });
  ok(r.status === 503 && r.j.error === 'not_configured', 'wallet-topup stripe without a key → 503 not_configured');
  const off = Object.assign({}, env, { PAYMENT_MODE: 'live' });
  r = await call('wallet-topup', { packageId: 'credits_1000', method: 'test' }, { token: tokBuyer, e: off });
  ok(r.status === 403, 'test top-up refused when PAYMENT_MODE=live');
  r = await call('wallet-get', {}, { token: tokBuyer });
  ok(r.status === 200 && r.j.balance === 1000 && r.j.history.length === 1 && r.j.history[0].kind === 'topup' && r.j.history[0].balanceAfter === 1000 && r.j.history[0].test === true && r.j.orders[0].status === 'paid', 'wallet-get: balance, history with balance_after, order list');
  const max = Object.assign({}, env, { WALLET_MAX_BALANCE: '1500' });
  r = await call('wallet-topup', { packageId: 'credits_1000', method: 'test' }, { token: tokBuyer, e: max });
  ok(r.status === 409 && r.j.error === 'balance_limit', 'wallet-topup: over WALLET_MAX_BALANCE refused');
}

/* ================= wallet: Stripe (test mode) ================= */
const stripeEnv = Object.assign({}, env, { STRIPE_SECRET_KEY: 'sk_test_123' });
let stripeOrder = null;
{
  let r = await call('wallet-topup', { packageId: 'credits_5000', method: 'stripe' }, { token: tokBuyer, e: Object.assign({}, env, { STRIPE_SECRET_KEY: 'sk_live_123' }) });
  ok(r.status === 503, 'Stripe: live key refused while PAYMENT_MODE=test');
  r = await call('wallet-topup', { packageId: 'credits_5000', method: 'stripe' }, { token: tokBuyer, e: stripeEnv });
  ok(r.status === 200 && /^https:\/\/checkout\.stripe\.com\//.test(r.j.url) && r.j.orderId, 'Stripe: Checkout Session created, hosted URL returned');
  stripeOrder = r.j.orderId;
  const c = calls.filter((x) => x.url === 'https://api.stripe.com/v1/checkout/sessions').pop();
  const f = new URLSearchParams(c.init.body);
  ok(c.init.headers.Authorization === 'Bearer sk_test_123' && c.init.headers['Idempotency-Key'] === 'mc_' + stripeOrder && f.get('line_items[0][price_data][unit_amount]') === '5000' && f.get('line_items[0][price_data][currency]') === 'krw' && /테스트/.test(f.get('line_items[0][price_data][product_data][name]')) && f.get('success_url').startsWith('https://shrlak.github.io/momentcut/?mc_pay=done&order='), 'Stripe: server-set amount (KRW), idempotency key, 테스트 label, return URL');
  r = await call('wallet-confirm', { orderId: stripeOrder }, { token: tokBuyer, e: stripeEnv });
  ok(r.status === 200 && r.j.status === 'pending' && r.j.balance === 1000, 'Stripe: unpaid session → nothing credited');
  const s = stripeSessions.get('cs_test_' + sessionSeq);
  s.payment_status = 'paid'; s.status = 'complete'; s.amount_total = 4000; s.payment_intent = 'pi_test_1';
  r = await call('wallet-confirm', { orderId: stripeOrder }, { token: tokBuyer, e: stripeEnv });
  ok(r.j.balance === 1000, 'Stripe: amount mismatch → nothing credited');
  s.amount_total = 5000;
  r = await call('wallet-confirm', { orderId: stripeOrder }, { token: tokOther, e: stripeEnv });
  ok(r.status === 404, 'Stripe: someone else cannot confirm the order');
  r = await call('wallet-confirm', { orderId: stripeOrder }, { token: tokBuyer, e: stripeEnv });
  ok(r.j.status === 'paid' && r.j.balance === 6000, 'Stripe: paid session → +5000');
  r = await call('wallet-confirm', { orderId: stripeOrder }, { token: tokBuyer, e: stripeEnv });
  ok(r.j.balance === 6000, 'Stripe: confirm twice → credited once');
  // webhook for the same session: no double credit
  const hook = async (ev, secret = env.STRIPE_WEBHOOK_SECRET, e = stripeEnv) => {
    const payload = JSON.stringify(ev);
    const t = T();
    const sig = 't=' + t + ',v1=' + hex(await hmac(secret, t + '.' + payload));
    const res = await worker.fetch(new Request('https://api.example.workers.dev/hooks/stripe', { method: 'POST', headers: { 'Stripe-Signature': sig, 'cf-connecting-ip': '192.0.2.1' }, body: payload }), e);
    return { status: res.status, j: await res.json().catch(() => null) };
  };
  r = await hook({ id: 'evt_1', type: 'checkout.session.completed', livemode: false, data: { object: s } });
  ok(r.status === 200 && q1("SELECT COUNT(*) AS n FROM ledger WHERE ref = ? AND kind = 'topup'", stripeOrder).n === 1, 'Stripe webhook after confirm → still one ledger row');
  r = await hook({ id: 'evt_1', type: 'checkout.session.completed', livemode: false, data: { object: s } }, 'whsec_wrong');
  ok(r.status === 400 && r.j.error === 'bad_signature', 'Stripe webhook: wrong secret → 400');
  // a second order paid only through the webhook
  r = await call('wallet-topup', { packageId: 'credits_1000', method: 'stripe' }, { token: tokBuyer, e: stripeEnv });
  const s2 = stripeSessions.get('cs_test_' + sessionSeq); s2.payment_status = 'paid'; s2.payment_intent = 'pi_test_2';
  r = await hook({ id: 'evt_2', type: 'checkout.session.completed', livemode: true, data: { object: Object.assign({}, s2, { livemode: true }) } });
  ok(r.j.ignored === true && q1('SELECT status FROM topups WHERE provider_ref = ?', s2.id).status === 'pending', 'Stripe webhook: livemode event ignored in test mode');
  r = await hook({ id: 'evt_3', type: 'checkout.session.completed', livemode: false, data: { object: s2 } });
  ok(q1('SELECT status FROM topups WHERE provider_ref = ?', s2.id).status === 'paid' && (await call('wallet-get', {}, { token: tokBuyer })).j.balance === 7000, 'Stripe webhook alone credits the order (+1000)');
  // refund (청약철회) of the unused 1000
  const o2 = q1('SELECT id FROM topups WHERE provider_ref = ?', s2.id).id;
  stripeRefundFail = true;
  r = await call('wallet-refund', { orderId: o2 }, { token: tokBuyer, e: stripeEnv });
  ok(r.status === 502 && (await call('wallet-get', {}, { token: tokBuyer })).j.balance === 7000 && q1('SELECT status FROM topups WHERE id = ?', o2).status === 'paid', 'refund: Stripe refuses → credits put back, order still paid');
  stripeRefundFail = false;
  r = await call('wallet-refund', { orderId: o2 }, { token: tokBuyer, e: stripeEnv });
  ok(r.status === 200 && (await call('wallet-get', {}, { token: tokBuyer })).j.balance === 6000 && q1('SELECT status FROM topups WHERE id = ?', o2).status === 'refunded', 'refund: unused top-up refunded (−1000)');
  r = await call('wallet-refund', { orderId: o2 }, { token: tokBuyer, e: stripeEnv });
  ok(r.status === 409, 'refund: twice → 409');
  r = await hook({ id: 'evt_4', type: 'charge.refunded', livemode: false, data: { object: { object: 'charge', payment_intent: 'pi_test_2', refunded: true, amount: 1000, amount_refunded: 1000 } } });
  ok(r.status === 200 && (await call('wallet-get', {}, { token: tokBuyer })).j.balance === 6000, 'charge.refunded for an already refunded order → no second debit');
}

/* ================= RevenueCat consumables (in-app) ================= */
{
  const rc = async (ev) => {
    const res = await worker.fetch(new Request('https://api.example.workers.dev/v1/revenuecat-webhook', { method: 'POST', headers: { Authorization: 'Bearer ' + env.REVENUECAT_WEBHOOK_SECRET }, body: JSON.stringify({ event: ev }) }), env);
    return res.status;
  };
  const ev = { id: 'rcev1', type: 'NON_RENEWING_PURCHASE', app_user_id: 'otherUser1', product_id: 'credits_5000', transaction_id: 'GPA.1111', environment: 'SANDBOX', store: 'PLAY_STORE', purchased_at_ms: Date.now(), entitlement_ids: [] };
  ok(await rc(ev) === 200 && (await call('wallet-get', {}, { token: tokOther })).j.balance === 5000, 'RevenueCat consumable → +5000');
  ok(await rc(Object.assign({}, ev, { id: 'rcev2' })) === 200 && (await call('wallet-get', {}, { token: tokOther })).j.balance === 5000, 'RevenueCat: same store transaction again (new event id) → not doubled');
  ok(await rc({ id: 'rcev3', type: 'NON_RENEWING_PURCHASE', app_user_id: 'otherUser1', product_id: 'event_pass_7d', transaction_id: 'x1', entitlement_ids: ['event'] }) === 200 && (await call('wallet-get', {}, { token: tokOther })).j.balance === 5000, 'RevenueCat: non-credit product leaves the wallet alone');
  ok(await rc({ id: 'rcev4', type: 'CANCELLATION', cancel_reason: 'CUSTOMER_SUPPORT', app_user_id: 'otherUser1', product_id: 'credits_5000', transaction_id: 'GPA.1111', entitlement_ids: [] }) === 200 && (await call('wallet-get', {}, { token: tokOther })).j.balance === 0, 'RevenueCat store refund → clawback');
  const o = q1("SELECT id FROM topups WHERE provider = 'revenuecat'").id;
  const r = await call('wallet-refund', { orderId: o }, { token: tokOther });
  ok(r.status === 404 || r.status === 409, 'wallet-refund: in-app purchases are refunded by Apple/Google, not here');
}

/* ================= market ================= */
let paidId = null, freeId = null;
{
  const thumb = b64(jpeg(300, 450));
  let r = await upload(tokSeller, { title: '겨울 프레임', price: 1000, file: frameFile(), thumb });
  ok(r.status === 403 && r.j.error === 'seller_required', 'upload: seller name + terms needed first');
  r = await call('profile-update', { sellerName: '스펜서 스튜디오', sellerAgree: true }, { token: tokSeller });
  ok(r.status === 200 && r.j.profile.sellerAgreedAt > 0, 'seller registration (name + terms)');
  r = await upload(tokSeller, { title: '겨울 프레임', price: 150, file: frameFile(), thumb });
  ok(r.status === 400 && r.j.error === 'bad_price', 'upload: price must be 0 or steps of 100');
  r = await upload(tokSeller, { title: '겨울 프레임', price: 1000, file: frameFile({ cfg: { titleText: 'javascript:alert(1)' } }), thumb });
  ok(r.status === 400 && r.j.error === 'bad_frame', 'upload: active content refused');
  r = await upload(tokSeller, { title: '겨울 프레임', price: 1000, file: frameFile(), thumb: b64(new Uint8Array(400)) });
  ok(r.status === 400 && r.j.error === 'bad_image', 'upload: thumbnail must be a JPEG');
  r = await upload(tokSeller, { title: '겨울 프레임', description: '따뜻한 겨울 느낌', tags: ['겨울', '가족'], price: 1000, file: frameFile(), thumb });
  ok(r.status === 200 && r.j.item.price === 1000 && r.j.item.sellerName === '스펜서 스튜디오' && r.j.item.mine === true, 'upload: paid listing (1000 크레딧)');
  paidId = r.j.item.id;
  r = await upload(tokSeller, { title: '설날 나눔', tags: '설날 무료', price: 0, file: frameFile({ cfg: { edition: 'ny', layout: 'square' }, images: null }).replace(',"overlay":{"pos":"over","strip":"ov_abc123"}', '') });
  ok(r.status === 200 && r.j.item.free === true && r.j.item.edition === 'ny' && r.j.item.layout === 'square', 'upload: free 나눔 listing');
  freeId = r.j.item.id;
  ok(MDB.raw.prepare("SELECT n FROM market_counters WHERE k = 'bytes'").get().n > 0, 'files DB: stored-bytes counter grows');

  r = await call('market-list', { sort: 'new' }, {});
  ok(r.status === 200 && r.j.items.length === 2 && r.j.items[0].id === freeId && !('seller_id' in r.j.items[0]) && r.j.items[0].sellerKey.length === 12, 'list new (no login): both, newest first, seller uid never exposed');
  r = await call('market-list', { sort: 'free' }, { token: tokBuyer });
  ok(r.j.items.length === 1 && r.j.items[0].id === freeId, 'list free');
  r = await call('market-list', { sort: 'new', edition: 'xmas' }, { token: tokBuyer });
  ok(r.j.items.length === 1 && r.j.items[0].id === paidId, 'list by edition');
  r = await call('market-list', { sort: 'new', q: '따뜻' }, { token: tokBuyer });
  ok(r.j.items.length === 1 && r.j.items[0].id === paidId, 'search in description');
  r = await call('market-list', { sort: 'new', q: '100%_' }, { token: tokBuyer });
  ok(r.status === 200 && r.j.items.length === 0, 'search: LIKE wildcards escaped');
  r = await call('market-list', { sort: 'new', tag: '가족' }, { token: tokBuyer });
  ok(r.j.items.length === 1 && r.j.items[0].id === paidId, 'filter by tag');
  r = await call('market-item', { id: paidId }, { token: tokBuyer });
  ok(r.status === 200 && r.j.previewCfg && r.j.previewCfg.titleText === 'MERRY CUT' && !r.j.previewCfg.overlay && r.j.item.owned === false, 'item: preview cfg without frame pictures');
  const res = await worker.fetch(new Request('https://api.example.workers.dev/market/' + paidId + '/thumb.jpg', { headers: { 'cf-connecting-ip': '192.0.2.9' } }), env);
  const tb = new Uint8Array(await res.arrayBuffer());
  ok(res.status === 200 && res.headers.get('content-type') === 'image/jpeg' && tb[0] === 0xff && tb[1] === 0xd8, 'thumbnail: public JPEG');

  r = await call('market-download', { id: paidId }, { token: tokBuyer });
  ok(r.status === 402 && r.j.error === 'license_required', 'download before buying → 402');
  r = await call('market-buy', { id: paidId }, { token: tokSeller });
  ok(r.status === 400 && r.j.error === 'own_item', 'buy: own listing refused');

  // insufficient credits: nothing changes
  const poor = await idToken('poorUser1', 'google.com');
  const before = q1('SELECT COUNT(*) AS n FROM ledger').n;
  r = await call('market-buy', { id: paidId, idem: 'poor-try-0001' }, { token: poor });
  ok(r.status === 402 && r.j.error === 'insufficient_credits' && r.j.need === 1000, 'buy: not enough credits → 402 with shortfall');
  ok(q1('SELECT COUNT(*) AS n FROM ledger').n === before && !q1('SELECT 1 AS x FROM market_licenses WHERE uid = ?', 'poorUser1') && q1('SELECT sales FROM market_items WHERE id = ?', paidId).sales === 0, 'failed purchase rolled back completely (no ledger, license or sales count)');

  r = await call('market-buy', { id: paidId, price: 900 }, { token: tokBuyer });
  ok(r.status === 409 && r.j.error === 'price_changed', 'buy: client expects another price → 409');
  r = await call('market-buy', { id: paidId, price: 1000, idem: 'buyer-buy-0001' }, { token: tokBuyer });
  ok(r.status === 200 && r.j.owned === true && r.j.balance === 5000, 'buy: −1000 크레딧 (6000 → 5000)');
  const sale = q1('SELECT * FROM market_sales WHERE item_id = ?', paidId);
  ok(sale && sale.fee === 300 && sale.share === 700 && sale.commission_bps === 3000 && sale.test === 1, 'sale row: 30 % commission → fee 300, creator 700, test');
  ok(q1('SELECT earned FROM wallets WHERE uid = ?', 'sellerUser1').earned === 700 && q1("SELECT amount FROM ledger WHERE uid = 'platform' AND kind = 'commission'").amount === 300, 'creator earned +700, platform commission +300');
  const bl = q1("SELECT amount, balance_after FROM ledger WHERE uid = 'buyerUser1' AND kind = 'purchase'");
  ok(bl.amount === -1000 && bl.balance_after === 5000, 'buyer ledger row: −1000, balance after 5000');
  r = await call('market-buy', { id: paidId, price: 1000, idem: 'buyer-buy-0001' }, { token: tokBuyer });
  ok(r.status === 200 && r.j.already === true && r.j.balance === 5000 && q1('SELECT COUNT(*) AS n FROM market_sales').n === 1, 'buy again (same idem) → already owned, charged once');
  // direct race: license exists but a second batch tries anyway (simulated by a different idem)
  r = await call('market-buy', { id: paidId, idem: 'buyer-buy-0002' }, { token: tokBuyer });
  ok(r.j.already === true && q1('SELECT balance FROM wallets WHERE uid = ?', 'buyerUser1').balance === 5000, 'buy with another idem → still charged once');

  r = await call('market-download', { id: paidId }, { token: tokBuyer });
  ok(r.status === 200 && JSON.parse(r.j.file).images.ov_abc123 === PNG, 'download after buying: full file with frame pictures');
  r = await call('market-buy', { id: freeId }, { token: tokBuyer });
  ok(r.status === 200 && r.j.price === 0 && r.j.balance === 5000, 'free 나눔: license without credits');
  r = await call('market-list', { sort: 'owned' }, { token: tokBuyer });
  ok(r.j.items.length === 2 && r.j.items.every((x) => x.owned), 'list owned (내 구매)');

  // reviews and likes
  r = await call('market-review', { id: paidId, rating: 5, body: '예뻐요' }, { token: tokOther });
  ok(r.status === 403, 'review: only owners');
  r = await call('market-review', { id: paidId, rating: 5, body: '예뻐요!' }, { token: tokBuyer });
  ok(r.status === 200, 'review by an owner');
  r = await call('market-review', { id: paidId, rating: 4, body: '좋아요' }, { token: tokBuyer });
  r = await call('market-item', { id: paidId }, { token: tokOther });
  ok(r.j.item.rating === 4 && r.j.item.ratingN === 1 && r.j.reviews[0].author === '구매자' && !('uid' in r.j.reviews[0]), 'review updated in place; author shows 구매자, not the profile name');
  r = await call('market-like', { id: paidId, on: true }, { token: tokOther });
  ok(r.j.liked && r.j.likes === 1, 'like');
  r = await call('market-like', { id: paidId, on: true }, { token: tokOther });
  ok(r.j.likes === 1, 'like twice → still 1');
  r = await call('market-list', { sort: 'popular' }, { token: tokOther });
  ok(r.j.items[0].id === paidId && r.j.items[0].liked === true, 'popular: sold + liked first');

  // price change, then buy at the old price
  r = await upload(tokSeller, { id: paidId, title: '겨울 프레임 2', price: 2000, file: frameFile() });
  ok(r.status === 200 && r.j.item.version === 2 && r.j.item.price === 2000, 'seller updates the listing (version 2, thumbnail kept)');
  const res2 = await worker.fetch(new Request('https://api.example.workers.dev/market/' + paidId + '/thumb.jpg'), env);
  ok(res2.status === 200, 'thumbnail kept after an update without one');
  r = await upload(tokSeller, { id: paidId, title: '겨울 프레임 2', description: '설명만 바꿔요', price: 2000 });
  ok(r.status === 200 && r.j.item.version === 3 && r.j.item.description === '설명만 바꿔요' && MDB.raw.prepare('SELECT 1 AS x FROM market_files WHERE item_id = ?').get(paidId), 'seller edits only the details (file kept, version 3)');
  r = await upload(tokSeller, { title: '파일 없음', price: 0 });
  ok(r.status === 400 && r.j.error === 'bad_frame', 'a new listing needs a file');
  r = await upload(tokOther, { id: paidId, title: '가로채기', price: 0, file: frameFile() });
  ok(r.status === 403, 'someone else cannot update the listing');

  // reports → auto hide (3 in this env) → admin unhide
  for (const [i, t] of [tokOther, poor, await idToken('reporter3', 'google.com')].entries()) {
    r = await call('market-report', { id: freeId, reason: i ? 'spam' : 'copyright', note: '확인 부탁드려요' }, { token: t });
  }
  ok(q1('SELECT status, flagged FROM market_items WHERE id = ?', freeId).status === 'hidden', 'three reports → listing hidden until reviewed');
  r = await call('market-list', { sort: 'free' }, {});
  ok(r.j.items.length === 0, 'hidden listing not listed');
  r = await call('market-admin', { action: 'queue' }, { token: tokOther });
  ok(r.status === 403, 'admin: non-admin refused');
  r = await call('market-admin', { action: 'queue' }, { token: tokAdmin });
  ok(r.status === 200 && r.j.items.some((x) => x.id === freeId && x.reports === 3 && /copyright/.test(x.why)), 'admin queue shows the reported listing');
  r = await call('market-admin', { action: 'unhide', id: freeId }, { token: tokAdmin });
  ok(r.status === 200 && q1('SELECT status, flagged FROM market_items WHERE id = ?', freeId).status === 'live', 'admin unhide');
  r = await call('market-admin', { action: 'block', id: paidId }, { token: tokAdmin });
  r = await call('market-download', { id: paidId }, { token: tokBuyer });
  ok(r.status === 451, 'blocked listing: no more downloads');
  r = await call('market-admin', { action: 'unhide', id: paidId }, { token: tokAdmin });
  r = await call('market-admin', { action: 'summary' }, { token: tokAdmin });
  ok(r.status === 200 && r.j.commission === 300 && r.j.outstanding === 5000 && r.j.creatorEarned === 700 && r.j.testRows === true && r.j.mode === 'test', 'admin summary: 발행잔액, creator earnings, commission');
  r = await call('market-sales', {}, { token: tokSeller });
  ok(r.status === 200 && r.j.earned === 700 && r.j.sales.length === 1 && r.j.sales[0].share === 700 && r.j.payouts === false && !('buyer_id' in r.j.sales[0]), 'market-sales: seller sees the split, never the buyer');
}

/* ================= account deletion ================= */
{
  let r = await call('delete-account', { confirm: 'DELETE' }, { token: tokBuyer });
  ok(r.status === 200, 'buyer deletes the account');
  ok(!q1('SELECT 1 AS x FROM profiles WHERE uid = ?', 'buyerUser1') && !q1('SELECT 1 AS x FROM wallets WHERE uid = ?', 'buyerUser1'), 'buyer: profile and wallet removed');
  ok(!q1('SELECT 1 AS x FROM ledger WHERE uid = ?', 'buyerUser1') && q1("SELECT COUNT(*) AS n FROM ledger WHERE uid LIKE 'del_%'").n >= 4, 'buyer: ledger rows kept under a pseudonym');
  ok(!q1('SELECT 1 AS x FROM topups WHERE uid = ?', 'buyerUser1') && /^del_/.test(q1('SELECT buyer_id FROM market_sales').buyer_id), 'buyer: top-ups and sale rows pseudonymised');
  ok(!q1('SELECT 1 AS x FROM market_reviews WHERE uid = ?', 'buyerUser1') && q1('SELECT rating_n FROM market_items WHERE id = ?', paidId).rating_n === 0, 'buyer: reviews removed and ratings recomputed');
  r = await call('delete-account', { confirm: 'DELETE' }, { token: tokSeller });
  ok(r.status === 200 && !q1('SELECT 1 AS x FROM market_items WHERE seller_id = ?', 'sellerUser1') && q1('SELECT status FROM market_items WHERE id = ?', freeId).status === 'deleted', 'seller: listings taken down, seller id pseudonymised');
  ok(!MDB.raw.prepare('SELECT 1 AS x FROM market_files').get(), 'seller: frame files deleted from MARKET_DB');
  const res = await worker.fetch(new Request('https://api.example.workers.dev/market/' + paidId + '/thumb.jpg'), env);
  ok(res.status === 404, 'seller deleted → thumbnail gone');
  r = await call('profile-get', {}, { token: tokSeller });
  ok(r.status === 401, 'deleted account token refused');
}

/* ================= health ================= */
{
  const res = await worker.fetch(new Request('https://api.example.workers.dev/health'), env);
  const j = await res.json();
  ok(j.market === true && j.wallet === true && j.paymentsLive === false && j.testTopup === true && j.profile === true, 'health: market/wallet/profile, payments not live');
}

console.log(fails ? `\n${fails} FAILED, ${passes} passed` : `\nall ${passes} market tests passed`);
process.exit(fails ? 1 : 0);

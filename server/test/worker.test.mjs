// Offline tests for the Worker (Node 22.13+): D1 is emulated with node:sqlite running the real migration, every outside
// service (Google keys/tokens, Cloudflare TURN, Kakao, Identity Toolkit, RevenueCat) is a fake fetch.
// Keys are generated locally with openssl. Run: node --no-warnings test/worker.test.mjs
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import worker, { cleanup } from '../src/index.js';
import { b64urlEncode, b64urlDecode, sha256Hex, sha256B64url, dec } from '../src/util.js';
import { _resetKeyCache, _resetAccessCache, CUSTOM_TOKEN_AUD } from '../src/jwt.js';

const here = dirname(fileURLToPath(import.meta.url));
let fails = 0, passes = 0;
const ok = (c, m) => { if (c) passes++; else { fails++; console.log('FAIL ' + m); } if (process.env.VERBOSE) console.log((c ? 'ok   ' : 'FAIL ') + m); };

/* ---------- D1 shim ---------- */
class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...a) { return new Stmt(this.db, this.sql, a); }
  _p() { return this.db.prepare(this.sql); }
  async first() { const r = this._p().get(...this.args); return r === undefined ? null : { ...r }; }
  async all() { return { results: this._p().all(...this.args).map((r) => ({ ...r })), success: true }; }
  async run() { const r = this._p().run(...this.args); return { success: true, meta: { changes: r.changes } }; }
}
function makeD1() {
  const db = new DatabaseSync(':memory:');
  const mdir = join(here, '..', 'migrations');
  for (const f of readdirSync(mdir).filter((x) => /^\d+_.*\.sql$/.test(x)).sort()) db.exec(readFileSync(join(mdir, f), 'utf8'));
  return {
    raw: db,
    prepare: (sql) => new Stmt(db, sql),
    async batch(stmts) {
      db.exec('BEGIN');
      try { const out = []; for (const s of stmts) out.push(await s.run()); db.exec('COMMIT'); return out; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    }
  };
}

/* ---------- Workers KV shim (binding MSG) ---------- */
function makeKV() {
  const m = new Map();
  const kvs = { map: m, puts: 0, deletes: 0, failDelete: false, failPut: false, lastPut: null,
    async put(key, value, opts = {}) {
      if (kvs.failPut) throw new Error('KV put failed: quota');
      kvs.puts++; kvs.lastPut = { key, opts };
      const buf = value instanceof ArrayBuffer ? value.slice(0) : new Uint8Array(value).buffer.slice(0);
      m.set(key, { buf, exp: opts.expiration || 0, meta: opts.metadata || null });
    },
    async get(key, opts = {}) {
      const e = m.get(key);
      if (!e || (e.exp && e.exp * 1000 <= Date.now())) return null;
      return opts.type === 'arrayBuffer' ? e.buf.slice(0) : new TextDecoder().decode(e.buf);
    },
    async delete(key) { if (kvs.failDelete) throw new Error('KV delete failed: quota'); kvs.deletes++; m.delete(key); }
  };
  return kvs;
}

/* ---------- keys ---------- */
const tmp = mkdtempSync(join(tmpdir(), 'mc-worker-test-'));
const sh = (...a) => execFileSync('openssl', a, { stdio: ['ignore', 'pipe', 'ignore'] });
sh('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(tmp, 'st.key'), '-out', join(tmp, 'st.crt'), '-subj', '/CN=securetoken', '-days', '2');
sh('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(tmp, 'evil.key'), '-out', join(tmp, 'evil.crt'), '-subj', '/CN=evil', '-days', '2');
sh('genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048', '-out', join(tmp, 'sa.key'));
const saPub = sh('pkey', '-in', join(tmp, 'sa.key'), '-pubout').toString();
const pem = (f) => readFileSync(join(tmp, f), 'utf8');
const RS = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const der = (p, label) => Buffer.from(p.replace(new RegExp('-----(BEGIN|END) ' + label + '-----', 'g'), '').replace(/\s+/g, ''), 'base64');
const stKey = await crypto.subtle.importKey('pkcs8', der(pem('st.key'), 'PRIVATE KEY'), RS, false, ['sign']);
const evilKey = await crypto.subtle.importKey('pkcs8', der(pem('evil.key'), 'PRIVATE KEY'), RS, false, ['sign']);
const saPubKey = await crypto.subtle.importKey('spki', der(saPub, 'PUBLIC KEY'), RS, false, ['verify']);

const PROJECT = 'moment-cut-test';
const FAKEH = b64urlEncode(JSON.stringify({ alg: 'RS256', kid: 'provider' }));
async function jwt(payload, key, header) {
  const h = b64urlEncode(JSON.stringify(Object.assign({ alg: 'RS256', kid: 'k1', typ: 'JWT' }, header || {})));
  const p = b64urlEncode(JSON.stringify(payload));
  const s = await crypto.subtle.sign(RS, key, new TextEncoder().encode(h + '.' + p));
  return h + '.' + p + '.' + b64urlEncode(s);
}
const T = () => Math.floor(Date.now() / 1000);
const idToken = (uid, provider = 'anonymous', over = {}, key = stKey, header) => jwt(Object.assign({
  iss: 'https://securetoken.google.com/' + PROJECT, aud: PROJECT, auth_time: T() - 10, user_id: uid, sub: uid, iat: T() - 10, exp: T() + 3600,
  firebase: { identities: {}, sign_in_provider: provider }
}, over), key, header);

/* ---------- fake outside world ---------- */
const calls = [];
let kakaoUserId = 4242;
let turnStatus = 201;
let certFetches = 0;
const routes = {
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com': () => { certFetches++; return [200, { k1: pem('st.crt') }, { 'cache-control': 'public, max-age=19000' }]; },
  'https://rtc.live.cloudflare.com/v1/turn/keys/turnkey/credentials/generate-ice-servers': (init) => [turnStatus, { iceServers: [
    { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] },
    { urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turn:turn.cloudflare.com:53?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'], username: 'u1', credential: 'c1' }] }],
  'https://kauth.kakao.com/oauth/token': () => [200, { access_token: 'kakao-at', token_type: 'bearer' }],
  'https://kapi.kakao.com/v2/user/me': () => [200, { id: kakaoUserId, kakao_account: { profile: { nickname: '스펜서', profile_image_url: 'https://k.kakaocdn.net/p.jpg' } } }],
  'https://oauth2.googleapis.com/token': (init) => {
    const f = new URLSearchParams(init.body);
    if (f.get('grant_type') === 'urn:ietf:params:oauth:grant-type:jwt-bearer') return [200, { access_token: 'ya29.test', expires_in: 3599 }];
    return [200, { id_token: FAKEH + '.' + b64urlEncode(JSON.stringify({ aud: 'gclient.apps.googleusercontent.com', iss: 'https://accounts.google.com', sub: 'g1' })) + '.c2ln' }];
  },
  'https://identitytoolkit.googleapis.com/v1/accounts:delete': () => [200, { kind: 'identitytoolkit#DeleteAccountResponse' }],
  'https://kapi.kakao.com/v1/user/unlink': () => [200, { id: 1 }]
};
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  calls.push({ url: u, init });
  const r = routes[u.split('?')[0]];
  if (!r) throw new Error('unexpected fetch ' + u);
  const [status, body, headers] = r(init);
  return new Response(JSON.stringify(body), { status, headers: Object.assign({ 'content-type': 'application/json' }, headers || {}) });
};

/* ---------- deterministic randomness when asked ---------- */
const realGRV = crypto.getRandomValues.bind(crypto);
const u32queue = [];
crypto.getRandomValues = (a) => { if (a instanceof Uint32Array && a.length === 1 && u32queue.length) { a[0] = u32queue.shift(); return a; } return realGRV(a); };

/* ---------- env + request helpers ---------- */
const DB = makeD1();
const MSG = makeKV();
const env = {
  DB, MSG, FIREBASE_PROJECT_ID: PROJECT, FIREBASE_SA_EMAIL: 'firebase-adminsdk-x@' + PROJECT + '.iam.gserviceaccount.com',
  FIREBASE_SA_PRIVATE_KEY: pem('sa.key').replace(/\n/g, '\\n'),   // as pasted from the JSON file
  PUBLIC_BASE_URL: 'https://api.example.workers.dev', NATIVE_REDIRECT: 'momentcut://auth/callback', WEB_RETURN_URLS: 'https://shrlak.github.io/momentcut/',
  ALLOWED_ORIGINS: 'https://shrlak.github.io,capacitor://localhost', GOOGLE_CLIENT_ID: 'gclient.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'gsecret',
  APPLE_SERVICES_ID: 'com.shrlak.momentcut.web', KAKAO_REST_API_KEY: 'kakaorest', KAKAO_CLIENT_SECRET: 'kakaosecret', KAKAO_ADMIN_KEY: 'kakaoadmin',
  CF_TURN_KEY_ID: 'turnkey', CF_TURN_API_TOKEN: 'turntoken', STATE_SECRET: 'state-secret-0123456789abcdef0123456789', RATE_LIMIT_SALT: 'salt',
  REVENUECAT_WEBHOOK_SECRET: 'rc-secret-0123456789abcdef', ENFORCE_ENTITLEMENTS: 'false', TURN_TTL_SECONDS: '3600'
};
let ipN = 1;
const freshIp = () => '203.0.113.' + (ipN++);
async function call(name, body, { token, ip = '198.51.100.7', origin = 'https://shrlak.github.io', e = env } = {}) {
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': ip, Origin: origin };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await worker.fetch(new Request('https://api.example.workers.dev/v1/' + name, { method: 'POST', headers, body: JSON.stringify(body || {}) }), e);
  let j = null; try { j = await res.json(); } catch (err) { j = null; }
  return { status: res.status, j, res };
}
const get = (path, ip = '198.51.100.9') => worker.fetch(new Request('https://api.example.workers.dev' + path, { headers: { 'cf-connecting-ip': ip } }), env);

/* ================= ID token verification ================= */
{
  const t = await idToken('anonUser1');
  let r = await call('turn-credentials', {}, { token: t });
  ok(r.status === 200, 'valid ID token accepted (' + r.status + ' ' + JSON.stringify(r.j && r.j.error) + ')');
  const bad = [
    ['wrong aud', await idToken('x', 'anonymous', { aud: 'other' })],
    ['wrong iss', await idToken('x', 'anonymous', { iss: 'https://securetoken.google.com/other' })],
    ['expired', await idToken('x', 'anonymous', { exp: T() - 120 })],
    ['iat in future', await idToken('x', 'anonymous', { iat: T() + 600 })],
    ['auth_time in future', await idToken('x', 'anonymous', { auth_time: T() + 600 })],
    ['empty sub', await idToken('', 'anonymous', { sub: '' })],
    ['wrong key', await idToken('x', 'anonymous', {}, evilKey)],
    ['unknown kid', await idToken('x', 'anonymous', {}, stKey, { kid: 'nope' })],
    ['alg HS256', await idToken('x', 'anonymous', {}, stKey, { alg: 'HS256' })],
    ['garbage', 'abc.def.ghi'],
  ];
  // tampered payload with the original signature
  const parts = t.split('.');
  const p = JSON.parse(dec.decode(b64urlDecode(parts[1]))); p.sub = 'someoneElse';
  bad.push(['tampered payload', parts[0] + '.' + b64urlEncode(JSON.stringify(p)) + '.' + parts[2]]);
  const unsigned = b64urlEncode(JSON.stringify({ alg: 'none', kid: 'k1' })) + '.' + parts[1] + '.';
  bad.push(['alg none', unsigned]);
  for (const [name, tok] of bad) {
    r = await call('room-create', { action: 'create', kind: 'duo' }, { token: tok });
    ok(r.status === 401 && r.j.error === 'auth', 'ID token rejected: ' + name + ' (' + r.status + ')');
  }
  ok(certFetches <= 1 + 1, 'public keys cached (fetched ' + certFetches + 'x; one extra refetch for the unknown kid allowed)');
}

/* ================= TURN ================= */
{
  const tok = await idToken('turnUser');
  const r = await call('turn-credentials', {}, { token: tok, ip: freshIp() });
  const c = calls.filter((x) => x.url.includes('generate-ice-servers')).pop();
  ok(c.init.headers.Authorization === 'Bearer turntoken' && JSON.parse(c.init.body).ttl === 3600, 'TURN: Cloudflare called with key token + ttl');
  ok(!/turnUser/.test(c.init.body), 'TURN: customIdentifier does not leak the uid');
  const urls = r.j.iceServers.flatMap((s) => s.urls);
  ok(urls.length === 3 && !urls.some((u) => /:53(\?|$)/.test(u)) && r.j.iceServers[1].username === 'u1' && r.j.expiresAt > Date.now(), 'TURN: port-53 URLs dropped, creds passed through');
  const ip = freshIp();
  let last;
  for (let i = 0; i < 31; i++) last = await call('turn-credentials', {}, { token: tok, ip });
  ok(last.status === 429 && last.j.error === 'rate_limited' && last.j.retryAfter > 0 && last.res.headers.get('Retry-After'), 'TURN: 31st call in an hour → 429 + Retry-After (user limit 30/h)');
  const g = await call('turn-credentials', {}, { ip: freshIp() });
  ok(g.status === 200, 'TURN: guest call without token allowed (IP-limited)');
  turnStatus = 500;
  const f = await call('turn-credentials', {}, { token: await idToken('turnUser2'), ip: freshIp() });
  ok(f.status === 502 && f.j.error === 'server', 'TURN: Cloudflare failure → 502 server');
  turnStatus = 201;
  const noCfg = await call('turn-credentials', {}, { token: await idToken('turnUser3'), e: Object.assign({}, env, { CF_TURN_API_TOKEN: 'REPLACE_ME' }) });
  ok(noCfg.status === 503 && noCfg.j.error === 'not_configured', 'TURN: missing secret → 503 not_configured');
}

/* ================= rooms ================= */
{
  const host = await idToken('host1'), guest = await idToken('guest1');
  const r = await call('room-create', { action: 'create', kind: 'duo' }, { token: host });
  ok(r.status === 200 && /^\d{6}$/.test(r.j.code) && /^mc[0-9a-f]{32}$/.test(r.j.peerId) && r.j.roomId && r.j.expiresAt > Date.now(), 'room-create: 6-digit code + 128-bit peer id');
  const j = await call('room-join', { code: r.j.code, kind: 'duo' }, { token: guest });
  ok(j.status === 200 && j.j.peerId === r.j.peerId, 'room-join: code → peer id');
  const wrongKind = await call('room-join', { code: r.j.code, kind: 'gallery' }, { token: guest });
  ok(wrongKind.status === 404 && wrongKind.j.error === 'not_found', 'room-join: kind must match');
  const noTok = await call('room-create', { action: 'create', kind: 'duo' }, {});
  ok(noTok.status === 401, 'room-create: needs a token');
  // duo: at most 3 distinct guests
  const ip = freshIp();
  for (const u of ['g2', 'g3']) await call('room-join', { code: r.j.code, kind: 'duo' }, { token: await idToken(u), ip });
  const full = await call('room-join', { code: r.j.code, kind: 'duo' }, { token: await idToken('g4'), ip });
  ok(full.status === 409 && full.j.error === 'room_full', 'room-join: 4th distinct duo guest → room_full');
  const again = await call('room-join', { code: r.j.code, kind: 'duo' }, { token: guest, ip });
  ok(again.status === 200, 'room-join: a guest already in the room can rejoin');
  const hostJoin = await call('room-join', { code: r.j.code, kind: 'duo' }, { token: host, ip });
  ok(hostJoin.status === 200, 'room-join: host does not use a guest slot');
  // renew / close: host only
  const other = await call('room-create', { action: 'close', roomId: r.j.roomId }, { token: guest });
  ok(other.status === 404, 'room close by non-host → 404');
  const renew = await call('room-create', { action: 'renew', roomId: r.j.roomId }, { token: host });
  ok(renew.status === 200 && renew.j.expiresAt >= r.j.expiresAt, 'room renew by host');
  const close = await call('room-create', { action: 'close', roomId: r.j.roomId }, { token: host });
  ok(close.status === 200 && close.j.ok, 'room close by host');
  const gone = await call('room-join', { code: r.j.code, kind: 'duo' }, { token: guest, ip: freshIp() });
  ok(gone.status === 404, 'closed room cannot be joined');
  // brute force: 10 tries / 10 min / user, then 429 (counted before lookup)
  const bf = await idToken('bruteforcer');
  const bip = freshIp();
  let st = [];
  for (let i = 0; i < 11; i++) st.push((await call('room-join', { code: String(100000 + i), kind: 'gallery' }, { token: bf, ip: bip })).status);
  ok(st.slice(0, 10).every((s) => s === 404) && st[10] === 429, 'room-join: 11th guess by one user → 429');
  // fresh anonymous users per guess don't help: IP limit 60 / 10 min
  const ip2 = freshIp(); st = [];
  for (let i = 0; i < 61; i++) st.push((await call('room-join', { code: String(200000 + i), kind: 'gallery' }, { token: await idToken('anon' + i), ip: ip2 })).status);
  ok(st[59] === 404 && st[60] === 429, 'room-join: 61st guess from one IP with new users → 429');
  // guest without a token (IP-limited) can join a gallery
  const gal = await call('room-create', { action: 'create', kind: 'gallery' }, { token: host, ip: freshIp() });
  const tj = await call('room-join', { code: gal.j.code, kind: 'gallery' }, { ip: freshIp() });
  ok(tj.status === 200 && tj.j.peerId === gal.j.peerId, 'room-join: token-less guest joins a gallery');
  const tj2 = await worker.fetch(new Request('https://api.example.workers.dev/v1/room-join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: gal.j.code, kind: 'gallery' }) }), env);
  ok(tj2.status === 401, 'room-join: no token AND no IP → refused (never unlimited)');
  // one open room per host+kind
  const gal2 = await call('room-create', { action: 'create', kind: 'gallery' }, { token: host, ip: freshIp() });
  const old = await call('room-join', { code: gal.j.code, kind: 'gallery' }, { token: guest, ip: freshIp() });
  ok(gal2.status === 200 && old.status === 404, 'room-create: a new room closes the host\'s previous one of that kind');
  // code collision → retry with another code
  const A = 123456, B = 654321;
  u32queue.push(A);
  const c1 = await call('room-create', { action: 'create', kind: 'duo' }, { token: await idToken('collideA'), ip: freshIp() });
  u32queue.push(A, B);
  const c2 = await call('room-create', { action: 'create', kind: 'duo' }, { token: await idToken('collideB'), ip: freshIp() });
  ok(c1.j.code === '123456' && c2.status === 200 && c2.j.code === '654321', 'room-create: code collision with a live room → retried with a new code');
  // expired rooms free their code
  DB.raw.prepare('UPDATE rooms SET expires_at = ? WHERE code = ?').run(Date.now() - 1000, '123456');
  u32queue.push(A);
  const c3 = await call('room-create', { action: 'create', kind: 'duo' }, { token: await idToken('collideC'), ip: freshIp() });
  ok(c3.j.code === '123456', 'room-create: code of an expired room is reusable');
  // room-create rate limit 20/h/user
  const rl = await idToken('roomspammer'); const rip = freshIp(); let s20;
  for (let i = 0; i < 21; i++) s20 = await call('room-create', { action: 'create', kind: 'gallery' }, { token: rl, ip: rip });
  ok(s20.status === 429, 'room-create: 21st room in an hour → 429');
  const badKind = await call('room-create', { action: 'create', kind: 'party' }, { token: host });
  ok(badKind.status === 400 && badKind.j.error === 'bad_request', 'room-create: unknown kind → 400');
}

/* ================= entitlements + RevenueCat ================= */
{
  const enforced = Object.assign({}, env, { ENFORCE_ENTITLEMENTS: 'true' });
  const buyer = await idToken('buyer1');
  let r = await call('room-create', { action: 'create', kind: 'duo' }, { token: buyer, e: enforced });
  ok(r.status === 402 && r.j.error === 'entitlement_required', 'ENFORCE_ENTITLEMENTS=true: no entitlement → 402');
  const hook = (body, auth, e = env) => worker.fetch(new Request('https://api.example.workers.dev/v1/revenuecat-webhook', { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, auth ? { Authorization: auth } : {}), body: JSON.stringify(body) }), e);
  const ev = { event: { id: 'ev1', type: 'INITIAL_PURCHASE', app_user_id: 'buyer1', aliases: ['$RCAnonymousID:abc'], entitlement_ids: ['pro'], product_id: 'pro_monthly', expiration_at_ms: Date.now() + 30 * 86400000, store: 'APP_STORE', environment: 'SANDBOX' } };
  ok((await hook(ev, 'wrong-secret')).status === 401, 'RevenueCat: wrong secret → 401');
  ok((await hook(ev, null)).status === 401, 'RevenueCat: no Authorization → 401');
  ok((await hook(ev, 'short', Object.assign({}, env, { REVENUECAT_WEBHOOK_SECRET: 'short' }))).status === 401, 'RevenueCat: secret shorter than 16 chars refuses everything');
  ok((await hook({ event: { type: 'TEST' } }, 'Bearer ' + env.REVENUECAT_WEBHOOK_SECRET)).status === 200, 'RevenueCat: TEST event (Bearer form) → 200');
  const ok1 = await hook(ev, env.REVENUECAT_WEBHOOK_SECRET);
  ok(ok1.status === 200, 'RevenueCat: right secret → 200');
  const rows = DB.raw.prepare('SELECT * FROM entitlements').all();
  ok(rows.length === 1 && rows[0].user_id === 'buyer1' && rows[0].entitlement === 'pro', 'RevenueCat: entitlement stored for the Firebase uid only ($RCAnonymousID ignored)');
  const dup = await (await hook(ev, env.REVENUECAT_WEBHOOK_SECRET)).json();
  ok(dup.duplicate === true, 'RevenueCat: same event id → duplicate');
  r = await call('room-create', { action: 'create', kind: 'duo' }, { token: buyer, e: enforced, ip: freshIp() });
  ok(r.status === 200, 'ENFORCE_ENTITLEMENTS=true: with pro → room created');
  await hook({ event: { id: 'ev2', type: 'EXPIRATION', app_user_id: 'buyer1', entitlement_ids: ['pro'], product_id: 'pro_monthly', expiration_at_ms: Date.now() - 1000 } }, env.REVENUECAT_WEBHOOK_SECRET);
  r = await call('room-create', { action: 'create', kind: 'duo' }, { token: buyer, e: enforced, ip: freshIp() });
  ok(r.status === 402, 'ENFORCE_ENTITLEMENTS=true: after EXPIRATION → 402 again');
  await hook({ event: { id: 'ev3', type: 'NON_RENEWING_PURCHASE', app_user_id: 'buyer1', entitlement_ids: ['event'], product_id: 'event_pass_7d', purchased_at_ms: Date.now() } }, env.REVENUECAT_WEBHOOK_SECRET);
  const pass = DB.raw.prepare("SELECT expires_at FROM entitlements WHERE entitlement='event'").get();
  ok(Math.abs(pass.expires_at - (Date.now() + 7 * 86400000)) < 60000, 'RevenueCat: event pass expires 7 days after purchase');
  r = await call('room-create', { action: 'create', kind: 'gallery' }, { token: buyer, e: enforced, ip: freshIp() });
  ok(r.status === 200, 'ENFORCE_ENTITLEMENTS=true: event pass → room created');
  await hook({ event: { id: 'ev4', type: 'NON_RENEWING_PURCHASE', app_user_id: 'buyer1', entitlement_ids: ['pro'], product_id: 'pass_pro_7d', purchased_at_ms: Date.now() } }, env.REVENUECAT_WEBHOOK_SECRET);
  const proPass = DB.raw.prepare("SELECT expires_at FROM entitlements WHERE entitlement='pro'").get();
  ok(Math.abs(proPass.expires_at - (Date.now() + 7 * 86400000)) < 60000, 'RevenueCat: pass_pro_7d (new id) expires 7 days after purchase');
}

/* ================= OAuth broker ================= */
const verifierFor = () => b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
async function startLogin(provider, verifier, ret = 'native', web) {
  const q = new URLSearchParams({ provider, return: ret, challenge: await sha256B64url(verifier) });
  if (web) q.set('web', web);
  const res = await get('/auth/start?' + q, freshIp());
  return { res, loc: res.headers.get('location') ? new URL(res.headers.get('location')) : null };
}
async function finishGet(provider, params) {
  const res = await get('/auth/callback/' + provider + '?' + new URLSearchParams(params));
  return { res, loc: res.headers.get('location') };
}
const ticketOf = (loc) => new URL(loc.replace('momentcut://', 'https://momentcut.invalid/')).searchParams.get('ticket');
async function verifyCustomToken(tok) {
  const [h, p, s] = tok.split('.');
  const good = await crypto.subtle.verify(RS, saPubKey, b64urlDecode(s), new TextEncoder().encode(h + '.' + p));
  return { good, header: JSON.parse(dec.decode(b64urlDecode(h))), payload: JSON.parse(dec.decode(b64urlDecode(p))) };
}
{
  // Kakao, native, anonymous device → custom token for the SAME uid
  const v = verifierFor();
  const s = await startLogin('kakao', v);
  ok(s.res.status === 302 && s.loc.origin === 'https://kauth.kakao.com' && s.loc.searchParams.get('client_id') === 'kakaorest' &&
    s.loc.searchParams.get('redirect_uri') === 'https://api.example.workers.dev/auth/callback/kakao', 'Kakao start → kauth.kakao.com authorize with REST key + Worker callback');
  const state = s.loc.searchParams.get('state');
  const f = await finishGet('kakao', { code: 'kcode', state });
  ok(f.res.status === 302 && f.loc.startsWith('momentcut://auth/callback?ticket='), 'Kakao callback → momentcut://auth/callback?ticket=…');
  const tokCall = calls.filter((c) => c.url === 'https://kauth.kakao.com/oauth/token').pop();
  const tf = new URLSearchParams(tokCall.init.body);
  ok(tf.get('client_secret') === 'kakaosecret' && tf.get('code') === 'kcode' && tf.get('redirect_uri') === 'https://api.example.workers.dev/auth/callback/kakao', 'Kakao token exchange sends code + client_secret + same redirect_uri');
  const ticket = ticketOf(f.loc);
  const anonTok = await idToken('anonDeviceA');
  const rr = await call('auth-redeem', { ticket, verifier: v }, { token: anonTok, ip: freshIp() });
  ok(rr.status === 200 && rr.j.provider === 'kakao' && rr.j.displayName === '스펜서' && rr.j.linked === true, 'Kakao redeem: custom token + nickname, linked to the anonymous uid');
  const ct = await verifyCustomToken(rr.j.customToken);
  ok(ct.good && ct.header.alg === 'RS256', 'Kakao custom token: RS256 signature verifies with the service-account public key');
  ok(ct.payload.uid === 'anonDeviceA' && ct.payload.iss === env.FIREBASE_SA_EMAIL && ct.payload.sub === env.FIREBASE_SA_EMAIL && ct.payload.aud === CUSTOM_TOKEN_AUD &&
    ct.payload.exp - ct.payload.iat === 3600 && ct.payload.claims.mc_provider === 'kakao', 'Kakao custom token: claims per Firebase spec (iss=sub=SA, aud, exp=iat+3600, uid, claims)');
  const reuse = await call('auth-redeem', { ticket, verifier: v }, { token: anonTok, ip: freshIp() });
  ok(reuse.status === 404, 'ticket is single-use');
  // same Kakao account from another device → same uid (not linked to that device's anonymous uid)
  const v2 = verifierFor();
  const s2 = await startLogin('kakao', v2);
  const f2 = await finishGet('kakao', { code: 'k2', state: s2.loc.searchParams.get('state') });
  const rr2 = await call('auth-redeem', { ticket: ticketOf(f2.loc), verifier: v2 }, { token: await idToken('anonDeviceB'), ip: freshIp() });
  const ct2 = await verifyCustomToken(rr2.j.customToken);
  ok(ct2.payload.uid === 'anonDeviceA' && rr2.j.linked === false, 'Kakao: known Kakao account → its existing uid on any device');
  // new Kakao account without an anonymous caller → kakao_<id>
  kakaoUserId = 777;
  const v3 = verifierFor();
  const s3 = await startLogin('kakao', v3);
  const f3 = await finishGet('kakao', { code: 'k3', state: s3.loc.searchParams.get('state') });
  const rr3 = await call('auth-redeem', { ticket: ticketOf(f3.loc), verifier: v3 }, { ip: freshIp() });
  ok((await verifyCustomToken(rr3.j.customToken)).payload.uid === 'kakao_777', 'Kakao: new account, no session → uid kakao_<id>');
  // wrong verifier burns the ticket
  const v4 = verifierFor();
  const s4 = await startLogin('kakao', v4);
  const f4 = await finishGet('kakao', { code: 'k4', state: s4.loc.searchParams.get('state') });
  const t4 = ticketOf(f4.loc);
  const wrong = await call('auth-redeem', { ticket: t4, verifier: verifierFor() }, { ip: freshIp() });
  const after = await call('auth-redeem', { ticket: t4, verifier: v4 }, { ip: freshIp() });
  ok(wrong.status === 403 && after.status === 404, 'redeem: wrong verifier → 403, and the ticket is burned');
  // expired ticket
  const v5 = verifierFor();
  const s5 = await startLogin('kakao', v5);
  const f5 = await finishGet('kakao', { code: 'k5', state: s5.loc.searchParams.get('state') });
  DB.raw.prepare('UPDATE auth_tickets SET expires_at = ?').run(Date.now() - 1);
  const exp = await call('auth-redeem', { ticket: ticketOf(f5.loc), verifier: v5 }, { ip: freshIp() });
  ok(exp.status === 404, 'redeem: expired ticket → 404');
  // tampered / wrong-provider state
  const v6 = verifierFor();
  const s6 = await startLogin('kakao', v6);
  const st6 = s6.loc.searchParams.get('state');
  const tampered = st6.slice(0, -2) + (st6.endsWith('AA') ? 'BB' : 'AA');
  ok((await finishGet('kakao', { code: 'x', state: tampered })).res.status === 400, 'callback: tampered state → 400 page');
  ok((await finishGet('google', { code: 'x', state: st6 })).res.status === 400, 'callback: state for another provider → 400 page');
  const cancel = await finishGet('kakao', { error: 'access_denied', state: st6 });
  ok(cancel.loc === 'momentcut://auth/callback?error=cancelled', 'callback: user cancelled → momentcut://auth/callback?error=cancelled');
  // web return: allowed / not allowed
  const w = await startLogin('kakao', verifierFor(), 'web', 'https://shrlak.github.io/momentcut/?ed=xmas#x');
  ok(w.res.status === 302, 'start: web return to the app URL allowed (query/hash ignored)');
  const wf = await finishGet('kakao', { code: 'kw', state: w.loc.searchParams.get('state') });
  ok(/^https:\/\/shrlak\.github\.io\/momentcut\/\?mc_ticket=[A-Za-z0-9_-]{43}$/.test(wf.loc), 'web callback → app URL ?mc_ticket=…');
  const evil = await startLogin('kakao', verifierFor(), 'web', 'https://evil.example/xmas4cut/');
  ok(evil.res.status === 400, 'start: web return to another site → 400 (no open redirect)');
  const badCh = await get('/auth/start?provider=kakao&challenge=short');
  ok(badCh.status === 400, 'start: malformed challenge → 400');
  const disabled = await worker.fetch(new Request('https://api.example.workers.dev/auth/start?provider=google&challenge=' + 'a'.repeat(43), { headers: { 'cf-connecting-ip': freshIp() } }), Object.assign({}, env, { GOOGLE_CLIENT_SECRET: 'REPLACE_ME' }));
  ok(disabled.status === 503 && /준비 중/.test(await disabled.text()), 'start: unconfigured provider → 503 Korean page');
}
{
  // Google, native: PKCE verifier sent to Google matches the challenge sent at start
  const v = verifierFor();
  const s = await startLogin('google', v);
  ok(s.loc.origin === 'https://accounts.google.com' && s.loc.searchParams.get('code_challenge_method') === 'S256' && s.loc.searchParams.get('scope') === 'openid email profile', 'Google start → accounts.google.com with PKCE S256');
  const f = await finishGet('google', { code: 'gcode', state: s.loc.searchParams.get('state') });
  const tc = calls.filter((c) => c.url === 'https://oauth2.googleapis.com/token').pop();
  const tf = new URLSearchParams(tc.init.body);
  ok(await sha256B64url(tf.get('code_verifier')) === s.loc.searchParams.get('code_challenge') && tf.get('client_secret') === 'gsecret', 'Google: code_verifier matches code_challenge; client secret only server-side');
  const rr = await call('auth-redeem', { ticket: ticketOf(f.loc), verifier: v }, { ip: freshIp() });
  ok(rr.status === 200 && rr.j.provider === 'google' && rr.j.idToken.split('.').length === 3, 'Google redeem → Google id_token for signInWithCredential');
}
{
  // Apple, native: form_post with id_token whose nonce = sha256(rawNonce)
  const v = verifierFor();
  const s = await startLogin('apple', v);
  ok(s.loc.origin === 'https://appleid.apple.com' && s.loc.searchParams.get('response_mode') === 'form_post' && s.loc.searchParams.get('response_type') === 'code id_token', 'Apple start → form_post, code id_token');
  const nonce = s.loc.searchParams.get('nonce');
  const appleTok = FAKEH + '.' + b64urlEncode(JSON.stringify({ iss: 'https://appleid.apple.com', aud: 'com.shrlak.momentcut.web', nonce, sub: 'a1' })) + '.c2ln';
  const post = (tok) => worker.fetch(new Request('https://api.example.workers.dev/auth/callback/apple', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': freshIp() },
    body: new URLSearchParams({ state: s.loc.searchParams.get('state'), code: 'acode', id_token: tok, user: JSON.stringify({ name: { firstName: '하늘', lastName: '김' } }) }).toString() }), env);
  const res = await post(appleTok);
  const loc = res.headers.get('location');
  const rr = await call('auth-redeem', { ticket: ticketOf(loc), verifier: v }, { ip: freshIp() });
  ok(rr.status === 200 && rr.j.provider === 'apple' && rr.j.idToken === appleTok && await sha256Hex(rr.j.rawNonce) === nonce && rr.j.displayName === '김하늘', 'Apple redeem → id_token + raw nonce (sha256 matches) + name');
  const wrongNonce = FAKEH + '.' + b64urlEncode(JSON.stringify({ aud: 'com.shrlak.momentcut.web', nonce: 'x' })) + '.c2ln';
  const bad = await post(wrongNonce);
  ok(/error=bad_request/.test(bad.headers.get('location')), 'Apple: id_token with another nonce → error');
}


/* ================= 사진 속 메시지 (KV media + D1 record) ================= */
const webm = (n) => { const b = new Uint8Array(n); b.set([0x1a, 0x45, 0xdf, 0xa3]); for (let i = 4; i < n; i++) b[i] = i & 255; return b; };
const mp4 = (n) => { const b = new Uint8Array(n); b.set([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]); return b; };
const jpeg = (n) => { const b = new Uint8Array(n); b.set([0xff, 0xd8, 0xff, 0xe0]); for (let i = 4; i < n; i++) b[i] = (i * 7) & 255; return b; };
async function upload(bytes, { token, kind = 'voice', type = 'audio/webm', dur = 5000, ip = freshIp(), e = env, path = 'message-create' } = {}) {
  const headers = { 'content-type': type, 'cf-connecting-ip': ip, Origin: 'https://shrlak.github.io' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const qs = path === 'message-create' ? '?kind=' + kind + '&dur=' + dur : '';
  const res = await worker.fetch(new Request('https://api.example.workers.dev/v1/' + path + qs, { method: 'POST', headers, body: bytes }), e);
  let j = null; try { j = await res.json(); } catch (err) { j = null; }
  return { status: res.status, j, res };
}
const pget = (path, { ip = freshIp(), headers = {}, method = 'GET', e = env } = {}) =>
  worker.fetch(new Request('https://api.example.workers.dev' + path, { method, headers: Object.assign({ 'cf-connecting-ip': ip, Origin: 'https://shrlak.github.io' }, headers) }), e);
{
  const owner = await idToken('msgOwner'), other = await idToken('msgOther');
  // no KV binding → 503 not_configured, /health says messages:false
  const noKv = Object.assign({}, env); delete noKv.MSG;
  const nk = await upload(webm(4000), { token: owner, e: noKv });
  ok(nk.status === 503 && nk.j.error === 'not_configured', 'message: no KV binding → 503 not_configured');
  ok((await (await worker.fetch(new Request('https://api.example.workers.dev/health'), noKv)).json()).messages === false, '/health messages:false without KV');
  ok((await (await get('/health')).json()).messages === true, '/health messages:true with KV');
  // auth required
  const na = await upload(webm(4000), {});
  ok(na.status === 401, 'message-create: needs a Firebase ID token');
  // good upload
  const up = await upload(webm(5000), { token: owner, dur: 4200 });
  ok(up.status === 200 && /^[A-Za-z0-9_-]{22}$/.test(up.j.id) && up.j.kind === 'voice' && up.j.size === 5000 && up.j.mime === 'audio/webm', 'message-create: voice stored, 128-bit base64url id');
  const days = (up.j.expiresAt - up.j.createdAt) / 86400000;
  ok(Math.abs(days - 365) < 0.01 && MSG.lastPut.opts.expiration === Math.floor(up.j.expiresAt / 1000), 'message: expires after MSG_TTL_DAYS (default 365) in D1 and in KV');
  ok(MSG.map.has('m:' + up.j.id) && MSG.lastPut.opts.metadata.t === 'audio/webm', 'message: media in KV under m:<id>');
  const id = up.j.id;
  const ids = new Set(); for (let i = 0; i < 3; i++) { const u = await upload(webm(300), { token: await idToken('idmaker' + i) }); ids.add(u.j.id); }
  ok(ids.size === 3, 'message ids are unique');
  // type / content checks
  ok((await upload(webm(4000), { token: owner, type: 'audio/wav' })).status === 415, 'message-create: unknown type → 415');
  ok((await upload(webm(4000), { token: owner, type: 'video/webm', kind: 'voice' })).status === 415, 'message-create: video type for a voice message → 415');
  const fake = new Uint8Array(4000); fake.set([0x3c, 0x68, 0x74, 0x6d]);
  ok((await upload(fake, { token: owner })).j.error === 'bad_type', 'message-create: bytes that are not webm → 415 bad_type');
  ok((await upload(mp4(4000), { token: owner, type: 'audio/webm' })).status === 415, 'message-create: mp4 bytes labelled webm → 415');
  ok((await upload(mp4(4000), { token: owner, type: 'audio/mp4' })).status === 200, 'message-create: Safari audio/mp4 accepted');
  ok((await upload(webm(4000), { token: owner, kind: 'party' })).status === 400, 'message-create: unknown kind → 400');
  ok((await upload(webm(4000), { token: owner, dur: 61 * 1000 + 2500 })).status === 400, 'message-create: voice longer than 60 s → 400');
  ok((await upload(webm(4000), { token: owner, kind: 'video', type: 'video/webm', dur: 18000 })).status === 400, 'message-create: video longer than 15 s → 400');
  const big = await upload(webm(1024 * 1024 + 1), { token: owner });
  ok(big.status === 413 && big.j.error === 'too_large' && big.j.maxBytes === 1048576, 'message-create: voice over 1 MB → 413 too_large (+ maxBytes)');
  const vid = await upload(mp4(2 * 1024 * 1024), { token: owner, kind: 'video', type: 'video/mp4', dur: 14000 });
  ok(vid.status === 200 && vid.j.kind === 'video', 'message-create: 2 MB video letter accepted (cap 3 MB)');
  // public info / media / range
  const inf = await pget('/m/' + id + '/info');
  const ij = await inf.json();
  ok(inf.status === 200 && ij.kind === 'voice' && ij.durationMs === 4200 && ij.photo === false && !('owner_id' in ij) && !('size' in ij), 'GET /m/<id>/info: public meta, no owner');
  const md = await pget('/m/' + id);
  const mb = new Uint8Array(await md.arrayBuffer());
  ok(md.status === 200 && md.headers.get('content-type') === 'audio/webm' && mb.length === 5000 && mb[0] === 0x1a && md.headers.get('x-content-type-options') === 'nosniff' &&
    md.headers.get('access-control-allow-origin') === 'https://shrlak.github.io', 'GET /m/<id>: media with its type, nosniff, CORS for the app');
  const rg = await pget('/m/' + id, { headers: { Range: 'bytes=0-1' } });
  ok(rg.status === 206 && rg.headers.get('content-range') === 'bytes 0-1/5000' && (await rg.arrayBuffer()).byteLength === 2, 'GET /m/<id>: Range → 206 (Safari)');
  const rg2 = await pget('/m/' + id, { headers: { Range: 'bytes=4990-' } });
  ok(rg2.status === 206 && (await rg2.arrayBuffer()).byteLength === 10, 'GET /m/<id>: open-ended range');
  ok((await pget('/m/' + id, { headers: { Range: 'bytes=9000-9100' } })).status === 416, 'GET /m/<id>: range past the end → 416');
  ok((await pget('/m/' + 'A'.repeat(22) + '/info')).status === 404, 'GET unknown id → 404');
  ok((await pget('/m/short/info')).status === 404, 'GET malformed id → 404 (no route)');
  // photo
  const ph = await upload(jpeg(5000), { token: owner, type: 'image/jpeg', path: 'message-photo?id=' + id });
  ok(ph.status === 200 && ph.j.photo === true, 'message-photo: owner adds a JPEG');
  const pg = await pget('/m/' + id + '/photo');
  const pb = new Uint8Array(await pg.arrayBuffer());
  ok(pg.status === 200 && pg.headers.get('content-type') === 'image/jpeg' && pb.length === 5000 && pb[1] === 0xd8 && pb[100] === (700 & 255), 'GET /m/<id>/photo: same bytes back');
  ok((await (await pget('/m/' + id + '/info')).json()).photo === true, 'info: photo:true');
  ok((await upload(jpeg(5000), { token: other, type: 'image/jpeg', path: 'message-photo?id=' + id })).status === 404, 'message-photo: not the owner → 404');
  ok((await upload(webm(5000), { token: owner, type: 'image/jpeg', path: 'message-photo?id=' + id })).status === 415, 'message-photo: non-JPEG bytes → 415');
  ok((await upload(jpeg(161 * 1024), { token: owner, type: 'image/jpeg', path: 'message-photo?id=' + id })).status === 413, 'message-photo: over 160 KB → 413');
  const rm = await upload(new Uint8Array(0), { token: owner, type: 'image/jpeg', path: 'message-photo?id=' + id });
  ok(rm.status === 200 && rm.j.photo === false && (await pget('/m/' + id + '/photo')).status === 404, 'message-photo: empty body removes the photo');
  // list
  const ls = await call('message-list', {}, { token: owner, ip: freshIp() });
  ok(ls.status === 200 && ls.j.messages.length === 3 && ls.j.messages.every((x) => x.id && x.kind) && ls.j.limits.voiceSec === 60 && ls.j.limits.ttlDays === 365, 'message-list: owner sees own messages + limits');
  ok((await call('message-list', {}, { token: other, ip: freshIp() })).j.messages.length === 0, 'message-list: others see none');
  // delete
  ok((await call('message-delete', { id }, { token: other, ip: freshIp() })).status === 404, 'message-delete: not the owner → 404');
  const d = await call('message-delete', { id }, { token: owner, ip: freshIp() });
  ok(d.status === 200 && !MSG.map.has('m:' + id) && (await pget('/m/' + id)).status === 404 && (await pget('/m/' + id + '/info')).status === 404, 'message-delete: KV value and row gone, links 404');
  // failed KV delete → row gone at once (not served), key queued, cron retries
  const u2 = await upload(webm(600), { token: owner });
  MSG.failDelete = true;
  await call('message-delete', { id: u2.j.id }, { token: owner, ip: freshIp() });
  ok(MSG.map.has('m:' + u2.j.id) && (await pget('/m/' + u2.j.id)).status === 404 && DB.raw.prepare('SELECT COUNT(*) AS n FROM kv_purge').get().n === 1, 'KV delete failure: not served any more, queued in kv_purge');
  MSG.failDelete = false;
  await cleanup(env);
  ok(!MSG.map.has('m:' + u2.j.id) && DB.raw.prepare('SELECT COUNT(*) AS n FROM kv_purge').get().n === 0, 'cron: queued KV deletes retried');
  // KV put failure → 503, no row
  MSG.failPut = true;
  const pf = await upload(webm(600), { token: await idToken('putfail') });
  MSG.failPut = false;
  ok(pf.status === 503 && DB.raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE owner_id = 'putfail'").get().n === 0, 'KV put failure → 503, nothing recorded');
  // per-user daily limit (10/day)
  const spam = await idToken('msgSpammer'); const sip = freshIp(); const st = [];
  for (let i = 0; i < 11; i++) st.push((await upload(webm(300), { token: spam, ip: sip })).status);
  ok(st.slice(0, 10).every((x) => x === 200) && st[10] === 429, 'message-create: 11th upload by one user in a day → 429');
  // per-IP daily limit with fresh anonymous users (30/day)
  const ip3 = freshIp(); const st2 = [];
  for (let i = 0; i < 31; i++) st2.push((await upload(webm(300), { token: await idToken('ipuser' + i), ip: ip3 })).status);
  ok(st2[29] === 200 && st2[30] === 429, 'message-create: 31st upload from one IP with new users → 429');
  // live messages per user
  const small = Object.assign({}, env, { MSG_MAX_PER_USER: '2' });
  const lp = await idToken('fewer');
  const l1 = [];
  for (let i = 0; i < 3; i++) l1.push(await upload(webm(300), { token: lp, e: small }));
  ok(l1[1].status === 200 && l1[2].status === 409 && l1[2].j.error === 'too_many', 'message-create: over MSG_MAX_PER_USER live messages → 409 too_many');
  // running totals match the rows
  const tot = () => DB.raw.prepare('SELECT bytes, photo_bytes FROM msg_usage').get();
  const sum = () => DB.raw.prepare('SELECT COALESCE(SUM(size),0) AS b, COALESCE(SUM(photo_size),0) AS p FROM messages').get();
  ok(tot().bytes === sum().b && tot().photo_bytes === sum().p, 'msg_usage running totals = sum of rows (' + tot().bytes + ' bytes)');
  const pu = await upload(webm(800), { token: await idToken('photoUser') });
  await upload(jpeg(3000), { token: await idToken('photoUser'), type: 'image/jpeg', path: 'message-photo?id=' + pu.j.id });
  await upload(jpeg(2000), { token: await idToken('photoUser'), type: 'image/jpeg', path: 'message-photo?id=' + pu.j.id });
  ok(tot().photo_bytes === sum().p && sum().p >= 2000, 'photo replaced: totals follow (' + tot().photo_bytes + ')');
  await call('message-delete', { id: pu.j.id }, { token: await idToken('photoUser'), ip: freshIp() });
  ok(tot().bytes === sum().b && tot().photo_bytes === sum().p, 'after delete: totals follow');
  DB.raw.prepare('UPDATE msg_usage SET bytes = 12345678, photo_bytes = 99').run();
  await cleanup(env);
  ok(tot().bytes === sum().b && tot().photo_bytes === sum().p, 'cron recomputes the totals');
  const pcap = Object.assign({}, env, { MSG_PHOTO_STORAGE_CAP_MB: '0' });
  const pu2 = await upload(webm(800), { token: await idToken('photoUser2') });
  const pc = await upload(jpeg(3000), { token: await idToken('photoUser2'), type: 'image/jpeg', path: 'message-photo?id=' + pu2.j.id, e: pcap });
  ok(pc.status === 507 && pc.j.error === 'storage_full', 'photo storage cap → 507');
  // storage cap
  const full = Object.assign({}, env, { MSG_STORAGE_CAP_MB: '2' });
  const sf = await upload(mp4(1024 * 1024), { token: await idToken('storage1'), kind: 'video', type: 'video/mp4', dur: 5000, e: full });
  ok(sf.status === 507 && sf.j.error === 'storage_full', 'message-create: storage cap reached → 507 storage_full');
  // whole-service daily cap
  const used = DB.raw.prepare("SELECT hits FROM rate_limits WHERE bucket = 'msgDay'").get().hits;
  const capped = Object.assign({}, env, { MSG_DAILY_CAP: String(used) });
  const dc = await upload(webm(300), { token: await idToken('dailycap'), e: capped });
  ok(dc.status === 429 && dc.j.error === 'daily_cap' && dc.j.retryAfter > 0, 'message-create: whole-service daily cap → 429 daily_cap');
  // expiry: rows past expires_at are not served and are removed by cron
  const ex = await upload(webm(300), { token: await idToken('expirer') });
  DB.raw.prepare('UPDATE messages SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, ex.j.id);
  ok((await pget('/m/' + ex.j.id + '/info')).status === 404, 'expired message → 404');
  await cleanup(env);
  ok(DB.raw.prepare('SELECT COUNT(*) AS n FROM messages WHERE id = ?').get(ex.j.id).n === 0, 'cron: expired rows removed');
  // public read limit per IP
  const vip = freshIp(); let last;
  const keep = (await upload(webm(300), { token: await idToken('viewed') })).j.id;
  for (let i = 0; i < 301; i++) last = await pget('/m/' + keep + '/info', { ip: vip });
  ok(last.status === 429, 'GET /m/<id>/info: 301st view from one IP in 10 min → 429');
  ok((await pget('/m/' + keep, { method: 'POST' })).status === 405, 'POST to /m/<id> → 405');
  const pre = await pget('/v1/message-create', { method: 'OPTIONS', headers: { 'Access-Control-Request-Headers': 'content-type,authorization' } });
  ok(pre.status === 204 && pre.headers.get('access-control-allow-origin') === 'https://shrlak.github.io', 'CORS preflight for message-create');
  // the Kakao user deleted below owns one message
  const mine = await upload(webm(300), { token: await idToken('anonDeviceA', 'custom') });
  ok(mine.status === 200, 'message for the account that is deleted next');
  globalThis.__msgForDeleted = mine.j.id;
}

/* ================= account deletion ================= */
{
  const tok = await idToken('anonDeviceA', 'custom');      // the Kakao user from above
  DB.raw.prepare("INSERT INTO entitlements (user_id, entitlement, expires_at, updated_at) VALUES ('anonDeviceA','pro',NULL,0)").run();
  const no = await call('delete-account', {}, { token: tok });
  ok(no.status === 400, 'delete-account: needs confirm:DELETE');
  _resetAccessCache();
  const r = await call('delete-account', { confirm: 'DELETE' }, { token: tok, ip: freshIp() });
  ok(r.status === 200 && r.j.ok, 'delete-account → ok');
  const tokCall = calls.filter((c) => c.url === 'https://oauth2.googleapis.com/token' && /jwt-bearer/.test(c.init.body)).pop();
  const assertion = new URLSearchParams(tokCall.init.body).get('assertion');
  const a = await verifyCustomToken(assertion);
  ok(a.good && a.payload.iss === env.FIREBASE_SA_EMAIL && a.payload.aud === 'https://oauth2.googleapis.com/token' && a.payload.scope === 'https://www.googleapis.com/auth/identitytoolkit', 'delete: service-account JWT bearer assertion signed and scoped to identitytoolkit');
  const del = calls.filter((c) => c.url === 'https://identitytoolkit.googleapis.com/v1/accounts:delete').pop();
  ok(del.init.headers.Authorization === 'Bearer ya29.test' && JSON.parse(del.init.body).localId === 'anonDeviceA' && JSON.parse(del.init.body).targetProjectId === PROJECT, 'delete: Identity Toolkit accounts:delete with localId + targetProjectId');
  const unl = calls.filter((c) => c.url === 'https://kapi.kakao.com/v1/user/unlink').pop();
  ok(unl && unl.init.headers.Authorization === 'KakaoAK kakaoadmin' && /target_id=4242/.test(unl.init.body), 'delete: Kakao consent withdrawn with the admin key');
  const left = ['entitlements WHERE user_id', 'kakao_users WHERE uid', 'rooms WHERE host_id'].map((q) => DB.raw.prepare('SELECT COUNT(*) AS n FROM ' + q + " = 'anonDeviceA'").get().n);
  ok(left.every((n) => n === 0), 'delete: rows removed (entitlements, kakao mapping, rooms)');
  ok(DB.raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE owner_id = 'anonDeviceA'").get().n === 0 && !MSG.map.has('m:' + globalThis.__msgForDeleted), 'delete: voice/video messages removed from D1 and KV');
  const afterTok = await call('turn-credentials', {}, { token: tok, ip: freshIp() });
  ok(afterTok.status === 401, 'delete: the still-valid ID token of the deleted user is refused');
}

/* ================= CORS, health, cleanup ================= */
{
  const pre = await worker.fetch(new Request('https://api.example.workers.dev/v1/turn-credentials', { method: 'OPTIONS', headers: { Origin: 'capacitor://localhost' } }), env);
  ok(pre.status === 204 && pre.headers.get('Access-Control-Allow-Origin') === 'capacitor://localhost', 'CORS: iOS app origin allowed');
  const r = await call('turn-credentials', {}, { token: await idToken('corsUser'), origin: 'https://evil.example', ip: freshIp() });
  ok(!r.res.headers.get('Access-Control-Allow-Origin'), 'CORS: other origins get no Allow-Origin');
  const h = await (await get('/health')).json();
  ok(h.ok && h.providers.join() === 'google,apple,kakao' && h.turn === true && h.enforce === false && !JSON.stringify(h).includes('secret'), '/health shows only booleans');
  const nf = await call('nope', {}, {});
  ok(nf.status === 404, 'unknown route → 404');
  const big = await call('room-join', { code: '1'.repeat(20000), kind: 'duo' }, { token: await idToken('big'), ip: freshIp() });
  ok(big.status === 413, 'body over 16 KB → 413');
  DB.raw.prepare('UPDATE rate_limits SET window_start = 0').run();
  await cleanup(env);
  ok(DB.raw.prepare('SELECT COUNT(*) AS n FROM rate_limits').get().n === 0, 'cleanup: old counters removed');
}

console.log(fails ? `\n${fails} FAILED, ${passes} passed` : `\nall ${passes} worker tests passed`);
process.exit(fails ? 1 : 0);

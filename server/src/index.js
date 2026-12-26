// Moment Cut API — one Cloudflare Worker (free plan) + D1.
//
//   POST /v1/turn-credentials   {}                                   → { iceServers, ttl, expiresAt }
//   POST /v1/room-create        { action:'create', kind }            → { roomId, kind, code, peerId, expiresAt }
//                               { action:'renew'|'close', roomId }   → { roomId, expiresAt } | { ok }
//   POST /v1/room-join          { code, kind }                       → { peerId, kind, expiresAt }
//   POST /v1/auth-redeem        { ticket, verifier }                 → Google/Apple id token or a Kakao custom token
//   POST /v1/delete-account     { confirm:'DELETE' }                 → { ok }
//   POST /v1/revenuecat-webhook (RevenueCat, Authorization: <REVENUECAT_WEBHOOK_SECRET>)
//   GET  /auth/start, GET|POST /auth/callback/<google|apple|kakao>   (OAuth broker, see oauth.js)
//   POST /v1/message-create|message-photo|message-delete|message-list, GET /m/<id>[/info|/photo]  (see message.js)
//   POST /v1/album-create|album-upload|album-view|album-mine|album-delete, GET /album/<id>/<photo>.jpg  (공유 앨범, see album.js)
//   POST /v1/profile-get|profile-update|profile-photo                                       (내 계정, see account.js)
//   POST /v1/wallet-get|wallet-packages|wallet-topup|wallet-confirm|wallet-refund|wallet-sync-store, POST /hooks/stripe
//                                                                                           (크레딧, TEST MODE, see wallet.js)
//   POST /v1/market-list|market-item|market-upload|market-delete|market-buy|market-download|market-like|market-review|
//        market-report|market-sales|market-admin, GET /market/<id>/thumb.jpg                (프레임 마켓, see market.js)
//   POST /v1/relay-create|relay-cut|relay-view|relay-mine|relay-manage, GET /relay/<id>/<cut>.jpg  (릴레이 네컷, see relay.js)
//   POST /v1/gift-create|gift-view|gift-mine|gift-delete, GET /gift/<id>.jpg                (선물 링크, see gift.js)
//   GET  /health
// Every /v1 call except the webhook carries "Authorization: Bearer <Firebase ID token>" (anonymous sessions too).
// turn-credentials and room-join also accept calls WITHOUT a token (event guests whose anonymous sign-up was refused
// by Firebase's 100-accounts-per-IP-per-hour limit); those are limited per IP only.
import { HttpError, corsHeaders, envFlag, errorResponse, html, isSet, json, log, now, randomCode, randomPeerId, randomUuid, readJson, requireEnv, sha256Hex } from './util.js';
import { hit, ipSubject, limitBy } from './limits.js';
import { verifyFirebaseIdToken, googleAccessToken } from './jwt.js';
import { handleWebhook, isEntitled } from './revenuecat.js';
import * as oauth from './oauth.js';
import * as messages from './message.js';
import * as album from './album.js';
import * as account from './account.js';
import * as wallet from './wallet.js';
import * as market from './market.js';
import * as relay from './relay.js';
import * as gift from './gift.js';

// Feature route modules. Each may export (all optional):
//   routes   { '<name>': { fn(req, env, body, who), auth: 'required'|'optional', raw?: true } }  → POST /v1/<name>
//            (raw: the handler reads the request body itself; body is null)
//   http     [ { methods: ['GET', …], match: RegExp, fn(req, env, match) → Response } ]  (public, non-/v1 paths)
//   health(env)        → object merged into /health (booleans only)
//   cleanup(env)       → daily cron housekeeping
//   deleteUser(env, uid) → called by delete-account before our own rows are removed
// To add one: import it above and append it to EXTRA_MODULES (order = deleteUser order; account → wallet → market
// keep their pseudonyms consistent, so keep them together and in this order).
const CORE_MODULES = [messages, album, account, wallet, market];
const EXTRA_MODULES = [relay, gift];
const MODULES = [...CORE_MODULES, ...EXTRA_MODULES];

// Fixed-window limits [max, window seconds].
export const LIMITS = {
  turn: { user: [30, 3600], ip: [300, 3600] },
  roomCreate: { user: [20, 3600], ip: [120, 3600] },
  roomJoin: { user: [10, 600], ip: [60, 600] },          // 6-digit codes: brute force needs ~10^6 tries
  redeem: { ip: [60, 600] },
  authStart: { ip: [60, 600] },
  deleteAccount: { user: [5, 3600] }
};
const ROOM_TTL = 2 * 3600 * 1000;
const ROOM_MAX_LIFE = 24 * 3600 * 1000;
const MAX_GUESTS = { duo: 3, gallery: null, remote: 1 };   // remote = 📱 폰으로 셔터 (one phone per camera)
const FREE_KINDS = new Set(['remote']);                      // never behind the paid entitlement

/* ---------- rate limits (D1 fixed windows, see limits.js) ---------- */
export { hit };
const limit = (req, env, name, caller) => limitBy(req, env, name, caller, LIMITS[name]);

/* ---------- caller ---------- */
async function caller(req, env, required) {
  const m = (req.headers.get('Authorization') || '').match(/^Bearer\s+(\S+)$/i);
  if (!m) { if (required) throw new HttpError(401, 'auth', 'sign-in required'); return null; }
  const c = await verifyFirebaseIdToken(m[1], env);
  const gone = await env.DB.prepare('SELECT 1 AS x FROM deleted_users WHERE uid = ?').bind(c.uid).first();
  if (gone) throw new HttpError(401, 'auth', 'account deleted');
  return c;
}

/* ---------- TURN ---------- */
async function turnCredentials(req, env, body, who) {
  requireEnv(env, 'CF_TURN_KEY_ID', 'CF_TURN_API_TOKEN');
  await limit(req, env, 'turn', who);
  const ttl = Math.min(Math.max(Number(env.TURN_TTL_SECONDS) || 3600, 600), 86400);
  const res = await fetch('https://rtc.live.cloudflare.com/v1/turn/keys/' + encodeURIComponent(env.CF_TURN_KEY_ID) + '/credentials/generate-ice-servers', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.CF_TURN_API_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl, customIdentifier: who ? 'u' + (await sha256Hex(who.uid)).slice(0, 20) : 'guest' })
  });
  if (!res.ok) { log('turn', 'cloudflare error', { status: res.status }); throw new HttpError(502, 'server', 'turn provider ' + res.status); }
  const j = await res.json();
  const list = (Array.isArray(j.iceServers) ? j.iceServers : j.iceServers ? [j.iceServers] : []).map((s) => {
    const urls = (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => typeof u === 'string' && !/:53(\?|$)/.test(u));
    return urls.length ? Object.assign({ urls }, s.username ? { username: s.username } : {}, s.credential ? { credential: s.credential } : {}) : null;
  }).filter(Boolean);
  if (!list.length) throw new HttpError(502, 'server', 'empty iceServers');
  return { iceServers: list, ttl, expiresAt: now() + ttl * 1000 };
}

/* ---------- rooms ---------- */
async function roomCreate(req, env, body, who) {
  const action = String(body.action || 'create');
  if (action === 'renew' || action === 'close') {
    const roomId = String(body.roomId || '');
    if (!/^[0-9a-f-]{36}$/i.test(roomId)) throw new HttpError(400, 'bad_request', 'roomId');
    const t = now();
    if (action === 'close') {
      const r = await env.DB.prepare('UPDATE rooms SET closed_at = ? WHERE id = ? AND host_id = ? AND closed_at IS NULL RETURNING id').bind(t, roomId, who.uid).first();
      if (!r) throw new HttpError(404, 'not_found', 'room not found or not yours');
      return { ok: true };
    }
    const r = await env.DB.prepare(`UPDATE rooms SET expires_at = MIN(created_at + ?, ? + ?) WHERE id = ? AND host_id = ? AND closed_at IS NULL AND expires_at > ?
      RETURNING expires_at`).bind(ROOM_MAX_LIFE, t, ROOM_TTL, roomId, who.uid, t).first();
    if (!r) throw new HttpError(404, 'not_found', 'room not found or not yours');
    return { roomId, expiresAt: r.expires_at };
  }
  if (action !== 'create') throw new HttpError(400, 'bad_request', 'action');
  const kind = String(body.kind || '');
  if (!(kind in MAX_GUESTS)) throw new HttpError(400, 'bad_request', 'kind');
  await limit(req, env, 'roomCreate', who);
  // One flag turns paid enforcement on (wrangler.toml [vars] ENFORCE_ENTITLEMENTS = "true").
  if (envFlag(env.ENFORCE_ENTITLEMENTS) && !FREE_KINDS.has(kind) && !(await isEntitled(env, who.uid))) {
    throw new HttpError(402, 'entitlement_required', 'an active Moment Cut premium entitlement is required');
  }
  const t = now();
  await env.DB.batch([
    env.DB.prepare('UPDATE rooms SET closed_at = ? WHERE closed_at IS NULL AND expires_at < ?').bind(t, t),             // free expired codes
    env.DB.prepare('UPDATE rooms SET closed_at = ? WHERE closed_at IS NULL AND host_id = ? AND kind = ?').bind(t, who.uid, kind) // one open room per host+kind
  ]);
  for (let i = 0; i < 8; i++) {
    const id = randomUuid(), code = randomCode(), peerId = randomPeerId();
    try {
      await env.DB.prepare('INSERT INTO rooms (id, kind, code, peer_id, host_id, max_guests, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, kind, code, peerId, who.uid, MAX_GUESTS[kind], t, t + ROOM_TTL).run();
      return { roomId: id, kind, code, peerId, expiresAt: t + ROOM_TTL };
    } catch (e) {
      if (!/UNIQUE|constraint/i.test(String(e && e.message))) throw e;    // code in use by another live room → retry
    }
  }
  log('room-create', 'no free code after retries');
  throw new HttpError(503, 'server', 'try again');
}

async function roomJoin(req, env, body, who) {
  const code = String(body.code || '').replace(/\D/g, '');
  const kind = String(body.kind || '');
  if (code.length !== 6 || !(kind in MAX_GUESTS)) throw new HttpError(400, 'bad_request', 'code/kind');
  await limit(req, env, 'roomJoin', who);     // counted BEFORE the lookup, so wrong guesses use up the budget
  const t = now();
  const room = await env.DB.prepare('SELECT id, peer_id, host_id, max_guests, expires_at FROM rooms WHERE code = ? AND kind = ? AND closed_at IS NULL AND expires_at > ? LIMIT 1')
    .bind(code, kind, t).first();
  if (!room) throw new HttpError(404, 'not_found', 'room not found');
  const guest = who ? 'u:' + who.uid : await ipSubject(req, env) || 'ip:unknown';
  if (!who || room.host_id !== who.uid) {
    if (room.max_guests != null) {
      const seen = await env.DB.prepare('SELECT 1 AS x FROM room_guests WHERE room_id = ? AND guest = ?').bind(room.id, guest).first();
      if (!seen) {
        const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM room_guests WHERE room_id = ?').bind(room.id).first();
        if (n && n.n >= room.max_guests) throw new HttpError(409, 'room_full', 'room is full');
      }
    }
    await env.DB.prepare('INSERT INTO room_guests (room_id, guest, joined_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').bind(room.id, guest, t).run();
  }
  return { peerId: room.peer_id, kind, expiresAt: room.expires_at };
}

/* ---------- account deletion (App Store 5.1.1(v)) ---------- */
async function deleteAccount(req, env, body, who) {
  if (body.confirm !== 'DELETE') throw new HttpError(400, 'bad_request', 'confirm');
  requireEnv(env, 'FIREBASE_SA_EMAIL', 'FIREBASE_SA_PRIVATE_KEY');
  await limit(req, env, 'deleteAccount', who);
  const uid = who.uid;
  // 1) Firebase Auth user (Identity Toolkit accounts:delete with the service account; needs firebaseauth.users.delete).
  const token = await googleAccessToken(env);
  const res = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:delete', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ localId: uid, targetProjectId: env.FIREBASE_PROJECT_ID })
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    const msg = String((j.error && j.error.message) || '');
    if (!/USER_NOT_FOUND/.test(msg)) { log('delete-account', 'firebase delete failed', { status: res.status, msg }); throw new HttpError(502, 'server', 'delete failed'); }
  }
  // 2) Kakao: withdraw consent (optional, needs the app's Admin key).
  const kakao = await env.DB.prepare('SELECT kakao_id FROM kakao_users WHERE uid = ?').bind(uid).first();
  if (kakao && isSet(env.KAKAO_ADMIN_KEY)) {
    try {
      const r = await fetch('https://kapi.kakao.com/v1/user/unlink', { method: 'POST', headers: { Authorization: 'KakaoAK ' + env.KAKAO_ADMIN_KEY, 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' }, body: new URLSearchParams({ target_id_type: 'user_id', target_id: kakao.kakao_id }).toString() });
      if (!r.ok) log('delete-account', 'kakao unlink failed', { status: r.status });
    } catch (e) { log('delete-account', 'kakao unlink error', { error: String(e) }); }
  }
  // 3) RevenueCat customer record (optional).
  if (isSet(env.REVENUECAT_SECRET_API_KEY)) {
    try {
      const r = await fetch('https://api.revenuecat.com/v1/subscribers/' + encodeURIComponent(uid), { method: 'DELETE', headers: { Authorization: 'Bearer ' + env.REVENUECAT_SECRET_API_KEY } });
      if (!r.ok && r.status !== 404) log('delete-account', 'revenuecat delete failed', { status: r.status });
    } catch (e) { log('delete-account', 'revenuecat delete error', { error: String(e) }); }
  }
  // 4) Feature modules (voice/video messages, …): stored media and their rows.
  for (const mod of MODULES) if (typeof mod.deleteUser === 'function') await mod.deleteUser(env, uid);
  // 5) Our rows. deleted_users makes the user's still-valid ID token (≤ 1 h) useless from now on.
  const t = now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM room_guests WHERE guest = ?').bind('u:' + uid),
    env.DB.prepare('DELETE FROM rooms WHERE host_id = ?').bind(uid),
    env.DB.prepare('DELETE FROM entitlements WHERE user_id = ?').bind(uid),
    env.DB.prepare('DELETE FROM kakao_users WHERE uid = ?').bind(uid),
    env.DB.prepare('DELETE FROM rate_limits WHERE subject = ?').bind('u:' + uid),
    env.DB.prepare('INSERT INTO deleted_users (uid, deleted_at) VALUES (?, ?) ON CONFLICT (uid) DO UPDATE SET deleted_at = excluded.deleted_at').bind(uid, t)
  ]);
  log('delete-account', 'deleted', { provider: who.provider });
  return { ok: true };
}

/* ---------- housekeeping (cron, daily) ---------- */
export async function cleanup(env) {
  const t = now();
  await env.DB.batch([
    env.DB.prepare('UPDATE rooms SET closed_at = ? WHERE closed_at IS NULL AND expires_at < ?').bind(t, t),
    env.DB.prepare('DELETE FROM room_guests WHERE room_id IN (SELECT id FROM rooms WHERE closed_at < ?)').bind(t - 86400000),
    env.DB.prepare('DELETE FROM rooms WHERE closed_at < ?').bind(t - 86400000),
    env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(Math.floor(t / 1000) - 86400),
    env.DB.prepare('DELETE FROM auth_tickets WHERE expires_at < ?').bind(t),
    env.DB.prepare('DELETE FROM revenuecat_events WHERE received_at < ?').bind(t - 30 * 86400000),
    env.DB.prepare('DELETE FROM deleted_users WHERE deleted_at < ?').bind(t - 2 * 86400000)
  ]);
  for (const mod of MODULES) {
    if (typeof mod.cleanup !== 'function') continue;
    try { await mod.cleanup(env); } catch (e) { log('cleanup', 'module cleanup failed', { error: String(e && e.message || e) }); }
  }
}

/* ---------- router ---------- */
const ROUTES = Object.assign({
  'turn-credentials': { fn: turnCredentials, auth: 'optional' },
  'room-create': { fn: roomCreate, auth: 'required' },
  'room-join': { fn: roomJoin, auth: 'optional' },
  'delete-account': { fn: deleteAccount, auth: 'required' },
  'auth-redeem': { fn: async (req, env, body, who) => { await limit(req, env, 'redeem', null); return oauth.redeem(env, body, who); }, auth: 'optional' }
}, ...MODULES.map((mod) => mod.routes || {}));
const HTTP = MODULES.flatMap((mod) => mod.http || []);

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (path === '/health') {
        const extra = Object.assign({}, ...MODULES.map((mod) => (typeof mod.health === 'function' ? mod.health(env) : {})));
        return json(req, env, 200, Object.assign({ ok: true, providers: oauth.PROVIDERS.filter((p) => oauth.providerEnabled(env, p)), turn: isSet(env.CF_TURN_KEY_ID), enforce: envFlag(env.ENFORCE_ENTITLEMENTS) }, extra));
      }
      for (const r of HTTP) {
        const hm = r.match.exec(path);
        if (!hm) continue;
        if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(req, env) });
        if (!r.methods.includes(req.method)) throw new HttpError(405, 'method_not_allowed');
        return await r.fn(req, env, hm);
      }
      if (path === '/auth/start' && req.method === 'GET') {
        try {
          const s = await ipSubject(req, env);
          if (s) await hit(env, 'authStart-ip', s, LIMITS.authStart.ip);
          return await oauth.start(req, env);
        }
        catch (e) {
          if (!(e instanceof HttpError)) throw e;
          const msg = e.code === 'rate_limited' ? '시도가 너무 많아요. 잠시 뒤 다시 해 주세요.' : e.code === 'provider_disabled' ? '이 로그인 방법은 아직 준비 중이에요.' : '잘못된 요청이에요.';
          return html(e.status, 'Moment Cut', '<p>' + msg + '</p><p>앱으로 돌아가 주세요.</p>');
        }
      }
      const cb = path.match(/^\/auth\/callback\/([a-z]+)$/);
      if (cb && (req.method === 'GET' || req.method === 'POST')) return await oauth.callback(req, env, cb[1]);
      if (path === '/v1/revenuecat-webhook') {
        if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
        return json(req, env, 200, await handleWebhook(req, env, [wallet.onRevenueCatEvent]));
      }
      const m = path.match(/^\/v1\/([a-z-]+)$/);
      const route = m && ROUTES[m[1]];
      if (!route) throw new HttpError(404, 'not_found', 'no such route');
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(req, env) });
      if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
      requireEnv(env, 'FIREBASE_PROJECT_ID');
      const who = await caller(req, env, route.auth === 'required');
      const body = route.raw ? null : await readJson(req);
      return json(req, env, 200, await route.fn(req, env, body, who));
    } catch (e) {
      if (!(e instanceof HttpError)) { log('worker', 'error', { path, error: String(e && e.stack || e) }); return errorResponse(req, env, new HttpError(500, 'server', 'server error')); }
      if (e.status >= 500) log('worker', e.code, { path, message: e.message });
      return errorResponse(req, env, e);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(cleanup(env));
  }
};

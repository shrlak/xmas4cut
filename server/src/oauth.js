// OAuth broker for the native app (Google, Apple, Kakao) and for Kakao on the web.
//
//   app ── GET /auth/start?provider=…&return=native|web&challenge=S256(verifier)[&web=<app url>] ──▶ Worker
//   Worker ── 302 ──▶ provider login (state = HMAC-signed, 10 min; PKCE / nonce derived from state with STATE_SECRET)
//   provider ──▶ /auth/callback/<provider>  (Apple: form_post)
//   Worker ── exchanges the code (Google, Kakao) or takes Apple's id_token, stores a ONE-TIME ticket (3 min) bound
//             to the app's challenge ── 302 ──▶ momentcut://auth/callback?ticket=…   (or <app url>?mc_ticket=…)
//   app ── POST /v1/auth-redeem {ticket, verifier} (+ its anonymous Firebase ID token) ──▶ Worker
//   Worker ── Google / Apple: {idToken[, rawNonce]} → app calls signInWithCredential / linkWithCredential (Firebase
//             verifies the token itself); Kakao: Firebase custom token (signed with the service-account key).
//
// A ticket is useless without the verifier that only the app that started the login holds, so a deep link caught by
// another app (custom URL schemes are not exclusive) can't be redeemed, and login CSRF is not possible.
import { HttpError, b64urlEncode, b64urlDecode, dec, hmac, isSet, list, now, randomToken, safeEqual, sha256B64url, sha256Hex, html, log } from './util.js';
import { decodeJwt, mintCustomToken } from './jwt.js';

const STATE_TTL = 10 * 60 * 1000;
const TICKET_TTL = 3 * 60 * 1000;
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
export const PROVIDERS = ['google', 'apple', 'kakao'];

export function providerEnabled(env, p) {
  if (!isSet(env.STATE_SECRET)) return false;
  if (p === 'google') return isSet(env.GOOGLE_CLIENT_ID) && isSet(env.GOOGLE_CLIENT_SECRET);
  if (p === 'apple') return isSet(env.APPLE_SERVICES_ID);
  if (p === 'kakao') return isSet(env.KAKAO_REST_API_KEY) && isSet(env.FIREBASE_SA_EMAIL) && isSet(env.FIREBASE_SA_PRIVATE_KEY);
  return false;
}
const publicBase = (req, env) => (isSet(env.PUBLIC_BASE_URL) ? env.PUBLIC_BASE_URL : new URL(req.url).origin).replace(/\/+$/, '');
const callbackUrl = (req, env, p) => publicBase(req, env) + '/auth/callback/' + p;
const nativeRedirect = (env) => (isSet(env.NATIVE_REDIRECT) ? env.NATIVE_REDIRECT : 'momentcut://auth/callback');
const webReturns = (env) => (isSet(env.WEB_RETURN_URLS) ? list(env.WEB_RETURN_URLS) : ['https://shrlak.github.io/momentcut/']);
const derive = async (env, purpose, sid) => b64urlEncode(await hmac(env.STATE_SECRET, purpose + '|' + sid));

// Normalise a web return URL to origin + path and check it against WEB_RETURN_URLS (no open redirect).
export function checkWebReturn(env, raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch (e) { return null; }
  const norm = u.origin + u.pathname;
  for (const allowed of webReturns(env)) {
    try { const a = new URL(allowed); if (a.origin + a.pathname === norm) return norm; } catch (e) { /* skip bad entry */ }
  }
  return null;
}

/* ---------- state ---------- */
async function makeState(env, data) {
  const body = b64urlEncode(JSON.stringify(data));
  return body + '.' + b64urlEncode(await hmac(env.STATE_SECRET, 'state|' + body));
}
export async function readState(env, state) {
  const [body, mac] = String(state || '').split('.');
  if (!body || !mac) return null;
  const want = b64urlEncode(await hmac(env.STATE_SECRET, 'state|' + body));
  if (!safeEqual(mac, want)) return null;
  let d;
  try { d = JSON.parse(dec.decode(b64urlDecode(body))); } catch (e) { return null; }
  if (!d || d.v !== 1 || typeof d.e !== 'number' || d.e < now()) return null;
  return d;
}

/* ---------- /auth/start ---------- */
export async function start(req, env) {
  const q = new URL(req.url).searchParams;
  const p = q.get('provider');
  const ret = q.get('return') === 'web' ? 'web' : 'native';
  const challenge = q.get('challenge') || '';
  if (!PROVIDERS.includes(p)) throw new HttpError(400, 'bad_request', 'provider');
  if (!providerEnabled(env, p)) throw new HttpError(503, 'provider_disabled', 'provider not configured');
  if (!CHALLENGE_RE.test(challenge)) throw new HttpError(400, 'bad_request', 'challenge');
  let web = null;
  if (ret === 'web') { web = checkWebReturn(env, q.get('web')); if (!web) throw new HttpError(400, 'bad_request', 'web return url not allowed'); }
  const sid = randomToken(16);
  const state = await makeState(env, { v: 1, s: sid, p, r: ret, c: challenge, w: web, e: now() + STATE_TTL });
  const redirect = callbackUrl(req, env, p);
  let url;
  if (p === 'google') {
    url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirect, response_type: 'code', scope: 'openid email profile',
      state, code_challenge: await sha256B64url(await derive(env, 'pkce', sid)), code_challenge_method: 'S256', prompt: 'select_account'
    }).toString();
  } else if (p === 'apple') {
    // response_type "code id_token" + form_post: Apple posts the id_token straight back, so the Worker needs no Apple key.
    // Firebase wants nonce = SHA-256 (hex) of the raw nonce that is later passed to OAuthProvider.credential().
    url = new URL('https://appleid.apple.com/auth/authorize');
    url.search = new URLSearchParams({
      client_id: env.APPLE_SERVICES_ID, redirect_uri: redirect, response_type: 'code id_token', response_mode: 'form_post',
      scope: 'name email', state, nonce: await sha256Hex(await derive(env, 'nonce', sid))
    }).toString();
  } else {
    url = new URL('https://kauth.kakao.com/oauth/authorize');
    url.search = new URLSearchParams({ client_id: env.KAKAO_REST_API_KEY, redirect_uri: redirect, response_type: 'code', state }).toString();
  }
  return Response.redirect(url.toString(), 302);
}

/* ---------- /auth/callback/<provider> ---------- */
function finishUrl(env, st, params) {
  if (st.r === 'web') {
    const u = new URL(st.w);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k === 'ticket' ? 'mc_ticket' : 'mc_auth_error', v);
    return u.toString();
  }
  const base = nativeRedirect(env);
  return base + (base.includes('?') ? '&' : '?') + new URLSearchParams(params).toString();
}
const redirectTo = (url) => new Response(null, { status: 302, headers: { Location: url, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });

async function postForm(url, fields) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' }, body: new URLSearchParams(fields).toString() });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(502, 'provider_error', url.split('/')[2] + ' token ' + res.status + ' ' + (j.error || ''));
  return j;
}

export async function callback(req, env, p) {
  if (!PROVIDERS.includes(p)) return html(404, 'Moment Cut', '<p>페이지를 찾을 수 없어요.</p>');
  let params;
  if (req.method === 'POST') {
    const ct = req.headers.get('content-type') || '';
    if (!/application\/x-www-form-urlencoded/i.test(ct)) return html(400, 'Moment Cut', '<p>잘못된 요청이에요.</p>');
    const t = await req.text();
    if (t.length > 32 * 1024) return html(413, 'Moment Cut', '<p>잘못된 요청이에요.</p>');
    params = new URLSearchParams(t);
  } else params = new URL(req.url).searchParams;
  const st = await readState(env, params.get('state'));
  if (!st || st.p !== p) return html(400, 'Moment Cut', '<p>로그인 시간이 지났거나 잘못된 요청이에요.<br>앱으로 돌아가 다시 시도해 주세요.</p>');
  const err = params.get('error');
  if (err) {
    const cancelled = /access_denied|user_cancelled|consent_required|cancel/i.test(err);
    return redirectTo(finishUrl(env, st, { error: cancelled ? 'cancelled' : 'provider_error' }));
  }
  try {
    const redirect = callbackUrl(req, env, p);
    let result;
    if (p === 'google') {
      const code = params.get('code');
      if (!code) throw new HttpError(400, 'bad_request', 'no code');
      const tok = await postForm('https://oauth2.googleapis.com/token', {
        code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: redirect,
        grant_type: 'authorization_code', code_verifier: await derive(env, 'pkce', st.s)
      });
      if (!tok.id_token) throw new HttpError(502, 'provider_error', 'google: no id_token');
      const pl = decodeJwt(tok.id_token).payload;   // came straight from Google over TLS; Firebase verifies it again
      if (pl.aud !== env.GOOGLE_CLIENT_ID) throw new HttpError(502, 'provider_error', 'google: aud');
      result = { provider: 'google', idToken: tok.id_token };
    } else if (p === 'apple') {
      // Delivered by the browser (form_post), so not trusted here: Firebase checks signature, audience and nonce.
      const idToken = params.get('id_token');
      if (!idToken) throw new HttpError(400, 'bad_request', 'no id_token');
      const rawNonce = await derive(env, 'nonce', st.s);
      const pl = decodeJwt(idToken).payload;
      if (pl.nonce !== await sha256Hex(rawNonce) || pl.aud !== env.APPLE_SERVICES_ID) throw new HttpError(400, 'bad_request', 'apple: nonce/aud');
      let name = '';
      try { const u = JSON.parse(params.get('user') || 'null'); const n = u && u.name; if (n) { const f = String(n.firstName || ''), l = String(n.lastName || ''); name = /[\uac00-\ud7a3]/.test(f + l) ? l + f : [f, l].filter(Boolean).join(' '); } } catch (e) { /* ignore */ }
      result = { provider: 'apple', idToken, rawNonce, displayName: name.slice(0, 40) };
    } else {
      const code = params.get('code');
      if (!code) throw new HttpError(400, 'bad_request', 'no code');
      const fields = { grant_type: 'authorization_code', client_id: env.KAKAO_REST_API_KEY, redirect_uri: redirect, code };
      if (isSet(env.KAKAO_CLIENT_SECRET)) fields.client_secret = env.KAKAO_CLIENT_SECRET;
      const tok = await postForm('https://kauth.kakao.com/oauth/token', fields);
      if (!tok.access_token) throw new HttpError(502, 'provider_error', 'kakao: no access_token');
      const me = await fetch('https://kapi.kakao.com/v2/user/me', { headers: { Authorization: 'Bearer ' + tok.access_token } });
      const mj = await me.json().catch(() => ({}));
      if (!me.ok || mj.id == null) throw new HttpError(502, 'provider_error', 'kakao: user/me ' + me.status);
      const prof = (mj.kakao_account && mj.kakao_account.profile) || {};
      result = { provider: 'kakao', kakaoId: String(mj.id), displayName: String(prof.nickname || '').slice(0, 40), photoURL: /^https:\/\//.test(prof.profile_image_url || '') ? prof.profile_image_url : '' };
    }
    const ticket = randomToken(32);
    await env.DB.prepare('INSERT INTO auth_tickets (id, challenge, provider, result, expires_at) VALUES (?, ?, ?, ?, ?)')
      .bind(await sha256Hex(ticket), st.c, p, JSON.stringify(result), now() + TICKET_TTL).run();
    return redirectTo(finishUrl(env, st, { ticket }));
  } catch (e) {
    log('auth-callback', 'failed', { provider: p, error: String(e && e.message) });
    return redirectTo(finishUrl(env, st, { error: e && e.code === 'bad_request' ? 'bad_request' : 'provider_error' }));
  }
}

/* ---------- POST /v1/auth-redeem ---------- */
const KAKAO_UID = (id) => 'kakao_' + id;    // '_' never occurs in auto-generated Firebase uids, so no collision
export async function redeem(env, body, caller) {
  const ticket = String(body.ticket || '');
  const verifier = String(body.verifier || '');
  if (!/^[A-Za-z0-9_-]{43}$/.test(ticket) || !/^[A-Za-z0-9_-]{43,128}$/.test(verifier)) throw new HttpError(400, 'bad_request', 'ticket/verifier');
  // Single use: delete first, then check (a wrong verifier burns the ticket).
  const row = await env.DB.prepare('DELETE FROM auth_tickets WHERE id = ? RETURNING challenge, provider, result, expires_at').bind(await sha256Hex(ticket)).first();
  if (!row || row.expires_at < now()) throw new HttpError(404, 'not_found', 'ticket expired or used');
  if (!safeEqual(await sha256B64url(verifier), row.challenge)) throw new HttpError(403, 'auth', 'verifier mismatch');
  const r = JSON.parse(row.result);
  if (r.provider !== 'kakao') return r;

  // Kakao → Firebase custom token. Keep the device's anonymous uid when this Kakao account is new (like linking).
  let mapped = await env.DB.prepare('SELECT uid FROM kakao_users WHERE kakao_id = ?').bind(r.kakaoId).first();
  if (!mapped) {
    const want = caller && caller.provider === 'anonymous' ? caller.uid : KAKAO_UID(r.kakaoId);
    const taken = await env.DB.prepare('SELECT kakao_id FROM kakao_users WHERE uid = ?').bind(want).first();
    const uid = taken ? KAKAO_UID(r.kakaoId) : want;
    await env.DB.prepare('INSERT INTO kakao_users (kakao_id, uid, created_at) VALUES (?, ?, ?) ON CONFLICT (kakao_id) DO NOTHING').bind(r.kakaoId, uid, now()).run();
    mapped = await env.DB.prepare('SELECT uid FROM kakao_users WHERE kakao_id = ?').bind(r.kakaoId).first();
  }
  const uid = mapped.uid;
  await env.DB.prepare('DELETE FROM deleted_users WHERE uid = ?').bind(uid).run();   // a re-created kakao_<id> account
  const customToken = await mintCustomToken(env, uid, { mc_provider: 'kakao' });
  return { provider: 'kakao', customToken, displayName: r.displayName || '', photoURL: r.photoURL || '', linked: !!(caller && caller.uid === uid) };
}

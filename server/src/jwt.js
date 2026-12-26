// JWT helpers on WebCrypto: RS256 sign/verify, Firebase ID token verification, Firebase custom token minting,
// Google service-account OAuth access tokens. No third-party libraries.
//
// Firebase ID token rules: https://firebase.google.com/docs/auth/admin/verify-id-tokens
//   header alg RS256, kid from https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com
//   exp future, iat past, aud = project id, iss = https://securetoken.google.com/<project id>, sub non-empty (= uid),
//   auth_time past. Refresh the keys per the Cache-Control max-age of that response.
// Custom token rules: https://firebase.google.com/docs/auth/admin/create-custom-tokens ("third-party JWT library")
//   iss = sub = service account email, aud = https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit,
//   iat now, exp <= iat + 3600, uid 1..128 chars, optional claims.
import { HttpError, b64urlEncode, b64urlDecode, b64Decode, dec, enc, isSet } from './util.js';

export const SECURETOKEN_X509 = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
export const CUSTOM_TOKEN_AUD = 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const CLOCK_SKEW = 60; // seconds

/* ---------- PEM / DER ---------- */
function pemBody(pem, label) {
  const s = String(pem).replace(/\\n/g, '\n');   // secrets pasted with escaped newlines (service-account JSON style)
  const m = s.match(new RegExp('-----BEGIN ' + label + '-----([\\s\\S]*?)-----END ' + label + '-----'));
  if (!m) throw new Error('not a ' + label + ' PEM');
  return b64Decode(m[1]);
}
function tlv(buf, off) {
  const tag = buf[off];
  let len = buf[off + 1], p = off + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n < 1 || n > 4) throw new Error('bad DER length');
    len = 0;
    for (let i = 0; i < n; i++) len = (len * 256) + buf[p + i];
    p += n;
  }
  if (p + len > buf.length) throw new Error('DER overflow');
  return { tag, start: off, body: p, end: p + len };
}
// X.509 certificate (DER) → SubjectPublicKeyInfo (DER), enough to importKey('spki').
export function spkiFromCertDer(der) {
  const cert = tlv(der, 0);
  if (cert.tag !== 0x30) throw new Error('cert not a SEQUENCE');
  const tbs = tlv(der, cert.body);
  if (tbs.tag !== 0x30) throw new Error('tbs not a SEQUENCE');
  let p = tbs.body;
  let el = tlv(der, p);
  if (el.tag === 0xa0) { p = el.end; el = tlv(der, p); }          // [0] version
  // serialNumber, signature, issuer, validity, subject, subjectPublicKeyInfo
  for (let i = 0; i < 5; i++) { p = el.end; el = tlv(der, p); }
  if (el.tag !== 0x30) throw new Error('spki not a SEQUENCE');
  return der.slice(el.start, el.end);
}
export const importCertPem = (pem) => crypto.subtle.importKey('spki', spkiFromCertDer(pemBody(pem, 'CERTIFICATE')), RS256, false, ['verify']);
export const importPkcs8Pem = (pem) => crypto.subtle.importKey('pkcs8', pemBody(pem, 'PRIVATE KEY'), RS256, false, ['sign']);

/* ---------- generic RS256 ---------- */
export async function signJwt(payload, privateKey, kid) {
  const header = { alg: 'RS256', typ: 'JWT' };
  if (kid) header.kid = kid;
  const input = b64urlEncode(JSON.stringify(header)) + '.' + b64urlEncode(JSON.stringify(payload));
  const sig = await crypto.subtle.sign(RS256, privateKey, enc.encode(input));
  return input + '.' + b64urlEncode(sig);
}
export function decodeJwt(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) throw new Error('malformed');
  let header, payload, sig;
  try { header = JSON.parse(dec.decode(b64urlDecode(parts[0]))); payload = JSON.parse(dec.decode(b64urlDecode(parts[1]))); sig = b64urlDecode(parts[2]); }
  catch (e) { throw new Error('malformed'); }
  if (!header || typeof header !== 'object' || !payload || typeof payload !== 'object') throw new Error('malformed');
  return { header, payload, input: parts[0] + '.' + parts[1], sig };
}
export const verifySig = (key, d) => crypto.subtle.verify(RS256, key, d.sig, enc.encode(d.input));

/* ---------- securetoken public keys (cached per isolate, honouring max-age) ---------- */
let keyCache = { keys: null, until: 0, pending: null };
export function _resetKeyCache() { keyCache = { keys: null, until: 0, pending: null }; }
async function securetokenKeys(force) {
  const t = Date.now();
  if (!force && keyCache.keys && t < keyCache.until) return keyCache.keys;
  if (!keyCache.pending) {
    keyCache.pending = (async () => {
      const res = await fetch(SECURETOKEN_X509);
      if (!res.ok) throw new HttpError(503, 'server', 'could not fetch Firebase public keys (' + res.status + ')');
      const certs = await res.json();
      const keys = new Map();
      for (const [kid, pem] of Object.entries(certs || {})) {
        try { keys.set(kid, await importCertPem(pem)); } catch (e) { /* skip unparsable */ }
      }
      const cc = (res.headers.get('cache-control') || '');
      const m = cc.match(/max-age=(\d+)/);
      const maxAge = m ? Math.min(Number(m[1]), 24 * 3600) : 3600;
      keyCache.keys = keys;
      keyCache.until = Date.now() + maxAge * 1000;
      return keys;
    })().finally(() => { keyCache.pending = null; });
  }
  return keyCache.pending;
}

// Returns the verified payload, or throws HttpError(401,'auth').
export async function verifyFirebaseIdToken(token, env, nowSec) {
  const project = env.FIREBASE_PROJECT_ID;
  if (!isSet(project)) throw new HttpError(503, 'not_configured', 'FIREBASE_PROJECT_ID missing');
  const deny = (why) => new HttpError(401, 'auth', 'invalid id token: ' + why);
  let d;
  try { d = decodeJwt(token); } catch (e) { throw deny('malformed'); }
  const { header: h, payload: p } = d;
  if (h.alg !== 'RS256') throw deny('alg');
  if (typeof h.kid !== 'string' || !h.kid) throw deny('kid');
  let keys = await securetokenKeys(false);
  let key = keys.get(h.kid);
  if (!key) { keys = await securetokenKeys(true); key = keys.get(h.kid); }    // key rotation
  if (!key) throw deny('unknown kid');
  if (!(await verifySig(key, d))) throw deny('signature');
  const t = nowSec == null ? Math.floor(Date.now() / 1000) : nowSec;
  if (typeof p.exp !== 'number' || p.exp <= t - CLOCK_SKEW) throw deny('expired');
  if (typeof p.iat !== 'number' || p.iat > t + CLOCK_SKEW) throw deny('iat');
  if (p.auth_time != null && (typeof p.auth_time !== 'number' || p.auth_time > t + CLOCK_SKEW)) throw deny('auth_time');
  if (p.aud !== project) throw deny('aud');
  if (p.iss !== 'https://securetoken.google.com/' + project) throw deny('iss');
  if (typeof p.sub !== 'string' || !p.sub || p.sub.length > 128) throw deny('sub');
  const fb = p.firebase && typeof p.firebase === 'object' ? p.firebase : {};
  return { uid: p.sub, provider: String(fb.sign_in_provider || ''), claims: p };
}

/* ---------- service account ---------- */
let saKey = { pem: null, key: null };
async function serviceAccountKey(env) {
  if (!isSet(env.FIREBASE_SA_PRIVATE_KEY) || !isSet(env.FIREBASE_SA_EMAIL)) throw new HttpError(503, 'not_configured', 'service account missing');
  if (saKey.pem !== env.FIREBASE_SA_PRIVATE_KEY) saKey = { pem: env.FIREBASE_SA_PRIVATE_KEY, key: await importPkcs8Pem(env.FIREBASE_SA_PRIVATE_KEY) };
  return saKey.key;
}

const RESERVED = new Set(['acr', 'amr', 'at_hash', 'aud', 'auth_time', 'azp', 'cnf', 'c_hash', 'exp', 'iat', 'iss', 'jti', 'nbf', 'nonce', 'sub', 'firebase', 'user_id']);
export async function mintCustomToken(env, uid, claims, nowSec) {
  if (typeof uid !== 'string' || uid.length < 1 || uid.length > 128) throw new Error('bad uid');
  const iat = nowSec == null ? Math.floor(Date.now() / 1000) : nowSec;
  const payload = { iss: env.FIREBASE_SA_EMAIL, sub: env.FIREBASE_SA_EMAIL, aud: CUSTOM_TOKEN_AUD, iat, exp: iat + 3600, uid };
  if (claims && Object.keys(claims).length) {
    for (const k of Object.keys(claims)) if (RESERVED.has(k)) throw new Error('reserved claim ' + k);
    payload.claims = claims;
  }
  return signJwt(payload, await serviceAccountKey(env), isSet(env.FIREBASE_SA_KEY_ID) ? env.FIREBASE_SA_KEY_ID : undefined);
}

// OAuth 2.0 access token for the service account (JWT bearer grant), cached until 5 minutes before expiry.
// https://developers.google.com/identity/protocols/oauth2/service-account#httprest
let accessCache = { token: null, until: 0, scope: '' };
export function _resetAccessCache() { accessCache = { token: null, until: 0, scope: '' }; }
export async function googleAccessToken(env, scope = 'https://www.googleapis.com/auth/identitytoolkit') {
  if (accessCache.token && accessCache.scope === scope && Date.now() < accessCache.until) return accessCache.token;
  const iat = Math.floor(Date.now() / 1000);
  const assertion = await signJwt({ iss: env.FIREBASE_SA_EMAIL, scope, aud: GOOGLE_TOKEN_URL, iat, exp: iat + 3600 }, await serviceAccountKey(env),
    isSet(env.FIREBASE_SA_KEY_ID) ? env.FIREBASE_SA_KEY_ID : undefined);
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString()
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new HttpError(502, 'server', 'service account token failed (' + res.status + ')');
  accessCache = { token: j.access_token, scope, until: Date.now() + Math.max(60, (Number(j.expires_in) || 3600) - 300) * 1000 };
  return accessCache.token;
}

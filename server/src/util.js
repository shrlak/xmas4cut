// Small helpers shared by every route. Runs on Cloudflare Workers (and on Node 20+ for the tests): WebCrypto only.

export const enc = new TextEncoder();
export const dec = new TextDecoder();
export const now = () => Date.now();

export class HttpError extends Error {
  constructor(status, code, message, extra) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.extra = extra || null;
  }
}

/* ---------- base64url / hex ---------- */
export function b64urlEncode(input) {
  const bytes = typeof input === 'string' ? enc.encode(input) : new Uint8Array(input);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function b64urlDecode(s) {
  const t = String(s).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '==='.slice((t.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function b64Decode(s) {
  const bin = atob(String(s).replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/* ---------- hashing / randomness ---------- */
export async function sha256(data) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data));
}
export const sha256Hex = async (s) => hex(await sha256(s));
export const sha256B64url = async (s) => b64urlEncode(await sha256(s));

const hmacKeys = new Map();
export async function hmac(secret, msg) {
  let k = hmacKeys.get(secret);
  if (!k) {
    k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    hmacKeys.set(secret, k);
  }
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}

export function randomBytes(n) { const b = new Uint8Array(n); crypto.getRandomValues(b); return b; }
export const randomToken = (n = 32) => b64urlEncode(randomBytes(n));

// Uniform random 6-digit code (rejection sampling on a 32-bit draw).
export function randomCode() {
  const a = new Uint32Array(1);
  const lim = Math.floor(0x100000000 / 1000000) * 1000000;
  for (;;) {
    crypto.getRandomValues(a);
    if (a[0] < lim) return String(a[0] % 1000000).padStart(6, '0');
  }
}
// 128-bit random PeerJS id (letters/digits only, starts with a letter).
export const randomPeerId = () => 'mc' + hex(randomBytes(16));
export const randomUuid = () => crypto.randomUUID();

// Constant-time compare of two strings (for shared secrets).
export function safeEqual(a, b) {
  const ea = enc.encode(String(a)), eb = enc.encode(String(b));
  let diff = ea.length ^ eb.length;
  const n = Math.max(ea.length, eb.length, 1);
  for (let i = 0; i < n; i++) diff |= (ea[i % (ea.length || 1)] || 0) ^ (eb[i % (eb.length || 1)] || 0);
  return diff === 0;
}

/* ---------- env ---------- */
export const isSet = (v) => typeof v === 'string' && v.trim().length > 0 && !/^REPLACE_ME/.test(v.trim());
export const envFlag = (v) => String(v || '').trim().toLowerCase() === 'true';
export function requireEnv(env, ...names) {
  for (const n of names) if (!isSet(env[n])) throw new HttpError(503, 'not_configured', 'server is missing ' + n);
}
export const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);

/* ---------- HTTP ---------- */
const DEFAULT_ORIGINS = ['https://shrlak.github.io', 'capacitor://localhost', 'https://localhost', 'http://localhost', 'ionic://localhost'];
export function allowedOrigin(req, env) {
  const origin = req.headers.get('Origin') || '';
  if (!origin) return '';
  const allowed = isSet(env.ALLOWED_ORIGINS) ? list(env.ALLOWED_ORIGINS) : DEFAULT_ORIGINS;
  if (allowed.includes(origin)) return origin;
  if (allowed.includes('http://localhost') && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  return '';
}
export function corsHeaders(req, env) {
  const h = {
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin'
  };
  const o = allowedOrigin(req, env);
  if (o) h['Access-Control-Allow-Origin'] = o;
  return h;
}
export function json(req, env, status, body, extra) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req, env), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(extra || {}) }
  });
}
export function errorResponse(req, env, e) {
  const status = e.status || 500;
  const body = { error: e.code || 'server', message: status >= 500 && !e.code ? 'server error' : (e.message || e.code) };
  const extra = {};
  if (e.extra && e.extra.retryAfter) { body.retryAfter = e.extra.retryAfter; extra['Retry-After'] = String(e.extra.retryAfter); }
  if (e.extra && e.extra.maxBytes) body.maxBytes = e.extra.maxBytes;
  if (e.extra && e.extra.need != null) body.need = e.extra.need;
  if (e.extra && e.extra.limit != null) body.limit = e.extra.limit;
  return json(req, env, status, body, extra);
}

export async function readJson(req, max = 16 * 1024) {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > max) throw new HttpError(413, 'bad_request', 'body too large');
  const t = await req.text();
  if (t.length > max) throw new HttpError(413, 'bad_request', 'body too large');
  if (!t) return {};
  let v;
  try { v = JSON.parse(t); } catch (e) { throw new HttpError(400, 'bad_request', 'invalid json'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'bad_request', 'invalid json');
  return v;
}

export const clientIp = (req) => (req.headers.get('cf-connecting-ip') || '').trim() || null;

export function log(route, msg, extra) {
  console.log(JSON.stringify({ route, msg, ...(extra || {}) }));
}

export function html(status, title, body) {
  const page = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font-family:-apple-system,system-ui,sans-serif;background:#1a1838;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;text-align:center;padding:24px}a{color:#f2c14e}</style></head><body><div>${body}</div></body></html>`;
  return new Response(page, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' } });
}

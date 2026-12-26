// Shared helpers for Moment Cut Edge Functions (Deno, Supabase Edge Runtime).
// Every function verifies the caller's Supabase JWT itself (config.toml sets verify_jwt = false, the setting
// Supabase recommends with the new publishable/secret API keys), so anonymous sessions work too.
import { createClient, type SupabaseClient, type User } from 'npm:@supabase/supabase-js@2.121.0';

// Origins allowed to call from a browser. Native apps send capacitor://localhost (iOS) or https://localhost (Android).
// Override with the ALLOWED_ORIGINS secret (comma-separated). CORS is not a security boundary, the JWT check is.
const DEFAULT_ORIGINS = [
  'https://shrlak.github.io',
  'capacitor://localhost',
  'https://localhost',
  'http://localhost',
  'ionic://localhost',
];
function allowedOrigins(): string[] {
  const env = Deno.env.get('ALLOWED_ORIGINS');
  return env ? env.split(',').map((s) => s.trim()).filter(Boolean) : DEFAULT_ORIGINS;
}
function isAllowedOrigin(origin: string): boolean {
  if (!origin) return false;
  const list = allowedOrigins();
  if (list.includes(origin)) return true;
  // Local development servers on any port (http://localhost:5173, http://127.0.0.1:8080)
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) && list.includes('http://localhost');
}

export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') || '';
  const h: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
  if (isAllowedOrigin(origin)) h['Access-Control-Allow-Origin'] = origin;
  return h;
}

export function json(req: Request, status: number, body: unknown, extra?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(extra || {}) },
  });
}
export const fail = (req: Request, status: number, error: string, message?: string, extra?: Record<string, unknown>) =>
  json(req, status, { error, message: message || error, ...(extra || {}) },
    status === 429 && extra && extra.retryAfter ? { 'Retry-After': String(extra.retryAfter) } : undefined);

export function preflight(req: Request): Response | null {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) });
  if (req.method !== 'POST') return fail(req, 405, 'method_not_allowed');
  return null;
}

/* ---------- service client ---------- */
function serviceKey(): string {
  // New API keys: SUPABASE_SECRET_KEYS is a JSON object of named secret keys ({"default":"sb_secret_…"}).
  const raw = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (raw) {
    try {
      const o = JSON.parse(raw);
      const k = (o && (o.default || Object.values(o)[0])) as string | undefined;
      if (k) return k;
    } catch (_) { /* fall back */ }
  }
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY');
  if (legacy) return legacy;
  throw new Error('no service key in env (SUPABASE_SECRET_KEYS / SUPABASE_SERVICE_ROLE_KEY)');
}
let admin: SupabaseClient | null = null;
export function adminClient(): SupabaseClient {
  if (!admin) {
    const url = Deno.env.get('SUPABASE_URL');
    if (!url) throw new Error('SUPABASE_URL missing');
    admin = createClient(url, serviceKey(), { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  }
  return admin;
}

/* ---------- caller ---------- */
// Validates the bearer token with Supabase Auth (works for anonymous and provider users, any JWT signing key).
export async function requireUser(req: Request): Promise<User | null> {
  const auth = req.headers.get('Authorization') || '';
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const token = m[1].trim();
  // A publishable/anon key is not a user session.
  if (!token || token.startsWith('sb_')) return null;
  const { data, error } = await adminClient().auth.getUser(token);
  if (error || !data || !data.user) return null;
  return data.user;
}

/* ---------- client IP (hashed; never stored in clear) ---------- */
export function clientIp(req: Request): string | null {
  const xff = req.headers.get('x-forwarded-for');
  const ip = (xff ? xff.split(',')[0] : (req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || '')).trim();
  return ip || null;
}
export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export async function ipKey(req: Request): Promise<string | null> {
  const ip = clientIp(req);
  if (!ip) return null;
  const salt = Deno.env.get('RATE_LIMIT_SALT') || Deno.env.get('SUPABASE_URL') || 'moment-cut';
  return 'ip:' + (await sha256Hex(salt + '|' + ip)).slice(0, 32);
}

/* ---------- rate limiting (fixed window counters in public.rate_limits) ---------- */
export type Limit = { bucket: string; max: number; windowSec: number };
// Returns null when allowed, or the number of seconds until the window resets when blocked.
export async function hit(limit: Limit, subject: string): Promise<number | null> {
  const { data, error } = await adminClient().rpc('mc_rate_limit_hit', {
    p_bucket: limit.bucket, p_subject: subject, p_limit: limit.max, p_window_seconds: limit.windowSec,
  });
  if (error) throw new Error('rate limit rpc: ' + error.message);
  const row = Array.isArray(data) ? data[0] : data;
  if (row && row.allowed) return null;
  return Math.max(1, Number(row && row.retry_after) || limit.windowSec);
}
// Checks the user limit and (when an IP is known) the IP limit. Returns a 429 Response or null.
export async function limitOrNull(req: Request, userId: string, userLimit: Limit, ipLimit?: Limit): Promise<Response | null> {
  const ra = await hit(userLimit, 'u:' + userId);
  if (ra) return fail(req, 429, 'rate_limited', 'too many requests', { retryAfter: ra });
  if (ipLimit) {
    const k = await ipKey(req);
    if (k) {
      const rb = await hit(ipLimit, k);
      if (rb) return fail(req, 429, 'rate_limited', 'too many requests', { retryAfter: rb });
    }
  }
  return null;
}

/* ---------- misc ---------- */
export async function readJson(req: Request): Promise<Record<string, unknown>> {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > 16 * 1024) return {};
  try {
    const t = await req.text();
    if (t.length > 16 * 1024) return {};
    const v = t ? JSON.parse(t) : {};
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
  } catch (_) { return {}; }
}

// Uniform random 6-digit code (rejection sampling, crypto RNG).
export function randomCode(): string {
  const a = new Uint32Array(1);
  const lim = Math.floor(0x100000000 / 1000000) * 1000000;
  for (;;) {
    crypto.getRandomValues(a);
    if (a[0] < lim) return String(a[0] % 1000000).padStart(6, '0');
  }
}
// 128-bit random PeerJS id (PeerJS ids: letters/digits/-/_; must start and end with a letter or digit).
export function randomPeerId(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return 'mc' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export function envFlag(name: string): boolean {
  return String(Deno.env.get(name) || '').trim().toLowerCase() === 'true';
}

// Constant-time string compare (for shared secrets).
export function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a), eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  const n = Math.max(ea.length, eb.length);
  for (let i = 0; i < n; i++) diff |= (ea[i % (ea.length || 1)] || 0) ^ (eb[i % (eb.length || 1)] || 0);
  return diff === 0 && ea.length === eb.length;
}

// Does this user currently hold a paid entitlement ('pro' or 'event')?
// If the table says no and REVENUECAT_SECRET_API_KEY is set, re-sync this user from RevenueCat once and check again
// (covers a purchase whose webhook hasn't arrived yet, or purchases restored onto this user id).
export async function isEntitled(userId: string): Promise<boolean> {
  const check = async () => {
    const { data, error } = await adminClient().rpc('mc_is_entitled', { p_user: userId });
    if (error) throw new Error('entitlement rpc: ' + error.message);
    return data === true;
  };
  if (await check()) return true;
  const key = Deno.env.get('REVENUECAT_SECRET_API_KEY');
  if (!key) return false;
  try {
    const { syncFromRest } = await import('./revenuecat.ts');
    await syncFromRest(userId, key);
  } catch (e) { log('entitlements', 'revenuecat sync failed', { error: String(e) }); return false; }
  return check();
}

export function log(fn: string, msg: string, extra?: Record<string, unknown>) {
  console.log(JSON.stringify({ fn, msg, ...(extra || {}) }));
}

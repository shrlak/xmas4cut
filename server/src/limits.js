// Fixed-window rate limits kept in D1 (table rate_limits). Shared by every route module (index.js, message.js, …).
import { HttpError, clientIp, isSet, now, sha256Hex } from './util.js';

// One counter per (bucket, subject, window). Throws 429 rate_limited once `max` hits are used up in the window.
// Windows of 86400 s start at 00:00 UTC, the same moment Cloudflare resets its free daily quotas.
export async function hit(env, bucket, subject, [max, windowSec]) {
  const w = Math.floor(now() / 1000 / windowSec) * windowSec;
  const row = await env.DB.prepare(`INSERT INTO rate_limits (bucket, subject, window_start, hits) VALUES (?, ?, ?, 1)
    ON CONFLICT (bucket, subject, window_start) DO UPDATE SET hits = hits + 1 RETURNING hits`).bind(bucket, subject, w).first();
  if (row && row.hits <= max) return;
  const retryAfter = Math.max(1, Math.ceil(w + windowSec - now() / 1000));
  throw new HttpError(429, 'rate_limited', 'too many requests', { retryAfter });
}

// 'ip:' + salted hash of the client IP (the IP itself is never stored), or null when the request has no IP.
export async function ipSubject(req, env) {
  const ip = clientIp(req);
  if (!ip) return null;
  return 'ip:' + (await sha256Hex((isSet(env.RATE_LIMIT_SALT) ? env.RATE_LIMIT_SALT : 'moment-cut') + '|' + ip)).slice(0, 32);
}

// L = { user?: [max, sec], ip?: [max, sec] }. Without an IP and without a caller the call is refused (never unlimited).
export async function limitBy(req, env, name, caller, L) {
  if (L.user && caller) await hit(env, name, 'u:' + caller.uid, L.user);
  if (L.ip) {
    const s = await ipSubject(req, env);
    if (s) await hit(env, name + '-ip', s, L.ip);
    else if (!caller) throw new HttpError(401, 'auth', 'sign-in required');
  }
}

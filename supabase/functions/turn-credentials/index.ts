// POST /functions/v1/turn-credentials  →  { iceServers, ttl, expiresAt }
// Short-lived Cloudflare Realtime TURN credentials for a signed-in (anonymous OK) user.
// Cloudflare API: POST https://rtc.live.cloudflare.com/v1/turn/keys/{KEY_ID}/credentials/generate-ice-servers
//   Authorization: Bearer {TURN key API token}, body {"ttl": seconds}  (60 … 172800)
//   https://developers.cloudflare.com/realtime/turn/generate-credentials/
// Secrets: CLOUDFLARE_TURN_KEY_ID, CLOUDFLARE_TURN_API_TOKEN, optional TURN_TTL_SECONDS (default 3600).
import { fail, json, limitOrNull, log, preflight, requireUser } from '../_shared/mod.ts';

const USER_LIMIT = { bucket: 'turn', max: 30, windowSec: 3600 };    // ≤ 30 credential requests / user / hour
const IP_LIMIT = { bucket: 'turn-ip', max: 300, windowSec: 3600 };  // shared Wi-Fi at an event: many users, one IP

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  try {
    const user = await requireUser(req);
    if (!user) return fail(req, 401, 'auth', 'sign-in required');

    const limited = await limitOrNull(req, user.id, USER_LIMIT, IP_LIMIT);
    if (limited) return limited;

    const keyId = Deno.env.get('CLOUDFLARE_TURN_KEY_ID');
    const token = Deno.env.get('CLOUDFLARE_TURN_API_TOKEN');
    if (!keyId || !token) { log('turn-credentials', 'missing Cloudflare secrets'); return fail(req, 503, 'server', 'TURN not configured'); }
    const ttl = Math.min(172800, Math.max(600, Number(Deno.env.get('TURN_TTL_SECONDS')) || 3600));

    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 8000);
    let res: Response;
    try {
      res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl }),
        signal: ctl.signal,
      });
    } finally { clearTimeout(t); }
    if (!res.ok) {
      log('turn-credentials', 'cloudflare error', { status: res.status });
      return fail(req, 502, 'server', 'TURN provider error');
    }
    const body = await res.json().catch(() => null) as { iceServers?: unknown } | null;
    const raw = body && body.iceServers;
    // generate-ice-servers returns an array; the legacy endpoint returned one object — accept both.
    const list = (Array.isArray(raw) ? raw : raw ? [raw] : []) as Array<{ urls?: string | string[]; username?: string; credential?: string }>;
    const iceServers = list
      .map((s) => {
        const urls = (Array.isArray(s.urls) ? s.urls : s.urls ? [s.urls] : [])
          .filter((u) => typeof u === 'string' && !/:53(\?|$)/.test(u));   // browsers block port 53
        return urls.length ? { urls, ...(s.username ? { username: s.username } : {}), ...(s.credential ? { credential: s.credential } : {}) } : null;
      })
      .filter(Boolean);
    if (!iceServers.length) return fail(req, 502, 'server', 'empty iceServers');

    return json(req, 200, { iceServers, ttl, expiresAt: Date.now() + ttl * 1000 });
  } catch (e) {
    log('turn-credentials', 'error', { error: String(e && (e as Error).message || e) });
    return fail(req, 500, 'server');
  }
});

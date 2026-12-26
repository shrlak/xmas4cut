// POST /functions/v1/room-create
//   { action: 'create', kind: 'duo' | 'gallery' }  → { roomId, kind, code, peerId, expiresAt }
//   { action: 'renew',  roomId }                    → { roomId, expiresAt }      (host only; total life capped at 24 h)
//   { action: 'close',  roomId }                    → { ok: true }               (host only)
// code   = 6 digits, unique among live rooms (what people type / scan)
// peerId = 128-bit random PeerJS id (only handed out by room-join, never guessable)
// If the ENFORCE_ENTITLEMENTS secret is 'true', creating a room needs an active 'pro' or 'event' entitlement
// (rows written by the revenuecat-webhook function). Otherwise everyone may host (current: all features free).
import { envFlag, fail, isEntitled, json, limitOrNull, log, preflight, randomCode, randomPeerId, readJson, requireUser, adminClient } from '../_shared/mod.ts';

const TTL_SEC = 2 * 3600;
const MAX_GUESTS: Record<string, number | null> = { duo: 3, gallery: null };   // duo: one friend (+ retries from 2 other devices)
const USER_LIMIT = { bucket: 'room-create', max: 20, windowSec: 3600 };
const IP_LIMIT = { bucket: 'room-create-ip', max: 120, windowSec: 3600 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  try {
    const user = await requireUser(req);
    if (!user) return fail(req, 401, 'auth', 'sign-in required');
    const body = await readJson(req);
    const action = String(body.action || 'create');
    const db = adminClient();

    if (action === 'renew' || action === 'close') {
      const roomId = String(body.roomId || '');
      if (!UUID.test(roomId)) return fail(req, 400, 'bad_request', 'roomId');
      const { data, error } = await db.rpc('mc_room_touch', { p_host: user.id, p_room: roomId, p_action: action, p_ttl_seconds: TTL_SEC });
      if (error) throw new Error(error.message);
      const row = Array.isArray(data) ? data[0] : data;
      if (!row || !row.ok) return fail(req, 404, 'not_found', 'room not found or not yours');
      return action === 'close' ? json(req, 200, { ok: true }) : json(req, 200, { roomId, expiresAt: Date.parse(row.expires_at) });
    }

    if (action !== 'create') return fail(req, 400, 'bad_request', 'action');
    const kind = String(body.kind || '');
    if (!(kind in MAX_GUESTS)) return fail(req, 400, 'bad_request', 'kind');

    const limited = await limitOrNull(req, user.id, USER_LIMIT, IP_LIMIT);
    if (limited) return limited;

    if (envFlag('ENFORCE_ENTITLEMENTS') && !(await isEntitled(user.id))) {
      return fail(req, 402, 'entitlement_required', 'an active Moment Cut premium entitlement is required');
    }

    for (let i = 0; i < 8; i++) {
      const code = randomCode();
      const peerId = randomPeerId();
      const { data, error } = await db.rpc('mc_room_open', {
        p_host: user.id, p_kind: kind, p_code: code, p_peer: peerId, p_ttl_seconds: TTL_SEC, p_max_guests: MAX_GUESTS[kind],
      });
      if (error) throw new Error(error.message);
      const row = Array.isArray(data) ? data[0] : data;
      if (row && row.id) {
        return json(req, 200, { roomId: row.id, kind, code: row.code, peerId: row.peer_id, expiresAt: Date.parse(row.expires_at) });
      }
      // null → that code is in use by another live room; try another one.
    }
    log('room-create', 'no free code after retries');
    return fail(req, 503, 'server', 'try again');
  } catch (e) {
    log('room-create', 'error', { error: String(e && (e as Error).message || e) });
    return fail(req, 500, 'server');
  }
});

// POST /functions/v1/room-join  { code: '123456', kind: 'duo' | 'gallery' }  →  { peerId, kind, expiresAt }
// Turns a 6-digit code into the room's secret PeerJS id. Rate-limited per user AND per IP so codes can't be
// brute-forced (a fresh anonymous user per try doesn't help: the IP limit still applies, and Supabase limits
// anonymous sign-ups per IP too). Duo rooms accept a small number of distinct guests.
import { fail, json, limitOrNull, log, preflight, readJson, requireUser, adminClient } from '../_shared/mod.ts';

const USER_LIMIT = { bucket: 'room-join', max: 10, windowSec: 600 };     // 10 tries / 10 min / user
const IP_LIMIT = { bucket: 'room-join-ip', max: 60, windowSec: 600 };    // event Wi-Fi: many guests behind one IP

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  try {
    const user = await requireUser(req);
    if (!user) return fail(req, 401, 'auth', 'sign-in required');
    const body = await readJson(req);
    const code = String(body.code || '').replace(/\D/g, '');
    const kind = String(body.kind || '');
    if (code.length !== 6 || (kind !== 'duo' && kind !== 'gallery')) return fail(req, 400, 'bad_request', 'code/kind');

    // Count the attempt BEFORE looking the code up, so failed guesses use up the budget.
    const limited = await limitOrNull(req, user.id, USER_LIMIT, IP_LIMIT);
    if (limited) return limited;

    const { data, error } = await adminClient().rpc('mc_room_join', { p_user: user.id, p_code: code, p_kind: kind });
    if (error) throw new Error(error.message);
    const row = Array.isArray(data) ? data[0] : data;
    const status = row && row.status;
    if (status === 'ok') return json(req, 200, { peerId: row.peer_id, kind, expiresAt: Date.parse(row.expires_at) });
    if (status === 'full') return fail(req, 409, 'room_full', 'room is full');
    return fail(req, 404, 'not_found', 'no live room with that code');
  } catch (e) {
    log('room-join', 'error', { error: String(e && (e as Error).message || e) });
    return fail(req, 500, 'server');
  }
});

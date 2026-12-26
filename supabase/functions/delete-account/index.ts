// POST /functions/v1/delete-account  { confirm: 'DELETE' }  →  { ok: true }
// In-app account deletion (App Store Review Guideline 5.1.1(v); Google Play account-deletion policy).
// Deletes the caller's rows, then the auth user (rooms, room_guests and entitlements also cascade from auth.users).
// Optional: if REVENUECAT_SECRET_API_KEY is set, also deletes the RevenueCat customer record.
// Store subscriptions are NOT cancelled by this (only the user can cancel in App Store / Google Play) — the app says so.
import { adminClient, fail, json, limitOrNull, log, preflight, readJson, requireUser } from '../_shared/mod.ts';

const USER_LIMIT = { bucket: 'delete-account', max: 5, windowSec: 3600 };

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  try {
    const user = await requireUser(req);
    if (!user) return fail(req, 401, 'auth', 'sign-in required');
    const body = await readJson(req);
    if (body.confirm !== 'DELETE') return fail(req, 400, 'bad_request', 'confirm');
    const limited = await limitOrNull(req, user.id, USER_LIMIT);
    if (limited) return limited;

    const db = adminClient();
    const uid = user.id;
    // Explicit deletes first (defence in depth; FKs cascade as well).
    for (const [table, col] of [['room_guests', 'user_id'], ['rooms', 'host_id'], ['entitlements', 'user_id']] as const) {
      const { error } = await db.from(table).delete().eq(col, uid);
      if (error) throw new Error(table + ': ' + error.message);
    }
    await db.from('rate_limits').delete().eq('subject', 'u:' + uid);

    const rcKey = Deno.env.get('REVENUECAT_SECRET_API_KEY');
    if (rcKey) {
      try {
        const r = await fetch('https://api.revenuecat.com/v1/subscribers/' + encodeURIComponent(uid), {
          method: 'DELETE', headers: { Authorization: 'Bearer ' + rcKey },
        });
        if (!r.ok && r.status !== 404) log('delete-account', 'revenuecat delete failed', { status: r.status });
      } catch (e) { log('delete-account', 'revenuecat delete error', { error: String(e) }); }
    }

    const { error } = await db.auth.admin.deleteUser(uid);   // hard delete
    if (error) throw new Error('deleteUser: ' + error.message);
    log('delete-account', 'deleted', { anonymous: !!user.is_anonymous });
    return json(req, 200, { ok: true });
  } catch (e) {
    log('delete-account', 'error', { error: String(e && (e as Error).message || e) });
    return fail(req, 500, 'server');
  }
});

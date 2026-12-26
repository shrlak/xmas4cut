// POST /functions/v1/revenuecat-webhook   (called by RevenueCat, not by the app; verify_jwt = false)
// Keeps public.entitlements in sync with App Store / Google Play purchases so the server can enforce paid features.
// Auth: RevenueCat sends the Authorization header value you set in RevenueCat → Integrations → Webhooks;
//       it must equal the REVENUECAT_WEBHOOK_SECRET secret (either "<secret>" or "Bearer <secret>").
// The app must identify RevenueCat customers with the Supabase user id (Purchases.logIn({appUserID: user.id})).
// Best: also set REVENUECAT_SECRET_API_KEY (RevenueCat secret v1 key) — then every webhook re-reads the customer with
// GET /v1/subscribers/{id}, which RevenueCat recommends as the source of truth. Without it the event payload is used.
// https://www.revenuecat.com/docs/integrations/webhooks  ·  …/webhooks/event-types-and-fields
import { adminClient, fail, json, log, safeEqual } from '../_shared/mod.ts';
import { syncFromRest } from '../_shared/revenuecat.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
import { EVENT_PASS, EVENT_DAYS, DAY, baseId, type Row } from '../_shared/revenuecat.ts';

type RcEvent = {
  id?: string; type?: string; app_user_id?: string; original_app_user_id?: string; aliases?: string[];
  transferred_from?: string[]; transferred_to?: string[]; entitlement_ids?: string[] | null;
  product_id?: string; purchased_at_ms?: number | null; expiration_at_ms?: number | null;
  environment?: string; store?: string; cancel_reason?: string;
};

function authorized(req: Request): boolean {
  const secret = Deno.env.get('REVENUECAT_WEBHOOK_SECRET') || '';
  if (secret.length < 16) return false;                   // refuse everything until a real secret is set
  const got = (req.headers.get('Authorization') || '').trim();
  return safeEqual(got, secret) || safeEqual(got, 'Bearer ' + secret);
}

async function existingUsers(ids: string[]): Promise<string[]> {
  const db = adminClient();
  const out: string[] = [];
  for (const id of ids) {
    const { data, error } = await db.auth.admin.getUserById(id);
    if (!error && data && data.user) out.push(id);
  }
  return out;
}

/* ---------- fallback: event payload only ---------- */
async function applyEvent(ev: RcEvent, uids: string[]): Promise<void> {
  const db = adminClient();
  const now = Date.now();
  const type = ev.type || '';
  const ents = (ev.entitlement_ids || []).filter((x) => typeof x === 'string' && x.length <= 64);
  if (type === 'TRANSFER') {
    // Without the REST key we can't know the destination's expiry; revoke the source, the destination syncs on its next event.
    const from = (ev.transferred_from || []).filter((x) => UUID.test(x));
    if (from.length) await db.from('entitlements').delete().in('user_id', from);
    return;
  }
  if (!ents.length) return;
  const isPass = baseId(ev.product_id) === EVENT_PASS;
  let expires: number | null = ev.expiration_at_ms ?? null;
  if (isPass) expires = (ev.purchased_at_ms || now) + EVENT_DAYS * DAY;
  if (type === 'EXPIRATION') expires = Math.min(expires ?? now, now);
  if (type === 'CANCELLATION' && ev.cancel_reason === 'CUSTOMER_SUPPORT') expires = now;   // refund
  const grant = ['INITIAL_PURCHASE', 'RENEWAL', 'UNCANCELLATION', 'PRODUCT_CHANGE', 'NON_RENEWING_PURCHASE', 'SUBSCRIPTION_EXTENDED',
    'TEMPORARY_ENTITLEMENT_GRANT', 'REFUND_REVERSED', 'CANCELLATION', 'BILLING_ISSUE', 'EXPIRATION'].includes(type);
  if (!grant) return;
  const iso = new Date().toISOString();
  const rows: Row[] = [];
  for (const uid of uids) for (const ent of ents) {
    rows.push({ user_id: uid, entitlement: ent, expires_at: expires == null ? null : new Date(expires).toISOString(), product_id: ev.product_id || null, store: ev.store || null, environment: ev.environment || null, updated_at: iso });
  }
  if (rows.length) {
    const { error } = await db.from('entitlements').upsert(rows, { onConflict: 'user_id,entitlement' });
    if (error) throw new Error('upsert: ' + error.message);
  }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return fail(req, 405, 'method_not_allowed');
  if (!authorized(req)) return fail(req, 401, 'auth');
  let body: { event?: RcEvent } | null = null;
  try { body = await req.json(); } catch (_) { return fail(req, 400, 'bad_request'); }
  const ev = body && body.event;
  if (!ev || !ev.type) return fail(req, 400, 'bad_request');
  if (ev.type === 'TEST') return json(req, 200, { ok: true, test: true });
  try {
    const db = adminClient();
    if (ev.id) {
      // Idempotency: RevenueCat retries reuse the same event id.
      const { data: seen } = await db.from('revenuecat_events').select('id').eq('id', ev.id).maybeSingle();
      if (seen) return json(req, 200, { ok: true, duplicate: true });
    }
    const ids = [...new Set([ev.app_user_id, ev.original_app_user_id, ...(ev.aliases || []), ...(ev.transferred_to || []), ...(ev.transferred_from || [])]
      .filter((x): x is string => typeof x === 'string' && UUID.test(x)))];
    const uids = await existingUsers(ids);
    const rcKey = Deno.env.get('REVENUECAT_SECRET_API_KEY');
    if (rcKey) { for (const uid of uids) await syncFromRest(uid, rcKey); }
    else await applyEvent(ev, uids.filter((u) => !(ev.type === 'TRANSFER' && (ev.transferred_from || []).includes(u))));
    if (ev.id) await db.from('revenuecat_events').insert({ id: ev.id, type: ev.type, users: uids.length });
    log('revenuecat-webhook', 'ok', { type: ev.type, users: uids.length, rest: !!rcKey });
    return json(req, 200, { ok: true });
  } catch (e) {
    log('revenuecat-webhook', 'error', { type: ev.type, error: String(e && (e as Error).message || e) });
    return fail(req, 500, 'server');   // non-200 → RevenueCat retries (up to 5 times)
  }
});

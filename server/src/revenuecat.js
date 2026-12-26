// RevenueCat → entitlements (D1). https://www.revenuecat.com/docs/integrations/webhooks
// The app logs RevenueCat in with the Firebase uid (js/billing.js: Purchases.logIn({appUserID: uid})), so
// app_user_id / aliases are Firebase uids. Anonymous RevenueCat ids ($RCAnonymousID:…) are ignored.
import { HttpError, isSet, safeEqual, now, log } from './util.js';

const DAY = 86400000;
export const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const baseId = (p) => String(p || '').split(':')[0];
// 7-day non-renewing passes (pass_basic_7d / pass_event_7d / pass_pro_7d; event_pass_7d is the old id, still read).
// RevenueCat gives them no expiry, so it is worked out here: last purchase of that product + PASS_DAYS.
const DEFAULT_PASSES = ['pass_basic_7d', 'pass_event_7d', 'pass_pro_7d', 'event_pass_7d'];
export const passIds = (env) => {
  const list = isSet(env.PASS_PRODUCT_IDS) ? String(env.PASS_PRODUCT_IDS).split(',').map((x) => x.trim()).filter(Boolean) : DEFAULT_PASSES.slice();
  if (isSet(env.EVENT_PASS_PRODUCT_ID) && !list.includes(env.EVENT_PASS_PRODUCT_ID)) list.push(env.EVENT_PASS_PRODUCT_ID);
  return list;
};
const isPass = (env, productId) => passIds(env).includes(baseId(productId));
const passDays = (env) => Number(env.PASS_DAYS || env.EVENT_PASS_DAYS) || 7;
export const PAID = ['pro', 'event'];

export function webhookAuthorized(req, env) {
  const secret = String(env.REVENUECAT_WEBHOOK_SECRET || '');
  if (secret.length < 16 || !isSet(secret)) return false;     // refuse everything until a real secret is set
  const got = (req.headers.get('Authorization') || '').trim();
  return safeEqual(got, secret) || safeEqual(got, 'Bearer ' + secret);
}

async function upsertRows(env, rows) {
  if (!rows.length) return;
  const st = env.DB.prepare(`INSERT INTO entitlements (user_id, entitlement, expires_at, product_id, store, environment, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, entitlement) DO UPDATE SET expires_at = excluded.expires_at, product_id = excluded.product_id,
      store = excluded.store, environment = excluded.environment, updated_at = excluded.updated_at`);
  await env.DB.batch(rows.map((r) => st.bind(r.user_id, r.entitlement, r.expires_at, r.product_id, r.store, r.environment, r.updated_at)));
}

// Source of truth: GET /v1/subscribers/{id} (needs the secret REVENUECAT_SECRET_API_KEY).
export async function syncFromRest(env, uid) {
  const r = await fetch('https://api.revenuecat.com/v1/subscribers/' + encodeURIComponent(uid), { headers: { Authorization: 'Bearer ' + env.REVENUECAT_SECRET_API_KEY } });
  if (!r.ok) throw new Error('GET subscribers ' + r.status);
  const body = await r.json();
  const sub = (body && body.subscriber) || {};
  const t = now();
  const rows = [];
  for (const [ent, e] of Object.entries(sub.entitlements || {})) {
    if (!ent || ent.length > 64) continue;
    let expires = e && e.expires_date ? Date.parse(e.expires_date) : null;
    if (isPass(env, e && e.product_identifier)) {
      const prod = baseId(e && e.product_identifier);
      const buys = Object.entries(sub.non_subscriptions || {}).filter(([p]) => baseId(p) === prod).flatMap(([, l]) => l || []);
      const last = Math.max(0, ...buys.map((b) => Date.parse(b.purchase_date || '') || 0), Date.parse((e && e.purchase_date) || '') || 0);
      expires = (last || t) + passDays(env) * DAY;
    }
    rows.push({ user_id: uid, entitlement: ent, expires_at: Number.isFinite(expires) ? expires : null, product_id: (e && e.product_identifier) || null, store: null, environment: null, updated_at: t });
  }
  const keep = rows.map((x) => x.entitlement);
  if (keep.length) await env.DB.prepare(`DELETE FROM entitlements WHERE user_id = ? AND entitlement NOT IN (${keep.map(() => '?').join(',')})`).bind(uid, ...keep).run();
  else await env.DB.prepare('DELETE FROM entitlements WHERE user_id = ?').bind(uid).run();
  await upsertRows(env, rows);
}

// Fallback without the REST key: apply the event payload.
async function applyEvent(env, ev, uids) {
  const t = now();
  const type = ev.type || '';
  if (type === 'TRANSFER') {
    const from = (ev.transferred_from || []).filter((x) => typeof x === 'string' && UID_RE.test(x));
    if (from.length) await env.DB.prepare(`DELETE FROM entitlements WHERE user_id IN (${from.map(() => '?').join(',')})`).bind(...from).run();
    return;
  }
  const ents = (ev.entitlement_ids || []).filter((x) => typeof x === 'string' && x.length >= 1 && x.length <= 64);
  if (!ents.length) return;
  const grant = ['INITIAL_PURCHASE', 'RENEWAL', 'UNCANCELLATION', 'PRODUCT_CHANGE', 'NON_RENEWING_PURCHASE', 'SUBSCRIPTION_EXTENDED',
    'TEMPORARY_ENTITLEMENT_GRANT', 'REFUND_REVERSED', 'CANCELLATION', 'BILLING_ISSUE', 'EXPIRATION'];
  if (!grant.includes(type)) return;
  let expires = ev.expiration_at_ms == null ? null : Number(ev.expiration_at_ms);
  if (isPass(env, ev.product_id)) expires = (Number(ev.purchased_at_ms) || t) + passDays(env) * DAY;
  if (type === 'EXPIRATION') expires = Math.min(expires == null ? t : expires, t);
  if (type === 'CANCELLATION' && ev.cancel_reason === 'CUSTOMER_SUPPORT') expires = t;    // refund
  const rows = [];
  for (const uid of uids) for (const ent of ents) rows.push({ user_id: uid, entitlement: ent, expires_at: expires, product_id: ev.product_id || null, store: ev.store || null, environment: ev.environment || null, updated_at: t });
  await upsertRows(env, rows);
}

// onEvent: optional list of (env, ev) => Promise — e.g. wallet.js crediting consumable credit packs. They run for every new
// (not duplicate) verified event before entitlements; a throw makes the webhook answer 500, so RevenueCat retries.
export async function handleWebhook(req, env, onEvent) {
  if (!webhookAuthorized(req, env)) throw new HttpError(401, 'auth', 'bad webhook secret');
  let body;
  try { body = JSON.parse(await req.text()); } catch (e) { throw new HttpError(400, 'bad_request', 'invalid json'); }
  const ev = body && body.event;
  if (!ev || typeof ev.type !== 'string') throw new HttpError(400, 'bad_request', 'no event');
  if (ev.type === 'TEST') return { ok: true, test: true };
  if (ev.id) {
    const seen = await env.DB.prepare('SELECT id FROM revenuecat_events WHERE id = ?').bind(String(ev.id)).first();
    if (seen) return { ok: true, duplicate: true };
  }
  for (const fn of onEvent || []) await fn(env, ev);
  const uids = [...new Set([ev.app_user_id, ev.original_app_user_id, ...(ev.aliases || []), ...(ev.transferred_to || []), ...(ev.transferred_from || [])]
    .filter((x) => typeof x === 'string' && UID_RE.test(x)))];
  if (isSet(env.REVENUECAT_SECRET_API_KEY)) { for (const uid of uids) await syncFromRest(env, uid); }
  else await applyEvent(env, ev, uids.filter((u) => !(ev.type === 'TRANSFER' && (ev.transferred_from || []).includes(u))));
  if (ev.id) await env.DB.prepare('INSERT OR IGNORE INTO revenuecat_events (id, type, users, received_at) VALUES (?, ?, ?, ?)').bind(String(ev.id), ev.type, uids.length, now()).run();
  log('revenuecat-webhook', 'ok', { type: ev.type, users: uids.length, rest: isSet(env.REVENUECAT_SECRET_API_KEY) });
  return { ok: true };
}

export async function isEntitled(env, uid) {
  const check = async () => !!(await env.DB.prepare(`SELECT 1 AS x FROM entitlements WHERE user_id = ? AND entitlement IN ('pro', 'event')
    AND (expires_at IS NULL OR expires_at > ?) LIMIT 1`).bind(uid, now()).first());
  if (await check()) return true;
  if (!isSet(env.REVENUECAT_SECRET_API_KEY)) return false;
  try { await syncFromRest(env, uid); } catch (e) { log('entitlements', 'revenuecat sync failed', { error: String(e && e.message) }); return false; }
  return check();
}

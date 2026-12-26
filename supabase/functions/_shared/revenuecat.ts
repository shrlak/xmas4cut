// RevenueCat helpers shared by revenuecat-webhook and the entitlement check.
import { adminClient } from './mod.ts';

export const EVENT_PASS = Deno.env.get('EVENT_PASS_PRODUCT_ID') || 'event_pass_7d';
export const EVENT_DAYS = Number(Deno.env.get('EVENT_PASS_DAYS')) || 7;
export const DAY = 86400000;
export const baseId = (p: unknown) => String(p || '').split(':')[0];
export type Row = { user_id: string; entitlement: string; expires_at: string | null; product_id: string | null; store: string | null; environment: string | null; updated_at: string };

/* ---------- source of truth: RevenueCat REST ---------- */
export async function syncFromRest(uid: string, key: string): Promise<void> {
  const r = await fetch('https://api.revenuecat.com/v1/subscribers/' + encodeURIComponent(uid), { headers: { Authorization: 'Bearer ' + key } });
  if (!r.ok) throw new Error('GET subscribers ' + r.status);
  const body = await r.json() as { subscriber?: { entitlements?: Record<string, { expires_date?: string | null; product_identifier?: string; purchase_date?: string }>; non_subscriptions?: Record<string, Array<{ purchase_date?: string; store?: string; is_sandbox?: boolean }>> } };
  const sub = body.subscriber || {};
  const now = new Date().toISOString();
  const rows: Row[] = [];
  for (const [ent, e] of Object.entries(sub.entitlements || {})) {
    let expires: string | null = e.expires_date || null;
    if (baseId(e.product_identifier) === EVENT_PASS) {
      // Non-renewing pass: RevenueCat never expires it, so expiry = latest purchase + EVENT_DAYS.
      const buys = Object.entries(sub.non_subscriptions || {}).filter(([p]) => baseId(p) === EVENT_PASS).flatMap(([, list]) => list || []);
      const last = Math.max(0, ...buys.map((b) => Date.parse(b.purchase_date || '') || 0), Date.parse(e.purchase_date || '') || 0);
      expires = new Date((last || Date.now()) + EVENT_DAYS * DAY).toISOString();
    }
    rows.push({ user_id: uid, entitlement: ent, expires_at: expires, product_id: e.product_identifier || null, store: null, environment: null, updated_at: now });
  }
  const db = adminClient();
  const keep = rows.map((x) => x.entitlement);
  // Remove entitlements RevenueCat no longer reports (e.g. after a TRANSFER to another user).
  let del = db.from('entitlements').delete().eq('user_id', uid);
  if (keep.length) del = del.not('entitlement', 'in', '(' + keep.map((k) => '"' + k.replace(/"/g, '') + '"').join(',') + ')');
  const { error: de } = await del;
  if (de) throw new Error('delete: ' + de.message);
  if (rows.length) {
    const { error } = await db.from('entitlements').upsert(rows, { onConflict: 'user_id,entitlement' });
    if (error) throw new Error('upsert: ' + error.message);
  }
}


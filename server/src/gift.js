// Moment Cut · 긁어서 공개 (scratch-reveal gift link) — Workers Free plan only, no card needed.
//
// After saving a 4-cut, the sender uploads it with a short note; the receiver opens <site>?gift=<id> and scratches a
// card to reveal the photo. Same storage as relay.js (D1 database SOCIAL_DB, table gifts, shared byte / daily counters
// and caps — see relay.js for the free-plan limits and sources). Gifts expire after GIFT_DAYS (default 30, max 90).
// The scratch card is only a reveal effect: anyone with the link can see the photo; the id is 128-bit random.
//
//   POST /v1/gift-create?note=<≤80>&from=<≤16>&cover=<gold|snow|hanji|rose>&days=<n>   body = image/jpeg ≤ 400 KB
//                                       signed in (anonymous ok)              → {giftId, expiresAt, viewUrl}
//   POST /v1/gift-view   {giftId}       anyone with the id (no token needed)  → {gift: {note, from, cover, w, h, createdAt, expiresAt, opened}, path, owner}
//   POST /v1/gift-mine   {}             signed in                              → {gifts}
//   POST /v1/gift-delete {giftId}       owner                                  → {ok}
//   GET  /gift/<id>.jpg                 anyone with the id                     → the JPEG
// Plugged into index.js as a route module (MODULES): routes, http, cleanup, deleteUser.
import { HttpError, log, now, randomToken } from './util.js';
import { limitBy } from './limits.js';
import { DAY, ID_RE, S, addCounter, caps, clean, imageResponse, pageUrl, readPhoto } from './relay.js';

export const COVERS = ['gold', 'snow', 'hanji', 'rose'];
export const LIMITS = {
  giftCreate: { user: [20, 3600], ip: [60, 3600] },
  giftView: { ip: [240, 600] },
  giftImage: { ip: [900, 600] },
  giftMine: { user: [60, 600] },
  giftDelete: { user: [120, 3600] }
};
const num = (v, d, lo, hi) => { const n = Number(v); return v != null && String(v).trim() !== '' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : d; };
const limit = (req, env, name, who) => limitBy(req, env, name, who, LIMITS[name]);
const pub = (g) => ({ id: g.id, note: g.note, from: g.from_name, cover: g.cover, w: g.w, h: g.h, createdAt: g.created_at, expiresAt: g.expires_at, opened: !!g.opened_at });

async function create(req, env, _body, who) {
  const db = S(env), C = caps(env), t = now();
  const q = new URL(req.url).searchParams;
  await limit(req, env, 'giftCreate', who);
  const act = await db.prepare('SELECT COUNT(*) AS n FROM gifts WHERE owner_id = ? AND expires_at > ?').bind(who.uid, t).first();
  if (act && act.n >= C.giftActive) throw new HttpError(409, 'too_many', 'too many gift links');
  const P = await readPhoto(req, env, db, C);
  const cover = COVERS.includes(q.get('cover')) ? q.get('cover') : 'gold';
  const days = num(q.get('days'), C.giftDays, 1, C.giftDays);
  const id = randomToken(16), expiresAt = t + days * DAY;
  try {
    await db.batch([
      db.prepare('INSERT INTO gifts (id, owner_id, note, from_name, cover, w, h, size, stored, created_at, expires_at, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, who.uid, clean(q.get('note') || '', 80), clean(q.get('from') || '', 16), cover, P.info.w, P.info.h, P.buf.length, P.data.length, t, expiresAt, P.data),
      addCounter(db, P.day, 1),
      addCounter(db, 'bytes', P.data.length)
    ]);
  } catch (e) {
    log('gift-create', 'insert failed', { error: String(e && e.message || e) });
    throw new HttpError(503, 'storage_busy', 'could not store the photo, try again later');
  }
  return { giftId: id, expiresAt, viewUrl: pageUrl(env, 'gift', id) };
}

async function view(req, env, body, who) {
  const db = S(env);
  await limit(req, env, 'giftView', who);
  const id = String(body.giftId || '');
  if (!ID_RE.test(id)) throw new HttpError(400, 'bad_request', 'giftId');
  const t = now();
  const g = await db.prepare('SELECT id, owner_id, note, from_name, cover, w, h, created_at, expires_at, opened_at FROM gifts WHERE id = ? AND expires_at > ?').bind(id, t).first();
  if (!g) throw new HttpError(404, 'not_found', 'gift not found');
  const owner = !!(who && who.uid === g.owner_id);
  if (!owner && !g.opened_at && body.opened === true) {
    await db.prepare('UPDATE gifts SET opened_at = ? WHERE id = ? AND opened_at IS NULL').bind(t, id).run();
    g.opened_at = t;
  }
  return { gift: pub(g), path: '/gift/' + id + '.jpg', owner };
}

async function mine(req, env, _body, who) {
  const db = S(env);
  await limit(req, env, 'giftMine', who);
  const rows = await db.prepare('SELECT id, note, from_name, cover, w, h, created_at, expires_at, opened_at FROM gifts WHERE owner_id = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 50')
    .bind(who.uid, now()).all();
  return { gifts: (rows.results || []).map((g) => Object.assign(pub(g), { viewUrl: pageUrl(env, 'gift', g.id) })) };
}

async function del(req, env, body, who) {
  const db = S(env);
  await limit(req, env, 'giftDelete', who);
  const id = String(body.giftId || '');
  if (!ID_RE.test(id)) throw new HttpError(400, 'bad_request', 'giftId');
  const g = await db.prepare('DELETE FROM gifts WHERE id = ? AND owner_id = ? RETURNING stored').bind(id, who.uid).first();
  if (!g) throw new HttpError(404, 'not_found', 'gift not found or not yours');
  await addCounter(db, 'bytes', -g.stored).run();
  return { ok: true };
}

async function image(req, env, m) {
  const db = S(env);
  await limit(req, env, 'giftImage', null);
  const r = await db.prepare('SELECT data FROM gifts WHERE id = ? AND expires_at > ?').bind(m[1], now()).first();
  if (!r || typeof r.data !== 'string') throw new HttpError(404, 'not_found', 'no such gift');
  return imageResponse(req, env, r.data, 'momentcut-gift.jpg', 3600);
}

export const routes = {
  'gift-create': { fn: create, auth: 'required', raw: true },
  'gift-view': { fn: view, auth: 'optional' },
  'gift-mine': { fn: mine, auth: 'required' },
  'gift-delete': { fn: del, auth: 'required' }
};
export const http = [
  { methods: ['GET', 'HEAD'], match: /^\/gift\/([A-Za-z0-9_-]{22})\.jpg$/, fn: image }
];

export async function cleanup(env) {
  if (!env.SOCIAL_DB) return;
  const db = env.SOCIAL_DB, t = now();
  const exp = await db.prepare('SELECT COALESCE(SUM(stored), 0) AS b FROM gifts WHERE expires_at <= ?').bind(t).first();
  await db.batch([
    db.prepare('DELETE FROM gifts WHERE expires_at <= ?').bind(t),
    addCounter(db, 'bytes', -((exp && exp.b) || 0))
  ]);
}

export async function deleteUser(env, uid) {
  if (!env.SOCIAL_DB || !uid) return;
  const db = env.SOCIAL_DB;
  const own = await db.prepare('SELECT COALESCE(SUM(stored), 0) AS b FROM gifts WHERE owner_id = ?').bind(uid).first();
  await db.batch([
    db.prepare('DELETE FROM gifts WHERE owner_id = ?').bind(uid),
    addCounter(db, 'bytes', -((own && own.b) || 0))
  ]);
}

export const _test = { COVERS, pub };

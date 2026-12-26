// Moment Cut · 릴레이 네컷 (relay 4-cut) — Workers Free plan only, no card needed.
//
// The host picks a frame and gets a link (?relay=<id>). Each friend opens it on their own phone whenever they like, takes
// ONE cut and uploads it here (4, 6 or 9 slots, from the frame's layout); once every slot is filled (or the host closes it), everyone with the link sees the
// finished 4-cut, composed on their own device from the frame cfg stored with the relay.
//
// Storage: its own D1 database (binding SOCIAL_DB, "moment-cut-social", migrations in migrations-social/), shared with
// gift.js (선물 링크). Not Workers KV: message.js already budgets most of the account's 1,000 KV writes/day and 1 GB.
// Not ALBUM_DB: a separate database keeps its own 500 MB cap and can be wiped without touching event albums.
// Free-plan limits (Cloudflare docs, checked 2026-12-26 — same pages album.js cites):
//   D1  https://developers.cloudflare.com/d1/platform/limits/   500 MB per database, 10 databases per account (5 GB total),
//       2,000,000 bytes per row / string / BLOB, 100 bound parameters per query, 1,000 queries per Worker invocation.
//       https://developers.cloudflare.com/d1/platform/pricing/  Free: 5 million rows read/day, 100,000 rows written/day,
//       reset at 00:00 UTC; over the limit, queries fail until the reset.
// Caps (wrangler.toml [vars], safe defaults; shared with gift.js):
//   SOCIAL_PHOTO_MAX_KB 400   one cut / gift JPEG (stored base64 ≈ 546 KB, far below the 2 MB row limit)
//   SOCIAL_MAX_BYTES 400 MB   all stored photo text in SOCIAL_DB together (of the 500 MB database cap)
//   SOCIAL_DAILY_UPLOADS 1500 cuts + gifts per UTC day, all users (≈6 rows written each ≈ 9,000 of the 100,000/day)
//   RELAY_DAYS 30             relays expire (max 90); the daily cron deletes them and their cuts
//   RELAY_MAX_ACTIVE 20       open relays per account
//
//   POST /v1/relay-create {title, cfg, multi, days}               signed in (anonymous ok)  → {relayId, expiresAt, viewUrl, slots}
//   POST /v1/relay-cut?relay=<id>&slot=<0..n-1|-1>&name=<nick>       body = image/jpeg ≤ 400 KB → {slot, cutId, count, done}
//   POST /v1/relay-view   {relayId}                                anyone with the id         → {relay, cuts, host}
//   POST /v1/relay-mine   {}                                       signed in                  → {relays}
//   POST /v1/relay-manage {relayId, action, slot?}                 host (or a cut's author for 'remove-cut')
//        action: 'close' | 'reopen' | 'delete' | 'remove-cut' | 'multi' (+ on: bool)        → {ok, relay?}
//   GET  /relay/<relayId>/<cutId>.jpg                              anyone with both ids       → the JPEG
// Relay ids are 128-bit random (22 chars base64url), cut ids 96-bit (16 chars).
// Plugged into index.js as a route module (MODULES): routes, http, health, cleanup, deleteUser.
import { HttpError, b64Decode, corsHeaders, isSet, log, now, randomToken } from './util.js';
import { limitBy, ipSubject } from './limits.js';
import { jpegInfo } from './album.js';

export const SCHEMA_SQL = `-- 릴레이 네컷 + 선물 링크 (server/src/relay.js, server/src/gift.js). Their own D1 database (binding SOCIAL_DB), apply with:
--   npx wrangler d1 migrations apply moment-cut-social --remote
CREATE TABLE IF NOT EXISTS relays (
  id          TEXT    PRIMARY KEY CHECK (length(id) = 22),
  host_id     TEXT    NOT NULL,
  title       TEXT    NOT NULL DEFAULT '',
  cfg         TEXT    NOT NULL,                           -- the frame (portable cfg JSON, ≤ 48 KB)
  slots       INTEGER NOT NULL DEFAULT 4,                 -- photos in the layout: 4, 6 or 9
  multi       INTEGER NOT NULL DEFAULT 0,                 -- 1 = one person may fill more than one slot
  cut_count   INTEGER NOT NULL DEFAULT 0,
  bytes       INTEGER NOT NULL DEFAULT 0,                 -- stored (base64) bytes of its cuts
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  closed_at   INTEGER,                                    -- host closed it (finished with what is there)
  done_at     INTEGER                                     -- every slot filled
);
CREATE INDEX IF NOT EXISTS relays_host ON relays (host_id);
CREATE INDEX IF NOT EXISTS relays_expires ON relays (expires_at);

CREATE TABLE IF NOT EXISTS relay_cuts (
  relay_id    TEXT    NOT NULL,
  slot        INTEGER NOT NULL CHECK (slot >= 0 AND slot < 12),
  id          TEXT    NOT NULL CHECK (length(id) = 16),
  author      TEXT    NOT NULL,                           -- Firebase uid of the friend who took it
  name        TEXT    NOT NULL DEFAULT '',
  w           INTEGER NOT NULL,
  h           INTEGER NOT NULL,
  size        INTEGER NOT NULL,
  stored      INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  data        TEXT    NOT NULL,                           -- base64 JPEG
  PRIMARY KEY (relay_id, slot)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS relay_cuts_author ON relay_cuts (author);

CREATE TABLE IF NOT EXISTS gifts (
  id          TEXT    PRIMARY KEY CHECK (length(id) = 22),
  owner_id    TEXT    NOT NULL,
  note        TEXT    NOT NULL DEFAULT '',
  from_name   TEXT    NOT NULL DEFAULT '',
  cover       TEXT    NOT NULL DEFAULT 'gold',
  w           INTEGER NOT NULL,
  h           INTEGER NOT NULL,
  size        INTEGER NOT NULL,
  stored      INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  opened_at   INTEGER,
  data        TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS gifts_owner ON gifts (owner_id);
CREATE INDEX IF NOT EXISTS gifts_expires ON gifts (expires_at);

-- 'bytes' = stored bytes of all relay cuts and gifts; 'up:<YYYY-MM-DD>' = uploads that UTC day.
CREATE TABLE IF NOT EXISTS social_counters (
  k  TEXT    PRIMARY KEY,
  n  INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
`;

export const LIMITS = {
  relayCreate: { user: [20, 3600], ip: [60, 3600] },
  relayCut: { user: [30, 3600], ip: [120, 3600] },
  relayView: { ip: [240, 600] },
  relayImage: { ip: [1500, 600] },
  relayMine: { user: [60, 600] },
  relayManage: { user: [120, 3600] }
};
export const DAY = 86400000;
export const ID_RE = /^[A-Za-z0-9_-]{22}$/;
export const CID_RE = /^[A-Za-z0-9_-]{16}$/;
// Photos per layout (index.html LAYOUTS): 4컷 strip/wide/square, 6컷 grid6/grid6w, 9컷 grid9.
export const LAYOUT_SLOTS = { strip: 4, wide: 4, square: 4, grid6: 6, grid6w: 6, grid9: 9 };
const MAX_CFG = 48 * 1024;

const num = (v, d, lo, hi) => { const n = Number(v); return v != null && String(v).trim() !== '' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : d; };
export function caps(env) {
  return {
    maxPhotoBytes: num(env.SOCIAL_PHOTO_MAX_KB, 400, 50, 1200) * 1024,
    maxBytes: num(env.SOCIAL_MAX_BYTES, 400 * 1024 * 1024, 1, 470 * 1024 * 1024),
    dailyUploads: num(env.SOCIAL_DAILY_UPLOADS, 1500, 1, 12000),
    relayDays: num(env.RELAY_DAYS, 30, 1, 90),
    relayActive: num(env.RELAY_MAX_ACTIVE, 20, 1, 200),
    giftDays: num(env.GIFT_DAYS, 30, 1, 90),
    giftActive: num(env.GIFT_MAX_ACTIVE, 30, 1, 300)
  };
}
export const dayKey = (t) => new Date(t).toISOString().slice(0, 10);
export const clean = (v, n) => (typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n) : '');
export const S = (env) => { if (!env.SOCIAL_DB || typeof env.SOCIAL_DB.prepare !== 'function') throw new HttpError(503, 'not_configured', 'SOCIAL_DB binding missing'); return env.SOCIAL_DB; };
const limit = (req, env, name, who) => limitBy(req, env, name, who, LIMITS[name]);

export async function counter(db, k) { const r = await db.prepare('SELECT n FROM social_counters WHERE k = ?').bind(k).first(); return (r && r.n) || 0; }
export const addCounter = (db, k, d) => db.prepare('INSERT INTO social_counters (k, n) VALUES (?, MAX(0, ?)) ON CONFLICT (k) DO UPDATE SET n = MAX(0, n + ?)').bind(k, d, d);

export function b64(u8) {
  let bin = '';
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(bin);
}
// Reads an image/jpeg body (≤ max), checks it is a real JPEG and that today's upload budget and the storage cap allow
// it. Returns {buf, info, data (base64), day}. Nothing is written yet.
export async function readPhoto(req, env, db, C) {
  const ct = String(req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (ct !== 'image/jpeg') throw new HttpError(415, 'bad_request', 'image/jpeg only');
  const max = C.maxPhotoBytes;
  const len = Number(req.headers.get('content-length') || 0);
  if (len > max) throw new HttpError(413, 'too_large', 'photo larger than ' + Math.round(max / 1024) + ' KB', { maxBytes: max });
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.length > max) throw new HttpError(413, 'too_large', 'photo larger than ' + Math.round(max / 1024) + ' KB', { maxBytes: max });
  const info = jpegInfo(buf);
  if (!info) throw new HttpError(400, 'bad_request', 'not a JPEG photo');
  const t = now(), day = 'up:' + dayKey(t);
  if ((await counter(db, day)) >= C.dailyUploads) throw new HttpError(429, 'daily_limit', 'daily upload limit reached', { retryAfter: Math.ceil((DAY - (t % DAY)) / 1000) });
  const data = b64(buf);
  if ((await counter(db, 'bytes')) + data.length > C.maxBytes) throw new HttpError(507, 'storage_full', 'storage is full');
  return { buf, info, data, day };
}
export function imageResponse(req, env, data, name, maxAge) {
  return new Response(req.method === 'HEAD' ? null : b64Decode(data), { status: 200, headers: Object.assign({}, corsHeaders(req, env), {
    'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=' + (maxAge || 3600) + ', immutable', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'", 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'cross-origin',
    'Content-Disposition': 'inline; filename="' + name + '"' }) });
}
// Public page the link opens: <site>?<param>=<id>
export function pageUrl(env, param, id) {
  const base = isSet(env.SOCIAL_VIEW_URL) ? String(env.SOCIAL_VIEW_URL).trim()
    : isSet(env.ALBUM_VIEW_URL) ? String(env.ALBUM_VIEW_URL).trim()
      : (isSet(env.WEB_RETURN_URLS) ? String(env.WEB_RETURN_URLS).split(',')[0].trim() : '');
  if (!/^https:\/\/[^\s?#]+$/.test(base)) return null;
  return base + '?' + param + '=' + id;
}

/* ---------- frame cfg: a JSON object, small, nothing that points at another device ---------- */
export function portableCfg(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, 'bad_request', 'cfg');
  let c;
  try { c = JSON.parse(JSON.stringify(raw)); } catch (e) { throw new HttpError(400, 'bad_request', 'cfg'); }
  delete c.overlay;                                   // frame pictures live in the host's IndexedDB
  if (c.logo && !(c.logo && typeof c.logo.src === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(c.logo.src) && c.logo.src.length <= 40000)) delete c.logo;
  if (!Object.prototype.hasOwnProperty.call(LAYOUT_SLOTS, c.layout)) c.layout = 'strip';
  const s = JSON.stringify(c);
  if (s.length > MAX_CFG) throw new HttpError(413, 'bad_request', 'cfg too large');
  if (/<\/?script|javascript:/i.test(s)) throw new HttpError(400, 'bad_request', 'cfg');
  return s;
}

const isOpen = (r, t) => !r.closed_at && !r.done_at && r.expires_at > t;
function pub(r) {
  let cfg = null;
  try { cfg = JSON.parse(r.cfg); } catch (e) { cfg = null; }
  return { id: r.id, title: r.title, cfg, slots: r.slots, multi: !!r.multi, count: r.cut_count, createdAt: r.created_at, expiresAt: r.expires_at,
    closed: !!r.closed_at, done: !!r.done_at || r.cut_count >= r.slots, finished: !!(r.closed_at || r.done_at || r.cut_count >= r.slots) };
}
async function getRelay(db, id) {
  if (!ID_RE.test(String(id || ''))) throw new HttpError(400, 'bad_request', 'relayId');
  const r = await db.prepare('SELECT * FROM relays WHERE id = ?').bind(id).first();
  if (!r || r.expires_at <= now()) throw new HttpError(404, 'not_found', 'relay not found');
  return r;
}

/* ---------- routes ---------- */
async function create(req, env, body, who) {
  const db = S(env), C = caps(env), t = now();
  await limit(req, env, 'relayCreate', who);
  const act = await db.prepare('SELECT COUNT(*) AS n FROM relays WHERE host_id = ? AND expires_at > ?').bind(who.uid, t).first();
  if (act && act.n >= C.relayActive) throw new HttpError(409, 'too_many', 'too many open relays');
  const cfg = portableCfg(body.cfg);
  const days = num(body.days, C.relayDays, 1, C.relayDays);
  const slots = LAYOUT_SLOTS[JSON.parse(cfg).layout];
  const id = randomToken(16), expiresAt = t + days * DAY;
  await db.prepare('INSERT INTO relays (id, host_id, title, cfg, slots, multi, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, who.uid, clean(body.title, 30) || '릴레이 네컷', cfg, slots, body.multi ? 1 : 0, t, expiresAt).run();
  return { relayId: id, expiresAt, viewUrl: pageUrl(env, 'relay', id), slots };
}

async function cut(req, env, _body, who) {
  const db = S(env), C = caps(env), t = now();
  const q = new URL(req.url).searchParams;
  const r = await getRelay(db, q.get('relay'));
  if (!isOpen(r, t)) throw new HttpError(409, r.done_at || r.cut_count >= r.slots ? 'relay_full' : 'relay_closed', 'relay is not taking cuts');
  await limit(req, env, 'relayCut', who);
  let slot = q.has('slot') ? Number(q.get('slot')) : -1;
  if (!Number.isInteger(slot) || slot < -1 || slot >= r.slots) throw new HttpError(400, 'bad_request', 'slot');
  const name = clean(q.get('name') || '', 12);
  if (!r.multi) {
    const mine = await db.prepare('SELECT slot FROM relay_cuts WHERE relay_id = ? AND author = ? LIMIT 1').bind(r.id, who.uid).first();
    if (mine) throw new HttpError(409, 'already_in', 'you already filled a slot', { slot: mine.slot });
  }
  const P = await readPhoto(req, env, db, C);
  const taken = (await db.prepare('SELECT slot FROM relay_cuts WHERE relay_id = ?').bind(r.id).all()).results.map((x) => x.slot);
  if (slot === -1) { slot = [...Array(r.slots).keys()].find((i) => !taken.includes(i)); if (slot == null) throw new HttpError(409, 'relay_full', 'every slot is filled'); }
  else if (taken.includes(slot)) throw new HttpError(409, 'slot_taken', 'slot already filled');
  const cid = randomToken(12);
  try {
    // The primary key (relay_id, slot) makes two friends racing for one slot safe: the second insert fails.
    await db.batch([
      db.prepare('INSERT INTO relay_cuts (relay_id, slot, id, author, name, w, h, size, stored, created_at, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(r.id, slot, cid, who.uid, name, P.info.w, P.info.h, P.buf.length, P.data.length, t, P.data),
      db.prepare('UPDATE relays SET cut_count = cut_count + 1, bytes = bytes + ?, done_at = CASE WHEN cut_count + 1 >= slots THEN ? ELSE done_at END WHERE id = ?').bind(P.data.length, t, r.id),
      addCounter(db, P.day, 1),
      addCounter(db, 'bytes', P.data.length)
    ]);
  } catch (e) {
    if (/UNIQUE|PRIMARY|constraint/i.test(String(e && e.message))) throw new HttpError(409, 'slot_taken', 'slot already filled');
    log('relay-cut', 'insert failed', { error: String(e && e.message || e) });
    throw new HttpError(503, 'storage_busy', 'could not store the photo, try again later');
  }
  const after = await db.prepare('SELECT cut_count, slots FROM relays WHERE id = ?').bind(r.id).first();
  return { slot, cutId: cid, count: after ? after.cut_count : taken.length + 1, done: !!after && after.cut_count >= after.slots };
}

async function view(req, env, body, who) {
  const db = S(env);
  await limit(req, env, 'relayView', who);
  const r = await getRelay(db, body.relayId);
  const rows = await db.prepare('SELECT slot, id, author, name, w, h, created_at FROM relay_cuts WHERE relay_id = ? ORDER BY slot').bind(r.id).all();
  const cuts = (rows.results || []).map((c) => ({ slot: c.slot, id: c.id, name: c.name, w: c.w, h: c.h, ts: c.created_at, path: '/relay/' + r.id + '/' + c.id + '.jpg', mine: !!(who && who.uid === c.author) }));
  return { relay: pub(r), cuts, host: !!(who && who.uid === r.host_id), viewUrl: pageUrl(env, 'relay', r.id) };
}

async function mine(req, env, _body, who) {
  const db = S(env);
  await limit(req, env, 'relayMine', who);
  const t = now();
  const rows = await db.prepare(`SELECT * FROM relays WHERE expires_at > ? AND (host_id = ? OR id IN (SELECT relay_id FROM relay_cuts WHERE author = ?))
    ORDER BY created_at DESC LIMIT 50`).bind(t, who.uid, who.uid).all();
  return { relays: (rows.results || []).map((r) => Object.assign(pub(r), { host: r.host_id === who.uid, viewUrl: pageUrl(env, 'relay', r.id), cfg: undefined })) };
}

async function removeRows(db, relayId) {
  const own = await db.prepare('SELECT bytes FROM relays WHERE id = ?').bind(relayId).first();
  return [
    db.prepare('DELETE FROM relay_cuts WHERE relay_id = ?').bind(relayId),
    db.prepare('DELETE FROM relays WHERE id = ?').bind(relayId),
    addCounter(db, 'bytes', -((own && own.bytes) || 0))
  ];
}

async function manage(req, env, body, who) {
  const db = S(env);
  await limit(req, env, 'relayManage', who);
  const r = await getRelay(db, body.relayId);
  const action = String(body.action || '');
  const host = r.host_id === who.uid;
  if (action === 'remove-cut') {
    const slot = Number(body.slot);
    if (!Number.isInteger(slot) || slot < 0 || slot >= r.slots) throw new HttpError(400, 'bad_request', 'slot');
    const c = await db.prepare('SELECT author, stored FROM relay_cuts WHERE relay_id = ? AND slot = ?').bind(r.id, slot).first();
    if (!c) throw new HttpError(404, 'not_found', 'no cut in that slot');
    if (!host && c.author !== who.uid) throw new HttpError(403, 'forbidden', 'not your cut');
    await db.batch([
      db.prepare('DELETE FROM relay_cuts WHERE relay_id = ? AND slot = ?').bind(r.id, slot),
      db.prepare('UPDATE relays SET cut_count = MAX(0, cut_count - 1), bytes = MAX(0, bytes - ?), done_at = NULL WHERE id = ?').bind(c.stored, r.id),
      addCounter(db, 'bytes', -c.stored)
    ]);
  } else {
    if (!host) throw new HttpError(404, 'not_found', 'relay not found or not yours');
    if (action === 'close') await db.prepare('UPDATE relays SET closed_at = ? WHERE id = ? AND closed_at IS NULL').bind(now(), r.id).run();
    else if (action === 'reopen') await db.prepare('UPDATE relays SET closed_at = NULL WHERE id = ?').bind(r.id).run();
    else if (action === 'multi') await db.prepare('UPDATE relays SET multi = ? WHERE id = ?').bind(body.on ? 1 : 0, r.id).run();
    else if (action === 'delete') { await db.batch(await removeRows(db, r.id)); return { ok: true }; }
    else throw new HttpError(400, 'bad_request', 'action');
  }
  const after = await db.prepare('SELECT * FROM relays WHERE id = ?').bind(r.id).first();
  return { ok: true, relay: after ? pub(after) : null };
}

async function image(req, env, m) {
  const db = S(env);
  await limit(req, env, 'relayImage', null);
  const r = await db.prepare(`SELECT c.data FROM relay_cuts c JOIN relays r ON r.id = c.relay_id
    WHERE c.relay_id = ? AND c.id = ? AND r.expires_at > ?`).bind(m[1], m[2], now()).first();
  if (!r || typeof r.data !== 'string') throw new HttpError(404, 'not_found', 'no such cut');
  return imageResponse(req, env, r.data, 'momentcut-relay-' + m[2].slice(0, 8) + '.jpg', 86400);
}

/* ---------- route-module interface (index.js MODULES) ---------- */
export const routes = {
  'relay-create': { fn: create, auth: 'required' },
  'relay-cut': { fn: cut, auth: 'required', raw: true },
  'relay-view': { fn: view, auth: 'optional' },
  'relay-mine': { fn: mine, auth: 'required' },
  'relay-manage': { fn: manage, auth: 'required' }
};
export const http = [
  { methods: ['GET', 'HEAD'], match: /^\/relay\/([A-Za-z0-9_-]{22})\/([A-Za-z0-9_-]{16})\.jpg$/, fn: image }
];
export function health(env) { return { social: !!(env.SOCIAL_DB && typeof env.SOCIAL_DB.prepare === 'function') }; }

// Daily cron: expired relays and their cuts go; old day counters go (gift.js cleans its own rows).
export async function cleanup(env) {
  if (!env.SOCIAL_DB) return;
  const db = env.SOCIAL_DB, t = now();
  const exp = await db.prepare('SELECT COALESCE(SUM(bytes), 0) AS b FROM relays WHERE expires_at <= ?').bind(t).first();
  await db.batch([
    db.prepare('DELETE FROM relay_cuts WHERE relay_id IN (SELECT id FROM relays WHERE expires_at <= ?)').bind(t),
    db.prepare('DELETE FROM relays WHERE expires_at <= ?').bind(t),
    addCounter(db, 'bytes', -((exp && exp.b) || 0)),
    db.prepare("DELETE FROM social_counters WHERE k LIKE 'up:%' AND k < ?").bind('up:' + dayKey(t - 3 * DAY))
  ]);
}

// Account deletion: the user's relays (with every friend's cut in them) and the user's cuts in other people's relays go.
export async function deleteUser(env, uid) {
  if (!env.SOCIAL_DB || !uid) return;
  const db = env.SOCIAL_DB;
  const own = await db.prepare('SELECT COALESCE(SUM(bytes), 0) AS b FROM relays WHERE host_id = ?').bind(uid).first();
  const theirs = (await db.prepare(`SELECT relay_id, COUNT(*) AS n, COALESCE(SUM(stored), 0) AS b FROM relay_cuts
    WHERE author = ? AND relay_id NOT IN (SELECT id FROM relays WHERE host_id = ?) GROUP BY relay_id LIMIT 400`).bind(uid, uid).all()).results || [];
  const stmts = [
    db.prepare('DELETE FROM relay_cuts WHERE relay_id IN (SELECT id FROM relays WHERE host_id = ?)').bind(uid),
    db.prepare('DELETE FROM relays WHERE host_id = ?').bind(uid)
  ];
  let freed = (own && own.b) || 0;
  for (const c of theirs) {
    stmts.push(db.prepare('UPDATE relays SET cut_count = MAX(0, cut_count - ?), bytes = MAX(0, bytes - ?), done_at = NULL WHERE id = ?').bind(c.n, c.b, c.relay_id));
    freed += c.b;
  }
  stmts.push(addCounter(db, 'bytes', -freed));
  stmts.push(db.prepare('DELETE FROM relay_cuts WHERE author = ?').bind(uid));
  await db.batch(stmts);
}

export const _test = { caps, portableCfg, pageUrl, pub, ID_RE, CID_RE, LAYOUT_SLOTS, ipSubject };

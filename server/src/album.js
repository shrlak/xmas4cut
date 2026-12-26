// Moment Cut · 공유 앨범 (online event album) — Workers Free plan only, no card needed.
//
// Where the photos go, and why: a DEDICATED D1 database (binding ALBUM_DB, "moment-cut-album", migrations in
// migrations-album/). Workers KV is already budgeted by message.js (400 of the account's 1,000 KV writes/day and 900 MB of
// its 1 GB), so the album stays out of KV entirely, and a separate database keeps its 500 MB cap away from the main DB.
// Free-plan limits (Cloudflare docs, checked 2026-12-26):
//   D1  https://developers.cloudflare.com/d1/platform/limits/   500 MB per database, 10 databases, 5 GB per account,
//       2,000,000 bytes per string/BLOB/row, 1,000 queries per Worker invocation, 100 bound parameters.
//       https://developers.cloudflare.com/d1/platform/pricing/  5 million rows read/day, 100,000 rows written/day (00:00 UTC);
//       over the daily limit queries fail until the reset (enforced since 2026-09-01).
//   KV  https://developers.cloudflare.com/kv/platform/limits/   1,000 writes/day, 1 GB per account (why we don't use it here).
// Caps (wrangler.toml [vars], safe defaults): photo ≤ 600 KB JPEG (stored base64 ≈ 800 KB < 2 MB row limit),
// ALBUM_MAX_BYTES 400 MB of stored photo text (of 500 MB), ALBUM_DAILY_UPLOADS 1,000/day (~4 rows written each),
// ALBUM_MAX_PHOTOS 300 per album, ALBUM_MAX_ACTIVE 10 albums per user, ALBUM_MAX_DAYS 90 (albums then expire; the
// daily cron deletes them). Rate-limit counters stay in the main DB (limits.js).
//
//   POST /v1/album-create  {title, eventType, date, phrase, days}   signed in with a real account  → {albumId, expiresAt, viewUrl, maxPhotos}
//   POST /v1/album-upload?album=<id>   body = image/jpeg ≤ 600 KB   owner                          → {photoId, w, h, count}
//   POST /v1/album-view    {albumId}                                anyone with the id (no token)  → {album, photos, owner}
//   POST /v1/album-mine    {}                                       signed in                      → {albums}
//   POST /v1/album-delete  {albumId, photoId?}                      owner                          → {ok}
//   GET  /album/<albumId>/<photoId>.jpg                             anyone with both ids           → the JPEG
// Album ids are 128-bit random (22 chars base64url), photo ids 96-bit (16 chars): an album is found only through its link.
// Plugged into index.js as a route module (MODULES): routes, http, health, cleanup, deleteUser.
import { HttpError, b64Decode, corsHeaders, isSet, log, now, randomToken } from './util.js';
import { limitBy } from './limits.js';

export const SCHEMA_SQL = `-- 공유 앨범 (server/src/album.js). Its own D1 database (binding ALBUM_DB), apply with:
--   npx wrangler d1 migrations apply moment-cut-album --remote
CREATE TABLE IF NOT EXISTS albums (
  id           TEXT    PRIMARY KEY CHECK (length(id) = 22),
  owner_id     TEXT    NOT NULL,
  title        TEXT    NOT NULL DEFAULT '',
  event_type   TEXT    NOT NULL DEFAULT 'other',
  event_date   TEXT    NOT NULL DEFAULT '',
  phrase       TEXT    NOT NULL DEFAULT '',
  photo_count  INTEGER NOT NULL DEFAULT 0,
  bytes        INTEGER NOT NULL DEFAULT 0,                -- stored (base64) bytes of its photos
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS albums_owner ON albums (owner_id);
CREATE INDEX IF NOT EXISTS albums_expires ON albums (expires_at);

CREATE TABLE IF NOT EXISTS album_photos (
  album_id    TEXT    NOT NULL,
  id          TEXT    NOT NULL CHECK (length(id) = 16),
  w           INTEGER NOT NULL,
  h           INTEGER NOT NULL,
  size        INTEGER NOT NULL,                           -- JPEG bytes
  stored      INTEGER NOT NULL,                           -- length of data (base64)
  created_at  INTEGER NOT NULL,
  data        TEXT    NOT NULL,                           -- base64 JPEG (≤ 600 KB → ≤ ~820,000 chars; row limit 2 MB)
  PRIMARY KEY (album_id, id)
) WITHOUT ROWID;

-- 'bytes' = stored bytes of all photos; 'up:<YYYY-MM-DD>' = uploads that UTC day.
CREATE TABLE IF NOT EXISTS album_counters (
  k  TEXT    PRIMARY KEY,
  n  INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
`;

export const TYPES = ['wedding', 'church', 'company', 'birthday', 'club', 'other'];
export const LIMITS = {
  albumCreate: { user: [10, 3600] },
  albumUpload: { user: [600, 3600] },
  albumView: { ip: [120, 600] },
  albumImage: { ip: [900, 600] },
  albumMine: { user: [60, 600] },
  albumDelete: { user: [120, 3600] }
};
const DAY = 86400000;
const ID_RE = /^[A-Za-z0-9_-]{22}$/, PID_RE = /^[A-Za-z0-9_-]{16}$/;
const num = (v, d, lo, hi) => { const n = Number(v); return v != null && String(v).trim() !== '' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : d; };
export function caps(env) {
  return {
    maxPhotoBytes: num(env.ALBUM_PHOTO_MAX_KB, 600, 50, 1400) * 1024,      // base64 must stay < 2 MB per row
    maxPhotos: num(env.ALBUM_MAX_PHOTOS, 300, 1, 2000),
    maxActive: num(env.ALBUM_MAX_ACTIVE, 10, 1, 100),
    dailyUploads: num(env.ALBUM_DAILY_UPLOADS, 1000, 1, 15000),          // ≈4 rows written each (D1 free: 100,000/day)
    maxBytes: num(env.ALBUM_MAX_BYTES, 400 * 1024 * 1024, 1, 470 * 1024 * 1024),   // D1 free: 500 MB per database
    maxDays: num(env.ALBUM_MAX_DAYS, 90, 1, 365)
  };
}
const dayKey = (t) => new Date(t).toISOString().slice(0, 10);
const clean = (v, n) => (typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n) : '');
const A = (env) => { if (!env.ALBUM_DB || typeof env.ALBUM_DB.prepare !== 'function') throw new HttpError(503, 'not_configured', 'ALBUM_DB binding missing'); return env.ALBUM_DB; };
const isReal = (who) => !!(who && who.uid && who.provider && who.provider !== 'anonymous');
const limit = (req, env, name, who) => limitBy(req, env, name, who, LIMITS[name]);

/* ---------- JPEG check: SOI marker, EOI near the end, a frame header with sane dimensions ---------- */
export function jpegInfo(u8) {
  if (!u8 || u8.length < 64 || u8[0] !== 0xff || u8[1] !== 0xd8 || u8[2] !== 0xff) return null;
  let tail = false;
  for (let i = u8.length - 2; i >= Math.max(2, u8.length - 64); i--) if (u8[i] === 0xff && u8[i + 1] === 0xd9) { tail = true; break; }
  if (!tail) return null;
  let p = 2;
  while (p + 9 < u8.length) {
    if (u8[p] !== 0xff) return null;
    const m = u8[p + 1];
    if (m === 0xff) { p++; continue; }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { p += 2; continue; }
    const len = (u8[p + 2] << 8) | u8[p + 3];
    if (len < 2) return null;
    if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) {
      const h = (u8[p + 5] << 8) | u8[p + 6], w = (u8[p + 7] << 8) | u8[p + 8];
      if (w < 100 || h < 100 || w > 6000 || h > 6000) return null;
      return { w, h };
    }
    if (m === 0xda) return null;            // image data before any frame header
    p += 2 + len;
  }
  return null;
}
function b64(u8) {
  let bin = '';
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(bin);
}

/* ---------- helpers ---------- */
async function counter(db, k) { const r = await db.prepare('SELECT n FROM album_counters WHERE k = ?').bind(k).first(); return (r && r.n) || 0; }
const addCounter = (db, k, d) => db.prepare('INSERT INTO album_counters (k, n) VALUES (?, MAX(0, ?)) ON CONFLICT (k) DO UPDATE SET n = MAX(0, n + ?)').bind(k, d, d);
async function ownAlbum(db, id, who) {
  if (!ID_RE.test(String(id || ''))) throw new HttpError(400, 'bad_request', 'albumId');
  const a = await db.prepare('SELECT id, owner_id, photo_count, bytes, expires_at FROM albums WHERE id = ?').bind(id).first();
  if (!a || !who || a.owner_id !== who.uid) throw new HttpError(404, 'not_found', 'album not found or not yours');
  return a;
}
export function viewUrl(env, id) {
  const base = isSet(env.ALBUM_VIEW_URL) ? String(env.ALBUM_VIEW_URL).trim() : (isSet(env.WEB_RETURN_URLS) ? String(env.WEB_RETURN_URLS).split(',')[0].trim() : '');
  if (!/^https:\/\/[^\s?#]+$/.test(base)) return null;
  return base + '?album=' + id;
}
const pub = (a) => ({ id: a.id, title: a.title, eventType: a.event_type, date: a.event_date, phrase: a.phrase, count: a.photo_count, createdAt: a.created_at, expiresAt: a.expires_at });
async function readCapped(req, max) {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > max) throw new HttpError(413, 'too_large', 'photo larger than ' + Math.round(max / 1024) + ' KB');
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.length > max) throw new HttpError(413, 'too_large', 'photo larger than ' + Math.round(max / 1024) + ' KB');
  return buf;
}

/* ---------- routes ---------- */
async function create(req, env, body, who) {
  if (!isReal(who)) throw new HttpError(403, 'account_required', 'sign in with an account to make an online album');
  const db = A(env), C = caps(env), t = now();
  await limit(req, env, 'albumCreate', who);
  const act = await db.prepare('SELECT COUNT(*) AS n FROM albums WHERE owner_id = ? AND expires_at > ?').bind(who.uid, t).first();
  if (act && act.n >= C.maxActive) throw new HttpError(409, 'too_many_albums', 'too many active albums');
  const type = TYPES.includes(body.eventType) ? body.eventType : 'other';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || '')) ? body.date : '';
  const days = num(body.days, C.maxDays, 1, C.maxDays);
  const id = randomToken(16), expiresAt = t + days * DAY;
  await db.prepare('INSERT INTO albums (id, owner_id, title, event_type, event_date, phrase, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, who.uid, clean(body.title, 40) || '행사 앨범', type, date, clean(body.phrase, 60), t, expiresAt).run();
  return { albumId: id, expiresAt, viewUrl: viewUrl(env, id), maxPhotos: C.maxPhotos };
}

async function upload(req, env, _body, who) {
  if (!isReal(who)) throw new HttpError(403, 'account_required', 'sign in with an account');
  const db = A(env), C = caps(env), t = now();
  const a = await ownAlbum(db, new URL(req.url).searchParams.get('album'), who);
  if (a.expires_at - t < 60000) throw new HttpError(410, 'expired', 'album expired');
  const ct = String(req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (ct !== 'image/jpeg') throw new HttpError(415, 'bad_request', 'image/jpeg only');
  await limit(req, env, 'albumUpload', who);
  const buf = await readCapped(req, C.maxPhotoBytes);
  const info = jpegInfo(buf);
  if (!info) throw new HttpError(400, 'bad_request', 'not a JPEG photo');
  if (a.photo_count >= C.maxPhotos) throw new HttpError(409, 'album_full', 'album is full');
  const day = 'up:' + dayKey(t);
  if ((await counter(db, day)) >= C.dailyUploads) throw new HttpError(429, 'daily_limit', 'daily upload limit reached', { retryAfter: Math.ceil((DAY - (t % DAY)) / 1000) });
  const data = b64(buf);
  if ((await counter(db, 'bytes')) + data.length > C.maxBytes) throw new HttpError(507, 'storage_full', 'album storage is full');
  // atomic conditional count first, so two uploads can't both take the last place
  const cnt = await db.prepare('UPDATE albums SET photo_count = photo_count + 1, bytes = bytes + ? WHERE id = ? AND photo_count < ? AND expires_at > ? RETURNING photo_count')
    .bind(data.length, a.id, C.maxPhotos, t).first();
  if (!cnt) throw new HttpError(409, 'album_full', 'album is full');
  const pid = randomToken(12);
  try {
    await db.batch([
      db.prepare('INSERT INTO album_photos (album_id, id, w, h, size, stored, created_at, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(a.id, pid, info.w, info.h, buf.length, data.length, t, data),
      addCounter(db, day, 1),
      addCounter(db, 'bytes', data.length)
    ]);
  } catch (e) {
    log('album-upload', 'insert failed', { error: String(e && e.message || e) });
    try { await db.prepare('UPDATE albums SET photo_count = MAX(0, photo_count - 1), bytes = MAX(0, bytes - ?) WHERE id = ?').bind(data.length, a.id).run(); } catch (x) { /* ignore */ }
    throw new HttpError(503, 'storage_busy', 'could not store the photo, try again later');
  }
  return { photoId: pid, w: info.w, h: info.h, count: cnt.photo_count };
}

async function view(req, env, body, who) {
  const db = A(env);
  await limit(req, env, 'albumView', who);
  const id = String(body.albumId || '');
  if (!ID_RE.test(id)) throw new HttpError(400, 'bad_request', 'albumId');
  const t = now();
  const a = await db.prepare('SELECT * FROM albums WHERE id = ? AND expires_at > ?').bind(id, t).first();
  if (!a) throw new HttpError(404, 'not_found', 'album not found');
  const rows = await db.prepare('SELECT id, w, h, created_at FROM album_photos WHERE album_id = ? ORDER BY created_at DESC LIMIT 2000').bind(id).all();
  const photos = (rows.results || []).map((r) => ({ id: r.id, w: r.w, h: r.h, ts: r.created_at, path: '/album/' + id + '/' + r.id + '.jpg' }));
  return { album: pub(a), photos, owner: !!(who && who.uid === a.owner_id) };
}

async function mine(req, env, _body, who) {
  if (!isReal(who)) return { albums: [] };
  const db = A(env);
  await limit(req, env, 'albumMine', who);
  const rows = await db.prepare('SELECT * FROM albums WHERE owner_id = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 50').bind(who.uid, now()).all();
  return { albums: (rows.results || []).map((a) => Object.assign(pub(a), { viewUrl: viewUrl(env, a.id) })) };
}

async function del(req, env, body, who) {
  const db = A(env);
  await limit(req, env, 'albumDelete', who);
  const a = await ownAlbum(db, body.albumId, who);
  if (body.photoId != null) {
    const pid = String(body.photoId);
    if (!PID_RE.test(pid)) throw new HttpError(400, 'bad_request', 'photoId');
    const r = await db.prepare('DELETE FROM album_photos WHERE album_id = ? AND id = ? RETURNING stored').bind(a.id, pid).first();
    if (!r) throw new HttpError(404, 'not_found', 'photo not found');
    await db.batch([
      db.prepare('UPDATE albums SET photo_count = MAX(0, photo_count - 1), bytes = MAX(0, bytes - ?) WHERE id = ?').bind(r.stored, a.id),
      addCounter(db, 'bytes', -r.stored)
    ]);
    return { ok: true };
  }
  await db.batch([
    db.prepare('DELETE FROM album_photos WHERE album_id = ?').bind(a.id),
    db.prepare('DELETE FROM albums WHERE id = ?').bind(a.id),
    addCounter(db, 'bytes', -a.bytes)
  ]);
  return { ok: true };
}

async function image(req, env, m) {
  const db = A(env);
  await limit(req, env, 'albumImage', null);
  const r = await db.prepare(`SELECT p.data FROM album_photos p JOIN albums a ON a.id = p.album_id
    WHERE p.album_id = ? AND p.id = ? AND a.expires_at > ?`).bind(m[1], m[2], now()).first();
  if (!r || typeof r.data !== 'string') throw new HttpError(404, 'not_found', 'no such photo');
  return new Response(req.method === 'HEAD' ? null : b64Decode(r.data), { status: 200, headers: Object.assign({}, corsHeaders(req, env), {
    'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=604800, immutable', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'", 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'cross-origin',
    'Content-Disposition': 'inline; filename="momentcut-' + m[2].slice(0, 8) + '.jpg"' }) });
}

/* ---------- route-module interface (index.js MODULES) ---------- */
export const routes = {
  'album-create': { fn: create, auth: 'required' },
  'album-upload': { fn: upload, auth: 'required', raw: true },
  'album-view': { fn: view, auth: 'optional' },
  'album-mine': { fn: mine, auth: 'required' },
  'album-delete': { fn: del, auth: 'required' }
};
export const http = [
  { methods: ['GET', 'HEAD'], match: /^\/album\/([A-Za-z0-9_-]{22})\/([A-Za-z0-9_-]{16})\.jpg$/, fn: image }
];
export function health(env) { return { album: !!(env.ALBUM_DB && typeof env.ALBUM_DB.prepare === 'function') }; }

// Daily cron: expired albums and their photos go; old day counters go.
export async function cleanup(env) {
  if (!env.ALBUM_DB) return;
  const db = env.ALBUM_DB, t = now();
  const exp = await db.prepare('SELECT COALESCE(SUM(bytes), 0) AS b FROM albums WHERE expires_at <= ?').bind(t).first();
  await db.batch([
    db.prepare('DELETE FROM album_photos WHERE album_id IN (SELECT id FROM albums WHERE expires_at <= ?)').bind(t),
    db.prepare('DELETE FROM albums WHERE expires_at <= ?').bind(t),
    addCounter(db, 'bytes', -((exp && exp.b) || 0)),
    db.prepare("DELETE FROM album_counters WHERE k LIKE 'up:%' AND k < ?").bind('up:' + dayKey(t - 3 * DAY))
  ]);
}

// Account deletion: every album of the user and its photos go at once.
export async function deleteUser(env, uid) {
  if (!env.ALBUM_DB || !uid) return;
  const db = env.ALBUM_DB;
  const own = await db.prepare('SELECT COALESCE(SUM(bytes), 0) AS b FROM albums WHERE owner_id = ?').bind(uid).first();
  await db.batch([
    db.prepare('DELETE FROM album_photos WHERE album_id IN (SELECT id FROM albums WHERE owner_id = ?)').bind(uid),
    db.prepare('DELETE FROM albums WHERE owner_id = ?').bind(uid),
    addCounter(db, 'bytes', -((own && own.b) || 0))
  ]);
}

export const _test = { jpegInfo, caps, viewUrl, ID_RE, PID_RE };

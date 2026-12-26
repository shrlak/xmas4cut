// 사진 속 메시지: a short voice message or video letter, linked from a QR code printed on the 4-cut.
// Media lives in Workers KV (free plan: 1 GB stored, 1,000 writes/day, 25 MiB per value; expiring keys delete
// themselves), the record (owner, type, size, expiry, optional small photo) in D1 (table messages, migration 0002).
//
//   POST /v1/message-create?kind=voice|video&dur=<ms>   body = the recording (Content-Type audio/* | video/*)
//                                                       → { id, kind, mime, size, durationMs, createdAt, expiresAt }
//   POST /v1/message-photo?id=<id>                     body = JPEG (≤ MSG_PHOTO_MAX_KB) or empty (= remove)  → { ok, photo }
//   POST /v1/message-delete  { id }                    → { ok }            (owner only)
//   POST /v1/message-list    {}                        → { messages: [...], limits }
//   GET  /m/<id>/info                                  → { id, kind, mime, durationMs, createdAt, expiresAt, photo }
//   GET  /m/<id>                                       → the media (Range requests supported)
//   GET  /m/<id>/photo                                 → image/jpeg
// Uploads need a verified Firebase ID token (anonymous sessions too). Reads are public by the unguessable 128-bit id
// (like an unlisted link) and limited per IP. The account-delete path removes every message of the user.
import { HttpError, b64Decode, corsHeaders, json, log, now, randomToken } from './util.js';
import { hit, limitBy } from './limits.js';

const ID_RE = /^[A-Za-z0-9_-]{22}$/;                         // 16 random bytes, base64url
const KEY = (id) => 'm:' + id;
// Containers we accept and how to recognise them from the first bytes.
const TYPES = {
  voice: ['audio/webm', 'audio/ogg', 'audio/mp4'],
  video: ['video/webm', 'video/mp4']
};
const sniff = (u8) => {
  if (u8.length >= 4 && u8[0] === 0x1a && u8[1] === 0x45 && u8[2] === 0xdf && u8[3] === 0xa3) return 'webm';
  if (u8.length >= 12 && u8[4] === 0x66 && u8[5] === 0x74 && u8[6] === 0x79 && u8[7] === 0x70) return 'mp4';   // ....ftyp
  if (u8.length >= 4 && u8[0] === 0x4f && u8[1] === 0x67 && u8[2] === 0x67 && u8[3] === 0x53) return 'ogg';   // OggS
  if (u8.length >= 3 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) return 'jpeg';
  return '';
};

/* ---------- settings (wrangler.toml [vars]; every value has a safe default) ---------- */
const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) && String(v).trim() !== '' ? Math.min(Math.max(n, lo), hi) : d; };
export function settings(env) {
  return {
    ttlDays: num(env.MSG_TTL_DAYS, 365, 1, 3650),
    dailyCap: num(env.MSG_DAILY_CAP, 400, 1, 950),                 // new messages per UTC day, all users (KV: 1,000 writes/day)
    storageMB: num(env.MSG_STORAGE_CAP_MB, 900, 1, 1000),          // KV media total (KV free: 1 GB)
    photoStorageMB: num(env.MSG_PHOTO_STORAGE_CAP_MB, 100, 0, 400), // D1 photos total (D1 free: 500 MB per database)
    perUser: num(env.MSG_MAX_PER_USER, 30, 1, 500),                // live messages per user
    userDaily: num(env.MSG_USER_DAILY, 10, 1, 500),
    ipDaily: num(env.MSG_IP_DAILY, 30, 1, 5000),
    voiceKB: num(env.MSG_VOICE_MAX_KB, 1024, 16, 25 * 1024),
    videoKB: num(env.MSG_VIDEO_MAX_KB, 3072, 16, 25 * 1024),
    voiceSec: num(env.MSG_VOICE_MAX_SEC, 60, 5, 600),
    videoSec: num(env.MSG_VIDEO_MAX_SEC, 15, 3, 300),
    photoKB: num(env.MSG_PHOTO_MAX_KB, 160, 8, 1500)
  };
}
export const LIMITS = {
  msgPhoto: { user: [30, 3600], ip: [120, 3600] },
  msgDelete: { user: [60, 3600] },
  msgList: { user: [60, 600] },
  msgView: { ip: [300, 600] }
};

function kv(env) {
  if (!env.MSG || typeof env.MSG.put !== 'function') throw new HttpError(503, 'not_configured', 'server is missing the MSG KV namespace');
  return env.MSG;
}
function baseMime(req) {
  return String(req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
}
// Reads the body with a hard cap (Content-Length first, then the real length).
async function readCapped(req, maxBytes) {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > maxBytes) throw new HttpError(413, 'too_large', 'file too large', { maxBytes });
  const buf = await req.arrayBuffer();
  if (buf.byteLength > maxBytes) throw new HttpError(413, 'too_large', 'file too large', { maxBytes });
  return buf;
}
const pub = (r) => ({
  id: r.id, kind: r.kind, mime: r.mime, size: r.size, durationMs: r.duration_ms == null ? null : r.duration_ms,
  createdAt: r.created_at, expiresAt: r.expires_at, photo: !!r.photo_size
});

/* ---------- create ---------- */
async function create(req, env, _body, who) {
  const store = kv(env);
  const S = settings(env);
  const q = new URL(req.url).searchParams;
  const kind = String(q.get('kind') || '');
  if (!TYPES[kind]) throw new HttpError(400, 'bad_request', 'kind');
  const mime = baseMime(req);
  if (!TYPES[kind].includes(mime)) throw new HttpError(415, 'bad_type', 'unsupported media type');
  const maxSec = kind === 'video' ? S.videoSec : S.voiceSec;
  const dur = Math.round(Number(q.get('dur')));
  if (!Number.isFinite(dur) || dur < 300 || dur > (maxSec + 2) * 1000) throw new HttpError(400, 'bad_request', 'dur');
  const maxBytes = (kind === 'video' ? S.videoKB : S.voiceKB) * 1024;
  const buf = await readCapped(req, maxBytes);
  if (buf.byteLength < 200) throw new HttpError(400, 'bad_request', 'empty recording');
  const got = sniff(new Uint8Array(buf, 0, Math.min(16, buf.byteLength)));
  if (!got || mime.split('/')[1] !== got) throw new HttpError(415, 'bad_type', 'content does not match its type');

  // Per user and per IP (a new anonymous account per upload doesn't help: the IP limit holds).
  await limitBy(req, env, 'msgCreate', who, { user: [S.userDaily, 86400], ip: [S.ipDaily, 86400] });
  const t = now();
  const live = await env.DB.prepare('SELECT COUNT(*) AS n FROM messages WHERE owner_id = ? AND expires_at > ?').bind(who.uid, t).first();
  if (live && live.n >= S.perUser) throw new HttpError(409, 'too_many', 'too many messages');
  const used = await usage(env);
  if (used.bytes + buf.byteLength > S.storageMB * 1024 * 1024) { log('message', 'storage cap reached'); throw new HttpError(507, 'storage_full', 'storage full'); }
  // Whole-service daily cap, counted only for uploads that are about to be written. Same UTC day as the KV quota.
  try { await hit(env, 'msgDay', 'global', [S.dailyCap, 86400]); }
  catch (e) { if (e instanceof HttpError && e.code === 'rate_limited') { log('message', 'daily cap reached'); throw new HttpError(429, 'daily_cap', 'daily limit reached', e.extra); } throw e; }

  const id = randomToken(16);
  const expiresAt = t + S.ttlDays * 86400000;
  try {
    await store.put(KEY(id), buf, { expiration: Math.floor(expiresAt / 1000), metadata: { k: kind, t: mime } });
  } catch (e) {
    log('message', 'kv put failed', { error: String(e && e.message || e) });
    throw new HttpError(503, 'server', 'storage unavailable');
  }
  try {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO messages (id, owner_id, kind, mime, size, duration_ms, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, who.uid, kind, mime, buf.byteLength, dur, t, expiresAt),
      env.DB.prepare('UPDATE msg_usage SET bytes = bytes + ? WHERE id = 1').bind(buf.byteLength)
    ]);
  } catch (e) {
    try { await store.delete(KEY(id)); } catch (_) { await queuePurge(env, [id]); }
    throw e;
  }
  return { id, kind, mime, size: buf.byteLength, durationMs: dur, createdAt: t, expiresAt };
}

async function usage(env) {
  const r = await env.DB.prepare('SELECT bytes, photo_bytes FROM msg_usage WHERE id = 1').first();
  return { bytes: r ? Number(r.bytes) || 0 : 0, photo: r ? Number(r.photo_bytes) || 0 : 0 };
}
const minusRow = (env, id) => env.DB.prepare(`UPDATE msg_usage SET
    bytes = MAX(0, bytes - COALESCE((SELECT size FROM messages WHERE id = ?1), 0)),
    photo_bytes = MAX(0, photo_bytes - COALESCE((SELECT photo_size FROM messages WHERE id = ?1), 0)) WHERE id = 1`).bind(id);

async function own(env, id, who) {
  if (!ID_RE.test(String(id || ''))) throw new HttpError(400, 'bad_request', 'id');
  const r = await env.DB.prepare('SELECT id, owner_id, expires_at FROM messages WHERE id = ?').bind(id).first();
  if (!r || r.owner_id !== who.uid || r.expires_at <= now()) throw new HttpError(404, 'not_found', 'message not found or not yours');
  return r;
}

/* ---------- photo (optional small JPEG shown on the play page) ---------- */
async function photo(req, env, _body, who) {
  const S = settings(env);
  const id = new URL(req.url).searchParams.get('id');
  await own(env, id, who);
  await limitBy(req, env, 'msgPhoto', who, LIMITS.msgPhoto);
  const buf = await readCapped(req, S.photoKB * 1024);
  const photoDelta = (n) => env.DB.prepare('UPDATE msg_usage SET photo_bytes = MAX(0, photo_bytes + ? - COALESCE((SELECT photo_size FROM messages WHERE id = ?), 0)) WHERE id = 1').bind(n, id);
  if (!buf.byteLength) {
    await env.DB.batch([photoDelta(0), env.DB.prepare('UPDATE messages SET photo = NULL, photo_size = 0 WHERE id = ?').bind(id)]);
    return { ok: true, photo: false };
  }
  if (baseMime(req) !== 'image/jpeg' || sniff(new Uint8Array(buf, 0, Math.min(16, buf.byteLength))) !== 'jpeg') throw new HttpError(415, 'bad_type', 'JPEG only');
  const old = await env.DB.prepare('SELECT photo_size FROM messages WHERE id = ?').bind(id).first();
  const used = await usage(env);
  if (used.photo - (old ? old.photo_size : 0) + buf.byteLength > S.photoStorageMB * 1024 * 1024) throw new HttpError(507, 'storage_full', 'photo storage full');
  const u8 = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  await env.DB.batch([photoDelta(u8.length), env.DB.prepare('UPDATE messages SET photo = ?, photo_size = ? WHERE id = ?').bind(btoa(bin), u8.length, id)]);
  return { ok: true, photo: true };
}

/* ---------- delete / list ---------- */
async function queuePurge(env, ids) {
  if (!ids.length) return;
  const t = now();
  await env.DB.batch(ids.map((id) => env.DB.prepare('INSERT INTO kv_purge (key, queued_at) VALUES (?, ?) ON CONFLICT (key) DO NOTHING').bind(KEY(id), t)));
}
// Removes rows first (so the media stops being served at once: GET checks the row), then the KV values.
// Failed KV deletes (e.g. the free 1,000 deletes/day are used up) stay in kv_purge and the daily cron retries them.
async function removeIds(env, ids) {
  if (!ids.length) return;
  await env.DB.batch([
    ...ids.map((id) => env.DB.prepare('INSERT INTO kv_purge (key, queued_at) VALUES (?, ?) ON CONFLICT (key) DO NOTHING').bind(KEY(id), now())),
    ...ids.flatMap((id) => [minusRow(env, id), env.DB.prepare('DELETE FROM messages WHERE id = ?').bind(id)])
  ]);
  const store = env.MSG && typeof env.MSG.delete === 'function' ? env.MSG : null;
  if (!store) return;
  const done = [];
  for (const id of ids) {
    try { await store.delete(KEY(id)); done.push(id); } catch (e) { log('message', 'kv delete failed, queued', { error: String(e && e.message || e) }); }
  }
  if (done.length) await env.DB.batch(done.map((id) => env.DB.prepare('DELETE FROM kv_purge WHERE key = ?').bind(KEY(id))));
}
async function del(req, env, body, who) {
  await limitBy(req, env, 'msgDelete', who, LIMITS.msgDelete);
  const id = String(body.id || '');
  if (!ID_RE.test(id)) throw new HttpError(400, 'bad_request', 'id');
  const r = await env.DB.prepare('SELECT owner_id FROM messages WHERE id = ?').bind(id).first();
  if (!r || r.owner_id !== who.uid) throw new HttpError(404, 'not_found', 'message not found or not yours');
  await removeIds(env, [id]);
  return { ok: true };
}
async function list(req, env, _body, who) {
  await limitBy(req, env, 'msgList', who, LIMITS.msgList);
  const S = settings(env);
  const r = await env.DB.prepare('SELECT id, kind, mime, size, duration_ms, created_at, expires_at, photo_size FROM messages WHERE owner_id = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 200')
    .bind(who.uid, now()).all();
  return {
    messages: (r.results || []).map(pub),
    limits: { ttlDays: S.ttlDays, perUser: S.perUser, voiceSec: S.voiceSec, videoSec: S.videoSec, voiceKB: S.voiceKB, videoKB: S.videoKB, photoKB: S.photoKB }
  };
}

/* ---------- public reads ---------- */
async function viewRow(req, env, id, cols) {
  await limitBy(req, env, 'msgView', null, LIMITS.msgView);
  const r = await env.DB.prepare('SELECT ' + cols + ' FROM messages WHERE id = ? AND expires_at > ?').bind(id, now()).first();
  if (!r) throw new HttpError(404, 'not_found', 'message not found');
  return r;
}
const mediaHeaders = (req, env, type, extra) => Object.assign({}, corsHeaders(req, env), {
  'Content-Type': type, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff',
  'Content-Disposition': 'inline', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'cross-origin',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges'
}, extra || {});

async function info(req, env, m) {
  const r = await viewRow(req, env, m[1], 'id, kind, mime, size, duration_ms, created_at, expires_at, photo_size');
  const o = pub(r); delete o.size;
  return json(req, env, 200, o, { 'Cache-Control': 'private, max-age=60' });
}
async function media(req, env, m) {
  const store = kv(env);
  const r = await viewRow(req, env, m[1], 'mime, size');
  const got = await store.get(KEY(m[1]), { type: 'arrayBuffer', cacheTtl: 3600 });
  if (!got) throw new HttpError(404, 'not_found', 'message not found');
  const total = got.byteLength;
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.get('range') || '').trim());
  const head = req.method === 'HEAD';
  if (range && (range[1] || range[2])) {
    let start, end;
    if (range[1]) { start = Number(range[1]); end = range[2] ? Math.min(Number(range[2]), total - 1) : total - 1; }
    else { start = Math.max(0, total - Number(range[2])); end = total - 1; }
    if (!(start <= end) || start >= total) {
      return new Response(null, { status: 416, headers: mediaHeaders(req, env, r.mime, { 'Content-Range': 'bytes */' + total }) });
    }
    return new Response(head ? null : got.slice(start, end + 1), { status: 206, headers: mediaHeaders(req, env, r.mime, {
      'Accept-Ranges': 'bytes', 'Content-Range': 'bytes ' + start + '-' + end + '/' + total, 'Content-Length': String(end - start + 1) }) });
  }
  return new Response(head ? null : got, { status: 200, headers: mediaHeaders(req, env, r.mime, { 'Accept-Ranges': 'bytes', 'Content-Length': String(total) }) });
}
async function photoGet(req, env, m) {
  const r = await viewRow(req, env, m[1], 'photo');
  if (!r.photo) throw new HttpError(404, 'not_found', 'no photo');
  return new Response(req.method === 'HEAD' ? null : b64Decode(r.photo), { status: 200, headers: mediaHeaders(req, env, 'image/jpeg') });
}

/* ---------- module interface (see index.js) ---------- */
export const routes = {
  'message-create': { fn: create, auth: 'required', raw: true },
  'message-photo': { fn: photo, auth: 'required', raw: true },
  'message-delete': { fn: del, auth: 'required' },
  'message-list': { fn: list, auth: 'required' }
};
export const http = [
  { methods: ['GET'], match: /^\/m\/([A-Za-z0-9_-]{22})\/info$/, fn: info },
  { methods: ['GET'], match: /^\/m\/([A-Za-z0-9_-]{22})\/photo$/, fn: photoGet },
  { methods: ['GET', 'HEAD'], match: /^\/m\/([A-Za-z0-9_-]{22})$/, fn: media }
];
export function health(env) { return { messages: !!(env.MSG && typeof env.MSG.put === 'function') }; }

export async function deleteUser(env, uid) {
  const r = await env.DB.prepare('SELECT id FROM messages WHERE owner_id = ?').bind(uid).all();
  await removeIds(env, (r.results || []).map((x) => x.id));
}

export async function cleanup(env) {
  const t = now();
  // Expired KV values delete themselves; drop their rows (the photo goes with the row).
  await env.DB.batch([
    env.DB.prepare('DELETE FROM messages WHERE expires_at <= ?').bind(t),
    env.DB.prepare(`UPDATE msg_usage SET bytes = (SELECT COALESCE(SUM(size), 0) FROM messages),
      photo_bytes = (SELECT COALESCE(SUM(photo_size), 0) FROM messages) WHERE id = 1`)
  ]);
  const store = env.MSG && typeof env.MSG.delete === 'function' ? env.MSG : null;
  if (!store) return;
  const q = await env.DB.prepare('SELECT key FROM kv_purge ORDER BY queued_at LIMIT 200').all();
  const done = [];
  for (const row of q.results || []) {
    try { await store.delete(row.key); done.push(row.key); } catch (e) { break; }   // quota used up → try again tomorrow
  }
  if (done.length) await env.DB.batch(done.map((k) => env.DB.prepare('DELETE FROM kv_purge WHERE key = ?').bind(k)));
}

export const _test = { sniff, ID_RE };

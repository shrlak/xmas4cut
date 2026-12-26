// Offline tests for server/src/album.js (공유 앨범). Node 22.13+ (node:sqlite emulates D1).
// Run: node --no-warnings test/album.test.mjs
// Part 1 calls the route functions the way index.js does (verified caller passed in). Part 2 runs through the real
// Worker (src/index.js) when album.js is in its MODULES list: public GET image, album-view without a token, CORS preflight.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as album from '../src/album.js';

const here = dirname(fileURLToPath(import.meta.url));
let fails = 0, passes = 0;
const ok = (c, m) => { if (c) passes++; else { fails++; console.log('FAIL ' + m); } if (process.env.VERBOSE) console.log((c ? 'ok   ' : 'FAIL ') + m); };

/* ---------- D1 shim (same shape as worker.test.mjs, plus RETURNING via first()) ---------- */
class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...a) { return new Stmt(this.db, this.sql, a); }
  _p() { return this.db.prepare(this.sql); }
  async first() { const r = this._p().get(...this.args); return r === undefined ? null : { ...r }; }
  async all() { return { results: this._p().all(...this.args).map((r) => ({ ...r })), success: true }; }
  async run() { const r = this._p().run(...this.args); return { success: true, meta: { changes: r.changes } }; }
}
function makeD1(sql) {
  const db = new DatabaseSync(':memory:');
  db.exec(sql);
  return {
    raw: db, prepare: (q) => new Stmt(db, q),
    async batch(stmts) { db.exec('BEGIN'); try { const out = []; for (const s of stmts) out.push(await s.run()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } }
  };
}
const migFile = join(here, '..', 'migrations-album', '0001_albums.sql');
const schema = existsSync(migFile) ? readFileSync(migFile, 'utf8') : album.SCHEMA_SQL;
if (existsSync(migFile)) ok(readFileSync(migFile, 'utf8').includes(album.SCHEMA_SQL.trim().split('\n').slice(2).join('\n')), 'migrations-album/0001_albums.sql matches album.SCHEMA_SQL');
const MAIN = makeD1(readFileSync(join(here, '..', 'migrations', '0001_init.sql'), 'utf8'));
const ADB = makeD1(schema);
const env = { DB: MAIN, ALBUM_DB: ADB, RATE_LIMIT_SALT: 'salt', ALLOWED_ORIGINS: 'https://shrlak.github.io', ALBUM_VIEW_URL: 'https://shrlak.github.io/momentcut/', FIREBASE_PROJECT_ID: 'p' };

/* ---------- fake JPEG ---------- */
function jpeg(w = 1200, h = 1800, pad = 2000) {
  const head = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00];
  const u = new Uint8Array(head.length + pad + 2);
  u.set(head); for (let i = 0; i < pad; i++) u[head.length + i] = (i * 31) & 0x7f; u[u.length - 2] = 0xff; u[u.length - 1] = 0xd9;
  return u;
}

/* ---------- dispatcher like index.js ---------- */
let ipN = 1;
const freshIp = () => '203.0.113.' + (ipN++);
const host = { uid: 'hostA', provider: 'google.com' }, other = { uid: 'hostB', provider: 'apple.com' }, anon = { uid: 'anon1', provider: 'anonymous' };
async function call(name, body, who, { ip = '198.51.100.7', raw = null, ctype = 'image/jpeg', query = '', e = env } = {}) {
  const r = album.routes[name];
  const headers = { 'cf-connecting-ip': ip, Origin: 'https://shrlak.github.io' };
  let reqBody;
  if (r.raw) { reqBody = raw; headers['content-type'] = ctype; if (raw) headers['content-length'] = String(raw.length); }
  else { reqBody = JSON.stringify(body || {}); headers['content-type'] = 'application/json'; }
  const req = new Request('https://api.example.workers.dev/v1/' + name + query, { method: 'POST', headers, body: reqBody });
  try { return { status: 200, j: await r.fn(req, e, r.raw ? null : (body || {}), who) }; }
  catch (err) { if (!err.status) throw err; return { status: err.status, j: { error: err.code, retryAfter: err.extra && err.extra.retryAfter } }; }
}
async function img(path, ip = freshIp()) {
  for (const r of album.http) {
    const m = r.match.exec(path);
    if (!m) continue;
    try { return await r.fn(new Request('https://api.example.workers.dev' + path, { headers: { 'cf-connecting-ip': ip, Origin: 'https://shrlak.github.io' } }), env, m); }
    catch (err) { if (!err.status) throw err; return new Response(null, { status: err.status }); }
  }
  return new Response(null, { status: 404 });
}

/* ================= JPEG check ================= */
{
  ok(JSON.stringify(album.jpegInfo(jpeg(1200, 1800))) === '{"w":1200,"h":1800}', 'jpegInfo reads SOF0 size');
  ok(album.jpegInfo(new Uint8Array(500)) === null, 'jpegInfo: zeros rejected');
  const png = new Uint8Array(200); png.set([0x89, 0x50, 0x4e, 0x47]);
  ok(album.jpegInfo(png) === null, 'jpegInfo: PNG rejected');
  const noEoi = jpeg(); noEoi[noEoi.length - 1] = 0;
  ok(album.jpegInfo(noEoi) === null, 'jpegInfo: no end marker rejected');
  ok(album.jpegInfo(jpeg(20, 20)) === null && album.jpegInfo(jpeg(9000, 100)) === null, 'jpegInfo: absurd sizes rejected');
  const c = album.caps({});
  ok(c.maxPhotoBytes === 600 * 1024 && c.maxBytes <= 470 * 1024 * 1024 && c.dailyUploads <= 15000, 'caps: defaults inside the free plan');
  ok(Math.ceil(c.maxPhotoBytes / 3) * 4 < 2000000, 'caps: base64 of the largest photo fits D1\'s 2 MB row limit');
  ok(album.caps({ ALBUM_MAX_BYTES: '999999999999' }).maxBytes === 470 * 1024 * 1024, 'caps: ALBUM_MAX_BYTES clamped below 500 MB');
  ok(album.viewUrl({ ALBUM_VIEW_URL: 'javascript:alert(1)' }, 'x') === null && album.viewUrl({ ALBUM_VIEW_URL: 'https://a.example/app/' }, 'abc') === 'https://a.example/app/?album=abc', 'viewUrl: https only');
}

/* ================= create ================= */
let albumId;
{
  let r = await call('album-create', { title: '민지 ♥ 준호 결혼식', eventType: 'wedding', date: '2027-05-15', phrase: '오래오래 행복하게' }, anon);
  ok(r.status === 403 && r.j.error === 'account_required', 'create: anonymous session refused');
  r = await call('album-create', { title: '<b>민지 ♥ 준호</b>\u0000 결혼식', eventType: 'wedding', date: '2027-05-15', phrase: '오래오래 행복하게' }, host);
  ok(r.status === 200 && album._test.ID_RE.test(r.j.albumId), 'create: 22-char random id');
  ok(r.j.viewUrl === 'https://shrlak.github.io/momentcut/?album=' + r.j.albumId, 'create: view URL');
  ok(r.j.expiresAt - Date.now() > 89 * 86400000 && r.j.expiresAt - Date.now() <= 90 * 86400000 + 5000, 'create: 90-day expiry by default');
  albumId = r.j.albumId;
  const row = ADB.raw.prepare('SELECT * FROM albums WHERE id = ?').get(albumId);
  ok(row.owner_id === 'hostA' && !/[<>\u0000]/.test(row.title) && row.event_type === 'wedding' && row.event_date === '2027-05-15', 'create: stored, title cleaned');
  const r2 = await call('album-create', { title: 'x', eventType: 'rave', date: 'tomorrow', days: 9999 }, other);
  const row2 = ADB.raw.prepare('SELECT * FROM albums WHERE id = ?').get(r2.j.albumId);
  ok(row2.event_type === 'other' && row2.event_date === '' && row2.expires_at - Date.now() <= 90 * 86400000 + 5000, 'create: bad type/date/days normalised');
  const short = await call('album-create', { title: 'short', days: 7 }, other);
  ok(short.j.expiresAt - Date.now() <= 7 * 86400000 + 5000, 'create: days honoured');
  // active-album cap
  const e2 = Object.assign({}, env, { ALBUM_MAX_ACTIVE: '2' });
  const cap = await call('album-create', { title: 'third' }, other, { e: e2 });
  ok(cap.status === 409 && cap.j.error === 'too_many_albums', 'create: active-album cap per user');
  // rate limit 10/h
  const spam = { uid: 'spammer', provider: 'google.com' };
  let last;
  for (let i = 0; i < 11; i++) last = await call('album-create', { title: 's' + i }, spam, { e: Object.assign({}, env, { ALBUM_MAX_ACTIVE: '100' }) });
  ok(last.status === 429 && last.j.error === 'rate_limited', 'create: 11th album in an hour → 429');
  const noDb = await call('album-create', { title: 'x' }, host, { e: Object.assign({}, env, { ALBUM_DB: undefined }) });
  ok(noDb.status === 503 && noDb.j.error === 'not_configured', 'create: no ALBUM_DB binding → 503 not_configured');
}

/* ================= upload ================= */
let photoId;
{
  const q = '?album=' + albumId;
  let r = await call('album-upload', null, host, { raw: jpeg(1200, 1800, 5000), query: q });
  ok(r.status === 200 && album._test.PID_RE.test(r.j.photoId) && r.j.w === 1200 && r.j.h === 1800 && r.j.count === 1, 'upload: owner stores a JPEG');
  photoId = r.j.photoId;
  r = await call('album-upload', null, other, { raw: jpeg(), query: q });
  ok(r.status === 404, 'upload: someone else\'s album → 404');
  r = await call('album-upload', null, anon, { raw: jpeg(), query: q });
  ok(r.status === 403, 'upload: anonymous → 403');
  r = await call('album-upload', null, host, { raw: new Uint8Array(300), query: q });
  ok(r.status === 400, 'upload: not a JPEG → 400');
  r = await call('album-upload', null, host, { raw: jpeg(), query: q, ctype: 'image/png' });
  ok(r.status === 415, 'upload: wrong content type → 415');
  r = await call('album-upload', null, host, { raw: jpeg(1200, 1800, 620 * 1024), query: q });
  ok(r.status === 413 && r.j.error === 'too_large', 'upload: > 600 KB → 413');
  r = await call('album-upload', null, host, { raw: jpeg(), query: '?album=nope' });
  ok(r.status === 400, 'upload: bad album id → 400');
  // album full
  const e3 = Object.assign({}, env, { ALBUM_MAX_PHOTOS: '2' });
  ok((await call('album-upload', null, host, { raw: jpeg(), query: q, e: e3 })).status === 200, 'upload: 2nd photo ok');
  r = await call('album-upload', null, host, { raw: jpeg(), query: q, e: e3 });
  ok(r.status === 409 && r.j.error === 'album_full', 'upload: per-album cap');
  // daily cap
  r = await call('album-upload', null, host, { raw: jpeg(), query: q, e: Object.assign({}, env, { ALBUM_DAILY_UPLOADS: '2' }) });
  ok(r.status === 429 && r.j.error === 'daily_limit' && r.j.retryAfter > 0, 'upload: global daily cap → 429 daily_limit');
  // storage cap
  r = await call('album-upload', null, host, { raw: jpeg(), query: q, e: Object.assign({}, env, { ALBUM_MAX_BYTES: '1000' }) });
  ok(r.status === 507 && r.j.error === 'storage_full', 'upload: storage cap → 507');
  const cnt = ADB.raw.prepare("SELECT n FROM album_counters WHERE k = 'bytes'").get().n;
  const sum = ADB.raw.prepare('SELECT SUM(stored) AS s FROM album_photos').get().s;
  const ab = ADB.raw.prepare('SELECT bytes, photo_count FROM albums WHERE id = ?').get(albumId);
  ok(cnt === sum && ab.bytes === sum && ab.photo_count === 2, 'upload: byte counters agree with the rows (' + cnt + ')');
  // expired album
  const ex = await call('album-create', { title: 'old', days: 1 }, host);
  ADB.raw.prepare('UPDATE albums SET expires_at = ? WHERE id = ?').run(Date.now() + 1000, ex.j.albumId);
  r = await call('album-upload', null, host, { raw: jpeg(), query: '?album=' + ex.j.albumId });
  ok(r.status === 410, 'upload: (almost) expired album → 410');
}

/* ================= view + image ================= */
{
  let r = await call('album-view', { albumId }, null, { ip: freshIp() });
  ok(r.status === 200 && r.j.album.title && r.j.photos.length === 2 && r.j.owner === false, 'view: anyone with the id, no token');
  ok(r.j.photos.every((p) => p.path === '/album/' + albumId + '/' + p.id + '.jpg' && !('data' in p)), 'view: paths only, no photo data in the list');
  ok(JSON.stringify(r.j).indexOf('hostA') < 0, 'view: owner uid not exposed');
  r = await call('album-view', { albumId }, host, { ip: freshIp() });
  ok(r.j.owner === true, 'view: owner flag for the owner');
  r = await call('album-view', { albumId: 'A'.repeat(22) }, null, { ip: freshIp() });
  ok(r.status === 404, 'view: unknown id → 404');
  r = await call('album-view', { albumId: '../x' }, null, { ip: freshIp() });
  ok(r.status === 400, 'view: malformed id → 400');
  const vip = freshIp(); let st;
  for (let i = 0; i < 121; i++) st = (await call('album-view', { albumId: 'A'.repeat(22) }, null, { ip: vip })).status;
  ok(st === 429, 'view: 121st lookup from one IP in 10 min → 429');

  const res = await img('/album/' + albumId + '/' + photoId + '.jpg');
  const bytes = new Uint8Array(await res.arrayBuffer());
  ok(res.status === 200 && res.headers.get('content-type') === 'image/jpeg' && bytes.length === jpeg(1200, 1800, 5000).length && bytes[0] === 0xff && bytes[bytes.length - 1] === 0xd9, 'image: original bytes back');
  ok(res.headers.get('x-content-type-options') === 'nosniff' && /default-src 'none'/.test(res.headers.get('content-security-policy')) && res.headers.get('access-control-allow-origin') === 'https://shrlak.github.io', 'image: nosniff + CSP + CORS for the app');
  ok(/immutable/.test(res.headers.get('cache-control')), 'image: cacheable');
  ok((await img('/album/' + albumId + '/' + 'B'.repeat(16) + '.jpg')).status === 404, 'image: unknown photo → 404');
  ok((await img('/album/' + 'A'.repeat(22) + '/' + photoId + '.jpg')).status === 404, 'image: photo id under another album id → 404');
}

/* ================= mine + delete ================= */
{
  let r = await call('album-mine', {}, host);
  ok(r.status === 200 && r.j.albums.some((a) => a.id === albumId && a.count === 2 && a.viewUrl), 'mine: lists own albums');
  r = await call('album-mine', {}, anon);
  ok(r.j.albums.length === 0, 'mine: anonymous → empty');
  r = await call('album-delete', { albumId, photoId }, other);
  ok(r.status === 404, 'delete: not the owner → 404');
  r = await call('album-delete', { albumId, photoId }, host);
  ok(r.status === 200 && (await img('/album/' + albumId + '/' + photoId + '.jpg')).status === 404, 'delete: photo gone at once');
  ok(ADB.raw.prepare('SELECT photo_count FROM albums WHERE id = ?').get(albumId).photo_count === 1, 'delete: count updated');
  r = await call('album-delete', { albumId }, host);
  ok(r.status === 200 && (await call('album-view', { albumId }, null, { ip: freshIp() })).status === 404, 'delete: whole album gone');
  ok(ADB.raw.prepare('SELECT COUNT(*) AS n FROM album_photos WHERE album_id = ?').get(albumId).n === 0, 'delete: rows removed');
  const cnt = ADB.raw.prepare("SELECT n FROM album_counters WHERE k = 'bytes'").get().n;
  const sum = ADB.raw.prepare('SELECT COALESCE(SUM(stored), 0) AS s FROM album_photos').get().s;
  ok(cnt === sum, 'delete: byte counter back in step (' + cnt + ' = ' + sum + ')');
}

/* ================= cleanup + account deletion ================= */
{
  const a = await call('album-create', { title: 'exp' }, other);
  await call('album-upload', null, other, { raw: jpeg(), query: '?album=' + a.j.albumId });
  ADB.raw.prepare('UPDATE albums SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, a.j.albumId);
  ADB.raw.prepare("INSERT INTO album_counters (k, n) VALUES ('up:2000-01-01', 5)").run();
  ok((await call('album-view', { albumId: a.j.albumId }, null, { ip: freshIp() })).status === 404, 'expired album not viewable before cleanup');
  await album.cleanup(env);
  ok(ADB.raw.prepare('SELECT COUNT(*) AS n FROM albums WHERE id = ?').get(a.j.albumId).n === 0 && ADB.raw.prepare('SELECT COUNT(*) AS n FROM album_photos WHERE album_id = ?').get(a.j.albumId).n === 0, 'cleanup: expired album + photos removed');
  ok(!ADB.raw.prepare("SELECT 1 FROM album_counters WHERE k = 'up:2000-01-01'").get(), 'cleanup: old day counters removed');
  const b = await call('album-create', { title: 'mine' }, { uid: 'leaver', provider: 'google.com' });
  await call('album-upload', null, { uid: 'leaver', provider: 'google.com' }, { raw: jpeg(), query: '?album=' + b.j.albumId });
  await album.deleteUser(env, 'leaver');
  ok(ADB.raw.prepare("SELECT COUNT(*) AS n FROM albums WHERE owner_id = 'leaver'").get().n === 0 && ADB.raw.prepare('SELECT COUNT(*) AS n FROM album_photos WHERE album_id = ?').get(b.j.albumId).n === 0, 'deleteUser: albums and photos of the account removed');
  const cnt = ADB.raw.prepare("SELECT n FROM album_counters WHERE k = 'bytes'").get().n;
  const sum = ADB.raw.prepare('SELECT COALESCE(SUM(stored), 0) AS s FROM album_photos').get().s;
  ok(cnt === sum, 'cleanup/deleteUser keep the byte counter in step');
  ok(JSON.stringify(album.health(env)) === '{"album":true}' && JSON.stringify(album.health({})) === '{"album":false}', 'health flag');
}

/* ================= through the Worker (when index.js lists the module) ================= */
{
  const { default: worker } = await import('../src/index.js');
  const h = await worker.fetch(new Request('https://api.example.workers.dev/health'), env);
  const hj = await h.json();
  if (!('album' in hj)) console.log('note: src/index.js does not list album.js in MODULES yet (see /tmp/eventkit-patches/server.patch); skipped the Worker-level checks');
  else {
    const a = await call('album-create', { title: 'worker' }, host);
    const p = await call('album-upload', null, host, { raw: jpeg(), query: '?album=' + a.j.albumId });
    const v = await worker.fetch(new Request('https://api.example.workers.dev/v1/album-view', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': freshIp(), Origin: 'https://shrlak.github.io' }, body: JSON.stringify({ albumId: a.j.albumId }) }), env);
    const vj = await v.json();
    ok(v.status === 200 && vj.photos.length === 1, 'worker: album-view without a token');
    const g = await worker.fetch(new Request('https://api.example.workers.dev' + vj.photos[0].path, { headers: { 'cf-connecting-ip': freshIp() } }), env);
    ok(g.status === 200 && g.headers.get('content-type') === 'image/jpeg', 'worker: GET photo');
    const pre = await worker.fetch(new Request('https://api.example.workers.dev/v1/album-upload', { method: 'OPTIONS', headers: { Origin: 'https://shrlak.github.io' } }), env);
    ok(pre.status === 204 && pre.headers.get('access-control-allow-origin') === 'https://shrlak.github.io' && /content-type/.test(pre.headers.get('access-control-allow-headers')), 'worker: CORS preflight for the upload');
    const noTok = await worker.fetch(new Request('https://api.example.workers.dev/v1/album-create', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': freshIp() }, body: '{}' }), env);
    ok(noTok.status === 401, 'worker: album-create needs a token');
    ok(hj.album === true, 'worker: /health reports album');
    ok(p.status === 200, 'worker: upload helper ok');
  }
}

console.log((fails ? 'FAILED ' : 'ok ') + passes + (fails ? ' passed, ' + fails + ' failed' : ''));
process.exit(fails ? 1 : 0);

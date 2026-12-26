// Moment Cut · 프레임 마켓 / 나눔터 — creators list their 내 프레임 for free (나눔) or for N 크레딧.
//
// Storage (Workers Free plan, no card): listing rows, licenses, sales, likes, reviews and reports are in the main D1
// database (so a purchase is ONE batch with the wallet ledger); frame files and thumbnails are in their own D1 database
// (binding MARKET_DB, "moment-cut-market", migrations-market/) so they can never fill the main database.
// Caps (wrangler.toml [vars]): MARKET_FILE_MAX_KB 1200 (D1 row limit 2 MB), MARKET_THUMB_MAX_KB 120, MARKET_MAX_ITEMS 20 per
// seller, MARKET_USER_DAILY 10 uploads per seller per day, MARKET_DAILY_UPLOADS 300 per day in total, MARKET_MAX_BYTES 400 MB.
//
//   POST /v1/market-list      { sort:'new'|'popular'|'free'|'mine'|'owned', edition?, q?, tag?, offset? }  → { items, next }
//   POST /v1/market-item      { id }                       → { item, previewCfg, reviews, owned, liked, mine, myReview }
//   POST /v1/market-upload    raw JSON { id?, title, description, tags[], price, file, thumb }  seller   → { item }
//   POST /v1/market-delete    { id }                       seller → { ok }
//   POST /v1/market-buy       { id, idem? }                → { ok, owned, balance }    (free items: just the license)
//   POST /v1/market-download  { id }                       owner/seller/free → { name, file }
//   POST /v1/market-like      { id, on }                   → { liked, likes }
//   POST /v1/market-review    { id, rating, body }         owner (not the seller) → { ok }
//   POST /v1/market-report    { id, reason, note }         → { ok }
//   POST /v1/market-sales     {}                           seller → { items, sales, earned, commissionBps, payouts:false }
//   POST /v1/market-admin     { action, id?, uid? }        admins (MARKET_ADMIN_UIDS) → depends
//   GET  /market/<id>/thumb.jpg                            public thumbnail
// Browsing (list, item, thumbnail) works for anonymous sessions too; everything else needs a real login.
import { HttpError, b64Decode, corsHeaders, isSet, log, now, randomToken, sha256Hex } from './util.js';
import { limitBy } from './limits.js';
import { anonId, cleanMultiline, cleanText, getProfile, realUser } from './account.js';
import { admins, balanceOf, ensureWallet, isConstraint, isTest, ledgerRow, summary } from './wallet.js';
import { jpegInfo } from './album.js';

export const FILES_SQL = `-- 프레임 마켓 files (server/src/market.js). Its own D1 database (binding MARKET_DB), apply with:
--   npx wrangler d1 migrations apply moment-cut-market --remote
CREATE TABLE IF NOT EXISTS market_files (
  item_id     TEXT    PRIMARY KEY CHECK (length(item_id) = 16),
  file        TEXT    NOT NULL,                     -- the momentcut-frame JSON (validated), ≤ MARKET_FILE_MAX_KB
  file_size   INTEGER NOT NULL,
  thumb       TEXT,                                 -- base64 JPEG preview made by the creator's app
  thumb_size  INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL
) WITHOUT ROWID;
-- 'bytes' = stored bytes of all files + thumbnails; 'up:<YYYY-MM-DD>' = uploads that UTC day.
CREATE TABLE IF NOT EXISTS market_counters (
  k  TEXT    PRIMARY KEY,
  n  INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
`;

export const LIMITS = {
  marketList: { user: [240, 600], ip: [600, 600] },
  marketItem: { user: [240, 600], ip: [600, 600] },
  marketThumb: { ip: [1500, 600] },
  marketUpload: { user: [20, 3600] },
  marketDelete: { user: [60, 3600] },
  marketBuy: { user: [60, 3600] },
  marketDownload: { user: [120, 3600] },
  marketLike: { user: [240, 3600] },
  marketReview: { user: [30, 3600] },
  marketReport: { user: [20, 86400] },
  marketSales: { user: [60, 600] },
  marketAdmin: { user: [300, 600] }
};
const ID_RE = /^[A-Za-z0-9_-]{16}$/;
const LAYOUTS = ['strip', 'wide', 'square'];
const REASONS = ['copyright', 'offensive', 'spam', 'personal', 'other'];
const DAY = 86400000;
const num = (v, d, lo, hi) => { const n = Number(v); return v != null && String(v).trim() !== '' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : d; };
export function caps(env) {
  return {
    fileBytes: num(env.MARKET_FILE_MAX_KB, 1200, 32, 1500) * 1024,
    thumbBytes: num(env.MARKET_THUMB_MAX_KB, 120, 16, 400) * 1024,
    maxItems: num(env.MARKET_MAX_ITEMS, 20, 1, 500),
    userDaily: num(env.MARKET_USER_DAILY, 10, 1, 500),
    daily: num(env.MARKET_DAILY_UPLOADS, 300, 1, 20000),
    maxBytes: num(env.MARKET_MAX_BYTES, 400 * 1024 * 1024, 1024 * 1024, 480 * 1024 * 1024),
    commissionBps: num(env.MARKET_COMMISSION_BPS, 3000, 0, 9000),
    maxPrice: num(env.MARKET_MAX_PRICE, 50000, 100, 1000000),
    autoHide: num(env.MARKET_AUTO_HIDE_REPORTS, 5, 1, 1000)
  };
}
function files(env) {
  if (!env.MARKET_DB || typeof env.MARKET_DB.prepare !== 'function') throw new HttpError(503, 'not_configured', 'server is missing the MARKET_DB database');
  return env.MARKET_DB;
}
const isAdmin = (env, who) => !!who && admins(env).includes(who.uid);

/* ---------- frame file validation ---------- */
// The client re-checks everything again on import (studio.js sanitizeFrame); this stops junk, oversized or active
// content from being stored or sold at all.
const IMG_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const ED_RE = /^[a-z]{2,8}$/;
function imageOk(s) {
  const m = IMG_RE.exec(s);
  if (!m) return false;
  let head;
  try { head = b64Decode(m[2].slice(0, 32)); } catch (e) { return false; }
  if (m[1] === 'png') return head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
  if (m[1] === 'jpeg') return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  return head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 && head[8] === 0x57 && head[9] === 0x45;   // RIFF….WEBP
}
// Walks the cfg: plain JSON, bounded depth/keys/strings, no URLs or markup anywhere except the logo picture.
function checkCfg(v, depth, budget, path) {
  if (--budget.n < 0) throw new HttpError(400, 'bad_frame', 'too many values');
  if (v === null || typeof v === 'number' || typeof v === 'boolean') { if (typeof v === 'number' && !Number.isFinite(v)) throw new HttpError(400, 'bad_frame', 'number'); return; }
  if (typeof v === 'string') {
    if (path === 'cfg.logo.src') { if (v.length > 900 * 1024 || !imageOk(v)) throw new HttpError(400, 'bad_frame', 'logo'); return; }
    if (v.length > 400) throw new HttpError(400, 'bad_frame', 'string too long at ' + path);
    if (/^\s*(https?:|javascript:|data:|blob:|file:)/i.test(v) || /<\s*\/?\s*[a-z!]/i.test(v)) throw new HttpError(400, 'bad_frame', 'link or markup at ' + path);
    return;
  }
  if (depth > 5) throw new HttpError(400, 'bad_frame', 'too deep');
  if (Array.isArray(v)) { if (v.length > 60) throw new HttpError(400, 'bad_frame', 'array'); v.forEach((x, i) => checkCfg(x, depth + 1, budget, path + '[' + i + ']')); return; }
  if (typeof v !== 'object') throw new HttpError(400, 'bad_frame', 'type');
  const keys = Object.keys(v);
  if (keys.length > 120) throw new HttpError(400, 'bad_frame', 'keys');
  for (const k of keys) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(k) || k === '__proto__' || k === 'constructor' || k === 'prototype') throw new HttpError(400, 'bad_frame', 'key');
    checkCfg(v[k], depth + 1, budget, path + '.' + k);
  }
}
export function validateFrameFile(text, maxBytes) {
  if (typeof text !== 'string' || !text) throw new HttpError(400, 'bad_frame', 'file');
  if (text.length > maxBytes) throw new HttpError(413, 'too_large', 'frame file too large', { maxBytes });
  let raw;
  try { raw = JSON.parse(text); } catch (e) { throw new HttpError(400, 'bad_frame', 'json'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.kind !== 'momentcut-frame' || !(raw.v === 1 || raw.v === 2)) throw new HttpError(400, 'bad_frame', 'kind');
  for (const k of Object.keys(raw)) if (!['kind', 'v', 'name', 'edition', 'created', 'cfg', 'images'].includes(k)) throw new HttpError(400, 'bad_frame', 'top-level key');
  const cfg = raw.cfg;
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new HttpError(400, 'bad_frame', 'cfg');
  checkCfg(cfg, 0, { n: 4000 }, 'cfg');
  const edition = typeof cfg.edition === 'string' && ED_RE.test(cfg.edition) ? cfg.edition : 'xmas';
  const layout = LAYOUTS.includes(cfg.layout) ? cfg.layout : 'strip';
  const images = {};
  if (raw.images != null) {
    if (typeof raw.images !== 'object' || Array.isArray(raw.images)) throw new HttpError(400, 'bad_frame', 'images');
    const ids = Object.keys(raw.images);
    if (ids.length > 3) throw new HttpError(400, 'bad_frame', 'too many pictures');
    const used = new Set(cfg.overlay && typeof cfg.overlay === 'object' ? LAYOUTS.map((l) => cfg.overlay[l]).filter((x) => typeof x === 'string') : []);
    for (const id of ids) {
      if (!/^[A-Za-z0-9_-]{1,48}$/.test(id) || !used.has(id)) throw new HttpError(400, 'bad_frame', 'picture id');
      const d = raw.images[id];
      if (typeof d !== 'string' || !imageOk(d)) throw new HttpError(400, 'bad_frame', 'picture');
      images[id] = d;
    }
  }
  const clean = { kind: 'momentcut-frame', v: 2, name: typeof raw.name === 'string' ? raw.name.slice(0, 30) : '', edition, cfg };
  if (Object.keys(images).length) clean.images = images;
  // preview cfg: everything but the pictures (logo, frame pictures) — those come only with a license
  const preview = JSON.parse(JSON.stringify(cfg));
  delete preview.logo; delete preview.overlay;
  const previewText = JSON.stringify(preview);
  if (previewText.length > 32 * 1024) throw new HttpError(400, 'bad_frame', 'cfg too large');
  return { clean, text: JSON.stringify(clean), previewText, edition, layout, pictures: Object.keys(images).length + (cfg.logo ? 1 : 0) };
}
export function cleanTags(v) {
  const arr = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,#\s]+/) : [];
  const out = [];
  for (const t of arr) {
    if (typeof t !== 'string') continue;
    const s = t.replace(/[^0-9A-Za-z가-힣ㄱ-ㅎㅏ-ㅣ_]/g, '').toLowerCase().slice(0, 12);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= 6) break;
  }
  return out;
}

/* ---------- views ---------- */
async function sellerKey(env, uid) { return (await sha256Hex((isSet(env.RATE_LIMIT_SALT) ? env.RATE_LIMIT_SALT : 'moment-cut') + '|seller|' + uid)).slice(0, 12); }
async function itemView(env, r, who) {
  return {
    id: r.id, title: r.title, description: r.description, tags: r.tags ? r.tags.split(',').filter(Boolean) : [], edition: r.edition, layout: r.layout,
    price: r.price, free: r.price === 0, sellerName: r.seller_name, sellerKey: await sellerKey(env, r.seller_id), sales: r.sales, likes: r.likes,
    rating: r.rating_n ? Math.round((r.rating_sum / r.rating_n) * 10) / 10 : null, ratingN: r.rating_n, pictures: r.pictures,
    status: r.status, createdAt: r.created_at, updatedAt: r.updated_at, version: r.version, mine: !!who && r.seller_id === who.uid,
    thumb: '/market/' + r.id + '/thumb.jpg?v=' + r.version
  };
}
async function itemRow(env, id, allowDeleted) {
  if (!ID_RE.test(String(id || ''))) throw new HttpError(400, 'bad_request', 'id');
  const r = await env.DB.prepare('SELECT * FROM market_items WHERE id = ?').bind(id).first();
  if (!r || (r.status === 'deleted' && !allowDeleted)) throw new HttpError(404, 'not_found', 'item');
  return r;
}
const visible = (r, who, env) => r.status === 'live' || (who && (r.seller_id === who.uid || isAdmin(env, who)));
const owns = async (env, id, uid) => !!(await env.DB.prepare('SELECT 1 AS x FROM market_licenses WHERE item_id = ? AND uid = ?').bind(id, uid).first());

/* ---------- browse ---------- */
async function marketList(req, env, body, who) {
  await limitBy(req, env, 'marketList', who, LIMITS.marketList);
  const sort = String(body.sort || 'new');
  const lim = 24, offset = num(body.offset, 0, 0, 480);
  const where = [], args = [];
  let order = 'i.created_at DESC';
  let from = 'market_items i';
  if (sort === 'mine') { realUser(who); where.push("i.seller_id = ? AND i.status != 'deleted'"); args.push(who.uid); }
  else if (sort === 'owned') { realUser(who); from = 'market_licenses l JOIN market_items i ON i.id = l.item_id'; where.push("l.uid = ? AND i.status != 'blocked'"); args.push(who.uid); order = 'l.created_at DESC'; }
  else {
    where.push("i.status = 'live'");
    if (sort === 'popular') order = '(i.sales * 3 + i.likes) DESC, i.created_at DESC';
    else if (sort === 'free') where.push('i.price = 0');
    else if (sort !== 'new') throw new HttpError(400, 'bad_request', 'sort');
  }
  if (body.edition) { const e = String(body.edition); if (!ED_RE.test(e)) throw new HttpError(400, 'bad_request', 'edition'); where.push('i.edition = ?'); args.push(e); }
  const tag = cleanTags([String(body.tag || '')])[0];
  if (tag) { where.push("(',' || i.tags || ',') LIKE ? ESCAPE '\\'"); args.push('%,' + tag.replace(/[\\%_]/g, '\\$&') + ',%'); }
  const q = cleanText(body.q, 40).toLowerCase();
  if (q) {
    const like = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
    where.push("(lower(i.title) LIKE ? ESCAPE '\\' OR i.tags LIKE ? ESCAPE '\\' OR lower(i.seller_name) LIKE ? ESCAPE '\\' OR lower(i.description) LIKE ? ESCAPE '\\')");
    args.push(like, like, like, like);
  }
  const rows = (await env.DB.prepare(`SELECT i.* FROM ${from} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`).bind(...args, lim + 1, offset).all()).results;
  const items = [];
  for (const r of rows.slice(0, lim)) items.push(await itemView(env, r, who));
  if (who && items.length) {
    const ids = items.map((x) => x.id);
    const own = new Set((await env.DB.prepare(`SELECT item_id FROM market_licenses WHERE uid = ? AND item_id IN (${ids.map(() => '?').join(',')})`).bind(who.uid, ...ids).all()).results.map((x) => x.item_id));
    const lk = new Set((await env.DB.prepare(`SELECT item_id FROM market_likes WHERE uid = ? AND item_id IN (${ids.map(() => '?').join(',')})`).bind(who.uid, ...ids).all()).results.map((x) => x.item_id));
    items.forEach((x) => { x.owned = own.has(x.id); x.liked = lk.has(x.id); });
  }
  return { items, next: rows.length > lim ? offset + lim : null, commissionBps: caps(env).commissionBps, test: isTest(env) };
}
async function marketItem(req, env, body, who) {
  await limitBy(req, env, 'marketItem', who, LIMITS.marketItem);
  const r = await itemRow(env, body.id);
  const owned = who ? await owns(env, r.id, who.uid) : false;
  if (!visible(r, who, env) && !(owned && r.status === 'hidden')) throw new HttpError(404, 'not_found', 'item');
  const item = await itemView(env, r, who);
  const reviews = (await env.DB.prepare('SELECT uid, rating, body, author, created_at FROM market_reviews WHERE item_id = ? AND hidden = 0 ORDER BY created_at DESC LIMIT 20').bind(r.id).all()).results
    .map((x) => ({ rating: x.rating, body: x.body, author: x.author || '사용자', at: x.created_at, mine: !!who && x.uid === who.uid }));
  const liked = who ? !!(await env.DB.prepare('SELECT 1 AS x FROM market_likes WHERE item_id = ? AND uid = ?').bind(r.id, who.uid).first()) : false;
  let previewCfg = null;
  try { previewCfg = JSON.parse(r.preview_cfg); } catch (e) { previewCfg = null; }
  return { item: Object.assign(item, { owned, liked }), previewCfg, reviews, commissionBps: caps(env).commissionBps, test: isTest(env), admin: isAdmin(env, who) };
}

/* ---------- sell ---------- */
async function readBody(req, max) {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > max) throw new HttpError(413, 'too_large', 'body too large', { maxBytes: max });
  const t = await req.text();
  if (t.length > max) throw new HttpError(413, 'too_large', 'body too large', { maxBytes: max });
  let v;
  try { v = JSON.parse(t); } catch (e) { throw new HttpError(400, 'bad_request', 'invalid json'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'bad_request', 'invalid json');
  return v;
}
const dayKey = () => 'up:' + new Date(now()).toISOString().slice(0, 10);
async function marketUpload(req, env, _b, who) {
  realUser(who);
  const c = caps(env);
  const F = files(env);
  await limitBy(req, env, 'marketUpload', who, LIMITS.marketUpload);
  const body = await readBody(req, c.fileBytes + c.thumbBytes * 1.4 + 8192);
  const p = await getProfile(env, who.uid);
  if (!p || !p.seller_name || !p.seller_agreed_at) throw new HttpError(403, 'seller_required', 'set a seller name and accept the seller terms first');
  const title = cleanText(body.title, 30);
  if (title.length < 2) throw new HttpError(400, 'bad_title', 'title');
  const description = cleanMultiline(body.description, 400);
  const tags = cleanTags(body.tags);
  const price = Number(body.price);
  if (!Number.isInteger(price) || price < 0 || price > c.maxPrice || (price > 0 && (price < 100 || price % 100))) throw new HttpError(400, 'bad_price', 'price: 0 or 100…' + c.maxPrice + ' in steps of 100');
  const metaOnly = !!body.id && (body.file == null || body.file === '');      // edit title/price/… and keep the file
  const f = metaOnly ? null : validateFrameFile(body.file, c.fileBytes);
  let thumb = null;
  if (body.thumb != null && body.thumb !== '') {
    if (typeof body.thumb !== 'string' || body.thumb.length > c.thumbBytes * 1.37 + 4) throw new HttpError(413, 'too_large', 'thumbnail too large', { maxBytes: c.thumbBytes });
    let u8; try { u8 = b64Decode(body.thumb); } catch (e) { throw new HttpError(400, 'bad_image', 'thumb'); }
    const info = jpegInfo(u8);
    if (!info || u8.length > c.thumbBytes || info.w > 1200 || info.h > 1600) throw new HttpError(400, 'bad_image', 'thumbnail: JPEG ≤ 1200×1600');
    thumb = body.thumb;
  }
  const t = now();
  let id = body.id ? String(body.id) : null;
  let old = null;
  if (id) {
    old = await itemRow(env, id);
    if (old.seller_id !== who.uid) throw new HttpError(403, 'forbidden', 'not yours');
    if (old.status === 'blocked') throw new HttpError(403, 'blocked', 'this listing was taken down');
  } else {
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM market_items WHERE seller_id = ? AND status != 'deleted'").bind(who.uid).first();
    if (n && n.n >= c.maxItems) throw new HttpError(409, 'too_many_items', 'listing limit', { limit: c.maxItems });
    await limitBy(req, env, 'marketUploadDay', who, { user: [c.userDaily, 86400] });
    id = randomToken(12);
  }
  if (metaOnly) {
    await env.DB.prepare(`UPDATE market_items SET title = ?, description = ?, tags = ?, price = ?, seller_name = ?, version = version + 1, updated_at = ?
      WHERE id = ? AND seller_id = ?`).bind(title, description, tags.join(','), price, p.seller_name, t, id, who.uid).run();
    if (thumb) {
      const prevT = await F.prepare('SELECT thumb_size FROM market_files WHERE item_id = ?').bind(id).first();
      await F.batch([F.prepare('UPDATE market_files SET thumb = ?, thumb_size = ?, updated_at = ? WHERE item_id = ?').bind(thumb, thumb.length, t, id),
        F.prepare("UPDATE market_counters SET n = MAX(0, n + ?) WHERE k = 'bytes'").bind(thumb.length - (prevT ? prevT.thumb_size : 0))]);
    }
    return { item: await itemView(env, await env.DB.prepare('SELECT * FROM market_items WHERE id = ?').bind(id).first(), who) };
  }
  // global caps (files database)
  const day = await F.prepare('SELECT n FROM market_counters WHERE k = ?').bind(dayKey()).first();
  if (day && day.n >= c.daily) throw new HttpError(429, 'daily_cap', 'daily upload cap reached', { retryAfter: Math.ceil((DAY - (t % DAY)) / 1000) });
  const prev = old ? await F.prepare('SELECT file_size, thumb_size FROM market_files WHERE item_id = ?').bind(id).first() : null;
  const size = f.text.length + (thumb ? thumb.length : 0);
  const delta = size - (prev ? prev.file_size + prev.thumb_size : 0);
  const used = await F.prepare("SELECT n FROM market_counters WHERE k = 'bytes'").first();
  if (delta > 0 && (used ? used.n : 0) + delta > c.maxBytes) throw new HttpError(507, 'storage_full', 'market storage is full');
  const keepThumb = !thumb && prev;
  await F.batch([
    F.prepare(`INSERT INTO market_files (item_id, file, file_size, thumb, thumb_size, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (item_id) DO UPDATE SET file = excluded.file, file_size = excluded.file_size,
        thumb = ${keepThumb ? 'market_files.thumb' : 'excluded.thumb'}, thumb_size = ${keepThumb ? 'market_files.thumb_size' : 'excluded.thumb_size'}, updated_at = excluded.updated_at`)
      .bind(id, f.text, f.text.length, thumb, thumb ? thumb.length : 0, t),
    F.prepare("INSERT INTO market_counters (k, n) VALUES ('bytes', ?) ON CONFLICT (k) DO UPDATE SET n = MAX(0, n + excluded.n)").bind(keepThumb ? f.text.length - prev.file_size : delta),
    F.prepare('INSERT INTO market_counters (k, n) VALUES (?, 1) ON CONFLICT (k) DO UPDATE SET n = n + 1').bind(dayKey())
  ]);
  try {
    if (old) {
      await env.DB.prepare(`UPDATE market_items SET title = ?, description = ?, tags = ?, edition = ?, layout = ?, price = ?, preview_cfg = ?, pictures = ?,
        seller_name = ?, version = version + 1, updated_at = ? WHERE id = ? AND seller_id = ?`)
        .bind(title, description, tags.join(','), f.edition, f.layout, price, f.previewText, f.pictures, p.seller_name, t, id, who.uid).run();
    } else {
      await env.DB.prepare(`INSERT INTO market_items (id, seller_id, seller_name, title, description, tags, edition, layout, price, preview_cfg, pictures, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'live', ?, ?)`)
        .bind(id, who.uid, p.seller_name, title, description, tags.join(','), f.edition, f.layout, price, f.previewText, f.pictures, t, t).run();
    }
  } catch (e) {
    if (!old) { await F.batch([F.prepare('DELETE FROM market_files WHERE item_id = ?').bind(id), F.prepare("UPDATE market_counters SET n = MAX(0, n - ?) WHERE k = 'bytes'").bind(size)]); }
    throw e;
  }
  log('market', old ? 'updated' : 'listed', { price, pictures: f.pictures });
  return { item: await itemView(env, await env.DB.prepare('SELECT * FROM market_items WHERE id = ?').bind(id).first(), who) };
}
async function marketDelete(req, env, body, who) {
  realUser(who);
  await limitBy(req, env, 'marketDelete', who, LIMITS.marketDelete);
  const r = await itemRow(env, body.id);
  if (r.seller_id !== who.uid) throw new HttpError(403, 'forbidden', 'not yours');
  // Buyers keep the frame they already downloaded into 내 프레임; the file stays so they can download it again.
  await env.DB.prepare("UPDATE market_items SET status = 'deleted', updated_at = ? WHERE id = ?").bind(now(), r.id).run();
  const anyLicense = await env.DB.prepare('SELECT 1 AS x FROM market_licenses WHERE item_id = ? LIMIT 1').bind(r.id).first();
  if (!anyLicense) await dropFile(env, r.id);
  return { ok: true };
}
async function dropFile(env, id) {
  const F = files(env);
  const prev = await F.prepare('SELECT file_size, thumb_size FROM market_files WHERE item_id = ?').bind(id).first();
  if (!prev) return;
  await F.batch([F.prepare('DELETE FROM market_files WHERE item_id = ?').bind(id), F.prepare("UPDATE market_counters SET n = MAX(0, n - ?) WHERE k = 'bytes'").bind(prev.file_size + prev.thumb_size)]);
}

/* ---------- buy ---------- */
async function marketBuy(req, env, body, who) {
  realUser(who);
  await limitBy(req, env, 'marketBuy', who, LIMITS.marketBuy);
  const r = await itemRow(env, body.id);
  if (await owns(env, r.id, who.uid)) return Object.assign({ ok: true, owned: true, already: true }, await balanceOf(env, who.uid));
  if (r.status !== 'live') throw new HttpError(404, 'not_available', 'not for sale');
  if (r.seller_id === who.uid) throw new HttpError(400, 'own_item', 'your own listing');
  const t = now();
  if (r.price === 0) {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO market_licenses (item_id, uid, price, sale_id, created_at) VALUES (?, ?, 0, NULL, ?) ON CONFLICT DO NOTHING').bind(r.id, who.uid, t),
      env.DB.prepare('UPDATE market_items SET sales = sales + 1 WHERE id = ?').bind(r.id)
    ]);
    return Object.assign({ ok: true, owned: true, price: 0 }, await balanceOf(env, who.uid));
  }
  const expect = Number(body.price);
  if (Number.isFinite(expect) && expect !== r.price) throw new HttpError(409, 'price_changed', 'price changed', { limit: r.price });
  const c = caps(env);
  const fee = Math.floor((r.price * c.commissionBps) / 10000), share = r.price - fee;
  const saleId = 's_' + randomToken(12);
  const idem = /^[A-Za-z0-9_-]{8,64}$/.test(String(body.idem || '')) ? 'buy:' + body.idem : 'buy:' + r.id;
  const buyLedger = 'l_' + randomToken(12);
  try {
    await env.DB.batch([
      ensureWallet(env, who.uid, t),
      ensureWallet(env, r.seller_id, t),
      // guard row: NULL amount (→ NOT NULL fails → whole batch rolls back) unless the listing is still live at this price
      env.DB.prepare(`INSERT INTO ledger (id, uid, kind, bucket, amount, balance_after, ref, idem, test, memo, created_at)
        VALUES (?, ?, 'purchase', 'balance', -(SELECT price FROM market_items WHERE id = ? AND status = 'live' AND price = ? AND seller_id != ?), NULL, ?, ?, ?, ?, ?)`)
        .bind(buyLedger, who.uid, r.id, r.price, who.uid, saleId, idem, isTest(env) ? 1 : 0, r.title.slice(0, 80), t),
      env.DB.prepare('UPDATE wallets SET balance = balance - ?, updated_at = ? WHERE uid = ?').bind(r.price, t, who.uid),          // CHECK (balance >= 0)
      env.DB.prepare('UPDATE ledger SET balance_after = (SELECT balance FROM wallets WHERE uid = ?) WHERE id = ?').bind(who.uid, buyLedger),
      env.DB.prepare('INSERT INTO market_licenses (item_id, uid, price, sale_id, created_at) VALUES (?, ?, ?, ?, ?)').bind(r.id, who.uid, r.price, saleId, t),  // PK: once
      env.DB.prepare('UPDATE wallets SET earned = earned + ?, updated_at = ? WHERE uid = ?').bind(share, t, r.seller_id),
      ledgerRow(env, { uid: r.seller_id, kind: 'sale', bucket: 'earned', amount: share, ref: saleId, memo: r.title, t }),
      ledgerRow(env, { uid: 'platform', kind: 'commission', bucket: 'platform', amount: fee, ref: saleId, memo: r.id, t }),
      env.DB.prepare(`INSERT INTO market_sales (id, item_id, buyer_id, seller_id, price, commission_bps, fee, share, test, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(saleId, r.id, who.uid, r.seller_id, r.price, c.commissionBps, fee, share, isTest(env) ? 1 : 0, t),
      env.DB.prepare('UPDATE market_items SET sales = sales + 1 WHERE id = ?').bind(r.id)
    ]);
  } catch (e) {
    if (!isConstraint(e)) throw e;
    if (await owns(env, r.id, who.uid)) return Object.assign({ ok: true, owned: true, already: true }, await balanceOf(env, who.uid));
    const now2 = await env.DB.prepare('SELECT status, price FROM market_items WHERE id = ?').bind(r.id).first();
    if (!now2 || now2.status !== 'live') throw new HttpError(404, 'not_available', 'not for sale');
    if (now2.price !== r.price) throw new HttpError(409, 'price_changed', 'price changed');
    const b = await balanceOf(env, who.uid);
    if (b.balance < r.price) throw new HttpError(402, 'insufficient_credits', 'not enough credits', { need: r.price - b.balance });
    throw new HttpError(409, 'conflict', 'try again');
  }
  log('market', 'sold', { price: r.price, fee, test: isTest(env) });
  return Object.assign({ ok: true, owned: true, price: r.price }, await balanceOf(env, who.uid));
}
async function marketDownload(req, env, body, who) {
  realUser(who);
  await limitBy(req, env, 'marketDownload', who, LIMITS.marketDownload);
  const r = await itemRow(env, body.id, true);
  const mine = r.seller_id === who.uid;
  if (r.status === 'blocked' && !mine && !isAdmin(env, who)) throw new HttpError(451, 'blocked', 'taken down');
  if (!mine && !isAdmin(env, who) && !(await owns(env, r.id, who.uid))) throw new HttpError(402, 'license_required', 'buy it first');
  const f = await files(env).prepare('SELECT file FROM market_files WHERE item_id = ?').bind(r.id).first();
  if (!f) throw new HttpError(404, 'not_found', 'file');
  return { id: r.id, name: r.title, file: f.file, version: r.version };
}

/* ---------- social ---------- */
async function marketLike(req, env, body, who) {
  realUser(who);
  await limitBy(req, env, 'marketLike', who, LIMITS.marketLike);
  const r = await itemRow(env, body.id);
  const on = body.on !== false;
  await env.DB.batch([
    on ? env.DB.prepare('INSERT INTO market_likes (item_id, uid, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').bind(r.id, who.uid, now())
      : env.DB.prepare('DELETE FROM market_likes WHERE item_id = ? AND uid = ?').bind(r.id, who.uid),
    env.DB.prepare('UPDATE market_items SET likes = (SELECT COUNT(*) FROM market_likes WHERE item_id = ?) WHERE id = ?').bind(r.id, r.id)
  ]);
  const x = await env.DB.prepare('SELECT likes FROM market_items WHERE id = ?').bind(r.id).first();
  return { liked: on, likes: x.likes };
}
const rerate = (env, id) => env.DB.prepare(`UPDATE market_items SET rating_sum = (SELECT COALESCE(SUM(rating), 0) FROM market_reviews WHERE item_id = ?1 AND hidden = 0),
  rating_n = (SELECT COUNT(*) FROM market_reviews WHERE item_id = ?1 AND hidden = 0) WHERE id = ?1`).bind(id);
async function marketReview(req, env, body, who) {
  realUser(who);
  await limitBy(req, env, 'marketReview', who, LIMITS.marketReview);
  const r = await itemRow(env, body.id);
  if (r.seller_id === who.uid) throw new HttpError(400, 'own_item', 'your own listing');
  if (!(await owns(env, r.id, who.uid))) throw new HttpError(403, 'license_required', 'only people who got this frame can review it');
  if (body.remove === true) { await env.DB.batch([env.DB.prepare('DELETE FROM market_reviews WHERE item_id = ? AND uid = ?').bind(r.id, who.uid), rerate(env, r.id)]); return { ok: true }; }
  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new HttpError(400, 'bad_request', 'rating 1-5');
  const text = cleanMultiline(body.body, 300);
  const p = await getProfile(env, who.uid);
  const author = cleanText((p && p.seller_name) || '', 20) || '구매자';      // the profile name is never shown publicly
  const t = now();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO market_reviews (item_id, uid, rating, body, author, hidden, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)
      ON CONFLICT (item_id, uid) DO UPDATE SET rating = excluded.rating, body = excluded.body, author = excluded.author, updated_at = excluded.updated_at`)
      .bind(r.id, who.uid, rating, text, author, t, t),
    rerate(env, r.id)
  ]);
  return { ok: true };
}
async function marketReport(req, env, body, who) {
  realUser(who);
  await limitBy(req, env, 'marketReport', who, LIMITS.marketReport);
  const r = await itemRow(env, body.id);
  const reason = REASONS.includes(body.reason) ? body.reason : 'other';
  const note = cleanMultiline(body.note, 300);
  const t = now();
  try {
    await env.DB.prepare('INSERT INTO market_reports (id, item_id, uid, reason, note, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind('r_' + randomToken(9), r.id, who.uid, reason, note, t).run();
  } catch (e) { if (isConstraint(e)) return { ok: true, already: true }; throw e; }
  const c = caps(env);
  await env.DB.prepare(`UPDATE market_items SET reports = (SELECT COUNT(*) FROM market_reports WHERE item_id = ?1 AND resolved_at IS NULL),
    flagged = 1, status = CASE WHEN status = 'live' AND (SELECT COUNT(*) FROM market_reports WHERE item_id = ?1 AND resolved_at IS NULL) >= ?2 THEN 'hidden' ELSE status END
    WHERE id = ?1`).bind(r.id, c.autoHide).run();
  log('market', 'reported', { reason });
  return { ok: true };
}

/* ---------- seller dashboard ---------- */
async function marketSales(req, env, body, who) {
  realUser(who);
  await limitBy(req, env, 'marketSales', who, LIMITS.marketSales);
  const items = (await env.DB.prepare(`SELECT id, title, price, status, sales, likes, rating_sum, rating_n, created_at,
    (SELECT COALESCE(SUM(share), 0) FROM market_sales WHERE item_id = market_items.id) AS earned FROM market_items WHERE seller_id = ? AND status != 'deleted' ORDER BY created_at DESC`).bind(who.uid).all()).results
    .map((x) => ({ id: x.id, title: x.title, price: x.price, status: x.status, sales: x.sales, likes: x.likes, rating: x.rating_n ? Math.round((x.rating_sum / x.rating_n) * 10) / 10 : null, earned: x.earned, createdAt: x.created_at }));
  const sales = (await env.DB.prepare(`SELECT s.id, s.item_id, s.price, s.fee, s.share, s.commission_bps, s.test, s.created_at, i.title FROM market_sales s
    LEFT JOIN market_items i ON i.id = s.item_id WHERE s.seller_id = ? ORDER BY s.created_at DESC LIMIT 50`).bind(who.uid).all()).results
    .map((x) => ({ id: x.id, itemId: x.item_id, title: x.title || '', price: x.price, fee: x.fee, share: x.share, commissionBps: x.commission_bps, test: !!x.test, at: x.created_at }));
  const b = await balanceOf(env, who.uid);
  return { items, sales, earned: b.earned, commissionBps: caps(env).commissionBps, payouts: false, test: isTest(env) };
}

/* ---------- admin ---------- */
async function marketAdmin(req, env, body, who) {
  realUser(who);
  if (!isAdmin(env, who)) throw new HttpError(403, 'forbidden', 'admins only');
  await limitBy(req, env, 'marketAdmin', who, LIMITS.marketAdmin);
  const a = String(body.action || '');
  const t = now();
  if (a === 'queue') {
    const rows = (await env.DB.prepare(`SELECT i.*, (SELECT group_concat(reason || ':' || replace(note, char(10), ' '), ' | ') FROM market_reports r WHERE r.item_id = i.id AND r.resolved_at IS NULL) AS why
      FROM market_items i WHERE i.flagged = 1 OR i.status IN ('hidden', 'blocked') ORDER BY i.reports DESC, i.updated_at DESC LIMIT 50`).all()).results;
    const items = [];
    for (const r of rows) items.push(Object.assign(await itemView(env, r, who), { reports: r.reports, why: r.why || '' }));
    return { items };
  }
  if (a === 'summary') return Object.assign(await summary(env), { commissionBps: caps(env).commissionBps });
  const r = await itemRow(env, body.id);
  const set = { hide: 'hidden', unhide: 'live', block: 'blocked' }[a];
  if (set) {
    await env.DB.batch([
      env.DB.prepare('UPDATE market_items SET status = ?, flagged = ?, updated_at = ? WHERE id = ?').bind(set, set === 'live' ? 0 : 1, t, r.id),
      env.DB.prepare('UPDATE market_reports SET resolved_at = ? WHERE item_id = ? AND resolved_at IS NULL').bind(t, r.id)
    ]);
    log('market', 'admin ' + a);
    return { ok: true, status: set };
  }
  if (a === 'hide-review' && typeof body.reviewer === 'string') {
    // reviewers are addressed by their position in market-item's review list order, never by uid
    const rows = (await env.DB.prepare('SELECT uid FROM market_reviews WHERE item_id = ? AND hidden = 0 ORDER BY created_at DESC LIMIT 20').bind(r.id).all()).results;
    const target = rows[num(body.reviewer, -1, -1, 19)];
    if (!target) throw new HttpError(404, 'not_found', 'review');
    await env.DB.batch([env.DB.prepare('UPDATE market_reviews SET hidden = 1 WHERE item_id = ? AND uid = ?').bind(r.id, target.uid), rerate(env, r.id)]);
    return { ok: true };
  }
  throw new HttpError(400, 'bad_request', 'action');
}

/* ---------- thumbnails ---------- */
async function thumb(req, env, m) {
  const id = m[1];
  await limitBy(req, env, 'marketThumb', null, LIMITS.marketThumb).catch((e) => { if (e.code !== 'auth') throw e; });
  const r = await env.DB.prepare('SELECT status FROM market_items WHERE id = ?').bind(id).first();
  if (!r || r.status === 'deleted' || r.status === 'blocked') throw new HttpError(404, 'not_found', 'item');
  const f = await files(env).prepare('SELECT thumb FROM market_files WHERE item_id = ?').bind(id).first();
  if (!f || !f.thumb) throw new HttpError(404, 'not_found', 'thumb');
  return new Response(b64Decode(f.thumb), { status: 200, headers: Object.assign({}, corsHeaders(req, env), {
    'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'cross-origin' }) });
}

export const routes = {
  'market-list': { fn: marketList, auth: 'optional' },
  'market-item': { fn: marketItem, auth: 'optional' },
  'market-upload': { fn: marketUpload, auth: 'required', raw: true },
  'market-delete': { fn: marketDelete, auth: 'required' },
  'market-buy': { fn: marketBuy, auth: 'required' },
  'market-download': { fn: marketDownload, auth: 'required' },
  'market-like': { fn: marketLike, auth: 'required' },
  'market-review': { fn: marketReview, auth: 'required' },
  'market-report': { fn: marketReport, auth: 'required' },
  'market-sales': { fn: marketSales, auth: 'required' },
  'market-admin': { fn: marketAdmin, auth: 'required' }
};
export const http = [{ methods: ['GET'], match: /^\/market\/([A-Za-z0-9_-]{16})\/thumb\.jpg$/, fn: thumb }];
export function health(env) { return { market: !!(env.MARKET_DB && typeof env.MARKET_DB.prepare === 'function') }; }
export async function cleanup(env) {
  if (!env.MARKET_DB) return;
  const old = 'up:' + new Date(now() - 3 * DAY).toISOString().slice(0, 10);
  await env.MARKET_DB.prepare("DELETE FROM market_counters WHERE k LIKE 'up:%' AND k < ?").bind(old).run();
  // re-count stored bytes (keeps the cap honest if a counter update was ever lost)
  await env.MARKET_DB.prepare("INSERT INTO market_counters (k, n) VALUES ('bytes', (SELECT COALESCE(SUM(file_size + thumb_size), 0) FROM market_files)) ON CONFLICT (k) DO UPDATE SET n = excluded.n").run();
}
// Seller's listings come down and their files are deleted; sale and license rows are kept with a pseudonym
// (payment/supply records, 전자상거래법 시행령 제6조); likes, reviews and the person's own reports' notes go.
export async function deleteUser(env, uid) {
  const a = await anonId(env, uid);
  const mine = (await env.DB.prepare('SELECT id FROM market_items WHERE seller_id = ?').bind(uid).all()).results.map((x) => x.id);
  const reviewed = (await env.DB.prepare('SELECT item_id FROM market_reviews WHERE uid = ?').bind(uid).all()).results.map((x) => x.item_id);
  const t = now();
  await env.DB.batch([
    env.DB.prepare("UPDATE market_items SET status = 'deleted', seller_id = ?, seller_name = '탈퇴한 사용자', updated_at = ? WHERE seller_id = ?").bind(a, t, uid),
    env.DB.prepare('UPDATE market_sales SET buyer_id = ? WHERE buyer_id = ?').bind(a, uid),
    env.DB.prepare('UPDATE market_sales SET seller_id = ? WHERE seller_id = ?').bind(a, uid),
    env.DB.prepare('UPDATE market_licenses SET uid = ? WHERE uid = ?').bind(a, uid),
    env.DB.prepare('DELETE FROM market_likes WHERE uid = ?').bind(uid),
    env.DB.prepare('DELETE FROM market_reviews WHERE uid = ?').bind(uid),
    env.DB.prepare("UPDATE market_reports SET uid = ?, note = '' WHERE uid = ?").bind(a, uid),
    ...[...new Set(reviewed)].map((id) => rerate(env, id))
  ]);
  if (env.MARKET_DB) for (const id of mine) await dropFile(env, id);
}
export const _test = { validateFrameFile, cleanTags, imageOk, caps };

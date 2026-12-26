// Offline tests for server/src/relay.js (릴레이 네컷) and server/src/gift.js (선물 링크). Node 22.13+ (node:sqlite emulates D1).
// Run: node --no-warnings test/social.test.mjs
// Part 1 calls the route functions the way index.js does (verified caller passed in). Part 2 runs through the real
// Worker (src/index.js) when relay.js / gift.js are in its MODULES list (see /tmp/social-patches/server-index.patch).
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as relay from '../src/relay.js';
import * as gift from '../src/gift.js';

const here = dirname(fileURLToPath(import.meta.url));
let fails = 0, passes = 0;
const ok = (c, m) => { if (c) passes++; else { fails++; console.log('FAIL ' + m); } if (process.env.VERBOSE) console.log((c ? 'ok   ' : 'FAIL ') + m); };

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
const migFile = join(here, '..', 'migrations-social', '0001_social.sql');
ok(existsSync(migFile) && readFileSync(migFile, 'utf8').trim() === relay.SCHEMA_SQL.trim(), 'migrations-social/0001_social.sql matches relay.SCHEMA_SQL');
const MAIN = makeD1(readFileSync(join(here, '..', 'migrations', '0001_init.sql'), 'utf8'));
const SDB = makeD1(existsSync(migFile) ? readFileSync(migFile, 'utf8') : relay.SCHEMA_SQL);
const env = { DB: MAIN, SOCIAL_DB: SDB, RATE_LIMIT_SALT: 'salt', ALLOWED_ORIGINS: 'https://shrlak.github.io', SOCIAL_VIEW_URL: 'https://shrlak.github.io/momentcut/', FIREBASE_PROJECT_ID: 'p' };

function jpeg(w = 1200, h = 900, pad = 2000) {
  const head = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00];
  const u = new Uint8Array(head.length + pad + 2);
  u.set(head); for (let i = 0; i < pad; i++) u[head.length + i] = (i * 31) & 0x7f; u[u.length - 2] = 0xff; u[u.length - 1] = 0xd9;
  return u;
}
let ipN = 1;
const freshIp = () => '203.0.113.' + (ipN++);
const host = { uid: 'hostA', provider: 'google.com' }, f1 = { uid: 'anonF1', provider: 'anonymous' }, f2 = { uid: 'anonF2', provider: 'anonymous' }, f3 = { uid: 'f3', provider: 'apple.com' };
async function call(mod, name, body, who, { ip = '198.51.100.7', raw = null, ctype = 'image/jpeg', query = '', e = env } = {}) {
  const r = mod.routes[name];
  const headers = { 'cf-connecting-ip': ip, Origin: 'https://shrlak.github.io' };
  let reqBody;
  if (r.raw) { reqBody = raw; headers['content-type'] = ctype; if (raw) headers['content-length'] = String(raw.length); }
  else { reqBody = JSON.stringify(body || {}); headers['content-type'] = 'application/json'; }
  const req = new Request('https://api.example.workers.dev/v1/' + name + query, { method: 'POST', headers, body: reqBody });
  try { return { status: 200, j: await r.fn(req, e, r.raw ? null : (body || {}), who) }; }
  catch (err) { if (!err.status) throw err; return { status: err.status, j: { error: err.code, retryAfter: err.extra && err.extra.retryAfter } }; }
}
async function get(mod, path, ip = freshIp()) {
  for (const r of mod.http) {
    const m = r.match.exec(path);
    if (!m) continue;
    try { return await r.fn(new Request('https://api.example.workers.dev' + path, { headers: { 'cf-connecting-ip': ip, Origin: 'https://shrlak.github.io' } }), env, m); }
    catch (err) { if (!err.status) throw err; return new Response(null, { status: err.status }); }
  }
  return new Response(null, { status: 404 });
}
const counter = (k) => (SDB.raw.prepare('SELECT n FROM social_counters WHERE k = ?').get(k) || { n: 0 }).n;

const CFG = { layout: 'strip', preset: 'snownight', bg: 'snownight', edition: 'xmas', titleText: '우리 넷', overlay: { strip: 'ov_abcdef' }, logo: { src: 'data:image/png;base64,' + 'A'.repeat(50000), pos: 'tc' } };

/* ================= relay ================= */
{
  // portable cfg
  const pc = JSON.parse(relay.portableCfg(CFG));
  ok(!pc.overlay && !pc.logo && pc.preset === 'snownight' && pc.layout === 'strip', 'portableCfg drops device-only frame pictures and a big logo');
  ok(JSON.parse(relay.portableCfg({ layout: 'weird', logo: { src: 'data:image/png;base64,AAAA' } })).layout === 'strip', 'unknown layout → strip, small logo kept');
  let threw = null; try { relay.portableCfg({ titleText: '<script>x</script>' }); } catch (e) { threw = e.status; }
  ok(threw === 400, 'script-looking cfg refused');
  threw = null; try { relay.portableCfg({ big: 'x'.repeat(60000) }); } catch (e) { threw = e.status; }
  ok(threw === 413, 'cfg over 48 KB refused');
  threw = null; try { relay.portableCfg([1]); } catch (e) { threw = e.status; }
  ok(threw === 400, 'array cfg refused');
  ok(JSON.parse(relay.portableCfg({ layout: 'grid9' })).layout === 'grid9', 'group layouts kept');

  // no binding → calm 503
  const nb = await call(relay, 'relay-create', { cfg: CFG }, host, { e: { DB: MAIN, RATE_LIMIT_SALT: 's' } });
  ok(nb.status === 503 && nb.j.error === 'not_configured', 'without SOCIAL_DB: 503 not_configured');

  const c = await call(relay, 'relay-create', { title: ' 우리 넷 <크리스마스>  ', cfg: CFG, days: 999 }, host);
  ok(c.status === 200 && relay.ID_RE.test(c.j.relayId) && c.j.slots === 4, 'relay-create → 22-char id, 4 slots');
  ok(c.j.viewUrl === 'https://shrlak.github.io/momentcut/?relay=' + c.j.relayId, 'viewUrl = site ?relay=<id>');
  ok(Math.abs(c.j.expiresAt - Date.now() - 30 * 86400000) < 5000, 'days capped at RELAY_DAYS (30)');
  const RID = c.j.relayId;
  const row = SDB.raw.prepare('SELECT title, cfg FROM relays WHERE id = ?').get(RID);
  ok(row.title === '우리 넷 크리스마스' && !JSON.parse(row.cfg).overlay, 'title cleaned, cfg stored portable');

  const bad = await call(relay, 'relay-create', { cfg: 'nope' }, host);
  ok(bad.status === 400, 'relay-create without a cfg object → 400');

  // view without a token
  let v = await call(relay, 'relay-view', { relayId: RID }, null, { ip: freshIp() });
  ok(v.status === 200 && v.j.relay.count === 0 && v.j.cuts.length === 0 && v.j.host === false && v.j.relay.cfg.preset === 'snownight', 'relay-view without a token: empty, cfg returned');
  ok((await call(relay, 'relay-view', { relayId: RID }, host)).j.host === true, 'host sees host:true');
  ok((await call(relay, 'relay-view', { relayId: 'x'.repeat(21) }, null)).status === 400, 'bad id → 400');
  ok((await call(relay, 'relay-view', { relayId: 'Z'.repeat(22) }, null)).status === 404, 'unknown id → 404');

  // cuts
  const q = (slot, name) => '?relay=' + RID + (slot != null ? '&slot=' + slot : '') + (name ? '&name=' + encodeURIComponent(name) : '');
  let r1 = await call(relay, 'relay-cut', null, host, { raw: jpeg(), query: q(0, '스펜서') });
  ok(r1.status === 200 && r1.j.slot === 0 && relay.CID_RE.test(r1.j.cutId) && r1.j.count === 1 && !r1.j.done, 'host fills slot 1');
  const again = await call(relay, 'relay-cut', null, host, { raw: jpeg(), query: q(1) });
  ok(again.status === 409 && again.j.error === 'already_in', 'one cut per person (multi off)');
  const taken = await call(relay, 'relay-cut', null, f1, { raw: jpeg(), query: q(0, '지민') });
  ok(taken.status === 409 && taken.j.error === 'slot_taken', 'a filled slot can\'t be taken');
  ok((await call(relay, 'relay-cut', null, f1, { raw: jpeg(), query: q(7) })).status === 400, 'slot out of range → 400');
  ok((await call(relay, 'relay-cut', null, f1, { raw: jpeg(), query: q(1), ctype: 'image/png' })).status === 415, 'PNG content type → 415');
  ok((await call(relay, 'relay-cut', null, f1, { raw: new Uint8Array(3000), query: q(1) })).status === 400, 'not a JPEG → 400');
  ok((await call(relay, 'relay-cut', null, f1, { raw: jpeg(1200, 900, 420 * 1024), query: q(1) })).status === 413, 'over 400 KB → 413');
  const r2 = await call(relay, 'relay-cut', null, f1, { raw: jpeg(), query: q(-1, '지민<b>이</b>는최고야최고최고') });
  ok(r2.status === 200 && r2.j.slot === 1 && r2.j.count === 2, 'slot -1 → first free slot');
  const cutRow = SDB.raw.prepare('SELECT name, author FROM relay_cuts WHERE relay_id = ? AND slot = 1').get(RID);
  ok(cutRow.name.length <= 12 && !/[<>]/.test(cutRow.name) && cutRow.author === 'anonF1', 'nickname cleaned (≤ 12 chars)');

  v = await call(relay, 'relay-view', { relayId: RID }, f1, { ip: freshIp() });
  ok(v.j.cuts.length === 2 && v.j.cuts[1].mine === true && v.j.cuts[0].mine === false && v.j.cuts[0].name === '스펜서', 'view: cuts with names, mine flag');
  ok(v.j.cuts[0].path === '/relay/' + RID + '/' + r1.j.cutId + '.jpg', 'cut path');
  const im = await get(relay, v.j.cuts[0].path);
  const ib = new Uint8Array(await im.arrayBuffer());
  ok(im.status === 200 && im.headers.get('content-type') === 'image/jpeg' && ib[0] === 0xff && ib[1] === 0xd8 && ib.length === jpeg().length, 'GET cut → the JPEG');
  ok(im.headers.get('access-control-allow-origin') === 'https://shrlak.github.io', 'GET cut has CORS for the app (canvas stays clean)');
  ok((await get(relay, '/relay/' + RID + '/' + 'A'.repeat(16) + '.jpg')).status === 404, 'unknown cut → 404');

  // author removes own cut; others can't
  ok((await call(relay, 'relay-manage', { relayId: RID, action: 'remove-cut', slot: 0 }, f1)).status === 403, 'a friend can\'t remove someone else\'s cut');
  const rm = await call(relay, 'relay-manage', { relayId: RID, action: 'remove-cut', slot: 1 }, f1);
  ok(rm.status === 200 && rm.j.relay.count === 1, 'a friend removes their own cut');
  ok((await call(relay, 'relay-manage', { relayId: RID, action: 'close' }, f1)).status === 404, 'only the host can close');
  // fill up
  await call(relay, 'relay-cut', null, f1, { raw: jpeg(), query: q(1, 'A') });
  await call(relay, 'relay-cut', null, f2, { raw: jpeg(), query: q(2, 'B') });
  const r4 = await call(relay, 'relay-cut', null, f3, { raw: jpeg(), query: q(3, 'C') });
  ok(r4.status === 200 && r4.j.done === true && r4.j.count === 4, 'fourth cut → done');
  v = await call(relay, 'relay-view', { relayId: RID }, null, { ip: freshIp() });
  ok(v.j.relay.done && v.j.relay.finished && v.j.cuts.length === 4, 'view: done/finished');
  const full = await call(relay, 'relay-cut', null, { uid: 'z9', provider: 'anonymous' }, { raw: jpeg(), query: q(-1) });
  ok(full.status === 409 && full.j.error === 'relay_full', 'no more cuts once done');
  const bytesNow = counter('bytes');
  ok(bytesNow > 0 && counter('up:' + new Date().toISOString().slice(0, 10)) === 5, 'byte + daily counters');

  // mine
  const m = await call(relay, 'relay-mine', {}, f2);
  ok(m.status === 200 && m.j.relays.length === 1 && m.j.relays[0].host === false && m.j.relays[0].cfg === undefined, 'relay-mine: relays I took part in');
  ok((await call(relay, 'relay-mine', {}, host)).j.relays[0].host === true, 'relay-mine: host');

  // second relay, close with empty slots, multi
  const c2 = await call(relay, 'relay-create', { cfg: { layout: 'square' }, multi: true }, host);
  const q2 = (s) => '?relay=' + c2.j.relayId + '&slot=' + s;
  ok((await call(relay, 'relay-cut', null, host, { raw: jpeg(), query: q2(0) })).status === 200 && (await call(relay, 'relay-cut', null, host, { raw: jpeg(), query: q2(1) })).status === 200, 'multi: the host fills two slots');
  const cl = await call(relay, 'relay-manage', { relayId: c2.j.relayId, action: 'close' }, host);
  ok(cl.status === 200 && cl.j.relay.closed && cl.j.relay.finished && !cl.j.relay.done, 'host closes early → finished, not done');
  ok((await call(relay, 'relay-cut', null, f1, { raw: jpeg(), query: q2(2) })).j.error === 'relay_closed', 'closed relay takes no cuts');
  ok((await call(relay, 'relay-manage', { relayId: c2.j.relayId, action: 'reopen' }, host)).j.relay.closed === false, 'reopen');
  ok((await call(relay, 'relay-manage', { relayId: c2.j.relayId, action: 'bogus' }, host)).status === 400, 'unknown action → 400');
  const before = counter('bytes');
  ok((await call(relay, 'relay-manage', { relayId: c2.j.relayId, action: 'delete' }, host)).status === 200, 'host deletes a relay');
  ok(!SDB.raw.prepare('SELECT 1 FROM relay_cuts WHERE relay_id = ?').get(c2.j.relayId) && counter('bytes') < before, 'its cuts and bytes are gone');

  // rate limit: view per IP
  const ip = freshIp(); let last = null;
  for (let i = 0; i < 241; i++) last = await call(relay, 'relay-view', { relayId: RID }, null, { ip });
  ok(last.status === 429, 'relay-view limited per IP (240 / 10 min)');

  // 6컷 / 9컷 relays
  const c6 = await call(relay, 'relay-create', { cfg: { layout: 'grid6w' } }, f3, { ip: freshIp() });
  const c9 = await call(relay, 'relay-create', { cfg: { layout: 'grid9' } }, f3, { ip: freshIp() });
  ok(c6.j.slots === 6 && c9.j.slots === 9, 'slots follow the layout (6컷, 9컷)');
  const s8 = await call(relay, 'relay-cut', null, f3, { raw: jpeg(), query: '?relay=' + c9.j.relayId + '&slot=8', ip: freshIp() });
  ok(s8.status === 200 && s8.j.slot === 8, '9컷: slot 9 can be filled');
  ok((await call(relay, 'relay-cut', null, f1, { raw: jpeg(), query: '?relay=' + c6.j.relayId + '&slot=6', ip: freshIp() })).status === 400, '6컷: slot 7 out of range');

  // active cap
  const e2 = Object.assign({}, env, { RELAY_MAX_ACTIVE: '1' });
  ok((await call(relay, 'relay-create', { cfg: {} }, { uid: 'cap1', provider: 'anonymous' }, { e: e2, ip: freshIp() })).status === 200
    && (await call(relay, 'relay-create', { cfg: {} }, { uid: 'cap1', provider: 'anonymous' }, { e: e2, ip: freshIp() })).j.error === 'too_many', 'RELAY_MAX_ACTIVE');
  // daily cap
  const e3 = Object.assign({}, env, { SOCIAL_DAILY_UPLOADS: '1' });
  const c3 = await call(relay, 'relay-create', { cfg: {} }, { uid: 'dc', provider: 'anonymous' }, { ip: freshIp() });
  const dl = await call(relay, 'relay-cut', null, { uid: 'dc', provider: 'anonymous' }, { e: e3, raw: jpeg(), query: '?relay=' + c3.j.relayId + '&slot=0' });
  ok(dl.status === 429 && dl.j.error === 'daily_limit' && dl.j.retryAfter > 0, 'SOCIAL_DAILY_UPLOADS → 429 daily_limit');
  // storage cap
  const e4 = Object.assign({}, env, { SOCIAL_MAX_BYTES: String(counter('bytes') + 10) });
  ok((await call(relay, 'relay-cut', null, { uid: 'dc', provider: 'anonymous' }, { e: e4, raw: jpeg(), query: '?relay=' + c3.j.relayId + '&slot=0' })).j.error === 'storage_full', 'SOCIAL_MAX_BYTES → 507 storage_full');

  // expiry + cleanup
  SDB.raw.prepare('UPDATE relays SET expires_at = ? WHERE id = ?').run(Date.now() - 1, RID);
  ok((await call(relay, 'relay-view', { relayId: RID }, null, { ip: freshIp() })).status === 404, 'expired relay → 404');
  ok((await get(relay, '/relay/' + RID + '/' + r1.j.cutId + '.jpg')).status === 404, 'expired relay: cut image 404');
  const b0 = counter('bytes');
  await relay.cleanup(env);
  ok(!SDB.raw.prepare('SELECT 1 FROM relays WHERE id = ?').get(RID) && !SDB.raw.prepare('SELECT 1 FROM relay_cuts WHERE relay_id = ?').get(RID) && counter('bytes') < b0, 'cron removes expired relays, cuts, bytes');

  // deleteUser: own relays + own cuts in other relays
  const h2 = { uid: 'h2', provider: 'kakao' }, g2 = { uid: 'g2', provider: 'anonymous' };
  const a = await call(relay, 'relay-create', { cfg: {} }, h2, { ip: freshIp() });
  const b = await call(relay, 'relay-create', { cfg: {} }, g2, { ip: freshIp() });
  await call(relay, 'relay-cut', null, g2, { raw: jpeg(), query: '?relay=' + a.j.relayId + '&slot=0', ip: freshIp() });
  await call(relay, 'relay-cut', null, h2, { raw: jpeg(), query: '?relay=' + a.j.relayId + '&slot=1', ip: freshIp() });
  await call(relay, 'relay-cut', null, g2, { raw: jpeg(), query: '?relay=' + b.j.relayId + '&slot=0', ip: freshIp() });
  await relay.deleteUser(env, 'g2');
  ok(!SDB.raw.prepare('SELECT 1 FROM relays WHERE id = ?').get(b.j.relayId), 'deleteUser: own relay gone');
  const ra = SDB.raw.prepare('SELECT cut_count FROM relays WHERE id = ?').get(a.j.relayId);
  ok(ra.cut_count === 1 && !SDB.raw.prepare("SELECT 1 FROM relay_cuts WHERE author = 'g2'").get(), 'deleteUser: own cut in a friend\'s relay gone, count fixed');
  ok(relay.health(env).social === true && relay.health({}).social === false, 'health flag');
}

/* ================= gift ================= */
{
  const nb = await call(gift, 'gift-create', null, host, { raw: jpeg(), e: { DB: MAIN, RATE_LIMIT_SALT: 's' } });
  ok(nb.status === 503 && nb.j.error === 'not_configured', 'gift without SOCIAL_DB: 503');
  const gq = '?note=' + encodeURIComponent('메리 크리스마스! <3 우리 사진이야') + '&from=' + encodeURIComponent('스펜서') + '&cover=snow&days=5';
  const g = await call(gift, 'gift-create', null, f1, { raw: jpeg(1200, 3600), query: gq, ip: freshIp() });
  ok(g.status === 200 && relay.ID_RE.test(g.j.giftId) && g.j.viewUrl === 'https://shrlak.github.io/momentcut/?gift=' + g.j.giftId, 'gift-create → id + link');
  ok(Math.abs(g.j.expiresAt - Date.now() - 5 * 86400000) < 5000, 'days honoured');
  const GID = g.j.giftId;
  let v = await call(gift, 'gift-view', { giftId: GID }, null, { ip: freshIp() });
  ok(v.status === 200 && v.j.gift.note === '메리 크리스마스! 3 우리 사진이야' && v.j.gift.from === '스펜서' && v.j.gift.cover === 'snow' && v.j.gift.h === 3600 && !v.j.gift.opened && !v.j.owner, 'gift-view: note (cleaned), from, cover');
  ok(v.j.path === '/gift/' + GID + '.jpg', 'gift path');
  ok((await call(gift, 'gift-view', { giftId: GID, opened: true }, f1, { ip: freshIp() })).j.gift.opened === false, 'the sender opening it doesn\'t mark it opened');
  ok((await call(gift, 'gift-view', { giftId: GID, opened: true }, null, { ip: freshIp() })).j.gift.opened === true, 'receiver reveal marks it opened');
  const im = await get(gift, v.j.path);
  ok(im.status === 200 && im.headers.get('content-type') === 'image/jpeg', 'GET gift image');
  const bc = await call(gift, 'gift-create', null, f1, { raw: jpeg(), query: '?cover=../../x', ip: freshIp() });
  ok(bc.status === 200 && SDB.raw.prepare('SELECT cover FROM gifts WHERE id = ?').get(bc.j.giftId).cover === 'gold', 'unknown cover → gold');
  const mine = await call(gift, 'gift-mine', {}, f1);
  ok(mine.j.gifts.length === 2 && mine.j.gifts.some((x) => x.opened) && mine.j.gifts.every((x) => /\?gift=/.test(x.viewUrl)), 'gift-mine');
  ok((await call(gift, 'gift-delete', { giftId: GID }, f2)).status === 404, 'someone else can\'t delete');
  const b0 = counter('bytes');
  ok((await call(gift, 'gift-delete', { giftId: GID }, f1)).status === 200 && counter('bytes') < b0, 'owner deletes; bytes freed');
  ok((await call(gift, 'gift-view', { giftId: GID }, null, { ip: freshIp() })).status === 404, 'deleted gift → 404');
  ok((await call(gift, 'gift-create', null, f1, { raw: new Uint8Array(500), ip: freshIp() })).status === 400, 'not a JPEG → 400');
  const e2 = Object.assign({}, env, { GIFT_MAX_ACTIVE: '1' });
  ok((await call(gift, 'gift-create', null, f1, { raw: jpeg(), e: e2, ip: freshIp() })).j.error === 'too_many', 'GIFT_MAX_ACTIVE');
  SDB.raw.prepare('UPDATE gifts SET expires_at = ? WHERE id = ?').run(Date.now() - 1, bc.j.giftId);
  await gift.cleanup(env);
  ok(!SDB.raw.prepare('SELECT 1 FROM gifts WHERE id = ?').get(bc.j.giftId), 'cron removes expired gifts');
  await call(gift, 'gift-create', null, f2, { raw: jpeg(), ip: freshIp() });
  await gift.deleteUser(env, 'anonF2');
  ok(!SDB.raw.prepare("SELECT 1 FROM gifts WHERE owner_id = 'anonF2'").get(), 'deleteUser removes gifts');
}

/* ================= Part 2: through the real Worker ================= */
{
  const { default: worker } = await import('../src/index.js');
  const hj = await (await worker.fetch(new Request('https://api.example.workers.dev/health'), env)).json();
  if (!('social' in hj)) console.log('note: src/index.js does not list relay.js / gift.js in MODULES yet (see /tmp/social-patches/server-index.patch); skipped the Worker-level checks');
  else {
    ok(hj.social === true, '/health reports social');
    const c = await call(relay, 'relay-create', { cfg: { layout: 'strip' } }, { uid: 'w1', provider: 'anonymous' }, { ip: freshIp() });
    await call(relay, 'relay-cut', null, { uid: 'w1', provider: 'anonymous' }, { raw: jpeg(), query: '?relay=' + c.j.relayId + '&slot=0', ip: freshIp() });
    const v = await worker.fetch(new Request('https://api.example.workers.dev/v1/relay-view', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': freshIp(), Origin: 'https://shrlak.github.io' }, body: JSON.stringify({ relayId: c.j.relayId }) }), env);
    const vj = await v.json();
    ok(v.status === 200 && vj.cuts.length === 1, 'Worker: relay-view without a token');
    const g = await worker.fetch(new Request('https://api.example.workers.dev' + vj.cuts[0].path, { headers: { 'cf-connecting-ip': freshIp(), Origin: 'https://shrlak.github.io' } }), env);
    ok(g.status === 200 && g.headers.get('content-type') === 'image/jpeg', 'Worker: public GET cut');
    const pre = await worker.fetch(new Request('https://api.example.workers.dev/v1/relay-cut', { method: 'OPTIONS', headers: { Origin: 'https://shrlak.github.io' } }), env);
    ok(pre.status === 204 && pre.headers.get('access-control-allow-origin') === 'https://shrlak.github.io', 'Worker: CORS preflight');
    const noTok = await worker.fetch(new Request('https://api.example.workers.dev/v1/gift-create', { method: 'POST', headers: { 'content-type': 'image/jpeg', 'cf-connecting-ip': freshIp() }, body: jpeg() }), env);
    ok(noTok.status === 401, 'Worker: gift-create needs a token');
    const gv = await worker.fetch(new Request('https://api.example.workers.dev/v1/gift-view', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': freshIp() }, body: JSON.stringify({ giftId: 'Q'.repeat(22) }) }), env);
    ok(gv.status === 404, 'Worker: gift-view unknown → 404');
  }
}

console.log(fails ? `FAILED ${fails} (passed ${passes})` : `ok ${passes}`);
process.exit(fails ? 1 : 0);

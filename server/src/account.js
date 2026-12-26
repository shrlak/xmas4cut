// Moment Cut · 내 계정 (profile). Main D1 database (table profiles, migration 0003_market.sql).
//
//   POST /v1/profile-get     {}                          signed in (real account)  → { profile, login, wallet, seller }
//   POST /v1/profile-update  { name?, phone?, contactEmail?, birthday?, marketing?, bio?, sellerName?, sellerAgree? }
//                                                         signed in (real account)  → { profile }
//   POST /v1/profile-photo   body = image/jpeg ≤ 64 KB or empty (= remove)           → { ok, photo }
//
// What is stored, and why (see server/MARKET.md and privacy.html):
//   name, profile photo (a small JPEG, private to the user), phone (only if typed in — no SMS check on the free plan),
//   contact e-mail (separate from the login e-mail, which belongs to Apple/Google/Kakao), birthday (optional),
//   marketing consent + the time it was given/withdrawn, short bio, seller name (shown on 프레임 마켓 listings),
//   the time the seller terms were accepted. 정산 정보 (bank account, ID, tax) is NOT collected: payouts are off.
// Anonymous (silent) sessions can't have a profile: market, wallet and profile all need a real login.
import { HttpError, b64urlEncode, isSet, log, now, sha256Hex } from './util.js';
import { limitBy } from './limits.js';
import { jpegInfo } from './album.js';

export const LIMITS = {
  profileGet: { user: [120, 600] },
  profileUpdate: { user: [30, 600] },
  profilePhoto: { user: [20, 3600] }
};
const PHOTO_MAX = 64 * 1024;

export function realUser(who) {
  if (!who) throw new HttpError(401, 'auth', 'sign-in required');
  if (who.provider === 'anonymous') throw new HttpError(403, 'login_required', 'a real account is required');
  return who;
}

// Stable pseudonym for records that must outlive an account (전자상거래법 시행령 제6조: 대금결제·공급 기록 5년).
// Keyed with a server secret, so it can't be computed from a uid without the secret.
export async function anonId(env, uid) {
  const salt = isSet(env.LEDGER_ANON_SALT) ? env.LEDGER_ANON_SALT : isSet(env.RATE_LIMIT_SALT) ? env.RATE_LIMIT_SALT : 'moment-cut';
  return 'del_' + (await sha256Hex(salt + '|anon|' + uid)).slice(0, 24);
}

/* ---------- validation ---------- */
const CTRL = /[\x00-\x1f\x7f\u2028\u2029]/g;
export function cleanText(v, max) {
  if (v == null) return '';
  if (typeof v !== 'string') throw new HttpError(400, 'bad_request', 'text');
  return v.replace(CTRL, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
export function cleanMultiline(v, max) {
  if (v == null) return '';
  if (typeof v !== 'string') throw new HttpError(400, 'bad_request', 'text');
  return v.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
export function cleanEmail(v) {
  const s = cleanText(v, 120).replace(/\s/g, '');
  if (!s) return '';
  if (!EMAIL_RE.test(s)) throw new HttpError(400, 'bad_email', 'email');
  return s;
}
// Korean numbers (010…, 02…) or international +…; stored as digits with an optional leading +.
export function cleanPhone(v) {
  const s = cleanText(v, 30);
  if (!s) return '';
  if (!/^\+?[0-9 ()-]{8,24}$/.test(s)) throw new HttpError(400, 'bad_phone', 'phone');
  const d = s.replace(/[^0-9+]/g, '');
  const digits = d.replace(/\+/g, '');
  if (digits.length < 8 || digits.length > 15) throw new HttpError(400, 'bad_phone', 'phone');
  return (d.startsWith('+') ? '+' : '') + digits;
}
export function cleanBirthday(v) {
  const s = cleanText(v, 10);
  if (!s) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw new HttpError(400, 'bad_birthday', 'birthday');
  const y = +m[1], mo = +m[2], d = +m[3];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) throw new HttpError(400, 'bad_birthday', 'birthday');
  if (y < 1900 || dt.getTime() > now()) throw new HttpError(400, 'bad_birthday', 'birthday');
  return s;
}
export function ageOn(birthday, t = now()) {
  if (!birthday) return null;
  const [y, m, d] = birthday.split('-').map(Number);
  const n = new Date(t);
  let a = n.getUTCFullYear() - y;
  if (n.getUTCMonth() + 1 < m || (n.getUTCMonth() + 1 === m && n.getUTCDate() < d)) a--;
  return a;
}

/* ---------- rows ---------- */
export async function getProfile(env, uid) {
  return env.DB.prepare('SELECT * FROM profiles WHERE uid = ?').bind(uid).first();
}
function view(p) {
  if (!p) return { name: '', photo: '', phone: '', contactEmail: '', birthday: '', marketing: false, marketingAt: null, bio: '', sellerName: '', sellerAgreedAt: null, updatedAt: null };
  return {
    name: p.display_name, photo: p.photo ? 'data:image/jpeg;base64,' + p.photo : '', phone: p.phone, contactEmail: p.contact_email,
    birthday: p.birthday, marketing: !!p.marketing_opt_in, marketingAt: p.marketing_opt_at, bio: p.bio, sellerName: p.seller_name,
    sellerAgreedAt: p.seller_agreed_at, updatedAt: p.updated_at
  };
}
async function ensureRow(env, uid) {
  const t = now();
  await env.DB.prepare('INSERT INTO profiles (uid, created_at, updated_at) VALUES (?, ?, ?) ON CONFLICT (uid) DO NOTHING').bind(uid, t, t).run();
}

/* ---------- routes ---------- */
async function profileGet(req, env, body, who) {
  realUser(who);
  await limitBy(req, env, 'profileGet', who, LIMITS.profileGet);
  const p = await getProfile(env, who.uid);
  const w = await env.DB.prepare('SELECT balance, earned FROM wallets WHERE uid = ?').bind(who.uid).first();
  const sales = await env.DB.prepare("SELECT COUNT(*) AS n FROM market_items WHERE seller_id = ? AND status != 'deleted'").bind(who.uid).first();
  return {
    profile: view(p),
    login: { provider: who.provider, email: (who.claims && typeof who.claims.email === 'string' && who.claims.email_verified !== false) ? who.claims.email : '' },
    wallet: { balance: w ? w.balance : 0, earned: w ? w.earned : 0 },
    seller: { items: sales ? sales.n : 0, payouts: false }
  };
}

async function profileUpdate(req, env, body, who) {
  realUser(who);
  await limitBy(req, env, 'profileUpdate', who, LIMITS.profileUpdate);
  const set = [], args = [];
  const put = (col, v) => { set.push(col + ' = ?'); args.push(v); };
  if ('name' in body) put('display_name', cleanText(body.name, 30));
  if ('phone' in body) put('phone', cleanPhone(body.phone));
  if ('contactEmail' in body) put('contact_email', cleanEmail(body.contactEmail));
  if ('birthday' in body) put('birthday', cleanBirthday(body.birthday));
  if ('bio' in body) put('bio', cleanMultiline(body.bio, 160));
  if ('sellerName' in body) {
    const s = cleanText(body.sellerName, 20);
    if (s && s.length < 2) throw new HttpError(400, 'bad_seller_name', 'seller name too short');
    put('seller_name', s);
  }
  const old = await getProfile(env, who.uid);
  if ('marketing' in body) {
    if (typeof body.marketing !== 'boolean') throw new HttpError(400, 'bad_request', 'marketing');
    if (!old || !!old.marketing_opt_in !== body.marketing) { put('marketing_opt_in', body.marketing ? 1 : 0); put('marketing_opt_at', now()); }
  }
  if ('sellerAgree' in body) {
    if (body.sellerAgree !== true) throw new HttpError(400, 'bad_request', 'sellerAgree');
    if (!old || !old.seller_agreed_at) put('seller_agreed_at', now());
  }
  if (!set.length) return { profile: view(old) };
  await ensureRow(env, who.uid);
  put('updated_at', now());
  await env.DB.prepare('UPDATE profiles SET ' + set.join(', ') + ' WHERE uid = ?').bind(...args, who.uid).run();
  // the seller name is copied onto listings, so a rename shows there too
  if ('sellerName' in body) {
    const p = await getProfile(env, who.uid);
    if (p.seller_name) await env.DB.prepare("UPDATE market_items SET seller_name = ? WHERE seller_id = ? AND status != 'deleted'").bind(p.seller_name, who.uid).run();
  }
  return { profile: view(await getProfile(env, who.uid)) };
}

async function profilePhoto(req, env, body, who) {
  realUser(who);
  await limitBy(req, env, 'profilePhoto', who, LIMITS.profilePhoto);
  const len = Number(req.headers.get('content-length') || 0);
  if (len > PHOTO_MAX) throw new HttpError(413, 'too_large', 'photo too large', { maxBytes: PHOTO_MAX });
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.length > PHOTO_MAX) throw new HttpError(413, 'too_large', 'photo too large', { maxBytes: PHOTO_MAX });
  await ensureRow(env, who.uid);
  if (!buf.length) {
    await env.DB.prepare('UPDATE profiles SET photo = NULL, updated_at = ? WHERE uid = ?').bind(now(), who.uid).run();
    return { ok: true, photo: '' };
  }
  const info = jpegInfo(buf);
  if (!info || info.w > 1024 || info.h > 1024) throw new HttpError(400, 'bad_image', 'JPEG up to 1024 px expected');
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  const b64 = btoa(bin);
  await env.DB.prepare('UPDATE profiles SET photo = ?, updated_at = ? WHERE uid = ?').bind(b64, now(), who.uid).run();
  return { ok: true, photo: 'data:image/jpeg;base64,' + b64 };
}

export const routes = {
  'profile-get': { fn: profileGet, auth: 'required' },
  'profile-update': { fn: profileUpdate, auth: 'required' },
  'profile-photo': { fn: profilePhoto, auth: 'required', raw: true }
};
export function health(env) { return { profile: true }; }
// The profile is personal data with no retention duty: removed outright.
export async function deleteUser(env, uid) {
  await env.DB.prepare('DELETE FROM profiles WHERE uid = ?').bind(uid).run();
  log('profile', 'deleted');
}
export const _test = { cleanPhone, cleanEmail, cleanBirthday, ageOn, view, b64urlEncode };

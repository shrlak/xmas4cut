/* Moment Cut · 내 계정 (개인 페이지) — load after js/wallet.js and js/shell.js.
 *
 * Lives inside 설정 > 계정 (MC.shell.addSettingsSection('계정', …) adds this card under the login box), so it needs no
 * screen of its own and the tab bar keeps 설정 highlighted. Four views, one at a time (little scrolling):
 *   프로필   이름 · 프로필 사진 · 연락용 이메일 · 전화번호 (선택, 인증 없음) · 생일 (선택) · 소개 · 마케팅 수신 동의
 *   크레딧   MC.wallet.renderPanel (잔액 · 충전 · 내역 · 환불)
 *   구매     MC.market.renderOwned (받은/산 프레임 → 내 프레임에 넣기)
 *   판매     판매자 정보 (판매자 이름, 판매자 약관 동의, 정산 정보 — 준비 중) + MC.market.renderSales
 * Data: server/src/account.js (profile-get / profile-update / profile-photo). The login e-mail belongs to Apple / Google /
 * Kakao and is shown read-only; "연락용 이메일" is a separate field we store. Hidden unless the backend is configured and
 * the user is signed in with a real account (anonymous sessions have no profile).
 *
 * API: MC.account = { open(view?: 'profile'|'wallet'|'owned'|'sales'), view(), refresh(), available() }
 */
(() => {
'use strict';
const MC = window.MC;
if (!MC) return;

function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const k in attrs || {}) {
    const v = attrs[k];
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'disabled') e[k] = !!v;
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c);
  return e;
}
const B = () => (MC.backend && MC.backend.configured ? MC.backend : null);
const signedIn = () => { try { return !!(MC.auth && MC.auth.signedIn && MC.auth.signedIn()); } catch (e) { return false; } };
const toast = (t) => { try { MC.toast(t); } catch (e) { /* ignore */ } };
const pageURL = (name) => { let b = ''; try { b = MC.appBase(); } catch (e) { b = ''; } return b.replace(/[^/]*$/, '') + name; };
function errText(e) {
  if (MC.wallet && MC.wallet.errText && !/^bad_/.test((e && e.code) || '')) return MC.wallet.errText(e);
  const c = e && e.code;
  return { bad_email: '이메일 주소를 확인해 주세요.', bad_phone: '전화번호를 확인해 주세요.', bad_birthday: '생일을 확인해 주세요.', bad_seller_name: '판매자 이름은 2글자 이상이에요.',
    bad_image: 'JPEG 사진만 올릴 수 있어요.', too_large: '사진이 너무 커요.' }[c] || '저장하지 못했어요. 잠시 뒤 다시 해 주세요.';
}
// Raw-body Worker call (profile photo); MC.backend.invoke sends JSON only.
async function rawCall(name, body, type) {
  const s = await B().session();
  const r = await fetch(B().apiBase + '/v1/' + name, { method: 'POST', headers: { Authorization: 'Bearer ' + s.access_token, 'Content-Type': type }, body });
  let j = null; try { j = await r.json(); } catch (e) { j = null; }
  if (!r.ok) throw Object.assign(new Error((j && j.message) || 'HTTP ' + r.status), { code: (j && j.error) || 'server', status: r.status });
  return j || {};
}
// Square crop, ≤ 256 px, JPEG ≤ 60 KB.
async function photoJpeg(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const s = Math.min(img.naturalWidth, img.naturalHeight), side = Math.min(256, s);
    const c = document.createElement('canvas'); c.width = side; c.height = side;
    const x = c.getContext('2d');
    x.drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, side, side);
    for (const q of [0.86, 0.75, 0.6, 0.45]) {
      const b = await new Promise((res) => c.toBlob(res, 'image/jpeg', q));
      if (b && b.size <= 60 * 1024) return b;
    }
    return null;
  } finally { URL.revokeObjectURL(url); }
}

const CSS = `
.mcac{display:flex;flex-direction:column;gap:12px;text-align:left}
.mcac-seg{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;padding:4px;border-radius:var(--mc-r-pill,999px);background:var(--mc-sunken,rgba(0,0,0,.2))}
.mcac-seg button{min-height:44px;border:0;border-radius:var(--mc-r-pill,999px);background:none;color:var(--mc-muted,#bbb);font:inherit;font-size:var(--mc-fs-sm,13px);cursor:pointer}
.mcac-seg button[aria-selected="true"]{background:var(--mc-surface-2,rgba(255,255,255,.12));color:var(--mc-text,#fff);box-shadow:inset 0 0 0 1px var(--mc-gold,#f2c14e)}
.mcac-seg button:focus-visible{outline:2px solid var(--mc-focus,#f2c14e);outline-offset:1px}
.mcac-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 12px}
.mcac-grid .wide{grid-column:1/-1}
.mcac label.f{display:flex;flex-direction:column;gap:4px;font-size:var(--mc-fs-xs,12px);color:var(--mc-muted,#bbb)}
.mcac label.f input,.mcac label.f textarea{min-height:44px;padding:9px 12px;border-radius:var(--mc-r-sm,10px);border:1px solid var(--mc-border-strong,rgba(255,255,255,.25));background:var(--mc-sunken,rgba(0,0,0,.25));color:var(--mc-text,#fff);font:inherit;font-size:var(--mc-fs-sm,14px)}
.mcac label.f textarea{min-height:64px;resize:vertical}
.mcac label.f input:focus-visible,.mcac label.f textarea:focus-visible{outline:2px solid var(--mc-focus,#f2c14e);outline-offset:1px}
.mcac .hint{font-size:var(--mc-fs-xs,12px);color:var(--mc-faint,var(--mc-muted,#999))}
.mcac-photo{display:flex;align-items:center;gap:12px}
.mcac-av{width:64px;height:64px;flex:none;border-radius:50%;background:var(--mc-surface-2,rgba(255,255,255,.1)) center/cover no-repeat;border:1px solid var(--mc-border,rgba(255,255,255,.15));display:flex;align-items:center;justify-content:center;font-size:26px}
.mcac-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.mcac-row .secondary,.mcac-row .primary{min-height:44px}
.mcac-calm{margin:0;color:var(--mc-muted,#bbb);font-size:var(--mc-fs-sm,13px)}
.mcac-msg{margin:0;min-height:1.2em;font-size:var(--mc-fs-sm,13px);color:var(--mc-gold,#f2c14e)}
.mcac-box{padding:12px 14px;border-radius:var(--mc-r-md,12px);border:1px solid var(--mc-border,rgba(255,255,255,.12));background:var(--mc-surface-2,rgba(255,255,255,.05))}
.mcac-box h4{margin:0 0 6px;font-size:var(--mc-fs-sm,14px)}
.mcac .check{display:flex;gap:8px;align-items:flex-start;min-height:44px;font-size:var(--mc-fs-sm,13px);color:var(--mc-text,#fff)}
.mcac .check input{width:20px;height:20px;margin-top:2px;flex:none}
.mcac a{color:var(--mc-gold,#f2c14e)}
@media (max-width:520px){.mcac-grid{grid-template-columns:1fr}.mcac-seg button{font-size:12px}}
`;

let card = null, root = null, body = null, view = 'profile', data = null, loadP = null;
const VIEWS = [['profile', '프로필'], ['wallet', '크레딧'], ['owned', '구매'], ['sales', '판매']];

function build() {
  if (card || !MC.shell || typeof MC.shell.addSettingsSection !== 'function') return;
  const st = document.createElement('style'); st.textContent = CSS; (document.head || document.body).appendChild(st);
  root = h('div', { class: 'mcac' });
  const seg = h('div', { class: 'mcac-seg', role: 'tablist', 'aria-label': '내 계정' });
  VIEWS.forEach(([id, t]) => seg.appendChild(h('button', { type: 'button', role: 'tab', id: 'mcacT-' + id, 'data-v': id, 'aria-controls': 'mcacBody', text: t, onclick: () => setView(id) })));
  seg.addEventListener('keydown', (e) => {
    const i = VIEWS.findIndex((v) => v[0] === view);
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const n = VIEWS[(i + d + VIEWS.length) % VIEWS.length][0];
    setView(n); const b = seg.querySelector(`[data-v="${n}"]`); try { b && b.focus(); } catch (x) { /* ignore */ }
  });
  body = h('div', { id: 'mcacBody', role: 'tabpanel' });
  root.append(h('h3', { text: '내 정보' }), seg, body);
  card = MC.shell.addSettingsSection('계정', root);
  sync();
}
function sync() {
  if (!card) return;
  const on = !!B() && signedIn();
  card.hidden = !on;
  if (!on) { data = null; return; }
  draw();
}
function setView(v) {
  if (!VIEWS.some((x) => x[0] === v)) v = 'profile';
  view = v;
  if (!root) return;
  root.querySelectorAll('.mcac-seg button').forEach((b) => { const on = b.dataset.v === v; b.setAttribute('aria-selected', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1; });
  body.setAttribute('aria-labelledby', 'mcacT-' + v);
  draw();
}
function draw() {
  if (!body || card.hidden) return;
  body.innerHTML = '';
  if (view === 'wallet') { if (MC.wallet && MC.wallet.renderPanel) MC.wallet.renderPanel(body); else body.appendChild(h('p', { class: 'mcac-calm', text: '크레딧은 준비 중이에요.' })); return; }
  if (view === 'owned') { if (MC.market && MC.market.renderOwned) MC.market.renderOwned(body); else body.appendChild(h('p', { class: 'mcac-calm', text: '프레임 마켓은 준비 중이에요.' })); return; }
  body.appendChild(h('p', { class: 'mcac-calm', text: '불러오는 중이에요…' }));
  load().then(() => { if (view === 'profile') drawProfile(); else if (view === 'sales') drawSales(); })
    .catch((e) => { body.innerHTML = ''; body.appendChild(h('p', { class: 'mcac-calm', text: errText(e) })); });
}
function load(force) {
  if (data && !force) return Promise.resolve(data);
  if (!loadP) loadP = B().invoke('profile-get', {}).then((r) => { data = r; return r; }).finally(() => { loadP = null; });
  return loadP;
}
async function save(patch, msg) {
  msg.textContent = '저장하는 중이에요…';
  try {
    const r = await B().invoke('profile-update', patch);
    data.profile = r.profile;
    msg.textContent = '저장했어요.';
    return true;
  } catch (e) { msg.textContent = errText(e); return false; }
}
function field(label, input, hint, wide) {
  return h('label', { class: 'f' + (wide ? ' wide' : '') }, label, input, hint ? h('span', { class: 'hint', text: hint }) : null);
}

function drawProfile() {
  body.innerHTML = '';
  const p = data.profile, login = data.login || {};
  const msg = h('p', { class: 'mcac-msg', role: 'status', 'aria-live': 'polite' });
  const av = h('span', { class: 'mcac-av', 'aria-hidden': 'true', text: p.photo ? '' : '🙂' });
  if (p.photo) av.style.backgroundImage = `url("${p.photo}")`;
  const fileIn = h('input', { type: 'file', accept: 'image/*', hidden: true });
  fileIn.addEventListener('change', async () => {
    const f = fileIn.files && fileIn.files[0]; fileIn.value = '';
    if (!f) return;
    msg.textContent = '사진을 올리는 중이에요…';
    try {
      const jpg = await photoJpeg(f);
      if (!jpg) { msg.textContent = '사진을 줄이지 못했어요. 다른 사진으로 해 주세요.'; return; }
      const r = await rawCall('profile-photo', jpg, 'image/jpeg');
      data.profile.photo = r.photo; av.textContent = ''; av.style.backgroundImage = `url("${r.photo}")`;
      msg.textContent = '프로필 사진을 바꿨어요.';
    } catch (e) { msg.textContent = errText(e); }
  });
  const name = h('input', { type: 'text', maxlength: '30', autocomplete: 'name', value: p.name || (MC.auth && MC.auth.nameOf ? MC.auth.nameOf(MC.auth.user()) : '').replace(/^내 계정$/, '') });
  const email = h('input', { type: 'email', maxlength: '120', autocomplete: 'email', inputmode: 'email', value: p.contactEmail, placeholder: login.email || 'me@example.com' });
  const phone = h('input', { type: 'tel', maxlength: '24', autocomplete: 'tel', inputmode: 'tel', value: p.phone, placeholder: '010-0000-0000' });
  const bday = h('input', { type: 'date', value: p.birthday, max: new Date().toISOString().slice(0, 10) });
  const bio = h('textarea', { maxlength: '160', rows: '2' }); bio.value = p.bio || '';
  const mkt = h('input', { type: 'checkbox', checked: !!p.marketing });
  body.append(
    h('div', { class: 'mcac-photo' }, av, h('div', { class: 'mcac-row' },
      h('button', { type: 'button', class: 'secondary', text: '사진 바꾸기', onclick: () => fileIn.click() }),
      h('button', { type: 'button', class: 'secondary', text: '사진 지우기', onclick: async () => {
        try { await rawCall('profile-photo', new Uint8Array(0), 'image/jpeg'); data.profile.photo = ''; av.style.backgroundImage = ''; av.textContent = '🙂'; msg.textContent = '사진을 지웠어요.'; } catch (e) { msg.textContent = errText(e); }
      } })), fileIn),
    h('div', { class: 'mcac-grid' },
      field('이름', name),
      field('생일 (선택)', bday),
      field('연락용 이메일 (선택)', email, login.email ? `로그인 이메일 ${login.email}은 Apple·Google·카카오 계정에서 바꿔요.` : '로그인 계정과 따로, 연락받을 주소를 적어요.', true),
      field('전화번호 (선택)', phone, '적은 경우에만 저장해요. 문자 인증은 하지 않아요.', true),
      field('소개 (선택)', bio, null, true)),
    h('label', { class: 'check' }, mkt, h('span', null, '이벤트·새 기능 소식 받기 (선택)', h('br'), h('span', { class: 'hint', text: p.marketingAt ? '마지막 변경 ' + new Date(p.marketingAt).toLocaleDateString('ko-KR') : '언제든 끌 수 있어요.' }))),
    h('div', { class: 'mcac-row' }, h('button', { type: 'button', class: 'primary', text: '저장', onclick: async () => {
      const patch = {};
      if (name.value.trim() !== (p.name || '')) patch.name = name.value;
      if (email.value.trim() !== (p.contactEmail || '')) patch.contactEmail = email.value;
      if (phone.value.trim() !== (p.phone || '')) patch.phone = phone.value;
      if (bday.value !== (p.birthday || '')) patch.birthday = bday.value;
      if (bio.value.trim() !== (p.bio || '')) patch.bio = bio.value;
      if (mkt.checked !== !!p.marketing) patch.marketing = mkt.checked;
      if (!Object.keys(patch).length) { msg.textContent = '바뀐 내용이 없어요.'; return; }
      if (await save(patch, msg)) drawProfileSoon(msg.textContent);
    } }), h('a', { href: pageURL('privacy.html#profile'), target: '_blank', rel: 'noopener', text: '어떤 정보를 왜 저장하나요?' })),
    msg);
}
function drawProfileSoon(note) { drawProfile(); const m = body.querySelector('.mcac-msg'); if (m) m.textContent = note || ''; }

function drawSales() {
  body.innerHTML = '';
  const p = data.profile;
  const msg = h('p', { class: 'mcac-msg', role: 'status', 'aria-live': 'polite' });
  const sname = h('input', { type: 'text', maxlength: '20', value: p.sellerName, placeholder: '예: 겨울빛 스튜디오' });
  const agree = h('input', { type: 'checkbox', checked: !!p.sellerAgreedAt, disabled: !!p.sellerAgreedAt });
  const seller = h('div', { class: 'mcac-box' }, h('h4', { text: '판매자 정보' }),
    h('div', { class: 'mcac-grid' }, field('판매자 이름 (마켓에 보여요)', sname, '2~20글자. 프로필 이름은 공개되지 않아요.', true)),
    h('label', { class: 'check' }, agree, h('span', null, '프레임 마켓 판매자 약관에 동의해요 · ', h('a', { href: pageURL('terms.html#market'), target: '_blank', rel: 'noopener', text: '약관 보기' }))),
    h('div', { class: 'mcac-row' }, h('button', { type: 'button', class: 'primary', text: '판매자 정보 저장', onclick: async () => {
      const patch = {};
      if (sname.value.trim() !== (p.sellerName || '')) patch.sellerName = sname.value;
      if (agree.checked && !p.sellerAgreedAt) patch.sellerAgree = true;
      if (!Object.keys(patch).length) { msg.textContent = '바뀐 내용이 없어요.'; return; }
      if (await save(patch, msg)) { const note = msg.textContent; drawSales(); body.querySelector('.mcac-msg').textContent = note; }
    } })), msg);
  const payout = h('div', { class: 'mcac-box' }, h('h4', { text: '정산 정보' }),
    h('p', { class: 'mcac-calm', text: '판매 수익 출금(정산)은 아직 준비 중이에요. 판매 수익은 크레딧 단위로 안전하게 쌓이고, 정산이 열리면 본인 확인과 계좌 정보를 받아요. 지금은 계좌·신분증 정보를 받지 않아요.' }));
  body.append(seller, payout);
  const sales = h('div');
  body.appendChild(sales);
  if (MC.market && MC.market.renderSales) MC.market.renderSales(sales);
}

function open(v) {
  if (!B()) { toast('계정 기능은 준비 중이에요'); return; }
  if (!signedIn()) { try { MC.auth.open(); } catch (e) { /* ignore */ } return; }
  if (v) view = v;
  try { if (MC.shell && MC.shell.openSettings) MC.shell.openSettings('account'); } catch (e) { /* ignore */ }
  build(); sync(); setView(view);
  setTimeout(() => { try { if (card && card.scrollIntoView) card.scrollIntoView({ block: 'start', behavior: 'auto' }); } catch (e) { /* ignore */ } }, 30);
}

MC.account = { open, view: () => view, refresh: () => { data = null; draw(); }, available: () => !!B() && signedIn() };
MC.onReady(() => {
  build();
  setView(view);
  if (B() && MC.backend.onUser) MC.backend.onUser(() => { data = null; sync(); if (card && !card.hidden) setView(view); });
});
})();

// Moment Cut · 릴레이 네컷: the host picks a frame and sends a link (index.html?relay=<id>); each friend opens it on their
// own phone whenever they have a moment, takes ONE cut (1–3 tries, keeps the best) and it is stored on the Worker
// (server/src/relay.js, D1, free plan). When every slot is filled (4, 6 or 9 from the layout) — or the host closes it —
// everyone with the link sees the finished photo, composed on their own device with MC.compose and the frame cfg kept
// with the relay, and can save it or decorate it in the editor.
//
// Without a configured backend (js/backend-config.js) the link part says so calmly and the offline variant stays:
// 한 기기로 돌려 찍기 — one phone is passed around, each person takes their cut in turn without seeing the others',
// and the photo is revealed at the end.
//
// Screen: s-relay (hub, create, relay page, pass-the-phone). Guests on ?relay= get body.mcr-guest (no tab bar, quiet).
// Hooks used: MC.hooks.route (?relay=), MC.hooks.onShow. Optional: MC.shell.addHomeCard (함께 > 친구와), MC.library.
// API: MC.relay = { open(), openRelay(id), offline(), isConfigured(), known() }
(() => {
  'use strict';
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const ID_RE = /^[A-Za-z0-9_-]{22}$/, CID_RE = /^[A-Za-z0-9_-]{16}$/;
  const KEY = 'momentcut:relay:v1';           // {name, known: [{id, title, host, ts}]}
  const MAX_KB = 400, TRIES = 3;
  const TICK = { ms: 1000 };                  // countdown step (tests shorten it)
  const LAYOUT_N = { strip: 4, wide: 4, square: 4, grid6: 6, grid6w: 6, grid9: 9 };

  /* ---------------- helpers ---------------- */
  const $ = (s, r) => (r || document).querySelector(s);
  function h(tag, props, ...kids) {
    const e = document.createElement(tag);
    if (props) for (const k in props) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, '');
      else e.setAttribute(k, String(v));
    }
    for (const c of kids.flat()) if (c != null && c !== false) e.append(c);
    return e;
  }
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* ignore */ } };
  const onScreen = (id) => { try { return MC.onScreen(id); } catch (e) { return false; } };
  const reduceMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
  const B = () => { const b = MC.backend; return b && b.configured && b.apiBase ? b : null; };
  const query = (() => { try { return new URLSearchParams(location.search); } catch (e) { return new URLSearchParams(''); } })();
  const nOf = (cfg) => { try { if (typeof MC.photoCount === 'function') return MC.photoCount(cfg.layout) || 4; } catch (e) { /* ignore */ } return LAYOUT_N[cfg && cfg.layout] || 4; };
  const dateKo = (t) => { try { const d = new Date(t); return (d.getMonth() + 1) + '월 ' + d.getDate() + '일'; } catch (e) { return ''; } };
  const clean = (v, n) => String(v || '').replace(/[\x00-\x1f\x7f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  function publicBase() {
    let b = '';
    try { b = MC.appBase(); } catch (e) { b = ''; }
    const pub = MC.PUBLIC_URL || 'https://shrlak.github.io/momentcut/';
    if (!/^https:\/\//.test(b) || /^https?:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[)/.test(b)) b = pub;
    return b.split('?')[0].split('#')[0];
  }
  const linkOf = (id) => publicBase() + '?relay=' + id;

  let store = { name: '', known: [] };
  try { Object.assign(store, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { /* ignore */ }
  if (!Array.isArray(store.known)) store.known = [];
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) { /* ignore */ } };
  function remember(id, title, host) {
    const old = store.known.find((k) => k.id === id);
    if (old) { old.title = title || old.title; old.host = old.host || !!host; old.ts = Date.now(); }
    else store.known.unshift({ id, title: title || '', host: !!host, ts: Date.now() });
    store.known = store.known.slice(0, 30); save();
  }
  function forget(id) { store.known = store.known.filter((k) => k.id !== id); save(); }

  // A frame that travels: no device-only pictures (내 프레임 frame images live in this device's IndexedDB).
  function portable(cfg) {
    let c = {};
    try { c = JSON.parse(JSON.stringify(cfg || {})); } catch (e) { c = {}; }
    delete c.overlay;
    if (c.logo && !(typeof c.logo.src === 'string' && c.logo.src.length <= 40000)) delete c.logo;
    if (!LAYOUT_N[c.layout]) c.layout = 'strip';
    c.edition = c.edition || (MC.state && MC.state.edition) || 'xmas';
    return c;
  }
  const lostParts = (cfg) => !!(cfg && (cfg.overlay || (cfg.logo && !(typeof cfg.logo.src === 'string' && cfg.logo.src.length <= 40000))));

  /* ---------------- server ---------------- */
  class RelayError extends Error { constructor(code, status, extra) { super(code); this.code = code; this.status = status || 0; Object.assign(this, extra || {}); } }
  async function token(required) {
    const b = B(); if (!b) throw new RelayError('not_configured');
    try { return (await b.session()).access_token; } catch (e) { if (required) throw new RelayError(e && e.code === 'not_configured' ? 'not_configured' : 'auth'); return null; }
  }
  async function post(name, body, opts) {
    const b = B(); if (!b) throw new RelayError('not_configured');
    opts = opts || {};
    const tok = await token(!!opts.auth);
    const headers = { 'Content-Type': opts.blob ? 'image/jpeg' : 'application/json' };
    if (tok) headers.Authorization = 'Bearer ' + tok;
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const t = ctl ? setTimeout(() => ctl.abort(), opts.blob ? 30000 : 15000) : 0;
    let res;
    try { res = await fetch(b.apiBase + '/v1/' + name + (opts.query || ''), { method: 'POST', headers, body: opts.blob || JSON.stringify(body || {}), signal: ctl ? ctl.signal : undefined }); }
    catch (e) { throw new RelayError(e && e.name === 'AbortError' ? 'timeout' : 'network'); }
    finally { if (t) clearTimeout(t); }
    let j = null; try { j = await res.json(); } catch (e) { j = null; }
    if (!res.ok) throw new RelayError((j && j.error) || (res.status === 429 ? 'rate_limited' : res.status === 404 ? 'not_found' : 'server'), res.status, { retryAfter: j && j.retryAfter });
    return j || {};
  }
  function errText(e) {
    const c = e && e.code;
    return ({
      not_configured: '릴레이 링크는 서버가 준비되면 쓸 수 있어요.',
      network: '인터넷 연결을 확인하고 다시 해 주세요.', timeout: '서버가 늦게 답해요. 잠시 뒤 다시 해 주세요.',
      rate_limited: '잠시 뒤 다시 해 주세요.', daily_limit: '오늘은 더 올릴 수 없어요. 내일 다시 해 주세요.',
      storage_full: '저장 공간이 가득 찼어요. 나중에 다시 해 주세요.', slot_taken: '방금 다른 친구가 그 칸을 채웠어요. 다른 칸을 골라 주세요.',
      already_in: '이미 한 칸을 채웠어요. 내 컷을 빼면 다시 찍을 수 있어요.', relay_closed: '릴레이가 마감됐어요.', relay_full: '모든 칸이 다 찼어요.',
      not_found: '릴레이를 찾지 못했어요. 링크가 맞는지, 기간이 지나지 않았는지 확인해 주세요.', too_large: '사진이 너무 커요.',
      too_many: '열려 있는 릴레이가 너무 많아요. 끝난 릴레이를 지워 주세요.', auth: '로그인 확인이 안 돼요. 잠시 뒤 다시 해 주세요.'
    })[c] || '잠시 문제가 생겼어요. 다시 해 주세요.';
  }

  /* ---------------- images ---------------- */
  async function blobImg(blob) {
    if (!blob) return null;
    if (typeof createImageBitmap === 'function') { try { return await createImageBitmap(blob); } catch (e) { /* fall back */ } }
    return new Promise((res) => {
      const u = URL.createObjectURL(blob), im = new Image();
      const done = (v) => { clearTimeout(tm); res(v); };
      const tm = setTimeout(() => done(null), 10000);
      im.onload = () => done(im); im.onerror = () => { URL.revokeObjectURL(u); done(null); };
      im.src = u;
    });
  }
  const toBlob = (c, type, q) => new Promise((res) => { try { c.toBlob((b) => res(b), type, q); } catch (e) { res(null); } });
  // JPEG ≤ MAX_KB: lower quality first, then size.
  async function jpegUnder(src, maxKB) {
    let w = src.width, hh = src.height;
    const cap = 1600; if (w > cap) { hh = Math.round(hh * cap / w); w = cap; }
    for (let pass = 0; pass < 4; pass++) {
      const c = document.createElement('canvas'); c.width = w; c.height = hh;
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, hh); x.drawImage(src, 0, 0, w, hh);
      for (const q of [0.86, 0.76, 0.66]) { const b = await toBlob(c, 'image/jpeg', q); if (b && b.size <= maxKB * 1024) return b; }
      w = Math.round(w * 0.78); hh = Math.round(hh * 0.78);
    }
    return null;
  }
  // Compose on a canvas inside the document so editor-only compose hooks (사진 속 메시지 QR) stay out of it.
  function composeTo(cfg, imgs, scale) {
    const c = document.createElement('canvas');
    const box = h('div', { 'aria-hidden': 'true', style: 'position:absolute;width:0;height:0;overflow:hidden' }, c);
    document.body.appendChild(box);
    try { MC.compose(c, cfg, imgs, { scale: scale || 1 }); } finally { box.remove(); }
    return c;
  }
  function cropFrom(video, mirror) {
    const vw = video.videoWidth || 1280, vh = video.videoHeight || 960;
    let sw = vw, sh = vw * 3 / 4; if (sh > vh) { sh = vh; sw = vh * 4 / 3; }
    const w = Math.round(Math.min(sw, 1600)), hh = Math.round(w * 3 / 4);
    const c = document.createElement('canvas'); c.width = w; c.height = hh;
    const x = c.getContext('2d');
    if (mirror) { x.translate(w, 0); x.scale(-1, 1); }
    x.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, w, hh);
    return c;
  }
  function cropImage(im) {
    const vw = im.width, vh = im.height;
    let sw = vw, sh = vw * 3 / 4; if (sh > vh) { sh = vh; sw = vh * 4 / 3; }
    const w = Math.round(Math.min(sw, 1600)) || 1200, hh = Math.round(w * 3 / 4);
    const c = document.createElement('canvas'); c.width = w; c.height = hh;
    c.getContext('2d').drawImage(im, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, w, hh);
    return c;
  }

  /* ---------------- CSS ---------------- */
  const CSS = `
  body.mcr-guest .mc-tabbar{display:none!important}
  #s-relay .mcr{max-width:760px;margin:0 auto;padding:8px 4px 40px}
  #s-relay .mcr-head h2{font-family:var(--mc-font-display);font-style:italic;font-weight:normal;font-size:var(--mc-fs-2xl,30px);margin:8px 0 4px;line-height:1.25}
  #s-relay .mcr-head p{color:var(--mc-muted);margin:0 0 16px;line-height:1.6}
  .mcr-card{background:var(--mc-surface);border:1px solid var(--mc-border);border-radius:var(--mc-r-lg,16px);padding:16px;margin-bottom:14px;text-align:left}
  .mcr-card h3{margin:0 0 6px;font-size:var(--mc-fs-lg,18px);font-weight:600}
  .mcr-card p{color:var(--mc-muted);margin:0 0 10px;line-height:1.6;font-size:var(--mc-fs-sm,14px)}
  .mcr-calm{color:var(--mc-text)!important}
  .mcr-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  .mcr-row > button,.mcr-row > a{min-height:44px;flex:1 1 140px}
  .mcr-lbl{display:block;font-size:var(--mc-fs-sm,14px);color:var(--mc-muted);margin:10px 0 4px}
  .mcr-in{width:100%;box-sizing:border-box;min-height:44px;padding:10px 12px;border-radius:var(--mc-r-sm,10px);border:1px solid var(--mc-border);background:var(--mc-sunken,rgba(0,0,0,.2));color:var(--mc-text);font:inherit}
  .mcr-chips{display:flex;flex-wrap:wrap;gap:6px}
  .mcr-chips button{min-height:44px;padding:6px 14px;border-radius:var(--mc-r-pill,999px);border:1px solid var(--mc-border);background:var(--mc-surface);color:var(--mc-text);font:inherit;cursor:pointer}
  .mcr-chips button[aria-pressed="true"]{border-color:var(--mc-gold);background:var(--mc-sel-bg,rgba(242,193,78,.14));color:var(--mc-gold-hi,var(--mc-gold))}
  .mcr-split{display:grid;grid-template-columns:minmax(0,220px) minmax(0,1fr);gap:16px;align-items:start}
  @media (max-width:640px){.mcr-split{grid-template-columns:1fr}}
  .mcr-prev{display:flex;justify-content:center;align-items:center;background:var(--mc-sunken,rgba(0,0,0,.2));border-radius:var(--mc-r-md,12px);padding:10px;min-height:120px}
  .mcr-prev canvas{max-width:100%;max-height:46vh;height:auto;border-radius:4px;box-shadow:var(--mc-shadow-photo,0 6px 20px rgba(0,0,0,.35))}
  .mcr-check{display:flex;align-items:center;gap:8px;min-height:44px;margin-top:6px}
  .mcr-check input{width:22px;height:22px}
  .mcr-slots{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px;margin:10px 0}
  .mcr-slot{position:relative;display:flex;flex-direction:column;align-items:stretch;gap:4px;min-height:44px;padding:8px;border-radius:var(--mc-r-md,12px);border:1px dashed var(--mc-border);background:transparent;color:var(--mc-text);font:inherit;text-align:left;cursor:pointer}
  .mcr-slot.filled{border-style:solid;background:var(--mc-surface);cursor:default}
  .mcr-slot img{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:6px;background:#000}
  .mcr-slot .ph{aspect-ratio:4/3;border-radius:6px;display:flex;align-items:center;justify-content:center;background:var(--mc-sunken,rgba(0,0,0,.2));font-size:26px}
  .mcr-slot b{font-weight:600;font-size:var(--mc-fs-sm,14px)}
  .mcr-slot small{color:var(--mc-muted);font-size:var(--mc-fs-xs,12px)}
  .mcr-slot .mcr-x{min-height:36px;margin-top:2px}
  button.mcr-slot:not(.filled):hover,button.mcr-slot:not(.filled):focus-visible{border-color:var(--mc-gold)}
  .mcr-bar{height:8px;border-radius:4px;background:var(--mc-surface-2,rgba(255,255,255,.08));overflow:hidden;margin:6px 0 4px}
  .mcr-bar i{display:block;height:100%;background:var(--mc-gold);width:0;transition:width .4s}
  .mcr-qr{display:flex;gap:14px;align-items:center;flex-wrap:wrap}
  .mcr-qr canvas{width:132px;height:132px;background:#fff;border-radius:8px;padding:6px}
  .mcr-link{word-break:break-all;font-size:var(--mc-fs-sm,14px);color:var(--mc-gold-hi,var(--mc-gold));user-select:all}
  .mcr-list{list-style:none;margin:6px 0 0;padding:0;display:grid;gap:8px}
  .mcr-list li{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--mc-border);border-radius:var(--mc-r-sm,10px)}
  .mcr-list li span{flex:1 1 160px;min-width:0;font-size:var(--mc-fs-sm,14px);line-height:1.5}
  .mcr-list li button{min-height:44px}
  .mcr-final{text-align:center}
  .mcr-final canvas{max-width:100%;max-height:62vh;height:auto;border-radius:4px;box-shadow:var(--mc-shadow-photo,0 8px 30px rgba(0,0,0,.4))}
  @media (prefers-reduced-motion: no-preference){.mcr-final canvas.pop{animation:mcrPop .7s cubic-bezier(.2,.9,.3,1.3)}}
  @keyframes mcrPop{from{transform:scale(.85);opacity:0}to{transform:none;opacity:1}}
  .mcr-err{color:var(--mc-danger)!important;min-height:1.4em}
  .mcr-turn{text-align:center;padding:28px 16px}
  .mcr-turn .big{font-size:56px;line-height:1;margin:0 0 10px}
  .mcr-turn h3{font-family:var(--mc-font-display);font-style:italic;font-weight:normal;font-size:var(--mc-fs-2xl,28px);margin:0 0 8px}
  /* camera sheet */
  .mcr-cam{position:fixed;inset:0;z-index:60;background:rgba(6,8,20,.96);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:max(12px,env(safe-area-inset-top)) 12px max(12px,env(safe-area-inset-bottom));gap:10px;color:var(--mc-text)}
  .mcr-cam .stage{position:relative;width:min(92vw,calc(62vh * 4 / 3));aspect-ratio:4/3;background:#000;border-radius:14px;overflow:hidden}
  .mcr-cam video,.mcr-cam .shot{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
  .mcr-cam video.mirror{transform:scaleX(-1)}
  .mcr-cam .cnt{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:88px;font-weight:700;color:#fff;text-shadow:0 4px 20px rgba(0,0,0,.6);pointer-events:none}
  .mcr-cam .fl{position:absolute;inset:0;background:#fff;opacity:0;pointer-events:none}
  @media (prefers-reduced-motion: no-preference){.mcr-cam .fl.on{animation:mcrFl .35s ease-out}}
  @keyframes mcrFl{from{opacity:.9}to{opacity:0}}
  .mcr-cam .tries{display:flex;gap:8px;justify-content:center;min-height:64px}
  .mcr-cam .tries button{width:84px;height:63px;padding:0;border-radius:8px;border:2px solid transparent;overflow:hidden;background:#000;cursor:pointer}
  .mcr-cam .tries button[aria-pressed="true"]{border-color:var(--mc-gold)}
  .mcr-cam .tries img{width:100%;height:100%;object-fit:cover;display:block}
  .mcr-cam .ctl{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;width:min(92vw,640px)}
  .mcr-cam .ctl button{min-height:48px;flex:1 1 130px}
  .mcr-cam .msg{min-height:1.4em;color:var(--mc-muted);text-align:center;font-size:var(--mc-fs-sm,14px);max-width:560px}
  .mcr-cam .tt{font-weight:600;text-align:center}
  `;
  function injectCSS() { if ($('#mcrCSS')) return; document.head.appendChild(h('style', { id: 'mcrCSS' }, CSS)); }

  /* ---------------- screen ---------------- */
  let sec = null, body = null, poll = 0, cur = null;    // cur = relay page state {id, data, imgs}
  function screen() {
    injectCSS();
    if (sec && sec.isConnected) return sec;
    sec = h('section', { class: 'screen', id: 's-relay', 'aria-labelledby': 'mcrT' });
    body = h('div', { class: 'mcr' });
    sec.appendChild(body);
    ($('main') || document.body).appendChild(sec);
    return sec;
  }
  function page(title, sub) {
    screen();
    clearInterval(poll); poll = 0;
    body.textContent = '';
    const head = h('div', { class: 'mcr-head' }, h('h2', { id: 'mcrT', tabindex: '-1', text: title }), sub ? h('p', { text: sub }) : null);
    body.appendChild(head);
    try { MC.show('s-relay'); } catch (e) { sec.classList.add('active'); }
    setTimeout(() => { try { $('#mcrT').focus({ preventScroll: true }); } catch (e) { /* ignore */ } }, 30);
    return body;
  }
  const card = (...kids) => h('div', { class: 'mcr-card' }, ...kids);
  function setGuest(on) { document.body.classList.toggle('mcr-guest', !!on); }
  function dropParam() {
    try { const q = new URLSearchParams(location.search); if (!q.has('relay')) return; q.delete('relay'); const s = q.toString(); history.replaceState(history.state, '', location.pathname + (s ? '?' + s : '') + location.hash); } catch (e) { /* ignore */ }
  }
  function leaveToApp() {
    setGuest(false); dropParam(); stopCam();
    try { if (MC.shell && MC.shell.go) MC.shell.go('shoot'); else MC.goEditionPicker(); } catch (e) { try { MC.goEditionPicker(); } catch (x) { /* ignore */ } }
  }

  /* ---------------- hub ---------------- */
  async function openHub() {
    setGuest(false);
    const b = page('릴레이 네컷', '링크를 보내면 친구들이 각자 시간 날 때 한 컷씩 채워서 네컷이 완성돼요.');
    if (!B()) {
      b.appendChild(card(h('p', { class: 'mcr-calm', text: '릴레이 링크는 서버가 준비되면 쓸 수 있어요. 지금은 한 기기로 돌려 찍을 수 있어요.' })));
    } else b.appendChild(createCard());
    b.appendChild(card(h('h3', { text: '📱 한 기기로 돌려 찍기' }),
      h('p', { text: '폰 하나를 차례로 건네며 한 컷씩 찍어요. 서로의 컷은 마지막에 한꺼번에 공개돼요. 인터넷이 없어도 돼요.' }),
      h('div', { class: 'mcr-row' }, h('button', { class: B() ? 'secondary' : 'primary', type: 'button', text: '돌려 찍기 시작', onclick: () => openOffline() }))));
    const listBox = h('div');
    b.appendChild(listBox);
    drawKnown(listBox, null);
    if (B()) {
      try { const r = await post('relay-mine', {}, { auth: true }); drawKnown(listBox, r.relays || []); }
      catch (e) { if (e.code !== 'not_configured') drawKnown(listBox, null, errText(e)); }
    }
  }
  function drawKnown(box, server, err) {
    box.textContent = '';
    const map = new Map();
    store.known.forEach((k) => map.set(k.id, { id: k.id, title: k.title, host: k.host, local: true }));
    (server || []).forEach((r) => map.set(r.id, Object.assign(map.get(r.id) || {}, { id: r.id, title: r.title, host: r.host, count: r.count, slots: r.slots, finished: r.finished, expiresAt: r.expiresAt })));
    const rows = [...map.values()];
    if (!rows.length && !err) return;
    const ul = h('ul', { class: 'mcr-list' });
    rows.forEach((r) => ul.appendChild(h('li', null,
      h('span', null, h('b', { text: r.title || '릴레이 네컷' }), document.createElement('br'),
        r.slots ? (r.finished ? '완성됐어요' : `${r.slots}칸 중 ${r.count || 0}칸 채웠어요`) + (r.expiresAt ? ` · ${dateKo(r.expiresAt)}까지` : '') : (r.host ? '내가 만든 릴레이' : '참여한 릴레이')),
      h('button', { class: 'secondary', type: 'button', text: '열기', onclick: () => openRelay(r.id) }))));
    box.appendChild(card(h('h3', { text: '내 릴레이' }), err ? h('p', { class: 'mcr-err', text: err }) : null, ul));
  }

  /* ---------------- create ---------------- */
  function createCard() {
    const st = MC.state || {};
    const ed = st.edition || 'xmas';
    let base = portable(st.cfg || {}), pick = 'now', lay = base.layout;
    const presets = (MC.PRESETS || []).filter((p) => p.ed === ed).slice(0, 8);
    const prev = h('div', { class: 'mcr-prev' });
    const cfgNow = () => {
      let c = pick === 'now' ? base : portable(Object.assign(MC.cfgFromPreset(pick), { titleText: base.titleText, message: base.message, dateOn: base.dateOn, brandOn: base.brandOn }));
      c = Object.assign({}, c, { layout: lay });
      return c;
    };
    const draw = () => { prev.textContent = ''; try { prev.appendChild(composeTo(cfgNow(), [], 0.22)); } catch (e) { /* ignore */ } note.hidden = !(pick === 'now' && lostParts(st.cfg)); };
    const note = h('p', { text: '내 프레임의 그림 파일은 친구 폰에 없어서, 그 부분만 빼고 보내요.', hidden: true });
    const chipsF = h('div', { class: 'mcr-chips', role: 'group', 'aria-label': '프레임' });
    const fr = [['now', '지금 프레임']].concat(presets.map((p) => [p.id, p.name]));
    fr.forEach(([id, name]) => chipsF.appendChild(h('button', { type: 'button', 'aria-pressed': id === pick ? 'true' : 'false', text: name,
      onclick: (e) => { pick = id; [...chipsF.children].forEach((x) => x.setAttribute('aria-pressed', x === e.currentTarget ? 'true' : 'false')); draw(); } })));
    const chipsL = h('div', { class: 'mcr-chips', role: 'group', 'aria-label': '모양' });
    const lays = (MC.LAYOUTS || [{ id: 'strip', n: 4, name: '세로' }, { id: 'wide', n: 4, name: '가로' }, { id: 'square', n: 4, name: '사각형' }]).filter((l) => LAYOUT_N[l.id]);
    lays.forEach((l) => chipsL.appendChild(h('button', { type: 'button', 'aria-pressed': l.id === lay ? 'true' : 'false',
      text: (typeof MC.layoutName === 'function' ? MC.layoutName(l.id) : l.name) + ' · ' + l.n + '명',
      onclick: (e) => { lay = l.id; [...chipsL.children].forEach((x) => x.setAttribute('aria-pressed', x === e.currentTarget ? 'true' : 'false')); draw(); } })));
    const title = h('input', { class: 'mcr-in', id: 'mcrTitle', maxlength: '30', placeholder: '예) 우리 넷 크리스마스', autocomplete: 'off' });
    const multi = h('input', { type: 'checkbox', id: 'mcrMulti' });
    const err = h('p', { class: 'mcr-err', role: 'status' });
    const go = h('button', { class: 'primary', type: 'button', text: '🔗 링크 만들기' });
    go.addEventListener('click', async () => {
      go.disabled = true; err.textContent = '';
      try {
        const cfg = cfgNow();
        const r = await post('relay-create', { title: clean(title.value, 30), cfg, multi: multi.checked }, { auth: true });
        if (!ID_RE.test(r.relayId || '')) throw new RelayError('server');
        remember(r.relayId, clean(title.value, 30) || '릴레이 네컷', true);
        openRelay(r.relayId, { fresh: true });
      } catch (e) { err.textContent = errText(e); }
      finally { go.disabled = false; }
    });
    const c = card(h('h3', { text: '새 릴레이 만들기' }),
      h('div', { class: 'mcr-split' }, prev, h('div', null,
        h('span', { class: 'mcr-lbl', text: '프레임' }), chipsF, note,
        h('span', { class: 'mcr-lbl', text: '모양 (사람 수)' }), chipsL,
        h('label', { class: 'mcr-lbl', for: 'mcrTitle', text: '이름 (선택)' }), title,
        h('label', { class: 'mcr-check' }, multi, h('span', { text: '한 사람이 여러 칸을 채워도 돼요' })))),
      h('p', { text: '링크는 30일 동안 열려 있어요. 링크를 가진 사람은 누구나 사진을 볼 수 있어요.' }),
      err, h('div', { class: 'mcr-row' }, go));
    setTimeout(draw, 0);
    return c;
  }

  /* ---------------- relay page ---------------- */
  async function fetchImgs(data) {
    const b = B(); const imgs = [];
    await Promise.all((data.cuts || []).map(async (c) => {
      if (!CID_RE.test(c.id || '') || !(c.slot >= 0)) return;
      try { const r = await fetch(b.apiBase + '/relay/' + data.relay.id + '/' + c.id + '.jpg'); if (!r.ok) return; const bl = await r.blob(); imgs[c.slot] = { blob: bl, img: await blobImg(bl), url: URL.createObjectURL(bl) }; }
      catch (e) { /* skip one */ }
    }));
    return imgs;
  }
  function freeImgs(imgs) { (imgs || []).forEach((x) => { if (x && x.url) { try { URL.revokeObjectURL(x.url); } catch (e) { /* ignore */ } } }); }
  async function openRelay(id, opts) {
    opts = opts || {};
    if (!ID_RE.test(String(id || ''))) { page('릴레이 네컷').appendChild(card(h('p', { class: 'mcr-calm', text: '링크 주소가 올바르지 않아요.' }), backRow())); return; }
    const b = page('릴레이 네컷', '불러오는 중이에요…');
    if (!B()) { b.appendChild(card(h('p', { class: 'mcr-calm', text: '이 릴레이는 지금 열 수 없어요.' }), h('p', { text: '이 주소에서는 아직 릴레이 기능을 쓸 수 없어요. 링크를 보낸 친구에게 사진을 받아 주세요.' }), backRow())); $('.mcr-head p', b).textContent = ''; return; }
    let data;
    try { data = await post('relay-view', { relayId: id }); }
    catch (e) { $('.mcr-head p', b).textContent = ''; b.appendChild(card(h('p', { class: 'mcr-calm', text: errText(e) }), backRow())); if (e.code === 'not_found') forget(id); return; }
    const prevImgs = cur && cur.id === id ? cur.imgs : null;
    const imgs = await fetchImgs(data);
    freeImgs(prevImgs);
    cur = { id, data, imgs, fresh: opts.fresh };
    remember(id, data.relay.title, data.host);
    render();
  }
  function backRow() {
    return h('div', { class: 'mcr-row' }, document.body.classList.contains('mcr-guest')
      ? h('button', { class: 'secondary', type: 'button', text: '📸 나도 네컷 만들기', onclick: leaveToApp })
      : h('button', { class: 'secondary', type: 'button', text: '‹ 릴레이 목록', onclick: openHub }));
  }
  function render() {
    const { data, imgs } = cur, R0 = data.relay, cfg = R0.cfg || { layout: 'strip' };
    const n = R0.slots || nOf(cfg), filled = (data.cuts || []).length;
    const b = page(R0.title || '릴레이 네컷', R0.finished ? (R0.done ? '모든 칸이 채워져서 완성됐어요!' : '마감된 릴레이예요.') : `${n}칸 중 ${filled}칸 채웠어요 · ${dateKo(R0.expiresAt)}까지 열려 있어요`);
    const mineCut = (data.cuts || []).find((c) => c.mine);
    try { if (MC.ambience && MC.ambience.fromCfg) MC.ambience.fromCfg(cfg); } catch (e) { /* ignore */ }
    if (R0.finished) b.appendChild(finalCard(cfg, imgs, n, R0));
    else {
      if (data.host && cur.fresh) b.appendChild(shareCard());
      const bar = h('div', { class: 'mcr-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(n), 'aria-valuenow': String(filled), 'aria-label': '채운 칸' }, h('i', { style: 'width:' + Math.round(filled / n * 100) + '%' }));
      const prev = h('div', { class: 'mcr-prev' });
      try { prev.appendChild(composeTo(cfg, imgs.map((x) => x && x.img), 0.26)); } catch (e) { /* ignore */ }
      const can = !mineCut || R0.multi;
      const nick = h('input', { class: 'mcr-in', id: 'mcrNick', maxlength: '12', placeholder: '예) 지민', value: store.name || '', autocomplete: 'nickname' });
      nick.addEventListener('change', () => { store.name = clean(nick.value, 12); save(); });
      const slots = h('div', { class: 'mcr-slots', role: 'list', 'aria-label': '칸' });
      for (let i = 0; i < n; i++) {
        const c = (data.cuts || []).find((x) => x.slot === i), im = imgs[i];
        if (c) {
          const kids = [im && im.url ? h('img', { src: im.url, alt: '' }) : h('div', { class: 'ph', text: '🖼️' }),
            h('b', { text: `${i + 1}번 · ${c.name || '이름 없음'}` }), h('small', { text: c.mine ? '내가 찍은 컷' : '채웠어요' })];
          if (c.mine || data.host) kids.push(h('button', { class: 'secondary mcr-x', type: 'button', text: c.mine ? '내 컷 빼기' : '이 컷 빼기', 'aria-label': `${i + 1}번 컷 빼기`, onclick: () => removeCut(i, c.mine) }));
          slots.appendChild(h('div', { class: 'mcr-slot filled', role: 'listitem' }, kids));
        } else {
          slots.appendChild(h('button', { class: 'mcr-slot', type: 'button', role: 'listitem', disabled: can ? null : true, 'aria-label': `${i + 1}번 칸에 찍기`,
            onclick: () => takeCut(i, () => clean(nick.value, 12)) },
          h('div', { class: 'ph', 'aria-hidden': 'true', text: '📷' }), h('b', { text: `${i + 1}번 칸` }), h('small', { text: can ? '여기에 찍기' : '비어 있어요' })));
        }
      }
      b.appendChild(card(h('div', { class: 'mcr-split' }, prev, h('div', null,
        h('h3', { text: can ? '빈 칸을 골라 한 컷 찍어 주세요' : '내 컷이 들어갔어요 💛' }),
        h('p', { text: can ? '1~3번 찍어 보고 가장 마음에 드는 컷을 올려요. 다 채워지면 이 링크에서 완성된 사진을 볼 수 있어요.' : '다른 친구들이 채우면 이 링크에서 완성된 사진을 볼 수 있어요.' }),
        bar, can ? h('label', { class: 'mcr-lbl', for: 'mcrNick', text: '내 이름 (사진 아래 칸 목록에만 보여요)' }) : null, can ? nick : null)),
      slots,
      h('div', { class: 'mcr-row' }, h('button', { class: 'secondary', type: 'button', text: '↻ 새로고침', onclick: () => openRelay(cur.id) }),
        !data.host ? h('button', { class: 'secondary', type: 'button', text: '🔗 링크 공유', onclick: () => shareLink(false) }) : null)));
      poll = setInterval(() => { if (onScreen('s-relay') && cur && !document.hidden && !camOpen()) refreshQuiet(); }, 20000);
    }
    if (data.host) b.appendChild(hostCard(R0, n, filled));
    if (!document.body.classList.contains('mcr-guest')) b.appendChild(backRow());
    else b.appendChild(h('div', { class: 'mcr-row' }, h('button', { class: 'secondary', type: 'button', text: '📸 나도 네컷 만들기', onclick: leaveToApp })));
  }
  async function refreshQuiet() {
    try {
      const data = await post('relay-view', { relayId: cur.id });
      const sig = (d) => JSON.stringify([d.relay.finished, (d.cuts || []).map((c) => c.id)]);
      if (sig(data) !== sig(cur.data)) { const id = cur.id; await openRelay(id); toast(data.relay.finished ? '릴레이가 완성됐어요!' : '새 컷이 들어왔어요'); }
    } catch (e) { /* quiet */ }
  }
  function shareCard() {
    const url = linkOf(cur.id);
    const qr = h('canvas', { width: '264', height: '264', role: 'img', 'aria-label': '릴레이 링크 QR 코드' });
    try { MC.drawQR(url, qr); } catch (e) { /* ignore */ }
    return card(h('h3', { text: '링크를 친구들에게 보내 주세요' }),
      h('div', { class: 'mcr-qr' }, qr, h('div', { style: 'flex:1 1 200px;min-width:0' },
        h('p', { text: '친구가 링크를 열고 빈 칸을 골라 한 컷씩 찍어요. 나도 한 칸을 채울 수 있어요.' }),
        h('div', { class: 'mcr-link', text: url }))),
      h('div', { class: 'mcr-row', style: 'margin-top:10px' },
        h('button', { class: 'primary', type: 'button', text: '공유하기', onclick: () => shareLink(false) }),
        h('button', { class: 'secondary', type: 'button', text: '링크 복사', onclick: () => copyLink(url) })));
  }
  async function copyLink(url) {
    try { await navigator.clipboard.writeText(url); toast('링크를 복사했어요'); }
    catch (e) { try { window.prompt('링크를 복사해 주세요', url); } catch (x) { toast('링크를 복사하지 못했어요'); } }
  }
  async function shareLink(remind) {
    const url = linkOf(cur.id), R0 = cur.data.relay;
    const left = (R0.slots || 4) - (cur.data.cuts || []).length;
    const text = remind ? `아직 ${left}칸 남았어요! 시간 날 때 한 컷 채워 줘요 📸` : `${R0.title || '릴레이 네컷'} — 링크를 열고 한 컷 채워 줘요 📸`;
    if (navigator.share) { try { await navigator.share({ title: 'Moment Cut 릴레이 네컷', text, url }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
    copyLink(text + ' ' + url);
  }
  function hostCard(R0, n, filled) {
    const err = h('p', { class: 'mcr-err', role: 'status' });
    const act = async (action, ask) => {
      if (ask && !window.confirm(ask)) return;
      err.textContent = '';
      try { await post('relay-manage', { relayId: cur.id, action }, { auth: true }); if (action === 'delete') { forget(cur.id); toast('릴레이를 지웠어요'); openHub(); return; } openRelay(cur.id); }
      catch (e) { err.textContent = errText(e); }
    };
    return card(h('h3', { text: '내가 만든 릴레이' }),
      h('p', { text: R0.finished ? '완성된 사진은 링크를 가진 친구 모두가 볼 수 있어요.' : `${n - filled}칸이 남았어요. 다 안 채워져도 마감하면 지금까지의 컷으로 완성돼요.` }),
      err,
      h('div', { class: 'mcr-row' },
        !R0.finished ? h('button', { class: 'secondary', type: 'button', text: '🔔 다시 알리기', onclick: () => shareLink(true) }) : null,
        !R0.finished && !cur.fresh ? h('button', { class: 'secondary', type: 'button', text: '🔗 링크 · QR', onclick: () => { cur.fresh = true; render(); } }) : null,
        !R0.finished ? h('button', { class: 'secondary', type: 'button', text: '마감하기', onclick: () => act('close', filled ? `지금 ${filled}칸으로 마감할까요? 빈 칸은 비워 둔 채로 완성돼요.` : '아직 아무도 안 찍었어요. 마감할까요?') }) : null,
        R0.closed ? h('button', { class: 'secondary', type: 'button', text: '다시 열기', onclick: () => act('reopen') }) : null,
        h('button', { class: 'secondary', type: 'button', text: '릴레이 지우기', onclick: () => act('delete', '릴레이와 모든 컷을 지울까요? 링크로 더 이상 볼 수 없어요.') })));
  }
  async function removeCut(slot, mine) {
    if (!window.confirm(mine ? '내 컷을 뺄까요? 다시 찍을 수 있어요.' : `${slot + 1}번 컷을 뺄까요?`)) return;
    try { await post('relay-manage', { relayId: cur.id, action: 'remove-cut', slot }, { auth: true }); toast('컷을 뺐어요'); openRelay(cur.id); }
    catch (e) { toast(errText(e)); }
  }
  function finalCard(cfg, imgs, n, R0) {
    const big = composeTo(cfg, imgs.map((x) => x && x.img), 0.5);
    if (!reduceMotion()) big.classList.add('pop');
    big.setAttribute('role', 'img'); big.setAttribute('aria-label', '완성된 릴레이 사진');
    const filled = imgs.filter(Boolean).length;
    const names = (cur.data.cuts || []).map((c) => c.name).filter(Boolean);
    return card(h('div', { class: 'mcr-final' }, big,
      h('p', { style: 'margin-top:10px', text: (names.length ? names.join(' · ') + ' 함께 만든 사진이에요' : `${filled}명이 함께 만든 사진이에요`) + (filled < n ? ` (${n - filled}칸은 비어 있어요)` : '') })),
    h('div', { class: 'mcr-row' },
      h('button', { class: 'primary', type: 'button', text: '💾 사진 저장', onclick: () => saveFinal(cfg, imgs, R0) }),
      filled ? h('button', { class: 'secondary', type: 'button', text: '✨ 꾸미기', onclick: () => decorate(cfg, imgs.map((x) => x && x.img), n) }) : null));
  }
  async function saveFinal(cfg, imgs, R0) {
    const c = composeTo(cfg, imgs.map((x) => x && x.img), 2);
    const blob = await toBlob(c, 'image/jpeg', 0.92);
    if (!blob) { toast('사진을 만들지 못했어요'); return; }
    const name = 'momentcut-relay-' + new Date().toISOString().slice(0, 10) + '.jpg';
    const okSave = await MC.saveBlob(blob, name);
    if (okSave) toast(MC.IS_TOUCH ? '공유 창에서 이미지 저장을 누르면 사진첩에 들어가요' : '사진을 저장했어요');
    try {
      if (MC.library && MC.library.available && !cur.saved) {
        cur.saved = true;
        await MC.library.add(blob, { w: c.width, h: c.height, layout: cfg.layout, edition: cfg.edition || '', via: 'relay' });
      }
    } catch (e) { /* gallery is optional */ }
  }
  // Load the cuts into the normal editor (stickers, filters, all the save options).
  function decorate(cfg, imgs, n) {
    const shots = [];
    for (let i = 0; i < n; i++) {
      const src = imgs[i];
      const c = document.createElement('canvas'); c.width = 1200; c.height = 900;
      const x = c.getContext('2d');
      if (src) x.drawImage(src, 0, 0, 1200, 900); else { x.fillStyle = '#e9e4da'; x.fillRect(0, 0, 1200, 900); }
      shots.push(c);
    }
    try {
      setGuest(false); dropParam(); stopCam();
      if (cfg.edition && MC.state.edition !== cfg.edition && typeof MC.setEdition === 'function') MC.setEdition(cfg.edition);
      MC.resetShots();
      MC.state.cfg = Object.assign({}, MC.state.cfg, cfg);
      MC.state.shots = shots;
      MC.state.selected = shots.map((_, i) => i);
      MC.goEditor();
    } catch (e) { console.warn('[relay] decorate', e); toast('편집기를 열지 못했어요'); }
  }

  /* ---------------- taking a cut (camera sheet) ---------------- */
  const cam = { el: null, stream: null, facing: 'user', tries: [], pick: -1, busy: false, onDone: null, keys: null };
  const camOpen = () => !!cam.el;
  function stopCam() {
    if (cam.stream) { try { cam.stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ } cam.stream = null; }
    if (cam.el) { cam.el.remove(); cam.el = null; }
    cam.tries = []; cam.pick = -1; cam.busy = false; cam.keys = null;
  }
  async function startStream(video, msg) {
    if (cam.stream) { try { cam.stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ } cam.stream = null; }
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw Object.assign(new Error('no'), { name: 'NoSupport' });
      cam.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: cam.facing, width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false });
      video.srcObject = cam.stream; video.classList.toggle('mirror', cam.facing === 'user');
      await (video.play() || Promise.resolve()).catch(() => {});
      msg.textContent = '';
      return true;
    } catch (e) {
      const n = e && e.name;
      msg.textContent = n === 'NotAllowedError' ? '카메라 권한이 막혀 있어요. 허용한 뒤 다시 해 보거나, 사진을 골라 주세요.'
        : n === 'NotFoundError' ? '카메라를 찾지 못했어요. 사진을 골라 주세요.' : '카메라를 켜지 못했어요. 사진을 골라 주세요.';
      return false;
    }
  }
  // opts: {title, sub, onDone(canvas) → Promise<boolean>} — the sheet stays open until onDone resolves true.
  function openCam(opts) {
    stopCam(); injectCSS();
    const last = document.activeElement;
    const video = h('video', { autoplay: true, playsinline: true, muted: true, 'aria-label': '카메라 미리 보기' });
    try { video.muted = true; } catch (e) { /* ignore */ }
    const shot = h('img', { class: 'shot', alt: '', hidden: true });
    const cnt = h('div', { class: 'cnt', 'aria-live': 'assertive' }), fl = h('div', { class: 'fl' });
    const stage = h('div', { class: 'stage' }, video, shot, cnt, fl);
    const msg = h('div', { class: 'msg', role: 'status' });
    const tries = h('div', { class: 'tries', role: 'group', 'aria-label': '찍은 컷' });
    const shoot = h('button', { class: 'primary', type: 'button', text: '📸 찍기 (3초)' });
    const flip = h('button', { class: 'secondary', type: 'button', text: '↺ 카메라 바꾸기' });
    const file = h('input', { type: 'file', accept: 'image/*', hidden: true });
    const pickF = h('button', { class: 'secondary', type: 'button', text: '🖼️ 사진 고르기' });
    const use = h('button', { class: 'primary', type: 'button', text: opts.useText || '이 컷으로 올리기', disabled: true });
    const cancel = h('button', { class: 'secondary', type: 'button', text: '닫기' });
    const el = h('div', { class: 'mcr-cam', role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.title || '한 컷 찍기' },
      h('div', { class: 'tt', text: opts.title || '한 컷 찍기' }), opts.sub ? h('div', { class: 'msg', text: opts.sub }) : null,
      stage, tries, msg, h('div', { class: 'ctl' }, shoot, use), h('div', { class: 'ctl' }, flip, pickF, cancel), file);
    cam.el = el; cam.tries = []; cam.pick = -1;
    document.body.appendChild(el);
    const close = () => { stopCam(); try { last && last.focus && last.focus(); } catch (e) { /* ignore */ } if (opts.onCancel) opts.onCancel(); };
    const drawTries = () => {
      tries.textContent = '';
      cam.tries.forEach((t, i) => tries.appendChild(h('button', { type: 'button', 'aria-pressed': i === cam.pick ? 'true' : 'false', 'aria-label': `${i + 1}번째 컷 고르기`,
        onclick: () => { cam.pick = i; drawTries(); showPick(); } }, h('img', { src: t.url, alt: '' }))));
      shoot.disabled = cam.busy || cam.tries.length >= TRIES;
      shoot.textContent = cam.tries.length >= TRIES ? `${TRIES}번 다 찍었어요` : cam.tries.length ? `📸 한 번 더 (${cam.tries.length}/${TRIES})` : '📸 찍기 (3초)';
      use.disabled = cam.busy || cam.pick < 0;
    };
    const showPick = () => { const t = cam.tries[cam.pick]; if (t) { shot.src = t.url; shot.hidden = false; } };
    const addTry = (canvas) => {
      const url = (() => { try { return canvas.toDataURL('image/jpeg', 0.7); } catch (e) { return ''; } })();
      cam.tries.push({ canvas, url }); cam.pick = cam.tries.length - 1; drawTries(); showPick();
      msg.textContent = cam.tries.length < TRIES ? '마음에 들면 올리고, 아니면 한 번 더 찍어요.' : '가장 마음에 드는 컷을 골라 올려 주세요.';
    };
    shoot.addEventListener('click', async () => {
      if (cam.busy || !cam.stream) { if (!cam.stream) msg.textContent = '카메라가 꺼져 있어요. 사진을 골라 주세요.'; return; }
      cam.busy = true; drawTries(); shot.hidden = true;
      for (let s = 3; s >= 1; s--) { if (!cam.el) return; cnt.textContent = String(s); try { MC.beep && MC.beep(s === 1 ? 1320 : 880); } catch (e) { /* ignore */ } await new Promise((r) => setTimeout(r, TICK.ms)); }
      if (!cam.el) return;
      cnt.textContent = '';
      fl.classList.remove('on'); void fl.offsetWidth; fl.classList.add('on');
      const c = cropFrom(video, cam.facing === 'user');
      cam.busy = false; addTry(c);
    });
    flip.addEventListener('click', async () => { cam.facing = cam.facing === 'user' ? 'environment' : 'user'; shot.hidden = true; await startStream(video, msg); });
    pickF.addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
      const f = file.files && file.files[0]; file.value = '';
      if (!f || !/^image\//.test(f.type || 'image/')) return;
      const im = await blobImg(f);
      if (!im) { msg.textContent = '이 사진은 열 수 없어요.'; return; }
      if (cam.tries.length >= TRIES) cam.tries.shift();
      addTry(cropImage(im));
    });
    use.addEventListener('click', async () => {
      const t = cam.tries[cam.pick]; if (!t || cam.busy) return;
      cam.busy = true; drawTries(); msg.textContent = opts.busyText || '올리는 중이에요…';
      let done = false;
      try { done = await opts.onDone(t.canvas, msg); } catch (e) { msg.textContent = errText(e); }
      cam.busy = false;
      if (done) stopCam(); else if (cam.el) drawTries();
    });
    cancel.addEventListener('click', close);
    cam.keys = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'Tab') {
        const f = [...el.querySelectorAll('button')].filter((x) => !x.disabled && !x.hidden);
        if (!f.length) return;
        const k = f.indexOf(document.activeElement); e.preventDefault();
        f[(k + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
      }
    };
    el.addEventListener('keydown', (e) => { if (cam.keys) cam.keys(e); });
    drawTries();
    startStream(video, msg).then(() => { try { (cam.stream ? shoot : pickF).focus(); } catch (e) { /* ignore */ } });
  }
  function takeCut(slot, nameOf) {
    const id = cur.id;
    openCam({ title: `${slot + 1}번 칸 찍기`, sub: '화면 가운데에 얼굴이 오게 찍어요. 4:3으로 잘려요.',
      onDone: async (canvas, msg) => {
        const blob = await jpegUnder(canvas, MAX_KB);
        if (!blob) { msg.textContent = '사진을 줄이지 못했어요.'; return false; }
        const name = nameOf ? nameOf() : '';
        if (name) { store.name = name; save(); }
        try {
          const r = await post('relay-cut', null, { auth: true, blob, query: '?relay=' + encodeURIComponent(id) + '&slot=' + slot + (name ? '&name=' + encodeURIComponent(name) : '') });
          toast(r.done ? '마지막 칸이 채워져서 완성됐어요! 🎉' : '내 컷을 올렸어요');
          openRelay(id);
          return true;
        } catch (e) {
          msg.textContent = errText(e);
          if (e.code === 'slot_taken' || e.code === 'relay_full' || e.code === 'relay_closed' || e.code === 'already_in') { setTimeout(() => { stopCam(); openRelay(id); }, 1600); }
          return false;
        }
      } });
  }

  /* ---------------- 한 기기로 돌려 찍기 (offline) ---------------- */
  let off = null;
  function openOffline() {
    const st = MC.state || {};
    const cfg = portable(st.cfg || {});
    const n = nOf(cfg);
    off = { cfg, n, cuts: [], names: [] };
    const b = page('한 기기로 돌려 찍기', `폰을 차례로 건네며 ${n}명이 한 컷씩 찍어요. 서로의 컷은 마지막에 한꺼번에 공개돼요.`);
    const prev = h('div', { class: 'mcr-prev' });
    try { prev.appendChild(composeTo(cfg, [], 0.22)); } catch (e) { /* ignore */ }
    b.appendChild(card(h('div', { class: 'mcr-split' }, prev, h('div', null,
      h('h3', { text: '지금 프레임으로 찍어요' }),
      h('p', { text: '다른 프레임이나 사람 수로 하려면 촬영 탭에서 프레임을 먼저 바꿔 주세요.' }),
      h('div', { class: 'mcr-row' }, h('button', { class: 'primary', type: 'button', text: '첫 번째 사람부터 시작', onclick: () => offTurn(0) }))))));
    b.appendChild(h('div', { class: 'mcr-row' }, h('button', { class: 'secondary', type: 'button', text: '‹ 릴레이 네컷', onclick: openHub })));
  }
  function offTurn(i) {
    if (!off) return;
    if (i >= off.n) { offReveal(); return; }
    const b = page(`${i + 1}번째 사람 차례예요`, i ? '앞사람 컷은 마지막까지 비밀이에요.' : '');
    const nick = h('input', { class: 'mcr-in', id: 'mcrOffNick', maxlength: '12', placeholder: '이름 (선택)', autocomplete: 'off' });
    b.appendChild(card(h('div', { class: 'mcr-turn' }, h('div', { class: 'big', 'aria-hidden': 'true', text: i ? '🤝' : '📸' }),
      h('h3', { text: i ? '폰을 받았나요?' : '준비됐나요?' }),
      h('p', { text: `${off.n}칸 중 ${i + 1}번째 칸을 찍어요. 1~3번 찍고 가장 좋은 컷을 골라요.` }),
      h('label', { class: 'mcr-lbl', for: 'mcrOffNick', text: '내 이름' }), nick,
      h('div', { class: 'mcr-row', style: 'margin-top:12px' },
        h('button', { class: 'primary', type: 'button', text: '카메라 켜기', onclick: () => openCam({ title: `${i + 1}번째 컷`, useText: '이 컷으로 할게요', busyText: '담는 중이에요…',
          onDone: async (canvas) => { off.cuts[i] = canvas; off.names[i] = clean(nick.value, 12); setTimeout(() => offPass(i), 0); return true; } }) }),
        i ? h('button', { class: 'secondary', type: 'button', text: '여기서 끝내고 공개', onclick: () => offReveal() }) : null))));
  }
  function offPass(i) {
    if (i + 1 >= off.n) { offReveal(); return; }
    const b = page('찍었어요!', '');
    b.appendChild(card(h('div', { class: 'mcr-turn' }, h('div', { class: 'big', 'aria-hidden': 'true', text: '🙈' }),
      h('h3', { text: '다음 사람에게 폰을 건네 주세요' }),
      h('p', { text: '방금 찍은 컷은 마지막에 다 같이 봐요.' }),
      h('div', { class: 'mcr-row', style: 'margin-top:12px' }, h('button', { class: 'primary', type: 'button', text: `${i + 2}번째 사람 시작`, onclick: () => offTurn(i + 1) })))));
  }
  function offReveal() {
    const imgs = off.cuts.slice();
    const b = page('짜잔! 완성됐어요', off.names.filter(Boolean).length ? off.names.filter(Boolean).join(' · ') + ' 함께 찍었어요' : '');
    const big = composeTo(off.cfg, imgs, 0.5);
    if (!reduceMotion()) big.classList.add('pop');
    big.setAttribute('role', 'img'); big.setAttribute('aria-label', '완성된 사진');
    const cfg = off.cfg, n = off.n;
    b.appendChild(card(h('div', { class: 'mcr-final' }, big),
      h('div', { class: 'mcr-row', style: 'margin-top:12px' },
        h('button', { class: 'primary', type: 'button', text: '✨ 꾸미고 저장하기', onclick: () => decorate(cfg, imgs, n) }),
        h('button', { class: 'secondary', type: 'button', text: '💾 바로 저장', onclick: async () => {
          const c = composeTo(cfg, imgs, 2); const blob = await toBlob(c, 'image/jpeg', 0.92);
          if (blob && await MC.saveBlob(blob, 'momentcut-relay-' + new Date().toISOString().slice(0, 10) + '.jpg')) toast('사진을 저장했어요');
          try { if (blob && MC.library && MC.library.available && !off.saved) { off.saved = true; await MC.library.add(blob, { w: c.width, h: c.height, layout: cfg.layout, edition: cfg.edition, via: 'relay' }); } } catch (e) { /* optional */ }
        } }),
        h('button', { class: 'secondary', type: 'button', text: '다시 하기', onclick: openOffline }))));
  }

  /* ---------------- keep the shop music quiet for link guests ---------------- */
  // Same approach as js/message.js: the core starts its music on the first pointerdown/keydown (window capture listeners
  // added during init, after ours). On the guest page we use click handlers only, so these can stop here.
  const quiet = (e) => {
    if (!document.body || !document.body.classList.contains('mcr-guest') || !onScreen('s-relay')) return;
    if (e.type === 'keydown' && cam.keys && cam.el && cam.el.contains(e.target)) cam.keys(e);
    e.stopImmediatePropagation();
  };
  addEventListener('pointerdown', quiet, true);
  addEventListener('keydown', quiet, true);

  MC.hooks.route.push((q) => {
    const id = q.get('relay');
    if (id == null) return false;
    setGuest(true);
    openRelay(String(id));
    return true;
  });
  MC.hooks.onShow.push((id) => {
    if (id !== 's-relay') {
      clearInterval(poll); poll = 0;
      if (camOpen()) stopCam();
      if (document.body.classList.contains('mcr-guest')) { setGuest(false); dropParam(); }
    }
  });

  MC.onReady(() => {
    injectCSS();
    const sh = MC.shell;
    if (sh && typeof sh.addHomeCard === 'function') {
      try { sh.addHomeCard({ id: 'relay', icon: '🔗', title: '릴레이 네컷', desc: '링크를 보내면 친구들이 각자 시간 날 때 한 컷씩 채워요', group: 'friends', order: 6, onClick: openHub }); }
      catch (e) { console.warn('[relay] home card', e); }
    } else {
      const slot = $('#slotIntro');
      if (slot) slot.appendChild(h('button', { class: 'secondary', type: 'button', text: '🔗 릴레이 네컷', onclick: openHub }));
    }
  });

  MC.relay = {
    open: openHub, openRelay, offline: openOffline, isConfigured: () => !!B(), known: () => store.known.slice(),
    _t: { TICK, portable, jpegUnder, cropFrom, composeTo, errText, get cur() { return cur; }, get off() { return off; }, cam, stopCam, linkOf, publicBase }
  };
})();

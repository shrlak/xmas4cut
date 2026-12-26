// Moment Cut · 우리 앨범: in 갤러리, tag 4-cuts with a group ("우리 가족", "지민이랑", …) and view a group as a book —
// a cover with the group's name, then one 4-cut per page in date order, turned with a page-flip (none with reduced
// motion), arrow keys, swipe or the ‹ › buttons. A group can be saved as one long image (split into parts when very
// long) or as a real multi-page PDF (one JPEG per page, written here — no library). Everything stays on this device.
//
// Data: localStorage 'momentcut:ouralbum:v1' = {groups: [{id, name, emoji, owner, created}], tags: {libraryItemId: [groupId]}}
// — groups belong to the gallery owner (MC.library.owner(): an account or 'local'), like the gallery itself.
// UI: a strip "📚 우리 앨범" at the top of 갤러리 (#s-library), a card in 함께 > 더 즐기기, and — when js/shell.js has
// MC.shell.addViewerAction (see /tmp/social-patches/shell-viewer-action.patch) — "앨범에 넣기" in the photo viewer.
// API: MC.ourAlbum = { open(), openBook(groupId), groups(), tag(itemId, groupId, on), pdf(groupId), longImage(groupId) }
(() => {
  'use strict';
  const tt = (s) => (window.MC && typeof window.MC.t === 'function' ? window.MC.t(s) : s);   // English UI (js/i18n.js)
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const KEY = 'momentcut:ouralbum:v1';
  const SUGGEST = ['우리 가족', '커플', '친구들', '동아리', '교회', '여행'];
  const EMOJI = ['📚', '💛', '👨‍👩‍👧', '💑', '🫶', '🎄', '🧧', '🎓', '⛪', '✈️'];
  const PW = 1240, PH = 1754;                 // book page in px (A5 ratio)
  const PDF_W = 420, PDF_H = 595;             // A5 in PDF points
  const MAX_PAGES = 150, LONG_W = 1080, LONG_MAX_H = 15000;

  /* ---------------- helpers ---------------- */
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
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
  const reduceMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
  const clean = (v, n) => String(v || '').replace(/[\x00-\x1f\x7f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  const toBlob = (c, type, q) => new Promise((res) => { try { c.toBlob((b) => res(b), type, q); } catch (e) { res(null); } });
  const L = () => (MC.library && MC.library.available ? MC.library : null);
  const owner = () => { try { return L() ? L().owner() : 'local'; } catch (e) { return 'local'; } };
  const rid = () => 'ga_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const dKo = (ts) => { try { const d = new Date(ts); return d.getFullYear() + '년 ' + (d.getMonth() + 1) + '월 ' + d.getDate() + '일'; } catch (e) { return ''; } };
  const mKo = (ts) => { try { const d = new Date(ts); return d.getFullYear() + '년 ' + (d.getMonth() + 1) + '월'; } catch (e) { return ''; } };
  const fileSafe = (s) => String(s || '앨범').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 30) || '앨범';
  async function bytesOf(blob) {
    if (blob && typeof blob.arrayBuffer === 'function') return new Uint8Array(await blob.arrayBuffer());
    return new Promise((res) => { const r = new FileReader(); r.onload = () => res(new Uint8Array(r.result)); r.onerror = () => res(new Uint8Array(0)); r.readAsArrayBuffer(blob); });
  }
  const loadImg = (blob) => new Promise((res) => {
    if (!blob) { res(null); return; }
    if (typeof createImageBitmap === 'function') { createImageBitmap(blob).then(res, () => res(null)); return; }
    const u = URL.createObjectURL(blob), im = new Image(); const tm = setTimeout(() => res(null), 10000);
    im.onload = () => { clearTimeout(tm); res(im); }; im.onerror = () => { clearTimeout(tm); res(null); }; im.src = u;
  });

  /* ---------------- store ---------------- */
  let store = { groups: [], tags: {} };
  function load() {
    try { const v = JSON.parse(localStorage.getItem(KEY) || '{}'); store = { groups: Array.isArray(v.groups) ? v.groups : [], tags: v.tags && typeof v.tags === 'object' ? v.tags : {} }; }
    catch (e) { store = { groups: [], tags: {} }; }
  }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) { toast('기기 저장 공간이 부족해요'); } changed(); };
  load();
  const mine = () => store.groups.filter((g) => g.owner === owner());
  const group = (id) => store.groups.find((g) => g.id === id) || null;
  const tagsOf = (itemId) => store.tags[itemId] || [];
  function setTag(itemId, gid, on) {
    const t = new Set(tagsOf(itemId));
    if (on) t.add(gid); else t.delete(gid);
    if (t.size) store.tags[itemId] = [...t]; else delete store.tags[itemId];
  }
  function newGroup(name, emoji) {
    const g = { id: rid(), name: clean(name, 20) || '우리 앨범', emoji: EMOJI.includes(emoji) ? emoji : '📚', owner: owner(), created: Date.now() };
    store.groups.push(g); return g;
  }
  function deleteGroup(id) {
    store.groups = store.groups.filter((g) => g.id !== id);
    Object.keys(store.tags).forEach((k) => setTag(k, id, false));
    save();
  }
  // items of a group, oldest first; drops tags of photos that left the gallery
  async function itemsOf(gid) {
    const lib = L(); if (!lib) return [];
    let all, okList = true;
    try { all = await lib.list(owner()); } catch (e) { all = []; okList = false; }
    if (okList) {             // drop tags of this owner's photos that were deleted from the gallery
      const ids = new Set(all.map((x) => x.id));
      const mineG = (g) => (group(g) || {}).owner === owner();
      let pruned = false;
      Object.keys(store.tags).forEach((k) => {
        if (ids.has(k) || !store.tags[k].some(mineG)) return;
        store.tags[k] = store.tags[k].filter((g) => !mineG(g)); if (!store.tags[k].length) delete store.tags[k]; pruned = true;
      });
      if (pruned) try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) { /* ignore */ }
    }
    return all.filter((x) => tagsOf(x.id).includes(gid)).sort((a, b) => a.ts - b.ts);
  }
  async function counts() {
    const lib = L(); if (!lib) return {};
    const all = await lib.list(owner()).catch(() => []);
    const m = {};
    all.forEach((x) => tagsOf(x.id).forEach((g) => { m[g] = (m[g] || 0) + 1; }));
    m._all = all.length;
    return m;
  }
  const cbs = new Set();
  function changed() { cbs.forEach((f) => { try { f(); } catch (e) { /* ignore */ } }); drawStrip(); }

  /* ---------------- CSS ---------------- */
  const CSS = `
  .mcoa-strip{margin:0 0 12px;padding:12px 14px;border:1px solid var(--mc-border);border-radius:var(--mc-r-lg,16px);background:var(--mc-surface)}
  .mcoa-strip h3{margin:0 0 8px;font-size:var(--mc-fs-md,15px);font-weight:600;display:flex;align-items:center;gap:6px}
  .mcoa-strip h3 small{font-weight:400;color:var(--mc-muted);font-size:var(--mc-fs-xs,12px)}
  .mcoa-chips{display:flex;gap:8px;overflow-x:auto;padding-bottom:2px;scrollbar-width:thin}
  .mcoa-chips button{flex:0 0 auto;min-height:44px;padding:6px 14px;border-radius:var(--mc-r-pill,999px);border:1px solid var(--mc-border);background:var(--mc-surface-2,rgba(255,255,255,.04));color:var(--mc-text);font:inherit;cursor:pointer;white-space:nowrap}
  .mcoa-chips button b{font-weight:600}
  .mcoa-chips button span{color:var(--mc-muted);margin-left:6px;font-size:var(--mc-fs-xs,12px)}
  .mcoa-chips button.add{border-style:dashed;color:var(--mc-gold-hi,var(--mc-gold))}
  .mcoa-ov{position:fixed;inset:0;z-index:40;display:flex;flex-direction:column;background:radial-gradient(120% 90% at 50% 0%,var(--mc-ink-2,#24224c),var(--mc-bg-deep,#121127) 75%);color:var(--mc-text);padding:max(10px,env(safe-area-inset-top)) 12px max(10px,env(safe-area-inset-bottom))}
  .mcoa-top{display:flex;align-items:center;gap:8px;min-height:52px;max-width:980px;width:100%;margin:0 auto}
  .mcoa-top h2{flex:1 1 auto;min-width:0;margin:0;font-family:var(--mc-font-display);font-style:italic;font-weight:normal;font-size:var(--mc-fs-xl,22px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .mcoa-top button{min-height:44px;min-width:44px}
  .mcoa-body{flex:1 1 auto;overflow:auto;max-width:980px;width:100%;margin:0 auto;padding:6px 2px 16px}
  .mcoa-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px}
  .mcoa-cover{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;aspect-ratio:3/4;min-height:44px;border-radius:6px 14px 14px 6px;border:1px solid rgba(242,193,78,.35);background:linear-gradient(135deg,#2a2860,#17163a);color:#f7f3ec;font:inherit;cursor:pointer;box-shadow:inset 8px 0 0 rgba(0,0,0,.25),0 8px 22px rgba(0,0,0,.35);padding:12px;text-align:center}
  .mcoa-cover i{font-style:normal;font-size:34px}
  .mcoa-cover b{font-family:var(--mc-font-display);font-style:italic;font-weight:normal;font-size:20px;line-height:1.25;color:var(--mc-gold-hi,#f2c14e)}
  .mcoa-cover small{color:#b6bdd5;font-size:12px}
  .mcoa-cover.add{border-style:dashed;background:transparent;box-shadow:none}
  .mcoa-stage{position:relative;flex:1 1 auto;display:flex;align-items:center;justify-content:center;perspective:2000px;min-height:0;max-width:980px;width:100%;margin:0 auto;touch-action:pan-y}
  .mcoa-book{position:relative;height:min(100%,78vh);aspect-ratio:${PW}/${PH};max-width:100%}
  .mcoa-pg{position:absolute;inset:0;border-radius:4px 10px 10px 4px;background:#f6f1e7;color:#2b2622;box-shadow:inset 10px 0 18px -10px rgba(0,0,0,.35),0 14px 40px rgba(0,0,0,.45);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:7% 7% 9%;box-sizing:border-box;transform-origin:left center;backface-visibility:hidden;-webkit-backface-visibility:hidden;overflow:hidden}
  .mcoa-pg img{max-width:100%;max-height:82%;object-fit:contain;box-shadow:0 6px 18px rgba(0,0,0,.25);background:#fff}
  .mcoa-pg .cap{margin-top:4%;font-size:clamp(12px,2.2vh,17px);color:#5b524a}
  .mcoa-pg .no{position:absolute;bottom:3.5%;left:0;right:0;text-align:center;font-size:12px;color:#9a8f84}
  .mcoa-pg.cov{background:linear-gradient(135deg,#2a2860,#16153a);color:#f7f3ec}
  .mcoa-pg.cov i{font-style:normal;font-size:clamp(40px,9vh,80px)}
  .mcoa-pg.cov h3{font-family:var(--mc-font-display);font-style:italic;font-weight:normal;font-size:clamp(26px,6vh,52px);color:#f2c14e;margin:12px 0 8px;text-align:center;line-height:1.2}
  .mcoa-pg.cov p{color:#b6bdd5;margin:0;text-align:center}
  .mcoa-pg.cov .wm{position:absolute;bottom:5%;font-family:var(--mc-font-display);font-style:italic;color:#d8c48f;opacity:.8}
  .mcoa-pg.end{background:linear-gradient(135deg,#1c1b42,#121127);color:#b6bdd5}
  @media (prefers-reduced-motion: no-preference){
    .mcoa-pg.turn-out{transition:transform .55s cubic-bezier(.45,.05,.3,1),filter .55s;transform:rotateY(-105deg);filter:brightness(.7)}
    .mcoa-pg.turn-in{transform:rotateY(-105deg);filter:brightness(.7)}
    .mcoa-pg.turn-in.go{transition:transform .55s cubic-bezier(.45,.05,.3,1),filter .55s;transform:none;filter:none}
  }
  .mcoa-nav{display:flex;align-items:center;justify-content:center;gap:14px;min-height:56px}
  .mcoa-nav button{min-width:56px;min-height:48px;font-size:22px}
  .mcoa-nav span{min-width:76px;text-align:center;font-variant-numeric:tabular-nums;color:var(--mc-muted)}
  .mcoa-menu{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;max-width:980px;margin:0 auto 4px}
  .mcoa-menu button{min-height:44px}
  .mcoa-pick{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px;margin:10px 0}
  .mcoa-pick button{position:relative;padding:0;border:2px solid transparent;border-radius:8px;overflow:hidden;background:#000;cursor:pointer;aspect-ratio:3/4;min-height:44px}
  .mcoa-pick button img{width:100%;height:100%;object-fit:cover;display:block;opacity:.75}
  .mcoa-pick button[aria-pressed="true"]{border-color:var(--mc-gold)}
  .mcoa-pick button[aria-pressed="true"] img{opacity:1}
  .mcoa-pick button .ck{position:absolute;right:6px;top:6px;width:24px;height:24px;border-radius:50%;background:rgba(0,0,0,.55);color:#fff;display:flex;align-items:center;justify-content:center;font-size:14px}
  .mcoa-pick button[aria-pressed="true"] .ck{background:var(--mc-gold);color:#2a1d00}
  .mcoa-pick button small{position:absolute;left:0;right:0;bottom:0;background:linear-gradient(transparent,rgba(0,0,0,.7));color:#fff;font-size:11px;padding:10px 4px 3px;text-align:center}
  .mcoa-lbl{display:block;font-size:var(--mc-fs-sm,14px);color:var(--mc-muted);margin:10px 0 4px}
  .mcoa-in{width:100%;box-sizing:border-box;min-height:44px;padding:10px 12px;border-radius:var(--mc-r-sm,10px);border:1px solid var(--mc-border);background:var(--mc-sunken,rgba(0,0,0,.2));color:var(--mc-text);font:inherit}
  .mcoa-sug{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
  .mcoa-sug button{min-height:44px;padding:4px 12px;border-radius:var(--mc-r-pill,999px);border:1px solid var(--mc-border);background:transparent;color:var(--mc-text);font:inherit;cursor:pointer}
  .mcoa-sug button[aria-pressed="true"]{border-color:var(--mc-gold);color:var(--mc-gold-hi,var(--mc-gold))}
  .mcoa-st{min-height:1.4em;color:var(--mc-muted);font-size:var(--mc-fs-sm,14px);text-align:center}
  .mcoa-empty{text-align:center;color:var(--mc-muted);padding:30px 10px;line-height:1.7}
  .mcoa-tagl{list-style:none;margin:8px 0;padding:0;display:grid;gap:6px}
  .mcoa-tagl label{display:flex;align-items:center;gap:10px;min-height:44px;padding:4px 10px;border:1px solid var(--mc-border);border-radius:var(--mc-r-sm,10px);cursor:pointer}
  .mcoa-tagl input{width:22px;height:22px}
  .modal-card.mcoa-card{max-width:460px;text-align:left}
  `;
  function injectCSS() { if ($('#mcoaCSS')) return; document.head.appendChild(h('style', { id: 'mcoaCSS' }, CSS)); }

  /* ---------------- overlay ---------------- */
  let ov = null;
  const urls = new Set();
  const url = (blob) => { const u = URL.createObjectURL(blob); urls.add(u); return u; };
  function freeUrls() { urls.forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) { /* ignore */ } }); urls.clear(); }
  function closeOv() {
    if (!ov) return;
    const o = ov; ov = null;
    document.removeEventListener('keydown', o.keys, true);
    o.el.remove(); freeUrls();
    try { o.last && o.last.focus && o.last.focus(); } catch (e) { /* ignore */ }
    drawStrip();
  }
  function overlay(title, opts) {
    injectCSS();
    const keep = ov && ov.last;
    if (ov) { document.removeEventListener('keydown', ov.keys, true); ov.el.remove(); freeUrls(); ov = null; }
    const last = keep || document.activeElement;
    const tt = h('h2', { id: 'mcoaT', tabindex: '-1', text: title });
    const top = h('div', { class: 'mcoa-top' },
      opts && opts.back ? h('button', { class: 'secondary', type: 'button', 'aria-label': '앨범 목록', text: '‹', onclick: opts.back }) : null,
      tt, h('button', { class: 'secondary', type: 'button', 'aria-label': '닫기', text: '×', onclick: closeOv }));
    const el = h('div', { class: 'mcoa-ov', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mcoaT' }, top);
    const keys = (e) => {
      if (!ov || $('.modal.mcoa-modal')) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeOv(); return; }
      if (opts && opts.keys && opts.keys(e)) return;
      if (e.key === 'Tab') {
        const f = $$('button,input,textarea,a[href]', el).filter((b) => !b.disabled && !b.hidden);
        if (!f.length) return;
        const k = f.indexOf(document.activeElement);
        if (e.shiftKey ? k <= 0 : k === f.length - 1) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
      }
    };
    document.addEventListener('keydown', keys, true);
    ov = { el, last, keys, title: tt };
    document.body.appendChild(el);
    setTimeout(() => { try { tt.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }, 30);
    return el;
  }

  /* ---------------- album list ---------------- */
  async function openList() {
    if (!L()) { toast('이 브라우저에서는 갤러리를 쓸 수 없어요'); return; }
    if (typeof MC.requirePro === 'function' && !(await MC.requirePro('album'))) return;   // 프로 이용권 (js/billing.js)
    const el = overlay('우리 앨범');
    const body = h('div', { class: 'mcoa-body' });
    el.appendChild(body);
    const c = await counts();
    body.appendChild(h('p', { style: 'color:var(--mc-muted);margin:0 0 12px;line-height:1.6', text: '같은 친구나 커플끼리 찍은 네컷을 모아 한 권처럼 넘겨 봐요. 앨범은 이 기기에만 있어요.' }));
    const grid = h('div', { class: 'mcoa-grid' });
    mine().forEach((g) => grid.appendChild(h('button', { class: 'mcoa-cover', type: 'button', 'aria-label': `${g.name} 앨범, 사진 ${c[g.id] || 0}장`, onclick: () => openBook(g.id) },
      h('i', { 'aria-hidden': 'true', text: g.emoji || '📚' }), h('b', { text: g.name }), h('small', { text: `${c[g.id] || 0}장` }))));
    grid.appendChild(h('button', { class: 'mcoa-cover add', type: 'button', onclick: () => editGroup(null) },
      h('i', { 'aria-hidden': 'true', text: '＋' }), h('b', { text: '새 앨범' }), h('small', { text: c._all ? '사진을 골라 담아요' : '갤러리에 사진이 생기면 담을 수 있어요' })));
    body.appendChild(grid);
  }

  /* ---------------- make / edit a group (modal over the overlay or the gallery) ---------------- */
  let mdl = null;
  function closeMdl() { if (!mdl) return; const m = mdl; mdl = null; m.el.remove(); (m.urls || []).forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) { /* ignore */ } }); try { m.last && m.last.focus && m.last.focus(); } catch (e) { /* ignore */ } }
  function modal(title, kids) {
    injectCSS(); closeMdl();
    const last = document.activeElement;
    const x = h('button', { class: 'close', type: 'button', 'aria-label': '닫기', text: '×', onclick: closeMdl });
    const cardEl = h('div', { class: 'modal-card mcoa-card' }, x, h('h3', { id: 'mcoaMT', style: 'margin:0 0 6px', text: title }), kids);
    const el = h('div', { class: 'modal mcoa-modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mcoaMT', style: 'z-index:45' }, cardEl);
    el.addEventListener('click', (e) => { if (e.target === el) closeMdl(); });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closeMdl(); }
      else if (e.key === 'Tab') {
        const f = $$('button,input', el).filter((b) => !b.disabled && !b.hidden);
        const k = f.indexOf(document.activeElement);
        if (e.shiftKey ? k <= 0 : k === f.length - 1) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
      }
    });
    mdl = { el, last, urls: [] };
    document.body.appendChild(el);
    setTimeout(() => { try { (el.querySelector('input') || x).focus(); } catch (e) { /* ignore */ } }, 30);
    return mdl;
  }
  async function editGroup(gid, opts) {
    const lib = L(); if (!lib) return;
    const g = gid ? group(gid) : null;
    const all = await lib.list(owner()).catch(() => []);
    const sel = new Set(g ? all.filter((x) => tagsOf(x.id).includes(g.id)).map((x) => x.id) : (opts && opts.preselect ? [opts.preselect] : []));
    const name = h('input', { class: 'mcoa-in', id: 'mcoaName', maxlength: '20', placeholder: '예) 우리 가족, 지민이랑', value: g ? g.name : '' });
    const sug = h('div', { class: 'mcoa-sug', role: 'group', 'aria-label': '이름 추천' });
    SUGGEST.forEach((s) => sug.appendChild(h('button', { type: 'button', text: s, onclick: () => { name.value = tt(s); name.focus(); } })));
    let emoji = g ? g.emoji : EMOJI[0];
    const emo = h('div', { class: 'mcoa-sug', role: 'radiogroup', 'aria-label': '표지 그림' });
    EMOJI.forEach((e) => emo.appendChild(h('button', { type: 'button', role: 'radio', 'aria-checked': e === emoji ? 'true' : 'false', 'aria-pressed': e === emoji ? 'true' : 'false', text: e, 'aria-label': '표지 ' + e,
      onclick: (ev) => { emoji = e; [...emo.children].forEach((b) => { const on = b === ev.currentTarget; b.setAttribute('aria-checked', on ? 'true' : 'false'); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }); } })));
    const cnt = h('span', { 'aria-live': 'polite' });
    const pick = h('div', { class: 'mcoa-pick', role: 'group', 'aria-label': '담을 사진' });
    const m = modal(g ? '앨범 고치기' : '새 앨범', h('div', null,
      h('label', { class: 'mcoa-lbl', for: 'mcoaName', text: '앨범 이름' }), name, sug,
      h('span', { class: 'mcoa-lbl', text: '표지' }), emo,
      h('span', { class: 'mcoa-lbl' }, '담을 사진 · ', cnt),
      all.length ? pick : h('p', { class: 'mcoa-empty', text: '갤러리에 아직 사진이 없어요. 네컷을 저장하면 여기에서 고를 수 있어요.' }),
      h('div', { class: 'mcoa-menu', style: 'justify-content:stretch' },
        h('button', { class: 'primary', type: 'button', style: 'flex:1 1 160px', text: g ? '저장' : '앨범 만들기', onclick: () => {
          const nm = clean(name.value, 20);
          if (!nm) { name.focus(); toast('앨범 이름을 적어 주세요'); return; }
          const gg = g || newGroup(nm, emoji);
          gg.name = nm; gg.emoji = emoji;
          all.forEach((x) => setTag(x.id, gg.id, sel.has(x.id)));
          save(); closeMdl();
          toast(g ? '앨범을 고쳤어요' : `“${nm}” 앨범을 만들었어요`);
          if (opts && opts.after) opts.after(gg); else if (ov) openBook(gg.id);
        } }),
        g ? h('button', { class: 'secondary', type: 'button', text: '앨범 지우기', onclick: () => {
          if (!window.confirm(`“${g.name}” 앨범을 지울까요? 갤러리의 사진은 그대로 남아요.`)) return;
          deleteGroup(g.id); closeMdl(); toast('앨범을 지웠어요'); if (ov) openList();
        } }) : null)));
    const draw = () => { cnt.textContent = `${sel.size}장 골랐어요`; };
    all.forEach((it) => {
      const u = it.thumb ? URL.createObjectURL(it.thumb) : ''; if (u) m.urls.push(u);
      const b = h('button', { type: 'button', 'aria-pressed': sel.has(it.id) ? 'true' : 'false', 'aria-label': dKo(it.ts) + ' 네컷' },
        u ? h('img', { src: u, alt: '' }) : null, h('span', { class: 'ck', 'aria-hidden': 'true', text: '✓' }), h('small', { 'aria-hidden': 'true', text: dKo(it.ts).replace(/^\d+년 /, '') }));
      b.addEventListener('click', () => { if (sel.has(it.id)) sel.delete(it.id); else sel.add(it.id); b.setAttribute('aria-pressed', sel.has(it.id) ? 'true' : 'false'); draw(); });
      pick.appendChild(b);
    });
    draw();
  }
  // From the photo viewer: which albums is this photo in?
  function tagDialog(itemId) {
    const gs = mine();
    const ul = h('ul', { class: 'mcoa-tagl' });
    gs.forEach((g) => {
      const cb = h('input', { type: 'checkbox' }); cb.checked = tagsOf(itemId).includes(g.id);
      cb.addEventListener('change', () => { setTag(itemId, g.id, cb.checked); save(); toast(cb.checked ? `“${g.name}”에 넣었어요` : `“${g.name}”에서 뺐어요`); });
      ul.appendChild(h('li', null, h('label', null, cb, h('span', { text: (g.emoji || '📚') + ' ' + g.name }))));
    });
    modal('📚 앨범에 넣기', h('div', null,
      gs.length ? ul : h('p', { text: '아직 앨범이 없어요. 새 앨범을 만들어 이 사진을 담아요.' }),
      h('div', { class: 'mcoa-menu' }, h('button', { class: gs.length ? 'secondary' : 'primary', type: 'button', text: '＋ 새 앨범', onclick: () => { closeMdl(); editGroup(null, { preselect: itemId, after: () => {} }); } }),
        h('button', { class: 'secondary', type: 'button', text: '완료', onclick: closeMdl }))));
  }

  /* ---------------- the book ---------------- */
  let book = null;   // {gid, items, i, pages}
  async function openBook(gid) {
    const g = group(gid); if (!g) { openList(); return; }
    const items = (await itemsOf(gid)).slice(0, MAX_PAGES);
    const el = overlay(g.emoji + ' ' + g.name, { back: openList, keys: (e) => {
      if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return false;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); turn(1); return true; }
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); turn(-1); return true; }
      if (e.key === 'Home') { e.preventDefault(); go(0); return true; }
      if (e.key === 'End') { e.preventDefault(); go(book.n - 1); return true; }
      return false;
    } });
    book = { gid, g, items, i: 0, n: items.length + 2, cache: new Map(), busy: false };
    if (!items.length) {
      el.appendChild(h('div', { class: 'mcoa-body' }, h('p', { class: 'mcoa-empty', text: '이 앨범에는 아직 사진이 없어요.' }),
        h('div', { class: 'mcoa-menu' }, h('button', { class: 'primary', type: 'button', text: '사진 담기', onclick: () => editGroup(gid) }),
          h('button', { class: 'secondary', type: 'button', text: '이름 · 표지 바꾸기', onclick: () => editGroup(gid) }))));
      return;
    }
    const stage = h('div', { class: 'mcoa-stage' });
    const bk = h('div', { class: 'mcoa-book', role: 'region', 'aria-roledescription': '책', 'aria-label': g.name + ' 앨범' });
    stage.appendChild(bk);
    const ind = h('span', { 'aria-live': 'polite' });
    const prev = h('button', { class: 'secondary', type: 'button', 'aria-label': '이전 쪽', text: '‹', onclick: () => turn(-1) });
    const next = h('button', { class: 'secondary', type: 'button', 'aria-label': '다음 쪽', text: '›', onclick: () => turn(1) });
    const st = h('p', { class: 'mcoa-st', role: 'status' });
    const menu = h('div', { class: 'mcoa-menu' },
      h('button', { class: 'secondary', type: 'button', text: '사진 넣기 · 빼기', onclick: () => editGroup(gid) }),
      h('button', { class: 'secondary', type: 'button', text: '🖼️ 긴 이미지로 저장', onclick: () => exportLong(gid, st) }),
      h('button', { class: 'secondary', type: 'button', text: '📄 PDF로 저장', onclick: () => exportPdf(gid, st) }));
    el.append(stage, h('div', { class: 'mcoa-nav' }, prev, ind, next), menu, st);
    book.el = { bk, ind, prev, next };
    // swipe
    let sx = null;
    stage.addEventListener('pointerdown', (e) => { sx = e.clientX; });
    stage.addEventListener('pointerup', (e) => { if (sx == null) return; const dx = e.clientX - sx; sx = null; if (Math.abs(dx) > 40) turn(dx < 0 ? 1 : -1); });
    stage.addEventListener('pointercancel', () => { sx = null; });
    await paint(null);
  }
  function pageNode(i) {
    const B0 = book, n = B0.n;
    if (i === 0) {
      const first = B0.items[0], lastI = B0.items[B0.items.length - 1];
      const range = mKo(first.ts) === mKo(lastI.ts) ? mKo(first.ts) : mKo(first.ts) + ' – ' + mKo(lastI.ts);
      return h('div', { class: 'mcoa-pg cov', role: 'group', 'aria-label': '표지' }, h('i', { 'aria-hidden': 'true', text: B0.g.emoji || '📚' }),
        h('h3', { text: B0.g.name }), h('p', { text: range }), h('p', { text: `네컷 ${B0.items.length}장` }), h('div', { class: 'wm', 'aria-hidden': 'true', text: 'Moment Cut' }));
    }
    if (i === n - 1) return h('div', { class: 'mcoa-pg cov end', role: 'group', 'aria-label': '뒤표지' }, h('i', { 'aria-hidden': 'true', text: '✨' }),
      h('p', { text: '다음 페이지는 또 함께 찍어요' }), h('div', { class: 'wm', 'aria-hidden': 'true', text: 'Moment Cut' }));
    const it = B0.items[i - 1];
    const img = h('img', { alt: dKo(it.ts) + '에 찍은 네컷' });
    const c = B0.cache.get(it.id);
    if (c) img.src = c; else if (it.thumb) img.src = url(it.thumb);
    if (!c) loadFull(it).then((u) => { if (u && img.isConnected) img.src = u; });
    return h('div', { class: 'mcoa-pg', role: 'group', 'aria-label': `${i}쪽` }, img, h('div', { class: 'cap', text: dKo(it.ts) }), h('div', { class: 'no', 'aria-hidden': 'true', text: String(i) }));
  }
  async function loadFull(it) {
    if (book.cache.has(it.id)) return book.cache.get(it.id);
    try { const r = await L().get(it.id); if (r && r.blob && book) { const u = url(r.blob); book.cache.set(it.id, u); return u; } } catch (e) { /* thumb stays */ }
    return null;
  }
  function label() {
    const { ind, prev, next } = book.el, i = book.i, n = book.n;
    ind.textContent = i === 0 ? '표지' : i === n - 1 ? '끝' : `${i} / ${n - 2}`;
    prev.disabled = i === 0; next.disabled = i === n - 1;
    // warm the neighbours
    [i, i + 1].forEach((k) => { const it = book.items[k]; if (it) loadFull(it); });
  }
  async function paint(dir) {
    const { bk } = book.el;
    const node = pageNode(book.i);
    const old = bk.lastElementChild;
    if (!old || !dir || reduceMotion()) { bk.textContent = ''; bk.appendChild(node); label(); return; }
    book.busy = true;
    if (dir > 0) {               // the old page turns away over the new one
      bk.insertBefore(node, old);
      void old.offsetWidth; old.classList.add('turn-out');
      await new Promise((r) => setTimeout(r, 560));
      old.remove();
    } else {                     // the previous page swings back in over the current one
      node.classList.add('turn-in'); bk.appendChild(node);
      void node.offsetWidth; node.classList.add('go');
      await new Promise((r) => setTimeout(r, 560));
      old.remove(); node.classList.remove('turn-in', 'go');
    }
    book.busy = false;
    label();
  }
  function turn(d) { if (!book || !book.el || book.busy) return; const k = book.i + d; if (k < 0 || k >= book.n) return; book.i = k; paint(d); }
  function go(k) { if (!book || !book.el || book.busy) return; book.i = Math.max(0, Math.min(book.n - 1, k)); paint(null); }

  /* ---------------- export: page canvases, long image, PDF ---------------- */
  function rr(x, X, Y, w, hh, r) { x.beginPath(); x.moveTo(X + r, Y); x.arcTo(X + w, Y, X + w, Y + hh, r); x.arcTo(X + w, Y + hh, X, Y + hh, r); x.arcTo(X, Y + hh, X, Y, r); x.arcTo(X, Y, X + w, Y, r); x.closePath(); }
  function coverCanvas(g, items) {
    const c = document.createElement('canvas'); c.width = PW; c.height = PH;
    const x = c.getContext('2d');
    const gr = x.createLinearGradient(0, 0, PW, PH); gr.addColorStop(0, '#2a2860'); gr.addColorStop(1, '#16153a');
    x.fillStyle = gr; x.fillRect(0, 0, PW, PH);
    x.strokeStyle = 'rgba(242,193,78,.55)'; x.lineWidth = 4; rr(x, 70, 70, PW - 140, PH - 140, 18); x.stroke();
    x.textAlign = 'center'; x.textBaseline = 'middle';
    x.font = "150px 'Apple Color Emoji','Segoe UI Emoji','Noto Color Emoji',sans-serif"; x.fillText(g.emoji || '📚', PW / 2, PH * 0.36);
    x.fillStyle = '#f2c14e'; x.font = "italic 104px 'Playfair Display', Georgia, serif"; x.fillText(g.name, PW / 2, PH * 0.52, PW - 220);
    const a = items[0], b = items[items.length - 1];
    x.fillStyle = '#b6bdd5'; x.font = "500 40px 'IBM Plex Sans KR','Apple SD Gothic Neo',sans-serif";
    x.fillText(mKo(a.ts) === mKo(b.ts) ? tt(mKo(a.ts)) : tt(mKo(a.ts)) + ' – ' + tt(mKo(b.ts)), PW / 2, PH * 0.6);
    x.fillText(tt(`네컷 ${items.length}장`), PW / 2, PH * 0.64);
    x.fillStyle = '#d8c48f'; x.font = "italic 44px 'Playfair Display', Georgia, serif"; x.fillText('Moment Cut', PW / 2, PH - 150);
    return c;
  }
  function photoCanvas(img, it, no) {
    const c = document.createElement('canvas'); c.width = PW; c.height = PH;
    const x = c.getContext('2d');
    x.fillStyle = '#f6f1e7'; x.fillRect(0, 0, PW, PH);
    const sh = x.createLinearGradient(0, 0, 60, 0); sh.addColorStop(0, 'rgba(0,0,0,.14)'); sh.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = sh; x.fillRect(0, 0, 60, PH);
    const maxW = PW - 200, maxH = PH - 420;
    const k = Math.min(maxW / img.width, maxH / img.height), w = img.width * k, hh = img.height * k;
    const X = (PW - w) / 2, Y = 120 + (maxH - hh) / 2;
    x.save(); x.shadowColor = 'rgba(0,0,0,.28)'; x.shadowBlur = 34; x.shadowOffsetY = 12; x.fillStyle = '#fff'; x.fillRect(X, Y, w, hh); x.restore();
    x.drawImage(img, X, Y, w, hh);
    x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillStyle = '#5b524a'; x.font = "500 40px 'IBM Plex Sans KR','Apple SD Gothic Neo',sans-serif"; x.fillText(tt(dKo(it.ts)), PW / 2, Y + hh + 90);
    x.fillStyle = '#9a8f84'; x.font = "32px 'IBM Plex Sans KR',sans-serif"; x.fillText(String(no), PW / 2, PH - 90);
    return c;
  }
  async function imagesOf(gid, st, upto) {
    const items = (await itemsOf(gid)).slice(0, upto || MAX_PAGES);
    const out = [];
    for (let i = 0; i < items.length; i++) {
      if (st) st.textContent = `사진을 준비하는 중… ${i + 1}/${items.length}`;
      let im = null;
      try { const r = await L().get(items[i].id); im = r && r.blob ? await loadImg(r.blob) : null; } catch (e) { im = null; }
      if (!im && items[i].thumb) im = await loadImg(items[i].thumb);
      if (im) out.push({ it: items[i], im });
    }
    return out;
  }
  // Minimal PDF 1.4 writer: one full-page JPEG per page (DCTDecode).
  function makePdf(pages, title) {
    const enc = new TextEncoder(), parts = [], offs = [];
    let len = 0;
    const push = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; };
    const obj = (id, fn) => { offs[id] = len; push(id + ' 0 obj\n'); fn(); push('\nendobj\n'); };
    push('%PDF-1.4\n'); push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
    const n = pages.length, kids = [];
    for (let i = 0; i < n; i++) kids.push((3 + i * 3) + ' 0 R');
    const infoId = 3 + n * 3;
    obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
    obj(2, () => push('<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + n + ' >>'));
    pages.forEach((p, i) => {
      const pid = 3 + i * 3, cid = pid + 1, iid = pid + 2;
      obj(pid, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PDF_W} ${PDF_H}] /Resources << /XObject << /Im${i} ${iid} 0 R >> >> /Contents ${cid} 0 R >>`));
      const cs = `q ${PDF_W} 0 0 ${PDF_H} 0 0 cm /Im${i} Do Q`;
      obj(cid, () => { push(`<< /Length ${cs.length} >>\nstream\n`); push(cs); push('\nendstream'); });
      obj(iid, () => { push(`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`); push(p.jpeg); push('\nendstream'); });
    });
    const hex16 = (s) => { let o = 'FEFF'; for (const ch of String(s)) { const c = ch.codePointAt(0); if (c > 0xffff) { const v = c - 0x10000; o += (0xd800 + (v >> 10)).toString(16).padStart(4, '0') + (0xdc00 + (v & 0x3ff)).toString(16).padStart(4, '0'); } else o += c.toString(16).padStart(4, '0'); } return o.toUpperCase(); };
    obj(infoId, () => push(`<< /Title <${hex16(title)}> /Producer (Moment Cut) /Creator (Moment Cut) >>`));
    const xref = len, total = infoId + 1;
    let x = 'xref\n0 ' + total + '\n0000000000 65535 f \n';
    for (let i = 1; i < total; i++) x += String(offs[i]).padStart(10, '0') + ' 00000 n \n';
    push(x);
    push(`trailer\n<< /Size ${total} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    const out = new Uint8Array(len); let o = 0;
    parts.forEach((b) => { out.set(b, o); o += b.length; });
    return new Blob([out], { type: 'application/pdf' });
  }
  let exporting = false;
  async function exportPdf(gid, st) {
    if (exporting) return; exporting = true;
    const g = group(gid);
    try {
      const list = await imagesOf(gid, st);
      if (!list.length) { if (st) st.textContent = '담긴 사진이 없어요.'; return; }
      const pages = [];
      const canv = [coverCanvas(g, list.map((x) => x.it))];
      const add = async (c) => { const b = await toBlob(c, 'image/jpeg', 0.86); if (b) pages.push({ jpeg: await bytesOf(b), w: c.width, h: c.height }); };
      await add(canv[0]);
      for (let i = 0; i < list.length; i++) { if (st) st.textContent = `쪽을 만드는 중… ${i + 1}/${list.length}`; await add(photoCanvas(list[i].im, list[i].it, i + 1)); }
      const pdf = makePdf(pages, g.name + ' · Moment Cut');
      if (st) st.textContent = '';
      const okSave = await MC.saveBlob(pdf, `momentcut-${fileSafe(g.name)}-앨범.pdf`);
      if (okSave) toast(`${pages.length}쪽 PDF를 만들었어요`);
    } catch (e) { console.warn('[ouralbum] pdf', e); if (st) st.textContent = 'PDF를 만들지 못했어요.'; }
    finally { exporting = false; }
  }
  // One long picture: title band, then each 4-cut with its date. Very long albums are split into parts (Safari's canvas
  // area limit is ~16.7 million pixels).
  async function exportLong(gid, st) {
    if (exporting) return; exporting = true;
    const g = group(gid);
    try {
      const list = await imagesOf(gid, st);
      if (!list.length) { if (st) st.textContent = '담긴 사진이 없어요.'; return; }
      const W = LONG_W, M = 60, headH = 300, capH = 110, footH = 140;
      const sizes = list.map((x) => { const w = W - M * 2; return Math.round(x.im.height * w / x.im.width); });
      const parts = []; let curr = [], hh = headH;
      list.forEach((x, i) => {
        const need = sizes[i] + capH;
        if (curr.length && hh + need + footH > LONG_MAX_H) { parts.push(curr); curr = []; hh = 160; }
        curr.push(i); hh += need;
      });
      if (curr.length) parts.push(curr);
      for (let p = 0; p < parts.length; p++) {
        const idx = parts[p], first = p === 0;
        const H = (first ? headH : 160) + idx.reduce((s, i) => s + sizes[i] + capH, 0) + footH;
        const c = document.createElement('canvas'); c.width = W; c.height = H;
        const x = c.getContext('2d');
        const gr = x.createLinearGradient(0, 0, 0, H); gr.addColorStop(0, '#24224c'); gr.addColorStop(1, '#141329');
        x.fillStyle = gr; x.fillRect(0, 0, W, H);
        x.textAlign = 'center'; x.textBaseline = 'middle';
        let y;
        if (first) {
          x.fillStyle = '#f2c14e'; x.font = "italic 76px 'Playfair Display', Georgia, serif"; x.fillText((g.emoji ? g.emoji + ' ' : '') + g.name, W / 2, 140, W - 120);
          x.fillStyle = '#b6bdd5'; x.font = "500 32px 'IBM Plex Sans KR','Apple SD Gothic Neo',sans-serif";
          x.fillText(tt(`네컷 ${list.length}장`) + (parts.length > 1 ? ` · ${p + 1}/${parts.length}` : ''), W / 2, 220);
          y = headH;
        } else { x.fillStyle = '#b6bdd5'; x.font = "500 32px 'IBM Plex Sans KR',sans-serif"; x.fillText(`${g.name} · ${p + 1}/${parts.length}`, W / 2, 90); y = 160; }
        idx.forEach((i) => {
          x.save(); x.shadowColor = 'rgba(0,0,0,.4)'; x.shadowBlur = 24; x.shadowOffsetY = 8; x.fillStyle = '#fff'; x.fillRect(M, y, W - M * 2, sizes[i]); x.restore();
          x.drawImage(list[i].im, M, y, W - M * 2, sizes[i]);
          x.fillStyle = '#b6bdd5'; x.font = "500 30px 'IBM Plex Sans KR',sans-serif"; x.fillText(tt(dKo(list[i].it.ts)), W / 2, y + sizes[i] + 55);
          y += sizes[i] + capH;
        });
        x.fillStyle = '#d8c48f'; x.font = "italic 38px 'Playfair Display', Georgia, serif"; x.fillText('Moment Cut', W / 2, H - 70);
        const b = await toBlob(c, 'image/jpeg', 0.88);
        if (!b) throw new Error('blob');
        if (st) st.textContent = parts.length > 1 ? `${p + 1}/${parts.length}번째 이미지를 저장해요` : '';
        await MC.saveBlob(b, `momentcut-${fileSafe(g.name)}${parts.length > 1 ? '-' + (p + 1) : ''}.jpg`);
      }
      if (st) st.textContent = '';
      toast(parts.length > 1 ? `긴 이미지 ${parts.length}장으로 나눠 저장했어요` : '긴 이미지로 저장했어요');
    } catch (e) { console.warn('[ouralbum] long', e); if (st) st.textContent = '이미지를 만들지 못했어요.'; }
    finally { exporting = false; }
  }

  /* ---------------- 갤러리 strip ---------------- */
  let stripBusy = false;
  async function drawStrip() {
    const sec = $('#s-library'); if (!sec || !L() || stripBusy) return;
    stripBusy = true;
    try {
      injectCSS();
      let s = $('#mcoaStrip', sec);
      const c = await counts();
      if (!c._all && !mine().length) { if (s) s.remove(); return; }
      if (!s) {
        s = h('div', { class: 'mcoa-strip', id: 'mcoaStrip', role: 'region', 'aria-labelledby': 'mcoaST' });
        const at = $('#mcsLibTools', sec) || $('#mcsLibGrid', sec);
        if (at && at.parentNode) at.parentNode.insertBefore(s, at); else (sec.firstElementChild || sec).appendChild(s);
      }
      s.textContent = '';
      const chips = h('div', { class: 'mcoa-chips' });
      mine().forEach((g) => chips.appendChild(h('button', { type: 'button', 'aria-label': `${g.name} 앨범 펼치기, 사진 ${c[g.id] || 0}장`, onclick: () => openBook(g.id) },
        h('b', { text: (g.emoji || '📚') + ' ' + g.name }), h('span', { text: String(c[g.id] || 0) }))));
      chips.appendChild(h('button', { class: 'add', type: 'button', text: '＋ 새 앨범', onclick: () => editGroup(null, { after: (gg) => openBook(gg.id) }) }));
      s.append(h('h3', { id: 'mcoaST' }, '📚 우리 앨범', h('small', { text: mine().length ? '눌러서 한 권처럼 넘겨 봐요' : '같은 친구나 커플끼리 찍은 네컷을 모아요' })), chips);
    } finally { stripBusy = false; }
  }

  /* ---------------- wiring ---------------- */
  MC.hooks.onShow.push((id) => {
    if (id === 's-library') setTimeout(drawStrip, 0);
    else if (ov && id !== 's-library') closeOv();
  });
  MC.onReady(() => {
    injectCSS();
    const sh = MC.shell;
    if (sh && typeof sh.addHomeCard === 'function') {
      try { sh.addHomeCard({ id: 'ouralbum', icon: '📚', title: '우리 앨범', desc: '같은 친구나 커플끼리 찍은 네컷을 날짜순으로 모아 한 권처럼 넘겨 봐요', group: 'more', order: 20,
        onClick: () => { try { sh.go('gallery'); } catch (e) { /* ignore */ } setTimeout(openList, 50); } }); }
      catch (e) { console.warn('[ouralbum] home card', e); }
    }
    if (sh && typeof sh.addViewerAction === 'function') {
      try { sh.addViewerAction({ id: 'ouralbum', label: '📚 앨범에 넣기', onClick: (item) => { if (item && item.id) tagDialog(item.id); } }); } catch (e) { /* optional */ }
    }
    if (L() && typeof L().onChange === 'function') L().onChange(() => { try { if (MC.onScreen('s-library')) drawStrip(); } catch (e) { /* ignore */ } });
    try { if (MC.backend && MC.backend.onUser) MC.backend.onUser(() => drawStrip()); } catch (e) { /* ignore */ }
  });

  MC.ourAlbum = {
    open: openList, openBook, groups: () => mine().map((g) => Object.assign({}, g)),
    tag(itemId, gid, on) { if (!group(gid)) return false; setTag(itemId, gid, on !== false); save(); return true; },
    create(name, emoji) { const g = newGroup(name, emoji); save(); return g.id; },
    remove: deleteGroup, items: itemsOf, tagDialog,
    pdf: (gid) => exportPdf(gid, null), longImage: (gid) => exportLong(gid, null),
    onChange(fn) { cbs.add(fn); return () => cbs.delete(fn); },
    _t: { makePdf, coverCanvas, photoCanvas, get store() { return store; }, load, get book() { return book; }, turn, go, closeOv, closeMdl, drawStrip, editGroup }
  };
})();

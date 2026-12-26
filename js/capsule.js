// Moment Cut · 타임캡슐 네컷: in the editor, "⏳ 1년 뒤에 다시 찍기" keeps this 4-cut as a time capsule for the same date
// next year. Everything stays on this device: the photo in MC.library (갤러리), the capsule record in localStorage.
// A web page can't wake itself up a year from now (that needs a push server), so we offer an .ics calendar file for that
// date, and when the day comes the app shows a banner on the home (촬영) and in 갤러리. "다시 찍기" selects last year's
// frame; after shooting, the editor offers "작년과 나란히 보기": last year's and this year's side by side, saved as one image.
//
// Hooks used: MC.hooks.route (?capsule=<id>, the calendar link), onShow, onEditor. Optional: MC.shell.addHomeCard
// (tab:'home', only while a capsule is open), MC.shell.addSettingsSection ('타임캡슐'), MC.library (+ update(), when
// the library patch is in).
// API: MC.capsule = { open(), list(), due(), view(id), redo(id), compare(), ics(id) }
(() => {
  'use strict';
  const tt = (s) => (window.MC && typeof window.MC.t === 'function' ? window.MC.t(s) : s);   // English UI (js/i18n.js)
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const KEY = 'momentcut:capsule:v1';         // {items: [...], redo: {id, at} | null}
  const MAX = 40;
  const REDO_MS = 12 * 3600 * 1000;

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
  const eventOn = () => { try { return !!(MC.event && MC.event.isOn && MC.event.isOn()); } catch (e) { return false; } };
  const query = (() => { try { return new URLSearchParams(location.search); } catch (e) { return new URLSearchParams(''); } })();
  const GUEST = query.has('get') || query.has('join');
  const clean = (v, n) => String(v || '').replace(/[\x00-\x1f\x7f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  const toBlob = (c, type, q) => new Promise((res) => { try { c.toBlob((b) => res(b), type, q); } catch (e) { res(null); } });
  const rid = () => 'tc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const T = { now: () => Date.now() };     // tests may replace now()
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const today = () => ymd(new Date(T.now()));
  // Same month/day next year (29 Feb → 28 Feb).
  function nextYear(fromTs) {
    const d = new Date(fromTs), y = d.getFullYear() + 1, m = d.getMonth();
    const day = Math.min(d.getDate(), new Date(y, m + 1, 0).getDate());
    return y + '-' + pad(m + 1) + '-' + pad(day);
  }
  const parseYmd = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
  const dateKo = (s) => { const d = typeof s === 'string' ? parseYmd(s) : new Date(s); return d ? d.getFullYear() + '년 ' + (d.getMonth() + 1) + '월 ' + d.getDate() + '일' : ''; };
  function daysLeft(due) { const d = parseYmd(due), t = parseYmd(today()); return d && t ? Math.round((d - t) / 86400000) : 0; }
  function publicBase() {
    let b = '';
    try { b = MC.appBase(); } catch (e) { b = ''; }
    const pub = MC.PUBLIC_URL || 'https://shrlak.github.io/momentcut/';
    if (!/^https:\/\//.test(b) || /^https?:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[)/.test(b)) b = pub;
    return b.split('?')[0].split('#')[0];
  }

  /* ---------------- store ---------------- */
  let store = { items: [], redo: null };
  function load() { try { const v = JSON.parse(localStorage.getItem(KEY) || '{}'); store = { items: Array.isArray(v.items) ? v.items : [], redo: v.redo || null }; } catch (e) { store = { items: [], redo: null }; } }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(store)); return true; }
    catch (e) {   // localStorage full: drop the biggest thumbnails of finished capsules first
      store.items.filter((x) => x.state === 'done').forEach((x) => { x.thumb = ''; });
      try { localStorage.setItem(KEY, JSON.stringify(store)); return true; } catch (x) { return false; }
    }
  }
  load();
  const get = (id) => store.items.find((x) => x.id === id) || null;
  const dueList = () => store.items.filter((x) => x.state !== 'done' && daysLeft(x.due) <= 0);
  const L = () => (MC.library && MC.library.available ? MC.library : null);

  function portable(cfg) {
    let c = {};
    try { c = JSON.parse(JSON.stringify(cfg || {})); } catch (e) { c = {}; }
    if (c.logo && !(typeof c.logo.src === 'string' && c.logo.src.length <= 60000)) delete c.logo;
    return c;
  }
  function whiteUnder(c) {
    try { const x = c.getContext('2d'); x.setTransform(1, 0, 0, 1, 0, 0); x.globalCompositeOperation = 'destination-over'; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.globalCompositeOperation = 'source-over'; } catch (e) { /* ignore */ }
    return c;
  }
  function thumbURL(c, w) {
    try { const t = document.createElement('canvas'); const k = Math.min(1, w / c.width); t.width = Math.max(1, Math.round(c.width * k)); t.height = Math.max(1, Math.round(c.height * k)); t.getContext('2d').drawImage(c, 0, 0, t.width, t.height); return t.toDataURL('image/jpeg', 0.78); } catch (e) { return ''; }
  }
  const ready = () => {
    const st = MC.state; const n = typeof MC.photoCount === 'function' ? MC.photoCount() : 4;
    return !!(st && Array.isArray(st.selected) && st.selected.length === n && st.selected.every((i) => st.shots && st.shots[i]));
  };
  // Keep the photo in 갤러리 once: reuse the copy the library just stored for this result, else add one.
  async function keepInLibrary(c) {
    const lib = L(); if (!lib) return null;
    const st = MC.state;
    try {
      let it = typeof lib.captureNow === 'function' ? await lib.captureNow('capsule') : null;
      if (!it && typeof lib.lastCaptured === 'function') { const lc = lib.lastCaptured(); if (lc && lc.current) it = { id: lc.id }; }
      if (!it) {
        const rows = await lib.list().catch(() => []);
        const top = rows[0];
        if (top && T.now() - top.ts < 30 * 60000 && top.w === c.width && top.h === c.height && top.layout === String(st.cfg.layout || '')) it = top;
      }
      if (!it) {
        const blob = await toBlob(c, 'image/jpeg', 0.92);
        if (blob) it = await lib.add(blob, { w: c.width, h: c.height, layout: st.cfg.layout, edition: st.edition, via: 'capsule' });
      }
      return it ? it.id : null;
    } catch (e) { console.warn('[capsule] library', e); return null; }
  }
  async function create(title, note) {
    let c;
    try { c = whiteUnder(MC.exportCanvas()); } catch (e) { return null; }
    const st = MC.state, t = T.now();
    const cap = { id: rid(), created: t, due: nextYear(t), title: clean(title, 24) || '우리 네컷', note: clean(note, 100),
      cfg: portable(st.cfg), edition: st.edition || 'xmas', layout: st.cfg.layout, w: c.width, h: c.height, thumb: thumbURL(c, 360), libId: null, state: 'waiting' };
    cap.libId = await keepInLibrary(c);
    const lib = L();
    if (cap.libId && lib && typeof lib.update === 'function') { try { await lib.update(cap.libId, { capsule: { id: cap.id, due: cap.due } }); } catch (e) { /* optional */ } }
    store.items.unshift(cap);
    if (store.items.length > MAX) store.items.length = MAX;
    if (!save()) { store.items.shift(); toast('기기 저장 공간이 부족해서 타임캡슐을 담지 못했어요'); return null; }
    refreshUI();
    return cap;
  }
  function remove(id) { store.items = store.items.filter((x) => x.id !== id); if (store.redo && store.redo.id === id) store.redo = null; save(); refreshUI(); }

  /* ---------------- .ics ---------------- */
  const icsText = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  function fold(line) {               // RFC 5545: lines ≤ 75 octets, continuation lines start with a space
    const enc = new TextEncoder(); const out = []; let cur = '', n = 0;
    for (const ch of line) {
      const b = enc.encode(ch).length;
      if (n + b > (out.length ? 74 : 75)) { out.push(cur); cur = ''; n = 0; }
      cur += ch; n += b;
    }
    out.push(cur);
    return out.join('\r\n ');
  }
  function ics(id) {
    const c = get(id); if (!c) return null;
    const d = parseYmd(c.due), d2 = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    const day = (x) => x.getFullYear() + pad(x.getMonth() + 1) + pad(x.getDate());
    const stamp = new Date(T.now()).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const url = publicBase() + '?capsule=' + c.id;
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Moment Cut//Time Capsule//KO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      'BEGIN:VEVENT', 'UID:' + c.id + '@momentcut', 'DTSTAMP:' + stamp, 'DTSTART;VALUE=DATE:' + day(d), 'DTEND;VALUE=DATE:' + day(d2),
      'SUMMARY:' + icsText('⏳ Moment Cut 타임캡슐 · ' + c.title),
      'DESCRIPTION:' + icsText(dateKo(c.created) + '에 찍은 네컷이 열렸어요. 같은 프레임으로 다시 찍어서 작년 사진과 나란히 보세요.\n' + url + '\n(이 기기의 Moment Cut에서 열려요)'),
      'URL:' + url, 'TRANSP:TRANSPARENT',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsText('Moment Cut 타임캡슐이 열렸어요'), 'TRIGGER:PT10H', 'END:VALARM',
      'END:VEVENT', 'END:VCALENDAR'];
    return new Blob([lines.map(fold).join('\r\n') + '\r\n'], { type: 'text/calendar;charset=utf-8' });
  }
  async function saveIcs(id) {
    const b = ics(id); if (!b) return;
    const ok = await MC.saveBlob(b, 'momentcut-타임캡슐.ics');
    if (ok) toast('캘린더 파일을 만들었어요. 열어서 일정에 추가해 주세요');
  }

  /* ---------------- CSS ---------------- */
  const CSS = `
  .mcso-acts{display:flex;flex-wrap:wrap;gap:8px;grid-column:1/-1}
  .mcso-acts > button{min-height:44px;flex:1 1 150px}
  .mcso-acts > button.mctc-hot{border-color:var(--mc-gold);color:var(--mc-gold-hi,var(--mc-gold))}
  .modal-card.mctc-card{max-width:500px;text-align:left}
  .mctc-card h3{margin:0 0 6px;font-size:var(--mc-fs-lg,19px)}
  .mctc-card p{margin:0 0 10px}
  .mctc-date{font-family:var(--mc-font-display);font-style:italic;font-size:var(--mc-fs-xl,22px);color:var(--mc-gold-hi,var(--mc-gold));margin:4px 0 10px}
  .mctc-lbl{display:block;font-size:var(--mc-fs-sm,14px);color:var(--mc-muted);margin:10px 0 4px}
  .mctc-in{width:100%;box-sizing:border-box;min-height:44px;padding:10px 12px;border-radius:var(--mc-r-sm,10px);border:1px solid var(--mc-border);background:var(--mc-sunken,rgba(0,0,0,.2));color:var(--mc-text);font:inherit;resize:vertical}
  .mctc-acts{display:grid;gap:8px;margin-top:14px}
  .mctc-acts button{min-height:44px}
  .mctc-fine{color:var(--mc-faint);font-size:var(--mc-fs-xs,12px);line-height:1.55;margin-top:10px}
  .mctc-photo{display:flex;justify-content:center;margin:6px 0 12px}
  .mctc-photo img{max-width:100%;max-height:46vh;border-radius:4px;box-shadow:var(--mc-shadow-photo,0 6px 20px rgba(0,0,0,.35));background:#fff}
  .mctc-photo.locked img{filter:blur(14px) saturate(.6);opacity:.75}
  .mctc-cmp{display:flex;gap:10px;justify-content:center;align-items:flex-start;margin:8px 0 12px}
  .mctc-cmp figure{margin:0;flex:1 1 0;min-width:0;text-align:center}
  .mctc-cmp img,.mctc-cmp canvas{max-width:100%;max-height:44vh;border-radius:4px;box-shadow:var(--mc-shadow-photo,0 6px 20px rgba(0,0,0,.35));background:#fff}
  .mctc-cmp figcaption{color:var(--mc-muted);font-size:var(--mc-fs-sm,14px);margin-top:6px}
  .mctc-list{list-style:none;margin:8px 0 0;padding:0;display:grid;gap:8px}
  .mctc-list li{display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--mc-border);border-radius:var(--mc-r-sm,10px);background:var(--mc-surface)}
  .mctc-list img{width:44px;height:44px;object-fit:cover;border-radius:6px;flex:0 0 auto;background:#fff}
  .mctc-list li.locked img{filter:blur(4px)}
  .mctc-list span{flex:1 1 auto;min-width:0;font-size:var(--mc-fs-sm,14px);line-height:1.5}
  .mctc-list button{min-height:44px}
  .mctc-note{display:flex;gap:10px;align-items:center;padding:12px 14px;border-radius:var(--mc-r-md,12px);border:1px solid var(--mc-gold);background:var(--mc-sel-bg,rgba(242,193,78,.12));margin:0 0 12px}
  .mctc-note span{flex:1 1 auto}
  .mctc-note button{min-height:44px}
  `;
  function injectCSS() { if ($('#mctcCSS')) return; document.head.appendChild(h('style', { id: 'mctcCSS' }, CSS)); }

  /* ---------------- modal ---------------- */
  let modal = null;
  function closeModal() { if (!modal) return; const m = modal; modal = null; m.el.remove(); if (m.onClose) m.onClose(); try { m.last && m.last.focus && m.last.focus(); } catch (e) { /* ignore */ } }
  function openModal(title, kids, opts) {
    injectCSS(); closeModal();
    const last = document.activeElement;
    const x = h('button', { class: 'close', type: 'button', 'aria-label': '닫기', text: '×', onclick: closeModal });
    const cardEl = h('div', { class: 'modal-card mctc-card' }, x, h('h3', { id: 'mctcT', text: title }), kids);
    const el = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mctcT' }, cardEl);
    el.addEventListener('click', (e) => { if (e.target === el) closeModal(); });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closeModal(); }
      else if (e.key === 'Tab') {
        const f = [...el.querySelectorAll('button,input,textarea')].filter((b) => !b.disabled && !b.hidden);
        const k = f.indexOf(document.activeElement);
        if (e.shiftKey ? k <= 0 : k === f.length - 1) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
      }
    });
    modal = { el, last, onClose: opts && opts.onClose };
    document.body.appendChild(el);
    setTimeout(() => { try { (el.querySelector('input,textarea') || el.querySelector('.mctc-acts button') || x).focus(); } catch (e) { /* ignore */ } }, 30);
    return cardEl;
  }

  /* ---------------- editor: make a capsule / compare ---------------- */
  function actsRow() {
    const slot = $('#slotEdit'); if (!slot) return null;
    let row = $('#mcsoActs');
    if (!row) { row = h('div', { class: 'mcso-acts', id: 'mcsoActs', role: 'group', 'aria-label': '선물과 추억' }); slot.appendChild(row); }
    return row;
  }
  let btn = null;
  const redoActive = () => !!(store.redo && get(store.redo.id) && T.now() - store.redo.at < REDO_MS);
  function renderSlot() {
    const row = actsRow(); if (!row) return;
    const hide = eventOn() || GUEST || document.body.classList.contains('mc-framegen');
    if (!btn) btn = h('button', { class: 'secondary', type: 'button', id: 'mctcBtn' });
    if (hide) { btn.remove(); return; }
    const redo = redoActive();
    btn.className = 'secondary' + (redo ? ' mctc-hot' : '');
    btn.textContent = redo ? '⏳ 작년과 나란히 보기' : '⏳ 1년 뒤에 다시 찍기';
    btn.onclick = redo ? () => compare() : () => openMake();
    if (btn.parentNode !== row) row.insertBefore(btn, row.firstChild);
  }
  function openMake(prefill) {
    if (!ready()) { toast('사진을 다 고른 뒤에 담을 수 있어요'); return; }
    const due = nextYear(T.now());
    const title = h('input', { class: 'mctc-in', id: 'mctcTitle', maxlength: '24', placeholder: '예) 우리 가족 크리스마스', value: prefill && prefill.title ? prefill.title : '' });
    const note = h('textarea', { class: 'mctc-in', id: 'mctcNote', maxlength: '100', rows: '2', placeholder: '1년 뒤의 우리에게 한마디 (선택)' });
    const st = h('p', { class: 'mctc-fine', role: 'status' });
    const go = h('button', { class: 'primary', type: 'button', text: '⏳ 타임캡슐 담기' });
    const body = h('div', null,
      h('p', { text: '이 네컷을 담아 두고, 1년 뒤 같은 날 같은 프레임으로 다시 찍어요. 그날 작년 사진과 나란히 볼 수 있어요.' }),
      h('div', { class: 'mctc-date', text: dateKo(due) + '에 열려요' }),
      h('label', { class: 'mctc-lbl', for: 'mctcTitle', text: '이름' }), title,
      h('label', { class: 'mctc-lbl', for: 'mctcNote', text: '메모' }), note,
      h('div', { class: 'mctc-acts' }, go), st,
      h('p', { class: 'mctc-fine', text: '사진과 타임캡슐은 이 기기에만 보관돼요. 웹은 1년 뒤에 스스로 알림을 보낼 수 없어서, 캘린더 일정 파일로 알려 드려요. 그날 앱을 열면 홈과 갤러리에도 알림이 떠요.' }));
    openModal('⏳ 1년 뒤에 다시 찍기', body);
    go.addEventListener('click', async () => {
      go.disabled = true; st.textContent = '담는 중이에요…';
      const cap = await create(title.value, note.value);
      if (!cap) { go.disabled = false; st.textContent = '담지 못했어요. 다시 해 주세요.'; return; }
      done(cap);
    });
  }
  function done(cap) {
    const body = h('div', null,
      h('p', { text: '타임캡슐에 담았어요. 캘린더에 넣어 두면 그날 알림이 와요.' }),
      h('div', { class: 'mctc-date', text: dateKo(cap.due) }),
      h('div', { class: 'mctc-acts' },
        h('button', { class: 'primary', type: 'button', text: '📅 캘린더에 넣기 (.ics)', onclick: () => saveIcs(cap.id) }),
        h('button', { class: 'secondary', type: 'button', text: '닫기', onclick: closeModal })),
      h('p', { class: 'mctc-fine', text: '캘린더 일정의 링크는 이 기기에서 열어 주세요. 설정 > 타임캡슐에서 언제든 다시 받을 수 있어요.' }));
    openModal('담았어요 ⏳', body);
  }

  async function lastYearSrc(cap) {
    const lib = L();
    if (cap.libId && lib) { try { const r = await lib.get(cap.libId); if (r && r.blob) return { blob: r.blob, full: true }; } catch (e) { /* fall back */ } }
    return cap.thumb ? { url: cap.thumb, full: false } : null;
  }
  const loadImage = (src) => new Promise((res) => {
    if (!src) { res(null); return; }
    if (src.blob && typeof createImageBitmap === 'function') { createImageBitmap(src.blob).then(res, () => res(null)); return; }
    const im = new Image(); const u = src.blob ? URL.createObjectURL(src.blob) : src.url;
    const tm = setTimeout(() => res(null), 10000);
    im.onload = () => { clearTimeout(tm); res(im); }; im.onerror = () => { clearTimeout(tm); res(null); };
    im.src = u;
  });
  // One image: last year left, this year right (side by side for tall frames; stacked for wide ones).
  function combine(a, b, cap) {
    const wide = (a.width / a.height) > 1.25 && (b.width / b.height) > 1.25;
    const S = 1500, gap = 60, padX = 70, top = 170, bottom = 150;
    const sa = wide ? S / a.width : S / a.height, sb = wide ? S / b.width : S / b.height;
    const aw = a.width * sa, ah = a.height * sa, bw = b.width * sb, bh = b.height * sb;
    const W = Math.round(wide ? Math.max(aw, bw) + padX * 2 : aw + bw + gap + padX * 2);
    const Hh = Math.round(wide ? ah + bh + gap * 2 + top + bottom + 60 : Math.max(ah, bh) + top + bottom + 60);
    const c = document.createElement('canvas'); c.width = W; c.height = Hh;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 0, Hh); g.addColorStop(0, '#24224c'); g.addColorStop(1, '#141329');
    x.fillStyle = g; x.fillRect(0, 0, W, Hh);
    x.textAlign = 'center'; x.textBaseline = 'alphabetic'; x.fillStyle = '#f7f3ec';
    x.font = "italic 64px 'Playfair Display', Georgia, serif";
    x.fillText(cap.title || tt('우리 네컷'), W / 2, 105);
    x.fillStyle = '#b6bdd5'; x.font = "500 32px 'IBM Plex Sans KR', 'Apple SD Gothic Neo', sans-serif";
    const y0 = parseYmd(ymd(new Date(cap.created))), y1 = new Date(T.now());
    const la = y0 ? tt(y0.getFullYear() + '년') : tt('작년'), lb = tt(y1.getFullYear() + '년');
    const shadow = () => { x.shadowColor = 'rgba(0,0,0,.45)'; x.shadowBlur = 30; x.shadowOffsetY = 10; };
    const noShadow = () => { x.shadowColor = 'transparent'; x.shadowBlur = 0; x.shadowOffsetY = 0; };
    if (wide) {
      const ax = (W - aw) / 2, ay = top, bx = (W - bw) / 2, by = top + ah + gap + 40;
      shadow(); x.drawImage(a, ax, ay, aw, ah); x.drawImage(b, bx, by, bw, bh); noShadow();
      x.fillStyle = '#b6bdd5'; x.fillText(la + ' · ' + tt(dateKo(cap.created)), W / 2, ay + ah + 44); x.fillText(lb + ' · ' + tt(dateKo(ymd(y1))), W / 2, by + bh + 44);
    } else {
      const ax = padX, bx = padX + aw + gap, ay = top + (Math.max(ah, bh) - ah) / 2, by = top + (Math.max(ah, bh) - bh) / 2;
      shadow(); x.drawImage(a, ax, ay, aw, ah); x.drawImage(b, bx, by, bw, bh); noShadow();
      const ly = top + Math.max(ah, bh) + 54;
      x.fillStyle = '#b6bdd5'; x.fillText(la, ax + aw / 2, ly); x.fillText(lb, bx + bw / 2, ly);
    }
    x.fillStyle = '#f2c14e'; x.font = "italic 34px 'Playfair Display', Georgia, serif";
    x.fillText(tt('Moment Cut · 1년 뒤의 우리'), W / 2, Hh - 60);
    return c;
  }
  async function compare(id) {
    const cap = get(id || (store.redo && store.redo.id));
    if (!cap) { toast('타임캡슐을 찾지 못했어요'); return; }
    if (!ready()) { toast('사진을 다 고른 뒤에 볼 수 있어요'); return; }
    let now;
    try { now = whiteUnder(MC.exportCanvas()); } catch (e) { toast('사진을 만들지 못했어요'); return; }
    const src = await lastYearSrc(cap);
    const before = await loadImage(src);
    if (!before) { toast('작년 사진을 이 기기에서 찾지 못했어요'); return; }
    const prevA = h('img', { alt: dateKo(cap.created) + '에 찍은 네컷' });
    if (src.blob) prevA.src = URL.createObjectURL(src.blob); else prevA.src = src.url;
    const prevB = document.createElement('canvas');
    try { const k = Math.min(1, 520 / now.width); prevB.width = Math.round(now.width * k); prevB.height = Math.round(now.height * k); prevB.getContext('2d').drawImage(now, 0, 0, prevB.width, prevB.height); } catch (e) { /* ignore */ }
    prevB.setAttribute('role', 'img'); prevB.setAttribute('aria-label', '오늘 찍은 네컷');
    const st = h('p', { class: 'mctc-fine', role: 'status', text: src.full ? '' : '작년 사진은 갤러리에서 지워져서 작은 미리 보기로 넣어요.' });
    const saveBtn = h('button', { class: 'primary', type: 'button', text: '💾 나란히 저장' });
    const again = h('button', { class: 'secondary', type: 'button', text: '⏳ 또 1년 뒤에 담기' });
    const body = h('div', null,
      cap.note ? h('p', { text: '작년의 메모: “' + cap.note + '”' }) : null,
      h('div', { class: 'mctc-cmp' }, h('figure', null, prevA, h('figcaption', { text: dateKo(cap.created) })), h('figure', null, prevB, h('figcaption', { text: '오늘' }))),
      h('div', { class: 'mctc-acts' }, saveBtn, again), st);
    openModal(cap.title + ' · 1년 전과 오늘', body, { onClose: () => { if (src.blob) { try { URL.revokeObjectURL(prevA.src); } catch (e) { /* ignore */ } } } });
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      try {
        const c = combine(before, now, cap);
        const blob = await toBlob(c, 'image/jpeg', 0.92);
        if (!blob) throw new Error('blob');
        const okSave = await MC.saveBlob(blob, 'momentcut-1년전과오늘.jpg');
        if (okSave) toast(MC.IS_TOUCH ? '공유 창에서 이미지 저장을 누르면 사진첩에 들어가요' : '나란히 저장했어요');
        const lib = L();
        let cmpId = null;
        if (lib && !cap.cmpLibId) { try { const it = await lib.add(blob, { w: c.width, h: c.height, layout: 'compare', edition: MC.state.edition, via: 'capsule' }); cmpId = it && it.id; } catch (e) { /* optional */ } }
        cap.state = 'done'; cap.doneAt = T.now(); if (cmpId) cap.cmpLibId = cmpId;
        if (store.redo && store.redo.id === cap.id) store.redo = null;
        save(); refreshUI(); renderSlot();
        cap.redoLibId = await keepInLibrary(now);
        save();
      } catch (e) { st.textContent = '저장하지 못했어요.'; }
      finally { saveBtn.disabled = false; }
    });
    again.addEventListener('click', () => { closeModal(); openMake({ title: cap.title }); });
  }

  /* ---------------- view / redo ---------------- */
  async function view(id) {
    const cap = get(id);
    if (!cap) { toast('이 기기에는 그 타임캡슐이 없어요. 타임캡슐을 만든 기기에서 열어 주세요.'); return; }
    const left = daysLeft(cap.due), open = left <= 0;
    const src = open ? await lastYearSrc(cap) : (cap.thumb ? { url: cap.thumb } : null);
    const img = h('img', { alt: open ? dateKo(cap.created) + '에 찍은 네컷' : '아직 열리지 않은 타임캡슐' });
    if (src) img.src = src.blob ? URL.createObjectURL(src.blob) : src.url;
    const acts = h('div', { class: 'mctc-acts' });
    if (open && cap.state !== 'done') acts.appendChild(h('button', { class: 'primary', type: 'button', text: '📸 같은 프레임으로 다시 찍기', onclick: () => { closeModal(); redo(cap.id); } }));
    if (cap.state === 'done') acts.appendChild(h('button', { class: 'secondary', type: 'button', text: '📸 한 번 더 찍기', onclick: () => { closeModal(); redo(cap.id); } }));
    if (!open) acts.appendChild(h('button', { class: 'primary', type: 'button', text: '📅 캘린더에 넣기 (.ics)', onclick: () => saveIcs(cap.id) }));
    acts.appendChild(h('button', { class: 'secondary', type: 'button', text: '타임캡슐 지우기', onclick: () => {
      if (!window.confirm('타임캡슐을 지울까요? 갤러리의 사진은 그대로 남아요.')) return;
      remove(cap.id); closeModal(); toast('지웠어요');
    } }));
    const body = h('div', null,
      h('div', { class: 'mctc-date', text: open ? (cap.state === 'done' ? '다시 찍었어요 ✓' : '열렸어요!') : `D-${left} · ${dateKo(cap.due)}에 열려요` }),
      h('div', { class: 'mctc-photo' + (open ? '' : ' locked') }, img),
      open && cap.note ? h('p', { text: '“' + cap.note + '”' }) : null,
      h('p', { class: 'mctc-fine', text: dateKo(cap.created) + '에 담았어요.' + (open ? '' : ' 그날까지는 흐리게 보여요.') }),
      acts);
    openModal('⏳ ' + cap.title, body, { onClose: () => { if (src && src.blob) { try { URL.revokeObjectURL(img.src); } catch (e) { /* ignore */ } } } });
  }
  function redo(id) {
    const cap = get(id); if (!cap) return;
    try {
      if (cap.edition && MC.state.edition !== cap.edition && typeof MC.setEdition === 'function') MC.setEdition(cap.edition);
      MC.state.cfg = Object.assign({}, MC.state.cfg, cap.cfg);
      try { MC.render(); } catch (e) { /* editor canvas may not exist yet */ }
      store.redo = { id: cap.id, at: T.now() }; save();
      MC.goFrame();
      toast('작년 프레임을 골라 뒀어요. 촬영을 시작해 주세요');
    } catch (e) { console.warn('[capsule] redo', e); toast('프레임을 열지 못했어요'); }
  }
  function openDue() {
    const d = dueList();
    if (d.length === 1) { view(d[0].id); return; }
    openList();
  }
  function openList() {
    if (!store.items.length) { openModal('⏳ 타임캡슐', h('p', { text: '아직 담은 타임캡슐이 없어요. 편집 화면에서 “1년 뒤에 다시 찍기”를 눌러 담아요.' })); return; }
    openModal('⏳ 타임캡슐', listNode(true));
  }
  function listNode(inModal) {
    const ul = h('ul', { class: 'mctc-list' });
    store.items.forEach((c) => {
      const left = daysLeft(c.due), open = left <= 0;
      ul.appendChild(h('li', { class: open ? '' : 'locked' }, c.thumb ? h('img', { src: c.thumb, alt: '' }) : h('span', { 'aria-hidden': 'true', text: '⏳' }),
        h('span', null, h('b', { text: c.title }), document.createElement('br'), c.state === 'done' ? '다시 찍었어요 ✓' : open ? '열렸어요! 다시 찍어 봐요' : `D-${left} · ${dateKo(c.due)}`),
        h('button', { class: 'secondary', type: 'button', text: '보기', 'aria-label': c.title + ' 보기', onclick: () => { if (inModal) closeModal(); view(c.id); } })));
    });
    return ul;
  }

  /* ---------------- banners: home card, 갤러리 note, 설정 page ---------------- */
  let homeCard = null, setNode = null;
  function refreshUI() {
    const d = dueList();
    if (homeCard) {
      try {
        homeCard.update({ title: d.length > 1 ? `타임캡슐 ${d.length}개가 열렸어요` : '타임캡슐이 열렸어요',
          desc: d.length ? `1년 전 오늘 찍은 “${d[0].title}” — 같은 프레임으로 다시 찍어 봐요` : '', when: () => dueList().length > 0 });
      } catch (e) { /* ignore */ }
    }
    galleryNote();
    if (setNode) drawSettings();
    try { if (MC.shell && MC.shell.update) MC.shell.update(); } catch (e) { /* ignore */ }
  }
  function galleryNote() {
    const sec = $('#s-library'); if (!sec) return;
    let n = $('#mctcLibNote', sec);
    const d = dueList();
    if (!d.length || eventOn()) { if (n) n.remove(); return; }
    injectCSS();
    if (!n) {
      n = h('div', { class: 'mctc-note', id: 'mctcLibNote', role: 'note' });
      const at = $('#mcsLibTools', sec) || $('#mcsLibGrid', sec);
      if (at && at.parentNode) at.parentNode.insertBefore(n, at); else (sec.firstElementChild || sec).appendChild(n);
    }
    n.textContent = '';
    n.append(h('span', { 'aria-hidden': 'true', text: '⏳' }), h('span', { text: d.length > 1 ? `타임캡슐 ${d.length}개가 열렸어요.` : `1년 전 오늘 담은 “${d[0].title}”이 열렸어요.` }),
      h('button', { class: 'secondary', type: 'button', text: '열어 보기', onclick: openDue }));
  }
  function drawSettings() {
    setNode.textContent = '';
    setNode.append(h('p', { text: '편집 화면의 “⏳ 1년 뒤에 다시 찍기”로 담은 네컷이에요. 1년 뒤 같은 날 열려요. 이 기기에만 보관돼요.' }));
    if (!store.items.length) { setNode.append(h('p', { class: 'mcs-calm', text: '아직 담은 타임캡슐이 없어요.' })); return; }
    setNode.append(listNode(false));
  }
  function buildSettings() {
    if (!MC.shell || typeof MC.shell.addSettingsSection !== 'function' || setNode) return;
    setNode = h('div');
    drawSettings();
    try { MC.shell.addSettingsSection('타임캡슐', setNode, { group: 'photo', icon: 'save', order: 16 }); } catch (e) { setNode = null; }
  }

  /* ---------------- wiring ---------------- */
  MC.hooks.route.push((q) => {
    const id = q.get('capsule');
    if (id == null) return false;
    try { const u = new URLSearchParams(location.search); u.delete('capsule'); const s = u.toString(); history.replaceState(history.state, '', location.pathname + (s ? '?' + s : '') + location.hash); } catch (e) { /* ignore */ }
    setTimeout(() => {
      try { if (MC.shell && MC.shell.go) MC.shell.go('shoot'); else MC.show('s-intro'); } catch (e) { /* ignore */ }
      if (get(String(id))) view(String(id)); else toast('이 기기에는 그 타임캡슐이 없어요. 타임캡슐을 만든 기기에서 열어 주세요');
    }, 0);
    return true;
  });
  MC.hooks.onShow.push((id) => {
    if (id === 's-edit') renderSlot();
    if (id === 's-library') galleryNote();
    if (id === 's-settings' && setNode) drawSettings();
    if (modal && id !== 's-edit' && id !== 's-intro' && id !== 's-library' && id !== 's-settings') closeModal();
  });
  MC.hooks.onEditor.push(() => { injectCSS(); renderSlot(); });
  MC.onReady(() => {
    injectCSS();
    renderSlot();
    buildSettings();
    const sh = MC.shell;
    if (sh && typeof sh.addHomeCard === 'function') {
      try { homeCard = sh.addHomeCard({ id: 'capsule', tab: 'home', icon: '⏳', title: '타임캡슐이 열렸어요', desc: '', order: 3, when: () => dueList().length > 0, onClick: openDue }); }
      catch (e) { console.warn('[capsule] home card', e); }
    }
    // a capsule can open while the app stays open (past midnight)
    setInterval(() => { if (!document.hidden) refreshUI(); }, 10 * 60000);
    try { document.addEventListener('visibilitychange', () => { if (!document.hidden) { load(); refreshUI(); } }); } catch (e) { /* ignore */ }
    refreshUI();
  });

  MC.capsule = {
    open: openList, list: () => store.items.slice(), due: dueList, view, redo, compare, ics,
    _t: { T, nextYear, daysLeft, today, create, combine, fold, icsText, get store() { return store; }, load, save, closeModal, get modal() { return modal; }, refreshUI, keepInLibrary }
  };
})();

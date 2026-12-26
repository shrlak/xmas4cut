// Moment Cut · app shell: bottom tab bar (촬영 · 프레임 · 갤러리 · 함께 · 설정) and the screens behind it.
//   촬영   the existing flow (s-intro → s-frame → s-cam → s-select → s-edit); returns to where you left off.
//          The home (s-intro) stays clean: hero, one 📸 start button and one quiet edition line (에디션 바꾸기).
//   프레임 s-frametab with js/frametab.js's MC.frameTab.mount(container) when that module is loaded (kept mounted);
//          otherwise the frame generator: the editor (s-edit) with sample photos and studio.js's 만들기 / 내 프레임 tabs
//          (body.mc-framegen; the real shots, selection and stickers are put back when you leave)
//   갤러리 s-library: finished 4-cuts kept on this device by js/library.js, per account
//   함께   s-together: 친구와 (멀리 있는 친구와 같이 찍기) · 행사 (손님 폰으로 찍기, 행사 모드, 행사 맞춤, 행사 앨범) · 더 즐기기.
//          Modules add their entries with MC.shell.addHomeCard({..., tab:'together', group:'friends'|'event'|'more'}).
//   설정   s-settings: a grouped list (iOS-settings style). Each row opens a page (phones: pushed page with ‹ 설정;
//          ≥ 901px: list on the left, page on the right). Pages: 촬영 (timer, filter, mirror, guide, countdown sound,
//          default layout/theme + MC.shell.addShootOption cards: 움직이는 네컷, 포즈 가이드), 에디션 (row action), 계정,
//          저장, 사진 속 메시지, 소리, 데이터, 앱, 정보, and one page per MC.shell.addSettingsSection title.
//          Every 촬영 control drives the camera screen's own control (#timerSeg, #camFilterSeg, #mirrorChk, …), so both
//          stay in sync and the core keeps saving them. The camera panel gets a small "⚙︎ 촬영 옵션" link to that page.
// The bar is hidden on s-edition / s-receive, on guest routes (?get, ?join, 같이 찍기 손님), while shooting or counting
// down, on the camera screen during a 같이 찍기 session or on wide screens, and whenever 행사 모드 is on (guests must not
// reach settings or the gallery).
// API: MC.shell = { go(tab, {pane}), update(), tab(), openSettings(pane, {back}), addSettingsSection(title, node, {group, icon}) → section,
//                   addShootOption(title, node) → card (설정 > 촬영), saveFormat(), setSaveFormat(f),
//                   addHomeCard({id, icon, title, desc, onClick, order, badge, label, when, showInEvent, showForGuest, className,
//                                tab:'together'|'settings'|'home' (default 'together'), group}) → handle {id, el, update(patch), remove()},
//                   removeHomeCard(id), homeCards() }
//      go('options') is kept as an alias of go('settings', {pane:'shoot'}).
(() => {
  'use strict';
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const LS = 'momentcut:shell';
  const SHOOT_SCREENS = ['s-intro', 's-frame', 's-cam', 's-select', 's-edit', 's-gallery'];
  const SHELL_SCREENS = { 's-library': 'gallery', 's-together': 'together', 's-settings': 'settings', 's-frametab': 'frame', 's-frames': 'frame' };
  const STUDIO_KEYS = ['logo', 'overlay', 'bgFx', 'texts', 'frameStickers', 'slotRadius', 'slotGap', 'slotMargin', 'slotBorder', 'slotShadow'];
  const q = (() => { try { return new URLSearchParams(location.search); } catch (e) { return new URLSearchParams(''); } })();
  const GUEST_ROUTE = q.has('get') || q.has('join');

  /* ---------------- helpers ---------------- */
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  function add(p, ...kids) { for (const c of kids.flat()) if (c != null && c !== false) p.append(c); return p; }
  function h(tag, props, ...kids) {
    const e = document.createElement(tag);
    if (props) for (const k in props) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k === 'html') e.innerHTML = v;            // only for our own static SVG strings
      else if (k === 'hidden') e.hidden = true;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat()) if (c != null && c !== false) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    return e;
  }
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* ignore */ } };
  const loadPrefs = () => { try { return JSON.parse(localStorage.getItem(LS) || '{}') || {}; } catch (e) { return {}; } };
  let prefs = Object.assign({ saveFmt: 'png' }, loadPrefs());
  const savePrefs = () => { try { localStorage.setItem(LS, JSON.stringify(prefs)); } catch (e) { /* ignore */ } };
  const onScreen = (id) => { try { return MC.onScreen(id); } catch (e) { return false; } };
  const curScreen = () => { const s = $('main > .screen.active') || $('.screen.active'); return s ? s.id : ''; };
  const edName = (ed) => (typeof MC.edName === 'function' ? MC.edName(ed) : ed === 'ny' ? '🪁 설날' : '🎄 크리스마스');
  const fmtBytes = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + 'GB' : n >= 1e6 ? Math.round(n / 1e6) + 'MB' : Math.max(1, Math.round(n / 1e3)) + 'KB');
  const reduceMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
  function focusHeading(sec) { const hd = sec && sec.querySelector('h2'); if (hd) { hd.tabIndex = -1; try { hd.focus({ preventScroll: true }); } catch (e) { /* ignore */ } } }

  // Small accessible confirm dialog (Esc / backdrop = cancel).
  function confirmBox(title, text, okLabel, danger) {
    return new Promise((res) => {
      const last = document.activeElement;
      const ok = h('button', { class: 'primary' + (danger ? ' mcs-danger-btn' : ''), type: 'button', text: okLabel || '확인' });
      const no = h('button', { class: 'secondary', type: 'button', text: '취소' });
      const card = h('div', { class: 'modal-card', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'mcsCfT', 'aria-describedby': 'mcsCfD' },
        h('h2', { id: 'mcsCfT', text: title }), h('p', { id: 'mcsCfD', text: text }), h('div', { class: 'mcs-row' }, no, ok));
      const wrap = h('div', { class: 'modal mcs-confirm' }, card);
      const done = (v) => { wrap.remove(); try { last && last.focus && last.focus(); } catch (e) { /* ignore */ } res(v); };
      ok.onclick = () => done(true); no.onclick = () => done(false);
      wrap.addEventListener('click', (e) => { if (e.target === wrap) done(false); });
      wrap.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); done(false); }
        if (e.key === 'Tab') { const f = [no, ok]; const i = f.indexOf(document.activeElement); e.preventDefault(); f[(i + (e.shiftKey ? -1 : 1) + 2) % 2].focus(); }
      });
      document.body.appendChild(wrap);
      setTimeout(() => { try { no.focus(); } catch (e) { /* ignore */ } }, 20);
    });
  }

  /* ---------------- icons (stroke, currentColor) ---------------- */
  const svg = (d) => `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const ICONS = {
    shoot: svg('<path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.6l1.3-2h5.2l1.3 2h1.6A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5z"/><circle cx="12" cy="12.5" r="3.6"/>'),
    frame: svg('<rect x="7" y="2.8" width="10" height="18.4" rx="1.6"/><path d="M9 5.2h6v3.4H9zM9 10.4h6v3.4H9zM9 15.6h6"/><path d="M19.5 4.5l1 1M21 2.8v2.4M19.8 3.9h2.4" stroke-width="1.5"/>'),
    gallery: svg('<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>'),
    options: svg('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/><path d="M4 12h5M13 12h7"/><circle cx="11" cy="12" r="2" />'),
    settings: svg('<circle cx="12" cy="12" r="3.2"/><path d="M19.4 13.5a7.7 7.7 0 0 0 0-3l2-1.5-2-3.4-2.3.9a7.6 7.6 0 0 0-2.6-1.5L14 2.6h-4l-.5 2.4a7.6 7.6 0 0 0-2.6 1.5l-2.3-.9-2 3.4 2 1.5a7.7 7.7 0 0 0 0 3l-2 1.5 2 3.4 2.3-.9a7.6 7.6 0 0 0 2.6 1.5l.5 2.4h4l.5-2.4a7.6 7.6 0 0 0 2.6-1.5l2.3.9 2-3.4z"/>')
  };
  ICONS.together = svg('<circle cx="8.5" cy="8" r="3"/><circle cx="16.5" cy="9" r="2.5"/><path d="M3 19.5c.4-3.3 2.6-5.3 5.5-5.3s5.1 2 5.5 5.3"/><path d="M14.2 14.6c.7-.3 1.5-.5 2.3-.5 2.4 0 4.2 1.7 4.5 4.6"/>');
  ICONS.chev = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>';
  ICONS.back = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>';
  const TABS = [
    { id: 'shoot', label: '촬영' }, { id: 'frame', label: '프레임' }, { id: 'gallery', label: '갤러리' },
    { id: 'together', label: '함께' }, { id: 'settings', label: '설정' }
  ];

  /* ---------------- CSS ---------------- */
  const CSS = `
  :root{--mc-tabbar-h:64px}
  .mc-tabbar{position:fixed;left:0;right:0;bottom:0;z-index:15;display:flex;justify-content:space-around;align-items:stretch;gap:2px;
    padding:6px max(6px,env(safe-area-inset-right,0px)) calc(6px + env(safe-area-inset-bottom,0px)) max(6px,env(safe-area-inset-left,0px));
    background:rgba(9,13,36,.9);-webkit-backdrop-filter:blur(16px) saturate(1.2);backdrop-filter:blur(16px) saturate(1.2);border-top:1px solid var(--mc-border)}
  .mc-tabbar[hidden]{display:none}
  .mc-tabbar button{flex:1 1 0;min-width:0;max-width:128px;min-height:52px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;
    background:none;border:0;border-radius:var(--mc-r-md);color:var(--mc-muted);font:inherit;font-size:11.5px;font-weight:500;line-height:1.2;cursor:pointer;padding:4px 2px;
    transition:color .15s,background .15s;-webkit-tap-highlight-color:transparent}
  .mc-tabbar button span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
  .mc-tabbar button svg{width:24px;height:24px;padding:2px 12px;box-sizing:content-box;border-radius:var(--mc-r-pill);transition:background .15s}
  .mc-tabbar button:hover{color:var(--mc-text)}
  .mc-tabbar button[aria-current="page"]{color:var(--mc-gold)}
  .mc-tabbar button[aria-current="page"] svg{background:var(--mc-sel-bg)}
  .mc-tabbar button:focus-visible{outline:2px solid var(--mc-focus);outline-offset:-2px}
  @media (min-width:901px){
    .mc-tabbar{left:50%;right:auto;transform:translateX(-50%);bottom:calc(14px + env(safe-area-inset-bottom,0px));width:min(600px,calc(100vw - 32px));
      padding:5px 8px;border:1px solid var(--mc-border-strong);border-radius:var(--mc-r-pill);box-shadow:var(--mc-shadow-2)}
    .mc-tabbar button{flex-direction:row;gap:7px;min-height:46px;border-radius:var(--mc-r-pill);font-size:var(--mc-fs-sm)}
    .mc-tabbar button svg{width:20px;height:20px;padding:0;background:none!important}
    .mc-tabbar button[aria-current="page"]{background:var(--mc-sel-bg)}
  }
  @media (min-width:701px){
    body.mc-tabs .panel{max-height:calc(100vh - 110px - var(--mc-tabbar-h) - 24px - env(safe-area-inset-bottom,0px))}
    body.mc-tabs .frame-pick .side{max-height:calc(100vh - 120px - var(--mc-tabbar-h) - 24px - env(safe-area-inset-bottom,0px))}
  }
  body.mc-tabs main{padding-bottom:calc(var(--mc-tabbar-h) + 30px + env(safe-area-inset-bottom,0px))}
  body.mc-tabs .toast{bottom:calc(var(--mc-tabbar-h) + 22px + env(safe-area-inset-bottom,0px))}
  body.mc-tabs .mcn-bar{bottom:calc(var(--mc-tabbar-h) + 18px + env(safe-area-inset-bottom,0px))}
  @media (max-width:700px){
    body.mc-tabs #shootBtn,body.mc-tabs #goShootBtn{bottom:calc(var(--mc-tabbar-h) + 10px + env(safe-area-inset-bottom,0px))}
    body.mc-tabs #mcsSetBtn{display:none}
  }
  @media (max-width:420px){
    body.mc-tabs .hdr-btns #edBtn,body.mc-tabs .hdr-btns #fsBtn{width:44px;min-width:44px;padding:0;font-size:0;overflow:hidden}
    body.mc-tabs .hdr-btns #edBtn::before{content:'🏠';font-size:18px}
    body.mc-tabs .hdr-btns #fsBtn::before{content:'⛶';font-size:18px}
    body.mc-tabs .mca-chip .mca-nm{display:none}
    body.mc-tabs .mca-chip{padding:6px 8px}
  }
  #mcsSetBtn{width:44px!important;min-width:44px;padding:0;font-size:18px}
  body:not(.mc-tabs) #mcsSetBtn,body.mc-event #mcsSetBtn{display:none}

  /* shared shell screens */
  .mcs{max-width:980px;margin:0 auto;padding:4px 2px 8px}
  .mcs-head{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:6px 0 16px}
  .mcs-head h2{font-family:var(--mc-font-display);font-size:var(--mc-fs-2xl);margin:0;line-height:1.25}
  .mcs-head h2:focus{outline:none}
  .mcs-head p{margin:4px 0 0;color:var(--mc-muted);font-size:var(--mc-fs-sm)}
  .mcs-card{background:var(--mc-surface);border:1px solid var(--mc-border);border-radius:var(--mc-r-lg);padding:18px;margin-bottom:14px;box-shadow:var(--mc-shadow-1)}
  .mcs-card > h3{margin:0 0 10px;font-size:var(--mc-fs-xs);font-weight:600;letter-spacing:.08em;color:var(--mc-gold)}
  .mcs-card p{margin:0 0 10px;color:var(--mc-muted);font-size:var(--mc-fs-sm);line-height:1.6}
  .mcs-card p.mcs-calm{color:var(--mc-text);font-size:var(--mc-fs-md)}
  .mcs-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  .mcs-row > .secondary,.mcs-row > .primary{flex:1 1 auto;min-width:140px}
  .mcs-grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
  .mcs-grid2 > .mcs-card{margin-bottom:0}
  .mcs-kv{display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid var(--mc-border);font-size:var(--mc-fs-sm)}
  .mcs-kv:last-child{border-bottom:0}
  .mcs-kv b{font-weight:600}
  .mcs-links{display:flex;flex-wrap:wrap;gap:4px 16px;margin-top:8px}
  .mcs-links a{display:inline-flex;align-items:center;min-height:44px;font-size:var(--mc-fs-sm)}
  .mcs-danger-btn{background:#c8202f!important;border-color:#c8202f!important;color:#fff!important}
  .mcs-linkdanger{color:var(--mc-danger)!important}
  .mcs-status{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:var(--mc-r-pill);border:1px solid var(--mc-border);font-size:var(--mc-fs-xs);color:var(--mc-muted)}
  .mcs-status.on{border-color:var(--mc-gold);color:var(--mc-gold)}
  .mcs-me{display:flex;align-items:center;gap:12px;margin-bottom:12px}
  .mcs-me .mca-av{flex:none;width:44px;height:44px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:var(--mc-surface-2)}
  .mcs-me .mca-av svg{width:22px;height:22px}
  .mcs-me .mca-av.p-apple{background:#000;color:#fff}.mcs-me .mca-av.p-google{background:#fff}.mcs-me .mca-av.p-kakao{background:#FEE500}
  .mcs-me b{display:block;font-size:var(--mc-fs-lg);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .mcs-me small{color:var(--mc-muted);font-size:var(--mc-fs-xs)}
  .mcs-login{display:flex;flex-direction:column;gap:10px;max-width:420px}
  .mcs-confirm{z-index:220}
  .mcs-confirm .modal-card{max-width:400px}
  .mcs-confirm .mcs-row{justify-content:center;margin-top:6px}
  @media (max-width:700px){.mcs-grid2{grid-template-columns:1fr}.mcs-head h2{font-size:24px}.mcs-card{padding:16px 14px}}

  /* 촬영 옵션 */
  .mcs-opts{display:grid;grid-template-columns:minmax(200px,300px) minmax(0,1fr);gap:22px;align-items:start}
  .mcs-opts .mcs-prev{position:sticky;top:12px;text-align:center}
  .mcs-opts .mcs-prev canvas{max-width:100%;max-height:min(62vh,560px);width:auto;height:auto;border-radius:6px;box-shadow:var(--mc-shadow-photo)}
  .mcs-opts .mcs-prev .small{margin-top:10px}
  .mcs-opts .seg{margin-bottom:0}
  .mcs-opts .tiles{grid-template-columns:repeat(4,minmax(0,1fr))}
  @media (max-width:900px){.mcs-opts{grid-template-columns:1fr}.mcs-opts .mcs-prev{position:static}.mcs-opts .mcs-prev canvas{max-height:300px}.mcs-opts .tiles{grid-template-columns:repeat(3,minmax(0,1fr))}}

  /* 갤러리 */
  .mcs-note{display:flex;gap:10px;align-items:flex-start;background:var(--mc-sunken);border:1px solid var(--mc-border);border-radius:var(--mc-r-md);padding:12px 14px;margin-bottom:14px;font-size:var(--mc-fs-sm);color:var(--mc-muted);line-height:1.6}
  .mcs-note b{color:var(--mc-text);font-weight:600}
  .mcs-tools{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px}
  .mcs-tools .secondary{min-height:44px}
  .mcs-tools .mcs-selcount{margin-right:auto;font-weight:600}
  .mcs-lib{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px}
  .mcs-lib button{position:relative;display:flex;align-items:center;justify-content:center;aspect-ratio:3/4;padding:8px;background:var(--mc-surface);border:2px solid transparent;border-radius:var(--mc-r-md);cursor:pointer;overflow:hidden;transition:border-color .15s,background .15s}
  .mcs-lib button:hover{background:var(--mc-surface-hover)}
  .mcs-lib img{max-width:100%;max-height:100%;object-fit:contain;border-radius:4px;box-shadow:0 4px 14px rgba(0,0,0,.4)}
  .mcs-lib .ck{position:absolute;top:8px;right:8px;width:26px;height:26px;border-radius:50%;border:2px solid #fff;background:rgba(0,0,0,.35);display:none;align-items:center;justify-content:center;color:#2a1d00;font-size:15px;font-weight:700}
  .mcs-lib.selecting .ck{display:flex}
  .mcs-lib button[aria-pressed="true"]{border-color:var(--mc-gold);background:var(--mc-sel-bg)}
  .mcs-lib button[aria-pressed="true"] .ck{background:var(--mc-gold);border-color:var(--mc-gold)}
  .mcs-empty{text-align:center;padding:40px 16px;color:var(--mc-muted)}
  .mcs-empty .primary{margin-top:14px}
  @media (max-width:700px){.mcs-lib{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.mcs-lib button{padding:5px}}
  @media (max-width:380px){.mcs-lib{grid-template-columns:repeat(2,minmax(0,1fr))}}
  .mcs-view{z-index:215;flex-direction:column;padding:max(14px,env(safe-area-inset-top,0px)) 14px max(14px,env(safe-area-inset-bottom,0px))}
  .mcs-view .mcs-vimg{flex:1 1 auto;min-height:0;display:flex;align-items:center;justify-content:center;width:100%}
  .mcs-view img{max-width:min(100%,900px);max-height:100%;object-fit:contain;border-radius:6px;box-shadow:var(--mc-shadow-photo)}
  .mcs-view .mcs-vbar{flex:none;display:flex;gap:8px;flex-wrap:wrap;justify-content:center;align-items:center;margin-top:12px;max-width:720px}
  .mcs-view .mcs-vbar .secondary,.mcs-view .mcs-vbar .primary{min-height:48px;min-width:96px}
  .mcs-view .mcs-vdate{width:100%;text-align:center;color:var(--mc-muted);font-size:var(--mc-fs-sm)}
  .mcs-view .mcs-nav{position:absolute;top:50%;transform:translateY(-50%);width:48px;height:48px;border-radius:50%;border:1px solid var(--mc-border-strong);background:rgba(6,10,28,.6);color:#fff;font-size:22px;cursor:pointer}
  .mcs-view .mcs-nav.prev{left:12px}.mcs-view .mcs-nav.next{right:12px}
  .mcs-view .mcs-x{position:absolute;top:max(10px,env(safe-area-inset-top,0px));right:12px;width:48px;height:48px;border-radius:50%;border:0;background:rgba(6,10,28,.6);color:#fff;font-size:24px;cursor:pointer}

  /* 프레임 (frame generator = editor with sample photos) */
  .mcs-fghead{display:none}
  body.mc-framegen .mcs-fghead{display:block;padding:14px 18px 0}
  .mcs-fghead h2{font-family:var(--mc-font-display);font-size:var(--mc-fs-xl);margin:0}
  .mcs-fghead p{margin:4px 0 10px;color:var(--mc-muted);font-size:var(--mc-fs-sm)}
  .mcs-fgbar{display:none}
  body.mc-framegen .mcs-fgbar{display:flex;grid-column:1/-1;gap:8px;flex-wrap:wrap}
  .mcs-fgbar .primary{flex:1 1 100%}
  .mcs-fgbar .secondary{flex:1 1 140px}
  body.mc-framegen #s-edit .bottom > :not(.mcs-fgbar):not(#slotEdit){display:none!important}
  body.mc-framegen #s-edit #slotEdit{display:none!important}
  body.mc-framegen #tabs button[data-t="photo"]{display:none}
  body.mc-framegen .canvas-tip{display:none}

  /* 홈 (s-intro): one quiet edition line under the start button; #slotIntro only for tab:'home' cards and banners */
  body.mc-tabs #s-intro .intro > p{display:none}
  .mcs-edline{display:flex;align-items:center;justify-content:center;gap:2px 6px;flex-wrap:wrap;margin:16px auto 0;color:var(--mc-muted);font-size:var(--mc-fs-sm);line-height:1.4}
  .mcs-edline[hidden]{display:none}
  .mcs-edline .linkbtn{min-height:44px;padding:6px 10px}
  #slotIntro > button.mcs-hcard{display:grid;grid-template-columns:44px minmax(0,1fr);align-items:start;column-gap:12px;row-gap:0}
  #slotIntro > button.mcs-hcard[hidden],#slotIntro > [hidden]{display:none}
  .mcs-hico{flex:none;width:44px;height:44px;box-sizing:border-box;display:flex;align-items:center;justify-content:center;border-radius:12px;
    background:var(--mc-sel-bg);border:1px solid rgba(242,193,78,.28);color:var(--mc-gold);font-size:22px;line-height:1}
  .mcs-hico svg{width:22px;height:22px}
  .mcs-hcard .mcs-htx{min-width:0}
  .mcs-hcard .mcs-htt{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
  .mcs-hcard .mcs-hbadge{display:inline-block;padding:1px 7px;border-radius:var(--mc-r-pill);border:1px solid rgba(242,193,78,.5);color:var(--mc-gold);font-size:11px;font-weight:600;letter-spacing:.04em;line-height:1.5}
  .mcs-hcard .mcs-hdesc{display:block;margin-top:3px;font-size:var(--mc-fs-sm);font-weight:400;line-height:1.45;color:var(--mc-muted);letter-spacing:0}
  .mcs-hcard .mcs-hchev{display:none;color:var(--mc-faint,var(--mc-muted))}

  /* 함께 (s-together): grouped cards */
  .mcs-tgroup{margin:0 0 22px}
  .mcs-tgroup[hidden]{display:none}
  .mcs-tgroup > h3{margin:0 0 4px;font-size:var(--mc-fs-xs);font-weight:600;letter-spacing:.08em;color:var(--mc-gold)}
  .mcs-tgroup > p{margin:0 0 10px;color:var(--mc-muted);font-size:var(--mc-fs-sm);line-height:1.5}
  .mcs-tgrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
  .mcs-tgrid > button.mcs-hcard{display:grid;grid-template-columns:44px minmax(0,1fr) 18px;align-items:center;column-gap:14px;width:100%;min-height:80px;margin:0;padding:14px 16px;
    text-align:left;white-space:normal;background:var(--mc-surface);border:1px solid var(--mc-border);border-radius:var(--mc-r-lg);box-shadow:var(--mc-shadow-1);
    color:var(--mc-text);font:inherit;font-size:var(--mc-fs-md);font-weight:600;line-height:1.35;letter-spacing:-.005em;cursor:pointer;-webkit-tap-highlight-color:transparent;
    transition:transform .18s var(--mc-ease),border-color .18s,background .18s}
  .mcs-tgrid > button.mcs-hcard:hover{transform:translateY(-2px);border-color:rgba(242,193,78,.55);background:var(--mc-surface-2)}
  .mcs-tgrid > button.mcs-hcard:focus-visible{outline:2px solid var(--mc-focus);outline-offset:2px}
  .mcs-tgrid > button.mcs-hcard[hidden]{display:none}
  .mcs-tgrid > button.mcs-hcard .mcs-hchev{display:flex}
  @media (max-width:700px){.mcs-tgrid{grid-template-columns:1fr;gap:8px}.mcs-tgrid > button.mcs-hcard{min-height:72px;padding:12px 14px}}

  /* 설정 (s-settings): grouped list + pages */
  #s-settings .mcs{max-width:1080px}
  .mcs-setwrap{display:block}
  .mcs-sgroup{margin:0 0 18px}
  .mcs-sgroup[hidden]{display:none}
  .mcs-sgroup > h3{margin:0 0 8px 4px;font-size:var(--mc-fs-xs);font-weight:600;letter-spacing:.08em;color:var(--mc-gold)}
  .mcs-list{list-style:none;margin:0;padding:0;background:var(--mc-surface);border:1px solid var(--mc-border);border-radius:var(--mc-r-lg);overflow:hidden;box-shadow:var(--mc-shadow-1)}
  .mcs-list > li[hidden]{display:none}
  .mcs-list > li + li{border-top:1px solid var(--mc-border)}
  .mcs-rowbtn{display:grid;grid-template-columns:34px minmax(0,1fr) auto 18px;align-items:center;gap:12px;width:100%;min-height:56px;margin:0;padding:10px 14px;
    background:none;border:0;border-radius:0;color:var(--mc-text);font:inherit;font-size:var(--mc-fs-md);text-align:left;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:background .15s}
  .mcs-rowbtn:hover{background:var(--mc-surface-hover,var(--mc-surface-2))}
  .mcs-rowbtn:focus-visible{outline:2px solid var(--mc-focus);outline-offset:-2px}
  .mcs-rico{width:34px;height:34px;display:flex;align-items:center;justify-content:center;border-radius:10px;background:var(--mc-sel-bg);border:1px solid rgba(242,193,78,.24);color:var(--mc-gold);font-size:17px;line-height:1}
  .mcs-rico svg{width:19px;height:19px}
  .mcs-rtt{min-width:0;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .mcs-rval{max-width:13em;color:var(--mc-muted);font-size:var(--mc-fs-sm);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .mcs-rchev{display:flex;color:var(--mc-faint,var(--mc-muted))}
  .mcs-pane[hidden]{display:none}
  .mcs-pane-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:6px 0 16px}
  .mcs-pane-head h2{flex:1 1 auto;font-family:var(--mc-font-display);font-size:var(--mc-fs-2xl);margin:0;line-height:1.25}
  .mcs-pane-head h2:focus{outline:none}
  .mcs-back{display:inline-flex;align-items:center;gap:2px;min-height:44px;margin-left:-8px;padding:0 12px 0 4px;background:none;border:0;border-radius:var(--mc-r-pill);
    color:var(--mc-gold);font:inherit;font-size:var(--mc-fs-md);font-weight:500;cursor:pointer}
  .mcs-back:hover{background:var(--mc-sel-bg)}
  .mcs-back:focus-visible{outline:2px solid var(--mc-focus);outline-offset:0}
  .mcs-back-row{width:100%}
  .mcs-pane-lead{margin:-8px 0 16px;color:var(--mc-muted);font-size:var(--mc-fs-sm);line-height:1.6}
  @media (min-width:901px){
    .mcs-setwrap{display:grid;grid-template-columns:300px minmax(0,1fr);gap:28px;align-items:start}
    .mcs-setnav{position:sticky;top:12px}
    .mcs-rowbtn[aria-current="true"]{background:var(--mc-sel-bg)}
    .mcs-rowbtn[aria-current="true"] .mcs-rtt{color:var(--mc-gold);font-weight:600}
    #s-settings:not(.mcs-fromcam) .mcs-back-row{display:none}
    .mcs-pane-head{margin-top:2px}
  }
  @media (max-width:900px){
    #s-settings.mcs-inpane .mcs-setnav,#s-settings.mcs-inpane .mcs-sethead{display:none}
    #s-settings:not(.mcs-inpane) .mcs-setdetail{display:none}
  }
  /* 설정 > 촬영 page: the preview sits beside the controls only when there is room */
  .mcs-pane .mcs-opts{grid-template-columns:minmax(170px,240px) minmax(0,1fr);gap:20px}
  @media (max-width:1180px){.mcs-pane .mcs-opts{grid-template-columns:1fr}.mcs-pane .mcs-opts .mcs-prev{position:static}.mcs-pane .mcs-opts .mcs-prev canvas{max-height:240px}}
  .mcs-pane .mcs-opts .tiles{grid-template-columns:repeat(auto-fill,minmax(92px,1fr))}

  /* camera panel: one small link to 설정 > 촬영 */
  .mcs-camopts{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin:2px 0 4px;color:var(--mc-muted);font-size:var(--mc-fs-xs);line-height:1.4}
  .mcs-camopts .linkbtn{min-height:44px;padding:6px 4px;margin-left:auto}
  body.duo-guest .mcs-camopts,body.mc-event .mcs-camopts{display:none}

  @media (prefers-reduced-motion:reduce){.mc-tabbar button,.mc-tabbar button svg,.mcs-lib button,.mcs-tgrid > button.mcs-hcard,.mcs-rowbtn{transition:none}.mcs-tgrid > button.mcs-hcard:hover{transform:none}}
  @media print{.mc-tabbar,.mcs-view,.mcs-confirm{display:none!important}}`;

  /* ================= state ================= */
  let bar = null, setBtn = null, ready = false;
  let lastShoot = 's-intro';          // where 촬영 takes you back to
  let fg = null;                      // frame generator: {selected, stickers, history} of the real session while active
  let ftMounted = false;              // MC.frameTab mounted into #mcsFrameTab
  let camWasDemo = false;
  const screens = {};

  /* ================= tab bar ================= */
  function buildBar() {
    bar = h('nav', { class: 'mc-tabbar', 'aria-label': '주 메뉴', hidden: true });
    TABS.forEach((t) => {
      const b = h('button', { type: 'button', 'data-tab': t.id, html: ICONS[t.id] });
      b.appendChild(h('span', { text: t.label }));
      b.addEventListener('click', () => go(t.id, { fromBar: true }));
      bar.appendChild(b);
    });
    document.body.appendChild(bar);
    // ⚙️ in the header, next to 🏠 홈으로 (desktop/tablet; on phones the 설정 tab is always in reach)
    const ed = $('#edBtn');
    setBtn = h('button', { class: 'iconbtn', id: 'mcsSetBtn', type: 'button', title: '설정', 'aria-label': '설정', text: '⚙️' });
    setBtn.addEventListener('click', () => go('settings', { fromBar: true }));
    if (ed && ed.parentNode) ed.parentNode.insertBefore(setBtn, ed);
  }

  function activeTab() {
    const s = curScreen();
    if (SHELL_SCREENS[s]) return SHELL_SCREENS[s];
    if (s === 's-edit' && fg) return 'frame';
    return 'shoot';
  }

  function isGuest() {
    if (GUEST_ROUTE) return true;
    try { if (MC.gallery && MC.gallery._guest && MC.gallery._guest.on) return true; } catch (e) { /* ignore */ }
    const b = document.body.classList;
    return b.contains('duo-guest') || b.contains('mcek-guest');
  }
  function duoActive() { try { const D = MC.duo && MC.duo.state; return !!(D && (D.active || D.role)); } catch (e) { return false; } }
  // On wide screens the camera layout fills the viewport, so the bar would cover the shoot button.
  function wideCam() { try { return !!(window.matchMedia && matchMedia('(min-width:701px)').matches); } catch (e) { return false; } }
  function twoPane() { try { return !!(window.matchMedia && matchMedia('(min-width:901px)').matches); } catch (e) { return false; } }
  function eventOn() { try { return !!(MC.event && MC.event.isOn && MC.event.isOn()) || document.body.classList.contains('mc-event'); } catch (e) { return false; } }
  function shootingNow() {
    const st = MC.state || {};
    if (st.shooting) return true;
    const cnt = $('#count');
    return onScreen('s-cam') && !!(cnt && String(cnt.textContent || '').trim());
  }

  function update() {
    if (!bar) return;
    const s = curScreen();
    const shooting = shootingNow();
    const visible = !!s && s !== 's-edition' && s !== 's-receive' && !isGuest() && !eventOn() && !(s === 's-cam' && (shooting || duoActive() || wideCam()));
    if (bar.hidden === visible) bar.hidden = !visible;
    document.body.classList.toggle('mc-tabs', visible);
    document.body.classList.toggle('mc-shooting', shooting);
    const at = activeTab();
    $$('button', bar).forEach((b) => { if (b.dataset.tab === at) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    updateHome();
    // 행사 모드 turned on from 함께 / 설정: guests start at the intro
    if (eventOn() && SHELL_SCREENS[s]) MC.show('s-intro');
  }

  /* ================= navigation ================= */
  function stopCamIfIdle() {
    const st = MC.state;
    if (!st || !st.stream || st.shooting || duoActive()) return;
    camWasDemo = !!st.demo;
    try { MC.stopCamera(); } catch (e) { /* ignore */ }
  }

  // 단체 모드 (core): photos in the frame (4 / 6 / 9), shots per session (8 / 10 / 12), layout names (세로 … 9컷 사각형)
  function nPhotos() { try { return typeof MC.photoCount === 'function' ? MC.photoCount() : 4; } catch (e) { return 4; } }
  function nShots() { try { return typeof MC.shotCount === 'function' ? MC.shotCount() : 8; } catch (e) { return 8; } }
  function layName(id) { try { if (typeof MC.layoutName === 'function') return MC.layoutName(id); } catch (e) { /* ignore */ } return { strip: '세로', wide: '가로', square: '사각형' }[id] || ''; }
  function goShoot() {
    const st = MC.state;
    const has4 = st.selected && st.selected.length === nPhotos() && st.selected.every((i) => st.shots[i]);
    const t = lastShoot;
    if (t === 's-edit' && has4) return MC.goEditor();
    if ((t === 's-edit' || t === 's-select') && st.shots.length) return MC.goSelect();
    if (t === 's-cam') {
      if (st.stream) { MC.show('s-cam'); try { MC.refreshPreviews(); } catch (e) { /* ignore */ } return; }
      if (st.shots.length && st.retake < 0) return MC.goSelect();
      return MC.openCamera(camWasDemo || q.has('demo'));
    }
    if (t === 's-frame') return MC.goFrame();
    if (t === 's-gallery' && MC.gallery && MC.gallery._host && MC.gallery._host.id) return MC.show('s-gallery');
    MC.show('s-intro');
  }

  const frameTab = () => { const F = MC.frameTab; return F && typeof F.mount === 'function' ? F : null; };

  function go(tab, opts) {
    opts = opts || {};
    if (eventOn() || shootingNow()) return;
    if (tab === 'options') { tab = 'settings'; opts = Object.assign({}, opts, { pane: 'shoot' }); }
    const at = activeTab();
    if (tab === 'settings' && at === 'settings') {
      // 설정 again: phones go back to the list, a pane request opens that pane
      if (opts.pane) openPane(opts.pane, { back: opts.back, focus: !!opts.fromBar });
      else if (curPane && !twoPane()) closePane();
      else window.scrollTo(0, 0);
      update();
      return;
    }
    if (tab === at && tab !== 'frame') { window.scrollTo(0, 0); return; }
    if (tab !== 'shoot' && tab !== 'frame') stopCamIfIdle();
    if (tab === 'shoot') { exitFramegen(); goShoot(); }
    else if (tab === 'frame') {
      if (at === 'frame') { window.scrollTo(0, 0); return; }
      stopCamIfIdle();
      if (frameTab()) MC.show('s-frametab'); else enterFramegen();
    }
    else if (tab === 'gallery') { MC.show('s-library'); }
    else if (tab === 'together') { MC.show('s-together'); }
    else if (tab === 'settings') {
      paneBack = opts.back || null;
      MC.show('s-settings');
      if (opts.pane) openPane(opts.pane, { back: opts.back, focus: !!opts.fromBar });
      else if (!twoPane()) closePane({ noFocus: true });
      else openPane(curPane || firstPane(), { focus: false });
    }
    if (opts.fromBar) {
      const id = curScreen();
      if (id === 's-settings' && curPane && opts.pane) { /* openPane focused the page heading */ }
      else if (SHELL_SCREENS[id]) focusHeading($('#' + id));
      else if (id === 's-edit' && fg) focusHeading($('.mcs-fghead'));
    }
    update();
  }

  /* ================= 프레임: js/frametab.js (MC.frameTab) when loaded ================= */
  function buildFrameTab() {
    const sec = h('section', { class: 'screen', id: 's-frametab', 'aria-label': '프레임' }, h('div', { id: 'mcsFrameTab' }));
    $('main').appendChild(sec);
    screens.frame = sec;
  }
  // mount(container) on every visit (frametab.js re-renders when it is already there). It stays mounted when you leave,
  // so MC.frameTab.open(...) from anywhere comes back to this tab instead of its standalone screen; its key/resize
  // handlers check that the screen is visible, and it keeps its own draft. unmountFrameTab() is there for a full teardown.
  function mountFrameTab() {
    const F = frameTab(); if (!F) return;
    try { F.mount($('#mcsFrameTab')); ftMounted = true; } catch (e) { console.warn('[shell] frameTab.mount', e); }
  }
  function unmountFrameTab() {
    if (!ftMounted) return;
    ftMounted = false;
    const F = frameTab();
    try { if (F && typeof F.unmount === 'function') F.unmount(); } catch (e) { console.warn('[shell] frameTab.unmount', e); }
  }

  /* ================= 프레임: frame generator ================= */
  function enterFramegen() {
    const st = MC.state;
    if (!fg) fg = { selected: (st.selected || []).slice(), stickers: st.stickers || [], history: st.history || [] };
    st.selected = []; st.stickers = []; st.history = []; st.active = -1;
    document.body.classList.add('mc-framegen');
    MC.goEditor();          // no selected shots → the core draws its sample (placeholder) photos
    // studio.js's 만들기 tab when it exists, else the core 프레임 tab
    const want = $('#tabs button[data-t="make"]') || $('#tabs button[data-t="frame"]');
    const on = $('#tabs button.on');
    if (want && (!on || on.dataset.t === 'photo' || on.dataset.t === 'sticker' || !fg.opened)) want.click();
    fg.opened = true;
  }
  function exitFramegen() {
    if (!fg) return;
    const st = MC.state, saved = fg;
    fg = null;
    document.body.classList.remove('mc-framegen');
    const n = (st.shots || []).length;
    st.selected = saved.selected.filter((i) => i < n && st.shots[i]);
    st.stickers = n ? saved.stickers : [];
    st.history = n ? saved.history : [];
    st.active = -1;
    try { if (st.selected.length === nPhotos()) MC.refreshPreviews(); } catch (e) { /* ignore */ }
    const on = $('#tabs button.on');
    if (on && (on.dataset.t === 'make' || on.dataset.t === 'mine')) { const f = $('#tabs button[data-t="frame"]'); if (f) f.click(); }
  }
  function buildFramegenUI() {
    const panel = $('#s-edit .panel'), bottom = $('#s-edit .bottom');
    if (panel) panel.insertBefore(h('div', { class: 'mcs-fghead' },
      h('h2', { text: '프레임 만들기' }),
      h('p', { text: '샘플 사진으로 미리 보며 꾸며요. 바꾼 프레임은 다음 촬영에 그대로 쓰여요.' })), panel.firstChild);
    if (bottom) {
      const mineBtn = $('#tabs button[data-t="mine"]');
      bottom.insertBefore(h('div', { class: 'mcs-fgbar' },
        h('button', { class: 'primary', type: 'button', text: '📸 이 프레임으로 촬영하기', onclick: () => { exitFramegen(); MC.goFrame(); update(); } }),
        mineBtn ? h('button', { class: 'secondary', type: 'button', text: '내 프레임에 저장', onclick: () => { const b = $('#tabs button[data-t="mine"]'); if (b) b.click(); const n = $('#stName'); if (n) try { n.focus(); } catch (e) { /* ignore */ } } }) : null,
        h('button', { class: 'secondary', type: 'button', text: '🖼️ 갤러리', onclick: () => go('gallery') })), bottom.firstChild);
    }
  }

  /* ================= 촬영 옵션 ================= */
  function clickCore(sel) { const b = $(sel); if (b) b.click(); return !!b; }
  function setCheck(id, v) { const c = $('#' + id); if (!c) return; c.checked = !!v; c.dispatchEvent(new Event('change', { bubbles: true })); }
  function presetsForEd() { const ed = MC.state.edition; return (MC.PRESETS || []).filter((p) => !p.ed || p.ed === ed); }
  function applyTheme(id) {
    // keep studio.js fields, as its preset-tile guard does
    const c = MC.state.cfg, held = {};
    STUDIO_KEYS.forEach((k) => { if (c[k] !== undefined) held[k] = c[k]; });
    MC.applyPreset(id);
    const n = MC.state.cfg; let back = false;
    for (const k in held) if (n[k] === undefined) { n[k] = held[k]; back = true; }
    if (back) MC.render();
    try { MC.buildTiles(); } catch (e) { /* ignore */ }
  }

  function buildOptions() {
    const T = [['0', '수동'], ['3', '3초'], ['5', '5초'], ['10', '10초']];
    const LAY = Array.isArray(MC.LAYOUTS) ? MC.LAYOUTS.map((l) => [l.id, l.name]) : [['strip', '세로'], ['wide', '가로'], ['square', '사각형']];
    const CNT = (MC.PHOTO_COUNTS || []).map((n) => [String(n), n + '컷']);
    const seg = (id, label, items) => h('div', { class: 'seg', id, role: 'group', 'aria-label': label }, items.map(([v, t]) => h('button', { type: 'button', 'data-v': v, text: t })));
    const chk = (id, label) => h('label', { class: 'check' }, h('input', { type: 'checkbox', id }), ' ' + label);
    const body = paneBody('shoot'); if (!body) return;
    add(body,
        h('p', { class: 'mcs-pane-lead', text: '여기서 바꾸면 카메라 화면에도 똑같이 바뀌어요.' }),
        h('div', { class: 'mcs-opts' },
          h('div', { class: 'mcs-prev' }, h('canvas', { id: 'mcsOptPrev', role: 'img', 'aria-label': '지금 고른 프레임 미리 보기' }), h('div', { class: 'small', id: 'mcsOptPrevTxt' })),
          h('div', null,
            h('div', { class: 'mcs-card' }, h('h3', { text: '타이머' }), seg('mcsTimer', '타이머', T), h('div', { class: 'small', id: 'mcsTimerHint' })),
            h('div', { class: 'mcs-card' }, h('h3', { text: '미리 보는 필터' }), h('div', { class: 'seg', id: 'mcsFilter', role: 'group', 'aria-label': '미리 보는 필터' }),
              h('div', { class: 'small', text: '촬영 화면과 완성 사진에 같은 필터가 들어가요.' })),
            h('div', { class: 'mcs-card' }, h('h3', { text: '카메라' }),
              chk('mcsMirror', '거울처럼 좌우반전'), chk('mcsGuide', '구도 안내선'), chk('mcsSound', '카운트다운 소리')),
            h('div', { id: 'mcsOptMore' }),
            CNT.length ? h('div', { class: 'mcs-card' }, h('h3', { text: '사진 수' }), seg('mcsCount', '사진 수', CNT), h('div', { class: 'small', id: 'mcsCountHint' })) : null,
            h('div', { class: 'mcs-card' }, h('h3', { text: '기본 모양' }), seg('mcsLayout', '기본 모양', LAY)),
            h('div', { class: 'mcs-card' }, h('h3', { text: '기본 프레임 테마' }), h('div', { class: 'tiles', id: 'mcsThemes' }),
              h('div', { class: 'small', text: '촬영 전 프레임 화면과 꾸미기 화면에서도 바꿀 수 있어요.' })),
            h('button', { class: 'primary', type: 'button', id: 'mcsOptGo', style: 'width:100%', text: '📸 이 설정으로 촬영하기', onclick: startFromOptions }))));
    screens.options = body;
    extraOpts.forEach((x) => $('#mcsOptMore').appendChild(x));
    $('#mcsFilter').append(...(MC.FILTERS || []).map((f) => h('button', { type: 'button', 'data-v': f.id, text: f.name })));
    $$('#mcsTimer button').forEach((b) => b.addEventListener('click', () => { clickCore(`#timerSeg button[data-v="${b.dataset.v}"]`); syncOptions(); }));
    $$('#mcsFilter button').forEach((b) => b.addEventListener('click', () => { clickCore(`#camFilterSeg button[data-v="${b.dataset.v}"]`); syncOptions(); }));
    $$('#mcsLayout button').forEach((b) => b.addEventListener('click', () => { clickCore(`#preLayoutSeg button[data-v="${b.dataset.v}"]`); themesKey = ''; syncOptions(); }));
    $$('#mcsCount button').forEach((b) => b.addEventListener('click', () => { clickCore(`#preCountSeg button[data-v="${b.dataset.v}"]`); themesKey = ''; syncOptions(); }));
    [['mcsMirror', 'mirrorChk'], ['mcsGuide', 'guideChk'], ['mcsSound', 'soundChk']].forEach(([mine, core]) =>
      $('#' + mine).addEventListener('change', (e) => { setCheck(core, e.target.checked); syncOptions(); }));
  }
  // 📸 at the bottom of 설정 > 촬영: back to the camera when it was opened from there, else to the frame picker
  function startFromOptions() {
    if (paneBack === 'cam') { paneBack = null; lastShoot = 's-cam'; go('shoot'); return; }
    lastShoot = 's-frame'; MC.show('s-intro'); MC.goFrame(); update();
  }
  const extraOpts = [];   // cards from MC.shell.addShootOption (js/motion.js, js/pose.js …), after 카메라
  let themesKey = '';
  function buildThemes() {
    const box = $('#mcsThemes'); if (!box) return;
    const st = MC.state, key = st.edition + ':' + st.cfg.layout;
    if (key !== themesKey) {
      themesKey = key; box.innerHTML = '';
      const lay = st.cfg.layout, sc = lay === 'strip' ? 0.1 : 0.07;
      presetsForEd().forEach((P) => {
        const b = h('button', { type: 'button', 'data-v': P.id, 'aria-label': '프레임 테마 ' + P.name });
        const c = document.createElement('canvas');
        try { MC.compose(c, { ...MC.cfgFromPreset(P.id), layout: lay, message: '', dateOn: false, brandOn: false }, [], { scale: sc }); } catch (e) { /* ignore */ }
        b.appendChild(c); b.appendChild(document.createTextNode(P.name));
        b.addEventListener('click', () => { applyTheme(P.id); syncOptions(); });
        box.appendChild(b);
      });
    }
    $$('button', box).forEach((b) => { const on = b.dataset.v === st.cfg.preset; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
  }
  function syncOptions() {
    if (!screens.options) return;
    const st = MC.state;
    const mark = (sel, v) => $$(sel + ' button').forEach((b) => { const on = b.dataset.v === String(v); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
    mark('#mcsTimer', st.timer); mark('#mcsFilter', st.cfg.filter); mark('#mcsLayout', st.cfg.layout); mark('#mcsCount', nPhotos());
    $$('#mcsLayout button').forEach((b) => { try { if (typeof MC.photoCount === 'function') b.hidden = MC.photoCount(b.dataset.v) !== nPhotos(); } catch (e) { /* ignore */ } });
    const ch = $('#mcsCountHint'); if (ch) ch.textContent = nPhotos() === 4 ? `${nShots()}장을 찍고 마음에 드는 4장을 골라요.` : `${nShots()}장을 찍고 ${nPhotos()}장을 골라요. 사람이 많은 모임에 좋아요.`;
    $('#mcsMirror').checked = !!st.mirror; $('#mcsGuide').checked = !!st.guide; $('#mcsSound').checked = !!st.sound;
    $('#mcsTimerHint').textContent = st.timer === 0 ? '수동: 화면을 누르거나 Space를 누를 때마다 한 장씩 찍어요.' : `${st.timer}초마다 한 장씩, ${nShots()}장을 이어서 찍어요.`;
    buildThemes();
    const c = $('#mcsOptPrev');
    try { MC.compose(c, st.cfg, [], { scale: st.cfg.layout === 'strip' ? 0.45 : 0.32, bgImg: st.bgImg }); c.className = st.cfg.layout; } catch (e) { /* ignore */ }
    const P = (MC.PRESETS || []).find((p) => p.id === st.cfg.preset);
    $('#mcsOptPrevTxt').textContent = `${edName(st.edition)} · ${layName(st.cfg.layout)}${P ? ' · ' + P.name : ' · 내가 꾸민 프레임'}`;
  }

  /* ================= 갤러리 (s-library) ================= */
  const L = () => MC.library;
  let libItems = [], libUrls = [], selecting = false, sel = new Set(), viewer = null, libBusy = false;
  function buildLibrary() {
    const sec = h('section', { class: 'screen', id: 's-library', 'aria-labelledby': 'mcsLibT' },
      h('div', { class: 'mcs' },
        h('div', { class: 'mcs-head' }, h('div', null, h('h2', { id: 'mcsLibT', text: '갤러리' }), h('p', { id: 'mcsLibWho' }))),
        h('div', { class: 'mcs-note', role: 'note' }, h('span', { 'aria-hidden': 'true', text: '📱' }),
          h('span', null, h('b', { text: '사진은 이 기기에만 보관돼요.' }), ' 저장하거나 QR로 받은 네컷이 여기에 자동으로 모여요. 앱을 지우거나 브라우저의 사이트 데이터를 지우면 함께 지워지니, 꼭 남길 사진은 사진첩에도 저장해 주세요.',
            h('span', { id: 'mcsLibUse' }))),
        h('div', { id: 'mcsLibMove' }),
        h('div', { class: 'mcs-tools', id: 'mcsLibTools' }),
        h('div', { class: 'mcs-lib', id: 'mcsLibGrid' }),
        h('div', { id: 'mcsLibEmpty', hidden: true })));
    $('main').appendChild(sec);
    screens.gallery = sec;
    if (L() && L().onChange) L().onChange(() => { if (onScreen('s-library')) refreshLibrary(); });
  }
  function whoLine() {
    const B = MC.backend;
    if (B && B.configured && MC.auth && MC.auth.signedIn && MC.auth.signedIn()) {
      const u = MC.auth.user();
      return `${MC.auth.nameOf ? MC.auth.nameOf(u) : '내 계정'} 계정의 사진이에요`;
    }
    return B && B.configured ? '로그인하지 않고 찍은 사진이에요' : '이 기기에서 찍은 사진이에요';
  }
  function dateText(ts) {
    try { return new Date(ts).toLocaleString((window.MC && window.MC.lang && window.MC.lang() === 'en' ? 'en-US' : 'ko-KR'), { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch (e) { return ''; }
  }
  function revokeLib() { libUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) { /* ignore */ } }); libUrls = []; }
  let libAgain = false;
  async function refreshLibrary() {
    if (!screens.gallery) return;
    if (libBusy) { libAgain = true; return; }
    libBusy = true; libAgain = false;
    try {
      $('#mcsLibWho').textContent = whoLine();
      const grid = $('#mcsLibGrid'), empty = $('#mcsLibEmpty'), tools = $('#mcsLibTools'), move = $('#mcsLibMove');
      if (!L() || !L().available) {
        grid.innerHTML = ''; tools.innerHTML = ''; move.innerHTML = '';
        empty.hidden = false; empty.className = 'mcs-empty'; empty.textContent = '이 브라우저에서는 사진을 보관할 수 없어요. 사진첩에 저장해 주세요.';
        return;
      }
      libItems = await L().list();
      const ids = new Set(libItems.map((x) => x.id));
      sel.forEach((id) => { if (!ids.has(id)) sel.delete(id); });
      if (!libItems.length) selecting = false;
      revokeLib(); grid.innerHTML = '';
      grid.classList.toggle('selecting', selecting);
      libItems.forEach((it, i) => {
        const url = it.thumb ? URL.createObjectURL(it.thumb) : '';
        if (url) libUrls.push(url);
        const b = h('button', { type: 'button', 'data-id': it.id, 'aria-label': dateText(it.ts) + ' 네컷 사진' + (selecting ? '' : ', 크게 보기') },
          url ? h('img', { src: url, alt: '', loading: 'lazy', decoding: 'async' }) : h('span', { text: '🖼️' }),
          h('span', { class: 'ck', 'aria-hidden': 'true', text: '✓' }));
        if (selecting) b.setAttribute('aria-pressed', sel.has(it.id) ? 'true' : 'false');
        b.addEventListener('click', () => {
          if (selecting) { sel.has(it.id) ? sel.delete(it.id) : sel.add(it.id); b.setAttribute('aria-pressed', sel.has(it.id) ? 'true' : 'false'); drawTools(); }
          else openViewer(i, b);
        });
        grid.appendChild(b);
      });
      empty.hidden = !!libItems.length; empty.className = 'mcs-empty'; empty.innerHTML = '';
      if (!libItems.length) add(empty, h('p', { text: '아직 담긴 사진이 없어요. 네컷을 저장하거나 QR로 받으면 여기에 모여요.' }),
        h('button', { class: 'primary', type: 'button', text: '📸 촬영하러 가기', onclick: () => go('shoot') }));
      drawTools();
      // photos from before signing in
      move.innerHTML = '';
      const me = L().owner();
      if (me !== 'local') {
        const counts = await L().owners();
        const n = counts.local || 0;
        if (n) move.appendChild(h('div', { class: 'mcs-note' }, h('span', { 'aria-hidden': 'true', text: '👤' }),
          h('span', { style: 'flex:1' }, `로그인하지 않고 담은 사진이 ${n}장 있어요.`),
          h('button', { class: 'secondary', type: 'button', text: '내 계정으로 옮기기', onclick: async () => { await L().move('local', me); toast(`${n}장을 옮겼어요`); } })));
      }
      const est = await L().estimate();
      $('#mcsLibUse').textContent = est.quota ? ` (이 앱이 쓰는 공간 ${fmtBytes(est.usage)} / 쓸 수 있는 공간 약 ${fmtBytes(est.quota)})` : '';
    } catch (e) { console.warn('[shell] library', e); }
    finally { libBusy = false; if (libAgain && onScreen('s-library')) setTimeout(refreshLibrary, 0); }
  }
  function drawTools() {
    const tools = $('#mcsLibTools'); tools.innerHTML = '';
    if (!libItems.length) return;
    if (!selecting) {
      add(tools, h('span', { class: 'mcs-selcount', text: `${libItems.length}장` }),
        h('button', { class: 'secondary', type: 'button', text: '선택', onclick: () => { selecting = true; sel.clear(); refreshLibrary(); } }));
      return;
    }
    const all = sel.size === libItems.length;
    add(tools, h('span', { class: 'mcs-selcount', 'aria-live': 'polite', text: `${sel.size}장 골랐어요` }),
      h('button', { class: 'secondary', type: 'button', text: all ? '모두 풀기' : '모두 고르기', onclick: () => { if (all) sel.clear(); else libItems.forEach((x) => sel.add(x.id)); refreshLibrary(); } }),
      h('button', { class: 'secondary mcs-linkdanger', type: 'button', text: '지우기', disabled: sel.size ? null : true, onclick: deleteSelected }),
      h('button', { class: 'secondary', type: 'button', text: '완료', onclick: () => { selecting = false; sel.clear(); refreshLibrary(); } }));
  }
  async function deleteSelected() {
    const n = sel.size; if (!n) return;
    if (!(await confirmBox(`사진 ${n}장을 지울까요?`, '이 기기의 갤러리에서 지워요. 사진첩에 저장한 사진은 그대로 남아요.', '지우기', true))) return;
    await L().remove([...sel]); sel.clear(); selecting = false; toast(`${n}장을 지웠어요`); refreshLibrary();
  }

  // Extra buttons in the photo viewer bar (MC.shell.addViewerAction): [{id, label, onClick(item, blob)}]
  const viewerActions = [];
  function addViewerAction(a) {
    if (!a || !a.id || typeof a.onClick !== 'function') return null;
    const i = viewerActions.findIndex((x) => x.id === a.id);
    if (i >= 0) viewerActions.splice(i, 1);
    viewerActions.push({ id: String(a.id), label: String(a.label || a.id), onClick: a.onClick });
    return { remove() { const k = viewerActions.findIndex((x) => x.id === a.id); if (k >= 0) viewerActions.splice(k, 1); } };
  }
  const canShareFiles = () => { try { return !!(navigator.canShare && navigator.canShare({ files: [new File([new Blob(['x'], { type: 'image/jpeg' })], 'x.jpg', { type: 'image/jpeg' })] })); } catch (e) { return false; } };
  const fileNameOf = (it) => { const d = new Date(it.ts), p = (n) => String(n).padStart(2, '0'); return `momentcut-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${/png/.test(it.type) ? 'png' : 'jpg'}`; };
  function openViewer(i, from) {
    closeViewer();
    const last = from || document.activeElement;
    const img = h('img', { alt: '' });
    const date = h('div', { class: 'mcs-vdate', 'aria-live': 'polite' });
    const shareOK = canShareFiles() || typeof MC.shareBlob === 'function';
    const btnSave = h('button', { class: 'primary', type: 'button', text: '💾 저장하기' });
    const btnShare = shareOK ? h('button', { class: 'secondary', type: 'button', text: '공유하기' }) : null;
    const btnDel = h('button', { class: 'secondary mcs-linkdanger', type: 'button', text: '지우기' });
    const btnX = h('button', { class: 'mcs-x', type: 'button', 'aria-label': '닫기', text: '×' });
    const prev = h('button', { class: 'mcs-nav prev', type: 'button', 'aria-label': '이전 사진', text: '‹' });
    const next = h('button', { class: 'mcs-nav next', type: 'button', 'aria-label': '다음 사진', text: '›' });
    const wrap = h('div', { class: 'modal mcs-view', role: 'dialog', 'aria-modal': 'true', 'aria-label': '사진 크게 보기' },
      btnX, prev, next, h('div', { class: 'mcs-vimg' }, img), h('div', { class: 'mcs-vbar' }, date, btnSave, btnShare,
        viewerActions.map((a) => h('button', { class: 'secondary', type: 'button', 'data-va': a.id, text: a.label,
          onclick: () => { if (viewer && viewer.item) { try { a.onClick(viewer.item, viewer.blob); } catch (e) { console.warn('[shell] viewer action', e); } } } })),
        btnDel));
    viewer = { wrap, i, url: '', blob: null, item: null, last };
    const show = async (k) => {
      if (!viewer) return;
      viewer.i = (k + libItems.length) % libItems.length;
      const it = libItems[viewer.i];
      prev.hidden = next.hidden = libItems.length < 2;
      date.textContent = `${dateText(it.ts)} · ${viewer.i + 1} / ${libItems.length}`;
      let r = null; try { r = await L().get(it.id); } catch (e) { r = null; }
      if (!viewer || !libItems[viewer.i] || libItems[viewer.i].id !== it.id) return;
      if (viewer.url) URL.revokeObjectURL(viewer.url);
      viewer.item = it; viewer.blob = r && r.blob;
      viewer.url = viewer.blob ? URL.createObjectURL(viewer.blob) : '';
      img.src = viewer.url; img.alt = dateText(it.ts) + '에 찍은 네컷 사진';
    };
    prev.onclick = () => show(viewer.i - 1); next.onclick = () => show(viewer.i + 1);
    btnX.onclick = closeViewer;
    btnSave.onclick = async () => {
      if (!viewer || !viewer.blob) return;
      const ok = await MC.saveBlob(viewer.blob, fileNameOf(viewer.item));
      if (ok && !(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform())) toast(MC.IS_TOUCH ? '공유 창에서 이미지 저장을 누르면 사진첩에 들어가요' : '사진을 저장했어요');
    };
    if (btnShare) btnShare.onclick = async () => {
      if (!viewer || !viewer.blob) return;
      const name = fileNameOf(viewer.item);
      try {
        if (typeof MC.shareBlob === 'function') { await MC.shareBlob(viewer.blob, name); return; }
        await navigator.share({ files: [new File([viewer.blob], name, { type: viewer.blob.type || 'image/jpeg' })], title: 'Moment Cut' });
      } catch (e) { if (!e || e.name !== 'AbortError') toast('공유하지 못했어요'); }
    };
    btnDel.onclick = async () => {
      if (!viewer) return;
      const it = viewer.item; if (!it) return;
      if (!(await confirmBox('이 사진을 지울까요?', '이 기기의 갤러리에서 지워요. 사진첩에 저장한 사진은 그대로 남아요.', '지우기', true))) return;
      await L().remove([it.id]);
      libItems = libItems.filter((x) => x.id !== it.id);
      toast('지웠어요');
      if (!libItems.length) { closeViewer(); refreshLibrary(); return; }
      show(Math.min(viewer.i, libItems.length - 1));
    };
    wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.classList.contains('mcs-vimg')) closeViewer(); });
    wrap.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closeViewer(); }
      else if (e.key === 'ArrowLeft' && libItems.length > 1) { e.preventDefault(); show(viewer.i - 1); }
      else if (e.key === 'ArrowRight' && libItems.length > 1) { e.preventDefault(); show(viewer.i + 1); }
      else if (e.key === 'Tab') {
        const f = $$('button', wrap).filter((b) => !b.hidden && !b.disabled);
        const k = f.indexOf(document.activeElement); e.preventDefault();
        f[(k + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
      }
    });
    document.body.appendChild(wrap);
    show(i);
    setTimeout(() => { try { btnSave.focus(); } catch (e) { /* ignore */ } }, 20);
  }
  function closeViewer() {
    if (!viewer) return;
    const v = viewer; viewer = null;
    if (v.url) URL.revokeObjectURL(v.url);
    v.wrap.remove();
    if (onScreen('s-library')) refreshLibrary().then(() => {
      const b = v.item && $(`#mcsLibGrid button[data-id="${v.item.id}"]`);
      try { (b || v.last) && (b || v.last).focus(); } catch (e) { /* ignore */ }
    });
  }

  /* ================= 설정: grouped list + pages ================= */
  // Phones: the list, and a tapped row pushes its page (‹ 설정 goes back). ≥ 901px: list left, page right.
  const extraSections = [];           // before the screen exists: [{title, node, opts, card}]
  const GROUPS = [['shoot', '촬영'], ['account', '계정'], ['photo', '사진'], ['device', '이 기기'], ['more', '더 보기']];
  // where a module's addSettingsSection(title) goes when it doesn't say
  const KNOWN = { '사진 속 메시지': { group: 'photo', order: 10, icon: 'message' }, '행사 맞춤': { group: 'shoot', order: 40, icon: 'event' }, '요금제': { group: 'account', order: 20, icon: 'pricing' } };
  const sic = (d) => svg(d);
  const RICONS = {
    options: ICONS.options,
    edition: sic('<path d="M12 3l1.8 4.6L18.5 9l-4.7 1.4L12 15l-1.8-4.6L5.5 9l4.7-1.4z"/><path d="M18.5 15.5l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8z"/>'),
    event: sic('<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3"/><path d="M12 14.5v2.5"/>'),
    account: sic('<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20c.8-3.8 3.8-6 7.5-6s6.7 2.2 7.5 6"/>'),
    save: sic('<path d="M12 4v10.5M7.5 10.5L12 15l4.5-4.5"/><path d="M5 19.5h14"/>'),
    message: sic('<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="M4 7l8 6 8-6"/>'),
    sound: sic('<path d="M4.5 9.5h3l4.5-4v13l-4.5-4h-3z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>'),
    data: sic('<ellipse cx="12" cy="6.5" rx="7" ry="2.8"/><path d="M5 6.5v5.5c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8V6.5"/><path d="M5 12v5.5c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8V12"/>'),
    app: sic('<rect x="7" y="2.8" width="10" height="18.4" rx="2.2"/><path d="M10.5 18h3"/>'),
    info: sic('<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5"/><path d="M12 7.6v.2" stroke-width="2.4"/>'),
    lang: sic('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.2 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.2-3.6-8.5s1.2-6.2 3.6-8.5z"/>'),
    pricing: sic('<path d="M4 7.5h16v3a1.8 1.8 0 0 0 0 3.6v3H4v-3a1.8 1.8 0 0 0 0-3.6z"/><path d="M14.5 7.5v9.6" stroke-dasharray="1.6 1.6"/>'),
    more: sic('<circle cx="6" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18" cy="12" r="1.3"/>')
  };
  const panes = new Map();            // id → {id, title, group, order, icon, value, when, draw, row, li, pane, body, action}
  let curPane = null, paneBack = null, paneSeq = 0;

  function iconHTML(ic) {
    if (ic && RICONS[ic]) return RICONS[ic];
    return null;
  }
  function makeRow(p) {
    const ico = h('span', { class: 'mcs-rico', 'aria-hidden': 'true' });
    const html = iconHTML(p.icon);
    if (html) ico.innerHTML = html; else if (p.icon && typeof p.icon === 'object' && p.icon.nodeType) ico.appendChild(p.icon.cloneNode(true)); else ico.textContent = String(p.icon || '•');
    const val = h('span', { class: 'mcs-rval' });
    const btn = h('button', { class: 'mcs-rowbtn', type: 'button', 'data-pane': p.id },
      ico, h('span', { class: 'mcs-rtt', text: p.title }), val, h('span', { class: 'mcs-rchev', 'aria-hidden': 'true', html: ICONS.chev }));
    if (!p.action) btn.setAttribute('aria-controls', 'mcsPane-' + p.id);
    btn.addEventListener('click', () => {
      const cur = panes.get(p.id);
      if (cur && cur.action) { try { cur.action(); } catch (e) { console.warn('[shell] settings row', e); } return; }
      paneBack = null;
      openPane(p.id, { focus: true });
    });
    const li = h('li', null, btn);
    p.row = btn; p.li = li; p.val = val;
    return li;
  }
  function placeRow(p) {
    const list = $(`.mcs-sgroup[data-group="${p.group}"] .mcs-list`, screens.settings) || $('.mcs-sgroup[data-group="more"] .mcs-list', screens.settings);
    if (!list) return;
    const after = Array.from(list.children).find((li) => { const o = panes.get(li.firstChild && li.firstChild.dataset.pane); return o && o.order > p.order; });
    list.insertBefore(p.li, after || null);
  }
  function addPane(o) {
    o = Object.assign({}, o); Object.keys(o).forEach((k) => { if (o[k] === undefined || o[k] === null) delete o[k]; });
    if (o.order != null && !Number.isFinite(+o.order)) delete o.order;
    const p = Object.assign({ group: 'more', order: 50 + (paneSeq++) / 100 }, o);
    if (!GROUPS.some(([g]) => g === p.group)) p.group = 'more';
    panes.set(p.id, p);
    if (!screens.settings) return p;
    makeRow(p);
    if (!p.action) {
      const back = h('button', { class: 'mcs-back', type: 'button', html: ICONS.back });
      back.appendChild(h('span', { class: 'mcs-backtx', text: '설정' }));
      back.addEventListener('click', paneBackClick);
      p.body = h('div', { class: 'mcs-pane-body' });
      p.pane = h('div', { class: 'mcs-pane', id: 'mcsPane-' + p.id, role: 'region', 'aria-labelledby': 'mcsPaneT-' + p.id, hidden: true },
        h('div', { class: 'mcs-back-row' }, back),
        h('div', { class: 'mcs-pane-head' }, h('h2', { id: 'mcsPaneT-' + p.id, text: p.title })),
        p.body);
      $('.mcs-setdetail', screens.settings).appendChild(p.pane);
      if (typeof p.build === 'function') { try { p.build(p.body); } catch (e) { console.warn('[shell] settings page', e); } }
    }
    placeRow(p);
    refreshRows();
    return p;
  }
  function paneBody(id) { const p = panes.get(id); return p ? p.body : null; }
  function paneOK(p) { if (!p || p.action) return false; if (typeof p.when === 'function') { try { return !!p.when(); } catch (e) { return false; } } return true; }
  function firstPane() {
    for (const [g] of GROUPS) {
      const list = $(`.mcs-sgroup[data-group="${g}"] .mcs-list`, screens.settings);
      if (!list) continue;
      for (const li of list.children) { const p = panes.get(li.firstChild && li.firstChild.dataset.pane); if (paneOK(p)) return p.id; }
    }
    return 'shoot';
  }
  function openPane(id, opts) {
    opts = opts || {};
    if (!screens.settings) return;
    if (opts.back !== undefined) paneBack = opts.back || null;
    let p = panes.get(id);
    if (!paneOK(p)) p = panes.get(firstPane());
    if (!p) return;
    curPane = p.id;
    panes.forEach((x) => { if (x.pane) x.pane.hidden = x.id !== p.id; if (x.row) { if (x.id === p.id) x.row.setAttribute('aria-current', 'true'); else x.row.removeAttribute('aria-current'); } });
    const sec = screens.settings;
    sec.classList.add('mcs-inpane');
    sec.classList.toggle('mcs-fromcam', paneBack === 'cam');
    const fromCam = paneBack === 'cam';
    $$('.mcs-backtx', sec).forEach((t) => { t.textContent = fromCam ? '카메라' : '설정'; });
    $$('.mcs-back', sec).forEach((b) => b.setAttribute('aria-label', fromCam ? '카메라로 돌아가기' : '설정 목록으로'));
    const goBtn = $('#mcsOptGo'); if (goBtn) goBtn.textContent = fromCam ? '📸 카메라로 돌아가기' : '📸 이 설정으로 촬영하기';
    drawPane(p);
    if (!twoPane()) { try { window.scrollTo(0, 0); } catch (e) { /* ignore */ } }
    if (opts.focus) focusHeading(p.pane);
  }
  function closePane(opts) {
    opts = opts || {};
    const was = curPane;
    if (twoPane()) return;
    curPane = null;
    if (screens.settings) screens.settings.classList.remove('mcs-inpane', 'mcs-fromcam');
    panes.forEach((x) => { if (x.row) x.row.removeAttribute('aria-current'); });
    refreshRows();
    if (opts.noFocus) return;
    const r = was && panes.get(was) && panes.get(was).row;
    try { if (r) r.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }
  function paneBackClick() {
    if (paneBack === 'cam') { startFromOptions(); return; }
    closePane();
  }
  function drawPane(p) {
    if (!p) return;
    if (p.id === 'shoot') syncOptions();
    if (typeof p.draw === 'function') { try { p.draw(); } catch (e) { console.warn('[shell] settings page', e); } }
  }
  function refreshRows() {
    if (!screens.settings) return;
    panes.forEach((p) => {
      if (!p.li) return;
      let on = true;
      if (typeof p.when === 'function') { try { on = !!p.when(); } catch (e) { on = false; } }
      if (p.li.hidden === on) p.li.hidden = !on;
      if (p.val) { let v = ''; try { v = typeof p.value === 'function' ? String(p.value() || '') : String(p.value || ''); } catch (e) { v = ''; } if (p.val.textContent !== v) p.val.textContent = v; }
      const label = p.title + (p.val && p.val.textContent ? ', ' + p.val.textContent : '');
      p.row.setAttribute('aria-label', label);
    });
    $$('.mcs-sgroup', screens.settings).forEach((g) => { const any = $$('.mcs-list > li', g).some((li) => !li.hidden); if (g.hidden === any) g.hidden = !any; });
  }

  // values on the right of each row
  function shootValue() { const st = MC.state || {}; return [st.timer === 0 ? '수동' : (st.timer || 5) + '초', layName((st.cfg || {}).layout)].filter(Boolean).join(' · '); }
  function accValue() {
    const B = MC.backend, A = MC.auth;
    if (!B || !B.configured || !A) return '준비 중';
    try { if (A.signedIn && A.signedIn()) return A.nameOf ? A.nameOf(A.user()) : '로그인함'; } catch (e) { return ''; }
    return '로그인 안 함';
  }
  function appState() { try { return (MC.pwa && MC.pwa.state && MC.pwa.state()) || {}; } catch (e) { return {}; } }
  function appOK() { const s = appState(); return !!(s.supported || s.canInstall || s.updateReady || s.standalone); }
  function appValue() { const s = appState(); return s.updateReady ? '새 버전 있어요' : s.standalone ? '설치됨' : s.canInstall ? '설치할 수 있어요' : ''; }
  let dataCount = null;
  function changeEdition() { if (MC.confirmLeave()) { exitFramegen(); MC.goEditionPicker(); update(); } }

  function buildSettings() {
    const nav = h('nav', { class: 'mcs-setnav', 'aria-label': '설정 목록' });
    GROUPS.forEach(([g, label]) => nav.appendChild(h('div', { class: 'mcs-sgroup', 'data-group': g, role: 'group', 'aria-labelledby': 'mcsG-' + g },
      h('h3', { id: 'mcsG-' + g, text: label }), h('ul', { class: 'mcs-list', role: 'list' }))));
    const sec = h('section', { class: 'screen', id: 's-settings', 'aria-labelledby': 'mcsSetT' },
      h('div', { class: 'mcs' },
        h('div', { class: 'mcs-head mcs-sethead' }, h('div', null, h('h2', { id: 'mcsSetT', text: '설정' }), h('p', { text: '촬영 방식, 계정, 저장 방식을 바꿔요.' }))),
        h('div', { class: 'mcs-setwrap' }, nav, h('div', { class: 'mcs-setdetail' }))));
    $('main').appendChild(sec);
    screens.settings = sec;
    addPane({ id: 'shoot', title: '촬영', icon: 'options', group: 'shoot', order: 10, value: shootValue });
    addPane({ id: 'edition', title: '에디션', icon: 'edition', group: 'shoot', order: 20, value: () => edName(MC.state.edition), action: changeEdition });
    addPane({ id: 'event', title: '행사 모드', icon: 'event', group: 'shoot', order: 30, value: () => (eventOn() ? '켜짐' : '꺼짐'), when: () => !!(MC.event && typeof MC.event.open === 'function'),
      build: (b) => b.appendChild(h('div', { class: 'mcs-card' }, h('div', { id: 'mcsEvBody' }))), draw: drawEvent });
    addPane({ id: 'account', title: '계정', icon: 'account', group: 'account', order: 10, value: accValue,
      build: (b) => b.appendChild(h('div', { class: 'mcs-card' }, h('div', { id: 'mcsAccBody' }))), draw: drawAccount });
    addPane({ id: 'save', title: '저장', icon: 'save', group: 'photo', order: 20, value: () => (prefs.saveFmt === 'jpg' ? 'JPG' : 'PNG'),
      build: (b) => add(b, h('div', { class: 'mcs-card' }, h('h3', { text: '기본 저장 형식' }),
        h('p', { text: '꾸미기 화면의 큰 저장 버튼이 이 형식으로 저장해요.' }),
        h('div', { class: 'seg', id: 'mcsFmt', role: 'group', 'aria-label': '기본 저장 형식' },
          h('button', { type: 'button', 'data-v': 'png', text: 'PNG (선명하게)' }), h('button', { type: 'button', 'data-v': 'jpg', text: 'JPG (가볍게)' })))) });
    addPane({ id: 'sound', title: '소리', icon: 'sound', group: 'photo', order: 30, value: () => (MC.state.sound ? '카운트다운 켜짐' : '카운트다운 꺼짐'),
      build: (b) => add(b, h('div', { class: 'mcs-card' }, h('h3', { text: '카운트다운' }),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'mcsSnd2' }), ' 카운트다운 소리'),
        h('p', { id: 'mcsBgmNote', text: '배경 음악은 촬영 분위기를 위해 늘 함께 나와요.' }))) });
    addPane({ id: 'data', title: '데이터', icon: 'data', group: 'device', order: 10, value: () => (dataCount == null ? '' : `사진 ${dataCount}장`),
      build: (b) => b.appendChild(h('div', { class: 'mcs-card' }, h('div', { id: 'mcsDataBody' }))), draw: drawData });
    addPane({ id: 'app', title: '앱', icon: 'app', group: 'device', order: 20, value: appValue, when: appOK,
      build: (b) => b.appendChild(h('div', { id: 'mcsApp' })), draw: drawApp });
    addPane({ id: 'info', title: '정보', icon: 'info', group: 'device', order: 30, value: () => { const C = window.MC_CONFIG || {}; return C.APP_VERSION || C.version || ''; },
      build: (b) => b.appendChild(h('div', { class: 'mcs-card' }, h('div', { id: 'mcsInfoBody' }))), draw: drawInfo });
    $('#mcsSnd2').addEventListener('change', (e) => { setCheck('soundChk', e.target.checked); refreshRows(); });
    $$('#mcsFmt button').forEach((b) => b.addEventListener('click', () => { setSaveFormat(b.dataset.v); syncSettings(); toast(b.dataset.v === 'jpg' ? '이제 JPG로 저장해요' : '이제 PNG로 저장해요'); }));
    extraSections.splice(0).forEach((x) => mountSection(x));
    try { if (MC.backend && MC.backend.onUser) MC.backend.onUser(() => { if (onScreen('s-settings')) { drawAccount(); refreshRows(); } }); } catch (e) { /* ignore */ }
    try { if (MC.pwa && MC.pwa.onChange) MC.pwa.onChange(() => { if (onScreen('s-settings')) { drawApp(); refreshRows(); } }); } catch (e) { /* ignore */ }
    try { if (MC.billing && MC.billing.onChange) MC.billing.onChange(() => refreshRows()); } catch (e) { /* ignore */ }   // 요금제 row value
  }

  // MC.shell.addSettingsSection(title, node, {group, icon, order}): a page of its own, or a card inside the page of the same title
  function mountSection(x) {
    const same = Array.from(panes.values()).find((p) => !p.action && p.title === x.title);
    if (same) { same.body.appendChild(x.card); refreshRows(); return; }
    const k = KNOWN[x.title] || {};
    const o = x.opts || {};
    addPane({ id: o.id || 'x' + (paneSeq + 1), title: x.title, icon: o.icon || k.icon || 'more', group: o.group || k.group || 'more',
      order: o.order != null ? +o.order : (k.order != null ? k.order : undefined), value: o.value, when: o.when,
      build: (b) => b.appendChild(x.card) });
  }
  function addSettingsSection(title, node, opts) {
    title = String(title || '');
    const c = h('div', { class: 'mcs-card', role: 'group', 'aria-label': title }, node || null);
    const x = { title, node, opts: opts || {}, card: c };
    if (screens.settings) mountSection(x); else extraSections.push(x);
    return c;
  }

  function drawAccount() {
    const box = $('#mcsAccBody'); if (!box) return;
    box.innerHTML = '';
    const B = MC.backend, A = MC.auth;
    if (!B || !B.configured || !A) {
      add(box, h('p', { class: 'mcs-calm', text: '로그인은 준비하고 있어요. 지금은 로그인하지 않아도 모든 기능을 쓸 수 있어요.' }));
      return;
    }
    if (A.signedIn()) {
      const u = A.user(), p = (A.providerOf && A.providerOf(u)) || 'user';
      const av = h('span', { class: 'mca-av p-' + p, html: A.icon ? A.icon(p) : '' });
      const lbl = (A.providers ? A.providers() : []).find((x) => x.id === p);
      add(box, h('div', { class: 'mcs-me' }, av, h('span', { style: 'min-width:0' }, h('b', { text: A.nameOf ? A.nameOf(u) : '내 계정' }), h('small', { text: lbl ? lbl.label + '로 로그인했어요' : '로그인했어요' }))),
        h('div', { class: 'mcs-row' },
          h('button', { class: 'secondary', type: 'button', text: '로그아웃', onclick: () => A.signOut() }),
          h('button', { class: 'secondary', type: 'button', text: '계정 관리 · 삭제', onclick: () => A.open() })));
      return;
    }
    add(box, h('p', { text: '로그인하면 이 기기 갤러리가 계정별로 나뉘고, 이용권을 다른 기기에서도 쓸 수 있어요. 로그인하지 않아도 촬영은 그대로 할 수 있어요.' }));
    const list = h('div', { class: 'mcs-login' });
    (A.providers ? A.providers() : [{ id: 'apple', button: 'Apple로 로그인' }, { id: 'google', button: 'Google 계정으로 로그인' }, { id: 'kakao', button: '카카오 로그인' }]).forEach((p) => {
      const b = h('button', { class: 'mca-btn p-' + p.id, type: 'button', html: A.icon ? A.icon(p.id) : '' });
      b.appendChild(document.createTextNode(p.button));
      // auth.js's own sheet shows progress and errors; signIn() opens the popup inside this same click
      b.addEventListener('click', () => { A.open(); A.signIn(p.id); });
      list.appendChild(b);
    });
    add(box, list);
  }

  function drawEvent() {
    const box = $('#mcsEvBody'); if (!box) return;
    box.innerHTML = '';
    if (!MC.event || typeof MC.event.open !== 'function') { add(box, h('p', { text: '이 버전에서는 행사 모드를 쓸 수 없어요.' })); return; }
    const o = MC.event.options ? MC.event.options() : { on: MC.event.isOn() };
    add(box, 
      h('p', { text: '손님이 쓰는 동안 메뉴를 숨기고, 다 찍으면 처음 화면으로 돌아가요. 끌 때는 관리자 PIN이 필요해요.' }),
      h('div', { class: 'mcs-kv' }, h('span', { text: '상태' }), h('span', { class: 'mcs-status' + (o.on ? ' on' : ''), text: o.on ? '켜져 있어요' : '꺼져 있어요' })),
      h('div', { class: 'mcs-kv' }, h('span', { text: '아무도 안 쓰면 처음으로' }), h('b', { text: (o.idle || 60) + '초' })),
      h('div', { class: 'mcs-kv' }, h('span', { text: '프레임 고정' }), h('b', { text: o.lock ? '고정해요' : '손님이 골라요' })),
      h('div', { class: 'mcs-row', style: 'margin-top:12px' },
        h('button', { class: 'primary', type: 'button', text: '🔒 행사 모드 켜기', onclick: () => MC.event.open() }),
        MC.gallery && MC.gallery.open ? h('button', { class: 'secondary', type: 'button', text: '📲 손님 폰으로 찍기', onclick: () => MC.gallery.open() }) : null),
      h('p', { class: 'small', text: 'PIN, 시간, 프레임 고정은 켤 때 나오는 창에서 정해요. 행사 맞춤 프레임과 행사 앨범은 함께 탭에 있어요.' }));
  }

  async function drawData() {
    const box = $('#mcsDataBody'); if (!box) return;
    const lib = L();
    const n = lib && lib.available ? await lib.count({ all: true }) : 0;
    const frames = MC._studio && MC._studio.count ? MC._studio.count() : 0;
    const est = lib ? await lib.estimate() : { usage: 0, quota: 0 };
    const kept = lib ? await lib.persisted() : false;
    box.innerHTML = '';
    add(box, 
      h('div', { class: 'mcs-kv' }, h('span', { text: '갤러리 사진 (이 기기)' }), h('b', { text: n + '장' })),
      h('div', { class: 'mcs-kv' }, h('span', { text: '저장한 프레임' }), h('b', { text: frames + '개' })),
      est.quota ? h('div', { class: 'mcs-kv' }, h('span', { text: '쓰는 공간' }), h('b', { text: `${fmtBytes(est.usage)} / 약 ${fmtBytes(est.quota)}` })) : null,
      h('div', { class: 'mcs-row', style: 'margin-top:12px' },
        lib && lib.available && !kept && navigator.storage && navigator.storage.persist ? h('button', { class: 'secondary', type: 'button', text: '오래 보관 요청하기',
          onclick: async () => { const ok = await lib.persist(); toast(ok ? '이 기기가 사진을 지우지 않고 보관해요' : '브라우저가 요청을 받아 주지 않았어요'); drawData(); } }) : null,
        h('button', { class: 'secondary mcs-linkdanger', type: 'button', text: '갤러리 모두 지우기', disabled: n ? null : true, onclick: async () => {
          if (!(await confirmBox(`갤러리 사진 ${n}장을 모두 지울까요?`, '이 기기에 보관된 모든 계정의 갤러리 사진을 지워요. 되돌릴 수 없어요. 사진첩에 저장한 사진은 그대로 남아요.', '모두 지우기', true))) return;
          await lib.clear({ all: true }); toast('갤러리를 비웠어요'); drawData();
        } }),
        h('button', { class: 'secondary mcs-linkdanger', type: 'button', text: '저장한 프레임 지우기', disabled: frames ? null : true, onclick: async () => {
          if (!(await confirmBox(`저장한 프레임 ${frames}개를 지울까요?`, '내 프레임 목록과 프레임 그림을 지워요. 지금 쓰고 있는 프레임은 그대로예요.', '지우기', true))) return;
          const r = MC._studio.clearFrames(); if (r !== false) toast('저장한 프레임을 지웠어요'); drawData();
        } })),
      kept ? h('p', { class: 'small', text: '이 기기가 갤러리를 지우지 않고 보관하도록 설정돼 있어요.' }) : null);
  }

  function drawApp() {
    const box = $('#mcsApp'); if (!box) return;
    box.innerHTML = '';
    const P = MC.pwa; if (!P || !P.state) return;
    let s = {}; try { s = P.state() || {}; } catch (e) { return; }
    if (!s.supported && !s.canInstall && !s.updateReady) return;
    const kids = [];
    if (s.standalone) kids.push(h('p', { text: '앱으로 설치해서 쓰고 있어요.' }));
    else if (s.canInstall) kids.push(h('p', { text: '홈 화면에 추가하면 앱처럼 바로 열려요.' }), h('div', { class: 'mcs-row' }, h('button', { class: 'secondary', type: 'button', text: '📲 앱으로 설치', onclick: () => P.install() })));
    else kids.push(h('p', { text: '이 브라우저에서는 설치 메뉴가 없어요.' }));
    if (s.updateReady) kids.push(h('div', { class: 'mcs-row', style: 'margin-top:8px' }, h('button', { class: 'primary', type: 'button', text: '새 버전으로 바꾸기', onclick: () => P.applyUpdate() })));
    box.appendChild(h('div', { class: 'mcs-card', id: 'mcsAppC' }, ...kids));
  }

  function drawInfo() {
    const box = $('#mcsInfoBody'); if (!box) return;
    const C = window.MC_CONFIG || {};
    const ver = C.APP_VERSION || C.version || '';
    box.innerHTML = '';
    add(box, h('div', { class: 'mcs-kv' }, h('span', { text: '버전' }), h('b', { text: ver ? ver + (C.BUILD ? ` (${C.BUILD})` : '') : '—' })),
      h('div', { class: 'mcs-links' },
        h('a', { href: 'privacy.html', target: '_blank', rel: 'noopener', text: '개인정보처리방침' }),
        h('a', { href: 'terms.html', target: '_blank', rel: 'noopener', text: '이용약관' }),
        h('a', { href: 'support.html', target: '_blank', rel: 'noopener', text: '고객 지원' })));
  }

  function syncSettings() {
    if (!screens.settings) return;
    $('#mcsSnd2').checked = !!MC.state.sound;
    $$('#mcsFmt button').forEach((b) => { const on = b.dataset.v === prefs.saveFmt; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
    // every page is drawn (cheap; other modules and the row values read them); 촬영's previews only when it is open
    panes.forEach((p) => { if (p.id !== 'shoot' && typeof p.draw === 'function') { try { p.draw(); } catch (e) { console.warn('[shell] settings page', e); } } });
    if (curPane === 'shoot') syncOptions();
    else if (!curPane && twoPane()) openPane(firstPane(), { focus: false });
    countData();
    refreshRows();
  }
  async function countData() {
    try { const lib = L(); dataCount = lib && lib.available ? await lib.count({ all: true }) : null; } catch (e) { dataCount = null; }
    refreshRows();
  }

  /* ================= 기본 저장 형식 ================= */
  // The core's big save button is PNG and "JPG로 저장" is JPG. With JPG as default the two buttons swap roles.
  let coreSave = null;
  function applySaveFormat() {
    const sb = $('#saveBtn'), jb = $('#jpgBtn');
    if (!sb || !jb) return;
    if (!coreSave) coreSave = { png: sb.onclick, jpg: jb.onclick };
    if (!coreSave.png || !coreSave.jpg) return;
    const jpg = prefs.saveFmt === 'jpg';
    sb.onclick = jpg ? coreSave.jpg : coreSave.png;
    jb.onclick = jpg ? coreSave.png : coreSave.jpg;
    sb.textContent = jpg ? '💾 사진 저장하기 (JPG)' : '💾 사진 저장하기 (PNG)';
    jb.textContent = jpg ? 'PNG로 저장' : 'JPG로 저장';
  }
  function setSaveFormat(f) { prefs.saveFmt = f === 'jpg' ? 'jpg' : 'png'; savePrefs(); applySaveFormat(); }
  function onKey(e) {
    if (!(e.ctrlKey || e.metaKey) || String(e.key).toLowerCase() !== 's') return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || !onScreen('s-edit')) return;
    if (fg) { e.preventDefault(); e.stopPropagation(); toast('프레임 만들기에서는 사진을 저장하지 않아요. 촬영한 뒤 저장해 주세요'); return; }
    if (prefs.saveFmt === 'jpg' && coreSave && coreSave.jpg) { e.preventDefault(); e.stopPropagation(); coreSave.jpg.call($('#jpgBtn'), e); }
  }

  /* ================= 홈 (s-intro): clean — hero, 📸, one quiet edition line ================= */
  // Cards from MC.shell.addHomeCard go to the 함께 tab unless they ask for tab:'home' (then #slotIntro) or tab:'settings'
  // (a row in 설정 > 더 보기, or the group they name). A raw <button> that a module drops into #slotIntro is moved to
  // 함께 > 더 즐기기, so the home stays clean; non-button nodes (e.g. the 손님 폰 banner on guest phones) stay.
  const LEGACY = { 'mcev-entry': { group: 'event', order: 1 }, 'mcg-hostbtn': { group: 'event', order: 2 }, 'duo-entry': { group: 'friends', order: 1 } };
  const TGROUPS = [['friends', '친구와', '멀리 있어도 한 프레임에 같이 담아요.'], ['event', '행사', '결혼식·교회·회사 행사에서 손님을 맞아요.'], ['more', '더 즐기기', '']];
  const homeCards = new Map();          // id → {opts, el}
  let edLine = null, slotMo = null, moving = false;

  function buildHome() {
    const intro = $('#s-intro .intro'), slot = $('#slotIntro');
    if (!intro) return;
    const row = $('#startBtn') ? $('#startBtn').parentNode : null;
    const edTx = h('span', { id: 'mcsEdName' });
    edLine = h('div', { class: 'mcs-edline', id: 'mcsEdLine' }, edTx,
      h('span', { 'aria-hidden': 'true', text: '·' }),
      h('button', { class: 'linkbtn', type: 'button', id: 'mcsEdChange', text: '에디션 바꾸기', onclick: changeEdition }));
    if (row && row.parentNode) row.parentNode.insertBefore(edLine, row.nextSibling); else intro.appendChild(edLine);
    if (slot) {
      slot.setAttribute('role', 'group');
      slot.setAttribute('aria-label', '더 보기');
      try { slotMo = new MutationObserver(() => { if (!moving) adoptRaw(); }); slotMo.observe(slot, { childList: true }); } catch (e) { /* ignore */ }
      adoptRaw();
    }
  }
  function refreshHome() {
    if (!edLine) return;
    const t = $('#mcsEdName'); if (t) t.textContent = edName(MC.state.edition) + ' 에디션';
    updateHome();
  }
  function homeVisible() { return !isGuest() && !eventOn(); }
  function updateHome() {
    if (edLine) { const v = homeVisible(); if (edLine.hidden === v) edLine.hidden = !v; }
    homeCards.forEach((c) => { if (c.el) { const v = cardVisible(c); const box = c.li || c.el; if (box.hidden === v) box.hidden = !v; } });
    if (screens.together) TGROUPS.forEach(([g]) => {
      const box = $(`.mcs-tgroup[data-group="${g}"]`, screens.together); if (!box) return;
      const any = $$('.mcs-tgrid > *', box).some((el) => !el.hidden);
      if (box.hidden === any) box.hidden = !any;
    });
    if (screens.settings) refreshRows();
  }
  function cardVisible(c) {
    const o = c.opts;
    if (isGuest() && !o.showForGuest) return false;
    if (eventOn() && !o.showInEvent) return false;
    if (typeof o.when === 'function') { try { if (!o.when()) return false; } catch (e) { return false; } }
    return true;
  }

  // a raw button in #slotIntro (older modules, or a module loaded without MC.shell.addHomeCard) → 함께
  function adoptRaw() {
    const slot = $('#slotIntro'); if (!slot || !screens.together) return;
    const raws = Array.from(slot.children).filter((el) => el.tagName === 'BUTTON' && !el.dataset.homeCard);
    if (!raws.length) return;
    moving = true;
    try {
      raws.forEach((el) => {
        const k = Object.keys(LEGACY).find((c) => el.classList.contains(c));
        const L0 = k ? LEGACY[k] : { group: 'more', order: 90 };
        el.classList.add('mcs-hcard', 'mcs-raw');
        el.dataset.order = String(L0.order);
        el.style.order = String(L0.order);
        placeInGroup(el, L0.group, L0.order);
      });
    } finally { if (slotMo) slotMo.takeRecords(); moving = false; }
    updateHome();
  }

  /* ================= 함께 (s-together) ================= */
  function buildTogether() {
    const sec = h('section', { class: 'screen', id: 's-together', 'aria-labelledby': 'mcsTogT' },
      h('div', { class: 'mcs' },
        h('div', { class: 'mcs-head' }, h('div', null, h('h2', { id: 'mcsTogT', text: '함께' }), h('p', { text: '친구와 같이 찍거나, 행사에서 손님을 맞아요.' }))),
        TGROUPS.map(([g, label, lead]) => h('div', { class: 'mcs-tgroup', 'data-group': g, role: 'group', 'aria-labelledby': 'mcsTG-' + g, hidden: true },
          h('h3', { id: 'mcsTG-' + g, text: label }), lead ? h('p', { text: lead }) : null, h('div', { class: 'mcs-tgrid' })))));
    $('main').appendChild(sec);
    screens.together = sec;
  }
  function placeInGroup(el, group, order) {
    if (!screens.together) return;
    const box = $(`.mcs-tgroup[data-group="${group}"] .mcs-tgrid`, screens.together) || $('.mcs-tgroup[data-group="more"] .mcs-tgrid', screens.together);
    const after = Array.from(box.children).find((x) => x !== el && (+x.dataset.order || 0) > order);
    if (el.parentNode !== box || el.nextElementSibling !== after) box.insertBefore(el, after || null);
  }

  /* ---- MC.shell.addHomeCard ---- */
  function renderCard(c) {
    const o = c.opts;
    const el = c.el || h('button', { type: 'button', class: 'secondary mcs-hcard' });
    el.className = 'secondary mcs-hcard' + (o.className ? ' ' + o.className : '');
    el.dataset.homeCard = o.id;
    el.dataset.order = String(o.order);
    el.dataset.tab = o.tab;
    el.style.order = String(o.order);
    el.innerHTML = '';
    const ico = h('span', { class: 'mcs-hico', 'aria-hidden': 'true' });
    if (o.icon && typeof o.icon === 'object' && o.icon.nodeType) ico.appendChild(o.icon.cloneNode(true));
    else ico.textContent = String(o.icon == null ? '✨' : o.icon);
    const tt = h('span', { class: 'mcs-htt' }, h('span', { text: String(o.title || '') }),
      o.badge ? h('span', { class: 'mcs-hbadge', text: String(o.badge) }) : null);
    const tx = h('span', { class: 'mcs-htx' }, tt, o.desc ? h('span', { class: 'mcs-hdesc', text: String(o.desc) }) : null);
    el.append(ico, tx, h('span', { class: 'mcs-hchev', 'aria-hidden': 'true', html: ICONS.chev }));
    if (o.label) el.setAttribute('aria-label', String(o.label)); else el.removeAttribute('aria-label');
    el.disabled = !!o.disabled;
    if (!c.el) el.addEventListener('click', (e) => runCard(el.dataset.homeCard, e));
    c.el = el;
    return el;
  }
  function runCard(id, e) {
    const cur = homeCards.get(id);
    if (!cur || typeof cur.opts.onClick !== 'function') return;
    try { const r = cur.opts.onClick(e); if (r && typeof r.catch === 'function') r.catch((err) => console.warn('[shell] card', err)); }
    catch (err) { console.warn('[shell] card', err); }
  }
  // tab:'settings' → a row in the settings list that runs onClick
  function settingsRow(c) {
    const o = c.opts, pid = 'card-' + o.id;
    const old = panes.get(pid);
    if (old && old.li) old.li.remove();
    panes.delete(pid);
    const p = addPane({ id: pid, title: String(o.title || ''), icon: o.icon, group: o.group || 'more', order: o.order, value: o.desc || '',
      when: () => cardVisible(c), action: () => runCard(o.id) });
    c.el = p.row; c.li = p.li;
  }
  function mountCard(c) {
    const o = c.opts;
    if (o.tab === 'settings') { if (screens.settings) settingsRow(c); return; }
    if (o.tab === 'home') {
      const slot = $('#slotIntro'); if (!slot) return;
      renderCard(c);
      moving = true;
      try {
        const after = Array.from(slot.children).find((x) => x !== c.el && x.dataset.homeCard && (+x.dataset.order || 0) > o.order);
        if (c.el.parentNode !== slot || c.el.nextElementSibling !== after) slot.insertBefore(c.el, after || null);
      } finally { if (slotMo) slotMo.takeRecords(); moving = false; }
    } else {
      if (!screens.together) return;
      renderCard(c);
      placeInGroup(c.el, TGROUPS.some(([g]) => g === o.group) ? o.group : 'more', o.order);
    }
    updateHome();
  }
  function normTab(t) { return t === 'home' || t === 'settings' ? t : 'together'; }
  function addHomeCard(opts) {
    opts = Object.assign({}, opts || {});
    const id = String(opts.id || '').trim();
    if (!id) throw new Error('MC.shell.addHomeCard: id is required');
    if (!opts.title) throw new Error('MC.shell.addHomeCard: title is required');
    opts.id = id;
    opts.order = Number.isFinite(+opts.order) && opts.order !== null && opts.order !== '' ? +opts.order : 50;
    opts.tab = normTab(opts.tab);
    opts.group = opts.group ? String(opts.group) : (opts.tab === 'settings' ? 'more' : 'more');
    let c = homeCards.get(id);
    if (c) {
      const moved = c.opts.tab !== opts.tab;
      if (moved) unmountCard(c);
      c.opts = opts;
    } else { c = { opts, el: null, li: null }; homeCards.set(id, c); }
    if (ready || screens.together) mountCard(c);
    return handleOf(id);
  }
  function unmountCard(c) {
    if (c.opts.tab === 'settings') { const p = panes.get('card-' + c.opts.id); if (p && p.li) p.li.remove(); panes.delete('card-' + c.opts.id); }
    else if (c.el) c.el.remove();
    c.el = null; c.li = null;
  }
  function handleOf(id) {
    return {
      id,
      get el() { const c = homeCards.get(id); return c ? c.el : null; },
      update(patch) {
        const c = homeCards.get(id); if (!c) return;
        const next = Object.assign({}, c.opts, patch || {}, { id });
        if (patch && 'order' in patch) next.order = +patch.order || 0;
        next.tab = normTab(next.tab);
        if (next.tab !== c.opts.tab) unmountCard(c);
        c.opts = next;
        if (ready || screens.together) mountCard(c);
      },
      remove() { removeHomeCard(id); }
    };
  }
  function removeHomeCard(id) {
    const c = homeCards.get(String(id)); if (!c) return false;
    homeCards.delete(String(id));
    unmountCard(c);
    updateHome();
    return true;
  }

  /* ================= camera panel: ⚙︎ 촬영 옵션 ================= */
  let camLink = null;
  function buildCamLink() {
    const slot = $('#slotCam'); if (!slot) return;
    camLink = h('div', { class: 'mcs-camopts' }, h('span', { id: 'mcsCamSum' }),
      h('button', { class: 'linkbtn', type: 'button', id: 'mcsCamOpts', text: '⚙︎ 촬영 옵션', 'aria-label': '촬영 옵션 더 보기',
        onclick: () => { if (shootingNow()) return; lastShoot = 's-cam'; go('settings', { pane: 'shoot', back: 'cam', fromBar: true }); } }));
    slot.insertBefore(camLink, slot.firstChild);
    refreshCamLink();
  }
  function refreshCamLink() {
    const t = $('#mcsCamSum'); if (!t) return;
    const bits = [];
    try { if (MC.motion && MC.motion.on) bits.push('움직이는 네컷 ' + (MC.motion.on() ? '켬' : '끔')); } catch (e) { /* ignore */ }
    try { if (MC.pose && MC.pose.on) bits.push('포즈 가이드 ' + (MC.pose.on() ? '켬' : '끔')); } catch (e) { /* ignore */ }
    t.textContent = bits.join(' · ');
  }

  /* ================= wiring ================= */
  MC.hooks.onShow.push((id) => {
    if (fg && id !== 's-edit') exitFramegen();
    if (id === 's-frametab') mountFrameTab();
    if (SHOOT_SCREENS.includes(id) && !(id === 's-edit' && fg)) lastShoot = id;
    if (id !== 's-settings' && paneBack) { paneBack = null; if (screens.settings) screens.settings.classList.remove('mcs-fromcam'); }
    if (id === 's-settings') syncSettings();
    else if (id === 's-library') refreshLibrary();
    else if (id === 's-intro') refreshHome();
    else if (id === 's-together') updateHome();
    else if (id === 's-cam') refreshCamLink();
    if (id !== 's-library' && viewer) closeViewer();
    if (ready) Promise.resolve().then(update);
  });
  MC.hooks.onReset.push(() => { if (ready) Promise.resolve().then(update); });

  MC.onReady(() => {
    try {
      let rt;
      addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { update(); if (onScreen('s-settings') && twoPane() && !curPane) openPane(firstPane()); }, 150); });
    } catch (e) { /* ignore */ }
    const st = document.createElement('style'); st.id = 'mcs-css'; st.textContent = CSS;
    (document.head || document.body).appendChild(st);
    if (!$('main')) return;
    buildBar();
    buildLibrary();
    buildTogether();
    buildSettings();
    buildOptions();
    buildFrameTab();
    buildFramegenUI();
    buildHome();
    buildCamLink();
    homeCards.forEach((c) => mountCard(c));
    applySaveFormat();
    document.addEventListener('keydown', onKey);   // document bubble phase: before the core's window listener
    // pwa.js has its own header install button; 설정 > 앱 covers it now and the header is full on phones
    const pwaOff = () => { try { if (MC.pwa && MC.pwa.setHeaderButton) MC.pwa.setHeaderButton(false); } catch (e) { /* ignore */ } };
    pwaOff(); setTimeout(pwaOff, 0);
    // shooting / countdown / 행사 모드 / 같이 찍기 changes
    try {
      const mo = new MutationObserver(() => update());
      mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
      const sb = $('#shootBtn'), cnt = $('#count');
      if (sb) mo.observe(sb, { attributes: true, attributeFilter: ['disabled'] });
      if (cnt) mo.observe(cnt, { childList: true, characterData: true, subtree: true });
    } catch (e) { /* ignore */ }
    // motion.js / pose.js toggles → the camera panel summary
    document.addEventListener('change', (e) => { const t = e.target; if (t && /^(mcm|mcp)/.test(t.id || '')) setTimeout(() => { refreshCamLink(); refreshRows(); }, 0); }, true);
    setInterval(() => { if (onScreen('s-cam') || (bar && !bar.hidden && shootingNow())) update(); }, 500);
    ready = true;
    update();
    if (onScreen('s-intro')) refreshHome();
  });

  function openSettings(pane, opts) { go('settings', Object.assign({ fromBar: true }, opts || {}, { pane: pane || 'shoot' })); }

  MC.shell = {
    go, update, tab: activeTab, openSettings,
    frameEditor: () => { if (eventOn() || shootingNow()) return; stopCamIfIdle(); enterFramegen(); update(); },
    addHomeCard, removeHomeCard,
    homeCards: () => Array.from(homeCards.values()).map((c) => ({ id: c.opts.id, title: c.opts.title, order: c.opts.order, tab: c.opts.tab, group: c.opts.group,
      visible: !!(c.el && !(c.li || c.el).hidden) })),
    saveFormat: () => prefs.saveFmt, setSaveFormat,
    addViewerAction,
    addShootOption(title, node) {
      const c = h('div', { class: 'mcs-card', role: 'group', 'aria-label': String(title || '') }, h('h3', { text: String(title || '') }), node || null);
      extraOpts.push(c);
      const more = $('#mcsOptMore'); if (more) more.appendChild(c);
      return c;
    },
    addSettingsSection,
    _t: { unmountFrameTab, refreshHome, updateHome, enterFramegen, exitFramegen, syncOptions, refreshLibrary, syncSettings, openPane, closePane, refreshRows,
      isFramegen: () => !!fg, lastShoot: () => lastShoot, pane: () => curPane, paneBack: () => paneBack, reduceMotion, adoptRaw }
  };
})();

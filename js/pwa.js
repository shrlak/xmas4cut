// Moment Cut — installable web app (PWA): service worker registration, update toast, "앱으로 설치".
// Web only. Inside the Capacitor app (window.Capacitor.isNativePlatform()) this does nothing at all.
//
// API (for js/shell.js settings screen etc.):
//   MC.pwa.canInstall()      → true when an install action is available (Chrome/Edge prompt, or iOS 홈 화면 추가 안내)
//   MC.pwa.install()         → Promise<'accepted'|'dismissed'|'ios-help'|'unavailable'>
//   MC.pwa.isStandalone()    → true when running as the installed app
//   MC.pwa.onChange(fn)      → fn(state) on every change; returns an unsubscribe function. state = MC.pwa.state()
//   MC.pwa.state()           → {supported, standalone, canInstall, installKind:'prompt'|'ios'|'inapp'|null, updateReady, registered}
//   MC.pwa.hasUpdate(), MC.pwa.applyUpdate(), MC.pwa.checkForUpdate()
//   MC.pwa.showInstallHelp() → the iOS / in-app-browser instructions sheet
//   MC.pwa.setHeaderButton(bool) → show/hide this module's own header button (default on)
// Debug: ?nosw=1 unregisters the service worker and clears its caches.
(() => {
  'use strict';
  const MC = window.MC;
  const W = window;
  const nav = W.navigator || {};

  const isNative = () => { try { return !!(W.Capacitor && W.Capacitor.isNativePlatform && W.Capacitor.isNativePlatform()); } catch (e) { return false; } };
  const NATIVE = isNative();

  const ua = String(nav.userAgent || '');
  const IOS = /iPad|iPhone|iPod/.test(ua) || (nav.platform === 'MacIntel' && (nav.maxTouchPoints || 0) > 1);
  const INAPP = /KAKAOTALK|Instagram|FBAN|FBAV|FB_IAB|Line\/|NAVER\(inapp|DaumApps|everytimeApp|; wv\)/i.test(ua);
  const secure = () => {
    const l = W.location || {};
    return l.protocol === 'https:' || l.hostname === 'localhost' || l.hostname === '127.0.0.1' || l.hostname === '[::1]';
  };
  const swSupported = () => !NATIVE && secure() && !!(nav.serviceWorker && nav.serviceWorker.register);

  const isStandalone = () => {
    if (NATIVE) return false;
    try {
      if (nav.standalone === true) return true;
      const mm = W.matchMedia;
      if (mm) for (const m of ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay']) if (mm(`(display-mode: ${m})`).matches) return true;
    } catch (e) {}
    return false;
  };

  let deferred = null;          // BeforeInstallPromptEvent
  let reg = null;
  let waiting = null;
  let reloading = false;
  let userAskedUpdate = false;
  let headerOn = true;
  let lastCheck = 0;
  const subs = new Set();

  const installKind = () => {
    if (NATIVE || isStandalone()) return null;
    if (deferred) return 'prompt';
    if (IOS && INAPP) return 'inapp';
    if (IOS) return 'ios';
    return null;
  };
  const state = () => ({
    supported: swSupported(), standalone: isStandalone(), canInstall: !!installKind(), installKind: installKind(),
    updateReady: !!waiting, registered: !!reg
  });
  const emit = () => {
    const s = state();
    subs.forEach((fn) => { try { fn(s); } catch (e) { console.warn(e); } });
    syncHeader();
  };

  // ---------- UI ----------
  let styled = false;
  function css() {
    if (styled || !W.document) return;
    styled = true;
    const st = document.createElement('style');
    st.textContent = `
.mcpwa-up{position:fixed;left:50%;bottom:calc(84px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:9998;display:flex;align-items:center;gap:10px;
  background:rgba(14,20,46,.96);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);border:1px solid var(--mc-border-strong,rgba(255,255,255,.24));
  color:var(--mc-text,#f7f3ec);border-radius:999px;padding:8px 8px 8px 16px;font:inherit;font-size:14px;box-shadow:0 10px 30px rgba(0,0,0,.35);max-width:calc(100vw - 24px)}
.mcpwa-up button{font:inherit;font-size:13px;font-weight:600;border:0;border-radius:999px;padding:8px 14px;cursor:pointer;background:var(--mc-gold,#f2c14e);color:var(--mc-on-gold,#2a1d00)}
.mcpwa-up .x{background:transparent;color:var(--mc-muted,#b6bdd5);padding:8px 10px}
.mcpwa-sheet{position:fixed;inset:0;z-index:9999;display:grid;place-items:end center;background:var(--mc-scrim,rgba(4,7,22,.74))}
.mcpwa-sheet>div{width:min(460px,100%);background:var(--mc-elevated,#141b42);color:var(--mc-text,#f7f3ec);border:1px solid var(--mc-border,rgba(255,255,255,.12));
  border-radius:20px 20px 0 0;padding:22px 22px calc(22px + env(safe-area-inset-bottom,0px));font:inherit}
.mcpwa-sheet h3{margin:0 0 10px;font-size:18px}.mcpwa-sheet ol{margin:0 0 16px;padding-left:20px;line-height:1.7;color:var(--mc-muted,#b6bdd5)}
.mcpwa-sheet b{color:var(--mc-text,#f7f3ec)}.mcpwa-sheet .primary{width:100%}
@media (min-width:700px){.mcpwa-sheet{place-items:center}.mcpwa-sheet>div{border-radius:20px}}`;
    document.head.appendChild(st);
  }

  let upEl = null;
  function showUpdateToast() {
    if (!W.document || !document.body || upEl) return;
    css();
    upEl = document.createElement('div');
    upEl.className = 'mcpwa-up';
    upEl.setAttribute('role', 'status');
    upEl.innerHTML = '<span>새 버전이 있어요</span><button type="button" class="go">새로고침</button><button type="button" class="x" aria-label="닫기">✕</button>';
    upEl.querySelector('.go').onclick = () => applyUpdate();
    upEl.querySelector('.x').onclick = () => { upEl.remove(); upEl = null; };
    document.body.appendChild(upEl);
  }

  function showInstallHelp() {
    if (!W.document || !document.body) return;
    css();
    const kind = installKind();
    const wrap = document.createElement('div');
    wrap.className = 'mcpwa-sheet';
    const steps = kind === 'inapp'
      ? '<h3>Safari에서 열어 주세요</h3><ol><li>오른쪽 아래(또는 위) <b>⋯</b> 메뉴를 눌러요</li><li><b>Safari로 열기</b>(다른 브라우저로 열기)를 골라요</li><li>Safari에서 <b>공유 → 홈 화면에 추가</b>를 눌러요</li></ol>'
      : '<h3>홈 화면에 추가하기</h3><ol><li>Safari 아래(또는 주소창 옆)의 <b>공유</b> 버튼을 눌러요</li><li>목록에서 <b>홈 화면에 추가</b>를 골라요</li><li>오른쪽 위 <b>추가</b>를 누르면 앱처럼 열 수 있어요</li></ol>';
    wrap.innerHTML = `<div role="dialog" aria-modal="true">${steps}<button type="button" class="primary">알겠어요</button></div>`;
    const close = () => wrap.remove();
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
    wrap.querySelector('button').onclick = close;
    document.body.appendChild(wrap);
    wrap.querySelector('button').focus();
  }

  let hdrBtn = null;
  const HOME_SCREENS = new Set(['s-edition', 's-intro']);
  let curScreen = 's-edition';
  function syncHeader() {
    if (!W.document) return;
    const slot = document.getElementById('slotHeader');
    if (!slot) return;
    const want = headerOn && !!installKind() && HOME_SCREENS.has(curScreen);
    if (want && !hdrBtn) {
      hdrBtn = document.createElement('button');
      hdrBtn.type = 'button';
      hdrBtn.className = 'iconbtn';
      hdrBtn.id = 'mcInstallBtn';
      hdrBtn.title = '홈 화면이나 컴퓨터에 앱으로 설치';
      hdrBtn.textContent = '⬇ 앱으로 설치';
      hdrBtn.onclick = () => install();
      slot.appendChild(hdrBtn);
    } else if (!want && hdrBtn) {
      hdrBtn.remove(); hdrBtn = null;
    }
  }

  // ---------- install ----------
  async function install() {
    const kind = installKind();
    if (kind === 'prompt' && deferred) {
      const ev = deferred;
      deferred = null;                 // a prompt can be used once
      try {
        await ev.prompt();
        const choice = await ev.userChoice;
        emit();
        return choice && choice.outcome === 'accepted' ? 'accepted' : 'dismissed';
      } catch (e) { emit(); return 'dismissed'; }
    }
    if (kind === 'ios' || kind === 'inapp') { showInstallHelp(); return 'ios-help'; }
    return 'unavailable';
  }

  // ---------- updates ----------
  const busy = () => {
    try {
      const s = MC && MC.state;
      if (!s) return false;
      return !!s.shooting || (Array.isArray(s.shots) && s.shots.some(Boolean));
    } catch (e) { return false; }
  };
  function applyUpdate() {
    if (!waiting) return false;
    if (busy() && !W.confirm('새로고침하면 지금 찍은 사진이 사라져요. 먼저 저장했나요?\n계속하려면 확인을 눌러 주세요.')) return false;
    userAskedUpdate = true;
    try { waiting.postMessage({ type: 'SKIP_WAITING' }); } catch (e) { return false; }
    return true;
  }
  function track(r) {
    reg = r;
    const setWaiting = (w) => { waiting = w; showUpdateToast(); emit(); };
    if (r.waiting && nav.serviceWorker.controller) setWaiting(r.waiting);
    r.addEventListener('updatefound', () => {
      const nw = r.installing;
      if (!nw) return;
      nw.addEventListener('statechange', () => {
        // installed + an existing controller = an update (not the very first install)
        if (nw.state === 'installed' && nav.serviceWorker.controller) setWaiting(nw);
      });
    });
  }
  function checkForUpdate(force) {
    if (!reg) return;
    const now = Date.now();
    if (!force && now - lastCheck < 30 * 60 * 1000) return;
    lastCheck = now;
    try { const p = reg.update(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
  }

  async function killSwitch() {
    try {
      const regs = await nav.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
      if (W.caches) { const keys = await caches.keys(); await Promise.all(keys.filter((k) => k.startsWith('momentcut-')).map((k) => caches.delete(k))); }
    } catch (e) {}
  }

  function register() {
    if (!swSupported()) return Promise.resolve(null);
    let params;
    try { params = new URLSearchParams(W.location.search); } catch (e) { params = new URLSearchParams(''); }
    if (params.has('nosw')) return killSwitch().then(() => null);
    nav.serviceWorker.addEventListener('controllerchange', () => {
      if (!userAskedUpdate || reloading) return;  // first install claims the page: no reload needed
      reloading = true;
      W.location.reload();
    });
    return nav.serviceWorker.register('sw.js', { scope: './' }).then((r) => {
      track(r); emit();
      lastCheck = Date.now();
      return r;
    }).catch((e) => { console.warn('[pwa] service worker not registered', e); return null; });
  }

  // ---------- wiring ----------
  const api = {
    canInstall: () => !!installKind(),
    install,
    isStandalone,
    onChange(fn) { if (typeof fn === 'function') subs.add(fn); return () => subs.delete(fn); },
    state,
    hasUpdate: () => !!waiting,
    applyUpdate,
    checkForUpdate: () => checkForUpdate(true),
    showInstallHelp,
    setHeaderButton(on) { headerOn = !!on; syncHeader(); },
    native: NATIVE,
    _register: register
  };
  if (MC) MC.pwa = api; else W.MCPWA = api;

  if (NATIVE) return;   // nothing else inside the native app: no service worker, no install button

  W.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();            // show our own button instead of the mini-infobar
    deferred = e;
    emit();
  });
  W.addEventListener('appinstalled', () => {
    deferred = null;
    emit();
    try { MC && MC.toast && MC.toast('앱으로 설치했어요'); } catch (e) {}
  });
  try {
    const mq = W.matchMedia && W.matchMedia('(display-mode: standalone)');
    if (mq && mq.addEventListener) mq.addEventListener('change', emit);
  } catch (e) {}
  if (W.document) {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(false); });
  }

  if (MC && MC.hooks && Array.isArray(MC.hooks.onShow)) MC.hooks.onShow.push((id) => { curScreen = id; syncHeader(); });
  if (MC && MC.onReady) MC.onReady(() => { syncHeader(); emit(); });

  // Register after load so the SW's precache doesn't compete with the first paint and camera start.
  if (W.document && document.readyState === 'complete') register();
  else W.addEventListener('load', () => register(), { once: true });
})();

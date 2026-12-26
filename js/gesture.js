/* Moment Cut — 동작 셔터 (hands-free shutter).
 *
 * Two optional modes, both off by default, switched in 설정 > 촬영 (MC.shell.addShootOption):
 *  - 손동작: a V sign (✌️) or an open palm (✋) held for about half a second presses the shutter. Runs on this device
 *    only, with the MediaPipe Gesture Recognizer (lib/mediapipe/, @mediapipe/tasks-vision 0.10.35, Apache-2.0; model
 *    lib/mediapipe/gesture_recognizer.task). Loaded lazily the first time it is needed; checks ~6 frames a second and
 *    only while the camera screen is open and nothing is counting down.
 *  - 말로: saying "김치" or "치즈" presses the shutter, through the browser's Web Speech API (hidden where it is missing).
 *    On Chrome the speech is sent to Google's servers for recognition; Safari may use Apple's. The UI says so.
 * "Pressing the shutter" = start the countdown when idle, or take the waiting shot in 수동 mode. It never fires during a
 * running countdown. Feedback: a chip at the bottom left of the camera preview (DOM only, never in the photo).
 *
 * Public: MC.gesture = { on(kind), setOn(kind, v), available(kind), state(), press(src), _t }
 *   kind 'hand' | 'voice'. Pref localStorage['momentcut:gesture:v1'] = {hand, voice}.
 */
(() => {
  'use strict';
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const KEY = 'momentcut:gesture:v1';
  const LIB = 'lib/mediapipe/';
  const MODEL = LIB + 'gesture_recognizer.task';
  const HOLD_MS = 500, FRAME_MS = 160, REARM_MS = 450, COOLDOWN_MS = 1400, MIN_SCORE = 0.6;
  const WORDS = /김치|김\s?치|치즈|kimchi|cheese/i;

  const $ = (s, r) => (r || document).querySelector(s);
  const onScreen = (id) => { try { return MC.onScreen ? MC.onScreen(id) : !!($('#' + id) && $('#' + id).classList.contains('active')); } catch (e) { return false; } };
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* ignore */ } };
  const st = () => MC.state || {};
  const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  function el(tag, props, kids) {
    const e = document.createElement(tag);
    for (const k in (props || {})) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k === 'text') e.textContent = v; else if (k === 'class') e.className = v; else if (k === 'html') e.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, ''); else e.setAttribute(k, v);
    }
    (kids || []).forEach((c) => c && e.append(c));
    return e;
  }

  /* ---------------- prefs / support ---------------- */
  function load() { try { const p = JSON.parse(localStorage.getItem(KEY) || 'null'); if (p) return { hand: !!p.hand, voice: !!p.voice }; } catch (e) { /* ignore */ } return { hand: false, voice: false }; }
  const P = load();
  function save() { try { localStorage.setItem(KEY, JSON.stringify(P)); } catch (e) { /* ignore */ } }
  const SR = () => window.SpeechRecognition || window.webkitSpeechRecognition || null;
  function simd() {
    try { return typeof WebAssembly === 'object' && WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])); } catch (e) { return false; }
  }
  const SUPPORT = { hand: null, voice: null };
  function available(kind) {
    if (kind === 'voice') { if (SUPPORT.voice == null) SUPPORT.voice = !!SR(); return SUPPORT.voice; }
    if (SUPPORT.hand == null) SUPPORT.hand = simd() && !!(window.HTMLVideoElement) && typeof Promise !== 'undefined';
    return SUPPORT.hand;
  }
  function on(kind) { return !!P[kind] && available(kind); }
  function setOn(kind, v) {
    if (kind !== 'hand' && kind !== 'voice') return;
    P[kind] = !!v; save();
    if (!P.hand) stopHand();
    if (!P.voice) stopVoice();
    syncUI(); update();
  }

  /* ---------------- shutter ---------------- */
  function countingDown() { const s = st(); return !!s.shooting && typeof s.manualResolve !== 'function'; }
  function ready() {
    return onScreen('s-cam') && !document.hidden && !document.body.classList.contains('duo-guest') &&
      !document.querySelector('.modal:not([hidden])') && !countingDown();
  }
  // → 'shot' | 'start' | 'busy' | 'not-cam'
  function press(src) {
    const s = st();
    if (!onScreen('s-cam') || document.body.classList.contains('duo-guest')) return 'not-cam';
    if (typeof s.manualResolve === 'function') { s.manualResolve(); chip(src, 'done', src === 'voice' ? '🗣️ 김치! 찰칵' : '✌️ 찰칵!'); return 'shot'; }
    if (s.shooting) return 'busy';
    const b = $('#shootBtn');
    if (!b || b.disabled) return 'busy';
    b.click();
    chip(src, 'done', src === 'voice' ? '🗣️ 알아들었어요! 카운트다운 시작' : '✌️ 알아봤어요! 카운트다운 시작');
    return 'start';
  }

  /* ---------------- feedback chip ---------------- */
  let chipEl = null, chipT = 0, live = null, doneUntil = 0;
  function ensureChip() {
    if (chipEl) return chipEl;
    const stage = $('#stage'); if (!stage) return null;
    chipEl = el('div', { class: 'mcg-chip', hidden: true, 'aria-hidden': 'true' }, [el('span', { class: 'mcg-ring' }), el('span', { class: 'mcg-t' })]);
    stage.appendChild(chipEl);
    live = el('div', { class: 'mcg-sr', 'aria-live': 'polite' });
    stage.appendChild(live);
    return chipEl;
  }
  function idleText() {
    const b = [];
    if (on('hand')) b.push(H.state === 'loading' ? '✋ 손동작 준비 중…' : H.state === 'error' ? '' : '✌️ 브이나 손바닥');
    if (on('voice') && V.running) b.push('🗣️ "김치"');
    return b.filter(Boolean).join(' · ');
  }
  // kind: 'idle' (waiting), 'hold' (progress p 0..1), 'done' (fired, shown for a moment)
  function chip(src, kind, text, p) {
    const c = ensureChip(); if (!c) return;
    clearTimeout(chipT);
    if (kind === 'done') {
      c.className = 'mcg-chip done'; c.style.removeProperty('--p');
      $('.mcg-t', c).textContent = text; c.hidden = false;
      if (live) live.textContent = text;
      doneUntil = Date.now() + 1300;
      chipT = setTimeout(() => { doneUntil = 0; refreshChip(); }, 1300);
      return;
    }
    if (kind === 'hold') {
      doneUntil = 0;
      c.className = 'mcg-chip hold'; c.style.setProperty('--p', String(Math.max(0, Math.min(1, p || 0))));
      $('.mcg-t', c).textContent = text; c.hidden = false;
      return;
    }
    refreshChip();
  }
  function refreshChip() {
    const c = ensureChip(); if (!c) return;
    if (Date.now() < doneUntil) return;   // keep the "찰칵!" feedback up for a moment
    const t = (on('hand') || on('voice')) && onScreen('s-cam') && !countingDown() ? idleText() : '';
    c.className = 'mcg-chip'; c.style.removeProperty('--p');
    $('.mcg-t', c).textContent = t ? t + '로 찍어요' : '';
    c.hidden = !t;
  }

  /* ---------------- hand gestures (MediaPipe, lazy) ---------------- */
  const H = { state: 'off', rec: null, loadP: null, timer: 0, holdStart: 0, holdName: '', misses: 0, armed: true, lastSeen: 0, lastFire: 0, lastTs: 0 };
  const LABEL = { Victory: '✌️ 브이', Open_Palm: '✋ 손바닥' };
  function base() { try { return new URL(LIB, document.baseURI).href; } catch (e) { return LIB; } }
  function loadHand() {
    if (H.rec) return Promise.resolve(H.rec);
    if (H.loadP) return H.loadP;
    H.state = 'loading'; refreshChip();
    const b = base();
    H.loadP = (async () => {
      const vision = await import(b + 'vision_bundle.mjs');
      const files = { wasmLoaderPath: b + 'wasm/vision_wasm_internal.js', wasmBinaryPath: b + 'wasm/vision_wasm_internal.wasm' };
      const opts = (delegate) => ({ baseOptions: { modelAssetPath: new URL(MODEL, document.baseURI).href, delegate }, runningMode: 'VIDEO', numHands: 2, minHandDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
      let rec;
      try { rec = await vision.GestureRecognizer.createFromOptions(files, opts('GPU')); }
      catch (e) { rec = await vision.GestureRecognizer.createFromOptions(files, opts('CPU')); }
      H.rec = rec; H.state = 'ready';
      return rec;
    })().catch((e) => {
      console.warn('gesture load', e);
      H.state = 'error'; H.loadP = null;
      toast('손동작 인식을 불러오지 못했어요. 인터넷 연결을 확인하고 다시 켜 주세요.');
      throw e;
    }).finally(() => refreshChip());
    return H.loadP;
  }
  function handActive() { return on('hand') && ready(); }
  function startHand() {
    if (H.timer || !handActive()) return;
    if (H.state === 'error') return;
    if (!H.rec) { loadHand().then(() => startHand(), () => {}); return; }
    H.armed = true; H.holdStart = 0; H.misses = 0;
    const tick = () => {
      H.timer = 0;
      if (!handActive()) { H.holdStart = 0; refreshChip(); return; }
      try { step(); } catch (e) { console.warn('gesture', e); }
      H.timer = setTimeout(tick, FRAME_MS);
    };
    H.timer = setTimeout(tick, 0);
  }
  function stopHand() { clearTimeout(H.timer); H.timer = 0; H.holdStart = 0; }
  function best(res) {
    let top = null;
    (res && res.gestures || []).forEach((hand) => (hand || []).forEach((g) => {
      if (g && LABEL[g.categoryName] && g.score >= MIN_SCORE && (!top || g.score > top.score)) top = g;
    }));
    return top;
  }
  function step() {
    const v = $('#video');
    if (!H.rec || !v || v.readyState < 2 || !v.videoWidth) return;
    let ts = now(); if (ts <= H.lastTs) ts = H.lastTs + 1; H.lastTs = ts;   // timestamps must increase
    feed(best(H.rec.recognizeForVideo(v, ts)), ts);
  }
  // one recognizer result → hold / fire logic (separate for tests)
  function feed(g, t) {
    if (g) {
      H.lastSeen = t; H.misses = 0;
      if (!H.armed || t - H.lastFire < COOLDOWN_MS) return;
      if (!H.holdStart || H.holdName !== g.categoryName) { H.holdStart = t; H.holdName = g.categoryName; }
      const p = (t - H.holdStart) / HOLD_MS;
      if (p >= 1) {
        H.armed = false; H.holdStart = 0; H.lastFire = t;
        if (press('hand') === 'busy') refreshChip();
        return;
      }
      chip('hand', 'hold', LABEL[g.categoryName] + ' 그대로…', p);
    } else {
      if (++H.misses >= 2 && H.holdStart) { H.holdStart = 0; refreshChip(); }
      if (!H.armed && t - H.lastSeen >= REARM_MS) H.armed = true;   // hand down → ready for the next one
    }
  }

  /* ---------------- voice (Web Speech API) ---------------- */
  const V = { rec: null, running: false, want: false, done: new Set(), lastFire: 0, fails: 0, restartT: 0 };
  function voiceActive() { return on('voice') && onScreen('s-cam') && !document.hidden && !document.body.classList.contains('duo-guest'); }
  function startVoice() {
    V.want = voiceActive();
    if (!V.want || V.running) return;
    const C = SR(); if (!C) return;
    let r;
    try {
      r = new C();
      r.lang = window.MC && typeof MC.lang === 'function' && MC.lang() === 'en' ? ((navigator.language && /^en/i.test(navigator.language)) ? navigator.language : 'en-US') : 'ko-KR'; r.continuous = true; r.interimResults = true; r.maxAlternatives = 3;
    } catch (e) { return; }
    V.rec = r; V.done = new Set();
    r.onresult = (ev) => onSpeech(ev);
    r.onerror = (ev) => {
      const err = ev && ev.error;
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        V.want = false; P.voice = false; save(); syncUI();
        toast('마이크를 쓸 수 없어서 "김치" 셔터를 껐어요. 브라우저에서 마이크를 허용해 주세요.');
      } else if (err === 'network') V.fails++;
    };
    r.onend = () => {
      V.running = false; V.rec = null; refreshChip();
      clearTimeout(V.restartT);
      if (V.want && voiceActive() && V.fails < 5) V.restartT = setTimeout(startVoice, 400);   // Chrome ends after silence
    };
    try { r.start(); V.running = true; } catch (e) { V.running = false; V.rec = null; }
    refreshChip();
  }
  function stopVoice() {
    V.want = false; clearTimeout(V.restartT);
    const r = V.rec; V.rec = null;
    if (r) { try { r.onend = null; r.abort(); } catch (e) { /* ignore */ } }
    V.running = false;
  }
  function onSpeech(ev) {
    const res = ev && ev.results; if (!res) return;
    for (let i = (ev.resultIndex | 0); i < res.length; i++) {
      if (V.done.has(i)) continue;
      const alts = res[i]; let hit = false;
      for (let k = 0; k < (alts.length || 0); k++) if (WORDS.test(String(alts[k] && alts[k].transcript || ''))) hit = true;
      if (!hit) continue;
      V.done.add(i);
      const t = now();
      if (t - V.lastFire < COOLDOWN_MS || !ready()) continue;   // never during a countdown
      V.lastFire = t;
      press('voice');
    }
  }

  /* ---------------- lifecycle ---------------- */
  function update() {
    if (handActive()) startHand(); else stopHand();
    if (voiceActive()) startVoice(); else if (V.running || V.want) stopVoice();
    if (!countingDown()) refreshChip(); else { const c = ensureChip(); if (c && !c.classList.contains('done')) c.hidden = true; }
  }
  MC.hooks.onShow.push(() => update());
  MC.hooks.afterShot.push(() => { H.holdStart = 0; setTimeout(update, 0); });
  document.addEventListener('visibilitychange', update);

  /* ---------------- settings UI ---------------- */
  const checks = { hand: [], voice: [] }, rows = { hand: [], voice: [] };
  function syncUI() {
    ['hand', 'voice'].forEach((k) => {
      checks[k].forEach((c) => { c.checked = !!P[k]; });
      rows[k].forEach((r) => { r.hidden = !available(k); });
    });
    if (noneNote) noneNote.hidden = available('hand') || available('voice');
  }
  function row(kind, label, desc) {
    const inp = el('input', { type: 'checkbox', id: 'mcg' + kind });
    inp.checked = !!P[kind];
    inp.addEventListener('change', () => {
      setOn(kind, inp.checked);
      if (kind === 'hand') toast(P.hand ? '손동작 셔터를 켰어요. 처음 한 번 인식 파일을 받아요' : '손동작 셔터를 껐어요');
      else toast(P.voice ? '"김치" 셔터를 켰어요. 촬영 화면에서 마이크를 허용해 주세요' : '"김치" 셔터를 껐어요');
      if (kind === 'hand' && P.hand) loadHand().catch(() => {});
    });
    checks[kind].push(inp);
    const r = el('div', { class: 'mcg-row' }, [el('label', { class: 'check' }, [inp, document.createTextNode(' ' + label)]), el('p', { class: 'small', text: desc })]);
    rows[kind].push(r);
    return r;
  }
  let noneNote = null;
  function addShootOption(title, node) {
    try { if (MC.shell && typeof MC.shell.addShootOption === 'function') return MC.shell.addShootOption(title, node); } catch (e) { console.warn(e); }
    const slot = $('#slotCam'); if (slot) slot.appendChild(el('div', { class: 'mcx-cam' }, [node]));
    return null;
  }

  const CSS = `
  .mcg-chip{position:absolute;left:14px;bottom:14px;z-index:2;display:flex;align-items:center;gap:8px;max-width:calc(100% - 28px);padding:7px 14px 7px 8px;border-radius:var(--mc-r-pill,999px);
    background:rgba(6,10,28,.62);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);border:1px solid rgba(255,255,255,.18);color:#fff;font-size:var(--mc-fs-sm,13px);line-height:1.3;pointer-events:none;font-family:var(--mc-font-ui)}
  .mcg-chip[hidden]{display:none}
  .mcg-chip .mcg-t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .mcg-ring{flex:none;width:18px;height:18px;border-radius:50%;background:conic-gradient(var(--mc-gold,#f2c14e) calc(var(--p,0)*360deg),rgba(255,255,255,.22) 0)}
  .mcg-chip:not(.hold):not(.done) .mcg-ring{background:rgba(255,255,255,.22);box-shadow:inset 0 0 0 5px rgba(6,10,28,.62)}
  .mcg-chip.hold{border-color:rgba(242,193,78,.6)}
  .mcg-chip.done{border-color:var(--mc-gold,#f2c14e);background:rgba(42,29,0,.78)}
  .mcg-chip.done .mcg-ring{background:var(--mc-gold,#f2c14e)}
  .mcg-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}
  .mcg-row{margin-bottom:10px}
  .mcg-row[hidden]{display:none}
  .mcg-row .small{margin:2px 0 0 30px;color:var(--mc-muted);line-height:1.5}
  @media print{.mcg-chip{display:none!important}}`;

  MC.onReady(() => {
    const s = document.createElement('style'); s.id = 'mcg-css'; s.textContent = CSS;
    (document.head || document.body).appendChild(s);
    ensureChip();
    noneNote = el('p', { class: 'small', text: '이 브라우저에서는 동작 셔터를 쓸 수 없어요.', hidden: true });
    addShootOption('동작 셔터', el('div', null, [
      row('hand', '✌️ 브이나 ✋ 손바닥을 보이면 찍어요', '손을 0.5초쯤 그대로 들고 있으면 카운트다운이 시작돼요(수동 타이머면 바로 찍혀요). 화면은 이 기기 안에서만 살펴보고 어디에도 보내지 않아요. 처음 켤 때 인식 파일(약 20MB)을 한 번 받아요.'),
      row('voice', '🗣️ "김치"나 "치즈"라고 말하면 찍어요', '브라우저의 음성 인식을 써요. Chrome에서는 말소리가 인식을 위해 Google 서버로 보내지고, Safari에서는 Apple 서버로 보내질 수 있어요. 촬영 화면에 있을 때만 들어요.'),
      noneNote,
      el('p', { class: 'small', text: '카운트다운이 진행 중일 때는 반응하지 않아요.' })
    ]));
    try {
      const mo = new MutationObserver(() => update());
      ['#count', '#shotLabel'].forEach((q) => { const e = $(q); if (e) mo.observe(e, { childList: true, characterData: true, subtree: true }); });
    } catch (e) { /* ignore */ }
    syncUI();
    update();
  });

  MC.gesture = {
    on, setOn, available, press,
    state: () => ({ hand: H.state, voice: V.running ? 'listening' : 'off' }),
    _t: { H, V, P, feed, onSpeech, update, loadHand, SUPPORT, WORDS, best, refreshChip }
  };
})();

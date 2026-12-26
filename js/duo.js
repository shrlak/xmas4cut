// Moment Cut · 👯 멀리 있는 친구와 같이 찍기 (duo mode)
// Two devices, each with its own camera, are joined into one 4:3 picture (host left, guest right).
// Host (paid, MC.requirePro('duo')) opens a PeerJS peer 'mcduo-<6 digits>'; guest (free) connects with the code.
// With the backend configured (js/backend.js) the code comes from the server and maps to a secret random peer id
// (MC.rooms.create / MC.rooms.join), so the code can't be brute-forced and hosting can be entitlement-checked.
// Media: guest calls host with its camera, host answers with its own. Control: JSON strings on a data connection.
// Only the host shoots; composite shots are then sent to the guest so each person decorates their own copy.
(function () {
  'use strict';
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const PREFIX = 'mcduo-';
  const MAX_BPS = 1000000;        // cap outgoing video at ~1 Mbps (TURN relay traffic is billed)
  const CHUNK = 64000, BUF_MAX = 4e6;
  const LIVE_W = 960, LIVE_H = 720, CAP_W = 1600, CAP_H = 1200;
  const PING_MS = 3000, DEAD_MS = 20000;
  const GUEST_IDLE = '친구가 촬영을 시작하면 같이 찍혀요';
  const HOST_IDLE = '준비되면 촬영 버튼을 눌러요';
  // the Korean text the code wrote (js/i18n.js may show it in English)
  const raw = (el) => (window.MC && MC.i18n && typeof MC.i18n.orig === 'function' ? MC.i18n.orig(el) : el.textContent);
  const WAIT_BTN = '친구를 기다리는 중…';

  const $ = (s) => document.querySelector(s);
  const fresh = () => ({
    role: null, active: false, connected: false, code: null, hostId: null,
    dirty: new Set(), sessionFull: false, sentStream: null, lastCfg: '', bgSent: null, hostMirror: null,
    rx: null, sendQ: Promise.resolve(), blockedBtn: false, guestRec: false, ovKey: '',
  });
  const D = Object.assign({
    peer: null, conn: null, call: null, rv: null, live: null, ov: null, panel: null,
    room: null,   // server room from MC.rooms.create('duo') when the backend is configured (js/backend.js)
    raf: 0, lastPaint: 0, timers: [], obs: [], suppress: 0, lastRx: 0, ending: false, busy: false,
  }, fresh());
  const ui = {};

  /* ---------------- helpers ---------------- */
  function h(tag, props, kids) {
    const e = document.createElement(tag);
    if (props) for (const k in props) {
      if (k === 'class') e.className = props[k];
      else if (k === 'text') e.textContent = props[k];
      else if (k === 'on') for (const ev in props.on) e.addEventListener(ev, props.on[ev]);
      else if (k === 'attrs') for (const a in props.attrs) e.setAttribute(a, props.attrs[a]);
      else e[k] = props[k];
    }
    (kids || []).forEach((c) => c && e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c));
    return e;
  }
  const toast = (t) => { try { MC.toast(t); } catch (e) { } };
  const onScreen = (id) => { try { return MC.onScreen(id); } catch (e) { return false; } };
  const isDemo = () => { try { return new URLSearchParams(location.search).has('demo'); } catch (e) { return false; } };
  const vidOK = (v) => !!(v && v.readyState >= 2 && v.videoWidth > 0);
  const localV = () => $('#video');
  const mirrorOn = () => (D.role === 'guest' && D.hostMirror != null ? D.hostMirror : !!MC.state.mirror);
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const isOpen = (c) => !!(c && c.open);
  function newCode() {
    let n;
    try { const a = new Uint32Array(1); crypto.getRandomValues(a); n = a[0]; } catch (e) { n = Math.floor(Math.random() * 4294967295); }
    return String(100000 + (n % 900000));
  }
  const spaced = (c) => c.slice(0, 3) + ' ' + c.slice(3);
  const linkFor = (c) => MC.appBase() + '?duo=' + c;
  function send(o) {
    const c = D.conn;
    if (!isOpen(c)) return false;
    try { c.send(typeof o === 'string' ? o : JSON.stringify(o)); return true; } catch (e) { console.warn('duo send', e); return false; }
  }
  function every(ms, f) { D.timers.push(setInterval(f, ms)); }

  /* ---------------- CSS ---------------- */
  function injectCSS() {
    if (ui.css) return;
    ui.css = h('style', { text: `
.duo-entry{margin-top:14px;display:inline-flex;align-items:center;gap:8px}
.duo-pro{font-size:11px;letter-spacing:.06em;background:var(--gold);color:#3a2600;border-radius:6px;padding:2px 6px}
.duo-card{max-width:460px}
.duo-card [hidden]{display:none!important}
.duo-choices{display:flex;flex-direction:column;gap:12px;margin-top:8px}
.duo-choices button{display:flex;flex-direction:column;align-items:center;gap:4px;width:100%}
.duo-choices small{font-size:13px;opacity:.8}
.duo-code{font-family:'Jua',sans-serif;font-size:54px;letter-spacing:.08em;color:var(--gold);margin:4px 0 8px;user-select:all}
.duo-qr{width:180px;height:180px;border-radius:12px;background:#fff;display:block;margin:0 auto 12px}
.duo-row{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin:4px 0 8px}
.duo-input{width:100%;box-sizing:border-box;text-align:center;font-size:38px;letter-spacing:.3em;padding:10px;margin:6px 0 12px;background:rgba(0,0,0,.28);border:1px solid var(--line);border-radius:12px;color:var(--text);font-family:inherit}
.duo-card .primary{width:100%}
.duo-status{min-height:22px;margin:12px 0 0!important;font-size:14px!important}
.stage.duo-on #video{opacity:0}
.duo-live{position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none}
.duo-ov{position:absolute;inset:0;pointer-events:none}
.duo-tag{position:absolute;bottom:12px;background:rgba(0,0,0,.5);color:#fff;border-radius:999px;padding:3px 10px;font-size:13px}
.duo-tag.l{left:14px}.duo-tag.r{left:calc(50% + 12px)}
.duo-wait{position:absolute;top:0;bottom:0;width:50%;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;color:#fff;font-size:16px;line-height:1.6;padding:0 14px;box-sizing:border-box;text-shadow:0 2px 8px rgba(0,0,0,.6)}
.duo-wait[hidden]{display:none}
.duo-wait.l{left:0}.duo-wait.r{left:50%}
.duo-wait b{font-family:'Jua',sans-serif;font-size:30px;letter-spacing:.08em;color:var(--gold);font-weight:normal}
.duo-panel{border:1px solid var(--gold);border-radius:14px;padding:10px 12px;margin:4px 0 12px;background:rgba(242,193,78,.08)}
.duo-panel .t{color:var(--gold);font-size:15px;margin-bottom:4px}
.duo-panel .s{font-size:13px;color:var(--muted);line-height:1.5;margin-bottom:8px}
.duo-panel .duo-row{margin:0}
.duo-panel .duo-row button{flex:1;padding:8px 10px;font-size:14px}
.duo-rv{position:fixed;left:0;bottom:0;width:2px;height:2px;opacity:.01;pointer-events:none;z-index:-1}
body.duo-guest #shootBtn,body.duo-guest #changeFrameBtn,body.duo-guest #retakeBtn,body.duo-guest .pick .re{display:none!important}
body.duo-guest #timerSeg{pointer-events:none;opacity:.6}
` });
    document.head.appendChild(ui.css);
  }

  /* ---------------- modal ---------------- */
  function ensureUI() {
    if (ui.modal) return;
    injectCSS();
    ui.hostStatus = h('p', { class: 'duo-status', attrs: { 'aria-live': 'polite' } });
    ui.guestStatus = h('p', { class: 'duo-status', attrs: { 'aria-live': 'polite' } });
    ui.code = h('div', { class: 'duo-code', text: '··· ···' });
    ui.qr = h('canvas', { class: 'duo-qr', width: 360, height: 360 });
    ui.input = h('input', { class: 'duo-input', type: 'text', maxLength: 6, placeholder: '000000',
      attrs: { inputmode: 'numeric', pattern: '[0-9]*', autocomplete: 'off', 'aria-label': '6자리 코드' },
      on: { input: () => { const v = ui.input.value.replace(/\D/g, '').slice(0, 6); if (v !== ui.input.value) ui.input.value = v; },
        keydown: (e) => { if (e.key === 'Enter') startGuest(ui.input.value); } } });
    ui.joinBtn = h('button', { class: 'primary', text: '연결하기', on: { click: () => startGuest(ui.input.value) } });
    ui.steps = {
      choose: h('div', {}, [
        h('h2', { text: '👯 친구와 같이 찍기' }),
        h('p', { text: '서로 멀리 있어도 각자의 카메라로 한 프레임에 같이 찍혀요.' }),
        h('div', { class: 'duo-choices' }, [
          h('button', { class: 'primary', on: { click: startHost } }, ['방 만들기', h('small', { text: '코드를 만들어 친구에게 알려요' })]),
          h('button', { class: 'secondary', on: { click: () => openModal('guest') } }, ['코드 입력', h('small', { text: '친구에게 받은 코드로 들어가요' })]),
        ]),
      ]),
      host: h('div', {}, [
        h('h2', { text: '방 코드' }),
        h('p', { text: '친구가 이 코드를 입력하거나 QR을 찍으면 연결돼요.' }),
        ui.code, ui.qr,
        h('div', { class: 'duo-row' }, [h('button', { class: 'secondary', text: '🔗 링크 보내기', on: { click: copyLink } })]),
        ui.hostStatus,
      ]),
      guest: h('div', {}, [
        h('h2', { text: '코드 입력' }),
        h('p', { text: '친구에게 받은 6자리 코드를 입력해 주세요.' }),
        ui.input, ui.joinBtn, ui.guestStatus,
      ]),
    };
    ui.card = h('div', { class: 'modal-card duo-card', tabIndex: -1, attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': '친구와 같이 찍기' } }, [
      h('button', { class: 'close', text: '×', attrs: { 'aria-label': '닫기' }, on: { click: closeModal } }),
      ui.steps.choose, ui.steps.host, ui.steps.guest,
    ]);
    ui.modal = h('div', { class: 'modal duo-modal', hidden: true, on: { click: (e) => { if (e.target === ui.modal) closeModal(); } } }, [ui.card]);
    document.body.appendChild(ui.modal);
  }
  function openModal(step, code) {
    ensureUI();
    for (const k in ui.steps) ui.steps[k].hidden = k !== step;
    if (step === 'guest' && !D.role) {
      ui.joinBtn.disabled = false;
      ui.guestStatus.textContent = code ? '친구가 보낸 코드예요. 연결하기를 눌러 주세요.' : '';
      if (code) ui.input.value = code;
    }
    ui.modal.hidden = false;
    setTimeout(() => { try { (step === 'guest' ? (code ? ui.joinBtn : ui.input) : ui.card).focus(); } catch (e) { } }, 30);
  }
  function hideModal() { if (ui.modal) ui.modal.hidden = true; }
  function closeModal() {
    hideModal();
    // Closing the code screen only hides it (the room stays open; the camera panel has "코드 보기").
    // Closing while a guest is still connecting cancels that attempt.
    if (D.role === 'guest' && !D.active) endDuo(null, { keepModal: true });
  }
  async function copyLink() {
    if (!D.code) return;
    const url = linkFor(D.code), text = '같이 네컷 찍어요! 코드 ' + D.code;
    try { if (MC.IS_TOUCH && navigator.share) { await navigator.share({ title: 'Moment Cut', text, url }); return; } }
    catch (e) { if (e && e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(text + '\n' + url); toast('링크를 복사했어요'); }
    catch (e) { toast('코드 ' + D.code + '를 친구에게 알려 주세요'); }
  }

  /* ---------------- composite ---------------- */
  function drawHalf(x, v, dx, dw, H, mirror) {
    if (!vidOK(v)) { x.fillStyle = '#141a2e'; x.fillRect(dx, 0, dw, H); return; }
    const vw = v.videoWidth, vh = v.videoHeight, s = Math.max(dw / vw, H / vh), sw = dw / s, sh = H / s;
    const sx = (vw - sw) / 2, sy = (vh - sh) / 2;
    x.save(); x.beginPath(); x.rect(dx, 0, dw, H); x.clip();
    if (mirror) { x.translate(dx + dw, 0); x.scale(-1, 1); x.drawImage(v, sx, sy, sw, sh, 0, 0, dw, H); }
    else x.drawImage(v, sx, sy, sw, sh, dx, 0, dw, H);
    x.restore();
  }
  function paint(c) {
    const x = c.getContext('2d'), W = c.width, H = c.height, half = Math.round(W / 2), m = mirrorOn();
    const L = D.role === 'host' ? localV() : D.rv, R = D.role === 'host' ? D.rv : localV();
    drawHalf(x, L, 0, half, H, m);
    drawHalf(x, R, half, W - half, H, m);
    const lw = Math.max(2, Math.round(W / 400));
    x.fillStyle = 'rgba(255,255,255,.6)'; x.fillRect(half - lw / 2, 0, lw, H);
    return c;
  }
  function capHook() {
    if (!D.active) return null;
    const c = document.createElement('canvas'); c.width = CAP_W; c.height = CAP_H;
    return paint(c);
  }
  function recHook() { return D.active && D.live ? D.live : null; }

  function updateOverlay() {
    if (!D.ov) return;
    const remoteOK = vidOK(D.rv), host = D.role === 'host';
    const key = [D.role, remoteOK, D.connected, D.code].join('|');
    if (key === D.ovKey) return;
    D.ovKey = key;
    D.ov.tagL.textContent = host ? '나' : '친구';
    D.ov.tagR.textContent = host ? '친구' : '나';
    const w = host ? D.ov.waitR : D.ov.waitL, other = host ? D.ov.waitL : D.ov.waitR;
    other.hidden = true; other.textContent = '';
    w.hidden = remoteOK; w.textContent = '';
    if (remoteOK) return;
    if (host && !D.connected && D.code) {
      w.appendChild(document.createTextNode('친구를 기다리는 중…'));
      w.appendChild(h('b', { text: spaced(D.code) }));
      w.appendChild(document.createTextNode('이 코드를 친구에게 알려 주세요'));
    } else w.textContent = '친구 카메라를 기다리는 중…';
  }

  function loop(t) {
    if (!D.active) return;
    D.raf = requestAnimationFrame(loop);
    enforceButtons();
    checkStream();
    if (!onScreen('s-cam') || document.hidden) return;
    if (t && t - D.lastPaint < 30) return;   // ~30 fps is enough for the preview and the recording
    D.lastPaint = t || 0;
    paint(D.live);
    const vf = (localV() && localV().style.filter) || '';
    if (D.live.style.filter !== vf) D.live.style.filter = vf;
    updateOverlay();
  }

  function setLabel(t) { const l = $('#shotLabel'); if (l && l.textContent !== t) l.textContent = t; }
  function idleText() { return MC.state.retake >= 0 ? `${MC.state.retake + 1}번 컷 다시 찍기` : '촬영 시작'; }
  function enforceButtons() {
    const btn = $('#shootBtn');
    if (!btn) return;
    if (D.role === 'guest') {
      if (!btn.disabled) btn.disabled = true;
      const l = $('#shotLabel'); if (l && raw(l) === HOST_IDLE) l.textContent = GUEST_IDLE;
      return;
    }
    if (D.role !== 'host' || MC.state.shooting) return;
    if (!vidOK(D.rv)) {
      if (!btn.disabled || btn.textContent !== WAIT_BTN) { btn.disabled = true; btn.textContent = WAIT_BTN; }
      D.blockedBtn = true;
    } else if (D.blockedBtn) { D.blockedBtn = false; btn.disabled = false; btn.textContent = idleText(); }
  }

  /* ---------------- WebRTC media ---------------- */
  function ensureRemoteVideo() {
    if (D.rv) return D.rv;
    const v = h('video', { class: 'duo-rv', autoplay: true, muted: true, playsInline: true });
    v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
    document.body.appendChild(v);
    return (D.rv = v);
  }
  function setRemote(stream) {
    const v = ensureRemoteVideo();
    if (v.srcObject !== stream) v.srcObject = stream;
    const p = v.play && v.play(); if (p && p.catch) p.catch(() => { });
    capBitrate(); setTimeout(capBitrate, 1500);
    updatePanel();
  }
  function capBitrate() {
    const pc = D.call && D.call.peerConnection;
    if (!pc || !pc.getSenders) return;
    pc.getSenders().forEach((s) => {
      if (!s.track || s.track.kind !== 'video' || !s.getParameters || !s.setParameters) return;
      try {
        const p = s.getParameters();
        if (!p.encodings || !p.encodings.length) p.encodings = [{}];
        if (p.encodings[0].maxBitrate === MAX_BPS) return;
        p.encodings[0].maxBitrate = MAX_BPS;
        const r = s.setParameters(p); if (r && r.catch) r.catch((e) => console.warn('duo bitrate', e));
      } catch (e) { console.warn('duo bitrate', e); }
    });
  }
  // If someone switches camera (the core reopens the stream), swap the track on the live call.
  function checkStream() {
    const s = MC.state.stream;
    if (!D.call || !s || s === D.sentStream) return;
    D.sentStream = s;
    const pc = D.call.peerConnection, tr = s.getVideoTracks && s.getVideoTracks()[0];
    if (!pc || !pc.getSenders || !tr) return;
    const snd = pc.getSenders().find((x) => x.track && x.track.kind === 'video') || pc.getSenders().find((x) => !x.track);
    if (snd && snd.replaceTrack) snd.replaceTrack(tr).then(capBitrate, (e) => console.warn('duo replaceTrack', e));
  }
  function wireCall(call) {
    D.call = call;
    call.on('stream', (s) => { if (D.call === call) setRemote(s); });
    call.on('close', () => { if (D.call === call) endDuo('친구와 연결이 끊겼어요'); });
    call.on('error', (e) => { console.warn('duo call', e); if (D.call === call) endDuo('친구와 연결이 끊겼어요'); });
  }

  /* ---------------- start / stop ---------------- */
  function begin(role) {
    D.role = role; D.active = true; D.lastRx = Date.now();
    document.body.classList.add('duo-' + role);
    ensureRemoteVideo();
    const stage = $('#stage'), vid = localV();
    D.live = h('canvas', { class: 'duo-live', width: LIVE_W, height: LIVE_H });
    D.ov = h('div', { class: 'duo-ov' });
    D.ov.tagL = h('span', { class: 'duo-tag l' }); D.ov.tagR = h('span', { class: 'duo-tag r' });
    D.ov.waitL = h('div', { class: 'duo-wait l', hidden: true }); D.ov.waitR = h('div', { class: 'duo-wait r', hidden: true });
    [D.ov.tagL, D.ov.tagR, D.ov.waitL, D.ov.waitR].forEach((e) => D.ov.appendChild(e));
    if (stage) {   // right after <video>, under the guide, countdown and flash layers
      if (vid && vid.parentNode === stage) { stage.insertBefore(D.ov, vid.nextSibling); stage.insertBefore(D.live, D.ov); }
      else { stage.appendChild(D.live); stage.appendChild(D.ov); }
      stage.classList.add('duo-on');
    }
    MC.hooks.capture = capHook;
    MC.hooks.recSource = recHook;
    buildPanel();
    D.ovKey = '';
    every(PING_MS, () => {
      if (isOpen(D.conn)) send({ t: 'ping' });
      if (D.connected && Date.now() - D.lastRx > DEAD_MS) endDuo('친구와 연결이 끊겼어요');
    });
    if (role === 'host') {
      every(700, () => { if (D.connected) sendCfg(false); });
      watch('#count', (el) => { if (D.connected) send({ t: 'count', n: el.textContent, small: el.classList.contains('small') }); });
      watch('#shotLabel', (el) => {
        const s = el.textContent;
        if (/^1 \/ \d+$/.test(s)) D.sessionFull = true;
        if (D.connected) send({ t: 'label', s });
      });
    } else setLabel(GUEST_IDLE);
    enforceButtons();
    D.raf = requestAnimationFrame(loop);
  }
  function watch(sel, f) {
    const el = $(sel);
    if (!el || !window.MutationObserver) return;
    const o = new MutationObserver(() => f(el));
    o.observe(el, { childList: true, characterData: true, subtree: true });
    D.obs.push(o);
  }

  function buildPanel() {
    const slot = $('#slotCam');
    if (!slot) return;
    if (D.panel) D.panel.remove();
    D.panel = h('div', { class: 'duo-panel' });
    D.panel.st = h('div', { class: 's' });
    const row = h('div', { class: 'duo-row' });
    if (D.role === 'host') row.appendChild(h('button', { class: 'secondary', text: '코드 보기', on: { click: () => openModal('host') } }));
    row.appendChild(h('button', { class: 'secondary', text: '연결 끊기', on: { click: () => endDuo('같이 찍기를 끝냈어요') } }));
    D.panel.appendChild(h('div', { class: 't', text: '👯 친구와 같이 찍기' }));
    D.panel.appendChild(D.panel.st);
    D.panel.appendChild(row);
    slot.appendChild(D.panel);
    updatePanel();
  }
  function updatePanel() {
    if (!D.panel) return;
    D.panel.st.textContent = D.role !== 'host' ? GUEST_IDLE
      : !D.connected ? `코드 ${spaced(D.code || '······')} · 친구를 기다리는 중이에요`
        : '친구와 연결됐어요. 촬영 시작을 누르면 같이 찍혀요';
  }

  function endDuo(msg, opt) {
    opt = opt || {};
    if (D.ending) return;
    D.ending = true;
    try {
      const wasActive = D.active || D.connected, role = D.role;
      const hostShooting = role === 'host' && MC.state.shooting;
      if (opt.notify !== false) send({ t: 'bye' });
      const conn = D.conn, call = D.call, peer = D.peer;
      D.conn = D.call = D.peer = null;
      const room = D.room; D.room = null;
      if (room) room.close();   // server room: free the code right away (it would expire after 2 h anyway)
      setTimeout(() => {   // let 'bye' go out first
        try { call && call.close(); } catch (e) { }
        try { conn && conn.close(); } catch (e) { }
        try { peer && !peer.destroyed && peer.destroy(); } catch (e) { }
      }, 200);
      D.timers.forEach(clearInterval); D.timers = [];
      D.obs.forEach((o) => o.disconnect()); D.obs = [];
      cancelAnimationFrame(D.raf);
      if (MC.hooks.capture === capHook) MC.hooks.capture = null;
      if (MC.hooks.recSource === recHook) MC.hooks.recSource = null;
      if (D.rv) { try { D.rv.pause && D.rv.pause(); } catch (e) { } D.rv.srcObject = null; }
      if (D.live) D.live.remove();
      if (D.ov) D.ov.remove();
      if (D.panel) D.panel.remove();
      D.live = D.ov = D.panel = null;
      const stage = $('#stage'); if (stage) stage.classList.remove('duo-on');
      document.body.classList.remove('duo-host', 'duo-guest');
      if (hostShooting) { try { MC.cancelShooting(); MC.resetShots(); } catch (e) { } }
      if (role === 'guest' && D.guestRec) { try { MC.stopRec(false); } catch (e) { } }
      const btn = $('#shootBtn');
      if (btn && !MC.state.shooting) { btn.disabled = false; btn.textContent = idleText(); }
      const l = $('#shotLabel');
      if (l && (raw(l) === GUEST_IDLE || /^사진 받는 중/.test(raw(l)))) l.textContent = HOST_IDLE;
      const cnt = $('#count'); if (cnt && role === 'guest') { cnt.textContent = ''; cnt.classList.remove('small'); }
      Object.assign(D, fresh());
      if (!opt.keepModal) hideModal();
      if (msg && wasActive) toast(hostShooting ? msg + '. 다시 찍어 주세요' : msg);
    } finally { D.ending = false; }
  }

  /* ---------------- host ---------------- */
  async function startHost() {
    if (D.busy || D.role) return;
    D.busy = true;
    try {
      hideModal();
      if (!(await MC.requirePro('duo'))) return;
      ensureUI();
      if (!window.Peer) { openModal('host'); ui.hostStatus.textContent = '연결 기능을 불러오지 못했어요. 인터넷 연결을 확인해 주세요.'; return; }
      if (!MC.state.stream) await MC.openCamera(isDemo());
      else if (!onScreen('s-cam')) { MC.show('s-cam'); MC.refreshPreviews(); }
      if (!MC.state.stream) return;        // the core shows the camera error on the start screen
      ui.code.textContent = '··· ···'; ui.hostStatus.textContent = '방을 만드는 중…';
      const x = ui.qr.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, ui.qr.width, ui.qr.height);
      openModal('host');
      begin('host');
      await openRoom(0);
    } catch (e) {
      console.warn('duo host', e);
      ensureUI(); ui.hostStatus.textContent = '방을 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.';
      endDuo(null, { keepModal: true });
    } finally { D.busy = false; }
  }
  async function openRoom(n) {
    // Backend configured: the server issues the 6-digit code and a secret 128-bit PeerJS id (room-create), so a code
    // can only be turned into a connection through the rate-limited room-join. Otherwise: local code, id 'mcduo-'+code.
    let code, peerId, room = null;
    if (MC.rooms && MC.rooms.available()) {
      try { room = await MC.rooms.create('duo'); }
      catch (e) {
        console.warn('duo room', e);
        if (e && e.code === 'entitlement_required' && MC.billing && MC.billing.open) { endDuo(null); MC.billing.open('duo'); return; }
        ui.hostStatus.textContent = MC.rooms.message(e, 'host');
        endDuo(null, { keepModal: true });
        return;
      }
      if (D.role !== 'host') { room.close(); return; }
      D.room = room; code = room.code; peerId = room.peerId;
    } else { code = newCode(); peerId = PREFIX + code; }
    const peer = new window.Peer(peerId, { debug: 0, config: { iceServers: await MC.iceServers(), iceCandidatePoolSize: 4 } });
    if (D.role !== 'host') { try { peer.destroy(); } catch (e) { } return; }
    D.peer = peer;
    let opened = false, retryT = 0;
    // The code is already shared once the peer opened: keep that id and re-register it instead of making a new code
    // (phones often drop the signalling socket while the host switches apps to send the code).
    const reconnectSoon = (ms) => { clearTimeout(retryT); retryT = setTimeout(() => { if (D.peer === peer && !peer.destroyed && peer.disconnected) { try { peer.reconnect(); } catch (e) { } } }, ms); };
    peer.on('open', () => {
      if (D.peer !== peer) return;
      opened = true;
      D.code = code; D.ovKey = '';
      ui.code.textContent = spaced(code);
      try { if (window.qrcode) MC.drawQR(linkFor(code), ui.qr); } catch (e) { console.warn(e); }
      ui.hostStatus.textContent = '친구를 기다리는 중이에요…';
      updatePanel();
    });
    peer.on('error', (e) => {
      if (D.peer !== peer) return;
      const type = e && e.type;
      if (type === 'unavailable-id' && !opened && n < 5) {
        D.peer = null; try { peer.destroy(); } catch (_) { }
        if (room && D.room === room) { D.room = null; room.close(); }   // get a fresh server room too
        openRoom(n + 1); return;
      }
      if (type === 'peer-unavailable') return;
      if (opened) { console.warn('duo peer', e); if (!D.connected) reconnectSoon(4000); return; }
      ui.hostStatus.textContent = '연결 서버에 닿지 못했어요. 잠시 뒤 다시 시도해 주세요.';
      endDuo(null, { keepModal: true });
    });
    peer.on('disconnected', () => { if (D.peer === peer && !peer.destroyed) reconnectSoon(1500); });
    peer.on('connection', onHostConn);
    peer.on('call', onHostCall);
  }
  function onHostConn(c) {
    if (D.conn && (D.connected || isOpen(D.conn))) {   // one friend per room
      c.on('open', () => { try { c.send(JSON.stringify({ t: 'busy' })); } catch (e) { } setTimeout(() => { try { c.close(); } catch (e) { } }, 300); });
      return;
    }
    if (D.conn) { const stale = D.conn; D.conn = null; try { stale.close(); } catch (e) { } }   // an earlier attempt that never opened
    D.conn = c;
    c.on('data', (d) => { if (D.conn === c) onHostData(d); });
    c.on('close', () => { if (D.conn === c) endDuo('친구와 연결이 끊겼어요'); });
    c.on('error', (e) => console.warn('duo conn', e));
  }
  function onHostCall(call) {
    if (!D.conn || call.peer !== D.conn.peer || D.call) { try { call.close(); } catch (e) { } return; }
    wireCall(call);
    D.sentStream = MC.state.stream;
    call.answer(MC.state.stream);
    setTimeout(capBitrate, 1000);
  }
  function onHostData(d) {
    D.lastRx = Date.now();
    if (typeof d !== 'string') return;
    let m; try { m = JSON.parse(d); } catch (e) { return; }
    if (m.t === 'hello') {
      D.connected = true; D.ovKey = '';
      sendCfg(true);
      hideModal(); updatePanel();
      toast('친구가 들어왔어요 👯');
    } else if (m.t === 'bye') endDuo('친구와 연결이 끊겼어요', { notify: false });
    else if (m.t === 'got') toast('친구에게도 사진이 도착했어요 ✓');
  }
  function sendCfg(force) {
    const st = MC.state;
    const j = JSON.stringify({ t: 'cfg', edition: st.edition, cfg: st.cfg, timer: st.timer, mirror: !!st.mirror });
    if (!force && j === D.lastCfg) return;
    if (send(j)) D.lastCfg = j;
    if (st.cfg && st.cfg.bg === 'image' && st.bgImg && D.bgSent !== st.bgImg) {   // custom photo background
      D.bgSent = st.bgImg;
      const im = st.bgImg, iw = im.naturalWidth || im.width || 1, ih = im.naturalHeight || im.height || 1, k = Math.min(1, 1600 / Math.max(iw, ih));
      const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(iw * k)); c.height = Math.max(1, Math.round(ih * k));
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      queueSend('bg', [0], [c], {});
    }
  }
  const toJpeg = (c) => new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('jpeg'))), 'image/jpeg', 0.9));
  function queueSend(kind, idx, canvases, extra) {
    D.sendQ = D.sendQ.then(async () => pushBlobs(kind, idx, await Promise.all(canvases.map(toJpeg)), extra))
      .catch((e) => { console.warn('duo send files', e); return false; });
    return D.sendQ;
  }
  // Same pattern as the core sendTo(): JSON meta, then 64 KB ArrayBuffer chunks with back-pressure, then a done marker.
  async function pushBlobs(kind, idx, blobs, extra) {
    const c = D.conn;
    if (!isOpen(c)) return false;
    c.send(JSON.stringify(Object.assign({ t: kind, idx, sizes: blobs.map((b) => b.size) }, extra)));
    for (const b of blobs) {
      const buf = await b.arrayBuffer();
      for (let o = 0; o < buf.byteLength; o += CHUNK) {
        if (D.conn !== c || !isOpen(c)) return false;
        while (c.dataChannel && c.dataChannel.bufferedAmount > BUF_MAX) { await MC.sleep(25); if (D.conn !== c) return false; }
        c.send(buf.slice(o, o + CHUNK));
      }
    }
    c.send(JSON.stringify({ t: kind + '-done' }));
    return true;
  }
  function sendShots() {
    if (!D.connected || !D.dirty.size) return;
    const sh = MC.state.shots, idx = [...D.dirty].filter((i) => sh[i]).sort((a, b) => a - b);
    const full = D.sessionFull;
    D.sessionFull = false; D.dirty.clear();
    if (!idx.length) return;
    toast('친구에게 사진을 보내고 있어요…');
    return queueSend('shots', idx, idx.map((i) => sh[i]), { full, total: sh.length });
  }

  /* ---------------- guest ---------------- */
  async function startGuest(raw) {
    const code = String(raw || '').replace(/\D/g, '');
    ensureUI();
    if (code.length !== 6) { ui.guestStatus.textContent = '6자리 숫자 코드를 입력해 주세요.'; try { ui.input.focus(); } catch (e) { } return; }
    if (D.role || D.busy) return;
    if (!window.Peer) { ui.guestStatus.textContent = '연결 기능을 불러오지 못했어요. 인터넷 연결을 확인해 주세요.'; return; }
    D.busy = true; D.role = 'guest'; D.hostId = PREFIX + code;
    ui.joinBtn.disabled = true; ui.guestStatus.textContent = '친구의 방을 찾는 중…';
    if (MC.rooms && MC.rooms.available()) {
      // Backend configured: trade the code for the host's secret peer id (rate-limited, so codes can't be guessed).
      try { D.hostId = (await MC.rooms.join(code, 'duo')).peerId; }
      catch (e) { console.warn('duo join', e); D.busy = false; failGuest(MC.rooms.message(e, 'guest')); return; }
      if (D.role !== 'guest') { D.busy = false; return; }
    }
    let peer;
    try { peer = await MC.makePeer(); } catch (e) { D.busy = false; failGuest('이 브라우저에서는 같이 찍기를 쓸 수 없어요.'); return; } finally { D.busy = false; }
    if (D.role !== 'guest') { try { peer.destroy(); } catch (e) { } return; }
    D.peer = peer;
    const slow = setTimeout(() => { if (D.peer === peer && !D.connected) failGuest('연결이 오래 걸려요. 코드를 확인하고 다시 시도해 주세요.'); }, 20000);
    peer.on('open', () => {
      if (D.peer !== peer) return;
      const c = peer.connect(D.hostId, { serialization: 'raw', reliable: true });
      D.conn = c;
      c.on('open', () => { if (D.conn !== c) return; clearTimeout(slow); ui.guestStatus.textContent = '연결됐어요. 프레임을 받는 중…'; send({ t: 'hello', v: 1 }); });
      c.on('data', (d) => { if (D.conn === c) onGuestData(d); });
      c.on('close', () => { if (D.conn !== c) return; if (D.active || D.connected) endDuo('친구와 연결이 끊겼어요'); else failGuest('연결이 끊겼어요. 다시 시도해 주세요.'); });
      c.on('error', (e) => console.warn('duo conn', e));
    });
    peer.on('error', (e) => {
      if (D.peer !== peer) return;
      if (D.connected) { console.warn('duo peer', e); return; }
      clearTimeout(slow);
      failGuest(e && e.type === 'peer-unavailable' ? '방을 찾지 못했어요. 코드를 다시 확인해 주세요.' : '연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.');
    });
    peer.on('disconnected', () => { if (D.peer === peer && !peer.destroyed && D.connected) { try { peer.reconnect(); } catch (e) { } } });
  }
  function failGuest(t) {
    endDuo(null, { keepModal: true, notify: false });
    openModal('guest'); ui.guestStatus.textContent = t; ui.joinBtn.disabled = false;
  }
  function onGuestData(d) {
    D.lastRx = Date.now();
    if (typeof d !== 'string') return rxPart(d);
    let m; try { m = JSON.parse(d); } catch (e) { return; }
    switch (m.t) {
      case 'cfg': applyCfg(m); if (!D.connected) { D.connected = true; guestJoin(); } break;
      case 'busy': failGuest('이미 다른 친구가 들어와 있어요.'); break;
      case 'count': guestCount(m); break;
      case 'flash': try { MC.flash(); } catch (e) { } break;
      case 'label': guestLabel(m.s || ''); break;
      case 'cam':
        if (D.active && !onScreen('s-cam') && MC.state.stream) { MC.show('s-cam'); MC.refreshPreviews(); toast('친구가 다시 찍으려고 해요 📸'); }
        break;
      case 'shots': case 'bg':
        D.rx = { kind: m.t, idx: m.idx || [], sizes: m.sizes || [], full: !!m.full, cur: 0, parts: [], got: 0, blobs: [] };
        if (m.t === 'shots' && onScreen('s-cam')) setLabel('사진 받는 중… 0/' + D.rx.sizes.length);
        break;
      case 'shots-done': case 'bg-done': {
        const r = D.rx; D.rx = null;
        if (r && r.blobs.length === r.sizes.length) (r.kind === 'bg' ? applyBg(r) : applyShots(r));
        break;
      }
      case 'bye': endDuo('친구와 연결이 끊겼어요', { notify: false }); break;
    }
  }
  function rxPart(d) {
    const r = D.rx;
    if (!r) return;
    const n = d.byteLength != null ? d.byteLength : (d.size || 0);
    r.parts.push(d); r.got += n;
    while (r.cur < r.sizes.length && r.got >= r.sizes[r.cur]) {
      r.blobs.push(new Blob(r.parts, { type: 'image/jpeg' }));
      r.got -= r.sizes[r.cur]; r.cur++; r.parts = [];
      if (r.kind === 'shots' && onScreen('s-cam')) setLabel('사진 받는 중… ' + r.cur + '/' + r.sizes.length);
    }
  }
  function decode(blob) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(blob), im = new Image();
      im.onload = () => {
        const c = document.createElement('canvas'); c.width = im.naturalWidth || im.width; c.height = im.naturalHeight || im.height;
        c.getContext('2d').drawImage(im, 0, 0);
        try { URL.revokeObjectURL(url); } catch (e) { }
        res(c);
      };
      im.onerror = () => { try { URL.revokeObjectURL(url); } catch (e) { } rej(new Error('decode')); };
      im.src = url;
    });
  }
  function applyCfg(m) {
    const st = MC.state, wasCam = onScreen('s-cam');
    D.suppress++;
    try {
      // setEdition reloads that edition's saved cfg, clears stickers/bgImg and shows s-intro; we override cfg right after.
      if (m.edition && m.edition !== st.edition) MC.setEdition(m.edition);
      if (m.cfg) st.cfg = clone(m.cfg);
      if (!m.cfg || m.cfg.bg !== 'image') st.bgImg = null;
      if (typeof m.timer === 'number') {
        st.timer = m.timer;
        (MC.$$ ? MC.$$('#timerSeg button') : []).forEach((b) => b.classList.toggle('on', +b.dataset.v === m.timer));
      }
      D.hostMirror = !!m.mirror;
      MC.markAll(); MC.refreshPreviews();
      if (onScreen('s-edit')) MC.render();
      if (wasCam && !onScreen('s-cam')) { MC.show('s-cam'); MC.refreshPreviews(); }
    } finally { D.suppress--; }
  }
  async function guestJoin() {
    ui.guestStatus.textContent = '카메라를 켜는 중…';
    if (!MC.state.stream) await MC.openCamera(isDemo());
    else if (!onScreen('s-cam')) { MC.show('s-cam'); MC.refreshPreviews(); }
    if (D.role !== 'guest' || !D.conn) return;
    if (!MC.state.stream) { endDuo(null); return; }   // the core shows the camera error on the start screen
    begin('guest');
    const call = D.peer && D.peer.call(D.hostId, MC.state.stream);
    if (!call) { endDuo('친구와 연결하지 못했어요'); return; }
    D.sentStream = MC.state.stream;
    wireCall(call);
    setTimeout(capBitrate, 1000);
    hideModal();
    toast('친구와 연결됐어요 👯');
  }
  function guestCount(m) {
    const cnt = $('#count');
    if (!cnt) return;
    const n = String(m.n == null ? '' : m.n);
    cnt.classList.toggle('small', !!m.small);
    if (m.small) { cnt.textContent = '친구가 화면을 누르면 찍혀요'; return; }
    cnt.textContent = n;
    if (/^\d+$/.test(n)) {
      cnt.classList.remove('pop'); void cnt.offsetWidth; cnt.classList.add('pop');
      try { MC.beep(n === '1' ? 1320 : 880); } catch (e) { }
    }
  }
  function guestLabel(s) {
    if (/^1 \/ \d+$/.test(s)) {     // the host started a new 8-shot session: clear ours and record our own session video
      try { MC.resetShots(); } catch (e) { }
      try { MC.startRec(); D.guestRec = true; } catch (e) { }
    }
    setLabel(/^\d+ \/ \d+$|번 컷$|촬영 끝/.test(s) ? s : GUEST_IDLE);
  }
  async function applyShots(r) {
    let cs;
    try { cs = await Promise.all(r.blobs.map(decode)); } catch (e) { toast('사진을 받지 못했어요'); return; }
    if (!D.active) return;
    const st = MC.state;
    if (r.full || !st.shots.length) {
      MC.resetShots();
      if (D.guestRec) { D.guestRec = false; try { await MC.stopRec(true); } catch (e) { } }
      const arr = [];
      r.idx.forEach((i, k) => { arr[i] = cs[k]; });
      st.shots = arr.filter(Boolean);
    } else {
      r.idx.forEach((i, k) => { st.shots[i] = cs[k]; if (MC.clearCacheFor) MC.clearCacheFor(i); });
      toast('친구가 다시 찍은 사진이 왔어요');
    }
    send({ t: 'got' });
    MC.renderThumbs();
    if (onScreen('s-edit')) MC.render(); else MC.goSelect();
  }
  async function applyBg(r) {
    try {
      MC.state.bgImg = await decode(r.blobs[0]);
      MC.refreshPreviews(); if (onScreen('s-edit')) MC.render();
    } catch (e) { console.warn('duo bg', e); }
  }

  /* ---------------- hooks ---------------- */
  MC.hooks.afterShot.push((i) => {
    if (D.role !== 'host' || !D.active) return;
    D.dirty.add(i);
    if (D.connected) send({ t: 'flash', i });
  });
  MC.hooks.onReset.push(() => { if (D.role === 'host') D.dirty.clear(); });
  MC.hooks.onShow.push((id) => {
    if (!D.active || D.suppress) return;
    if (id === 's-intro' || id === 's-edition' || id === 's-receive') { endDuo('같이 찍기를 끝냈어요'); return; }
    if (D.role === 'host' && D.connected) {
      if (id === 's-cam') send({ t: 'cam' });
      else if (id === 's-select') sendShots();
    }
  });
  MC.hooks.route.push((p) => {
    const code = (p.get('duo') || '').replace(/\D/g, '');
    if (code.length !== 6) return false;
    try { p.delete('duo'); const q = p.toString(); history.replaceState(null, '', location.pathname + (q ? '?' + q : '') + location.hash); } catch (e) { }
    try { MC.setEdition(MC.state.edition || 'xmas'); } catch (e) { console.warn(e); }
    // One tap to join: the browser asks for the camera, and iOS needs a tap before countdown beeps can play.
    setTimeout(() => openModal('guest', code), 0);
    return true;
  });
  // Only the host shoots: block Space and stage taps on the guest, and Space on the host until the friend's camera is in.
  addEventListener('keydown', (e) => {
    if (!D.active || e.code !== 'Space' || !onScreen('s-cam')) return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (D.role === 'guest') { e.preventDefault(); e.stopImmediatePropagation(); toast(GUEST_IDLE); }
    else if (D.role === 'host' && !MC.state.shooting && !vidOK(D.rv)) { e.preventDefault(); e.stopImmediatePropagation(); toast('친구 카메라가 들어오면 찍을 수 있어요'); }
  }, true);
  addEventListener('click', (e) => {
    if (!D.active || D.role !== 'guest') return;
    const st = $('#stage');
    if (st && e.target && st.contains(e.target)) e.stopPropagation();
  }, true);

  MC.onReady(() => {
    // 함께 tab (친구와 group) when the app shell is loaded; else a button in #slotIntro as before
    const S = MC.shell;
    if (S && typeof S.addHomeCard === 'function') {
      injectCSS();
      try { S.addHomeCard({ id: 'duo', tab: 'together', group: 'friends', order: 1, icon: '👯', title: '멀리 있는 친구와 같이 찍기', desc: '코드 하나로 두 카메라를 한 프레임에 담아요', onClick: () => openModal('choose') }); return; }
      catch (e) { /* fall back below */ }
    }
    const slot = $('#slotIntro');
    if (!slot) return;
    injectCSS();
    slot.appendChild(h('button', { class: 'secondary duo-entry', on: { click: () => openModal('choose') } },
      ['👯 멀리 있는 친구와 같이 찍기', h('span', { class: 'duo-pro', text: 'PRO' })]));
  });

  // debug/test handle
  MC.duo = { state: D, end: () => endDuo('같이 찍기를 끝냈어요'), join: startGuest, host: startHost };
})();

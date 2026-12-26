/* Moment Cut — 📱 폰으로 셔터 (phone remote).
 *
 * Host (the device with the camera, e.g. an iPad): "📱 폰으로 셔터" in the camera panel (#slotCam) opens a dialog with a
 * QR code. The QR holds <app>?remote=<peer id>; the peer id is a fresh 128-bit random value ('mcrc' + 32 hex), so it
 * can't be guessed. With the backend configured and a 'remote' room kind on the server, MC.rooms.create('remote') is
 * used instead: the server issues the secret peer id plus a 6-digit code that can be typed on the phone (rate-limited
 * room-join). Without it, pairing is QR / link only and needs no server.
 *
 * Phone (?remote=<id>, routed with MC.hooks.route → screen s-remote): a big shutter, start/stop, timer choice,
 * "마지막 컷 다시" and the live status (n/8, the countdown). It never receives photos: only short JSON status messages.
 * Transport: PeerJS data connection with the app's TURN servers (MC.iceServers / MC.makePeer), so LTE works too.
 *
 * Messages (JSON strings). Phone → host: hello, shoot, stop, timer {v}, retake, ping.
 *   Host → phone: st {…status}, shot {n}, msg {text}, busy, bye.
 * Public: MC.remote = { open(), close(), connected(), hosting(), press(src), status(), _t }
 */
(() => {
  'use strict';
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const ID_RE = /^mc(?:rc)?[0-9a-f]{32}$/;
  const TIMERS = [0, 3, 5, 10];
  const PING_MS = 3000, HOST_DEAD_MS = 12000, PHONE_DEAD_MS = 15000, IDLE_CLOSE_MS = 20 * 60 * 1000;
  const SHOTS = () => MC.SHOTS || 8;

  const $ = (s, r) => (r || document).querySelector(s);
  const onScreen = (id) => { try { return MC.onScreen ? MC.onScreen(id) : !!($('#' + id) && $('#' + id).classList.contains('active')); } catch (e) { return false; } };
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* ignore */ } };
  const st = () => MC.state || {};
  function h(tag, props, kids) {
    const e = document.createElement(tag);
    for (const k in (props || {})) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else if (k === 'html') e.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, ''); else e.setAttribute(k, v);
    }
    (kids || []).forEach((c) => c && e.append(c));
    return e;
  }
  function randomId() {
    const a = new Uint8Array(16);
    crypto.getRandomValues(a);   // no Math.random fallback: an id must be unguessable
    return 'mcrc' + Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  const isOpen = (c) => !!(c && c.open);
  function send(c, o) { if (!isOpen(c)) return false; try { c.send(JSON.stringify(o)); return true; } catch (e) { return false; } }
  function parse(d) {
    if (typeof d !== 'string' || d.length > 512) return null;
    try { const o = JSON.parse(d); return o && typeof o === 'object' && typeof o.t === 'string' ? o : null; } catch (e) { return null; }
  }
  const vibrate = (p) => { try { if (navigator.vibrate) navigator.vibrate(p); } catch (e) { /* ignore */ } };

  /* ================= shutter semantics (shared with the phone commands) ================= */
  function countingDown() { const s = st(); return !!s.shooting && typeof s.manualResolve !== 'function'; }
  // → 'shot' (manual mode: took the waiting shot) | 'start' (countdown started) | 'busy' | 'not-cam' | 'guest'
  function press() {
    const s = st();
    if (!onScreen('s-cam')) return 'not-cam';
    if (document.body.classList.contains('duo-guest')) return 'guest';
    if (typeof s.manualResolve === 'function') { s.manualResolve(); return 'shot'; }
    if (s.shooting) return 'busy';
    const b = $('#shootBtn');
    if (!b || b.disabled) return 'busy';
    b.click();
    return 'start';
  }
  function setIdle() {
    if (typeof MC.setCamIdle === 'function') { try { MC.setCamIdle(); return; } catch (e) { /* fall through */ } }
    const s = st(), lab = $('#shotLabel'), b = $('#shootBtn');
    if (lab) lab.textContent = s.retake >= 0 ? `${s.retake + 1}번 컷을 다시 찍어요` : '준비되면 촬영 버튼을 눌러요';
    if (b) { b.disabled = false; b.textContent = s.retake >= 0 ? `${s.retake + 1}번 컷 다시 찍기` : '촬영 시작'; }
  }
  function stop() {
    const s = st();
    if (!s.shooting) return false;
    try { MC.cancelShooting(); } catch (e) { return false; }
    setIdle();
    toast('촬영을 멈췄어요');
    return true;
  }
  function setTimer(v) {
    v = +v; if (!TIMERS.includes(v) || st().shooting) return false;
    const b = $(`#timerSeg button[data-v="${v}"]`);
    if (b) b.click(); else { st().timer = v; try { MC.savePrefs(); } catch (e) { /* ignore */ } }
    const o = $(`#mcsTimer button[data-v="${v}"]`);   // shell's copy in 설정 > 촬영, if drawn
    if (o) document.querySelectorAll('#mcsTimer button').forEach((x) => { const on = x === o; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on ? 'true' : 'false'); });
    return st().timer === v;
  }
  let lastIdx = -1;
  function canRetake() {
    const s = st();
    return !s.shooting && (s.shots || []).length > 0 && (onScreen('s-select') || onScreen('s-cam'));
  }
  function retakeLast() {
    if (!canRetake()) return false;
    const s = st();
    const i = lastIdx >= 0 && lastIdx < s.shots.length ? lastIdx : s.shots.length - 1;
    s.retake = i;
    try { MC.renderThumbs(); } catch (e) { /* ignore */ }
    setIdle();
    if (!onScreen('s-cam')) MC.show('s-cam');
    return press() === 'start';
  }
  MC.hooks.afterShot.push((i) => { lastIdx = i; if (H.conn) send(H.conn, { t: 'shot', n: i + 1 }); pushSoon(); });
  MC.hooks.onReset.push(() => { lastIdx = -1; pushSoon(); });

  /* ================= host ================= */
  const H = { peer: null, conn: null, id: '', code: '', room: null, lastRx: 0, idleT: 0, pingT: 0, pushT: 0, opening: false, state: 'off' };
  const ui = {};

  function status() {
    const s = st(), cnt = $('#count'), lab = $('#shotLabel');
    const scr = onScreen('s-cam') ? 'cam' : onScreen('s-select') ? 'select' : onScreen('s-edit') ? 'edit' : 'other';
    const c = String((cnt && cnt.textContent) || '').trim();
    return {
      t: 'st', scr, shooting: !!s.shooting, n: (s.shots || []).length, total: SHOTS(),
      count: /^\d{1,2}$/.test(c) ? +c : 0, waiting: typeof s.manualResolve === 'function',
      timer: +s.timer || 0, label: String((lab && lab.textContent) || '').slice(0, 60),
      retake: Number.isInteger(s.retake) ? s.retake : -1, canRetake: canRetake(),
      canStart: scr === 'cam' && !s.shooting && !!($('#shootBtn') && !$('#shootBtn').disabled),
      guest: document.body.classList.contains('duo-guest')
    };
  }
  function pushSoon() {
    if (!isOpen(H.conn) || H.pushT) return;
    H.pushT = setTimeout(() => { H.pushT = 0; send(H.conn, status()); }, 60);
  }

  function hostCmd(o) {
    H.lastRx = Date.now();
    let r;
    switch (o.t) {
      case 'hello': case 'ping': break;
      case 'shoot':
        r = press();
        if (r === 'not-cam') send(H.conn, { t: 'msg', text: onScreen('s-select') ? '지금은 사진을 고르는 화면이에요.' : '먼저 촬영 화면을 열어 주세요.' });
        else if (r === 'busy') send(H.conn, { t: 'msg', text: '카운트다운 중이에요.' });
        else if (r === 'guest') send(H.conn, { t: 'msg', text: '같이 찍기에서는 친구 쪽에서 찍어요.' });
        break;
      case 'stop': if (!stop()) send(H.conn, { t: 'msg', text: '찍는 중이 아니에요.' }); break;
      case 'timer': if (!setTimer(o.v)) send(H.conn, { t: 'msg', text: '찍는 중에는 타이머를 바꿀 수 없어요.' }); break;
      case 'retake': if (!retakeLast()) send(H.conn, { t: 'msg', text: '다시 찍을 컷이 없어요.' }); break;
      default: return;
    }
    pushSoon();
  }

  function setHostState(s, text) {
    H.state = s;
    if (ui.status) ui.status.textContent = text || '';
    updateCamBtn();
  }
  function updateCamBtn() {
    const b = ui.camBtn; if (!b) return;
    const on = H.state === 'connected';
    b.textContent = on ? '📱 폰 리모컨 연결됨' : '📱 폰으로 셔터';
    b.classList.toggle('on', on);
    b.setAttribute('aria-label', on ? '폰 리모컨 연결됨, 연결 설정 열기' : '폰으로 셔터 누르기 설정');
    b.hidden = document.body.classList.contains('duo-guest');
    if (ui.badge) ui.badge.hidden = !on;
    if (ui.drop) ui.drop.hidden = !on;
  }

  async function startHost() {
    if (H.peer || H.opening) return;
    if (!window.Peer || !(window.crypto && crypto.getRandomValues)) { setHostState('error', '이 브라우저에서는 폰 리모컨을 쓸 수 없어요.'); return; }
    H.opening = true;
    setHostState('opening', '연결을 준비하고 있어요…');
    let id = '', code = '', room = null;
    try {
      if (MC.rooms && MC.rooms.available && MC.rooms.available()) {
        try { room = await MC.rooms.create('remote'); id = room.peerId; code = room.code; }
        catch (e) { room = null; }   // the server has no 'remote' rooms yet (or is offline): QR-only pairing below
      }
      if (!ID_RE.test(id)) { if (room) { try { room.close(); } catch (e) { /* ignore */ } room = null; } id = randomId(); code = ''; }
      let ice = null; try { ice = await MC.iceServers(); } catch (e) { /* default STUN */ }
      const peer = new window.Peer(id, { debug: 0, config: ice ? { iceServers: ice, iceCandidatePoolSize: 4 } : undefined });
      H.peer = peer; H.id = id; H.code = code; H.room = room;
      peer.on('open', () => {
        if (H.peer !== peer) return;
        drawLink();
        setHostState('waiting', '폰을 기다리고 있어요…');
      });
      peer.on('connection', onConn);
      peer.on('disconnected', () => { if (H.peer === peer && !peer.destroyed) setTimeout(() => { try { if (H.peer === peer && peer.disconnected && !peer.destroyed) peer.reconnect(); } catch (e) { /* ignore */ } }, 1500); });
      peer.on('error', (e) => {
        if (H.peer !== peer) return;
        const t = e && e.type;
        if (t === 'peer-unavailable') return;
        if (t === 'unavailable-id') { stopHost(true); startHost(); return; }
        if (H.state === 'opening') { stopHost(true); setHostState('error', '연결 서버에 닿지 못했어요. 잠시 뒤 다시 시도해 주세요.'); }
      });
      armIdle();
    } catch (e) {
      console.warn('remote host', e);
      stopHost(true);
      setHostState('error', '연결을 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.');
    } finally { H.opening = false; }
  }
  function onConn(c) {
    if (isOpen(H.conn)) {   // one phone at a time
      c.on('open', () => { send(c, { t: 'busy' }); setTimeout(() => { try { c.close(); } catch (e) { /* ignore */ } }, 300); });
      return;
    }
    H.conn = c;
    c.on('open', () => {
      if (H.conn !== c) return;
      H.lastRx = Date.now();
      setHostState('connected', '폰이 연결됐어요. 이제 폰으로 찍을 수 있어요.');
      toast('📱 폰 리모컨이 연결됐어요');
      send(c, status());
      clearInterval(H.pingT);
      H.pingT = setInterval(() => {
        if (H.conn !== c) return;
        if (Date.now() - H.lastRx > PHONE_DEAD_MS) { dropConn('폰과 연결이 끊겼어요. QR을 다시 찍으면 돼요.'); return; }
        send(c, status());
      }, PING_MS);
      armIdle();
    });
    c.on('data', (d) => { if (H.conn !== c) return; const o = parse(typeof d === 'string' ? d : (d && d.byteLength != null ? new TextDecoder().decode(d) : '')); if (o) hostCmd(o); });
    c.on('close', () => { if (H.conn === c) dropConn('폰과 연결이 끊겼어요. QR을 다시 찍으면 돼요.'); });
    c.on('error', () => { if (H.conn === c) dropConn('폰과 연결이 끊겼어요.'); });
  }
  function dropConn(text) {
    const c = H.conn; H.conn = null;
    clearInterval(H.pingT); H.pingT = 0;
    if (c) { send(c, { t: 'bye' }); setTimeout(() => { try { c.close(); } catch (e) { /* ignore */ } }, 250); }
    if (H.peer) { setHostState('waiting', text || '폰을 기다리고 있어요…'); if (text) toast('📱 ' + text.split('.')[0]); }
    armIdle();
  }
  function armIdle() {
    clearTimeout(H.idleT);
    H.idleT = setTimeout(() => { if (!isOpen(H.conn) && H.peer) { stopHost(true); setHostState('off', '오래 연결이 없어서 닫았어요.'); } }, IDLE_CLOSE_MS);
  }
  function stopHost(quiet) {
    clearTimeout(H.idleT); clearInterval(H.pingT); clearTimeout(H.pushT); H.pingT = H.pushT = 0;
    const c = H.conn, peer = H.peer;
    H.conn = null;
    if (isOpen(c)) send(c, { t: 'bye' });   // let 'bye' leave before the connection goes
    setTimeout(() => { try { if (c) c.close(); } catch (e) { /* ignore */ } try { if (peer) peer.destroy(); } catch (e) { /* ignore */ } }, isOpen(c) ? 250 : 0);
    if (H.room) { try { H.room.close(); } catch (e) { /* ignore */ } }
    H.peer = null; H.room = null; H.id = ''; H.code = '';
    if (!quiet) setHostState('off', '');
    else updateCamBtn();
  }
  const linkFor = (id) => MC.appBase() + '?remote=' + encodeURIComponent(id);
  function drawLink() {
    if (!ui.qr) return;
    const x = ui.qr.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, ui.qr.width, ui.qr.height);
    if (H.id) { try { MC.drawQR(linkFor(H.id), ui.qr); } catch (e) { console.warn(e); } }
    ui.codeRow.hidden = !H.code;
    ui.code.textContent = H.code ? H.code.slice(0, 3) + ' ' + H.code.slice(3) : '';
    ui.copy.disabled = !H.id;
  }

  /* host dialog */
  function ensureHostUI() {
    if (ui.modal) return;
    ui.qr = h('canvas', { width: 240, height: 240, class: 'mcr-qr', role: 'img', 'aria-label': '폰으로 찍을 QR 코드' });
    ui.code = h('b', { class: 'mcr-code' });
    ui.codeRow = h('p', { class: 'mcr-coderow', hidden: true }, [document.createTextNode('QR 대신 코드로도 돼요 (폰: 함께 › 폰을 리모컨으로) '), ui.code]);
    ui.status = h('p', { class: 'mcr-status', role: 'status', 'aria-live': 'polite' });
    ui.copy = h('button', { class: 'secondary', type: 'button', text: '링크 복사', onclick: copyLink });
    ui.drop = h('button', { class: 'secondary', type: 'button', text: '연결 끊기', hidden: true, onclick: () => { stopHost(); closeModal(); toast('폰 리모컨 연결을 끊었어요'); } });
    ui.card = h('div', { class: 'modal-card mcr-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mcrT', tabindex: '-1' }, [
      h('button', { class: 'close', type: 'button', 'aria-label': '닫기', text: '✕', onclick: closeModal }),
      h('h2', { id: 'mcrT', text: '📱 폰으로 셔터' }),
      h('p', { text: '폰 카메라로 QR을 찍으면 그 폰이 리모컨이 돼요. 와이파이든 LTE든 괜찮아요.' }),
      ui.qr, ui.codeRow, ui.status,
      h('div', { class: 'mcr-row' }, [ui.copy, ui.drop]),
      h('p', { class: 'small', text: '폰에는 사진이 가지 않고 셔터 신호만 오가요. 연결은 이 창을 닫아도 유지돼요.' })
    ]);
    ui.modal = h('div', { class: 'modal mcr-modal', hidden: true, onclick: (e) => { if (e.target === ui.modal) closeModal(); } }, [ui.card]);
    ui.modal.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeModal(); } });
    document.body.appendChild(ui.modal);
  }
  let lastFocus = null;
  function openModal() {
    ensureHostUI();
    lastFocus = document.activeElement;
    ui.modal.hidden = false;
    drawLink();
    updateCamBtn();
    if (!H.peer) startHost();
    else if (H.state === 'connected') setHostState('connected', '폰이 연결돼 있어요.');
    setTimeout(() => { try { ui.card.focus(); } catch (e) { /* ignore */ } }, 30);
  }
  function closeModal() {
    if (!ui.modal || ui.modal.hidden) return;
    ui.modal.hidden = true;
    try { if (lastFocus && lastFocus.focus) lastFocus.focus(); } catch (e) { /* ignore */ }
  }
  async function copyLink() {
    if (!H.id) return;
    try { await navigator.clipboard.writeText(linkFor(H.id)); toast('링크를 복사했어요. 폰에서 열어 주세요'); }
    catch (e) { toast('복사하지 못했어요. QR을 찍어 주세요'); }
  }

  /* ================= phone (remote control) ================= */
  const R = { peer: null, conn: null, hostId: '', lastRx: 0, pingT: 0, tries: 0, st: null, wake: null, on: false, retryT: 0 };
  const rui = {};
  function ensureRemoteUI() {
    if (rui.sec) return;
    const main = $('main') || document.body;
    rui.pill = h('span', { class: 'mcr-pill', role: 'status', 'aria-live': 'polite', text: '연결 중…' });
    rui.big = h('div', { class: 'mcr-big', 'aria-hidden': 'true' });
    rui.label = h('p', { class: 'mcr-label', role: 'status', 'aria-live': 'polite' });
    rui.dots = h('div', { class: 'mcr-dots', 'aria-hidden': 'true' });
    rui.shutter = h('button', { class: 'mcr-shutter', type: 'button', 'aria-label': '셔터', onclick: () => cmd('shoot') }, [h('span', { class: 'mcr-ring' }), h('span', { class: 'mcr-sh-t', text: '촬영 시작' })]);
    rui.stop = h('button', { class: 'secondary mcr-stop', type: 'button', text: '■ 멈추기', onclick: () => cmd('stop') });
    rui.re = h('button', { class: 'secondary mcr-re', type: 'button', text: '↻ 마지막 컷 다시', onclick: () => cmd('retake') });
    rui.timer = h('div', { class: 'seg mcr-timer', role: 'group', 'aria-label': '타이머' },
      TIMERS.map((v) => h('button', { type: 'button', 'data-v': String(v), text: v ? v + '초' : '수동', onclick: () => cmd('timer', { v }) })));
    rui.retry = h('button', { class: 'primary mcr-retry', type: 'button', text: '다시 연결', hidden: true, onclick: () => connectRemote(R.hostId) });
    rui.ctl = h('div', { class: 'mcr-ctl' }, [rui.big, rui.label, rui.dots, rui.shutter, h('div', { class: 'mcr-row' }, [rui.stop, rui.re]), h('h3', { text: '타이머' }), rui.timer]);
    // code entry (opened from 함께 without a QR)
    rui.input = h('input', { id: 'mcrCode', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '7', placeholder: '123 456', 'aria-label': '6자리 코드', class: 'mcr-input' });
    rui.join = h('button', { class: 'primary', type: 'button', text: '연결하기', onclick: joinByCode });
    rui.joinMsg = h('p', { class: 'small mcr-joinmsg', role: 'status', 'aria-live': 'polite' });
    rui.codeBox = h('div', { class: 'mcr-join' }, [h('label', { class: 'small', for: 'mcrCode', text: '촬영 기기 화면에 코드가 보이면 입력해요' }), h('div', { class: 'mcr-row' }, [rui.input, rui.join]), rui.joinMsg]);
    rui.entry = h('div', { class: 'mcr-entry', hidden: true }, [
      h('p', { text: '촬영할 기기(아이패드 등)에서 카메라 화면의 📱 폰으로 셔터를 누르고, 이 폰의 카메라로 QR을 찍어요.' }),
      rui.codeBox
    ]);
    rui.sec = h('section', { class: 'screen', id: 's-remote', 'aria-labelledby': 'mcrRT' }, [
      h('div', { class: 'mcr-wrap' }, [
        h('div', { class: 'mcr-head' }, [h('h2', { id: 'mcrRT', text: '📱 리모컨' }), rui.pill]),
        rui.ctl, rui.entry, rui.retry,
        h('p', { class: 'small mcr-note', text: '이 폰에는 사진이 오지 않아요. 셔터 신호만 보내요.' }),
        h('button', { class: 'linkbtn', type: 'button', text: '리모컨 끝내기', onclick: () => { endRemote(); try { if (typeof MC.goEditionPicker === 'function') MC.goEditionPicker(); else MC.show('s-edition'); } catch (e) { MC.show('s-edition'); } try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ } } })
      ])
    ]);
    main.appendChild(rui.sec);
  }
  function enterRemote() {
    injectCSS();
    ensureRemoteUI();
    R.on = true;
    document.body.classList.add('mcr-remote');
    MC.show('s-remote');
  }
  function cmd(t, extra) {
    if (!isOpen(R.conn)) { renderRemote(); return; }
    send(R.conn, Object.assign({ t }, extra || {}));
    if (t === 'shoot') vibrate(15);
  }
  function setPill(text, cls) { if (rui.pill) { rui.pill.textContent = text; rui.pill.className = 'mcr-pill ' + (cls || ''); } }
  function renderRemote() {
    if (!rui.sec) return;
    const s = R.st, conn = isOpen(R.conn) && !!s;
    rui.ctl.hidden = !R.hostId;
    rui.entry.hidden = !!R.hostId;
    rui.retry.hidden = !(R.hostId && !isOpen(R.conn) && !R.peer);
    const dis = !conn;
    let big = '', label = '', sh = '촬영 시작', shDis = dis;
    if (!conn) label = R.hostId ? (R.peer ? '연결하는 중이에요…' : '연결이 끊겼어요.') : '';
    else if (s.guest) { label = '같이 찍기 중에는 친구 쪽에서 찍어요.'; shDis = true; }
    else if (s.scr === 'select') label = '찍기 끝! 화면에서 네 장을 골라요.';
    else if (s.scr === 'edit') label = '꾸미는 중이에요.';
    else if (s.scr !== 'cam') label = '촬영 화면을 열면 찍을 수 있어요.';
    else if (s.shooting && s.count) { big = String(s.count); label = s.label || '카운트다운'; sh = '카운트다운 중'; shDis = true; }
    else if (s.waiting) { label = (s.label || '') + ' · 셔터를 눌러 찍어요'; sh = '찰칵'; }
    else if (s.shooting) { label = s.label || '찍는 중…'; sh = '찍는 중…'; shDis = true; }
    else { label = s.retake >= 0 ? `${s.retake + 1}번 컷을 다시 찍어요` : '준비되면 셔터를 눌러요'; sh = s.retake >= 0 ? '다시 찍기' : '촬영 시작'; shDis = !s.canStart; }
    rui.big.textContent = big; rui.big.classList.toggle('on', !!big);
    if (rui.label.textContent !== label) rui.label.textContent = label;
    rui.shutter.disabled = shDis;
    rui.shutter.querySelector('.mcr-sh-t').textContent = sh;
    rui.shutter.setAttribute('aria-label', '셔터: ' + sh);
    rui.stop.disabled = dis || !s.shooting;
    rui.re.disabled = dis || !s.canRetake;
    const tot = (s && s.total) || 8, n = (s && s.n) || 0;
    if (rui.dots.childElementCount !== tot) { rui.dots.innerHTML = ''; for (let i = 0; i < tot; i++) rui.dots.appendChild(h('i')); }
    Array.from(rui.dots.children).forEach((d, i) => d.classList.toggle('on', i < n));
    rui.dots.setAttribute('title', `${n} / ${tot}`);
    rui.timer.querySelectorAll('button').forEach((b) => { const on = conn && +b.dataset.v === s.timer; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); b.disabled = dis || s.shooting; });
  }
  async function connectRemote(hostId) {
    if (!ID_RE.test(hostId || '')) return;
    endRemote(true);
    R.hostId = hostId; R.on = true;
    setPill('연결 중…', 'wait');
    renderRemote();
    let peer;
    try { peer = await MC.makePeer(); }
    catch (e) { setPill('연결 실패', 'err'); R.peer = null; renderRemote(); return; }
    if (R.hostId !== hostId) { try { peer.destroy(); } catch (e) { /* ignore */ } return; }
    R.peer = peer;
    peer.on('open', () => {
      if (R.peer !== peer) return;
      const c = peer.connect(hostId, { serialization: 'raw', reliable: true });
      R.conn = c;
      c.on('open', () => {
        if (R.conn !== c) return;
        R.tries = 0; R.lastRx = Date.now();
        setPill('연결됨', 'ok');
        send(c, { t: 'hello', v: 1 });
        clearInterval(R.pingT);
        R.pingT = setInterval(() => {
          if (R.conn !== c) return;
          send(c, { t: 'ping' });
          if (Date.now() - R.lastRx > HOST_DEAD_MS) lost('연결이 끊겼어요');
        }, PING_MS);
        wakeOn();
        renderRemote();
      });
      c.on('data', (d) => { if (R.conn === c) remoteMsg(parse(typeof d === 'string' ? d : (d && d.byteLength != null ? new TextDecoder().decode(d) : ''))); });
      c.on('close', () => { if (R.conn === c) lost('연결이 끊겼어요'); });
      c.on('error', () => { if (R.conn === c) lost('연결이 끊겼어요'); });
    });
    peer.on('error', (e) => {
      if (R.peer !== peer) return;
      if (e && e.type === 'peer-unavailable') { lost('촬영 기기를 찾지 못했어요', true); return; }
      lost('연결하지 못했어요');
    });
  }
  function remoteMsg(o) {
    if (!o) return;
    R.lastRx = Date.now();
    if (o.t === 'st') {
      const prevCount = R.st && R.st.count;
      R.st = {
        scr: String(o.scr || 'other'), shooting: !!o.shooting, n: Math.max(0, Math.min(99, o.n | 0)), total: Math.max(1, Math.min(99, o.total | 0 || 8)),
        count: Math.max(0, Math.min(99, o.count | 0)), waiting: !!o.waiting, timer: TIMERS.includes(+o.timer) ? +o.timer : 0,
        label: String(o.label || '').slice(0, 60), retake: Number.isInteger(o.retake) ? o.retake : -1, canRetake: !!o.canRetake, canStart: !!o.canStart, guest: !!o.guest
      };
      if (R.st.count && R.st.count !== prevCount) vibrate(8);
      renderRemote();
    } else if (o.t === 'shot') { vibrate([20, 40, 20]); flashRemote(); }
    else if (o.t === 'msg') toast(String(o.text || '').slice(0, 80));
    else if (o.t === 'busy') lost('다른 폰이 이미 연결돼 있어요', true);
    else if (o.t === 'bye') lost('촬영 기기에서 연결을 끊었어요', true);
  }
  function flashRemote() {
    if (!rui.sec) return;
    rui.sec.classList.remove('mcr-flash'); void rui.sec.offsetWidth; rui.sec.classList.add('mcr-flash');
  }
  function lost(text, final) {
    const hostId = R.hostId;
    teardownRemote();
    R.hostId = hostId;
    setPill(text, 'err');
    renderRemote();
    if (!final && R.on && R.tries < 3 && document.visibilityState !== 'hidden') {   // short automatic retries (phones drop sockets)
      R.tries++;
      clearTimeout(R.retryT);
      R.retryT = setTimeout(() => { if (R.on && R.hostId === hostId && !R.peer) connectRemote(hostId); }, 1500 * R.tries);
    }
  }
  function teardownRemote() {
    clearInterval(R.pingT); R.pingT = 0;
    if (R.conn) { try { R.conn.close(); } catch (e) { /* ignore */ } }
    if (R.peer) { try { R.peer.destroy(); } catch (e) { /* ignore */ } }
    R.conn = null; R.peer = null; R.st = null;
    wakeOff();
  }
  function endRemote(keepOn) {
    clearTimeout(R.retryT);
    teardownRemote();
    R.hostId = ''; R.tries = 0;
    if (!keepOn) { R.on = false; document.body.classList.remove('mcr-remote'); }
  }
  async function wakeOn() { try { if (navigator.wakeLock && !R.wake) { R.wake = await navigator.wakeLock.request('screen'); R.wake.addEventListener('release', () => { R.wake = null; }); } } catch (e) { R.wake = null; } }
  function wakeOff() { try { if (R.wake) R.wake.release(); } catch (e) { /* ignore */ } R.wake = null; }
  document.addEventListener('visibilitychange', () => {
    if (!R.on || !rui.sec) return;
    if (document.visibilityState === 'visible') { if (isOpen(R.conn)) wakeOn(); else if (R.hostId && !R.peer) { R.tries = 0; connectRemote(R.hostId); } }
  });
  async function joinByCode() {
    const code = String(rui.input.value || '').replace(/\D/g, '');
    if (code.length !== 6) { rui.joinMsg.textContent = '6자리 코드를 입력해 주세요.'; return; }
    if (!(MC.rooms && MC.rooms.available && MC.rooms.available())) { rui.joinMsg.textContent = '코드 연결은 아직 쓸 수 없어요. QR을 찍어 연결해 주세요.'; return; }
    rui.join.disabled = true; rui.joinMsg.textContent = '찾는 중…';
    try {
      const r = await MC.rooms.join(code, 'remote');
      if (!ID_RE.test(String(r.peerId || ''))) throw new Error('bad id');
      rui.joinMsg.textContent = '';
      connectRemote(String(r.peerId));
    } catch (e) {
      rui.joinMsg.textContent = (e && e.code === 'bad_request') ? '코드 연결은 아직 쓸 수 없어요. QR을 찍어 연결해 주세요.' : (MC.rooms.message ? MC.rooms.message(e, 'guest') : '연결하지 못했어요.');
    } finally { rui.join.disabled = false; }
  }
  function openEntry() {
    enterRemote();
    endRemote(true);
    R.on = true;
    rui.codeBox.hidden = !(MC.rooms && MC.rooms.available && MC.rooms.available());
    setPill('대기', '');
    renderRemote();
  }

  // The core starts its music on the first pointerdown / keydown; keep the remote page silent (as js/message.js does).
  const quiet = (e) => { if (R.on && onScreen('s-remote')) e.stopImmediatePropagation(); };
  addEventListener('pointerdown', quiet, true);
  addEventListener('keydown', quiet, true);

  MC.hooks.route.push((q) => {
    if (!q.has('remote')) return false;
    const id = String(q.get('remote') || '');
    enterRemote();
    if (ID_RE.test(id)) connectRemote(id);
    else { openEntry(); setPill('주소가 올바르지 않아요', 'err'); }
    return true;
  });
  MC.hooks.onShow.push((id) => {
    if (R.on && id !== 's-remote') endRemote();
    if (id === 's-cam' || id === 's-select' || id === 's-edit') pushSoon();
    if (id === 's-cam') updateCamBtn();
    else closeModal();
  });
  addEventListener('pagehide', () => { if (H.peer) stopHost(true); if (R.on) teardownRemote(); });

  /* ================= CSS ================= */
  let cssDone = false;
  function injectCSS() {
    if (cssDone) return; cssDone = true;
    const s = document.createElement('style'); s.id = 'mcr-css';
    s.textContent = `
  .mcr-cam{display:flex;flex-direction:column;gap:6px;margin:6px 0 10px}
  .mcr-cambtn{width:100%;min-height:44px}
  .mcr-cambtn.on{border-color:var(--mc-gold);color:var(--mc-gold);background:var(--mc-sel-bg)}
  .mcr-badge{position:absolute;right:14px;bottom:14px;z-index:2;padding:6px 12px;border-radius:var(--mc-r-pill);background:rgba(6,10,28,.6);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);border:1px solid rgba(242,193,78,.5);color:#fff;font-size:var(--mc-fs-xs);pointer-events:none}
  .mcr-badge[hidden]{display:none}
  .modal-card.mcr-card{max-width:420px;text-align:center}
  .mcr-card [hidden]{display:none!important}
  .mcr-qr{display:block;margin:10px auto;width:220px;height:220px;border-radius:12px;background:#fff}
  .mcr-code{font-family:var(--mc-font-brand);font-size:var(--mc-fs-xl);letter-spacing:.08em;color:var(--mc-gold)}
  .mcr-status{min-height:1.5em;color:var(--mc-muted);font-size:var(--mc-fs-sm)}
  .mcr-row{display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin:8px 0}
  .mcr-row > *{min-height:44px}
  body.mcr-remote .mc-tabbar,body.mcr-remote #slotHeader,body.mcr-remote #edBtn,body.mcr-remote #mcsSetBtn,body.mcr-remote #fsBtn{display:none!important}
  body.mcr-remote main{padding-bottom:24px}
  .mcr-wrap{max-width:440px;margin:0 auto;padding:8px 4px 24px;text-align:center}
  .mcr-wrap [hidden]{display:none!important}
  .mcr-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px}
  .mcr-head h2{margin:0;font-size:var(--mc-fs-xl)}
  .mcr-pill{padding:5px 12px;border-radius:var(--mc-r-pill);font-size:var(--mc-fs-sm);border:1px solid var(--mc-border);color:var(--mc-muted);background:var(--mc-surface)}
  .mcr-pill.ok{color:#bff0cf;border-color:rgba(120,220,160,.5)}
  .mcr-pill.err{color:var(--mc-danger);border-color:rgba(255,179,187,.45)}
  .mcr-big{height:0;overflow:hidden;font-family:var(--mc-font-brand);font-style:italic;font-weight:700;font-size:96px;line-height:1;color:var(--mc-gold);transition:height .2s}
  .mcr-big.on{height:104px}
  .mcr-label{min-height:2.8em;margin:6px 0 4px;font-size:var(--mc-fs-lg);line-height:1.4;word-break:keep-all}
  .mcr-dots{display:flex;gap:8px;justify-content:center;margin:0 0 18px}
  .mcr-dots i{width:12px;height:12px;border-radius:50%;border:2px solid var(--mc-border-strong)}
  .mcr-dots i.on{background:var(--mc-gold);border-color:var(--mc-gold)}
  .mcr-shutter{position:relative;display:flex;align-items:center;justify-content:center;width:min(62vw,220px);aspect-ratio:1;margin:0 auto 16px;border-radius:50%;border:none;cursor:pointer;
    background:radial-gradient(circle at 50% 40%,#fff 0,#f3ecdc 60%,#d9cdb3 100%);color:var(--mc-ink,#0b1230);box-shadow:0 12px 36px rgba(0,0,0,.45),inset 0 -6px 14px rgba(0,0,0,.12);touch-action:manipulation;-webkit-tap-highlight-color:transparent}
  .mcr-shutter .mcr-ring{position:absolute;inset:-10px;border-radius:50%;border:4px solid var(--mc-gold);opacity:.85}
  .mcr-shutter .mcr-sh-t{font-size:var(--mc-fs-xl);font-weight:700;word-break:keep-all;padding:0 18px}
  .mcr-shutter:active:not(:disabled){transform:scale(.96)}
  .mcr-shutter:disabled{opacity:.45;cursor:default}
  .mcr-shutter:focus-visible{outline:3px solid var(--mc-focus);outline-offset:14px}
  .mcr-timer{max-width:340px;margin:0 auto 12px}
  .mcr-timer button{min-height:44px}
  .mcr-ctl h3{margin:8px 0 6px;font-size:var(--mc-fs-sm);color:var(--mc-muted);font-weight:500}
  .mcr-entry{margin:12px 0;color:var(--mc-text);line-height:1.6}
  .mcr-input{min-height:44px;width:9em;font-size:var(--mc-fs-xl);text-align:center;letter-spacing:.1em;border-radius:var(--mc-r-sm);border:1px solid var(--mc-border-strong);background:var(--mc-sunken);color:var(--mc-text)}
  .mcr-note{margin-top:14px;color:var(--mc-faint)}
  .mcr-flash{animation:mcrFlash .35s ease-out}
  @keyframes mcrFlash{0%{background:rgba(255,255,255,.35)}100%{background:transparent}}
  @media (prefers-reduced-motion:reduce){.mcr-flash{animation:none}.mcr-big{transition:none}.mcr-shutter:active:not(:disabled){transform:none}}
  @media print{.mcr-badge,.mcr-modal{display:none!important}}`;
    (document.head || document.body).appendChild(s);
  }

  /* ================= wiring ================= */
  MC.onReady(() => {
    injectCSS();
    const slot = $('#slotCam');
    if (slot) {
      ui.camBtn = h('button', { class: 'secondary mcr-cambtn', type: 'button', id: 'mcrCamBtn', text: '📱 폰으로 셔터', onclick: openModal });
      slot.appendChild(h('div', { class: 'mcr-cam' }, [ui.camBtn]));
    }
    const stage = $('#stage');
    if (stage) { ui.badge = h('div', { class: 'mcr-badge', hidden: true, 'aria-hidden': 'true', text: '📱 리모컨 연결됨' }); stage.appendChild(ui.badge); }
    try {
      const mo = new MutationObserver(pushSoon);
      ['#count', '#shotLabel', '#shootBtn'].forEach((s) => { const e = $(s); if (e) mo.observe(e, { childList: true, characterData: true, subtree: true, attributes: s === '#shootBtn' }); });
    } catch (e) { /* ignore */ }
    try {
      if (MC.shell && typeof MC.shell.addHomeCard === 'function') {
        MC.shell.addHomeCard({ id: 'remote', icon: '📱', title: '폰을 리모컨으로', desc: '아이패드로 찍을 때 이 폰으로 셔터를 눌러요', tab: 'together', group: 'friends', order: 40, onClick: openEntry });
      }
    } catch (e) { console.warn(e); }
    updateCamBtn();
  });

  MC.remote = {
    open: openModal, close: () => stopHost(), connected: () => isOpen(H.conn), hosting: () => !!H.peer, press, status,
    _t: { H, R, hostCmd, remoteMsg, renderRemote, connectRemote, endRemote, randomId, ID_RE, retakeLast, setTimer, stop, openEntry, ui, rui }
  };
})();

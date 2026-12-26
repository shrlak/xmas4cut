// Moment Cut · gallery module — "손님이 자기 폰으로 찍기"
// Host shows a join QR; guests open the app on their own phones, shoot and decorate
// with the host's frame, and send the finished photo back. Photos gather in a live
// gallery + slideshow on the host. Peer-to-peer over PeerJS (same pattern as sendTo/startReceive).
//
// Wire protocol (JSON strings; binary = ArrayBuffer chunks of 64 KB; serialization 'raw'):
//   host → guest  {t:'cfg', edition, cfg}                         small frame config, inline
//                 {t:'cfg', edition, size} …chunks… {t:'end'}     large config (logo / bg image) as UTF-8 bytes
//                 {t:'ok'}                                       photo received
//   guest → host  {t:'photo', name, size, type} …chunks… {t:'end'}
(() => {
  'use strict';
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const CH = 64000;               // chunk size, same as sendTo()
  const MAX_BUF = 4e6;            // bufferedAmount ceiling, same as sendTo()
  const INLINE_CFG = 48000;       // above this the cfg goes as chunked bytes
  const MAX_PHOTO = 40e6;         // reject absurd sizes from a guest
  const MAX_CFG = 3e6;
  const BIG_STR = 400000;         // drop longer strings from cfg (except logo)
  const BG_MAX = 1400;            // custom background image is re-encoded to this size

  /* ---------------- small helpers ---------------- */
  function h(tag, props, ...kids) {
    const e = document.createElement(tag);
    if (props) for (const k in props) {
      const v = props[k];
      if (v == null) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k === 'hidden') e.hidden = !!v;
      else if (k.startsWith('on')) e[k] = v;
      else e.setAttribute(k, v);
    }
    for (const c of kids.flat()) {
      if (c == null || c === false) continue;
      e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return e;
  }
  const $ = (s) => document.querySelector(s);
  const sleep = (ms) => (MC.sleep ? MC.sleep(ms) : new Promise((r) => setTimeout(r, ms)));
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* ignore */ } };
  const stamp = () => { try { return MC.stamp(); } catch (e) { return String(Date.now()); } };
  const sizeOf = (d) => (d == null ? 0 : d.byteLength != null ? d.byteLength : (d.size || 0));
  const once = (o, ev, f) => (typeof o.once === 'function' ? o.once(ev, f) : o.on(ev, f));
  const off = (o, ev, f) => { try { if (typeof o.off === 'function') o.off(ev, f); } catch (e) { /* ignore */ } };
  const okEd = (ed) => (typeof MC.edOk === 'function' ? MC.edOk(ed) : ed === 'ny' || ed === 'xmas' ? ed : 'xmas');
  const err = (type) => Object.assign(new Error(type), { type });

  // Wait for `ev` on `obj`; reject on timeout or when `errSrc` emits 'error'.
  function waitFor(obj, ev, ms, errSrc) {
    return new Promise((res, rej) => {
      let done = false;
      const fin = (fn, v) => { if (done) return; done = true; clearTimeout(t); off(obj, ev, onOk); if (errSrc) off(errSrc, 'error', onErr); fn(v); };
      const onOk = (v) => fin(res, v);
      const onErr = (e) => fin(rej, e || err('error'));
      const t = setTimeout(() => fin(rej, err('timeout')), ms);
      once(obj, ev, onOk);
      if (errSrc) once(errSrc, 'error', onErr);
    });
  }

  // Collects one chunked transfer (meta → binary chunks → end) on a connection.
  function makeInbox(onDone) {
    const ib = { meta: null, parts: [], got: 0, ended: false };
    ib.start = (meta, limit) => {
      ib.meta = meta && meta.size > 0 && meta.size <= limit ? meta : null;
      ib.parts = []; ib.got = 0; ib.ended = false;
      return !!ib.meta;
    };
    ib.chunk = (d) => {
      if (!ib.meta) return;
      ib.parts.push(d); ib.got += sizeOf(d);
      if (ib.got > ib.meta.size + CH) { ib.meta = null; ib.parts = []; ib.got = 0; return; } // garbage, drop
      ib.check();
    };
    ib.end = () => { if (ib.meta) { ib.ended = true; ib.check(); } };
    ib.check = () => {
      if (!ib.meta || !ib.ended || ib.got < ib.meta.size) return;
      const m = ib.meta, parts = ib.parts;
      ib.meta = null; ib.parts = []; ib.got = 0; ib.ended = false;
      onDone(m, parts);
    };
    return ib;
  }

  // Send an ArrayBuffer in 64 KB chunks, respecting bufferedAmount like sendTo().
  async function pushBytes(conn, buf, onProgress) {
    let alive = true;
    const onClose = () => { alive = false; };
    conn.on('close', onClose);
    try {
      for (let o = 0; o < buf.byteLength; o += CH) {
        if (!alive || conn.open === false) throw err('dropped');
        while (conn.dataChannel && conn.dataChannel.bufferedAmount > MAX_BUF) {
          await sleep(25);
          if (!alive) throw err('dropped');
        }
        conn.send(buf.slice(o, o + CH));
        if (onProgress) onProgress(Math.min(1, (o + CH) / buf.byteLength));
      }
      if (!alive) throw err('dropped');
    } finally { off(conn, 'close', onClose); }
  }

  /* ---------------- CSS ---------------- */
  function injectCSS() {
    if (document.getElementById('mcg-css')) return;
    const css = `
#s-gallery .mcg{max-width:1100px;margin:0 auto;padding:4px 4px 40px}
.mcg-head{display:grid;grid-template-columns:auto 1fr;gap:22px;align-items:center;background:var(--panel);border:1px solid var(--line);border-radius:18px;padding:18px}
.mcg-qr{background:#fff;border-radius:14px;padding:8px;width:236px;height:236px;box-sizing:border-box}
.mcg-qr canvas{width:100%;height:100%;display:block;image-rendering:pixelated}
.mcg-info h2{margin:0 0 6px;color:var(--gold);font-weight:normal;font-size:24px}
.mcg-info p{margin:4px 0;color:var(--muted);font-size:15px}
.mcg-info .mcg-count{font-size:22px;color:var(--text);margin-top:10px}
.mcg-info .mcg-stat{font-size:14px}
.mcg-btns{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
.mcg-btns .primary{font-size:17px;padding:11px 22px}
.mcg-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;margin-top:18px}
.mcg-grid button{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:6px;cursor:pointer;position:relative;color:var(--text);font:inherit}
.mcg-grid button:hover{border-color:var(--gold)}
.mcg-grid button[hidden]{display:none}
.mcg-grid img{width:100%;height:220px;object-fit:contain;display:block}
.mcg-grid .mcg-new{position:absolute;top:8px;left:8px;background:var(--red,#e8384a);color:#fff;border-radius:999px;font-size:12px;padding:2px 8px}
.mcg-grid .mcg-no{position:absolute;bottom:8px;right:10px;font-size:12px;color:var(--muted);background:rgba(0,0,0,.45);border-radius:999px;padding:1px 7px}
.mcg-empty{text-align:center;color:var(--muted);padding:44px 12px;border:1px dashed var(--line);border-radius:18px;margin-top:18px}
.mcg-empty[hidden]{display:none}
.mcg-ov{position:fixed;inset:0;background:rgba(0,0,0,.93);z-index:30;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:12px;padding:12px;box-sizing:border-box}
.mcg-ov[hidden]{display:none}
.mcg-ov img{max-width:94vw;max-height:80vh;object-fit:contain;border-radius:6px;box-shadow:0 10px 40px rgba(0,0,0,.6)}
.mcg-ov .mcg-row{display:flex;gap:8px;flex-wrap:wrap;justify-content:center}
.mcg-ov .mcg-cap{color:#fff;opacity:.75;font-size:15px}
.mcg-show{cursor:pointer;background:#000}
.mcg-show img{max-width:98vw;max-height:92vh;transition:opacity .5s}
.mcg-banner{background:rgba(56,160,101,.18);border:1px solid rgba(56,160,101,.6);color:var(--text);border-radius:14px;padding:10px 14px;margin:12px auto 0;max-width:460px;font-size:15px;text-align:center}
.mcg-banner.warn{background:rgba(232,56,74,.15);border-color:rgba(232,56,74,.55)}
.bottom #slotEdit{grid-column:1/-1}
.mcg-gbox{display:flex;flex-direction:column;gap:6px;width:100%;margin-top:4px}
.mcg-gbox .primary{width:100%;padding:13px;font-size:18px}
.mcg-gst{font-size:14px;color:var(--muted);text-align:center;min-height:1.2em}
.mcg-hostbtn{margin-top:10px}
@media(max-width:700px){.mcg-head{grid-template-columns:1fr;justify-items:center;text-align:center}.mcg-btns{justify-content:center}.mcg-grid img{height:170px}}
`;
    const st = document.createElement('style');
    st.id = 'mcg-css';
    st.textContent = css;
    (document.head || document.body).appendChild(st);
  }

  /* ======================================================================
     HOST
     ====================================================================== */
  const H = {
    built: false, peer: null, id: null, conns: new Set(), photos: [], closing: false,
    room: null,   // server room from MC.rooms.create('gallery') when the backend is configured (js/backend.js)
    fails: 0, recT: null, el: {}, slide: { on: false, i: -1, t: null, pend: [], fs: false },
    lbIdx: -1, wake: null, bgCache: { img: null, data: null },
  };
  let hostBtn = null, hostCard = null;
  let photoNo = 0;

  function hostURL() {
    // Backend configured: the QR carries the room's 6-digit code; guests trade it for the secret peer id (room-join).
    const id = H.room ? H.room.code : H.id;
    return MC.appBase() + '?join=' + encodeURIComponent(id) + '&ed=' + okEd(MC.state.edition);
  }

  function buildGallery() {
    if (H.built) return;
    H.built = true;
    const E = H.el;
    E.qr = h('canvas', { width: '260', height: '260', 'aria-label': '손님용 QR 코드' });
    E.status = h('p', { class: 'mcg-stat', text: 'QR을 만드는 중이에요…' });
    E.count = h('p', { class: 'mcg-count', text: '받은 사진 0장' });
    E.guests = h('p', { class: 'mcg-stat', text: '' });
    E.slideBtn = h('button', { class: 'primary green', text: '▶ 슬라이드쇼', onclick: () => slideStart() });
    E.saveAll = h('button', { class: 'secondary', text: '💾 모두 저장', onclick: () => saveAll() });
    E.copy = h('button', { class: 'secondary', text: '🔗 링크 복사', onclick: () => copyLink() });
    E.back = h('button', { class: 'secondary', text: '📸 내 네컷 찍기', onclick: () => MC.show('s-intro') });
    E.close = h('button', { class: 'secondary', text: '닫기', onclick: () => closeGallery() });
    E.grid = h('div', { class: 'mcg-grid' });
    E.empty = h('div', { class: 'mcg-empty', text: '아직 받은 사진이 없어요. 손님이 사진을 보내면 여기에 바로 모여요.' });

    const sec = h('section', { class: 'screen', id: 's-gallery' },
      h('div', { class: 'mcg' },
        h('div', { class: 'mcg-head' },
          h('div', { class: 'mcg-qr' }, E.qr),
          h('div', { class: 'mcg-info' },
            h('h2', { text: '📲 손님 폰 갤러리' }),
            h('p', { text: '손님은 QR을 찍어 자기 폰으로 찍고 보내요' }),
            h('p', { text: '지금 고른 프레임이 손님 폰에도 그대로 적용돼요.' }),
            E.status, E.guests, E.count,
            h('div', { class: 'mcg-btns' }, E.slideBtn, E.saveAll, E.copy, E.back, E.close))),
        E.empty, E.grid));
    (document.querySelector('main') || document.body).appendChild(sec);

    // lightbox
    E.lbImg = h('img', { alt: '받은 네컷 사진' });
    E.lbCap = h('div', { class: 'mcg-cap', text: '' });
    E.lb = h('div', { class: 'mcg-ov', hidden: true, role: 'dialog', 'aria-label': '사진 크게 보기' },
      E.lbImg, E.lbCap,
      h('div', { class: 'mcg-row' },
        h('button', { class: 'secondary', text: '◀', 'aria-label': '더 최근 사진', onclick: (e) => { e.stopPropagation(); lbMove(1); } }),
        h('button', { class: 'primary', text: '💾 저장', onclick: (e) => { e.stopPropagation(); const p = H.photos[H.lbIdx]; if (p) MC.download(p.blob, p.name); } }),
        h('button', { class: 'secondary', text: '▶', 'aria-label': '이전 사진', onclick: (e) => { e.stopPropagation(); lbMove(-1); } }),
        h('button', { class: 'secondary', text: '닫기', onclick: (e) => { e.stopPropagation(); lbClose(); } })));
    E.lb.onclick = (e) => { if (e.target === E.lb) lbClose(); };
    document.body.appendChild(E.lb);

    // slideshow
    E.ssImg = h('img', { alt: '슬라이드쇼 사진' });
    E.ssCap = h('div', { class: 'mcg-cap', text: '' });
    E.ss = h('div', { class: 'mcg-ov mcg-show', hidden: true, role: 'dialog', 'aria-label': '슬라이드쇼' }, E.ssImg, E.ssCap);
    E.ss.onclick = () => slideStop();
    document.body.appendChild(E.ss);

    document.addEventListener('keydown', (e) => {
      if (H.slide.on) {
        if (e.key === 'Escape') { e.preventDefault(); slideStop(); }
        else if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); slideNext(true); }
        return;
      }
      if (!E.lb.hidden) {
        if (e.key === 'Escape') { e.preventDefault(); lbClose(); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); lbMove(1); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); lbMove(-1); }
      }
    });
    const onFs = () => {
      const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
      if (!fsEl && H.slide.on && H.slide.fs) slideStop();
    };
    document.addEventListener('fullscreenchange', onFs);
    document.addEventListener('webkitfullscreenchange', onFs);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      const p = H.peer;
      if (p && !p.destroyed && p.disconnected && !H.closing) { try { p.reconnect(); } catch (e) { scheduleRecover(); } }
      if (MC.onScreen && MC.onScreen('s-gallery')) wakeOn();
    });
    addEventListener('beforeunload', (e) => {
      if (H.peer && H.photos.length) { e.preventDefault(); e.returnValue = ''; }
    });
  }

  function setStatus(t) { if (H.el.status) H.el.status.textContent = t; }
  function updateInfo() {
    const n = H.photos.length;
    if (H.el.count) H.el.count.textContent = '받은 사진 ' + n + '장';
    let open = 0; H.conns.forEach((c) => { if (c.open) open++; });
    if (H.el.guests) H.el.guests.textContent = open ? '연결된 손님 ' + open + '명' : '';
    if (H.el.empty) H.el.empty.hidden = n > 0;
    if (H.el.slideBtn) H.el.slideBtn.disabled = n === 0;
    if (H.el.saveAll) H.el.saveAll.disabled = n === 0;
    if (hostBtn) hostBtn.textContent = H.peer ? '📲 손님 폰 갤러리 열기 (' + n + '장)' : '📲 손님 폰으로 찍기';
    if (hostCard) try { hostCard.update(H.peer ? { title: '손님 폰 갤러리 열기', desc: '받은 사진 ' + n + '장 · 다시 열어 QR을 보여 줘요', badge: '열려 있어요' } : { title: '손님 폰으로 찍기', desc: 'QR 하나로 손님 사진이 이 화면에 모여요', badge: '' }); } catch (e) { /* ignore */ }
  }

  async function openGallery() {
    let ok = true;
    try { ok = await MC.requirePro('gallery'); } catch (e) { ok = false; }
    if (!ok) return;
    if (!window.Peer || !window.qrcode) { toast('연결 기능을 불러오지 못했어요. 인터넷 연결을 확인해 주세요'); return; }
    injectCSS();
    buildGallery();
    MC.show('s-gallery');
    updateInfo();
    if (!H.peer) startHostPeer();
    else if (H.id) drawHostQR();
  }

  function drawHostQR() {
    try { MC.drawQR(hostURL(), H.el.qr); } catch (e) { console.warn(e); }
  }

  async function startHostPeer() {
    setStatus('QR을 만드는 중이에요…');
    let p;
    if (MC.rooms && MC.rooms.available() && (!H.room || H.room.closed)) {
      try { H.room = await MC.rooms.create('gallery'); H.id = null; }
      catch (e) {
        console.warn('gallery room', e);
        H.room = null;
        if (H.closing) return;
        if (e && e.code === 'entitlement_required' && MC.billing && MC.billing.open) { setStatus(MC.rooms.message(e, 'host')); MC.billing.open('gallery'); return; }
        setStatus(MC.rooms.message(e, 'host'));
        scheduleRecover(e && e.code === 'rate_limited' ? Math.max(15000, (e.retryAfter || 60) * 1000) : 15000);
        return;
      }
      if (H.closing) { H.room.close(); H.room = null; return; }
    }
    try {
      if (H.room) {
        // Server room: always register the room's secret peer id (the QR's code keeps pointing at it).
        p = new window.Peer(H.room.peerId, { debug: 0, config: { iceServers: await MC.iceServers(), iceCandidatePoolSize: 4 } });
      } else if (H.id && typeof window.Peer === 'function') {
        // Re-create with the same id so the QR on screen keeps working.
        p = new window.Peer(H.id, { debug: 0, config: { iceServers: await MC.iceServers(), iceCandidatePoolSize: 4 } });
      } else {
        p = await MC.makePeer();
      }
    } catch (e) {
      console.warn(e);
      setStatus('이 브라우저에서는 손님 갤러리를 쓸 수 없어요');
      return;
    }
    if (H.closing) { try { p.destroy(); } catch (e) { /* ignore */ } return; }
    H.peer = p;
    p.on('open', (id) => {
      if (H.peer !== p) return;
      H.id = id; H.fails = 0;
      drawHostQR();
      setStatus('QR을 찍으면 손님 폰이 연결돼요');
      updateInfo();
    });
    p.on('connection', (conn) => { if (H.peer === p && !H.closing) hostConn(conn); });
    p.on('disconnected', () => {
      if (H.peer !== p || H.closing) return;
      setStatus('연결 서버에 다시 붙는 중이에요…');
      setTimeout(() => {
        if (H.peer === p && !p.destroyed && p.disconnected && !H.closing) {
          try { p.reconnect(); } catch (e) { scheduleRecover(); }
        }
      }, 1500);
      scheduleRecover(8000);
    });
    p.on('close', () => { if (H.peer === p && !H.closing) scheduleRecover(); });
    p.on('error', (e) => {
      console.warn('gallery host', e);
      if (H.peer !== p || H.closing) return;
      const t = e && e.type;
      if (t === 'peer-unavailable') return;
      if (t === 'browser-incompatible') { setStatus('이 브라우저에서는 손님 갤러리를 쓸 수 없어요'); return; }
      if (t === 'unavailable-id') H.fails++;
      setStatus('연결 서버에 닿지 못했어요. 다시 시도하는 중이에요…');
      scheduleRecover();
    });
    updateInfo();
  }

  // Keep the host peer alive: reconnect if only the signalling socket dropped,
  // otherwise rebuild the peer (same id first; a new id after repeated failures).
  function scheduleRecover(ms) {
    if (H.recT || H.closing) return;
    H.recT = setTimeout(() => {
      H.recT = null;
      if (H.closing) return;
      const p = H.peer;
      if (p && !p.destroyed && !p.disconnected && p.open !== false) { setStatus('QR을 찍으면 손님 폰이 연결돼요'); return; }
      if (p && !p.destroyed && p.disconnected) {
        try { p.reconnect(); scheduleRecover(8000); return; } catch (e) { /* rebuild below */ }
      }
      H.fails++;
      try { if (p) p.destroy(); } catch (e) { /* ignore */ }
      H.peer = null;
      if (H.fails > 3 && (H.id || H.room)) {
        H.id = null; H.fails = 0;
        if (H.room) { H.room.close(); H.room = null; }   // next startHostPeer() makes a new server room (new code)
        toast('QR이 새로 바뀌었어요. 손님은 새 QR을 찍어 주세요');
      }
      startHostPeer();
    }, ms || 3000);
  }

  function bgDataURL() {
    const S = MC.state;
    if (S.cfg.bg !== 'image' || !S.bgImg) return null;
    if (H.bgCache.img === S.bgImg) return H.bgCache.data;
    let data = null;
    try {
      const im = S.bgImg, w = im.naturalWidth || im.width, hh = im.naturalHeight || im.height;
      const k = Math.min(1, BG_MAX / Math.max(w, hh));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(hh * k));
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      data = c.toDataURL('image/jpeg', 0.85);
    } catch (e) { console.warn(e); }
    H.bgCache = { img: S.bgImg, data };
    return data;
  }

  function hostCfg() {
    const json = JSON.stringify(MC.state.cfg, (k, v) => {
      if (typeof v === 'function') return undefined;
      if (typeof v === 'string' && v.length > BIG_STR && k !== 'logo') return undefined;
      if (v && typeof v === 'object' && typeof HTMLElement !== 'undefined' && v instanceof HTMLElement) return undefined;
      return v;
    });
    const cfg = JSON.parse(json || '{}');
    const bg = bgDataURL();
    if (bg) cfg.bgData = bg;
    return cfg;
  }

  async function sendCfg(conn) {
    try {
      const edition = okEd(MC.state.edition);
      const cfg = hostCfg();
      const inline = JSON.stringify({ t: 'cfg', edition, cfg });
      if (inline.length <= INLINE_CFG) { conn.send(inline); return; }
      const bytes = new TextEncoder().encode(JSON.stringify(cfg));
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      conn.send(JSON.stringify({ t: 'cfg', edition, size: buf.byteLength }));
      await pushBytes(conn, buf);
      conn.send(JSON.stringify({ t: 'end' }));
    } catch (e) { console.warn('gallery cfg', e); }
  }

  function hostConn(conn) {
    H.conns.add(conn);
    const inbox = makeInbox((m, parts) => {
      const type = /^image\/(png|jpeg|webp)$/.test(m.type || '') ? m.type : 'image/png';
      addPhoto(new Blob(parts, { type }), type);
      try { conn.send(JSON.stringify({ t: 'ok' })); } catch (e) { /* ignore */ }
    });
    const onOpen = () => { updateInfo(); sendCfg(conn); };
    if (conn.open) onOpen(); else conn.on('open', onOpen);
    conn.on('data', (d) => {
      if (typeof d === 'string') {
        let m; try { m = JSON.parse(d); } catch (e) { return; }
        if (!m || typeof m !== 'object') return;
        if (m.t === 'photo') inbox.start(m, MAX_PHOTO);
        else if (m.t === 'end') inbox.end();
        return;
      }
      inbox.chunk(d);
    });
    conn.on('close', () => { H.conns.delete(conn); updateInfo(); });
    conn.on('error', (e) => { console.warn('gallery conn', e); });
    updateInfo();
  }

  function addPhoto(blob, type) {
    photoNo++;
    const ext = type === 'image/jpeg' ? 'jpg' : type === 'image/webp' ? 'webp' : 'png';
    const p = { blob, url: URL.createObjectURL(blob), name: 'momentcut-guest-' + String(photoNo).padStart(3, '0') + '-' + stamp() + '.' + ext, no: photoNo, at: Date.now() };
    H.photos.push(p);
    const idx = H.photos.length - 1;
    const img = h('img', { alt: '손님 네컷 ' + p.no, loading: 'lazy' });
    img.src = p.url;
    const badge = h('span', { class: 'mcg-new', text: 'NEW' });
    const tile = h('button', { 'aria-label': '사진 ' + p.no + ' 크게 보기', onclick: () => lbOpen(idx) }, img, badge, h('span', { class: 'mcg-no', text: '#' + p.no }));
    img.onerror = () => { tile.hidden = true; }; // not a decodable image
    p.tile = tile;
    setTimeout(() => { try { badge.remove(); } catch (e) { /* ignore */ } }, 15000);
    const g = H.el.grid;
    if (g) { if (g.firstChild) g.insertBefore(tile, g.firstChild); else g.appendChild(tile); } // newest first
    updateInfo();
    toast('새 사진이 왔어요');
    if (H.slide.on) H.slide.pend.push(idx);
  }

  /* ---- lightbox ---- */
  function lbOpen(i) {
    const p = H.photos[i]; if (!p) return;
    H.lbIdx = i;
    H.el.lbImg.src = p.url;
    H.el.lbCap.textContent = '#' + p.no + ' · ' + H.photos.length + '장 중';
    H.el.lb.hidden = false;
  }
  function lbMove(d) { // +1 = newer, -1 = older (wraps)
    const n = H.photos.length; if (!n) return;
    lbOpen((H.lbIdx + (d > 0 ? 1 : -1) + n) % n);
  }
  function lbClose() { if (H.el.lb) H.el.lb.hidden = true; H.lbIdx = -1; }

  /* ---- slideshow ---- */
  function slideShow(i) {
    const p = H.photos[i]; if (!p) return;
    H.slide.i = i;
    const img = H.el.ssImg;
    img.style.opacity = '0';
    setTimeout(() => { img.src = p.url; img.style.opacity = '1'; }, 60);
    H.el.ssCap.textContent = '#' + p.no + ' · 받은 사진 ' + H.photos.length + '장 · 눌러서 닫기';
  }
  function slideNext(manual) {
    const n = H.photos.length; if (!n) return;
    const i = H.slide.pend.length ? H.slide.pend.shift() : (H.slide.i + 1) % n; // new arrivals jump the queue
    slideShow(i);
    if (manual) slideTimer();
  }
  function slideTimer() {
    clearInterval(H.slide.t);
    H.slide.t = setInterval(() => slideNext(false), 5000);
  }
  function slideStart() {
    if (!H.photos.length) { toast('아직 받은 사진이 없어요'); return; }
    lbClose();
    H.slide.on = true; H.slide.pend = [];
    H.el.ss.hidden = false;
    slideShow(H.photos.length - 1); // newest first
    slideTimer();
    H.slide.fs = false;
    const el = H.el.ss, rq = el.requestFullscreen || el.webkitRequestFullscreen;
    if (rq) {
      try {
        const r = rq.call(el);
        if (r && typeof r.then === 'function') r.then(() => { H.slide.fs = true; }, () => {});
        else H.slide.fs = true;
      } catch (e) { /* ignore */ }
    }
  }
  function slideStop() {
    if (!H.slide.on) return;
    H.slide.on = false;
    clearInterval(H.slide.t); H.slide.t = null; H.slide.pend = [];
    H.el.ss.hidden = true;
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl) { try { (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch (e) { /* ignore */ } }
    H.slide.fs = false;
  }

  async function saveAll() {
    if (!H.photos.length) { toast('아직 받은 사진이 없어요'); return; }
    const list = H.photos.slice();
    H.el.saveAll.disabled = true;
    toast(list.length + '장을 저장하고 있어요');
    for (let i = 0; i < list.length; i++) {
      try { MC.download(list[i].blob, list[i].name); } catch (e) { console.warn(e); }
      if (i < list.length - 1) await sleep(400);
    }
    H.el.saveAll.disabled = false;
    toast('모두 저장했어요');
  }

  async function copyLink() {
    if (!H.id) { toast('QR을 만드는 중이에요. 잠시만 기다려 주세요'); return; }
    try { await navigator.clipboard.writeText(hostURL()); toast('링크를 복사했어요'); }
    catch (e) { toast('이 브라우저에서는 복사가 안 돼요'); }
  }

  function closeGallery() {
    const n = H.photos.length;
    const msg = n
      ? '갤러리를 닫으면 손님이 더 보낼 수 없고, 받은 사진 ' + n + '장도 지워져요. 먼저 "모두 저장"을 해 주세요. 닫을까요?'
      : '갤러리를 닫으면 손님이 더 보낼 수 없어요. 닫을까요?';
    if (!window.confirm(msg)) return;
    H.closing = true;
    slideStop(); lbClose();
    clearTimeout(H.recT); H.recT = null;
    H.conns.forEach((c) => { try { c.close(); } catch (e) { /* ignore */ } });
    H.conns.clear();
    try { if (H.peer) H.peer.destroy(); } catch (e) { /* ignore */ }
    H.peer = null; H.id = null; H.fails = 0;
    if (H.room) { H.room.close(); H.room = null; }
    H.photos.forEach((p) => { try { URL.revokeObjectURL(p.url); } catch (e) { /* ignore */ } });
    H.photos = []; photoNo = 0;
    if (H.el.grid) H.el.grid.innerHTML = '';
    try { const x = H.el.qr.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, H.el.qr.width, H.el.qr.height); } catch (e) { /* ignore */ }
    H.closing = false;
    wakeOff();
    updateInfo();
    MC.show('s-intro');
    toast('손님 갤러리를 닫았어요');
  }

  async function wakeOn() {
    try {
      if (!H.wake && navigator.wakeLock) {
        H.wake = await navigator.wakeLock.request('screen');
        if (H.wake && H.wake.addEventListener) H.wake.addEventListener('release', () => { H.wake = null; });
      }
    } catch (e) { H.wake = null; }
  }
  function wakeOff() { try { if (H.wake) H.wake.release(); } catch (e) { /* ignore */ } H.wake = null; }

  /* ======================================================================
     GUEST
     ====================================================================== */
  const G = {
    on: false, hostId: null, code: null, ed: 'xmas', peer: null, conn: null, connecting: null,
    hostCfg: null, hostEd: null, cfgKey: '', applying: false,
    banner: null, box: null, btn: null, st: null, sending: false, ack: null, lastErr: null,
  };

  function banner(t, warn) {
    if (!G.banner) return;
    G.banner.textContent = t;
    G.banner.classList.toggle('warn', !!warn);
  }
  function gStatus(t) { if (G.st) G.st.textContent = t; }

  function guestStart() {
    G.banner = h('div', { class: 'mcg-banner', role: 'status', text: '행사 갤러리에 연결하는 중이에요…' });
    const slot = $('#slotIntro');
    if (slot) slot.insertBefore(G.banner, slot.firstChild);
    try { MC.setEdition(G.ed); } catch (e) { console.warn(e); }
    if (!window.Peer) { banner('연결 기능을 불러오지 못했어요. 인터넷 연결을 확인하고 새로고침해 주세요.', true); return; }
    ensureConn().catch((e) => { banner(connErrText(e), true); });
  }

  function connErrText(e) {
    const t = (e && e.type) || (G.lastErr && G.lastErr.type);
    if (t === 'peer-unavailable') return '행사 갤러리를 찾지 못했어요. 호스트 화면에 갤러리가 열려 있는지 확인해 주세요.';
    if (t === 'rate_limited') return '시도가 너무 많아요. 잠시 뒤 다시 시도해 주세요.';
    if (t === 'timeout') return '연결이 오래 걸려요. 와이파이나 데이터를 확인하고 다시 시도해 주세요.';
    return '행사 갤러리에 연결하지 못했어요. 사진을 보낼 때 다시 시도해요.';
  }

  async function ensurePeer() {
    let p = G.peer;
    if (p && !p.destroyed) {
      if (p.disconnected) {
        try { p.reconnect(); } catch (e) { /* wait below */ }
        await waitFor(p, 'open', 15000, p);
      }
      return p;
    }
    p = await MC.makePeer();
    G.peer = p;
    p.on('error', (e) => { console.warn('gallery guest', e); G.lastErr = e; });
    p.on('disconnected', () => {
      if (G.peer !== p) return;
      setTimeout(() => { if (G.peer === p && !p.destroyed && p.disconnected) { try { p.reconnect(); } catch (e) { /* ignore */ } } }, 1500);
    });
    if (!p.open) await waitFor(p, 'open', 15000, p);
    return p;
  }

  async function connectOnce(p) {
    const c = p.connect(G.hostId, { serialization: 'raw', reliable: true });
    bindGuestConn(c);
    await waitFor(c, 'open', 20000, p);
    return c;
  }

  function ensureConn() {
    if (G.conn && G.conn.open) return Promise.resolve(G.conn);
    if (G.connecting) return G.connecting;
    G.connecting = (async () => {
      if (!G.sending) banner('행사 갤러리에 연결하는 중이에요…');
      if (!G.hostId && G.code) {
        // QR carried a 6-digit server room code: trade it for the host's secret peer id.
        if (!(MC.rooms && MC.rooms.available())) throw Object.assign(new Error('rooms unavailable'), { type: 'network' });
        try { G.hostId = (await MC.rooms.join(G.code, 'gallery')).peerId; }
        catch (e) { throw Object.assign(new Error('room-join ' + (e && e.code)), { type: e && e.code === 'not_found' ? 'peer-unavailable' : (e && e.code) || 'network' }); }
      }
      let p = await ensurePeer();
      let c;
      try { c = await connectOnce(p); }
      catch (e) {
        if (e && e.type === 'peer-unavailable') throw e;
        try { p.destroy(); } catch (_) { /* ignore */ } // the peer itself may be broken: rebuild once
        G.peer = null;
        p = await ensurePeer();
        c = await connectOnce(p);
      }
      G.conn = c;
      banner('행사 갤러리에 연결됐어요. 다 꾸미고 보내 주세요');
      return c;
    })().finally(() => { G.connecting = null; });
    return G.connecting;
  }

  function bindGuestConn(c) {
    const inbox = makeInbox((m, parts) => {
      new Blob(parts).text().then((txt) => {
        let cfg; try { cfg = JSON.parse(txt); } catch (e) { return; }
        if (cfg && typeof cfg === 'object') gotCfg(m.edition, cfg);
      }).catch((e) => console.warn(e));
    });
    c.on('data', (d) => {
      if (typeof d === 'string') {
        let m; try { m = JSON.parse(d); } catch (e) { return; }
        if (!m || typeof m !== 'object') return;
        if (m.t === 'cfg') {
          if (m.cfg && typeof m.cfg === 'object') gotCfg(m.edition, m.cfg);
          else inbox.start(m, MAX_CFG);
        } else if (m.t === 'end') inbox.end();
        else if (m.t === 'ok') { if (G.ack) { const a = G.ack; G.ack = null; a(); } }
        return;
      }
      inbox.chunk(d);
    });
    c.on('close', () => {
      if (G.conn !== c) return;
      G.conn = null;
      if (!G.sending) banner('연결이 잠시 끊겼어요. 사진을 보낼 때 다시 연결해요', true);
    });
    c.on('error', (e) => console.warn('gallery guest conn', e));
  }

  // Only plain JSON values go into state.cfg; no prototype keys.
  function cleanCfg(cfg) {
    const out = {};
    for (const k of Object.keys(cfg)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      const v = cfg[k];
      if (v === null || ['string', 'number', 'boolean', 'object'].includes(typeof v)) out[k] = v;
    }
    return out;
  }

  function gotCfg(edition, cfg) {
    const key = JSON.stringify([edition, cfg]);
    if (key === G.cfgKey) return; // same frame as before (e.g. after a reconnect)
    G.cfgKey = key;
    G.hostEd = okEd(edition);
    G.hostCfg = cleanCfg(cfg);
    const busy = ['s-cam', 's-select', 's-edit'].some((id) => { try { return MC.onScreen(id); } catch (e) { return false; } });
    if (!busy) applyHost();
    else toast('호스트가 프레임을 바꿨어요. 다음 촬영부터 적용돼요');
  }

  function applyHost() {
    if (!G.hostCfg || G.applying) return;
    G.applying = true;
    try {
      const S = MC.state;
      if (G.hostEd && S.edition !== G.hostEd) MC.setEdition(G.hostEd); // shows s-intro
      const c = JSON.parse(JSON.stringify(G.hostCfg));
      const bg = typeof c.bgData === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(c.bgData) ? c.bgData : null;
      delete c.bgData;
      S.cfg = { ...c, edition: S.edition };
      if (!Array.isArray(S.cfg.top)) S.cfg.top = [];
      S.bgImg = null;
      if (S.cfg.bg === 'image') {
        if (bg) {
          const im = new Image();
          im.onload = () => { if (MC.state.cfg.bg === 'image') { MC.state.bgImg = im; refreshAll(); } };
          im.src = bg;
        } else {
          try { const P = MC.cfgFromPreset(MC.ED[S.edition].first); S.cfg.bg = P.bg; S.cfg.titleColor = P.titleColor; S.cfg.textColor = P.textColor; } catch (e) { /* ignore */ }
        }
      }
      refreshAll();
      banner('행사 갤러리에 연결됐어요. 다 꾸미고 보내 주세요');
    } catch (e) { console.warn('gallery apply', e); }
    finally { G.applying = false; }
  }

  function refreshAll() {
    try { MC.markAll(); } catch (e) { /* ignore */ }
    try { MC.buildTiles(); } catch (e) { /* ignore */ }
    try { MC.refreshPreviews(); } catch (e) { /* ignore */ }
    try { if (MC.onScreen('s-edit')) MC.render(); } catch (e) { /* ignore */ }
  }

  function guestEditor() {
    const slot = $('#slotEdit');
    if (!slot) return;
    if (!G.box) {
      G.btn = h('button', { class: 'primary green', text: '🎉 행사 갤러리로 보내기', onclick: () => guestSend() });
      G.st = h('div', { class: 'mcg-gst', role: 'status', text: '' });
      G.box = h('div', { class: 'mcg-gbox' }, G.btn, G.st);
    }
    if (G.box.parentNode !== slot) { if (slot.firstChild) slot.insertBefore(G.box, slot.firstChild); else slot.appendChild(G.box); }
    if (!G.sending) {
      G.btn.disabled = false;
      G.btn.textContent = '🎉 행사 갤러리로 보내기';
      gStatus('다 꾸몄으면 눌러서 보내 주세요');
    }
  }

  async function guestSend() {
    if (G.sending) return;
    G.sending = true;
    G.btn.disabled = true;
    gStatus('사진을 만드는 중이에요…');
    try {
      const c = MC.exportCanvas();
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      if (!blob) throw err('blob');
      const buf = await blob.arrayBuffer();
      let lastErr = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          gStatus(attempt ? '다시 연결하는 중이에요…' : '행사 갤러리에 연결하는 중이에요…');
          const conn = await ensureConn();
          await sendPhoto(conn, buf);
          lastErr = null;
          break;
        } catch (e) {
          lastErr = e;
          if (e && (e.type === 'noack' || e.type === 'peer-unavailable')) break;
          if (G.conn) { const oc = G.conn; G.conn = null; try { oc.close(); } catch (_) { /* ignore */ } }
        }
      }
      if (lastErr) throw lastErr;
      gStatus('보냈어요 ✓ 다시 꾸며서 또 보낼 수 있어요');
      G.btn.textContent = '🎉 한 번 더 보내기';
      toast('행사 갤러리로 보냈어요');
    } catch (e) {
      console.warn('gallery send', e);
      const t = e && e.type;
      gStatus(t === 'noack' ? '보냈는지 확인하지 못했어요. 호스트 화면을 확인하고 필요하면 다시 보내 주세요'
        : t === 'blob' ? '사진을 만들지 못했어요. 다시 눌러 주세요'
        : t === 'peer-unavailable' ? '행사 갤러리를 찾지 못했어요. 호스트 화면에 갤러리가 열려 있는지 확인해 주세요'
        : '보내다가 연결이 끊겼어요. 다시 눌러 주세요');
    } finally {
      G.sending = false;
      G.btn.disabled = false;
    }
  }

  async function sendPhoto(conn, buf) {
    conn.send(JSON.stringify({ t: 'photo', name: 'momentcut-' + stamp() + '.png', size: buf.byteLength, type: 'image/png' }));
    await pushBytes(conn, buf, (p) => gStatus('보내는 중이에요… ' + Math.round(p * 100) + '%'));
    gStatus('받았는지 확인하는 중이에요…');
    const acked = new Promise((res, rej) => {
      const fail = () => { if (G.ack === done) G.ack = null; clearTimeout(t); rej(err('noack')); };
      const t = setTimeout(fail, 25000);
      const done = () => { clearTimeout(t); off(conn, 'close', onClose); res(); };
      const onClose = () => { if (G.ack === done) fail(); };
      G.ack = done;
      conn.on('close', onClose);
    });
    conn.send(JSON.stringify({ t: 'end' }));
    await acked;
  }

  /* ======================================================================
     wiring
     ====================================================================== */
  MC.hooks.route.push((params) => {
    const id = params.get('join');
    if (!id) return false;
    G.on = true;
    // 6 digits = server room code (backend configured on the host); anything else = a raw PeerJS id (older QR).
    if (/^\d{6}$/.test(id)) { G.code = id; G.hostId = null; } else G.hostId = id;
    G.ed = okEd(params.get('ed'));
    return true;
  });

  MC.hooks.onEditor.push(() => { if (G.on) guestEditor(); });

  MC.hooks.onShow.push((id) => {
    if (G.on) {
      if (id === 's-intro' && G.hostCfg && !G.applying) applyHost(); // each new round starts with the host's frame
      return;
    }
    if (id === 's-gallery') { wakeOn(); if (H.id) drawHostQR(); updateInfo(); }
    else { wakeOff(); if (H.slide.on) slideStop(); }
  });

  MC.onReady(() => {
    injectCSS();
    if (G.on) { guestStart(); return; }
    // 함께 tab (행사 group) when the app shell is loaded; else a button in #slotIntro as before
    const S = MC.shell;
    if (S && typeof S.addHomeCard === 'function') {
      try { hostCard = S.addHomeCard({ id: 'guests', tab: 'together', group: 'event', order: 1, icon: '📲', title: '손님 폰으로 찍기', desc: 'QR 하나로 손님 사진이 이 화면에 모여요', onClick: () => openGallery() }); return; }
      catch (e) { hostCard = null; }
    }
    const slot = $('#slotIntro');
    if (!slot) return;
    hostBtn = h('button', { class: 'secondary mcg-hostbtn', text: '📲 손님 폰으로 찍기', onclick: () => openGallery() });
    slot.appendChild(hostBtn);
  });

  // for tests / other modules
  MC.gallery = { open: openGallery, _host: H, _guest: G };
})();

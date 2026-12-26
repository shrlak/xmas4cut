// Moment Cut · 사진 속 메시지: record a short voice message (≤ 60 s) or video letter (≤ 15 s) in the editor, upload it to
// the Worker (server/src/message.js: Workers KV + D1, free plan) and print a small QR in a frame corner that opens
// index.html?msg=<id> — a play page in this same site with the message, the photo and the Moment Cut brand.
//
// Without a configured backend (js/backend-config.js) people can still record and keep the message on this device (and
// save it as a file); the editor then says calmly that the QR link needs the server, and no QR is drawn.
//
// Hooks used: MC.hooks.compose (QR plate, only on the editor canvas #out and on export canvases), MC.hooks.route (?msg=),
// MC.hooks.onShow / onEditor / onReset. Optional: MC.shell.addHomeCard, MC.shell.addSettingsSection, MC.event.isOn.
// API: MC.message = { open(kind?), attached() → {kind, durationMs, id, status} | null, detach(), playURL(id), isConfigured() }
(() => {
  'use strict';
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const ID_RE = /^[A-Za-z0-9_-]{22}$/;
  // Client caps (the Worker enforces its own; message-list returns the live ones).
  const LIM = { voiceSec: 60, videoSec: 15, voiceKB: 1024, videoKB: 3072, photoKB: 160, ttlDays: 365 };
  const QR_SIZES = { normal: 150, large: 200 };        // layout px; every layout prints at ≈ 300 px per inch
  const PREF = 'momentcut:message';
  const SAVE_BTNS = ['saveBtn', 'jpgBtn', 'qrBtn', 'copyBtn', 'printBtn'];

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
  const mmss = (ms) => { const s = Math.max(0, Math.round((ms || 0) / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const dateKo = (t) => { try { const d = new Date(t); return d.getFullYear() + '년 ' + (d.getMonth() + 1) + '월 ' + d.getDate() + '일'; } catch (e) { return ''; } };
  const kindName = (k) => (k === 'video' ? '영상 편지' : '목소리 메시지');
  const baseMime = (t) => String(t || '').split(';')[0].trim().toLowerCase();
  const B = () => { const b = MC.backend; return b && b.configured && b.apiBase ? b : null; };
  const eventOn = () => { try { return !!(MC.event && MC.event.isOn && MC.event.isOn()); } catch (e) { return false; } };
  const query = (() => { try { return new URLSearchParams(location.search); } catch (e) { return new URLSearchParams(''); } })();
  const GUEST = query.has('get') || query.has('join');

  let prefs = { pos: 'right', size: 'normal', photo: true };
  try { Object.assign(prefs, JSON.parse(localStorage.getItem(PREF) || '{}')); } catch (e) { /* ignore */ }
  const savePrefs = () => { try { localStorage.setItem(PREF, JSON.stringify(prefs)); } catch (e) { /* ignore */ } };

  // The public address the QR points to (never localhost or a LAN address: a printed QR must work anywhere).
  function publicBase() {
    let b = '';
    try { b = MC.appBase(); } catch (e) { b = ''; }
    const pub = MC.PUBLIC_URL || 'https://shrlak.github.io/momentcut/';
    if (!/^https:\/\//.test(b) || /^https?:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[)/.test(b)) b = pub;
    return b.replace(/index\.html$/, '');
  }
  const playURL = (id) => publicBase() + '?msg=' + id;

  /* ---------------- the attached message ---------------- */
  // att: { kind, blob, mime, durationMs, localUrl, id, expiresAt, ownerUid, status: 'local'|'uploading'|'uploaded'|'error',
  //        error, exported, photoHash }
  let att = null;
  function setAtt(a) {
    if (att && att.localUrl && (!a || a.localUrl !== att.localUrl)) { try { URL.revokeObjectURL(att.localUrl); } catch (e) { /* ignore */ } }
    att = a;
    refreshAll();
  }
  function refreshAll() {
    renderSlot();
    renderModal();
    try { if (onScreen('s-edit')) MC.render(); } catch (e) { /* ignore */ }
  }

  /* ---------------- server calls ---------------- */
  class MsgError extends Error { constructor(code, status, extra) { super(code); this.code = code; this.status = status || 0; Object.assign(this, extra || {}); } }
  async function rawPost(path, body, type, timeoutMs) {
    const b = B();
    if (!b) throw new MsgError('not_configured');
    const go = async (force) => {
      const s = await b.session(force ? { forceRefresh: true } : undefined);
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const t = ctl ? setTimeout(() => ctl.abort(), timeoutMs || 60000) : 0;
      let res;
      try {
        res = await fetch(b.apiBase + path, { method: 'POST', headers: { 'Content-Type': type, Authorization: 'Bearer ' + s.access_token }, body, signal: ctl ? ctl.signal : undefined });
      } catch (e) { throw new MsgError(e && e.name === 'AbortError' ? 'timeout' : 'network'); }
      finally { if (t) clearTimeout(t); }
      let j = null; try { j = await res.json(); } catch (e) { j = null; }
      if (res.ok) return { j: j || {}, uid: s.user && s.user.id };
      throw new MsgError((j && j.error) || (res.status === 401 ? 'auth' : res.status === 429 ? 'rate_limited' : 'server'), res.status, { retryAfter: j && j.retryAfter, maxBytes: j && j.maxBytes });
    };
    try { return await go(false); }
    catch (e) { if (e.code === 'auth') return go(true); throw e; }
  }
  function errText(e) {
    const c = e && e.code;
    if (c === 'not_configured') return 'QR 링크는 서버가 준비되면 만들 수 있어요. 지금은 이 기기에만 있어요.';
    if (c === 'daily_cap') return '오늘 올릴 수 있는 메시지가 다 찼어요. 내일 다시 올려 주세요.';
    if (c === 'rate_limited') return '오늘은 메시지를 더 올릴 수 없어요. 내일 다시 해 주세요.';
    if (c === 'storage_full') return '저장 공간이 가득 찼어요. 나중에 다시 올려 주세요.';
    if (c === 'too_many') return '올린 메시지가 너무 많아요. 설정 > 사진 속 메시지에서 예전 것을 지워 주세요.';
    if (c === 'too_large') return '파일이 너무 커요. 조금 더 짧게 녹음해 주세요.';
    if (c === 'bad_type') return '이 기기의 녹음 형식은 올릴 수 없어요. 다른 브라우저로 해 주세요.';
    if (c === 'timeout' || c === 'network') return '서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.';
    if (c === 'auth') return '로그인 확인이 안 됐어요. 잠시 뒤 다시 해 주세요.';
    return '올리지 못했어요. 잠시 뒤 다시 해 주세요.';
  }

  async function upload() {
    if (!att || !att.blob || att.status === 'uploading') return;
    if (!B()) { att.status = 'local'; refreshAll(); return; }
    att.status = 'uploading'; att.error = '';
    refreshAll();
    const mine = att;
    try {
      const r = await rawPost('/v1/message-create?kind=' + mine.kind + '&dur=' + Math.round(mine.durationMs), mine.blob, mine.mime, 90000);
      if (att !== mine) return;
      if (!r.j || !ID_RE.test(String(r.j.id))) throw new MsgError('server');
      Object.assign(mine, { id: r.j.id, expiresAt: Number(r.j.expiresAt) || 0, ownerUid: r.uid || null, status: 'uploaded', photoHash: '' });
      toast('QR을 사진에 넣었어요');
    } catch (e) {
      if (att !== mine) return;
      mine.status = 'error'; mine.error = errText(e);
    }
    refreshAll();
  }

  async function removeFromServer() {
    if (!att || !att.id) return;
    const b = B(); if (!b) return;
    if (!window.confirm('서버에서 이 메시지를 지울까요? 이미 인쇄한 QR도 더 이상 열리지 않아요.')) return;
    try {
      await b.invoke('message-delete', { id: att.id });
      att.id = null; att.status = att.blob ? 'local' : null;
      if (!att.blob) setAtt(null); else refreshAll();
      toast('서버에서 지웠어요');
      listDirty = true;
    } catch (e) { toast(e && e.code === 'not_found' ? '이미 지워졌어요' : '지우지 못했어요. 잠시 뒤 다시 해 주세요.'); }
  }

  // Optional small JPEG of the finished 4-cut for the play page (only when 재생 화면에 사진 보여 주기 is on).
  async function syncPhoto() {
    if (!att || att.status !== 'uploaded' || !att.id || !B()) return;
    const mine = att;
    try {
      if (!prefs.photo) {
        if (mine.photoHash) { await rawPost('/v1/message-photo?id=' + mine.id, new Blob([]), 'image/jpeg', 30000); mine.photoHash = ''; }
        return;
      }
      const src = MC.exportCanvas();
      const blob = await thumbJpeg(src, LIM.photoKB * 1024);
      if (!blob) return;
      const hash = await digest(blob);
      if (hash && hash === mine.photoHash) return;
      await rawPost('/v1/message-photo?id=' + mine.id, blob, 'image/jpeg', 45000);
      mine.photoHash = hash || 'x';
    } catch (e) { console.info('[message] photo not sent:', e && e.code); }
  }
  async function thumbJpeg(src, max) {
    for (const [side, q] of [[960, 0.82], [800, 0.74], [640, 0.7], [480, 0.66]]) {
      const k = Math.min(1, side / Math.max(src.width, src.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(src.width * k)); c.height = Math.max(1, Math.round(src.height * k));
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(src, 0, 0, c.width, c.height);
      const b = await new Promise((r) => c.toBlob(r, 'image/jpeg', q));
      if (b && b.size <= max) return b;
    }
    return null;
  }
  async function digest(blob) {
    try { const d = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()); return [...new Uint8Array(d)].slice(0, 12).map((v) => v.toString(16).padStart(2, '0')).join(''); }
    catch (e) { return String(blob.size); }
  }

  /* ---------------- recording ---------------- */
  const R = { stream: null, mr: null, chunks: [], t0: 0, tick: 0, raf: 0, ac: null, an: null, kind: 'voice', mime: '', result: null, err: '' };
  function pickMime(kind) {
    const list = kind === 'video'
      ? ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm']
      : ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
    for (const m of list) { try { if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m; } catch (e) { /* ignore */ } }
    return '';
  }
  const canRecord = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  const maxSec = (k) => (k === 'video' ? LIM.videoSec : LIM.voiceSec);

  async function startRecording() {
    if (R.mr) return;
    R.err = ''; R.result = null;
    if (!canRecord()) { R.err = '이 브라우저는 녹음을 지원하지 않아요. 최신 Chrome이나 Safari에서 해 주세요.'; renderModal(); return; }
    const kind = R.kind;
    try {
      R.stream = await navigator.mediaDevices.getUserMedia(kind === 'video'
        ? { audio: { echoCancellation: true, noiseSuppression: true }, video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 } } }
        : { audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    } catch (e) {
      R.err = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')
        ? (kind === 'video' ? '카메라와 마이크를 쓸 수 있게 허용해 주세요.' : '마이크를 쓸 수 있게 허용해 주세요.')
        : (kind === 'video' ? '카메라나 마이크를 찾지 못했어요.' : '마이크를 찾지 못했어요.');
      renderModal(); return;
    }
    const want = pickMime(kind);
    const opts = { audioBitsPerSecond: 32000 };
    if (kind === 'video') opts.videoBitsPerSecond = 600000;
    if (want) opts.mimeType = want;
    let mr;
    try { mr = new MediaRecorder(R.stream, opts); }
    catch (e) { try { mr = new MediaRecorder(R.stream); } catch (e2) { stopStream(); R.err = '이 브라우저에서는 녹음할 수 없어요.'; renderModal(); return; } }
    R.mr = mr; R.chunks = []; R.mime = mr.mimeType || want || (kind === 'video' ? 'video/webm' : 'audio/webm');
    mr.ondataavailable = (e) => { if (e.data && e.data.size) R.chunks.push(e.data); };
    mr.onstop = () => finishRecording(kind);
    mr.start(500);
    R.t0 = performance.now();
    if (kind === 'video' && UI.live) { UI.live.srcObject = R.stream; UI.live.muted = true; const p = UI.live.play(); if (p && p.catch) p.catch(() => {}); }
    if (kind === 'voice') startMeter();
    clearInterval(R.tick);
    R.tick = setInterval(() => {
      const el = performance.now() - R.t0;
      if (UI.time) UI.time.textContent = mmss(el) + ' / ' + mmss(maxSec(kind) * 1000);
      if (el >= maxSec(kind) * 1000) stopRecording();
    }, 200);
    renderModal();
  }
  function stopRecording() {
    clearInterval(R.tick);
    if (R.mr && R.mr.state !== 'inactive') { R.dur = performance.now() - R.t0; try { R.mr.stop(); } catch (e) { finishRecording(R.kind); } }
  }
  function stopStream() {
    if (R.stream) { R.stream.getTracks().forEach((t) => { try { t.stop(); } catch (e) { /* ignore */ } }); R.stream = null; }
    if (UI.live) { try { UI.live.srcObject = null; } catch (e) { /* ignore */ } }
    stopMeter();
  }
  function finishRecording(kind) {
    const dur = Math.min(R.dur || performance.now() - R.t0, maxSec(kind) * 1000);
    const blob = new Blob(R.chunks, { type: baseMime(R.mime) });
    R.mr = null; R.chunks = [];
    stopStream();
    const capKB = kind === 'video' ? LIM.videoKB : LIM.voiceKB;
    if (dur < 800 || blob.size < 200) R.err = '너무 짧아요. 다시 녹음해 주세요.';
    else if (blob.size > capKB * 1024) R.err = '파일이 너무 커요. 조금 더 짧게 녹음해 주세요.';
    else R.result = { kind, blob, mime: baseMime(R.mime), durationMs: Math.round(dur), url: URL.createObjectURL(blob) };
    renderModal();
  }
  function startMeter() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      R.ac = new AC();
      const src = R.ac.createMediaStreamSource(R.stream);
      R.an = R.ac.createAnalyser(); R.an.fftSize = 256;
      src.connect(R.an);
      const buf = new Uint8Array(R.an.frequencyBinCount);
      const loop = () => {
        if (!R.an || !UI.meter) return;
        R.an.getByteTimeDomainData(buf);
        let peak = 0; for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i] - 128));
        UI.meter.style.setProperty('--lvl', Math.min(1, peak / 70).toFixed(3));
        R.raf = requestAnimationFrame(loop);
      };
      loop();
    } catch (e) { /* the meter is optional */ }
  }
  function stopMeter() {
    cancelAnimationFrame(R.raf);
    if (R.ac) { try { R.ac.close(); } catch (e) { /* ignore */ } }
    R.ac = null; R.an = null;
    if (UI.meter) UI.meter.style.setProperty('--lvl', '0');
  }
  function discardResult() { if (R.result) { try { URL.revokeObjectURL(R.result.url); } catch (e) { /* ignore */ } } R.result = null; }

  function useResult() {
    const r = R.result; if (!r) return;
    R.result = null;
    setAtt({ kind: r.kind, blob: r.blob, mime: r.mime, durationMs: r.durationMs, localUrl: r.url, id: null, expiresAt: 0, ownerUid: null, status: 'local', error: '', exported: false, photoHash: '' });
    upload();
  }

  /* ---------------- QR in the frame (compose hook) ---------------- */
  let qrCache = { text: '', q: null };
  function qrFor(text) {
    if (qrCache.text === text) return qrCache.q;
    if (typeof window.qrcode !== 'function') return null;
    const q = window.qrcode(0, 'L');
    q.addData(text); q.make();
    qrCache = { text, q };
    return q;
  }
  function roundRect(ctx, x, y, w, hh, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + hh, r); ctx.arcTo(x + w, y + hh, x, y + hh, r);
    ctx.arcTo(x, y + hh, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  // Returns the plate rectangle in layout units (for tests and the hint text).
  function plateRect(L) {
    const S = Math.round(Math.min(QR_SIZES[prefs.size] || QR_SIZES.normal, Math.min(L.W, L.H) * 0.4));
    const labelH = Math.round(S * 0.17);
    const inset = Math.max(10, Math.round(Math.min(L.W, L.H) * 0.012));
    const w = S, hh = S + labelH;
    return { x: prefs.pos === 'left' ? inset : L.W - w - inset, y: L.H - hh - inset, w, h: hh, S, labelH };
  }
  function drawQRPlate(ctx, L, text, kind) {
    const q = qrFor(text); if (!q) return false;
    const n = q.getModuleCount(), quiet = 2;
    const P = plateRect(L), cell = P.S / (n + quiet * 2), eps = cell * 0.04;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.22)'; ctx.shadowBlur = P.S * 0.05; ctx.shadowOffsetY = P.S * 0.012;
    ctx.fillStyle = '#ffffff'; roundRect(ctx, P.x, P.y, P.w, P.h, cell * 1.6); ctx.fill();
    ctx.restore();
    ctx.fillStyle = '#111111';
    const ox = P.x + quiet * cell, oy = P.y + quiet * cell;
    for (let r = 0; r < n; r++) {
      let c = 0;
      while (c < n) {
        if (!q.isDark(r, c)) { c++; continue; }
        const c0 = c; while (c < n && q.isDark(r, c)) c++;
        ctx.fillRect(ox + c0 * cell, oy + r * cell, (c - c0) * cell + eps, cell + eps);
      }
    }
    const label = kind === 'video' ? '찍으면 영상 편지 ▶' : '찍으면 목소리 메시지 ▶';
    let fs = Math.round(P.labelH * 0.5);
    ctx.font = fs + "px 'Jua', 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif";
    const tw = ctx.measureText(label).width;
    if (tw > P.w * 0.9) { fs = Math.floor(fs * (P.w * 0.9) / tw); ctx.font = fs + "px 'Jua', 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif"; }
    ctx.fillStyle = '#4a2b55'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, P.x + P.w / 2, P.y + P.S + P.labelH * 0.32);
    return true;
  }
  MC.hooks.compose.push((ctx, L) => {
    if (!att || att.status !== 'uploaded' || !att.id) return;
    if (document.body.classList.contains('mc-framegen') || eventOn() || GUEST) return;   // never on 행사 모드 / guest photos
    const c = ctx.canvas;
    if (c && c.isConnected && c.id !== 'out') return;            // not on frame tiles / small previews
    drawQRPlate(ctx, L, playURL(att.id), att.kind);
  });

  /* ---------------- CSS ---------------- */
  const CSS = `
  .mcm-box{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:12px 14px;border:1px solid var(--mc-border);border-radius:var(--mc-r-md);background:var(--mc-surface);grid-column:1/-1}
  .mcm-box .mcm-tx{flex:1 1 180px;min-width:0;text-align:left}
  .mcm-box .mcm-tx b{display:block;font-weight:600}
  .mcm-box .mcm-tx small{display:block;color:var(--mc-muted);font-size:var(--mc-fs-sm);line-height:1.5}
  .mcm-box button{min-height:44px}
  .mcm-box .mcm-st.err{color:var(--mc-danger)}
  .modal-card.mcm-card{max-width:460px;text-align:center}
  .mcm-seg{display:flex;gap:6px;justify-content:center;margin:6px 0 14px}
  .mcm-seg button{flex:1 1 0;min-height:44px;border-radius:var(--mc-r-pill);border:1px solid var(--mc-border);background:var(--mc-surface);color:var(--mc-text);font:inherit;cursor:pointer;padding:6px 10px}
  .mcm-seg button[aria-pressed="true"]{border-color:var(--mc-gold);background:var(--mc-sel-bg);color:var(--mc-gold-hi)}
  .mcm-seg button:disabled{opacity:.5;cursor:default}
  .mcm-stage{position:relative;margin:0 auto 10px;border-radius:var(--mc-r-lg);background:var(--mc-sunken);border:1px solid var(--mc-border);overflow:hidden;display:flex;align-items:center;justify-content:center;min-height:120px}
  .mcm-stage video{display:block;width:100%;max-height:44vh;background:#000;transform:scaleX(-1)}
  .mcm-stage video.mcm-review{transform:none}
  .mcm-stage audio{width:calc(100% - 24px);margin:14px 12px}
  .mcm-meter{--lvl:0;display:flex;gap:4px;align-items:flex-end;height:64px;padding:18px}
  .mcm-meter i{width:8px;border-radius:4px;background:var(--mc-gold);height:calc(10% + 90% * var(--lvl) * var(--w));opacity:calc(.35 + .65 * var(--lvl));transition:height .08s linear}
  .mcm-time{font-variant-numeric:tabular-nums;color:var(--mc-muted);margin:0 0 12px;font-size:var(--mc-fs-sm)}
  .mcm-rec{width:76px;height:76px;border-radius:50%;border:3px solid var(--mc-text);background:var(--mc-accent);color:#fff;font:inherit;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;margin:0 auto 8px}
  .mcm-rec.on{background:var(--mc-ink-2);border-color:var(--mc-accent)}
  .mcm-rec.on::before{content:"";width:24px;height:24px;border-radius:5px;background:var(--mc-accent)}
  .mcm-rec:not(.on)::before{content:"";width:26px;height:26px;border-radius:50%;background:#fff}
  @media (prefers-reduced-motion: no-preference){.mcm-rec.on{animation:mcmPulse 1.4s ease-in-out infinite}}
  @keyframes mcmPulse{50%{box-shadow:0 0 0 10px rgba(192,40,58,.18)}}
  .mcm-row{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin:8px 0}
  .mcm-row button{min-height:44px;flex:1 1 120px}
  .mcm-opts{display:grid;gap:10px;text-align:left;margin:12px 0 4px;padding:12px;border:1px solid var(--mc-border);border-radius:var(--mc-r-md);background:var(--mc-surface)}
  .mcm-opts .mcm-seg{margin:4px 0 0;justify-content:flex-start}
  .mcm-opts label.check{min-height:44px;display:flex;align-items:center;gap:8px}
  .mcm-note{min-height:1.5em;margin:8px 0 0;color:var(--mc-muted);font-size:var(--mc-fs-sm);line-height:1.6}
  .mcm-note.err{color:var(--mc-danger)}
  .mcm-fine{margin:10px 0 0;color:var(--mc-faint);font-size:var(--mc-fs-xs);line-height:1.55}
  .mcm-sum{display:flex;align-items:center;gap:10px;justify-content:center;margin:2px 0 6px;font-weight:600}
  /* play page (?msg=) */
  body.mcm-playing .mc-tabbar{display:none!important}
  #s-msg .mcm-play{max-width:520px;margin:0 auto;padding:12px 4px 32px;text-align:center}
  #s-msg .recv-brand{justify-content:center}
  #s-msg h2{font-family:var(--mc-font-display);font-weight:normal;font-size:var(--mc-fs-2xl);margin:16px 0 6px;line-height:1.3}
  #s-msg .mcm-sub{color:var(--mc-muted);margin:0 0 18px}
  .mcm-photo{display:block;margin:0 auto 18px;max-width:100%;max-height:52vh;border-radius:6px;box-shadow:var(--mc-shadow-photo);background:#fff}
  .mcm-pvid{display:block;width:100%;max-height:56vh;margin:0 auto 14px;border-radius:var(--mc-r-lg);background:#000;box-shadow:var(--mc-shadow-photo)}
  .mcm-play-btn{width:88px;height:88px;border-radius:50%;border:0;background:var(--mc-gold);color:var(--mc-on-gold);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;box-shadow:var(--mc-shadow-2)}
  .mcm-play-btn svg{width:34px;height:34px}
  .mcm-play-btn:disabled{opacity:.5;cursor:default}
  .mcm-prog{height:6px;border-radius:3px;background:var(--mc-surface-2);margin:16px auto 6px;max-width:320px;overflow:hidden}
  .mcm-prog i{display:block;height:100%;width:0;background:var(--mc-gold)}
  .mcm-ptime{font-variant-numeric:tabular-nums;color:var(--mc-muted);font-size:var(--mc-fs-sm)}
  .mcm-meta{color:var(--mc-faint);font-size:var(--mc-fs-sm);margin:18px 0 0;line-height:1.6}
  #s-msg .mcm-make{margin-top:22px;min-height:44px}
  .mcm-list{list-style:none;margin:8px 0 0;padding:0;display:grid;gap:8px}
  .mcm-list li{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px;border:1px solid var(--mc-border);border-radius:var(--mc-r-sm);background:var(--mc-surface)}
  .mcm-list li span{flex:1 1 160px;min-width:0;font-size:var(--mc-fs-sm);line-height:1.5}
  .mcm-list li button{min-height:44px}
  `;
  function injectCSS() { if ($('#mcmCSS')) return; document.head.appendChild(h('style', { id: 'mcmCSS' }, CSS)); }

  /* ---------------- editor box (#slotEdit) ---------------- */
  const UI = {};
  function statusLine() {
    if (!att) return { t: 'QR을 찍으면 목소리나 짧은 영상 편지가 나와요. 선물용으로 좋아요.', err: false };
    if (att.status === 'uploading') return { t: '올리는 중이에요… 끝나면 사진에 QR이 들어가요.', err: false };
    if (att.status === 'uploaded') return { t: 'QR이 사진 ' + (prefs.pos === 'left' ? '왼쪽' : '오른쪽') + ' 아래에 들어갔어요.', err: false };
    if (att.status === 'error') return { t: att.error || '올리지 못했어요.', err: true };
    return { t: 'QR 링크는 서버가 준비되면 만들 수 있어요. 지금은 이 기기에만 있어요.', err: false };
  }
  function renderSlot() {
    const slot = $('#slotEdit');
    if (!slot) return;
    const hide = eventOn() || GUEST;
    if (!UI.box) {
      UI.boxTitle = h('b');
      UI.boxSt = h('small', { class: 'mcm-st', role: 'status' });
      UI.boxBtn = h('button', { class: 'secondary', type: 'button', onclick: () => openModal() });
      UI.boxDel = h('button', { class: 'secondary', type: 'button', text: '빼기', onclick: () => detach(), 'aria-label': '사진에서 메시지 빼기' });
      UI.box = h('div', { class: 'mcm-box', id: 'mcmBox' }, h('span', { class: 'mcm-tx' }, UI.boxTitle, UI.boxSt), UI.boxBtn, UI.boxDel);
    }
    if (hide) { UI.box.remove(); return; }
    if (UI.box.parentNode !== slot) slot.appendChild(UI.box);
    UI.boxTitle.textContent = att ? '💌 ' + kindName(att.kind) + ' · ' + mmss(att.durationMs) : '💌 사진 속 메시지';
    const s = statusLine();
    UI.boxSt.textContent = s.t; UI.boxSt.classList.toggle('err', s.err);
    UI.boxBtn.textContent = att ? (att.status === 'error' ? '다시 올리기' : '메시지 보기') : '메시지 넣기';
    UI.boxBtn.onclick = att && att.status === 'error' ? () => upload() : () => openModal();
    UI.boxDel.hidden = !att;
  }
  function detach() {
    if (!att) return;
    const wasOnServer = !!att.id;
    setAtt(null);
    toast(wasOnServer ? '사진에서 뺐어요. 서버의 메시지는 설정에서 지울 수 있어요' : '메시지를 뺐어요');
  }

  /* ---------------- modal ---------------- */
  let modalOpen = false, lastFocus = null;
  function buildModal() {
    if (UI.wrap) return;
    const segBtn = (k, label) => h('button', { type: 'button', 'data-k': k, 'aria-pressed': 'false', onclick: () => { if (R.mr) return; discardResult(); R.err = ''; R.kind = k; renderModal(); } }, label);
    UI.seg = h('div', { class: 'mcm-seg', role: 'group', 'aria-label': '메시지 종류' }, segBtn('voice', '🎙️ 목소리 (최대 ' + LIM.voiceSec + '초)'), segBtn('video', '🎥 영상 편지 (최대 ' + LIM.videoSec + '초)'));
    UI.live = h('video', { playsinline: true, muted: true, autoplay: true, 'aria-label': '카메라 미리보기' });
    UI.meter = h('div', { class: 'mcm-meter', 'aria-hidden': 'true' }, [0.5, 0.8, 1, 0.7, 0.95, 0.6, 0.85, 0.55, 0.75].map((w) => { const i = h('i'); i.style.setProperty('--w', String(w)); return i; }));
    UI.stage = h('div', { class: 'mcm-stage' });
    UI.time = h('p', { class: 'mcm-time', 'aria-live': 'off' });
    UI.rec = h('button', { class: 'mcm-rec', type: 'button', onclick: () => (R.mr ? stopRecording() : startRecording()) });
    UI.again = h('button', { class: 'secondary', type: 'button', text: '다시 하기', onclick: () => { discardResult(); renderModal(); } });
    UI.use = h('button', { class: 'primary', type: 'button', text: '이걸로 넣기', onclick: () => useResult() });
    UI.reviewRow = h('div', { class: 'mcm-row' }, UI.again, UI.use);
    UI.recArea = h('div', null, UI.seg, UI.stage, UI.time, UI.rec, UI.reviewRow);
    // attached view
    UI.sum = h('p', { class: 'mcm-sum' });
    UI.attStage = h('div', { class: 'mcm-stage' });
    const optSeg = (key, items, label) => h('div', null, h('span', { text: label }), h('div', { class: 'mcm-seg', role: 'group', 'aria-label': label },
      items.map(([v, t]) => h('button', { type: 'button', 'data-opt': key, 'data-v': v, 'aria-pressed': 'false', onclick: () => { prefs[key] = v; savePrefs(); refreshAll(); } }, t))));
    UI.photoChk = h('input', { type: 'checkbox', onchange: () => { prefs.photo = !!UI.photoChk.checked; savePrefs(); if (att && att.photoHash && !prefs.photo) syncPhoto(); renderModal(); } });
    UI.sizeHint = h('small', { class: 'mcm-fine' });
    UI.opts = h('div', { class: 'mcm-opts' },
      optSeg('pos', [['right', '오른쪽 아래'], ['left', '왼쪽 아래']], 'QR 위치'),
      optSeg('size', [['normal', '보통'], ['large', '크게']], 'QR 크기'),
      UI.sizeHint,
      h('label', { class: 'check' }, UI.photoChk, ' 재생 화면에 이 사진도 함께 보여 주기'));
    UI.retry = h('button', { class: 'primary', type: 'button', text: '다시 올리기', onclick: () => upload() });
    UI.file = h('button', { class: 'secondary', type: 'button', text: '파일로 저장', onclick: () => saveFile() });
    UI.copy = h('button', { class: 'secondary', type: 'button', text: '링크 복사', onclick: () => copyLink() });
    UI.redo = h('button', { class: 'secondary', type: 'button', text: '새로 녹음', onclick: () => { if (att && att.id) { if (!window.confirm('새로 녹음하면 지금 QR 대신 새 QR이 들어가요. 계속할까요?')) return; } setAtt(null); renderModal(); } });
    UI.srvDel = h('button', { class: 'secondary', type: 'button', text: '서버에서 지우기', onclick: () => removeFromServer() });
    UI.attArea = h('div', null, UI.sum, UI.attStage, UI.opts, h('div', { class: 'mcm-row' }, UI.retry, UI.copy, UI.file), h('div', { class: 'mcm-row' }, UI.redo, UI.srvDel));
    UI.note = h('p', { class: 'mcm-note', role: 'status', 'aria-live': 'polite' });
    UI.fine = h('p', { class: 'mcm-fine' });
    UI.close = h('button', { class: 'close', type: 'button', 'aria-label': '닫기', text: '✕', onclick: () => closeModal() });
    UI.done = h('button', { class: 'primary green', type: 'button', text: '완료', onclick: () => closeModal() });
    UI.card = h('div', { class: 'modal-card mcm-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mcmT', tabindex: '-1' },
      UI.close, h('h2', { id: 'mcmT', text: '사진 속 메시지' }),
      h('p', { text: '목소리나 짧은 영상 편지를 남기면 사진에 QR이 들어가요. 찍으면 메시지가 나와요.' }),
      UI.recArea, UI.attArea, UI.note, UI.fine, h('div', { class: 'mcm-row' }, UI.done));
    UI.wrap = h('div', { class: 'modal mcm-modal', hidden: true }, UI.card);
    UI.wrap.addEventListener('click', (e) => { if (e.target === UI.wrap) closeModal(); });
    UI.wrap.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closeModal(); return; }
      if (e.key !== 'Tab') return;
      const f = [...UI.card.querySelectorAll('button,input,video[controls],audio[controls],[href]')].filter((x) => !x.disabled && x.offsetParent !== null);
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && (i <= 0)) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
    });
    document.body.appendChild(UI.wrap);
  }
  function setStage(stage, node) { if (stage.firstChild !== node || stage.childNodes.length !== 1) { stage.textContent = ''; if (node) stage.appendChild(node); } }
  function player(kind, url) {
    if (kind === 'video') return h('video', { class: 'mcm-review', src: url, controls: true, playsinline: true, preload: 'metadata', 'aria-label': '녹화한 영상 편지' });
    return h('audio', { src: url, controls: true, preload: 'metadata', 'aria-label': '녹음한 목소리 메시지' });
  }
  function renderModal() {
    if (!UI.wrap || !modalOpen) return;
    const configured = !!B();
    const showAtt = !!att;
    UI.recArea.hidden = showAtt; UI.attArea.hidden = !showAtt;
    let note = '', err = false;
    if (!showAtt) {
      UI.seg.querySelectorAll('button').forEach((b) => { b.setAttribute('aria-pressed', String(b.dataset.k === R.kind)); b.disabled = !!R.mr; });
      const recording = !!R.mr;
      if (R.result) {
        if (!UI.review || UI.review.dataset.url !== R.result.url) { UI.review = player(R.result.kind, R.result.url); UI.review.dataset.url = R.result.url; }
        setStage(UI.stage, UI.review);
        UI.time.textContent = kindName(R.result.kind) + ' · ' + mmss(R.result.durationMs);
      } else {
        setStage(UI.stage, R.kind === 'video' ? UI.live : UI.meter);
        if (!recording) UI.time.textContent = '0:00 / ' + mmss(maxSec(R.kind) * 1000);
      }
      UI.rec.hidden = !!R.result;
      UI.rec.classList.toggle('on', recording);
      UI.rec.setAttribute('aria-label', recording ? '멈추기' : (R.kind === 'video' ? '녹화 시작' : '녹음 시작'));
      UI.reviewRow.hidden = !R.result;
      if (R.err) { note = R.err; err = true; }
      else if (recording) note = R.kind === 'video' ? '녹화하고 있어요. 다 말했으면 멈추기를 눌러요.' : '녹음하고 있어요. 다 말했으면 멈추기를 눌러요.';
      else if (R.result) note = configured ? '마음에 들면 “이걸로 넣기”를 눌러요. 서버에 올리고 사진에 QR을 넣어요.' : '마음에 들면 “이걸로 넣기”를 눌러요.';
      else note = R.kind === 'video' ? '동그란 버튼을 누르면 앞 카메라로 녹화해요.' : '동그란 버튼을 누르면 녹음을 시작해요.';
      if (!configured && !R.err) note += ' QR 링크는 서버가 준비되면 만들 수 있어요.';
    } else {
      UI.sum.textContent = '💌 ' + kindName(att.kind) + ' · ' + mmss(att.durationMs);
      if (att.localUrl) {
        if (!UI.attPlayer || UI.attPlayer.dataset.url !== att.localUrl) { UI.attPlayer = player(att.kind, att.localUrl); UI.attPlayer.dataset.url = att.localUrl; }
        setStage(UI.attStage, UI.attPlayer); UI.attStage.hidden = false;
      } else { setStage(UI.attStage, null); UI.attStage.hidden = true; }
      UI.opts.hidden = att.status !== 'uploaded';
      UI.opts.querySelectorAll('button[data-opt]').forEach((b) => b.setAttribute('aria-pressed', String(prefs[b.dataset.opt] === b.dataset.v)));
      UI.photoChk.checked = !!prefs.photo;
      const S = QR_SIZES[prefs.size] || QR_SIZES.normal;
      UI.sizeHint.textContent = '인쇄하면 QR이 약 ' + (S / 300 * 2.54).toFixed(1) + 'cm예요. 잘 안 찍히면 “크게”를 골라 주세요.';
      UI.retry.hidden = att.status !== 'error' || !configured;
      UI.copy.hidden = att.status !== 'uploaded';
      UI.file.hidden = !att.blob;
      UI.srvDel.hidden = !att.id;
      const s = statusLine(); note = s.t; err = s.err;
    }
    UI.note.textContent = note; UI.note.classList.toggle('err', err);
    UI.fine.textContent = configured
      ? '메시지는 QR이나 링크를 가진 사람만 열 수 있어요. ' + LIM.ttlDays + '일 뒤 저절로 지워지고, 그 전에 언제든 지울 수 있어요. 계정을 삭제하면 같이 지워져요.'
      : '녹음은 이 기기에만 있어요. 페이지를 닫으면 사라져요.';
  }
  function openModal(kind) {
    if (eventOn()) return;
    injectCSS(); buildModal();
    if (kind === 'voice' || kind === 'video') R.kind = kind;
    lastFocus = document.activeElement;
    modalOpen = true;
    UI.wrap.hidden = false;
    renderModal();
    setTimeout(() => { try { UI.card.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }, 20);
  }
  function closeModal() {
    if (!modalOpen) return;
    if (R.mr) stopRecording();
    stopStream();
    try { if (UI.review && UI.review.pause) UI.review.pause(); if (UI.attPlayer && UI.attPlayer.pause) UI.attPlayer.pause(); } catch (e) { /* ignore */ }
    modalOpen = false;
    UI.wrap.hidden = true;
    try { if (lastFocus && lastFocus.focus) lastFocus.focus(); } catch (e) { /* ignore */ }
  }
  function extOf(m) { return m.endsWith('mp4') ? (m.startsWith('video') ? 'mp4' : 'm4a') : m.endsWith('ogg') ? 'ogg' : 'webm'; }
  function saveFile() {
    if (!att || !att.blob) return;
    const name = 'MomentCut-' + (att.kind === 'video' ? 'video' : 'voice') + '-' + (MC.stamp ? MC.stamp() : Date.now()) + '.' + extOf(att.mime);
    try { MC.saveBlob(att.blob, name); } catch (e) { try { MC.download(att.blob, name); } catch (e2) { toast('저장하지 못했어요'); } }
  }
  async function copyLink(id) {
    const url = playURL(id || (att && att.id));
    try { await navigator.clipboard.writeText(url); toast('링크를 복사했어요'); }
    catch (e) { window.prompt('링크를 복사해 주세요', url); }
  }

  /* ---------------- settings: my messages ---------------- */
  let listDirty = true, listBusy = false;
  const S = {};
  function buildSettings() {
    if (!MC.shell || typeof MC.shell.addSettingsSection !== 'function' || S.node) return;
    S.desc = h('p', { class: 'hint' });
    S.list = h('ul', { class: 'mcm-list', 'aria-label': '올린 메시지' });
    S.st = h('p', { class: 'hint', role: 'status' });
    S.reload = h('button', { class: 'secondary', type: 'button', text: '새로 고침', onclick: () => { listDirty = true; loadList(true); } });
    S.node = h('div', null, S.desc, S.list, S.st, S.reload);
    try { MC.shell.addSettingsSection('사진 속 메시지', S.node); } catch (e) { S.node = null; }
    renderSettings();
  }
  function renderSettings(items) {
    if (!S.node) return;
    const b = B();
    S.desc.textContent = b
      ? '사진 QR에 넣은 목소리·영상 메시지예요. 링크를 가진 사람만 열 수 있고, ' + LIM.ttlDays + '일 뒤 저절로 지워져요.'
      : '서버가 준비되면 여기에서 올린 메시지를 보고 지울 수 있어요. 지금은 녹음이 이 기기에만 있어요.';
    S.reload.hidden = !b;
    if (!items) return;
    S.list.textContent = '';
    for (const m of items) {
      const line = (m.kind === 'video' ? '🎥 영상 편지' : '🎙️ 목소리') + ' · ' + mmss(m.durationMs) + ' · ' + dateKo(m.createdAt) + ' (' + dateKo(m.expiresAt) + '까지)';
      const del = h('button', { class: 'secondary', type: 'button', text: '지우기', 'aria-label': line + ' 지우기', onclick: async () => {
        if (!window.confirm('이 메시지를 지울까요? 이미 인쇄한 QR도 더 이상 열리지 않아요.')) return;
        del.disabled = true;
        try {
          await b.invoke('message-delete', { id: m.id });
          if (att && att.id === m.id) { att.id = null; att.status = att.blob ? 'local' : null; if (!att.blob) setAtt(null); else refreshAll(); }
          toast('지웠어요');
        } catch (e) { toast(e && e.code === 'not_found' ? '이미 지워졌어요' : '지우지 못했어요. 잠시 뒤 다시 해 주세요.'); }
        listDirty = true; loadList(true);
      } });
      const put = h('button', { class: 'secondary', type: 'button', text: '이 사진에 넣기', 'aria-label': line + ' 사진에 넣기', onclick: () => {
        setAtt({ kind: m.kind, blob: null, mime: m.mime, durationMs: m.durationMs || 0, localUrl: null, id: m.id, expiresAt: m.expiresAt, ownerUid: (b.user() || {}).id || null, status: 'uploaded', error: '', exported: false, photoHash: m.photo ? 'server' : '' });
        toast('다음에 꾸미는 사진에 이 QR이 들어가요');
      } });
      const cp = h('button', { class: 'secondary', type: 'button', text: '링크 복사', 'aria-label': line + ' 링크 복사', onclick: () => copyLink(m.id) });
      S.list.appendChild(h('li', null, h('span', { text: line }), put, cp, del));
    }
  }
  async function loadList(force) {
    const b = B();
    if (!S.node || !b || listBusy || (!listDirty && !force)) return;
    if (!b.user()) { renderSettings([]); S.st.textContent = '아직 올린 메시지가 없어요.'; return; }   // don't create an account just to look
    listBusy = true; S.st.textContent = '불러오는 중이에요…';
    try {
      const r = await b.invoke('message-list', {});
      if (r && r.limits) Object.keys(LIM).forEach((k) => { if (Number.isFinite(+r.limits[k])) LIM[k] = +r.limits[k]; });
      const items = (r && Array.isArray(r.messages) ? r.messages : []).filter((m) => m && ID_RE.test(String(m.id)));
      renderSettings(items);
      S.st.textContent = items.length ? '' : '아직 올린 메시지가 없어요.';
      listDirty = false;
    } catch (e) { S.st.textContent = e && (e.code === 'network' || e.code === 'timeout') ? '서버에 연결하지 못했어요.' : '불러오지 못했어요.'; }
    listBusy = false;
  }

  /* ---------------- play page (?msg=<id>) ---------------- */
  const P = { audio: null, el: null, url: '', raf: 0, id: '' };
  const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>';
  const ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="6" y="5" width="4.2" height="14" rx="1.2" fill="currentColor"/><rect x="13.8" y="5" width="4.2" height="14" rx="1.2" fill="currentColor"/></svg>';
  function playScreen() {
    let sec = $('#s-msg');
    if (sec) return sec;
    sec = h('section', { class: 'screen', id: 's-msg', 'aria-labelledby': 'mcmPT' });
    P.body = h('div', { class: 'mcm-play' });
    sec.appendChild(P.body);
    const main = $('main') || document.body;
    main.appendChild(sec);
    return sec;
  }
  function brand() {
    const d = h('div', { class: 'recv-brand', 'aria-hidden': 'true' });
    d.innerHTML = '<svg class="mc-mark" aria-hidden="true" focusable="false"><use href="#mcMark"/></svg><span class="wm"><i>Moment</i><b>Cut</b></span>';
    return d;
  }
  function stopPlay() {
    cancelAnimationFrame(P.raf);
    if (P.el) { try { P.el.pause(); } catch (e) { /* ignore */ } }
  }
  function leavePlay() {
    stopPlay();
    document.body.classList.remove('mcm-playing');
    try { const q = new URLSearchParams(location.search); q.delete('msg'); const qs = q.toString(); history.replaceState(history.state, '', location.pathname + (qs ? '?' + qs : '') + location.hash); } catch (e) { /* ignore */ }
  }
  async function openPlay(id) {
    injectCSS();
    document.body.classList.add('mcm-playing');
    const sec = playScreen();
    P.id = id;
    const title = h('h2', { id: 'mcmPT', text: '메시지를 불러오는 중이에요…' });
    const sub = h('p', { class: 'mcm-sub', role: 'status' });
    const make = h('button', { class: 'secondary mcm-make', type: 'button', text: '📸 나도 네컷 만들기', onclick: () => { leavePlay(); try { MC.goEditionPicker(); } catch (e) { location.href = publicBase(); } } });
    P.body.textContent = '';
    P.body.append(brand(), title, sub);
    try { MC.show('s-msg'); } catch (e) { sec.classList.add('active'); }
    const b = B();
    if (!b) { title.textContent = '메시지를 열 수 없어요'; sub.textContent = '이 주소에서는 아직 메시지 기능을 쓸 수 없어요.'; P.body.append(make); return; }
    if (!ID_RE.test(id)) { title.textContent = '메시지를 찾지 못했어요'; sub.textContent = 'QR 주소가 올바르지 않아요.'; P.body.append(make); return; }
    let info;
    try {
      const res = await fetch(b.apiBase + '/m/' + id + '/info', { method: 'GET' });
      if (res.status === 404) throw new MsgError('not_found', 404);
      if (res.status === 429) throw new MsgError('rate_limited', 429);
      if (!res.ok) throw new MsgError('server', res.status);
      info = await res.json();
    } catch (e) {
      title.textContent = e && e.code === 'not_found' ? '메시지를 찾지 못했어요' : '메시지를 불러오지 못했어요';
      sub.textContent = e && e.code === 'not_found' ? '기간이 지났거나 보낸 사람이 지웠을 수 있어요.'
        : e && e.code === 'rate_limited' ? '잠시 뒤 다시 열어 주세요.' : '인터넷 연결을 확인하고 다시 열어 주세요.';
      P.body.append(make); return;
    }
    if (P.id !== id) return;
    const kind = info.kind === 'video' ? 'video' : 'voice';
    title.textContent = kind === 'video' ? '영상 편지가 도착했어요' : '목소리 메시지가 도착했어요';
    sub.textContent = '버튼을 눌러 ' + (kind === 'video' ? '봐 주세요' : '들어 주세요') + '.';
    const nodes = [];
    if (info.photo) nodes.push(h('img', { class: 'mcm-photo', src: b.apiBase + '/m/' + id + '/photo', alt: '함께 보낸 네컷 사진', decoding: 'async' }));
    let el;
    if (kind === 'video') { el = h('video', { class: 'mcm-pvid', playsinline: true, preload: 'auto', 'aria-label': '영상 편지' }); nodes.unshift(el); }
    else el = h('audio', { preload: 'auto' });
    P.el = el;
    const btn = h('button', { class: 'mcm-play-btn', type: 'button', 'aria-label': '재생', disabled: true });
    btn.innerHTML = ICON_PLAY;
    const bar = h('i'); const prog = h('div', { class: 'mcm-prog', 'aria-hidden': 'true' }, bar);
    const time = h('div', { class: 'mcm-ptime', 'aria-live': 'off', text: '0:00 / ' + mmss(info.durationMs) });
    const meta = h('p', { class: 'mcm-meta', text: dateKo(info.createdAt) + '에 남긴 메시지 · ' + dateKo(info.expiresAt) + '까지 열 수 있어요' });
    P.body.append(...nodes, btn, prog, time, meta, make);
    if (kind === 'voice') P.body.append(el);
    const total = () => (Number.isFinite(el.duration) && el.duration > 0 ? el.duration * 1000 : (info.durationMs || 0));
    const paint = () => {
      const t = (el.currentTime || 0) * 1000, d = total();
      bar.style.width = d ? Math.min(100, t / d * 100).toFixed(1) + '%' : '0';
      time.textContent = mmss(t) + ' / ' + mmss(d);
      if (!el.paused) P.raf = requestAnimationFrame(paint);
    };
    const setBtn = () => { const on = !el.paused && !el.ended; btn.innerHTML = on ? ICON_PAUSE : ICON_PLAY; btn.setAttribute('aria-label', on ? '일시 정지' : '재생'); };
    el.addEventListener('play', () => { setBtn(); cancelAnimationFrame(P.raf); paint(); });
    el.addEventListener('pause', () => { setBtn(); paint(); });
    el.addEventListener('ended', () => { setBtn(); paint(); });
    btn.onclick = () => {
      if (el.paused || el.ended) { const p = el.play(); if (p && p.catch) p.catch(() => { sub.textContent = '재생하지 못했어요. 한 번 더 눌러 주세요.'; }); }
      else el.pause();
    };
    if (kind === 'video') el.addEventListener('click', () => btn.click());
    // Load the whole file once (one KV read); fall back to the direct address (Range requests).
    const direct = b.apiBase + '/m/' + id;
    try {
      const res = await fetch(direct);
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      if (P.id !== id) return;
      if (P.url) { try { URL.revokeObjectURL(P.url); } catch (e) { /* ignore */ } }
      P.url = URL.createObjectURL(new Blob([blob], { type: info.mime || blob.type }));
      el.src = P.url;
      const dl = h('a', { href: P.url, download: 'MomentCut-message.' + extOf(String(info.mime || '')), text: '파일로 받기' });
      if (info.mime && el.canPlayType && el.canPlayType(info.mime) === '') {
        sub.textContent = '이 브라우저에서는 재생이 안 될 수 있어요. 다른 브라우저로 열거나 파일로 받아 주세요.';
        sub.append(' ', dl);
      }
    } catch (e) { el.src = direct; }
    btn.disabled = false;
  }
  // Keep the shop music quiet on the play page: the core starts its music on the first pointerdown / keydown
  // (window capture listeners added during init, after this one). Our page only uses click handlers, so these
  // two events can stop here while the play page is open.
  const quiet = (e) => { if (document.body && document.body.classList.contains('mcm-playing') && onScreen('s-msg')) e.stopImmediatePropagation(); };
  // (Stopping propagation doesn't cancel default actions: Tab still moves focus, Enter/Space still press buttons.)
  addEventListener('pointerdown', quiet, true);
  addEventListener('keydown', quiet, true);

  MC.hooks.route.push((q) => {
    const id = q.get('msg');
    if (id == null) return false;
    openPlay(String(id));
    return true;
  });

  /* ---------------- wiring ---------------- */
  MC.hooks.onShow.push((id) => {
    if (id !== 's-msg' && document.body.classList.contains('mcm-playing')) leavePlay();
    if (id === 's-edit') renderSlot();
    if (id === 's-settings') { renderSettings(); loadList(false); }
    if (modalOpen && id !== 's-edit' && id !== 's-intro') closeModal();
  });
  MC.hooks.onEditor.push(() => { injectCSS(); renderSlot(); });
  MC.hooks.onReset.push(() => {
    // After a finished photo was saved, a new shoot starts without the old QR (the message stays on the server and
    // can be put back from 설정 > 사진 속 메시지).
    if (att && att.exported) setAtt(null);
  });
  document.addEventListener('click', (e) => {
    const t = e.target && e.target.closest && e.target.closest('button');
    if (!t || !SAVE_BTNS.includes(t.id) || !att) return;
    if (document.body.classList.contains('mc-framegen') || eventOn() || GUEST) return;
    att.exported = true;
    if (att.status === 'uploaded') setTimeout(syncPhoto, 400);
  }, true);

  MC.onReady(() => {
    injectCSS();
    renderSlot();
    if (!GUEST && MC.shell && typeof MC.shell.addHomeCard === 'function') {
      try { MC.shell.addHomeCard({ id: 'message', icon: '💌', title: '사진 속 메시지', desc: 'QR을 찍으면 목소리나 영상 편지가 나와요. 선물용으로 좋아요.', order: 45, onClick: () => openModal() }); }
      catch (e) { /* ignore */ }
    }
    buildSettings();
    const b = B();
    if (b && typeof b.onUser === 'function') {
      b.onUser((u) => {
        listDirty = true;
        // Another account (or signed out after deleting the account): the old link isn't ours any more.
        if (att && att.ownerUid && (!u || u.id !== att.ownerUid)) {
          att.id = null; att.ownerUid = null;
          if (att.blob) { att.status = 'local'; refreshAll(); } else setAtt(null);
        }
      });
    }
  });

  MC.message = {
    open: openModal,
    attached: () => (att ? { kind: att.kind, durationMs: att.durationMs, id: att.id, status: att.status } : null),
    detach,
    playURL,
    isConfigured: () => !!B(),
    _test: { plateRect, drawQRPlate, qrFor, publicBase, prefs, setAtt: (a) => setAtt(a), get att() { return att; }, LIM, errText, R, openPlay, syncPhoto, thumbJpeg }
  };
})();

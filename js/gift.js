// Moment Cut · 긁어서 공개: after saving, "🎁 선물 링크" uploads the finished 4-cut with a short note to the Worker
// (server/src/gift.js, D1, free plan, 30-day expiry) and gives a link index.html?gift=<id>. The receiver sees a
// scratch-off card (finger or mouse), and once enough is scratched the photo is revealed with a small celebration
// (confetti unless reduced motion, an optional chime) and the sender's note; then they can save it.
//
// Without a configured backend the link part says so calmly, and "파일로 보내기" still works: a small self-contained
// HTML file with the photo embedded that does the same scratch reveal in any browser (no server, no network).
//
// Hooks used: MC.hooks.route (?gift=), MC.hooks.onShow / onEditor. Adds a button to #slotEdit and a 설정 page
// "선물 링크" (MC.shell.addSettingsSection). Screen s-gift; body.mcgf-guest hides the tab bar and keeps the music quiet.
// API: MC.gift = { open(), openGift(id), isConfigured(), mountScratch(box, opts), htmlFile(blob, opts) }
(() => {
  'use strict';
  const tt = (s) => (window.MC && typeof window.MC.t === 'function' ? window.MC.t(s) : s);   // English UI (js/i18n.js)
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const ID_RE = /^[A-Za-z0-9_-]{22}$/;
  const KEY = 'momentcut:gift:v1';           // {from, cover, sound}
  const MAX_KB = 400;
  const COVERS = [['gold', '금박'], ['snow', '눈꽃'], ['hanji', '한지'], ['rose', '꽃잎']];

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
  const eventOn = () => { try { return !!(MC.event && MC.event.isOn && MC.event.isOn()); } catch (e) { return false; } };
  const query = (() => { try { return new URLSearchParams(location.search); } catch (e) { return new URLSearchParams(''); } })();
  const GUEST = query.has('get') || query.has('join');
  const clean = (v, n) => String(v || '').replace(/[\x00-\x1f\x7f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  const dateKo = (t) => { try { const d = new Date(t); return d.getFullYear() + '년 ' + (d.getMonth() + 1) + '월 ' + d.getDate() + '일'; } catch (e) { return ''; } };
  const toBlob = (c, type, q) => new Promise((res) => { try { c.toBlob((b) => res(b), type, q); } catch (e) { res(null); } });
  function publicBase() {
    let b = '';
    try { b = MC.appBase(); } catch (e) { b = ''; }
    const pub = MC.PUBLIC_URL || 'https://shrlak.github.io/momentcut/';
    if (!/^https:\/\//.test(b) || /^https?:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[)/.test(b)) b = pub;
    return b.split('?')[0].split('#')[0];
  }
  const linkOf = (id) => publicBase() + '?gift=' + id;
  let prefs = { from: '', cover: 'gold', sound: true };
  try { Object.assign(prefs, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { /* ignore */ }
  const savePrefs = () => { try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch (e) { /* ignore */ } };

  /* ---------------- server ---------------- */
  class GiftError extends Error { constructor(code, status) { super(code); this.code = code; this.status = status || 0; } }
  async function post(name, body, opts) {
    const b = B(); if (!b) throw new GiftError('not_configured');
    opts = opts || {};
    let tok = null;
    try { tok = (await b.session()).access_token; } catch (e) { if (opts.auth) throw new GiftError('auth'); }
    const headers = { 'Content-Type': opts.blob ? 'image/jpeg' : 'application/json' };
    if (tok) headers.Authorization = 'Bearer ' + tok;
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const t = ctl ? setTimeout(() => ctl.abort(), opts.blob ? 30000 : 15000) : 0;
    let res;
    try { res = await fetch(b.apiBase + '/v1/' + name + (opts.query || ''), { method: 'POST', headers, body: opts.blob || JSON.stringify(body || {}), signal: ctl ? ctl.signal : undefined }); }
    catch (e) { throw new GiftError(e && e.name === 'AbortError' ? 'timeout' : 'network'); }
    finally { if (t) clearTimeout(t); }
    let j = null; try { j = await res.json(); } catch (e) { j = null; }
    if (!res.ok) throw new GiftError((j && j.error) || (res.status === 429 ? 'rate_limited' : res.status === 404 ? 'not_found' : 'server'), res.status);
    return j || {};
  }
  function errText(e) {
    return ({
      not_configured: '선물 링크는 서버가 준비되면 만들 수 있어요. 지금은 파일로 보낼 수 있어요.',
      network: '인터넷 연결을 확인하고 다시 해 주세요.', timeout: '서버가 늦게 답해요. 잠시 뒤 다시 해 주세요.',
      rate_limited: '잠시 뒤 다시 해 주세요.', daily_limit: '오늘은 더 올릴 수 없어요. 내일 다시 해 주세요. 파일로는 보낼 수 있어요.',
      storage_full: '저장 공간이 가득 찼어요. 파일로 보내 주세요.', too_large: '사진이 너무 커요.', too_many: '선물 링크가 너무 많아요. 설정 > 선물 링크에서 지난 링크를 지워 주세요.',
      not_found: '선물을 찾지 못했어요.', auth: '로그인 확인이 안 돼요. 잠시 뒤 다시 해 주세요.'
    })[e && e.code] || '잠시 문제가 생겼어요. 다시 해 주세요.';
  }
  async function jpegUnder(src, maxKB, cap) {
    let w = src.width, hh = src.height;
    cap = cap || 1600; if (w > cap) { hh = Math.round(hh * cap / w); w = cap; }
    if (hh > cap * 2.2) { w = Math.round(w * cap * 2.2 / hh); hh = Math.round(cap * 2.2); }
    for (let pass = 0; pass < 4; pass++) {
      const c = document.createElement('canvas'); c.width = w; c.height = hh;
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, hh); x.drawImage(src, 0, 0, w, hh);
      for (const q of [0.88, 0.8, 0.7]) { const b = await toBlob(c, 'image/jpeg', q); if (b && b.size <= maxKB * 1024) return { blob: b, w, h: hh }; }
      w = Math.round(w * 0.8); hh = Math.round(hh * 0.8);
    }
    return null;
  }
  const dataURLOf = (blob) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(String(r.result || '')); r.onerror = () => res(''); r.readAsDataURL(blob); });

  /* ---------------- the scratch card (self-contained: also embedded in the offline HTML file) ---------------- */
  // mountScratch(box, {src, w, h, cover, label, reduced, sound, threshold, onReveal, onProgress}) → {reveal(), progress(), destroy()}
  // Uses only its arguments and the DOM, so its source can be copied into a stand-alone file as is.
  function mountScratch(box, o) {
    var doc = box.ownerDocument, win = doc.defaultView || window;
    var W = +o.w || 600, H = +o.h || 1800, thr = o.threshold || 0.55, done = false, last = null, n = 0;
    var wrap = doc.createElement('div'), img = doc.createElement('img'), cv = doc.createElement('canvas');
    wrap.className = 'mcsc'; wrap.style.cssText = 'position:relative;margin:0 auto;border-radius:10px;overflow:hidden;box-shadow:0 12px 40px rgba(0,0,0,.45);background:#fff;touch-action:none;user-select:none;-webkit-user-select:none';
    img.alt = o.alt || '선물 사진'; img.src = o.src; img.draggable = false;
    img.style.cssText = 'display:block;width:100%;height:100%;object-fit:cover;pointer-events:none;visibility:hidden';
    cv.setAttribute('role', 'img'); cv.setAttribute('aria-label', o.label || '긁는 카드예요. 손가락이나 마우스로 문질러 주세요.');
    cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:grab;transition:opacity .6s ease';
    wrap.appendChild(img); wrap.appendChild(cv); box.appendChild(wrap);
    var cols = 16, rows = Math.max(4, Math.round(cols * H / W)), cells = new Uint8Array(cols * rows), cleared = 0;
    var cw = 0, ch = 0, dpr = 1, ctx = null;
    function size() {
      var vw = Math.min(win.innerWidth || 400, 1200), vh = win.innerHeight || 700;
      var maxW = Math.min(vw * 0.92, 440), maxH = vh * 0.66, ww = Math.min(maxW, maxH * W / H);
      wrap.style.width = Math.round(ww) + 'px'; wrap.style.height = Math.round(ww * H / W) + 'px';
      cw = Math.round(ww); ch = Math.round(ww * H / W); dpr = Math.min(2, win.devicePixelRatio || 1);
      cv.width = Math.max(1, Math.round(cw * dpr)); cv.height = Math.max(1, Math.round(ch * dpr));
      ctx = cv.getContext('2d'); paint(); img.style.visibility = 'visible';
    }
    function rnd(seed) { return function () { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }; }
    function paint() {
      if (!ctx) return;
      var c = ctx, w = cv.width, hh = cv.height, R = rnd(7), g, i;
      c.save(); c.globalCompositeOperation = 'source-over';
      var kind = o.cover || 'gold';
      if (kind === 'snow') { g = c.createLinearGradient(0, 0, 0, hh); g.addColorStop(0, '#cfe0f3'); g.addColorStop(1, '#f7fbff'); }
      else if (kind === 'hanji') { g = c.createLinearGradient(0, 0, w, hh); g.addColorStop(0, '#efe2c4'); g.addColorStop(1, '#e4d2ab'); }
      else if (kind === 'rose') { g = c.createLinearGradient(0, 0, w, hh); g.addColorStop(0, '#f4b6c4'); g.addColorStop(1, '#fbe4ea'); }
      else { g = c.createLinearGradient(0, 0, w, hh); g.addColorStop(0, '#a77a22'); g.addColorStop(0.45, '#f3d27a'); g.addColorStop(0.55, '#fbe7a6'); g.addColorStop(1, '#b8892b'); }
      c.fillStyle = g; c.fillRect(0, 0, w, hh);
      var k = w / 400;
      for (i = 0; i < 70; i++) {
        var x = R() * w, y = R() * hh, s = (2 + R() * 6) * k;
        c.globalAlpha = 0.25 + R() * 0.35;
        if (kind === 'snow') { c.fillStyle = '#ffffff'; c.beginPath(); c.arc(x, y, s, 0, 7); c.fill(); }
        else if (kind === 'hanji') { c.strokeStyle = 'rgba(140,110,60,.5)'; c.lineWidth = k; c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + s * 3, y + s, x + s * 6, y - s); c.stroke(); }
        else if (kind === 'rose') { c.fillStyle = '#e37791'; c.beginPath(); c.ellipse(x, y, s * 1.6, s, R() * 3, 0, 7); c.fill(); }
        else { c.strokeStyle = 'rgba(255,255,255,.7)'; c.lineWidth = k * 1.2; c.beginPath(); c.moveTo(x - s * 2, y + s * 2); c.lineTo(x + s * 2, y - s * 2); c.stroke(); }
      }
      c.globalAlpha = 1;
      var dark = kind === 'gold' ? '#5a3d07' : kind === 'hanji' ? '#6b4a1e' : kind === 'rose' ? '#7a2a3f' : '#24406a';
      c.fillStyle = dark; c.textAlign = 'center'; c.textBaseline = 'middle';
      var fs = Math.max(14, Math.min(w / 11, 34 * dpr));
      c.font = '600 ' + fs + "px 'IBM Plex Sans KR','Apple SD Gothic Neo','Malgun Gothic',sans-serif";
      c.fillText(o.title || '긁어서 열어 보세요', w / 2, hh / 2 - fs * 0.7);
      c.font = fs * 1.6 + 'px serif'; c.fillText('✨', w / 2, hh / 2 + fs * 1.1);
      c.font = 'italic ' + fs * 0.7 + "px 'Playfair Display',Georgia,serif"; c.globalAlpha = 0.7;
      c.fillText('Moment Cut', w / 2, hh - fs * 1.2);
      c.restore();
    }
    function mark(px, py) {           // CSS px → coarse grid of cleared cells
      var r = cw * 0.075, cx0 = Math.max(0, Math.floor((px - r) / cw * cols)), cx1 = Math.min(cols - 1, Math.floor((px + r) / cw * cols));
      var cy0 = Math.max(0, Math.floor((py - r) / ch * rows)), cy1 = Math.min(rows - 1, Math.floor((py + r) / ch * rows));
      for (var yy = cy0; yy <= cy1; yy++) for (var xx = cx0; xx <= cx1; xx++) {
        var ccx = (xx + 0.5) * cw / cols, ccy = (yy + 0.5) * ch / rows, dx = ccx - px, dy = ccy - py;
        if (dx * dx + dy * dy <= r * r) { var id = yy * cols + xx; if (!cells[id]) { cells[id] = 1; cleared++; } }
      }
    }
    function stroke(a, b) {
      if (!ctx || done) return;
      ctx.save(); ctx.globalCompositeOperation = 'destination-out'; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.lineWidth = cw * 0.15 * dpr; ctx.beginPath(); ctx.moveTo(a.x * dpr, a.y * dpr); ctx.lineTo(b.x * dpr + 0.01, b.y * dpr); ctx.stroke(); ctx.restore();
      var d = Math.hypot(b.x - a.x, b.y - a.y), steps = Math.max(1, Math.ceil(d / (cw * 0.03)));
      for (var i = 0; i <= steps; i++) mark(a.x + (b.x - a.x) * i / steps, a.y + (b.y - a.y) * i / steps);
      if (o.onProgress) o.onProgress(cleared / cells.length);
      if (++n % 4 === 0 || cleared / cells.length >= thr) check();
    }
    function check() { if (!done && cleared / cells.length >= thr) reveal(); }
    function pt(e) { var r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
    function move(e) {
      if (done) return;
      if (!(e.buttons & 1) && e.pointerType === 'mouse') { last = null; return; }
      if (e.pointerType !== 'mouse' && e.pressure === 0 && !(e.buttons & 1)) { last = null; return; }
      e.preventDefault();
      var p = pt(e); stroke(last || p, p); last = p;
    }
    function up() { last = null; check(); }
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerdown', function (e) { if (done) return; var p = pt(e); stroke(p, p); last = p; try { cv.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ } });
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up); cv.addEventListener('pointerleave', function () { last = null; });
    cv.addEventListener('touchmove', function (e) { if (!done) e.preventDefault(); }, { passive: false });
    function chime() {
      try {
        var AC = win.AudioContext || win.webkitAudioContext; if (!AC) return;
        var a = new AC(), t0 = a.currentTime + 0.02;
        [1046.5, 1318.5, 1568, 2093].forEach(function (f, i) {
          var os = a.createOscillator(), gn = a.createGain(); os.type = 'sine'; os.frequency.value = f;
          gn.gain.setValueAtTime(0.0001, t0 + i * 0.09); gn.gain.exponentialRampToValueAtTime(0.18, t0 + i * 0.09 + 0.02); gn.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.09 + 0.7);
          os.connect(gn); gn.connect(a.destination); os.start(t0 + i * 0.09); os.stop(t0 + i * 0.09 + 0.75);
        });
        setTimeout(function () { try { a.close(); } catch (x) { /* ignore */ } }, 1800);
      } catch (x) { /* no sound */ }
    }
    function confetti() {
      var fc = doc.createElement('canvas'); fc.setAttribute('aria-hidden', 'true');
      fc.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:70';
      var vw = win.innerWidth || 400, vh = win.innerHeight || 700; fc.width = vw; fc.height = vh; doc.body.appendChild(fc);
      var c = fc.getContext('2d'), R = rnd(99), cols2 = ['#f2c14e', '#ff8fa3', '#9ad0ff', '#b6f0c2', '#ffffff'], ps = [], i, t0 = Date.now();
      var r0 = wrap.getBoundingClientRect(), ox = r0.left + r0.width / 2, oy = r0.top + Math.min(r0.height, vh) / 3;
      for (i = 0; i < 90; i++) ps.push({ x: ox, y: oy, vx: (R() - 0.5) * 12, vy: -4 - R() * 9, s: 4 + R() * 5, r: R() * 6, vr: (R() - 0.5) * 0.4, c: cols2[i % cols2.length] });
      (function step() {
        var t = Date.now() - t0; c.clearRect(0, 0, vw, vh);
        ps.forEach(function (p) { p.vy += 0.35; p.x += p.vx; p.y += p.vy; p.r += p.vr; c.save(); c.translate(p.x, p.y); c.rotate(p.r); c.globalAlpha = Math.max(0, 1 - t / 1800); c.fillStyle = p.c; c.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); c.restore(); });
        if (t < 1800 && win.requestAnimationFrame) win.requestAnimationFrame(step); else fc.remove();
      })();
    }
    function reveal() {
      if (done) return; done = true;
      cv.style.pointerEvents = 'none';
      if (o.reduced) cv.remove(); else { cv.style.opacity = '0'; setTimeout(function () { cv.remove(); }, 700); confetti(); }
      if (o.sound) chime();
      if (o.onReveal) o.onReveal();
    }
    size();
    var onResize = function () { if (!done) { cells.fill(0); cleared = 0; size(); } };
    win.addEventListener('resize', onResize);
    return { reveal: reveal, progress: function () { return cleared / cells.length; }, scratch: function (a, b) { stroke(a, b); }, destroy: function () { win.removeEventListener('resize', onResize); wrap.remove(); }, get done() { return done; } };
  }

  /* ---------------- offline HTML file ---------------- */
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const js = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  async function htmlFile(blob, o) {
    o = o || {};
    const src = await dataURLOf(blob);
    if (!/^data:image\/jpeg;base64,/.test(src)) return null;
    const from = clean(o.from, 16), note = clean(o.note, 80);
    // the file speaks the language the sender uses now
    const EN = !!(window.MC && typeof window.MC.lang === 'function' && window.MC.lang() === 'en');
    const X = (ko, en) => (EN ? en : ko);
    const page = `<!doctype html>
<html lang="${EN ? 'en' : 'ko'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${esc(from ? X(from + '님이 보낸 선물', 'A gift from ' + from) : X('선물이 도착했어요', 'A gift has arrived'))} · Moment Cut</title>
<style>
html,body{margin:0;min-height:100%;background:radial-gradient(120% 80% at 50% 0%,#2b2a5c,#15142e 70%);color:#f7f3ec;font-family:'IBM Plex Sans KR','Apple SD Gothic Neo','Malgun Gothic',system-ui,sans-serif}
main{max-width:520px;margin:0 auto;padding:28px 16px 40px;text-align:center}
.wm{font-family:'Playfair Display',Georgia,serif;font-style:italic;font-size:20px;letter-spacing:.02em;opacity:.85}
h1{font-family:'Playfair Display',Georgia,serif;font-style:italic;font-weight:normal;font-size:30px;margin:14px 0 4px}
p{color:#b6bdd5;line-height:1.6;margin:0 0 16px}
button,a.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:10px 18px;border-radius:999px;border:1px solid rgba(255,255,255,.25);background:rgba(255,255,255,.06);color:#f7f3ec;font:inherit;text-decoration:none;cursor:pointer;margin:6px}
a.btn.gold{background:#f2c14e;color:#2a1d00;border-color:#f2c14e;font-weight:600}
.note{margin:18px auto 0;max-width:420px;padding:14px 16px;border-radius:14px;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.14);color:#f7f3ec;font-size:17px;line-height:1.6;white-space:pre-wrap}
.fine{font-size:12px;color:#949db9;margin-top:22px}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
</style></head><body><main>
<div class="wm">Moment Cut</div>
<h1>${X('선물이 도착했어요', 'A gift has arrived')} 🎁</h1>
<p id="from"></p>
<div id="card"></div>
<p id="hint" style="margin-top:14px">${X('손가락이나 마우스로 카드를 문질러 주세요.', 'Rub the card with your finger or mouse.')}</p>
<button type="button" id="all">${X('한 번에 열기', 'Open all at once')}</button>
<div id="after" hidden><div class="note" id="note" hidden></div><a class="btn gold" id="dl" download="momentcut-gift.jpg">${X('사진 저장', 'Save photo')}</a></div>
<p class="fine">${X('Moment Cut으로 만든 선물이에요. 이 파일은 인터넷 없이도 열려요.', 'A gift made with Moment Cut. This file opens even without internet.')}</p>
</main>
<script>
(function(){
var SRC=${js(src)},FROM=${js(from)},NOTE=${js(note)},EN=${EN ? 'true' : 'false'};
var mount=${mountScratch.toString()};
document.getElementById('from').textContent=EN?(FROM?'A 4-cut from '+FROM:'Someone sent you a 4-cut'):(FROM?FROM+'님이 보낸 네컷이에요':'누군가 네컷을 보냈어요');
var reduced=false;try{reduced=matchMedia('(prefers-reduced-motion: reduce)').matches}catch(e){}
var sc=mount(document.getElementById('card'),{title:EN?'Scratch to open':'',src:SRC,w:${+o.w || 600},h:${+o.h || 1800},cover:${js(o.cover || 'gold')},reduced:reduced,sound:true,onReveal:function(){
document.getElementById('hint').hidden=true;document.getElementById('all').hidden=true;document.getElementById('after').hidden=false;
var n=document.getElementById('note');if(NOTE){n.textContent=NOTE;n.hidden=false}document.getElementById('dl').href=SRC;}});
document.getElementById('all').onclick=function(){sc.reveal()};
})();
</script></body></html>`;
    return new Blob([page], { type: 'text/html;charset=utf-8' });
  }

  /* ---------------- CSS ---------------- */
  const CSS = `
  .mcso-acts{display:flex;flex-wrap:wrap;gap:8px;grid-column:1/-1}
  .mcso-acts > button{min-height:44px;flex:1 1 150px}
  body.mcgf-guest .mc-tabbar{display:none!important}
  #s-gift .mcgf{max-width:540px;margin:0 auto;padding:12px 4px 40px;text-align:center}
  #s-gift h2{font-family:var(--mc-font-display);font-style:italic;font-weight:normal;font-size:var(--mc-fs-2xl,30px);margin:14px 0 4px;line-height:1.3}
  #s-gift .mcgf-sub{color:var(--mc-muted);margin:0 0 18px}
  #s-gift .recv-brand{justify-content:center}
  .mcgf-note{margin:18px auto 0;max-width:420px;padding:14px 16px;border-radius:var(--mc-r-lg,14px);background:var(--mc-surface);border:1px solid var(--mc-border);font-size:var(--mc-fs-lg,17px);line-height:1.6;white-space:pre-wrap;text-align:left}
  .mcgf-note small{display:block;color:var(--mc-muted);font-size:var(--mc-fs-sm,14px);margin-top:6px}
  .mcgf-row{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-top:14px}
  .mcgf-row > button{min-height:44px;flex:0 1 auto;padding-left:18px;padding-right:18px}
  .mcgf-hint{color:var(--mc-muted);margin:14px 0 0;font-size:var(--mc-fs-sm,14px)}
  .mcgf-fine{color:var(--mc-faint);font-size:var(--mc-fs-xs,12px);margin-top:22px;line-height:1.55}
  .modal-card.mcgf-card{max-width:480px;text-align:left}
  .mcgf-card h3{margin:0 0 6px;font-size:var(--mc-fs-lg,19px)}
  .mcgf-card p{margin:0 0 10px}
  .mcgf-top{display:flex;gap:14px;align-items:flex-start}
  .mcgf-top canvas{flex:0 0 auto;width:86px;height:auto;border-radius:4px;box-shadow:var(--mc-shadow-photo,0 4px 14px rgba(0,0,0,.35));background:#fff}
  .mcgf-lbl{display:block;font-size:var(--mc-fs-sm,14px);color:var(--mc-muted);margin:10px 0 4px}
  .mcgf-in{width:100%;box-sizing:border-box;min-height:44px;padding:10px 12px;border-radius:var(--mc-r-sm,10px);border:1px solid var(--mc-border);background:var(--mc-sunken,rgba(0,0,0,.2));color:var(--mc-text);font:inherit;resize:vertical}
  .mcgf-chips{display:flex;flex-wrap:wrap;gap:6px}
  .mcgf-chips button{min-height:44px;padding:6px 14px;border-radius:var(--mc-r-pill,999px);border:1px solid var(--mc-border);background:var(--mc-surface);color:var(--mc-text);font:inherit;cursor:pointer;display:inline-flex;align-items:center;gap:6px}
  .mcgf-chips button i{width:16px;height:16px;border-radius:50%;display:inline-block;border:1px solid rgba(0,0,0,.2)}
  .mcgf-chips button[aria-pressed="true"]{border-color:var(--mc-gold);background:var(--mc-sel-bg,rgba(242,193,78,.14));color:var(--mc-gold-hi,var(--mc-gold))}
  .mcgf-acts{display:grid;gap:8px;margin-top:14px}
  .mcgf-acts button{min-height:44px}
  .mcgf-st{min-height:1.4em;margin:8px 0 0;font-size:var(--mc-fs-sm,14px);color:var(--mc-muted)}
  .mcgf-st.err{color:var(--mc-danger)}
  .mcgf-qr{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:6px}
  .mcgf-qr canvas{width:120px;height:120px;background:#fff;border-radius:8px;padding:6px}
  .mcgf-link{word-break:break-all;font-size:var(--mc-fs-sm,14px);color:var(--mc-gold-hi,var(--mc-gold));user-select:all}
  .mcgf-list{list-style:none;margin:8px 0 0;padding:0;display:grid;gap:8px}
  .mcgf-list li{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px;border:1px solid var(--mc-border);border-radius:var(--mc-r-sm,10px);background:var(--mc-surface)}
  .mcgf-list li span{flex:1 1 160px;min-width:0;font-size:var(--mc-fs-sm,14px);line-height:1.5}
  .mcgf-list li button{min-height:44px}
  `;
  function injectCSS() { if ($('#mcgfCSS')) return; document.head.appendChild(h('style', { id: 'mcgfCSS' }, CSS)); }

  /* ---------------- editor button + make dialog ---------------- */
  function actsRow() {
    const slot = $('#slotEdit'); if (!slot) return null;
    let row = $('#mcsoActs');
    if (!row) { row = h('div', { class: 'mcso-acts', id: 'mcsoActs', role: 'group', 'aria-label': '선물과 추억' }); slot.appendChild(row); }
    return row;
  }
  let btn = null;
  function renderSlot() {
    const row = actsRow(); if (!row) return;
    const hide = eventOn() || GUEST || document.body.classList.contains('mc-framegen');
    if (!btn) btn = h('button', { class: 'secondary', type: 'button', id: 'mcgfBtn', text: '🎁 선물 링크', 'aria-label': '긁어서 여는 선물 링크 만들기', onclick: () => openMake() });
    if (hide) { btn.remove(); return; }
    if (btn.parentNode !== row) row.appendChild(btn);
  }
  let modal = null;
  function closeMake() { if (!modal) return; const m = modal; modal = null; m.el.remove(); try { m.last && m.last.focus(); } catch (e) { /* ignore */ } }
  function ready4() {
    const st = MC.state;
    const n = typeof MC.photoCount === 'function' ? MC.photoCount() : 4;
    return !!(st && Array.isArray(st.selected) && st.selected.length === n && st.selected.every((i) => st.shots && st.shots[i]));
  }
  async function openMake() {
    injectCSS();
    if (!ready4()) { toast('사진을 다 고른 뒤에 만들 수 있어요'); return; }
    closeMake();
    let src;
    try { src = MC.exportCanvas(); } catch (e) { toast('사진을 만들지 못했어요'); return; }
    const last = document.activeElement;
    const thumb = h('canvas', { 'aria-hidden': 'true' });
    try { const k = Math.min(1, 172 / src.width); thumb.width = Math.round(src.width * k); thumb.height = Math.round(src.height * k); thumb.getContext('2d').drawImage(src, 0, 0, thumb.width, thumb.height); } catch (e) { /* ignore */ }
    const from = h('input', { class: 'mcgf-in', id: 'mcgfFrom', maxlength: '16', placeholder: '예) 스펜서', value: prefs.from || '', autocomplete: 'nickname' });
    const note = h('textarea', { class: 'mcgf-in', id: 'mcgfNote', maxlength: '80', rows: '2', placeholder: '예) 메리 크리스마스! 우리 또 찍자 💛' });
    const chips = h('div', { class: 'mcgf-chips', role: 'radiogroup', 'aria-label': '카드 무늬' });
    const SW = { gold: '#e7c15e', snow: '#e8f1fb', hanji: '#ead9b5', rose: '#f6c1cc' };
    COVERS.forEach(([id, name]) => chips.appendChild(h('button', { type: 'button', role: 'radio', 'aria-checked': prefs.cover === id ? 'true' : 'false', 'aria-pressed': prefs.cover === id ? 'true' : 'false', 'data-v': id,
      onclick: (e) => { prefs.cover = id; savePrefs(); [...chips.children].forEach((x) => { const on = x === e.currentTarget; x.setAttribute('aria-checked', on ? 'true' : 'false'); x.setAttribute('aria-pressed', on ? 'true' : 'false'); }); } },
    h('i', { style: 'background:' + SW[id], 'aria-hidden': 'true' }), name)));
    const st = h('p', { class: 'mcgf-st', role: 'status' });
    const out = h('div');
    const online = !!B();
    const linkBtn = online ? h('button', { class: 'primary', type: 'button', text: '🔗 선물 링크 만들기' }) : null;
    const fileBtn = h('button', { class: online ? 'secondary' : 'primary', type: 'button', text: '📄 파일로 보내기' });
    const x = h('button', { class: 'close', type: 'button', 'aria-label': '닫기', text: '×', onclick: closeMake });
    const cardEl = h('div', { class: 'modal-card mcgf-card' }, x,
      h('div', { class: 'mcgf-top' }, thumb, h('div', null, h('h3', { id: 'mcgfT', text: '🎁 긁어서 여는 선물' }),
        h('p', { text: '받는 사람이 카드를 긁어야 네컷이 드러나요. 짧은 메모도 함께 보낼 수 있어요.' }))),
      h('label', { class: 'mcgf-lbl', for: 'mcgfFrom', text: '보내는 사람' }), from,
      h('label', { class: 'mcgf-lbl', for: 'mcgfNote', text: '메모 (80자까지)' }), note,
      h('span', { class: 'mcgf-lbl', text: '카드 무늬' }), chips,
      h('div', { class: 'mcgf-acts' }, linkBtn, fileBtn),
      h('p', { class: 'mcgf-st', text: online ? '링크는 30일 동안 열려요. 링크를 가진 사람은 누구나 사진을 볼 수 있어요.' : '선물 링크는 서버가 준비되면 만들 수 있어요. 지금은 파일로 보낼 수 있어요. 받는 사람이 파일을 열면 브라우저에서 바로 긁을 수 있어요.' }),
      st, out);
    const el = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mcgfT' }, cardEl);
    el.addEventListener('click', (e) => { if (e.target === el) closeMake(); });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closeMake(); }
      else if (e.key === 'Tab') {
        const f = [...el.querySelectorAll('button,input,textarea')].filter((b) => !b.disabled && !b.hidden);
        const k = f.indexOf(document.activeElement);
        if (e.shiftKey ? k <= 0 : k === f.length - 1) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
      }
    });
    modal = { el, last };
    document.body.appendChild(el);
    setTimeout(() => { try { from.focus(); } catch (e) { /* ignore */ } }, 30);
    const meta = () => { prefs.from = clean(from.value, 16); savePrefs(); return { from: prefs.from, note: clean(note.value, 80), cover: prefs.cover }; };
    let made = null;
    const smallJpeg = async (cap) => made && made.cap === cap ? made : (made = Object.assign({ cap }, await jpegUnder(src, cap === 'file' ? 900 : MAX_KB, cap === 'file' ? 1400 : 1600)));
    if (linkBtn) linkBtn.addEventListener('click', async () => {
      linkBtn.disabled = fileBtn.disabled = true; st.className = 'mcgf-st'; st.textContent = '올리는 중이에요…'; out.textContent = '';
      try {
        const j = await smallJpeg('link');
        if (!j || !j.blob) throw new GiftError('too_large');
        const m = meta();
        const q = '?cover=' + encodeURIComponent(m.cover) + (m.note ? '&note=' + encodeURIComponent(m.note) : '') + (m.from ? '&from=' + encodeURIComponent(m.from) : '');
        const r = await post('gift-create', null, { auth: true, blob: j.blob, query: q });
        if (!ID_RE.test(r.giftId || '')) throw new GiftError('server');
        st.textContent = (r.expiresAt ? dateKo(r.expiresAt) + '까지 열 수 있어요.' : '');
        out.appendChild(linkBox(linkOf(r.giftId), m.from));
        listDirty = true;
      } catch (e) { st.className = 'mcgf-st err'; st.textContent = errText(e); }
      finally { linkBtn.disabled = fileBtn.disabled = false; }
    });
    fileBtn.addEventListener('click', async () => {
      fileBtn.disabled = true; if (linkBtn) linkBtn.disabled = true; st.className = 'mcgf-st'; st.textContent = '파일을 만드는 중이에요…';
      try {
        const j = await smallJpeg('file');
        if (!j || !j.blob) throw new GiftError('too_large');
        const file = await htmlFile(j.blob, Object.assign(meta(), { w: j.w, h: j.h }));
        if (!file) throw new GiftError('server');
        const okSave = await MC.saveBlob(file, 'momentcut-선물.html');
        st.textContent = okSave ? '파일을 만들었어요. 메신저나 메일로 보내면, 받는 사람이 열어서 긁을 수 있어요.' : '';
      } catch (e) { st.className = 'mcgf-st err'; st.textContent = e && e.code === 'too_large' ? '사진이 너무 커서 파일을 만들지 못했어요.' : '파일을 만들지 못했어요.'; }
      finally { fileBtn.disabled = false; if (linkBtn) linkBtn.disabled = false; }
    });
  }
  function linkBox(url, from) {
    const qr = h('canvas', { width: '240', height: '240', role: 'img', 'aria-label': '선물 링크 QR 코드' });
    try { MC.drawQR(url, qr); } catch (e) { /* ignore */ }
    const text = (from ? from + '님이 ' : '') + '네컷 선물을 보냈어요. 긁어서 열어 보세요 🎁';
    return h('div', { class: 'mcgf-qr' }, qr, h('div', { style: 'flex:1 1 180px;min-width:0' },
      h('div', { class: 'mcgf-link', text: url }),
      h('div', { class: 'mcgf-row', style: 'justify-content:flex-start' },
        navigator.share ? h('button', { class: 'primary', type: 'button', text: '공유하기', onclick: async () => { try { await navigator.share({ title: 'Moment Cut 선물', text, url }); } catch (e) { if (!e || e.name !== 'AbortError') copy(url); } } }) : null,
        h('button', { class: 'secondary', type: 'button', text: '링크 복사', onclick: () => copy(url) }))));
  }
  async function copy(url) {
    try { await navigator.clipboard.writeText(url); toast('링크를 복사했어요'); }
    catch (e) { try { window.prompt('링크를 복사해 주세요', url); } catch (x) { toast('링크를 복사하지 못했어요'); } }
  }

  /* ---------------- receiver page (?gift=<id>) ---------------- */
  const G = { id: '', url: '', blob: null, sc: null };
  function giftScreen() {
    let sec = $('#s-gift');
    if (sec) return sec;
    sec = h('section', { class: 'screen', id: 's-gift', 'aria-labelledby': 'mcgfPT' }, h('div', { class: 'mcgf', id: 'mcgfBody' }));
    ($('main') || document.body).appendChild(sec);
    return sec;
  }
  function brand() {
    const d = h('div', { class: 'recv-brand', 'aria-hidden': 'true' });
    d.innerHTML = '<svg class="mc-mark" aria-hidden="true" focusable="false"><use href="#mcMark"/></svg><span class="wm"><i>Moment</i><b>Cut</b></span>';
    return d;
  }
  function leaveGift() {
    if (G.sc) { try { G.sc.destroy(); } catch (e) { /* ignore */ } G.sc = null; }
    if (G.url) { try { URL.revokeObjectURL(G.url); } catch (e) { /* ignore */ } G.url = ''; }
    document.body.classList.remove('mcgf-guest');
    try { const q = new URLSearchParams(location.search); if (q.has('gift')) { q.delete('gift'); const s = q.toString(); history.replaceState(history.state, '', location.pathname + (s ? '?' + s : '') + location.hash); } } catch (e) { /* ignore */ }
  }
  async function openGift(id) {
    injectCSS();
    document.body.classList.add('mcgf-guest');
    const sec = giftScreen(), box = $('#mcgfBody', sec);
    G.id = id;
    box.textContent = '';
    const title = h('h2', { id: 'mcgfPT', tabindex: '-1', text: '선물을 여는 중이에요…' });
    const sub = h('p', { class: 'mcgf-sub', role: 'status' });
    const make = h('button', { class: 'secondary', type: 'button', text: '📸 나도 네컷 만들기', onclick: () => { leaveGift(); try { if (MC.shell && MC.shell.go) MC.shell.go('shoot'); else MC.goEditionPicker(); } catch (e) { location.href = publicBase(); } } });
    box.append(brand(), title, sub);
    try { MC.show('s-gift'); } catch (e) { sec.classList.add('active'); }
    const fail = (t, s) => { title.textContent = t; sub.textContent = s || ''; box.append(h('div', { class: 'mcgf-row' }, make)); try { title.focus({ preventScroll: true }); } catch (e) { /* ignore */ } };
    const b = B();
    if (!b) { fail('선물을 열 수 없어요', '이 주소에서는 아직 선물 링크를 쓸 수 없어요. 보낸 분께 사진을 받아 주세요.'); return; }
    if (!ID_RE.test(id)) { fail('선물을 찾지 못했어요', '링크 주소가 올바르지 않아요.'); return; }
    let data;
    try { data = await post('gift-view', { giftId: id }); }
    catch (e) { fail(e.code === 'not_found' ? '선물을 찾지 못했어요' : '선물을 불러오지 못했어요', e.code === 'not_found' ? '기간이 지났거나 보낸 분이 지웠을 수 있어요.' : errText(e)); return; }
    let blob = null;
    try { const r = await fetch(b.apiBase + '/gift/' + id + '.jpg'); if (!r.ok) throw new Error(String(r.status)); blob = await r.blob(); }
    catch (e) { fail('선물을 불러오지 못했어요', '인터넷 연결을 확인하고 다시 열어 주세요.'); return; }
    if (G.id !== id) return;
    const gf = data.gift || {};
    G.blob = blob; G.url = URL.createObjectURL(blob);
    const from = clean(gf.from, 16);
    title.textContent = '선물이 도착했어요 🎁';
    sub.textContent = from ? from + '님이 보낸 네컷이에요' : '누군가 네컷을 보냈어요';
    try { document.title = (from ? from + '님의 선물' : '네컷 선물') + ' · Moment Cut'; } catch (e) { /* ignore */ }
    const cardBox = h('div');
    const hint = h('p', { class: 'mcgf-hint', text: '손가락이나 마우스로 카드를 문질러 주세요.' });
    const all = h('button', { class: 'secondary', type: 'button', text: '한 번에 열기' });
    const snd = h('button', { class: 'secondary', type: 'button', 'aria-pressed': prefs.sound ? 'true' : 'false', text: prefs.sound ? '🔔 소리 켬' : '🔕 소리 끔' });
    const after = h('div', { hidden: true });
    box.append(cardBox, hint, h('div', { class: 'mcgf-row' }, all, snd), after,
      h('p', { class: 'mcgf-fine', text: (gf.expiresAt ? dateKo(gf.expiresAt) + '까지 열 수 있어요. ' : '') + 'Moment Cut으로 만든 선물이에요.' }));
    const opts = { title: tt('긁어서 열어 보세요'), src: G.url, w: gf.w || 600, h: gf.h || 1800, cover: gf.cover || 'gold', reduced: reduceMotion(), sound: prefs.sound,
      onReveal: () => {
        hint.hidden = true; all.hidden = true; snd.hidden = true; after.hidden = false;
        after.append(gf.note ? h('div', { class: 'mcgf-note' }, gf.note, from ? h('small', { text: '— ' + from }) : null) : null,
          h('div', { class: 'mcgf-row' },
            h('button', { class: 'primary', type: 'button', text: '💾 사진 저장', onclick: async () => { if (await MC.saveBlob(G.blob, 'momentcut-gift.jpg')) toast(MC.IS_TOUCH ? '공유 창에서 이미지 저장을 누르면 사진첩에 들어가요' : '사진을 저장했어요'); } }),
            make));
        post('gift-view', { giftId: id, opened: true }).catch(() => {});
      } };
    G.sc = mountScratch(cardBox, opts);
    all.addEventListener('click', () => G.sc && G.sc.reveal());
    snd.addEventListener('click', () => { prefs.sound = !prefs.sound; savePrefs(); opts.sound = prefs.sound; snd.setAttribute('aria-pressed', prefs.sound ? 'true' : 'false'); snd.textContent = prefs.sound ? '🔔 소리 켬' : '🔕 소리 끔'; });
    try { title.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }
  // Keep the shop music quiet on the gift page (see js/message.js). Scratching uses pointermove, which the core doesn't
  // listen to; pointerdown/keydown stop here while the page is open.
  const quiet = (e) => { if (document.body && document.body.classList.contains('mcgf-guest') && onScreen('s-gift')) e.stopImmediatePropagation(); };
  addEventListener('pointerdown', quiet, true);
  addEventListener('keydown', quiet, true);

  /* ---------------- 설정 > 선물 링크 ---------------- */
  const S = { node: null, list: null, st: null };
  let listDirty = true, listAt = 0, listBusy = false;
  function buildSettings() {
    if (!MC.shell || typeof MC.shell.addSettingsSection !== 'function' || S.node) return;
    S.st = h('p', { class: 'mcgf-st', role: 'status' });
    S.list = h('ul', { class: 'mcgf-list' });
    S.node = h('div', null, h('p', { text: '네컷을 저장한 뒤 편집 화면의 🎁 선물 링크로 만들어요. 받는 사람이 카드를 긁으면 사진이 드러나요.' }), S.st, S.list);
    try { MC.shell.addSettingsSection('선물 링크', S.node, { group: 'photo', icon: 'message', order: 14 }); } catch (e) { S.node = null; }
  }
  async function loadList(force) {
    if (!S.node || listBusy) return;
    if (!B()) { S.st.textContent = '선물 링크는 서버가 준비되면 쓸 수 있어요. 지금은 편집 화면에서 파일로 보낼 수 있어요.'; S.list.textContent = ''; return; }
    if (!force && !listDirty && Date.now() - listAt < 60000) return;
    listBusy = true;
    try {
      const r = await post('gift-mine', {}, { auth: true });
      listDirty = false; listAt = Date.now();
      S.list.textContent = '';
      const gs = r.gifts || [];
      S.st.textContent = gs.length ? '' : '아직 만든 선물 링크가 없어요.';
      gs.forEach((g) => {
        const url = linkOf(g.id);
        S.list.appendChild(h('li', null, h('span', null, h('b', { text: g.note || '메모 없는 선물' }), document.createElement('br'),
          `${dateKo(g.createdAt)} · ${g.opened ? '열어 봤어요 ✓' : '아직 안 열었어요'} · ${dateKo(g.expiresAt)}까지`),
        h('button', { class: 'secondary', type: 'button', text: '링크 복사', onclick: () => copy(url) }),
        h('button', { class: 'secondary', type: 'button', text: '지우기', onclick: async () => {
          if (!window.confirm('이 선물 링크를 지울까요? 받은 사람도 더 이상 열 수 없어요.')) return;
          try { await post('gift-delete', { giftId: g.id }, { auth: true }); toast('지웠어요'); listDirty = true; loadList(true); } catch (e) { toast(errText(e)); }
        } })));
      });
    } catch (e) { S.st.textContent = e && (e.code === 'network' || e.code === 'timeout') ? '서버에 연결하지 못했어요.' : '불러오지 못했어요.'; }
    listBusy = false;
  }

  /* ---------------- wiring ---------------- */
  MC.hooks.route.push((q) => {
    const id = q.get('gift');
    if (id == null) return false;
    openGift(String(id));
    return true;
  });
  MC.hooks.onShow.push((id) => {
    if (id !== 's-gift' && document.body.classList.contains('mcgf-guest')) leaveGift();
    if (id === 's-edit') renderSlot();
    if (id === 's-settings') loadList(false);
    if (modal && id !== 's-edit') closeMake();
  });
  MC.hooks.onEditor.push(() => { injectCSS(); renderSlot(); });
  MC.onReady(() => {
    injectCSS(); renderSlot(); buildSettings();
    try { if (MC.ambience && MC.ambience.screen) MC.ambience.screen('s-gift', 'reset'); } catch (e) { /* ignore */ }
  });

  MC.gift = {
    open: openMake, openGift, isConfigured: () => !!B(), mountScratch, htmlFile,
    _t: { jpegUnder, errText, linkOf, publicBase, prefs, G, closeMake, loadList, get modal() { return modal; } }
  };
})();

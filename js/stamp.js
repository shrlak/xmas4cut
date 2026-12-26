/* Moment Cut — 날짜·날씨 도장 (date / place / weather stamp).
 *
 * When switched on, a small round postmark is stamped on the finished 4-cut (MC.hooks.compose, only on #out and on
 * offscreen export canvases; never in the frame generator or on guest routes) in a free corner: the date, the city
 * and the weather (glyph + °C). Off by default.
 *
 * Where the city and weather come from:
 *   · 직접 입력 — the city is typed and the weather picked; nothing is sent anywhere.
 *   · 내 위치로 — only after the switch is on and the user taps "위치로 가져오기": the browser asks for location,
 *     the position is rounded to 2 decimals (≈1 km) and sent
 *       – to MET Norway Locationforecast 2.0 (api.met.no; data CC BY 4.0 / NLOD 2.0, "Based on data from MET Norway")
 *         for the current temperature and sky, and
 *       – to BigDataCloud's free client-side reverse geocoding (api.bigdatacloud.net/data/reverse-geocode-client; its
 *         fair-use policy allows it only for the calling device's own current position, called from that device)
 *         for the city name in Korean.
 *     Nothing else is sent, the position itself is not stored; the result (city, weather, temperature) is cached in
 *     sessionStorage for this visit.
 *   Open-Meteo is supported as a second weather source only when window.MC_CONFIG.STAMP_WEATHER lists 'openmeteo':
 *   its free API is for non-commercial use only (open-meteo.com/en/terms).
 *
 * Prefs: localStorage['momentcut:stamp:v1'] = {on, mode:'auto'|'manual', city, wx, temp, pos:'auto'|'br'|'bl'|'photo', show:{date,city,wx}}
 * Public: MC.stamp2 = { on(), setOn(v), prefs(), set(patch), refresh() → Promise, data(), draw(ctx, L, cfg), open(), _t }
 */
(() => {
  'use strict';
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const KEY = 'momentcut:stamp:v1', SKEY = 'momentcut:stamp:wx';
  const $ = (s, r) => (r || document).querySelector(s);
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* ignore */ } };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const query = (() => { try { return new URLSearchParams(location.search); } catch (e) { return new URLSearchParams(''); } })();
  const GUEST = query.has('get') || query.has('join') || query.has('album') || query.has('msg');
  function el(tag, props, kids) {
    const e = document.createElement(tag);
    for (const k in (props || {})) {
      const v = props[k];
      if (k === 'text') e.textContent = v; else if (k === 'class') e.className = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, ''); else if (v !== false && v != null) e.setAttribute(k, v);
    }
    (kids || []).forEach((c) => c != null && e.append(c));
    return e;
  }

  const WX = [
    { id: 'clear', name: '맑음' }, { id: 'partly', name: '구름 조금' }, { id: 'cloudy', name: '흐림' }, { id: 'rain', name: '비' },
    { id: 'snow', name: '눈' }, { id: 'fog', name: '안개' }, { id: 'thunder', name: '천둥' }
  ];
  const WX_IDS = WX.map((w) => w.id);
  const POS = [{ id: 'auto', name: '자동' }, { id: 'bl', name: '왼쪽 아래' }, { id: 'br', name: '오른쪽 아래' }, { id: 'photo', name: '사진 위' }];
  const DEF = { on: false, mode: 'manual', city: '', wx: '', temp: '', pos: 'auto', show: { date: true, city: true, wx: true } };

  function load() {
    try {
      const p = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (p && typeof p === 'object') {
        return {
          on: p.on === true, mode: p.mode === 'auto' ? 'auto' : 'manual',
          city: typeof p.city === 'string' ? p.city.replace(/[\x00-\x1f<>]/g, '').slice(0, 20) : '',
          wx: WX_IDS.includes(p.wx) ? p.wx : '', temp: Number.isFinite(+p.temp) && p.temp !== '' && p.temp !== null ? String(Math.round(clamp(+p.temp, -60, 60))) : '',
          pos: POS.some((x) => x.id === p.pos) ? p.pos : 'auto',
          show: { date: !(p.show && p.show.date === false), city: !(p.show && p.show.city === false), wx: !(p.show && p.show.wx === false) }
        };
      }
    } catch (e) { /* ignore */ }
    return JSON.parse(JSON.stringify(DEF));
  }
  let P = load();
  function save() { try { localStorage.setItem(KEY, JSON.stringify(P)); } catch (e) { /* ignore */ } }
  function loadAuto() { try { const a = JSON.parse(sessionStorage.getItem(SKEY) || 'null'); return a && typeof a === 'object' ? a : null; } catch (e) { return null; } }
  let AUTO = loadAuto();   // {city, wx, temp, at, src}
  function saveAuto() { try { sessionStorage.setItem(SKEY, JSON.stringify(AUTO)); } catch (e) { /* ignore */ } }

  /* ---------------- data ---------------- */
  function dateStr(d) { d = d || new Date(); return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`; }
  function data() {
    const src = P.mode === 'auto' ? (AUTO || {}) : { city: P.city, wx: P.wx, temp: P.temp };
    const t = src.temp !== '' && src.temp != null && Number.isFinite(+src.temp) ? Math.round(+src.temp) : null;
    return {
      date: P.show.date ? dateStr() : '',
      city: P.show.city ? String(src.city || '').slice(0, 20) : '',
      wx: P.show.wx && WX_IDS.includes(src.wx) ? src.wx : '',
      temp: P.show.wx ? t : null
    };
  }

  // MET Norway symbol_code → our sky ids (https://api.met.no/weatherapi/weathericon/2.0/documentation)
  function fromMet(code) {
    const c = String(code || '').replace(/_(day|night|polartwilight)$/, '');
    if (!c) return '';
    if (c.includes('thunder')) return 'thunder';
    if (c.includes('snow') || c.includes('sleet')) return 'snow';
    if (c.includes('rain') || c.includes('drizzle')) return 'rain';
    if (c === 'fog') return 'fog';
    if (c === 'cloudy') return 'cloudy';
    if (c === 'partlycloudy' || c === 'fair') return 'partly';
    if (c === 'clearsky') return 'clear';
    return 'cloudy';
  }
  // WMO weather interpretation codes (Open-Meteo)
  function fromWmo(n) {
    n = +n;
    if (n === 0) return 'clear'; if (n <= 2) return 'partly'; if (n === 3) return 'cloudy'; if (n === 45 || n === 48) return 'fog';
    if (n >= 95) return 'thunder'; if ((n >= 71 && n <= 77) || n === 85 || n === 86) return 'snow';
    if ((n >= 51 && n <= 67) || (n >= 80 && n <= 82)) return 'rain';
    return 'cloudy';
  }
  const r2 = (v) => Math.round(v * 100) / 100;
  function providers() {
    let list = ['met'];
    try { const c = window.MC_CONFIG && window.MC_CONFIG.STAMP_WEATHER; if (Array.isArray(c) && c.length) list = c.filter((x) => x === 'met' || x === 'openmeteo'); } catch (e) { /* ignore */ }
    return list.length ? list : ['met'];
  }
  async function getJSON(url, ms) {
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = setTimeout(() => { try { ctl && ctl.abort(); } catch (e) { /* ignore */ } }, ms || 9000);
    try {
      const r = await fetch(url, { signal: ctl ? ctl.signal : undefined, credentials: 'omit', referrerPolicy: 'origin' });   // simple GET, no custom headers
      if (!r.ok) throw new Error('http ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  async function weatherAt(lat, lon) {
    for (const p of providers()) {
      try {
        if (p === 'met') {
          const j = await getJSON(`https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat}&lon=${lon}`);
          const ts = j && j.properties && j.properties.timeseries && j.properties.timeseries[0];
          if (!ts) continue;
          const d = ts.data || {}, sym = (d.next_1_hours && d.next_1_hours.summary && d.next_1_hours.summary.symbol_code) || (d.next_6_hours && d.next_6_hours.summary && d.next_6_hours.summary.symbol_code);
          const temp = d.instant && d.instant.details && d.instant.details.air_temperature;
          return { wx: fromMet(sym), temp: Number.isFinite(temp) ? Math.round(temp) : null, src: 'met' };
        }
        if (p === 'openmeteo') {
          const j = await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code`);
          const c = j && j.current; if (!c) continue;
          return { wx: fromWmo(c.weather_code), temp: Number.isFinite(c.temperature_2m) ? Math.round(c.temperature_2m) : null, src: 'openmeteo' };
        }
      } catch (e) { console.warn('[stamp] weather', p, e); }
    }
    return null;
  }
  async function cityAt(lat, lon) {
    try {
      const j = await getJSON(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=ko`);
      const c = (j && (j.city || j.locality || j.principalSubdivision)) || '';
      return String(c).replace(/[\x00-\x1f<>]/g, '').slice(0, 20);
    } catch (e) { console.warn('[stamp] city', e); return ''; }
  }
  function position() {
    return new Promise((res, rej) => {
      if (!navigator.geolocation) { rej(Object.assign(new Error('nogeo'), { code: -1 })); return; }
      navigator.geolocation.getCurrentPosition(res, rej, { enableHighAccuracy: false, timeout: 12000, maximumAge: 10 * 60 * 1000 });
    });
  }
  let busy = null;
  /** Ask for the location (user gesture), then fetch city + weather. */
  function refresh() {
    if (busy) return busy;
    busy = (async () => {
      setStatus('위치를 확인하는 중이에요…');
      let pos;
      try { pos = await position(); }
      catch (e) {
        setStatus(e && e.code === 1 ? '위치 권한이 꺼져 있어요. 직접 입력으로 바꾸거나, 브라우저 설정에서 위치를 허용해 주세요.' : '위치를 찾지 못했어요. 직접 입력해 주세요.', true);
        return false;
      }
      const lat = r2(pos.coords.latitude), lon = r2(pos.coords.longitude);
      setStatus('날씨와 도시를 가져오는 중이에요…');
      const [w, city] = await Promise.all([weatherAt(lat, lon), cityAt(lat, lon)]);
      if (!w && !city) { setStatus('날씨를 가져오지 못했어요. 잠시 뒤 다시 하거나 직접 입력해 주세요.', true); return false; }
      AUTO = { city: city || '', wx: w ? w.wx : '', temp: w && w.temp != null ? w.temp : null, at: Date.now(), src: w ? w.src : '' };
      saveAuto();
      setStatus(statusText());
      rerender();
      return true;
    })().finally(() => { busy = null; });
    return busy;
  }
  function statusText() {
    if (P.mode !== 'auto') return '';
    if (!AUTO) return '아직 가져오지 않았어요.';
    const w = WX.find((x) => x.id === AUTO.wx);
    const parts = [AUTO.city, w && w.name, AUTO.temp != null ? AUTO.temp + '°C' : ''].filter(Boolean);
    const t = new Date(AUTO.at || Date.now());
    return `${parts.join(' · ') || '정보 없음'} (${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}에 가져왔어요)`;
  }

  /* ---------------- drawing ---------------- */
  function hexRgb(h) { const m = /^#?([0-9a-f]{6})$/i.exec(String(h || '')); if (!m) return null; const n = parseInt(m[1], 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
  function lum(h) { const c = hexRgb(h); return c ? (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255 : 0.5; }
  function inkFor(cfg) {
    // the title colour reads as "ink"; when it is too light for the paper behind the footer, fall back to the text colour
    const t = cfg && cfg.titleColor, x = cfg && cfg.textColor;
    return hexRgb(t) ? t : hexRgb(x) ? x : '#b3263a';
  }
  function glyph(x, id, cx, cy, s) {
    x.save(); x.translate(cx, cy); x.lineCap = 'round'; x.lineJoin = 'round'; x.lineWidth = s * 0.11;
    const cloud = (ox, oy, k) => {
      x.beginPath();
      x.arc(ox - s * 0.22 * k, oy + s * 0.05 * k, s * 0.2 * k, Math.PI * 0.5, Math.PI * 1.5);
      x.arc(ox, oy - s * 0.1 * k, s * 0.27 * k, Math.PI * 1.1, Math.PI * 1.95);
      x.arc(ox + s * 0.25 * k, oy + s * 0.05 * k, s * 0.2 * k, Math.PI * 1.5, Math.PI * 0.5);
      x.closePath(); x.stroke();
    };
    const sun = (ox, oy, r) => {
      x.beginPath(); x.arc(ox, oy, r, 0, 7); x.stroke();
      for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; x.beginPath(); x.moveTo(ox + Math.cos(a) * r * 1.45, oy + Math.sin(a) * r * 1.45); x.lineTo(ox + Math.cos(a) * r * 1.9, oy + Math.sin(a) * r * 1.9); x.stroke(); }
    };
    if (id === 'clear') sun(0, 0, s * 0.22);
    else if (id === 'partly') { sun(-s * 0.14, -s * 0.12, s * 0.15); cloud(s * 0.06, s * 0.1, 0.85); }
    else if (id === 'cloudy') cloud(0, 0, 1.05);
    else if (id === 'rain') { cloud(0, -s * 0.12, 0.9); for (let i = -1; i <= 1; i++) { x.beginPath(); x.moveTo(i * s * 0.18, s * 0.18); x.lineTo(i * s * 0.18 - s * 0.06, s * 0.36); x.stroke(); } }
    else if (id === 'snow') { cloud(0, -s * 0.12, 0.9); for (let i = -1; i <= 1; i++) { x.beginPath(); x.arc(i * s * 0.18, s * 0.28, s * 0.045, 0, 7); x.fill(); } }
    else if (id === 'fog') { for (let i = 0; i < 3; i++) { x.beginPath(); x.moveTo(-s * 0.32 + (i % 2) * s * 0.06, -s * 0.16 + i * s * 0.16); x.lineTo(s * 0.32 - ((i + 1) % 2) * s * 0.06, -s * 0.16 + i * s * 0.16); x.stroke(); } }
    else if (id === 'thunder') { cloud(0, -s * 0.14, 0.9); x.beginPath(); x.moveTo(s * 0.04, s * 0.06); x.lineTo(-s * 0.08, s * 0.24); x.lineTo(s * 0.04, s * 0.24); x.lineTo(-s * 0.06, s * 0.42); x.stroke(); }
    x.restore();
  }
  function arcText(x, text, r, center, inside) {
    // characters laid around the circle, centred on angle `center` (radians); `inside` = bottom arc read left→right
    const chars = Array.from(text); if (!chars.length) return;
    const ws = chars.map((c) => x.measureText(c).width), tot = ws.reduce((a, b) => a + b, 0) + (chars.length - 1) * r * 0.02;
    let a = center - (inside ? -1 : 1) * tot / r / 2;
    chars.forEach((c, i) => {
      const w = ws[i], mid = a + (inside ? -1 : 1) * w / 2 / r;
      x.save(); x.rotate(mid); x.translate(0, -r); if (inside) x.rotate(Math.PI);
      x.fillText(c, 0, 0); x.restore();
      a += (inside ? -1 : 1) * (w + r * 0.02) / r;
    });
  }
  const cacheC = new Map();
  function stampCanvas(D, px, ink) {
    const key = [px, ink, D.date, D.city, D.wx, D.temp].join('|');
    if (cacheC.has(key)) return cacheC.get(key);
    const c = document.createElement('canvas'); c.width = c.height = Math.max(16, Math.round(px));
    const x = c.getContext('2d'), S = c.width, R = S / 2;
    x.translate(R, R);
    x.strokeStyle = ink; x.fillStyle = ink;
    x.lineWidth = S * 0.035; x.beginPath(); x.arc(0, 0, R * 0.93, 0, 7); x.stroke();
    x.lineWidth = S * 0.014; x.beginPath(); x.arc(0, 0, R * 0.71, 0, 7); x.stroke();
    x.textAlign = 'center'; x.textBaseline = 'middle';
    const font = (sz, w) => `${w || 600} ${Math.round(sz)}px 'IBM Plex Sans KR', 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif`;
    // top arc: city (or the brand), bottom arc: MOMENT CUT
    const top = D.city || 'MOMENT CUT';
    let fs = S * 0.115; x.font = font(fs, 700);
    while (x.measureText(top).width > R * 2.2 && fs > S * 0.07) { fs *= 0.92; x.font = font(fs, 700); }
    arcText(x, top, R * 0.82, 0, false);
    x.font = font(S * 0.075, 600);
    arcText(x, D.city ? 'MOMENT CUT' : '· · ·', R * 0.82, Math.PI, true);
    // centre: date, then sky + temperature
    const hasWx = D.wx || D.temp != null;
    if (D.date) {
      x.font = font(S * 0.12, 700);
      x.fillText(D.date, 0, hasWx ? -S * 0.1 : 0);
    }
    if (hasWx) {
      const ty = D.date ? S * 0.12 : 0;
      const tt = D.temp != null ? `${D.temp}°` : '';
      x.font = font(S * 0.13, 700);
      const tw = tt ? x.measureText(tt).width : 0, gs = S * 0.2, gap = tt && D.wx ? S * 0.03 : 0;
      const w = (D.wx ? gs : 0) + gap + tw, x0 = -w / 2;
      if (D.wx) glyph(x, D.wx, x0 + gs / 2, ty, gs);
      if (tt) { x.textAlign = 'left'; x.fillText(tt, x0 + (D.wx ? gs : 0) + gap, ty + S * 0.005); }
    }
    // ink texture: tiny gaps where the stamp didn't press
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalCompositeOperation = 'destination-out';
    let seed = 0; for (const ch of key) seed = (seed * 31 + ch.charCodeAt(0)) | 0;
    const rnd = () => { seed = (seed * 1103515245 + 12345) | 0; return ((seed >>> 16) & 0x7fff) / 0x7fff; };
    for (let i = 0; i < S * 1.4; i++) { x.globalAlpha = 0.25 + rnd() * 0.5; x.beginPath(); x.arc(rnd() * S, rnd() * S, S * (0.003 + rnd() * 0.01), 0, 7); x.fill(); }
    x.globalAlpha = 1; x.globalCompositeOperation = 'source-over';
    if (cacheC.size > 12) cacheC.delete(cacheC.keys().next().value);
    cacheC.set(key, c);
    return c;
  }
  function msgCorner() {
    try { const a = MC.message && MC.message.attached && MC.message.attached(); if (a && a.status === 'uploaded') { const p = JSON.parse(localStorage.getItem('momentcut:message') || 'null'); return p && p.pos === 'left' ? 'bl' : 'br'; } } catch (e) { /* ignore */ }
    return '';
  }
  function placeFor(L, cfg) {
    const f = L.footer, k = L.k || 1, side = (L.W - L.W * 0.62) / 2;
    const d = Math.max(40 * k, Math.min(f.h * 0.8, side * 0.8, 110 * k));
    let pos = P.pos;
    if (pos === 'auto') {
      const taken = new Set([cfg && cfg.logo && cfg.logo.pos, msgCorner()].filter(Boolean));
      pos = !taken.has('br') ? 'br' : !taken.has('bl') ? 'bl' : 'photo';
    }
    if (pos === 'photo') {   // over the top-right corner of the first photo, like a postmark
      const s = L.slots[0], dp = Math.min(130 * k, s.w * 0.3);
      return { x: s.x + s.w - dp * 0.62, y: s.y + dp * 0.38, d: dp, rot: -0.2 };
    }
    const cx = pos === 'bl' ? Math.min(side / 2, d / 2 + 16 * k) : L.W - Math.min(side / 2, d / 2 + 16 * k);
    return { x: cx, y: f.y + f.h / 2 - 2 * k, d, rot: pos === 'bl' ? -0.16 : 0.14 };
  }
  function draw(ctx, L, cfg, scale) {
    const D = data();
    if (!D.date && !D.city && !D.wx && D.temp == null) return;
    const p = placeFor(L, cfg), sc = scale || 1;
    const ink = inkFor(cfg);
    const img = stampCanvas(D, p.d * sc, ink);
    ctx.save();
    ctx.translate(p.x, p.y); ctx.rotate(p.rot);
    ctx.globalAlpha = 0.86;
    ctx.drawImage(img, -p.d / 2, -p.d / 2, p.d, p.d);
    ctx.restore();
  }
  const eventOn = () => { try { return !!(MC.event && MC.event.isOn && MC.event.isOn()); } catch (e) { return false; } };
  MC.hooks.compose.push((ctx, L, cfg, o) => {
    if (!P.on || GUEST) return;
    if (document.body.classList.contains('mc-framegen')) return;
    const c = ctx.canvas;
    if (c && c.isConnected && c.id !== 'out') return;            // not on frame tiles / previews
    if (!MC.state || !MC.state.shots || !MC.state.shots.length) return;
    draw(ctx, L, cfg, (o && o.scale) || 1);
  });

  /* ---------------- UI ---------------- */
  const CSS = `
  .mcst-box{display:grid;gap:12px;text-align:left}
  .mcst-seg{display:flex;flex-wrap:wrap;gap:6px}
  .mcst-seg button{flex:1 1 0;min-width:84px;min-height:44px;border-radius:var(--mc-r-pill,999px);border:1px solid var(--mc-border,rgba(255,255,255,.12));background:var(--mc-surface,rgba(255,255,255,.055));color:var(--mc-text,#f7f3ec);font:inherit;cursor:pointer;padding:6px 10px}
  .mcst-seg button[aria-pressed="true"]{border-color:var(--mc-gold,#f2c14e);background:var(--mc-sel-bg,rgba(242,193,78,.14));color:var(--mc-gold-hi,#ffdf8c)}
  .mcst-seg button:focus-visible,.mcst-wx button:focus-visible{outline:2px solid var(--mc-focus,#f2c14e);outline-offset:2px}
  .mcst-wx{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}
  .mcst-wx button{min-height:44px;border-radius:var(--mc-r-sm,10px);border:1px solid var(--mc-border,rgba(255,255,255,.12));background:var(--mc-surface,rgba(255,255,255,.055));color:var(--mc-text,#f7f3ec);font:inherit;font-size:var(--mc-fs-sm,13px);cursor:pointer;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;padding:4px}
  .mcst-wx button[aria-pressed="true"]{border-color:var(--mc-gold,#f2c14e);background:var(--mc-sel-bg,rgba(242,193,78,.14))}
  .mcst-wx canvas{width:22px;height:22px}
  .mcst-in{display:flex;gap:8px;flex-wrap:wrap}
  .mcst-in label{display:flex;flex-direction:column;gap:4px;font-size:var(--mc-fs-sm,13px);color:var(--mc-muted,#b6bdd5);flex:1 1 140px}
  .mcst-in input{min-height:44px;border-radius:var(--mc-r-sm,10px);border:1px solid var(--mc-border-strong,rgba(255,255,255,.24));background:var(--mc-sunken,rgba(3,7,24,.42));color:var(--mc-text,#f7f3ec);font:inherit;padding:8px 12px}
  .mcst-st{font-size:var(--mc-fs-sm,13px);color:var(--mc-muted,#b6bdd5);min-height:1.3em}
  .mcst-st.err{color:var(--mc-danger,#ffb3bb)}
  .mcst-note{font-size:var(--mc-fs-xs,12px);color:var(--mc-faint,#949db9);line-height:1.55}
  .mcst-shows{display:flex;gap:14px;flex-wrap:wrap}
  .mcst-box [hidden]{display:none!important}
  .mcst-modal .modal-card{max-width:500px;text-align:left}
  .mcst-modal .modal-card h2{text-align:center}
  .mcst-prev{display:flex;justify-content:center}
  .mcst-prev canvas{width:120px;height:120px}`;
  const views = [];
  let lastStatus = { t: '', err: false };
  function setStatus(t, err) { lastStatus = { t, err: !!err }; views.forEach((v) => { v.st.textContent = t; v.st.classList.toggle('err', !!err); }); }
  function rerender() {
    views.forEach((v) => v.sync());
    try { if (MC.onScreen && MC.onScreen('s-edit')) MC.render(); } catch (e) { /* ignore */ }
  }
  function set(patch) {
    P = { ...P, ...patch, show: { ...P.show, ...(patch.show || {}) } };
    save(); cacheC.clear(); rerender();
  }
  function wxIcon(id) {
    const c = el('canvas', { width: 44, height: 44, 'aria-hidden': 'true' });
    const x = c.getContext && c.getContext('2d');
    if (x) { x.strokeStyle = '#f7f3ec'; x.fillStyle = '#f7f3ec'; glyph(x, id, 22, 22, 40); }
    return c;
  }
  function segment(items, cur, onPick, label) {
    const box = el('div', { class: 'mcst-seg', role: 'group', 'aria-label': label });
    const btns = items.map((it) => el('button', { type: 'button', 'data-v': it.id, 'aria-pressed': String(it.id === cur), text: it.name, onclick: () => onPick(it.id) }));
    btns.forEach((b) => box.appendChild(b));
    box.sync = (v) => btns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
    return box;
  }
  /** A full set of controls (used in 설정 and in the editor dialog). */
  function buildControls(withPreview) {
    const uid = Math.random().toString(36).slice(2, 7);
    const onChk = el('input', { type: 'checkbox', id: 'mcstOn' + uid });
    onChk.checked = P.on;
    onChk.addEventListener('change', () => { set({ on: onChk.checked }); toast(P.on ? '사진에 날짜 도장을 찍어요' : '도장을 껐어요'); });
    const modeSeg = segment([{ id: 'manual', name: '직접 입력' }, { id: 'auto', name: '내 위치로' }], P.mode, (v) => { set({ mode: v }); setStatus(statusText()); }, '도시와 날씨');
    const cityIn = el('input', { type: 'text', maxlength: '20', placeholder: '예: 서울', autocomplete: 'address-level2', value: P.city });
    cityIn.addEventListener('input', () => { P.city = cityIn.value.replace(/[\x00-\x1f<>]/g, '').slice(0, 20); save(); cacheC.clear(); rerender(); });
    const tempIn = el('input', { type: 'number', inputmode: 'numeric', min: '-60', max: '60', step: '1', placeholder: '예: 3', value: P.temp });
    tempIn.addEventListener('input', () => { const v = tempIn.value.trim(); P.temp = v === '' || !Number.isFinite(+v) ? '' : String(Math.round(clamp(+v, -60, 60))); save(); cacheC.clear(); rerender(); });
    const wxBox = el('div', { class: 'mcst-wx', role: 'group', 'aria-label': '날씨' });
    const wxBtns = [{ id: '', name: '없음' }].concat(WX).map((w) => el('button', { type: 'button', 'data-v': w.id, 'aria-pressed': String(P.wx === w.id), 'aria-label': '날씨 ' + w.name,
      onclick: () => set({ wx: w.id }) }, [w.id ? wxIcon(w.id) : el('span', { text: '—', 'aria-hidden': 'true' }), el('span', { text: w.name })]));
    wxBtns.forEach((b) => wxBox.appendChild(b));
    const manual = el('div', { class: 'mcst-box' }, [el('div', { class: 'mcst-in' }, [el('label', null, ['도시', cityIn]), el('label', null, ['기온 (°C, 선택)', tempIn])]), wxBox,
      el('div', { class: 'mcst-note', text: '직접 입력하면 아무 데도 보내지 않아요.' })]);
    const st = el('div', { class: 'mcst-st', 'aria-live': 'polite' });
    const getB = el('button', { type: 'button', class: 'secondary', text: '📍 위치로 가져오기', onclick: () => refresh() });
    const auto = el('div', { class: 'mcst-box' }, [getB, st,
      el('div', { class: 'mcst-note', text: '누르면 이 기기의 위치를 물어봐요. 위치는 약 1km 단위로 줄여서 날씨는 MET Norway(api.met.no)에, 도시 이름은 BigDataCloud에 보내요. 다른 곳에는 보내지 않고, 위치는 저장하지 않아요. 가져온 도시·날씨는 이번 방문 동안만 기억해요.' }),
      el('div', { class: 'mcst-note', text: '날씨 정보: Based on data from MET Norway (CC BY 4.0) · 도시 이름: BigDataCloud' })]);
    const show = (k, label) => {
      const i = el('input', { type: 'checkbox' }); i.checked = P.show[k];
      i.addEventListener('change', () => set({ show: { [k]: i.checked } }));
      return { lab: el('label', { class: 'check' }, [i, document.createTextNode(' ' + label)]), i, k };
    };
    const shows = [show('date', '날짜'), show('city', '도시'), show('wx', '날씨')];
    const posSeg = segment(POS, P.pos, (v) => set({ pos: v }), '도장 위치');
    const prev = withPreview ? el('canvas', { width: 240, height: 240, role: 'img', 'aria-label': '도장 미리 보기' }) : null;
    const body = el('div', { class: 'mcst-box' }, [
      el('label', { class: 'check' }, [onChk, document.createTextNode(' 사진에 날짜·날씨 도장 찍기')]),
      prev ? el('div', { class: 'mcst-prev' }, [prev]) : null,
      el('div', { class: 'small', text: '도시와 날씨' }), modeSeg, manual, auto,
      el('div', { class: 'small', text: '도장에 넣을 것' }), el('div', { class: 'mcst-shows' }, shows.map((s) => s.lab)),
      el('div', { class: 'small', text: '위치' }), posSeg
    ]);
    const v = {
      body, st,
      sync() {
        onChk.checked = P.on; modeSeg.sync(P.mode); posSeg.sync(P.pos);
        manual.hidden = P.mode !== 'manual'; auto.hidden = P.mode !== 'auto';
        if (document.activeElement !== cityIn) cityIn.value = P.city;
        if (document.activeElement !== tempIn) tempIn.value = P.temp;
        wxBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === P.wx)));
        shows.forEach((s) => { s.i.checked = P.show[s.k]; });
        if (P.mode === 'auto' && !busy) { st.textContent = lastStatus.t || statusText(); st.classList.toggle('err', lastStatus.err); }
        if (prev) {
          const x = prev.getContext('2d'); x.clearRect(0, 0, 240, 240);
          const D = data();
          if (D.date || D.city || D.wx || D.temp != null) {
            let ink = '#f2c14e'; try { ink = MC.state && MC.state.cfg ? inkFor(MC.state.cfg) : ink; } catch (e) { /* ignore */ }
            x.fillStyle = '#f7f1e6'; x.beginPath(); x.arc(120, 120, 118, 0, 7); x.fill();
            x.drawImage(stampCanvas(D, 220, ink), 10, 10, 220, 220);
          }
        }
      }
    };
    views.push(v); v.sync();
    return v;
  }

  let dlg = null;
  function open() {
    if (!dlg) {
      const m = el('div', { class: 'modal mcst-modal', hidden: true, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mcstT' });
      const card = el('div', { class: 'modal-card' });
      const v = buildControls(true);
      const close = () => { m.hidden = true; try { dlg.last && dlg.last.focus(); } catch (e) { /* ignore */ } };
      card.append(el('button', { class: 'close', type: 'button', 'aria-label': '닫기', text: '✕', onclick: close }),
        el('h2', { id: 'mcstT', text: '날짜·날씨 도장' }), v.body,
        el('div', { style: 'display:flex;justify-content:center;margin-top:14px' }, [el('button', { class: 'primary', type: 'button', text: '완료', onclick: close })]));
      m.append(card);
      m.addEventListener('click', (e) => { if (e.target === m) close(); });
      m.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
        if (e.key !== 'Tab') return;
        const f = Array.from(card.querySelectorAll('button,input')).filter((b) => !b.disabled && b.offsetParent !== null);
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      });
      document.body.appendChild(m);
      dlg = { m, card, v, close, last: null };
    }
    dlg.last = document.activeElement;
    dlg.v.sync();
    dlg.m.hidden = false;
    setTimeout(() => { const f = dlg.card.querySelector('input'); try { f && f.focus(); } catch (e) { /* ignore */ } }, 0);
  }

  MC.hooks.onShow.push((id) => { if (dlg && !dlg.m.hidden && id !== 's-edit') dlg.close(); });
  MC.onReady(() => {
    const st = el('style', { id: 'mcst-css' }); st.textContent = CSS; (document.head || document.body).appendChild(st);
    if (GUEST) return;
    try {
      if (MC.shell && typeof MC.shell.addSettingsSection === 'function') MC.shell.addSettingsSection('날짜·날씨 도장', buildControls(false).body, { group: 'photo', icon: '📍', order: 40 });
    } catch (e) { console.warn('[stamp] settings', e); }
    const o = { id: 'stamp', icon: '📍', title: '날짜·날씨 도장', desc: P.on ? '켜져 있어요 · 날짜, 도시, 날씨' : '그날 날짜, 도시, 날씨를 도장으로 찍어요', order: 40, onClick: open };
    if (MC.editorMore) MC.editorMore.add({ ...o, desc: () => (P.on ? '켜져 있어요 · 눌러서 바꿔요' : '그날 날짜, 도시, 날씨를 도장으로 찍어요') });
    else { const slot = $('#slotEdit'); if (slot) slot.appendChild(el('button', { class: 'secondary', type: 'button', text: '📍 날짜·날씨 도장', onclick: open })); }
  });

  MC.stamp2 = {
    on: () => P.on, setOn: (v) => set({ on: !!v }), prefs: () => JSON.parse(JSON.stringify(P)), set, refresh, data, draw, open,
    _t: { fromMet, fromWmo, placeFor, stampCanvas, dateStr, providers, weatherAt, cityAt, glyph, reload: () => { P = load(); AUTO = loadAuto(); }, setAuto: (a) => { AUTO = a; } }
  };
})();

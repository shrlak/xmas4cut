/* Moment Cut — 반려동물 모드 (pet mode).
 *
 * · Attention sounds: when the countdown reaches its last second (or when the manual "tap to shoot" prompt shows),
 *   a short sound plays so the pet looks at the camera. All sounds are synthesized here with WebAudio (originals):
 *   삑삑 (squeaky toy), 휘파람 (whistle), "이리 와" 차임 (three bell notes), 딸랑 (small bell), 쪽쪽 (kissing chirps),
 *   or 골고루 (a different one every shot, so the pet doesn't get used to it).
 * · Pet stickers drawn here (paw, bone, fish, yarn, dog, cat, paw heart) — added to MC.ART so they draw like the core's
 *   own stickers (also as pinned frame stickers), plus a "🐾 반려동물" sticker row in the editor.
 * · A pet frame pack (3 frames) that goes into 내 프레임 on request (MC._studio.addFrame).
 * Switch: 설정 > 촬영 > 반려동물 모드 (MC.shell.addShootOption) and 함께 > 더 즐기기 > 반려동물과 찍기.
 *
 * Prefs: localStorage['momentcut:pet:v1'] = {on, sound:'mix'|'squeak'|'whistle'|'chime'|'bell'|'kiss', vol 0.2..1}
 * Public: MC.pet = { on(), setOn(v), sound(id?), play(id?), addFrames() → number added, frames(), ART, open(), _t }
 */
(() => {
  'use strict';
  const tt = (s) => (window.MC && typeof window.MC.t === 'function' ? window.MC.t(s) : s);   // English UI (js/i18n.js)
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const KEY = 'momentcut:pet:v1';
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

  const SOUNDS = [
    { id: 'mix', name: '골고루' }, { id: 'squeak', name: '삑삑' }, { id: 'whistle', name: '휘파람' },
    { id: 'chime', name: '이리 와' }, { id: 'bell', name: '딸랑' }, { id: 'kiss', name: '쪽쪽' }
  ];
  const ROT = ['squeak', 'chime', 'whistle', 'kiss', 'bell'];
  function load() {
    try {
      const p = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (p && typeof p === 'object') return { on: p.on === true, sound: SOUNDS.some((s) => s.id === p.sound) ? p.sound : 'mix', vol: clamp(+p.vol || 0.8, 0.2, 1) };
    } catch (e) { /* ignore */ }
    return { on: false, sound: 'mix', vol: 0.8 };
  }
  let P = load();
  function save() { try { localStorage.setItem(KEY, JSON.stringify(P)); } catch (e) { /* ignore */ } }

  /* ---------------- sounds (WebAudio, synthesized) ---------------- */
  let AC = null;
  function ac() {
    try {
      if (!AC) { const C = window.AudioContext || window.webkitAudioContext; if (!C) return null; AC = new C(); }
      if (AC.state === 'suspended') AC.resume().catch(() => {});
      return AC;
    } catch (e) { return null; }
  }
  function env(a, g, t, peak, atk, dur) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + atk);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  }
  function tone(a, out, { type = 'sine', f0, f1, t, dur, peak, atk = 0.01, curve = 'exp' }) {
    const o = a.createOscillator(), g = a.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t);
    if (f1 && f1 !== f0) { if (curve === 'exp') o.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.9); else o.frequency.linearRampToValueAtTime(f1, t + dur * 0.9); }
    env(a, g, t, peak, atk, dur);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.05);
    return o;
  }
  const SYN = {
    squeak(a, out, t) {           // a squeaky toy: two quick rising chirps
      [0, 0.16].forEach((d) => { tone(a, out, { type: 'triangle', f0: 1600, f1: 2900, t: t + d, dur: 0.11, peak: 0.5, atk: 0.008 }); tone(a, out, { type: 'sine', f0: 3200, f1: 5600, t: t + d, dur: 0.1, peak: 0.12 }); });
      return 0.32;
    },
    whistle(a, out, t) {          // up, then a little down, with vibrato
      const o = a.createOscillator(), g = a.createGain(), lfo = a.createOscillator(), lg = a.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(1300, t); o.frequency.exponentialRampToValueAtTime(2500, t + 0.24); o.frequency.exponentialRampToValueAtTime(1700, t + 0.5);
      lfo.frequency.value = 7; lg.gain.value = 40; lfo.connect(lg); lg.connect(o.frequency);
      env(a, g, t, 0.45, 0.04, 0.55); o.connect(g); g.connect(out);
      o.start(t); lfo.start(t); o.stop(t + 0.6); lfo.stop(t + 0.6);
      return 0.6;
    },
    chime(a, out, t) {            // "이-리-와": three bell notes (E6, C6, G6)
      [[1318.5, 0], [1046.5, 0.2], [1568, 0.4]].forEach(([f, d]) => {
        tone(a, out, { f0: f, t: t + d, dur: 0.6, peak: 0.36, atk: 0.005 });
        tone(a, out, { f0: f * 2.01, t: t + d, dur: 0.35, peak: 0.1, atk: 0.005 });
        tone(a, out, { f0: f * 3.98, t: t + d, dur: 0.18, peak: 0.04, atk: 0.003 });
      });
      return 1.0;
    },
    bell(a, out, t) {             // a small jingle bell shaken four times
      for (let i = 0; i < 4; i++) {
        const d = t + i * 0.085 + (i % 2) * 0.01;
        [2650, 3970, 5310, 6800].forEach((f, j) => tone(a, out, { f0: f * (1 + (i % 2) * 0.012), t: d, dur: 0.28 - j * 0.05, peak: 0.22 / (j + 1), atk: 0.002 }));
      }
      return 0.6;
    },
    kiss(a, out, t) {             // quick kissing chirps cats often turn to
      for (let i = 0; i < 5; i++) tone(a, out, { type: 'sine', f0: 3400, f1: 5200, t: t + i * 0.075, dur: 0.035, peak: 0.35, atk: 0.003 });
      return 0.42;
    }
  };
  let rot = 0;
  function play(id) {
    const a = ac(); if (!a) return false;
    let s = id || P.sound;
    if (s === 'mix') { s = ROT[rot % ROT.length]; rot++; }
    if (!SYN[s]) return false;
    try {
      const out = a.createGain(); out.gain.value = P.vol; out.connect(a.destination);
      const d = SYN[s](a, out, a.currentTime + 0.02);
      setTimeout(() => { try { out.disconnect(); } catch (e) { /* ignore */ } }, (d + 0.4) * 1000);
      return s;
    } catch (e) { console.warn('[pet] sound', e); return false; }
  }

  // play just before each shot: last countdown second, or when the manual prompt shows
  let lastCue = '', shotN = 0;
  MC.hooks.afterShot.push(() => { shotN++; });
  function watchCount() {
    const cnt = $('#count'); if (!cnt || typeof MutationObserver === 'undefined') return;
    new MutationObserver(() => {
      if (!P.on || !MC.state || !MC.state.shooting) { lastCue = ''; return; }
      const t = (cnt.textContent || '').trim();
      const timer = +MC.state.timer || 0;
      let cue = '';
      if (t === '1' && timer >= 1) cue = 'n';
      else if (timer === 0 && t && !/^\d+$/.test(t)) cue = 'm';
      if (!cue) return;
      const k = cue + ':' + shotN;
      if (k === lastCue) return;
      lastCue = k; play();
    }).observe(cnt, { childList: true, characterData: true, subtree: true });
  }
  // unlock audio on the first gesture (iOS)
  const unlock = () => { if (P.on) ac(); };
  ['pointerdown', 'keydown', 'touchend'].forEach((ev) => document.addEventListener(ev, unlock, { capture: true, passive: true }));

  /* ---------------- pet art (original drawings) ---------------- */
  function paw(c, s, col) {
    c.save(); c.fillStyle = col || '#6b4a2e';
    c.beginPath(); c.ellipse(0, s * 0.12, s * 0.24, s * 0.2, 0, 0, 7); c.fill();
    [[-0.27, -0.14, -0.35], [-0.1, -0.3, -0.12], [0.1, -0.3, 0.12], [0.27, -0.14, 0.35]].forEach(([x, y, r]) => { c.beginPath(); c.ellipse(x * s, y * s, s * 0.09, s * 0.115, r, 0, 7); c.fill(); });
    c.restore();
  }
  const ART = {
    pet_paw: (c, s) => paw(c, s),
    pet_paw_pink: (c, s) => { paw(c, s, '#e58aa8'); },
    pet_bone: (c, s) => {
      c.save(); c.rotate(-0.5); c.fillStyle = '#fbf3e4'; c.strokeStyle = '#b89a6e'; c.lineWidth = s * 0.035;
      const w = s * 0.34, h = s * 0.1, r = s * 0.11;
      c.beginPath(); c.rect(-w, -h, w * 2, h * 2);
      [[-w, -h * 0.9], [-w, h * 0.9], [w, -h * 0.9], [w, h * 0.9]].forEach(([x, y]) => { c.moveTo(x + r, y); c.arc(x, y, r, 0, 7); });
      c.fill();
      c.beginPath(); [[-w, -h * 0.9], [-w, h * 0.9], [w, -h * 0.9], [w, h * 0.9]].forEach(([x, y]) => { c.moveTo(x + r, y); c.arc(x, y, r, 0, 7); }); c.stroke();
      c.fillRect(-w, -h + c.lineWidth / 2, w * 2, h * 2 - c.lineWidth);
      c.restore();
    },
    pet_fish: (c, s) => {
      c.save(); c.fillStyle = '#5aa7d6'; c.strokeStyle = '#2f6f99'; c.lineWidth = s * 0.03;
      c.beginPath(); c.moveTo(-s * 0.36, 0); c.quadraticCurveTo(-s * 0.05, -s * 0.28, s * 0.24, 0); c.quadraticCurveTo(-s * 0.05, s * 0.28, -s * 0.36, 0); c.fill(); c.stroke();
      c.beginPath(); c.moveTo(s * 0.2, 0); c.lineTo(s * 0.42, -s * 0.18); c.lineTo(s * 0.42, s * 0.18); c.closePath(); c.fill(); c.stroke();
      c.fillStyle = '#fff'; c.beginPath(); c.arc(-s * 0.2, -s * 0.05, s * 0.05, 0, 7); c.fill();
      c.fillStyle = '#16324a'; c.beginPath(); c.arc(-s * 0.21, -s * 0.05, s * 0.025, 0, 7); c.fill();
      c.strokeStyle = 'rgba(255,255,255,.6)'; c.beginPath(); c.arc(-s * 0.02, 0, s * 0.1, -1, 1); c.stroke();
      c.restore();
    },
    pet_yarn: (c, s) => {
      c.save(); const r = s * 0.3;
      c.fillStyle = '#e8627c'; c.beginPath(); c.arc(0, 0, r, 0, 7); c.fill();
      c.strokeStyle = 'rgba(120,20,40,.45)'; c.lineWidth = s * 0.025;
      c.save(); c.beginPath(); c.arc(0, 0, r, 0, 7); c.clip();
      for (let i = -3; i <= 3; i++) { c.beginPath(); c.ellipse(i * r * 0.22, 0, r * 0.35, r * 1.1, 0.6, 0, 7); c.stroke(); }
      c.restore();
      c.strokeStyle = '#e8627c'; c.lineWidth = s * 0.03; c.beginPath(); c.moveTo(r * 0.7, r * 0.7); c.bezierCurveTo(r * 1.3, r * 0.9, r * 0.9, r * 1.5, r * 1.5, r * 1.4); c.stroke();
      c.restore();
    },
    pet_dog: (c, s) => {
      c.save();
      c.fillStyle = '#8a5a35'; [-1, 1].forEach((k) => { c.beginPath(); c.ellipse(k * s * 0.3, -s * 0.04, s * 0.11, s * 0.24, k * 0.35, 0, 7); c.fill(); });
      c.fillStyle = '#e8c08f'; c.beginPath(); c.ellipse(0, 0, s * 0.3, s * 0.28, 0, 0, 7); c.fill();
      c.fillStyle = '#fbe6c8'; c.beginPath(); c.ellipse(0, s * 0.11, s * 0.15, s * 0.12, 0, 0, 7); c.fill();
      c.fillStyle = '#2a1a0e'; [-1, 1].forEach((k) => { c.beginPath(); c.arc(k * s * 0.11, -s * 0.05, s * 0.035, 0, 7); c.fill(); });
      c.beginPath(); c.ellipse(0, s * 0.05, s * 0.055, s * 0.04, 0, 0, 7); c.fill();
      c.strokeStyle = '#2a1a0e'; c.lineWidth = s * 0.02; c.beginPath(); c.moveTo(0, s * 0.09); c.quadraticCurveTo(-s * 0.05, s * 0.16, -s * 0.09, s * 0.12); c.moveTo(0, s * 0.09); c.quadraticCurveTo(s * 0.05, s * 0.16, s * 0.09, s * 0.12); c.stroke();
      c.fillStyle = '#ef7d95'; c.beginPath(); c.ellipse(0, s * 0.17, s * 0.035, s * 0.045, 0, 0, Math.PI); c.fill();
      c.restore();
    },
    pet_cat: (c, s) => {
      c.save();
      c.fillStyle = '#9aa3ad'; [-1, 1].forEach((k) => { c.beginPath(); c.moveTo(k * s * 0.3, -s * 0.05); c.lineTo(k * s * 0.24, -s * 0.36); c.lineTo(k * s * 0.06, -s * 0.2); c.closePath(); c.fill(); });
      c.fillStyle = '#f2b6c4'; [-1, 1].forEach((k) => { c.beginPath(); c.moveTo(k * s * 0.24, -s * 0.12); c.lineTo(k * s * 0.22, -s * 0.28); c.lineTo(k * s * 0.12, -s * 0.18); c.closePath(); c.fill(); });
      c.fillStyle = '#b9c1ca'; c.beginPath(); c.ellipse(0, s * 0.02, s * 0.31, s * 0.26, 0, 0, 7); c.fill();
      c.fillStyle = '#1d2430'; [-1, 1].forEach((k) => { c.beginPath(); c.ellipse(k * s * 0.12, -s * 0.02, s * 0.035, s * 0.055, 0, 0, 7); c.fill(); });
      c.fillStyle = '#ef7d95'; c.beginPath(); c.moveTo(-s * 0.035, s * 0.07); c.lineTo(s * 0.035, s * 0.07); c.lineTo(0, s * 0.11); c.closePath(); c.fill();
      c.strokeStyle = '#4a5260'; c.lineWidth = s * 0.015;
      [-1, 1].forEach((k) => { for (let i = -1; i <= 1; i++) { c.beginPath(); c.moveTo(k * s * 0.1, s * 0.1 + i * s * 0.02); c.lineTo(k * s * 0.36, s * 0.07 + i * s * 0.05); c.stroke(); } });
      c.restore();
    },
    pet_heart: (c, s) => {
      c.save(); c.fillStyle = '#ff6f91';
      c.beginPath(); c.moveTo(0, s * 0.32); c.bezierCurveTo(-s * 0.5, -s * 0.02, -s * 0.24, -s * 0.42, 0, -s * 0.14); c.bezierCurveTo(s * 0.24, -s * 0.42, s * 0.5, -s * 0.02, 0, s * 0.32); c.fill();
      c.translate(0, s * 0.02); paw(c, s * 0.42, '#ffffff'); c.restore();
    }
  };
  const ART_NAMES = { pet_paw: '발자국', pet_paw_pink: '분홍 발자국', pet_bone: '뼈다귀', pet_fish: '생선', pet_yarn: '털실', pet_dog: '강아지', pet_cat: '고양이', pet_heart: '발바닥 하트' };
  function installArt() {
    const A = MC.ART; if (!A) return;
    for (const k in ART) if (!A[k]) A[k] = ART[k];
    if (MC.ART_NAMES) for (const k in ART_NAMES) if (!MC.ART_NAMES[k]) MC.ART_NAMES[k] = ART_NAMES[k];
  }

  /* ---------------- pet frame pack (→ 내 프레임) ---------------- */
  const pin = (a, x, y, s, r) => ({ a, x, y, s, r: r || 0, k: 1 });
  const FOOT = (a, b) => [pin(a, 0.075, 0.955, 44, -0.35), pin(b, 0.135, 0.985, 30, 0.3), pin(b, 0.865, 0.985, 30, -0.3), pin(a, 0.925, 0.955, 44, 0.35)];
  const FRAMES = [
    { name: '멍멍 발자국', title: '멍멍 네컷', msg: '우리 강아지랑', mood: 'bright', fx: { mode: 'dots', c1: '#fff4e0', c2: '#f3cf98', angle: 0, size: 22 }, tc: '#7a4a1e', xc: '#6b4a2b', pins: FOOT('pet_paw', 'pet_bone') },
    { name: '냥냥 생선', title: '냥냥 네컷', msg: '우리 고양이랑', mood: 'calm', fx: { mode: 'stripes', c1: '#e6f1fb', c2: '#d2e5f6', angle: 45, size: 26 }, tc: '#2f5d8a', xc: '#3a4f66', pins: FOOT('pet_fish', 'pet_yarn') },
    { name: '산책 가자', title: '산책 가자!', msg: '오늘도 같이 걸어요', mood: 'cozy', fx: { mode: 'grad', c1: '#e2f5e9', c2: '#a9dcc1', angle: 180, size: 28 }, tc: '#2e6b4a', xc: '#2f5a44', pins: FOOT('pet_heart', 'pet_paw_pink') }
  ];
  function frameCfg(F) {
    const S = MC._studio, ed = (MC.state && MC.state.edition) || 'xmas';
    const base = MC.cfgFromPreset((MC.ED[ed] || MC.ED.xmas).first);
    const raw = { ...base, layout: (MC.state && MC.state.cfg && MC.state.cfg.layout) || 'strip', preset: '', bg: 'studio', bgFx: { ...F.fx, on: true },
      top: [], corner: 'none', bottom: 'none', titleText: tt(F.title), message: tt(F.msg), titleColor: F.tc, textColor: F.xc, border: base.border, mood: F.mood, frameStickers: F.pins.map((p) => ({ ...p })) };
    return S && S.sanitizeCfg ? S.sanitizeCfg(raw) : raw;
  }
  function frames() { return FRAMES.map((F) => ({ name: F.name, cfg: frameCfg(F) })); }
  function addFrames() {
    const S = MC._studio;
    if (!S || typeof S.addFrame !== 'function' || !(MC.BGS || []).some((b) => b.id === 'studio')) { toast('이 버전에서는 프레임을 넣을 수 없어요'); return 0; }
    installArt();
    const have = new Set((S.loadFrames ? S.loadFrames() : []).map((f) => f.name));
    FRAMES.forEach((F) => { if (have.has(tt(F.name))) have.add(F.name); });   // added earlier in the other language
    let n = 0;
    // oldest first so 멍멍 발자국 ends up on top
    FRAMES.slice().reverse().forEach((F) => {
      if (have.has(F.name)) return;
      const cfg = frameCfg(F); if (!cfg) return;
      const id = typeof S.uid === 'function' ? S.uid() : 'pet' + Math.random().toString(36).slice(2, 10);
      if (S.addFrame({ id, name: tt(F.name), at: Date.now() + n, cfg })) n++;
    });
    return n;
  }

  /* ---------------- editor sticker row ---------------- */
  let stRow = null;
  function addSticker(a) {
    const st = MC.state; if (!st) return;
    const L = MC.getLayout(st.cfg.layout, st.cfg);
    try { if (Array.isArray(st.history)) { st.history.push(JSON.stringify(st.stickers)); if (st.history.length > 60) st.history.shift(); } } catch (e) { /* ignore */ }
    st.stickers.push({ a, x: 0.3 + Math.random() * 0.4, y: 0.2 + Math.random() * 0.5, s: 110 * L.k, r: 0 });
    st.active = st.stickers.length - 1;
    MC.render();
  }
  function usesPet() {
    const c = MC.state && MC.state.cfg;
    return !!(c && Array.isArray(c.frameStickers) && c.frameStickers.some((p) => p && typeof p.a === 'string' && p.a.startsWith('pet_')));
  }
  function buildStickerRow() {
    const host = $('#stickers'); if (!host || !host.parentNode || stRow) return;
    stRow = el('div', { class: 'mcp-stk', role: 'group', 'aria-label': '반려동물 스티커' });
    stRow.append(el('div', { class: 'small mcp-stk-t', text: '🐾 반려동물' }));
    const box = el('div', { class: 'stickers mcp-stk-list' });
    Object.keys(ART).forEach((a) => {
      const c = el('canvas', { width: 64, height: 64 });
      const x = c.getContext && c.getContext('2d'); if (x) { x.translate(32, 34); ART[a](x, 54); }
      box.appendChild(el('button', { class: 'art', type: 'button', 'aria-label': '스티커 ' + ART_NAMES[a], title: ART_NAMES[a], onclick: () => addSticker(a) }, [c]));
    });
    stRow.append(box);
    host.parentNode.insertBefore(stRow, host.nextSibling);
    syncRow();
  }
  function syncRow() { if (stRow) stRow.hidden = !(P.on || usesPet()); }

  /* ---------------- settings / dialog ---------------- */
  const views = [];
  function setOn(v) {
    P.on = !!v; save(); if (P.on) ac();
    views.forEach((x) => x.sync()); syncRow(); refreshCard();
  }
  function controls() {
    const chk = el('input', { type: 'checkbox' }); chk.checked = P.on;
    chk.addEventListener('change', () => { setOn(chk.checked); toast(P.on ? '반려동물 모드를 켰어요. 찍기 직전에 소리가 나요' : '반려동물 모드를 껐어요'); });
    const seg = el('div', { class: 'mcp-seg', role: 'group', 'aria-label': '부르는 소리' });
    const btns = SOUNDS.map((s) => el('button', { type: 'button', 'data-v': s.id, 'aria-pressed': String(P.sound === s.id), text: s.name,
      onclick: () => { P.sound = s.id; save(); views.forEach((x) => x.sync()); play(s.id === 'mix' ? ROT[rot % ROT.length] : s.id); } }));
    btns.forEach((b) => seg.appendChild(b));
    const vol = el('input', { type: 'range', min: '20', max: '100', step: '5', value: String(Math.round(P.vol * 100)), 'aria-label': '소리 크기' });
    vol.addEventListener('change', () => { P.vol = clamp(+vol.value / 100, 0.2, 1); save(); play(P.sound === 'mix' ? ROT[rot % ROT.length] : P.sound); });
    const test = el('button', { type: 'button', class: 'secondary', text: '🔊 들어 보기', onclick: () => { const s = play(); if (!s) toast('이 브라우저에서는 소리를 낼 수 없어요'); } });
    const fr = el('button', { type: 'button', class: 'secondary', text: '🐾 반려동물 프레임 3개 넣기', onclick: () => {
      const n = addFrames();
      if (n) toast(`내 프레임에 반려동물 프레임 ${n}개를 넣었어요`); else if (n === 0 && MC._studio) toast('반려동물 프레임은 이미 내 프레임에 있어요');
    } });
    const body = el('div', { class: 'mcp-box' }, [
      el('label', { class: 'check' }, [chk, document.createTextNode(' 찍기 직전에 소리로 시선 끌기')]),
      el('div', { class: 'small', text: '부르는 소리 (누르면 들려요)' }), seg,
      el('label', { class: 'mcp-vol' }, [el('span', { class: 'small', text: '소리 크기' }), vol]),
      el('div', { class: 'mcp-row' }, [test, fr]),
      el('div', { class: 'small', text: '타이머를 3초 이상으로 두면 마지막 1초에 소리가 나요. 수동 촬영이면 찍을 차례마다 소리가 나요. 꾸미기 화면의 스티커에 🐾 반려동물 줄이 생겨요.' })
    ]);
    const v = { body, sync() { chk.checked = P.on; btns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === P.sound))); vol.value = String(Math.round(P.vol * 100)); } };
    views.push(v);
    return v;
  }
  let dlg = null;
  function open() {
    if (!dlg) {
      const m = el('div', { class: 'modal mcp-modal', hidden: true, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mcpT' });
      const card = el('div', { class: 'modal-card' });
      const v = controls();
      const close = () => { m.hidden = true; try { dlg.last && dlg.last.focus(); } catch (e) { /* ignore */ } };
      const go = el('button', { type: 'button', class: 'primary', text: '📸 촬영하러 가기', onclick: () => {
        if (!P.on) setOn(true);
        close();
        try { if (MC.shell && MC.shell.go) MC.shell.go('shoot'); else MC.show('s-intro'); } catch (e) { /* ignore */ }
      } });
      card.append(el('button', { class: 'close', type: 'button', 'aria-label': '닫기', text: '✕', onclick: close }),
        el('h2', { id: 'mcpT', text: '반려동물과 찍기' }), el('p', { text: '찍기 직전에 소리를 내서 카메라를 보게 해요.' }), v.body,
        el('div', { class: 'mcp-row', style: 'margin-top:14px' }, [go]));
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
      dlg = { m, card, v, last: null };
    }
    dlg.last = document.activeElement; dlg.v.sync(); dlg.m.hidden = false;
    setTimeout(() => { const f = dlg.card.querySelector('input'); try { f && f.focus(); } catch (e) { /* ignore */ } }, 0);
  }

  let card = null;
  const cardDesc = () => P.on ? '켜져 있어요 · 찍기 직전에 소리가 나요' : '소리로 시선을 끌고, 동물 프레임과 스티커를 써요';
  function refreshCard() { if (card && card.update) { try { card.update({ desc: cardDesc() }); } catch (e) { /* ignore */ } } }

  const CSS = `
  .mcp-box{display:grid;gap:10px;text-align:left}
  .mcp-seg{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
  .mcp-seg button{min-height:44px;border-radius:var(--mc-r-pill,999px);border:1px solid var(--mc-border,rgba(255,255,255,.12));background:var(--mc-surface,rgba(255,255,255,.055));color:var(--mc-text,#f7f3ec);font:inherit;cursor:pointer}
  .mcp-seg button[aria-pressed="true"]{border-color:var(--mc-gold,#f2c14e);background:var(--mc-sel-bg,rgba(242,193,78,.14));color:var(--mc-gold-hi,#ffdf8c)}
  .mcp-seg button:focus-visible{outline:2px solid var(--mc-focus,#f2c14e);outline-offset:2px}
  .mcp-vol{display:flex;align-items:center;gap:10px}
  .mcp-vol input{flex:1;min-height:44px;accent-color:var(--mc-gold,#f2c14e)}
  .mcp-row{display:flex;flex-wrap:wrap;gap:8px}
  .mcp-row button{flex:1 1 160px;min-height:44px}
  .mcp-modal .modal-card{max-width:480px}
  .mcp-stk{margin-top:10px}
  .mcp-stk[hidden]{display:none}
  .mcp-stk-t{margin:0 0 6px}`;

  MC.hooks.onEditor.push(() => { buildStickerRow(); syncRow(); });
  MC.onReady(() => {
    installArt();
    const st = el('style', { id: 'mcp-css' }); st.textContent = CSS; (document.head || document.body).appendChild(st);
    watchCount();
    buildStickerRow();
    if (GUEST) return;
    try { if (MC.shell && typeof MC.shell.addShootOption === 'function') MC.shell.addShootOption('반려동물 모드', controls().body); } catch (e) { console.warn('[pet] option', e); }
    try {
      if (MC.shell && typeof MC.shell.addHomeCard === 'function')
        card = MC.shell.addHomeCard({ id: 'pet', icon: '🐾', title: '반려동물과 찍기', desc: cardDesc(), onClick: open, order: 60, tab: 'together', group: 'more' });
    } catch (e) { console.warn('[pet] card', e); }
  });

  MC.pet = {
    on: () => P.on, setOn, sound: (id) => { if (id && SOUNDS.some((s) => s.id === id)) { P.sound = id; save(); views.forEach((x) => x.sync()); } return P.sound; },
    play, addFrames, frames, ART, open,
    _t: { SYN, SOUNDS, FRAMES, frameCfg, installArt, addSticker, usesPet, reload: () => { P = load(); } }
  };
})();

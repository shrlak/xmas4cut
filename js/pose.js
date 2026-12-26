/* Moment Cut — 포즈 가이드.
 *
 * During each countdown, a small card in the top-right corner of the camera preview shows an original, simple pose
 * silhouette (drawn here as SVG) and a short Korean caption. It is a DOM layer over #stage only, so it is never in
 * the photo, the motion clip or the session video. Off by default; turned on from the camera side panel, 촬영 옵션
 * or the home card. Order: 순서대로 (a curated order per edition) or 랜덤 (reshuffled every session).
 *
 * Public: MC.pose = { on(), setOn(v), order(), setOrder('seq'|'random'), list(edition), forShot(n), svg(pose) }
 */
(() => {
  'use strict';
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const KEY = 'momentcut:pose:v1';
  const $ = (s, r) => (r || document).querySelector(s);
  const onScreen = (id) => { try { return MC.onScreen ? MC.onScreen(id) : !!($('#' + id) && $('#' + id).classList.contains('active')); } catch (e) { return false; } };
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* ignore */ } };
  const reduceMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };

  /* ---------------- poses (original drawings, 200×200 upper-body box) ----------------
     arms: polyline points [x,y,...] or an SVG path d; hands: [x,y,r]; fingers: [x1,y1,x2,y2];
     fill: extra filled paths behind the arms (hat); front: filled paths in front of them (a gift box); deco: gold strokes (motion lines, bubbles); head: [cx,cy]. */
  const sparkle = (x, y, s) => `M${x} ${y - s}L${x + s * 0.25} ${y - s * 0.25}L${x + s} ${y}L${x + s * 0.25} ${y + s * 0.25}L${x} ${y + s}L${x - s * 0.25} ${y + s * 0.25}L${x - s} ${y}L${x - s * 0.25} ${y - s * 0.25}Z`;
  const POSES = {
    v: { name: '브이!', cap: '손가락 두 개를 얼굴 옆에 대요', arms: [[128, 138, 154, 148, 140, 98]], hands: [[137, 92, 9]], fingers: [[134, 86, 126, 62], [141, 86, 148, 63]], spark: [[164, 54, 7]] },
    heart: { name: '머리 위 큰 하트', cap: '두 팔로 하트를 만들어요', head: [100, 80], arms: ['M72 140C40 114 34 58 66 36C82 26 96 34 100 46', 'M128 140C160 114 166 58 134 36C118 26 104 34 100 46'] },
    wave: { name: '안녕~', cap: '카메라에 손을 흔들어요', arms: [[128, 138, 158, 124, 164, 76]], hands: [[164, 66, 11]], fingers: [[157, 58, 153, 45], [164, 56, 164, 42], [171, 58, 175, 45]], deco: 'M184 50Q192 66 184 82M146 44Q140 54 144 64' },
    cheek: { name: '볼 꾹', cap: '검지로 양 볼을 콕 눌러요', arms: [[72, 138, 50, 128, 78, 92]], hands: [[79, 90, 8], [121, 90, 8]], fingers: [[82, 85, 89, 79], [118, 85, 111, 79]], arms2: [[128, 138, 150, 128, 122, 92]], spark: [[60, 62, 6], [140, 62, 6]] },
    jump: { name: '만세 점프!', cap: '하나 둘 셋에 두 팔을 번쩍', arms: [[72, 138, 56, 96, 50, 42], [128, 138, 144, 96, 150, 42]], hands: [[50, 33, 10], [150, 33, 10]], deco: 'M28 150v26M40 162v24M172 150v26M160 162v24' },
    flower: { name: '꽃받침', cap: '두 손으로 얼굴을 받쳐요', arms: [[72, 138, 60, 122, 86, 104], [128, 138, 140, 122, 114, 104]], hands: [[88, 101, 9], [112, 101, 9]], deco: 'M80 106q-15 5-20-8M120 106q15 5 20-8M90 112q-6 13-17 11M110 112q6 13 17 11' },
    surprise: { name: '깜짝!', cap: '두 손을 볼에 대고 놀라요', arms: [[72, 138, 44, 122, 70, 92], [128, 138, 156, 122, 130, 92]], hands: [[71, 89, 11], [129, 89, 11]], deco: 'M40 26v22M40 56v2M160 26v22M160 56v2', ring: [100, 84, 6] },
    think: { name: '음… 생각 중', cap: '턱에 손을 살짝 대요', arms: [[128, 138, 148, 130, 113, 98], [72, 138, 80, 164, 124, 152]], hands: [[111, 95, 9]], bubbles: [[162, 32, 12], [147, 52, 5], [139, 63, 3]] },
    hoho: { name: '호호호', cap: '산타처럼 배를 잡고 웃어요', ed: 'xmas', arms: [[72, 138, 58, 168, 92, 182], [128, 138, 142, 168, 108, 182]], hands: [[94, 180, 9], [106, 180, 9]], fill: ['M72 60Q94 16 136 32L131 56Q100 46 72 60Z'], balls: [[139, 33, 7]], deco: 'M152 92l10-4M154 104h12M48 92l-10-4M46 104h-12' },
    gift: { name: '선물 받았다!', cap: '두 손으로 선물을 내밀어요', ed: 'xmas', arms: [[72, 138, 60, 168, 76, 166], [128, 138, 140, 168, 124, 166]], hands: [[76, 166, 8], [124, 166, 8]], front: ['M78 146h44v38h-44Z'], deco: 'M100 148v36M76 164h48M100 148q-10-13-17-3q7 7 17 3q10-13 17-3q-7 7-17 3' },
    sebae: { name: '새해 인사', cap: '두 손을 모으고 꾸벅 인사해요', ed: 'ny', head: [100, 76], arms: [[72, 138, 76, 170, 98, 160], [128, 138, 124, 170, 102, 160]], hands: [[100, 160, 11]], deco: 'M76 36q24-14 48 0' },
    bok: { name: '복 받으세요!', cap: '두 주먹을 불끈 쥐어요', ed: 'ny', arms: [[72, 138, 46, 146, 50, 106], [128, 138, 154, 146, 150, 106]], hands: [[50, 97, 11], [150, 97, 11]], spark: [[30, 78, 7], [170, 78, 7], [100, 22, 6]] }
  };
  const SEQ = {
    xmas: ['v', 'heart', 'hoho', 'cheek', 'wave', 'flower', 'gift', 'surprise'],
    ny: ['v', 'sebae', 'heart', 'cheek', 'bok', 'flower', 'jump', 'think']
  };
  function list(ed) {
    ed = ed === 'ny' ? 'ny' : 'xmas';
    return Object.keys(POSES).filter((k) => !POSES[k].ed || POSES[k].ed === ed);
  }

  function svg(id) {
    const p = POSES[id]; if (!p) return '';
    const [hx, hy] = p.head || [100, 68];
    const arms = (p.arms || []).concat(p.arms2 || []);
    const armEl = (a, w, col) => typeof a === 'string'
      ? `<path d="${a}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`
      : `<polyline points="${a.join(' ')}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
    const base = (col, pad) =>
      `<circle cx="${hx}" cy="${hy}" r="${26 + pad}" fill="${col}"/>` +
      `<path d="M56 202C56 152 66 130 100 128C134 130 144 152 144 202Z" fill="${col}" stroke="${col}" stroke-width="${pad * 2}" stroke-linejoin="round"/>` +
      (p.fill || []).map((d) => `<path d="${d}" fill="${col}" stroke="${col}" stroke-width="${pad * 2}" stroke-linejoin="round"/>`).join('');
    const limbs = (W, INK) =>   // each arm outlined on its own, so arms in front of the body still read
      arms.map((a) => armEl(a, 22, W) + armEl(a, 15, INK)).join('') +
      (p.fingers || []).map(([a, b, c, d]) => [[W, 11], [INK, 6]].map(([col, w]) => `<line x1="${a}" y1="${b}" x2="${c}" y2="${d}" stroke="${col}" stroke-width="${w}" stroke-linecap="round"/>`).join('')).join('') +
      (p.hands || []).concat(p.balls || []).map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r + 3}" fill="${W}"/><circle cx="${x}" cy="${y}" r="${r}" fill="${INK}"/>`).join('');
    const W = '#ffffff', INK = 'rgba(11,18,48,.82)', GOLD = '#f2c14e';
    let deco = '';
    if (p.deco) deco += `<path d="${p.deco}" fill="none" stroke="${GOLD}" stroke-width="4" stroke-linecap="round"/>`;
    (p.spark || []).forEach(([x, y, s]) => { deco += `<path d="${sparkle(x, y, s)}" fill="${GOLD}"/>`; });
    (p.bubbles || []).forEach(([x, y, r]) => { deco += `<circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${GOLD}" stroke-width="3"/>`; });
    if (p.ring) deco += `<circle cx="${p.ring[0]}" cy="${p.ring[1]}" r="${p.ring[2]}" fill="none" stroke="${GOLD}" stroke-width="3"/>`;
    return `<svg viewBox="0 0 200 200" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">` +
      base(W, 3) + base(INK, 0) + limbs(W, INK) +
      (p.front || []).map((d) => `<path d="${d}" fill="${INK}" stroke="${W}" stroke-width="3" stroke-linejoin="round"/>`).join('') + deco + '</svg>';
  }

  /* ---------------- prefs ---------------- */
  function load() {
    try { const p = JSON.parse(localStorage.getItem(KEY) || 'null'); if (p) return { on: !!p.on, order: p.order === 'random' ? 'random' : 'seq' }; } catch (e) { /* ignore */ }
    return { on: false, order: 'seq' };
  }
  const P = load();
  function save() { try { localStorage.setItem(KEY, JSON.stringify(P)); } catch (e) { /* ignore */ } }
  function setOn(v) { P.on = !!v; save(); syncUI(); update(); }
  function setOrder(o) { P.order = o === 'random' ? 'random' : 'seq'; shuffled = null; save(); syncUI(); }

  let shuffled = null;
  function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
  function forShot(n) {
    const ed = (MC.state && MC.state.edition) === 'ny' ? 'ny' : 'xmas';
    let L;
    if (P.order === 'random') {
      if (!shuffled || shuffled.ed !== ed) { shuffled = shuffle(list(ed)); shuffled.ed = ed; }
      L = shuffled;
    } else L = SEQ[ed];
    const id = L[(Math.max(1, n | 0) - 1) % L.length];
    return { id, ...POSES[id] };
  }

  /* ---------------- overlay ---------------- */
  let card = null, live = null, shownKey = '';
  function shotNo() {
    const s = String(($('#shotLabel') || {}).textContent || '');
    const m = /^\s*(\d+)\s*\/\s*\d+/.exec(s) || /^\s*(\d+)번 컷/.exec(s);
    return m ? +m[1] : 1;
  }
  function ensureCard() {
    if (card) return card;
    const stage = $('#stage'); if (!stage) return null;
    card = document.createElement('div'); card.className = 'mcp-card'; card.hidden = true; card.setAttribute('aria-hidden', 'true');
    const fl = $('#flash');
    if (fl && fl.parentNode === stage) stage.insertBefore(card, fl); else stage.appendChild(card);
    live = document.createElement('div'); live.className = 'mcp-sr'; live.setAttribute('aria-live', 'polite');
    stage.appendChild(live);
    return card;
  }
  function hide() { if (card && !card.hidden) card.hidden = true; shownKey = ''; }
  function update() {
    const cnt = $('#count');
    const active = P.on && onScreen('s-cam') && !!cnt && String(cnt.textContent || '').trim() !== '';
    if (!active) { hide(); return; }
    const c = ensureCard(); if (!c) return;
    const n = shotNo(), pose = forShot(n), key = n + ':' + pose.id;
    c.classList.toggle('demo', !!(MC.state && MC.state.demo));
    if (key === shownKey && !c.hidden) return;
    shownKey = key;
    c.innerHTML = `<span class="n">${n}번 컷 포즈</span>${svg(pose.id)}<b>${pose.name}</b><small>${pose.cap}</small>`;
    c.hidden = false;
    if (!reduceMotion()) { c.classList.remove('in'); void c.offsetWidth; c.classList.add('in'); }
    if (live) live.textContent = `${n}번 컷 포즈: ${pose.name} ${pose.cap}`;
  }
  MC.hooks.onShow.push((id) => { if (id !== 's-cam') hide(); });
  MC.hooks.afterShot.push(() => hide());
  MC.hooks.onReset.push(() => { shuffled = null; hide(); });

  /* ---------------- settings UI ---------------- */
  const CSS = `
  .mcp-card{position:absolute;top:12px;right:12px;z-index:2;width:clamp(92px,25%,184px);padding:8px 8px 10px;border-radius:16px;
    background:rgba(6,10,28,.55);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);border:1px solid rgba(255,255,255,.18);
    color:#fff;text-align:center;pointer-events:none;box-shadow:0 8px 24px rgba(0,0,0,.3);font-family:var(--mc-font-ui)}
  .mcp-card[hidden]{display:none}
  .mcp-card.demo{top:48px}
  .mcp-card svg{display:block;width:100%;height:auto;max-height:110px;margin:2px auto 4px}
  .mcp-card .n{display:block;font-size:11px;font-weight:600;letter-spacing:.06em;color:var(--mc-gold,#f2c14e)}
  .mcp-card b{display:block;font-size:15px;font-weight:600;line-height:1.3;word-break:keep-all}
  .mcp-card small{display:block;margin-top:2px;font-size:12px;line-height:1.35;color:rgba(255,255,255,.82);word-break:keep-all}
  .mcp-card.in{animation:mcpIn .35s var(--mc-ease,ease-out)}
  @keyframes mcpIn{from{opacity:0;transform:translateY(-6px) scale(.96)}to{opacity:1;transform:none}}
  .mcp-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}
  .mcp-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(78px,1fr));gap:8px;margin:12px 0 4px;padding:0;list-style:none}
  .mcp-grid li{display:flex;flex-direction:column;align-items:center;gap:2px;padding:6px 4px 8px;border-radius:12px;background:var(--mc-sunken,rgba(3,7,24,.42));border:1px solid var(--mc-border,rgba(255,255,255,.12));font-size:12px;line-height:1.3;text-align:center;word-break:keep-all;color:var(--mc-text,#f7f3ec)}
  .mcp-grid svg{width:56px;height:56px}
  .mcp-grid li.ed{border-color:rgba(242,193,78,.4)}
  @media (max-width:560px){.mcp-card small{display:none}.mcp-card{padding:6px 6px 8px}.mcp-card b{font-size:13px}}
  @media (prefers-reduced-motion:reduce){.mcp-card.in{animation:none}}
  @media print{.mcp-card{display:none!important}}`;

  const checks = [], segs = [];
  let grid = null;
  function el(tag, props, kids) {
    const e = document.createElement(tag);
    for (const k in (props || {})) {
      const v = props[k];
      if (k === 'text') e.textContent = v; else if (k === 'class') e.className = v; else if (k === 'html') e.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, ''); else if (v !== false && v != null) e.setAttribute(k, v);
    }
    (kids || []).forEach((c) => c && e.append(c));
    return e;
  }
  function checkRow(label, id) {
    const inp = el('input', { type: 'checkbox', id });
    inp.checked = P.on;
    inp.addEventListener('change', () => { setOn(inp.checked); toast(P.on ? '포즈 가이드를 켰어요. 카운트다운 동안 포즈를 알려 줘요' : '포즈 가이드를 껐어요'); });
    checks.push(inp);
    return el('label', { class: 'check' }, [inp, document.createTextNode(' ' + label)]);
  }
  function orderSeg() {
    const s = el('div', { class: 'seg', role: 'group', 'aria-label': '포즈 순서' }, [
      el('button', { type: 'button', 'data-v': 'seq', text: '순서대로' }), el('button', { type: 'button', 'data-v': 'random', text: '랜덤' })]);
    s.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { setOrder(b.dataset.v); toast(P.order === 'random' ? '포즈를 랜덤으로 보여 줘요' : '포즈를 순서대로 보여 줘요'); }));
    segs.push(s);
    return s;
  }
  function drawGrid() {
    if (!grid) return;
    const ed = (MC.state && MC.state.edition) === 'ny' ? 'ny' : 'xmas';
    const ids = P.order === 'random' ? list(ed) : SEQ[ed].concat(list(ed).filter((k) => !SEQ[ed].includes(k)));
    grid.innerHTML = '';
    ids.forEach((id, i) => {
      const p = POSES[id];
      const li = el('li', { class: p.ed ? 'ed' : '', html: svg(id) });
      li.append(el('span', { text: (P.order === 'seq' && i < SEQ[ed].length ? (i + 1) + '. ' : '') + p.name.replace(/[!~]$/, '') }));
      grid.appendChild(li);
    });
    grid.setAttribute('aria-label', '포즈 목록: ' + ids.map((k) => POSES[k].name).join(', '));
  }
  function syncUI() {
    checks.forEach((c) => { c.checked = P.on; });
    segs.forEach((s) => s.querySelectorAll('button').forEach((b) => { const on = b.dataset.v === P.order; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }));
    drawGrid();
    if (homeCard && homeCard.update) try { homeCard.update({ desc: homeDesc() }); } catch (e) { /* ignore */ }
  }
  function addShootOption(title, node) {
    try { if (MC.shell && typeof MC.shell.addShootOption === 'function') return MC.shell.addShootOption(title, node); } catch (e) { console.warn(e); }
    const col = $('#s-shootopts .mcs-opts > div:last-child');
    if (!col) return null;
    const c = el('div', { class: 'mcs-card' }, [el('h3', { text: title }), node]);
    const go = col.querySelector(':scope > button.primary');
    col.insertBefore(c, go || null);
    return c;
  }
  let homeCard = null;
  function homeDesc() { return P.on ? '켜져 있어요 · 카운트다운 동안 포즈를 알려 줘요' : '컷마다 포즈를 알려 줘서 덜 어색해요'; }

  MC.onReady(() => {
    const st = document.createElement('style'); st.id = 'mcp-css'; st.textContent = CSS;
    (document.head || document.body).appendChild(st);
    ensureCard();
    try {
      const mo = new MutationObserver(update);
      const cnt = $('#count'), lab = $('#shotLabel');
      if (cnt) mo.observe(cnt, { childList: true, characterData: true, subtree: true });
      if (lab) mo.observe(lab, { childList: true, characterData: true, subtree: true });
    } catch (e) { /* ignore */ }
    const slotCam = $('#slotCam');
    if (slotCam) slotCam.appendChild(el('div', { class: 'mcx-cam' }, [checkRow('포즈 가이드', 'mcpCamChk')]));
    grid = el('ul', { class: 'mcp-grid', role: 'img' });
    addShootOption('포즈 가이드', el('div', null, [
      checkRow('카운트다운 동안 포즈를 알려 줘요', 'mcpOptChk'),
      el('div', { class: 'small', text: '화면 오른쪽 위에만 보이고 사진에는 들어가지 않아요.' }),
      el('div', { style: 'height:10px' }),
      orderSeg(),
      grid,
      el('div', { class: 'small', text: '금색 테두리는 지금 에디션에만 있는 포즈예요.' })
    ]));
    try {
      if (MC.shell && typeof MC.shell.addHomeCard === 'function') {
        homeCard = MC.shell.addHomeCard({
          id: 'pose', icon: '🙆', title: '포즈 가이드', desc: homeDesc(), order: 41,
          onClick: () => {
            if (!P.on) setOn(true);
            toast('포즈 가이드가 켜져 있어요. 카운트다운 동안 포즈를 알려 줘요');
            const sb = $('#startBtn'); if (sb) sb.click(); else if (MC.goFrame) MC.goFrame();
          }
        });
      }
    } catch (e) { console.warn('[pose] home card', e); }
    syncUI();
  });
  MC.hooks.onShow.push((id) => { if (id === 's-shootopts') drawGrid(); });

  MC.pose = { on: () => P.on, setOn, order: () => P.order, setOrder, list, forShot, svg, _t: { update, POSES, SEQ } };
})();

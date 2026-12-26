// Moment Cut — English UI (i18n). Korean stays the source language: every UI string in the code and markup is Korean,
// and in English this layer swaps it for the English text from js/i18n-en.js (window.MC_I18N_EN, keyed by the exact
// Korean text; {0} {1} / {name} mark the parts a template fills in).
//  - MC.t(koreanText, vars) → the text in the current language, vars filled in ({0}/{name}). Korean in → Korean out in 'ko'.
//  - MC.lang() → 'ko' | 'en';  MC.setLang('ko'|'en') (saved in localStorage 'momentcut:lang', also read by js/billing.js
//    for KRW/USD);  MC.onLang(fn) → unsubscribe; MC.hooks.onLang = [fn(lang)] (modules re-render there).
//  - MC.i18n = {t, lang, setLang, translate(text) → English or null, orig(node|element) → the Korean text, misses(), apply(root)}
//  - A DOM pass (MutationObserver on <html>) swaps text nodes and the attributes aria-label, title, placeholder, alt,
//    aria-description, aria-roledescription, data-tip (+ value on input type=button/submit) as they appear or change, so
//    modules that write Korean straight into the DOM need no changes. The Korean original is kept per node, so switching
//    back to 한국어 restores exactly what was there. Skipped: <script> <style> <textarea>, contenteditable, [translate="no"],
//    [data-no-i18n] subtrees (user-typed text, the language switch itself).
//  - window.alert / confirm / prompt messages are translated too.
// Load order: js/i18n-en.js, js/i18n.js, then the core script (so default cfg texts are made in the right language);
// it also works when loaded after the core (attaches to window.MC then).
// Default: 'momentcut:lang' when set, else ?lang=en|ko, else English when navigator.language doesn't start with 'ko'.
(() => {
  'use strict';
  const KEY = 'momentcut:lang';
  const HANGUL = /[\uAC00-\uD7A3\u3131-\u318E]/;
  const DICT = window.MC_I18N_EN || {};
  const has = Object.prototype.hasOwnProperty;

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  const norm = (l) => (/^ko/i.test(String(l || '')) ? 'ko' : /^en/i.test(String(l || '')) ? 'en' : null);

  function pick() {
    let q = null;
    try { q = norm(new URLSearchParams(location.search).get('lang')); } catch (e) { /* ignore */ }
    if (q) { lsSet(KEY, q); return q; }
    const s = norm(lsGet(KEY));
    if (s) return s;
    const nav = (typeof navigator !== 'undefined' && (navigator.language || (navigator.languages && navigator.languages[0]))) || '';
    // jsdom (the test harnesses) keeps the Korean UI unless a test picks English on purpose.
    if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '')) return 'ko';
    if (!nav) return 'ko';
    return /^ko/i.test(nav) ? 'ko' : 'en';
  }
  let LANG = pick();

  /* ---------------- dictionary + patterns ---------------- */
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const PH = /\{(\w+)\}/g;
  const patterns = [];
  for (const k of Object.keys(DICT)) {
    if (!/\{\w+\}/.test(k)) continue;
    const names = [];
    let lit = 0, re = '^', last = 0;
    k.replace(PH, (m, n, i) => { const part = k.slice(last, i); re += esc(part); lit += part.replace(/\s/g, '').length; re += '([\\s\\S]+?)'; names.push(n); last = i + m.length; return m; });
    const tail = k.slice(last); re += esc(tail) + '$'; lit += tail.replace(/\s/g, '').length;
    if (!lit) continue;
    patterns.push({ k, re: new RegExp(re), names, lit, v: DICT[k], quoted: /["“‘']\{\w+\}["”’']/.test(k), sep: /\s·\s|\n|[.?!]\s/.test(k) });
  }
  patterns.sort((a, b) => b.lit - a.lit);

  // counters after a number: 3장 → 3 photos …
  const COUNT = {
    '장': (n) => n + (n === '1' ? ' photo' : ' photos'), '개': (n) => n, '명': (n) => n + (n === '1' ? ' person' : ' people'),
    '초': (n) => n + ' s', '분': (n) => n + ' min', '시간': (n) => n + ' h', '일': (n) => n + (n === '1' ? ' day' : ' days'),
    '컷': (n) => n + (n === '1' ? ' cut' : ' cuts'), '번': (n) => '#' + n, '번째': (n) => ordinal(n), '대': (n) => n + (n === '1' ? ' device' : ' devices'),
    '칸': (n) => n + (n === '1' ? ' spot' : ' spots'), '쪽': (n) => 'p. ' + n, '회': (n) => n + '×', '살': (n) => n + (n === '1' ? ' year old' : ' years old'),
    '년': (n) => n, '월': (n) => MONTHS[+n - 1] || n, '원': (n) => '₩' + n, '크레딧': (n) => n + ' credits', '개월': (n) => n + ' mo', '주': (n) => n + ' wk'
  };
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function ordinal(n) { const v = Math.abs(parseInt(n, 10)) % 100; const s = v >= 11 && v <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[v % 10] || 'th'; return n + s; }
  const COUNT_RE = new RegExp('^(\\d[\\d,.]*)\\s?(' + Object.keys(COUNT).sort((a, b) => b.length - a.length).join('|') + ')$');
  // 12월 26일 / 2026년 12월 26일 / 오후 3:05
  const DATE_RE = /^(?:(\d{4})년\s?)?(\d{1,2})월\s?(\d{1,2})일(?:\s?\(?([월화수목금토일])\)?)?(?:\s?(오전|오후)\s?(\d{1,2}):(\d{2}))?$/;
  const DOW = { '일': 'Sun', '월': 'Mon', '화': 'Tue', '수': 'Wed', '목': 'Thu', '금': 'Fri', '토': 'Sat' };
  const SEPS = [' · ', ' — ', ' – ', ' / ', ' › ', ' | ', '\n', ' → ', ': ', ', ', ' ('];

  const cache = new Map();
  const missed = new Map();
  const join2 = (a, b) => (a && b && /[A-Za-z0-9)]$/.test(a) && /^[A-Za-z0-9(]/.test(b) ? a + ' ' + b : a + b);

  function lookup(k) {
    if (has.call(DICT, k)) return DICT[k];
    let m = COUNT_RE.exec(k);
    if (m) return COUNT[m[2]](m[1]);
    m = DATE_RE.exec(k);
    if (m) return (m[4] ? DOW[m[4]] + ', ' : '') + MONTHS[+m[2] - 1] + ' ' + (+m[3]) + (m[1] ? ', ' + m[1] : '') + (m[5] ? ', ' + m[6] + ':' + m[7] + (m[5] === '오후' ? ' PM' : ' AM') : '');
    m = /^(\d{4})년\s?(\d{1,2})월$/.exec(k);
    if (m) return MONTHS[+m[2] - 1] + ' ' + m[1];
    return null;
  }
  function fill(v, names, vals) {
    return v.replace(PH, (m, n) => { const i = names.indexOf(n); return i < 0 ? m : vals[i]; });
  }
  function core(s, depth) {
    if (has.call(DICT, s)) return DICT[s];
    if (!HANGUL.test(s)) return s;
    if (depth > 4) return null;
    const c = cache.get(s);
    if (c !== undefined) return c;
    const r = core2(s, depth);
    cache.set(s, r);
    return r;
  }
  // a filled-in part never spans a separator or a sentence end
  const BAD_CAP = /\s·\s|\n|\s—\s|[\uAC00-\uD7A3][.?!]\s/;
  function byPattern(s, depth, loose) {
    for (const p of patterns) {
      if (loose && !(p.lit >= 4 || p.quoted)) continue;
      const m = p.re.exec(s);
      if (!m) continue;
      const vals = [];
      let ok = true;
      for (let i = 1; i < m.length && ok; i++) {
        const g = m[i];
        if (BAD_CAP.test(g) && !p.sep) { ok = false; break; }
        if (HANGUL.test(g)) {
          const t = core(g.trim(), depth + 1);
          if (t == null) { if (loose) vals.push(g); else ok = false; } else vals.push(g.replace(g.trim(), t));
        } else vals.push(g);
      }
      if (ok) return fill(p.v, p.names, vals);
    }
    return null;
  }
  function core2(s, depth) {
    // 1. dates, counters, templates
    let m = lookup(s);
    if (m != null) return m;
    m = byPattern(s, depth, false);
    if (m != null) return m;
    // 3. sentences, then pieces around separators
    const sent = s.split(/(?<=[\uAC00-\uD7A3)"”’'][.?!。]|[.?!][)"”’'])\s+(?=\S)/);
    if (sent.length > 1) {
      const out = [];
      for (const x of sent) { const t = HANGUL.test(x) ? core(x, depth + 1) : x; if (t == null) { out.length = 0; break; } out.push(t); }
      if (out.length) return out.join(' ');
    }
    for (const sep of SEPS) {
      if (s.indexOf(sep) < 0) continue;
      const parts = s.split(sep);
      const out = [];
      let ok = true;
      for (const part of parts) {
        if (!HANGUL.test(part)) { out.push(part); continue; }
        const lead = part.match(/^\s*/)[0], trail = part.match(/\s*$/)[0];
        const t = core(part.trim(), depth + 1);
        if (t == null) { ok = false; break; }
        out.push(lead + t + trail);
      }
      if (ok) return out.join(sep);
    }
    // 4. decoration around the Korean (emoji, numbers, brackets, quotes)
    m = /^([^\uAC00-\uD7A3\u3131-\u318E]*)([\s\S]*?[\uAC00-\uD7A3\u3131-\u318E])([^\uAC00-\uD7A3\u3131-\u318E]*)$/.exec(s);
    if (m && (m[1] || m[3])) {
      // try the Korean with as much of the surrounding marks as the dictionary knows ("(…)", "…!", "3장 …")
      const L = m[1], R = m[3], mid = m[2];
      for (let i = Math.max(0, L.length - 8); i <= L.length; i++) {
        for (let j = Math.min(R.length, 8); j >= 0; j--) {
          if (i === L.length && j === 0) continue;
          const key = (L.slice(i) + mid + R.slice(0, j)).trim();
          const t = lookup(key);
          if (t != null) return join2(join2(L.slice(0, i), t), R.slice(j));
        }
      }
      const t = core(mid.trim(), depth + 1);
      if (t != null) return join2(join2(L, t), R);
    }
    // 6. Korean runs inside other text ("Google로 로그인했어요", "사진 3장 · 2분 전")
    const runs = s.split(/(\d[\d,.]*\s?[\uAC00-\uD7A3]+|[\uAC00-\uD7A3\u3131-\u318E][\uAC00-\uD7A3\u3131-\u318E\s]*[\uAC00-\uD7A3\u3131-\u318E]|[\uAC00-\uD7A3\u3131-\u318E])/);
    if (runs.length > 1) {
      let out = '', ok = true;
      for (const x of runs) {
        if (!x) continue;
        if (!HANGUL.test(x)) { out += x; continue; }
        const t = core(x.trim(), depth + 1);
        if (t == null) { ok = false; break; }
        out = join2(out, t);
      }
      if (ok && !HANGUL.test(out)) return out;
    }
    // 7. short labels: the longest known word groups ("베이직 7일 이용권 테스트 결제")
    const words = s.split(/\s+/);
    if (words.length > 1 && words.length <= 6) {
      const out = [];
      let i = 0;
      while (i < words.length) {
        let hit = null, j = words.length;
        for (; j > i; j--) { const ph = words.slice(i, j).join(' '); hit = HANGUL.test(ph) ? lookup(ph) : ph; if (hit != null) break; }
        if (hit == null) { out.length = 0; break; }
        if (hit) out.push(hit);
        i = j;
      }
      if (i >= words.length && out.length) return out.join(' ');
    }
    // 8. templates whose filled-in part is the user's own text ("송년회" 행사를 지울까요?)
    return byPattern(s, depth, true);
  }
  // English for a Korean UI text, or null when the dictionary can't cover it
  function translate(text) {
    if (text == null) return null;
    const s = String(text);
    if (!HANGUL.test(s)) return s;
    const lead = s.match(/^\s*/)[0], trail = s.length > lead.length ? s.match(/\s*$/)[0] : '';
    const t = core(s.slice(lead.length, s.length - trail.length), 0);
    if (t == null) { if (missed.size < 2000) missed.set(s.trim(), (missed.get(s.trim()) || 0) + 1); return null; }
    return lead + t + trail;
  }
  function t(s, vars) {
    let out = s == null ? '' : String(s);
    if (LANG === 'en') { const r = translate(out); if (r != null) out = r; }
    if (vars != null && typeof vars === 'object') {
      out = out.replace(PH, (m, k) => (has.call(vars, k) ? String(vars[k]) : m));
    }
    return out;
  }

  /* ---------------- DOM pass ---------------- */
  const ATTRS = ['aria-label', 'title', 'placeholder', 'alt', 'aria-description', 'aria-roledescription', 'data-tip', 'value'];
  const TXT = new WeakMap();   // text node → {orig, tr}
  const ATT = new WeakMap();   // element → {attr: {orig, tr}}
  const SKIP_TAG = /^(SCRIPT|STYLE|TEXTAREA|NOSCRIPT|TEMPLATE)$/;
  function skipEl(el) {
    for (let e = el; e && e.nodeType === 1; e = e.parentNode) {
      if (SKIP_TAG.test(e.nodeName)) return true;
      if (e.isContentEditable || (e.getAttribute && (e.getAttribute('translate') === 'no' || e.hasAttribute('data-no-i18n')))) return true;
    }
    return false;
  }
  function doText(n) {
    const v = n.nodeValue;
    const r = TXT.get(n);
    if (r && v === r.tr) { if (LANG !== 'en') { n.nodeValue = r.orig; } return; }
    if (LANG !== 'en') { if (r) TXT.delete(n); return; }
    if (!v || !HANGUL.test(v)) { if (r) TXT.delete(n); return; }
    if (skipEl(n.parentNode)) return;
    let tr = translate(v);
    if (tr == null || tr === v) return;
    tr = spaced(n, v, tr);
    TXT.set(n, { orig: v, tr });
    n.nodeValue = tr;
  }
  // Korean particles stick to the word before (<kbd>Space</kbd>로 …); English needs a space there
  const INLINE = /^(KBD|B|STRONG|I|EM|A|SPAN|CODE|SMALL|U|MARK|SUB|SUP|TIME|Q|ABBR)$/;
  function spaced(n, v, tr) {
    const p = n.previousSibling, x = n.nextSibling;
    if (!/^\s/.test(v) && /^[A-Za-z0-9(“"‘']/.test(tr) && p &&
      ((p.nodeType === 1 && INLINE.test(p.nodeName) && /[A-Za-z0-9.,!?)”"’']$/.test(p.textContent || '')) || (p.nodeType === 3 && /[A-Za-z0-9.,!?)]$/.test(p.nodeValue)))) tr = ' ' + tr;
    if (!/\s$/.test(v) && /[A-Za-z0-9.,!?:)”"’']$/.test(tr) && x && x.nodeType === 1 && INLINE.test(x.nodeName) && /^[A-Za-z0-9(“"‘']/.test((x.textContent || '').trim())) tr += ' ';
    return tr;
  }
  function attrOK(el, a) {
    if (a !== 'value') return true;
    return el.nodeName === 'INPUT' && /^(button|submit|reset)$/i.test(el.type || '');
  }
  function doAttr(el, a) {
    if (!attrOK(el, a)) return;
    const v = el.getAttribute(a);
    let m = ATT.get(el);
    const r = m && m[a];
    if (r && v === r.tr) { if (LANG !== 'en') el.setAttribute(a, r.orig); return; }
    if (LANG !== 'en') { if (r) delete m[a]; return; }
    if (!v || !HANGUL.test(v)) { if (r) delete m[a]; return; }
    if (el.nodeName === 'TEXTAREA' ? skipEl(el.parentNode) : skipEl(el)) return;   // a textarea's placeholder is UI, its text isn't
    const tr = translate(v);
    if (tr == null || tr === v) return;
    if (!m) { m = {}; ATT.set(el, m); }
    m[a] = { orig: v, tr };
    el.setAttribute(a, tr);
  }
  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) { doText(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1) {
      if (root.nodeName === 'SCRIPT' || root.nodeName === 'STYLE') return;
      for (const a of ATTRS) if (root.hasAttribute(a)) doAttr(root, a);
      if (skipEl(root)) return;
    }
    const doc = root.ownerDocument || root;
    const tw = doc.createTreeWalker(root, 1 | 4, {
      acceptNode: (n) => (n.nodeType === 1 && (SKIP_TAG.test(n.nodeName) || n.hasAttribute('data-no-i18n') || n.getAttribute('translate') === 'no') ? 2 : 1)
    });
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      if (n.nodeType === 3) doText(n);
      else for (const a of ATTRS) if (n.hasAttribute(a)) doAttr(n, a);
    }
  }
  let obs = null;
  function observe() {
    if (obs || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
    obs = new MutationObserver((list) => {
      if (LANG !== 'en') return;
      for (const r of list) {
        if (r.type === 'childList') r.addedNodes.forEach(walk);
        else if (r.type === 'characterData') doText(r.target);
        else if (r.type === 'attributes') doAttr(r.target, r.attributeName);
      }
    });
    obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  function apply(root) { walk(root || document.documentElement); }
  function restore() {
    if (typeof document === 'undefined') return;
    const tw = document.createTreeWalker(document.documentElement, 1 | 4);
    for (let n = tw.currentNode; n; n = tw.nextNode()) {
      if (n.nodeType === 3) { const r = TXT.get(n); if (r) { if (n.nodeValue === r.tr) n.nodeValue = r.orig; TXT.delete(n); } }
      else if (n.nodeType === 1) { const m = ATT.get(n); if (m) { for (const a of Object.keys(m)) if (n.getAttribute(a) === m[a].tr) n.setAttribute(a, m[a].orig); ATT.delete(n); } }
    }
  }
  // the Korean text of a node/element as the code wrote it
  function orig(x) {
    if (!x) return '';
    if (x.nodeType === 3) { const r = TXT.get(x); return r && x.nodeValue === r.tr ? r.orig : x.nodeValue; }
    if (x.nodeType === 1) {
      let s = '';
      const tw = x.ownerDocument.createTreeWalker(x, 4);
      for (let n = tw.nextNode(); n; n = tw.nextNode()) s += orig(n);
      return s;
    }
    return '';
  }

  /* ---------------- dialogs ---------------- */
  function wrapDialogs() {
    if (typeof window === 'undefined' || window.__mcI18nDialogs) return;
    window.__mcI18nDialogs = true;
    ['alert', 'confirm', 'prompt'].forEach((k) => {
      const f = window[k];
      if (typeof f !== 'function') return;
      window[k] = function (msg, ...rest) { return f.call(window, LANG === 'en' && msg != null ? t(String(msg)) : msg, ...rest); };
    });
    // share sheet / clipboard texts that modules build in Korean
    try {
      const N = window.navigator;
      if (N && typeof N.share === 'function' && !N.share.__mcI18n) {
        const sh = N.share.bind(N);
        const w = function (d) { if (LANG === 'en' && d && typeof d === 'object') { d = Object.assign({}, d); if (typeof d.title === 'string') d.title = t(d.title); if (typeof d.text === 'string') d.text = d.text.split('\n').map((x) => t(x)).join('\n'); } return sh(d); };
        w.__mcI18n = true;
        Object.defineProperty(N, 'share', { configurable: true, writable: true, value: w });
      }
      const C = N && N.clipboard;
      if (C && typeof C.writeText === 'function' && !C.writeText.__mcI18n) {
        const wt = C.writeText.bind(C);
        const w2 = function (s) { return wt(LANG === 'en' && typeof s === 'string' ? s.split('\n').map((x) => t(x)).join('\n') : s); };
        w2.__mcI18n = true;
        try { Object.defineProperty(C, 'writeText', { configurable: true, writable: true, value: w2 }); } catch (e) { /* read-only clipboard */ }
      }
    } catch (e) { /* ignore */ }
  }

  /* ---------------- switching ---------------- */
  const listeners = new Set();
  function setHtmlLang() { try { document.documentElement.lang = LANG; } catch (e) { /* ignore */ } }
  function setLang(l) {
    l = norm(l) || 'ko';
    lsSet(KEY, l);
    if (l === LANG) return LANG;
    LANG = l;
    setHtmlLang();
    if (LANG === 'en') apply(); else restore();
    const MC = window.MC;
    const fns = [...listeners].concat(MC && MC.hooks && Array.isArray(MC.hooks.onLang) ? MC.hooks.onLang : []);
    for (const f of fns) { try { f(LANG); } catch (e) { console.warn('[i18n] onLang', e); } }
    if (LANG === 'en') apply();
    return LANG;
  }
  function onLang(fn) { if (typeof fn === 'function') listeners.add(fn); return () => listeners.delete(fn); }

  const API = { t, lang: () => LANG, setLang, onLang, translate: (s) => (s == null ? null : translate(s)), orig, apply,
    misses: () => [...missed.keys()], dict: DICT, ordinal, _patterns: patterns };
  window.MCI18N = API;

  function attach(MC) {
    if (!MC || MC.i18n === API) return;
    MC.i18n = API; MC.t = t; MC.lang = API.lang; MC.setLang = setLang; MC.onLang = onLang;
    if (MC.hooks && !Array.isArray(MC.hooks.onLang)) MC.hooks.onLang = [];
    if (typeof MC.onReady === 'function') MC.onReady(mountUI);
  }
  API.attach = attach;
  if (window.MC) attach(window.MC);

  /* ---------------- settings page + home toggle ---------------- */
  let ui = null;
  function mountUI() {
    const MC = window.MC;
    if (ui || !MC || !MC.shell || typeof MC.shell.addSettingsSection !== 'function') return;
    if (!document.getElementById('mci18nCss')) {
      const st = document.createElement('style'); st.id = 'mci18nCss';
      st.textContent = '.mci-seg{display:flex;gap:8px;flex-wrap:wrap}.mci-seg button{min-height:44px;min-width:120px;flex:1 1 0;border-radius:12px;border:1px solid var(--line,rgba(255,255,255,.16));' +
        'background:transparent;color:inherit;font:inherit;font-size:15px;cursor:pointer}.mci-seg button[aria-pressed="true"]{border-color:var(--gold,#f2c14e);color:var(--gold,#f2c14e);' +
        'box-shadow:inset 0 0 0 1px var(--gold,#f2c14e)}.mci-seg button:focus-visible,.mci-hdr:focus-visible{outline:2px solid var(--gold,#f2c14e);outline-offset:2px}' +
        '.mci-note{margin:10px 0 0;color:var(--muted,#b9c3d6);font-size:13px}.mci-hdr{min-width:44px;min-height:44px;padding:0 10px;font-size:13px;letter-spacing:.02em}' +
        'body:not(.mci-home) .mci-hdr{display:none}@media (prefers-reduced-motion:reduce){.mci-seg button{transition:none}}';
      document.head.appendChild(st);
    }
    const seg = document.createElement('div');
    seg.className = 'mci-seg'; seg.setAttribute('role', 'group'); seg.setAttribute('data-no-i18n', '');
    seg.setAttribute('aria-label', 'Language · 언어');
    const mk = (l, label) => {
      const b = document.createElement('button'); b.type = 'button'; b.lang = l; b.textContent = label; b.dataset.lang = l;
      b.addEventListener('click', () => setLang(l)); seg.appendChild(b); return b;
    };
    mk('ko', '한국어'); mk('en', 'English');
    const note = document.createElement('p'); note.className = 'mci-note'; note.textContent = '사진에 직접 적은 글자는 바뀌지 않아요.';
    const box = document.createElement('div'); box.appendChild(seg); box.appendChild(note);
    const sync = () => { seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === LANG))); };
    try { MC.shell.addSettingsSection('언어', box, { group: 'device', icon: 'lang', order: 5, value: () => (LANG === 'en' ? 'English' : '한국어') }); } catch (e) { console.warn('[i18n] settings', e); }
    // small 한/EN switch in the header, on the home screens only
    const slot = document.getElementById('slotHeader');
    let hb = null;
    if (slot) {
      hb = document.createElement('button');
      hb.type = 'button'; hb.className = 'iconbtn mci-hdr'; hb.setAttribute('data-no-i18n', '');
      hb.addEventListener('click', () => setLang(LANG === 'en' ? 'ko' : 'en'));
      slot.appendChild(hb);
    }
    const syncHdr = () => {
      if (!hb) return;
      hb.textContent = LANG === 'en' ? '한' : 'EN';
      hb.lang = LANG === 'en' ? 'ko' : 'en';
      hb.setAttribute('aria-label', LANG === 'en' ? '한국어로 보기 (Korean)' : 'View in English (영어)');
      hb.title = hb.getAttribute('aria-label');
    };
    const home = (id) => { try { document.body.classList.toggle('mci-home', id === 's-edition' || id === 's-intro'); } catch (e) { /* ignore */ } };
    if (MC.hooks && Array.isArray(MC.hooks.onShow)) MC.hooks.onShow.push(home);
    const act = document.querySelector('.screen.active');
    home(act && act.id);
    onLang(() => {
      sync(); syncHdr();
      try { MC.shell.update && MC.shell.update(); } catch (e) { /* ignore */ }
      try { MC.pricing && MC.pricing.refresh && MC.pricing.refresh(); } catch (e) { /* ignore */ }   // KRW/USD follows the language
    });
    sync(); syncHdr();
    ui = { seg, hb };
  }

  setHtmlLang();
  wrapDialogs();
  if (typeof document !== 'undefined') {
    if (LANG === 'en') { try { apply(); } catch (e) { console.warn('[i18n] apply', e); } }
    observe();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { if (LANG === 'en') apply(); });
  }
})();

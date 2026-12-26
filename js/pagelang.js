// Moment Cut — 한국어 / English switch for the static pages (pricing, terms, privacy, support).
// Same choice as the app: ?lang=en|ko, else localStorage 'momentcut:lang', else English when the browser language
// isn't Korean. Korean shows the page exactly as before (Korean first, English below); English hides the blocks marked
// data-pl="ko" and shows the English part (lang="en" / data-pl="en"). The nav link #plSwitch flips it.
// On pricing.html js/i18n.js also loads; there the switch goes through MCI18N.setLang so the plan table follows.
(() => {
  'use strict';
  const KEY = 'momentcut:lang';
  const norm = (l) => (/^ko/i.test(String(l || '')) ? 'ko' : /^en/i.test(String(l || '')) ? 'en' : null);
  const get = () => { try { return localStorage.getItem(KEY); } catch (e) { return null; } };
  const set = (v) => { try { localStorage.setItem(KEY, v); } catch (e) { /* private mode */ } };
  function pick() {
    let q = null;
    try { q = norm(new URLSearchParams(location.search).get('lang')); } catch (e) { /* ignore */ }
    if (q) { set(q); return q; }
    const s = norm(get());
    if (s) return s;
    const nav = (navigator.language || (navigator.languages && navigator.languages[0]) || '') + '';
    return !nav || /^ko/i.test(nav) ? 'ko' : 'en';
  }
  const NAV = { '요금제': 'Pricing', '개인정보': 'Privacy', '이용약관': 'Terms', '고객지원': 'Support' };
  const TITLE = { '요금제': 'Pricing', '이용약관': 'Terms of Use', '개인정보 처리방침': 'Privacy Policy', '고객지원': 'Support' };
  const navKo = new Map();
  let titleKo = null;
  function apply(l) {
    const en = l === 'en';
    document.documentElement.lang = en ? 'en' : 'ko';
    document.querySelectorAll('[data-pl="ko"]').forEach((el) => { el.hidden = en; });
    document.querySelectorAll('[data-pl="en"]').forEach((el) => { el.hidden = false; });
    document.querySelectorAll('nav a:not(#plSwitch)').forEach((a) => {
      if (!navKo.has(a)) navKo.set(a, a.textContent);
      const ko = navKo.get(a);
      a.textContent = en && NAV[ko] ? NAV[ko] : ko;
    });
    if (!window.MCI18N) {   // pricing.html: js/i18n.js translates the title itself
      if (titleKo == null) titleKo = document.title;
      const base = titleKo.split(' · ')[0];
      document.title = en && TITLE[base] ? TITLE[base] + ' · Moment Cut' : titleKo;
    }
    const sw = document.getElementById('plSwitch');
    if (sw) {
      sw.textContent = en ? '한국어' : 'English';
      sw.lang = en ? 'ko' : 'en';
      sw.href = '?lang=' + (en ? 'ko' : 'en') + (location.hash || '');
      sw.setAttribute('aria-label', en ? '한국어로 보기' : 'View in English');
    }
  }
  let LANG = pick();
  function setLang(l) {
    LANG = norm(l) || 'ko';
    set(LANG);
    if (window.MCI18N && typeof window.MCI18N.setLang === 'function') window.MCI18N.setLang(LANG);
    apply(LANG);
    try { history.replaceState(null, '', location.pathname + location.hash); } catch (e) { /* ignore */ }
  }
  function remountPlans() {
    const plans = document.getElementById('plans');
    if (plans && window.MCPricing && window.MCPricing.mountPage) { try { plans.textContent = ''; window.MCPricing.mountPage(plans); } catch (er) { /* ignore */ } }
  }
  function init() {
    apply(LANG);
    remountPlans();   // currency follows the language picked here (?lang=)
    const sw = document.getElementById('plSwitch');
    if (sw) sw.addEventListener('click', (e) => { e.preventDefault(); setLang(LANG === 'en' ? 'ko' : 'en'); remountPlans(); });
  }
  window.MCPageLang = { lang: () => LANG, setLang };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();

/* Moment Cut service worker (web / installed PWA only; never shipped inside the Capacitor app).
 *
 * Bump VERSION on every deploy that changes lib/*, icons/* or this list. Pages and js/* are network-first,
 * so they are always fresh when online even without a bump; the bump is what shows the
 * "새 버전이 있어요 · 새로고침" toast (js/pwa.js) and clears old caches.
 *
 * Rules
 *  - Only same-origin GET requests inside this worker's scope are handled. Everything else (fonts.googleapis.com,
 *    fonts.gstatic.com, Firebase/Google APIs, the Cloudflare Worker API, PeerJS signalling, TURN, Kakao, analytics,
 *    POST/PUT, Range/media requests) goes straight to the network: no respondWith, nothing cached.
 *  - Page navigations and *.html: network-first (4 s timeout), cached copy when offline.
 *    A navigation with a query string (?get=, ?demo, ?join=, ?ticket=, ?error= …) is never written to the cache;
 *    offline it falls back to the cached app shell.
 *  - js/*.js: network-first too (the modules and index.html must match), cached copy when offline.
 *  - lib/*, icons/*, images, manifest, and anything requested with ?v=…: cache-first, refreshed in the background.
 *  - Only complete 200 "basic" responses are stored.
 */
'use strict';

const VERSION = '2026-12-26.9';
const PREFIX = 'momentcut-';
const CACHE = PREFIX + VERSION;

// Paths relative to the worker's scope (e.g. https://shrlak.github.io/momentcut/).
const SHELL = 'index.html';
const PRECACHE_REQUIRED = [SHELL];
const PRECACHE_OPTIONAL = [
  'manifest.webmanifest',
  'lib/qrcode.js', 'lib/peerjs.min.js', 'lib/firebase.js', 'lib/gifenc.js',
  'js/i18n-en.js', 'js/i18n.js', 'js/pagelang.js', 'js/config.js', 'js/backend-config.js', 'js/backend.js', 'js/auth.js', 'js/billing.js', 'js/studio.js', 'js/frametab.js',
  'js/event.js', 'js/gallery.js', 'js/duo.js', 'js/native.js', 'js/library.js', 'js/shell.js', 'js/pwa.js',
  'js/motion.js', 'js/pose.js', 'js/message.js', 'js/eventkit.js',
  'js/photofx.js', 'js/doodle.js', 'js/gesture.js', 'js/remote.js', 'js/flipbook.js', 'js/outfit.js', 'js/tilt.js', 'js/stamp.js', 'js/pet.js', 'js/cards.js', 'js/relay.js', 'js/gift.js', 'js/capsule.js', 'js/ouralbum.js', 'js/wallet.js', 'js/account.js', 'js/market.js', 'js/pricing.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-192.png', 'icons/maskable-512.png',
  'icons/apple-touch-icon.png', 'icons/favicon-32.png',
  'privacy.html', 'terms.html', 'support.html', 'pricing.html'
];

const NET_TIMEOUT_MS = 4000;

const scopeURL = () => new URL(self.registration ? self.registration.scope : './', self.location.href);
const abs = (p) => new URL(p, scopeURL()).href;

// Exposed for tests (self.__mc). Pure function: decides what to do with a request.
function route(req) {
  let url;
  try { url = new URL(req.url); } catch (e) { return 'bypass'; }
  if (req.method !== 'GET') return 'bypass';
  if (url.origin !== self.location.origin) return 'bypass';                 // fonts, Firebase, Worker API, PeerJS, TURN …
  const scope = scopeURL();
  if (!url.pathname.startsWith(scope.pathname)) return 'bypass';            // other sites on the same github.io origin
  if (req.headers && req.headers.get && req.headers.get('range')) return 'bypass';
  if (req.cache === 'no-store') return 'bypass';
  const rel = url.pathname.slice(scope.pathname.length);
  if (rel === 'sw.js' || rel.startsWith('__/') || rel.startsWith('api/')) return 'bypass';
  const isNav = req.mode === 'navigate' || rel === '' || /\.html?$/.test(rel);
  if (isNav) return url.search ? 'page-nostore' : 'page';
  if (/^js\/.+\.js$/.test(rel) && !url.searchParams.has('v')) return 'network-first';
  if (/^lib\/mediapipe\//.test(rel)) return 'cache-static';               // ~20 MB, fixed version: never re-download in the background
  if (url.searchParams.has('v')) return 'cache-first';
  if (/^(lib|icons)\//.test(rel) || /\.(png|jpe?g|webp|gif|svg|ico|webmanifest|woff2?|mp3|m4a|ogg)$/.test(rel)) return 'cache-first';
  return 'network-first';
}

function storable(res) {
  return res && res.status === 200 && res.type === 'basic' && !res.redirected;
}

async function put(req, res) {
  if (!storable(res)) return;
  try { const c = await caches.open(CACHE); await c.put(req, res); } catch (e) { /* quota etc. */ }
}

function fetchWithTimeout(req, ms) {
  return new Promise((resolve, reject) => {
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; reject(new Error('timeout')); } }, ms);
    fetch(req).then((r) => { if (!done) { done = true; clearTimeout(t); resolve(r); } },
                    (e) => { if (!done) { done = true; clearTimeout(t); reject(e); } });
  });
}

async function fromCache(req, opts) {
  const c = await caches.open(CACHE);
  return c.match(req, opts);
}

async function shellFallback() {
  const c = await caches.open(CACHE);
  return (await c.match(abs(SHELL))) || (await c.match(abs('./')));
}

async function page(req, store) {
  try {
    const res = await fetchWithTimeout(req, NET_TIMEOUT_MS);
    if (store) {
      // The scope root and index.html are the same document: keep one copy under index.html.
      const u = new URL(req.url);
      const key = u.pathname === scopeURL().pathname ? abs(SHELL) : req;
      put(key, res.clone());
    }
    return res;
  } catch (e) {
    const hit = store ? (await fromCache(req, { ignoreSearch: false })) : null;
    return hit || (await shellFallback()) || offline();
  }
}

async function networkFirst(req) {
  try {
    const res = await fetchWithTimeout(req, NET_TIMEOUT_MS);
    put(req, res.clone());
    return res;
  } catch (e) {
    return (await fromCache(req)) || offline(true);
  }
}

async function cacheFirst(req, event) {
  const hit = await fromCache(req);
  const refresh = fetch(req).then((res) => { put(req, res.clone()); return res; });
  if (hit) {
    if (event && event.waitUntil) event.waitUntil(refresh.catch(() => {}));
    else refresh.catch(() => {});
    return hit;
  }
  try { return await refresh; } catch (e) { return offline(true); }
}

async function cacheStatic(req) {
  const hit = await fromCache(req);
  if (hit) return hit;
  try { const res = await fetch(req); if (res && res.ok) put(req, res.clone()); return res; } catch (e) { return offline(true); }
}

function offline(asset) {
  if (asset) return new Response('', { status: 504, statusText: 'offline' });
  return new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Moment Cut</title><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#0b1230;' +
    'color:#f7f3ec;font-family:system-ui,sans-serif;text-align:center"><div><p style="font-size:20px">인터넷에 연결되어 있지 않아요</p>' +
    '<p style="color:#b6bdd5">연결한 뒤 다시 열어 주세요.</p></div>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const c = await caches.open(CACHE);
    // index.html must be there; a missing optional file must not break the install.
    await c.addAll(PRECACHE_REQUIRED.map((p) => new Request(abs(p), { cache: 'reload' })));
    await Promise.allSettled(PRECACHE_OPTIONAL.map(async (p) => {
      const res = await fetch(new Request(abs(p), { cache: 'reload' }));
      if (storable(res)) await c.put(abs(p), res);
    }));
    // No skipWaiting here: an update waits until the user taps 새로고침 (js/pwa.js sends SKIP_WAITING),
    // so a page in the middle of a shoot never gets new code under it.
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)));
    if (self.registration.navigationPreload) { try { await self.registration.navigationPreload.disable(); } catch (e) {} }
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  const d = event.data || {};
  if (d.type === 'SKIP_WAITING') self.skipWaiting();
  else if (d.type === 'VERSION' && event.ports && event.ports[0]) event.ports[0].postMessage({ version: VERSION });
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const r = route(req);
  if (r === 'bypass') return;                         // browser handles it normally
  if (r === 'page') event.respondWith(page(req, true));
  else if (r === 'page-nostore') event.respondWith(page(req, false));
  else if (r === 'network-first') event.respondWith(networkFirst(req));
  else if (r === 'cache-first') event.respondWith(cacheFirst(req, event));
  else if (r === 'cache-static') event.respondWith(cacheStatic(req));
});

self.__mc = { route, VERSION, CACHE, PRECACHE_REQUIRED, PRECACHE_OPTIONAL };

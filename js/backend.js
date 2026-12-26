// Moment Cut backend client: Firebase Auth session, Worker calls, server-issued TURN credentials and rooms.
// Loads after the core script, lib/firebase.js (window.MCFirebase) and js/backend-config.js; before js/auth.js and
// the feature modules. Server: server/ (Cloudflare Worker), setup: firebase/README.md.
//
// Public API (all safe to call when the backend is NOT configured):
//   MC.backend.configured            → boolean (Firebase config + API_BASE set and lib/firebase.js loaded)
//   MC.backend.session()             → Promise<{access_token, user}>  (signs in anonymously if there is no user yet)
//   MC.backend.user()                → current user or null (sync): {id, is_anonymous, provider, name, email, photo}
//   MC.backend.onUser(fn)            → fn(user|null, event) now and on every auth change; returns unsubscribe
//   MC.backend.invoke(name, body)    → Promise<json>, throws MC.backend.BackendError {code, status, retryAfter}
//   MC.getIceServers({force})        → Promise<RTCIceServer[]>  (Cloudflare TURN via the Worker, cached ~1 h)
//   MC.rooms.available()             → boolean
//   MC.rooms.create(kind)            → Promise<Room>  kind 'duo' | 'gallery' | 'remote'; Room {id, code, peerId, kind, expiresAt, renew(), close()}
//   MC.rooms.join(code, kind)        → Promise<{peerId, kind, expiresAt}>
// Error codes: not_configured, network, timeout, auth, rate_limited, not_found, room_full, entitlement_required,
//              bad_request, server.
(() => {
  'use strict';
  const MC = window.MC;
  if (!MC) return;
  const CFG = window.MC_BACKEND || {};
  const FB = CFG.FIREBASE || {};
  const F = window.MCFirebase;
  const isSet = (v) => typeof v === 'string' && v.length > 0 && v !== 'REPLACE_ME';
  const Cap = window.Capacitor;
  const native = (() => { try { return !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform()); } catch (e) { return false; } })();
  const dbg = (...a) => { if (CFG.DEBUG) console.log('[backend]', ...a); };
  const now = () => Date.now();
  const KINDS = ['duo', 'gallery', 'remote'];
  // Calls the Worker also accepts without a session (event guests whose anonymous sign-up Firebase refused).
  const GUEST_OK = new Set(['turn-credentials', 'room-join', 'auth-redeem']);

  class BackendError extends Error {
    constructor(code, message, status, extra) {
      super(message || code);
      this.name = 'BackendError';
      this.code = code;
      this.status = status || 0;
      Object.assign(this, extra || {});
    }
  }

  /* ---------- login results left in the URL by the Worker (web Kakao login): read once, then strip ---------- */
  function readUrlAuth() {
    if (native) return { error: null, ticket: null };
    try {
      const q = new URLSearchParams(location.search);
      const err = q.get('mc_auth_error'), ticket = q.get('mc_ticket');
      if (!err && !ticket) return { error: null, ticket: null };
      q.delete('mc_auth_error'); q.delete('mc_ticket');
      const qs = q.toString();
      try { history.replaceState(history.state, '', location.pathname + (qs ? '?' + qs : '') + location.hash); } catch (e) { /* ignore */ }
      return { error: err ? { code: err } : null, ticket: ticket && /^[A-Za-z0-9_-]{43}$/.test(ticket) ? ticket : null };
    } catch (e) { return { error: null, ticket: null }; }
  }
  const urlAuth = readUrlAuth();

  /* ---------- Firebase ---------- */
  let app = null, auth = null, reason = '';
  if (!isSet(FB.apiKey) || !isSet(FB.projectId) || !isSet(FB.authDomain)) reason = 'js/backend-config.js has no FIREBASE config';
  else if (!isSet(CFG.API_BASE)) reason = 'js/backend-config.js has no API_BASE';
  else if (!F || typeof F.initializeApp !== 'function') reason = 'lib/firebase.js did not load';
  else {
    try {
      app = F.initializeApp({ apiKey: FB.apiKey, authDomain: FB.authDomain, projectId: FB.projectId, appId: isSet(FB.appId) ? FB.appId : undefined }, 'moment-cut');
      // initializeAuth (not getAuth) without a popup/redirect resolver: nothing is loaded from authDomain at start-up,
      // and the native WebView never touches the popup iframe. js/auth.js passes the resolver to signInWithPopup on the web.
      auth = F.initializeAuth(app, { persistence: [F.indexedDBLocalPersistence, F.browserLocalPersistence] });
      try { auth.languageCode = window.MC && typeof window.MC.lang === 'function' && window.MC.lang() === 'en' ? 'en' : 'ko'; } catch (e) { /* ignore */ }
    } catch (e) { reason = 'Firebase init failed: ' + (e && e.message); app = null; auth = null; }
  }
  const configured = !!auth;
  const base = configured ? String(CFG.API_BASE).replace(/\/+$/, '') : '';
  if (!configured) console.info('[backend] not configured (' + reason + '). Running without login and server rooms; TURN uses ' + (CFG.METERED_FALLBACK ? 'the temporary Metered fallback.' : 'STUN only.'));

  let fetchImpl = null;                       // test hook
  const doFetch = (...a) => (fetchImpl || window.fetch).apply(window, a);

  /* ---------- user ---------- */
  const PROV = { 'google.com': 'google', 'apple.com': 'apple' };
  let currentUser = null, currentKey = '';
  const userCbs = new Set();
  const claimCache = new Map();               // uid → mc_provider claim (custom-token users)
  const keyOf = (m) => (m ? [m.id, m.is_anonymous, m.provider, m.name, m.photo].join('|') : '');
  async function mapUser(u) {
    if (!u) return null;
    let provider = null;
    const pd = (u.providerData || []).map((p) => PROV[p && p.providerId]).filter(Boolean);
    if (pd.length) provider = pd[pd.length - 1];
    else if (!u.isAnonymous) {
      if (!claimCache.has(u.uid)) {
        try { const r = await F.getIdTokenResult(u); claimCache.set(u.uid, (r && r.claims && r.claims.mc_provider) || null); } catch (e) { /* offline */ }
      }
      provider = claimCache.get(u.uid) || null;
    }
    return { id: u.uid, is_anonymous: !!u.isAnonymous, provider, name: u.displayName || '', email: u.email || '', photo: u.photoURL || '', _fb: u };
  }
  function emitUser(user, event) {
    const key = keyOf(user);
    if (key === currentKey && event !== 'REFRESH') return;
    currentKey = key;
    currentUser = user;
    userCbs.forEach((fn) => { try { fn(currentUser, event); } catch (e) { console.warn('[backend] onUser', e); } });
  }
  let ready = Promise.resolve();
  if (auth) {
    ready = (auth.authStateReady ? auth.authStateReady() : Promise.resolve())
      .then(async () => { currentUser = await mapUser(auth.currentUser); currentKey = keyOf(currentUser); })
      .catch(() => {});
    // onIdTokenChanged also fires on linkWithCredential / updateProfile (onAuthStateChanged doesn't).
    F.onIdTokenChanged(auth, (u) => { mapUser(u).then((m) => emitUser(m, u ? 'SIGNED_IN' : 'SIGNED_OUT')); });
  }
  async function refreshUser() {
    if (!auth) return null;
    const m = await mapUser(auth.currentUser);
    emitUser(m, 'REFRESH');
    return m;
  }

  function authCode(e) {
    const c = String((e && e.code) || '');
    if (/too-many-requests|quota-exceeded/.test(c)) return 'rate_limited';
    if (/network-request-failed|timeout/.test(c)) return 'network';
    return 'auth';
  }

  let anonP = null;
  async function session(opts) {
    if (!auth) throw new BackendError('not_configured', 'backend not configured');
    const allowAnon = !(opts && opts.anonymous === false) && CFG.ANONYMOUS_SIGNIN !== false;
    await ready;
    let u = auth.currentUser;
    if (!u) {
      if (!allowAnon) return null;
      if (!anonP) {
        anonP = F.signInAnonymously(auth).then((r) => { dbg('anonymous session', r.user && r.user.uid); return r.user; })
          .catch((e) => { throw new BackendError(authCode(e), e && e.message, 0, { firebaseCode: e && e.code }); })
          .finally(() => { anonP = null; });
      }
      u = await anonP;
    }
    let token;
    try { token = await F.getIdToken(u, !!(opts && opts.forceRefresh)); }
    catch (e) { throw new BackendError(authCode(e), e && e.message, 0, { firebaseCode: e && e.code }); }
    return { access_token: token, user: (currentUser && currentUser.id === u.uid) ? currentUser : await mapUser(u) };
  }

  /* ---------- Worker calls ---------- */
  async function callOnce(name, body, accessToken) {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const t = ctl ? setTimeout(() => ctl.abort(), CFG.TIMEOUT_MS || 12000) : 0;
    let res;
    const headers = { 'Content-Type': 'application/json' };
    if (accessToken) headers.Authorization = 'Bearer ' + accessToken;
    try {
      res = await doFetch(base + '/v1/' + encodeURIComponent(name), { method: 'POST', headers, body: JSON.stringify(body || {}), signal: ctl ? ctl.signal : undefined });
    } catch (e) {
      throw new BackendError(e && e.name === 'AbortError' ? 'timeout' : 'network', String(e && e.message || e));
    } finally { if (t) clearTimeout(t); }
    let json = null;
    try { json = await res.json(); } catch (e) { json = null; }
    if (res.ok) return json || {};
    const code = (json && json.error) || (res.status === 401 ? 'auth' : res.status === 429 ? 'rate_limited' : res.status === 404 ? 'not_found' : res.status >= 500 ? 'server' : 'bad_request');
    const ra = Number((json && json.retryAfter) || (res.headers && res.headers.get && res.headers.get('Retry-After')) || 0) || 0;
    throw new BackendError(code, (json && json.message) || ('HTTP ' + res.status), res.status, { retryAfter: ra });
  }

  async function invoke(name, body) {
    if (!auth) throw new BackendError('not_configured', 'backend not configured');
    let token = null;
    try { token = (await session()).access_token; }
    catch (e) {
      if (!GUEST_OK.has(name) || e.code === 'not_configured') throw e;
      dbg('no session (' + e.code + '), calling ' + name + ' as a guest');
    }
    try {
      return await callOnce(name, body, token);
    } catch (e) {
      if (!(e instanceof BackendError) || e.code !== 'auth' || !token) throw e;
      // Expired/revoked token (e.g. account deleted on another device): refresh once, else start a fresh anonymous session.
      dbg('auth error, refreshing token');
      let t2 = null;
      try { t2 = (await session({ forceRefresh: true })).access_token; }
      catch (err) {
        try { await F.signOut(auth); } catch (_) { /* ignore */ }
        claimCache.clear();
        try { t2 = (await session()).access_token; } catch (err2) { if (!GUEST_OK.has(name)) throw err2; }
      }
      return callOnce(name, body, t2);
    }
  }

  /* ---------- ICE servers ---------- */
  const STUN_ONLY = () => [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
  function meteredFallback() {
    const m = CFG.METERED_FALLBACK;
    if (!m || !m.username || !m.credential) return STUN_ONLY();
    const u = m.username, c = m.credential;
    return [
      { urls: 'stun:stun.relay.metered.ca:80' },
      { urls: ['stun:stun.l.google.com:19302'] },
      { urls: 'turn:global.relay.metered.ca:80', username: u, credential: c },
      { urls: 'turn:global.relay.metered.ca:80?transport=tcp', username: u, credential: c },
      { urls: 'turn:global.relay.metered.ca:443', username: u, credential: c },
      { urls: 'turns:global.relay.metered.ca:443?transport=tcp', username: u, credential: c }
    ];
  }
  // Keep only well-formed entries; drop port 53 URLs (browsers refuse them and they slow ICE gathering down).
  function sanitizeIce(list) {
    const out = [];
    for (const s of Array.isArray(list) ? list : []) {
      if (!s || !s.urls) continue;
      const urls = (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => typeof u === 'string' && /^(stuns?|turns?):/.test(u) && !/:53(\?|$)/.test(u));
      if (!urls.length) continue;
      const e = { urls };
      if (s.username) e.username = String(s.username);
      if (s.credential) e.credential = String(s.credential);
      out.push(e);
    }
    return out;
  }
  const copyIce = (l) => l.map((s) => Object.assign({}, s, { urls: Array.isArray(s.urls) ? s.urls.slice() : s.urls }));
  let ice = null, iceP = null;
  const ICE_MARGIN = 10 * 60 * 1000;          // refresh when less than 10 minutes are left
  async function getIceServers(opts) {
    if (!configured) return meteredFallback();
    const force = !!(opts && opts.force);
    if (!force && ice && ice.expiresAt - now() > ICE_MARGIN) return copyIce(ice.list);
    if (!iceP) {
      iceP = (async () => {
        try {
          const r = await invoke('turn-credentials', {});
          const list = sanitizeIce(r && r.iceServers);
          if (!list.length) throw new BackendError('server', 'empty iceServers');
          const exp = Number(r.expiresAt) || (now() + (Number(r.ttl) || 3600) * 1000);
          ice = { list, expiresAt: exp };
          dbg('TURN credentials until', new Date(exp).toISOString());
          return copyIce(list);
        } catch (e) {
          console.warn('[backend] TURN credentials unavailable:', e && (e.code || e.message));
          if (ice && ice.expiresAt - now() > 60 * 1000) return copyIce(ice.list);   // still valid for a while
          return STUN_ONLY();                                                         // never the hard-coded relay once configured
        }
      })().finally(() => { iceP = null; });
    }
    return iceP;
  }

  /* ---------- rooms ---------- */
  const RENEW_BEFORE = 15 * 60 * 1000;
  function makeRoom(r) {
    const room = {
      id: String(r.roomId), code: String(r.code), peerId: String(r.peerId), kind: String(r.kind),
      expiresAt: Number(r.expiresAt) || (now() + 2 * 3600 * 1000), closed: false, _t: 0,
      async renew() {
        if (room.closed) return room;
        const x = await invoke('room-create', { action: 'renew', roomId: room.id });
        room.expiresAt = Number(x.expiresAt) || room.expiresAt;
        schedule();
        return room;
      },
      close() {
        if (room.closed) return Promise.resolve();
        room.closed = true; clearTimeout(room._t);
        return invoke('room-create', { action: 'close', roomId: room.id }).then(() => undefined, (e) => { dbg('room close', e && e.code); });
      }
    };
    // Keep the room alive while it is open (an event gallery can run longer than the 2 h room lifetime).
    function schedule() {
      clearTimeout(room._t);
      if (room.closed) return;
      const wait = Math.max(30 * 1000, room.expiresAt - now() - RENEW_BEFORE);
      room._t = setTimeout(() => { room.renew().catch((e) => { console.warn('[backend] room renew failed', e && e.code); if (!room.closed && room.expiresAt - now() > 60 * 1000) { room._t = setTimeout(schedule, 60 * 1000); } }); }, wait);
    }
    schedule();
    return room;
  }
  const rooms = {
    available: () => configured,
    async create(kind) {
      if (!KINDS.includes(kind)) throw new BackendError('bad_request', 'unknown room kind');
      if (!configured) throw new BackendError('not_configured', 'backend not configured');
      const r = await invoke('room-create', { action: 'create', kind });
      if (!r || !/^\d{6}$/.test(String(r.code)) || !r.peerId || !r.roomId) throw new BackendError('server', 'bad room response');
      return makeRoom(Object.assign({ kind }, r));
    },
    async join(code, kind) {
      const c = String(code || '').replace(/\D/g, '');
      if (c.length !== 6) throw new BackendError('bad_request', 'code must be 6 digits');
      if (!KINDS.includes(kind)) throw new BackendError('bad_request', 'unknown room kind');
      if (!configured) throw new BackendError('not_configured', 'backend not configured');
      const r = await invoke('room-join', { code: c, kind });
      if (!r || !r.peerId) throw new BackendError('server', 'bad join response');
      return { peerId: String(r.peerId), kind, expiresAt: Number(r.expiresAt) || 0 };
    },
    // Korean message for a BackendError from create/join (for status lines).
    message(e, role) {
      const code = e && e.code;
      if (code === 'not_found') return '방을 찾지 못했어요. 코드를 다시 확인해 주세요.';
      if (code === 'room_full') return '이미 다른 친구가 들어와 있는 방이에요.';
      if (code === 'rate_limited') return '시도가 너무 많아요. 잠시 뒤 다시 해 주세요.';
      if (code === 'entitlement_required') return '이 기능은 프리미엄 이용권이 필요해요.';
      if (code === 'timeout' || code === 'network') return '서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.';
      return role === 'host' ? '방을 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.' : '연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.';
    }
  };

  MC.backend = {
    configured, reason, native, app, client: auth, firebase: F, apiBase: base, BackendError,
    urlError: urlAuth.error, urlTicket: urlAuth.ticket,
    session, invoke, refreshUser,
    user: () => currentUser,
    onUser(fn) {
      if (typeof fn !== 'function') return () => {};
      userCbs.add(fn);
      ready.then(() => { if (userCbs.has(fn)) { try { fn(currentUser, 'INITIAL'); } catch (e) { console.warn(e); } } });
      return () => userCbs.delete(fn);
    },
    _setFetch(f) { fetchImpl = f; },
    _resetIce() { ice = null; iceP = null; },
    _sanitizeIce: sanitizeIce
  };
  MC.getIceServers = getIceServers;
  MC.rooms = rooms;
})();

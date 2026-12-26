// Moment Cut backend client: Supabase session, Edge Function calls, server-issued TURN credentials and rooms.
// Loads after the core script, lib/supabase.js and js/backend-config.js; before js/auth.js and the feature modules.
//
// Public API (all safe to call when the backend is NOT configured):
//   MC.backend.configured            → boolean (Supabase URL + key set and supabase-js loaded)
//   MC.backend.session()             → Promise<Session>  (signs in anonymously if there is no session yet)
//   MC.backend.user()                → current user or null (sync, from the last auth event)
//   MC.backend.onUser(fn)            → fn(user|null, event) now and on every auth change; returns unsubscribe
//   MC.backend.invoke(name, body)    → Promise<json>, throws MC.backend.BackendError {code, status, retryAfter}
//   MC.getIceServers({force})        → Promise<RTCIceServer[]>  (Cloudflare TURN via Edge Function, cached ~1 h)
//   MC.rooms.available()             → boolean
//   MC.rooms.create(kind)            → Promise<Room>  kind 'duo' | 'gallery'; Room {id, code, peerId, kind, expiresAt, renew(), close()}
//   MC.rooms.join(code, kind)        → Promise<{peerId, kind, expiresAt}>
// Error codes: not_configured, network, timeout, auth, rate_limited, not_found, room_full, entitlement_required,
//              bad_request, server.
(() => {
  'use strict';
  const MC = window.MC;
  if (!MC) return;
  const CFG = window.MC_BACKEND || {};
  const isSet = (v) => typeof v === 'string' && v.length > 0 && v !== 'REPLACE_ME';
  const Cap = window.Capacitor;
  const native = (() => { try { return !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform()); } catch (e) { return false; } })();
  const dbg = (...a) => { if (CFG.DEBUG) console.log('[backend]', ...a); };
  const now = () => Date.now();
  const KINDS = ['duo', 'gallery'];

  class BackendError extends Error {
    constructor(code, message, status, extra) {
      super(message || code);
      this.name = 'BackendError';
      this.code = code;
      this.status = status || 0;
      Object.assign(this, extra || {});
    }
  }

  /* ---------- OAuth error left in the URL by a failed redirect (read before supabase-js sees it) ---------- */
  function readUrlError() {
    if (native) return null;
    try {
      const q = new URLSearchParams(location.search);
      const h = new URLSearchParams(String(location.hash || '').replace(/^#/, ''));
      const get = (k) => q.get(k) || h.get(k);
      const code = get('error_code'), err = get('error'), desc = get('error_description');
      if (!code && !err && !desc) return null;
      // Strip the auth error params so they don't stick around (core routes ignore them anyway).
      ['error', 'error_code', 'error_description', 'sb_flow_id'].forEach((k) => { q.delete(k); h.delete(k); });
      const qs = q.toString(), hs = h.toString();
      try { history.replaceState(history.state, '', location.pathname + (qs ? '?' + qs : '') + (hs ? '#' + hs : '')); } catch (e) { /* ignore */ }
      return { code: code || err || 'unknown', error: err, description: desc };
    } catch (e) { return null; }
  }
  const urlError = readUrlError();

  /* ---------- client ---------- */
  let client = null, reason = '';
  if (!isSet(CFG.SUPABASE_URL) || !isSet(CFG.SUPABASE_PUBLISHABLE_KEY)) reason = 'js/backend-config.js has no SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY';
  else if (!window.supabase || typeof window.supabase.createClient !== 'function') reason = 'lib/supabase.js did not load';
  else {
    try {
      client = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_PUBLISHABLE_KEY, {
        auth: {
          flowType: 'pkce',                 // OAuth returns ?code=… which is exchanged with the stored verifier
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: !native,      // web: supabase-js exchanges ?code= on load; native: js/auth.js does it from the deep link
          storageKey: 'mc-auth'
        }
      });
    } catch (e) { reason = 'createClient failed: ' + (e && e.message); client = null; }
  }
  const configured = !!client;
  const base = configured ? String(CFG.SUPABASE_URL).replace(/\/+$/, '') : '';
  if (!configured) console.info('[backend] not configured (' + reason + '). Running without login and server rooms; TURN uses ' + (CFG.METERED_FALLBACK ? 'the temporary Metered fallback.' : 'STUN only.'));

  let fetchImpl = null;                       // test hook
  const doFetch = (...a) => (fetchImpl || window.fetch).apply(window, a);

  /* ---------- session + user ---------- */
  let currentUser = null;
  const userCbs = new Set();
  function emitUser(user, event) {
    currentUser = user || null;
    userCbs.forEach((fn) => { try { fn(currentUser, event); } catch (e) { console.warn('[backend] onUser', e); } });
  }
  if (client) {
    // Never await supabase calls inside this callback (supabase-js warns about deadlocks): hand off with setTimeout.
    client.auth.onAuthStateChange((event, session) => { setTimeout(() => emitUser(session && session.user, event), 0); });
  }

  let anonP = null;
  async function session(opts) {
    const allowAnon = !(opts && opts.anonymous === false) && CFG.ANONYMOUS_SIGNIN !== false;
    if (!client) throw new BackendError('not_configured', 'backend not configured');
    const { data, error } = await client.auth.getSession();
    if (error) dbg('getSession', error);
    if (data && data.session) return data.session;
    if (!allowAnon) return null;
    if (!anonP) {
      anonP = (async () => {
        const r = await client.auth.signInAnonymously();
        if (r.error) {
          const st = r.error.status || 0;
          throw new BackendError(st === 429 ? 'rate_limited' : 'auth', r.error.message, st);
        }
        dbg('anonymous session', r.data.user && r.data.user.id);
        return r.data.session;
      })().finally(() => { anonP = null; });
    }
    return anonP;
  }

  /* ---------- Edge Function calls ---------- */
  async function callOnce(name, body, accessToken) {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const t = ctl ? setTimeout(() => ctl.abort(), CFG.TIMEOUT_MS || 12000) : 0;
    let res;
    try {
      res = await doFetch(base + '/functions/v1/' + encodeURIComponent(name), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: CFG.SUPABASE_PUBLISHABLE_KEY, Authorization: 'Bearer ' + accessToken },
        body: JSON.stringify(body || {}),
        signal: ctl ? ctl.signal : undefined
      });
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
    if (!client) throw new BackendError('not_configured', 'backend not configured');
    let s = await session();
    try {
      return await callOnce(name, body, s.access_token);
    } catch (e) {
      if (!(e instanceof BackendError) || e.code !== 'auth') throw e;
      // Expired or revoked token (e.g. user deleted on another device): refresh once, else start a fresh anonymous session.
      dbg('auth error, refreshing session');
      const r = await client.auth.refreshSession();
      if (r.error || !r.data || !r.data.session) {
        try { await client.auth.signOut({ scope: 'local' }); } catch (_) { /* ignore */ }
        s = await session();
      } else s = r.data.session;
      return callOnce(name, body, s.access_token);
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
    configured, reason, native, client, urlError, BackendError,
    session, invoke,
    user: () => currentUser,
    onUser(fn) {
      if (typeof fn !== 'function') return () => {};
      userCbs.add(fn);
      if (client) client.auth.getSession().then(({ data }) => { const u = data && data.session && data.session.user; if (u && !currentUser) currentUser = u; if (userCbs.has(fn)) { try { fn(u || null, 'INITIAL'); } catch (e) { console.warn(e); } } }).catch(() => {});
      else setTimeout(() => { try { fn(null, 'INITIAL'); } catch (e) { console.warn(e); } }, 0);
      return () => userCbs.delete(fn);
    },
    _setFetch(f) { fetchImpl = f; },
    _resetIce() { ice = null; iceP = null; },
    _sanitizeIce: sanitizeIce
  };
  MC.getIceServers = getIceServers;
  MC.rooms = rooms;
})();

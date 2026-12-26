// Moment Cut · 갤러리 보관함 (on-device library of finished 4-cuts)
// Every finished 4-cut that the user saves (PNG/JPG), copies, prints or sends by QR is also kept on this device in
// IndexedDB, grouped by account: the signed-in user's uid, or 'local' when signed out / backend not configured /
// anonymous. Nothing is uploaded. js/shell.js draws the 갤러리 tab on top of this.
//
// DB 'momentcut-library' v1 (its own database, so js/event.js's shared 'momentcut' db and studio's db are untouched):
//   items  keyPath 'id', index 'owner'   {id, owner, ts, w, h, type, size, layout, edition, thumb: Blob}
//   blobs  out-of-line key = id          Blob (or {buf: ArrayBuffer, type} where the browser can't store Blobs)
//
// API: MC.library = {
//   available, owner(), add(blob, meta) → item, list(owner?) → items (newest first), get(id) → {item, blob},
//   update(id, patch) → item (extra metadata, e.g. {capsule}), lastCaptured() → {id, current} | null,
//   remove(ids), clear({owner}|{all:true}), count({all}?), owners(), move(from, to), estimate(), persist(), persisted(),
//   onChange(fn) → unsubscribe, captureNow() (store the current editor result now), sync (disabled hook, see below) }
//
// Cloud sync: OFF. Neither Cloud Storage for Firebase (needs the Blaze plan + a Cloud Billing account since 2026-02-03)
// nor Cloudflare R2 (needs an R2 subscription checkout with a payment method on file) works without a card.
// MC.library.sync is a hook only: a future backend module may call MC.library.sync.register(adapter), and sync runs
// only when MC_CONFIG.CLOUD_SYNC === true as well. No server code here.
(() => {
  'use strict';
  const MC = window.MC;
  if (!MC || !MC.hooks) return;

  const DB = 'momentcut-library', VER = 1;
  const MAX_ITEMS = 600;                 // per device; the oldest are not removed automatically, we ask instead
  const THUMB_W = 360;
  const HAS_IDB = (() => { try { return typeof indexedDB !== 'undefined' && !!indexedDB; } catch (e) { return false; } })();
  const qs = () => { try { return new URLSearchParams(location.search); } catch (e) { return new URLSearchParams(''); } };
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* not ready */ } };
  const isQuota = (e) => !!e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014);
  const rid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  /* ---------------- owner ---------------- */
  function owner() {
    try {
      const B = MC.backend;
      if (!B || !B.configured || typeof B.user !== 'function') return 'local';
      const u = B.user();
      return u && u.id && !u.is_anonymous ? 'u:' + String(u.id) : 'local';
    } catch (e) { return 'local'; }
  }

  /* ---------------- IndexedDB ---------------- */
  let dbp = null;
  function db() {
    if (!HAS_IDB) return Promise.resolve(null);
    if (!dbp) {
      dbp = new Promise((res) => {
        let r;
        try { r = indexedDB.open(DB, VER); } catch (e) { res(null); return; }
        r.onupgradeneeded = () => {
          const d = r.result;
          if (!d.objectStoreNames.contains('items')) { const s = d.createObjectStore('items', { keyPath: 'id' }); s.createIndex('owner', 'owner', { unique: false }); }
          if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs');
        };
        r.onsuccess = () => { const d = r.result; d.onversionchange = () => { try { d.close(); } catch (e) { /* ignore */ } dbp = null; }; res(d); };
        r.onerror = () => res(null);
        r.onblocked = () => res(null);
      });
    }
    return dbp;
  }
  // Runs fn(stores) in one transaction; resolves with fn's return value (or rejects with the transaction error).
  function tx(mode, fn) {
    return db().then((d) => new Promise((res, rej) => {
      if (!d) { rej(Object.assign(new Error('no indexeddb'), { name: 'NoIDB' })); return; }
      let t;
      try { t = d.transaction(['items', 'blobs'], mode); } catch (e) { rej(e); return; }
      let out;
      try { out = fn({ items: t.objectStore('items'), blobs: t.objectStore('blobs') }); } catch (e) { try { t.abort(); } catch (x) { /* ignore */ } rej(e); return; }
      t.oncomplete = () => res(out && typeof out === 'object' && 'value' in out ? out.value : out);
      t.onerror = () => rej(t.error || new Error('tx error'));
      t.onabort = () => rej(t.error || Object.assign(new Error('aborted'), { name: 'AbortError' }));
    }));
  }
  const reqVal = (r, box) => { r.onsuccess = () => { box.value = r.result; }; return box; };

  /* ---------------- change listeners ---------------- */
  const cbs = new Set();
  function changed(why) { cbs.forEach((fn) => { try { fn(why); } catch (e) { console.warn('[library] onChange', e); } }); }

  /* ---------------- images ---------------- */
  function canvasToBlob(c, type, q) {
    return new Promise((res) => { try { c.toBlob((b) => res(b || null), type, q); } catch (e) { res(null); } });
  }
  function makeThumb(src, w, h) {
    try {
      const tw = Math.min(THUMB_W, w || THUMB_W), th = Math.max(1, Math.round(tw * (h || 1) / (w || 1)));
      const c = document.createElement('canvas'); c.width = tw; c.height = th;
      const x = c.getContext('2d');
      if (!x) return Promise.resolve(null);
      x.fillStyle = '#fff'; x.fillRect(0, 0, tw, th);
      x.drawImage(src, 0, 0, tw, th);
      return canvasToBlob(c, 'image/jpeg', 0.82);
    } catch (e) { return Promise.resolve(null); }
  }
  function blobToImage(blob) {
    if (typeof createImageBitmap === 'function') return createImageBitmap(blob).catch(() => null);
    return new Promise((res) => {
      const u = URL.createObjectURL(blob), im = new Image();
      im.onload = () => { URL.revokeObjectURL(u); res(im); };
      im.onerror = () => { URL.revokeObjectURL(u); res(null); };
      im.src = u;
    });
  }
  const toBuf = (b) => (b && typeof b.arrayBuffer === 'function' ? b.arrayBuffer() : new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error); fr.readAsArrayBuffer(b); }));
  const fromStored = (v, type) => (!v ? null : (typeof Blob !== 'undefined' && v instanceof Blob) ? v : v.buf ? new Blob([v.buf], { type: v.type || type || 'image/jpeg' }) : null);

  /* ---------------- core API ---------------- */
  async function count(opts) {
    const all = !!(opts && opts.all);
    const o = owner();
    return tx('readonly', (s) => {
      const box = {};
      reqVal(all ? s.items.count() : s.items.index('owner').count(o), box);
      return box;
    }).then((n) => n || 0).catch(() => 0);
  }

  async function add(blob, meta) {
    if (!blob) throw new Error('no blob');
    meta = meta || {};
    const n = await count({ all: true });
    if (n >= MAX_ITEMS) { const e = new Error('full'); e.name = 'LibraryFull'; throw e; }
    let w = +meta.w || 0, h = +meta.h || 0, thumb = meta.thumb || null;
    if (!thumb || !w || !h) {
      const im = await blobToImage(blob);
      if (im) { w = w || im.width; h = h || im.height; if (!thumb) thumb = await makeThumb(im, w, h); try { im.close && im.close(); } catch (e) { /* ignore */ } }
    }
    const item = {
      id: 'p_' + rid(), owner: meta.owner || owner(), ts: Date.now(), w, h,
      type: blob.type || 'image/jpeg', size: blob.size || 0,
      layout: String(meta.layout || ''), edition: String(meta.edition || ''), via: String(meta.via || ''), thumb
    };
    try { await tx('readwrite', (s) => { s.items.put(item); s.blobs.put(blob, item.id); }); }
    catch (e) {
      if (isQuota(e)) throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
      if (e && e.name === 'DataCloneError') {          // old WebKit: no Blobs in IndexedDB
        const thumbBuf = item.thumb ? { buf: await toBuf(item.thumb), type: 'image/jpeg' } : null;
        item.thumb = thumbBuf;
        await tx('readwrite', (s) => { s.items.put(item); s.blobs.put({ buf: null, type: item.type }, item.id); });
        const buf = await toBuf(blob);
        await tx('readwrite', (s) => { s.blobs.put({ buf, type: item.type }, item.id); });
      } else throw e;
    }
    changed('add');
    sync._queue(item);
    return item;
  }

  async function list(o) {
    const who = o || owner();
    const rows = await tx('readonly', (s) => {
      const box = { value: [] };
      const idx = s.items.index('owner');
      if (typeof idx.getAll === 'function') reqVal(idx.getAll(who), box);
      else {
        const cur = idx.openCursor(who);
        cur.onsuccess = () => { const c = cur.result; if (c) { box.value.push(c.value); c.continue(); } };
      }
      return box;
    }).catch(() => []);
    return (rows || []).map((r) => ({ ...r, thumb: fromStored(r.thumb, 'image/jpeg') })).sort((a, b) => b.ts - a.ts);
  }

  async function owners() {
    const rows = await tx('readonly', (s) => { const box = {}; reqVal(s.items.getAll(), box); return box; }).catch(() => []);
    const m = {};
    (rows || []).forEach((r) => { m[r.owner] = (m[r.owner] || 0) + 1; });
    return m;
  }

  async function get(id) {
    const r = await tx('readonly', (s) => {
      const a = {}, b = {};
      const ra = s.items.get(id), rb = s.blobs.get(id);
      ra.onsuccess = () => { a.v = ra.result; };
      rb.onsuccess = () => { b.v = rb.result; };
      return { value: { a, b } };
    });
    const item = r && r.a.v;
    if (!item) return null;
    return { item: { ...item, thumb: fromStored(item.thumb, 'image/jpeg') }, blob: fromStored(r.b.v, item.type) };
  }

  async function remove(ids) {
    ids = (Array.isArray(ids) ? ids : [ids]).filter((x) => typeof x === 'string');
    if (!ids.length) return 0;
    await tx('readwrite', (s) => { ids.forEach((id) => { s.items.delete(id); s.blobs.delete(id); }); });
    changed('remove');
    sync._remove(ids);
    return ids.length;
  }

  async function clear(opts) {
    opts = opts || {};
    if (opts.all) {
      await tx('readwrite', (s) => { s.items.clear(); s.blobs.clear(); });
      changed('clear');
      return true;
    }
    const rows = await list(opts.owner || owner());
    await remove(rows.map((r) => r.id));
    return true;
  }

  // Merges extra metadata into a stored item (e.g. {capsule: {id, due}}). id, owner, ts, size and the photo never change.
  async function update(id, patch) {
    if (typeof id !== 'string' || !patch || typeof patch !== 'object') return null;
    const r = await tx('readonly', (s) => { const box = {}; reqVal(s.items.get(id), box); return box; }).catch(() => null);
    if (!r) return null;
    const fixed = { id: r.id, owner: r.owner, ts: r.ts, w: r.w, h: r.h, type: r.type, size: r.size, thumb: r.thumb };
    const next = Object.assign({}, r, patch, fixed);
    await tx('readwrite', (s) => { s.items.put(next); });
    changed('update');
    return { ...next, thumb: fromStored(next.thumb, 'image/jpeg') };
  }

  // Re-files one owner's photos under another (e.g. photos taken before signing in → the account).
  async function move(from, to) {
    if (!from || !to || from === to) return 0;
    const rows = await tx('readonly', (s) => { const box = {}; reqVal(s.items.index('owner').getAll(from), box); return box; }).catch(() => []);
    if (!rows || !rows.length) return 0;
    await tx('readwrite', (s) => { rows.forEach((r) => s.items.put({ ...r, owner: to })); });
    changed('move');
    return rows.length;
  }

  async function estimate() {
    try {
      if (navigator.storage && navigator.storage.estimate) { const e = await navigator.storage.estimate(); return { usage: e.usage || 0, quota: e.quota || 0 }; }
    } catch (e) { /* ignore */ }
    return { usage: 0, quota: 0 };
  }
  async function persisted() { try { return !!(navigator.storage && navigator.storage.persisted && await navigator.storage.persisted()); } catch (e) { return false; } }
  async function persist() { try { return !!(navigator.storage && navigator.storage.persist && await navigator.storage.persist()); } catch (e) { return false; } }

  /* ---------------- cloud sync hook (DISABLED) ---------------- */
  // A backend module can later provide an adapter {name, upload(item, blob), remove(ids)}. Until then nothing leaves the
  // device. Even with an adapter, sync stays off unless MC_CONFIG.CLOUD_SYNC === true.
  const sync = {
    adapter: null,
    get enabled() { return !!(this.adapter && (window.MC_CONFIG || {}).CLOUD_SYNC === true && owner() !== 'local'); },
    reason() {
      if ((window.MC_CONFIG || {}).CLOUD_SYNC !== true) return 'disabled';
      if (!this.adapter) return 'no_adapter';
      if (owner() === 'local') return 'signed_out';
      return 'ok';
    },
    register(adapter) { if (adapter && typeof adapter.upload === 'function') this.adapter = adapter; changed('sync'); },
    _queue(item) {
      if (!this.enabled) return;
      get(item.id).then((r) => r && r.blob && this.adapter.upload(r.item, r.blob)).catch((e) => console.warn('[library] sync upload', e));
    },
    _remove(ids) {
      if (!this.enabled || typeof this.adapter.remove !== 'function') return;
      Promise.resolve(this.adapter.remove(ids)).catch((e) => console.warn('[library] sync remove', e));
    }
  };

  /* ---------------- automatic capture of finished 4-cuts ---------------- */
  // Signature of what the editor shows now, so saving PNG, then JPG, then QR of the same result keeps one copy.
  const ids = new WeakMap(); let nid = 0;
  const shotId = (c) => { if (!c || typeof c !== 'object') return 0; if (!ids.has(c)) ids.set(c, ++nid); return ids.get(c); };
  function sigNow() {
    const st = MC.state;
    const extra = [MC.photofx && MC.photofx.sig ? MC.photofx.sig() : '', MC.doodle && MC.doodle.sig ? MC.doodle.sig() : ''];   // 보정·배경 / 낙서 (js/photofx.js, js/doodle.js)
    try { return JSON.stringify([st.cfg, st.stickers, (st.selected || []).map((i) => shotId(st.shots[i])), st.edition, !!st.bgImg, extra]); } catch (e) { return String(Date.now()); }
  }
  let lastSig = '', lastId = null, pending = null, warnedFull = false;
  const enabledNow = () => {
    if (!HAS_IDB || !MC.state) return false;
    if (MC.event && typeof MC.event.isOn === 'function' && MC.event.isOn()) return false;   // guests' photos stay off the host's gallery
    if (document.body && document.body.classList.contains('mc-framegen')) return false;   // sample photos only
    const q = qs();
    if (q.has('get') || q.has('join')) return false;
    const st = MC.state;
    const n = typeof MC.photoCount === 'function' ? MC.photoCount() : 4;   // 4, or 6 / 9 in 단체 모드
    return Array.isArray(st.selected) && st.selected.length === n && st.selected.every((i) => st.shots && st.shots[i]);
  };
  function captureNow(via) {
    if (!enabledNow()) return Promise.resolve(null);
    const sig = sigNow();
    if (sig === lastSig) return Promise.resolve(null);
    lastSig = sig;
    let c;
    try { c = MC.exportCanvas(); } catch (e) { lastSig = ''; return Promise.resolve(null); }
    try {   // JPEG keeps the library small; white under any transparent edge, as the JPG save does
      const x = c.getContext('2d'); x.setTransform(1, 0, 0, 1, 0, 0); x.globalCompositeOperation = 'destination-over'; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.globalCompositeOperation = 'source-over';
    } catch (e) { /* ignore */ }
    const st = MC.state;
    return canvasToBlob(c, 'image/jpeg', 0.92)
      .then((b) => b && makeThumb(c, c.width, c.height).then((t) => add(b, { w: c.width, h: c.height, thumb: t, layout: st.cfg.layout, edition: st.edition, via })))
      .then((it) => { if (it && it.id) lastId = it.id; return it; })
      .catch((e) => {
        lastSig = '';
        if (isQuota(e)) toast('기기 저장 공간이 부족해서 갤러리에 담지 못했어요. 갤러리에서 안 쓰는 사진을 지워 주세요');
        else if (e && e.name === 'LibraryFull') { if (!warnedFull) { warnedFull = true; toast(`갤러리는 ${MAX_ITEMS}장까지 담겨요. 안 쓰는 사진을 지워 주세요`); } }
        else console.warn('[library] capture', e);
        return null;
      });
  }
  const VIA = { saveBtn: 'save', jpgBtn: 'save', qrBtn: 'qr', copyBtn: 'copy', printBtn: 'print' };
  function onClick(e) {
    const t = e.target && e.target.closest ? e.target.closest('#saveBtn,#jpgBtn,#qrBtn,#copyBtn,#printBtn') : null;
    if (!t || t.disabled) return;
    if (!enabledNow()) return;
    // after the core's own handler, so the share sheet / download is not slowed down
    clearTimeout(pending);
    const via = VIA[t.id] || 'save';
    pending = setTimeout(() => { pending = null; captureNow(via); }, 700);
  }
  function onKey(e) {
    if (!(e.ctrlKey || e.metaKey) || String(e.key).toLowerCase() !== 's') return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (!MC.onScreen || !MC.onScreen('s-edit') || !enabledNow()) return;
    clearTimeout(pending); pending = setTimeout(() => { pending = null; captureNow('save'); }, 700);
  }
  MC.hooks.onReset.push(() => { lastSig = ''; lastId = null; });
  // The item stored for the editor's result most recently; current = the editor still shows that same result.
  function lastCaptured() { return lastId ? { id: lastId, current: !!lastSig && sigNow() === lastSig } : null; }

  // When an account is deleted, its photos stay on this device (auth.js promises that) under 'local'.
  let lastReal = null;
  MC.onReady(() => {
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);
    try {
      if (MC.backend && MC.backend.configured && typeof MC.backend.onUser === 'function') {
        MC.backend.onUser((u) => { if (u && u.id && !u.is_anonymous) lastReal = 'u:' + u.id; changed('user'); });
      }
    } catch (e) { /* ignore */ }
    document.addEventListener('mc:account-deleted', () => { if (lastReal) move(lastReal, 'local').catch(() => {}); lastReal = null; });
  });

  MC.library = {
    available: HAS_IDB, MAX_ITEMS,
    owner, add, list, get, update, remove, clear, count, owners, move, estimate, persist, persisted, lastCaptured,
    onChange(fn) { cbs.add(fn); return () => cbs.delete(fn); },
    captureNow, sync,
    _t: { sigNow, enabledNow, reset: () => { lastSig = ''; dbp = null; } }
  };
})();

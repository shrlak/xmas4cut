// Moment Cut native glue (Capacitor app only; does nothing on the web).
// - Saves photos/videos into a "Moment Cut" album (@capacitor-community/media)
// - Shares saved files with the system share sheet (@capacitor/share)
// - Light haptic on every shot (@capacitor/haptics)
// The core calls its own saveBlob()/download() internally, so besides overriding MC.saveBlob this module also
// routes navigator.share({files}) and <a download> clicks (what the core uses to save) to the native album save.
(() => {
  'use strict';
  const MC = window.MC;
  const C = window.Capacitor;
  const native = (() => { try { return !!(C && C.isNativePlatform && C.isNativePlatform()); } catch (e) { return false; } })();
  if (!MC || !native) return;

  const ALBUM = 'Moment Cut';
  const PLATFORM = (() => { try { return C.getPlatform(); } catch (e) { return 'ios'; } })();
  function plugin(name) {
    if (C.Plugins && C.Plugins[name]) return C.Plugins[name];
    if (typeof C.registerPlugin === 'function') { try { return C.registerPlugin(name); } catch (e) { /* fall through */ } }
    if (typeof C.nativePromise === 'function') return new Proxy({}, { get: (_, m) => (m === 'then' || typeof m !== 'string' ? undefined : (o) => C.nativePromise(name, m, o || {})) });
    return null;
  }
  const Media = plugin('Media');
  const Share = plugin('Share');
  const Haptics = plugin('Haptics');
  const toast = (t) => { try { MC.toast(t); } catch (e) { /* not ready */ } };
  const later = (fn) => setTimeout(fn, 30); // run after the core's own toast so ours wins

  document.documentElement.classList.add('mc-native', 'mc-' + PLATFORM);
  const st = document.createElement('style');
  st.textContent = `.mcn-bar{position:fixed;left:50%;bottom:calc(18px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:210;display:flex;align-items:center;gap:10px;background:rgba(10,14,30,.94);border:1px solid var(--line);border-radius:999px;padding:8px 8px 8px 16px;color:var(--text);font-size:14px;box-shadow:0 8px 24px rgba(0,0,0,.4);max-width:calc(100vw - 24px)}
  .mcn-bar[hidden]{display:none}.mcn-bar button{background:var(--gold);color:#2a1d00;border:none;border-radius:999px;padding:7px 14px;font:inherit;font-size:14px;cursor:pointer}
  html.mc-native #fsBtn{display:none}
  html.mc-native header{padding-top:max(10px,env(safe-area-inset-top))}
  html.mc-native body{padding-bottom:env(safe-area-inset-bottom)}`;
  (document.head || document.documentElement).appendChild(st);

  /* ---------- album ---------- */
  let albumPromise = null;
  async function findAlbum() {
    const r = await Media.getAlbums();
    const list = (r && r.albums) || [];
    if (PLATFORM === 'android') {
      let base = '';
      try { base = ((await Media.getAlbumsPath()) || {}).path || ''; } catch (e) { /* ignore */ }
      return list.find((a) => a.name === ALBUM && (!base || String(a.identifier).startsWith(base))) || null;
    }
    return list.find((a) => a.name === ALBUM && (!a.type || a.type === 'user')) || null;
  }
  function albumId() {
    if (!albumPromise) {
      albumPromise = (async () => {
        let a = await findAlbum();
        if (!a) { await Media.createAlbum({ name: ALBUM }); a = await findAlbum(); }
        return a ? a.identifier : null;
      })().catch((e) => { console.warn('[native] album', e); albumPromise = null; return null; });
    }
    return albumPromise;
  }

  /* ---------- save ---------- */
  function blobToDataURL(blob) {
    return new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => {
        const s = String(fr.result || '');
        const i = s.indexOf(',');
        const mime = String(blob.type || 'application/octet-stream').split(';')[0].trim(); // drop ";codecs=…"
        res('data:' + mime + ';base64,' + s.slice(i + 1));
      };
      fr.onerror = () => rej(fr.error);
      fr.readAsDataURL(blob);
    });
  }

  let lastSaved = null; // {path, name, type} for "공유하기"
  async function saveToAlbum(blob, name) {
    if (!Media) throw new Error('Media plugin missing');
    const isVideo = /^video\//.test(blob.type) || /\.(mp4|mov|webm|m4v)$/i.test(name || '');
    const path = await blobToDataURL(blob);
    const fileName = String(name || 'momentcut').replace(/\.[^.]+$/, '');
    const call = (opts) => (isVideo ? Media.saveVideo(opts) : Media.savePhoto(opts));
    let res = null;
    const id = await albumId();
    try {
      res = await call(id ? { path, albumIdentifier: id, fileName } : { path, fileName });
    } catch (e) {
      if (PLATFORM !== 'ios' || !id) throw e;
      // iOS: album needs full library access. If refused or limited, still save to Recents (add-only access).
      res = await call({ path, fileName });
    }
    lastSaved = { name, type: blob.type, path: (res && res.filePath) ? 'file://' + String(res.filePath).replace(/^file:\/\//, '') : null, identifier: res && res.identifier };
    return true;
  }

  async function shareLast() {
    if (!Share || !lastSaved) return false;
    let p = lastSaved.path;
    if (!p && lastSaved.identifier && PLATFORM === 'ios' && !/^video\//.test(lastSaved.type || '')) {
      try { p = ((await Media.getMediaByIdentifier({ identifier: lastSaved.identifier })) || {}).path || null; } catch (e) { p = null; }
    }
    if (!p) { toast('사진첩에서 사진을 골라 공유해 주세요'); return false; }
    try { await Share.share({ files: [p], dialogTitle: 'Moment Cut 공유' }); return true; } catch (e) { return false; }
  }

  // Small "저장했어요 · 공유하기" bar shown after a save
  let bar = null, barT = 0;
  function showSavedBar(isVideo) {
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'mcn-bar'; bar.hidden = true; bar.setAttribute('role', 'status');
      bar.innerHTML = '<span></span><button type="button">공유하기</button>';
      bar.querySelector('button').onclick = () => { bar.hidden = true; shareLast(); };
      document.body.appendChild(bar);
    }
    bar.querySelector('span').textContent = `${isVideo ? '영상' : '사진'}을 ‘${ALBUM}’ 앨범에 저장했어요`;
    bar.querySelector('button').hidden = !Share;
    bar.hidden = false;
    clearTimeout(barT); barT = setTimeout(() => { bar.hidden = true; }, 6000);
  }

  async function nativeSave(blob, name) {
    try {
      await saveToAlbum(blob, name);
      later(() => { try { document.getElementById('toast').classList.remove('show'); } catch (e) { /* ignore */ } showSavedBar(/^video\//.test(blob.type)); });
      return true;
    } catch (e) {
      console.warn('[native] save failed', e);
      const denied = /denied|not allowed|permission/i.test(String((e && (e.message || e.code)) || ''));
      later(() => toast(denied ? '사진 접근이 꺼져 있어요. 설정 > Moment Cut에서 사진 권한을 켜 주세요' : '사진첩에 저장하지 못했어요. 다시 시도해 주세요'));
      return false;
    }
  }

  // 1) navigator.share: files → album save; text/url → system share sheet
  const origShare = navigator.share ? navigator.share.bind(navigator) : null;
  try {
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: (d) => !!(d && ((d.files && d.files.length) || d.url || d.text)) });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (d) => {
        d = d || {};
        if (d.files && d.files.length) {
          let ok = true;
          for (const f of d.files) ok = (await nativeSave(f, f.name)) && ok;
          if (!ok) throw Object.assign(new Error('save failed'), { name: 'AbortError' });
          return;
        }
        if (Share) { await Share.share({ title: d.title, text: d.text, url: d.url }); return; }
        if (origShare) return origShare(d);
        throw new Error('share unavailable');
      }
    });
  } catch (e) { console.warn('[native] share override', e); }

  // 2) <a download href="blob:…"> clicks (core download(), raw-photo save, receive page links)
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest && e.target.closest('a[download]');
    if (!a) return;
    const href = a.getAttribute('href') || '';
    if (!/^(blob:|data:)/.test(href)) return;
    e.preventDefault();
    const name = a.getAttribute('download') || 'momentcut';
    fetch(href).then((r) => r.blob()).then((b) => nativeSave(b, name)).catch((err) => { console.warn(err); toast('저장하지 못했어요'); });
  }, true);

  // 3) light haptic on every shot
  if (Haptics) {
    MC.hooks.afterShot.push(() => { try { Promise.resolve(Haptics.impact({ style: 'LIGHT' })).catch(() => {}); } catch (e) { /* ignore */ } });
  }

  // 4) MC.saveBlob / MC.shareBlob (init() assigns MC.saveBlob, so override after ready)
  MC.onReady(() => {
    MC.saveBlob = (blob, name) => nativeSave(blob, name);
    MC.shareBlob = async (blob, name) => { if (await saveToAlbum(blob, name).catch(() => false)) return shareLast(); return false; };
    MC.native = { platform: PLATFORM, saveToAlbum, share: shareLast };
  });
})();

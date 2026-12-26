# Moment Cut extension API (`window.MC`)

The core app is `index.html` (one IIFE script). Feature modules live in `js/*.js` and are loaded **after** the core script, in this order:
`js/config.js`, `js/billing.js`, `js/studio.js`, `js/event.js`, `js/gallery.js`, `js/duo.js` (and `js/native.js` if added). Then `MC._extLoaded()` runs, and the core `init()` runs once fonts are ready. After `init()`, `MC._ready` is true and callbacks registered with `MC.onReady(fn)` run.

Rules for modules:
- Wrap your module in an IIFE, `'use strict'`. Never assume another optional module exists.
- Register hooks at load time; touch the DOM and call API functions inside `MC.onReady(...)`.
- Inject your own CSS with a `<style>` element. Reuse existing classes: `primary`, `primary green`, `secondary`, `iconbtn`, `chips`, `check`, `panel`, `screen`. CSS vars: `--gold --red --green --panel --line --text --muted --bg1 --bg2`.
- UI text is Korean, short, polite 해요체.

## Screens (ids)
`s-edition` (pick Christmas/설날, home), `s-intro` (start), `s-frame` (pick frame before shooting), `s-cam` (camera; `#stage` holds `<video id="video">`, `#count` countdown text, `#flash`), `s-select` (pick 4 of 8), `s-edit` (editor; tabs, `#out` canvas), `s-receive` (phone receive page, `?get=`).
To add a screen, append `<section class="screen" id="s-xxx">` inside `<main>` and call `MC.show('s-xxx')`.

## Slots (empty containers you can fill)
`#slotHeader` (inline, in header next to 🏠 홈으로), `#slotIntro` (under the start button on s-intro), `#slotCam` (camera side panel, above 촬영 시작), `#slotEdit` (editor action buttons area). Slots hide themselves while empty.

## Hooks (`MC.hooks`)
- `capture`: `null` or `() => HTMLCanvasElement|null`. If it returns a canvas, that canvas is used as the shot instead of the normal camera frame (4:3, e.g. 1600×1200).
- `recSource`: `null` or `() => CanvasImageSource|null`. If it returns something, the session video recorder draws it (scaled to 720×540) instead of `#video`.
- `afterShot`: array of `(index, canvas) => void`, called after each shot is stored in `MC.state.shots[index]`.
- `onShow`: array of `(screenId) => void`, called on every screen change.
- `onReset`: array of `() => void`, called when shots are cleared.
- `onEditor`: array of `() => void`, called after the editor opens.
- `compose`: array of `(ctx, L, cfg, {scale}) => void`, called while composing the frame image, after photos/titles and before stickers. `L` = layout (`L.W`, `L.H`, `L.k`, `L.footer` {x,y,w,h}, `L.slots`...). ctx is saved/restored around each call.
- `route`: array of `(URLSearchParams) => boolean`. Called during init (not for `?get=`). Return true if your module handled the URL (the edition loading screen is then skipped).

## Paid features
- `await MC.entitled(featureId)` → boolean, `await MC.requirePro(featureId)` → boolean (shows the paywall if needed). Defaults return true until `js/billing.js` replaces them. Feature ids: `duo`, `gallery`, `event`, `studio`.

## Functions and data on `MC` (available inside `onReady`)
state (`state.cfg`, `state.edition`, `state.shots` canvases, `state.selected`, `state.stickers`, `state.stream`, `state.mirror`, `state.timer`, `state.shooting`, `state.videoBlob`, `state.videoExt`, `state.demo`),
ED, $, $$, show(id), onScreen(id), toast(text), sleep(ms), stamp(),
compose(canvas,cfg,images,{scale,stickers,active,bgImg}), getLayout(id), exportCanvas() (final image canvas), buildFiles() (Promise of [{name,type,blob}] photo + video), images(),
makePeer() (PeerJS Peer with TURN), iceServers(), drawQR(text, canvas), appBase() (public web URL of the app, also inside the native app), saveBlob(blob,name), download(blob,name),
openCamera(demo,deviceId), stopCamera(), resetShots(), renderThumbs(), refreshPreviews(), captureVideo(videoEl) (4:3 center crop, honours mirror), shootAll(), cancelShooting(),
goFrame(), goSelect(), goEditor(), goEditionPicker(), setEdition(ed), render(), markAll(), buildTiles(), cfgFromPreset(id), applyPreset(id), savePrefs(), loadCfg(ed), startMusic(), startRec(), stopRec(keep),
beep(f), flash(), countdown(), confirmLeave(), printImg(), openShare(), PRESETS, BGS, IS_TOUCH, SHOTS, LIGHT_BGS, TITLE_FONTS, FILTERS.

`render()` also saves the current cfg to localStorage (per edition). Peer transfer pattern to copy: see `sendTo()` and `startReceive()` in index.html (JSON meta string, then ArrayBuffer chunks of 64 KB, `serialization:'raw'` on the connecting side).

## Added 2026-12-26

- `MC.hooks.layer` — `(ctx, L, cfg, {scale, stage})`, stage `'bg'` (after background) and `'photos'` (after photos, before decorations/text).
- `getLayout(type, cfg)` honours optional `cfg.slotGap`, `cfg.slotMargin`; `drawPhoto` honours `cfg.slotRadius`, `cfg.slotBorder`, `cfg.slotShadow`.
- `MC.ART` — the drawn sticker set.
- `MC.backend` (`configured`, `session()`, `user()` → `{id, is_anonymous, provider, name, email, photo}`, `onUser()`, `invoke()`), `MC.getIceServers()`, `MC.rooms.create/join/message`, `MC.auth` — see js/backend.js, js/auth.js, server/ (Cloudflare Worker) and firebase/README.md (Firebase Auth). With js/backend-config.js unconfigured, everything falls back to the old behaviour.

## Added 2026-12-26 (app shell)

- `js/library.js` → `MC.library`: on-device gallery (IndexedDB `momentcut-library`), grouped by owner (`'u:'+uid` when signed in with a real account, else `'local'`). `add(blob, meta)`, `list(owner?)`, `get(id)`, `remove(ids)`, `clear({owner}|{all:true})`, `count({all}?)`, `owners()`, `move(from,to)`, `estimate()`, `persist()`, `persisted()`, `onChange(fn)`, `captureNow(via)`. Finished 4-cuts are stored automatically (JPEG 0.92 + thumbnail) after clicks on `#saveBtn #jpgBtn #qrBtn #copyBtn #printBtn` and Ctrl+S; one copy per unique result; skipped in 행사 모드, in the frame generator, and on `?get` / `?join`.
- `MC.library.sync` — cloud sync hook, **off**: `register(adapter {upload(item, blob), remove(ids)})`; runs only when `MC_CONFIG.CLOUD_SYNC === true` and the user is signed in.
- `js/shell.js` → `MC.shell`: bottom tab bar (촬영 · 프레임 · 갤러리 · 함께 · 설정; see "Information architecture" below) and screens `s-library`, `s-together`, `s-settings`, `s-frametab`. `go(tab, {pane, back})` (tabs `shoot` `frame` `gallery` `together` `settings`; `'options'` is an alias of `go('settings', {pane:'shoot'})`), `openSettings(pane, {back:'cam'})`, `frameEditor()` (the sample-photo editor, still the 프레임 tab), `update()`, `tab()`, `saveFormat()`, `setSaveFormat('png'|'jpg')`, `addSettingsSection(title, node, {group, icon, order})` → a page of its own in 설정 (same title as an existing page = a card inside it). Body classes: `mc-tabs` (bar visible), `mc-framegen` (editor shows sample photos), `mc-shooting`. CSS var `--mc-tabbar-h`.
- Small exports for the shell: `MC.event.open()` (same as the 🔒 행사 모드 button / badge), `MC.event.options()`; `MC.auth.providers()`, `MC.auth.icon(p)`, `MC.auth.nameOf(u)`, `MC.auth.providerOf(u)`; `MC._studio.clearFrames()`, `MC._studio.count()`.

## Added 2026-12-26 (움직이는 네컷 · 포즈 가이드)

- `MC.hooks.files` — array of `() => file | file[] | null | Promise`, each file `{name, type, blob}`. `buildFiles()` (the QR transfer) appends what they return after the photo and the session video. Return only files that are already made; don't start long work here.
- `js/motion.js` → `MC.motion`: keeps ~2 s of low-res frames (288×216, 10 fps: 1.2 s before, the moment, 0.7 s after) around every shot, from `#video` (same crop/mirror as `captureVideo`) or `MC.hooks.recSource` when set (같이 찍기 host). If `MC.hooks.capture` is set without `recSource`, no clip is kept. Editor button in `#slotEdit` opens 움직이는 네컷: the frame from `MC.compose` with animated photo slots, saved as GIF (`lib/gifenc.js`, ≤ 4 MB, boomerang) or a short MP4/WebM via MediaRecorder; the GIF (and the clip, once made) also go into the QR transfer through `MC.hooks.files`. `on()`, `setOn(v)`, `available()`, `clipsFor()`, `makeGif(onProgress)`, `makeVideo(onProgress)`, `canVideo()`, `open()`. Pref `localStorage['momentcut:motion:v1']` (default on; off when `navigator.deviceMemory <= 2`).
- `lib/gifenc.js` → `window.MCGif`: `palette(rgbaList, n)` (median cut), `new Encoder(w, h, {palette, loop, tolerance})`, `.addFrame(rgba, {delay})`, `.size()`, `.finish()` → `Uint8Array`.
- `js/pose.js` → `MC.pose`: a pose card (original SVG silhouette + caption) at the top right of `#stage` while `#count` shows a countdown; DOM only, never in the photo. `on()`, `setOn(v)`, `order()`, `setOrder('seq'|'random')`, `list(edition)`, `forShot(n)`, `svg(id)`. Pref `localStorage['momentcut:pose:v1']` (default off).
- `MC.shell.addShootOption(title, node)` → a card in 설정 > 촬영, after 카메라.


## Added 2026-12-26 (사진 속 메시지)

- `js/message.js` → `MC.message`: `open(kind?)` (recorder dialog, `'voice'` ≤ 60 s / `'video'` ≤ 15 s), `attached()` → `{kind, durationMs, id, status}` | null (`status` `'local'|'uploading'|'uploaded'|'error'`), `detach()`, `playURL(id)` (`<public site>?msg=<id>`), `isConfigured()`.
- Uses `MC.hooks.compose` (QR plate in a bottom corner, only on `#out` and on offscreen export canvases; never in 행사 모드, the frame generator or guest routes), `MC.hooks.route` (`?msg=<id>` → screen `s-msg`, the play page), `onShow`, `onEditor`, `onReset`; adds a box to `#slotEdit`, a home card (`MC.shell.addHomeCard`, id `message`) and a 설정 section (`MC.shell.addSettingsSection('사진 속 메시지', …)`).
- Server: `POST /v1/message-create|message-photo` (raw body), `POST /v1/message-delete|message-list` (JSON), public `GET /m/<id>[/info|/photo]` — see `server/src/message.js`. Route modules plug into `server/src/index.js` through its `MODULES` list (`routes`, `http`, `health`, `cleanup`, `deleteUser`); rate-limit helpers live in `server/src/limits.js`.


## Added 2026-12-26 (행사 맞춤 · 행사 앨범 — js/eventkit.js)

- Load after js/pwa.js: `<script src="js/eventkit.js"></script>`. Screens `s-eventkit` (행사 맞춤: my events + wizard), `s-evalbum` (host 행사 앨범), `s-album` (guest page for `?album=<22-char id>`, routed with `MC.hooks.route`; body class `mcek-guest` hides the tab bar).
- `MC.eventkit` = `open()`, `openAlbum(eventId)`, `events()`, `active()`, `zip([{name, data: Blob|Uint8Array, date?}])` → `Blob` (store-only ZIP, UTF-8 names), `_t` (internals for tests).
- A generated frame is a normal 내 프레임 entry (`MC._studio.addFrame`): `bg:'studio'` + `bgFx`, slot styling, `logo`, title/phrase/brand line, and `overlay {pos:'over', strip, wide, square}` frame pictures stored with `MC._studio.putImage`. Uses `MC._studio.resizeLogo` when present.
- While an event collects, finished 4-cuts (editor open, save/QR/copy/print, a pause in decorating) and 손님 갤러리 photos go to `MC.library` with `owner 'ev:<eventId>'` (also in 행사 모드); the newest version of the same 4 shots replaces the older one. They never show in the normal 갤러리.
- Online album: server/src/album.js (route module, own D1 database `ALBUM_DB`). Client calls `MC.backend.invoke('album-create'|'album-delete')`, uploads with `POST {apiBase}/v1/album-upload?album=<id>` (raw `image/jpeg` ≤ 600 KB, Bearer ID token), guests use `POST /v1/album-view` without a token and `GET /album/<id>/<photo>.jpg`. Hidden behind a calm line while the backend is not configured or the host is not signed in with a real account.

- `MC.shell.addHomeCard({id, icon, title, desc, onClick, order, badge, label, when, showInEvent, showForGuest, className})` → handle `{id, el, update(patch), remove()}`; `MC.shell.removeHomeCard(id)`, `MC.shell.homeCards()`. Fixed orders: banner 0, 행사 모드 1, 손님 폰 2, 같이 찍기 3; raw buttons 90.

## Added 2026-12-26 (프레임 맞춤 음악 · 배경 — core, index.html)

- **Music follows the frame.** Every preset has a song (`MC.music.PRESET_SONG`), every song a mood (`calm|cozy|bright|party|elegant`, `MC.music.MOODS`). The core loops the current frame's song, alternating with at most one other song of the same mood and edition, and crossfades (~1 s) when the frame changes. It follows `state.cfg` by itself after every `MC.render()` (debounced 300 ms) and on `setEdition`; music still starts on the first gesture and never stops.
  A frame without a preset (내 프레임, 행사 맞춤, own colours) goes by `cfg.mood` (new string key in the default cfg, kept by `sanitizeCfg`), then by its background (song of the first preset using that `bg`), then by its colours.
  - `MC.music.forPreset(id)` → song id · `songFor(cfg)` → song id · `moodOf(cfg)` → mood · `moodForEvent(type)` (eventkit types → mood) · `songs(ed?)` → `[{id, ed, name, mood}]`
  - `MC.music.setMood(mood)`, `play(songId)`, `follow(cfg)` — crossfade now and hold that song while `state.cfg`'s preset/bg/mood stay the same (use `follow(E.cfg)` for a frame being edited outside `state.cfg`); `follow()` without an argument = follow `state.cfg` now. All return false and do nothing before the music has started (first gesture), so pages that must stay silent (`?msg=`) stay silent.
  - `MC.music.current()` → `{started, id, name, mood, ed, list}`.
- **Page background follows the frame / the finished 4-cut.** `<body>` gets `--mc-page-top --mc-page-bottom --mc-page-glow-a/b/c` inline (registered with `@property`, 600 ms fade; instant with reduced motion); without them the edition's own ink and glows show. Colours are kept dark enough that `--mc-faint` text is ≥ 4.5:1 on the brightest spot and `--mc-muted` ≥ 4.5:1 / text ≥ 7:1 on hover cards. The falling particles take the accent as a light tint.
  - Automatic per screen: `s-frame s-cam s-select s-shootopts s-frametab s-frames` → current frame; `s-edit` → sampled from `#out` once 4 photos are in (else the frame); `s-edition s-intro s-library s-settings s-together s-receive s-msg s-album s-evalbum s-eventkit s-gallery` → edition default. Other screens are left as they are.
  - `MC.ambience.fromCfg(cfg)`, `fromCanvas(canvas)` (any drawable: canvas/img/video), `reset()` — a module's call wins on the current screen until the next screen change; `auto()` hands control back. `MC.ambience.screen(id, 'cfg'|'out'|'reset'|null)` sets the automatic mode for a screen. `MC.ambience.current()` → `{top, bottom, glowA, glowB, glowC, tint, contrast}` or null.

- `js/shell.js` → `MC.shell`: bottom tab bar (촬영 · 프레임 · 갤러리 · 함께 · 설정; see "Information architecture" below) and screens `s-library`, `s-together`, `s-settings`, `s-frametab`. `go(tab, {pane, back})` (tabs `shoot` `frame` `gallery` `together` `settings`; `'options'` is an alias of `go('settings', {pane:'shoot'})`), `openSettings(pane, {back:'cam'})`, `frameEditor()` (the sample-photo editor, still the 프레임 tab), `update()`, `tab()`, `saveFormat()`, `setSaveFormat('png'|'jpg')`, `addSettingsSection(title, node, {group, icon, order})` → a page of its own in 설정 (same title as an existing page = a card inside it). Body classes: `mc-tabs` (bar visible), `mc-framegen` (editor shows sample photos), `mc-shooting`. CSS var `--mc-tabbar-h`.
- `MC.shell.addShootOption(title, node)` → a card in 설정 > 촬영, after 카메라.
- `MC.shell.addHomeCard({id, icon, title, desc, onClick, order, badge, label, when, showInEvent, showForGuest, className, tab, group})` → handle `{id, el, update(patch), remove()}`; `MC.shell.removeHomeCard(id)`, `MC.shell.homeCards()` (with `tab`, `group`). `tab`: `'together'` (default; `group` `'friends'` 친구와 · `'event'` 행사 · `'more'` 더 즐기기), `'home'` (#slotIntro under the start button; keep it rare, the home stays clean) or `'settings'` (a row in 설정, `group` `'shoot'|'account'|'photo'|'device'|'more'`, desc shown as its value). A raw `<button>` dropped into #slotIntro is moved to 함께 > 더 즐기기.

## Information architecture (2026-12-26, js/shell.js)

- **촬영** (s-intro): hero (wordmark, edition line, preview strips), 📸 start, one quiet line "🎄 크리스마스 에디션 · 에디션 바꾸기". No cards.
- **프레임**: `MC.frameTab.mount(#mcsFrameTab)` in s-frametab on every visit when js/frametab.js is loaded (it stays mounted, so `MC.frameTab.open()` comes back to this tab); else the frame generator (s-edit + body.mc-framegen).
- **갤러리** (s-library).
- **함께** (s-together): 친구와 — 멀리 있는 친구와 같이 찍기 (duo.js) · 행사 — 손님 폰으로 찍기 (gallery.js), 행사 모드 (event.js), 행사 맞춤, 행사 앨범 (eventkit.js; 앨범 once an event exists) · 더 즐기기 — anything else.
- **설정** (s-settings): grouped list; a row opens a page (phones: pushed page with ‹ 설정; ≥ 901px: list + page side by side). 촬영 — 촬영 (timer, filter, mirror, guide, countdown sound, addShootOption cards: 움직이는 네컷, 포즈 가이드, default layout/theme), 에디션 (opens the picker), 행사 모드 · 계정 — 계정 · 사진 — 사진 속 메시지 (message.js), 저장, 소리 · 이 기기 — 데이터, 앱 (when installable), 정보 · 더 보기 — other addSettingsSection pages.
- Camera panel: a one-line summary (움직이는 네컷 켬 · 포즈 가이드 끔) and "⚙︎ 촬영 옵션" → 설정 > 촬영 with ‹ 카메라 back. motion.js / pose.js add their camera checkboxes only when the shell is missing.
- Editor (#slotEdit): 움직이는 네컷 (GIF/영상) and 사진 속 메시지 are save/share actions there, not home cards.



## Added 2026-12-26 (프레임 탭 — js/frametab.js)

- Load right after js/studio.js: `<script src="js/frametab.js"></script>`.
- `MC.frameTab` = `mount(container)` (renders into any element; deferred until ready), `unmount()` (the open draft is kept), `open(id? | 'new' | 'blank')` (no arg = 내 프레임 grid; shows the mounted host's screen — via `MC.shell.go('frame')` when it isn't active — or, when nothing is mounted, its own `<section id="s-frames">`), `mode()` → `'grid'|'edit'`, `dirty()`, `onShoot` (null, or `(frame) => void` called after "이 프레임으로 찍기" applied the frame; default goes to `s-frame`).
- The editor edits its own draft cfg; the shooting cfg changes only on "이 프레임으로 찍기", or on 저장 of the frame that is in use (same edition). Draft kept in `localStorage['momentcut:frametab:draft']` (survives tab switches and reloads); last tool group in `momentcut:frametab:v1`.
- js/studio.js edit ops now take an optional target `T = {cfg, render(), soon(), mark(), sync(part), lists(), sel}` (default: the live cfg + editor UI): `MC._studio.ops.{overlayFromFile, removeOverlay, setOverlayPos, plainFrame, downloadTemplate, setFx, setCore, setSlot, setSlotBorder, resetSlots, addText, setTxt, dupText, delText, setLogo, setPos, removeLogo, logoFromFile}`. Also `getFrame(id)`, `updateFrame(id, {cfg?, name?})`, `renameFrame(id, name?)`, `duplicateFrame(id)`, `deleteFrame(id, {ask:false}?)`, `renderPreview(canvas, cfg, {scale, images, layout})`, `importShareCode(code)`, `makeShareCode(cfg?, name?)`, `copyShareCode(frame?)`, `applyFrame(fr, {quiet}?)` → true/false, `hitText(p, cfg?)`, `makeTemplate(layout, cfg?)`, `sig`, `overlayIds`, `dropImages`, `onChange(fn)` / `onRedraw(fn)` (return an unsubscribe function), `consts`.

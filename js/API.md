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

## Added 2026-12-26 (단체 모드: 4컷 · 6컷 · 9컷 — core, index.html)

- Layouts: `strip` `wide` `square` (4 photos, unchanged) and `grid6` (2×3, 1200×1600, k 1.7), `grid6w` (3×2, 1800×1200, k 1.75), `grid9` (3×3, 1200×1200, k 1.7). Photos stay 4:3; every layout object from `getLayout` now also has `n`, `cols`, `rows`. Corners decorate the first and the **last** slot (was `slots[3]`).
- Shots per session: 4컷 8 · 6컷 10 · 9컷 12 (`MC.SHOT_PLAN`). `MC.SHOTS` is now a getter that follows the current layout (read it when you need it, don't cache it). The select screen asks for `MC.photoCount()` photos.
- Exported **at load time** (modules can read them before init): `MC.LAYOUTS` (`[{id, n, name, grid}]`), `MC.PHOTO_COUNTS` (`[4, 6, 9]`), `MC.SHOT_PLAN`, `MC.photoCount(layout?)` (default: current), `MC.shotCount(layout?)`, `MC.layoutsFor(n)`, `MC.layoutName(id)` (`세로` … `6컷 가로`, `9컷 사각형`), `MC.layInfo(id)`, `MC.isLayout(id)`. After init also `MC.setLayout(id)`, `MC.setPhotoCount(n)` (keeps the shape when it can and remembers the last shape per count), `MC.syncCount()`.
- Rule for modules: never assume 4 selected photos or 8 shots — compare with `MC.photoCount()` / `MC.SHOTS` (feature-detect: `typeof MC.photoCount === 'function' ? MC.photoCount() : 4`). Never validate a layout against a hard-coded `['strip','wide','square']`; use `MC.LAYOUTS` / `MC.isLayout`.
- UI: 사진 수 segment `#preCountSeg` (frame picker) and `#countSeg` (editor 프레임 tab) with hints `#preCountHint` `#countHint`; the shape segments `#preLayoutSeg` `#layoutSeg` hold all six buttons and hide the ones of other counts. In the editor with real photos a new count goes to the select screen; a count that needs more shots than were taken is marked `aria-disabled` and explains itself. Select title `#selTitle`.


## Added 2026-12-26 (배경 바꾸기 · 필터와 보정 · 손글씨 낙서 — js/photofx.js, js/doodle.js)

- Load after js/eventkit.js: `<script src="js/photofx.js"></script>` `<script src="js/doodle.js"></script>` (doodle.js adds its editor tab at load time, before the core binds `#tabs`).
- Core: `MC.hooks.photo` — array of `(shotCanvas, shotIndex) => canvas|null`, run inside `filtered()` before the filter (cached with it; call `MC.clearCacheFor(i)` when your result changes). `MC.hooks.layer` gets a third stage `'top'` after the stickers. `FILTERS` gains `vintage 빈티지`, `clear 맑게`, `cool 차갑게`, `vivid 선명하게` (camera and editor).
- `MC.photofx` (editor 사진 tab: 보정 sliders + 배경 바꾸기): `sig()`, `state()`, `setBg(id, shotIndex[]?)` (ids from `backgrounds()`: `none`, `blur`, scenes, `upload`), `setAdjust({skin 0..100, bright, contrast -40..40})`, `reset()`, `motionFrame(shotIndex, imageData, key)` (js/motion.js applies it to the clip frames), `loadSegmenter()`. Per-session only: cleared on `onReset`; `MC.state.shots` never change.
- `MC.vision.load()` → `Promise<{mod, fileset}>`: one shared, lazy `import()` of lib/mediapipe/vision_bundle.mjs (@mediapipe/tasks-vision 0.10.35) + its wasm fileset, for every module that uses MediaPipe. `MC.vision.base` = `'lib/mediapipe/'`.
- `MC.doodle` (editor tab 낙서): `sig()`, `has()`, `strokes()`, `undo()`, `redo()`, `clear()`, `open()`, `setTool('pen'|'brush'|'hl'|'eraser')`, `setColor('#rrggbb')`, `setSize(1..30)`. Strokes live in `MC.state.doodle` (layout units), drawn by the `'top'` layer stage on `#out` and on offscreen copies of `state.cfg` (save/QR/print/gallery/motion), never on tiles or previews. Pref `localStorage['momentcut:doodle:v1']` (tool/colour/size only).
- js/motion.js and js/library.js include `MC.photofx.sig()` / `MC.doodle.sig()` in their change signatures.


## Added 2026-12-26 (폰으로 셔터 · 동작 셔터 · 포즈 미션)

- Load after js/eventkit.js: `<script src="js/gesture.js"></script>` and `<script src="js/remote.js"></script>`.
- `js/remote.js` → `MC.remote` = `open()` (host dialog with QR), `close()`, `connected()`, `hosting()`, `press(src)` → `'shot'|'start'|'busy'|'not-cam'|'guest'`, `status()`. Camera button `#mcrCamBtn` in `#slotCam`; phone page `s-remote` for `?remote=<peer id>` (`MC.hooks.route`; body class `mcr-remote` hides the tab bar and header buttons; the page stays silent). Peer id `mcrc` + 32 hex (128-bit, `crypto.getRandomValues`), or the server's `mc…` id from `MC.rooms.create('remote')` when the backend has the `remote` kind (then a 6-digit code works too, `MC.rooms.join(code,'remote')`). JSON messages ≤ 512 chars: phone → host `hello shoot stop timer{v} retake ping`; host → phone `st{…} shot{n} msg{text} busy bye`. The phone never gets photos. Home card `remote` (함께 › 친구와).
- `js/gesture.js` → `MC.gesture` = `on(kind)`, `setOn(kind, v)`, `available(kind)`, `state()`, `press(src)`; kind `'hand'|'voice'`, pref `localStorage['momentcut:gesture:v1']`. 설정 › 촬영 card 동작 셔터. Hand: `lib/mediapipe/` (@mediapipe/tasks-vision **0.10.35** — 1.x sends usage metrics to Google; keep 0.10.x), model `lib/mediapipe/gesture_recognizer.task`, loaded with `import()` on first use, ~6 fps, Victory / Open_Palm held 0.5 s. Voice: Web Speech API (`ko-KR`, 김치/치즈), hidden where missing. Neither fires during a running countdown.
- `js/pose.js` adds 포즈 미션 게임: `MC.pose.mission()`, `setMission(v)`, `missions(ed)`, `missionFor(n)`, `results()` → `{total, done, ids}`, `markDone(shotIndex, v?)`, `sticker()`, `setSticker(v)`; prefs `mission`, `stick` in `momentcut:pose:v1`. Editor box `.mcp-mbox` in `#slotEdit`; mission names on the photos through `MC.hooks.layer` (stage `'photos'`, `#out` and export canvases only, off by default). Home card `posemission` (함께 › 더 즐기기).
- Core (optional): `MC.setCamIdle()` is exported; remote.js falls back to the same label/button text without it.


## Added 2026-12-26 (더 만들기 · 플립북 · 옷 색 맞춤 · 입체 보기 · 날짜·날씨 도장 · 반려동물 · 카드)

Load after js/eventkit.js, js/flipbook.js first: `flipbook.js outfit.js tilt.js stamp.js pet.js cards.js`.
- `MC.editorMore` (js/flipbook.js) — one "✨ 더 만들기" button in `#slotEdit` that opens a sheet of extra makers, so the editor's button row stays short. `add({id, icon, title, desc (string or () => string), onClick, order, when})` → `{remove()}`; `when()` returns true or a string (why not; the tile is shown disabled with it). `open()`, `close()`, `items()`. Orders: 플립북 10, 카드 15, 입체 보기 20, 옷 색 맞춤 30, 날짜·날씨 도장 40.
- `MC.flipbook` — `open()`, `available()`, `pages()` → `{kind:'motion'|'stills', list:[canvas]}` (motion frames from `MC.motion.clipsFor()`, ≤ 64 pages; else the 8 stills, filtered), `makeVideo(onProgress, tok)` (MediaRecorder, 720×720, 30 fps, real time ≈ 6–9 s), `makeGif(onProgress, tok)` (≤ 5 MB, shrinks and retries), `canVideo()`. Cover → pages → finished 4-cut; procedural paper, binding, page curl from texture-mapped triangles. Adds the made file to `MC.hooks.files` (QR transfer).
- `MC.outfit` — `open()`, `analyse()` (lower-centre region of the 4 photos; person mask from `MC.photofx.personMask(canvas)` or `.mask(canvas)` when that exists — canvas / ImageData, alpha = person; skin removed; k-means in Lab) → `{colors:[{hex, share, h, s, l}], neutral, main, accent}`, `schemes(res)` → 3 × `{id, name, why, fx:{mode,c1,c2,angle,size}, title, text}` (contrast ≥ 4.5 text / 3 title), `apply(scheme)` (via `MC._studio.ops.setFx/setCore`, else sets `state.cfg` directly), `undo()`.
- `MC.tilt` — `open()` (viewer: DeviceOrientation with the iOS permission asked from a tap, mouse, drag; idle sway unless reduced motion), `layers(scale)` (photos read through `MC.hooks.layer` stage `'photos'`, frame = finished frame minus plain photo pixels, stickers drawn apart), `draw(ctx, layers, tx, ty)`, `makeLoop()` → `{blob, name}` (3 s loop ×2, MP4/WebM; GIF when the browser can't record).
- `MC.stamp2` (js/stamp.js; `MC.stamp` is the core's file-name time stamp) — round postmark (date · city · sky + °C) drawn by a `MC.hooks.compose` hook only on `#out` and offscreen export canvases, never in the frame generator or guest routes. `on()`, `setOn(v)`, `prefs()`, `set(patch)`, `refresh()` (geolocation → rounded to 2 decimals → MET Norway Locationforecast 2.0 + BigDataCloud reverse-geocode-client; result cached in sessionStorage `momentcut:stamp:wx`, the position is never stored), `data()`, `draw(ctx, L, cfg, scale)`, `open()`. Prefs `localStorage['momentcut:stamp:v1']`. Open-Meteo only when `MC_CONFIG.STAMP_WEATHER` lists `'openmeteo'` (its free API is non-commercial only). 설정 page "날짜·날씨 도장" (group 사진).
- `MC.pet` — `on()`, `setOn(v)`, `sound(id?)`, `play(id?)` (WebAudio: squeak, whistle, chime "이리 와", bell, kiss; `mix` rotates), `addFrames()` (3 pet frames into 내 프레임, skips names that exist), `frames()`, `ART` (pet_paw, pet_paw_pink, pet_bone, pet_fish, pet_yarn, pet_dog, pet_cat, pet_heart — also added to `MC.ART`/`MC.ART_NAMES`), `open()`. Plays when `#count` shows the last second (or the manual prompt), once per shot. Camera option card (설정 > 촬영), home card `pet` (함께 > 더 즐기기), a "🐾 반려동물" sticker row after `#stickers` while pet mode is on or a pet frame is used. Prefs `localStorage['momentcut:pet:v1']`.
- `MC.cards` — `open(kind?, template?)` (kinds `postcard` 4×6 in front/back, `invite` and `thanks` 5×7 in folded cover/inside), `render(pageIndex | 'sheet-out' | 'sheet-in', {scale})` (300 dpi), `pages()`, `makePDF()` (one JPEG page per side; folded cards as 10×7 in sheets with a fold mark), `print()` (same sheets, `@page` sized), `state()`. Text fields saved in `localStorage['momentcut:cards:v1']`.


## Added 2026-12-26 (릴레이 네컷 · 타임캡슐 · 우리 앨범 · 긁어서 공개)

- Load after js/eventkit.js: `js/relay.js`, `js/gift.js`, `js/capsule.js`, `js/ouralbum.js` (each works alone).
- `js/relay.js` → `MC.relay = { open(), openRelay(id), offline(), isConfigured(), known() }`. Screen `s-relay`; `?relay=<22-char id>` (route; body `mcr-guest` hides the tab bar and keeps the music quiet). Card in 함께 > 친구와 (`id 'relay'`). Slots follow the frame's layout (4/6/9). The frame travels as a "portable" cfg (no `overlay`, logo only ≤ 40 KB). The finished photo is composed on each device with `MC.compose` (on a canvas inside the document, so editor-only compose hooks stay out). Without the backend: 한 기기로 돌려 찍기 (pass-the-phone) only. "꾸미기" loads the cuts into the editor (`state.shots`, `state.selected`, `state.cfg`).
- `js/gift.js` → `MC.gift = { open(), openGift(id), isConfigured(), mountScratch(box, {src, w, h, cover, reduced, sound, threshold, onReveal, onProgress}), htmlFile(jpegBlob, {from, note, cover, w, h}) }`. Editor button `#mcgfBtn` (in `#mcsoActs`, a row in `#slotEdit` shared with capsule.js); screen `s-gift` for `?gift=<id>` (body `mcgf-guest`); 설정 page '선물 링크'. `mountScratch` is self-contained and is copied into the offline HTML file.
- `js/capsule.js` → `MC.capsule = { open(), list(), due(), view(id), redo(id), compare(), ics(id) }`. localStorage `momentcut:capsule:v1`; photo in `MC.library` (`via 'capsule'`, plus `{capsule:{id, due}}` metadata when `MC.library.update` exists). Editor button `#mctcBtn`; home card `id 'capsule'` with `tab:'home'`, visible only while a capsule is due; note `#mctcLibNote` in 갤러리; 설정 page '타임캡슐'; `?capsule=<id>` (the .ics link) opens it on this device.
- `js/ouralbum.js` → `MC.ourAlbum = { open(), openBook(gid), groups(), create(name, emoji), tag(itemId, gid, on), remove(gid), items(gid), tagDialog(itemId), pdf(gid), longImage(gid), onChange(fn) }`. localStorage `momentcut:ouralbum:v1`; strip `#mcoaStrip` in 갤러리; card in 함께 > 더 즐기기 (`id 'ouralbum'`); uses `MC.shell.addViewerAction` when present.
- `MC.library.update(id, patch)` and `MC.library.lastCaptured()` → `{id, current}` (library patch). `MC.shell.addViewerAction({id, label, onClick(item, blob)})` → a button in the 갤러리 photo viewer (shell patch).
- Server: `server/src/relay.js` (`relay-create|relay-cut|relay-view|relay-mine|relay-manage`, `GET /relay/<id>/<cut>.jpg`) and `server/src/gift.js` (`gift-create|gift-view|gift-mine|gift-delete`, `GET /gift/<id>.jpg`), own D1 database `SOCIAL_DB` (`migrations-social/`), caps `SOCIAL_*`, `RELAY_*`, `GIFT_*` in wrangler.toml.


## Added 2026-12-26 (프레임 마켓 · 크레딧 · 내 계정 — TEST MODE)

- Load after js/eventkit.js, in this order: `<script src="js/wallet.js"></script>`, `<script src="js/account.js"></script>`, `<script src="js/market.js"></script>` (market.js needs the shell's `s-frametab`; wallet.js is used by the other two). Server: `server/src/account.js`, `wallet.js`, `market.js`; guide `server/MARKET.md`.
- `MC.wallet` (js/wallet.js): `available()`, `signedIn()`, `native()`, `state()` → `{balance, earned, history, orders, mode, refundDays}` | null, `refresh()`, `packages()`, `topup(packageId, 'stripe'|'test')` (web: redirects to Stripe Checkout; native: RevenueCat consumable, only when `MC_CONFIG.CREDITS.NATIVE_PURCHASES`), `refund(orderId)`, `fmt(n)`, `won(n)`, `errText(e)`, `onChange(fn)` → unsubscribe, `renderPanel(container)`, `topupSheet(need?)` → Promise<boolean>, `deleteNote()` (text for the account-delete warning). Uses `MC.hooks.route` for `?mc_pay=done|cancel&order=…` (back from Stripe; stripped from the URL). The server is the source of truth; the client never sends an amount.
- `MC.account` (js/account.js): `open('profile'|'wallet'|'owned'|'sales')` → 설정 > 계정 with the 내 정보 card (a `MC.shell.addSettingsSection('계정', …)` card under the login box), `view()`, `refresh()`, `available()`. Hidden unless the backend is configured and the user has a real login.
- `MC.market` (js/market.js): a "내 프레임 | 프레임 마켓" switch at the top of `#s-frametab` (hidden while `MC.frameTab.mode() === 'edit'`, body class `mkt-editing`); without the frame tab, its own screen `s-market`. `open(sort?)`, `close()`, `isOpen()`, `refresh()`, `openItem(id)`, `openUpload(item?)`, `renderOwned(container)`, `renderSales(container)`. Listings are `momentcut-frame` files (same JSON as 파일로 내보내기) + a creator-made JPEG thumbnail; downloads go through `MC._studio.importText`. Local prefs: `momentcut:market:v1`, `momentcut:market:got`, `momentcut:market:hidden-sellers`.
- `MC_CONFIG.CREDITS {NATIVE_PURCHASES, PACKS}` and `MC_CONFIG.MARKET {ENABLED, PRICE_STEPS}` (js/config.js).
- Server route modules: `server/src/index.js` has `CORE_MODULES` (messages, album, account, wallet, market) and `EXTRA_MODULES = []` — new modules go into EXTRA_MODULES.


## Added 2026-12-26 (요금제 · 이용권 · 워터마크 · 잠긴 프레임 — js/billing.js, js/pricing.js)

- `MC_CONFIG` (js/config.js): `ALL_FREE` (false = week 1 on), `PAYMENT_MODE` (`'test'`: web buy buttons are "테스트 결제", nothing is charged, the grant lives in this browser's localStorage), `FREE_WATERMARK`, `FREE_SHARE` (0.5), `PRICES {productId: {KRW, USD cents}}`, `DEVICES`, `FEATURES {id: {tier, name, desc}}`, `PRODUCTS {PASS_BASIC, PASS_EVENT, PASS_PRO, CUSTOM_FRAME, legacy EVENT_PASS/PRO_*}`.
- Tiers `free < basic < event < pro`. Feature ids for `MC.entitled(f)` / `MC.requirePro(f)`: `nomark frames stickers` (basic), `studio event gallery` (event), `duo album` (pro). Old ids still read: `event_pass_7d` → 행사, a `pro` subscription entitlement with an expiry → 프로. Entitlements without an expiry are ignored (passes end at purchase + 7 days).
- `MC.billing`: `open(feature | 'frame' | null)` → Promise<boolean>, `close()`, `buy(productId)`, `restore()`, `state()` → `{tiers, frames, tier, until, active, source}`, `tier()`, `has(f)` (sync), `needTier(f)`, `onChange(fn)` → unsubscribe, `currency()` / `setCurrency('KRW'|'USD')`, `price(id, cur?)`, `storePrice(id)` (native), `native()`, `testMode()`, `resetTest()`, `noMark()`, `locked(kind, i, n)`, `presetLocked(id)`, `drawMark(ctx, L, scale)`, `frames {bought, used, left, isPaid(id), claim(id), need(), note(), price()}`.
- Watermark: `MC.hooks.layer` stage `'top'`, only on `#out` and offscreen copies of `state.cfg` (save, QR, print, gallery, GIF), never on tiles, previews or the frame generator; moves to a free bottom corner when the message QR or the date stamp uses one. The session video drops its "Moment Cut" line once a pass is active.
- Locks (core): about half of each edition's frames (`#presets`, `#prePresets`, and every `MC.applyPreset`) and stickers (`#stickers`) are free; the rest show `.mc-locked` + `.mc-lock` and open the paywall. `MC.buildStickers()` is exported for js/billing.js.
- Custom frames: a new frame saved in 프레임 탭 / 꾸미기 > 내 프레임으로 저장 / 복제 needs one `custom_frame` purchase (`MC._studio.frameGate()`, `frameClaim(id)`). Editing a saved frame, imports, share codes, market downloads and 행사 맞춤 frames are free; deleting a paid frame frees its place.
- `MC.pricing = {open(), render(el), refresh()}` — 설정 › 계정 › 요금제 (pane id `pricing`); `window.MCPricing.{render, rows, price, mountPage}` also drives pricing.html.


## Added 2026-12-26 (English UI — js/i18n-en.js, js/i18n.js, js/pagelang.js)

- Load order: `js/i18n-en.js` and `js/i18n.js` come **before** the core script (so default photo texts are made in the right language); `i18n.js` also works when loaded later and then attaches to `window.MC`. Korean stays the source language: write UI text in Korean as before.
- `MC.t(koreanText, vars)` → the text in the current language (`{0}`/`{name}` filled from `vars`); `MC.lang()` → `'ko'|'en'`; `MC.setLang(l)`; `MC.onLang(fn)` → unsubscribe; `MC.hooks.onLang` (array of `(lang) => void`); `MC.i18n = {t, lang, setLang, onLang, translate(text) → English|null, orig(node|element) → the Korean the code wrote, misses(), apply(root), dict}`; also `window.MCI18N` (same object, available before the core).
- Choice: `localStorage['momentcut:lang']` (`'ko'|'en'`, also read by js/billing.js and js/pricing.js for KRW/USD), else `?lang=en|ko`, else English when `navigator.language` doesn't start with `ko`. jsdom keeps Korean unless the test sets `momentcut:lang`. UI: 설정 › 이 기기 › 언어 (한국어 / English), and an EN/한 button in `#slotHeader` on `s-edition`/`s-intro` (body class `mci-home`).
- DOM pass: a MutationObserver swaps Korean text nodes and `aria-label title placeholder alt aria-description aria-roledescription data-tip` (+ `value` of button inputs) for English as they appear; Korean originals are kept per node, so switching back restores the exact Korean. `alert/confirm/prompt`, `navigator.share` title/text and `navigator.clipboard.writeText` are translated too. Not translated: `<script> <style> <textarea>`, contenteditable, `[translate="no"]`, `[data-no-i18n]` (put that on user-typed text you render, and on anything that must stay as is).
- Rules for modules: never read UI text back from the DOM to make decisions (use `MC.i18n.orig(el)` if you must); text drawn on a canvas is not translated by the DOM pass — wrap UI defaults with `MC.t(...)` (never text the user typed); a value that becomes user data (a suggested phrase put into an input) goes through `MC.t` when it is set. Dates: use `MC.lang() === 'en' ? 'en-US' : 'ko-KR'` for `toLocale*String`.
- Dictionary: keys are the exact Korean UI strings; `{0}`… are template parts. Lookup order: exact → dates/counters (`3장` → 3 photos, `12월 26일` → Dec 26) → templates → sentences / ` · ` pieces → surrounding emoji and marks → Korean runs → short word groups → templates with the user's own text kept (`"송년회" 행사를 지울까요?`). Unknown text stays Korean and is listed by `MC.i18n.misses()`.
- New strings: add the Korean → English pair to `window.MC_I18N_EN` in js/i18n-en.js (one `"한국어":"English"` entry per line, valid JS). A string the dictionary lacks just stays Korean in English mode.
- Static pages: `js/pagelang.js` adds the 한국어/English switch (`#plSwitch` in the nav). Korean shows the page as before; English hides `[data-pl="ko"]`. pricing.html loads i18n deferred so its plan table is translated by the same dictionary.

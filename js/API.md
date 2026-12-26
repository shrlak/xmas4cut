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

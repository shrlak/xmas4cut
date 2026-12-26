# App Review notes — Moment Cut

Paste the block below into App Store Connect › App Review Information › Notes (limit 4,000 characters, per Apple's In-App Purchase information reference: "Review Notes: No more than 4,000 characters"). The same text, shortened, works for Google Play › App access.
Replace the `{{…}}` placeholders and check button names against the final build (Duo/Gallery/Event UI is still being built; names marked † are provisional).

```
NO LOGIN NEEDED
Moment Cut has no accounts. Everything works right after launch; no demo account is required.

WHAT THE APP DOES
A holiday 4-cut photo booth (Christmas and Korean Lunar New Year editions). Pick a frame, take 8 photos with the device camera, pick 4, decorate (backgrounds, hand-drawn stickers, text, fonts, date), then save to Photos, share or print. A short session video is recorded on the device from the camera only (no microphone). Background music is synthesized in the app from public-domain melodies and original tunes.

NATIVE FEATURES (beyond a website)
- Live camera with a camera picker (front/back), countdown timer, mirror and grid
- On-device video recording of the session
- Save photo and video to the Photos library (add-only permission)
- Share sheet and AirPrint
- In-app purchases with StoreKit (via RevenueCat), Restore Purchases
- Device-to-device transfer over WebRTC (QR code) and a two-device live "Duo" mode
- Event (kiosk) mode with PIN lock and auto-reset, for use on an iPad at parties

NO CAMERA? DEMO MODE
If the camera is unavailable or permission is denied (e.g. Simulator), the start screen shows "카메라 없이 체험해 보기" (Try without a camera). Tap it: a built-in animated demo camera (labelled "데모 카메라") replaces the live camera, so the whole flow (shoot 8, pick 4, decorate, save) can be tested.

PURCHASES (sandbox)
Products: pass_basic_7d, pass_event_7d, pass_pro_7d (non-renewing, 7 days; they never renew) and custom_frame (consumable, one per self-made frame). No auto-renewable subscriptions.
To test: tap any locked feature, a frame or sticker with a lock, or "워터마크 없애기"† in the editor, choose a pass, confirm with your sandbox Apple Account. The features unlock at once. The full plan table is at 설정 › 요금제† and "요금제 자세히 보기"† on the paywall. "Restore Purchases"† is on the same screen. Terms of Use and Privacy Policy links are on the paywall.
Free: shooting, decorating, saving and sharing, with a small "Moment Cut" watermark and half of each edition's frames and stickers. Basic: no watermark, all frames and stickers. Event: + logo frame, Event mode, Guest phone gallery. Pro: + Duo, albums. Custom frame: 프레임 tab › 만들기 › 저장† asks for one custom_frame purchase per new frame. No ads.

HOW TO TEST EACH PAID FEATURE
1. Event mode (one device, Event pass): 함께 › "행사 모드"† › set any 4-digit PIN › the app locks into the start screen and resets after each guest. To exit, tap the corner lock and enter the PIN.
2. Logo frame (one device): in the editor, Frame tab › "로고 넣기"† › choose any image. The logo is stored only on the device.
3. Guest phone gallery (one device + any phone or computer browser): on the host, "손님 폰 갤러리"† shows a QR. Scan it with another phone's camera; it opens the web receiver page, and photos sent from there appear on the host. Works on Wi-Fi or cellular.
4. Duo "멀리 있는 친구와 같이 찍기" (needs two devices): Device A › Duo › "방 만들기"† shows a 6-digit code. Device B › Duo › "코드로 들어가기"† › enter the code. Both live camera views (video only, no audio) appear side by side in one frame; tap Shoot and the merged photos go through the normal pick-4/decorate flow. Either side can end the session at any time ("연결 끊기"†). Only the host device needs the Pro pass.{{CONFIRM}}
   If you have only one device, a screen recording of the full Duo flow is here: {{DUO_DEMO_VIDEO_URL}}

PRIVACY / NETWORK
There are no developer servers. Photos and videos are created and stored on the device. QR transfer and Duo use WebRTC peer-to-peer (DTLS/SRTP encrypted). The public PeerJS signalling server (0.peerjs.com) only exchanges connection IDs; a Metered.ca TURN relay may forward encrypted packets when a direct connection fails. Duo connects only people who share a code with each other; there is no stranger matching, profiles, public posting or chat text. Purchases are verified by RevenueCat with an anonymous ID. No analytics, no tracking, no ATT prompt.

Encryption: only standard HTTPS/TLS and the OS/WebKit WebRTC stack (ITSAppUsesNonExemptEncryption = NO).

Contact: {{CONTACT_EMAIL}}
```

## Notes for the owner (not for Apple)
- `{{CONFIRM}}`: the code (js/duo.js) only asks the host for a pass (MC.requirePro('duo') → Pro); the guest joins free. Keep the sentence, remove `{{CONFIRM}}`.
- `{{DUO_DEMO_VIDEO_URL}}`: record both screens (e.g. iPhone + iPad side by side) and upload as an unlisted video, or attach it under App Review Information › Attachment. Apple Guideline 2.3.1(a): "All new features, functionality, and product changes must be described with specificity in the Notes for Review section" — https://developer.apple.com/app-store/review/guidelines/
- Guideline 4.2 ("features, content, and UI that elevate it beyond a repackaged website") is the main risk for a web-view based app; the "NATIVE FEATURES" list answers it. Make sure each listed item really is native in the final build (Photos save, share sheet, StoreKit, haptics if any), and delete any line that is not.
- Guideline 1.2 (UGC/chat: report, block, contact info): Duo is private and code-based. Having a visible "연결 끊기" button and the support link in the app helps if the reviewer asks.
- Before submitting, run the notes through a character count (must stay ≤ 4,000).

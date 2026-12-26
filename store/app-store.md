# Moment Cut — App Store Connect 입력값 (KR / EN)

작성일: 2026-12-26 · 기준 문서는 각 항목 옆 **Source**에 적었어요. 글자 수는 `/tmp` 검사 스크립트로 셌어요(공백·줄바꿈 포함). `[미확인]` 표시는 공식 문서로 확인하지 못한 부분이에요.

> 기본 언어(Primary Language): **한국어**. 영어(U.S.)는 현지화로 추가.
> 앱 화면 언어 (2026-12-26): 앱에 **영어 UI**가 들어갔어요. 기기 언어가 한국어가 아니면 영어로 열리고, 설정 › 언어(Settings › Language) 또는 홈 화면의 EN/한 단추로 바꿔요. 그래서 App Store의 영어(U.S.) 현지화와 스크린샷(영어 기기로 찍기)이 실제 앱과 맞아요. 웹의 요금제·약관·개인정보·고객지원 페이지도 한국어/English 전환이 있어요.
> 가격 (2026-12-26 오너 결정): 베이직 이용권 ₩9,900 / $9.99 · 행사 이용권 ₩12,900 / $12.99 · 프로 이용권 ₩15,000 / $14.99 (모두 7일, 비갱신) · 내 프레임 1개 ₩4,900 / $4.99. App Store Connect에서 기준 국가 가격을 고르면 다른 나라 가격은 Apple이 맞춰요.

---

## 1. 앱 정보 (App Information)

**Source (이름·부제 한도):** Apple, *App information* — "The name must be at least two characters and no more than 30 characters." / Subtitle "can't be longer than 30 characters." https://developer.apple.com/help/app-store-connect/reference/app-information/app-information/

### 이름 KR (≤30)
```
Moment Cut - 네컷 포토부스
```
### Name EN (≤30)
```
Moment Cut: 4-Cut Photo Booth
```
### 부제 KR (≤30)
```
크리스마스·설날 감성 네컷 사진
```
### Subtitle EN (≤30)
```
Holiday 4-cut photo strips
```

- **Primary category:** Photo & Video · **Secondary (선택):** Entertainment (권장, 선택 사항)
- **Bundle ID (제안):** `io.github.shrlak.momentcut` — 빌드를 올린 뒤에는 바꿀 수 없어요(위 Source: "can't change this property after you upload a build"). 네이티브 셸 담당과 맞춰 확정하세요. `[오너 확정 필요]`
- **SKU (제안):** `momentcut-ios-001` (영문·숫자·하이픈·마침표·밑줄, 맨 앞은 영문/숫자)
- **Content Rights:** "No, it does not contain, show, or access third-party content." — 근거: 배경음악은 앱이 직접 합성하는 퍼블릭 도메인 선율(캐럴·아리랑 등)과 자작곡, 프레임·스티커는 직접 그린 그림, 글꼴은 아래 라이선스(OFL/Apache 2.0)로 재배포 허용. 사용자가 찍은 사진은 사용자 본인 콘텐츠예요. (Source 위 페이지: "Apps that contain, show, or access third-party content must have all the necessary rights…")
- **글꼴 라이선스** (index.html의 Google Fonts 링크에 있는 7종 전부 확인, 2026-12-26). fonts.google.com은 스크립트로 그려져 본문을 읽을 수 없어서, fonts.google.com이 배포하는 공식 저장소 google/fonts의 `METADATA.pb`로 확인했어요. 모두 앱 번들에 넣어 재배포·상업적 사용 가능 (OFL은 글꼴 단독 판매 금지, 라이선스 문서 동봉).

| 글꼴 | 라이선스 | 디자이너 | 확인 경로 |
|---|---|---|---|
| Jua | SIL OFL 1.1 | Woowahan Brothers | https://github.com/google/fonts/tree/main/ofl/jua · https://fonts.google.com/specimen/Jua |
| Gaegu | SIL OFL 1.1 | JIKJI SOFT | https://github.com/google/fonts/tree/main/ofl/gaegu |
| Dancing Script | SIL OFL 1.1 | Impallari Type | https://github.com/google/fonts/tree/main/ofl/dancingscript |
| Mountains of Christmas | **Apache 2.0** | Tart Workshop | https://github.com/google/fonts/tree/main/apache/mountainsofchristmas |
| Playfair Display | SIL OFL 1.1 | Claus Eggers Sørensen | https://github.com/google/fonts/tree/main/ofl/playfairdisplay |
| Nanum Brush Script | SIL OFL 1.1 | Sandoll Communication | https://github.com/google/fonts/tree/main/ofl/nanumbrushscript |
| Song Myung | SIL OFL 1.1 | JIKJI | https://github.com/google/fonts/tree/main/ofl/songmyung |

  네이티브 앱에서는 글꼴을 번들에 넣는 걸 권장해요(오프라인 동작, Google로 요청이 가지 않음). 넣을 때 각 폴더의 `OFL.txt` / `LICENSE.txt`를 앱 안 '오픈소스 라이선스' 화면에 함께 넣으세요. qrcode-generator(MIT, © 2009 Kazuhiko Arase — lib/qrcode.js 헤더 확인), PeerJS(MIT `[minified 파일에 헤더 없음, npm 패키지에서 확인]`) 라이선스도 같은 화면에 넣으세요.
- **License Agreement (EULA):** Apple 표준 EULA 사용 + 앱 설명 끝에 이용약관 링크(`terms.html`). 자동 갱신 구독은 이제 팔지 않지만(7일 이용권은 비갱신), 설명에 약관·개인정보 링크는 그대로 둬요. Apple 표준 EULA 주소: https://www.apple.com/legal/internet-services/itunes/dev/stdeula/ `[주소는 직접 열어 확인 권장]`

### URL
| 항목 | 값 |
|---|---|
| Support URL | https://shrlak.github.io/momentcut/support.html |
| Marketing URL | https://shrlak.github.io/momentcut/ |
| Privacy Policy URL | https://shrlak.github.io/momentcut/privacy.html |

Source: 개인정보 처리방침 URL은 iOS 앱에 필수 — "A URL that links to your company's privacy policy. Required for iOS and macOS apps." (위 App information 페이지). Support/Marketing URL은 "Specify the entire URL, including the protocol" — https://developer.apple.com/help/app-store-connect/reference/platform-version-information/

### 사용 권한 문구 (Info.plist, 네이티브 셸 담당 참고)
| 키 | KR | EN |
|---|---|---|
| `NSCameraUsageDescription` | 네컷 사진과 촬영 영상을 찍으려면 카메라가 필요해요. 영상은 기기 안에서만 만들어져요. | Moment Cut uses the camera to take your 4-cut photos and the session video. They are made on your device. |
| `NSPhotoLibraryAddUsageDescription` | 완성한 네컷 사진과 영상을 사진 앱에 저장해요. | Saves your finished photo strips and videos to Photos. |
| `NSMicrophoneUsageDescription` | **넣지 않아요** (마이크 미사용, `audio:false`) | — |
| `ITSAppUsesNonExemptEncryption` | `NO` (아래 6절) | |

로고·배경 사진 고르기는 시스템 사진 선택기(PHPicker)를 쓰면 사진 보관함 읽기 권한이 필요 없어요. `[네이티브 구현 확인 필요]`

---

## 2. 버전 정보 (iOS App Version)

**Source:** Apple, *Platform version information* — Promotional Text "can't be longer than 170 characters"; Description "Limited to 4000 characters… HTML format isn't supported"; Keywords "each greater than two characters… up to 100 bytes". https://developer.apple.com/help/app-store-connect/reference/platform-version-information/

### 프로모션 텍스트 KR (≤170)
```
크리스마스와 설날, 우리만의 네컷을 찍어요. 8장 찍고 베스트 4장을 골라 스티커와 글자로 꾸미고, QR로 친구 폰에 바로 보내요. 멀리 있는 친구와도 한 프레임에!
```
### Promotional Text EN (≤170)
```
Shoot your own Christmas and Lunar New Year photo strips. Take 8, keep the best 4, decorate, and beam them to a friend's phone by QR. Far apart? Share one frame!
```

### 설명 KR (≤4000)
```
Moment Cut은 아이폰과 아이패드 카메라로 찍는 크리스마스·설날 네컷 포토부스예요.
프레임을 먼저 고르고, 8장을 찍은 뒤 마음에 드는 4장을 골라 꾸미면 완성이에요.

■ 두 가지 에디션
· 크리스마스: 눈 오는 밤, 전구와 리본, 캐럴 메들리
· 설날: 한지와 색동, 오방색 깃발, 복주머니, 청사초롱, 아리랑

■ 이렇게 찍어요
1. 세로·가로·사각형 모양과 프레임 테마를 골라요
2. 타이머(3·5·10초)와 카운트다운에 맞춰 8장을 찍어요
3. 베스트 4장을 직접 고르거나 랜덤으로 뽑아요
4. 배경, 장식, 직접 그린 스티커, 글자, 글꼴, 날짜로 꾸며요
5. 사진 앱에 저장하고, 공유하거나 바로 인쇄해요

■ 촬영 영상도 함께
찍는 동안의 모습이 짧은 영상으로 남아요. 영상은 기기 안에서 만들어지고, 마이크는 사용하지 않아요. 배경음악은 앱이 직접 연주해요.

■ QR로 친구 폰에 바로 보내기
화면의 QR을 친구 폰 카메라로 찍으면 사진과 영상이 바로 전송돼요. 개발자 서버에 저장하지 않고 기기끼리 직접 주고받아요. 와이파이든 LTE든 괜찮아요.

■ 7일 이용권
· 베이직: 워터마크 없이, 모든 기본 프레임·스티커
· 행사: 베이직 + 로고·행사 이름 프레임, 행사 모드(PIN으로 잠그는 키오스크 화면), 손님 폰 갤러리
· 프로: 행사 + 멀리 있는 친구와 같이 찍기(6자리 코드로 두 카메라를 한 프레임에), 우리 앨범·공유 앨범
· 내 프레임: 직접 만든 프레임은 하나씩 따로 사요. 기본 프레임은 무료예요.

■ 광고도, 회원가입도 없어요
광고, 분석 도구, 추적이 없고 계정도 필요 없어요. 설정과 프레임은 기기 안에만 저장돼요.

■ 구매 안내
· 촬영·꾸미기·저장·QR 보내기는 무료예요. 무료 사진에는 작은 Moment Cut 표시가 들어가요.
· 베이직(₩9,900) · 행사(₩12,900) · 프로(₩15,000) 이용권: 한 번 결제하면 구매 시점부터 7일 동안 쓸 수 있어요. 자동으로 갱신되거나 다시 결제되지 않아요. 결제는 구매 확인 시 Apple 계정으로 청구돼요.
· 내 프레임(하나에 ₩4,900): 한 번 결제하면 그 프레임을 계속 쓰고 고칠 수 있어요.
· 사용하지 않았다면 구매 후 7일 안에 전액 환불돼요(Apple에 환불 요청).
· 구매 복원은 앱의 이용권 화면에서 '구매 복원'을 누르면 돼요.

이용약관: https://shrlak.github.io/momentcut/terms.html
개인정보 처리방침: https://shrlak.github.io/momentcut/privacy.html
문의: https://shrlak.github.io/momentcut/support.html
```

### Description EN (≤4000)
```
Moment Cut is a holiday 4-cut photo booth for iPhone and iPad.
Pick a frame, take 8 photos with your camera, keep your favourite 4, decorate, and you're done.

■ Two editions
· Christmas: snowy nights, string lights, ribbons and a carol medley
· Lunar New Year (Seollal): hanji paper, saekdong stripes, five-colour flags, lucky pouches, lanterns and Arirang

■ How it works
1. Choose a vertical, horizontal or square layout and a frame theme
2. Take 8 shots with a 3, 5 or 10-second timer and countdown
3. Pick your best 4, or let the app choose at random
4. Decorate with backgrounds, ornaments, hand-drawn stickers, text, fonts and the date
5. Save to Photos, share, or print

■ A video of your session
A short video of the shoot is made on your device. The microphone is never used; the background music is played by the app itself.

■ Send to a friend's phone by QR
Scan the on-screen QR with another phone and the photo and video arrive straight away. They go device to device and are never stored on the developer's servers. Works on Wi-Fi or mobile data.

■ 7-day passes
· Basic: no watermark, every built-in frame and sticker
· Event: Basic + logo and event-name frames, Event mode (PIN-locked kiosk screen), Guest phone gallery
· Pro: Event + Shoot together from far away (two cameras in one frame with a 6-digit code), Our album and shared albums
· Custom frames: frames you make yourself are bought one by one. Built-in frames are free.

■ No ads, no sign-up
No ads, no analytics, no tracking and no account. Settings and frames stay on your device.

■ About purchases
· Shooting, decorating, saving and sending by QR are free. Free photos carry a small Moment Cut mark.
· Basic ($9.99), Event ($12.99) and Pro ($14.99) passes: a one-time purchase that works for 7 days from purchase. Passes never renew and are never charged again. Payment is charged to your Apple Account at confirmation of purchase.
· Custom frame ($4.99 each): a one-time purchase; keep using and editing that frame.
· If you have not used it, you get a full refund within 7 days of purchase (request it from Apple).
· To restore purchases, tap "Restore Purchases" on the pass screen.

Terms of Use: https://shrlak.github.io/momentcut/terms.html
Privacy Policy: https://shrlak.github.io/momentcut/privacy.html
Support: https://shrlak.github.io/momentcut/support.html
```

### 키워드 KR (≤100 bytes)
UTF-8 기준 한글 1자 = 3바이트로 셌어요(가장 보수적). 앱 이름에 있는 "네컷·포토부스"는 다시 넣지 않았어요. 다른 회사 상표(인생네컷, 하루필름, my4cut 등)는 넣지 마세요.
```
크리스마스,설날,새해,사진,프레임,스티커,셀카,행사,친구,커플,원격,인쇄
```
### Keywords EN (≤100 bytes)
```
photobooth,christmas,lunar,new year,selfie,frame,sticker,collage,party,event,couple,remote,print
```

### 저작권 (Copyright)
```
2027 {{DEVELOPER_NAME}}
```
개인 계정이면 App Store 판매자 이름은 본인 법적 이름으로 표시돼요 (Source: https://developer.apple.com/help/account/membership/program-enrollment/ — "your personal legal name will be listed as the seller on the App Store").

---

## 3. 연령 등급 (Age Rating) 설문 답변

**Source:** Apple, *Age ratings values and definitions* https://developer.apple.com/help/app-store-connect/reference/app-information/age-ratings-values-and-definitions/ · *Set an app age rating* https://developer.apple.com/help/app-store-connect/manage-app-information/set-an-app-age-rating/

**1단계 — In-App Controls**
| 항목 | 답 | 이유 |
|---|---|---|
| Parental Controls | 선택 안 함 | 보호자용 제한 기능 없음 (행사 모드 PIN은 키오스크 잠금이지 보호자 기능이 아님) |
| Age Assurance | 선택 안 함 | 연령 확인 없음 |

**Capabilities**
| 항목 | 답 | 이유 |
|---|---|---|
| Unrestricted Web Access | No | 앱 안에서 임의 웹 탐색 불가 |
| User-Generated Content | **No** (설명 참고) | Apple 정의 "broad distribution of content created by users". 사진은 QR·코드로 지정한 기기 1대에만 전달되고 공개 게시·피드가 없음 |
| Social Media | No | 프로필·팔로우·피드 없음 |
| Messaging and Chat | **Yes** | 정의 "Users can directly communicate with one another… text, voice and/or video chat". '멀리 있는 친구와 같이 찍기'는 두 기기 사이 실시간 영상(소리 없음)을 보여 줘요. 보수적으로 Yes |
| Shared Location | No | 위치 미사용 |
| Advertising | No | 광고 없음 |

Apple 표에서 Messaging and chat, User-generated content는 둘 다 **4+** 행에만 있어요 → 등급을 올리지 않아요.

**Content descriptors** — 모두 **None / No**: Profanity or Crude Humor, Horror/Fear Themes, Alcohol/Tobacco/Drug, Dating and Relationships, Medical or Treatment Information, Health or Wellness Topics, Mature or Suggestive Themes, Sexual Content or Nudity, Graphic Sexual Content and Nudity, Cartoon or Fantasy Violence, Realistic Violence, Prolonged Graphic or Sadistic Realistic Violence, Guns or Other Weapons, Gambling, Simulated Gambling, Contests, Loot Boxes.

**Age Categories and Override:** Not Applicable (Kids 카테고리 아님). Age Suitability URL: 비워 둠.

**예상 결과:** 4+ (Korea: 전체이용가 "All"). `[제출 화면에서 최종 계산값 확인]`

> 참고(심사 리스크): Messaging and Chat을 Yes로 하면 App Review Guidelines 1.2(신고·차단·연락처)가 질문될 수 있어요. 듀오는 코드를 직접 건넨 상대와만 연결되고 낯선 사람 매칭이 없다는 점을 review-notes.md에 적었어요. 앱 안에 '연결 끊기'와 지원 페이지 링크가 있는지 확인하세요. Source: https://developer.apple.com/app-store/review/guidelines/ (1.2: "A mechanism to report offensive content…", "The ability to block abusive users…", "Published contact information…").

---

## 4. 앱 개인정보 보호 (App Privacy / 영양 성분표) 답변

**Apple 정의 (Source: https://developer.apple.com/app-store/app-privacy-details/):**
- "'Collect' refers to transmitting data off the device in a way that allows you and/or your third-party partners to access it for a period longer than what is necessary to service the transmitted request in real time."
- "Data that is processed only on device is not 'collected' and does not need to be disclosed."
- "if an authentication token or IP address is sent on a server call and not retained… you do not need to disclose this."
- 제3자 SDK가 수집하는 것도 포함: "all of the data you or your third-party partners collect".

**RevenueCat 공식 가이드 (Source: https://www.revenuecat.com/docs/platform-resources/apple-platform-resources/apple-app-privacy):** Purchases는 필수("RevenueCat collects purchase history from users"), 목적은 "Analytics"와 "App Functionality" 필수, 익명 App User ID면 Linked = No, 위치는 IP로 추정한 국가 때문에 Coarse Location 해당, 커스텀 App User ID를 쓸 때만 User ID.

### 답변
**"Do you or your third-party partners collect data from this app?" → Yes**

| 데이터 유형 | 수집 | 사용자 연결(Linked) | 추적(Tracking) | 목적 | 이유 |
|---|---|---|---|---|---|
| Purchases › Purchase History | Yes | **No** | No | App Functionality, Analytics | RevenueCat이 영수증 확인·권한 부여에 사용. 계정이 없고 RevenueCat 익명 ID만 사용 |
| Location › Coarse Location | Yes | **No** | No | App Functionality, Analytics | RevenueCat이 요청 IP로 국가를 추정(RevenueCat 가이드: "Location (required)"). 정밀 위치 없음 |
| Identifiers › User ID | **No** | — | — | — | 커스텀 App User ID 안 씀(익명 ID). billing 담당이 `logIn()`을 쓰면 Yes로 바꿔야 함 `[billing 구현 확인]` |
| Identifiers › Device ID | No | — | — | — | IDFA 미사용, ATT 없음 |
| Photos or Videos | **No** | — | — | — | 사진·영상은 기기에서 만들고 저장. QR 전송·듀오 영상은 사용자가 고른 상대 기기로 WebRTC 종단 간 암호화(DTLS/SRTP)로 직접 전달. TURN 중계(Metered)는 암호화된 패킷만 넘기고 내용을 볼 수 없음 → 개발자·파트너가 "access"할 수 없으므로 'collect' 아님 |
| Other User Content (로고 이미지) | No | — | — | — | 기기 localStorage에만 저장 |
| Usage Data / Diagnostics | No | — | — | — | 분석·크래시 SDK 없음. 네이티브 셸에 크래시 리포터를 넣으면 다시 답해야 함 |
| Contact Info, Health, Financial Info, Contacts, Browsing/Search History, Sensitive Info | No | — | — | — | 없음 |

- **IP 주소 (PeerJS 신호 서버 0.peerjs.com, Metered TURN, Google STUN):** 연결을 맺는 실시간 요청에 쓰이고 개발자는 보관하지 않음 → Apple 예외 문구에 해당. 단, 제3자가 운영 로그를 얼마나 보관하는지는 확인 못 함 `[미확인: PeerJS·Metered 로그 보관 기간]`.
- **Tracking:** 없음 → App Tracking Transparency 팝업 불필요.
- **Privacy Manifest:** RevenueCat SDK는 자체 `PrivacyInfo.xcprivacy`를 포함 `[SDK 버전에서 확인]`. 앱 자체 매니페스트에 Required Reason API(예: UserDefaults) 사유를 넣으세요 — 네이티브 셸 담당.

---

## 5. 수출 규정 준수 (Export Compliance)

**답: `ITSAppUsesNonExemptEncryption = NO`** (Info.plist에 넣으면 매 제출마다 묻는 질문이 생략돼요)

근거 (Source: https://developer.apple.com/documentation/security/complying-with-encryption-export-regulations): "Set the value to NO if your app—including any third-party libraries it links against—doesn't use encryption, or if it only uses forms of encryption that are exempt…" / "Typically, the use of encryption that's built into the operating system—for example, when your app makes HTTPS connections using URLSession—is exempt…, whereas the use of proprietary encryption is not."

Moment Cut의 암호화는 HTTPS(TLS)와 WebKit/OS에 들어 있는 WebRTC(DTLS-SRTP)뿐이고 자체 암호 알고리즘이 없어요.
주의: 같은 문서의 Important — 면제 암호화를 쓰는 경우 "you might alternatively be required to submit a year-end self-classification report to the U.S. government" (BIS 연례 자가분류 보고). 표준 HTTPS/OS 암호화만 쓰는 대중 앱이 보고 대상인지는 BIS 규정상 해석이 갈려요 `[미확인 — 필요하면 전문가 확인]`. 프랑스 배포는 별도 요건이 있을 수 있음 `[미확인]`.

---

## 6. 인앱 구매 (In-App Purchases / Subscriptions)

**Source:** Apple, *In-App Purchase information* — Reference Name ≤64, Product ID ≤100 (영문·숫자·하이픈·마침표·밑줄, 저장 후 변경 불가·재사용 불가), Display Name 2–30자, Description ≤45자, Review Notes ≤4000자, App Review Screenshot 필수(심사 전용). https://developer.apple.com/help/app-store-connect/reference/in-app-purchases-and-subscriptions/in-app-purchase-information/

| Product ID | 유형 | Reference Name | 기간 | 가격 (KRW / USD) |
|---|---|---|---|---|
| `pass_basic_7d` | **Non-Renewing Subscription** | Basic Pass 7 days | 7일 | ₩9,900 / $9.99 |
| `pass_event_7d` | **Non-Renewing Subscription** | Event Pass 7 days | 7일 | ₩12,900 / $12.99 |
| `pass_pro_7d` | **Non-Renewing Subscription** | Pro Pass 7 days | 7일 | ₩15,000 / $14.99 |
| `custom_frame` | **Consumable** | Custom Frame | — | ₩4,900 / $4.99 |

- 예전 계획의 `event_pass_7d`, `pro_monthly`, `pro_yearly`는 **만들지 않아요**. 앱은 혹시 있는 옛 구매를 읽기만 해요(`event_pass_7d` → 행사, `pro` 구독 → 프로).
- 가격은 App Store Connect의 가격 등급에서 대한민국 ₩9,900 / ₩12,900 / ₩15,000 / ₩4,900, 미국 $9.99 / $12.99 / $14.99 / $4.99에 맞는 등급을 고르고, 다른 나라는 자동 환산을 써요. 정확한 등급 번호는 콘솔에서 확인하세요 `[미확인]`.
- `custom_frame`은 소모성이라 여러 번 살 수 있어요. 한 번 살 때마다 프레임 1개를 저장할 수 있어요(앱이 RevenueCat의 `nonSubscriptionTransactions`에서 개수를 세요). 소모성 구매는 '구매 복원'으로 돌아오지 않을 수 있어서, 계정 로그인(Firebase uid로 RevenueCat logIn)이 켜지기 전에는 기기를 바꾸면 개수가 사라질 수 있어요 `[RevenueCat 문서로 확인 권장]`.

> ⚠️ billing 참고: RevenueCat은 Apple 비갱신 구독에 만료일을 붙이지 않아요. 앱(js/billing.js)은 만료일이 없는 엔타이틀먼트를 믿지 않고 `nonSubscriptionTransactions`의 구매 시각 + 7일로 직접 끝내요. 그래서 RevenueCat에서 이용권을 엔타이틀먼트에 붙여도 평생권이 되지 않아요. Source: https://community.revenuecat.com/general-questions-7/is-there-an-officially-supported-way-to-configure-ios-non-renewing-subscriptions-in-revenuecat-7808

### pass_basic_7d — 표시 이름 KR / EN (≤30)
```
베이직 이용권 (7일)
```
```
Basic Pass (7 days)
```
### pass_basic_7d — 설명 KR / EN (≤45)
```
워터마크 없이 모든 프레임·스티커, 7일
```
```
No watermark, all frames & stickers. 7 days.
```
### pass_event_7d — 표시 이름 KR / EN (≤30)
```
행사 이용권 (7일)
```
```
Event Pass (7 days)
```
### pass_event_7d — 설명 KR / EN (≤45)
```
로고 프레임·행사 모드·손님 갤러리, 7일
```
```
Logo frame, event mode, guest gallery. 7 days
```
### pass_pro_7d — 표시 이름 KR / EN (≤30)
```
프로 이용권 (7일)
```
```
Pro Pass (7 days)
```
### pass_pro_7d — 설명 KR / EN (≤45)
```
모든 기능과 친구와 같이 찍기·앨범, 7일
```
```
Everything, plus Duo shoot & albums. 7 days.
```
### custom_frame — 표시 이름 KR / EN (≤30)
```
내 프레임 1개
```
```
Custom Frame
```
### custom_frame — 설명 KR / EN (≤45)
```
직접 만든 프레임 하나를 저장해요
```
```
Save one frame you made yourself.
```

**각 IAP의 App Review Screenshot:** 페이월 화면(상품·가격·기간·약관/개인정보 링크·구매 복원 버튼이 보이게)을 iPhone 6.9" 크기로 1장씩. **Review Notes:** review-notes.md의 "Purchases" 문단을 붙여 넣기.
첫 IAP는 앱 버전과 **함께** 심사에 제출해야 해요 (버전 페이지의 "In-App Purchases and Subscriptions" 섹션에서 선택) `[일반 지식, 제출 화면에서 확인]`.

페이월 필수 표기 (Guideline 3.1.2(c): "clearly describe what the user will get for the price"): 상품명, 기간, 가격, 자동 갱신 안내, 이용약관·개인정보 처리방침 링크, 구매 복원. Source: https://developer.apple.com/app-store/review/guidelines/

---

## 7. 스크린샷

**Source:** Apple, *Screenshot specifications* (2026-12-25 확인) https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/
- "You must include at least one screenshot and can upload up to 10 screenshots per device size in .jpeg, .jpg, or .png formats." / "Images can't include alpha channels or transparencies."
- **필수:** "iPhone: At least one screenshot for iPhone with Dynamic Island (medium display)" + "iPad (if your app supports iPadOS): At least one screenshot for iPad 13-inch display."
- 작은 크기는 큰 크기에서 축소해 쓸 수 있음: "you only need to provide screenshots for the highest required resolution."

| 디스플레이 | 세로(Portrait) 크기 | 비고 |
|---|---|---|
| iPhone 6.9" (Dynamic Island large: 18/17/16 Pro Max, Air, 16 Plus…) | **1320 × 2868** (또는 1290 × 2796, 1260 × 2736) | 대표 크기로 제작 |
| iPhone 6.5" (Face ID large) | **1284 × 2778** (또는 1242 × 2688) | 6.9"를 안 올릴 때 필수. 6.9"를 올리면 생략 가능 |
| iPhone 6.3" (Dynamic Island medium: 17/16/15 Pro…) | **1206 × 2622** (또는 1179 × 2556) | 페이지상 "required". 안 주면 6.5"를 축소해 쓴다고 적혀 있어 해석이 모호 → **안전하게 같이 올리기** |
| iPad 13" | **2064 × 2752** (또는 2048 × 2732) | iPad 지원 시 필수 |

### 6장 구성 (모든 크기에 같은 순서, 한국어 캡션 ≤20자)

1. 에디션 고르기 화면 — 크리스마스·설날 카드 두 장
   캡션 (≤20)
   ```
   크리스마스도 설날도 네컷
   ```
2. 프레임 고르기 — 세로/가로/사각형, 테마 썸네일 그리드
   캡션 (≤20)
   ```
   프레임 먼저 고르고 찰칵
   ```
3. 카메라 화면 — 카운트다운 숫자 + 썸네일 줄 (데모 카메라 대신 실제 인물 사진, 촬영 동의 받은 모델)
   캡션 (≤20)
   ```
   8장 찍고 베스트 4장만
   ```
4. 꾸미기 화면 — 스티커·글자·날짜가 들어간 완성 프레임 + 탭
   캡션 (≤20)
   ```
   스티커·글자로 꾸며요
   ```
5. 멀리 있는 친구와 같이 찍기 — 두 사람이 한 프레임에 합쳐진 결과 + "프로 이용권" 표시
   캡션 (≤20)
   ```
   멀리 있어도 한 프레임에
   ```
6. QR로 받기 — QR 창과 폰에서 받은 사진 (또는 행사 모드 PIN 화면)
   캡션 (≤20)
   ```
   QR로 친구 폰에 바로
   ```

영어 현지화 캡션: 1 "Christmas & Seollal strips" 2 "Pick a frame, then smile" 3 "Take 8, keep the best 4" 4 "Stickers, text & dates" 5 "Far apart, one frame" 6 "Send to any phone by QR".
5번처럼 유료 기능을 보여 주는 스크린샷은 이용권 표시(예: "프로 이용권")를 넣는 게 안전해요 `[권장]`.

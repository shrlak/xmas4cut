# Moment Cut — 다른 배포 방법 가이드

작성일: 2026-12-26 · 금액·정책은 이 날짜에 공식 문서에서 확인한 내용이에요. `[미확인]`은 공식 문서로 확인하지 못한 부분이에요.
App Store / Google Play 준비는 `store/` 폴더에 따로 있어요. 이 문서는 **그 밖의 배포 경로**만 다뤄요.

| 경로 | 계정 | 등록비 | 무엇을 올리나 | 준비 상태 |
|---|---|---|---|---|
| 1. 웹 앱 설치 (PWA) | 필요 없음 | 0원 | 지금 사이트 그대로 | ✅ 파일 완성 (`manifest.webmanifest`, `sw.js`, `js/pwa.js`, `icons/`) — `index.html`에 몇 줄만 넣으면 끝 |
| 2. Microsoft Store (Windows) | Microsoft 개인 계정 + 신분증 인증 | **0원** (새 가입 흐름) | PWABuilder가 만든 `.msixbundle` + `.classic.appxbundle` | 🟡 PWA가 배포되면 바로 패키징 가능 |
| 3. Samsung Galaxy Store | Samsung 계정 + Seller Portal (상업 판매자 승인) | 등록비 언급 없음 (해외에서는 D-U-N-S 발급비가 들 수 있음) | `mobile/`의 Android 빌드 (AAB 또는 APK) | 🟡 Android 빌드 재사용 |
| 4. Amazon Appstore | — | — | — | ❌ **Android 휴대폰용은 2025-08-20 종료**. Fire 태블릿/Fire TV용만 남음 |
| 5. Mac / Windows 데스크톱 | Mac App Store는 Apple Developer Program | PWA 0원 / Mac App Store는 이미 내는 US$99/년에 포함 | PWA 설치, 또는 iPad 앱을 Apple 실리콘 Mac에 그대로 | 🟡 App Store Connect에서 체크 한 번 |
| 6. 웹 (자기 도메인) | 도메인 등록업체 | 도메인 값만 (연 1~2만 원대, 업체마다 다름) | GitHub Pages 설정 + DNS | 🟡 선택 사항 |

---

## 1. 웹 앱으로 설치 (PWA) — 계정·비용 없음

**만든 것**
- `manifest.webmanifest` — 이름 Moment Cut, 남색 `#0b1230` 테마, 아이콘 192/512 + 마스커블, `start_url`·`scope`가 `./`라서 `/momentcut/` 아래에서도, 나중에 자기 도메인에서도 그대로 동작해요.
- `sw.js` — 서비스 워커. 오프라인에서도 앱 화면이 열리고, 두 번째부터 빨리 떠요 (아래 "캐시 규칙").
- `js/pwa.js` — 서비스 워커 등록, "새 버전이 있어요 · 새로고침" 알림, 홈 화면에서 **⬇ 앱으로 설치** 버튼 (Chrome/Edge/삼성 인터넷은 설치 창, 아이폰은 "공유 → 홈 화면에 추가" 안내, 카카오톡 같은 앱 안 브라우저는 "Safari에서 열어 주세요" 안내). 네이티브 앱(Capacitor) 안에서는 아무것도 안 해요.
- `icons/` — `dist/tools/make_web_assets.py`로 `mobile/resources/draw_icon.py`의 같은 로고에서 뽑았어요. 로고를 바꾸면 이 스크립트를 다시 돌리면 돼요.
- 설정 화면에서 쓰는 API: `MC.pwa.canInstall()`, `MC.pwa.install()`, `MC.pwa.isStandalone()`, `MC.pwa.onChange(fn)` (+ `state()`, `hasUpdate()`, `applyUpdate()`, `setHeaderButton(false)`로 헤더 버튼 숨기기).

**사이트에 켜는 법**: `index.html`의 `<head>`에 manifest/아이콘/공유 미리보기 줄을 넣고, `_extLoaded()` 바로 앞에 `<script src="js/pwa.js"></script>`를 넣어요. 그다음 GitHub Pages에 올리면 끝이에요.

**캐시 규칙 (sw.js)**
- 같은 사이트(`shrlak.github.io/momentcut/`)의 GET 요청만 다뤄요. 글꼴(fonts.googleapis.com), Firebase, Cloudflare Worker API, PeerJS, TURN, 카카오 로그인 같은 **다른 주소는 절대 건드리지 않고 캐시도 안 해요**.
- 페이지(`index.html`, `privacy.html` …)와 `js/*.js`: **네트워크 먼저** (4초 안에 안 오면 저장본). 그래서 새 코드를 올리면 온라인에선 바로 반영돼요.
- 주소에 `?get=`, `?demo`, `?join=`, `?ticket=` 같은 쿼리가 붙은 페이지는 **캐시에 저장 안 함** (항상 새로 받음). 오프라인이면 저장된 앱 화면을 보여줘요.
- `lib/*`, `icons/*`, 이미지, `?v=`가 붙은 파일: **캐시 먼저**, 뒤에서 새 버전 받아 두기.
- 200 응답만 저장, 동영상 Range 요청·POST는 통과.
- **배포할 때마다 `sw.js` 맨 위 `VERSION`을 바꿔 주세요** (예: `2026-12-27.1`). 그래야 예전 캐시가 지워지고, 쓰는 사람에게 "새 버전이 있어요 · 새로고침"이 떠요. 새로고침은 사용자가 누를 때만 하고, 찍은 사진이 있으면 먼저 물어봐요.
- 문제가 생기면 주소 뒤에 `?nosw=1`을 붙여 열면 서비스 워커와 캐시가 지워져요.

**공식 문서**
- 설치 조건(매니페스트·아이콘·HTTPS·서비스 워커): https://web.dev/articles/install-criteria `[미확인: 오늘 열어 보지 않음 — 일반 지식]`
- Mac Safari "Dock에 추가" (macOS Sonoma 14 이상, 파일 › Dock에 추가): https://support.apple.com/en-au/104996

---

## 2. Microsoft Store (Windows) — PWABuilder

**비용**: 개인·회사 계정 모두 **등록비 없음**. 단, **storedeveloper.microsoft.com에서 시작하는 새 가입 흐름**으로 가입해야 해요 (Partner Center로 바로 들어가면 예전 흐름).
개인 계정은 **정부 발급 신분증 + 셀카**로 본인 인증을 해요. 개인 → 회사 계정 전환은 안 돼요.
Source: https://learn.microsoft.com/en-us/windows/apps/get-started/sign-up ("there are no registration fees for either account type", "You must begin your journey at storedeveloper.microsoft.com", "Begin identity verification with a government-issued ID and selfie")
Source: https://blogs.windows.com/windowsdeveloper/2025/09/10/free-developer-registration-for-individual-developers-on-microsoft-store/

**순서** (Source: https://learn.microsoft.com/en-us/microsoft-edge/progressive-web-apps/how-to/microsoft-store)
1. **개인** Microsoft 계정(회사·학교 계정 아님)으로 Windows 개발자 프로그램 가입 — 위 주소에서.
2. Partner Center › Apps and games › New product › **MSIX or PWA app** › 이름 "Moment Cut" 예약.
3. Product management › **Product Identity**에서 세 값 복사: **Package ID**, **Publisher ID**, **Publisher display name**.
4. https://www.pwabuilder.com 에 `https://shrlak.github.io/momentcut/` 입력 → 점수표의 Action Items 해결 → **Package For Stores** → Windows › Generate Package에 위 세 값 입력 → 다운로드.
5. zip 안의 **`.msixbundle`과 `.classic.appxbundle`** 두 개를 Partner Center 제출의 Packages에 올리기. 가격(무료), 연령 등급, 스크린샷, 개인정보처리방침 URL(`privacy.html`) 입력.
6. 심사는 보통 24~48시간. **HTML/JS/서비스 워커 변경은 다시 제출할 필요 없음**, `manifest.webmanifest`를 바꾸면 패키지를 다시 만들어 제출.

**주의**
- PWABuilder 점수표가 스크린샷(`screenshots`)을 권장할 수 있어요. 실제 앱 화면을 찍어 `manifest.webmanifest`의 `screenshots`에 넣으면 설치 창이 더 보기 좋아져요 (지금은 비어 있음 — 가짜 화면을 만들지 않으려고 넣지 않았어요).
- Windows 앱 안에서도 카메라 권한을 처음에 물어봐요. 웹캠이 있는 노트북에서 한 번 확인해 주세요.

---

## 3. Samsung Galaxy Store — Android 빌드 재사용

**계정** (Source: https://developer.samsung.com/galaxy-store/how-to-distribute.html)
1. Samsung 계정 만들기. 상업 판매자 신청을 하려면 **gmail 같은 공용 메일이 아닌 개인/회사 도메인 메일**을 쓰라고 해요.
2. https://seller.samsungapps.com 에서 Seller Portal 가입 — 개인(Private) 또는 법인(Corporate).
3. **상업 판매자(commercial seller) 승인** 신청 — "무료든 유료든 Galaxy Store에 배포하려면 필요". 정산 정보(PayPal이 가장 쉬움)와 사업 확인(D-U-N-S가 가장 쉬움, 없으면 사업자 등록 서류 등) 필요, 승인에 며칠.
   - 등록비는 공식 페이지에 없어요. "미국 밖에서는 D-U-N-S 번호 발급에 돈이 들 수 있다"고만 적혀 있어요.

**앱 등록** (Source: https://developer.samsung.com/galaxy-store/launch.html)
- Seller Portal › Add New Application › 탭마다 저장. **Play 스토어 정보 가져오기(import)** 가능.
- 바이너리: Google Play용과 같은 빌드(`mobile/android`)를 써요. **AAB를 올리면 Galaxy Store가 서명 키를 관리**해요. 직접 서명한 APK를 올릴 수도 있어요 (Samsung 포럼 답변: "Both APK and AAB files are supported" — https://forum.developer.samsung.com/t/can-i-just-upload-my-google-play-version-to-galaxy-store/33355).
- 인앱 결제를 Galaxy Store에서 받으려면 **Samsung IAP SDK**를 넣어야 해요. 지금은 유료 기능이 모두 무료라 문제없지만, 나중에 Google Play 결제(RevenueCat)를 켜면 Galaxy Store용 빌드에서 결제 방식이 달라야 할 수 있어요 `[미확인: Galaxy Store가 Google Play 결제를 허용하는지 공식 문서 확인 필요]`.
- 같은 패키지 이름(`com.shrlak.momentcut`)을 그대로 쓰는 게 보통이에요. Galaxy Store에서 설치한 사람은 Play 스토어로 업데이트를 받지 않아요.

---

## 4. Amazon Appstore — 휴대폰용은 종료

- Amazon 공식 블로그: **2025-02-20부터 Android 기기용 신규 앱 제출 불가, 2025-08-20에 Android 기기용 Appstore 지원 종료**.
- **Fire 태블릿·Fire TV용 Appstore는 계속 운영**돼요.
Source: https://developer.amazon.com/apps-and-games/blogs/2025/02/upcoming-changes-to-amazon-appstore-for-android-devices-and-coins-program ("We will be discontinuing support of Amazon Appstore for Android devices on August 20, 2025", "Amazon Appstore will continue to be available and supported on Fire TV, Fire Tablet, and Fire TV built-in products")
- 결론: 일반 휴대폰 사용자를 위한 경로로는 의미가 없어요. Fire 태블릿을 행사 키오스크로 쓰려는 게 아니라면 **건너뛰기를 권해요**. (Fire 태블릿은 Google Play가 없어서 Capacitor 앱을 Amazon 개발자 콘솔에 따로 올려야 하고, Fire OS 카메라·WebView 동작은 실제 기기 확인이 필요해요 `[미확인]`.)

---

## 5. Mac / Windows 데스크톱

**A. PWA 설치 (추천, 0원, 오늘 바로)**
- Windows/Mac의 **Chrome·Edge**: 주소창 오른쪽 설치 아이콘 또는 앱의 **⬇ 앱으로 설치** 버튼 → 시작 메뉴/Dock에 앱으로 생겨요.
- **Mac Safari** (macOS Sonoma 14 이상): 파일 › **Dock에 추가** (또는 공유 버튼 › Dock에 추가). Source: https://support.apple.com/en-au/104996
- Windows에 스토어로 올리고 싶으면 2번(Microsoft Store).

**B. Mac App Store — iPad 앱을 Apple 실리콘 Mac에 ("Designed for iPad")**
- 이미 만든 `mobile/ios` 앱을 **고치지 않고** Apple 실리콘(M1 이상) Mac의 Mac App Store에 낼 수 있어요. macOS 11 이상.
- App Store Connect › 앱 › **Pricing and Availability › iPhone and iPad Apps on Apple Silicon Mac › "Make this app available"** 체크. 빌드를 올린 뒤 **Verify Compatibility**로 확인 가능.
- 추가 비용 없음 — 이미 내는 Apple Developer Program(US$99/년)에 포함돼요. Source(연회비): https://developer.apple.com/programs/enroll/ ("The Apple Developer Program is 99 USD per membership year")
Source: https://developer.apple.com/help/app-store-connect/manage-your-apps-availability/manage-availability-of-iphone-and-ipad-apps-on-macs-with-apple-silicon
- 꼭 확인할 것: Mac 내장 카메라가 WKWebView 안에서 `getUserMedia`로 잘 열리는지, 창 크기를 바꿨을 때 레이아웃, 인쇄. TestFlight로 Mac에서 먼저 테스트해요 (같은 페이지에 "TestFlight tester groups enabled for testing iPhone and iPad apps on Macs with Apple silicon" 설명 있음).
- 인텔 Mac은 안 돼요.

**C. Mac Catalyst (진짜 Mac 앱으로 다시 빌드)**
- Xcode에서 Mac 대상을 추가해 다시 빌드하는 방식이에요. Capacitor가 Mac Catalyst를 공식 지원한다는 문서는 찾지 못했어요 `[미확인]` — 플러그인마다 Mac 동작을 따로 맞춰야 할 수 있어요. B로 충분하면 C는 **권하지 않아요**.

**D. Electron/Tauri로 데스크톱 앱 만들기** — 가능하지만 PWA와 기능 차이가 거의 없고 코드 서명(Apple 공증, Windows 인증서) 일이 늘어서 지금은 권하지 않아요.

---

## 6. 웹 — GitHub Pages에 자기 도메인 연결 (선택)

Source: https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site

1. 도메인 사기 (예: `momentcut.app`, `momentcut.kr` — 가격은 등록업체마다 달라요).
2. GitHub › `shrlak/momentcut` › Settings › Pages › **Custom domain**에 입력 › Save.
3. DNS:
   - 서브도메인(예: `www.momentcut.app` 또는 `app.momentcut.app`): **CNAME → `shrlak.github.io`** (저장소 이름은 붙이지 않음).
   - 루트 도메인(`momentcut.app`): A 레코드 4개 `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`.
4. 최대 24시간 뒤 **Enforce HTTPS** 켜기.

**도메인을 바꾸면 같이 바꿀 것** (이걸 안 하면 로그인·QR이 깨져요)
- `index.html`: `MC.PUBLIC_URL`, `canonical`, `og:url`, `og:image`, `twitter:image`.
- `sitemap.xml`, `robots.txt`의 주소.
- Firebase Console › Authentication › Settings › **Authorized domains**에 새 도메인 추가.
- Cloudflare Worker(`server/`)의 `WEB_RETURN_URLS`(카카오 로그인 돌아올 주소)와 CORS 허용 주소.
- 앱(Capacitor)의 `MC.appBase()`가 가리키는 공개 주소 (QR로 휴대폰에서 받는 페이지).
- 주의: 주소(origin)가 바뀌면 브라우저 저장값(프레임 설정, 설치된 PWA, 캐시)은 새로 시작돼요. 예전 주소는 GitHub가 자동으로 새 도메인으로 넘겨줘요 `[미확인: 프로젝트 사이트 리디렉션 동작은 연결 후 직접 확인]`.

**검색 노출**
- github.io 프로젝트 사이트에서는 검색엔진이 도메인 맨 위(`shrlak.github.io/robots.txt`)의 robots.txt만 읽어요. 그래서 우리 `robots.txt`는 **자기 도메인을 연결한 뒤에야** 효과가 있어요. 그 전에는 Google Search Console / 네이버 서치어드바이저에 `https://shrlak.github.io/momentcut/sitemap.xml`을 직접 제출하세요 (두 서비스 모두 무료, 사이트 소유 확인 필요).
- 공유 미리보기(카카오톡·인스타·X): `og-image.png`(1200×630). 카카오톡은 미리보기를 캐시하니까 이미지를 바꾼 뒤엔 카카오 개발자 "공유 디버거"에서 캐시를 지워요 `[미확인: 정확한 메뉴 이름]`.

---

## 무엇이 Spencer 계정·비용이 필요한가

| 항목 | 본인 계정 | 비용 |
|---|---|---|
| PWA (웹 설치) | 아니요 (GitHub에 올리기만) | 0원 |
| Microsoft Store | 예 — Microsoft 개인 계정 + 신분증·셀카 인증 | 0원 (새 가입 흐름) |
| Galaxy Store | 예 — Samsung 계정 + Seller Portal + 상업 판매자 승인 (D-U-N-S 또는 사업 서류, PayPal) | 등록비 표시 없음, D-U-N-S 발급비가 들 수 있음 |
| Amazon Appstore | (휴대폰용 종료) | — |
| Mac App Store (iPad 앱) | 예 — 이미 쓰는 Apple Developer 계정 | 추가 0원 (US$99/년 안에 포함) |
| 자기 도메인 | 예 — 도메인 등록업체 | 도메인 값 |
| Search Console / 서치어드바이저 | 예 — Google / 네이버 계정 | 0원 |

할 일 목록은 `dist/checklist.md`에 있어요.

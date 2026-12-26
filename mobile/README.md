# Moment Cut 앱 (iOS · Android) 만들기

웹 앱(`../index.html`, `../js`, `../lib`)을 Capacitor로 감싸서 App Store와 Google Play에 올리는 폴더예요.
웹 코드를 고치면 이 폴더에서 `npm run sync`만 다시 하면 돼요. 앱 안의 웹 코드는 `www/`에 복사되고(자동 생성, git 제외), 네이티브 프로젝트는 `ios/`, `android/`에 있어요.

| 항목 | 값 |
|---|---|
| 앱 이름 | Moment Cut |
| 번들 ID / 패키지 | `com.shrlak.momentcut` (바꾸려면 아래 “번들 ID 바꾸기”) |
| 버전 | 1.0.0 (빌드 1) |
| Capacitor | 8.x (Node 22 이상) |
| 플러그인 | RevenueCat(결제), @capacitor-community/media(사진첩 앨범 저장), @capacitor/share(공유), @capacitor/haptics(촬영 진동), @capacitor/browser·@capacitor/app(로그인) |
| 로그인 콜백 | `momentcut://auth/callback` (iOS URL Types, Android intent filter에 등록됨) |
| 상품 ID | `pass_basic_7d` ₩9,900 / $9.99, `pass_event_7d` ₩12,900 / $12.99, `pass_pro_7d` ₩15,000 / $14.99 (7일, 자동 갱신 없음), `custom_frame` ₩4,900 / $4.99 (소모성, 프레임 1개) |
| 권한(Entitlement) | 선택: `basic`, `event`, `pro` (앱은 구매 기록으로 계산해요) |

---

## 0. 준비물 (Mac)

1. **Xcode** 최신 버전(26 이상) — App Store에서 설치 → 한 번 실행해서 추가 구성요소 설치.
2. **Android Studio** 최신 버전 — <https://developer.android.com/studio> (JDK는 Android Studio에 들어 있어요).
3. **Node.js 22 LTS 이상** — `node -v`로 확인. 없으면 <https://nodejs.org> 에서 설치.
4. 개발자 계정
   - Apple Developer Program (연 $99) — <https://developer.apple.com/programs/>
   - Google Play Console (1회 $25) — <https://play.google.com/console>
   - RevenueCat (무료로 시작) — <https://app.revenuecat.com>
5. 유료 앱을 팔려면 **App Store Connect → 비즈니스(계약, 세금, 은행)**에서 “유료 앱 계약”을, **Play Console → 결제 프로필(판매자 계정)**을 먼저 완료해야 상품이 활성화돼요.

## 1. 처음 한 번: 설치와 동기화

```bash
cd christmas-4cut/mobile
npm install
npm run sync        # = 웹 파일을 www/로 복사 + npx cap sync
```

- `npm run build`는 `../index.html ../lib ../js ../privacy.html ../terms.html ../support.html`을 `www/`로 복사하고, `www/index.html`에 `capacitor.js`(플러그인 연결용)와 `js/native.js`를 넣어 줘요.
- 아이콘·스플래시를 바꾸고 싶으면 `resources/`의 PNG를 바꾼 뒤 `npm run assets` (원본 그림은 `resources/draw_icon.py`로 다시 그릴 수 있어요).

## 2. RevenueCat 키 넣기 (결제 연결)

1. RevenueCat에서 **새 프로젝트** 만들기 → **Apps**에 iOS 앱(번들 ID `com.shrlak.momentcut`)과 Android 앱(패키지 `com.shrlak.momentcut`) 추가.
   - iOS: App Store Connect의 **In-App Purchase Key**(App Store Connect → 사용자 및 액세스 → 통합 → 인앱 구매)를 만들어 RevenueCat에 올려요.
   - Android: Google Cloud 서비스 계정 JSON을 만들어 Play Console에 권한을 주고 RevenueCat에 올려요(RevenueCat 안내 문서 “Google Play service credentials” 그대로 따라 하면 돼요).
2. **Products**: 아래 4개를 스토어에서 가져오기(Import): `pass_basic_7d`, `pass_event_7d`, `pass_pro_7d`, `custom_frame`.
3. **Entitlements** (선택): `basic` ← `pass_basic_7d`, `event` ← `pass_event_7d`, `pro` ← `pass_pro_7d`. 앱은 만료일이 없는 엔타이틀먼트를 믿지 않고 구매 시각 + 7일로 계산하니, 붙여도 평생권이 되지 않아요. 서버(`server/src/revenuecat.js`)는 `event`·`pro` 엔타이틀먼트로 같이 찍기·손님 갤러리 방을 열어 주니 서버를 쓸 때는 붙여 두세요.
4. **Offerings**: `default` 오퍼링을 만들고 **Current**로 지정 → 패키지 4개 추가 (Custom 패키지 `basic`=`pass_basic_7d`, `event`=`pass_event_7d`, `pro`=`pass_pro_7d`, `frame`=`custom_frame`). 앱은 상품 ID로 찾기 때문에 패키지 이름은 자유예요. `custom_frame`이 오퍼링에 없어도 앱이 스토어에서 직접 찾아요.
5. **API keys** → *Public app-specific key* 두 개를 복사해서 **`../js/config.js`**에 붙여 넣기:
   ```js
   REVENUECAT_IOS_KEY: 'appl_xxxxxxxx',
   REVENUECAT_ANDROID_KEY: 'goog_xxxxxxxx',
   ```
   (공개용 키라 앱에 들어가도 괜찮아요. `sk_`로 시작하는 비밀 키는 절대 넣지 마세요.)
6. 다시 `npm run sync`.

> 7일 이용권은 “자동 갱신 없는” 상품이라 RevenueCat이 스스로 만료시키지 않아요. 앱(`js/billing.js`)이 상품마다 마지막 구매 시각 + 7일로 계산하고, 가장 높은 이용권(베이직 < 행사 < 프로)을 써요. 예전 id `event_pass_7d`는 행사, `pro` 구독은 프로로 읽어요.
> `custom_frame`은 구매 횟수 = 저장할 수 있는 직접 만든 프레임 수예요. 어떤 프레임이 구매분인지는 기기에(localStorage) 적어 둬요.

## 2-1. 로그인(Apple · Google · 카카오)과 서버 연결

서버 설정은 **`../firebase/README.md`** 를 따라 한 번 하면 돼요(Firebase 무료 Spark 플랜 + Cloudflare Worker 무료 플랜). 앱 쪽은 이미 준비돼 있어요.

- **값 넣기**: `../js/backend-config.js`의 `FIREBASE`(apiKey, authDomain, projectId, appId)와 `API_BASE`(Worker 주소) → `npm run sync`.
- **동작 방식**: 앱에서는 세 로그인 모두 Moment Cut 서버(Cloudflare Worker)를 거쳐요. 로그인 버튼을 누르면 제공자 로그인 화면이 시스템 브라우저 시트(iOS SFSafariViewController, Android Chrome 맞춤 탭, `@capacitor/browser`)로 열리고, 끝나면 `momentcut://auth/callback?ticket=…` 딥링크로 앱에 돌아와요(`@capacitor/app`의 `appUrlOpen`). `js/auth.js`가 이 일회용 티켓을 앱만 가진 비밀값(verifier)과 함께 서버에 내고, Google·Apple은 `signInWithCredential`, 카카오는 Firebase 커스텀 토큰(`signInWithCustomToken`)으로 로그인해요. 앱 웹뷰 안에서 Firebase 팝업을 쓰지 않아서 iOS/Android 웹뷰 문제나 Google의 “웹뷰 로그인 금지” 정책에 걸리지 않아요.
- **새 패키지 없음**: Firebase JS SDK는 `../lib/firebase.js`(직접 빌드한 파일)로 들어 있어요. 네이티브 Firebase 플러그인이나 `GoogleService-Info.plist` / `google-services.json`은 필요 없어요.
- **iOS**: `ios/App/App/Info.plist`에 URL Type `momentcut`이 들어가 있어요. 웹 방식 Apple 로그인이라 Xcode의 “Sign in with Apple” capability 없이도 동작해요(Apple 개발자 사이트의 App ID에는 Sign in with Apple을 켜 두세요, `../firebase/README.md` 참고).
- **Android**: `android/app/src/main/AndroidManifest.xml`의 MainActivity에 `momentcut://auth/callback` intent filter가 들어가 있어요.
- **App Store 심사**: Google·카카오 로그인이 있으면 Apple 로그인도 같이 보여야 해요(지침 4.8, 이미 세 개 모두 표시하고 iOS에서는 Apple을 항상 넣어요). 계정 칩 → **계정 삭제**가 앱 안에 있어요(지침 5.1.1(v)). 심사 메모에 “로그인은 선택 사항이고, 로그인 없이 모든 촬영 기능을 쓸 수 있어요”라고 적어 주세요.
- **반영**: `npm run sync` (iOS `CapApp-SPM/Package.swift`는 Capacitor CLI가 자동으로 고쳐요. 손으로 고치지 마세요).

## 3. iOS — Xcode에서 빌드하고 App Store에 올리기

```bash
npx cap open ios
```

1. 왼쪽에서 **App** 프로젝트 → **TARGETS: App** → **Signing & Capabilities**
   - **Team**: 내 Apple Developer 팀 선택, “Automatically manage signing” 켜기.
   - **Bundle Identifier**: `com.shrlak.momentcut` (developer.apple.com에서 같은 ID가 자동 생성돼요).
   - **+ Capability → In-App Purchase** 추가.
2. **General** 탭: Version `1.0.0`, Build `1` (올릴 때마다 Build 숫자를 1씩 올려요). Deployment Target iOS 15.0. iPhone·iPad 모두 지원.
3. Info.plist에는 이미 다음이 들어 있어요(문구 수정 가능):
   - `NSCameraUsageDescription` — 네컷 사진을 찍으려면 카메라가 필요해요.
   - `NSPhotoLibraryAddUsageDescription`, `NSPhotoLibraryUsageDescription` — 사진첩 저장·“Moment Cut” 앨범
   - `ITSAppUsesNonExemptEncryption = NO` (수출 규정 질문 자동 처리)
4. 실제 기기를 연결해 ▶︎ 실행 → 카메라·저장·결제 화면 확인. (시뮬레이터에는 카메라가 없어요.)
5. 샌드박스 결제 테스트: App Store Connect → 사용자 및 액세스 → **샌드박스 테스터** 만들기 → 기기 **설정 > 개발자(또는 App Store) > 샌드박스 계정**에 로그인 → 앱에서 구매.
6. 업로드: 상단 기기 선택을 **Any iOS Device (arm64)** → 메뉴 **Product → Archive** → Organizer에서 **Distribute App → App Store Connect → Upload**.
7. **TestFlight**: 업로드 후 10~30분 뒤 App Store Connect → 앱 → TestFlight에서 빌드가 보이면 내부 테스터로 설치해 확인.

### App Store Connect에서 상품 만들기 (ID를 정확히 맞춰요)

자동 갱신 구독은 없어요(구독 그룹도 만들지 않아요).

앱 → **수익화 → 앱 내 구입 → +** (4개)
- 유형 **비갱신형 구독(Non-Renewing Subscription)**: `pass_basic_7d` ₩9,900 / $9.99 “베이직 이용권 (7일)”, `pass_event_7d` ₩12,900 / $12.99 “행사 이용권 (7일)”, `pass_pro_7d` ₩15,000 / $14.99 “프로 이용권 (7일)”.
- 유형 **소모품(Consumable)**: `custom_frame` ₩4,900 / $4.99 “내 프레임 1개”.
- 각 상품에 한국어·영어 표시 이름·설명(`../store/app-store.md` 6절), 심사용 스크린샷(결제 화면 캡처) 넣기.

첫 심사 때는 **상품도 같이 심사에 제출**해야 해요(버전 페이지의 “앱 내 구입 및 구독”에서 상품 선택).
심사 메모는 `../store/review-notes.md`의 PURCHASES 문단을 그대로 써요.
App Store 정보의 **개인정보 처리방침 URL**: `https://shrlak.github.io/momentcut/privacy.html`, **이용약관(EULA)**은 앱 설명 끝에 `https://shrlak.github.io/momentcut/terms.html` 링크를 넣거나 Apple 표준 EULA를 써요.

## 4. Android — Android Studio에서 서명된 AAB 만들기

```bash
npx cap open android
```

1. 처음 열면 Gradle 동기화가 끝날 때까지 기다려요(몇 분 걸려요).
2. **업로드 키 만들기** (한 번만, 잃어버리면 안 돼요 — 백업해 두세요):
   ```bash
   cd christmas-4cut/mobile/android
   keytool -genkeypair -v -keystore momentcut-upload.jks -alias momentcut -keyalg RSA -keysize 2048 -validity 10000
   ```
3. 같은 폴더에 `keystore.properties` 만들기 (git에 안 올라가요):
   ```properties
   storeFile=../momentcut-upload.jks
   storePassword=내가_정한_비밀번호
   keyAlias=momentcut
   keyPassword=내가_정한_비밀번호
   ```
   (`storeFile`은 `android/app/` 기준 경로예요.)
4. 버전: `android/app/build.gradle`의 `versionCode`(올릴 때마다 +1), `versionName "1.0.0"`.
5. 빌드: Android Studio 메뉴 **Build → Generate Signed App Bundle or APK → Android App Bundle**(위 키 선택) 또는 터미널에서
   ```bash
   cd android && ./gradlew bundleRelease
   ```
   → `android/app/build/outputs/bundle/release/app-release.aab`
6. 실제 폰으로 먼저 실행(▶︎)해서 카메라 권한 → 촬영 → 사진첩 “Moment Cut” 앨범 저장 → 결제 화면을 확인해요.
   카메라는 WebView의 `getUserMedia` 요청을 Capacitor의 `BridgeWebChromeClient.onPermissionRequest`가 받아서 CAMERA 런타임 권한을 묻고 허용해 줘요. Manifest에는 `CAMERA`, `com.android.vending.BILLING`(+ Android 9 이하 저장용 `WRITE_EXTERNAL_STORAGE`)가 들어 있어요.

### Play Console 설정

1. **앱 만들기** → 기본 언어 한국어, 앱 이름 Moment Cut, 무료 앱(인앱 구매 포함).
2. **테스트 → 내부 테스트**에 AAB 업로드(처음엔 Play 앱 서명 사용 동의). 상품은 AAB를 한 번 올려야 만들 수 있어요.
3. **수익 창출 → 제품 → 일회성 상품(인앱 상품)**: `pass_basic_7d` ₩9,900 / $9.99, `pass_event_7d` ₩12,900 / $12.99, `pass_pro_7d` ₩15,000 / $14.99, `custom_frame` ₩4,900 / $4.99. 다시 살 수 있게 소비성으로 쓰여요(RevenueCat이 자동 처리).
4. 정기 결제 상품은 만들지 않아요.
5. **설정 → 라이선스 테스트**에 내 Google 계정 추가 → 테스트 결제가 실제 청구 없이 돼요.
6. **앱 콘텐츠**: 개인정보처리방침 URL `https://shrlak.github.io/momentcut/privacy.html`, 데이터 보안 양식, 콘텐츠 등급, 타겟 연령 등 작성.
7. 내부 테스트 → 비공개 테스트(신규 개인 개발자 계정은 테스터 12명·14일 조건이 있을 수 있어요) → 프로덕션 출시.

Google Play 결제(Play Billing)는 RevenueCat 플러그인이 포함하고 있어서 따로 코드를 넣을 필요가 없어요.

## 5. 웹에서 테스트할 때

웹 버전(GitHub Pages)은 `js/config.js`의 `PAYMENT_MODE: 'test'`라서 구매 단추가 **“테스트 결제 · 실제로 청구되지 않아요”**로 동작해요. 누르면 그 브라우저에만 이용권(7일)이나 프레임 1개가 생기고 돈은 오가지 않아요(웹 결제 코드는 아예 없어요). **테스트 코드** 칸도 그대로 있어요: 넣으면 그 브라우저에서 7일 동안 모든 기능이 열려요. 테스트로 받은 것을 지우려면 브라우저 콘솔에서 `MC.billing.resetTest()`.
워터마크·잠긴 프레임을 다시 모두 무료로 돌리려면 `js/config.js`의 `ALL_FREE: true`. 앱(스토어 빌드)에서는 테스트 코드가 동작하지 않아요(스토어 정책상 앱 안의 기능은 인앱 결제로만 열어야 해요).
테스트 코드를 바꾸려면: `echo -n "새코드" | shasum -a 256` (대문자로 입력) → `js/config.js`의 `TEST_UNLOCK_SHA256`에 붙여 넣기.

## 6. 자주 하는 작업

| 하고 싶은 것 | 명령 |
|---|---|
| 웹 코드 고친 뒤 앱에 반영 | `npm run sync` |
| Xcode 열기 | `npm run ios` |
| Android Studio 열기 | `npm run android` |
| 아이콘/스플래시 다시 만들기 | `npm run assets` |

### 번들 ID 바꾸기
`capacitor.config.json`의 `appId`, Xcode의 Bundle Identifier, `android/app/build.gradle`의 `applicationId`·`namespace`, `js/config.js`의 `ANDROID_PACKAGE`를 같이 바꾸고, Android는 `android/app/src/main/java/com/shrlak/momentcut/` 폴더 이름도 맞춰요. 스토어에 한 번 올린 뒤에는 바꿀 수 없어요.

## 7. 문제 해결
- **카메라가 검은 화면**: iOS 설정 > Moment Cut > 카메라 켜기 / Android 앱 정보 > 권한 > 카메라 허용.
- **결제 화면에 “준비 중”**: RevenueCat 오퍼링이 Current인지, 상품 ID가 정확한지, (iOS) 유료 앱 계약이 활성인지, (Android) 앱이 테스트 트랙에 올라가 있는지 확인.
- **`npx cap sync`에서 Node 버전 오류**: Node 22 이상으로 올려요.
- 사진 저장이 안 되면 Xcode/Android Studio 콘솔에서 `[native]`로 시작하는 로그를 확인해요.

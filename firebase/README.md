# Moment Cut 서버 설정 안내 (Firebase + Cloudflare Worker, 모두 무료 플랜)

로그인(Apple · Google · 카카오), 계정 삭제, Cloudflare TURN 중계, 같이 찍기·손님 갤러리 방 코드, 유료 권한 확인을 처리해요.
**결제 수단 없이 무료 플랜만으로** 돌아가게 만들었어요. 아래 순서대로 한 번만 설정하면 돼요.

> 설정 전에도 앱은 지금과 똑같이 돌아가요. `js/backend-config.js`가 비어 있는 동안에는 로그인 버튼이 안 보이고, 방 코드는 예전처럼 기기에서 만들고, TURN은 임시로 Metered를 써요(콘솔에 `[backend] not configured` 한 줄이 찍혀요).

## 어떻게 생겼나요

```
웹/앱 ── Firebase Auth (Spark, 무료) ── 익명 · Google · Apple 로그인, ID 토큰 발급
   │
   └── Cloudflare Worker (무료) + D1 (무료 SQLite)          server/
         · 모든 요청의 Firebase ID 토큰 서명·만료·프로젝트 확인 (Google 공개 키로 직접 검증)
         · Cloudflare TURN 1시간짜리 자격 증명 발급
         · 방 만들기/들어가기 (6자리 코드 + 128비트 PeerJS ID, 요청 횟수 제한)
         · 카카오 로그인 (카카오 OAuth → Firebase 커스텀 토큰 발급)
         · 앱(iOS/Android)의 Google/Apple 로그인 중계 (일회용 티켓)
         · 계정 삭제, RevenueCat 웹훅 → 유료 권한 기록
         · 사진 속 메시지: 목소리·영상 편지 파일은 Workers KV(무료), 기록은 D1 (server/src/message.js)
```

- **Cloud Functions는 안 써요.** Blaze(종량제, 결제 계정 필요) 플랜에서만 쓸 수 있어서예요. 서버 일은 전부 Cloudflare Worker가 해요.
- **Firestore도 안 써요.** 방·권한·횟수 제한은 Worker의 D1에 있어서, 앱이 직접 읽거나 쓸 수 있는 데이터베이스가 없어요.
- **카카오**는 Firebase에 기본 제공자가 없어요. Firebase의 OIDC 연결은 Identity Platform 업그레이드가 필요하고, Spark에서는 OIDC 사용자가 하루 2명으로 막혀요. 그래서 Worker가 카카오 로그인을 직접 처리하고 Firebase **커스텀 토큰**을 만들어 줘요(무료).
- **앱 안 로그인**: 앱 웹뷰에서는 Firebase 팝업/리디렉션이 잘 안 되고, Google은 웹뷰 안 로그인을 막아요. 그래서 앱에서는 시스템 브라우저 시트로 Worker를 거쳐 로그인하고 `momentcut://auth/callback?ticket=…`로 돌아와요. 티켓은 3분짜리 일회용이고, 로그인을 시작한 앱만 가진 비밀값이 있어야 쓸 수 있어요.

이 폴더와 관련 파일:

| 파일 | 하는 일 |
|---|---|
| `firebase/README.md` | 이 안내서 |
| `firebase/sdk/entry.mjs` | `lib/firebase.js`를 다시 만들 때 쓰는 입력 파일 |
| `lib/firebase.js` | Firebase JS SDK 13.5.1(app + auth만) 묶음 파일, Apache-2.0. CDN 없이 앱에 들어가요 |
| `js/backend-config.js` | 공개 설정값(Firebase 웹 설정, Worker 주소) |
| `js/backend.js`, `js/auth.js` | 서버 호출·TURN·방, 로그인 화면 |
| `server/` | Cloudflare Worker (`src/`), D1 테이블(`migrations/`), 설정(`wrangler.toml`), 테스트(`test/`) |

준비물: Mac 터미널, [Node.js 22 이상](https://nodejs.org), 브라우저. 아래에서 `<프로젝트ID>`는 Firebase 프로젝트 ID, `<워커주소>`는 `https://moment-cut-api.<내서브도메인>.workers.dev` 예요.

---

## 1. Firebase 프로젝트 만들기 (Spark, 무료)

1. <https://console.firebase.google.com> → **프로젝트 추가** → 이름 `moment-cut` → Google 애널리틱스는 **사용 안 함** → 프로젝트 만들기.
   - 요금제는 기본값 **Spark(무료)** 그대로 두세요. **결제 계정을 연결하지 마세요**(Blaze로 바뀌어요).
2. 프로젝트 ID 확인: 왼쪽 위 ⚙ → **프로젝트 설정 → 일반**의 *프로젝트 ID*(예: `moment-cut-1a2b3`).
3. **웹 앱 등록**: 같은 화면 아래 *내 앱* → 웹 아이콘 `</>` → 앱 닉네임 `Moment Cut Web` → *Firebase 호스팅 설정*은 체크하지 않기 → 앱 등록.
   화면에 나오는 `firebaseConfig`에서 `apiKey`, `authDomain`, `projectId`, `appId` 네 개를 복사해 두세요(7번에서 씀).
   - 이 값들은 공개돼도 되는 식별자예요(모든 Firebase 웹 앱에 들어가요). 비밀이 아니에요.
4. **Authentication → 시작하기 → 로그인 방법(Sign-in method)**
   - **익명**: 사용 설정 → 저장. (기기마다 조용히 익명 계정이 생겨야 서버가 사용자별로 횟수를 제한할 수 있어요.)
   - **Google**: 사용 설정 → 프로젝트 지원 이메일 선택 → 저장. 저장 후 Google 줄을 다시 열고 **웹 SDK 구성**을 펼쳐 *웹 클라이언트 ID*와 *웹 클라이언트 보안 비밀번호*를 복사해 두세요(3번 Worker에 씀).
   - **Apple**: 5번(Apple)을 끝낸 뒤에 켜요.
5. **Authentication → 설정 → 승인된 도메인** → 도메인 추가: `shrlak.github.io` (웹 Google·Apple 팝업 로그인에 필요).
6. **Authentication → 설정 → 사용자 계정 연결**: 기본값 *동일한 이메일 주소를 사용하는 계정 연결* 그대로 두세요.
7. ⚠️ **Identity Platform으로 업그레이드하지 마세요.** Authentication 화면에 업그레이드 안내가 보여도 누르지 마세요. Spark 프로젝트가 업그레이드되면 로그인 사용자가 **하루 3,000명(DAU)** 으로 제한돼요. 이미 업그레이드돼 있다면(설정 화면에 Identity Platform 표시) 그 한도가 적용된다는 것만 알아 두세요.
8. **서비스 계정 키** (Worker가 카카오용 커스텀 토큰을 만들고 계정을 지울 때 씀)
   - ⚙ → **프로젝트 설정 → 서비스 계정** → *Firebase Admin SDK* → **새 비공개 키 생성** → JSON 파일이 받아져요.
   - 이 파일 안의 `client_email`, `private_key`, `private_key_id`를 3번에서 Worker에 넣어요.
   - 이 파일은 **비밀**이에요. Git·카톡·메일에 올리지 말고, Worker에 넣은 뒤에는 비밀번호 관리자에 보관하거나 지우세요.
9. (권장) **API 키 제한**: <https://console.cloud.google.com> → 같은 프로젝트 → *API 및 서비스 → 사용자 인증 정보* → `Browser key (auto created by Firebase)` → **API 제한사항: 키 제한** → `Identity Toolkit API`, `Token Service API` 두 개만 선택 → 저장.
   - *애플리케이션 제한사항(HTTP 리퍼러)* 은 걸지 마세요. 앱(`capacitor://localhost`)에서 로그인이 막혀요.

## 2. Google 로그인: 앱용 리디렉션 주소 추가

웹은 Firebase 팝업으로, 앱은 Worker를 거쳐 로그인해요. Worker 주소를 Google에 알려 줘야 해요(3번에서 Worker 주소가 나온 뒤에 해도 돼요).

1. <https://console.cloud.google.com> → 프로젝트 선택(Firebase 프로젝트와 같은 이름) → **API 및 서비스 → 사용자 인증 정보** → OAuth 2.0 클라이언트 ID의 **Web client (auto created by Google Service)** 클릭.
2. **승인된 리디렉션 URI**에 추가: `<워커주소>/auth/callback/google` (이미 있는 `https://<프로젝트ID>.firebaseapp.com/__/auth/handler`는 그대로 두기) → 저장.
3. **Google 인증 플랫폼(OAuth 동의 화면)**: 앱 이름 `Moment Cut`, 지원 이메일, 승인된 도메인에 `shrlak.github.io`, `<프로젝트ID>.firebaseapp.com`, `<내서브도메인>.workers.dev` 추가. 범위는 기본(`openid`, `email`, `profile`)만.
   - 출시 전에 **앱 게시(프로덕션)** 를 눌러야 아무 Google 계정이나 로그인할 수 있어요(테스트 상태면 테스트 사용자만).
   - 만약 `workers.dev` 도메인을 승인된 도메인으로 받아 주지 않으면, 나중에 Cloudflare에 내 도메인을 연결해 그 주소를 쓰면 돼요(그때 `PUBLIC_BASE_URL`과 각 리디렉션 주소만 바꾸면 돼요).

## 3. Cloudflare: Worker + D1 + TURN (무료)

### 3-1. 계정과 TURN 키

1. <https://dash.cloudflare.com> 무료 가입 → **Workers & Pages** 를 한 번 열어 `workers.dev` 서브도메인을 정해요(예: `shrlak` → `https://moment-cut-api.shrlak.workers.dev`).
2. **Realtime → TURN Server → Create** → 이름 `moment-cut` → **Turn Token ID**와 **API Token**이 나와요. 토큰은 이때만 보이니 바로 메모해요.
   - 문서에는 결제 수단이 필요한지 나와 있지 않아요. 대시보드가 카드 입력을 요구하면 거기서 멈추고 다른 방법을 정해요.

### 3-2. Worker 올리기 (Mac 터미널)

```bash
cd christmas-4cut/server
npx wrangler login                          # 브라우저로 Cloudflare 로그인
npx wrangler d1 create moment-cut           # 출력된 database_id 를 wrangler.toml 의 database_id 에 붙여 넣기
npx wrangler d1 migrations apply moment-cut --remote   # 테이블 만들기 (migrations/0001_init.sql, 0002_messages.sql)
npx wrangler kv namespace create moment-cut-messages  # 출력된 id 를 wrangler.toml 의 [[kv_namespaces]] id 에 붙여 넣기 (3-3 참고)
```

`server/wrangler.toml`의 `[vars]`를 채워요(공개해도 되는 값만 있어요):

| 이름 | 값 |
|---|---|
| `FIREBASE_PROJECT_ID` | 1-2의 프로젝트 ID |
| `FIREBASE_SA_EMAIL` | 서비스 계정 JSON의 `client_email` |
| `PUBLIC_BASE_URL` | `<워커주소>` (처음 배포 후에 알 수 있어요. 아래 참고) |
| `GOOGLE_CLIENT_ID` | 1-4의 웹 클라이언트 ID |
| `APPLE_SERVICES_ID` | 5번의 Services ID (예: `com.shrlak.momentcut.web`) |
| `KAKAO_REST_API_KEY` | 4번의 REST API 키 |
| `ENFORCE_ENTITLEMENTS` | 지금은 `"false"` (모두 무료) |

비밀값(Secrets) 넣기 — 값은 터미널이 물어볼 때 붙여 넣어요(화면과 파일에 남지 않아요):

```bash
# 서비스 계정 JSON 파일 경로를 넣어 주세요
KEY=~/Downloads/moment-cut-xxxx-firebase-adminsdk-xxxx.json
python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['private_key'],end='')" "$KEY" | npx wrangler secret put FIREBASE_SA_PRIVATE_KEY
python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['private_key_id'],end='')" "$KEY" | npx wrangler secret put FIREBASE_SA_KEY_ID

npx wrangler secret put CF_TURN_KEY_ID              # 3-1의 Turn Token ID
npx wrangler secret put CF_TURN_API_TOKEN           # 3-1의 API Token
npx wrangler secret put GOOGLE_CLIENT_SECRET        # 1-4의 웹 클라이언트 보안 비밀번호
npx wrangler secret put KAKAO_CLIENT_SECRET         # 4번의 Client Secret
openssl rand -hex 32 | npx wrangler secret put STATE_SECRET
openssl rand -hex 16 | npx wrangler secret put RATE_LIMIT_SALT
openssl rand -hex 32 | tee /dev/tty | npx wrangler secret put REVENUECAT_WEBHOOK_SECRET   # 화면에 한 번 보이는 값을 6번에서 써요
# (선택) npx wrangler secret put KAKAO_ADMIN_KEY            계정 삭제 때 카카오 연결 끊기
# (선택) npx wrangler secret put REVENUECAT_SECRET_API_KEY  RevenueCat에서 최신 구매 상태 다시 읽기
npx wrangler secret list                            # 이름만 보여요

npx wrangler deploy                                 # 처음 배포 → 출력된 https://moment-cut-api.<서브도메인>.workers.dev 가 <워커주소>
```

`<워커주소>`를 `wrangler.toml`의 `PUBLIC_BASE_URL`에 넣고 **한 번 더** `npx wrangler deploy`. 확인:

```bash
curl <워커주소>/health      # {"ok":true,"providers":["google","apple","kakao"],"turn":true,"enforce":false}
```

`providers`에 빠진 게 있으면 그 제공자의 값이 아직 안 들어간 거예요(앱 로그인 화면에서 “이 로그인 방법은 아직 준비 중이에요”가 떠요).

- 매일 04:00 UTC에 오래된 방·횟수 기록·티켓·기간이 지난 메시지 기록을 지우는 예약 작업이 같이 올라가요(`[triggers]`).
- 로그 보기: `npx wrangler tail` 또는 대시보드 → Worker → Logs.

### 3-3. 사진 속 메시지 저장소 (Workers KV, 무료)

사진에 넣는 QR을 찍으면 나오는 **목소리 메시지(최대 60초)·영상 편지(최대 15초)** 파일을 Workers KV에 저장해요. 기록(누가 올렸는지, 형식, 크기, 만료일, 재생 화면용 작은 사진)은 D1 `messages` 테이블에 있어요. R2와 Firebase Storage는 결제 수단 등록이 필요해서 안 써요.

1. 네임스페이스 만들기(3-2에서 이미 했으면 건너뛰어요):
   ```bash
   cd christmas-4cut/server
   npx wrangler kv namespace create moment-cut-messages
   ```
   출력에 나오는 `id = "…"` 값을 `server/wrangler.toml`의
   ```toml
   [[kv_namespaces]]
   binding = "MSG"
   id = "REPLACE_ME"
   ```
   에서 `REPLACE_ME` 자리에 넣어요. `binding = "MSG"` 이름은 바꾸지 마세요(코드가 이 이름을 써요).
   - 대시보드로 해도 돼요: **Storage & Databases → KV → Create** → 이름 `moment-cut-messages` → 만든 뒤 보이는 ID를 복사.
2. 테이블 만들기(3-2에서 했으면 이미 들어 있어요): `npx wrangler d1 migrations apply moment-cut --remote` → `0002_messages.sql`이 적용돼요.
3. `npx wrangler deploy` → 확인:
   ```bash
   curl <워커주소>/health      # … "messages":true 가 보여야 해요
   ```
4. 한도 조절(선택): `wrangler.toml`의 `[vars]`에서 바꾸고 다시 `npx wrangler deploy`.

| 이름 | 기본값 | 뜻 |
|---|---|---|
| `MSG_TTL_DAYS` | `365` | 메시지가 남아 있는 기간(일). 지나면 KV가 알아서 지워요 |
| `MSG_DAILY_CAP` | `400` | 하루(UTC) 전체 새 메시지 수. KV 무료 쓰기 한도(하루 1,000번) 안에 들도록 |
| `MSG_STORAGE_CAP_MB` | `900` | 녹음 파일 전체 크기. KV 무료 저장 1 GB 안 |
| `MSG_PHOTO_STORAGE_CAP_MB` | `100` | 재생 화면용 사진 전체 크기(D1에 저장, D1 무료 DB 하나 500 MB 안) |
| `MSG_MAX_PER_USER` | `30` | 계정 하나가 동시에 가질 수 있는 메시지 수 |
| `MSG_USER_DAILY` / `MSG_IP_DAILY` | `10` / `30` | 하루 올리기 횟수(계정별 / IP별) |
| `MSG_VOICE_MAX_SEC` / `MSG_VIDEO_MAX_SEC` | `60` / `15` | 최대 길이(초) |
| `MSG_VOICE_MAX_KB` / `MSG_VIDEO_MAX_KB` / `MSG_PHOTO_MAX_KB` | `1024` / `3072` / `160` | 파일 하나 최대 크기 |

어떻게 지켜지나요:
- **올리기**는 Firebase ID 토큰(익명도 됨)이 있어야 하고, 계정·IP별 하루 횟수와 전체 하루 한도, 저장 공간 한도를 서버가 확인해요. 형식은 `audio/webm·ogg·mp4`, `video/webm·mp4`만 받고, 파일 앞부분이 실제로 그 형식인지도 봐요.
- **듣기**(`<워커주소>/m/<id>`)는 로그인 없이 돼요. 대신 id가 128비트 무작위 값이라 링크(QR)를 가진 사람만 열 수 있어요(“링크가 있는 사람만 보기”와 같아요). IP당 10분에 300번까지.
- **지우기**: 앱 **설정 → 사진 속 메시지**에서 하나씩, 또는 **계정 삭제** 때 전부 지워져요. KV 삭제가 무료 한도(하루 1,000번) 때문에 실패하면 바로 재생은 막고, 파일은 다음 날 예약 작업이 마저 지워요.
- 한도에 닿으면 앱은 “오늘 올릴 수 있는 메시지가 다 찼어요” 같은 안내를 보여 주고, 사진은 QR 없이 그대로 저장돼요.
- 서버가 설정되지 않았으면 앱은 녹음을 기기에만 두고(파일로 저장 가능) QR은 그리지 않아요.

앱에서 마이크를 쓰려면(웹은 브라우저가 물어봐요):
- iOS `Info.plist`에 `NSMicrophoneUsageDescription`(예: “사진 속 목소리 메시지를 녹음하려면 마이크가 필요해요.”)
- Android `AndroidManifest.xml`에 `android.permission.RECORD_AUDIO`, `android.permission.MODIFY_AUDIO_SETTINGS`

## 4. 카카오 로그인 (무료)

1. <https://developers.kakao.com> → **내 애플리케이션 → 애플리케이션 추가하기** (앱 이름 Moment Cut, 아이콘).
2. **앱 키**의 **REST API 키** → `wrangler.toml`의 `KAKAO_REST_API_KEY`.
3. **카카오 로그인 → 활성화 설정 ON**, **Redirect URI**에 `<워커주소>/auth/callback/kakao` 등록.
4. **카카오 로그인 → 보안 → Client Secret** 코드 생성, 활성화 상태 **사용함** → `KAKAO_CLIENT_SECRET` 비밀값.
5. **카카오 로그인 → 동의항목**: `닉네임`(필수 또는 선택), `프로필 사진`(선택). 이메일은 쓰지 않아요(비즈 앱 전환 필요 없음).
6. **앱 설정 → 플랫폼 → Web**: 사이트 도메인에 `https://shrlak.github.io`와 `<워커주소>` 등록.
7. (선택) **앱 키 → Admin 키** → `KAKAO_ADMIN_KEY` 비밀값. 넣으면 앱에서 계정을 지울 때 카카오 연결도 끊어요. Admin 키는 아주 강한 키라 Worker 비밀값에만 넣어요.

카카오 사용자는 Firebase에 *커스텀 토큰 사용자*로 들어가요. 처음 카카오 로그인한 기기에 익명 계정이 있으면 그 uid를 그대로 써서(구매 기록이 이어져요), 다른 기기에서 같은 카카오 계정으로 로그인하면 같은 uid로 들어가요.

## 5. Apple 로그인 (Apple Developer Program 필요: 연 $99, 앱 출시에 어차피 필요)

iOS에서 Google·카카오 로그인을 넣으면 **Sign in with Apple도 같이 있어야 해요**(App Store 심사 지침 4.8). 앱은 iOS에서 Apple 버튼을 항상 보여 줘요.

1. <https://developer.apple.com/account> → **Certificates, IDs & Profiles → Identifiers → App IDs** `com.shrlak.momentcut` → Capabilities에서 **Sign in with Apple** 체크 → 저장.
2. **Identifiers → + → Services IDs** → 설명 `Moment Cut Web`, Identifier `com.shrlak.momentcut.web` → 만든 뒤 열어서 **Sign in with Apple → Configure**
   - Primary App ID: `com.shrlak.momentcut`
   - Domains and Subdomains: `<프로젝트ID>.firebaseapp.com`, `moment-cut-api.<서브도메인>.workers.dev` (https:// 없이)
   - Return URLs: `https://<프로젝트ID>.firebaseapp.com/__/auth/handler`, `<워커주소>/auth/callback/apple`
3. **Keys → +** → 이름 `Moment Cut Sign in with Apple`, **Sign in with Apple** 체크 → Configure에서 App ID 선택 → 만들기 → `.p8` 다운로드(한 번만 받을 수 있어요). 파일명 `AuthKey_XXXXXXXXXX.p8`의 X가 **Key ID**, 계정 오른쪽 위 10자리가 **Team ID**.
4. Firebase → **Authentication → 로그인 방법 → Apple** → 사용 설정 → *서비스 ID* `com.shrlak.momentcut.web`, *Apple 팀 ID*, *키 ID*, *비공개 키*(.p8 파일 내용 전체) → 저장.
   - Firebase가 이 키로 Apple 비밀값을 알아서 만들어요. Supabase 때처럼 6개월마다 직접 바꿀 필요가 없어요.
5. `wrangler.toml`의 `APPLE_SERVICES_ID = "com.shrlak.momentcut.web"` → `npx wrangler deploy`.

Apple은 이름을 **첫 로그인 때 한 번만** 줘요. 앱은 그때 받은 이름을 Firebase 프로필에 저장해요. 이메일 가리기 주소(`…@privaterelay.appleid.com`)는 화면에 보여 주지 않고 “내 계정”으로 표시해요.

## 6. RevenueCat 웹훅 (유료를 켤 때)

1. RevenueCat → **Project → Integrations → Webhooks → Add**
   - URL: `<워커주소>/v1/revenuecat-webhook`
   - Authorization header: 3-2에서 만든 `REVENUECAT_WEBHOOK_SECRET` 값 그대로
   - Environment: Production + Sandbox 둘 다(앱 심사는 Sandbox 구매로 해요)
2. **Send test event** → 200이면 성공. 비밀값이 다르면 401이에요.
3. 앱은 RevenueCat 고객 ID를 Firebase uid로 맞춰요(`js/billing.js`의 `Purchases.logIn`). 그래서 웹훅이 누가 샀는지 알 수 있어요.

## 7. 앱/웹에 값 넣기

`js/backend-config.js`:

```js
FIREBASE: Object.freeze({
  apiKey: 'AIza…',                          // 1-3
  authDomain: '<프로젝트ID>.firebaseapp.com',
  projectId: '<프로젝트ID>',
  appId: '1:…:web:…'
}),
API_BASE: 'https://moment-cut-api.<서브도메인>.workers.dev',   // 끝에 / 없이
```

- 넣고 나면 TURN은 Cloudflare만 써요(Metered 값은 무시돼요). Metered를 완전히 지우려면 `METERED_FALLBACK: null`.
- 앱: `cd mobile && npm run sync`.
- 웹: GitHub Pages에 올리면 끝(`lib/firebase.js`, `js/*.js`가 같이 올라가야 해요).

## 8. 확인하기

1. 웹을 열고 개발자 도구 콘솔에 `[backend] not configured`가 **없어야** 해요.
2. 오른쪽 위 **로그인** → Google(팝업)/Apple(팝업)/카카오(페이지 이동)로 로그인 → 이름이 칩에 보이면 성공. 칩 → **계정 삭제**까지 해 보기(Firebase → Authentication → 사용자 목록에서 사라져요).
3. 앱(실기기)에서도 세 가지 로그인 → 시스템 브라우저 시트가 열렸다가 앱으로 돌아오면 성공.
4. 결과 화면 **폰으로 받기** → 콘솔에서 `await MC.getIceServers()` 하면 `turn.cloudflare.com` 주소가 보여요.
5. 같이 찍기: 방 코드가 생기고, 다른 기기에서 코드를 넣으면 연결돼요. 틀린 코드를 11번 넣으면 “시도가 너무 많아요”.
6. 사진 속 메시지: 꾸미기 화면 **💌 메시지 넣기** → 녹음 → **이걸로 넣기** → 사진 오른쪽 아래에 QR이 생기면 성공. 휴대폰 카메라로 QR을 찍으면 재생 화면이 열려요. **설정 → 사진 속 메시지**에서 지우면 그 QR은 “메시지를 찾지 못했어요”가 돼요.
7. `npx wrangler tail`에서 오류가 없는지 확인.

## 9. 나중에 유료로 바꿀 때

두 군데만 바꾸면 돼요.
- `js/config.js`: `ALL_FREE: false` (앱 화면의 결제 안내)
- `server/wrangler.toml`: `ENFORCE_ENTITLEMENTS = "true"` → `npx wrangler deploy` (서버가 같이 찍기·손님 갤러리 **방 만들기**에 `pro` 또는 `event` 권한을 요구해요. 앱을 고쳐도 우회할 수 없어요)

---

## 무료 한도 (2026년 12월 확인)

| 서비스 | 무료 한도 | 이 앱에서 |
|---|---|---|
| Firebase Auth (Spark) | 익명·Google·Apple·커스텀 토큰 로그인 무료. **새 계정은 IP당 시간당 100개**, 익명 계정은 프로젝트 전체 1억 개까지. Identity Platform으로 업그레이드하면 Spark는 하루 3,000명(DAU), OIDC·SAML은 하루 2명 | 행사장 와이파이 하나에서 한 시간에 손님 100명이 넘게 처음 들어오면 익명 가입이 막혀요. 그래도 손님 화면(방 들어가기·TURN)은 토큰 없이 IP 제한으로 계속 돼요 |
| Cloud Functions | **Spark에서 못 씀**(Blaze 전용) | 안 써요 |
| Cloud Firestore (Spark) | 저장 1 GiB, 읽기 5만/일, 쓰기 2만/일 | 안 써요 |
| Cloudflare Workers Free | 요청 **하루 100,000회**(UTC 자정에 초기화), 요청당 CPU **10 ms**, 서브리퀘스트 50개 | 기기당 TURN 1회/시간 + 방 만들기/들어가기 정도. 초과하면 1027 오류 → 앱은 TURN을 STUN으로 낮추고 방 기능은 “서버에 연결하지 못했어요”를 보여요 |
| Cloudflare D1 Free | 읽기 **하루 500만 행**, 쓰기 **하루 10만 행**, 저장 5 GB(데이터베이스 하나는 **500 MB**), 값 하나 2 MB | 요청 하나에 쓰기 1~3행(횟수 제한 기록). 메시지 재생 화면 사진은 합쳐서 100 MB까지만 |
| Cloudflare Workers KV Free | 읽기 **하루 100,000번**, 쓰기 **하루 1,000번**, 삭제 하루 1,000번, 목록 하루 1,000번, 저장 **1 GB**, 값 하나 **25 MiB**, 만료 키는 저절로 지워지고 저장량에서도 빠져요(UTC 자정 초기화) | 사진 속 메시지 하나 = 쓰기 1번. 하루 400개, 전체 900 MB, 목소리 1 MB·영상 3 MB까지로 막아 둬서 한도 안에 있어요 |
| Cloudflare Realtime TURN | 매월 **1,000 GB 무료**(SFU와 합산), 넘으면 GB당 $0.05, Cloudflare→기기 방향만 계산 | 직접 연결이 안 될 때만 중계돼요 |
| 카카오 로그인 | 무료 | 이메일은 안 받아요 |
| Apple 로그인 | Apple Developer Program(연 $99)에 포함 | 앱 출시에 어차피 필요 |

출처:
- Firebase 요금제(Spark/Blaze, Cloud Functions는 Blaze 전용): <https://firebase.google.com/docs/projects/billing/firebase-pricing-plans>
- Firebase Auth 한도(IP당 시간당 100 계정, 커스텀 토큰 로그인 분당 45,000회, 계정 삭제 초당 10개): <https://firebase.google.com/docs/auth/limits>
- Identity Platform 업그레이드 시 Spark 3,000 DAU, OIDC 2 DAU: <https://firebase.google.com/docs/auth>
- Firestore Spark 한도: <https://firebase.google.com/pricing>
- 커스텀 토큰 직접 만들기(클레임 규칙): <https://firebase.google.com/docs/auth/admin/create-custom-tokens>
- ID 토큰 직접 검증(공개 키, aud/iss/exp 규칙): <https://firebase.google.com/docs/auth/admin/verify-id-tokens>
- 계정 삭제 REST(accounts:delete, `firebaseauth.users.delete` 권한): <https://docs.cloud.google.com/identity-platform/docs/reference/rest/v1/accounts/delete>
- 웹이 Firebase Hosting이 아닐 때 로그인 방법(팝업 또는 직접 처리): <https://firebase.google.com/docs/auth/web/redirect-best-practices>
- Cloudflare Workers 한도: <https://developers.cloudflare.com/workers/platform/limits>
- Cloudflare D1 요금·한도: <https://developers.cloudflare.com/d1/platform/pricing/>, <https://developers.cloudflare.com/d1/platform/limits/>
- Cloudflare Workers KV 한도·요금(무료: 하루 읽기 10만·쓰기 1,000·삭제 1,000, 저장 1 GB, 값 25 MiB): <https://developers.cloudflare.com/kv/platform/limits/>, <https://developers.cloudflare.com/kv/platform/pricing/>
- KV 만료 키(`expiration`/`expirationTtl`, 60초 이상, 만료되면 지워지고 저장량에서 빠짐): <https://developers.cloudflare.com/kv/api/write-key-value-pairs/>
- Cloudflare Realtime 요금: <https://developers.cloudflare.com/realtime/pricing/>
- Cloudflare TURN 자격 증명 발급(generate-ice-servers): <https://developers.cloudflare.com/realtime/turn/generate-credentials/>
- 카카오 로그인 REST API: <https://developers.kakao.com/docs/latest/en/kakaologin/rest-api>
- RevenueCat 웹훅: <https://www.revenuecat.com/docs/integrations/webhooks>

한도는 바뀔 수 있어요. 출시 전에 위 페이지를 한 번 더 확인해 주세요.

## 무엇을 우회할 수 없고, 무엇은 할 수 있나요

우회할 수 없는 것(서버가 확인):
- **TURN 자격 증명**: Cloudflare TURN 키는 Worker 비밀값에만 있어요. 앱은 1시간짜리 사용자명/비밀번호만 받고, 사용자·IP별 횟수 제한이 있어요.
- **방 코드**: 코드는 서버가 만들고, 실제 접속 주소(128비트 PeerJS ID)는 코드를 서버에 낸 사람만 받아요. 틀린 코드는 사용자당 10분에 10번, IP당 60번까지라 6자리 코드를 맞히는 데 사실상 몇 년이 걸려요. 같이 찍기 방은 손님 3명까지.
- **유료 권한**(`ENFORCE_ENTITLEMENTS = "true"`일 때): 방 만들기는 서버가 RevenueCat이 보낸 구매 기록으로 확인해요. 앱 코드를 고치거나 `ALL_FREE`를 바꿔도 서버는 속지 않아요.
- **ID 토큰**: 모든 요청에서 Google 공개 키로 서명·만료·프로젝트를 확인해요. 지운 계정의 토큰(최대 1시간 유효)도 바로 거절해요.
- **카카오 로그인·앱 로그인**: 일회용 티켓 + 앱만 가진 비밀값(PKCE 방식) + 서명된 state라서, 딥링크를 가로채거나 다른 사람 계정으로 로그인시키는 공격이 안 돼요. 웹 복귀 주소는 `WEB_RETURN_URLS`에 있는 것만 허용해요.

우회할 수 있는 것(알고 쓰기):
- **익명 계정은 공짜로 새로 만들 수 있어요**(IP당 시간당 100개). 그래서 사용자별 제한보다 **IP별 제한**이 진짜 방어선이에요. IP를 많이 가진 공격자는 그만큼 더 시도할 수 있어요.
- **손님 화면은 토큰 없이도** TURN과 방 들어가기를 쓸 수 있어요(행사장에서 익명 가입이 막힐 때를 위해). 이것도 IP당 제한만 받아요.
- **웹 쪽 화면 잠금**(`ALL_FREE`, 테스트 코드, 워터마크 등)은 브라우저 코드라 고칠 수 있어요. 서버가 확인하는 건 위의 방 만들기뿐이에요. 사진 찍기·꾸미기 자체는 서버 없이 기기에서만 돌아가요.
- 무료 한도(Workers 하루 10만 요청, D1 하루 10만 행 쓰기)를 일부러 다 쓰게 만드는 공격은 막을 수 없어요. 막히면 다음 날 UTC 자정에 풀리고, 그동안 앱은 서버 없이 되는 기능(촬영)만 써요.
- Firebase 기본 Auth는 익명 계정을 자동으로 지우지 않아요(그 기능은 Identity Platform 전용). 쌓여도 무료이고 개인정보가 없는 계정이에요.

## 개인정보처리방침에 추가할 내용 (privacy.html 담당자에게)

지금 방침에는 “회원가입·로그인이 없다”고 되어 있어서, 서버를 켜기 전에 그 문장을 지우고 아래 내용으로 고쳐 주세요.

> **로그인(선택)**  Apple, Google, 카카오 중 하나로 로그인할 수 있어요. 로그인하지 않아도 촬영 기능은 모두 쓸 수 있어요. 로그인하면 제공자가 주는 고유 ID, 이름(닉네임), 이메일(Apple·Google이 줄 때만), 프로필 사진 주소를 받아요. 목적은 계정 확인과 구매한 이용권을 여러 기기에서 쓰는 것이에요. 계정을 삭제하면 바로 지워요.
>
> **익명 계정**  로그인하지 않아도 서버 기능(폰으로 받기 중계, 같이 찍기, 손님 갤러리)을 쓸 때 기기마다 임의의 익명 ID를 만들어요. 남용을 막기 위한 요청 횟수 제한에만 써요.
>
> **요청 기록**  남용을 막기 위해 IP 주소를 **원래 값이 아닌 해시값으로만** 시간 단위로 세고, 하루 뒤 지워요.
>
> **방 기록**  같이 찍기·손님 갤러리 방의 코드, 만든 사람 ID, 들어온 사람 ID(또는 IP 해시), 시간을 저장하고 방이 닫힌 지 하루 뒤 지워요. 같이 찍기·손님 갤러리의 사진·영상은 서버에 저장하지 않고 기기끼리 바로 보내요.
>
> **사진 속 메시지(선택)**  직접 녹음한 목소리 메시지나 영상 편지를 사진 QR에 넣으면, 그 파일과 (고르면) 작은 네컷 사진을 서버에 저장해요. 함께 저장하는 것: 올린 사람의 계정 ID(익명 포함), 형식, 크기, 길이, 올린 날짜와 만료일. QR이나 링크를 가진 사람은 누구나 로그인 없이 열 수 있어요. 기본 1년 뒤 자동으로 지워지고, 그 전에 앱 설정에서 언제든 지울 수 있으며, 계정을 삭제하면 함께 지워져요.
>
> **처리 위탁·국외 이전**  Google LLC(Firebase 인증: 계정 ID, 이름, 이메일, 프로필 사진 주소, 미국 등), Cloudflare, Inc.(서버·데이터베이스·TURN 중계·메시지 저장: IP 주소, 위의 방·요청 기록, 중계 중인 암호화된 데이터, 사진 속 메시지 파일과 사진, 전 세계 데이터센터), Kakao Corp.(카카오 로그인), Apple Inc.(Apple 로그인), RevenueCat, Inc.(구매 확인: 계정 ID). 서버 설정 후 Metered 항목은 지워요.
>
> **계정 삭제**  앱 오른쪽 위 계정 → 계정 삭제. 로그인 정보, 이용권 기록, 카카오 연결 정보, 올린 사진 속 메시지가 지워져요. App Store·Google Play 구독은 따로 해지해야 해요.

## SDK 다시 만들기 (Firebase 버전을 올릴 때만)

```bash
mkdir /tmp/fbsdk && cd /tmp/fbsdk && npm init -y && npm i firebase@13.5.1 esbuild@0.28.2
NODE_PATH=/tmp/fbsdk/node_modules npx esbuild <저장소>/firebase/sdk/entry.mjs --bundle --minify --format=iife \
  --target=es2019 --legal-comments=eof --outfile=/tmp/fbsdk/firebase.js
# 맨 위에 라이선스 한 줄을 붙여 <저장소>/lib/firebase.js 로 복사
```

## 서버 테스트 (오프라인, 로그인 필요 없음)

```bash
cd server && npm test        # Node 22.13 이상. 가짜 Google/Cloudflare/카카오/RevenueCat으로 Worker 전체를 시험해요
```

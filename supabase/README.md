# Moment Cut 서버 (Supabase + Cloudflare TURN) 설정 안내

로그인(Apple · Google · 카카오), 계정 삭제, Cloudflare TURN 중계, 같이 찍기·손님 갤러리 방 코드, 유료 권한 확인을 서버에서 처리해요.
**모두 무료 플랜 안에서** 돌아가게 만들었어요. 아래 순서대로 한 번만 설정하면 돼요.

> 설정 전에도 앱은 그대로 돌아가요. `js/backend-config.js`가 비어 있는 동안에는 로그인 버튼이 안 보이고, 방 코드는 예전처럼 기기에서 만들고, TURN은 임시로 Metered를 써요(콘솔에 `[backend] not configured` 한 줄이 찍혀요).

## 이 폴더에 있는 것

| 파일 | 하는 일 |
|---|---|
| `migrations/20261226000000_moment_cut_backend.sql` | 테이블(rooms, room_guests, entitlements, rate_limits, revenuecat_events) + RLS + 서버 전용 함수 |
| `functions/turn-credentials` | 로그인(익명 포함)한 사용자에게 1시간짜리 Cloudflare TURN 자격 증명 발급. 사용자당 시간당 30회, IP당 300회 |
| `functions/room-create` | 방 만들기/연장/닫기. 6자리 코드 + 추측 불가능한 128비트 PeerJS ID. `ENFORCE_ENTITLEMENTS=true`면 유료 권한 확인 |
| `functions/room-join` | 6자리 코드 → PeerJS ID. 사용자당 10분에 10회, IP당 60회(무차별 대입 방지). 같이 찍기 방은 손님 3명까지 |
| `functions/delete-account` | 앱 안에서 계정 삭제(App Store 심사 지침 5.1.1(v)) |
| `functions/revenuecat-webhook` | RevenueCat 구매 알림 → `entitlements` 테이블 갱신 |
| `sql/optional_daily_cleanup_cron.sql` | (선택) 매일 오래된 방·기록·30일 지난 익명 사용자 정리 |
| `config.toml` | 함수마다 `verify_jwt = false` (함수 안에서 직접 토큰을 확인해요) |

웹 쪽 파일: `js/backend-config.js`(설정값), `js/backend.js`(서버 호출·TURN·방), `js/auth.js`(로그인 화면), `lib/supabase.js`(supabase-js v2.121.0, MIT).

---

## 1. Supabase 프로젝트 만들기 (무료)

1. <https://supabase.com/dashboard> → **New project**. 무료 플랜은 활성 프로젝트가 2개까지라 자리가 없으면 안 쓰는 프로젝트를 먼저 일시 정지/삭제해요.
2. 이름 `moment-cut`, 지역 **Northeast Asia (Seoul)**, DB 비밀번호는 비밀번호 관리자에 저장.
3. 만들어지면 **Project Settings → API Keys**에서 **Publishable key**(`sb_publishable_…`)를, **Project Settings → Data API**(또는 Overview)에서 **Project URL**(`https://<ref>.supabase.co`)을 복사해 둬요. `<ref>`가 프로젝트 ID예요.
   - Secret key(`sb_secret_…`)는 절대 웹/앱 코드에 넣지 마세요. 함수 안에서는 Supabase가 자동으로 넣어 줘요.

## 2. 테이블 만들고 함수 올리기 (Mac 터미널)

```bash
brew install supabase/tap/supabase        # Supabase CLI
cd christmas-4cut                          # 이 저장소 폴더 (supabase/ 가 있는 곳)
supabase login                             # 브라우저로 로그인
supabase link --project-ref <ref>          # 1번의 프로젝트 ID
supabase db push                           # migrations/*.sql 적용 (테이블 + RLS + 함수)

# Edge Functions 배포 (토큰 확인은 함수 안에서 하므로 --no-verify-jwt)
for f in turn-credentials room-create room-join delete-account revenuecat-webhook; do
  supabase functions deploy "$f" --no-verify-jwt
done
```

(선택) 매일 정리 작업: Supabase → **SQL Editor**에 `sql/optional_daily_cleanup_cron.sql` 내용을 붙여 넣고 실행.

## 3. 비밀값(Secrets) 넣기

```bash
supabase secrets set \
  CLOUDFLARE_TURN_KEY_ID='<4번의 TURN key ID>' \
  CLOUDFLARE_TURN_API_TOKEN='<4번의 TURN key secret(API token)>' \
  REVENUECAT_WEBHOOK_SECRET="$(openssl rand -hex 32)" \
  RATE_LIMIT_SALT="$(openssl rand -hex 16)" \
  ENFORCE_ENTITLEMENTS=false
supabase secrets list        # 이름만 보여요
```

| 이름 | 필수 | 설명 |
|---|---|---|
| `CLOUDFLARE_TURN_KEY_ID` | ✅ | Cloudflare TURN key ID |
| `CLOUDFLARE_TURN_API_TOKEN` | ✅ | 그 키의 secret(만들 때 한 번만 보여요) |
| `REVENUECAT_WEBHOOK_SECRET` | 결제 쓸 때 | RevenueCat 웹훅 Authorization 헤더 값. 16자 미만이면 웹훅을 모두 거절해요. `REVENUECAT_WEBHOOK_SECRET` 값은 따로 메모해 두세요(6번에서 씀) |
| `ENFORCE_ENTITLEMENTS` | | `true`로 바꾸면 같이 찍기·손님 갤러리 **방 만들기**에 유료 권한이 필요해져요. 지금은 모두 무료라 `false` |
| `RATE_LIMIT_SALT` | 권장 | IP를 저장하지 않고 해시로만 세기 위한 값 |
| `REVENUECAT_SECRET_API_KEY` | 선택(권장) | RevenueCat secret API key(v1, `sk_…`). 있으면 웹훅마다 RevenueCat에서 최신 상태를 다시 읽고, 계정 삭제 때 RevenueCat 고객 기록도 지워요 |
| `TURN_TTL_SECONDS` | 선택 | 기본 3600(1시간) |
| `ALLOWED_ORIGINS` | 선택 | 기본: `https://shrlak.github.io, capacitor://localhost, https://localhost, http://localhost` |

> 나중에 유료로 바꿀 때: `js/config.js`의 `ALL_FREE: false` + `supabase secrets set ENFORCE_ENTITLEMENTS=true` 두 군데만 바꾸면 돼요(함수 재배포 필요 없음).

## 4. Cloudflare TURN 키 만들기 (무료 1,000 GB/월)

1. <https://dash.cloudflare.com> 로그인(무료 계정) → **Realtime → TURN Server → Create**.
2. 이름 `moment-cut` → 만들면 **key ID**와 **secret**이 나와요. secret은 이때만 보이니 바로 3번 명령에 넣어요.
3. 끝. 앱은 이 키를 직접 갖지 않고, `turn-credentials` 함수가 1시간짜리 사용자명/비밀번호만 받아서 넘겨줘요.

## 5. 로그인 설정

### 5-1. 공통 (Authentication)

- **Authentication → Sign In / Providers → Allow anonymous sign-ins: ON** (모든 기기가 조용히 익명 세션을 가져야 서버가 TURN·방 요청을 사용자별로 제한할 수 있어요)
- **Authentication → Sign In / Providers → Allow manual linking: ON** (익명 사용자가 Apple/Google/카카오로 로그인하면 같은 계정에 연결돼요. 꺼져 있으면 새 계정으로 로그인해요)
- **Authentication → Rate Limits → anonymous sign-ins**: 기본이 **IP당 시간당 30회**예요. 행사장 와이파이처럼 한 IP에서 손님이 많이 들어오면 막히니 **300 정도로 올려 주세요.**
- **Authentication → URL Configuration**
  - Site URL: `https://shrlak.github.io/xmas4cut/`
  - Redirect URLs (추가):
    - `https://shrlak.github.io/xmas4cut/**`
    - `momentcut://auth/callback`
    - (개발용, 선택) `http://localhost:8080/**`

각 제공자의 **콜백 URL**은 모두 `https://<ref>.supabase.co/auth/v1/callback` 이에요(대시보드의 각 제공자 화면에도 나와요).

### 5-2. Google (무료)

1. <https://console.cloud.google.com> → 프로젝트 만들기 → **Google 인증 플랫폼(OAuth 동의 화면)**: 앱 이름 Moment Cut, 지원 이메일, 범위는 `openid`, `userinfo.email`, `userinfo.profile`만.
2. **클라이언트 → 클라이언트 만들기 → 웹 애플리케이션**
   - 승인된 JavaScript 원본: `https://shrlak.github.io`
   - 승인된 리디렉션 URI: `https://<ref>.supabase.co/auth/v1/callback`
3. Client ID / Client Secret → Supabase **Authentication → Providers → Google**에 붙여 넣고 Enable.
4. 출시 전에 동의 화면을 **프로덕션으로 게시**해야 아무 Google 계정이나 로그인할 수 있어요(테스트 상태면 테스트 사용자만).

앱(iOS/Android)도 같은 웹 클라이언트를 써요. 로그인 화면은 앱 안 웹뷰가 아니라 시스템 브라우저 시트(SFSafariViewController / Chrome 맞춤 탭)로 열려서 Google 정책에도 맞아요.

### 5-3. 카카오 (무료)

1. <https://developers.kakao.com> → **내 애플리케이션 → 애플리케이션 추가하기** (앱 이름 Moment Cut, 아이콘).
2. **앱 설정 → 앱 키(플랫폼 키)** 의 **REST API 키** = Supabase의 *Client ID*.
3. **보안 → Client Secret 코드 생성**, 상태 **사용함** = Supabase의 *Client Secret*.
4. **카카오 로그인 → 활성화 설정 ON**, **Redirect URI**에 `https://<ref>.supabase.co/auth/v1/callback` 등록.
5. **카카오 로그인 → 동의항목**: `profile_nickname`(닉네임), `profile_image`(프로필 사진) 설정. `account_email`(이메일)은 **비즈 앱**(앱 설정 → 일반 → 비즈니스 정보 입력)으로 전환해야 고를 수 있어요.
   - 비즈 앱 전환 전이라면: Supabase Kakao 설정에서 **Allow users without an email**을 켜 주세요. 그래야 이메일 없이 로그인돼요.
6. Supabase **Authentication → Providers → Kakao**: Enable, Client ID, Client Secret 저장.
7. 웹 도메인 등록: **앱 설정 → 플랫폼 → Web**에 `https://shrlak.github.io`.

### 5-4. Apple (Apple Developer Program 필요: 연 $99, 앱 출시에 어차피 필요)

iOS에서 Google·카카오 로그인을 넣으면 **Sign in with Apple도 같이 있어야 해요**(App Store 심사 지침 4.8). 그래서 세 개 모두 켜 둬요.

1. **Certificates, IDs & Profiles → Identifiers → App ID** `com.shrlak.momentcut` → Capabilities에서 **Sign in with Apple** 체크.
2. **Identifiers → + → Services IDs**: 예) `com.shrlak.momentcut.web` → **Sign in with Apple → Configure**
   - Primary App ID: `com.shrlak.momentcut`
   - Domains: `<ref>.supabase.co`
   - Return URLs: `https://<ref>.supabase.co/auth/v1/callback`
3. **Keys → +** → *Sign in with Apple* 체크 → Configure에서 App ID 선택 → `.p8` 파일 다운로드(한 번만 받을 수 있어요). 파일명 `AuthKey_XXXXXXXXXX.p8`의 X가 **Key ID**, 오른쪽 위의 10자리가 **Team ID**.
4. Supabase **Authentication → Providers → Apple**: Enable → *Client IDs*에 **Services ID를 맨 앞에** 쓰고(웹 로그인은 첫 번째 ID를 써요) 쉼표 뒤에 `com.shrlak.momentcut` → 대시보드의 도구로 `.p8`·Team ID·Key ID·Services ID로 **Secret Key(JWT)** 를 만들어 붙여 넣기.
5. ⚠️ **이 Secret Key는 6개월마다 새로 만들어야 해요.** 안 바꾸면 Apple 로그인이 멈춰요. 캘린더에 5개월 뒤 알림을 걸어 두세요.
6. (선택) **Services → Sign in with Apple for Email Communication**에 보내는 도메인을 등록하면 “이메일 가리기” 사용자에게도 메일을 보낼 수 있어요. 지금은 메일을 보내지 않으니 건너뛰어도 돼요.

Apple은 웹 방식 로그인에서 이름을 주지 않아요. 그래서 Apple로 로그인한 사람은 계정 칩에 “내 계정”으로 보여요(이메일 가리기 주소는 표시하지 않아요).

## 6. RevenueCat 웹훅 (유료를 켤 때)

1. RevenueCat → **Project → Integrations → Webhooks → Add**
   - URL: `https://<ref>.supabase.co/functions/v1/revenuecat-webhook`
   - Authorization header: 3번의 `REVENUECAT_WEBHOOK_SECRET` 값 그대로
   - Environment: Production + Sandbox 둘 다(앱 심사는 Sandbox 구매로 해요)
2. **Send test event** → 200이면 성공.
3. 앱은 RevenueCat 고객 ID를 Supabase 사용자 ID로 맞춰요(`js/billing.js`가 `Purchases.logIn`). 그래서 웹훅이 누가 샀는지 알 수 있어요.

## 7. 앱/웹에 값 넣기

`js/backend-config.js`:

```js
SUPABASE_URL: 'https://<ref>.supabase.co',
SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_…',
```

- 넣고 나면 TURN은 Cloudflare만 써요(Metered 값은 무시돼요). Metered를 완전히 지우려면 `METERED_FALLBACK: null`.
- 앱: `cd mobile && npm install && npm run sync` (새 플러그인 `@capacitor/browser`, `@capacitor/app`이 iOS/Android 프로젝트에 들어가요).

## 8. 확인하기

1. 웹을 열고 개발자 도구 콘솔에 `[backend] not configured`가 **없어야** 해요.
2. 오른쪽 위 **로그인** → Google/카카오/Apple로 로그인 → 이름이 칩에 보이면 성공. 칩 → **계정 삭제**까지 해 보기.
3. 결과 화면 **폰으로 받기** → 콘솔에서 `await MC.getIceServers()` 하면 `turn.cloudflare.com` 주소가 보여요.
4. 같이 찍기: 방 코드가 생기고, 다른 기기에서 코드를 넣으면 연결돼요. 틀린 코드를 11번 넣으면 “시도가 너무 많아요”.
5. Supabase → **Edge Functions → Logs**에서 오류가 없는지 확인.

---

## 무료 한도 (2026년 12월 기준)

| 서비스 | 무료 한도 | 이 앱에서 쓰는 것 |
|---|---|---|
| Supabase Free | 월간 활성 사용자 **50,000명**, DB **500 MB**, Edge Function 호출 **월 500,000회**, 이그레스 5 GB, 활성 프로젝트 **2개**, **1주일 동안 활동이 없으면 일시 정지** | 익명 사용자도 사용자 1명으로 세요(행사 손님 1명 = 1명). 호출은 TURN 1회/시간/기기 + 방 만들기/들어가기 정도라 여유 있어요 |
| Cloudflare Realtime TURN | 매월 **1,000 GB 무료**(SFU와 합산), 넘으면 GB당 $0.05. **Cloudflare → 사용자 방향(이그레스)** 트래픽만 과금 | 직접 연결이 안 될 때만 중계돼요. 같이 찍기 영상은 기기당 약 1 Mbps로 제한돼 있어요(1시간 ≈ 0.45 GB × 2명) |
| Supabase Auth 익명 로그인 | 기본 **IP당 시간당 30회** (대시보드에서 변경) | 5-1에서 300으로 올리기 |
| Apple 로그인 | Apple Developer Program(연 $99)에 포함 | Secret Key 6개월마다 갱신 |
| Google / 카카오 로그인 | 무료 | 카카오 이메일은 비즈 앱 전환 필요 |

출처: [Supabase 요금](https://supabase.com/pricing), [Supabase 익명 로그인](https://supabase.com/docs/guides/auth/auth-anonymous), [Cloudflare Realtime 요금](https://developers.cloudflare.com/realtime/pricing/), [Cloudflare TURN FAQ](https://developers.cloudflare.com/realtime/turn/faq/), [Cloudflare TURN 자격 증명 발급](https://developers.cloudflare.com/realtime/turn/generate-credentials/), [Supabase 카카오 로그인](https://supabase.com/docs/guides/auth/social-login/auth-kakao), [Supabase Apple 로그인](https://supabase.com/docs/guides/auth/social-login/auth-apple), [Supabase Google 로그인](https://supabase.com/docs/guides/auth/social-login/auth-google), [Supabase 익명 사용자 전환(linkIdentity)](https://supabase.com/docs/guides/auth/auth-anonymous/convert), [Supabase Identity Linking](https://supabase.com/docs/guides/auth/auth-identity-linking), [RevenueCat 웹훅](https://www.revenuecat.com/docs/integrations/webhooks)

> 무료 프로젝트는 일주일 동안 요청이 하나도 없으면 일시 정지돼요. 정지되면 로그인·Cloudflare TURN·방 코드가 멈추고(사진 찍기 자체는 그대로 돼요) 대시보드에서 **Restore**를 눌러야 해요. 실제로 사람들이 쓰기 시작하면 매일 요청이 있어서 거의 문제가 안 돼요.

## 개인정보처리방침에 추가할 내용 (privacy.html 담당자에게)

지금 방침에는 “회원가입·로그인이 없다”고 되어 있어서, 서버를 켜기 전에 아래 내용으로 고쳐야 해요.

- **로그인(선택)**: Apple·Google·카카오 로그인 시 제공자가 주는 고유 ID, 이름(닉네임), 이메일(제공자가 줄 때만), 프로필 사진 주소. 목적: 계정 식별, 구매한 이용권을 여러 기기에서 쓰기. 보관: 계정 삭제 시 즉시 삭제.
- **익명 계정**: 로그인하지 않아도 기기마다 임의의 익명 ID를 만들어요(남용 방지용 요청 횟수 제한). 30일 동안 쓰지 않으면 삭제.
- **요청 기록**: 남용 방지를 위해 IP 주소를 **해시값으로만** 시간 단위로 세고, 하루 뒤 삭제.
- **방 코드 기록**: 같이 찍기·손님 갤러리 방(코드, 만든 사람 ID, 들어온 사람 ID, 시간). 하루 뒤 삭제. 사진·영상은 서버에 저장하지 않고 기기끼리 바로 보내요.
- **처리 위탁/국외 이전**: Supabase Inc.(인증·데이터베이스, 서울 리전), Cloudflare Inc.(TURN 중계: IP 주소, 암호화된 전송 데이터, 연결 중에만), RevenueCat(구매 확인: 사용자 ID). Metered 항목은 서버 설정 후 삭제.
- **계정 삭제 방법**: 앱 오른쪽 위 계정 → 계정 삭제. 스토어 구독은 따로 해지해야 해요.

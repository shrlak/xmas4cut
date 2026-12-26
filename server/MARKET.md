# 프레임 마켓 · Moment Cut 크레딧 · 내 계정 — 안내서

> **지금은 전부 테스트 모드예요.** 실제 결제, 실제 출금(정산), 라이브 키는 하나도 없어요.
> 서버는 `PAYMENT_MODE = "test"`일 때 테스트 키(`sk_test_…`)만 받고, 라이브 결제 객체(`livemode: true`)는 무시하고,
> 모든 거래 기록에 `test = 1`을 찍어요. 앱 화면에도 **테스트** 표시가 붙어요. 라이브로 바꾸는 건 Spencer가 아래
> [9. 라이브 전 체크리스트](#9-라이브로-바꾸기-전-체크리스트)를 끝낸 뒤 직접 해요.
>
> 아래 법·정책 내용은 2026-12-26에 공식 페이지를 보고 정리한 것이고, **법률 자문이 아니에요.** 표시한 항목은 출시 전에
> 변호사·세무사 확인이 필요해요.

---

## 1. 무엇이 만들어졌나요

| 기능 | 화면 | 서버 |
|---|---|---|
| **프레임 마켓 / 나눔터** — 내 프레임을 무료(나눔)로 또는 N 크레딧에 올리고, 둘러보고(새로·인기·무료·받은 프레임·에디션·검색), 미리보기, 받기/사기, 좋아요, 후기, 신고, 판매자 숨기기, 관리자 숨김·차단 | 프레임 탭 맨 위 **내 프레임 \| 프레임 마켓** 스위치 (`js/market.js`) | `server/src/market.js` |
| **Moment Cut 크레딧** — 잔액, 내역(충전·구매·판매 수익·환불), 충전 패키지 1,000 / 5,000 / 10,000, 7일 안 미사용 충전 환불 | 설정 › 계정 › 내 정보 › **크레딧** (`js/wallet.js`) | `server/src/wallet.js` |
| **내 계정(개인 페이지)** — 이름, 프로필 사진, 연락용 이메일, 전화번호(선택), 생일(선택), 소개, 마케팅 수신 동의 · 판매자 정보 · 구매 · 판매 | 설정 › 계정 › 내 정보 (`js/account.js`), 헤더의 이름 칩 | `server/src/account.js` |

**마켓을 프레임 탭에 둔 이유**: 마켓에서 받은 프레임은 곧바로 *내 프레임*에 들어가요. 같은 탭 안에서
"둘러보기 → 받기 → 내 프레임에서 고치기 → 이 프레임으로 찍기"가 이어지고, 아래 탭 5개(촬영·프레임·갤러리·함께·설정)는
그대로예요. 프레임을 고치는 동안에는 편집 화면이 넓게 쓰이도록 스위치가 숨어요. *함께* 탭은 사람과 사람을 잇는 기능
(같이 찍기, 행사)이라 맞지 않았어요.

백엔드(`js/backend-config.js`)가 설정되지 않았으면: 마켓은 "준비 중" 한 줄만 보이고, 계정 카드와 크레딧은 숨어요.
지금 앱은 그대로 동작해요.

## 2. 구조

```
앱(웹·iOS·Android)
 ├─ 웹 충전  ──▶ Worker /v1/wallet-topup ──▶ Stripe Checkout Session(테스트) ──▶ checkout.stripe.com (호스팅 결제창)
 │                                     ◀── /hooks/stripe (서명 검증된 웹훅) · /v1/wallet-confirm (서버가 세션 재조회)
 ├─ 앱 충전  ──▶ Apple IAP / Google Play Billing (RevenueCat 소모성 상품)
 │                                     ◀── /v1/revenuecat-webhook (기존) → wallet.onRevenueCatEvent · /v1/wallet-sync-store
 └─ 마켓·계정 ─▶ /v1/market-* · /v1/profile-*
Cloudflare Worker (무료) ── D1 "moment-cut"        : profiles, wallets, ledger, topups, market_items/licenses/sales/likes/reviews/reports
                         └ D1 "moment-cut-market" : market_files (프레임 파일·미리보기 이미지) — 메인 DB를 채우지 않게 따로
```

- **R2는 안 써요** (카드 등록이 필요해서). 파일은 D1 전용 DB에 넣고, 크기 상한을 둬요: 파일 1개 1,200 KB(D1 행 한도 2 MB),
  미리보기 120 KB, 판매자당 20개, 판매자당 하루 10개, 전체 하루 300개, 전체 400 MB(무료 500 MB/DB).
  [D1 한도](https://developers.cloudflare.com/d1/platform/limits/) · [D1 요금(무료 하루 쓰기 10만 행)](https://developers.cloudflare.com/d1/platform/pricing/)
- **클라이언트가 보낸 금액은 절대 믿지 않아요.** 앱은 패키지 id만 보내고, 가격·크레딧은 서버의 표(`DEFAULT_PACKAGES` /
  `CREDIT_PACKAGES`)에서 정해요. 구매도 서버가 DB의 현재 가격으로 계산해요(앱이 보낸 `price`는 "가격이 바뀌었는지" 확인용).

### 원장(ledger)이 안전한 이유

모든 크레딧 이동은 **D1 batch 한 번**이에요. D1 batch는 하나의 SQLite 트랜잭션으로, 한 문장이라도 실패하면 전부 되돌려져요
([D1 Database API](https://developers.cloudflare.com/d1/worker-api/d1-database/)). 그래서:

| 보호 장치 | 어떻게 |
|---|---|
| 잔액이 음수가 될 수 없음 | `wallets.balance CHECK (balance >= 0)` → 모자라면 그 구매 전체가 롤백 |
| 같은 결제를 두 번 반영하지 않음 | `topups (provider, provider_ref)` UNIQUE, `ledger (uid, idem)` UNIQUE, 상태 전이 `pending → paid` |
| 가격·판매 상태가 바뀐 순간 구매 차단 | 구매 원장 행의 금액을 `-(SELECT price … WHERE status='live' AND price=?)`로 넣어요. 조건이 틀리면 NULL → `NOT NULL` 실패 → 롤백 |
| 같은 프레임 두 번 결제 안 됨 | `market_licenses (item_id, uid)` PRIMARY KEY |
| 분배가 항상 맞음 | `market_sales CHECK (fee + share = price)` |

**한 번의 유료 구매 = 한 트랜잭션**: 구매자 잔액 −가격 · 판매자 `earned` +몫 · `ledger`에 구매/판매/수수료(`uid='platform'`) 3행 ·
`market_sales` 1행(그때의 수수료율 기록) · 라이선스 1행 · 판매 수 +1.

- 수수료: `MARKET_COMMISSION_BPS` (기본 3000 = 30%). `fee = floor(가격 × bps / 10000)`, `share = 가격 − fee`.
- 판매 수익(`earned`)은 충전 크레딧(`balance`)과 **따로** 쌓여요. 판매 수익으로 다른 프레임을 살 수 없고, 출금도 꺼져 있어요
  (선불 충전금과 판매 대금이 섞이면 법적 성격이 복잡해져서예요, 아래 7·8).
- 관리자 요약(`market-admin {action:'summary'}`)은 **선불 발행잔액**(모든 잔액 합)과 **올해 총발행액**(충전 합)을 보여 줘요.
  선불업 등록 기준(아래 8-1)이 바로 이 두 숫자예요.

## 3. 처음 설정하기 (모두 무료, 카드 필요 없음)

`firebase/README.md`로 Worker를 이미 배포했다는 가정이에요. Mac 터미널, `server/` 폴더에서:

```bash
# 1) 메인 DB에 새 테이블 (profiles, wallets, ledger, topups, market_*)
npx wrangler d1 migrations apply moment-cut --remote

# 2) 마켓 파일 전용 DB
npx wrangler d1 create moment-cut-market            # 나온 database_id를 wrangler.toml의 MARKET_DB에 넣기
npx wrangler d1 migrations apply moment-cut-market --remote

# 3) 관리자(숨김·차단·요약을 할 사람) = 내 Firebase uid (Firebase 콘솔 → Authentication → 사용자 → 사용자 UID)
npx wrangler secret put MARKET_ADMIN_UIDS            # 예: AbCdEf123…  (여러 명이면 쉼표로)

# 4) (선택) 탈퇴한 사람의 기록을 가명으로 바꿀 때 쓰는 비밀값
openssl rand -hex 16 | npx wrangler secret put LEDGER_ANON_SALT

npx wrangler deploy
```

여기까지면 **테스트 충전 버튼**(`WALLET_TEST_TOPUP = "true"`, 결제 없이 테스트 크레딧이 들어옴)으로 마켓 전체를 시험할 수 있어요.

### (선택) Stripe 테스트 결제까지 시험하기

1. <https://dashboard.stripe.com> 가입 → 왼쪽 위가 **테스트 모드**인지 확인(활성화·사업자 정보 입력 없이 테스트 모드는 바로 써요).
2. 개발자 → API 키 → **테스트 비밀 키**(`sk_test_…`)를 복사 → `npx wrangler secret put STRIPE_SECRET_KEY`
   (더 안전하게: 제한된 키 `rk_test_…`에 Checkout Sessions 쓰기, Refunds 쓰기만 허용)
3. 개발자 → 웹훅 → 엔드포인트 추가: `<워커주소>/hooks/stripe`, 이벤트 `checkout.session.completed`,
   `checkout.session.async_payment_succeeded`, `checkout.session.expired`, `charge.refunded`, `charge.dispute.created`
   → 서명 비밀(`whsec_…`) → `npx wrangler secret put STRIPE_WEBHOOK_SECRET`
4. (선택) 설정 → 결제 수단에서 한국 결제 수단(국내 카드, 카카오페이, 네이버페이 등)을 켜 보세요(아래 4 참고).
5. 앱(웹)에서 충전 → Stripe 결제창에서 테스트 카드 `4242 4242 4242 4242`, 아무 미래 날짜, CVC 아무 숫자
   ([Stripe 테스트 안내](https://docs.stripe.com/checkout/fulfillment)) → 앱으로 돌아오면 크레딧이 들어와요.

> Stripe 키가 없거나 라이브 키(`sk_live_…`)를 넣으면 서버는 웹 결제를 **거부**해요(테스트 모드에서는 라이브 키 금지).

## 4. 웹 결제: Stripe Checkout(테스트 모드)을 고른 이유

| | **Stripe Checkout (선택)** | 토스페이먼츠 |
|---|---|---|
| 앱에 외부 스크립트 | **없음** — 서버가 세션을 만들고 `checkout.stripe.com`으로 이동만 해요(이 프로젝트 규칙: CDN·외부 런타임 금지) | 결제창을 띄우려면 토스 SDK 스크립트를 불러와야 해요 |
| 테스트 | 가입 즉시 테스트 모드, 카드 등록·계약 없음 | 테스트 키는 바로 받지만, 라이브는 사업자·계약 필요 ([API 키 안내](https://www.tosspayments.com/blog/articles/54511)) |
| 서버 확인 | 서명된 웹훅 + 서버가 세션 재조회 (권장 방식 그대로: [Fulfill orders](https://docs.stripe.com/checkout/fulfillment.md?ui=full-page)) | 결제 승인 API를 서버에서 호출 |
| 한국 결제 수단 | 미국 등 지원 국가의 사업자는 한국 법인 없이 **국내 카드·카카오페이·네이버페이·삼성페이·PAYCO**, KRW 결제 가능 ([South Korean payment methods](https://docs.stripe.com/payments/countries/korea)) | 국내 결제 수단 전부, 국내 사업자에 가장 자연스러움 |
| 판매자 정산 | 한국 판매자에게 Connect 해외 지급은 지원 국가 목록에 **없음** (아래 7) | **지급대행**으로 국내 판매자 정산 가능 |

정리: **지금(테스트, 무료, 외부 스크립트 없이)** 은 Stripe Checkout이 가장 깔끔해요. 다만 Spencer가 **한국 사업자로
정식 출시**하고 **한국 판매자에게 정산**까지 하려면 토스페이먼츠(결제 + 지급대행)가 더 맞을 수 있어요. 서버의 결제 부분은
`wallet.js`의 `stripe()` / `confirmStripeOrder()` / `stripeHook()`에 모여 있어서, 나중에 토스로 바꿀 때 그 세 곳만 바꾸면
돼요(원장·환불·마켓은 그대로).

- 한국 결제 수단은 7일 이내 환불, 365일 이내 환불 요청 기간 등 한국 관행을 따르라고 Stripe도 안내해요(같은 문서 *Refunds*).

## 5. 앱(iOS·Android) 안에서는 인앱 결제만

크레딧은 앱 안의 디지털 상품이라 **Apple 인앱 결제 / Google Play 결제**로만 팔아야 해요.

- Apple 3.1.1: 앱 안 기능·콘텐츠·*앱 내 화폐*를 열려면 인앱 결제를 써야 하고, 인앱 결제로 산 크레딧은 **만료되면 안 돼요**.
  3.1.1·3.1.3: 미국 스토어를 빼면 앱 안에 다른 결제 수단으로 보내는 버튼·링크·안내를 넣으면 안 돼요.
  ([App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/))
  → 그래서 앱은 웹 충전을 **보여 주지도, 언급하지도 않아요**(`js/wallet.js`가 앱에서는 스토어 버튼만 그려요).
  3.1.3(b): 웹에서 산 크레딧을 앱에서 쓰는 건 같은 상품을 앱에서도 인앱 결제로 팔면 허용돼요.
- Apple 수수료: 기본 30%, **Small Business Program**(전년도·올해 수익 100만 달러 이하) 15%
  ([Small Business Program](https://developer.apple.com/app-store/small-business-program/)).
  한국 스토어 전용 앱은 외부 결제(StoreKit External Purchase, 토스 등 승인된 PG) 시 26% — 단 **인앱 결제와 한 앱에 같이 못 쓰고**,
  한국 스토어 전용 새 앱이어야 해요 ([한국 외부 결제 안내](https://developer.apple.com/support/storekit-external-entitlement-kr)).
- Google Play: 대부분 지역 연 100만 달러까지 15%, 넘는 부분 30% (미국·EEA·영국 등은 2026년부터 새 수수료 체계)
  ([Service fees](https://support.google.com/googleplay/android-developer/answer/112622)).
  한국 사용자에게는 Play 결제와 **함께** 대체 결제를 제공할 수 있고, 그 결제는 수수료가 4% 낮아요
  ([한국 대체 결제](https://support.google.com/googleplay/android-developer/answer/11222040)).
- 구현: RevenueCat 소모성(consumable) 상품. 상품 id = 서버 패키지 id:
  `credits_1000`, `credits_5000`, `credits_10000` (`js/config.js` `CREDITS.PACKS`). App Store Connect에서 **소모성**, Play Console에서
  **일회성 상품(소모형)** 으로 만들고 RevenueCat 오퍼링에 넣은 뒤 `CREDITS.NATIVE_PURCHASES: true`로 켜요.
  결제 후 RevenueCat 웹훅(`NON_RENEWING_PURCHASE`)이 크레딧을 넣고(스토어 거래 id로 한 번만), 웹훅이 늦으면 앱이
  `wallet-sync-store`로 RevenueCat REST(`REVENUECAT_SECRET_API_KEY`)를 다시 확인해요. 스토어 환불(`CANCELLATION` +
  `CUSTOMER_SUPPORT`)이 오면 남은 잔액에서 회수해요.

## 6. 수수료와 마진 — 꼭 확인하세요 ⚠️

판매자 몫은 **크레딧**으로 기록돼요. 그런데 크레딧 1개가 Spencer에게 남기는 돈은 어디서 충전했는지에 따라 달라요
(아래는 이해를 돕는 대략적인 예시예요. 정확한 세금·수수료 계산 방식은 세무사·각 스토어 정산 보고서로 확인해야 해요):

- 앱에서 ₩1,000 충전 → 부가세(10%)를 빼면 약 ₩909 → 스토어 수수료 15%면 약 ₩773, 30%면 약 ₩636이 남아요.
- 이 크레딧으로 1,000 크레딧 프레임이 팔리고 수수료가 30%면 판매자 몫은 **700 크레딧**이에요.
  나중에 1 크레딧 = ₩1로 정산하면, 스토어 수수료 30% 구간에서는 **₩636을 받아 ₩700을 주는 손해**가 나요.

출금을 켜기 전에 셋 중 하나를 정해야 해요: (a) 수수료율을 올리기, (b) 정산 환율을 따로 두기(예: 1 크레딧 = ₩0.6),
(c) 앱 충전 패키지를 더 비싸게(예: 1,000 크레딧 = ₩1,400) 팔기. 지금은 **출금이 꺼져 있어서 손해가 생기지 않아요.**

## 7. 판매자 정산(출금) — 지금은 꺼짐

- 서버에는 정산을 켜는 설정이 **아예 없어요.** `earned`(판매 수익)는 쌓이기만 하고, 계좌·신분증·주민번호는 받지 않아요.
- 정산을 하려면 마켓 전용 지급 서비스가 필요해요:
  - **토스페이먼츠 지급대행**: 여러 판매자가 있는 오픈마켓용. 판매자를 개인/개인사업자/법인으로 등록하고, 개인은 본인 확인 후
    주 1천만 원까지, 넘으면 KYC가 필요해요. 등록·지급 요청은 JWE로 암호화해야 하고, 별도 샌드박스가 없어 라이브 테스트 지급은
    비용이 들어요 ([지급대행 연동](https://docs.tosspayments.com/en/integration-payouts), [기본 정책](https://www.tosspayments.com/blog/articles/30365)).
  - **Stripe Connect**: 미국·영국·EEA·캐나다·싱가포르·호주 등 사이에서만 해외 지급이 돼요. **한국은 목록에 없어요**
    ([Connect cross-border payouts](https://docs.stripe.com/connect/cross-border-payouts.md)). 한국 판매자는 Global Payouts의
    수취인 국가인지 따로 확인해야 해요 ([Recipient requirements](https://docs.stripe.com/global-payouts/recipient-requirements.md)).
- 정산 때 필요한 것(확인 필요): 판매자 본인 확인, 계좌, 세금 처리(개인 판매자의 사업소득·기타소득 원천징수와 지급명세서 제출 여부),
  미성년 판매자 처리, 판매자 약관 개정과 재동의.

## 8. 법적으로 확인해야 할 것 (Spencer가 결정할 일)

### 8-1. 선불전자지급수단 (전자금융거래법) ⚠️
미리 돈을 받고 크레딧을 주면 **선불전자지급수단**에 해당할 수 있어요. 2024-09-15 시행된 개정법 기준으로, 등록 면제는
**분기말 발행잔액 30억 원 미만 *그리고* 연간 총발행액 500억 원 미만**이면서, 사용처가 **가맹점 1곳**일 때예요. 같은 업종 안이라도
사용처가 여럿이면 등록 대상이 될 수 있고, 미등록 영업은 3년 이하 징역 또는 2천만 원 이하 벌금이에요
([금융위원회 보도참고 2025-03-19](https://www.fsc.go.kr/po010104/84178)).
- 우리 구조의 쟁점: 크레딧으로 **여러 판매자(이용자)의 프레임**을 사요. Moment Cut이 유일한 판매자(가맹점)이고 판매자는
  수익을 배분받는 창작자로 볼지, 판매자 각각을 사용처로 볼지에 따라 결론이 달라질 수 있어요 → **변호사 확인 필요.**
- 보유 한도: 서버는 한 계정 잔액을 `WALLET_MAX_BALANCE`(기본 50만)로 막아요. 무기명 선불수단 한도(50만 원으로 알려짐)에 맞춘
  보수적인 값이에요 → 정확한 한도는 시행령 확인 필요.
- 관리자 요약의 `outstanding`(발행잔액)·`issuedThisYear`(총발행액)로 기준과의 거리를 늘 볼 수 있어요.
- 미사용 잔액 환급 의무, 서비스 종료 시 환불 공지도 확인 필요(약관 초안에 넣어 뒀어요).

### 8-2. 청약철회·환불 (전자상거래법)
- 크레딧 충전: 쓰지 않은 충전은 7일 안에 전액 환불할 수 있게 만들었어요(`wallet-refund`, `WALLET_REFUND_DAYS`). 앱 충전은 스토어가 환불해요.
- 프레임 구매: 디지털 콘텐츠는 제공이 시작되면 청약철회가 제한될 수 있지만, **미리보기(시험 사용)를 제공하고 그 사실을 알려야**
  해요(법 제17조). 그래서 상세 화면에 대표 이미지 + 모양별 미리보기와 "받은 뒤에는 청약철회가 제한될 수 있어요" 안내를 넣었어요.
- 기록 보존: 대금결제·재화 공급 기록 5년, 소비자 불만·분쟁 처리 기록 3년(시행령 제6조, [국가법령정보센터](https://www.law.go.kr/LSW/lsInfoP.do?lsiSeq=282793)).
  그래서 계정을 지워도 원장·충전·판매 기록은 **이름 없는 가명 ID로 바꿔** 남겨요(아래 10).

### 8-3. 그 밖에
- **통신판매중개**: 다른 이용자의 상품을 파는 장을 열면 통신판매중개자로서 고지 의무, 판매자 정보 확인·제공, 분쟁 처리 의무가
  생길 수 있어요. 사업자등록·통신판매업 신고도 필요할 수 있어요 → 확인 필요.
- **앱 심사 1.2 (이용자 콘텐츠)**: 신고, 숨기기(판매자 차단), 운영자 조치, 연락처가 필요해요 → 신고·자동 숨김·관리자 숨김/차단·
  "이 판매자 숨기기"를 넣었어요.
- **광고성 정보 수신 동의**: 동의·철회 일시를 저장해요. 정보통신망법은 2년마다 수신 동의 여부를 확인하도록 해요 → 마케팅 메일을
  보내기 시작하면 그 알림을 만들어야 해요.
- **만 14세 미만**: 개인정보 처리에 법정대리인 동의가 필요해요. 미성년자 결제는 취소될 수 있어요 → 연령 확인 방식 결정 필요.
- 개인정보처리방침·이용약관 문구 초안: `/tmp/market-patches/privacy.html.patch`, `terms.html.patch` (한국어 부분만, 영문은 아직).

## 9. 라이브로 바꾸기 전 체크리스트

1. 8장의 법률 검토(선불업, 통신판매중개, 약관·방침)와 사업자등록.
2. 6장의 마진 결정 → `MARKET_COMMISSION_BPS`, 패키지 가격(`CREDIT_PACKAGES`).
3. **테스트 데이터 지우기** (테스트 크레딧이 진짜 돈처럼 남지 않게):
   ```sql
   -- npx wrangler d1 execute moment-cut --remote --command "…"
   DELETE FROM market_sales WHERE test = 1;
   DELETE FROM ledger WHERE test = 1;
   DELETE FROM topups WHERE livemode = 0;
   UPDATE wallets SET balance = 0, earned = 0;
   ```
4. Stripe 계정 활성화(사업자 정보) → 라이브 키를 `STRIPE_SECRET_KEY`로, 라이브 웹훅의 `whsec_`를 `STRIPE_WEBHOOK_SECRET`으로.
5. `WALLET_TEST_TOPUP = "false"`, `PAYMENT_MODE = "live"` → `npx wrangler deploy`. (live에서는 테스트 충전이 자동으로 막혀요.)
6. 앱: 스토어 소모성 상품 승인 → `CREDITS.NATIVE_PURCHASES: true`.
7. 개인정보처리방침·약관 개정 공지(약관의 "테스트 운영" 문장 삭제).

## 10. 계정 삭제 때 무엇이 지워지나요

| 데이터 | 처리 |
|---|---|
| 프로필(이름·사진·연락처·생일·소개·판매자 이름) | **삭제** |
| 지갑(잔액·판매 수익) | **삭제** — 남은 크레딧은 소멸(삭제 화면에서 경고, `MC.wallet.deleteNote()`) |
| 원장, 충전 주문, 판매 기록, 라이선스 | **보관** — uid를 `del_<HMAC>` 가명으로 바꿈(5년 보존 의무) |
| 신고 | **보관** — 가명 + 내용 지움(분쟁 처리 기록 3년) |
| 좋아요, 후기 | **삭제**(별점 다시 계산) |
| 내가 올린 프레임 | 마켓에서 내림 + 파일·미리보기 삭제(이미 받은 사람 기기의 사본은 남음) |

## 11. API 요약

`POST /v1/<이름>`, `Authorization: Bearer <Firebase ID 토큰>`. 익명 세션은 둘러보기(`market-list`, `market-item`,
`wallet-packages`)만 돼요.

| 이름 | 하는 일 |
|---|---|
| `profile-get` · `profile-update` · `profile-photo`(JPEG ≤ 64 KB 본문) | 내 계정 |
| `wallet-get` · `wallet-packages` · `wallet-topup {packageId, method:'stripe'\|'test'}` · `wallet-confirm {orderId}` · `wallet-refund {orderId}` · `wallet-sync-store` | 크레딧 |
| `market-list {sort, edition, q, tag, offset}` · `market-item {id}` · `market-upload`(JSON 본문 그대로) · `market-delete` · `market-buy {id, price, idem}` · `market-download` · `market-like` · `market-review` · `market-report` · `market-sales` · `market-admin {action:'queue'\|'summary'\|'hide'\|'unhide'\|'block'\|'hide-review'}` | 마켓 |
| `GET /market/<id>/thumb.jpg` · `POST /hooks/stripe` | 공개 미리보기 · Stripe 웹훅 |

오류 코드(일부): `login_required`, `insufficient_credits`(+`need`), `price_changed`, `not_available`, `own_item`, `license_required`,
`seller_required`, `bad_frame`, `balance_limit`, `credits_used`, `refund_window`, `store_refund`, `not_configured`.

## 12. 테스트

```bash
cd server && npm test           # worker 147 + album 65 + market 119 (D1 = node:sqlite, 외부 서비스는 가짜)
node --no-warnings /tmp/market-test/run.mjs   # 실제 index.html + 모듈(jsdom) ↔ 실제 Worker
```

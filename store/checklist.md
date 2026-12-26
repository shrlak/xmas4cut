# Moment Cut 출시 체크리스트 (오너가 직접 할 일)

작성일: 2026-12-26 · 위에서부터 순서대로 하면 돼요. `[미확인]`은 공식 문서로 확인하지 못한 내용이에요. 금액은 2026-12 기준.

## 0. 먼저 정할 것
- [ ] **어디 거주자로 등록할지** (한국 / 미국). 세금 양식, 한국 준수 정보(사업자등록번호), 수익 신고가 이걸로 갈려요.
- [ ] **개인 계정**으로 갈지 (권장, D-U-N-S 불필요) / 사업자(법인)로 갈지.
- [x] 가격 (2026-12-26 결정): 베이직 ₩9,900 / $9.99 · 행사 ₩12,900 / $12.99 · 프로 ₩15,000 / $14.99 (7일, 자동 갱신 없음) · 내 프레임 1개 ₩4,900 / $4.99. 바꿀 때는 `js/config.js`의 `PRICES`와 스토어 가격을 같이 고쳐요.
- [ ] Bundle ID / 패키지 이름 확정 (제안 `io.github.shrlak.momentcut`). 올린 뒤에는 못 바꿔요.
- [ ] 지원용 이메일 하나 만들기 → `{{CONTACT_EMAIL}}`, 이름 → `{{DEVELOPER_NAME}}`.
- [ ] "Moment Cut" 상표 충돌 확인 (특허청 KIPRIS, 미국 USPTO 검색) `[권장, 법률 자문 아님]`.

## 1. 웹 페이지 마무리 (30분)
- [ ] `privacy.html`, `terms.html`, `support.html`의 `{{DEVELOPER_NAME}}`, `{{CONTACT_EMAIL}}` 바꾸기 (시행일 2027-01-01도 실제 날짜로).
- [ ] GitHub Pages에 올리고 네 주소가 열리는지 확인: https://shrlak.github.io/momentcut/privacy.html · /terms.html · /support.html · /pricing.html

## 2. Apple Developer Program 가입 — **US$99/년 (현지 통화로 청구)**
- [ ] Apple 계정에 이중 인증 켜기, 법적 성인 나이일 것.
- [ ] 개인으로 가입. 이름은 **법적 실명** (App Store 판매자로 표시돼요. 별명 넣으면 승인 지연).
- [ ] 개인 카드 본인 명의로 결제 (아니면 신분증 사본 요청).
- [ ] D-U-N-S: **개인은 필요 없음** (조직만).
- [ ] 결제 후 24시간 안에 확인 메일이 없으면 Enrollment ID로 문의.
Source: https://developer.apple.com/help/account/membership/program-enrollment/ ("annual fee is 99 USD… in local currency where available", "your personal legal name will be listed as the seller", "Your organization must have a D-U-N-S Number")

## 3. App Store Connect 계약·세금·은행 (1시간, 승인 며칠 `[미확인]`)
- [ ] Business › Agreements: **Paid Apps Agreement** 동의 (인앱 결제 필수).
- [ ] 세금 양식: 미국 세법상 미국인이면 W-9, 아니면 W-8BEN (조세조약 혜택 칸) `[개인 상황에 따라 — 세무 상담 권장]`. 한국 사업자등록번호가 있으면 Korean Tax Forms에 입력.
- [ ] 은행 계좌 등록 (해외 송금 받을 수 있는 계좌, SWIFT).
- [ ] **한국 거주 개인이면** Compliance › Korean Law: 이메일 + **사업자등록번호(BRN)** 필요 — 전자상거래법 때문에 Apple이 제품 페이지에 표시해요. Source: https://developer.apple.com/help/app-store-connect/manage-compliance-information/manage-korea-compliance-information/ (개인: Email "Yes", BRN "Yes")
  - 사업자등록은 홈택스에서 무료, 업종은 보통 응용 소프트웨어 개발·공급 / 통신판매업 신고 필요 여부는 관할 구청 확인 `[미확인, 세무사 확인 권장]`.
- [ ] **App Store Small Business Program** 가입 → 수수료 30% → **15%** (전년도·올해 수익 100만 달러 이하). Paid Apps Agreement 동의 후 신청. Source: https://developer.apple.com/app-store/small-business-program/
- [ ] Compliance › MRDP(디지털 플랫폼 보고): Moment Cut은 "personal services"가 아니므로 **아니요**. Source: https://developer.apple.com/kr/help/app-store-connect/manage-compliance-information/manage-information-for-model-reporting-rules-for-digital-platforms/
- [ ] **EU DSA 판매자(trader) 여부** 선언: 유료로 팔면 trader일 가능성이 높고, 그러면 주소·연락처가 EU 제품 페이지에 공개돼요. 원치 않으면 처음엔 EU 국가를 배포에서 빼는 방법도 있어요. Source: https://developer.apple.com/help/app-store-connect/reference/app-information/app-information/ ("If you're a trader, the DSA requires that you provide… your address and contact details")

## 4. 앱·상품 만들기 (2–3시간)
- [ ] Certificates, Identifiers & Profiles에서 Bundle ID 등록 (In-App Purchase 기능 켜기).
- [ ] App Store Connect에 앱 생성 (기본 언어 한국어, SKU `momentcut-ios-001`).
- [ ] 비갱신 구독 `pass_basic_7d`, `pass_event_7d`, `pass_pro_7d` + 소모성 `custom_frame` 만들기 (구독 그룹 없음) → 이름·설명·가격은 `store/app-store.md` 6절.
- [ ] 각 상품의 심사용 스크린샷(페이월 화면) 업로드.
- [ ] RevenueCat: 프로젝트 만들고 iOS 앱 연결 (App Store Connect의 In-App Purchase Key 업로드), 엔타이틀먼트 `basic`·`event`·`pro`(선택), `default` Offering에 상품 4개. **비갱신 7일권은 RevenueCat이 만료를 안 붙여요 → 앱(js/billing.js)이 구매일+7일로 처리해요** (이미 구현). RevenueCat 요금: 월 매출 일정 금액까지 무료 `[금액 미확인 — revenuecat.com/pricing 확인]`.
- [ ] Users and Access › Sandbox에서 샌드박스 테스터 계정 만들기.

## 5. 빌드·테스트 (네이티브 셸 담당과)
- [ ] Info.plist: 카메라 문구, 사진 추가 문구, `ITSAppUsesNonExemptEncryption = NO`. 마이크 문구 없음.
- [ ] Privacy Manifest(`PrivacyInfo.xcprivacy`) 포함.
- [ ] 최신 Xcode/SDK로 빌드 (Apple은 주기적으로 최소 SDK를 올려요 `[현재 최소 버전 미확인 — 업로드 시 경고 확인]`).
- [ ] TestFlight 내부 테스트: 카메라, 저장, QR 전송(와이파이/LTE), 듀오(두 기기), 샌드박스 구매·복원, 행사 모드 PIN, iPad 가로/세로.
- [ ] 듀오 데모 영상 녹화 → review-notes.md `{{DUO_DEMO_VIDEO_URL}}`.

## 6. 스크린샷 (반나절)
- [ ] iPhone 6.9" **1320×2868** 6장, iPhone 6.3" **1206×2622**(필수 표시라 같이), iPad 13" **2064×2752** 6장. 알파 채널 없는 PNG/JPEG, 기기당 1–10장.
- [ ] 6.5"(1284×2778)는 6.9"를 올리면 생략 가능.
- [ ] 사진 속 인물은 촬영·게시 동의를 받은 사람만.
Source: https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/

## 7. App Store 제출
- [ ] `store/app-store.md` 내용 입력: 이름·부제·프로모션 텍스트·설명·키워드·URL·카테고리(Photo & Video)·저작권.
- [ ] 연령 등급 설문(예상 4+), 앱 개인정보(구매 기록·대략적 위치, 연결 안 됨, 추적 없음), 콘텐츠 권리, 수출 규정.
- [ ] App Review 정보: 로그인 불필요 체크, 연락처, `store/review-notes.md` 붙여 넣기.
- [ ] 버전 페이지에서 **인앱 상품 3개를 같이 선택**해 제출 `[첫 IAP는 버전과 함께 심사]`.
- [ ] 심사 제출 → 결과는 보통 1–3일 `[Apple 공식 수치 미확인]`. 반려되면 Resolution Center에서 답변.

## 8. Google Play 개발자 계정 — **US$25 일회**
- [ ] 개인 계정 생성, 신분증·신용카드(본인 명의, 선불카드 불가)로 신원 확인. 정보가 틀리면 등록비 환불 안 됨.
- [ ] Play Console 앱으로 **Android 기기 접근 인증** (개인 계정 필수).
Source: https://support.google.com/googleplay/android-developer/answer/6112435?hl=en
- [ ] 결제 프로필(판매자 계정) 만들기, 은행 계좌 연결 → 인앱 상품 판매 가능.
- [ ] 한국 거주 개인이면 계정 세부정보에 **연락처 전화번호** (사업자면 주소·사업자등록번호·통신판매업 신고번호). Source: https://support.google.com/googleplay/android-developer/answer/3255733?hl=en
- [ ] (참고) Google의 Android 개발자 신원 확인 제도가 2026년부터 단계적으로 시행 중 — Play 계정 인증으로 대부분 충족 `[미확인, 콘솔 안내 따르기]`.

## 9. Google Play 앱 준비
- [ ] 앱 만들기 (기본 언어 한국어, 앱, 무료).
- [ ] AAB 빌드 (`targetSdk 36` 이상 — "Starting August 31 2026… must target Android 16 (API level 36)"). Source: https://developer.android.com/google/play/requirements/target-sdk
- [ ] **내부 테스트**에 첫 빌드 업로드 (결제 권한 포함 빌드가 있어야 상품을 만들 수 있어요 `[일반 지식]`).
- [ ] 상품: 일회성 `pass_basic_7d`, `pass_event_7d`, `pass_pro_7d`, `custom_frame` — `store/google-play.md` 5절.
- [ ] RevenueCat에 Play 앱 연결 (Google Cloud 서비스 계정 키, 권한 반영까지 최대 하루 이상 걸릴 수 있음 `[미확인]`).
- [ ] 라이선스 테스트 계정 등록 → 실제 청구 없이 구매 테스트.
- [ ] 앱 콘텐츠 선언: 개인정보처리방침 URL, 앱 액세스, 광고 없음, IARC 설문, 타겟층(13세 이상), 데이터 보안 — `store/google-play.md` 3절.
- [ ] 스토어 등록정보: 아이콘 512×512, 그래픽 이미지 1024×500, 휴대전화 스크린샷 2–8장(1080×1920 이상 4장 권장), 태블릿 4장.

## 10. Google Play 비공개 테스트 — **최소 12명, 14일 연속** (2023-11-13 이후 개인 계정)
- [ ] 테스터 15–20명 모으기 (친구·교회, 중간 이탈 대비). Google 그룹으로 묶으면 편해요.
- [ ] 비공개 테스트 트랙에 출시 → 테스터 참여 링크 공유 → **14일 동안 계속 참여** 유지.
- [ ] 테스트 중 피드백 받고 업데이트 1–2회.
- [ ] 대시보드에서 **프로덕션 액세스 신청** (테스트 소감, 앱 대상·가치, 출시 준비 내용).
Source: https://support.google.com/googleplay/android-developer/answer/14151465?hl=en ("at least 12 testers", "opted in continuously for the preceding 14 days")

## 11. Google Play 프로덕션 출시
- [ ] 승인 후 프로덕션 트랙에 출시 → 심사 (보통 며칠, 처음엔 더 걸릴 수 있음 `[미확인]`).
- [ ] 수수료 참고: 한국은 2026-12-31부터 새 체계, 자동 갱신 정기 결제 10% + 결제 수수료 5% 등. Source: https://support.google.com/googleplay/android-developer/answer/16954621?hl=en

## 12. 출시 후
- [ ] 수익 신고: 한국 거주자면 해외(Apple·Google) 수익도 종합소득세 신고 대상 `[세무 상담 권장]`.
- [ ] Metered TURN 무료 한도·PeerJS 공개 서버 안정성 점검 (사용자가 늘면 유료 플랜 또는 자체 서버 검토). TURN 계정 정보가 공개 JS에 들어 있으니 사용량 알림 설정 권장.
- [ ] 1월 말 설날(2027-02-06 `[날짜 확인]`) 전에 설날 에디션 홍보 스크린샷으로 바꾸기 (프로모션 텍스트는 심사 없이 수정 가능).

## 비용 요약
| 항목 | 금액 | 주기 |
|---|---|---|
| Apple Developer Program | US$99 (현지 통화) | 매년 |
| Google Play 등록 | US$25 | 1회 |
| RevenueCat | 초기 무료 구간 `[요금 미확인]` | 월 |
| Metered TURN | 현재 무료 계정 `[한도 미확인]` | 월 |
| 사업자등록(한국) | 무료 | 1회 |
| 수수료 | Apple 15%(Small Business) / Google 정기 결제 10%+5% 등 | 판매마다 |

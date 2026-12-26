# 다른 배포 체크리스트

작성일: 2026-12-26 · 자세한 설명과 출처는 `dist/README.md`.

## A. 웹 앱 설치 (PWA) — 계정·비용 없음
- [ ] `index.html` `<head>`에 manifest / apple-touch-icon / 공유 미리보기(OG·Twitter) 줄 넣기 (theme-color는 이미 있음)
- [ ] `index.html`의 `<script>window.MC&&window.MC._extLoaded()</script>` 바로 앞에 `<script src="js/pwa.js"></script>`
- [ ] `sw.js`, `manifest.webmanifest`, `icons/`, `og-image.png`, `robots.txt`, `sitemap.xml`을 함께 커밋·배포
- [ ] 배포 후 확인: Chrome 개발자도구 › Application › Manifest(오류 없음) · Service Workers(activated) · 오프라인 체크 후 새로고침해도 앱이 열림
- [ ] 안드로이드 Chrome / 삼성 인터넷: 홈 화면에 **⬇ 앱으로 설치** 버튼 → 설치 → 아이콘이 둥글게 잘리지 않는지
- [ ] 아이폰 Safari: 버튼 → "공유 → 홈 화면에 추가" 안내 → 추가 → 홈 화면에서 열고 카메라 권한 확인
- [ ] 카카오톡으로 링크 보내기 → 미리보기 이미지·제목 확인 / 카카오톡 안에서 열면 "Safari에서 열어 주세요" 안내(아이폰)
- [ ] **다음 배포부터**: `sw.js` 맨 위 `VERSION` 올리기 → 열려 있던 화면에 "새 버전이 있어요 · 새로고침"이 뜨는지
- [ ] 이상하면 `?nosw=1`로 열어 서비스 워커 지우기
- [ ] (선택) 실제 앱 화면 스크린샷 2~3장을 `manifest.webmanifest`의 `screenshots`에 추가 (넓은 화면 1장 `form_factor: "wide"`, 세로 1장)

## B. Microsoft Store — 0원, 본인 계정 필요
- [ ] storedeveloper.microsoft.com 에서 **개인** Microsoft 계정으로 가입 (신분증 + 셀카 인증)
- [ ] Partner Center › New product › MSIX or PWA app › "Moment Cut" 이름 예약
- [ ] Product Identity의 Package ID · Publisher ID · Publisher display name 복사
- [ ] PWABuilder에 `https://shrlak.github.io/momentcut/` (또는 자기 도메인) 넣고 Windows 패키지 생성
- [ ] `.msixbundle` + `.classic.appxbundle` 업로드, 개인정보처리방침 URL = `privacy.html`, 연령 등급 설문, 스크린샷
- [ ] 노트북 웹캠으로 설치본 카메라 테스트
- [ ] 이후 매니페스트를 바꾸면 패키지 다시 만들어 제출

## C. Samsung Galaxy Store — 본인 계정 + 상업 판매자 승인
- [ ] 개인/회사 도메인 메일로 Samsung 계정 (gmail 등 공용 메일은 상업 판매자 신청에 부적합)
- [ ] seller.samsungapps.com 가입 → 상업 판매자 신청 (PayPal, D-U-N-S 또는 사업 서류) → 승인 대기 며칠
- [ ] `mobile/`에서 Google Play용과 같은 Android 빌드(AAB 권장 — Galaxy Store가 서명 키 관리) 만들기
- [ ] Add New Application → Play 스토어에서 정보 가져오기 → 바이너리 업로드 → 지원 기기 선택
- [ ] 결제를 다시 유료로 켤 때: Galaxy Store용 결제 정책(Samsung IAP) 먼저 확인

## D. Amazon Appstore
- [ ] 건너뛰기 (Android 휴대폰용은 2025-08-20 종료, Fire 태블릿/TV만 남음)

## E. Mac
- [ ] (0원) Mac Safari › 파일 › Dock에 추가 / Chrome·Edge 설치 버튼으로 동작 확인
- [ ] (Mac App Store) iOS 빌드를 올린 뒤 App Store Connect › Pricing and Availability › iPhone and iPad Apps on Apple Silicon Mac › Make this app available
- [ ] Verify Compatibility + TestFlight로 Apple 실리콘 Mac에서 카메라·창 크기·저장·인쇄 확인

## F. 자기 도메인 (선택)
- [ ] 도메인 구매 → GitHub Pages Custom domain 입력 → DNS (서브도메인 CNAME `shrlak.github.io` / 루트 A 레코드 4개)
- [ ] 24시간 안에 Enforce HTTPS
- [ ] 주소 바꾸기: `MC.PUBLIC_URL`, canonical·og:url·og:image·twitter:image, `sitemap.xml`, `robots.txt`
- [ ] Firebase Authorized domains, Worker `WEB_RETURN_URLS`·CORS에 새 도메인 추가
- [ ] Google Search Console · 네이버 서치어드바이저에 사이트 등록 + `sitemap.xml` 제출
- [ ] Microsoft Store 패키지를 새 주소로 다시 만들기 (B를 했다면)

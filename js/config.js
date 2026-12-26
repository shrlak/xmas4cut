// Moment Cut app configuration (loaded first, before billing.js).
// RevenueCat public SDK keys are meant to ship inside the app (appl_… / goog_…). Never put a secret (sk_…) key here.
// Replace the REPLACE_ME values after creating the RevenueCat project (see mobile/README.md).
(() => {
  'use strict';
  window.MC_CONFIG = Object.freeze({
    APP_VERSION: '1.0.0',
    BUILD: 1,

    // RevenueCat → Project settings → API keys → public app-specific keys
    REVENUECAT_IOS_KEY: 'REPLACE_ME',      // starts with appl_
    REVENUECAT_ANDROID_KEY: 'REPLACE_ME',  // starts with goog_

    // RevenueCat entitlement identifiers. Only entitlements WITH an expiry (subscriptions) are trusted on the device;
    // the 7-day passes are non-renewing, so their end is worked out from the purchase date (see js/billing.js).
    ENTITLEMENTS: Object.freeze({ PRO: 'pro', EVENT: 'event', BASIC: 'basic' }),

    // Store product identifiers (must match App Store Connect / Play Console exactly).
    // Passes: iOS "Non-Renewing Subscription", Android one-time (consumable) product. custom_frame: consumable.
    PRODUCTS: Object.freeze({
      PASS_BASIC: 'pass_basic_7d',
      PASS_EVENT: 'pass_event_7d',
      PASS_PRO: 'pass_pro_7d',
      CUSTOM_FRAME: 'custom_frame',
      // legacy ids (still read, never sold): event_pass_7d = 행사, pro_monthly / pro_yearly = 프로
      EVENT_PASS: 'event_pass_7d', PRO_MONTHLY: 'pro_monthly', PRO_YEARLY: 'pro_yearly'
    }),
    LEGACY_PASSES: Object.freeze({ event_pass_7d: 'event' }),

    PASS_DAYS: 7,
    EVENT_PASS_DAYS: 7,
    // RevenueCat offering to show (null = the "current" offering set in the RevenueCat dashboard)
    OFFERING_ID: null,

    // Prices shown on the web / pricing page (the app shows the real localized store price instead).
    // KRW in won, USD in cents. Change here and in App Store Connect / Play Console together.
    PRICES: Object.freeze({
      pass_basic_7d: Object.freeze({ KRW: 9900, USD: 999 }),
      pass_event_7d: Object.freeze({ KRW: 12900, USD: 1299 }),
      pass_pro_7d: Object.freeze({ KRW: 15000, USD: 1499 }),
      custom_frame: Object.freeze({ KRW: 4900, USD: 499 })
    }),
    // Feature → the smallest pass that has it (js/billing.js MC.requirePro / MC.entitled, js/pricing.js table).
    // tiers: 'basic' < 'event' < 'pro'. Custom frames are sold one by one (custom_frame) and are not in any pass.
    FEATURES: Object.freeze({
      nomark: Object.freeze({ tier: 'basic', name: '워터마크 없음', desc: '사진과 영상에 Moment Cut 표시가 없어요' }),
      frames: Object.freeze({ tier: 'basic', name: '모든 프레임', desc: '에디션마다 모든 기본 프레임' }),
      stickers: Object.freeze({ tier: 'basic', name: '모든 스티커', desc: '에디션마다 모든 스티커' }),
      studio: Object.freeze({ tier: 'event', name: '로고·행사 이름 프레임', desc: '내 로고와 행사 이름을 넣은 프레임' }),
      event: Object.freeze({ tier: 'event', name: '행사 모드', desc: '무인 촬영, 자동 초기화, 키오스크 화면' }),
      gallery: Object.freeze({ tier: 'event', name: '손님 폰 갤러리', desc: '행사 사진을 손님이 QR로 바로 받아 가요' }),
      duo: Object.freeze({ tier: 'pro', name: '친구와 같이 찍기', desc: '서로 다른 폰 두 대로 한 프레임에 같이 찍어요' }),
      album: Object.freeze({ tier: 'pro', name: '우리 앨범·공유 앨범', desc: '사진을 모아 앨범으로 나눠요' })
    }),
    // Devices one pass may be used on (shown in the plan table).
    DEVICES: Object.freeze({ free: 1, basic: 1, event: 3, pro: 5 }),
    // Of each edition's frames and stickers, this share stays free (the first ones in the list; rounded up).
    FREE_SHARE: 0.5,

    // 'test' = on the web the buy buttons are "테스트 결제": nothing is charged, the pass / frame is granted on this
    // browser only (localStorage). There is no real web payment code at all. In the iOS/Android app purchases always
    // go through Apple / Google (RevenueCat), whatever this says.
    PAYMENT_MODE: 'test',

    // true = every paid feature is free (owner's call, 2026-12-26). false = week 1: watermark, locked frames, passes.
    ALL_FREE: false,

    // small "Moment Cut" mark on exported photos / the session video while no pass is active
    FREE_WATERMARK: true,

    // Web-only test unlock (all paid features for TEST_UNLOCK_DAYS days, stored in localStorage).
    // SHA-256 (hex) of the trimmed, upper-cased code.
    TEST_UNLOCK_SHA256: '9ab98b0b066fc9e45c62e4ee8b84f7409ab8f8b69ca80e322cda73500da90b1c',
    TEST_UNLOCK_DAYS: 7,

    // Moment Cut 크레딧 (js/wallet.js) and 프레임 마켓 (js/market.js). Everything runs in TEST MODE on the server
    // (server/wrangler.toml PAYMENT_MODE = "test"); see server/MARKET.md before changing anything here.
    CREDITS: Object.freeze({
      // In the iOS/Android app credits can ONLY be bought with Apple In-App Purchase / Google Play Billing (RevenueCat
      // consumables). false = the app shows "앱에서 충전은 준비 중이에요" instead of the store buttons. Turn on after the
      // consumable products below exist in App Store Connect / Play Console and in the RevenueCat offering.
      NATIVE_PURCHASES: false,
      // Consumable store product ids = the server's credit package ids (server/src/wallet.js DEFAULT_PACKAGES / CREDIT_PACKAGES).
      PACKS: Object.freeze([
        Object.freeze({ id: 'credits_1000', credits: 1000 }),
        Object.freeze({ id: 'credits_5000', credits: 5000 }),
        Object.freeze({ id: 'credits_10000', credits: 10000 })
      ])
    }),
    MARKET: Object.freeze({
      ENABLED: true,                  // false hides 프레임 마켓 entirely
      PRICE_STEPS: Object.freeze([0, 300, 500, 1000, 1500, 2000, 3000, 5000])   // prices offered when listing (크레딧)
    }),

    // Store pages for "구독 관리"
    MANAGE_SUBSCRIPTIONS_IOS: 'https://apps.apple.com/account/subscriptions',
    MANAGE_SUBSCRIPTIONS_ANDROID: 'https://play.google.com/store/account/subscriptions',
    ANDROID_PACKAGE: 'com.shrlak.momentcut'
  });
})();

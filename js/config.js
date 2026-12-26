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

    // RevenueCat entitlement identifiers
    ENTITLEMENTS: Object.freeze({ PRO: 'pro', EVENT: 'event' }),

    // Store product identifiers (must match App Store Connect / Play Console exactly)
    PRODUCTS: Object.freeze({
      EVENT_PASS: 'event_pass_7d',   // non-renewing (iOS: Non-Renewing Subscription, Android: one-time consumable product)
      PRO_MONTHLY: 'pro_monthly',    // auto-renewable subscription
      PRO_YEARLY: 'pro_yearly'       // auto-renewable subscription
    }),
    // Google Play subscriptions are identified as "productId:basePlanId". Base plan ids to create in Play Console:
    ANDROID_BASE_PLANS: Object.freeze({ pro_monthly: 'monthly', pro_yearly: 'yearly' }),

    EVENT_PASS_DAYS: 7,
    // RevenueCat offering to show (null = the "current" offering set in the RevenueCat dashboard)
    OFFERING_ID: null,

    // Shown on the web only (the app shows the real localized store prices)
    WEB_PRICE_HINT: Object.freeze({ event_pass_7d: '₩9,900', pro_monthly: '₩4,900 / 월', pro_yearly: '₩39,000 / 년' }),

    // true = every paid feature is free for now (owner's call, 2026-12-26). Set false to turn the paywall on.
    ALL_FREE: true,

    FREE_WATERMARK: false,

    // Web-only test unlock (all paid features for TEST_UNLOCK_DAYS days, stored in localStorage).
    // SHA-256 (hex) of the trimmed, upper-cased code.
    TEST_UNLOCK_SHA256: '9ab98b0b066fc9e45c62e4ee8b84f7409ab8f8b69ca80e322cda73500da90b1c',
    TEST_UNLOCK_DAYS: 7,

    // Store pages for "구독 관리"
    MANAGE_SUBSCRIPTIONS_IOS: 'https://apps.apple.com/account/subscriptions',
    MANAGE_SUBSCRIPTIONS_ANDROID: 'https://play.google.com/store/account/subscriptions',
    ANDROID_PACKAGE: 'com.shrlak.momentcut'
  });
})();

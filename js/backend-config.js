// Moment Cut backend configuration (Supabase + Cloudflare TURN through Supabase Edge Functions).
// Loaded before js/backend.js and js/auth.js. Only PUBLIC values go here: the Supabase project URL and the
// publishable key (sb_publishable_… or the legacy "anon" key) are meant to ship in a web page.
// NEVER put a secret key (sb_secret_…, service_role), the Cloudflare TURN API token or the RevenueCat
// webhook secret here — those live only in Supabase secrets (see supabase/README.md).
//
// While SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY are 'REPLACE_ME', the app runs without a backend:
// no login button, rooms use the old local codes, and TURN uses METERED_FALLBACK below.
(() => {
  'use strict';
  window.MC_BACKEND = Object.freeze({
    // Supabase dashboard → Project Settings → API (Data API) → Project URL
    SUPABASE_URL: 'REPLACE_ME',                 // e.g. 'https://abcdefghijklmno.supabase.co'
    // Supabase dashboard → Project Settings → API Keys → Publishable key
    SUPABASE_PUBLISHABLE_KEY: 'REPLACE_ME',     // e.g. 'sb_publishable_…'

    // Login providers shown in the 로그인 sheet, in this order. Apple must stay on iOS (App Store guideline 4.8).
    PROVIDERS: Object.freeze(['apple', 'google', 'kakao']),

    // Native (Capacitor) OAuth callback. Must match: Supabase → Authentication → URL Configuration → Redirect URLs,
    // iOS Info.plist CFBundleURLSchemes, and the Android intent filter (mobile/android/app/src/main/AndroidManifest.xml).
    NATIVE_SCHEME: 'momentcut',
    NATIVE_REDIRECT: 'momentcut://auth/callback',
    // Web callback. null = the app's own address (MC.appBase(), e.g. https://shrlak.github.io/xmas4cut/).
    WEB_REDIRECT: null,

    // Every device signs in anonymously (silently) so the server can rate-limit TURN and room requests.
    // Supabase → Authentication → Sign In / Providers → "Allow anonymous sign-ins" must be ON.
    ANONYMOUS_SIGNIN: true,

    // TEMPORARY TURN fallback, used ONLY while the backend above is not configured.
    // Set to null to turn the old Metered relay off entirely (then: STUN only until the backend is configured).
    // Once SUPABASE_URL is set this is never used, even if non-null: TURN credentials come from the server.
    METERED_FALLBACK: Object.freeze({
      username: 'c342095f20888062c1b34f73',
      credential: 'zmEik/veqsB0VlWX'
    }),

    // Client-side request timeout for Edge Function calls (ms).
    TIMEOUT_MS: 12000,

    // Verbose console logs ([backend] …) for debugging.
    DEBUG: false
  });
})();

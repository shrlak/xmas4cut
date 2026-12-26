// Entry for lib/firebase.js — a tree-shaken IIFE build of the Firebase JS SDK (app + auth only).
// Rebuild (see firebase/README.md, "SDK 다시 만들기"):
//   mkdir /tmp/fbsdk && cd /tmp/fbsdk && npm init -y && npm i firebase@13.5.1 esbuild@0.28.2
//   npx esbuild /path/to/christmas-4cut/firebase/sdk/entry.mjs --bundle --minify --format=iife \
//     --target=es2019 --legal-comments=eof --outfile=/path/to/christmas-4cut/lib/firebase.js
// Exposes window.MCFirebase. Uses initializeAuth (not getAuth) so the native app (Capacitor WKWebView) can skip the
// popup/redirect resolver, which tries to load a hidden iframe from authDomain and can hang outside a normal browser.
import { initializeApp, SDK_VERSION } from 'firebase/app';
import {
  initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, inMemoryPersistence, browserPopupRedirectResolver,
  onIdTokenChanged, onAuthStateChanged, signInAnonymously, signInWithCustomToken, signInWithCredential, linkWithCredential,
  signInWithPopup, linkWithPopup, signOut, updateProfile, getIdToken, getIdTokenResult,
  GoogleAuthProvider, OAuthProvider
} from 'firebase/auth';

window.MCFirebase = Object.freeze({
  SDK_VERSION,
  initializeApp, initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, inMemoryPersistence, browserPopupRedirectResolver,
  onIdTokenChanged, onAuthStateChanged, signInAnonymously, signInWithCustomToken, signInWithCredential, linkWithCredential,
  signInWithPopup, linkWithPopup, signOut, updateProfile, getIdToken, getIdTokenResult,
  GoogleAuthProvider, OAuthProvider
});

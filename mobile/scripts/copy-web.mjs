// Copies the static web app (one folder up) into mobile/www for Capacitor.
// Usage: npm run build   (then: npx cap sync)
import { cpSync, rmSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '..', '..');          // /…/christmas-4cut
const out = resolve(here, '..', 'www');         // /…/christmas-4cut/mobile/www

const ITEMS = ['index.html', 'lib', 'js', 'privacy.html', 'terms.html', 'support.html', 'assets', 'img', 'audio', 'fonts', 'favicon.ico', 'manifest.webmanifest'];
const REQUIRED = ['index.html', 'lib', 'js'];

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

let copied = [];
for (const item of ITEMS) {
  const from = join(src, item);
  if (!existsSync(from)) {
    if (REQUIRED.includes(item)) { console.error(`missing required ${item} in ${src}`); process.exit(1); }
    continue;
  }
  cpSync(from, join(out, item), { recursive: true, filter: (p) => !/(^|\/)\.(git|DS_Store)/.test(p) && !p.endsWith('API.md') });
  copied.push(item);
}

const idx = join(out, 'index.html');
let html = readFileSync(idx, 'utf8');

// Capacitor core JS (registerPlugin, plugin proxies). The static app has no bundler, so ship the IIFE build.
const capCore = resolve(here, '..', 'node_modules', '@capacitor', 'core', 'dist', 'capacitor.js');
if (existsSync(capCore)) {
  cpSync(capCore, join(out, 'capacitor.js'));
  if (!html.includes('src="capacitor.js"')) {
    const cfgTag = '<script src="js/config.js"></script>';
    if (html.includes(cfgTag)) html = html.replace(cfgTag, '<script src="capacitor.js"></script>\n' + cfgTag);
    else console.warn('warning: could not find js/config.js script tag; capacitor.js not injected');
  }
} else {
  console.warn('warning: node_modules/@capacitor/core missing — run npm install');
}
writeFileSync(idx, html);

// Make sure native.js is loaded inside the app even if index.html doesn't list it yet.
if (existsSync(join(out, 'js', 'native.js')) && !html.includes('js/native.js')) {
  const marker = '<script>window.MC&&window.MC._extLoaded()</script>';
  if (html.includes(marker)) {
    html = html.replace(marker, '<script src="js/native.js"></script>\n' + marker);
    writeFileSync(idx, html);
    console.log('note: injected <script src="js/native.js"> into www/index.html (add it to the real index.html too)');
  } else {
    console.warn('warning: js/native.js is not loaded by index.html');
  }
}
// Login / server features need these (js/backend.js and js/auth.js do nothing until js/backend-config.js is filled in).
for (const tag of ['lib/firebase.js', 'js/backend-config.js', 'js/backend.js', 'js/auth.js']) {
  if (!html.includes(`src="${tag}"`)) console.warn(`warning: index.html does not load ${tag} (login, Cloudflare TURN and server rooms stay off)`);
}
if (!existsSync(join(here, '..', 'node_modules', '@capacitor', 'browser')) || !existsSync(join(here, '..', 'node_modules', '@capacitor', 'app'))) {
  console.warn('warning: @capacitor/browser or @capacitor/app missing — run npm install (needed for 로그인 in the app)');
}
console.log('copied to www/:', copied.join(', '));

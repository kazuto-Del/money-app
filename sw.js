// オフラインでも開けるように、アプリのファイルをスマホに保存しておく仕組み
// アプリを更新したら VERSION の数字を上げる（古い保存分が入れ替わる）
const VERSION = 'v7';
const CACHE = `zaisan-${VERSION}`;
const FILES = [
  './',
  './index.html',
  './style.css',
  './manifest.webmanifest',
  './js/app.js',
  './js/logic.js',
  './js/db.js',
  './js/charts.js',
  './js/receipt.js',
  './js/ocr.js',
  // vendor/ の読み取り部品（約6MB）は、初めて使ったときに保存する
  './icons/icon.svg',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

// ブラウザの一時保存（GitHub Pages は最大10分）を使わず、必ず最新を取りにいく
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('zaisan-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// まずネットから取りにいき、つながらなければ保存しておいたものを使う（更新がすぐ反映される）
// cache: 'no-cache' は「変わっていないか毎回サーバーに確認する」。変わっていなければ中身は送られないので軽い
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('./index.html')))
  );
});

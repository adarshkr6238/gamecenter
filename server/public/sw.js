// Offline shell for the installed app. Pages and assets load from the network
// first, so a new deploy shows at once. The cache only answers when the network
// fails. API calls are never cached.

const CACHE = 'gc-shell-v14';

// Sites serves pages without the .html suffix, so the shell lists those paths.
const SHELL = [
  '/',
  '/style.css',
  '/ui.js',
  '/app.js',
  '/icon.png',
  '/icon-512.png',
  '/manifest.webmanifest',
  '/play/devil',
  '/play/devil.js',
  '/play/tap-duel',
  '/play/tap-duel.js',
  '/play/snake',
  '/play/snake.js',
  '/play/wormzone',
  '/play/wormzone.js',
  '/play/rift-rush',
  '/play/rift-rush.js',
  '/play/web-rivals/',
  '/play/web-rivals/app.js',
  '/play/web-rivals/index.css',
  '/play/web-rivals/rapier.es.js',
  '/play/chat.js',
  '/vendor/realtime.js',
];

// /play/snake.html and /play/snake are the same page.
const pageKey = (pathname) => pathname.replace(/\.html$/, '').replace(/\/index$/, '/') || '/';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // One missing file must not block the install.
      .then((cache) => Promise.all(SHELL.map((path) => cache.add(path).catch(() => {}))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

async function fromCache(request, url) {
  // A game link carries a query string (?room=ABC123), so match without it.
  return (
    (await caches.match(request, { ignoreSearch: true })) ||
    (await caches.match(url.pathname, { ignoreSearch: true })) ||
    (await caches.match(pageKey(url.pathname), { ignoreSearch: true })) ||
    (request.mode === 'navigate' ? await caches.match('/') : undefined)
  );
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(async () => (await fromCache(request, url)) || Response.error()),
  );
});

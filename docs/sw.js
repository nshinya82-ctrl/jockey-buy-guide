/* JRA騎手 買い条件データ図鑑 Service Worker (相対パス ./ ベース) */
const CACHE_NAME = 'jockey-buy-guide-v1.3.0';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './css/app.css',
  './js/app.js',
  './js/charts.js',
  './js/checker.js',
  './js/qrcode.js',
  './js/sync.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon.svg',
  './data/meta.json',
  './data/jockeys_index.json',
  './data/jockeys/05339.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        APP_SHELL.map((url) =>
          fetch(url, { cache: 'no-cache' })
            .then((res) => (res.ok ? cache.put(url, res) : null))
            .catch(() => null)
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // 同一オリジンのみキャッシュ（GitHub Gist API などの外部通信は素通し）
  if (url.origin !== self.location.origin) return;

  const isJson = url.pathname.endsWith('.json');

  if (isJson) {
    // Network-First + Cache Fallback (データ更新を即座に反映しつつオフラインOK)
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req).then((c) => c || new Response('{"error":"offline"}', { status: 503, headers: { 'Content-Type': 'application/json' } })))
    );
    return;
  }

  // App Shell (Stale-While-Revalidate)
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data) return;

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  if (data.type === 'PRECACHE_ALL_JOCKEYS' && Array.isArray(data.urls)) {
    const port = event.ports && event.ports[0];
    const urls = data.urls;
    let done = 0;
    let failed = 0;

    event.waitUntil(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const batchSize = 8;
        for (let i = 0; i < urls.length; i += batchSize) {
          const batch = urls.slice(i, i + batchSize);
          await Promise.all(
            batch.map(async (u) => {
              try {
                const res = await fetch(u);
                if (res.ok) {
                  await cache.put(u, res);
                } else {
                  failed++;
                }
              } catch {
                failed++;
              } finally {
                done++;
              }
            })
          );
          if (port) {
            port.postMessage({ type: 'PROGRESS', done, total: urls.length, failed });
          }
        }
        if (port) {
          port.postMessage({ type: 'DONE', done, total: urls.length, failed });
        }
      })()
    );
  }
});

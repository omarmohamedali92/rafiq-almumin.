/* رفيق المؤمن service worker.
   Precaches the app shell + adhkar + Quran metadata + adhan MP3
   + 15 alarm-tone MP3s so the app reopens offline after the first
   successful visit. The full Quran text lives in
   IndexedDB (downloaded explicitly by the user); recitation audio is
   network-only on demand. Bump CACHE_VERSION on every release. */
const CACHE_VERSION = 'zad-al-yawm-v16';

const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/app.js',
  './js/store.js',
  './js/time.js',
  './js/prayer.js',
  './js/location.js',
  './js/ui.js',
  './js/adhkar.js',
  './js/quran.js',
  './js/alarms.js',
  './js/tones.js',
  './js/views/today.js',
  './js/views/prayer.js',
  './js/views/adhkar.js',
  './js/views/quran.js',
  './js/views/more.js',
  './js/views/alarms.js',
  './vendor/adhan.umd.min.js',
  './data/adhkar.json',
  './data/quran-meta.json',
  './data/tone-sources.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './assets/adhan.mp3',
  './assets/tones/beep.mp3',
  './assets/tones/classic-clock.mp3',
  './assets/tones/clock-ringing.mp3',
  './assets/tones/doorbell-classic.mp3',
  './assets/tones/doorbell-electronic.mp3',
  './assets/tones/electronic.mp3',
  './assets/tones/mechanical-ring.mp3',
  './assets/tones/morning-birds.mp3',
  './assets/tones/old-phone.mp3',
  './assets/tones/reveille.mp3',
  './assets/tones/rooster-small.mp3',
  './assets/tones/rooster.mp3',
  './assets/tones/strong-alarm.mp3',
  './assets/tones/tower-bell.mp3',
  './assets/tones/wind-chimes.mp3',
];

self.addEventListener('install', (event) => {
  // Activate silently as soon as the new version is cached; the app never
  // shows an update prompt and the next open simply uses the new version.
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // Cross-origin (Quran text download, recitation audio): network only.
  // The Quran text is persisted by the page in IndexedDB after download.
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put('./index.html', copy));
          }
          return response;
        })
        .catch(() => caches.match('./index.html')),
    );
    return;
  }

  // Same-origin assets: cache-first, then network and populate cache
  // (this also caches assets/adhan.mp3 after its first play).
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    }),
  );
});

// Tapping a prayer/alarm notification focuses the app (or opens it).
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      return self.clients.openWindow('./');
    }),
  );
});

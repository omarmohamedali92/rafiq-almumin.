/* رفيق المؤمن service worker.
   Precaches the app shell + adhkar + Quran metadata + adhan MP3
   + 15 alarm-tone MP3s so the app reopens offline after the first
   successful visit. The full Quran text lives in
   IndexedDB (downloaded explicitly by the user); recitation audio is
   network-only on demand. Bump CACHE_VERSION on every release. */
const CACHE_VERSION = 'zad-al-yawm-v36';

const CORE_PRECACHE = [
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
  './js/counter-sound.js',
  './js/background-audio.js',
  './js/prearmed-audio.js',
  './js/adhan-guard.js',
  './js/analytics.js',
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
];
// Audio is ~2.6 MB: precaching it atomically with the shell meant one
// failed file killed offline mode and updates entirely. It lives in its
// own cache, populated best-effort and kept across app releases.
const AUDIO_CACHE = 'zad-al-yawm-audio-v1';
const AUDIO_PRECACHE = [
  './assets/adhan.mp3',
  './assets/keepalive.wav',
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
  event.waitUntil((async () => {
    const core = await caches.open(CACHE_VERSION);
    // Bypass the HTTP cache: GitHub Pages serves assets with a
    // max-age, so a plain addAll can fill the NEW cache with the
    // PREVIOUS release's files and the update never appears.
    await core.addAll(CORE_PRECACHE.map((url) => new Request(url, { cache: 'reload' })));
    const audio = await caches.open(AUDIO_CACHE);
    await Promise.allSettled(AUDIO_PRECACHE.map(async (url) => {
      if (!(await audio.match(url))) await audio.add(url);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        // Only our own old caches: Cache Storage is per-origin and
        // GitHub Pages project sites share the *.github.io origin.
        keys.filter((k) => k.startsWith('zad-al-yawm-') &&
          k !== CACHE_VERSION && k !== AUDIO_CACHE)
          .map((k) => caches.delete(k)),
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
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_VERSION);
      const cached = await cache.match('./index.html');
      try {
        // Network-first for fresh HTML, but never hang on a weak
        // connection when a cached shell exists.
        const response = await Promise.race([
          fetch(request),
          new Promise((_, reject) => setTimeout(
            () => reject(new Error('navigation timeout')), cached ? 3000 : 15000)),
        ]);
        if (!response.ok && cached) return cached;
        if (response.ok) cache.put('./index.html', response.clone());
        return response;
      } catch {
        if (cached) return cached;
        throw new Error('offline and no cached shell');
      }
    })());
    return;
  }

  // Same-origin assets: cache-first, then network and populate cache
  // (this also caches assets/adhan.mp3 after its first play).
  event.respondWith((async () => {
    // Look only in our own caches (the origin may host other PWAs).
    for (const name of [CACHE_VERSION, AUDIO_CACHE]) {
      const cached = await (await caches.open(name)).match(request);
      if (cached) return cached;
    }
    const response = await fetch(request);
    if (response.ok) {
      const copy = response.clone();
      const target = url.pathname.includes('/assets/') ? AUDIO_CACHE : CACHE_VERSION;
      caches.open(target).then((cache) => cache.put(request, copy)).catch(() => {});
    }
    return response;
  })());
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

// sw.js — service worker: makes Pitch Coach installable and work offline.
//
// Strategy:
//   • App files (HTML/CSS/JS on this site): try the network first so you always
//     get the newest version, fall back to the cached copy when offline.
//   • CDN files (Tone.js, Pitchy, piano samples): their URLs never change, so
//     serve from cache first and only hit the network if they're missing.
//
// Bump VERSION whenever app files change so old caches get cleaned up.

const VERSION = 'v2';
const APP_CACHE = `pitch-coach-app-${VERSION}`;
const CDN_CACHE = 'pitch-coach-cdn-v1';

const APP_FILES = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './js/app.js',
  './js/audio.js',
  './js/harmony.js',
  './js/keyboard.js',
  './js/metronome.js',
  './js/notes.js',
  './js/pitch.js',
  './js/storage.js',
  './js/tuner.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

// Keep in sync with PIANO_NOTES in js/audio.js.
const PIANO_BASE = 'https://tonejs.github.io/audio/salamander/';
const PIANO_FILES = [
  'A1', 'C2', 'Ds2', 'Fs2', 'A2', 'C3', 'Ds3', 'Fs3', 'A3', 'C4', 'Ds4',
  'Fs4', 'A4', 'C5', 'Ds5', 'Fs5', 'A5', 'C6', 'Ds6',
].map((n) => `${PIANO_BASE}${n}.mp3`);

const CDN_FILES = [
  'https://cdn.jsdelivr.net/npm/tone@14.7.77/build/Tone.js',
  'https://cdn.jsdelivr.net/npm/pitchy@4.1.0/+esm',
  // Pitchy's own dependency. If jsDelivr ever serves a different path, the
  // runtime cache below still picks it up the first time the tuner loads.
  'https://cdn.jsdelivr.net/npm/fft.js@4.0.4/+esm',
  ...PIANO_FILES,
];

const CDN_HOSTS = ['cdn.jsdelivr.net', 'tonejs.github.io'];

// --- Install: download everything we need to run offline -------------------
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const app = await caches.open(APP_CACHE);
      await app.addAll(APP_FILES);

      // CDN files one by one, so a single failed sample doesn't break install.
      const cdn = await caches.open(CDN_CACHE);
      await Promise.all(
        CDN_FILES.map(async (url) => {
          if (await cdn.match(url)) return;
          try {
            const res = await fetch(new Request(url, { mode: 'cors' }));
            if (res.ok) await cdn.put(url, res);
          } catch {
            /* will be fetched (and cached) later when online */
          }
        }),
      );
      await self.skipWaiting(); // activate the new version straight away
    })(),
  );
});

// --- Activate: remove caches from older versions ---------------------------
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([APP_CACHE, CDN_CACHE]);
      for (const key of await caches.keys()) {
        if (key.startsWith('pitch-coach-') && !keep.has(key)) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

// --- Fetch: answer requests from network or cache ---------------------------
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    event.respondWith(networkFirst(req));
  } else if (CDN_HOSTS.includes(url.hostname)) {
    event.respondWith(cacheFirst(req));
  }
});

// Newest version when online; cached copy when offline or the network is very slow.
async function networkFirst(req) {
  const cache = await caches.open(APP_CACHE);
  try {
    const res = await withTimeout(fetch(req), 4000);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    const cached = (await cache.match(req, { ignoreSearch: true })) ||
      (req.mode === 'navigate' ? await cache.match('./index.html') : null);
    return cached || Response.error();
  }
}

// CDN files never change at a given URL, so the cache is always good enough.
async function cacheFirst(req) {
  const cache = await caches.open(CDN_CACHE);
  const cached = await cache.match(req.url);
  if (cached) return cached;
  const res = await fetch(req);
  if (res.ok) cache.put(req.url, res.clone());
  return res;
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

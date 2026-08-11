// Minimal service worker — exists mainly to satisfy browser installability
// criteria (Chrome requires a registered SW with a fetch handler). Not
// doing offline-first caching here; that's a separate, deliberate decision
// to avoid serving stale dashboard data/logic silently.
const CACHE = 'eckpi-shell-v1';

self.addEventListener('install', (e) => {
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (e) => {
  // Network-first, no caching — pass everything straight through.
  e.respondWith(fetch(e.request));
});

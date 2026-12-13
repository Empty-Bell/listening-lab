// Minimal service worker so Chrome offers "Install app". No caching needed (offline is out of scope).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

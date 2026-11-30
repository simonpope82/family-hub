'use strict';
// Network-first for HTML, JS and CSS so an old PWA install picks up a new deploy
// instead of sitting on a blank cached shell. bump VERSION on each UI release.
const VERSION = 'family-v20261130f';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

function isPageAsset(url) {
  const u = new URL(url);
  if (u.origin !== self.location.origin) return false;
  const p = u.pathname;
  return p === '/' || p === '/login' || p === '/login.html' || p === '/sw.js'
    || /\.(html|js|css|webmanifest)$/.test(p);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch { return; }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  event.respondWith((async () => {
    try {
      const fresh = await fetch(req, { cache: 'no-store' });
      if (fresh.ok && isPageAsset(req.url)) {
        const cache = await caches.open(VERSION);
        cache.put(req, fresh.clone());
      }
      return fresh;
    } catch (err) {
      const cached = await caches.match(req);
      if (cached) return cached;
      throw err;
    }
  })());
});

// MeroTrak service worker: caches the app shell (all assets are local) so the app opens offline.
// Firestore/Auth traffic is never cached. Bump VERSION on every release.
const VERSION = 'merotrak-v3-37';
const SHELL = [
  './', 'index.html', 'manifest.json', 'icon.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'css/app.css',
  'js/app.js', 'js/alerts.js', 'js/analytics.js', 'js/auth.js', 'js/config.js', 'js/data.js', 'js/export.js', 'js/fb.js', 'js/legacy.js', 'js/orders.js', 'js/settings.js', 'js/stats.js', 'js/ui.js', 'js/users.js', 'js/supply.js', 'js/supply-stats.js', 'js/supply-calc.js', 'js/xlsx.js', 'js/xlsx-template.js',
  'vendor/bootstrap.min.css', 'vendor/bootstrap.bundle.min.js', 'vendor/bootstrap-icons.css', 'vendor/inter.css', 'vendor/chart.umd.js', 'vendor/firebase.js',
  'vendor/fonts/bootstrap-icons.woff2', 'vendor/fonts/inter-latin-400-normal.woff2', 'vendor/fonts/inter-latin-500-normal.woff2', 'vendor/fonts/inter-latin-600-normal.woff2', 'vendor/fonts/inter-latin-700-normal.woff2'
];
self.addEventListener('install', (e) => {
  self.skipWaiting();
  // Bypass the HTTP cache so a new release never fills its cache with stale files.
  e.waitUntil(caches.open(VERSION).then(c => Promise.all(SHELL.map(u => fetch(new Request(u, { cache: 'reload' })).then(r => { if (!r.ok) throw new Error('Cannot cache ' + u); return c.put(u, r); })))));
});
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const req = e.request; const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return; // only same-origin app files
  // Network first so updates arrive quickly; on a slow or missing connection (4 s) fall back to the cache.
  e.respondWith((async () => {
    try {
      const res = await Promise.race([fetch(req), new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 4000))]);
      if (res && res.status === 200) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
      return res;
    } catch (err) {
      const hit = await caches.match(req, { ignoreSearch: true }); if (hit) return hit;
      if (req.mode === 'navigate') { const page = await caches.match('index.html'); if (page) return page; }
      return Response.error();
    }
  })());
});

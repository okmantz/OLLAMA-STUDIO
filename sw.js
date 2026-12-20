/* Network-first service worker: always fresh when online, works offline from cache. */
const CACHE = 'ollama-studio-v1';
const SHELL = ['./', 'index.html', 'css/app.css', 'js/libs.js', 'js/store.js', 'js/md.js', 'js/builders.js', 'js/verify.js', 'js/tools.js', 'js/ollama.js', 'js/agent.js', 'js/viewer.js', 'js/app.js', 'manifest.webmanifest', 'icons/icon.svg'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {})); self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  const cdn = /(^|\.)(jsdelivr\.net|unpkg\.com|gstatic\.com|googleapis\.com)$/.test(u.hostname);
  if (u.origin !== location.origin && !cdn) return; // never touch Ollama / image-backend requests
  e.respondWith(fetch(r).then((res) => { if (res.ok) { const c = res.clone(); caches.open(CACHE).then((ch) => ch.put(r, c)); } return res; }).catch(() => caches.match(r)));
});

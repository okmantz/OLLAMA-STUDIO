/* Ollama Studio service worker.
   - Same-origin files: network-first with forced revalidation (so a new deploy is never served half-stale),
     falling back to the cache when offline.
   - CDN libraries / fonts (version-pinned URLs): cache-first, including opaque <script> responses,
     so the app works offline after first use.
   - Ollama / image-backend requests are never touched. */
const CACHE = 'ollama-studio-v3.0.0';
const SHELL = ['./', 'index.html', 'css/app.css', 'js/libs.js', 'js/store.js', 'js/data.js', 'js/md.js', 'js/builders.js', 'js/verify.js', 'js/tools.js', 'js/tools2.js', 'js/research.js', 'js/pipeline.js', 'js/ollama.js', 'js/agent.js', 'js/subagent.js', 'js/setup.js', 'js/viewer.js', 'js/app.js', 'manifest.webmanifest', 'icons/icon.svg'];
const CDN_HOST = /(^|\.)(jsdelivr\.net|unpkg\.com|gstatic\.com|googleapis\.com)$/;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' }))))));
  self.skipWaiting();
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  const cdn = CDN_HOST.test(u.hostname);
  if (u.origin !== location.origin && !cdn) return;
  if (cdn) {
    e.respondWith(caches.match(r).then((hit) => hit || fetch(r).then((res) => {
      if (res && (res.ok || res.type === 'opaque')) { const c = res.clone(); caches.open(CACHE).then((ch) => ch.put(r, c)).catch(() => {}); }
      return res;
    })));
    return;
  }
  e.respondWith(
    fetch(r, { cache: 'no-cache' })
      .then((res) => { if (res && res.ok) { const c = res.clone(); caches.open(CACHE).then((ch) => ch.put(r, c)).catch(() => {}); } return res; })
      .catch(() => caches.match(r).then((hit) => hit || (r.mode === 'navigate' ? caches.match('index.html') : undefined) || Response.error()))
  );
});

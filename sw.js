// App files only. Boards, papers and keys are never stored here.
const C = 'lycan-v9';
const F = ['./', 'index.html', 'app.css', 'manifest.json', 'icon.svg', 'icon-512.png', 'js/main.js', 'js/ai.js', 'js/lesson.js', 'js/board.js', 'js/ink.js', 'js/store.js', 'js/drive.js', 'js/snapshot.js', 'js/snapshot-core.js', 'js/encode-worker.js',
  'fonts/caveat-latin-500-normal.woff2', 'fonts/caveat-latin-700-normal.woff2', 'fonts/inter-latin-400-normal.woff2', 'fonts/inter-latin-600-normal.woff2'];
const LATER = ['jspdf.umd.min.js', 'pdf.min.js', 'pdf.worker.min.js']; // big, only needed for PDFs
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(F.map(u => new Request(u, { cache: 'reload' }))))); self.skipWaiting(); });
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('lycan-v') && k !== C) await caches.delete(k); // old copies of the app itself
  await self.clients.claim();
})()));
self.addEventListener('message', e => { if (e.data === 'later') e.waitUntil(caches.open(C).then(async c => { for (const u of LATER) if (!(await c.match(u))) await c.add(u).catch(() => {}); })); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(C), hit = await c.match(e.request, { ignoreSearch: true });
    if (hit && LATER.some(f => u.pathname.endsWith('/' + f))) return hit;
    const net = fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; });
    if (!hit) return net;
    return Promise.race([net.catch(() => hit), new Promise(r => setTimeout(() => r(hit), 2500))]).then(r => r.ok ? r : hit); // newest when online, saved copy when slow or offline
  })());
});

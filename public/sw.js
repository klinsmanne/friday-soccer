// Service worker: shows push notifications, and lets the app open when the signal is bad.
// Pages and scripts always come from the network when it answers, so a new version shows up at once.
// The saved copy is only for when the network fails. Nothing under /api is ever saved.
const CACHE = 'app-v1';
const SHELL = ['/', '/app.js', '/styles.css', '/icons/icon-192.png', '/fonts/inter.woff2',
  '/fonts/barlow-condensed-600.woff2', '/fonts/barlow-condensed-700.woff2', '/fonts/barlow-condensed-800.woff2'];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}));
});
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const key = url.pathname;
  if (!SHELL.includes(key)) return;
  const cache = caches.open(CACHE), saved = cache.then((c) => c.match(key)).catch(() => undefined);
  const fresh = async () => {
    const r = await fetch(e.request);
    if (r.ok && !r.redirected) { const copy = r.clone(); e.waitUntil(cache.then((c) => c.put(key, copy)).catch(() => {})); }
    return r;
  };
  e.respondWith((async () => {
    const old = await saved;
    if (old && key.startsWith('/fonts/')) return old;
    try {
      const r = await fresh();
      return old && r.status >= 500 ? old : r;
    } catch (err) { if (old) return old; throw err; }
  })());
});

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let msg = { title: 'Midwest FC', body: 'Open the app for the latest update.' };
    try {
      const sub = await self.registration.pushManager.getSubscription();
      const res = await fetch('/api/latest', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: sub && sub.endpoint }),
      });
      if (res.ok) msg = await res.json();
    } catch {}
    await self.registration.showNotification(msg.title, {
      body: msg.body, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url: '/' },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) { if ('focus' in c) { c.navigate('/'); return c.focus(); } }
    return self.clients.openWindow('/');
  })());
});

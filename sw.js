// Service worker: (1) caches the app shell so launch is instant and works offline, (2) web push wake-ups (text comes from the push Worker).
// Caching rules: same-origin GET only; never the data/media/recap workers (different origins); update checks (?vcheck=) and update reloads (?v=) always go to the network first.
const SHELL = 'gfe-shell-v1';
const PRECACHE = ['./', 'index.html', 'assets/tailwind.css', 'site.webmanifest'];
const PUSH_URL = 'https://gf-elite-push.gfelite.workers.dev';
const enc = new TextEncoder();
async function hashOf(s) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return btoa(String.fromCharCode(...new Uint8Array(d))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '').slice(0, 32);
}
self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(SHELL).then((c) => Promise.all(PRECACHE.map((u) => c.add(u).catch(() => {})))));
});
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  const keys = await caches.keys();
  await Promise.all(keys.filter((k) => k.startsWith('gfe-shell-') && k !== SHELL).map((k) => caches.delete(k)));
  await self.clients.claim();
})()));
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const base = new URL('./', self.registration.scope).pathname;
  const isApp = req.mode === 'navigate' && (url.pathname === base || url.pathname === base + 'index.html');
  const isAsset = /\/assets\/|\/clayfaces\/|hairline-icons\.js$|site\.webmanifest$|favicon\.ico$/.test(url.pathname);
  if (!isApp && !isAsset) return;
  const fresh = url.searchParams.has('vcheck') || url.searchParams.has('v');
  e.respondWith((async () => {
    const cache = await caches.open(SHELL);
    const key = isApp ? new Request(base + 'index.html') : req;
    const cached = await cache.match(key);
    const net = fetch(isApp ? new Request(base + 'index.html' + (fresh ? url.search : ''), { cache: fresh ? 'no-store' : 'default' }) : req)
      .then((res) => { if (res && res.ok && !url.searchParams.has('vcheck')) cache.put(key, res.clone()); return res; });
    if (fresh || !cached) { try { return await net; } catch (err) { if (cached) return cached; throw err; } }
    net.catch(() => {}); // stale-while-revalidate: serve the saved copy now, refresh it for next time
    return cached;
  })());
});
self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let m = { title: 'Gina Fuchs Elite', body: 'You have a new update.', url: '' };
    try {
      const sub = await self.registration.pushManager.getSubscription();
      if (sub) { const r = await fetch(PUSH_URL + '/msg?h=' + await hashOf(sub.endpoint)); if (r.ok) m = Object.assign(m, await r.json()); }
    } catch (_) {}
    // iPhone requires a visible notification for every push
    await self.registration.showNotification(m.title || 'Gina Fuchs Elite', { body: m.body || '', tag: m.tag || undefined, icon: 'assets/icons/icon-192.png', data: { url: m.url || '' } });
  })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = new URL(e.notification.data && e.notification.data.url || './', self.registration.scope).href;
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) { if (c.url.startsWith(self.registration.scope) && 'focus' in c) return c.focus(); }
    return self.clients.openWindow(target);
  })());
});

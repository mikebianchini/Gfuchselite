// Service worker for web push only (no caching). Each push is a wake-up; the text comes from the push Worker.
const PUSH_URL = 'https://gf-elite-push.gfelite.workers.dev';
const enc = new TextEncoder();
async function hashOf(s) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return btoa(String.fromCharCode(...new Uint8Array(d))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '').slice(0, 32);
}
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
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

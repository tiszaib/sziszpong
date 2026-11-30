// SZISZpong · Service worker: csak az értesítéseket fogadja.
// Semmit nem tárol el (nincs offline gyorsítótár), így egy frissítés után sem ragad be a régi app.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { m = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(m.title || 'SZISZpong', {
    body: m.body || '',
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    tag: m.tag || undefined,
    renotify: !!m.tag,
    lang: 'hu',
    data: { url: m.url || '#/' },
  }));
});

// Koppintásra: ha az app nyitva van, oda ugrik; különben megnyitja a megfelelő helyen
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = new URL(self.registration.scope);
  target.hash = (e.notification.data && e.notification.data.url || '#/').replace(/^[^#]*/, '');
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find((c) => c.url.startsWith(self.registration.scope));
    if (w) {
      await w.focus();
      try { await w.navigate(target.href); } catch { w.postMessage({ type: 'nav', hash: target.hash }); }
      return;
    }
    await self.clients.openWindow(target.href);
  })());
});

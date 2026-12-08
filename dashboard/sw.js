// Service worker: shows lock-screen notifications sent by the home computer and opens the
// right screen when one is tapped. Nothing else (no offline caching of camera data).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Home Security', {
    body: d.body || '', tag: d.tag || undefined, renotify: !!d.tag,
    icon: '/icon-192.png', badge: '/icon-192.png', data: { url: d.url || '/' },
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    // The app is already open (often in the background): tell it what to open, then bring it
    // forward. iPhone web apps can't be navigated from here, so the page does it itself.
    for (const c of list) if (c.url.startsWith(self.location.origin)) { c.postMessage({ open: url }); return c.focus().catch(() => self.clients.openWindow(url)); }
    return self.clients.openWindow(url);
  }));
});

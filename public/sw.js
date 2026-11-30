// Service worker: caches the app shell so it opens instantly and offline. API calls always go to the network.
const CACHE = 'coldstart-v15';
const SHELL = ['/', '/index.html', '/styles.css', '/app.js', '/tz.js', '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png', '/fonts/inter-tight-latin-wght-normal.woff2', '/fonts/outfit-latin-wght-normal.woff2', '/fonts/jetbrains-mono-latin-wght-normal.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/') || url.origin !== location.origin && !/fonts/.test(url.pathname)) return;
  // Stale-while-revalidate for the shell and fonts.
  e.respondWith(caches.open(CACHE).then(async (cache) => {
    const hit = await cache.match(e.request, { ignoreSearch: url.origin === location.origin });
    const net = fetch(e.request).then((res) => {
      if (res.ok && (url.origin === location.origin || url.host.endsWith('gstatic.com') || url.host.endsWith('googleapis.com'))) cache.put(e.request, res.clone());
      return res;
    }).catch(() => hit || caches.match('/index.html'));
    return hit || net;
  }));
});

// ---------- push notifications ----------
// iPhone (installed app, iOS 16.4+) and other browsers. The tone is the device's notification sound.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Cold Start', body: e.data?.text() || '' }; }
  const show = self.registration.showNotification(d.title || 'Cold Start', {
    body: d.body || '',
    tag: d.tag || undefined,
    renotify: Boolean(d.tag),
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: d.url || '/#today' },
  });
  // Red number on the app icon: unread replies.
  const badge = typeof d.badge === 'number' && self.navigator.setAppBadge
    ? (d.badge > 0 ? self.navigator.setAppBadge(d.badge) : self.navigator.clearAppBadge()).catch(() => {})
    : Promise.resolve();
  e.waitUntil(Promise.all([show, badge]));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/#today', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
    const win = wins.find((w) => w.url.startsWith(self.location.origin));
    if (win) { win.navigate(url).catch(() => {}); return win.focus(); }
    return self.clients.openWindow(url);
  }));
});

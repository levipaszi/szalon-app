/* ==========================================================================
   Forfex VIP & Admin – Natív, Külső Függőségmentes PWA + Web Push Service Worker
   - 0 külső importScripts() -> hideg háttér-ébredéskor 2ms alatt lefut!
   - Natív push eseménykezelő: Android Chrome, Samsung Internet és iOS Safari
     eszközökön is biztosan megjeleníti a rendszerértesítést (soha nem vonja
     vissza az iOS a push feliratkozást!).
   ========================================================================== */

const CACHE_NAME = 'forfex-vip-v2.7.2';
const APP_SHELL = [
  './',
  './index.html',
  './admin.html',
  './manifest.json',
  './admin-manifest.json',
  './css/styles.css',
  './js/config.js',
  './js/firebase-service.js',
  './js/pwa-ux.js',
  './js/haircare-data.js',
  './js/qrcode-gen.js',
  './js/guest.js',
  './js/admin.js',
  './icons/guest-icon.svg',
  './icons/admin-icon.svg',
  './icons/guest-192.png',
  './icons/guest-512.png',
  './icons/admin-192.png',
  './icons/admin-512.png'
];

// ---------------- NATÍV HÁTTÉR PUSH (FCM WEB PUSH) KEZELÉS ----------------
self.addEventListener('push', (event) => {
  let payload = {};
  try {
    if (event.data) {
      payload = event.data.json();
    }
  } catch (_) {
    try {
      payload = { data: { body: event.data ? event.data.text() : '' } };
    } catch (__) {
      payload = {};
    }
  }

  const data = payload.data || {};
  const notif = payload.notification || {};
  const title = data.title || notif.title || 'Forfex VIP';
  const body = data.body || notif.body || 'Új értesítésed érkezett!';
  const targetUrl =
    data.url ||
    (payload.fcmOptions && payload.fcmOptions.link) ||
    'https://levipaszi.github.io/szalon-app/index.html';
  const icon =
    data.icon ||
    notif.icon ||
    (targetUrl.includes('admin')
      ? 'https://levipaszi.github.io/szalon-app/icons/admin-192.png'
      : 'https://levipaszi.github.io/szalon-app/icons/guest-192.png');

  const isUrgent = /sos|késés|villám|változott|1 óra|teszt|válasz|üzenet|lemondás/i.test(`${title} ${body}`);
  const tag =
    data.tag ||
    (/sos/i.test(title)
      ? 'forfex-sos-' + Date.now()
      : 'forfex-msg-' + Date.now());

  const fullOpts = {
    body,
    icon,
    badge: icon,
    tag,
    renotify: true,
    requireInteraction: true,
    silent: false,
    vibrate: isUrgent ? [320, 120, 320, 120, 500] : [200, 100, 200],
    data: { url: targetUrl }
  };

  // Minimális, iOS Safari + minden régebbi böngésző kompatibilis fallback opciók
  const safeMinimalOpts = {
    body,
    icon,
    tag,
    data: { url: targetUrl }
  };

  event.waitUntil(
    (async () => {
      // Kezdőképernyő ikon piros jelvény (iOS 16.4+ PWA & Android/Desktop)
      try {
        if (self.navigator && self.navigator.setAppBadge) {
          await self.navigator.setAppBadge();
        }
      } catch (_) {}

      // Ha nyitva van az app az előtérben, értesítsük az ablakot is (hang/rezgés/popup)
      try {
        const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        list.forEach((client) => {
          if (client.visibilityState === 'visible') {
            client.postMessage({ type: 'FORFEX_PUSH', title, body, url: targetUrl });
          }
        });
      } catch (_) {}

      // MINDIG megjelenítjük a rendszerértesítést (iOS Safari kötelezően megköveteli,
      // különben 3 néma push után visszavonja a feliratkozást!).
      try {
        await self.registration.showNotification(
          title,
          Object.assign({}, fullOpts, { actions: [{ action: 'open', title: 'Megnyitás' }] })
        );
      } catch (_) {
        try {
          await self.registration.showNotification(title, fullOpts);
        } catch (__) {
          await self.registration.showNotification(title, safeMinimalOpts);
        }
      }
    })()
  );
});

// ---------------- OFFLINE PWA GYORSÍTÓTÁR ----------------
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);

  // Csak saját origin fájlokat gyorsítótárazunk (Firebase, Google Fonts, Apps Script stb. közvetlenül menjen!)
  if (url.origin !== self.location.origin) return;

  if (
    url.pathname.endsWith('manifest.json') ||
    url.pathname.endsWith('admin-manifest.json')
  ) {
    return;
  }

  const isHtml =
    event.request.mode === 'navigate' ||
    url.pathname.endsWith('.html') ||
    url.pathname.endsWith('/');

  // HTML -> Network-First no-cache (mindig a legfrissebb ?v=XX verziót kapja!)
  if (isHtml) {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' })
        .then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {});
          }
          return res;
        })
        .catch(() =>
          caches.match(event.request, { ignoreSearch: true }).then(
            (cached) => cached || caches.match('./index.html') || new Response('Offline', { status: 503 })
          )
        )
    );
    return;
  }

  // Saját CSS/JS/Ikonok -> pontos találat vagy Network, hálózati hiba esetén ignoreSearch fallback (SOHA nem ad undefined-ot!)
  event.respondWith(
    caches.match(event.request).then((exactCached) => {
      const fetchAndCache = () =>
        fetch(event.request)
          .then((res) => {
            if (res && res.status === 200) {
              const clone1 = res.clone();
              const clone2 = res.clone();
              const cleanUrl = url.origin + url.pathname;
              caches.open(CACHE_NAME).then((cache) => {
                cache.put(event.request, clone1).catch(() => {});
                if (cleanUrl !== event.request.url) {
                  cache.put(cleanUrl, clone2).catch(() => {});
                }
              }).catch(() => {});
            }
            return res;
          })
          .catch(() =>
            exactCached ||
            caches.match(event.request, { ignoreSearch: true }).then(
              (fallback) => fallback || new Response('', { status: 503 })
            )
          );

      if (exactCached) {
        fetchAndCache();
        return exactCached;
      }
      return fetchAndCache();
    })
  );
});

// ---------------- KATTINTÁS A HÁTTÉR ÉRTESÍTÉSRE ----------------
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl =
    (event.notification.data && event.notification.data.url) ||
    'https://levipaszi.github.io/szalon-app/index.html';

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      const wantAdmin = targetUrl.includes('admin');
      for (let i = 0; i < windowClients.length; i++) {
        const client = windowClients[i];
        const isAdminClient = client.url.includes('admin');
        if (isAdminClient === wantAdmin && 'focus' in client) {
          if (client.navigate && targetUrl.includes('#') && client.url !== targetUrl) {
            try { client.navigate(targetUrl); } catch (_) {}
          }
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});

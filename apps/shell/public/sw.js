/* Browser Web Push receiver. Payloads contain only a bounded title/body and a same-origin path. */
// Only a path on this site is ever opened.
const safePath = (value) => typeof value === "string" && /^\/(?![\/\\])[A-Za-z0-9_\-.~%\/]{0,300}$/.test(value) ? value : "/notifications";

self.addEventListener("push", (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch { payload = {}; }
  const title = typeof payload.title === "string" ? payload.title.slice(0, 120) : "Naelao notification";
  const body = typeof payload.body === "string" ? payload.body.slice(0, 500) : "You have an update.";
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: "/icons/icon-192.png",
    badge: "/icons/badge-96.png",
    data: { path: safePath(payload.url) },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = new URL(safePath(event.notification.data?.path), self.location.origin).href;
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of clients) {
      if (new URL(client.url).origin === self.location.origin) {
        // A window this worker does not control cannot be navigated; a new one opens instead.
        try { await client.focus(); await client.navigate(target); return; } catch { break; }
      }
    }
    await self.clients.openWindow(target);
  })());
});

// D22.W12 / D22.M6.3: offline shell. Only the offline page, its script and the icons are precached. Navigations fall back
// to the offline page when the network is down; it shows the chats the app itself saved on this device. API responses and
// build assets are never cached here: API data is per-user and per-Space, so a shared cache could leak it across sessions.
const OFFLINE_CACHE = "naelao-offline-v2";
const OFFLINE_ASSETS = ["/offline.html", "/offline.js", "/icons/icon.svg", "/icons/icon-192.png", "/icons/badge-96.png", "/manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(OFFLINE_CACHE).then((cache) => cache.addAll(OFFLINE_ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key !== OFFLINE_CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/_next/")) return;
  const asset = OFFLINE_ASSETS.includes(url.pathname) ? url.pathname : null;
  if (!asset && request.mode !== "navigate") return;
  event.respondWith(fetch(request).catch(() => caches.match(asset ?? "/offline.html", { cacheName: OFFLINE_CACHE })));
});

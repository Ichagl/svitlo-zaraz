// Офлайн-копія сторінок і пуш-сповіщення.
// Спершу мережа, копія лише коли мережі немає або вона мовчить: так оновлення сайту видно одразу.
const CACHE = "svitlo-v1";
const SHELL = [
  "/",
  "/zaryad",
  "/privacy",
  "/app.js",
  "/zaryad.js",
  "/manifest.webmanifest",
  "/icon-192.png",
  "/fonts/manrope-cyrillic-wght-normal.woff2",
  "/fonts/manrope-latin-wght-normal.woff2",
];
const WAIT_MS = 4000;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return; // дані Supabase кешує сама сторінка
  const key = url.pathname;
  const net = fetch(e.request).then(async (r) => {
    if (r.ok && !r.redirected && SHELL.includes(key)) {
      const copy = r.clone();
      await caches.open(CACHE).then((c) => c.put(key, copy));
    }
    return r;
  });
  e.waitUntil(net.catch(() => {}));
  e.respondWith(
    (async () => {
      const saved = await caches.match(key);
      if (!saved) return net;
      const slow = new Promise((ok) => setTimeout(() => ok(saved), WAIT_MS));
      return Promise.race([net.catch(() => saved), slow]);
    })(),
  );
});

self.addEventListener("push", (e) => {
  let d = {};
  try {
    d = e.data ? e.data.json() : {};
  } catch (_) {
    d = { body: e.data ? e.data.text() : "" };
  }
  e.waitUntil(
    self.registration.showNotification(d.title || "Світло зараз", {
      body: d.body || "",
      tag: d.tag || "svitlo",
      renotify: true,
      icon: "/icon-192.png",
      badge: "/badge-96.png",
      data: { url: d.url || "/" },
    }),
  );
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const c of open) if ("focus" in c) return c.focus();
      return self.clients.openWindow(e.notification.data?.url || "/");
    })(),
  );
});

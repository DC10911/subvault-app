// App-shell cache only. GitHub API calls are cross-origin and never touched or cached here.
const CACHE = "subvault-v4.0.1";
const RECEIPTS = "subvault-push-receipts"; // proof that a test alert really reached this device
const SHELL = ["./", "index.html", "style.css", "app.js", "ui.js", "watch.js", "vault.js", "gh.js", "gl.js", "engine.js", "merchants.js", "insights.js", "sealedbox.js",
  "vendor/nacl-fast.min.js", "vendor/blake2b.js", "fonts/plex-hebrew-400.woff2", "fonts/plex-hebrew-600.woff2", "fonts/plex-latin-400.woff2", "fonts/plex-latin-600.woff2", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) =>
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE && k !== RECEIPTS).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  // network-first so updates arrive immediately; cache is the offline fallback
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match("index.html"))));
});

// Alerts sent by the user's own sync job. The text arrives encrypted for this device only.
self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data.json(); } catch {}
  e.waitUntil((async () => {
    await self.registration.showNotification(m.title || "Subvault", { body: m.body || "", tag: m.tag || "bank", renotify: true, lang: "he", dir: "rtl", icon: "icons/icon-192.png", badge: "icons/icon-192.png" });
    if (m.test) await (await caches.open(RECEIPTS)).put("receipt", new Response(JSON.stringify({ test: m.test, at: new Date().toISOString() })));
    for (const c of await self.clients.matchAll({ type: "window" })) c.postMessage({ type: "push", test: m.test || null });
  })());
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then((cs) => (cs[0] ? cs[0].focus() : self.clients.openWindow("./"))));
});

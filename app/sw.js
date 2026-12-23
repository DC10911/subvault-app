// App-shell cache only. GitHub API calls are cross-origin and never touched or cached here.
const CACHE = "subvault-v5.0.0";
const SHARED = "subvault-shared"; // one shared statement, encrypted, until the app reads it
const RECEIPTS = "subvault-push-receipts"; // proof that a test alert really reached this device
const SHELL = ["./", "index.html", "style.css", "app.js", "connect.js", "statement.js", "demo.js", "ui.js", "watch.js", "vault.js", "gh.js", "gl.js", "engine.js", "merchants.js", "insights.js", "sealedbox.js",
  "vendor/nacl-fast.min.js", "vendor/blake2b.js", "fonts/rubik-hebrew.woff2", "fonts/rubik-latin.woff2", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) =>
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE && k !== RECEIPTS && k !== SHARED).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method === "POST" && u.origin === location.origin && u.pathname.endsWith("/share")) return e.respondWith(receive(e.request));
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

// "Share" of a statement file from another app (Android). It is encrypted at once with a one-time key that is
// never stored: the key goes only to the page that opens now. Nothing is uploaded.
async function receive(req) {
  const home = new URL("./", self.registration.scope).href;
  // Android's own share has no referrer; a form on another site normally does. The preview also says where the file came from.
  if (req.referrer && !req.referrer.startsWith("about:") && new URL(req.referrer).origin !== location.origin) return Response.redirect(home, 303);
  if (Number(req.headers.get("content-length")) > 11e6) return Response.redirect(home, 303);
  try {
    const file = (await req.formData()).get("statement");
    if (!file?.size || file.size > 10e6) return Response.redirect(home, 303);
    const raw = crypto.getRandomValues(new Uint8Array(32)), iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, await file.arrayBuffer());
    await (await caches.open(SHARED)).put("file", new Response(new Blob([iv, ct])));
    return Response.redirect(home + "#share=" + btoa(String.fromCharCode(...raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""), 303);
  } catch {
    return Response.redirect(home, 303);
  }
}

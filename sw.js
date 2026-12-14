/* IQ Battle service worker — push notification + cache aset statis.
   Strategi (2026-12-14, pangkas loading):
   - index.html / navigasi: SELALU fresh dari jaringan (cache:"no-store"),
     tidak pernah disimpan — deploy baru langsung kelihatan.
   - assets/* (gambar, font, musik, voice, video): stale-while-revalidate.
     Sajian dari cache dulu (instan), jaringan memperbarui cache di latar;
     aset berubah dengan nama sama tampil paling lambat kunjungan berikutnya,
     aset berversi (?v=) langsung file baru.
   - Selain itu (API Firebase/Apps Script/push worker, request non-GET,
     request Range video): tidak di-intercept sama sekali.
   Handler push + notificationclick TIDAK diubah dari versi push-only. */
var CACHE_NAME = "iq-battle-assets-v1";
/* Aset inti yang sudah diunduh halaman saat loading: di-precache supaya
   kunjungan kedua langsung instan walau SW baru aktif di tengah muatan
   pertama. Gagal satu-satu ditoleransi (allSettled) — precache tidak
   boleh menggagalkan install / push. Musik tidak di-precache (besar,
   ter-cache runtime saat benar-benar diputar). */
var PRECACHE = [
  "assets/bg-beranda.webp?v=20261214-1",
  "assets/bg-battle.webp?v=20261214-1",
  "assets/hero-julientius.webp?v=20261214-1",
  "assets/wajah-loading-1.webp?v=20261214-1",
  "assets/wajah-loading-2.webp?v=20261214-1",
  "assets/wajah-loading-3.webp?v=20261214-1",
  "assets/wajah-loading-4.webp?v=20261214-1",
  "assets/fonts/bangers-latin.woff2?v=20261214-1",
  "assets/fonts/bangers-latin-ext.woff2?v=20261214-1",
  "assets/fonts/comic-neue-400.woff2?v=20261214-1",
  "assets/fonts/comic-neue-700.woff2?v=20261214-1",
  "assets/fonts/patrick-hand-latin.woff2?v=20261214-1",
  "assets/fonts/patrick-hand-latin-ext.woff2?v=20261214-1",
  "assets/bg-natal.webp",
  "assets/hero-kenzo-natal.webp"
];
self.addEventListener("install", function (event) {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return Promise.allSettled(PRECACHE.map(function (url) {
        return cache.add(url);
      }));
    }).catch(function () {})
  );
});
self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (names) {
      return Promise.all(names.map(function (name) {
        if (name.indexOf("iq-battle-assets-") === 0 && name !== CACHE_NAME)
          return caches.delete(name);
      }));
    }).catch(function () {}).then(function () {
      return self.clients.claim();
    })
  );
});
self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method !== "GET") return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  /* Navigasi + dokumen: selalu jaringan segar, tidak di-cache. */
  if (req.mode === "navigate" || url.pathname.endsWith("/") ||
      url.pathname.endsWith(".html") || url.pathname.endsWith("/sw.js")) {
    event.respondWith(fetch(req, { cache: "no-store" }));
    return;
  }
  /* Hanya aset statis yang di-cache. Range (video) dibiarkan ke jaringan
     supaya seek/streaming tidak rusak oleh respons cache utuh. */
  if (url.pathname.indexOf("/assets/") < 0) return;
  if (req.headers.get("range")) return;
  event.respondWith(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.match(req).then(function (cached) {
        var network = fetch(req).then(function (res) {
          if (res && res.status === 200) {
            try { cache.put(req, res.clone()); } catch (e) {}
          }
          return res;
        });
        if (cached) {
          /* Perbarui di latar; kegagalan jaringan tidak mengganggu sajian. */
          event.waitUntil(network.catch(function () {}));
          return cached;
        }
        return network;
      });
    })
  );
});
self.addEventListener("push", function (event) {
  var data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = {}; }
  var title = data.title || "IQ Battle";
  var kind = data.kind === "invite" ? "invite" : "chat";
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || "",
    icon: "assets/home-avatar-julientius.webp",
    tag: "iq-battle-" + kind,
    renotify: true,
    data: { url: data.url || "https://lawliet90.github.io/iq-battle/" }
  }));
});
self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) ||
    "https://lawliet90.github.io/iq-battle/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true })
      .then(function (clients) {
        for (var i = 0; i < clients.length; i++) {
          if (clients[i].url.indexOf("lawliet90.github.io/iq-battle") >= 0 &&
              "focus" in clients[i])
            return clients[i].focus();
        }
        return self.clients.openWindow(url);
      })
  );
});

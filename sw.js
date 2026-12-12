/* IQ Battle service worker — HANYA push notification.
   Sengaja TIDAK ada fetch handler / caching apa pun: game selalu
   dimuat segar dari jaringan supaya tidak pernah basi. */
self.addEventListener("install", function () {
  self.skipWaiting();
});
self.addEventListener("activate", function (event) {
  event.waitUntil(self.clients.claim());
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

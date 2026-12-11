/* Service worker de la PWA Dr. Food : l'interface (coquille) s'ouvre même sans réseau ; les données (/api) ne sont jamais mises en cache ici. */
const CACHE = "drfood-shell-v4";
// jamais « / » : une page d'accueil redirigée ou mise en cache est refusée par Safari (iPhone) au lancement de l'icône
const SHELL = ["/offline.html", "/logo-header.png", "/favicon.png", "/icon-192.png"];

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => undefined));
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
  if (e.request.method !== "GET" || url.pathname.startsWith("/api/") || url.origin !== self.location.origin) return;
  // les pages (navigations) ne passent JAMAIS par le service worker : Safari sur iPhone échoue au lancement de l'icône d'écran d'accueil
  // (page « data: », « pas connecté à Internet ») dès qu'un service worker répond à la navigation. Le réseau les sert directement.
  if (e.request.mode === "navigate") {
    if (self.navigator.onLine !== false) return; // en ligne : le réseau sert la page, sans service worker
    // sans réseau seulement : une page claire à la place de l'erreur de Safari
    e.respondWith(caches.match("/offline.html").then((r) => r || new Response("Pas de connexion", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } })));
    return;
  }
  e.respondWith(
    caches.match(e.request).then(
      (hit) =>
        hit ||
        fetch(e.request).then((res) => {
          if (res.ok && !res.redirected && res.type === "basic") {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(e.request, copy));
          }
          return res;
        }),
    ),
  );
});

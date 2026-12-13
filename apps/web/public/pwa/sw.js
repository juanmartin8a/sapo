const CACHE = "sapo-pwa-shell-v3";
const SHELL = ["/pwa/offline.html", "/pwa/icons/app-192.png"];

self.addEventListener("install", (event) => {
    event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)));
});
self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches
            .keys()
            .then((keys) =>
                Promise.all(
                    keys
                        .filter((key) => key.startsWith("sapo-pwa-shell-") && key !== CACHE)
                        .map((key) => caches.delete(key)),
                ),
            )
            .then(() => self.clients.claim()),
    );
});
self.addEventListener("message", (event) => {
    if (event.data === "SKIP_WAITING") {
        const result = self.skipWaiting();
        if (typeof event.waitUntil === "function") event.waitUntil(result);
    }
});
self.addEventListener("fetch", (event) => {
    const { request } = event;
    const url = new URL(request.url);
    if (
        request.method !== "GET" ||
        url.origin !== self.location.origin ||
        !url.pathname.startsWith("/pwa/") ||
        url.pathname.startsWith("/pwa/api/") ||
        url.pathname.startsWith("/pwa/auth-callback")
    )
        return;
    if (request.mode === "navigate") {
        event.respondWith(
            fetch(request).catch(async () => {
                const cached = await caches.match("/pwa/offline.html", { cacheName: CACHE });
                return (
                    cached ||
                    new Response("Offline", {
                        status: 503,
                        headers: { "Content-Type": "text/plain" },
                    })
                );
            }),
        );
    } else if (SHELL.includes(url.pathname)) {
        event.respondWith(
            caches.match(request, { cacheName: CACHE }).then((cached) => cached || fetch(request)),
        );
    }
});

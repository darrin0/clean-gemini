// ============================================================================
// Clean AI (Clean Studio) — Service Worker
// Caches text-only app shell + static PWA launcher icons, and blocks ALL other
// image/video/audio/embed/cross-origin fetches
// ============================================================================

const CACHE_NAME = "clean-ai-v32";
const SHELL_ASSETS = [
  "/",
  "/index.html",
  "/install.html",
  "/install.css",
  "/bug-report.css",
  "/bug-report.js",
  "/parent-allowlist.css",
  "/parent-allowlist.js",
  "/link-gate.css",
  "/link-gate.js",
  "/studio-sync.js",
  "/custom-skin.js",
  "/styles.css",
  "/js/install-hook.js",
  "/js/install-page.js",
  "/js/app.js",
  "/js/parent.js",
  "/manifest.json",
  "/icons/icon-192.png",
  "/icons/icon-192-maskable.png",
  "/icons/icon-512.png",
  "/icons/icon-512-maskable.png",
  "/icons/logo-suite.png",
  "/icons/logo-ai.png",
  "/icons/logo-music.png",
  "/icons/logo-browser.png",
  "/icons/logo-code.png",
];

// Only our static PWA launcher & brand logo icons are ever permitted; all other media is blocked
const ALLOWED_PWA_ICONS = new Set([
  "/icons/icon-192.png",
  "/icons/icon-192-maskable.png",
  "/icons/icon-512.png",
  "/icons/icon-512-maskable.png",
  "/icons/logo-suite.png",
  "/icons/logo-ai.png",
  "/icons/logo-music.png",
  "/icons/logo-browser.png",
  "/icons/logo-code.png",
]);
const BLOCKED_DESTINATIONS = new Set(["image", "video", "audio", "object", "embed", "frame", "iframe"]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Never allow cross-origin fetches from the app
  if (url.origin !== self.location.origin) {
    event.respondWith(
      new Response("External origins are blocked in Clean AI.", {
        status: 403,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      })
    );
    return;
  }

  // Layer 5 Image/Media Blocker: refuse ANY image/video/audio/embed except the 2 static launcher icons
  const isAllowedIcon = request.destination === "image" && ALLOWED_PWA_ICONS.has(url.pathname);
  if (BLOCKED_DESTINATIONS.has(request.destination) && !isAllowedIcon) {
    event.respondWith(
      new Response("Media blocked by Clean AI.", {
        status: 403,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      })
    );
    return;
  }

  // Always fetch API routes directly from the Worker (never cache)
  if (url.pathname.startsWith("/api/")) {
    return;
  }

  // Network-first for shell assets so updates apply quickly, fallback to cache offline
  if (request.method === "GET") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(() => caches.match(request))
    );
  }
});

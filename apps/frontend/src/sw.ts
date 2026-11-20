/**
 * The service worker (Phase 3 T3), built into dist/sw.js by vite-plugin-pwa.
 * It precaches the app shell (the built JS, CSS, fonts, icons, manifest and
 * index.html) and answers page navigations with index.html, so the app opens
 * offline. It keeps the signed-in user's API GETs in a cache of their own
 * (src/sw/apiCache.ts, Phase 3 T4), and leaves cross-origin requests and
 * non-GETs alone. See the README's "Service worker".
 */
import { clientsClaim } from "workbox-core";
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from "workbox-precaching";
import { registerRoute } from "workbox-routing";

import { isAppShellPath } from "@todo-app/shared/app-paths";

import { createApiCache, isCacheableApiRequest } from "./sw/apiCache";

declare let self: ServiceWorkerGlobalScope;

// The build replaces self.__WB_MANIFEST with the list of files and revisions.
precacheAndRoute(self.__WB_MANIFEST);
// Deletes precaches left by an older Workbox version's cache naming.
cleanupOutdatedCaches();

// Page loads of any client-side route (/, /signup#invite=…) get the precached
// shell, by the same rule the server uses. Registered after the precache
// route, which serves the files themselves. Only same-origin navigations reach
// this worker, so the origin needs no check.
registerRoute(
  ({ request, url }) => request.mode === "navigate" && isAppShellPath(url.pathname),
  createHandlerBoundToURL("/index.html"),
);

// The signed-in user's API GETs: network first, their own cache when offline.
// isCacheableApiRequest leaves out the auth and invite routes.
const apiCache = createApiCache({
  caches: self.caches,
  fetch: (request) => self.fetch(request),
  origin: self.location.origin,
});
registerRoute(
  ({ request }) => isCacheableApiRequest(request, self.location.origin),
  ({ request, event }) => apiCache.handle(request, (promise) => event.waitUntil(promise)),
);

// Responses over 24 hours old are also deleted when read.
self.addEventListener("activate", (event) => {
  event.waitUntil(apiCache.pruneExpired());
});

// Only matters on the first install: an update waits for the user (below).
clientsClaim();

self.addEventListener("message", (event) => {
  // Unknown types and fields are ignored: after another tab's Reload, this
  // worker can be serving a page from an older build.
  const data = event.data as { type?: unknown; session?: unknown } | null;
  // The page's Reload button (UpdateBanner) asks a waiting worker to take over.
  if (data?.type === "SKIP_WAITING") {
    void self.skipWaiting();
  }
  // Who is signed in now (setServiceWorkerSession in src/lib/serviceWorker.ts).
  // The page waits for the reply before its data requests, so they aren't
  // mistaken for the previous user's. It gets one even if applying failed. A
  // page from an older build sends none; responses name their user too, so
  // its requests still land in the right user's cache (apiCache's `record`).
  if (data?.type === "SESSION") {
    const reply = () => event.ports[0]?.postMessage({ type: "SESSION_APPLIED" });
    event.waitUntil(
      apiCache.applySession(data.session).then(reply, (error: unknown) => {
        console.error("Applying the session to the API cache failed", error);
        reply();
      }),
    );
  }
});

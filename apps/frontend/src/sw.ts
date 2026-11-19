/**
 * The service worker (Phase 3 T3), built into dist/sw.js by vite-plugin-pwa.
 * It precaches the app shell (the built JS, CSS, fonts, icons, manifest and
 * index.html) and answers page navigations with index.html, so the app opens
 * offline. It caches no API responses, and leaves cross-origin requests and
 * non-GETs alone. See the README's "Service worker".
 */
import { clientsClaim } from "workbox-core";
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from "workbox-precaching";
import { registerRoute } from "workbox-routing";

import { isAppShellPath } from "@todo-app/shared/app-paths";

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

// Only matters on the first install: an update waits for the user (below).
clientsClaim();

// The page's Reload button (UpdateBanner) asks a waiting worker to take over.
self.addEventListener("message", (event) => {
  if ((event.data as { type?: unknown } | null)?.type === "SKIP_WAITING") {
    void self.skipWaiting();
  }
});

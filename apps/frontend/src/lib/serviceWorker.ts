/**
 * Registers the service worker (src/sw.ts, built to /sw.js) and tracks
 * whether a new version is waiting. A new worker never takes over by itself:
 * it waits until the user presses Reload in the update bar (UpdateBanner),
 * because each deploy replaces the hashed bundles an open page might still
 * ask for. It also tells the worker who is signed in, so its API cache is
 * always the current user's (`setServiceWorkerSession`). See the README's
 * "Service worker".
 */

import type { MeResponse } from "@todo-app/shared";

/**
 * How often an open page asks the server for a new worker; an installed app
 * can stay open for days. Open tabs share one record of the last check
 * (`LAST_CHECK_KEY`), and a tab's hourly timer skips its check if any tab
 * checked in the last half of this, so however many tabs are open, sw.js is
 * fetched at most about twice an hour.
 */
export const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

/**
 * A page that becomes visible again checks too, but not within this long of
 * the last check by any tab: each check downloads all of sw.js past the HTTP
 * cache, and a user switching apps or tabs would otherwise fetch it every time.
 */
export const VISIBLE_CHECK_MIN_GAP_MS = 5 * 60 * 1000;

/** The localStorage key holding when any tab last checked for a new worker (ms since the epoch). */
export const LAST_CHECK_KEY = "chexter:sw-last-update-check";

/** How long Reload waits for the new worker to take control of the page before reloading anyway. */
export const APPLY_UPDATE_TIMEOUT_MS = 3000;

/** A new worker is installed and waiting behind the active one. Follows the registration both ways. */
let workerWaiting = false;
/** This page's worker was replaced under it (another tab's Reload), so the page runs an older build. Stays true. */
let pageOutdated = false;
const listeners = new Set<() => void>();

/**
 * For `useSyncExternalStore`: whether this page should reload into a newer
 * version, because one is waiting or because one already took over this page.
 */
export function isUpdateWaiting(): boolean {
  return workerWaiting || pageOutdated;
}

export function subscribeToUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setUpdateState(change: () => void): void {
  const before = isUpdateWaiting();
  change();
  if (isUpdateWaiting() !== before) {
    for (const listener of listeners) {
      listener();
    }
  }
}

/** The parts of a `ServiceWorkerRegistration` this module uses. */
export type RegistrationLike = Pick<
  ServiceWorkerRegistration,
  "active" | "waiting" | "installing" | "update" | "addEventListener" | "removeEventListener"
>;

/** The parts of a `ServiceWorkerContainer` (`navigator.serviceWorker`) this module uses. */
export type ContainerLike = Pick<
  ServiceWorkerContainer,
  "controller" | "getRegistration" | "addEventListener" | "removeEventListener"
>;

/**
 * The last check by any tab, from localStorage, or this tab's own when storage
 * can't be read (blocked, or a private window that refuses writes).
 */
function sharedCheckClock() {
  let ownLastCheck = 0;
  return {
    last(): number {
      try {
        const stored = Number(localStorage.getItem(LAST_CHECK_KEY));
        return Number.isFinite(stored) ? Math.max(stored, ownLastCheck) : ownLastCheck;
      } catch {
        return ownLastCheck;
      }
    },
    record(now: number): void {
      ownLastCheck = now;
      try {
        localStorage.setItem(LAST_CHECK_KEY, String(now));
      } catch {
        // This tab's own record still spaces its checks.
      }
    },
  };
}

/**
 * Watches `registration` for a new version, and keeps checking the server for
 * one: every `UPDATE_CHECK_INTERVAL_MS`, and when the page becomes visible
 * again (at most once per `VISIBLE_CHECK_MIN_GAP_MS`), in both cases unless
 * another tab checked recently. Stops by itself once the registration is gone
 * (the kill switch unregisters it); the returned function stops it too.
 *
 * It reads `registration.waiting` itself rather than counting on one event. A
 * new worker can be installed by this tab's check, another tab's, or the
 * browser's own; one that was mid-install when the page loaded can fail and be
 * replaced by a later one; and one that skips waiting by itself (the kill
 * switch) is "waiting" only for a moment. So it looks again whenever the
 * installing or waiting worker changes state, after each check, and when the
 * page becomes visible, and the bar follows what it sees.
 *
 * It also watches `controllerchange`: when another tab's Reload activates a
 * new worker, that worker takes over this page too, and drops the old build's
 * files from the cache while this page may still ask for them (a lazy chunk, a
 * font subset). Such a page keeps the bar until it reloads. The first install
 * takes over an uncontrolled page, which isn't counted.
 */
export function watchForUpdates(
  registration: RegistrationLike,
  container: ContainerLike = navigator.serviceWorker,
): () => void {
  const watchedWorkers = new Set<ServiceWorker>();
  // Waiting behind an active worker. On a first install there is no active
  // worker, and the new one is "waiting" only on its way to activating.
  const check = () => {
    watchWorker(registration.waiting);
    setUpdateState(() => {
      workerWaiting = Boolean(registration.waiting && registration.active);
    });
  };
  const watchWorker = (worker: ServiceWorker | null) => {
    if (worker && !watchedWorkers.has(worker)) {
      watchedWorkers.add(worker);
      worker.addEventListener("statechange", check);
    }
  };
  const watchInstalling = () => {
    watchWorker(registration.installing);
  };
  registration.addEventListener("updatefound", watchInstalling);
  watchInstalling();
  check();

  let controlled = container.controller !== null;
  const onControllerChange = () => {
    if (controlled) {
      setUpdateState(() => {
        pageOutdated = true;
      });
    }
    controlled = container.controller !== null;
  };
  container.addEventListener("controllerchange", onControllerChange);

  const clock = sharedCheckClock();
  // Registering came with this page's navigation, which checked for a new sw.js.
  clock.record(Date.now());
  const checkForUpdate = (minGap: number) => {
    const now = Date.now();
    if (now - clock.last() < minGap) {
      return;
    }
    clock.record(now);
    registration.update().then(check, () => {
      // Offline, or the server is mid-deploy: the next check tries again. But
      // if the registration is gone (the kill switch), there's nothing to check.
      container.getRegistration().then(
        (current) => {
          if (!current) {
            stop();
          }
        },
        () => undefined,
      );
    });
  };
  const interval = window.setInterval(() => checkForUpdate(UPDATE_CHECK_INTERVAL_MS / 2), UPDATE_CHECK_INTERVAL_MS);
  const onVisibilityChange = () => {
    if (document.visibilityState !== "visible") {
      return;
    }
    check();
    checkForUpdate(VISIBLE_CHECK_MIN_GAP_MS);
  };
  document.addEventListener("visibilitychange", onVisibilityChange);

  const stop = () => {
    window.clearInterval(interval);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    container.removeEventListener("controllerchange", onControllerChange);
    registration.removeEventListener("updatefound", watchInstalling);
    for (const worker of watchedWorkers) {
      worker.removeEventListener("statechange", check);
    }
    watchedWorkers.clear();
  };
  return stop;
}

/**
 * Called once from main.tsx. Only in a production build: under `pnpm dev`
 * there is no /sw.js, and a worker would cache the dev server's modules.
 *
 * Registers after the page's `load`, so a first visit's precache download
 * doesn't compete with the bundle, the fonts and the session check.
 */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) {
    return;
  }
  const register = () => {
    // updateViaCache "none": the browser checks for a new sw.js past its HTTP
    // cache. The server sends it no-cache too.
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then((registration) => {
        // Runs for the page's life, or until the registration is gone.
        watchForUpdates(registration);
      })
      .catch((error: unknown) => {
        // The app works without a worker, just not offline.
        console.error("Service worker registration failed", error);
      });
  };
  if (document.readyState === "complete") {
    register();
  } else {
    window.addEventListener("load", register, { once: true });
  }
}

/** A Reload is under way: set until it calls `reload`. */
let applying = false;

/**
 * The update bar's Reload: tells the waiting worker to take over, then
 * reloads once it controls the page, so the whole page comes from the new
 * version. Never rejects. Presses while one is under way do nothing, and each
 * press reloads at most once; once it has reloaded, a later press tries again,
 * in case that reload didn't happen (cancelled from a `beforeunload` prompt).
 *
 * It reloads straight away when nothing is waiting (another tab's Reload
 * already activated it, so this page is behind), when the registration can't
 * be read, and after `APPLY_UPDATE_TIMEOUT_MS` if the worker never takes
 * control (a newer one replaced it first). The reloaded page comes up under
 * whichever worker is active, with the bar again if another is waiting.
 *
 * The parameters are for tests; the app passes none.
 */
export async function applyUpdate(
  container: Pick<ServiceWorkerContainer, "getRegistration" | "addEventListener"> = navigator.serviceWorker,
  reload: () => void = () => window.location.reload(),
): Promise<void> {
  if (applying) {
    return;
  }
  applying = true;
  let reloaded = false;
  const reloadOnce = () => {
    if (!reloaded) {
      reloaded = true;
      applying = false;
      reload();
    }
  };
  try {
    const waiting = (await container.getRegistration())?.waiting;
    if (!waiting) {
      reloadOnce();
      return;
    }
    container.addEventListener("controllerchange", reloadOnce, { once: true });
    window.setTimeout(reloadOnce, APPLY_UPDATE_TIMEOUT_MS);
    waiting.postMessage({ type: "SKIP_WAITING" });
  } catch {
    reloadOnce();
  }
}

/** How long the page waits for the worker to confirm a session change before going on without it. */
export const SESSION_REPLY_TIMEOUT_MS = 1000;

/**
 * Tells the service worker who is signed in now (Phase 3 T4), and resolves
 * once it has applied that to its API cache: wiped it on a sign-out or a
 * change of user, and stored the session for an offline start. `useAuth`
 * awaits this after every session check, sign-in, signup and sign-out before
 * it changes state, and the data hooks fetch only once signed in, so no data
 * request can go out while the worker still has the previous user.
 *
 * Resolves at once with no controlling worker (none registered yet, `pnpm
 * dev`, or a browser without them), and after `SESSION_REPLY_TIMEOUT_MS` if
 * the worker doesn't answer (a broken worker, or one from an older build that
 * doesn't know the message), so it can never hold up signing in. Never rejects.
 *
 * The parameter is for tests; the app passes none.
 */
export function setServiceWorkerSession(
  session: MeResponse,
  container: Pick<ServiceWorkerContainer, "controller"> | undefined = "serviceWorker" in navigator
    ? navigator.serviceWorker
    : undefined,
): Promise<void> {
  const controller = container?.controller;
  if (!controller) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const done = () => {
      window.clearTimeout(timer);
      channel.port1.close();
      resolve();
    };
    const timer = window.setTimeout(done, SESSION_REPLY_TIMEOUT_MS);
    channel.port1.onmessage = done;
    try {
      controller.postMessage({ type: "SESSION", session }, [channel.port2]);
    } catch {
      done();
    }
  });
}

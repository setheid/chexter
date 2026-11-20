/**
 * Whether the app is online, for the offline read-only mode (Phase 3 T6).
 * Read in components through `useConnectivity`, and by api.ts, which refuses
 * every write while offline. A module store rather than React state, so
 * api.ts can read it and report to it without importing React.
 *
 * Offline when either:
 * - the browser says so (`navigator.onLine` is false), or
 * - the last API response the page got was answered by the service worker's
 *   cache (it carries `x-sw-cached-at`): the connection is up but not
 *   working, or too slow to answer within the worker's timeout.
 *
 * Online again on the `online` event, or on the next response that came from
 * the network. `cachedAt` is the oldest `x-sw-cached-at` seen while offline:
 * what's on screen is at least that fresh.
 *
 * Which response came last decides, so parallel requests that mix cached and
 * network answers can flip the state back and forth. Each switch back to
 * online is an event (`onReconnect`) that reloads everything, so a cached
 * answer that a network one overtook never stays on screen without the
 * banner, even when React only renders the final state.
 */

import { createListeners } from "./listeners";

export type Connectivity = {
  online: boolean;
  /** While offline, when the oldest cached response showing came from the network (ISO 8601); otherwise null. */
  cachedAt: string | null;
};

/** The last API response came from the worker's cache. Cleared by a network response or the `online` event. */
let lastFromCache = false;
/** The oldest cached-at time seen since going offline. */
let oldestCachedAt: string | null = null;
// From the browser at once: a page opened offline renders offline the first time.
let snapshot: Connectivity = { online: browserOnline(), cachedAt: null };
const listeners = createListeners();
const reconnectListeners = createListeners();

function browserOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

type Change = "none" | "changed" | "reconnected";

/** Works the state out again from its inputs. Says what changed, without telling anyone. */
function recompute(): Change {
  const online = browserOnline() && !lastFromCache;
  if (online) {
    oldestCachedAt = null;
  }
  if (online === snapshot.online && oldestCachedAt === snapshot.cachedAt) {
    return "none";
  }
  const reconnected = online && !snapshot.online;
  snapshot = { online, cachedAt: oldestCachedAt };
  return reconnected ? "reconnected" : "changed";
}

function tell(change: Change): void {
  if (change !== "none") {
    listeners.notify();
  }
  if (change === "reconnected") {
    reconnectListeners.notify();
  }
}

/** Works the state out again, and tells subscribers if it changed. */
function update(): void {
  tell(recompute());
}

/**
 * For `useSyncExternalStore`: the same object until something changes. Reads
 * the browser's state too, which may have changed with nothing listening
 * (before the first subscriber, or before its event arrives). Subscribers are
 * then told after this render, never during it.
 */
export function getConnectivity(): Connectivity {
  const change = recompute();
  if (change !== "none") {
    queueMicrotask(() => tell(change));
  }
  return snapshot;
}

export function subscribeToConnectivity(listener: () => void): () => void {
  const unsubscribe = listeners.subscribe(listener);
  // The browser may have gone offline while nothing was listening for it.
  update();
  return unsubscribe;
}

/**
 * Calls `listener` each time the state switches from offline back to online
 * (App reloads the session and the lists). Returns the function that stops it.
 */
export function onReconnect(listener: () => void): () => void {
  return reconnectListeners.subscribe(listener);
}

/** Read live by api.ts before each write. */
export function isOffline(): boolean {
  update();
  return !snapshot.online;
}

/**
 * api.ts calls this with each response: its `x-sw-cached-at` header, or
 * null for one that came from the network.
 */
export function reportResponseSource(cachedAt: string | null): void {
  lastFromCache = cachedAt !== null;
  if (cachedAt !== null && !Number.isNaN(Date.parse(cachedAt))) {
    if (oldestCachedAt === null || Date.parse(cachedAt) < Date.parse(oldestCachedAt)) {
      oldestCachedAt = cachedAt;
    }
  }
  update();
}

/**
 * Follows the browser's `online` and `offline` events. `online` also ends an
 * offline spell that a cached response started: the connection is back, and
 * the reconnect refresh's responses will say whether it works. Returns the
 * function that stops listening.
 */
export function listenForConnectivity(target: Pick<Window, "addEventListener" | "removeEventListener"> = window) {
  const onOnline = () => {
    lastFromCache = false;
    update();
  };
  target.addEventListener("online", onOnline);
  target.addEventListener("offline", update);
  update();
  return () => {
    target.removeEventListener("online", onOnline);
    target.removeEventListener("offline", update);
  };
}

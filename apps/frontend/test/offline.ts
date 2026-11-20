import { act } from "@testing-library/react";

import { isOffline, reportResponseSource } from "../src/lib/connectivity";

/**
 * What `navigator.onLine` says from now on (jsdom's is always true), with the
 * matching `online` or `offline` event. Online also counts as a response from
 * the network, so no cached response is left showing. Outside act: wrap it,
 * or use `goOffline` and `goOnline`, when something is mounted.
 */
export function setBrowserOnline(online: boolean): void {
  if (online) {
    Reflect.deleteProperty(navigator, "onLine");
  } else {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
  }
  window.dispatchEvent(new Event(online ? "online" : "offline"));
  if (online) {
    reportResponseSource(null);
  }
  // Without ConnectivityProvider nothing hears the event; this reads the new state into the store.
  isOffline();
}

/** The browser goes offline, as the mounted components see it. */
export function goOffline(): void {
  act(() => setBrowserOnline(false));
}

/** The browser comes back online, as the mounted components see it. */
export function goOnline(): void {
  act(() => setBrowserOnline(true));
}

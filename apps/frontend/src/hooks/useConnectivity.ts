import { useSyncExternalStore } from "react";

import { getConnectivity, subscribeToConnectivity, type Connectivity } from "../lib/connectivity";

/**
 * `{ online, cachedAt }` (src/lib/connectivity.ts). Reads the module store, so
 * a component works with or without `ConnectivityProvider` above it; the
 * provider is what follows the browser's events and announces the changes.
 */
export function useConnectivity(): Connectivity {
  return useSyncExternalStore(subscribeToConnectivity, getConnectivity, getConnectivity);
}

/**
 * Whether a control that sends a write may be used: false while offline, when
 * the app is read-only (Phase 3 T6). The one rule every write control follows,
 * as `disabled={!canWrite}`; offlineControls.test.tsx fails for any write
 * control on a board that doesn't. api.ts refuses the write anyway.
 * `ConnectivityProvider` moves focus off a control that this disables.
 */
export function useCanWrite(): boolean {
  return useConnectivity().online;
}

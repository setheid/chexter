import { useEffect, useRef, useSyncExternalStore } from "react";

import { useAnnouncer } from "../hooks/useAnnouncer";
import { applyUpdate, isUpdateWaiting, subscribeToUpdate } from "../lib/serviceWorker";

/** Whether a new version of the app is installed and waiting for the user's Reload. */
export function useUpdateWaiting(): boolean {
  return useSyncExternalStore(subscribeToUpdate, isUpdateWaiting, () => false);
}

/**
 * Says "Update available" once, through the app's live region. Call it from a
 * component that stays mounted for the page's whole life (AppContent): the
 * bar itself moves between pages as the user signs in and out, and would say
 * it again each time.
 */
export function useAnnounceUpdate(): void {
  const waiting = useUpdateWaiting();
  const { announce } = useAnnouncer();
  const announced = useRef(false);
  useEffect(() => {
    if (waiting && !announced.current) {
      announced.current = true;
      announce("Update available");
    }
  }, [waiting, announce]);
}

/**
 * The update bar, shown once a new version is waiting (src/lib/serviceWorker.ts).
 * Reload lets the new version take over and reloads the page. It can't be
 * dismissed, and isn't a live region of its own: `useAnnounceUpdate` speaks it.
 * In the app it heads `main`; where the layout stacks the sidebar above `main`
 * (under 1100px), it's pinned to the bottom of the screen instead, so a phone
 * shows it without scrolling past the sidebar.
 */
export function UpdateBanner() {
  const waiting = useUpdateWaiting();
  if (!waiting) {
    return null;
  }
  return (
    <div className="update-banner">
      <p>A new version of Chexter is ready.</p>
      {/* applyUpdate never rejects: when it can't hand over to the new worker, it just reloads. */}
      <button type="button" className="primary-button" onClick={() => void applyUpdate()}>
        Reload
      </button>
    </div>
  );
}

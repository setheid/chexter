/**
 * The subscribe and notify halves of a module-level store read with
 * `useSyncExternalStore` (serviceWorker.ts, installPrompt.ts). `notify` calls
 * a copy of the set, so a listener that unsubscribes (or subscribes another)
 * while it runs doesn't change who hears this notification.
 */
export function createListeners(): { subscribe: (listener: () => void) => () => void; notify: () => void } {
  const listeners = new Set<() => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notify() {
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
}

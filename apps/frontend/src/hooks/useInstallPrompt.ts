import { useSyncExternalStore } from "react";

import { getInstallState, subscribeToInstallState, type InstallState } from "../lib/installPrompt";

/**
 * Whether, and how, this browser can install the app: "prompt" (Chromium
 * offered), "ios" (Safari on iPhone or iPad), "installed" or "unavailable".
 * See src/lib/installPrompt.ts.
 */
export function useInstallPrompt(): InstallState {
  return useSyncExternalStore(subscribeToInstallState, getInstallState);
}

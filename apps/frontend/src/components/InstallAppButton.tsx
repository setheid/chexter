import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useAnnouncer } from "../hooks/useAnnouncer";
import { useInstallPrompt } from "../hooks/useInstallPrompt";
import { promptInstall } from "../lib/installPrompt";
import { Dialog } from "./Dialog";

type InstallAppButtonProps = {
  /**
   * Called when the button leaves the page while it has focus, so the sidebar
   * can put focus on the next control rather than leave it nowhere. It goes
   * as Chromium's prompt is shown (a prompt can be shown once), on an install
   * from Chromium's own menu, and if the offer is withdrawn. Gets the button,
   * still in the page, so it can be passed over.
   */
  onFocusLost: (button: HTMLButtonElement) => void;
};

/**
 * "Install app", in the sidebar footer above Log out (Phase 3 T5). Shown only
 * where installing is possible from here: Chromium's install prompt
 * ("prompt"), or the Share › Add to Home Screen steps in Safari on iPhone and
 * iPad ("ios"). Nothing else: no banner, and nothing remembered, so the button
 * is the whole affordance. Stays mounted whatever the state, so the iOS dialog
 * can return focus and an install can be announced.
 */
export function InstallAppButton({ onFocusLost }: InstallAppButtonProps) {
  const state = useInstallPrompt();
  const { announce } = useAnnouncer();
  const [isGuideOpen, setIsGuideOpen] = useState(false);

  // Installed from this page (Chromium's prompt, or its own menu). Running as
  // the installed app from the start isn't news.
  const previousState = useRef(state);
  useEffect(() => {
    if (state === "installed" && previousState.current !== "installed") {
      announce("App installed");
    }
    previousState.current = state;
  }, [state, announce]);

  // React detaches a ref before it takes the element out of the page, so the
  // cleanup can still see whether the button had focus, whatever removed it.
  const onFocusLostRef = useRef(onFocusLost);
  useLayoutEffect(() => {
    onFocusLostRef.current = onFocusLost;
  }, [onFocusLost]);
  const passFocusOnRemoval = useCallback((button: HTMLButtonElement | null) => {
    if (!button) {
      return;
    }
    return () => {
      if (document.activeElement === button) {
        onFocusLostRef.current(button);
      }
    };
  }, []);

  if (state !== "prompt" && state !== "ios") {
    return null;
  }

  return (
    <>
      <button
        ref={passFocusOnRemoval}
        type="button"
        className="ghost-button"
        onClick={() => {
          if (state === "prompt") {
            // A dismissal says nothing; an install is announced above.
            void promptInstall();
          } else {
            setIsGuideOpen(true);
          }
        }}
      >
        Install app
      </button>
      {state === "ios" && (
        <Dialog open={isGuideOpen} onClose={() => setIsGuideOpen(false)} title="Install Chexter" width={480}>
          <ol className="install-steps">
            <li>
              Tap the <strong>Share</strong> button (the square with an arrow pointing up) in Safari&apos;s toolbar.
            </li>
            <li>
              Choose <strong>Add to Home Screen</strong>. If you don&apos;t see it, scroll down the list.
            </li>
            <li>
              Tap <strong>Add</strong>. Chexter opens from its icon on your Home Screen.
            </li>
          </ol>
          <p className="muted">
            Opened this page from another app, or from a browser other than Safari? Its Share list may not have Add to
            Home Screen: open the page in Safari first (in an app, tap the compass button), then follow these steps.
          </p>
          <p className="muted">
            The installed app has its own sign-in, separate from Safari&apos;s, so you&apos;ll sign in once more when
            you first open it.
          </p>
          <div className="composer-actions">
            <button type="button" className="primary-button" onClick={() => setIsGuideOpen(false)}>
              Got it
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

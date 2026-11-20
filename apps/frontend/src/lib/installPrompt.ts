/**
 * Whether, and how, this browser can install Chexter (Phase 3 T5). Read
 * through `useInstallPrompt`; the sidebar's "Install app" button
 * (InstallAppButton) shows for "prompt" and "ios" only.
 *
 * - "installed": running as the installed app (`display-mode: standalone`, or
 *   iOS's `navigator.standalone`), or installed from this page just now.
 * - "prompt": Chromium (desktop and Android) offered to install it with a
 *   `beforeinstallprompt` event, held here so the button can show the prompt.
 * - "ios": Safari on iPhone or iPad, not installed. Safari has no prompt to
 *   show; the button explains Share › Add to Home Screen instead. This also
 *   takes in what can't be told from Safari by its user agent: the Safari view
 *   apps open links in (SFSafariViewController), and on iPad another browser
 *   asking for desktop sites. The steps tell those to open the page in Safari.
 * - "unavailable": anything else: Firefox desktop, a browser that hasn't
 *   offered, a prompt already used, Safari on a Mac (File › Add to Dock, which
 *   the iOS steps don't describe), and the other browsers and in-app web views
 *   on iOS, whose Share menus differ from Safari's or can't add to the Home
 *   Screen at all.
 *
 * The events are listened for from main.tsx at startup, not from the button:
 * `beforeinstallprompt` can fire before anyone is signed in, while the
 * sidebar isn't on the page.
 */

import { createListeners } from "./listeners";

export type InstallState = "installed" | "prompt" | "ios" | "unavailable";

/** Chromium's `beforeinstallprompt` event; not in TypeScript's DOM types. */
export type BeforeInstallPromptEvent = Event & {
  prompt(): Promise<unknown>;
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform?: string }>;
};

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installedHere = false;
const { subscribe: subscribeToInstallState, notify } = createListeners();
export { subscribeToInstallState };

/** `(display-mode: standalone)`, made once: the snapshot reads it on every render. `null` without `matchMedia`. */
let standaloneQueryList: MediaQueryList | null | undefined;
function standaloneQuery(): MediaQueryList | null {
  if (standaloneQueryList === undefined) {
    standaloneQueryList =
      typeof window.matchMedia === "function" ? window.matchMedia("(display-mode: standalone)") : null;
  }
  return standaloneQueryList;
}

function isStandalone(): boolean {
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return iosStandalone || standaloneQuery()?.matches === true;
}

/** `isIosSafari()`'s answer, worked out once: the user agent doesn't change. */
let iosSafari: boolean | undefined;

/** Other browsers on iOS that put `Version/` in a Safari-like user agent. */
const NOT_SAFARI = /EdgiOS|OPT\/|DuckDuckGo|YaBrowser/;

/**
 * Safari on iPhone or iPad. All of iOS's browsers and web views are WebKit
 * with `navigator.standalone`, and so is Safari on a Mac, so the user agent
 * decides: an iPhone or iPad (iPadOS's Safari says Macintosh, but a Mac has no
 * touch points), and Safari's own `Version/… Safari/` (Chrome and Firefox put
 * CriOS or FxiOS there instead, and apps' own WKWebViews have no `Safari/` at
 * all). Not told apart, because they send Safari's user agent exactly: the
 * SFSafariViewController that apps (Slack, Reddit, X) open links in, and on
 * iPad other browsers asking for desktop sites. Their Share menus have no Add
 * to Home Screen, so the iOS steps say to open the page in Safari first.
 */
function isIosSafari(): boolean {
  if (iosSafari === undefined) {
    const ua = navigator.userAgent;
    const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    iosSafari = "standalone" in navigator && ios && /Version\/[\d.]+.* Safari\//.test(ua) && !NOT_SAFARI.test(ua);
  }
  return iosSafari;
}

/** For `useSyncExternalStore`. */
export function getInstallState(): InstallState {
  if (installedHere || isStandalone()) {
    return "installed";
  }
  if (deferredPrompt) {
    return "prompt";
  }
  if (isIosSafari()) {
    return "ios";
  }
  return "unavailable";
}

/**
 * Starts listening for Chromium's install offer and for an install. Called
 * once from main.tsx; returns a function that stops (for tests).
 * `preventDefault()` keeps Chromium on Android from showing its own install
 * banner: the sidebar button is the whole affordance.
 */
export function listenForInstallPrompt(): () => void {
  const onBeforeInstallPrompt = (event: Event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    // Chromium offers again only once the app is gone (uninstalled while this
    // tab stayed open), so an install from here earlier no longer holds.
    installedHere = false;
    notify();
  };
  const onAppInstalled = () => {
    deferredPrompt = null;
    installedHere = true;
    notify();
  };
  window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
  window.addEventListener("appinstalled", onAppInstalled);
  const standalone = standaloneQuery();
  standalone?.addEventListener("change", notify);
  return () => {
    window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.removeEventListener("appinstalled", onAppInstalled);
    standalone?.removeEventListener("change", notify);
  };
}

/**
 * Shows Chromium's install prompt, and resolves with the user's answer once
 * they've made it (`null` if there was no prompt to show). A prompt can be
 * shown once, so the state leaves "prompt" before it is shown: a second call
 * while it is up (a double click) finds nothing to show, rather than calling
 * `prompt()` on a used event. On "accepted", `appinstalled` follows and the
 * state becomes "installed". Never rejects.
 */
export async function promptInstall(): Promise<"accepted" | "dismissed" | null> {
  const event = deferredPrompt;
  if (!event) {
    return null;
  }
  deferredPrompt = null;
  notify();
  try {
    await event.prompt();
    return (await event.userChoice).outcome;
  } catch {
    return null;
  }
}

/** The only client-side path besides "/". */
export const SIGNUP_PATH = "/signup";

/** "/signup" or "/signup/" (a trailing slash a host or a person might add). */
export function isSignupPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, "") === SIGNUP_PATH;
}

/** True when the fragment carries an `invite` parameter, even a blank one. */
export function locationHasInvite(): boolean {
  return new URLSearchParams(window.location.hash.replace(/^#/, "")).has("invite");
}

/**
 * Invite links look like `/signup#invite=<token>`. The token sits in the URL
 * fragment, which browsers never send to a server, so it stays out of the
 * static host's and the API's logs.
 *
 * Read it, then strip the fragment from the address bar right away
 * (replaceState, so there's no history entry holding it) and keep the token
 * only in memory. That keeps it out of bookmarks, screenshots, and the history
 * list. The address becomes /signup whatever path the link arrived on: once
 * stripped, the token can't be recovered from the URL, so the page that uses
 * it must be the one that shows.
 *
 * Call this before React renders (render functions can run twice in
 * StrictMode, and the second run would find the fragment already gone), and
 * again on every `hashchange`, when a new link is pasted into an open tab.
 */
export function takeInviteTokenFromLocation(): string | null {
  const hash = window.location.hash.replace(/^#/, "");
  if (!hash) {
    return null;
  }

  const token = new URLSearchParams(hash).get("invite");
  if (token === null) {
    return null;
  }

  window.history.replaceState(window.history.state, "", `${SIGNUP_PATH}${window.location.search}`);
  return token.trim() || null;
}

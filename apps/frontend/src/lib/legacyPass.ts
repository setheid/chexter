/**
 * The old shared-passcode link was `/?pass=<AUTH_PASSCODE>`. The app no longer
 * uses it, but bookmarks and history still hold it, and the backend accepts
 * the passcode until T9. Strip it from the address bar at startup so a live
 * secret doesn't sit there, in history, or in screenshots.
 */
export function stripLegacyPassParam(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("pass")) {
    return;
  }
  url.searchParams.delete("pass");
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

/**
 * Whether a GET of `pathname` is a page of the app, answered with the app
 * shell (index.html) for the client-side router. One rule for both places
 * that answer: the backend's not-found handler (apps/backend/src/app.ts)
 * online, and the service worker's navigation route (apps/frontend/src/sw.ts)
 * offline, so the two agree.
 *
 * `/api` and anything under it, and `/health`, are never pages. A path whose
 * last segment has an extension names a file, so a missing one stays a 404
 * instead of HTML coming back as a script, icon or manifest.
 *
 * Its own entry point (`@todo-app/shared/app-paths`) so the service worker
 * imports this without the package's zod schemas.
 */
export function isAppShellPath(pathname: string): boolean {
  if (/^\/api(\/|$)/.test(pathname) || pathname === "/health") {
    return false;
  }
  return extname(pathname) === "";
}

/**
 * Node's `path.posix.extname`, which a browser doesn't have: from the last "."
 * in the last segment (trailing slashes ignored), unless the segment starts
 * with it (a dotfile) or is "..". The backend's tests pin it to Node's.
 */
function extname(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, "");
  const segment = trimmed.slice(trimmed.lastIndexOf("/") + 1);
  const dot = segment.lastIndexOf(".");
  if (dot <= 0 || segment === "..") {
    return "";
  }
  return segment.slice(dot);
}

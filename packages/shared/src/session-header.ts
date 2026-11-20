/**
 * The response header naming the signed-in user (their id) on every /api
 * response that ran with a live session: every route behind requireSession,
 * and `GET /api/auth/session` when signed in. Absent when the request had no
 * session (a 401, a signed-out session check).
 *
 * The service worker's per-user API cache (Phase 3 T4) files each response
 * under the user this names, so a response always lands in the cache of the
 * session that fetched it, whatever the page has or hasn't told the worker.
 *
 * Its own entry point (`@todo-app/shared/session-header`) so the service
 * worker imports this without the package's zod schemas.
 */
export const SESSION_USER_HEADER = "x-session-user";

import type { FastifyInstance } from "fastify";

/**
 * Cache headers for every /api response, so a browser or service worker can
 * never hand one user's data to another.
 *
 * - Everything: `private, no-cache` (only the browser may keep a copy, and it
 *   must revalidate before use) and `Vary: Cookie` (a copy belongs to the
 *   session cookie it was fetched with). See registerApiCacheHeaders.
 * - `no-store` for whole route plugins that opt in with registerNoStore: auth
 *   (login, signup and logout answer with the session) and invites (their
 *   responses carry signup links).
 *
 * The choice follows the route the router matched, never the URL text, so an
 * encoded path such as `/api/%69nvites` gets the same headers as
 * `/api/invites`.
 */
export const PRIVATE_CACHE_CONTROL = "private, no-cache";
export const NO_STORE_CACHE_CONTROL = "no-store";

/** `existing` plus `name`, unless it is already listed (or `*`). Header names compare case-insensitively. */
export function appendVary(existing: string | undefined, name: string): string {
  const names = (existing ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (names.some((value) => value === "*" || value.toLowerCase() === name.toLowerCase())) {
    return names.join(", ");
  }
  return [...names, name].join(", ");
}

/**
 * Register inside the /api plugin scope, so /health and the static frontend
 * keep their own headers. An onSend hook sees every reply in that scope:
 * routes, the JSON 404, error replies and rate-limit 429s. A reply that
 * already has a Cache-Control (set by registerNoStore or by the route itself)
 * keeps it.
 */
export function registerApiCacheHeaders(api: FastifyInstance): void {
  api.addHook("onSend", async (_request, reply, payload) => {
    if (!reply.hasHeader("cache-control")) {
      reply.header("cache-control", PRIVATE_CACHE_CONTROL);
    }
    const vary = reply.getHeader("vary");
    reply.header("vary", appendVary(Array.isArray(vary) ? vary.join(", ") : vary?.toString(), "Cookie"));
    return payload;
  });
}

/**
 * Every route in this plugin answers `no-store`. Call it first thing in the
 * plugin. It runs on request, before rate limits and auth checks, so their
 * refusals carry it too. A route can still set its own Cache-Control.
 */
export function registerNoStore(app: FastifyInstance): void {
  app.addHook("onRequest", async (_request, reply) => {
    reply.header("cache-control", NO_STORE_CACHE_CONTROL);
  });
}

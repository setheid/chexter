import type { FastifyRequest, FastifyServerOptions } from "fastify";

/**
 * Routes whose URLs can say where a user shops: the store search's `?zip=`,
 * a store id in any later route, and Phase 5 T6's recipe deals. Kroger's
 * Acceptable Use Policy forbids storing data about a customer's location, so
 * their request logs name the route pattern instead of the URL. Matched on
 * the decoded path, in any case, with repeated slashes folded, so
 * `/API//%6Broger/…` is caught too.
 */
const QUIET_PATH = /^\/api\/(kroger|recipe-deals)(\/|$)/;

/** What a quiet request that matched no route is logged as. */
export const QUIET_UNMATCHED_URL = "/api/(kroger route)";

/**
 * The path, with each ASCII escape (`%6B`) decoded on its own: the quiet
 * prefixes are ASCII, and decoding escape by escape means one malformed
 * escape elsewhere (`/api/%6Broger/%E0%A4%A`) can't leave the prefix encoded.
 */
function normalizedPath(url: string): string {
  const path = url.split("?", 1)[0] ?? "";
  const decoded = path.replace(/%([0-7][0-9a-f])/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return decoded.replace(/\/{2,}/g, "/").toLowerCase();
}

type LoggedRequest = Pick<FastifyRequest, "url" | "routeOptions">;

/** Whether the request is to one of the quiet routes above, by its pattern or its URL. */
export function isQuietRequest(request: LoggedRequest): boolean {
  const pattern = request.routeOptions?.url;
  return (pattern !== undefined && QUIET_PATH.test(pattern)) || QUIET_PATH.test(normalizedPath(request.url));
}

/**
 * The URL a request is logged under: the route pattern for the quiet routes
 * above (`/api/kroger/stores`, never a query string), and the URL
 * itself for every other route, as Fastify logs it by default.
 */
export function loggedUrl(request: LoggedRequest): string {
  if (!isQuietRequest(request)) return request.url;
  return request.routeOptions?.url ?? QUIET_UNMATCHED_URL;
}

/** Fastify's own `req` serializer, with the URL from `loggedUrl`. */
function serializeRequest(request: FastifyRequest) {
  return {
    method: request.method,
    url: loggedUrl(request),
    version: [request.headers?.["accept-version"]].flat()[0],
    host: request.host,
    remoteAddress: request.ip,
    remotePort: request.socket?.remotePort,
  };
}

/**
 * The app's logger options: `logger` as given (true for Fastify's defaults,
 * or an options object such as a test's stream), with the request serializer
 * above. False stays off.
 */
export function loggerOptions(logger: FastifyServerOptions["logger"]): FastifyServerOptions["logger"] {
  if (!logger) return false;
  const base = logger === true ? {} : logger;
  return { ...base, serializers: { ...base.serializers, req: serializeRequest } };
}

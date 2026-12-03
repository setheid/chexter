import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { isChoosableKrogerChain } from "@todo-app/shared";
import {
  findStoresQuerySchema,
  findStoresResponseSchema,
  krogerStoreResponseSchema,
  NO_TIMEZONE_REASON,
  setKrogerStoreRequestSchema,
  STORE_SEARCH_LIMIT,
  type KrogerStore,
  type KrogerStoreChoice,
} from "@todo-app/shared/kroger";

import { type KrogerClient, isKrogerError } from "../../lib/adapters/kroger";
import { registerNoStore } from "../../lib/cache-headers";
import { parseInput, sendError, sendNotFound } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { requireSession, sessionUserId } from "../auth/require-session";
import { getProfile, setKrogerLocationId } from "../profile/service";

export type KrogerRoutesOptions = { kroger: KrogerClient };

/**
 * Per signed-in user, not per address. Runs as a preHandler, after
 * requireSession has named the user; each route counts separately. Counts
 * live in memory, so a restart starts them again.
 */
const PER_USER = {
  hook: "preHandler",
  keyGenerator: (request: FastifyRequest) => `user:${sessionUserId(request).toHexString()}`,
} as const;

/**
 * Searching and saving are setup: a person searches their ZIP, perhaps a
 * neighbor's, and saves a store, a few times at most. 20 a day each is
 * plenty for that, and caps what one user can spend from the Locations
 * budget every user shares (1,200 a day by default).
 */
const SETUP_DAILY_LIMIT = { ...PER_USER, max: 20, timeWindow: "1 day" } as const;

/**
 * Showing the user's own store happens on every Preferences visit, so it's
 * limited only against hammering. The cache keeps the store an hour, so it
 * costs at most 24 Locations calls a user a day however often it's asked.
 */
const VIEW_RATE_LIMIT = { ...PER_USER, max: 10, timeWindow: "1 minute" } as const;

/**
 * How many records `GET /stores` asks Kroger for. The adapter drops
 * facilities after Kroger's limit applies, and this route drops chains whose
 * cart isn't Kroger's, so asking for only the STORE_SEARCH_LIMIT it shows can
 * leave few or none: T2's smoke test found 10 records near a downtown ZIP
 * holding 4 stores.
 */
const STORE_SEARCH_FETCH_LIMIT = 2 * STORE_SEARCH_LIMIT;

const STORE_NOT_FOUND = "Kroger doesn't list that store";
const NO_STORE_CHOSEN = "No Kroger store chosen";
const NOT_KROGER_CART_REASON = "This store's chain doesn't use Kroger's cart";
const BUSY_MESSAGE = "Store search is busy; try again later";
const UNAVAILABLE_MESSAGE = "Kroger isn't answering right now; try again later";
const REFUSED_MESSAGE = "Kroger couldn't answer that request";

/**
 * Why a store can't be chosen, or null when it can. A chain whose cart isn't
 * Kroger's is left out of search results altogether; a store with no time
 * zone is listed but can't be chosen, since sale dates are days in its zone.
 */
function unselectableReason(store: KrogerStore): string | null {
  if (!isChoosableKrogerChain(store.chain)) return NOT_KROGER_CART_REASON;
  if (store.timezone === null) return NO_TIMEZONE_REASON;
  return null;
}

function toChoice(store: KrogerStore): KrogerStoreChoice {
  const reason = unselectableReason(store);
  return { ...store, selectable: reason === null, reason };
}

/**
 * A Kroger failure as a reply. Only the kind is logged: never the ZIP, the
 * store id or Kroger's answer.
 *
 * `badRequest` is a 502, not a 400: the routes check every input's shape
 * before asking, and Kroger answers a well-formed ZIP it doesn't know with an
 * empty list (checked against the live API for 00000 and 99999, 2026-12-03),
 * so a refusal means this server sent something Kroger won't take. Retrying
 * won't help, so the message doesn't suggest it.
 */
function sendKrogerFailure(request: FastifyRequest, reply: FastifyReply, error: unknown): FastifyReply {
  if (!isKrogerError(error)) throw error;
  request.log.warn({ krogerError: error.kind }, "Kroger store lookup failed");
  switch (error.kind) {
    case "budget":
      return sendError(reply, 503, BUSY_MESSAGE);
    case "rateLimited":
      if (error.retryAfterMs !== undefined) reply.header("retry-after", Math.ceil(error.retryAfterMs / 1000));
      return sendError(reply, 503, BUSY_MESSAGE);
    case "unavailable":
      return sendError(reply, 503, UNAVAILABLE_MESSAGE);
    case "badRequest":
      return sendError(reply, 502, REFUSED_MESSAGE);
  }
}

/**
 * Store lookup (Phase 5 T3), registered at /kroger only when KROGER_MODE
 * isn't off, so every route here is a 404 while it is.
 *
 * Nothing about a store is stored but its id, on the profile; its name and
 * address come through the adapter's in-memory cache each time they're
 * shown. Every reply is no-store, so neither the browser nor the service
 * worker keeps Kroger's data. The ZIP and the store id are never logged: the
 * handlers log only failure kinds, and app.ts logs these routes by pattern,
 * not URL. No URL carries a store id: `GET /store` reads it from the profile.
 */
export async function registerKrogerRoutes(app: FastifyInstance, options: KrogerRoutesOptions): Promise<void> {
  const { kroger } = options;
  registerNoStore(app);
  app.addHook("preHandler", requireSession);

  app.get("/stores", { config: { rateLimit: SETUP_DAILY_LIMIT } }, async (request, reply) => {
    const query = parseInput(reply, findStoresQuerySchema, request.query);
    if (!query) {
      return reply;
    }

    let stores: KrogerStore[];
    try {
      stores = await kroger.findStores({ zip: query.zip, limit: STORE_SEARCH_FETCH_LIMIT });
    } catch (error) {
      return sendKrogerFailure(request, reply, error);
    }
    const choices = stores
      .filter((store) => isChoosableKrogerChain(store.chain))
      .slice(0, STORE_SEARCH_LIMIT)
      .map(toChoice);
    return reply.send(findStoresResponseSchema.parse({ stores: choices }));
  });

  // The user's own store, for showing it. Only that one: a route that took
  // any id would let one user spend the shared budget on cache misses.
  app.get("/store", { config: { rateLimit: VIEW_RATE_LIMIT } }, async (request, reply) => {
    const { krogerLocationId } = await getProfile(sessionUserId(request), logSkipped(request));
    if (krogerLocationId === null) {
      return sendNotFound(reply, NO_STORE_CHOSEN);
    }

    let store: KrogerStore | null;
    try {
      store = await kroger.getStore(krogerLocationId);
    } catch (error) {
      return sendKrogerFailure(request, reply, error);
    }
    if (!store) {
      return sendNotFound(reply, STORE_NOT_FOUND);
    }
    return reply.send(krogerStoreResponseSchema.parse({ store }));
  });

  app.put("/store", { config: { rateLimit: SETUP_DAILY_LIMIT } }, async (request, reply) => {
    const body = parseInput(reply, setKrogerStoreRequestSchema, request.body);
    if (!body) {
      return reply;
    }

    let store: KrogerStore | null;
    try {
      store = await kroger.getStore(body.locationId);
    } catch (error) {
      return sendKrogerFailure(request, reply, error);
    }
    if (!store) {
      return sendNotFound(reply, STORE_NOT_FOUND);
    }
    const reason = unselectableReason(store);
    if (reason !== null) {
      return sendError(reply, 400, reason);
    }

    await setKrogerLocationId(sessionUserId(request), store.locationId);
    return reply.send(krogerStoreResponseSchema.parse({ store }));
  });

  app.delete("/store", async (request, reply) => {
    await setKrogerLocationId(sessionUserId(request), null);
    return reply.code(204).send();
  });
}

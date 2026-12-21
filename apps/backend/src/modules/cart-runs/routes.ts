/**
 * `/api/cart-runs` (Phase 7 T4): building the user's Groceries list into a
 * Kroger cart run, reading it, and reviewing it. Registered only while Kroger
 * is on, so every path here is a 404 while KROGER_MODE is off. Every answer
 * is `no-store`: Kroger's products and prices stay out of the browser's and
 * the service worker's caches.
 *
 * - `POST /` `{ weekOf, includeOtherStores }` → 202 with the run `building`,
 *   built in the background; the screen polls `GET /:id`. Its refusals that
 *   need no body are in `onRequest` (CLAUDE.md, "Limiting requests"), in this
 *   order: the session; the route's rate limit, so a request over it costs no
 *   Kroger call; Kroger turned off; no store; and last the store itself
 *   (cached an hour), the only one that may call Kroger.
 * - `GET /current`: the run the cart view opens on.
 * - `GET /:id`: what the screen polls while a run builds.
 * - `PATCH /:id/lines/:lineId` → `{ line, estimatedTotal }`: one review action.
 * - `POST /:id/lines/:lineId/search` `{ term }` → `{ line, estimatedTotal }`.
 *   Refused in `onRequest`, after the session and its rate limit, for a user
 *   who turned Kroger off.
 * - `DELETE /:id`: a run no send has started.
 * - `POST /:id/send` `{ requestId, lineIds?, again?, sentBefore? }` → 202
 *   with the run `sending` (T5), sent in the background; the screen polls
 *   `GET /:id`. Only while the cart sign-in is on. Its refusals that need no
 *   body are in `onRequest`, after the session: its rate limit, Kroger turned
 *   off, no Kroger link or one that needs signing in again (409 with a
 *   `code`), and the run: not there, the server closing (503), or building or
 *   failed.
 *   Whether a run sending or sent is a retry depends on the body's
 *   `requestId`, so those are refused in the handler.
 * - `POST /:id/mark-done` `{ today }` → `{ completed }`: completes the tasks
 *   of the lines Kroger added (T5). The run not there, still sending, or never
 *   sent is refused in `onRequest`.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ObjectId } from "mongodb";

import {
  buildCartRunRequestSchema,
  CART_LINE_ID_MAX_LENGTH,
  cartLineResponseSchema,
  cartRunResponseSchema,
  cartSendRefusalSchema,
  currentCartRunResponseSchema,
  markCartRunDoneRequestSchema,
  markCartRunDoneResponseSchema,
  searchCartLineRequestSchema,
  sendCartRunRequestSchema,
  updateCartLineRequestSchema,
  type CartSendRefusal,
} from "@todo-app/shared/cart-runs";
import type { KrogerStore } from "@todo-app/shared/kroger";
import type { Profile } from "@todo-app/shared/profile";
import { KROGER_TURNED_OFF_MESSAGE } from "@todo-app/shared/recipe-deals";

import type { KrogerClient } from "../../lib/adapters/kroger";
import { registerNoStore } from "../../lib/cache-headers";
import { parseInput, parseObjectId, sendError, sendFieldRefusal, sendNotFound } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { sendLimitReached } from "../../lib/user-limits";
import { requireSession, sessionUserId } from "../auth/require-session";
import { getSessionIdentity } from "../auth/session";
import { getProfile } from "../profile/service";
import type { KrogerConnections } from "../kroger/connection";
import { sendKrogerFailure } from "../kroger/replies";
import { LINE_NOT_FOUND_MESSAGE, RUN_NOT_FOUND_MESSAGE, type CartRuns, type LineResult } from "./service";

/** Builds a user may start in an hour, refused or not: each can cost up to 100 searches. */
export const CART_BUILDS_HOURLY_LIMIT = 10;
/** Searches from review a user may make in an hour. */
export const CART_SEARCHES_HOURLY_LIMIT = 30;
/** Sends a user may start in an hour, refused or not (T5): each can make a cart call per line, and refresh a token. */
export const CART_SENDS_HOURLY_LIMIT = 10;

export const NO_STORE_MESSAGE = "Choose your Kroger store in Preferences first.";
export const STORE_NOT_LISTED_MESSAGE = "Kroger no longer lists your store. Choose another in Preferences.";
export const NO_TIMEZONE_MESSAGE =
  "Kroger doesn't list your store's time zone, which the cart needs for sale dates. Choose another in Preferences.";
export const NO_PICKUP_MESSAGE = "Your store doesn't offer pickup. Choose another in Preferences.";
export const NOTHING_TO_BUILD_MESSAGE = "Nothing on your Groceries list is bought at Kroger";
export const NOT_LINKED_MESSAGE = "Connect Kroger to send your cart.";
export const NEEDS_RELINK_MESSAGE = "Kroger needs you to sign in again. Reconnect Kroger to send your cart.";
const BUSY_MESSAGE = "Kroger is busy. Try again in a few minutes.";

export type CartRunRoutesOptions = {
  cartRuns: CartRuns;
  kroger: KrogerClient;
  /** The cart sign-in (T2); null while it's off, and there's no send route (404). */
  connections: KrogerConnections | null;
};

type RunParams = { id: string };
type LineParams = { id: string; lineId: string };

export async function registerCartRunRoutes(
  app: FastifyInstance,
  { cartRuns, kroger, connections }: CartRunRoutesOptions,
) {
  registerNoStore(app);
  app.addHook("onRequest", requireSession);

  /**
   * Per user, keyed through getSessionIdentity (the session requireSession
   * already looked up), and run in `onRequest`, before the body is read.
   * createRateLimit, so the API-wide limiter's count doesn't switch it off.
   */
  function hourlyLimit(name: string, max: number, words: string) {
    const check = app.createRateLimit({
      timeWindow: "1 hour",
      max,
      keyGenerator: async (request) => {
        const identity = await getSessionIdentity(request);
        return `${name}:user:${identity?.user._id.toHexString() ?? "none"}`;
      },
    });
    return async (request: FastifyRequest, reply: FastifyReply) => {
      const limit = await check(request);
      if (limit.isAllowed || !limit.isExceeded) return;
      const minutes = Math.max(1, Math.ceil(limit.ttlInSeconds / 60));
      reply.header("retry-after", limit.ttlInSeconds);
      return sendError(
        reply,
        429,
        `${words} ${max} times an hour. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
      );
    };
  }

  const buildLimit = hourlyLimit("cart-builds", CART_BUILDS_HOURLY_LIMIT, "A Kroger cart can be built");
  const searchLimit = hourlyLimit("cart-searches", CART_SEARCHES_HOURLY_LIMIT, "Kroger can be searched");
  const sendLimit = hourlyLimit("cart-sends", CART_SENDS_HOURLY_LIMIT, "A cart can be sent to Kroger");

  /** The profile and store a build's checks read, for its handler. */
  const checked = new WeakMap<FastifyRequest, { profile: Profile; store: KrogerStore }>();

  /**
   * The build's refusals that need the profile and the store, never the
   * body: Kroger turned off, no store, and the store as Kroger lists it now
   * (unlisted, no time zone, or no pickup: the cart is pickup only).
   */
  async function checkStore(request: FastifyRequest, reply: FastifyReply) {
    const profile = await getProfile(sessionUserId(request), logSkipped(request));
    if (profile.krogerOptOut) return sendError(reply, 409, KROGER_TURNED_OFF_MESSAGE);
    if (profile.krogerLocationId === null) return sendError(reply, 409, NO_STORE_MESSAGE);
    let store: KrogerStore | null;
    try {
      store = await kroger.getStore(profile.krogerLocationId);
    } catch (error) {
      return sendKrogerFailure(request, reply, error, {
        logMessage: "Kroger store lookup failed for a cart build",
        busyMessage: BUSY_MESSAGE,
      });
    }
    if (!store) return sendError(reply, 409, STORE_NOT_LISTED_MESSAGE);
    if (store.timezone === null) return sendError(reply, 409, NO_TIMEZONE_MESSAGE);
    if (store.pickup === false) return sendError(reply, 409, NO_PICKUP_MESSAGE);
    checked.set(request, { profile, store });
  }

  /** A search from review calls Kroger, so it's refused, before the body is read, for a user who turned Kroger off. */
  async function checkKrogerOn(request: FastifyRequest, reply: FastifyReply) {
    const profile = await getProfile(sessionUserId(request), logSkipped(request));
    if (profile.krogerOptOut) return sendError(reply, 409, KROGER_TURNED_OFF_MESSAGE);
  }

  /** A refused send, with its code and count when the screen acts on them. */
  function sendRefusal(reply: FastifyReply, status: number, refusal: CartSendRefusal) {
    return reply.code(status).send(cartSendRefusalSchema.parse(refusal));
  }

  /**
   * A send's refusals that need the session's user, never the body: Kroger
   * turned off, and no Kroger link, or one that needs signing in again (which
   * `getConnection` also marks when its tokens no longer open).
   */
  async function checkLinked(request: FastifyRequest, reply: FastifyReply) {
    const userId = sessionUserId(request);
    const profile = await getProfile(userId, logSkipped(request));
    if (profile.krogerOptOut) return sendError(reply, 409, KROGER_TURNED_OFF_MESSAGE);
    const connection = await connections!.getConnection(userId, request.log);
    if (connection.status === "none") {
      return sendRefusal(reply, 409, { message: NOT_LINKED_MESSAGE, code: "notLinked" });
    }
    if (connection.status === "needsRelink") {
      return sendRefusal(reply, 409, { message: NEEDS_RELINK_MESSAGE, code: "needsRelink" });
    }
  }

  /** The run id a send's or mark-done's `onRequest` checked, for its handler. */
  const checkedRun = new WeakMap<FastifyRequest, ObjectId>();

  /**
   * A send's or mark-done's refusals about the run, which need no body
   * (`refusalBeforeBody`): an id that names no run, a run not there or
   * another user's, and one the request can't act on.
   */
  function checkRun(request: "send" | "markDone") {
    return async (req: FastifyRequest<{ Params: RunParams }>, reply: FastifyReply) => {
      const id = parseObjectId(reply, req.params.id);
      if (!id) return reply;
      const refusal = await cartRuns.refusalBeforeBody(sessionUserId(req), id, request, req.log);
      if (refusal === "not-found") return sendNotFound(reply, RUN_NOT_FOUND_MESSAGE);
      if (refusal) return sendError(reply, refusal.status, refusal.message);
      checkedRun.set(req, id);
    };
  }

  function sendLineResult(reply: FastifyReply, result: LineResult) {
    if (result === "not-found") return sendNotFound(reply, RUN_NOT_FOUND_MESSAGE);
    if (result === "line-not-found") return sendNotFound(reply, LINE_NOT_FOUND_MESSAGE);
    if (result === "limit-reached") return sendLimitReached(reply, "itemSettings");
    if ("error" in result) return sendFieldRefusal(reply, result);
    if ("status" in result) return sendError(reply, result.status, result.message);
    return reply.send(cartLineResponseSchema.parse(result));
  }

  /** A line id as the server writes it, or null: anything else names no line. */
  function lineIdOf(lineId: string): string | null {
    return lineId.length > 0 && lineId.length <= CART_LINE_ID_MAX_LENGTH ? lineId : null;
  }

  app.post("/", { onRequest: [buildLimit, checkStore] }, async (request, reply) => {
    const body = parseInput(reply, buildCartRunRequestSchema, request.body);
    if (!body) return reply;
    const { profile, store } = checked.get(request)!;
    const started = await cartRuns.start(
      sessionUserId(request),
      { weekOf: body.weekOf, includeOtherStores: body.includeOtherStores ?? false, profile, store },
      request.log,
    );
    if (started === "nothing") return sendError(reply, 409, NOTHING_TO_BUILD_MESSAGE);
    return reply.code(202).send(cartRunResponseSchema.parse(started));
  });

  app.get("/current", async (request, reply) => {
    const run = await cartRuns.current(sessionUserId(request), request.log);
    return reply.send(currentCartRunResponseSchema.parse({ run }));
  });

  app.get<{ Params: RunParams }>("/:id", async (request, reply) => {
    const id = parseObjectId(reply, request.params.id);
    if (!id) return reply;
    const run = await cartRuns.get(sessionUserId(request), id, request.log);
    if (!run) return sendNotFound(reply, RUN_NOT_FOUND_MESSAGE);
    return reply.send(cartRunResponseSchema.parse({ run }));
  });

  app.patch<{ Params: LineParams }>("/:id/lines/:lineId", async (request, reply) => {
    const id = parseObjectId(reply, request.params.id);
    if (!id) return reply;
    const lineId = lineIdOf(request.params.lineId);
    if (!lineId) return sendNotFound(reply, LINE_NOT_FOUND_MESSAGE);
    const action = parseInput(reply, updateCartLineRequestSchema, request.body);
    if (!action) return reply;
    return sendLineResult(reply, await cartRuns.updateLine(sessionUserId(request), id, lineId, action, request.log));
  });

  app.post<{ Params: LineParams }>(
    "/:id/lines/:lineId/search",
    { onRequest: [searchLimit, checkKrogerOn] },
    async (request, reply) => {
      const id = parseObjectId(reply, request.params.id);
      if (!id) return reply;
      const lineId = lineIdOf(request.params.lineId);
      if (!lineId) return sendNotFound(reply, LINE_NOT_FOUND_MESSAGE);
      const body = parseInput(reply, searchCartLineRequestSchema, request.body);
      if (!body) return reply;
      let result: LineResult;
      try {
        result = await cartRuns.searchLine(sessionUserId(request), id, lineId, body.term, request.log);
      } catch (error) {
        return sendKrogerFailure(request, reply, error, {
          logMessage: "Kroger search failed for a cart line",
          busyMessage: BUSY_MESSAGE,
        });
      }
      return sendLineResult(reply, result);
    },
  );

  if (connections) {
    app.post<{ Params: RunParams }>(
      "/:id/send",
      { onRequest: [sendLimit, checkLinked, checkRun("send")] },
      async (request, reply) => {
        const id = checkedRun.get(request)!;
        const body = parseInput(reply, sendCartRunRequestSchema, request.body);
        if (!body) return reply;
        const result = await cartRuns.send(sessionUserId(request), id, body, request.log);
        if (result === "not-found") return sendNotFound(reply, RUN_NOT_FOUND_MESSAGE);
        if ("status" in result) {
          const { status, ...refusal } = result;
          return sendRefusal(reply, status, refusal);
        }
        return reply.code(202).send(cartRunResponseSchema.parse(result));
      },
    );
  }

  app.post<{ Params: RunParams }>("/:id/mark-done", { onRequest: checkRun("markDone") }, async (request, reply) => {
    const id = checkedRun.get(request)!;
    const body = parseInput(reply, markCartRunDoneRequestSchema, request.body);
    if (!body) return reply;
    const result = await cartRuns.markDone(sessionUserId(request), id, body.today, request.log);
    if (result === "not-found") return sendNotFound(reply, RUN_NOT_FOUND_MESSAGE);
    if ("status" in result) return sendError(reply, result.status, result.message);
    return reply.send(markCartRunDoneResponseSchema.parse(result));
  });

  app.delete<{ Params: RunParams }>("/:id", async (request, reply) => {
    const id = parseObjectId(reply, request.params.id);
    if (!id) return reply;
    const removed = await cartRuns.remove(sessionUserId(request), id);
    if (removed === "not-found") return sendNotFound(reply, RUN_NOT_FOUND_MESSAGE);
    if (removed === "sent") return sendError(reply, 409, "A cart that was sent to Kroger can't be deleted.");
    return reply.code(204).send();
  });
}

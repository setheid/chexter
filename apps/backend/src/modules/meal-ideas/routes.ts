/**
 * `/api/meal-ideas` (Phase 6 T6): the current batch of ideas, asking for a
 * new one, and feedback on an idea. Registered only while the model is on, so
 * every path here is a 404 while LLM_MODE is off.
 *
 * - `GET /` → the newest batch that hasn't expired, the week's allowance on
 *   it, and whether the month's budget is spent.
 * - `POST /` → 202 with the batch `writing`, written in the background. Its
 *   refusals need no body, so each is in `onRequest` (CLAUDE.md, "Limiting
 *   requests"): the route's own rate limit, a batch already being written
 *   (409), the week's allowance (429 until Monday 00:00 UTC), and the budget
 *   (429 until the month turns).
 * - `POST /:batchId/ideas/:ideaId/feedback` → the idea as it now is.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  ideaFeedbackRequestSchema,
  ideaRefSchema,
  mealIdeaBatchSchema,
  mealIdeaSchema,
  mealIdeasResponseSchema,
} from "@todo-app/shared/meal-ideas";

import { parseInput, sendError, sendFieldRefusal, sendNotFound } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { requireSession, sessionUserId } from "../auth/require-session";
import { getSessionIdentity } from "../auth/session";
import { NEVER_SUGGEST_FULL_MESSAGE, type MealIdeas } from "./service";

/** Batches a user may ask for in an hour, refused or not: the week's allowance is the real bound. */
export const MEAL_IDEAS_HOURLY_LIMIT = 10;

export type MealIdeasRoutesOptions = { mealIdeas: MealIdeas };

type FeedbackParams = { batchId: string; ideaId: string };

export async function registerMealIdeasRoutes(app: FastifyInstance, { mealIdeas }: MealIdeasRoutesOptions) {
  app.addHook("onRequest", requireSession);

  /**
   * Per user, keyed through getSessionIdentity (the session requireSession
   * already looked up), and run in `onRequest`, before the body is read.
   * createRateLimit, so the API-wide limiter's count doesn't switch it off.
   */
  const rateLimit = app.createRateLimit({
    timeWindow: "1 hour",
    max: MEAL_IDEAS_HOURLY_LIMIT,
    keyGenerator: async (request) => {
      const identity = await getSessionIdentity(request);
      return `meal-ideas:user:${identity?.user._id.toHexString() ?? "none"}`;
    },
  });

  /** Requests holding the user's writing slot, until the handler hands it to the batch or the request ends. */
  const holding = new WeakSet<FastifyRequest>();
  function letGo(request: FastifyRequest) {
    if (holding.delete(request)) mealIdeas.release(sessionUserId(request));
  }

  async function refuseEarly(request: FastifyRequest, reply: FastifyReply) {
    const limit = await rateLimit(request);
    if (!limit.isAllowed && limit.isExceeded) {
      const minutes = Math.max(1, Math.ceil(limit.ttlInSeconds / 60));
      reply.header("retry-after", limit.ttlInSeconds);
      return sendError(
        reply,
        429,
        `Ideas can be asked for ${MEAL_IDEAS_HOURLY_LIMIT} times an hour. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
      );
    }
    const userId = sessionUserId(request);
    // Taken before anything is awaited, so two requests at once can't both pass the checks below.
    if (!mealIdeas.reserve(userId)) return sendError(reply, 409, "Ideas are still being written");
    holding.add(request);
    try {
      const refusal = await mealIdeas.refusal(userId);
      if (refusal) {
        letGo(request);
        if (refusal.status === 429 && refusal.retryAfterSeconds) reply.header("retry-after", refusal.retryAfterSeconds);
        return sendError(reply, refusal.status, refusal.message);
      }
    } catch (error) {
      letGo(request);
      throw error;
    }
  }

  app.get("/", async (request, reply) => {
    const response = await mealIdeas.read(sessionUserId(request), logSkipped(request));
    return reply.send(mealIdeasResponseSchema.parse(response));
  });

  app.post(
    "/",
    {
      onRequest: refuseEarly,
      onResponse: (request, _reply, done) => {
        letGo(request);
        done();
      },
      onRequestAbort: (request, done) => {
        letGo(request);
        done();
      },
    },
    async (request, reply) => {
      // Aborted after the checks but before this ran: the slot is already given back.
      if (!holding.has(request)) return sendError(reply, 409, "Ideas are still being written");
      holding.delete(request);
      const batch = await mealIdeas.start(sessionUserId(request), request.log);
      return reply.code(202).send({ batch: mealIdeaBatchSchema.parse(batch) });
    },
  );

  app.post<{ Params: FeedbackParams }>("/:batchId/ideas/:ideaId/feedback", async (request, reply) => {
    const ref = ideaRefSchema.safeParse(request.params);
    if (!ref.success) return sendNotFound(reply, "Idea not found");
    const body = parseInput(reply, ideaFeedbackRequestSchema, request.body);
    if (!body) return reply;

    const result = await mealIdeas.feedback(sessionUserId(request), ref.data, body, logSkipped(request));
    if (result === "not-found") return sendNotFound(reply, "Idea not found");
    if (result === "never-full") return sendError(reply, 409, NEVER_SUGGEST_FULL_MESSAGE);
    if ("error" in result) return sendFieldRefusal(reply, result);
    return reply.send({ idea: mealIdeaSchema.parse(result) });
  });
}

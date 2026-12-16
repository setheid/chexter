/**
 * `/api/tastes` (Phase 6 T9): what Chexter has learned, for Preferences'
 * "Meal ideas" section. Registered only while the model is on, as the meal
 * ideas are, so every path here is a 404 while LLM_MODE is off.
 *
 * - `GET /` → likes, dislikes and the never-suggest list, in words.
 * - `POST /forget` `{ kind, key }` → forgets a taste, and for an ingredient
 *   the proteins only it stands for (a 409 past `FORGOTTEN_TASTES_MAX`).
 * - `POST /unforget` `{ kind, key }` → Undo: undoes its last forget, and
 *   that of what was forgotten with it, putting back an earlier forget.
 * - `DELETE /never-suggest` `{ kind, key }` → takes one off the list.
 * - `POST /never-suggest` `{ kind, key }` → Undo: puts it back (a 409 past
 *   `NEVER_SUGGEST_MAX`).
 *
 * Each change answers with the whole section, so the screen needs no second
 * request to show what changed.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  FORGOTTEN_TASTES_FULL_MESSAGE,
  learnedTastesResponseSchema,
  neverSuggestRequestSchema,
  tasteRequestSchema,
} from "@todo-app/shared/learned-tastes";

import { parseInput, sendError } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { requireSession, sessionUserId } from "../auth/require-session";
import { addNeverSuggest, NEVER_SUGGEST_FULL_MESSAGE } from "../meal-ideas/service";
import { forgetTaste, readLearnedTastes, removeNeverSuggest, unforgetTaste } from "./service";

export async function registerTastesRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", requireSession);

  /** The whole section, as `GET` answers it. */
  async function sendTastes(request: FastifyRequest, reply: FastifyReply) {
    const tastes = await readLearnedTastes(sessionUserId(request), logSkipped(request));
    return reply.send(learnedTastesResponseSchema.parse(tastes));
  }

  app.get("/", sendTastes);

  app.post("/forget", async (request, reply) => {
    const body = parseInput(reply, tasteRequestSchema, request.body);
    if (!body) return reply;

    if ((await forgetTaste(sessionUserId(request), body, logSkipped(request))) === "full") {
      return sendError(reply, 409, FORGOTTEN_TASTES_FULL_MESSAGE);
    }
    return sendTastes(request, reply);
  });

  app.post("/unforget", async (request, reply) => {
    const body = parseInput(reply, tasteRequestSchema, request.body);
    if (!body) return reply;

    await unforgetTaste(sessionUserId(request), body);
    return sendTastes(request, reply);
  });

  app.delete("/never-suggest", async (request, reply) => {
    const body = parseInput(reply, neverSuggestRequestSchema, request.body);
    if (!body) return reply;

    await removeNeverSuggest(sessionUserId(request), body);
    return sendTastes(request, reply);
  });

  app.post("/never-suggest", async (request, reply) => {
    const body = parseInput(reply, neverSuggestRequestSchema, request.body);
    if (!body) return reply;

    if ((await addNeverSuggest(sessionUserId(request), body)) === "full") {
      return sendError(reply, 409, NEVER_SUGGEST_FULL_MESSAGE);
    }
    return sendTastes(request, reply);
  });
}

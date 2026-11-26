import type { FastifyInstance } from "fastify";

import { profileSchema, recurrenceDismissalRequestSchema, updateProfileRequestSchema } from "@todo-app/shared/profile";

import { parseInput } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { requireSession, sessionUserId } from "../auth/require-session";
import { dismissRecurrence, getProfile, updateProfile } from "./service";

export async function registerProfileRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireSession);

  app.get("/", async (request, reply) => {
    return reply.send(profileSchema.parse(await getProfile(sessionUserId(request), logSkipped(request))));
  });

  app.patch("/", async (request, reply) => {
    const body = parseInput(reply, updateProfileRequestSchema, request.body);
    if (!body) {
      return reply;
    }

    return reply.send(profileSchema.parse(await updateProfile(sessionUserId(request), body, logSkipped(request))));
  });

  // "Don't ask again" on a repeat suggestion (T10). Its own endpoint, since
  // PATCH is strict and the list isn't edited as a whole.
  app.post("/recurrence-dismissals", async (request, reply) => {
    const body = parseInput(reply, recurrenceDismissalRequestSchema, request.body);
    if (!body) {
      return reply;
    }

    await dismissRecurrence(sessionUserId(request), body.titleKey);
    return reply.code(204).send();
  });
}

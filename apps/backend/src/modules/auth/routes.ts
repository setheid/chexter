import type { FastifyInstance } from "fastify";

import {
  authClaimRequestSchema,
  authErrorResponseSchema,
  authSessionResponseSchema,
} from "@todo-app/shared";

import { env } from "../../config/env";
import { parseInput } from "../../lib/http";
import { clearSession, createSession, getSession } from "./session";

export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
  app.get("/session", async (request, reply) => {
    const session = await getSession(request);
    const payload = authSessionResponseSchema.parse({
      authenticated: Boolean(session),
      expiresAt: session ? session.expiresAt.toISOString() : null,
    });

    reply.send(payload);
  });

  app.post("/claim", async (request, reply) => {
    const body = parseInput(reply, authClaimRequestSchema, request.body);
    if (!body) {
      return;
    }

    if (body.pass !== env.AUTH_PASSCODE) {
      reply.code(401).send(authErrorResponseSchema.parse({ message: "Invalid passcode" }));
      return;
    }

    const expiresAt = await createSession(reply);
    reply.send(authSessionResponseSchema.parse({ authenticated: true, expiresAt }));
  });

  app.post("/logout", async (request, reply) => {
    await clearSession(request, reply);
    reply.send(authSessionResponseSchema.parse({ authenticated: false, expiresAt: null }));
  });
}
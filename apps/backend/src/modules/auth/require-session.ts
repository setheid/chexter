import type { FastifyReply, FastifyRequest } from "fastify";

import { getSession } from "./session";

/**
 * preHandler hook: register once per protected module with
 * `app.addHook("preHandler", requireSession)`. Replies 401 and short-circuits
 * the route when no valid session cookie is present.
 */
export async function requireSession(request: FastifyRequest, reply: FastifyReply) {
  const session = await getSession(request);
  if (!session) {
    return reply.code(401).send({ message: "Unauthorized" });
  }
}

import type { UserRole } from "@todo-app/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ObjectId } from "mongodb";

import { getSessionIdentity } from "./session";

declare module "fastify" {
  interface FastifyRequest {
    /**
     * The signed-in user, set by requireSession. null on routes without it,
     * and (until T9) for legacy passcode sessions, which have no user.
     */
    userId: ObjectId | null;
    userRole: UserRole | null;
  }
}

/** Declare the request fields requireSession fills. Call once on the root instance. */
export function decorateSessionRequest(app: FastifyInstance): void {
  app.decorateRequest("userId", null);
  app.decorateRequest("userRole", null);
}

/**
 * preHandler hook: register once per protected module with
 * `app.addHook("preHandler", requireSession)`. Replies 401 and short-circuits
 * the route unless the cookie names a live session whose user still exists
 * and is active. Attaches `request.userId` and `request.userRole`.
 *
 * Until T9, sessions without a userId (legacy /auth/claim) are still accepted
 * and leave both fields null.
 */
export async function requireSession(request: FastifyRequest, reply: FastifyReply) {
  const identity = await getSessionIdentity(request);
  if (!identity) {
    return reply.code(401).send({ message: "Unauthorized" });
  }
  request.userId = identity.user?._id ?? null;
  request.userRole = identity.user?.role ?? null;
}

/**
 * preHandler hook, registered after requireSession: replies 403 unless the
 * signed-in user is an admin. A legacy passcode session is not an admin.
 */
export async function requireAdmin(request: FastifyRequest, reply: FastifyReply) {
  if (request.userRole !== "admin") {
    return reply.code(403).send({ message: "Forbidden" });
  }
}

/**
 * The signed-in user's id, for handlers behind a guard that already rejects
 * requests without one (requireAdmin today). Hooks can't narrow the request
 * type, so this is the one place that turns "guard ran" into a non-null id; a
 * route registered without such a guard fails loudly here rather than
 * querying with a null user.
 */
export function sessionUserId(request: FastifyRequest): ObjectId {
  if (!request.userId) {
    throw new Error(`${request.method} ${request.routeOptions.url} reached without a signed-in user`);
  }
  return request.userId;
}

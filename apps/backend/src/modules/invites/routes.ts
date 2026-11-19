import type { FastifyInstance } from "fastify";

import { createInviteResponseSchema, type ListInvitesResponse } from "@todo-app/shared";

import { registerNoStore } from "../../lib/cache-headers";
import { type IdParams, parseObjectId, sendError, sendNotFound } from "../../lib/http";
import { requireAdmin, requireSession, sessionUserId } from "../auth/require-session";
import { createInvite, listInvites, revokeInvite } from "./service";

export type InviteRoutesOptions = {
  /**
   * FRONTEND_ORIGIN as buildApp already reduced it (scheme://host[:port]), the
   * same value the CSRF check uses.
   */
  frontendOrigin: string;
};

// Per client IP. Generous for a person clicking "create invite", but a stolen
// admin cookie or a runaway retry loop can't mint live signup links unchecked.
const CREATE_INVITE_RATE_LIMIT = { max: 10, timeWindow: "1 minute" } as const;

/**
 * The link an admin copies to a friend. The token goes in the URL fragment,
 * which browsers never send to any server, so it stays out of the static
 * host's and the API's request logs. "/signup" is an absolute path, so any
 * path or query on `frontendOrigin` is replaced, not appended to.
 */
export function inviteUrl(token: string, frontendOrigin: string): string {
  const url = new URL("/signup", frontendOrigin);
  url.hash = `invite=${token}`;
  return url.toString();
}

/**
 * Admin-only invite management, registered at /invites, and only while
 * SIGNUP_ENABLED is on (404 otherwise). An admin sees and revokes only the
 * invites they created; anyone else's reads as not found.
 *
 * The create response carries the raw token, once. Fastify never logs
 * response bodies, and the service stores only the token's hash. Every
 * response is no-store, since invites carry signup links.
 */
export async function registerInviteRoutes(app: FastifyInstance, options: InviteRoutesOptions): Promise<void> {
  registerNoStore(app);
  app.addHook("preHandler", requireSession);
  app.addHook("preHandler", requireAdmin);

  app.post("/", { config: { rateLimit: CREATE_INVITE_RATE_LIMIT } }, async (request, reply) => {
    const invite = await createInvite(sessionUserId(request));
    return reply.code(201).send(
      createInviteResponseSchema.parse({
        id: invite.id.toHexString(),
        url: inviteUrl(invite.token, options.frontendOrigin),
        expiresAt: invite.expiresAt.toISOString(),
      }),
    );
  });

  app.get("/", async (request, reply) => {
    // Validated row by row in the service: one odd row is left out (and
    // logged) instead of turning the whole list into a 500.
    const body: ListInvitesResponse = { invites: await listInvites(sessionUserId(request), { log: request.log }) };
    return reply.send(body);
  });

  app.delete<{ Params: IdParams }>("/:id", async (request, reply) => {
    const id = parseObjectId(reply, request.params.id);
    if (!id) {
      return reply;
    }

    const result = await revokeInvite(id, sessionUserId(request));
    switch (result) {
      case "revoked":
        return reply.code(204).send();
      case "used":
        return sendError(reply, 409, "This invite has already been used");
      case "not_found":
        return sendNotFound(reply, "Invite not found");
      default: {
        // A new RevokeInviteResult fails to compile here instead of leaving
        // the request without a reply.
        const unhandled: never = result;
        throw new Error(`Unhandled revoke result: ${String(unhandled)}`);
      }
    }
  });
}

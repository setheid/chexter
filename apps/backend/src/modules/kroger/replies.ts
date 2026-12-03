/**
 * What the Kroger routes share: per-user rate limits, and how a Kroger
 * failure becomes a reply.
 */
import type { FastifyReply, FastifyRequest } from "fastify";

import { isKrogerError } from "../../lib/adapters/kroger";
import { sendError } from "../../lib/http";
import { sessionUserId } from "../auth/require-session";

/**
 * Per signed-in user, not per address. Runs as a preHandler, after
 * requireSession has named the user; each route counts separately. Counts
 * live in memory, so a restart starts them again.
 */
export const PER_USER = {
  hook: "preHandler",
  keyGenerator: (request: FastifyRequest) => `user:${sessionUserId(request).toHexString()}`,
} as const;

export const UNAVAILABLE_MESSAGE = "Kroger isn't answering right now; try again later";
export const REFUSED_MESSAGE = "Kroger couldn't answer that request";

/**
 * A Kroger failure as a reply. Only the kind is logged: never the ZIP, the
 * store id, a search term or Kroger's answer. `busyMessage` is the route's
 * words for a spent budget or Kroger's rate limit.
 *
 * `badRequest` is a 502, not a 400: the routes check every input's shape
 * before asking, and Kroger answers a well-formed ZIP it doesn't know with an
 * empty list (checked against the live API for 00000 and 99999, 2026-12-03),
 * so a refusal means this server sent something Kroger won't take. Retrying
 * won't help, so the message doesn't suggest it.
 */
export function sendKrogerFailure(
  request: FastifyRequest,
  reply: FastifyReply,
  error: unknown,
  { logMessage, busyMessage }: { logMessage: string; busyMessage: string },
): FastifyReply {
  if (!isKrogerError(error)) throw error;
  request.log.warn({ krogerError: error.kind }, logMessage);
  switch (error.kind) {
    case "budget":
      return sendError(reply, 503, busyMessage);
    case "rateLimited":
      if (error.retryAfterMs !== undefined) reply.header("retry-after", Math.ceil(error.retryAfterMs / 1000));
      return sendError(reply, 503, busyMessage);
    case "unavailable":
      return sendError(reply, 503, UNAVAILABLE_MESSAGE);
    case "badRequest":
      return sendError(reply, 502, REFUSED_MESSAGE);
  }
}

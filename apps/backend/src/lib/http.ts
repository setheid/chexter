import { ObjectId } from "mongodb";
import type { FastifyReply } from "fastify";
import type { ZodType } from "zod";

// Route handlers are async, and every branch must return the reply it sent
// (`return reply.send(...)`, `return sendError(...)`, or `return reply` after
// a helper below replied). If a handler resolves `undefined`, Fastify sends
// again whenever the response hasn't been written yet. A body that
// @fastify/compress is still streaming is exactly that case, so it goes out
// empty.

/** Parse `input`, or reply 400 and return null. On null, the handler returns `reply`. */
export function parseInput<T>(reply: FastifyReply, schema: ZodType<T>, input: unknown): T | null {
  const parsed = schema.safeParse(input);

  if (!parsed.success) {
    reply.code(400).send({ message: "Invalid request", issues: parsed.error.flatten() });
    return null;
  }

  return parsed.data;
}

/** Route params for `/:id`: `app.patch<{ Params: IdParams }>("/:id", ...)`. */
export type IdParams = { id: string };

/** Parse a route id, or reply 400 and return null. On null, the handler returns `reply`. */
export function parseObjectId(reply: FastifyReply, id: string): ObjectId | null {
  if (!ObjectId.isValid(id)) {
    reply.code(400).send({ message: "Invalid id" });
    return null;
  }

  return new ObjectId(id);
}

/** Reply with an error status and the standard `{ message }` body. */
export function sendError(reply: FastifyReply, status: number, message: string): FastifyReply {
  return reply.code(status).send({ message });
}

export function sendNotFound(reply: FastifyReply, message: string): FastifyReply {
  return sendError(reply, 404, message);
}

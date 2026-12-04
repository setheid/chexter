import { ObjectId } from "mongodb";
import type { FastifyReply } from "fastify";
import type { ZodType } from "zod";

// Route handlers are async, and every branch must return the reply it sent
// (`return reply.send(...)`, `return sendError(...)`, or `return reply` after
// a helper below replied). If a handler resolves `undefined`, Fastify sends
// again whenever the response hasn't been written yet. A body that
// @fastify/compress is still streaming is exactly that case, so it goes out
// empty.

/** A request validation error: its field's dotted path ("productTypeRules.1.avoidTags"; "" for the whole body) and message. */
export type InputIssue = { path: string; message: string };

/**
 * Parse `input`, or reply 400 with each issue on its full path and return
 * null. On null, the handler returns `reply`.
 */
export function parseInput<T>(reply: FastifyReply, schema: ZodType<T>, input: unknown): T | null {
  const parsed = schema.safeParse(input);

  if (!parsed.success) {
    const issues: InputIssue[] = parsed.error.issues.map((issue) => ({
      path: issue.path.map(String).join("."),
      message: issue.message,
    }));
    reply.code(400).send({ message: "Invalid request", issues });
    return null;
  }

  return parsed.data;
}

/**
 * A service's refusal of one field, for a check the request schema can't make
 * (it depends on stored data). Its route sends it with sendFieldRefusal, in
 * the shape parseInput's 400 has, so a form shows either on its field.
 */
export type FieldRefusal = { error: "invalid"; path: string; message: string };

export function refuseField(path: string, message: string): FieldRefusal {
  return { error: "invalid", path, message };
}

export function sendFieldRefusal(reply: FastifyReply, { path, message }: FieldRefusal): FastifyReply {
  const issues: InputIssue[] = [{ path, message }];
  return reply.code(400).send({ message: "Invalid request", issues });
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

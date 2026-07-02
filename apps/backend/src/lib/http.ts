import { ObjectId } from "mongodb";
import type { FastifyReply } from "fastify";
import type { ZodType } from "zod";

export function parseInput<T>(reply: FastifyReply, schema: ZodType<T>, input: unknown): T | null {
  const parsed = schema.safeParse(input);

  if (!parsed.success) {
    reply.code(400).send({ message: "Invalid request", issues: parsed.error.flatten() });
    return null;
  }

  return parsed.data;
}

export function parseObjectId(reply: FastifyReply, id: string): ObjectId | null {
  if (!ObjectId.isValid(id)) {
    reply.code(400).send({ message: "Invalid id" });
    return null;
  }

  return new ObjectId(id);
}

export function sendNotFound(reply: FastifyReply, message: string): void {
  reply.code(404).send({ message });
}

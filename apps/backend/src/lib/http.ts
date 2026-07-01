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
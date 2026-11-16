import type { FastifyInstance } from "fastify";

import {
  createBucketRequestSchema,
  listBucketsResponseSchema,
  updateBucketRequestSchema,
} from "@todo-app/shared";

import { parseInput, parseObjectId, sendNotFound } from "../../lib/http";
import { requireSession, sessionUserId } from "../auth/require-session";
import { createBucket, deleteBucket, listBuckets, updateBucket } from "./service";

const DUPLICATE_NAME_MESSAGE = "A bucket with that name already exists";

export async function registerBucketRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireSession);

  app.get("/", async (request, reply) => {
    return reply.send(listBucketsResponseSchema.parse({ buckets: await listBuckets(sessionUserId(request)) }));
  });

  app.post("/", async (request, reply) => {
    const body = parseInput(reply, createBucketRequestSchema, request.body);
    if (!body) {
      return reply;
    }

    const created = await createBucket(sessionUserId(request), body);
    if (created === "duplicate") {
      return reply.code(409).send({ message: DUPLICATE_NAME_MESSAGE });
    }

    return reply.code(201).send(created);
  });

  app.patch("/:id", async (request, reply) => {
    const id = parseObjectId(reply, (request.params as { id: string }).id);
    const body = id && parseInput(reply, updateBucketRequestSchema, request.body);
    if (!id || !body) {
      return reply;
    }

    const updated = await updateBucket(sessionUserId(request), id, body);
    if (!updated) {
      return sendNotFound(reply, "Bucket not found");
    }
    if (updated === "duplicate") {
      return reply.code(409).send({ message: DUPLICATE_NAME_MESSAGE });
    }

    return reply.send(updated);
  });

  app.delete("/:id", async (request, reply) => {
    const id = parseObjectId(reply, (request.params as { id: string }).id);
    if (!id) {
      return reply;
    }

    if (!(await deleteBucket(sessionUserId(request), id))) {
      return sendNotFound(reply, "Bucket not found");
    }

    return reply.code(204).send();
  });
}

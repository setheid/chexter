import type { FastifyInstance } from "fastify";

import { createBucketRequestSchema, listBucketsResponseSchema, updateBucketRequestSchema } from "@todo-app/shared";

import { type IdParams, parseInput, parseObjectId, sendError, sendNotFound } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { sendLimitReached, wouldExceedLimit } from "../../lib/user-limits";
import { requireSession, sessionUserId } from "../auth/require-session";
import { createBucket, deleteBucket, listBuckets, updateBucket } from "./service";

const DUPLICATE_NAME_MESSAGE = "A bucket with that name already exists";

export async function registerBucketRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", requireSession);

  app.get("/", async (request, reply) => {
    return reply.send(
      listBucketsResponseSchema.parse({ buckets: await listBuckets(sessionUserId(request), logSkipped(request)) }),
    );
  });

  app.post("/", async (request, reply) => {
    const body = parseInput(reply, createBucketRequestSchema, request.body);
    if (!body) {
      return reply;
    }

    const userId = sessionUserId(request);
    if (await wouldExceedLimit(userId, "buckets")) {
      return sendLimitReached(reply, "buckets");
    }

    const created = await createBucket(userId, body);
    if (created === "duplicate") {
      return sendError(reply, 409, DUPLICATE_NAME_MESSAGE);
    }

    return reply.code(201).send(created);
  });

  app.patch<{ Params: IdParams }>("/:id", async (request, reply) => {
    const id = parseObjectId(reply, request.params.id);
    const body = id && parseInput(reply, updateBucketRequestSchema, request.body);
    if (!id || !body) {
      return reply;
    }

    const updated = await updateBucket(sessionUserId(request), id, body);
    if (!updated) {
      return sendNotFound(reply, "Bucket not found");
    }
    if (updated === "duplicate") {
      return sendError(reply, 409, DUPLICATE_NAME_MESSAGE);
    }

    return reply.send(updated);
  });

  app.delete<{ Params: IdParams }>("/:id", async (request, reply) => {
    const id = parseObjectId(reply, request.params.id);
    if (!id) {
      return reply;
    }

    if (!(await deleteBucket(sessionUserId(request), id))) {
      return sendNotFound(reply, "Bucket not found");
    }

    return reply.code(204).send();
  });
}

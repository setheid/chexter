import type { FastifyInstance } from "fastify";

import {
  clearCompletedResponseSchema,
  createBucketRequestSchema,
  listBucketsResponseSchema,
  updateBucketRequestSchema,
} from "@todo-app/shared";

import { type IdParams, parseInput, parseObjectId, sendError, sendNotFound } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { sendLimitReached } from "../../lib/user-limits";
import { requireSession, sessionUserId } from "../auth/require-session";
import { deleteCompletedInBucket } from "../todos/service";
import { createBucket, deleteBucket, listBuckets, updateBucket } from "./service";

const DUPLICATE_NAME_MESSAGE = "A list with that name already exists";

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

    const created = await createBucket(sessionUserId(request), body);
    if (created === "duplicate") {
      return sendError(reply, 409, DUPLICATE_NAME_MESSAGE);
    }
    if (created === "limit-reached") {
      return sendLimitReached(reply, "buckets");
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
      return sendNotFound(reply, "List not found");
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
      return sendNotFound(reply, "List not found");
    }

    return reply.code(204).send();
  });

  // "Clear completed": deletes the list's completed tasks in one request (one
  // write against the rate limit, however many there are) and names them.
  app.delete<{ Params: IdParams }>("/:id/completed", async (request, reply) => {
    const id = parseObjectId(reply, request.params.id);
    if (!id) {
      return reply;
    }

    const deletedIds = await deleteCompletedInBucket(sessionUserId(request), id);
    if (deletedIds === "bucket-not-found") {
      return sendNotFound(reply, "List not found");
    }

    return reply.send(clearCompletedResponseSchema.parse({ deletedIds }));
  });
}

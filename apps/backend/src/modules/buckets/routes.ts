import type { FastifyInstance } from "fastify";

import {
  createBucketRequestSchema,
  listBucketsResponseSchema,
  updateBucketRequestSchema,
} from "@todo-app/shared";

import { parseInput, parseObjectId, sendNotFound } from "../../lib/http";
import { requireSession } from "../auth/require-session";
import { createBucket, deleteBucket, listBuckets, updateBucket } from "./service";

const DUPLICATE_NAME_MESSAGE = "A bucket with that name already exists";

export async function registerBucketRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireSession);

  app.get("/", async (_request, reply) => {
    reply.send(listBucketsResponseSchema.parse({ buckets: await listBuckets() }));
  });

  app.post("/", async (request, reply) => {
    const body = parseInput(reply, createBucketRequestSchema, request.body);
    if (!body) {
      return;
    }

    const created = await createBucket(body);
    if (created === "duplicate") {
      reply.code(409).send({ message: DUPLICATE_NAME_MESSAGE });
      return;
    }

    reply.code(201).send(created);
  });

  app.patch("/:id", async (request, reply) => {
    const id = parseObjectId(reply, (request.params as { id: string }).id);
    const body = id && parseInput(reply, updateBucketRequestSchema, request.body);
    if (!id || !body) {
      return;
    }

    const updated = await updateBucket(id, body);
    if (!updated) {
      sendNotFound(reply, "Bucket not found");
      return;
    }
    if (updated === "duplicate") {
      reply.code(409).send({ message: DUPLICATE_NAME_MESSAGE });
      return;
    }

    reply.send(updated);
  });

  app.delete("/:id", async (request, reply) => {
    const id = parseObjectId(reply, (request.params as { id: string }).id);
    if (!id) {
      return;
    }

    if (!(await deleteBucket(id))) {
      sendNotFound(reply, "Bucket not found");
      return;
    }

    reply.code(204).send();
  });
}

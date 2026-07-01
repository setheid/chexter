import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ObjectId } from "mongodb";

import {
  bucketSchema,
  createBucketRequestSchema,
  listBucketsResponseSchema,
  updateBucketRequestSchema,
} from "@todo-app/shared";

import { bucketsCollection, todosCollection } from "../../db/collections";
import { parseInput } from "../../lib/http";
import { getSession } from "../auth/session";

function normalizeBucketName(name: string) {
  return name.trim().toLowerCase();
}

async function hasDuplicateBucketName(name: string, excludeId?: ObjectId) {
  const normalized = normalizeBucketName(name);
  const allBuckets = await bucketsCollection().find().project({ _id: 1, name: 1 }).toArray();
  return allBuckets.some((bucket) => {
    if (excludeId && bucket._id?.equals(excludeId)) {
      return false;
    }

    return normalizeBucketName(bucket.name) === normalized;
  });
}

async function requireSession(request: FastifyRequest, reply: FastifyReply) {
  const session = await getSession(request);
  if (!session) {
    reply.code(401).send({ message: "Unauthorized" });
    return null;
  }

  return session;
}

export async function registerBucketRoutes(app: FastifyInstance): Promise<void> {
  app.get("/", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const buckets = await bucketsCollection().find().sort({ sortOrder: 1, createdAt: 1 }).toArray();
    reply.send(
      listBucketsResponseSchema.parse({
        buckets: buckets.map((bucket) =>
          bucketSchema.parse({
            id: bucket._id.toHexString(),
            name: bucket.name,
            type: bucket.type,
            color: bucket.color,
            sortOrder: bucket.sortOrder,
            archivedAt: bucket.archivedAt ? bucket.archivedAt.toISOString() : null,
            createdAt: bucket.createdAt.toISOString(),
            updatedAt: bucket.updatedAt.toISOString(),
          }),
        ),
      }),
    );
  });

  app.post("/", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const body = parseInput(reply, createBucketRequestSchema, request.body);
    if (!body) {
      return;
    }

    if (await hasDuplicateBucketName(body.name)) {
      reply.code(409).send({ message: "A bucket with that name already exists" });
      return;
    }

    const existingCount = await bucketsCollection().countDocuments();
    const now = new Date();
    const type = body.type ?? "general";
    const result = await bucketsCollection().insertOne({
      name: body.name.trim(),
      type,
      color: body.color,
      sortOrder: existingCount,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    });

    reply.code(201).send(
      bucketSchema.parse({
        id: result.insertedId.toHexString(),
        name: body.name.trim(),
        type,
        color: body.color,
        sortOrder: existingCount,
        archivedAt: null,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      }),
    );
  });

  app.patch("/:id", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const params = request.params as { id: string };
    const body = parseInput(reply, updateBucketRequestSchema, request.body);
    if (!body) {
      return;
    }

    const bucketId = new ObjectId(params.id);
    const existing = await bucketsCollection().findOne({ _id: bucketId });
    if (!existing) {
      reply.code(404).send({ message: "Bucket not found" });
      return;
    }

    const nextName = body.name?.trim() ?? existing.name;
    if (await hasDuplicateBucketName(nextName, bucketId)) {
      reply.code(409).send({ message: "A bucket with that name already exists" });
      return;
    }

    const next = {
      name: nextName,
      type: body.type ?? existing.type,
      color: body.color ?? existing.color,
      archivedAt: body.archivedAt === undefined ? existing.archivedAt : body.archivedAt ? new Date(body.archivedAt) : null,
      updatedAt: new Date(),
    };

    await bucketsCollection().updateOne({ _id: existing._id }, { $set: next });
    reply.send(
      bucketSchema.parse({
        id: existing._id.toHexString(),
        name: next.name,
        type: next.type,
        color: next.color,
        sortOrder: existing.sortOrder,
        archivedAt: next.archivedAt ? next.archivedAt.toISOString() : null,
        createdAt: existing.createdAt.toISOString(),
        updatedAt: next.updatedAt.toISOString(),
      }),
    );
  });

  app.delete("/:id", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const params = request.params as { id: string };
    const bucketId = new ObjectId(params.id);
    const existing = await bucketsCollection().findOne({ _id: bucketId });
    if (!existing) {
      reply.code(404).send({ message: "Bucket not found" });
      return;
    }

    await todosCollection().deleteMany({ bucketId });
    await bucketsCollection().deleteOne({ _id: bucketId });
    reply.code(204).send();
  });
}
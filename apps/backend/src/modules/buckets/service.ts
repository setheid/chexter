import type { ObjectId } from "mongodb";

import type { Bucket, CreateBucketRequest, UpdateBucketRequest } from "@todo-app/shared";

import { bucketsCollection, type BucketDocument } from "../../db/collections";
import { deleteTodosInBucket } from "../todos/service";
import { mapBucket } from "./mapper";

// Case-insensitive comparison in the database instead of scanning every
// bucket in application code. Names are stored trimmed.
const caseInsensitive = { locale: "en", strength: 2 } as const;

async function duplicateNameExists(name: string, excludeId?: ObjectId): Promise<boolean> {
  const existing = await bucketsCollection().findOne(
    excludeId ? { name, _id: { $ne: excludeId } } : { name },
    { collation: caseInsensitive },
  );
  return existing !== null;
}

export async function listBuckets(): Promise<Bucket[]> {
  const buckets = await bucketsCollection().find().sort({ sortOrder: 1, createdAt: 1 }).toArray();
  return buckets.map(mapBucket);
}

export async function createBucket(input: CreateBucketRequest): Promise<Bucket | "duplicate"> {
  const name = input.name.trim();
  if (await duplicateNameExists(name)) {
    return "duplicate";
  }

  const now = new Date();
  const doc: BucketDocument = {
    name,
    type: input.type ?? "general",
    color: input.color,
    sortOrder: await bucketsCollection().countDocuments(),
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  const result = await bucketsCollection().insertOne(doc);
  return mapBucket({ ...doc, _id: result.insertedId });
}

export async function updateBucket(id: ObjectId, input: UpdateBucketRequest): Promise<Bucket | "duplicate" | null> {
  const existing = await bucketsCollection().findOne({ _id: id });
  if (!existing) {
    return null;
  }

  const name = input.name?.trim() ?? existing.name;
  if (await duplicateNameExists(name, id)) {
    return "duplicate";
  }

  const next = {
    name,
    type: input.type ?? existing.type,
    color: input.color ?? existing.color,
    archivedAt: input.archivedAt === undefined ? existing.archivedAt : input.archivedAt ? new Date(input.archivedAt) : null,
    updatedAt: new Date(),
  };

  await bucketsCollection().updateOne({ _id: existing._id }, { $set: next });
  return mapBucket({ ...existing, ...next });
}

/** Deletes the bucket and every todo inside it. */
export async function deleteBucket(id: ObjectId): Promise<boolean> {
  const existing = await bucketsCollection().findOne({ _id: id });
  if (!existing) {
    return false;
  }

  await deleteTodosInBucket(id);
  await bucketsCollection().deleteOne({ _id: id });
  return true;
}

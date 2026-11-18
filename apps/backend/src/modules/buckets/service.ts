import type { ObjectId } from "mongodb";

import type { Bucket, CreateBucketRequest, UpdateBucketRequest } from "@todo-app/shared";

import { bucketsCollection, nextPosition, type BucketDocument } from "../../db/collections";
import { isDuplicateKeyError } from "../../lib/mongo-errors";
import { deleteTodosInBucket } from "../todos/service";
import { mapBucket } from "./mapper";

// Names are stored trimmed (the request schemas trim them) and are unique per user, case-insensitively, so two
// users can each have a "Groceries". The unique index (userId_name_ci_unique)
// enforces it; a write it rejects is reported as "duplicate".

export async function listBuckets(userId: ObjectId): Promise<Bucket[]> {
  const buckets = await bucketsCollection().find({ userId }).sort({ sortOrder: 1, createdAt: 1 }).toArray();
  return buckets.map(mapBucket);
}

export async function createBucket(userId: ObjectId, input: CreateBucketRequest): Promise<Bucket | "duplicate"> {
  const now = new Date();
  const doc: BucketDocument = {
    userId,
    name: input.name,
    type: input.type ?? "general",
    color: input.color,
    sortOrder: await nextPosition(bucketsCollection(), { userId }, "sortOrder"),
    archivedAt: null,
    system: null,
    createdAt: now,
    updatedAt: now,
  };

  try {
    const result = await bucketsCollection().insertOne(doc);
    return mapBucket({ ...doc, _id: result.insertedId });
  } catch (error) {
    if (isDuplicateKeyError(error)) return "duplicate";
    throw error;
  }
}

/** Null when the bucket does not exist or belongs to another user. */
export async function updateBucket(
  userId: ObjectId,
  id: ObjectId,
  input: UpdateBucketRequest,
): Promise<Bucket | "duplicate" | null> {
  const existing = await bucketsCollection().findOne({ _id: id, userId });
  if (!existing) {
    return null;
  }

  const next = {
    name: input.name ?? existing.name,
    type: input.type ?? existing.type,
    color: input.color ?? existing.color,
    archivedAt:
      input.archivedAt === undefined ? existing.archivedAt : input.archivedAt ? new Date(input.archivedAt) : null,
    updatedAt: new Date(),
  };

  try {
    await bucketsCollection().updateOne({ _id: existing._id, userId }, { $set: next });
  } catch (error) {
    if (isDuplicateKeyError(error)) return "duplicate";
    throw error;
  }
  return mapBucket({ ...existing, ...next });
}

/** Deletes the user's bucket and every todo inside it. False if they don't own one with this id. */
export async function deleteBucket(userId: ObjectId, id: ObjectId): Promise<boolean> {
  const existing = await bucketsCollection().findOne({ _id: id, userId });
  if (!existing) {
    return false;
  }

  // Bucket first, then its todos: a todo written into it concurrently relies on
  // this order (see dropTodosIfBucketGone).
  await bucketsCollection().deleteOne({ _id: id, userId });
  await deleteTodosInBucket(userId, id);
  return true;
}

import { bucketSchema, type Bucket } from "@todo-app/shared";

import type { BucketDocument } from "../../db/collections";

/** A stored bucket with the defaults for fields it may lack (see BucketDocument). */
export function withBucketDefaults<T extends BucketDocument>(
  bucket: T,
): T & Required<Pick<BucketDocument, "type" | "archivedAt" | "system">> {
  return {
    ...bucket,
    type: bucket.type ?? "general",
    archivedAt: bucket.archivedAt ?? null,
    system: bucket.system ?? null,
  };
}

/** A stored bucket as the API sends it. Throws if it fails the schema even with defaults (see lib/stored-documents). */
export function mapBucket(stored: BucketDocument): Bucket {
  const bucket = withBucketDefaults(stored);
  return bucketSchema.parse({
    id: bucket._id!.toHexString(),
    name: bucket.name,
    type: bucket.type,
    color: bucket.color,
    sortOrder: bucket.sortOrder,
    archivedAt: bucket.archivedAt ? bucket.archivedAt.toISOString() : null,
    system: bucket.system,
    createdAt: bucket.createdAt.toISOString(),
    updatedAt: bucket.updatedAt.toISOString(),
  });
}

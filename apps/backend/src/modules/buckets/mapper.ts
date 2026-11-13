import { bucketSchema, type Bucket } from "@todo-app/shared";

import type { BucketDocument } from "../../db/collections";

export function mapBucket(bucket: BucketDocument): Bucket {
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

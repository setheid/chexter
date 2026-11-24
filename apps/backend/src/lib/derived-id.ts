import { createHash } from "node:crypto";

import { ObjectId } from "mongodb";

/**
 * An id worked out from another id and a key: the same inputs give the same
 * id every time, so a write that may run twice (a retry, a sweep, a re-run
 * seed) inserts its document once and finds a duplicate key the second time.
 * The first 12 bytes of a SHA-256 hash, so ids derived from different inputs
 * don't collide in practice, with each other or with generated ids.
 */
export function derivedId(from: ObjectId, key: string): ObjectId {
  return new ObjectId(createHash("sha256").update(`${from.toHexString()}:${key}`).digest().subarray(0, 12));
}

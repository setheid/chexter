import { MongoServerError } from "mongodb";

/** A write rejected by a unique index (E11000). */
export function isDuplicateKeyError(error: unknown): boolean {
  return error instanceof MongoServerError && error.code === 11000;
}

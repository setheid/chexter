import { MongoBulkWriteError, MongoServerError } from "mongodb";

/** A write rejected by a unique index (E11000). */
export function isDuplicateKeyError(error: unknown): boolean {
  return error instanceof MongoServerError && error.code === 11000;
}

/**
 * An unordered bulk insert whose every failed write was a duplicate key: all
 * the documents that were not already there were inserted.
 */
export function isOnlyDuplicateKeyErrors(error: unknown): boolean {
  if (!(error instanceof MongoBulkWriteError)) return isDuplicateKeyError(error);
  if (error.writeConcernError) return false;
  const writeErrors = [error.writeErrors].flat();
  return writeErrors.length > 0 && writeErrors.every((writeError) => writeError.code === 11000);
}

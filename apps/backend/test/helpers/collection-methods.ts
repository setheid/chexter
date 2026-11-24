import { Collection } from "mongodb";

/**
 * A Collection method as it is before a test spies on it, so the spy can fall
 * through to it. Typed with an explicit `this`, so it can only be called with
 * `.apply(this, args)` / `.call(this, ...)`, never detached.
 */
export function originalCollectionMethod(
  name:
    | "insertOne"
    | "insertMany"
    | "updateOne"
    | "updateMany"
    | "findOne"
    | "findOneAndUpdate"
    | "deleteOne"
    | "bulkWrite",
) {
  return Reflect.get(Collection.prototype, name) as (this: Collection, ...args: unknown[]) => Promise<unknown>;
}

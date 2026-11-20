import type { FastifyRequest } from "fastify";
import type { ObjectId } from "mongodb";

// The app is deployed with real data, so stored documents can't be assumed to
// match today's schema: one written before a field was required may lack it,
// or one may be malformed. Each mapper fills in the defaults for fields that
// became required later, then checks the API schema and throws if it still
// fails. A read of many documents goes through mapStored, so one bad document
// is left out (and logged) instead of failing the whole response.

/** Told about a stored document a read left out: its kind (e.g. "recipe"), its id, and why. */
export type OnSkipped = (skipped: { kind: string; id: string; error: unknown }) => void;

/** Each of `docs` (all of one `kind`) mapped, leaving out any that `map` throws on and passing it to `onSkipped`. */
export function mapStored<D extends { _id: ObjectId }, T>(
  kind: string,
  docs: D[],
  map: (doc: D) => T,
  onSkipped: OnSkipped,
): T[] {
  const mapped: T[] = [];
  for (const doc of docs) {
    try {
      mapped.push(map(doc));
    } catch (error) {
      onSkipped({ kind, id: doc._id.toHexString(), error });
    }
  }
  return mapped;
}

/** An OnSkipped that logs each skipped document at warn on the request's logger. */
export function logSkipped(request: FastifyRequest): OnSkipped {
  return ({ kind, id, error }) => {
    request.log.warn({ kind, id, err: error }, `Left a stored ${kind} that fails its schema out of the response`);
  };
}

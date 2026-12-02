/**
 * A short-lived, in-memory cache in front of any Kroger client, so a reload
 * or two users at one store don't repeat the same calls. Never written to
 * Mongo or disk; a restart empties it.
 *
 * - `searchProducts` by (store, term, limit), for PRODUCT_CACHE_TTL_MS.
 * - `getStore` by store id, for STORE_CACHE_TTL_MS, including "no such
 *   store". `findStores` isn't cached, but the stores it returns fill
 *   `getStore`'s entries, so choosing one from the list costs no call.
 * - At most CACHE_MAX_ENTRIES; the least recently used go first.
 * - Concurrent misses for one key share one request. A caller that gives up
 *   (its signal aborts) stops waiting without cancelling the others' request.
 * - Errors aren't cached.
 *
 * Both lifetimes assume Kroger accepts an hour (Phase 5 open question 4).
 */
import type { KrogerClient, KrogerProduct, KrogerStore } from "./client";

export const PRODUCT_CACHE_TTL_MS = 60 * 60 * 1000;
export const STORE_CACHE_TTL_MS = 60 * 60 * 1000;
export const CACHE_MAX_ENTRIES = 5000;

export type KrogerCacheOptions = {
  productTtlMs?: number;
  storeTtlMs?: number;
  maxEntries?: number;
  now?: () => number;
};

type Entry = { value: unknown; expiresAt: number };

/** Resolve with `promise`, or reject when `signal` aborts first. */
function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason as Error);
  let onAbort = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason as Error);
  });
  signal.addEventListener("abort", onAbort, { once: true });
  return Promise.race([promise, aborted]).finally(() => signal.removeEventListener("abort", onAbort));
}

export function withKrogerCache(
  client: KrogerClient,
  options: KrogerCacheOptions = {},
): KrogerClient & { readonly size: number } {
  const productTtlMs = options.productTtlMs ?? PRODUCT_CACHE_TTL_MS;
  const storeTtlMs = options.storeTtlMs ?? STORE_CACHE_TTL_MS;
  const maxEntries = options.maxEntries ?? CACHE_MAX_ENTRIES;
  const now = options.now ?? Date.now;
  // A Map iterates in insertion order; re-inserting on each hit keeps the least recently used first.
  const entries = new Map<string, Entry>();
  const inFlight = new Map<string, Promise<unknown>>();

  function read(key: string): { hit: true; value: unknown } | { hit: false } {
    const entry = entries.get(key);
    if (!entry) return { hit: false };
    entries.delete(key);
    if (entry.expiresAt <= now()) return { hit: false };
    entries.set(key, entry);
    return { hit: true, value: entry.value };
  }

  function write(key: string, value: unknown, ttlMs: number) {
    entries.delete(key);
    entries.set(key, { value, expiresAt: now() + ttlMs });
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  }

  function cached<T>(key: string, ttlMs: number, load: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const found = read(key);
    if (found.hit) return Promise.resolve(found.value as T);
    let pending = inFlight.get(key) as Promise<T> | undefined;
    if (!pending) {
      pending = load().then((value) => {
        write(key, value, ttlMs);
        return value;
      });
      const settled = pending.finally(() => inFlight.delete(key));
      // The cleanup's own copy of a rejection is handled here; callers get theirs from `pending`.
      settled.catch(() => {});
      inFlight.set(key, pending);
    }
    return untilAborted(pending, signal);
  }

  const storeKey = (locationId: string) => JSON.stringify(["store", locationId]);

  return {
    get size() {
      return entries.size;
    },

    async findStores(query, signal) {
      const stores = await client.findStores(query, signal);
      for (const store of stores) write(storeKey(store.locationId), store, storeTtlMs);
      return stores;
    },

    getStore(locationId, signal) {
      return cached<KrogerStore | null>(storeKey(locationId), storeTtlMs, () => client.getStore(locationId), signal);
    },

    searchProducts(query, signal) {
      // Assumes Kroger's search ignores case, as it appears to; the real client trims the term itself.
      const term = query.term.trim().toLowerCase();
      const key = JSON.stringify(["products", query.locationId, term, query.limit ?? null]);
      return cached<KrogerProduct[]>(key, productTtlMs, () => client.searchProducts(query), signal);
    },

    getProduct(idOrUpc, locationId, signal) {
      return client.getProduct(idOrUpc, locationId, signal);
    },
  };
}

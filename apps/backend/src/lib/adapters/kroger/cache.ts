/**
 * A short-lived, in-memory cache in front of any Kroger client, so a reload
 * or two users at one store don't repeat the same calls. Never written to
 * Mongo or disk; a restart empties it.
 *
 * - `searchProducts` by (store, term, limit), for PRODUCT_CACHE_TTL_MS.
 * - `getProduct` by (store, id or UPC), for PRODUCT_CACHE_TTL_MS, including
 *   "no such product" (Phase 7 T4: a cart build looks up the user's approved
 *   products that a search missed).
 * - `getStore` by store id, for STORE_CACHE_TTL_MS, including "no such
 *   store". `findStores` isn't cached, but the stores it returns fill
 *   `getStore`'s entries, so choosing one from the list costs no call.
 * - At most CACHE_MAX_ENTRIES; the least recently used go first.
 * - Concurrent misses for one key share one request. A caller that gives up
 *   (its signal aborts) stops waiting without cancelling the others' request.
 * - Errors aren't cached.
 * - `close` aborts the shared requests, which no caller's signal can, so
 *   none retries or counts against the budget after the server closes.
 * - `searchProductsWithTime` answers with when the result was read from
 *   Kroger, for the recipe deals' `checkedAt`: the time comes with the
 *   result, so it can't be looked up after the entry has gone.
 *   `getProductWithTime` does the same for a cart build's `pricesAsOf`.
 *
 * Both lifetimes assume Kroger accepts an hour (Phase 5 open question 4).
 */
import { setMaxListeners } from "node:events";

import type { KrogerClient, KrogerProduct, KrogerStore, SearchProductsQuery } from "./client";
import { untilAborted } from "./util";

export const PRODUCT_CACHE_TTL_MS = 60 * 60 * 1000;
export const STORE_CACHE_TTL_MS = 60 * 60 * 1000;
export const CACHE_MAX_ENTRIES = 5000;

export type KrogerCacheOptions = {
  productTtlMs?: number;
  storeTtlMs?: number;
  maxEntries?: number;
  now?: () => number;
};

type Kept = { value: unknown; storedAt: number };
type Entry = Kept & { expiresAt: number };

export function withKrogerCache(
  client: KrogerClient,
  options: KrogerCacheOptions = {},
): KrogerClient & { readonly size: number } & Required<
    Pick<KrogerClient, "searchProductsWithTime" | "getProductWithTime" | "close">
  > {
  const productTtlMs = options.productTtlMs ?? PRODUCT_CACHE_TTL_MS;
  const storeTtlMs = options.storeTtlMs ?? STORE_CACHE_TTL_MS;
  const maxEntries = options.maxEntries ?? CACHE_MAX_ENTRIES;
  const now = options.now ?? Date.now;
  // A Map iterates in insertion order; re-inserting on each hit keeps the least recently used first.
  const entries = new Map<string, Entry>();
  const inFlight = new Map<string, Promise<Kept>>();
  // The shared requests' own signal, for the cache's lifetime. Every request in flight listens on it, however
  // many there are, and each stops when it's done, so the usual 10-listener warning would only be noise.
  const lifetime = new AbortController();
  setMaxListeners(0, lifetime.signal);

  function read(key: string): Kept | null {
    const entry = entries.get(key);
    if (!entry) return null;
    entries.delete(key);
    if (entry.expiresAt <= now()) return null;
    entries.set(key, entry);
    return entry;
  }

  function write(key: string, value: unknown, ttlMs: number): Kept {
    entries.delete(key);
    const storedAt = now();
    const entry = { value, storedAt, expiresAt: storedAt + ttlMs };
    entries.set(key, entry);
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
    return entry;
  }

  /** The kept value and when it was stored: what a hit, a shared request or a new one answers with. */
  function cached<T>(
    key: string,
    ttlMs: number,
    load: (lifetime: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<{ value: T; storedAt: number }> {
    // A caller that has already given up gets neither a hit nor a request started on its behalf.
    if (signal?.aborted) return Promise.reject(signal.reason as Error);
    const found = read(key);
    if (found) return Promise.resolve(found as { value: T; storedAt: number });
    let pending = inFlight.get(key);
    if (!pending) {
      pending = load(lifetime.signal).then((value) => write(key, value, ttlMs));
      const settled = pending.finally(() => inFlight.delete(key));
      // The cleanup's own copy of a rejection is handled here; callers get theirs from `pending`.
      settled.catch(() => {});
      inFlight.set(key, pending);
    }
    return untilAborted(pending as Promise<{ value: T; storedAt: number }>, signal);
  }

  const storeKey = (locationId: string) => JSON.stringify(["store", locationId]);
  // Assumes Kroger's search ignores case, as it appears to; the real client trims the term itself.
  const productsKey = (query: SearchProductsQuery) =>
    JSON.stringify(["products", query.locationId, query.term.trim().toLowerCase(), query.limit ?? null]);

  async function searchProductsWithTime(query: SearchProductsQuery, signal?: AbortSignal) {
    const { value, storedAt } = await cached<KrogerProduct[]>(
      productsKey(query),
      productTtlMs,
      (shared) => client.searchProducts(query, shared),
      signal,
    );
    return { products: value, readAt: storedAt };
  }

  async function getProductWithTime(idOrUpc: string, locationId: string, signal?: AbortSignal) {
    const { value, storedAt } = await cached<KrogerProduct | null>(
      JSON.stringify(["product", locationId, idOrUpc]),
      productTtlMs,
      (shared) => client.getProduct(idOrUpc, locationId, shared),
      signal,
    );
    return { product: value, readAt: storedAt };
  }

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
      const kept = cached<KrogerStore | null>(
        storeKey(locationId),
        storeTtlMs,
        (shared) => client.getStore(locationId, shared),
        signal,
      );
      return kept.then(({ value }) => value);
    },

    searchProducts(query, signal) {
      return searchProductsWithTime(query, signal).then(({ products }) => products);
    },

    searchProductsWithTime,

    getProduct(idOrUpc, locationId, signal) {
      return getProductWithTime(idOrUpc, locationId, signal).then(({ product }) => product);
    },

    getProductWithTime,

    close() {
      lifetime.abort(new Error("The Kroger cache is closed"));
      client.close?.();
    },
  };
}

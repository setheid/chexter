/**
 * The one way the server reaches Kroger (Phase 5 T2). Three implementations:
 * the real client (real.ts), the in-memory cache that wraps it (cache.ts),
 * and the fake with its invented catalog (fake.ts), which `fake` mode serves
 * and every test uses. `createKrogerClient` (index.ts) picks by KROGER_MODE.
 *
 * App credentials only: client-credentials tokens with scope
 * `product.compact`. Per-user sign-in and the cart are Phase 7.
 */
import type { KrogerProduct, KrogerStore } from "@todo-app/shared/kroger";

export type { KrogerProduct, KrogerStore };

export const STORE_LIMIT_DEFAULT = 10;
export const STORE_LIMIT_MAX = 200;

export type FindStoresQuery = { zip: string; limit?: number };
export type SearchProductsQuery = { term: string; locationId: string; limit?: number };

/**
 * Callers treat every result, and every store and product in it, as
 * read-only: the cache hands the same objects to everyone who asks, and the
 * stores `findStores` returns are the ones later `getStore` calls get. The
 * Acceptable Use Policy also needs Kroger's strings shown unchanged; copy a
 * record before adding to it.
 */
export interface KrogerClient {
  /** Stores near a ZIP code, in Kroger's order. At most `limit` (default 10, cap 200; not a number means the default). */
  findStores(query: FindStoresQuery, signal?: AbortSignal): Promise<KrogerStore[]>;
  /** One store, or null when Kroger doesn't know the id. */
  getStore(locationId: string, signal?: AbortSignal): Promise<KrogerStore | null>;
  /**
   * Products matching a term at one store, in Kroger's order: at most `limit`
   * (default and cap 50). The term must be 3–127 characters after trimming.
   */
  searchProducts(query: SearchProductsQuery, signal?: AbortSignal): Promise<KrogerProduct[]>;
  /**
   * One product by id or UPC (digits only, `KROGER_PRODUCT_ID_PATTERN`), priced at the store;
   * null when unknown. For Phase 7.
   */
  getProduct(idOrUpc: string, locationId: string, signal?: AbortSignal): Promise<KrogerProduct | null>;
  /**
   * `searchProducts`, with when its result was read from Kroger (epoch ms).
   * Only a client that keeps results has it (the cache); without it, a
   * result is as old as its call.
   */
  searchProductsWithTime?(
    query: SearchProductsQuery,
    signal?: AbortSignal,
  ): Promise<{ products: KrogerProduct[]; readAt: number }>;
  /** `getProduct`, with when its answer was read from Kroger (epoch ms), as `searchProductsWithTime` has it. */
  getProductWithTime?(
    idOrUpc: string,
    locationId: string,
    signal?: AbortSignal,
  ): Promise<{ product: KrogerProduct | null; readAt: number }>;
  /**
   * Stops the work the client does on no one caller's behalf (the cache's
   * shared requests), so none of it retries or counts against the budget
   * after the server closes. Only a client that has such work has it.
   */
  close?(): void;
}

export type KrogerErrorKind =
  /** Kroger answered 429. Not retried; `retryAfterMs` says how long the client refuses calls. */
  | "rateLimited"
  /** Network failure, timeout or 5xx after the retries, or the app's token couldn't be had. */
  | "unavailable"
  /** Kroger refused the request as malformed (another 4xx), or it broke Kroger's limits before sending. */
  | "badRequest"
  /** The day's call budget for the endpoint is spent (usage.ts). */
  | "budget";

const MESSAGES: Record<KrogerErrorKind, string> = {
  rateLimited: "Kroger is rate limiting requests",
  unavailable: "Kroger is unavailable",
  badRequest: "Kroger refused the request",
  budget: "The daily Kroger call budget is spent",
};

export class KrogerError extends Error {
  readonly kind: KrogerErrorKind;
  readonly retryAfterMs: number | undefined;

  constructor(kind: KrogerErrorKind, options: { retryAfterMs?: number; cause?: unknown } = {}) {
    // The message names the kind only: never a URL, term or store id.
    super(MESSAGES[kind], { cause: options.cause });
    this.name = "KrogerError";
    this.kind = kind;
    this.retryAfterMs = options.retryAfterMs;
  }
}

export function isKrogerError(error: unknown, kind?: KrogerErrorKind): error is KrogerError {
  return error instanceof KrogerError && (kind === undefined || error.kind === kind);
}

/** What the adapter logs through: Fastify's logger fits, and tests pass a recorder. */
export type KrogerLog = {
  info: (fields: Record<string, unknown>, message: string) => void;
  warn: (fields: Record<string, unknown>, message: string) => void;
};

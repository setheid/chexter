/**
 * The searches behind one sale check (Phase 5 T6, shared by Phase 6 T4's
 * sale-checks.ts): each term at the user's store, through the adapter (and
 * so its cache), a few at a time.
 *
 * The answer can't wait for all of them: T1 measured 40 cold searches at
 * 8–15 s with 4 in flight. So the run answers at its time limit with the
 * searches finished by then, and the rest keep going after it, so the hour-long cache holds every
 * term when the user next opens Meal planning (owner decision, 2026-12-03).
 * They're still this visit's searches, for this user's recipes: nothing runs
 * that a visit didn't ask for, and what comes back is only cached.
 *
 * A spent budget or Kroger's rate limit stops the run: no further search
 * starts, and the answer goes with what's done. Any other failure skips its
 * term, without a retry.
 */
import type { KrogerProduct } from "@todo-app/shared/kroger";

import { type KrogerClient, type KrogerError, type KrogerErrorKind, isKrogerError } from "../../lib/adapters/kroger";
import type { KrogerLog } from "../../lib/adapters/kroger/client";
import { untilAborted } from "../../lib/adapters/kroger/util";

/** How many searches one run keeps in flight. */
export const SEARCH_CONCURRENCY = 4;

/**
 * When a request answers with what its run has. T1's latencies put 40 cold
 * searches at 8–15 s; the rest finish after the answer.
 */
export const DEALS_TIME_LIMIT_MS = 8000;

/** A run as it stood when one request took its answer. */
export type SearchRun = {
  /**
   * The products found, term by term in the run's order, each term's in
   * Kroger's order. A product two terms found is listed once, as the newer
   * read has it, so an older cached result can't bring back a gone sale.
   */
  products: KrogerProduct[];
  /** When each of `products` was read from Kroger (epoch ms), by product id: for merging two runs' answers. */
  readAt: ReadonlyMap<string, number>;
  /**
   * Each finished term's products, as ids into `products`, in Kroger's order
   * (Phase 7 T4: a cart line takes only its own term's). A term that hasn't
   * finished, or failed, isn't here.
   */
  foundByTerm: ReadonlyMap<string, readonly string[]>;
  /** When the oldest result used was read from Kroger (epoch ms); null when none finished. */
  oldestReadAt: number | null;
  termsChecked: number;
  termsSkipped: number;
  /** What stopped the run early, a spent budget or Kroger's rate limit, with its retry-after. */
  stoppedBy: KrogerError | null;
  /**
   * When every term failed, how: `unavailable` if any term met it (worth a
   * retry), else the last failure, so the status doesn't hang on which
   * search failed last. What a run with nothing checked reports. Null while
   * any term is still searching or has yet to start.
   */
  everyTermFailedWith: KrogerErrorKind | null;
};

/** One run's searches, which any number of requests can take an answer from. */
export type SearchRunHandle = {
  /**
   * The run as it stands once every search is done or the run is stopped, or
   * once `timeLimitMs` passes, whichever is first. Never rejects.
   */
  answer(timeLimitMs: number): Promise<SearchRun>;
  /**
   * Settles once the run will start no further search: every term's has
   * started, or the run was stopped. What a run waiting its turn (`after`)
   * waits for. Never rejects.
   */
  allStarted: Promise<void>;
  /** Settles when none of the run's searches is left in flight, answered or not. Never rejects. */
  done: Promise<void>;
};

export type RunSearchesOptions = {
  kroger: KrogerClient;
  locationId: string;
  terms: readonly string[];
  now: () => number;
  /**
   * Aborted when the server closes: no search starts after, and in-flight
   * ones stop being waited on. Give each run its own: every search in flight
   * listens on it.
   */
  signal: AbortSignal;
  /**
   * Where a failed search and a run finishing after its answer are logged.
   * A run outlives the request that started it and answers others too, so
   * this is the app's logger, labeled with what the run is for, never one
   * caller's.
   */
  log: KrogerLog;
  /**
   * Starts no search until this settles, or the run is stopped: a run that
   * waits its turn behind another's (`allStarted`). It can still be answered
   * meanwhile, with nothing found.
   */
  after?: Promise<void>;
};

/**
 * Searches every term, at most SEARCH_CONCURRENCY at a time, starting at
 * once. Whatever is left when a request takes its answer keeps going unless
 * the run was stopped. A failure skips its term.
 */
export function runSearches({
  kroger,
  locationId,
  terms,
  now,
  signal,
  log,
  after,
}: RunSearchesOptions): SearchRunHandle {
  const startedAt = now();
  const results: (KrogerProduct[] | undefined)[] = new Array<KrogerProduct[] | undefined>(terms.length);
  const readAt: number[] = new Array<number>(terms.length);
  let next = 0;
  let stoppedBy: KrogerError | null = null;
  let failure: KrogerErrorKind | null = null;
  let failed = 0;
  let allDone = false;
  let answeredEarly = false;

  // Resolved when the run is stopped or every worker is done: answers wait no longer.
  let markSettled!: () => void;
  const settled = new Promise<void>((resolve) => {
    markSettled = resolve;
  });
  // Resolved once no further search will start.
  let markAllStarted!: () => void;
  const allStarted = new Promise<void>((resolve) => {
    markAllStarted = resolve;
  });

  // The run as it stands: later results don't change an answer already given.
  function snapshot(): SearchRun {
    // A Map keeps each product where it was first found; a newer read replaces its value there.
    const newest = new Map<string, { product: KrogerProduct; readAt: number }>();
    let oldestReadAt: number | null = null;
    let termsChecked = 0;
    const foundByTerm = new Map<string, string[]>();
    for (let index = 0; index < terms.length; index++) {
      const found = results[index];
      if (!found) continue;
      termsChecked++;
      foundByTerm.set(terms[index], [...new Set(found.map((product) => product.productId))]);
      for (const product of found) {
        const kept = newest.get(product.productId);
        if (!kept || readAt[index] >= kept.readAt) newest.set(product.productId, { product, readAt: readAt[index] });
      }
      oldestReadAt = oldestReadAt === null ? readAt[index] : Math.min(oldestReadAt, readAt[index]);
    }
    return {
      products: [...newest.values()].map(({ product }) => product),
      readAt: new Map([...newest].map(([productId, kept]) => [productId, kept.readAt])),
      foundByTerm,
      oldestReadAt,
      termsChecked,
      termsSkipped: terms.length - termsChecked,
      stoppedBy,
      everyTermFailedWith: failed === terms.length ? failure : null,
    };
  }

  async function search(term: string) {
    const query = { term, locationId };
    if (kroger.searchProductsWithTime) return kroger.searchProductsWithTime(query, signal);
    const products = await kroger.searchProducts(query, signal);
    return { products, readAt: now() };
  }

  function noteFailure(kind: KrogerErrorKind) {
    if (failure !== "unavailable") failure = kind;
  }

  async function worker() {
    // Waiting its turn: stopping the run ends the wait, and the loop below then starts nothing.
    if (after) await untilAborted(after, signal).catch(() => {});
    while (stoppedBy === null && !signal.aborted && next < terms.length) {
      const index = next++;
      if (next === terms.length) markAllStarted();
      try {
        const found = await search(terms[index]);
        results[index] = found.products;
        readAt[index] = found.readAt;
      } catch (error) {
        if (signal.aborted) return;
        failed++;
        if (isKrogerError(error)) {
          noteFailure(error.kind);
          if (error.kind === "budget" || error.kind === "rateLimited") {
            stoppedBy ??= error;
            markSettled();
            markAllStarted();
          }
        } else {
          // A bug, not Kroger: its name only, since a message could quote the request.
          noteFailure("unavailable");
          log.warn({ errName: error instanceof Error ? error.name : typeof error }, "Kroger sale search failed");
        }
      }
    }
  }

  const workers = Array.from({ length: Math.min(SEARCH_CONCURRENCY, terms.length) }, worker);
  const done = Promise.all(workers).then(() => {
    allDone = true;
    markSettled();
    markAllStarted();
    // Counts only: never a term or the store.
    if (answeredEarly) {
      log.info(
        {
          termsChecked: results.filter(Boolean).length,
          termsFailed: failed,
          termsNotStarted: terms.length - next,
          durationMs: now() - startedAt,
        },
        "Kroger sale searches finished after the answer",
      );
    }
  });

  function answer(timeLimitMs: number): Promise<SearchRun> {
    return new Promise((resolve) => {
      let given = false;
      const give = () => {
        if (given) return;
        given = true;
        clearTimeout(timer);
        if (!allDone) answeredEarly = true;
        resolve(snapshot());
      };
      const timer = setTimeout(give, timeLimitMs);
      void settled.then(give);
    });
  }

  return { answer, allStarted, done };
}

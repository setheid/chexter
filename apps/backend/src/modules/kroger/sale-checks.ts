/**
 * The sale checks (Phase 6 T4): the Kroger searches behind Meal planning's
 * marks (`GET /api/recipe-deals`) and the idea writer's sale list (T6), in
 * one place, so the two share runs as well as the adapter's cache.
 *
 * - `searches` is the per-user run sharing that Phase 5 kept inside the
 *   recipe-deals plugin: one run per user, store and set of terms while any
 *   of its searches is in flight, which a second caller joins rather than
 *   searching again.
 * - `saleItemsFor` says which of a user's items are on sale at their store,
 *   as item keys only, for the idea writer's prompt. It runs the user's
 *   recipe terms as the route does, so a visit to Meal planning and a batch
 *   of ideas search each term once. The exploration terms are a run of their
 *   own, which starts once the recipe run has started its last search, so it
 *   never takes a request slot ahead of Meal planning's marks.
 *
 * Decorated on the app whether or not Kroger is on: with no client,
 * `saleItemsFor` answers `off` and searches nothing, and no route calls
 * `searches`. Nothing here is stored, and only counts are logged; the
 * adapter's usage counter is the one write, as for every Kroger call.
 */
import type { FastifyBaseLogger } from "fastify";
import type { ObjectId } from "mongodb";

import { ingredientDeals, searchTermFor, selectRecipeTerms, toDealProduct } from "@todo-app/shared/deals";
import type { KrogerProduct } from "@todo-app/shared/kroger";
import { explorationSeed, selectExplorationTerms } from "@todo-app/shared/meal-ideas";

import { isKrogerError, type KrogerClient } from "../../lib/adapters/kroger";
import { untilAborted } from "../../lib/adapters/kroger/util";
import type { OnSkipped } from "../../lib/stored-documents";
import { listItemSettings } from "../items/service";
import { getProfile } from "../profile/service";
import { listPurchaseItems } from "../purchases/service";
import { listRecipes } from "../recipes/service";
import { DEALS_TIME_LIMIT_MS, runSearches, type SearchRun, type SearchRunHandle } from "./searches";

/**
 * What a sale check found, for the idea writer.
 * - `off`: Kroger is off on the server, or the user turned it off. Nothing searched.
 * - `noStore`: Kroger is on, and the user hasn't chosen a store.
 * - `unlisted`: Kroger no longer lists the saved store, or lists it with no time zone.
 * - `failed`: the store couldn't be looked up in time, not one search finished, or the server is closing.
 * - `ok`: the searches finished by the time limit were checked, and `termsSkipped` says how many didn't.
 */
export type SaleItemsStatus = "off" | "noStore" | "unlisted" | "failed" | "ok";

export type SaleItems = {
  status: SaleItemsStatus;
  /** Items from the user's recipes with a deal now, best discount first. */
  yours: string[];
  /** Exploration items with a deal now, best discount first. */
  exploration: string[];
  termsChecked: number;
  termsSkipped: number;
};

export type SaleItemsOptions = {
  /** Whether to search the week's exploration items too (`selectExplorationTerms`). */
  exploration: boolean;
  /**
   * Where the check's own lines (counts, a failed store lookup, skipped
   * documents) are logged; the service's logger by default. Its searches log
   * on the service's logger whatever this is, since a run outlives its caller.
   */
  log?: FastifyBaseLogger;
};

/** What a run searches for, as its log lines say: an exploration or ideas run's failures aren't Meal planning's. */
export type RunKind = "recipes" | "exploration" | "ideas";

export type SearchesOptions = {
  /** What the run is for, in its log lines; `recipes` by default. */
  kind?: RunKind;
  /**
   * A new run starts no search until this settles: another run's
   * `allStarted`, so this one never takes a request slot ahead of it. A run
   * already in flight for the same terms is joined as it is.
   */
  after?: Promise<void>;
};

export type SaleChecks = {
  /**
   * The user's run for these terms at this store: the one in flight, or a new
   * one. Keyed by the set of terms, since a recipe save can reorder the same
   * set. Each caller takes its own answer, with whatever the run has found by
   * then. Only for a server with Kroger on; it throws otherwise.
   */
  searches(userId: ObjectId, locationId: string, terms: readonly string[], options?: SearchesOptions): SearchRunHandle;
  /**
   * Which of the user's items are on sale at their store. The store lookup
   * and the searches share one time limit, counted from the call; only the
   * database reads can run past it. Never throws for Kroger's failures.
   */
  saleItemsFor(userId: ObjectId, options: SaleItemsOptions): Promise<SaleItems>;
  /**
   * Stops every run, those in flight and any asked for after: none starts a
   * search once the server closes, and `saleItemsFor` answers `failed`
   * without searching. Called before the cache closes, so a run sees its own
   * stop, not the cache's refusal, and starts nothing more.
   */
  close(): void;
};

export type SaleChecksOptions = {
  /** Null when KROGER_MODE is off. */
  kroger: KrogerClient | null;
  log: FastifyBaseLogger;
  /** When `saleItemsFor` goes with what's found; DEALS_TIME_LIMIT_MS by default. A test seam. */
  timeLimitMs?: number;
  /** The clock deals and the exploration week are judged by; the system's by default. A test seam. */
  now?: () => Date;
};

function nothing(status: SaleItemsStatus, termsSkipped = 0): SaleItems {
  return { status, yours: [], exploration: [], termsChecked: 0, termsSkipped };
}

function skippedTo(log: FastifyBaseLogger): OnSkipped {
  return ({ kind, id, error }) => {
    log.warn({ kind, id, err: error }, `Left a stored ${kind} that fails its schema out of the sale check`);
  };
}

/**
 * Each answer's products, with a product another run read later taken as
 * that read has it, as within one run (`SearchRun.products`): an older
 * cached result can't bring back a gone sale. No answer, no products.
 */
export function newestReads(answers: readonly (SearchRun | undefined)[]): KrogerProduct[][] {
  const found = answers.map((answer) =>
    (answer?.products ?? []).map((product) => ({
      product,
      readAt: answer?.readAt.get(product.productId) ?? -Infinity,
    })),
  );
  const newest = new Map<string, { product: KrogerProduct; readAt: number }>();
  for (const read of found.flat()) {
    const kept = newest.get(read.product.productId);
    if (!kept || read.readAt > kept.readAt) newest.set(read.product.productId, read);
  }
  return found.map((reads) =>
    reads.map(({ product, readAt }) => {
      const newer = newest.get(product.productId);
      return newer && newer.readAt > readAt ? newer.product : product;
    }),
  );
}

export function createSaleChecks(options: SaleChecksOptions): SaleChecks {
  const { kroger } = options;
  const timeLimitMs = options.timeLimitMs ?? DEALS_TIME_LIMIT_MS;
  const now = options.now ?? (() => new Date());

  const running = new Map<string, SearchRunHandle>();
  // Each run has its own signal, so one never collects every in-flight search's listener.
  const stoppers = new Set<AbortController>();
  let closed = false;

  function startRun(
    kind: RunKind,
    userId: ObjectId,
    locationId: string,
    terms: readonly string[],
    after?: Promise<void>,
  ): SearchRunHandle {
    if (!kroger) throw new Error("Sale checks need Kroger on");
    const key = JSON.stringify([userId.toHexString(), locationId, [...terms].sort()]);
    let run = running.get(key);
    if (!run) {
      const stopper = new AbortController();
      // Once closed, a run is stopped before it starts: it searches nothing and answers with nothing found.
      if (closed) stopper.abort();
      stoppers.add(stopper);
      run = runSearches({
        kroger,
        locationId,
        terms,
        now: () => now().getTime(),
        signal: stopper.signal,
        log: options.log.child({ saleRun: kind }),
        after,
      });
      running.set(key, run);
      void run.done.finally(() => {
        running.delete(key);
        stoppers.delete(stopper);
      });
    }
    return run;
  }

  async function saleItemsFor(userId: ObjectId, { exploration, log = options.log }: SaleItemsOptions) {
    const checked = (items: SaleItems): SaleItems => {
      // Counts only: never a term, an item or the store.
      log.info(
        {
          saleStatus: items.status,
          termsChecked: items.termsChecked,
          termsSkipped: items.termsSkipped,
          yours: items.yours.length,
          exploration: items.exploration.length,
        },
        "Sale items checked",
      );
      return items;
    };
    if (!kroger) return checked(nothing("off"));
    if (closed) return checked(nothing("failed"));

    // The store lookup and the searches share the one time limit, from here.
    const startedAt = performance.now();
    // Whole milliseconds: AbortSignal.timeout takes no fraction.
    const timeLeft = () => Math.max(0, Math.ceil(startedAt + timeLimitMs - performance.now()));

    // 1. The user's store, through the cache.
    const onSkipped = skippedTo(log);
    const profile = await getProfile(userId, onSkipped);
    if (profile.krogerOptOut) return checked(nothing("off"));
    if (profile.krogerLocationId === null) return checked(nothing("noStore"));
    const storeTimeLimit = AbortSignal.timeout(timeLeft());
    let store;
    try {
      // Bounded here too, for a client that doesn't stop at its signal. The cache's shared lookup carries on,
      // so the store is there for the next check.
      store = await untilAborted(kroger.getStore(profile.krogerLocationId, storeTimeLimit), storeTimeLimit);
    } catch (error) {
      if (isKrogerError(error)) {
        log.warn({ krogerError: error.kind }, "Kroger store lookup failed for a sale check");
      } else if (storeTimeLimit.aborted) {
        log.warn({ timeLimitMs }, "Kroger store lookup ran out of time for a sale check");
      } else if (!closed) {
        throw error;
      }
      return checked(nothing("failed"));
    }
    if (!store || store.timezone === null) return checked(nothing("unlisted"));
    const { locationId, timezone } = store;

    // 2. What to search for: the recipe terms as the route picks them, and the week's exploration items.
    const [recipes, settings, purchaseItems] = await Promise.all([
      listRecipes(userId, onSkipped),
      listItemSettings(userId, onSkipped),
      listPurchaseItems(userId, onSkipped),
    ]);
    const { terms } = selectRecipeTerms({ recipes, settings });
    const checkedAt = now();
    const explorationTerms = exploration
      ? selectExplorationTerms({
          recipes,
          purchaseItems,
          settings,
          neverSuggest: profile.neverSuggest,
          seed: explorationSeed(userId.toHexString(), checkedAt),
          now: checkedAt,
        }).filter((term) => searchTermFor(term) !== null && !terms.includes(term))
      : [];

    // 3. The searches. The recipe terms' run is keyed as the route's, so a check made while Meal planning is
    // searching joins it. The exploration run waits until the recipe run has started its last search: with the
    // real client's request slots served in turn, every recipe search is queued for one before any exploration one.
    const recipeRun = terms.length > 0 ? startRun("recipes", userId, locationId, terms) : undefined;
    const explorationRun =
      explorationTerms.length > 0
        ? startRun("exploration", userId, locationId, explorationTerms, recipeRun?.allStarted)
        : undefined;
    const answerBy = timeLeft();
    const [recipeAnswer, explorationAnswer] = await Promise.all([
      recipeRun?.answer(answerBy),
      explorationRun?.answer(answerBy),
    ]);
    const answers = [recipeAnswer, explorationAnswer];
    const termsChecked = answers.reduce((sum, answer) => sum + (answer?.termsChecked ?? 0), 0);
    const termsSkipped = answers.reduce((sum, answer) => sum + (answer?.termsSkipped ?? 0), 0);
    if (termsChecked === 0 && termsSkipped > 0) return checked(nothing("failed", termsSkipped));

    // 4. The math, with the user's rules, purchases and settings. Each list is judged by its own run's
    // products, so `yours` is what Meal planning marks: another run's product never puts a recipe item on it.
    const [recipeProducts, explorationProducts] = newestReads(answers);
    const onSale = (group: readonly string[], products: readonly KrogerProduct[]) => {
      const dealsByItem = ingredientDeals({
        products: products.map(toDealProduct),
        terms: group,
        purchaseItems,
        settings,
        profile,
        now: checkedAt,
        timezone,
      });
      return (
        group
          .flatMap((itemKey) => {
            const deals = dealsByItem.get(itemKey);
            return deals ? [{ itemKey, best: Math.max(...deals.map((deal) => deal.discount)) }] : [];
          })
          // Stable: equal discounts keep the terms' order, items in the most recipes first.
          .sort((a, b) => b.best - a.best)
          .map(({ itemKey }) => itemKey)
      );
    };

    return checked({
      status: "ok",
      yours: onSale(terms, recipeProducts),
      exploration: onSale(explorationTerms, explorationProducts),
      termsChecked,
      termsSkipped,
    });
  }

  return {
    searches: (userId, locationId, terms, { kind = "recipes", after } = {}) =>
      startRun(kind, userId, locationId, terms, after),
    saleItemsFor,
    close() {
      closed = true;
      for (const stopper of stoppers) stopper.abort();
    },
  };
}

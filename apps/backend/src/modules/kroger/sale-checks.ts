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
 *   of ideas search each term once, and the exploration terms as a run of
 *   their own.
 *
 * Decorated on the app whether or not Kroger is on: with no client,
 * `saleItemsFor` answers `off` and searches nothing, and no route calls
 * `searches`. Nothing here is stored, and only counts are logged; the
 * adapter's usage counter is the one write, as for every Kroger call.
 */
import type { FastifyBaseLogger } from "fastify";
import type { ObjectId } from "mongodb";

import { ingredientDeals, searchTermFor, selectRecipeTerms, toDealProduct } from "@todo-app/shared/deals";
import { explorationSeed, selectExplorationTerms } from "@todo-app/shared/meal-ideas";

import { isKrogerError, type KrogerClient } from "../../lib/adapters/kroger";
import type { OnSkipped } from "../../lib/stored-documents";
import { listItemSettings } from "../items/service";
import { getProfile } from "../profile/service";
import { listPurchaseItems } from "../purchases/service";
import { listRecipes } from "../recipes/service";
import { DEALS_TIME_LIMIT_MS, runSearches, type SearchRunHandle } from "./searches";

/**
 * What a sale check found, for the idea writer.
 * - `off`: Kroger is off on the server, or the user turned it off. Nothing searched.
 * - `noStore`: Kroger is on, and the user hasn't chosen a store.
 * - `unlisted`: Kroger no longer lists the saved store, or lists it with no time zone.
 * - `failed`: the store couldn't be looked up, or not one search finished.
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
  /** Where counts and skipped documents are logged; the service's logger by default. */
  log?: FastifyBaseLogger;
};

export type SaleChecks = {
  /**
   * The user's run for these terms at this store: the one in flight, or a new
   * one. Keyed by the set of terms, since a recipe save can reorder the same
   * set. Each caller takes its own answer, with whatever the run has found by
   * then. Only for a server with Kroger on; it throws otherwise.
   */
  searches(userId: ObjectId, locationId: string, terms: readonly string[]): SearchRunHandle;
  /** Which of the user's items are on sale at their store, within the time limit. Never throws for Kroger's failures. */
  saleItemsFor(userId: ObjectId, options: SaleItemsOptions): Promise<SaleItems>;
  /** Stops the searches still running after their answers, so none starts once the server closes. */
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

export function createSaleChecks(options: SaleChecksOptions): SaleChecks {
  const { kroger } = options;
  const timeLimitMs = options.timeLimitMs ?? DEALS_TIME_LIMIT_MS;
  const now = options.now ?? (() => new Date());

  const running = new Map<string, SearchRunHandle>();
  // Each run has its own signal, so one never collects every in-flight search's listener.
  const stoppers = new Set<AbortController>();

  function searches(userId: ObjectId, locationId: string, terms: readonly string[]): SearchRunHandle {
    if (!kroger) throw new Error("Sale checks need Kroger on");
    const key = JSON.stringify([userId.toHexString(), locationId, [...terms].sort()]);
    let run = running.get(key);
    if (!run) {
      const stopper = new AbortController();
      stoppers.add(stopper);
      run = runSearches({
        kroger,
        locationId,
        terms,
        now: () => now().getTime(),
        signal: stopper.signal,
        log: options.log,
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

    // 1. The user's store, through the cache.
    const onSkipped = skippedTo(log);
    const profile = await getProfile(userId, onSkipped);
    if (profile.krogerOptOut) return checked(nothing("off"));
    if (profile.krogerLocationId === null) return checked(nothing("noStore"));
    let store;
    try {
      store = await kroger.getStore(profile.krogerLocationId);
    } catch (error) {
      if (!isKrogerError(error)) throw error;
      log.warn({ krogerError: error.kind }, "Kroger store lookup failed for a sale check");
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
          seed: explorationSeed(userId.toHexString(), checkedAt),
          now: checkedAt,
        }).filter((term) => searchTermFor(term) !== null && !terms.includes(term))
      : [];

    // 3. The searches: the recipe terms' run is the one the route shares, so neither waits on a second search.
    const groups = [terms, explorationTerms].filter((group) => group.length > 0);
    const runs = await Promise.all(groups.map((group) => searches(userId, locationId, group).answer(timeLimitMs)));
    const termsChecked = runs.reduce((sum, run) => sum + run.termsChecked, 0);
    const termsSkipped = runs.reduce((sum, run) => sum + run.termsSkipped, 0);
    if (termsChecked === 0 && termsSkipped > 0) return checked(nothing("failed", termsSkipped));

    // 4. The math, with the user's rules, purchases and settings, as the marks have it.
    const dealsByItem = ingredientDeals({
      products: runs.flatMap((run) => run.products).map(toDealProduct),
      terms: [...terms, ...explorationTerms],
      purchaseItems,
      settings,
      profile,
      now: checkedAt,
      timezone,
    });
    const onSale = (group: readonly string[]) =>
      group
        .flatMap((itemKey) => {
          const deals = dealsByItem.get(itemKey);
          return deals ? [{ itemKey, best: Math.max(...deals.map((deal) => deal.discount)) }] : [];
        })
        // Stable: equal discounts keep the terms' order, items in the most recipes first.
        .sort((a, b) => b.best - a.best)
        .map(({ itemKey }) => itemKey);

    return checked({
      status: "ok",
      yours: onSale(terms),
      exploration: onSale(explorationTerms),
      termsChecked,
      termsSkipped,
    });
  }

  return {
    searches,
    saleItemsFor,
    close() {
      for (const stopper of stoppers) stopper.abort();
    },
  };
}

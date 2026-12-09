/**
 * `GET /api/recipe-deals` (Phase 5 T6): the user's saved recipes ranked by
 * their main ingredients on sale at their Kroger store, and the deals behind
 * each mark. Registered only when KROGER_MODE isn't off, so it's a 404 while
 * it is.
 *
 * Each request searches Kroger then, through the adapter's in-memory cache,
 * for the main ingredients of the user's recipes (`selectRecipeTerms`), and
 * answers within DEALS_TIME_LIMIT_MS with what's found (searches.ts). Nothing
 * it finds is written anywhere: the deal math is pure (`@todo-app/shared/deals`),
 * the reply is no-store, and the logs carry counts only. Only the adapter's
 * usage counter writes, as every Kroger call does.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  ingredientDeals,
  rankRecipesOnSale,
  selectRecipeTerms,
  toDealProduct,
  type Deal,
} from "@todo-app/shared/deals";
import { KROGER_TURNED_OFF_MESSAGE, recipeDealsResponseSchema, SHOW_SAVINGS } from "@todo-app/shared/recipe-deals";

import { type KrogerClient, KrogerError } from "../../lib/adapters/kroger";
import { registerNoStore } from "../../lib/cache-headers";
import { sendError } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { requireSession, sessionUserId } from "../auth/require-session";
import { listItemSettings } from "../items/service";
import { getProfile } from "../profile/service";
import { listPurchaseItems } from "../purchases/service";
import { listRecipes } from "../recipes/service";
import { PER_USER, sendKrogerFailure } from "./replies";
import { DEALS_TIME_LIMIT_MS, runSearches, type SearchRun, type SearchRunHandle } from "./searches";

export type RecipeDealsOptions = {
  /** When the answer goes with what's found; DEALS_TIME_LIMIT_MS by default. A test seam. */
  timeLimitMs?: number;
  /** The clock deals are judged by; the system's by default. A test seam. */
  now?: () => Date;
  /** Whether deals carry the regular price; SHOW_SAVINGS by default. A test seam for C2's outcome. */
  showSavings?: boolean;
};

export type RecipeDealsRoutesOptions = RecipeDealsOptions & { kroger: KrogerClient };

/**
 * Meal planning asks on each visit and after each recipe save (T7), and the
 * cache makes a repeat within the hour cost no Kroger call, so this only
 * guards against hammering.
 */
const DEALS_RATE_LIMIT = { ...PER_USER, max: 20, timeWindow: "1 minute" } as const;

const NO_STORE_CHOSEN = "Choose your Kroger store first";
const STORE_NOT_LISTED = "Your store is no longer listed; choose it again";
const BUSY_MESSAGE = "Sale checks are busy; try again later";

const STORE_FAILURE = { logMessage: "Kroger store lookup failed", busyMessage: BUSY_MESSAGE };
const SEARCH_FAILURE = { logMessage: "Recipe deal searches failed", busyMessage: BUSY_MESSAGE };

export async function registerRecipeDealsRoutes(
  app: FastifyInstance,
  options: RecipeDealsRoutesOptions,
): Promise<void> {
  const { kroger } = options;
  const timeLimitMs = options.timeLimitMs ?? DEALS_TIME_LIMIT_MS;
  const now = options.now ?? (() => new Date());
  const showSavings = options.showSavings ?? SHOW_SAVINGS;

  /**
   * One run per user, store and set of terms while any of its searches is in
   * flight, answered or not: a second request joins it rather than searching
   * again, and takes its own answer, with whatever the run has found by then.
   * Each request still reads the user's own data and does its own math, so
   * an edit saved meanwhile still shows in its ranking.
   */
  const running = new Map<string, SearchRunHandle>();

  // Searches still running after their answer stop starting new ones when the server closes.
  // Each run has its own signal, so one never collects every in-flight search's listener.
  const stoppers = new Set<AbortController>();
  app.addHook("onClose", () => {
    for (const stopper of stoppers) stopper.abort();
  });

  function searchesFor(request: FastifyRequest, locationId: string, terms: string[]): SearchRunHandle {
    // By the set of terms: a recipe save can reorder the same set, which is ranked by how many recipes use each.
    const key = JSON.stringify([sessionUserId(request).toHexString(), locationId, [...terms].sort()]);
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
        log: app.log,
      });
      running.set(key, run);
      void run.done.finally(() => {
        running.delete(key);
        stoppers.delete(stopper);
      });
    }
    return run;
  }

  registerNoStore(app);
  app.addHook("onRequest", requireSession);

  app.get("/", { config: { rateLimit: DEALS_RATE_LIMIT } }, async (request, reply) => {
    const userId = sessionUserId(request);
    const onSkipped = logSkipped(request);

    // 1. The user's store, through the cache.
    const profile = await getProfile(userId, onSkipped);
    // The screens don't ask when Kroger is off; one that does (a stale tab) searches nothing.
    if (profile.krogerOptOut) {
      return sendError(reply, 409, KROGER_TURNED_OFF_MESSAGE);
    }
    if (profile.krogerLocationId === null) {
      return sendError(reply, 409, NO_STORE_CHOSEN);
    }
    let store;
    try {
      store = await kroger.getStore(profile.krogerLocationId);
    } catch (error) {
      return sendKrogerFailure(request, reply, error, STORE_FAILURE);
    }
    // T3 never saves a store without a time zone; one Kroger has since changed is as good as gone.
    if (!store || store.timezone === null) {
      return sendError(reply, 409, STORE_NOT_LISTED);
    }
    const { timezone } = store;

    // 2. What to search for.
    const [recipes, settings, purchaseItems] = await Promise.all([
      listRecipes(userId, onSkipped),
      listItemSettings(userId, onSkipped),
      listPurchaseItems(userId, onSkipped),
    ]);
    const { terms, ingredientItems } = selectRecipeTerms({ recipes, settings });

    // 3. The searches.
    const run = await searchesFor(request, store.locationId, terms).answer(timeLimitMs);
    if (terms.length > 0 && run.termsChecked === 0) {
      return sendNothingChecked(request, reply, run);
    }

    // 4. The math. Nothing here is written anywhere.
    const checkedAt = now();
    const dealsByItem = ingredientDeals({
      products: run.products.map(toDealProduct),
      terms,
      purchaseItems,
      settings,
      profile,
      now: checkedAt,
      timezone,
      showSavings,
    });
    const ranked = rankRecipesOnSale({ recipes, ingredientItems, dealsByItem });
    const deals: Record<string, Deal[]> = {};
    for (const [itemKey, itemDeals] of dealsByItem) {
      deals[itemKey] = itemDeals.map(({ deal }) => deal);
    }

    // 5. The answer. Counts only in the log: never a term, an item or the store.
    request.log.info(
      { termsChecked: run.termsChecked, termsSkipped: run.termsSkipped, recipesOnSale: ranked.length },
      "Recipe deals answered",
    );
    return reply.send(
      recipeDealsResponseSchema.parse({
        store: { name: store.name },
        checkedAt: new Date(run.oldestReadAt ?? checkedAt.getTime()).toISOString(),
        partial: run.termsSkipped > 0,
        termsChecked: run.termsChecked,
        termsSkipped: run.termsSkipped,
        showSavings,
        recipes: ranked,
        deals,
      }),
    );
  });
}

/**
 * Not one search finished: there's nothing to mark, so the screen shows that
 * sales couldn't be checked rather than an empty, partial answer. Said as the
 * store routes say a Kroger failure: the error that stopped the run, with its
 * retry-after, or the failure every term met. A run that ran out of time with
 * searches still going is Kroger not answering, whatever one term met.
 */
function sendNothingChecked(request: FastifyRequest, reply: FastifyReply, run: SearchRun): FastifyReply {
  const error = run.stoppedBy ?? new KrogerError(run.everyTermFailedWith ?? "unavailable");
  return sendKrogerFailure(request, reply, error, SEARCH_FAILURE);
}

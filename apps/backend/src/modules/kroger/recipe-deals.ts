/**
 * `GET /api/recipe-deals` (Phase 5 T6): the user's saved recipes ranked by
 * their main ingredients on sale at their Kroger store, and the deals behind
 * each mark. Registered only when KROGER_MODE isn't off, so it's a 404 while
 * it is.
 *
 * Each request searches Kroger then, through the adapter's in-memory cache,
 * for the main ingredients of the user's recipes (`selectRecipeTerms`), and
 * answers within DEALS_TIME_LIMIT_MS with what's found (searches.ts). Its
 * runs are the sale checks' (sale-checks.ts), which the idea writer's sale
 * list shares (Phase 6 T4). Nothing it finds is written anywhere: the deal
 * math is pure (`@todo-app/shared/deals`), the reply is no-store, and the
 * logs carry counts only. Only the adapter's usage counter writes, as every
 * Kroger call does.
 *
 * With the model on, it marks the current batch's meal ideas too (Phase 6
 * T6): their main ingredients that aren't among the recipe terms are searched
 * in a run of their own, at most EXPLORATION_TERMS_MAX, anchors first. That
 * run waits until the recipe run has started its last search, as
 * `saleItemsFor`'s exploration run does, so it never takes a request slot
 * ahead of the recipes' marks. The recipes are judged by their own run's
 * products alone, so what Meal planning marks doesn't hang on the ideas and
 * matches `saleItemsFor`'s `yours`; the ideas' items by both runs'. `partial`
 * and the term counts are the recipe run's.
 *
 * With the product check on (Phase 6 T10, LLM_PRODUCT_CHECK), the matches
 * code can't decide are settled by the model after the searches, within its
 * own time limit (product-checks.ts); a pair counts only when the model says
 * the product is the item. Off, or failing, the marks are Phase 5's.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  rankRecipesOnSale,
  searchTermFor,
  selectRecipeTerms,
  type Deal,
  type ItemDeal,
  type RankedRecipe,
} from "@todo-app/shared/deals";
import { EXPLORATION_TERMS_MAX } from "@todo-app/shared/meal-ideas";
import { KROGER_TURNED_OFF_MESSAGE, recipeDealsResponseSchema, SHOW_SAVINGS } from "@todo-app/shared/recipe-deals";

import { type KrogerClient, KrogerError } from "../../lib/adapters/kroger";
import { registerNoStore } from "../../lib/cache-headers";
import { sendError } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { requireSession, sessionUserId } from "../auth/require-session";
import { listItemSettings } from "../items/service";
import { getProfile } from "../profile/service";
import { listPurchaseItems } from "../purchases/service";
import { ideasForMarks, type IdeaForMarks } from "../meal-ideas/service";
import { listRecipes } from "../recipes/service";
import { PER_USER, sendKrogerFailure } from "./replies";
import { newestReads, type SaleChecks } from "./sale-checks";
import { DEALS_TIME_LIMIT_MS, type SearchRun } from "./searches";

export type RecipeDealsOptions = {
  /** When the answer goes with what's found; DEALS_TIME_LIMIT_MS by default. A test seam. */
  timeLimitMs?: number;
  /** The clock deals are judged by; the system's by default. A test seam. */
  now?: () => Date;
  /** Whether deals carry the regular price; SHOW_SAVINGS by default. A test seam for C2's outcome. */
  showSavings?: boolean;
};

export type RecipeDealsRoutesOptions = RecipeDealsOptions & {
  kroger: KrogerClient;
  saleChecks: SaleChecks;
  /** Whether to mark the current batch's meal ideas too: the model is on. */
  ideas: boolean;
};

/** An idea's line's id while it's ranked: unique across ideas, and its place in the idea after the slash. */
const ideaLineId = (ideaId: string, lineId: string) => `${ideaId}/${lineId}`;

/**
 * The ideas' items to search beyond the recipe terms: each idea's anchors
 * first, then the items in the most ideas, at most EXPLORATION_TERMS_MAX.
 * Picked from every idea's lines (`ingredientItems`, by line id), not from
 * `selectRecipeTerms`' capped terms, so an anchor in one idea alone is never
 * cut before it's put first.
 */
function ideaTerms(
  ideas: readonly IdeaForMarks[],
  ingredientItems: ReadonlyMap<string, string>,
  recipeTerms: readonly string[],
): string[] {
  const anchors = new Set(ideas.flatMap((idea) => idea.anchors));
  const searched = new Set(recipeTerms);
  const ideasByItem = new Map<string, Set<string>>();
  for (const idea of ideas) {
    for (const line of idea.ingredients) {
      const itemKey = ingredientItems.get(line.id);
      if (itemKey === undefined || searched.has(itemKey) || searchTermFor(itemKey) === null) continue;
      const using = ideasByItem.get(itemKey) ?? new Set<string>();
      using.add(idea.id);
      ideasByItem.set(itemKey, using);
    }
  }
  return [...ideasByItem]
    .sort(
      ([a, aIdeas], [b, bIdeas]) =>
        Number(anchors.has(b)) - Number(anchors.has(a)) || bIdeas.size - aIdeas.size || (a < b ? -1 : a > b ? 1 : 0),
    )
    .slice(0, EXPLORATION_TERMS_MAX)
    .map(([itemKey]) => itemKey);
}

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
  const { kroger, saleChecks } = options;
  const timeLimitMs = options.timeLimitMs ?? DEALS_TIME_LIMIT_MS;
  const now = options.now ?? (() => new Date());
  const showSavings = options.showSavings ?? SHOW_SAVINGS;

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
    const [recipes, settings, purchaseItems, ideas] = await Promise.all([
      listRecipes(userId, onSkipped),
      listItemSettings(userId, onSkipped),
      listPurchaseItems(userId, onSkipped),
      options.ideas ? ideasForMarks(userId, now()) : Promise.resolve([]),
    ]);
    const { terms, ingredientItems } = selectRecipeTerms({ recipes, settings });
    const ideaRecipes = ideas.map((idea) => ({
      ...idea,
      ingredients: idea.ingredients.map((line) => ({ ...line, id: ideaLineId(idea.id, line.id) })),
    }));
    const ideaItems = selectRecipeTerms({ recipes: ideaRecipes, settings }).ingredientItems;
    const extraTerms = ideaTerms(ideaRecipes, ideaItems, terms);

    // 3. The searches. A request joins the user's run for the same terms while any of its searches is in
    // flight, answered or not, and takes its own answer. It still reads the user's own data and does its own
    // math, so an edit saved meanwhile still shows in its ranking. The ideas' run waits its turn behind the
    // recipe run's, as `saleItemsFor`'s exploration run does.
    const recipeRun = saleChecks.searches(userId, store.locationId, terms);
    const ideaRunHandle =
      extraTerms.length > 0
        ? saleChecks.searches(userId, store.locationId, extraTerms, { kind: "ideas", after: recipeRun.allStarted })
        : undefined;
    const [run, ideaRun] = await Promise.all([recipeRun.answer(timeLimitMs), ideaRunHandle?.answer(timeLimitMs)]);
    if (terms.length > 0 && run.termsChecked === 0) {
      return sendNothingChecked(request, reply, run);
    }
    const readTimes = [run.oldestReadAt, ideaRun?.oldestReadAt ?? null].filter((time) => time !== null);

    // 4. The math. Nothing here is written anywhere. The recipes' items by their own run's products only, so
    // another run's product never marks a recipe; the ideas' own items by both runs'. The product check (T10),
    // when it's on, settles both groups' undecided matches in one call, the recipes' first.
    const checkedAt = now();
    const [recipeProducts, ideaProducts] = newestReads([run, ideaRun]);
    const [recipeDeals, ideaDeals] = await saleChecks.dealsFor(
      userId,
      [
        { terms, products: recipeProducts },
        { terms: extraTerms, products: [...recipeProducts, ...ideaProducts] },
      ],
      { purchaseItems, settings, profile, now, timezone, showSavings, log: request.log },
    );
    const dealsByItem = new Map<string, ItemDeal[]>([...recipeDeals, ...ideaDeals]);
    const ranked = rankRecipesOnSale({ recipes, ingredientItems, dealsByItem: recipeDeals });
    const rankedIdeas = rankRecipesOnSale({
      recipes: ideaRecipes,
      ingredientItems: ideaItems,
      dealsByItem,
    }).map((idea): RankedRecipe => ({
      ...idea,
      onSale: idea.onSale.map((line) => ({ ...line, ingredientId: line.ingredientId.slice(idea.recipeId.length + 1) })),
    }));
    const deals: Record<string, Deal[]> = {};
    for (const [itemKey, itemDeals] of dealsByItem) {
      deals[itemKey] = itemDeals.map(({ deal }) => deal);
    }

    // 5. The answer. Counts only in the log: never a term, an item or the store.
    request.log.info(
      {
        termsChecked: run.termsChecked,
        termsSkipped: run.termsSkipped,
        ideaTermsChecked: ideaRun?.termsChecked ?? 0,
        ideaTermsSkipped: ideaRun?.termsSkipped ?? 0,
        recipesOnSale: ranked.length,
        ideasOnSale: rankedIdeas.length,
      },
      "Recipe deals answered",
    );
    return reply.send(
      recipeDealsResponseSchema.parse({
        store: { name: store.name },
        checkedAt: new Date(readTimes.length > 0 ? Math.min(...readTimes) : checkedAt.getTime()).toISOString(),
        // The recipes' searches only: the band's "couldn't be checked" is about them.
        partial: run.termsSkipped > 0,
        termsChecked: run.termsChecked,
        termsSkipped: run.termsSkipped,
        showSavings,
        recipes: ranked,
        ideas: rankedIdeas,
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

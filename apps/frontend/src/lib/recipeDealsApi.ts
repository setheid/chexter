/**
 * `GET /api/recipe-deals` (Phase 5 T6's route, shown by T7). Only the Meal
 * planning chunk imports this module, so the deal schemas load with that
 * screen, not with the app; the store calls stay in krogerApi.ts.
 *
 * The reply is `no-store`: the service worker keeps none, so offline this
 * fails rather than answers from a cache.
 */
import { recipeDealsResponseSchema, type RecipeDealsResponse } from "@todo-app/shared/recipe-deals";

import { request } from "./api";

/** The user's recipes with ingredients on sale at their store. A 409 means no store, or one Kroger no longer lists. */
export async function getRecipeDeals(signal?: AbortSignal): Promise<RecipeDealsResponse> {
  return request("/recipe-deals", { method: "GET", signal }, recipeDealsResponseSchema);
}

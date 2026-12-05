/**
 * The sale marks on Meal planning (Phase 5 T7): the "2 on sale" chip, and
 * "Good this week" at the top of the Recipes tab in each of its states.
 * Sales show as notes on the user's own recipes, never as products to browse.
 */
import { useId, type ReactNode } from "react";

import { GOOD_THIS_WEEK_MAX } from "@todo-app/shared/recipe-deals";
import type { Recipe } from "@todo-app/shared";

import type { RecipeDealsState } from "../hooks/useRecipeDeals";
import { formatCheckedAt } from "../lib/dealFormat";
import { joinIngredientNames, type RecipeMarks } from "../lib/recipeMarks";

/** "2 on sale": text, so the mark isn't color alone. */
export function SaleChip({ count }: { count: number }) {
  return <span className="sale-chip">{count} on sale</span>;
}

type GoodThisWeekProps = {
  state: RecipeDealsState;
  recipes: readonly Recipe[];
  /** By recipe id, in the answer's ranking. */
  marks: ReadonlyMap<string, RecipeMarks>;
  onOpenRecipe: (recipeId: string) => void;
  onOpenPreferences: () => void;
};

function DealsNote({ children }: { children: ReactNode }) {
  return <p className="deals-note">{children}</p>;
}

/**
 * The best recipes this week, or one line in their place: no store, checking,
 * couldn't check. Nothing at all when Kroger is off, when offline (the app's
 * banner says so), or when nothing is on sale.
 */
export function GoodThisWeek({ state, recipes, marks, onOpenRecipe, onOpenPreferences }: GoodThisWeekProps) {
  const headingId = useId();
  switch (state.status) {
    case "off":
    case "offline":
      return null;
    case "no-store":
      return (
        <DealsNote>
          <button type="button" className="text-link" onClick={onOpenPreferences}>
            Choose your Kroger store in Preferences
          </button>{" "}
          to see which ingredients are on sale.
        </DealsNote>
      );
    case "loading":
      return <DealsNote>Checking sales at your store…</DealsNote>;
    case "error":
      return <DealsNote>Sales couldn&apos;t be checked right now.</DealsNote>;
    case "ready": {
      const { response } = state;
      const byId = new Map(recipes.map((recipe) => [recipe.id, recipe]));
      const top = [...marks]
        .flatMap(([recipeId, recipeMarks]) => {
          const recipe = byId.get(recipeId);
          return recipe ? [{ recipe, marks: recipeMarks }] : [];
        })
        .slice(0, GOOD_THIS_WEEK_MAX);
      if (top.length === 0 && !response.partial) {
        return null;
      }
      return (
        <section className="deals-band" aria-labelledby={headingId}>
          <div>
            <h4 id={headingId}>Good this week</h4>
            <p className="deals-band-sub">
              Sales at <span className="deals-store">{response.store.name}</span> · checked{" "}
              {formatCheckedAt(response.checkedAt)}
            </p>
            {response.partial ? <p className="deals-band-sub">Some ingredients couldn&apos;t be checked.</p> : null}
          </div>
          {top.length > 0 ? (
            <ul className="deals-rows">
              {top.map(({ recipe, marks: recipeMarks }) => (
                <li key={recipe.id}>
                  <button type="button" className="deals-pick" onClick={() => onOpenRecipe(recipe.id)}>
                    <span className="deals-pick-name">
                      <span className="swatch-dot" style={{ background: recipe.color }} aria-hidden="true" />
                      {recipe.name}
                    </span>
                    <SaleChip count={recipeMarks.count} />
                    <span className="deals-pick-items">{joinIngredientNames(recipeMarks.names)}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      );
    }
  }
}

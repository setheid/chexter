/**
 * The sale marks on Meal planning (Phase 5 T7): the "2 on sale" chip, and
 * "Good this week" at the top of the Recipes tab in each of its states.
 * Sales show as notes on the user's own recipes, never as products to browse.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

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
  /**
   * Turns Kroger off for the user, from the no-store line; resolves to whether
   * it saved. Absent: the line doesn't offer it.
   */
  onTurnOff?: () => Promise<boolean>;
  /** Kroger was turned off from here this visit: the line says how to turn it back on. */
  turnedOff?: boolean;
};

function DealsNote({ children }: { children: ReactNode }) {
  return <p className="deals-note">{children}</p>;
}

/**
 * "Kroger is off", after it was turned off from the no-store line. Focus moves
 * to its button, since the one that was pressed went with the line.
 */
function TurnedOffNote({ onOpenPreferences }: { onOpenPreferences: () => void }) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => buttonRef.current?.focus(), []);
  return (
    <DealsNote>
      Kroger is off. You can turn it back on in{" "}
      <button ref={buttonRef} type="button" className="text-link" onClick={onOpenPreferences}>
        Preferences
      </button>
      .
    </DealsNote>
  );
}

/**
 * The best recipes this week, or one line in their place: no store, checking,
 * couldn't check. Nothing at all when Kroger is off, when offline (the app's
 * banner says so), or when nothing is on sale. With no store, the line also
 * offers to turn Kroger off, for someone with no Kroger near them; once they
 * do, it says how to turn it back on, for the rest of the visit.
 */
export function GoodThisWeek({
  state,
  recipes,
  marks,
  onOpenRecipe,
  onOpenPreferences,
  onTurnOff,
  turnedOff = false,
}: GoodThisWeekProps) {
  const headingId = useId();
  const [turningOff, setTurningOff] = useState(false);
  // Set at once, so a second press before the next render sends nothing.
  const turningOffRef = useRef(false);

  async function turnOff() {
    // aria-disabled, not disabled, while it saves: focus stays on the button.
    if (!onTurnOff || turningOffRef.current) return;
    turningOffRef.current = true;
    setTurningOff(true);
    try {
      await onTurnOff();
    } finally {
      turningOffRef.current = false;
      setTurningOff(false);
    }
  }

  switch (state.status) {
    case "off":
    case "opted-out":
      return turnedOff ? <TurnedOffNote onOpenPreferences={onOpenPreferences} /> : null;
    case "offline":
      return null;
    case "no-store":
      return (
        <DealsNote>
          <button type="button" className="text-link" onClick={onOpenPreferences}>
            Choose your Kroger store in Preferences
          </button>{" "}
          to see which ingredients are on sale.
          {onTurnOff ? (
            <>
              {" "}
              No Kroger near you?{" "}
              <button
                type="button"
                className="text-link"
                aria-disabled={turningOff || undefined}
                onClick={() => void turnOff()}
              >
                {turningOff ? "Turning Kroger off…" : "Turn Kroger off"}
              </button>
              .
            </>
          ) : null}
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

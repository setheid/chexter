/**
 * Under an on-sale ingredient in the recipe details (Phase 5 T7): a "See the
 * deal" disclosure, whose list renders only while it is open. The list loads
 * with the Meal planning chunk: in a chunk of its own it cost the app's entry
 * more than it weighs (Rolldown split the JSX runtime out of a shared chunk).
 */
import { useId, useState } from "react";

import type { Deal } from "@todo-app/shared/recipe-deals";

import { DealList } from "./DealList";

type Props = {
  ingredientName: string;
  deals: readonly Deal[];
};

export function IngredientDeals({ ingredientName, deals }: Props) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className="ingredient-deals">
      <button
        type="button"
        className="deal-toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="deal-toggle-caret" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
        {deals.length === 1 ? "See the deal" : `See ${deals.length} deals`}
        {/* The space outside the span: inside, a name computation trims it ("dealsfor"). */}{" "}
        <span className="sr-only">for {ingredientName}</span>
      </button>
      <div id={panelId} hidden={!open}>
        {open ? <DealList deals={deals} /> : null}
      </div>
    </div>
  );
}

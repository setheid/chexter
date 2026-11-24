/**
 * Pure shopping-list generation algorithm (PRD "Meal Planning" §5). Lives in
 * `shared` so the backend can use it for the real Generate action and the
 * frontend can use the exact same math to render a live pending-list preview
 * before the user commits anything to the Groceries bucket.
 */
import { parseLeadingAmount } from "./amounts";
import { groceryItemKey } from "./items";

// Measures that scale continuously and keep up to 2 decimals of precision.
// Everything else (packaged goods, and any unit we don't recognize) rounds up
// to a whole number at render time.
const CONTINUOUS_UNITS = new Set([
  "lb",
  "lbs",
  "pound",
  "pounds",
  "oz",
  "ounce",
  "ounces",
  "g",
  "gram",
  "grams",
  "kg",
  "kilogram",
  "kilograms",
  "ml",
  "l",
  "liter",
  "liters",
  "litre",
  "litres",
  "cup",
  "cups",
  "tbsp",
  "tablespoon",
  "tablespoons",
  "tsp",
  "teaspoon",
  "teaspoons",
  "pinch",
  "pinches",
  "quart",
  "quarts",
  "qt",
  "pint",
  "pints",
  "pt",
  "gallon",
  "gallons",
]);

export type ScaledQuantity = {
  /** Raw, un-rounded scaled amount. */
  numeric: number;
  /** Unit token preserved for display, e.g. "lbs", "bag". Empty when unitless. */
  unit: string;
  /** Whether the unit is sold in whole packages and must round up at render. */
  packaged: boolean;
  /** Terminal rendered string for unmergeable mixed-unit combinations. */
  displayOverride: string | null;
};

export type ShoppingSourceIngredient = {
  name: string;
  bestStore: string | null;
  storeQuantity: string;
  /** Pantry staples (spices, oil, milk): cap the merged total at whatever the
   * single largest recipe request is, instead of summing across recipes. */
  bulk?: boolean;
};

export type ShoppingSource = {
  /** The planned recipe these ingredients come from. */
  recipeId: string;
  ingredients: ShoppingSourceIngredient[];
  factor: number;
};

export type ShoppingLine = {
  /** The name as the first recipe that has the item spells it. */
  name: string;
  /**
   * The item the line is for (`groceryItemKey`). Lines merge by it, and the
   * pending list's ignore and amount choices are keyed by it.
   */
  itemKey: string;
  /** The merged quantity, before packaging round-up. */
  quantity: ScaledQuantity;
  /** The recipes the line came from, each once, in the order they were met. */
  recipeIds: string[];
  /** Rendered, fully-merged quantity (packaging rounding applied). */
  display: string;
  bestStore: string | null;
  /** The task note text: quantity plus best store when present. */
  detail: string;
};

export function formatNumber(value: number) {
  if (Number.isInteger(value)) {
    return String(value);
  }

  return value
    .toFixed(2)
    .replace(/\.00$/, "")
    .replace(/(\.\d*[1-9])0+$/, "$1");
}

export function isPackagedUnit(unit: string) {
  const normalized = unit.trim().toLowerCase().replace(/\.$/, "");
  return !CONTINUOUS_UNITS.has(normalized);
}

/**
 * Scale a raw `storeQuantity` string by `factor` without rounding. Packaging
 * round-up is recorded via the `packaged` flag and applied later at render
 * time so multiple recipe contributions sum *before* rounding up (e.g. two
 * recipes each needing half a bag should yield one bag, not two).
 */
export function scaleStoreQuantity(storeQuantity: string, factor: number): ScaledQuantity {
  const trimmed = storeQuantity.trim();
  if (!trimmed) {
    return { numeric: 0, unit: "", packaged: true, displayOverride: null };
  }

  const { amount, rest } = parseLeadingAmount(trimmed);
  const unit = rest.trim();

  return {
    numeric: amount * factor,
    unit,
    packaged: unit ? isPackagedUnit(unit) : true,
    displayOverride: null,
  };
}

/** One amount of one unit, as a grocery task stores it. */
export type SingleAmount = { numeric: number; unit: string; packaged: boolean };

/**
 * A typed amount from the pending list, when it is exactly one amount that
 * the note can show as typed: a leading number or "a"/"an" ("1 1/2 lbs",
 * "a bag", "3") and a unit with no other amount in it. Anything else is null,
 * as a mixed-unit line is: no leading number ("none", "bunch"), a second
 * amount ("2 lbs + 8 oz", "1-2 lbs"), an amount that isn't a positive number
 * ("1/0 lbs", "0 lbs"), or part of a package ("1/2 bag"), which can't be
 * bought and can't be rounded up without disagreeing with what was typed.
 */
export function parseTypedQuantity(text: string): SingleAmount | null {
  const trimmed = text.trim();
  if (!/^(\d|\.\d|an?\s)/i.test(trimmed)) {
    return null;
  }

  const { amount, rest } = parseLeadingAmount(trimmed);
  const unit = rest.trim();
  if (/[\d+]/.test(unit) || !Number.isFinite(amount) || amount <= 0) {
    return null;
  }

  const packaged = unit ? isPackagedUnit(unit) : true;
  if (packaged && !Number.isInteger(amount)) {
    return null;
  }
  return { numeric: amount, unit, packaged };
}

function unitKey(quantity: ScaledQuantity) {
  return quantity.unit.trim().toLowerCase().replace(/\.$/, "");
}

function canMerge(left: ScaledQuantity, right: ScaledQuantity) {
  if (left.displayOverride || right.displayOverride) {
    return false;
  }

  return unitKey(left) === unitKey(right);
}

/**
 * Combine two scaled quantities. Same-unit amounts are summed and kept
 * fractional; mismatched units fall back to a concatenated display string
 * (unit-aware reconciliation such as oz<->lbs is a v2 concern per the PRD).
 * Bulk ingredients take the larger of the two instead of summing, so a
 * pantry staple requested by several recipes doesn't multiply.
 */
export function mergeScaledQuantities(left: ScaledQuantity, right: ScaledQuantity, bulk = false): ScaledQuantity {
  if (canMerge(left, right)) {
    return {
      numeric: bulk ? Math.max(left.numeric, right.numeric) : left.numeric + right.numeric,
      unit: left.unit || right.unit,
      packaged: left.packaged || right.packaged,
      displayOverride: null,
    };
  }

  return {
    numeric: 0,
    unit: "",
    packaged: false,
    displayOverride: `${renderQuantity(left)} + ${renderQuantity(right)}`,
  };
}

/**
 * The amount a merged quantity renders with: whole packages rounded up,
 * measures rounded to 2 decimals. Meaningless for a mixed-unit quantity
 * (`displayOverride`), which has no one amount.
 */
export function renderedAmount(quantity: ScaledQuantity): number {
  return quantity.packaged ? Math.ceil(quantity.numeric - 1e-9) : Math.round(quantity.numeric * 100) / 100;
}

/** Render a fully-merged quantity, applying whole-package round-up last. */
export function renderQuantity(quantity: ScaledQuantity): string {
  if (quantity.displayOverride) {
    return quantity.displayOverride;
  }

  const value = renderedAmount(quantity);
  return quantity.unit ? `${formatNumber(value)} ${quantity.unit}` : formatNumber(value);
}

export function ingredientLine(display: string, bestStore: string | null) {
  return bestStore ? `${display} · ${bestStore}` : display;
}

type AggregatedIngredient = {
  name: string;
  itemKey: string;
  quantity: ScaledQuantity;
  recipeIds: Set<string>;
  bestStore: string | null;
};

/**
 * Pure aggregation: scale, merge by item key ("Chicken thighs" and "chicken
 * thigh" are one line), and render every line. Contains all of the generation
 * correctness logic and is fully testable without a database — and shared
 * verbatim between the backend's real Generate action and the frontend's live
 * pending preview.
 */
export function aggregateShoppingList(sources: ShoppingSource[]): ShoppingLine[] {
  // Each name's key, worked out once: normalizing isn't free, and a name
  // usually appears in several recipes.
  const keyByName = new Map<string, string>();
  function keyOf(name: string) {
    let key = keyByName.get(name);
    if (key === undefined) {
      key = groceryItemKey(name);
      keyByName.set(name, key);
    }
    return key;
  }

  // An item is bulk if any source marks it so; decide up front so merging
  // doesn't depend on recipe order.
  const bulkKeys = new Set<string>();
  for (const source of sources) {
    for (const ingredient of source.ingredients) {
      if (ingredient.bulk) {
        bulkKeys.add(keyOf(ingredient.name));
      }
    }
  }

  const aggregated = new Map<string, AggregatedIngredient>();
  for (const source of sources) {
    for (const ingredient of source.ingredients) {
      const itemKey = keyOf(ingredient.name);
      const scaledQuantity = scaleStoreQuantity(ingredient.storeQuantity, source.factor);
      const existing = aggregated.get(itemKey);

      if (!existing) {
        aggregated.set(itemKey, {
          name: ingredient.name.trim(),
          itemKey,
          quantity: scaledQuantity,
          recipeIds: new Set([source.recipeId]),
          bestStore: ingredient.bestStore,
        });
        continue;
      }

      existing.quantity = mergeScaledQuantities(existing.quantity, scaledQuantity, bulkKeys.has(itemKey));
      existing.recipeIds.add(source.recipeId);
      if (!existing.bestStore && ingredient.bestStore) {
        existing.bestStore = ingredient.bestStore;
      }
    }
  }

  return Array.from(aggregated.values()).map((ingredient) => {
    const display = renderQuantity(ingredient.quantity);
    return {
      name: ingredient.name,
      itemKey: ingredient.itemKey,
      quantity: ingredient.quantity,
      recipeIds: Array.from(ingredient.recipeIds),
      display,
      bestStore: ingredient.bestStore,
      detail: ingredientLine(display, ingredient.bestStore),
    };
  });
}

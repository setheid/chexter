/**
 * Pure shopping-list generation algorithm (PRD "Meal Planning" §5). Lives in
 * `shared` so the backend can use it for the real Generate action and the
 * frontend can use the exact same math to render a live pending-list preview
 * before the user commits anything to the Groceries bucket.
 */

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
  ingredients: ShoppingSourceIngredient[];
  factor: number;
};

export type ShoppingLine = {
  name: string;
  normalizedName: string;
  /** Rendered, fully-merged quantity (packaging rounding applied). */
  display: string;
  bestStore: string | null;
  /** The task note text: quantity plus best store when present. */
  detail: string;
};

export function normalizeIngredientName(name: string) {
  return name.trim().toLowerCase();
}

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

function parseFraction(raw: string) {
  const [numerator, denominator] = raw.split("/");
  const denominatorValue = Number.parseFloat(denominator);
  if (!denominatorValue) {
    return Number.NaN;
  }

  return Number.parseFloat(numerator) / denominatorValue;
}

/**
 * Extract the leading amount from a store-quantity string. Handles integers,
 * decimals, fractions ("1/2"), mixed numbers ("1 1/2"), and the article
 * "a"/"an" (-> 1). A bare unit with no leading number (e.g. "bunch") is also
 * treated as 1 so it can merge with numeric counterparts.
 */
export function parseLeadingAmount(trimmed: string): { amount: number; rest: string } {
  const mixed = trimmed.match(/^(\d+)\s+(\d+)\/(\d+)\s*(.*)$/);
  if (mixed) {
    const [, whole, numerator, denominator, rest] = mixed;
    return { amount: Number.parseFloat(whole) + parseFraction(`${numerator}/${denominator}`), rest };
  }

  const fraction = trimmed.match(/^(\d+\/\d+)\s*(.*)$/);
  if (fraction) {
    const [, frac, rest] = fraction;
    return { amount: parseFraction(frac), rest };
  }

  const decimalOrInt = trimmed.match(/^(\d*\.\d+|\d+)\s*(.*)$/);
  if (decimalOrInt) {
    const [, num, rest] = decimalOrInt;
    return { amount: Number.parseFloat(num), rest };
  }

  const article = trimmed.match(/^an?\s+(.*)$/i);
  if (article) {
    return { amount: 1, rest: article[1] };
  }

  return { amount: 1, rest: trimmed };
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

/** Render a fully-merged quantity, applying whole-package round-up last. */
export function renderQuantity(quantity: ScaledQuantity): string {
  if (quantity.displayOverride) {
    return quantity.displayOverride;
  }

  const value = quantity.packaged ? Math.ceil(quantity.numeric - 1e-9) : Math.round(quantity.numeric * 100) / 100;
  return quantity.unit ? `${formatNumber(value)} ${quantity.unit}` : formatNumber(value);
}

export function ingredientLine(display: string, bestStore: string | null) {
  return bestStore ? `${display} · ${bestStore}` : display;
}

type AggregatedIngredient = {
  name: string;
  normalizedName: string;
  quantity: ScaledQuantity;
  bestStore: string | null;
  bulk: boolean;
};

/**
 * Pure aggregation: scale, merge by ingredient name (case-insensitive), and
 * render every line. Contains all of the generation correctness logic and is
 * fully testable without a database — and shared verbatim between the
 * backend's real Generate action and the frontend's live pending preview.
 */
export function aggregateShoppingList(sources: ShoppingSource[]): ShoppingLine[] {
  const aggregated = new Map<string, AggregatedIngredient>();

  // A name is bulk if any source marks it so; decide up front so merging
  // doesn't depend on recipe order.
  const bulkNames = new Set<string>();
  for (const source of sources) {
    for (const ingredient of source.ingredients) {
      if (ingredient.bulk) {
        bulkNames.add(normalizeIngredientName(ingredient.name));
      }
    }
  }

  for (const source of sources) {
    for (const ingredient of source.ingredients) {
      const normalizedName = normalizeIngredientName(ingredient.name);
      const scaledQuantity = scaleStoreQuantity(ingredient.storeQuantity, source.factor);
      const bulk = bulkNames.has(normalizedName);
      const existing = aggregated.get(normalizedName);

      if (!existing) {
        aggregated.set(normalizedName, {
          name: ingredient.name.trim(),
          normalizedName,
          quantity: scaledQuantity,
          bestStore: ingredient.bestStore,
          bulk,
        });
        continue;
      }

      existing.quantity = mergeScaledQuantities(existing.quantity, scaledQuantity, bulk);
      if (!existing.bestStore && ingredient.bestStore) {
        existing.bestStore = ingredient.bestStore;
      }
    }
  }

  return Array.from(aggregated.values()).map((ingredient) => {
    const display = renderQuantity(ingredient.quantity);
    return {
      name: ingredient.name,
      normalizedName: ingredient.normalizedName,
      display,
      bestStore: ingredient.bestStore,
      detail: ingredientLine(display, ingredient.bestStore),
    };
  });
}

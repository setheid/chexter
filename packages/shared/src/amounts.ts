/**
 * Reading the amount at the start of a quantity or a recipe line ("1 1/2
 * lbs", "a bunch"). Its own module because both the shopping list (scaling
 * store quantities) and item identity (dropping the amount from a line) use
 * it, and the shopping list also needs item identity.
 */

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

/**
 * Product-type rules in plain language: "Pasta: always gluten-free · prefer
 * Barilla · never auto-pick Kraft". The Preferences screen (T8) shows it, and
 * Phase 6 puts it in the suggestion prompt. Its own module, imported as
 * `@todo-app/shared/describe-rule`, because it reads the product-type labels,
 * which the frontend's entry chunk shouldn't carry (see product-types.ts).
 */
import { PRODUCT_TYPES } from "./product-types";
import { ALL_PRODUCTS, capitalize, productTagLabel, QUALITY_TIERS, type ProductTypeRule } from "./profile";

/** "Pasta" for `pasta`, "All products" for `"*"`, and a type not on the list as typed, capitalized. */
export function productTypeLabel(productTypeKey: string): string {
  if (productTypeKey === ALL_PRODUCTS) {
    return "All products";
  }
  const listed = PRODUCT_TYPES.find((type) => type.key === productTypeKey);
  return listed ? listed.label : capitalize(productTypeKey);
}

const and = new Intl.ListFormat("en", { type: "conjunction" });
const or = new Intl.ListFormat("en", { type: "disjunction" });

/**
 * One line per rule, its parts joined by " · ": "always" for required tags,
 * "prefer" and "never auto-pick" for tags and brands, and "buy" for the
 * quality tier.
 */
export function describeRule(rule: ProductTypeRule): string {
  const parts: string[] = [];
  if (rule.require.length) {
    parts.push(`always ${and.format(rule.require.map(productTagLabel))}`);
  }
  const preferred = [...rule.preferTags.map(productTagLabel), ...rule.preferBrands];
  if (preferred.length) {
    parts.push(`prefer ${or.format(preferred)}`);
  }
  const avoided = [...rule.avoidTags.map(productTagLabel), ...rule.avoidBrands];
  if (avoided.length) {
    parts.push(`never auto-pick ${or.format(avoided)}`);
  }
  if (rule.qualityTier) {
    const tier = QUALITY_TIERS.find((entry) => entry.key === rule.qualityTier)?.label ?? rule.qualityTier;
    parts.push(`buy ${tier.toLowerCase()}`);
  }
  return `${productTypeLabel(rule.productTypeKey)}: ${parts.join(" · ")}`;
}

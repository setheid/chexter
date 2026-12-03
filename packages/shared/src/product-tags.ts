/**
 * The product tags (Phase 4 T5), on their own so a module that only needs
 * the list (the recipe-deals contract, Phase 5 T4) doesn't load the profile's
 * schemas. `@todo-app/shared/profile` re-exports them.
 */

/**
 * What a product can be labeled. Each means the product says so on its label
 * (Kroger's product data: its claims, allergens and declarations), so Phase 7
 * can check each one against a product. Closed: a tag Phase 7 can't check
 * would be a rule it can't keep.
 */
export const PRODUCT_TAGS = [
  { key: "glutenFree", label: "gluten-free" },
  { key: "organic", label: "organic" },
  { key: "nonGmo", label: "non-GMO" },
  { key: "dairyFree", label: "dairy-free" },
  { key: "vegan", label: "vegan" },
  { key: "vegetarian", label: "vegetarian" },
  { key: "nutFree", label: "nut-free" },
  { key: "kosher", label: "kosher" },
  { key: "lowSodium", label: "low sodium" },
  { key: "noSugarAdded", label: "no sugar added" },
] as const;

export type ProductTag = (typeof PRODUCT_TAGS)[number]["key"];

export function productTagLabel(tag: ProductTag): string {
  return PRODUCT_TAGS.find((entry) => entry.key === tag)?.label ?? tag;
}

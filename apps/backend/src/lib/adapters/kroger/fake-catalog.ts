/**
 * The fake Kroger client's catalog: three stores and about 60 products, all
 * invented. No real store, product, price, category or label string: brands
 * are made up apart from Kroger's own brands (which `splitBrand` needs), and
 * categories and claims read "Example …".
 *
 * Promo windows are day offsets from the fake's clock, so tests and e2e never
 * go stale. Each case later tasks need is here:
 * - a promo; no promo; a promo not below regular; a promo too small to count;
 *   an expired promo; one with a far-future expiry;
 * - by-weight items; an out-of-stock item on sale; a product with no brand;
 * - gluten-free and plain pasta; organic and plain onions, both on sale;
 * - cheese, eggs, milk, butter, olive oil, rice and bread on sale, which a
 *   recipe's main ingredients must not count;
 * - a brand to avoid ("Valuemax"), on sale and cheapest;
 * - a near miss for relevance: "chicken thigh seasoning" under "chicken thighs";
 * - a second store whose promos differ, and which offers no pickup;
 * - a store with no time zone;
 * - two products the fake cart answers its own way: one it doesn't confirm
 *   and one it refuses (Phase 7 T2);
 * - one product in two sizes, the smaller on sale and cheaper per unit
 *   (Phase 7 T4).
 */

export type FakeStoreSpec = {
  locationId: string;
  chain: string;
  name: string;
  address: { addressLine1: string; city: string; state: string; zipCode: string };
  timezone: string | null;
  pickup: boolean | null;
};

export const FAKE_STORES: readonly FakeStoreSpec[] = [
  {
    locationId: "00000001",
    chain: "EXAMPLE",
    name: "Example Market Exampleton",
    address: { addressLine1: "100 Example St", city: "Exampleton", state: "OH", zipCode: "00001" },
    timezone: "America/New_York",
    pickup: true,
  },
  {
    locationId: "00000002",
    chain: "EXAMPLE",
    name: "Example Market Sampleville",
    address: { addressLine1: "200 Example St", city: "Sampleville", state: "CA", zipCode: "00002" },
    timezone: "America/Los_Angeles",
    pickup: false,
  },
  {
    locationId: "00000003",
    chain: "EXAMPLE",
    name: "Example Market Testburg",
    address: { addressLine1: "300 Example St", city: "Testburg", state: "TX", zipCode: "00003" },
    timezone: null,
    pickup: true,
  },
];

/** The second store, whose promos differ from the other two. */
export const FAKE_STORE_WITH_OTHER_PROMOS = "00000002";

/**
 * A sale, in days from the fake's clock. Its price took effect at the start of
 * the store-local day `from` days away (always past: T1 found no promo with a
 * future effective date) and ends at 23:59:59.999 store-local on the day `to`
 * days away, as Kroger's do. `to: "far"` is a far-future expiry.
 */
export type FakePromo = { price: number; from: number; to: number | "far" };

export type FakeProductSpec = {
  upc: string;
  brand: string | null;
  description: string;
  categories: string[];
  size: string;
  soldBy: "UNIT" | "WEIGHT";
  regular: number;
  promo?: FakePromo;
  /** The promo at FAKE_STORE_WITH_OTHER_PROMOS, when it differs: null for none there. */
  otherStorePromo?: FakePromo | null;
  stockLevel?: "HIGH" | "LOW" | "TEMPORARILY_OUT_OF_STOCK";
  organic?: boolean;
  declarations?: string[];
  allergens?: { name: string; level: string }[];
};

const MEAT = ["Example Meat"];
const SEAFOOD = ["Example Seafood"];
const PRODUCE = ["Example Produce"];
const PASTA = ["Example Pasta"];
const DAIRY = ["Example Dairy"];
const PANTRY = ["Example Pantry"];
const BAKERY = ["Example Bakery"];
const NATURAL = ["Example Natural Foods"];

const ON_SALE: FakePromo = { price: 0, from: -2, to: 4 };
const sale = (price: number, window: Partial<FakePromo> = {}): FakePromo => ({ ...ON_SALE, ...window, price });

const WHEAT = [{ name: "Example Wheat", level: "Contains" }];
const EGG = [{ name: "Example Egg", level: "Contains" }];
const MILK = [{ name: "Example Milk", level: "Contains" }];

let next = 1;
/** UPCs are 13 digits, numbered in catalog order: 0000000000001, 0000000000002, … */
const p = (spec: Omit<FakeProductSpec, "upc">): FakeProductSpec => ({
  upc: String(next++).padStart(13, "0"),
  ...spec,
});

export const FAKE_PRODUCTS: readonly FakeProductSpec[] = [
  // Chicken thighs
  p({
    brand: "Kroger",
    description: "Kroger® Boneless Skinless Chicken Thighs",
    categories: MEAT,
    size: "1.5 lb",
    soldBy: "UNIT",
    regular: 5.99,
    promo: sale(3.99),
    otherStorePromo: null,
  }),
  p({
    brand: "Simple Truth Organic",
    description: "Simple Truth Organic® Boneless Skinless Chicken Thighs",
    categories: MEAT,
    size: "1.25 lb",
    soldBy: "UNIT",
    regular: 8.49,
    otherStorePromo: sale(6.99),
    organic: true,
  }),
  p({
    brand: "Meadowbrook",
    description: "Meadowbrook Bone-In Chicken Thighs",
    categories: MEAT,
    size: "1 lb",
    soldBy: "WEIGHT",
    regular: 2.49,
    promo: sale(1.99),
  }),
  p({
    brand: "Valuemax",
    description: "Valuemax Chicken Thighs Family Pack",
    categories: MEAT,
    size: "3 lb",
    soldBy: "UNIT",
    regular: 6.99,
    promo: sale(4.49),
  }),
  p({
    brand: "Spice Trail",
    description: "Spice Trail Chicken Thigh Seasoning",
    categories: PANTRY,
    size: "2.5 oz",
    soldBy: "UNIT",
    regular: 3.29,
    promo: sale(2.49),
  }),
  // Chicken breast
  p({
    brand: "Kroger",
    description: "Kroger® Boneless Skinless Chicken Breasts",
    categories: MEAT,
    size: "2 lb",
    soldBy: "UNIT",
    regular: 9.99,
    promo: sale(6.99, { from: -1, to: 5 }),
  }),
  p({
    brand: "Meadowbrook",
    description: "Meadowbrook Chicken Breast Tenderloins",
    categories: MEAT,
    size: "1 lb",
    soldBy: "UNIT",
    regular: 6.49,
  }),
  // Ground beef
  p({
    brand: "Kroger",
    description: "Kroger® 80% Lean Ground Beef",
    categories: MEAT,
    size: "1 lb",
    soldBy: "UNIT",
    regular: 5.49,
    promo: sale(4.49, { from: -6, to: 0 }),
  }),
  p({
    brand: "Simple Truth Organic",
    description: "Simple Truth Organic® 85% Lean Ground Beef",
    categories: MEAT,
    size: "1 lb",
    soldBy: "UNIT",
    regular: 7.99,
    organic: true,
  }),
  p({
    brand: "Prairie Ranch",
    description: "Prairie Ranch 93% Lean Ground Beef",
    categories: MEAT,
    size: "1 lb",
    soldBy: "UNIT",
    regular: 6.99,
    // Ended yesterday.
    promo: sale(5.49, { from: -10, to: -1 }),
  }),
  p({
    brand: "Prairie Ranch",
    description: "Prairie Ranch Beef Stew Meat",
    categories: MEAT,
    size: "1 lb",
    soldBy: "UNIT",
    regular: 6.99,
    otherStorePromo: sale(5.49),
  }),
  // Pork chops
  p({
    brand: "Kroger",
    description: "Kroger® Bone-In Pork Chops",
    categories: MEAT,
    size: "1 lb",
    soldBy: "WEIGHT",
    regular: 3.99,
    promo: sale(2.99, { from: -3, to: 3 }),
  }),
  p({
    brand: "Prairie Ranch",
    description: "Prairie Ranch Boneless Pork Loin Chops",
    categories: MEAT,
    size: "1.25 lb",
    soldBy: "UNIT",
    regular: 7.49,
  }),
  // Ground turkey
  p({
    brand: "Meadowbrook",
    description: "Meadowbrook 93% Lean Ground Turkey",
    categories: MEAT,
    size: "1 lb",
    soldBy: "UNIT",
    regular: 5.29,
    promo: sale(3.99),
  }),
  p({
    brand: "Simple Truth Organic",
    description: "Simple Truth Organic® Ground Turkey",
    categories: MEAT,
    size: "1 lb",
    soldBy: "UNIT",
    regular: 7.49,
    organic: true,
  }),
  // Salmon
  p({
    brand: "Harbor Catch",
    description: "Harbor Catch Atlantic Salmon Fillet",
    categories: SEAFOOD,
    size: "1 lb",
    soldBy: "WEIGHT",
    regular: 10.99,
    promo: sale(8.99, { to: "far" }),
    otherStorePromo: null,
  }),
  p({
    brand: "Kroger",
    description: "Kroger® Frozen Wild Pink Salmon Fillets",
    categories: SEAFOOD,
    size: "2 lb",
    soldBy: "UNIT",
    regular: 12.99,
    promo: sale(9.99),
    stockLevel: "TEMPORARILY_OUT_OF_STOCK",
  }),
  // Shrimp
  p({
    brand: "Harbor Catch",
    description: "Harbor Catch Raw Large Shrimp",
    categories: SEAFOOD,
    size: "1 lb",
    soldBy: "UNIT",
    regular: 9.99,
    promo: sale(7.99),
  }),
  p({
    brand: "Harbor Catch",
    description: "Harbor Catch Frozen Cooked Shrimp",
    categories: SEAFOOD,
    size: "2 lb",
    soldBy: "UNIT",
    regular: 14.99,
    // About 1% off: too small to count.
    promo: sale(14.79),
  }),
  // Tofu
  p({
    brand: "Golden Field",
    description: "Golden Field Extra Firm Tofu",
    categories: NATURAL,
    size: "14 oz",
    soldBy: "UNIT",
    regular: 2.49,
    promo: sale(1.99),
  }),
  p({
    brand: "Simple Truth Organic",
    description: "Simple Truth Organic® Firm Tofu",
    categories: NATURAL,
    size: "14 oz",
    soldBy: "UNIT",
    regular: 2.79,
    organic: true,
  }),
  // Pasta
  p({
    brand: "Pasta Nonna",
    description: "Pasta Nonna Spaghetti",
    categories: PASTA,
    size: "16 oz",
    soldBy: "UNIT",
    regular: 1.79,
    promo: sale(1.0),
    allergens: WHEAT,
  }),
  p({
    brand: "Golden Field",
    description: "Golden Field Spaghetti",
    categories: PASTA,
    size: "16 oz",
    soldBy: "UNIT",
    regular: 1.49,
    // A promo that isn't below the regular price.
    promo: sale(1.49),
    allergens: WHEAT,
  }),
  p({
    brand: "Pasta Nonna",
    description: "Pasta Nonna Gluten Free Spaghetti",
    categories: PASTA,
    size: "12 oz",
    soldBy: "UNIT",
    regular: 3.49,
    promo: sale(2.79),
    declarations: ["Gluten Free"],
  }),
  p({
    brand: "Golden Field",
    description: "Golden Field Penne Rigate",
    categories: PASTA,
    size: "16 oz",
    soldBy: "UNIT",
    regular: 1.59,
    promo: sale(1.25),
    allergens: WHEAT,
  }),
  p({
    brand: "Kroger",
    description: "Kroger® Penne",
    categories: PASTA,
    size: "16 oz",
    soldBy: "UNIT",
    regular: 1.25,
    allergens: WHEAT,
  }),
  p({
    brand: "Pasta Nonna",
    description: "Pasta Nonna Gluten Free Penne",
    categories: PASTA,
    size: "12 oz",
    soldBy: "UNIT",
    regular: 3.49,
    declarations: ["Gluten Free"],
  }),
  // Onions: organic and plain, both on sale
  p({
    brand: "Kroger",
    description: "Kroger® Yellow Onions",
    categories: PRODUCE,
    size: "3 lb",
    soldBy: "UNIT",
    regular: 3.49,
    promo: sale(2.49),
  }),
  p({
    brand: "Simple Truth Organic",
    description: "Simple Truth Organic® Yellow Onions",
    categories: PRODUCE,
    size: "2 lb",
    soldBy: "UNIT",
    regular: 3.99,
    promo: sale(2.99),
    otherStorePromo: null,
    organic: true,
  }),
  p({
    brand: null,
    description: "Red Onion",
    categories: PRODUCE,
    size: "1 lb",
    soldBy: "WEIGHT",
    regular: 1.49,
  }),
  // Tomatoes
  p({
    brand: null,
    description: "Roma Tomatoes",
    categories: PRODUCE,
    size: "1 lb",
    soldBy: "WEIGHT",
    regular: 1.29,
    promo: sale(0.99),
  }),
  p({
    brand: "Sunny Acres",
    description: "Sunny Acres Cherry Tomatoes",
    categories: PRODUCE,
    size: "10 oz",
    soldBy: "UNIT",
    regular: 3.49,
  }),
  p({
    brand: "Kroger",
    description: "Kroger® Diced Tomatoes",
    categories: PANTRY,
    size: "14.5 oz",
    soldBy: "UNIT",
    regular: 1.09,
    promo: sale(0.79),
  }),
  // Bell peppers
  p({
    brand: null,
    description: "Green Bell Pepper",
    categories: PRODUCE,
    size: "1 each",
    soldBy: "UNIT",
    regular: 0.99,
    promo: sale(0.69),
  }),
  p({
    brand: null,
    description: "Red Bell Pepper",
    categories: PRODUCE,
    size: "1 each",
    soldBy: "UNIT",
    regular: 1.49,
  }),
  // Broccoli
  p({
    brand: null,
    description: "Broccoli Crowns",
    categories: PRODUCE,
    size: "1 lb",
    soldBy: "WEIGHT",
    regular: 1.99,
    promo: sale(1.49),
    otherStorePromo: null,
  }),
  p({
    brand: "Simple Truth Organic",
    description: "Simple Truth Organic® Broccoli Florets",
    categories: PRODUCE,
    size: "12 oz",
    soldBy: "UNIT",
    regular: 3.99,
    otherStorePromo: sale(2.99),
    organic: true,
  }),
  // Spinach
  p({
    brand: "Sunny Acres",
    description: "Sunny Acres Baby Spinach",
    categories: PRODUCE,
    size: "5 oz",
    soldBy: "UNIT",
    regular: 3.49,
    promo: sale(2.5),
    stockLevel: "LOW",
  }),
  p({
    brand: "Simple Truth Organic",
    description: "Simple Truth Organic® Baby Spinach",
    categories: PRODUCE,
    size: "5 oz",
    soldBy: "UNIT",
    regular: 3.99,
    organic: true,
  }),
  // Potatoes
  p({
    brand: "Kroger",
    description: "Kroger® Russet Potatoes",
    categories: PRODUCE,
    size: "5 lb",
    soldBy: "UNIT",
    regular: 3.99,
    promo: sale(2.99),
  }),
  p({
    brand: "Sunny Acres",
    description: "Sunny Acres Yukon Gold Potatoes",
    categories: PRODUCE,
    size: "3 lb",
    soldBy: "UNIT",
    regular: 4.49,
  }),
  // Carrots
  p({
    brand: "Kroger",
    description: "Kroger® Carrots",
    categories: PRODUCE,
    size: "2 lb",
    soldBy: "UNIT",
    regular: 1.79,
    promo: sale(1.29),
  }),
  // Zucchini
  p({
    brand: null,
    description: "Zucchini",
    categories: PRODUCE,
    size: "1 lb",
    soldBy: "WEIGHT",
    regular: 1.49,
    promo: sale(0.99),
  }),
  // Garlic
  p({
    brand: null,
    description: "Garlic",
    categories: PRODUCE,
    size: "1 each",
    soldBy: "UNIT",
    regular: 0.69,
  }),
  p({
    brand: "Spice Trail",
    description: "Spice Trail Garlic Powder",
    categories: PANTRY,
    size: "3 oz",
    soldBy: "UNIT",
    regular: 2.99,
    promo: sale(1.99),
  }),
  // Avocado, lemon
  p({
    brand: null,
    description: "Hass Avocado",
    categories: PRODUCE,
    size: "1 each",
    soldBy: "UNIT",
    regular: 1.25,
    promo: sale(0.88),
  }),
  p({
    brand: null,
    description: "Lemon",
    categories: PRODUCE,
    size: "1 each",
    soldBy: "UNIT",
    regular: 0.79,
  }),
  // On hand, not main ingredients: on sale, and must not count
  p({
    brand: "Kroger",
    description: "Kroger® Sharp Cheddar Cheese",
    categories: DAIRY,
    size: "8 oz",
    soldBy: "UNIT",
    regular: 2.99,
    promo: sale(1.99),
    allergens: MILK,
  }),
  p({
    brand: "Meadowbrook",
    description: "Meadowbrook Shredded Mozzarella Cheese",
    categories: DAIRY,
    size: "8 oz",
    soldBy: "UNIT",
    regular: 3.49,
    allergens: MILK,
  }),
  p({
    brand: "Kroger",
    description: "Kroger® Grade A Large Eggs",
    categories: DAIRY,
    size: "12 ct",
    soldBy: "UNIT",
    regular: 3.29,
    promo: sale(2.49),
    allergens: EGG,
  }),
  p({
    brand: "Simple Truth Organic",
    description: "Simple Truth Organic® Cage Free Large Brown Eggs",
    categories: DAIRY,
    size: "12 ct",
    soldBy: "UNIT",
    regular: 5.99,
    organic: true,
    allergens: EGG,
  }),
  p({
    brand: "Kroger",
    description: "Kroger® 2% Reduced Fat Milk",
    categories: DAIRY,
    size: "1 gal",
    soldBy: "UNIT",
    regular: 3.49,
    promo: sale(2.99),
    allergens: MILK,
  }),
  p({
    brand: "Simple Truth Organic",
    description: "Simple Truth Organic® Whole Milk",
    categories: DAIRY,
    size: "1/2 gal",
    soldBy: "UNIT",
    regular: 4.29,
    organic: true,
    allergens: MILK,
  }),
  p({
    brand: "Meadowbrook",
    description: "Meadowbrook Salted Butter",
    categories: DAIRY,
    size: "16 oz",
    soldBy: "UNIT",
    regular: 4.99,
    promo: sale(3.99),
    allergens: MILK,
  }),
  p({
    brand: "Golden Field",
    description: "Golden Field Extra Virgin Olive Oil",
    categories: PANTRY,
    size: "16.9 fl oz",
    soldBy: "UNIT",
    regular: 8.99,
    promo: sale(6.99),
  }),
  p({
    brand: "Kroger",
    description: "Kroger® Olive Oil",
    categories: PANTRY,
    size: "17 fl oz",
    soldBy: "UNIT",
    regular: 6.49,
  }),
  p({
    brand: "Kroger",
    description: "Kroger® Long Grain White Rice",
    categories: PANTRY,
    size: "2 lb",
    soldBy: "UNIT",
    regular: 2.19,
    promo: sale(1.69),
  }),
  p({
    brand: "Golden Field",
    description: "Golden Field Whole Wheat Bread",
    categories: BAKERY,
    size: "20 oz",
    soldBy: "UNIT",
    regular: 3.49,
    promo: sale(2.5),
    allergens: WHEAT,
  }),
  // Added last, so no UPC above moves. A deal code can't place (Phase 6 T10): "pork shoulder roast" has no type, so
  // for "pork shoulder" or "pork" it's `ambiguous`, and it counts only once the product check says it's the item.
  p({
    brand: "Prairie Ranch",
    description: "Prairie Ranch Pork Shoulder Roast",
    categories: MEAT,
    size: "1 lb",
    soldBy: "WEIGHT",
    regular: 2.99,
    promo: sale(1.99),
  }),
  // Added last, so no UPC above moves. Phase 7's fake cart answers these two its own way (user-fake.ts), so e2e can
  // drive a send that Kroger doesn't confirm and one it refuses: adding the crackers times out (`unknown`), and
  // adding the soda is refused (400, CART-9999), adding nothing else in that call.
  p({
    brand: "Crunchwell",
    description: "Example Unconfirmed Crackers",
    categories: PANTRY,
    size: "9 oz",
    soldBy: "UNIT",
    regular: 3.17,
  }),
  p({
    brand: "Fizzbrook",
    description: "Example Refused Soda",
    categories: ["Example Beverages"],
    size: "2 l",
    soldBy: "UNIT",
    regular: 1.83,
  }),
  // Added last, so no UPC above moves (Phase 7 T4): the gallon's half-gallon size, on sale, so two of these beat the
  // gallon per unit. Approving either size approves both (`productLineKey`).
  p({
    brand: "Kroger",
    description: "Kroger® 2% Reduced Fat Milk",
    categories: DAIRY,
    size: "1/2 gal",
    soldBy: "UNIT",
    regular: 2.29,
    promo: sale(1.39),
    allergens: MILK,
  }),
];

function upcOf(description: string): string {
  const spec = FAKE_PRODUCTS.find((product) => product.description === description);
  if (!spec) throw new Error(`The fake catalog has no "${description}"`);
  return spec.upc;
}

/** Adding this product to the fake cart answers `unknown` (a timeout), as if Kroger's answer was lost. */
export const FAKE_UNCONFIRMED_UPC = upcOf("Example Unconfirmed Crackers");
/** Adding this product to the fake cart is refused: 400 with `FAKE_REFUSED_CODE`, and none of its call's items added. */
export const FAKE_REFUSED_UPC = upcOf("Example Refused Soda");
/** An invented cart error code, in the shape of Kroger's. */
export const FAKE_REFUSED_CODE = "CART-9999";

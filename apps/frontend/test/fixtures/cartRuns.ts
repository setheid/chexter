/**
 * Kroger cart runs for the cart's tests (Phase 7 T6 and T7), typed from the
 * contract. Every product, price and store is invented.
 */
import type { CartCandidate, CartLine, CartRun } from "@todo-app/shared/cart-runs";

let nextUpc = 1;

/** A product a line could send; priced and in stock unless said otherwise. */
export function cand(overrides: Partial<CartCandidate> & { description: string }): CartCandidate {
  const upc = overrides.upc ?? String(nextUpc++).padStart(13, "0");
  const price = overrides.price === undefined ? 3.49 : overrides.price;
  const packageCount = overrides.packageCount ?? 1;
  return {
    productId: upc,
    upc,
    brand: null,
    size: null,
    soldBy: "UNIT",
    byWeight: false,
    price,
    promoPrice: null,
    regularPrice: null,
    promoEndsDay: null,
    stockLevel: "HIGH",
    tags: [],
    approval: null,
    bought: false,
    avoided: false,
    eligible: true,
    unavailableReason: null,
    packageCount,
    lineCost: price === null ? null : Math.round(price * packageCount * 100) / 100,
    ...overrides,
  };
}

/** A line, matched to its first candidate unless said otherwise. */
export function line(overrides: Partial<CartLine> & { id: string; title: string }): CartLine {
  const candidates = overrides.candidates ?? [];
  const first = candidates[0];
  return {
    todoId: `todo-${overrides.id}`,
    itemKey: overrides.title.toLowerCase(),
    need: null,
    needText: null,
    status: "matched",
    reviewReason: null,
    reviewed: false,
    skipReason: null,
    pick: "approved",
    chosenBy: "default",
    selectedUpc: first?.upc ?? null,
    offer: null,
    rate: null,
    packageCount: first?.packageCount ?? 1,
    countSetByUser: false,
    surplusNote: null,
    searchTerm: null,
    candidates,
    selected: null,
    sendResult: null,
    rejectCode: null,
    taskActive: true,
    ...overrides,
  };
}

export function run(overrides: Partial<CartRun> = {}): CartRun {
  return {
    id: "507f1f77bcf86cd799439011",
    status: "needsApproval",
    weekIso: "2026-12-21",
    store: {
      locationId: "00000001",
      chain: "EXAMPLE",
      name: "Example Market Exampleton",
      address: { addressLine1: "100 Example St", city: "Exampleton", state: "OH", zipCode: "00001" },
      timezone: "America/New_York",
      pickup: true,
    },
    includeOtherStores: false,
    leftOut: 0,
    builtAt: "2026-12-21T20:41:00.000Z",
    pricesAsOf: "2026-12-21T20:41:00.000Z",
    pricesStale: false,
    stale: false,
    lines: [],
    estimatedTotal: 0,
    sentAt: null,
    sendSummary: null,
    sentBefore: null,
    failure: null,
    ...overrides,
  };
}

export const BUTTER = cand({
  brand: "Meadowbrook",
  description: "Meadowbrook Salted Butter",
  size: "16 oz",
  price: 4.29,
});
export const MILK = cand({ brand: "Kroger", description: "Kroger® 2% Reduced Fat Milk", size: "1 gal", price: 3.49 });
export const OTHER_MILK = cand({
  brand: "Simple Truth Organic",
  description: "Simple Truth Organic® Whole Milk",
  size: "1/2 gal",
  price: 4.29,
});
export const TURNED_DOWN_MILK = cand({
  brand: "Valuemax",
  description: "Valuemax 2% Milk",
  size: "1 gal",
  price: 2.79,
  approval: "rejected",
  eligible: false,
});
export const SPAGHETTI = cand({
  brand: "Golden Field",
  description: "Golden Field Spaghetti",
  size: "16 oz",
  price: 1.49,
});
export const CHEAPER_SPAGHETTI = cand({
  brand: "Pasta Nonna",
  description: "Pasta Nonna Spaghetti",
  size: "16 oz",
  price: 1.0,
  promoPrice: 1.0,
  regularPrice: 1.79,
});
export const SALMON = cand({
  brand: "Harbor Catch",
  description: "Harbor Catch Atlantic Salmon Fillet",
  size: "1 lb",
  soldBy: "WEIGHT",
  byWeight: true,
  price: 8.99,
});

/** Butter: no amount on the task, so how many needs a look. */
export const butterLine = line({
  id: "butter",
  title: "Butter",
  candidates: [BUTTER],
  status: "needsReview",
  reviewReason: "noAmount",
});

export const milkLine = line({
  id: "milk",
  title: "Milk",
  needText: "1 gal",
  candidates: [MILK, OTHER_MILK, TURNED_DOWN_MILK],
});

/** Spaghetti: the usual, and a cheaper option this week. */
export const spaghettiLine = line({
  id: "spaghetti",
  title: "Spaghetti",
  needText: "32 oz",
  candidates: [
    { ...SPAGHETTI, packageCount: 2, lineCost: 2.98 },
    { ...CHEAPER_SPAGHETTI, packageCount: 2, lineCost: 2 },
  ],
  packageCount: 2,
  offer: { upc: CHEAPER_SPAGHETTI.upc, savingPerLine: 0.98 },
});

/** Salmon: Kroger didn't answer in time. */
export const salmonLine = line({
  id: "salmon",
  title: "Salmon fillet",
  needText: "1 lb",
  candidates: [],
  status: "needsReview",
  reviewReason: "notSearched",
  pick: null,
  chosenBy: null,
});

export const garlicLine = line({
  id: "garlic",
  title: "Garlic powder",
  candidates: [cand({ description: "Spice Trail Garlic Powder" })],
  status: "skipped",
  skipReason: "haveIt",
});

export const yogurtLine = line({
  id: "yogurt",
  title: "Greek yogurt",
  candidates: [cand({ description: "Kroger® Greek Yogurt" })],
  taskActive: false,
});

/** A review with a line in every group but Skipped's plain skip. */
export function reviewRun(overrides: Partial<CartRun> = {}): CartRun {
  return run({
    lines: [butterLine, salmonLine, spaghettiLine, milkLine, garlicLine, yogurtLine],
    estimatedTotal: 6.47,
    ...overrides,
  });
}

/** A line as the server sends it once a send has started: its product in `selected`, and no candidates. */
export function sentLine(overrides: Partial<CartLine> & { id: string; title: string }): CartLine {
  const selected =
    overrides.selected === undefined ? cand({ description: `Example ${overrides.title}` }) : overrides.selected;
  return line({ selected, selectedUpc: selected?.upc ?? null, candidates: [], ...overrides });
}

export const addedMilk = sentLine({ id: "milk", title: "Milk", selected: MILK, sendResult: "added" });
export const addedSpaghetti = sentLine({
  id: "spaghetti",
  title: "Spaghetti",
  selected: SPAGHETTI,
  packageCount: 2,
  sendResult: "added",
});
export const unconfirmedCrackers = sentLine({ id: "crackers", title: "Crackers", sendResult: "unknown" });
export const refusedSoda = sentLine({
  id: "soda",
  title: "Soda",
  sendResult: "rejected",
  rejectCode: "CART-9999",
});
export const unsentButter = sentLine({ id: "butter", title: "Butter", selected: BUTTER });

/** A run a send has settled: everything added, unless said otherwise. */
export function sentRun(overrides: Partial<CartRun> = {}): CartRun {
  return run({
    status: "sentToCart",
    lines: [addedMilk, addedSpaghetti],
    estimatedTotal: 6.47,
    sentAt: "2026-12-21T21:00:00.000Z",
    ...overrides,
  });
}

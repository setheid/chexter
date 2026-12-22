export type View =
  "priorities" | "bucket" | "due-date" | "meal-planning" | "cart" | "purchases" | "preferences" | "invites";

/**
 * Build Kroger cart (Phase 7 T6), for the Groceries list and Meal planning's
 * Shopping List tab: with no store chosen it reads Choose your Kroger store.
 */
export type CartEntry = { storeChosen: boolean; onPress: () => void };

/** Each view's name: on its nav button, as its page heading and in the tab title. A bucket uses its own name. */
export const VIEW_LABELS: Record<Exclude<View, "bucket">, string> = {
  priorities: "Priorities",
  "due-date": "Due date",
  "meal-planning": "Meal planning",
  cart: "Kroger cart",
  purchases: "Purchase history",
  preferences: "Preferences",
  invites: "Invites",
};

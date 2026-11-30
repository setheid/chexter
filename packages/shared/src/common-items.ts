/**
 * Common items (Phase 4 T11): the cold-start checklist on Purchase history.
 * Ticking one records one purchase added by hand, dated when it is saved, so
 * a new account has a staples list before weeks of Groceries tasks have
 * built one. Nothing is back-dated (see the phase's Decisions).
 *
 * Its own module, imported as `@todo-app/shared/common-items`: only the lazy
 * Purchase history screen needs it.
 */

export type CommonItemGroup = {
  name: string;
  /** As the history would name them; each normalizes to its own item key. */
  items: readonly string[];
};

export const COMMON_ITEMS: readonly CommonItemGroup[] = [
  {
    name: "Dairy and eggs",
    items: ["Eggs", "Whole milk", "2% milk", "Butter", "Cheddar cheese", "Greek yogurt", "Sour cream", "Cream cheese"],
  },
  {
    name: "Produce",
    items: [
      "Bananas",
      "Apples",
      "Lemons",
      "Onions",
      "Garlic",
      "Potatoes",
      "Carrots",
      "Tomatoes",
      "Spinach",
      "Avocados",
    ],
  },
  {
    name: "Meat and fish",
    items: ["Chicken breasts", "Chicken thighs", "Ground beef", "Bacon", "Salmon", "Deli turkey"],
  },
  {
    name: "Pantry",
    items: [
      "Rice",
      "Pasta",
      "Olive oil",
      "Peanut butter",
      "Flour",
      "Sugar",
      "Coffee",
      "Cereal",
      "Black beans",
      "Chicken broth",
    ],
  },
  {
    name: "Bakery",
    items: ["Sandwich bread", "Tortillas", "Bagels", "English muffins"],
  },
];

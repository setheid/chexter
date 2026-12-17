/**
 * Shelf categories for product rules ("prefers organic produce", "pasta:
 * always gluten-free"). Its own module, imported as
 * `@todo-app/shared/product-types`, so the frontend's entry chunk doesn't
 * carry the map: only the lazy Preferences and Purchase history screens need
 * it. Phase 5 adds a fallback from Kroger's `categories` for unmapped items.
 */

export const PRODUCT_TYPES = [
  { key: "produce", label: "Produce" },
  { key: "bread", label: "Bread" },
  { key: "tortilla", label: "Tortillas" },
  { key: "pasta", label: "Pasta" },
  { key: "rice", label: "Rice" },
  { key: "grain", label: "Grains" },
  { key: "cereal", label: "Cereal and oats" },
  { key: "cracker", label: "Crackers" },
  { key: "flour", label: "Flour" },
  { key: "baking", label: "Baking supplies" },
  { key: "sweetener", label: "Sugar and sweeteners" },
  { key: "spice", label: "Spices and seasonings" },
  { key: "oil", label: "Oils" },
  { key: "vinegar", label: "Vinegar" },
  { key: "sauce", label: "Sauces" },
  { key: "condiment", label: "Condiments and spreads" },
  { key: "broth", label: "Broth and stock" },
  { key: "canned", label: "Canned vegetables" },
  { key: "bean", label: "Beans and lentils" },
  { key: "nut", label: "Nuts and seeds" },
  { key: "milk", label: "Milk" },
  { key: "cheese", label: "Cheese" },
  { key: "yogurt", label: "Yogurt" },
  { key: "butter", label: "Butter" },
  { key: "cream", label: "Cream" },
  { key: "egg", label: "Eggs" },
  { key: "chicken", label: "Chicken" },
  { key: "beef", label: "Beef" },
  { key: "pork", label: "Pork" },
  { key: "turkey", label: "Turkey" },
  { key: "seafood", label: "Fish and seafood" },
  { key: "tofu", label: "Tofu and tempeh" },
  { key: "snack", label: "Snacks" },
  { key: "beverage", label: "Beverages" },
] as const;

export type ProductTypeKey = (typeof PRODUCT_TYPES)[number]["key"];

const byType = (type: ProductTypeKey, items: readonly string[]) => items.map((item) => [item, type] as const);

/**
 * Item key → product type. Keys are `normalizeItem` output. A multi-word key
 * is listed only when a shorter ending would give the wrong type: "diced
 * tomato" is canned, not produce, "peanut butter" isn't butter, and "green
 * pepper" isn't the spice.
 */
export const PRODUCT_TYPE_BY_ITEM: Readonly<Record<string, ProductTypeKey>> = Object.fromEntries([
  // Fruits and vegetables, and fresh herbs, are all produce, so "prefers
  // organic produce" is one rule.
  ...byType("produce", [
    "apple",
    "arugula",
    "artichoke",
    "asparagus",
    "avocado",
    "banana",
    "banana pepper",
    "basil",
    "basil leaf",
    "beet",
    "bell pepper",
    "blackberry",
    "blueberry",
    "bok choy",
    "broccoli",
    "brussels sprout",
    "cabbage",
    "carrot",
    "cauliflower",
    "celery",
    "chard",
    "cherry",
    "chili",
    "chili pepper",
    "chive",
    "cilantro",
    "corn",
    "cucumber",
    "dill",
    "eggplant",
    "fennel",
    "garlic",
    "garlic clove",
    "ginger",
    "grape",
    "green bean",
    "green pepper",
    "greens",
    "habanero pepper",
    "jalapeño",
    "jalapeño pepper",
    "kale",
    "kiwi",
    "leek",
    "lemon",
    "lettuce",
    "lime",
    "mango",
    "melon",
    "mint",
    "mushroom",
    "okra",
    "onion",
    "orange",
    "orange pepper",
    "parsley",
    "parsnip",
    "pea",
    "peach",
    "pear",
    "pineapple",
    "plum",
    "poblano pepper",
    "potato",
    "radish",
    "raspberry",
    // In a recipe, a red pepper is a vegetable; the spice is "crushed red pepper".
    "red pepper",
    "rosemary",
    "serrano pepper",
    "shallot",
    "spinach",
    "sprout",
    "squash",
    "strawberry",
    "sweet pepper",
    "thyme",
    "tomato",
    "watermelon",
    "yellow pepper",
    "zucchini",
  ]),
  ...byType("bread", ["bagel", "baguette", "bread", "breadcrumb", "bun", "english muffin", "naan", "pita"]),
  ...byType("tortilla", ["tortilla"]),
  ...byType("pasta", [
    "fettuccine",
    "gnocchi",
    "lasagna",
    "linguine",
    "macaroni",
    "noodle",
    "orzo",
    "pasta",
    "penne",
    "spaghetti",
  ]),
  ...byType("rice", ["rice"]),
  ...byType("grain", ["barley", "couscous", "farro", "grits", "quinoa"]),
  ...byType("cereal", ["cereal", "granola", "oats"]),
  ...byType("cracker", ["cracker"]),
  ...byType("flour", ["flour"]),
  ...byType("baking", ["baking powder", "baking soda", "chocolate chip", "cocoa powder", "extract", "yeast"]),
  ...byType("sweetener", ["agave", "honey", "molasses", "sugar", "syrup"]),
  ...byType("spice", [
    "bay leaf",
    "black pepper",
    "cayenne pepper",
    "chili flake",
    "chili powder",
    "cinnamon",
    "clove",
    "crushed red pepper",
    "cumin",
    "dried chili",
    // Fennel itself is produce; its seed and the ground spice aren't.
    "fennel seed",
    "ground black pepper",
    "ground fennel",
    "lemon pepper",
    "nutmeg",
    "oregano",
    "paprika",
    // A bare "pepper" in a recipe ("1 tsp pepper") is black pepper.
    "pepper",
    "peppercorn",
    "powder",
    "red pepper flake",
    "salt",
    "salt and pepper",
    "seasoning",
    "turmeric",
    "white pepper",
  ]),
  ...byType("oil", ["oil"]),
  ...byType("vinegar", ["vinegar"]),
  ...byType("sauce", ["pesto", "salsa", "sauce", "sriracha"]),
  ...byType("condiment", [
    "almond butter",
    "hummus",
    "jam",
    "jelly",
    "ketchup",
    // Bottled; a recipe's lemon itself is produce.
    "lemon juice",
    "lime juice",
    "mayonnaise",
    "mustard",
    "olive",
    "peanut butter",
    "pickle",
    "relish",
  ]),
  ...byType("broth", ["broth", "stock"]),
  // Jarred: "marinated artichoke" isn't the fresh produce.
  ...byType("canned", ["coconut milk", "crushed tomato", "diced tomato", "marinated artichoke", "tomato paste"]),
  ...byType("bean", ["bean", "chickpea", "lentil"]),
  ...byType("nut", ["almond", "cashew", "nut", "peanut", "pecan", "seed", "walnut"]),
  ...byType("milk", ["milk"]),
  ...byType("cheese", [
    "brie",
    "cheddar",
    "cheese",
    "feta",
    "gouda",
    "mozzarella",
    "parmesan",
    "pepper jack",
    "ricotta",
    "swiss",
  ]),
  ...byType("yogurt", ["yogurt"]),
  ...byType("butter", ["butter", "butter stick"]),
  ...byType("cream", ["cream", "creamer", "half and half"]),
  ...byType("egg", ["egg"]),
  ...byType("chicken", [
    "chicken",
    "chicken breast",
    "chicken drumstick",
    "chicken sausage",
    "chicken thigh",
    "chicken wing",
  ]),
  ...byType("beef", ["beef", "brisket", "chuck roast", "steak"]),
  ...byType("pork", [
    "bacon",
    "chorizo",
    "ham",
    "pork",
    "pork chop",
    "pork shoulder",
    "pork tenderloin",
    "prosciutto",
    "sausage",
  ]),
  ...byType("turkey", ["turkey", "turkey bacon", "turkey breast", "turkey sausage"]),
  ...byType("seafood", [
    "catfish",
    "clam",
    "cod",
    "crab",
    "fish",
    "halibut",
    "mussel",
    "salmon",
    "salmon fillet",
    "scallop",
    "shrimp",
    "tilapia",
    "tuna",
  ]),
  ...byType("tofu", ["tempeh", "tofu"]),
  ...byType("snack", ["candy bar", "chip", "cookie", "ice cream", "popcorn", "pretzel"]),
  ...byType("beverage", ["beer", "coffee", "juice", "kombucha", "soda", "tea", "water", "wine"]),
]);

/**
 * An item's product type: the exact item first, then its longest listed
 * ending ("red bell pepper" → `bell pepper`, "penne pasta" → `pasta`), else
 * `null`.
 */
export function productTypeKeyFor(itemKey: string): ProductTypeKey | null {
  for (let start = 0; ;) {
    const key = itemKey.slice(start);
    // Own keys only, so "constructor" isn't read from Object.prototype.
    if (Object.hasOwn(PRODUCT_TYPE_BY_ITEM, key)) {
      return PRODUCT_TYPE_BY_ITEM[key];
    }
    const space = itemKey.indexOf(" ", start);
    if (space === -1) {
      return null;
    }
    start = space + 1;
  }
}

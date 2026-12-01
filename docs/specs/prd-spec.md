# TODO APP PRD

## 1. Vision
 
A web app that goes beyond a simple to-do list to handle any checklist-shaped activity: household and work tasks, travel packing lists, shopping lists, and meal planning that generates a shopping list from selected recipes.
 
Three core surfaces:
- **Priorities** — prioritized items, manually reorderable.
- **Buckets** — all tasks grouped by an arbitrary, user-created bucket (e.g. "Hardware store", "Camping trip packing").
- **Meal Planning** — a recipe library and weekly meal plan that auto-generates a shopping list.

## 2. Data Models
 
```typescript
type User = {
  id: string;
  email: string;
  createdAt: Date;
};
 
type Bucket = {
  id: string;
  userId: string;
  name: string;            // e.g. "Hardware store", "Camping trip packing"
  type: "general" | "shopping" | "packing"; // affects UI hints, not strict enforcement
  createdAt: Date;
  archivedAt: Date | null;
};
 
type Task = {
  id: string;
  userId: string;
  bucketId: string;        // every task belongs to exactly one bucket
  title: string;
  notes: string | null;
  isComplete: boolean;
  isFlagged: boolean;       // drives Priorities screen visibility
  priorityOrder: number;    // manual drag-and-drop order among prioritized tasks
  dueDate: Date | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
  source: "manual" | "mealPlan"; // mealPlan-generated shopping items trace back to recipes
};
 
type Ingredient = {
  id: string;
  recipeId: string;
  name: string;
  quantity: number;
  unit: string;             // e.g. "cup", "oz", "each"
  bestStore: string | null; // e.g. "Kroger", "Whole Foods", "Aldi". Removed in Phase 4 (T13): each item remembers where it's bought, Kroger unless set
  storeQuantity: string;    // the shoppable amount, e.g. "1 bag", "2 lbs" — what actually gets added to the shopping list
};
 
type Recipe = {
  id: string;
  userId: string;
  name: string;
  servings: number;
  instructions: string[];
  ingredients: Ingredient[];
  createdAt: Date;
};
 
type MealPlanEntry = {
  id: string;
  userId: string;
  recipeId: string;
  weekOf: Date;              // which week this meal plan entry belongs to
  servingsPlanned: number;   // can override recipe default, scales storeQuantity math later (v2)
};
```
 
Notes:
- `Task.isFlagged` + `priorityOrder` together drive the Priorities screen. `isFlagged` is the stored field name; in the UI it is surfaced as "Prioritize" / "Unprioritize". There's no cap on prioritized tasks — the user can prioritize as many as they want; `priorityOrder` is only meaningful among prioritized tasks and is set via drag-and-drop.
- Shopping-list items generated from meal planning are still just `Task` rows in a bucket (e.g. an auto-created or designated "Groceries" bucket), tagged with `source: "mealPlan"` so the UI can show a small "from meal plan" indicator and so regenerating the list can identify which items it owns.

## 3. Screens & Behavior
 
### 3.1 Priorities Screen
- Shows all tasks where `isFlagged = true`, across all buckets, ordered by `priorityOrder`.
- Drag-and-drop reordering updates `priorityOrder` for affected tasks (persist on drop, optimistic update in UI).
- No display cap — list grows as long as the user keeps prioritizing things.
- Completing a task here behaves the same as completing it in its bucket (`isComplete` + `completedAt` set); decide whether completed items disappear immediately or stay struck-through until the user dismisses them (recommend: stay visible for the session, then drop off on next load).
- Each task shows which bucket it belongs to, since Priorities aggregates across buckets.

### 3.2 Bucket View
- Lists all buckets as a navigable list/sidebar; selecting one shows its tasks.
- Users can create new buckets on the fly (name + optional type).
- Within a bucket: add task, mark complete, prioritize/unprioritize (toggles Priorities visibility), edit, delete.
- Buckets can be archived rather than deleted outright, so completed trip/packing lists aren't lost.
- Prioritize toggle is available inline here too, not just from Priorities — prioritizing shouldn't require navigating away from the bucket.
- **Recurring tasks**: a task with a `recurrence` rule acts as a template. When the current instance is completed, generate the next occurrence as a new `Task` item with the next `dueDate` calculated from the rule, copying `bucketId`, `title`, `isFlagged`, and `recurrence`. Keep completed past instances in history rather than mutating the same item, so completion history is preserved.

### 3.3 Meal Planning
- **Recipes tab**: grid/list of saved recipes. CRUD for recipes — name, servings, instructions (ordered list), ingredients (with `bestStore` and `storeQuantity`; Phase 4 T13 removed `bestStore`, and where an item is bought is now remembered per item, in Purchase history and on Groceries tasks).
- **Weekly plan view**: pick recipes for the week (e.g. assign recipes to days or just a flat weekly list — recommend starting flat, add day-assignment later if needed).
- **Generate shopping list** action: for each ingredient across selected recipes, scale `quantity` (and proportionally `storeQuantity` where it's a parseable numeric amount, e.g. "2 lbs" scales to "3 lbs" for 1.5x servings) by `servingsPlanned / recipe.servings`, then create or increment a `Task` in the groceries bucket using the scaled amount as the task detail (e.g. "Chicken thighs — 3 lbs"). If the same ingredient appears across multiple recipes, combine into one line rather than duplicating (v1 can do simple string-match on ingredient name; smarter unit-aware merging, e.g. reconciling "oz" and "lbs" for the same ingredient, is a v2 concern). `storeQuantity` values that aren't cleanly numeric (e.g. "1 bag", "a pinch") should round up to the nearest whole unit rather than producing fractional packaging.
- Selecting/deselecting a recipe before generating should update the pending list before it's committed to tasks — i.e. generation is a deliberate action, not live-synced per click.

## 4. Current Implementation Change Requests
- Remove "Capture quickly" component
- "New to-do" should bring up a modal form. User should be able to create a new bucket in that form.
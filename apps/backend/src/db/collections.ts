import type { BucketSystemRole, CuisineSource, RecipeType, Recurrence, UserRole, UserStatus } from "@todo-app/shared";
import type { CartFailure, CartLine, CartRunStatus } from "@todo-app/shared/cart-runs";
import type { SingleAmount } from "@todo-app/shared/shopping-list";
import type { DraftCheckCode, IdeaDraft, NeverSuggestEntry, SaleContext } from "@todo-app/shared/meal-ideas";
import type { ProductRatingStatus } from "@todo-app/shared/item-settings";
import type { KrogerReturnTo } from "@todo-app/shared/kroger-connection";
import type { TasteKind } from "@todo-app/shared/learned-tastes";
import type { ProductTypeRule, QualityTier } from "@todo-app/shared/profile";
import type { MonthlyCount, PurchaseQuantity, PurchaseSource } from "@todo-app/shared/purchases";
import { ObjectId, type CollationOptions, type Collection, type Filter } from "mongodb";

import { getDb } from "./mongo";

export type SessionDocument = {
  _id?: ObjectId;
  // SHA-256 hex (hashToken) of the cookie's session token, never the token
  // itself, so someone who can read the database cannot sign in as anyone
  // with what they find there. Every lookup hashes the cookie's token first.
  token: string;
  userId: ObjectId;
  createdAt: Date;
  expiresAt: Date;
};

type UserBase = {
  _id?: ObjectId;
  // Normalized (trimmed, lowercased) by the shared email schemas. Uniqueness is
  // also enforced case-insensitively by the DB (see userEmailCollation), so a
  // write path that skips the schemas still cannot create a second account.
  email: string;
  displayName: string;
  // argon2id encoded hash; never the password itself.
  passwordHash: string;
  role: UserRole;
  createdAt: Date;
  // null for the bootstrapped admin (T7).
  invitedBy: ObjectId | null;
};

// A signup that has not finalized its invite yet. Login and session creation
// reject it. Signup recovery (reconcileSignups) keys on inviteId and
// pendingSince, so both are required here.
export type PendingUserDocument = UserBase & {
  status: Extract<UserStatus, "pending">;
  inviteId: ObjectId;
  pendingSince: Date;
};

// Activation must $unset inviteId and pendingSince; the type forbids them.
export type ActiveUserDocument = UserBase & {
  status: Extract<UserStatus, "active">;
  inviteId?: never;
  pendingSince?: never;
};

export type UserDocument = PendingUserDocument | ActiveUserDocument;

// Strength 2 compares case-insensitively. The one definition behind every
// case-insensitive unique index, so they can't drift apart.
const caseInsensitiveCollation: CollationOptions = { locale: "en", strength: 2 };

// Collation for users.email uniqueness. Pass it as { collation: userEmailCollation }
// on email lookups so they can use the unique index.
export const userEmailCollation = caseInsensitiveCollation;

// The partial index on pendingSince covers only rows matching this filter. Any
// recovery query must include it (spread it into the filter) or MongoDB cannot
// use the index and scans the collection.
export const pendingUsersFilter = { status: "pending" } as const;

export type InviteDocument = {
  _id?: ObjectId;
  // SHA-256 hex of the raw token. The raw token is never stored.
  tokenHash: string;
  createdBy: ObjectId;
  createdAt: Date;
  expiresAt: Date;
  // In-flight signup reservation (see T4's three-step claim).
  reservedBy: ObjectId | null;
  reservedUntil: Date | null;
  usedAt: Date | null;
  usedByUserId: ObjectId | null;
  revokedAt: Date | null;
};

// Buckets, todos, recipes and meal-plan entries belong to exactly one user.
// Every query over them must filter by userId; a record another user owns is
// reported as not found (404), never as forbidden, so ids leak nothing. A
// reference a client sends (a todo's bucketId, a plan entry's recipeId) must
// be checked with userOwns before it is stored.
export type BucketDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  name: string;
  // Optional fields here and below may be missing on documents stored before
  // they were required (#31, 2026-11-18): every write sets them, and every
  // read goes through the mapper's with*Defaults (see lib/stored-documents).
  type?: "general" | "shopping" | "packing";
  color: string;
  sortOrder: number;
  archivedAt?: Date | null;
  // Marks a bucket the app manages: "groceries" is where generated shopping
  // lists land. Found by this marker, never by name, so the user may rename,
  // retype or archive it, and a bucket they made themselves is never taken
  // over. At most one per user (userId_system_unique); null for the rest.
  system?: BucketSystemRole | null;
  createdAt: Date;
  updatedAt: Date;
};

// Bucket names are unique per user, compared case-insensitively. Pass it as
// { collation: bucketNameCollation } on any name lookup so it uses the index.
export const bucketNameCollation = caseInsensitiveCollation;

/**
 * A generated grocery line, kept in structured form (Phase 4 T3) for the
 * purchase ledger (T7) and the cart builder (Phase 7). Server-side only: the
 * API's Todo doesn't carry it.
 */
export type TodoShopping = {
  /** groceryItemKey of the line, before the user's own merges (the ledger applies those). */
  itemKey: string;
  /** The plan's Monday, "2026-11-23": mondayOf the weekOf's day, which may be any day of the week. */
  weekIso: string;
  /** groceryOccurrenceKey(weekIso, itemKey). */
  occurrenceKey: string;
  /**
   * The amount the note shows: whole packages rounded up, measures to 2
   * decimals (renderedAmount); for a typed amount, the amount as typed
   * (parseTypedQuantity). Null for a mixed-unit line ("2 lbs + 8 oz") and for
   * a typed amount that isn't one whole-package or measured amount.
   */
  quantity: SingleAmount | null;
  /** What the note shows for the amount: the typed override, if there was one. */
  quantityText: string;
  fromRecipeIds: ObjectId[];
};

export type TodoDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  title: string;
  notes?: string | null;
  bucketId: ObjectId | null;
  status: "active" | "completed";
  isFlagged?: boolean;
  source?: "manual" | "mealPlan";
  dueDate: Date | null;
  priorityOrder: number;
  completedAt: Date | null;
  /**
   * Set by shopping-list generation on each task it writes. Missing on tasks
   * added by hand and on ones generated before Phase 4 T3. A title edit sets
   * it to null: the task is no longer the generated line, and regenerating
   * neither updates nor removes it.
   */
  shopping?: TodoShopping | null;
  /**
   * A repeating task's rule and place in its series (Phase 4 T4), as the API
   * sends it: `anchor` and `slot` are "YYYY-MM-DD" days. Missing or null when
   * the task doesn't repeat.
   */
  recurrence?: Recurrence | null;
  /**
   * When the task was last completed or reopened, until that transition's
   * side effects (modules/todos/effects.ts) have run. Missing or null when
   * none are pending; the effects sweep runs any left older than a minute.
   */
  effectsPendingSince?: Date | null;
  /**
   * The occurrence key a cart send recorded the task's purchase under (Phase
   * 7 T5 writes it), so completing the task, and the next cart build, use
   * the same key even after a title edit has cleared `shopping`. Generating a
   * new week's list onto the task unsets it. Missing until a send writes it.
   */
  cartOccurrenceKey?: string | null;
  createdAt: Date;
  updatedAt: Date;
};

// The partial index on effectsPendingSince covers only rows matching this
// filter. The effects sweep's query spreads it in, so it can use the index.
export const pendingEffectsFilter = { effectsPendingSince: { $type: "date" } } as const;

export type IngredientDocument = {
  id: string;
  recipeId: string;
  name: string;
  quantity: string;
  /**
   * Where the recipe said to buy it, before Phase 4 T13. No longer written or
   * read: where an item is bought is the item's own setting
   * (`itemSettings.store`). Stored values are left in place.
   */
  bestStore?: string | null;
  storeQuantity: string;
  bulk?: boolean;
};

export type RecipeDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  name: string;
  servings: number;
  instructions: string[];
  ingredients: IngredientDocument[];
  slot?: RecipeType | null;
  /**
   * The cuisine's key (Phase 6 T3), and who set it. Absent on a recipe saved
   * before T3, which reads as null until the cuisine sweep tags it. A cuisine
   * the user sets is theirs, null included, and the model never replaces it.
   */
  cuisine?: string | null;
  cuisineSource?: CuisineSource | null;
  /**
   * `cuisineInputHash` of the name and ingredient names as saved, written on
   * every save. Absent only on a recipe not saved since before T3.
   */
  cuisineInputHash?: string;
  /** The input hash the model's cuisine was worked out from; absent or null until it has tagged one. */
  cuisineTaggedHash?: string | null;
  /**
   * Failed tags of this version in a row, and when it may be asked about
   * again (see cuisineRetryDelayMs). Absent until a tag fails; cleared by a
   * tag, and by a save that changes the version.
   */
  cuisineFailures?: number;
  cuisineRetryAt?: Date;
  createdAt: Date;
  updatedAt: Date;
};

export type MealPlanEntryDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  recipeId: ObjectId;
  weekOf: Date;
  dayOfWeek: "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday" | "sunday";
  slot: "breakfast" | "lunch" | "dinner";
  servingsPlanned: number;
  include: boolean;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * A taste forgotten in Preferences (Phase 6 T9). The API sends only
 * `{ kind, key, at }`; the rest is for Undo (`unforgetTaste`):
 * - `previousAt`: when the taste had been forgotten before, the entry this
 *   one replaced, so Undo puts that back rather than nothing;
 * - `withProteins`: on an ingredient's entry, the proteins forgotten with it
 *   (their entries have the same `at`), so Undo takes those back too.
 */
export type ForgottenTasteDocument = {
  kind: TasteKind;
  key: string;
  at: Date;
  previousAt?: Date;
  withProteins?: string[];
};

/**
 * One user's preference profile (Phase 4 T5): at most one per user
 * (userId unique), written on first save. Every field may be missing; the
 * mapper defaults it, and leaves out a stored rule that fails the schema.
 */
export type ProfileDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  productTypeRules?: ProductTypeRule[];
  defaultQualityTier?: QualityTier | null;
  servingsDefault?: number | null;
  weeknightTimeBudgetMinutes?: number | null;
  /**
   * Phase 4's `likes` and `dislikes` were never written, and Phase 6 T9 took
   * them out of the contract (tastes are worked out on read). The mapper
   * ignores either on a stored document.
   */
  /** Task title keys never to suggest repeating (T10), oldest first, at most 500. */
  recurrenceDismissals?: string[];
  /** The chosen Kroger store's id (Phase 5 T3); null or missing for none. Written only by the store routes. */
  krogerLocationId?: string | null;
  /** The user doesn't shop at Kroger; missing is false. */
  krogerOptOut?: boolean;
  /** Ingredients and cuisines never to put in a meal idea (Phase 6 T6), oldest first. Written only by idea feedback. */
  neverSuggest?: NeverSuggestEntry[];
  /** Tastes forgotten in Preferences (Phase 6 T9), oldest first, at most 500. Written only by `POST /api/tastes/forget`. */
  forgottenTastes?: ForgottenTasteDocument[];
  createdAt: Date;
  /** The last save of the preferences. Missing on a profile a repeat dismissal created. */
  updatedAt?: Date;
};

/**
 * One completed task, kept for repeat suggestions (Phase 4 T10): the purge
 * deletes completed tasks before a monthly cadence could show. At most one
 * per task (todoId unique): completing writes it and reopening deletes it, so
 * an accidental tick never counts. Rows go 180 days after `completedAt`
 * (TTL), since detection reads only the last 120 days. Tasks from a meal plan
 * aren't logged.
 */
export type TaskCompletionDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  todoId: ObjectId;
  /** taskTitleKey of the task's title when it was completed. */
  titleKey: string;
  /**
   * The user's calendar day it was completed on ("YYYY-MM-DD"): the day the
   * client sent with the complete, which the cadence counts in, so a task
   * done each evening west of UTC isn't a day out every time.
   */
  day: string;
  completedAt: Date;
};

/** How long a completion stays in the log. */
export const TASK_COMPLETION_TTL_SECONDS = 180 * 24 * 60 * 60;

/** One signal that a purchase happened, and what sent it. */
export type PurchaseSignal = {
  source: PurchaseSource;
  /** What sent it: a task id (taskCompleted), a cart-run line id (cartRunSent) or a manual entry's id (manualAdd). */
  ref: string;
  at: Date;
};

/**
 * One purchase (Phase 4 T7): authoritative, never pruned. One per user per
 * occurrence, so signals for the same purchase (a cart sent, then the
 * Groceries task completed) land on one event. Every write adds 1 to `rev`
 * and sets `projectedAt` to null; the rebuild of its item sets it again.
 *
 * An event with no signals is a tombstone: its purchase was taken back. It
 * stays, unprojected, until a rebuild of its item has seen it, and that
 * rebuild deletes it. Deleting it at once would leave nothing for the sweep
 * to find if the process died before the item was rebuilt. Every read of
 * purchases spreads in `livePurchaseEventsFilter`.
 */
export type PurchaseEventDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  /** groceryOccurrenceKey, taskOccurrenceKey or manualOccurrenceKey. */
  occurrenceKey: string;
  /** The item it counts under: `baseItemKey` after the user's merges (itemSettings.mergeInto). */
  itemKey: string;
  /**
   * The item before the user's merges. When a merge is saved, changed or
   * taken back, the event moves to wherever this key now resolves (see
   * rebuildItem).
   */
  baseItemKey: string;
  /** The text the key came from, so keys can be worked out again if normalizeItem changes. */
  rawText: string;
  upc: string | null;
  brand: string | null;
  description: string | null;
  quantity: PurchaseQuantity | null;
  signals: PurchaseSignal[];
  strongestSource: PurchaseSource;
  /** The earliest signal's time. */
  at: Date;
  rev: number;
  updatedAt: Date;
  projectedAt: Date | null;
};

/** Spread into every query for purchases: an event with no signals is a tombstone (see PurchaseEventDocument). */
export const livePurchaseEventsFilter = { "signals.0": { $exists: true } } as const;

export type PurchasedProductDocument = {
  upc: string | null;
  brand: string | null;
  description: string | null;
  count: number;
  lastAt: Date;
};

/**
 * One item's purchase history (Phase 4 T7), worked out from its events by
 * rebuildItem: never written any other way. A write is conditional on `seq`,
 * which it increments, so a rebuild that read older events can't land last.
 * An item whose purchases were all removed stays, with `totalPurchases: 0`
 * and no history, so its `seq` keeps counting; lists leave it out. The
 * history fields are optional because of it.
 */
export type PurchaseItemDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  itemKey: string;
  totalPurchases: number;
  displayName?: string;
  productTypeKey?: string | null;
  monthly?: MonthlyCount[];
  firstPurchasedAt?: Date;
  lastPurchasedAt?: Date;
  products?: PurchasedProductDocument[];
  seq: number;
  computedAt: Date;
};

/**
 * What the user has said about an item (Phase 4 T7): one per user per item,
 * including items never bought. Every field may be missing; the mapper
 * defaults it to null.
 */
export type ItemSettingDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  itemKey: string;
  /**
   * Where they buy it, as typed ("Costco"). Null: the user chose Kroger.
   * Missing: they never said, which is Kroger too, but a merge may give the
   * item the other item's store.
   */
  store?: string | null;
  /**
   * The item this one is the same as. Kept one hop when saved (an item merged
   * into this one is merged into the other), but resolveItemKey follows a
   * chain that two saves at once, or a save that didn't finish, leave behind.
   */
  mergeInto?: string | null;
  displayName?: string | null;
  productTypeKey?: string | null;
  /**
   * Items the user said aren't the same as this one (Phase 6 T7), oldest
   * first, at most ITEM_DISTINCT_FROM_MAX: a pair marked on either item isn't
   * suggested as a combine.
   */
  distinctFrom?: string[];
  /**
   * The user's ratings of the item's products (Phase 7 T3), oldest first, at
   * most ITEM_PRODUCT_RATINGS_MAX, one entry a product (codes compared by
   * `upcKeys`). Kept under the item's key after merges.
   */
  products?: StoredProductRating[];
  createdAt: Date;
  updatedAt: Date;
};

/** One product's rating on an item's settings (`productRatingSchema` once read). */
export type StoredProductRating = {
  /** The code as it was given: Kroger's 13 digits, or a receipt's code. */
  upc: string;
  /** Null when there was none, or it was over its limit (`savedProductWords`). */
  brand: string | null;
  description: string | null;
  status: ProductRatingStatus;
  updatedAt: Date;
  /**
   * The item whose merge copied this entry here. Taking that merge back, or
   * pointing it elsewhere, removes the entry. Rating the product here
   * replaces it with an entry of this item's own.
   */
  copiedFrom?: string;
};

/**
 * Calls the server made to Kroger's API (Phase 5 T2): one row per UTC day per
 * endpoint ("products", "locations", "token", and Phase 7's "cart"), counted
 * by the adapter's usage.ts. Counts only: nothing about what was asked or
 * returned. Rows go 35 days after the day's first call (TTL on `createdAt`).
 */
export type KrogerUsageDocument = {
  _id?: ObjectId;
  /** "2026-12-02": the UTC day. */
  day: string;
  endpoint: "products" | "locations" | "token" | "cart";
  count: number;
  createdAt: Date;
};

/** How long a day's Kroger call counts are kept. */
export const KROGER_USAGE_TTL_SECONDS = 35 * 24 * 60 * 60;

/**
 * A user's Kroger sign-in for the cart (Phase 7 T2): one per user, written
 * when a sign-in finishes and by each refresh, deleted by Disconnect. Both
 * tokens are sealed (lib/token-cipher.ts) with the user's id and the field's
 * name as additional data, so neither can be opened as another user's or as
 * the other field. Nothing else about the Kroger account is kept.
 */
export type KrogerTokenDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  accessTokenEnc: string;
  refreshTokenEnc: string;
  accessTokenExpiresAt: Date;
  /** `needsRelink` once Kroger refused a refresh, or the stored tokens no longer open. */
  status: "linked" | "needsRelink";
  linkedAt: Date;
  /** When a refresh last replaced the tokens; null until the first. */
  refreshedAt: Date | null;
  updatedAt: Date;
};

/**
 * A sign-in that has started and not yet come back from Kroger (Phase 7 T2):
 * one per user, since a new sign-in replaces the last, used once. The state is
 * kept only as its SHA-256, and the PKCE verifier sealed. The callback deletes
 * it whatever the outcome; one that never comes back goes by TTL.
 */
export type KrogerSignInDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  /** SHA-256 hex of the `state` sent to Kroger. */
  stateHash: string;
  verifierEnc: string;
  returnTo: KrogerReturnTo;
  createdAt: Date;
};

/**
 * How long a pending sign-in is good for. The TTL index is longer
 * (KROGER_SIGN_IN_TTL_SECONDS), since its monitor runs only about once a
 * minute, so the callback checks this itself.
 */
export const KROGER_SIGN_IN_MAX_AGE_MS = 10 * 60 * 1000;
export const KROGER_SIGN_IN_TTL_SECONDS = 15 * 60;

/**
 * What the model cost (Phase 6 T1): per UTC month, one row per user and one
 * for the whole app (`userId: null`), written by the LLM adapter's usage.ts
 * after every call, failed ones included. Counts and estimated dollars only:
 * never a prompt, an answer or what a call was about. Rows go 400 days after
 * the month's first call (TTL on `createdAt`), so a year's months can be
 * compared.
 */
export type LlmUsageDocument = {
  _id?: ObjectId;
  /** "2026-12": the UTC month. */
  month: string;
  /** The user's id; null on the app's total row. */
  userId: ObjectId | null;
  /** Calls by kind (`LlmKind`), failed ones included. */
  calls: Partial<Record<string, number>>;
  inputTokens: number;
  outputTokens: number;
  /** Estimated cost in micro-dollars, by `LLM_PRICES`. */
  costMicros: number;
  createdAt: Date;
  updatedAt: Date;
};

/** How long a month's model usage is kept. */
export const LLM_USAGE_TTL_SECONDS = 400 * 24 * 60 * 60;

/** Feedback on one idea, the latest kept (Phase 6 T6). */
export type IdeaFeedbackDocument = {
  kind: "moreLikeThis" | "notForMe";
  /** For "notForMe": `NotForMeReason`. */
  reason: string | null;
  /** The ingredient's item key or the cuisine's key passed on, for those reasons. */
  trait: string | null;
  at: Date;
};

/** One idea in a batch: the draft as the model wrote it and code checked it. */
export type MealIdeaDocument = IdeaDraft & {
  id: string;
  /** Item keys of the sale items it's built around, as `checkDraft` found them. */
  anchors: string[];
  /**
   * Each round of checks that refused it before it passed: the round, the
   * reasons as the revision prompt quoted them, and their codes
   * (`DRAFT_CHECK_LABELS`), for counting. A batch written before codes were
   * kept has none.
   */
  checks: { round: number; reasons: string[]; codes?: DraftCheckCode[] }[];
  feedback: IdeaFeedbackDocument | null;
  savedRecipeId: ObjectId | null;
};

/**
 * A batch of meal ideas (Phase 6 T6), written in the background of the
 * request that asked for it. The batches are the taste signals (feedback,
 * saves) and the eval set, so they're kept a year (TTL on `createdAt`). No
 * record limit: the week's allowance (`IDEA_BATCHES_PER_WEEK`), the route's
 * rate limit and the model budget bound them. Item keys and the model's own
 * words only: never a Kroger product id, description or price.
 */
export type MealIdeaBatchDocument = {
  _id: ObjectId;
  userId: ObjectId;
  status: "writing" | "ready" | "failed";
  createdAt: Date;
  /** `createdAt` plus `IDEA_BATCH_DAYS`. */
  expiresAt: Date;
  /** The prompts' version (`PROMPT_VERSION`), so feedback can be compared across versions. */
  promptVersion: string;
  saleContext: SaleContext;
  /** The exploration items on sale that the model was given, as item keys. */
  explorationItems: string[];
  ideas: MealIdeaDocument[];
  /** Why it failed, as the screen says it; null otherwise. */
  failure: string | null;
  /** What its calls cost, in micro-dollars, failed ones included. */
  costMicros: number;
};

/** How long a batch of meal ideas is kept. */
export const MEAL_IDEA_BATCH_TTL_SECONDS = 365 * 24 * 60 * 60;

/**
 * One line of a cart run, as stored: the API's line (`CartLine`, T1) less
 * what's worked out on read (`taskActive`), with what the send and the
 * ledger need.
 * - `todoId`: the task, as an id.
 * - `baseItemKey`: the item before the user's merges, what `recordSignal`
 *   takes; `itemKey` is after them.
 * - `occurrenceKey`: the purchase the line stands for (Decisions, "Ledger
 *   effects"); `purchaseQuantity`: what completing the task records.
 * - `queuedAt`: when a send last marked it `queued` (T5), the window of
 *   `sentBefore`.
 * - `storeBefore`: on a line skipped as bought elsewhere, the store its item
 *   had before Buy elsewhere saved one (null for Kroger), which unskipping
 *   puts back. Missing on any other line.
 * - `builtStore`: the item's store when the build read the settings (null for
 *   Kroger), the store Buy elsewhere puts back when the saved setting already
 *   names the store asked for (an earlier press saved it, and its line write
 *   was refused). Missing on lines built before it was kept.
 * - `sendAlone`: Kroger refused a cart call that carried the line (T5), so
 *   every later send sends it in a call of its own, where a refusal is its
 *   own. Missing on any other line.
 */
export type CartRunLineDocument = Omit<CartLine, "todoId" | "taskActive"> & {
  todoId: ObjectId;
  baseItemKey: string;
  occurrenceKey: string;
  purchaseQuantity: PurchaseQuantity | null;
  queuedAt: Date | null;
  storeBefore?: string | null;
  builtStore?: string | null;
  sendAlone?: true;
};

/** What a run's lines were built with: the week shown, the store, and whether other stores' items were included. */
export type CartRunBuiltWith = Pick<CartRunDocument, "weekIso" | "locationId" | "includeOtherStores">;

/**
 * A Kroger cart run (Phase 7 T4): a build of the user's Groceries list into
 * products at their store, its review, and (T5) its send. At most one open
 * run per user (`open: true` while `building` or `needsApproval`, unset once
 * sent or failed), rebuilt in place. A build runs in the background of the
 * request that asked for it, under `buildId`: a newer build gets a new one,
 * and an older build's save then matches nothing. `heartbeatAt` is bumped
 * while a build or send runs, so a stuck one is told apart from a slow one.
 *
 * `expiresAt` (TTL) is set by each state change: a build 180 days after
 * `builtAt`, a send 180 days after `sentAt`, a first build that failed 7 days
 * ahead; a rebuild that fails leaves it as it was. Candidates live only on an
 * open run (T5 removes them at send). No record limit: one open run is
 * rebuilt in place, failed runs go at the next build, and builds and sends
 * are rate-limited.
 *
 * Product strings and prices are Kroger's, kept only with the run; nothing
 * about the store but its id.
 */
export type CartRunDocument = {
  _id: ObjectId;
  userId: ObjectId;
  open?: true;
  status: CartRunStatus;
  buildId: ObjectId;
  heartbeatAt: Date;
  /**
   * The Monday of the week the screen showed, for display and metrics only.
   * It, `locationId` and `includeOtherStores` are the latest build's, set
   * when it starts.
   */
  weekIso: string;
  locationId: string;
  includeOtherStores: boolean;
  /**
   * While a rebuild runs: what the run's lines were built with, which a
   * rebuild that fails or is interrupted puts back with them, so the kept
   * lines never show under another store. Missing otherwise.
   */
  linesBuiltWith?: CartRunBuiltWith;
  /** Tasks past CART_RUN_LINES_MAX, left out of the run. */
  leftOut: number;
  lines: CartRunLineDocument[];
  /** A hash of the Groceries tasks the run was built from (staleness.ts); null before its first build. */
  sourceHash: string | null;
  builtAt: Date | null;
  /** When the oldest search result the build used was read from Kroger. */
  pricesAsOf: Date | null;
  failure: CartFailure | null;
  /** Set when each send starts (T5). */
  sendStartedAt?: Date | null;
  /** Set when a send settles (T5). A send a restart interrupted never gets one. */
  sentAt?: Date | null;
  /** The latest send's request id: a retry with it answers the run as it stands, and the sender's writes filter on it. */
  sendRequestId?: string | null;
  /** Written at send (T5): the lines being sent while it runs, then the added lines'. */
  estimatedTotal?: number | null;
  /** Until a send's signals, task keys and tried marks are written (T5); the effects sweep finishes them. */
  effectsPendingSince?: Date | null;
  /** How many sends started on the run (T5): the first, then each follow-up. For Phase 8's counts. */
  sendCount?: number;
  /**
   * The run's cart calls by outcome, across its sends (T5): `added`; `rejected` (one line refused); `refused` (a
   * chunk of several refused whole, its lines `unknown`); `split` (one refused whole and sent again in halves);
   * `requestRefused` (a refusal of the request or the account, not the lines: the send stops with the chunk not
   * sent); `unknown`; `stopped` (a stop with the chunk not sent); and `unauthorized` (a 401, the chunk sent again
   * after a refresh).
   */
  sendCalls?: Partial<Record<string, number>>;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
};

/** The partial index behind one open run per user covers only documents matching this filter. */
export const openCartRunFilter = { open: true } as const;

/** The partial index on a run's `effectsPendingSince` covers only documents matching this filter (T5's sweep). */
export const pendingCartEffectsFilter = { effectsPendingSince: { $type: "date" } } as const;

export function sessionsCollection(): Collection<SessionDocument> {
  return getDb().collection<SessionDocument>("sessions");
}

export function usersCollection(): Collection<UserDocument> {
  return getDb().collection<UserDocument>("users");
}

export function invitesCollection(): Collection<InviteDocument> {
  return getDb().collection<InviteDocument>("invites");
}

export function bucketsCollection(): Collection<BucketDocument> {
  return getDb().collection<BucketDocument>("buckets");
}

export function todosCollection(): Collection<TodoDocument> {
  return getDb().collection<TodoDocument>("todos");
}

export function recipesCollection(): Collection<RecipeDocument> {
  return getDb().collection<RecipeDocument>("recipes");
}

export function mealPlansCollection(): Collection<MealPlanEntryDocument> {
  return getDb().collection<MealPlanEntryDocument>("mealPlans");
}

export function profilesCollection(): Collection<ProfileDocument> {
  return getDb().collection<ProfileDocument>("profiles");
}

export function purchaseEventsCollection(): Collection<PurchaseEventDocument> {
  return getDb().collection<PurchaseEventDocument>("purchaseEvents");
}

export function purchaseItemsCollection(): Collection<PurchaseItemDocument> {
  return getDb().collection<PurchaseItemDocument>("purchaseItems");
}

export function itemSettingsCollection(): Collection<ItemSettingDocument> {
  return getDb().collection<ItemSettingDocument>("itemSettings");
}

export function taskCompletionsCollection(): Collection<TaskCompletionDocument> {
  return getDb().collection<TaskCompletionDocument>("taskCompletions");
}

export function krogerUsageCollection(): Collection<KrogerUsageDocument> {
  return getDb().collection<KrogerUsageDocument>("krogerUsage");
}

export function krogerTokensCollection(): Collection<KrogerTokenDocument> {
  return getDb().collection<KrogerTokenDocument>("krogerTokens");
}

export function krogerSignInsCollection(): Collection<KrogerSignInDocument> {
  return getDb().collection<KrogerSignInDocument>("krogerSignIns");
}

export function llmUsageCollection(): Collection<LlmUsageDocument> {
  return getDb().collection<LlmUsageDocument>("llmUsage");
}

export function cartRunsCollection(): Collection<CartRunDocument> {
  return getDb().collection<CartRunDocument>("cartRuns");
}

export function mealIdeaBatchesCollection(): Collection<MealIdeaBatchDocument> {
  return getDb().collection<MealIdeaBatchDocument>("mealIdeaBatches");
}

export type UserOwned = { _id?: ObjectId; userId: ObjectId };

/**
 * Whether `userId` owns the record with this id in `collection`. The one check
 * for every client-supplied reference, so a record can never point at another
 * user's data. A malformed id owns nothing.
 */
export async function userOwns<T extends UserOwned>(
  collection: Collection<T>,
  userId: ObjectId,
  id: string,
): Promise<boolean> {
  if (!ObjectId.isValid(id)) return false;
  const filter = { _id: new ObjectId(id), userId } as Filter<T>;
  return (await collection.findOne(filter, { projection: { _id: 1 } })) !== null;
}

/**
 * Call right after a write that points a user's record at `parentId` in
 * `parents`. True if the parent turned out to be gone, in which case `undo`
 * has run to take the write back.
 *
 * An ownership check before the write can't stop a delete of the parent that
 * runs between check and write. Every parent delete removes the parent before
 * its children, so a record written meanwhile either existed when the
 * children were deleted (and went with them) or finds the parent gone here.
 * Either way nothing is left pointing at a missing parent.
 */
export async function undoIfParentGone<T extends UserOwned>(
  parents: Collection<T>,
  userId: ObjectId,
  parentId: ObjectId,
  undo: () => Promise<unknown>,
): Promise<boolean> {
  if (await userOwns(parents, userId, parentId.toHexString())) return false;
  await undo();
  return true;
}

/**
 * `existing`'s values for the fields in `written`: the $set that takes an
 * update back, touching nothing the update didn't.
 */
export function previousValues<T extends object>(existing: T, written: Partial<T>): Partial<T> {
  return Object.fromEntries(Object.keys(written).map((key) => [key, existing[key as keyof T]])) as Partial<T>;
}

/** The fields of `T` that hold a number. */
type NumericField<T> = { [K in keyof T & string]-?: T[K] extends number ? K : never }[keyof T & string];

/**
 * One past the highest `field` among the documents matching `filter`, or 0
 * when none match: where a new item goes to land last in an ordered list.
 * Not a count, which collides with an existing position once anything before
 * the end has been deleted (or, for flagged todos, unflagged).
 */
export async function nextPosition<T extends { _id?: ObjectId }>(
  collection: Collection<T>,
  filter: Filter<T>,
  field: NumericField<T>,
): Promise<number> {
  const last = await collection.findOne(filter, { sort: { [field]: -1 }, projection: { [field]: 1 } });
  const position: unknown = (last as T | null)?.[field];
  return typeof position === "number" ? position + 1 : 0;
}

export async function ensureIndexes(): Promise<void> {
  await Promise.all([
    sessionsCollection().createIndex({ token: 1 }, { unique: true }),
    sessionsCollection().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    // Lets T7's reset-password and user deletion drop all of a user's sessions.
    sessionsCollection().createIndex({ userId: 1 }),
    // Case-insensitive unique email, named for the collation it carries.
    usersCollection().createIndex(
      { email: 1 },
      { name: "email_ci_unique", unique: true, collation: userEmailCollation },
    ),
    // Signup recovery sweeps only pending users, so index just those. Rows with
    // a missing pendingSince (malformed orphans) are indexed under null.
    usersCollection().createIndex({ pendingSince: 1 }, { partialFilterExpression: pendingUsersFilter }),
    invitesCollection().createIndex({ tokenHash: 1 }, { unique: true }),
    // T4's listInvites(adminId): find({ createdBy }).sort({ createdAt: -1 }).
    // No TTL on invites: used, expired and revoked rows stay visible in that list.
    invitesCollection().createIndex({ createdBy: 1, createdAt: -1 }),
    // Domain data is per user (T10): every read and write filters by userId,
    // so each index starts with it.
    bucketsCollection().createIndex({ userId: 1, sortOrder: 1 }),
    // Enforces per-user name uniqueness atomically; the services map its
    // duplicate-key error to "duplicate".
    bucketsCollection().createIndex(
      { userId: 1, name: 1 },
      { name: "userId_name_ci_unique", unique: true, collation: bucketNameCollation },
    ),
    // One system bucket of each kind per user, so concurrent generates can't
    // both create a Groceries bucket. Partial: user buckets (system null) are
    // not indexed.
    bucketsCollection().createIndex(
      { userId: 1, system: 1 },
      { name: "userId_system_unique", unique: true, partialFilterExpression: { system: { $type: "string" } } },
    ),
    todosCollection().createIndex({ userId: 1, priorityOrder: 1 }),
    // deleteBucket and shopping-list generation look up a user's todos by bucket.
    todosCollection().createIndex({ userId: 1, bucketId: 1 }),
    todosCollection().createIndex({ userId: 1, isFlagged: 1, priorityOrder: 1 }),
    todosCollection().createIndex({ userId: 1, status: 1, dueDate: 1 }),
    // The purge sweep (purgeExpiredCompletedTodos) runs across all users.
    todosCollection().createIndex({ status: 1, completedAt: 1 }),
    // The completion effects sweep runs across all users too, over the few
    // todos with effects pending, so only those are indexed.
    todosCollection().createIndex({ effectsPendingSince: 1 }, { partialFilterExpression: pendingEffectsFilter }),
    recipesCollection().createIndex({ userId: 1, createdAt: -1 }),
    mealPlansCollection().createIndex({ userId: 1, weekOf: 1, dayOfWeek: 1, slot: 1 }),
    mealPlansCollection().createIndex({ userId: 1, recipeId: 1, weekOf: 1 }),
    // One profile per user, so two first saves at once can't make two.
    profilesCollection().createIndex({ userId: 1 }, { unique: true }),
    // One event per purchase: signals for the same occurrence land on it.
    purchaseEventsCollection().createIndex({ userId: 1, occurrenceKey: 1 }, { unique: true }),
    // An item's events, for its rebuild and its history (newest first).
    purchaseEventsCollection().createIndex({ userId: 1, itemKey: 1, at: 1 }),
    // Withdrawing a signal finds its event by what sent it.
    purchaseEventsCollection().createIndex({ userId: 1, "signals.ref": 1 }),
    // A merge saved, changed or taken back finds the events of the item it changes, wherever they are.
    purchaseEventsCollection().createIndex({ userId: 1, baseItemKey: 1 }),
    // The projection sweep runs across all users, over events no rebuild has seen.
    purchaseEventsCollection().createIndex({ projectedAt: 1 }),
    purchaseItemsCollection().createIndex({ userId: 1, itemKey: 1 }, { unique: true }),
    itemSettingsCollection().createIndex({ userId: 1, itemKey: 1 }, { unique: true }),
    // One row per task: a repeated complete rewrites it rather than counting twice.
    taskCompletionsCollection().createIndex({ userId: 1, todoId: 1 }, { unique: true }),
    // A title's recent completions, newest first, for the cadence.
    taskCompletionsCollection().createIndex({ userId: 1, titleKey: 1, completedAt: 1 }),
    taskCompletionsCollection().createIndex({ completedAt: 1 }, { expireAfterSeconds: TASK_COMPLETION_TTL_SECONDS }),
    // One row per day per endpoint: the usage counter's budget check relies on it.
    krogerUsageCollection().createIndex({ day: 1, endpoint: 1 }, { unique: true }),
    krogerUsageCollection().createIndex({ createdAt: 1 }, { expireAfterSeconds: KROGER_USAGE_TTL_SECONDS }),
    // One Kroger sign-in per user.
    krogerTokensCollection().createIndex({ userId: 1 }, { unique: true }),
    // One pending sign-in per user (a new one replaces it), found by its state's hash on the way back.
    krogerSignInsCollection().createIndex({ userId: 1 }, { unique: true }),
    krogerSignInsCollection().createIndex({ stateHash: 1 }, { unique: true }),
    krogerSignInsCollection().createIndex({ createdAt: 1 }, { expireAfterSeconds: KROGER_SIGN_IN_TTL_SECONDS }),
    // One row per month per user, and one for the app's total (userId null).
    llmUsageCollection().createIndex({ month: 1, userId: 1 }, { unique: true }),
    llmUsageCollection().createIndex({ createdAt: 1 }, { expireAfterSeconds: LLM_USAGE_TTL_SECONDS }),
    // The newest batch, and the week's batches, for one user.
    mealIdeaBatchesCollection().createIndex({ userId: 1, createdAt: -1 }),
    mealIdeaBatchesCollection().createIndex({ createdAt: 1 }, { expireAfterSeconds: MEAL_IDEA_BATCH_TTL_SECONDS }),
    // The user's newest run (GET /current), and their failed runs, which a new build deletes.
    cartRunsCollection().createIndex({ userId: 1, createdAt: -1 }),
    // At most one open run per user, rebuilt in place.
    cartRunsCollection().createIndex({ userId: 1 }, { unique: true, partialFilterExpression: openCartRunFilter }),
    // Runs sent recently, for `sentBefore`.
    cartRunsCollection().createIndex({ userId: 1, sendStartedAt: -1 }),
    // T5's effects sweep.
    cartRunsCollection().createIndex({ effectsPendingSince: 1 }, { partialFilterExpression: pendingCartEffectsFilter }),
    cartRunsCollection().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
  ]);
}

import type { BucketSystemRole, UserRole, UserStatus } from "@todo-app/shared";
import { ObjectId, type CollationOptions, type Collection, type Filter } from "mongodb";

import { getDb } from "./mongo";

export type SessionDocument = {
  _id?: ObjectId;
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
  type: "general" | "shopping" | "packing";
  color: string;
  sortOrder: number;
  archivedAt: Date | null;
  // Marks a bucket the app manages: "groceries" is where generated shopping
  // lists land. Found by this marker, never by name, so the user may rename,
  // retype or archive it, and a bucket they made themselves is never taken
  // over. At most one per user (userId_system_unique); null for the rest.
  system: BucketSystemRole | null;
  createdAt: Date;
  updatedAt: Date;
};

// Bucket names are unique per user, compared case-insensitively. Pass it as
// { collation: bucketNameCollation } on any name lookup so it uses the index.
const bucketNameCollation = caseInsensitiveCollation;

export type TodoDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  title: string;
  notes: string | null;
  bucketId: ObjectId | null;
  status: "active" | "completed";
  isFlagged?: boolean;
  source: "manual" | "mealPlan";
  dueDate: Date | null;
  priorityOrder: number;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type IngredientDocument = {
  id: string;
  recipeId: string;
  name: string;
  quantity: string;
  bestStore: string | null;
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
  slot: "breakfast" | "lunch" | "dinner" | null;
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

type UserOwned = { _id?: ObjectId; userId: ObjectId };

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

export async function ensureIndexes(): Promise<void> {
  await Promise.all([
    sessionsCollection().createIndex({ token: 1 }, { unique: true }),
    sessionsCollection().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    // Lets T7's reset-password and user deletion drop all of a user's sessions.
    sessionsCollection().createIndex({ userId: 1 }),
    // Case-insensitive unique email. Named explicitly so it doesn't collide with
    // a plain email_1 index from an earlier build of this branch.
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
    recipesCollection().createIndex({ userId: 1, createdAt: -1 }),
    mealPlansCollection().createIndex({ userId: 1, weekOf: 1, dayOfWeek: 1, slot: 1 }),
    mealPlansCollection().createIndex({ userId: 1, recipeId: 1, weekOf: 1 }),
  ]);
}

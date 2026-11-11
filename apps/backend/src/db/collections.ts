import type { UserRole, UserStatus } from "@todo-app/shared";
import { ObjectId, type CollationOptions, type Collection } from "mongodb";

import { getDb } from "./mongo";

export type SessionDocument = {
  _id?: ObjectId;
  token: string;
  // Optional until T5: sessions minted by the legacy passcode claim route have
  // no user. Becomes required once /auth/claim is removed.
  userId?: ObjectId;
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

// Collation for users.email uniqueness: strength 2 compares case-insensitively.
// Pass it as { collation: userEmailCollation } on email lookups so they can use
// the unique index.
export const userEmailCollation: CollationOptions = { locale: "en", strength: 2 };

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

export type BucketDocument = {
  _id?: ObjectId;
  name: string;
  type: "general" | "shopping" | "packing";
  color: string;
  sortOrder: number;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type TodoDocument = {
  _id?: ObjectId;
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
    bucketsCollection().createIndex({ sortOrder: 1 }),
    todosCollection().createIndex({ priorityOrder: 1 }),
    todosCollection().createIndex({ isFlagged: 1, priorityOrder: 1 }),
    todosCollection().createIndex({ status: 1, dueDate: 1 }),
    recipesCollection().createIndex({ createdAt: -1 }),
    mealPlansCollection().createIndex({ weekOf: 1, dayOfWeek: 1, slot: 1 }),
    mealPlansCollection().createIndex({ recipeId: 1, weekOf: 1 }),
  ]);
}
import { ObjectId, type Collection } from "mongodb";

import { getDb } from "./mongo";

export type SessionDocument = {
  _id?: ObjectId;
  token: string;
  createdAt: Date;
  expiresAt: Date;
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
    bucketsCollection().createIndex({ sortOrder: 1 }),
    todosCollection().createIndex({ priorityOrder: 1 }),
    todosCollection().createIndex({ isFlagged: 1, priorityOrder: 1 }),
    todosCollection().createIndex({ status: 1, dueDate: 1 }),
    recipesCollection().createIndex({ createdAt: -1 }),
    mealPlansCollection().createIndex({ weekOf: 1, dayOfWeek: 1, slot: 1 }),
    mealPlansCollection().createIndex({ recipeId: 1, weekOf: 1 }),
  ]);
}
import {
  authErrorResponseSchema,
  bucketSchema,
  clearCompletedResponseSchema,
  completeTodoRequestSchema,
  completeTodoResponseSchema,
  createInviteResponseSchema,
  createBucketRequestSchema,
  createMealPlanEntryRequestSchema,
  createRecipeRequestSchema,
  createTodoRequestSchema,
  generateShoppingListRequestSchema,
  generateShoppingListResponseSchema,
  inviteStatusRequestSchema,
  inviteStatusResponseSchema,
  listBucketsResponseSchema,
  listInvitesResponseSchema,
  listMealPlanEntriesResponseSchema,
  listRecipesResponseSchema,
  listTodosResponseSchema,
  loginRequestSchema,
  mealPlanEntrySchema,
  meResponseSchema,
  recipeSchema,
  reopenTodoResponseSchema,
  reorderTodosRequestSchema,
  signupRequestSchema,
  todoSchema,
  updateBucketRequestSchema,
  updateMealPlanEntryRequestSchema,
  updateRecipeRequestSchema,
  updateTodoRequestSchema,
  type Bucket,
  type ClearCompletedResponse,
  type CompleteTodoRequest,
  type CompleteTodoResponse,
  type CreateBucketRequest,
  type CreateInviteResponse,
  type CreateMealPlanEntryRequest,
  type CreateRecipeRequest,
  type CreateTodoRequest,
  type GenerateShoppingListRequest,
  type GenerateShoppingListResponse,
  type InviteStatusResponse,
  type ListBucketsResponse,
  type ListInvitesResponse,
  type ListMealPlanEntriesResponse,
  type ListRecipesResponse,
  type ListTodosResponse,
  type LoginRequest,
  type MealPlanEntry,
  type MeResponse,
  type Recipe,
  type ReopenTodoResponse,
  type ReorderTodosRequest,
  type SignupRequest,
  type Todo,
  type UpdateBucketRequest,
  type UpdateMealPlanEntryRequest,
  type UpdateRecipeRequest,
  type UpdateTodoRequest,
} from "@todo-app/shared";
import {
  itemSettingSchema,
  listItemSettingsResponseSchema,
  updateItemSettingRequestSchema,
  type ItemSetting,
  type ListItemSettingsResponse,
  type UpdateItemSettingRequest,
} from "@todo-app/shared/item-settings";

import { z } from "zod";

import { CACHED_AT_HEADER } from "../sw/apiCache";
import { isOffline, reportResponseSource } from "./connectivity";
import { OFFLINE_SIGN_IN_MESSAGE } from "./errors";

// Same origin as the page: the backend serves the app in production, and the
// Vite dev server proxies this prefix to it in development (vite.config.ts).
const apiBaseUrl = "/api";

/** `collection/id`, with the id encoded so it can only ever name one path segment. */
function itemPath(collection: string, id: string): string {
  return `${collection}/${encodeURIComponent(id)}`;
}

/**
 * A non-2xx response. `message` is the backend's `{ message }` when it sent
 * one; `status` lets callers branch (e.g. 404 means signup is switched off,
 * 410 means the invite died while the form was open). `body` is the whole
 * JSON answer, unchecked, for a refusal that says more (a cart send's `code`).
 */
export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, message: string, body: unknown = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

/** What a write refused offline, or one that couldn't reach the server, shows. */
export const OFFLINE_MESSAGE = "You're offline. Changes can't be saved until you reconnect.";

/** What a read that couldn't reach the server (and had nothing cached to answer it) shows. */
export const OFFLINE_READ_MESSAGE = "You're offline. Connect to the internet to load this.";

/** Whether an error banner's text only said the app was offline: back online, it no longer applies. */
export function isOfflineMessage(message: string): boolean {
  return message === OFFLINE_MESSAGE || message === OFFLINE_READ_MESSAGE || message === OFFLINE_SIGN_IN_MESSAGE;
}

/**
 * The request never reached the server: a write refused while offline
 * (src/lib/connectivity.ts) before it was sent, or a request whose `fetch`
 * failed (no connection, and nothing cached to answer it). Its message is the
 * one the error banner shows, never the browser's own "Failed to fetch" or
 * "Load failed": `OFFLINE_MESSAGE` for a write, `OFFLINE_READ_MESSAGE` for a
 * read.
 */
export class OfflineError extends Error {
  constructor(message: string = OFFLINE_MESSAGE, options?: ErrorOptions) {
    super(message, options);
    this.name = "OfflineError";
  }
}

type RequestOptions = {
  /**
   * Only reads, so it's sent offline (the worker may answer a GET from its
   * cache) and a failure says it couldn't load, not that changes can't be
   * saved. Every GET; a POST that only asks something says so.
   */
  read?: boolean;
};

async function requestJson(
  path: string,
  init: RequestInit,
  { read = init.method === "GET" }: RequestOptions = {},
): Promise<unknown> {
  // Read-only offline: nothing is queued to send later (Phase 3).
  if (!read && isOffline()) {
    throw new OfflineError(OFFLINE_MESSAGE);
  }

  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl}${path}`, {
      ...init,
      headers: {
        ...(init.body != null ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch (error) {
    // fetch rejects (a TypeError) only when no response came at all.
    throw new OfflineError(read ? OFFLINE_READ_MESSAGE : OFFLINE_MESSAGE, { cause: error });
  }

  // The service worker marks a response it answered from its cache.
  reportResponseSource(response.headers.get(CACHED_AT_HEADER));

  const hasJson = response.headers.get("content-type")?.includes("application/json");
  const payload: unknown = hasJson ? await response.json() : null;

  if (!response.ok) {
    const error = authErrorResponseSchema.safeParse(payload);
    throw new ApiError(
      response.status,
      error.success ? error.data.message : `Request failed with status ${response.status}`,
      payload,
    );
  }

  return payload;
}

/**
 * A request whose answer is checked against `schema`. Exported for API calls
 * that live in a lazy screen's chunk (lib/profileApi.ts), so their schemas
 * stay out of the entry chunk.
 */
export async function request<T>(
  path: string,
  init: RequestInit,
  schema: { parse: (input: unknown) => T },
  options?: RequestOptions,
): Promise<T> {
  return schema.parse(await requestJson(path, init, options));
}

export async function getSession(): Promise<MeResponse> {
  return request("/auth/session", { method: "GET" }, meResponseSchema);
}

// Passwords and invite tokens travel only in POST bodies, never in a URL:
// request URLs end up in server logs.
export async function login(input: LoginRequest): Promise<MeResponse> {
  const parsed = loginRequestSchema.safeParse(input);
  if (!parsed.success) {
    // E.g. an over-long password. Same answer the backend gives any bad pair.
    throw new ApiError(401, "Invalid email or password");
  }
  return request("/auth/login", { method: "POST", body: JSON.stringify(parsed.data) }, meResponseSchema);
}

/** SignupPage validates field by field first; this guard only keeps a raw ZodError away from the UI. */
export async function signup(input: SignupRequest): Promise<MeResponse> {
  const parsed = signupRequestSchema.safeParse(input);
  if (!parsed.success) {
    throw new ApiError(400, "Check your details and try again");
  }
  return request("/auth/signup", { method: "POST", body: JSON.stringify(parsed.data) }, meResponseSchema);
}

export async function logout(): Promise<void> {
  await requestJson("/auth/logout", { method: "POST" });
}

export async function getInviteStatus(token: string): Promise<InviteStatusResponse> {
  const body = inviteStatusRequestSchema.parse({ token });
  // A POST only to keep the token out of the URL; it only asks.
  return request("/auth/invite-status", { method: "POST", body: JSON.stringify(body) }, inviteStatusResponseSchema, {
    read: true,
  });
}

export async function createInvite(): Promise<CreateInviteResponse> {
  return request("/invites", { method: "POST" }, createInviteResponseSchema);
}

export async function listInvites(): Promise<ListInvitesResponse> {
  return request("/invites", { method: "GET" }, listInvitesResponseSchema);
}

export async function revokeInvite(id: string): Promise<void> {
  await requestJson(itemPath("/invites", id), { method: "DELETE" });
}

export async function listBuckets(): Promise<ListBucketsResponse> {
  return request("/buckets", { method: "GET" }, listBucketsResponseSchema);
}

export async function createBucket(input: CreateBucketRequest): Promise<Bucket> {
  const body = createBucketRequestSchema.parse(input);
  return request("/buckets", { method: "POST", body: JSON.stringify(body) }, bucketSchema);
}

export async function updateBucket(id: string, input: UpdateBucketRequest): Promise<Bucket> {
  const body = updateBucketRequestSchema.parse(input);
  return request(itemPath("/buckets", id), { method: "PATCH", body: JSON.stringify(body) }, bucketSchema);
}

export async function deleteBucket(id: string): Promise<void> {
  await requestJson(itemPath("/buckets", id), { method: "DELETE" });
}

/** Deletes the list's completed tasks ("Clear completed"); answers the ids it deleted. */
export async function clearCompleted(bucketId: string): Promise<ClearCompletedResponse> {
  return request(`${itemPath("/buckets", bucketId)}/completed`, { method: "DELETE" }, clearCompletedResponseSchema);
}

export async function listTodos(): Promise<ListTodosResponse> {
  return request("/todos", { method: "GET" }, listTodosResponseSchema);
}

export async function createTodo(input: CreateTodoRequest): Promise<Todo> {
  const body = createTodoRequestSchema.parse(input);
  return request("/todos", { method: "POST", body: JSON.stringify(body) }, todoSchema);
}

export async function updateTodo(id: string, input: UpdateTodoRequest): Promise<Todo> {
  const body = updateTodoRequestSchema.parse(input);
  return request(itemPath("/todos", id), { method: "PATCH", body: JSON.stringify(body) }, todoSchema);
}

/** Completes a task; a repeating one comes back with its next occurrence. */
export async function completeTodo(id: string, input: CompleteTodoRequest): Promise<CompleteTodoResponse> {
  const body = completeTodoRequestSchema.parse(input);
  return request(
    `${itemPath("/todos", id)}/complete`,
    { method: "POST", body: JSON.stringify(body) },
    completeTodoResponseSchema,
  );
}

/**
 * Says never to suggest repeating tasks of this title again (T10). Its own
 * call, with nothing from the profile module, which stays in the lazy
 * Preferences chunk.
 */
export async function dismissRecurrence(titleKey: string): Promise<void> {
  await requestJson("/profile/recurrence-dismissals", { method: "POST", body: JSON.stringify({ titleKey }) });
}

/**
 * The profile fields the whole app reads: whether the user turned Kroger off,
 * and the store they chose (for Build Kroger cart). Read with this small
 * schema, not the profile module's, which stays in the lazy Preferences
 * chunk; missing is false and null, as the profile schema says.
 */
const krogerChoiceSchema = z.object({
  krogerOptOut: z.boolean().default(false),
  krogerLocationId: z.string().nullable().default(null),
});
export type KrogerChoiceFields = z.infer<typeof krogerChoiceSchema>;

/** Whether the user turned Kroger off, and their store (`GET /api/profile`). */
export async function getKrogerChoice(): Promise<KrogerChoiceFields> {
  return request("/profile", { method: "GET" }, krogerChoiceSchema);
}

/**
 * Turns Kroger off for the user, or back on; resolves to what the profile now
 * holds. Then asks for the profile once, not waiting for it, so the service
 * worker's cached copy (which an offline start reads) holds the new choice.
 */
export async function setKrogerOptOut(krogerOptOut: boolean): Promise<boolean> {
  const body = JSON.stringify({ krogerOptOut });
  const saved = (await request("/profile", { method: "PATCH", body }, krogerChoiceSchema)).krogerOptOut;
  requestJson("/profile", { method: "GET" }).catch(() => undefined);
  return saved;
}

/** Reopens a task; a repeating one's next occurrence is taken back if it was still to do. */
export async function reopenTodo(id: string): Promise<ReopenTodoResponse> {
  return request(`${itemPath("/todos", id)}/reopen`, { method: "POST" }, reopenTodoResponseSchema);
}

export async function deleteTodo(id: string): Promise<void> {
  await requestJson(itemPath("/todos", id), { method: "DELETE" });
}

export async function reorderTodos(input: ReorderTodosRequest): Promise<void> {
  const body = reorderTodosRequestSchema.parse(input);
  await requestJson("/todos/reorder", { method: "POST", body: JSON.stringify(body) });
}

/** What the user has said about each item: where it is bought, among other things (Phase 4 T7). */
export async function listItemSettings(): Promise<ListItemSettingsResponse> {
  return request("/items", { method: "GET" }, listItemSettingsResponseSchema);
}

/** Saves the fields sent for one item and keeps the rest. `itemKey` is the item as merges leave it. */
export async function updateItemSetting(input: UpdateItemSettingRequest): Promise<ItemSetting> {
  const body = updateItemSettingRequestSchema.parse(input);
  return request("/items", { method: "PATCH", body: JSON.stringify(body) }, itemSettingSchema);
}

export async function listRecipes(): Promise<ListRecipesResponse> {
  return request("/recipes", { method: "GET" }, listRecipesResponseSchema);
}

export async function createRecipe(input: CreateRecipeRequest): Promise<Recipe> {
  const body = createRecipeRequestSchema.parse(input);
  return request("/recipes", { method: "POST", body: JSON.stringify(body) }, recipeSchema);
}

export async function updateRecipe(id: string, input: UpdateRecipeRequest): Promise<Recipe> {
  const body = updateRecipeRequestSchema.parse(input);
  return request(itemPath("/recipes", id), { method: "PATCH", body: JSON.stringify(body) }, recipeSchema);
}

export async function deleteRecipe(id: string): Promise<void> {
  await requestJson(itemPath("/recipes", id), { method: "DELETE" });
}

export async function listMealPlanEntries(): Promise<ListMealPlanEntriesResponse> {
  return request("/meal-plans", { method: "GET" }, listMealPlanEntriesResponseSchema);
}

export async function createMealPlanEntry(input: CreateMealPlanEntryRequest): Promise<MealPlanEntry> {
  const body = createMealPlanEntryRequestSchema.parse(input);
  return request("/meal-plans", { method: "POST", body: JSON.stringify(body) }, mealPlanEntrySchema);
}

export async function updateMealPlanEntry(id: string, input: UpdateMealPlanEntryRequest): Promise<MealPlanEntry> {
  const body = updateMealPlanEntryRequestSchema.parse(input);
  return request(itemPath("/meal-plans", id), { method: "PATCH", body: JSON.stringify(body) }, mealPlanEntrySchema);
}

export async function deleteMealPlanEntry(id: string): Promise<void> {
  await requestJson(itemPath("/meal-plans", id), { method: "DELETE" });
}

export async function generateShoppingList(input: GenerateShoppingListRequest): Promise<GenerateShoppingListResponse> {
  const body = generateShoppingListRequestSchema.parse(input);
  return request(
    "/meal-plans/generate-shopping-list",
    { method: "POST", body: JSON.stringify(body) },
    generateShoppingListResponseSchema,
  );
}

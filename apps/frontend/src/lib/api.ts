import {
  authErrorResponseSchema,
  bucketSchema,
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
  reorderTodosRequestSchema,
  signupRequestSchema,
  todoSchema,
  updateBucketRequestSchema,
  updateMealPlanEntryRequestSchema,
  updateRecipeRequestSchema,
  updateTodoRequestSchema,
  type Bucket,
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
  type ReorderTodosRequest,
  type SignupRequest,
  type Todo,
  type UpdateBucketRequest,
  type UpdateMealPlanEntryRequest,
  type UpdateRecipeRequest,
  type UpdateTodoRequest,
} from "@todo-app/shared";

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
 * 410 means the invite died while the form was open).
 */
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function requestJson(path: string, init: RequestInit): Promise<unknown> {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...init,
    headers: {
      ...(init.body != null ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });

  const hasJson = response.headers.get("content-type")?.includes("application/json");
  const payload: unknown = hasJson ? await response.json() : null;

  if (!response.ok) {
    const error = authErrorResponseSchema.safeParse(payload);
    throw new ApiError(
      response.status,
      error.success ? error.data.message : `Request failed with status ${response.status}`,
    );
  }

  return payload;
}

async function request<T>(path: string, init: RequestInit, schema: { parse: (input: unknown) => T }): Promise<T> {
  return schema.parse(await requestJson(path, init));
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
  return request("/auth/invite-status", { method: "POST", body: JSON.stringify(body) }, inviteStatusResponseSchema);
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

export async function deleteTodo(id: string): Promise<void> {
  await requestJson(itemPath("/todos", id), { method: "DELETE" });
}

export async function reorderTodos(input: ReorderTodosRequest): Promise<void> {
  const body = reorderTodosRequestSchema.parse(input);
  await requestJson("/todos/reorder", { method: "POST", body: JSON.stringify(body) });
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

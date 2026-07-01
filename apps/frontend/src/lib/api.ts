import {
  authClaimRequestSchema,
  authErrorResponseSchema,
  authSessionResponseSchema,
  bucketSchema,
  createMealPlanEntryRequestSchema,
  createBucketRequestSchema,
  createRecipeRequestSchema,
  createTodoRequestSchema,
  generateShoppingListRequestSchema,
  generateShoppingListResponseSchema,
  listMealPlanEntriesResponseSchema,
  mealPlanEntrySchema,
  listBucketsResponseSchema,
  listRecipesResponseSchema,
  listTodosResponseSchema,
  reorderTodosRequestSchema,
  recipeSchema,
  todoSchema,
  updateMealPlanEntryRequestSchema,
  updateBucketRequestSchema,
  updateRecipeRequestSchema,
  updateTodoRequestSchema,
  type AuthSessionResponse,
  type Bucket,
  type CreateMealPlanEntryRequest,
  type CreateBucketRequest,
  type CreateRecipeRequest,
  type CreateTodoRequest,
  type GenerateShoppingListRequest,
  type GenerateShoppingListResponse,
  type ListMealPlanEntriesResponse,
  type ListBucketsResponse,
  type ListRecipesResponse,
  type ListTodosResponse,
  type MealPlanEntry,
  type ReorderTodosRequest,
  type Recipe,
  type Todo,
  type UpdateMealPlanEntryRequest,
  type UpdateBucketRequest,
  type UpdateRecipeRequest,
  type UpdateTodoRequest,
} from "@todo-app/shared";

const apiBaseUrl = import.meta.env.VITE_API_URL ?? "http://localhost:3001";

async function request<T>(path: string, init: RequestInit, parser: { parse: (input: unknown) => T }): Promise<T> {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(init.body != null ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });

  const hasJson = response.headers.get("content-type")?.includes("application/json");
  const payload = hasJson ? await response.json() : null;

  if (!response.ok) {
    const error = authErrorResponseSchema.safeParse(payload);
    throw new Error(error.success ? error.data.message : `Request failed with status ${response.status}`);
  }

  if (!parser || typeof parser.parse !== "function") {
    return payload as T;
  }

  return parser.parse(payload);
}

export async function getSession(): Promise<AuthSessionResponse> {
  return request("/auth/session", { method: "GET" }, authSessionResponseSchema);
}

export async function claimSession(pass: string): Promise<AuthSessionResponse> {
  const body = authClaimRequestSchema.parse({ pass });
  return request("/auth/claim", { method: "POST", body: JSON.stringify(body) }, authSessionResponseSchema);
}

export async function logout(): Promise<AuthSessionResponse> {
  return request("/auth/logout", { method: "POST" }, authSessionResponseSchema);
}

export async function listBuckets(): Promise<ListBucketsResponse> {
  const payload = await request("/buckets", { method: "GET" }, { parse: (input) => input as unknown });
  const parsed = listBucketsResponseSchema.safeParse(payload);
  if (parsed.success) {
    return parsed.data;
  }

  return { buckets: [] };
}

export async function createBucket(input: CreateBucketRequest): Promise<Bucket> {
  const body = createBucketRequestSchema.parse(input);
  return request("/buckets", { method: "POST", body: JSON.stringify(body) }, bucketSchema);
}

export async function updateBucket(id: string, input: UpdateBucketRequest): Promise<Bucket> {
  const body = updateBucketRequestSchema.parse(input);
  return request(`/buckets/${id}`, { method: "PATCH", body: JSON.stringify(body) }, bucketSchema);
}

export async function deleteBucket(id: string): Promise<void> {
  await request(`/buckets/${id}`, { method: "DELETE" }, { parse: () => undefined });
}

export async function listTodos(): Promise<ListTodosResponse> {
  const payload = await request("/todos", { method: "GET" }, { parse: (input) => input as unknown });
  const parsed = listTodosResponseSchema.safeParse(payload);
  if (parsed.success) {
    return parsed.data;
  }

  return { todos: [] };
}

export async function createTodo(input: CreateTodoRequest): Promise<Todo> {
  const body = createTodoRequestSchema.parse(input);
  return request("/todos", { method: "POST", body: JSON.stringify(body) }, todoSchema);
}

export async function updateTodo(id: string, input: UpdateTodoRequest): Promise<Todo> {
  const body = updateTodoRequestSchema.parse(input);
  return request(`/todos/${id}`, { method: "PATCH", body: JSON.stringify(body) }, todoSchema);
}

export async function deleteTodo(id: string): Promise<void> {
  await request(`/todos/${id}`, { method: "DELETE" }, { parse: () => undefined });
}

export async function reorderTodos(input: ReorderTodosRequest): Promise<ListTodosResponse> {
  const body = reorderTodosRequestSchema.parse(input);
  return request("/todos/reorder", { method: "POST", body: JSON.stringify(body) }, listTodosResponseSchema);
}

export async function listRecipes(): Promise<ListRecipesResponse> {
  const payload = await request("/recipes", { method: "GET" }, { parse: (input) => input as unknown });
  const parsed = listRecipesResponseSchema.safeParse(payload);
  if (parsed.success) {
    return parsed.data;
  }

  return { recipes: [] };
}

export async function createRecipe(input: CreateRecipeRequest): Promise<Recipe> {
  const body = createRecipeRequestSchema.parse(input);
  return request("/recipes", { method: "POST", body: JSON.stringify(body) }, recipeSchema);
}

export async function updateRecipe(id: string, input: UpdateRecipeRequest): Promise<Recipe> {
  const body = updateRecipeRequestSchema.parse(input);
  return request(`/recipes/${id}`, { method: "PATCH", body: JSON.stringify(body) }, recipeSchema);
}

export async function deleteRecipe(id: string): Promise<void> {
  await request(`/recipes/${id}`, { method: "DELETE" }, { parse: () => undefined });
}

export async function listMealPlanEntries(): Promise<ListMealPlanEntriesResponse> {
  const payload = await request("/meal-plans", { method: "GET" }, { parse: (input) => input as unknown });
  const parsed = listMealPlanEntriesResponseSchema.safeParse(payload);
  if (parsed.success) {
    return parsed.data;
  }

  return { entries: [] };
}

export async function createMealPlanEntry(input: CreateMealPlanEntryRequest): Promise<MealPlanEntry> {
  const body = createMealPlanEntryRequestSchema.parse(input);
  return request("/meal-plans", { method: "POST", body: JSON.stringify(body) }, mealPlanEntrySchema);
}

export async function updateMealPlanEntry(id: string, input: UpdateMealPlanEntryRequest): Promise<MealPlanEntry> {
  const body = updateMealPlanEntryRequestSchema.parse(input);
  return request(`/meal-plans/${id}`, { method: "PATCH", body: JSON.stringify(body) }, mealPlanEntrySchema);
}

export async function deleteMealPlanEntry(id: string): Promise<void> {
  await request(`/meal-plans/${id}`, { method: "DELETE" }, { parse: () => undefined });
}

export async function generateShoppingList(input: GenerateShoppingListRequest): Promise<GenerateShoppingListResponse> {
  const body = generateShoppingListRequestSchema.parse(input);
  return request("/meal-plans/generate-shopping-list", { method: "POST", body: JSON.stringify(body) }, generateShoppingListResponseSchema);
}
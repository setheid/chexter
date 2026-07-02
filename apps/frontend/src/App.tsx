import { useEffect, useMemo, useRef, useState } from "react";

import {
  deriveDueGroup,
  type Bucket,
  type CreateRecipeRequest,
  type MealPlanDay,
  type MealPlanEntry,
  type MealSlot,
  type Recipe,
  type Todo,
  type UpdateRecipeRequest,
} from "@todo-app/shared";

import {
  claimSession,
  createMealPlanEntry,
  createRecipe,
  createBucket,
  createTodo,
  deleteBucket,
  deleteTodo,
  deleteMealPlanEntry,
  deleteRecipe,
  generateShoppingList,
  getSession,
  listMealPlanEntries,
  listRecipes,
  listBuckets,
  listTodos,
  logout,
  reorderTodos,
  updateMealPlanEntry,
  updateRecipe,
  updateTodo,
} from "./lib/api";
import { AuthGate } from "./components/AuthGate";
import { BucketsBoard } from "./components/BucketsBoard";
import { DeskHeader } from "./components/DeskHeader";
import { DueDateBoard } from "./components/DueDateBoard";
import { MealPlanningView } from "./components/MealPlanningView";
import { PrioritiesBoard } from "./components/PrioritiesBoard";
import { Sidebar } from "./components/Sidebar";
import { TodoComposer } from "./components/TodoComposer";

type AuthState = "loading" | "authenticated" | "unauthenticated";
type View = "priorities" | "buckets" | "due-date" | "meal-planning";

const presetColors = ["#F97316", "#22C55E", "#06B6D4", "#F43F5E", "#A855F7"];

function formatDueLabel(value: string | null) {
  if (!value) {
    return "No due date";
  }

  return new Date(value).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function startOfWeekIso(date = new Date()) {
  const local = new Date(date);
  const day = local.getDay();
  const distanceFromMonday = (day + 6) % 7;
  local.setDate(local.getDate() - distanceFromMonday);
  return local.toISOString().slice(0, 10);
}

export default function App() {
  const [authState, setAuthState] = useState<AuthState>("loading");
  const [authError, setAuthError] = useState<string | null>(null);
  const [manualPass, setManualPass] = useState("");
  const [view, setView] = useState<View>("priorities");
  const [isComposerOpen, setIsComposerOpen] = useState(false);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [buckets, setBuckets] = useState<Bucket[]>([]);
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [mealPlanEntries, setMealPlanEntries] = useState<MealPlanEntry[]>([]);
  const [weekOf, setWeekOf] = useState(startOfWeekIso);
  const [sessionCompletedFlaggedIds, setSessionCompletedFlaggedIds] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [selectedBucketId, setSelectedBucketId] = useState<string>("");
  const [dueDate, setDueDate] = useState("");
  const [draggedTodoId, setDraggedTodoId] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const titleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void bootstrapAuth();
  }, []);

  useEffect(() => {
    if (authState !== "authenticated") {
      return;
    }

    void loadData();
  }, [authState]);

  useEffect(() => {
    if (!isComposerOpen) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      titleInputRef.current?.focus();
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [isComposerOpen]);

  async function bootstrapAuth() {
    try {
      const url = new URL(window.location.href);
      const pass = url.searchParams.get("pass");

      if (pass) {
        await claimSession(pass);
        url.searchParams.delete("pass");
        window.history.replaceState({}, document.title, url.toString());
      }

      const session = await getSession();
      setAuthState(session.authenticated ? "authenticated" : "unauthenticated");
      setAuthError(null);
    } catch (error) {
      setAuthState("unauthenticated");
      setAuthError(error instanceof Error ? error.message : "Unable to authenticate");
    }
  }

  async function loadData() {
    try {
      const [bucketResponse, todoResponse, recipeResponse, mealPlanResponse] = await Promise.all([
        listBuckets(),
        listTodos(),
        listRecipes(),
        listMealPlanEntries(),
      ]);
      setBuckets(bucketResponse.buckets);
      setTodos(todoResponse.todos);
      setRecipes(recipeResponse.recipes);
      setMealPlanEntries(mealPlanResponse.entries);
      setSessionCompletedFlaggedIds([]);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Unable to load app data");
    }
  }

  async function handleManualClaim(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();

    try {
      await claimSession(manualPass);
      setManualPass("");
      setAuthState("authenticated");
      setAuthError(null);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Unable to authenticate");
    }
  }

  async function handleCreateBucket(name: string, color: string) {
    try {
      const created = await createBucket({ name: name.trim(), color });
      setBuckets((current) => [...current, created].sort((left, right) => left.sortOrder - right.sortOrder));
      setSelectedBucketId(created.id);
      setAuthError(null);
      return created;
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Unable to create bucket");
      throw error;
    }
  }

  async function handleCreateTodo(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!title.trim()) {
      return;
    }

    try {
      const created = await createTodo({
        title: title.trim(),
        notes: notes.trim() || null,
        bucketId: selectedBucketId || null,
        dueDate: dueDate ? new Date(dueDate).toISOString() : null,
      });

      setTodos((current) => [...current, created].sort((left, right) => left.priorityOrder - right.priorityOrder));
      setTitle("");
      setNotes("");
      setSelectedBucketId("");
      setDueDate("");
      setIsComposerOpen(false);
      setAuthError(null);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Unable to create task");
    }
  }

  async function handleToggleComplete(todo: Todo) {
    const nextStatus = todo.status === "completed" ? "active" : "completed";
    const updated = await updateTodo(todo.id, { status: nextStatus });
    setTodos((current) => current.map((item) => (item.id === todo.id ? updated : item)));

    if (!todo.isFlagged) {
      return;
    }

    setSessionCompletedFlaggedIds((current) => {
      if (updated.status === "completed") {
        return current.includes(todo.id) ? current : [...current, todo.id];
      }

      return current.filter((id) => id !== todo.id);
    });
  }

  async function handleToggleFlag(todo: Todo) {
    const updated = await updateTodo(todo.id, { isFlagged: !todo.isFlagged });
    setTodos((current) => current.map((item) => (item.id === todo.id ? updated : item)));
    if (todo.isFlagged) {
      setSessionCompletedFlaggedIds((current) => current.filter((id) => id !== todo.id));
    }
  }

  async function handleDeleteTodo(todo: Todo) {
    await deleteTodo(todo.id);
    setTodos((current) => current.filter((item) => item.id !== todo.id));
    setSessionCompletedFlaggedIds((current) => current.filter((id) => id !== todo.id));
  }

  async function handleDeleteBucket(bucket: Bucket) {
    if (!window.confirm(`Delete bucket "${bucket.name}" and all tasks in it?`)) {
      return;
    }

    try {
      await deleteBucket(bucket.id);
      setBuckets((current) => current.filter((item) => item.id !== bucket.id));
      setTodos((current) => current.filter((todo) => todo.bucketId !== bucket.id));
      if (selectedBucketId === bucket.id) {
        setSelectedBucketId("");
      }
      setAuthError(null);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Unable to delete bucket");
    }
  }

  async function handleDrop(targetTodoId: string) {
    if (!draggedTodoId || draggedTodoId === targetTodoId) {
      setDraggedTodoId(null);
      return;
    }

    const priorities = [...flaggedTodos];
    const sourceIndex = priorities.findIndex((todo) => todo.id === draggedTodoId);
    const targetIndex = priorities.findIndex((todo) => todo.id === targetTodoId);

    if (sourceIndex === -1 || targetIndex === -1) {
      setDraggedTodoId(null);
      return;
    }

    const reordered = [...priorities];
    const [moved] = reordered.splice(sourceIndex, 1);
    reordered.splice(targetIndex, 0, moved);

    setIsSyncing(true);
    try {
      const response = await reorderTodos({ orderedIds: reordered.map((todo) => todo.id) });
      setTodos(response.todos);
    } finally {
      setDraggedTodoId(null);
      setIsSyncing(false);
    }
  }

  async function handleLogout() {
    await logout();
    setAuthState("unauthenticated");
    setTodos([]);
    setBuckets([]);
    setRecipes([]);
    setMealPlanEntries([]);
  }

  async function handleCreateRecipe(input: CreateRecipeRequest) {
    const recipe = await createRecipe(input);
    setRecipes((current) => [recipe, ...current]);
  }

  async function handleUpdateRecipe(recipeId: string, input: UpdateRecipeRequest) {
    const updated = await updateRecipe(recipeId, input);
    setRecipes((current) => current.map((recipe) => (recipe.id === recipeId ? updated : recipe)));
  }

  async function handleDeleteRecipe(recipeId: string) {
    await deleteRecipe(recipeId);
    setRecipes((current) => current.filter((recipe) => recipe.id !== recipeId));
    setMealPlanEntries((current) => current.filter((entry) => entry.recipeId !== recipeId));
  }

  async function handleAddMealPlanEntry(input: { recipeId: string; dayOfWeek: MealPlanDay; slot: MealSlot; servingsPlanned: number }) {
    const entry = await createMealPlanEntry({
      recipeId: input.recipeId,
      weekOf: new Date(weekOf).toISOString(),
      dayOfWeek: input.dayOfWeek,
      slot: input.slot,
      servingsPlanned: input.servingsPlanned,
    });
    setMealPlanEntries((current) => [...current, entry]);
  }

  async function handleUpdateMealPlanEntry(entryId: string, input: { servingsPlanned?: number; include?: boolean }) {
    const updated = await updateMealPlanEntry(entryId, input);
    setMealPlanEntries((current) => current.map((entry) => (entry.id === entryId ? updated : entry)));
  }

  async function handleDeleteMealPlanEntry(entryId: string) {
    await deleteMealPlanEntry(entryId);
    setMealPlanEntries((current) => current.filter((entry) => entry.id !== entryId));
  }

  async function handleGenerateShoppingList() {
    await generateShoppingList({ weekOf: new Date(weekOf).toISOString() });
    const [bucketResponse, todoResponse] = await Promise.all([listBuckets(), listTodos()]);
    setBuckets(bucketResponse.buckets);
    setTodos(todoResponse.todos);
  }

  async function handleClearGroceries(groceryTodos: Todo[]) {
    await Promise.all(groceryTodos.map((todo) => deleteTodo(todo.id)));
    setTodos((current) => current.filter((todo) => !groceryTodos.some((groceryTodo) => groceryTodo.id === todo.id)));
  }

  const bucketMap = useMemo(() => new Map(buckets.map((bucket) => [bucket.id, bucket])), [buckets]);
  const activeBuckets = useMemo(() => buckets.filter((bucket) => bucket.archivedAt === null), [buckets]);
  const sortedTodos = useMemo(
    () => [...todos].sort((left, right) => left.priorityOrder - right.priorityOrder || left.createdAt.localeCompare(right.createdAt)),
    [todos],
  );
  const flaggedTodos = useMemo(
    () =>
      sortedTodos.filter(
        (todo) => todo.isFlagged && (todo.status !== "completed" || sessionCompletedFlaggedIds.includes(todo.id)),
      ),
    [sessionCompletedFlaggedIds, sortedTodos],
  );

  const groupedByBucket = useMemo(() => {
    return activeBuckets.map((bucket) => ({
      bucket,
      todos: sortedTodos.filter((todo) => todo.bucketId === bucket.id),
    }));
  }, [activeBuckets, sortedTodos]);

  const groupedByDueDate = useMemo(() => {
    return {
      overdue: sortedTodos.filter((todo) => deriveDueGroup(todo) === "overdue"),
      today: sortedTodos.filter((todo) => deriveDueGroup(todo) === "today"),
      upcoming: sortedTodos.filter((todo) => deriveDueGroup(todo) === "upcoming"),
      completed: sortedTodos.filter((todo) => deriveDueGroup(todo) === "completed"),
    };
  }, [sortedTodos]);

  const dueDateSections: Array<{ label: string; todos: Todo[] }> = [
    { label: "Overdue", todos: groupedByDueDate.overdue },
    { label: "Today", todos: groupedByDueDate.today },
    { label: "Upcoming", todos: groupedByDueDate.upcoming },
    { label: "Completed", todos: groupedByDueDate.completed },
  ];

  const remainingCount = useMemo(() => sortedTodos.filter((todo) => todo.status !== "completed").length, [sortedTodos]);

  const headerDate = useMemo(() => {
    const now = new Date();
    const weekday = now.toLocaleDateString(undefined, { weekday: "long" }).toUpperCase();
    const month = now.toLocaleDateString(undefined, { month: "long" }).toUpperCase();
    const day = now.getDate();
    return `${weekday} · ${month} ${day}`;
  }, []);

  if (authState !== "authenticated") {
    return (
      <AuthGate
        authState={authState}
        manualPass={manualPass}
        authError={authError}
        onManualPassChange={setManualPass}
        onManualClaim={handleManualClaim}
      />
    );
  }

  return (
    <div className="app-shell">
      <Sidebar
        view={view}
        groupedByBucket={groupedByBucket}
        onViewChange={setView}
        onLogout={handleLogout}
      />

      <main className="content-shell">
        <DeskHeader
          headerDate={headerDate}
          remainingCount={remainingCount}
          onCreateNewTodo={() => {
            setIsComposerOpen(true);
          }}
        />

        <TodoComposer
          isOpen={isComposerOpen}
          title={title}
          notes={notes}
          selectedBucketId={selectedBucketId}
          dueDate={dueDate}
          buckets={activeBuckets}
          presetColors={presetColors}
          titleInputRef={titleInputRef}
          onTitleChange={setTitle}
          onNotesChange={setNotes}
          onSelectedBucketChange={setSelectedBucketId}
          onDueDateChange={setDueDate}
          onClose={() => setIsComposerOpen(false)}
          onCreateBucket={handleCreateBucket}
          onCreateTodo={handleCreateTodo}
        />

        {authError ? <p className="error-text banner">{authError}</p> : null}
        {isSyncing ? <p className="muted banner">Saving new priority order…</p> : null}

        {view === "priorities" ? (
          <PrioritiesBoard
            flaggedTodos={flaggedTodos}
            bucketMap={bucketMap}
            onToggleComplete={handleToggleComplete}
            onDragStart={setDraggedTodoId}
            onDrop={handleDrop}
            formatDueLabel={formatDueLabel}
          />
        ) : null}

        {view === "buckets" ? (
          <BucketsBoard
            groupedByBucket={groupedByBucket}
            onToggleComplete={handleToggleComplete}
            onToggleFlag={handleToggleFlag}
            onDeleteTodo={handleDeleteTodo}
            onDeleteBucket={handleDeleteBucket}
            formatDueLabel={formatDueLabel}
          />
        ) : null}

        {view === "due-date" ? (
          <DueDateBoard
            sections={dueDateSections}
            bucketMap={bucketMap}
            onToggleComplete={handleToggleComplete}
            formatDueLabel={formatDueLabel}
          />
        ) : null}

        {view === "meal-planning" ? (
          <section className="board single-column meal-layout">
            <MealPlanningView
              weekOf={weekOf}
              entries={mealPlanEntries}
              recipes={recipes}
              buckets={activeBuckets}
              todos={todos}
              onWeekOfChange={setWeekOf}
              onCreateRecipe={handleCreateRecipe}
              onUpdateRecipe={handleUpdateRecipe}
              onDeleteRecipe={handleDeleteRecipe}
              onAddEntry={handleAddMealPlanEntry}
              onUpdateEntry={handleUpdateMealPlanEntry}
              onDeleteEntry={handleDeleteMealPlanEntry}
              onGenerate={handleGenerateShoppingList}
              onToggleGroceryDone={handleToggleComplete}
              onClearGroceries={handleClearGroceries}
            />
          </section>
        ) : null}
      </main>
    </div>
  );
}
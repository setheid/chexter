import { useState } from "react";

import type { Bucket } from "@todo-app/shared";

import { AuthGate } from "./components/AuthGate";
import { BucketBoard } from "./components/BucketBoard";
import { DeskHeader } from "./components/DeskHeader";
import { DueDateBoard } from "./components/DueDateBoard";
import { MealPlanningView } from "./components/MealPlanningView";
import { PrioritiesBoard } from "./components/PrioritiesBoard";
import { Sidebar } from "./components/Sidebar";
import { TodoComposer } from "./components/TodoComposer";
import { useAuth } from "./hooks/useAuth";
import { useMealPlanning } from "./hooks/useMealPlanning";
import { useTodos } from "./hooks/useTodos";
import type { View } from "./lib/views";

export default function App() {
  const [view, setView] = useState<View>("priorities");
  const [selectedBucketId, setSelectedBucketId] = useState<string | null>(null);
  const [isComposerOpen, setIsComposerOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const auth = useAuth(setErrorMessage);
  const isAuthenticated = auth.authState === "authenticated";
  const todoStore = useTodos(isAuthenticated, setErrorMessage);
  const mealPlanning = useMealPlanning(isAuthenticated, setErrorMessage, todoStore.refresh);

  function handleSelectBucket(bucket: Bucket) {
    setSelectedBucketId(bucket.id);
    setView("bucket");
  }

  function handleDeleteBucket(bucket: Bucket) {
    if (window.confirm(`Delete bucket "${bucket.name}" and all tasks in it?`)) {
      void todoStore.deleteBucket(bucket);
      if (selectedBucketId === bucket.id) {
        setSelectedBucketId(null);
        setView("priorities");
      }
    }
  }

  if (!isAuthenticated) {
    return <AuthGate authState={auth.authState} errorMessage={errorMessage} onClaim={(pass) => void auth.claim(pass)} />;
  }

  const selectedBucketEntry = selectedBucketId
    ? todoStore.groupedByBucket.find((entry) => entry.bucket.id === selectedBucketId) ?? null
    : null;

  const headerTitle =
    view === "priorities"
      ? "Priorities"
      : view === "due-date"
        ? "Due date"
        : view === "meal-planning"
          ? "Meal Planning"
          : selectedBucketEntry?.bucket.name ?? "Bucket";

  const showHeaderActions = view === "priorities" || view === "bucket";
  const headerRemainingCount = !showHeaderActions
    ? null
    : view === "priorities"
      ? todoStore.flaggedTodos.filter((todo) => todo.status !== "completed").length
      : (selectedBucketEntry?.todos.filter((todo) => todo.status !== "completed").length ?? 0);

  return (
    <div className="app-shell">
      <Sidebar
        view={view}
        selectedBucketId={selectedBucketId}
        groupedByBucket={todoStore.groupedByBucket}
        onViewChange={setView}
        onSelectBucket={handleSelectBucket}
        onCreateBucket={todoStore.createBucket}
        onLogout={auth.signOut}
      />

      <main className="content-shell">
        <DeskHeader
          title={headerTitle}
          remainingCount={headerRemainingCount}
          showActions={showHeaderActions}
          onCreateNewTodo={() => setIsComposerOpen(true)}
        />

        <TodoComposer
          isOpen={isComposerOpen}
          buckets={todoStore.activeBuckets}
          onClose={() => setIsComposerOpen(false)}
          onCreateBucket={todoStore.createBucket}
          onCreateTodo={todoStore.createTodo}
        />

        {errorMessage ? <p className="error-text banner">{errorMessage}</p> : null}
        {todoStore.isSyncing ? <p className="muted banner">Saving new priority order…</p> : null}

        {view === "priorities" ? (
          <PrioritiesBoard
            flaggedTodos={todoStore.flaggedTodos}
            bucketMap={todoStore.bucketMap}
            onToggleComplete={todoStore.toggleComplete}
            onDragStart={todoStore.startDrag}
            onDrop={todoStore.dropOnTodo}
          />
        ) : null}

        {view === "bucket" && !selectedBucketEntry ? (
          <p className="empty-note">This bucket is no longer available. Pick another from the sidebar.</p>
        ) : null}

        {view === "bucket" && selectedBucketEntry ? (
          <BucketBoard
            bucket={selectedBucketEntry.bucket}
            todos={selectedBucketEntry.todos}
            onToggleComplete={todoStore.toggleComplete}
            onToggleFlag={todoStore.toggleFlag}
            onDeleteTodo={todoStore.deleteTodo}
            onDeleteBucket={handleDeleteBucket}
          />
        ) : null}

        {view === "due-date" ? (
          <DueDateBoard
            sections={todoStore.dueDateSections}
            bucketMap={todoStore.bucketMap}
            onToggleComplete={todoStore.toggleComplete}
          />
        ) : null}

        {view === "meal-planning" ? (
          <section className="board single-column meal-layout">
            <MealPlanningView
              weekOf={mealPlanning.weekOf}
              entries={mealPlanning.entries}
              recipes={mealPlanning.recipes}
              buckets={todoStore.activeBuckets}
              onWeekOfChange={mealPlanning.setWeekOf}
              onCreateRecipe={mealPlanning.createRecipe}
              onUpdateRecipe={mealPlanning.updateRecipe}
              onDeleteRecipe={mealPlanning.deleteRecipe}
              onAddEntry={mealPlanning.addEntry}
              onUpdateEntry={mealPlanning.updateEntry}
              onDeleteEntry={mealPlanning.deleteEntry}
              onGenerate={mealPlanning.generateShoppingList}
              onNavigateToGroceries={handleSelectBucket}
            />
          </section>
        ) : null}
      </main>
    </div>
  );
}

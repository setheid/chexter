import { useState } from "react";

import type { Bucket } from "@todo-app/shared";

import { AuthGate } from "./components/AuthGate";
import { BucketsBoard } from "./components/BucketsBoard";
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
  const [isComposerOpen, setIsComposerOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const auth = useAuth(setErrorMessage);
  const isAuthenticated = auth.authState === "authenticated";
  const todoStore = useTodos(isAuthenticated, setErrorMessage);
  const mealPlanning = useMealPlanning(isAuthenticated, setErrorMessage, todoStore.refresh);

  function handleDeleteBucket(bucket: Bucket) {
    if (window.confirm(`Delete bucket "${bucket.name}" and all tasks in it?`)) {
      void todoStore.deleteBucket(bucket);
    }
  }

  if (!isAuthenticated) {
    return <AuthGate authState={auth.authState} errorMessage={errorMessage} onClaim={(pass) => void auth.claim(pass)} />;
  }

  return (
    <div className="app-shell">
      <Sidebar
        view={view}
        groupedByBucket={todoStore.groupedByBucket}
        onViewChange={setView}
        onLogout={auth.signOut}
      />

      <main className="content-shell">
        <DeskHeader remainingCount={todoStore.remainingCount} onCreateNewTodo={() => setIsComposerOpen(true)} />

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

        {view === "buckets" ? (
          <BucketsBoard
            groupedByBucket={todoStore.groupedByBucket}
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
              todos={todoStore.todos}
              onWeekOfChange={mealPlanning.setWeekOf}
              onCreateRecipe={mealPlanning.createRecipe}
              onUpdateRecipe={mealPlanning.updateRecipe}
              onDeleteRecipe={mealPlanning.deleteRecipe}
              onAddEntry={mealPlanning.addEntry}
              onUpdateEntry={mealPlanning.updateEntry}
              onDeleteEntry={mealPlanning.deleteEntry}
              onGenerate={mealPlanning.generateShoppingList}
              onToggleGroceryDone={todoStore.toggleComplete}
              onClearGroceries={todoStore.clearGroceries}
            />
          </section>
        ) : null}
      </main>
    </div>
  );
}

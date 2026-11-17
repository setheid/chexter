import { useEffect, useState } from "react";

import type { Bucket, MeResponse } from "@todo-app/shared";

import { AuthGate } from "./components/AuthGate";
import { BucketBoard } from "./components/BucketBoard";
import { DeskHeader } from "./components/DeskHeader";
import { DueDateBoard } from "./components/DueDateBoard";
import { InvitesPanel } from "./components/InvitesPanel";
import { MealPlanningView } from "./components/MealPlanningView";
import { PrioritiesBoard } from "./components/PrioritiesBoard";
import { Sidebar } from "./components/Sidebar";
import { SignupPage } from "./components/SignupPage";
import { TodoComposer } from "./components/TodoComposer";
import { useAuth } from "./hooks/useAuth";
import { useMealPlanning } from "./hooks/useMealPlanning";
import { useTodos } from "./hooks/useTodos";
import { isSignupPath, locationHasInvite, takeInviteTokenFromLocation } from "./lib/inviteToken";
import type { View } from "./lib/views";

type AppProps = {
  /** Captured from the URL fragment before the first render (see main.tsx). */
  inviteToken?: string | null;
};

// No router: the only path besides "/" is the invite signup page.
export default function App({ inviteToken: initialInviteToken = null }: AppProps) {
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const [inviteToken, setInviteToken] = useState(initialInviteToken);
  const [view, setView] = useState<View>("priorities");
  const [selectedBucketId, setSelectedBucketId] = useState<string | null>(null);
  const [isComposerOpen, setIsComposerOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const auth = useAuth(setErrorMessage);
  const { session } = auth;
  const isAuthenticated = session.state === "authenticated";
  const todoStore = useTodos(isAuthenticated, setErrorMessage);
  const mealPlanning = useMealPlanning(isAuthenticated, setErrorMessage, todoStore.refresh);
  const isAdmin = session.state === "authenticated" && session.user.role === "admin";

  useEffect(() => {
    const syncPathname = () => setPathname(window.location.pathname);
    // Pasting a new invite link into a tab that's already on /signup only
    // changes the fragment: no reload, just a hashchange. A blank
    // `#invite=` still replaces the old token (with none), so the page shows
    // the missing-invite screen instead of the previous invite's form.
    const takeNewInvite = () => {
      if (locationHasInvite()) {
        setInviteToken(takeInviteTokenFromLocation());
      }
      syncPathname();
    };
    window.addEventListener("popstate", syncPathname);
    window.addEventListener("hashchange", takeNewInvite);
    return () => {
      window.removeEventListener("popstate", syncPathname);
      window.removeEventListener("hashchange", takeNewInvite);
    };
  }, []);

  function goHome() {
    window.history.pushState(null, "", "/");
    setPathname("/");
  }

  function handleSignedUp(session: MeResponse) {
    auth.acceptSession(session);
    // Replace, not push: Back shouldn't return to a spent invite.
    window.history.replaceState(null, "", "/");
    setPathname("/");
  }

  async function handleSignOut() {
    await auth.signOut();
    setView("priorities");
    setSelectedBucketId(null);
  }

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

  if (isSignupPath(pathname) && session.state !== "loading") {
    if (session.state !== "authenticated") {
      // Keyed so a new invite starts a fresh page rather than inheriting the old one's screen.
      return <SignupPage key={inviteToken ?? ""} inviteToken={inviteToken} onSignedUp={handleSignedUp} />;
    }
    // Signing up would replace the current session, so make that a choice.
    return (
      <div className="auth-shell">
        <div className="auth-card">
          <p className="eyebrow">Todo Planner</p>
          <h1>You&apos;re already signed in</h1>
          <p>
            You&apos;re signed in as {session.user.displayName}. To create a new account with this invite, log out
            first.
          </p>
          <div className="auth-actions">
            <button type="button" className="primary-button" onClick={() => void handleSignOut()}>
              Log out
            </button>
            <button type="button" className="ghost-button" onClick={goHome}>
              Go to my to-dos
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (session.state !== "authenticated") {
    return <AuthGate authState={session.state} errorMessage={errorMessage} onSignIn={auth.signIn} />;
  }

  // A view left over from an admin session never shows to anyone else.
  const activeView: View = view === "invites" && !isAdmin ? "priorities" : view;

  const selectedBucketEntry = selectedBucketId
    ? (todoStore.groupedByBucket.find((entry) => entry.bucket.id === selectedBucketId) ?? null)
    : null;

  const headerTitle =
    activeView === "priorities"
      ? "Priorities"
      : activeView === "due-date"
        ? "Due date"
        : activeView === "meal-planning"
          ? "Meal Planning"
          : activeView === "invites"
            ? "Invites"
            : (selectedBucketEntry?.bucket.name ?? "Bucket");

  const showHeaderActions = activeView === "priorities" || activeView === "bucket";
  const headerRemainingCount = !showHeaderActions
    ? null
    : activeView === "priorities"
      ? todoStore.flaggedTodos.filter((todo) => todo.status !== "completed").length
      : (selectedBucketEntry?.todos.filter((todo) => todo.status !== "completed").length ?? 0);

  return (
    <div className="app-shell">
      <Sidebar
        view={activeView}
        selectedBucketId={selectedBucketId}
        groupedByBucket={todoStore.groupedByBucket}
        onViewChange={setView}
        onSelectBucket={handleSelectBucket}
        onCreateBucket={todoStore.createBucket}
        onLogout={handleSignOut}
        userName={session.user.displayName}
        isAdmin={isAdmin}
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

        {activeView === "priorities" ? (
          <PrioritiesBoard
            flaggedTodos={todoStore.flaggedTodos}
            bucketMap={todoStore.bucketMap}
            onToggleComplete={todoStore.toggleComplete}
            onDragStart={todoStore.startDrag}
            onDrop={todoStore.dropOnTodo}
          />
        ) : null}

        {activeView === "bucket" && !selectedBucketEntry ? (
          <p className="empty-note">This bucket is no longer available. Pick another from the sidebar.</p>
        ) : null}

        {activeView === "bucket" && selectedBucketEntry ? (
          <BucketBoard
            bucket={selectedBucketEntry.bucket}
            todos={selectedBucketEntry.todos}
            onToggleComplete={todoStore.toggleComplete}
            onToggleFlag={todoStore.toggleFlag}
            onDeleteTodo={todoStore.deleteTodo}
            onDeleteBucket={handleDeleteBucket}
          />
        ) : null}

        {activeView === "due-date" ? (
          <DueDateBoard
            sections={todoStore.dueDateSections}
            bucketMap={todoStore.bucketMap}
            onToggleComplete={todoStore.toggleComplete}
          />
        ) : null}

        {activeView === "meal-planning" ? (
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

        {activeView === "invites" ? <InvitesPanel /> : null}
      </main>
    </div>
  );
}

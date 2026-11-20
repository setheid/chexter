import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { Bucket, MeResponse } from "@todo-app/shared";

import { AuthGate } from "./components/AuthGate";
import { BucketBoard } from "./components/BucketBoard";
import { ConnectivityProvider } from "./components/ConnectivityProvider";
import { DeskHeader } from "./components/DeskHeader";
import { DueDateBoard } from "./components/DueDateBoard";
import { ErrorBanner, useErrorReport } from "./components/ErrorBanner";
import { InvitesPanel } from "./components/InvitesPanel";
import { LiveAnnouncer } from "./components/LiveAnnouncer";
import { MealPlanningView } from "./components/MealPlanningView";
import { OfflineBanner } from "./components/OfflineBanner";
import { PrioritiesBoard } from "./components/PrioritiesBoard";
import { Sidebar } from "./components/Sidebar";
import { SignupPage } from "./components/SignupPage";
import { TodoComposer } from "./components/TodoComposer";
import { UpdateBanner, useAnnounceUpdate } from "./components/UpdateBanner";
import { useAuth } from "./hooks/useAuth";
import { useCanWrite, useConnectivity } from "./hooks/useConnectivity";
import { useFocusOnChange } from "./hooks/useFocusOnChange";
import { useMealPlanning } from "./hooks/useMealPlanning";
import { usePageTitle } from "./hooks/usePageTitle";
import { useTodos } from "./hooks/useTodos";
import { isOfflineMessage } from "./lib/api";
import { onReconnect } from "./lib/connectivity";
import { isSignupPath, locationHasInvite, takeInviteTokenFromLocation } from "./lib/inviteToken";
import { VIEW_LABELS, type View } from "./lib/views";

type AppProps = {
  /** Captured from the URL fragment before the first render (see main.tsx). */
  inviteToken?: string | null;
};

// The one live region every hook and component announces through (useAnnouncer)
// wraps everything, the signed-out pages included, and so does the offline
// mode's listener, which announces through it.
export default function App(props: AppProps) {
  return (
    <LiveAnnouncer>
      <ConnectivityProvider>
        <AppContent {...props} />
      </ConnectivityProvider>
    </LiveAnnouncer>
  );
}

// No router: the only path besides "/" is the invite signup page.
function AppContent({ inviteToken: initialInviteToken = null }: AppProps) {
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const [inviteToken, setInviteToken] = useState(initialInviteToken);
  const [view, setView] = useState<View>("priorities");
  const [selectedBucketId, setSelectedBucketId] = useState<string | null>(null);
  const [isComposerOpen, setIsComposerOpen] = useState(false);
  const [error, reportError] = useErrorReport();

  useAnnounceUpdate();
  const auth = useAuth(reportError);
  const { session } = auth;
  const isAuthenticated = session.state === "authenticated";
  const todoStore = useTodos(isAuthenticated, reportError);
  const mealPlanning = useMealPlanning(isAuthenticated, reportError, todoStore.refresh);
  const isAdmin = session.state === "authenticated" && session.user.role === "admin";
  const { online } = useConnectivity();
  const canWrite = useCanWrite();

  // Back online. An error that only said the app was offline no longer
  // applies. The session is checked again: one shown from the worker's cache
  // may have ended on the server, and one that couldn't be checked left the
  // sign-in page up. Then, still signed in, the lists on screen (up to a day
  // old) load again. A sign-in it finds loads them itself. Every switch back
  // is heard (onReconnect), not only the ones React renders.
  const reloadAfterReconnect = useEffectEvent(async () => {
    if (error && isOfflineMessage(error.message)) {
      reportError(null);
    }
    const wasSignedIn = session.state === "authenticated";
    const checked = await auth.recheckSession();
    if (wasSignedIn && checked?.authenticated !== false) {
      void todoStore.refresh();
      void mealPlanning.refresh();
    }
  });
  useEffect(() => onReconnect(() => void reloadAfterReconnect()), []);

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

  // A view left over from an admin session never shows to anyone else.
  const activeView: View = view === "invites" && !isAdmin ? "priorities" : view;

  const selectedBucketEntry = selectedBucketId
    ? (todoStore.groupedByBucket.find((entry) => entry.bucket.id === selectedBucketId) ?? null)
    : null;

  const headerTitle =
    activeView === "bucket" ? (selectedBucketEntry?.bucket.name ?? "Bucket") : VIEW_LABELS[activeView];

  const showSignupPage = isSignupPath(pathname) && session.state !== "loading";
  const isAlreadySignedInPage = showSignupPage && session.state === "authenticated";

  // No router, so the tab title follows the view. SignupPage names its own
  // screens (the form, and each invalid-invite page).
  usePageTitle(
    isAlreadySignedInPage
      ? "You're already signed in"
      : showSignupPage
        ? null
        : session.state === "authenticated"
          ? headerTitle
          : session.state === "unauthenticated"
            ? "Sign in"
            : null,
  );

  // The view buttons swap the content in place instead of loading a page, so
  // move focus to the new page title: that is how a screen reader user learns
  // where they landed, and the button that was pressed may be gone (the new
  // bucket form, "Go to Groceries List", "Go to my to-dos" on the
  // already-signed-in page, the signup form). Not on the first view after the
  // session check or sign-in. A mouse click leaves no ring: script focus after
  // a click isn't :focus-visible, and the title is tabIndex -1 (see styles.css).
  const pageTitleRef = useRef<HTMLHeadingElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  useFocusOnChange(
    showSignupPage
      ? "signup"
      : session.state !== "authenticated"
        ? null
        : activeView === "bucket"
          ? `bucket:${selectedBucketId}`
          : activeView,
    pageTitleRef,
  );

  function goHome() {
    window.history.pushState(null, "", "/");
    setPathname("/");
  }

  async function handleSignedUp(session: MeResponse) {
    await auth.acceptSession(session);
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

  if (showSignupPage) {
    if (!isAlreadySignedInPage) {
      // Keyed so a new invite starts a fresh page rather than inheriting the old one's screen.
      return <SignupPage key={inviteToken ?? ""} inviteToken={inviteToken} onSignedUp={handleSignedUp} />;
    }
    // Signing up would replace the current session, so make that a choice.
    return (
      <main className="auth-shell">
        <div className="auth-card">
          <UpdateBanner />
          <p className="eyebrow">Chexter</p>
          <h1>You&apos;re already signed in</h1>
          <p>
            You&apos;re signed in as {session.user.displayName}. To create a new account with this invite, log out
            first.
          </p>
          <div className="auth-actions">
            <button type="button" className="primary-button" disabled={!canWrite} onClick={() => void handleSignOut()}>
              Log out
            </button>
            <button type="button" className="ghost-button" onClick={goHome}>
              Go to my to-dos
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (session.state !== "authenticated") {
    return <AuthGate authState={session.state} errorMessage={error?.message ?? null} onSignIn={auth.signIn} />;
  }

  const showHeaderActions = activeView === "priorities" || activeView === "bucket";
  const headerRemainingCount = !showHeaderActions
    ? null
    : activeView === "priorities"
      ? todoStore.flaggedTodos.filter((todo) => todo.status !== "completed").length
      : (selectedBucketEntry?.todos.filter((todo) => todo.status !== "completed").length ?? 0);

  return (
    <div className="app-shell">
      <a
        className="skip-link"
        href="#main"
        onClick={(event) => {
          // Focus <main> directly: following the link would add #main to the
          // address bar and a history entry.
          event.preventDefault();
          mainRef.current?.focus();
        }}
      >
        Skip to content
      </a>
      {/* Across the top of the whole shell, so a phone, where the sidebar stacks above main, shows it on load. */}
      <OfflineBanner />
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

      <main ref={mainRef} id="main" className="content-shell" tabIndex={-1}>
        <UpdateBanner />
        <DeskHeader
          title={headerTitle}
          titleRef={pageTitleRef}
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

        {/* Every failure lands here: the data hooks' and the Invites panel's. */}
        <ErrorBanner error={error} />

        {activeView === "priorities" ? (
          <PrioritiesBoard
            flaggedTodos={todoStore.flaggedTodos}
            bucketMap={todoStore.bucketMap}
            onToggleComplete={todoStore.toggleComplete}
            onDragStart={todoStore.startDrag}
            onDrop={todoStore.dropOnTodo}
            onMove={todoStore.moveTodo}
            isSaving={todoStore.isSyncing}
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

        {/* Invite requests are never cached (Phase 3 T4), so offline there is nothing to show. */}
        {activeView === "invites" ? (
          online ? (
            <InvitesPanel onError={reportError} />
          ) : (
            <p className="empty-note">Invites need a connection.</p>
          )
        ) : null}
      </main>
    </div>
  );
}

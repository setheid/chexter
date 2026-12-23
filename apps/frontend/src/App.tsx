import { useEffect, useEffectEvent, useRef, useState } from "react";

import { isGroceriesBucket, type Bucket, type MeResponse, type Todo } from "@todo-app/shared";

import { AuthGate } from "./components/AuthGate";
import { BrandLogo } from "./components/BrandLogo";
import { BucketBoard } from "./components/BucketBoard";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { ConnectivityProvider } from "./components/ConnectivityProvider";
import { DeskHeader } from "./components/DeskHeader";
import { DueDateBoard } from "./components/DueDateBoard";
import { ErrorBanner, useErrorReport } from "./components/ErrorBanner";
import { LiveAnnouncer } from "./components/LiveAnnouncer";
import { lazyScreen, ScreenLoader } from "./components/LazyScreen";
import { OfflineBanner } from "./components/OfflineBanner";
import { PrioritiesBoard } from "./components/PrioritiesBoard";
import { Sidebar } from "./components/Sidebar";
import { SignupPage } from "./components/SignupPage";
import { TodoComposer } from "./components/TodoComposer";
import { RepeatSuggestionBar } from "./components/RepeatSuggestionBar";
import { UpdateBanner, useAnnounceUpdate } from "./components/UpdateBanner";
import { useAnnouncer } from "./hooks/useAnnouncer";
import { useAuth } from "./hooks/useAuth";
import { useCanWrite } from "./hooks/useConnectivity";
import { useFocusOnChange } from "./hooks/useFocusOnChange";
import { useHeldReports } from "./hooks/useHeldReports";
import { useKrogerChoice } from "./hooks/useKrogerChoice";
import { useMealPlanning } from "./hooks/useMealPlanning";
import { useNavMenu } from "./hooks/useNavMenu";
import { usePageTitle } from "./hooks/usePageTitle";
import { useTodos } from "./hooks/useTodos";
import { isOfflineMessage } from "./lib/api";
import { onReconnect } from "./lib/connectivity";
import { isSignupPath, locationHasInvite, takeInviteTokenFromLocation } from "./lib/inviteToken";
import type { KrogerReturn } from "./lib/krogerReturn";
import { VIEW_LABELS, type CartEntry, type View } from "./lib/views";

type AppProps = {
  /** Captured from the URL fragment before the first render (see main.tsx). */
  inviteToken?: string | null;
  /** The Kroger sign-in this page load came back from, taken from the address the same way. */
  krogerReturn?: KrogerReturn | null;
};

// Screens that load their code when first opened (see LazyScreen). If the
// code can't be fetched, the screen says so and can try again; the app goes on.
const mealPlanningScreen = lazyScreen(() => import("./components/MealPlanningView"));
const preferencesScreen = lazyScreen(() => import("./components/PreferencesView"));
const purchasesScreen = lazyScreen(() => import("./components/PurchaseHistoryView"));
const cartScreen = lazyScreen(() => import("./components/KrogerCartView"));
// Only admins open it. Split out to keep it out of the first load; the worker
// still precaches its chunk on every device, as it does every screen's.
const invitesScreen = lazyScreen(() => import("./components/InvitesPanel"));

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

/** What's on screen, for moving focus when it changes: a view, or the bucket a bucket view shows. */
function pageKey(view: View, bucketId: string | null): string {
  return view === "bucket" ? `bucket:${bucketId}` : view;
}

// No router: the only path besides "/" is the invite signup page.
function AppContent({ inviteToken: initialInviteToken = null, krogerReturn = null }: AppProps) {
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const [inviteToken, setInviteToken] = useState(initialInviteToken);
  const [view, setView] = useState<View>(krogerReturn?.view ?? "priorities");
  // Until the user goes to another view.
  const [openedByReturn, setOpenedByReturn] = useState(krogerReturn !== null);
  const [selectedBucketId, setSelectedBucketId] = useState<string | null>(null);
  const [isComposerOpen, setIsComposerOpen] = useState(false);
  // The task the edit dialog was opened on; null when it's closed. The
  // dialog gets the task as the store has it now (editingTodo, below).
  const [editOpenedOn, setEditOpenedOn] = useState<Todo | null>(null);
  // The last task edited, for putting focus back after the dialog closes.
  const lastEditedId = useRef<string | null>(null);
  // The list "Delete list" asks about; null when nothing is being asked.
  const [deletingBucket, setDeletingBucket] = useState<Bucket | null>(null);
  // The list whose completed tasks "Clear" asks about, and the one being
  // cleared now: the confirmation stays open, saying so, until it's done.
  const [clearingBucket, setClearingBucket] = useState<Bucket | null>(null);
  const [clearRunning, setClearRunning] = useState<Bucket | null>(null);
  // Build Kroger cart was pressed: the cart view builds when it opens (its chunk has the cart's API). Leaving the view
  // before it has taken the build drops it, so opening the cart later only shows it.
  const [cartBuildPending, setCartBuildPending] = useState(false);
  // What the clear says waits until its confirmation has closed, where it can be read.
  const reportAfterClear = useHeldReports(clearingBucket !== null);
  function openEditor(todo: Todo) {
    lastEditedId.current = todo.id;
    setEditOpenedOn(todo);
  }
  const [error, reportError] = useErrorReport();

  useAnnounceUpdate();
  const auth = useAuth(reportError);
  const { session } = auth;
  const isAuthenticated = session.state === "authenticated";
  const serverKroger = session.state === "authenticated" && session.features.kroger;
  // Whether this user turned Kroger off, asked only while the server has it on.
  const krogerChoice = useKrogerChoice(serverKroger ? session.user.id : null, reportError);
  // Off on the server or for the user: no sales, and an item with no store is
  // bought at "your usual store". Until the choice is known it reads as on,
  // as it did before the setting, but Meal planning waits to ask for sales.
  const krogerOn = serverKroger && krogerChoice.optOut !== true;
  const todoStore = useTodos(isAuthenticated, reportError, krogerOn);
  const mealPlanning = useMealPlanning(isAuthenticated, reportError, todoStore.refresh);
  const isAdmin = session.state === "authenticated" && session.user.role === "admin";
  // A task deleted meanwhile keeps the copy it was opened on: the save reports it.
  const editingTodo = editOpenedOn && (todoStore.todos.find((todo) => todo.id === editOpenedOn.id) ?? editOpenedOn);
  // A task in an archived bucket (a flagged one shows on Priorities) can still be edited, and moved out of it.
  const editingBucket = editingTodo?.bucketId ? todoStore.bucketMap.get(editingTodo.bucketId) : undefined;
  const editBuckets =
    editingBucket && editingBucket.archivedAt !== null
      ? [...todoStore.activeBuckets, editingBucket]
      : todoStore.activeBuckets;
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
      krogerChoice.refresh();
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

  // A view left over from an admin session never shows to anyone else, nor the cart once Kroger is off.
  const activeView: View = (view === "invites" && !isAdmin) || (view === "cart" && !krogerOn) ? "priorities" : view;

  const selectedBucketEntry = selectedBucketId
    ? (todoStore.groupedByBucket.find((entry) => entry.bucket.id === selectedBucketId) ?? null)
    : null;

  const headerTitle = activeView === "bucket" ? (selectedBucketEntry?.bucket.name ?? "List") : VIEW_LABELS[activeView];

  const showSignupPage = isSignupPath(pathname) && session.state !== "loading";
  const isAlreadySignedInPage = showSignupPage && session.state === "authenticated";
  const showsShell = !showSignupPage && session.state === "authenticated";

  // A question asked in the shell ends with it: AppContent stays mounted
  // through sign-out, a session that ended, and the signup page, so without
  // this a Delete list or Clear dialog would open again when the shell came
  // back, maybe for someone else. Reset while rendering, so it never paints.
  const shellUserId = showsShell && session.state === "authenticated" ? session.user.id : null;
  const [askedAsUserId, setAskedAsUserId] = useState(shellUserId);
  if (shellUserId !== askedAsUserId) {
    setAskedAsUserId(shellUserId);
    setDeletingBucket(null);
    setClearingBucket(null);
    setClearRunning(null);
    setCartBuildPending(false);
  }

  // Back from Kroger's sign-in: say how it went, once, when the shell first shows (after the session check, which
  // clears the banner). The view it was started from is showing already, and mustn't say it's loading over that.
  const { announce } = useAnnouncer();
  const cameBack = useRef(krogerReturn);
  useEffect(() => {
    const outcome = cameBack.current;
    if (!showsShell || !outcome) return;
    cameBack.current = null;
    (outcome.failed ? reportError : announce)(outcome.message);
  }, [showsShell, announce, reportError]);

  // Before useFocusOnChange: closing the drawer can put focus on the Menu
  // button, and a page change then moves it on to the new title.
  const { isOpen: isNavOpen, open: openNav, close: closeNav, menuButtonRef, drawerRef } = useNavMenu(showsShell);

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
  // bucket form, "Go to Groceries List", "Go to my lists" on the
  // already-signed-in page, the signup form). Not on the first view after the
  // session check or sign-in. A mouse click leaves no ring: script focus after
  // a click isn't :focus-visible, and the title is tabIndex -1 (see styles.css).
  const pageTitleRef = useRef<HTMLHeadingElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  // An edit can take its card to another column, or out of the view (another
  // bucket, no due date), and the Edit button that opened the dialog with it.
  // Focus then goes to the task's Edit button where the card is now, or, if
  // it isn't shown, to the page's title.
  function returnFocusAfterEdit(): HTMLElement | null {
    const id = lastEditedId.current;
    const button = id ? document.querySelector<HTMLElement>(`[data-edit="${CSS.escape(id)}"]`) : null;
    return button ?? pageTitleRef.current;
  }
  const currentPageKey = pageKey(activeView, selectedBucketId);
  useFocusOnChange(showSignupPage ? "signup" : session.state !== "authenticated" ? null : currentPageKey, pageTitleRef);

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

  // The drawer closes with the shell (useNavMenu).
  async function handleSignOut() {
    await auth.signOut();
    setView("priorities");
    setSelectedBucketId(null);
  }

  // Each closes the narrow layout's drawer. Picking the page already showing
  // changes nothing on screen, so focus goes back to the Menu button; another
  // page takes it to its title (useFocusOnChange, on the same key).
  function handleViewChange(nextView: View) {
    closeNav(pageKey(nextView, selectedBucketId) === currentPageKey);
    if (nextView !== "cart") setCartBuildPending(false);
    setOpenedByReturn(false);
    setView(nextView);
  }

  // Build Kroger cart (Phase 7 T6), while Kroger is known to be on for the user: with no store chosen, Preferences.
  const krogerCart: CartEntry | undefined =
    serverKroger && krogerChoice.optOut === false
      ? {
          storeChosen: krogerChoice.storeChosen !== false,
          onPress: () => {
            if (krogerChoice.storeChosen === false) return handleViewChange("preferences");
            setCartBuildPending(true);
            handleViewChange("cart");
          },
        }
      : undefined;

  function handleSelectBucket(bucket: Bucket) {
    closeNav(pageKey("bucket", bucket.id) === currentPageKey);
    setSelectedBucketId(bucket.id);
    setCartBuildPending(false);
    setOpenedByReturn(false);
    setView("bucket");
  }

  function confirmDeleteBucket() {
    const bucket = deletingBucket;
    setDeletingBucket(null);
    if (!bucket) {
      return;
    }
    void todoStore.deleteBucket(bucket);
    if (selectedBucketId === bucket.id) {
      setSelectedBucketId(null);
      setView("priorities");
    }
  }

  async function confirmClearCompleted() {
    const bucket = clearingBucket;
    if (!bucket || clearRunning) {
      return;
    }
    setClearRunning(bucket);
    await todoStore.clearCompleted(bucket, reportAfterClear);
    // Done or failed (the banner says so), the dialog closes. Done, the Clear
    // button went with the tasks, and focus goes to the page title. Unless
    // the session ended meanwhile: then it closed already, and any dialog
    // open now is someone else's.
    const endThisClear = (current: Bucket | null) => (current === bucket ? null : current);
    setClearRunning(endThisClear);
    setClearingBucket(endThisClear);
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
          <BrandLogo className="auth-logo" />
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
              Go to my lists
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (session.state !== "authenticated") {
    return <AuthGate authState={session.state} errorMessage={error?.message ?? null} onSignIn={auth.signIn} />;
  }

  const deletingTaskCount = deletingBucket
    ? (todoStore.groupedByBucket.find((entry) => entry.bucket.id === deletingBucket.id)?.todos.length ?? 0)
    : 0;
  const clearingCount = clearingBucket
    ? (todoStore.groupedByBucket
        .find((entry) => entry.bucket.id === clearingBucket.id)
        ?.todos.filter((todo) => todo.status === "completed").length ?? 0)
    : 0;
  const clearingTasks = `${clearingCount} completed ${clearingCount === 1 ? "task" : "tasks"}`;

  const showHeaderActions = activeView === "priorities" || activeView === "bucket";
  const headerRemainingCount = !showHeaderActions
    ? null
    : activeView === "priorities"
      ? todoStore.flaggedTodos.filter((todo) => todo.status !== "completed").length
      : (selectedBucketEntry?.todos.filter((todo) => todo.status !== "completed").length ?? 0);

  return (
    <div className={isNavOpen ? "app-shell nav-open" : "app-shell"}>
      {/*
       * While the drawer is open, everything but the drawer and its backdrop
       * is inert. Each of the shell's other children takes it itself: a
       * wrapper would break the grid, whose columns are the sidebar and main.
       * App.structure.test.tsx checks every child.
       */}
      <a
        className="skip-link"
        href="#main"
        inert={isNavOpen}
        onClick={(event) => {
          // Focus <main> directly: following the link would add #main to the
          // address bar and a history entry.
          event.preventDefault();
          mainRef.current?.focus();
        }}
      >
        Skip to content
      </a>
      {/* Across the top of the whole shell, so it shows on load. */}
      <OfflineBanner inert={isNavOpen} />
      {/*
       * The narrow layout's Menu button (hidden on wider screens, where the
       * sidebar shows). The bar takes no room: it sits straight above main,
       * and the button overlays the page header's top right corner. The h1
       * is for screen readers only, standing in for the sidebar's logo.
       */}
      <header className="mobile-bar" inert={isNavOpen}>
        <h1 className="sr-only">Chexter</h1>
        <button
          ref={menuButtonRef}
          type="button"
          className="menu-button"
          aria-label="Menu"
          aria-expanded={isNavOpen}
          aria-controls="app-sidebar"
          onClick={openNav}
        >
          <span className="menu-icon" aria-hidden="true" />
        </button>
      </header>
      <Sidebar
        drawerRef={drawerRef}
        view={activeView}
        selectedBucketId={selectedBucketId}
        groupedByBucket={todoStore.groupedByBucket}
        onViewChange={handleViewChange}
        onSelectBucket={handleSelectBucket}
        onCreateBucket={todoStore.createBucket}
        onLogout={handleSignOut}
        userName={session.user.displayName}
        isAdmin={isAdmin}
        krogerCart={krogerCart !== undefined}
        isMenuOpen={isNavOpen}
        onCloseMenu={() => closeNav(true)}
      />
      {isNavOpen ? (
        // A tap beside the drawer closes it. Pointer only, so out of the Tab
        // order and hidden from screen readers: the drawer's Close button and
        // Esc are the keyboard's way.
        <button
          type="button"
          className="menu-backdrop"
          tabIndex={-1}
          aria-hidden="true"
          onClick={() => closeNav(true)}
        />
      ) : null}

      <main ref={mainRef} id="main" className="content-shell" tabIndex={-1} inert={isNavOpen}>
        <UpdateBanner />
        <RepeatSuggestionBar
          offer={todoStore.repeatOffer}
          onAccept={todoStore.acceptRepeatOffer}
          onDismiss={todoStore.dismissRepeatOffer}
          pageTitleRef={pageTitleRef}
        />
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
          bucketId={activeView === "bucket" ? selectedBucketId : null}
          onClose={() => setIsComposerOpen(false)}
          onCreateBucket={todoStore.createBucket}
          onCreateTodo={todoStore.createTodo}
        />
        {/* Its own instance, so editing a task never touches the new task's draft. */}
        <TodoComposer
          isOpen={editingTodo !== null}
          todo={editingTodo}
          buckets={editBuckets}
          onClose={() => setEditOpenedOn(null)}
          returnFocus={returnFocusAfterEdit}
          onCreateBucket={todoStore.createBucket}
          onCreateTodo={todoStore.createTodo}
          onUpdateTodo={todoStore.editTodo}
          itemStores={todoStore.itemStores}
          onSetItemStore={todoStore.setItemStore}
        />

        <ConfirmDialog
          open={deletingBucket !== null}
          title={`Delete the list “${deletingBucket?.name ?? ""}”?`}
          description={
            deletingTaskCount === 0
              ? "This can’t be undone."
              : `${deletingTaskCount === 1 ? "Its one task" : `Its ${deletingTaskCount} tasks`} will be deleted too. This can’t be undone.`
          }
          confirmLabel="Delete list"
          onConfirm={confirmDeleteBucket}
          onCancel={() => setDeletingBucket(null)}
          // Deleting the list takes its page, and the button that opened this, away.
          returnFocus={() => pageTitleRef.current}
        />

        <ConfirmDialog
          open={clearingBucket !== null}
          title={`Clear ${clearingTasks}?`}
          description={
            clearingBucket && isGroceriesBucket(clearingBucket)
              ? `They’re deleted from ${clearingBucket.name}. Purchase history keeps what you bought.`
              : `They’re deleted from ${clearingBucket?.name ?? "the list"}. This can’t be undone.`
          }
          confirmLabel="Clear completed"
          busyLabel={clearRunning ? "Clearing…" : null}
          onConfirm={() => void confirmClearCompleted()}
          onCancel={() => setClearingBucket(null)}
          // Clearing takes the divider, and the Clear button that opened this, away.
          returnFocus={() => pageTitleRef.current}
        />

        {/* Every failure lands here: the data hooks' and the Invites panel's. */}
        <ErrorBanner error={error} />

        {activeView === "priorities" ? (
          <PrioritiesBoard
            flaggedTodos={todoStore.flaggedTodos}
            bucketMap={todoStore.bucketMap}
            onToggleComplete={todoStore.toggleComplete}
            onEditTodo={openEditor}
            onDragStart={todoStore.startDrag}
            onDrop={todoStore.dropOnTodo}
            onMove={todoStore.moveTodo}
            isSaving={todoStore.isSyncing}
            storeOfTodo={todoStore.storeOfTodo}
          />
        ) : null}

        {activeView === "bucket" && !selectedBucketEntry ? (
          <p className="empty-note">This list is no longer available. Pick another from your lists.</p>
        ) : null}

        {activeView === "bucket" && selectedBucketEntry ? (
          // Keyed: another list is another board, with no glide or focus carried over from this one.
          <BucketBoard
            key={selectedBucketEntry.bucket.id}
            bucket={selectedBucketEntry.bucket}
            todos={selectedBucketEntry.todos}
            onToggleComplete={todoStore.toggleComplete}
            onToggleFlag={todoStore.toggleFlag}
            onDeleteTodo={todoStore.deleteTodo}
            onEditTodo={openEditor}
            onDeleteBucket={setDeletingBucket}
            onClearCompleted={setClearingBucket}
            storeOfTodo={todoStore.storeOfTodo}
            krogerCart={isGroceriesBucket(selectedBucketEntry.bucket) ? krogerCart : undefined}
          />
        ) : null}

        {activeView === "due-date" ? (
          <DueDateBoard
            sections={todoStore.dueDateSections}
            bucketMap={todoStore.bucketMap}
            onToggleComplete={todoStore.toggleComplete}
            onEditTodo={openEditor}
            storeOfTodo={todoStore.storeOfTodo}
          />
        ) : null}

        {/* The screen's code loads when first opened; its data loaded at sign-in (useMealPlanning). */}
        {activeView === "meal-planning" ? (
          <ScreenLoader
            screen={mealPlanningScreen}
            loadingText="Loading meal planning…"
            onFailed={(failure) => {
              console.error("The Meal planning screen's code failed to load", failure);
              reportError("The Meal planning screen couldn't load. Check your connection, then try again.");
            }}
          >
            {(MealPlanningView) => (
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
                storeOfKey={todoStore.itemStores.storeOfKey}
                krogerEnabled={serverKroger && krogerChoice.optOut === false}
                krogerCart={
                  todoStore.groupedByBucket.some(
                    (entry) =>
                      isGroceriesBucket(entry.bucket) && entry.todos.some((todo) => todo.status !== "completed"),
                  )
                    ? krogerCart
                    : undefined
                }
                onOpenPreferences={() => handleViewChange("preferences")}
                onTurnOffKroger={serverKroger ? () => krogerChoice.setOptOut(true) : undefined}
                onKrogerTurnedOff={krogerChoice.refresh}
                ideasEnabled={session.features.llm}
              />
            )}
          </ScreenLoader>
        ) : null}

        {activeView === "cart" ? (
          <ScreenLoader
            screen={cartScreen}
            loadingText="Loading your Kroger cart…"
            onFailed={(failure) => {
              console.error("The Kroger cart screen's code failed to load", failure);
              reportError("The Kroger cart screen couldn't load. Check your connection, then try again.");
            }}
          >
            {(KrogerCartView) => (
              <KrogerCartView
                weekOf={mealPlanning.weekOf}
                buildOnOpen={cartBuildPending}
                quietOpen={openedByReturn}
                onBuildTaken={() => setCartBuildPending(false)}
                storeOf={todoStore.itemStores.storeOfKey}
                stores={todoStore.itemStores.stores}
                onItemStoresChanged={() => void todoStore.reloadItemSettings()}
                sendEnabled={session.features.krogerCart}
                onTasksCompleted={() => void todoStore.refresh()}
                onError={reportError}
                onOpenPreferences={() => handleViewChange("preferences")}
                pageTitle={() => pageTitleRef.current}
              />
            )}
          </ScreenLoader>
        ) : null}

        {activeView === "purchases" ? (
          <ScreenLoader
            screen={purchasesScreen}
            loadingText="Loading purchase history…"
            onFailed={(failure) => {
              console.error("The Purchase history screen's code failed to load", failure);
              reportError("The Purchase history screen couldn't load. Check your connection, then try again.");
            }}
          >
            {(PurchaseHistoryView) => (
              <PurchaseHistoryView
                onError={reportError}
                itemStores={todoStore.itemStores}
                onItemSettingsChanged={todoStore.reloadItemSettings}
                receiptPhotos={session.features.receiptPhotos}
                combineSuggestions={session.features.llm}
              />
            )}
          </ScreenLoader>
        ) : null}

        {activeView === "preferences" ? (
          <ScreenLoader
            screen={preferencesScreen}
            loadingText="Loading preferences…"
            onFailed={(failure) => {
              console.error("The Preferences screen's code failed to load", failure);
              reportError("The Preferences screen couldn't load. Check your connection, then try again.");
            }}
          >
            {(PreferencesView) => (
              <PreferencesView
                onError={reportError}
                krogerEnabled={session.features.kroger}
                krogerCartEnabled={session.features.krogerCart}
                llmEnabled={session.features.llm}
                krogerOptOut={krogerChoice.optOut}
                onKrogerOptOutChange={krogerChoice.setOptOut}
                observeKrogerOptOut={krogerChoice.observe}
                onKrogerStoreChange={krogerChoice.refresh}
              />
            )}
          </ScreenLoader>
        ) : null}

        {/* Mounted offline too: the panel says invites need a connection, and keeps its dialog. */}
        {activeView === "invites" ? (
          <ScreenLoader
            screen={invitesScreen}
            loadingText="Loading invites…"
            onFailed={(failure) => {
              console.error("The Invites screen's code failed to load", failure);
              reportError("The Invites screen couldn't load. Check your connection, then try again.");
            }}
          >
            {(InvitesPanel) => <InvitesPanel onError={reportError} />}
          </ScreenLoader>
        ) : null}
      </main>
    </div>
  );
}

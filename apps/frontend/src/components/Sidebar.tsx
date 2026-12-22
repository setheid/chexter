import { useEffect, useRef, useState, type Ref } from "react";

import {
  AlarmIcon,
  CartCheckIcon,
  CartLarge2Icon,
  FlagIcon,
  ForkKnifeIcon,
  LetterOpenedIcon,
  TuningIcon,
} from "@solar-icons/react/linear";
import type { Bucket, Todo } from "@todo-app/shared";

import { useCanWrite } from "../hooks/useConnectivity";
import { useNewBucket } from "../hooks/useNewBucket";
import { focusNearest } from "../lib/focus";
import { VIEW_LABELS, type View } from "../lib/views";
import { BrandLogo } from "./BrandLogo";
import { BucketColorField } from "./BucketColorField";
import { FormField } from "./FormField";
import { InstallAppButton } from "./InstallAppButton";
import { TaskCount } from "./TaskCount";

// Solar's Linear set; styles.css sizes and colors them (.view-nav, .nav-icon).
const VIEW_ICONS: Array<[Exclude<View, "bucket">, typeof FlagIcon]> = [
  ["priorities", FlagIcon],
  ["due-date", AlarmIcon],
  ["meal-planning", ForkKnifeIcon],
  ["cart", CartLarge2Icon],
  ["purchases", CartCheckIcon],
  ["preferences", TuningIcon],
  ["invites", LetterOpenedIcon],
];

type SidebarProps = {
  /** The aside, for useNavMenu, which moves focus into it when the drawer closes past the breakpoint. */
  drawerRef?: Ref<HTMLElement>;
  view: View;
  selectedBucketId: string | null;
  groupedByBucket: Array<{ bucket: Bucket; todos: Todo[] }>;
  onViewChange: (view: View) => void;
  onSelectBucket: (bucket: Bucket) => void;
  onCreateBucket: (name: string, color: string) => Promise<Bucket | null>;
  onLogout: () => Promise<void>;
  userName: string;
  isAdmin: boolean;
  /** The Kroger cart's nav item shows while Kroger is on for the user (Phase 7 T6). */
  krogerCart?: boolean;
  /** The narrow layout's drawer is open (useNavMenu). Its Close button takes focus when it opens. */
  isMenuOpen: boolean;
  /** The drawer's Close button, shown while it's open. */
  onCloseMenu: () => void;
};

export function Sidebar({
  drawerRef,
  view,
  selectedBucketId,
  groupedByBucket,
  onViewChange,
  onSelectBucket,
  onCreateBucket,
  onLogout,
  userName,
  isAdmin,
  krogerCart = false,
  isMenuOpen,
  onCloseMenu,
}: SidebarProps) {
  const [isCreatingBucket, setIsCreatingBucket] = useState(false);
  const {
    name: newBucketName,
    setName: setNewBucketName,
    color: newBucketColor,
    setColor: setNewBucketColor,
    isSaving: isSavingBucket,
    nameRef: bucketNameInputRef,
    error: bucketNameError,
    create: createBucket,
    reset: resetNewBucket,
  } = useNewBucket(onCreateBucket);
  const newBucketButtonRef = useRef<HTMLButtonElement>(null);
  const logoutButtonRef = useRef<HTMLButtonElement>(null);
  const refocusNewBucketButton = useRef(false);
  const closeMenuButtonRef = useRef<HTMLButtonElement>(null);
  // Read-only offline (Phase 3 T6). Log out too: it couldn't end the
  // session on the server, so the app would be signed in again on reconnect.
  const canWrite = useCanWrite();

  // The form and the "+ New list" button replace each other, so focus
  // follows: into the name field on open, and back to the button on Cancel or
  // Esc. Not after a save, which opens the new bucket and so moves focus to
  // its page title (App's useFocusOnChange).
  useEffect(() => {
    if (isCreatingBucket) {
      bucketNameInputRef.current?.focus();
    } else if (refocusNewBucketButton.current) {
      refocusNewBucketButton.current = false;
      newBucketButtonRef.current?.focus();
    }
  }, [isCreatingBucket, bucketNameInputRef]);

  useEffect(() => {
    if (isMenuOpen) {
      closeMenuButtonRef.current?.focus();
    }
  }, [isMenuOpen]);

  function closeBucketForm() {
    setIsCreatingBucket(false);
    resetNewBucket();
  }

  function cancelBucketForm() {
    refocusNewBucketButton.current = true;
    closeBucketForm();
  }

  async function handleCreateBucket(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const created = await createBucket();
    if (created) {
      closeBucketForm();
      onSelectBucket(created);
    }
  }

  return (
    <aside ref={drawerRef} id="app-sidebar" className="sidebar" aria-label="Navigation and lists">
      <div className="brand-row">
        <h1 className="brand">
          <BrandLogo className="brand-logo" />
        </h1>
        {/* Only while the drawer is open, so nothing on a wide screen (where it never opens) can land on it. */}
        {isMenuOpen ? (
          <button
            ref={closeMenuButtonRef}
            type="button"
            className="menu-close-button"
            aria-label="Close menu"
            onClick={onCloseMenu}
          >
            <span aria-hidden="true">✕</span>
          </button>
        ) : null}
      </div>

      <nav className="view-nav" aria-label="Views">
        {VIEW_ICONS.filter(
          ([nextView]) => (nextView !== "invites" || isAdmin) && (nextView !== "cart" || krogerCart),
        ).map(([nextView, ViewIcon]) => (
          <button
            key={nextView}
            type="button"
            className={view === nextView ? "nav-button active" : "nav-button"}
            aria-current={view === nextView ? "page" : undefined}
            onClick={() => onViewChange(nextView)}
          >
            {/* Hidden from screen readers: Solar sets aria-hidden on an icon with no alt. */}
            <ViewIcon className="nav-icon" />
            {VIEW_LABELS[nextView]}
          </button>
        ))}
      </nav>

      <p className="eyebrow">Lists</p>
      <nav className="sidebar-buckets" aria-label="Lists">
        {groupedByBucket.map(({ bucket, todos: bucketTodos }) => {
          const isSelected = view === "bucket" && selectedBucketId === bucket.id;
          return (
            <button
              key={bucket.id}
              type="button"
              className={isSelected ? "sidebar-bucket-row active" : "sidebar-bucket-row"}
              aria-current={isSelected ? "true" : undefined}
              onClick={() => onSelectBucket(bucket)}
            >
              <span className="sidebar-bucket-dot" style={{ backgroundColor: bucket.color }} aria-hidden="true" />
              <span className="sidebar-bucket-name">{bucket.name}</span>{" "}
              <span className="sidebar-bucket-count">
                <TaskCount count={bucketTodos.length} />
              </span>
            </button>
          );
        })}
      </nav>

      {isCreatingBucket ? (
        <form
          className="bucket-create"
          onSubmit={(event) => void handleCreateBucket(event)}
          noValidate
          aria-busy={isSavingBucket || undefined}
          onKeyDown={(event) => {
            // From any of its controls, not only the name. Handled, so the
            // narrow layout's drawer stays open (useNavMenu).
            if (event.key === "Escape") {
              event.preventDefault();
              cancelBucketForm();
            }
          }}
        >
          <FormField
            ref={bucketNameInputRef}
            id="sidebar-bucket-name"
            label="List name"
            fieldClassName="field-stack"
            required
            value={newBucketName}
            error={bucketNameError}
            onChange={(event) => setNewBucketName(event.target.value)}
          />
          <BucketColorField value={newBucketColor} onChange={setNewBucketColor} />
          <div className="bucket-create-actions">
            <button type="button" className="ghost-button" onClick={cancelBucketForm}>
              Cancel
            </button>
            <button type="submit" className="primary-button" disabled={isSavingBucket || !canWrite}>
              {isSavingBucket ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      ) : (
        <button
          ref={newBucketButtonRef}
          type="button"
          className="dashed-add-line sidebar-new-bucket-button"
          disabled={!canWrite}
          onClick={() => setIsCreatingBucket(true)}
        >
          + New list
        </button>
      )}

      <div className="sidebar-account">
        <p className="muted signed-in-as">Signed in as {userName}</p>
        {/* To Log out, or offline, where it's disabled, the nearest control that isn't. */}
        <InstallAppButton
          onFocusLost={(installButton) => {
            if (logoutButtonRef.current) {
              focusNearest(logoutButtonRef.current, installButton);
            }
          }}
        />
        <button
          ref={logoutButtonRef}
          type="button"
          className="ghost-button"
          disabled={!canWrite}
          onClick={() => void onLogout()}
        >
          Log out
        </button>
      </div>
    </aside>
  );
}

import { useEffect, useRef, useState } from "react";

import type { Bucket, Todo } from "@todo-app/shared";

import { useCanWrite } from "../hooks/useConnectivity";
import { useNewBucket } from "../hooks/useNewBucket";
import { focusNearest } from "../lib/focus";
import { VIEW_LABELS, type View } from "../lib/views";
import { BucketColorField } from "./BucketColorField";
import { FormField } from "./FormField";
import { InstallAppButton } from "./InstallAppButton";
import { TaskCount } from "./TaskCount";

const VIEW_ICONS: Array<[Exclude<View, "bucket">, string]> = [
  ["priorities", "⚑"],
  ["due-date", "◷"],
  ["meal-planning", "🍳"],
  ["invites", "✉"],
];

type SidebarProps = {
  view: View;
  selectedBucketId: string | null;
  groupedByBucket: Array<{ bucket: Bucket; todos: Todo[] }>;
  onViewChange: (view: View) => void;
  onSelectBucket: (bucket: Bucket) => void;
  onCreateBucket: (name: string, color: string) => Promise<Bucket | null>;
  onLogout: () => Promise<void>;
  userName: string;
  isAdmin: boolean;
};

export function Sidebar({
  view,
  selectedBucketId,
  groupedByBucket,
  onViewChange,
  onSelectBucket,
  onCreateBucket,
  onLogout,
  userName,
  isAdmin,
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
  // Read-only offline (Phase 3 T6). Log out too: it couldn't end the
  // session on the server, so the app would be signed in again on reconnect.
  const canWrite = useCanWrite();

  // The form and the "+ New bucket" button replace each other, so focus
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
    <aside className="sidebar" aria-label="Navigation and buckets">
      <div className="brand-row">
        <span className="brand-mark" aria-hidden="true">
          ✓
        </span>
        <h1 className="brand-title">My to-dos</h1>
      </div>

      <p className="eyebrow">Views</p>
      <nav className="view-nav" aria-label="Views">
        {VIEW_ICONS.filter(([nextView]) => nextView !== "invites" || isAdmin).map(([nextView, icon]) => (
          <button
            key={nextView}
            type="button"
            className={view === nextView ? "nav-button active" : "nav-button"}
            aria-current={view === nextView ? "page" : undefined}
            onClick={() => onViewChange(nextView)}
          >
            <span aria-hidden="true">{icon}</span>
            {VIEW_LABELS[nextView]}
          </button>
        ))}
      </nav>

      <p className="eyebrow">Buckets</p>
      <nav className="sidebar-buckets" aria-label="Buckets">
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
        >
          <FormField
            ref={bucketNameInputRef}
            id="sidebar-bucket-name"
            label="Bucket name"
            fieldClassName="field-stack"
            required
            value={newBucketName}
            error={bucketNameError}
            onChange={(event) => setNewBucketName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                cancelBucketForm();
              }
            }}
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
          + New bucket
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

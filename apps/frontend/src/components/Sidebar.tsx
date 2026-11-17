import { useEffect, useRef, useState } from "react";

import type { Bucket, Todo } from "@todo-app/shared";

import { DEFAULT_BUCKET_COLOR, PRESET_BUCKET_COLORS } from "../lib/constants";
import { VIEW_LABELS, type View } from "../lib/views";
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
  const [newBucketName, setNewBucketName] = useState("");
  const [newBucketColor, setNewBucketColor] = useState<string>(DEFAULT_BUCKET_COLOR);
  const [isSavingBucket, setIsSavingBucket] = useState(false);
  const bucketNameInputRef = useRef<HTMLInputElement>(null);

  // The form opens on a button press and replaces that button, so focus moves
  // into the name field rather than being lost.
  useEffect(() => {
    if (isCreatingBucket) {
      bucketNameInputRef.current?.focus();
    }
  }, [isCreatingBucket]);

  function closeBucketForm() {
    setIsCreatingBucket(false);
    setNewBucketName("");
    setNewBucketColor(DEFAULT_BUCKET_COLOR);
  }

  async function handleCreateBucket() {
    if (!newBucketName.trim() || isSavingBucket) {
      return;
    }

    setIsSavingBucket(true);
    try {
      const created = await onCreateBucket(newBucketName.trim(), newBucketColor);
      if (created) {
        closeBucketForm();
        onSelectBucket(created);
      }
    } finally {
      setIsSavingBucket(false);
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
        <div className="bucket-create">
          <input
            ref={bucketNameInputRef}
            value={newBucketName}
            onChange={(event) => setNewBucketName(event.target.value)}
            placeholder="Bucket name"
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                void handleCreateBucket();
              } else if (event.key === "Escape") {
                closeBucketForm();
              }
            }}
          />
          <div className="color-row">
            {PRESET_BUCKET_COLORS.map(({ name, hex }) => (
              <button
                key={hex}
                type="button"
                className={newBucketColor === hex ? "color-swatch active" : "color-swatch"}
                style={{ backgroundColor: hex }}
                onClick={() => setNewBucketColor(hex)}
                aria-label={name}
                aria-pressed={newBucketColor === hex}
              />
            ))}
          </div>
          <div className="bucket-create-actions">
            <button type="button" className="ghost-button" onClick={closeBucketForm}>
              Cancel
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={!newBucketName.trim() || isSavingBucket}
              onClick={() => void handleCreateBucket()}
            >
              {isSavingBucket ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="dashed-add-line sidebar-new-bucket-button"
          onClick={() => setIsCreatingBucket(true)}
        >
          + New bucket
        </button>
      )}

      <div className="sidebar-account">
        <p className="muted signed-in-as">Signed in as {userName}</p>
        <button type="button" className="ghost-button" onClick={() => void onLogout()}>
          Log out
        </button>
      </div>
    </aside>
  );
}

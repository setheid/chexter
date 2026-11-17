import { useEffect, useRef, useState } from "react";

import type { Bucket, Todo } from "@todo-app/shared";

import { PRESET_BUCKET_COLORS } from "../lib/constants";
import type { View } from "../lib/views";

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
  const [newBucketColor, setNewBucketColor] = useState(PRESET_BUCKET_COLORS[0]);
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
    setNewBucketColor(PRESET_BUCKET_COLORS[0]);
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
    <aside className="sidebar">
      <div className="brand-row">
        <span className="brand-mark">✓</span>
        <h1 className="brand-title">My to-dos</h1>
      </div>

      <p className="eyebrow">Views</p>
      <nav className="view-nav">
        {[
          ["priorities", "⚑", "Priorities"],
          ["due-date", "◷", "Due date"],
          ["meal-planning", "🍳", "Meal planning"],
          ...(isAdmin ? [["invites", "✉", "Invites"]] : []),
        ].map(([nextView, icon, label]) => (
          <button
            key={nextView}
            type="button"
            className={view === nextView ? "nav-button active" : "nav-button"}
            onClick={() => onViewChange(nextView as View)}
          >
            <span>{icon}</span>
            {label}
          </button>
        ))}
      </nav>

      <p className="eyebrow">Buckets</p>
      <div className="sidebar-buckets">
        {groupedByBucket.map(({ bucket, todos: bucketTodos }) => (
          <button
            key={bucket.id}
            type="button"
            className={
              view === "bucket" && selectedBucketId === bucket.id ? "sidebar-bucket-row active" : "sidebar-bucket-row"
            }
            onClick={() => onSelectBucket(bucket)}
          >
            <span className="sidebar-bucket-dot" style={{ backgroundColor: bucket.color }} />
            <span className="sidebar-bucket-name">{bucket.name}</span>
            <span className="sidebar-bucket-count">{bucketTodos.length}</span>
          </button>
        ))}
      </div>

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
            {PRESET_BUCKET_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                className={newBucketColor === color ? "color-swatch active" : "color-swatch"}
                style={{ backgroundColor: color }}
                onClick={() => setNewBucketColor(color)}
                aria-label={`Select ${color}`}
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

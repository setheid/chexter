import { useEffect, useRef, useState } from "react";

import type { Bucket, CreateTodoRequest, Todo } from "@todo-app/shared";

import { closeOnBackdropClick } from "../lib/backdrop";
import { DEFAULT_BUCKET_COLOR, PRESET_BUCKET_COLORS } from "../lib/constants";

type TodoComposerProps = {
  isOpen: boolean;
  buckets: Bucket[];
  onClose: () => void;
  onCreateBucket: (name: string, color: string) => Promise<Bucket | null>;
  onCreateTodo: (input: CreateTodoRequest) => Promise<Todo | null>;
};

export function TodoComposer({ isOpen, buckets, onClose, onCreateBucket, onCreateTodo }: TodoComposerProps) {
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [selectedBucketId, setSelectedBucketId] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [isBucketBuilderOpen, setIsBucketBuilderOpen] = useState(false);
  const [newBucketName, setNewBucketName] = useState("");
  const [newBucketColor, setNewBucketColor] = useState<string>(DEFAULT_BUCKET_COLOR);
  const [isCreatingBucket, setIsCreatingBucket] = useState(false);
  const titleInputRef = useRef<HTMLInputElement>(null);

  // Each opening starts with the bucket builder closed and empty (the task
  // draft itself is kept). Reset while rendering, not in an effect, so the
  // stale builder never paints.
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      setIsBucketBuilderOpen(false);
      setNewBucketName("");
      setNewBucketColor(DEFAULT_BUCKET_COLOR);
    }
  }

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      titleInputRef.current?.focus();
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    function handleKeydown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
      }
    }

    window.addEventListener("keydown", handleKeydown);
    return () => {
      window.removeEventListener("keydown", handleKeydown);
    };
  }, [isOpen, onClose]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!title.trim()) {
      return;
    }

    const created = await onCreateTodo({
      title: title.trim(),
      notes: notes.trim() || null,
      bucketId: selectedBucketId || null,
      dueDate: dueDate ? new Date(dueDate).toISOString() : null,
    });

    if (!created) {
      return;
    }

    setTitle("");
    setNotes("");
    setSelectedBucketId("");
    setDueDate("");
    onClose();
  }

  async function handleCreateBucketClick() {
    if (!newBucketName.trim() || isCreatingBucket) {
      return;
    }

    setIsCreatingBucket(true);
    try {
      const created = await onCreateBucket(newBucketName.trim(), newBucketColor);
      if (!created) {
        return;
      }

      setSelectedBucketId(created.id);
      setNewBucketName("");
      setNewBucketColor(DEFAULT_BUCKET_COLOR);
      setIsBucketBuilderOpen(false);
    } finally {
      setIsCreatingBucket(false);
    }
  }

  if (!isOpen) {
    return null;
  }

  return (
    <div className="modal-backdrop" role="presentation" {...closeOnBackdropClick(onClose)}>
      <section className="composer-modal card">
        <div className="composer-modal-header">
          <div>
            <p className="eyebrow">New to-do</p>
            <h2>Create a task</h2>
          </div>
          <button type="button" className="modal-close-button" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <form onSubmit={(event) => void handleSubmit(event)} className="composer-modal-form">
          <label className="field-stack">
            <span>Task</span>
            <input
              ref={titleInputRef}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="What needs to happen?"
            />
          </label>

          <label className="field-stack">
            <span>Notes</span>
            <textarea
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder="Add context, ingredients, or reminders"
              rows={4}
            />
          </label>

          <div className="composer-grid composer-grid-modal">
            <label className="field-stack">
              <span>Bucket</span>
              <select value={selectedBucketId} onChange={(event) => setSelectedBucketId(event.target.value)}>
                <option value="">No bucket</option>
                {buckets.map((bucket) => (
                  <option key={bucket.id} value={bucket.id}>
                    {bucket.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="field-stack">
              <span>Due date</span>
              <input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
            </label>
          </div>

          <div className="inline-builder">
            <button
              type="button"
              className="ghost-button inline-builder-toggle"
              onClick={() => setIsBucketBuilderOpen((current) => !current)}
            >
              {isBucketBuilderOpen ? "Hide bucket builder" : "+ Create a new bucket"}
            </button>

            {isBucketBuilderOpen ? (
              <div className="bucket-builder card">
                <label className="field-stack">
                  <span>Bucket name</span>
                  <input
                    value={newBucketName}
                    onChange={(event) => setNewBucketName(event.target.value)}
                    placeholder="Errands"
                  />
                </label>

                <div className="field-stack">
                  <span>Color</span>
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
                </div>

                <button
                  type="button"
                  className="primary-button"
                  onClick={() => void handleCreateBucketClick()}
                  disabled={isCreatingBucket || !newBucketName.trim()}
                >
                  {isCreatingBucket ? "Creating bucket..." : "Save bucket"}
                </button>
              </div>
            ) : null}
          </div>

          <div className="composer-actions">
            <button type="button" className="ghost-button inline-action-button" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary-button" disabled={!title.trim()}>
              Add task
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

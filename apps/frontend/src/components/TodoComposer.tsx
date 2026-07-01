import { useEffect, useState, type RefObject } from "react";

import type { Bucket } from "@todo-app/shared";

type TodoComposerProps = {
  isOpen: boolean;
  title: string;
  notes: string;
  selectedBucketId: string;
  dueDate: string;
  buckets: Bucket[];
  presetColors: string[];
  titleInputRef: RefObject<HTMLInputElement | null>;
  onTitleChange: (value: string) => void;
  onNotesChange: (value: string) => void;
  onSelectedBucketChange: (value: string) => void;
  onDueDateChange: (value: string) => void;
  onClose: () => void;
  onCreateBucket: (name: string, color: string) => Promise<Bucket>;
  onCreateTodo: (event: React.SubmitEvent<HTMLFormElement>) => Promise<void>;
};

export function TodoComposer({
  isOpen,
  title,
  notes,
  selectedBucketId,
  dueDate,
  buckets,
  presetColors,
  titleInputRef,
  onTitleChange,
  onNotesChange,
  onSelectedBucketChange,
  onDueDateChange,
  onClose,
  onCreateBucket,
  onCreateTodo,
}: TodoComposerProps) {
  const [isBucketBuilderOpen, setIsBucketBuilderOpen] = useState(false);
  const [newBucketName, setNewBucketName] = useState("");
  const [newBucketColor, setNewBucketColor] = useState(presetColors[0] ?? "#F97316");
  const [isCreatingBucket, setIsCreatingBucket] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    setIsBucketBuilderOpen(false);
    setNewBucketName("");
    setNewBucketColor(presetColors[0] ?? "#F97316");
  }, [isOpen, presetColors]);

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

  async function handleCreateBucketClick() {
    if (!newBucketName.trim() || isCreatingBucket) {
      return;
    }

    setIsCreatingBucket(true);
    try {
      await onCreateBucket(newBucketName.trim(), newBucketColor);
      setNewBucketName("");
      setNewBucketColor(presetColors[0] ?? "#F97316");
      setIsBucketBuilderOpen(false);
    } finally {
      setIsCreatingBucket(false);
    }
  }

  if (!isOpen) {
    return null;
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section className="composer-modal card" onClick={(event) => event.stopPropagation()}>
        <div className="composer-modal-header">
          <div>
            <p className="eyebrow">New to-do</p>
            <h2>Create a task</h2>
          </div>
          <button type="button" className="modal-close-button" onClick={onClose} aria-label="Close new to-do form">
            ×
          </button>
        </div>

        <form onSubmit={onCreateTodo} className="composer-modal-form">
          <label className="field-stack">
            <span>Task</span>
            <input
              ref={titleInputRef}
              value={title}
              onChange={(event) => onTitleChange(event.target.value)}
              placeholder="What needs to happen?"
            />
          </label>

          <label className="field-stack">
            <span>Notes</span>
            <textarea
              value={notes}
              onChange={(event) => onNotesChange(event.target.value)}
              placeholder="Add context, ingredients, or reminders"
              rows={4}
            />
          </label>

          <div className="composer-grid composer-grid-modal">
            <label className="field-stack">
              <span>Bucket</span>
              <select value={selectedBucketId} onChange={(event) => onSelectedBucketChange(event.target.value)}>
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
              <input type="date" value={dueDate} onChange={(event) => onDueDateChange(event.target.value)} />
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
                  <input value={newBucketName} onChange={(event) => setNewBucketName(event.target.value)} placeholder="Errands" />
                </label>

                <div className="field-stack">
                  <span>Color</span>
                  <div className="color-row">
                    {presetColors.map((color) => (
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

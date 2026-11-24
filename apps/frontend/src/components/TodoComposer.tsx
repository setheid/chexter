import { useEffect, useRef, useState } from "react";

import { dayToIso, type Bucket, type CreateTodoRequest, type Todo } from "@todo-app/shared";

import { useCanWrite } from "../hooks/useConnectivity";
import { useFormErrors } from "../hooks/useFormErrors";
import { useNewBucket } from "../hooks/useNewBucket";
import { BucketColorField } from "./BucketColorField";
import { Dialog } from "./Dialog";
import { FormField, SelectField, TextAreaField } from "./FormField";

type TodoComposerProps = {
  isOpen: boolean;
  buckets: Bucket[];
  onClose: () => void;
  onCreateBucket: (name: string, color: string) => Promise<Bucket | null>;
  onCreateTodo: (input: CreateTodoRequest) => Promise<Todo | null>;
};

const TASK_FOCUS_ORDER = ["title"] as const;

export function TodoComposer({ isOpen, buckets, onClose, onCreateBucket, onCreateTodo }: TodoComposerProps) {
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [selectedBucketId, setSelectedBucketId] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isBucketBuilderOpen, setIsBucketBuilderOpen] = useState(false);
  const {
    name: newBucketName,
    setName: setNewBucketName,
    color: newBucketColor,
    setColor: setNewBucketColor,
    isSaving: isSavingBucket,
    nameRef: bucketNameRef,
    error: bucketNameError,
    create: createBucket,
    reset: resetNewBucket,
    clearErrors: clearBucketErrors,
  } = useNewBucket(onCreateBucket);

  const titleRef = useRef<HTMLInputElement>(null);
  const bucketSelectRef = useRef<HTMLSelectElement>(null);
  const focusBucketSelect = useRef(false);
  const taskErrors = useFormErrors(TASK_FOCUS_ORDER, { title: titleRef });
  // Offline (Phase 3 T6) the saves are off, but the dialog stays open with its draft.
  const canWrite = useCanWrite();
  // Bumped on every open and close, so a create still running from an earlier
  // opening can tell that it no longer owns the dialog.
  const session = useRef(0);
  useEffect(() => {
    session.current += 1;
  }, [isOpen]);

  // Each opening starts with the bucket builder closed and empty, no errors
  // showing and no save pending (the task draft itself is kept). Reset while
  // rendering, not in an effect, so the stale state never paints.
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      setIsSubmitting(false);
      setIsBucketBuilderOpen(false);
      resetNewBucket();
      taskErrors.clearErrors();
    }
  }

  // A created bucket closes the builder, and the control that had focus goes
  // with it. Focus the Bucket select instead, which now shows the new bucket.
  // Any change of the builder uses up the request, so one left over from a
  // create that finished with the builder already hidden can't fire later.
  useEffect(() => {
    const shouldFocus = focusBucketSelect.current;
    focusBucketSelect.current = false;
    if (shouldFocus && !isBucketBuilderOpen) {
      bucketSelectRef.current?.focus();
    }
  }, [isBucketBuilderOpen]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }
    if (!title.trim()) {
      taskErrors.showErrors({ title: "Enter a task" });
      return;
    }

    taskErrors.clearErrors();
    setIsSubmitting(true);
    const sent = { title, notes, selectedBucketId, dueDate };
    const startedIn = session.current;
    let created: Todo | null;
    try {
      created = await onCreateTodo({
        title: title.trim(),
        notes: notes.trim() || null,
        bucketId: selectedBucketId || null,
        dueDate: dueDate ? dayToIso(dueDate) : null,
      });
    } finally {
      // A reopened composer has already reset this for its own opening.
      if (session.current === startedIn) {
        setIsSubmitting(false);
      }
    }

    if (!created) {
      return;
    }

    if (session.current === startedIn) {
      setTitle("");
      setNotes("");
      setSelectedBucketId("");
      setDueDate("");
      onClose();
      return;
    }

    // Closed, and maybe reopened, while the create ran: leave the dialog as
    // it is, and clear only the fields still holding what was sent, so the
    // task isn't sent twice and edits made since are kept.
    setTitle((current) => (current === sent.title ? "" : current));
    setNotes((current) => (current === sent.notes ? "" : current));
    setSelectedBucketId((current) => (current === sent.selectedBucketId ? "" : current));
    setDueDate((current) => (current === sent.dueDate ? "" : current));
  }

  async function handleCreateBucket() {
    // Enter in the name field calls this too, past the disabled Save bucket.
    if (!canWrite) {
      return;
    }
    const created = await createBucket();
    if (!created) {
      return;
    }

    focusBucketSelect.current = true;
    setSelectedBucketId(created.id);
    setIsBucketBuilderOpen(false);
  }

  return (
    <Dialog open={isOpen} onClose={onClose} eyebrow="New to-do" title="Create a task">
      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="composer-modal-form"
        noValidate
        aria-busy={isSubmitting || undefined}
      >
        <FormField
          ref={titleRef}
          id="composer-title"
          label="Task"
          fieldClassName="field-stack"
          required
          data-autofocus
          value={title}
          error={taskErrors.errors.title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="What needs to happen?"
        />

        <TextAreaField
          id="composer-notes"
          label="Notes"
          fieldClassName="field-stack"
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          placeholder="Add context, ingredients, or reminders"
          rows={4}
        />

        <div className="composer-grid composer-grid-modal">
          <SelectField
            ref={bucketSelectRef}
            id="composer-bucket"
            label="Bucket"
            fieldClassName="field-stack"
            value={selectedBucketId}
            onChange={(event) => setSelectedBucketId(event.target.value)}
          >
            <option value="">No bucket</option>
            {buckets.map((bucket) => (
              <option key={bucket.id} value={bucket.id}>
                {bucket.name}
              </option>
            ))}
          </SelectField>

          <FormField
            id="composer-due-date"
            label="Due date"
            fieldClassName="field-stack"
            type="date"
            value={dueDate}
            onChange={(event) => setDueDate(event.target.value)}
          />
        </div>

        <div className="inline-builder">
          <button
            type="button"
            className="ghost-button inline-builder-toggle"
            aria-expanded={isBucketBuilderOpen}
            onClick={() => {
              clearBucketErrors();
              setIsBucketBuilderOpen((current) => !current);
            }}
          >
            {isBucketBuilderOpen ? "Hide bucket builder" : "+ Create a new bucket"}
          </button>

          {/* Not a <form>: forms can't nest. Enter in its name field creates the bucket, not the task. */}
          {isBucketBuilderOpen ? (
            <div className="bucket-builder card" aria-busy={isSavingBucket || undefined}>
              <FormField
                ref={bucketNameRef}
                id="composer-bucket-name"
                label="Bucket name"
                fieldClassName="field-stack"
                required
                value={newBucketName}
                error={bucketNameError}
                onChange={(event) => setNewBucketName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void handleCreateBucket();
                  }
                }}
                placeholder="Errands"
              />

              <BucketColorField value={newBucketColor} onChange={setNewBucketColor} />

              <button
                type="button"
                className="primary-button"
                onClick={() => void handleCreateBucket()}
                disabled={isSavingBucket || !canWrite}
              >
                {isSavingBucket ? "Creating bucket…" : "Save bucket"}
              </button>
            </div>
          ) : null}
        </div>

        <div className="composer-actions">
          <button type="button" className="ghost-button inline-action-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary-button" disabled={isSubmitting || !canWrite}>
            {isSubmitting ? "Adding task…" : "Add task"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

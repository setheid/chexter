import { useEffect, useRef, useState } from "react";

import {
  dayToIso,
  dueDay,
  isGroceriesBucket,
  localDay,
  sameRecurrenceRule,
  type Bucket,
  type CreateTodoRequest,
  type DueDateScope,
  type RecurrenceFreq,
  type RecurrenceRule,
  savedStore,
  type Todo,
  type UpdateTodoRequest,
} from "@todo-app/shared";
import { STORE_NAME_MAX_LENGTH } from "@todo-app/shared/item-settings";

import { useCanWrite } from "../hooks/useConnectivity";
import { useFormErrors } from "../hooks/useFormErrors";
import { useNewBucket } from "../hooks/useNewBucket";
import { type ItemStores } from "../lib/itemStores";
import { draftOf, ruleOf, WEEK, WEEKDAY_NAMES, withChoice, type RepeatChoice, type RepeatDraft } from "../lib/repeat";
import { BucketColorField } from "./BucketColorField";
import { Dialog } from "./Dialog";
import { FormField, SelectField, TextAreaField } from "./FormField";

type TodoComposerProps = {
  isOpen: boolean;
  /** The buckets to choose from. An archived one (an edited task's own) is labeled so. */
  buckets: Bucket[];
  /**
   * The task to edit, as it is now: each opening fills the form in from it,
   * and a change to it while open (a save from an earlier opening landing, a
   * refresh) carries into the fields the user hasn't changed. Absent or null,
   * the composer creates a task.
   */
  todo?: Todo | null;
  onClose: () => void;
  /** Where focus goes on close if the control that opened the dialog is gone (see Dialog). */
  returnFocus?: () => HTMLElement | null;
  onCreateBucket: (name: string, color: string) => Promise<Bucket | null>;
  onCreateTodo: (input: CreateTodoRequest) => Promise<Todo | null>;
  /** Saves an edit: only the fields that changed. */
  onUpdateTodo?: (todo: Todo, changes: UpdateTodoRequest) => Promise<Todo | null>;
  /** Where items are bought, for a Groceries task's "Where you buy it" (Phase 4 T13). Edit only. */
  itemStores?: ItemStores;
  /** Saves where the item `name` names is bought (null: Kroger): the item's setting, not the task's. False if it failed. */
  onSetItemStore?: (name: string, store: string | null) => Promise<boolean>;
};

const TASK_FOCUS_ORDER = ["title", "dueDate", "interval"] as const;
const NO_REPEAT = draftOf(null);
const SCOPES: Array<[DueDateScope, string]> = [
  ["this", "Change only this one"],
  ["series", "Change this and later ones"],
];

/** A stored due date's day, or "". */
const dayOf = (dueDate: string | null) => (dueDate ? dueDay(dueDate) : "");

type Draft = { title: string; notes: string | null; bucketId: string | null; dueDay: string };

/** Whether a due date move on `todo` asks which occurrences it moves: only a live occurrence moves the series. */
const movesSeries = (todo: Todo) => todo.status === "active";

/**
 * What an edit changes on `todo`. A changed rule starts the series again from
 * the due day; with the rule kept, a moved due date says which occurrences it
 * moves (`scope`): only this one, for a completed occurrence. The text fields
 * are compared trimmed, as they are sent.
 */
function changesTo(todo: Todo, draft: Draft, rule: RecurrenceRule | null, scope: DueDateScope): UpdateTodoRequest {
  const changes: UpdateTodoRequest = {};
  if (draft.title !== todo.title.trim()) changes.title = draft.title;
  if (draft.notes !== (todo.notes?.trim() || null)) changes.notes = draft.notes;
  if (draft.bucketId !== todo.bucketId) changes.bucketId = draft.bucketId;
  if (draft.dueDay !== dayOf(todo.dueDate)) changes.dueDate = draft.dueDay ? dayToIso(draft.dueDay) : null;
  if (!sameRecurrenceRule(rule, todo.recurrence)) {
    changes.recurrence = rule;
  } else if (rule && changes.dueDate !== undefined) {
    changes.dueDateScope = movesSeries(todo) ? scope : "this";
  }
  return changes;
}

export function TodoComposer({
  isOpen,
  buckets,
  todo,
  onClose,
  onCreateBucket,
  onCreateTodo,
  onUpdateTodo,
  itemStores,
  onSetItemStore,
  returnFocus,
}: TodoComposerProps) {
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [selectedBucketId, setSelectedBucketId] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [repeat, setRepeat] = useState<RepeatDraft>(NO_REPEAT);
  // Choosing a repeat with no due date set it to today; the Repeat field says so.
  const [dueSetToToday, setDueSetToToday] = useState(false);
  const [scope, setScope] = useState<DueDateScope>("this");
  const [store, setStore] = useState("");
  // Where the saved task's item is bought, as the store field was last filled
  // in with it: the field is saved only if the user changed it from this.
  const [storeBase, setStoreBase] = useState("");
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
  const dueDateRef = useRef<HTMLInputElement>(null);
  const intervalRef = useRef<HTMLInputElement>(null);
  const bucketSelectRef = useRef<HTMLSelectElement>(null);
  const focusBucketSelect = useRef(false);
  const taskErrors = useFormErrors(TASK_FOCUS_ORDER, { title: titleRef, dueDate: dueDateRef, interval: intervalRef });
  // Offline (Phase 3 T6) the saves are off, but the dialog stays open with its draft.
  const canWrite = useCanWrite();
  // Bumped on every open and close, so a save still running from an earlier
  // opening can tell that it no longer owns the dialog.
  const session = useRef(0);
  useEffect(() => {
    session.current += 1;
  }, [isOpen]);

  // Each opening starts with the bucket builder closed and empty, no errors
  // showing and no save pending. A new task's draft is kept; an edit starts
  // from the task as it is. Reset while rendering, not in an effect, so the
  // stale state never paints. Starts closed, so one mounted open is set up
  // like any other opening.
  const [wasOpen, setWasOpen] = useState(false);
  // The task as the fields were last filled in from it.
  const [base, setBase] = useState<Todo | null>(null);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      setIsSubmitting(false);
      setIsBucketBuilderOpen(false);
      resetNewBucket();
      taskErrors.clearErrors();
      setDueSetToToday(false);
      setScope("this");
      if (todo) {
        setTitle(todo.title);
        setNotes(todo.notes ?? "");
        setSelectedBucketId(todo.bucketId ?? "");
        setDueDate(dayOf(todo.dueDate));
        setRepeat(draftOf(todo.recurrence));
      }
      const itemStore = (todo && itemStores?.storeOf(todo.title)) ?? "";
      setStore(itemStore);
      setStoreBase(itemStore);
      setBase(todo ?? null);
    }
  } else if (isOpen && todo) {
    if (base && todo !== base) {
      // The task changed while open. A field still as it was filled in follows
      // the task; one the user changed keeps their change. The save then
      // compares against the task as it is now.
      setBase(todo);
      if (title === base.title) setTitle(todo.title);
      if (notes === (base.notes ?? "")) setNotes(todo.notes ?? "");
      if (selectedBucketId === (base.bucketId ?? "")) setSelectedBucketId(todo.bucketId ?? "");
      if (dueDate === dayOf(base.dueDate) && !dueSetToToday) setDueDate(dayOf(todo.dueDate));
      const shown = ruleOf(repeat);
      if (
        !sameRecurrenceRule(base.recurrence, todo.recurrence) &&
        shown !== undefined &&
        sameRecurrenceRule(shown, base.recurrence)
      ) {
        setRepeat(draftOf(todo.recurrence));
      }
    }
    // Likewise the store, when the item's settings or the task's title change
    // while open: an untouched field follows where the saved task's item is
    // bought now.
    const itemStore = itemStores?.storeOf(todo.title) ?? "";
    if (itemStore !== storeBase) {
      setStoreBase(itemStore);
      if (store === storeBase) setStore(itemStore);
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

  const rule = ruleOf(repeat);
  // Where you buy it: an edited task in the Groceries bucket, as the form has it.
  const asksStore = Boolean(
    todo && onSetItemStore && buckets.some((bucket) => bucket.id === selectedBucketId && isGroceriesBucket(bucket)),
  );
  // Moving a repeating task's due date asks which occurrences move. A new
  // rule starts the series again from the due date, so it doesn't ask then.
  // A completed occurrence's move is only its own, so it doesn't ask then either.
  const asksScope = Boolean(
    todo?.recurrence &&
    movesSeries(todo) &&
    rule &&
    sameRecurrenceRule(rule, todo.recurrence) &&
    dueDate !== dayOf(todo.dueDate),
  );

  function chooseRepeat(choice: RepeatChoice) {
    setRepeat((current) => withChoice(current, choice));
    if (choice && !dueDate) {
      setDueDate(localDay());
      setDueSetToToday(true);
    } else if (!choice && dueSetToToday) {
      // The date was only there for the repeat: back to none.
      setDueDate("");
      setDueSetToToday(false);
    }
  }

  function toggleDay(day: (typeof WEEK)[number]) {
    setRepeat((current) => ({
      ...current,
      days: current.days.includes(day) ? current.days.filter((other) => other !== day) : [...current.days, day],
    }));
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }
    const errors = {
      title: title.trim() ? undefined : "Enter a task",
      dueDate: rule && !dueDate ? "A repeating task needs a due date" : undefined,
      interval: rule === undefined ? "Enter a whole number from 1 to 99" : undefined,
    };
    // Any error stops the save. (`rule === undefined` always has one, as `interval`; it is named only so the type narrows.)
    if (Object.values(errors).some(Boolean) || rule === undefined) {
      taskErrors.showErrors(errors);
      return;
    }

    const draft: Draft = {
      title: title.trim(),
      notes: notes.trim() || null,
      bucketId: selectedBucketId || null,
      dueDay: dueDate,
    };
    const changes = todo && changesTo(todo, draft, rule, scope);
    // A store the user changed is saved for the item the title names once
    // saved, unless that item is bought there already. An untouched field
    // saves nothing, even if the title now names another item. Empty, or
    // Kroger by any name, is Kroger.
    const nextStore = savedStore(store);
    const storeChanged =
      asksStore && nextStore !== savedStore(storeBase) && nextStore !== (itemStores?.storeOf(draft.title) ?? null);
    const changesTask = changes && Object.keys(changes).length > 0;
    if (changes && !changesTask && !storeChanged) {
      onClose();
      return;
    }

    taskErrors.clearErrors();
    setIsSubmitting(true);
    const sent = { title, notes, selectedBucketId, dueDate, repeat };
    const startedIn = session.current;
    let saved: Todo | null;
    try {
      saved =
        todo && changes
          ? changesTask
            ? ((await onUpdateTodo?.(todo, changes)) ?? null)
            : todo
          : await onCreateTodo({
              title: draft.title,
              notes: draft.notes,
              bucketId: draft.bucketId,
              dueDate: dueDate ? dayToIso(dueDate) : null,
              recurrence: rule,
            });
      // After the task, so a failed task save leaves the store unsaved too.
      if (saved && storeChanged && !(await onSetItemStore?.(draft.title, nextStore))) {
        saved = null;
      }
    } finally {
      // A reopened composer has already reset this for its own opening.
      if (session.current === startedIn) {
        setIsSubmitting(false);
      }
    }

    if (!saved) {
      return;
    }
    if (todo) {
      if (session.current === startedIn) onClose();
      return;
    }

    if (session.current === startedIn) {
      setTitle("");
      setNotes("");
      setSelectedBucketId("");
      setDueDate("");
      setRepeat(NO_REPEAT);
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
    setRepeat((current) => (current === sent.repeat ? NO_REPEAT : current));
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

  const savingLabel = todo ? "Saving…" : "Adding task…";
  return (
    <Dialog
      open={isOpen}
      onClose={onClose}
      returnFocus={returnFocus}
      eyebrow={todo ? "Edit to-do" : "New to-do"}
      title={todo ? "Edit task" : "Create a task"}
    >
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
                {bucket.archivedAt === null ? bucket.name : `${bucket.name} (archived)`}
              </option>
            ))}
          </SelectField>

          <FormField
            ref={dueDateRef}
            id="composer-due-date"
            label="Due date"
            fieldClassName="field-stack"
            type="date"
            value={dueDate}
            error={taskErrors.errors.dueDate}
            onChange={(event) => {
              setDueDate(event.target.value);
              setDueSetToToday(false);
            }}
          />
        </div>

        {asksStore ? (
          <>
            <FormField
              id="composer-store"
              label="Where you buy it"
              fieldClassName="field-stack"
              list="composer-stores"
              maxLength={STORE_NAME_MAX_LENGTH}
              autoComplete="off"
              value={store}
              hint="Leave empty for Kroger. Applies to this item from now on, in every week's list."
              onChange={(event) => setStore(event.target.value)}
            />
            <datalist id="composer-stores">
              {itemStores?.stores.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </>
        ) : null}

        <SelectField
          id="composer-repeat"
          label="Repeat"
          fieldClassName="field-stack"
          value={repeat.choice}
          hint={dueSetToToday ? "Due date set to today: a repeating task needs one." : undefined}
          onChange={(event) => chooseRepeat(event.target.value as RepeatChoice)}
        >
          <option value="">Doesn&apos;t repeat</option>
          <option value="daily">Daily</option>
          <option value="weekly">Weekly</option>
          <option value="biweekly">Every 2 weeks</option>
          <option value="monthly">Monthly</option>
          <option value="custom">Custom</option>
        </SelectField>

        {repeat.choice === "custom" ? (
          <div className="composer-grid composer-grid-modal">
            <FormField
              ref={intervalRef}
              id="composer-interval"
              label="Every"
              fieldClassName="field-stack"
              type="number"
              inputMode="numeric"
              min={1}
              max={99}
              value={repeat.interval}
              error={taskErrors.errors.interval}
              onChange={(event) => setRepeat({ ...repeat, interval: event.target.value })}
            />
            <SelectField
              id="composer-unit"
              label="Unit"
              fieldClassName="field-stack"
              value={repeat.unit}
              onChange={(event) => setRepeat({ ...repeat, unit: event.target.value as RecurrenceFreq })}
            >
              <option value="daily">Days</option>
              <option value="weekly">Weeks</option>
              <option value="monthly">Months</option>
            </SelectField>
          </div>
        ) : null}

        {repeat.choice === "custom" && repeat.unit === "weekly" ? (
          <fieldset className="choice-fieldset">
            <legend>On these days</legend>
            <div className="choice-row">
              {WEEK.map((day) => (
                <label key={day}>
                  <input
                    type="checkbox"
                    className="check-box"
                    checked={repeat.days.includes(day)}
                    onChange={() => toggleDay(day)}
                  />
                  {WEEKDAY_NAMES[day]}
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}

        {asksScope ? (
          <fieldset className="choice-fieldset">
            <legend>This task repeats</legend>
            <div className="choice-row">
              {SCOPES.map(([value, label]) => (
                <label key={value}>
                  <input
                    type="radio"
                    name="composer-scope"
                    checked={scope === value}
                    onChange={() => setScope(value)}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}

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
            {isSubmitting ? savingLabel : todo ? "Save changes" : "Add task"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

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
import { emptyStoreHint, type ItemStores } from "../lib/itemStores";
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
  /**
   * The bucket whose page the composer was opened from, when it creates a
   * task. The task goes there unless the user picks another, and the
   * composer starts with only the Title field, the rest behind "More options".
   */
  bucketId?: string | null;
  onClose: () => void;
  /** Where focus goes on close if the control that opened the dialog is gone (see Dialog). */
  returnFocus?: () => HTMLElement | null;
  onCreateBucket: (name: string, color: string) => Promise<Bucket | null>;
  onCreateTodo: (input: CreateTodoRequest) => Promise<Todo | null>;
  /** Saves an edit: only the fields that changed. */
  onUpdateTodo?: (todo: Todo, changes: UpdateTodoRequest) => Promise<Todo | null>;
  /** Where items are bought, for a Groceries task's "Where you buy it" (Phase 4 T13). Edit only. */
  itemStores?: ItemStores;
  /** Saves where the item `name` names is bought (null: the usual store): the item's setting, not the task's. False if it failed. */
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
  bucketId,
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
  // The List field as the user set it; null until they do, and the field
  // then shows the bucket of the page it was opened from, or No bucket.
  const [selectedBucketId, setSelectedBucketId] = useState<string | null>(null);
  // While a new task opened from a bucket's page shows only Title: that
  // bucket, as it was last seen in `buckets`, so the Title field can still
  // name it if it goes. Null once every field shows.
  const [quickBucket, setQuickBucket] = useState<Bucket | null>(null);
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
  const notesRef = useRef<HTMLTextAreaElement>(null);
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

  // A new task opened from a bucket's page goes in that bucket, if it can
  // still be chosen.
  const pageBucket = todo ? undefined : buckets.find((bucket) => bucket.id === bucketId);
  // Only Title showing, the task goes where the field says: the quick
  // bucket as it is now (renamed, maybe), or no bucket once it's gone
  // (deleted or archived elsewhere). Otherwise it goes where the List field
  // says. That's the user's choice while it can still be chosen; a kept
  // draft's choice of a bucket since deleted or archived is no choice. Without
  // one, it's the edited task's own bucket, or the page's.
  const quickTarget = quickBucket ? buckets.find((bucket) => bucket.id === quickBucket.id) : undefined;
  const canChoose = (id: string | null): id is string => id === "" || buckets.some((bucket) => bucket.id === id);
  const bucketChoice = quickBucket
    ? (quickTarget?.id ?? "")
    : canChoose(selectedBucketId)
      ? selectedBucketId
      : todo
        ? (todo.bucketId ?? "")
        : (pageBucket?.id ?? "");
  // An edited task's own bucket that `buckets` doesn't have (gone elsewhere
  // while open, say) still gets an option, so the List field shows where the
  // task is, and choosing "Not on a list" is a change it hears.
  const missingOwnBucketId =
    todo?.bucketId && !buckets.some((bucket) => bucket.id === todo.bucketId) ? todo.bucketId : null;

  // Each opening starts with the bucket builder closed and empty, no errors
  // showing and no save pending. A new task's draft is kept, except that one
  // opened from a bucket's page goes in that bucket, and shows every field
  // only if the draft has something in one besides Title. Which it shows is
  // settled here, for the whole opening: a bucket that comes or goes while
  // open doesn't change the layout under the user. An edit starts from the
  // task as it is. Reset while rendering, not in an effect, so the stale
  // state never paints. Starts closed, so one mounted open is set up like any
  // other opening.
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
      } else if (pageBucket) {
        setSelectedBucketId(null);
      }
      const draftHasMore = Boolean(notes.trim() || dueDate || repeat.choice);
      setQuickBucket(pageBucket && !draftHasMore ? pageBucket : null);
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
  } else if (isOpen && quickTarget && quickTarget !== quickBucket) {
    // The quick bucket changed while open (renamed, maybe): keep it as it is
    // now, so if it goes, the Title field names it as the user last saw it.
    setQuickBucket(quickTarget);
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
    todo && onSetItemStore && buckets.some((bucket) => bucket.id === bucketChoice && isGroceriesBucket(bucket)),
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
      title: title.trim() ? undefined : "Enter a title",
      dueDate: rule && !dueDate ? "Something that repeats needs a due date" : undefined,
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
      bucketId: bucketChoice || null,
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
      setSelectedBucketId(null);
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
    setSelectedBucketId((current) => (current === sent.selectedBucketId ? null : current));
    setDueDate((current) => (current === sent.dueDate ? "" : current));
    setRepeat((current) => (current === sent.repeat ? NO_REPEAT : current));
  }

  async function handleCreateBucket() {
    // Enter in the name field calls this too, past the disabled Save bucket.
    if (!canWrite) {
      return;
    }
    const startedIn = session.current;
    const created = await createBucket();
    // Closed, and maybe reopened, while it ran: the bucket is made, but the
    // List field is no longer the one it was made for, so leave it be.
    if (!created || session.current !== startedIn) {
      return;
    }

    focusBucketSelect.current = true;
    setSelectedBucketId(created.id);
    setIsBucketBuilderOpen(false);
  }

  // The More options button goes with the press, so focus moves on to the first field it showed.
  function showMoreOptions() {
    flushSync(() => setQuickBucket(null));
    notesRef.current?.focus();
  }

  // The list the form has it on, named by the dialog: in a new one's title
  // ("Add to Errands"), and above an edit's. With only the Title field
  // showing, the dialog's title is all that says where it goes, so if that
  // list goes while open, the field says so too.
  const list = quickBucket ? quickTarget : buckets.find((bucket) => bucket.id === bucketChoice);
  const listGoneHint =
    quickBucket && !quickTarget ? `${quickBucket.name} was removed: this won't be on a list.` : undefined;

  const savingLabel = todo ? "Saving…" : "Adding…";
  return (
    <Dialog
      open={isOpen}
      onClose={onClose}
      returnFocus={returnFocus}
      eyebrow={todo ? list?.name : undefined}
      title={todo ? "Edit" : list ? `Add to ${list.name}` : "Add something"}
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
          label="Title"
          fieldClassName="field-stack"
          required
          data-autofocus
          value={title}
          error={taskErrors.errors.title}
          hint={listGoneHint}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="What's needed?"
        />

        {quickBucket ? (
          <button type="button" className="ghost-button inline-builder-toggle" onClick={showMoreOptions}>
            + More options
          </button>
        ) : (
          <>
            <TextAreaField
              ref={notesRef}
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
                label="List"
                fieldClassName="field-stack"
                value={bucketChoice}
                onChange={(event) => setSelectedBucketId(event.target.value)}
              >
                <option value="">Not on a list</option>
                {missingOwnBucketId ? <option value={missingOwnBucketId}>Its current list</option> : null}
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
                  hint={`${emptyStoreHint(itemStores?.kroger ?? true)} Applies to this item from now on, in every week's list.`}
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
              hint={dueSetToToday ? "Due date set to today: something that repeats needs one." : undefined}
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
                <legend>This repeats</legend>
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
                {isBucketBuilderOpen ? "Hide new list" : "+ New list"}
              </button>

              {/* Not a <form>: forms can't nest. Enter in its name field creates the bucket, not the task. */}
              {isBucketBuilderOpen ? (
                <div className="bucket-builder card" aria-busy={isSavingBucket || undefined}>
                  <FormField
                    ref={bucketNameRef}
                    id="composer-bucket-name"
                    label="List name"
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
                    {isSavingBucket ? "Creating list…" : "Save list"}
                  </button>
                </div>
              ) : null}
            </div>
          </>
        )}

        <div className="composer-actions">
          <button type="button" className="ghost-button inline-action-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary-button" disabled={isSubmitting || !canWrite}>
            {isSubmitting ? savingLabel : todo ? "Save changes" : "Add"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

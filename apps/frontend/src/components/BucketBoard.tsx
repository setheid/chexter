import { useLayoutEffect, useRef } from "react";

import type { Bucket, Todo } from "@todo-app/shared";

import { useCanWrite } from "../hooks/useConnectivity";
import { useReorderAnimation } from "../hooks/useReorderAnimation";
import { bucketPillStyle } from "../lib/bucketColor";
import { formatDueLabel } from "../lib/format";
import { splitForList } from "../lib/listOrder";
import type { CartEntry } from "../lib/views";
import { TaskCount } from "./TaskCount";
import { EditButton, RepeatBadge, StoreLabel } from "./TodoCardParts";

type BucketBoardProps = {
  bucket: Bucket;
  todos: Todo[];
  /** Resolves to whether the task's status changed. */
  onToggleComplete: (todo: Todo) => Promise<boolean>;
  onToggleFlag: (todo: Todo) => Promise<void>;
  onDeleteTodo: (todo: Todo) => Promise<void>;
  onEditTodo: (todo: Todo) => void;
  onDeleteBucket: (bucket: Bucket) => void;
  /** "Clear" on the Completed divider: asks before clearing (App's confirmation). */
  onClearCompleted: (bucket: Bucket) => void;
  /** Where a Groceries task's item is bought, for its store label (Phase 4 T13), or null for none. */
  storeOfTodo?: (todo: Todo) => string | null;
  /** Build Kroger cart, on the Groceries list while Kroger is on for the user. */
  krogerCart?: CartEntry;
};

/** The box last pressed, where its card was among the cards, and its status then. */
type Pressed = { id: string; index: number; status: Todo["status"] };

/**
 * One list. What's left comes first; completed tasks sink below a
 * "Completed (n)" divider that holds Clear, the latest done first
 * (splitForList), and a card that moves glides to its new place
 * (useReorderAnimation).
 */
export function BucketBoard({
  bucket,
  todos,
  onToggleComplete,
  onToggleFlag,
  onDeleteTodo,
  onEditTodo,
  onDeleteBucket,
  onClearCompleted,
  storeOfTodo,
  krogerCart,
}: BucketBoardProps) {
  const canWrite = useCanWrite();
  const stackRef = useRef<HTMLDivElement>(null);
  const { left, done } = splitForList(todos);
  useReorderAnimation(stackRef, todos);

  // Checking or reopening a task moves its card, and React moves a card by
  // re-inserting its DOM node, which drops focus to <body> (as on
  // Priorities). A task checked off sinks below, and focus stays at the same
  // place in the list instead: on the task now there, the next one to check
  // off. A task reopened goes back up to its place among what's left, and
  // focus goes with it, so another press undoes a mistaken one. Only when
  // focus was lost or is still on the pressed box, so it's never taken from
  // somewhere else.
  const pressed = useRef<Pressed | null>(null);
  useLayoutEffect(() => {
    const last = pressed.current;
    const now = last && todos.find((todo) => todo.id === last.id);
    if (!last || (now && now.status === last.status)) {
      return;
    }
    pressed.current = null;
    const root = stackRef.current;
    const active = document.activeElement;
    const box = root?.querySelector<HTMLInputElement>(`[data-flip-key="${CSS.escape(last.id)}"] input`);
    if (!root || (active && active !== document.body && active !== box)) {
      return;
    }
    const boxes = root.querySelectorAll<HTMLInputElement>("[data-flip-key] input[type='checkbox']");
    const reopened = last.status === "completed" && now ? box : null;
    (reopened ?? boxes[Math.min(last.index, boxes.length - 1)])?.focus();
  });

  async function toggle(todo: Todo) {
    const index = [...left, ...done].findIndex((item) => item.id === todo.id);
    const press = { id: todo.id, index, status: todo.status };
    pressed.current = press;
    // A toggle that changed nothing leaves nothing for the effect above to
    // see, so it's dropped here: a later change to the task, such as a
    // refresh finding that the request landed after all, mustn't move focus.
    if (!(await onToggleComplete(todo)) && pressed.current === press) {
      pressed.current = null;
    }
  }

  const card = (todo: Todo) => (
    <article
      key={todo.id}
      data-flip-key={todo.id}
      className={todo.status === "completed" ? "todo-card compact completed" : "todo-card compact"}
    >
      <label className="todo-title-row">
        <input
          type="checkbox"
          checked={todo.status === "completed"}
          disabled={!canWrite}
          onChange={() => void toggle(todo)}
        />
        <span>{todo.title}</span>
      </label>
      {todo.notes ? <p className="todo-notes">{todo.notes}</p> : null}
      <div className="todo-footer-row">
        <div className="todo-meta">
          <span>{formatDueLabel(todo.dueDate)}</span>
          <RepeatBadge todo={todo} />
          <StoreLabel store={storeOfTodo?.(todo)} />
          {todo.source === "mealPlan" ? <span className="meta-chip">From meal plan</span> : null}
        </div>
        <div className="todo-action-row">
          <EditButton todo={todo} onEdit={onEditTodo} />
          <button
            type="button"
            className={todo.isFlagged ? "flag-button active" : "flag-button"}
            disabled={!canWrite}
            onClick={() => void onToggleFlag(todo)}
          >
            {todo.isFlagged ? "Unprioritize" : "Prioritize"}
          </button>
          <button
            type="button"
            className="ghost-button todo-delete-button"
            disabled={!canWrite}
            onClick={() => void onDeleteTodo(todo)}
          >
            Delete
          </button>
        </div>
      </div>
    </article>
  );

  return (
    <section className="board single-column">
      <div className="column-header">
        <div className="bucket-header-main">
          <span className="bucket-pill" style={bucketPillStyle(bucket.color)}>
            {bucket.name}
          </span>
          <strong>
            <TaskCount count={todos.length} />
          </strong>
        </div>
        <div className="bucket-action-row">
          {krogerCart ? (
            <button
              type="button"
              className="primary-button bucket-action-button"
              disabled={krogerCart.storeChosen && !canWrite}
              onClick={krogerCart.onPress}
            >
              {krogerCart.storeChosen ? "Build Kroger cart" : "Choose your Kroger store"}
            </button>
          ) : null}
          <button
            type="button"
            className="ghost-button bucket-action-button"
            disabled={!canWrite}
            onClick={() => onDeleteBucket(bucket)}
          >
            Delete list
          </button>
        </div>
      </div>
      <div className="column-stack" ref={stackRef}>
        {left.map(card)}
        {left.length === 0 && done.length > 0 ? (
          <p className="empty-note all-done-note" data-flip-key="all-done">
            Everything on this list is done.
          </p>
        ) : null}
        {done.length > 0 ? (
          <div className="done-divider" data-flip-key="done-divider">
            <h3 className="done-divider-title">Completed ({done.length})</h3>
            <button
              type="button"
              className="ghost-button done-clear-button"
              aria-label={`Clear ${done.length} completed ${done.length === 1 ? "task" : "tasks"}`}
              disabled={!canWrite}
              onClick={() => onClearCompleted(bucket)}
            >
              Clear
            </button>
          </div>
        ) : null}
        {done.map(card)}
        {todos.length === 0 ? <p className="empty-note">Nothing on this list yet.</p> : null}
      </div>
    </section>
  );
}

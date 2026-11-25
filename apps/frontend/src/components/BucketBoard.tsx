import type { Bucket, Todo } from "@todo-app/shared";

import { useCanWrite } from "../hooks/useConnectivity";
import { bucketPillStyle } from "../lib/bucketColor";
import { formatDueLabel } from "../lib/format";
import { TaskCount } from "./TaskCount";
import { EditButton, RepeatBadge, StoreLabel } from "./TodoCardParts";

type BucketBoardProps = {
  bucket: Bucket;
  todos: Todo[];
  onToggleComplete: (todo: Todo) => Promise<void>;
  onToggleFlag: (todo: Todo) => Promise<void>;
  onDeleteTodo: (todo: Todo) => Promise<void>;
  onEditTodo: (todo: Todo) => void;
  onDeleteBucket: (bucket: Bucket) => void;
  /** Where a Groceries task's item is bought, for its store label (Phase 4 T13), or null for none. */
  storeOfTodo?: (todo: Todo) => string | null;
};

export function BucketBoard({
  bucket,
  todos,
  onToggleComplete,
  onToggleFlag,
  onDeleteTodo,
  onEditTodo,
  onDeleteBucket,
  storeOfTodo,
}: BucketBoardProps) {
  const canWrite = useCanWrite();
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
          <button
            type="button"
            className="ghost-button bucket-action-button"
            disabled={!canWrite}
            onClick={() => onDeleteBucket(bucket)}
          >
            Delete bucket
          </button>
        </div>
      </div>
      <div className="column-stack">
        {todos.map((todo) => (
          <article
            key={todo.id}
            className={todo.status === "completed" ? "todo-card compact completed" : "todo-card compact"}
          >
            <label className="todo-title-row">
              <input
                type="checkbox"
                checked={todo.status === "completed"}
                disabled={!canWrite}
                onChange={() => void onToggleComplete(todo)}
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
        ))}
        {todos.length === 0 ? <p className="empty-note">No to-dos in this bucket yet.</p> : null}
      </div>
    </section>
  );
}

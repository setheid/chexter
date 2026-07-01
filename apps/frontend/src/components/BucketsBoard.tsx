import type { Bucket, Todo } from "@todo-app/shared";

type BucketsBoardProps = {
  groupedByBucket: Array<{ bucket: Bucket; todos: Todo[] }>;
  onToggleComplete: (todo: Todo) => Promise<void>;
  onToggleFlag: (todo: Todo) => Promise<void>;
  onDeleteTodo: (todo: Todo) => Promise<void>;
  onDeleteBucket: (bucket: Bucket) => Promise<void>;
  formatDueLabel: (value: string | null) => string;
};

export function BucketsBoard({
  groupedByBucket,
  onToggleComplete,
  onToggleFlag,
  onDeleteTodo,
  onDeleteBucket,
  formatDueLabel,
}: BucketsBoardProps) {
  return (
    <section className="board multi-column">
      {groupedByBucket.map(({ bucket, todos: bucketTodos }) => (
        <div key={bucket.id} className="column card">
          <div className="column-header">
            <div className="bucket-header-main">
              <span className="bucket-pill" style={{ backgroundColor: bucket.color }}>
                {bucket.name}
              </span>
              <strong>{bucketTodos.length}</strong>
            </div>
            <div className="bucket-action-row">
              <button type="button" className="ghost-button bucket-action-button" onClick={() => void onDeleteBucket(bucket)}>
                Delete
              </button>
            </div>
          </div>
          <div className="column-stack">
            {bucketTodos.map((todo) => (
              <article key={todo.id} className={todo.status === "completed" ? "todo-card compact completed" : "todo-card compact"}>
                <label className="todo-title-row">
                  <input type="checkbox" checked={todo.status === "completed"} onChange={() => void onToggleComplete(todo)} />
                  <span>{todo.title}</span>
                </label>
                {todo.notes ? <p className="todo-notes">{todo.notes}</p> : null}
                <div className="todo-footer-row">
                  <div className="todo-meta">
                    <span>{formatDueLabel(todo.dueDate)}</span>
                    {todo.source === "mealPlan" ? <span className="meta-chip">From meal plan</span> : null}
                  </div>
                  <div className="todo-action-row">
                    <button type="button" className={todo.isFlagged ? "flag-button active" : "flag-button"} onClick={() => void onToggleFlag(todo)}>
                      {todo.isFlagged ? "Flagged" : "Flag"}
                    </button>
                    <button type="button" className="ghost-button todo-delete-button" onClick={() => void onDeleteTodo(todo)}>
                      Delete
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}

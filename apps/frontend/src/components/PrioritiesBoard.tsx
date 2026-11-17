import type { Bucket, Todo } from "@todo-app/shared";

import { bucketPillStyle } from "../lib/bucketColor";
import { formatDueLabel } from "../lib/format";

type PrioritiesBoardProps = {
  flaggedTodos: Todo[];
  bucketMap: Map<string, Bucket>;
  onToggleComplete: (todo: Todo) => Promise<void>;
  onDragStart: (todoId: string) => void;
  onDrop: (todoId: string) => Promise<void>;
};

export function PrioritiesBoard({
  flaggedTodos,
  bucketMap,
  onToggleComplete,
  onDragStart,
  onDrop,
}: PrioritiesBoardProps) {
  if (!flaggedTodos.length) {
    return (
      <section className="board single-column">
        <p className="priority-hint">Prioritize tasks from Buckets to build your Priorities list.</p>
      </section>
    );
  }

  return (
    <section className="board single-column">
      <p className="priority-hint">Drag the grip to set this week&apos;s order</p>
      {flaggedTodos.map((todo, index) => {
        const bucket = todo.bucketId ? bucketMap.get(todo.bucketId) : null;
        return (
          <article
            key={todo.id}
            aria-label={`${index + 1} of ${flaggedTodos.length}: ${todo.title}`}
            className={todo.status === "completed" ? "todo-card completed" : "todo-card"}
            draggable
            onDragStart={() => onDragStart(todo.id)}
            onDragOver={(event) => event.preventDefault()}
            onDrop={() => void onDrop(todo.id)}
          >
            <span className="todo-rank" aria-hidden="true">
              {index + 1}
            </span>
            <div className="todo-main">
              <label className="todo-title-row">
                <input
                  type="checkbox"
                  checked={todo.status === "completed"}
                  onChange={() => void onToggleComplete(todo)}
                />
                <span>{todo.title}</span>
              </label>
              <div className="todo-meta">
                {bucket ? (
                  <span className="bucket-pill" style={bucketPillStyle(bucket.color)}>
                    {bucket.name}
                  </span>
                ) : null}
                <span>{formatDueLabel(todo.dueDate)}</span>
              </div>
            </div>
            <div className="drag-handle" aria-hidden="true">
              ⋮⋮
            </div>
          </article>
        );
      })}
    </section>
  );
}

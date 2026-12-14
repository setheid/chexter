import type { Bucket, Todo } from "@todo-app/shared";

import { useCanWrite } from "../hooks/useConnectivity";
import { bucketPillStyle } from "../lib/bucketColor";
import { formatDueLabel } from "../lib/format";
import { EditButton, RepeatBadge, StoreLabel } from "./TodoCardParts";

type DueDateBoardProps = {
  sections: Array<{ label: string; todos: Todo[] }>;
  bucketMap: Map<string, Bucket>;
  onToggleComplete: (todo: Todo) => Promise<unknown>;
  onEditTodo: (todo: Todo) => void;
  /** Where a Groceries task's item is bought, for its store label (Phase 4 T13), or null for none. */
  storeOfTodo?: (todo: Todo) => string | null;
};

export function DueDateBoard({ sections, bucketMap, onToggleComplete, onEditTodo, storeOfTodo }: DueDateBoardProps) {
  const canWrite = useCanWrite();
  return (
    <section className="board multi-column">
      {sections.map(({ label, todos: dueTodos }) => (
        <div key={label} className="column card">
          <div className="column-header">
            <h3>{label}</h3>
            <strong>{dueTodos.length}</strong>
          </div>
          <div className="column-stack">
            {dueTodos.map((todo) => {
              const bucket = todo.bucketId ? bucketMap.get(todo.bucketId) : null;
              return (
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
                  <div className="todo-meta">
                    {bucket ? (
                      <span className="bucket-pill" style={bucketPillStyle(bucket.color)}>
                        {bucket.name}
                      </span>
                    ) : null}
                    <span>{formatDueLabel(todo.dueDate)}</span>
                    <RepeatBadge todo={todo} />
                    <StoreLabel store={storeOfTodo?.(todo)} />
                    <EditButton todo={todo} onEdit={onEditTodo} />
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      ))}
    </section>
  );
}

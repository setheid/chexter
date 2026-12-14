import type { Todo } from "@todo-app/shared";

/**
 * A list's order, split in two: what's left, in the list's own order (as the
 * store sorts it: priority, then when it was added), then what's done, the
 * latest completion first. A task checked off lands just under the last one
 * left, and the first one done sinks to the bottom as more are done.
 * Reopened, a task goes back to its place.
 */
export function splitForList(todos: readonly Todo[]): { left: Todo[]; done: Todo[] } {
  const left = todos.filter((todo) => todo.status !== "completed");
  const done = todos
    .filter((todo) => todo.status === "completed")
    .sort(
      (first, second) =>
        (second.completedAt ?? "").localeCompare(first.completedAt ?? "") || first.id.localeCompare(second.id),
    );
  return { left, done };
}

/** A task count with its unit for screen readers ("3 tasks"); sighted users see just the number. */
export function TaskCount({ count }: { count: number }) {
  return (
    <>
      {count} <span className="sr-only">{count === 1 ? "task" : "tasks"}</span>
    </>
  );
}

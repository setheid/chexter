/** A list's count, which screen readers hear as "3 on the list"; sighted users see just the number. */
export function TaskCount({ count }: { count: number }) {
  return (
    <>
      {count} <span className="sr-only">on the list</span>
    </>
  );
}

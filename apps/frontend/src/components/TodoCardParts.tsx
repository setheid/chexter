import { RepeatIcon } from "@solar-icons/react/linear";

import type { Todo } from "@todo-app/shared";

import { describeRepeat } from "../lib/repeat";

/** "Weekly", with a repeat icon, on a repeating task's card. The words carry it, so the icon is hidden. */
export function RepeatBadge({ todo }: { todo: Todo }) {
  return todo.recurrence ? (
    <span className="meta-chip">
      <RepeatIcon size={14} aria-hidden="true" />
      {describeRepeat(todo.recurrence)}
    </span>
  ) : null;
}

/**
 * "At Costco", where a Groceries task's or pending line's item is bought when
 * that isn't Kroger (Phase 4 T13). In words, not color alone. Kroger, where an
 * item is bought unless the user says otherwise, shows nothing.
 */
export function StoreLabel({ store }: { store: string | null | undefined }) {
  return store ? <span className="meta-chip">At {store}</span> : null;
}

/**
 * A card's Edit button, named "Edit <title>". It works offline too: the
 * dialog opens, and its Save is what's disabled.
 */
export function EditButton({ todo, onEdit }: { todo: Todo; onEdit: (todo: Todo) => void }) {
  return (
    <button
      type="button"
      className="ghost-button todo-edit-button"
      aria-label={`Edit ${todo.title}`}
      data-edit={todo.id}
      onClick={() => onEdit(todo)}
    >
      Edit
    </button>
  );
}

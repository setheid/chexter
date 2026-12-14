import { useEffect, useRef } from "react";

import type { Bucket, Todo } from "@todo-app/shared";

import { useCanWrite } from "../hooks/useConnectivity";
import { bucketPillStyle } from "../lib/bucketColor";
import { formatDueLabel } from "../lib/format";
import { EditButton, RepeatBadge, StoreLabel } from "./TodoCardParts";

type Direction = -1 | 1;

/**
 * The Move buttons' arrows, drawn rather than typed: a text arrow sits where
 * its font's metrics put it, off the button's center.
 */
function MoveArrow({ direction }: { direction: Direction }) {
  return (
    <svg className="move-arrow" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
      <path
        d={direction === -1 ? "M8 13.5V2.5M3 7.5l5-5 5 5" : "M8 2.5v11M3 8.5l5 5 5-5"}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

type PrioritiesBoardProps = {
  flaggedTodos: Todo[];
  bucketMap: Map<string, Bucket>;
  onToggleComplete: (todo: Todo) => Promise<unknown>;
  onEditTodo: (todo: Todo) => void;
  onDragStart: (todoId: string) => void;
  onDrop: (todoId: string) => void;
  /** Moves a todo one place; returns false if it didn't move. */
  onMove: (todoId: string, direction: Direction) => boolean;
  /** A new order is showing but not saved yet. */
  isSaving: boolean;
  /** Where a Groceries task's item is bought, for its store label (Phase 4 T13), or null for none. */
  storeOfTodo?: (todo: Todo) => string | null;
};

export function PrioritiesBoard({
  flaggedTodos,
  bucketMap,
  onToggleComplete,
  onEditTodo,
  onDragStart,
  onDrop,
  onMove,
  isSaving,
  storeOfTodo,
}: PrioritiesBoardProps) {
  // The Move button last pressed, kept until its order is saved or put back.
  // A move re-renders the list in its new order, and so does a failed save
  // putting the card back; React moves the cards' DOM nodes, which can drop
  // focus to <body>. The effect below puts it back on this button, so pressing
  // Enter again keeps moving the same task.
  const pressed = useRef<HTMLButtonElement | null>(null);
  const canWrite = useCanWrite();

  useEffect(() => {
    const button = pressed.current;
    if (!button) {
      return;
    }
    if (!isSaving) {
      pressed.current = null;
    }
    const focused = document.activeElement;
    // Only when focus was lost or is on this card's Move buttons (the pressed
    // one or, after reaching an edge, its partner): never take it from elsewhere.
    const onCard = focused?.parentElement === button.parentElement;
    if (!button.isConnected || (focused && focused !== document.body && !onCard)) {
      return;
    }
    // At the top or bottom the pressed button is now disabled and can't hold
    // focus; its partner on the same card can.
    (button.disabled
      ? button.parentElement?.querySelector<HTMLButtonElement>(".move-button:enabled")
      : button
    )?.focus();
  }, [flaggedTodos, isSaving]);

  function move(button: HTMLButtonElement, todoId: string, direction: Direction) {
    if (onMove(todoId, direction)) {
      pressed.current = button;
    }
  }

  if (!flaggedTodos.length) {
    return (
      <section className="board single-column">
        <p className="priority-hint">Prioritize things on your lists to build Priorities.</p>
      </section>
    );
  }

  return (
    <section className="board single-column">
      <p className="priority-hint">
        Set this week&apos;s order with the arrows, or drag a card
        {/* Always laid out, only hidden, so showing it never shifts the cards under the pointer. */}
        <span className={isSaving ? "saving-note" : "saving-note idle"}> · Saving…</span>
      </p>
      {flaggedTodos.map((todo, index) => {
        const bucket = todo.bucketId ? bucketMap.get(todo.bucketId) : null;
        const moveButton = (direction: Direction, label: string, disabled: boolean) => (
          <button
            type="button"
            className="move-button"
            aria-label={`Move "${todo.title}" ${label}`}
            disabled={disabled || !canWrite}
            onClick={(event) => move(event.currentTarget, todo.id, direction)}
          >
            <MoveArrow direction={direction} />
          </button>
        );
        return (
          <article
            key={todo.id}
            aria-label={`${index + 1} of ${flaggedTodos.length}: ${todo.title}`}
            className={todo.status === "completed" ? "todo-card priority-card completed" : "todo-card priority-card"}
            // Offline nothing drags or takes a drop, so a drag begun online
            // and dropped after the connection went sends nothing.
            draggable={canWrite}
            onDragStart={canWrite ? () => onDragStart(todo.id) : undefined}
            onDragOver={canWrite ? (event) => event.preventDefault() : undefined}
            onDrop={canWrite ? () => onDrop(todo.id) : undefined}
          >
            <span className="todo-rank" aria-hidden="true">
              {index + 1}
            </span>
            <div className="todo-main">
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
            </div>
            <div className="move-buttons" role="group" aria-label="Reorder">
              {moveButton(-1, "up", index === 0)}
              {moveButton(1, "down", index === flaggedTodos.length - 1)}
            </div>
            {/* Hidden offline, not removed, so the cards keep their layout. */}
            <div className={canWrite ? "drag-handle" : "drag-handle off"} aria-hidden="true">
              ⋮⋮
            </div>
          </article>
        );
      })}
    </section>
  );
}

import { useMemo } from "react";

import { formatHeaderDate } from "../lib/format";

type DeskHeaderProps = {
  remainingCount: number;
  onCreateNewTodo: () => void;
};

export function DeskHeader({ remainingCount, onCreateNewTodo }: DeskHeaderProps) {
  const headerDate = useMemo(() => formatHeaderDate(), []);

  return (
    <section className="desk-header">
      <div>
        <p className="date-label">{headerDate}</p>
        <h2 className="page-title">My to-dos</h2>
      </div>
      <div className="header-actions">
        <span className="remaining-pill">{remainingCount} left</span>
        <button type="button" className="new-todo-button" onClick={onCreateNewTodo}>
          + New to-do
        </button>
      </div>
    </section>
  );
}

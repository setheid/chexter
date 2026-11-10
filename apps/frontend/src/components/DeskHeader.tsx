import { useMemo } from "react";

import { formatHeaderDate } from "../lib/format";

type DeskHeaderProps = {
  title: string;
  remainingCount: number | null;
  showActions: boolean;
  onCreateNewTodo: () => void;
};

export function DeskHeader({ title, remainingCount, showActions, onCreateNewTodo }: DeskHeaderProps) {
  const headerDate = useMemo(() => formatHeaderDate(), []);

  return (
    <section className="desk-header">
      <div>
        <p className="date-label">{headerDate}</p>
        <h2 className="page-title">{title}</h2>
      </div>
      {showActions ? (
        <div className="header-actions">
          {remainingCount !== null ? <span className="remaining-pill">{remainingCount} left</span> : null}
          <button type="button" className="new-todo-button" onClick={onCreateNewTodo}>
            + New to-do
          </button>
        </div>
      ) : null}
    </section>
  );
}

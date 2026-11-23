import { useMemo, type Ref } from "react";

import { useCanWrite } from "../hooks/useConnectivity";
import { formatHeaderDate } from "../lib/format";

type DeskHeaderProps = {
  title: string;
  /** The page title, focused by App when the view changes so a screen reader announces where focus landed. */
  titleRef?: Ref<HTMLHeadingElement>;
  remainingCount: number | null;
  showActions: boolean;
  onCreateNewTodo: () => void;
};

export function DeskHeader({ title, titleRef, remainingCount, showActions, onCreateNewTodo }: DeskHeaderProps) {
  const headerDate = useMemo(() => formatHeaderDate(), []);
  const canWrite = useCanWrite();

  return (
    <header className="desk-header">
      <div className="desk-heading">
        <p className="date-label">{headerDate}</p>
        <h2 ref={titleRef} className="page-title" tabIndex={-1}>
          {title}
        </h2>
      </div>
      {showActions ? (
        <div className="header-actions">
          {remainingCount !== null ? <span className="remaining-pill">{remainingCount} left</span> : null}
          <button type="button" className="new-todo-button" disabled={!canWrite} onClick={onCreateNewTodo}>
            + New to-do
          </button>
        </div>
      ) : null}
    </header>
  );
}

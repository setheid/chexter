type DeskHeaderProps = {
  headerDate: string;
  remainingCount: number;
  onCreateNewTodo: () => void;
};

export function DeskHeader({ headerDate, remainingCount, onCreateNewTodo }: DeskHeaderProps) {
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

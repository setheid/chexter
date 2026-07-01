import type { Bucket, Todo } from "@todo-app/shared";

type View = "priorities" | "buckets" | "due-date" | "meal-planning";

type SidebarProps = {
  view: View;
  groupedByBucket: Array<{ bucket: Bucket; todos: Todo[] }>;
  onViewChange: (view: View) => void;
  onLogout: () => Promise<void>;
};

export function Sidebar({
  view,
  groupedByBucket,
  onViewChange,
  onLogout,
}: SidebarProps) {
  return (
    <aside className="sidebar">
      <div className="brand-row">
        <span className="brand-mark">✓</span>
        <h1 className="brand-title">My to-dos</h1>
      </div>

      <p className="eyebrow">Views</p>
      <nav className="view-nav">
        {[
          ["priorities", "⚑", "Priorities"],
          ["buckets", "▦", "Buckets"],
          ["due-date", "◷", "Due date"],
          ["meal-planning", "✱", "Meal planning"],
        ].map(([nextView, icon, label]) => (
          <button
            key={nextView}
            type="button"
            className={view === nextView ? "nav-button active" : "nav-button"}
            onClick={() => onViewChange(nextView as View)}
          >
            <span>{icon}</span>
            {label}
          </button>
        ))}
      </nav>

      <p className="eyebrow">Buckets</p>
      <div className="sidebar-buckets">
        {groupedByBucket.map(({ bucket, todos: bucketTodos }) => (
          <div className="sidebar-bucket-row" key={bucket.id}>
            <span className="sidebar-bucket-dot" style={{ backgroundColor: bucket.color }} />
            <span className="sidebar-bucket-name">{bucket.name}</span>
            <span className="sidebar-bucket-count">{bucketTodos.length}</span>
          </div>
        ))}
      </div>

      <button type="button" className="ghost-button" onClick={() => void onLogout()}>
        Log out
      </button>
    </aside>
  );
}

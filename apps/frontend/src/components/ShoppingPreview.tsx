import type { Todo } from "@todo-app/shared";

type ShoppingPreviewProps = {
  generatedTodos: Todo[];
};

export function ShoppingPreview({ generatedTodos }: ShoppingPreviewProps) {
  return (
    <section className="card meal-section">
      <div className="meal-section-header">
        <h3>Pending shopping list</h3>
        <span className="muted">{generatedTodos.length} items</span>
      </div>

      <div className="meal-entry-list">
        {generatedTodos.length ? (
          generatedTodos.map((todo) => (
            <article key={todo.id} className="meal-entry-card">
              <div>
                <strong>{todo.title}</strong>
                {todo.notes ? <p className="muted">{todo.notes}</p> : null}
              </div>
            </article>
          ))
        ) : (
          <p className="muted">Generate from this week&apos;s plan to preview grocery tasks.</p>
        )}
      </div>
    </section>
  );
}
import { useEffect, useRef, useState, type ReactNode } from "react";
import { errorMessage, restoreTodo, type TodoQuery } from "./api.ts";
import type { Todo, TodoListInfo } from "./types.ts";
import { ErrorAlert, Loading, useAnnounce, useRowFocus, useTitle } from "./ui.tsx";
import { useTodos } from "./useTodos.ts";

const QUERY: TodoQuery = { filter: { deleted: true }, sort: "CREATED_AT", direction: "DESC" };

export function TrashPage({ lists, onChanged }: { lists: TodoListInfo[]; onChanged: () => void }): ReactNode {
  const announce = useAnnounce();
  const { page, loading, error, refresh, loadMore } = useTodos(QUERY);
  const [failed, setFailed] = useState<{ id: string; message: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const items = page?.items ?? [];
  const { container, focusRow } = useRowFocus(items, () => heading.current);
  useTitle("Trash");
  useEffect(() => heading.current?.focus(), []);

  async function onRestore(todo: Todo, button: HTMLButtonElement): Promise<void> {
    button.focus();
    setFailed(null);
    try {
      const { errors } = await restoreTodo(todo.id);
      if (errors[0]) return setFailed({ id: todo.id, message: errors[0].message });
      announce(`"${todo.title}" restored.`);
      onChanged();
      await refresh();
    } catch (failure) {
      setFailed({ id: todo.id, message: errorMessage(failure) });
    }
  }

  async function onLoadMore(): Promise<void> {
    const first = await loadMore();
    if (first) focusRow(first.id);
  }

  return (
    <section aria-busy={loading}>
      <h1 ref={heading} tabIndex={-1}>Trash</h1>
      <p className="hint">Deleted todos stay here until you restore them.</p>
      {loading && <Loading />}
      {error && <ErrorAlert message={error} action={{ label: "Try again", run: () => void refresh() }} />}
      <div ref={container}>
        {items.length > 0 && (
          <ul className="todos" aria-label="Deleted todos" data-testid="todo-list">
            {items.map((todo) => (
              <li key={todo.id} className="card todo" data-testid="todo-item" data-todo-id={todo.id} data-status={todo.status}>
                <div className="todo-row">
                  <div className="grow todo-main">
                    <span className="title" data-testid="todo-title">{todo.title}</span>
                    <div className="meta">{lists.find((list) => list.id === todo.listId)?.name}</div>
                  </div>
                  <button type="button" aria-label={`Restore "${todo.title}"`} onClick={(event) => void onRestore(todo, event.currentTarget)} data-testid="todo-restore">Restore</button>
                </div>
                {failed?.id === todo.id && <ErrorAlert message={failed.message} />}
              </li>
            ))}
          </ul>
        )}
      </div>
      {page && items.length === 0 && !loading && <p className="empty" data-testid="empty-state">The trash is empty.</p>}
      {page?.hasNextPage && (
        <div className="more">
          <button type="button" onClick={() => void onLoadMore()} data-testid="load-more">Load more</button>
          <span>{items.length} of {page.totalCount} shown</span>
        </div>
      )}
    </section>
  );
}

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { clearCompleted, completeAll, countCompleted, createTodo, errorMessage, newKey, type TodoPage, type TodoQuery } from "./api.ts";
import { ListHeader } from "./ListHeader.tsx";
import { navigate, viewUrl, type View } from "./router.ts";
import { TodoItem } from "./TodoItem.tsx";
import type { BulkPayload, Todo, TodoListInfo, TodoSort } from "./types.ts";
import { ErrorAlert, Loading, useAnnounce, useRowFocus, useTitle } from "./ui.tsx";
import { useTodos } from "./useTodos.ts";

const FILTERS = [
  { status: null, label: "All", testId: "filter-all" },
  { status: "OPEN", label: "Open", testId: "filter-open" },
  { status: "COMPLETED", label: "Completed", testId: "filter-completed" },
] as const;

type Props = {
  list: TodoListInfo;
  view: View;
  refreshLists: () => Promise<TodoListInfo[] | null>;
  onRenamed: (list: TodoListInfo) => void;
  onDeleted: (list: TodoListInfo) => Promise<void>;
};

export function ListPage({ list, view, refreshLists, onRenamed, onDeleted }: Props): ReactNode {
  const announce = useAnnounce();
  const query: TodoQuery = {
    filter: { listId: list.id, status: view.status ?? undefined, search: view.search.trim() || undefined },
    sort: view.sort,
    direction: view.direction,
  };
  const { page, loading, error, replace, refresh, loadMore } = useTodos(query);
  const [completed, setCompleted] = useState(0);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const createInput = useRef<HTMLInputElement>(null);
  const items = page?.items ?? [];
  const { container, focusRow } = useRowFocus(items, () => createInput.current);
  useTitle(list.name);

  const refreshCompleted = useCallback(async () => {
    // Only decides whether "Clear completed" is available, so a failure keeps the last value.
    await countCompleted(list.id).then(setCompleted, () => {});
  }, [list.id]);
  useEffect(() => void refreshCompleted(), [refreshCompleted]);

  const refreshAll = useCallback(async (): Promise<TodoPage | null> => {
    const [fresh] = await Promise.all([refresh(), refreshLists(), refreshCompleted()]);
    return fresh;
  }, [refresh, refreshLists, refreshCompleted]);

  const change = (part: Partial<View>, replaceUrl = false): void =>
    navigate(viewUrl({ ...view, ...part }), { replace: replaceUrl });

  async function onCreated(todo: Todo): Promise<void> {
    const fresh = await refreshAll();
    const hidden = fresh && !fresh.items.some((item) => item.id === todo.id);
    announce(`"${todo.title}" added.${hidden ? " It isn't in the todos shown now." : ""}`);
  }

  async function onBulk(work: (listId: string) => Promise<BulkPayload>, describe: (count: number) => string): Promise<void> {
    setBulkError(null);
    try {
      const { affected, errors } = await work(list.id);
      if (errors[0]) return setBulkError(errors[0].message);
      await refreshAll();
      announce(describe(affected));
    } catch (failure) {
      setBulkError(errorMessage(failure));
    }
  }

  async function onLoadMore(): Promise<void> {
    const first = await loadMore();
    if (first) focusRow(first.id);
  }

  const count = (n: number): string => `${n} ${n === 1 ? "todo" : "todos"}`;
  const noOpen = list.openCount === 0;
  const noCompleted = completed === 0;

  return (
    <section data-list={list.id} aria-busy={loading}>
      <ListHeader list={list} refreshLists={refreshLists} onRenamed={onRenamed} onDeleted={onDeleted} />
      <CreateTodo listId={list.id} input={createInput} onCreated={onCreated} />

      <div className="toolbar">
        <div role="group" aria-label="Show" className="segmented">
          {FILTERS.map((filter) => (
            <button key={filter.label} type="button" aria-pressed={view.status === filter.status} onClick={() => change({ status: filter.status })} data-testid={filter.testId}>
              {filter.label}
            </button>
          ))}
        </div>
        <Search value={view.search} onSearch={(search) => change({ search }, true)} />
        <div className="inline">
          <label htmlFor="sort">Sort by</label>
          <select id="sort" value={view.sort} onChange={(event) => change({ sort: event.target.value as TodoSort })} data-testid="sort">
            <option value="POSITION">Manual order</option>
            <option value="DUE_DATE">Due date</option>
            <option value="PRIORITY">Priority</option>
            <option value="CREATED_AT">Created</option>
          </select>
          <button
            type="button"
            onClick={() => change({ direction: view.direction === "ASC" ? "DESC" : "ASC" })}
            data-testid="sort-direction"
          >
            <span className="sr-only">Sort direction: </span>
            {view.direction === "ASC" ? "Ascending" : "Descending"}
          </button>
        </div>
      </div>

      <div className="summary">
        <span data-testid="open-count">{list.openCount} open</span>
        {loading && <Loading />}
        <span className="grow" />
        <button
          type="button"
          aria-disabled={noOpen}
          onClick={() => noOpen || void onBulk(completeAll, (n) => `${count(n)} completed.`)}
          data-testid="toggle-all"
        >
          Complete all
        </button>
        <button
          type="button"
          aria-disabled={noCompleted}
          onClick={() => noCompleted || void onBulk(clearCompleted, (n) => `${count(n)} cleared.`)}
          data-testid="clear-completed"
        >
          Clear completed
        </button>
      </div>
      {bulkError && <ErrorAlert message={bulkError} />}
      {error && <ErrorAlert message={error} action={{ label: "Try again", run: () => void refresh() }} />}

      <div ref={container}>
        {items.length > 0 && (
          <ul className="todos" aria-label={`Todos in ${list.name}`} data-testid="todo-list">
            {items.map((todo) => (
              <TodoItem key={todo.id} todo={todo} onSaved={replace} onSettled={refreshAll} />
            ))}
          </ul>
        )}
      </div>
      {page && items.length === 0 && !loading && (
        <p className="empty" data-testid="empty-state">
          {view.search.trim() || view.status ? "No todos match this view." : "Nothing here yet. Add your first todo above."}
        </p>
      )}
      {page?.hasNextPage && (
        <div className="more">
          <button type="button" onClick={() => void onLoadMore()} data-testid="load-more">Load more</button>
          <span>{items.length} of {page.totalCount} shown</span>
        </div>
      )}
    </section>
  );
}

type CreateProps = { listId: string; input: React.RefObject<HTMLInputElement | null>; onCreated: (todo: Todo) => Promise<void> };

function CreateTodo({ listId, input, onCreated }: CreateProps): ReactNode {
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  // A retry after a lost answer reuses the key, so the todo isn't created twice.
  const attempt = useRef<{ title: string; key: string } | null>(null);

  async function onSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy.current) return;
    input.current?.focus();
    if (!title.trim()) return setError("Enter a title.");
    busy.current = true;
    setError(null);
    if (attempt.current?.title !== title) attempt.current = { title, key: newKey() };
    try {
      const { todo, errors } = await createTodo(listId, title, attempt.current.key);
      attempt.current = null;
      if (todo && errors.length === 0) {
        setTitle((current) => (current === title ? "" : current));
        busy.current = false;
        await onCreated(todo);
      } else setError(errors[0]?.message ?? "The todo could not be added.");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      busy.current = false;
    }
  }

  return (
    <form className="create-todo" onSubmit={(event) => void onSubmit(event)} noValidate>
      <label htmlFor="todo-create-title">New todo</label>
      <div className="inline">
        <input
          id="todo-create-title"
          ref={input}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="What needs doing?"
          autoComplete="off"
          aria-invalid={!!error}
          aria-describedby={error ? "todo-create-error" : undefined}
          data-testid="todo-create-title"
        />
        <button type="submit" className="primary" data-testid="todo-create-submit">Add todo</button>
      </div>
      {error && <ErrorAlert id="todo-create-error" message={error} />}
    </form>
  );
}

function Search({ value, onSearch }: { value: string; onSearch: (search: string) => void }): ReactNode {
  const [text, setText] = useState(value);
  const sent = useRef(value);
  const timer = useRef<number>(undefined);

  // Back, forward and links change the address from outside.
  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    window.clearTimeout(timer.current);
    setText(value);
  }, [value]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const latest = useRef(onSearch);
  useEffect(() => {
    latest.current = onSearch;
  });

  function apply(next: string): void {
    window.clearTimeout(timer.current);
    sent.current = next;
    latest.current(next);
  }

  return (
    <form role="search" className="inline grow" onSubmit={(event) => { event.preventDefault(); apply(text); }}>
      <label htmlFor="search">Search</label>
      <input
        id="search"
        type="search"
        value={text}
        maxLength={200}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => apply(next), 200);
        }}
        placeholder="Title or notes"
        autoComplete="off"
        data-testid="search"
      />
    </form>
  );
}

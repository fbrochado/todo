import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { errorMessage, fetchTodoRange, fetchTodos, mergeTodos, type TodoPage, type TodoQuery } from "./api.ts";
import type { Todo } from "./types.ts";

export type Todos = {
  page: TodoPage | null;
  loading: boolean;
  error: string | null;
  /** Puts a saved todo in place without asking the server again. */
  replace: (todo: Todo) => void;
  /** Reloads what is shown; answers the fresh page, or null when it failed or was overtaken. */
  refresh: () => Promise<TodoPage | null>;
  loadMore: () => Promise<Todo | null>;
};

/** Loads the todos of a query; only the newest request may change what is shown. */
export function useTodos(query: TodoQuery): Todos {
  const key = JSON.stringify(query);
  const [page, setPage] = useState<TodoPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const shown = useRef<TodoPage | null>(null);
  const inFlight = useRef(false);
  // Read when a request starts, so a slow save never reloads a view the user already left.
  const newest = useRef(query);
  useLayoutEffect(() => {
    newest.current = query;
  });

  const show = useCallback((next: TodoPage | null) => {
    shown.current = next;
    setPage(next);
  }, []);

  const load = useCallback(async (work: () => Promise<TodoPage>, visible: boolean): Promise<TodoPage | null> => {
    const id = ++request.current;
    inFlight.current = true;
    setLoading(visible);
    try {
      const next = await work();
      if (id !== request.current) return null;
      show(next);
      setError(null);
      return next;
    } catch (failure) {
      if (id === request.current) setError(errorMessage(failure));
      return null;
    } finally {
      if (id === request.current) {
        inFlight.current = false;
        setLoading(false);
      }
    }
  }, [show]);

  useEffect(() => {
    void load(() => fetchTodos(newest.current), true).then((loaded) => {
      // A failed new view must not keep showing the previous one's todos.
      if (!loaded && request.current === current) show(null);
    });
    const current = request.current;
    return () => void request.current++;
  }, [key, load, show]);

  const refresh = useCallback(
    () => load(() => fetchTodoRange(newest.current, shown.current?.items.length ?? 0), shown.current === null),
    [load],
  );

  const replace = useCallback((todo: Todo) => {
    const now = shown.current;
    if (now) show({ ...now, items: now.items.map((item) => (item.id === todo.id ? todo : item)) });
    // An answer on its way may have been read before this change, so ask again.
    if (inFlight.current) void refresh();
  }, [refresh, show]);

  const loadMore = useCallback(async (): Promise<Todo | null> => {
    const now = shown.current;
    if (!now?.hasNextPage) return null;
    const next = await load(async () => {
      const added = await fetchTodos(newest.current, undefined, now.endCursor);
      return { ...added, items: mergeTodos(now.items, added.items) };
    }, true);
    return next?.items[now.items.length] ?? null;
  }, [load]);

  return { page, loading, error, replace, refresh, loadMore };
}

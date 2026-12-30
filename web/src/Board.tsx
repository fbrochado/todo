import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { createList, errorMessage, fetchLists, signOut } from "./api.ts";
import { ListPage } from "./ListPage.tsx";
import { navigate, readView, useUrl, viewUrl } from "./router.ts";
import { TrashPage } from "./TrashPage.tsx";
import type { TodoListInfo, User } from "./types.ts";
import { Announce, ErrorAlert, Link, Loading } from "./ui.tsx";

/** Everything behind the sign-in: header, lists and the page beside them. */
export function Board({ user, onSignedOut }: { user: User; onSignedOut: () => void }): ReactNode {
  const { path, query } = useUrl();
  const view = readView(query);
  const [lists, setLists] = useState<TodoListInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState({ message: "", count: 0 });
  const request = useRef(0);
  const pendingFocus = useRef<string | null>(null);

  const announce = useCallback((message: string) => {
    setStatus(({ count }) => ({ message, count: count + 1 }));
  }, []);

  const refreshLists = useCallback(async (): Promise<TodoListInfo[] | null> => {
    const id = ++request.current;
    try {
      const loaded = await fetchLists();
      if (id === request.current) {
        setLists(loaded);
        setError(null);
      }
      return loaded;
    } catch (failure) {
      if (id === request.current) setError(errorMessage(failure));
      return null;
    }
  }, []);

  useEffect(() => void refreshLists(), [refreshLists]);

  const onTrash = path === "/trash";
  const first = lists?.[0]?.id;
  useEffect(() => {
    if (path !== "/" && path !== "/trash") navigate("/", { replace: true });
    else if (path === "/" && !view.list && first) navigate(viewUrl({ ...view, list: first }), { replace: true });
  });

  // Focus targets that only exist after the next page has rendered.
  useEffect(() => {
    const target = pendingFocus.current && document.querySelector<HTMLElement>(pendingFocus.current);
    if (!target) return;
    pendingFocus.current = null;
    target.focus();
  });

  async function onListCreated(list: TodoListInfo): Promise<void> {
    pendingFocus.current = `[data-list=${JSON.stringify(list.id)}] [data-testid=todo-create-title]`;
    setLists((current) => [...(current ?? []), list]);
    navigate(viewUrl({ list: list.id }));
    announce(`List "${list.name}" created.`);
    await refreshLists();
  }

  async function onListDeleted(list: TodoListInfo): Promise<void> {
    const left = (lists ?? []).filter((other) => other.id !== list.id);
    const next = left[Math.min((lists ?? []).findIndex((other) => other.id === list.id), left.length - 1)];
    pendingFocus.current = next
      ? `[data-testid=list-item][data-list-id=${JSON.stringify(next.id)}][aria-current]`
      : "[data-testid=list-create-name]";
    setLists(left);
    navigate(viewUrl({ list: next?.id }), { replace: true });
    announce(`List "${list.name}" deleted.`);
    await refreshLists();
  }

  const selected = lists?.find((list) => list.id === view.list);

  function page(): ReactNode {
    if (onTrash) return <TrashPage lists={lists ?? []} onChanged={() => void refreshLists()} />;
    if (!lists) return error ? null : <Loading />;
    if (lists.length === 0) {
      return (
        <section>
          <h1>Your todos</h1>
          <p className="empty" data-testid="empty-state">You have no lists yet. Create your first one to start adding todos.</p>
        </section>
      );
    }
    if (!view.list) return <Loading />;
    if (!selected) {
      return (
        <section>
          <h1>List not found</h1>
          <p className="empty" data-testid="empty-state">This list doesn't exist or was deleted. Pick another one.</p>
        </section>
      );
    }
    return (
      <ListPage
        key={selected.id}
        list={selected}
        view={view}
        refreshLists={refreshLists}
        onRenamed={(renamed) => setLists((current) => current?.map((list) => (list.id === renamed.id ? renamed : list)) ?? null)}
        onDeleted={onListDeleted}
      />
    );
  }

  return (
    <Announce value={announce}>
      <a className="skip" href="#content">Skip to content</a>
      <header className="topbar">
        <Link to="/" className="brand">Demo Todo</Link>
        <Link to="/trash" current={onTrash} className="nav-link">Trash</Link>
        <UserMenu user={user} onSignedOut={onSignedOut} onError={setError} />
      </header>
      <div className="layout">
        <aside>
          <nav aria-label="Lists" data-testid="list-nav">
            <h2>Lists</h2>
            <ul>
              {lists?.map((list) => (
                <li key={list.id}>
                  <Link
                    to={viewUrl({ list: list.id })}
                    current={!onTrash && list.id === view.list}
                    className="list-link"
                    testId="list-item"
                    data={{ "data-list-id": list.id }}
                  >
                    <span className="list-name">{list.name}</span>{" "}
                    <span className="count">{list.openCount}<span className="sr-only"> open</span></span>
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <CreateList onCreated={onListCreated} />
        </aside>
        <main id="content" tabIndex={-1}>
          <div role="status" className="status" data-testid="status-message">
            {status.message && <span key={status.count}>{status.message}</span>}
          </div>
          {error && <ErrorAlert message={error} action={{ label: "Try again", run: () => void refreshLists() }} />}
          {page()}
        </main>
      </div>
    </Announce>
  );
}

function CreateList({ onCreated }: { onCreated: (list: TodoListInfo) => Promise<void> }): ReactNode {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  async function onSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy.current) return;
    if (!name.trim()) return setError("Enter a name.");
    busy.current = true;
    setError(null);
    try {
      const { list, errors } = await createList(name);
      if (list && errors.length === 0) {
        setName("");
        await onCreated(list);
      } else setError(errors[0]?.message ?? "The list could not be created.");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      busy.current = false;
    }
  }

  return (
    <form className="create-list" onSubmit={(event) => void onSubmit(event)} noValidate>
      <label htmlFor="list-create-name">New list</label>
      <div className="inline">
        <input
          id="list-create-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoComplete="off"
          aria-invalid={!!error}
          aria-describedby={error ? "list-create-error" : undefined}
          data-testid="list-create-name"
        />
        <button type="submit" data-testid="list-create-submit">Add list</button>
      </div>
      {error && <ErrorAlert id="list-create-error" message={error} />}
    </form>
  );
}

type UserMenuProps = { user: User; onSignedOut: () => void; onError: (message: string) => void };

function UserMenu({ user, onSignedOut, onError }: UserMenuProps): ReactNode {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: Event): void => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("focusin", closeOutside);
    };
  }, [open]);

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== "Escape" || !open) return;
    setOpen(false);
    button.current?.focus();
  }

  async function onSignOut(): Promise<void> {
    try {
      await signOut();
      onSignedOut();
    } catch (failure) {
      onError(errorMessage(failure));
    }
  }

  return (
    <div className="user-menu" ref={root} onKeyDown={onKeyDown}>
      <button
        type="button"
        ref={button}
        aria-expanded={open}
        aria-controls="user-menu-panel"
        aria-label={`Account: ${user.name}`}
        onClick={() => setOpen(!open)}
        data-testid="user-menu"
      >
        {user.name}
      </button>
      <div id="user-menu-panel" className="menu-panel card" hidden={!open}>
        <p>{user.email}</p>
        <button type="button" onClick={() => void onSignOut()} data-testid="sign-out">Sign out</button>
      </div>
    </div>
  );
}

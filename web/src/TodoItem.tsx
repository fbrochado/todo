import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { completeTodo, deleteTodo, errorMessage, fetchTodo, reopenTodo, updateTodo } from "./api.ts";
import { changedFields, rebase, sameFields, toFields, type Fields } from "./draft.ts";
import type { Priority, SubtaskInput, Todo, TodoPayload } from "./types.ts";
import { ErrorAlert, formatDate, useAnnounce } from "./ui.tsx";

type Scope = "title" | "details" | "subtask" | "item";
type Problem = { scope: Scope; message: string; conflict: boolean };
type TitleDraft = { text: string; version: number };
type DetailsDraft = { base: Todo; fields: Fields };

/** State whose newest value is also readable from work that was queued earlier. */
function useLive<T>(initial: T): [T, (next: T) => void, React.RefObject<T>] {
  const [value, setValue] = useState(initial);
  const ref = useRef(initial);
  const [set] = useState(() => (next: T) => {
    ref.current = next;
    setValue(() => next);
  });
  return [value, set, ref];
}

type Props = { todo: Todo; onSaved: (todo: Todo) => void; onSettled: () => Promise<unknown> };

export function TodoItem({ todo, onSaved, onSettled }: Props): ReactNode {
  const announce = useAnnounce();
  const id = useId();
  const [title, setTitle, titleRef] = useLive<TitleDraft | null>(null);
  const [draft, setDraft, draftRef] = useLive<DetailsDraft | null>(null);
  const [subtaskTitle, setSubtaskTitle] = useState("");
  const [open, setOpen] = useState(false);
  const [pendingDone, setPendingDone] = useState<boolean | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const titleButton = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const subtaskInput = useRef<HTMLInputElement>(null);

  const latest = useRef(todo);
  useEffect(() => {
    latest.current = todo;
  }, [todo]);

  // One write at a time, so quick clicks don't conflict with each other.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  /** Takes over a saved todo. Drafts follow only this page's own change, never someone else's. */
  function accept(saved: Todo): void {
    latest.current = saved;
    const editing = titleRef.current;
    if (editing && saved.version === editing.version + 1) setTitle({ ...editing, version: saved.version });
    const details = draftRef.current;
    if (details && saved.version === details.base.version + 1) setDraft(rebase(details, saved));
    onSaved(saved);
  }

  async function write(scope: Scope, call: () => Promise<TodoPayload>): Promise<Todo | null> {
    setProblem(null);
    const work = queue.current.then(async () => {
      const { todo: saved, errors } = await call();
      const error = errors[0];
      if (error || !saved) {
        const conflict = error?.code === "CONFLICT";
        setProblem({
          scope,
          conflict,
          message: conflict
            ? "This todo was changed somewhere else. Reload it to continue; your text is kept."
            : error?.message ?? "The change could not be saved.",
        });
        return null;
      }
      accept(saved);
      return saved;
    });
    queue.current = work.catch(() => {});
    try {
      return await work;
    } catch (failure) {
      setProblem({ scope, conflict: false, message: errorMessage(failure) });
      return null;
    }
  }

  async function onReload(scope: Scope): Promise<void> {
    try {
      const fresh = await fetchTodo(todo.id);
      if (!fresh || fresh.deletedAt) {
        setProblem({ scope, conflict: false, message: "This todo was deleted somewhere else." });
        return;
      }
      if (titleRef.current) setTitle({ ...titleRef.current, version: fresh.version });
      if (draftRef.current) setDraft(rebase(draftRef.current, fresh));
      latest.current = fresh;
      onSaved(fresh);
      setProblem(null);
      announce(`Reloaded. The saved title is "${fresh.title}"; your text is kept.`);
      ({ title: titleInput, details: saveButton, subtask: subtaskInput, item: titleButton })[scope].current?.focus();
    } catch (failure) {
      setProblem({ scope, conflict: true, message: errorMessage(failure) });
    }
  }

  async function onToggle(done: boolean): Promise<void> {
    setPendingDone(done);
    const saved = await write("item", () => (done ? completeTodo(todo.id) : reopenTodo(todo.id)));
    if (saved) {
      announce(`"${saved.title}" ${done ? "completed" : "reopened"}.`);
      await onSettled();
    }
    setPendingDone(null);
  }

  async function onDelete(button: HTMLButtonElement): Promise<void> {
    // Safari doesn't focus a clicked button, and the row's focus decides where it goes next.
    button.focus();
    setProblem(null);
    try {
      const { errors } = await deleteTodo(todo.id);
      if (errors[0]) return setProblem({ scope: "item", conflict: false, message: errors[0].message });
      announce(`"${todo.title}" moved to the trash.`);
      await onSettled();
    } catch (failure) {
      setProblem({ scope: "item", conflict: false, message: errorMessage(failure) });
    }
  }

  const editing = title !== null;
  const wasEditing = useRef(false);
  useEffect(() => {
    if (editing) {
      titleInput.current?.focus();
      titleInput.current?.select();
    } else if (wasEditing.current) titleButton.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  function closeTitle(): void {
    setTitle(null);
    if (problem?.scope === "title") setProblem(null);
  }

  const saving = useRef(false);
  async function onSaveTitle(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!title || saving.current) return;
    if (title.text.trim() === latest.current.title) return closeTitle();
    if (!title.text.trim()) return setProblem({ scope: "title", conflict: false, message: "Enter a title." });
    saving.current = true;
    const { text } = title;
    const saved = await write("title", () => updateTodo(todo.id, { title: text }, titleRef.current?.version ?? latest.current.version));
    saving.current = false;
    if (!saved) return;
    closeTitle();
    announce(`"${saved.title}" saved.`);
    await onSettled();
  }

  async function onSaveDetails(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (saving.current) return;
    const sent = draftRef.current;
    const input = sent ? changedFields(sent.fields, sent.base) : {};
    if (!sent || Object.keys(input).length === 0) {
      setDraft(null);
      announce("No changes to save.");
      return;
    }
    saving.current = true;
    const saved = await write("details", () => updateTodo(todo.id, input, draftRef.current?.base.version ?? latest.current.version));
    saving.current = false;
    if (!saved) return;
    // Anything typed while saving stays as a new draft.
    if (draftRef.current && sameFields(draftRef.current.fields, sent.fields)) setDraft(null);
    announce(`"${saved.title}" saved.`);
    await onSettled();
  }

  async function changeSubtasks(change: (subtasks: SubtaskInput[]) => SubtaskInput[], message: string): Promise<boolean> {
    const saved = await write("subtask", () => {
      const { subtasks, version } = latest.current;
      return updateTodo(todo.id, { subtasks: change(subtasks.map(({ id, title, done }) => ({ id, title, done }))) }, version);
    });
    if (saved) announce(message);
    return saved !== null;
  }

  async function onAddSubtask(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (saving.current) return;
    if (!subtaskTitle.trim()) return setProblem({ scope: "subtask", conflict: false, message: "Enter a title." });
    saving.current = true;
    const text = subtaskTitle;
    const added = await changeSubtasks((subtasks) => [...subtasks, { title: text, done: false }], `Subtask "${text.trim()}" added.`);
    saving.current = false;
    if (added) setSubtaskTitle((current) => (current === text ? "" : current));
    subtaskInput.current?.focus();
  }

  async function onRemoveSubtask(subtaskId: string, name: string): Promise<void> {
    if (await changeSubtasks((subtasks) => subtasks.filter((subtask) => subtask.id !== subtaskId), `Subtask "${name}" removed.`)) {
      subtaskInput.current?.focus();
    }
  }

  const fields = draft?.fields ?? toFields(todo);
  const edit = (part: Partial<Fields>): void => {
    const current = draftRef.current ?? { base: todo, fields: toFields(todo) };
    setDraft({ ...current, fields: { ...current.fields, ...part } });
  };
  const alertFor = (scope: Scope): ReactNode =>
    problem?.scope === scope && (
      <ErrorAlert
        id={`${id}-${scope}-error`}
        message={problem.message}
        action={problem.conflict ? { label: "Reload", testId: "conflict-reload", run: () => void onReload(scope) } : undefined}
      />
    );
  const invalid = (scope: Scope): { "aria-invalid": boolean; "aria-describedby": string | undefined } => ({
    "aria-invalid": problem?.scope === scope,
    "aria-describedby": problem?.scope === scope ? `${id}-${scope}-error` : undefined,
  });
  const doneCount = todo.subtasks.filter((subtask) => subtask.done).length;

  function onTitleKeyDown(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    event.preventDefault();
    closeTitle();
  }

  return (
    <li className="card todo" data-testid="todo-item" data-todo-id={todo.id} data-status={todo.status}>
      <div className="todo-row">
        <input
          type="checkbox"
          checked={pendingDone ?? todo.status === "COMPLETED"}
          onChange={(event) => void onToggle(event.target.checked)}
          aria-label={`Complete "${todo.title}"`}
          data-testid="todo-toggle"
        />
        <div className="grow todo-main">
          {title ? (
            <form className="inline" onSubmit={(event) => void onSaveTitle(event)} noValidate>
              <input
                ref={titleInput}
                value={title.text}
                onChange={(event) => setTitle({ ...title, text: event.target.value })}
                onKeyDown={onTitleKeyDown}
                aria-label={`Title of "${todo.title}"`}
                autoComplete="off"
                {...invalid("title")}
                data-testid="todo-edit-title"
              />
              <button type="submit" className="primary">Save title</button>
              <button type="button" onClick={closeTitle}>Cancel</button>
            </form>
          ) : (
            <button
              type="button"
              ref={titleButton}
              className="title"
              onClick={() => setTitle({ text: latest.current.title, version: latest.current.version })}
              title="Edit title"
              data-testid="todo-title"
            >
              {todo.title}
            </button>
          )}
          <div className="meta">
            {todo.priority !== "NORMAL" && <span className={`badge ${todo.priority.toLowerCase()}`}>{todo.priority === "HIGH" ? "High" : "Low"} priority</span>}
            {todo.dueDate && <span>Due <time dateTime={todo.dueDate}>{formatDate(todo.dueDate)}</time></span>}
            {todo.subtasks.length > 0 && <span>{doneCount} of {todo.subtasks.length} subtasks</span>}
            {todo.tags.map((tag) => <span key={tag} className="tag">#{tag}</span>)}
          </div>
        </div>
        <button type="button" aria-expanded={open} aria-controls={`${id}-details`} aria-label={`Details of "${todo.title}"`} onClick={() => setOpen(!open)} data-testid="todo-details">
          Details
        </button>
        <button type="button" className="danger" aria-label={`Delete "${todo.title}"`} onClick={(event) => void onDelete(event.currentTarget)} data-testid="todo-delete">
          Delete
        </button>
      </div>
      {alertFor("item")}
      {alertFor("title")}
      <div id={`${id}-details`} hidden={!open} className="details">
        {open && (
          <>
            <form className="fields" onSubmit={(event) => void onSaveDetails(event)} noValidate aria-label={`Details of "${todo.title}"`}>
              <label className="wide">
                Notes
                <textarea rows={3} value={fields.notes} onChange={(event) => edit({ notes: event.target.value })} {...invalid("details")} data-testid="todo-notes" />
              </label>
              <label>
                Priority
                <select value={fields.priority} onChange={(event) => edit({ priority: event.target.value as Priority })} data-testid="todo-priority">
                  <option value="LOW">Low</option>
                  <option value="NORMAL">Normal</option>
                  <option value="HIGH">High</option>
                </select>
              </label>
              <label>
                Due date
                <input type="date" value={fields.dueDate} onChange={(event) => edit({ dueDate: event.target.value })} data-testid="todo-due-date" />
              </label>
              <label>
                Tags, separated by commas
                <input value={fields.tags} onChange={(event) => edit({ tags: event.target.value })} autoComplete="off" data-testid="todo-tags" />
              </label>
              <div className="wide">
                {alertFor("details")}
                <button type="submit" ref={saveButton} className="primary" data-testid="todo-save">Save details</button>
              </div>
            </form>
            <div className="subtasks" role="group" aria-label={`Subtasks of "${todo.title}"`}>
              <h2>Subtasks</h2>
              <ul>
                {todo.subtasks.map((subtask) => (
                  <li key={subtask.id} data-testid="subtask-item" data-subtask-id={subtask.id}>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={subtask.done}
                        onChange={(event) => {
                          const done = event.target.checked;
                          void changeSubtasks(
                            (subtasks) => subtasks.map((other) => (other.id === subtask.id ? { ...other, done } : other)),
                            `Subtask "${subtask.title}" ${done ? "done" : "not done"}.`,
                          );
                        }}
                        data-testid="subtask-toggle"
                      />
                      {subtask.title}
                    </label>
                    <button type="button" aria-label={`Remove subtask "${subtask.title}"`} onClick={() => void onRemoveSubtask(subtask.id, subtask.title)} data-testid="subtask-delete">Remove</button>
                  </li>
                ))}
              </ul>
              <form onSubmit={(event) => void onAddSubtask(event)} noValidate>
                <label htmlFor={`${id}-subtask`}>New subtask</label>
                <div className="inline">
                  <input
                    id={`${id}-subtask`}
                    ref={subtaskInput}
                    value={subtaskTitle}
                    onChange={(event) => setSubtaskTitle(event.target.value)}
                    autoComplete="off"
                    {...invalid("subtask")}
                    data-testid="subtask-create-title"
                  />
                  <button type="submit" data-testid="subtask-create-submit">Add subtask</button>
                </div>
              </form>
              {alertFor("subtask")}
            </div>
          </>
        )}
      </div>
    </li>
  );
}

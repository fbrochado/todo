import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { deleteList, errorMessage, renameList } from "./api.ts";
import type { TodoListInfo } from "./types.ts";
import { ErrorAlert, useAnnounce } from "./ui.tsx";

type Props = {
  list: TodoListInfo;
  refreshLists: () => Promise<TodoListInfo[] | null>;
  onRenamed: (list: TodoListInfo) => void;
  onDeleted: (list: TodoListInfo) => Promise<void>;
};

/** The list's name, inline rename and delete with confirmation. */
export function ListHeader({ list, refreshLists, onRenamed, onDeleted }: Props): ReactNode {
  const announce = useAnnounce();
  const [draft, setDraft] = useState<{ name: string; version: number } | null>(null);
  const [error, setError] = useState<{ message: string; conflict: boolean } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const renameButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const busy = useRef(false);
  const editing = draft !== null;
  const wasEditing = useRef(false);

  useEffect(() => {
    if (editing) {
      input.current?.focus();
      input.current?.select();
    } else if (wasEditing.current) renameButton.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  function close(): void {
    setDraft(null);
    setError(null);
  }

  async function onSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!draft || busy.current) return;
    if (draft.name.trim() === list.name) return close();
    if (!draft.name.trim()) return setError({ conflict: false, message: "Enter a name." });
    busy.current = true;
    setError(null);
    try {
      const { list: renamed, errors } = await renameList(list.id, draft.name, draft.version);
      if (renamed && errors.length === 0) {
        onRenamed(renamed);
        close();
        announce(`List renamed to "${renamed.name}".`);
        void refreshLists();
      } else {
        const conflict = errors[0]?.code === "CONFLICT";
        setError({
          conflict,
          message: conflict ? "This list was changed somewhere else. Reload it to continue; your text is kept." : errors[0]?.message ?? "The list could not be renamed.",
        });
      }
    } catch (failure) {
      setError({ conflict: false, message: errorMessage(failure) });
    } finally {
      busy.current = false;
    }
  }

  async function onReload(): Promise<void> {
    const fresh = (await refreshLists())?.find((other) => other.id === list.id);
    if (!fresh) return;
    setDraft((current) => current && { ...current, version: fresh.version });
    setError(null);
    announce(`Reloaded. The saved name is "${fresh.name}"; your text is kept.`);
    input.current?.focus();
  }

  async function onDelete(): Promise<void> {
    if (busy.current) return;
    busy.current = true;
    setDeleteError(null);
    try {
      const { errors } = await deleteList(list.id);
      if (errors[0]) setDeleteError(errors[0].message);
      else {
        dialog.current?.close();
        await onDeleted(list);
      }
    } catch (failure) {
      setDeleteError(errorMessage(failure));
    } finally {
      busy.current = false;
    }
  }

  return (
    <>
      <div className="page-head">
        {draft ? (
          <form className="inline grow" onSubmit={(event) => void onSubmit(event)} noValidate>
            <h1 className="sr-only">{list.name}</h1>
            <input
              ref={input}
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              onKeyDown={(event) => event.key === "Escape" && close()}
              aria-label="List name"
              aria-invalid={!!error}
              aria-describedby={error ? "list-rename-error" : undefined}
              data-testid="list-rename-name"
            />
            <button type="submit" className="primary">Save name</button>
            <button type="button" onClick={close}>Cancel</button>
          </form>
        ) : (
          <>
            <h1 className="grow">{list.name}</h1>
            <button type="button" ref={renameButton} onClick={() => setDraft({ name: list.name, version: list.version })} data-testid="list-rename">Rename list</button>
            <button type="button" className="danger" onClick={() => { setDeleteError(null); dialog.current?.showModal(); }} data-testid="list-delete">Delete list</button>
          </>
        )}
      </div>
      {error && (
        <ErrorAlert
          id="list-rename-error"
          message={error.message}
          action={error.conflict ? { label: "Reload", testId: "conflict-reload", run: () => void onReload() } : undefined}
        />
      )}
      <dialog ref={dialog} className="card" aria-labelledby="list-delete-heading" aria-describedby="list-delete-text">
        <h2 id="list-delete-heading">Delete "{list.name}"?</h2>
        <p id="list-delete-text">Its todos are deleted too. This can't be undone.</p>
        {deleteError && <ErrorAlert message={deleteError} />}
        <div className="actions">
          <button type="button" autoFocus onClick={() => dialog.current?.close()} data-testid="list-delete-cancel">Cancel</button>
          <button type="button" className="danger" onClick={() => void onDelete()} data-testid="list-delete-confirm">Delete</button>
        </div>
      </dialog>
    </>
  );
}

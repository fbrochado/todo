import {
  createContext, use, useEffect, useLayoutEffect, useRef,
  type MouseEvent, type ReactNode, type RefObject,
} from "react";
import { navigate } from "./router.ts";
import type { Todo } from "./types.ts";

/** Puts a message in the page's live region. */
export const Announce = createContext<(message: string) => void>(() => {});
export const useAnnounce = (): ((message: string) => void) => use(Announce);

type LinkProps = {
  to: string;
  children: ReactNode;
  className?: string;
  current?: boolean;
  testId?: string;
  data?: Record<`data-${string}`, string>;
};

/** A real link, so opening in a new tab still works. */
export function Link({ to, children, className, current, testId, data }: LinkProps): ReactNode {
  function onClick(event: MouseEvent): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(to);
  }
  return (
    <a href={to} onClick={onClick} className={className} aria-current={current ? "page" : undefined} data-testid={testId} {...data}>
      {children}
    </a>
  );
}

type AlertProps = { message: string; id?: string; testId?: string; action?: { label: string; testId?: string; run: () => void } };

export function ErrorAlert({ message, id, testId = "error-message", action }: AlertProps): ReactNode {
  return (
    <div role="alert" id={id} className="alert" data-testid={testId}>
      <span>{message}</span>
      {action && (
        <button type="button" onClick={action.run} data-testid={action.testId}>{action.label}</button>
      )}
    </div>
  );
}

export function Loading(): ReactNode {
  return <p className="loading" data-testid="loading">Loading…</p>;
}

export function useTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} · Demo Todo`;
  }, [title]);
}

type RowFocus = { container: RefObject<HTMLDivElement | null>; focusRow: (id: string) => void };

/**
 * When the row holding the focus disappears, moves the focus to its neighbour instead of losing it.
 * `focusRow` focuses a row now, or as soon as it is rendered.
 */
export function useRowFocus(items: Todo[], fallback: () => HTMLElement | null): RowFocus {
  const wanted = useRef<string | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const last = useRef<{ id: string; index: number } | null>(null);
  const rows = (): HTMLElement[] => [...(container.current?.querySelectorAll<HTMLElement>("[data-todo-id]") ?? [])];

  const control = (row: HTMLElement | undefined): HTMLElement | null | undefined => row?.querySelector<HTMLElement>("input, button");

  function focusRow(id: string): void {
    const row = rows().find((other) => other.dataset.todoId === id);
    wanted.current = row ? null : id;
    control(row)?.focus();
  }

  useEffect(() => {
    function onFocus(event: FocusEvent): void {
      const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-todo-id]") : null;
      const index = row ? rows().indexOf(row) : -1;
      last.current = row && index >= 0 ? { id: row.dataset.todoId ?? "", index } : null;
    }
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, []);

  useLayoutEffect(() => {
    if (wanted.current) focusRow(wanted.current);
    const lost = last.current;
    if (!lost || items.some((todo) => todo.id === lost.id)) return;
    last.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const left = rows();
    (control(left[Math.min(lost.index, left.length - 1)]) ?? fallback())?.focus();
  });
  return { container, focusRow };
}

/** "2026-01-16" as "16 Jan 2026"; anything else is shown as sent, so a contract break stays visible. */
export function formatDate(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${date}T00:00:00Z`));
}

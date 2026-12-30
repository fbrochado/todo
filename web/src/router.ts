import { useSyncExternalStore } from "react";
import type { SortDirection, TodoSort, TodoStatus } from "./types.ts";

const CHANGED = "app:navigate";

function subscribe(listener: () => void): () => void {
  window.addEventListener("popstate", listener);
  window.addEventListener(CHANGED, listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(CHANGED, listener);
  };
}

const currentUrl = (): string => window.location.pathname + window.location.search;

/** The current path and query, kept in step with the address bar. */
export function useUrl(): { path: string; query: string } {
  const [path = "/", query = ""] = useSyncExternalStore(subscribe, currentUrl).split("?");
  return { path, query };
}

export function navigate(url: string, options: { replace?: boolean } = {}): void {
  if (url === currentUrl()) return;
  window.history[options.replace ? "replaceState" : "pushState"](null, "", url);
  window.dispatchEvent(new Event(CHANGED));
}

export type View = {
  list: string | null;
  status: TodoStatus | null;
  search: string;
  sort: TodoSort;
  direction: SortDirection;
};

const SORTS: readonly TodoSort[] = ["POSITION", "DUE_DATE", "PRIORITY", "CREATED_AT"];

/** Reads the view from the query; unknown values fall back to the defaults. */
export function readView(query: string): View {
  const params = new URLSearchParams(query);
  const status = params.get("status");
  return {
    list: params.get("list"),
    status: status === "OPEN" || status === "COMPLETED" ? status : null,
    search: params.get("search") ?? "",
    sort: SORTS.find((sort) => sort === params.get("sort")) ?? "POSITION",
    direction: params.get("direction") === "DESC" ? "DESC" : "ASC",
  };
}

/** Address of a view, leaving defaults out. */
export function viewUrl(view: Partial<View>): string {
  const params = new URLSearchParams();
  if (view.list) params.set("list", view.list);
  if (view.status) params.set("status", view.status);
  if (view.search) params.set("search", view.search);
  if (view.sort && view.sort !== "POSITION") params.set("sort", view.sort);
  if (view.direction === "DESC") params.set("direction", "DESC");
  const query = params.toString();
  return query ? `/?${query}` : "/";
}

/** Where to go after signing in; only paths of this app are accepted. */
export function safeNext(query: string): string {
  const next = new URLSearchParams(query).get("next");
  if (!next) return "/";
  try {
    const url = new URL(next, window.location.origin);
    return url.origin === window.location.origin && url.pathname !== "/login" ? url.pathname + url.search : "/";
  } catch {
    return "/";
  }
}

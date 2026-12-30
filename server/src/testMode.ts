import { invalid } from "./errors.ts";

export const bugNames = [
  "stale-edit-accepted",
  "foreign-todo-visible",
  "search-ignores-notes",
  "complete-keeps-open",
  "contract-break",
  "slow",
  "server-error",
] as const;
export type Bug = (typeof bugNames)[number];

export function readBugs(names: string[], field: string): Set<Bug> {
  const unknown = names.filter((name) => !bugNames.includes(name as Bug));
  if (unknown.length) throw invalid(field, `Unknown bug: ${unknown.join(", ")}`);
  return new Set(names as Bug[]);
}

/** Clock and bug switches; both only change through the test routes. */
export class TestState {
  bugs: ReadonlySet<Bug> = new Set();
  frozenAt: Date | null = null;

  now = (): Date => (this.frozenAt ? new Date(this.frozenAt) : new Date());
}

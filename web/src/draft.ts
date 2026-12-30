import type { Priority, Todo, UpdateTodoInput } from "./types.ts";

/** What the details form shows, as text the user can edit. */
export type Fields = { notes: string; priority: Priority; dueDate: string; tags: string };

export function toFields(todo: Todo): Fields {
  return { notes: todo.notes ?? "", priority: todo.priority, dueDate: todo.dueDate ?? "", tags: formatTags(todo.tags) };
}

export function sameFields(a: Fields, b: Fields): boolean {
  return a.notes === b.notes && a.priority === b.priority && a.dueDate === b.dueDate && a.tags === b.tags;
}

/** Quotes a tag that holds a comma, as in CSV, so the text can be read back without splitting it. */
export function formatTags(tags: string[]): string {
  return tags.map((tag) => (tag.includes(",") || tag.startsWith('"') ? `"${tag.replaceAll('"', '""')}"` : tag)).join(", ");
}

export function parseTags(text: string): string[] {
  const tags = [...text.matchAll(/\s*(?:"((?:[^"]|"")*)"\s*(?=,|$)|([^,]*))(?:,|$)/g)].map(
    ([, quoted, plain = ""]) => (quoted?.replaceAll('""', '"') ?? plain).trim(),
  );
  return [...new Set(tags.filter(Boolean))];
}

const sameTags = (a: string[], b: string[]): boolean => a.length === b.length && a.every((tag, index) => tag === b[index]);

/** Only what the user changed, so an update never rewrites the other fields. */
export function changedFields(fields: Fields, base: Todo): UpdateTodoInput {
  const saved = toFields(base);
  const input: UpdateTodoInput = {};
  if (fields.notes !== saved.notes) input.notes = fields.notes.trim() ? fields.notes : null;
  if (fields.priority !== saved.priority) input.priority = fields.priority;
  if (fields.dueDate !== saved.dueDate) input.dueDate = fields.dueDate || null;
  if (fields.tags !== saved.tags) {
    const tags = parseTags(fields.tags);
    if (!sameTags(tags, base.tags)) input.tags = tags;
  }
  return input;
}

/** Moves a draft to a newer stored todo: edited fields keep the user's text, the others follow the store. */
export function rebase(draft: { base: Todo; fields: Fields }, fresh: Todo): { base: Todo; fields: Fields } {
  const before = toFields(draft.base);
  const after = toFields(fresh);
  const pick = <K extends keyof Fields>(key: K): Fields[K] => (draft.fields[key] === before[key] ? after[key] : draft.fields[key]);
  return { base: fresh, fields: { notes: pick("notes"), priority: pick("priority"), dueDate: pick("dueDate"), tags: pick("tags") } };
}

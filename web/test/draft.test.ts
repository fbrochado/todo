import { expect, test } from "vitest";
import { changedFields, parseTags, rebase, toFields } from "../src/draft.ts";
import { readView, safeNext, viewUrl } from "../src/router.ts";
import type { Todo } from "../src/types.ts";
import { formatDate } from "../src/ui.tsx";

test("tags are trimmed and repeated ones dropped", () => {
  expect(parseTags(" a, b ,,a")).toEqual(["a", "b"]);
});

const todoWith = (tags: string[]): Todo => ({
  id: "t", listId: "l", title: "T", notes: null, status: "OPEN", priority: "NORMAL", dueDate: null, tags, subtasks: [], version: 1, deletedAt: null,
});

test("tags with commas or quotes survive the text field", () => {
  for (const tags of [["Paris, France"], ["a,b"], ["a", "b"], ['"quoted"'], ['say "hi", now', "x"], ['5" pipe'], ['"'], []]) {
    expect(parseTags(toFields(todoWith(tags)).tags)).toEqual(tags);
  }
});

test("an unfinished quote is ordinary text", () => {
  expect(parseTags('"Paris, France')).toEqual(['"Paris', "France"]);
});

test("editing the notes doesn't send the tags", () => {
  const todo = todoWith(["Paris, France"]);
  expect(changedFields({ ...toFields(todo), notes: "Pack" }, todo)).toEqual({ notes: "Pack" });
});

test("editing another tag keeps the one with a comma", () => {
  const todo = todoWith(["Paris, France", "work"]);
  const fields = toFields(todo);
  expect(changedFields({ ...fields, tags: fields.tags.replace("work", "home") }, todo)).toEqual({ tags: ["Paris, France", "home"] });
});

test("one tag with a comma differs from two tags", () => {
  const todo = todoWith(["a,b"]);
  expect(changedFields({ ...toFields(todo), tags: "a, b" }, todo)).toEqual({ tags: ["a", "b"] });
  expect(changedFields({ ...toFields(todo), tags: "a,b" }, todo)).toEqual({ tags: ["a", "b"] });
});

test("a reload that splits a tag elsewhere shows up in an untouched field", () => {
  const base = todoWith(["a,b"]);
  const draft = { base, fields: { ...toFields(base), notes: "Mine" } };
  expect(rebase(draft, { ...todoWith(["a", "b"]), version: 2 }).fields).toMatchObject({ notes: "Mine", tags: "a, b" });
});

test("a view survives the round trip through the address; unknown values fall back", () => {
  const view = { list: "l 1", status: "OPEN", search: "a&b", sort: "DUE_DATE", direction: "DESC" } as const;
  expect(readView(viewUrl(view).slice(2))).toEqual(view);
  expect(readView("sort=x&status=y&direction=z")).toEqual({ list: null, status: null, search: "", sort: "POSITION", direction: "ASC" });
});

test("only this app's paths are accepted after signing in", () => {
  expect(safeNext("next=%2Ftrash")).toBe("/trash");
  for (const next of ["//evil.test", "https://evil.test/", "/\\evil.test", "javascript:alert(1)", "/login"]) {
    expect(safeNext(`next=${encodeURIComponent(next)}`)).toBe("/");
  }
});

test("formats calendar dates and leaves anything else as sent", () => {
  expect(formatDate("2026-01-16")).toBe("16 Jan 2026");
  expect(formatDate("2026-01-16T00:00:00.000Z")).toBe("2026-01-16T00:00:00.000Z");
});

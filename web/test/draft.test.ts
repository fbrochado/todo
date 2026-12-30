import { expect, test } from "vitest";
import { parseTags } from "../src/draft.ts";
import { readView, safeNext, viewUrl } from "../src/router.ts";
import { formatDate } from "../src/ui.tsx";

test("tags are trimmed and repeated ones dropped", () => {
  expect(parseTags(" a, b ,,a")).toEqual(["a", "b"]);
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

import type { Document, WithId } from "mongodb";
import { invalid } from "./errors.ts";
import { priorities, type TodoDoc, type TodoQuery } from "./model.ts";

type KeyValue = string | number | Date | null;
interface SortKey {
  field: string;
  direction: 1 | -1;
  /** Reads the value back from a cursor; undefined when it can't be one. */
  decode: (value: unknown) => KeyValue | undefined;
}

const decodeInteger = (value: unknown): number | undefined => (Number.isSafeInteger(value) ? (value as number) : undefined);
const decodeText = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const decodeOptionalText = (value: unknown): string | null | undefined => (value === null ? null : decodeText(value));
const decodeDate = (value: unknown): Date | undefined => {
  const date = new Date(typeof value === "string" ? value : NaN);
  return Number.isNaN(date.getTime()) ? undefined : date;
};

/** Values that MongoDB must compute to sort by them. */
const computed: Partial<Record<TodoQuery["sort"], Document>> = {
  PRIORITY: { priorityRank: { $indexOfArray: [priorities, "$priority"] } },
  DUE_DATE: { undated: { $cond: [{ $eq: ["$dueDate", null] }, 1, 0] } },
};

function sortKeys({ sort, direction }: TodoQuery): SortKey[] {
  const way = direction === "ASC" ? 1 : -1;
  const keys: Record<TodoQuery["sort"], SortKey[]> = {
    POSITION: [{ field: "position", direction: way, decode: decodeInteger }],
    CREATED_AT: [{ field: "createdAt", direction: way, decode: decodeDate }],
    PRIORITY: [{ field: "priorityRank", direction: way, decode: decodeInteger }],
    // Todos without a date come last in both directions.
    DUE_DATE: [
      { field: "undated", direction: 1, decode: decodeInteger },
      { field: "dueDate", direction: way, decode: decodeOptionalText },
    ],
  };
  return [...keys[sort], { field: "_id", direction: way, decode: decodeText }];
}

const encode = (parts: unknown[]): string => Buffer.from(JSON.stringify(parts)).toString("base64url");

/** The cursor of a row: its sort, direction and sort values. */
export function cursorOf(row: WithId<TodoDoc>, query: TodoQuery): string {
  return encode([query.sort, query.direction, ...sortKeys(query).map(({ field }) => (row as Document)[field])]);
}

function readCursor(cursor: string, query: TodoQuery): KeyValue[] {
  const bad = invalid("cursor", "is not a cursor of this query");
  let parts: unknown;
  try {
    parts = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw bad;
  }
  const keys = sortKeys(query);
  // Encoding it again catches the characters that base64 decoding skips.
  if (!Array.isArray(parts) || parts.length !== keys.length + 2 || encode(parts) !== cursor) throw bad;
  const [sort, direction, ...values] = parts;
  if (sort !== query.sort || direction !== query.direction) throw bad;
  return keys.map(({ decode }, index) => {
    const value = decode(values[index]);
    if (value === undefined) throw bad;
    return value;
  });
}

/** Rows after the cursor: a later first key, or the same first key and a later second one, and so on. */
function after(cursor: string, query: TodoQuery): Document {
  const values = readCursor(cursor, query);
  const keys = sortKeys(query);
  return {
    $or: keys.map(({ field, direction }, index) => ({
      ...Object.fromEntries(keys.slice(0, index).map((key, before) => [key.field, values[before]])),
      [field]: { [direction === 1 ? "$gt" : "$lt"]: values[index] },
    })),
  };
}

/** One page plus one extra row, which tells whether there is a next page. */
export function pagePipeline(filter: Document, query: TodoQuery): Document[] {
  const fields = computed[query.sort];
  return [
    { $match: filter },
    ...(fields ? [{ $addFields: fields }] : []),
    ...(query.cursor === undefined ? [] : [{ $match: after(query.cursor, query) }]),
    { $sort: Object.fromEntries(sortKeys(query).map(({ field, direction }) => [field, direction])) },
    { $limit: query.limit + 1 },
  ];
}

import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { hashPassword } from "./auth.ts";
import { defaultMongoUrl } from "./config.ts";
import { connect, type Database } from "./db.ts";
import { notFound } from "./errors.ts";
import type { ListDoc, TodoDoc, UserDoc } from "./model.ts";

export const seedNames = ["empty", "default", "large"] as const;
export type SeedName = (typeof seedNames)[number];
export const demoPassword = "demo-password";
export const seedStart = "2026-01-15T12:00:00Z";

const seedUsers: Omit<UserDoc, "passwordHash">[] = [
  { _id: "user-ana", email: "ana@example.test", name: "Ana", role: "user" },
  { _id: "user-ben", email: "ben@example.test", name: "Ben", role: "user" },
  { _id: "user-admin", email: "admin@example.test", name: "Admin", role: "admin" },
];

interface Records {
  lists: ListDoc[];
  todos: TodoDoc[];
}

/** Lists and todos of one seed user. Each record is created one second after the previous one. */
function recordsOf(userId: string, seed: SeedName): Records {
  const records: Records = { lists: [], todos: [] };
  let clock = Date.parse(seedStart);
  const tick = (): Date => new Date((clock += 1000) - 1000);
  const list = (_id: string, name: string): void => {
    const now = tick();
    records.lists.push({ _id, ownerId: userId, name, version: 1, createdAt: now, updatedAt: now });
  };
  const todo = (_id: string, listId: string, title: string, more: Partial<TodoDoc> = {}): void => {
    const now = tick();
    records.todos.push({
      _id,
      ownerId: userId,
      listId,
      title,
      notes: null,
      status: "OPEN",
      priority: "NORMAL",
      dueDate: null,
      tags: [],
      subtasks: [],
      position: records.todos.filter((other) => other.listId === listId).length + 1,
      version: 1,
      createdAt: now,
      updatedAt: now,
      completedAt: more.status === "COMPLETED" ? now : null,
      deletedAt: null,
      ...more,
    });
  };

  if (seed === "empty") return records;
  if (userId === "user-ben") {
    list("list-ben", "Ben's list");
    todo("todo-ben-1", "list-ben", "Ben's private todo");
  }
  if (userId === "user-ana") {
    list("list-home", "Home");
    list("list-work", "Work");
    todo("todo-milk", "list-home", "Buy milk", { dueDate: "2026-01-16", tags: ["shopping"] });
    todo("todo-plants", "list-home", "Water the plants", { priority: "LOW" });
    todo("todo-rent", "list-home", "Pay the rent", { priority: "HIGH", dueDate: "2026-01-10", status: "COMPLETED", tags: ["money"] });
    todo("todo-report", "list-work", "Send the report", {
      priority: "HIGH",
      dueDate: "2026-01-20",
      tags: ["writing"],
      subtasks: [
        { id: "sub-draft", title: "Draft", done: true },
        { id: "sub-review", title: "Review", done: false },
      ],
    });
    todo("todo-old", "list-work", "Old idea", { priority: "LOW", deletedAt: new Date(clock) });
    if (seed === "large") {
      list("list-bulk", "Bulk");
      // Repeated priorities and dates, and some without a date, so every sort has ties.
      for (let n = 1; n <= 250; n++) {
        const number = String(n).padStart(3, "0");
        todo(`todo-bulk-${number}`, "list-bulk", `Bulk todo ${number}`, {
          priority: (["LOW", "NORMAL", "HIGH"] as const)[n % 3],
          dueDate: n % 4 === 0 ? null : `2026-02-${String((n % 28) + 1).padStart(2, "0")}`,
        });
      }
    }
  }
  return records;
}

/** The same user and seed id always give the same new id, so a reset of a test user keeps its ids. */
export function idFor(userId: string, seedId: string): string {
  const hex = createHash("sha256").update(`${userId}/${seedId}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Ana's data under the ids of another user. */
function copyFor(userId: string, seed: SeedName): Records {
  const { lists, todos } = recordsOf("user-ana", seed);
  const newId = (seedId: string): string => idFor(userId, seedId);
  return {
    lists: lists.map((list) => ({ ...list, _id: newId(list._id), ownerId: userId })),
    todos: todos.map((todo) => ({
      ...todo,
      _id: newId(todo._id),
      ownerId: userId,
      listId: newId(todo.listId),
      subtasks: todo.subtasks.map((subtask) => ({ ...subtask, id: newId(subtask.id) })),
    })),
  };
}

/** Seed ids and the ids a test user has instead. */
export function idMap(userId: string): Record<string, string> {
  const { lists, todos } = recordsOf("user-ana", "default");
  const ids = [...lists, ...todos].map(({ _id }) => _id).concat(todos.flatMap(({ subtasks }) => subtasks.map(({ id }) => id)));
  return { "user-ana": userId, ...Object.fromEntries(ids.map((id) => [id, idFor(userId, id)])) };
}

async function insert({ lists, todos }: Database, records: Records): Promise<void> {
  if (records.lists.length) await lists.insertMany(records.lists);
  if (records.todos.length) await todos.insertMany(records.todos);
}

let demoHash: Promise<string> | undefined;
export const demoPasswordHash = (): Promise<string> => (demoHash ??= hashPassword(demoPassword));

export async function resetAll(database: Database, seed: SeedName): Promise<void> {
  const passwordHash = await demoPasswordHash();
  await Promise.all([database.todos.deleteMany(), database.lists.deleteMany(), database.idempotencyKeys.deleteMany()]);
  // Seed users are replaced, not removed first, so open sessions survive a reset.
  await database.users.deleteMany({ _id: { $nin: seedUsers.map(({ _id }) => _id) } });
  for (const { _id, ...user } of seedUsers) await database.users.replaceOne({ _id }, { ...user, passwordHash }, { upsert: true });
  for (const { _id } of seedUsers) await insert(database, recordsOf(_id, seed));
}

export async function resetUser(database: Database, userId: string, seed: SeedName): Promise<void> {
  if (!(await database.users.findOne({ _id: userId }))) throw notFound("User");
  await database.todos.deleteMany({ ownerId: userId });
  await database.lists.deleteMany({ ownerId: userId });
  await database.idempotencyKeys.deleteMany({ "_id.ownerId": userId });
  await insert(database, seedUsers.some(({ _id }) => _id === userId) ? recordsOf(userId, seed) : copyFor(userId, seed));
}

/** Command line: `node server/src/seed.ts [empty|default|large] [--force]`; --force replaces existing data. */
async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { force: { type: "boolean" } } });
  const seed = seedNames.find((name) => name === (positionals[0] ?? "default"));
  if (!seed) throw new Error(`Unknown seed, use one of: ${seedNames.join(", ")}`);
  const database = await connect(process.env.MONGO_URL || defaultMongoUrl);
  try {
    if (!values.force && (await database.users.estimatedDocumentCount()) > 0) {
      throw new Error("The database has data; --force deletes it and seeds again");
    }
    await resetAll(database, seed);
    console.log(`Seeded: ${seed}`);
  } finally {
    await database.client.close();
  }
}

if (import.meta.main) {
  await main().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

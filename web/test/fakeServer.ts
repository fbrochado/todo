import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildSchema, graphql, GraphQLError } from "graphql";
import { vi } from "vitest";
import type { ErrorCode, Subtask, Todo, UpdateTodoInput } from "../src/types.ts";

// Every operation runs against the contract itself, so a wrong field or argument fails the test.
const schema = buildSchema(readFileSync(resolve(import.meta.dirname, "../../contracts/schema.graphql"), "utf8"));

type StoredTodo = Todo & { position: number; createdAt: string; updatedAt: string; completedAt: string | null };
type StoredList = { id: string; name: string; version: number; createdAt: string; updatedAt: string };
type Args = Record<string, any>;

const NOW = "2026-01-15T12:00:00.000Z";
const RANK = { LOW: 0, NORMAL: 1, HIGH: 2 };
const fail = (code: ErrorCode, message: string, field: string | null = null) => ({ errors: [{ code, message, field }] });

export type FakeServer = ReturnType<typeof startFakeServer>;

/** In-memory backend behind a stubbed fetch, with the rules of SPEC.md the web app relies on. */
export function startFakeServer(options: { signedIn?: boolean } = {}) {
  const user = { id: "user-ana", email: "ana@example.test", name: "Ana", role: "user" };
  let signedIn = options.signedIn ?? true;
  let nextId = 1;
  const lists: StoredList[] = ["home:Home", "work:Work"].map((entry) => {
    const [id = "", name = ""] = entry.split(":");
    return { id: `list-${id}`, name, version: 1, createdAt: NOW, updatedAt: NOW };
  });
  const todos: StoredTodo[] = [];
  const requests: { operation: string; variables: Args }[] = [];
  const failures: { operation: string; kind: "network" | "error" | "lost-answer" }[] = [];
  const keys = new Map<string, unknown>();
  const holds = new Map<string, Promise<void>>();

  function addTodo(todo: Partial<StoredTodo> & { title: string }): StoredTodo {
    const stored: StoredTodo = {
      id: `todo-${nextId++}`, listId: "list-home", notes: null, status: "OPEN", priority: "NORMAL", dueDate: null, tags: [],
      subtasks: [], version: 1, position: todos.length + 1, createdAt: NOW, updatedAt: NOW, completedAt: null, deletedAt: null, ...todo,
    };
    todos.push(stored);
    return stored;
  }
  addTodo({ id: "todo-milk", title: "Buy milk", dueDate: "2026-01-16", tags: ["shopping"] });
  addTodo({ id: "todo-plants", title: "Water the plants", priority: "LOW" });
  addTodo({ id: "todo-rent", title: "Pay the rent", priority: "HIGH", dueDate: "2026-01-10", status: "COMPLETED", tags: ["money"] });
  addTodo({
    id: "todo-report", listId: "list-work", title: "Send the report", priority: "HIGH", dueDate: "2026-01-20", tags: ["writing"],
    subtasks: [{ id: "sub-draft", title: "Draft", done: true }, { id: "sub-review", title: "Review", done: false }],
  });
  addTodo({ id: "todo-old", listId: "list-work", title: "Old idea", priority: "LOW", deletedAt: NOW });

  const live = (id: string) => todos.find((todo) => todo.id === id && !todo.deletedAt);
  const view = (list: StoredList) => ({
    ...list,
    openCount: todos.filter((todo) => todo.listId === list.id && todo.status === "OPEN" && !todo.deletedAt).length,
  });
  const badTitle = (title: unknown) => typeof title === "string" && (!title.trim() || title.trim().length > 200);

  function setStatus(id: string, status: Todo["status"]) {
    const todo = live(id);
    if (!todo) return fail("NOT_FOUND", "Todo not found");
    if (todo.status !== status) Object.assign(todo, { status, version: todo.version + 1 });
    return { todo: { ...todo }, errors: [] };
  }

  const root = {
    health: "ok",
    me: () => user,
    lists: () => lists.map(view).sort((a, b) => a.name.localeCompare(b.name)),
    list: ({ id }: Args) => lists.filter((list) => list.id === id).map(view)[0] ?? null,
    todo: ({ id }: Args) => todos.find((todo) => todo.id === id) ?? null,
    todos: ({ filter = {}, sort, direction, first, after }: Args) => {
      const search = filter.search?.toLowerCase();
      const found = todos.filter((todo) =>
        !!todo.deletedAt === !!filter.deleted &&
        (!filter.listId || todo.listId === filter.listId) &&
        (!filter.status || todo.status === filter.status) &&
        (!search || `${todo.title}\n${todo.notes ?? ""}`.toLowerCase().includes(search)));
      const sign = direction === "DESC" ? -1 : 1;
      found.sort((a, b) => {
        if (sort === "PRIORITY") return sign * (RANK[a.priority] - RANK[b.priority]) || a.id.localeCompare(b.id);
        if (sort === "DUE_DATE") {
          if (!a.dueDate || !b.dueDate) return Number(!a.dueDate) - Number(!b.dueDate);
          return sign * a.dueDate.localeCompare(b.dueDate);
        }
        return sign * (a.position - b.position);
      });
      const start = after ? found.findIndex((todo) => todo.id === after) + 1 : 0;
      const page = found.slice(start, start + first);
      return {
        edges: page.map((node) => ({ cursor: node.id, node })),
        pageInfo: { hasNextPage: start + first < found.length, endCursor: page.at(-1)?.id ?? null },
        totalCount: found.length,
      };
    },
    createList: ({ name }: Args) => {
      if (!name.trim()) return fail("VALIDATION", "Name is required", "name");
      const list = { id: `list-${nextId++}`, name: name.trim(), version: 1, createdAt: NOW, updatedAt: NOW };
      lists.push(list);
      return { list: view(list), errors: [] };
    },
    renameList: ({ id, name, expectedVersion }: Args) => {
      const list = lists.find((other) => other.id === id);
      if (!list) return fail("NOT_FOUND", "List not found");
      if (!name.trim()) return fail("VALIDATION", "Name is required", "name");
      if (list.version !== expectedVersion) return { list: view(list), ...fail("CONFLICT", "Stale version") };
      Object.assign(list, { name: name.trim(), version: list.version + 1 });
      return { list: view(list), errors: [] };
    },
    deleteList: ({ id }: Args) => {
      lists.splice(lists.findIndex((list) => list.id === id), 1);
      return { id, errors: [] };
    },
    createTodo: ({ input, idempotencyKey }: Args) => {
      if (badTitle(input.title)) return fail("VALIDATION", "title is too long", "title");
      const known = keys.get(idempotencyKey);
      if (known) return known;
      const payload = { todo: { ...addTodo({ listId: input.listId, title: input.title.trim() }) }, errors: [] };
      if (idempotencyKey) keys.set(idempotencyKey, payload);
      return payload;
    },
    updateTodo: ({ id, input, expectedVersion }: { id: string; input: UpdateTodoInput; expectedVersion: number }) => {
      const todo = live(id);
      if (!todo) return fail("NOT_FOUND", "Todo not found");
      if (badTitle(input.title)) return fail("VALIDATION", "title is too long", "title");
      if (input.subtasks?.some((subtask) => badTitle(subtask.title))) return fail("VALIDATION", "Subtask title is required", "subtasks");
      if (todo.version !== expectedVersion) return { todo: { ...todo }, ...fail("CONFLICT", "Stale version") };
      const subtasks = input.subtasks?.map((subtask): Subtask => ({ ...subtask, id: subtask.id ?? `sub-${nextId++}`, title: subtask.title.trim() }));
      Object.assign(todo, input, input.title && { title: input.title.trim() }, subtasks && { subtasks }, { version: todo.version + 1 });
      return { todo: { ...todo }, errors: [] };
    },
    completeTodo: ({ id }: Args) => setStatus(id, "COMPLETED"),
    reopenTodo: ({ id }: Args) => setStatus(id, "OPEN"),
    deleteTodo: ({ id }: Args) => {
      const todo = todos.find((other) => other.id === id);
      if (!todo) return fail("NOT_FOUND", "Todo not found");
      todo.deletedAt = NOW;
      return { id, errors: [] };
    },
    restoreTodo: ({ id }: Args) => {
      const todo = todos.find((other) => other.id === id)!;
      todo.deletedAt = null;
      return { todo: { ...todo }, errors: [] };
    },
    completeAll: ({ listId }: Args) => {
      const open = todos.filter((todo) => todo.listId === listId && todo.status === "OPEN" && !todo.deletedAt);
      open.forEach((todo) => setStatus(todo.id, "COMPLETED"));
      return { affected: open.length, errors: [] };
    },
    clearCompleted: ({ listId }: Args) => {
      const done = todos.filter((todo) => todo.listId === listId && todo.status === "COMPLETED" && !todo.deletedAt);
      done.forEach((todo) => (todo.deletedAt = NOW));
      return { affected: done.length, errors: [] };
    },
  };

  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  async function handle(path: string, init: RequestInit = {}): Promise<Response> {
    if (path === "/api/v1/session" && init.method === "POST") {
      const { password } = JSON.parse(String(init.body)) as { password: string };
      if (password !== "demo-password") return json({ title: "Unauthorized", status: 401, code: "UNAUTHENTICATED" }, 401);
      signedIn = true;
      return json({ token: "not-for-the-page", expiresIn: 3600, user });
    }
    if (path === "/api/v1/session" && init.method === "DELETE") {
      signedIn = false;
      return new Response(null, { status: 204 });
    }
    if (path !== "/graphql") return json({}, 404);

    const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Args };
    const operation = /(?:query|mutation) (\w+)/.exec(query)?.[1] ?? "";
    requests.push({ operation, variables });
    await holds.get(operation);
    if (!signedIn) return json({ data: null, errors: [{ message: "Sign in", extensions: { code: "UNAUTHENTICATED" } }] });
    const failure = failures.findIndex((entry) => entry.operation === operation);
    const kind = failure >= 0 ? failures.splice(failure, 1)[0]!.kind : null;
    if (kind === "network") throw new TypeError("Failed to fetch");
    if (kind === "error") return json({ data: null, errors: [new GraphQLError("secret stack")] }, 500);
    const result = await graphql({ schema, source: query, rootValue: root, variableValues: variables });
    if (result.errors) throw new Error(`Off contract: ${result.errors.map(String).join("; ")}`);
    if (kind === "lost-answer") throw new TypeError("Failed to fetch");
    return json(result);
  }

  vi.stubGlobal("fetch", vi.fn((path: string, init?: RequestInit) => handle(path, init)));

  return {
    lists,
    todos,
    requests,
    addTodo,
    todo: (id: string) => todos.find((todo) => todo.id === id)!,
    /** The next request of this operation fails. */
    failNext: (operation: string, kind: "network" | "error" | "lost-answer" = "error") => void failures.push({ operation, kind }),
    /** Keeps answers of an operation back until the returned function is called. */
    hold(operation: string): () => void {
      const { promise, resolve } = Promise.withResolvers<void>();
      holds.set(operation, promise);
      return () => {
        holds.delete(operation);
        resolve();
      };
    },
    endSession: () => void (signedIn = false),
  };
}

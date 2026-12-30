import type {
  BulkPayload, DeletePayload, ListPayload, SortDirection, Todo, TodoFilter, TodoListInfo, TodoPayload, TodoSort,
  UpdateTodoInput, User,
} from "./types.ts";

/** A request that failed as a whole; business errors come back as data instead. */
export class ApiError extends Error {
  readonly code: string;
  constructor(message: string, code = "INTERNAL") {
    super(message);
    this.code = code;
  }
}

const UNREACHABLE = "Can't reach the server. Check your connection and try again.";
const FAILED = "Something went wrong on the server. Try again.";

let onSignedOut: () => void = () => {};

/** Registers what happens when any request finds the session gone. */
export function setSignedOutHandler(handler: () => void): void {
  onSignedOut = handler;
}

export function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : FAILED;
}

async function send(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(path, { ...init, credentials: "same-origin" });
  } catch {
    throw new ApiError(UNREACHABLE, "UNREACHABLE");
  }
}

/** The server starts messages with the field name in lower case ("title is required"). */
function asSentence(_key: string, value: unknown): unknown {
  if (typeof value !== "object" || value === null || !("code" in value) || !("message" in value)) return value;
  const message = String(value.message);
  return { ...value, message: message.charAt(0).toUpperCase() + message.slice(1) };
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text, asSentence);
  } catch {
    return null;
  }
}

async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const response = await send("/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const body = parse(await response.text().catch(() => "")) as {
    data?: T | null;
    errors?: { message: string; extensions?: { code?: string } }[];
  } | null;
  const error = body?.errors?.[0];
  if (error) {
    const code = error.extensions?.code;
    if (code === "UNAUTHENTICATED") {
      onSignedOut();
      throw new ApiError("Your session has ended. Sign in again.", code);
    }
    // Server error texts are for logs; only codes the user can act on are shown as sent.
    throw new ApiError(code === "VALIDATION" || code === "FORBIDDEN" ? error.message : FAILED, code);
  }
  if (!response.ok || !body?.data) throw new ApiError(FAILED);
  return body.data;
}

export async function signIn(email: string, password: string): Promise<User> {
  const response = await send("/api/v1/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (response.ok) return ((await response.json()) as { user: User }).user;
  if (response.status === 401) throw new ApiError("Email or password is incorrect.", "UNAUTHENTICATED");
  if (response.status === 400) throw new ApiError("Enter a valid email address and your password.", "VALIDATION");
  throw new ApiError(FAILED);
}

export async function signOut(): Promise<void> {
  const response = await send("/api/v1/session", { method: "DELETE" });
  if (!response.ok) throw new ApiError(FAILED);
}

const LIST = "id name version openCount";
const TODO = `id listId title notes status priority dueDate tags subtasks { id title done } version deletedAt`;
const ERRORS = "errors { code message field }";

export async function fetchMe(): Promise<User> {
  return (await gql<{ me: User }>("query Me { me { id email name role } }")).me;
}

export async function fetchLists(): Promise<TodoListInfo[]> {
  return (await gql<{ lists: TodoListInfo[] }>(`query Lists { lists { ${LIST} } }`)).lists;
}

export async function fetchTodo(id: string): Promise<Todo | null> {
  return (await gql<{ todo: Todo | null }>(`query Todo($id: ID!) { todo(id: $id) { ${TODO} } }`, { id })).todo;
}

export type TodoQuery = { filter: TodoFilter; sort: TodoSort; direction: SortDirection };
export type TodoPage = { items: Todo[]; totalCount: number; endCursor: string | null; hasNextPage: boolean };

export const PAGE_SIZE = 20;
const MAX_PAGE = 100;

export async function fetchTodos(query: TodoQuery, first = PAGE_SIZE, after: string | null = null): Promise<TodoPage> {
  const { todos } = await gql<{
    todos: { edges: { node: Todo }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null }; totalCount: number };
  }>(
    `query Todos($filter: TodoFilter, $sort: TodoSort, $direction: SortDirection, $first: Int, $after: String) {
      todos(filter: $filter, sort: $sort, direction: $direction, first: $first, after: $after) {
        edges { node { ${TODO} } }
        pageInfo { hasNextPage endCursor }
        totalCount
      }
    }`,
    { ...query, first, after },
  );
  return { items: todos.edges.map((edge) => edge.node), totalCount: todos.totalCount, ...todos.pageInfo };
}

/** Reloads at least `count` todos, so a refresh keeps the pages the user already opened. */
export async function fetchTodoRange(query: TodoQuery, count: number): Promise<TodoPage> {
  let page = await fetchTodos(query, Math.min(Math.max(count, PAGE_SIZE), MAX_PAGE));
  while (page.hasNextPage && page.items.length < count) {
    const next = await fetchTodos(query, Math.min(count - page.items.length, MAX_PAGE), page.endCursor);
    if (next.items.length === 0) break;
    page = { ...next, items: mergeTodos(page.items, next.items) };
  }
  return page;
}

/** Appends a page, skipping todos that moved between pages meanwhile. */
export function mergeTodos(current: Todo[], added: Todo[]): Todo[] {
  const known = new Set(current.map((todo) => todo.id));
  return [...current, ...added.filter((todo) => !known.has(todo.id))];
}

export async function countCompleted(listId: string): Promise<number> {
  const { todos } = await gql<{ todos: { totalCount: number } }>(
    `query CompletedCount($listId: ID!) { todos(filter: { listId: $listId, status: COMPLETED }, first: 1) { totalCount } }`,
    { listId },
  );
  return todos.totalCount;
}

export async function createList(name: string): Promise<ListPayload> {
  return (await gql<{ createList: ListPayload }>(
    `mutation CreateList($name: String!) { createList(name: $name) { list { ${LIST} } ${ERRORS} } }`,
    { name },
  )).createList;
}

export async function renameList(id: string, name: string, expectedVersion: number): Promise<ListPayload> {
  return (await gql<{ renameList: ListPayload }>(
    `mutation RenameList($id: ID!, $name: String!, $expectedVersion: Int!) {
      renameList(id: $id, name: $name, expectedVersion: $expectedVersion) { list { ${LIST} } ${ERRORS} }
    }`,
    { id, name, expectedVersion },
  )).renameList;
}

export async function deleteList(id: string): Promise<DeletePayload> {
  return (await gql<{ deleteList: DeletePayload }>(
    `mutation DeleteList($id: ID!) { deleteList(id: $id) { id ${ERRORS} } }`,
    { id },
  )).deleteList;
}

export async function createTodo(listId: string, title: string, idempotencyKey: string): Promise<TodoPayload> {
  return (await gql<{ createTodo: TodoPayload }>(
    `mutation CreateTodo($input: CreateTodoInput!, $idempotencyKey: String) {
      createTodo(input: $input, idempotencyKey: $idempotencyKey) { todo { ${TODO} } ${ERRORS} }
    }`,
    { input: { listId, title }, idempotencyKey },
  )).createTodo;
}

export async function updateTodo(id: string, input: UpdateTodoInput, expectedVersion: number): Promise<TodoPayload> {
  return (await gql<{ updateTodo: TodoPayload }>(
    `mutation UpdateTodo($id: ID!, $input: UpdateTodoInput!, $expectedVersion: Int!) {
      updateTodo(id: $id, input: $input, expectedVersion: $expectedVersion) { todo { ${TODO} } ${ERRORS} }
    }`,
    { id, input, expectedVersion },
  )).updateTodo;
}

async function changeTodo(field: "completeTodo" | "reopenTodo" | "restoreTodo", id: string): Promise<TodoPayload> {
  const data = await gql<Record<string, TodoPayload>>(
    `mutation ChangeTodo($id: ID!) { ${field}(id: $id) { todo { ${TODO} } ${ERRORS} } }`,
    { id },
  );
  return data[field]!;
}
export const completeTodo = (id: string): Promise<TodoPayload> => changeTodo("completeTodo", id);
export const reopenTodo = (id: string): Promise<TodoPayload> => changeTodo("reopenTodo", id);
export const restoreTodo = (id: string): Promise<TodoPayload> => changeTodo("restoreTodo", id);

export async function deleteTodo(id: string): Promise<DeletePayload> {
  return (await gql<{ deleteTodo: DeletePayload }>(
    `mutation DeleteTodo($id: ID!) { deleteTodo(id: $id) { id ${ERRORS} } }`,
    { id },
  )).deleteTodo;
}

async function changeList(field: "completeAll" | "clearCompleted", listId: string): Promise<BulkPayload> {
  const data = await gql<Record<string, BulkPayload>>(
    `mutation ChangeList($listId: ID!) { ${field}(listId: $listId) { affected ${ERRORS} } }`,
    { listId },
  );
  return data[field]!;
}
export const completeAll = (listId: string): Promise<BulkPayload> => changeList("completeAll", listId);
export const clearCompleted = (listId: string): Promise<BulkPayload> => changeList("clearCompleted", listId);

/** Random key; crypto.randomUUID is missing when the app is served over plain http from another host. */
export function newKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

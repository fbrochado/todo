import { createHash, randomUUID } from "node:crypto";
import { type Filter, MongoServerError } from "mongodb";
import { hashPassword, sessionSeconds, type Tokens, verifyPassword } from "./auth.ts";
import { check, todoQueryDefaults } from "./contract.ts";
import type { Database } from "./db.ts";
import { AppError, invalid, notFound } from "./errors.ts";
import type {
  CreateTodoInput,
  List,
  ListDoc,
  Subtask,
  SubtaskInput,
  Todo,
  TodoDoc,
  TodoPage,
  TodoQuery,
  UpdateTodoInput,
  User,
  UserDoc,
} from "./model.ts";
import { cursorOf, pagePipeline } from "./paging.ts";
import type { Bug } from "./testMode.ts";

/** Who asks, and the bugs that are on for this request. */
export interface Caller {
  user: User;
  bugs: ReadonlySet<Bug>;
}

// GraphQL's Int and the validator's "int" end here.
const maxPosition = 2 ** 31 - 1;

export type Service = ReturnType<typeof createService>;

/** All rules, permissions and errors. REST and GraphQL only translate. */
export function createService(database: Database, tokens: Tokens, now: () => Date) {
  const { users, lists, todos, idempotencyKeys } = database;
  // Checked for unknown emails, so they take as long as a wrong password.
  const nobody = hashPassword(randomUUID());

  async function openCounts(filter: Filter<TodoDoc>): Promise<Map<string, number>> {
    const rows = await todos
      .aggregate<{ _id: string; count: number }>([
        { $match: { ...filter, status: "OPEN", deletedAt: null } },
        { $group: { _id: "$listId", count: { $sum: 1 } } },
      ])
      .toArray();
    return new Map(rows.map(({ _id, count }) => [_id, count]));
  }

  async function listView(list: ListDoc): Promise<List> {
    const counts = await openCounts({ ownerId: list.ownerId, listId: list._id });
    return toList(list, counts.get(list._id) ?? 0);
  }

  async function ownList({ user }: Caller, listId: string): Promise<ListDoc> {
    const list = await lists.findOne({ _id: listId, ownerId: user.id });
    if (!list) throw notFound("List");
    return list;
  }

  async function nextPosition(ownerId: string, listId: string): Promise<number> {
    const last = await todos.findOne({ ownerId, listId }, { sort: { position: -1 }, projection: { position: 1 } });
    return Math.min((last?.position ?? 0) + 1, maxPosition);
  }

  async function listExists(ownerId: string, listId: string): Promise<boolean> {
    return (await lists.findOne({ _id: listId, ownerId }, { projection: { _id: 1 } })) !== null;
  }

  /**
   * Takes a todo out of a list that was deleted during the move. False when it is no longer in that list: it was
   * deleted with the list or moved on, so the move counts as done.
   */
  async function undoMove(before: TodoDoc, moved: TodoDoc): Promise<boolean> {
    const { _id, ownerId, listId, position, version: _version, updatedAt: _updatedAt, ...content } = before;
    const lost = { _id, ownerId, listId: moved.listId };
    // The version still goes up: someone may have read the moved todo.
    const putBack = async (filter: Filter<TodoDoc>, fields: Partial<TodoDoc>): Promise<boolean> =>
      (await todos.updateOne(filter, { $set: { ...fields, updatedAt: now() }, $inc: { version: 1 } })).matchedCount > 0;
    const isNext = moved.version === before.version + 1;
    const undone =
      (isNext && (await putBack({ ...lost, version: moved.version }, { ...content, listId, position }))) ||
      // Edited since: keep that edit and change only the place.
      (await putBack(lost, { listId, position }));
    // The old list may be gone by now too; its todos go with it.
    if (undone && !(await listExists(ownerId, listId))) await todos.deleteOne({ _id, ownerId, listId });
    return undone;
  }

  /** The todo after a change that matched nothing: fine when it is already as asked. */
  async function unchanged(caller: Caller, id: string, asked: (todo: TodoDoc) => boolean): Promise<Todo> {
    const todo = await todos.findOne({ _id: id, ownerId: caller.user.id });
    if (!todo || !asked(todo)) throw notFound("Todo");
    return toTodo(todo, caller);
  }

  return {
    async signIn(input: unknown): Promise<{ token: string; expiresIn: number; user: User }> {
      check("signIn", input);
      const { email, password } = input as { email: string; password: string };
      const user = await users.findOne({ email: email.toLowerCase() });
      const matches = await verifyPassword(password, user?.passwordHash ?? (await nobody));
      if (!user || !matches) throw new AppError("UNAUTHENTICATED", "Wrong email or password");
      return { token: await tokens.sign(user._id), expiresIn: sessionSeconds, user: toUser(user) };
    },

    /** The signed-in user, or null. Read every time, so a removed user loses access. */
    async authenticate(token: string | null): Promise<User | null> {
      const id = token && (await tokens.verify(token));
      const user = id ? await users.findOne({ _id: id }) : null;
      return user && toUser(user);
    },

    async listUsers({ user }: Caller): Promise<User[]> {
      if (user.role !== "admin") throw new AppError("FORBIDDEN", "Only for admins");
      return (await users.find().sort({ email: 1 }).toArray()).map(toUser);
    },

    async listLists({ user }: Caller): Promise<List[]> {
      const found = await lists.find({ ownerId: user.id }).collation({ locale: "en" }).sort({ name: 1, _id: 1 }).toArray();
      const counts = await openCounts({ ownerId: user.id });
      return found.map((list) => toList(list, counts.get(list._id) ?? 0));
    },

    async getList(caller: Caller, id: string): Promise<List> {
      return listView(await ownList(caller, id));
    },

    async createList({ user }: Caller, input: unknown): Promise<List> {
      const { name } = checkName(input);
      const at = now();
      const list: ListDoc = { _id: randomUUID(), ownerId: user.id, name, version: 1, createdAt: at, updatedAt: at };
      await lists.insertOne(list);
      return toList(list, 0);
    },

    async renameList(caller: Caller, id: string, input: unknown, version: number): Promise<List> {
      const { name } = checkName(input);
      const list = await lists.findOneAndUpdate(
        { _id: id, ownerId: caller.user.id, ...versionFilter(caller, version) },
        { $set: { name, updatedAt: now() }, $inc: { version: 1 } },
        { returnDocument: "after" },
      );
      if (list) return listView(list);
      throw conflict({ list: await listView(await ownList(caller, id)) });
    },

    async deleteList(caller: Caller, id: string): Promise<void> {
      await ownList(caller, id);
      const ofList = { ownerId: caller.user.id, listId: id };
      await todos.deleteMany(ofList);
      await lists.deleteOne({ _id: id, ownerId: caller.user.id });
      // Todos created in or moved to it while the list was being deleted.
      await todos.deleteMany(ofList);
    },

    async completeAll(caller: Caller, listId: string): Promise<number> {
      await ownList(caller, listId);
      const open: Filter<TodoDoc> = { ownerId: caller.user.id, listId, status: "OPEN", deletedAt: null };
      if (caller.bugs.has("complete-keeps-open")) return todos.countDocuments(open);
      const at = now();
      const change = { $set: { status: "COMPLETED" as const, completedAt: at, updatedAt: at }, $inc: { version: 1 } };
      return (await todos.updateMany(open, change)).modifiedCount;
    },

    async clearCompleted(caller: Caller, listId: string): Promise<number> {
      await ownList(caller, listId);
      const at = now();
      const { modifiedCount } = await todos.updateMany(
        { ownerId: caller.user.id, listId, status: "COMPLETED", deletedAt: null },
        { $set: { deletedAt: at, updatedAt: at }, $inc: { version: 1 } },
      );
      return modifiedCount;
    },

    async listTodos(caller: Caller, input: Record<string, unknown>): Promise<TodoPage> {
      const raw = { ...todoQueryDefaults, ...input };
      check("todoQuery", raw);
      const query = raw as unknown as TodoQuery;
      const filter: Filter<TodoDoc> = { ownerId: caller.user.id, deletedAt: query.deleted ? { $ne: null } : null };
      if (query.listId !== undefined) filter.listId = query.listId;
      if (query.status) filter.status = query.status;
      if (query.priority) filter.priority = query.priority;
      if (query.tag !== undefined) filter.tags = query.tag.trim();
      if (query.dueBefore) filter.dueDate = { $lt: query.dueBefore };
      if (query.search) {
        // MongoDB can't search for this character.
        if (query.search.includes("\0")) throw invalid("search", "must not contain a null character");
        const match = { $regex: query.search.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"), $options: "i" };
        filter.$or = caller.bugs.has("search-ignores-notes") ? [{ title: match }] : [{ title: match }, { notes: match }];
      }
      const [rows, totalCount] = await Promise.all([
        todos.aggregate<TodoDoc>(pagePipeline(filter, query)).toArray(),
        todos.countDocuments(filter),
      ]);
      return {
        items: rows.slice(0, query.limit).map((row) => ({ todo: toTodo(row, caller), cursor: cursorOf(row, query) })),
        hasNextPage: rows.length > query.limit,
        totalCount,
      };
    },

    /** Also returns deleted todos. */
    async getTodo(caller: Caller, id: string): Promise<Todo> {
      const owner = caller.bugs.has("foreign-todo-visible") ? {} : { ownerId: caller.user.id };
      const todo = await todos.findOne({ _id: id, ...owner });
      if (!todo) throw notFound("Todo");
      return toTodo(todo, caller);
    },

    async createTodo(caller: Caller, input: unknown, key?: string): Promise<Todo> {
      const body = checkTodo<CreateTodoInput>("createTodo", input);
      check("createTodoHeaders", key === undefined ? {} : { "Idempotency-Key": key });
      if (caller.bugs.has("server-error")) throw new AppError("INTERNAL", "Something went wrong");

      const ownerId = caller.user.id;
      const keyId = key === undefined ? null : { ownerId, key };
      const bodyHash = createHash("sha256").update(canonical(body)).digest("hex");
      let entry = keyId && (await idempotencyKeys.findOne({ _id: keyId }));
      let todo = entry?.todo;
      if (!todo) {
        await ownList(caller, body.listId);
        const at = now();
        todo = {
          _id: randomUUID(),
          ownerId,
          listId: body.listId,
          title: body.title,
          notes: body.notes ?? null,
          status: "OPEN",
          priority: body.priority ?? "NORMAL",
          dueDate: body.dueDate ?? null,
          tags: body.tags ?? [],
          subtasks: toSubtasks(body.subtasks ?? []),
          position: await nextPosition(ownerId, body.listId),
          version: 1,
          createdAt: at,
          updatedAt: at,
          completedAt: null,
          deletedAt: null,
        };
        if (keyId) {
          // One of several requests at once saves its todo under the key; all of them then work with that one.
          // Real time, not the test clock: the TTL index compares it with the server's clock.
          entry = await saveKey({ _id: keyId, bodyHash, todo, stored: false, createdAt: new Date() });
          todo = entry.todo;
        }
      }
      if (entry && entry.bodyHash !== bodyHash) {
        throw new AppError("IDEMPOTENCY_MISMATCH", "This idempotency key was used with another body", [
          { field: "idempotencyKey", message: "was used with another body" },
        ]);
      }
      if (entry?.stored) return toTodo(todo, caller);

      await todos.insertOne(todo).catch(ignoreDuplicate);
      if (!(await listExists(ownerId, todo.listId))) {
        // The list was deleted meanwhile.
        await todos.deleteOne({ _id: todo._id, listId: todo.listId });
        if (keyId) await idempotencyKeys.deleteOne({ _id: keyId });
        throw notFound("List");
      }
      if (keyId) await idempotencyKeys.updateOne({ _id: keyId }, { $set: { stored: true } });
      return toTodo(todo, caller);
    },

    async updateTodo(caller: Caller, id: string, input: unknown, version: number): Promise<Todo> {
      const { subtasks, ...fields } = checkTodo<UpdateTodoInput>("updateTodo", input);
      if ((fields.position ?? 0) > maxPosition) throw invalid("position", `must be <= ${maxPosition}`);
      const ownerId = caller.user.id;
      const current = await todos.findOne({ _id: id, ownerId, deletedAt: null });
      if (!current) throw notFound("Todo");
      if (fields.listId !== undefined && fields.listId !== current.listId) {
        await ownList(caller, fields.listId);
        // Moved todos go last, like new ones.
        fields.position ??= await nextPosition(ownerId, fields.listId);
      }
      const todo = await todos.findOneAndUpdate(
        { _id: id, ownerId, deletedAt: null, ...versionFilter(caller, version) },
        { $set: { ...fields, ...(subtasks && { subtasks: toSubtasks(subtasks) }), updatedAt: now() }, $inc: { version: 1 } },
        { returnDocument: "after" },
      );
      if (todo) {
        const moved = todo.listId !== current.listId;
        if (moved && !(await listExists(ownerId, todo.listId)) && (await undoMove(current, todo))) throw notFound("List");
        return toTodo(todo, caller);
      }
      throw conflict({ todo: await unchanged(caller, id, ({ deletedAt }) => !deletedAt) });
    },

    async completeTodo(caller: Caller, id: string): Promise<Todo> {
      const at = now();
      const open: Filter<TodoDoc> = { _id: id, ownerId: caller.user.id, status: "OPEN", deletedAt: null };
      const completed = { status: "COMPLETED" as const, completedAt: at, updatedAt: at };
      if (caller.bugs.has("complete-keeps-open")) {
        const todo = await todos.findOne(open);
        if (todo) return toTodo({ ...todo, ...completed, version: todo.version + 1 }, caller);
      } else {
        const change = { $set: completed, $inc: { version: 1 } };
        const todo = await todos.findOneAndUpdate(open, change, { returnDocument: "after" });
        if (todo) return toTodo(todo, caller);
      }
      return unchanged(caller, id, ({ deletedAt }) => !deletedAt);
    },

    async reopenTodo(caller: Caller, id: string): Promise<Todo> {
      const todo = await todos.findOneAndUpdate(
        { _id: id, ownerId: caller.user.id, status: "COMPLETED", deletedAt: null },
        { $set: { status: "OPEN", completedAt: null, updatedAt: now() }, $inc: { version: 1 } },
        { returnDocument: "after" },
      );
      return todo ? toTodo(todo, caller) : unchanged(caller, id, ({ deletedAt }) => !deletedAt);
    },

    async deleteTodo(caller: Caller, id: string): Promise<void> {
      const at = now();
      const { matchedCount } = await todos.updateOne(
        { _id: id, ownerId: caller.user.id, deletedAt: null },
        { $set: { deletedAt: at, updatedAt: at }, $inc: { version: 1 } },
      );
      if (!matchedCount) await unchanged(caller, id, () => true);
    },

    async restoreTodo(caller: Caller, id: string): Promise<Todo> {
      const todo = await todos.findOneAndUpdate(
        { _id: id, ownerId: caller.user.id, deletedAt: { $ne: null } },
        { $set: { deletedAt: null, updatedAt: now() }, $inc: { version: 1 } },
        { returnDocument: "after" },
      );
      return todo ? toTodo(todo, caller) : unchanged(caller, id, () => true);
    },
  };

  async function saveKey(entry: Parameters<typeof idempotencyKeys.insertOne>[0]) {
    const { _id, ...rest } = entry;
    const save = () =>
      idempotencyKeys.findOneAndUpdate({ _id }, { $setOnInsert: rest }, { upsert: true, returnDocument: "after" });
    // Two upserts at once can clash; the second try then finds the first one's entry.
    const saved = (await save().catch(ignoreDuplicate)) ?? (await save());
    if (!saved) throw new Error("The idempotency key was not saved");
    return saved;
  }
}

function ignoreDuplicate(error: unknown): undefined {
  if (!(error instanceof MongoServerError && error.code === 11000)) throw error;
}

function conflict(current: { list?: List; todo?: Todo }): AppError {
  return new AppError("CONFLICT", "It was changed by someone else", [], current);
}

function versionFilter({ bugs }: Caller, version: number): { version?: number } {
  return bugs.has("stale-edit-accepted") ? {} : { version };
}

function checkName(input: unknown): { name: string } {
  check("listName", input);
  const trimmed = { name: (input as { name: string }).name.trim() };
  check("listName", trimmed);
  return trimmed;
}

/** Checks the input as sent and again trimmed, which finds empty and repeated texts. */
function checkTodo<T extends UpdateTodoInput>(name: "createTodo" | "updateTodo", input: unknown): T {
  check(name, input);
  const body: T = { ...(input as T) };
  if (body.title !== undefined) body.title = body.title.trim();
  if (body.tags) body.tags = body.tags.map((tag) => tag.trim());
  if (body.subtasks) body.subtasks = body.subtasks.map((subtask) => ({ ...subtask, title: subtask.title.trim() }));
  check(name, body);
  const ids = (body.subtasks ?? []).flatMap(({ id }) => (id ? [id] : []));
  if (new Set(ids).size < ids.length) throw invalid("subtasks", "must not repeat an id");
  return body;
}

function toSubtasks(subtasks: SubtaskInput[]): Subtask[] {
  return subtasks.map(({ id, title, done }) => ({ id: id || randomUUID(), title, done: done ?? false }));
}

/** JSON with sorted keys, so the order of the fields doesn't matter. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1)))
      : inner,
  );
}

export function toUser({ _id, email, name, role }: UserDoc): User {
  return { id: _id, email, name, role };
}

function toList({ _id, name, version, createdAt, updatedAt }: ListDoc, openCount: number): List {
  return { id: _id, name, version, openCount, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString() };
}

function toTodo(todo: TodoDoc, { bugs }: Caller): Todo {
  const { _id, listId, title, notes, status, priority, dueDate, tags, subtasks, position, version } = todo;
  return {
    id: _id,
    listId,
    title,
    notes,
    status,
    priority,
    dueDate: dueDate && bugs.has("contract-break") ? `${dueDate}T00:00:00.000Z` : dueDate,
    tags,
    subtasks,
    position,
    version,
    createdAt: todo.createdAt.toISOString(),
    updatedAt: todo.updatedAt.toISOString(),
    completedAt: todo.completedAt?.toISOString() ?? null,
    deletedAt: todo.deletedAt?.toISOString() ?? null,
  };
}

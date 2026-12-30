import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { SignJWT } from "jose";
import { ifMatch, jwtSecret, type TestUser, useServer } from "./helpers.ts";

const server = useServer();
const stored = (id: string) => server.database.todos.findOne({ _id: id });
const create = async ({ token, ids }: TestUser, body: object = {}, headers: Record<string, string> = {}) =>
  server.call("createTodo", { token, body: { listId: ids["list-home"], title: "New", ...body }, headers });

describe("sessions", () => {
  it("accepts a bearer token or the cookie, and nothing that was changed or has expired", async () => {
    const signIn = await server.call("signIn", { body: { email: "ana@example.test", password: "demo-password" } });
    assert.equal(signIn.body.expiresIn, 3600);
    const cookie = signIn.headers.get("set-cookie")!;
    assert.match(cookie, /^session=.+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=3600$/);
    const session = { cookie: cookie.split(";")[0]! };
    assert.equal((await server.call("me", { headers: session })).body.id, "user-ana");
    assert.equal((await server.graphql("{ me { id } }", {}, { headers: session })).me.id, "user-ana");
    assert.equal((await server.call("me", { token: signIn.body.token })).status, 200);

    const sign = (secret: string, expires: string) =>
      new SignJWT().setProtectedHeader({ alg: "HS256" }).setSubject("user-ana").setExpirationTime(expires).sign(new TextEncoder().encode(secret));
    assert.equal((await server.call("me", { token: await sign(jwtSecret, "1h") })).status, 200);
    assert.equal((await server.call("me", { token: await sign(jwtSecret, "-1s") })).status, 401);
    assert.equal((await server.call("me", { token: await sign("another", "1h") })).status, 401);
    assert.match((await server.call("signOut")).headers.get("set-cookie")!, /^session=;.*Max-Age=0$/);
  });

  it("answers the same for a wrong password and an unknown email", async () => {
    const wrong = await server.call("signIn", { body: { email: "ana@example.test", password: "x" } });
    const unknown = await server.call("signIn", { body: { email: "no@example.test", password: "x" } });
    assert.equal(wrong.status, 401);
    assert.deepEqual(wrong.body, unknown.body);
  });

  it("gives top-level GraphQL errors for signed-out callers and for users that aren't admins", async () => {
    assert.equal((await server.graphql("{ health }")).health, "ok");
    const signedOut = await server.rawGraphql('mutation { createList(name: "A") { list { id } } }');
    assert.equal(signedOut.body.errors[0].extensions.code, "UNAUTHENTICATED");
    const { token } = await server.user();
    const forbidden = await server.rawGraphql("{ users { id } }", {}, { token });
    assert.equal(forbidden.body.errors[0].extensions.code, "FORBIDDEN");
    assert.equal((await server.call("listUsers", { token })).status, 403);
  });
});

describe("ownership", () => {
  it("hides another user's lists and todos in both APIs, and changes nothing", async () => {
    const owner = await server.user();
    const { token, ids: own } = await server.user();
    const listId = owner.ids["list-home"]!;
    const todoId = owner.ids["todo-milk"]!;
    const before = await stored(todoId);
    const calls: [string, unknown?][] = [
      ["getList"], ["renameList", { name: "Mine" }], ["deleteList"], ["completeAll"], ["clearCompleted"], ["getTodo"],
      ["updateTodo", { title: "Mine" }], ["deleteTodo"], ["completeTodo"], ["reopenTodo"], ["restoreTodo"],
    ];
    for (const [id, body] of calls) {
      const reply = await server.call(id, { token, path: { listId, todoId }, body, ...ifMatch(1) });
      assert.equal(reply.status, 404, id);
      assert.equal(reply.body.code, "NOT_FOUND");
    }
    assert.equal((await server.call("createTodo", { token, body: { listId, title: "A" } })).status, 404);
    const move = { token, path: { todoId: own["todo-milk"]! }, body: { listId }, ...ifMatch(1) };
    assert.equal((await server.call("updateTodo", move)).status, 404);
    assert.equal((await server.call("listTodos", { token, query: { listId } })).body.totalCount, 0);

    const errors = "errors { code }";
    const data = await server.graphql(
      `mutation ($list: ID!, $todo: ID!) {
        renameList(id: $list, name: "A", expectedVersion: 1) { ${errors} } deleteList(id: $list) { ${errors} }
        completeAll(listId: $list) { ${errors} } clearCompleted(listId: $list) { ${errors} }
        createTodo(input: { listId: $list, title: "A" }) { ${errors} }
        updateTodo(id: $todo, input: { title: "A" }, expectedVersion: 1) { ${errors} }
        completeTodo(id: $todo) { ${errors} } reopenTodo(id: $todo) { ${errors} }
        deleteTodo(id: $todo) { ${errors} } restoreTodo(id: $todo) { ${errors} }
      }`,
      { list: listId, todo: todoId },
      { token },
    );
    for (const [name, payload] of Object.entries<any>(data)) assert.deepEqual(payload.errors, [{ code: "NOT_FOUND" }], name);
    const read = await server.graphql("query ($l: ID!, $t: ID!) { list(id: $l) { id } todo(id: $t) { id } }", { l: listId, t: todoId }, { token });
    assert.deepEqual(read, { list: null, todo: null });
    assert.deepEqual(await stored(todoId), before);
  });
});

describe("versions", () => {
  it("answers 428 without a version, 412 with an old one and 400 with a malformed one", async () => {
    const { token, ids } = await server.user();
    const path = { todoId: ids["todo-milk"]!, listId: ids["list-home"]! };
    for (const [id, body] of [["updateTodo", { title: "A" }], ["renameList", { name: "A" }]] as const) {
      const missing = await server.call(id, { token, path, body });
      assert.deepEqual([missing.status, missing.body.code], [428, "VERSION_REQUIRED"]);
      const updated = await server.call(id, { token, path, body, ...ifMatch(1) });
      assert.deepEqual([updated.status, updated.body.version], [200, 2]);
      const stale = await server.call(id, { token, path, body, ...ifMatch(1) });
      assert.deepEqual([stale.status, stale.body.code], [412, "CONFLICT"]);
      assert.equal((await server.call(id, { token, path, body, headers: { "if-match": "two" } })).status, 400);
    }
  });

  it("gives CONFLICT with the stored todo in GraphQL", async () => {
    const { token, ids } = await server.user();
    const update = `mutation ($id: ID!, $title: String!) {
      updateTodo(id: $id, input: { title: $title }, expectedVersion: 1) { todo { title version } errors { code } }
    }`;
    await server.graphql(update, { id: ids["todo-milk"], title: "First" }, { token });
    const { updateTodo } = await server.graphql(update, { id: ids["todo-milk"], title: "Second" }, { token });
    assert.deepEqual(updateTodo, { todo: { title: "First", version: 2 }, errors: [{ code: "CONFLICT" }] });
  });

  it("lets one of several edits of the same version win", async () => {
    const { token, ids } = await server.user();
    const path = { todoId: ids["todo-milk"]! };
    const edits = await Promise.all(
      Array.from({ length: 8 }, (_, n) => server.call("updateTodo", { token, path, body: { title: `T${n}` }, ...ifMatch(1) })),
    );
    assert.deepEqual(edits.map(({ status }) => status).sort(), [200, ...Array(7).fill(412)]);
  });

  it("changes nothing when a todo is already as asked", async () => {
    const { token, ids } = await server.user();
    const path = { todoId: ids["todo-milk"]! };
    for (const [id, version] of [
      ["reopenTodo", 1], ["restoreTodo", 1], ["completeTodo", 2], ["completeTodo", 2], ["reopenTodo", 3], ["reopenTodo", 3],
    ] as const) {
      assert.equal((await server.call(id, { token, path })).body.version, version, id);
    }
  });
});

describe("todos", () => {
  it("trims texts and refuses empty or repeated ones in both APIs", async () => {
    const user = await server.user();
    const { body } = await create(user, { title: "  Tea ", tags: [" a "], subtasks: [{ title: " s " }] });
    assert.deepEqual([body.title, body.tags, body.subtasks[0].title, body.subtasks[0].done], ["Tea", ["a"], "s", false]);
    const bad: [object, string][] = [
      [{ title: "  " }, "title"], [{ tags: [" "] }, "tags.0"], [{ tags: ["a", " a"] }, "tags"],
      [{ subtasks: [{ title: " " }] }, "subtasks.0.title"], [{ subtasks: [{ id: "1", title: "a" }, { id: "1", title: "b" }] }, "subtasks"],
      [{ title: "a".repeat(201) }, "title"], [{ dueDate: "2026-02-30" }, "dueDate"], [{ notes: "a".repeat(5001) }, "notes"],
    ];
    for (const [input, field] of bad) {
      const rest = await create(user, input);
      assert.deepEqual([rest.status, rest.body.errors[0].field], [400, field]);
      const { createTodo } = await server.graphql(
        "mutation ($input: CreateTodoInput!) { createTodo(input: $input) { todo { id } errors { code field } } }",
        { input: { listId: user.ids["list-home"], title: "A", ...input } },
        { token: user.token },
      );
      assert.deepEqual(createTodo, { todo: null, errors: [{ code: "VALIDATION", field }] });
    }
    assert.equal((await server.call("createList", { token: user.token, body: { name: "   " } })).status, 400);
  });

  it("adds new todos last and changes only the fields sent", async () => {
    const user = await server.user();
    const { body: first } = await create(user, { notes: "n", dueDate: "2026-03-01", tags: ["a"], priority: "HIGH" });
    const { body: second } = await create(user);
    assert.deepEqual([first.position, second.position], [4, 5]);
    const { updateTodo } = await server.graphql(
      `mutation ($id: ID!, $input: UpdateTodoInput!) {
        updateTodo(id: $id, input: $input, expectedVersion: 1) { todo { title notes dueDate priority tags } errors { code } }
      }`,
      { id: first.id, input: { notes: null, dueDate: null } },
      user,
    );
    assert.deepEqual(updateTodo.todo, { title: "New", notes: null, dueDate: null, priority: "HIGH", tags: ["a"] });
    const moved = await server.call("updateTodo", {
      ...user, path: { todoId: second.id }, body: { listId: user.ids["list-work"] }, ...ifMatch(1),
    });
    assert.deepEqual([moved.body.listId, moved.body.position], [user.ids["list-work"], 3]);
    const tooFar = { ...user, path: { todoId: second.id }, body: { position: 2 ** 31 }, ...ifMatch(2) };
    assert.equal((await server.call("updateTodo", tooFar)).status, 400);
  });

  it("sets completedAt only while completed", async () => {
    const { token, ids } = await server.user();
    const path = { todoId: ids["todo-milk"]! };
    const completed = (await server.call("completeTodo", { token, path })).body;
    assert.equal(completed.status, "COMPLETED");
    assert.equal(completed.completedAt, completed.updatedAt);
    assert.equal((await server.call("reopenTodo", { token, path })).body.completedAt, null);
  });

  it("deletes softly and restores", async () => {
    const { token, ids } = await server.user();
    const path = { todoId: ids["todo-milk"]! };
    const list = async (query: object) =>
      (await server.call("listTodos", { token, query: { ...query } })).body.items.map(({ id }: { id: string }) => id);
    assert.equal((await server.call("deleteTodo", { token, path })).status, 204);
    assert.equal((await server.call("deleteTodo", { token, path })).status, 204);
    const deleted = (await server.call("getTodo", { token, path })).body;
    assert.equal(deleted.version, 2);
    assert.ok(deleted.deletedAt);
    assert.ok(!(await list({})).includes(path.todoId));
    assert.deepEqual((await list({ deleted: true })).sort(), [path.todoId, ids["todo-old"]].sort());
    assert.equal((await server.call("updateTodo", { token, path, body: { title: "A" }, ...ifMatch(2) })).status, 404);
    assert.equal((await server.call("completeTodo", { token, path })).status, 404);
    assert.equal((await server.call("reopenTodo", { token, path })).status, 404);
    const restored = (await server.call("restoreTodo", { token, path })).body;
    assert.deepEqual([restored.deletedAt, restored.version], [null, 3]);
    assert.ok((await list({})).includes(path.todoId));
  });

  it("counts open todos, completes and clears a list, and deletes it with its todos", async () => {
    const { token, ids } = await server.user();
    const path = { listId: ids["list-home"]! };
    const openCount = async () => (await server.call("getList", { token, path })).body.openCount;
    assert.equal(await openCount(), 2);
    assert.equal((await server.call("completeAll", { token, path })).body.affected, 2);
    assert.equal((await server.call("completeAll", { token, path })).body.affected, 0);
    assert.equal(await openCount(), 0);
    assert.equal((await server.call("clearCompleted", { token, path })).body.affected, 3);
    assert.equal((await stored(ids["todo-milk"]!))?.version, 3);
    assert.equal((await server.call("deleteList", { token, path })).status, 204);
    assert.equal((await server.call("deleteList", { token, path })).status, 404);
    assert.equal(await server.database.todos.countDocuments({ listId: path.listId }), 0);
  });
});

describe("filters", () => {
  it("finds todos by every filter", async () => {
    const user = await server.user();
    const { token, ids } = user;
    await create(user, { title: "50% (off)", notes: "Ask MILKMAN" });
    const titles = async (query: Record<string, unknown>) =>
      (await server.call("listTodos", { token, query })).body.items.map(({ title }: { title: string }) => title);
    assert.deepEqual(await titles({ listId: ids["list-work"] }), ["Send the report"]);
    assert.deepEqual(await titles({ status: "COMPLETED" }), ["Pay the rent"]);
    assert.deepEqual(await titles({ priority: "LOW" }), ["Water the plants"]);
    assert.deepEqual(await titles({ tag: "money" }), ["Pay the rent"]);
    assert.deepEqual(await titles({ dueBefore: "2026-01-16" }), ["Pay the rent"]);
    assert.deepEqual(await titles({ search: "milk" }), ["Buy milk", "50% (off)"]);
    assert.deepEqual(await titles({ search: "% (O" }), ["50% (off)"]);
    assert.deepEqual(await titles({ search: ".*" }), []);
    assert.deepEqual(await titles({ sort: "PRIORITY", direction: "DESC", limit: 2 }).then((found: string[]) => found.sort()), ["Pay the rent", "Send the report"]);
    assert.equal((await server.call("listTodos", { token, query: { search: "\0" } })).status, 400);
    const { todos } = await server.graphql(
      '{ todos(filter: { search: "MILK", status: null, deleted: null }, first: 1) { totalCount pageInfo { hasNextPage } } }', {}, { token },
    );
    assert.deepEqual(todos, { totalCount: 2, pageInfo: { hasNextPage: true } });
    const bad = await server.rawGraphql("{ todos(first: 101) { totalCount } }", {}, { token });
    assert.equal(bad.body.errors[0].extensions.code, "VALIDATION");
  });
});

describe("idempotency keys", () => {
  it("replays the first response and refuses another body", async () => {
    const user = await server.user();
    const key = { "idempotency-key": randomUUID() };
    const first = await create(user, { tags: ["a"] }, key);
    await server.call("updateTodo", { ...user, path: { todoId: first.body.id }, body: { title: "Changed" }, ...ifMatch(1) });
    const replay = await create(user, { tags: ["a"] }, key);
    assert.deepEqual([replay.status, replay.body], [201, first.body]);
    const other = await create(user, { tags: ["b"] }, key);
    assert.deepEqual([other.status, other.body.code], [422, "IDEMPOTENCY_MISMATCH"]);

    const { createTodo } = await server.graphql(
      `mutation ($input: CreateTodoInput!, $key: String) {
        createTodo(input: $input, idempotencyKey: $key) { todo { id } errors { code field } }
      }`,
      { input: { listId: user.ids["list-home"], title: "Another" }, key: key["idempotency-key"] },
      user,
    );
    assert.deepEqual(createTodo, { todo: null, errors: [{ code: "VALIDATION", field: "idempotencyKey" }] });
    assert.equal((await create(await server.user(), {}, key)).status, 201, "keys belong to one user");
    assert.equal((await create(user, {}, { "idempotency-key": "a".repeat(101) })).status, 400);
  });

  it("creates one todo for requests at the same time", async () => {
    for (let round = 0; round < 10; round++) {
      const user = await server.user();
      const key = { "idempotency-key": randomUUID() };
      const title = `Once ${round}`;
      const [first, second] = await Promise.all([create(user, { title }, key), create(user, { title }, key)]);
      assert.deepEqual([first.status, second.status], [201, 201]);
      assert.deepEqual(first.body, second.body);
      assert.equal(await server.database.todos.countDocuments({ ownerId: user.id, title }), 1);
    }
  });

  it("does not use up the key when creating fails", async () => {
    const user = await server.user();
    const key = { "idempotency-key": randomUUID() };
    assert.equal((await create(user, { listId: "none" }, key)).status, 404);
    assert.equal((await create(user, {}, key)).status, 201);
  });
});

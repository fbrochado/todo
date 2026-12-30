import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { bugNames } from "../server/src/testMode.ts";
import { bug, ifMatch, type TestUser, useServer } from "./helpers.ts";

const server = useServer();
const setBugs = (bugs: string[]) => server.send("PUT", "/__test__/bugs", { body: { bugs } });
const setClock = (now: string | null) => server.send("PUT", "/__test__/clock", { body: { now } });
afterEach(async () => {
  await setBugs([]);
  await setClock(null);
});

/** Whether the bug shows, for a user with fresh data. */
type Shows = (user: TestUser, headers: Record<string, string>) => Promise<boolean>;
const shows: Record<(typeof bugNames)[number], Shows> = {
  "stale-edit-accepted": async ({ token, ids }, headers) => {
    const path = { todoId: ids["todo-milk"]!, listId: ids["list-home"]! };
    const rest = await server.call("updateTodo", { token, path, body: { title: "A" }, headers: { ...headers, ...ifMatch(9).headers } });
    const list = await server.call("renameList", { token, path, body: { name: "A" }, headers: { ...headers, ...ifMatch(9).headers } });
    const { updateTodo } = await server.graphql(
      'mutation ($id: ID!) { updateTodo(id: $id, input: { title: "B" }, expectedVersion: 9) { errors { code } } }',
      { id: path.todoId }, { token, headers },
    );
    return same([rest.status === 200, list.status === 200, updateTodo.errors.length === 0]);
  },
  "foreign-todo-visible": async ({ token }, headers) => {
    const rest = await server.call("getTodo", { token, path: { todoId: "todo-ben-1" }, headers });
    const { todo } = await server.graphql('{ todo(id: "todo-ben-1") { id } }', {}, { token, headers });
    return same([rest.status === 200, todo !== null]);
  },
  "search-ignores-notes": async ({ token, ids }, headers) => {
    await server.call("updateTodo", { token, path: { todoId: ids["todo-milk"]! }, body: { notes: "oat" }, ...ifMatch(1) });
    const rest = await server.call("listTodos", { token, query: { search: "oat" }, headers });
    const { todos } = await server.graphql('{ todos(filter: { search: "oat" }) { totalCount } }', {}, { token, headers });
    return same([rest.body.totalCount === 0, todos.totalCount === 0]);
  },
  "complete-keeps-open": async ({ token, ids }, headers) => {
    const kept = async (todoId: string): Promise<boolean> =>
      (await server.call("getTodo", { token, path: { todoId } })).body.status === "OPEN";
    const rest = await server.call("completeTodo", { token, path: { todoId: ids["todo-milk"]! }, headers });
    const { completeTodo } = await server.graphql(
      "mutation ($id: ID!) { completeTodo(id: $id) { todo { status } errors { code } } }", { id: ids["todo-plants"] }, { token, headers },
    );
    assert.deepEqual([rest.body.status, completeTodo.todo.status], ["COMPLETED", "COMPLETED"]);
    const all = await server.call("completeAll", { token, path: { listId: ids["list-work"]! }, headers });
    assert.equal(all.body.affected, 1);
    return same([await kept(ids["todo-milk"]!), await kept(ids["todo-plants"]!), await kept(ids["todo-report"]!)]);
  },
  "contract-break": async ({ token, ids }, headers) => {
    // Not call(): the answer is meant to break the contract.
    const rest = await server.send("GET", `/api/v1/todos/${ids["todo-milk"]}`, { token, headers });
    const { todo } = await server.graphql("query ($id: ID!) { todo(id: $id) { dueDate } }", { id: ids["todo-milk"] }, { token, headers });
    return same([rest.body.dueDate === "2026-01-16T00:00:00.000Z", todo.dueDate === "2026-01-16T00:00:00.000Z"]);
  },
  slow: async ({ token }, headers) => {
    const time = async (run: () => Promise<unknown>): Promise<number> => {
      const start = performance.now();
      await run();
      return performance.now() - start;
    };
    const times = await Promise.all([
      time(() => server.call("me", { token, headers })),
      time(() => server.graphql("{ me { id } }", {}, { token, headers })),
    ]);
    return same(times.map((ms) => ms >= 2990));
  },
  "server-error": async ({ token, ids }, headers) => {
    const body = { listId: ids["list-home"], title: "A" };
    // 500 is not in the contract, so this isn't call() either.
    const rest = await server.send("POST", "/api/v1/todos", { token, headers, body });
    const graphql = await server.rawGraphql(
      "mutation ($input: CreateTodoInput!) { createTodo(input: $input) { errors { code } } }", { input: body }, { token, headers },
    );
    return same([rest.status === 500 && rest.body.code === "INTERNAL", graphql.body.errors?.[0].extensions.code === "INTERNAL"]);
  },
};

/** Both APIs must behave alike. */
function same(results: boolean[]): boolean {
  assert.equal(new Set(results).size, 1, `Differs: ${results}`);
  return results[0]!;
}

describe("bug switches", () => {
  it("are off by default", async () => {
    assert.deepEqual((await server.send("GET", "/__test__/bugs")).body, { bugs: [], known: [...bugNames] });
  });

  for (const name of bugNames) {
    it(`${name}: off, by header and for everyone`, async () => {
      assert.equal(await shows[name](await server.user(), {}), false, "off");
      assert.equal(await shows[name](await server.user(), bug(name)), true, "header");
      assert.equal(await shows[name](await server.user(), {}), false, "off after the header");
      assert.deepEqual((await setBugs([name])).body.bugs, [name]);
      assert.equal(await shows[name](await server.user(), {}), true, "global");
      await setBugs([]);
      assert.equal(await shows[name](await server.user(), {}), false, "off again");
    });
  }

  it("take several names and refuse unknown ones", async () => {
    const { token } = await server.user();
    const both = await server.call("getTodo", { token, path: { todoId: "todo-ben-1" }, headers: bug("contract-break, foreign-todo-visible") });
    assert.equal(both.status, 200);
    assert.equal((await server.send("GET", "/api/v1/lists", { token, headers: bug("typo") })).status, 400);
    assert.equal((await setBugs(["typo"])).status, 400);
  });
});

describe("test routes", () => {
  it("reset one user without touching another, with the same ids", async () => {
    const [first, second] = [await server.user(), await server.user()];
    for (const { token, ids } of [first, second]) await server.call("deleteList", { token, path: { listId: ids["list-home"]! } });
    assert.equal((await server.send("POST", "/__test__/reset", { body: { seed: "default", userId: first.id } })).status, 204);
    assert.equal((await server.call("getTodo", { ...first, path: { todoId: first.ids["todo-milk"]! } })).body.title, "Buy milk");
    assert.equal((await server.call("getTodo", { ...second, path: { todoId: second.ids["todo-milk"]! } })).status, 404);
    assert.equal((await server.send("POST", "/__test__/reset", { body: { seed: "default", userId: "none" } })).status, 404);
    await server.send("POST", "/__test__/reset", { body: { seed: "empty", userId: first.id } });
    assert.deepEqual((await server.call("listLists", first)).body, []);
  });

  it("freeze the clock and return to real time", async () => {
    const { token } = await server.user();
    await setClock("2026-05-01T10:00:00Z");
    assert.equal((await server.call("createList", { token, body: { name: "A" } })).body.createdAt, "2026-05-01T10:00:00.000Z");
    assert.equal((await server.call("me", { token })).status, 200, "sessions ignore the test clock");
    await setClock(null);
    const { createdAt } = (await server.call("createList", { token, body: { name: "B" } })).body;
    assert.ok(Math.abs(Date.now() - Date.parse(createdAt)) < 60_000);
  });

  it("refuse bad bodies", async () => {
    for (const [method, path, body] of [
      ["POST", "reset", { seed: "huge" }], ["POST", "users", { email: "x", name: "A" }], ["PUT", "clock", { now: "noon" }], ["PUT", "bugs", {}],
      ["POST", "users", { email: "ana@example.test", name: "A" }],
    ] as const) {
      assert.equal((await server.send(method, `/__test__/${path}`, { body })).status, 400, path);
    }
  });

  // Last: it removes the users of the other tests.
  it("reset everything to the seed tables and turn bugs off", async () => {
    await setBugs(["contract-break"]);
    const resets = await Promise.all([1, 2, 3].map(() => server.send("POST", "/__test__/reset", { body: { seed: "default" } })));
    assert.deepEqual(resets.map(({ status }) => status), [204, 204, 204]);
    assert.deepEqual((await server.send("GET", "/__test__/bugs")).body.bugs, []);
    const rows = (await server.database.todos.find({ ownerId: "user-ana" }).toArray()).map((todo) =>
      [todo._id, todo.listId, todo.title, todo.priority, todo.dueDate, todo.status, todo.deletedAt !== null, todo.tags.join()].join("|"),
    );
    assert.deepEqual(rows.sort(), [
      "todo-milk|list-home|Buy milk|NORMAL|2026-01-16|OPEN|false|shopping",
      "todo-old|list-work|Old idea|LOW||OPEN|true|",
      "todo-plants|list-home|Water the plants|LOW||OPEN|false|",
      "todo-rent|list-home|Pay the rent|HIGH|2026-01-10|COMPLETED|false|money",
      "todo-report|list-work|Send the report|HIGH|2026-01-20|OPEN|false|writing",
    ]);
    const counts = async () => [
      await server.database.users.countDocuments(), await server.database.lists.countDocuments(), await server.database.todos.countDocuments(),
    ];
    assert.deepEqual(await counts(), [3, 3, 6]);
    await server.send("POST", "/__test__/reset", { body: { seed: "empty" } });
    assert.deepEqual(await counts(), [3, 0, 0]);
    await server.send("POST", "/__test__/reset", { body: { seed: "large" } });
    assert.deepEqual(await counts(), [3, 4, 256]);
  });
});

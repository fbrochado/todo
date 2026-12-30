import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isObjectType } from "graphql";
import { createSchema } from "graphql-yoga";
import { compile, operation, operations, typeDefs } from "../server/src/contract.ts";
import { createResolvers } from "../server/src/graphql.ts";
import type { Service } from "../server/src/service.ts";
import { ifMatch, useServer } from "./helpers.ts";

const server = useServer();

describe("REST answers match the OpenAPI file", () => {
  it("covers every operation with every success status", async () => {
    const { token, ids } = await server.user();
    const admin = (await server.user("admin")).token;
    const list = { listId: ids["list-home"]! };
    const todo = { todoId: ids["todo-milk"]! };

    await server.call("live");
    await server.call("ready");
    await server.call("signIn", { body: { email: "ana@example.test", password: "demo-password" } });
    await server.call("signOut");
    await server.call("me", { token });
    await server.call("listUsers", { token: admin });
    await server.call("listLists", { token });
    const created = (await server.call("createList", { token, body: { name: "New" } })).body;
    await server.call("getList", { token, path: list });
    await server.call("renameList", { token, path: { listId: created.id }, body: { name: "Newer" }, ...ifMatch(1) });
    await server.call("deleteList", { token, path: { listId: created.id } });
    await server.call("listTodos", { token });
    await server.call("createTodo", { token, body: { listId: list.listId, title: "A" } });
    await server.call("getTodo", { token, path: todo });
    await server.call("updateTodo", { token, path: todo, body: { notes: "n" }, ...ifMatch(1) });
    await server.call("completeTodo", { token, path: todo });
    await server.call("reopenTodo", { token, path: todo });
    await server.call("deleteTodo", { token, path: todo });
    await server.call("restoreTodo", { token, path: todo });
    await server.call("completeAll", { token, path: list });
    await server.call("clearCompleted", { token, path: list });

    const expected = operations.flatMap(({ id, spec }) =>
      Object.keys(spec.responses).filter((status) => status.startsWith("2")).map((status) => `${id} ${status}`),
    );
    assert.deepEqual(expected.filter((entry) => !server.checked.has(entry)), []);
  });

  it("answers 401 on every operation that needs a user, before looking at the request", async () => {
    for (const { id, public: isPublic } of operations) {
      if (isPublic) continue;
      const reply = await server.call(id, { path: { listId: "x", todoId: "x" }, headers: { "content-type": "application/json" } });
      assert.equal(reply.status, 401, id);
      assert.equal(reply.body.code, "UNAUTHENTICATED");
    }
  });

  it("answers 404 on every operation with an unknown id", async () => {
    const { token } = await server.user();
    const bodies: Record<string, unknown> = { renameList: { name: "A" }, updateTodo: { title: "A" } };
    for (const { id, path } of operations) {
      if (!path.includes("{")) continue;
      const reply = await server.call(id, { token, path: { listId: "none", todoId: "none" }, body: bodies[id], ...ifMatch(1) });
      assert.equal(reply.status, 404, id);
    }
  });
});

describe("REST requests are held to the OpenAPI file", () => {
  const cases: [string, unknown][] = [
    ["createList", {}],
    ["createList", { name: "" }],
    ["createList", { name: "a".repeat(100) }],
    ["createList", { name: "a".repeat(101) }],
    ["createList", { name: 1 }],
    ["createList", { name: "a", more: true }],
    ["createTodo", {}],
    ["createTodo", { title: "No list" }],
    ["createTodo", { title: "" }],
    ["createTodo", { title: "a".repeat(200) }],
    ["createTodo", { title: "a".repeat(201) }],
    ["createTodo", { title: "a", notes: null, dueDate: null }],
    ["createTodo", { title: "a", notes: "a".repeat(5000) }],
    ["createTodo", { title: "a", notes: "a".repeat(5001) }],
    ["createTodo", { title: "a", priority: "high" }],
    ["createTodo", { title: "a", dueDate: "2026-02-30" }],
    ["createTodo", { title: "a", dueDate: "2028-02-29" }],
    ["createTodo", { title: "a", tags: Array.from({ length: 20 }, (_, n) => `t${n}`) }],
    ["createTodo", { title: "a", tags: Array.from({ length: 21 }, (_, n) => `t${n}`) }],
    ["createTodo", { title: "a", tags: ["b", "b"] }],
    ["createTodo", { title: "a", tags: ["b".repeat(31)] }],
    ["createTodo", { title: "a", subtasks: Array.from({ length: 50 }, () => ({ title: "s" })) }],
    ["createTodo", { title: "a", subtasks: Array.from({ length: 51 }, () => ({ title: "s" })) }],
    ["createTodo", { title: "a", subtasks: [{ done: true }] }],
    ["createTodo", { title: "a", position: 1 }],
    ["updateTodo", {}],
    ["updateTodo", { title: null }],
    ["updateTodo", { position: 0 }],
    ["updateTodo", { position: -1 }],
    ["updateTodo", { position: 1.5 }],
    ["updateTodo", { version: 1 }],
    ["signIn", { email: "nobody", password: "x" }],
    ["signIn", { email: "a@example.test", password: "" }],
  ];

  it("accepts and refuses exactly what the schema does", async () => {
    const { token, ids } = await server.user();
    for (const [id, body] of cases) {
      const spec = operation(id).spec.requestBody;
      const schema = compile(
        spec.$ref ? { $ref: `${spec.$ref}/content/application~1json/schema` } : spec.content["application/json"].schema,
      );
      const sent = id === "createTodo" && (body as any).title !== undefined && (body as any).title !== "No list"
        ? { listId: ids["list-home"], ...(body as object) }
        : body;
      const created = id === "updateTodo" && (await server.call("createTodo", { token, body: { listId: ids["list-home"], title: "t" } })).body;
      const { status } = await server.call(id, { token, path: { todoId: created.id }, body: sent, ...ifMatch(1) });
      assert.equal(status !== 400, schema(sent), `${id} ${JSON.stringify(body).slice(0, 80)} gave ${status}`);
    }
  });

  it("refuses bad query parameters", async () => {
    const { token } = await server.user();
    const bad = {
      status: "DONE", priority: "1", dueBefore: "soon", deleted: "yes", sort: "TITLE", direction: "UP", limit: "0", cursor: "x",
      search: "a".repeat(201),
    };
    for (const [name, value] of Object.entries({ ...bad })) {
      const { status, body } = await server.call("listTodos", { token, query: { [name]: value } });
      assert.equal(status, 400, name);
      assert.equal(body.errors[0].field, name);
    }
    for (const limit of ["101", "1.5", "", "ten"]) {
      assert.equal((await server.call("listTodos", { token, query: { limit } })).status, 400, limit);
    }
    assert.equal((await server.send("GET", "/api/v1/todos?status=OPEN&status=COMPLETED", { token })).status, 400);
  });

  it("answers problems for broken JSON, another content type and unknown paths", async () => {
    const { token } = await server.user();
    assert.equal((await server.call("createList", { token, body: "{" })).status, 400);
    assert.equal((await server.call("createList", { token })).status, 400);
    assert.equal((await server.call("createList", { token, body: "a", headers: { "content-type": "text/plain" } })).status, 400);
    for (const [method, path] of [["GET", "/api/v1/nothing"], ["PUT", "/api/v1/lists"], ["GET", "/api/v1/lists/%zz"]] as const) {
      const { headers, body } = await server.send(method, path, { token });
      assert.match(headers.get("content-type")!, /^application\/problem\+json/, path);
      assert.ok(["NOT_FOUND", "VALIDATION"].includes(body.code), path);
    }
  });

  it("completes a todo when the JSON content type comes without a body", async () => {
    const { token, ids } = await server.user();
    const headers = { "content-type": "application/json" };
    assert.equal((await server.call("completeTodo", { token, path: { todoId: ids["todo-milk"]! }, headers })).status, 200);
  });
});

describe("GraphQL covers the SDL", () => {
  it("has a resolver for every query and mutation, and data for every other field", async () => {
    const resolvers = createResolvers({} as Service);
    const schema = createSchema({ typeDefs });
    for (const type of ["Query", "Mutation"] as const) {
      const declared = Object.keys(schema.getType(type) && (schema.getType(type) as any).getFields());
      assert.deepEqual(Object.keys(resolvers[type]).sort(), declared.sort());
    }
    // Selects every field of every object type, so a missing one fails as null or an error.
    const { token, ids } = await server.user("admin");
    const fieldsOf = (name: string): string => {
      const type = schema.getType(name);
      assert.ok(isObjectType(type));
      return Object.values(type.getFields())
        .map((field) => {
          const inner = String(field.type).replace(/[[\]!]/g, "");
          return isObjectType(schema.getType(inner)) ? `${field.name} { ${fieldsOf(inner)} }` : field.name;
        })
        .join(" ");
    };
    const data = await server.graphql(
      `query ($list: ID!, $todo: ID!) {
        health me { ${fieldsOf("User")} } users { ${fieldsOf("User")} } lists { ${fieldsOf("List")} }
        list(id: $list) { ${fieldsOf("List")} } todo(id: $todo) { ${fieldsOf("Todo")} } todos { ${fieldsOf("TodoConnection")} }
      }`,
      { list: ids["list-work"], todo: ids["todo-report"] },
      { token },
    );
    assert.equal(data.todo.subtasks.length, 2);
    assert.equal(data.todos.totalCount, 4);
    const rest = await server.call("getTodo", { token, path: { todoId: ids["todo-report"]! } });
    assert.deepEqual(data.todo, rest.body);
  });

  it("runs every mutation", async () => {
    const { token, ids } = await server.user();
    const todo = "{ todo { id version status } errors { code message field } }";
    const data = await server.graphql(
      `mutation ($home: ID!, $work: ID!, $milk: ID!) {
        createList(name: "New") { list { id name } errors { code } }
        renameList(id: $home, name: "House", expectedVersion: 1) { list { name version } errors { code } }
        createTodo(input: { listId: $home, title: "A" }) ${todo}
        updateTodo(id: $milk, input: { title: "Milk" }, expectedVersion: 1) ${todo}
        completeTodo(id: $milk) ${todo}
        reopenTodo(id: $milk) ${todo}
        deleteTodo(id: $milk) { id errors { code } }
        restoreTodo(id: $milk) ${todo}
        completeAll(listId: $home) { affected errors { code } }
        clearCompleted(listId: $home) { affected errors { code } }
        deleteList(id: $work) { id errors { code } }
      }`,
      { home: ids["list-home"], work: ids["list-work"], milk: ids["todo-milk"] },
      { token },
    );
    for (const [name, payload] of Object.entries<any>(data)) assert.deepEqual(payload.errors, [], name);
    assert.equal(data.restoreTodo.todo.version, 6);
    assert.equal(data.completeAll.affected, 3);
    assert.equal(data.clearCompleted.affected, 4);
  });
});

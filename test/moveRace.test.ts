import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ifMatch, type TestUser, useServer } from "./helpers.ts";

const server = useServer();
const update = `mutation ($id: ID!, $input: UpdateTodoInput!) {
  updateTodo(id: $id, input: $input, expectedVersion: 1) { todo { id } errors { code } }
}`;

const move = async (api: string, { token, ids }: TestUser, listId: string): Promise<string> => {
  const id = ids["todo-milk"]!;
  const body = { listId, title: "Moved" };
  if (api === "REST") return String((await server.call("updateTodo", { token, path: { todoId: id }, body, ...ifMatch(1) })).status);
  const { updateTodo } = await server.graphql(update, { id, input: body }, { token });
  return updateTodo.errors[0]?.code === "NOT_FOUND" ? "404" : "200";
};
const newList = async (token: string): Promise<string> => (await server.call("createList", { token, body: { name: "Target" } })).body.id;
const deleteList = async (token: string, listId: string): Promise<void> => {
  assert.equal((await server.call("deleteList", { token, path: { listId } })).status, 204);
};
const read = (user: TestUser) => server.database.todos.findOne({ _id: user.ids["todo-milk"]! });

/** Runs something right before and right after the next write of an update, where only a race would get in. */
function aroundNextWrite(before: () => Promise<unknown>, after: () => Promise<unknown> = async () => undefined): void {
  const { todos } = server.database;
  const original = todos.findOneAndUpdate;
  todos.findOneAndUpdate = (async (...args: Parameters<typeof original>) => {
    todos.findOneAndUpdate = original;
    await before();
    const result = await original.apply(todos, args);
    await after();
    return result;
  }) as typeof original;
}

describe("moving a todo while its new list is deleted", () => {
  for (const api of ["REST", "GraphQL"]) {
    it(`${api}: never leaves a todo in a deleted list`, async () => {
      const outcomes: Record<string, number> = {};
      for (let round = 0; round < 60; round++) {
        const user = await server.user();
        const target = await newList(user.token);
        const [moved] = await Promise.all([move(api, user, target), deleteList(user.token, target)]);
        const todo = await read(user);
        const place = !todo ? "gone" : todo.listId === target ? "lost" : `${todo.title} at home`;
        const outcome = `${moved} ${place}`;
        outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
      }
      // Either the move came first and the todo went with the list, or it was refused and nothing changed.
      const wrong = Object.keys(outcomes).filter((outcome) => !["200 gone", "404 Buy milk at home"].includes(outcome));
      assert.deepEqual(wrong, [], JSON.stringify(outcomes));
    });

    it(`${api}: puts the todo back as it was when the list went first`, async () => {
      const user = await server.user();
      const target = await newList(user.token);
      const before = await read(user);
      aroundNextWrite(() => deleteList(user.token, target));
      assert.equal(await move(api, user, target), "404");
      const after = await read(user);
      // Higher, so nobody can save over the version that was visible in between.
      assert.equal(after?.version, 3);
      assert.deepEqual({ ...after, version: 1, updatedAt: before?.updatedAt }, before);
    });
  }

  it("keeps a newer edit when it puts the todo back", async () => {
    const user = await server.user();
    const target = await newList(user.token);
    aroundNextWrite(
      () => deleteList(user.token, target),
      async () => {
        const edit = { token: user.token, path: { todoId: user.ids["todo-milk"]! }, body: { title: "Newer" }, ...ifMatch(2) };
        assert.equal((await server.call("updateTodo", edit)).status, 200);
      },
    );
    assert.equal(await move("REST", user, target), "404");
    const todo = await read(user);
    assert.deepEqual([todo?.title, todo?.listId, todo?.position, todo?.version], ["Newer", user.ids["list-home"], 1, 4]);
  });

  it("leaves a todo alone that a newer edit moved to another list", async () => {
    const user = await server.user();
    const target = await newList(user.token);
    const work = user.ids["list-work"]!;
    aroundNextWrite(
      () => deleteList(user.token, target),
      async () => {
        const edit = { token: user.token, path: { todoId: user.ids["todo-milk"]! }, body: { listId: work }, ...ifMatch(2) };
        assert.equal((await server.call("updateTodo", edit)).status, 200);
      },
    );
    assert.equal(await move("REST", user, target), "200");
    const todo = await read(user);
    assert.deepEqual([todo?.listId, todo?.version], [work, 3]);
  });

  it("deletes the todo when its old list is gone too", async () => {
    const user = await server.user();
    const target = await newList(user.token);
    aroundNextWrite(async () => {
      await deleteList(user.token, target);
      // Only the list: its todos were deleted before the todo was put back.
      await server.database.lists.deleteOne({ _id: user.ids["list-home"]! });
    });
    assert.equal(await move("REST", user, target), "404");
    assert.equal(await read(user), null);
  });
});

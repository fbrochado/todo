import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { type Todo, type TodoSort } from "../server/src/model.ts";
import { type TestUser, useServer } from "./helpers.ts";

const server = useServer();

const rank = { LOW: 0, NORMAL: 1, HIGH: 2 };
type Compare = (a: Todo, b: Todo) => number;
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** The expected order, written apart from the server's own. */
const compare: Record<TodoSort, (way: number) => Compare> = {
  POSITION: (way) => (a, b) => way * (a.position - b.position),
  CREATED_AT: (way) => (a, b) => way * compareText(a.createdAt, b.createdAt),
  PRIORITY: (way) => (a, b) => way * (rank[a.priority] - rank[b.priority]),
  DUE_DATE: (way) => (a, b) =>
    a.dueDate === null || b.dueDate === null
      ? Number(a.dueDate === null) - Number(b.dueDate === null)
      : way * compareText(a.dueDate, b.dueDate),
};

describe("cursor paging on the large seed", () => {
  let user: TestUser;
  before(async () => {
    user = await server.user();
    const { status } = await server.send("POST", "/__test__/reset", { body: { seed: "large", userId: user.id } });
    assert.equal(status, 204);
  });

  for (const sort of Object.keys(compare) as TodoSort[]) {
    for (const direction of ["ASC", "DESC"] as const) {
      it(`${sort} ${direction} has no gaps or repeats`, async () => {
        const way = direction === "ASC" ? 1 : -1;
        const items: Todo[] = [];
        let cursor: string | null = null;
        do {
          const query = { sort, direction, limit: 7, ...(cursor && { cursor }) };
          const { body } = await server.call("listTodos", { token: user.token, query });
          assert.equal(body.totalCount, 254);
          items.push(...body.items);
          cursor = body.nextCursor;
          assert.ok(items.length <= 254);
        } while (cursor);
        assert.equal(new Set(items.map(({ id }) => id)).size, 254);
        const order = compare[sort](way);
        assert.deepEqual(items, items.toSorted((a, b) => order(a, b) || way * compareText(a.id, b.id)));
      });
    }
  }

  it("pages the same way in GraphQL, from any edge", async () => {
    const page = `query ($first: Int, $after: String) {
      todos(sort: DUE_DATE, first: $first, after: $after) { edges { cursor node { id } } pageInfo { hasNextPage endCursor } }
    }`;
    const all = (await server.graphql(page, { first: 100 }, user)).todos;
    const next = (await server.graphql(page, { first: 10, after: all.edges[4].cursor }, user)).todos;
    assert.deepEqual(next.edges, all.edges.slice(5, 15));
    assert.equal(next.pageInfo.endCursor, all.edges[14].cursor);
    const empty = (await server.graphql('{ todos(filter: { search: "nothing" }) { edges { cursor } pageInfo { hasNextPage endCursor } } }', {}, user)).todos;
    assert.deepEqual(empty, { edges: [], pageInfo: { hasNextPage: false, endCursor: null } });
  });

  it("refuses malformed cursors", async () => {
    const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");
    const { nextCursor } = (await server.call("listTodos", { ...user, query: { limit: 1 } })).body;
    const bad = [
      "", "x", `${nextCursor}!`, encode({}), encode(["POSITION", "ASC", 1]), encode(["POSITION", "ASC", { $gt: 0 }, "a"]),
      encode(["POSITION", "DESC", 1, "a"]), encode(["DUE_DATE", "ASC", 0, "2026-01-01", "a"]),
    ];
    for (const cursor of bad) {
      const { status, body } = await server.call("listTodos", { ...user, query: { cursor } });
      assert.deepEqual([status, body.errors?.[0].field], [400, "cursor"], cursor);
    }
    const { body } = await server.rawGraphql('{ todos(after: "x") { totalCount } }', {}, user);
    assert.equal(body.errors[0].extensions.code, "VALIDATION");
  });
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.ts";
import { defaultMongoUrl } from "../server/src/config.ts";
import { compile, operation, resolve } from "../server/src/contract.ts";
import { connect, type Database } from "../server/src/db.ts";
import { resetAll } from "../server/src/seed.ts";

export const jwtSecret = "test-secret";

/** A database of its own per server, so test files can run at the same time. */
export function freshMongoUrl(): string {
  const url = new URL(process.env.MONGO_URL || defaultMongoUrl);
  url.pathname = `/demo_todo_test_${randomUUID().slice(0, 8)}`;
  return url.href;
}

export interface Reply {
  status: number;
  headers: Headers;
  body: any;
}
interface SendOptions {
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
}
export interface TestUser {
  id: string;
  token: string;
  ids: Record<string, string>;
}

export class Server {
  database!: Database;
  app!: FastifyInstance;
  url = "";
  /** Operations and statuses whose real answers matched the contract. */
  readonly checked = new Set<string>();

  async start(testMode: boolean, webFolder?: string): Promise<void> {
    const mongoUrl = freshMongoUrl();
    this.database = await connect(mongoUrl);
    await resetAll(this.database, "default");
    const config = { port: 0, mongoUrl, jwtSecret, testMode, production: false };
    this.app = buildApp(config, this.database, webFolder ? { webFolder } : {});
    this.url = await this.app.listen({ port: 0, host: "127.0.0.1" });
  }

  async stop(): Promise<void> {
    await this.app?.close();
    await this.database?.db.dropDatabase();
    await this.database?.client.close();
  }

  async send(method: string, path: string, { token, body, headers = {} }: SendOptions = {}): Promise<Reply> {
    const response = await fetch(this.url + path, {
      method,
      headers: {
        ...(token && { authorization: `Bearer ${token}` }),
        ...(body !== undefined && { "content-type": "application/json" }),
        ...headers,
      },
      ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    const isJson = /json/.test(response.headers.get("content-type") ?? "");
    return { status: response.status, headers: response.headers, body: isJson ? JSON.parse(text) : text };
  }

  /** Calls an operation by its id and checks the answer against the OpenAPI file. */
  async call(id: string, options: SendOptions & { path?: Record<string, string>; query?: Record<string, unknown> } = {}): Promise<Reply> {
    const { method, path } = operation(id);
    const query = new URLSearchParams(Object.entries(options.query ?? {}).map(([name, value]) => [name, String(value)]));
    const filled = path.replace(/\{(\w+)\}/g, (_match, name: string) => encodeURIComponent(options.path?.[name] ?? ""));
    const reply = await this.send(method, `${filled}${query.size ? `?${query}` : ""}`, options);
    assertContract(id, reply);
    this.checked.add(`${id} ${reply.status}`);
    return reply;
  }

  /** Runs a GraphQL operation; fails on top-level errors. */
  async graphql(query: string, variables: Record<string, unknown> = {}, options: SendOptions = {}): Promise<any> {
    const { status, body } = await this.rawGraphql(query, variables, options);
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.errors, undefined, JSON.stringify(body.errors));
    return body.data;
  }

  rawGraphql(query: string, variables: Record<string, unknown> = {}, options: SendOptions = {}): Promise<Reply> {
    return this.send("POST", "/graphql", { ...options, body: { query, variables } });
  }

  /** A user with a copy of Ana's data, so tests don't share any. */
  async user(role = "user"): Promise<TestUser> {
    const { status, body } = await this.send("POST", "/__test__/users", {
      body: { email: `${randomUUID()}@example.test`, name: "Test", role },
    });
    assert.equal(status, 201);
    return { id: body.user.id, token: body.token, ids: body.ids };
  }
}

/** Starts a server for the test file. */
export function useServer(testMode = true): Server {
  const server = new Server();
  before(() => server.start(testMode));
  after(() => server.stop());
  return server;
}

export function assertContract(id: string, { status, headers, body }: Reply): void {
  const declared = operation(id).spec.responses[status];
  assert.ok(declared, `${id} answered ${status}, which the contract doesn't list: ${JSON.stringify(body)}`);
  const response = resolve(declared);
  if (!response.content) {
    assert.equal(body, "", `${id} ${status} must have no body`);
    return;
  }
  const [type, { schema }] = Object.entries<any>(response.content)[0]!;
  assert.equal(headers.get("content-type")?.split(";")[0], type);
  if (response.headers?.ETag) assert.equal(headers.get("etag"), `"${body.version}"`);
  const validate = compile(schema);
  assert.ok(validate(body), `${id} ${status}: ${JSON.stringify(validate.errors)} in ${JSON.stringify(body)}`);
}

export const ifMatch = (version: number): { headers: Record<string, string> } => ({ headers: { "if-match": `"${version}"` } });
export const bug = (name: string): Record<string, string> => ({ "x-test-bug": name });

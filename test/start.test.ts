import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { connect } from "../server/src/db.ts";
import { freshMongoUrl, Server, useServer } from "./helpers.ts";

const main = fileURLToPath(new URL("../server/src/main.ts", import.meta.url));

/** Runs the real entry point until it exits, or stops it once it listens. */
async function start(env: Record<string, string>): Promise<{ code: number | null; output: string }> {
  const child = spawn(process.execPath, [main], { env: { PATH: process.env.PATH, PORT: "0", ...env } });
  let output = "";
  let stopped = false;
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (data: Buffer) => {
      output += data.toString();
      if (stopped || !output.includes("Server listening")) return;
      stopped = true;
      child.kill("SIGTERM");
    });
  }
  const code = await new Promise<number | null>((done) => child.once("close", done));
  return { code, output };
}

describe("start", () => {
  it("refuses test mode in production", async () => {
    const { code, output } = await start({ NODE_ENV: "production", TEST_MODE: "true", JWT_SECRET: "x" });
    assert.equal(code, 1);
    assert.match(output, /TEST_MODE=true is not allowed/);
  });

  it("refuses to run without a secret", async () => {
    const { code, output } = await start({});
    assert.equal(code, 1);
    assert.match(output, /JWT_SECRET is required/);
  });

  it("starts in production without data, twice on the same database, and stops on SIGTERM", async () => {
    const mongoUrl = freshMongoUrl();
    const env = { NODE_ENV: "production", JWT_SECRET: "x", MONGO_URL: mongoUrl };
    for (let run = 0; run < 2; run++) {
      const { code, output } = await start(env);
      assert.equal(code, 0, output);
    }
    const { db, users, client } = await connect(mongoUrl);
    assert.equal(await users.countDocuments(), 0);
    await db.dropDatabase();
    await client.close();
  });
});

describe("with TEST_MODE off", () => {
  const server = useServer(false);

  it("answers 404 for test routes, like any unknown path", async () => {
    const unknown = await server.send("GET", "/api/unknown");
    assert.equal(unknown.status, 404);
    for (const [method, path] of [["POST", "reset"], ["POST", "users"], ["PUT", "clock"], ["PUT", "bugs"], ["GET", "bugs"]] as const) {
      const reply = await server.send(method, `/__test__/${path}`, method === "GET" ? {} : { body: {} });
      assert.equal(reply.status, 404, path);
      assert.deepEqual(reply.body, unknown.body);
    }
  });

  it("ignores the bug header", async () => {
    const { token } = (await server.call("signIn", { body: { email: "ana@example.test", password: "demo-password" } })).body;
    const headers = { "x-test-bug": "foreign-todo-visible,contract-break" };
    assert.equal((await server.call("getTodo", { token, path: { todoId: "todo-ben-1" }, headers })).status, 404);
    assert.equal((await server.call("getTodo", { token, path: { todoId: "todo-milk" }, headers })).body.dueDate, "2026-01-16");
  });
});

describe("web app files", () => {
  const folder = mkdtempSync(join(tmpdir(), "demo-todo-web-"));
  const server = new Server();
  before(async () => {
    mkdirSync(join(folder, "assets"));
    writeFileSync(join(folder, "index.html"), '<html lang="en">app</html>');
    writeFileSync(join(folder, "assets", "app.js"), "run()");
    await server.start(true, folder);
  });
  after(async () => {
    await server.stop();
    rmSync(folder, { recursive: true });
  });

  it("serves the page for its own paths and nothing else", async () => {
    for (const path of ["/", "/login", "/trash?x=1"]) {
      const { status, body } = await server.send("GET", path);
      assert.deepEqual([status, body], [200, '<html data-test-mode="true" lang="en">app</html>'], path);
    }
    const script = await server.send("GET", "/assets/app.js");
    assert.equal(script.body, "run()");
    assert.match(script.headers.get("content-type")!, /javascript/);
    for (const path of ["/assets/no.js", "/api/v1/none", "/__test__/none", "/health", "/..%2fpackage.json"]) {
      assert.equal((await server.send("GET", path)).status, 404, path);
    }
  });
});

describe("web app files with TEST_MODE off", () => {
  it("serves the page without the test mode mark", async () => {
    const folder = mkdtempSync(join(tmpdir(), "demo-todo-web-"));
    const page = '<html lang="en">app</html>';
    writeFileSync(join(folder, "index.html"), page);
    const server = new Server();
    try {
      await server.start(false, folder);
      for (const path of ["/", "/trash"]) assert.equal((await server.send("GET", path)).body, page, path);
    } finally {
      await server.stop();
      rmSync(folder, { recursive: true });
    }
  });
});

describe("without a database", () => {
  it("is live but not ready, and answers 503", async () => {
    const server = new Server();
    await server.start(true);
    await server.database.db.dropDatabase();
    await server.database.client.close();
    // A closed client fails like an unreachable server, without the 3 s wait.
    assert.equal((await server.call("live")).status, 200);
    const ready = await server.call("ready");
    await server.app.close();
    assert.deepEqual([ready.status, ready.body.code], [503, "UNAVAILABLE"]);
  });
});

import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { MongoServerError } from "mongodb";
import type { Tokens } from "./auth.ts";
import { compile, fieldErrors } from "./contract.ts";
import type { Database } from "./db.ts";
import { AppError, invalid } from "./errors.ts";
import type { UserDoc } from "./model.ts";
import { demoPasswordHash, idMap, resetAll, resetUser, type SeedName, seedNames } from "./seed.ts";
import { toUser } from "./service.ts";
import { bugNames, readBugs, type TestState } from "./testMode.ts";

const object = (required: string[], properties: Record<string, unknown>) =>
  compile({ type: "object", additionalProperties: false, required, properties });

const bodies = {
  reset: object(["seed"], { seed: { enum: seedNames }, userId: { type: "string" } }),
  user: object(["email", "name"], {
    email: { type: "string", format: "email" },
    name: { type: "string", minLength: 1, maxLength: 100, pattern: "\\S" },
    role: { enum: ["user", "admin"] },
    seed: { const: "default" },
  }),
  clock: object(["now"], { now: { type: ["string", "null"], format: "date-time" } }),
  bugs: object(["bugs"], { bugs: { type: "array", items: { type: "string" } } }),
};

function read<T>(name: keyof typeof bodies, body: unknown): T {
  const validator = bodies[name];
  if (!validator(body)) throw new AppError("VALIDATION", "The request is not valid", fieldErrors(validator.errors ?? []));
  return body as T;
}

/** Only registered with TEST_MODE=true. */
export function registerTestRoutes(app: FastifyInstance, database: Database, tokens: Tokens, state: TestState): void {
  // One reset at a time: two at once would insert the same ids.
  let resets: Promise<void> = Promise.resolve();

  app.post("/__test__/reset", async (request, reply) => {
    const { seed, userId } = read<{ seed: SeedName; userId?: string }>("reset", request.body);
    const reset = resets.then(() => (userId === undefined ? resetAll(database, seed) : resetUser(database, userId, seed)));
    resets = reset.catch(() => undefined);
    await reset;
    // Switches are global, so resetting one user leaves them to the tests that turned them on.
    if (userId === undefined) state.bugs = new Set();
    return reply.status(204).send();
  });

  app.post("/__test__/users", async (request, reply) => {
    const input = read<{ email: string; name: string; role?: UserDoc["role"] }>("user", request.body);
    const user: UserDoc = {
      _id: randomUUID(),
      email: input.email.toLowerCase(),
      name: input.name.trim(),
      role: input.role ?? "user",
      passwordHash: await demoPasswordHash(),
    };
    try {
      await database.users.insertOne(user);
    } catch (error) {
      if (error instanceof MongoServerError && error.code === 11000) throw invalid("email", "is already in use");
      throw error;
    }
    await resetUser(database, user._id, "default");
    return reply.status(201).send({ user: toUser(user), token: await tokens.sign(user._id), ids: idMap(user._id) });
  });

  app.put("/__test__/clock", (request) => {
    const { now } = read<{ now: string | null }>("clock", request.body);
    state.frozenAt = now === null ? null : new Date(now);
    return { now: state.now().toISOString(), frozen: now !== null };
  });

  app.put("/__test__/bugs", (request) => {
    state.bugs = readBugs(read<{ bugs: string[] }>("bugs", request.body).bugs, "bugs");
    return { bugs: [...state.bugs], known: bugNames };
  });

  app.get("/__test__/bugs", () => ({ bugs: [...state.bugs], known: bugNames }));
}

import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { createTokens, readToken } from "./auth.ts";
import type { Config } from "./config.ts";
import type { Database } from "./db.ts";
import { AppError, notFound, toAppError } from "./errors.ts";
import { registerGraphql } from "./graphql.ts";
import { registerRest, sendProblem } from "./rest.ts";
import { type Caller, createService } from "./service.ts";
import { type Bug, readBugs, TestState } from "./testMode.ts";
import { registerTestRoutes } from "./testRoutes.ts";
import { registerWeb } from "./web.ts";

declare module "fastify" {
  interface FastifyRequest {
    /** Null while no bug can be on. */
    bugs: ReadonlySet<Bug> | null;
  }
}

interface Options {
  log?: boolean;
  webFolder?: string;
}

const defaultWebFolder = fileURLToPath(new URL("../../web/dist", import.meta.url));
const noBugs: ReadonlySet<Bug> = new Set();

export function buildApp(config: Config, database: Database, { log = false, webFolder = defaultWebFolder }: Options = {}): FastifyInstance {
  const app = fastify({ logger: log, frameworkErrors: (error, request, reply) => void handleError(error, request, reply) });
  const state = new TestState();
  const tokens = createTokens(config.jwtSecret);
  const service = createService(database, tokens, state.now);

  const authenticate = async (request: FastifyRequest): Promise<Caller | null> => {
    const user = await service.authenticate(readToken(request.headers));
    return user && { user, bugs: request.bugs ?? noBugs };
  };

  app.setErrorHandler(handleError);
  app.setNotFoundHandler((_request, reply) => sendProblem(reply, notFound("Path")));

  // Clients often send the JSON content type without a body, e.g. to complete a todo.
  const parseJson = app.getDefaultJsonParser("error", "error");
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser<string>("application/json", { parseAs: "string" }, (request, body, done) => {
    if (body === "") done(null, undefined);
    else void parseJson(request, body, done);
  });

  app.decorateRequest("bugs", null);
  if (config.testMode) {
    app.addHook("onRequest", async (request) => {
      if (!/^\/(api|graphql)\b/.test(request.url)) return;
      const names = [request.headers["x-test-bug"] ?? []].flat().join(",").split(",");
      const own = readBugs(names.map((name) => name.trim()).filter(Boolean), "X-Test-Bug");
      request.bugs = new Set([...state.bugs, ...own]);
      if (request.bugs.has("slow")) await wait(3000);
    });
    registerTestRoutes(app, database, tokens, state);
  }

  registerRest(app, service, () => database.db.command({ ping: 1 }), authenticate);
  registerGraphql(app, service, config.production, authenticate);
  registerWeb(app, webFolder, config.testMode);
  return app;
}

function handleError(error: unknown, request: FastifyRequest, reply: FastifyReply): FastifyReply {
  const status = (error as Partial<FastifyError>).statusCode ?? 500;
  // Fastify's own complaints about a request: bad JSON, wrong content type, too large.
  const known =
    !(error instanceof AppError) && status >= 400 && status < 500
      ? new AppError("VALIDATION", "The request is not valid", [{ field: "body", message: (error as Error).message }])
      : toAppError(error);
  if (known !== error && known.code !== "VALIDATION") request.log.error(error);
  return sendProblem(reply, known);
}

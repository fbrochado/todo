import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { sessionCookie } from "./auth.ts";
import { operations, readTodoQuery } from "./contract.ts";
import { AppError, invalid, statusByCode } from "./errors.ts";
import type { Caller, Service } from "./service.ts";

interface Call {
  caller: Caller;
  request: FastifyRequest;
  reply: FastifyReply;
  body: unknown;
  listId: string;
  todoId: string;
}
type Handler = (call: Call) => unknown;

declare module "fastify" {
  interface FastifyRequest {
    caller: Caller | null;
  }
}

/** Sends a problem document (RFC 9457). */
export function sendProblem(reply: FastifyReply, error: AppError): FastifyReply {
  const status = statusByCode[error.code];
  if (status === 401) reply.header("WWW-Authenticate", "Bearer");
  const problem = {
    type: "about:blank",
    title: error.message,
    status,
    code: error.code,
    ...(error.fields.length > 0 && { errors: error.fields }),
  };
  return reply.status(status).type("application/problem+json").send(JSON.stringify(problem));
}

function versionOf(request: FastifyRequest): number {
  const header = request.headers["if-match"];
  if (header === undefined) throw new AppError("VERSION_REQUIRED", "Send the version you edited in If-Match");
  const version = /^"(\d{1,9})"$/.exec(header)?.[1];
  if (version === undefined) throw invalid("If-Match", 'must be a version in quotes, e.g. "3"');
  return Number(version);
}

function withEtag<T extends { version: number }>(reply: FastifyReply, record: T): T {
  reply.header("ETag", `"${record.version}"`);
  return record;
}

/** One handler per operationId of the contract. */
function createHandlers(service: Service, ping: () => Promise<unknown>): Record<string, Handler> {
  return {
    live: () => ({ status: "ok" }),
    ready: async () => {
      await ping();
      return { status: "ok" };
    },
    signIn: async ({ body, reply }) => {
      const session = await service.signIn(body);
      reply.header("Set-Cookie", sessionCookie(session.token));
      return session;
    },
    signOut: ({ reply }) => reply.header("Set-Cookie", sessionCookie("")).status(204).send(),
    me: ({ caller }) => caller.user,
    listUsers: ({ caller }) => service.listUsers(caller),
    listLists: ({ caller }) => service.listLists(caller),
    createList: async ({ caller, body, reply }) => withEtag(reply.status(201), await service.createList(caller, body)),
    getList: async ({ caller, listId, reply }) => withEtag(reply, await service.getList(caller, listId)),
    renameList: async ({ caller, listId, body, request, reply }) =>
      withEtag(reply, await service.renameList(caller, listId, body, versionOf(request))),
    deleteList: async ({ caller, listId, reply }) => {
      await service.deleteList(caller, listId);
      return reply.status(204).send();
    },
    completeAll: async ({ caller, listId }) => ({ affected: await service.completeAll(caller, listId) }),
    clearCompleted: async ({ caller, listId }) => ({ affected: await service.clearCompleted(caller, listId) }),
    listTodos: async ({ caller, request }) => {
      const query = readTodoQuery(request.query as Record<string, unknown>);
      const { items, hasNextPage, totalCount } = await service.listTodos(caller, query);
      return {
        items: items.map(({ todo }) => todo),
        nextCursor: hasNextPage ? (items.at(-1)?.cursor ?? null) : null,
        totalCount,
      };
    },
    createTodo: async ({ caller, body, request, reply }) => {
      const key = request.headers["idempotency-key"] as string | undefined;
      return withEtag(reply.status(201), await service.createTodo(caller, body, key));
    },
    getTodo: async ({ caller, todoId, reply }) => withEtag(reply, await service.getTodo(caller, todoId)),
    updateTodo: async ({ caller, todoId, body, request, reply }) =>
      withEtag(reply, await service.updateTodo(caller, todoId, body, versionOf(request))),
    deleteTodo: async ({ caller, todoId, reply }) => {
      await service.deleteTodo(caller, todoId);
      return reply.status(204).send();
    },
    completeTodo: async ({ caller, todoId, reply }) => withEtag(reply, await service.completeTodo(caller, todoId)),
    reopenTodo: async ({ caller, todoId, reply }) => withEtag(reply, await service.reopenTodo(caller, todoId)),
    restoreTodo: async ({ caller, todoId, reply }) => withEtag(reply, await service.restoreTodo(caller, todoId)),
  };
}

/** Registers every operation of the OpenAPI file; one without a handler, or the reverse, stops the start. */
export function registerRest(
  app: FastifyInstance,
  service: Service,
  ping: () => Promise<unknown>,
  authenticate: (request: FastifyRequest) => Promise<Caller | null>,
): void {
  const handlers = createHandlers(service, ping);
  const extra = Object.keys(handlers).filter((id) => !operations.some((operation) => operation.id === id));
  if (extra.length) throw new Error(`Not in the contract: ${extra.join(", ")}`);
  app.decorateRequest("caller", null);

  for (const operation of operations) {
    const handler = handlers[operation.id];
    if (!handler) throw new Error(`No handler for operation ${operation.id}`);
    app.route({
      method: operation.method,
      url: operation.path.replace(/\{(\w+)\}/g, ":$1"),
      // Before the body is read, so a signed-out caller gets 401 and not a validation error.
      onRequest: async (request) => {
        if (operation.public) return;
        request.caller = await authenticate(request);
        if (!request.caller) throw new AppError("UNAUTHENTICATED", "Sign in first");
      },
      handler: (request, reply) =>
        handler({
          // Public operations don't use it.
          caller: request.caller as Caller,
          request,
          reply,
          body: request.body,
          ...(request.params as { listId: string; todoId: string }),
        }),
    });
  }
}

import type { FastifyInstance, FastifyRequest } from "fastify";
import { GraphQLError } from "graphql";
import { createSchema, createYoga } from "graphql-yoga";
import { typeDefs } from "./contract.ts";
import { AppError, toAppError } from "./errors.ts";
import type { Caller, Service } from "./service.ts";

interface Context {
  /** Resolved once per request, shared by its fields. */
  caller: () => Promise<Caller | null>;
  // Not "log": Yoga keeps its own logger under that name.
  logError: (error: unknown) => void;
}
type Args = Record<string, any>;
type Resolve = (caller: Caller, args: Args) => unknown;

const dataCodes = ["VALIDATION", "NOT_FOUND", "CONFLICT", "FORBIDDEN"];

/** Optional fields sent as null count as not sent. */
function withoutNulls(value: Args): Args {
  return Object.fromEntries(Object.entries(value).filter(([, inner]) => inner !== null));
}

function readSubtasks(input: Args): Args {
  return input.subtasks ? { ...input, subtasks: input.subtasks.map(withoutNulls) } : { ...input };
}

function field(resolve: Resolve) {
  return async (_parent: unknown, args: Args, context: Context): Promise<unknown> => {
    try {
      const caller = await context.caller();
      if (!caller) throw new AppError("UNAUTHENTICATED", "Sign in first");
      return await resolve(caller, args);
    } catch (error) {
      const known = toAppError(error);
      if (known !== error) context.logError(error);
      const extensions = { code: known.code, ...(known.fields.length > 0 && { errors: known.fields }) };
      throw new GraphQLError(known.message, { extensions });
    }
  };
}

/** Business errors become data; everything else stays a top-level error. */
function mutation(resolve: (caller: Caller, args: Args) => Promise<Args>, onError: Args = {}) {
  return field(async (caller, args) => {
    try {
      return { ...(await resolve(caller, args)), errors: [] };
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      // The schema has no code for a reused key: it is a bad argument.
      const code = error.code === "IDEMPOTENCY_MISMATCH" ? "VALIDATION" : error.code;
      if (!dataCodes.includes(code)) throw error;
      const errors = error.fields.length
        ? error.fields.map(({ field: name, message }) => ({ code, message: `${name} ${message}`, field: name }))
        : [{ code, message: error.message }];
      return { ...onError, ...error.current, errors };
    }
  });
}

/** Null for a record that isn't there. */
function nullable(resolve: Resolve) {
  return field(async (caller, args) => {
    try {
      return await resolve(caller, args);
    } catch (error) {
      if (error instanceof AppError && error.code === "NOT_FOUND") return null;
      throw error;
    }
  });
}

export function createResolvers(service: Service) {
  return {
    Query: {
      health: () => "ok",
      me: field((caller) => caller.user),
      users: field((caller) => service.listUsers(caller)),
      lists: field((caller) => service.listLists(caller)),
      list: nullable((caller, { id }) => service.getList(caller, id)),
      todo: nullable((caller, { id }) => service.getTodo(caller, id)),
      todos: field(async (caller, { filter, sort, direction, first, after }) => {
        const query = withoutNulls({ ...filter, sort, direction, limit: first, cursor: after });
        const { items, hasNextPage, totalCount } = await service.listTodos(caller, query);
        return {
          edges: items.map(({ todo, cursor }) => ({ node: todo, cursor })),
          pageInfo: { hasNextPage, endCursor: items.at(-1)?.cursor ?? null },
          totalCount,
        };
      }),
    },
    Mutation: {
      createList: mutation(async (caller, { name }) => ({ list: await service.createList(caller, { name }) })),
      renameList: mutation(async (caller, { id, name, expectedVersion }) => ({
        list: await service.renameList(caller, id, { name }, expectedVersion),
      })),
      deleteList: mutation(async (caller, { id }) => {
        await service.deleteList(caller, id);
        return { id };
      }),
      createTodo: mutation(async (caller, { input, idempotencyKey }) => ({
        todo: await service.createTodo(caller, readSubtasks(withoutNulls(input)), idempotencyKey ?? undefined),
      })),
      updateTodo: mutation(async (caller, { id, input, expectedVersion }) => ({
        todo: await service.updateTodo(caller, id, readSubtasks(input), expectedVersion),
      })),
      completeTodo: mutation(async (caller, { id }) => ({ todo: await service.completeTodo(caller, id) })),
      reopenTodo: mutation(async (caller, { id }) => ({ todo: await service.reopenTodo(caller, id) })),
      deleteTodo: mutation(async (caller, { id }) => {
        await service.deleteTodo(caller, id);
        return { id };
      }),
      restoreTodo: mutation(async (caller, { id }) => ({ todo: await service.restoreTodo(caller, id) })),
      completeAll: mutation(async (caller, { listId }) => ({ affected: await service.completeAll(caller, listId) }), { affected: 0 }),
      clearCompleted: mutation(async (caller, { listId }) => ({ affected: await service.clearCompleted(caller, listId) }), {
        affected: 0,
      }),
    },
  };
}

export function registerGraphql(
  app: FastifyInstance,
  service: Service,
  production: boolean,
  authenticate: (request: FastifyRequest) => Promise<Caller | null>,
): void {
  const yoga = createYoga<{ req: FastifyRequest }>({
    schema: createSchema({ typeDefs, resolvers: createResolvers(service) as never }),
    context: ({ req }): Context => {
      let caller: Promise<Caller | null> | undefined;
      return { caller: () => (caller ??= authenticate(req)), logError: (error) => req.log.error(error) };
    },
    graphiql: !production,
    landingPage: false,
    // Only this site's own page may call it from a browser.
    cors: false,
    logging: false,
  });
  void app.register(async (scope) => {
    // Yoga reads the body itself.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", (_request, _payload, done) => done(null));
    scope.route({
      url: yoga.graphqlEndpoint,
      method: ["GET", "POST"],
      handler: async (request, reply) => {
        const response = await yoga.handleNodeRequestAndResponse(request, reply, { req: request });
        response.headers.forEach((value, key) => void reply.header(key, value));
        return reply.status(response.status).send(response.body);
      },
    });
  });
}

import { readFileSync } from "node:fs";
import fastify from "fastify";
import { createSchema, createYoga } from "graphql-yoga";
import { MongoClient } from "mongodb";

const client = new MongoClient(process.env.MONGO_URL ?? "mongodb://localhost:4117/demo_todo", { serverSelectionTimeoutMS: 3000 });
const app = fastify();
const typeDefs = readFileSync(new URL("../../contracts/schema.graphql", import.meta.url), "utf8");
const yoga = createYoga({ schema: createSchema({ typeDefs, resolvers: { Query: { health: () => "ok" } } }) });

app.addContentTypeParser("multipart/form-data", (_request, _payload, done) => done(null));
app.route({
  url: yoga.graphqlEndpoint,
  method: ["GET", "POST", "OPTIONS"],
  handler: async (request, reply) => {
    const response = await yoga.handleNodeRequestAndResponse(request, reply);
    response.headers.forEach((value, key) => void reply.header(key, value));
    return reply.status(response.status).send(response.body);
  },
});
app.get("/health/live", () => ({ status: "ok" }));
app.get("/health/ready", async () => {
  await client.db().command({ ping: 1 });
  return { status: "ok" };
});
await app.listen({ host: "0.0.0.0", port: Number(process.env.PORT ?? 4100) });

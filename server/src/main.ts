import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { connect } from "./db.ts";
import { resetAll } from "./seed.ts";

try {
  const config = loadConfig(process.env);
  const database = await connect(config.mongoUrl);
  if (config.testMode && (await database.users.estimatedDocumentCount()) === 0) await resetAll(database, "default");
  const app = buildApp(config, database, { log: true });
  app.addHook("onClose", () => database.client.close());
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void app.close());
  await app.listen({ host: "0.0.0.0", port: config.port });
} catch (error) {
  console.error(`Not starting: ${(error as Error).message}`);
  process.exit(1);
}

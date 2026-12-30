export interface Config {
  port: number;
  mongoUrl: string;
  jwtSecret: string;
  testMode: boolean;
  production: boolean;
}

/** Reads the settings; throws when the server must not start. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const testMode = env.TEST_MODE === "true";
  const production = env.NODE_ENV === "production";
  if (testMode && production) throw new Error("TEST_MODE=true is not allowed with NODE_ENV=production");
  if (!env.JWT_SECRET) throw new Error("JWT_SECRET is required");
  const port = Number(env.PORT || 4100);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT must be a port number");
  return { port, mongoUrl: env.MONGO_URL || defaultMongoUrl, jwtSecret: env.JWT_SECRET, testMode, production };
}

export const defaultMongoUrl = "mongodb://localhost:4117/demo_todo";

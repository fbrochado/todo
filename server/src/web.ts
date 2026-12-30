import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import type { FastifyInstance } from "fastify";
import { notFound } from "./errors.ts";

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/** Serves the built web app from memory; only files that were there at the start can be asked for. */
export function registerWeb(app: FastifyInstance, folder: string, testMode: boolean): void {
  const files = new Map<string, Buffer>();
  if (existsSync(folder)) {
    for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = join(entry.parentPath, entry.name);
      files.set(`/${relative(folder, file).split(sep).join("/")}`, readFileSync(file));
    }
  }
  const index = files.get("/index.html")?.toString("utf8");
  if (index !== undefined && testMode) {
    // Tells the page to switch animations off.
    files.set("/index.html", Buffer.from(index.replace("<html", '<html data-test-mode="true"')));
  }

  app.get("/*", (request, reply) => {
    const path = decodeURIComponent(request.url.split("?")[0] ?? "/");
    const isServerPath = /^\/(api|graphql|health|__test__)(\/|$)/.test(path);
    const name = files.has(path) ? path : isServerPath || extname(path) ? "" : "/index.html";
    const file = files.get(name);
    if (!file) throw notFound("Path");
    return reply
      .type(types[extname(name)] ?? "application/octet-stream")
      .header("Cache-Control", name.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache")
      .send(file);
  });
}

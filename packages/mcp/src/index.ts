#!/usr/bin/env node
/**
 * Read-only MCP server for BuildingLink (MCP SDK v2).
 * Serves stdio by default, Streamable HTTP when TRANSPORT=http.
 * Never writes to stdout: stdio carries the JSON-RPC protocol.
 */
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createBearerAuthMiddleware, resolveHttpAuthConfig } from "./auth.js";
import {
  loadReaderFromEnv,
  parseAllowedHosts,
  parseCacheTtlMs,
  parseHost,
  parsePort,
} from "./config.js";
import { SERVER_NAME } from "./constants.js";
import { createServer, createServerCaches } from "./server.js";

function main(): void {
  const { reader, mock } = loadReaderFromEnv(process.env);
  const cacheTtlMs = parseCacheTtlMs(process.env.BUILDINGLINK_CACHE_TTL_MS);
  const caches = createServerCaches(cacheTtlMs);
  const serverFactory = () => createServer({ reader, caches });

  if (mock) {
    console.error(`${SERVER_NAME}: running in mock mode (BUILDINGLINK_MOCK=1)`);
  }

  const transport = process.env.TRANSPORT?.trim().toLowerCase() ?? "stdio";
  if (transport === "http") {
    const host = parseHost(process.env.HOST);
    const port = parsePort(process.env.PORT);
    const allowedHosts = parseAllowedHosts(process.env.ALLOWED_HOSTS);
    const { bearerToken } = resolveHttpAuthConfig(host, process.env, { mock, allowedHosts });

    const handler = createMcpHandler(serverFactory);
    const nodeHandler = toNodeHandler(handler);
    const app = createMcpExpressApp({
      host,
      ...(allowedHosts ? { allowedHosts } : {}),
    });

    const routeHandler = (
      req: Parameters<typeof nodeHandler>[0],
      res: Parameters<typeof nodeHandler>[1],
    ) => {
      const body = "body" in req ? req.body : undefined;
      void nodeHandler(req, res, body);
    };

    if (bearerToken) {
      app.all("/mcp", createBearerAuthMiddleware(bearerToken), routeHandler);
    } else {
      console.error(
        `${SERVER_NAME}: WARNING unauthenticated localhost mode enabled (MCP_ALLOW_UNAUTHENTICATED_LOCALHOST=1)`,
      );
      app.all("/mcp", routeHandler);
    }

    const httpServer = app.listen(port, host, () => {
      console.error(`${SERVER_NAME} listening on http://${host}:${port}/mcp`);
    });

    const shutdown = () => {
      httpServer.close(() => {
        process.exit(0);
      });
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    return;
  }

  if (transport !== "stdio") {
    throw new Error(`Unsupported TRANSPORT "${transport}". Use "stdio" or "http".`);
  }

  serveStdio(serverFactory);
  console.error(`${SERVER_NAME} running on stdio`);
}

main();

import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function stripPort(host: string): string {
  const trimmed = host.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const endBracket = trimmed.indexOf("]");
    return endBracket >= 0 ? trimmed.slice(0, endBracket + 1) : trimmed;
  }
  const colonIndex = trimmed.indexOf(":");
  if (colonIndex >= 0 && trimmed.indexOf(":", colonIndex + 1) === -1) {
    return trimmed.slice(0, colonIndex);
  }
  return trimmed;
}

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(stripPort(host));
}

/**
 * Constant-time token comparison using SHA-256 digests so lengths are never leaked
 * and timingSafeEqual never throws on mismatched lengths.
 */
export function constantTimeTokenEqual(expected: string, provided: string): boolean {
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  const providedDigest = createHash("sha256").update(provided, "utf8").digest();
  return timingSafeEqual(expectedDigest, providedDigest);
}

export function extractBearerToken(authorizationHeader: string | undefined): string | undefined {
  if (!authorizationHeader) return undefined;
  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  return match?.[1];
}

export function createBearerAuthMiddleware(expectedToken: string): RequestHandler {
  if (expectedToken.length === 0) {
    throw new Error("MCP_BEARER_TOKEN must be non-empty when Bearer authentication is enabled.");
  }

  return (req, res, next) => {
    const provided = extractBearerToken(req.headers.authorization);
    if (!provided || !constantTimeTokenEqual(expectedToken, provided)) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="buildinglink-mcp"');
      res.status(401).json({
        error: "unauthorized",
        message: "Missing or invalid Bearer token.",
      });
      return;
    }
    next();
  };
}

export interface HttpAuthConfig {
  bearerToken: string | undefined;
}

export interface ResolveHttpAuthOptions {
  mock: boolean;
  allowedHosts?: string[];
}

export function resolveHttpAuthConfig(
  host: string,
  env: NodeJS.ProcessEnv = process.env,
  options: ResolveHttpAuthOptions = { mock: false },
): HttpAuthConfig {
  const bearerToken = env.MCP_BEARER_TOKEN?.trim();
  if (bearerToken) {
    return { bearerToken };
  }

  const allowUnauthenticated = env.MCP_ALLOW_UNAUTHENTICATED_LOCALHOST === "1";
  if (!allowUnauthenticated) {
    throw new Error(
      "MCP_BEARER_TOKEN is required in HTTP mode. Generate one with `openssl rand -hex 32` (or set BUILDINGLINK_MOCK=1 and MCP_ALLOW_UNAUTHENTICATED_LOCALHOST=1 for localhost-only mock dev).",
    );
  }

  if (!options.mock) {
    throw new Error(
      "MCP_ALLOW_UNAUTHENTICATED_LOCALHOST=1 is only permitted in mock mode (BUILDINGLINK_MOCK=1). Live HTTP mode always requires MCP_BEARER_TOKEN.",
    );
  }

  if (!isLoopbackHost(host)) {
    throw new Error(
      `MCP_ALLOW_UNAUTHENTICATED_LOCALHOST=1 is only permitted when HOST is loopback (got "${host}"). Set MCP_BEARER_TOKEN.`,
    );
  }

  const nonLoopbackAllowed = (options.allowedHosts ?? []).filter((entry) => !isLoopbackHost(entry));
  if (nonLoopbackAllowed.length > 0) {
    throw new Error(
      `MCP_ALLOW_UNAUTHENTICATED_LOCALHOST=1 cannot be combined with non-loopback ALLOWED_HOSTS (${nonLoopbackAllowed.join(", ")}). Set MCP_BEARER_TOKEN.`,
    );
  }

  return { bearerToken: undefined };
}

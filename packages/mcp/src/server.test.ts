import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import {
  createMockBuildingLinkReader,
  type BuildingLinkReader,
} from "@robertn702/buildinglink-api";
import { describe, expect, it, vi } from "vitest";
import * as z from "zod/v4";
import {
  constantTimeTokenEqual,
  createBearerAuthMiddleware,
  extractBearerToken,
  isLoopbackHost,
  resolveHttpAuthConfig,
} from "./auth.js";
import { TtlCache } from "./cache.js";
import { loadReaderFromEnv, parseAllowedHosts, parseCacheTtlMs, parsePort } from "./config.js";
import {
  buildPaginatedResult,
  formatAnnouncement,
  formatDelivery,
  ResponseFormat,
  truncateAnnouncement,
} from "./format.js";
import { createServer, createServerCaches } from "./server.js";

describe("TtlCache", () => {
  it("caches within TTL and reloads after expiry", async () => {
    let clock = 1_000;
    const cache = new TtlCache<number>({ ttlMs: 500, now: () => clock });
    const loader = vi.fn(async () => clock);

    expect(await cache.getOrLoad("k", loader)).toBe(1_000);
    clock = 1_200;
    expect(await cache.getOrLoad("k", loader)).toBe(1_000);
    expect(loader).toHaveBeenCalledTimes(1);

    clock = 1_500;
    expect(await cache.getOrLoad("k", loader)).toBe(1_500);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("evicts least-recently-used entry when maxEntries is exceeded", async () => {
    let calls = 0;
    const cache = new TtlCache<number>({ ttlMs: 10_000, maxEntries: 2, now: () => 0 });
    const load = () => async () => ++calls;

    await cache.getOrLoad("a", load());
    await cache.getOrLoad("b", load());
    await cache.getOrLoad("a", load()); // refresh "a"
    await cache.getOrLoad("c", load()); // evicts "b"

    expect(await cache.getOrLoad("a", load())).toBe(1);
    expect(await cache.getOrLoad("b", load())).toBe(4);
  });

  it("bypasses cache when ttlMs is 0", async () => {
    const cache = new TtlCache<number>({ ttlMs: 0 });
    const loader = vi.fn(async () => 42);
    await cache.getOrLoad("a", loader);
    await cache.getOrLoad("a", loader);
    expect(loader).toHaveBeenCalledTimes(2);
  });
});

describe("buildPaginatedResult", () => {
  const items = Array.from({ length: 5 }, (_, i) => ({
    id: `pkg-${i + 1}`,
    carrier: "UPS",
    tracking_or_comment: `note-${"x".repeat(40)}-${i + 1}`,
    received_utc: "2026-12-23T00:00:00Z",
  }));

  it("paginates markdown with next_offset hint", () => {
    const result = buildPaginatedResult({
      key: "deliveries",
      allItems: items,
      limit: 2,
      offset: 1,
      responseFormat: ResponseFormat.MARKDOWN,
      heading: "Deliveries",
      emptyMessage: "None.",
      formatItem: formatDelivery,
    });
    expect(result.structuredContent).toBeUndefined();
    expect(result.content[0]?.text).toContain("Showing 2 of 5 (starting at offset 1).");
    expect(result.content[0]?.text).toContain("offset=3");
  });

  it("reduces item count to stay under characterLimit without mid-item truncation", () => {
    const result = buildPaginatedResult({
      key: "deliveries",
      allItems: items,
      limit: 5,
      offset: 0,
      responseFormat: ResponseFormat.JSON,
      heading: "Deliveries",
      emptyMessage: "None.",
      formatItem: formatDelivery,
      characterLimit: 350,
    });
    const parsed = z
      .object({
        total: z.number(),
        count: z.number(),
        has_more: z.boolean(),
        next_offset: z.number().optional(),
        deliveries: z.array(z.object({ id: z.string() })),
      })
      .parse(result.structuredContent);

    expect(parsed.total).toBe(5);
    expect(parsed.count).toBeLessThan(5);
    expect(parsed.count).toBeGreaterThanOrEqual(1);
    expect(parsed.has_more).toBe(true);
    expect(parsed.next_offset).toBe(parsed.count);
    expect(JSON.parse(result.content[0]?.text ?? "")).toEqual(result.structuredContent);
  });
  it("truncates a single oversized item within characterLimit in both markdown and json", () => {
    const huge = [
      {
        id: 1,
        title: "Long Notice",
        body: "A".repeat(26_000),
        startDate: "2026-12-20T00:00:00Z",
        endDate: "2026-12-27T00:00:00Z",
      },
    ];

    const md = buildPaginatedResult({
      key: "announcements",
      allItems: huge,
      limit: 5,
      offset: 0,
      responseFormat: ResponseFormat.MARKDOWN,
      heading: "Announcements",
      emptyMessage: "None.",
      formatItem: formatAnnouncement,
      truncateItem: truncateAnnouncement,
    });
    expect(md.isError).not.toBe(true);
    expect(md.content[0]?.text.length).toBeLessThanOrEqual(25_000);
    expect(md.content[0]?.text).toContain("[truncated]");

    const json = buildPaginatedResult({
      key: "announcements",
      allItems: huge,
      limit: 5,
      offset: 0,
      responseFormat: ResponseFormat.JSON,
      heading: "Announcements",
      emptyMessage: "None.",
      formatItem: formatAnnouncement,
      truncateItem: truncateAnnouncement,
    });
    expect(json.isError).not.toBe(true);
    expect(json.content[0]?.text.length).toBeLessThanOrEqual(25_000);
    const parsed = z
      .object({
        truncated: z.literal(true),
        announcements: z.array(z.object({ body: z.string() })),
      })
      .parse(json.structuredContent);
    expect(parsed.announcements[0]?.body).toContain("[truncated]");
    expect(JSON.parse(json.content[0]?.text ?? "")).toEqual(json.structuredContent);

    const impossible = buildPaginatedResult({
      key: "announcements",
      allItems: huge,
      limit: 1,
      offset: 0,
      responseFormat: ResponseFormat.JSON,
      heading: "Announcements",
      emptyMessage: "None.",
      formatItem: formatAnnouncement,
      characterLimit: 20,
    });
    expect(impossible.isError).toBe(true);
    expect(impossible.content[0]?.text.length).toBeLessThanOrEqual(20);
  });
});

describe("auth helpers", () => {
  it("performs constant-time comparison across matching, mismatching, and varied lengths", () => {
    expect(constantTimeTokenEqual("secret-token", "secret-token")).toBe(true);
    expect(constantTimeTokenEqual("secret-token", "secret-tokeN")).toBe(false);
    expect(constantTimeTokenEqual("secret-token", "short")).toBe(false);
  });

  it("extracts bearer tokens from Authorization header", () => {
    expect(extractBearerToken("Bearer abc123")).toBe("abc123");
    expect(extractBearerToken("bearer  xyz")).toBe("xyz");
    expect(extractBearerToken("Basic abc")).toBeUndefined();
    expect(extractBearerToken("Bearer a b")).toBeUndefined();
    expect(extractBearerToken(undefined)).toBeUndefined();
  });

  it("fails closed when MCP_BEARER_TOKEN is missing unless mock + loopback + loopback ALLOWED_HOSTS", () => {
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("127.0.0.1:3410")).toBe(true);
    expect(isLoopbackHost("[::1]:3410")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
    expect(isLoopbackHost("your-host.tailnet.ts.net")).toBe(false);

    expect(() => resolveHttpAuthConfig("127.0.0.1", {}, { mock: true })).toThrow(/MCP_BEARER_TOKEN/);
    expect(() =>
      resolveHttpAuthConfig("127.0.0.1", { MCP_ALLOW_UNAUTHENTICATED_LOCALHOST: "1" }, { mock: false }),
    ).toThrow(/mock mode/i);
    expect(() =>
      resolveHttpAuthConfig(
        "127.0.0.1",
        { MCP_ALLOW_UNAUTHENTICATED_LOCALHOST: "1" },
        { mock: true, allowedHosts: ["your-host.tailnet.ts.net"] },
      ),
    ).toThrow(/ALLOWED_HOSTS/);
    expect(
      resolveHttpAuthConfig(
        "127.0.0.1",
        { MCP_ALLOW_UNAUTHENTICATED_LOCALHOST: "1" },
        { mock: true, allowedHosts: ["127.0.0.1", "localhost"] },
      ),
    ).toEqual({ bearerToken: undefined });
    expect(() =>
      resolveHttpAuthConfig("0.0.0.0", { MCP_ALLOW_UNAUTHENTICATED_LOCALHOST: "1" }, { mock: true }),
    ).toThrow(/loopback/);
    expect(resolveHttpAuthConfig("0.0.0.0", { MCP_BEARER_TOKEN: "tok" }, { mock: false })).toEqual({
      bearerToken: "tok",
    });
  });
});

describe("config helpers", () => {
  it("parses env settings and rejects invalid values", () => {
    expect(parseCacheTtlMs(undefined)).toBe(900_000);
    expect(parseCacheTtlMs("0")).toBe(0);
    expect(() => parseCacheTtlMs("-1")).toThrow();
    expect(() => parseCacheTtlMs("abc")).toThrow();

    expect(parsePort(undefined)).toBe(3410);
    expect(parsePort("8080")).toBe(8080);
    expect(() => parsePort("70000")).toThrow();

    expect(parseAllowedHosts("your-host.tailnet.ts.net, 127.0.0.1")).toEqual([
      "your-host.tailnet.ts.net",
      "127.0.0.1",
    ]);
    expect(parseAllowedHosts("")).toBeUndefined();

    expect(loadReaderFromEnv({ BUILDINGLINK_MOCK: "1" }).mock).toBe(true);
    expect(() => loadReaderFromEnv({})).toThrow(/BUILDINGLINK_MOCK/);
  });
});

function isAddressInfo(address: ReturnType<import("node:http").Server["address"]>): address is AddressInfo {
  return typeof address === "object" && address !== null && "port" in address;
}

describe("HTTP MCP server integration", () => {
  it("enforces Bearer auth, caches upstream reads, passes abort signal, and handles concurrent requests", async () => {
    const baseReader = createMockBuildingLinkReader();
    let seenSignal: AbortSignal | undefined;
    const getDeliveries = vi.fn(async (signal?: AbortSignal) => {
      seenSignal = signal;
      return baseReader.getDeliveries(signal);
    });
    const getAnnouncements = vi.fn(async (signal?: AbortSignal) => baseReader.getAnnouncements(signal));
    const getEvents = vi.fn(async (options?: { fromDateTime?: string; toDateTime?: string; signal?: AbortSignal }) =>
      baseReader.getEvents(options),
    );

    const reader: BuildingLinkReader = {
      getDeliveries,
      getAnnouncements,
      getEvents,
    };

    const caches = createServerCaches(60_000);
    const handler = createMcpHandler(() => createServer({ reader, caches }));
    const nodeHandler = toNodeHandler(handler);
    const app = createMcpExpressApp({ host: "127.0.0.1" });
    const token = "test-bearer-token-12345";

    app.all("/mcp", createBearerAuthMiddleware(token), (req, res) => {
      void nodeHandler(req, res, req.body);
    });

    const httpServer = app.listen(0, "127.0.0.1");
    await once(httpServer, "listening");
    const address = httpServer.address();
    if (!isAddressInfo(address)) {
      httpServer.close();
      throw new Error("Expected TCP address info");
    }
    const endpoint = new URL(`http://127.0.0.1:${address.port}/mcp`);

    try {
      // Unauthenticated and wrong-token requests must be rejected with 401
      const noAuthResp = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(noAuthResp.status).toBe(401);
      expect(noAuthResp.headers.get("www-authenticate")).toContain("Bearer");

      const badAuthResp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer wrong-token",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(badAuthResp.status).toBe(401);

      const client = new Client({ name: "vitest-http-client", version: "0.1.0" });
      await client.connect(
        new StreamableHTTPClientTransport(endpoint, {
          requestInit: {
            headers: {
              Authorization: `Bearer ${token}`,
            },
          },
        }),
      );

      try {
        // Concurrent calls verify a fresh McpServer per HTTP request
        const [d1, d2, ann, ev] = await Promise.all([
          client.callTool({
            name: "buildinglink_get_deliveries",
            arguments: { response_format: "json" },
          }),
          client.callTool({
            name: "buildinglink_get_deliveries",
            arguments: { response_format: "markdown" },
          }),
          client.callTool({
            name: "buildinglink_get_announcements",
            arguments: { response_format: "json" },
          }),
          client.callTool({
            name: "buildinglink_get_events",
            arguments: { response_format: "json" },
          }),
        ]);

        expect(d1.isError).not.toBe(true);
        expect(d2.isError).not.toBe(true);
        expect(ann.isError).not.toBe(true);
        expect(ev.isError).not.toBe(true);
        expect(seenSignal).toBeInstanceOf(AbortSignal);

        // Sequential call hits cache (note: concurrent cold calls both ran before cache populated;
        // a subsequent call must reuse the cached entry)
        const callsAfterWarmup = getDeliveries.mock.calls.length;
        const d3 = await client.callTool({
          name: "buildinglink_get_deliveries",
          arguments: { limit: 1, response_format: "json" },
        });
        expect(d3.isError).not.toBe(true);
        expect(getDeliveries).toHaveBeenCalledTimes(callsAfterWarmup);

        // Unknown field rejected by z.strictObject
        const bad = await client.callTool({
          name: "buildinglink_get_deliveries",
          arguments: { extra_field: 1 },
        });
        expect(bad.isError).toBe(true);

        // Inverted date range rejected
        const badDates = await client.callTool({
          name: "buildinglink_get_events",
          arguments: { from_date_time: "2026-12-30", to_date_time: "2026-12-20" },
        });
        expect(badDates.isError).toBe(true);

        // Unexpected upstream errors are sanitized before returning to clients
        caches.announcements.clear();
        getAnnouncements.mockRejectedValueOnce(new Error("raw internal detail secret-xyz"));
        const sanitized = await client.callTool({
          name: "buildinglink_get_announcements",
          arguments: { response_format: "json" },
        });
        expect(sanitized.isError).toBe(true);
        const sanitizedText = JSON.stringify(sanitized.content);
        expect(sanitizedText).not.toContain("secret-xyz");
        expect(sanitizedText).not.toContain("raw internal detail");
      } finally {
        await client.close();
      }
    } finally {
      await new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});

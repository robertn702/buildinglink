import {
  AnnouncementSchema,
  BuildingLinkError,
  CalendarEventSchema,
  DeliverySchema,
  type Announcement,
  type BuildingLinkReader,
  type CalendarEvent,
  type Delivery,
} from "@robertn702/buildinglink-api";
import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { TtlCache } from "./cache.js";
import { DEFAULT_CACHE_TTL_MS, SERVER_NAME, SERVER_VERSION } from "./constants.js";
import {
  buildPaginatedResult,
  formatAnnouncement,
  formatDelivery,
  formatEvent,
  ResponseFormat,
  truncateAnnouncement,
  truncateDelivery,
  truncateEvent,
} from "./format.js";

function sanitizeToolError(error: unknown, toolName: string): Error {
  if (error instanceof BuildingLinkError) {
    return error;
  }
  if (error instanceof DOMException && error.name === "AbortError") {
    return new Error("The request was cancelled.");
  }
  if (error instanceof z.ZodError) {
    console.error(`${SERVER_NAME}: ${toolName} received unexpected upstream response shape`);
    return new Error(
      "BuildingLink returned an unexpected response format. The upstream API may have changed; run scripts/check-upstream.ts.",
    );
  }
  const errorName = error instanceof Error ? error.name : "UnknownError";
  console.error(`${SERVER_NAME}: ${toolName} failed (${errorName})`);
  return new Error(
    "Failed to fetch BuildingLink data due to an unexpected error. Try again later or inspect server logs.",
  );
}

export interface ServerCaches {
  deliveries: TtlCache<Delivery[]>;
  announcements: TtlCache<Announcement[]>;
  events: TtlCache<CalendarEvent[]>;
}

export function createServerCaches(ttlMs = DEFAULT_CACHE_TTL_MS, now?: () => number): ServerCaches {
  return {
    deliveries: new TtlCache<Delivery[]>({ ttlMs, now }),
    announcements: new TtlCache<Announcement[]>({ ttlMs, now }),
    events: new TtlCache<CalendarEvent[]>({ ttlMs, now }),
  };
}

export interface CreateServerOptions {
  reader: BuildingLinkReader;
  caches?: ServerCaches;
  cacheTtlMs?: number;
}

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

const PaginationFields = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(20)
    .describe("Maximum number of items to return (1-100)"),
  offset: z
    .number()
    .int()
    .min(0)
    .default(0)
    .describe("Number of items to skip for pagination"),
  response_format: z
    .enum(ResponseFormat)
    .default(ResponseFormat.MARKDOWN)
    .describe("'markdown' for readable text, 'json' for structured data"),
};

const DeliveriesInputSchema = z.strictObject({
  ...PaginationFields,
});

const AnnouncementsInputSchema = z.strictObject({
  ...PaginationFields,
});

const IsoDateOrDateTimeSchema = z.union([
  z.iso.datetime({ offset: true, local: true }),
  z.iso.date(),
]);

const EventsInputSchema = z.strictObject({
  from_date_time: IsoDateOrDateTimeSchema.optional().describe(
    "Optional inclusive lower bound as ISO 8601 date or datetime, e.g. '2026-12-24' or '2026-12-24T00:00:00Z'",
  ),
  to_date_time: IsoDateOrDateTimeSchema.optional().describe(
    "Optional inclusive upper bound as ISO 8601 date or datetime, e.g. '2026-12-31' or '2026-12-31T23:59:59Z'",
  ),
  ...PaginationFields,
});

/**
 * Server factory: returns a fresh McpServer per stdio connection or HTTP request.
 * Shared reader and caches live outside the factory so state is never reused across MCP instances.
 */
export function createServer(options: CreateServerOptions): McpServer {
  const { reader } = options;
  const caches = options.caches ?? createServerCaches(options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS);

  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  server.registerTool(
    "buildinglink_get_deliveries",
    {
      title: "Get BuildingLink Deliveries",
      description: `List open packages and deliveries currently waiting for pickup in BuildingLink.

Returns a paginated page of deliveries (carrier, tracking/comment, received timestamp in UTC).
When more deliveries exist, the response includes next_offset; call again with that offset.

Examples:
  - "Do I have any packages?" -> {}
  - "Fetch deliveries as JSON" -> { response_format: "json" }
Use buildinglink_get_announcements for building notices or buildinglink_get_events for calendar events.`,
      inputSchema: DeliveriesInputSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ limit, offset, response_format }, ctx) => {
      try {
        const deliveries = await caches.deliveries.getOrLoad("deliveries", async () => {
          const raw = await reader.getDeliveries(ctx.mcpReq.signal);
          return z.array(DeliverySchema).parse(raw);
        });

        return buildPaginatedResult({
          key: "deliveries",
          allItems: deliveries,
          limit,
          offset,
          responseFormat: response_format,
          heading: "Open BuildingLink Deliveries",
          emptyMessage: "No open deliveries waiting for pickup.",
          formatItem: formatDelivery,
          truncateItem: truncateDelivery,
        });
      } catch (error) {
        throw sanitizeToolError(error, "buildinglink_get_deliveries");
      }
    },
  );

  server.registerTool(
    "buildinglink_get_announcements",
    {
      title: "Get BuildingLink Announcements",
      description: `List active building announcements posted in BuildingLink.

Returns a paginated page of announcements (title, active date range, body text).
When more announcements exist, the response includes next_offset; call again with that offset.

Examples:
  - "Any building notices?" -> {}
  - "Fetch announcements as JSON" -> { response_format: "json" }
Use buildinglink_get_deliveries for packages or buildinglink_get_events for calendar events.`,
      inputSchema: AnnouncementsInputSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ limit, offset, response_format }, ctx) => {
      try {
        const announcements = await caches.announcements.getOrLoad("announcements", async () => {
          const raw = await reader.getAnnouncements(ctx.mcpReq.signal);
          return z.array(AnnouncementSchema).parse(raw);
        });

        return buildPaginatedResult({
          key: "announcements",
          allItems: announcements,
          limit,
          offset,
          responseFormat: response_format,
          heading: "Active BuildingLink Announcements",
          emptyMessage: "No active building announcements.",
          formatItem: formatAnnouncement,
          truncateItem: truncateAnnouncement,
        });
      } catch (error) {
        throw sanitizeToolError(error, "buildinglink_get_announcements");
      }
    },
  );

  server.registerTool(
    "buildinglink_get_events",
    {
      title: "Get BuildingLink Events",
      description: `List upcoming or date-filtered resident calendar events in BuildingLink.

Returns a paginated page of events (title, start/end datetime, location, description).
When more events exist, the response includes next_offset; call again with that offset.

Examples:
  - "What building events are coming up?" -> {}
  - "Events next week" -> { from_date_time: "2026-12-24", to_date_time: "2026-12-31" }
Use buildinglink_get_announcements for notices or buildinglink_get_deliveries for packages.`,
      inputSchema: EventsInputSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ from_date_time, to_date_time, limit, offset, response_format }, ctx) => {
      if (from_date_time && to_date_time) {
        const fromMs = Date.parse(from_date_time);
        const toMs = Date.parse(to_date_time);
        if (!Number.isNaN(fromMs) && !Number.isNaN(toMs) && fromMs > toMs) {
          throw new Error(
            `Invalid date range: from_date_time (${from_date_time}) must not be after to_date_time (${to_date_time}).`,
          );
        }
      }

      try {
        const cacheKey = `events:${from_date_time ?? ""}:${to_date_time ?? ""}`;
        const events = await caches.events.getOrLoad(cacheKey, async () => {
          const raw = await reader.getEvents({
            fromDateTime: from_date_time,
            toDateTime: to_date_time,
            signal: ctx.mcpReq.signal,
          });
          return z.array(CalendarEventSchema).parse(raw);
        });

        return buildPaginatedResult({
          key: "events",
          allItems: events,
          limit,
          offset,
          responseFormat: response_format,
          heading: "BuildingLink Calendar Events",
          emptyMessage: "No matching calendar events found.",
          formatItem: formatEvent,
          truncateItem: truncateEvent,
        });
      } catch (error) {
        throw sanitizeToolError(error, "buildinglink_get_events");
      }
    },
  );

  return server;
}

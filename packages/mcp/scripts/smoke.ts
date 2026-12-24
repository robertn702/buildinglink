/**
 * Self-check: starts the built server over stdio in mock mode, exercises all tools,
 * checks annotations and invalid-input rejection, and exits non-zero on failure.
 * Run with: bun run build && bun run smoke
 */
import { strict as assert } from "node:assert";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import * as z from "zod/v4";

const distEntry = fileURLToPath(new URL("../dist/index.js", import.meta.url));

const DeliveriesPageSchema = z.object({
  total: z.number().int().min(0),
  count: z.number().int().min(0),
  offset: z.number().int().min(0),
  has_more: z.boolean(),
  next_offset: z.number().int().optional(),
  deliveries: z.array(
    z.object({
      id: z.string(),
      carrier: z.string(),
      tracking_or_comment: z.string().nullable(),
      received_utc: z.string().nullable(),
    }),
  ),
});

const AnnouncementsPageSchema = z.object({
  total: z.number().int().min(0),
  count: z.number().int().min(0),
  offset: z.number().int().min(0),
  has_more: z.boolean(),
  announcements: z.array(z.object({ id: z.union([z.number(), z.string()]), title: z.string() })),
});

const EventsPageSchema = z.object({
  total: z.number().int().min(0),
  count: z.number().int().min(0),
  offset: z.number().int().min(0),
  has_more: z.boolean(),
  events: z.array(z.object({ id: z.union([z.number(), z.string()]), title: z.string() })),
});

async function main(): Promise<void> {
  const client = new Client({ name: "buildinglink-smoke-test", version: "0.1.0" });
  await client.connect(
    new StdioClientTransport({
      command: "node",
      args: [distEntry],
      env: {
        ...getDefaultEnvironment(),
        BUILDINGLINK_MOCK: "1",
        TRANSPORT: "stdio",
      },
    }),
  );

  try {
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      [
        "buildinglink_get_announcements",
        "buildinglink_get_deliveries",
        "buildinglink_get_events",
      ],
    );

    for (const tool of tools) {
      assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} must be readOnlyHint=true`);
      assert.equal(
        tool.annotations?.destructiveHint,
        false,
        `${tool.name} must be destructiveHint=false`,
      );
      assert.equal(
        tool.annotations?.idempotentHint,
        true,
        `${tool.name} must be idempotentHint=true`,
      );
      assert.equal(
        tool.annotations?.openWorldHint,
        true,
        `${tool.name} must be openWorldHint=true`,
      );
    }

    // Markdown default call
    const deliveriesMd = await client.callTool({
      name: "buildinglink_get_deliveries",
      arguments: { limit: 1 },
    });
    assert.ok(!deliveriesMd.isError, `deliveries markdown failed: ${JSON.stringify(deliveriesMd)}`);

    // JSON structuredContent calls
    const deliveriesJson = await client.callTool({
      name: "buildinglink_get_deliveries",
      arguments: { limit: 5, offset: 0, response_format: "json" },
    });
    assert.ok(!deliveriesJson.isError, `deliveries json failed: ${JSON.stringify(deliveriesJson)}`);
    const deliveriesPage = DeliveriesPageSchema.parse(deliveriesJson.structuredContent);
    assert.ok(deliveriesPage.deliveries.length >= 1, "expected at least one mock delivery");

    const announcementsJson = await client.callTool({
      name: "buildinglink_get_announcements",
      arguments: { response_format: "json" },
    });
    assert.ok(
      !announcementsJson.isError,
      `announcements json failed: ${JSON.stringify(announcementsJson)}`,
    );
    const announcementsPage = AnnouncementsPageSchema.parse(announcementsJson.structuredContent);
    assert.ok(
      announcementsPage.announcements.length >= 1,
      "expected at least one mock announcement",
    );

    const eventsJson = await client.callTool({
      name: "buildinglink_get_events",
      arguments: {
        from_date_time: "2026-12-24",
        to_date_time: "2026-12-31T23:59:59Z",
        response_format: "json",
      },
    });
    assert.ok(!eventsJson.isError, `events json failed: ${JSON.stringify(eventsJson)}`);
    const eventsPage = EventsPageSchema.parse(eventsJson.structuredContent);
    assert.ok(eventsPage.events.length >= 1, "expected at least one mock event");

    // Invalid input tests: strictObject unknown field, out-of-range limit, inverted date range
    const unknownArg = await client.callTool({
      name: "buildinglink_get_deliveries",
      arguments: { unexpected: true },
    });
    assert.equal(unknownArg.isError, true, "unknown argument should be rejected");

    const badLimit = await client.callTool({
      name: "buildinglink_get_deliveries",
      arguments: { limit: 0 },
    });
    assert.equal(badLimit.isError, true, "limit=0 should be rejected");

    const badRange = await client.callTool({
      name: "buildinglink_get_events",
      arguments: { from_date_time: "2026-12-31", to_date_time: "2026-12-24" },
    });
    assert.equal(badRange.isError, true, "inverted date range should be rejected");

    console.error("Smoke test passed (stdio + mock + annotations + invalid inputs)");
  } finally {
    await client.close();
  }
}

await main();

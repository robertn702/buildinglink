import type { Announcement, CalendarEvent, Delivery } from "@robertn702/buildinglink-api";
import { CHARACTER_LIMIT } from "./constants.js";

const TRUNCATION_SUFFIX = "... [truncated]";

export enum ResponseFormat {
  MARKDOWN = "markdown",
  JSON = "json",
}

function truncateText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  if (maxChars <= TRUNCATION_SUFFIX.length) {
    return value.slice(0, Math.max(0, maxChars));
  }
  return `${value.slice(0, maxChars - TRUNCATION_SUFFIX.length)}${TRUNCATION_SUFFIX}`;
}

export function truncateDelivery(delivery: Delivery, maxChars: number): Delivery {
  if (!delivery.tracking_or_comment) return delivery;
  return {
    ...delivery,
    tracking_or_comment: truncateText(delivery.tracking_or_comment, maxChars),
  };
}

export function truncateAnnouncement(announcement: Announcement, maxChars: number): Announcement {
  return {
    ...announcement,
    body: truncateText(announcement.body, maxChars),
  };
}

export function truncateEvent(event: CalendarEvent, maxChars: number): CalendarEvent {
  return {
    ...event,
    description: truncateText(event.description, maxChars),
  };
}

export function formatDelivery(delivery: Delivery): string {
  const lines = [`## ${delivery.carrier} (${delivery.id})`];
  if (delivery.tracking_or_comment) {
    lines.push(`- Tracking / Note: ${delivery.tracking_or_comment}`);
  }
  if (delivery.received_utc) {
    lines.push(`- Received (UTC): ${delivery.received_utc}`);
  }
  return lines.join("\n");
}

export function formatAnnouncement(announcement: Announcement): string {
  const title = announcement.title || "Untitled Announcement";
  const lines = [`## ${title} (${String(announcement.id)})`];
  if (announcement.startDate || announcement.endDate) {
    const start = announcement.startDate || "unspecified";
    const end = announcement.endDate || "unspecified";
    lines.push(`- Active: ${start} to ${end}`);
  }
  if (announcement.body) {
    lines.push("", announcement.body);
  }
  return lines.join("\n");
}

export function formatEvent(event: CalendarEvent): string {
  const title = event.title || "Untitled Event";
  const lines = [`## ${title} (${String(event.id)})`];
  if (event.startDateTime || event.endDateTime) {
    const start = event.startDateTime || "unspecified";
    const end = event.endDateTime || "unspecified";
    lines.push(`- When: ${start} to ${end}`);
  }
  if (event.location) {
    lines.push(`- Location: ${event.location}`);
  }
  if (event.description) {
    lines.push("", event.description);
  }
  return lines.join("\n");
}

export interface PaginatedResultOptions<T, K extends string> {
  key: K;
  allItems: T[];
  limit: number;
  offset: number;
  responseFormat: ResponseFormat;
  heading: string;
  emptyMessage: string;
  formatItem: (item: T) => string;
  truncateItem?: (item: T, maxChars: number) => T;
  characterLimit?: number;
}

export type ToolTextResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

/**
 * Slices items to [offset, offset + limit), enforces CHARACTER_LIMIT by returning fewer
 * items (and truncating an oversized single item's body field if needed), and returns
 * either Markdown or JSON + structuredContent.
 */
export function buildPaginatedResult<T, K extends string>(
  options: PaginatedResultOptions<T, K>,
): ToolTextResult {
  const {
    key,
    allItems,
    limit,
    offset,
    responseFormat,
    heading,
    emptyMessage,
    formatItem,
    truncateItem,
    characterLimit = CHARACTER_LIMIT,
  } = options;

  const total = allItems.length;
  let pageItems = allItems.slice(offset, offset + limit);

  const render = (items: T[], truncated = false) => {
    const nextOffset = offset + items.length;
    const hasMore = total > nextOffset;
    const page: Record<string, unknown> = {
      total,
      count: items.length,
      offset,
      [key]: items,
      has_more: hasMore,
      ...(hasMore ? { next_offset: nextOffset } : {}),
      ...(truncated ? { truncated: true } : {}),
    };

    if (responseFormat === ResponseFormat.JSON) {
      return { page, text: JSON.stringify(page, null, 2) };
    }

    if (items.length === 0) {
      const text =
        total > 0 && offset >= total
          ? `${emptyMessage} (offset=${offset} is past the end of ${total} total item(s)).`
          : emptyMessage;
      return { page, text };
    }

    const lines = [
      `# ${heading}`,
      `Showing ${items.length} of ${total}${offset > 0 ? ` (starting at offset ${offset})` : ""}.`,
      "",
      items.map(formatItem).join("\n\n"),
    ];
    if (truncated) {
      lines.push("", `Note: Item text was truncated to stay within the ${characterLimit}-character limit.`);
    }
    if (hasMore) {
      lines.push("", `More results: call again with offset=${nextOffset}.`);
    }
    return { page, text: lines.join("\n") };
  };

  let rendered = render(pageItems);
  while (pageItems.length > 1 && rendered.text.length > characterLimit) {
    pageItems = pageItems.slice(0, Math.ceil(pageItems.length / 2));
    rendered = render(pageItems);
  }

  // Handle a single oversized item that still exceeds characterLimit.
  const onlyItem = pageItems[0];
  if (pageItems.length === 1 && onlyItem !== undefined && rendered.text.length > characterLimit) {
    if (truncateItem) {
      let lo = 0;
      let hi = characterLimit;
      let best: ReturnType<typeof render> | undefined;
      while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        const candidate = render([truncateItem(onlyItem, mid)], true);
        if (candidate.text.length <= characterLimit) {
          best = candidate;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (best) {
        rendered = best;
      }
    }

    if (rendered.text.length > characterLimit) {
      const message = `Item at offset=${offset} exceeds the ${characterLimit}-character response limit even after truncation. Request a smaller page or check BuildingLink directly.`;
      return {
        isError: true,
        content: [{ type: "text", text: message.slice(0, characterLimit) }],
      };
    }
  }

  if (responseFormat === ResponseFormat.JSON) {
    return {
      content: [{ type: "text", text: rendered.text }],
      structuredContent: rendered.page,
    };
  }

  return {
    content: [{ type: "text", text: rendered.text }],
  };
}

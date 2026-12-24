import type { Announcement, CalendarEvent, Delivery } from "./models.js";

/** Read-only source interface implemented by both BuildingLinkClient and mock fixtures. */
export interface BuildingLinkReader {
  getDeliveries(signal?: AbortSignal): Promise<Delivery[]>;
  getAnnouncements(signal?: AbortSignal): Promise<Announcement[]>;
  getEvents(options?: { fromDateTime?: string; toDateTime?: string; signal?: AbortSignal }): Promise<CalendarEvent[]>;
}

export function createMockBuildingLinkReader(): BuildingLinkReader {
  return {
    async getDeliveries() {
      return [
        {
          id: "mock-pkg-1",
          carrier: "Amazon",
          tracking_or_comment: "TBA000000000001 (shelf A2)",
          received_utc: "2026-12-23T18:15:00Z",
        },
        {
          id: "mock-pkg-2",
          carrier: "UPS",
          tracking_or_comment: "1Z999AA10123456784",
          received_utc: "2026-12-23T21:40:00Z",
        },
      ];
    },
    async getAnnouncements() {
      return [
        {
          id: 101,
          title: "Holiday Package Room Hours",
          body: "The package room closes at 6 PM on Dec 24 and reopens Dec 26 at 8 AM.",
          startDate: "2026-12-20T00:00:00Z",
          endDate: "2026-12-27T00:00:00Z",
        },
      ];
    },
    async getEvents() {
      return [
        {
          id: 201,
          title: "Winter Lobby Social",
          description: "Hot cocoa and cider in the main lobby.",
          startDateTime: "2026-12-28T18:00:00Z",
          endDateTime: "2026-12-28T20:00:00Z",
          location: "Main Lobby",
        },
      ];
    },
  };
}

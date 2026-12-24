import { randomUUID } from "node:crypto";
import * as z from "zod/v4";
import { BuildingLinkAuth, type BuildingLinkAuthOptions } from "./auth.js";
import {
  API_HOST,
  CALENDAR_HOST,
  CONTENT_HOST,
  DEFAULT_API_KEY,
  DEFAULT_APIM_SUBSCRIPTION_KEY,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_USER_AGENT,
  EVENTLOG_HOST,
  USERS_HOST,
} from "./const.js";
import { ApiError } from "./exceptions.js";
import {
  AnnouncementSchema,
  CalendarEventSchema,
  PackageResponseSchema,
  PropertySchema,
  UserProfileSchema,
  type Announcement,
  type CalendarEvent,
  type Delivery,
  type Property,
  type UserProfile,
} from "./models.js";

export interface BuildingLinkClientOptions extends BuildingLinkAuthOptions {
  apiKey?: string;
  apimSubscriptionKey?: string;
  deviceId?: string;
  timeoutMs?: number;
}

export interface GetEventsOptions {
  fromDateTime?: string;
  toDateTime?: string;
  signal?: AbortSignal;
}

function hostAuthHeaders(
  url: string,
  apiKey: string,
  apimSubscriptionKey: string,
): Record<string, string> {
  const host = new URL(url).hostname;
  if (host === "api.buildinglink.com") {
    return { "Ocp-Apim-Subscription-Key": apimSubscriptionKey };
  }
  if (host.endsWith("-us1.buildinglink.com")) {
    return { "X-API-Key": apiKey };
  }
  return {};
}

/**
 * Strictly read-only client for BuildingLink's resident API.
 * Only issues HTTP GET requests to domain endpoints.
 */
export class BuildingLinkClient {
  readonly auth: BuildingLinkAuth;
  readonly deviceId: string;

  private readonly apiKey: string;
  private readonly apimSubscriptionKey: string;
  private readonly userAgent: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: BuildingLinkClientOptions) {
    this.auth = new BuildingLinkAuth(options);
    this.deviceId = options.deviceId ?? randomUUID();
    this.apiKey = options.apiKey ?? DEFAULT_API_KEY;
    this.apimSubscriptionKey = options.apimSubscriptionKey ?? DEFAULT_APIM_SUBSCRIPTION_KEY;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async getJson(
    baseUrl: string,
    params?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const url = new URL(baseUrl);
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        url.searchParams.set(k, v);
      }
    }
    url.searchParams.set("device-id", this.deviceId);

    const run = async (forceRefresh: boolean): Promise<Response> => {
      if (forceRefresh) this.auth.invalidateAccessToken();
      const accessToken = await this.auth.getAccessToken(signal);
      const timeout = AbortSignal.timeout(this.timeoutMs);
      const reqSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      try {
        return await this.fetchImpl(url.toString(), {
          method: "GET",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: "application/json",
            "User-Agent": this.userAgent,
            "X-Correlation-Id": randomUUID(),
            ...hostAuthHeaders(baseUrl, this.apiKey, this.apimSubscriptionKey),
          },
          signal: reqSignal,
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === "TimeoutError") {
          throw new Error(`BuildingLink API did not respond within ${this.timeoutMs}ms.`);
        }
        throw err;
      }
    };

    let resp = await run(false);
    if (resp.status === 401) {
      resp = await run(true);
    }
    if (!resp.ok) {
      throw new ApiError(resp.status);
    }
    return resp.json();
  }

  /** Fetch open deliveries / packages waiting for pickup. */
  async getDeliveries(signal?: AbortSignal): Promise<Delivery[]> {
    const raw = await this.getJson(
      `${EVENTLOG_HOST}/event-log/integrations/resident-all`,
      {
        $expand: "Location,Type,Authorizations",
        $filter: "IsOpen eq true and Type/IsShownOnTenantHomePage eq true",
      },
      signal,
    );
    const parsed = PackageResponseSchema.parse(raw);
    return parsed.entities.map((pkg) => ({
      id: pkg.id,
      carrier: pkg.eventType?.abbreviatedDescription || "Unknown",
      tracking_or_comment: pkg.openComment ?? null,
      received_utc: pkg.openUtc ?? null,
    }));
  }

  /** Fetch active building announcements. */
  async getAnnouncements(signal?: AbortSignal): Promise<Announcement[]> {
    const raw = await this.getJson(`${CONTENT_HOST}/announcements/active`, undefined, signal);
    return z.array(AnnouncementSchema).parse(raw);
  }

  /** Fetch upcoming/filtered building calendar events. */
  async getEvents(options: GetEventsOptions = {}): Promise<CalendarEvent[]> {
    const params: Record<string, string> = {};
    if (options.fromDateTime) params.FromDateTime = options.fromDateTime;
    if (options.toDateTime) params.ToDateTime = options.toDateTime;
    const raw = await this.getJson(`${CALENDAR_HOST}/resident/events/filteredeventsrsvp`, params, options.signal);
    return z.array(CalendarEventSchema).parse(raw);
  }

  /** Fetch properties authorized for the logged-in resident. */
  async getProperties(signal?: AbortSignal): Promise<Property[]> {
    const raw = await this.getJson(
      `${API_HOST}/Properties/AuthenticatedUser/v1/property/authorized-properties`,
      { TypeNodeFilter: "/5/" },
      signal,
    );
    const wrapped = z.object({ properties: z.array(PropertySchema) }).safeParse(raw);
    if (wrapped.success) return wrapped.data.properties;
    return z.array(PropertySchema).parse(raw);
  }

  /** Fetch the authenticated resident's profile. */
  async getUserProfile(signal?: AbortSignal): Promise<UserProfile> {
    const raw = await this.getJson(`${USERS_HOST}/users/authenticated`, undefined, signal);
    return UserProfileSchema.parse(raw);
  }
}

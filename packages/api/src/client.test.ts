import { describe, expect, it, vi } from "vitest";
import {
  BuildingLinkAuth,
  BuildingLinkClient,
  createPkcePair,
  ensureAuthOrigin,
  extractFormAction,
  extractHiddenInputs,
} from "./index.js";

describe("auth helpers", () => {
  it("generates base64url PKCE pair", () => {
    const { verifier, challenge } = createPkcePair();
    expect(verifier.length).toBeGreaterThan(40);
    expect(challenge).not.toMatch(/[+/=]/);
  });

  it("extracts hidden form fields and resolves form action", () => {
    const html = `
      <form action="/account/login?returnUrl=%2Fconnect%2Fauthorize" method="post">
        <input type="hidden" name="ReturnUrl" value="/connect/authorize?a=1&amp;b=2" />
        <input type="hidden" name="__RequestVerificationToken" value="abc123" />
        <input type="text" name="Username" value="ignored" />
      </form>`;
    expect(extractHiddenInputs(html)).toEqual({
      ReturnUrl: "/connect/authorize?a=1&b=2",
      __RequestVerificationToken: "abc123",
    });
    expect(extractFormAction(html, "https://auth.buildinglink.com/login")).toBe(
      "https://auth.buildinglink.com/account/login?returnUrl=%2Fconnect%2Fauthorize",
    );
  });

  it("rejects redirects outside auth.buildinglink.com", () => {
    expect(() => ensureAuthOrigin("https://auth.buildinglink.com/account/login")).not.toThrow();
    expect(() => ensureAuthOrigin("https://evil.example.com/steal")).toThrow(/auth\.buildinglink\.com/);
    expect(() => ensureAuthOrigin("http://auth.buildinglink.com/insecure")).toThrow(/auth\.buildinglink\.com/);
  });
});

describe("BuildingLinkAuth", () => {
  it("completes PKCE authorize + token exchange flow and preserves cookies", async () => {
    const seenUrls: string[] = [];
    let seenCookie = "";

    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      seenUrls.push(url);
      const headers = new Headers(init?.headers);

      if (url.startsWith("https://auth.buildinglink.com/connect/authorize")) {
        return new Response(
          '<form action="/account/login"><input type="hidden" name="__RequestVerificationToken" value="tok1"></form>',
          {
            status: 200,
            headers: { "set-cookie": "bl_session=xyz; Path=/; HttpOnly" },
          },
        );
      }
      if (url === "https://auth.buildinglink.com/account/login" && init?.method === "POST") {
        seenCookie = headers.get("cookie") ?? "";
        return new Response(null, {
          status: 302,
          headers: { location: "com.buildinglink.resident://oidc-callback?code=auth-code-99" },
        });
      }
      if (url === "https://auth.buildinglink.com/connect/token") {
        return Response.json({
          access_token: "access-1",
          token_type: "Bearer",
          expires_in: 900,
          refresh_token: "refresh-1",
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const auth = new BuildingLinkAuth({
      username: "user@example.com",
      password: "secret",
      fetchImpl,
    });
    const token = await auth.getAccessToken();
    expect(token).toBe("access-1");
    expect(auth.currentRefreshToken).toBe("refresh-1");
    expect(seenCookie).toContain("bl_session=xyz");
    expect(seenUrls).toHaveLength(3);
  });
});

describe("BuildingLinkClient", () => {
  it("sends X-API-Key to *-us1 hosts, retries once on 401, and parses deliveries/announcements/events", async () => {
    let packageCalls = 0;
    let refreshCalls = 0;
    const seenHeaders: Array<{ url: string; apiKey: string | null; auth: string | null; method: string }> = [];

    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      seenHeaders.push({
        url,
        apiKey: headers.get("x-api-key"),
        auth: headers.get("authorization"),
        method: init?.method ?? "GET",
      });

      if (url === "https://auth.buildinglink.com/connect/token") {
        refreshCalls += 1;
        return Response.json({
          access_token: `token-${refreshCalls}`,
          token_type: "Bearer",
          expires_in: 900,
          refresh_token: `refresh-${refreshCalls}`,
        });
      }
      if (url.includes("/event-log/integrations/resident-all")) {
        packageCalls += 1;
        if (packageCalls === 1) return new Response("expired", { status: 401 });
        return Response.json({
          entities: [
            {
              id: "pkg-1",
              openComment: "TBA123",
              openUtc: "2026-12-23T15:00:00Z",
              eventType: { id: "t1", abbreviatedDescription: "Amazon" },
            },
          ],
        });
      }
      if (url.includes("/announcements/active")) {
        return Response.json([{ id: 1, title: "Elevator", body: "Maintenance Friday" }]);
      }
      if (url.includes("/resident/events/filteredeventsrsvp")) {
        return Response.json([{ id: 2, title: "Coffee", location: "Lobby" }]);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const client = new BuildingLinkClient({
      refreshToken: "initial-refresh",
      deviceId: "dev-123",
      fetchImpl,
    });

    const deliveries = await client.getDeliveries();
    const announcements = await client.getAnnouncements();
    const events = await client.getEvents({ fromDateTime: "2026-12-24T00:00:00Z" });

    expect(deliveries).toEqual([
      {
        id: "pkg-1",
        carrier: "Amazon",
        tracking_or_comment: "TBA123",
        received_utc: "2026-12-23T15:00:00Z",
      },
    ]);
    expect(announcements[0]?.title).toBe("Elevator");
    expect(events[0]?.location).toBe("Lobby");
    expect(refreshCalls).toBe(2);

    const apiCalls = seenHeaders.filter((h) => !h.url.includes("auth.buildinglink.com"));
    expect(apiCalls.every((c) => c.method === "GET")).toBe(true);
    expect(apiCalls.every((c) => Boolean(c.apiKey))).toBe(true);
    expect(apiCalls.every((c) => c.url.includes("device-id=dev-123"))).toBe(true);
  });
});

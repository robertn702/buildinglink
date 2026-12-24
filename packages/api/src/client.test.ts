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
  it("completes PKCE authorize + token exchange flow, validates state, preserves cookies, and blocks token redirects", async () => {
    const seenUrls: string[] = [];
    let seenCookie = "";
    let capturedState = "";
    let tokenRedirectMode: RequestRedirect | undefined;

    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      seenUrls.push(url);
      const headers = new Headers(init?.headers);

      if (url.startsWith("https://auth.buildinglink.com/connect/authorize")) {
        capturedState = new URL(url).searchParams.get("state") ?? "";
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
          headers: {
            location: `com.buildinglink.resident://oidc-callback?code=auth-code-99&state=${encodeURIComponent(capturedState)}`,
          },
        });
      }
      if (url === "https://auth.buildinglink.com/connect/token") {
        tokenRedirectMode = init?.redirect;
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
    expect(tokenRedirectMode).toBe("error");
    expect(seenUrls).toHaveLength(3);
  });

  it("coalesces concurrent cold token refreshes into a single POST and preserves independent cancellation", async () => {
    let tokenPosts = 0;
    let releaseToken: (() => void) | undefined;
    const tokenGate = new Promise<void>((resolve) => {
      releaseToken = resolve;
    });

    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url === "https://auth.buildinglink.com/connect/token") {
        tokenPosts += 1;
        expect(init?.redirect).toBe("error");
        await tokenGate;
        return Response.json({
          access_token: "shared-access",
          token_type: "Bearer",
          expires_in: 900,
          refresh_token: "rotated-refresh",
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const auth = new BuildingLinkAuth({
      refreshToken: "initial-refresh",
      fetchImpl,
    });

    const ac = new AbortController();
    const p1 = auth.getAccessToken(ac.signal);
    const p2 = auth.getAccessToken();
    const p3 = auth.getAccessToken();

    ac.abort(new Error("caller-1 cancelled"));
    releaseToken?.();

    const [r1, r2, r3] = await Promise.allSettled([p1, p2, p3]);
    expect(r1.status).toBe("rejected");
    expect(r2).toEqual({ status: "fulfilled", value: "shared-access" });
    expect(r3).toEqual({ status: "fulfilled", value: "shared-access" });
    expect(tokenPosts).toBe(1);
    expect(auth.currentRefreshToken).toBe("rotated-refresh");
  });

  it("does not start authentication when given an already-aborted signal", async () => {
    const fetchImpl: typeof fetch = vi.fn(async () => new Response("unauthorized", { status: 401 }));
    const auth = new BuildingLinkAuth({
      refreshToken: "initial-refresh",
      fetchImpl,
    });

    const ac = new AbortController();
    ac.abort(new Error("already cancelled"));

    await expect(auth.getAccessToken(ac.signal)).rejects.toThrow(/already cancelled/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects OAuth callbacks with wrong redirect URI or mismatched state", async () => {
    const fetchBadState: typeof fetch = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: "com.buildinglink.resident://oidc-callback?code=c1&state=wrong" },
      }),
    );
    const authBadState = new BuildingLinkAuth({
      username: "user@example.com",
      password: "secret",
      fetchImpl: fetchBadState,
    });
    await expect(authBadState.getAccessToken()).rejects.toThrow(/state/i);

    const fetchBadUri: typeof fetch = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: "com.buildinglink.resident://other-path?code=c1&state=abc" },
      }),
    );
    const authBadUri = new BuildingLinkAuth({
      username: "user@example.com",
      password: "secret",
      fetchImpl: fetchBadUri,
    });
    await expect(authBadUri.getAccessToken()).rejects.toThrow(/redirect URI/i);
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

  it("unwraps authorized properties and rejects a property without streetAddress", async () => {
    const property = {
      id: "prop-1",
      legacyId: 101,
      name: "Example Towers",
      streetAddress: "1 Example Street",
      city: "Exampleville",
      state: "EX",
      zipCode: "00000",
      country: "US",
    };
    let data: unknown[] = [property];
    const fetchImpl: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url === "https://auth.buildinglink.com/connect/token") {
        return Response.json({ access_token: "access", refresh_token: "refresh" });
      }
      if (url.includes("/property/authorized-properties")) {
        return Response.json({
          firstName: "Test",
          lastName: "Resident",
          parentUserId: null,
          authorizedProperties: { count: data.length, data },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    const client = new BuildingLinkClient({ refreshToken: "initial-refresh", fetchImpl });

    expect(await client.getProperties()).toEqual([property]);

    data = [{ id: "prop-1", name: "Example Towers" }];
    await expect(client.getProperties()).rejects.toThrow(/streetAddress/);
  });

  it("parses profile emails and phone numbers and rejects a profile without them", async () => {
    const names = { id: "user-1", firstName: "Test", lastName: "Resident" };
    const phoneNumber = {
      id: "phone-1",
      countryCode: 1,
      number: 5550100,
      extension: null,
      isEmergencyNumber: false,
      isPreferred: true,
    };
    let profile: unknown = {
      ...names,
      legacyId: 101,
      userName: "test-resident",
      emails: ["resident@example.com"],
      middleName: null,
      typeId: 5,
      typeNode: "/5/",
      isAdminSubUser: false,
      isReadOnly: false,
      avatarId: "avatar-1",
      avatarUrl: "https://example.com/avatar.png",
      emergencyContactInfo: null,
      phoneNumbers: [
        {
          ...phoneNumber,
          legacyId: null,
          userId: "user-1",
          typeId: 1,
          notes: null,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        },
      ],
    };
    const fetchImpl: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url === "https://auth.buildinglink.com/connect/token") {
        return Response.json({ access_token: "access", refresh_token: "refresh" });
      }
      if (url.includes("/users/authenticated")) return Response.json(profile);
      throw new Error(`Unexpected URL: ${url}`);
    });
    const client = new BuildingLinkClient({ refreshToken: "initial-refresh", fetchImpl });

    expect(await client.getUserProfile()).toEqual({
      ...names,
      emails: ["resident@example.com"],
      phoneNumbers: [phoneNumber],
    });

    profile = names;
    await expect(client.getUserProfile()).rejects.toThrow(/emails[\s\S]*phoneNumbers/);

    profile = { ...names, emails: [], phoneNumbers: [{ ...phoneNumber, number: "not-a-number" }] };
    const error = await client.getUserProfile().catch((err: unknown) => err);
    expect(String(error)).toMatch(/phoneNumbers[\s\S]*number/);
    expect(String(error)).not.toContain("not-a-number");
  });
});

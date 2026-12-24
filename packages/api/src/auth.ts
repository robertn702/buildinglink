import { createHash, randomBytes } from "node:crypto";
import {
  AUTH_HOST,
  AUTHORIZE_URL,
  CLIENT_ID,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_TOKEN_EXPIRY_SECONDS,
  DEFAULT_USER_AGENT,
  MAX_REDIRECT_HOPS,
  REDIRECT_URI,
  SCOPE,
  TOKEN_URL,
} from "./const.js";
import { AuthenticationError, TokenExpiredError } from "./exceptions.js";
import { TokenResponseSchema } from "./models.js";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface BuildingLinkAuthOptions {
  username?: string;
  password?: string;
  refreshToken?: string;
  userAgent?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  onTokenUpdate?: (tokens: { accessToken: string; refreshToken?: string; expiresAtMs: number }) => void;
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function decodeHtmlEntities(value: string): string {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&#x27;", "'");
}

function getAttribute(tag: string, name: string): string | undefined {
  const regex = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const match = regex.exec(tag);
  if (!match) return undefined;
  const raw = match[1] ?? match[2] ?? match[3] ?? "";
  return decodeHtmlEntities(raw);
}

/** Extract hidden input fields from the login HTML form. */
export function extractHiddenInputs(html: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const inputTags = html.match(/<input\b[^>]*>/gi) ?? [];
  for (const tag of inputTags) {
    const type = getAttribute(tag, "type")?.toLowerCase();
    if (type !== "hidden") continue;
    const name = getAttribute(tag, "name");
    if (!name) continue;
    fields[name] = getAttribute(tag, "value") ?? "";
  }
  return fields;
}

/** Extract the first form action URL from an HTML page. */
export function extractFormAction(html: string, baseUrl: string): string {
  const formMatch = /<form\b[^>]*>/i.exec(html);
  const action = formMatch ? getAttribute(formMatch[0], "action") : undefined;
  return action ? new URL(action, baseUrl).toString() : baseUrl;
}

/** Reject any redirect or form POST target outside the exact BuildingLink auth origin. */
export function ensureAuthOrigin(url: string): void {
  const parsed = new URL(url);
  if (`${parsed.protocol}//${parsed.host}` !== AUTH_HOST) {
    throw new AuthenticationError("Unexpected redirect target outside auth.buildinglink.com during login.");
  }
}

function parseExpectedCallbackUri(): { protocol: string; host: string; pathname: string } {
  const parsed = new URL(REDIRECT_URI);
  return {
    protocol: parsed.protocol,
    host: parsed.host,
    pathname: parsed.pathname,
  };
}

function extractAuthorizationCode(callbackUrl: string, expectedState: string): string {
  const expected = parseExpectedCallbackUri();
  const parsed = new URL(callbackUrl);
  if (
    parsed.protocol !== expected.protocol ||
    parsed.host !== expected.host ||
    parsed.pathname !== expected.pathname
  ) {
    throw new AuthenticationError("OAuth callback URL did not match the expected redirect URI.");
  }
  const returnedState = parsed.searchParams.get("state");
  if (!returnedState || returnedState !== expectedState) {
    throw new AuthenticationError("OAuth callback state parameter was missing or did not match.");
  }
  const code = parsed.searchParams.get("code");
  if (!code) {
    throw new AuthenticationError("OAuth callback URL did not include an authorization code.");
  }
  return code;
}

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"),
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(
        signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

class SimpleCookieJar {
  private readonly cookies = new Map<string, string>();

  store(headers: Headers): void {
    const setCookies =
      typeof headers.getSetCookie === "function"
        ? headers.getSetCookie()
        : headers.get("set-cookie")
          ? [headers.get("set-cookie") ?? ""]
          : [];
    for (const raw of setCookies) {
      const pair = raw.split(";", 1)[0]?.trim();
      if (!pair) continue;
      const eqIndex = pair.indexOf("=");
      if (eqIndex <= 0) continue;
      const name = pair.slice(0, eqIndex).trim();
      const value = pair.slice(eqIndex + 1).trim();
      if (value === "") {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }

  header(): string | undefined {
    if (this.cookies.size === 0) return undefined;
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }
}

function combineSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/**
 * Manages BuildingLink OAuth2 authorization-code + PKCE tokens.
 * Keeps credentials strictly in memory on the host; never logs secrets.
 */
export class BuildingLinkAuth {
  private readonly username?: string;
  private readonly password?: string;
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly onTokenUpdate?: BuildingLinkAuthOptions["onTokenUpdate"];

  private accessToken?: string;
  private refreshToken?: string;
  private expiresAtMs = 0;
  private inFlightAuth?: Promise<string>;

  constructor(options: BuildingLinkAuthOptions) {
    if ((!options.username || !options.password) && !options.refreshToken) {
      throw new AuthenticationError(
        "Provide either username + password or refreshToken to authenticate with BuildingLink.",
      );
    }
    this.username = options.username;
    this.password = options.password;
    this.refreshToken = options.refreshToken;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
    this.onTokenUpdate = options.onTokenUpdate;
  }

  get currentRefreshToken(): string | undefined {
    return this.refreshToken;
  }

  isTokenValid(leewayMs = 30_000): boolean {
    return Boolean(this.accessToken) && this.now() < this.expiresAtMs - leewayMs;
  }

  invalidateAccessToken(): void {
    this.accessToken = undefined;
    this.expiresAtMs = 0;
  }

  async getAccessToken(signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();

    if (this.isTokenValid() && this.accessToken) {
      return this.accessToken;
    }

    if (!this.inFlightAuth) {
      // Do not tie the shared auth operation to one caller's signal; each caller
      // observes its own abort signal via raceWithSignal().
      const pending = this.acquireAccessToken().finally(() => {
        this.inFlightAuth = undefined;
      });
      // Prevent unhandledRejection if all waiting callers abort before settlement.
      pending.catch(() => {});
      this.inFlightAuth = pending;
    }

    return raceWithSignal(this.inFlightAuth, signal);
  }

  private async acquireAccessToken(): Promise<string> {
    if (this.refreshToken) {
      try {
        return await this.refreshAccessToken();
      } catch (err) {
        if (!this.username || !this.password) {
          throw new TokenExpiredError(
            "BuildingLink refresh token was rejected and no username/password is configured.",
            { cause: err },
          );
        }
      }
    }

    if (this.username && this.password) {
      return this.loginWithCredentials();
    }

    throw new AuthenticationError("No valid BuildingLink authentication method available.");
  }

  async refreshAccessToken(signal?: AbortSignal): Promise<string> {
    if (!this.refreshToken) {
      throw new AuthenticationError("No BuildingLink refresh token is available.");
    }

    const body = new URLSearchParams({
      client_id: CLIENT_ID,
      grant_type: "refresh_token",
      refresh_token: this.refreshToken,
    });

    const resp = await this.fetchImpl(TOKEN_URL, {
      method: "POST",
      headers: {
        "User-Agent": this.userAgent,
        "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
      },
      body,
      redirect: "error",
      signal: combineSignal(signal),
    });

    if (!resp.ok) {
      throw new AuthenticationError(`BuildingLink token refresh failed (HTTP ${resp.status}).`);
    }

    return this.storeTokenPayload(await resp.json());
  }

  async loginWithCredentials(signal?: AbortSignal): Promise<string> {
    if (!this.username || !this.password) {
      throw new AuthenticationError("BuildingLink username and password are required.");
    }

    const { verifier, challenge } = createPkcePair();
    const state = randomBytes(16).toString("base64url");
    const authorizeUrl = new URL(AUTHORIZE_URL);
    authorizeUrl.search = new URLSearchParams({
      client_id: CLIENT_ID,
      response_type: "code",
      redirect_uri: REDIRECT_URI,
      scope: SCOPE,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
      nonce: randomBytes(16).toString("base64url"),
    }).toString();

    const code = await this.walkAuthorizeFlow(authorizeUrl.toString(), state, signal);
    return this.exchangeCode(code, verifier, signal);
  }

  private async walkAuthorizeFlow(
    startUrl: string,
    expectedState: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const callbackScheme = `${REDIRECT_URI.split(":", 1)[0]}:`;
    const jar = new SimpleCookieJar();
    let currentUrl = startUrl;
    let submitted = false;

    ensureAuthOrigin(currentUrl);

    for (let hop = 0; hop < MAX_REDIRECT_HOPS; hop += 1) {
      const headers: Record<string, string> = { "User-Agent": this.userAgent };
      const cookieHeader = jar.header();
      if (cookieHeader) headers.Cookie = cookieHeader;

      const resp = await this.fetchImpl(currentUrl, {
        method: "GET",
        headers,
        redirect: "manual",
        signal: combineSignal(signal),
      });
      jar.store(resp.headers);

      if (REDIRECT_STATUSES.has(resp.status)) {
        const location = resp.headers.get("location");
        if (!location) {
          throw new AuthenticationError("BuildingLink login redirect missing Location header.");
        }
        if (location.startsWith(callbackScheme)) {
          return extractAuthorizationCode(location, expectedState);
        }
        currentUrl = new URL(location, currentUrl).toString();
        ensureAuthOrigin(currentUrl);
        continue;
      }

      if (resp.status !== 200 || submitted) {
        throw new AuthenticationError("Invalid BuildingLink username or password.");
      }

      const html = await resp.text();
      const formUrl = extractFormAction(html, currentUrl);
      ensureAuthOrigin(formUrl);

      const formFields = extractHiddenInputs(html);
      formFields.Username = this.username ?? "";
      formFields.Password = this.password ?? "";
      formFields.RememberLogin = "false";

      const postHeaders: Record<string, string> = {
        "User-Agent": this.userAgent,
        "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
      };
      const postCookie = jar.header();
      if (postCookie) postHeaders.Cookie = postCookie;

      submitted = true;
      const postResp = await this.fetchImpl(formUrl, {
        method: "POST",
        headers: postHeaders,
        body: new URLSearchParams(formFields),
        redirect: "manual",
        signal: combineSignal(signal),
      });
      jar.store(postResp.headers);

      if (REDIRECT_STATUSES.has(postResp.status)) {
        const location = postResp.headers.get("location");
        if (!location) {
          throw new AuthenticationError("BuildingLink login POST redirect missing Location header.");
        }
        if (location.startsWith(callbackScheme)) {
          return extractAuthorizationCode(location, expectedState);
        }
        currentUrl = new URL(location, formUrl).toString();
        ensureAuthOrigin(currentUrl);
        continue;
      }

      throw new AuthenticationError("Invalid BuildingLink username or password.");
    }

    throw new AuthenticationError("Too many redirects during BuildingLink login.");
  }

  private async exchangeCode(code: string, verifier: string, signal?: AbortSignal): Promise<string> {
    const body = new URLSearchParams({
      client_id: CLIENT_ID,
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    });

    const resp = await this.fetchImpl(TOKEN_URL, {
      method: "POST",
      headers: {
        "User-Agent": this.userAgent,
        "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
      },
      body,
      redirect: "error",
      signal: combineSignal(signal),
    });

    if (!resp.ok) {
      throw new AuthenticationError(`BuildingLink authorization code exchange failed (HTTP ${resp.status}).`);
    }

    return this.storeTokenPayload(await resp.json());
  }

  private storeTokenPayload(raw: unknown): string {
    const parsed = TokenResponseSchema.parse(raw);
    this.accessToken = parsed.access_token;
    if (parsed.refresh_token) {
      this.refreshToken = parsed.refresh_token;
    }
    const expiresIn = parsed.expires_in || DEFAULT_TOKEN_EXPIRY_SECONDS;
    this.expiresAtMs = this.now() + expiresIn * 1000;
    this.onTokenUpdate?.({
      accessToken: this.accessToken,
      refreshToken: this.refreshToken,
      expiresAtMs: this.expiresAtMs,
    });
    return this.accessToken;
  }
}

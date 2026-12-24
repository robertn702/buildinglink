import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadReaderFromEnv } from "./config.js";

const TOKEN_URL = "https://auth.buildinglink.com/connect/token";
const AUTHORIZE_URL = "https://auth.buildinglink.com/connect/authorize";

let dir: string;
let tokenFile: string;
let requests: string[];
let sentTokens: (string | null)[];
let loginForms: (string | null)[][];
/** Refresh tokens the fake auth server returns, in order. It rejects token requests once empty. */
let issuedTokens: string[];
/** When set, the fake server rejects refreshes and completes the credential login instead. */
let acceptLogin: boolean;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "buildinglink-config-"));
  tokenFile = join(dir, "state", "nested", "refresh-token");
  requests = [];
  sentTokens = [];
  loginForms = [];
  issuedTokens = [];
  acceptLogin = false;
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push(url);
    const body = init?.body instanceof URLSearchParams ? init.body : new URLSearchParams();
    if (acceptLogin && url.startsWith(AUTHORIZE_URL)) {
      if (init?.method !== "POST") return new Response('<form method="post"></form>');
      loginForms.push([body.get("Username"), body.get("Password")]);
      const callback = new URL("com.buildinglink.resident://oidc-callback?code=synthetic-code");
      callback.searchParams.set("state", new URL(url).searchParams.get("state") ?? "");
      return new Response(null, { status: 302, headers: { location: callback.toString() } });
    }
    if (url !== TOKEN_URL) return new Response(null, { status: 500 });
    const isRefresh = body.get("grant_type") === "refresh_token";
    if (isRefresh) sentTokens.push(body.get("refresh_token"));
    if (isRefresh && acceptLogin) return new Response(null, { status: 400 });
    const refreshToken = issuedTokens.shift();
    if (!refreshToken) return new Response(null, { status: 400 });
    // Expires within the auth leeway, so every read refreshes again.
    return Response.json({ access_token: "synthetic-access", refresh_token: refreshToken, expires_in: 1 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function writeTokenFile(content: string): void {
  mkdirSync(dirname(tokenFile), { recursive: true });
  writeFileSync(tokenFile, content);
}

/** Authenticates against the fake server. The resident request that follows always fails. */
async function authenticate(env: NodeJS.ProcessEnv): Promise<void> {
  await expect(loadReaderFromEnv(env).reader.getDeliveries()).rejects.toThrow();
}

const login = { BUILDINGLINK_USERNAME: "synthetic-user", BUILDINGLINK_PASSWORD: "synthetic-password" };

describe("loadReaderFromEnv credentials", () => {
  it("falls back to username/password when the refresh token is rejected", async () => {
    await authenticate({ ...login, BUILDINGLINK_REFRESH_TOKEN: "env-token" });
    expect(sentTokens).toEqual(["env-token"]);
    expect(requests[1]?.startsWith(AUTHORIZE_URL)).toBe(true);
  });

  it("accepts a refresh token alone", async () => {
    await authenticate({ BUILDINGLINK_REFRESH_TOKEN: "env-token" });
    expect(requests).toEqual([TOKEN_URL]);
  });

  it("accepts username/password alone", async () => {
    await authenticate(login);
    expect(requests[0]?.startsWith(AUTHORIZE_URL)).toBe(true);
  });

  it("throws without usable credentials", () => {
    expect(() => loadReaderFromEnv({ BUILDINGLINK_USERNAME: "synthetic-user" })).toThrow(/Missing/);
    expect(() => loadReaderFromEnv({ BUILDINGLINK_REFRESH_TOKEN_FILE: tokenFile })).toThrow(/Missing/);
  });
});

describe("BUILDINGLINK_REFRESH_TOKEN_FILE", () => {
  const env = () => ({
    BUILDINGLINK_REFRESH_TOKEN: "env-token",
    BUILDINGLINK_REFRESH_TOKEN_FILE: ` ${tokenFile} `,
  });

  it("prefers the file over the environment token", async () => {
    writeTokenFile("file-token \n");
    await authenticate(env());
    expect(sentTokens).toEqual(["file-token"]);
  });

  it.each([undefined, "", " \n"])("uses the environment token when the file is %j", async (content) => {
    if (content !== undefined) writeTokenFile(content);
    await authenticate(env());
    expect(sentTokens).toEqual(["env-token"]);
  });

  it("rejects a directory or a file that is not a bare token", () => {
    expect(() => loadReaderFromEnv({ ...env(), BUILDINGLINK_REFRESH_TOKEN_FILE: dir })).toThrow(
      "Expected a regular file.",
    );
    writeTokenFile("A=secret-one\nB=secret-two\n");
    expect(() => loadReaderFromEnv(env())).toThrow(
      /^Invalid BUILDINGLINK_REFRESH_TOKEN_FILE\. Expected a file containing only a refresh token\.$/,
    );
  });

  it("rejects a device", () => {
    expect(() => loadReaderFromEnv({ ...env(), BUILDINGLINK_REFRESH_TOKEN_FILE: "/dev/null" })).toThrow(
      "Expected a regular file.",
    );
  });

  it("rejects .env files, including through a symlink", () => {
    const link = join(dir, "refresh-token");
    writeFileSync(join(dir, ".env.local"), "A=synthetic-secret\n");
    symlinkSync(join(dir, ".env.local"), link);
    for (const path of [join(dir, ".env"), join(dir, ".env.local"), link]) {
      expect(() => loadReaderFromEnv({ ...env(), BUILDINGLINK_REFRESH_TOKEN_FILE: path })).toThrow(
        /^Invalid BUILDINGLINK_REFRESH_TOKEN_FILE\. Use a dedicated file, not a \.env file\.$/,
      );
    }
  });

  it("replaces a rejected token after falling back to username/password", async () => {
    writeTokenFile("expired-token");
    acceptLogin = true;
    issuedTokens = ["login-token"];
    await authenticate({ ...env(), ...login });
    expect(sentTokens).toEqual(["expired-token"]);
    expect(loginForms).toEqual([["synthetic-user", "synthetic-password"]]);
    expect(readFileSync(tokenFile, "utf8")).toBe("login-token\n");
  });

  it("saves each rotated token privately and loads it on restart", async () => {
    issuedTokens = ["rotated-1", "rotated-2"];
    const { reader } = loadReaderFromEnv(env());

    await expect(reader.getDeliveries()).rejects.toThrow();
    expect(readFileSync(tokenFile, "utf8")).toBe("rotated-1\n");
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(tokenFile)).mode & 0o777).toBe(0o700);
    const firstInode = statSync(tokenFile).ino;

    await expect(reader.getDeliveries()).rejects.toThrow();
    expect(readFileSync(tokenFile, "utf8")).toBe("rotated-2\n");
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
    expect(statSync(tokenFile).ino).not.toBe(firstInode);
    expect(readdirSync(dirname(tokenFile))).toEqual(["refresh-token"]);

    await authenticate(env());
    expect(sentTokens).toEqual(["env-token", "rotated-1", "rotated-2"]);
  });

  it("skips the write when the token is unchanged", async () => {
    writeTokenFile("file-token");
    const before = statSync(tokenFile);
    issuedTokens = ["file-token"];
    await authenticate(env());
    expect(statSync(tokenFile).ino).toBe(before.ino);
    expect(readFileSync(tokenFile, "utf8")).toBe("file-token");
  });

  it("warns without the token, cleans up and retries after a failed write", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    const stdout = vi.spyOn(process.stdout, "write");
    issuedTokens = ["rotated-1", "rotated-2"];
    const { reader } = loadReaderFromEnv(env());
    mkdirSync(tokenFile, { recursive: true });

    await expect(reader.getDeliveries()).rejects.toThrow();
    // The resident request still went out, so the failed save did not break authentication.
    expect(requests).toHaveLength(2);
    expect(stderr).toHaveBeenCalledTimes(1);
    expect(stderr.mock.calls[0]).toEqual([
      expect.stringMatching(/could not save the refresh token to BUILDINGLINK_REFRESH_TOKEN_FILE \([A-Z]+\)$/),
    ]);
    expect(JSON.stringify(stderr.mock.calls)).not.toContain("rotated-1");
    expect(stdout).not.toHaveBeenCalled();
    expect(readdirSync(dirname(tokenFile))).toEqual(["refresh-token"]);

    rmSync(tokenFile, { recursive: true });
    await expect(reader.getDeliveries()).rejects.toThrow();
    expect(readFileSync(tokenFile, "utf8")).toBe("rotated-2\n");
  });

  it.each([{}, { BUILDINGLINK_REFRESH_TOKEN_FILE: " " }])("writes nothing when unset: %j", async (unset) => {
    issuedTokens = ["rotated-1"];
    await authenticate({ BUILDINGLINK_REFRESH_TOKEN: "env-token", ...unset });
    expect(sentTokens).toEqual(["env-token"]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("is ignored in mock mode", async () => {
    const { reader, mock } = loadReaderFromEnv({
      BUILDINGLINK_MOCK: "1",
      BUILDINGLINK_REFRESH_TOKEN_FILE: dir,
    });
    await reader.getDeliveries();
    expect(mock).toBe(true);
    expect(requests).toEqual([]);
    expect(existsSync(tokenFile)).toBe(false);
  });
});

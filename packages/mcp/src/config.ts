import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, resolve } from "node:path";
import {
  BuildingLinkClient,
  createMockBuildingLinkReader,
  type BuildingLinkReader,
} from "@robertn702/buildinglink-api";
import { DEFAULT_CACHE_TTL_MS, DEFAULT_HOST, DEFAULT_PORT, SERVER_NAME } from "./constants.js";

export function parseCacheTtlMs(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_CACHE_TTL_MS;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(
      `Invalid BUILDINGLINK_CACHE_TTL_MS "${raw}". Expected a non-negative integer in milliseconds.`,
    );
  }
  return value;
}

export function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_PORT;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65_535) {
    throw new Error(`Invalid PORT "${raw}". Expected an integer between 1 and 65535.`);
  }
  return value;
}

export function parseHost(raw: string | undefined): string {
  const trimmed = raw?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_HOST;
}

export function parseAllowedHosts(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const hosts = raw
    .split(",")
    .map((h) => h.trim())
    .filter((h) => h.length > 0);
  return hosts.length > 0 ? hosts : undefined;
}

export function isMockMode(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = env.BUILDINGLINK_MOCK?.trim().toLowerCase();
  return flag === "1" || flag === "true";
}

function errorCode(err: unknown): string {
  return err instanceof Error && "code" in err && typeof err.code === "string" ? err.code : "unknown error";
}

function assertNotEnvFile(path: string): void {
  if (/^\.env(\..*)?$/.test(basename(path))) {
    throw new Error("Invalid BUILDINGLINK_REFRESH_TOKEN_FILE. Use a dedicated file, not a .env file.");
  }
}

function readRefreshTokenFile(path: string): string | undefined {
  assertNotEnvFile(path);
  let isFile: boolean;
  try {
    isFile = statSync(path).isFile();
  } catch (err) {
    const code = errorCode(err);
    if (code === "ENOENT") return undefined;
    throw new Error(`Cannot read BUILDINGLINK_REFRESH_TOKEN_FILE (${code}).`);
  }
  // Reading a pipe such as /dev/stdin would block or consume JSON-RPC input.
  if (!isFile) {
    throw new Error("Invalid BUILDINGLINK_REFRESH_TOKEN_FILE. Expected a regular file.");
  }
  let realPath: string;
  try {
    realPath = realpathSync(path);
  } catch (err) {
    throw new Error(`Cannot read BUILDINGLINK_REFRESH_TOKEN_FILE (${errorCode(err)}).`);
  }
  assertNotEnvFile(realPath);
  let token: string;
  try {
    token = readFileSync(realPath, "utf8").trim();
  } catch (err) {
    throw new Error(`Cannot read BUILDINGLINK_REFRESH_TOKEN_FILE (${errorCode(err)}).`);
  }
  // Refuse other files before they are sent upstream or overwritten.
  if (/\s/.test(token)) {
    throw new Error("Invalid BUILDINGLINK_REFRESH_TOKEN_FILE. Expected a file containing only a refresh token.");
  }
  return token || undefined;
}

function writeRefreshTokenFile(path: string, token: string): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tempPath = resolve(dir, `.refresh-token-${randomUUID()}.tmp`);
  try {
    writeFileSync(tempPath, `${token}\n`, { mode: 0o600, flag: "wx" });
    renameSync(tempPath, path);
  } catch (err) {
    rmSync(tempPath, { force: true });
    throw err;
  }
}

function createRefreshTokenSaver(path: string, initialToken: string | undefined) {
  let savedToken = initialToken;
  return ({ refreshToken }: { refreshToken?: string }): void => {
    if (!refreshToken || refreshToken === savedToken) return;
    try {
      writeRefreshTokenFile(path, refreshToken);
      savedToken = refreshToken;
    } catch (err) {
      console.error(
        `${SERVER_NAME}: could not save the refresh token to BUILDINGLINK_REFRESH_TOKEN_FILE (${errorCode(err)})`,
      );
    }
  };
}

export function loadReaderFromEnv(env: NodeJS.ProcessEnv = process.env): {
  reader: BuildingLinkReader;
  mock: boolean;
} {
  if (isMockMode(env)) {
    return { reader: createMockBuildingLinkReader(), mock: true };
  }

  const tokenFile = env.BUILDINGLINK_REFRESH_TOKEN_FILE?.trim();
  const tokenPath = tokenFile ? resolve(tokenFile) : undefined;
  const refreshToken =
    (tokenPath ? readRefreshTokenFile(tokenPath) : undefined) ?? env.BUILDINGLINK_REFRESH_TOKEN?.trim();
  const username = env.BUILDINGLINK_USERNAME?.trim();
  const password = env.BUILDINGLINK_PASSWORD;

  if (refreshToken || (username && password)) {
    const onTokenUpdate = tokenPath ? createRefreshTokenSaver(tokenPath, refreshToken) : undefined;
    return {
      reader: new BuildingLinkClient({ refreshToken, username, password, onTokenUpdate }),
      mock: false,
    };
  }

  throw new Error(
    "Missing BuildingLink credentials. Set BUILDINGLINK_REFRESH_TOKEN, a non-empty BUILDINGLINK_REFRESH_TOKEN_FILE, or BUILDINGLINK_USERNAME + BUILDINGLINK_PASSWORD, or set BUILDINGLINK_MOCK=1 for mock mode.",
  );
}

import {
  BuildingLinkClient,
  createMockBuildingLinkReader,
  type BuildingLinkReader,
} from "@robertn702/buildinglink-api";
import { DEFAULT_CACHE_TTL_MS, DEFAULT_HOST, DEFAULT_PORT } from "./constants.js";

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

export function loadReaderFromEnv(env: NodeJS.ProcessEnv = process.env): {
  reader: BuildingLinkReader;
  mock: boolean;
} {
  if (isMockMode(env)) {
    return { reader: createMockBuildingLinkReader(), mock: true };
  }

  const refreshToken = env.BUILDINGLINK_REFRESH_TOKEN?.trim();
  const username = env.BUILDINGLINK_USERNAME?.trim();
  const password = env.BUILDINGLINK_PASSWORD;

  if (refreshToken) {
    return { reader: new BuildingLinkClient({ refreshToken }), mock: false };
  }

  if (username && password) {
    return { reader: new BuildingLinkClient({ username, password }), mock: false };
  }

  throw new Error(
    "Missing BuildingLink credentials. Set BUILDINGLINK_REFRESH_TOKEN or BUILDINGLINK_USERNAME + BUILDINGLINK_PASSWORD, or set BUILDINGLINK_MOCK=1 for mock mode.",
  );
}

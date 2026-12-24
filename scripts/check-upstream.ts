/**
 * Checks whether the pinned upstream `evandcoleman/ha-buildinglink` pybuildinglink/ commit
 * has changed on GitHub.
 *
 * Usage:
 *   bun run check:upstream
 *   bun run check:upstream -- --live   # also runs read-only API smoke check using env creds
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/i;

interface UpstreamPin {
  repository: string;
  path: string;
  branch: string;
  pinned_sha: string;
  pinned_date?: string;
}

interface GitHubCommit {
  sha: string;
  message: string;
  date: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseUpstreamPin(raw: unknown): UpstreamPin {
  if (!isRecord(raw)) {
    throw new Error("upstream.json must be a JSON object.");
  }
  const { repository, path, branch, pinned_sha, pinned_date } = raw;
  if (typeof repository !== "string" || !REPO_PATTERN.test(repository)) {
    throw new Error("upstream.json: invalid 'repository'.");
  }
  if (typeof path !== "string" || path.length === 0) {
    throw new Error("upstream.json: invalid 'path'.");
  }
  if (typeof branch !== "string" || branch.length === 0) {
    throw new Error("upstream.json: invalid 'branch'.");
  }
  if (typeof pinned_sha !== "string" || !SHA_PATTERN.test(pinned_sha)) {
    throw new Error("upstream.json: 'pinned_sha' must be a 40-character hex commit SHA.");
  }
  return {
    repository,
    path,
    branch,
    pinned_sha,
    ...(typeof pinned_date === "string" ? { pinned_date } : {}),
  };
}

function parseLatestCommit(raw: unknown): GitHubCommit {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("GitHub API returned no commits for the pinned path.");
  }
  const first: unknown = raw[0];
  if (!isRecord(first) || typeof first.sha !== "string" || !SHA_PATTERN.test(first.sha)) {
    throw new Error("GitHub API response missing valid commit SHA.");
  }
  const commit = first.commit;
  if (!isRecord(commit) || typeof commit.message !== "string") {
    throw new Error("GitHub API response missing commit message.");
  }
  const committer = commit.committer;
  if (!isRecord(committer) || typeof committer.date !== "string") {
    throw new Error("GitHub API response missing commit date.");
  }
  return {
    sha: first.sha,
    message: commit.message,
    date: committer.date,
  };
}

async function checkUpstreamDrift(): Promise<boolean> {
  const pinPath = fileURLToPath(new URL("../upstream.json", import.meta.url));
  const rawPin: unknown = JSON.parse(await readFile(pinPath, "utf8"));
  const pin = parseUpstreamPin(rawPin);

  const url = new URL(`https://api.github.com/repos/${pin.repository}/commits`);
  url.searchParams.set("sha", pin.branch);
  url.searchParams.set("path", pin.path);
  url.searchParams.set("per_page", "1");

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "buildinglink-check-upstream",
  };
  const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`GitHub API returned HTTP ${response.status} while checking ${pin.repository}.`);
  }

  const latest = parseLatestCommit(await response.json());

  if (latest.sha.toLowerCase() === pin.pinned_sha.toLowerCase()) {
    console.log(
      `UP TO DATE: ${pin.repository}/${pin.path} is still at ${pin.pinned_sha} (${latest.date}).`,
    );
    return true;
  }

  const subject = latest.message.split("\n")[0] ?? "";
  console.error(
    [
      `UPSTREAM DRIFT DETECTED in ${pin.repository}/${pin.path}:`,
      `  Pinned:  ${pin.pinned_sha}${pin.pinned_date ? ` (${pin.pinned_date})` : ""}`,
      `  Latest:  ${latest.sha} (${latest.date})`,
      `  Subject: ${subject}`,
      `  Compare: https://github.com/${pin.repository}/compare/${pin.pinned_sha}...${latest.sha}`,
    ].join("\n"),
  );
  return false;
}

async function runLiveSmokeCheck(): Promise<void> {
  const refreshToken = process.env.BUILDINGLINK_REFRESH_TOKEN?.trim();
  const username = process.env.BUILDINGLINK_USERNAME?.trim();
  const password = process.env.BUILDINGLINK_PASSWORD;

  if (!refreshToken && !(username && password)) {
    throw new Error(
      "--live requires BUILDINGLINK_REFRESH_TOKEN or BUILDINGLINK_USERNAME + BUILDINGLINK_PASSWORD in the environment.",
    );
  }

  const { BuildingLinkClient } = await import("../packages/api/src/index.js");
  const client = refreshToken
    ? new BuildingLinkClient({ refreshToken })
    : new BuildingLinkClient({ username, password });

  // Strictly read-only counts only — do not print package notes, titles, or credentials.
  const [deliveries, announcements, events] = await Promise.all([
    client.getDeliveries(),
    client.getAnnouncements(),
    client.getEvents(),
  ]);
  console.log(
    `LIVE CHECK OK: deliveries=${deliveries.length} announcements=${announcements.length} events=${events.length}`,
  );
}

async function main(): Promise<void> {
  const runLive = process.argv.includes("--live");
  const upToDate = await checkUpstreamDrift();

  if (runLive) {
    try {
      await runLiveSmokeCheck();
    } catch (error) {
      const status =
        isRecord(error) && typeof error.status === "number" ? ` (HTTP ${error.status})` : "";
      const name = error instanceof Error ? error.name : "Error";
      console.error(`LIVE CHECK FAILED: ${name}${status}. Check credentials or run locally for details.`);
      process.exitCode = 1;
    }
  }

  if (!upToDate) {
    process.exitCode = 1;
  }
}

await main();

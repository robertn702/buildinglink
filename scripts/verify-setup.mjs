import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const setupScript = join(repoRoot, "scripts", "setup.sh");
const gitignoreFile = join(repoRoot, ".gitignore");

function createFixture(t, { main = false, failInstall = false, failBuild = false, useGitFallback = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "buildinglink-orca-setup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const root = join(dir, "main checkout");
  const worktree = main ? root : join(dir, "linked checkout");
  mkdirSync(root);

  execFileSync("git", ["init", "-q", root]);
  copyFileSync(gitignoreFile, join(root, ".gitignore"));
  mkdirSync(join(root, "scripts"), { recursive: true });
  copyFileSync(setupScript, join(root, "scripts", "setup.sh"));
  execFileSync("git", ["-C", root, "add", ".gitignore", "scripts/setup.sh"]);
  execFileSync(
    "git",
    [
      "-C",
      root,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "-qm",
      "fixture",
    ],
  );

  if (!main) {
    execFileSync("git", ["-C", root, "worktree", "add", "-q", "--detach", worktree]);
  }

  const bin = join(dir, "bin");
  const logFile = join(dir, "bun.log");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "bun"),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >> ${JSON.stringify(logFile)}
if [[ "$*" == "install --frozen-lockfile" && "${failInstall ? "1" : ""}" == "1" ]]; then
  exit 1
fi
if [[ "$*" == "run build" && "${failBuild ? "1" : ""}" == "1" ]]; then
  exit 1
fi
exit 0
`,
    { mode: 0o755 },
  );

  const run = () => {
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    if (useGitFallback) {
      delete env.ORCA_ROOT_PATH;
    } else {
      env.ORCA_ROOT_PATH = root;
    }
    return spawnSync("bash", [join(worktree, "scripts", "setup.sh")], {
      cwd: worktree,
      env,
      encoding: "utf8",
    });
  };

  const calls = () =>
    existsSync(logFile)
      ? readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean)
      : [];

  return { root, worktree, run, calls };
}

test("installs dependencies, builds packages, and copies ignored .env files with mode 600", (t) => {
  const { root, worktree, run, calls } = createFixture(t);
  writeFileSync(join(root, ".env"), "BUILDINGLINK_MOCK=1\n", { mode: 0o644 });
  writeFileSync(join(root, ".env.local"), "LOCAL_ONLY=1\n", { mode: 0o644 });
  writeFileSync(join(root, ".env.example"), "template=main\n");
  writeFileSync(join(worktree, ".env.example"), "template=worktree\n");

  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls(), ["install --frozen-lockfile", "run build"]);

  assert.equal(readFileSync(join(worktree, ".env"), "utf8"), "BUILDINGLINK_MOCK=1\n");
  assert.equal(readFileSync(join(worktree, ".env.local"), "utf8"), "LOCAL_ONLY=1\n");
  assert.equal(statSync(join(worktree, ".env")).mode & 0o777, 0o600);
  assert.equal(statSync(join(worktree, ".env.local")).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(worktree, ".env.example"), "utf8"), "template=worktree\n");

  // Does not overwrite existing worktree env files on re-run.
  writeFileSync(join(worktree, ".env"), "BUILDINGLINK_MOCK=worktree\n");
  assert.equal(run().status, 0);
  assert.equal(readFileSync(join(worktree, ".env"), "utf8"), "BUILDINGLINK_MOCK=worktree\n");
});

test("links .scratch/shared and AGENTS.local.md using git worktree fallback", (t) => {
  const { root, worktree, run } = createFixture(t, { useGitFallback: true });
  mkdirSync(join(root, ".scratch", "shared"), { recursive: true });
  writeFileSync(join(root, ".scratch", "shared", "AGENTS.local.md"), "shared notes\n");

  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(lstatSync(join(worktree, ".scratch", "shared")).isSymbolicLink());
  assert.ok(lstatSync(join(worktree, "AGENTS.local.md")).isSymbolicLink());
  assert.equal(readFileSync(join(worktree, "AGENTS.local.md"), "utf8"), "shared notes\n");
});

test("links main AGENTS.local.md when shared copy is absent", (t) => {
  const { root, worktree, run } = createFixture(t);
  writeFileSync(join(root, "AGENTS.local.md"), "main notes\n");

  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(lstatSync(join(worktree, "AGENTS.local.md")).isSymbolicLink());
  assert.equal(readFileSync(join(worktree, "AGENTS.local.md"), "utf8"), "main notes\n");
});

test("does not create .env from .env.example when main checkout has no .env", (t) => {
  const { worktree, run } = createFixture(t);
  writeFileSync(join(worktree, ".env.example"), "BUILDINGLINK_MOCK=1\n");

  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(worktree, ".env")), false);
  assert.match(result.stdout, /No \.env files copied/);
});

test("exits non-zero before copying local files when install or build fails", (t) => {
  const installCase = createFixture(t, { failInstall: true });
  writeFileSync(join(installCase.root, ".env"), "secret=from-main\n");
  assert.notEqual(installCase.run().status, 0);
  assert.equal(existsSync(join(installCase.worktree, ".env")), false);

  const buildCase = createFixture(t, { failBuild: true });
  writeFileSync(join(buildCase.root, ".env"), "secret=from-main\n");
  assert.notEqual(buildCase.run().status, 0);
  assert.equal(existsSync(join(buildCase.worktree, ".env")), false);
});

test("runs cleanly in main checkout without worktree-specific changes", (t) => {
  const { root, run, calls } = createFixture(t, { main: true });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls(), ["install --frozen-lockfile", "run build"]);
  assert.equal(existsSync(join(root, ".env")), false);
  assert.equal(existsSync(join(root, ".scratch")), false);
});

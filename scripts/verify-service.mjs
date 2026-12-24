import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const unit = "buildinglink-mcp.service";

test("install and update preserve private settings and only restart after a successful build", (t) => {
  const home = mkdtempSync(join(tmpdir(), "buildinglink-service-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const config = join(home, "config dir");
  const service = join(config, "buildinglink-mcp");
  const settings = join(service, "service.env");
  const bin = join(home, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "bun"), `#!/bin/sh
if [ "$1" = run ]; then exit "$BUILD_STATUS"; fi
`, { mode: 0o755 });
  // The shell's config directory may also appear as a secondary XDG_CONFIG_DIRS entry.
  writeFileSync(join(bin, "busctl"), `#!/bin/sh
printf '%s\\n' "$UNIT_PATH_JSON"
`, { mode: 0o755 });
  writeFileSync(join(bin, "systemctl"), `#!/bin/sh
echo "$*" >> "$HOME/actions"
`, { mode: 0o755 });

  const install = (buildStatus = 0, managerConfig = config) =>
    spawnSync(join(root, "scripts/install-service.sh"), {
      cwd: home,
      encoding: "utf8",
      env: {
        HOME: home,
        XDG_CONFIG_HOME: config,
        UNIT_PATH_JSON: JSON.stringify({
          type: "as",
          data: [
            join(managerConfig, "systemd/user.control"),
            join(managerConfig, "systemd/user"),
            join(config, "systemd/user"),
          ],
        }),
        PATH: `${bin}:${process.env.PATH}`,
        BUILD_STATUS: String(buildStatus),
      },
    });
  const mismatch = install(0, join(home, ".config"));
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /XDG_CONFIG_HOME/);
  assert.equal(existsSync(config), false);
  assert.equal(existsSync(join(home, "actions")), false);

  const first = install();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(statSync(settings).mode & 0o777, 0o600);
  const initial = readFileSync(settings, "utf8");
  assert.ok(/^BUILDINGLINK_MOCK=1\nMCP_BEARER_TOKEN=[a-f0-9]{64}\n$/.test(initial));
  assert.ok(!/[a-f0-9]{64}/.test(first.stdout + first.stderr));
  assert.equal(realpathSync(join(service, "node")), realpathSync(process.execPath));
  assert.equal(realpathSync(join(service, "checkout")), realpathSync(root));
  assert.deepEqual(
    readFileSync(join(config, "systemd/user", unit)),
    readFileSync(join(root, "deploy", unit)),
  );

  const custom = "BUILDINGLINK_MOCK=1\nMCP_BEARER_TOKEN=fixture\nPORT=3456\n";
  writeFileSync(settings, custom);
  chmodSync(settings, 0o644);
  const update = install();
  assert.equal(update.status, 0, update.stderr);
  assert.equal(readFileSync(settings, "utf8"), custom);
  assert.equal(statSync(settings).mode & 0o777, 0o600);
  assert.equal(install(42).status, 42);
  const actions = readFileSync(join(home, "actions"), "utf8").trim().split("\n");
  assert.equal(actions.filter((line) => line === `--user restart ${unit}`).length, 2);
  assert.ok(actions.includes(`--user enable ${unit}`));
});

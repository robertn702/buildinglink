# BuildingLink

## Resident data and access

- Keep resident endpoints GET-only and MCP tools read-only. BuildingLink POSTs are limited to [OAuth2 + PKCE login and token operations](packages/api/src/auth.ts) on `auth.buildinglink.com`.
- Keep BuildingLink credentials on the server host. Never put secrets or resident records in logs, errors, fixtures, commits, or agent transcripts. Use synthetic fixtures and report counts only for approved live checks.
- Require `MCP_BEARER_TOKEN` for live HTTP, even on localhost. The [only unauthenticated exception](packages/mcp/src/auth.ts) requires `MCP_ALLOW_UNAUTHENTICATED_LOCALHOST=1`, `BUILDINGLINK_MOCK=1`, a loopback `HOST`, and only loopback entries in `ALLOWED_HOSTS`.
- Get explicit approval before any live BuildingLink access (including `--live`) or changes to Tailscale Serve or Funnel. Funnel exposes a public endpoint. Review the [Terms of Service risks](README.md#terms-of-service--lower-risk-alternative) before automating access or sharing data.

## Code boundaries

- [API](packages/api/src) owns auth, resident requests, response models, and the mock reader. [MCP](packages/mcp/src) consumes `BuildingLinkReader` and owns tools, formatting, caching, and transports.
- Keep [strict TypeScript](tsconfig.base.json). No casts except `as const`. Narrow unknown values with Zod v4 and use `z.strictObject` for tool inputs.
- Follow the [MCP SDK v2 guide](.agents/skills/mcp-builder/reference/node_mcp_server_v2.md). In stdio mode reserve stdout for JSON-RPC and send sanitized diagnostics to stderr.

## Mock verification

Run from the Bun workspace root in [CI order](.github/workflows/ci.yml). [Turbo](turbo.json) builds API before MCP. Rebuild after edits: MCP imports the compiled API and [smoke](packages/mcp/scripts/smoke.ts) starts the compiled server.

```sh
export BUILDINGLINK_MOCK=1
bun install --frozen-lockfile
bun run build
bun run typecheck
bun run test
bun run smoke
```

Separately, `bun run check:upstream` checks GitHub for [drift](README.md#upstream-drift-tracking). Review changes to `evandcoleman/ha-buildinglink` before updating [the pin](upstream.json). Preserve its MIT attribution in [LICENSE](LICENSE) and the [README](README.md#license--attribution).

## Workspace setup

[orca.yaml](orca.yaml) configures `wait-for-setup` and runs [scripts/setup.sh](scripts/setup.sh), which installs frozen dependencies, builds the API and MCP packages, copies gitignored `.env` files (mode `0600`, excluding `.env.example`, without overwriting existing files), and links `.scratch/shared` and `AGENTS.local.md` in linked worktrees. Verify changes with:

```sh
node --test scripts/verify-setup.mjs
```

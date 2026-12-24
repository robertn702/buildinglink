# buildinglink

Strictly read-only TypeScript client (`@robertn702/buildinglink-api`) and MCP SDK v2 server (`@robertn702/buildinglink-mcp`) for BuildingLink resident deliveries, announcements, and calendar events.

Keep BuildingLink credentials on the server host. Remote clients only need the MCP endpoint and its separate bearer token.

## Packages

- `packages/api` (`@robertn702/buildinglink-api`): OAuth2 + PKCE auth client (`POST` to `auth.buildinglink.com` for login/token refresh, single-flight coalesced refresh) and strictly read-only (`GET` only) resident-data endpoints, Zod v4 models, and mock fixture reader.
- `packages/mcp` (`@robertn702/buildinglink-mcp`): MCP TypeScript SDK v2 server exposing:
  - `buildinglink_get_deliveries`
  - `buildinglink_get_announcements`
  - `buildinglink_get_events`

Every tool is annotated with `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, and `openWorldHint: true`, validates inputs with `z.strictObject`, supports `limit`/`offset` pagination, caps responses at 25,000 characters by returning fewer items, supports `response_format: "markdown" | "json"` (with `structuredContent` in JSON mode), passes `ctx.mcpReq.signal` through to upstream fetches, and caches upstream reads in memory for 15 minutes by default.

## Quick Start

```bash
bun install
bun run build
bun run typecheck
bun run test
bun run smoke
```

## Configuration

For local development with Bun, copy `.env.example` to `.env` and keep it out of Git. The [systemd user service](#self-hosting-with-systemd) uses a separate configuration file.

| Variable | Default | Purpose |
| --- | --- | --- |
| `BUILDINGLINK_MOCK` | `0` (`1` in `.env.example`) | Set to `1` (or `true`) to serve fixture data with no network calls or credentials. |
| `BUILDINGLINK_USERNAME` | — | BuildingLink login username (paired with `BUILDINGLINK_PASSWORD`). |
| `BUILDINGLINK_PASSWORD` | — | BuildingLink login password. Keep strictly local to the server host. |
| `BUILDINGLINK_REFRESH_TOKEN` | — | Alternative to username/password login. If both are set, username/password is the fallback when refresh fails. |
| `BUILDINGLINK_REFRESH_TOKEN_FILE` | — | Optional file for loading and saving rotated refresh tokens. See [Refresh token file](#refresh-token-file). |
| `BUILDINGLINK_CACHE_TTL_MS` | `900000` (15 min) | In-memory TTL cache duration per tool/query (`0` disables caching). |
| `TRANSPORT` | `stdio` | `stdio` for local subprocess hosts, or `http` for Streamable HTTP. |
| `HOST` | `127.0.0.1` | Bind address for HTTP mode. |
| `PORT` | `3410` | Listen port for HTTP mode. |
| `ALLOWED_HOSTS` | `127.0.0.1,localhost` | Comma-separated allowed hostnames for HTTP mode DNS-rebinding protection (e.g., `mcp.example.com`). |
| `MCP_BEARER_TOKEN` | — | Required static Bearer token for HTTP `/mcp` requests (generate with `openssl rand -hex 32`). Verified in constant time via SHA-256 + `timingSafeEqual`. |
| `MCP_ALLOW_UNAUTHENTICATED_LOCALHOST` | — | Set to `1` only for localhost **mock** dev (`BUILDINGLINK_MOCK=1`, loopback `HOST`, and no non-loopback `ALLOWED_HOSTS`). Refused for live mode or non-loopback binds/hosts. |

### Refresh token file

BuildingLink rotates the refresh token on every refresh, so a static `BUILDINGLINK_REFRESH_TOKEN` goes stale after one use. Set `BUILDINGLINK_REFRESH_TOKEN_FILE` to an absolute path outside the checkout to keep the latest token across restarts. `~` is not expanded.

- A non-empty file takes precedence over `BUILDINGLINK_REFRESH_TOKEN`. To start over with a new token from the environment, delete the file.
- If you create the file yourself, put only the token in it, set its mode to `0600` and keep it in a private directory. `.env` files are refused.
- The server replaces the file atomically with mode `0600` and creates missing parent directories with mode `0700`. If a save fails, it logs a warning without the token and keeps running.
- Use each file and its token with only one server process. There is no locking, and a second process would invalidate the first one's token.

## Running

### Mock mode (stdio, default)

```bash
BUILDINGLINK_MOCK=1 bun run mcp
```

### Live mode (stdio)

```bash
BUILDINGLINK_MOCK=0 BUILDINGLINK_REFRESH_TOKEN=... bun run mcp
# or
BUILDINGLINK_MOCK=0 BUILDINGLINK_USERNAME=... BUILDINGLINK_PASSWORD=... bun run mcp
```

### Streamable HTTP mode

```bash
export MCP_BEARER_TOKEN="$(openssl rand -hex 32)"
BUILDINGLINK_MOCK=1 TRANSPORT=http HOST=127.0.0.1 PORT=3410 ALLOWED_HOSTS=127.0.0.1,localhost bun run mcp:http
```

HTTP mode serves a fresh `McpServer` per request via `createMcpHandler(createServer)`, binds to `127.0.0.1:3410/mcp` by default, requires `Authorization: Bearer <MCP_BEARER_TOKEN>`, and fails closed if `MCP_BEARER_TOKEN` is unset.

## Self-hosting with systemd

Use a persistent, trusted checkout on Linux with a running systemd user manager, `busctl`, Node.js 22 or newer, Bun 1.3.14 and OpenSSL. Run from the repository root as the account that will run the service, without `sudo`. The shell and user manager must use the same `XDG_CONFIG_HOME` (default `~/.config`). The installer checks that the manager's unit search path starts with the standard `systemd/user.control` directory under that root before writing files.

```sh
./scripts/install-service.sh
systemctl --user status buildinglink-mcp.service
```

The installer builds both packages with the frozen lockfile and enables and restarts the [user service](deploy/buildinglink-mcp.service). It runs the compiled server with the Node executable selected at install time and restarts on failure. Keep the checkout in place. To start at boot and keep running after logout, enable lingering for this account with `loginctl enable-linger` if your host permits it.

On first install, the script creates `~/.config/buildinglink-mcp/service.env` (or `$XDG_CONFIG_HOME/buildinglink-mcp/service.env`) with mode `0600`, mock data enabled and a random bearer token. Existing files are preserved. Keep live secrets here, outside the checkout. Use systemd `EnvironmentFile` syntax, one `NAME=value` per line, without `export` or shell commands.

1. Connect a Streamable HTTP client to `/mcp` on loopback port `3410` with `Authorization: Bearer <MCP_BEARER_TOKEN>`. Verify the three tools with mock data first. Requests without a valid token should return `401`.
2. For remote access, forward only `/mcp` through a trusted HTTPS proxy. Set `ALLOWED_HOSTS` to include the hostname the proxy forwards and any local hostnames you use. Browser clients also face independent `Origin` validation. The service always binds to `127.0.0.1` and requires authentication, including in mock mode.
3. Before going live, review the [terms](#terms-of-service--lower-risk-alternative). Edit `service.env` to set `BUILDINGLINK_MOCK=0` and add either `BUILDINGLINK_REFRESH_TOKEN` or both `BUILDINGLINK_USERNAME` and `BUILDINGLINK_PASSWORD`. Restart after any configuration change with `systemctl --user restart buildinglink-mcp.service`.

To update, check out the desired revision and rerun `./scripts/install-service.sh`. Rerun it after changing Node installations too. For diagnostics use `journalctl --user -u buildinglink-mcp.service -n 50`. To stop the service and disable automatic startup, run `systemctl --user disable --now buildinglink-mcp.service`.

## Upstream Drift Tracking

`upstream.json` pins the commit SHA of `custom_components/buildinglink/pybuildinglink` in `evandcoleman/ha-buildinglink` (MIT reference implementation).

```bash
# Check whether upstream has moved ahead of upstream.json (exits 1 on drift)
bun run check:upstream

# Optional: also run a live read-only smoke check using env credentials (prints counts only)
bun run check:upstream -- --live
```

`.github/workflows/upstream-check.yml` runs the read-only drift check weekly and on manual dispatch. `.github/workflows/ci.yml` runs `build`, `typecheck`, `test`, and `smoke` in mock mode.

## Terms of Service & Lower-Risk Alternative

Review [BuildingLink's Terms and Conditions](https://www.buildinglink.io/terms-conditions) (§§ 3.3, 4.3.1, 4.3.3, 5.5, 6.2), which restrict password sharing, copying/sharing content with third parties, and reverse engineering, and reserve termination without notice.

If you prefer a lower-risk path that avoids automated resident API access altogether, BuildingLink sends email notifications from `notify@buildinglink.com` (deliveries/announcements) that can be parsed read-only from Gmail instead.

## License & Attribution

MIT License — see [LICENSE](./LICENSE). Auth flow and API endpoint constants are adapted from [`evandcoleman/ha-buildinglink`](https://github.com/evandcoleman/ha-buildinglink) (MIT).

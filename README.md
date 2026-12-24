# buildinglink

Strictly read-only TypeScript client (`@robertn702/buildinglink-api`) and MCP SDK v2 server (`@robertn702/buildinglink-mcp`) for BuildingLink resident deliveries, announcements, and calendar events.

BuildingLink credentials stay strictly on the host running this server; remote assistants (such as Meta Muse) only connect to the authenticated MCP endpoint.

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

Copy `.env.example` to `.env` (never commit `.env` or share credentials with external services):

| Variable | Default | Purpose |
| --- | --- | --- |
| `BUILDINGLINK_MOCK` | `0` (`1` in `.env.example`) | Set to `1` (or `true`) to serve fixture data with no network calls or credentials. |
| `BUILDINGLINK_USERNAME` | — | BuildingLink login username (paired with `BUILDINGLINK_PASSWORD`). |
| `BUILDINGLINK_PASSWORD` | — | BuildingLink login password. Keep strictly local to the server host. |
| `BUILDINGLINK_REFRESH_TOKEN` | — | Alternative to username/password login. |
| `BUILDINGLINK_CACHE_TTL_MS` | `900000` (15 min) | In-memory TTL cache duration per tool/query (`0` disables caching). |
| `TRANSPORT` | `stdio` | `stdio` for local subprocess hosts, or `http` for Streamable HTTP. |
| `HOST` | `127.0.0.1` | Bind address for HTTP mode. |
| `PORT` | `3410` | Listen port for HTTP mode. |
| `ALLOWED_HOSTS` | `127.0.0.1,localhost` | Comma-separated allowed `Host` headers for HTTP mode DNS-rebinding protection (e.g., `your-host.tailnet.ts.net`). |
| `MCP_BEARER_TOKEN` | — | Required static Bearer token for HTTP `/mcp` requests (generate with `openssl rand -hex 32`). Verified in constant time via SHA-256 + `timingSafeEqual`. |
| `MCP_ALLOW_UNAUTHENTICATED_LOCALHOST` | — | Set to `1` only for localhost **mock** dev (`BUILDINGLINK_MOCK=1`, loopback `HOST`, and no non-loopback `ALLOWED_HOSTS`). Refused for live mode or non-loopback binds/hosts. |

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

## Tailscale Funnel Connection Shape (Meta Muse)

> Not currently exposed. Do not alter `tailscale serve` / `tailscale funnel` without explicit approval.

When approved, the intended deployment keeps BuildingLink credentials exclusively on `dev` and proxies only the MCP endpoint through Tailscale Funnel:

- Server runs locally on the host: `BUILDINGLINK_MOCK=0`, `HOST=127.0.0.1`, `PORT=3410`, `ALLOWED_HOSTS=your-host.tailnet.ts.net`, strong `MCP_BEARER_TOKEN`.
- Funnel path proxy (example shape): `https://your-host.tailnet.ts.net/buildinglink-mcp` → `http://127.0.0.1:3410/mcp` (confirm whether the proxy strips or preserves the path prefix before wiring).
- Meta Muse connects to `https://your-host.tailnet.ts.net/buildinglink-mcp` with `Authorization: Bearer <MCP_BEARER_TOKEN>` and has zero access to BuildingLink credentials or the server host.
- Note: `@modelcontextprotocol/express` validates `Origin` independently of `ALLOWED_HOSTS` on loopback binds. Server-to-server requests without an `Origin` header are accepted, while browser-originated requests through Funnel may receive `403` unless `allowedOrigins` is explicitly configured.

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

# Remote MCP server (Pro)

AI clients that speak the [Model Context Protocol](https://modelcontextprotocol.io) — Claude, Claude Code,
Cursor, VS Code and others — can connect to a user's own account, read their figures and prepare records
the user then confirms. Pro accounts only.

## Architecture

```
 AI client ──POST /api/mcp, Authorization: Bearer pfmm_…──▶ Fastify (apps/api/src/routes/mcp.routes.ts)
                                                             │ resolveAccessToken → active account + Pro plan
                                                             │ rate limit (mcp / mcpWrite)
                                                             ▼
                                   McpServer (official SDK, Streamable HTTP, stateless, JSON responses)
                                   tools (apps/api/src/mcp/tools.ts), each run with runAsTenant(userId):
                                   the user's Row Level Security scope and the app's own services
```

- **Endpoint:** `https://<app>/api/mcp` (POST only; `GET`/`DELETE` answer 405 — the server is stateless, so
  any serverless instance can answer any request).
- **Discovery:** `/.well-known/oauth-protected-resource/api/mcp` (RFC 9728) and
  `/.well-known/oauth-authorization-server` (RFC 8414, also served as `openid-configuration`). A request
  without a valid token gets `401` with `WWW-Authenticate: Bearer resource_metadata="…"`.
- **Tables** (migration 0092): `mcp_clients` (dynamically registered OAuth clients), `mcp_auth_codes`
  (one-time codes), `mcp_connections` (one row per connection: OAuth grant or personal token; hashes only),
  `mcp_pending_actions` (prepared writes, Row Level Security).

## Connecting

| Client | How |
| --- | --- |
| Claude (claude.ai, Claude Desktop) | Settings → Connectors → *Add custom connector* → paste the endpoint. Claude registers itself, opens the app's consent page (`/oauth/authorize`), and receives tokens. |
| Claude Code | `claude mcp add --transport http mally https://<app>/api/mcp`, then `/mcp` to sign in (OAuth). Or with a personal token: `… --header "Authorization: Bearer pfmm_…"`. |
| Cursor | Personal token, in `mcp.json`: `{"mcpServers":{"mally":{"url":"https://<app>/api/mcp","headers":{"Authorization":"Bearer pfmm_…"}}}}` |
| VS Code | Personal token, in `.vscode/mcp.json`: `{"servers":{"mally":{"type":"http","url":"https://<app>/api/mcp","headers":{"Authorization":"Bearer pfmm_…"}}}}` |
| Others | Any Streamable HTTP client: OAuth if it supports it, otherwise a personal token in the `Authorization` header. |

The app's **Settings → AI clients** page shows the endpoint, these steps, ready-made configurations with a
new token, every connection (how it connected, last use, expiry, permission) and disconnect buttons.

## Authentication

- **OAuth 2.1** (public clients): dynamic client registration (`POST /api/oauth/register`; https,
  loopback http or private-use-scheme redirect URIs), authorization code with **PKCE S256 required**, exact
  redirect-URI match (a loopback address may change port), single-use 10-minute codes (a failed exchange
  uses the code up), 1-hour access tokens, 60-day **rotating** refresh tokens, revocation
  (`POST /api/oauth/revoke`, RFC 7009). The consent page needs a signed-in session; it is a same-origin
  page, so another site can't approve on the user's behalf.
- **Personal access tokens** (30–365 days) for clients that take a header, created on the page and shown
  once.
- Tokens are random 256-bit values (`pfmm_` access, `pfmr_` refresh, `pfmc_` code), stored only as SHA-256
  hashes. A session cookie is never accepted on `/api/mcp`.
- **Every request** checks the token (exists, not expired, not revoked), that the account is active, and
  that it has an active **Pro** plan (`403` otherwise). The account always comes from the token — no tool
  takes a user id.
- A connection ends when the user disconnects it (one or all), when the client revokes it, at expiry, on a
  password change or reset, on "sign out other devices", on suspension, and with the account.

## Tools

Read (`readOnlyHint`): `list_wallets`, `search_transactions`, `get_spending_summary`, `get_budgets`,
`get_financial_report`, `list_obligations`, `get_investments`, `get_assets`, and for the stock exchange
`get_portfolio` (one portfolio's figures, holdings and latest transactions), `get_stock_report` (realized
profit/loss, performance, risk, decisions, concentration, dividends) and `get_market_intelligence` (news,
scanner, command center). Stock tools live in `apps/api/src/mcp/investment-tools.ts`.

Write — only for a connection allowed to write (off by default; chosen on the consent page or per token,
changeable on the page):

1. `prepare_expense`, `prepare_income`, `prepare_transfer`, `prepare_debt`, `prepare_loan`,
   `prepare_debt_repayment`, `prepare_loan_repayment`, `prepare_card_purchase`, `prepare_card_repayment`
   (the in-app assistant's planner: names resolved within the user's own records, the app's Zod schemas, a
   server-computed preview), `prepare_budget`, and for stocks `prepare_stock_trade` (buy or sell; buying a
   stock not in the portfolio adds it), `prepare_stock_price` (a manual price), `prepare_dividend` (expected
   or received), `prepare_dividend_receipt` and `prepare_portfolio_cash` (deposit / withdrawal) — each stores
   a pending action and **saves nothing**. Nothing is deleted, reversed or corrected through MCP: those stay
   in the app.
2. `confirm_action` runs it once, within 15 minutes, only from the same connection, through the same
   services, rules, fees and idempotency keys as the forms (a rule that fails at that moment refuses it);
   `cancel_action` discards it.

The server's instructions tell the client to show the preview and confirm only after the user's explicit
approval, and the confirm tool is not read-only, so clients ask the user before running it.

## Security

- Tenant isolation: tools run in the user's Row Level Security scope; account tables are always filtered
  by the token's user.
- Rate limits (`RATE_LIMITS` can override): `mcp` 120 requests/minute and `mcpWrite` 30 writes/10 minutes
  per account; `oauth` and `oauthToken` per client address.
- Security log (`security_events`): client registration, connection, token creation, permission changes,
  revocation, refused credentials, missing Pro, and each confirmed write — with the connection and tool
  name, never an amount, a description or a token.

## Limitations

- **Confirmation happens in the client.** A stateless server can't ask the user directly (MCP elicitation
  needs a persistent session), so confirmation is the separate `confirm_action` call. A client set to run
  tools without asking could confirm on its own — keep such clients read only.
- Browser-based MCP clients that need CORS are not supported; desktop, CLI and server-side clients are.
- Writes are in the account's currency, like the in-app assistant.
- Writes made through MCP don't award XP or count in feature analytics (those hooks run for app requests).

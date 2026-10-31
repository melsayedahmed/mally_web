import type { Migration } from './types';

/**
 * Remote MCP server (Pro): AI clients connected to an account.
 *
 * Account tables (outside the user's data scope, like device_tokens — read
 * and written with the API's own rights, always filtered by user_id from the
 * authenticated credential):
 * - mcp_clients: OAuth clients registered dynamically (RFC 7591) — public
 *   clients only (PKCE, no secret): a name and the exact redirect URIs.
 * - mcp_auth_codes: one-time authorization codes (hash only), bound to the
 *   client, the user, the redirect URI and the PKCE challenge; minutes long.
 * - mcp_connections: one row per connection the user allowed — an OAuth grant
 *   (access token + rotating refresh token) or a personal access token.
 *   Tokens are stored only as SHA-256 hashes. `can_write` lets the AI client
 *   prepare records (each still confirmed); revoking sets revoked_at.
 *
 * User data (Row Level Security, user_id from the request):
 * - mcp_pending_actions: a write the AI client prepared, with the server's
 *   preview; it runs only when confirmed (once, before it expires).
 *
 * Additive: new tables only.
 */
export const migration: Migration = {
  id: '0092_mcp',
  sql: /* sql */ `
CREATE TABLE mcp_clients (
  id            INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  client_id     TEXT        NOT NULL UNIQUE CHECK (client_id ~ '^mcpc_[A-Za-z0-9_-]{20,64}$'),
  name          TEXT        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  redirect_uris JSONB       NOT NULL CHECK (jsonb_typeof(redirect_uris) = 'array' AND jsonb_array_length(redirect_uris) BETWEEN 1 AND 10),
  client_uri    TEXT        CHECK (length(client_uri) <= 300),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE mcp_connections (
  id                 INTEGER     GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id            INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind               TEXT        NOT NULL CHECK (kind IN ('oauth', 'token')),
  client_id          TEXT        REFERENCES mcp_clients (client_id) ON DELETE CASCADE,
  name               TEXT        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  can_write          BOOLEAN     NOT NULL DEFAULT false,
  access_hash        TEXT        NOT NULL UNIQUE,
  access_expires_at  TIMESTAMPTZ NOT NULL,
  refresh_hash       TEXT        UNIQUE,
  refresh_expires_at TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at       TIMESTAMPTZ,
  revoked_at         TIMESTAMPTZ,
  CONSTRAINT chk_mcp_connections_kind CHECK ((kind = 'oauth') = (client_id IS NOT NULL) AND (kind = 'oauth' OR refresh_hash IS NULL)),
  CONSTRAINT chk_mcp_connections_refresh CHECK ((refresh_hash IS NULL) = (refresh_expires_at IS NULL))
);
CREATE INDEX idx_mcp_connections_user ON mcp_connections (user_id, created_at DESC);

CREATE TABLE mcp_auth_codes (
  code_hash      TEXT        PRIMARY KEY,
  client_id      TEXT        NOT NULL REFERENCES mcp_clients (client_id) ON DELETE CASCADE,
  user_id        INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  redirect_uri   TEXT        NOT NULL,
  code_challenge TEXT        NOT NULL CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43,128}$'),
  can_write      BOOLEAN     NOT NULL,
  resource       TEXT,
  expires_at     TIMESTAMPTZ NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE mcp_pending_actions (
  id            UUID        PRIMARY KEY,
  user_id       INTEGER     NOT NULL DEFAULT app_user_id() REFERENCES users (id) ON DELETE CASCADE,
  connection_id INTEGER     NOT NULL,
  tool          TEXT        NOT NULL CHECK (length(tool) <= 60),
  payload       JSONB       NOT NULL,
  preview       JSONB       NOT NULL,
  status        TEXT        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'executed', 'cancelled', 'failed')),
  result        JSONB,
  error         TEXT        CHECK (length(error) <= 500),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,
  decided_at    TIMESTAMPTZ,
  CONSTRAINT chk_mcp_pending_actions_decided CHECK ((status = 'pending') = (decided_at IS NULL))
);
CREATE INDEX idx_mcp_pending_actions_user ON mcp_pending_actions (user_id, created_at DESC);
ALTER TABLE mcp_pending_actions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON mcp_pending_actions USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE ON mcp_pending_actions TO pfm_app;
`,
};

/**
 * Remote MCP server (Pro): AI clients (Claude, Cursor, VS Code…) connected
 * to the user's own account at /api/mcp.
 *
 * A connection is either an OAuth grant (the client signs in through the
 * app's consent page) or a personal access token created in the app. Every
 * request checks the credential and an active Pro plan; the account always
 * comes from the credential, never from what a tool receives. Read tools are
 * always available; with `canWrite`, the client may prepare records, each of
 * which runs only when confirmed.
 */
import { z } from 'zod';
import { t } from './i18n';

/** The MCP endpoint's path on the app's origin. */
export const MCP_PATH = '/api/mcp';
/** OAuth scopes: reading, and preparing records (each confirmed). */
export const MCP_SCOPES = ['finance:read', 'finance:write'] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

/** Lifetimes a personal access token can be created with (days). */
export const MCP_TOKEN_DAYS = [30, 90, 180, 365] as const;
/** Connections an account may have at once. */
export const MCP_MAX_CONNECTIONS = 20;
/** A prepared write can be confirmed for this long. */
export const MCP_ACTION_TTL_MINUTES = 15;

export interface McpConnection {
  id: number;
  kind: 'oauth' | 'token';
  /** The client's name (OAuth) or the name given to the token. */
  name: string;
  canWrite: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  /** When the credential stops working unless renewed (OAuth: the refresh token's end). */
  expiresAt: string;
}

export interface McpStatus {
  /** The account has an active Pro plan (the server is available only then). */
  pro: boolean;
  /** The full endpoint URL to give an AI client. */
  endpoint: string;
  connections: McpConnection[];
}

/** A personal access token, shown once. */
export interface McpTokenCreated {
  connection: McpConnection;
  token: string;
}

export const mcpTokenCreateSchema = z
  .object({
    name: z
      .string({ error: t('اكتب اسماً للاتصال') })
      .trim()
      .min(1, { error: t('اكتب اسماً للاتصال') })
      .max(100, { error: t('الاسم طويل جداً') }),
    canWrite: z.boolean().default(false),
    days: z.union(MCP_TOKEN_DAYS.map((d) => z.literal(d)) as [z.ZodLiteral<30>, z.ZodLiteral<90>, z.ZodLiteral<180>, z.ZodLiteral<365>], { error: t('اختر مدة صلاحية') }).default(90),
  })
  .strict();
export type McpTokenCreate = z.infer<typeof mcpTokenCreateSchema>;

export const mcpConnectionUpdateSchema = z.object({ canWrite: z.boolean() }).strict();
export type McpConnectionUpdate = z.infer<typeof mcpConnectionUpdateSchema>;

/** What the consent page shows about an OAuth request (GET /api/oauth/authorize/info). */
export interface McpAuthorizeInfo {
  clientName: string;
  clientUri: string | null;
  redirectHost: string;
  /** The client asked to prepare records too. */
  wantsWrite: boolean;
  pro: boolean;
}

/** The consent page's answer (POST /api/oauth/authorize). */
export const mcpAuthorizeSchema = z
  .object({
    client_id: z.string().min(1).max(100),
    redirect_uri: z.string().min(1).max(500),
    response_type: z.literal('code'),
    code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
    code_challenge_method: z.literal('S256'),
    state: z.string().max(500).optional(),
    scope: z.string().max(200).optional(),
    resource: z.string().max(500).optional(),
    approve: z.boolean(),
    allowWrite: z.boolean().default(false),
  })
  .strict();
export type McpAuthorize = z.infer<typeof mcpAuthorizeSchema>;

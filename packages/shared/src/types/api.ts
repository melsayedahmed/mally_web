/** Envelope shapes shared by the API and the web client. */

export interface ApiErrorBody {
  error: {
    code:
      | 'VALIDATION_ERROR'
      | 'NOT_FOUND'
      | 'BUSINESS_RULE'
      | 'CONFLICT'
      | 'INTERNAL_ERROR'
      | 'UNAUTHORIZED'
      | 'INVALID_PASSWORD'
      | 'INVALID_CREDENTIALS'
      | 'RESET_LINK_INVALID'
      | 'RESET_LINK_EXPIRED'
      | 'TOO_MANY_ATTEMPTS'
      | 'FORBIDDEN'
      | 'SERVICE_UNAVAILABLE'
      | 'AI_UNAVAILABLE'
      | 'AI_TIMEOUT'
      | 'AI_CONSENT_REQUIRED'
      | 'AI_LIMIT_REACHED';
    /** Human-readable Arabic message. */
    message: string;
    /** Business rule code when code = BUSINESS_RULE. */
    rule?: string;
    /** Field-level messages for VALIDATION_ERROR (field path -> message). */
    fields?: Record<string, string>;
  };
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface DataResponse<T> {
  data: T;
}

export type UserRole = 'user' | 'admin';

/** The signed-in account (GET /api/auth/session, /api/account). */
export interface AccountProfile {
  id: number;
  email: string;
  /** Decided by the server; the UI only uses it to show the admin area (the API enforces access). */
  role: UserRole;
  /** E.164, e.g. "+201012345678"; null for an account created before phones were required. */
  phone: string | null;
  createdAt: string;
  passwordChangedAt: string | null;
  fullName: string | null;
  displayName: string | null;
  /** The first-run wizard: incomplete accounts are sent to /onboarding. */
  onboarding: { completed: boolean; step: number };
  /** The email was confirmed through a verification link (not required to sign in). */
  emailVerified: boolean;
}

export interface SessionState {
  authenticated: boolean;
  user: AccountProfile | null;
}

/** A signed-in device of the account (Settings → الحساب). Never includes the session token or IP address. */
export interface AccountSession {
  id: number;
  /** Browser and OS, e.g. "Chrome على Android". */
  device: string | null;
  /** Approximate city / country from the edge network, when known. */
  location: string | null;
  createdAt: string;
  lastSeenAt: string;
  /** The session making this request. */
  current: boolean;
}

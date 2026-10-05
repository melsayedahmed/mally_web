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
      | 'SERVICE_UNAVAILABLE';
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
}

export interface SessionState {
  authenticated: boolean;
  user: AccountProfile | null;
}

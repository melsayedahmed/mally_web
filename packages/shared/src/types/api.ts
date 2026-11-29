/** Envelope shapes shared by the API and the web client. */
import type { AppLanguage } from '../currency/catalog';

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
      | 'AI_LIMIT_REACHED'
      | 'EMAIL_SEND_FAILED'
      | 'INVALID_MFA_CODE'
      | 'MFA_CHALLENGE_INVALID'
      | 'MFA_ENROLLMENT_REQUIRED'
      | 'MFA_REQUIRED'
      | 'MFA_STEP_UP_REQUIRED';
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
  /** The account's ledger currency (ISO 4217): every amount is in it. EGP for every existing account. */
  currencyCode: string;
  /** Interface language, kept with the account. */
  language: AppLanguage;
  /** Changes whenever the profile photo changes (null: no photo). The photo is GET /api/account/avatar?v=<this>. */
  avatarVersion?: string | null;
}

export interface SessionState {
  authenticated: boolean;
  user: AccountProfile | null;
  /**
   * Sign-in only: the password was right and the account uses two-factor sign-in. No session exists yet; send this
   * token with the authenticator's code (or a recovery code) to POST /api/auth/mfa within a few minutes.
   */
  mfaChallenge?: string;
}

/** Two-factor sign-in of the signed-in account (Settings → الحساب). */
export interface MfaStatus {
  enabled: boolean;
  enabledAt: string | null;
  /** Recovery codes not used yet. */
  recoveryCodesLeft: number;
  /** Administrators must use it (the admin pages ask for it). */
  required: boolean;
}

/** Enrolment, step 1: the secret for the authenticator app (shown once, until confirmed). */
export interface MfaSetup {
  /** Base32, for typing into the app ("enter a setup key"). */
  secret: string;
  /** otpauth:// link (opens the authenticator app on a phone). */
  otpauthUri: string;
}

/** Enrolment confirmed (or codes renewed): the recovery codes, shown this once. */
export interface MfaRecoveryCodes {
  recoveryCodes: string[];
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

/** A phone linked for the home-screen widget (Settings → الحساب). Never includes its token. */
export interface LinkedDevice {
  id: number;
  name: string;
  platform: 'android' | 'ios';
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
}

/** Linking answer: the device's token, shown this once only (the server keeps its hash). */
export interface DeviceLinkResult {
  device: LinkedDevice;
  token: string;
}

/** What the widget shows and offers. Amounts are in the account's currency; `*Text` fields are formatted in its language. */
export interface QuickEntrySummary {
  today: string;
  todayExpenses: string;
  todayExpensesText: string;
  monthExpenses: string;
  monthExpensesText: string;
  /** The month's budget across budgeted categories, when there is one. */
  monthBudget: string | null;
  monthBudgetRemaining: string | null;
  monthBudgetRemainingText: string | null;
}

export interface QuickEntryContext {
  language: 'ar' | 'en';
  currencyCode: string;
  currencySymbol: string;
  /** `currency`: the wallet's own (its balance and an entry on it are in it). */
  wallets: { id: number; name: string; type: string; currency: string; balance: string; balanceText: string; openingDate: string; feeEnabled: boolean }[];
  categories: { id: number; name: string }[];
  incomeSources: { id: number; name: string }[];
  summary: QuickEntrySummary;
}

export interface QuickEntryResult {
  /** false: this requestId was already saved — the first record is returned, nothing new was added. */
  created: boolean;
  kind: 'expense' | 'income';
  id: number;
  date: string;
  amount: string;
  fee: string;
  /** e.g. "تم تسجيل المصروف: 150.00 ج.م — طعام" (account language). */
  message: string;
  walletBalanceText: string;
  summary: QuickEntrySummary;
}

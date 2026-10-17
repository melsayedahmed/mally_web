/** Admin dashboard API shapes. Every figure is a server-side aggregate; money stays an exact decimal string. */
import type { MoneyString } from '../money';
import type { UserRole } from './api';

export type AdminRange = '7d' | '30d' | '90d' | '1y';
export type UserStatus = 'active' | 'suspended';
export type UserPlan = 'free' | 'trial' | 'pro' | 'premium';

/**
 * Platform money totals are shown only when at least this many accounts have
 * financial data: with fewer, a total (minus the viewer's own figures) would
 * reveal another person's finances.
 */
export const ADMIN_MIN_CONTRIBUTORS = 5;

/** Whether platform money totals are shown, and why not. */
export interface AdminFinancialPrivacy {
  minContributors: number;
  /** Accounts with any financial data. */
  contributors: number;
  /** true: money totals are withheld (counts are still shown). */
  suppressed: boolean;
}

/** Tracked wealth, using the same rules as each user's own dashboard. */
export interface PlatformWealth {
  /** Wallet balances by wallet type (opening balance + every movement up to today). */
  cash: MoneyString;
  bank: MoneyString;
  /** E-wallets, cards and other wallets. */
  wallets: MoneyString;
  /** Σ each owner's gold current value: priced purchases at sale value (calculator, then weight list), unpriced at cost. */
  gold: MoneyString;
  /** Σ principal of certificates not yet redeemed. */
  certificates: MoneyString;
  /** cash + bank + wallets. */
  liquid: MoneyString;
  /** gold + certificates. */
  investments: MoneyString;
  total: MoneyString;
  goldGrams: string;
  /** Gold purchases with no price for their weight (counted at cost, as in the user dashboard). */
  goldUnvaluedCount: number;
  certificatesCount: number;
}

export interface AdminUserStats {
  total: number;
  /** Signed in or used the app within the last 30 days. */
  active: number;
  activeWindowDays: number;
  newToday: number;
  newLast7Days: number;
  newThisMonth: number;
  admins: number;
  suspended: number;
  plans: Record<UserPlan, number>;
}

export interface AdminTransactionStats {
  count: number;
  incomeCount: number;
  /** Money totals are null when withheld for privacy (see AdminFinancialPrivacy). */
  incomeTotal: MoneyString | null;
  expenseCount: number;
  expenseTotal: MoneyString | null;
  transferCount: number;
  transferTotal: MoneyString | null;
  /** income + expenses + transfers (money moved through the platform). */
  activityTotal: MoneyString | null;
}

export interface AdminHealth {
  /** "ok" only when the database answered the live check. */
  status: 'ok' | 'degraded';
  databaseLatencyMs: number | null;
  databaseSizeBytes: number | null;
  /** Rows across the financial tables. */
  records: number;
  schemaVersion: string | null;
  serverTime: string;
  timezone: string;
  emailConfigured: boolean;
  /** An AI provider is configured (the key itself is never exposed). */
  aiConfigured: boolean;
  environment: 'production' | 'development';
}

export interface AdminSubscriptionStats {
  active: number;
  trialing: number;
  /** Monthly recurring revenue from active subscriptions (yearly plans ÷ 12). */
  mrr: MoneyString;
  arr: MoneyString;
  /** No payment provider is connected yet. */
  billingEnabled: boolean;
}

export interface AdminOverview {
  generatedAt: string;
  users: AdminUserStats;
  /** null when withheld for privacy. */
  wealth: PlatformWealth | null;
  transactions: AdminTransactionStats;
  financialPrivacy: AdminFinancialPrivacy;
  subscriptions: AdminSubscriptionStats;
  health: AdminHealth;
}

export interface GrowthPoint {
  /** First day of the bucket (YYYY-MM-DD). */
  start: string;
  registrations: number;
  /** Accounts that existed at the end of the bucket. */
  totalAccounts: number;
}

export interface UserGrowth {
  range: AdminRange;
  bucket: 'day' | 'week' | 'month';
  points: GrowthPoint[];
}

export interface MonthlyActivityPoint {
  /** First day of the month (YYYY-MM-DD). */
  month: string;
  income: number;
  expenses: number;
  transfers: number;
}

export interface WealthSnapshot {
  day: string;
  cash: MoneyString;
  bank: MoneyString;
  wallets: MoneyString;
  gold: MoneyString;
  certificates: MoneyString;
  total: MoneyString;
  users: number;
}

export interface WealthHistory {
  /** Days with too few contributing accounts are left out. */
  privacy: AdminFinancialPrivacy;
  range: AdminRange;
  /** First day any snapshot exists (history is recorded going forward only). */
  trackingSince: string | null;
  points: WealthSnapshot[];
}

export interface FeatureUsage {
  feature: string;
  /** Accounts that have used the feature (own records, or actions for features without records). */
  users: number;
  /** usersPercent = users ÷ all accounts × 100 (2 decimals). */
  usersPercent: string;
  /** Records stored for the feature (or tracked actions for features without records). */
  records: number;
  /** Accounts that opened the feature's screen (tracked since analytics began). */
  viewers: number;
  source: 'records' | 'events';
}

export interface ActivityItem {
  id: number;
  kind: string;
  feature: string | null;
  createdAt: string;
  userId: number;
  email: string;
}

export interface AdminUserRow {
  id: number;
  email: string;
  phone: string | null;
  role: UserRole;
  status: UserStatus;
  plan: UserPlan;
  createdAt: string;
  lastLoginAt: string | null;
  lastActiveAt: string | null;
  /** Income, expense and transfer records. */
  transactions: number;
}

export interface AdminUserList {
  items: AdminUserRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AdminUserDetail {
  user: AdminUserRow & { activeSessions: number; passwordChangedAt: string | null };
  finances: {
    transactions: number;
    incomeCount: number;
    expenseCount: number;
    transferCount: number;
    /** Counts only — an administrator never sees another person's amounts or balances. */
    wallets: number;
    certificates: number;
    goldPurchases: number;
    associations: number;
    loans: number;
    debts: number;
    creditCards: number;
    installmentPlans: number;
    investmentPortfolios: number;
    clouds: number;
    recurring: number;
  };
  recentActivity: ActivityItem[];
}

/** One entry of the security log (admin only). Pseudonymous: hashes, never IP addresses, passwords or tokens. */export interface SecurityEventItem {
  id: number;
  kind: string;
  userId: number | null;
  userEmail: string | null;
  subjectHash: string | null;
  clientHash: string | null;
  detail: Record<string, unknown>;
  createdAt: string;
}

/** One run of a scheduled job. Step results are names only: never error text, user ids or amounts. */
export type JobStepResult = 'ok' | 'failed' | 'skipped';
export interface AdminJobRun {
  id: number;
  job: string;
  /** running → ok | partial (some steps failed) | failed (the run stopped). */
  status: 'running' | 'ok' | 'partial' | 'failed';
  steps: Record<string, JobStepResult>;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
}

/** Operational status for administrators: jobs, delivery queues, configuration and schema. Counts only. */
export interface AdminSystemStatus {
  generatedAt: string;
  environment: 'production' | 'development';
  daily: {
    /** CRON_SECRET is set, so the scheduler can call the job (the value is never exposed). */
    scheduled: boolean;
    lastRun: AdminJobRun | null;
    lastSuccessAt: string | null;
    recent: AdminJobRun[];
  };
  email: {
    configured: boolean;
    /** Notification emails per 24 hours, when capped. */
    dailyLimit: number | null;
    pending: number;
    sending: number;
    sent24h: number;
    failed7d: number;
    skipped7d: number;
  };
  push: { configured: boolean; subscriptions: number };
  ai: { configured: boolean };
  migrations: { applied: number; known: number; latest: string | null; pending: string[] };
  /** Security-log entries of the last 24 hours, by kind. */
  security24h: { kind: string; count: number }[];
}

/** A sent announcement with delivery counts (no recipient list). */
export interface AdminAnnouncement {
  id: number;
  kind: 'announcement' | 'maintenance' | 'product_update';
  title: string;
  message: string;
  actionUrl: string | null;
  createdAt: string;
  createdBy: string | null;
  delivered: number;
  read: number;
}

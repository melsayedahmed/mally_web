/** Admin dashboard API shapes. Every figure is a server-side aggregate; money stays an exact decimal string. */
import type { MoneyString } from '../money';
import type { UserRole } from './api';

export type AdminRange = '7d' | '30d' | '90d' | '1y';
export type UserStatus = 'active' | 'suspended';
export type UserPlan = 'free' | 'trial' | 'pro' | 'premium';

/** Tracked wealth, using the same rules as each user's own dashboard. */
export interface PlatformWealth {
  /** Wallet balances by wallet type (opening balance + every movement up to today). */
  cash: MoneyString;
  bank: MoneyString;
  /** E-wallets, cards and other wallets. */
  wallets: MoneyString;
  /** Σ sale value of gold purchases whose weight has a price in the owner's weight-price table. */
  gold: MoneyString;
  /** Σ principal of certificates not yet redeemed. */
  certificates: MoneyString;
  /** cash + bank + wallets. */
  liquid: MoneyString;
  /** gold + certificates. */
  investments: MoneyString;
  total: MoneyString;
  goldGrams: string;
  /** Gold purchases with no matching weight price (not valued, as in the user dashboard). */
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
  incomeTotal: MoneyString;
  expenseCount: number;
  expenseTotal: MoneyString;
  transferCount: number;
  transferTotal: MoneyString;
  /** income + expenses + transfers (money moved through the platform). */
  activityTotal: MoneyString;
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
  wealth: PlatformWealth;
  transactions: AdminTransactionStats;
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
    incomeTotal: MoneyString;
    expenseCount: number;
    expenseTotal: MoneyString;
    transferCount: number;
    wealth: PlatformWealth;
    goldPurchases: number;
    associations: number;
    loans: number;
    debts: number;
  };
  recentActivity: ActivityItem[];
}

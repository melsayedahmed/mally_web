/** Notifications and onboarding API shapes. */

export type NotificationCategory = 'security' | 'certificates' | 'financial' | 'system' | 'progress';

/**
 * Reminders by the feature they are about (the notification center's
 * "Reminders" filter): each feature and the notification types it covers.
 */
export const REMINDER_FEATURES = ['installments', 'cards', 'budgets', 'certificates', 'associations', 'recurring'] as const;
export type ReminderFeature = (typeof REMINDER_FEATURES)[number];

export const REMINDER_FEATURE_TYPES: Record<ReminderFeature, readonly string[]> = {
  installments: ['debt_installment_due', 'debt_installment_overdue', 'credit_card_installment_due', 'credit_card_installment_paid', 'asset_installment_due', 'asset_installment_overdue'],
  cards: ['credit_card_due', 'credit_card_overdue', 'credit_card_utilization'],
  budgets: ['budget_threshold'],
  certificates: ['certificate_maturity', 'certificate_matured', 'return_due', 'return_overdue'],
  associations: ['association_due', 'association_overdue', 'association_turn'],
  recurring: ['recurring_created', 'recurring_due', 'recurring_failed', 'recurring_upcoming'],
};

/** The feature a notification type reminds of (null: not a reminder). */
export function reminderFeatureOf(type: string): ReminderFeature | null {
  for (const f of REMINDER_FEATURES) if (REMINDER_FEATURE_TYPES[f].includes(type)) return f;
  return null;
}

/** The date a reminder is about (a due date, a maturity, a turn), as stored with it; null when it has none. */
export function reminderDateOf(metadata: Record<string, unknown>): string | null {
  for (const k of ['dueDate', 'maturityDate', 'date']) {
    const v = metadata[k];
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  }
  return null;
}

export interface NotificationItem {
  id: number;
  category: NotificationCategory;
  /** e.g. new_login, password_changed, certificate_maturity, return_due, expense_reminder, announcement. */
  type: string;
  title: string;
  message: string;
  /** In-app path to open (e.g. "/certificates"); never an external URL. */
  actionUrl: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  readAt: string | null;
}

export interface NotificationPage {
  items: NotificationItem[];
  /** Pass as `before` to load older notifications; null when there are no more. */
  nextCursor: number | null;
  unreadCount: number;
}

export interface NotificationSummary {
  unreadCount: number;
  latest: NotificationItem[];
  /** The account's interface language (device notifications are written in it). */
  language?: 'ar' | 'en';
}

export interface NotificationPreferences {
  /** In-app channels (security notices are always delivered in-app). */
  inAppCertificates: boolean;
  inAppFinancial: boolean;
  inAppGeneral: boolean;
  /** Levels, achievements, challenges, streak milestones and leagues. */
  inAppProgress: boolean;
  /** Budget thresholds (25%, 50%, 75%, 100% of a month's budget). */
  inAppBudget: boolean;
  /** The evening reminder on a day without a recorded expense. */
  inAppExpenseReminder: boolean;
  /** Stored for when email delivery is connected. */
  emailSecurity: boolean;
  emailCertificates: boolean;
  emailSummaries: boolean;
  /** Stored for when push delivery is connected. */
  pushEnabled: boolean;
  /** Which delivery channels exist on this server right now. */
  channels: { inApp: true; email: boolean; push: boolean };
}

export const ONBOARDING_STEPS = 6;
export const TRACKING_OPTIONS = ['cash', 'income_expenses', 'gold', 'certificates', 'investments', 'associations'] as const;
export type TrackingOption = (typeof TRACKING_OPTIONS)[number];

export interface OnboardingState {
  /** 1 welcome · 2 profile · 3 tracking · 4 starting position · 5 notifications · 6 done. */
  step: number;
  completed: boolean;
  completedAt: string | null;
  profile: { fullName: string | null; displayName: string | null; country: string };
  tracking: TrackingOption[];
  /** Starting balances were saved (records created once). */
  initialPositionSaved: boolean;
  initialPositionSkipped: boolean;
}

/**
 * Activity log («سجل النشاط»): the account's own history, newest first —
 * what was added, edited or deleted among its financial records, and the
 * account's own security events (sign-ins, password and email changes).
 *
 * Built from what the app already keeps, nothing new is recorded:
 * - added: each record's creation time;
 * - edited / deleted: the row-change log (audit_log) the database writes;
 * - account: the account's own security events.
 * Only a short, fixed description of each entry leaves the server — the kind
 * of record, its name or number, an amount and a date — never whole rows,
 * passwords, tokens, network addresses or anything of another account.
 * Edits that only the app itself makes (a schedule moving to its next date,
 * a timestamp) are left out.
 */
import { z } from 'zod';
import { t } from './i18n';

export const ACTIVITY_SUBJECTS = [
  'income',
  'expense',
  'transfer',
  'wallet',
  'certificate',
  'association',
  'loan',
  'debt',
  'gold',
  'card',
  'installment',
  'budget',
  'recurring',
  'asset',
  'portfolio',
  'account',
] as const;
export type ActivitySubject = (typeof ACTIVITY_SUBJECTS)[number];

export const ACTIVITY_ACTIONS = ['created', 'updated', 'deleted', 'security'] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

export const ACTIVITY_SUBJECT_LABELS: Record<ActivitySubject, () => string> = {
  income: () => t('دخل'),
  expense: () => t('مصروف'),
  transfer: () => t('تحويل'),
  wallet: () => t('محفظة'),
  certificate: () => t('شهادة'),
  association: () => t('جمعية'),
  loan: () => t('سلفة'),
  debt: () => t('دين'),
  gold: () => t('ذهب أو فضة'),
  card: () => t('بطاقة ائتمان'),
  installment: () => t('خطة تقسيط'),
  budget: () => t('ميزانية'),
  recurring: () => t('معاملة متكررة'),
  asset: () => t('أصل مملوك'),
  portfolio: () => t('محفظة استثمارية'),
  account: () => t('الحساب'),
};

/** Filter names. */
export const ACTIVITY_ACTION_LABELS: Record<ActivityAction, () => string> = {
  created: () => t('الإضافات'),
  updated: () => t('التعديلات'),
  deleted: () => t('المحذوفات'),
  security: () => t('أمان الحساب'),
};

/** One entry's line: what happened to which kind of record ("Expense added"). */
export const ACTIVITY_ENTRY_TEXT: Record<Exclude<ActivityAction, 'security'>, (subject: string) => string> = {
  created: (s) => t('تمت إضافة {0}', [s]),
  updated: (s) => t('تم تعديل {0}', [s]),
  deleted: (s) => t('تم حذف {0}', [s]),
};

/** Account events shown in the log (the rest of the security log stays with the administrators). */
export const ACTIVITY_ACCOUNT_EVENTS = [
  'registered',
  'login_succeeded',
  'password_changed',
  'password_reset_completed',
  'email_verified',
  'session_revoked',
  'other_sessions_revoked',
] as const;
export type ActivityAccountEvent = (typeof ACTIVITY_ACCOUNT_EVENTS)[number];

export const ACTIVITY_ACCOUNT_EVENT_LABELS: Record<ActivityAccountEvent, () => string> = {
  registered: () => t('إنشاء الحساب'),
  login_succeeded: () => t('تسجيل دخول'),
  password_changed: () => t('تغيير كلمة المرور'),
  password_reset_completed: () => t('إعادة تعيين كلمة المرور'),
  email_verified: () => t('تأكيد البريد الإلكتروني'),
  session_revoked: () => t('إنهاء جلسة على جهاز'),
  other_sessions_revoked: () => t('تسجيل الخروج من الأجهزة الأخرى'),
};

export const ACTIVITY_PAGE_SIZE = 30;

export const activityQuerySchema = z.object({
  subject: z.enum(ACTIVITY_SUBJECTS).optional(),
  action: z.enum(ACTIVITY_ACTIONS).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  /** The `next` value of the previous page. */
  cursor: z
    .string()
    .max(120)
    .regex(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\|[a-z_:0-9]+$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(ACTIVITY_PAGE_SIZE),
});
export type ActivityQuery = z.infer<typeof activityQuerySchema>;

export interface ActivityEntry {
  /** Unique within the log (also the paging position). */
  key: string;
  at: string;
  action: ActivityAction;
  subject: ActivitySubject;
  /** The record's id (null: deleted, or an account event). */
  recordId: number | null;
  /** Its name, number or description as the user wrote it (null when it has none). */
  label: string | null;
  amount: string | null;
  /** The amount's currency (null: the account's). */
  currency: string | null;
  /** For account events: which one. */
  event: ActivityAccountEvent | null;
  /** For account events: the device, as described at sign-in (never an address). */
  device: string | null;
  /** Where the record (or its list) opens; null once deleted. */
  url: string | null;
}

export interface ActivityPage {
  entries: ActivityEntry[];
  /** Pass as `cursor` for the next page (null: the end). */
  next: string | null;
}

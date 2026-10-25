/**
 * User management & support («إدارة المستخدمين والدعم الفني»).
 *
 * What an administrator sees of a user's records: identifiers, names, status,
 * dates, relationships and counts, plus yes/no facts that explain why an action
 * is blocked ("has an outstanding balance") — never an amount, balance,
 * weight or transaction description (the privacy policy promises that
 * administrators don't see a person's amounts or balances).
 *
 * What an administrator can change: a fixed list of actions, each run through
 * the app's own service for that record (the same rules the user is held to),
 * as the user, inside one transaction, after a preview. Every attempt —
 * succeeded or failed — is written to the append-only admin audit with the
 * mandatory reason. Deleting needs the administrator's own password too.
 *
 * Permanent card deletion («حذف نهائي من النظام», card.purge) is for the
 * primary administrator only (the app's original owner account, checked on
 * the server) and also needs the card's name typed to confirm.
 */
import { z } from 'zod';
import { t } from './i18n';
import { requiredText } from './validation/primitives';

export const SUPPORT_SECTIONS = ['wallets', 'cards', 'transactions', 'installments', 'associations', 'metals', 'investments', 'certificates', 'recurring', 'subscription'] as const;
export type SupportSection = (typeof SUPPORT_SECTIONS)[number];
export const SUPPORT_SECTION_LABELS: Record<SupportSection, string> = {
  wallets: t('المحافظ'),
  cards: t('بطاقات الائتمان'),
  transactions: t('العمليات والتحويلات'),
  installments: t('الأقساط والديون'),
  associations: t('الجمعيات'),
  metals: t('الذهب والفضة'),
  investments: t('الاستثمارات'),
  certificates: t('الشهادات'),
  recurring: t('المتكررة والميزانيات'),
  subscription: t('الاشتراك والإحالات'),
};

export type SupportEntityType = 'wallet' | 'credit_card';

export const SUPPORT_ACTIONS = {
  'wallet.rename': { entity: 'wallet', sensitive: false, primaryOnly: false, label: t('إعادة تسمية المحفظة') },
  'wallet.archive': { entity: 'wallet', sensitive: false, primaryOnly: false, label: t('أرشفة المحفظة') },
  'wallet.restore': { entity: 'wallet', sensitive: false, primaryOnly: false, label: t('استعادة المحفظة من الأرشيف') },
  'wallet.delete': { entity: 'wallet', sensitive: true, primaryOnly: false, label: t('حذف المحفظة') },
  'card.disable': { entity: 'credit_card', sensitive: false, primaryOnly: false, label: t('إيقاف البطاقة مؤقتاً') },
  'card.activate': { entity: 'credit_card', sensitive: false, primaryOnly: false, label: t('تفعيل البطاقة') },
  'card.archive': { entity: 'credit_card', sensitive: false, primaryOnly: false, label: t('أرشفة البطاقة') },
  'card.delete': { entity: 'credit_card', sensitive: true, primaryOnly: false, label: t('حذف البطاقة') },
  'card.restore': { entity: 'credit_card', sensitive: false, primaryOnly: false, label: t('استعادة البطاقة المحذوفة') },
  'card.sync_wallet': { entity: 'credit_card', sensitive: false, primaryOnly: false, label: t('إصلاح حالة محفظة البطاقة') },
  'card.purge': { entity: 'credit_card', sensitive: true, primaryOnly: true, label: t('حذف نهائي من النظام') },
} as const satisfies Record<string, { entity: SupportEntityType; sensitive: boolean; primaryOnly: boolean; label: string }>;
export type SupportAction = keyof typeof SUPPORT_ACTIONS;
export const SUPPORT_ACTION_KEYS = Object.keys(SUPPORT_ACTIONS) as [SupportAction, ...SupportAction[]];

export type SupportTone = 'success' | 'neutral' | 'info' | 'warning' | 'danger';

/** One fact about a record. Dates are ISO (formatted by the client); labels are fixed text. */
export interface SupportField {
  label: string;
  value: string | number | boolean | null;
  /** text: the user's own words (shown as written); label: fixed text (translated). */
  kind: 'text' | 'label' | 'date' | 'count' | 'flag' | 'id';
}

/** A record in a section: identity, status, dates, relationships and counts — never an amount. */
export interface SupportRecord {
  id: number;
  /** The record type support actions apply to (null: view only). */
  entity: SupportEntityType | null;
  /** Fixed label of the record type (translated by the client). */
  kind: string;
  /** The record's own name, when it has one (user content, shown as is). */
  title: string | null;
  status: { label: string; tone: SupportTone };
  fields: SupportField[];
  actions: SupportAction[];
}

export interface SupportSectionPage {
  section: SupportSection;
  records: SupportRecord[];
  total: number;
  page: number;
  pageSize: number;
}

/** What an action would do, computed by a dry run of the real operation (rolled back). */
export interface SupportPreview {
  action: SupportAction;
  target: { userId: number; email: string };
  record: { type: SupportEntityType; id: number; title: string; status: string };
  allowed: boolean;
  /** Why the app's own rules refuse it (empty when allowed). */
  blockers: string[];
  effects: string[];
  related: { label: string; count: number }[];
  changesHistory: boolean;
  changesBalances: boolean;
  reversible: boolean;
  reversal: string | null;
  /** Needs the administrator's password. */
  sensitive: boolean;
  /** Text the administrator must type to confirm (the record's name), or null. */
  confirmText: string | null;
  /** The record as previewed; the action is refused if it changed since. */
  fingerprint: string;
}

export interface SupportActionResult {
  auditId: number;
  record: { type: SupportEntityType; id: number; title: string; status: string } | null;
  message: string;
}

export const SUPPORT_ISSUE_CODES = ['card_wallet_status', 'archived_wallet_balance', 'movements_before_opening', 'recurring_unusable_wallet', 'recurring_failing'] as const;
export type SupportIssueCode = (typeof SUPPORT_ISSUE_CODES)[number];

/** A read-only finding: what looks inconsistent, on which record, and the safe action if there is one. */
export interface SupportIssue {
  code: SupportIssueCode;
  severity: 'warning' | 'info';
  title: string;
  detail: string;
  record: { type: 'wallet' | 'credit_card' | 'recurring'; id: number; title: string | null };
  action: SupportAction | null;
}

export interface SupportAuditEntry {
  id: number;
  admin: { id: number; email: string | null };
  targetUserId: number;
  targetEmail: string | null;
  entityType: SupportEntityType;
  entityId: number;
  action: SupportAction | string;
  reason: string;
  outcome: 'succeeded' | 'failed';
  errorCode: string | null;
  summary: { before?: Record<string, unknown>; after?: Record<string, unknown> };
  requestId: string | null;
  createdAt: string;
}

export const supportSectionQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export const supportPreviewSchema = z.object({
  action: z.enum(SUPPORT_ACTION_KEYS),
  entityId: z.number().int().positive(),
  /** wallet.rename only. */
  name: requiredText(60).optional(),
});
export type SupportPreviewInput = z.infer<typeof supportPreviewSchema>;

export const SUPPORT_REASON_MIN = 10;
export const supportExecuteSchema = supportPreviewSchema.extend({
  reason: z.string().trim().min(SUPPORT_REASON_MIN, { error: t('اكتب سبب الإجراء (10 أحرف على الأقل)') }).max(500),
  confirm: z.literal(true, { error: t('أكّد أنك راجعت أثر الإجراء') }),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  password: z.string().max(200).optional(),
  /** card.purge: the card's name, typed. */
  confirmText: z.string().max(200).optional(),
});
export type SupportExecuteInput = z.infer<typeof supportExecuteSchema>;

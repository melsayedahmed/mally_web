/**
 * Merging a wallet into an account (P1·S8). An older wallet that was really a way to reach another account's money
 * (a "card" wallet beside the bank account, InstaPay beside it) becomes a payment instrument on that account:
 *
 * - The old wallet's history never moves: every record stays on it as recorded. The wallet is closed (archived) on
 *   the merge day and says which account it was merged into; the account lists it as a merged wallet.
 * - Its remaining balance is closed by one choice the user makes, dated the merge day: a transfer to the account
 *   (real money not recorded there: net worth unchanged), a consolidation adjustment (the same money recorded twice:
 *   the duplicate leaves the net worth, as a visible correction), or both, adding up to the balance. Income,
 *   expenses, budgets and every earlier month never change.
 * - A new payment instrument on the account takes the old wallet's place; the settings that pointed at the old
 *   wallet for the future (recurring records, salary, associations, certificates, loans, goals, events, payday
 *   items, its own instruments) move to the account. Nothing is applied automatically: a preview shows all of it.
 * - Undo restores everything the merge did: its transfer and adjustment are removed, the settings still pointing at
 *   the account go back, the old wallet returns with its name, and the instrument is archived (records made with it
 *   stay on the account: that money really left it).
 */
import { z } from 'zod';
import { INSTRUMENT_KINDS, type InstrumentKind } from './payment-instruments';
import { Money, type MoneyInput, type MoneyString } from './money';
import { t } from './i18n';
import type { IsoDate } from './dates';
import { entityId, isoDate, nonNegativeMoney } from './validation/primitives';

/** What moves to the account: settings used for the future, never a record of something that happened. */
export const CONSOLIDATION_SETTING_KEYS = [
  'recurring',
  'salary_schedule',
  'salary_deduction',
  'association',
  'certificate_return_wallet',
  'certificate_maturity_wallet',
  'certificate_return',
  'debt_repayment_wallet',
  'goal',
  'life_event',
  'payday_item',
  'instrument',
] as const;
export type ConsolidationSettingKey = (typeof CONSOLIDATION_SETTING_KEYS)[number];

export const CONSOLIDATION_SETTING_LABELS: Readonly<Record<ConsolidationSettingKey, string>> = {
  recurring: t('عملية متكررة'),
  salary_schedule: t('جدول الراتب'),
  salary_deduction: t('استقطاع من الراتب'),
  association: t('الحساب الافتراضي للجمعية'),
  certificate_return_wallet: t('حساب عائد الشهادة'),
  certificate_maturity_wallet: t('حساب استحقاق الشهادة'),
  certificate_return: t('عائد شهادة متوقع'),
  debt_repayment_wallet: t('حساب سداد القرض'),
  goal: t('هدف مالي'),
  life_event: t('مناسبة'),
  payday_item: t('بند في خطة يوم القبض'),
  instrument: t('وسيلة دفع'),
};

/** The old wallet's own settings that stay behind (the account's own rules apply from now on). */
export const CONSOLIDATION_NOT_MOVING = ['fee_rule', 'conversion_settings', 'savings_flag'] as const;
export type ConsolidationNotMoving = (typeof CONSOLIDATION_NOT_MOVING)[number];
export const CONSOLIDATION_NOT_MOVING_LABELS: Readonly<Record<ConsolidationNotMoving, string>> = {
  fee_rule: t('قاعدة رسوم التحويل الخاصة بالمحفظة القديمة لا تنتقل؛ تُطبق قاعدة الحساب الأساسي'),
  conversion_settings: t('إعدادات تحويل العملة الخاصة بالمحفظة القديمة لا تنتقل'),
  savings_flag: t('علامة «محفظة ادخار» على المحفظة القديمة لا تنتقل'),
};

/** Written in every preview: what the merge never changes. */
export const CONSOLIDATION_UNCHANGED: readonly string[] = [
  t('كل عمليات المحفظة القديمة تبقى عليها كما هي، ولا تنتقل'),
  t('الدخل والمصروفات والميزانيات لا تتغير'),
  t('كل الشهور والتقارير السابقة لا تتغير'),
  t('رصيد الحساب الأساسي قبل يوم الدمج لا يتغير'),
];

/** The suggested name for the old wallet once merged ("كارت الأهلي (سجل قديم)"), at most 100 characters. */
export function consolidatedWalletName(name: string): string {
  const suffix = ` (${t('سجل قديم')})`;
  return `${name.slice(0, 100 - suffix.length)}${suffix}`;
}

export type ConsolidationTreatmentProblem = 'negative_balance' | 'sum_mismatch';

/**
 * The balance treatment must close the old wallet exactly: transfer + adjustment = its balance (both zero for an
 * empty wallet). A wallet below zero can't be merged (it is most likely a credit card recorded by hand).
 */
export function consolidationTreatmentProblem(balance: MoneyInput, transferAmount: MoneyInput, adjustmentAmount: MoneyInput): ConsolidationTreatmentProblem | null {
  const b = Money.of(balance);
  if (b.isNegative()) return 'negative_balance';
  if (!Money.of(transferAmount).plus(adjustmentAmount).eq(b)) return 'sum_mismatch';
  return null;
}

export const CONSOLIDATION_TREATMENT_MESSAGES: Readonly<Record<ConsolidationTreatmentProblem, string>> = {
  negative_balance: t('رصيد المحفظة القديمة أقل من صفر؛ صفّرها بتحويل عادي أولًا أو اتركها كما هي'),
  sum_mismatch: t('مبلغ التحويل ومبلغ التسوية لازم مجموعهم يساوي رصيد المحفظة القديمة'),
};

/** The result of a treatment, before it is applied. */
export function consolidationOutcome(input: { sourceBalance: MoneyInput; targetBalance: MoneyInput; transferAmount: MoneyInput; adjustmentAmount: MoneyInput }): {
  sourceBalance: MoneyString;
  targetBalance: MoneyString;
  netWorthChange: MoneyString;
} {
  return {
    sourceBalance: Money.of(input.sourceBalance).minus(input.transferAmount).minus(input.adjustmentAmount).toString(),
    targetBalance: Money.of(input.targetBalance).plus(input.transferAmount).toString(),
    netWorthChange: Money.of(input.adjustmentAmount).negated().toString(),
  };
}

const lastFour = z
  .union([z.string().trim().regex(/^\d{4}$/, { error: t('آخر 4 أرقام فقط') }), z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : null));

export const consolidationPreviewSchema = z
  .object({
    sourceWalletId: entityId,
    targetWalletId: entityId,
    date: isoDate,
    transferAmount: nonNegativeMoney.default('0.00'),
    adjustmentAmount: nonNegativeMoney.default('0.00'),
    instrument: z
      .object({
        kind: z.enum(INSTRUMENT_KINDS, { error: t('قيمة غير صالحة') }),
        /** Empty: the old wallet's name. */
        name: z.string().trim().max(60, { error: t('الاسم طويل جدًا') }).optional().default(''),
        lastFour,
      })
      .strict(),
    renameSource: z.boolean().default(false),
    /** Optional check: the account's real balance per the bank, compared with the account after the merge. */
    bankBalance: z.union([z.string(), z.number()]).optional().nullable().transform((v) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim())).pipe(z.union([z.null(), z.string().regex(/^-?\d{1,12}(\.\d{1,2})?$/, { error: t('مبلغ غير صالح') })])),
  })
  .strict();
export type ConsolidationPreviewInput = z.input<typeof consolidationPreviewSchema>;
export type ConsolidationRequest = z.output<typeof consolidationPreviewSchema>;

export const consolidationConfirmSchema = consolidationPreviewSchema.extend({
  previewHash: z.string().regex(/^[0-9a-f]{64}$/, { error: t('راجع المعاينة تاني') }),
  requestId: z.uuid({ error: t('قيمة غير صالحة') }),
});
export type ConsolidationConfirmInput = z.input<typeof consolidationConfirmSchema>;
export type ConsolidationConfirm = z.output<typeof consolidationConfirmSchema>;

export const consolidationListQuerySchema = z.object({
  walletId: z.coerce.number().int().positive().optional(),
});

export interface ConsolidationWalletSide {
  id: number;
  name: string;
  currency: string;
  status: string;
  balance: MoneyString;
  openingDate: IsoDate;
}

export interface ConsolidationSettingItem {
  key: ConsolidationSettingKey;
  rowId: number;
  name: string;
}

export interface ConsolidationBlocker {
  code: string;
  message: string;
  field?: string;
}

export interface ConsolidationPreview {
  source: ConsolidationWalletSide & { movements: number; firstDate: IsoDate | null; lastDate: IsoDate | null; instruments: number };
  target: ConsolidationWalletSide;
  /** Where the old wallet's balance came from: opening + net transfers with the account + everything else = balance. */
  breakdown: { opening: MoneyString; transfersWithTarget: MoneyString; other: MoneyString };
  /** Same amount and kind within a day on both wallets: shown for information only, never acted on. */
  possibleDuplicates: { kind: 'income' | 'expense'; date: IsoDate; amount: MoneyString; sourceDescription: string | null; targetDescription: string | null }[];
  treatment: { transferAmount: MoneyString; adjustmentAmount: MoneyString; problem: ConsolidationTreatmentProblem | null };
  after: { sourceBalance: MoneyString; targetBalance: MoneyString; netWorthChange: MoneyString };
  bankCheck: { bankBalance: MoneyString; difference: MoneyString } | null;
  settings: ConsolidationSettingItem[];
  /** Financial goals among the settings: their progress will be measured on the account's balance. */
  goalWarning: boolean;
  notMoving: ConsolidationNotMoving[];
  instrument: { kind: InstrumentKind; name: string; lastFour: string | null };
  renameTo: string | null;
  /** Nothing is written while any is listed. */
  blockers: ConsolidationBlocker[];
  /** Sent back with the confirmation: anything that changes in between refuses it. */
  previewHash: string;
}

export interface WalletConsolidation {
  id: number;
  sourceWalletId: number;
  sourceWalletName: string;
  targetWalletId: number;
  targetWalletName: string;
  instrumentId: number;
  instrumentName: string;
  date: IsoDate;
  transferId: number | null;
  transferAmount: MoneyString;
  adjustmentAmount: MoneyString;
  currency: string;
  settings: ConsolidationSettingItem[];
  renamedFrom: string | null;
  createdAt: string;
  undoneAt: string | null;
}

export interface ConsolidationUndoResult {
  consolidation: WalletConsolidation;
  /** Settings changed by the user after the merge: left as they are. */
  kept: ConsolidationSettingItem[];
  /** The old name could not come back (another wallet has it now): the wallet keeps its merged name. */
  nameKept: boolean;
}

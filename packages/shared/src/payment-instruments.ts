/**
 * Payment instruments (P1·S4): how a wallet's money is reached — a debit or prepaid card, InstaPay, a banking app, a
 * mobile-wallet app. The wallet (the financial account) is the only thing with a balance; an instrument has none and
 * never moves money by itself, so linking a bank account's card and its InstaPay to the same wallet counts that
 * money once. A standalone e-wallet (Vodafone Cash) stays a wallet of its own; a credit card stays its own ledger (a
 * liability) and never takes instruments. Relinking an instrument to another wallet changes only where its future
 * records go: records already made keep their own wallet. An instrument in use is archived, never deleted.
 *
 * Its own fee («رسوم وسيلة الدفع», 0136): an instrument may carry a fee rule like a wallet's (InstaPay's fee on a bank
 * account whose other payments cost nothing). Turned on, it is the fee of every expense, transfer and association
 * installment paid with it, in place of the wallet's (paymentFeeRule); turned off, the wallet's rule applies as before.
 */
import { z } from 'zod';
import { MASTER_STATUSES, type MasterStatus } from './enums';
import { t } from './i18n';
import { entityId, optionalText, requiredText } from './validation/primitives';
import { refineTransferFee, transferFeeFields, transferFeePatchFields } from './validation/schemas';
import type { WalletTransferFeeFields } from './engine/transfer-fee';

export const INSTRUMENT_KINDS = ['debit_card', 'prepaid_card', 'instapay', 'banking_app', 'wallet_app', 'other'] as const;
export type InstrumentKind = (typeof INSTRUMENT_KINDS)[number];
export const INSTRUMENT_KIND_LABELS: Record<InstrumentKind, string> = {
  debit_card: t('بطاقة خصم مباشر'),
  prepaid_card: t('بطاقة مسبقة الدفع'),
  instapay: t('إنستاباي'),
  banking_app: t('تطبيق البنك'),
  wallet_app: t('تطبيق المحفظة'),
  other: t('أخرى'),
};

/** An instrument as the API returns it: the wallet it draws on, how many records were made with it, and its own fee rule. */
export interface PaymentInstrument extends WalletTransferFeeFields {
  id: number;
  walletId: number;
  kind: InstrumentKind;
  name: string;
  provider: string | null;
  /** Optional last four digits — never a full number, CVV or PIN. */
  lastFour: string | null;
  status: MasterStatus;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  walletName: string;
  walletCurrency: string;
  /** Records made with it (income, expenses, transfers): one in use is archived, never deleted. */
  usageCount: number;
}

const lastFour = z
  .union([z.string().trim().regex(/^\d{4}$/, { error: t('آخر 4 أرقام فقط') }), z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : null));
/**
 * A card's last 4 digits from «آخر 4 أرقام» or the whole number as typed (spaces, dashes, Arabic digits): '' when
 * empty, null when it is neither. Only these 4 digits are ever sent: the whole number stays in the form.
 */
export function cardLastFour(raw: string): string | null {
  const digits = raw.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[\s-]/g, '');
  if (!digits) return '';
  if (!/^\d+$/.test(digits) || !(digits.length === 4 || (digits.length >= 12 && digits.length <= 19))) return null;
  return digits.slice(-4);
}

const choice = <T extends readonly [string, ...string[]]>(values: T) => z.enum(values, { error: t('قيمة غير صالحة') });

export const instrumentCreateSchema = z
  .object({
    walletId: entityId,
    kind: choice(INSTRUMENT_KINDS),
    name: requiredText(60),
    provider: optionalText(60),
    lastFour,
    status: choice(MASTER_STATUSES).default('active'),
    notes: optionalText(),
    ...transferFeeFields,
    transferFeeEnabled: transferFeeFields.transferFeeEnabled.default(false),
    transferFeeUnitRounding: transferFeeFields.transferFeeUnitRounding.default('proportional'),
    transferFeePayer: transferFeeFields.transferFeePayer.default('source'),
  })
  .strict()
  .superRefine(refineTransferFee);
export type InstrumentCreateInput = z.input<typeof instrumentCreateSchema>;
export type InstrumentCreate = z.output<typeof instrumentCreateSchema>;

/** Patch: an omitted field stays as stored. `walletId` relinks the instrument (its records keep their own wallet). */
export const instrumentUpdateSchema = z
  .object({
    walletId: entityId.optional(),
    kind: choice(INSTRUMENT_KINDS).optional(),
    name: requiredText(60).optional(),
    provider: optionalText(60).optional(),
    // Wrapped again so an omitted field stays undefined (kept), while '' or null clears it.
    lastFour: lastFour.optional(),
    status: choice(MASTER_STATUSES).optional(),
    notes: optionalText().optional(),
    ...transferFeePatchFields,
  })
  .strict();
export type InstrumentUpdateInput = z.input<typeof instrumentUpdateSchema>;
export type InstrumentUpdate = z.output<typeof instrumentUpdateSchema>;

export const instrumentListQuerySchema = z.object({
  walletId: z.coerce.number().int().positive().optional(),
  status: z.enum(['active', 'inactive', 'archived', 'all']).default('all'),
});
export type InstrumentListQuery = z.output<typeof instrumentListQuerySchema>;

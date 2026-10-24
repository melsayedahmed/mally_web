/**
 * Natural-language financial actions of the AI assistant: the allowlisted
 * operations, their risk level, and the API types of a pending action.
 *
 * The model only proposes an operation by name with the words the user said
 * (amounts, dates, wallet / category names). The server validates every
 * field, resolves every name inside the signed-in user's own records, shows
 * a preview, and executes through the app's existing services — never the
 * model. Nothing here carries an id chosen by the model.
 */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import { t } from '../i18n';

/** Operations the assistant may prepare (each maps to one existing service). */
export const AI_ACTION_TOOLS = [
  'record_expense',
  'record_income',
  'transfer_money',
  'record_debt',
  'record_loan',
  'record_debt_repayment',
  'record_loan_repayment',
  'record_card_purchase',
  'record_card_repayment',
] as const;
export type AiActionTool = (typeof AI_ACTION_TOOLS)[number];

/** Read-only questions the assistant may look up (aggregates only). */
export const AI_QUERY_TOOLS = ['get_wallet_balances', 'get_spending', 'get_budget_status', 'get_debts_and_loans', 'get_upcoming_obligations'] as const;
export type AiQueryTool = (typeof AI_QUERY_TOOLS)[number];

export const AI_ACTION_LABELS: Record<AiActionTool, string> = {
  record_expense: t('تسجيل مصروف'),
  record_income: t('تسجيل دخل'),
  transfer_money: t('تحويل بين المحافظ'),
  record_debt: t('تسجيل دين عليك'),
  record_loan: t('تسجيل سلفة لشخص'),
  record_debt_repayment: t('سداد دين'),
  record_loan_repayment: t('استلام سداد سلفة'),
  record_card_purchase: t('شراء ببطاقة ائتمان'),
  record_card_repayment: t('سداد بطاقة ائتمان'),
};

/**
 * Low-risk operations: the only ones that may run without a confirmation,
 * and only when the user turned on direct execution, the command was
 * complete and every name matched exactly. Everything else — transfers,
 * debts, loans and repayments — always asks first.
 */
export const AI_LOW_RISK_TOOLS: readonly AiActionTool[] = ['record_expense', 'record_income', 'record_card_purchase'];

export const AI_ACTION_STATUSES = ['pending', 'executed', 'cancelled', 'failed', 'expired'] as const;
export type AiActionStatus = (typeof AI_ACTION_STATUSES)[number];

/** Minutes a prepared action can be confirmed. */
export const AI_ACTION_TTL_MINUTES = 30;

export interface AiPreviewRow {
  label: string;
  value: string;
  /** The value is an amount of money. */
  money?: boolean;
}

export interface AiPreviewImpact {
  /** What changes: a wallet balance, a card's outstanding, a debt's remaining. */
  label: string;
  before: string;
  after: string;
}

/** What the operation will do, worked out by the server from the user's own records. */
export interface AiActionPreview {
  tool: AiActionTool;
  title: string;
  amount: string;
  date: IsoDate;
  rows: AiPreviewRow[];
  /** The fee this operation charges (from the wallet's saved rule), null when none. */
  fee: string | null;
  /** Total leaving the paying wallet (amount + fee), null when the same as the amount. */
  total: string | null;
  impacts: AiPreviewImpact[];
  warnings: string[];
  risk: 'low' | 'high';
}

export interface AiAction {
  id: number;
  tool: AiActionTool;
  status: AiActionStatus;
  preview: AiActionPreview;
  /** Executed without a confirmation (direct execution setting). */
  auto: boolean;
  /** Set once the operation committed: the record created and the server's own summary. */
  result: { recordId: number; message: string } | null;
  error: string | null;
  createdAt: string;
  expiresAt: string;
}

/** Extra content of an assistant message. */
export type AiMessageMeta =
  | { type: 'clarify'; field: string; label: string; options: string[] }
  | { type: 'action'; action: AiAction };

export const aiSettingsSchema = z
  .object({
    /** Run complete, low-risk commands (expense, income, card purchase) without a confirmation. */
    directExecution: z.boolean({ error: t('قيمة غير صالحة') }),
  })
  .strict();
export type AiSettingsInput = z.infer<typeof aiSettingsSchema>;

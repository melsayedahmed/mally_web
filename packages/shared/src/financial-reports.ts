/**
 * Financial reports built on the expense classification (what each expense
 * is, from the records it is linked to) and on wallet_movements. They sit
 * beside the existing reports, which keep their own totals unchanged.
 *
 * Labels are Arabic sources, translated where they are shown (t()).
 */
import type { MoneyString } from './money';

export const FINANCIAL_EXPENSE_KINDS = [
  'consumption',
  'installment_purchase',
  'installment_interest',
  'installment_fees',
  'debt_cost',
  'transfer_fee',
  'expense_fee',
  'association_contribution',
  'unknown',
] as const;
export type FinancialExpenseKind = (typeof FINANCIAL_EXPENSE_KINDS)[number];

export const CASH_FLOW_SECTIONS = ['operating', 'investing', 'financing', 'unclassified'] as const;
export type CashFlowSection = (typeof CASH_FLOW_SECTIONS)[number];

/** Each cash-wallet movement lands on exactly one line. */
export const CASH_FLOW_LINES = [
  // operating
  'income',
  'consumption',
  'fees',
  // investing
  'gold_purchase',
  'gold_sale',
  'certificate_purchase',
  'certificate_redemption',
  'investment_funding',
  'investment_return',
  'cloud_funding',
  'cloud_return',
  'asset_payment',
  // financing
  'debt_received',
  'debt_principal_repayment',
  'debt_costs',
  'loan_given',
  'loan_repayment_received',
  'card_repayment',
  'card_cash_advance',
  'association_contribution',
  'association_payout',
  // unclassified
  'unclassified_expense',
  'consolidation_adjustment',
] as const;
export type CashFlowLine = (typeof CASH_FLOW_LINES)[number];

export const CASH_FLOW_LINE_SECTION: Readonly<Record<CashFlowLine, CashFlowSection>> = {
  income: 'operating',
  consumption: 'operating',
  fees: 'operating',
  gold_purchase: 'investing',
  gold_sale: 'investing',
  certificate_purchase: 'investing',
  certificate_redemption: 'investing',
  investment_funding: 'investing',
  investment_return: 'investing',
  cloud_funding: 'investing',
  cloud_return: 'investing',
  asset_payment: 'investing',
  debt_received: 'financing',
  debt_principal_repayment: 'financing',
  debt_costs: 'financing',
  loan_given: 'financing',
  loan_repayment_received: 'financing',
  card_repayment: 'financing',
  card_cash_advance: 'financing',
  association_contribution: 'financing',
  association_payout: 'financing',
  unclassified_expense: 'unclassified',
  consolidation_adjustment: 'unclassified',
};

export const FINANCING_COST_KINDS = ['debt_interest', 'debt_fees', 'installment_interest', 'installment_fees', 'transfer_fees', 'expense_fees', 'gold_sale_fees'] as const;
export type FinancingCostKind = (typeof FINANCING_COST_KINDS)[number];

export interface AmountCount {
  amount: MoneyString;
  count: number;
}

export interface FinancialReports {
  range: { start: string; end: string };
  /** Real spending: consumption and installment purchases (by category); everything financial is left out. */
  consumption: {
    consumption: MoneyString;
    installmentPrincipal: MoneyString;
    total: MoneyString;
    byCategory: { categoryId: number; name: string; consumption: MoneyString; installmentPrincipal: MoneyString; total: MoneyString }[];
    /** Expense records left out of consumption, per kind. */
    excluded: { kind: FinancialExpenseKind; amount: MoneyString; count: number }[];
  };
  /** Every expense record on its own date, by what it is; totals add up to the raw expense total. */
  accrual: {
    kinds: { kind: FinancialExpenseKind; amount: MoneyString; count: number }[];
    total: MoneyString;
    /** Expense records whose origin can't be shown from their links (never guessed). */
    unknown: AmountCount;
  };
  /** Cash wallets only (a card's ledger is not cash): what moved in and out, by section. */
  cashFlow: {
    lines: { line: CashFlowLine; section: CashFlowSection; inflow: MoneyString; outflow: MoneyString; count: number }[];
    sections: { section: CashFlowSection; inflow: MoneyString; outflow: MoneyString; net: MoneyString }[];
    net: MoneyString;
    /** Transfers between two cash wallets: netted out (counted here only). */
    internalTransfers: AmountCount;
    /** Card-wallet movements (purchases, card fees, installments): not cash; repayments are the cash. */
    cardLedger: AmountCount;
    /** Installments paid with money outside the app: the card's debt fell, no recorded cash source. */
    externalCardPayments: AmountCount;
    /** Every cash-wallet movement's net (wallet_movements) vs the report's net: must match. */
    reconciliation: { walletMovementsNet: MoneyString; reportNet: MoneyString; difference: MoneyString };
  };
  savingsRate: {
    /** Income records (income_transactions), association collections recorded as income included; borrowed and repaid money are not income. */
    income: MoneyString;
    /** As today's reports: every expense record. */
    currentExpenses: MoneyString;
    currentPercent: string | null;
    /** Income records except association collections (the contributions coming back). */
    correctedIncome: MoneyString;
    /** Every expense record except association contributions (saving, returned by the payout). */
    correctedExpenses: MoneyString;
    correctedPercent: string | null;
    /** True when some expense records are unknown: the corrected rate may still be off. */
    incomplete: boolean;
  };
  financingCosts: {
    kinds: { kind: FinancingCostKind; amount: MoneyString; count: number }[];
    total: MoneyString;
  };
  /** The headline figures of the period before (previous month, or previous year), for comparison. */
  previous: FinancialHeadline | null;
  headline: FinancialHeadline;
}

/** The six figures the page leads with, each from the sections above. */
export interface FinancialHeadline {
  /** Income records. */
  income: MoneyString;
  /** Consumption + installment principal. */
  consumption: MoneyString;
  /** Cash out on obligations: debt principal and costs, card repayments, association contributions. */
  obligations: MoneyString;
  /** Investing section's net (in − out). */
  investingNet: MoneyString;
  /** Net cash flow of the cash wallets. */
  cashNet: MoneyString;
  correctedSavingsPercent: string | null;
}

export const OBLIGATION_LINES = ['debt_principal_repayment', 'debt_costs', 'card_repayment', 'association_contribution'] as const;

/** Arabic sources of the labels (t() translates them where shown). */
export const FINANCIAL_EXPENSE_KIND_LABELS: Readonly<Record<FinancialExpenseKind, string>> = {
  consumption: 'استهلاك',
  installment_purchase: 'أصل مشتريات التقسيط',
  installment_interest: 'فوائد التقسيط',
  installment_fees: 'مصاريف التقسيط',
  debt_cost: 'فوائد ورسوم الديون',
  transfer_fee: 'رسوم التحويل',
  expense_fee: 'رسوم أخرى على المصروفات',
  association_contribution: 'أقساط الجمعيات',
  unknown: 'غير مصنّف',
};

export const CASH_FLOW_SECTION_LABELS: Readonly<Record<CashFlowSection, string>> = {
  operating: 'التشغيل',
  investing: 'الاستثمار',
  financing: 'التمويل',
  unclassified: 'غير مصنّف',
};

export const CASH_FLOW_LINE_LABELS: Readonly<Record<CashFlowLine, string>> = {
  income: 'الدخل',
  consumption: 'مدفوعات الاستهلاك',
  fees: 'رسوم مدفوعة',
  gold_purchase: 'شراء ذهب وفضة',
  gold_sale: 'بيع ذهب وفضة',
  certificate_purchase: 'شراء شهادات',
  certificate_redemption: 'استرداد شهادات',
  investment_funding: 'تمويل محافظ الأسهم',
  investment_return: 'سحب من محافظ الأسهم',
  cloud_funding: 'تمويل السحابات',
  cloud_return: 'سحب من السحابات',
  asset_payment: 'أقساط الأصول والعقارات',
  debt_received: 'ديون مستلمة',
  debt_principal_repayment: 'سداد أصل الديون',
  debt_costs: 'فوائد ورسوم الديون',
  loan_given: 'سلف مقدّمة',
  loan_repayment_received: 'سلف مستردة',
  card_repayment: 'سداد البطاقات',
  card_cash_advance: 'سحب نقدي من البطاقات',
  association_contribution: 'أقساط الجمعيات',
  association_payout: 'استلام الجمعيات',
  unclassified_expense: 'مصروفات غير مصنّفة',
  consolidation_adjustment: 'تسوية دمج حسابات',
};

export const FINANCING_COST_LABELS: Readonly<Record<FinancingCostKind, string>> = {
  debt_interest: 'فوائد الديون',
  debt_fees: 'رسوم الديون',
  installment_interest: 'فوائد تقسيط البطاقات',
  installment_fees: 'مصاريف تقسيط البطاقات',
  transfer_fees: 'رسوم التحويل',
  expense_fees: 'رسوم المحافظ على المصروفات',
  gold_sale_fees: 'مصاريف بيع الذهب والفضة',
};

/**
 * API-facing entity shapes (camelCase). Money is always a decimal string with
 * two fraction digits; dates are ISO "YYYY-MM-DD"; timestamps are ISO-8601.
 */
import type { IsoDate } from '../dates';
import type { AppLanguage } from '../currency/catalog';
import type { DebtType, LoanFrequency, LoanInstallmentStatus, LoanInterestMethod } from '../engine/installment-loan';
import type { LoanTermsData } from '../validation/schemas';
import type { InstrumentKind } from '../payment-instruments';
import type {
  AssociationFrequency,
  AssociationStatus,
  CategoryKind,
  CertificateRateType,
  CertificateReceiptMethod,
  CertificateReturnStatus,
  CertificateStatus,
  GoldKarat,
  Metal,
  MetalPurity,
  GoldTransactionType,
  IncomeSourceType,
  MasterStatus,
  PayoutFrequency,
  SettlementStatus,
  TransferFeePayer,
  WalletType,
} from '../enums';
import type { MoneyString } from '../money';
import type { TagRef } from '../transaction-tags';
import type { WalletBalanceBreakdown, WalletMovementKind } from '../engine/wallet';
import type {
  AssociationAction,
  AssociationCurrentPeriod,
  AssociationTimelineItem,
  CollectionTurn,
  InstallmentPaymentState,
  NextInstallment,
} from '../engine/association';
import type { WalletStatement } from '../engine/statement';
import type { GoldCalculatorRow, GoldPortfolioSummary, GoldPurchaseAnalysis, GoldValueSource, GramsString } from '../engine/gold';
import type { GoldPiecePosition, GoldRealizedSummary, GoldReportFilters, GoldReportPeriod, GoldReportRow, GoldReportTotals, GoldSaleOutcome } from '../engine/gold-sales';
import type { CertificateFigures, CertificatesSummary } from '../engine/certificate';
import type { TransferFeeRule, WalletTransferFeeFields } from '../engine/transfer-fee';
import type { NumberingSystem } from '../money';
import type { ConversionRateSide, ConversionSide, RateString } from '../currency/fx';

export type Timestamp = string;

export interface Auditable {
  id: number;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface Settings {
  /** The account's ledger currency (ISO 4217). */
  currencyCode: string;
  language: AppLanguage;
  /** Why the currency can't change now (GET /api/settings): amounts are recorded, or stock-market portfolios exist. */
  currencyLock?: 'records' | 'stocks' | null;
  locale: string;
  timezone: string;
  numberingSystem: NumberingSystem;
  /** Typical salary day of month, used by payday planning. */
  paydayDay: number | null;
  updatedAt: Timestamp;
}

/** Master-data list rows carry how many financial records reference them. */
export interface UsageInfo {
  /** Financial transactions referencing this item. > 0 means it can be archived but never hard-deleted. */
  usageCount: number;
}

export interface ExpenseCategory extends Auditable {
  name: string;
  kind: CategoryKind;
  color: string;
  icon: string | null;
  /** Default monthly budget; null = no budget. */
  monthlyBudget: MoneyString | null;
  status: MasterStatus;
  isSystem: boolean;
  sortOrder: number;
}

/** A wallet, with its own transfer-fee settings (disabled unless set). */
export interface Wallet extends Auditable, WalletTransferFeeFields {
  name: string;
  type: WalletType;
  openingBalance: MoneyString;
  openingDate: IsoDate;
  color: string;
  status: MasterStatus;
  notes: string | null;
  /** A savings wallet (counts toward savings challenges). */
  isSavings: boolean;
  /** The currency every amount of the wallet is in (ISO 4217). Fixed once the wallet has a record. */
  currency: string;
  /**
   * A credit card's ledger: true only when a credit card record is linked to this wallet. The wallet type
   * alone never decides it — a wallet of type "card" without a linked credit card is an ordinary wallet.
   */
  isCreditCard?: boolean;
}

export interface WalletWithBalance extends Wallet {
  balance: WalletBalanceBreakdown;
}

export interface IncomeSource extends Auditable {
  name: string;
  type: IncomeSourceType;
  expectedMonthlyAmount: MoneyString | null;
  status: MasterStatus;
  isSystem: boolean;
  notes: string | null;
}

/** A subcategory of an expense category (optional level: an expense may stay in the category alone). */
export interface ExpenseSubcategory {
  id: number;
  categoryId: number;
  name: string;
  /** Its own monthly budget (within the category's); null = none. */
  monthlyBudget: MoneyString | null;
  sortOrder: number;
  /** Expenses recorded in it. */
  usageCount: number;
}

export type ExpenseCategoryListItem = ExpenseCategory & UsageInfo & {
  /** Its subcategories, in order (empty when none; absent from older responses). */
  subcategories?: ExpenseSubcategory[];
};
export type WalletListItem = WalletWithBalance & UsageInfo;
export type IncomeSourceListItem = IncomeSource & UsageInfo;

export interface StatusCount {
  domain: 'loan' | 'debt' | 'association' | 'category' | 'wallet' | 'incomeSource';
  status: string;
  count: number;
}

export interface IncomeTransaction extends Auditable {
  date: IsoDate;
  amount: MoneyString;
  walletId: number;
  incomeSourceId: number;
  description: string | null;
  notes: string | null;
  /** The payment instrument it was received with (P1·S5), of its wallet when made; null = none (every older record). */
  instrumentId: number | null;
}

/** Income row as listed/viewed, with display names resolved at read time (never stored). */
export interface IncomeListItem extends IncomeTransaction {
  walletName: string;
  walletColor: string;
  /** The wallet's currency: `amount` is in it. */
  currency: string;
  incomeSourceName: string;
  /** The instrument's name and kind (null without one). */
  instrumentName: string | null;
  instrumentKind: InstrumentKind | null;
  /** The account's tags on this record (organising only; never part of any total). */
  tags: TagRef[];
  /** Set when the income was generated by another module and must be managed there. */
  linkedTo: 'certificate' | 'freelance' | 'association' | null;
}

/** Expense row as listed/viewed, with display names resolved at read time (never stored). */
export interface ExpenseListItem extends ExpenseTransaction {
  walletName: string;
  walletColor: string;
  /** The wallet's currency: `amount` (and the fee) are in it. */
  currency: string;
  categoryName: string;
  categoryColor: string;
  /** The subcategory's name (null without one). */
  subcategoryName: string | null;
  /** The instrument's name and kind (null without one). */
  instrumentName: string | null;
  instrumentKind: InstrumentKind | null;
  /** The account's tags on this record (organising only; never part of any total). */
  tags: TagRef[];
  linkedTo: 'association' | 'transfer' | 'expense_fee' | 'installment_plan' | 'debt' | 'asset' | null;
  /** The fee row of this expense (null when no fee was charged). */
  feeExpenseId: number | null;
  /** On a fee row: the amount of the expense it belongs to. */
  parentAmount: MoneyString | null;
  /**
   * A transfer fee row: the transfer it belongs to. `amount` stays the fee —
   * the only part that is spending (budgets, reports and totals count it
   * once); the principal is still the user's money, in the other wallet.
   */
  transferAmount: MoneyString | null;
  transferFeePayer: TransferFeePayer | null;
  /** Total that left the paying wallet for the operation: transfer + fee (source pays), else null. */
  outgoingTotal: MoneyString | null;
}

/** An amount with its currency: totals are kept per currency, never added across currencies. */
export interface CurrencyAmount {
  currency: string;
  amount: MoneyString;
  count: number;
}

export interface TransactionPage<T> {
  items: T[];
  /** Number of rows matching the filters. */
  total: number;
  /** Sum of `amount` over the matching rows (all pages) in the account's currency. */
  totalAmount: MoneyString;
  /** The sum per currency (the account's first), over every row matching the filters. */
  totals: CurrencyAmount[];
  page: number;
  pageSize: number;
}

export interface TransferListItem extends WalletTransfer {
  fromWalletName: string;
  toWalletName: string;
  /** The wallets' currencies: `amount` is in the source's, `toAmount` (when set) in the destination's. */
  fromCurrency: string;
  toCurrency: string;
  fromInstrumentName: string | null;
  toInstrumentName: string | null;
  /** The expense recording the fee (null when no fee was charged). */
  feeExpenseId: number | null;
}

/** Loan given or debt received, as listed: amounts settled/remaining are derived from repayments. */
export interface SettlementListItem extends Auditable {
  date: IsoDate;
  /** Borrower (loans) or lender (debts). */
  personName: string;
  /** False when recorded only (the money moved before): no wallet and no wallet transaction for the principal. */
  affectsWallet: boolean;
  walletId: number | null;
  walletName: string | null;
  principal: MoneyString;
  settled: MoneyString;
  remaining: MoneyString;
  settledPercent: string;
  status: SettlementStatus;
  dueDate: IsoDate | null;
  isOverdue: boolean;
  repaymentsCount: number;
  lastRepaymentDate: IsoDate | null;
  notes: string | null;
  /** Debts only: دين عادي (simple — every debt recorded before loans existed) or قرض بالتقسيط. */
  debtType?: DebtType;
  /** Debts only: the wallet installments are usually paid from. */
  repaymentWalletId?: number | null;
  /** Installment loans only: the schedule's position (principal / settled / remaining above stay the principal). */
  loan?: LoanPosition | null;
}

/** An installment loan's position on today's date. */
export interface LoanPosition {
  frequency: LoanFrequency;
  interestMethod: LoanInterestMethod;
  count: number;
  paidCount: number;
  totalInterest: MoneyString;
  totalFees: MoneyString;
  /** Principal + interest + fees of the whole schedule. */
  contractTotal: MoneyString;
  /** Everything paid (principal + interest + fees). */
  paidTotal: MoneyString;
  interestPaid: MoneyString;
  feesPaid: MoneyString;
  /** What is still owed on the schedule (principal + interest + fees). */
  contractRemaining: MoneyString;
  nextInstallment: { number: number; dueDate: IsoDate; amount: MoneyString; remaining: MoneyString } | null;
  overdueCount: number;
  overdueAmount: MoneyString;
}

export interface LoanInstallmentItem {
  id: number;
  number: number;
  dueDate: IsoDate;
  principal: MoneyString;
  interest: MoneyString;
  fees: MoneyString;
  amount: MoneyString;
  paid: MoneyString;
  remaining: MoneyString;
  principalPaid: MoneyString;
  interestPaid: MoneyString;
  feesPaid: MoneyString;
  status: LoanInstallmentStatus;
  /** Nothing paid yet: its date, interest and fees may still be edited. */
  editable: boolean;
}

export interface SettlementPage {
  items: SettlementListItem[];
  total: number;
  totalPrincipal: MoneyString;
  totalRemaining: MoneyString;
  page: number;
  pageSize: number;
}

export interface RepaymentItem extends Auditable {
  date: IsoDate;
  /** The principal it repaid (all of it for a simple debt, a loan given or a payment before loans existed). */
  amount: MoneyString;
  /** Debts: empty for a payment recorded without wallet impact. */
  walletId: number | null;
  walletName: string | null;
  notes: string | null;
  /**
   * Debts: how the payment touched a wallet — 'wallet' (its transaction follows the payment), 'none' (recorded
   * without wallet impact), 'kept' (corrected without changing its wallet transaction: walletTotal is what the wallet moved).
   */
  walletImpact?: 'wallet' | 'none' | 'kept';
  walletTotal?: MoneyString;
  /** Debts: the interest and fees it paid (an installment loan's; their linked expense), and everything it paid. */
  interestPaid?: MoneyString;
  feesPaid?: MoneyString;
  total?: MoneyString;
  /** Installment loans: the installments it paid (in part or whole). */
  installmentNumbers?: number[];
}

export interface SettlementDetail extends SettlementListItem {
  repayments: RepaymentItem[];
  /** Installment loans: the contract's terms as entered, and the schedule. */
  loanTerms?: LoanTermsData | null;
  installments?: LoanInstallmentItem[];
}

export interface SettlementOverview {
  /** SUM(remaining) of open records — across all time, as of today. */
  outstanding: MoneyString;
  openCount: number;
  overdueCount: number;
  settledCount: number;
  /** Flows inside the selected month. */
  period: {
    label: string;
    /** Principal given (loans) / received (debts) in the month. */
    principal: MoneyString;
    principalCount: number;
    /** Repayments received (loans) / made (debts) in the month. */
    repaid: MoneyString;
    repaidCount: number;
  };
  /** Debts: installment loans together (none → zeros). */
  loans?: {
    count: number;
    /** Simple debts' remaining + installment loans' remaining schedule (with interest and fees). */
    contractRemaining: MoneyString;
    /** Interest and fees still owed on the schedules. */
    costsRemaining: MoneyString;
    upcomingCount: number;
    /** Still owed on installments due in the next 30 days (today included). */
    upcomingAmount: MoneyString;
    overdueCount: number;
    overdueAmount: MoneyString;
    /** Interest and fees paid in the selected month. */
    periodCosts: MoneyString;
  };
}

export interface ExpenseTransaction extends Auditable {
  date: IsoDate;
  amount: MoneyString;
  walletId: number;
  categoryId: number;
  /** Its subcategory (of categoryId), or null: the expense is in the category alone. */
  subcategoryId: number | null;
  description: string | null;
  notes: string | null;
  /** Whether the wallet's fee was applied to this expense ("تطبيق رسوم العملية"). */
  applyFee: boolean;
  /** The fee charged with this expense ("0.00" when none), kept as recorded; booked as its own linked expense. */
  feeAmount: MoneyString;
  /** The wallet's fee rule when the fee was worked out (null when none). */
  feeRule: TransferFeeRule | null;
  /** On a fee row: the expense this fee belongs to. */
  feeForExpenseId: number | null;
  /** The payment instrument it was paid with (P1·S5), of its wallet when made; null = none (every older record). */
  instrumentId: number | null;
  /**
   * Paid in another currency (0142, «الشراء كان بعملة تانية»): what was paid, its currency and the bank's rate
   * (1 BASE = rate QUOTE, ratePair's pair). `amount` is its conversion into the wallet's currency. All null: paid
   * in the wallet's own currency (every older record).
   */
  originalAmount: MoneyString | null;
  originalCurrency: string | null;
  originalRate: string | null;
  /** Client key that makes a retried create return the same expense. */
  requestId: string | null;
}

export interface WalletTransfer extends Auditable {
  date: IsoDate;
  /** Moves from the source to the destination; the fee is a separate expense. */
  amount: MoneyString;
  fromWalletId: number;
  toWalletId: number;
  notes: string | null;
  /** The instruments used on each side (P1·S5): the source's of the source wallet, the destination's of the destination; null = none. */
  fromInstrumentId: number | null;
  toInstrumentId: number | null;
  /** Made by merging a wallet into an account (P1·S8): changed or removed only by undoing the merge. */
  consolidationId?: number | null;
  /** The fee actually charged ("0.00" when none), kept as recorded. */
  feeAmount: MoneyString;
  /** Which wallet paid the fee (null when none). */
  feePayer: TransferFeePayer | null;
  /** Whether this operation applied the wallet's fee ("تطبيق رسوم التحويل"); false = made without it. */
  applyFee: boolean;
  /** The source wallet's fee rule when the fee was worked out (null when none). */
  feeRule: TransferFeeRule | null;
  /** Client key that makes a retried create return the same transfer. */
  requestId: string | null;
  /**
   * A conversion (the wallets' currencies differ): what reached the
   * destination, in its currency, and the rate applied — 1 rateBase =
   * exchangeRate rateQuote — with the saved entry and side it came from. All
   * null for a transfer within one currency (the destination receives
   * `amount`). The fee of a conversion is in the paying wallet's currency
   * (feePayer): the one entered for it (the source's), or the conversion fee
   * of the settings wallet (feeRule, as it was when applied).
   */
  toAmount: MoneyString | null;
  exchangeRate: RateString | null;
  rateBase: string | null;
  rateQuote: string | null;
  rateSide: ConversionRateSide | null;
  exchangeRateId: number | null;
  /** The wallet (one of the two) whose own conversion settings gave the rate; null otherwise. */
  rateWalletId: number | null;
}

export interface Loan extends Auditable {
  date: IsoDate;
  borrowerName: string;
  walletId: number;
  principal: MoneyString;
  dueDate: IsoDate | null;
  status: SettlementStatus;
  notes: string | null;
}

export interface LoanRepayment extends Auditable {
  loanId: number;
  date: IsoDate;
  amount: MoneyString;
  walletId: number;
  notes: string | null;
}

export interface Debt extends Auditable {
  date: IsoDate;
  lenderName: string;
  walletId: number;
  principal: MoneyString;
  dueDate: IsoDate | null;
  status: SettlementStatus;
  notes: string | null;
}

export interface DebtRepayment extends Auditable {
  debtId: number;
  date: IsoDate;
  amount: MoneyString;
  walletId: number;
  notes: string | null;
}

export interface Association extends Auditable {
  name: string;
  organizerName: string | null;
  /** monthly / semimonthly (twice a month) / biweekly / weekly: one installment per period. */
  frequency: AssociationFrequency;
  /** Twice a month: the two fixed payment days of every month (e.g. 1 and 15); null for other frequencies. */
  monthDay1: number | null;
  monthDay2: number | null;
  /** Number of periods (one installment each). */
  installmentsCount: number;
  /** «عدد الأفراد»: 0.5, 1, 1.5, 2 … */
  shares: string;
  /**
   * How many of the turns are half turns («نص فرد»: half the installment, half the pot), e.g. 1 share as two half
   * turns = 2. null = the default split (one whole turn per whole share, one half turn for a half share).
   */
  halfTurns: number | null;
  /** Contribution per share per period. */
  shareAmount: MoneyString;
  /** What the member pays each period = shares × shareAmount. */
  installmentAmount: MoneyString;
  startDate: IsoDate;
  /** Period of the first collection turn (older clients); every turn is in `turns`. */
  myTurnNumber: number | null;
  /** Installments already paid before tracking started (no expense recorded for them). */
  priorPaidCount: number;
  defaultWalletId: number | null;
  status: AssociationStatus;
  notes: string | null;
}

/** Association with every derived figure (see engine/association.ts). */
export interface AssociationListItem extends Association {
  /** Installments fully paid: priorPaidCount + installments whose recorded payments reach the installment amount. */
  currentInstallment: number;
  /** Payments recorded in the app (each one an expense; an installment may take several). */
  recordedPaymentsCount: number;
  /** Installments with at least one recorded payment (fully or partially paid). */
  recordedInstallmentsCount: number;
  /** Paid so far towards the next installment (partial payments); "0.00" when none. */
  openInstallmentPaid: MoneyString;
  totalAmount: MoneyString;
  paidAmount: MoneyString;
  remainingAmount: MoneyString;
  remainingInstallments: number;
  progressPercent: string;
  /** Due date of the last installment (start of the last period). */
  endDate: IsoDate;
  /** Today's period (application timezone). */
  currentPeriod: AssociationCurrentPeriod;
  /** What the member collects over all their turns = installment × periods (= shares × pool). */
  collectionAmount: MoneyString;
  /** Shares in the whole association: one per period (one collection slot each). */
  totalShares: number;
  /** The pot collected in one slot = total shares × contribution per share. */
  poolPerPeriod: MoneyString;
  /** What ONE whole-share turn collects (= poolPerPeriod); a half share collects half. */
  turnAmount: MoneyString;
  /** How many turns the shares give (2 shares → 2; 1.5 → 2, the second a half turn; 1 share as two half turns → 2). */
  turnsRequired: number;
  /** The member's collection turns, one per share, each with its amount and state. */
  turns: CollectionTurn[];
  /** The main button now: collect on the member's turn, otherwise pay the next installment. */
  action: AssociationAction;
  /** The next installment to pay, with what was already paid towards it. */
  nextInstallment: NextInstallment | null;
  /** Installments due by today that are not paid yet. */
  installmentsBehind: number;
  payoutDate: IsoDate | null;
  /** Σ payouts collected (استلام الجمعية) — each booked as income since migration 0093. */
  receivedAmount: MoneyString;
  /** Total contributions − received: what can still be collected. */
  remainingToReceive: MoneyString;
  defaultWalletName: string | null;
}

export interface AssociationPaymentItem extends AssociationPayment {
  walletName: string;
  /** Whether the paying wallet's fee was applied, and the fee charged on top of `amount` (a separate «رسوم التحويل» expense; 0 when none or reversed). */
  applyFee: boolean;
  feeAmount: MoneyString;
  /** The payment method it was paid with (InstaPay, a card…; on its expense), whose own fee applies when it has one. */
  instrumentId: number | null;
  instrumentName: string | null;
  dueDate: IsoDate;
  /** Whole installment in one payment, or part of it. */
  kind: 'full' | 'partial';
  /** Whether this payment can be reversed now, and why not when it can't. */
  canReverse: boolean;
  reverseBlockedReason: string | null;
}

/** One recorded installment with every payment made towards it (one, or several partial payments). */
export interface AssociationInstallmentItem extends InstallmentPaymentState {
  installmentNumber: number;
  dueDate: IsoDate;
  payments: AssociationPaymentItem[];
}

export interface AssociationDetail extends AssociationListItem {
  /** Every recorded payment, oldest first — reversed ones included (marked) for the history. */
  payments: AssociationPaymentItem[];
  /** The same payments grouped by installment (the open, partially paid installment included); amounts and status count active payments only. */
  installments: AssociationInstallmentItem[];
  payouts: AssociationPayoutItem[];
  /** Every period with its dates, paid state, the member's turn and today's period. */
  timeline: AssociationTimelineItem[];
}

/** Collecting the pot (or part of it): income of the amount received, into a wallet. */
export interface AssociationPayout extends Auditable {
  associationId: number;
  /** The collection turn this payout collected (null: recorded before turns existed, or a free amount). */
  turnId: number | null;
  date: IsoDate;
  amount: MoneyString;
  walletId: number;
  notes: string | null;
  /** The income record this collection was booked as (null: recorded before collections were income — not income). */
  incomeTransactionId: number | null;
  /** The client's idempotency key (a retried collection returns this one). */
  requestId: string | null;
}

export interface AssociationPayoutItem extends AssociationPayout {
  walletName: string;
}

export interface AssociationPayment extends Auditable {
  associationId: number;
  installmentNumber: number;
  date: IsoDate;
  amount: MoneyString;
  walletId: number;
  /** The expense this payment created (null once reversed — see reversedExpenseId). */
  expenseTransactionId: number | null;
  notes: string | null;
  /** When the payment was reversed (null: active). A reversed payment stays in the history and counts nowhere. */
  reversedAt: string | null;
  reversalReason: string | null;
  /** The expense the payment had created, removed from the ledger by the reversal. */
  reversedExpenseId: number | null;
}

export interface Budget extends Auditable {
  year: number;
  month: number;
  categoryId: number;
  amount: MoneyString;
  notes: string | null;
}

export interface IncomePlan extends Auditable {
  year: number;
  month: number;
  incomeSourceId: number;
  expectedAmount: MoneyString;
  expectedDate: IsoDate | null;
  notes: string | null;
}

export interface PaydayPlan extends Auditable {
  year: number;
  month: number;
  paydayDate: IsoDate;
  expectedIncome: MoneyString;
  notes: string | null;
  items: PaydayPlanItem[];
}

export interface PaydayPlanItem extends Auditable {
  paydayPlanId: number;
  title: string;
  amount: MoneyString;
  categoryId: number | null;
  walletId: number | null;
  sortOrder: number;
}

export interface GoldTransaction extends Auditable {
  date: IsoDate;
  type: GoldTransactionType;
  /** Gold or silver ('gold' for everything recorded before silver existed). */
  metal: Metal;
  /** Gold karat (18–24) or silver fineness (999, 925, …), per the metal. */
  karat: MetalPurity;
  weightGrams: GramsString;
  /** The cash that moved: total paid (buy) or net proceeds after sale fees (sell). */
  purchasePrice: MoneyString;
  /** Market gold price per gram at purchase; null when not recorded. */
  goldPricePerGram: MoneyString | null;
  walletId: number | null;
  description: string | null;
  notes: string | null;
  /** Sell only: the purchase (piece) sold from; null for purchases and for sales recorded before sales named their piece. */
  sourcePurchaseId: number | null;
  /** Sell only: deductions from the sale (0 for purchases). */
  saleFees: MoneyString;
}

/**
 * A gold purchase (a piece) with every derived figure (engine/gold.ts
 * analyzeGoldPurchase) and what its sales left of it (engine/gold-sales.ts).
 * pricePerGram and the commission describe the purchase as made; saleValue,
 * profit and profitPercent describe what is still held (its remaining weight
 * at its remaining cost) — the whole piece while nothing of it was sold, and
 * null once it is sold in full.
 */
export interface GoldTransactionItem extends GoldTransaction, GoldPurchaseAnalysis, GoldPiecePosition {
  walletName: string | null;
  /** Where the sale value comes from: gold's calculator (24K, exact weight) or weight-price list, silver's latest price of its fineness, or none. */
  valueSource: GoldValueSource | null;
}

/** A gold sale with its proceeds, cost (from its piece) and realized profit. */
export interface GoldSaleItem extends GoldSaleOutcome, Auditable {
  date: IsoDate;
  metal: Metal;
  karat: MetalPurity;
  weightGrams: GramsString;
  sourcePurchaseId: number | null;
  /** The piece sold from, as recorded (null when unknown). */
  source: { date: IsoDate; weightGrams: GramsString; purchasePrice: MoneyString; description: string | null } | null;
  walletId: number | null;
  walletName: string | null;
  description: string | null;
  notes: string | null;
}

export interface GoldWeightPriceItem extends Auditable {
  karat: GoldKarat;
  weightGrams: GramsString;
  salePrice: MoneyString;
  label: string | null;
  /** Purchases whose weight matches this price. */
  matchedTransactions: number;
}

export interface GoldOverview {
  /** The metal this overview covers (gold and silver are never mixed in one). */
  metal: Metal;
  /** Every purchase (piece), held or sold. */
  transactions: GoldTransactionItem[];
  /** The gold held now: what remains of each piece (fully sold pieces are left out). */
  summary: GoldPortfolioSummary;
  sales: GoldSaleItem[];
  /** All sales so far (realized; separate from the unrealized profit in summary). */
  realized: GoldRealizedSummary;
  /** Latest recorded market price per karat. */
  latestPrices: GoldPrice[];
}

/** The gold profit and loss report. */
export interface GoldReport {
  filters: GoldReportFilters;
  /** Purchases and sales matching the filters, newest first. */
  rows: GoldReportRow[];
  /** Totals of those rows (purchases, sales, cost of the gold sold, realized profit). */
  totals: GoldReportTotals;
  /** The same totals per day / month / year, oldest first. */
  periods: GoldReportPeriod[];
  /** The gold held now (not filtered): grams, cost, value and unrealized profit, as on the gold page. */
  holdings: Pick<GoldPortfolioSummary, 'totalGrams' | 'totalInvested' | 'estimatedCurrentValue' | 'totalProfit' | 'unvaluedCount' | 'unpricedCost'>;
  /** Every sale so far (not filtered). */
  realizedAllTime: GoldRealizedSummary;
  /** realizedAllTime.realizedProfit + holdings.totalProfit: what has been made, kept apart in its two parts. */
  combinedProfit: MoneyString;
}

/** A calculator row: weight, commission and cash back as stored; buy (R) and sell (S) from today's price (null without one). */
export interface GoldCalculatorRowItem extends GoldCalculatorRow, Auditable {
  buyPrice: string | null;
  sellPrice: string | null;
}

/** The calculator of one karat: L2 / L3 (that karat's latest «سعر الذهب اليوم», null when none is recorded) and its rows. */
export interface GoldCalculatorView {
  /** The karat shown (24 unless asked for another, 0135). */
  karat: GoldKarat;
  prices: { date: IsoDate; buyPricePerGram: MoneyString; sellPricePerGram: MoneyString } | null;
  rows: GoldCalculatorRowItem[];
  /** How many rows each karat has (to show which karats have a calculator). */
  rowCounts: Record<GoldKarat, number>;
}

export interface GoldPrice extends Auditable {
  date: IsoDate;
  metal: Metal;
  /** Gold karat or silver fineness, per the metal. */
  karat: MetalPurity;
  buyPricePerGram: MoneyString;
  sellPricePerGram: MoneyString;
  /** Cashback per gram added when selling (calculator). */
  cashbackPerGram: MoneyString;
  /**
   * Where the price came from when it was fetched automatically (0144: «iSagha», «السعر العالمي», …); null for a
   * price typed by hand before prices became automatic. Absent on databases older than 0144.
   */
  autoSource?: string | null;
}

/** One price update (gold_price_updates; recorded since migration 0058): typed by hand, or fetched automatically since 0144. */
export interface GoldPriceUpdate {
  recordedAt: Timestamp;
  buyPricePerGram: MoneyString;
  sellPricePerGram: MoneyString;
  cashbackPerGram: MoneyString;
  source: 'manual' | 'auto';
  /** The service an automatic price came from (null for a typed one). */
  autoSource?: string | null;
}

/** A karat's price on one day: the day's latest (what the gold module uses), with that day's recorded updates. */
export interface GoldPriceHistoryPoint {
  date: IsoDate;
  buyPricePerGram: MoneyString;
  sellPricePerGram: MoneyString;
  cashbackPerGram: MoneyString;
  /** When the day's price was last saved. */
  savedAt: Timestamp;
  /** The site the day's price came from when it was fetched automatically (0144); null for a typed price. */
  autoSource?: string | null;
  /** Updates recorded for this day, oldest first (empty for prices saved before updates were recorded). */
  updates: GoldPriceUpdate[];
}

/** One karat's (or silver fineness's) recorded market prices, oldest first, per gram in the account's currency. */
export interface GoldPriceHistory {
  metal: Metal;
  karat: MetalPurity;
  currency: string;
  unit: 'gram';
  points: GoldPriceHistoryPoint[];
  /** Days with a recorded price, per karat of this metal (to show which have history). */
  daysByKarat: Partial<Record<MetalPurity, number>>;
}

export interface BankCertificate extends Auditable {
  certificateNumber: string;
  bankName: string | null;
  principal: MoneyString;
  /** Annual rate at issue (year 1 when declining; reference + margin when floating). */
  annualRatePercent: string;
  /** How the rate behaves over the term; fixed for certificates created before it was chosen. */
  rateType: CertificateRateType;
  /** Floating only: the reference rate at issue and the margin added to it. */
  referenceRatePercent: string | null;
  rateMarginPercent: string | null;
  maturityDate: IsoDate;
  durationYears: number;
  /** How often the return is paid (monthly … at maturity); quarterly for certificates created before it was chosen. */
  payoutFrequency: PayoutFrequency;
  /** EDATE(maturityDate, −durationYears × 12) — kept equal by a database check. */
  startDate: IsoDate;
  walletId: number | null;
  /** Where interest payments are received by default ("محفظة استلام العائد"); null = chosen at receipt. */
  returnWalletId: number | null;
  /** Where the principal is received at maturity; null = chosen at redemption. */
  maturityWalletId: number | null;
  redeemedDate: IsoDate | null;
  redemptionWalletId: number | null;
  /** Income recorded at redemption for other maturity proceeds (bonus etc.), if any. */
  maturityIncomeTransactionId: number | null;
  notes: string | null;
}

export interface CertificateListItem extends BankCertificate, CertificateFigures {
  issueDate: IsoDate;
  daysRemaining: number;
  status: CertificateStatus;
  walletName: string | null;
  redemptionWalletName: string | null;
  returnWalletName: string | null;
  maturityWalletName: string | null;
  /** Amount of the other maturity proceeds, if recorded. */
  maturityIncomeAmount: MoneyString | null;
  returnsCount: number;
  receivedCount: number;
  /** Σ actual amounts received so far. */
  receivedTotal: MoneyString;
  /** Returns not yet received that are still owed (certificateReturnOutstanding): their count and Σ expected amounts. */
  outstandingCount: number;
  outstandingTotal: MoneyString;
  /** The earliest return still owed. */
  nextReturn: { sequence: number; dueDate: IsoDate; expectedAmount: MoneyString } | null;
  /** Rate changes after issue, by date (preset years of a declining certificate, or recorded changes). */
  rateChanges: CertificateRateChange[];
}

export interface CertificateRateChange {
  id: number;
  certificateId: number;
  effectiveDate: IsoDate;
  /** Annual rate applied from effectiveDate. */
  ratePercent: string;
  /** Floating only: the reference rate the change came from. */
  referenceRatePercent: string | null;
  notes: string | null;
  createdAt: Timestamp;
}

export interface CertificateReturn extends Auditable {
  certificateId: number;
  sequence: number;
  dueDate: IsoDate;
  /** Expected return. */
  amount: MoneyString;
  actualAmount: MoneyString | null;
  status: CertificateReturnStatus;
  receivedDate: IsoDate | null;
  incomeTransactionId: number | null;
  /** How it was received: 'wallet' (its income), 'no_wallet' (no wallet, no income); null while expected. Older receipts are 'wallet'. */
  receiptMethod: CertificateReceiptMethod | null;
  /** Planned destination of a return not yet received (the received wallet is the income's). */
  destinationWalletId: number | null;
  notes: string | null;
}

export interface CertificateReturnItem extends CertificateReturn {
  /** Actual − expected; null until received. */
  difference: MoneyString | null;
  /** Wallet the return was received in (from its income). */
  walletName: string | null;
  destinationWalletName: string | null;
}

export interface CertificateDetail extends CertificateListItem {
  returns: CertificateReturnItem[];
}

export interface UpcomingCertificateReturn {
  certificateId: number;
  certificateNumber: string;
  returnId: number;
  sequence: number;
  dueDate: IsoDate;
  expectedAmount: MoneyString;
  /** Planned destination wallet (null = chosen at receipt). */
  destinationWalletId: number | null;
  destinationWalletName: string | null;
  /** Due date already passed without being received. */
  overdue: boolean;
}

export interface CertificatesOverview {
  certificates: CertificateListItem[];
  summary: CertificatesSummary;
  /** Unreceived returns: overdue ones first, then the next ones due. */
  upcomingReturns: UpcomingCertificateReturn[];
  /** Σ expected of unreceived returns due in the next 90 days. */
  upcomingTotal: MoneyString;
}

export interface WalletStatementLine {
  kind: WalletMovementKind;
  sourceId: number;
  date: IsoDate;
  amount: MoneyString;
  counterpart: string | null;
  notes: string | null;
  createdAt: Timestamp;
  /**
   * Transfer rows only: the fee recorded with the transfer and who paid it
   * (the fee itself is its own expense row). A source-paid fee makes the total
   * leaving the wallet amount + fee.
   */
  transferFee?: MoneyString | null;
  transferFeePayer?: TransferFeePayer | null;
  /** Expense rows: the fee charged with the expense (its own expense row); the wallet loses amount + fee. */
  expenseFee?: MoneyString | null;
  /** A conversion: the other wallet's side (amount and currency) and the rate applied. */
  conversion?: ConversionSide | null;
  /** The payment instrument of this wallet's side (income, expense, either side of a transfer); null = none. */
  instrumentId?: number | null;
  instrumentName?: string | null;
}

export interface WalletStatementResponse {
  wallet: WalletListItem;
  label: string;
  range: { start: IsoDate; end: IsoDate };
  statement: WalletStatement<WalletStatementLine>;
}

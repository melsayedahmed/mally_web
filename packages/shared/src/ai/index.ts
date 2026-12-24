/**
 * AI financial assistant: shared limits, validation and API types.
 *
 * The assistant answers from a snapshot of the signed-in user's own figures,
 * calculated deterministically by the server (FinancialSnapshot). The model
 * explains and advises; it never sees other accounts, personal details
 * (email, phone) or free-text notes.
 */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import type { AiMessageMeta } from './actions';
import { t } from '../i18n';

export * from './actions';

export const AI_LIMITS = {
  maxQuestionChars: 2000,
  /** Earlier messages of the conversation sent with a question. */
  historyMessages: 10,
  maxMessagesPerConversation: 60,
  maxConversations: 100,
  maxAnswerChars: 8000,
} as const;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export const aiAskSchema = z
  .object({
    question: z
      .string({ error: t('اكتب سؤالك') })
      .trim()
      .min(2, t('اكتب سؤالك'))
      .max(AI_LIMITS.maxQuestionChars, t('السؤال طويل جداً ({0} حرف كحد أقصى)', [AI_LIMITS.maxQuestionChars]))
      .refine((v) => !CONTROL.test(v), t('السؤال يحتوي على رموز غير مسموحة')),
    conversationId: z.number().int().positive().nullish(),
    /** One per question sent: a retried request returns the first answer (and never prepares or runs an operation twice). */
    requestId: z.uuid({ error: t('قيمة غير صالحة') }).optional(),
  })
  .strict();
export type AiAskInput = z.infer<typeof aiAskSchema>;

export const aiConsentSchema = z.object({ accept: z.literal(true, { error: t('يجب الموافقة للمتابعة') }) }).strict();

/** Starting points shown on the assistant page. */
export const AI_SUGGESTED_PROMPTS = [
  t('لخّص وضعي المالي هذا الشهر'),
  t('فين بصرف أكتر من اللازم؟'),
  t('قارن مصروفاتي بالشهر اللي فات'),
  t('إزاي أوفر 10% من دخلي؟'),
  t('هل أنا ماشي على الميزانية؟'),
  t('إيه المصاريف المتكررة الجاية؟'),
] as const;

// ---------------------------------------------------------------- snapshot (deterministic, server-calculated)

export interface SnapshotMonth {
  /** YYYY-MM */
  month: string;
  income: string;
  expenses: string;
  net: string;
}

export interface FinancialSnapshot {
  today: IsoDate;
  /** The account's currency: every total below is in it (its wallets only). */
  currency: string;
  currentMonth: {
    month: string;
    income: string;
    expenses: string;
    net: string;
    /** net ÷ income × 100 (null without income). */
    savingsRatePercent: string | null;
    daysElapsed: number;
    daysInMonth: number;
    dailyAverageExpenses: string;
    /** dailyAverage × daysInMonth — a simple straight-line projection. */
    projectedMonthExpenses: string;
  };
  /** The last 12 months including the current one, oldest first. */
  months: SnapshotMonth[];
  /** Averages of the last 3 complete months (null if there are none with activity). */
  averages: { income: string; expenses: string; months: number } | null;
  /** Expense categories: this month, last month and the change. */
  categories: { name: string; thisMonth: string; lastMonth: string; sharePercent: string | null; changePercent: string | null }[];
  incomeSources: { name: string; thisMonth: string; lastMonth: string }[];
  budget: {
    totalBudget: string;
    totalActual: string;
    usagePercent: string | null;
    overBudget: { category: string; budget: string; actual: string }[];
    nearLimit: { category: string; budget: string; actual: string; usagePercent: string }[];
  } | null;
  /** Every wallet, each in its own currency. */
  wallets: { name: string; type: string; currency: string; balance: string }[];
  /** Σ balances of the wallets in the account's currency, credit cards left out (they are owed, not owned). */
  totalBalance: string;
  /** Σ owed on the credit cards in the account's currency (positive). */
  creditCardDebt: string;
  /** Each other currency's own figures (never added to the ones above or converted). */
  otherCurrencies: { currency: string; totalBalance: string; creditCardDebt: string; monthIncome: string; monthExpenses: string }[];
  recurring: {
    active: { name: string; kind: 'income' | 'expense' | 'transfer'; amount: string; schedule: string; nextDate: IsoDate | null }[];
    next30Days: { income: string; expenses: string; count: number };
  };
  loans: { outstanding: string; open: number; overdue: number };
  debts: { outstanding: string; open: number; overdue: number };
  /**
   * Active EGX stock portfolios as the app values them. Every price has its
   * date, source (manual entry or provider) and type; none is a live price.
   */
  investments: {
    portfolio: string;
    valuationMethod: 'holdings' | 'manual';
    value: string | null;
    /** Manual method: the valuation date the value starts from. */
    valuationDate: IsoDate | null;
    netInvested: string;
    totalReturn: string | null;
    returnPercent: string | null;
    realized: string;
    unrealized: string | null;
    dividends: string;
    holdings: {
      name: string;
      symbol: string | null;
      quantity: string;
      averageCost: string | null;
      price: string | null;
      priceDate: IsoDate | null;
      priceSource: 'manual' | 'provider' | null;
      priceType: string | null;
      stale: boolean;
      marketValue: string;
      unrealized: string | null;
    }[];
  }[];
}

// ---------------------------------------------------------------- API types

export interface AiStatus {
  /** A provider is configured on the server. When false, nothing is generated. */
  available: boolean;
  /** The assistant is for Pro and this account is not Pro now: it can read and delete its earlier conversations, not ask. */
  requiresPro: boolean;
  /** The account agreed to send its figures to the AI provider. */
  consented: boolean;
  model: string | null;
  limits: { perMinute: number; perDay: number; dailyTokens: number; maxQuestionChars: number };
  usageToday: { questions: number; tokens: number };
  /** The provider can prepare financial operations (Gemini function calling). */
  actionsAvailable: boolean;
  /** The account lets complete, low-risk commands run without a confirmation (off unless turned on). */
  directExecution: boolean;
  /** The provider's free tier: it may use what it receives to improve its products (the consent says so). */
  freeTier: boolean;
}

/** The assistant's use across every account (admin): counts only, never a question or an account. */
export interface AdminAiUsage {
  /** A provider is configured on the server. */
  configured: boolean;
  model: string | null;
  freeTier: boolean;
  /** Questions an account may ask a day; null when the assistant is off. */
  perUserDaily: number | null;
  /** Requests sent to the provider since its day began (midnight Pacific time), failed ones included, against the key's daily quota. */
  provider: { used: number; failed: number; limit: number | null; since: string; resetsAt: string };
  /** Today (the app's day): answered questions, questions that got no answer, and the accounts that asked. */
  today: { questions: number; unanswered: number; users: number };
}

export interface AiConversation {
  id: number;
  title: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AiMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  /** A follow-up question with choices, or a prepared / executed operation. */
  meta?: AiMessageMeta | null;
}

export interface AiConversationDetail extends AiConversation {
  messages: AiMessage[];
}

export interface AiAnswer {
  conversationId: number;
  question: AiMessage;
  answer: AiMessage;
  usage: { inputTokens: number; outputTokens: number };
}

/** Investment goals, the realized profit / loss report and concentration: validation (API and forms) and API types. */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import { FinanceDecimal, type MoneyString } from '../money';
import { entityId, isoDate, optionalText, positiveMoney, requiredText } from '../validation/primitives';
import {
  type ConcentrationAlertState,
  type ConcentrationLevel,
  type ConcentrationReport,
  DIVIDEND_GOAL_PERIODS,
  type DividendGoalPeriod,
  type GoalProgress,
  INVESTMENT_GOAL_TYPES,
  type InvestmentGoalState,
  type InvestmentGoalStoredStatus,
  type InvestmentGoalType,
  REALIZED_RESULTS,
  type RealizedSale,
  type RealizedSummary,
} from './planning';
import { t } from '../i18n';

const choice = <T extends readonly [string, ...string[]]>(values: T) => z.enum(values, { error: t('اختر قيمة من القائمة') });
/** Optional date: empty means none. */
const optionalDate = z
  .union([isoDate, z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : null));

// ---------------------------------------------------------------- goals

export const investmentGoalSchema = z
  .object({
    name: requiredText(80),
    goalType: choice(INVESTMENT_GOAL_TYPES),
    targetAmount: positiveMoney,
    targetDate: optionalDate,
    /** Realized profit: count sales from this date; dividends "since start": count from this date. */
    startDate: optionalDate,
    dividendPeriod: z
      .union([choice(DIVIDEND_GOAL_PERIODS), z.literal(''), z.null()])
      .optional()
      .transform((v) => (v ? v : null)),
    /** None = every portfolio (active ones for value goals). A portfolio-value goal has exactly one. */
    portfolioIds: z.array(entityId, { error: t('قيمة غير صالحة') }).max(20, { error: t('الحد الأقصى 20 محفظة') }).default([]),
    notes: optionalText(500),
  })
  .superRefine((v, ctx) => {
    const ids = new Set(v.portfolioIds);
    if (v.goalType === 'portfolio_value' && ids.size !== 1) ctx.addIssue({ code: 'custom', path: ['portfolioIds'], message: t('اختر المحفظة التي يقاس بها الهدف') });
    if (v.goalType === 'dividend_income' && !v.dividendPeriod) ctx.addIssue({ code: 'custom', path: ['dividendPeriod'], message: t('اختر فترة حساب التوزيعات') });
    if (v.goalType === 'dividend_income' && v.dividendPeriod === 'since_start' && !v.startDate) ctx.addIssue({ code: 'custom', path: ['startDate'], message: t('حدد تاريخ البدء') });
    if (v.startDate && v.targetDate && v.targetDate < v.startDate) ctx.addIssue({ code: 'custom', path: ['targetDate'], message: t('التاريخ المستهدف بعد تاريخ البدء') });
  })
  .transform((v) => {
    const countsFrom = v.goalType === 'realized_profit' || (v.goalType === 'dividend_income' && v.dividendPeriod === 'since_start');
    return {
      ...v,
      portfolioIds: [...new Set(v.portfolioIds)],
      dividendPeriod: v.goalType === 'dividend_income' ? v.dividendPeriod : null,
      startDate: countsFrom ? v.startDate : null,
    };
  });
export type InvestmentGoalInput = z.output<typeof investmentGoalSchema>;

/** lock: confirm a reached goal as achieved (it stays completed); unlock / archive / restore. */
export const investmentGoalActionSchema = z.object({ action: choice(['lock', 'unlock', 'archive', 'restore'] as const) });
export type InvestmentGoalAction = z.output<typeof investmentGoalActionSchema>['action'];

export interface InvestmentGoal {
  id: number;
  name: string;
  goalType: InvestmentGoalType;
  targetAmount: MoneyString;
  targetDate: IsoDate | null;
  startDate: IsoDate | null;
  dividendPeriod: DividendGoalPeriod | null;
  notes: string | null;
  status: InvestmentGoalStoredStatus;
  /** What is shown: archived, completed (reached now, or locked) or active. */
  state: InvestmentGoalState;
  lockedAt: string | null;
  /** The amount when you locked it as achieved. */
  lockedAmount: MoneyString | null;
  /** Empty with allPortfolios = every portfolio the goal type counts. */
  portfolios: { id: number; name: string; archived: boolean }[];
  allPortfolios: boolean;
  progress: GoalProgress;
  /** How the current amount is measured, in words. */
  basis: string;
  /** Data limits that affect the current amount (unpriced holdings, stale prices, portfolios without a value…). */
  caveats: string[];
  measuredAt: IsoDate;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------- realized report

const optionalId = z.coerce.number().int().positive().optional();

export const investmentRealizedQuerySchema = z
  .object({
    portfolioId: optionalId,
    assetId: optionalId,
    from: optionalDate,
    to: optionalDate,
    result: choice(REALIZED_RESULTS).default('all'),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { path: ['to'], error: t('تاريخ النهاية بعد البداية') });
export type InvestmentRealizedQuery = z.output<typeof investmentRealizedQuerySchema>;

export interface InvestmentRealizedReport {
  filters: InvestmentRealizedQuery;
  rows: RealizedSale[];
  summary: RealizedSummary;
  /** Dividends received in the same portfolios / stock / dates — income, kept apart from sale results. */
  dividends: {
    count: number;
    gross: MoneyString;
    fees: MoneyString;
    taxes: MoneyString;
    net: MoneyString;
    byPortfolio: { portfolioId: number; portfolioName: string; net: MoneyString }[];
  };
  /** For the filters: every portfolio (archived ones too — their sales are history) and the stocks that were sold. */
  portfolios: { id: number; name: string; archived: boolean }[];
  assets: { id: number; portfolioId: number; name: string; symbol: string | null }[];
  firstSaleDate: IsoDate | null;
  lastSaleDate: IsoDate | null;
}

// ---------------------------------------------------------------- concentration

const thresholdPercent = (message: string) =>
  z
    .union([z.string(), z.number()], { error: message })
    .transform((v) => String(v).trim())
    .refine((v) => /^\d{1,3}(\.\d{1,2})?$/.test(v) && new FinanceDecimal(v).gte(5) && new FinanceDecimal(v).lte(100), { error: message })
    .transform((v) => new FinanceDecimal(v).toFixed(2));

export const investmentConcentrationSettingsSchema = z
  .object({
    stockWarning: thresholdPercent(t('النسبة بين 5% و100%')),
    stockHigh: thresholdPercent(t('النسبة بين 5% و100%')),
    sectorWarning: thresholdPercent(t('النسبة بين 5% و100%')),
  })
  .refine((v) => new FinanceDecimal(v.stockHigh).gt(v.stockWarning), { path: ['stockHigh'], error: t('حد التركّز المرتفع أكبر من حد التنبيه') });
export type InvestmentConcentrationSettings = z.output<typeof investmentConcentrationSettingsSchema>;

export interface InvestmentConcentrationAlert {
  id: number;
  portfolioId: number;
  portfolioName: string;
  scope: 'stock' | 'sector';
  /** Asset id or the normalized sector name. */
  key: string;
  label: string;
  level: ConcentrationLevel;
  weight: string;
  threshold: string;
  state: ConcentrationAlertState;
  /** Oldest price date among the holdings involved, and whether any of their prices is stale. */
  priceDate: IsoDate | null;
  stale: boolean;
  /** False when some holdings of the portfolio had no current price at the last check. */
  complete: boolean;
  message: string;
  /** When this episode started (first detected, or reopened). */
  detectedAt: string;
  checkedAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
}

export interface InvestmentConcentrationView {
  portfolioId: number;
  report: ConcentrationReport;
  /** Open and acknowledged alerts, then the ones that ended in the last 30 days. */
  alerts: InvestmentConcentrationAlert[];
  /** Concentration is not checked for an archived portfolio. */
  checked: boolean;
}

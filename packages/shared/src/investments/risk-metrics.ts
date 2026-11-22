/**
 * Risk measures (EGX upgrade, phase 3): beta against an index, the Sharpe ratio against treasury bills, the weight of
 * the largest one and three holdings, and the portfolio by EGX sector. Pure functions over recorded data; each says
 * why when it cannot be measured, never a guessed number.
 */
import type { IsoDate } from '../dates';
import { normalizeName } from '../import-export/parse';
import { EGX_SECTORS, type EgxSectorCode } from './insights-schemas';

// ---------------------------------------------------------------- beta

/** Fewest paired returns a beta is reported from. */
export const BETA_MIN_OBSERVATIONS = 20;
/** Two closes further apart than this are not consecutive sessions (their return is left out). */
const MAX_GAP_DAYS = 7;

export type BetaReading =
  | { available: true; value: { beta: string; correlation: string; observations: number; from: IsoDate; to: IsoDate } }
  | { available: false; reason: 'no_index' | 'too_few'; have?: number; needed?: number };

const gapDays = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;

/**
 * Beta of a stock against an index: cov(stock, index) ÷ var(index) over the returns between consecutive dates on which
 * both have a close (split-adjusted stock closes), with the correlation. Days only one of them traded are skipped,
 * nothing is filled in.
 */
export function beta(stock: readonly { date: IsoDate; close: number }[], index: readonly { date: IsoDate; close: number }[], since?: IsoDate): BetaReading {
  if (!index.length) return { available: false, reason: 'no_index' };
  const idx = new Map(index.map((p) => [p.date, p.close]));
  const common = stock.filter((p) => idx.has(p.date) && (!since || p.date >= since) && p.close > 0 && idx.get(p.date)! > 0).sort((a, b) => a.date.localeCompare(b.date));
  const rs: number[] = [];
  const rm: number[] = [];
  for (let i = 1; i < common.length; i++) {
    const a = common[i - 1]!;
    const b = common[i]!;
    if (gapDays(a.date, b.date) > MAX_GAP_DAYS) continue;
    rs.push(b.close / a.close - 1);
    rm.push(idx.get(b.date)! / idx.get(a.date)! - 1);
  }
  if (rs.length < BETA_MIN_OBSERVATIONS) return { available: false, reason: 'too_few', have: rs.length, needed: BETA_MIN_OBSERVATIONS };
  const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
  const ms = mean(rs);
  const mm = mean(rm);
  let cov = 0;
  let vm = 0;
  let vs = 0;
  for (let i = 0; i < rs.length; i++) {
    cov += (rs[i]! - ms) * (rm[i]! - mm);
    vm += (rm[i]! - mm) ** 2;
    vs += (rs[i]! - ms) ** 2;
  }
  if (vm === 0) return { available: false, reason: 'too_few', have: rs.length, needed: BETA_MIN_OBSERVATIONS };
  return {
    available: true,
    value: {
      beta: (cov / vm).toFixed(2),
      correlation: vs === 0 ? '0.00' : (cov / Math.sqrt(vm * vs)).toFixed(2),
      observations: rs.length,
      from: common[0]!.date,
      to: common[common.length - 1]!.date,
    },
  };
}

/** The portfolio's beta: the weighted average of the holdings' betas, over the weight that has one (coverage reported). */
export function portfolioBeta(holdings: readonly { weight: number; beta: BetaReading }[]): { beta: string | null; coverage: string } {
  const total = holdings.reduce((s, h) => s + h.weight, 0);
  const known = holdings.filter((h) => h.beta.available);
  const w = known.reduce((s, h) => s + h.weight, 0);
  if (!w || !total) return { beta: null, coverage: '0.0' };
  const b = known.reduce((s, h) => s + h.weight * Number((h.beta as Extract<BetaReading, { available: true }>).value.beta), 0) / w;
  return { beta: b.toFixed(2), coverage: ((100 * w) / total).toFixed(1) };
}

// ---------------------------------------------------------------- Sharpe

export type SharpeReading =
  | { available: true; value: { sharpe: string; annualReturn: string; riskFree: string; volatility: string } }
  | { available: false; reason: 'no_volatility' | 'no_risk_free' | 'too_short' };

/** (annual return − risk-free) ÷ annual volatility, all in percent a year. */
export function sharpeRatio(annualReturn: string | null, riskFree: string | null, annualVolatility: string | null, days: number): SharpeReading {
  if (days < 90) return { available: false, reason: 'too_short' };
  if (annualVolatility === null || Number(annualVolatility) <= 0 || annualReturn === null) return { available: false, reason: 'no_volatility' };
  if (riskFree === null) return { available: false, reason: 'no_risk_free' };
  return {
    available: true,
    value: { sharpe: ((Number(annualReturn) - Number(riskFree)) / Number(annualVolatility)).toFixed(2), annualReturn, riskFree, volatility: annualVolatility },
  };
}

// ---------------------------------------------------------------- concentration

/** Weights (percent of the portfolio, as in the risk report), largest first: the largest one and the largest three together. */
export function topWeights(weights: readonly number[]): { top1: string | null; top3: string | null } {
  const sorted = [...weights].filter((w) => w > 0).sort((a, b) => b - a);
  if (!sorted.length) return { top1: null, top3: null };
  return { top1: sorted[0]!.toFixed(1), top3: sorted.slice(0, 3).reduce((s, w) => s + w, 0).toFixed(1) };
}

const SECTOR_NAMES: [string, EgxSectorCode][] = EGX_SECTORS.flatMap((s) => [
  [normalizeName(s.ar), s.code] as [string, EgxSectorCode],
  [normalizeName(s.en), s.code] as [string, EgxSectorCode],
]);
/** Common short names people type for a sector. */
const ALIASES: Record<string, EgxSectorCode> = {
  بنوك: 'BANKS',
  البنوك: 'BANKS',
  بنك: 'BANKS',
  عقارات: 'REALESTATE',
  عقاري: 'REALESTATE',
  اغذيه: 'FOOD',
  الاغذيه: 'FOOD',
  اتصالات: 'ITMEDIA',
  الاتصالات: 'ITMEDIA',
  تكنولوجيا: 'ITMEDIA',
  ادويه: 'HEALTH',
  الادويه: 'HEALTH',
  'رعايه صحيه': 'HEALTH',
  سياحه: 'TRAVEL',
  السياحه: 'TRAVEL',
  'موارد اساسيه': 'BASIC',
  اسمدة: 'BASIC',
  اسمده: 'BASIC',
  كيماويات: 'BASIC',
  'خدمات ماليه': 'NBFS',
  'خدمات ماليه غير مصرفيه': 'NBFS',
  مقاولات: 'CONSTRUCTION',
  'مواد بناء': 'BUILDING',
  اسمنت: 'BUILDING',
  تعليم: 'EDUCATION',
  طاقه: 'ENERGY',
  بترول: 'ENERGY',
  نقل: 'TRANSPORT',
  شحن: 'TRANSPORT',
  منسوجات: 'TEXTILE',
  تجاره: 'TRADE',
  ورق: 'PAPER',
  مرافق: 'UTILITIES',
  banks: 'BANKS',
  'real estate': 'REALESTATE',
  telecom: 'ITMEDIA',
};

/** The EGX sector a sector name you typed stands for (by its Arabic or English name or a common short form), or null. */
export function standardSector(text: string | null | undefined): EgxSectorCode | null {
  if (!text) return null;
  const n = normalizeName(text);
  return SECTOR_NAMES.find(([name]) => name === n)?.[1] ?? ALIASES[n] ?? null;
}

export interface SectorWeight {
  code: EgxSectorCode | null;
  /** Your label when it is not an EGX sector (null for "not classified"). */
  label: string | null;
  weight: string;
  holdings: number;
}

/** The stocks' value by EGX sector (your names mapped onto the standard list); the rest as you named it, or unclassified. */
export function sectorWeights(holdings: readonly { sector: string | null; weight: number }[]): SectorWeight[] {
  const groups = new Map<string, SectorWeight & { w: number }>();
  for (const h of holdings) {
    const code = standardSector(h.sector);
    const key = code ?? (h.sector ? `custom:${normalizeName(h.sector)}` : 'none');
    const g = groups.get(key) ?? { code, label: code ? null : (h.sector ?? null), weight: '0', holdings: 0, w: 0 };
    g.w += h.weight;
    g.holdings += 1;
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.w - a.w).map(({ w, ...g }) => ({ ...g, weight: w.toFixed(1) }));
}

/**
 * Life Events Planner («مخطط المناسبات الكبرى») — Financial Lab, Pro.
 *
 * A wedding, a home, a car, a trip, a business: one event with a cost (one
 * target amount, or itemised cost items), a target date, the money already
 * set aside, and funding plans to compare. One rule for every screen:
 *
 * - actual: what the user recorded — the starting amount they already have,
 *   contributions, withdrawals and payments (each optionally a real wallet
 *   transfer or expense, created only when the user confirms it);
 * - assumptions: what the user typed as a guess — inflation, funding
 *   sources, financing rates, postponement;
 * - projections: what follows from both — never a promise.
 *
 * Money:
 * - every amount of an event is in the event's own currency; a funding
 *   source in another currency carries the explicit rate the user gave (kept
 *   with the source, never looked up or assumed); totals of different
 *   currencies are never added;
 * - set aside = starting amount + contributions − withdrawals; on hand =
 *   set aside − payments made from it; covered = set aside + payments made
 *   from elsewhere; remaining = the unpaid cost (at projected prices) − on
 *   hand — so no amount is counted twice;
 * - planned amounts and simulations never move money and are never income,
 *   expenses or wallet movements.
 */
import { z } from 'zod';
import { type IsoDate, addDays, addMonths, daysBetween } from './dates';
import { t } from './i18n';
import { FinanceDecimal, Money, type MoneyString, toPercentString } from './money';
import { currencyCode, entityId, isoDate, optionalEntityId, optionalIsoDate, optionalText, positiveMoney, rateValue, requiredText } from './validation/primitives';

// ---------------------------------------------------------------- vocabulary

export const LIFE_EVENT_TEMPLATES = ['marriage', 'home_purchase', 'home_furnishing', 'home_renovation', 'car', 'travel', 'business', 'custom'] as const;
export type LifeEventTemplate = (typeof LIFE_EVENT_TEMPLATES)[number];
export const LIFE_EVENT_TEMPLATE_LABELS: Record<LifeEventTemplate, () => string> = {
  marriage: () => t('الزواج'),
  home_purchase: () => t('شراء شقة أو منزل'),
  home_furnishing: () => t('تأثيث المنزل'),
  home_renovation: () => t('تجديد المنزل'),
  car: () => t('شراء سيارة'),
  travel: () => t('السفر'),
  business: () => t('بدء مشروع'),
  custom: () => t('مناسبة أخرى'),
};

/** Suggested cost items per template (advanced planning starts from these; every one can be changed or removed). */
export const LIFE_EVENT_TEMPLATE_ITEMS: Record<LifeEventTemplate, () => string[]> = {
  marriage: () => [t('الشبكة'), t('المهر'), t('قاعة الفرح'), t('الفستان والبدلة'), t('الأثاث والأجهزة'), t('شهر العسل')],
  home_purchase: () => [t('المقدم'), t('التشطيب'), t('التسجيل والعمولة'), t('النقل')],
  home_furnishing: () => [t('الأثاث'), t('الأجهزة الكهربائية'), t('المفروشات'), t('أدوات المطبخ')],
  home_renovation: () => [t('المواد'), t('العمالة'), t('الدهانات'), t('السباكة والكهرباء')],
  car: () => [t('مقدم السيارة'), t('التأمين'), t('الترخيص'), t('الإكسسوارات')],
  travel: () => [t('التذاكر'), t('الإقامة'), t('التأشيرة'), t('المصروفات هناك')],
  business: () => [t('رأس المال'), t('المعدات'), t('التراخيص'), t('التسويق'), t('احتياطي التشغيل')],
  custom: () => [],
};

export const LIFE_EVENT_STATUSES = ['active', 'paused', 'completed', 'cancelled'] as const;
export type LifeEventStatus = (typeof LIFE_EVENT_STATUSES)[number];
export const LIFE_EVENT_STATUS_LABELS: Record<LifeEventStatus, () => string> = {
  active: () => t('نشط'),
  paused: () => t('متوقف مؤقتاً'),
  completed: () => t('مكتمل'),
  cancelled: () => t('ملغي'),
};

export const LIFE_EVENT_ACTIONS = ['pause', 'resume', 'complete', 'cancel', 'reopen'] as const;
export type LifeEventAction = (typeof LIFE_EVENT_ACTIONS)[number];
/** Which actions each status allows (the server refuses the others). */
export const LIFE_EVENT_ACTIONS_BY_STATUS: Record<LifeEventStatus, readonly LifeEventAction[]> = {
  active: ['pause', 'complete', 'cancel'],
  paused: ['resume', 'complete', 'cancel'],
  completed: ['reopen'],
  cancelled: ['reopen'],
};

export const LIFE_EVENT_MODES = ['simple', 'advanced'] as const;
export type LifeEventMode = (typeof LIFE_EVENT_MODES)[number];

export const LIFE_EVENT_PRIORITIES = ['high', 'medium', 'low'] as const;
export type LifeEventPriority = (typeof LIFE_EVENT_PRIORITIES)[number];
export const LIFE_EVENT_PRIORITY_LABELS: Record<LifeEventPriority, () => string> = {
  high: () => t('أولوية عالية'),
  medium: () => t('أولوية متوسطة'),
  low: () => t('أولوية منخفضة'),
};
const PRIORITY_RANK: Record<LifeEventPriority, number> = { high: 0, medium: 1, low: 2 };

export const ITEM_PRIORITIES = ['essential', 'important', 'optional'] as const;
export type ItemPriority = (typeof ITEM_PRIORITIES)[number];
export const ITEM_PRIORITY_LABELS: Record<ItemPriority, () => string> = {
  essential: () => t('أساسي'),
  important: () => t('مهم'),
  optional: () => t('اختياري'),
};
const ITEM_RANK: Record<ItemPriority, number> = { essential: 0, important: 1, optional: 2 };

export const PAYMENT_METHODS_PLANNED = ['cash', 'bank_transfer', 'card', 'installment', 'association', 'other'] as const;
export type PlannedPaymentMethod = (typeof PAYMENT_METHODS_PLANNED)[number];
export const PLANNED_PAYMENT_METHOD_LABELS: Record<PlannedPaymentMethod, () => string> = {
  cash: () => t('نقداً'),
  bank_transfer: () => t('تحويل بنكي'),
  card: () => t('بطاقة'),
  installment: () => t('بالتقسيط'),
  association: () => t('من جمعية'),
  other: () => t('طريقة أخرى'),
};

export const FUNDING_KINDS = ['monthly_income', 'existing_savings', 'association', 'bonus', 'asset_sale', 'installment', 'other'] as const;
export type FundingKind = (typeof FUNDING_KINDS)[number];
export const FUNDING_KIND_LABELS: Record<FundingKind, () => string> = {
  monthly_income: () => t('جزء من الدخل الشهري'),
  existing_savings: () => t('مدخرات موجودة'),
  association: () => t('قبض جمعية'),
  bonus: () => t('مكافأة أو حافز'),
  asset_sale: () => t('بيع أصل'),
  installment: () => t('تمويل بالتقسيط'),
  other: () => t('مصدر آخر'),
};

export const FUNDING_FREQUENCIES = ['once', 'monthly'] as const;
export type FundingFrequency = (typeof FUNDING_FREQUENCIES)[number];

export const PLAN_STRATEGIES = ['cash', 'installment', 'postpone', 'custom'] as const;
export type PlanStrategy = (typeof PLAN_STRATEGIES)[number];
export const PLAN_STRATEGY_LABELS: Record<PlanStrategy, () => string> = {
  cash: () => t('شراء نقدي'),
  installment: () => t('مقدم وتقسيط'),
  postpone: () => t('تأجيل الموعد'),
  custom: () => t('خطة بديلة'),
};

export const LIFE_ENTRY_KINDS = ['contribution', 'withdrawal', 'payment'] as const;
export type LifeEntryKind = (typeof LIFE_ENTRY_KINDS)[number];
export const LIFE_ENTRY_LABELS: Record<LifeEntryKind, () => string> = {
  contribution: () => t('ادخار للمناسبة'),
  withdrawal: () => t('سحب من مدخر المناسبة'),
  payment: () => t('دفعة فعلية'),
};

export const LIFE_EVENT_MILESTONES = [25, 50, 75, 100] as const;

/** Average month (365.25 ÷ 12 days) and year, for paces and inflation. */
const AVERAGE_MONTH_DAYS = 30.4375;
const AVERAGE_YEAR_DAYS = 365.25;
/** A completion date further than this is "not within reach" (never shown as a date). */
export const LIFE_EVENT_HORIZON_MONTHS = 120;
/** Unpaid items due within this many days are "upcoming". */
export const UPCOMING_DAYS = 60;

// ---------------------------------------------------------------- input

/** A percentage from 0 to 100 with up to 2 decimals ("0" allowed: no inflation, no financing cost). */
const percentInput = z
  .union([z.string(), z.number()], { error: t('أدخل نسبة بين 0 و 100') })
  .transform((v) => String(v).trim() || '0')
  .refine((v) => /^\d{1,3}(\.\d{1,2})?$/.test(v) && Number(v) >= 0 && Number(v) <= 100, { error: t('أدخل نسبة بين 0 و 100') })
  .transform((v) => new FinanceDecimal(v).toFixed(2));

const zeroOrMoney = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((v) => (v === null || v === undefined || String(v).trim() === '' ? '0' : String(v).trim()))
  .refine((v) => /^\d{1,12}(\.\d{1,2})?$/.test(v), { error: t('أدخل مبلغاً صحيحاً بحد أقصى منزلتين عشريتين') })
  .transform((v) => Money.of(v).toString());

const eventFields = {
  name: requiredText(120),
  description: optionalText(1000),
  template: z.enum(LIFE_EVENT_TEMPLATES, { error: t('اختر نوع المناسبة') }),
  mode: z.enum(LIFE_EVENT_MODES).default('simple'),
  /** Simple planning: the cost. Advanced: the budget the cost items are checked against. */
  targetAmount: positiveMoney,
  currency: currencyCode,
  targetDate: isoDate,
  /** Money the user already has for it (actual, as they state it — no wallet moves). */
  initialAmount: zeroOrMoney,
  walletId: optionalEntityId,
  priority: z.enum(LIFE_EVENT_PRIORITIES).default('medium'),
  /** Expected yearly price increase (an assumption). */
  inflationRate: percentInput.default('0.00'),
};

export const lifeItemSchema = z.object({
  name: requiredText(120),
  plannedAmount: positiveMoney,
  priority: z.enum(ITEM_PRIORITIES).default('important'),
  /** When it is expected to be paid (empty: the event's date). */
  dueDate: optionalIsoDate,
  paymentMethod: z.enum(PAYMENT_METHODS_PLANNED).default('cash'),
  notes: optionalText(500),
});
export type LifeItemInput = z.output<typeof lifeItemSchema>;

/** The event's items in a new order: every one of its items, each once (only their positions change). */
export const lifeItemOrderSchema = z.object({
  ids: z
    .array(entityId)
    .min(1)
    .max(50)
    .refine((ids) => new Set(ids).size === ids.length, { error: t('قيمة غير صالحة') }),
});
export type LifeItemOrder = z.output<typeof lifeItemOrderSchema>;

export const lifeEventCreateSchema = z.object({
  ...eventFields,
  /** Advanced planning: the cost items to start with (the form offers the template's suggestions). */
  items: z.array(lifeItemSchema).max(50).default([]),
});
export type LifeEventCreateInput = z.input<typeof lifeEventCreateSchema>;
export type LifeEventCreate = z.output<typeof lifeEventCreateSchema>;

/** Everything can change; the currency only while the event has no entries, items or plans (the server checks it). */
export const lifeEventUpdateSchema = z.object(eventFields);
export type LifeEventUpdate = z.output<typeof lifeEventUpdateSchema>;

export const lifeEventActionSchema = z.object({ action: z.enum(LIFE_EVENT_ACTIONS) });

export const fundingSourceSchema = z
  .object({
    kind: z.enum(FUNDING_KINDS),
    label: optionalText(120),
    /** Per occurrence: once, or each month. */
    amount: positiveMoney,
    currency: currencyCode,
    /** 1 unit of the source's currency in the event's currency — required when they differ (never assumed). */
    rate: rateValue.nullish().transform((v) => v ?? null),
    frequency: z.enum(FUNDING_FREQUENCIES),
    /** Once: the date the money is available. Monthly: the first month. */
    startDate: isoDate,
    /** Monthly: how many months (empty: until the target date). */
    months: z.number().int().min(1).max(LIFE_EVENT_HORIZON_MONTHS).nullish().transform((v) => v ?? null),
  })
  .refine((s) => s.frequency === 'monthly' || s.months === null, { path: ['months'], error: t('عدد الشهور للمصدر الشهري فقط') });
export type FundingSourceInput = z.output<typeof fundingSourceSchema>;

export const lifePlanSchema = z
  .object({
    name: requiredText(120),
    strategy: z.enum(PLAN_STRATEGIES),
    /** Postpone: months added to the target date (and every item's date). */
    postponeMonths: z.number().int().min(1).max(60).nullish().transform((v) => v ?? null),
    /** Installment: paid at the target date; the rest is financed. */
    downPayment: zeroOrMoney,
    installmentMonths: z.number().int().min(1).max(120).nullish().transform((v) => v ?? null),
    /** Installment: yearly flat financing rate (an assumption; 0 = no interest). */
    financingRate: percentInput.default('0.00'),
    sources: z.array(fundingSourceSchema).max(20).default([]),
  })
  .refine((p) => p.strategy !== 'postpone' || p.postponeMonths !== null, { path: ['postponeMonths'], error: t('أدخل عدد شهور التأجيل') })
  .refine((p) => p.strategy !== 'installment' || p.installmentMonths !== null, { path: ['installmentMonths'], error: t('أدخل عدد شهور التقسيط') });
export type LifePlanInput = z.output<typeof lifePlanSchema>;

export const lifeEntrySchema = z
  .object({
    kind: z.enum(LIFE_ENTRY_KINDS),
    amount: positiveMoney,
    date: isoDate,
    /** Payment: the cost item it pays (optional). */
    itemId: optionalEntityId,
    notes: optionalText(500),
    /** Payment: paid out of the money set aside for the event (default), or from elsewhere. */
    fromSavings: z.boolean().default(true),
    /**
     * Also create the real transaction (a wallet transfer, or for a payment an
     * expense) — only with `confirm: true`, after the user saw what it does.
     * Without it the entry only records the amount: no wallet changes.
     */
    createTransaction: z.boolean().default(false),
    confirm: z.boolean().default(false),
    /** Contribution: the wallet it comes from; withdrawal: the wallet it goes to; payment: the wallet paid from. */
    walletId: optionalEntityId,
    /** Payment with a transaction: the expense's category. */
    categoryId: optionalEntityId,
    /** Fixed per form: a retried submission records nothing twice. */
    requestId: z.uuid({ error: t('قيمة غير صالحة') }),
  })
  .refine((e) => !e.createTransaction || e.confirm, { path: ['confirm'], error: t('أكّد إنشاء العملية الفعلية أولاً') })
  .refine((e) => !e.createTransaction || e.walletId !== null, { path: ['walletId'], error: t('اختر المحفظة') })
  .refine((e) => !e.createTransaction || e.kind !== 'payment' || e.categoryId !== null, { path: ['categoryId'], error: t('اختر تصنيف المصروف') });
export type LifeEntryInput = z.output<typeof lifeEntrySchema>;

/**
 * Correct a recorded entry in place (same id, its kind unchanged). One linked to
 * a real transfer or expense keeps its amount, date and occasion.
 */
export const lifeEntryUpdateSchema = z.object({
  amount: positiveMoney,
  date: isoDate,
  /** Payment: the cost item it pays (optional). */
  itemId: optionalEntityId,
  notes: optionalText(500),
  /** The occasion it belongs to (another one in the same currency moves it there). */
  eventId: z.coerce.number().int().positive({ error: t('قيمة غير صالحة') }),
});
export type LifeEntryUpdate = z.output<typeof lifeEntryUpdateSchema>;

// ---------------------------------------------------------------- facts (what the figures are worked out from)

export interface LifeEventFacts {
  mode: LifeEventMode;
  targetAmount: MoneyString;
  targetDate: IsoDate;
  initialAmount: MoneyString;
  inflationRate: string;
  status: LifeEventStatus;
  /** When the event was created (as a date). */
  startDate: IsoDate;
}

export interface LifeItemFacts {
  id: number;
  name: string;
  plannedAmount: MoneyString;
  priority: ItemPriority;
  dueDate: IsoDate | null;
}

export interface LifeEntryFacts {
  kind: LifeEntryKind;
  amount: MoneyString;
  date: IsoDate;
  itemId: number | null;
  fromSavings: boolean;
}

export interface FundingSourceFacts {
  kind: FundingKind;
  label: string | null;
  amount: MoneyString;
  currency: string;
  rate: string | null;
  frequency: FundingFrequency;
  startDate: IsoDate;
  months: number | null;
}

export interface LifePlanFacts {
  id: number;
  name: string;
  strategy: PlanStrategy;
  postponeMonths: number | null;
  downPayment: MoneyString;
  installmentMonths: number | null;
  financingRate: string;
  sources: FundingSourceFacts[];
}

// ---------------------------------------------------------------- figures

const roundUp = (m: Money, divisor: number) => Money.fromDecimal(m.toDecimal().dividedBy(divisor).toDecimalPlaces(2, FinanceDecimal.ROUND_UP));
const pos = (m: Money) => (m.isPositive() ? m : Money.zero());

/** Months left to a date, counting a part month as one (at least 1 while the date is today or ahead). */
export function monthsUntil(today: IsoDate, date: IsoDate): number {
  const days = daysBetween(today, date);
  return days < 0 ? 0 : Math.max(Math.ceil(days / AVERAGE_MONTH_DAYS), 1);
}

/** The price factor of a yearly inflation rate from today to a date (compound; 1 for a date passed). */
export function inflationFactor(ratePercent: string, today: IsoDate, date: IsoDate): FinanceDecimal {
  const days = daysBetween(today, date);
  const rate = new FinanceDecimal(ratePercent || '0');
  if (days <= 0 || rate.isZero()) return new FinanceDecimal(1);
  return rate.dividedBy(100).plus(1).pow(new FinanceDecimal(days).dividedBy(AVERAGE_YEAR_DAYS));
}

/** An amount at the projected price of a later date. */
export const inflate = (amount: Money, ratePercent: string, today: IsoDate, date: IsoDate) => Money.fromDecimal(amount.toDecimal().times(inflationFactor(ratePercent, today, date)).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP));

export type LifeItemState = 'paid' | 'partial' | 'overdue' | 'upcoming' | 'planned';

export interface LifeItemFigures {
  id: number;
  /** Actual paid on it. */
  paid: MoneyString;
  /** Unpaid, at today's prices. */
  unpaid: MoneyString;
  /** Unpaid, at the projected price of its date (assumption: the event's inflation). */
  projectedUnpaid: MoneyString;
  /** Of the money on hand, the share allocated to it — essential items first, then by date (a projection). */
  allocated: MoneyString;
  dueDate: IsoDate;
  state: LifeItemState;
}

export interface LifeEventFigures {
  /** The cost at today's prices: the target (simple) or Σ cost items (advanced, when it has items). */
  plannedCost: MoneyString;
  /** Paid + the unpaid part at projected prices. */
  projectedCost: MoneyString;
  /** projectedCost − plannedCost (from the inflation assumption). */
  inflationImpact: MoneyString;
  /** Advanced: Σ items − the budget (positive: over it). Null: simple, or no items. */
  overBudget: MoneyString | null;
  // Actual
  initial: MoneyString;
  contributed: MoneyString;
  withdrawn: MoneyString;
  paid: MoneyString;
  /** Starting amount + contributions − withdrawals. */
  setAside: MoneyString;
  /** Set aside − payments made from it. */
  onHand: MoneyString;
  /** Set aside + payments made from elsewhere. */
  covered: MoneyString;
  // Projected
  remaining: MoneyString;
  /** (projectedCost − remaining) ÷ projectedCost × 100. */
  percent: string;
  reached: boolean;
  daysLeft: number;
  monthsLeft: number;
  /** To have it all by the target date, rounded up (null: covered, date passed, or not active). */
  requiredMonthly: MoneyString | null;
  /** Average net saving per month so far (null: under a week of history or nothing saved). */
  averageMonthly: MoneyString | null;
  /** At that pace (null: no pace, or nothing left). */
  projectedDate: IsoDate | null;
  onTrack: boolean | null;
  /** Unpaid with its date (or the event's) passed. */
  overdue: boolean;
  milestones: { percent: (typeof LIFE_EVENT_MILESTONES)[number]; amount: MoneyString; reached: boolean }[];
  items: LifeItemFigures[];
}

/** Entries in order (date, then as recorded). */
export function lifeEventFigures(event: LifeEventFacts, items: readonly LifeItemFacts[], entries: readonly LifeEntryFacts[], today: IsoDate): LifeEventFigures {
  const useItems = event.mode === 'advanced' && items.length > 0;
  const sumOf = (kind: LifeEntryKind, filter: (e: LifeEntryFacts) => boolean = () => true) => Money.sum(entries.filter((e) => e.kind === kind && filter(e)).map((e) => e.amount));
  const initial = Money.of(event.initialAmount);
  const contributed = sumOf('contribution');
  const withdrawn = sumOf('withdrawal');
  const paid = sumOf('payment');
  const paidFromSavings = sumOf('payment', (e) => e.fromSavings);
  const setAside = initial.plus(contributed).minus(withdrawn);
  const onHand = setAside.minus(paidFromSavings);
  const covered = setAside.plus(paid.minus(paidFromSavings));

  // The unpaid cost, line by line (one line: the event's target), each at the price of its own date.
  const lines = useItems
    ? items.map((i) => ({ id: i.id, planned: Money.of(i.plannedAmount), paid: sumOf('payment', (e) => e.itemId === i.id), date: i.dueDate ?? event.targetDate, rank: ITEM_RANK[i.priority] }))
    : [{ id: 0, planned: Money.of(event.targetAmount), paid, date: event.targetDate, rank: 0 }];
  const plannedCost = Money.sum(lines.map((l) => l.planned));
  // Payments on no item (or on the event) reduce the cost in date order of the lines.
  let unassigned = useItems ? paid.minus(Money.sum(lines.map((l) => l.paid))) : Money.zero();
  const lineFigures = lines.map((l) => {
    let unpaid = pos(l.planned.minus(l.paid));
    if (unassigned.isPositive() && unpaid.isPositive()) {
      const take = Money.min(unassigned, unpaid);
      unpaid = unpaid.minus(take);
      unassigned = unassigned.minus(take);
    }
    return { ...l, unpaid, projected: inflate(unpaid, event.inflationRate, today, l.date) };
  });
  const projectedUnpaid = Money.sum(lineFigures.map((l) => l.projected));
  const projectedCost = plannedCost.minus(Money.sum(lineFigures.map((l) => l.unpaid))).plus(projectedUnpaid);
  const remaining = pos(projectedUnpaid.minus(pos(onHand)));
  const reached = !remaining.isPositive();
  const daysLeft = daysBetween(today, event.targetDate);
  const monthsLeft = monthsUntil(today, event.targetDate);
  const requiredMonthly = event.status === 'active' && !reached && daysLeft >= 0 ? roundUp(remaining, monthsLeft).toString() : null;

  // Pace so far: net saving (excluding the starting amount) per day since the event began.
  const first = entries.reduce<IsoDate>((d, e) => (e.date < d ? e.date : d), event.startDate);
  const elapsed = daysBetween(first, today) + 1;
  const net = contributed.minus(withdrawn).plus(paid.minus(paidFromSavings));
  const perDay = net.isPositive() && elapsed >= 7 ? net.toDecimal().dividedBy(elapsed) : null;
  const projectedIn = reached || event.status !== 'active' || !perDay ? null : Math.ceil(remaining.toDecimal().dividedBy(perDay).toNumber());
  const projectedDate = projectedIn === null || projectedIn > LIFE_EVENT_HORIZON_MONTHS * AVERAGE_MONTH_DAYS ? null : addDays(today, projectedIn);

  // On hand allocated to the unpaid lines: essential first, then by date.
  let left = pos(onHand);
  const allocation = new Map<number, Money>();
  for (const l of [...lineFigures].sort((a, b) => a.rank - b.rank || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    const take = Money.min(left, l.projected);
    allocation.set(l.id, take);
    left = left.minus(take);
  }
  const itemFigures: LifeItemFigures[] = useItems
    ? lineFigures.map((l) => {
        const unpaid = l.unpaid.isPositive();
        const state: LifeItemState = !unpaid ? 'paid' : l.date < today ? 'overdue' : daysBetween(today, l.date) <= UPCOMING_DAYS ? 'upcoming' : l.paid.isPositive() ? 'partial' : 'planned';
        return { id: l.id, paid: l.paid.toString(), unpaid: l.unpaid.toString(), projectedUnpaid: l.projected.toString(), allocated: (allocation.get(l.id) ?? Money.zero()).toString(), dueDate: l.date, state };
      })
    : [];
  const progress = projectedCost.minus(remaining);
  const open = event.status === 'active' || event.status === 'paused';

  return {
    plannedCost: plannedCost.toString(),
    projectedCost: projectedCost.toString(),
    inflationImpact: projectedCost.minus(plannedCost).toString(),
    overBudget: useItems ? plannedCost.minus(event.targetAmount).toString() : null,
    initial: initial.toString(),
    contributed: contributed.toString(),
    withdrawn: withdrawn.toString(),
    paid: paid.toString(),
    setAside: setAside.toString(),
    onHand: onHand.toString(),
    covered: covered.toString(),
    remaining: remaining.toString(),
    percent: toPercentString(progress.ratioTo(projectedCost)) ?? '0.00',
    reached,
    daysLeft,
    monthsLeft,
    requiredMonthly,
    averageMonthly: perDay ? Money.fromDecimal(perDay.times(AVERAGE_MONTH_DAYS)).toString() : null,
    projectedDate,
    onTrack: projectedDate ? projectedDate <= event.targetDate : reached ? true : null,
    overdue: open && !reached && (useItems ? itemFigures.some((i) => i.state === 'overdue') : daysLeft < 0),
    milestones: LIFE_EVENT_MILESTONES.map((p) => {
      const amount = projectedCost.times(p).dividedBy(100);
      return { percent: p, amount: amount.toString(), reached: progress.gte(amount) };
    }),
    items: itemFigures,
  };
}

// ---------------------------------------------------------------- plans (simulation)

/** A funding source's amount in the event's currency: its own amount when the currencies match, else × its rate (null: no rate given). */
export function sourceInEventCurrency(s: Pick<FundingSourceFacts, 'amount' | 'currency' | 'rate'>, eventCurrency: string): Money | null {
  if (s.currency === eventCurrency) return Money.of(s.amount);
  if (!s.rate) return null;
  return Money.fromDecimal(new FinanceDecimal(s.amount).times(s.rate).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP));
}

/** What a source brings between two dates (inclusive), in the event's currency. */
function sourceBetween(s: FundingSourceFacts, amount: Money, from: IsoDate, to: IsoDate, until: IsoDate): Money {
  if (s.frequency === 'once') return s.startDate >= from && s.startDate <= to ? amount : Money.zero();
  let total = Money.zero();
  for (let i = 0; i < LIFE_EVENT_HORIZON_MONTHS * 2; i++) {
    if (s.months !== null && i >= s.months) break;
    const d = addMonths(s.startDate, i);
    if (d > to || (s.months === null && d > until)) break;
    if (d >= from) total = total.plus(amount);
  }
  return total;
}

export interface PlanSimulation {
  planId: number | null;
  name: string;
  strategy: PlanStrategy;
  /** The date the money is needed (postponed: later). */
  targetDate: IsoDate;
  /** The unpaid cost at that date's projected prices. */
  costAtTarget: MoneyString;
  /** Of it, from the inflation assumption. */
  inflationCost: MoneyString;
  /** Installment: interest over the term (flat yearly rate). */
  financingCost: MoneyString;
  /** costAtTarget + financingCost. */
  totalCost: MoneyString;
  /** Needed in cash by the target date (installment: the down payment). */
  cashNeeded: MoneyString;
  /** On hand + the sources' money up to the target date. */
  fundsByTarget: MoneyString;
  shortfall: MoneyString;
  surplus: MoneyString;
  /** The monthly saving still needed on top of the sources (rounded up; null: none needed). */
  extraMonthlyNeeded: MoneyString | null;
  /** Installment: each month after the target date, for installmentMonths. */
  monthlyAfterTarget: MoneyString | null;
  installmentEnds: IsoDate | null;
  /** When the cash needed is reached from the money on hand and the sources (null: not within the horizon). */
  completionDate: IsoDate | null;
  /** Sources in another currency with no rate: left out, and listed here. */
  missingRates: string[];
  feasible: boolean;
}

export interface SimulationContext {
  currency: string;
  inflationRate: string;
  targetDate: IsoDate;
  onHand: MoneyString;
  /** Each unpaid line at today's prices with its date. */
  unpaid: { amount: MoneyString; date: IsoDate }[];
}

/** The context of an event from its facts and figures (the unpaid lines at today's prices). */
export function simulationContext(event: Pick<LifeEventFacts, 'targetAmount' | 'targetDate' | 'inflationRate'> & { currency: string }, figures: LifeEventFigures): SimulationContext {
  const lines = figures.items.length ? figures.items.map((i) => ({ amount: i.unpaid, date: i.dueDate })) : [{ amount: pos(Money.of(event.targetAmount).minus(figures.paid)).toString(), date: event.targetDate }];
  return { currency: event.currency, inflationRate: event.inflationRate, targetDate: event.targetDate, onHand: pos(Money.of(figures.onHand)).toString(), unpaid: lines.filter((l) => Money.of(l.amount).isPositive()) };
}

/** One plan, worked out month by month from today. Pure: nothing is saved or moved. */
export function simulatePlan(ctx: SimulationContext, plan: Omit<LifePlanFacts, 'id'> & { id: number | null }, today: IsoDate): PlanSimulation {
  const shift = plan.strategy === 'postpone' ? (plan.postponeMonths ?? 0) : 0;
  const target = shift ? addMonths(ctx.targetDate, shift) : ctx.targetDate;
  const lines = ctx.unpaid.map((l) => ({ amount: Money.of(l.amount), date: shift ? addMonths(l.date, shift) : l.date }));
  const costAt = (asOf: IsoDate) => Money.sum(lines.map((l) => inflate(l.amount, ctx.inflationRate, today, l.date > asOf ? l.date : asOf)));
  const todayCost = Money.sum(lines.map((l) => l.amount));
  const costAtTarget = Money.sum(lines.map((l) => inflate(l.amount, ctx.inflationRate, today, l.date)));

  let financingCost = Money.zero();
  let cashNeeded = costAtTarget;
  let monthlyAfterTarget: Money | null = null;
  let installmentEnds: IsoDate | null = null;
  if (plan.strategy === 'installment' && plan.installmentMonths) {
    const down = Money.min(plan.downPayment, costAtTarget);
    const financed = costAtTarget.minus(down);
    financingCost = Money.fromDecimal(financed.toDecimal().times(plan.financingRate).dividedBy(100).times(plan.installmentMonths).dividedBy(12).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP));
    cashNeeded = down;
    monthlyAfterTarget = financed.isPositive() ? roundUp(financed.plus(financingCost), plan.installmentMonths) : null;
    installmentEnds = monthlyAfterTarget ? addMonths(target, plan.installmentMonths) : null;
  }

  const missingRates: string[] = [];
  const sources = plan.sources.flatMap((s) => {
    const amount = sourceInEventCurrency(s, ctx.currency);
    if (!amount) {
      missingRates.push(s.label ?? FUNDING_KIND_LABELS[s.kind]());
      return [];
    }
    return [{ s, amount }];
  });
  const onHand = Money.of(ctx.onHand);
  const fundsUntil = (d: IsoDate) => onHand.plus(Money.sum(sources.map(({ s, amount }) => sourceBetween(s, amount, today, d, target))));
  const fundsByTarget = fundsUntil(target);
  const shortfall = pos(cashNeeded.minus(fundsByTarget));
  const monthsLeft = monthsUntil(today, target);
  const extraMonthlyNeeded = shortfall.isPositive() && monthsLeft > 0 ? roundUp(shortfall, monthsLeft).toString() : null;

  // The first month-end at which the money reaches what is needed then (later: at later prices).
  let completionDate: IsoDate | null = null;
  for (let m = 0; m <= LIFE_EVENT_HORIZON_MONTHS; m++) {
    const d = m === 0 ? today : addMonths(today, m);
    const need = plan.strategy === 'installment' ? cashNeeded : d > target ? costAt(d) : costAtTarget;
    // Monthly sources keep coming after the target only when they have a fixed number of months.
    if (fundsUntil(d).gte(need)) {
      completionDate = d;
      break;
    }
  }

  return {
    planId: plan.id,
    name: plan.name,
    strategy: plan.strategy,
    targetDate: target,
    costAtTarget: costAtTarget.toString(),
    inflationCost: costAtTarget.minus(todayCost).toString(),
    financingCost: financingCost.toString(),
    totalCost: costAtTarget.plus(financingCost).toString(),
    cashNeeded: cashNeeded.toString(),
    fundsByTarget: fundsByTarget.toString(),
    shortfall: shortfall.toString(),
    surplus: pos(fundsByTarget.minus(cashNeeded)).toString(),
    extraMonthlyNeeded,
    monthlyAfterTarget: monthlyAfterTarget?.toString() ?? null,
    installmentEnds,
    completionDate,
    missingRates,
    feasible: !shortfall.isPositive() && missingRates.length === 0,
  };
}

/** What-if changes to an event, tried without saving anything. */
export interface WhatIf {
  /** Another target date. */
  targetDate?: IsoDate;
  /** Every unpaid cost up or down by this percentage (e.g. "10", "-5"). */
  costChangePercent?: string;
  /** Another yearly inflation assumption. */
  inflationRate?: string;
  /** An extra monthly saving from next month to the target date. */
  extraMonthly?: string;
}

export function applyWhatIf(ctx: SimulationContext, w: WhatIf): SimulationContext {
  const factor = w.costChangePercent ? new FinanceDecimal(w.costChangePercent).dividedBy(100).plus(1) : null;
  const targetDate = w.targetDate ?? ctx.targetDate;
  const moved = w.targetDate ? daysBetween(ctx.targetDate, w.targetDate) : 0;
  return {
    ...ctx,
    targetDate,
    inflationRate: w.inflationRate ?? ctx.inflationRate,
    unpaid: ctx.unpaid.map((l) => ({
      amount: factor ? Money.fromDecimal(pos(Money.of(l.amount)).toDecimal().times(factor).toDecimalPlaces(2)).toString() : l.amount,
      // Moving the event moves every unpaid line with it.
      date: moved ? addDays(l.date, moved) : l.date,
    })),
  };
}

/** The extra monthly saving of a what-if as a funding source (assumption). */
export function whatIfSource(w: WhatIf, currency: string, today: IsoDate): FundingSourceFacts[] {
  if (!w.extraMonthly || !Money.of(w.extraMonthly).isPositive()) return [];
  return [{ kind: 'monthly_income', label: null, amount: Money.of(w.extraMonthly).toString(), currency, rate: null, frequency: 'monthly', startDate: addMonths(today, 1), months: null }];
}

// ---------------------------------------------------------------- several events (capacity and conflicts)

export interface CapacityEventFacts {
  id: number;
  name: string;
  currency: string;
  priority: LifeEventPriority;
  targetDate: IsoDate;
  status: LifeEventStatus;
  requiredMonthly: MoneyString | null;
  remaining: MoneyString;
  monthsLeft: number;
}

export interface CurrencyCashflow {
  currency: string;
  /** Actual: average monthly income and expenses of the last complete months with activity (null: none). */
  averageIncome: MoneyString | null;
  averageExpenses: MoneyString | null;
  months: number;
}

export interface EventAllocation {
  eventId: number;
  name: string;
  priority: LifeEventPriority;
  required: MoneyString;
  allocated: MoneyString;
  gap: MoneyString;
  /** Months to add to its date for the allocated amount to be enough (null: no gap, or nothing allocatable). */
  postponeMonthsSuggested: number | null;
}

export interface CurrencyCapacity {
  currency: string;
  /** Actual history: average income − average expenses (null: no history). */
  monthlyCapacity: MoneyString | null;
  /** Σ required monthly of the active events. */
  requiredTotal: MoneyString;
  /** Capacity − required (projection; negative = a conflict). */
  freeAfterEvents: MoneyString | null;
  allocations: EventAllocation[];
  conflict: boolean;
}

/**
 * Share each currency's actual monthly capacity between its active events,
 * high priority first, then by target date: an event left short is a conflict,
 * with the postponement that would close its gap at the share it gets.
 */
export function eventCapacity(events: readonly CapacityEventFacts[], cashflow: readonly CurrencyCashflow[]): CurrencyCapacity[] {
  const currencies = [...new Set(events.filter((e) => e.status === 'active').map((e) => e.currency))].sort();
  return currencies.map((currency) => {
    const flow = cashflow.find((c) => c.currency === currency);
    const capacity = flow?.averageIncome && flow.averageExpenses ? Money.of(flow.averageIncome).minus(flow.averageExpenses) : null;
    const active = events
      .filter((e) => e.status === 'active' && e.currency === currency && e.requiredMonthly)
      .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || (a.targetDate < b.targetDate ? -1 : a.targetDate > b.targetDate ? 1 : a.id - b.id));
    const required = Money.sum(active.map((e) => e.requiredMonthly!));
    let left = capacity ? pos(capacity) : null;
    const allocations = active.map((e): EventAllocation => {
      const need = Money.of(e.requiredMonthly!);
      const given = left === null ? need : Money.min(left, need);
      if (left !== null) left = left.minus(given);
      const gap = need.minus(given);
      const postpone = gap.isPositive() && given.isPositive() ? Math.max(Math.ceil(Money.of(e.remaining).toDecimal().dividedBy(given.toDecimal()).toNumber()) - e.monthsLeft, 1) : null;
      return { eventId: e.id, name: e.name, priority: e.priority, required: need.toString(), allocated: given.toString(), gap: gap.toString(), postponeMonthsSuggested: postpone };
    });
    return {
      currency,
      monthlyCapacity: capacity?.toString() ?? null,
      requiredTotal: required.toString(),
      freeAfterEvents: capacity ? capacity.minus(required).toString() : null,
      allocations,
      conflict: allocations.some((a) => Money.of(a.gap).isPositive()),
    };
  });
}

/** Events whose target dates fall within this many days of each other "overlap". */
export const OVERLAP_DAYS = 90;

export function overlappingEvents(events: readonly Pick<CapacityEventFacts, 'id' | 'name' | 'currency' | 'targetDate' | 'status'>[]): { a: number; b: number; days: number }[] {
  const open = events.filter((e) => e.status === 'active');
  const pairs: { a: number; b: number; days: number }[] = [];
  for (let i = 0; i < open.length; i++) {
    for (let j = i + 1; j < open.length; j++) {
      const days = Math.abs(daysBetween(open[i]!.targetDate, open[j]!.targetDate));
      if (days <= OVERLAP_DAYS) pairs.push({ a: open[i]!.id, b: open[j]!.id, days });
    }
  }
  return pairs;
}

// ---------------------------------------------------------------- API types

export interface LifeItem {
  id: number;
  name: string;
  plannedAmount: MoneyString;
  priority: ItemPriority;
  dueDate: IsoDate | null;
  paymentMethod: PlannedPaymentMethod;
  notes: string | null;
  position: number;
}

export interface FundingSource extends FundingSourceFacts {
  id: number;
}

export interface LifePlan extends LifePlanFacts {
  sources: FundingSource[];
  active: boolean;
  simulation: PlanSimulation;
}

export interface LifeEntry {
  id: number;
  kind: LifeEntryKind;
  amount: MoneyString;
  date: IsoDate;
  itemId: number | null;
  itemName: string | null;
  fromSavings: boolean;
  notes: string | null;
  /** The real transaction it created (null: recorded only). */
  transferId: number | null;
  expenseId: number | null;
  walletName: string | null;
  createdAt: string;
  /** When it was last corrected (null: never). */
  updatedAt: string | null;
}

export interface LifeEventItem {
  id: number;
  name: string;
  description: string | null;
  template: LifeEventTemplate;
  mode: LifeEventMode;
  targetAmount: MoneyString;
  currency: string;
  targetDate: IsoDate;
  initialAmount: MoneyString;
  walletId: number | null;
  walletName: string | null;
  priority: LifeEventPriority;
  inflationRate: string;
  status: LifeEventStatus;
  completedOn: IsoDate | null;
  cancelledOn: IsoDate | null;
  activePlanId: number | null;
  itemCount: number;
  entryCount: number;
  createdAt: string;
  figures: LifeEventFigures;
  /** The active plan's simulation (null: no plan chosen). */
  activePlan: PlanSimulation | null;
}

export interface LifeEventDetail extends LifeEventItem {
  items: LifeItem[];
  plans: LifePlan[];
  /** Newest first. */
  history: LifeEntry[];
  /** Funding to compare when the event has no plan of its own: the money on hand only (projection). */
  baseline: PlanSimulation;
}

/** Actual holdings in one currency (from the user's own records; valued as each page values them). */
export interface CurrencyHoldings {
  currency: string;
  /** Active wallets, cards left out. */
  liquid: MoneyString;
  /** Owed on credit cards. */
  cardDebt: MoneyString;
  gold: MoneyString;
  silver: MoneyString;
  certificates: MoneyString;
  stocks: MoneyString;
  assets: MoneyString;
  debtsOwed: MoneyString;
  loansDue: MoneyString;
  associationsRemaining: MoneyString;
}

export interface UpcomingRequirement {
  eventId: number;
  eventName: string;
  itemId: number | null;
  name: string;
  date: IsoDate;
  amount: MoneyString;
  currency: string;
  overdue: boolean;
}

export interface ObligationWindow {
  eventId: number;
  currency: string;
  /** Known obligations (installments, associations, cards, recurring, debts…) in the 60 days before the target date — from the financial calendar. */
  from: IsoDate;
  to: IsoDate;
  count: number;
  amount: MoneyString;
  /** Certificates maturing in time for it (could fund it). */
  maturing: MoneyString;
}

export const LIFE_RECOMMENDATION_KINDS = ['no_history', 'gap', 'overdue', 'over_budget', 'plan_shortfall', 'overlap', 'obligations', 'maturing'] as const;
export type LifeRecommendationKind = (typeof LIFE_RECOMMENDATION_KINDS)[number];

/** A suggestion from the figures — the client words it in the user's language (amounts in `currency`). */
export interface LifeRecommendation {
  kind: LifeRecommendationKind;
  tone: 'info' | 'warning';
  eventId: number | null;
  otherEventId?: number;
  currency?: string;
  amount?: MoneyString;
  months?: number;
  days?: number;
  count?: number;
}

export interface LifeEventsOverview {
  today: IsoDate;
  events: LifeEventItem[];
  /** Per currency: never added across currencies. */
  totals: { currency: string; plannedCost: MoneyString; projectedCost: MoneyString; covered: MoneyString; remaining: MoneyString; requiredMonthly: MoneyString; events: number }[];
  cashflow: CurrencyCashflow[];
  capacity: CurrencyCapacity[];
  overlaps: { a: number; b: number; days: number }[];
  holdings: CurrencyHoldings[];
  upcoming: UpcomingRequirement[];
  obligations: ObligationWindow[];
  recommendations: LifeRecommendation[];
}

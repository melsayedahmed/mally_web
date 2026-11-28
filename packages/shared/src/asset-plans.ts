/**
 * Asset payment plans — one engine for every asset bought in installments: real
 * estate (Egyptian developer contracts), Time Share, land, a car, anything.
 *
 * A plan is a list of lines (each one payment due): a kind (booking, contract,
 * down payment, installment, construction stage, delivery, maintenance deposit,
 * maintenance, final / balloon, fees…), a component kept apart in every total
 * (principal = the price; maintenance; fee), an amount less a discount, and a
 * due date that is either fixed or relative to the delivery. Repeating payments
 * (every 1, 3, 6, 12 or n months) are written as lines when added, so any one of
 * them can be changed, moved or removed on its own; nothing assumes equal
 * amounts or regular dates.
 *
 * Payments are allocated to lines (part of a line, several lines, ahead of time).
 * The figures here are computed from the lines and the payments that are not
 * reversed — never stored — so they are the same on every screen.
 */
import { z } from 'zod';
import { addDays, addMonths, daysInMonth, formatIsoDate, parseIsoDate, type IsoDate } from './dates';
import { t } from './i18n';
import { Money, type MoneyString, toPercentString } from './money';
import { isoDate, nonNegativeMoney, optionalIsoDate, optionalText, positiveMoney, requiredText } from './validation/primitives';

// ---------------------------------------------------------------- kinds

export const ASSET_PAYMENT_COMPONENTS = ['principal', 'maintenance', 'fee'] as const;
export type AssetPaymentComponent = (typeof ASSET_PAYMENT_COMPONENTS)[number];
export const ASSET_PAYMENT_COMPONENT_LABELS: Record<AssetPaymentComponent, string> = {
  principal: t('من ثمن الأصل'),
  maintenance: t('صيانة'),
  fee: t('رسوم'),
};

/** Payment kinds (extensible: the database stores keys) and the component each one usually is. */
export const ASSET_PAYMENT_KINDS = {
  booking: { label: t('مقدم حجز'), component: 'principal' },
  contract: { label: t('دفعة تعاقد'), component: 'principal' },
  down_payment: { label: t('دفعة مقدمة'), component: 'principal' },
  installment: { label: t('قسط'), component: 'principal' },
  construction: { label: t('دفعة مرحلة إنشاء'), component: 'principal' },
  delivery: { label: t('دفعة استلام'), component: 'principal' },
  balloon: { label: t('دفعة أخيرة'), component: 'principal' },
  extra: { label: t('دفعة إضافية'), component: 'principal' },
  maintenance_deposit: { label: t('وديعة صيانة'), component: 'maintenance' },
  maintenance: { label: t('صيانة'), component: 'maintenance' },
  admin_fee: { label: t('رسوم إدارية'), component: 'fee' },
  extra_fee: { label: t('رسوم إضافية'), component: 'fee' },
  change_fee: { label: t('رسوم تغيير موعد'), component: 'fee' },
  extra_usage: { label: t('رسوم استخدام إضافية'), component: 'fee' },
  special_maintenance: { label: t('صيانة استثنائية'), component: 'maintenance' },
  other: { label: t('دفعة أخرى'), component: 'principal' },
} as const satisfies Record<string, { label: string; component: AssetPaymentComponent }>;
export type AssetPaymentKind = keyof typeof ASSET_PAYMENT_KINDS;
export const ASSET_PAYMENT_KIND_KEYS = Object.keys(ASSET_PAYMENT_KINDS) as [AssetPaymentKind, ...AssetPaymentKind[]];
export const assetPaymentKindLabel = (kind: string) => ASSET_PAYMENT_KINDS[kind as AssetPaymentKind]?.label ?? kind;

/** Repeating payments: every n months (1 monthly, 3 quarterly, 6 half-yearly, 12 yearly, or any n). */
export const ASSET_PAYMENT_FREQUENCIES = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 } as const;
export const ASSET_PAYMENT_FREQUENCY_LABELS: Record<keyof typeof ASSET_PAYMENT_FREQUENCIES | 'custom', string> = {
  monthly: t('شهري'),
  quarterly: t('كل 3 شهور'),
  semiannual: t('كل 6 شهور'),
  annual: t('سنوي'),
  custom: t('كل عدد شهور تحدده'),
};
/** The expense category of the maintenance and fees paid on assets from a wallet (created once per account). */
export const ASSET_COSTS_CATEGORY_NAME = t('صيانة ورسوم الأصول');
export const ASSET_PLAN_LIMITS = { linesPerAsset: 1000, seriesCount: 600, documentsPerAsset: 20, documentBytes: 2 * 1024 * 1024 } as const;
export const ASSET_DOCUMENT_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'] as const;
export type AssetDocumentType = (typeof ASSET_DOCUMENT_TYPES)[number];

// ---------------------------------------------------------------- dates

/** The day `day` of a month, or its last day when the month is shorter (31 → 30 April, 29 → 28 February). */
const clampedDay = (year: number, month: number, day: number): IsoDate => formatIsoDate({ year, month, day: Math.min(day, daysInMonth(year, month)) });

/**
 * The due dates of a repeating payment: `count` dates every `intervalMonths` months from `startDate`,
 * each on `dayOfMonth` (default: the start date's day), clamped to the month's length — never an
 * invalid date (29 February only in leap years).
 */
export function seriesDueDates(s: { startDate: IsoDate; intervalMonths: number; count: number; dayOfMonth?: number | null }): IsoDate[] {
  const start = parseIsoDate(s.startDate);
  const day = s.dayOfMonth ?? start.day;
  return Array.from({ length: s.count }, (_, i) => {
    const { year, month } = parseIsoDate(addMonths(formatIsoDate({ year: start.year, month: start.month, day: 1 }), i * s.intervalMonths));
    return clampedDay(year, month, day);
  });
}

/** A line's due date: its own, or the delivery date moved by its months and days (null until a delivery date is known). */
export function resolveDueDate(line: { dueDate: IsoDate | null; relativeTo: 'delivery' | null; relativeMonths: number; relativeDays: number }, deliveryDate: IsoDate | null): IsoDate | null {
  if (line.dueDate) return line.dueDate;
  if (line.relativeTo === 'delivery' && deliveryDate) return addDays(addMonths(deliveryDate, line.relativeMonths), line.relativeDays);
  return null;
}

// ---------------------------------------------------------------- input

const component = z.enum(ASSET_PAYMENT_COMPONENTS, { error: t('اختر قيمة من القائمة') });
const kind = z.string().refine((k) => k in ASSET_PAYMENT_KINDS, { error: t('نوع الدفعة غير صالح') });
const timingSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('date'), dueDate: isoDate }),
  z.object({
    mode: z.literal('delivery'),
    relativeMonths: z.coerce.number().int({ error: t('قيمة غير صالحة') }).min(-120).max(600).default(0),
    relativeDays: z.coerce.number().int({ error: t('قيمة غير صالحة') }).min(-366).max(366).default(0),
  }),
]);
export type AssetLineTiming = z.output<typeof timingSchema>;

/** One payment line (added or edited). The label defaults to the kind's name, the component to the kind's. */
export const assetPaymentLineSchema = z
  .object({
    kind,
    component: component.optional(),
    label: optionalText(120),
    amount: positiveMoney,
    discount: nonNegativeMoney.nullish().transform((v) => v ?? '0'),
    timing: timingSchema,
    notes: optionalText(500),
  })
  .superRefine((l, ctx) => {
    if (Money.of(l.discount).gt(l.amount)) ctx.addIssue({ code: 'custom', message: t('الخصم أكبر من قيمة الدفعة'), path: ['discount'] });
  })
  .transform((l) => ({
    ...l,
    kind: l.kind as AssetPaymentKind,
    component: l.component ?? ASSET_PAYMENT_KINDS[l.kind as AssetPaymentKind].component,
    label: l.label?.trim() || assetPaymentKindLabel(l.kind),
  }));
export type AssetPaymentLineInput = z.input<typeof assetPaymentLineSchema>;
export type AssetPaymentLineData = z.output<typeof assetPaymentLineSchema>;

/** A repeating payment: written as `count` lines, every `intervalMonths` months from the start. */
export const assetPaymentSeriesSchema = z
  .object({
    kind,
    component: component.optional(),
    label: optionalText(120),
    amount: positiveMoney,
    intervalMonths: z.coerce.number({ error: t('قيمة غير صالحة') }).int().min(1, { error: t('من 1 إلى 120 شهراً') }).max(120, { error: t('من 1 إلى 120 شهراً') }),
    count: z.coerce.number({ error: t('قيمة غير صالحة') }).int().min(1, { error: t('من 1 إلى 600 دفعة') }).max(ASSET_PLAN_LIMITS.seriesCount, { error: t('من 1 إلى 600 دفعة') }),
    startDate: isoDate,
    dayOfMonth: z.coerce.number().int().min(1).max(31).nullish().transform((v) => v ?? null),
    notes: optionalText(500),
  })
  .transform((s) => ({
    ...s,
    kind: s.kind as AssetPaymentKind,
    component: s.component ?? ASSET_PAYMENT_KINDS[s.kind as AssetPaymentKind].component,
    label: s.label?.trim() || assetPaymentKindLabel(s.kind),
  }));
export type AssetPaymentSeriesInput = z.input<typeof assetPaymentSeriesSchema>;
export type AssetPaymentSeriesData = z.output<typeof assetPaymentSeriesSchema>;

/** Move an unpaid line to another date (the previous date is kept). */
export const assetLineRescheduleSchema = z.object({ dueDate: isoDate, notes: optionalText(500) });

/**
 * A payment. `lineId`: to one line (at most what is left of it); without it the amount goes to the
 * earliest unpaid lines first (an early or extra payment pays the next lines). From a wallet or
 * outside the app's wallets — chosen per payment.
 */
export const assetPaymentSchema = z
  .object({
    date: isoDate,
    amount: positiveMoney,
    method: z.enum(['wallet', 'external'], { error: t('اختر طريقة الدفع') }),
    walletId: z.number().int().positive().nullish().transform((v) => v ?? null),
    lineId: z.number().int().positive().nullish().transform((v) => v ?? null),
    notes: optionalText(500),
    requestId: z.uuid({ error: t('قيمة غير صالحة') }),
  })
  .superRefine((p, ctx) => {
    if (p.method === 'wallet' && p.walletId === null) ctx.addIssue({ code: 'custom', message: t('اختر المحفظة'), path: ['walletId'] });
  });
export type AssetPaymentInput = z.input<typeof assetPaymentSchema>;
export type AssetPaymentData = z.output<typeof assetPaymentSchema>;

export const assetPaymentReverseSchema = z.object({ reason: requiredText(300) });
/** Correct a payment: it is reversed (kept in the history) and the corrected one recorded in its place. */
export const assetPaymentCorrectSchema = z.object({ reason: requiredText(300), payment: assetPaymentSchema });

export const assetUpdateNoteSchema = z.object({ date: isoDate, text: requiredText(2000) });
export const assetDocumentUploadSchema = z.object({
  name: requiredText(120),
  type: z.enum(ASSET_DOCUMENT_TYPES, { error: t('الملف بصيغة PDF أو PNG أو JPG أو WEBP') }),
  /** Base64 of the file (at most 2 MB once decoded). */
  data: z.string().min(1).max(Math.ceil((ASSET_PLAN_LIMITS.documentBytes * 4) / 3) + 4, { error: t('الملف كبير — 2 ميجابايت على الأكثر') }),
});
export type AssetDocumentUpload = z.output<typeof assetDocumentUploadSchema>;

/** The delivery dates kept in a real-estate asset's details (the actual one wins). */
export const deliveryDateOf = (details: Record<string, unknown>): IsoDate | null =>
  (typeof details.actualDelivery === 'string' && details.actualDelivery) || (typeof details.expectedDelivery === 'string' && details.expectedDelivery) || null;

// ---------------------------------------------------------------- figures

export type AssetLineStatus = 'paid' | 'partial' | 'overdue' | 'due' | 'upcoming' | 'unscheduled';
export const ASSET_LINE_STATUS_LABELS: Record<AssetLineStatus, string> = {
  paid: t('مدفوعة'),
  partial: t('مدفوعة جزئياً'),
  overdue: t('متأخرة'),
  due: t('مستحقة اليوم'),
  upcoming: t('قادمة'),
  unscheduled: t('بانتظار موعد الاستلام'),
};

export interface AssetPlanLineRecord {
  id: number;
  seriesId: number | null;
  kind: string;
  component: AssetPaymentComponent;
  label: string;
  amount: MoneyString;
  discount: MoneyString;
  dueDate: IsoDate | null;
  relativeTo: 'delivery' | null;
  relativeMonths: number;
  relativeDays: number;
  rescheduledFrom: IsoDate | null;
  notes: string | null;
}

export interface AssetPlanPaymentRecord {
  id: number;
  date: IsoDate;
  amount: MoneyString;
  principalAmount: MoneyString;
  costAmount: MoneyString;
  method: 'wallet' | 'external';
  walletId: number | null;
  walletName: string | null;
  costExpenseId: number | null;
  replacesId: number | null;
  notes: string | null;
  reversedAt: string | null;
  reversalReason: string | null;
  createdAt: string;
  allocations: { lineId: number; amount: MoneyString }[];
}

export interface AssetPlanLine extends AssetPlanLineRecord {
  /** Its date now: its own or from the delivery date (null: relative to a delivery not dated yet). */
  resolvedDate: IsoDate | null;
  /** Amount − discount. */
  net: MoneyString;
  paid: MoneyString;
  remaining: MoneyString;
  status: AssetLineStatus;
}

export interface AssetPlanTotals {
  /** Every line's net amount. */
  total: MoneyString;
  paid: MoneyString;
  remaining: MoneyString;
  byComponent: Record<AssetPaymentComponent, { total: MoneyString; paid: MoneyString; remaining: MoneyString }>;
  overdue: { count: number; amount: MoneyString };
  /** Due today or earlier and not paid (overdue + due today). */
  dueNow: { count: number; amount: MoneyString };
  next: { lineId: number; date: IsoDate; amount: MoneyString; label: string } | null;
  /** Share of the price (principal) paid, 0–100, 2 dp; null without principal lines. */
  progressPercent: string | null;
  lines: number;
  unscheduled: number;
}

export interface AssetPlan {
  lines: AssetPlanLine[];
  totals: AssetPlanTotals;
}

/** The order lines are paid and shown in: by date (undated last), then as entered. */
export const lineOrder = (a: Pick<AssetPlanLine, 'resolvedDate' | 'id'>, b: Pick<AssetPlanLine, 'resolvedDate' | 'id'>) =>
  (a.resolvedDate ?? '9999-12-31').localeCompare(b.resolvedDate ?? '9999-12-31') || a.id - b.id;

/** The plan's lines with what is paid of each (reversed payments don't count) and the totals. */
export function buildAssetPlan(lines: AssetPlanLineRecord[], payments: AssetPlanPaymentRecord[], deliveryDate: IsoDate | null, today: IsoDate): AssetPlan {
  const paidOf = new Map<number, Money>();
  for (const p of payments) {
    if (p.reversedAt) continue;
    for (const a of p.allocations) paidOf.set(a.lineId, (paidOf.get(a.lineId) ?? Money.zero()).plus(a.amount));
  }
  const out: AssetPlanLine[] = lines
    .map((l) => {
      const net = Money.of(l.amount).minus(l.discount);
      const paid = paidOf.get(l.id) ?? Money.zero();
      const remaining = Money.max('0', net.minus(paid));
      const resolvedDate = resolveDueDate(l, deliveryDate);
      const status: AssetLineStatus = !remaining.isPositive()
        ? 'paid'
        : resolvedDate === null
          ? 'unscheduled'
          : resolvedDate < today
            ? 'overdue'
            : resolvedDate === today
              ? 'due'
              : paid.isPositive()
                ? 'partial'
                : 'upcoming';
      return { ...l, resolvedDate, net: net.toString(), paid: paid.toString(), remaining: remaining.toString(), status };
    })
    .sort(lineOrder);

  const sum = (xs: AssetPlanLine[], k: 'net' | 'paid' | 'remaining') => Money.sum(xs.map((x) => x[k])).toString();
  const byComponent = Object.fromEntries(
    ASSET_PAYMENT_COMPONENTS.map((c) => {
      const xs = out.filter((l) => l.component === c);
      return [c, { total: sum(xs, 'net'), paid: sum(xs, 'paid'), remaining: sum(xs, 'remaining') }];
    }),
  ) as AssetPlanTotals['byComponent'];
  const overdue = out.filter((l) => l.status === 'overdue');
  const dueNow = out.filter((l) => l.status === 'overdue' || l.status === 'due');
  const next = out.find((l) => Money.of(l.remaining).isPositive() && l.resolvedDate !== null && l.resolvedDate >= today) ?? null;
  const principal = byComponent.principal;
  return {
    lines: out,
    totals: {
      total: sum(out, 'net'),
      paid: sum(out, 'paid'),
      remaining: sum(out, 'remaining'),
      byComponent,
      overdue: { count: overdue.length, amount: sum(overdue, 'remaining') },
      dueNow: { count: dueNow.length, amount: sum(dueNow, 'remaining') },
      next: next ? { lineId: next.id, date: next.resolvedDate!, amount: next.remaining, label: next.label } : null,
      progressPercent: toPercentString(Money.of(principal.paid).ratioTo(principal.total)),
      lines: out.length,
      unscheduled: out.filter((l) => l.status === 'unscheduled').length,
    },
  };
}

/**
 * Where a payment goes: all to one line (at most what is left of it), or the earliest unpaid lines
 * first (undated lines last). Refused when it is more than what is left to pay.
 */
export function allocateAssetPayment(plan: AssetPlan, amount: string, lineId: number | null): { lineId: number; amount: MoneyString; component: AssetPaymentComponent }[] {
  let left = Money.of(amount);
  const open = plan.lines.filter((l) => Money.of(l.remaining).isPositive() && (lineId === null || l.id === lineId));
  const available = Money.sum(open.map((l) => l.remaining));
  if (left.gt(available)) {
    throw new RangeError(lineId === null ? 'more than the plan has left' : 'more than the line has left');
  }
  const out: { lineId: number; amount: MoneyString; component: AssetPaymentComponent }[] = [];
  for (const l of open) {
    if (!left.isPositive()) break;
    const part = Money.min(left, l.remaining);
    out.push({ lineId: l.id, amount: part.toString(), component: l.component });
    left = left.minus(part);
  }
  return out;
}

// ---------------------------------------------------------------- API shapes

export interface AssetPlanSummary {
  total: MoneyString;
  paid: MoneyString;
  remaining: MoneyString;
  /** What is left of the price (principal) — a liability in net worth while the asset counts. */
  principalRemaining: MoneyString;
  progressPercent: string | null;
  overdueCount: number;
  overdueAmount: MoneyString;
  next: AssetPlanTotals['next'];
}

export const planSummaryOf = (p: AssetPlan): AssetPlanSummary => ({
  total: p.totals.total,
  paid: p.totals.paid,
  remaining: p.totals.remaining,
  principalRemaining: p.totals.byComponent.principal.remaining,
  progressPercent: p.totals.progressPercent,
  overdueCount: p.totals.overdue.count,
  overdueAmount: p.totals.overdue.amount,
  next: p.totals.next,
});

export interface AssetDocumentItem {
  id: number;
  name: string;
  contentType: AssetDocumentType;
  size: number;
  createdAt: string;
}

export interface AssetUpdateItem {
  id: number;
  date: IsoDate;
  text: string;
  createdAt: string;
}

// ---------------------------------------------------------------- Time Share: maintenance year by year

/**
 * A Time Share's maintenance for one year: whether the owner will use the unit that year, the two
 * amounts as they were when the year was set (later changes to the defaults never touch it), an
 * amount typed by hand, and its due date. Its payment is a maintenance line of the plan.
 */
export const timeShareYearSchema = z.object({
  year: z.coerce.number({ error: t('اختر السنة') }).int().min(1990, { error: t('اختر السنة') }).max(2200, { error: t('اختر السنة') }),
  willUse: z.boolean().nullable(),
  overrideAmount: nonNegativeMoney.nullish().transform((v) => v ?? null),
  dueDate: optionalIsoDate,
  notes: optionalText(300),
});
export type TimeShareYearInput = z.input<typeof timeShareYearSchema>;
export type TimeShareYearData = z.output<typeof timeShareYearSchema>;

export interface TimeShareYear {
  id: number;
  year: number;
  /** null: not decided yet (the "used" amount is planned, the higher one). */
  willUse: boolean | null;
  usedAmount: MoneyString;
  unusedAmount: MoneyString;
  overrideAmount: MoneyString | null;
  /** What is due this year: the amount typed, else the one for the choice. */
  amount: MoneyString;
  dueDate: IsoDate;
  lineId: number | null;
  paid: MoneyString;
  remaining: MoneyString;
  status: AssetLineStatus | null;
  notes: string | null;
}

/** The year's amount: typed by hand, else used / not used (undecided plans the "used" one). */
export const timeShareYearAmount = (y: { willUse: boolean | null; usedAmount: string; unusedAmount: string; overrideAmount: string | null }): MoneyString =>
  Money.of(y.overrideAmount ?? (y.willUse === false ? y.unusedAmount : y.usedAmount)).toString();

/** The default due date of a year's maintenance: the asset's due month / day (clamped), else 1 January. */
export function timeShareDueDate(year: number, month: number | null, day: number | null): IsoDate {
  return clampedDay(year, month ?? 1, day ?? 1);
}

export interface AssetPlanView {
  plan: AssetPlan;
  /** Time Share: its maintenance year by year, newest first (empty for other assets). */
  timeShareYears: TimeShareYear[];
  deliveryDate: IsoDate | null;
  /** Every payment, newest first (reversed ones kept with their reason). */
  payments: AssetPlanPaymentRecord[];
  documents: AssetDocumentItem[];
  updates: AssetUpdateItem[];
}

export const optionalAssetDate = optionalIsoDate;

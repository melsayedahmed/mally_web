import {
  CALENDAR_OVERDUE_LOOKBACK_DAYS,
  CALENDAR_SOURCE_LABELS,
  LIQUIDITY_DAILY_KEY,
  LIQUIDITY_EXTRAS,
  LIQUIDITY_PERIODS,
  type LiquidityDue,
  type LiquidityDueKind,
  type LiquidityExtra,
  type LiquidityMove,
  type LiquidityPeriod,
  Money,
  type NetWorthBreakdown,
  addDays,
  expectedIncome,
  expectedIncomeElsewhere,
  expectedIncomeTotal,
  expectedOutgoing,
  expectedOutgoingElsewhere,
  liquidityDailySpending,
  liquidityDues,
  liquidityDuesTotals,
  liquidityExtraValue,
  liquidityOf,
  liquidityPeriodRange,
  liquidityTimeline,
  t,
  today,
} from '@pfm/shared';
import { TriangleAlert } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { Card, CardHeader, MoneyText } from '../components/ui/Card';
import { segment, segmented } from '../components/ui/Filters';
import { ErrorState, Skeleton } from '../components/ui/States';
import { useCalendarRange, useForecast, useNetWorth, useOpenPlainDebts } from '../features/reports/hooks';
import { StatTile } from '../features/transactions/charts';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatDate, formatMonthYear } from '../lib/format';
import { formatMoney } from '../lib/money';
import { readStored, writeStored } from '../lib/storage';

/** What is added, the period, and what is unticked of the money coming, of what is owed and of what goes out (remembered on this browser). */
const EXTRAS_KEY = 'mally.liquidity.extras';
const PERIOD_KEY = 'mally.liquidity.months';
const SKIPPED_KEY = 'mally.liquidity.skipped';

/** Each extra: its name, how it is valued, and the page its line opens. */
const EXTRA: Record<LiquidityExtra, { label: string; hint: string; to: string }> = {
  loans: { label: 'السلف اللي ليك عند الناس', hint: 'الباقي ليك عند الناس', to: '/loans' },
  gold: { label: 'الدهب', hint: 'بسعر البيع النهارده، واللي ملوش سعر بتمن شرايته', to: '/gold' },
  silver: { label: 'الفضة', hint: 'بسعر البيع لعيارها، واللي ملوش سعر بتمن شرايته', to: '/gold' },
  stocks: { label: 'الأسهم (البورصة)', hint: 'بآخر سعر تلقائي (متأخر حوالي ربع ساعة)', to: '/investments' },
  certificates: { label: 'الشهادات', hint: 'بالمبلغ الأصلي من غير العائد', to: '/certificates' },
  clouds: { label: 'السحابات (الادخار)', hint: 'بقيمتها الحالية', to: '/investments/clouds' },
  assets: { label: 'الأصول والممتلكات', hint: 'حصتك من القيمة التقديرية، والأقساط اللي باقية عليها بتتخصم معاها', to: '/assets' },
};

const PERIOD_LABEL: Record<LiquidityPeriod, string> = { 1: 'الشهر الحالي', 2: 'شهرين', 3: '3 شهور' };

const DUE_LABEL: Record<LiquidityDueKind, () => string> = { card: CALENDAR_SOURCE_LABELS.card_payment, installment: CALENDAR_SOURCE_LABELS.debt_installment, debt: () => t('دين') };

function Line({ label, hint, value, currency, to, strong }: { label: string; hint?: string; value: string; currency: string; to?: string; strong?: boolean }) {
  const body: ReactNode = (
    <>
      <div className="min-w-0">
        <p className={cn('text-sm', strong ? 'font-bold text-slate-900 dark:text-white' : 'text-slate-700 dark:text-slate-200')}>{label}</p>
        {hint && <p className="mt-0.5 text-[11px] leading-4 text-slate-500">{hint}</p>}
      </div>
      <span className={cn('shrink-0 text-sm', strong ? 'font-extrabold' : 'font-semibold')}>
        <MoneyText value={value} currency={currency} signed colored />
      </span>
    </>
  );
  const box = cn('flex items-center justify-between gap-4 px-5 py-3', strong && 'bg-slate-50/70 dark:bg-slate-800/40');
  return to ? (
    <Link to={to} className={cn(box, 'transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40')}>
      {body}
    </Link>
  ) : (
    <div className={box}>{body}</div>
  );
}

const storedExtras = (): LiquidityExtra[] => {
  const v = readStored<unknown>(EXTRAS_KEY, []);
  return Array.isArray(v) ? LIQUIDITY_EXTRAS.filter((e) => v.includes(e)) : [];
};
const storedPeriod = (): LiquidityPeriod => LIQUIDITY_PERIODS.find((m) => m === readStored<unknown>(PERIOD_KEY, 1)) ?? 1;
const storedSet = (key: string) => (): Set<string> => {
  const v = readStored<unknown>(key, []);
  return new Set(Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : []);
};

/** One ticked or unticked item of the money coming or of what is owed. */
function Item({ due, label, note, amount, currency, on, onChange }: { due: string; label: string; note?: ReactNode; amount: string; currency: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <li>
      <label className="flex cursor-pointer items-start gap-3 px-5 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/40">
        <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-brand-600" checked={on} onChange={(ev) => onChange(ev.target.checked)} />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold text-slate-900 dark:text-white">{label}</span>
          <span className="mt-0.5 block text-[11px] leading-4 text-slate-500">
            {due}
            {note}
          </span>
        </span>
        <span className={cn('shrink-0 text-sm font-semibold', !on && 'line-through opacity-50')}>
          <MoneyText value={amount} currency={currency} signed colored />
        </span>
      </label>
    </li>
  );
}

/**
 * /reports/liquidity — «صافي السيولة» over a period (the current month, two or three, from the 1st of this month): the
 * money in the wallets, plus the money still coming in it from the financial calendar (the salary, recurring income, an
 * association's collection, certificate returns and freelance payments not recorded yet), minus only what falls due by
 * its end, unpaid — a late one too: the card payments (statements and installments billed on them, and what isn't
 * billed yet), loan installments and plain debts, a debt with no due date too (owed now) — minus the money
 * going out in it: the recurring expenses and association installments not recorded yet, and the everyday spending
 * expected (the cash-flow forecast's average day, for each day left) — each with its own box, plus what the user
 * ticks: loans owed to them, gold, silver, stocks, certificates, savings clouds, and assets net of their installments left:
 *   wallets (+ card credit) + money coming − (card payments + debts and installments + money going out + daily spending) (+ the ticked extras) = the result.
 * Walked day by day (liquidityTimeline), it also gives the lowest day on the way and each month's end.
 * The balances are the net worth's own parts (the app's «صافي الثروة»).
 */
export function LiquidityPage() {
  const q = useNetWorth();
  const [extras, setExtras] = useState<LiquidityExtra[]>(storedExtras);
  const [months, setMonths] = useState<LiquidityPeriod>(storedPeriod);
  const [skipped, setSkipped] = useState<Set<string>>(storedSet(SKIPPED_KEY));
  const now = today();
  const range = liquidityPeriodRange(now, months);
  const cal = useCalendarRange(range.from, range.to);
  const debtsQ = useOpenPlainDebts();
  const fc = useForecast();
  const toggle = (extra: LiquidityExtra, on: boolean) => {
    const next = LIQUIDITY_EXTRAS.filter((e) => (e === extra ? on : extras.includes(e)));
    setExtras(next);
    writeStored(EXTRAS_KEY, next);
  };
  const choosePeriod = (m: LiquidityPeriod) => {
    setMonths(m);
    writeStored(PERIOD_KEY, m);
  };
  // An unticked item stays unticked (a calendar key ends with its date: ones older than the calendar's look back are forgotten).
  const forgetFrom = addDays(range.from, -CALENDAR_OVERDUE_LOOKBACK_DAYS);
  const count = (key: string, on: boolean) => {
    const next = new Set(skipped);
    if (on) next.delete(key);
    else next.add(key);
    setSkipped(next);
    writeStored(
      SKIPPED_KEY,
      [...next].filter((k) => !/\d{4}-\d{2}-\d{2}$/.test(k) || k.slice(-10) >= forgetFrom),
    );
  };

  if (q.isPending || cal.isPending || debtsQ.isPending || fc.isPending) return <Skeleton className="h-96" />;
  if (q.isError) return <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل البيانات')} onRetry={() => q.refetch()} />;

  const n = q.data;
  const c = n.currency;
  const b: NetWorthBreakdown = n.breakdown;
  const events = cal.data?.events ?? [];
  const coming = expectedIncome(events, range, c);
  const elsewhere = expectedIncomeElsewhere(events, range, c);
  const expected = expectedIncomeTotal(coming, skipped);
  // What falls due: the calendar's (and its late ones before the period) and the plain debts. Either one failing to load
  // leaves the page without what is owed: it says so rather than show a result too high.
  const failed = cal.isError || debtsQ.isError;
  const { dues, undated, elsewhere: duesElsewhere } = liquidityDues([...events, ...(cal.data?.overdueBefore ?? [])], debtsQ.data ?? [], range, c, now);
  const owedParts = liquidityDuesTotals(dues, undated, skipped);
  // What goes out besides: the recurring expenses and association installments, and the everyday spending (the forecast's average day).
  const leaving = expectedOutgoing(events, range, c);
  const leavingElsewhere = expectedOutgoingElsewhere(events, range, c);
  const leavingTotal = expectedIncomeTotal(leaving, skipped);
  const perDay = fc.data?.dailyVariable ?? '0.00';
  const daily = liquidityDailySpending(perDay, now, range);
  const hasDaily = !fc.isError && Money.of(daily.total).isPositive();
  const dailyOn = hasDaily && !skipped.has(LIQUIDITY_DAILY_KEY);
  const outgoing = Money.of(leavingTotal).plus(dailyOn ? daily.total : '0').toString();
  const result = liquidityOf(b, extras, expected, owedParts, outgoing);
  const negative = Money.of(result).isNegative();
  const hasCardCredit = !Money.of(b.cardCredit).isZero();
  const withAssets = extras.includes('assets');
  const owed = Money.of(owedParts.cards).plus(owedParts.debts).plus(outgoing).plus(withAssets ? b.assetInstallments : '0').toString();
  const have = extras.reduce((s, e) => s.plus(e === 'assets' ? b.assets : b[e]), Money.of(b.wallets).plus(b.cardCredit).plus(expected)).toString();
  // The same figures day by day: the lowest day on the way and each month's end (its end is the result).
  const neg = (v: string) => Money.of(v).negated().toString();
  const moves: LiquidityMove[] = [
    ...coming.filter((e) => !skipped.has(e.key)).map((e) => ({ date: e.date, amount: e.amount ?? '0.00' })),
    ...dues.filter((d) => !skipped.has(d.key)).map((d) => ({ date: d.date, amount: neg(d.amount) })),
    ...undated.filter((d) => !skipped.has(d.key)).map((d) => ({ date: null, amount: neg(d.amount) })),
    ...leaving.filter((e) => !skipped.has(e.key)).map((e) => ({ date: e.date, amount: neg(e.amount ?? '0.00') })),
  ];
  const start = extras.reduce((s, e) => s.plus(liquidityExtraValue(b, e)), Money.of(b.wallets).plus(b.cardCredit)).toString();
  const way = liquidityTimeline(start, moves, dailyOn ? perDay : '0.00', now, range);
  const lowNegative = Money.of(way.lowest.balance).isNegative();
  const retry = () => {
    if (cal.isError) void cal.refetch();
    if (debtsQ.isError) void debtsQ.refetch();
    if (fc.isError) void fc.refetch();
  };

  return (
    <div className="flex flex-col gap-4">
      <div role="radiogroup" aria-label={t('الفترة')} className={cn(segmented, 'w-full sm:w-fit')}>
        {LIQUIDITY_PERIODS.map((m) => (
          <button key={m} type="button" role="radio" aria-checked={months === m} onClick={() => choosePeriod(m)} className={cn(segment(months === m), 'flex-1 justify-center whitespace-nowrap px-4 py-1.5 text-sm')}>
            {t(PERIOD_LABEL[m])}
          </button>
        ))}
      </div>

      <Card className="px-5 py-5">
        <p className="text-sm font-semibold text-slate-500">{t('الناتج')}</p>
        <p className={cn('mt-1 text-3xl font-black tracking-tight sm:text-4xl', negative ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-white')} data-liquidity-result>
          <MoneyText value={result} currency={c} />
        </p>
        <p className={cn('mt-1.5 text-sm font-semibold', negative ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400')}>
          {negative ? t('عليك أكتر من اللي معاك بـ {0}', [formatMoney(Money.of(result).abs().toString(), { currency: c })]) : t('معاك {0} بعد ما تسدد كل اللي عليك', [formatMoney(result, { currency: c })])}
        </p>
        <p className="mt-1 text-xs text-slate-400">{t('الأرصدة حتى {0}، واللي جاي لك واللي عليك لحد {1}', [formatDate(n.asOf), formatDate(range.to)])}</p>
        <p className={cn('mt-3 text-sm font-semibold', lowNegative ? 'text-rose-600 dark:text-rose-400' : 'text-slate-600 dark:text-slate-300')} data-liquidity-lowest>
          {t('أوطى رصيد في الفترة: {0} يوم {1}', [formatMoney(way.lowest.balance, { currency: c }), formatDate(way.lowest.date)])}
        </p>
        {way.belowZero && <p className="mt-0.5 text-xs font-semibold text-rose-600 dark:text-rose-400">{t('هتبقى تحت الصفر من يوم {0}', [formatDate(way.belowZero)])}</p>}
        {fc.isError && (
          <p className="mt-2 text-sm font-semibold text-rose-600 dark:text-rose-400">
            {t('تعذر تحميل مصروفك اليومي المتوقع — الناتج من غيره.')}{' '}
            <button type="button" className="underline" onClick={retry}>
              {t('إعادة المحاولة')}
            </button>
          </p>
        )}
        {failed && (
          <p className="mt-2 text-sm font-semibold text-rose-600 dark:text-rose-400">
            {t('تعذر تحميل اللي جاي لك واللي عليك في الفترة — الناتج من غيرهم.')}{' '}
            <button type="button" className="underline" onClick={retry}>
              {t('إعادة المحاولة')}
            </button>
          </p>
        )}
      </Card>

      {way.months.length > 1 && (
        <Card>
          <CardHeader title={t('شهر بشهر')} subtitle={t('رصيدك المتوقع آخر كل شهر، وأوطى رصيد فيه.')} />
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {way.months.map((m) => (
              <Line
                key={m.end}
                label={t('آخر {0}', [formatMonthYear(m.end)])}
                hint={t('أوطى رصيد: {0} يوم {1}', [formatMoney(m.lowest.balance, { currency: c }), formatDate(m.lowest.date)])}
                value={m.balance}
                currency={c}
              />
            ))}
          </div>
        </Card>
      )}

      <Card>
        <CardHeader title={t('الحسبة')} subtitle={t('اضغط على أي سطر علشان تشوف تفاصيله.')} />
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          <Line label={t('رصيد المحافظ')} hint={t('محافظك وحساباتك النشطة بعملة حسابك، من غير كروت الائتمان')} value={b.wallets} currency={c} to="/wallets" />
          {hasCardCredit && <Line label={t('رصيد دائن على البطاقات')} hint={t('مبالغ زيادة دفعتها للكروت، البنك مديون لك بيها')} value={b.cardCredit} currency={c} to="/credit-cards" />}
          {coming.length > 0 && <Line label={t('فلوس جاية لك')} hint={t('لحد {0}، من غير اللي شلت علامته', [formatDate(range.to)])} value={expected} currency={c} to="/calendar" />}
          <Line label={t('سداد الكروت في الفترة')} hint={t('اللي ميعاد سداده لحد {0}، والمتأخر', [formatDate(range.to)])} value={Money.of(owedParts.cards).negated().toString()} currency={c} to="/credit-cards" />
          <Line label={t('الديون والأقساط في الفترة')} hint={t('اللي ميعاد سداده لحد {0}، والمتأخر', [formatDate(range.to)])} value={Money.of(owedParts.debts).negated().toString()} currency={c} to="/debts" />
          {leaving.length > 0 && <Line label={t('فلوس خارجة')} hint={t('المصاريف المتكررة وأقساط الجمعيات لحد {0}، من غير اللي شلت علامته', [formatDate(range.to)])} value={neg(leavingTotal)} currency={c} to="/recurring-transactions" />}
          {dailyOn && <Line label={t('مصروفك اليومي المتوقع')} hint={t('{0} يوم × {1}', [daily.days, formatMoney(perDay, { currency: c })])} value={neg(daily.total)} currency={c} />}
          {LIQUIDITY_EXTRAS.filter((e) => extras.includes(e)).map((e) =>
            e === 'assets' ? (
              <div key={e} className="divide-y divide-slate-100 dark:divide-slate-800">
                <Line label={t(EXTRA.assets.label)} value={b.assets} currency={c} to={EXTRA.assets.to} />
                <Line label={t('أقساط الأصول المتبقية')} value={Money.of(b.assetInstallments).negated().toString()} currency={c} to={EXTRA.assets.to} />
              </div>
            ) : (
              <Line key={e} label={t(EXTRA[e].label)} value={b[e]} currency={c} to={EXTRA[e].to} />
            ),
          )}
          <Line label={t('الناتج')} value={result} currency={c} strong />
        </div>
      </Card>

      <Card>
        <CardHeader
          title={t('فلوس جاية لك')}
          subtitle={t('من {0} لحد {1}: المرتب والدخل المتكرر وقبض الجمعيات وعوائد الشهادات والفريلانس اللي لسه ما اتسجلتش. شيل العلامة من اللي مش عايز تحسبه.', [formatDate(range.from), formatDate(range.to)])}
        />
        {cal.isError ? (
          <p className="px-5 pb-4 text-sm text-rose-600 dark:text-rose-400">{t('تعذر تحميل الفلوس الجاية — الناتج من غيرها.')}</p>
        ) : coming.length === 0 ? (
          <p className="px-5 pb-4 text-sm text-slate-500">
            {t('مفيش فلوس جاية متسجلة في الفترة دي.')}{' '}
            <Link to="/calendar" className="font-semibold text-brand-700 underline dark:text-brand-400">
              {t('التقويم المالي')}
            </Link>
          </p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {coming.map((e) => (
              <Item
                key={e.key}
                label={e.name || CALENDAR_SOURCE_LABELS[e.source]()}
                due={`${e.name ? `${CALENDAR_SOURCE_LABELS[e.source]()} · ` : ''}${formatDate(e.date)}`}
                note={e.status === 'overdue' && <span className="font-semibold text-amber-700 dark:text-amber-400"> · {t('متأخر — لسه ما اتسجلش')}</span>}
                amount={e.amount ?? '0.00'}
                currency={c}
                on={!skipped.has(e.key)}
                onChange={(on) => count(e.key, on)}
              />
            ))}
          </ul>
        )}
        {elsewhere > 0 && <p className="px-5 pb-4 text-[11px] text-slate-500">{t('{0} بعملة تانية مش محسوبين هنا.', [elsewhere])}</p>}
      </Card>

      <Card>
        <CardHeader
          title={t('فلوس عليك في الفترة')}
          subtitle={t('لحد {0}: سداد الكروت وأقساط القروض والديون اللي ميعادها جوه الفترة، والمتأخر منها. اللي ميعاده بعد كده مش محسوب. شيل العلامة من اللي مش عايز تحسبه.', [formatDate(range.to)])}
        />
        {failed ? (
          <p className="px-5 pb-4 text-sm text-rose-600 dark:text-rose-400">{t('تعذر تحميل اللي عليك في الفترة — الناتج من غيره.')}</p>
        ) : dues.length === 0 && undated.length === 0 ? (
          <p className="px-5 pb-4 text-sm text-slate-500">{t('مفيش حاجة عليك ميعادها في الفترة دي.')}</p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {dues.map((d: LiquidityDue) => (
              <Item
                key={d.key}
                label={d.name || DUE_LABEL[d.kind]()}
                due={`${d.name ? `${DUE_LABEL[d.kind]()} · ` : ''}${d.date ? formatDate(d.date) : ''}`}
                note={
                  d.overdue ? (
                    <span className="font-semibold text-amber-700 dark:text-amber-400"> · {t('متأخر — لسه ما اتدفعش')}</span>
                  ) : (
                    d.unbilled && <span> · {t('لسه ما نزلش في كشف')}</span>
                  )
                }
                amount={Money.of(d.amount).negated().toString()}
                currency={c}
                on={!skipped.has(d.key)}
                onChange={(on) => count(d.key, on)}
              />
            ))}
            {undated.map((d: LiquidityDue) => (
              <Item
                key={d.key}
                label={d.name || DUE_LABEL[d.kind]()}
                due={`${DUE_LABEL[d.kind]()} · ${t('من غير ميعاد سداد')}`}
                amount={Money.of(d.amount).negated().toString()}
                currency={c}
                on={!skipped.has(d.key)}
                onChange={(on) => count(d.key, on)}
              />
            ))}
          </ul>
        )}
        {duesElsewhere > 0 && <p className="px-5 pb-4 text-[11px] text-slate-500">{t('{0} بعملة تانية مش محسوبين هنا.', [duesElsewhere])}</p>}
      </Card>

      <Card>
        <CardHeader
          title={t('فلوس خارجة')}
          subtitle={t('من {0} لحد {1}: المصاريف المتكررة (فواتير واشتراكات) وأقساط الجمعيات اللي لسه ما اتسجلتش، ومصروفك اليومي المتوقع. شيل العلامة من اللي مش عايز تحسبه.', [formatDate(range.from), formatDate(range.to)])}
        />
        {cal.isError ? (
          <p className="px-5 pb-4 text-sm text-rose-600 dark:text-rose-400">{t('تعذر تحميل الفلوس الخارجة — الناتج من غيرها.')}</p>
        ) : leaving.length === 0 && !hasDaily ? (
          <p className="px-5 pb-4 text-sm text-slate-500">{t('مفيش فلوس خارجة متسجلة في الفترة دي.')}</p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {leaving.map((e) => (
              <Item
                key={e.key}
                label={e.name || CALENDAR_SOURCE_LABELS[e.source]()}
                due={`${e.name ? `${CALENDAR_SOURCE_LABELS[e.source]()} · ` : ''}${formatDate(e.date)}`}
                note={e.status === 'overdue' && <span className="font-semibold text-amber-700 dark:text-amber-400"> · {t('متأخر — لسه ما اتسجلش')}</span>}
                amount={neg(e.amount ?? '0.00')}
                currency={c}
                on={!skipped.has(e.key)}
                onChange={(on) => count(e.key, on)}
              />
            ))}
            {hasDaily && (
              <Item
                label={t('مصروفك اليومي المتوقع')}
                due={t('{0} يوم × {1} — متوسط صرفك في اليوم، من غير المصاريف المتكررة', [daily.days, formatMoney(perDay, { currency: c })])}
                amount={neg(daily.total)}
                currency={c}
                on={dailyOn}
                onChange={(on) => count(LIQUIDITY_DAILY_KEY, on)}
              />
            )}
          </ul>
        )}
        {leavingElsewhere > 0 && <p className="px-5 pb-4 text-[11px] text-slate-500">{t('{0} بعملة تانية مش محسوبين هنا.', [leavingElsewhere])}</p>}
      </Card>

      <Card>
        <CardHeader title={t('زوّد على الحسبة')} subtitle={t('علّم على اللي عايز تحسبه معاك.')} />
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {LIQUIDITY_EXTRAS.map((e) => {
            const value = liquidityExtraValue(b, e);
            const none = e === 'assets' ? Money.of(b.assets).isZero() : Money.of(value).isZero();
            return (
              <li key={e}>
                <label className={cn('flex items-start gap-3 px-5 py-3', none ? 'cursor-default opacity-60' : 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40')}>
                  <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-brand-600" checked={extras.includes(e)} disabled={none && !extras.includes(e)} onChange={(ev) => toggle(e, ev.target.checked)} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-bold text-slate-900 dark:text-white">{t(EXTRA[e].label)}</span>
                    <span className="mt-0.5 block text-[11px] leading-4 text-slate-500">{none ? t('مفيش حاجة مسجلة') : t(EXTRA[e].hint)}</span>
                  </span>
                  {!none && (
                    <span className="shrink-0 text-sm font-semibold">
                      <MoneyText value={value} currency={c} signed colored />
                    </span>
                  )}
                </label>
              </li>
            );
          })}
        </ul>
      </Card>

      <div className="grid grid-cols-2 gap-3">
        <StatTile label={t('معاك')} hint={Money.of(expected).isZero() ? (extras.length ? t('رصيد المحافظ واللي علّمت عليه') : t('رصيد المحافظ')) : t('رصيد المحافظ والفلوس الجاية واللي علّمت عليه')}>
          <MoneyText value={have} currency={c} />
        </StatTile>
        <StatTile label={t('عليك')} hint={withAssets ? t('اللي عليك والخارج في الفترة + أقساط الأصول') : t('اللي عليك والخارج في الفترة')}>
          <MoneyText value={owed} currency={c} />
        </StatTile>
      </div>

      <div className="flex items-start gap-2 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-800 ring-1 ring-amber-200/70 dark:bg-amber-950/30 dark:text-amber-200 dark:ring-amber-900/50">
        <TriangleAlert className="mt-0.5 size-4 shrink-0" />
        <p>{t('الفلوس اللي إنت مستلفها من حد تتسجل «دين». «السلفة» في التطبيق هي فلوس إنت مسلّفها لحد، ولو اتسجلت غلط هتتحسب لك مش عليك.')}</p>
      </div>
      <p className="text-xs leading-5 text-slate-500">
        {t('رصيد المحافظ + الفلوس الجاية − (سداد الكروت + الديون والأقساط + الفلوس الخارجة + مصروفك اليومي المتوقع) في الفترة + اللي علّمت عليه = الناتج. المتأخر بيتحسب، والدين اللي من غير ميعاد سداد بيتحسب كمان، واللي ميعاده بعد الفترة مش محسوب. أوطى رصيد محسوب يوم بيوم زي «توقع التدفق النقدي».')}
      </p>
    </div>
  );
}

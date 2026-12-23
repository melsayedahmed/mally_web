import {
  CALENDAR_SOURCE_LABELS,
  LIQUIDITY_EXTRAS,
  LIQUIDITY_PERIODS,
  type LiquidityExtra,
  type LiquidityPeriod,
  Money,
  type NetWorthBreakdown,
  expectedIncome,
  expectedIncomeElsewhere,
  expectedIncomeTotal,
  liquidityExtraValue,
  liquidityOf,
  liquidityPeriodRange,
  t,
  today,
} from '@pfm/shared';
import { TriangleAlert } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { Card, CardHeader, MoneyText } from '../components/ui/Card';
import { segment, segmented } from '../components/ui/Filters';
import { ErrorState, Skeleton } from '../components/ui/States';
import { useCalendarRange, useNetWorth } from '../features/reports/hooks';
import { StatTile } from '../features/transactions/charts';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatDate } from '../lib/format';
import { formatMoney } from '../lib/money';
import { readStored, writeStored } from '../lib/storage';

/** What is added, the period and the money coming that is left out (remembered on this browser). */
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
const storedSkipped = (): Set<string> => {
  const v = readStored<unknown>(SKIPPED_KEY, []);
  return new Set(Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : []);
};

/**
 * /reports/liquidity — «صافي السيولة»: the money in the wallets after everything owed now (every credit-card
 * installment left, billed or not, and the debts), plus the money still coming in the period — the current month, two
 * or three, from the financial calendar: the salary, recurring income, an association's collection, certificate returns
 * and freelance payments not recorded yet, each with its own box — plus what the user ticks: loans owed to them, gold,
 * silver, stocks, certificates, savings clouds, and assets net of their installments left:
 *   wallets (+ card credit) + money coming − (card debt + debts) (+ the ticked extras) = the result.
 * The figures are the net worth's own parts (the app's «صافي الثروة»): nothing ticked and nothing coming is the monthly
 * report's «السيولة المتاحة», every extra is the net worth.
 */
export function LiquidityPage() {
  const q = useNetWorth();
  const [extras, setExtras] = useState<LiquidityExtra[]>(storedExtras);
  const [months, setMonths] = useState<LiquidityPeriod>(storedPeriod);
  const [skipped, setSkipped] = useState<Set<string>>(storedSkipped);
  const range = liquidityPeriodRange(today(), months);
  const cal = useCalendarRange(range.from, range.to);
  const toggle = (extra: LiquidityExtra, on: boolean) => {
    const next = LIQUIDITY_EXTRAS.filter((e) => (e === extra ? on : extras.includes(e)));
    setExtras(next);
    writeStored(EXTRAS_KEY, next);
  };
  const choosePeriod = (m: LiquidityPeriod) => {
    setMonths(m);
    writeStored(PERIOD_KEY, m);
  };
  // An unticked item stays unticked (its key is the record and its date); ones from past months are forgotten.
  const count = (key: string, on: boolean) => {
    const next = new Set(skipped);
    if (on) next.delete(key);
    else next.add(key);
    setSkipped(next);
    writeStored(
      SKIPPED_KEY,
      [...next].filter((k) => k.slice(-10) >= range.from),
    );
  };

  if (q.isPending || cal.isPending) return <Skeleton className="h-96" />;
  if (q.isError) return <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل البيانات')} onRetry={() => q.refetch()} />;

  const n = q.data;
  const c = n.currency;
  const b: NetWorthBreakdown = n.breakdown;
  const events = cal.data?.events ?? [];
  const coming = expectedIncome(events, range, c);
  const elsewhere = expectedIncomeElsewhere(events, range, c);
  const expected = expectedIncomeTotal(coming, skipped);
  const result = liquidityOf(b, extras, expected);
  const negative = Money.of(result).isNegative();
  const hasCardCredit = !Money.of(b.cardCredit).isZero();
  const withAssets = extras.includes('assets');
  const owed = Money.of(b.cardDebt).plus(b.debts).plus(withAssets ? b.assetInstallments : '0').toString();
  const have = extras.reduce((s, e) => s.plus(e === 'assets' ? b.assets : b[e]), Money.of(b.wallets).plus(b.cardCredit).plus(expected)).toString();
  const everything = extras.length === LIQUIDITY_EXTRAS.length && Money.of(expected).isZero();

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
        <p className="mt-1 text-xs text-slate-400">
          {t('الأرصدة حتى {0}، والفلوس الجاية لحد {1}', [formatDate(n.asOf), formatDate(range.to)])}
          {everything && <span> · {t('ده صافي ثروتك')}</span>}
        </p>
      </Card>

      <Card>
        <CardHeader title={t('الحسبة')} subtitle={t('اضغط على أي سطر علشان تشوف تفاصيله.')} />
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          <Line label={t('رصيد المحافظ')} hint={t('محافظك وحساباتك النشطة بعملة حسابك، من غير كروت الائتمان')} value={b.wallets} currency={c} to="/wallets" />
          {hasCardCredit && <Line label={t('رصيد دائن على البطاقات')} hint={t('مبالغ زيادة دفعتها للكروت، البنك مديون لك بيها')} value={b.cardCredit} currency={c} to="/credit-cards" />}
          {coming.length > 0 && <Line label={t('فلوس جاية لك')} hint={t('لحد {0}، من غير اللي شلت علامته', [formatDate(range.to)])} value={expected} currency={c} to="/calendar" />}
          <Line label={t('أقساط ومديونية الكريدت')} hint={t('كل اللي باقي على الكروت، حتى الأقساط اللي لسه ما نزلتش في الكشف')} value={Money.of(b.cardDebt).negated().toString()} currency={c} to="/credit-cards" />
          <Line label={t('الديون اللي عليك')} value={Money.of(b.debts).negated().toString()} currency={c} to="/debts" />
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
          <p className="px-5 pb-4 text-sm text-rose-600 dark:text-rose-400">
            {t('تعذر تحميل الفلوس الجاية — الناتج من غيرها.')}{' '}
            <button type="button" className="font-semibold underline" onClick={() => cal.refetch()}>
              {t('إعادة المحاولة')}
            </button>
          </p>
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
              <li key={e.key}>
                <label className="flex cursor-pointer items-start gap-3 px-5 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-brand-600" checked={!skipped.has(e.key)} onChange={(ev) => count(e.key, ev.target.checked)} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-bold text-slate-900 dark:text-white">{e.name || CALENDAR_SOURCE_LABELS[e.source]()}</span>
                    <span className="mt-0.5 block text-[11px] leading-4 text-slate-500">
                      {e.name ? `${CALENDAR_SOURCE_LABELS[e.source]()} · ` : ''}
                      {formatDate(e.date)}
                      {e.status === 'overdue' && <span className="font-semibold text-amber-700 dark:text-amber-400"> · {t('متأخر — لسه ما اتسجلش')}</span>}
                    </span>
                  </span>
                  <span className={cn('shrink-0 text-sm font-semibold', skipped.has(e.key) && 'line-through opacity-50')}>
                    <MoneyText value={e.amount ?? '0.00'} currency={c} signed colored />
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {elsewhere > 0 && <p className="px-5 pb-4 text-[11px] text-slate-500">{t('{0} بعملة تانية مش محسوبين هنا.', [elsewhere])}</p>}
      </Card>

      <Card>
        <CardHeader title={t('زوّد على الحسبة')} subtitle={t('علّم على اللي عايز تحسبه معاك. لو علّمت على كله الناتج بيبقى صافي ثروتك.')} />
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
        <StatTile label={t('عليك')} hint={withAssets ? t('الكريدت + الديون + أقساط الأصول') : t('الكريدت + الديون')}>
          <MoneyText value={owed} currency={c} />
        </StatTile>
      </div>

      <div className="flex items-start gap-2 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-800 ring-1 ring-amber-200/70 dark:bg-amber-950/30 dark:text-amber-200 dark:ring-amber-900/50">
        <TriangleAlert className="mt-0.5 size-4 shrink-0" />
        <p>{t('الفلوس اللي إنت مستلفها من حد تتسجل «دين». «السلفة» في التطبيق هي فلوس إنت مسلّفها لحد، ولو اتسجلت غلط هتتحسب لك مش عليك.')}</p>
      </div>
      <p className="text-xs leading-5 text-slate-500">
        {t('رصيد المحافظ + الفلوس الجاية في الفترة − (أقساط الكريدت + الديون) + اللي علّمت عليه = الناتج. الكريدت والديون بتتحسب كلها مهما كان ميعادها. من غير فلوس جاية ولا إضافات ده «السيولة المتاحة»، ومع كل الإضافات ده «صافي الثروة».')}
      </p>
    </div>
  );
}

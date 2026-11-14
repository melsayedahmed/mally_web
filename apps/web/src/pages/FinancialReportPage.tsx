import { formatPercent } from '@pfm/shared';
import {
  CASH_FLOW_LINE_LABELS,
  CASH_FLOW_SECTION_LABELS,
  type CashFlowSection,
  FINANCIAL_EXPENSE_KIND_LABELS,
  FINANCING_COST_LABELS,
  type FinancialHeadline,
  type FinancialReports,
  Money,
  t,
} from '@pfm/shared';
import { useState } from 'react';
import { Link } from 'react-router';
import { Badge, Card, CardHeader, MoneyText } from '../components/ui/Card';
import { ErrorState, SkeletonPage } from '../components/ui/States';
import { Explain, ReportsTabs } from '../features/reports/ReportsTabs';
import { CurrencyViewBar, useCurrencyView } from '../features/currency/view';
import { MoneyCurrency } from '../lib/currency';
import { type ReportScope, useFinancialReports, useMonthlyReport } from '../features/reports/hooks';
import { StatTile } from '../features/transactions/charts';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { DESKTOP_QUERY, useMediaQuery } from '../lib/media';
import { formatDate } from '../lib/format';
import { usePeriod } from '../state/period';
import { FirstUseHint } from '../features/hints/FirstUseHint';

const percent = (v: string | null) => formatPercent(v, { keepDecimals: true });

/**
 * Financial reports beside the monthly and annual ones (which keep their own
 * totals): real consumption, every expense by what it is, the true cash flow
 * of the cash wallets, the savings rate as today and corrected, and the cost
 * of financing and fees. Built on the server from the expense records' links;
 * the page only shows them, with what could not be classified in plain view.
 */
export function FinancialReportPage() {
  const { period } = usePeriod();
  const [scope, setScope] = useState<ReportScope>('month');
  const view = useCurrencyView();
  const q = useFinancialReports(period, scope, view.params);
  const monthly = useMonthlyReport(period, view.params);
  const r = q.data;

  if (q.isError) {
    return (
      <Card>
        <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل التقرير')} onRetry={() => q.refetch()} />
      </Card>
    );
  }
  return (
    <MoneyCurrency currency={r?.view?.currency ?? view.currency}>
      <div className={cn('flex flex-col gap-6 transition-opacity', q.isPlaceholderData && 'opacity-60')} data-financial-report>
        <ReportsTabs />
        <FirstUseHint id="reports" ready={!!r} />
        <CurrencyViewBar view={view} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">{t('التقارير المالية الدقيقة')}</h2>
          <div role="radiogroup" aria-label={t('مدة التقرير')} className="inline-flex rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
            {(['month', 'year'] as const).map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={scope === s}
                onClick={() => setScope(s)}
                className={cn('rounded-lg px-3 py-1.5 text-sm font-semibold', scope === s ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white' : 'text-slate-500')}
              >
                {s === 'month' ? t('الشهر المحدد') : t('السنة كاملة')}
              </button>
            ))}
          </div>
        </div>
        {!r ? <SkeletonPage stats={4} panels={2} /> : <Report r={r} netWorth={monthly.data?.money.netFinancialPosition ?? null} scope={scope} />}
      </div>
    </MoneyCurrency>
  );
}

function Report({ r, netWorth, scope }: { r: FinancialReports; netWorth: string | null; scope: ReportScope }) {
  const { consumption: c, accrual, cashFlow: cf, savingsRate: s, financingCosts: fc } = r;
  return (
    <>
      <p className="text-sm text-slate-500" dir="auto">
        {t('من {0} إلى {1}', [formatDate(r.range.start), formatDate(r.range.end)])}
      </p>
      {accrual.unknown.count > 0 && (
        <Card className="border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200" data-unknown-notice>
          {t('{0} مصروف لا يمكن معرفة أصله من روابطه (سجلات قديمة أو مستوردة) — معروضة كـ«غير مصنّف» ولم تُخمَّن.', [accrual.unknown.count])}{' '}
          <MoneyText value={accrual.unknown.amount} />
        </Card>
      )}

      <Headline h={r.headline} prev={r.previous} netWorth={netWorth} scope={scope} />

      <section aria-label={t('نسبة الادخار')} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <StatTile label={t('نسبة الادخار الحالية')} hint={t('(الدخل − كل المصروفات) ÷ الدخل — كما في التقرير الشهري')}>
          {percent(s.currentPercent)}
        </StatTile>
        <StatTile label={t('نسبة الادخار المصححة')} hint={s.incomplete ? t('تقديرية: توجد مصروفات غير مصنّفة') : t('(الدخل عدا استلام الجمعيات − المصروفات عدا أقساط الجمعيات) ÷ الدخل عدا استلام الجمعيات')}>
          <span className="inline-flex items-center gap-2">
            {percent(s.correctedPercent)}
            {s.incomplete && <Badge tone="warning">{t('غير مكتملة')}</Badge>}
          </span>
        </StatTile>
      </section>

      <Card>
        <CardHeader title={t('تقرير الاستهلاك')} subtitle={t('ما أنفقته فعلاً حسب التصنيف؛ أصل التقسيط في تاريخ الشراء، والفوائد والرسوم منفصلة.')} />
        <Table
          head={[t('التصنيف'), t('استهلاك'), t('أصل التقسيط'), t('الإجمالي')]}
          rows={c.byCategory.map((x) => [x.name, <MoneyText key="a" value={x.consumption} />, <MoneyText key="b" value={x.installmentPrincipal} />, <MoneyText key="c" value={x.total} />])}
          foot={[t('الإجمالي'), <MoneyText key="a" value={c.consumption} />, <MoneyText key="b" value={c.installmentPrincipal} />, <MoneyText key="c" value={c.total} />]}
        />
        {c.excluded.length > 0 && (
          <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500 dark:border-slate-800">
            {t('مستبعد من الاستهلاك:')}{' '}
            {c.excluded.map((k, i) => (
              <span key={k.kind}>
                {i > 0 && ' · '}
                {t(FINANCIAL_EXPENSE_KIND_LABELS[k.kind])} <MoneyText value={k.amount} />
              </span>
            ))}
          </p>
        )}
        <Explain>{t('الاستهلاك = المصروفات العادية + أصل مشتريات التقسيط (في تاريخ الشراء). لا تدخل أقساط الجمعيات (ادخار يعود عند الاستلام) ولا فوائد التقسيط ورسومه ولا فوائد الديون ولا الرسوم ولا المصروفات غير المصنّفة. أصل الديون والتحويلات والاستثمارات ليست مصروفات أصلاً. خطة تقسيط ملغاة لا يبقى لها مصروف.')}</Explain>
      </Card>

      <Card>
        <CardHeader title={t('المصروفات حسب طبيعتها (أساس الاستحقاق)')} subtitle={t('كل سجل مصروف في تاريخه الأصلي؛ المجموع يساوي إجمالي المصروفات المسجلة.')} />
        <Table
          head={[t('النوع'), t('العدد'), t('المبلغ')]}
          rows={accrual.kinds.filter((k) => k.count > 0).map((k) => [t(FINANCIAL_EXPENSE_KIND_LABELS[k.kind]), k.count, <MoneyText key="a" value={k.amount} />])}
          foot={[t('الإجمالي'), '', <MoneyText key="a" value={accrual.total} />]}
        />
        <Explain>{t('كل مصروف يُصنَّف مرة واحدة من السجل المرتبط به: رسوم تحويل، رسوم مصروف، تكلفة دين، فوائد أو مصاريف أو أصل تقسيط، قسط جمعية؛ وإلا فهو استهلاك. مصروف في تصنيف مالي بلا رابط يظهر «غير مصنّف» ولا يُخمَّن.')}</Explain>
      </Card>

      <Card data-cash-flow>
        <CardHeader title={t('التدفق النقدي الحقيقي')} subtitle={t('محافظ النقد فقط: التحويل بين محافظك لا يُحتسب، وشراء البطاقة يظهر عند سدادها.')} />
        <Table
          head={[t('البند'), t('داخل'), t('خارج')]}
          rows={(['operating', 'investing', 'financing', 'unclassified'] as CashFlowSection[]).flatMap((section) => {
            const own = cf.lines.filter((l) => l.section === section && l.count > 0);
            const total = cf.sections.find((x) => x.section === section)!;
            if (own.length === 0) return [];
            return [
              [<b key="s">{t(CASH_FLOW_SECTION_LABELS[section])}</b>, <MoneyText key="i" value={total.inflow} />, <MoneyText key="o" value={total.outflow} />],
              ...own.map((l) => [<span key="l" className="ps-4 text-slate-600 dark:text-slate-300">{t(CASH_FLOW_LINE_LABELS[l.line])}</span>, <MoneyText key="i" value={l.inflow} />, <MoneyText key="o" value={l.outflow} />]),
            ];
          })}
          foot={[t('صافي التدفق النقدي'), '', <MoneyText key="n" value={cf.net} colored />]}
        />
        <dl className="grid gap-2 border-t border-slate-100 px-5 py-3 text-xs text-slate-500 sm:grid-cols-2 dark:border-slate-800">
          <Note label={t('تحويلات بين محافظك (مستبعدة)')} value={cf.internalTransfers.amount} count={cf.internalTransfers.count} />
          <Note label={t('حركات دفاتر البطاقات (ليست نقداً)')} value={cf.cardLedger.amount} count={cf.cardLedger.count} />
          <Note label={t('أقساط سُددت من خارج التطبيق (بلا مصدر نقدي مسجل)')} value={cf.externalCardPayments.amount} count={cf.externalCardPayments.count} />
          <div data-reconciliation>
            <dt className="inline">{t('المطابقة مع حركات المحافظ:')} </dt>
            <dd className="inline">
              {cf.reconciliation.difference === '0.00' ? <Badge tone="success">{t('مطابق')}</Badge> : <Badge tone="danger">{t('فرق')} {cf.reconciliation.difference}</Badge>}
            </dd>
          </div>
        </dl>
        <Explain>{t('حركات محافظ النقد فقط، كل حركة في بند واحد: التشغيل (الدخل والاستهلاك والرسوم)، الاستثمار (الذهب والشهادات والمحافظ والسحابات)، التمويل (الديون والسلف وسداد البطاقات والجمعيات). شراء البطاقة لا يخرج نقداً؛ النقد هو سدادها. المطابقة: صافي التقرير = صافي حركات محافظ النقد.')}</Explain>
      </Card>

      <Card>
        <CardHeader title={t('تكلفة التمويل والرسوم')} subtitle={t('رسوم بيع الذهب مخصومة من حصيلة البيع وليست مصروفاً؛ تظهر هنا فقط ولا تُخصم مرتين.')} />
        <Table
          head={[t('البند'), t('العدد'), t('المبلغ')]}
          rows={fc.kinds.map((k) => [t(FINANCING_COST_LABELS[k.kind]), k.count, <MoneyText key="a" value={k.amount} />])}
          foot={[t('الإجمالي'), '', <MoneyText key="a" value={fc.total} />]}
        />
        <Explain>{t('فوائد ورسوم الديون من مصروف التكلفة المرتبط بكل سداد (الرسوم حسب السداد والباقي فوائد)؛ فوائد ومصاريف التقسيط ورسوم التحويل والمحافظ من مصروفاتها؛ مصاريف بيع الذهب والفضة من عملية البيع نفسها. السداد قبل إضافة الفوائد والرسوم يُعد أصلاً فقط.')}</Explain>
      </Card>
    </>
  );
}

const HEADLINE: { key: keyof Omit<FinancialHeadline, 'correctedSavingsPercent'>; label: string; hint: string; colored?: boolean; lowerIsBetter?: boolean }[] = [
  { key: 'income', label: 'الدخل', hint: 'سجلات الدخل، ومنها استلام الجمعيات — لا سحب استثمارات ولا ديون' },
  { key: 'consumption', label: 'الاستهلاك الفعلي', hint: 'مصروفات عادية وأصل مشتريات التقسيط، بلا جمعيات ولا فوائد ولا رسوم', lowerIsBetter: true },
  { key: 'obligations', label: 'الالتزامات المالية المدفوعة', hint: 'أصل الديون وفوائدها وسداد البطاقات وأقساط الجمعيات (نقداً)' },
  { key: 'investingNet', label: 'صافي حركات الاستثمار', hint: 'المسترد من الاستثمارات − المدفوع فيها؛ سالب = استثمرت أكثر', colored: true },
  { key: 'cashNet', label: 'صافي التدفق النقدي', hint: 'ما زاد أو نقص في محافظ النقد خلال الفترة', colored: true },
];

function Headline({ h, prev, netWorth, scope }: { h: FinancialHeadline; prev: FinancialHeadline | null; netWorth: string | null; scope: ReportScope }) {
  return (
    <section aria-label={t('الملخص')} className="grid grid-cols-2 gap-3 lg:grid-cols-3" data-headline>
      {HEADLINE.map((x) => (
        <StatTile key={x.key} label={t(x.label)} hint={<>{t(x.hint)}{prev && <Change now={h[x.key]} before={prev[x.key]} scope={scope} lowerIsBetter={x.lowerIsBetter} />}</>}>
          <MoneyText value={h[x.key]} colored={x.colored} />
        </StatTile>
      ))}
      <StatTile label={t('صافي الثروة')} hint={<>{t('اليوم، من التقرير الشهري — لا تتوفر قيم تاريخية')}{' · '}<Link className="font-semibold text-brand-600 hover:underline" to="/reports/monthly">{t('التفاصيل')}</Link></>}>
        {netWorth === null ? '—' : <MoneyText value={netWorth} colored={netWorth.startsWith('-')} />}
      </StatTile>
    </section>
  );
}

/** Change from the period before: the amount, coloured only where a direction is clearly better. */
function Change({ now, before, scope, lowerIsBetter }: { now: string; before: string; scope: ReportScope; lowerIsBetter?: boolean }) {
  const d = Money.of(now).minus(before);
  if (d.isZero()) return <span className="block">{scope === 'year' ? t('كالسنة السابقة') : t('كالشهر السابق')}</span>;
  const up = d.isPositive();
  const good = lowerIsBetter === undefined ? null : lowerIsBetter ? !up : up;
  return (
    <span className={cn('block font-semibold', good === true && 'text-emerald-600', good === false && 'text-rose-600')} data-change>
      {up ? '▲' : '▼'} <MoneyText value={d.abs().toString()} /> {scope === 'year' ? t('عن السنة السابقة') : t('عن الشهر السابق')}
    </span>
  );
}

function Note({ label, value, count }: { label: string; value: string; count: number }) {
  return (
    <div>
      <dt className="inline">{label}: </dt>
      <dd className="inline">
        <MoneyText value={value} /> ({count})
      </dd>
    </div>
  );
}

type Cell = React.ReactNode;

function Table({ head, rows, foot }: { head: string[]; rows: Cell[][]; foot: Cell[] }) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  // Phones and tablets: each row as a line — its first cell, then «column: value» for the others.
  if (!desktop) {
    const line = (r: Cell[], key: number | string, total = false) => (
      <li key={key} className={cn('flex flex-col gap-1 px-4 py-2.5', total && 'bg-slate-50/70 font-bold dark:bg-slate-800/40')}>
        <span className={cn('text-sm', total ? 'text-slate-900 dark:text-white' : 'font-semibold text-slate-800 dark:text-slate-100')}>{r[0]}</span>
        <span className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-slate-500">
          {r.slice(1).map((c, j) =>
            c === '' || c === null || c === undefined ? null : (
              <span key={j} className="inline-flex items-center gap-1">
                {head[j + 1]}: <span className="num font-semibold text-slate-800 dark:text-slate-100">{c}</span>
              </span>
            ),
          )}
        </span>
      </li>
    );
    return (
      <ul className="divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800">
        {rows.length === 0 ? <li className="px-4 py-4 text-center text-sm text-slate-500">{t('لا توجد حركات في هذه الفترة')}</li> : rows.map((r, i) => line(r, i))}
        {line(foot, 'total', true)}
      </ul>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-slate-500">
          <tr className="border-b border-slate-100 dark:border-slate-800">
            {head.map((h, i) => (
              <th key={i} className="px-5 py-2 text-start font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {rows.length === 0 ? (
            <tr>
              <td colSpan={head.length} className="px-5 py-4 text-center text-slate-500">
                {t('لا توجد حركات في هذه الفترة')}
              </td>
            </tr>
          ) : (
            rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={j} className="num px-5 py-2">
                    {c}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
        <tfoot>
          <tr className="border-t border-slate-200 font-bold dark:border-slate-700">
            {foot.map((c, j) => (
              <td key={j} className="num px-5 py-2">
                {c}
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

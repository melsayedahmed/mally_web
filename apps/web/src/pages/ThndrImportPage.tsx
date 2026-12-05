import { type ApiErrorBody, INVESTMENT_FEE_CATEGORY_LABELS, type ThndrBonus, type ThndrImportResult, type ThndrPlan, type ThndrPlanEntry, t, translateText } from '@pfm/shared';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, FileSpreadsheet, Plus, Trash2, TriangleAlert, Upload } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useParams } from 'react-router';
import { Button } from '../components/ui/Button';
import { Badge, Card, CardHeader, MoneyText } from '../components/ui/Card';
import { TextAreaField, TextField } from '../components/ui/Field';
import { ErrorState, SkeletonPage } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { INVESTMENTS_KEY, usePortfolio } from '../features/investments/hooks';
import { InvestmentSectionNav } from '../features/investments/section-nav';
import { formatPrice } from '../features/investments/ui';
import { ApiError, UNAUTHORIZED_EVENT, api } from '../lib/api';
import { cn } from '../lib/cn';
import { formatShortDate } from '../lib/format';

type Source = { kind: 'file'; file: File } | { kind: 'paste'; orders: string; transactions: string };

const TYPE_LABEL: Record<ThndrPlanEntry['type'], string> = { buy: t('شراء'), sell: t('بيع'), deposit: t('إيداع'), withdrawal: t('سحب'), dividend: t('توزيعات'), fee: t('رسوم') };
const STATUS: Record<ThndrPlanEntry['status'], { label: string; tone: 'success' | 'neutral' | 'info' }> = {
  new: { label: t('جديد'), tone: 'success' },
  existing: { label: t('مسجل يدويًا'), tone: 'neutral' },
  imported: { label: t('مستورد من قبل'), tone: 'info' },
};

async function send(portfolioId: number, source: Source, bonuses: ThndrBonus[], commit: boolean): Promise<ThndrImportResult> {
  if (source.kind === 'paste') return api.post<ThndrImportResult>(`/investments/portfolios/${portfolioId}/thndr/paste${commit ? '?commit=true' : ''}`, { orders: source.orders, transactions: source.transactions, bonuses });
  const q = new URLSearchParams({ fileName: source.file.name, ...(commit ? { commit: 'true' } : {}), ...(bonuses.length ? { bonuses: JSON.stringify(bonuses) } : {}) });
  const res = await fetch(`/api/investments/portfolios/${portfolioId}/thndr/file?${q}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: source.file, credentials: 'same-origin' });
  const body = (await res.json().catch(() => null)) as ({ data: ThndrImportResult } & Partial<ApiErrorBody>) | null;
  if (res.ok && body?.data) return body.data;
  if (res.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  throw new ApiError(body?.error?.message ? translateText(body.error.message) : t('حدث خطأ غير متوقع'), res.status, body?.error?.code ?? 'UNKNOWN');
}

/**
 * /investments/:id/thndr — import a Thndr statement (orders and cash movements) into a portfolio: preview exactly what
 * is recorded, the checks against the statement's own cash, then import everything in one step.
 */
export function ThndrImportPage() {
  const id = Number(useParams().id);
  const portfolio = usePortfolio(id);
  const toast = useToast();
  const qc = useQueryClient();
  const [mode, setMode] = useState<'file' | 'paste'>('file');
  const [file, setFile] = useState<File | null>(null);
  const [paste, setPaste] = useState({ orders: '', transactions: '' });
  const [bonuses, setBonuses] = useState<ThndrBonus[]>([]);
  const [plan, setPlan] = useState<ThndrPlan | null>(null);
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<ThndrImportResult | null>(null);

  const source: Source | null = mode === 'file' ? (file ? { kind: 'file', file } : null) : paste.orders.trim() || paste.transactions.trim() ? { kind: 'paste', ...paste } : null;
  const validBonuses = bonuses.filter((b) => b.symbol && b.date && /^\d+$/.test(b.shares) && Number(b.shares) > 0);
  const run = async (commit: boolean) => {
    if (!source) return;
    setBusy(commit ? 'import' : 'preview');
    setError(null);
    try {
      const r = await send(id, source, validBonuses, commit);
      setPlan(r.plan);
      if (commit) {
        setDone(r);
        void qc.invalidateQueries({ queryKey: [INVESTMENTS_KEY] });
        toast.success(t('تم استيراد {0} عملية', [r.recorded]));
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('تعذر التنفيذ'));
    } finally {
      setBusy(null);
    }
  };

  if (portfolio.isPending) return <SkeletonPage stats={3} panels={2} />;
  if (portfolio.isError) return <ErrorState message={portfolio.error instanceof ApiError ? portfolio.error.message : t('تعذر التحميل')} onRetry={() => void portfolio.refetch()} />;
  const name = portfolio.data.portfolio.name;
  const oversold = plan?.violations.filter((v) => v.symbol) ?? [];

  return (
    <div className="flex flex-col gap-5">
      <InvestmentSectionNav />
      <div>
        <p className="text-sm">
          <Link to={`/investments/${id}`} className="text-brand-700 hover:underline dark:text-brand-300">
            {name}
          </Link>
        </p>
        <h1 className="text-xl font-bold text-slate-900 dark:text-white">{t('استيراد كشف ثاندر')}</h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-500">
          {t('ارفع ملف الكشف (جدول الأوامر وجدول المعاملات) أو الصق الجدولين كما تنسخهما من ثاندر مباشرة — بالعربي أو الإنجليزي، بدون أي تعديل. تشوف كل اللي هيتسجل قبل الحفظ، والأرقام بتتطابق مع نقدية ثاندر نفسها. الملف بيتقري على الخادم ومش بيتحفظ ولا بيتبعت لأي جهة.')}
        </p>
      </div>

      <Card>
        <div className="flex flex-col gap-4 p-4 sm:p-5">
          <div role="tablist" className="flex gap-2 text-sm">
            {(['file', 'paste'] as const).map((k) => (
              <button key={k} role="tab" aria-selected={mode === k} type="button" onClick={() => (setMode(k), setPlan(null), setDone(null))} className={mode === k ? 'rounded-full bg-brand-600 px-3 py-1 text-white' : 'rounded-full bg-white px-3 py-1 ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-700'}>
                {k === 'file' ? t('رفع ملف') : t('لصق الجداول')}
              </button>
            ))}
          </div>
          {mode === 'file' ? (
            <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed border-slate-300 p-6 text-center text-sm text-slate-600 hover:border-brand-400 dark:border-slate-700 dark:text-slate-300">
              <FileSpreadsheet className="size-8 text-slate-400" aria-hidden />
              {file ? <span className="font-semibold" dir="auto">{file.name}</span> : t('اختر ملف Excel أو CSV فيه جدول «الأوامر» و«المعاملات»')}
              <input type="file" accept=".xlsx,.xls,.csv" className="sr-only" onChange={(e) => (setFile(e.target.files?.[0] ?? null), setPlan(null), setDone(null))} />
            </label>
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              <TextAreaField label={t('جدول الأوامر')} rows={6} dir="ltr" value={paste.orders} onChange={(e) => setPaste((p) => ({ ...p, orders: e.target.value }))} placeholder={t('الصق جدول الأوامر من ثاندر كما هو (مع صف العناوين): التاريخ، السهم، العملية، الحالة، الكمية، السعر، القيمة، رسوم التسوية، استرداد العمولة…')} />
              <TextAreaField label={t('جدول المعاملات')} rows={6} dir="ltr" value={paste.transactions} onChange={(e) => setPaste((p) => ({ ...p, transactions: e.target.value }))} placeholder={t('الصق جدول المعاملات من ثاندر كما هو (مع صف العناوين): التاريخ، نوع الحركة أو الوصف، المبلغ…')} />
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button icon={<Upload className="size-4" />} onClick={() => void run(false)} loading={busy === 'preview'} disabled={!source || busy !== null}>
              {t('معاينة')}
            </Button>
            {plan && !done && (
              <Button variant="success" onClick={() => void run(true)} loading={busy === 'import'} disabled={busy !== null || plan.violations.length > 0 || (plan.counts.new === 0 && plan.bonuses.length === 0)}>
                {t('استيراد {0} عملية', [plan.counts.new])}
              </Button>
            )}
          </div>
          {error && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:bg-rose-950/40 dark:text-rose-200">{error}</p>}
          {done && (
            <p className="flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100">
              <CheckCircle2 className="size-4" aria-hidden />
              {t('اتسجلت {0} عملية، واتضاف {1} سهم و{2} منحة.', [done.recorded, done.stocksAdded, done.bonusesAdded])}{' '}
              <Link to={`/investments/${id}`} className="font-semibold underline-offset-2 hover:underline">
                {t('افتح المحفظة')}
              </Link>
            </p>
          )}
        </div>
      </Card>

      {plan && (
        <>
          {plan.violations.length > 0 && (
            <Card className="ring-amber-300 dark:ring-amber-800">
              <CardHeader title={t('محتاج تكمّل قبل الاستيراد')} />
              <ul className="flex flex-col gap-2 px-4 pb-3 text-sm sm:px-5">
                {plan.violations.map((v, i) => (
                  <li key={i} className="flex gap-2 text-amber-900 dark:text-amber-100">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                    {v.message}
                  </li>
                ))}
              </ul>
              {oversold.length > 0 && (
                <BonusEditor
                  bonuses={bonuses}
                  setBonuses={setBonuses}
                  suggest={oversold.map((v) => v.symbol!).filter((s) => !bonuses.some((b) => b.symbol === s))}
                  onApply={() => void run(false)}
                  busy={busy === 'preview'}
                />
              )}
            </Card>
          )}
          <Summary plan={plan} />
          <Checks plan={plan} />
          {plan.issues.length > 0 && (
            <Card>
              <CardHeader title={t('ملاحظات على الصفوف ({0})', [plan.issues.length])} />
              <ul className="flex flex-col gap-1 px-4 pb-4 text-sm sm:px-5">
                {plan.issues.map((i, k) => (
                  <li key={k} className={i.level === 'skipped' ? 'text-rose-700 dark:text-rose-300' : 'text-slate-600 dark:text-slate-300'}>
                    {i.sheet === 'orders' ? t('الأوامر') : t('المعاملات')} · {t('صف {0}', [i.row])}: {i.message}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Entries entries={plan.entries} />
        </>
      )}
    </div>
  );
}

function BonusEditor({ bonuses, setBonuses, suggest, onApply, busy }: { bonuses: ThndrBonus[]; setBonuses: (b: ThndrBonus[]) => void; suggest: string[]; onApply: () => void; busy: boolean }) {
  const set = (i: number, k: keyof ThndrBonus, v: string) => setBonuses(bonuses.map((b, j) => (j === i ? { ...b, [k]: k === 'symbol' ? v.toUpperCase() : v } : b)));
  return (
    <div className="flex flex-col gap-3 border-t border-slate-100 px-4 py-4 dark:border-slate-800 sm:px-5">
      <p className="text-sm text-slate-600 dark:text-slate-300">{t('الكشف فيه أوامر بس، والأسهم المجانية (المنح) مش فيه. أدخل كل منحة: السهم، تاريخ إضافتها لحسابك، وعدد الأسهم اللي جاتلك — وهتتسجل مع الاستيراد.')}</p>
      {bonuses.map((b, i) => (
        <div key={i} className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:items-end">
          <TextField label={t('السهم')} dir="ltr" value={b.symbol} onChange={(e) => set(i, 'symbol', e.target.value)} />
          <TextField label={t('التاريخ')} type="date" value={b.date} onChange={(e) => set(i, 'date', e.target.value)} />
          <TextField label={t('عدد الأسهم المجانية')} inputMode="numeric" dir="ltr" value={b.shares} onChange={(e) => set(i, 'shares', e.target.value)} />
          <Button variant="secondary" icon={<Trash2 className="size-4" />} onClick={() => setBonuses(bonuses.filter((_, j) => j !== i))}>
            {t('حذف')}
          </Button>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        {suggest.map((s) => (
          <Button key={s} size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setBonuses([...bonuses, { symbol: s, date: '', shares: '' }])}>
            {t('منحة {0}', [s])}
          </Button>
        ))}
        {bonuses.length > 0 && (
          <Button size="sm" onClick={onApply} loading={busy}>
            {t('أعد المعاينة بالمنح')}
          </Button>
        )}
      </div>
    </div>
  );
}

function Summary({ plan }: { plan: ThndrPlan }) {
  const types = Object.entries(plan.counts.byType) as [ThndrPlanEntry['type'], number][];
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat label={t('هتتسجل')} emphasis>
        {plan.counts.new}
        <span className="block text-[11px] font-normal text-slate-500">{types.map(([k, n]) => `${TYPE_LABEL[k]} ${n}`).join(' · ')}</span>
      </Stat>
      <Stat label={t('موجودة بالفعل')}>
        {plan.counts.existing + plan.counts.imported}
        <span className="block text-[11px] font-normal text-slate-500">{t('{0} يدوي · {1} من استيراد سابق', [plan.counts.existing, plan.counts.imported])}</span>
      </Stat>
      <Stat label={t('أسهم جديدة للمحفظة')}>
        {plan.newStocks.length}
        <span className="block truncate text-[11px] font-normal text-slate-500" dir="ltr">
          {plan.newStocks.map((s) => s.symbol).join(', ')}
        </span>
      </Stat>
      <Stat label={t('نقدية المحفظة بعد الاستيراد')}>
        {plan.cashAfter !== null ? <MoneyText value={plan.cashAfter} /> : '—'}
        <span className="block text-[11px] font-normal text-slate-500">{t('الآن {0}', [formatPrice(plan.cashBefore)])}</span>
      </Stat>
    </div>
  );
}

function Stat({ label, children, emphasis = false }: { label: string; children: ReactNode; emphasis?: boolean }) {
  return (
    <div className={cn('min-w-0 rounded-xl px-3.5 py-3 ring-1 ring-inset', emphasis ? 'bg-brand-50/70 ring-brand-200/70 dark:bg-brand-500/10 dark:ring-brand-500/20' : 'bg-white/80 ring-slate-200/70 dark:bg-slate-900/60 dark:ring-slate-700/60')}>
      <p className="truncate text-xs text-slate-500">{label}</p>
      <div className="mt-1 text-lg font-bold text-slate-900 dark:text-white">{children}</div>
    </div>
  );
}

function Checks({ plan }: { plan: ThndrPlan }) {
  const c = plan.checks;
  const diff = Number(c.importedCash) - Number(c.statementCash);
  const rows: [string, ReactNode, boolean][] = [
    [t('الأوامر مطابقة لحركات النقدية في الكشف'), c.tradeMismatches.length ? t('{0} مطابقة · {1} مختلفة', [c.tradesMatched, c.tradeMismatches.length]) : t('{0} مطابقة', [c.tradesMatched]), c.tradeMismatches.length === 0],
    [
      c.refundSource === 'statement' ? t('استرداد العمولات (موزّع على الأوامر / في جدول المعاملات)') : t('استرداد العمولات (في الأوامر / في الكشف)'),
      `${formatPrice(c.refundsInOrders)} / ${formatPrice(c.refundsInStatement)}`,
      c.refundsInOrders === c.refundsInStatement || (c.refundSource === 'orders' && c.refundsInStatement === '0.00'),
    ],
    ...(c.refundsUnallocated && c.refundsUnallocated !== '0.00' ? ([[t('استرداد عمولة بدون أمر (لم يُستورد)'), formatPrice(c.refundsUnallocated), false]] as [string, ReactNode, boolean][]) : []),
    ...(c.notExecuted ? ([[t('أوامر غير منفذة (ملغاة أو مرفوضة أو مفتوحة) — لم تُستورد'), String(c.notExecuted), true]] as [string, ReactNode, boolean][]) : []),
    [t('النقدية حسب حركات ثاندر'), <MoneyText key="s" value={c.statementCash} />, true],
    [t('النقدية من العمليات المستوردة'), <MoneyText key="i" value={c.importedCash} />, Math.abs(diff) < 1],
    [t('في محفظة التوفير (خارج حساب الأسهم)'), <MoneyText key="v" value={c.savingsBalance} />, true],
  ];
  return (
    <Card>
      <CardHeader title={t('المطابقة مع الكشف')} subtitle={Math.abs(diff) < 0.005 ? t('النقدية مطابقة لثاندر بالضبط.') : t('الفرق {0} ج.م: تقريب ثاندر للقروش ({1}) وفروق القرش بين الأوامر وحركات النقدية.', [diff.toFixed(2), c.roundingNotRecorded])} />
      <dl className="divide-y divide-slate-100 dark:divide-slate-800">
        {rows.map(([label, value, good]) => (
          <div key={label} className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2 text-sm sm:px-5">
            <dt className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
              {good ? <CheckCircle2 className="size-3.5 text-emerald-600" aria-hidden /> : <TriangleAlert className="size-3.5 text-amber-600" aria-hidden />}
              {label}
            </dt>
            <dd className="font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      {c.tradeMismatches.length > 0 && (
        <ul className="px-4 pb-4 text-xs text-amber-800 dark:text-amber-200 sm:px-5">
          {c.tradeMismatches.slice(0, 20).map((m) => (
            <li key={`${m.date}${m.symbol}${m.side}`} dir="auto">
              {formatShortDate(m.date)} · {m.symbol} · {m.side === 'buy' ? t('شراء') : t('بيع')}: {t('الأوامر {0} والكشف {1}', [m.orders, m.statement])}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Entries({ entries }: { entries: ThndrPlanEntry[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? entries : entries.slice(0, 40);
  return (
    <Card>
      <CardHeader title={t('العمليات ({0})', [entries.length])} />
      <div className="overflow-x-auto">
        <table className="w-full min-w-[50rem] text-sm">
          <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/60">
            <tr>
              {[t('التاريخ'), t('النوع'), t('السهم'), t('الكمية × السعر'), t('المبلغ'), t('العمولة'), t('مرتبط بـ'), t('الحالة')].map((h) => (
                <th key={h} scope="col" className="px-3 py-2 text-start font-semibold">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {shown.map((e, i) => (
              <tr key={i} className={e.status !== 'new' ? 'text-slate-400' : undefined}>
                <td className="px-3 py-1.5 whitespace-nowrap">{formatShortDate(e.date)}</td>
                <td className="px-3 py-1.5">
                  {TYPE_LABEL[e.type]}
                  {e.feeCategory && <span className="block text-[11px] text-slate-500">{INVESTMENT_FEE_CATEGORY_LABELS[e.feeCategory]}</span>}
                </td>
                <td className="px-3 py-1.5" dir="ltr">
                  {e.symbol ?? (e.type === 'dividend' ? t('غير محددة') : '—')}
                </td>
                <td className="num px-3 py-1.5" dir="ltr">
                  {e.quantity ? `${e.quantity} × ${e.unitPrice}` : '—'}
                </td>
                <td className="num px-3 py-1.5">{formatPrice(e.amount)}</td>
                <td className="num px-3 py-1.5" title={e.refund && e.refund !== '0.00' ? t('رسوم التسوية {0} − استرداد {1}', [e.commission ?? '', e.refund]) : undefined}>
                  {e.quantity ? formatPrice(e.fees) : '—'}
                  {e.refund && e.refund !== '0.00' && <span className="block text-[11px] text-slate-500">{t('{0} − {1}', [formatPrice(e.commission ?? '0'), formatPrice(e.refund)])}</span>}
                </td>
                <td className="px-3 py-1.5 text-[11px] text-slate-500">
                  {e.links && (e.links.cash.length > 0 || e.links.refunds.length > 0)
                    ? [e.links.cash.length ? t('معاملات: صف {0}', [e.links.cash.join('، ')]) : null, e.links.refunds.length ? t('استرداد: صف {0}', [e.links.refunds.join('، ')]) : null].filter(Boolean).join(' · ')
                    : e.sheet === 'transactions'
                      ? t('معاملات: صف {0}', [e.row])
                      : '—'}
                  {e.orderId && <span className="block" dir="ltr">#{e.orderId}</span>}
                </td>
                <td className="px-3 py-1.5">
                  <Badge tone={STATUS[e.status].tone}>{STATUS[e.status].label}</Badge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {entries.length > 40 && (
        <div className="p-3 text-center">
          <Button size="sm" variant="secondary" onClick={() => setAll((a) => !a)}>
            {all ? t('عرض أقل') : t('عرض الكل ({0})', [entries.length])}
          </Button>
        </div>
      )}
    </Card>
  );
}

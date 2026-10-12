import { type InvestmentTransaction, type InvestmentTxType, formatMoney } from '@pfm/shared';
import { ArrowDownToLine, ArrowUpFromLine, BellPlus, Coins, FileBarChart, LineChart, MoreHorizontal, Receipt, RotateCcw, Settings2, ShoppingCart, Tag, TrendingDown } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { Button } from '../components/ui/Button';
import { Badge, MoneyText } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { segment, segmented } from '../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { AssetFormModal, FundingModeModal, PortfolioFormModal, PriceModal, ReverseModal, TransactionModal, ValuationModal, ValuationModeModal } from '../features/investments/forms';
import { AlertModal, AlertsPanel } from '../features/investments/alerts';
import { AllocationSection } from '../features/investments/allocation';
import { CorporateActionsPanel } from '../features/investments/corporate-actions';
import { PerformanceAnalysisPanel } from '../features/investments/analysis';
import { DividendsPanel } from '../features/investments/dividends';
import { JournalPanel } from '../features/investments/journal';
import { NewsPanel } from '../features/investments/news';
import { RebalancePanel } from '../features/investments/rebalance';
import { WhatIfPanel } from '../features/investments/simulator';
import { type HoldingAction, HoldingDetails, HoldingsTable } from '../features/investments/holdings';
import { useAlerts, useInvestmentMutations, useInvestments, usePortfolio } from '../features/investments/hooks';
import { PerformanceSummary } from '../features/investments/summary';
import { InvestmentSectionNav } from '../features/investments/section-nav';
import { TransactionsTable } from '../features/investments/transactions';
import { ActionsMenu, FundingBadge, FundingExplainer, MarketStatusLine, MarketStatusNote, PortfolioSwitcher, PriceText, ValuationBadge } from '../features/investments/ui';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatShortDate } from '../lib/format';

type Dialog =
  | { type: 'tx'; txType: InvestmentTxType; assetId?: number }
  | { type: 'correct'; tx: InvestmentTransaction }
  | { type: 'reverse'; tx: InvestmentTransaction }
  | { type: 'asset'; assetId?: number }
  | { type: 'details'; assetId: number }
  | { type: 'alert'; assetId?: number }
  | { type: 'price'; assetId?: number }
  | { type: 'valuation' }
  | { type: 'edit' }
  | { type: 'new' }
  | { type: 'funding' }
  | { type: 'valuationMode' }
  | { type: 'delete' }
  | { type: 'deleteValuation'; id: number; date: string };

const TABS = ['history', 'dividends', 'actions', 'journal', 'alerts', 'performance', 'whatif', 'rebalance', 'news', 'prices', 'settings'] as const;
type Tab = (typeof TABS)[number];

function PageSkeleton() {
  return (
    <div className="flex flex-col gap-5" aria-busy="true" aria-label="جارٍ تحميل المحفظة">
      <Skeleton className="h-11" />
      <Skeleton className="h-44 rounded-2xl" />
      <div className="rounded-2xl bg-white p-4 ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
        <Skeleton className="mb-4 h-9 w-72" />
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="mb-2 h-12" />
        ))}
      </div>
    </div>
  );
}

/**
 * /investments/:id — one portfolio: the performance summary, then the
 * holdings table (every stock of the portfolio, one row each) as the
 * centrepiece, allocation and concentration, and tabs for the transaction
 * history, dividends, the decision journal, price alerts, performance and
 * risk, what-if scenarios, rebalancing, news, prices and settings (the open
 * tab is in the URL: ?tab=…).
 */
export function InvestmentDetailPage() {
  const id = Number(useParams().id);
  const q = usePortfolio(id);
  const all = useInvestments();
  const alerts = useAlerts(Number.isInteger(id) ? id : undefined);
  const navigate = useNavigate();
  const toast = useToast();
  const { setStatus, removePortfolio, removeValuation } = useInvestmentMutations();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [params, setParams] = useSearchParams();
  const tab: Tab = (TABS as readonly string[]).includes(params.get('tab') ?? '') ? (params.get('tab') as Tab) : 'history';
  const setTab = (t: Tab) => setParams((p) => (t === 'history' ? p.delete('tab') : p.set('tab', t), p), { replace: true });
  // Cross-links: a journal note for a transaction / stock, or the history of one stock.
  const [journalFor, setJournalFor] = useState<{ transactionId?: number; assetId?: number; filterAsset?: number } | null>(null);
  const [historyAsset, setHistoryAsset] = useState<number | null>(null);
  const close = () => setDialog(null);

  if (q.isPending) return <PageSkeleton />;
  if (q.isError)
    return (
      <div className="rounded-2xl bg-white ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
        <ErrorState message={q.error instanceof ApiError ? q.error.message : 'تعذر تحميل المحفظة'} onRetry={() => q.refetch()} />
      </div>
    );
  const d = q.data;
  const f = d.figures;
  const active = d.portfolio.status === 'active';
  const byHoldings = d.portfolio.valuationMode === 'holdings';
  const openCount = d.holdings.filter((h) => h.open).length;
  const failMsg = (err: unknown) => toast.error(err instanceof ApiError ? err.message : 'تعذر التنفيذ');
  const alertCounts = new Map<number, number>();
  for (const a of alerts.data ?? []) if (a.status === 'active') alertCounts.set(a.assetId, (alertCounts.get(a.assetId) ?? 0) + 1);
  const triggeredAlerts = (alerts.data ?? []).filter((a) => a.status === 'triggered').length;

  const onHolding = (a: HoldingAction) => {
    if (a.type === 'addStock') return setDialog({ type: 'asset' });
    if (a.type === 'details') return setDialog({ type: 'details', assetId: a.assetId });
    if (a.type === 'price') return setDialog({ type: 'price', assetId: a.assetId });
    if (a.type === 'edit') return setDialog({ type: 'asset', assetId: a.assetId });
    if (a.type === 'alert') return setDialog({ type: 'alert', assetId: a.assetId });
    setDialog({ type: 'tx', txType: a.type, assetId: a.assetId });
  };

  const more = [
    { key: 'deposit', label: 'إضافة رأس مال', icon: <ArrowDownToLine />, onSelect: () => setDialog({ type: 'tx', txType: 'deposit' }) },
    { key: 'withdrawal', label: 'سحب من المحفظة', icon: <ArrowUpFromLine />, onSelect: () => setDialog({ type: 'tx', txType: 'withdrawal' }) },
    { key: 'dividend', label: 'تسجيل توزيعات', icon: <Coins />, onSelect: () => setDialog({ type: 'tx', txType: 'dividend' }), disabled: !d.assets.length },
    { key: 'price', label: 'تحديث سعر', icon: <Tag />, onSelect: () => setDialog({ type: 'price' }), disabled: !d.assets.length },
    ...(byHoldings ? [] : [{ key: 'valuation', label: 'تسجيل قيمة المحفظة', icon: <LineChart />, onSelect: () => setDialog({ type: 'valuation' }) }]),
    { key: 'fee', label: 'رسوم أو ضريبة', icon: <Receipt />, onSelect: () => setDialog({ type: 'tx', txType: 'fee' }) },
    { key: 'alert', label: 'تنبيه سعر', icon: <BellPlus />, onSelect: () => setDialog({ type: 'alert' }), disabled: !d.assets.length },
    { key: 'realized', label: 'تقرير الأرباح المحققة', icon: <FileBarChart />, onSelect: () => navigate(`/investments/realized?portfolio=${d.portfolio.id}`) },
    { key: 'settings', label: 'إعدادات المحفظة', icon: <Settings2 />, onSelect: () => setTab('settings') },
  ];

  const tabs: { key: Tab; label: string }[] = [
    { key: 'history', label: `العمليات (${d.transactions.filter((t) => !t.reversedAt).length})` },
    { key: 'dividends', label: 'التوزيعات' },
    { key: 'actions', label: 'الإجراءات المؤسسية' },
    { key: 'journal', label: 'سجل القرارات' },
    { key: 'alerts', label: triggeredAlerts ? `التنبيهات (${triggeredAlerts} تحقق)` : 'التنبيهات' },
    { key: 'performance', label: 'الأداء والمخاطر' },
    { key: 'whatif', label: 'ماذا لو؟' },
    { key: 'rebalance', label: 'إعادة التوازن' },
    { key: 'news', label: 'الأخبار' },
    { key: 'prices', label: byHoldings ? 'الأسعار' : 'الأسعار والتقييمات' },
    { key: 'settings', label: 'الإعدادات' },
  ];
  const editing = dialog?.type === 'asset' && dialog.assetId ? d.assets.find((a) => a.id === dialog.assetId) : undefined;

  return (
    <div className="flex flex-col gap-5">
      <InvestmentSectionNav />
      {all.data ? <PortfolioSwitcher portfolios={all.data.portfolios} currentId={d.portfolio.id} onAdd={() => setDialog({ type: 'new' })} /> : <Skeleton className="h-11" />}

      <section aria-label={`ملخص أداء ${d.portfolio.name}`} className="rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 sm:p-6 dark:bg-slate-900 dark:ring-slate-800">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-bold text-slate-900 dark:text-white">{d.portfolio.name}</h2>
            <div className="mt-1 flex flex-wrap gap-1.5">
              <FundingBadge mode={d.portfolio.fundingMode} />
              <ValuationBadge mode={d.portfolio.valuationMode} />
              {!active && <Badge tone="neutral">مؤرشفة</Badge>}
              {d.linkedWallets.map((w) => (
                <Badge key={w.id} tone="brand" dot={false}>
                  مرتبطة بـ {w.name}
                </Badge>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {active ? (
              <>
                <Button size="sm" icon={<ShoppingCart className="size-4" />} onClick={() => setDialog(d.assets.length ? { type: 'tx', txType: 'buy' } : { type: 'asset' })}>
                  شراء
                </Button>
                <Button size="sm" variant="secondary" icon={<TrendingDown className="size-4" />} disabled={!openCount} onClick={() => setDialog({ type: 'tx', txType: 'sell' })}>
                  بيع
                </Button>
                <ActionsMenu
                  label="إجراءات أخرى للمحفظة"
                  actions={more}
                  trigger={
                    <>
                      <MoreHorizontal className="size-4" aria-hidden /> المزيد
                    </>
                  }
                />
              </>
            ) : (
              <Button size="sm" variant="secondary" onClick={() => setStatus.mutateAsync({ id: d.portfolio.id, status: 'active' }).catch(failMsg)}>
                إعادة تفعيل
              </Button>
            )}
          </div>
        </div>
        <PerformanceSummary detail={d} />
      </section>

      <HoldingsTable detail={d} onAction={onHolding} alertCounts={alertCounts} />
      <MarketStatusLine market={d.market} />
      <AllocationSection detail={d} />

      <section aria-label="سجل المحفظة وإعداداتها" className="rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
        <div className="overflow-x-auto border-b border-slate-100 px-4 py-3 sm:px-5 dark:border-slate-800">
          <div role="tablist" aria-label="أقسام المحفظة" className={cn(segmented, 'w-max')}>
            {tabs.map((t) => (
              <button key={t.key} type="button" role="tab" id={`tab-${t.key}`} aria-selected={tab === t.key} aria-controls={`panel-${t.key}`} onClick={() => setTab(t.key)} className={cn(segment(tab === t.key), 'whitespace-nowrap px-3 py-1.5')}>
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
          {tab === 'history' && (
            <div className="pb-2">
              <TransactionsTable
                key={historyAsset ?? 'all'}
                detail={d}
                initialAssetId={historyAsset}
                onJournal={(t) => (setJournalFor({ transactionId: t.id }), setTab('journal'))}
                onRecord={() => setDialog(d.assets.length ? { type: 'tx', txType: 'buy' } : { type: 'tx', txType: 'deposit' })}
                onReverse={(tx) => setDialog({ type: 'reverse', tx })}
                onCorrect={(tx) => setDialog({ type: 'correct', tx })}
              />
            </div>
          )}
          {tab === 'dividends' && <DividendsPanel detail={d} />}
          {tab === 'actions' && <CorporateActionsPanel portfolioId={d.portfolio.id} embedded />}
          {tab === 'journal' && (
            <JournalPanel
              key={JSON.stringify(journalFor)}
              detail={d}
              initial={journalFor}
              onOpenStock={(assetId) => setDialog({ type: 'details', assetId })}
              onOpenTransaction={(assetId) => (setHistoryAsset(assetId), setTab('history'))}
            />
          )}
          {tab === 'whatif' && <WhatIfPanel detail={d} />}
          {tab === 'rebalance' && <RebalancePanel detail={d} />}
          {tab === 'news' && <NewsPanel detail={d} />}
          {tab === 'alerts' && (
            <div className="pb-2">
              <AlertsPanel detail={d} />
            </div>
          )}
          {tab === 'performance' && <PerformanceAnalysisPanel detail={d} />}
          {tab === 'prices' && (
            <div className="flex flex-col gap-4 p-4 sm:p-5">
              <MarketStatusNote market={d.market} />
              {!byHoldings && (
                <div>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">التقييمات اليدوية</h3>
                    {active && (
                      <Button size="sm" variant="secondary" icon={<LineChart className="size-4" />} onClick={() => setDialog({ type: 'valuation' })}>
                        تسجيل قيمة
                      </Button>
                    )}
                  </div>
                  {d.valuations.length === 0 ? (
                    <EmptyState compact icon={<LineChart />} title="لا توجد تقييمات بعد" />
                  ) : (
                    <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                      {d.valuations.map((v) => (
                        <li key={v.id} className="flex items-center gap-3 py-2.5 text-sm">
                          <div className="min-w-0 flex-1">
                            <p className="font-semibold">{formatShortDate(v.valuationDate)}</p>
                            {v.note && <p className="truncate text-xs text-slate-500">{v.note}</p>}
                          </div>
                          <MoneyText value={v.value} className="font-semibold" />
                          <Button size="icon-sm" variant="ghost" aria-label="حذف التقييم" onClick={() => setDialog({ type: 'deleteValuation', id: v.id, date: v.valuationDate })}>
                            <RotateCcw className="size-4" />
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              <div>
                <h3 className="mb-1 text-sm font-bold text-slate-800 dark:text-slate-100">الأسعار اليدوية المسجلة</h3>
                {d.prices.length === 0 ? (
                  <EmptyState compact icon={<Tag />} title="لا توجد أسعار يدوية" />
                ) : (
                  <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                    {d.prices.map((p) => (
                      <li key={p.id} className="flex items-center gap-3 py-2.5 text-sm">
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-semibold">{d.assets.find((a) => a.id === p.assetId)?.name}</p>
                          <p className="text-xs text-slate-500">
                            {formatShortDate(p.priceDate)}
                            {p.note ? ` · ${p.note}` : ''}
                          </p>
                        </div>
                        <PriceText value={p.price} className="font-semibold" />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
          {tab === 'settings' && (
            <div className="flex flex-col gap-3 p-4 sm:p-5">
              {d.portfolio.description && <p className="text-sm text-slate-600 dark:text-slate-300">{d.portfolio.description}</p>}
              <FundingExplainer mode={d.portfolio.fundingMode} />
              <p className="text-xs text-slate-500">
                صافي رأس المال: أُضيف {formatMoney(f.contributions)} · سُحب {formatMoney(f.withdrawals)}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => setDialog({ type: 'edit' })}>
                  تعديل الاسم والوصف
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setDialog({ type: 'funding' })}>
                  {d.portfolio.fundingMode === 'standalone' ? 'ربط بمحفظة' : 'جعلها مستقلة'}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setDialog({ type: 'valuationMode' })}>
                  {byHoldings ? 'التحويل للتقييم اليدوي' : 'التحويل للقيمة من الأسهم'}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setStatus.mutateAsync({ id: d.portfolio.id, status: active ? 'archived' : 'active' }).catch(failMsg)}>
                  {active ? 'أرشفة' : 'إعادة تفعيل'}
                </Button>
                <Button size="sm" variant="ghost" className="text-rose-600" onClick={() => setDialog({ type: 'delete' })}>
                  حذف
                </Button>
              </div>
            </div>
          )}
        </div>
      </section>

      {dialog?.type === 'details' && <HoldingDetails detail={d} assetId={dialog.assetId} onAction={onHolding} onClose={close} />}
      {dialog?.type === 'alert' && <AlertModal detail={d} assetId={dialog.assetId} onClose={close} />}
      {dialog?.type === 'tx' && <TransactionModal detail={d} initialType={dialog.txType} assetId={dialog.assetId} onClose={close} />}
      {dialog?.type === 'correct' && <TransactionModal detail={d} correcting={dialog.tx} onClose={close} />}
      {dialog?.type === 'reverse' && <ReverseModal tx={dialog.tx} onClose={close} />}
      {dialog?.type === 'asset' && <AssetFormModal detail={d} asset={editing} onClose={close} onAdded={(assetId) => setDialog({ type: 'tx', txType: 'buy', assetId })} />}
      {dialog?.type === 'price' && <PriceModal detail={d} assetId={dialog.assetId} onClose={close} />}
      {dialog?.type === 'valuation' && <ValuationModal detail={d} onClose={close} />}
      {dialog?.type === 'edit' && <PortfolioFormModal portfolio={d.portfolio} onClose={close} />}
      {dialog?.type === 'new' && <PortfolioFormModal onClose={close} onSaved={(n) => navigate(`/investments/${n.portfolio.id}`)} />}
      {dialog?.type === 'funding' && <FundingModeModal detail={d} onClose={close} />}
      {dialog?.type === 'valuationMode' && <ValuationModeModal detail={d} onClose={close} />}
      <ConfirmDialog
        open={dialog?.type === 'deleteValuation'}
        title="حذف التقييم؟"
        message={dialog?.type === 'deleteValuation' ? `يُحذف تقييم ${formatShortDate(dialog.date)} (ويبقى محفوظاً في سجل التعديلات).` : ''}
        confirmLabel="حذف"
        busy={removeValuation.isPending}
        onCancel={close}
        onConfirm={() => dialog?.type === 'deleteValuation' && removeValuation.mutateAsync(dialog.id).then(close, (err: unknown) => (close(), failMsg(err)))}
      />
      <ConfirmDialog
        open={dialog?.type === 'delete'}
        title={`حذف ${d.portfolio.name}؟`}
        message={
          d.linkedWallets.length
            ? 'لهذه المحفظة حركات مرتبطة بمحافظك، لذلك لا يمكن حذفها. اعكس تلك الحركات أولاً أو استخدم الأرشفة.'
            : 'تُحذف المحفظة وكل عملياتها وأسعارها وتقييماتها نهائياً. لا يتأثر أي رصيد في محافظك.'
        }
        confirmLabel="حذف نهائياً"
        busy={removePortfolio.isPending}
        onCancel={close}
        onConfirm={() =>
          removePortfolio.mutateAsync(d.portfolio.id).then(
            () => {
              toast.success('تم حذف المحفظة');
              navigate('/investments');
            },
            (err: unknown) => {
              close();
              failMsg(err);
            },
          )
        }
      />
    </div>
  );
}

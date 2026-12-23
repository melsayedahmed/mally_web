import { AccountBreakdown, SettlementStrip } from '../features/investments/account';
import { INVESTMENT_TX_LABELS, type InvestmentPriceRecord, type InvestmentTransaction, type InvestmentTxType, type InvestmentValuation } from '@pfm/shared';
import { formatMoney } from '../lib/money';
import { ArrowDownToLine, ArrowUpFromLine, BellPlus, Coins, FileBarChart, FileSpreadsheet, History, LineChart, MoreHorizontal, Pencil, Receipt, Settings2, ShoppingCart, Tag, Trash2, TrendingDown, Undo2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { Button } from '../components/ui/Button';
import { Badge, MoneyText } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { segment, segmented } from '../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { AssetFormModal, FeeCategoryModal, NotesModal, PortfolioFormModal, PriceModal, ReverseModal, TransactionModal, ValuationModal, ValuationModeModal } from '../features/investments/forms';
import { AlertModal, AlertsPanel } from '../features/investments/alerts';
import { AllocationSection } from '../features/investments/allocation';
import { CloudsPanel } from '../features/investments/clouds';
import { CorporateActionsPanel } from '../features/investments/corporate-actions';
import { PerformanceAnalysisPanel } from '../features/investments/analysis';
import { DividendsPanel } from '../features/investments/dividends';
import { JournalPanel } from '../features/investments/journal';
import { NewsPanel } from '../features/investments/news';
import { RebalancePanel } from '../features/investments/rebalance';
import { WhatIfPanel } from '../features/investments/simulator';
import { type HistoryTarget, HistoryModal } from '../features/investments/history';
import { type HoldingAction, HoldingDetails, HoldingsTable } from '../features/investments/holdings';
import { useAlerts, useInvestmentMutations, useInvestments, usePortfolio } from '../features/investments/hooks';
import { PerformanceSummary } from '../features/investments/summary';
import { PendingOrdersPanel, usePendingOrders } from '../features/investments/pending-orders';
import { PerformanceSettings } from '../features/investments/performance-settings';
import { InvestmentSectionNav } from '../features/investments/section-nav';
import { PORTFOLIO_TAB_GROUPS, type PortfolioTab, groupOfTab, tabFromParam } from '../features/investments/tabs';
import { TransactionsTable } from '../features/investments/transactions';
import { ActionsMenu, FundingExplainer, MarketStatusLine, MarketStatusNote, PortfolioSwitcher, PriceText, ValuationBadge } from '../features/investments/ui';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatShortDate } from '../lib/format';
import { priceStamp } from '../features/investments/price-stamp';
import { RecordedPrices } from '../features/investments/recorded-prices';
import { t as tl } from '@pfm/shared';

type Dialog =
  | { type: 'tx'; txType: InvestmentTxType; assetId?: number }
  | { type: 'correct'; tx: InvestmentTransaction }
  | { type: 'reverse'; tx: InvestmentTransaction }
  | { type: 'notes'; tx: InvestmentTransaction }
  | { type: 'fee-category'; tx: InvestmentTransaction }
  | { type: 'asset'; assetId?: number }
  | { type: 'details'; assetId: number }
  | { type: 'alert'; assetId?: number }
  | { type: 'price'; assetId?: number; record?: InvestmentPriceRecord }
  | { type: 'deletePrice'; record: InvestmentPriceRecord }
  | { type: 'deleteAsset'; assetId: number }
  | { type: 'valuation'; record?: InvestmentValuation }
  | { type: 'edit' }
  | { type: 'new' }
  | { type: 'valuationMode' }
  | { type: 'delete' }
  | { type: 'deleteValuation'; id: number; date: string }
  | { type: 'history'; target: HistoryTarget };

type Tab = PortfolioTab;

function PageSkeleton() {
  return (
    <div className="flex flex-col gap-5" aria-busy="true" aria-label={tl('جارٍ تحميل المحفظة')}>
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
 * centrepiece, allocation and concentration, and the portfolio's sections in
 * three groups — activity (transactions, dividends, corporate actions,
 * clouds), analysis (performance and risk, alerts, rebalancing, what-if,
 * decision journal, news) and setup (prices, valuations, settings). The open
 * tab is in the URL: ?tab=….
 */
export function InvestmentDetailPage() {
  const id = Number(useParams().id);
  const q = usePortfolio(id);
  const all = useInvestments();
  const alerts = useAlerts(Number.isInteger(id) ? id : undefined);
  const pendingOrders = usePendingOrders({ portfolioId: id });
  const navigate = useNavigate();
  const toast = useToast();
  const { setStatus, setSettlementDays, removePortfolio, removeValuation, removePrice, removeAsset } = useInvestmentMutations();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [params, setParams] = useSearchParams();
  const tab: Tab = tabFromParam(params.get('tab'));
  const setTab = (t: Tab) => setParams((p) => (t === 'history' ? p.delete('tab') : p.set('tab', t), p), { replace: true });
  // Cross-links: a journal note for a transaction / stock, or the history of one stock.
  const [journalFor, setJournalFor] = useState<{ transactionId?: number; assetId?: number; filterAsset?: number } | null>(null);
  const [historyAsset, setHistoryAsset] = useState<number | null>(null);
  const close = () => setDialog(null);
  // ?action=buy|sell|dividend|price|deposit (from the quick actions) opens that form once, then leaves the URL.
  const action = params.get('action');
  const ready = q.data?.portfolio.status === 'active';
  const hasAssets = Boolean(q.data?.assets.length);
  // Stocks priced by hand (a listed stock's price arrives automatically).
  const typedAssets = Boolean(q.data?.assets.some((a) => !a.autoPrices));
  useEffect(() => {
    if (!action || !ready) return;
    if (action === 'buy') setDialog(hasAssets ? { type: 'tx', txType: 'buy' } : { type: 'asset' });
    else if (action === 'sell' || action === 'dividend' || action === 'deposit') setDialog({ type: 'tx', txType: action });
    else if (action === 'price') setDialog(typedAssets ? { type: 'price' } : hasAssets ? null : { type: 'asset' });
    setParams((p) => (p.delete('action'), p), { replace: true });
  }, [action, ready, hasAssets, typedAssets, setParams]);

  if (q.isPending) return <PageSkeleton />;
  if (q.isError)
    return (
      <div className="rounded-2xl bg-white ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
        <ErrorState message={q.error instanceof ApiError ? q.error.message : tl('تعذر تحميل المحفظة')} onRetry={() => q.refetch()} />
      </div>
    );
  const d = q.data;
  const f = d.figures;
  const active = d.portfolio.status === 'active';
  const byHoldings = d.portfolio.valuationMode === 'holdings';
  const openCount = d.holdings.filter((h) => h.open).length;
  const failMsg = (err: unknown) => toast.error(err instanceof ApiError ? err.message : tl('تعذر التنفيذ'));
  const alertCounts = new Map<number, number>();
  for (const a of alerts.data ?? []) if (a.status === 'active') alertCounts.set(a.assetId, (alertCounts.get(a.assetId) ?? 0) + 1);
  const triggeredAlerts = (alerts.data ?? []).filter((a) => a.status === 'triggered').length;
  const openOrders = (pendingOrders.data ?? []).filter((o) => o.status === 'pending');
  const nearOrders = openOrders.filter((o) => o.near).length;

  const onHolding = (a: HoldingAction) => {
    if (a.type === 'addStock') return setDialog({ type: 'asset' });
    if (a.type === 'details') return setDialog({ type: 'details', assetId: a.assetId });
    if (a.type === 'price') return setDialog({ type: 'price', assetId: a.assetId });
    if (a.type === 'edit') return setDialog({ type: 'asset', assetId: a.assetId });
    if (a.type === 'delete') return setDialog({ type: 'deleteAsset', assetId: a.assetId });
    if (a.type === 'alert') return setDialog({ type: 'alert', assetId: a.assetId });
    setDialog({ type: 'tx', txType: a.type, assetId: a.assetId });
  };

  const more = [
    { key: 'deposit', label: tl('إضافة رأس مال'), icon: <ArrowDownToLine />, onSelect: () => setDialog({ type: 'tx', txType: 'deposit' }) },
    { key: 'withdrawal', label: tl('سحب من المحفظة'), icon: <ArrowUpFromLine />, onSelect: () => setDialog({ type: 'tx', txType: 'withdrawal' }) },
    { key: 'dividend', label: tl('تسجيل توزيعات'), icon: <Coins />, onSelect: () => setDialog({ type: 'tx', txType: 'dividend' }) },
    { key: 'price', label: tl('تحديث سعر'), icon: <Tag />, onSelect: () => setDialog({ type: 'price' }), disabled: !d.assets.some((a) => !a.autoPrices) },
    ...(byHoldings ? [] : [{ key: 'valuation', label: tl('تسجيل قيمة المحفظة'), icon: <LineChart />, onSelect: () => setDialog({ type: 'valuation' }) }]),
    { key: 'fee', label: tl('رسوم أو ضريبة'), icon: <Receipt />, onSelect: () => setDialog({ type: 'tx', txType: 'fee' }) },
    { key: 'alert', label: tl('تنبيه سعر'), icon: <BellPlus />, onSelect: () => setDialog({ type: 'alert' }), disabled: !d.assets.length },
    { key: 'thndr', label: tl('استيراد كشف ثاندر'), icon: <FileSpreadsheet />, onSelect: () => navigate(`/investments/${d.portfolio.id}/thndr`) },
    { key: 'realized', label: tl('تقرير الأرباح المحققة'), icon: <FileBarChart />, onSelect: () => navigate(`/investments/realized?portfolio=${d.portfolio.id}`) },
    { key: 'settings', label: tl('إعدادات المحفظة'), icon: <Settings2 />, onSelect: () => setTab('settings') },
  ];

  const tabList: { key: Tab; label: string }[] = [
    { key: 'history', label: tl('العمليات ({0})', [d.transactions.filter((t) => !t.reversedAt).length]) },
    { key: 'clouds', label: tl('السحابات') },
    { key: 'dividends', label: tl('التوزيعات') },
    { key: 'actions', label: tl('الإجراءات المؤسسية') },
    { key: 'journal', label: tl('سجل القرارات') },
    { key: 'alerts', label: triggeredAlerts ? tl('التنبيهات ({0} تحقق)', [triggeredAlerts]) : tl('التنبيهات') },
    { key: 'orders', label: nearOrders ? tl('الأوامر المعلقة ({0} قريب)', [nearOrders]) : openOrders.length ? tl('الأوامر المعلقة ({0})', [openOrders.length]) : tl('الأوامر المعلقة') },
    { key: 'performance', label: tl('الأداء والمخاطر') },
    { key: 'whatif', label: tl('ماذا لو؟') },
    { key: 'rebalance', label: tl('إعادة التوازن') },
    { key: 'news', label: tl('الأخبار') },
    { key: 'prices', label: byHoldings ? tl('الأسعار') : tl('الأسعار والتقييمات') },
    { key: 'settings', label: tl('الإعدادات') },
  ];
  const group = groupOfTab(tab);
  const tabs = group.tabs.map((k) => tabList.find((t) => t.key === k)!);
  const txTitle = (t: InvestmentTransaction) => `${INVESTMENT_TX_LABELS[t.type]}${t.assetName ? ` · ${t.assetName}` : ''} · ${formatShortDate(t.tradeDate)}`;
  const editing = dialog?.type === 'asset' && dialog.assetId ? d.assets.find((a) => a.id === dialog.assetId) : undefined;
  const assetName = (id: number) => d.assets.find((a) => a.id === id)?.name ?? '';
  // Capital movements (live): the opening deposit is the first one recorded with the portfolio.
  const capital = d.transactions.filter((t) => !t.reversedAt && (t.type === 'deposit' || t.type === 'withdrawal')).sort((a, b) => a.tradeDate.localeCompare(b.tradeDate) || a.id - b.id);
  const opening = capital.find((t) => t.type === 'deposit' && t.notes === 'رأس المال المبدئي') ?? null;

  return (
    <div className="flex flex-col gap-5">
      <InvestmentSectionNav />
      {all.data ? <PortfolioSwitcher portfolios={all.data.portfolios} currentId={d.portfolio.id} onAdd={() => setDialog({ type: 'new' })} /> : <Skeleton className="h-11" />}

      <section aria-label={tl('ملخص أداء {0}', [d.portfolio.name])} className="rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 sm:p-6 dark:bg-slate-900 dark:ring-slate-800">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-bold text-slate-900 dark:text-white">{d.portfolio.name}</h2>
            <div className="mt-1 flex flex-wrap gap-1.5">
              <ValuationBadge mode={d.portfolio.valuationMode} />
              {!active && <Badge tone="neutral">{tl('مؤرشفة')}</Badge>}
              {d.linkedWallets.map((w) => (
                <Badge key={w.id} tone="brand" dot={false}>
                  {tl('مرتبطة بـ {0}', [w.name])}
                </Badge>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {active ? (
              <>
                <Button size="sm" icon={<ShoppingCart className="size-4" />} onClick={() => setDialog(d.assets.length ? { type: 'tx', txType: 'buy' } : { type: 'asset' })}>
                  {tl('شراء')}
                </Button>
                <Button size="sm" variant="secondary" icon={<TrendingDown className="size-4" />} disabled={!openCount} onClick={() => setDialog({ type: 'tx', txType: 'sell' })}>
                  {tl('بيع')}
                </Button>
                <ActionsMenu
                  label={tl('إجراءات أخرى للمحفظة')}
                  actions={more}
                  trigger={
                    <>
                      <MoreHorizontal className="size-4" aria-hidden />{' '}{tl('المزيد')}
                    </>
                  }
                />
              </>
            ) : (
              <Button size="sm" variant="secondary" onClick={() => setStatus.mutateAsync({ id: d.portfolio.id, status: 'active' }).catch(failMsg)}>
                {tl('إعادة تفعيل')}
              </Button>
            )}
          </div>
        </div>
        <PerformanceSummary detail={d} />
      </section>

      <AccountBreakdown account={d.account} title={tl('هذه المحفظة — أين كل جنيه')} />
      <SettlementStrip settlement={d.settlement} busy={setSettlementDays.isPending} onChangeDays={d.portfolio.status === 'active' ? (days) => void setSettlementDays.mutateAsync({ id: d.portfolio.id, settlementDays: days }).catch(failMsg) : undefined} />
      <HoldingsTable detail={d} onAction={onHolding} alertCounts={alertCounts} />
      <MarketStatusLine market={d.market} />
      <AllocationSection detail={d} />

      <section aria-label={tl('سجل المحفظة وإعداداتها')} className="rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
        <div className="flex flex-col gap-2 border-b border-slate-100 px-4 py-3 sm:px-5 dark:border-slate-800">
          <div role="group" aria-label={tl('مجموعات أقسام المحفظة')} className="flex flex-wrap gap-1">
            {PORTFOLIO_TAB_GROUPS.map((g) => (
              <button
                key={g.key}
                type="button"
                aria-pressed={g.key === group.key}
                onClick={() => setTab(g.tabs[0]!)}
                className={cn(
                  'rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-brand-500',
                  g.key === group.key ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800',
                )}
              >
                {g.label}
              </button>
            ))}
          </div>
          <div className="max-w-full overflow-x-auto">
            <div role="tablist" aria-label={group.label} className={cn(segmented, 'w-max')}>
            {tabs.map((t) => (
              <button key={t.key} type="button" role="tab" id={`tab-${t.key}`} aria-selected={tab === t.key} aria-controls={`panel-${t.key}`} onClick={() => setTab(t.key)} className={cn(segment(tab === t.key), 'whitespace-nowrap px-3 py-1.5')}>
                {t.label}
              </button>
            ))}
            </div>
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
                onNotes={(tx) => setDialog({ type: 'notes', tx })}
                onFeeCategory={(tx) => setDialog({ type: 'fee-category', tx })}
                onHistory={(tx) => setDialog({ type: 'history', target: { kind: 'transactions', id: tx.id, title: txTitle(tx) } })}
              />
            </div>
          )}
          {tab === 'clouds' && <CloudsPanel portfolioId={d.portfolio.id} embedded />}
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
          {tab === 'orders' && <PendingOrdersPanel portfolioId={d.portfolio.id} assets={d.assets} active={d.portfolio.status === 'active'} />}
          {tab === 'performance' && <PerformanceAnalysisPanel detail={d} />}
          {tab === 'prices' && (
            <div className="flex flex-col gap-4 p-4 sm:p-5">
              <MarketStatusNote market={d.market} />
              {!byHoldings && (
                <div>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">{tl('التقييمات اليدوية')}</h3>
                    {active && (
                      <Button size="sm" variant="secondary" icon={<LineChart className="size-4" />} onClick={() => setDialog({ type: 'valuation' })}>
                        {tl('تسجيل قيمة')}
                      </Button>
                    )}
                  </div>
                  {d.valuations.length === 0 ? (
                    <EmptyState compact icon={<LineChart />} title={tl('لا توجد تقييمات بعد')} />
                  ) : (
                    <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                      {d.valuations.map((v) => (
                        <li key={v.id} className="flex items-center gap-3 py-2.5 text-sm">
                          <div className="min-w-0 flex-1">
                            <p className="font-semibold">{formatShortDate(v.valuationDate)}</p>
                            {v.note && <p className="truncate text-xs text-slate-500">{v.note}</p>}
                          </div>
                          <MoneyText value={v.value} className="font-semibold" />
                          <Button size="icon-sm" variant="ghost" aria-label={tl('سجل تعديلات تقييم {0}', [formatShortDate(v.valuationDate)])} title={tl('سجل التعديلات')} onClick={() => setDialog({ type: 'history', target: { kind: 'valuations', id: v.id, title: tl('تقييم {0}', [formatShortDate(v.valuationDate)]) } })}>
                            <History className="size-4" />
                          </Button>
                          <Button size="icon-sm" variant="ghost" aria-label={tl('تعديل تقييم {0}', [formatShortDate(v.valuationDate)])} title={tl('تعديل')} onClick={() => setDialog({ type: 'valuation', record: v })}>
                            <Pencil className="size-4" />
                          </Button>
                          <Button size="icon-sm" variant="ghost" aria-label={tl('حذف تقييم {0}', [formatShortDate(v.valuationDate)])} title={tl('حذف')} onClick={() => setDialog({ type: 'deleteValuation', id: v.id, date: v.valuationDate })}>
                            <Trash2 className="size-4" />
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              <div>
                <h3 className="mb-1 text-sm font-bold text-slate-800 dark:text-slate-100">{tl('الأسعار المسجلة')}</h3>
                <RecordedPrices
                  portfolioId={d.portfolio.id}
                  empty={<EmptyState compact icon={<Tag />} title={tl('لا توجد أسعار مسجلة')} />}
                  render={(p) => (
                      <li key={p.id} className="flex items-center gap-3 py-2.5 text-sm">
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-semibold">{assetName(p.assetId)}</p>
                          <p className="text-xs text-slate-500">
                            {priceStamp(p)}
                            {p.entryMethod === 'auto' ? ` · ${tl('تلقائي من {0}', [p.autoSource ?? '—'])}` : ''}
                            {p.note ? ` · ${p.note}` : ''}
                          </p>
                        </div>
                        <PriceText value={p.price} className="font-semibold" />
                        <Button size="icon-sm" variant="ghost" aria-label={tl('سجل تعديلات سعر {0} بتاريخ {1}', [assetName(p.assetId), priceStamp(p)])} title={tl('سجل التعديلات')} onClick={() => setDialog({ type: 'history', target: { kind: 'prices', id: p.id, title: tl('سعر {0} · {1}', [assetName(p.assetId), priceStamp(p)]) } })}>
                          <History className="size-4" />
                        </Button>
                        {/* An automatic price stays as it arrived: no edit or removal. */}
                        {p.entryMethod !== 'auto' && (
                          <>
                            <Button size="icon-sm" variant="ghost" aria-label={tl('تعديل سعر {0} بتاريخ {1}', [assetName(p.assetId), priceStamp(p)])} title={tl('تعديل')} onClick={() => setDialog({ type: 'price', record: p })}>
                              <Pencil className="size-4" />
                            </Button>
                            <Button size="icon-sm" variant="ghost" aria-label={tl('حذف سعر {0} بتاريخ {1}', [assetName(p.assetId), priceStamp(p)])} title={tl('حذف')} onClick={() => setDialog({ type: 'deletePrice', record: p })}>
                              <Trash2 className="size-4" />
                            </Button>
                          </>
                        )}
                      </li>
                  )}
                />
              </div>
            </div>
          )}
          {tab === 'settings' && (
            <div className="flex flex-col gap-5 p-4 sm:p-5">
              <div className="flex flex-col gap-2">
                <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">{tl('بيانات المحفظة')}</h3>
                <dl className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
                  <div className="flex gap-2">
                    <dt className="text-slate-500">{tl('الاسم:')}</dt>
                    <dd className="min-w-0 truncate font-semibold">{d.portfolio.name}</dd>
                  </div>
                  <div className="flex gap-2">
                    <dt className="text-slate-500">{tl('العملة:')}</dt>
                    <dd>{tl('جنيه مصري (ثابتة لأسهم البورصة المصرية)')}</dd>
                  </div>
                  {d.portfolio.description && (
                    <div className="flex gap-2 sm:col-span-2">
                      <dt className="shrink-0 text-slate-500">{tl('الوصف:')}</dt>
                      <dd className="text-slate-600 dark:text-slate-300">{d.portfolio.description}</dd>
                    </div>
                  )}
                </dl>
                <FundingExplainer />
              </div>

              <PerformanceSettings portfolio={d.portfolio} />

              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">{tl('رأس المال')}</h3>
                  {active && (
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="secondary" icon={<ArrowDownToLine className="size-4" />} onClick={() => setDialog({ type: 'tx', txType: 'deposit' })}>
                        {tl('إضافة رأس مال')}
                      </Button>
                      <Button size="sm" variant="ghost" icon={<ArrowUpFromLine className="size-4" />} onClick={() => setDialog({ type: 'tx', txType: 'withdrawal' })}>
                        {tl('سحب')}
                      </Button>
                    </div>
                  )}
                </div>
                <p className="text-xs text-slate-500">
                  {tl('أُضيف')}{' '}<span className="num">{formatMoney(f.contributions)}</span>{' '}{tl('· سُحب')}{' '}<span className="num">{formatMoney(f.withdrawals)}</span>{' '}{tl('· الصافي')}{' '}<span className="num">{formatMoney(f.netInvested)}</span>
                </p>
                {capital.length === 0 ? (
                  <EmptyState compact icon={<ArrowDownToLine />} title={tl('لا توجد حركات رأس مال')} description={tl('سجّل رأس المال المبدئي كإيداع ليُحتسب في النقدية والعائد.')} />
                ) : (
                  <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                    {capital.map((t) => (
                      <li key={t.id} className="flex items-center gap-3 py-2.5 text-sm">
                        <div className="min-w-0 flex-1">
                          <p className="flex flex-wrap items-center gap-1.5 font-semibold">
                            {t.type === 'deposit' ? tl('إيداع') : tl('سحب')}
                            {t.id === opening?.id && <Badge tone="brand" dot={false}>{tl('رأس المال المبدئي')}</Badge>}
                            {t.correctsId && <Badge tone="info" dot={false}>{tl('مصحَّح')}</Badge>}
                          </p>
                          <p className="truncate text-xs text-slate-500">
                            {formatShortDate(t.tradeDate)}
                            {t.walletName ? ` · ${t.type === 'deposit' ? tl('من') : tl('إلى')} ${t.walletName}` : ''}
                            {t.notes && t.id !== opening?.id ? ` · ${t.notes}` : ''}
                          </p>
                        </div>
                        <MoneyText value={t.type === 'deposit' ? t.netAmount : `-${t.netAmount}`} className="font-semibold" />
                        {active && (
                          <>
                            <Button size="icon-sm" variant="ghost" aria-label={tl('تعديل {0} بتاريخ {1}', [t.id === opening?.id ? tl('رأس المال المبدئي') : t.type === 'deposit' ? tl('الإيداع') : tl('السحب'), formatShortDate(t.tradeDate)])} title={tl('تعديل')} onClick={() => setDialog({ type: 'correct', tx: t })}>
                              <Pencil className="size-4" />
                            </Button>
                            <Button size="icon-sm" variant="ghost" aria-label={tl('عكس {0} بتاريخ {1}', [t.type === 'deposit' ? tl('الإيداع') : tl('السحب'), formatShortDate(t.tradeDate)])} title={tl('عكس')} onClick={() => setDialog({ type: 'reverse', tx: t })}>
                              <Undo2 className="size-4" />
                            </Button>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <p className="text-xs leading-5 text-slate-500">
                  {tl('تعديل مبلغ أو تاريخ رأس المال يصحح عملية الإيداع نفسها: تتغير نقدية المحفظة بالفرق فقط، وتبقى العملية الأصلية في السجل مع السبب. إن كان المبلغ مخصوماً من محفظة فيُعاد الخصم القديم ويُخصم الجديد بعد تأكيدك. يُرفض أي تعديل يجعل النقدية سالبة في أي تاريخ (مثلاً لأن مشتريات لاحقة اعتمدت عليه).')}
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => setDialog({ type: 'edit' })}>
                  {tl('تعديل الاسم والوصف')}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setDialog({ type: 'valuationMode' })}>
                  {byHoldings ? tl('التحويل للتقييم اليدوي') : tl('التحويل للقيمة من الأسهم')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setStatus.mutateAsync({ id: d.portfolio.id, status: active ? 'archived' : 'active' }).catch(failMsg)}>
                  {active ? tl('أرشفة') : tl('إعادة تفعيل')}
                </Button>
                <Button size="sm" variant="ghost" className="text-rose-600" onClick={() => setDialog({ type: 'delete' })}>
                  {tl('حذف')}
                </Button>
              </div>
            </div>
          )}
        </div>
      </section>

      {dialog?.type === 'history' && <HistoryModal target={dialog.target} onClose={close} />}
      {dialog?.type === 'details' && <HoldingDetails detail={d} assetId={dialog.assetId} onAction={onHolding} onClose={close} />}
      {dialog?.type === 'alert' && <AlertModal detail={d} assetId={dialog.assetId} onClose={close} />}
      {dialog?.type === 'tx' && <TransactionModal detail={d} initialType={dialog.txType} assetId={dialog.assetId} onClose={close} />}
      {dialog?.type === 'correct' && <TransactionModal detail={d} correcting={dialog.tx} onClose={close} />}
      {dialog?.type === 'reverse' && <ReverseModal tx={dialog.tx} onClose={close} />}
      {dialog?.type === 'notes' && <NotesModal tx={dialog.tx} onClose={close} />}
      {dialog?.type === 'fee-category' && <FeeCategoryModal tx={dialog.tx} onClose={close} />}
      {dialog?.type === 'asset' && <AssetFormModal detail={d} asset={editing} onClose={close} onAdded={(assetId) => setDialog({ type: 'tx', txType: 'buy', assetId })} />}
      {dialog?.type === 'price' && <PriceModal detail={d} assetId={dialog.assetId} record={dialog.record} onClose={close} />}
      {dialog?.type === 'valuation' && <ValuationModal detail={d} record={dialog.record} onClose={close} />}
      {dialog?.type === 'edit' && <PortfolioFormModal portfolio={d.portfolio} onClose={close} />}
      {dialog?.type === 'new' && <PortfolioFormModal onClose={close} onSaved={(n) => navigate(`/investments/${n.portfolio.id}`)} />}
      {dialog?.type === 'valuationMode' && <ValuationModeModal detail={d} onClose={close} />}
      <ConfirmDialog
        open={dialog?.type === 'deletePrice'}
        title={tl('حذف السعر؟')}
        message={dialog?.type === 'deletePrice' ? tl('يُحذف سعر {0} بتاريخ {1} (ويبقى في سجل التعديلات). يُقيَّم السهم بآخر سعر قبله إن وُجد؛ لا تتغير أي عملية أو تكلفة.', [assetName(dialog.record.assetId), priceStamp(dialog.record)]) : ''}
        confirmLabel={tl('حذف')}
        busy={removePrice.isPending}
        onCancel={close}
        onConfirm={() => dialog?.type === 'deletePrice' && removePrice.mutateAsync(dialog.record.id).then(() => (close(), toast.success(tl('تم حذف السعر'))), (err: unknown) => (close(), failMsg(err)))}
      />
      <ConfirmDialog
        open={dialog?.type === 'deleteAsset'}
        title={dialog?.type === 'deleteAsset' ? tl('حذف {0}؟', [assetName(dialog.assetId)]) : ''}
        message={tl('يُحذف السهم وأسعاره اليدوية وتنبيهاته. لا يمكن حذف سهم له عمليات أو توزيعات أو إجراءات مؤسسية أو ملاحظات مسجلة.')}
        confirmLabel={tl('حذف')}
        busy={removeAsset.isPending}
        onCancel={close}
        onConfirm={() => dialog?.type === 'deleteAsset' && removeAsset.mutateAsync(dialog.assetId).then(() => (close(), toast.success(tl('تم حذف السهم'))), (err: unknown) => (close(), failMsg(err)))}
      />
      <ConfirmDialog
        open={dialog?.type === 'deleteValuation'}
        title={tl('حذف التقييم؟')}
        message={dialog?.type === 'deleteValuation' ? tl('يُحذف تقييم {0} (ويبقى محفوظاً في سجل التعديلات).', [formatShortDate(dialog.date)]) : ''}
        confirmLabel={tl('حذف')}
        busy={removeValuation.isPending}
        onCancel={close}
        onConfirm={() => dialog?.type === 'deleteValuation' && removeValuation.mutateAsync(dialog.id).then(close, (err: unknown) => (close(), failMsg(err)))}
      />
      <ConfirmDialog
        open={dialog?.type === 'delete'}
        title={tl('حذف {0}؟', [d.portfolio.name])}
        message={
          d.linkedWallets.length
            ? tl('لهذه المحفظة حركات مرتبطة بمحافظك، لذلك لا يمكن حذفها. اعكس تلك الحركات أولاً أو استخدم الأرشفة.')
            : tl('تُحذف المحفظة وكل عملياتها وأسعارها وتقييماتها نهائياً. لا يتأثر أي رصيد في محافظك.')
        }
        confirmLabel={tl('حذف نهائياً')}
        busy={removePortfolio.isPending}
        onCancel={close}
        onConfirm={() =>
          removePortfolio.mutateAsync(d.portfolio.id).then(
            () => {
              toast.success(tl('تم حذف المحفظة'));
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

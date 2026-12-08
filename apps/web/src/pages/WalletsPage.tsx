import { type WalletListItem, type WalletSortMode, sortWallets } from '@pfm/shared';
import { ArrowLeftRight, ArrowUpDown, Check, Settings2, Wallet as WalletIcon } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { CurrencyAmounts } from '../features/currency/ui';
import { CardDebtLine, cardDebtTotals, splitCards, walletTotals } from '../features/wallets/cards';
import { MoneyCurrency } from '../lib/currency';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { useMasterList } from '../features/settings/hooks';
import { TransferFormModal } from '../features/transfers/TransferFormModal';
import { ReorderGrid, SORT_LABELS, WALLET_GRID, WALLET_SORT_MODES, WalletCard, inSavedOrder, useSaveWalletOrder, useWalletOrder } from '../features/wallets/order';
import { WalletBreakdown } from '../features/wallets/WalletBreakdown';
import { MobileWalletDetail, MobileWalletList } from '../features/wallets/MobileWallets';
import { DESKTOP_QUERY, useMediaQuery } from '../lib/media';
import { useWalletTrends } from '../features/wallets/MiniTrend';
import { WalletSettingsCard } from '../features/wallets/WalletSettingsCard';
import { WalletStatement } from '../features/wallets/WalletStatement';
import { ApiError } from '../lib/api';
import { usePeriod } from '../state/period';
import { t } from '@pfm/shared';
import { FirstUseHint } from '../features/hints/FirstUseHint';
import { WalletInstruments } from '../features/instruments/WalletInstruments';
import { WalletConsolidations } from '../features/consolidation/WalletConsolidations';

export function WalletsPage() {
  const { period } = usePeriod();
  const { data, isPending, isError, error, refetch } = useMasterList('wallets');
  // The chosen wallet lives in the URL (?wallet=ID) so the quick actions can preselect it.
  const [params, setParams] = useSearchParams();
  const selectedId = Number(params.get('wallet')) || null;
  const setSelectedId = (id: number) => setParams({ wallet: String(id) }, { replace: true });
  // Phones and tablets: the list and a wallet's own screen (opening one adds a step to the history, so back returns to the list).
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [showArchived, setShowArchived] = useState(false);
  const [transferFrom, setTransferFrom] = useState<number | 'new' | null>(null);
  const order = useWalletOrder();
  // Every card's 30-day trend, in one request (cards show their balance without it if it fails).
  const trends = useWalletTrends();
  const trendOf = new Map((trends.data ?? []).map((x) => [x.walletId, x]));
  const saveOrder = useSaveWalletOrder();
  const toast = useToast();
  /** Reorder mode: the draft custom order (wallet ids) until it is saved or cancelled. */
  const [draft, setDraft] = useState<number[] | null>(null);
  const mode: WalletSortMode = order.data?.mode ?? 'custom';
  const fail = (e: unknown) => toast.error(e instanceof ApiError ? e.message : t('تعذر حفظ ترتيب المحافظ، حاول مرة أخرى'));

  if (isPending) {
    return (
      <div className={WALLET_GRID}>
        {[0, 1, 2, 3].map((i) => (
          <Card key={i} className="p-5">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="mt-4 h-8 w-32" />
          </Card>
        ))}
      </div>
    );
  }
  if (isError) {
    return (
      <Card>
        <ErrorState message={error instanceof ApiError ? error.message : t('حدث خطأ غير متوقع')} onRetry={() => refetch()} />
      </Card>
    );
  }

  // The API lists wallets in the custom order; a just-saved order applies at once, before the list is fetched again.
  // The chosen sort reorders a copy for display.
  const listed = inSavedOrder(
    data.filter((w) => showArchived || w.status !== 'archived'),
    order.data?.ids,
  );
  const wallets = sortWallets(listed, mode);
  // Per currency: the balances of wallets in different currencies are never added together.
  // Credit cards are owed, not owned: left out of the wallets' total, their debt shown apart (positive).
  const totals = walletTotals(data);
  const cardDebts = cardDebtTotals(data);
  const { owned: ownedWallets, cards: cardWallets } = splitCards(wallets);
  const selected: WalletListItem | undefined = data.find((w) => w.id === selectedId) ?? wallets[0];
  const drafted = draft ? draft.map((id) => wallets.find((w) => w.id === id)).filter((w): w is WalletListItem => !!w) : [];
  const startReorder = () => setDraft(sortWallets(listed, 'custom').map((w) => w.id));
  const saveDraft = () =>
    saveOrder.mutate(
      { mode: 'custom', ids: draft! },
      {
        onSuccess: () => {
          setDraft(null);
          toast.success(t('تم حفظ ترتيب المحافظ'));
        },
        onError: fail,
      },
    );
  const archivedCount = data.filter((w) => w.status === 'archived').length;

  if (!desktop && data.length) {
    const opened = data.find((w) => w.id === selectedId);
    const transferModal = transferFrom !== null && (
      <TransferFormModal defaultFromId={transferFrom === 'new' ? undefined : transferFrom} onClose={() => setTransferFrom(null)} />
    );
    return opened ? (
      <>
        <MobileWalletDetail wallet={opened} period={period} trend={trendOf.get(opened.id)} trendsLoading={trends.isPending} onTransfer={() => setTransferFrom(opened.id)} />
        {transferModal}
      </>
    ) : (
      <>
        <FirstUseHint id="wallets" />
        <MobileWalletList
          wallets={wallets}
          totals={totals}
          cardDebts={cardDebts}
          mode={mode}
          onMode={(m) => saveOrder.mutate({ mode: m }, { onError: fail })}
          draft={draft}
          drafted={drafted}
          onDraft={setDraft}
          onStartReorder={startReorder}
          onSaveDraft={saveDraft}
          saving={saveOrder.isPending}
          archivedCount={archivedCount}
          showArchived={showArchived}
          onShowArchived={setShowArchived}
          trendOf={trendOf}
          trendsLoading={trends.isPending}
          onOpen={(id) => setParams({ wallet: String(id) })}
          onTransfer={() => setTransferFrom('new')}
        />
        {transferModal}
      </>
    );
  }

  if (!data.length) {
    return (
      <Card>
        <EmptyState
          icon={<WalletIcon className="size-7" />}
          title={t('لا توجد محافظ')}
          description={t('أضف محافظك من الإعدادات.')}
          action={
            <Link to="/settings/wallets" className="text-sm font-medium text-brand-700 hover:underline">
              {t('إدارة المحافظ')}
            </Link>
          }
        />
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <FirstUseHint id="wallets" />
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm text-slate-500">{totals.length > 1 ? t('إجمالي أموالك في كل المحافظ — لكل عملة وحدها') : t('إجمالي أموالك في كل المحافظ')}</p>
          <CurrencyAmounts amounts={totals} colored className="mt-1 text-3xl font-bold text-slate-900 dark:text-white" />
          <CardDebtLine amounts={cardDebts} className="mt-1" />
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            to="/settings/wallets"
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-white px-4 text-sm font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700"
          >
            <Settings2 className="size-4" />
            {t('إدارة المحافظ')}
          </Link>
          <Button icon={<ArrowLeftRight className="size-4" />} onClick={() => setTransferFrom('new')}>
            {t('تحويل بين المحافظ')}
          </Button>
        </div>
      </div>

      <section aria-label={t('المحافظ')} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {draft ? (
            <p className="text-sm text-slate-600 dark:text-slate-300">{t('اسحب البطاقة من المقبض أو استخدم الأسهم، ثم احفظ الترتيب.')}</p>
          ) : (
            <label className="flex items-center gap-2 text-sm text-slate-500">
              <span className="shrink-0">{t('عرض حسب')}</span>
              <select
                value={mode}
                onChange={(e) => saveOrder.mutate({ mode: e.target.value as WalletSortMode }, { onError: fail })}
                className="h-9 rounded-lg border border-slate-200 bg-white pe-8 ps-3 text-sm font-medium text-slate-800 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                {WALLET_SORT_MODES.map((m) => (
                  <option key={m} value={m}>
                    {SORT_LABELS[m]}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="flex gap-2">
            {draft ? (
              <>
                <Button data-cancel size="sm" variant="secondary" onClick={() => setDraft(null)} disabled={saveOrder.isPending}>
                  {t('إلغاء')}
                </Button>
                <Button size="sm" icon={<Check className="size-4" />} loading={saveOrder.isPending} onClick={saveDraft}>
                  {t('حفظ الترتيب')}
                </Button>
              </>
            ) : (
              wallets.length > 1 && (
                <Button size="sm" variant="secondary" icon={<ArrowUpDown className="size-4" />} onClick={startReorder}>
                  {t('ترتيب المحافظ')}
                </Button>
              )
            )}
          </div>
        </div>
        {draft && mode !== 'custom' && (
          <p className="text-xs text-slate-500">{t('سيُحفظ هذا كترتيبك المخصص ويُعرض بدلاً من «{0}».', [SORT_LABELS[mode]])}</p>
        )}
        {draft ? (
          <ReorderGrid wallets={drafted} onChange={setDraft} />
        ) : (
          <>
            <div className={WALLET_GRID}>
              {ownedWallets.map((w) => (
                <WalletCard key={w.id} w={w} active={w.id === selected?.id} onSelect={() => setSelectedId(w.id)} trend={{ data: trendOf.get(w.id), loading: trends.isPending }} />
              ))}
            </div>
            {cardWallets.length > 0 && (
              <section aria-label={t('البطاقات الائتمانية')} className="mt-2 flex flex-col gap-2">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-600 dark:text-slate-300">
                  {t('البطاقات الائتمانية')}
                  <span className="text-xs font-normal text-slate-500">{t('مديونيتها التزام عليك — لا تُحسب ضمن أرصدة المحافظ')}</span>
                </h2>
                <div className={WALLET_GRID}>
                  {cardWallets.map((w) => (
                    <WalletCard key={w.id} w={w} active={w.id === selected?.id} onSelect={() => setSelectedId(w.id)} trend={{ data: trendOf.get(w.id), loading: trends.isPending }} />
                  ))}
                </div>
              </section>
            )}
          </>
        )}
        {archivedCount > 0 && (
          <label className="flex items-center gap-2 self-start text-sm text-slate-500">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} className="size-4 accent-brand-700" />
            {t('عرض المحافظ المؤرشفة ({0})', [archivedCount])}
          </label>
        )}
      </section>

      {selected && (
        <MoneyCurrency currency={selected.currency}>
          <section aria-label={t('تفاصيل {0}', [selected.name])} className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <div className="flex flex-col gap-3">
              <WalletBreakdown wallet={selected} />
              <WalletSettingsCard key={selected.id} wallet={selected} />
              <WalletInstruments key={`instruments-${selected.id}`} wallet={selected} />
              <WalletConsolidations key={`merges-${selected.id}`} wallet={selected} />
              {selected.status === 'active' && (
                <Button variant="secondary" icon={<ArrowLeftRight className="size-4" />} onClick={() => setTransferFrom(selected.id)}>
                  {t('تحويل من {0}', [selected.name])}
                </Button>
              )}
            </div>
            <WalletStatement walletId={selected.id} period={period} />
          </section>
        </MoneyCurrency>
      )}

      {transferFrom !== null && (
        <TransferFormModal defaultFromId={transferFrom === 'new' ? undefined : transferFrom} onClose={() => setTransferFrom(null)} />
      )}
    </div>
  );
}

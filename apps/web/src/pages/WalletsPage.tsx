import { WALLET_TYPE_LABELS, type WalletListItem, totalWalletsBalance } from '@pfm/shared';
import { ArrowLeftRight, Settings2, Wallet as WalletIcon } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Button } from '../components/ui/Button';
import { Badge, Card, MoneyText } from '../components/ui/Card';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { StatusBadge } from '../features/settings/components';
import { useMasterList } from '../features/settings/hooks';
import { TransferFormModal } from '../features/transfers/TransferFormModal';
import { WalletBreakdown } from '../features/wallets/WalletBreakdown';
import { WalletSettingsCard } from '../features/wallets/WalletSettingsCard';
import { WalletStatement } from '../features/wallets/WalletStatement';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { usePeriod } from '../state/period';
import { t } from '@pfm/shared';

export function WalletsPage() {
  const { period } = usePeriod();
  const { data, isPending, isError, error, refetch } = useMasterList('wallets');
  // The chosen wallet lives in the URL (?wallet=ID) so the quick actions can preselect it.
  const [params, setParams] = useSearchParams();
  const selectedId = Number(params.get('wallet')) || null;
  const setSelectedId = (id: number) => setParams({ wallet: String(id) }, { replace: true });
  const [showArchived, setShowArchived] = useState(false);
  const [transferFrom, setTransferFrom] = useState<number | 'new' | null>(null);

  if (isPending) {
    return (
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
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

  const wallets = data.filter((w) => showArchived || w.status !== 'archived');
  const total = totalWalletsBalance(data);
  const selected: WalletListItem | undefined = data.find((w) => w.id === selectedId) ?? wallets[0];
  const archivedCount = data.filter((w) => w.status === 'archived').length;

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
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm text-slate-500">{t('إجمالي أموالك في كل المحافظ')}</p>
          <MoneyText value={total} colored className="mt-1 block text-3xl font-bold text-slate-900 dark:text-white" />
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
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {wallets.map((w) => {
            const active = w.id === selected?.id;
            return (
              <button
                key={w.id}
                type="button"
                onClick={() => setSelectedId(w.id)}
                aria-pressed={active}
                className={cn(
                  'group relative overflow-hidden rounded-2xl border bg-white p-4 text-start shadow-card transition dark:bg-slate-900',
                  active ? 'border-brand-500 ring-2 ring-brand-500/20' : 'border-slate-200/70 hover:border-slate-300 dark:border-slate-800',
                  w.status === 'archived' && 'opacity-60',
                )}
              >
                <span className="absolute inset-y-0 start-0 w-1" style={{ backgroundColor: w.color }} aria-hidden />
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800 dark:text-slate-100">{w.name}</span>
                  {w.status !== 'active' ? <StatusBadge domain="master" value={w.status} /> : <Badge>{WALLET_TYPE_LABELS[w.type]}</Badge>}
                </div>
                <MoneyText value={w.balance.balance} colored className="mt-3 block text-xl font-bold text-slate-900 dark:text-white" />
                <p className="mt-1 text-xs text-slate-400">
                  {t('افتتاحي')}{' '}<MoneyText value={w.openingBalance} />
                </p>
              </button>
            );
          })}
        </div>
        {archivedCount > 0 && (
          <label className="flex items-center gap-2 self-start text-sm text-slate-500">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} className="size-4 accent-brand-700" />
            {t('عرض المحافظ المؤرشفة ({0})', [archivedCount])}
          </label>
        )}
      </section>

      {selected && (
        <section aria-label={t('تفاصيل {0}', [selected.name])} className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="flex flex-col gap-3">
            <WalletBreakdown wallet={selected} />
            <WalletSettingsCard key={selected.id} wallet={selected} />
            {selected.status === 'active' && (
              <Button variant="secondary" icon={<ArrowLeftRight className="size-4" />} onClick={() => setTransferFrom(selected.id)}>
                {t('تحويل من {0}', [selected.name])}
              </Button>
            )}
          </div>
          <WalletStatement walletId={selected.id} period={period} />
        </section>
      )}

      {transferFrom !== null && (
        <TransferFormModal defaultFromId={transferFrom === 'new' ? undefined : transferFrom} onClose={() => setTransferFrom(null)} />
      )}
    </div>
  );
}

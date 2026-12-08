/**
 * «المحافظ» on phones and tablets (Claude Design): the list of wallets, and a
 * wallet's own screen (/wallets?wallet=ID) with a back button. Desktop keeps
 * WalletsPage's grid with the details beside it.
 *
 * Everything shown comes from the same queries and components as desktop: the
 * balances, the 30-day trend, the month's statement, the balance breakdown and
 * the wallet's settings (edit). Adding, archiving and deleting wallets stay in
 * Settings → Wallets, as on desktop; nothing here computes money.
 */
import { WALLET_TYPE_LABELS, type WalletListItem, type WalletSortMode, type WalletTrend, isCardWallet, t } from '@pfm/shared';
import { ArrowDownLeft, ArrowLeftRight, ArrowUpDown, ArrowUpRight, Check, ChevronLeft, PiggyBank, Settings2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { Button, buttonClass } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { StatusBadge } from '../settings/components';
import { useMobileSubScreen } from '../../components/layout/mobile/MobileNav';
import { cn } from '../../lib/cn';
import { MoneyCurrency } from '../../lib/currency';
import type { Period } from '@pfm/shared';
import { currencyName } from '../currency/CurrencySelect';
import { type CurrencyAmount, CurrencyAmounts, CurrencyTag } from '../currency/ui';
import { type TxCarry, TransactionFormModal } from '../transactions/TransactionFormModal';
import { MiniTrend } from './MiniTrend';
import { ReorderGrid, SORT_LABELS, TYPE_ICON, WALLET_SORT_MODES } from './order';
import { CardDebtLine, CardOwed, splitCards } from './cards';
import { WalletBreakdown } from './WalletBreakdown';
import { WalletSettingsCard } from './WalletSettingsCard';
import { WalletInstruments } from '../instruments/WalletInstruments';
import { useInstruments } from '../instruments/hooks';
import { WalletInstrumentLine } from '../instruments/ui';
import { WalletConsolidations } from '../consolidation/WalletConsolidations';
import { WalletStatement } from './WalletStatement';

/** The list: total per currency, sort / reorder, wallets grouped by currency, archived toggle, actions. */
export function MobileWalletList({
  wallets,
  totals,
  cardDebts,
  mode,
  onMode,
  draft,
  drafted,
  onDraft,
  onStartReorder,
  onSaveDraft,
  saving,
  archivedCount,
  showArchived,
  onShowArchived,
  trendOf,
  trendsLoading,
  onOpen,
  onTransfer,
}: {
  wallets: WalletListItem[];
  totals: CurrencyAmount[];
  cardDebts: CurrencyAmount[];
  mode: WalletSortMode;
  onMode: (m: WalletSortMode) => void;
  draft: number[] | null;
  drafted: WalletListItem[];
  onDraft: (ids: number[] | null) => void;
  onStartReorder: () => void;
  onSaveDraft: () => void;
  saving: boolean;
  archivedCount: number;
  showArchived: boolean;
  onShowArchived: (v: boolean) => void;
  trendOf: Map<number, WalletTrend>;
  trendsLoading: boolean;
  onOpen: (id: number) => void;
  onTransfer: () => void;
}) {
  // Wallets of different currencies are never added together: one group per currency, the account's first (API order).
  // Credit cards apart, after the wallets: their debt is owed, never part of the wallets' total.
  const { owned, cards } = splitCards(wallets);
  const currencies = [...new Set(owned.map((w) => w.currency))];
  return (
    <div className="flex flex-col gap-4">
      <section aria-label={t('إجمالي المحافظ')} className="rounded-[20px] border border-brand-200/80 bg-gradient-to-b from-brand-50 to-white px-5 py-4 shadow-card dark:border-brand-500/20 dark:from-brand-500/[0.08] dark:to-slate-900">
        <p className="text-[13px] font-semibold text-slate-600 dark:text-slate-300">{totals.length > 1 ? t('إجمالي أموالك في كل المحافظ — لكل عملة وحدها') : t('إجمالي أموالك في كل المحافظ')}</p>
        <CurrencyAmounts amounts={totals} colored className="mt-1 text-[28px] font-extrabold leading-tight text-slate-900 min-[390px]:text-[32px] dark:text-white" />
        <p className="mt-1 text-xs text-slate-500">{t('{0} محفظة', [owned.length])}</p>
        <CardDebtLine amounts={cardDebts} className="mt-2" />
      </section>

      {/* Sort and reorder (saved with the account, as on desktop) */}
      <div className="flex items-center justify-between gap-2">
        {draft ? (
          <p className="text-[13px] text-slate-600 dark:text-slate-300">{t('اسحب البطاقة من المقبض أو استخدم الأسهم، ثم احفظ الترتيب.')}</p>
        ) : (
          <label className="flex min-w-0 items-center gap-2 text-[13px] text-slate-500">
            <span className="shrink-0">{t('عرض حسب')}</span>
            <select
              value={mode}
              onChange={(e) => onMode(e.target.value as WalletSortMode)}
              className="h-10 min-w-0 rounded-xl border border-slate-200 bg-white pe-8 ps-3 text-sm font-semibold text-slate-800 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              {WALLET_SORT_MODES.map((m) => (
                <option key={m} value={m}>
                  {SORT_LABELS[m]}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="flex shrink-0 gap-2">
          {draft ? (
            <>
              <Button data-cancel size="sm" variant="secondary" onClick={() => onDraft(null)} disabled={saving}>
                {t('إلغاء')}
              </Button>
              <Button size="sm" icon={<Check className="size-4" />} loading={saving} onClick={onSaveDraft}>
                {t('حفظ الترتيب')}
              </Button>
            </>
          ) : (
            wallets.length > 1 && (
              <Button size="sm" variant="secondary" icon={<ArrowUpDown className="size-4" />} onClick={onStartReorder}>
                {t('ترتيب المحافظ')}
              </Button>
            )
          )}
        </div>
      </div>
      {draft && mode !== 'custom' && <p className="-mt-2 text-xs text-slate-500">{t('سيُحفظ هذا كترتيبك المخصص ويُعرض بدلاً من «{0}».', [SORT_LABELS[mode]])}</p>}

      {draft ? (
        <ReorderGrid wallets={drafted} onChange={onDraft} />
      ) : (
        currencies.map((c) => (
          <section key={c} aria-label={currencies.length > 1 ? currencyName(c) : t('المحافظ')} className="flex flex-col gap-2">
            {currencies.length > 1 && <h2 className="px-1 text-[13px] font-bold text-slate-500 dark:text-slate-400">{currencyName(c)}</h2>}
            <ul className="grid gap-3 sm:grid-cols-2">
              {owned
                .filter((w) => w.currency === c)
                .map((w) => (
                  <li key={w.id}>
                    <WalletCard w={w} trend={trendOf.get(w.id)} trendsLoading={trendsLoading} onOpen={() => onOpen(w.id)} />
                  </li>
                ))}
            </ul>
          </section>
        ))
      )}
      {!draft && cards.length > 0 && (
        <section aria-label={t('البطاقات الائتمانية')} className="flex flex-col gap-2">
          <h2 className="px-1 text-[13px] font-bold text-slate-500 dark:text-slate-400">{t('البطاقات الائتمانية')}</h2>
          <p className="-mt-1 px-1 text-xs text-slate-500">{t('مديونيتها التزام عليك — لا تُحسب ضمن أرصدة المحافظ')}</p>
          <ul className="grid gap-3 sm:grid-cols-2">
            {cards.map((w) => (
              <li key={w.id}>
                <WalletCard w={w} trend={trendOf.get(w.id)} trendsLoading={trendsLoading} onOpen={() => onOpen(w.id)} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {archivedCount > 0 && (
        <label className="flex items-center gap-2 self-start text-sm text-slate-500">
          <input type="checkbox" checked={showArchived} onChange={(e) => onShowArchived(e.target.checked)} className="size-4 accent-brand-700" />
          {t('عرض المحافظ المؤرشفة ({0})', [archivedCount])}
        </label>
      )}

      <div className="grid grid-cols-2 gap-2">
        <Link to="/settings/wallets" className={cn(buttonClass('secondary'), 'h-12')}>
          <Settings2 className="size-4" />
          {t('إدارة المحافظ')}
        </Link>
        <Button className="h-12" icon={<ArrowLeftRight className="size-4" />} onClick={onTransfer}>
          {t('تحويل بين المحافظ')}
        </Button>
      </div>
      <p className="px-1 text-xs leading-5 text-slate-500">{t('الرصيد محسوب من الرصيد الافتتاحي وكل العمليات المسجلة على المحفظة، ولا يُدخل يدوياً.')}</p>
    </div>
  );
}

/** A wallet's card: its colour, name and type, the balance, the opening balance and the 30-day trend (line, change, period). Tapping it opens the wallet. */
function WalletCard({ w, trend, trendsLoading, onOpen }: { w: WalletListItem; trend: WalletTrend | undefined; trendsLoading: boolean; onOpen: () => void }) {
  const Icon = TYPE_ICON[w.type];
  // Its payment methods (one shared list, fetched once for the page).
  const instruments = useInstruments();
  return (
    <MoneyCurrency currency={w.currency}>
      <button
        type="button"
        onClick={onOpen}
        data-wallet-id={w.id}
        className={cn(
          'relative flex w-full flex-col overflow-hidden rounded-[20px] border border-slate-200 bg-white px-4 pb-3 pt-4 text-start shadow-card transition-colors hover:border-slate-300 active:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700 dark:active:bg-slate-800/60',
          w.status === 'archived' && 'opacity-60',
        )}
      >
        <span className="absolute inset-x-0 top-0 h-1" style={{ backgroundColor: w.color }} aria-hidden />
        <span className="flex items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl ring-1 ring-inset ring-black/5 dark:ring-white/10" style={{ backgroundColor: `${w.color}26`, color: w.color }} aria-hidden>
            <Icon className="size-5" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[15px] font-bold text-slate-900 dark:text-white">{w.name}</span>
              {w.isSavings && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-500/12 px-2 py-0.5 text-[11px] font-bold text-brand-700 dark:text-brand-400">
                  <PiggyBank className="size-3" aria-hidden />
                  {t('ادخار')}
                </span>
              )}
              {w.status !== 'active' && <StatusBadge domain="master" value={w.status} />}
            </span>
            <span className="flex items-center gap-1.5 text-xs text-slate-500">
              {WALLET_TYPE_LABELS[w.type]}
              <CurrencyTag currency={w.currency} />
            </span>
          </span>
          <ChevronLeft className="size-[18px] shrink-0 text-slate-400 rtl:rotate-0 ltr:rotate-180" aria-hidden />
        </span>
        {isCardWallet(w) ? (
          <CardOwed balance={w.balance.balance} size="xl" className="mt-3" />
        ) : (
          <MoneyText value={w.balance.balance} colored className="mt-3 block truncate text-[26px] font-extrabold leading-tight tracking-tight" />
        )}
        <span className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
          {t('افتتاحي')} <MoneyText value={w.openingBalance} />
        </span>
        <WalletInstrumentLine walletId={w.id} instruments={instruments.data} className="mt-1" />
        <span className="mt-1 border-t border-slate-100 pt-1 dark:border-slate-800">
          <MiniTrend trend={trend} loading={trendsLoading} />
        </span>
      </button>
    </MoneyCurrency>
  );
}

/** One wallet: balance, quick actions, the month's statement, the balance breakdown and its settings. */
export function MobileWalletDetail({
  wallet,
  period,
  trend,
  trendsLoading,
  onTransfer,
}: {
  wallet: WalletListItem;
  period: Period;
  trend: WalletTrend | undefined;
  trendsLoading: boolean;
  onTransfer: () => void;
}) {
  useMobileSubScreen(wallet.name, '/wallets');
  const [adding, setAdding] = useState<{ kind: 'income' | 'expense'; carry?: TxCarry } | null>(null);
  const active = wallet.status === 'active';
  const Icon = TYPE_ICON[wallet.type];
  return (
    <MoneyCurrency currency={wallet.currency}>
      <div className="flex flex-col gap-4">
        <section aria-label={t('الرصيد الحالي')} className="rounded-[20px] border border-slate-200 bg-white px-5 py-4 shadow-card dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-slate-600 dark:text-slate-300">{isCardWallet(wallet) ? t('البطاقة الائتمانية') : t('الرصيد الحالي')}</span>
            <span className="flex items-center gap-1.5 text-xs text-slate-500">
              <Icon className="size-4" aria-hidden />
              {WALLET_TYPE_LABELS[wallet.type]}
              <CurrencyTag currency={wallet.currency} />
            </span>
          </div>
          {isCardWallet(wallet) ? (
            <CardOwed balance={wallet.balance.balance} size="xl" className="mt-1" />
          ) : (
            <MoneyText value={wallet.balance.balance} colored className="mt-1 block text-[30px] font-extrabold leading-tight min-[390px]:text-[34px]" />
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            {wallet.isSavings && (
              <span className="inline-flex items-center gap-1 rounded-full bg-brand-500/12 px-2 py-0.5 text-[11px] font-bold text-brand-700 dark:text-brand-400">
                <PiggyBank className="size-3" aria-hidden />
                {t('محفظة ادخار')}
              </span>
            )}
            {wallet.status !== 'active' && <StatusBadge domain="master" value={wallet.status} />}
          </div>
        </section>

        {active && (
          <div className="grid grid-cols-3 gap-2" role="group" aria-label={t('إضافة على {0}', [wallet.name])}>
            <QuickAction icon={<ArrowUpRight className="size-5" />} tone="bg-rose-500/10 text-rose-600 dark:text-rose-400" onClick={() => setAdding({ kind: 'expense' })}>
              {t('مصروف')}
            </QuickAction>
            <QuickAction icon={<ArrowDownLeft className="size-5" />} tone="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" onClick={() => setAdding({ kind: 'income' })}>
              {t('دخل')}
            </QuickAction>
            <QuickAction icon={<ArrowLeftRight className="size-5" />} tone="bg-sky-500/10 text-sky-600 dark:text-sky-400" onClick={onTransfer}>
              {t('تحويل')}
            </QuickAction>
          </div>
        )}

        <section aria-label={t('اتجاه الرصيد')} className="rounded-[20px] border border-slate-200 bg-white px-5 py-4 shadow-card dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-2 text-[13px] font-semibold text-slate-600 dark:text-slate-300">{t('اتجاه الرصيد')}</h2>
          <MiniTrend trend={trend} loading={trendsLoading} wide />
        </section>

        <WalletStatement walletId={wallet.id} period={period} />
        <WalletBreakdown wallet={wallet} />
        <WalletSettingsCard key={wallet.id} wallet={wallet} />
        <WalletInstruments key={`instruments-${wallet.id}`} wallet={wallet} />
        <WalletConsolidations key={`merges-${wallet.id}`} wallet={wallet} />
      </div>
      {adding && (
        <TransactionFormModal
          key={adding.kind}
          kind={adding.kind}
          period={period}
          defaultWalletId={wallet.id}
          initial={adding.carry}
          onClose={() => setAdding(null)}
          onSwitchKind={(kind, carry) => setAdding({ kind, carry })}
        />
      )}
    </MoneyCurrency>
  );
}

function QuickAction({ icon, tone, onClick, children }: { icon: ReactNode; tone: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-[72px] flex-col items-center justify-center gap-1.5 rounded-2xl border border-slate-200 bg-white text-[13px] font-bold text-slate-800 transition-colors active:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100 dark:active:bg-slate-800"
    >
      <span className={cn('grid size-8 place-items-center rounded-xl', tone)} aria-hidden>
        {icon}
      </span>
      {children}
    </button>
  );
}

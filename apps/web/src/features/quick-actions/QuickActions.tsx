import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, HandCoins, Landmark } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { type FloatingAction, FloatingActionMenu } from '../../components/ui/FloatingActionMenu';
import { usePeriod } from '../../state/period';
import { useMasterList } from '../settings/hooks';
import { SettlementFormModal } from '../settlements/forms';
import { TransactionFormModal } from '../transactions/TransactionFormModal';
import { TransferFormModal } from '../transfers/TransferFormModal';
import { t } from '@pfm/shared';

type QuickAction = 'income' | 'expense' | 'transfer' | 'debt' | 'loan';

/** True while any dialog is open (dialogs are portalled into <body>, outside the app root). */
function useDialogOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const check = () => setOpen(!!document.body.querySelector(':scope > :not(#root) [role="dialog"], :scope > [role="dialog"]'));
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true });
    return () => observer.disconnect();
  }, []);
  return open;
}

/**
 * The wallet the user is explicitly viewing (Wallets page, ?wallet=ID), if it
 * can take new operations — used to preselect it, never guessed otherwise.
 */
function useContextWallet(): number | undefined {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const wallets = useMasterList('wallets');
  const id = pathname === '/wallets' ? Number(params.get('wallet')) : NaN;
  return wallets.data?.some((w) => w.id === id && w.status === 'active') ? id : undefined;
}

/**
 * Floating "+" quick actions on every page of the signed-in app: each one
 * opens the existing form (same validation, API, cache refresh and feedback),
 * one at a time. Hidden while a dialog or the navigation drawer is open.
 */
export function QuickActions({ suspended }: { suspended?: boolean }) {
  const [active, setActive] = useState<QuickAction | null>(null);
  const { period } = usePeriod();
  const dialogOpen = useDialogOpen();
  const walletId = useContextWallet();
  const hidden = suspended || dialogOpen || active !== null;

  // Toasts share the bottom-left corner: lift them above the button while it shows.
  useEffect(() => {
    if (hidden) return;
    document.documentElement.dataset.quickActions = '';
    return () => {
      delete document.documentElement.dataset.quickActions;
    };
  }, [hidden]);

  const open = (a: QuickAction) => () => setActive((current) => current ?? a);
  const close = () => setActive(null);
  const actions: FloatingAction[] = [
    { key: 'income', label: t('إضافة دخل'), hint: t('مرتب، عائد، أو أي دخل'), icon: <ArrowDownLeft className="size-[18px]" />, tone: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300', onSelect: open('income') },
    { key: 'expense', label: t('إضافة مصروف'), hint: t('من أي محفظة وتصنيف'), icon: <ArrowUpRight className="size-[18px]" />, tone: 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300', onSelect: open('expense') },
    { key: 'transfer', label: t('تحويل بين المحافظ'), hint: t('مع معاينة الرسوم إن وُجدت'), icon: <ArrowLeftRight className="size-[18px]" />, tone: 'bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300', onSelect: open('transfer') },
    { key: 'debt', label: t('إضافة دين'), hint: t('مال اقترضته'), icon: <Landmark className="size-[18px]" />, tone: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300', onSelect: open('debt') },
    { key: 'loan', label: t('إضافة سلفة'), hint: t('مال أعطيته لشخص'), icon: <HandCoins className="size-[18px]" />, tone: 'bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300', onSelect: open('loan') },
  ];

  return (
    <>
      <FloatingActionMenu label={t('إضافة سريعة')} actions={actions} hidden={hidden} />
      {(active === 'income' || active === 'expense') && <TransactionFormModal kind={active} period={period} defaultWalletId={walletId} onClose={close} />}
      {active === 'transfer' && <TransferFormModal defaultFromId={walletId} onClose={close} />}
      {(active === 'debt' || active === 'loan') && <SettlementFormModal kind={active} defaultWalletId={walletId} onClose={close} />}
    </>
  );
}

import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, HandCoins, Landmark } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { type FloatingAction, FloatingActionMenu } from '../../components/ui/FloatingActionMenu';
import { Modal } from '../../components/ui/Modal';
import { cn } from '../../lib/cn';
import { usePeriod } from '../../state/period';
import { useMasterList } from '../settings/hooks';
import { SettlementFormModal } from '../settlements/forms';
import { TransactionFormModal } from '../transactions/TransactionFormModal';
import type { TxCarry } from '../transactions/TransactionFormModal';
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
 * Quick actions on every page of the signed-in app: each one opens the
 * existing form (same validation, API, cache refresh and feedback), one at a
 * time.
 * - Desktop (lg and up): the floating "+" menu, hidden while a dialog is open.
 * - Phones and tablets: the bottom navigation's "+" opens the «إضافة عملية»
 *   sheet (`sheetOpen`); the floating button is not shown there.
 */
export function QuickActions({ suspended, sheetOpen = false, onSheetClose }: { suspended?: boolean; sheetOpen?: boolean; onSheetClose?: () => void }) {
  const [active, setActive] = useState<QuickAction | null>(null);
  // Expense ⇄ income switched inside the phone form: what was entered so far.
  const [carry, setCarry] = useState<TxCarry | undefined>(undefined);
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
  const close = () => {
    setActive(null);
    setCarry(undefined);
  };
  const actions: FloatingAction[] = [
    { key: 'income', label: t('إضافة دخل'), hint: t('مرتب، عائد، أو أي دخل'), icon: <ArrowDownLeft className="size-[18px]" />, tone: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300', onSelect: open('income') },
    { key: 'expense', label: t('إضافة مصروف'), hint: t('من أي محفظة وتصنيف'), icon: <ArrowUpRight className="size-[18px]" />, tone: 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300', onSelect: open('expense') },
    { key: 'transfer', label: t('تحويل بين المحافظ'), hint: t('مع معاينة الرسوم إن وُجدت'), icon: <ArrowLeftRight className="size-[18px]" />, tone: 'bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300', onSelect: open('transfer') },
    { key: 'debt', label: t('إضافة دين'), hint: t('مال اقترضته'), icon: <Landmark className="size-[18px]" />, tone: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300', onSelect: open('debt') },
    { key: 'loan', label: t('إضافة سلفة'), hint: t('مال أعطيته لشخص'), icon: <HandCoins className="size-[18px]" />, tone: 'bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300', onSelect: open('loan') },
  ];

  // The sheet closes first, then the chosen form opens (one dialog at a time).
  const choose = (a: QuickAction) => () => {
    onSheetClose?.();
    setActive((current) => current ?? a);
  };

  return (
    <>
      <FloatingActionMenu label={t('إضافة سريعة')} actions={actions} hidden={hidden} className="max-lg:hidden" />
      <AddSheet open={sheetOpen && active === null} onClose={() => onSheetClose?.()} onChoose={choose} />
      {(active === 'income' || active === 'expense') && (
        <TransactionFormModal
          key={active}
          kind={active}
          period={period}
          defaultWalletId={walletId}
          initial={carry}
          onSwitchKind={(k, c) => {
            setCarry(c);
            setActive(k);
          }}
          onClose={close}
        />
      )}
      {active === 'transfer' && <TransferFormModal defaultFromId={walletId} onClose={close} />}
      {(active === 'debt' || active === 'loan') && <SettlementFormModal kind={active} defaultWalletId={walletId} onClose={close} />}
    </>
  );
}

/** «إضافة عملية»: expense and income first (the everyday ones), then transfer, loan and debt. */
function AddSheet({ open, onClose, onChoose }: { open: boolean; onClose: () => void; onChoose: (a: QuickAction) => () => void }) {
  const main: { key: QuickAction; label: string; hint: string; icon: ReactNode; tone: string }[] = [
    { key: 'expense', label: t('مصروف'), hint: t('مبلغ صرفته من محفظة'), icon: <ArrowUpRight className="size-[22px]" />, tone: 'bg-rose-500/10 text-rose-700 dark:bg-rose-400/[0.13] dark:text-rose-400' },
    { key: 'income', label: t('دخل'), hint: t('مبلغ استلمته في محفظة'), icon: <ArrowDownLeft className="size-[22px]" />, tone: 'bg-emerald-600/10 text-emerald-700 dark:bg-emerald-400/[0.13] dark:text-emerald-400' },
  ];
  const more: typeof main = [
    { key: 'transfer', label: t('تحويل'), hint: t('بين محافظك'), icon: <ArrowLeftRight className="size-5" />, tone: 'bg-sky-600/10 text-sky-700 dark:bg-sky-400/[0.13] dark:text-sky-400' },
    { key: 'loan', label: t('سلفة'), hint: t('أقرضت شخصاً'), icon: <HandCoins className="size-5" />, tone: 'bg-violet-600/10 text-violet-700 dark:bg-violet-400/15 dark:text-violet-400' },
    { key: 'debt', label: t('دين'), hint: t('اقترضت من شخص'), icon: <Landmark className="size-5" />, tone: 'bg-slate-100 text-slate-600 dark:bg-slate-850 dark:text-slate-400' },
  ];
  const tile = 'flex min-w-0 rounded-2xl border border-slate-200 bg-slate-50 text-slate-900 transition-colors hover:border-slate-300 active:bg-slate-100 dark:border-slate-800 dark:bg-slate-950 dark:text-white dark:hover:border-slate-700 dark:active:bg-slate-900';
  return (
    <Modal open={open} onClose={onClose} title={t('إضافة عملية')} size="md" guard={false}>
      <div className="grid grid-cols-2 gap-2.5">
        {main.map((a) => (
          <button key={a.key} type="button" onClick={onChoose(a.key)} data-autofocus={a.key === 'expense' ? '' : undefined} className={cn(tile, 'min-h-[124px] flex-col items-start gap-2.5 p-3.5 text-start')}>
            <span className={cn('grid size-11 place-items-center rounded-[14px]', a.tone)} aria-hidden>
              {a.icon}
            </span>
            <span className="flex flex-col gap-0.5">
              <span className="text-base font-extrabold">{a.label}</span>
              <span className="text-xs leading-5 text-slate-500 dark:text-slate-400">{a.hint}</span>
            </span>
          </button>
        ))}
      </div>
      <div className="mt-2.5 grid grid-cols-3 gap-2.5">
        {more.map((a) => (
          <button key={a.key} type="button" onClick={onChoose(a.key)} className={cn(tile, 'min-h-[92px] flex-col items-center justify-center gap-1 px-1 py-2 text-center text-[13px] font-extrabold')}>
            <span className={cn('grid size-9 place-items-center rounded-xl', a.tone)} aria-hidden>
              {a.icon}
            </span>
            {a.label}
            <span className="text-[10px] font-semibold leading-tight text-slate-500 dark:text-slate-400">{a.hint}</span>
          </button>
        ))}
      </div>
      <p className="mx-1 mt-3.5 text-xs leading-5 text-slate-500 dark:text-slate-400">{t('التحويل والسلفة والدين حركات قيمة — لا تُحسب دخلاً أو مصروفاً.')}</p>
    </Modal>
  );
}

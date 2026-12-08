/**
 * A wallet's merges (P1·S9), on its screen: an old wallet says which account it was merged into, an account lists
 * the wallets merged into it, both with «تراجع عن الدمج»; a wallet that can be merged offers «دمج في حساب».
 */
import { type WalletConsolidation, formatCount, t } from '@pfm/shared';
import { GitMerge, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { formatShortDate } from '../../lib/format';
import { ConsolidationWizard } from './ConsolidationWizard';
import { useConsolidationMutations, useConsolidations } from './hooks';
import { canMergeFrom, mergedHere, mergedInto, settingLine, undoMessage } from './logic';

interface WalletRef {
  id: number;
  name: string;
  status: string;
  isCreditCard?: boolean;
}

export function WalletConsolidations({ wallet }: { wallet: WalletRef }) {
  const list = useConsolidations();
  const { undo } = useConsolidationMutations();
  const toast = useToast();
  const [merging, setMerging] = useState(false);
  const [toUndo, setToUndo] = useState<WalletConsolidation | null>(null);
  if (wallet.isCreditCard) return null;

  const confirmUndo = () => {
    const c = toUndo;
    if (!c) return;
    undo.mutate(c.id, {
      onSuccess: (r) => {
        toast.success(t('تم التراجع عن دمج «{0}»', [r.consolidation.sourceWalletName]));
        if (r.kept.length) toast.info(t('{0} من الإعدادات اتغيرت بعد الدمج فاتسابت زي ما هي: {1}', [formatCount(r.kept.length), r.kept.map(settingLine).join('، ')]));
        if (r.nameKept) toast.info(t('الاسم القديم مستخدم لمحفظة تانية، فالمحفظة احتفظت باسمها الحالي'));
      },
      onError: (e) => toast.error(e instanceof ApiError ? e.message : t('تعذر التراجع')),
      onSettled: () => setToUndo(null),
    });
  };

  return (
    <>
      <ConsolidationsCard
        wallet={wallet}
        consolidations={list.data}
        busy={undo.isPending}
        onMerge={() => setMerging(true)}
        onUndo={setToUndo}
      />
      {merging && <ConsolidationWizard sourceId={wallet.id} onClose={() => setMerging(false)} />}
      <ConfirmDialog
        open={!!toUndo}
        title={t('تراجع عن الدمج')}
        message={toUndo ? undoMessage(toUndo) : ''}
        confirmLabel={t('تراجع')}
        busy={undo.isPending}
        onConfirm={confirmUndo}
        onCancel={() => setToUndo(null)}
      />
    </>
  );
}

/** The card's content (no data fetching): for the wallet's screen and the tests. */
export function ConsolidationsCard({
  wallet,
  consolidations,
  busy = false,
  onMerge,
  onUndo,
}: {
  wallet: WalletRef;
  consolidations: WalletConsolidation[] | undefined;
  busy?: boolean;
  onMerge: () => void;
  onUndo: (c: WalletConsolidation) => void;
}) {
  const into = mergedInto(consolidations, wallet.id);
  const here = mergedHere(consolidations, wallet.id);
  const mergeable = canMergeFrom(wallet) && !into;
  if (!into && here.length === 0 && !mergeable) return null;
  return (
    <Card>
      <CardHeader
        title={t('دمج المحافظ')}
        subtitle={t('محفظة كانت طريقة للوصول لفلوس حساب تاني تتحول لوسيلة دفع عليه، وتاريخها يفضل زي ما هو')}
        icon={<GitMerge className="size-4" />}
        actions={
          mergeable ? (
            <Button size="sm" variant="secondary" onClick={onMerge}>
              {t('دمج في حساب')}
            </Button>
          ) : undefined
        }
      />
      <div className="flex flex-col gap-2 px-5 py-3 text-sm">
        {into && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/50">
            <p>{t('تم دمجها في «{0}» يوم {1} — سجلها كله محفوظ هنا', [into.targetWalletName, formatShortDate(into.date)])}</p>
            <Button size="sm" variant="ghost" icon={<Undo2 className="size-4" />} onClick={() => onUndo(into)} disabled={busy}>
              {t('تراجع عن الدمج')}
            </Button>
          </div>
        )}
        {here.length > 0 && (
          <>
            <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">{t('محافظ مدمجة في «{0}»', [wallet.name])}</p>
            <ul className="flex flex-col divide-y divide-slate-100 dark:divide-slate-800">
              {here.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="font-medium text-slate-800 dark:text-slate-100">{c.sourceWalletName}</p>
                    <p className="text-xs text-slate-500">
                      {t('سجل حتى {0}', [formatShortDate(c.date)])} · {t('وسيلة الدفع «{0}»', [c.instrumentName])}
                      {Number(c.transferAmount) > 0 && (
                        <span>
                          {' · '}
                          {t('تحويل')} <MoneyText value={c.transferAmount} currency={c.currency} />
                        </span>
                      )}
                      {Number(c.adjustmentAmount) > 0 && (
                        <span>
                          {' · '}
                          {t('تسوية')} <MoneyText value={c.adjustmentAmount} currency={c.currency} />
                        </span>
                      )}
                    </p>
                  </div>
                  <Button size="sm" variant="ghost" icon={<Undo2 className="size-4" />} onClick={() => onUndo(c)} disabled={busy}>
                    {t('تراجع')}
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Card>
  );
}

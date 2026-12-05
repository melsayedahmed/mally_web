/**
 * The portfolio's performance setting: the starting value below which a period's time-weighted return is also shown
 * from the first day the portfolio reached it (nothing recorded changes; only how returns are presented).
 */
import { type InvestmentPortfolio, t } from '@pfm/shared';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { TextField } from '../../components/ui/Field';
import { useToast } from '../../components/ui/Toast';
import { ApiError, api } from '../../lib/api';
import { useQueryClient } from '@tanstack/react-query';
import { INVESTMENTS_KEY } from './hooks';

export function PerformanceSettings({ portfolio }: { portfolio: InvestmentPortfolio }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [value, setValue] = useState(String(Number(portfolio.performanceMinStart ?? '1000')));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await api.post(`/investments/portfolios/${portfolio.id}/performance-settings`, { minStart: value.trim() });
      await qc.invalidateQueries({ queryKey: [INVESTMENTS_KEY] });
      toast.success(t('تم الحفظ'));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('تعذر الحفظ'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">{t('قياس الأداء')}</h3>
      <p className="text-xs leading-5 text-slate-500">
        {t('لو فترة بدأت والمحفظة أقل من المبلغ ده (أو من 10% من رأس المال اللي دخلها بعد كده)، العائد المرجّح زمنياً بيتعرض كمان من أول يوم وصلت فيه المحفظة للحجم ده، لأن نسبة على مبلغ صغير مضللة. الرقم الأساسي دايمًا العائد على رأس المال المستثمر. اكتب 0 لإلغاء الحد الأدنى. لا يتغير أي شيء مسجل.')}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-48">
          <TextField label={t('أقل قيمة بداية (ج.م)')} inputMode="decimal" dir="ltr" value={value} onChange={(e) => setValue(e.target.value)} error={error} />
        </div>
        <Button size="sm" variant="secondary" loading={busy} onClick={() => void save()} disabled={portfolio.status !== 'active'}>
          {t('حفظ')}
        </Button>
      </div>
    </div>
  );
}

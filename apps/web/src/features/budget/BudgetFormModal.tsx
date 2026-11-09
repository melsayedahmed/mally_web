import { type MonthlyBudgetLine, type Period, budgetSetSchema, periodLabel } from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { Button } from '../../components/ui/Button';
import { MoneyField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { cn } from '../../lib/cn';
import { useEntityForm } from '../settings/useEntityForm';
import { useSetBudget } from './hooks';
import { t } from '@pfm/shared';

export function BudgetFormModal({ line, period, onClose }: { line: MonthlyBudgetLine; period: Period; onClose: () => void }) {
  const setBudget = useSetBudget();
  const { form, set, errors, submit } = useEntityForm({
    scope: (line.budgetSource === 'month' ? 'month' : 'default') as 'default' | 'month',
    amount: line.budgetSource === 'month' ? (line.budget ?? '') : (line.defaultBudget ?? ''),
  });
  const label = periodLabel(period);
  const prepare = (f: typeof form) => ({ year: period.year, month: period.month, scope: f.scope, amount: f.amount.trim() === '' ? null : f.amount });
  const onSubmit = submit(budgetSetSchema, (data) => setBudget.mutateAsync({ categoryId: line.categoryId, ...data }), t('تم حفظ الميزانية'), onClose, prepare);

  const scopes = [
    { value: 'default' as const, title: t('كل الشهور'), text: t('الميزانية الشهرية الافتراضية للتصنيف — تُطبق على كل شهر ليس له ميزانية خاصة.') },
    { value: 'month' as const, title: t('{0} فقط', [label]), text: t('ميزانية خاصة بهذا الشهر تتقدم على الميزانية الافتراضية.') },
  ];

  return (
    <Modal
      open
      onClose={onClose}
      busy={setBudget.isPending}
      size="sm"
      title={t('ميزانية {0}', [line.name])}
      description={t('المصروف الفعلي في {0}: {1}', [label, formatMoney(line.actual)])}
      footer={
        <>
          {line.budgetSource === 'month' && (
            <Button
              variant="ghost"
              className="me-auto"
              disabled={setBudget.isPending}
              onClick={() =>
                setBudget.mutateAsync({ categoryId: line.categoryId, year: period.year, month: period.month, scope: 'month', amount: null }).then(onClose)
              }
            >
              {t('إزالة ميزانية الشهر')}
            </Button>
          )}
          <Button data-cancel variant="secondary" onClick={onClose} disabled={setBudget.isPending}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="budget-form" loading={setBudget.isPending}>
            {t('حفظ')}
          </Button>
        </>
      }
    >
      <form id="budget-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <fieldset className="grid gap-2">
          <legend className="mb-1.5 text-sm font-medium text-slate-700 dark:text-slate-300">{t('تطبيق الميزانية على')}</legend>
          {scopes.map((s) => (
            <label
              key={s.value}
              className={cn(
                'flex cursor-pointer gap-3 rounded-xl border p-3 transition',
                form.scope === s.value ? 'border-brand-500 bg-brand-50/50 dark:bg-brand-500/10' : 'border-slate-200 dark:border-slate-700',
              )}
            >
              <input
                type="radio"
                name="scope"
                value={s.value}
                checked={form.scope === s.value}
                onChange={() => {
                  set('scope', s.value);
                  set('amount', s.value === 'month' ? (line.budgetSource === 'month' ? (line.budget ?? '') : '') : (line.defaultBudget ?? ''));
                }}
                className="mt-1 accent-brand-700"
              />
              <span>
                <span className="block text-sm font-medium text-slate-800 dark:text-slate-100">{s.title}</span>
                <span className="block text-xs leading-5 text-slate-500">{s.text}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <MoneyField
          label={t('مبلغ الميزانية')}
          value={form.amount}
          onChange={(e) => set('amount', e.target.value)}
          error={errors.amount}
          hint={form.scope === 'default' ? t('اتركه فارغاً لإلغاء الميزانية الافتراضية') : t('اتركه فارغاً لإزالة ميزانية هذا الشهر')}
        />
      </form>
    </Modal>
  );
}

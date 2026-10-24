import { CorporateActionsPanel } from '../features/investments/corporate-actions';
import { InvestmentSectionNav } from '../features/investments/section-nav';
import { t } from '@pfm/shared';

/**
 * /investments/actions — corporate actions across portfolios: bonus shares,
 * splits, rights issues, spin-offs and cash dividends, with filters, the
 * detail of each action and the form with its preview.
 */
export function InvestmentActionsPage() {
  return (
    <div className="flex flex-col gap-5">
      <InvestmentSectionNav />
      <div>
        <h1 className="text-lg font-bold text-slate-900 dark:text-white">{t('الإجراءات المؤسسية')}</h1>
        <p className="text-xs leading-5 text-slate-500">{t('أسهم مجانية، تجزئة وتجميع، حقوق اكتتاب، انقسامات وتوزيعات عينية، وتوزيعات نقدية — وأثر كل منها على رصيدك وتكلفتك ونقديتك.')}</p>
      </div>
      <CorporateActionsPanel />
    </div>
  );
}

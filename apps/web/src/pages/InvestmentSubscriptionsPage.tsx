import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Button } from '../components/ui/Button';
import { segment, segmented } from '../components/ui/Filters';
import { InvestmentSectionNav } from '../features/investments/section-nav';
import { ApplicationFormModal, OfferingFormModal } from '../features/investments/subscriptions/forms';
import { type AppFilters, ApplicationsPanel, CashPanel, OpportunitiesPanel, OverviewPanel, RightsPanel } from '../features/investments/subscriptions/panels';
import { cn } from '../lib/cn';
import { t as tl } from '@pfm/shared';

const TABS = [
  { key: 'overview', label: tl('نظرة عامة') },
  { key: 'opportunities', label: tl('الفرص') },
  { key: 'applications', label: tl('طلباتي') },
  { key: 'allocation', label: tl('نتائج التخصيص') },
  { key: 'rights', label: tl('حقوق الاكتتاب') },
  { key: 'cash', label: tl('المدفوعات والاسترداد') },
  { key: 'history', label: tl('السجل') },
] as const;
type Tab = (typeof TABS)[number]['key'];

/**
 * /investments/subscriptions — IPOs, offerings and rights issues: the
 * opportunities (official calendar and yours), your applications with their
 * payments, allocation results and refunds, your rights positions, and the
 * overview of actual vs pending money. Nothing here is sent to a broker.
 */
export function InvestmentSubscriptionsPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const tab: Tab = (TABS.some((t) => t.key === params.get('tab')) ? params.get('tab') : 'overview') as Tab;
  const setTab = (t: Tab) => setParams((p) => (t === 'overview' ? p.delete('tab') : p.set('tab', t), p), { replace: true });
  const [filters, setFilters] = useState<AppFilters>({});
  const [dialog, setDialog] = useState<'offering' | 'application' | null>(null);

  return (
    <div className="flex flex-col gap-5">
      <InvestmentSectionNav />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-lg font-bold text-slate-900 dark:text-white">{tl('الاكتتابات وحقوق الاكتتاب')}</h1>
          <p className="max-w-2xl text-xs leading-5 text-slate-500">
            {tl('الطروحات العامة والثانوية وزيادات رأس المال: الأحقية، الطلبات، الدفع، التخصيص، الاسترداد والأسهم المستلمة. سجل لمتابعتك فقط — لا يُرسل أي طلب لشركة السمسرة أو البورصة، ولا تتحرك أي أموال قبل أن تسجلها.')}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setDialog('offering')}>
            {tl('تسجيل طرح')}
          </Button>
          <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setDialog('application')}>
            {tl('طلب اكتتاب')}
          </Button>
        </div>
      </div>
      <div className="max-w-full overflow-x-auto">
        <div role="tablist" aria-label={tl('أقسام الاكتتابات')} className={cn(segmented, 'w-max')}>
          {TABS.map((t) => (
            <button key={t.key} type="button" role="tab" id={`sub-${t.key}`} aria-selected={tab === t.key} aria-controls={`sub-panel-${t.key}`} onClick={() => setTab(t.key)} className={cn(segment(tab === t.key), 'whitespace-nowrap px-3 py-1.5')}>
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div role="tabpanel" id={`sub-panel-${tab}`} aria-labelledby={`sub-${tab}`}>
        {tab === 'overview' && <OverviewPanel f={filters} setF={setFilters} />}
        {tab === 'opportunities' && <OpportunitiesPanel onNew={() => setDialog('offering')} />}
        {tab === 'applications' && <ApplicationsPanel mode="active" onNew={() => setDialog('application')} />}
        {tab === 'allocation' && <ApplicationsPanel mode="allocation" />}
        {tab === 'rights' && <RightsPanel />}
        {tab === 'cash' && <CashPanel />}
        {tab === 'history' && <ApplicationsPanel mode="history" />}
      </div>
      {dialog === 'offering' && <OfferingFormModal onClose={() => setDialog(null)} onSaved={(id) => navigate(`/investments/subscriptions/offerings/${id}`)} />}
      {dialog === 'application' && <ApplicationFormModal onClose={() => setDialog(null)} onSaved={(id) => navigate(`/investments/subscriptions/applications/${id}`)} />}
    </div>
  );
}

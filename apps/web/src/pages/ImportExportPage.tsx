import { Download, History, Upload } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { segment, segmented } from '../components/ui/Filters';
import { ExportPanel } from '../features/import-export/ExportPanel';
import { ImportHistory } from '../features/import-export/ImportHistory';
import { ImportWizard } from '../features/import-export/ImportWizard';
import { t as tl } from '@pfm/shared';

const TABS = [
  { key: 'import', label: tl('استيراد البيانات'), icon: Upload },
  { key: 'export', label: tl('تصدير البيانات'), icon: Download },
  { key: 'history', label: tl('سجل الاستيراد'), icon: History },
] as const;
type Tab = (typeof TABS)[number]['key'];

/** /import-export — import from Excel/CSV (with preview), export to Excel/CSV/PDF, import history. */
export function ImportExportPage() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.some((t) => t.key === params.get('tab')) ? (params.get('tab') as Tab) : 'import';
  return (
    <div className="flex flex-col gap-4">
      <div className={`${segmented} self-start`} role="tablist" aria-label={tl('الاستيراد والتصدير')}>
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={`${segment(tab === t.key)} px-3 py-1.5 text-[13px]`}
            onClick={() => setParams(t.key === 'import' ? {} : { tab: t.key }, { replace: true })}
          >
            <t.icon className="size-4" aria-hidden />
            {t.label}
          </button>
        ))}
      </div>
      {/* The wizard stays mounted while switching tabs so an import in progress isn't lost. */}
      <div hidden={tab !== 'import'}>
        <ImportWizard />
      </div>
      {tab === 'export' && <ExportPanel />}
      {tab === 'history' && <ImportHistory />}
    </div>
  );
}

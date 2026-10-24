import { periodLabel } from '@pfm/shared';
import { Construction } from 'lucide-react';
import { Card } from '../components/ui/Card';
import type { NavItem } from '../components/layout/navigation';
import { usePeriod } from '../state/period';
import { t } from '@pfm/shared';

/** Placeholder for screens whose backend foundation exists but whose UI comes next. */
export function ComingSoonPage({ item }: { item: NavItem }) {
  const { period } = usePeriod();
  const Icon = item.icon;
  return (
    <Card className="flex flex-col items-center px-6 py-16 text-center">
      <div className="relative mb-5">
        <div className="grid size-16 place-items-center rounded-2xl bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-300">
          <Icon className="size-8" />
        </div>
        <span className="absolute -bottom-1 -left-1 grid size-7 place-items-center rounded-full bg-amber-100 text-amber-700 ring-4 ring-white dark:ring-slate-900">
          <Construction className="size-3.5" />
        </span>
      </div>
      <h2 className="text-lg font-bold text-slate-900 dark:text-white">{item.label}</h2>
      <p className="mt-2 max-w-md text-sm leading-6 text-slate-500">{item.description}</p>
      {item.usesPeriod && (
        <p className="mt-4 rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-500 dark:bg-slate-800">
          {t('ستعرض هذه الشاشة بيانات {0}', [periodLabel(period)])}
        </p>
      )}
      <p className="mt-6 text-xs text-slate-400">{t('هذه الشاشة قيد الإنشاء — الأساس المحاسبي وقاعدة البيانات جاهزان.')}</p>
    </Card>
  );
}

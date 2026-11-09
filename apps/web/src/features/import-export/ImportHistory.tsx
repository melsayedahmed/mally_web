import { formatCount } from '@pfm/shared';
import { DATASETS, type ImportBatchItem, type ImportBatchStatus } from '@pfm/shared';
import { Download, History, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, type BadgeTone, Card, CardHeader } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';
import { downloadFile, useImportHistory, useUndoImport } from './api';
import { formatBytes } from './ImportWizard';
import { t, translateText } from '@pfm/shared';

const STATUS: Record<ImportBatchStatus, { label: string; tone: BadgeTone }> = {
  completed: { label: t('مكتمل'), tone: 'success' },
  partial: { label: t('مكتمل جزئياً'), tone: 'warning' },
  failed: { label: t('فشل'), tone: 'danger' },
  undone: { label: t('تم التراجع'), tone: 'neutral' },
};
const n = (v: number) => formatCount(v);

export function ImportHistory() {
  const toast = useToast();
  const q = useImportHistory();
  const undo = useUndoImport();
  const [target, setTarget] = useState<ImportBatchItem | null>(null);

  return (
    <Card>
      <CardHeader title={t('سجل الاستيراد')} subtitle={t('عمليات الاستيراد في حسابك')} icon={<History className="size-4" />} />
      {q.isPending ? (
        <div className="flex flex-col gap-2 p-4">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      ) : q.isError ? (
        <ErrorState message={t('تعذر تحميل السجل')} onRetry={() => q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState icon={<History />} title={t('لا توجد عمليات استيراد بعد')} description={t('ستظهر هنا كل عملية استيراد مع نتيجتها، ويمكنك التراجع عنها.')} />
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {q.data.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
              <div className="min-w-0 flex-1 basis-60">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100" dir="auto">
                    {b.fileName}
                  </p>
                  <Badge tone={STATUS[b.status].tone}>{STATUS[b.status].label}</Badge>
                </div>
                <p className="mt-0.5 text-xs text-slate-500">
                  {formatTimestamp(b.createdAt)} · {b.dataset === 'price_history' ? t('أسعار تاريخية (مختبر الاستراتيجيات)') : translateText(DATASETS[b.dataset].label)} · {b.fileType.toUpperCase()} · {formatBytes(b.fileSize)}
                  {b.undoneAt && <>{' '}{t('· تم التراجع {0}', [formatTimestamp(b.undoneAt)])}</>}
                </p>
                {b.errorMessage && <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">{b.errorMessage}</p>}
              </div>
              <dl className="flex gap-4 text-center text-xs">
                {(
                  [
                    [t('الصفوف'), b.rowsTotal, 'text-slate-800 dark:text-slate-100'],
                    [t('استُورد'), b.rowsImported, 'text-emerald-600 dark:text-emerald-400'],
                    [t('تُخطي'), b.rowsSkipped, 'text-sky-600 dark:text-sky-400'],
                    [t('فشل'), b.rowsFailed, 'text-rose-600 dark:text-rose-400'],
                  ] as const
                ).map(([label, value, color]) => (
                  <div key={label}>
                    <dt className="text-slate-500">{label}</dt>
                    <dd className={`text-sm font-bold tabular-nums ${color}`}>{n(value)}</dd>
                  </div>
                ))}
              </dl>
              <div className="flex gap-1.5">
                {b.rowsFailed > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Download className="size-4" />}
                    onClick={() => downloadFile(`/imports/${b.id}/error-report?format=xlsx`, { fallbackName: 'import-errors.xlsx' }).catch((e) => toast.error(e instanceof ApiError ? e.message : t('تعذر التنزيل')))}
                  >
                    {t('الأخطاء')}
                  </Button>
                )}
                {b.canUndo && (
                  <Button size="sm" variant="secondary" icon={<Undo2 className="size-4" />} onClick={() => setTarget(b)}>
                    {t('تراجع')}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={target !== null}
        title={t('التراجع عن الاستيراد؟')}
        message={target ? t('سيتم حذف {0} سجل أنشأها استيراد «⁨{1}⁩» فقط (حتى لو عدّلتها لاحقاً). بياناتك السابقة لن تتأثر.', [n(target.rowsImported), target.fileName]) : ''}
        confirmLabel={t('تراجع')}
        busy={undo.isPending}
        onCancel={() => setTarget(null)}
        onConfirm={() =>
          target &&
          undo.mutate(target.id, {
            onSuccess: () => {
              toast.success(t('تم التراجع عن الاستيراد'));
              setTarget(null);
            },
            onError: (e) => {
              toast.error(e instanceof ApiError ? e.message : t('تعذر التراجع'));
              setTarget(null);
            },
          })
        }
      />
    </Card>
  );
}

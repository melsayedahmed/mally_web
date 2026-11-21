/**
 * The deployment history on the status page: every deployment, automatic
 * (GitHub Actions after CI) or manual (a person on the server), newest first,
 * with its result. Read from the host's history file; when that file can't be
 * read the page says so (unknown), it never shows an empty list as "none".
 */
import type { AdminSystemStatus, DeployRecord } from '@pfm/shared';
import { t } from '@pfm/shared';
import { Rocket } from 'lucide-react';
import { Badge, type BadgeTone, Card, CardHeader } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/States';
import { formatTimestamp } from '../../lib/format';
import { duration } from './monitoring';

export const deployResult = (r: DeployRecord['result']): { label: string; tone: BadgeTone } =>
  (({
    deployed: { label: t('نُشر بنجاح'), tone: 'success' },
    already_deployed: { label: t('منشور بالفعل'), tone: 'neutral' },
    rolled_back: { label: t('فشل وأُعيدت النسخة السابقة'), tone: 'warning' },
    failed: { label: t('فشل'), tone: 'danger' },
    needs_approval: { label: t('يحتاج موافقة (ترحيل جديد)'), tone: 'info' },
    needs_manual: { label: t('يحتاج نشراً يدوياً'), tone: 'info' },
    refused: { label: t('رُفض الطلب'), tone: 'neutral' },
  }) satisfies Record<DeployRecord['result'], { label: string; tone: BadgeTone }>)[r];

export function DeploymentsCard({ deployments }: { deployments: AdminSystemStatus['deployments'] }) {
  const last = deployments.records.find((d) => d.result === 'deployed');
  return (
    <Card>
      <CardHeader
        title={t('سجل النشر')}
        subtitle={last ? t('آخر نشر ناجح {0}', [formatTimestamp(last.at)]) : t('النشر التلقائي بعد نجاح الاختبارات، واليدوي عند وجود ترحيل أو تغيير في البنية')}
        icon={<Rocket className="size-4" />}
        actions={!deployments.available ? <Badge tone="neutral">{t('غير معروف')}</Badge> : undefined}
      />
      {!deployments.available ? (
        <EmptyState compact title={t('سجل النشر غير متاح هنا')} description={t('يُقرأ من ملف على الخادم؛ غير مُثبَّت أو غير مقروء في هذه البيئة.')} />
      ) : deployments.records.length === 0 ? (
        <EmptyState compact title={t('لم يُسجَّل أي نشر بعد')} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
                <th className="px-5 py-2 text-start font-semibold">{t('الوقت')}</th>
                <th className="px-3 py-2 text-start font-semibold">{t('النوع')}</th>
                <th className="px-3 py-2 text-start font-semibold">{t('النسخة')}</th>
                <th className="px-3 py-2 text-start font-semibold">{t('النتيجة')}</th>
                <th className="px-3 py-2 text-start font-semibold">{t('المدة')}</th>
                <th className="px-5 py-2 text-start font-semibold">{t('ملاحظة')}</th>
              </tr>
            </thead>
            <tbody>
              {deployments.records.map((d) => {
                const r = deployResult(d.result);
                return (
                  <tr key={`${d.at}-${d.commit}`} className="border-b border-slate-100 align-top last:border-0 dark:border-slate-800/80">
                    <td className="num whitespace-nowrap px-5 py-2 text-slate-600 dark:text-slate-300">{formatTimestamp(d.at)}</td>
                    <td className="px-3 py-2">
                      <Badge tone={d.kind === 'auto' ? 'info' : 'neutral'} dot={false}>
                        {d.kind === 'auto' ? t('تلقائي') : t('يدوي')}
                      </Badge>
                    </td>
                    <td className="px-3 py-2">
                      <span dir="ltr" className="num text-xs" title={d.previous ? t('السابقة: {0}', [d.previous.slice(0, 12)]) : undefined}>
                        {d.commit.slice(0, 12)}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <Badge tone={r.tone}>{r.label}</Badge>
                    </td>
                    <td className="num whitespace-nowrap px-3 py-2 text-slate-600 dark:text-slate-300">{d.durationSeconds === null ? '—' : duration(d.durationSeconds)}</td>
                    <td className="px-5 py-2 text-xs leading-5 text-slate-500">
                      {d.message ?? '—'}
                      {d.source === 'log' && <span className="ms-1 text-slate-400">({t('من سجلات النشر السابقة')})</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

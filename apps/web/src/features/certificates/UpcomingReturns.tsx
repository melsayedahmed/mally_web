/**
 * العوائد القادمة: the expected returns not received yet, in the server's
 * order (overdue first, then the nearest). Each shows its full date (day,
 * month and year, in the interface language); an overdue one says so in words
 * and colour. «استلام» shows only once a return is due (today or overdue).
 */
import { type UpcomingCertificateReturn, t } from '@pfm/shared';
import { Button } from '../../components/ui/Button';
import { Badge, MoneyText } from '../../components/ui/Card';
import { formatDate } from '../../lib/format';
import { isReturnDue } from './display';

export function UpcomingReturnsList({ returns, onReceive }: { returns: readonly UpcomingCertificateReturn[]; onReceive: (r: UpcomingCertificateReturn) => void }) {
  return (
    <ul className="divide-y divide-slate-100 dark:divide-slate-800">
      {returns.map((r) => (
        <li key={r.returnId} data-overdue={r.overdue || undefined} className="flex items-center gap-3 px-4 py-3 text-sm sm:px-5">
          <span className="min-w-0 flex-1">
            <span className="block font-medium text-slate-800 dark:text-slate-100">
              {t('{0} · العائد {1}', [r.certificateNumber, r.sequence])}
              {r.destinationWalletName && <span className="ms-1 text-xs font-normal text-slate-500">← {r.destinationWalletName}</span>}
            </span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
              {/* Not .num: forcing left-to-right would scramble an Arabic date ("1 نوفمبر 2025"). */}
              <time dateTime={r.dueDate} className={r.overdue ? 'font-semibold text-rose-700 dark:text-rose-300' : 'text-slate-500'}>
                {formatDate(r.dueDate)}
              </time>
              {r.overdue && <Badge tone="danger">{t('متأخر')}</Badge>}
            </span>
          </span>
          <MoneyText value={r.expectedAmount} className="shrink-0 font-semibold" />
          {isReturnDue(r.dueDate) && (
            <Button size="sm" variant="secondary" className="shrink-0" onClick={() => onReceive(r)}>
              {t('استلام')}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

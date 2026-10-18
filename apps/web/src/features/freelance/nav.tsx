import { FREELANCE_RECEIPT_METHOD_LABELS, type FreelanceEvent, type FreelanceReceiptMethod } from '@pfm/shared';
import { Briefcase, FolderKanban, HandCoins, LayoutGrid, Tags } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { segment, segmented } from '../../components/ui/Filters';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { formatMoney } from '../../lib/money';

const SECTIONS = [
  { to: '/freelance', label: 'نظرة عامة', icon: LayoutGrid },
  { to: '/freelance/clients', label: 'العملاء', icon: Briefcase },
  { to: '/freelance/projects', label: 'المشاريع', icon: FolderKanban },
  { to: '/freelance/payments', label: 'الدفعات', icon: HandCoins },
  { to: '/freelance/tags', label: 'الوسوم', icon: Tags },
] as const;

export function FreelanceNav() {
  const path = useLocation().pathname;
  const current = [...SECTIONS].reverse().find((s) => path === s.to || (s.to !== '/freelance' && path.startsWith(`${s.to}/`)))?.to ?? '/freelance';
  return (
    <nav aria-label="أقسام الفريلانس" className="max-w-full overflow-x-auto">
      <ul className={cn(segmented, 'w-max')}>
        {SECTIONS.map(({ to, label, icon: Icon }) => (
          <li key={to}>
            <Link to={to} aria-current={current === to ? 'page' : undefined} className={cn(segment(current === to), 'flex items-center gap-1.5 whitespace-nowrap px-3 py-1.5 text-sm')}>
              <Icon className="size-4 shrink-0" aria-hidden />
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export const EVENT_LABELS: Record<FreelanceEvent['kind'], string> = {
  created: 'إنشاء المشروع',
  edited: 'تعديل البيانات',
  status_changed: 'تغيير الحالة',
  archived: 'أرشفة',
  restored: 'استعادة',
  stage_added: 'مرحلة جديدة',
  stage_edited: 'تعديل مرحلة',
  stage_status: 'حالة مرحلة',
  stages_reordered: 'ترتيب المراحل',
  obligation_added: 'دفعة مستحقة جديدة',
  obligation_edited: 'تعديل دفعة',
  obligation_cancelled: 'إلغاء دفعة',
  obligation_reopened: 'إعادة فتح دفعة',
  receipt_recorded: 'تحصيل',
  receipt_reversed: 'تراجع عن تحصيل',
};

/** One line describing an activity (amounts through the masked formatter). */
export function eventText(e: FreelanceEvent): string {
  const d = e.detail;
  const money = (v: unknown) => (typeof v === 'string' ? formatMoney(v) : '');
  switch (e.kind) {
    case 'created':
      return `قيمة التعاقد ${money(d.agreedAmount)}${d.stages ? ` · ${String(d.stages)} مراحل` : ''}`;
    case 'edited':
      return d.agreedFrom ? `قيمة التعاقد ${money(d.agreedFrom)} ← ${money(d.agreedTo)}` : 'تعديل بيانات المشروع';
    case 'status_changed':
      return `${String(d.fromLabel)} ← ${String(d.toLabel)}`;
    case 'stage_added':
      return String(d.name);
    case 'stage_edited':
      return d.from === d.to ? String(d.to) : `${String(d.from)} ← ${String(d.to)}`;
    case 'stage_status':
      return `${String(d.name)}: ${String(d.fromLabel)} ← ${String(d.toLabel)}`;
    case 'stages_reordered':
      return 'تغيير ترتيب المراحل';
    case 'obligation_added':
      return `${String(d.description)} · ${money(d.amount)} · ${typeof d.dueDate === 'string' ? formatShortDate(d.dueDate) : ''}`;
    case 'obligation_edited':
      return `${String(d.description)}${d.amountFrom ? ` · ${money(d.amountFrom)} ← ${money(d.amountTo)}` : ''}${typeof d.dueTo === 'string' ? ` · الاستحقاق ${formatShortDate(d.dueTo)}` : ''}`;
    case 'obligation_cancelled':
      return `${String(d.description)} — ${String(d.reason)}`;
    case 'obligation_reopened':
      return String(d.description);
    case 'receipt_recorded':
      return `${money(d.amount)} · ${FREELANCE_RECEIPT_METHOD_LABELS[d.method as FreelanceReceiptMethod] ?? ''}`;
    case 'receipt_reversed':
      return `${money(d.amount)}${d.walletName ? ` من ${String(d.walletName)}` : ' (بدون محفظة)'} — ${String(d.reason)}`;
    default:
      return '';
  }
}

import type { ActivityItem, AdminRange, AdminFinancialPrivacy, AdminWarning, SecurityEventItem } from '@pfm/shared';
import {
  Activity,
  BadgePlus,
  Download,
  Eye,
  KeyRound,
  type LucideIcon,
  LogIn,
  Pencil,
  ShieldAlert,
  Trash2,
  UserPlus,
  UserRoundPen,
  ShieldCheck,
  CircleCheck,
  TriangleAlert,
  ChevronLeft,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { APP_HOME } from '../../components/layout/navigation';
import { Badge, Card } from '../../components/ui/Card';
import { segment, segmented } from '../../components/ui/Filters';
import { EmptyState, Skeleton } from '../../components/ui/States';
import { formatTimestamp } from '../../lib/format';
import { cn } from '../../lib/cn';
import { adminActionText } from './security';
import { warningText } from './warnings';
import { t as tl } from '@pfm/shared';
import { appLocale } from '@pfm/shared';

export const ACCENTS = {
  brand: 'bg-brand-500/10 text-brand-600 dark:text-brand-400',
  sky: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
  violet: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
  amber: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  emerald: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  rose: 'bg-rose-500/10 text-rose-600 dark:text-rose-400',
} as const;

/** A metric card in the same style as the user dashboard's KPI cards. */
export function AdminStat({
  label,
  icon: Icon,
  accent = 'brand',
  children,
  hint,
  to,
}: {
  label: string;
  icon: LucideIcon;
  accent?: keyof typeof ACCENTS;
  children: ReactNode;
  hint?: ReactNode;
  /** Where the figure's records are listed (the whole card becomes a link). */
  to?: string;
}) {
  const card = (
    <Card interactive={Boolean(to)} className={cn('flex h-full flex-col p-4 sm:p-5', to && 'group-focus-visible:ring-2 group-focus-visible:ring-brand-500')}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-slate-500 sm:text-[13px] dark:text-slate-400">{label}</p>
        <span className={cn('grid size-7 shrink-0 place-items-center rounded-lg sm:size-8', ACCENTS[accent])}>
          <Icon className="size-4" aria-hidden />
        </span>
      </div>
      <div className="mt-2 text-lg font-extrabold leading-7 tracking-tight text-slate-900 sm:text-2xl sm:leading-8 dark:text-white">{children}</div>
      {hint && <div className="mt-1.5 text-[11px] leading-4 text-slate-500 sm:text-xs">{hint}</div>}
    </Card>
  );
  return to ? (
    <Link to={to} className="group block h-full rounded-2xl outline-none">
      {card}
    </Link>
  ) : (
    card
  );
}

/** Shown instead of platform money totals while too few accounts contribute (privacy). */
export function PrivacyNotice({ privacy }: { privacy: AdminFinancialPrivacy }) {
  return (
    <Card className="flex items-start gap-3 p-4 sm:p-5">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
        <ShieldCheck className="size-4" aria-hidden />
      </span>
      <div className="text-[13px] leading-6 text-slate-600 dark:text-slate-400">
        <p className="font-semibold text-slate-800 dark:text-slate-200">{tl('المجاميع المالية مخفية لحماية خصوصية المستخدمين')}</p>
        <p>
          {tl('تظهر مجاميع الأموال على مستوى المنصة عندما يكون لدى {0} حسابات على الأقل بيانات مالية (حالياً {1}). مع عدد أقل يمكن استنتاج أموال شخص بعينه من المجموع. الأعداد (المستخدمون والمعاملات والاستخدام) تبقى ظاهرة.', [privacy.minContributors, count(privacy.contributors)])}
        </p>
      </div>
    </Card>
  );
}

export const count = (n: number) => new Intl.NumberFormat(appLocale()).format(n);

const RANGE_LABELS: Record<AdminRange, string> = { '7d': tl('7 أيام'), '30d': tl('30 يوماً'), '90d': tl('90 يوماً'), '1y': tl('سنة') };

export function RangeTabs({ value, onChange, options }: { value: AdminRange; onChange: (r: AdminRange) => void; options: AdminRange[] }) {
  return (
    <div className={segmented} role="tablist" aria-label={tl('الفترة')}>
      {options.map((r) => (
        <button key={r} type="button" role="tab" aria-selected={value === r} className={segment(value === r)} onClick={() => onChange(r)}>
          {RANGE_LABELS[r]}
        </button>
      ))}
    </div>
  );
}

export const FEATURE_LABELS: Record<string, string> = {
  dashboard: tl('لوحة التحكم'),
  income: tl('الدخل'),
  expenses: tl('المصروفات'),
  transfers: tl('التحويلات'),
  wallets: tl('المحافظ'),
  gold: tl('الذهب والفضة'),
  certificates: tl('الشهادات البنكية'),
  associations: tl('الجمعيات'),
  loans: tl('السلف'),
  debts: tl('الديون'),
  budget: tl('الميزانية'),
  income_planning: tl('تخطيط الدخل'),
  payday: tl('يوم القبض'),
  reports: tl('التقارير'),
  settings: tl('الإعدادات'),
  import_export: tl('الاستيراد والتصدير'),
  recurring: tl('المعاملات المتكررة'),
  credit_cards: tl('بطاقات الائتمان'),
  installments: tl('تقسيط البطاقات'),
  investments: tl('محافظ البورصة'),
  clouds: tl('سحابات الادخار'),
  investment_goals: tl('أهداف الاستثمار'),
};

const ACTIVITY: Record<string, { icon: LucideIcon; text: (feature: string) => string }> = {
  account_created: { icon: UserPlus, text: () => tl('أنشأ حساباً جديداً') },
  login: { icon: LogIn, text: () => tl('سجّل الدخول') },
  password_changed: { icon: KeyRound, text: () => tl('غيّر كلمة المرور') },
  password_reset: { icon: KeyRound, text: () => tl('أعاد تعيين كلمة المرور') },
  profile_updated: { icon: UserRoundPen, text: () => tl('حدّث بيانات الحساب') },
  created: { icon: BadgePlus, text: (f) => tl('أضاف سجلاً في «{0}»', [f]) },
  updated: { icon: Pencil, text: (f) => tl('عدّل سجلاً في «{0}»', [f]) },
  deleted: { icon: Trash2, text: (f) => tl('حذف سجلاً من «{0}»', [f]) },
  viewed: { icon: Eye, text: (f) => tl('فتح «{0}»', [f]) },
  exported: { icon: Download, text: (f) => tl('صدّر تقرير «{0}»', [f]) },
};

/** "user@… أضاف سجلاً في «الذهب»" — the action only, never amounts. */
export function ActivityList({ items, showUser = true, empty }: { items: ActivityItem[]; showUser?: boolean; empty?: string }) {
  if (!items.length) return <EmptyState compact icon={<Activity />} title={empty ?? tl('لا يوجد نشاط بعد')} />;
  return (
    <ol className="relative ms-3 border-s border-slate-200 dark:border-slate-800">
      {items.map((item) => {
        const def = ACTIVITY[item.kind] ?? { icon: Activity, text: () => item.kind };
        const Icon = def.icon;
        return (
          <li key={item.id} className="relative ps-6 pb-4 last:pb-0">
            <span className="absolute -start-3.5 top-0 grid size-7 place-items-center rounded-full bg-white ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-700">
              <Icon className="size-3.5 text-slate-500" aria-hidden />
            </span>
            <p className="text-sm text-slate-700 dark:text-slate-200">
              {showUser && (
                <Link to={`/admin/users/${item.userId}`} dir="ltr" className="font-semibold text-slate-900 hover:underline dark:text-white">
                  {item.email}
                </Link>
              )}{' '}
              {def.text(FEATURE_LABELS[item.feature ?? ''] ?? item.feature ?? '')}
            </p>
            <p className="mt-0.5 text-xs text-slate-400">{formatTimestamp(item.createdAt)}</p>
          </li>
        );
      })}
    </ol>
  );
}

/** What needs attention (computed by the API), most severe first; each links to where it is handled. */
export function WarningList({ warnings }: { warnings: AdminWarning[] }) {
  if (!warnings.length) {
    return (
      <p className="flex items-center gap-2 px-5 py-4 text-sm text-slate-600 dark:text-slate-300">
        <CircleCheck className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
        {tl('لا يوجد ما يحتاج انتباهاً: المهام المجدولة وقاعدة البيانات والبريد ومزامنة الأسعار تعمل كما هو متوقع.')}
      </p>
    );
  }
  return (
    <ul className="divide-y divide-slate-100 dark:divide-slate-800/80">
      {warnings.map((w) => {
        const t = warningText(w);
        return (
          <li key={w.code}>
            <Link to={t.to} className="flex items-start gap-3 px-5 py-3 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40">
              <TriangleAlert className={cn('mt-0.5 size-4 shrink-0', w.severity === 'critical' ? 'text-rose-600 dark:text-rose-400' : 'text-amber-600 dark:text-amber-400')} aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                  {t.title}
                  <Badge tone={w.severity === 'critical' ? 'danger' : 'warning'} dot={false}>
                    {w.severity === 'critical' ? tl('عاجل') : tl('تنبيه')}
                  </Badge>
                </span>
                <span className="mt-0.5 block break-words text-xs leading-5 text-slate-500">{t.detail}</span>
              </span>
              <ChevronLeft className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** Latest administrator actions (from the security log): who, what, which account, when. */
export function AdminActionList({ items }: { items: SecurityEventItem[] }) {
  if (!items.length) return <EmptyState compact icon={<ShieldCheck />} title={tl('لم يُتخذ أي إجراء إداري بعد')} description={tl('إيقاف الحسابات وإعادة تفعيلها والإعلانات وتعديلات البورصة تظهر هنا.')} />;
  return (
    <ul className="divide-y divide-slate-100 dark:divide-slate-800/80">
      {items.map((e) => {
        const a = adminActionText(e);
        return (
          <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2.5 text-sm">
            <span className="min-w-0 text-slate-700 dark:text-slate-200">
              <span dir="ltr" className="font-semibold text-slate-900 dark:text-white">
                {e.userEmail ?? '—'}
              </span>{' '}
              {a.text}
              {a.targetUserId !== null && (
                <>
                  {' '}
                  <Link to={`/admin/users/${a.targetUserId}`} className="font-semibold text-brand-700 hover:underline dark:text-brand-400">
                    #{a.targetUserId}
                  </Link>
                </>
              )}
            </span>
            <span className="text-xs text-slate-400">{formatTimestamp(e.createdAt)}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function ChartSkeleton() {
  return <Skeleton className="h-60 w-full" />;
}

/** Shown when a signed-in non-admin opens an admin URL (the API refuses it too). */
export function AdminForbidden() {
  return (
    <Card>
      <EmptyState
        icon={<ShieldAlert />}
        title={tl('غير مصرح لك بالوصول')}
        description={tl('هذه الصفحة متاحة لمديري المنصة فقط.')}
        action={
          <Link to={APP_HOME} className="text-sm font-medium text-brand-700 hover:underline dark:text-brand-400">
            {tl('العودة إلى لوحة التحكم')}
          </Link>
        }
      />
    </Card>
  );
}

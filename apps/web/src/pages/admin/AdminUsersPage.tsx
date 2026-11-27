import type { AdminUserRow } from '@pfm/shared';
import { Users } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Badge, Card } from '../../components/ui/Card';
import { type Column, DataTable, cardFromColumns } from '../../components/ui/DataTable';
import { SearchBox, filterControl, useDebounced } from '../../components/ui/Filters';
import { EmptyState, ErrorState } from '../../components/ui/States';
import { filtersFromUrl } from '../../features/admin/filters';
import { type UserFilters, useAdminUsers } from '../../features/admin/hooks';
import { count } from '../../features/admin/ui';
import { formatTimestamp } from '../../lib/format';
import { t } from '@pfm/shared';

export const roleBadge = (role: AdminUserRow['role']) => (role === 'admin' ? <Badge tone="brand">{t('مدير')}</Badge> : <Badge>{t('مستخدم')}</Badge>);
export const statusBadge = (status: AdminUserRow['status']) =>
  status === 'active' ? <Badge tone="success">{t('نشط')}</Badge> : <Badge tone="danger">{t('موقوف')}</Badge>;
const PLANS: Record<AdminUserRow['plan'], string> = { free: t('مجاني'), trial: t('تجريبي'), pro: 'Pro', premium: 'Premium' };
export const planLabel = (p: AdminUserRow['plan']) => PLANS[p];

const columns: Column<AdminUserRow>[] = [
  {
    key: 'email',
    header: t('المستخدم'),
    render: (u) => (
      <div className="min-w-0">
        <p dir="ltr" className="truncate text-end font-semibold text-slate-900 dark:text-white">
          {u.email}
        </p>
        <p dir="ltr" className="text-end text-xs text-slate-500">
          {u.phone ?? '—'}
        </p>
      </div>
    ),
  },
  { key: 'role', header: t('الدور'), render: (u) => roleBadge(u.role) },
  { key: 'status', header: t('الحالة'), render: (u) => statusBadge(u.status) },
  { key: 'plan', header: t('الخطة'), render: (u) => planLabel(u.plan), hideOnMobile: true },
  { key: 'transactions', header: t('المعاملات'), render: (u) => <span className="num">{count(u.transactions)}</span>, align: 'end', hideOnMobile: true },
  { key: 'created', header: t('تاريخ التسجيل'), render: (u) => formatTimestamp(u.createdAt), sortValue: (u) => u.createdAt, hideOnMobile: true },
  { key: 'last_active', header: t('آخر نشاط'), render: (u) => (u.lastActiveAt ? formatTimestamp(u.lastActiveAt) : t('لم يستخدم بعد')), sortValue: (u) => u.lastActiveAt ?? '' },
];

const SORT_FOR: Record<string, UserFilters['sort']> = { created: 'newest', last_active: 'last_active' };

export function AdminUsersPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<Omit<UserFilters, 'search'>>(() => ({ ...filtersFromUrl(params), sort: 'newest', page: 1 }));
  const debounced = useDebounced(search);
  const q = useAdminUsers({ ...filters, search: debounced });
  const set = <K extends keyof typeof filters>(k: K, v: (typeof filters)[K]) => setFilters((f) => ({ ...f, [k]: v, page: k === 'page' ? (v as number) : 1 }));

  const sortKey = filters.sort === 'last_active' ? 'last_active' : 'created';
  const sortDir = filters.sort === 'oldest' ? 'asc' : 'desc';

  return (
    <Card>
      {q.isError ? (
        <ErrorState message={t('تعذر تحميل المستخدمين')} onRetry={() => q.refetch()} />
      ) : (
        <DataTable
          rows={q.data?.items ?? []}
          columns={columns}
          mobile={cardFromColumns(columns, { title: 'email' })}
          rowKey={(u) => u.id}
          loading={q.isPending}
          onRowClick={(u) => navigate(`/admin/users/${u.id}`)}
          empty={<EmptyState icon={<Users />} title={t('لا يوجد مستخدمون مطابقون')} description={t('غيّر البحث أو عوامل التصفية.')} />}
          toolbar={
            <div className="flex w-full flex-wrap items-center gap-2">
              <div className="min-w-[14rem] flex-1">
                <SearchBox value={search} onChange={setSearch} placeholder={t('بحث بالاسم أو البريد أو الموبايل أو رقم الحساب…')} />
              </div>
              <select aria-label={t('الدور')} className={filterControl} value={filters.role} onChange={(e) => set('role', e.target.value as UserFilters['role'])}>
                <option value="">{t('كل الأدوار')}</option>
                <option value="user">{t('مستخدم')}</option>
                <option value="admin">{t('مدير')}</option>
              </select>
              <select aria-label={t('الحالة')} className={filterControl} value={filters.status} onChange={(e) => set('status', e.target.value as UserFilters['status'])}>
                <option value="">{t('كل الحالات')}</option>
                <option value="active">{t('نشط')}</option>
                <option value="suspended">{t('موقوف')}</option>
              </select>
              <select aria-label={t('النشاط')} className={filterControl} value={filters.activity} onChange={(e) => set('activity', e.target.value as UserFilters['activity'])}>
                <option value="">{t('كل النشاط')}</option>
                <option value="active">{t('نشط (استُخدم خلال 30 يوماً وغير موقوف)')}</option>
                <option value="inactive">{t('غير نشط')}</option>
              </select>
              {q.data && (
                <span className="text-xs text-slate-500" aria-live="polite">
                  {t('{0} حساب', [count(q.data.total)])}
                </span>
              )}
            </div>
          }
          server={{
            total: q.data?.total ?? 0,
            page: filters.page,
            pageSize: q.data?.pageSize ?? 25,
            sort: { key: sortKey, dir: sortDir },
            onSortChange: (s) => set('sort', s.key === 'created' ? (s.dir === 'asc' ? 'oldest' : 'newest') : (SORT_FOR[s.key] ?? 'newest')),
            onPageChange: (p) => set('page', p),
            onPageSizeChange: (n) => set('pageSize', n),
          }}
        />
      )}
    </Card>
  );
}

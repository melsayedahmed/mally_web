import type { AdminUserRow } from '@pfm/shared';
import { Users } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Badge, Card } from '../../components/ui/Card';
import { type Column, DataTable } from '../../components/ui/DataTable';
import { SearchBox, filterControl, useDebounced } from '../../components/ui/Filters';
import { EmptyState, ErrorState } from '../../components/ui/States';
import { filtersFromUrl } from '../../features/admin/filters';
import { type UserFilters, useAdminUsers } from '../../features/admin/hooks';
import { count } from '../../features/admin/ui';
import { formatTimestamp } from '../../lib/format';

export const roleBadge = (role: AdminUserRow['role']) => (role === 'admin' ? <Badge tone="brand">مدير</Badge> : <Badge>مستخدم</Badge>);
export const statusBadge = (status: AdminUserRow['status']) =>
  status === 'active' ? <Badge tone="success">نشط</Badge> : <Badge tone="danger">موقوف</Badge>;
const PLANS: Record<AdminUserRow['plan'], string> = { free: 'مجاني', trial: 'تجريبي', pro: 'Pro', premium: 'Premium' };
export const planLabel = (p: AdminUserRow['plan']) => PLANS[p];

const columns: Column<AdminUserRow>[] = [
  {
    key: 'email',
    header: 'المستخدم',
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
  { key: 'role', header: 'الدور', render: (u) => roleBadge(u.role) },
  { key: 'status', header: 'الحالة', render: (u) => statusBadge(u.status) },
  { key: 'plan', header: 'الخطة', render: (u) => planLabel(u.plan), hideOnMobile: true },
  { key: 'transactions', header: 'المعاملات', render: (u) => <span className="num">{count(u.transactions)}</span>, align: 'end', hideOnMobile: true },
  { key: 'created', header: 'تاريخ التسجيل', render: (u) => formatTimestamp(u.createdAt), sortValue: (u) => u.createdAt, hideOnMobile: true },
  { key: 'last_active', header: 'آخر نشاط', render: (u) => (u.lastActiveAt ? formatTimestamp(u.lastActiveAt) : 'لم يستخدم بعد'), sortValue: (u) => u.lastActiveAt ?? '' },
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
        <ErrorState message="تعذر تحميل المستخدمين" onRetry={() => q.refetch()} />
      ) : (
        <DataTable
          rows={q.data?.items ?? []}
          columns={columns}
          rowKey={(u) => u.id}
          loading={q.isPending}
          onRowClick={(u) => navigate(`/admin/users/${u.id}`)}
          empty={<EmptyState icon={<Users />} title="لا يوجد مستخدمون مطابقون" description="غيّر البحث أو عوامل التصفية." />}
          toolbar={
            <div className="flex w-full flex-wrap items-center gap-2">
              <div className="min-w-[14rem] flex-1">
                <SearchBox value={search} onChange={setSearch} placeholder="بحث بالبريد أو رقم الموبايل…" />
              </div>
              <select aria-label="الدور" className={filterControl} value={filters.role} onChange={(e) => set('role', e.target.value as UserFilters['role'])}>
                <option value="">كل الأدوار</option>
                <option value="user">مستخدم</option>
                <option value="admin">مدير</option>
              </select>
              <select aria-label="الحالة" className={filterControl} value={filters.status} onChange={(e) => set('status', e.target.value as UserFilters['status'])}>
                <option value="">كل الحالات</option>
                <option value="active">نشط</option>
                <option value="suspended">موقوف</option>
              </select>
              <select aria-label="النشاط" className={filterControl} value={filters.activity} onChange={(e) => set('activity', e.target.value as UserFilters['activity'])}>
                <option value="">كل النشاط</option>
                <option value="active">نشط (استُخدم خلال 30 يوماً وغير موقوف)</option>
                <option value="inactive">غير نشط</option>
              </select>
              {q.data && (
                <span className="text-xs text-slate-500" aria-live="polite">
                  {count(q.data.total)} حساب
                </span>
              )}
            </div>
          }
          server={{
            total: q.data?.total ?? 0,
            page: filters.page,
            pageSize: q.data?.pageSize ?? 20,
            sort: { key: sortKey, dir: sortDir },
            onSortChange: (s) => set('sort', s.key === 'created' ? (s.dir === 'asc' ? 'oldest' : 'newest') : (SORT_FOR[s.key] ?? 'newest')),
            onPageChange: (p) => set('page', p),
          }}
        />
      )}
    </Card>
  );
}

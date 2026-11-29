/** Clients: search, filter by tag, sort, page (client-side, as the other lists); create, open, edit, archive. */
import type { FreelanceClient, FreelanceClientDeletion, FreelanceProjectSummary } from '@pfm/shared';
import { Archive, ArchiveRestore, ArrowRight, Briefcase, Pencil, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Badge, Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { type Column, DataTable, cardFromColumns } from '../../components/ui/DataTable';
import { filterControl } from '../../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ClientFormModal, ProjectFormModal } from '../../features/freelance/forms';
import { useFreelanceClient, useFreelanceClientDeletion, useFreelanceClients, useFreelanceMutations, useFreelanceTags } from '../../features/freelance/hooks';
import { FreelanceNav } from '../../features/freelance/nav';
import { PaymentStatusBadge, ProgressBar, ProjectStatusBadge, TagChips } from '../../features/freelance/ui';
import { StatTile } from '../../features/transactions/charts';
import { ApiError } from '../../lib/api';
import { formatMoney } from '../../lib/money';
import { formatShortDate } from '../../lib/format';
import { t as tl } from '@pfm/shared';

export function FreelanceClientsPage() {
  const q = useFreelanceClients();
  const tags = useFreelanceTags();
  const navigate = useNavigate();
  const [tagId, setTagId] = useState('');
  const [archived, setArchived] = useState(false);
  const [form, setForm] = useState<{ client?: FreelanceClient } | null>(null);
  const rows = useMemo(() => (q.data ?? []).filter((c) => (archived ? c.archivedAt : !c.archivedAt) && (!tagId || c.tags.some((t) => String(t.id) === tagId))), [q.data, tagId, archived]);
  const columns: Column<FreelanceClient>[] = [
    {
      key: 'name',
      header: tl('العميل'),
      sortValue: (c) => c.name,
      render: (c) => (
        <span className="flex min-w-0 flex-col gap-1">
          <span className="font-semibold text-slate-800 dark:text-slate-100">{c.name}</span>
          {c.company && <span className="text-xs text-slate-500">{c.company}</span>}
          <TagChips tags={c.tags} />
        </span>
      ),
    },
    { key: 'projects', header: tl('المشاريع'), sortValue: (c) => c.projectCount, render: (c) => <span className="num">{tl('{0} نشط / {1}', [c.activeProjects, c.projectCount])}</span>, hideOnMobile: true },
    { key: 'contract', header: tl('قيمة التعاقد'), align: 'end', sortValue: (c) => Number(c.figures.contractValue), render: (c) => <MoneyText value={c.figures.contractValue} />, hideOnMobile: true },
    { key: 'collected', header: tl('المحصّل'), align: 'end', sortValue: (c) => Number(c.figures.collected), render: (c) => <MoneyText value={c.figures.collected} className="text-emerald-700 dark:text-emerald-400" /> },
    {
      key: 'outstanding',
      header: tl('المتبقي'),
      align: 'end',
      sortValue: (c) => Number(c.figures.outstanding),
      render: (c) => (
        <span className="flex flex-col items-end gap-0.5">
          <MoneyText value={c.figures.outstanding} className="font-semibold" />
          {c.overdueCount > 0 && <Badge tone="danger">{tl('{0} متأخرة', [c.overdueCount])}</Badge>}
        </span>
      ),
    },
  ];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <FreelanceNav />
        <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
          {tl('عميل جديد')}
        </Button>
      </div>
      <Card>
        {q.isError ? (
          <ErrorState message={tl('تعذر تحميل العملاء')} onRetry={() => void q.refetch()} />
        ) : (
          <DataTable
            rows={rows}
            columns={columns}
            mobile={cardFromColumns(columns, { title: 'name', value: 'outstanding' })}
            rowKey={(c) => c.id}
            loading={q.isLoading}
            searchText={(c) => `${c.name} ${c.company ?? ''} ${c.email ?? ''} ${c.phone ?? ''} ${c.tags.map((t) => t.name).join(' ')}`}
            searchPlaceholder={tl('بحث بالاسم أو الشركة أو التواصل…')}
            initialSort={{ key: 'name', dir: 'asc' }}
            onRowClick={(c) => navigate(`/freelance/clients/${c.id}`)}
            toolbar={
              <div className="flex flex-wrap gap-2">
                <select aria-label={tl('تصفية بالوسم')} className={filterControl} value={tagId} onChange={(e) => setTagId(e.target.value)}>
                  <option value="">{tl('كل الوسوم')}</option>
                  {(tags.data ?? []).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
                <select aria-label={tl('الحالة')} className={filterControl} value={archived ? 'archived' : 'active'} onChange={(e) => setArchived(e.target.value === 'archived')}>
                  <option value="active">{tl('العملاء الحاليون')}</option>
                  <option value="archived">{tl('المؤرشفون')}</option>
                </select>
              </div>
            }
            empty={
              <EmptyState
                icon={<Briefcase className="size-7" />}
                title={archived ? tl('لا عملاء مؤرشفين') : tl('لا عملاء بعد')}
                description={archived ? undefined : tl('أضف عميلك الأول — الاسم يكفي.')}
                action={
                  archived ? undefined : (
                    <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
                      {tl('عميل جديد')}
                    </Button>
                  )
                }
              />
            }
          />
        )}
      </Card>
      {form && <ClientFormModal client={form.client} onClose={() => setForm(null)} onSaved={(id) => !form.client && navigate(`/freelance/clients/${id}`)} />}
    </div>
  );
}

/** The confirmation text: everything the deletion removes, and what it does to wallet balances. */
function deletionMessage(d: FreelanceClientDeletion | undefined, failed: boolean): string {
  if (failed) return tl('تعذر تحميل ما سيُحذف مع العميل. أغلق النافذة وحاول مرة أخرى.');
  if (!d) return tl('جاري تحميل ما سيُحذف مع العميل…');
  const lines = [tl('سيُحذف العميل «{0}» نهائيًا مع كل ما يخصه:', [d.name])];
  if (d.projects === 0) lines.push(tl('• لا مشاريع لهذا العميل.'));
  else lines.push(tl('• {0} مشروع، {1} مرحلة، {2} دفعة متوقعة، {3} تحصيل، وسجل نشاطها.', [d.projects, d.stages, d.obligations, d.receipts]));
  for (const w of d.walletIncome) {
    lines.push(tl('• دخل التحصيلات في «{0}»: {1} ({2} تحصيل) — يُحذف ويقل رصيد المحفظة بنفس المبلغ.', [w.walletName, formatMoney(w.amount, { currency: w.currency }), w.count]));
  }
  lines.push('', tl('لا يمكن التراجع عن الحذف. لإخفاء العميل مع الاحتفاظ بسجلاته استخدم «أرشفة».'));
  return lines.join('\n');
}

export function FreelanceClientDetailPage() {
  const id = Number(useParams().id);
  const q = useFreelanceClient(id);
  const m = useFreelanceMutations();
  const toast = useToast();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<'edit' | 'project' | 'archive' | 'delete' | null>(null);
  const deletion = useFreelanceClientDeletion(id, dialog === 'delete');
  const c = q.data;
  if (q.isLoading) return <Skeleton className="h-64" />;
  if (q.isError || !c) return <ErrorState message={q.error instanceof ApiError ? q.error.message : tl('تعذر تحميل العميل')} onRetry={() => void q.refetch()} />;
  const archive = () =>
    m.archiveClient.mutateAsync({ id, archived: !c.archivedAt }).then(
      () => (toast.success(c.archivedAt ? tl('تمت استعادة العميل') : tl('تمت أرشفة العميل')), setDialog(null)),
      (e: unknown) => toast.error(e instanceof ApiError ? e.message : tl('تعذر الحفظ')),
    );
  const remove = () =>
    m.deleteClient.mutateAsync(id).then(
      () => (toast.success(tl('تم حذف العميل')), setDialog(null), navigate('/freelance/clients', { replace: true })),
      (e: unknown) => toast.error(e instanceof ApiError ? e.message : tl('تعذر الحذف')),
    );
  const projectColumns: Column<FreelanceProjectSummary>[] = [
    { key: 'name', header: tl('المشروع'), sortValue: (p) => p.name, render: (p) => <span className="font-semibold">{p.name}</span> },
    { key: 'status', header: tl('الحالة'), render: (p) => <ProjectStatusBadge status={p.status} /> },
    { key: 'progress', header: tl('التقدم'), render: (p) => <ProgressBar value={p.progress} label={tl('تقدم {0}', [p.name])} />, hideOnMobile: true },
    { key: 'collected', header: tl('المحصّل'), align: 'end', sortValue: (p) => Number(p.figures.collected), render: (p) => <MoneyText value={p.figures.collected} /> },
    { key: 'pay', header: tl('الدفعات'), render: (p) => <PaymentStatusBadge status={p.figures.paymentStatus} />, hideOnMobile: true },
  ];
  return (
    <div className="flex flex-col gap-4">
      <FreelanceNav />
      <Card className="p-5">
        <Link to="/freelance/clients" className="mb-2 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200">
          <ArrowRight className="size-3.5" aria-hidden />{' '}{tl('العملاء')}
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">{c.name}</h2>
            <p className="text-sm text-slate-500">{[c.company, c.email, c.phone].filter(Boolean).join(' · ') || tl('لا بيانات تواصل')}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {c.archivedAt && <Badge tone="neutral">{tl('مؤرشف')}</Badge>}
              <TagChips tags={c.tags} />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {!c.archivedAt && (
              <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setDialog('project')}>
                {tl('مشروع لهذا العميل')}
              </Button>
            )}
            <Button size="sm" variant="secondary" icon={<Pencil className="size-4" />} onClick={() => setDialog('edit')}>
              {tl('تعديل')}
            </Button>
            <Button size="sm" variant="ghost" icon={c.archivedAt ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />} onClick={() => setDialog('archive')}>
              {c.archivedAt ? tl('استعادة') : tl('أرشفة')}
            </Button>
            <Button size="sm" variant="ghost" className="text-rose-600 dark:text-rose-400" icon={<Trash2 className="size-4" />} onClick={() => setDialog('delete')}>
              {tl('حذف')}
            </Button>
          </div>
        </div>
        {c.notes && <p className="mt-3 whitespace-pre-wrap text-sm text-slate-600 dark:text-slate-300">{c.notes}</p>}
      </Card>
      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
        <StatTile label={tl('قيمة التعاقد')} hint={tl('المشاريع المتفق عليها')}>
          <MoneyText value={c.figures.contractValue} />
        </StatTile>
        <StatTile label={tl('المحصّل فعلاً')}>
          <MoneyText value={c.figures.collected} className="text-emerald-700 dark:text-emerald-400" />
        </StatTile>
        <StatTile label={tl('المتبقي للتحصيل')}>
          <MoneyText value={c.figures.outstanding} />
        </StatTile>
        <StatTile label={tl('متأخر')} hint={tl('{0} دفعة', [c.overdueCount])}>
          <MoneyText value={c.figures.overdue} />
        </StatTile>
      </div>
      <Card>
        <CardHeader title={tl('المشاريع')} subtitle={tl('{0} مشروع', [c.projectCount])} />
        <DataTable
          rows={c.projects}
          columns={projectColumns}
          mobile={cardFromColumns(projectColumns, { title: 'name', value: 'collected' })}
          rowKey={(p) => p.id}
          onRowClick={(p) => navigate(`/freelance/projects/${p.id}`)}
          empty={<EmptyState compact title={tl('لا مشاريع لهذا العميل')} />}
          initialSort={{ key: 'name', dir: 'asc' }}
        />
        {c.projects.some((p) => p.deadline) && (
          <p className="px-5 pb-3 text-xs text-slate-500">
            {tl('أقرب موعد نهائي:{0}{1}', [' ', formatShortDate(
              c.projects
                .filter((p) => p.deadline && !['completed', 'cancelled'].includes(p.status))
                .map((p) => p.deadline!)
                .sort()[0] ?? c.projects.find((p) => p.deadline)!.deadline!,
            )])}
          </p>
        )}
      </Card>
      {dialog === 'edit' && <ClientFormModal client={c} onClose={() => setDialog(null)} />}
      {dialog === 'project' && <ProjectFormModal clientId={c.id} onClose={() => setDialog(null)} onSaved={(pid) => navigate(`/freelance/projects/${pid}`)} />}
      <ConfirmDialog
        open={dialog === 'archive'}
        title={c.archivedAt ? tl('استعادة العميل') : tl('أرشفة العميل')}
        message={c.archivedAt ? tl('يعود العميل إلى القائمة ويمكن إضافة مشاريع له.') : tl('يُخفى العميل من القائمة ولا تُضاف له مشاريع جديدة. مشاريعه ودفعاته وتحصيلاته تبقى كما هي.')}
        confirmLabel={c.archivedAt ? tl('استعادة') : tl('أرشفة')}
        tone={c.archivedAt ? 'primary' : 'danger'}
        busy={m.archiveClient.isPending}
        onConfirm={() => void archive()}
        onCancel={() => setDialog(null)}
      />
      <ConfirmDialog
        open={dialog === 'delete'}
        title={tl('حذف العميل')}
        message={deletionMessage(deletion.data, deletion.isError)}
        confirmLabel={tl('حذف نهائي')}
        tone="danger"
        focusCancel
        busy={m.deleteClient.isPending || deletion.isFetching || !deletion.data}
        onConfirm={() => void remove()}
        onCancel={() => setDialog(null)}
      />
    </div>
  );
}

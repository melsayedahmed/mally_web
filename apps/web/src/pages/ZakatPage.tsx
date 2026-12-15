import {
  NO_CONFIRMATIONS,
  ZAKAT_DISCLAIMER,
  ZAKAT_NISAB_MODE_LABELS,
  ZAKAT_SCENARIOS,
  ZAKAT_STATUS_LABELS,
  type ZakatCalculationItem,
  type ZakatConfirmations,
  type ZakatPaymentItem,
  Money,
  today,
} from '@pfm/shared';
import { formatMoney } from '../lib/money';
import { BookOpen, Eye, HandHeart, Pencil, Plus, Save, Settings2, ShieldAlert, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../components/ui/Button';
import { Badge, Card, CardHeader, MoneyText } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { MoneyField, TextField } from '../components/ui/Field';
import { Modal } from '../components/ui/Modal';
import { Pager, usePaged } from '../components/ui/Pager';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { StatTile } from '../features/transactions/charts';
import { Check, SaveCalculationModal, ZakatPaymentModal, ZakatSettingsModal } from '../features/zakat/forms';
import { ZakatChoices } from '../features/zakat/choices';
import { useZakat, useZakatCalculation, useZakatMutations, useZakatPreview } from '../features/zakat/hooks';
import { STATUS_TONE, ZakatResultView } from '../features/zakat/ResultView';
import { ApiError } from '../lib/api';
import { formatDate, formatDecimal, formatShortDate } from '../lib/format';
import { t } from '@pfm/shared';
import { appLocale } from '@pfm/shared';

type CalculationSummary = Omit<ZakatCalculationItem, 'result'>;

const CONFIRMATIONS: { key: keyof ZakatConfirmations; label: string; hint: string }[] = [
  { key: 'nisabMaintained', label: t('بقي مالي فوق النصاب طوال الحول'), hint: t('البرنامج لا يتتبع ذلك تلقائياً.') },
  { key: 'debtsAndNeedsConsidered', label: t('راعيت الديون والحاجات الأصلية'), hint: t('لا تُخصم تلقائياً في هذا الحساب.') },
  { key: 'goldForSaving', label: t('الذهب المحسوب للادخار أو الاستثمار وليس للزينة'), hint: t('ذهب الزينة له حكم مختلف.') },
  { key: 'certificateTermsReviewed', label: t('راجعت نوع الشهادات وملكيتها وقيود السحب'), hint: t('الحكم قد يختلف بحسب نوع الشهادة.') },
  { key: 'returnsStillOwned', label: t('العوائد المستلمة خلال الفترة ما زالت في ملكي'), hint: t('العائد يدخل المحافظ ولا يمكن تتبع إنفاقه.') },
];

/**
 * /zakat — zakat estimate for investment gold and bank certificates, from the
 * real gold and certificate records (read-only), with every assumption shown;
 * saved calculations (immutable snapshots) and payments recorded by hand
 * (tracking only — no wallet or expense changes).
 */
export function ZakatPage() {
  const toast = useToast();
  const overview = useZakat();
  const mutations = useZakatMutations();
  const [date, setDate] = useState(today());
  const [conf, setConf] = useState<ZakatConfirmations>(NO_CONFIRMATIONS);
  const [manual, setManual] = useState({ on: false, price: '', date: today(), source: '' });
  const [modal, setModal] = useState<
    | { kind: 'settings' }
    | { kind: 'save' }
    | { kind: 'payment'; payment: ZakatPaymentItem | null; calculationId: number | null }
    | { kind: 'view'; id: number }
    | { kind: 'delete-calculation'; calculation: CalculationSummary }
    | { kind: 'delete-payment'; payment: ZakatPaymentItem }
    | null
  >(null);
  const close = () => setModal(null);

  const manualOk = manual.on && Money.isValid(manual.price.trim()) && Number(manual.price) > 0 && manual.date && manual.date <= date;
  const query: Record<string, string | undefined> = {
    date,
    ...Object.fromEntries(Object.entries(conf).map(([k, v]) => [k, v ? 'true' : undefined])),
    ...(manualOk ? { nisabPricePerGram: manual.price.trim(), nisabPriceDate: manual.date, nisabPriceSource: manual.source || undefined } : {}),
  };
  const preview = useZakatPreview(query);
  const request = { date, confirmations: conf, nisabPrice: manualOk ? { pricePerGram: manual.price.trim(), date: manual.date, source: manual.source || null } : null };
  const calculationsPage = usePaged(overview.data?.calculations ?? []);
  const paymentsPage = usePaged(overview.data?.payments ?? []);

  if (overview.isError) return <ErrorState message={overview.error instanceof ApiError ? overview.error.message : t('تعذر تحميل الزكاة')} onRetry={() => overview.refetch()} />;
  if (overview.isPending) return <Skeleton className="h-96 w-full rounded-2xl" />;
  const o = overview.data;
  const s = o.settings;
  const latest = o.totals.latest;

  async function remove(action: () => Promise<unknown>, done: string) {
    try {
      await action();
      toast.success(done);
      close();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('تعذر الحذف'));
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <Card className="flex flex-col gap-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-300">
              <HandHeart className="size-5" aria-hidden />
            </span>
            <div>
              <h1 className="text-lg font-extrabold text-slate-900 dark:text-white">{t('الزكاة')}</h1>
              <p className="text-sm text-slate-500">{t('تقدير الزكاة من بياناتك المسجلة: الذهب والشهادات، وأي حاجة تانية تختارها من فلوسك.')}</p>
            </div>
          </div>
          <Button variant="secondary" icon={<Settings2 className="size-4" />} onClick={() => setModal({ kind: 'settings' })}>
            {t('الإعدادات')}
          </Button>
        </div>
        <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2.5 text-xs leading-5 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {ZAKAT_DISCLAIMER}
        </p>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-xs text-slate-600 sm:grid-cols-2 lg:grid-cols-3 dark:text-slate-300">
          <div>
            <dt className="inline text-slate-500">{t('النصاب:')}{' '}</dt>
            <dd className="inline font-semibold">
              {t('{0} جم عيار {1} · {2}', [formatDecimal(s.nisabGrams), s.nisabKarat, ZAKAT_NISAB_MODE_LABELS[s.nisabMode]])}
            </dd>
          </div>
          <div>
            <dt className="inline text-slate-500">{t('النسبة:')}{' '}</dt>
            <dd className="inline font-semibold">{s.ratePercent}%</dd>
          </div>
          <div>
            <dt className="inline text-slate-500">{t('الشهادات:')}{' '}</dt>
            <dd className="inline font-semibold">{s.includeCertificates ? ZAKAT_SCENARIOS[s.certificateScenario].label : t('مستبعدة')}</dd>
          </div>
          <div>
            <dt className="inline text-slate-500">{t('بداية الحول:')}{' '}</dt>
            <dd className="inline font-semibold">{s.hawlStartDate ? formatDate(s.hawlStartDate) : t('غير محددة')}</dd>
          </div>
          <div>
            <dt className="inline text-slate-500">{t('مراجعة الإعدادات:')}{' '}</dt>
            <dd className="inline">
              {s.rulesReviewedAt ? (
                <Badge tone="success">{t('راجعتها في {0}', [formatShortDate(s.rulesReviewedAt.slice(0, 10))])}</Badge>
              ) : (
                <Badge tone="warning">{t('لم تُراجع')}</Badge>
              )}
            </dd>
          </div>
          {!s.updatedAt && (
            <div>
              <dd className="inline text-slate-500">{t('القيم الافتراضية — لم تحفظ إعداداتك بعد.')}</dd>
            </div>
          )}
        </dl>
      </Card>

      <Card>
        <CardHeader title={t('حساب الزكاة')} subtitle={t('اختر التاريخ وأكد ما لا يمكن للبرنامج معرفته — لا يُحفظ شيء حتى تضغط «حفظ»')} />
        <div className="flex flex-col gap-4 p-4 sm:p-5">
          <div className="grid gap-3 sm:max-w-xs">
            <TextField label={t('تاريخ الحساب')} type="date" max={today()} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} hint={t('يُستخدم سعر الذهب المسجل في هذا التاريخ أو قبله فقط.')} />
          </div>
          <div className="grid gap-1 sm:grid-cols-2">
            {CONFIRMATIONS.map((c) => (
              <Check key={c.key} checked={conf[c.key]} onChange={(v) => setConf((x) => ({ ...x, [c.key]: v }))} hint={c.hint}>
                {c.label}
              </Check>
            ))}
          </div>
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <Check checked={manual.on} onChange={(v) => setManual((m) => ({ ...m, on: v }))} hint={t('بدلاً من السعر المسجل في صفحة الذهب، لهذا الحساب فقط.')}>
              {t('أدخل سعر جرام عيار {0} للنصاب يدوياً', [s.nisabKarat])}
            </Check>
            {manual.on && (
              <div className="grid gap-3 sm:grid-cols-3">
                <MoneyField label={t('سعر الجرام')} value={manual.price} onChange={(e) => setManual((m) => ({ ...m, price: e.target.value }))} />
                <TextField label={t('تاريخ السعر')} type="date" max={date} value={manual.date} onChange={(e) => setManual((m) => ({ ...m, date: e.target.value }))} />
                <TextField label={t('مصدر السعر')} value={manual.source} onChange={(e) => setManual((m) => ({ ...m, source: e.target.value }))} placeholder={t('مثال: الشعبة العامة للذهب')} />
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4 dark:border-slate-800">
            <Button icon={<Save className="size-4" />} disabled={!preview.data || preview.isFetching} onClick={() => setModal({ kind: 'save' })}>
              {t('حفظ هذا الحساب في السجل')}
            </Button>
            {preview.isFetching && <span className="text-xs text-slate-500">{t('جارٍ الحساب…')}</span>}
          </div>
        </div>
      </Card>

      <ZakatChoices settings={s} result={preview.data} />

      {preview.isError ? (
        <Card>
          <ErrorState message={preview.error instanceof ApiError ? preview.error.message : t('تعذر الحساب')} onRetry={() => preview.refetch()} />
        </Card>
      ) : preview.data ? (
        <ZakatResultView result={preview.data} />
      ) : (
        <Skeleton className="h-64 w-full rounded-2xl" />
      )}

      <Card>
        <CardHeader title={t('سجل الحسابات')} subtitle={t('كل حساب محفوظ كما كان وقت حفظه، ولا يتغير بتغير الأسعار أو الأصول لاحقاً')} />
        {o.calculations.length === 0 ? (
          <EmptyState title={t('لا توجد حسابات محفوظة')} description={t('احفظ الحساب الحالي لتتابع ما دفعته منه.')} />
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {calculationsPage.visible.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-slate-800 dark:text-slate-100">{c.label ?? t('حساب {0}', [formatShortDate(c.date)])}</span>
                    <Badge tone={STATUS_TONE[c.status]}>{ZAKAT_STATUS_LABELS[c.status]}</Badge>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {t('بتاريخ')}{' '}<span className="num">{formatDate(c.date)}</span>
                    {c.notes ? ` · ${c.notes}` : ''}
                  </p>
                </div>
                <dl className="grid grid-cols-3 gap-x-4 text-xs">
                  <div>
                    <dt className="text-slate-500">{t('التقدير')}</dt>
                    <dd>
                      <MoneyText value={c.estimatedZakat} className="font-semibold" />
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">{t('المسجل كمدفوع')}</dt>
                    <dd>
                      <MoneyText value={c.paid} />
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">{t('المتبقي التقديري')}</dt>
                    <dd>
                      <MoneyText value={c.remaining} colored={Money.of(c.remaining).isNegative()} />
                    </dd>
                  </div>
                </dl>
                <div className="flex gap-1">
                  <Button size="sm" variant="ghost" icon={<Eye className="size-4" />} onClick={() => setModal({ kind: 'view', id: c.id })}>
                    {t('عرض')}
                  </Button>
                  <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => setModal({ kind: 'payment', payment: null, calculationId: c.id })}>
                    {t('دفعة')}
                  </Button>
                  <Button size="icon-sm" variant="ghost" aria-label={t('حذف الحساب')} icon={<Trash2 className="size-4" />} onClick={() => setModal({ kind: 'delete-calculation', calculation: c })} />
                </div>
              </li>
            ))}
          </ul>
        )}
        <Pager {...calculationsPage.pager} />
      </Card>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatTile label={t('آخر تقدير محفوظ')} hint={latest ? t('حساب {0}', [formatShortDate(latest.date)]) : t('لا يوجد حساب محفوظ')}>
          {latest ? <MoneyText value={latest.estimatedZakat} /> : '—'}
        </StatTile>
        <StatTile label={t('المسجل كمدفوع عنه')} hint={t('إجمالي كل الدفعات: {0}', [formatMoney(o.totals.paid)])}>
          {latest ? <MoneyText value={latest.paid} /> : <MoneyText value={o.totals.paid} />}
        </StatTile>
        <StatTile label={t('المتبقي التقديري')} hint={latest && Money.of(latest.remaining).isNegative() ? t('المسجل أكبر من التقدير') : t('التقدير − المسجل كمدفوع')}>
          {latest ? <MoneyText value={latest.remaining} /> : '—'}
        </StatTile>
      </div>

      <Card>
        <CardHeader
          title={t('مدفوعات الزكاة')}
          subtitle={t('للمتابعة فقط — لا تخصم من المحافظ ولا تُنشئ مصروفات')}
          actions={
            <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setModal({ kind: 'payment', payment: null, calculationId: latest?.calculationId ?? null })}>
              {t('تسجيل دفعة')}
            </Button>
          }
        />
        {o.payments.length === 0 ? (
          <EmptyState title={t('لا توجد دفعات مسجلة')} description={t('سجل ما دفعته من الزكاة لتعرف المتبقي التقديري.')} />
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {paymentsPage.visible.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <MoneyText value={p.amount} className="text-sm font-bold" />
                    <span className="num text-xs text-slate-500">{formatDate(p.date)}</span>
                    {p.calculationDate ? <Badge dot={false}>{t('عن حساب {0}', [formatShortDate(p.calculationDate)])}</Badge> : <Badge dot={false}>{t('بدون حساب')}</Badge>}
                    {p.expense ? (
                      <Badge tone="info" dot={false}>
                        {t('مسجلة كمصروف ({0})', [p.expense.categoryName])}
                      </Badge>
                    ) : null}
                  </div>
                  {p.notes && <p className="mt-0.5 text-xs text-slate-500">{p.notes}</p>}
                </div>
                <div className="flex gap-1">
                  <Button size="icon-sm" variant="ghost" aria-label={t('تعديل الدفعة')} icon={<Pencil className="size-4" />} onClick={() => setModal({ kind: 'payment', payment: p, calculationId: p.calculationId })} />
                  <Button size="icon-sm" variant="ghost" aria-label={t('حذف الدفعة')} icon={<Trash2 className="size-4" />} onClick={() => setModal({ kind: 'delete-payment', payment: p })} />
                </div>
              </li>
            ))}
          </ul>
        )}
        <Pager {...paymentsPage.pager} />
      </Card>

      <Card>
        <CardHeader title={t('المراجع')} subtitle={t('نصوص منقولة من صفحات دار الإفتاء المصرية الرسمية (اطُّلع عليها في {0})', [formatDate(o.referencesCheckedOn)])} icon={<BookOpen className="size-4" />} />
        <ul className="flex flex-col gap-3 p-4 sm:p-5">
          {o.references.map((r) => (
            <li key={r.id} className="rounded-xl border border-slate-200 p-3 text-xs leading-5 dark:border-slate-700">
              <a href={r.url} target="_blank" rel="noreferrer noopener" className="font-bold text-brand-700 hover:underline dark:text-brand-400">
                {t('فتوى رقم {0}: {1}', [r.fatwaNumber, r.title])}
              </a>
              <span className="block text-slate-500">
                {r.mufti} · <span className="num">{formatDate(r.date)}</span>
              </span>
              <blockquote className="mt-1.5 border-s-2 border-slate-300 ps-2 text-slate-700 dark:border-slate-600 dark:text-slate-300">«{r.quote}»</blockquote>
              <p className="mt-1 text-slate-600 dark:text-slate-400">{t('يُستند إليها في: {0}', [r.supports])}</p>
            </li>
          ))}
          <li className="text-xs leading-5 text-slate-500">
            {t('التاريخ الهجري محسوب بتقويم أم القرى المدمج في المتصفح والخادم، وقد يختلف بيوم عن التاريخ المعلن في مصر. انطباق أي نص على حالتك يقرره المختص، لا البرنامج.')}
          </li>
        </ul>
      </Card>

      {modal?.kind === 'settings' && <ZakatSettingsModal settings={s} onClose={close} />}
      {modal?.kind === 'save' && preview.data && <SaveCalculationModal result={preview.data} request={request} onClose={close} />}
      {modal?.kind === 'payment' && (
        <ZakatPaymentModal payment={modal.payment} calculations={o.calculations} payments={o.payments} defaultCalculationId={modal.calculationId} onClose={close} />
      )}
      {modal?.kind === 'view' && <CalculationModal id={modal.id} onClose={close} />}
      <ConfirmDialog
        open={modal?.kind === 'delete-calculation'}
        title={t('حذف الحساب المحفوظ')}
        message={t('يُحذف هذا الحساب من السجل (تبقى نسخة في سجل التدقيق). لا يتأثر أي ذهب أو شهادة أو محفظة.')}
        confirmLabel={t('حذف الحساب')}
        busy={mutations.deleteCalculation.isPending}
        onCancel={close}
        onConfirm={() => modal?.kind === 'delete-calculation' && remove(() => mutations.deleteCalculation.mutateAsync(modal.calculation.id), t('تم حذف الحساب'))}
      />
      <ConfirmDialog
        open={modal?.kind === 'delete-payment'}
        title={t('حذف دفعة الزكاة')}
        message={t('تُحذف الدفعة من المتابعة فقط. إن كانت مربوطة بمصروف، يبقى المصروف كما هو.')}
        confirmLabel={t('حذف الدفعة')}
        busy={mutations.deletePayment.isPending}
        onCancel={close}
        onConfirm={() => modal?.kind === 'delete-payment' && remove(() => mutations.deletePayment.mutateAsync(modal.payment.id), t('تم حذف الدفعة'))}
      />
    </div>
  );
}

function CalculationModal({ id, onClose }: { id: number; onClose: () => void }) {
  const q = useZakatCalculation(id);
  return (
    <Modal open onClose={onClose} size="lg" title={q.data ? (q.data.label ?? t('حساب {0}', [formatShortDate(q.data.date)])) : t('حساب محفوظ')} description={t('كما حُفظ — لا يتغير بتغير الأسعار أو الأصول أو الإعدادات.')}>
      {q.isError ? (
        <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل الحساب')} onRetry={() => q.refetch()} />
      ) : q.data ? (
        <div className="flex flex-col gap-3">
          <p className="text-xs text-slate-500">
            {t('حُفظ في {0} · المسجل كمدفوع عنه {1} · المتبقي التقديري {2}', [new Date(q.data.createdAt).toLocaleString(appLocale('ar-EG')), formatMoney(q.data.paid), formatMoney(q.data.remaining)])}
          </p>
          <ZakatResultView result={q.data.result} saved />
        </div>
      ) : (
        <Skeleton className="h-64 w-full rounded-2xl" />
      )}
    </Modal>
  );
}

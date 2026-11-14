/**
 * Assets & properties: what the user owns beyond money and investments —
 * real estate, vehicles, business projects and other valuables — valued by
 * the user's own estimates. Totals separate the user's share from the whole
 * market value; only owned assets the user didn't leave out count in net
 * worth. Estimates and sales never create a transaction.
 */
import {
  AREA_UNITS,
  ASSET_CATEGORIES,
  ASSET_STATUS_LABELS,
  type AssetCategory,
  type AssetItem,
  type AssetStatus,
  assetSubtypeLabel,
  t,
} from '@pfm/shared';
import { Building2, Car, Copy, Gem, Landmark, Plus, Store } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../components/ui/Button';
import { Badge, type BadgeTone, Card, CardHeader, MoneyText } from '../components/ui/Card';
import { Modal } from '../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton, SkeletonCards } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { AssetDonut } from '../features/admin/charts';
import { AssetYearsChart } from '../features/assets/YearsChart';
import { AssetForm, RevalueForm, SellForm } from '../features/assets/forms';
import { useAsset, useAssetMutations, useAssets } from '../features/assets/hooks';
import { Segmented } from '../features/payday/forms';
import { ApiError } from '../lib/api';
import { formatDate } from '../lib/format';
import { orDash } from '../lib/display';

/** One colour per category, in a fixed order (the app's validated categorical palette). */
const CATEGORY_STYLE: Record<AssetCategory, { color: string; icon: typeof Building2 }> = {
  real_estate: { color: 'var(--color-asset-cash)', icon: Building2 },
  vehicle: { color: 'var(--color-asset-bank)', icon: Car },
  business: { color: 'var(--color-asset-wallets)', icon: Store },
  other: { color: 'var(--color-asset-gold)', icon: Gem },
};
const STATUS_TONE: Record<AssetStatus, BadgeTone> = { owned: 'success', sold: 'info', archived: 'neutral' };
type Filter = AssetStatus | 'all';

export function AssetsPage() {
  const q = useAssets();
  const [filter, setFilter] = useState<Filter>('owned');
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  if (q.isError) return <ErrorState message={t('تعذر تحميل الأصول')} onRetry={() => q.refetch()} />;
  if (q.isPending) return <SkeletonCards count={6} />;
  const { assets, summary } = q.data;
  const shown = filter === 'all' ? assets : assets.filter((a) => a.status === filter);
  // Shown once any year has a value or something to say about missing estimates.
  const hasHistory = summary.history.some((h) => h.value === null ? h.missing > 0 : h.value !== '0.00');

  return (
    <div className="flex flex-col gap-6" data-assets-page>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-slate-500">{t('عقاراتك وسياراتك ومشروعاتك وممتلكاتك الثمينة بقيمها التقديرية. الذهب والفضة والأسهم والمحافظ لها صفحاتها، فلا تُسجَّل هنا.')}</p>
        <Button onClick={() => setAdding(true)} data-add-asset>
          <Plus className="size-4" aria-hidden />
          {t('إضافة أصل')}
        </Button>
      </div>

      {assets.length === 0 ? (
        <Card>
          <EmptyState icon={<Landmark />} title={t('لم تسجّل أي أصل بعد')} description={t('أضف شقة أو أرضاً أو سيارة أو حصة في مشروع لتظهر قيمتها ضمن صافي ثروتك.')} action={<Button onClick={() => setAdding(true)}>{t('إضافة أصل')}</Button>} />
        </Card>
      ) : (
        <>
          <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label={t('إجمالي الأصول')}>
            <Card className="p-5 sm:col-span-2 lg:col-span-1" data-assets-total>
              <p className="text-sm text-slate-500">{t('حصتك من قيمة الأصول')}</p>
              <p className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-white">
                <MoneyText value={summary.attributableValue} />
              </p>
              <p className="mt-1 text-xs text-slate-500">{t('أصول مملوكة ضمن صافي الثروة: {0}', [summary.count])}</p>
              {summary.excludedCount > 0 && <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">{t('أصول مستبعدة من صافي الثروة: {0}', [summary.excludedCount])}</p>}
            </Card>
            <Card className="p-5">
              <p className="text-sm text-slate-500">{t('القيمة السوقية الكاملة')}</p>
              <p className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-white">
                <MoneyText value={summary.totalMarketValue} />
              </p>
              <p className="mt-1 text-xs text-slate-500">{t('قيمة الأصول كاملة قبل احتساب نسبة ملكيتك')}</p>
            </Card>
            <Card className="p-5">
              <p className="text-sm text-slate-500">{t('كيف تُحسب')}</p>
              <p className="mt-1 text-xs leading-6 text-slate-600 dark:text-slate-300">{t('حصتك = آخر قيمة تقديرية × نسبة ملكيتك. تُضاف إلى صافي الثروة بجانب المحافظ والاستثمارات، ولا تُعد أي زيادة في التقدير دخلاً.')}</p>
            </Card>
          </section>

          <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label={t('حسب الفئة')}>
            {summary.byCategory.map((c) => {
              const Icon = CATEGORY_STYLE[c.category].icon;
              return (
                <Card key={c.category} className="p-4" data-category={c.category}>
                  <p className="flex items-center gap-2 text-xs text-slate-500">
                    <span className="size-2.5 rounded-full" style={{ backgroundColor: CATEGORY_STYLE[c.category].color }} aria-hidden />
                    <Icon className="size-3.5" aria-hidden />
                    {t(ASSET_CATEGORIES[c.category].label)}
                  </p>
                  <p className="mt-1.5 font-bold text-slate-900 dark:text-white">
                    <MoneyText value={c.attributableValue} />
                  </p>
                  <p className="num text-xs text-slate-500">{t('عدد الأصول: {0}', [c.count])}</p>
                </Card>
              );
            })}
          </section>

          {(summary.count > 0 || hasHistory) && (
            <section className="grid gap-4 lg:grid-cols-2">
              {summary.count > 0 && (
                <Card>
                  <CardHeader title={t('توزيع الأصول')} subtitle={t('حصتك حسب الفئة')} />
                  <div className="p-5">
                    <AssetDonut
                      slices={summary.byCategory.filter((c) => c.count > 0).map((c) => ({ key: c.category, label: t(ASSET_CATEGORIES[c.category].label), value: c.attributableValue, color: CATEGORY_STYLE[c.category].color }))}
                      centerLabel={t('الإجمالي')}
                      centerValue={<MoneyText value={summary.attributableValue} />}
                    />
                  </div>
                </Card>
              )}
              {hasHistory && (
                <Card>
                  <CardHeader title={t('تطور القيمة')} subtitle={t('آخر 5 سنوات: نهاية كل سنة، وهذه السنة حتى اليوم — من التقييمات المسجلة فقط')} />
                  <div className="p-5">
                    <AssetYearsChart years={summary.history} />
                  </div>
                </Card>
              )}
            </section>
          )}

          <section className="flex flex-col gap-3">
            <Segmented
              label={t('عرض')}
              className="w-fit max-w-full"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'owned', label: t('المملوكة') },
                { value: 'sold', label: t('المُباعة') },
                { value: 'archived', label: t('المؤرشفة') },
                { value: 'all', label: t('الكل') },
              ]}
            />
            {shown.length === 0 ? (
              <Card>
                <EmptyState compact title={t('لا توجد أصول هنا')} />
              </Card>
            ) : (
              <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {shown.map((a) => (
                  <AssetCard key={a.id} a={a} onOpen={() => setOpen(a.id)} />
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      {adding && <AssetForm onClose={() => setAdding(false)} />}
      {open !== null && <AssetDrawer id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function AssetCard({ a, onOpen }: { a: AssetItem; onOpen: () => void }) {
  const Icon = CATEGORY_STYLE[a.category].icon;
  return (
    // min-w-0 + a wrapping amounts row: two long amounts side by side never widen a narrow phone.
    <li className="min-w-0">
      <button type="button" onClick={onOpen} className="flex h-full w-full flex-col gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 text-start shadow-xs transition hover:border-brand-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 dark:border-slate-800 dark:bg-slate-900" data-asset={a.id}>
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl text-white" style={{ backgroundColor: CATEGORY_STYLE[a.category].color }}>
              <Icon className="size-4" aria-hidden />
            </span>
            <div className="min-w-0">
              <p className="truncate font-semibold text-slate-900 dark:text-white">{a.name}</p>
              <p className="text-xs text-slate-500">{t(assetSubtypeLabel(a.category, a.subtype))}</p>
            </div>
          </div>
          <Badge tone={STATUS_TONE[a.status]}>{t(ASSET_STATUS_LABELS[a.status])}</Badge>
        </div>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="text-xs text-slate-500">{a.status === 'sold' ? t('سعر البيع') : t('حصتك')}</p>
            <p className="font-bold text-slate-900 dark:text-white">
              <MoneyText value={a.status === 'sold' ? (a.salePrice ?? '0') : a.attributableValue} />
            </p>
          </div>
          {a.status === 'owned' && a.unrealizedGain !== null && (
            <p className="text-end text-xs">
              <span className="block text-slate-500">{t('ربح/خسارة غير محققة')}</span>
              <MoneyText value={a.unrealizedGain} signed colored />
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {a.ownershipPercent !== '100.00' && <Badge tone="neutral" dot={false}>{t('ملكية {0}%', [Number(a.ownershipPercent)])}</Badge>}
          {a.status === 'owned' && !a.includeInNetWorth && <Badge tone="warning">{t('خارج صافي الثروة')}</Badge>}
          {a.duplicateOf !== null && (
            <Badge tone="warning">
              <Copy className="size-3" aria-hidden /> {t('قد يكون مكرراً')}
            </Badge>
          )}
        </div>
      </button>
    </li>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-slate-100 py-1.5 text-sm last:border-0 dark:border-slate-800/70">
      <dt className="text-slate-500">{label}</dt>
      <dd className="min-w-0 truncate text-end font-medium text-slate-900 dark:text-white">{orDash(children)}</dd>
    </div>
  );
}

const DETAIL_LABELS: Record<string, string> = {
  location: t('الموقع'),
  area: t('المساحة'),
  make: t('الماركة'),
  model: t('الموديل'),
  year: t('سنة الصنع'),
  mileage: t('عدد الكيلومترات'),
  businessType: t('نوع النشاط'),
  brand: t('الماركة'),
  serialNumber: t('الرقم التسلسلي'),
  acquisition: t('تفاصيل الاقتناء'),
};

function AssetDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const q = useAsset(id);
  const { unsell, setStatus } = useAssetMutations();
  const toast = useToast();
  const [form, setForm] = useState<'edit' | 'revalue' | 'sell' | null>(null);
  const run = (p: Promise<unknown>, ok: string) => p.then(() => toast.success(ok), (e) => toast.error(e instanceof ApiError ? e.message : t('تعذر الحفظ')));
  const a = q.data?.asset;
  const rental = q.data?.rental ?? null;
  const valuations = q.data?.valuations ?? [];
  const date = (v: string | null) => (v ? formatDate(v) : '—');

  return (
    <>
      <Modal open={form === null} onClose={onClose} variant="drawer" title={a?.name ?? t('الأصل')} description={a ? `${t(ASSET_CATEGORIES[a.category].label)} · ${t(assetSubtypeLabel(a.category, a.subtype))}` : undefined}>
        {q.isError ? (
          <ErrorState message={t('تعذر تحميل الأصل')} onRetry={() => q.refetch()} />
        ) : !a ? (
          <Skeleton className="h-72" />
        ) : (
          <div className="flex flex-col gap-5" data-asset-detail>
            <div className="flex flex-wrap gap-2">
              <Badge tone={STATUS_TONE[a.status]}>{t(ASSET_STATUS_LABELS[a.status])}</Badge>
              {a.status === 'owned' && !a.includeInNetWorth && <Badge tone="warning">{t('خارج صافي الثروة')}</Badge>}
              {a.duplicateOf !== null && <Badge tone="warning">{t('قد يكون مكرراً')}</Badge>}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => setForm('edit')}>
                {t('تعديل')}
              </Button>
              {a.status === 'owned' && (
                <>
                  <Button size="sm" onClick={() => setForm('revalue')} data-revalue>
                    {t('تحديث القيمة')}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => setForm('sell')}>
                    {t('تسجيل البيع')}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => run(setStatus.mutateAsync({ id, status: 'archived' }), t('تمت الأرشفة'))}>
                    {t('أرشفة')}
                  </Button>
                </>
              )}
              {a.status === 'sold' && (
                <Button size="sm" variant="secondary" onClick={() => run(unsell.mutateAsync(id), t('تم إلغاء البيع'))}>
                  {t('إلغاء تسجيل البيع')}
                </Button>
              )}
              {a.status === 'archived' && (
                <Button size="sm" variant="secondary" onClick={() => run(setStatus.mutateAsync({ id, status: 'owned' }), t('تمت الاستعادة'))}>
                  {t('استعادة')}
                </Button>
              )}
            </div>

            <section>
              <h3 className="mb-1 font-semibold">{t('القيمة')}</h3>
              <dl>
                <Row label={a.valueBasis === 'whole' ? t('القيمة التقديرية (الأصل كاملاً)') : t('القيمة التقديرية (حصتك)')}>
                  <MoneyText value={a.currentValue} />
                </Row>
                <Row label={t('تاريخ آخر تقدير')}>{date(a.valuedOn)}</Row>
                <Row label={t('نسبة ملكيتك')}>
                  <span className="num">{Number(a.ownershipPercent)}%</span>
                </Row>
                <Row label={t('حصتك من القيمة')}>
                  <MoneyText value={a.attributableValue} />
                </Row>
                <Row label={t('القيمة السوقية الكاملة')}>
                  <MoneyText value={a.totalMarketValue} />
                </Row>
                <Row label={t('سعر الشراء الأصلي')}>{a.purchasePrice !== null ? <MoneyText value={a.purchasePrice} /> : '—'}</Row>
                <Row label={t('تكلفة حصتك')}>{a.attributableCost !== null ? <MoneyText value={a.attributableCost} /> : '—'}</Row>
                {a.status === 'sold' ? (
                  <>
                    <Row label={t('تاريخ البيع')}>{date(a.soldOn)}</Row>
                    <Row label={t('سعر البيع')}>{a.salePrice !== null ? <MoneyText value={a.salePrice} /> : '—'}</Row>
                    <Row label={t('الربح أو الخسارة المحققة')}>{a.realizedGain !== null ? <MoneyText value={a.realizedGain} signed colored /> : '—'}</Row>
                  </>
                ) : (
                  <Row label={t('الربح أو الخسارة غير المحققة')}>
                    {a.unrealizedGain !== null ? (
                      <>
                        <MoneyText value={a.unrealizedGain} signed colored />
                        {a.unrealizedGainPercent !== null && <span className="num ms-1 text-xs text-slate-500">({a.unrealizedGainPercent}%)</span>}
                      </>
                    ) : (
                      <span className="text-xs text-slate-500">{t('لا يُحسب بدون سعر شراء')}</span>
                    )}
                  </Row>
                )}
              </dl>
            </section>

            <section>
              <h3 className="mb-1 font-semibold">{t('البيانات')}</h3>
              <dl>
                <Row label={t('تاريخ الشراء')}>{date(a.purchaseDate)}</Row>
                {Object.entries(a.details)
                  .filter(([k, v]) => v !== null && v !== '' && k !== 'areaUnit')
                  .map(([k, v]) => (
                    <Row key={k} label={DETAIL_LABELS[k] ?? k}>
                      {k === 'area' && a.details.areaUnit ? `${v} ${t(AREA_UNITS[a.details.areaUnit as keyof typeof AREA_UNITS])}` : String(v)}
                    </Row>
                  ))}
                <Row label={t('ضمن صافي الثروة')}>{a.status === 'owned' && a.includeInNetWorth ? t('نعم') : t('لا')}</Row>
              </dl>
              {a.notes && <p className="mt-2 whitespace-pre-line text-sm text-slate-600 dark:text-slate-300">{a.notes}</p>}
            </section>

            {rental && (
              <section className="rounded-xl bg-slate-50 p-3 dark:bg-slate-900/60">
                <h3 className="mb-1 font-semibold">{t('الإيجار المسجل')}</h3>
                <p className="mb-1 text-xs text-slate-500">{t('من مصدر الدخل «{0}» — يُسجَّل دخلاً عادياً من صفحة الدخل.', [rental.incomeSourceName])}</p>
                <dl>
                  <Row label={t('آخر 12 شهراً')}>
                    <MoneyText value={rental.last12Months} />
                  </Row>
                  <Row label={t('الإجمالي')}>
                    <MoneyText value={rental.total} />
                  </Row>
                  <Row label={t('عدد الدفعات')}>
                    <span className="num">{rental.count}</span>
                  </Row>
                </dl>
              </section>
            )}

            <section>
              <h3 className="mb-1 font-semibold">{t('سجل التقييمات')}</h3>
              <p className="mb-2 text-xs text-slate-500">{t('منفصل عن العمليات المالية: تغيير التقدير لا يغيّر أي محفظة أو عملية.')}</p>
              <ol className="divide-y divide-slate-100 text-sm dark:divide-slate-800/70" data-valuations>
                {valuations.map((v) => (
                  <li key={v.id} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <p className="font-medium">{formatDate(v.valuedOn)}</p>
                      {v.note && <p className="truncate text-xs text-slate-500">{v.note}</p>}
                    </div>
                    <div className="text-end">
                      <MoneyText value={v.newValue} className="font-semibold" />
                      <p className="text-xs text-slate-500">{v.previousValue !== null ? <>{t('كانت')} <MoneyText value={v.previousValue} /></> : t('أول تقدير')}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          </div>
        )}
      </Modal>
      {a && form === 'edit' && <AssetForm asset={a} onClose={() => setForm(null)} />}
      {a && form === 'revalue' && <RevalueForm asset={a} onClose={() => setForm(null)} />}
      {a && form === 'sell' && <SellForm asset={a} onClose={() => setForm(null)} />}
    </>
  );
}


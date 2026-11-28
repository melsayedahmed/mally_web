/**
 * Assets & properties: what the user owns beyond money and investments —
 * real estate, vehicles, business projects and other valuables — valued by
 * the user's own estimates. Totals separate the user's share from the whole
 * market value; only owned assets the user didn't leave out count in net
 * worth. Estimates and sales never create a transaction.
 */
import {
  ASSET_CATEGORIES,
  ASSET_STATUS_LABELS,
  type AssetCategory,
  type AssetItem,
  type AssetStatus,
  assetSubtypeLabel,
  t,
} from '@pfm/shared';
import { Building2, Car, Copy, Gem, Landmark, Plus, Store, TreePalm } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../components/ui/Button';
import { Badge, type BadgeTone, Card, CardHeader, MoneyText } from '../components/ui/Card';
import { Pager, usePaged } from '../components/ui/Pager';
import { EmptyState, ErrorState, SkeletonCards } from '../components/ui/States';
import { AssetDonut } from '../features/admin/charts';
import { AssetYearsChart } from '../features/assets/YearsChart';
import { AssetForm } from '../features/assets/forms';
import { useAssets } from '../features/assets/hooks';
import { ProgressLine } from '../features/assets/plan';
import { Segmented } from '../features/payday/forms';

/** One colour per category, in a fixed order (the app's validated categorical palette). */
const CATEGORY_STYLE: Record<AssetCategory, { color: string; icon: typeof Building2 }> = {
  real_estate: { color: 'var(--color-asset-cash)', icon: Building2 },
  vehicle: { color: 'var(--color-asset-bank)', icon: Car },
  business: { color: 'var(--color-asset-wallets)', icon: Store },
  other: { color: 'var(--color-asset-gold)', icon: Gem },
  time_share: { color: 'var(--color-asset-certificates)', icon: TreePalm },
};
const STATUS_TONE: Record<AssetStatus, BadgeTone> = { owned: 'success', sold: 'info', archived: 'neutral' };
type Filter = AssetStatus | 'all';

export function AssetsPage() {
  const q = useAssets();
  const [filter, setFilter] = useState<Filter>('owned');
  const [adding, setAdding] = useState(false);
  const all = q.data?.assets ?? [];
  const shown = filter === 'all' ? all : all.filter((a) => a.status === filter);
  const { visible, pager } = usePaged(shown, { initialSize: 25, resetKey: filter });
  if (q.isError) return <ErrorState message={t('تعذر تحميل الأصول')} onRetry={() => q.refetch()} />;
  if (q.isPending) return <SkeletonCards count={6} />;
  const { assets, summary } = q.data;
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
            {summary.installmentsRemaining !== '0.00' ? (
              <Card className="p-5" data-assets-installments>
                <p className="text-sm text-slate-500">{t('أقساط الأصول المتبقية')}</p>
                <p className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-white">
                  <MoneyText value={summary.installmentsRemaining} />
                </p>
                <p className="mt-1 text-xs text-slate-500">{t('ما تبقى من ثمن الأصول المشتراة بالتقسيط — يُطرح من صافي الثروة كالتزام.')}</p>
              </Card>
            ) : (
              <Card className="p-5">
                <p className="text-sm text-slate-500">{t('كيف تُحسب')}</p>
                <p className="mt-1 text-xs leading-6 text-slate-600 dark:text-slate-300">{t('حصتك = آخر قيمة تقديرية × نسبة ملكيتك. تُضاف إلى صافي الثروة بجانب المحافظ والاستثمارات، ولا تُعد أي زيادة في التقدير دخلاً.')}</p>
              </Card>
            )}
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
              <>
                <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {visible.map((a) => (
                    <AssetCard key={a.id} a={a} />
                  ))}
                </ul>
                <Pager {...pager} className="rounded-2xl border-0 px-1" />
              </>
            )}
          </section>
        </>
      )}

      {adding && <AssetForm onClose={() => setAdding(false)} />}
    </div>
  );
}

function AssetCard({ a }: { a: AssetItem }) {
  const Icon = CATEGORY_STYLE[a.category].icon;
  return (
    // min-w-0 + a wrapping amounts row: two long amounts side by side never widen a narrow phone.
    <li className="min-w-0">
      <Link to={`/assets/${a.id}`} className="flex h-full w-full flex-col gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 text-start shadow-xs transition hover:border-brand-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 dark:border-slate-800 dark:bg-slate-900" data-asset={a.id}>
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl text-white" style={{ backgroundColor: CATEGORY_STYLE[a.category].color }}>
              <Icon className="size-4" aria-hidden />
            </span>
            <div className="min-w-0">
              <p className="truncate font-semibold text-slate-900 dark:text-white">{a.name}</p>
              <p className="text-xs text-slate-500">{a.details.customType ? String(a.details.customType) : t(assetSubtypeLabel(a.category, a.subtype))}</p>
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
        {a.plan && (
          <div data-asset-plan>
            <div className="flex items-baseline justify-between gap-2 text-xs text-slate-500">
              <span>{t('سداد الثمن {0}%', [Number(a.plan.progressPercent ?? 0)])}</span>
              <span>
                {t('متبقٍ')} <MoneyText value={a.plan.remaining} />
              </span>
            </div>
            <ProgressLine percent={a.plan.progressPercent} className="mt-1" />
          </div>
        )}
        <div className="flex flex-wrap gap-1.5">
          {a.plan && a.plan.overdueCount > 0 && <Badge tone="danger">{t('{0} دفعة متأخرة', [a.plan.overdueCount])}</Badge>}
          {a.ownershipPercent !== '100.00' && <Badge tone="neutral" dot={false}>{t('ملكية {0}%', [Number(a.ownershipPercent)])}</Badge>}
          {a.status === 'owned' && !a.includeInNetWorth && <Badge tone="warning">{t('خارج صافي الثروة')}</Badge>}
          {a.duplicateOf !== null && (
            <Badge tone="warning">
              <Copy className="size-3" aria-hidden /> {t('قد يكون مكرراً')}
            </Badge>
          )}
        </div>
      </Link>
    </li>
  );
}

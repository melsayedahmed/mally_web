/**
 * Price alerts: create, edit, enable / disable and delete; active and
 * triggered lists with the target, the current price (date, source, age) and
 * when the alert fired. Alerts are in-app notifications checked when a new
 * price is recorded — never described as real time.
 */
import {
  ALERT_RULE_FIELDS,
  INVESTMENT_ALERT_CONDITIONS,
  INVESTMENT_ALERT_LABELS,
  type InvestmentAlert,
  type InvestmentAlertCondition,
  type InvestmentPortfolioDetail,
  type MarketDataStatus,
  alertConditionMet,
  alertTargetPrice,
  investmentAlertSchema,
} from '@pfm/shared';
import { Bell, BellOff, BellRing, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { useEntityForm } from '../settings/useEntityForm';
import { useAlerts, useInvestmentMutations } from './hooks';
import { formatPrice } from './ui';
import { t } from '@pfm/shared';

const byPrice = (c: InvestmentAlertCondition) => c === 'price_above' || c === 'price_below';

export function alertRuleText(a: Pick<InvestmentAlert, 'condition' | 'targetPrice' | 'referencePrice' | 'changePercent'>) {
  if (a.condition === 'day_move') return t('حركة يومية {0}% أو أكثر (صعوداً أو هبوطاً)', [Number(a.changePercent)]);
  if (a.condition === 'near_price') return t('يقترب من {0} ج.م في حدود {1}%', [formatPrice(a.targetPrice!), Number(a.changePercent)]);
  if (byPrice(a.condition)) return t('{0} {1} ج.م', [INVESTMENT_ALERT_LABELS[a.condition], formatPrice(a.targetPrice!)]);
  return t('{0} {1}% من {2} ← {3} ج.م', [a.condition === 'change_up' ? t('ارتفاع') : t('انخفاض'), Number(a.changePercent), formatPrice(a.referencePrice!), formatPrice(a.targetPrice!)]);
}

/** How alerts are checked, in one line (never "real time"). */
export function AlertsCadence({ market }: { market: MarketDataStatus }) {
  return (
    <p className="text-xs leading-5 text-slate-500">
      {t('التنبيهات داخل التطبيق وليست لحظية: تُفحص عند تسجيل سعر يدوي جديد')}
      {market.state === 'active' ? t(' وعند تحديث أسعار {0} اليومي', [market.providerName ?? t('المزود')]) : ''}{t('، ولا يُعتدّ بسعر قديم أو بسعر سُجِّل قبل إنشاء التنبيه. يصل كل تنبيه مرة واحدة حتى تعيد تفعيله.')}
      {market.state === 'active' && market.lastRun && t(' آخر تحديث للأسعار: {0}.', [formatTimestamp(market.lastRun.finishedAt)])}
    </p>
  );
}

function AlertRow({ a, onEdit, onDelete }: { a: InvestmentAlert; onEdit: () => void; onDelete: () => void }) {
  const { setAlertEnabled } = useInvestmentMutations();
  const toast = useToast();
  const toggle = (enabled: boolean) =>
    setAlertEnabled.mutateAsync({ id: a.id, enabled }).then(
      () => toast.success(enabled ? (a.status === 'triggered' ? t('أُعيد تفعيل التنبيه') : t('تم تفعيل التنبيه')) : t('تم إيقاف التنبيه')),
      (err: unknown) => toast.error(err instanceof ApiError ? err.message : t('تعذر التنفيذ')),
    );
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-2 px-4 py-3 sm:px-5">
      <span
        className={cn(
          'mt-0.5 grid size-8 shrink-0 place-items-center rounded-full',
          a.status === 'triggered' ? 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300' : a.status === 'active' ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-300' : 'bg-slate-100 text-slate-400 dark:bg-slate-800',
        )}
        aria-hidden
      >
        {a.status === 'triggered' ? <BellRing className="size-4" /> : a.status === 'active' ? <Bell className="size-4" /> : <BellOff className="size-4" />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="font-semibold text-slate-900 dark:text-white">{a.assetName}</span>
          {a.symbol && (
            <span className="num text-xs font-semibold text-slate-500" dir="ltr">
              {a.symbol}
            </span>
          )}
          <Badge tone={a.status === 'triggered' ? 'warning' : a.status === 'active' ? 'success' : 'neutral'}>{a.status === 'triggered' ? t('تحقق') : a.status === 'active' ? t('نشط') : t('متوقف')}</Badge>
        </p>
        <p className="mt-0.5 text-sm text-slate-700 dark:text-slate-200">{alertRuleText(a)}</p>
        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-500">
          {a.currentPrice ? (
            <span className={a.currentPrice.stale ? 'text-amber-700 dark:text-amber-300' : undefined}>
              {t('السعر الحالي')}{' '}<span className="num font-semibold">{formatPrice(a.currentPrice.price)}</span> ({a.currentPrice.source === 'manual' ? t('يدوي') : t('مزود')} · {formatShortDate(a.currentPrice.date)}
              {a.currentPrice.stale ? t(' · قديم') : ''})
            </span>
          ) : (
            <span className="text-amber-700 dark:text-amber-300">{t('لا يوجد سعر مسجل')}</span>
          )}
          <span>{t('أُنشئ {0}', [formatTimestamp(a.createdAt)])}</span>
          {a.triggeredAt && (
            <span className="font-medium text-amber-800 dark:text-amber-200">
              {t('تحقق {0} عند', [formatTimestamp(a.triggeredAt)])}{' '}<span className="num">{formatPrice(a.triggeredPrice!)}</span> ({a.triggeredSource === 'manual' ? t('سعر يدوي') : t('سعر المزود')}{' '}{t('بتاريخ {0})', [formatShortDate(a.triggeredPriceDate!)])}
            </span>
          )}
          {a.status === 'active' && a.meetsNow && <span>{t('الشرط متحقق عند السعر الحالي — سيُنبَّه عند أول سعر جديد يحققه.')}</span>}
          {a.lastCheckedAt && a.status === 'active' && <span>{t('آخر فحص {0}', [formatTimestamp(a.lastCheckedAt)])}</span>}
        </p>
        {a.note && <p className="mt-0.5 truncate text-xs text-slate-400">{a.note}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {a.status === 'active' ? (
          <Button size="sm" variant="ghost" onClick={() => toggle(false)} disabled={setAlertEnabled.isPending}>
            {t('إيقاف')}
          </Button>
        ) : (
          <Button size="sm" variant="secondary" onClick={() => toggle(true)} disabled={setAlertEnabled.isPending}>
            {a.status === 'triggered' ? t('إعادة تفعيل') : t('تفعيل')}
          </Button>
        )}
        <Button size="icon-sm" variant="ghost" onClick={onEdit} aria-label={t('تعديل تنبيه {0}', [a.assetName])} title={t('تعديل')}>
          <Pencil className="size-4" />
        </Button>
        <Button size="icon-sm" variant="ghost" onClick={onDelete} aria-label={t('حذف تنبيه {0}', [a.assetName])} title={t('حذف')}>
          <Trash2 className="size-4" />
        </Button>
      </div>
    </li>
  );
}

/** Alerts of one portfolio (optionally one stock). */
export function AlertsPanel({ detail, assetId, compact = false }: { detail: InvestmentPortfolioDetail; assetId?: number; compact?: boolean }) {
  const q = useAlerts(detail.portfolio.id);
  const { removeAlert } = useInvestmentMutations();
  const toast = useToast();
  const [editing, setEditing] = useState<InvestmentAlert | 'new' | null>(null);
  const [deleting, setDeleting] = useState<InvestmentAlert | null>(null);
  const active = detail.portfolio.status === 'active';
  if (q.isPending) return <Skeleton className="m-4 h-24" />;
  if (q.isError) return <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل التنبيهات')} onRetry={() => q.refetch()} />;
  const list = q.data.filter((a) => assetId === undefined || a.assetId === assetId);
  const groups: [string, InvestmentAlert[]][] = [
    [t('تحققت'), list.filter((a) => a.status === 'triggered')],
    [t('نشطة'), list.filter((a) => a.status === 'active')],
    [t('متوقفة'), list.filter((a) => a.status === 'disabled')],
  ];
  return (
    <div className="flex flex-col">
      <div className={cn('flex flex-wrap items-center justify-between gap-2', compact ? 'pb-2' : 'px-4 pt-3 sm:px-5')}>
        {!compact && <AlertsCadence market={detail.market} />}
        {active && detail.assets.length > 0 && (
          <Button size="sm" variant={compact ? 'secondary' : 'primary'} icon={<Plus className="size-4" />} onClick={() => setEditing('new')} className={compact ? undefined : 'ms-auto'}>
            {t('إضافة تنبيه')}
          </Button>
        )}
      </div>
      {list.length === 0 ? (
        <EmptyState
          compact
          icon={<Bell />}
          title={t('لا توجد تنبيهات')}
          description={detail.assets.length ? t('أنشئ تنبيهاً ليصلك إشعار داخل التطبيق عندما يصل سعر سهم إلى هدفك أو يتغير بنسبة تحددها.') : t('أضف سهماً أولاً (يمكنك متابعة سهم دون شرائه).')}
        />
      ) : (
        groups.map(([title, items]) =>
          items.length ? (
            <section key={title} aria-label={t('تنبيهات {0}', [title])}>
              <h3 className={cn('pb-1 pt-3 text-xs font-bold text-slate-500', compact ? '' : 'px-4 sm:px-5')}>
                {title} <span className="num font-medium">({items.length})</span>
              </h3>
              <ul className={cn('divide-y divide-slate-100 dark:divide-slate-800', compact && '-mx-4 sm:-mx-5')}>
                {items.map((a) => (
                  <AlertRow key={a.id} a={a} onEdit={() => setEditing(a)} onDelete={() => setDeleting(a)} />
                ))}
              </ul>
            </section>
          ) : null,
        )
      )}
      {editing && <AlertModal detail={detail} alert={editing === 'new' ? undefined : editing} assetId={assetId} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={deleting !== null}
        title={t('حذف التنبيه؟')}
        message={deleting ? `${deleting.assetName}: ${alertRuleText(deleting)}` : ''}
        confirmLabel={t('حذف')}
        busy={removeAlert.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() =>
          deleting &&
          removeAlert.mutateAsync(deleting.id).then(
            () => (setDeleting(null), toast.success(t('تم حذف التنبيه'))),
            (err: unknown) => (setDeleting(null), toast.error(err instanceof ApiError ? err.message : t('تعذر الحذف'))),
          )
        }
      />
    </div>
  );
}

export function AlertModal({ detail, alert, assetId, onClose }: { detail: InvestmentPortfolioDetail; alert?: InvestmentAlert; assetId?: number; onClose: () => void }) {
  const { createAlert, updateAlert } = useInvestmentMutations();
  const holding = (id: number) => detail.holdings.find((h) => h.asset.id === id);
  const firstAsset = alert?.assetId ?? assetId ?? detail.assets[0]?.id ?? 0;
  const { form, set, errors, submit } = useEntityForm({
    assetId: String(firstAsset),
    condition: (alert?.condition ?? 'price_above') as InvestmentAlertCondition,
    targetPrice: alert && ALERT_RULE_FIELDS[alert.condition].target && alert.targetPrice ? Number(alert.targetPrice).toString() : '',
    referencePrice: (() => {
      const ref = alert?.referencePrice ?? holding(firstAsset)?.price?.price ?? holding(firstAsset)?.averageCost;
      return ref ? Number(ref).toString() : '';
    })(),
    changePercent: alert?.changePercent ? Number(alert.changePercent).toString() : '',
    note: alert?.note ?? '',
  });
  const h = holding(Number(form.assetId));
  const current = h?.price ?? null;
  const prepare = (f: typeof form) => ({ ...f, assetId: Number(f.assetId) });
  const busy = createAlert.isPending || updateAlert.isPending;
  const onSubmit = submit(
    investmentAlertSchema,
    (data) => (alert ? updateAlert.mutateAsync({ id: alert.id, body: { condition: data.condition, targetPrice: data.targetPrice, referencePrice: data.referencePrice, changePercent: data.changePercent, note: data.note } }) : createAlert.mutateAsync(data)),
    alert ? t('تم حفظ التنبيه وإعادة تفعيله') : t('تم إنشاء التنبيه'),
    onClose,
    prepare,
  );
  // Preview of the price the alert fires at, from what is typed (only when valid).
  const parsed = investmentAlertSchema.safeParse(prepare(form));
  const target = parsed.success ? alertTargetPrice(parsed.data) : null;
  const meetsNow = parsed.success && current && form.condition !== 'day_move' ? alertConditionMet(parsed.data, current.price) : false;
  const fields = ALERT_RULE_FIELDS[form.condition];
  const percentField = (label: string, placeholder: string) => (
    <TextField label={label} required inputMode="decimal" dir="ltr" value={form.changePercent} onChange={(e) => set('changePercent', e.target.value)} error={errors.changePercent} placeholder={placeholder} />
  );

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      title={alert ? t('تعديل تنبيه {0}', [alert.assetName]) : t('تنبيه سعر جديد')}
      description={t('إشعار داخل التطبيق عند تحقق الشرط على سعر جديد يُسجَّل بعد الحفظ. ليس تنبيهاً لحظياً.')}
      footer={
        <div className="flex justify-end gap-2">
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="alert-form" loading={busy}>
            {alert ? t('حفظ') : t('إنشاء التنبيه')}
          </Button>
        </div>
      }
    >
      <form id="alert-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <SelectField label={t('السهم')} required value={form.assetId} onChange={(e) => set('assetId', e.target.value)} error={errors.assetId} disabled={Boolean(alert)}>
          {detail.assets.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
              {a.symbol ? ` (${a.symbol})` : ''}
            </option>
          ))}
        </SelectField>
        <p className="-mt-2 text-xs text-slate-500">
          {current ? (
            <>
              {t('السعر الحالي')}{' '}<span className="num font-semibold">{formatPrice(current.price)}</span>{' '}{t('ج.م (')}{current.source === 'manual' ? t('يدوي') : t('مزود')} · {formatShortDate(current.date)}
              {current.stale ? t(' · قديم') : ''})
            </>
          ) : (
            t('لا يوجد سعر مسجل لهذا السهم بعد — سيُفحص التنبيه عند تسجيل أول سعر.')
          )}
        </p>
        <SelectField label={t('الشرط')} required value={form.condition} onChange={(e) => set('condition', e.target.value as InvestmentAlertCondition)} error={errors.condition}>
          {INVESTMENT_ALERT_CONDITIONS.map((c) => (
            <option key={c} value={c}>
              {INVESTMENT_ALERT_LABELS[c]}
            </option>
          ))}
        </SelectField>
        {form.condition === 'day_move' ? (
          percentField(t('نسبة الحركة في اليوم (%)'), '5')
        ) : form.condition === 'near_price' ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField money label={t('السعر المراقَب (وقف الخسارة أو الهدف)')} required inputMode="decimal" dir="ltr" value={form.targetPrice} onChange={(e) => set('targetPrice', e.target.value)} error={errors.targetPrice} placeholder="0.00" />
            {percentField(t('في حدود (%)'), '3')}
          </div>
        ) : fields.target ? (
          <TextField money label={t('السعر المستهدف (ج.م)')} required inputMode="decimal" dir="ltr" value={form.targetPrice} onChange={(e) => set('targetPrice', e.target.value)} error={errors.targetPrice} placeholder="0.00" />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              label={t('السعر المرجعي (ج.م)')}
              required
              inputMode="decimal"
              dir="ltr"
              value={form.referencePrice}
              onChange={(e) => set('referencePrice', e.target.value)}
              error={errors.referencePrice}
              hint={h?.averageCost ? t('متوسط تكلفتك {0}', [formatPrice(h.averageCost)]) : undefined}
            />
            <TextField label={t('نسبة التغير (%)')} required inputMode="decimal" dir="ltr" value={form.changePercent} onChange={(e) => set('changePercent', e.target.value)} error={errors.changePercent} placeholder="10" />
          </div>
        )}
        {form.condition === 'day_move' && parsed.success && (
          <p className="rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-700 dark:bg-slate-800/60 dark:text-slate-200">
            {t('يتحقق عندما يختلف سعر جديد عن آخر إغلاق مسجل قبل يومه بـ {0}% أو أكثر، صعوداً أو هبوطاً.', [Number(parsed.data.changePercent)])}
          </p>
        )}
        {target && form.condition !== 'day_move' && (
          <p className={cn('rounded-xl px-3 py-2 text-sm', meetsNow ? 'bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200' : 'bg-slate-50 text-slate-700 dark:bg-slate-800/60 dark:text-slate-200')}>
            {form.condition === 'near_price' && parsed.success ? (
              <>
                {t('يتحقق عند سعر بين')}{' '}<b className="num">{formatPrice((Number(target) * (1 - Number(parsed.data.changePercent) / 100)).toFixed(4))}</b>{' '}{t('و')}{' '}<b className="num">{formatPrice((Number(target) * (1 + Number(parsed.data.changePercent) / 100)).toFixed(4))}</b>{' '}{t('ج.م')}.
              </>
            ) : (
              <>
                {t('يتحقق عند سعر')}{' '}<b className="num">{formatPrice(target)}</b>{' '}{t('ج.م')}{' '}{form.condition === 'price_above' || form.condition === 'change_up' ? t('أو أعلى') : t('أو أقل')}.
              </>
            )}
            {meetsNow && t(' السعر الحالي يحقق الشرط بالفعل؛ سيصلك التنبيه عند أول سعر جديد يحققه.')}
          </p>
        )}
        <TextAreaField label={t('ملاحظة (اختياري)')} maxLength={200} rows={2} value={form.note} onChange={(e) => set('note', e.target.value)} error={errors.note} />
      </form>
    </Modal>
  );
}

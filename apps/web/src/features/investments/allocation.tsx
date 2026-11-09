/**
 * Allocation and concentration of one portfolio, by market value. Every
 * percentage shares one base — priced holdings plus portfolio cash — and
 * holdings without a price are left out and disclosed. A stock or sector
 * above your thresholds is flagged with an icon and words (not colour
 * alone), and raised as an alert you can acknowledge. Sectors are your own
 * classification. These are concentration measures, never a forecast of
 * loss or a judgement of a stock.
 */
import { formatPercent } from '@pfm/shared';
import {
  CONCENTRATION_ALERT_STATE_LABELS,
  CONCENTRATION_LEVEL_LABELS,
  type ConcentrationLevel,
  type ConcentrationReport,
  type InvestmentConcentrationAlert,
  type InvestmentPortfolioDetail,
  investmentConcentrationSettingsSchema,
} from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { AlertTriangle, BellRing, CheckCheck, Info, PieChart, Settings2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, MoneyText } from '../../components/ui/Card';
import { TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { EmptyState } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { useEntityForm } from '../settings/useEntityForm';
import { useConcentration, useInvestmentMutations } from './hooks';
import { t } from '@pfm/shared';

const pct = (v: string) => formatPercent(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const short = (v: string) => formatPercent(v);

const LEVEL_TEXT: Record<ConcentrationLevel, string> = { warning: 'text-amber-700 dark:text-amber-300', high: 'text-rose-700 dark:text-rose-300' };
const LEVEL_BAR: Record<ConcentrationLevel, string> = { warning: 'bg-amber-500', high: 'bg-rose-500' };

function Bar({ weight, limit, level, cash = false }: { weight: string; limit?: string; level?: ConcentrationLevel | null; cash?: boolean }) {
  return (
    <div className="relative h-2.5 w-full rounded-full bg-slate-100 dark:bg-slate-800" aria-hidden>
      <div
        className={cn('absolute inset-y-0 start-0 rounded-full', cash ? 'bg-slate-400 dark:bg-slate-500' : level ? LEVEL_BAR[level] : 'bg-[var(--color-chart-income)]')}
        style={{ width: `${Math.min(100, Number(weight))}%` }}
      />
      {limit && <div className="absolute -inset-y-1 w-0 border-s-2 border-dashed border-slate-500 dark:border-slate-300" style={{ insetInlineStart: `${Math.min(100, Number(limit))}%` }} />}
    </div>
  );
}

function LevelNote({ level, threshold }: { level: ConcentrationLevel; threshold: string }) {
  return (
    <span className={cn('flex items-center gap-1 font-semibold', LEVEL_TEXT[level])}>
      <AlertTriangle className="size-3" aria-hidden />{' '}{t('{0} — فوق {1}', [CONCENTRATION_LEVEL_LABELS[level], short(threshold)])}
    </span>
  );
}

function ThresholdsModal({ detail, onClose }: { detail: InvestmentPortfolioDetail; onClose: () => void }) {
  const s = detail.concentration.settings;
  const { setConcentrationSettings } = useInvestmentMutations();
  const { form, set, errors, submit } = useEntityForm({ stockWarning: Number(s.stockWarning).toString(), stockHigh: Number(s.stockHigh).toString(), sectorWarning: Number(s.sectorWarning).toString() });
  const busy = setConcentrationSettings.isPending;
  const onSubmit = submit(investmentConcentrationSettingsSchema, (body) => setConcentrationSettings.mutateAsync({ id: detail.portfolio.id, body }), t('تم حفظ حدود التركّز'), onClose);
  const field = (k: keyof typeof form, label: string, hint: string) => (
    <TextField label={label} inputMode="decimal" dir="ltr" value={form[k]} onChange={(e) => set(k, e.target.value)} error={errors[k]} hint={hint} />
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      title={t('حدود التركّز')}
      description={t('نسب تختارها أنت للتنبيه، وليست قواعد استثمار عامة. التنبيه يعني أن المركز كبير نسبياً، لا أن السهم سيئ.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="thresholds-form" loading={busy}>
            {t('حفظ')}
          </Button>
        </>
      }
    >
      <form id="thresholds-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {field('stockWarning', t('تنبيه لسهم واحد (%)'), t('مثال: 25 — تنبيه عندما يتجاوز سهم هذه النسبة من المحفظة.'))}
        {field('stockHigh', t('تركّز مرتفع لسهم واحد (%)'), t('مثال: 40 — أكبر من حد التنبيه.'))}
        {field('sectorWarning', t('تنبيه لقطاع واحد (%)'), t('مثال: 50 — حسب القطاع الذي تحدده لكل سهم.'))}
        <p className="text-xs text-slate-500">{t('كل حد بين 5% و100%.')}</p>
      </form>
    </Modal>
  );
}

function AlertRow({ a, onAck, busy }: { a: InvestmentConcentrationAlert; onAck: () => void; busy: boolean }) {
  const open = a.state === 'open';
  return (
    <li className={cn('flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:px-5', !open && 'opacity-80')}>
      <span className={cn('mt-0.5 hidden size-7 shrink-0 place-items-center rounded-lg sm:grid', a.level === 'high' ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-300' : 'bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300')}>
        <BellRing className="size-3.5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-1.5">
          <Badge tone={a.level === 'high' ? 'danger' : 'warning'}>{CONCENTRATION_LEVEL_LABELS[a.level]}</Badge>
          {!open && <Badge tone="neutral">{CONCENTRATION_ALERT_STATE_LABELS[a.state]}</Badge>}
          <span className="text-xs text-slate-500">{a.scope === 'stock' ? t('سهم') : t('قطاع')}</span>
        </p>
        <p className="mt-1 text-sm leading-6 text-slate-800 dark:text-slate-100">{a.message}</p>
        <p className="mt-0.5 flex flex-wrap gap-x-3 text-[11px] text-slate-500">
          {a.priceDate && <span>{t('أسعار حتى {0}', [formatShortDate(a.priceDate)])}</span>}
          {a.stale && <span className="font-semibold text-amber-700 dark:text-amber-300">{t('يشمل سعراً قديماً')}</span>}
          {!a.complete && <span className="font-semibold text-amber-700 dark:text-amber-300">{t('بيانات ناقصة: أسهم بلا سعر')}</span>}
          <span>{t('منذ {0}', [formatShortDate(a.detectedAt.slice(0, 10))])}</span>
        </p>
      </div>
      {open && (
        <Button size="sm" variant="secondary" icon={<CheckCheck className="size-4" />} loading={busy} onClick={onAck} className="self-start">
          {t('تم الاطلاع')}
        </Button>
      )}
    </li>
  );
}

/**
 * Per-stock and per-sector weights with the limit markers. Shared by the
 * portfolio page and Portfolio Intelligence (which has no alerts or editing).
 */
export function ConcentrationBreakdown({ report: r, ofStocks }: { report: ConcentrationReport; ofStocks?: ReadonlyMap<number, string | null> }) {
  const s = r.settings;
  return (
    <>
      <ul className="flex flex-col gap-3" aria-label={t('نسبة كل سهم')}>
        {r.items.map((i) => (
          <li key={i.assetId} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
            <span className="flex min-w-0 items-baseline gap-1.5 text-sm">
              <span className="truncate font-semibold text-slate-800 dark:text-slate-100">{i.name}</span>
              {i.symbol && (
                <span className="num text-xs text-slate-500" dir="ltr">
                  {i.symbol}
                </span>
              )}
            </span>
            <span className="flex items-baseline gap-2 text-sm">
              <span className="num font-bold text-slate-900 dark:text-white">{pct(i.weight)}</span>
              <span className="hidden text-xs text-slate-500 sm:inline">
                <MoneyText value={i.value} />
              </span>
            </span>
            <div className="col-span-2">
              <Bar weight={i.weight} limit={s.stockWarning} level={i.level} />
            </div>
            <p className="col-span-2 flex flex-wrap gap-x-3 text-[11px] text-slate-500">
              <span className="sm:hidden">
                <MoneyText value={i.value} />
              </span>
              {ofStocks?.get(i.assetId) && (
                <span>
                  {t('من الأسهم')}{' '}<span className="num">{pct(ofStocks.get(i.assetId)!)}</span>
                </span>
              )}
              {i.sector && <span>{i.sector}</span>}
              {i.stale && <span className="text-amber-700 dark:text-amber-300">{t('سعر قديم{0}', [i.priceDate ? ` (${formatShortDate(i.priceDate)})` : ''])}</span>}
              {i.level && <LevelNote level={i.level} threshold={i.level === 'high' ? s.stockHigh : s.stockWarning} />}
            </p>
          </li>
        ))}
      </ul>

      {r.sectors.length > 0 && (
        <div className="border-t border-slate-100 pt-4 dark:border-slate-800">
          <h3 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">
            {t('القطاعات')}{' '}<span className="text-xs font-normal text-slate-500">{t('(حسب تصنيفك)')}</span>
          </h3>
          <ul className="flex flex-col gap-3" aria-label={t('نسبة كل قطاع')}>
            {r.sectors.map((sec) => (
              <li key={sec.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
                <span className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">
                  {sec.label} <span className="text-xs font-normal text-slate-500">{t('({0} سهم)', [sec.holdings])}</span>
                </span>
                <span className="num text-sm font-bold text-slate-900 dark:text-white">{pct(sec.weight)}</span>
                <div className="col-span-2">
                  <Bar weight={sec.weight} limit={s.sectorWarning} level={sec.level} />
                </div>
                {sec.level && (
                  <p className="col-span-2 text-[11px]">
                    <LevelNote level={sec.level} threshold={s.sectorWarning} />
                  </p>
                )}
              </li>
            ))}
          </ul>
          {!r.sectorsComplete && r.unclassified.weight && (
            <p className="mt-2 text-[11px] text-slate-500">
              {t('{0} سهم بدون قطاع (', [r.unclassified.holdings])}<span className="num">{pct(r.unclassified.weight)}</span>{' '}{t('من المحفظة) — نسب القطاعات قد تكون أقل من الحقيقة. أضف القطاع من «تعديل» السهم.')}
            </p>
          )}
        </div>
      )}
      <p className="flex items-center gap-2 text-[11px] text-slate-500">
        <span className="inline-block h-3 w-0 border-s-2 border-dashed border-slate-500 dark:border-slate-300" aria-hidden />{' '}{t('الخط المتقطع = حد التنبيه.')}
      </p>
    </>
  );
}

export function AllocationSection({ detail }: { detail: InvestmentPortfolioDetail }) {
  const al = detail.allocation;
  const r = detail.concentration;
  const s = r.settings;
  const active = detail.portfolio.status === 'active';
  const alerts = useConcentration(detail.portfolio.id);
  const { acknowledgeConcentration } = useInvestmentMutations();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [acking, setAcking] = useState<number | null>(null);
  const ofStocks = new Map(al.items.map((i) => [i.assetId, i.weightOfStocks]));
  const live = (alerts.data?.alerts ?? []).filter((a) => a.state !== 'resolved');
  const ended = (alerts.data?.alerts ?? []).filter((a) => a.state === 'resolved');
  const openCount = live.filter((a) => a.state === 'open').length;
  const ack = (id: number) => {
    setAcking(id);
    acknowledgeConcentration.mutateAsync(id).then(
      () => (setAcking(null), toast.success(t('تم تسجيل الاطلاع؛ لن يتكرر التنبيه إلا إذا زاد التركّز بوضوح'))),
      (err: unknown) => (setAcking(null), toast.error(err instanceof ApiError ? err.message : t('تعذر التنفيذ'))),
    );
  };

  return (
    <section aria-labelledby="allocation-title" className="rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
      <div className="flex flex-wrap items-start justify-between gap-2 px-4 pt-4 sm:px-5">
        <div>
          <h2 id="allocation-title" className="text-base font-bold text-slate-900 dark:text-white">
            {t('التوزيع والتركّز')}
          </h2>
          <p className="text-xs text-slate-500">{t('نسبة كل سهم وقطاع من القيمة السوقية للمحفظة (الأسهم المسعّرة + النقدية).')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
          <span>
            {t('حدود التنبيه: سهم')}{' '}<b className="num text-slate-800 dark:text-slate-100">{short(s.stockWarning)}</b>{' '}{t('· مرتفع')}{' '}<b className="num text-slate-800 dark:text-slate-100">{short(s.stockHigh)}</b>{' '}{t('· قطاع{0}', [' '])}
            <b className="num text-slate-800 dark:text-slate-100">{short(s.sectorWarning)}</b>
          </span>
          {active && (
            <Button size="sm" variant="ghost" icon={<Settings2 className="size-4" />} onClick={() => setEditing(true)}>
              {t('تعديل')}
            </Button>
          )}
        </div>
      </div>

      {/* Alerts (open first); acknowledged ones stay until the concentration ends. */}
      {live.length > 0 && (
        <div className="mx-4 mt-3 overflow-hidden rounded-xl ring-1 ring-amber-200/80 sm:mx-5 dark:ring-amber-500/20">
          <p className="flex items-center gap-1.5 bg-amber-50/70 px-4 py-2 text-xs font-semibold text-amber-800 sm:px-5 dark:bg-amber-500/10 dark:text-amber-200">
            <AlertTriangle className="size-3.5" aria-hidden />
            {openCount ? t('{0} تنبيه تركّز نشط', [openCount]) : t('تنبيهات تم الاطلاع عليها')}
          </p>
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {live.map((a) => (
              <AlertRow key={a.id} a={a} busy={acking === a.id} onAck={() => ack(a.id)} />
            ))}
          </ul>
        </div>
      )}
      {alerts.isError && <p className="mx-4 mt-3 text-xs text-rose-600 sm:mx-5 dark:text-rose-400">{t('تعذر تحميل تنبيهات التركّز.')}</p>}

      {!r.items.length ? (
        <EmptyState
          compact
          icon={<PieChart />}
          title={t('لا توجد أسهم مسعّرة لحساب التوزيع')}
          description={r.unpriced.holdings ? t('{0} سهم بدون سعر (تكلفتها {1}) — سجّل أسعارها ليظهر التوزيع.', [r.unpriced.holdings, formatMoney(r.unpriced.cost)]) : t('سجّل شراء أسهم وأسعارها ليظهر توزيع المحفظة.')}
        />
      ) : (
        <div className="grid gap-5 p-4 sm:p-5 lg:grid-cols-[minmax(0,1fr)_16rem]">
          <div className="flex min-w-0 flex-col gap-4">
            {/* Stocks vs cash in one bar. */}
            <div>
              <div className="flex h-3 w-full overflow-hidden rounded-full" role="img" aria-label={t('أسهم {0}، نقدية {1}', [pct(al.stocksWeight ?? '0'), pct(al.cashWeight ?? '0')])}>
                <div className="bg-[var(--color-chart-income)]" style={{ width: `${Number(al.stocksWeight ?? 0)}%` }} />
                <div className="border-s-2 border-white bg-slate-300 dark:border-slate-900 dark:bg-slate-600" style={{ width: `${Number(al.cashWeight ?? 0)}%` }} />
              </div>
              <div className="mt-1.5 flex flex-wrap justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
                <span className="flex items-center gap-1.5">
                  <span className="size-2.5 rounded-sm bg-[var(--color-chart-income)]" aria-hidden />{' '}{t('أسهم')}{' '}<b className="num">{pct(al.stocksWeight ?? '0')}</b> · <MoneyText value={al.stocksValue} />
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="size-2.5 rounded-sm bg-slate-300 dark:bg-slate-600" aria-hidden />{' '}{t('نقدية')}{' '}<b className="num">{pct(al.cashWeight ?? '0')}</b> · <MoneyText value={al.cash} />
                </span>
              </div>
            </div>

            <ConcentrationBreakdown report={r} ofStocks={ofStocks} />
          </div>

          <dl className="grid h-fit grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 text-sm lg:grid-cols-1 dark:bg-slate-800/50">
            {r.largest && (
              <div className="min-w-0">
                <dt className="text-xs text-slate-500">{t('أكبر مركز')}</dt>
                <dd className="truncate font-bold text-slate-900 dark:text-white">
                  <span className="num">{pct(r.largest.weight)}</span> <span className="text-xs font-medium text-slate-500">{r.largest.name}</span>
                </dd>
              </div>
            )}
            <div className="min-w-0">
              <dt className="text-xs text-slate-500">{t('أكبر قطاع')}</dt>
              <dd className="truncate font-bold text-slate-900 dark:text-white">
                {r.largestSector ? (
                  <>
                    <span className="num">{pct(r.largestSector.weight)}</span> <span className="text-xs font-medium text-slate-500">{r.largestSector.label}</span>
                  </>
                ) : (
                  <span className="text-xs font-medium text-slate-500">{t('لم تحدد قطاعات')}</span>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">{t('أكبر 5 مراكز معاً')}</dt>
              <dd className="font-bold text-slate-900 dark:text-white">
                <span className="num">{r.top5Weight ? pct(r.top5Weight) : '—'}</span>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">{t('تنبيهات نشطة')}</dt>
              <dd className={cn('font-bold', openCount ? 'text-amber-700 dark:text-amber-300' : 'text-slate-900 dark:text-white')}>
                {openCount ? (
                  <span className="flex items-center gap-1">
                    <AlertTriangle className="size-3.5" aria-hidden /> <span className="num">{openCount}</span>
                  </span>
                ) : (
                  t('لا يوجد')
                )}
              </dd>
            </div>
            <div className="col-span-2 lg:col-span-1">
              <dt className="text-xs text-slate-500">{t('بلا سعر حالي موثوق')}</dt>
              <dd className={cn('font-bold', r.complete ? 'text-slate-900 dark:text-white' : 'text-amber-700 dark:text-amber-300')}>
                {r.complete ? t('لا شيء — البيانات مكتملة') : <span className="num">{pct(r.unreliableWeight ?? '0')}</span>}
              </dd>
            </div>
          </dl>
        </div>
      )}

      <div className="flex flex-col gap-1 border-t border-slate-100 px-4 py-3 text-xs leading-5 text-slate-500 sm:px-5 dark:border-slate-800">
        {r.unpriced.holdings > 0 && r.items.length > 0 && (
          <p className="text-amber-700 dark:text-amber-300">
            {t('مستبعد من النسب:')}{' '}{r.unpriced.names.join(t('، '))}{' '}{t('— بدون سعر مسجل (تكلفتها')}{' '}<MoneyText value={r.unpriced.cost} />{t('). النسب أعلاه غير مكتملة.')}
          </p>
        )}
        {r.stale.holdings > 0 && (
          <p className="text-amber-700 dark:text-amber-300">
            {t('{0} سهم بسعر قديم (', [r.stale.holdings])}<MoneyText value={r.stale.value} />{t(') — حدّث أسعارها لنسب أدق.')}
          </p>
        )}
        {ended.length > 0 && (
          <details>
            <summary className="w-fit cursor-pointer select-none">{t('تنبيهات انتهت خلال 30 يوماً ({0})', [ended.length])}</summary>
            <ul className="mt-1 flex flex-col gap-0.5">
              {ended.map((a) => (
                <li key={a.id}>
                  {t('{0}: آخر نسبة', [a.label])}{' '}<span className="num">{pct(a.weight)}</span>{' '}{t('· انتهى {0}', [a.resolvedAt ? formatShortDate(a.resolvedAt.slice(0, 10)) : ''])}
                </li>
              ))}
            </ul>
          </details>
        )}
        {detail.portfolio.valuationMode === 'manual' && <p>{t('المحفظة مُقيَّمة يدوياً؛ التوزيع هنا من أسعار الأسهم المسجلة لا من التقييم اليدوي.')}</p>}
        {!active && <p>{t('المحفظة مؤرشفة؛ لا تُفحص تنبيهات التركّز لها.')}</p>}
        <p className="flex items-start gap-1.5">
          <Info className="mt-0.5 size-3 shrink-0" aria-hidden />
          {t('مؤشرات التركّز تصف توزيع المحفظة الحالي فقط وتنبّه لما يتجاوز حدودك؛ لا تعني أن السهم سيئ ولا تتنبأ بأرباح أو خسائر، وليست توصية بالبيع أو الشراء.')}
        </p>
      </div>

      {editing && <ThresholdsModal detail={detail} onClose={() => setEditing(false)} />}
    </section>
  );
}

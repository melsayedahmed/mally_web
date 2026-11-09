/**
 * Investment Decision Intelligence, inside the Risk & Exit Manager: one current
 * decision per held stock with its evidence, price targets, stops and the
 * whole shares your own rules would sell, plus the portfolio's summary. Every
 * figure comes from the API (computed from your records); the page builds the
 * text in your language. Nothing here records or executes a trade: saving the
 * rules changes only the rules.
 */
import { formatPercent } from '@pfm/shared';
import {
  DECISION_LABELS,
  DECISION_SETTINGS,
  type Decision,
  type DecisionEvidence,
  type DecisionReason,
  type DecisionReport,
  type Invalidation,
  type PriceTarget,
  type StopLevel,
  exitRulesSchema,
  t,
} from '@pfm/shared';
import { Gauge, Settings2, TriangleAlert } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Badge, MoneyText } from '../../components/ui/Card';
import { TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { Skeleton } from '../../components/ui/States';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { useEntityForm } from '../settings/useEntityForm';
import { useDecisionReport, useInvestmentMutations } from './hooks';
import { ProvenanceLine, intelligenceHeading, intelligencePanel } from './intelligence';
import { intelligenceStockPath } from './intelligence-nav';
import { Kpi, PriceText, formatQty } from './ui';
import { orDash } from '../../lib/display';

type Row = DecisionReport['holdings'][number];

/** The shared label, translated when rendered (the constant is read once, at import). */
export const decisionLabel = (d: Decision) => t(DECISION_LABELS[d]);

const decisionTone: Record<Decision, 'success' | 'info' | 'warning' | 'danger' | 'neutral'> = {
  hold: 'success',
  hold_with_caution: 'warning',
  partial_take_profit: 'info',
  sell: 'danger',
  stop_loss: 'danger',
  wait_for_data: 'neutral',
};

export function DecisionBadge({ decision }: { decision: Decision }) {
  return <Badge tone={decisionTone[decision]}>{decisionLabel(decision)}</Badge>;
}

/** A percent figure, read left to right in both languages. */
function Pct({ value, signed = false }: { value: string | null; signed?: boolean }) {
  if (value === null) return <span className="text-slate-400">—</span>;
  return <span dir="ltr" className="num whitespace-nowrap">{formatPercent(value, { keepDecimals: true, signDisplay: signed ? 'exceptZero' : 'auto' })}</span>;
}

const Qty = ({ value }: { value: string }) => <span className="num" dir="ltr">{formatQty(value)}</span>;

// ---------------------------------------------------------------- texts (built at render time, in the reader's language)

export const reasonText = (r: DecisionReason, row: Row): string => {
  const S = DECISION_SETTINGS;
  switch (r) {
    case 'no_price':
      return t('لا يوجد سعر حالي لهذا السهم، فلا يمكن تقييم أي قرار.');
    case 'stale_price':
      return t('آخر سعر قديم ({0} يوم): لا يُبنى قرار على سعر لا يصف السوق اليوم.', [row.provenance?.ageDays ?? 0]);
    case 'too_few_prices':
      return t('{0} إغلاقًا يوميًا مسجلًا فقط؛ القرار يحتاج {1} على الأقل لحساب المؤشرات والمستويات.', [row.observations, S.minPrices]);
    case 'irregular_prices':
      return t('الأسعار المسجلة متباعدة وليست يومية، فلا تصلح للمؤشرات اليومية.');
    case 'max_loss_hit':
      return t('السعر عند حد أقصى خسارة حددته أنت ({0} من متوسط التكلفة) أو تحته.', [row.maxLossStop ? formatPercent(row.maxLossStop.returnFromCost, { keepDecimals: true }) : '—']);
    case 'trailing_stop_hit':
      return t('السعر نزل إلى الوقف المتحرك تحت أعلى إغلاق منذ شرائك.');
    case 'support_stop_hit':
      return t('كُسر مستوى الدعم مع اتجاه أو زخم هابط يؤكد الكسر.');
    case 'thesis_invalidated':
      return t('اتجاه هابط مؤكد بعدة قراءات ولا قراءة صاعدة: سبب الاحتفاظ بالسهم لم يعد قائمًا في بياناتك.');
    case 'protect_profits':
      return t('المركز رابح، والقراءات تشير إلى حماية الربح المتراكم بدل انتظار مزيد من التراجع.');
    case 'target_reached':
      return t('السعر لمس هدفًا مستنتجًا من المقاومات المسجلة؛ قاعدتك تقترح بيع جزء.');
    case 'overbought_near_target':
      return t('مؤشر القوة النسبية في نطاق التشبع الشرائي والسعر قريب من الهدف الأول.');
    case 'trim_concentration':
      return t('وزن السهم فوق حدك المرتفع؛ تخفيضه إلى الحد يقلل تركّز المحفظة.');
    case 'bearish_readings':
      return t('{0} قراءات هابطة مقابل {1} صاعدة.', [row.bearish, row.bullish]);
    case 'concentration':
      return t('وزن السهم {0}% فوق أحد حدود التركّز.', [row.weight ?? '—']);
    case 'aging_price':
      return t('السعر يتقادم ({0} يوم)؛ سجّل سعرًا أحدث.', [row.provenance?.ageDays ?? 0]);
    case 'high_volatility':
      return t('تذبذب السهم مرتفع؛ قد تكون الحركات اليومية كبيرة.');
    case 'near_stop':
      return t('السعر على بعد {0}% أو أقل من أحد مستويات الوقف.', [S.approachPercent]);
    case 'stop_touched_unconfirmed':
      return t('السعر تحت مستوى الدعم، لكن الاتجاه والزخم لا يؤكدان الكسر بعد.');
    case 'overbought':
      return t('مؤشر القوة النسبية فوق 70 (تشبع شرائي)، وقد يستمر الصعود رغم ذلك.');
    case 'target_below_cost':
      return t('السعر لمس مقاومة لكنه ما زال تحت متوسط تكلفتك.');
    case 'few_readings':
      return t('قراءات فنية قليلة متاحة ({0})؛ الحكم أضعف.', [row.assessed]);
    case 'trend_intact':
      return t('الاتجاه والزخم ما زالا إيجابيين ({0} قراءات صاعدة).', [row.bullish]);
    case 'weakness_temporary':
      return t('السعر تحت تكلفتك، لكن لا اتجاه هابط مؤكدًا ولا وقف مكسورًا: الضعف حتى الآن لا يكفي للخروج.');
    case 'no_exit_evidence':
      return t('لا توجد أدلة كافية على الخروج أو جني الأرباح.');
  }
};

const evidenceName = (k: DecisionEvidence['key']): string =>
  ({
    trend: t('الاتجاه (المتوسطان 20 و50)'),
    macd: t('MACD'),
    rsi: t('مؤشر القوة النسبية'),
    levels: t('الدعم والمقاومة'),
    volume: t('الحجم (OBV)'),
    drawdown: t('التراجع من أعلى إغلاق'),
    signals: t('إشارات الماسح'),
    volatility: t('التذبذب'),
    concentration: t('التركّز'),
    freshness: t('حداثة السعر'),
  })[k];

const evidenceText = (e: DecisionEvidence): string => {
  const v = e.values;
  switch (e.code) {
    case 'uptrend':
      return t('صاعد: السعر فوق متوسط 50 يومًا ({1})، ومتوسط 20 ({0}) فوقه', v);
    case 'downtrend':
      return t('هابط: السعر تحت متوسط 50 يومًا ({1})، ومتوسط 20 ({0}) تحته', v);
    case 'mixed':
      return t('مختلط: متوسط 20 {0}، متوسط 50 {1}', v);
    case 'above_sma20':
      return t('فوق متوسط 20 يومًا ({0})؛ متوسط 50 غير متاح بعد', v);
    case 'below_sma20':
      return t('تحت متوسط 20 يومًا ({0})؛ متوسط 50 غير متاح بعد', v);
    case 'macd_above':
      return t('فوق خط الإشارة ({0} مقابل {1})', v);
    case 'macd_below':
      return t('تحت خط الإشارة ({0} مقابل {1})', v);
    case 'overbought':
      return t('{0}: تشبع شرائي', v);
    case 'oversold':
      return t('{0}: تشبع بيعي (لا يكفي وحده للبيع أو الشراء)', v);
    case 'rsi_strong':
      return t('{0}: فوق 50', v);
    case 'rsi_weak':
      return t('{0}: تحت 50', v);
    case 'support_broken':
      return t('السعر تحت الدعم ({0})', v);
    case 'at_resistance':
      return t('عند مقاومة أو قريب منها ({0})', v);
    case 'between_levels':
      return t('بين الدعم والمقاومة');
    case 'obv_rising':
      return t('صاعد');
    case 'obv_falling':
      return t('هابط');
    case 'obv_flat':
      return t('مستقر');
    case 'deep_drawdown':
      return t('{0}% من أعلى إغلاق', v);
    case 'drawdown_ok':
      return t('{0}% من أعلى إغلاق', v);
    case 'bearish_signals':
    case 'bullish_signals':
    case 'no_signals':
      return t('{0} صاعدة، {1} هابطة اليوم', v);
    case 'high_volatility':
      return t('{0}% سنويًا: مرتفع', v);
    case 'normal_volatility':
      return t('{0}% سنويًا', v);
    case 'concentration_high':
      return t('{0}% فوق حدك المرتفع', v);
    case 'concentration_warning':
      return t('{0}% فوق حد التنبيه', v);
    case 'concentration_ok':
      return t('ضمن حدودك');
    case 'live':
    case 'current':
      return t('حديث');
    case 'aging':
      return t('يتقادم ({0} يوم)', v);
    case 'stale':
      return t('قديم ({0} يوم)', v);
    case 'no_volume':
      return t('لا يوجد حجم تداول موثوق (لا يُحسب)');
    case 'irregular_prices':
      return t('أسعار متباعدة');
    default:
      return t('بيانات غير كافية');
  }
};

const stanceStyle = (): Record<DecisionEvidence['stance'], { label: string; cls: string }> => ({
  bullish: { label: t('صاعد'), cls: 'bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-200 dark:ring-emerald-500/30' },
  bearish: { label: t('هابط'), cls: 'bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-500/30' },
  caution: { label: t('حذر'), cls: 'bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-500/30' },
  neutral: { label: t('محايد'), cls: 'bg-slate-50 text-slate-600 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700' },
  unavailable: { label: t('غير متاح'), cls: 'bg-white text-slate-400 ring-slate-200 dark:bg-slate-900 dark:text-slate-500 dark:ring-slate-700' },
});

const methodText = (m: PriceTarget['method'] | StopLevel['method'], touches: number | null = null): string =>
  ({
    resistance: t('مقاومة: قمم إغلاق سابقة ({0} لمسة)', [touches ?? 1]),
    prior_high: t('أعلى إغلاق مسجل'),
    volatility: t('نطاق تذبذب نموذجي خلال {0} يوم تداول (ليس توقعًا)', [DECISION_SETTINGS.horizonDays]),
    support: t('تحت أقرب دعم بـ {0}%', [DECISION_SETTINGS.breakPercent]),
    max_loss: t('حد أقصى خسارة من تكلفتك (قاعدتك)'),
    trailing: t('وقف متحرك تحت أعلى إغلاق منذ الشراء (قاعدتك)'),
  })[m];

const invalidationText = (i: Invalidation): ReactNode => {
  const p = i.price ? <PriceText value={i.price} /> : '—';
  switch (i.code) {
    case 'close_below_stop':
      return <>{t('إغلاق تحت مستوى الوقف')} {p} ← {decisionLabel('stop_loss')}</>;
    case 'below_max_loss':
      return <>{t('السعر عند حد أقصى خسارة')} {p} {t('أو تحته')} ← {decisionLabel('stop_loss')}</>;
    case 'below_trailing':
      return <>{t('السعر عند الوقف المتحرك')} {p} {t('أو تحته')} ← {decisionLabel('stop_loss')}</>;
    case 'reaches_target':
      return <>{t('الوصول إلى الهدف التالي')} {p} ← {decisionLabel('partial_take_profit')}</>;
    case 'falls_below_target':
      return <>{t('العودة تحت الهدف الذي لُمس')} {p}</>;
    case 'trend_turns_down':
      return <>{t('نزول السعر تحت متوسط 50 يومًا')} {p} {t('مع تحول المتوسطات للهبوط')}</>;
    case 'recovers_above_average':
      return <>{t('عودة السعر فوق متوسط 50 يومًا')} {p} {t('مع زخم إيجابي')}</>;
    case 'recovers_above_stop':
      return <>{t('عودة السعر فوق المستوى')} {p}</>;
    case 'more_prices':
      return i.count ? t('تسجيل {0} إغلاقًا يوميًا آخر على الأقل', [i.count]) : t('تسجيل أسعار يومية منتظمة');
    case 'fresh_price':
      return t('تسجيل سعر حالي');
  }
};

const confidenceText = (c: Row['confidence']) => ({ high: t('ثقة عالية'), medium: t('ثقة متوسطة'), low: t('ثقة منخفضة') })[c];
const qualityText = (q: Row['dataQuality']) => ({ good: t('بيانات جيدة'), fair: t('بيانات مقبولة'), poor: t('بيانات ضعيفة') })[q];

// ---------------------------------------------------------------- pieces

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-slate-500">{label}</dt>
      <dd className="min-w-0 break-words font-semibold text-slate-800 dark:text-slate-100">{orDash(children)}</dd>
    </span>
  );
}

function TargetRow({ tg }: { tg: PriceTarget }) {
  return (
    <li className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg bg-slate-50 px-3 py-2 text-xs sm:grid-cols-6 dark:bg-slate-800/50">
      <span className="col-span-2 flex flex-wrap items-center gap-1.5 font-semibold text-slate-900 sm:col-span-1 dark:text-white">
        {t('الهدف {0}', [tg.n])}
        {tg.reached && <Badge tone="info">{t('لُمس (ليس بيعًا منفذًا)')}</Badge>}
        {!tg.reached && tg.approaching && <Badge tone="warning">{t('قريب')}</Badge>}
      </span>
      <Fact label={t('السعر')}><PriceText value={tg.price} /></Fact>
      <Fact label={t('العائد من التكلفة')}><Pct value={tg.returnFromCost} signed /></Fact>
      <Fact label={t('المسافة من السعر الحالي')}><Pct value={tg.distancePercent} signed /></Fact>
      <Fact label={t('البيع المقترح')}>{t('{0}% · {1} سهم', [tg.exitPercent, formatQty(tg.exitQuantity)])}</Fact>
      <Fact label={t('الطريقة')}><span className="font-normal">{methodText(tg.method, tg.touches)}</span></Fact>
    </li>
  );
}

function StopRow({ label, s, extra }: { label: string; s: StopLevel; extra?: ReactNode }) {
  return (
    <li className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg bg-slate-50 px-3 py-2 text-xs sm:grid-cols-5 dark:bg-slate-800/50">
      <span className="col-span-2 flex flex-wrap items-center gap-1.5 font-semibold text-slate-900 sm:col-span-1 dark:text-white">
        {label}
        {s.triggered && <Badge tone="danger">{t('وصل السعر إليه')}</Badge>}
        {!s.triggered && s.approaching && <Badge tone="warning">{t('قريب')}</Badge>}
      </span>
      <Fact label={t('السعر')}><PriceText value={s.price} /></Fact>
      <Fact label={t('المسافة تحت السعر الحالي')}><Pct value={s.distancePercent} /></Fact>
      <Fact label={t('النتيجة من التكلفة')}><Pct value={s.returnFromCost} signed /></Fact>
      <Fact label={t('الطريقة')}><span className="font-normal">{methodText(s.method)}{extra}</span></Fact>
    </li>
  );
}

function DecisionCard({ r, portfolioId }: { r: Row; portfolioId: number }) {
  const [open, setOpen] = useState(r.urgency >= 30);
  const changed = r.previous !== null && r.changedAt !== null;
  return (
    <li className="flex flex-col gap-3 rounded-xl px-3.5 py-3 ring-1 ring-inset ring-slate-200/80 dark:ring-slate-700">
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-semibold text-slate-900 dark:text-white">{r.symbol ? `${r.name} · ${r.symbol}` : r.name}</span>
          <DecisionBadge decision={r.decision} />
        </span>
        <span className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
          <Badge tone={r.confidence === 'high' ? 'success' : r.confidence === 'medium' ? 'info' : 'neutral'} dot={false}>{confidenceText(r.confidence)}</Badge>
          <Badge tone={r.dataQuality === 'good' ? 'success' : r.dataQuality === 'fair' ? 'info' : 'warning'} dot={false}>{qualityText(r.dataQuality)}</Badge>
        </span>
      </span>

      <ul className="flex flex-col gap-1 text-sm leading-6 text-slate-700 dark:text-slate-200">
        {r.reasons.map((x) => <li key={x}>{reasonText(x, r)}</li>)}
      </ul>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-4">
        <Fact label={t('السعر الحالي')}>{r.price ? <PriceText value={r.price} /> : '—'}</Fact>
        <Fact label={t('وقت السعر')}>{r.priceDate ? <span>{formatShortDate(r.priceDate)}{r.priceTime ? <span dir="ltr" className="num">{` ${r.priceTime}`}</span> : null}</span> : '—'}</Fact>
        <Fact label={t('متوسط تكلفة الشراء')}>{r.averageCost ? <PriceText value={r.averageCost} /> : '—'}</Fact>
        <Fact label={t('الكمية')}><Qty value={r.quantity} /></Fact>
        <Fact label={t('ربح/خسارة غير محققة')}>{r.unrealized === null ? '—' : <span className="flex flex-wrap items-baseline gap-1"><MoneyText value={r.unrealized} signed colored /> <Pct value={r.unrealizedPercent} signed /></span>}</Fact>
        <Fact label={t('الإجراء المقترح')}>
          {r.action.kind === 'none' ? t('لا بيع') : t('{0} سهم ({1}%)', [formatQty(r.action.quantity), r.action.percentOfHolding])}
        </Fact>
        <Fact label={t('قيمته بالسعر الحالي')}>{r.action.kind === 'none' ? '—' : <MoneyText value={r.action.value} />}</Fact>
        <Fact label={t('وقت القرار')}>{formatTimestamp(r.decidedAt)}</Fact>
      </dl>
      <span className="flex flex-wrap items-center justify-between gap-2">
        <ProvenanceLine provenance={r.provenance} />
        {changed && <span className="text-xs text-slate-500">{t('القرار منذ {0}', [formatTimestamp(r.changedAt!)])}</span>}
      </span>

      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="self-start text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300">
        {open ? t('إخفاء الأدلة والمستويات') : t('الأدلة والأهداف والمستويات')}
      </button>

      {open && (
        <div className="flex flex-col gap-3">
          <section aria-label={t('الأدلة')} className="flex flex-col gap-1.5">
            <h3 className="text-xs font-bold text-slate-700 dark:text-slate-200">{t('الأدلة ({0} صاعدة، {1} هابطة من {2} قراءات فنية متاحة)', [r.bullish, r.bearish, r.assessed])}</h3>
            <ul className="grid gap-1.5 sm:grid-cols-2">
              {r.evidence.map((e) => {
                const st = stanceStyle()[e.stance];
                return (
                  <li key={e.key} className="flex min-w-0 items-start gap-2 text-xs">
                    <span className={cn('shrink-0 rounded-md px-1.5 py-0.5 font-semibold ring-1 ring-inset', st.cls)}>{st.label}</span>
                    <span className="min-w-0"><span className="font-semibold text-slate-700 dark:text-slate-200">{evidenceName(e.key)}:</span> <span className="text-slate-600 dark:text-slate-300">{evidenceText(e)}</span></span>
                  </li>
                );
              })}
            </ul>
          </section>

          <section aria-label={t('أهداف السعر')} className="flex flex-col gap-1.5">
            <h3 className="text-xs font-bold text-slate-700 dark:text-slate-200">{t('أهداف السعر')}</h3>
            {r.targets.length ? (
              <ul className="flex flex-col gap-1.5">{r.targets.map((tg) => <TargetRow key={tg.n} tg={tg} />)}</ul>
            ) : (
              <p className="text-xs text-slate-500">{r.targetsGap === 'above_all_levels' ? t('السعر فوق كل المستويات المسجلة؛ لا يُخترع هدف بدون بيانات.') : t('لا أهداف: الأسعار المسجلة غير كافية.')}</p>
            )}
          </section>

          <section aria-label={t('مستويات الوقف')} className="flex flex-col gap-1.5">
            <h3 className="text-xs font-bold text-slate-700 dark:text-slate-200">{t('مستويات الوقف')}</h3>
            <ul className="flex flex-col gap-1.5">
              {r.stop && <StopRow label={t('وقف فني')} s={r.stop} />}
              {r.maxLossStop && <StopRow label={t('أقصى خسارة')} s={r.maxLossStop} />}
              {r.trailing && (
                <StopRow
                  label={t('وقف متحرك')}
                  s={r.trailing}
                  extra={<span className="block text-slate-500">{r.trailing.active ? t('أعلى إغلاق {0} بتاريخ {1}', [r.trailing.peak, formatShortDate(r.trailing.peakDate)]) : t('غير مفعّل بعد: يبدأ عندما يصل أعلى إغلاق إلى {0}', [r.trailing.activationPrice])}</span>}
                />
              )}
            </ul>
            {!r.stop && !r.maxLossStop && !r.trailing && <p className="text-xs text-slate-500">{t('لا مستويات: بيانات غير كافية.')}</p>}
          </section>

          {r.invalidation.length > 0 && (
            <section aria-label={t('ما الذي يغيّر القرار')} className="flex flex-col gap-1.5">
              <h3 className="text-xs font-bold text-slate-700 dark:text-slate-200">{t('ما الذي يغيّر القرار')}</h3>
              <ul className="flex list-disc flex-col gap-1 ps-5 text-xs leading-5 text-slate-600 dark:text-slate-300">
                {r.invalidation.map((i) => <li key={i.code}>{invalidationText(i)}</li>)}
              </ul>
            </section>
          )}
          <span className="flex flex-wrap gap-3">
            <Link to={intelligenceStockPath(r.assetId)} className="text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300">{t('التحليل المعمق للسهم')}</Link>
            <Link to={`/investments/${portfolioId}?tab=history`} className="text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300">{t('تسجيل عملية بنفسك')}</Link>
          </span>
        </div>
      )}
    </li>
  );
}

function Summary({ data }: { data: DecisionReport }) {
  const s = data.summary;
  const c = s.counts;
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Kpi label={decisionLabel('hold')}>{c.hold}</Kpi>
        <Kpi label={t('تحتاج حذرًا')}>{c.hold_with_caution}</Kpi>
        <Kpi label={t('عند هدف أو قريبة منه')}>{s.approachingTargets}</Kpi>
        <Kpi label={t('تحذيرات وقف الخسارة')} emphasis={s.stopWarnings > 0}>{s.stopWarnings}</Kpi>
        <Kpi label={t('بيع أو جني أرباح')}>{c.sell + c.partial_take_profit + c.stop_loss}</Kpi>
        <Kpi label={t('تنتظر بيانات')}>{c.wait_for_data}</Kpi>
      </div>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-3">
        <Fact label={t('التعرض للأسهم')}><Pct value={s.exposure} /></Fact>
        <Fact label={t('مخاطر المحفظة')}>{data.risk.score === null ? t('بيانات غير كافية') : `${data.risk.score} / 100`}</Fact>
        <Fact label={t('مراكز مركّزة')}>{s.concentrated.length ? s.concentrated.map((x) => `${x.name} (${x.weight}%)`).join('، ') : t('لا يوجد')}</Fact>
      </dl>
      {s.attention.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-xs font-bold text-slate-700 dark:text-slate-200">{t('تحتاج انتباهك أولًا')}</h3>
          <ol className="flex flex-col gap-1.5">
            {s.attention.map((a) => {
              const row = data.holdings.find((h) => h.assetId === a.assetId)!;
              return (
                <li key={a.assetId} className="flex flex-wrap items-start gap-2 text-xs leading-5">
                  <DecisionBadge decision={a.decision} />
                  <span className="font-semibold text-slate-800 dark:text-slate-100">{a.name}</span>
                  <span className="min-w-0 text-slate-600 dark:text-slate-300">{reasonText(a.reason, row)}</span>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </div>
  );
}

function RulesModal({ data, onClose }: { data: DecisionReport; onClose: () => void }) {
  const r = data.rules;
  const { setExitRules } = useInvestmentMutations();
  const num = (v: string | null) => (v === null ? '' : Number(v).toString());
  const { form, set, errors, submit } = useEntityForm({
    target1Exit: String(r.target1Exit),
    target2Exit: String(r.target2Exit),
    target3Exit: String(r.target3Exit),
    stopLossPercent: num(r.stopLossPercent),
    trailingStopPercent: num(r.trailingStopPercent),
    trailingActivationPercent: num(r.trailingActivationPercent),
  });
  const busy = setExitRules.isPending;
  const onSubmit = submit(exitRulesSchema, (body) => setExitRules.mutateAsync({ id: data.portfolioId, body }), t('تم حفظ قواعد الخروج'), onClose);
  const field = (k: keyof typeof form, label: string, hint?: string) => (
    <TextField label={label} inputMode="decimal" dir="ltr" value={form[k]} onChange={(e) => set(k, e.target.value)} error={errors[k]} hint={hint} />
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      title={t('قواعد جني الأرباح والوقف')}
      description={t('قواعدك أنت لهذه المحفظة. تُستخدم لحساب الكميات والمستويات المقترحة فقط؛ لا ينفّذ التطبيق أي بيع.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>{t('إلغاء')}</Button>
          <Button type="submit" form="exit-rules-form" loading={busy}>{t('حفظ')}</Button>
        </>
      }
    >
      <form id="exit-rules-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-3">
          {field('target1Exit', t('البيع عند الهدف 1 (%)'))}
          {field('target2Exit', t('البيع عند الهدف 2 (%)'))}
          {field('target3Exit', t('البيع عند الهدف 3 (%)'))}
        </div>
        <p className="-mt-2 text-xs text-slate-500">{t('نسب من الكمية التي تملكها، مجموعها 100% أو أقل. تُقرَّب إلى أسهم كاملة.')}</p>
        {field('stopLossPercent', t('أقصى خسارة من متوسط التكلفة (%)'), t('مثال: 15 — بين 1% و90%.'))}
        <div className="grid gap-3 sm:grid-cols-2">
          {field('trailingStopPercent', t('الوقف المتحرك تحت أعلى إغلاق (%)'), t('اتركه فارغًا لإيقافه. بين 1% و50%.'))}
          {field('trailingActivationPercent', t('يبدأ بعد ربح (%)'), t('أعلى إغلاق فوق تكلفتك بهذه النسبة.'))}
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- the panel

/** Decisions of one portfolio's held stocks; shown at the top of the Risk & Exit Manager. */
export function DecisionPanel({ portfolioId }: { portfolioId: number }) {
  const q = useDecisionReport(portfolioId);
  const [rulesOpen, setRulesOpen] = useState(false);
  return (
    <section aria-label={t('قرارات الاحتفاظ والبيع')} className={cn(intelligencePanel, 'flex flex-col gap-4')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={cn(intelligenceHeading, 'flex items-center gap-2')}><Gauge className="size-4 text-slate-500" aria-hidden />{t('قرارات الاحتفاظ والبيع')}</h2>
        {q.data && <Button size="sm" variant="secondary" icon={<Settings2 className="size-4" />} onClick={() => setRulesOpen(true)}>{t('قواعد الخروج')}</Button>}
      </div>
      <p className="flex items-start gap-1.5 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span>{t('قرارات مستنتجة من أسعارك وعملياتك المسجلة بقواعد مكتوبة هنا، وليست توصية مؤكدة ولا توقعًا للسعر. الثقة تعني مدى اتفاق الأدلة واكتمال البيانات، لا احتمال الصواب. لا ينفّذ التطبيق أي بيع، ولمس السعر لهدف ليس بيعًا منفذًا.')}</span>
      </p>
      {q.isPending ? (
        <Skeleton className="h-40 rounded-xl" />
      ) : q.isError ? (
        <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{t('تعذر تحميل القرارات')}</p>
      ) : q.data.holdings.length === 0 ? (
        <p className="text-sm text-slate-500">{t('لا توجد أسهم مملوكة في هذه المحفظة الاستثمارية.')}</p>
      ) : (
        <>
          <Summary data={q.data} />
          <ul className="flex flex-col gap-2">{q.data.holdings.map((r) => <DecisionCard key={r.assetId} r={r} portfolioId={portfolioId} />)}</ul>
          <p className="text-xs leading-5 text-slate-500">
            {t('يُعاد تقييم القرارات عند تسجيل سعر جديد وفي التحديث اليومي لأسعار المزود، ويصلك إشعار واحد فقط عند تغيّر القرار جوهريًا أو لمس هدف أو الوصول إلى وقف. السعر الحالي هو أحدث قراءة صالحة، والمؤشرات تُحسب على إغلاق يومي واحد.')}
          </p>
        </>
      )}
      {rulesOpen && q.data && <RulesModal data={q.data} onClose={() => setRulesOpen(false)} />}
    </section>
  );
}

/** Portfolio Intelligence: how many holdings fall under each decision, linking to the full view. */
export function DecisionCounts({ portfolioId }: { portfolioId: number }) {
  const q = useDecisionReport(portfolioId);
  if (!q.data || q.data.holdings.length === 0) return null;
  const s = q.data.summary;
  const shown = (['stop_loss', 'sell', 'partial_take_profit', 'hold_with_caution', 'hold', 'wait_for_data'] as const).filter((k) => s.counts[k] > 0);
  return (
    <div className="flex flex-col gap-1.5" aria-label={t('قرارات الاحتفاظ والبيع')}>
      <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">{t('قرارات الاحتفاظ والبيع')}</span>
      <span className="flex flex-wrap items-center gap-1.5 text-xs">
        {shown.map((k) => <span key={k} className="inline-flex items-center gap-1"><DecisionBadge decision={k} /><span className="num font-semibold">{s.counts[k]}</span></span>)}
      </span>
      {(s.approachingTargets > 0 || s.stopWarnings > 0) && (
        <span className="text-xs text-slate-500">{t('{0} عند هدف أو قريبة منه، {1} بتحذير وقف خسارة', [s.approachingTargets, s.stopWarnings])}</span>
      )}
    </div>
  );
}

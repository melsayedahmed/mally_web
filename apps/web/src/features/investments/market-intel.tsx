/**
 * Market Intelligence & News: licensed headlines (only while a licensed news
 * provider is active) and the company events you recorded, each with its
 * publisher or record, original link, publication and retrieval times kept
 * apart, reliability, link to your holdings and watchlist, and a rule-based
 * reading (facts, interpretation, implications and what is unknown, kept
 * apart). Nothing here is AI-generated, nothing is stored, no notification
 * or XP is produced.
 */
import { formatPercent } from '@pfm/shared';
import {
  type EventType,
  type ImpactConfidence,
  type ImpactDirection,
  type ImpactReason,
  type IntelItem,
  type IntelStock,
  type MarketIntelDetail,
  type MarketIntelView,
  type NewsCategory,
  type NewsIntegrity,
  type NewsReliability,
  type NewsTimeKind,
  RELIABILITY_RANK,
  type SourceHealth,
  SIGNAL_DIRECTION_LABELS,
  SIGNAL_LABELS,
  type SentimentResult,
  addDays,
  itemDate,
  matchesNewsQuery,
  NEWS_SEARCH_MAX,
  parseNewsQuery,
  sentiment,
  t,
  upcomingDate,
  usableArticle,
} from '@pfm/shared';
import { ExternalLink, Info, Newspaper, TriangleAlert } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Badge, MoneyText } from '../../components/ui/Card';
import { SelectField, TextField } from '../../components/ui/Field';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { useMarketIntel } from './hooks';
import { intelligenceHeading, intelligencePanel } from './intelligence';
import { INTELLIGENCE_NEWS_PATH, intelligenceRiskPath, intelligenceStockPath } from './intelligence-nav';
import { scannerStockPath } from './scanner';
import { PriceText, formatQty } from './ui';
import { StackedTable } from '../../components/ui/StackedTable';

export const newsItemPath = (key: string) => `${INTELLIGENCE_NEWS_PATH}/${key}`;
const ACTIONS_PATH = '/investments/actions';

const linkClass = 'inline-flex min-h-6 items-center gap-1 text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300';

// ---------------------------------------------------------------- texts (built at render time, in the reader's language)

export const reliabilityText = (r: NewsReliability): string =>
  ({
    official_disclosure: t('إفصاح رسمي'),
    official_company: t('إعلان رسمي من الشركة'),
    licensed_publisher: t('ناشر مالي مرخّص'),
    established_publisher: t('مصدر إخباري معروف'),
    user_recorded: t('مسجّل منك'),
    unverified: t('مصدر غير متحقق منه'),
  })[r];
const reliabilityTone = (r: NewsReliability) => (RELIABILITY_RANK[r] >= 4 ? 'success' : RELIABILITY_RANK[r] >= 2 ? 'info' : r === 'user_recorded' ? 'neutral' : 'warning') as 'success' | 'info' | 'neutral' | 'warning';

const categoryText = (c: NewsCategory): string => ({ market: t('أخبار السوق'), disclosure: t('إفصاحات الشركات'), event: t('أحداث الشركات'), company_news: t('أخبار الشركات') })[c];

export const eventTypeText = (e: EventType): string =>
  ({
    dividend: t('توزيع أرباح'),
    general_assembly: t('جمعية عامة'),
    capital_increase: t('زيادة رأس المال'),
    split: t('تجزئة / تجميع أسهم'),
    bonus: t('أسهم مجانية'),
    rights: t('حق اكتتاب'),
    spinoff: t('انقسام / توزيع عيني'),
    merger: t('اندماج أو استحواذ'),
    earnings: t('نتائج أعمال'),
    financial_statements: t('قوائم مالية'),
    suspension: t('إيقاف التداول'),
    resumption: t('استئناف التداول'),
    disclosure: t('إفصاح'),
  })[e];

const toneText = (d: ImpactDirection): string => ({ positive: t('إيجابي محتمل'), negative: t('سلبي محتمل'), neutral: t('محايد') })[d];
const toneTone = (d: ImpactDirection) => (d === 'positive' ? 'success' : d === 'negative' ? 'danger' : 'neutral') as 'success' | 'danger' | 'neutral';
const confidenceText = (c: ImpactConfidence): string => ({ high: t('ثقة عالية'), medium: t('ثقة متوسطة'), low: t('ثقة منخفضة'), insufficient: t('بيانات غير كافية للحكم') })[c];

const reasonText = (r: ImpactReason): string =>
  ({
    positive_terms: t('العنوان يحتوي كلمات ترتبط عادة بأخبار جيدة.'),
    negative_terms: t('العنوان يحتوي كلمات ترتبط عادة بأخبار سيئة.'),
    mixed_terms: t('العنوان يحتوي كلمات إيجابية وسلبية معًا.'),
    no_terms: t('العنوان لا يحتوي كلمات تدل على اتجاه.'),
    cash_dividend: t('توزيع نقدي: يصلك مبلغ عن كل سهم تملكه في تاريخ الاستحقاق.'),
    no_value_change: t('يغيّر عدد الأسهم وسعر السهم، ولا يغيّر قيمة ما تملكه بذاته.'),
    rights_dilution: t('إن لم تكتتب تقل حصتك في الشركة؛ والاكتتاب يحتاج نقدًا بسعر الاكتتاب.'),
    spinoff_value_split: t('ينتقل جزء من قيمة الشركة إلى أسهم جديدة وتتوزع تكلفتك بينها.'),
    cancelled: t('الحدث ملغى ولا أثر له.'),
  })[r];

const sentimentText = (s: SentimentResult): string => ({ positive: t('إيجابي'), negative: t('سلبي'), neutral: t('محايد'), mixed: t('متباين'), insufficient: t('بيانات غير كافية') })[s];

const eventStateText = (state: string): string =>
  ({
    announced: t('معلن'),
    applied: t('مُطبَّق'),
    cancelled: t('ملغى'),
    expected: t('متوقع (تقديرك)'),
    confirmed: t('مستحق (مؤكد)'),
    received: t('مدفوع — مستلم فعلياً'),
  })[state] ?? state;

const verificationText = (v: 'unverified' | 'user_verified' | 'provider_verified'): string =>
  ({ unverified: t('غير متحقق منه'), user_verified: t('تحققت منه من الإفصاح الرسمي'), provider_verified: t('من مزود بيانات موثق') })[v];

const stockTitle = (s: Pick<IntelStock, 'name' | 'symbol'>) => (s.symbol ? `${s.name} · ${s.symbol}` : s.name);

/** Whether the story's link leads to the article its headline describes (connected sources only). */
export const integrityText = (s: NewsIntegrity, checked = true): string =>
  !checked
    ? t('لم يُفحص الرابط بعد')
    : ({ verified_match: t('الرابط يطابق العنوان'), likely_match: t('الرابط يطابق العنوان غالبًا'), mismatch: t('الرابط لا يطابق العنوان'), unverifiable: t('تعذر التحقق من الرابط') })[s];
const integrityTone = (s: NewsIntegrity) => (({ verified_match: 'success', likely_match: 'info', mismatch: 'danger', unverifiable: 'warning' }) as const)[s];
export const timeKindText = (k: NewsTimeKind | null): string =>
  k === 'publisher' ? t('وقت النشر من الناشر') : k === 'feed_updated' ? t('وقت تحديث الخلاصة (ليس بالضرورة وقت النشر)') : k === 'sitemap' ? t('وقت من خريطة الموقع (بتوقيت القاهرة)') : t('غير معروف');
export const languageText = (l: 'ar' | 'en'): string => (l === 'ar' ? t('عربي') : t('إنجليزي'));
const viaText = (v: 'ticker' | 'name' | 'alias'): string => ({ ticker: t('بالرمز'), name: t('بالاسم المسجل'), alias: t('بالاسم المتداول') })[v];

/** An event's name: its kind, the stock, and its terms as recorded. */
export function itemTitle(i: IntelItem): string {
  if (i.headline) return i.headline;
  const e = i.event!;
  const stock = i.stocks[0] ? stockTitle(i.stocks[0]) : '';
  const terms =
    e.kind === 'cash_dividend' && e.terms.perShare
      ? t('{0} للسهم', [Number(e.terms.perShare).toString()])
      : e.kind === 'split' && e.terms.ratioNew && e.terms.ratioBase
        ? t('كل {0} ← {1}', [e.terms.ratioBase, e.terms.ratioNew])
        : e.terms.ratioNew && e.terms.ratioBase
          ? t('{0} لكل {1}', [e.terms.ratioNew, e.terms.ratioBase])
          : '';
  return [eventTypeText(i.eventType!), stock, terms].filter(Boolean).join(' — ');
}

const isUpcoming = (i: IntelItem, today: string) => !!upcomingDate(i.event, today);
const needsAttention = (i: IntelItem, today: string) =>
  i.stocks.some((s) => s.held) && (isUpcoming(i, today) || (i.impact.direction === 'negative' && i.impact.confidence !== 'insufficient') || i.reliability === 'official_disclosure');

// ---------------------------------------------------------------- shared bits

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <span key={label} className="flex items-baseline justify-between gap-3 border-b border-dashed border-slate-100 py-1 dark:border-slate-800">
          <dt className="text-slate-500">{label}</dt>
          <dd className="min-w-0 break-words text-end font-semibold text-slate-800 dark:text-slate-100">{value}</dd>
        </span>
      ))}
    </dl>
  );
}

const missing = () => <span className="font-normal text-amber-700 dark:text-amber-300">{t('غير متاح')}</span>;
const dateOrMissing = (d: string | null) => (d ? formatShortDate(d) : missing());

function OriginalLink({ url, label }: { url: string; label?: string }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer nofollow" className={linkClass}>
      <ExternalLink className="size-3.5" aria-hidden />
      {label ?? t('المصدر الأصلي')}
    </a>
  );
}

function StockChips({ stocks }: { stocks: IntelStock[] }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {stocks.map((s) => (
        <span key={s.assetId} className="inline-flex max-w-full items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-200">
          <span className="min-w-0 truncate font-semibold">{stockTitle(s)}</span>
          <span className="text-slate-500">· {s.held ? t('مملوك') : t('مراقَب')} · {s.portfolioName}</span>
        </span>
      ))}
    </span>
  );
}

/** Listed companies a story names (with their ticker) — only for a story whose link check passed. */
function CompanyChips({ item }: { item: IntelItem }) {
  const cs = item.article?.companies ?? [];
  if (!cs.length) return null;
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-xs">
      <span className="text-slate-500">{t('شركات مذكورة:')}</span>
      {cs.map((c) => (
        <span key={c.symbol} className="inline-flex max-w-full items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-brand-800 dark:bg-brand-500/10 dark:text-brand-200">
          <span className="num font-semibold" dir="ltr">{c.symbol}</span>
          <span className="min-w-0 truncate" dir="ltr">{c.name}</span>
        </span>
      ))}
    </span>
  );
}

function ItemCard({ item, today }: { item: IntelItem; today: string }) {
  const up = upcomingDate(item.event, today);
  const a = item.article;
  const usable = usableArticle(item);
  return (
    <li className="flex flex-col gap-2 rounded-xl px-3.5 py-3 ring-1 ring-inset ring-slate-200/80 dark:ring-slate-700">
      <span className="flex flex-wrap items-center gap-1.5">
        <Badge tone={reliabilityTone(item.reliability)}>{reliabilityText(item.reliability)}</Badge>
        {a && <Badge tone={a.checkedAt ? integrityTone(a.integrity) : 'warning'}>{integrityText(a.integrity, !!a.checkedAt)}</Badge>}
        <Badge tone="neutral" dot={false}>{item.eventType ? eventTypeText(item.eventType) : categoryText(item.category)}</Badge>
        {usable && <Badge tone={toneTone(item.impact.direction)}>{`${toneText(item.impact.direction)} · ${confidenceText(item.impact.confidence)}`}</Badge>}
        {item.event?.cancelled && <Badge tone="neutral">{t('ملغى')}</Badge>}
        {up && <Badge tone="warning">{t('موعد قريب: {0}', [formatShortDate(up)])}</Badge>}
      </span>
      <Link to={newsItemPath(item.key)} className="text-sm font-semibold leading-6 text-slate-900 hover:underline dark:text-white" dir="auto">
        {itemTitle(item)}
      </Link>
      {a && !usable && <p className="text-xs text-amber-800 dark:text-amber-200">{t('مستبعد من مطابقة الشركات والمزاج والتحليل حتى يتأكد الرابط.')}</p>}
      <CompanyChips item={item} />
      <StockChips stocks={item.stocks} />
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
        {item.kind === 'article' ? (
          <>
            <span>{a ? t('المصدر: {0} · {1}', [item.publisher ?? t('غير معروف'), languageText(a.language)]) : t('الناشر: {0}', [item.publisher ?? t('غير معروف')])}</span>
            <span>{t('نُشر {0}', [item.publishedAt ? formatTimestamp(item.publishedAt) : t('غير معروف')])}{a ? ` (${timeKindText(a.timeKind)})` : ''}</span>
            {item.retrievedAt && <span>{t('جُلب {0}', [formatTimestamp(item.retrievedAt)])}</span>}
            {item.similar > 0 && <span>{t('{0} تقرير آخر عن نفس الخبر', [item.similar])}</span>}
            {a && a.related.length > 0 && <span>{t('قد يكون نفس الخبر باللغة الأخرى ({0})', [a.related.length])}</span>}
          </>
        ) : (
          <>
            <span>{t('سجلك · {0}', [eventStateText(item.event!.state)])}</span>
            <span>{t('الإعلان: {0}', [item.event!.dates.announcement ? formatShortDate(item.event!.dates.announcement) : t('غير مسجل')])}</span>
          </>
        )}
      </span>
      <span className="flex flex-wrap items-center gap-3">
        <Link to={newsItemPath(item.key)} className={linkClass}>{t('التفاصيل')}</Link>
        {item.url && <OriginalLink url={item.url} />}
        {item.stocks[0] && <Link to={intelligenceStockPath(item.stocks[0].assetId)} className={linkClass}>{t('التحليل المعمق للسهم')}</Link>}
        {item.stocks.some((s) => s.held) && <Link to={intelligenceRiskPath(item.stocks.find((s) => s.held)!.portfolioId)} className={linkClass}>{t('إدارة المخاطر والخروج')}</Link>}
      </span>
    </li>
  );
}

// ---------------------------------------------------------------- source status

function SourcePanel({ data }: { data: MarketIntelView }) {
  const s = data.source;
  const active = s.state === 'active';
  return (
    <section aria-label={t('مصادر الأخبار')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={intelligenceHeading}>{t('ذكاء السوق والأخبار')}</h2>
        <span className="text-xs text-slate-500">{t('حُسبت {0}', [formatTimestamp(data.calculatedAt)])}</span>
      </div>
      {active && (
        <p className="text-xs leading-5 text-slate-600 dark:text-slate-300">
          {t('عناوين من مزود أخبار مرخّص ({0}) للأسهم التي لها رمز موثق في محافظك ({1} سهم). آخر تحديث: {2}.', [s.providerName ?? '—', s.trackedSymbols, s.lastRun ? formatTimestamp(s.lastRun.finishedAt) : t('لم يتم بعد')])}
          {s.lastRun && s.lastRun.status !== 'ok' && ` ${t('آخر تحديث لم يكتمل؛ تُعرض آخر قائمة صالحة.')}`}
        </p>
      )}
      {(s.feeds ?? []).length > 0 && <FeedHealth feeds={s.feeds} />}
      {!active && (s.feeds ?? []).length === 0 && (
        <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>{t('لا يوجد مصدر أخبار مرخّص متصل، فلا تُعرض أخبار أو إفصاحات حية. تظهر هنا أحداث الشركات التي سجلتها أنت (التوزيعات والإجراءات المؤسسية) فقط. أخبار السوق والإفصاحات تظهر بعد اعتماد مصدر مرخّص.')}</span>
        </p>
      )}
      <ul className="flex flex-col gap-1 text-xs leading-5 text-slate-500">
        <li>{t('التصنيف والأثر بقواعد ثابتة ومفسَّرة من العنوان أو نوع الحدث؛ المساعد الذكي غير مستخدم هنا.')}</li>
        <li>{t('إشعارات الأخبار غير متاحة بعد، وفتح هذه الصفحة لا يرسل إشعارًا ولا يمنح نقاطًا.')}</li>
        <li>
          {t('لإضافة حدث رسمي (توزيع، أسهم مجانية، تجزئة، حق اكتتاب) مع رابط مصدره الرسمي:')}{' '}
          <Link to={ACTIONS_PATH} className={linkClass}>{t('الإجراءات المؤسسية')}</Link>
        </li>
      </ul>
    </section>
  );
}

/** Each connected source: language, last refresh and its outcome, stored stories and the newest one, link checks. */
function FeedHealth({ feeds }: { feeds: SourceHealth[] }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs leading-5 text-slate-600 dark:text-slate-300">
        {t('عناوين وروابط من مصادر إخبارية عامة متصلة (خلاصات RSS وصفحات عامة)، تُجلب كل 20 دقيقة. لا يُحفظ نص المقالات، ويُتحقق من أن كل رابط يقود إلى الخبر نفسه قبل ربطه بأي شركة.')}
      </p>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {feeds.map((f) => {
          const run = f.lastRun;
          const tone = !run ? 'neutral' : run.status === 'ok' ? 'success' : run.status === 'partial' ? 'warning' : 'danger';
          return (
            <li key={f.id} className="flex min-w-0 flex-col gap-1 rounded-lg px-3 py-2 text-xs ring-1 ring-inset ring-slate-200/80 dark:ring-slate-700">
              <span className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="font-semibold text-slate-800 dark:text-slate-100">{`${f.publisher} · ${languageText(f.language)}`}</span>
                <Badge tone={tone}>{!run ? t('لم يُحدَّث بعد') : run.status === 'ok' ? t('يعمل') : run.status === 'partial' ? t('يعمل جزئيًا') : t('متعطل')}</Badge>
              </span>
              <span className="text-slate-500">
                {t('آخر تحديث: {0}', [run ? formatTimestamp(run.finishedAt) : t('لم يتم بعد')])} · {t('{0} خلاصة/صفحة', [f.feeds])}
              </span>
              <span className="text-slate-500">
                {t('{0} خبرًا محفوظًا · أحدثها {1}', [f.stories, f.newestPublishedAt ? formatTimestamp(f.newestPublishedAt) : t('لا يوجد')])}
              </span>
              <span className="text-slate-500">
                {t('الروابط: {0} مطابق، {1} مطابق غالبًا، {2} غير مطابق، {3} لم يُتحقق', [f.integrity.verified_match, f.integrity.likely_match, f.integrity.mismatch, f.integrity.unverifiable])}
              </span>
              {run?.detail && <span className="break-words text-amber-800 dark:text-amber-200" dir="ltr">{run.detail}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- attention

function AttentionPanel({ items, today }: { items: IntelItem[]; today: string }) {
  const list = items.filter((i) => needsAttention(i, today) && !i.event?.cancelled).sort((a, b) => b.relevance - a.relevance).slice(0, 5);
  if (!list.length) return null;
  return (
    <section aria-label={t('يحتاج انتباهك')} className={cn(intelligencePanel, 'flex flex-col gap-2')}>
      <h2 className={intelligenceHeading}>{t('يحتاج انتباهك')}</h2>
      <p className="text-xs text-slate-500">{t('أسهم تملكها: مواعيد خلال 30 يومًا، أو إفصاح رسمي، أو خبر بقراءة سلبية.')}</p>
      <ul className="flex flex-col divide-y divide-slate-100 dark:divide-slate-800">
        {list.map((i) => (
          <li key={i.key} className="flex flex-col gap-0.5 py-2">
            <Link to={newsItemPath(i.key)} className="text-sm font-semibold text-slate-900 hover:underline dark:text-white">{itemTitle(i)}</Link>
            <span className="text-xs text-slate-500">
              {upcomingDate(i.event, today) ? t('موعد قريب: {0}', [formatShortDate(upcomingDate(i.event, today)!)]) : `${reliabilityText(i.reliability)} · ${toneText(i.impact.direction)}`}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------- sentiment

type Scope = 'all' | 'held' | 'watched' | `asset:${number}`;

function SentimentPanel({ data }: { data: MarketIntelView }) {
  const [scope, setScope] = useState<Scope>('all');
  const [days, setDays] = useState('30');
  const to = data.asOf;
  const from = addDays(to, -Number(days));
  const scoped = data.items.filter((i) =>
    scope === 'all' ? true : scope === 'held' ? i.stocks.some((s) => s.held) : scope === 'watched' ? i.stocks.some((s) => !s.held) : i.stocks.some((s) => `asset:${s.assetId}` === scope),
  );
  const s = sentiment(scoped, from, to);
  const byKey = new Map(data.items.map((i) => [i.key, i]));
  return (
    <section aria-label={t('مزاج الأخبار')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
      <h2 className={intelligenceHeading}>{t('مزاج الأخبار')}</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <SelectField label={t('النطاق')} value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
          <option value="all">{t('كل الأخبار المتاحة')}</option>
          <option value="held">{t('أسهمك المملوكة')}</option>
          <option value="watched">{t('الأسهم المراقبة')}</option>
          {data.stocks.map((x) => <option key={x.assetId} value={`asset:${x.assetId}`}>{stockTitle(x)}</option>)}
        </SelectField>
        <SelectField label={t('الفترة')} value={days} onChange={(e) => setDays(e.target.value)}>
          {['7', '30', '90', '180'].map((d) => <option key={d} value={d}>{t('آخر {0} يومًا', [d])}</option>)}
        </SelectField>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={s.result === 'positive' ? 'success' : s.result === 'negative' ? 'danger' : s.result === 'mixed' ? 'warning' : 'neutral'}>{sentimentText(s.result)}</Badge>
        <span className="text-xs text-slate-600 dark:text-slate-300">
          {t('{0} خبرًا مميزًا من {1} إلى {2}: {3} إيجابي، {4} سلبي، {5} محايد؛ {6} بلا اتجاه لم يُحسب.', [s.stories, formatShortDate(s.from), formatShortDate(s.to), s.positive, s.negative, s.neutral, s.unclassified])}
        </span>
      </div>
      {s.result === 'insufficient' && <p className="text-xs text-slate-500">{t('يحتاج {0} أخبار مميزة على الأقل بعد حذف التكرار؛ لا يُحسب المزاج من عينة صغيرة.', [5])}</p>}
      {Object.keys(s.byReliability).length > 0 && (
        <p className="text-xs text-slate-500">
          {t('جودة المصادر:')} {Object.entries(s.byReliability).map(([k, n]) => `${reliabilityText(k as NewsReliability)} ${n}`).join(' · ')}
        </p>
      )}
      {s.contributors.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs">
          {s.contributors.map((k) => {
            const i = byKey.get(k);
            return i ? <li key={k}><Link to={newsItemPath(k)} className={linkClass}>{itemTitle(i)}</Link></li> : null;
          })}
        </ul>
      )}
      <p className="text-xs leading-5 text-slate-500">{t('المزاج يصف نبرة العناوين المتاحة فقط، كل خبر مرة واحدة، وأحداث الشركات لا تدخل فيه. نبرة الأخبار ليست اتجاه السوق.')}</p>
    </section>
  );
}

// ---------------------------------------------------------------- the list

type Filter = {
  q: string;
  category: NewsCategory | '';
  relation: '' | 'held' | 'watched';
  portfolio: string;
  tone: ImpactDirection | '';
  from: string;
  to: string;
  stock: string;
  source: string;
  eventType: EventType | '';
  language: '' | 'ar' | 'en';
  /** usable: verified or likely match; else one status, or "unchecked". */
  verification: '' | 'usable' | NewsIntegrity | 'unchecked';
  company: string;
  sort: 'date' | 'relevance' | 'reliability';
};

const EMPTY: Filter = { q: '', category: '', relation: '', portfolio: '', tone: '', from: '', to: '', stock: '', source: '', eventType: '', language: '', verification: '', company: '', sort: 'relevance' };
const verificationOf = (i: IntelItem): NewsIntegrity | 'unchecked' | null => (!i.article ? null : i.article.checkedAt ? i.article.integrity : 'unchecked');
const sourceOf = (i: IntelItem) => (i.kind === 'event' ? 'records' : (i.publisher ?? ''));

const PAGE = 50;

export function NewsCenterView({ data, onSearch, searching = false }: { data: MarketIntelView; onSearch?: (q: string) => void; searching?: boolean }) {
  const [f, setF] = useState<Filter>(EMPTY);
  const [shown, setShown] = useState(PAGE);
  const portfolios = useMemo(() => [...new Map(data.stocks.map((s) => [s.portfolioId, s.portfolioName])).entries()], [data.stocks]);
  // Every connected source is offered even when a search returns none of its stories.
  const sources = useMemo(() => [...new Set([...(data.source.feeds ?? []).map((s) => s.publisher), ...data.items.filter((i) => i.kind === 'article' && i.publisher).map((i) => i.publisher!)])].sort(), [data.items, data.source.feeds]);
  const types = useMemo(() => [...new Set(data.items.map((i) => i.eventType).filter((x): x is EventType => !!x))], [data.items]);
  const companies = useMemo(() => [...new Map(data.items.flatMap((i) => i.article?.companies ?? []).map((c) => [c.symbol, c.name])).entries()].sort(([a], [b]) => a.localeCompare(b)), [data.items]);
  // Sources connected: their filters stay while a search finds none of their stories.
  const hasSources = (data.source.feeds ?? []).length > 0 || data.items.some((i) => i.article);
  // The same rule as the API's search (Arabic normalized, names and aliases in both languages, tickers).
  const query = useMemo(() => parseNewsQuery(f.q), [f.q]);
  const rows = data.items
    .filter((i) => {
      const date = itemDate(i);
      const v = verificationOf(i);
      if (!matchesNewsQuery({ text: itemTitle(i), companies: i.article?.companies ?? [], stocks: i.stocks }, query)) return false;
      if (f.language && i.article?.language !== f.language) return false;
      if (f.verification === 'usable' && !(i.article && usableArticle(i) && i.article.checkedAt)) return false;
      if (f.verification && f.verification !== 'usable' && v !== f.verification) return false;
      if (f.company && !(i.article?.companies ?? []).some((c) => c.symbol === f.company)) return false;
      if (f.category && i.category !== f.category) return false;
      if (f.relation === 'held' && !i.stocks.some((s) => s.held)) return false;
      if (f.relation === 'watched' && !i.stocks.some((s) => !s.held)) return false;
      if (f.portfolio && !i.stocks.some((s) => String(s.portfolioId) === f.portfolio)) return false;
      if (f.tone && i.impact.direction !== f.tone) return false;
      if (f.from && (!date || date < f.from)) return false;
      if (f.to && (!date || date > f.to)) return false;
      if (f.stock && !i.stocks.some((s) => String(s.assetId) === f.stock)) return false;
      if (f.source && sourceOf(i) !== f.source) return false;
      if (f.eventType && i.eventType !== f.eventType) return false;
      return true;
    })
    .sort((a, b) =>
      f.sort === 'date'
        ? (itemDate(b) ?? '').localeCompare(itemDate(a) ?? '')
        : f.sort === 'reliability'
          ? RELIABILITY_RANK[b.reliability] - RELIABILITY_RANK[a.reliability] || (itemDate(b) ?? '').localeCompare(itemDate(a) ?? '')
          : b.relevance - a.relevance || (itemDate(b) ?? '').localeCompare(itemDate(a) ?? ''),
    );
  const set = <K extends keyof Filter>(k: K, v: Filter[K]) => {
    setF((prev) => ({ ...prev, [k]: v }));
    setShown(PAGE);
    if (k === 'q') onSearch?.(v as string);
  };

  return (
    <div className="flex flex-col gap-5">
      <SourcePanel data={data} />
      <AttentionPanel items={data.items} today={data.asOf} />
      <SentimentPanel data={data} />
      <section aria-label={t('الأخبار والأحداث')} className={cn(intelligencePanel, 'flex flex-col gap-4')}>
        <h2 className={intelligenceHeading}>{t('الأخبار والأحداث')}</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <TextField label={t('بحث بالشركة أو الرمز أو العنوان')} value={f.q} onChange={(e) => set('q', e.target.value)} type="search" maxLength={NEWS_SEARCH_MAX} />
          <SelectField label={t('النوع')} value={f.category} onChange={(e) => set('category', e.target.value as Filter['category'])}>
            <option value="">{t('كل الأخبار')}</option>
            {(['market', 'disclosure', 'event', 'company_news'] as const).map((c) => <option key={c} value={c}>{categoryText(c)}</option>)}
          </SelectField>
          <SelectField label={t('علاقتها بك')} value={f.relation} onChange={(e) => set('relation', e.target.value as Filter['relation'])}>
            <option value="">{t('الكل')}</option>
            <option value="held">{t('أسهم المحافظ الاستثمارية')}</option>
            <option value="watched">{t('الأسهم المراقبة')}</option>
          </SelectField>
          <SelectField label={t('القراءة')} value={f.tone} onChange={(e) => set('tone', e.target.value as Filter['tone'])}>
            <option value="">{t('الكل')}</option>
            {(['positive', 'negative', 'neutral'] as const).map((d) => <option key={d} value={d}>{toneText(d)}</option>)}
          </SelectField>
          {portfolios.length > 1 && (
            <SelectField label={t('المحفظة الاستثمارية')} value={f.portfolio} onChange={(e) => set('portfolio', e.target.value)}>
              <option value="">{t('الكل')}</option>
              {portfolios.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </SelectField>
          )}
          <SelectField label={t('السهم أو الشركة')} value={f.stock} onChange={(e) => set('stock', e.target.value)}>
            <option value="">{t('الكل')}</option>
            {data.stocks.map((s) => <option key={s.assetId} value={s.assetId}>{stockTitle(s)}</option>)}
          </SelectField>
          <SelectField label={t('المصدر')} value={f.source} onChange={(e) => set('source', e.target.value)}>
            <option value="">{t('الكل')}</option>
            <option value="records">{t('سجلاتك')}</option>
            {sources.map((s) => <option key={s} value={s}>{s}</option>)}
          </SelectField>
          <SelectField label={t('نوع الحدث')} value={f.eventType} onChange={(e) => set('eventType', e.target.value as Filter['eventType'])}>
            <option value="">{t('الكل')}</option>
            {types.map((x) => <option key={x} value={x}>{eventTypeText(x)}</option>)}
          </SelectField>
          {hasSources && (
            <>
              <SelectField label={t('اللغة')} value={f.language} onChange={(e) => set('language', e.target.value as Filter['language'])}>
                <option value="">{t('الكل')}</option>
                <option value="ar">{languageText('ar')}</option>
                <option value="en">{languageText('en')}</option>
              </SelectField>
              <SelectField label={t('التحقق من الرابط')} value={f.verification} onChange={(e) => set('verification', e.target.value as Filter['verification'])}>
                <option value="">{t('الكل')}</option>
                <option value="usable">{t('المتحقق منها فقط')}</option>
                {(['verified_match', 'likely_match', 'mismatch', 'unverifiable'] as const).map((s) => <option key={s} value={s}>{integrityText(s)}</option>)}
                <option value="unchecked">{integrityText('unverifiable', false)}</option>
              </SelectField>
              <SelectField label={t('الشركة المذكورة')} value={f.company} onChange={(e) => set('company', e.target.value)}>
                <option value="">{t('الكل')}</option>
                {companies.map(([sym, name]) => <option key={sym} value={sym}>{`${sym} · ${name}`}</option>)}
                {/* A chosen company stays listed (and applied) when a search finds none of its stories. */}
                {f.company && !companies.some(([sym]) => sym === f.company) && <option value={f.company}>{f.company}</option>}
              </SelectField>
            </>
          )}
          <TextField label={t('من تاريخ')} type="date" value={f.from} onChange={(e) => set('from', e.target.value)} />
          <TextField label={t('إلى تاريخ')} type="date" value={f.to} onChange={(e) => set('to', e.target.value)} />
          <SelectField label={t('الترتيب')} value={f.sort} onChange={(e) => set('sort', e.target.value as Filter['sort'])}>
            <option value="relevance">{t('الأهم لاستثماراتك')}</option>
            <option value="date">{t('الأحدث')}</option>
            <option value="reliability">{t('موثوقية المصدر')}</option>
          </SelectField>
        </div>
        {data.items.length === 0 && query.terms.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-6 text-center">
            <Newspaper className="size-6 text-slate-400" aria-hidden />
            <p className="text-sm text-slate-600 dark:text-slate-300">{t('لا توجد أخبار أو أحداث لأسهمك بعد.')}</p>
            <p className="max-w-md text-xs text-slate-500">{t('سجّل توزيعًا أو إجراءً مؤسسيًا لأسهمك مع رابط مصدره الرسمي ليظهر هنا. لا تُعرض أخبار مختلقة أو روابط غير حقيقية.')}</p>
          </div>
        ) : rows.length === 0 ? (
          <p role="status" className="text-sm text-slate-500">{searching ? t('جارٍ البحث في كل الأخبار المحفوظة…') : t('لا توجد عناصر تطابق هذا البحث.')}</p>
        ) : (
          <>
            <p role="status" className="text-xs text-slate-500">
              {t('{0} عنصرًا', [rows.length])}
              {query.terms.length > 0 && hasSources && ` · ${searching ? t('جارٍ البحث في كل الأخبار المحفوظة…') : t('البحث يشمل كل الأخبار المحفوظة لآخر {0} يومًا', [180])}`}
            </p>
            <ul className="flex flex-col gap-2">{rows.slice(0, shown).map((i) => <ItemCard key={i.key} item={i} today={data.asOf} />)}</ul>
            {rows.length > shown && (
              <button type="button" onClick={() => setShown(shown + PAGE)} className="self-center rounded-lg px-4 py-2 text-sm font-semibold text-brand-700 ring-1 ring-inset ring-brand-200 hover:bg-brand-50 dark:text-brand-300 dark:ring-brand-500/30 dark:hover:bg-brand-500/10">
                {t('عرض المزيد ({0} متبقٍ)', [rows.length - shown])}
              </button>
            )}
          </>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- detail

function unknowns(i: IntelItem): string[] {
  const out: string[] = [];
  if (i.kind === 'article') {
    out.push(t('يُحفظ العنوان فقط: محتوى المقال وأرقامه وسياقه غير معروفة للتطبيق؛ اقرأ المصدر الأصلي.'));
    if (!i.publisher) out.push(t('الناشر غير معروف.'));
    out.push(t('لا يُعرف من العنوان تاريخ سريان أو مبلغ.'));
    if (i.article?.timeKind === 'feed_updated') out.push(t('الوقت المعروض وقت تحديث الخلاصة؛ وقت النشر الفعلي قد يكون أبكر.'));
  } else {
    const e = i.event!;
    if (!e.dates.announcement) out.push(t('تاريخ الإعلان غير مسجل.'));
    if (e.kind !== 'cash_dividend' && !e.dates.effective) out.push(t('تاريخ السريان غير مسجل.'));
    if (!e.dates.ex) out.push(t('تاريخ الاستحقاق (ex-date) غير مسجل.'));
    if (!i.url) out.push(t('لا يوجد رابط لمصدر رسمي.'));
    if (e.verification === 'unverified') out.push(t('لم يُتحقق منه مقابل الإفصاح الرسمي.'));
  }
  return out;
}

function implication(i: IntelItem): string {
  if (i.kind === 'event') return reasonText(i.impact.reason);
  if (!usableArticle(i)) return t('لا تُستخرج قراءة من خبر لم يتأكد رابطه.');
  if (i.reliability === 'official_disclosure') return t('إفصاح رسمي: اقرأ نصه في المصدر قبل أي قرار.');
  return i.impact.confidence === 'insufficient' ? t('لا يمكن استنتاج أثر من العنوان وحده.') : t('قد يستحق المتابعة؛ القراءة من العنوان فقط وليست توقعًا لحركة السعر.');
}

export function NewsDetailView({ data }: { data: MarketIntelDetail }) {
  const i = data.item;
  const e = i.event;
  const facts: [string, ReactNode][] =
    i.kind === 'article'
      ? [
          [t('الناشر'), i.publisher ?? missing()],
          [t('تاريخ النشر'), i.publishedAt ? formatTimestamp(i.publishedAt) : missing()],
          ...(i.article ? ([[t('مصدر الوقت'), timeKindText(i.article.timeKind)], [t('اللغة'), languageText(i.article.language)]] as [string, ReactNode][]) : []),
          [t('تاريخ الجلب'), i.retrievedAt ? formatTimestamp(i.retrievedAt) : missing()],
          [t('الموثوقية'), reliabilityText(i.reliability)],
          ...(i.article
            ? ([
                [t('التحقق من الرابط'), integrityText(i.article.integrity, !!i.article.checkedAt)],
                [t('وقت التحقق'), i.article.checkedAt ? formatTimestamp(i.article.checkedAt) : t('لم يتم بعد')],
              ] as [string, ReactNode][])
            : []),
          [t('التصنيف'), i.eventType ? eventTypeText(i.eventType) : categoryText(i.category)],
        ]
      : [
          [t('النوع'), eventTypeText(i.eventType!)],
          [t('الحالة في سجلك'), eventStateText(e!.state)],
          [t('تاريخ الإعلان'), dateOrMissing(e!.dates.announcement)],
          [t('تاريخ الاستحقاق (ex-date)'), dateOrMissing(e!.dates.ex)],
          [t('تاريخ التسجيل'), dateOrMissing(e!.dates.record)],
          ...(e!.kind === 'cash_dividend' ? ([[t('تاريخ الدفع'), dateOrMissing(e!.dates.payment)]] as [string, ReactNode][]) : ([[t('تاريخ السريان'), dateOrMissing(e!.dates.effective)]] as [string, ReactNode][])),
          ...(e!.dates.subscriptionEnd ? ([[t('نهاية الاكتتاب'), formatShortDate(e!.dates.subscriptionEnd)]] as [string, ReactNode][]) : []),
          ...(e!.terms.perShare ? ([[t('للسهم'), <PriceText key="p" value={e!.terms.perShare} />]] as [string, ReactNode][]) : []),
          ...(e!.terms.subscriptionPrice ? ([[t('سعر الاكتتاب'), <PriceText key="s" value={e!.terms.subscriptionPrice} />]] as [string, ReactNode][]) : []),
          [t('التحقق'), verificationText(e!.verification)],
          [t('الموثوقية'), reliabilityText(i.reliability)],
          [t('مرجع المصدر كما أدخلته'), e!.sourceReference ?? missing()],
        ];
  const signals = i.stocks.flatMap((s) => s.signals.map((x) => ({ stock: s, ...x })));
  return (
    <div className="flex flex-col gap-5">
      <section aria-label={t('الخبر')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
        <span className="flex flex-wrap items-center gap-1.5">
          <Badge tone={reliabilityTone(i.reliability)}>{reliabilityText(i.reliability)}</Badge>
          <Badge tone="neutral" dot={false}>{i.eventType ? eventTypeText(i.eventType) : categoryText(i.category)}</Badge>
        </span>
        <h2 className="text-base font-bold leading-7 text-slate-900 dark:text-white" dir="auto">{itemTitle(i)}</h2>
        {i.article && !usableArticle(i) && (
          <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              {i.article.integrity === 'mismatch'
                ? t('الرابط يقود إلى صفحة لا تطابق هذا العنوان، لذلك لا يُربط الخبر بأي شركة ولا يدخل في المزاج أو الماسح أو المخاطر. العنوان والرابط الأصليان محفوظان كما وردا.')
                : t('لم يتأكد بعد أن الرابط يقود إلى هذا الخبر، لذلك لا يُربط بأي شركة ولا يدخل في التحليل حتى يتأكد.')}
            </span>
          </p>
        )}
        {i.article?.finalUrl && (
          <p className="break-words text-xs text-slate-500">
            {t('قاد الرابط إلى:')} <span dir="ltr">{i.article.finalUrl}</span>
          </p>
        )}
        <CompanyChips item={i} />
        {i.article && i.article.companies.length > 0 && (
          <p className="text-xs text-slate-500">{t('سبب المطابقة: {0}', [i.article.companies.map((c) => `${c.symbol} ${viaText(c.via)} «${c.evidence}»`).join('، ')])}</p>
        )}
        <StockChips stocks={i.stocks} />
        <span className="flex flex-wrap items-center gap-3">
          {i.url ? <OriginalLink url={i.url} label={i.kind === 'event' ? t('رابط المصدر كما أدخلته') : undefined} /> : <span className="text-xs text-amber-700 dark:text-amber-300">{t('لا يوجد رابط للمصدر.')}</span>}
          {i.stocks[0] && <Link to={intelligenceStockPath(i.stocks[0].assetId)} className={linkClass}>{t('التحليل المعمق للسهم')}</Link>}
          {i.stocks[0] && <Link to={scannerStockPath(i.stocks[0].assetId)} className={linkClass}>{t('إشارات السهم')}</Link>}
          {i.stocks.some((s) => s.held) && <Link to={intelligenceRiskPath(i.stocks.find((s) => s.held)!.portfolioId)} className={linkClass}>{t('إدارة المخاطر والخروج')}</Link>}
          {e && <Link to={ACTIONS_PATH} className={linkClass}>{t('السجل في الإجراءات المؤسسية')}</Link>}
        </span>
      </section>

      <section aria-label={t('الحقائق')} className={cn(intelligencePanel, 'flex flex-col gap-2')}>
        <h3 className={intelligenceHeading}>{i.kind === 'article' ? t('الحقائق من المصدر') : t('الحقائق كما سجلتها')}</h3>
        <Facts rows={facts} />
        {i.kind === 'article' && <p className="text-xs text-slate-500">{t('ملخص المقال غير متاح: لا يُحفظ نص المقالات احترامًا لحقوق النشر. العنوان والرابط فقط.')}</p>}
      </section>

      <section aria-label={t('القراءة والتفسير')} className={cn(intelligencePanel, 'flex flex-col gap-2')}>
        <h3 className={intelligenceHeading}>{t('القراءة (تفسير بقواعد ثابتة، ليست توقعًا)')}</h3>
        <span className="flex flex-wrap items-center gap-1.5">
          <Badge tone={toneTone(i.impact.direction)}>{toneText(i.impact.direction)}</Badge>
          <Badge tone="neutral" dot={false}>{confidenceText(i.impact.confidence)}</Badge>
          <Badge tone="neutral" dot={false}>{i.impact.directness === 'direct' ? t('أثر مباشر على السهم') : t('أثر غير مباشر')}</Badge>
          <Badge tone={i.impact.confirmed ? 'success' : 'warning'}>{i.impact.confirmed ? t('مؤكد من مصدر رسمي أو موثق') : t('غير مؤكد')}</Badge>
        </span>
        <p className="text-sm text-slate-700 dark:text-slate-200">{reasonText(i.impact.reason)}</p>
        {i.kind === 'article' && i.impact.evidence.length > 0 && <p className="text-xs text-slate-500">{t('الكلمات التي طابقت: {0}', [i.impact.evidence.join('، ')])}</p>}
        <h4 className="mt-1 text-xs font-bold text-slate-700 dark:text-slate-200">{t('ما قد يعنيه لك')}</h4>
        <p className="text-sm text-slate-700 dark:text-slate-200">{implication(i)}</p>
        <h4 className="mt-1 text-xs font-bold text-slate-700 dark:text-slate-200">{t('غير معروف')}</h4>
        <ul className="list-disc ps-5 text-xs leading-5 text-slate-600 dark:text-slate-300">{unknowns(i).map((u) => <li key={u}>{u}</li>)}</ul>
        <p className="flex items-start gap-1.5 text-xs text-slate-500"><Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />{t('لا يقول التطبيق إن السهم سيرتفع أو ينخفض بسبب خبر، ولا يقدّر أثرًا سعريًا.')}</p>
      </section>

      <section aria-label={t('إشارات السهم ومركزك')} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
        <h3 className={intelligenceHeading}>{t('إشارات السهم ومركزك')}</h3>
        {signals.length ? (
          <ul className="flex flex-col gap-1 text-xs">
            {signals.map((x) => (
              <li key={`${x.stock.assetId}-${x.code}`}>
                <Link to={scannerStockPath(x.stock.assetId)} className={linkClass}>{`${stockTitle(x.stock)}: ${SIGNAL_LABELS[x.code]} (${SIGNAL_DIRECTION_LABELS[x.direction]})`}</Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-slate-500">{t('لا توجد إشارات من الماسح اليوم لهذا السهم.')}</p>
        )}
        {data.exposure.length ? (
          <StackedTable className="relative -mx-4 overflow-x-auto sm:mx-0">
            <table className="w-full min-w-[420px] text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-xs text-slate-500 dark:border-slate-800">
                  <th className="px-3 py-2 text-start font-medium">{t('المحفظة الاستثمارية')}</th>
                  <th className="px-3 py-2 text-end font-medium">{t('الكمية')}</th>
                  <th className="px-3 py-2 text-end font-medium">{t('القيمة السوقية')}</th>
                  <th className="px-3 py-2 text-end font-medium">{t('الوزن في المحفظة')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.exposure.map((x) => (
                  <tr key={`${x.portfolioId}-${x.assetId}`}>
                    <td className="px-3 py-2">{x.portfolioName}</td>
                    <td className="px-3 py-2 text-end"><span className="num" dir="ltr">{formatQty(x.quantity)}</span></td>
                    <td className="px-3 py-2 text-end">{x.priced ? <MoneyText value={x.marketValue} /> : '—'}</td>
                    <td className="px-3 py-2 text-end"><span className="num" dir="ltr">{formatPercent(x.weight, { keepDecimals: true })}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </StackedTable>
        ) : (
          <p className="text-xs text-slate-500">{t('لا تملك أسهمًا في هذه الشركة (مراقَب فقط).')}</p>
        )}
      </section>

      {(data.related ?? []).length > 0 && (
        <section aria-label={t('قد يكون نفس الخبر باللغة الأخرى')} className={cn(intelligencePanel, 'flex flex-col gap-2')}>
          <h3 className={intelligenceHeading}>{t('قد يكون نفس الخبر باللغة الأخرى')}</h3>
          <p className="text-xs text-slate-500">{t('نفس الشركات ونوع الحدث خلال 24 ساعة. يُعرض للمقارنة فقط، ولا يُدمج ولا يُحسب مرة واحدة.')}</p>
          <ul className="flex flex-col gap-1.5 text-xs">
            {data.related.map((r) => (
              <li key={r.key} className="flex flex-wrap items-center gap-2">
                <Link to={newsItemPath(r.key)} className={linkClass} dir="auto">{r.headline ?? t('فتح الخبر المرتبط')}</Link>
                <span className="text-slate-500">{`${r.publisher ?? ''} ${r.publishedAt ? formatTimestamp(r.publishedAt) : ''}`}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {data.sameStory.length > 0 && (
        <section aria-label={t('تقارير أخرى عن نفس الخبر')} className={cn(intelligencePanel, 'flex flex-col gap-2')}>
          <h3 className={intelligenceHeading}>{t('تقارير أخرى عن نفس الخبر')}</h3>
          <ul className="flex flex-col gap-1.5 text-xs">
            {data.sameStory.map((s) => (
              <li key={s.key} className="flex flex-wrap items-center gap-2">
                <Badge tone={reliabilityTone(s.reliability)}>{reliabilityText(s.reliability)}</Badge>
                <span>{s.publisher ?? t('غير معروف')}</span>
                <span className="text-slate-500">{s.publishedAt ? formatTimestamp(s.publishedAt) : ''}</span>
                {s.url && <OriginalLink url={s.url} />}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- news beside the other Intelligence pages

/**
 * The latest verified stories about some of your stocks (by asset, or every
 * stock of an investment portfolio), linking to the news page. Context only:
 * a story whose link check failed never appears, and news is not an input to
 * the indicators, scanner signals or the risk score.
 */
export function RelatedNewsPanel({ assetIds, portfolioId, note }: { assetIds?: readonly number[]; portfolioId?: number; note?: string }) {
  const q = useMarketIntel();
  if (!q.data) return null;
  const has = (i: IntelItem) => i.stocks.some((s) => (assetIds ? assetIds.includes(s.assetId) : s.portfolioId === portfolioId));
  const list = q.data.items
    .filter((i) => i.kind === 'article' && usableArticle(i) && (!i.article || i.article.checkedAt) && has(i))
    .sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
    .slice(0, 5);
  return (
    <section aria-label={t('أخبار متحقق منها')} className={cn(intelligencePanel, 'flex flex-col gap-2')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={intelligenceHeading}>{t('أخبار متحقق منها')}</h2>
        <Link to={INTELLIGENCE_NEWS_PATH} className={linkClass}>{t('كل الأخبار')}</Link>
      </div>
      {list.length ? (
        <ul className="flex flex-col divide-y divide-slate-100 dark:divide-slate-800">
          {list.map((i) => (
            <li key={i.key} className="flex flex-col gap-0.5 py-2">
              <Link to={newsItemPath(i.key)} className="text-sm font-semibold text-slate-900 hover:underline dark:text-white" dir="auto">{itemTitle(i)}</Link>
              <span className="text-xs text-slate-500">{`${i.publisher ?? ''} · ${i.publishedAt ? formatTimestamp(i.publishedAt) : ''}`}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-slate-500">{t('لا توجد أخبار متحقق منها عن هذه الأسهم بعد.')}</p>
      )}
      <p className="text-xs leading-5 text-slate-500">{note ?? t('للسياق فقط: الأخبار لا تدخل في حساب المؤشرات.')}</p>
    </section>
  );
}

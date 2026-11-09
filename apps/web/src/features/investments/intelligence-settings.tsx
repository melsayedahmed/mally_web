/**
 * Intelligence Settings, read-only: the settings and fixed rules the
 * Investment Intelligence pages already rely on, each with where it is changed.
 * Nothing is stored or edited here, and opening it earns nothing.
 * Sources: the Command Center response (market data, each investment
 * portfolio's concentration limits and alert counts), notification preferences,
 * the AI assistant's status, and the rules in @pfm/shared.
 */
import {
  type AiStatus,
  type CommandCenter,
  INDICATOR_SETTINGS,
  LIVE_QUOTE_MAX_MINUTES,
  MANUAL_PRICE_STALE_DAYS,
  MAX_MEDIAN_GAP_DAYS,
  type NotificationPreferences,
  PRICE_AGING_AFTER_DAYS,
  PROVIDER_QUOTE_STALE_DAYS,
  QUOTE_DATA_TYPE_LABELS,
  t,
} from '@pfm/shared';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Badge } from '../../components/ui/Card';
import { cn } from '../../lib/cn';
import { formatTimestamp } from '../../lib/format';
import { intelligenceHeading, intelligencePanel } from './intelligence';
import { orDash } from '../../lib/display';

/** A source that may still be loading or have failed: each section says so on its own instead of guessing. */
export type Loadable<T> = { state: 'ready'; data: T } | { state: 'loading' } | { state: 'error' };

const linkClass = 'inline-flex min-h-6 items-center text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300';

function Section({ title, children, where }: { title: string; children: ReactNode; where: ReactNode }) {
  return (
    <section aria-label={title} className={cn(intelligencePanel, 'flex flex-col gap-3')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={intelligenceHeading}>{title}</h2>
        <Badge tone="neutral">{t('للعرض فقط')}</Badge>
      </div>
      <dl className="flex flex-col divide-y divide-slate-100 dark:divide-slate-800">{children}</dl>
      <p className="text-xs text-slate-500">{where}</p>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 py-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
      <dt className="text-sm text-slate-600 dark:text-slate-300">{label}</dt>
      <dd className="text-sm font-semibold text-slate-900 sm:text-end dark:text-white">{orDash(children)}</dd>
    </div>
  );
}

const pending = (s: Loadable<unknown>) => (s.state === 'loading' ? t('جارٍ التحميل…') : t('تعذرت القراءة'));

export function IntelligenceSettingsView({ center, notifications, ai }: { center: CommandCenter; notifications: Loadable<NotificationPreferences>; ai: Loadable<AiStatus> }) {
  const m = center.market;
  const ind = INDICATOR_SETTINGS;
  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm leading-6 text-slate-600 dark:text-slate-300">{t('هذه الصفحة للعرض فقط: تجمع الإعدادات الموجودة التي تعتمد عليها صفحات ذكاء الاستثمار، ومكان تغيير كل منها. لا يُحفظ هنا أي شيء.')}</p>

      <Section title={t('مصدر الأسعار وحداثتها')} where={t('مزود الأسعار يُفعَّل على الخادم بعد التحقق من ترخيصه، وقواعد الحداثة ثابتة في التطبيق.')}>
        <Row label={t('مصدر الأسعار')}>
          {m.state === 'active' ? `${m.providerName ?? m.provider ?? ''}${m.dataType ? ` · ${QUOTE_DATA_TYPE_LABELS[m.dataType]}` : ''}` : t('يدوي: لا يوجد مزود أسعار مفعّل')}
        </Row>
        {m.state === 'active' && m.lastRun && <Row label={t('آخر تحديث من المزود')}>{formatTimestamp(m.lastRun.finishedAt)}</Row>}
        <Row label={t('متى يظهر السعر «لحظيًا»')}>{t('سعر لحظي من مزود مرخص وصل خلال {0} دقيقة فقط', [LIVE_QUOTE_MAX_MINUTES])}</Row>
        <Row label={t('متى يبدأ السعر في التقادم')}>{t('اليدوي بعد {0} أيام · المزود بعد {1} يوم', [PRICE_AGING_AFTER_DAYS.manual, PRICE_AGING_AFTER_DAYS.provider])}</Row>
        <Row label={t('متى يصبح السعر «قديمًا»')}>{t('اليدوي بعد {0} يومًا · المزود بعد {1} أيام', [MANUAL_PRICE_STALE_DAYS, PROVIDER_QUOTE_STALE_DAYS])}</Row>
      </Section>

      <Section title={t('المؤشرات الفنية')} where={t('قيم ثابتة في التطبيق؛ تعديلها مخطط لاحقًا.')}>
        <Row label={t('القوة النسبية RSI')}>{t('الفترة {0} · مرتفع من {1} · منخفض حتى {2}', [ind.rsi.period, ind.rsi.high, ind.rsi.low])}</Row>
        <Row label="MACD">{`${ind.macd.fast} / ${ind.macd.slow} / ${ind.macd.signal}`}</Row>
        <Row label={t('المتوسطان البسيطان')}>{t('{0} و{1} سعرًا', [ind.sma.short, ind.sma.long])}</Row>
        <Row label="MFI">{t('الفترة {0}', [ind.mfi.period])}</Row>
        <Row label={t('طفرة الحجم')}>{t('حجم اليوم {0} أضعاف متوسط {1} يومًا أو أكثر', [ind.volumeSpike.ratio, ind.volumeSpike.period])}</Row>
        <Row label={t('الدعم والمقاومة')}>{t('يلزم {0} سعرًا · تُجمع المستويات ضمن {1}%', [ind.levels.needed, ind.levels.tolerancePercent])}</Row>
        <Row label={t('تباعد الأسعار')}>{t('وسيط الفجوة بين الأسعار {0} أيام أو أقل، وإلا لا يُحسب مؤشر يومي', [MAX_MEDIAN_GAP_DAYS])}</Row>
      </Section>

      <Section title={t('حدود التركّز لكل محفظة استثمارية')} where={t('تُغيَّر من صفحة كل محفظة استثمارية، في قسم التوزيع والتركّز.')}>
        {center.portfolios.length === 0 ? (
          <Row label={t('لا توجد محافظ استثمارية بعد')}>—</Row>
        ) : (
          center.portfolios.map((p) => (
            <Row key={p.portfolioId} label={p.name}>
              <span className="flex flex-col gap-0.5 sm:items-end">
                <span>{t('السهم: تنبيه {0}% · مرتفع {1}% · القطاع: تنبيه {2}%', [p.limits.stockWarning, p.limits.stockHigh, p.limits.sectorWarning])}</span>
                <Link to={`/investments/${p.portfolioId}`} className={linkClass}>{t('فتح صفحة المحفظة الاستثمارية')}</Link>
              </span>
            </Row>
          ))
        )}
      </Section>

      <Section title={t('التنبيهات والإشعارات')} where={t('تنبيهات الأسعار تُفحص عند تسجيل سعر جديد وبعد تحديث المزود اليومي. ليست لحظية، ولا تنفذ أي أمر بيع أو شراء.')}>
        <Row label={t('الإشعارات المالية داخل التطبيق')}>
          <span className="flex flex-col gap-0.5 sm:items-end">
            <span>{notifications.state === 'ready' ? (notifications.data.inAppFinancial ? t('مفعّلة') : t('متوقفة: لن تصلك تنبيهات الأسعار')) : pending(notifications)}</span>
            <Link to="/settings/notifications" className={linkClass}>{t('إعدادات الإشعارات')}</Link>
          </span>
        </Row>
        {center.portfolios.map((p) => (
          <Row key={p.portfolioId} label={t('تنبيهات أسعار: {0}', [p.name])}>{t('{0} قيد الانتظار · {1} تحقق', [p.alerts.pending, p.alerts.triggered])}</Row>
        ))}
      </Section>

      <Section title={t('الذكاء الاصطناعي')} where={t('مساعد الاستثمار الذكي لم يُبنَ بعد. هذه حالة المساعد الذكي الحالي.')}>
        <Row label={t('المساعد الذكي')}>
          <span className="flex flex-col gap-0.5 sm:items-end">
            <span>
              {ai.state === 'ready'
                ? !ai.data.available
                  ? t('غير متاح على هذا الخادم')
                  : ai.data.consented
                    ? t('متاح، ووافقت على استخدامه')
                    : t('متاح، ولم توافق على استخدامه بعد')
                : pending(ai)}
            </span>
            <Link to="/ai-assistant" className={linkClass}>{t('فتح المساعد الذكي')}</Link>
          </span>
        </Row>
      </Section>

      <Section title={t('نقاط الخبرة')} where={t('تُمنح النقاط لأفعال مقصودة محددة فقط، مع منع التكرار وحد يومي.')}>
        <Row label={t('صفحات ذكاء الاستثمار')}>{t('فتحها وعرض الأسهم وتحديث الأسعار والتحليل الآلي لا تمنح نقاطًا')}</Row>
      </Section>
    </div>
  );
}

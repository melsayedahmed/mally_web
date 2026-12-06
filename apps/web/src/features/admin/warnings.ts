import { formatCount } from '@pfm/shared';
import type { AdminWarning } from '@pfm/shared';
import { formatTimestamp } from '../../lib/format';
import { t } from '@pfm/shared';

/** Steps of the daily scheduled job, as recorded in each run. */
export const JOB_STEPS: Record<string, string> = {
  snapshot: t('لقطة الأموال اليومية'),
  reminders: t('التذكيرات'),
  cardReminders: t('تذكيرات البطاقات'),
  leagues: t('الدوريات'),
  market: t('أسعار البورصة'),
  alerts: t('تنبيهات الأسعار'),
  concentration: t('تنبيهات التركّز'),
  recurring: t('المعاملات المتكررة'),
  push: t('إشعارات الأجهزة'),
  appPush: t('إشعارات تطبيق الموبايل'),
  email: t('رسائل البريد'),
};

const n = (v: number) => formatCount(v);

/** Wording and destination of a warning the API reported (the rule itself is adminWarnings in @pfm/shared). */
export function warningText(w: AdminWarning): { title: string; detail: string; to: string } {
  switch (w.code) {
    case 'migrations_pending':
      return { title: t('{0} ترحيل لقاعدة البيانات لم يُطبَّق', [n(w.ids.length)]), detail: w.ids.join(t('، ')), to: '/admin/system' };
    case 'daily_not_scheduled':
      return {
        title: t('المهمة اليومية غير مجدولة'),
        detail: t('CRON_SECRET غير مُعدّ على الخادم: لا تُنشأ المعاملات المتكررة ولا التذكيرات ولا تُحدَّث الأسعار تلقائياً.'),
        to: '/admin/system',
      };
    case 'daily_stalled':
      return { title: t('آخر تشغيل للمهمة اليومية لم يكتمل'), detail: t('بدأ {0} ولم يُسجِّل نهايته. راجع سجلات الخادم.', [formatTimestamp(w.startedAt)]), to: '/admin/system' };
    case 'daily_failed':
      return { title: t('توقف آخر تشغيل للمهمة اليومية'), detail: t('تشغيل {0}. راجع سجلات الخادم.', [formatTimestamp(w.at)]), to: '/admin/system' };
    case 'daily_partial':
      return {
        title: t('اكتمل آخر تشغيل للمهمة اليومية مع أخطاء'),
        detail: t('فشل: {0} (تشغيل {1}).', [w.steps.map((s) => JOB_STEPS[s] ?? s).join(t('، ')) || '—', formatTimestamp(w.at)]),
        to: '/admin/system',
      };
    case 'daily_overdue':
      return {
        title: t('لم تعمل المهمة اليومية خلال آخر 26 ساعة'),
        detail: w.lastRunAt ? t('آخر تشغيل {0}. تحقق من الجدولة.', [formatTimestamp(w.lastRunAt)]) : t('لم يُسجَّل أي تشغيل بعد. تحقق من الجدولة.'),
        to: '/admin/system',
      };
    case 'email_not_configured':
      return { title: t('البريد الإلكتروني غير مُعدّ'), detail: t('روابط استعادة كلمة المرور ورسائل الإشعارات لا تُرسل.'), to: '/admin/system' };
    case 'email_failed':
      return { title: t('{0} رسالة بريد فشل إرسالها خلال 7 أيام', [n(w.count)]), detail: t('راجع إعداد خدمة البريد وسجلات الخادم.'), to: '/admin/system' };
    case 'market_sync_failed':
      return { title: t('{0} مزامنة أسعار بورصة فشلت خلال 24 ساعة', [n(w.count)]), detail: t('آخر أسعار صحيحة تبقى مستخدمة. التفاصيل في سجل المزامنة.'), to: '/admin/market' };
  }
}

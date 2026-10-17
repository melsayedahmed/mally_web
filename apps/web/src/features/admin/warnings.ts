import type { AdminWarning } from '@pfm/shared';
import { formatTimestamp } from '../../lib/format';

/** Steps of the daily scheduled job, as recorded in each run. */
export const JOB_STEPS: Record<string, string> = {
  snapshot: 'لقطة الأموال اليومية',
  reminders: 'التذكيرات',
  cardReminders: 'تذكيرات البطاقات',
  leagues: 'الدوريات',
  market: 'أسعار البورصة',
  alerts: 'تنبيهات الأسعار',
  concentration: 'تنبيهات التركّز',
  recurring: 'المعاملات المتكررة',
  push: 'إشعارات الأجهزة',
  email: 'رسائل البريد',
};

const n = (v: number) => new Intl.NumberFormat('ar-EG-u-nu-latn').format(v);

/** Wording and destination of a warning the API reported (the rule itself is adminWarnings in @pfm/shared). */
export function warningText(w: AdminWarning): { title: string; detail: string; to: string } {
  switch (w.code) {
    case 'migrations_pending':
      return { title: `${n(w.ids.length)} ترحيل لقاعدة البيانات لم يُطبَّق`, detail: w.ids.join('، '), to: '/admin/system' };
    case 'daily_not_scheduled':
      return {
        title: 'المهمة اليومية غير مجدولة',
        detail: 'CRON_SECRET غير مُعدّ على الخادم: لا تُنشأ المعاملات المتكررة ولا التذكيرات ولا تُحدَّث الأسعار تلقائياً.',
        to: '/admin/system',
      };
    case 'daily_stalled':
      return { title: 'آخر تشغيل للمهمة اليومية لم يكتمل', detail: `بدأ ${formatTimestamp(w.startedAt)} ولم يُسجِّل نهايته. راجع سجلات الخادم.`, to: '/admin/system' };
    case 'daily_failed':
      return { title: 'توقف آخر تشغيل للمهمة اليومية', detail: `تشغيل ${formatTimestamp(w.at)}. راجع سجلات الخادم.`, to: '/admin/system' };
    case 'daily_partial':
      return {
        title: 'اكتمل آخر تشغيل للمهمة اليومية مع أخطاء',
        detail: `فشل: ${w.steps.map((s) => JOB_STEPS[s] ?? s).join('، ') || '—'} (تشغيل ${formatTimestamp(w.at)}).`,
        to: '/admin/system',
      };
    case 'daily_overdue':
      return {
        title: 'لم تعمل المهمة اليومية خلال آخر 26 ساعة',
        detail: w.lastRunAt ? `آخر تشغيل ${formatTimestamp(w.lastRunAt)}. تحقق من الجدولة.` : 'لم يُسجَّل أي تشغيل بعد. تحقق من الجدولة.',
        to: '/admin/system',
      };
    case 'email_not_configured':
      return { title: 'البريد الإلكتروني غير مُعدّ', detail: 'روابط استعادة كلمة المرور ورسائل الإشعارات لا تُرسل.', to: '/admin/system' };
    case 'email_failed':
      return { title: `${n(w.count)} رسالة بريد فشل إرسالها خلال 7 أيام`, detail: 'راجع إعداد خدمة البريد وسجلات الخادم.', to: '/admin/system' };
    case 'market_sync_failed':
      return { title: `${n(w.count)} مزامنة أسعار بورصة فشلت خلال 24 ساعة`, detail: 'آخر أسعار صحيحة تبقى مستخدمة. التفاصيل في سجل المزامنة.', to: '/admin/market' };
  }
}

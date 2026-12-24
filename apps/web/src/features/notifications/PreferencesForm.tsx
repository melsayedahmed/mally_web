/**
 * Notification preferences. Security notices are always on (shown, not
 * switchable). Email and push choices are stored for later but labelled
 * honestly when those channels aren't connected on this server.
 */
import type { NotificationPreferences } from '@pfm/shared';
import { Bell, Lock, Mail, Smartphone } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { t } from '@pfm/shared';

export type Prefs = Omit<NotificationPreferences, 'channels'>;

export const DEFAULT_PREFS: Prefs = {
  inAppCertificates: true,
  inAppFinancial: true,
  inAppGeneral: true,
  inAppProgress: true,
  inAppBudget: true,
  inAppExpenseReminder: true,
  emailSecurity: true,
  emailCertificates: false,
  emailSummaries: false,
  pushEnabled: false,
};

export function Toggle({ checked, onChange, disabled, label }: { checked: boolean; onChange?: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange?.(!checked)}
      className={cn(
        'relative h-6 w-11 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-500/20 disabled:cursor-not-allowed',
        checked ? 'bg-brand-500' : 'bg-slate-300 dark:bg-slate-700',
        disabled && 'opacity-60',
      )}
    >
      <span className={cn('absolute top-0.5 size-5 rounded-full bg-white shadow transition-all', checked ? 'start-[22px]' : 'start-0.5')} aria-hidden />
    </button>
  );
}

function Row({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{title}</p>
        {hint && <p className="mt-0.5 text-xs leading-5 text-slate-500">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

function Group({ icon: Icon, title, note, children }: { icon: typeof Bell; title: string; note?: string; children: ReactNode }) {
  return (
    <section>
      <div className="flex items-center gap-2">
        <Icon className="size-4 text-slate-400" aria-hidden />
        <h3 className="text-[13px] font-bold text-slate-500 dark:text-slate-400">{title}</h3>
      </div>
      {note && <p className="mt-1 text-xs leading-5 text-amber-700 dark:text-amber-400">{note}</p>}
      <div className="divide-y divide-slate-100 dark:divide-slate-800/80">{children}</div>
    </section>
  );
}

export function PreferencesForm({
  value,
  onChange,
  emailAvailable = false,
  pushAvailable = false,
}: {
  value: Prefs;
  onChange: (p: Prefs) => void;
  emailAvailable?: boolean;
  pushAvailable?: boolean;
}) {
  const set = (k: keyof Prefs) => (v: boolean) => onChange({ ...value, [k]: v });
  return (
    <div className="flex flex-col gap-6">
      <Group icon={Bell} title={t('داخل التطبيق')}>
        <Row title={t('تذكيرات الشهادات')} hint={t('قبل الاستحقاق بـ 30 و7 أيام وقبله بيوم، ومواعيد صرف العوائد أياً كانت دوريتها.')}>
          <Toggle label={t('تذكيرات الشهادات')} checked={value.inAppCertificates} onChange={set('inAppCertificates')} />
        </Row>
        <Row title={t('تنبيهات الميزانية')} hint={t('عند استهلاك 25% و50% و75% و100% من ميزانية الشهر — مرة واحدة لكل ميزانية في الشهر.')}>
          <Toggle label={t('تنبيهات الميزانية')} checked={value.inAppBudget} onChange={set('inAppBudget')} />
        </Row>
        <Row title={t('تذكير المصروفات اليومي')} hint={t('كل مساء لم تسجّل في يومه أي مصروف: تذكير واحد بآخر مرة سجّلت فيها.')}>
          <Toggle label={t('تذكير المصروفات اليومي')} checked={value.inAppExpenseReminder} onChange={set('inAppExpenseReminder')} />
        </Row>
        <Row title={t('التذكيرات المالية')} hint={t('مواعيد السداد والأقساط وملخص الشهر.')}>
          <Toggle label={t('التذكيرات المالية')} checked={value.inAppFinancial} onChange={set('inAppFinancial')} />
        </Row>
        <Row title={t('إشعارات عامة')} hint={t('الإعلانات وتحديثات المنتج (إشعارات الصيانة تصل دائماً).')}>
          <Toggle label={t('إشعارات عامة')} checked={value.inAppGeneral} onChange={set('inAppGeneral')} />
        </Row>
        <Row title={t('رحلتي المالية')} hint={t('المستويات الجديدة والإنجازات والتحديات والسلاسل والدوريات (لا إشعار لكل نقطة).')}>
          <Toggle label={t('رحلتي المالية')} checked={value.inAppProgress} onChange={set('inAppProgress')} />
        </Row>
      </Group>
      <Group icon={Lock} title={t('الأمان')}>
        <Row title={t('تنبيهات الأمان')} hint={t('تسجيل دخول جديد، تغيير كلمة المرور أو رقم الموبايل. تبقى مفعّلة دائماً لحماية حسابك.')}>
          <Toggle label={t('تنبيهات الأمان')} checked disabled />
        </Row>
      </Group>
      <Group icon={Mail} title={t('البريد الإلكتروني')} note={emailAvailable ? undefined : t('إرسال الإشعارات بالبريد غير مفعّل بعد على المنصة — نحفظ اختيارك ليُطبَّق عند تفعيله.')}>
        <Row title={t('تنبيهات الأمان بالبريد')}>
          <Toggle label={t('تنبيهات الأمان بالبريد')} checked={value.emailSecurity} onChange={set('emailSecurity')} />
        </Row>
        <Row title={t('تذكيرات الشهادات بالبريد')}>
          <Toggle label={t('تذكيرات الشهادات بالبريد')} checked={value.emailCertificates} onChange={set('emailCertificates')} />
        </Row>
        <Row title={t('الملخصات المالية بالبريد')}>
          <Toggle label={t('الملخصات المالية بالبريد')} checked={value.emailSummaries} onChange={set('emailSummaries')} />
        </Row>
      </Group>
      <Group icon={Smartphone} title={t('إشعارات الجهاز (Push)')} note={
          pushAvailable
            ? t('مفتاح عام لكل أجهزتك. فعّل الإشعارات على كل جهاز من بطاقة «هذا الجهاز» في إعدادات الإشعارات.')
            : t('إشعارات الجهاز غير مفعّلة على الخادم حالياً — نحفظ اختيارك ليُطبَّق عند تفعيلها.')
        }>
        <Row title={t('السماح بإشعارات الجهاز')}>
          <Toggle label={t('السماح بإشعارات الجهاز')} checked={value.pushEnabled} onChange={set('pushEnabled')} />
        </Row>
      </Group>
    </div>
  );
}

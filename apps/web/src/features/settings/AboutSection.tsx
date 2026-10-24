/**
 * Settings → عن المنصة: a short, static attribution to the platform's creator.
 * Public professional information only (from the creator's portfolio); nothing
 * here reads account, financial or server data.
 */
import { ArrowUpLeft, Github, Info, Linkedin, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router';
import { useState } from 'react';
import creatorPhoto from '../../assets/creator.webp';
import { buttonClass } from '../../components/ui/Button';
import { Card, CardHeader } from '../../components/ui/Card';
import { cn } from '../../lib/cn';
import { t } from '@pfm/shared';

export const CREATOR = {
  name: t('مهاب محمد'),
  nameEn: 'Mohab Mohammed',
  role: t('مدير المشاريع والمنتجات'),
  roleEn: 'Project & Product Manager',
  subtitle: t('مطوّر واجهات أمامية ومدرّب Frontend'),
  portfolio: 'https://mohab-mohamed.vercel.app',
  links: [
    { label: 'LinkedIn', href: 'https://www.linkedin.com/in/mohab-mohammed-pm/', icon: Linkedin },
    { label: 'GitHub', href: 'https://github.com/melsayedahmed', icon: Github },
  ],
  // As listed on the portfolio.
  stats: [
    { value: '5+', label: t('سنوات خبرة') },
    { value: '50+', label: t('مشروع مكتمل') },
    { value: '200+', label: t('طالب تم تدريبه') },
    { value: '10+', label: t('شهادات معتمدة') },
  ],
};

/** External links open in a new tab without giving the opened page access to this one. */
const external = { target: '_blank', rel: 'noopener noreferrer' } as const;

function Avatar() {
  const [failed, setFailed] = useState(false);
  const frame = 'size-20 shrink-0 rounded-full ring-4 ring-white shadow-raised dark:ring-slate-900 sm:size-24';
  if (failed) {
    return (
      <span
        className={cn(frame, 'grid place-items-center bg-brand-50 text-2xl font-extrabold text-brand-700 dark:bg-brand-500/10 dark:text-brand-300')}
        aria-hidden
      >
        {t('م')}
      </span>
    );
  }
  // The portfolio photo is a round portrait on a white square: zoom so only the portrait fills the circle.
  return (
    <span className={cn(frame, 'block overflow-hidden bg-slate-100 dark:bg-slate-800')}>
      <img
        src={creatorPhoto}
        alt={t('صورة {0}', [CREATOR.name])}
        width={96}
        height={96}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className="size-full scale-[1.18] object-cover"
      />
    </span>
  );
}

export function AboutSection() {
  return (
    <div className="flex flex-col gap-4">
      <Card className="overflow-hidden">
        <CardHeader title={t('عن المطوّر')} subtitle={t('من صمّم «مالي» وطوّره')} icon={<Info className="size-4" aria-hidden />} />

        <div className="relative p-5 sm:p-6">
          <div className="pointer-events-none absolute -end-20 -top-24 size-56 rounded-full bg-brand-500/10 blur-3xl" aria-hidden />

          <div className="relative flex flex-col gap-5 sm:flex-row sm:items-start">
            <Avatar />
            <div className="min-w-0 flex-1">
              <h3 className="text-xl font-extrabold text-slate-900 dark:text-white">{CREATOR.name}</h3>
              <p className="mt-0.5 text-sm font-semibold text-brand-700 dark:text-brand-300">{CREATOR.role}</p>
              <p className="text-sm text-slate-500">{CREATOR.subtitle}</p>
              <p lang="en" dir="ltr" className="mt-1 text-end text-xs tracking-wide text-slate-400 dark:text-slate-500">
                {CREATOR.nameEn} · {CREATOR.roleEn}
              </p>

              <div className="mt-4 flex max-w-2xl flex-col gap-2 text-sm leading-7 text-slate-600 dark:text-slate-300">
                <p>
                  {t('مدير مشاريع ومطوّر واجهات أمامية ومدرّب Frontend، أركّز على بناء منتجات رقمية عالية الجودة وقابلة للتوسع، وأساعد الفرق على تحويل الأفكار إلى برمجيات حقيقية.')}
                </p>
                <p>{t('أقود المشاريع من التخطيط والتنفيذ حتى التسليم، وأجمع بين المعرفة التقنية والتفكير في المنتج والقيادة، مع اهتمام واضح بتجربة المستخدم.')}</p>
              </div>
            </div>
          </div>

          <dl className="relative mt-6 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-slate-200/80 bg-slate-200/80 sm:grid-cols-4 dark:border-slate-800 dark:bg-slate-800">
            {CREATOR.stats.map((s) => (
              <div key={s.label} className="flex flex-col-reverse items-center gap-0.5 bg-white px-3 py-3.5 text-center dark:bg-slate-900">
                <dt className="text-xs text-slate-500">{s.label}</dt>
                <dd dir="ltr" className="num text-lg font-extrabold text-slate-900 dark:text-white">
                  {s.value}
                </dd>
              </div>
            ))}
          </dl>

          <div className="relative mt-6 flex flex-col gap-4 border-t border-slate-100 pt-5 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800/80">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {t('صُمّمت هذه المنصة وطُوّرت بواسطة')}{' '}<span className="font-bold text-slate-900 dark:text-white">{CREATOR.name}</span>.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {CREATOR.links.map(({ label, href, icon: Icon }) => (
                <a key={label} href={href} {...external} aria-label={t('{0} (يفتح في نافذة جديدة)', [label])} title={label} className={buttonClass('secondary', 'icon')}>
                  <Icon className="size-4" aria-hidden />
                </a>
              ))}
              <a href={CREATOR.portfolio} {...external} className={buttonClass('primary')}>
                {t('زيارة معرض أعمالي')}
                <ArrowUpLeft className="size-4" aria-hidden />
                <span className="sr-only">{t('(يفتح في نافذة جديدة)')}</span>
              </a>
            </div>
          </div>
        </div>
      </Card>
      <Card>
        <CardHeader title={t('الخصوصية')} subtitle={t('ما نجمعه من بيانات، ومع من نشاركه، وكيف تتحكم فيه')} icon={<ShieldCheck className="size-4" aria-hidden />} />
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 text-sm text-slate-600 dark:text-slate-300">
          <p>{t('يمكنك تصدير بياناتك أو حذف حسابك نهائياً في أي وقت من الإعدادات.')}</p>
          <Link to="/privacy" className={buttonClass('secondary')}>
            {t('اقرأ سياسة الخصوصية')}
          </Link>
        </div>
      </Card>
    </div>
  );
}

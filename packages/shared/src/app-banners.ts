/**
 * App banners: the ticket-shaped card on the Android/iOS app's home, above «أحدث العمليات» (never on the web).
 * The administrator writes them on the web (/admin/app-banners): the words, the colours, the days it shows, on or
 * off, where its button goes. Only one shows at a time (the highest priority, then the newest); a user who closes
 * one doesn't see it again until the administrator changes it.
 *
 * A «ملخص السنة» banner (action = 'year_review') opens the year's story; until the account has recorded
 * `minTransactions` incomes and expenses in that year it shows the locked words instead, with {0} = how many are left.
 */
import { z } from 'zod';
import { t } from './i18n';

export const APP_BANNER_ACTIONS = ['none', 'year_review', 'route', 'url'] as const;
export type AppBannerAction = (typeof APP_BANNER_ACTIONS)[number];

export interface AppBanner {
  id: number;
  title: string;
  body: string | null;
  ctaLabel: string | null;
  /** The ticket's side text (e.g. «2026»). */
  sideLabel: string | null;
  backgroundColor: string;
  textColor: string;
  accentColor: string;
  action: AppBannerAction;
  /** An app path (/budget) for 'route', an https link for 'url'. */
  actionTarget: string | null;
  /** 'year_review' only: the year, and how many records open it. */
  year: number | null;
  minTransactions: number | null;
  /** 'year_review' only: the words while it is locked ({0} = records left). */
  lockedBody: string | null;
  lockedCtaLabel: string | null;
  startsOn: string;
  endsOn: string;
  priority: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

/** What the app gets: the banner to show now (or none), and for a year review how far the account is. */
export interface CurrentAppBanner {
  banner: AppBanner;
  /** A stable key of the banner's content: a closed banner shows again once this changes. */
  version: string;
  yearReview: { year: number; transactions: number; required: number; ready: boolean } | null;
}

const color = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, t('اختار لون صحيح'))
  .transform((s) => s.toLowerCase());
const text = (max: number, msg: string) => z.string().trim().max(max, msg);
const optionalText = (max: number, msg: string) =>
  z
    .string()
    .trim()
    .max(max, msg)
    .nullish()
    .transform((s) => (s ? s : null));
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, t('اختار تاريخ'));

const fields = {
  title: text(80, t('العنوان طويل')).min(1, t('اكتب العنوان')),
  body: optionalText(200, t('الوصف طويل')),
  ctaLabel: optionalText(30, t('نص الزرار طويل')),
  sideLabel: optionalText(12, t('النص الجانبي طويل (12 حرف بالكتير)')),
  backgroundColor: color,
  textColor: color,
  accentColor: color,
  action: z.enum(APP_BANNER_ACTIONS),
  actionTarget: optionalText(300, t('الرابط طويل')),
  year: z.number().int().min(2020).max(2100).nullish().transform((v) => v ?? null),
  minTransactions: z.number().int().min(0).max(10000).nullish().transform((v) => v ?? null),
  lockedBody: optionalText(200, t('الوصف طويل')),
  lockedCtaLabel: optionalText(30, t('نص الزرار طويل')),
  startsOn: day,
  endsOn: day,
  priority: z.number().int().min(0).max(1000),
  active: z.boolean(),
};

type Fields = { [K in keyof typeof fields]?: z.output<(typeof fields)[K]> };

/** The rules between fields (a create checks them all; an update checks them on the banner as it will be). */
export function appBannerProblems(b: Fields): Record<string, string> {
  const out: Record<string, string> = {};
  if (b.startsOn && b.endsOn && b.endsOn < b.startsOn) out.endsOn = t('تاريخ النهاية قبل البداية');
  if (b.action === 'route' && !(b.actionTarget && /^\/[a-z0-9\-/]*$/i.test(b.actionTarget))) out.actionTarget = t('اكتب مسار صفحة في الأبلكيشن يبدأ بـ / (مثلاً /budget)');
  if (b.action === 'url' && !(b.actionTarget && /^https:\/\/[^\s]+$/i.test(b.actionTarget))) out.actionTarget = t('اكتب رابط يبدأ بـ https://');
  if (b.action === 'year_review' && !b.year) out.year = t('اختار السنة');
  return out;
}

export const appBannerCreateSchema = z
  .object({
    ...fields,
    body: fields.body.default(null),
    ctaLabel: fields.ctaLabel.default(null),
    sideLabel: fields.sideLabel.default(null),
    backgroundColor: fields.backgroundColor.default('#dcf05a'),
    textColor: fields.textColor.default('#111111'),
    accentColor: fields.accentColor.default('#6b8a00'),
    action: fields.action.default('none'),
    actionTarget: fields.actionTarget.default(null),
    year: fields.year.default(null),
    minTransactions: fields.minTransactions.default(null),
    lockedBody: fields.lockedBody.default(null),
    lockedCtaLabel: fields.lockedCtaLabel.default(null),
    priority: fields.priority.default(100),
    active: fields.active.default(true),
  })
  .strict()
  .superRefine((b, ctx) => {
    for (const [path, message] of Object.entries(appBannerProblems(b))) ctx.addIssue({ code: 'custom', path: [path], message });
  });
export type AppBannerCreateInput = z.input<typeof appBannerCreateSchema>;

export const appBannerUpdateSchema = z.object(fields).partial().strict();
export type AppBannerUpdateInput = z.input<typeof appBannerUpdateSchema>;

/** The locked words with the records left in place of {0}. */
export const fillRemaining = (s: string, remaining: number) => s.replace(/\{0\}/g, String(remaining));

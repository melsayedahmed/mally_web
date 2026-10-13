/**
 * Account validation (registration, sign-in, password reset/change, profile).
 * Shared by the API (authoritative) and the web forms (instant feedback).
 */
import { z } from 'zod';

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export const AUTH_MSG = {
  email: 'أدخل بريداً إلكترونياً صحيحاً',
  phone: 'أدخل رقم موبايل صحيحاً، مثل 01012345678 أو ‎+201012345678',
  passwordShort: `كلمة المرور يجب ألا تقل عن ${PASSWORD_MIN_LENGTH} أحرف`,
  passwordLong: `كلمة المرور يجب ألا تزيد عن ${PASSWORD_MAX_LENGTH} حرفاً`,
  passwordWeak: 'كلمة المرور يجب أن تحتوي على حرف واحد ورقم واحد على الأقل',
  passwordMismatch: 'كلمتا المرور غير متطابقتين',
  required: 'هذا الحقل مطلوب',
  samePassword: 'كلمة المرور الجديدة يجب أن تختلف عن الحالية',
} as const;

/** Lower-cased, trimmed email. */
export const emailField = z
  .string({ error: AUTH_MSG.required })
  .trim()
  .toLowerCase()
  .min(1, AUTH_MSG.required)
  .max(254, AUTH_MSG.email)
  .pipe(z.email({ error: AUTH_MSG.email }));

/**
 * Mobile number in E.164 form ("+201012345678"). Accepts Egyptian local
 * numbers (01XXXXXXXXX), "00" or "+" international prefixes, and ignores
 * spaces, dashes and brackets — so one phone can't register twice in two spellings.
 */
export function normalizePhone(input: string): string | null {
  const digits = input.replace(/[\s\-().‎‏]/g, '');
  let e164: string;
  if (/^01[0125][0-9]{8}$/.test(digits)) e164 = `+20${digits.slice(1)}`;
  else if (/^00[1-9][0-9]{7,14}$/.test(digits)) e164 = `+${digits.slice(2)}`;
  else if (/^\+[1-9][0-9]{7,14}$/.test(digits)) e164 = digits;
  else return null;
  // Egyptian mobiles have exactly 10 digits after +20 and start with 10/11/12/15.
  if (e164.startsWith('+20') && !/^\+201[0125][0-9]{8}$/.test(e164)) return null;
  return e164;
}

export const phoneField = z
  .string({ error: AUTH_MSG.required })
  .trim()
  .min(1, AUTH_MSG.required)
  .transform((value, ctx) => {
    const phone = normalizePhone(value);
    if (!phone) {
      ctx.addIssue({ code: 'custom', message: AUTH_MSG.phone });
      return z.NEVER;
    }
    return phone;
  });

/** New passwords: 8–128 characters with at least one letter and one digit. */
export const newPasswordField = z
  .string({ error: AUTH_MSG.required })
  .min(PASSWORD_MIN_LENGTH, AUTH_MSG.passwordShort)
  .max(PASSWORD_MAX_LENGTH, AUTH_MSG.passwordLong)
  .refine((p) => /\p{L}/u.test(p) && /\p{N}/u.test(p), AUTH_MSG.passwordWeak);

/** An existing password being checked (no strength rules: they may predate them). */
const currentPasswordField = z.string({ error: AUTH_MSG.required }).min(1, AUTH_MSG.required).max(PASSWORD_MAX_LENGTH);

const confirmed = <T extends { password: string; confirmPassword: string }>(v: T, ctx: z.RefinementCtx) => {
  if (v.password !== v.confirmPassword) ctx.addIssue({ code: 'custom', path: ['confirmPassword'], message: AUTH_MSG.passwordMismatch });
};

export const registerSchema = z
  .object({ email: emailField, phone: phoneField, password: newPasswordField, confirmPassword: z.string({ error: AUTH_MSG.required }) })
  .superRefine(confirmed);
export type RegisterInput = z.input<typeof registerSchema>;

export const loginSchema = z.object({ email: emailField, password: currentPasswordField });
export type LoginInput = z.input<typeof loginSchema>;

export const forgotPasswordSchema = z.object({ email: emailField });

export const resetTokenField = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'رابط إعادة التعيين غير صالح');

export const resetPasswordSchema = z
  .object({ token: resetTokenField, password: newPasswordField, confirmPassword: z.string({ error: AUTH_MSG.required }) })
  .superRefine(confirmed);

export const verifyEmailSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'رابط التحقق غير صالح') });

/** Typed confirmation for deleting the account. */
export const ACCOUNT_DELETE_CONFIRMATION = 'حذف حسابي';
export const deleteAccountSchema = z.object({
  password: z.string({ error: AUTH_MSG.required }).min(1, AUTH_MSG.required).max(200),
  confirmation: z.literal(ACCOUNT_DELETE_CONFIRMATION, { error: `اكتب «${ACCOUNT_DELETE_CONFIRMATION}» للتأكيد` }),
});

export const changePasswordSchema = z
  .object({ currentPassword: currentPasswordField, password: newPasswordField, confirmPassword: z.string({ error: AUTH_MSG.required }) })
  .superRefine(confirmed)
  .superRefine((v, ctx) => {
    if (v.currentPassword === v.password) ctx.addIssue({ code: 'custom', path: ['password'], message: AUTH_MSG.samePassword });
  });

export const profileUpdateSchema = z.object({ phone: phoneField });

// ---------------------------------------------------------------- onboarding

const optionalName = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `الحد الأقصى ${max} حرفاً`)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

/** Account → name (also used on the leaderboard when the user chooses to show their name). Empty = none. */
export const nameUpdateSchema = z.object({
  fullName: optionalName(100).refine((v) => !v || !v.includes('\u0000'), 'قيمة غير صالحة'),
  displayName: optionalName(40).refine((v) => !v || !v.includes('\u0000'), 'قيمة غير صالحة'),
});

export const onboardingProgressSchema = z.object({
  step: z.number().int().min(1).max(6),
  profile: z
    .object({
      fullName: optionalName(100),
      displayName: optionalName(40),
      country: z.string().regex(/^[A-Z]{2}$/, 'اختر دولة صحيحة').default('EG'),
    })
    .optional(),
  tracking: z.array(z.enum(['cash', 'income_expenses', 'gold', 'certificates', 'investments', 'associations'])).max(6).optional(),
  initialPositionSkipped: z.boolean().optional(),
});

const optionalAmount = z
  .string()
  .trim()
  .transform((v) => (v === '' ? null : v))
  .nullable()
  .optional()
  .refine((v) => v === null || v === undefined || /^\d{1,12}(\.\d{1,2})?$/.test(v), 'أدخل مبلغاً صحيحاً (رقم موجب بحد أقصى منزلتين عشريتين)');

/** Starting position (all optional). Gold needs both weight and current value. */
export const initialPositionSchema = z
  .object({
    cash: optionalAmount,
    bank: optionalAmount,
    goldGrams: z
      .string()
      .trim()
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional()
      .refine((v) => v === null || v === undefined || (/^\d{1,6}(\.\d{1,3})?$/.test(v) && Number(v) > 0), 'أدخل وزناً صحيحاً بالجرام'),
    goldValue: optionalAmount,
  })
  .superRefine((v, ctx) => {
    if (Boolean(v.goldGrams) !== Boolean(v.goldValue)) {
      ctx.addIssue({ code: 'custom', path: [v.goldGrams ? 'goldValue' : 'goldGrams'], message: 'أدخل وزن الذهب وقيمته معاً' });
    }
  });

// ---------------------------------------------------------------- notifications

export const notificationPreferencesSchema = z.object({
  inAppCertificates: z.boolean(),
  inAppFinancial: z.boolean(),
  inAppGeneral: z.boolean(),
  inAppProgress: z.boolean().default(true),
  emailSecurity: z.boolean(),
  emailCertificates: z.boolean(),
  emailSummaries: z.boolean(),
  pushEnabled: z.boolean(),
});

export type AnnouncementInput = z.input<typeof announcementSchema>;

/** An administrator suspends or reactivates an account (never their own, never another administrator's). */
export const adminUserStatusSchema = z.object({ status: z.enum(['active', 'suspended']) });
export type AdminUserStatusInput = z.infer<typeof adminUserStatusSchema>;

export const notificationListQuerySchema = z.object({
  status: z.enum(['all', 'unread', 'read']).default('all'),
  category: z.enum(['security', 'certificates', 'financial', 'system', 'progress']).optional(),
  search: z.string().trim().max(100).optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const announcementSchema = z.object({
  kind: z.enum(['announcement', 'maintenance', 'product_update']),
  /** Also email it (from the platform's sender) to every account that receives it. */
  email: z.boolean().default(false),
  title: z.string().trim().min(1, 'العنوان مطلوب').max(120),
  message: z.string().trim().min(1, 'الرسالة مطلوبة').max(1000),
  actionUrl: z
    .string()
    .regex(/^\/[^/]/, 'رابط داخلي فقط يبدأ بـ /')
    .max(200)
    .nullable()
    .optional(),
});

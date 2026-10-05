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

export const changePasswordSchema = z
  .object({ currentPassword: currentPasswordField, password: newPasswordField, confirmPassword: z.string({ error: AUTH_MSG.required }) })
  .superRefine(confirmed)
  .superRefine((v, ctx) => {
    if (v.currentPassword === v.password) ctx.addIssue({ code: 'custom', path: ['password'], message: AUTH_MSG.samePassword });
  });

export const profileUpdateSchema = z.object({ phone: phoneField });

/**
 * Two-factor sign-in (security audit 2026-11-29, H4): an authenticator app's 6-digit code, or a single-use recovery
 * code (10 characters, shown as XXXXX-XXXXX). Shared by the API (authoritative) and the web forms.
 */
import { z } from 'zod';
import { t } from '../i18n';
import { currentPasswordField } from './auth';

export const MFA_MSG = {
  code: t('أدخل الرمز المكوّن من 6 أرقام من تطبيق المصادقة'),
  recovery: t('رمز الاسترداد غير صالح'),
  oneOf: t('أدخل رمز التطبيق أو رمز استرداد'),
} as const;

/** "123 456" → "123456". */
export const mfaCodeField = z
  .string({ error: MFA_MSG.code })
  .transform((v) => v.replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^[0-9]{6}$/, MFA_MSG.code));

/** "abcde-fghij" → "ABCDEFGHIJ" (base32 letters and digits 2–7). */
export const recoveryCodeField = z
  .string({ error: MFA_MSG.recovery })
  .transform((v) => v.toUpperCase().replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^[A-Z2-7]{10}$/, MFA_MSG.recovery));

/** A code from the app, or a recovery code — exactly one. */
const secondFactor = z
  .object({ code: z.string().optional(), recoveryCode: z.string().optional() })
  .transform((v, ctx) => {
    const code = v.code?.trim() ? mfaCodeField.safeParse(v.code) : null;
    const recovery = v.recoveryCode?.trim() ? recoveryCodeField.safeParse(v.recoveryCode) : null;
    if (code && recovery) {
      ctx.addIssue({ code: 'custom', path: ['code'], message: MFA_MSG.oneOf });
      return z.NEVER;
    }
    if (code?.success) return { code: code.data, recoveryCode: undefined };
    if (recovery?.success) return { code: undefined, recoveryCode: recovery.data };
    ctx.addIssue({ code: 'custom', path: [recovery ? 'recoveryCode' : 'code'], message: recovery ? MFA_MSG.recovery : code ? MFA_MSG.code : MFA_MSG.oneOf });
    return z.NEVER;
  });

/** The sign-in's second step: the challenge from the first step and the second factor. */
export const loginMfaSchema = z.object({ challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/, t('انتهت خطوة التحقق، سجّل الدخول مرة أخرى')) }).and(secondFactor);
export type LoginMfaInput = z.input<typeof loginMfaSchema>;

/** Start enrolment: the current password again. */
export const mfaSetupSchema = z.object({ password: currentPasswordField });
/** Confirm enrolment with a first code from the app. */
export const mfaEnableSchema = z.object({ code: mfaCodeField });
/** Turn off, or get new recovery codes: the password and a second factor. */
export const mfaDisableSchema = z.object({ password: currentPasswordField }).and(secondFactor);
export const mfaRecoveryCodesSchema = mfaDisableSchema;
/** Re-check the second factor for this session (administrators' sensitive actions). */
export const mfaVerifySchema = secondFactor;

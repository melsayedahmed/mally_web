/** Request validation of the insights endpoints. */
import { z } from 'zod';
import { t } from '../i18n';
import { MAX_YEAR, MIN_YEAR } from '../period';

export const insightSummaryQuerySchema = z.object({ period: z.enum(['week', 'month'], { error: t('اختر أسبوعاً أو شهراً') }).default('month') });

/** A month to analyse (both or neither; default: this month). */
export const insightSpendingQuerySchema = z
  .object({
    year: z.coerce.number().int().min(MIN_YEAR).max(MAX_YEAR).optional(),
    month: z.coerce.number().int().min(1).max(12).optional(),
  })
  .refine((v) => (v.year === undefined) === (v.month === undefined), { error: t('حدد السنة والشهر معاً'), path: ['month'] });

export const insightDismissalSchema = z.object({ key: z.string().trim().min(1, { error: t('هذا الحقل مطلوب') }).max(200, { error: t('قيمة غير صالحة') }) });

/**
 * Smart alerts: the account's own thresholds (migration 0129, alert_settings)
 * and the alerts they raise — low balance, spending changes, unusual
 * expenses, a coming shortfall — beside the reminders the app already sends
 * (budgets, due dates, installments, certificates), which each switch here
 * shows or hides in the alerts list. Notifications go through the existing
 * notification preferences («تنبيهات مالية»).
 */
import { z } from 'zod';
import { type IsoDate } from '../dates';
import { type TranslationVars, t } from '../i18n';
import { type MoneyString } from '../money';
import { nonNegativeMoney } from '../validation/primitives';

export interface AlertSettings {
  /** Off until the user turns it on and writes their own limit (no limit fits every account). */
  lowBalanceEnabled: boolean;
  /** A wallet (not a credit card, account currency) below this is reported; 0 until the user writes one. */
  lowBalanceThreshold: MoneyString;
  spendingChangeEnabled: boolean;
  /** A category's month so far this much above its usual (percent, 10–500). */
  spendingChangePercent: number;
  anomaliesEnabled: boolean;
  forecastEnabled: boolean;
  budgetEnabled: boolean;
  dueEnabled: boolean;
  /** How many days ahead due payments are listed (1–30). */
  dueDays: number;
  certificatesEnabled: boolean;
  /** Ignore unusual expenses and spending changes smaller than this (account currency). */
  minAmount: MoneyString;
  updatedAt: string | null;
}

export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  lowBalanceEnabled: false,
  lowBalanceThreshold: '0.00',
  spendingChangeEnabled: true,
  spendingChangePercent: 30,
  anomaliesEnabled: true,
  forecastEnabled: true,
  budgetEnabled: true,
  dueEnabled: true,
  dueDays: 3,
  certificatesEnabled: true,
  minAmount: '100.00',
  updatedAt: null,
};

const whole = (min: number, max: number, message: string) => z.coerce.number({ error: message }).int({ error: message }).min(min, { error: message }).max(max, { error: message });

export const alertSettingsUpdateSchema = z
  .object({
    lowBalanceEnabled: z.boolean(),
    lowBalanceThreshold: nonNegativeMoney,
    spendingChangeEnabled: z.boolean(),
    spendingChangePercent: whole(10, 500, t('نسبة من 10% إلى 500%')),
    anomaliesEnabled: z.boolean(),
    forecastEnabled: z.boolean(),
    budgetEnabled: z.boolean(),
    dueEnabled: z.boolean(),
    dueDays: whole(1, 30, t('من يوم إلى 30 يوماً')),
    certificatesEnabled: z.boolean(),
    minAmount: nonNegativeMoney,
  })
  .partial();
export type AlertSettingsUpdate = z.output<typeof alertSettingsUpdateSchema>;

export type SmartAlertKind = 'low_balance' | 'forecast_shortfall' | 'category_spike' | 'unusual_expense' | 'possible_duplicate' | 'over_budget' | 'near_budget' | 'due' | 'installment' | 'certificate';

export interface SmartAlert {
  key: string;
  kind: SmartAlertKind;
  severity: 'critical' | 'warning' | 'info';
  date: IsoDate;
  /** Named figures (each client words them in its language). */
  params: Record<string, string | number | null>;
  actionUrl: string | null;
  /** Can be dismissed (it comes back only if it happens again). */
  dismissible: boolean;
}

export interface SmartAlerts {
  today: IsoDate;
  settings: AlertSettings;
  alerts: SmartAlert[];
  /** Alerts hidden because the user dismissed them. */
  dismissed: number;
}

/** Notification text for an alert raised by the daily job (Arabic source; translated per account). */
export function alertNotice(a: SmartAlert): { title: string; message: string } {
  const p = a.params;
  switch (a.kind) {
    case 'low_balance':
      return { title: t('رصيد منخفض'), message: t('رصيد «{wallet}» {balance} — أقل من الحد الذي حددته ({threshold}).', p as TranslationVars) };
    case 'forecast_shortfall':
      return { title: t('توقع نقص في السيولة'), message: t('بحسب المواعيد المسجلة ومتوسط إنفاقك قد ينخفض رصيد محافظك تحت الصفر يوم {date} ({balance}).', p as TranslationVars) };
    case 'category_spike':
      return { title: t('تغير في الإنفاق'), message: t('إنفاقك على «{category}» هذا الشهر {amount}، أعلى بنسبة {percent}% من المعتاد لنفس الأيام ({baseline}).', p as TranslationVars) };
    case 'unusual_expense':
      return { title: t('مصروف غير معتاد'), message: t('مصروف {amount} في «{category}» يساوي {times} أضعاف المعتاد ({typical}).', p as TranslationVars) };
    case 'possible_duplicate':
      return { title: t('عملية مكررة محتملة'), message: t('مصروفان بنفس المبلغ {amount} في «{category}» من «{wallet}» خلال يوم واحد. راجعهما.', p as TranslationVars) };
    default:
      return { title: t('تنبيه مالي'), message: '' };
  }
}

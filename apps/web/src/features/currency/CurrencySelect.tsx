/**
 * The currency a wallet or card is kept in: the account's own currency and
 * the supported ones (SUPPORTED_CURRENCIES). Fixed once the wallet or card has
 * a record — the API refuses a change then, and so does this field.
 */
import { currencyInfo, t, walletCurrencies } from '@pfm/shared';
import { SelectField } from '../../components/ui/Field';
import { pageCurrency, pageLanguage } from '../../lib/locale';

/** "جنيه مصري (EGP)", "US Dollar (USD)". */
export const currencyName = (code: string) => `${currencyInfo(code)?.names[pageLanguage()] ?? code} (${code})`;

export function CurrencySelect({
  value,
  onChange,
  error,
  locked = false,
  lockedHint,
  hint,
}: {
  value: string;
  onChange: (code: string) => void;
  error?: string | undefined;
  /** The wallet or card already has records: its currency can't change. */
  locked?: boolean;
  lockedHint?: string;
  hint?: string;
}) {
  const options = walletCurrencies(pageCurrency());
  return (
    <SelectField
      label={t('العملة')}
      required
      value={value}
      onChange={(e) => onChange(e.target.value)}
      error={error}
      disabled={locked}
      hint={locked ? (lockedHint ?? t('لا يمكن تغيير العملة بعد تسجيل عمليات — كل المبالغ المسجلة بها.')) : (hint ?? t('كل المبالغ بهذه العملة، ولا تُجمع مع عملة أخرى. لا يمكن تغييرها بعد تسجيل أي عملية.'))}
    >
      {[...new Set([value, ...options])].map((c) => (
        <option key={c} value={c}>
          {currencyName(c)}
        </option>
      ))}
    </SelectField>
  );
}

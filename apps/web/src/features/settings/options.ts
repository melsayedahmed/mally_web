import { MASTER_STATUS_LABELS, type MasterStatus } from '@pfm/shared';
import { pageCurrency } from '../../lib/locale';

export interface PickerOption {
  id: number;
  name: string;
  status: MasterStatus;
}

/**
 * New records may only use active master data. When editing, the record's
 * current choice stays selectable even if it has since been deactivated or
 * archived (the API allows keeping it).
 */
export function selectableOptions<T extends PickerOption>(options: T[] | undefined, ...keepIds: (number | undefined)[]): T[] {
  return (options ?? []).filter((o) => o.status === 'active' || keepIds.includes(o.id));
}

export const optionLabel = (o: PickerOption) => (o.status === 'active' ? o.name : `${o.name} (${MASTER_STATUS_LABELS[o.status]})`);

/** A wallet in a list: its name, and its currency when it isn't the account's ("Savings — USD"). */
export const walletOptionLabel = (o: PickerOption & { currency: string }) => (o.currency === pageCurrency() ? optionLabel(o) : `${optionLabel(o)} — ${o.currency}`);

/**
 * The wallets in one currency — by default the account's. The features kept
 * in it (loans and debts, associations, gold, certificates, investments,
 * clouds, the salary planner, freelance) take only its wallets (the API
 * refuses others), so only those are offered; a card's installments are paid
 * in the card's currency, a recurring transfer stays within one currency.
 */
export function inCurrency<T extends { currency: string }>(options: T[] | undefined, currency: string = pageCurrency()): T[] | undefined {
  return options?.filter((o) => o.currency === currency);
}

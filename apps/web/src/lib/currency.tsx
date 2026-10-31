/**
 * The currency amounts are shown in.
 *
 * Every amount belongs to a wallet or card of one currency. A screen about
 * one wallet, one card or one report view says which with <MoneyCurrency>,
 * and every MoneyText inside it is labelled with that currency; a row of
 * another currency names its own (<MoneyText currency=…>). Without either:
 * the account's currency — every screen exactly as it was for an account in
 * one currency. Labels: the pound keeps «ج.م» / "EGP"; every other currency
 * shows its ISO code ("USD").
 */
import { type MoneyInput, currencySymbol, moneyDisplay } from '@pfm/shared';
import { type ReactNode, createContext, useCallback, useContext } from 'react';
import { formatMoney } from './money';

const CurrencyContext = createContext<string | null>(null);

export function MoneyCurrency({ currency, children }: { currency: string | null | undefined; children: ReactNode }) {
  return <CurrencyContext.Provider value={currency ?? null}>{children}</CurrencyContext.Provider>;
}

/** The currency of the amounts on this part of the screen (the account's by default — the one formatMoney uses). */
export function useMoneyCurrency(): string {
  return useContext(CurrencyContext) ?? moneyDisplay().currency;
}

/** formatMoney in this part of the screen's currency, for amounts inside text (titles, hints, labels). */
export function useFormatMoney() {
  const currency = useMoneyCurrency();
  return useCallback((amount: MoneyInput, options: Omit<Parameters<typeof formatMoney>[1] & object, 'currency'> = {}) => formatMoney(amount, { currency, ...options }), [currency]);
}

/** The label written next to an amount of `code`, in the language amounts are formatted in. */
export const currencyText = (code: string) => currencySymbol({ currency: code });

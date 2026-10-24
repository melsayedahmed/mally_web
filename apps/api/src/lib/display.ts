/**
 * The signed-in account's currency and language for the current request.
 *
 * formatMoney() (shared) and the server's messages read them from here: each
 * request runs inside its own store (AsyncLocalStorage), so concurrent
 * requests of different accounts never see each other's. Outside a request
 * (jobs, public routes) it is Arabic and EGP — the app's original output.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { type AppLanguage, DEFAULT_CURRENCY, type MoneyDisplay, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';

const DEFAULT_DISPLAY: MoneyDisplay = { currency: DEFAULT_CURRENCY, lang: 'ar' };
const store = new AsyncLocalStorage<MoneyDisplay>();

setMoneyDisplayResolver(() => store.getStore() ?? DEFAULT_DISPLAY);
// Texts the server writes for an English account (labels, notices) come out in English.
registerTranslations('en', en);

/** Run `fn` with this account's currency and language. */
export function withDisplay<T>(display: MoneyDisplay, fn: () => T): T {
  return store.run(display, fn);
}

export function requestDisplay(): MoneyDisplay {
  return store.getStore() ?? DEFAULT_DISPLAY;
}

export function requestLanguage(): AppLanguage {
  return requestDisplay().lang;
}

/** A settings row's language / currency, with the defaults of an account that has none. */
export function displayOf(row: { currency_code?: string | null; language?: string | null } | undefined): MoneyDisplay {
  return { currency: row?.currency_code?.trim() || DEFAULT_CURRENCY, lang: row?.language === 'en' ? 'en' : 'ar' };
}

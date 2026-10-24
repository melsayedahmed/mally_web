/**
 * Interface language and the account's currency in the web app.
 *
 * The page is built in one language: Arabic (RTL, the default) or English
 * (LTR). Many labels are prepared once when a module loads, so changing the
 * language saves it (with the account, and on this device) and reloads the
 * page — the whole interface switches at once and nothing stays half
 * translated. The account's currency is the symbol every amount is shown
 * with (formatMoney); both come with the signed-in account and are kept on
 * the device for the next visit (and the sign-in screen).
 *
 * Applied before the first render (main.tsx): the document's lang / dir and,
 * for English, the dictionary — so nothing flashes in the other language.
 */
// The package's minimal entry: the rest of it is loaded only after the language is set up (see prepareLanguage).
import { type AppLanguage, DEFAULT_CURRENCY, type MoneyDisplay, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared/core';

const LANG_KEY = 'pfm.language';
const CURRENCY_KEY = 'pfm.currency';

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* private mode: the account's own setting still applies after sign-in */
  }
}

const display: MoneyDisplay = {
  lang: read(LANG_KEY) === 'en' ? 'en' : 'ar',
  currency: /^[A-Z]{3}$/.test(read(CURRENCY_KEY) ?? '') ? read(CURRENCY_KEY)! : DEFAULT_CURRENCY,
};
setMoneyDisplayResolver(() => display);

export function pageLanguage(): AppLanguage {
  return display.lang;
}

export function pageCurrency(): string {
  return display.currency;
}

export function isRtl(): boolean {
  return display.lang === 'ar';
}

/** Before the first render: the document's language and direction, and the English dictionary when needed. */
export async function prepareLanguage(): Promise<void> {
  const html = document.documentElement;
  html.lang = display.lang;
  html.dir = display.lang === 'en' ? 'ltr' : 'rtl';
  if (display.lang === 'en') {
    const { en } = await import('@pfm/shared/i18n/en');
    registerTranslations('en', en);
  }
}

function reload(): void {
  window.location.reload();
}

/**
 * The signed-in account's language and currency. If the page was built with
 * others (first sign-in on this device, or changed on another device), they
 * are stored and the page reloads once. Returns whether it reloads.
 */
export function syncAccountLocale(lang: AppLanguage, currency: string): boolean {
  const changed = lang !== display.lang || currency !== display.currency;
  write(LANG_KEY, lang);
  write(CURRENCY_KEY, currency);
  if (!changed) return false;
  reload();
  return true;
}

/** After the setting was saved with the account (or before sign-in, on this device only): switch the whole interface. */
export function applyLanguage(lang: AppLanguage): void {
  write(LANG_KEY, lang);
  if (lang !== display.lang) reload();
}

/** After the account's currency changed (only possible while it has no amounts). */
export function applyCurrency(currency: string): void {
  write(CURRENCY_KEY, currency);
  if (currency !== display.currency) reload();
}

/**
 * Privacy mode («إخفاء المبالغ»): one switch that hides every monetary amount
 * on screen. Presentation only — the API, the stored values, calculations and
 * what forms submit never change. Not a security boundary: the amounts still
 * reach the browser (developer tools, the network, the account itself).
 *
 * One source of truth: this module. The preference is a single boolean per
 * signed-in account on this device (`pfm.privacy.<userId>`), read
 * synchronously before the first page renders (no flash of amounts); another
 * account in the same browser has its own. It is kept on sign-out (it holds
 * no financial data).
 *
 * How a hidden amount looks:
 * - an amount element (MoneyText, ExactAmountText): a soft blur over a
 *   stand-in of the same shape (every digit a 0) — same width, alignment and
 *   currency label, and the real figure is not in the page text or the
 *   accessibility tree («مبلغ مخفي»);
 * - a chart of money: drawn blurred, inert (no tooltips / hover) and hidden
 *   from assistive technology;
 * - an amount field: its real value, blurred until focused;
 * - an amount inside a sentence or an attribute (hints, descriptions, toasts,
 *   labels): «•••••• ج.م» — part of a text string can't be blurred.
 * The formatters read `amountsHidden()` while rendering; components re-render
 * through `usePrivacy()` or when the page is re-keyed on a toggle.
 */
import { useSyncExternalStore } from 'react';
import { readStored, writeStored } from './storage';
import { currencyInfo, currencySymbol, currentLanguage } from '@pfm/shared';

export const PRIVACY_KEY_PREFIX = 'pfm.privacy.';
/** The masked figure: fixed width, never a number (never 0, which would mislead). */
export const MASK = '••••••';

let userId: number | null = null;
let hidden = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** A missing, invalid or unreadable preference means "shown". */
function readPreference(id: number): boolean {
  return readStored<unknown>(`${PRIVACY_KEY_PREFIX}${id}`, false) === true;
}

/**
 * Point the store at the signed-in account (null: signed out). Called while
 * rendering the signed-in shell, before any page, so the first paint already
 * follows the saved preference. Does not notify (nothing below has rendered
 * with the old value of a different account).
 */
export function bindPrivacyAccount(id: number | null): void {
  if (id !== userId) {
    userId = id;
    hidden = id === null ? false : readPreference(id);
  }
}

/** Whether amounts are hidden right now (for formatters called while rendering). */
export const amountsHidden = (): boolean => hidden;

export function setAmountsHidden(value: boolean): void {
  if (value === hidden) return;
  hidden = value;
  if (userId !== null) writeStored(`${PRIVACY_KEY_PREFIX}${userId}`, value);
  emit();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
/** Follow every toggle outside React (the native home-screen widget hides its figures too). */
export const onPrivacyChange = subscribe;

/** Re-render on every toggle. */
export function usePrivacy(): boolean {
  return useSyncExternalStore(subscribe, amountsHidden, amountsHidden);
}

/** The blurred stand-in of a formatted figure: same characters and width, every digit a 0 (the value is not in the page). */
export const decoyFigure = (formatted: string): string => formatted.replace(/[0-9٠-٩]/g, '0');

/** «•••••• ج.م» (or the figure alone): an amount inside a text string while hidden. */
/** A hidden amount, with the account's currency symbol where the language puts it ("•••••• ج.م", "EGP ••••••"). */
export const maskedAmount = (withCurrency = true, currency?: string): string =>
  !withCurrency ? MASK : currentLanguage() === 'en' ? `${currencySymbol(currency ? { currency } : {})} ${MASK}` : `${MASK} ${currencySymbol(currency ? { currency } : {})}`;

/**
 * Hide amounts inside a sentence written by the server (notifications):
 * a number followed by the currency («1,250.50 ج.م», «2000 جنيه», «50.00 USD»),
 * or — in English — the currency followed by the number («EGP 1,250.50»,
 * «$1,250.50»). Each keeps its own currency's label (a dollar card's amount
 * is not shown as pounds).
 */
export function maskAmountsInText(text: string): string {
  if (!hidden) return text;
  // The pound («ج.م» / «جنيه») or a currency's code — «جم» is grams (a weight, not money), and a code
  // only when it is a currency's (not a bank's initials after a number).
  const masked = text.replace(/[−+-]?[\d٠-٩][\d٠-٩,٬.٫]*\s*(ج\.\s?م|جنيه|[A-Z]{3}\b)/g, (whole, unit: string) =>
    !/^[A-Z]/.test(unit) ? maskedAmount(true, 'EGP') : currencyInfo(unit) ? maskedAmount(true, unit) : whole,
  );
  return masked.replace(/[−+-]?(?:([A-Z]{3})|[$€£¥])\s?[−+-]?\d[\d,]*(?:\.\d+)?/g, (_m, code?: string) => maskedAmount(true, code && currencyInfo(code) ? code : undefined));
}

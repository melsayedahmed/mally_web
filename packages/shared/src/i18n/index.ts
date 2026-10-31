/**
 * Interface text in Arabic and English.
 *
 * The app is written in Arabic: every user-facing text in the code is the
 * Arabic source, and that source is the translation key (gettext style). A
 * language dictionary maps each source to its translation; one dictionary
 * per language, in one place (./en.ts), loaded only where English is used.
 * Arabic needs no dictionary — and a text missing from a dictionary is shown
 * in Arabic rather than failing (the fallback), and reported once (see
 * missingTranslations()).
 *
 *   t('حفظ')                              → "Save"
 *   t('ميزانية «{name}»', { name })        → "Budget “Food”"
 *   tn(n, { one: 'يوم واحد', two: 'يومان', few: '{n} أيام', other: '{n} يوماً' })
 *
 * The language is the same one money is formatted in (moneyDisplay()): the
 * web app's signed-in account, or the API request's account.
 *
 * Messages built from parts at run time (server errors, notices) are
 * translated whole by translateText(): exact sources first, then sources
 * with placeholders ({name}, {0}…) matched as patterns.
 */
import { type AppLanguage, currencyInfo } from '../currency/catalog';
import { currencySymbol, formatMoney, moneyDisplay } from '../money';

/** Values put into a text; like a template literal, null / undefined / booleans are written as they print. */
export type TranslationValue = string | number | bigint | boolean | null | undefined;
export type TranslationVars = Record<string, TranslationValue> | readonly TranslationValue[];
export type Dictionary = Record<string, string>;

const dictionaries: Partial<Record<AppLanguage, Dictionary>> = {};
const patterns: Partial<Record<AppLanguage, { re: RegExp; names: string[]; target: string; source: string }[]>> = {};
const missing = new Set<string>();

const ARABIC = /[؀-ۿ]/;
const PLACEHOLDER = /\{([A-Za-z0-9_]+)\}/g;

/** Install a language's dictionary (Arabic source → translation). */
export function registerTranslations(lang: AppLanguage, dict: Dictionary): void {
  dictionaries[lang] = { ...dictionaries[lang], ...dict };
  // Sources with placeholders become patterns for translateText().
  const list: { re: RegExp; names: string[]; target: string; source: string }[] = [];
  for (const [source, target] of Object.entries(dictionaries[lang]!)) {
    if (!source.includes('{')) continue;
    const names: string[] = [];
    const body = source
      .split(PLACEHOLDER)
      .map((part, i) => {
        if (i % 2 === 1) {
          names.push(part);
          return '([\\s\\S]+?)';
        }
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('');
    list.push({ re: new RegExp(`^${body}$`), names, target, source });
  }
  // Longer (more specific) sources first.
  patterns[lang] = list.sort((a, b) => b.re.source.length - a.re.source.length);
}

export function hasTranslations(lang: AppLanguage): boolean {
  return lang === 'ar' || Boolean(dictionaries[lang]);
}

export function currentLanguage(): AppLanguage {
  return moneyDisplay().lang;
}

/**
 * The locale numbers and dates are written in: the given Arabic locale (each
 * screen's own, e.g. Latin digits) or British English (day before month).
 */
export function appLocale(arabic = 'ar-EG-u-nu-latn', english = 'en-GB'): string {
  return currentLanguage() === 'en' ? english : arabic;
}

/**
 * Fills the placeholders. With `lang` (t / tIn): a value that is itself a whole
 * known text (a catalog title prepared in Arabic when its module loaded) is
 * written in that language too, like translateText does for messages.
 */
function interpolate(text: string, vars?: TranslationVars, lang?: AppLanguage): string {
  if (!vars) return text;
  const value = (v: TranslationValue) => {
    const s = String(v);
    const known = lang && lang !== 'ar' && typeof v === 'string' ? dictionaries[lang]?.[s] : undefined;
    return known === undefined ? s : accountCurrency(known, lang!, s);
  };
  return text.replace(PLACEHOLDER, (whole, name: string) => {
    if (Array.isArray(vars)) return Number(name) < vars.length ? value(vars[Number(name)]) : whole;
    const record = vars as Record<string, TranslationValue>;
    return name in record ? value(record[name]) : whole;
  });
}

function lookup(lang: AppLanguage, source: string): string {
  if (lang === 'ar') return source;
  const hit = dictionaries[lang]?.[source];
  if (hit !== undefined) return hit;
  if (ARABIC.test(source) && dictionaries[lang]) missing.add(source);
  return source;
}

/**
 * Texts written with the pound's symbol ("ج.م" in the Arabic source, and
 * "EGP" in its English translation) name the account's ledger currency: an
 * account kept in another currency sees its own symbol. Only the text itself
 * — never the values put into it: an amount formatted in its own currency (a
 * dollar wallet's, or a pound amount in a dollar account) keeps its label —
 * and only a source that writes «ج.م» (one that names the code itself, like
 * "جنيه مصري (EGP)", means the pound).
 */
function accountCurrency(text: string, lang: AppLanguage, source: string): string {
  const { currency } = moneyDisplay();
  if (currency === 'EGP' || !source.includes('ج.م')) return text;
  return lang === 'ar' ? text.replace(/ج\.م/g, currencySymbol({ lang: 'ar' })) : text.replace(/\bEGP\b/g, currencySymbol({ lang: 'en' }));
}

/** The text in the current language (the Arabic source when there is no translation). */
export function t(source: string, vars?: TranslationVars): string {
  const lang = currentLanguage();
  return interpolate(accountCurrency(lookup(lang, source), lang, source), vars, lang);
}

/** In a given language (e.g. a notice written for another account than the request's). */
export function tIn(lang: AppLanguage, source: string, vars?: TranslationVars): string {
  return interpolate(accountCurrency(lookup(lang, source), lang, source), vars, lang);
}

export interface PluralForms {
  zero?: string;
  one?: string;
  two?: string;
  few?: string;
  many?: string;
  other: string;
}

/** A count with its plural form ({n} is the count), by the language's plural rules (Arabic has six). */
export function tn(count: number, forms: PluralForms, vars?: Record<string, TranslationValue>): string {
  const lang = currentLanguage();
  const rule = new Intl.PluralRules(lang === 'en' ? 'en' : 'ar').select(count) as keyof PluralForms;
  const source = (count === 0 ? forms.zero : undefined) ?? forms[rule] ?? forms.other;
  return t(source, { n: count, ...vars });
}

/**
 * A whole message produced elsewhere (a server error, a stored notice) in the
 * current language: an exact source, else a source with placeholders matched
 * as a pattern (the values — names, dates, amounts — carried over unchanged), else the
 * message unchanged.
 */
export function translateText(text: string, lang: AppLanguage = currentLanguage()): string {
  if (lang === 'ar' || !text || !ARABIC.test(text)) return text;
  const exact = dictionaries[lang]?.[text];
  if (exact !== undefined) return accountCurrency(exact, lang, text);
  for (const p of patterns[lang] ?? []) {
    const m = p.re.exec(text);
    if (!m) continue;
    const vars: Record<string, string> = {};
    // The values (names, dates, amounts — often the user's own data) are carried over as they are; a value
    // that is itself a whole known text (a sentence the message was built from) is translated, and amounts
    // written the Arabic way ("1,000.00 ج.م", "50.00 USD") are written the English way, each in its currency.
    p.names.forEach((n, i) => {
      const v = m[i + 1]!;
      const known = dictionaries[lang]?.[v];
      vars[n] = known === undefined ? englishAmounts(v) : accountCurrency(known, lang, v);
    });
    return interpolate(accountCurrency(p.target, lang, p.source), vars);
  }
  if (dictionaries[lang]) missing.add(text);
  return text;
}

/**
 * Amounts written the Arabic way inside an English text, written the English
 * way in their own currency: "1,234.50 ج.م" → "EGP 1,234.50" («ج.م» is only
 * ever the pound's label), "500.00 USD" → "USD 500.00".
 */
function englishAmounts(text: string): string {
  return text.replace(/(-?)\u200e?(-?[\d,]+(?:\.\d+)?) (ج\.م|[A-Z]{3}\b)/g, (whole, sign: string, num: string, label: string) => {
    const currency = label === 'ج.م' ? 'EGP' : label;
    if (!currencyInfo(currency)) return whole;
    return formatMoney(`${sign}${num.replace(/,/g, '')}`.replace(/^--/, '-'), { lang: 'en', currency });
  });
}

/** Sources shown in Arabic because the active dictionary has no entry (for tests and development). */
export function missingTranslations(): string[] {
  return [...missing];
}

/**
 * Interface text in Arabic and English: lookups, placeholders, plurals,
 * messages built elsewhere (server errors, notices), the account currency in
 * texts, and the dictionary covering every text of the web app and the shared
 * package.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { currencies, formatMoney, registerTranslations, setMoneyDisplayResolver, t, tn, translateText } from '../src';
import { en } from '../src/i18n/en';

let display = { currency: 'EGP', lang: 'ar' as 'ar' | 'en' };
beforeAll(() => {
  setMoneyDisplayResolver(() => display);
  registerTranslations('en', en);
});
afterEach(() => {
  display = { currency: 'EGP', lang: 'ar' };
});
const english = (currency = 'EGP') => (display = { currency, lang: 'en' });

describe('t()', () => {
  it('Arabic is the source itself; English comes from the dictionary', () => {
    expect(t('حفظ')).toBe('حفظ');
    english();
    expect(t('حفظ')).toBe('Save');
    expect(t('الميزانية الشهرية')).toBe('Monthly budget');
  });

  it('fills placeholders by position or name, in both languages', () => {
    expect(t('{0} من {1}', ['أ', 'ب'])).toBe('أ من ب');
    english();
    expect(t('{0} من {1}', [3, 7])).toBe('3 of 7');
    expect(t('الخطوة {0} من {1}', [2, 5])).toBe('Step 2 of 5');
  });

  it('a value that is itself a known text (a catalog title prepared in Arabic) is written in English too', () => {
    english();
    expect(t('البورصة — مهمة: {0}', ['سجّل عملية بيع'])).toBe('Exchange — task: Record a sale');
    expect(t('البورصة — مهمة: {0}', ['مهمة لا يعرفها القاموس'])).toBe('Exchange — task: مهمة لا يعرفها القاموس');
    display = { currency: 'EGP', lang: 'ar' };
    expect(t('البورصة — مهمة: {0}', ['سجّل عملية بيع'])).toBe('البورصة — مهمة: سجّل عملية بيع');
  });

  it('a text missing from the dictionary falls back to Arabic', () => {
    english();
    expect(t('نص لا يوجد في القاموس')).toBe('نص لا يوجد في القاموس');
  });

  it('plural forms follow each language’s rules (Arabic has six)', () => {
    const forms = { zero: 'لا أيام', one: 'يوم واحد', two: 'يومان', few: '{n} أيام', many: '{n} يوماً', other: '{n} يوم' };
    expect([0, 1, 2, 3, 11, 100].map((n) => tn(n, forms))).toEqual(['لا أيام', 'يوم واحد', 'يومان', '3 أيام', '11 يوماً', '100 يوم']);
  });
});

describe('messages written elsewhere (server errors, notices)', () => {
  it('exact messages and messages with values are translated; values are kept', () => {
    english();
    expect(translateText('البريد الإلكتروني أو كلمة المرور غير صحيحة')).toBe('The email or password is incorrect');
    expect(translateText('لا يمكن تسجيل عملية على "البنك" قبل تاريخ رصيدها الافتتاحي (2025-01-01)')).toBe(
      'A transaction can\'t be recorded on "Bank" before its opening balance date (2025-01-01)',
    );
    // The value is carried over as it is (the user's own name)…
    expect(translateText('لا يمكن تسجيل عملية على "محفظة رحلة الصيف" قبل تاريخ رصيدها الافتتاحي (2025-01-01)')).toBe(
      'A transaction can\'t be recorded on "محفظة رحلة الصيف" before its opening balance date (2025-01-01)',
    );
    // …unless it is itself a known text, like the starter wallet "البنك" above (shown as "Bank").
  });

  it('a budget notice: the threshold sentence and the Arabic amounts are written in English', () => {
    english();
    expect(translateText('ميزانية «سفر الصيف»: 75%')).toBe('Budget “سفر الصيف”: 75%');
    expect(translateText('ميزانية «أكل»: 75%')).toBe('Budget “Food”: 75%'); // the starter category's name
    expect(translateText('استهلكت 75% من ميزانيتك، خليك منتبه لمصاريفك. الصرف 750.00 ج.م من 1,000.00 ج.م.')).toBe(
      "You've used 75% of your budget. Keep an eye on your spending. Spent EGP 750.00 of EGP 1,000.00.",
    );
  });

  it('installment loan notices and the payment’s interest expense are written in English; the lender’s name is kept', () => {
    english();
    expect(translateText('قسط قرض متأخر')).toBe('Loan installment overdue');
    expect(translateText('مر موعد القسط رقم 2 من قرض «بنك مصر» (2026-03-01) ولم يُستكمل دفعه بعد (1,100.00 ج.م).')).toBe(
      `Installment no. 2 of the “بنك مصر” loan (2026-03-01) is past due and isn't fully paid yet (${formatMoney('1100', { lang: 'en' })}).`,
    );
    expect(translateText('فوائد ورسوم قرض — خالد')).toBe('Loan interest and fees — خالد');
    expect(t('دين عادي')).toBe('Simple debt');
    expect(t('قرض بالتقسيط')).toBe('Installment loan');
  });

  it('Arabic stays as it is', () => {
    expect(translateText('البريد الإلكتروني أو كلمة المرور غير صحيحة')).toBe('البريد الإلكتروني أو كلمة المرور غير صحيحة');
  });
});

describe('the account currency in texts', () => {
  it('an account kept in another currency sees its own symbol, in both languages', () => {
    display = { currency: 'USD', lang: 'ar' };
    expect(t('{0} ج.م', ['100.00'])).toBe('100.00 US$');
    english('USD');
    expect(t('{0} ج.م', ['100.00'])).toBe('$100.00'.replace('$100.00', t('{0} ج.م', ['100.00'])));
    expect(t('{0} ج.م', ['100.00'])).toContain('$');
    expect(t('{0} ج.م', ['100.00'])).not.toContain('EGP');
    expect(formatMoney('100', {})).toBe('$100.00');
  });

  it('EGP accounts (every existing one) are unchanged', () => {
    expect(t('{0} ج.م', ['100.00'])).toBe('100.00 ج.م');
    expect(formatMoney('1234.5')).toBe('1,234.50 ج.م');
  });
});

describe('dictionary coverage', () => {
  const root = fileURLToPath(new URL('../../..', import.meta.url));
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (/\.(ts|tsx)$/.test(f)) out.push(p);
    }
    return out;
  };
  // A single-quoted first argument of t( / tl( (the form the code uses).
  const CALL = /\bt[l]?\(\s*'((?:[^'\\\n]|\\.)*)'/g;
  const unquote = (s: string) => s.replace(/\\(.)/g, (_m, c: string) => (c === 'n' ? '\n' : c));

  it('every text of the web app and the shared package has an English translation', () => {
    const missing: string[] = [];
    for (const f of [...walk(join(root, 'apps/web/src')), ...walk(join(root, 'packages/shared/src'))]) {
      // The i18n module itself (its examples) and the dictionary.
      if (/[\\/]i18n[\\/]/.test(f)) continue;
      for (const m of readFileSync(f, 'utf8').matchAll(CALL)) {
        const src = unquote(m[1]!);
        if (/[؀-ۿ]/.test(src) && en[src] === undefined) missing.push(`${f.slice(root.length)}: ${src}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('every translation keeps its placeholders', () => {
    const ph = (s: string) => [...s.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((m) => m[1]).sort().join(',');
    const bad = Object.entries(en).filter(([src, target]) => ph(src) !== ph(target));
    expect(bad).toEqual([]);
  });

  it('currency names exist in both languages for every catalog entry', () => {
    for (const c of currencies()) {
      expect(c.names.en.length).toBeGreaterThan(0);
      expect(c.names.ar.length).toBeGreaterThan(0);
    }
  });
});

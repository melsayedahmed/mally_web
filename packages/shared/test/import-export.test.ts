import { describe, expect, it } from 'vitest';
import {
  DATASET_LIST,
  detectDataset,
  excelSerialToIso,
  normalizeHeader,
  normalizeName,
  parseAmountCell,
  parseDateCell,
  parseEnumCell,
  resolveExportRange,
  suggestMapping,
  TX_TYPE_WORDS,
  WALLET_TYPE_WORDS,
} from '../src';

const value = <T>(p: { ok: boolean; value?: T }) => (p.ok ? p.value : 'ERR');

describe('column mapping', () => {
  it('maps English, Arabic, camelCase and decorated headers to the same fields', () => {
    for (const headers of [
      ['Date', 'Description', 'Amount', 'Type', 'Category', 'Account'],
      ['TransactionDate', 'Details', 'Value', 'Kind', 'Category', 'Wallet'],
      ['التاريخ', 'الوصف', 'المبلغ (ج.م)', 'النوع', 'التصنيف', 'الحساب'],
      ['تاريخ', 'البيان', 'القيمة', 'نوع العملية', 'البند', 'المحفظة *'],
    ]) {
      expect(suggestMapping('transactions', headers), headers.join()).toMatchObject({ date: 0, description: 1, amount: 2, type: 3, category: 4, wallet: 5 });
    }
  });

  it('"Note" is the description unless there is a separate notes column', () => {
    expect(suggestMapping('expenses', ['Date', 'Amount', 'Category', 'Account', 'Note'])).toMatchObject({ description: 4, notes: null });
    expect(suggestMapping('expenses', ['Date', 'Amount', 'Category', 'Account', 'Description', 'Notes'])).toMatchObject({ description: 4, notes: 5 });
  });

  it('each column is used once; strongest matches win', () => {
    const m = suggestMapping('gold', ['تاريخ الشراء', 'المبلغ', 'سعر الشراء', 'الوزن']);
    expect(m).toMatchObject({ date: 0, purchasePrice: 2, weightGrams: 3 });
  });

  it('detects the dataset from the sheet name or the columns', () => {
    expect(detectDataset('المصروفات', [])).toBe('expenses');
    expect(detectDataset('Sheet1', ['Date', 'Amount', 'Income Source', 'Wallet'])).toBe('income');
    expect(detectDataset('Sheet1', ['رقم الشهادة', 'قيمة الشهادة', 'العائد السنوي %', 'تاريخ الاستحقاق', 'المدة بالسنوات'])).toBe('certificates');
    expect(detectDataset('Sheet1', ['foo', 'bar'])).toBeNull();
  });

  it("every template's own headers map back to every field", () => {
    for (const d of DATASET_LIST) {
      const m = suggestMapping(d.key, d.fields.map((f) => f.label));
      expect(m, d.key).toEqual(Object.fromEntries(d.fields.map((f, i) => [f.key, i])));
    }
  });

  it('normalisation matches the database rules for names', () => {
    expect(normalizeName('  قَهوةٌ   الصباح ')).toBe('قهوه الصباح');
    expect(normalizeName('إنستاباي')).toBe(normalizeName('انستاباي'));
    expect(normalizeHeader('Weight (g)')).toBe('weight');
  });
});

describe('cell parsing', () => {
  it('dates: ISO, day-first, month names, Excel serials; invalid dates rejected', () => {
    expect(value(parseDateCell('2026-10-01'))).toBe('2026-10-01');
    expect(value(parseDateCell('2026/10/01 00:00:00'))).toBe('2026-10-01');
    expect(value(parseDateCell('05/09/2026'))).toBe('2026-09-05');
    expect(value(parseDateCell('٠٥/٠٩/٢٠٢٦'))).toBe('2026-09-05');
    expect(value(parseDateCell('5-9-26'))).toBe('2026-09-05');
    expect(value(parseDateCell('1 Oct 2026'))).toBe('2026-10-01');
    expect(value(parseDateCell('October 1, 2026'))).toBe('2026-10-01');
    expect(value(parseDateCell('1 أكتوبر 2026'))).toBe('2026-10-01');
    expect(value(parseDateCell('46296'))).toBe('2026-10-01');
    const swapped = parseDateCell('09/25/2026');
    expect(swapped).toMatchObject({ ok: true, value: '2026-09-25' });
    expect((swapped as { warning?: string }).warning).toMatch(/شهر\/يوم/);
    for (const bad of ['2026-02-30', '32/01/2026', 'yesterday', '2026-13-01']) expect(parseDateCell(bad).ok, bad).toBe(false);
    expect(excelSerialToIso(1)).toBe('1900-01-01');
    expect(excelSerialToIso(61)).toBe('1900-03-01');
  });

  it('amounts: separators, currency, Arabic digits, negatives; text rejected', () => {
    const cases: [string, string][] = [
      ['1,250.50', '1250.50'],
      ['1.250,50', '1250.50'],
      ['1250,5', '1250.5'],
      ['١٬٢٥٠٫٥٠', '1250.50'],
      ['EGP 1,250', '1250'],
      ['1250 ج.م', '1250'],
      ['1250 جنيه', '1250'],
      ['(300)', '-300'],
      ['300-', '-300'],
      ['-0', '0'],
      ['007', '7'],
    ];
    for (const [input, out] of cases) expect(value(parseAmountCell(input)), input).toBe(out);
    for (const bad of ['abc', '12a', '1,2,3.4.5', '']) expect(parseAmountCell(bad).ok, bad).toBe(false);
  });

  it('enums accept English values and Arabic labels', () => {
    expect(value(parseEnumCell('Income', TX_TYPE_WORDS, 'x'))).toBe('income');
    expect(value(parseEnumCell('مصروفات', TX_TYPE_WORDS, 'x'))).toBe('expense');
    expect(value(parseEnumCell('حساب بنكي', WALLET_TYPE_WORDS, 'x'))).toBe('bank');
    expect(value(parseEnumCell('محفظة إلكترونية', WALLET_TYPE_WORDS, 'x'))).toBe('e_wallet');
    expect(parseEnumCell('تحويل', TX_TYPE_WORDS, 'x').ok).toBe(false);
  });
});

describe('export ranges', () => {
  it('resolves presets against today', () => {
    expect(resolveExportRange('this_month', '2026-10-06')).toMatchObject({ from: '2026-10-01', to: '2026-10-31' });
    expect(resolveExportRange('last_month', '2026-03-15')).toMatchObject({ from: '2026-02-01', to: '2026-02-28' });
    expect(resolveExportRange('last_month', '2026-01-10')).toMatchObject({ from: '2025-12-01', to: '2025-12-31' });
    expect(resolveExportRange('this_year', '2026-10-06')).toMatchObject({ from: '2026-01-01', to: '2026-12-31' });
    expect(resolveExportRange('last_year', '2026-10-06')).toMatchObject({ from: '2025-01-01', to: '2025-12-31' });
    expect(resolveExportRange('all', '2026-10-06')).toMatchObject({ from: null, to: null });
    expect(resolveExportRange('custom', '2026-10-06', '2026-01-05', '2026-02-07')).toMatchObject({ from: '2026-01-05', to: '2026-02-07' });
  });
});

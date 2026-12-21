import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { today } from '@pfm/shared';
import * as XLSX from 'xlsx';
import { DEFAULT_RATE_LIMITS } from '../src/lib/rate-limit';
import { type TestContext, type TestContextOptions, type TestUser, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext;
async function open(options?: TestContextOptions) {
  ctx = await createTestContext(options);
  // Seeded wallets open this month; a wallet opened earlier takes the historical rows.
  await createWallet(ctx, 'البنك الأهلي', '50000.00', '2025-01-01');
  await createWallet(ctx, 'محفظة قديمة', '0.00', '2025-01-01');
}
beforeEach(() => open());
afterEach(() => ctx.close());

const BOM = '﻿';
const csv = (lines: string[]) => Buffer.from(BOM + lines.join('\r\n'), 'utf8');

const as = (u: TestUser) => ({
  get: (url: string) => ctx.request('GET', url, undefined, u.cookie),
  post: (url: string, body: unknown = {}) => ctx.request('POST', url, body, u.cookie),
});

async function analyze(file: Buffer, fileName: string, u: TestUser = ctx.user) {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/imports/analyze?fileName=${encodeURIComponent(fileName)}`,
    payload: file,
    headers: { cookie: u.cookie, 'content-type': 'application/octet-stream' },
  });
  return { status: res.statusCode, body: res.json() };
}

interface Analysis {
  file: { name: string; type: 'csv' | 'xlsx' | 'xls'; size: number; hash: string };
  sheets: { name: string; headers: string[]; rows: { row: number; cells: string[] }[]; suggestedDataset: string | null; tooManyRows: boolean }[];
  previousImports: unknown[];
}

/** Analyse → suggested mapping (as the web app does) → preview / commit body. */
async function prepare(file: Buffer, fileName: string, dataset?: string, u: TestUser = ctx.user) {
  const a = await analyze(file, fileName, u);
  expect(a.status, JSON.stringify(a.body)).toBe(200);
  const analysis = a.body.data as Analysis;
  const sheet = analysis.sheets[0]!;
  const ds = dataset ?? sheet.suggestedDataset!;
  const { suggestMapping } = await import('@pfm/shared');
  const mapping = suggestMapping(ds as never, sheet.headers);
  return { analysis, sheet, body: { dataset: ds, mapping, rows: sheet.rows, options: { duplicates: 'skip', createMissing: false, mode: 'atomic' } } };
}

const commitBody = (p: Awaited<ReturnType<typeof prepare>>, extra: Record<string, unknown> = {}) => ({
  ...p.body,
  file: p.analysis.file,
  sheetName: p.sheet.name,
  ...extra,
});

const TX_CSV = [
  'التاريخ,الوصف,المبلغ,النوع,التصنيف,الحساب',
  '2026-09-01,مرتب سبتمبر,25000,دخل,مرتب,البنك الأهلي',
  '2026-09-02,بقالة وخضار,"1,200.50",مصروف,أكل,البنك الأهلي',
  '05/09/2026,قهوة الصباح,٤٥,مصروف,قهوة,محفظة قديمة',
  '2026-09-06,بنزين,-300,,بنزين,البنك الأهلي',
];

// ---------------------------------------------------------------- import: happy paths

describe('CSV import', () => {
  it('detects the dataset and Arabic headers, previews, imports and records history', async () => {
    const p = await prepare(csv(TX_CSV), 'transactions_september.csv');
    expect(p.sheet.suggestedDataset).toBe('transactions');
    expect(p.body.mapping).toEqual({ date: 0, description: 1, amount: 2, type: 3, category: 4, wallet: 5, notes: null, currency: null });

    const preview = (await ctx.post('/api/imports/preview', p.body)).body.data;
    expect(preview).toMatchObject({ total: 4, errors: 0, duplicates: 0, toImport: 4 });
    // Thousands separator, Arabic-Indic digits, day-first date, negative amount = expense.
    expect(preview.rows[1].values.amount).toBe('1200.50');
    expect(preview.rows[2].values).toMatchObject({ date: '2026-09-05', amount: '45.00' });
    expect(preview.rows[3]).toMatchObject({ status: 'warning', values: { type: 'مصروف' } });

    // Nothing is written by the preview.
    expect((await ctx.get('/api/expenses?from=2026-09-01&to=2026-09-30')).body.data.total).toBe(0);

    const res = await ctx.post('/api/imports', commitBody(p));
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'completed', total: 4, imported: 4, skipped: 0, failed: 0 });

    const expenses = (await ctx.get('/api/expenses?from=2026-09-01&to=2026-09-30&sortDir=asc')).body.data.items;
    expect(expenses.map((e: { description: string; amount: string }) => [e.description, e.amount])).toEqual([
      ['بقالة وخضار', '1200.50'],
      ['قهوة الصباح', '45.00'],
      ['بنزين', '300.00'],
    ]);
    const income = (await ctx.get('/api/income?from=2026-09-01&to=2026-09-30')).body.data.items;
    expect(income).toHaveLength(1);
    expect(income[0]).toMatchObject({ amount: '25000.00', description: 'مرتب سبتمبر' });

    const history = (await ctx.get('/api/imports')).body.data;
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ fileName: 'transactions_september.csv', fileType: 'csv', dataset: 'transactions', rowsTotal: 4, rowsImported: 4, rowsSkipped: 0, rowsFailed: 0, status: 'completed', canUndo: true });
  });

  it('the same file again: recognised, every row is a duplicate and nothing is added (default: skip)', async () => {
    const first = await prepare(csv(TX_CSV), 'tx.csv');
    await ctx.post('/api/imports', commitBody(first));

    const again = await prepare(csv(TX_CSV), 'tx-copy.csv');
    expect(again.analysis.previousImports).toHaveLength(1);
    const preview = (await ctx.post('/api/imports/preview', again.body)).body.data;
    expect(preview).toMatchObject({ total: 4, duplicates: 4, toImport: 0 });
    const res = (await ctx.post('/api/imports', commitBody(again))).body.data;
    expect(res).toMatchObject({ imported: 0, skipped: 4, status: 'completed' });
    expect((await ctx.get('/api/expenses?from=2026-09-01&to=2026-09-30')).body.data.total).toBe(3);
  });

  it('duplicates: import anyway, or review (only the chosen rows)', async () => {
    const first = await prepare(csv(TX_CSV), 'tx.csv');
    await ctx.post('/api/imports', commitBody(first));
    const again = await prepare(csv(TX_CSV), 'tx.csv');

    const reviewed = (await ctx.post('/api/imports', commitBody(again, { options: { duplicates: 'review', createMissing: false, mode: 'atomic' }, forceRows: [3] }))).body.data;
    expect(reviewed).toMatchObject({ imported: 1, skipped: 3 });
    const all = (await ctx.post('/api/imports', commitBody(again, { options: { duplicates: 'import', createMissing: false, mode: 'atomic' } }))).body.data;
    expect(all).toMatchObject({ imported: 4, skipped: 0 });
    expect((await ctx.get('/api/expenses?from=2026-09-01&to=2026-09-30')).body.data.total).toBe(3 + 1 + 3);
  });

  it('two genuinely identical rows in a new file are both imported (with a warning), not treated as duplicates', async () => {
    const p = await prepare(csv(['التاريخ,المبلغ,التصنيف,المحفظة,الوصف', '2026-09-03,50,أكل,البنك الأهلي,ساندوتش', '2026-09-03,50,أكل,البنك الأهلي,ساندوتش']), 'e.csv', 'expenses');
    const preview = (await ctx.post('/api/imports/preview', p.body)).body.data;
    expect(preview).toMatchObject({ duplicates: 0, toImport: 2, warnings: 1 });
    expect((await ctx.post('/api/imports', commitBody(p))).body.data.imported).toBe(2);
  });

  it('decodes a Windows-1256 (legacy Arabic Excel) CSV', async () => {
    const text = 'التاريخ,المبلغ,التصنيف,المحفظة,الوصف\r\n2026-09-03,75,شرب,البنك الأهلي,عصير قصب';
    const win1256 = Buffer.from([...text].map((ch) => {
      const table: Record<string, number> = { ا: 0xc7, ل: 0xe1, ت: 0xca, ر: 0xd1, ي: 0xed, خ: 0xce, م: 0xe3, ب: 0xc8, غ: 0xdb, ص: 0xd5, ن: 0xe4, ف: 0xdd, ح: 0xcd, ظ: 0xd9, ة: 0xc9, ه: 0xe5, و: 0xe6, ع: 0xda, ق: 0xde, ش: 0xd4, ك: 0xdf, ء: 0xc1, أ: 0xc3, إ: 0xc5, ى: 0xec, ج: 0xcc, د: 0xcf, س: 0xd3, ز: 0xd2, ط: 0xd8, ض: 0xd6, ذ: 0xd0, ث: 0xcb, ئ: 0xc6, ؤ: 0xc4, آ: 0xc2 };
      return table[ch] ?? ch.charCodeAt(0);
    }));
    const p = await prepare(win1256, 'legacy.csv', 'expenses');
    expect(p.sheet.headers[0]).toBe('التاريخ');
    const preview = (await ctx.post('/api/imports/preview', p.body)).body.data;
    expect(preview.rows[0]).toMatchObject({ status: 'valid', values: { description: 'عصير قصب', category: 'شرب' } });
  });
});

describe('Excel import', () => {
  it('XLSX with English headers, real date cells and numbers', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Bank export');
    ws.addRow(['Transaction Date', 'Details', 'Value', 'Type', 'Category', 'Account']);
    ws.addRow([new Date(Date.UTC(2026, 8, 10)), 'Freelance project', 3000.5, 'income', 'فريلانس', 'البنك الأهلي']);
    ws.addRow([new Date(Date.UTC(2026, 8, 11)), 'Coffee', 0.1 + 0.2, 'expense', 'قهوة', 'البنك الأهلي']);
    ws.getColumn(1).numFmt = 'dd/mm/yyyy';
    const p = await prepare(Buffer.from(await wb.xlsx.writeBuffer()), 'bank.xlsx');
    expect(p.sheet.suggestedDataset).toBe('transactions');
    expect(p.sheet.rows[0]!.cells.slice(0, 3)).toEqual(['2026-09-10', 'Freelance project', '3000.5']);
    // Float noise from Excel (0.30000000000000004) is not carried into the amount.
    expect(p.sheet.rows[1]!.cells[2]).toBe('0.3');
    const res = (await ctx.post('/api/imports', commitBody(p))).body.data;
    expect(res).toMatchObject({ imported: 2, failed: 0 });
  });

  it('XLS (Excel 97-2003) workbooks are read too', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['التاريخ', 'المبلغ', 'مصدر الدخل', 'المحفظة'], ['2026-09-01', 1500, 'من الأهل', 'البنك الأهلي']]), 'الدخل');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xls' }) as Buffer;
    const p = await prepare(buf, 'old.xls');
    expect(p.sheet.suggestedDataset).toBe('income');
    expect((await ctx.post('/api/imports', commitBody(p))).body.data.imported).toBe(1);
  });

  it('gold, certificates, accounts, categories and income sources import through their own rules', async () => {
    const cases: [string, string[]][] = [
      ['gold', ['تاريخ الشراء,العيار,الوزن بالجرام,سعر الشراء,سعر الجرام وقت الشراء', '2026-08-01,21,5,24500,4700', '2026-08-02,عيار 24,2.5,11000,']],
      ['certificates', ['رقم الشهادة,البنك,قيمة الشهادة,العائد السنوي %,تاريخ الاستحقاق,المدة بالسنوات', 'C-100,البنك الأهلي,100000,27,2029-03-15,3']],
      // An account of type «بطاقة» imports with zero or more (P1·S3: only a credit card's own ledger starts below zero).
      ['accounts', ['الاسم,النوع,الرصيد الافتتاحي,تاريخ الرصيد الافتتاحي', 'بنك مصر,حساب بنكي,15000,2026-01-01', 'بطاقة مسبقة الدفع,بطاقة,500,2026-01-01']],
      ['categories', ['الاسم,النوع,الميزانية الشهرية', 'مواصلات,أساسي,1500', 'ترفيه,نمط حياة,']],
      ['income_sources', ['الاسم,النوع,الدخل الشهري المتوقع', 'إيجار الشقة,إيجار,4000']],
    ];
    for (const [dataset, lines] of cases) {
      const p = await prepare(csv(lines), `${dataset}.csv`, dataset);
      const res = (await ctx.post('/api/imports', commitBody(p))).body.data;
      expect(res, dataset).toMatchObject({ status: 'completed', imported: lines.length - 1, failed: 0 });
    }
    const gold = (await ctx.get('/api/gold')).body.data.transactions;
    expect(gold.map((g: { karat: number; weightGrams: string }) => [g.karat, g.weightGrams]).sort()).toEqual([[21, '5.000'], [24, '2.500']]);
    const cert = (await ctx.get('/api/certificates')).body.data.certificates[0];
    expect(cert).toMatchObject({ certificateNumber: 'C-100', issueDate: '2026-03-15', returnsCount: 12 });
    expect((await ctx.get('/api/wallets')).body.data.map((w: { name: string }) => w.name)).toEqual(expect.arrayContaining(['بنك مصر', 'بطاقة مسبقة الدفع']));
  });

  it('an account can’t start below zero, a «بطاقة» one included: a credit card is added from the cards page (P1·S3)', async () => {
    const p = await prepare(csv(['الاسم,النوع,الرصيد الافتتاحي,تاريخ الرصيد الافتتاحي', 'بطاقة الائتمان,بطاقة,-2000,2026-01-01', 'كاش البيت,نقدي,300,2026-01-01']), 'accounts.csv', 'accounts');
    const preview = (await ctx.post('/api/imports/preview', p.body)).body.data;
    expect(preview).toMatchObject({ total: 2, errors: 1, toImport: 1 });
    const row = preview.rows.find((r: { row: number }) => r.row === 2);
    expect(row.status).toBe('error');
    expect(row.messages.map((m: { text: string }) => m.text).join(' | ')).toMatch(/لا يمكن أن يكون سالباً إلا لبطاقات الائتمان/);
  });
});

// ---------------------------------------------------------------- import: validation

describe('validation before anything is written', () => {
  it('rejects unsupported, mismatched, empty and malformed files with clear messages', async () => {
    const cases: [Buffer, string, RegExp][] = [
      [Buffer.from('hello'), 'notes.txt', /نوع الملف غير مدعوم/],
      [csv(TX_CSV), 'fake.xlsx', /لا يطابق امتداده/],
      [Buffer.alloc(0), 'empty.csv', /الملف فارغ/],
      [Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('garbage-not-a-zip')]), 'broken.xlsx', /تعذرت قراءة الملف|لم يتم العثور/],
      [csv(['التاريخ,المبلغ,التصنيف,المحفظة']), 'headers-only.csv', /أسماء الأعمدة فقط/],
      [csv(['', '', '']), 'blank.csv', /لم يتم العثور على بيانات/],
    ];
    for (const [buf, name, msg] of cases) {
      const res = await analyze(buf, name);
      expect(res.status, name).toBe(400);
      expect(res.body.error.message, name).toMatch(msg);
    }
    const big = await analyze(Buffer.alloc(4 * 1024 * 1024 + 10, 0x41), 'big.csv');
    expect(big.status).toBe(413);
  });

  it('a required column that is not mapped is a request error', async () => {
    const p = await prepare(csv(['التاريخ,الوصف', '2026-09-01,x']), 'x.csv', 'expenses');
    const res = await ctx.post('/api/imports/preview', p.body);
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.fields)).toEqual(expect.arrayContaining(['mapping.amount', 'mapping.category', 'mapping.wallet']));
  });

  it('row errors: dates, amounts, unknown account / category, type — each row says why', async () => {
    const p = await prepare(
      csv([
        'التاريخ,الوصف,المبلغ,النوع,التصنيف,الحساب',
        '2026-13-45,تاريخ خاطئ,100,مصروف,أكل,البنك الأهلي',
        '2026-09-02,مبلغ خاطئ,abc,مصروف,أكل,البنك الأهلي',
        '2026-09-03,ثلاث منازل,10.555,مصروف,أكل,البنك الأهلي',
        '2026-09-04,حساب غير موجود,100,مصروف,أكل,حساب وهمي',
        '2026-09-05,نوع خاطئ,100,تحويل,أكل,البنك الأهلي',
        '2026-09-06,تصنيف غير موجود,100,مصروف,هدايا,البنك الأهلي',
        '2025-06-01,قبل الرصيد الافتتاحي,100,مصروف,أكل,كاش',
        '2026-09-07,صالح,100,مصروف,أكل,البنك الأهلي',
      ]),
      'errors.csv',
    );
    const preview = (await ctx.post('/api/imports/preview', p.body)).body.data;
    expect(preview).toMatchObject({ total: 8, errors: 7, toImport: 1 });
    const msg = (row: number) => preview.rows.find((r: { row: number }) => r.row === row).messages.map((m: { text: string }) => m.text).join(' | ');
    expect(msg(2)).toMatch(/تاريخ غير صالح/);
    expect(msg(3)).toMatch(/المبلغ يجب أن يكون رقماً/);
    expect(msg(4)).toMatch(/منزلتين عشريتين/);
    expect(msg(5)).toMatch(/المحفظة "حساب وهمي" غير موجودة/);
    expect(msg(6)).toMatch(/النوع يجب أن يكون دخل أو مصروف/);
    expect(msg(7)).toMatch(/"هدايا" غير موجود/);
    expect(msg(8)).toMatch(/قبل تاريخ رصيدها الافتتاحي/);

    // "Import valid records": only the valid row is written; the rest are reported.
    const res = (await ctx.post('/api/imports', commitBody(p))).body.data;
    expect(res).toMatchObject({ imported: 1, failed: 7, status: 'partial' });
    expect(res.failures.map((f: { row: number }) => f.row)).toEqual([2, 3, 4, 5, 6, 7, 8]);

    // Error report (CSV + Excel) for the batch.
    const report = await ctx.inject({ method: 'GET', url: `/api/imports/${res.batchId}/error-report?format=csv` });
    expect(report.headers['content-type']).toContain('text/csv');
    expect(report.body.startsWith(BOM)).toBe(true);
    expect(report.body).toContain('رقم الصف');
    expect(report.body).toContain('المحفظة ""حساب وهمي"" غير موجودة'); // CSV-escaped quotes
    const xlsx = await ctx.inject({ method: 'GET', url: `/api/imports/${res.batchId}/error-report?format=xlsx` });
    const rows = XLSX.utils.sheet_to_json<unknown[]>(XLSX.read(xlsx.rawPayload).Sheets['تقرير الأخطاء']!, { header: 1 });
    expect(rows).toHaveLength(8);
  });

  it('missing categories are created only when asked, and the import can be undone completely', async () => {
    const lines = ['التاريخ,المبلغ,التصنيف,المحفظة,الوصف', '2026-09-01,200,هدايا,البنك الأهلي,هدية عيد ميلاد', '2026-09-02,90,مواصلات,البنك الأهلي,أوبر'];
    const p = await prepare(csv(lines), 'new-cats.csv', 'expenses');
    expect((await ctx.post('/api/imports/preview', p.body)).body.data).toMatchObject({ errors: 2, missing: { categories: ['هدايا', 'مواصلات'] } });
    const opts = { duplicates: 'skip', createMissing: true, mode: 'atomic' };
    expect((await ctx.post('/api/imports/preview', { ...p.body, options: opts })).body.data).toMatchObject({ errors: 0, warnings: 2 });
    const res = (await ctx.post('/api/imports', commitBody(p, { options: opts }))).body.data;
    expect(res).toMatchObject({ imported: 2, createdCategories: ['هدايا', 'مواصلات'] });

    const undo = await ctx.post(`/api/imports/${res.batchId}/undo`, {});
    expect(undo.status).toBe(200);
    expect(undo.body.data).toMatchObject({ status: 'undone', canUndo: false });
    const cats = (await ctx.get('/api/categories')).body.data.map((c: { name: string }) => c.name);
    expect(cats).not.toContain('هدايا');
    expect((await ctx.get('/api/expenses?from=2026-09-01&to=2026-09-30')).body.data.total).toBe(0);
    expect((await ctx.post(`/api/imports/${res.batchId}/undo`, {})).status).toBe(409);
  });
});

// ---------------------------------------------------------------- atomicity & undo

describe('atomic import, partial import and undo', () => {
  /** A database rule the preview can't see (simulates an unexpected failure on one row). */
  async function failOnDescription(text: string) {
    await ctx.rawDb.exec(`
      CREATE FUNCTION test_fail() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.description = '${text}' THEN RAISE EXCEPTION 'simulated' USING ERRCODE = '23514'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_fail BEFORE INSERT ON expense_transactions FOR EACH ROW EXECUTE FUNCTION test_fail();`);
  }
  const lines = ['التاريخ,المبلغ,التصنيف,المحفظة,الوصف', '2026-09-01,10,أكل,البنك الأهلي,أول', '2026-09-02,20,أكل,البنك الأهلي,يفشل', '2026-09-03,30,أكل,البنك الأهلي,ثالث'];

  it('atomic (default): one failing row → nothing is saved, the batch is recorded as failed', async () => {
    await failOnDescription('يفشل');
    const p = await prepare(csv(lines), 'atomic.csv', 'expenses');
    const res = await ctx.post('/api/imports', commitBody(p));
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'failed', imported: 0, failed: 3 });
    expect(res.body.data.errorMessage).toMatch(/لم يُستورد أي سجل/);
    expect((await ctx.get('/api/expenses?from=2026-09-01&to=2026-09-30')).body.data.total).toBe(0);
    expect((await ctx.get('/api/imports')).body.data[0]).toMatchObject({ status: 'failed', rowsImported: 0, canUndo: false });
  });

  it('partial (when chosen): the failing row is reported, the others are kept', async () => {
    await failOnDescription('يفشل');
    const p = await prepare(csv(lines), 'partial.csv', 'expenses');
    const res = (await ctx.post('/api/imports', commitBody(p, { options: { duplicates: 'skip', createMissing: false, mode: 'partial' } }))).body.data;
    expect(res).toMatchObject({ status: 'partial', imported: 2, failed: 1, failures: [{ row: 3 }] });
    const items = (await ctx.get('/api/expenses?from=2026-09-01&to=2026-09-30&sortDir=asc')).body.data.items;
    expect(items.map((e: { description: string }) => e.description)).toEqual(['أول', 'ثالث']);
  });

  it('undo removes only the imported rows (records that existed before stay)', async () => {
    const before = await ctx.post('/api/expenses', { date: '2026-09-01', amount: '10', walletId: (await ctx.get('/api/wallets')).body.data.find((w: { name: string }) => w.name === 'البنك الأهلي').id, categoryId: (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'أكل').id, description: 'أول' });
    expect(before.status).toBe(201);
    const p = await prepare(csv(lines), 'u.csv', 'expenses');
    // Row 2 duplicates the manual record and is skipped; the other two are imported.
    const res = (await ctx.post('/api/imports', commitBody(p))).body.data;
    expect(res).toMatchObject({ imported: 2, skipped: 1 });
    await ctx.post(`/api/imports/${res.batchId}/undo`, {});
    const items = (await ctx.get('/api/expenses?from=2026-09-01&to=2026-09-30')).body.data.items;
    expect(items.map((e: { id: number }) => e.id)).toEqual([before.body.data.id]);
  });

  it('undo is refused (nothing changes) when later activity depends on the imported records', async () => {
    const p = await prepare(csv(['الاسم,النوع,الرصيد الافتتاحي,تاريخ الرصيد الافتتاحي', 'حساب جديد,حساب بنكي,100,2026-01-01']), 'w.csv', 'accounts');
    const res = (await ctx.post('/api/imports', commitBody(p))).body.data;
    const wallet = (await ctx.get('/api/wallets')).body.data.find((w: { name: string }) => w.name === 'حساب جديد');
    await ctx.post('/api/income', { date: '2026-09-01', amount: '5', walletId: wallet.id, incomeSourceId: (await ctx.get('/api/income-sources')).body.data[0].id });
    const undo = await ctx.post(`/api/imports/${res.batchId}/undo`, {});
    expect(undo.status).toBe(409);
    expect(undo.body.error.message).toMatch(/لا يمكن التراجع/);
    expect((await ctx.get('/api/wallets')).body.data.some((w: { name: string }) => w.name === 'حساب جديد')).toBe(true);
    expect((await ctx.get('/api/imports')).body.data[0].status).toBe('completed');
  });
});

describe('large files', () => {
  it('5,000 rows preview and import in bulk; more than 5,000 rows are flagged', async () => {
    const lines = ['التاريخ,المبلغ,التصنيف,المحفظة,الوصف'];
    for (let i = 0; i < 5000; i++) lines.push(`2026-09-${String((i % 28) + 1).padStart(2, '0')},${(i % 500) + 1}.25,أكل,البنك الأهلي,عملية رقم ${i}`);
    const started = Date.now();
    const p = await prepare(csv(lines), 'big.csv', 'expenses');
    expect(p.sheet.tooManyRows).toBe(false);
    const res = (await ctx.post('/api/imports', commitBody(p))).body.data;
    expect(res).toMatchObject({ imported: 5000, failed: 0 });
    expect(Date.now() - started).toBeLessThan(60_000);
    expect((await ctx.get('/api/expenses?from=2026-09-01&to=2026-09-30')).body.data.total).toBe(5000);

    const over = await analyze(csv([...lines, '2026-09-01,1,أكل,البنك الأهلي,زيادة']), 'over.csv');
    expect(over.body.data.sheets[0]).toMatchObject({ tooManyRows: true });
    expect(over.body.data.sheets[0].rows).toHaveLength(5000);
  }, 120_000);
});

describe('templates', () => {
  it('every dataset has an Excel and a CSV template: the import headers, then one example row (typed in Excel)', async () => {
    const { DATASET_LIST, templateExampleRow } = await import('@pfm/shared');
    for (const d of DATASET_LIST) {
      const example = templateExampleRow(d.key);
      expect(example.some(Boolean), d.key).toBe(true);
      const c = await ctx.inject({ method: 'GET', url: `/api/imports/templates/${d.key}?format=csv` });
      expect(c.statusCode).toBe(200);
      expect(c.body).toBe(`${BOM}${d.fields.map((f) => f.label).join(',')}\r\n${example.join(',')}\r\n`);
      const x = await ctx.inject({ method: 'GET', url: `/api/imports/templates/${d.key}` });
      expect(x.headers['content-type']).toContain('spreadsheetml');
      const wb = XLSX.read(x.rawPayload);
      // No separate examples sheet (a user could pick it and import the examples): the example is row 2 of the data sheet.
      expect(wb.SheetNames).toEqual([expect.any(String), 'القوائم', 'تعليمات']);
      const ej = new ExcelJS.Workbook();
      await ej.xlsx.load(x.rawPayload as unknown as ArrayBuffer);
      const row2 = ej.worksheets[0]!.getRow(2);
      d.fields.forEach((f, i) => {
        const v = row2.getCell(i + 1).value;
        if (example[i] === '') expect(v ?? null, `${d.key}.${f.key}`).toBeNull();
        else if (f.kind === 'date') expect((v as Date).toISOString().slice(0, 10), `${d.key}.${f.key}`).toBe(example[i]);
        else if (['money', 'signedMoney', 'grams', 'rate', 'years', 'karat', 'exchangeRate'].includes(f.kind)) expect(v, `${d.key}.${f.key}`).toBe(Number(example[i]));
        else expect(v, `${d.key}.${f.key}`).toBe(example[i]);
      });
      expect(row2.getCell(1).font?.italic).toBe(true);
      expect(String(row2.getCell(1).note)).toContain('مثال');

      // Downloaded and uploaded as is: only the example, which is not data — a clear message, nothing imported.
      for (const [file, name] of [[Buffer.from(x.rawPayload), `t-${d.key}.xlsx`], [Buffer.from(c.rawPayload), `t-${d.key}.csv`]] as const) {
        const res = await analyze(file, name);
        expect(res.status, name).toBe(400);
        expect(res.body.error.message, name).toMatch(/صف المثال فقط/);
      }
    }
  });

  it('a filled template imports without its example row; an example written over is data like any other', async () => {
    const x = await ctx.inject({ method: 'GET', url: '/api/imports/templates/expenses' });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.rawPayload as unknown as ArrayBuffer);
    expect(wb.getWorksheet('القوائم')!.getColumn(1).values).toEqual(expect.arrayContaining(['البنك الأهلي', 'كاش']));
    // Rows added under the example (the example itself stays).
    const data = wb.worksheets[0]!;
    data.addRow([new Date(Date.UTC(2026, 8, 15)), 99, 'أكل', 'البنك الأهلي', 'من القالب']);
    data.addRow([new Date(Date.UTC(2026, 8, 16)), 40, 'أكل', 'البنك الأهلي', 'من القالب 2']);
    const p = await prepare(Buffer.from(await wb.xlsx.writeBuffer()), 'template.xlsx');
    expect(p.sheet.suggestedDataset).toBe('expenses');
    expect((p.sheet as { exampleRow?: number | null }).exampleRow).toBe(2);
    expect(p.sheet.rows.map((r) => r.row)).toEqual([3, 4]);
    expect((await ctx.post('/api/imports', commitBody(p))).body.data.imported).toBe(2);

    // The example row written over (only its amount changed): it is the user's data and imports.
    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.load(x.rawPayload as unknown as ArrayBuffer);
    const sheet2 = wb2.worksheets[0]!;
    sheet2.getCell(2, 2).value = 150;
    sheet2.getCell(2, 4).value = 'البنك الأهلي';
    const p2 = await prepare(Buffer.from(await wb2.xlsx.writeBuffer()), 'over.xlsx');
    expect((p2.sheet as { exampleRow?: number | null }).exampleRow).toBeNull();
    expect(p2.sheet.rows.map((r) => r.row)).toEqual([2]);

    // CSV template with a row added under the example.
    const c = await ctx.inject({ method: 'GET', url: '/api/imports/templates/expenses?format=csv' });
    const p3 = await prepare(Buffer.from(`${c.body}2026-09-20,75,أكل,البنك الأهلي,من CSV\r\n`, 'utf8'), 'template.csv');
    expect((p3.sheet as { exampleRow?: number | null }).exampleRow).toBe(2);
    expect(p3.sheet.rows.map((r) => r.cells[1])).toEqual(['75']);

    // A file that is not the template is never touched, even if a row looks like an example.
    const other = await analyze(csv(['التاريخ,المبلغ,التصنيف,المحفظة', '2026-10-01,1200,أكل,كاش']), 'mine.csv');
    expect(other.body.data.sheets[0].rows).toHaveLength(1);
    expect(other.body.data.sheets[0].exampleRow).toBeNull();
  });
});

// ---------------------------------------------------------------- export

async function seedData() {
  const p = await prepare(csv(TX_CSV), 'seed.csv');
  await ctx.post('/api/imports', commitBody(p));
  await ctx.post('/api/expenses', { date: '2026-07-15', amount: '80', walletId: (await ctx.get('/api/wallets')).body.data.find((w: { name: string }) => w.name === 'البنك الأهلي').id, categoryId: (await ctx.get('/api/categories')).body.data.find((c: { name: string }) => c.name === 'شرب').id, description: 'مشروب يوليو' });
  await ctx.post('/api/gold', { date: '2026-08-01', karat: 21, weightGrams: '5', purchasePrice: '24500' });
  await ctx.post('/api/certificates', { certificateNumber: 'EXP-1', principal: '100000', annualRatePercent: '27', maturityDate: '2029-03-15', durationYears: 3, bankName: 'البنك الأهلي' });
}

const download = (url: string, u: TestUser = ctx.user) => ctx.app.inject({ method: 'GET', url, headers: { cookie: u.cookie } });

describe('export', () => {
  it('Excel: summary + one RTL sheet per dataset, typed cells, Arabic preserved', async () => {
    await seedData();
    const res = await download('/api/exports?format=xlsx&scope=everything&range=all');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="finance-everything-all-\d{4}-\d{2}-\d{2}\.xlsx"/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.rawPayload as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['الملخص', 'المعاملات', 'الدخل', 'المصروفات', 'التحويلات', 'الذهب', 'الشهادات البنكية', 'السلف (أموال لك)', 'الديون (أموال عليك)', 'المحافظ والحسابات', 'تصنيفات المصروفات', 'مصادر الدخل', 'الأصول والممتلكات']);
    const expenses = wb.getWorksheet('المصروفات')!;
    expect(expenses.views[0]).toMatchObject({ rightToLeft: true, state: 'frozen', ySplit: 1 });
    expect(expenses.getRow(1).values).toEqual([undefined, 'التاريخ', 'المبلغ', 'التصنيف', 'المحفظة', 'الوصف', 'ملاحظات']);
    const row = expenses.getRow(2);
    expect(row.getCell(1).value).toEqual(new Date(Date.UTC(2026, 6, 15)));
    expect(row.getCell(2).value).toBe(80);
    expect(row.getCell(2).numFmt).toContain('ج.م');
    expect(row.getCell(5).value).toBe('مشروب يوليو');
    const summary = wb.getWorksheet('الملخص')!;
    const text = summary.getSheetValues().flat().filter(Boolean).map(String);
    expect(text).toEqual(expect.arrayContaining(['إجمالي الدخل', 'صافي الثروة', 'user.a@example.com']));
  });

  it('an exported sheet imports back unchanged (into another account)', async () => {
    await seedData();
    const res = await download('/api/exports?format=xlsx&scope=expenses&range=all');
    const b = await ctx.registerUser('user.b@example.com', testPhone());
    await ctx.request('POST', '/api/wallets', { name: 'البنك الأهلي', type: 'bank', openingBalance: '0', openingDate: '2025-01-01' }, b.cookie);
    await ctx.request('POST', '/api/wallets', { name: 'محفظة قديمة', type: 'cash', openingBalance: '0', openingDate: '2025-01-01' }, b.cookie);
    const a = await analyze(res.rawPayload, 'export.xlsx', b);
    const sheet = (a.body.data as Analysis).sheets.find((s) => s.name === 'المصروفات')!;
    expect(sheet.suggestedDataset).toBe('expenses');
    const { suggestMapping } = await import('@pfm/shared');
    const body = { dataset: 'expenses', mapping: suggestMapping('expenses', sheet.headers), rows: sheet.rows, options: { duplicates: 'skip', createMissing: false, mode: 'atomic' }, file: a.body.data.file, sheetName: sheet.name };
    const imported = await ctx.request('POST', '/api/imports', body, b.cookie);
    expect(imported.body.data).toMatchObject({ imported: 4, failed: 0 });
    const strip = (items: { date: string; amount: string; description: string }[]) => items.map((e) => [e.date, e.amount, e.description]).sort();
    const mine = (await ctx.get('/api/expenses?pageSize=100')).body.data.items;
    const theirs = (await ctx.request('GET', '/api/expenses?pageSize=100', undefined, b.cookie)).body.data.items;
    expect(strip(theirs)).toEqual(strip(mine));
  });

  it('CSV: one dataset → UTF-8 CSV with BOM; several → ZIP of CSVs', async () => {
    await seedData();
    const one = await download('/api/exports?format=csv&scope=income&range=all');
    expect(one.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(one.body).toBe(`${BOM}التاريخ,المبلغ,مصدر الدخل,المحفظة,الوصف,ملاحظات\r\n2026-09-01,25000.00,مرتب,البنك الأهلي,مرتب سبتمبر,\r\n`);
    const zip = await download('/api/exports?format=csv&scope=everything&range=all');
    expect(zip.headers['content-type']).toBe('application/zip');
    const files = await JSZip.loadAsync(zip.rawPayload);
    expect(Object.keys(files.files)).toEqual(['transactions.csv', 'income.csv', 'expenses.csv', 'transfers.csv', 'gold.csv', 'certificates.csv', 'loans.csv', 'debts.csv', 'accounts.csv', 'categories.csv', 'income-sources.csv', 'assets.csv']);
    const expenses = await files.file('expenses.csv')!.async('string');
    expect(expenses.startsWith(BOM)).toBe(true);
    expect(expenses).toContain('بقالة وخضار');
  });

  it('PDF: a real report document with the Arabic font embedded', async () => {
    await seedData();
    const res = await download('/api/exports?format=pdf&scope=everything&range=all');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    const pdf = res.rawPayload;
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.toString('latin1')).toContain('IBMPlexSansArabic');
    expect(pdf.length).toBeGreaterThan(20_000);
  });

  it('date filters and data filters', async () => {
    await seedData();
    const csvOf = async (qs: string) => (await download(`/api/exports?format=csv&${qs}`)).body;
    const sept = await csvOf('scope=expenses&range=custom&from=2026-09-01&to=2026-09-30');
    expect(sept).toContain('بقالة وخضار');
    expect(sept).not.toContain('مشروب يوليو');
    const july = await csvOf('scope=expenses&range=custom&from=2026-07-01&to=2026-07-31');
    expect(july.trim().split('\r\n')).toHaveLength(2);
    const bad = await download('/api/exports?format=csv&scope=expenses&range=custom&from=2026-09-30&to=2026-09-01');
    expect(bad.statusCode).toBe(400);
    // Scope = investments → gold + certificates only (plus the summary).
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await download('/api/exports?format=xlsx&scope=investments&range=this_year')).rawPayload as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['الملخص', 'الذهب', 'الشهادات البنكية']);
  });

  it('empty account: every format still produces a valid file', async () => {
    const b = await ctx.registerUser('empty@example.com', testPhone());
    for (const format of ['xlsx', 'csv', 'pdf']) {
      const res = await download(`/api/exports?format=${format}&scope=everything&range=this_month`, b);
      expect(res.statusCode, format).toBe(200);
      expect(res.rawPayload.length, format).toBeGreaterThan(100);
    }
  });

  it('large dataset (5,000 expenses) exports to Excel, CSV and PDF', async () => {
    const lines = ['التاريخ,المبلغ,التصنيف,المحفظة,الوصف'];
    for (let i = 0; i < 5000; i++) lines.push(`2026-08-${String((i % 28) + 1).padStart(2, '0')},${i + 1},أكل,البنك الأهلي,وصف عربي طويل للعملية رقم ${i}`);
    const p = await prepare(csv(lines), 'big.csv', 'expenses');
    await ctx.post('/api/imports', commitBody(p));
    const x = await download('/api/exports?format=xlsx&scope=expenses&range=all');
    expect(XLSX.utils.sheet_to_json(XLSX.read(x.rawPayload).Sheets['المصروفات']!)).toHaveLength(5000);
    const c = await download('/api/exports?format=csv&scope=expenses&range=all');
    expect(c.body.trim().split('\r\n')).toHaveLength(5001);
    const pdf = await download('/api/exports?format=pdf&scope=expenses&range=all');
    expect(pdf.statusCode).toBe(200);
  }, 180_000);
});

// ---------------------------------------------------------------- export: every module, scope, format and range

const created = async (p: Promise<{ status: number; body: { data: unknown } }>) => {
  const res = await p;
  expect([200, 201], JSON.stringify(res.body)).toContain(res.status);
  return res.body.data as { id: number };
};

/** A certificate whose return per payout has more than 2 decimals: 3,000 × 21.25% ÷ 4 = 159.375 (the app shows it exactly). */
const QUARTERLY_159_375 = { certificateNumber: 'Q-159', principal: '3000', annualRatePercent: '21.25', maturityDate: '2029-08-10', durationYears: 3, payoutFrequency: 'quarterly', bankName: 'بنك مصر' };

/** seedData + a 159.375 certificate, a transfer, a loan with a repayment, a debt and a gold sale. */
async function seedEveryModule(u: TestUser = ctx.user) {
  if (u === ctx.user) await seedData();
  const wallets = (await ctx.request('GET', '/api/wallets', undefined, u.cookie)).body.data as { id: number; name: string }[];
  const bank = wallets.find((w) => w.name === 'البنك الأهلي')!.id;
  const old = wallets.find((w) => w.name === 'محفظة قديمة')!.id;
  const post = (url: string, body: unknown) => created(ctx.request('POST', url, body, u.cookie));
  await post('/api/certificates', QUARTERLY_159_375);
  await post('/api/transfers', { date: '2026-09-03', amount: '1234.56', fromWalletId: bank, toWalletId: old, notes: 'تحويل للمحفظة القديمة' });
  const loan = await post('/api/loans', { date: '2026-09-04', borrowerName: 'أحمد علي', walletId: bank, principal: '1500.75' });
  await post(`/api/loans/${loan.id}/repayments`, { date: '2026-09-20', amount: '500.25', walletId: bank });
  await post('/api/debts', { date: '2026-09-05', lenderName: 'خالد السيد', walletId: bank, principal: '3000' });
  const piece = await post('/api/gold', { date: '2026-08-01', karat: 21, weightGrams: '4', purchasePrice: '19000' });
  await post('/api/gold/sales', { date: '2026-09-25', sourcePurchaseId: piece.id, weightGrams: '2', grossProceeds: '10000.50', saleFees: '100' });
}

const workbookOf = async (url: string, u: TestUser = ctx.user) => {
  const res = await download(url, u);
  expect(res.statusCode, `${url} → ${res.body.slice(0, 300)}`).toBe(200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.rawPayload as unknown as ArrayBuffer);
  return wb;
};
const zipOf = async (url: string, u: TestUser = ctx.user) => {
  const res = await download(url, u);
  expect(res.statusCode, `${url} → ${res.body.slice(0, 300)}`).toBe(200);
  expect(res.headers['content-type']).toBe('application/zip');
  return JSZip.loadAsync(res.rawPayload);
};
/** Data rows of a sheet as objects keyed by header. */
const sheetRows = (wb: ExcelJS.Workbook, name: string) => {
  const ws = wb.getWorksheet(name)!;
  expect(ws, name).toBeDefined();
  const headers = (ws.getRow(1).values as unknown[]).slice(1).map(String);
  const rows: Record<string, unknown>[] = [];
  ws.eachRow((row, n) => {
    if (n > 1) rows.push(Object.fromEntries(headers.map((h, i) => [h, row.getCell(i + 1).value])));
  });
  return rows;
};

/** Sheet titles and CSV files per dataset (gold adds a sales sheet when there are sales). */
const SHEETS: Record<string, string[]> = {
  transactions: ['المعاملات'],
  income: ['الدخل'],
  expenses: ['المصروفات'],
  transfers: ['التحويلات'],
  gold: ['الذهب', 'مبيعات الذهب'],
  certificates: ['الشهادات البنكية'],
  loans: ['السلف (أموال لك)'],
  debts: ['الديون (أموال عليك)'],
  accounts: ['المحافظ والحسابات'],
  categories: ['تصنيفات المصروفات'],
  income_sources: ['مصادر الدخل'],
  assets: ['الأصول والممتلكات'],
};
const FILES: Record<string, string[]> = {
  transactions: ['transactions.csv'],
  income: ['income.csv'],
  expenses: ['expenses.csv'],
  transfers: ['transfers.csv'],
  gold: ['gold.csv', 'gold-sales.csv'],
  certificates: ['certificates.csv'],
  loans: ['loans.csv'],
  debts: ['debts.csv'],
  accounts: ['accounts.csv'],
  categories: ['categories.csv'],
  income_sources: ['income-sources.csv'],
  assets: ['assets.csv'],
};

describe('export: all data (regression — a certificate return with more than 2 decimals broke it)', () => {
  // These tests download far more files than the per-user export limit allows in 10 minutes.
  beforeEach(async () => {
    await ctx.close();
    await open({ rateLimits: { ...DEFAULT_RATE_LIMITS, exports: { max: 1000, windowSec: 600 } } });
  });

  it('All Data → Excel, CSV and PDF all download; the 159.375 return is exported exactly', async () => {
    await seedEveryModule();

    const wb = await workbookOf('/api/exports?format=xlsx&scope=everything&range=all');
    expect(wb.worksheets.map((w) => w.name)).toEqual(['الملخص', ...Object.values(SHEETS).flat()]);
    const cert = sheetRows(wb, 'الشهادات البنكية').find((r) => r['رقم الشهادة'] === 'Q-159')!;
    expect(cert).toMatchObject({ 'البنك': 'بنك مصر', 'قيمة الشهادة': 3000, 'دورية صرف العائد': 'ربع سنوي', 'العائد في كل صرفة': 159.375 });
    // Shown exactly too: 2 decimals for ordinary amounts, more only when the value has them.
    const certSheet = wb.getWorksheet('الشهادات البنكية')!;
    const returnCol = (certSheet.getRow(1).values as unknown[]).indexOf('العائد في كل صرفة');
    expect(certSheet.getRow(2).getCell(returnCol).numFmt).toBe('#,##0.00###### "ج.م";-#,##0.00###### "ج.م"');

    const zip = await zipOf('/api/exports?format=csv&scope=everything&range=all');
    expect(Object.keys(zip.files)).toEqual(Object.values(FILES).flat());
    const certCsv = await zip.file('certificates.csv')!.async('string');
    expect(certCsv.startsWith(BOM)).toBe(true);
    expect(certCsv).toMatch(/Q-159,بنك مصر,3000\.00,21\.2500,2029-08-10,3,ربع سنوي,.*,159\.375,0\.00,/);

    const pdf = await download('/api/exports?format=pdf&scope=everything&range=all');
    expect(pdf.statusCode, pdf.body.slice(0, 300)).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('the quick exports (all data Excel, all CSV files, this month PDF) download', async () => {
    await seedEveryModule();
    await workbookOf('/api/exports?format=xlsx&scope=everything&range=all');
    await zipOf('/api/exports?format=csv&scope=everything&range=all');
    const pdf = await download('/api/exports?format=pdf&scope=everything&range=this_month');
    expect(pdf.statusCode).toBe(200);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('every data choice in every format contains exactly the datasets it names — none silently left out', async () => {
    await seedEveryModule();
    const { EXPORT_SCOPES } = await import('@pfm/shared');
    for (const [scope, { datasets }] of Object.entries(EXPORT_SCOPES)) {
      const wb = await workbookOf(`/api/exports?format=xlsx&scope=${scope}&range=all`);
      expect(wb.worksheets.map((w) => w.name), scope).toEqual(['الملخص', ...datasets.flatMap((d) => SHEETS[d]!)]);

      const files = datasets.flatMap((d) => FILES[d]!);
      const csvRes = await download(`/api/exports?format=csv&scope=${scope}&range=all`);
      expect(csvRes.statusCode, scope).toBe(200);
      if (files.length === 1) {
        expect(csvRes.headers['content-type'], scope).toBe('text/csv; charset=utf-8');
        expect(csvRes.body.startsWith(BOM), scope).toBe(true);
      } else {
        expect(Object.keys((await JSZip.loadAsync(csvRes.rawPayload)).files), scope).toEqual(files);
      }

      const pdf = await download(`/api/exports?format=pdf&scope=${scope}&range=all`);
      expect(pdf.statusCode, scope).toBe(200);
      expect(pdf.rawPayload.subarray(0, 5).toString(), scope).toBe('%PDF-');
    }
  }, 120_000);

  it('every period choice works in every format; a custom period keeps exactly the records dated inside it', async () => {
    await seedEveryModule();
    const { EXPORT_RANGES } = await import('@pfm/shared');
    for (const range of EXPORT_RANGES) {
      const period = range === 'custom' ? 'range=custom&from=2026-09-01&to=2026-09-30' : `range=${range}`;
      for (const format of ['xlsx', 'csv', 'pdf']) {
        const res = await download(`/api/exports?format=${format}&scope=everything&${period}`);
        expect(res.statusCode, `${range} ${format}`).toBe(200);
      }
    }

    const sept = await zipOf('/api/exports?format=csv&scope=everything&range=custom&from=2026-09-01&to=2026-09-30');
    const lines = async (f: string) => (await sept.file(f)!.async('string')).trim().split('\r\n').slice(1);
    expect(await lines('expenses.csv')).toHaveLength(3); // the three September expenses, not July's
    expect((await lines('expenses.csv')).join()).not.toContain('مشروب يوليو');
    expect(await lines('transfers.csv')).toEqual(['2026-09-03,1234.56,البنك الأهلي,محفظة قديمة,تحويل للمحفظة القديمة,0.00,']);
    expect(await lines('loans.csv')).toEqual(['2026-09-04,أحمد علي,البنك الأهلي,1500.75,500.25,1000.50,,لم تُرد,']);
    expect(await lines('debts.csv')).toHaveLength(1);
    expect(await lines('gold.csv')).toEqual([]); // bought in August
    expect(await lines('gold-sales.csv')).toHaveLength(1); // sold in September
    expect(await lines('certificates.csv')).toEqual([]); // issued in August (maturity − 3 years)

    const aug = await zipOf('/api/exports?format=csv&scope=investments&range=custom&from=2026-08-01&to=2026-08-31');
    expect(await aug.file('certificates.csv')!.async('string')).toContain('159.375');
    expect(await aug.file('gold.csv')!.async('string')).toContain('19000.00');
    // A period with no sales leaves the sales sheet out (it only lists what exists).
    expect(Object.keys(aug.files)).toEqual(['gold.csv', 'certificates.csv']);
  }, 120_000);

  it('a partly filled account (only a certificate with a 159.375 return) exports in every format', async () => {
    const b = await ctx.registerUser('cert.only@example.com', testPhone());
    await created(ctx.request('POST', '/api/certificates', QUARTERLY_159_375, b.cookie));
    for (const format of ['xlsx', 'csv', 'pdf']) {
      const res = await download(`/api/exports?format=${format}&scope=everything&range=all`, b);
      expect(res.statusCode, format).toBe(200);
    }
    const wb = await workbookOf('/api/exports?format=xlsx&scope=everything&range=all', b);
    expect(sheetRows(wb, 'المصروفات')).toEqual([]);
    expect(sheetRows(wb, 'الشهادات البنكية')).toHaveLength(1);

    // A repeating return (1,000 × 10% ÷ 12 = 8.333…) is exported to 8 decimals, as the certificates page shows it.
    await created(ctx.request('POST', '/api/certificates', { ...QUARTERLY_159_375, certificateNumber: 'M-8', principal: '1000', annualRatePercent: '10', payoutFrequency: 'monthly' }, b.cookie));
    const certs = await download('/api/exports?format=csv&scope=certificates&range=all', b);
    expect(certs.statusCode).toBe(200);
    expect(certs.body).toMatch(/M-8,بنك مصر,1000\.00,10\.0000,2029-08-10,3,شهري,.*,8\.33333333,0\.00,/);
    for (const format of ['xlsx', 'pdf']) expect((await download(`/api/exports?format=${format}&scope=everything&range=all`, b)).statusCode, format).toBe(200);
  });

  it('PDF amounts: thousands separators, 2 decimals, and the exact value when it has more', async () => {
    const { formatMoney } = await import('../src/import-export/export-data');
    expect(formatMoney('1234567.5')).toBe('1,234,567.50');
    expect(formatMoney('-1000')).toBe('-1,000.00');
    expect(formatMoney('0.00')).toBe('0.00');
    expect(formatMoney('999.99')).toBe('999.99');
    expect(formatMoney('159.375')).toBe('159.375');
    expect(formatMoney('12345.6789')).toBe('12,345.6789');
  });

  it("an administrator's export holds only their own data, and other users' exports never hold theirs", async () => {
    await seedEveryModule();
    await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
    const b = await ctx.registerUser('user.b@example.com', testPhone());
    await created(ctx.request('POST', '/api/wallets', { name: 'البنك الأهلي', type: 'bank', openingBalance: '1000', openingDate: '2025-01-01' }, b.cookie));
    await created(ctx.request('POST', '/api/wallets', { name: 'محفظة قديمة', type: 'cash', openingBalance: '0', openingDate: '2025-01-01' }, b.cookie));
    await created(ctx.request('POST', '/api/certificates', { ...QUARTERLY_159_375, certificateNumber: 'B-ONLY', bankName: 'بنك القاهرة' }, b.cookie));

    const dump = async (u: TestUser) => {
      const zip = await zipOf('/api/exports?format=csv&scope=everything&range=all', u);
      return (await Promise.all(Object.values(zip.files).map((f) => f.async('string')))).join('\n');
    };
    const admin = await dump(ctx.user);
    expect(admin).toContain('Q-159');
    expect(admin).not.toContain('B-ONLY');
    expect(admin).not.toContain('بنك القاهرة');
    const other = await dump(b);
    expect(other).toContain('B-ONLY');
    expect(other).not.toMatch(/Q-159|EXP-1|أحمد علي|خالد السيد|بقالة وخضار/);
    const adminBook = await workbookOf('/api/exports?format=xlsx&scope=everything&range=all');
    expect(sheetRows(adminBook, 'الشهادات البنكية').map((r) => r['رقم الشهادة']).sort()).toEqual(['EXP-1', 'Q-159']);
  });
});

// ---------------------------------------------------------------- security

describe('user isolation', () => {
  it("user B's export and history never contain user A's data, whatever the request says", async () => {
    await seedData();
    const aHistory = (await ctx.get('/api/imports')).body.data;
    const b = await ctx.registerUser('user.b@example.com', testPhone());

    for (const url of [
      '/api/exports?format=csv&scope=expenses&range=all',
      `/api/exports?format=csv&scope=expenses&range=all&user_id=${ctx.user.id}`,
      `/api/exports?format=csv&scope=expenses&range=all&userId=${ctx.user.id}`,
    ]) {
      const res = await download(url, b);
      expect(res.statusCode).toBe(200);
      expect(res.body).not.toContain('بقالة وخضار');
      expect(res.body.trim().split('\r\n')).toHaveLength(1);
    }
    const bWorkbook = XLSX.read((await download('/api/exports?format=xlsx&scope=everything&range=all', b)).rawPayload);
    expect(JSON.stringify(Object.values(bWorkbook.Sheets).map((s) => XLSX.utils.sheet_to_json(s)))).not.toMatch(/بقالة|EXP-1|user\.a@/);

    expect((await as(b).get('/api/imports')).body.data).toEqual([]);
    const id = aHistory[0].id;
    expect((await as(b).get(`/api/imports/${id}`)).status).toBe(404);
    expect((await as(b).get(`/api/imports/${id}/error-report`)).status).toBe(404);
    expect((await as(b).post(`/api/imports/${id}/undo`)).status).toBe(404);
    // A's batch is untouched.
    expect((await ctx.get(`/api/imports/${id}`)).body.data.status).toBe('completed');
  });

  it("user A cannot import into user B's account or reference B's records", async () => {
    const b = await ctx.registerUser('user.b@example.com', testPhone());
    await ctx.request('POST', '/api/wallets', { name: 'خزنة ب', type: 'cash', openingBalance: '0', openingDate: '2025-01-01' }, b.cookie);
    // A names B's wallet: it is not visible in A's scope.
    const p = await prepare(csv(['التاريخ,المبلغ,التصنيف,المحفظة', '2026-09-01,10,أكل,خزنة ب']), 'x.csv', 'expenses');
    const res = (await ctx.post('/api/imports', { ...commitBody(p), user_id: b.id, userId: b.id })).body.data;
    expect(res).toMatchObject({ imported: 0, failed: 1 });
    expect(res.failures[0].messages[0]).toMatch(/"خزنة ب" غير موجودة/);
    // Rows A imports are A's, even when the body names B.
    const ok = await prepare(csv(['التاريخ,المبلغ,التصنيف,المحفظة', '2026-09-01,10,أكل,البنك الأهلي']), 'y.csv', 'expenses');
    await ctx.post('/api/imports', { ...commitBody(ok), user_id: b.id });
    const { rows } = await ctx.rawDb.query<{ user_id: number; n: number }>('SELECT user_id, count(*)::int AS n FROM expense_transactions GROUP BY user_id');
    expect(rows).toEqual([{ user_id: ctx.user.id, n: 1 }]);
    const { rows: batches } = await ctx.rawDb.query<{ user_id: number }>('SELECT DISTINCT user_id FROM import_batches');
    expect(batches).toEqual([{ user_id: ctx.user.id }]);
  });

  it('signed-out requests are refused', async () => {
    for (const [method, url] of [['GET', '/api/exports?format=csv'], ['GET', '/api/imports'], ['POST', '/api/imports/preview'], ['GET', '/api/imports/templates/income']] as const) {
      expect((await ctx.request(method, url, method === 'POST' ? {} : undefined)).status).toBe(401);
    }
  });
});

describe('imported transfers and transfer fees', () => {
  it('are history: never charged the wallet fee, also when a failing row sends the chunk through one-by-one', async () => {
    const bank = (await ctx.get('/api/wallets')).body.data.find((w: { name: string }) => w.name === 'البنك الأهلي').id;
    await ctx.patch(`/api/wallets/${bank}`, { transferFeeEnabled: true, transferFeeMethod: 'fixed', transferFeeFixed: '5' });
    await ctx.rawDb.exec(`
      CREATE FUNCTION test_fail_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.notes = 'يفشل' THEN RAISE EXCEPTION 'simulated' USING ERRCODE = '23514'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_fail_transfer BEFORE INSERT ON wallet_transfers FOR EACH ROW EXECUTE FUNCTION test_fail_transfer();`);
    const lines = ['التاريخ,المبلغ,من محفظة,إلى محفظة,ملاحظات', '2026-09-01,1000,البنك الأهلي,محفظة قديمة,أول', '2026-09-02,20,البنك الأهلي,محفظة قديمة,يفشل', '2026-09-03,3000,البنك الأهلي,محفظة قديمة,ثالث'];
    const p = await prepare(csv(lines), 'transfers.csv', 'transfers');
    const res = (await ctx.post('/api/imports', commitBody(p, { options: { duplicates: 'skip', createMissing: false, mode: 'partial' } }))).body.data;
    expect(res).toMatchObject({ status: 'partial', imported: 2, failed: 1 });
    expect((await ctx.rawDb.query('SELECT amount, fee_amount, apply_fee FROM wallet_transfers ORDER BY date')).rows).toEqual([
      { amount: '1000.00', fee_amount: '0.00', apply_fee: false },
      { amount: '3000.00', fee_amount: '0.00', apply_fee: false },
    ]);
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM expense_transactions WHERE transfer_id IS NOT NULL')).rows[0]).toEqual({ n: 0 });
    expect((await ctx.get(`/api/wallets/${bank}`)).body.data.balance.balance).toBe('46000.00');
  });
});

describe('imported expenses and wallet fees', () => {
  it('are history: never charged the wallet fee', async () => {
    const bank = (await ctx.get('/api/wallets')).body.data.find((w: { name: string }) => w.name === 'البنك الأهلي').id;
    await ctx.patch(`/api/wallets/${bank}`, { transferFeeEnabled: true, transferFeeMethod: 'fixed', transferFeeFixed: '5' });
    const lines = ['التاريخ,المبلغ,التصنيف,المحفظة,الوصف', '2026-09-01,1000,أكل,البنك الأهلي,أول', '2026-09-03,3000,أكل,البنك الأهلي,ثالث'];
    const p = await prepare(csv(lines), 'expenses.csv', 'expenses');
    expect((await ctx.post('/api/imports', commitBody(p))).body.data).toMatchObject({ imported: 2 });
    expect((await ctx.rawDb.query('SELECT amount, apply_fee, fee_amount FROM expense_transactions ORDER BY date')).rows).toEqual([
      { amount: '1000.00', apply_fee: false, fee_amount: '0.00' },
      { amount: '3000.00', apply_fee: false, fee_amount: '0.00' },
    ]);
    expect((await ctx.get(`/api/wallets/${bank}`)).body.data.balance.balance).toBe('46000.00');
  });
});

describe('undo never rewrites a closed card statement', () => {
  it('an import whose expense is billed on a closed statement can’t be undone; an unbilled one can', async () => {
    const card = (
      await ctx.post('/api/credit-cards', { name: 'بطاقة الاستيراد', creditLimit: '50000', repaymentMode: 'statement', statementClosingDay: 20, dueRule: 'days_after_close', paymentDueDays: 15, openingDate: '2025-01-01' })
    ).body.data;
    const importOne = async (date: string, desc: string) => {
      const p = await prepare(csv(['التاريخ,المبلغ,التصنيف,المحفظة,الوصف', `${date},700,أكل,بطاقة الاستيراد,${desc}`]), `${desc}.csv`, 'expenses');
      const res = await ctx.post('/api/imports', commitBody(p));
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body.data.batchId as number;
    };
    // Not billed yet (the cycle closing on the 20th is still open): undone as before.
    const open = await importOne('2026-09-28', 'open');
    expect((await ctx.post(`/api/imports/${open}/undo`, {})).status).toBe(200);
    expect((await ctx.get(`/api/credit-cards/${card.id}`)).body.data.figures.outstanding).toBe('0.00');

    // Billed: a back-dated purchase posts on the day it is recorded, so the next closing (the 20th) bills it.
    const billed = await importOne('2026-09-05', 'billed');
    // Five days after the first closing after today (the real day it is recorded), whatever today is.
    const now = new Date(`${today()}T00:00:00Z`);
    const closing = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + (now.getUTCDate() >= 20 ? 1 : 0), 20));
    const asOf = new Date(closing.getTime() + 5 * 86_400_000).toISOString().slice(0, 10);
    const closedOn = (await ctx.get(`/api/credit-cards/${card.id}?date=${asOf}`)).body.data;
    expect(closedOn.statements).toHaveLength(1);
    expect(closedOn.statements[0]).toMatchObject({ balance: '700.00', charges: 1 });

    const undo = await ctx.post(`/api/imports/${billed}/undo`, {});
    expect(undo.status).toBe(409);
    expect(undo.body.error.message).toContain('كشف');
    const after = (await ctx.get(`/api/credit-cards/${card.id}?date=${asOf}`)).body.data;
    expect(after.statements).toEqual(closedOn.statements);
    expect(after.figures.outstanding).toBe('700.00');
    expect((await ctx.get('/api/expenses?from=2026-09-01&to=2026-09-30')).body.data.total).toBe(1);
  });
});

/**
 * Thndr's raw tables pasted as they are: English or Arabic headers, date and time in one cell, amounts with EGP /
 * signs / parentheses, order statuses, settlement fees minus commission refunds (per order, or allocated from the
 * Transactions table), descriptions instead of kinds, and nothing dropped without a reason. Made-up rows.
 */
import { describe, expect, it } from 'vitest';
import { parseThndr, readPriceTable, readTableTime, splitTable, thndrDateTime, thndrTableKind } from '../src';

const tsv = (rows: string[][]) => splitTable(rows.map((r) => r.join('\t')).join('\n'));

describe('Thndr raw dates, numbers and tables', () => {
  it('reads the date formats Thndr shows, with the time in the same cell', () => {
    expect(thndrDateTime('2023-12-12')).toEqual({ date: '2023-12-12', time: null });
    expect(thndrDateTime('12/12/2023 11:12')).toEqual({ date: '2023-12-12', time: '11:12' });
    expect(thndrDateTime('12 Dec 2023, 2:05 PM')).toEqual({ date: '2023-12-12', time: '14:05' });
    expect(thndrDateTime('Dec 4, 2026 10:44 AM')).toEqual({ date: '2026-12-04', time: '10:44' });
    expect(thndrDateTime('٤ نوفمبر ٢٠٢٦ ١١:١٧ ص')).toEqual({ date: '2026-11-04', time: '11:17' });
    expect(thndrDateTime('2026-11-04T13:19:00')).toEqual({ date: '2026-11-04', time: '13:19' });
    expect(thndrDateTime('31/02/2026')).toBeNull();
    expect(thndrDateTime('Total')).toBeNull();
  });

  it('knows each table by its header, in English too', () => {
    expect(thndrTableKind(tsv([['Date', 'Symbol', 'Side', 'Status', 'Executed Qty', 'Avg. Price', 'Settlement Fees']]))).toBe('orders');
    expect(thndrTableKind(tsv([['Date', 'Description', 'Amount', 'Status']]))).toBe('transactions');
    expect(thndrTableKind(tsv([['foo', 'bar']]))).toBeNull();
  });
});

describe('Thndr raw orders', () => {
  const ORDERS = [
    ['Order ID', 'Date', 'Symbol', 'Side', 'Order Type', 'Status', 'Quantity', 'Executed Qty', 'Price', 'Avg. Price', 'Total', 'Settlement Fees', 'Commission Refund'],
    ['A1', '02 Nov 2026, 2:12 PM', 'Alexandria Container (AALR)', 'Buy', 'Market', 'Filled', '62', '62', '212.00', '212.00', 'EGP 13,144.00', '27.00', '15.15'],
    ['A2', '04 Nov 2026, 10:44 AM', 'AALR', 'Sell', 'Limit', 'Filled', '62', '62', '230.89', '230.89', '14,315.18', '(29.06)', '16.32'],
    ['A3', '04 Nov 2026, 11:00 AM', 'MOED', 'Buy', 'Limit', 'Partially Filled', '1000', '400', '0.46', '0.465', '186.00', '0.50', '0.20'],
    ['A4', '04 Nov 2026, 11:05 AM', 'MOED', 'Buy', 'Limit', 'Cancelled', '1000', '0', '0.40', '', '', '', ''],
    ['A5', '05 Nov 2026, 12:00 PM', 'COMI', 'Buy', 'Limit', 'Open', '10', '0', '70', '', '', '', ''],
    ['A2', '04 Nov 2026, 10:44 AM', 'AALR', 'Sell', 'Limit', 'Filled', '62', '62', '230.89', '230.89', '14,315.18', '29.06', '16.32'],
    ['A6', '05 Nov 2026, 12:10 PM', 'COMI', 'Buy', 'Limit', 'Weird', '10', '10', '70', '70', '700', '1', '0'],
  ];

  it('imports executed orders (filled quantity at the average price), fees = settlement fees − refund, and lists the rest with the reason', () => {
    const p = parseThndr(tsv(ORDERS), []);
    expect(p.entries.map((e) => [e.row, e.type, e.symbol, e.quantity, e.unitPrice, e.amount, e.fees, e.orderId, e.time])).toEqual([
      [2, 'buy', 'AALR', '62', '212', '13144.00', '11.85', 'A1', '14:12'],
      [3, 'sell', 'AALR', '62', '230.89', '14315.18', '12.74', 'A2', '10:44'],
      [4, 'buy', 'MOED', '400', '0.465', '186.00', '0.30', 'A3', '11:00'],
    ]);
    expect(p.checks).toMatchObject({ refundSource: 'orders', refundsInOrders: '31.67', notExecuted: 3 });
    const why = Object.fromEntries(p.issues.map((i) => [i.row, i.message]));
    expect(why[5]).toMatch(/غير منفذ/);
    expect(why[6]).toMatch(/الأوامر المعلقة/);
    expect(why[7]).toMatch(/مكرر/);
    expect(why[8]).toMatch(/غير معروفة/);
    expect(p.issues.every((i) => i.level === 'skipped')).toBe(true);
  });

  it('accepts a total that includes the commission; refuses a total that matches nothing', () => {
    const rows = [
      ['Date', 'Symbol', 'Side', 'Quantity', 'Price', 'Total', 'Fees'],
      ['2026-11-02', 'COMI', 'Buy', '10', '80', '802.00', '2.00'],
      ['2026-11-03', 'COMI', 'Sell', '10', '90', '898.00', '2.00'],
      ['2026-11-04', 'COMI', 'Buy', '10', '80', '950.00', '2.00'],
    ];
    const p = parseThndr(tsv(rows), []);
    expect(p.entries.map((e) => [e.row, e.amount, e.fees])).toEqual([
      [2, '800.00', '2.00'],
      [3, '900.00', '2.00'],
    ]);
    expect(p.issues).toEqual([expect.objectContaining({ row: 4, level: 'skipped' })]);
  });
});

describe('refunds from the Transactions table (orders without a refund column)', () => {
  const ORDERS = [
    ['Date', 'Symbol', 'Side', 'Quantity', 'Price', 'Settlement Fees'],
    ['04/11/2026 10:44', 'AALR', 'Sell', '62', '230.89', '29.06'],
    ['04/11/2026 11:17', 'MOED', 'Buy', '27627', '0.465', '30.18'],
    ['04/11/2026 11:29', 'MOED', 'Buy', '3300', '0.473', '3.67'],
    ['05/11/2026 11:00', 'ORHD', 'Sell', '452', '10.35', '11.19'],
  ];
  const CASH = [
    ['Date', 'Description', 'Amount'],
    ['03/11/2026 09:00', 'Deposit via InstaPay', '20,000.00'],
    ['04/11/2026 10:44', 'Sell AALR', '14,286.12'],
    ['04/11/2026 11:17', 'Buy MOED', '-12,876.74'],
    ['04/11/2026 11:29', 'Buy MOED', '-1,564.57'],
    ['04/11/2026 15:24', 'Commission refund', '16.32'],
    ['05/11/2026 11:00', 'Sell ORHD', '4,667.01'],
    ['06/11/2026 15:24', 'Commission refund ORHD', '6.68'],
    ['10/11/2026 09:00', 'Commission refund', '5.00'],
    ['10/11/2026 13:40', 'Thndr Gold subscription', '-245.00'],
    ['11/11/2026 03:52', 'Settlement fees', '-13.16'],
    ['12/11/2026 10:00', 'Mystery movement', '1.00'],
    ['13/11/2026 10:00', 'Dividends COMI', '12.50'],
  ];

  it('allocates each refund to its day’s orders by commission (its stock’s when named), links the cash rows, and keeps totals exact', () => {
    const p = parseThndr(tsv(ORDERS), tsv(CASH));
    const byRow = new Map(p.entries.filter((e) => e.sheet === 'orders').map((e) => [e.row, e]));
    // 16.32 over the 4 Nov orders: commissions 29.06, 30.18, 3.67 (62.91) → 7.54, 7.83, 0.95 (the last takes the remainder).
    expect([2, 3, 4].map((r) => byRow.get(r)!.refund)).toEqual(['7.54', '7.83', '0.95']);
    expect([2, 3, 4].map((r) => byRow.get(r)!.fees)).toEqual(['21.52', '22.35', '2.72']);
    // A refund naming its stock goes to that stock's order, looking back up to three days.
    expect(byRow.get(5)).toMatchObject({ refund: '6.68', fees: '4.51', links: { cash: [7], refunds: [8] } });
    expect(byRow.get(3)!.links).toEqual({ cash: [4, 5], refunds: [6] });
    expect(p.checks).toMatchObject({ refundSource: 'statement', refundsInStatement: '28.00', refundsInOrders: '23.00', refundsUnallocated: '5.00', tradeMismatches: [] });
    const why = Object.fromEntries(p.issues.map((i) => [`${i.sheet}:${i.row}`, i]));
    expect(why['transactions:6']).toMatchObject({ level: 'note', message: expect.stringMatching(/3 أوامر/) });
    expect(why['transactions:9']).toMatchObject({ level: 'skipped', message: expect.stringMatching(/بدون أمر/) });
    expect(why['transactions:12']).toMatchObject({ level: 'skipped', message: expect.stringMatching(/غير معروف/) });
    // Cash rows: the subscription and settlement fees keep their kind; the deposit's bank name is not a stock.
    const cash = p.entries.filter((e) => e.sheet === 'transactions');
    expect(cash.map((e) => [e.type, e.amount, e.feeCategory ?? null, e.symbol])).toEqual([
      ['deposit', '20000.00', null, null],
      ['fee', '245.00', 'platform_subscription', null],
      ['fee', '13.16', 'settlement', null],
      ['dividend', '12.50', null, 'COMI'],
    ]);
    // The imported cash equals the statement's own, less the refund no order could take.
    expect(Number(p.checks.statementCash) - Number(p.checks.importedCash)).toBeCloseTo(5, 2);
  });
});

describe('hourly price tables', () => {
  it('reads a time column, a time inside the date, 12-hour times, and treats 14:30 as the close', () => {
    expect(readTableTime('2:30 PM')).toBe('14:30');
    expect(readTableTime('11:00:00')).toBe('11:00');
    expect(readTableTime('11:00:30')).toBeNull();
    expect(readTableTime('٩:٠٥ ص')).toBe('09:05');
    const t = readPriceTable('symbol,date,time,close\nCOMI,2026-11-19,11:00,84.6\nCOMI,2026-11-19 12:00,,84.7\nCOMI,2026-11-19,14:30,85\nCOMI,2026-11-19,,85.2\nCOMI,2026-11-19,25:00,1');
    expect(t.rows.map((r) => [r.time, r.close, r.errors.length])).toEqual([
      ['11:00', '84.6', 0],
      ['12:00', '84.7', 0],
      [null, '85', 0],
      [null, '85.2', 0],
      [null, '1', 1],
    ]);
  });
});

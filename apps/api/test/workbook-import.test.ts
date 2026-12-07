/**
 * The September/October 2026 workbook data, imported into a fresh database,
 * must reproduce every figure the workbook shows. Where the application's
 * accounting deliberately differs (loans given / debts repaid are not
 * expenses), the difference is asserted to be exactly those rows.
 */
import { type AssociationTerms, FinanceDecimal, Money, annualReturn, exactAmountString, installmentsBehind, today } from '@pfm/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { type ApiCall, importWorkbook } from '../src/seed/import-workbook';
import {
  CERTIFICATES,
  CERTIFICATE_FIGURES as CF,
  EXPENSE_SHEET,
  GOLD_FIGURES as GF,
  GOLD_MARKET_PRICE,
  SETTLEMENT_ROWS,
  WORKBOOK_ASSOCIATION_TABLE,
  WORKBOOK_FIGURES as W,
} from '../src/seed/workbook-2026-09-10';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext;
let firstRun: Awaited<ReturnType<typeof importWorkbook>>;

const call: ApiCall = async (method, path, body) => {
  const res = await ctx.inject({ method, url: path, ...(body === undefined ? {} : { payload: body as object }) });
  return { status: res.statusCode, body: res.body ? (res.json() as { data?: unknown }) : null };
};
const get = async (url: string) => {
  const res = await ctx.get(url);
  if (res.status !== 200) throw new Error(`${url} → ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
};
const overview = (month: number) => get(`/api/dashboard/overview?year=2026&month=${month}`);
const settlementRows = EXPENSE_SHEET.filter((e) => (SETTLEMENT_ROWS as readonly number[]).includes(e.row));
/** The workbook covers September and October 2026. */
const WORKBOOK_LAST_DAY = '2026-10-31';
const sum = (xs: { amount: string }[]) => xs.reduce((s, x) => s.plus(x.amount), Money.zero()).toString();

beforeAll(async () => {
  ctx = await createTestContext();
  // The workbook's «Fawry» is a wallet of type «بطاقة» with a negative opening balance (−14), kept from before the
  // opening-balance rule (P1·S3): the API no longer creates one, so the account's own seeded «فوري» is put in that
  // state first, as it was when the workbook was imported. The importer then renames it and changes nothing else.
  const { rows } = await ctx.rawDb.query(
    `UPDATE wallets SET type = 'card', opening_balance = -14, opening_date = '2026-09-01' WHERE user_id = $1 AND name = 'فوري' RETURNING id`,
    [ctx.user.id],
  );
  expect(rows).toHaveLength(1);
  firstRun = await importWorkbook(call);
}, 120_000);

describe('import', () => {
  it('creates every workbook record once', () => {
    expect(firstRun.created).toEqual({ income: 11, expenses: 128, transfers: 25, loans: 2, debts: 3, associations: 3, gold: 2, certificates: 9 });
  });

  it('keeps the exact wallet names, and the seeded Arabic wallets are renamed (not duplicated)', async () => {
    const wallets = await get('/api/wallets?status=all');
    expect(wallets.map((w: { name: string }) => w.name).sort()).toEqual(['Cash', 'Fawry', 'InstaPay', 'Vodafone Cash']);
  });

  it('is idempotent: a second run creates nothing and changes no total', async () => {
    const before = await overview(10);
    const again = await importWorkbook(call);
    expect(Object.values(again.created).every((n) => n === 0)).toBe(true);
    expect(again.updated).toEqual([]);
    expect(await overview(10)).toEqual(before);
  });
});

describe('October 2026 (the workbook\'s selected month)', () => {
  it('income 8,950 · expenses 9,405 · day-1 income 8,950 · day-16 income 0', async () => {
    const o = await overview(10);
    expect(o.kpis).toMatchObject({ monthlyIncome: W.october.income, monthlyExpenses: W.october.expenses });
    const daily = (await get('/api/income/summary?year=2026&month=10')).daily as { date: string; total: string }[];
    expect(daily.find((d) => d.date === '2026-10-01')!.total).toBe(W.october.incomeDay1);
    expect(daily.find((d) => d.date === '2026-10-16')!.total).toBe(W.october.incomeDay16);
  });

  it('budget: total 15,700, spent 9,405, remaining 6,295', async () => {
    const b = (await get('/api/budgets?year=2026&month=10')).totals;
    expect(b).toMatchObject({ totalBudget: W.october.totalBudget, totalActual: W.october.expenses, totalRemaining: W.october.budgetRemaining });
  });

  it('the monthly report and the current-month lists agree with the dashboard', async () => {
    const r = await get('/api/reports/monthly?year=2026&month=10');
    expect(r.summary).toMatchObject({ totalIncome: '8950.00', totalExpenses: '9405.00', net: '-455.00' });
    expect((await get('/api/income?year=2026&month=10')).totalAmount).toBe('8950.00');
    expect((await get('/api/expenses?year=2026&month=10')).totalAmount).toBe('9405.00');
  });
});

describe('September 2026', () => {
  it('income 25,120; expenses = expense sheet − the rows recorded as loan / debt repayments', async () => {
    const o = await overview(9);
    expect(o.kpis.monthlyIncome).toBe('25120.00');
    const sheetSeptember = sum(EXPENSE_SHEET.filter((e) => e.date.startsWith('2026-09')));
    expect(sheetSeptember).toBe('26259.00');
    expect(sum(settlementRows)).toBe('1495.00'); // 25 loan to عمر + 270 + 1,200 debt repayments
    expect(o.kpis.monthlyExpenses).toBe(Money.of(sheetSeptember).minus(sum(settlementRows)).toString()); // 24,764
  });

  it('switching months does not mutate or duplicate anything', async () => {
    const counts = async () => [(await get('/api/income')).total, (await get('/api/expenses')).total, (await get('/api/transfers')).total];
    const start = await counts();
    const sep1 = await overview(9);
    const oct = await overview(10);
    const sep2 = await overview(9);
    expect(sep2).toEqual(sep1);
    expect(oct.kpis.monthlyIncome).not.toBe(sep1.kpis.monthlyIncome);
    expect(await counts()).toEqual(start);
  });
});

describe('all time and wallets', () => {
  it('all-time income 34,070; all-time expense sheet 35,664 = expenses + loans given + debt repayments', async () => {
    const annual = await get('/api/reports/annual?year=2026');
    expect(annual.totals.totalIncome).toBe(W.allTime.income);
    const wallets = await get('/api/wallets?status=all');
    const t = (k: string) => wallets.reduce((s: Money, w: { balance: { totals: Record<string, string> } }) => s.plus(w.balance.totals[k]!), Money.zero());
    const inPeriodLoans = Money.of('25'); // the August loan to كرانشي predates the expense sheet
    expect(annual.totals.totalExpenses).toBe('34169.00');
    expect(Money.of(annual.totals.totalExpenses).plus(t('loan_given').minus('1000')).plus(t('debt_repayment')).toString()).toBe(W.allTime.expenses);
    expect(t('loan_given').minus('1000').toString()).toBe(inPeriodLoans.toString());
  });

  it('current balances: Cash 430, InstaPay 11, Vodafone Cash 0, Fawry 151 (total 592)', async () => {
    const wallets = await get('/api/wallets?status=all');
    const by = Object.fromEntries(wallets.map((w: { name: string; balance: { balance: string } }) => [w.name, w.balance.balance]));
    expect(by).toEqual(W.walletBalances);
    expect((await overview(10)).kpis.totalWalletBalance).toBe(W.totalBalance);
  });

  it('each wallet reconciles with the workbook\'s wallet sheet, column by column', async () => {
    const wallets = await get('/api/wallets?status=all');
    for (const w of wallets as { name: string; openingBalance: string; balance: { totals: Record<string, string> } }[]) {
      const sheet = W.walletSheet[w.name]!;
      const t = w.balance.totals;
      expect(t.income, w.name).toBe(money(sheet.income));
      expect(t.transfer_in, w.name).toBe(money(sheet.transfersIn));
      expect(t.transfer_out, w.name).toBe(money(sheet.transfersOut));
      expect(t.loan_repayment_received, w.name).toBe(money(sheet.loanRecovered));
      expect(t.debt_received, w.name).toBe(money(sheet.debtsReceived));
      // Sheet "expenses" = app expenses + money lent + debts repaid during the period.
      const lentInPeriod = w.name === 'InstaPay' ? Money.of(t.loan_given!).minus('1000') : Money.of(t.loan_given!);
      expect(Money.of(t.expense!).plus(lentInPeriod).plus(t.debt_repayment!).toString(), w.name).toBe(money(sheet.expenses));
      // Opening on 1 September (InstaPay: 1,000 on 1 August minus the 1,000 lent to كرانشي).
      const openingSept = w.name === 'InstaPay' ? Money.of(w.openingBalance).minus('1000') : Money.of(w.openingBalance);
      expect(openingSept.toString(), w.name).toBe(money(sheet.opening));
    }
  });

  it('September 1 opening balances as of the workbook', async () => {
    const asOf = async (name: string) => {
      const wallets = await get('/api/wallets?status=all&asOf=2026-08-31');
      return wallets.find((w: { name: string }) => w.name === name)?.balance.balance;
    };
    expect(await asOf('InstaPay')).toBe('0.00');
  });
});

describe('loans, debts and associations', () => {
  it('outstanding loans 1,000 (كرانشي, لم تُرد); عمر تم ردها', async () => {
    const loans = (await get('/api/loans')).items as { personName: string; status: string; remaining: string }[];
    expect(loans.find((l) => l.personName === 'كرانشي')).toMatchObject({ status: 'open', remaining: '1000.00' });
    expect(loans.find((l) => l.personName === 'عمر')).toMatchObject({ status: 'settled', remaining: '0.00' });
    expect((await overview(10)).kpis.outstandingLoans).toBe(W.outstandingLoans);
  });

  it('outstanding debts 0: بابا and both عبد الناصر debts اتسددت', async () => {
    const debts = (await get('/api/debts')).items as { status: string }[];
    expect(debts).toHaveLength(3);
    expect(debts.every((d) => d.status === 'settled')).toBe(true);
    expect((await overview(10)).kpis.outstandingDebts).toBe(W.outstandingDebts);
  });

  it('loan recovery and received debts are never income; debt repayments are not expenses', async () => {
    const sepIncome = (await overview(9)).kpis.monthlyIncome;
    expect(sepIncome).toBe('25120.00'); // 25 recovered + 1,470 debts received are not in it
    const sepExpenses = (await get('/api/expenses?year=2026&month=9&search=سداد')).items.map((e: { amount: string }) => e.amount);
    expect(sepExpenses).toEqual(['2000.00']); // only the محمود row, kept as an expense by decision
  });

  it('transfers never count as income or expenses', async () => {
    const transfers = await get('/api/transfers?year=2026&month=9');
    expect(Money.of(transfers.totalAmount).isPositive()).toBe(true);
    const o = await overview(9);
    expect([o.kpis.monthlyIncome, o.kpis.monthlyExpenses]).toEqual(['25120.00', '24764.00']);
  });

  it('associations: totals, paid and remaining as in the workbook', async () => {
    const list = (await get('/api/associations')) as { name: string; totalAmount: string; paidAmount: string; remainingAmount: string; endDate: string; status: string }[];
    const by = Object.fromEntries(list.map((a) => [a.name, a]));
    expect(by['الجمعية الأولى']).toMatchObject({ totalAmount: '10000.00', paidAmount: '7000.00', remainingAmount: '3000.00', endDate: '2027-01-01', status: 'active' });
    expect(by['الجمعية الثانية (فرد ونصف)']).toMatchObject({ totalAmount: '60000.00', paidAmount: '33000.00', remainingAmount: '27000.00', endDate: '2027-07-01' });
    // Corrected: paid every month from July → installment #4 by October (workbook counter still said 3).
    expect(by['الجمعية الثالثة']).toMatchObject({ totalAmount: '20000.00', paidAmount: '8000.00', remainingAmount: '12000.00', endDate: '2027-04-01' });
    expect((await overview(10)).kpis.associationRemaining).toBe(W.associations.totalRemaining);
  });
});

describe('associations reconciled with the workbook, month by month', () => {
  it('matches the workbook table except الجمعية الثالثة, which differs by exactly the October installment', async () => {
    const list = (await get('/api/associations')) as { name: string; currentInstallment: number; totalAmount: string; paidAmount: string; remainingAmount: string; endDate: string }[];
    for (const row of WORKBOOK_ASSOCIATION_TABLE) {
      const app = list.find((a) => a.name === row.name)!;
      expect([app.totalAmount, app.endDate], row.name).toEqual([money(row.total), row.end]);
      const extra = app.currentInstallment - row.current;
      expect(extra, row.name).toBe(row.name === 'الجمعية الثالثة' ? 1 : 0);
      expect(app.paidAmount, row.name).toBe(Money.of(row.paid).plus(Money.of('2000').times(extra)).toString());
      expect(app.remainingAmount, row.name).toBe(Money.of(row.remaining).minus(Money.of('2000').times(extra)).toString());
    }
  });

  for (const [month, label] of [
    [9, 'September'],
    [10, 'October'],
  ] as const) {
    it(`${label}: 3 installments due (1,000 + 3,000 + 2,000 = 6,000), all paid, equal to the «جمعيات» expenses`, async () => {
      const o = await get(`/api/associations/obligations?year=2026&month=${month}`);
      expect(o.items.map((i: { name: string; amount: string; paid: boolean }) => [i.name, i.amount, i.paid]).sort()).toEqual(
        [
          ['الجمعية الأولى', '1000.00', true],
          ['الجمعية الثالثة', '2000.00', true],
          ['الجمعية الثانية (فرد ونصف)', '3000.00', true],
        ].sort(),
      );
      expect(o).toMatchObject({ total: W.associations.monthlyObligation, paid: W.associations.monthlyObligation, unpaid: '0.00' });
      const line = (await get(`/api/budgets?year=2026&month=${month}`)).lines.find((l: { name: string }) => l.name === 'جمعيات');
      expect(line).toMatchObject({ budget: '6000.00', actual: '6000.00', usagePercent: '100.00' });
    });
  }

  it('installment numbers move with the month: Sept #6/#10/#3, Oct #7/#11/#4', async () => {
    const nums = async (m: number) =>
      Object.fromEntries((await get(`/api/associations/obligations?year=2026&month=${m}`)).items.map((i: { name: string; installmentNumber: number }) => [i.name, i.installmentNumber]));
    expect(await nums(9)).toEqual({ 'الجمعية الأولى': 6, 'الجمعية الثانية (فرد ونصف)': 10, 'الجمعية الثالثة': 3 });
    expect(await nums(10)).toEqual({ 'الجمعية الأولى': 7, 'الجمعية الثانية (فرد ونصف)': 11, 'الجمعية الثالثة': 4 });
  });

  it('installments are expenses, never income; nothing is behind; no payouts exist in the workbook', async () => {
    const list = (await get('/api/associations')) as (AssociationTerms & { currentInstallment: number; installmentsBehind: number; receivedAmount: string; payoutDate: string | null })[];
    expect(list.every((a) => a.receivedAmount === '0.00' && a.payoutDate === null)).toBe(true);
    // Nothing is behind at the end of the workbook. Later installments (the real calendar moving on,
    // with no payments recorded after the workbook) are behind as the server counts them today.
    for (const a of list) {
      expect(installmentsBehind(a, a.currentInstallment, WORKBOOK_LAST_DAY)).toBe(0);
      expect(a.installmentsBehind).toBe(installmentsBehind(a, a.currentInstallment, today()));
    }
    const incomeSources = (await get('/api/income?year=2026')).items.map((i: { incomeSourceName: string }) => i.incomeSourceName);
    expect(incomeSources.some((s: string) => s.includes('جمع'))).toBe(false);
    const ledger = [...(await get('/api/ledger?year=2026&month=9')), ...(await get('/api/ledger?year=2026&month=10'))];
    expect(ledger.some((m: { kind: string }) => m.kind === 'association_payout')).toBe(false);
  });
});

describe('gold (owner-provided figures)', () => {
  it('2 purchases with the exact per-purchase figures', async () => {
    const gold = await get('/api/gold');
    expect(gold.transactions).toHaveLength(GF.count);
    const rows = [...gold.transactions].sort((a: { weightGrams: string }, b: { weightGrams: string }) => Number(a.weightGrams) - Number(b.weightGrams));
    rows.forEach((t: Record<string, unknown>, i: number) => {
      expect(t).toMatchObject({ date: '2026-05-07', karat: 24, walletId: null, goldPricePerGram: null, commission: null, ...GF.perPurchase[i] });
    });
  });

  it('totals: 6 g · cost 41,080 · value 44,022 · profit 2,942 (7.1616%) · average 6,846.67/g', async () => {
    const s = (await get('/api/gold')).summary;
    expect(s).toMatchObject({
      transactionCount: 2,
      totalGrams: GF.totalGrams,
      totalInvested: GF.totalInvested,
      estimatedCurrentValue: GF.estimatedCurrentValue,
      totalProfit: GF.totalProfit,
      profitPercent: GF.profitPercent,
      averagePricePerGram: GF.averagePricePerGram,
      unvaluedCount: 0,
    });
  });

  it("today's calculator prices are stored (buy 7,251.50 · sell 7,308.50 · cashback 28.50)", async () => {
    const latest = (await get('/api/gold')).latestPrices.find((p: { karat: number }) => p.karat === 24);
    expect(latest).toMatchObject({ date: GOLD_MARKET_PRICE.date, buyPricePerGram: '7251.50', sellPricePerGram: '7308.50', cashbackPerGram: '28.50' });
  });

  it('gold is an investment: never in income, expenses or any wallet; the same in September and October', async () => {
    for (const m of [9, 10]) {
      const o = await overview(m);
      expect(o.investments.gold).toMatchObject({ totalInvested: '41080.00', estimatedCurrentValue: '44022.00', totalGrams: '6.000' });
      expect((await get(`/api/ledger?year=2026&month=${m}`)).some((x: { kind: string }) => x.kind.startsWith('gold'))).toBe(false);
    }
    expect((await overview(10)).kpis).toMatchObject({ monthlyIncome: '8950.00', monthlyExpenses: '9405.00', totalWalletBalance: '592.00' });
  });
});

describe('bank certificates (owner-provided figures)', () => {
  it('9 certificates; issue dates, maturities, exact quarterly and total returns', async () => {
    const list = (await get('/api/certificates')).certificates as Record<string, unknown>[];
    expect(list).toHaveLength(CF.count);
    for (const c of CERTIFICATES) {
      const app = list.find((x) => x.certificateNumber === c.certificateNumber)!;
      expect(app, c.certificateNumber).toMatchObject({
        principal: money(c.principal),
        issueDate: c.issueDate,
        maturityDate: c.maturityDate,
        durationYears: 3,
        payoutFrequency: 'quarterly',
        periodicReturn: c.quarterlyReturn,
        totalReturn: c.totalReturn,
        maturityPrincipal: money(c.principal),
        totalReceived: Money.of(c.principal).plus(c.totalReturn).toString(),
        receivedCount: 0,
        receivedTotal: '0.00',
      });
      expect(Number(app.annualRatePercent)).toBe(Number(c.annualRatePercent));
    }
  });

  it('totals: principal 55,000 · quarterly 2,893.75 · returns 34,725 · at maturity 89,725 · received 0', async () => {
    // The workbook's one-year return (11,575) is that of all nine; the page's counts only those still earning —
    // a matured certificate (no. 1, 2026-11-12) earns nothing more. Both from the same per-certificate figures.
    const yearOf = (list: typeof CERTIFICATES) => exactAmountString(list.reduce((sum, c) => sum.plus(annualReturn(c.principal, c.annualRatePercent)), new FinanceDecimal(0)));
    expect(yearOf(CERTIFICATES)).toBe(CF.totalAnnualReturn);
    expect((await get('/api/certificates')).summary).toMatchObject({
      count: 9,
      totalPrincipal: CF.totalPrincipal,
      totalAnnualReturn: yearOf(CERTIFICATES.filter((c) => c.maturityDate > today())),
      totalExpectedReturns: CF.totalExpectedReturns,
      totalMaturityValue: CF.totalMaturityValue,
      heldPrincipal: CF.maturityPrincipal,
      totalReceivedReturns: CF.totalReceivedReturns,
    });
  });

  it('quarterly payment dates: every 3 months from issue, the 12th on maturity; payments sum to the total exactly', async () => {
    const list = (await get('/api/certificates')).certificates as { id: number; certificateNumber: string }[];
    for (const c of CERTIFICATES) {
      const id = list.find((x) => x.certificateNumber === c.certificateNumber)!.id;
      const returns = (await get(`/api/certificates/${id}`)).returns as { sequence: number; dueDate: string; amount: string }[];
      expect(returns, c.certificateNumber).toHaveLength(12);
      expect(returns[0]!.dueDate.slice(8), c.certificateNumber).toBe(c.issueDate.slice(8)); // same day of month as issue
      expect(returns[11]!.dueDate, c.certificateNumber).toBe(c.maturityDate);
      expect(returns.reduce((s, r) => s.plus(r.amount), Money.zero()).toString(), c.certificateNumber).toBe(c.totalReturn);
    }
    const first = (await get(`/api/certificates/${list.find((x) => x.certificateNumber === '1')!.id}`)).returns.map((r: { dueDate: string }) => r.dueDate);
    expect(first.slice(0, 2)).toEqual(['2024-02-12', '2024-05-12']);
  });

  it('certificates are investments: principal not an expense, no income until a return is received', async () => {
    const o = await overview(10);
    expect(o.investments.certificates).toMatchObject({ count: 9, totalPrincipal: '55000.00' });
    expect(o.kpis.monthlyIncome).toBe('8950.00');
    const r = await get('/api/reports/monthly?year=2026&month=10');
    expect(r.money).toMatchObject({ goldValue: '44022.00', certificatesValue: '55000.00', investmentValue: '99022.00' });
  });
});

function money(v: string | undefined) {
  if (v === undefined) throw new Error('missing workbook figure');
  return Money.of(v).toString();
}

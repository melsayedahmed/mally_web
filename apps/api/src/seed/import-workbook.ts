/**
 * Reconcile the workbook data (workbook-2026-09-10.ts) into the application
 * through its HTTP API, so every server-side validation and accounting rule
 * applies exactly as if the records were entered by hand.
 *
 * Idempotent: for every kind of record the importer compares the workbook rows
 * with what already exists, matching on all fields and *counting* identical
 * rows (the workbook has genuine duplicates, e.g. two 50 أكل rows on 2/9), and
 * creates only what is missing. Running it again creates nothing.
 */
import {
  ASSOCIATIONS,
  CATEGORIES,
  CERTIFICATES,
  DEBTS,
  EXPENSES,
  GOLD_MARKET_PRICE,
  GOLD_PURCHASES,
  GOLD_WEIGHT_PRICES,
  INCOME,
  INCOME_SOURCES,
  LOANS,
  type SettlementRecord,
  TRANSFERS,
  WALLETS,
} from './workbook-2026-09-10';

export type ApiCall = (
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
) => Promise<{ status: number; body: { data?: unknown; error?: unknown } | null }>;

export interface ImportReport {
  created: Record<string, number>;
  alreadyPresent: Record<string, number>;
  updated: string[];
}

const money = (v: string) => Number(v).toFixed(2);

async function ok<T = { id: number }>(call: ApiCall, method: Parameters<ApiCall>[0], path: string, body?: unknown): Promise<T> {
  const res = await call(method, path, body);
  if (res.status >= 300) throw new Error(`${method} ${path} → ${res.status}: ${JSON.stringify(res.body)} (payload ${JSON.stringify(body)})`);
  return res.body?.data as T;
}

/** Every item of a paginated list endpoint. */
async function listAll<T>(call: ApiCall, path: string): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; ; page++) {
    const data = await ok<{ items: T[]; total: number }>(call, 'GET', `${path}${path.includes('?') ? '&' : '?'}page=${page}&pageSize=100`);
    out.push(...data.items);
    if (out.length >= data.total || data.items.length === 0) return out;
  }
}

/** Create only the rows whose key occurs fewer times in `existing` than in `wanted`. */
async function reconcile<W, E>(
  label: string,
  wanted: W[],
  existing: E[],
  keyOfWanted: (w: W) => string,
  keyOfExisting: (e: E) => string,
  create: (w: W) => Promise<unknown>,
  report: ImportReport,
) {
  const have = new Map<string, number>();
  for (const e of existing) have.set(keyOfExisting(e), (have.get(keyOfExisting(e)) ?? 0) + 1);
  let created = 0;
  let present = 0;
  for (const w of wanted) {
    const k = keyOfWanted(w);
    const n = have.get(k) ?? 0;
    if (n > 0) {
      have.set(k, n - 1);
      present++;
    } else {
      await create(w);
      created++;
    }
  }
  report.created[label] = created;
  report.alreadyPresent[label] = present;
}

export async function importWorkbook(call: ApiCall): Promise<ImportReport> {
  const report: ImportReport = { created: {}, alreadyPresent: {}, updated: [] };

  // ---------------------------------------------------------------- wallets
  const wallets = new Map<string, number>();
  const existingWallets = await ok<{ id: number; name: string; type: string; openingBalance: string; openingDate: string }[]>(call, 'GET', '/api/wallets?status=all');
  for (const w of WALLETS) {
    const found = existingWallets.find((x) => x.name === w.name) ?? existingWallets.find((x) => x.name === w.legacyName);
    const target = { name: w.name, type: w.type, openingBalance: money(w.openingBalance), openingDate: w.openingDate };
    if (!found) {
      const created = await ok(call, 'POST', '/api/wallets', target);
      wallets.set(w.name, created.id);
      report.updated.push(`wallet ${w.name} created`);
      continue;
    }
    wallets.set(w.name, found.id);
    const patch: Record<string, string> = {};
    if (found.name !== target.name) patch.name = target.name;
    if (found.type !== target.type) patch.type = target.type;
    if (found.openingBalance !== target.openingBalance) patch.openingBalance = target.openingBalance;
    if (found.openingDate !== target.openingDate) patch.openingDate = target.openingDate;
    if (Object.keys(patch).length) {
      await ok(call, 'PATCH', `/api/wallets/${found.id}`, patch);
      report.updated.push(`wallet ${found.name} → ${JSON.stringify(patch)}`);
    }
  }

  // ---------------------------------------------------------------- categories + budgets
  const categories = new Map<string, number>();
  const existingCats = await ok<{ id: number; name: string; monthlyBudget: string | null }[]>(call, 'GET', '/api/categories?status=all');
  for (const c of CATEGORIES) {
    const found = existingCats.find((x) => x.name === c.name);
    if (!found) {
      const created = await ok(call, 'POST', '/api/categories', { name: c.name, monthlyBudget: money(c.budget), kind: c.kind });
      categories.set(c.name, created.id);
      report.updated.push(`category ${c.name} created (budget ${c.budget})`);
    } else {
      categories.set(c.name, found.id);
      if (found.monthlyBudget !== money(c.budget)) {
        await ok(call, 'PATCH', `/api/categories/${found.id}`, { monthlyBudget: money(c.budget) });
        report.updated.push(`category ${c.name} budget ${found.monthlyBudget ?? '—'} → ${c.budget}`);
      }
    }
  }

  // ---------------------------------------------------------------- income sources
  const sources = new Map<string, number>();
  const existingSources = await ok<{ id: number; name: string }[]>(call, 'GET', '/api/income-sources?status=all');
  for (const s of INCOME_SOURCES) {
    const found = existingSources.find((x) => x.name === s.name);
    if (found) sources.set(s.name, found.id);
    else {
      const created = await ok(call, 'POST', '/api/income-sources', { name: s.name, type: s.type });
      sources.set(s.name, created.id);
      report.updated.push(`income source ${s.name} created`);
    }
  }
  const id = (map: Map<string, number>, name: string) => {
    const v = map.get(name);
    if (v === undefined) throw new Error(`Unknown reference "${name}"`);
    return v;
  };

  // ---------------------------------------------------------------- income
  const incomeKey = (date: string, amount: string, walletId: number, sourceId: number, notes: string | null) => [date, money(amount), walletId, sourceId, notes ?? ''].join('|');
  await reconcile(
    'income',
    INCOME,
    await listAll<{ date: string; amount: string; walletId: number; incomeSourceId: number; notes: string | null }>(call, '/api/income'),
    (r) => incomeKey(r.date, r.amount, id(wallets, r.wallet), id(sources, r.source), r.notes),
    (e) => incomeKey(e.date, e.amount, e.walletId, e.incomeSourceId, e.notes),
    (r) => ok(call, 'POST', '/api/income', { date: r.date, amount: money(r.amount), walletId: id(wallets, r.wallet), incomeSourceId: id(sources, r.source), notes: r.notes }),
    report,
  );

  // ---------------------------------------------------------------- expenses
  const expenseKey = (date: string, amount: string, walletId: number, categoryId: number, notes: string | null) => [date, money(amount), walletId, categoryId, notes ?? ''].join('|');
  await reconcile(
    'expenses',
    EXPENSES,
    await listAll<{ date: string; amount: string; walletId: number; categoryId: number; notes: string | null }>(call, '/api/expenses'),
    (r) => expenseKey(r.date, r.amount, id(wallets, r.wallet), id(categories, r.category), r.notes),
    (e) => expenseKey(e.date, e.amount, e.walletId, e.categoryId, e.notes),
    (r) => ok(call, 'POST', '/api/expenses', { date: r.date, amount: money(r.amount), walletId: id(wallets, r.wallet), categoryId: id(categories, r.category), notes: r.notes }),
    report,
  );

  // ---------------------------------------------------------------- transfers
  const transferKey = (date: string, amount: string, from: number, to: number, notes: string | null) => [date, money(amount), from, to, notes ?? ''].join('|');
  await reconcile(
    'transfers',
    TRANSFERS,
    await listAll<{ date: string; amount: string; fromWalletId: number; toWalletId: number; notes: string | null }>(call, '/api/transfers'),
    (r) => transferKey(r.date, r.amount, id(wallets, r.from), id(wallets, r.to), r.notes),
    (e) => transferKey(e.date, e.amount, e.fromWalletId, e.toWalletId, e.notes),
    (r) => ok(call, 'POST', '/api/transfers', { date: r.date, amount: money(r.amount), fromWalletId: id(wallets, r.from), toWalletId: id(wallets, r.to), notes: r.notes }),
    report,
  );

  // ---------------------------------------------------------------- loans and debts (with their repayments)
  for (const [kind, records, personField] of [
    ['loans', LOANS, 'borrowerName'],
    ['debts', DEBTS, 'lenderName'],
  ] as const) {
    const key = (date: string, person: string, walletId: number, principal: string) => [date, person, walletId, money(principal)].join('|');
    await reconcile(
      kind,
      records as SettlementRecord[],
      await listAll<{ date: string; personName: string; walletId: number; principal: string }>(call, `/api/${kind}`),
      (r) => key(r.date, r.person, id(wallets, r.wallet), r.principal),
      (e) => key(e.date, e.personName, e.walletId, e.principal),
      async (r) => {
        const created = await ok(call, 'POST', `/api/${kind}`, { date: r.date, [personField]: r.person, walletId: id(wallets, r.wallet), principal: money(r.principal), notes: r.notes });
        for (const p of r.repayments) {
          await ok(call, 'POST', `/api/${kind}/${created.id}/repayments`, { date: p.date, amount: money(p.amount), walletId: id(wallets, p.wallet), notes: p.notes });
        }
      },
      report,
    );
  }

  // ---------------------------------------------------------------- associations
  const existingAssociations = await ok<{ id: number; name: string; currentInstallment: number }[]>(call, 'GET', '/api/associations');
  await reconcile(
    'associations',
    ASSOCIATIONS,
    existingAssociations,
    (a) => a.name,
    (e) => e.name,
    (a) => ok(call, 'POST', '/api/associations', { ...a, installmentAmount: money(a.installmentAmount) }),
    report,
  );
  // Existing associations: bring the paid-installment count in line with the data.
  for (const a of ASSOCIATIONS) {
    const found = existingAssociations.find((e) => e.name === a.name);
    if (found && found.currentInstallment !== a.currentInstallment) {
      await ok(call, 'PATCH', `/api/associations/${found.id}`, { currentInstallment: a.currentInstallment });
      report.updated.push(`association ${a.name} current installment ${found.currentInstallment} → ${a.currentInstallment}`);
    }
  }

  // ---------------------------------------------------------------- gold
  const grams3 = (v: string) => Number(v).toFixed(3);
  const goldOverview = await ok<{
    transactions: { date: string; weightGrams: string; purchasePrice: string }[];
    latestPrices: { date: string; karat: number; buyPricePerGram: string; sellPricePerGram: string; cashbackPerGram: string }[];
  }>(call, 'GET', '/api/gold');
  const goldKey = (date: string, weight: string, price: string) => [date, grams3(weight), money(price)].join('|');
  await reconcile(
    'gold',
    GOLD_PURCHASES,
    goldOverview.transactions,
    (g) => goldKey(g.date, g.weightGrams, g.purchasePrice),
    (e) => goldKey(e.date, e.weightGrams, e.purchasePrice),
    (g) => ok(call, 'POST', '/api/gold', { date: g.date, karat: 24, weightGrams: g.weightGrams, purchasePrice: money(g.purchasePrice), goldPricePerGram: null }),
    report,
  );
  const weightPrices = await ok<{ karat: number; weightGrams: string; salePrice: string }[]>(call, 'GET', '/api/gold/weight-prices');
  for (const wp of GOLD_WEIGHT_PRICES) {
    const found = weightPrices.find((x) => x.karat === wp.karat && grams3(x.weightGrams) === grams3(wp.weightGrams));
    if (found?.salePrice !== money(wp.salePrice)) {
      await ok(call, 'PUT', '/api/gold/weight-prices', { karat: wp.karat, weightGrams: wp.weightGrams, salePrice: money(wp.salePrice) });
      report.updated.push(`gold weight price ${wp.weightGrams} g → ${wp.salePrice}`);
    }
  }
  const mp = GOLD_MARKET_PRICE;
  const latest = goldOverview.latestPrices.find((p) => p.karat === mp.karat);
  const samePrice =
    latest &&
    latest.date === mp.date &&
    latest.buyPricePerGram === money(mp.buyPricePerGram) &&
    latest.sellPricePerGram === money(mp.sellPricePerGram) &&
    latest.cashbackPerGram === money(mp.cashbackPerGram);
  if (!samePrice) {
    await ok(call, 'PUT', '/api/gold/prices', { ...mp });
    report.updated.push(`gold market price ${mp.date}: buy ${mp.buyPricePerGram} · sell ${mp.sellPricePerGram} · cashback ${mp.cashbackPerGram}`);
  }

  // ---------------------------------------------------------------- bank certificates
  const certOverview = await ok<{ certificates: { certificateNumber: string }[] }>(call, 'GET', '/api/certificates');
  await reconcile(
    'certificates',
    CERTIFICATES,
    certOverview.certificates,
    (c) => c.certificateNumber,
    (e) => e.certificateNumber,
    (c) =>
      ok(call, 'POST', '/api/certificates', {
        certificateNumber: c.certificateNumber,
        principal: money(c.principal),
        annualRatePercent: c.annualRatePercent,
        maturityDate: c.maturityDate,
        durationYears: c.durationYears,
      }),
    report,
  );

  return report;
}
